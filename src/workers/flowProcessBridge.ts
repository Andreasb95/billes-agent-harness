import { spawn } from 'node:child_process';
import * as fsSync from 'node:fs';
import * as path from 'node:path';
import * as readline from 'node:readline';
import type { UiEvent } from '../adapters/ui/uiEvents';
import { FlowRunOptions } from '../core/flows/flowRegistry';
import { ChatMessage, CompletionMeta, ToolDefinition } from '../core/hostAdapter';
import { PipelineAbortedError } from '../core/telemetry';

export interface FlowProcessBridgeOptions {
  flowId: string;
  userRequest: string;
  workspaceRoot: string;
  devOrg?: string;
  baseBranch?: string;
  skipTests?: boolean;
  options?: FlowRunOptions;
  abortSignal: AbortSignal;
  emitEvent: (event: UiEvent) => void;
  completionDriver: (
    messages: ChatMessage[],
    tools: ToolDefinition[],
    tier: 'fast' | 'standard' | 'reasoning',
    meta?: CompletionMeta
  ) => Promise<string>;
  workerEntryPath?: string;
}

export interface FlowProcessHandle {
  resolveGate: (gateId: string, value: unknown) => boolean;
  abortPendingGates: () => void;
  done: Promise<void>;
}

/**
 * Resolves the compiled `dist/flow-worker.js` entrypoint if present.
 */
