import * as path from 'node:path';
import * as readline from 'node:readline';
import { loadHarnessConfig } from '../../config/schemas/qualityConfig';
import { createUnifiedLlmProvider, resolveProviderName } from '../../providers/providerFactory';
import { hydrateOnePasswordSecrets } from '../../utils/onePassword';
import { AttachedContextFile, normalizeAgentRole, normalizeFlowMode } from '../../core/specStore';
import { dispatchSharedHarnessApi } from '../shared/harnessApiDispatcher';
import { createRunTelemetryWiring, launchCoordinatedRun } from '../shared/runSessionCoordinator';
import { UiEvent } from '../ui/uiEvents';
import { WebUiHostAdapter } from '../ui/webUiHostAdapter';

export const RUST_BRIDGE_PROTOCOL_VERSION = '1.0';

export type BridgeCommand =
  | { type: 'ping'; requestId?: string }
  | {
      type: 'start_run';
      requestId?: string;
      featureRequest?: string;
      flowMode?: string;
      agentRole?: string;
      resumeSpecId?: string;
      resumeFrom?: string;
      attachedFiles?: Array<{ name: string; content: string }>;
      devOrg?: string;
      baseBranch?: string;
      skipTests?: boolean;
      workspaceRoot?: string;
      modelOverride?: string;
      providerOverride?: string;
    }
  | { type: 'cancel_run'; requestId?: string }
  | { type: 'respond_gate'; requestId?: string; gateId: string; value: unknown }
  | { type: 'set_workspace'; requestId?: string; workspaceRoot: string }
  | {
      type: 'api_request';
      requestId: string;
      method: string;
      endpoint: string;
      body?: Record<string, unknown>;
    }
  | { type: 'shutdown'; requestId?: string };

export type BridgeOutboundMessage =
  | { type: 'bridge_ready'; protocolVersion: string; workspaceRoot: string }
  | { type: 'pong'; requestId?: string; timestamp: string }
  | { type: 'ack'; requestId?: string; ok: boolean; detail?: string }
  | { type: 'api_response'; requestId: string; status: number; body: Record<string, unknown> }
  | { type: 'bridge_error'; requestId?: string; message: string }
  | UiEvent;

export interface RustBridgeOptions {
  workspaceRoot: string;
  providerOverride?: string;
  modelOverride?: string;
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
  redirectConsoleToStderr?: boolean;
}

export interface RustBridgeHandle {
  close: () => void;
  done: Promise<void>;
}

function parseAttachedFiles(raw: unknown): AttachedContextFile[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw
    .filter(
      (f): f is { name: string; content: string } =>
        Boolean(f && typeof f === 'object' && typeof (f as any).name === 'string' && typeof (f as any).content === 'string')
    )
    .map((f) => ({ name: f.name, content: f.content }));
}

/**
 * Starts a line-delimited JSON (NDJSON) stdio bridge for native Rust IDE integration.
 * Emits all `UiEvent`s and structured `api_response` / `ack` / `bridge_error` frames on `output`.
 */
