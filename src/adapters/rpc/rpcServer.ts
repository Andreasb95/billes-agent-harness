import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { loadHarnessConfig } from '../../config/schemas/qualityConfig';
import { runFlowPipeline } from '../../core/harnessOrchestrator';
import {
  ApprovalOptions,
  ChatMessage,
  CompletionMeta,
  IdeHostAdapter,
  ModelUsageUpdate,
  PromptInputOptions,
  ReviewGateResult,
  ToolDefinition,
} from '../../core/hostAdapter';
import { HarnessLifecycleEmitter } from '../../core/lifecycleEvents';
import { QuarantineStore } from '../../core/quarantineStore';
import type { SpecSession } from '../../core/specStore';
import { PipelineAbortedError } from '../../core/telemetry';
import type { WorkflowUsageSummary } from '../../core/usageTracker';
import { createUnifiedLlmProvider, resolveProviderName } from '../../providers/providerFactory';
import { runSelfHealingPass } from '../../self-healing/index';
import { hydrateOnePasswordSecrets } from '../../utils/onePassword';
import { runWithProcessAbortSignal } from '../../utils/processRunner';
import { RpcGateManager } from './rpcGateManager';
import { HarnessCommand, RPC_PROTOCOL_VERSION } from './rpcProtocol';
import { RpcRunController } from './rpcRunController';
import { applyRuleProposal } from './rpcSelfHealing';
import { RpcTransport } from './rpcTransport';

export interface RpcServerOptions {
  workspaceRoot: string;
  providerOverride?: string;
  modelOverride?: string;
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
  redirectConsole?: boolean;
  installSignalHandlers?: boolean;
}

export interface RpcServerHandle {
  transport: RpcTransport;
  lifecycle: HarnessLifecycleEmitter;
  quarantineStore: QuarantineStore;
  close: () => void;
  done: Promise<void>;
}

/**
 * `IdeHostAdapter` implementation for `--mode=rpc` / `--json-stream`.
 * Routes human gates to `RpcGateManager`, aborts to `RpcRunController`,
 * and lifecycle/guardrail events to `HarnessLifecycleEmitter`.
 */
export class RpcHostAdapter implements IdeHostAdapter {
  workspaceRoot: string;
  readonly runId: string;
  devOrg?: string;
  baseBranch?: string;
  skipTests?: boolean;
  signal: AbortSignal;
  readonly lifecycle: HarnessLifecycleEmitter;
  readonly quarantineStore: QuarantineStore;

  private latestSpec?: SpecSession;

  constructor(
    private readonly params: {
      workspaceRoot: string;
      runId: string;
      devOrg?: string;
      baseBranch?: string;
      skipTests?: boolean;
      lifecycle: HarnessLifecycleEmitter;
      quarantineStore: QuarantineStore;
      gateManager: RpcGateManager;
      runController: RpcRunController;
      completionDriver: (
        messages: ChatMessage[],
        tools: ToolDefinition[],
        tier: 'fast' | 'standard' | 'reasoning',
        meta?: CompletionMeta
      ) => Promise<string>;
    }
  ) {
    this.workspaceRoot = params.workspaceRoot;
    this.runId = params.runId;
    this.devOrg = params.devOrg;
    this.baseBranch = params.baseBranch;
    this.skipTests = params.skipTests;
    this.signal = params.runController.signal;
    this.lifecycle = params.lifecycle;
    this.quarantineStore = params.quarantineStore;
  }

  registerAgentAbortSignal(agentId: string, role: string): AbortSignal {
    return this.params.runController.registerAgent(agentId, role);
  }

  unregisterAgentAbortSignal(agentId: string): void {
    this.params.runController.unregisterAgent(agentId);
  }

  streamText(_markdown: string): void {
    // Raw markdown is suppressed on stdout in RPC mode; structured events carry state.
  }

  reportProgress(status: string): void {
    this.lifecycle.emitLog({ level: 'info', message: status, source: 'harness' });
  }