export function resolveFlowWorkerEntry(workspaceRoot: string, explicitPath?: string): string | undefined {
  const candidates = [
    explicitPath,
    path.resolve(__dirname, 'flow-worker.js'),
    path.resolve(__dirname, '../dist/flow-worker.js'),
    path.resolve(__dirname, '../../dist/flow-worker.js'),
    path.resolve(workspaceRoot, 'dist/flow-worker.js'),
  ].filter((p): p is string => Boolean(p));

  for (const candidate of candidates) {
    if (fsSync.existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

/**
 * Spawns an isolated Flow Worker child process for a single flow run, forwarding
 * UI events, gate interactions, streaming deltas, and tool executions over NDJSON stdio.
 */
export function launchFlowProcessBridge(opts: FlowProcessBridgeOptions): FlowProcessHandle {
  const entryPath = resolveFlowWorkerEntry(opts.workspaceRoot, opts.workerEntryPath);
  if (!entryPath) {
    throw new Error('Compiled dist/flow-worker.js not found.');
  }

  const child = spawn(process.execPath, [entryPath], {
    cwd: opts.workspaceRoot,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: process.env,
    windowsHide: true,
  });
  child.stdin.on('error', () => {});

  const send = (msg: Record<string, unknown>) => {
    if (child.killed || child.exitCode !== null || !child.stdin.writable) return;
    try {
      child.stdin.write(`${JSON.stringify(msg)}\n`);
    } catch {
      // Ignore broken stdin
    }
  };

  let callCounter = 0;
  const pendingToolCalls = new Map<
    string,
    { resolve: (result: string) => void; reject: (err: Error) => void }
  >();

  const rejectPendingToolCalls = (err: Error) => {
    for (const [id, pending] of pendingToolCalls.entries()) {
      pendingToolCalls.delete(id);
      pending.reject(err);
    }
  };

  const onAbort = () => {
    send({ type: 'abort' });
    rejectPendingToolCalls(new PipelineAbortedError('Workflow aborted by user.'));
    setTimeout(() => {
      if (!child.killed && child.exitCode === null) {
        try {
          child.kill('SIGTERM');
        } catch {
          // Ignore
        }
      }
    }, 3000).unref();
  };

  if (opts.abortSignal.aborted) {
    onAbort();
  } else {
    opts.abortSignal.addEventListener('abort', onAbort, { once: true });
  }

  const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });

  const done = new Promise<void>((resolve, reject) => {
    let settled = false;
    const finishOk = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };
    const finishErr = (err: Error) => {
      if (settled) return;
      settled = true;
      rejectPendingToolCalls(err);
      cleanup();
      reject(err);
    };
    const cleanup = () => {
      opts.abortSignal.removeEventListener('abort', onAbort);
      rl.close();
    };

    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let msg: {
        type?: string;
        event?: UiEvent;
        requestId?: string;
        callId?: string;
        result?: string;
        messages?: ChatMessage[];
        tools?: Array<{ name: string; description: string; inputSchema: Record<string, unknown> }>;
        tier?: 'fast' | 'standard' | 'reasoning';
        meta?: CompletionMeta;
        streamText?: boolean;
        streamReasoning?: boolean;
        success?: boolean;
        aborted?: boolean;
        error?: string;
      };
      try {
        msg = JSON.parse(trimmed);
      } catch {
        return;
      }

      if (msg.type === 'ui_event' && msg.event) {
        opts.emitEvent(msg.event);
        return;
      }

      if (msg.type === 'tool_call_response' && msg.callId) {
        const pending = pendingToolCalls.get(msg.callId);
        if (!pending) return;
        pendingToolCalls.delete(msg.callId);
        if (msg.error) {
          pending.reject(new Error(msg.error));
        } else {
          pending.resolve(msg.result ?? '');
        }
        return;
      }

      if (msg.type === 'llm_request' && msg.requestId && msg.messages && msg.tier) {
        const requestId = msg.requestId;
        const proxyTools: ToolDefinition[] = (msg.tools ?? []).map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
          execute: async (args: unknown) => {
            if (opts.abortSignal.aborted) {
              throw new PipelineAbortedError('Workflow aborted by user.');
            }
            const callId = `tc-${++callCounter}`;
            return new Promise<string>((res, rej) => {
              pendingToolCalls.set(callId, { resolve: res, reject: rej });
              send({
                type: 'tool_call_request',
                requestId,
                callId,
                toolName: t.name,
                args,
              });
            });
          },
        }));

        const metaWithCallbacks: CompletionMeta | undefined = msg.meta || msg.streamText || msg.streamReasoning
          ? {
              ...(msg.meta ?? {}),
              ...(msg.streamText
                ? {
                    onTextDelta: (delta: string) => {
                      send({ type: 'llm_delta', requestId, kind: 'text', delta });
                    },
                  }
                : {}),
              ...(msg.streamReasoning
                ? {
                    onReasoningDelta: (delta: string) => {
                      send({ type: 'llm_delta', requestId, kind: 'reasoning', delta });
                    },
                  }
                : {}),
            }
          : undefined;

        void opts
          .completionDriver(msg.messages, proxyTools, msg.tier, metaWithCallbacks)
          .then((content) => {
            send({ type: 'llm_response', requestId, content });
          })
          .catch((err: unknown) => {
            send({
              type: 'llm_response',
              requestId,
              error: err instanceof Error ? err.message : String(err),
            });
          });
        return;
      }

      if (msg.type === 'flow_finished') {
        if (msg.success) {
          finishOk();
        } else if (msg.aborted) {
          finishErr(new PipelineAbortedError(msg.error || 'Workflow aborted by user.'));
        } else {
          finishErr(new Error(msg.error || 'Flow worker failed.'));
        }
      }
    });

    child.once('error', (err) => {
      finishErr(err);
    });

    child.once('close', (code) => {
      if (!settled) {
        if (opts.abortSignal.aborted) {
          finishErr(new PipelineAbortedError('Workflow aborted by user.'));
        } else {
          finishErr(new Error(`Flow worker exited unexpectedly with code ${code ?? 'unknown'}.`));
        }
      }
    });
  });

  // Send start payload
  send({
    type: 'start',
    flowId: opts.flowId,
    userRequest: opts.userRequest,
    workspaceRoot: opts.workspaceRoot,
    devOrg: opts.devOrg,
    baseBranch: opts.baseBranch,
    skipTests: opts.skipTests,
    options: opts.options,
  });

  return {
    resolveGate: (gateId: string, value: unknown) => {
      send({ type: 'gate_response', gateId, value });
      return true;
    },
    abortPendingGates: () => {
      send({ type: 'abort' });
    },
    done,
  };
}