export function startRustBridge(options: RustBridgeOptions): RustBridgeHandle {
  let workspaceRoot = path.resolve(options.workspaceRoot);
  let providerOverride = options.providerOverride;
  let modelOverride = options.modelOverride;

  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;

  // Preserve stdout for pure NDJSON frames when running over process.stdout.
  const origConsoleLog = console.log;
  const origConsoleInfo = console.info;
  const origConsoleDebug = console.debug;
  if (options.redirectConsoleToStderr ?? output === process.stdout) {
    console.log = (...args: unknown[]) => console.error(...args);
    console.info = (...args: unknown[]) => console.error(...args);
    console.debug = (...args: unknown[]) => console.error(...args);
  }

  const emit = (msg: BridgeOutboundMessage): void => {
    try {
      output.write(`${JSON.stringify(msg)}\n`);
    } catch {
      // Output stream closed
    }
  };

  let activeRun: {
    abortController: AbortController;
    adapter: WebUiHostAdapter;
  } | null = null;

  let closed = false;
  const rl = readline.createInterface({ input, crlfDelay: Infinity });

  const handleCommand = async (cmd: BridgeCommand): Promise<void> => {
    switch (cmd.type) {
      case 'ping': {
        emit({ type: 'pong', requestId: cmd.requestId, timestamp: new Date().toISOString() });
        return;
      }

      case 'set_workspace': {
        if (!cmd.workspaceRoot || typeof cmd.workspaceRoot !== 'string') {
          emit({ type: 'bridge_error', requestId: cmd.requestId, message: 'workspaceRoot is required' });
          return;
        }
        workspaceRoot = path.resolve(cmd.workspaceRoot);
        emit({ type: 'ack', requestId: cmd.requestId, ok: true, detail: workspaceRoot });
        return;
      }

      case 'cancel_run': {
        if (!activeRun) {
          emit({ type: 'ack', requestId: cmd.requestId, ok: false, detail: 'No active run' });
          return;
        }
        activeRun.abortController.abort();
        activeRun.adapter.cancelAllGates();
        emit({ type: 'ack', requestId: cmd.requestId, ok: true });
        return;
      }

      case 'respond_gate': {
        if (!activeRun) {
          emit({ type: 'ack', requestId: cmd.requestId, ok: false, detail: 'No active run' });
          return;
        }
        const ok = activeRun.adapter.resolveGate(cmd.gateId, cmd.value);
        emit({ type: 'ack', requestId: cmd.requestId, ok });
        return;
      }

      case 'api_request': {
        const result = await dispatchSharedHarnessApi(cmd.method, cmd.endpoint, cmd.body ?? {}, {
          getWorkspaceRoot: () => workspaceRoot,
          getModelOverride: () => modelOverride,
          setModelOverride: (next) => {
            modelOverride = next;
          },
          providerOverride,
          broadcast: (ev) => emit(ev as UiEvent),
        });
        if (!result) {
          emit({
            type: 'api_response',
            requestId: cmd.requestId,
            status: 404,
            body: { error: `Unknown API route: ${cmd.method} ${cmd.endpoint}` },
          });
          return;
        }
        emit({
          type: 'api_response',
          requestId: cmd.requestId,
          status: result.status,
          body: result.body,
        });
        return;
      }

      case 'start_run': {
        if (activeRun) {
          emit({
            type: 'bridge_error',
            requestId: cmd.requestId,
            message: 'A pipeline run is already in progress. Cancel it before starting another.',
          });
          return;
        }

        const runWorkspace = cmd.workspaceRoot ? path.resolve(cmd.workspaceRoot) : workspaceRoot;
        workspaceRoot = runWorkspace;
        const effectiveModelOverride = cmd.modelOverride?.trim() || modelOverride;
        const effectiveProviderOverride = cmd.providerOverride?.trim() || providerOverride;

        const featureRequest = typeof cmd.featureRequest === 'string' ? cmd.featureRequest.trim() : '';
        const resumeSpecId = typeof cmd.resumeSpecId === 'string' && cmd.resumeSpecId.trim() ? cmd.resumeSpecId.trim() : undefined;
        if (!featureRequest && !resumeSpecId) {
          emit({
            type: 'bridge_error',
            requestId: cmd.requestId,
            message: 'featureRequest or resumeSpecId is required',
          });
          return;
        }

        const harnessConfig = await loadHarnessConfig(runWorkspace).catch(() => undefined);
        if (harnessConfig?.onePassword?.enabled) {
          await hydrateOnePasswordSecrets(harnessConfig.onePassword, runWorkspace).catch(() => {});
        }

        const providerName = resolveProviderName(effectiveProviderOverride, harnessConfig?.provider);
        const { usageTracker, providerCallbacks } = createRunTelemetryWiring(harnessConfig, (ev) => emit(ev));
        const abortController = new AbortController();
        const completionDriver = createUnifiedLlmProvider({
          provider: providerName,
          modelOverride: effectiveModelOverride,
          tierModels: harnessConfig?.models,
          maxAgentTurns: harnessConfig?.budgets?.maxAgentTurns,
          sandbox: harnessConfig?.sandbox,
          workingDirectory: runWorkspace,
          signal: abortController.signal,
          ...providerCallbacks,
        });

        const flowMode = normalizeFlowMode(cmd.flowMode);
        const agentRole = normalizeAgentRole(cmd.agentRole);
        const attachedFiles = parseAttachedFiles(cmd.attachedFiles);

        const { adapter, done } = launchCoordinatedRun(
          {
            workspaceRoot: runWorkspace,
            featureRequest,
            flowMode,
            agentRole,
            resumeSpecId,
            resumeFrom: cmd.resumeFrom?.trim() || undefined,
            attachedFiles,
            devOrg: cmd.devOrg?.trim() || undefined,
            baseBranch: cmd.baseBranch?.trim() || undefined,
            skipTests: Boolean(cmd.skipTests),
            harnessConfig,
            abortSignal: abortController.signal,
            emitEvent: (ev) => emit(ev),
            completionDriver,
            onFinished: () => {
              activeRun = null;
            },
          },
          usageTracker
        );

        activeRun = { abortController, adapter };
        emit({ type: 'ack', requestId: cmd.requestId, ok: true });
        void done.finally(() => {
          activeRun = null;
          void completionDriver.dispose().catch(() => {});
        });
        return;
      }

      case 'shutdown': {
        emit({ type: 'ack', requestId: cmd.requestId, ok: true });
        close();
        return;
      }

      default: {
        emit({
          type: 'bridge_error',
          requestId: (cmd as { requestId?: string }).requestId,
          message: `Unsupported command type: ${String((cmd as { type?: unknown }).type)}`,
        });
      }
    }
  };

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) {
      return;
    }
    let parsed: BridgeCommand;
    try {
      parsed = JSON.parse(trimmed) as BridgeCommand;
    } catch (err) {
      emit({
        type: 'bridge_error',
        message: `Invalid JSON command: ${err instanceof Error ? err.message : String(err)}`,
      });
      return;
    }
    void handleCommand(parsed).catch((err) => {
      emit({
        type: 'bridge_error',
        requestId: parsed.requestId,
        message: err instanceof Error ? err.message : String(err),
      });
    });
  });

  const done = new Promise<void>((resolve) => {
    rl.once('close', () => {
      if (activeRun) {
        activeRun.abortController.abort();
        activeRun.adapter.cancelAllGates();
        activeRun = null;
      }
      if (options.redirectConsoleToStderr ?? output === process.stdout) {
        console.log = origConsoleLog;
        console.info = origConsoleInfo;
        console.debug = origConsoleDebug;
      }
      resolve();
    });
  });

  const close = () => {
    if (closed) {
      return;
    }
    closed = true;
    rl.close();
  };

  emit({
    type: 'bridge_ready',
    protocolVersion: RUST_BRIDGE_PROTOCOL_VERSION,
    workspaceRoot,
  });

  return { close, done };
}