  onSpecUpdated(spec: unknown): void {
    if (spec && typeof spec === 'object') {
      this.latestSpec = spec as SpecSession;
    }
  }

  onModelUsed(usage: ModelUsageUpdate): void {
    this.lifecycle.emitAgentUpdate({
      run_id: this.runId,
      agent_id: usage.packageId ?? usage.role,
      role: usage.role,
      status: 'running',
      model: usage.model,
      tier: usage.tier,
      detail: usage.routingDecision?.matchedRule,
    });
  }

  onUsageUpdated(usage: WorkflowUsageSummary): void {
    this.lifecycle.emitAgentUpdate({
      run_id: this.runId,
      agent_id: 'workflow',
      role: 'orchestrator',
      status: 'running',
      tokens: {
        input_tokens: usage.totalInputTokens,
        output_tokens: usage.totalOutputTokens,
        cache_read_tokens: usage.totalCacheReadTokens,
        total_tokens: usage.totalInputTokens + usage.totalOutputTokens,
      },
    });
  }

  async requestApproval(title: string, description: string, options?: ApprovalOptions): Promise<boolean> {
    if (!options?.requireHuman && !options?.gateMeta?.isDeployGate) {
      return true;
    }
    const res = await this.requestReviewGate(title, description, options);
    return res.action === 'approve';
  }

  async requestReviewGate(
    title: string,
    description: string,
    _options?: ApprovalOptions
  ): Promise<ReviewGateResult> {
    const specId = this.latestSpec?.id ?? this.runId;
    const specPath = path.join(this.workspaceRoot, '.harness', 'specs', `${specId}.json`);
    const plannedFiles =
      this.latestSpec?.plan?.developerPackages.flatMap((p) => p.allowedFiles) ?? [];
    const summary =
      this.latestSpec?.plan?.architectureSummary ??
      this.latestSpec?.brief?.businessSummary ??
      `${title}: ${description}`;

    this.lifecycle.emitPipelinePhase({
      run_id: this.runId,
      phase: 'human_gate',
      detail: title,
    });

    const resolution = await this.params.gateManager.requestGate({
      runId: this.runId,
      specPath,
      summary,
      plannedFiles,
      signal: this.signal,
    });

    if (resolution.approved) {
      return { action: 'approve' };
    }
    return { action: 'revise', feedback: resolution.feedback };
  }

  async promptInput(
    _title: string,
    _prompt: string,
    options?: PromptInputOptions
  ): Promise<string> {
    return options?.defaultValue ?? options?.choices?.[0] ?? '';
  }

  generateCompletion(
    messages: ChatMessage[],
    tools: ToolDefinition[],
    tier: 'fast' | 'standard' | 'reasoning',
    meta?: CompletionMeta
  ): Promise<string> {
    const effectiveSignal = meta?.signal ?? this.signal;
    return this.params.completionDriver(messages, tools, tier, {
      ...meta,
      signal: effectiveSignal,
    });
  }
}

/**
 * Starts the deterministic `--mode=rpc` / `--json-stream` sidecar server.
 */
export function startRpcServer(options: RpcServerOptions): RpcServerHandle {
  const workspaceRoot = path.resolve(options.workspaceRoot);
  const lifecycle = new HarnessLifecycleEmitter();
  const quarantineStore = new QuarantineStore();

  let activeRun: {
    runId: string;
    controller: RpcRunController;
    gateManager: RpcGateManager;
    disposeDriver: () => Promise<void>;
  } | null = null;

  const abortActiveRun = (reason: string) => {
    if (!activeRun) {
      return;
    }
    activeRun.gateManager.cancelAll(reason);
    activeRun.controller.abortRun(reason);
    void activeRun.disposeDriver().catch(() => {});
  };

  const transport = new RpcTransport({
    input: options.input,
    output: options.output,
    redirectConsole: options.redirectConsole,
    installSignalHandlers: options.installSignalHandlers,
    onShutdown: (reason) => {
      abortActiveRun(`Shutdown (${reason})`);
    },
  });

  transport.attachLifecycle(lifecycle);

  const handleCommand = async (cmd: HarnessCommand): Promise<void> => {
    switch (cmd.type) {
      case 'ping': {
        transport.log('info', 'pong', 'rpc_server');
        return;
      }

      case 'shutdown': {
        abortActiveRun('Shutdown command received.');
        transport.close();
        return;
      }

      case 'abort': {
        if (!activeRun) {
          transport.log('warn', 'No active run to abort.', 'rpc_server');
          return;
        }
        abortActiveRun(cmd.reason ?? 'Aborted by RPC command.');
        return;
      }

      case 'abort_agent': {
        if (!activeRun) {
          transport.log('warn', `No active run for abort_agent(${cmd.agent_id}).`, 'rpc_server');
          return;
        }
        const ok = activeRun.controller.abortAgent(cmd.agent_id, cmd.reason ?? 'Agent aborted by RPC command.');
        if (!ok) {
          transport.log('warn', `Agent "${cmd.agent_id}" is not currently active.`, 'rpc_server');
        }
        return;
      }

      case 'approve_gate': {
        if (!activeRun) {
          transport.log('warn', `No active run for approve_gate(${cmd.gate_id}).`, 'rpc_server');
          return;
        }
        const ok = await activeRun.gateManager.approveGate(cmd.gate_id, cmd.edited_spec);
        if (!ok) {
          transport.log('warn', `Gate "${cmd.gate_id}" not found or already resolved.`, 'rpc_server');
        }
        return;
      }

      case 'reject_gate': {
        if (!activeRun) {
          transport.log('warn', `No active run for reject_gate(${cmd.gate_id}).`, 'rpc_server');
          return;
        }
        const ok = activeRun.gateManager.rejectGate(cmd.gate_id, cmd.feedback);
        if (!ok) {
          transport.log('warn', `Gate "${cmd.gate_id}" not found or already resolved.`, 'rpc_server');
        }
        return;
      }

      case 'release_quarantine': {
        const result = await quarantineStore.releaseQuarantine({
          workspaceRoot,
          quarantineId: cmd.quarantine_id,
          action: cmd.action,
          patchedContent: cmd.patched_content,
          lifecycle,
        });
        transport.log('info', result.message, 'quarantine_store');
        return;
      }

      case 'apply_rule_proposal': {
        const result = await applyRuleProposal(workspaceRoot, cmd.proposal_id, lifecycle);
        transport.log('info', result.message, 'self_healing');
        return;
      }

      case 'start_run': {
        if (activeRun) {
          transport.log('error', 'A pipeline run is already in progress. Abort it before starting another.', 'rpc_server');
          return;
        }

        const runRoot = cmd.workspace_root ? path.resolve(cmd.workspace_root) : workspaceRoot;
        const runId = cmd.run_id ?? `run_${crypto.randomUUID()}`;
        const controller = new RpcRunController(runId, lifecycle);
        const gateManager = new RpcGateManager(runRoot, lifecycle);

        const harnessConfig = await loadHarnessConfig(runRoot).catch(() => undefined);
        if (harnessConfig?.onePassword?.enabled) {
          await hydrateOnePasswordSecrets(harnessConfig.onePassword, runRoot).catch(() => {});
        }

        const providerName = resolveProviderName(cmd.provider ?? options.providerOverride, harnessConfig?.provider);
        const driver = createUnifiedLlmProvider({
          provider: providerName,
          modelOverride: cmd.model ?? options.modelOverride,
          tierModels: harnessConfig?.models,
          maxAgentTurns: harnessConfig?.budgets?.maxAgentTurns,
          sandbox: harnessConfig?.sandbox,
          workingDirectory: runRoot,
          signal: controller.signal,
          onModelSelected: ({ tier, model, meta }) => {
            lifecycle.emitAgentUpdate({
              run_id: runId,
              agent_id: meta?.packageId ?? meta?.role ?? 'unknown',
              role: meta?.role ?? 'unknown',
              status: 'running',
              model,
              tier,
              detail: meta?.routingDecision?.matchedRule,
            });
          },
          onUsage: (u) => {
            lifecycle.emitAgentUpdate({
              run_id: runId,
              agent_id: u.packageId ?? u.role ?? 'unknown',
              role: u.role ?? 'unknown',
              status: 'running',
              tokens: {
                input_tokens: u.inputTokens,
                output_tokens: u.outputTokens,
                cache_read_tokens: u.cacheReadTokens,
                total_tokens: u.inputTokens + u.outputTokens,
              },
            });
          },
        });

        const adapter = new RpcHostAdapter({
          workspaceRoot: runRoot,
          runId,
          devOrg: cmd.dev_org,
          baseBranch: cmd.base_branch,
          skipTests: cmd.skip_tests,
          lifecycle,
          quarantineStore,
          gateManager,
          runController: controller,
          completionDriver: (messages, tools, tier, meta) =>
            driver(messages, tools, tier, meta),
        });

        activeRun = {
          runId,
          controller,
          gateManager,
          disposeDriver: () => driver.dispose(),
        };

        void (async () => {
          let success = false;
          let aborted = false;
          let errorMsg: string | undefined;
          try {
            await runWithProcessAbortSignal(controller.signal, () =>
              runFlowPipeline(cmd.feature_request, adapter, {
                autoApproveSpec: cmd.auto_approve_spec,
              })
            );
            success = true;

            if (harnessConfig?.selfHealing?.enabled) {
              const recordingsDir = path.join(runRoot, '.harness', 'recordings');
              const recordingFiles = await fs.readdir(recordingsDir).catch(() => [] as string[]);
              const latestRecording = recordingFiles
                .filter((f) => f.endsWith('.json'))
                .sort()
                .pop();
              if (latestRecording) {
                lifecycle.emitPipelinePhase({
                  run_id: runId,
                  phase: 'self_healing',
                  detail: 'Running post-run self-healing analysis',
                });
                const healResult = await runSelfHealingPass({
                  repoRoot: runRoot,
                  recordingPath: path.join(recordingsDir, latestRecording),
                  dryRun: false,
                  onProgress: (msg) => lifecycle.emitLog({ level: 'info', message: msg, source: 'self_healing' }),
                }).catch(() => undefined);

                for (const item of healResult?.results ?? []) {
                  if (item.proposal && item.verdict?.approved) {
                    lifecycle.emitSelfHealingProposal({
                      run_id: runId,
                      proposal_id: item.proposal.proposalId,
                      target_file: item.proposal.targetFile,
                      rule_diff: item.proposal.unifiedDiff,
                      reason: item.proposal.rationale,
                    });
                  }
                }
              }
            }
          } catch (err) {
            aborted = controller.signal.aborted || err instanceof PipelineAbortedError;
            errorMsg = err instanceof Error ? err.message : String(err);
          } finally {
            gateManager.cancelAll('Run finished.');
            await driver.dispose().catch(() => {});
            activeRun = null;
            transport.emit({
              type: 'run_finished',
              run_id: runId,
              success,
              ...(aborted ? { aborted: true } : {}),
              ...(errorMsg ? { error: errorMsg } : {}),
              timestamp: new Date().toISOString(),
            });
          }
        })();
        return;
      }
    }
  };

  transport.emit({
    type: 'ready',
    protocol_version: RPC_PROTOCOL_VERSION,
    workspace_root: workspaceRoot,
    timestamp: new Date().toISOString(),
  });

  const done = transport.listen(handleCommand);

  return {
    transport,
    lifecycle,
    quarantineStore,
    close: () => {
      abortActiveRun('RPC server closed.');
      transport.close();
    },
    done,
  };
}
