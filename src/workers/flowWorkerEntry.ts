import * as readline from 'node:readline';
import { McpClientManager } from '../adapters/mcp/mcpClient';
import type { UiEvent } from '../adapters/ui/uiEvents';
import { SddRole } from '../config/agentPolicies';
import { loadHarnessConfig } from '../config/schemas/qualityConfig';
import { ContextWindowBreakdown } from '../core/contextWindow';
import { defaultFlowRegistry, FlowRunOptions, registerBuiltinFlows } from '../core/flows';
import {
  ApprovalOptions,
  ChatMessage,
  CompletionMeta,
  IdeHostAdapter,
  ModelUsageUpdate,
  PackageStatusUpdate,
  PromptInputOptions,
  ReasoningActivityUpdate,
  ReviewGateResult,
  ToolActivityUpdate,
  ToolDefinition,
} from '../core/hostAdapter';
import { SpecSession } from '../core/specStore';
import { PipelineAbortedError } from '../core/telemetry';
import { WorkflowUsageSummary } from '../core/usageTracker';

export interface FlowWorkerStartPayload {
  type: 'start';
  flowId: string;
  userRequest: string;
  workspaceRoot: string;
  devOrg?: string;
  baseBranch?: string;
  skipTests?: boolean;
  options?: FlowRunOptions;
}

type InboundMessage =
  | FlowWorkerStartPayload
  | { type: 'abort' }
  | { type: 'gate_response'; gateId: string; value: unknown }
  | { type: 'llm_delta'; requestId: string; kind: 'text' | 'reasoning'; delta: string }
  | { type: 'llm_response'; requestId: string; content?: string; error?: string }
  | {
      type: 'tool_call_request';
      requestId: string;
      callId: string;
      toolName: string;
      args: unknown;
    };

function emit(msg: Record<string, unknown>): void {
  try {
    process.stdout.write(`${JSON.stringify(msg)}\n`);
  } catch {
    // Ignore broken pipe
  }
}

function inferStageIndex(status: string): number {
  const s = status.toLowerCase();
  if (s.includes('business developer')) return 0;
  if (s.includes('architect') || s.includes('branch')) return 1;
  if (s.includes('shared sandbox')) return 2;
  if (s.includes('developer') || s.includes('compiling')) return 3;
  if (s.includes('tester') || s.includes('validation') || s.includes('apex tests')) return 4;
  if (s.includes('reviewer') || s.includes('quality') || s.includes('pushing')) return 5;
  if (s.includes('deploy')) return 6;
  return -1;
}

class IpcFlowHostAdapter implements IdeHostAdapter {
  public workspaceRoot: string;
  public readonly devOrg?: string;
  public readonly baseBranch?: string;
  public readonly skipTests?: boolean;
  public useWorktrees?: boolean;
  public readonly signal: AbortSignal;

  private gateCounter = 0;
  private reqCounter = 0;
  private readonly pendingGates = new Map<string, (value: unknown) => void>();
  private readonly pendingLlm = new Map<
    string,
    {
      resolve: (text: string) => void;
      reject: (err: Error) => void;
      toolsByName: Map<string, ToolDefinition>;
      onTextDelta?: (delta: string) => void;
      onReasoningDelta?: (delta: string) => void;
    }
  >();

  constructor(
    payload: FlowWorkerStartPayload,
    signal: AbortSignal,
    private readonly externalToolsProvider?: (role?: SddRole) => ToolDefinition[]
  ) {
    this.workspaceRoot = payload.workspaceRoot;
    this.devOrg = payload.devOrg;
    this.baseBranch = payload.baseBranch;
    this.skipTests = payload.skipTests;
    this.useWorktrees = payload.options?.useWorktrees;
    this.signal = signal;
  }

  private emitUiEvent(event: UiEvent): void {
    emit({ type: 'ui_event', event });
  }

  streamText(markdown: string): void {
    this.emitUiEvent({ type: 'markdown', chunk: markdown });
  }

  reportProgress(status: string): void {
    this.emitUiEvent({
      type: 'status',
      message: status,
      stageIndex: inferStageIndex(status),
    });
  }

  onSpecUpdated(spec: unknown): void {
    if (spec && typeof spec === 'object') {
      this.emitUiEvent({ type: 'spec_updated', spec: spec as SpecSession });
    }
  }

  onPackageStatus(update: PackageStatusUpdate): void {
    this.emitUiEvent({ type: 'package_status', ...update });
  }

  onToolActivity(activity: ToolActivityUpdate): void {
    this.emitUiEvent({ type: 'tool_activity', ...activity });
  }

  onReasoningActivity(activity: ReasoningActivityUpdate): void {
    this.emitUiEvent({ type: 'reasoning_activity', ...activity });
  }

  onModelUsed(usage: ModelUsageUpdate): void {
    this.emitUiEvent({ type: 'model_used', ...usage });
  }

  onUsageUpdated(usage: WorkflowUsageSummary): void {
    this.emitUiEvent({ type: 'workflow_usage', usage });
  }

  onContextWindow(breakdown: ContextWindowBreakdown): void {
    this.emitUiEvent({ type: 'context_window', breakdown });
  }

  onCycleUpdate(cycle: number, maxCycles: number): void {
    this.emitUiEvent({ type: 'cycle_update', cycle, maxCycles });
  }

  getExternalTools(role?: SddRole): ToolDefinition[] {
    return this.externalToolsProvider ? this.externalToolsProvider(role) : [];
  }

  resolveGate(gateId: string, value: unknown): void {
    const resolver = this.pendingGates.get(gateId);
    if (resolver) {
      this.pendingGates.delete(gateId);
      resolver(value);
    }
  }

  handleLlmDelta(requestId: string, kind: 'text' | 'reasoning', delta: string): void {
    const pending = this.pendingLlm.get(requestId);
    if (!pending) return;
    if (kind === 'text') {
      pending.onTextDelta?.(delta);
    } else {
      pending.onReasoningDelta?.(delta);
    }
  }

  async handleToolCallRequest(
    requestId: string,
    callId: string,
    toolName: string,
    args: unknown
  ): Promise<void> {
    const pending = this.pendingLlm.get(requestId);
    const tool = pending?.toolsByName.get(toolName);
    if (!tool) {
      emit({
        type: 'tool_call_response',
        callId,
        error: `Tool "${toolName}" is not registered for request ${requestId}.`,
      });
      return;
    }
    try {
      const result = await tool.execute(args ?? {});
      emit({
        type: 'tool_call_response',
        callId,
        result: typeof result === 'string' ? result : JSON.stringify(result),
      });
    } catch (err: unknown) {
      emit({
        type: 'tool_call_response',
        callId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  resolveLlm(requestId: string, content?: string, error?: string): void {
    const pending = this.pendingLlm.get(requestId);
    if (!pending) return;
    this.pendingLlm.delete(requestId);
    if (error) {
      pending.reject(new Error(error));
    } else {
      pending.resolve(content ?? '');
    }
  }

  abortAllPending(): void {
    for (const [id, resolver] of this.pendingGates.entries()) {
      this.pendingGates.delete(id);
      resolver({ __aborted: true });
    }
    for (const [id, pending] of this.pendingLlm.entries()) {
      this.pendingLlm.delete(id);
      pending.reject(new PipelineAbortedError('Workflow aborted by user.'));
    }
  }

  requestApproval(title: string, description: string, options?: ApprovalOptions): Promise<boolean> {
    if (this.signal.aborted) {
      return Promise.reject(new PipelineAbortedError('Workflow aborted by user.'));
    }
    const gateId = `gate-${++this.gateCounter}`;
    return new Promise<boolean>((resolve, reject) => {
      this.pendingGates.set(gateId, (val) => {
        if ((val as { __aborted?: boolean } | undefined)?.__aborted || this.signal.aborted) {
          return reject(new PipelineAbortedError('Workflow aborted by user.'));
        }
        resolve(Boolean(val));
      });
      this.emitUiEvent({
        type: 'gate_request',
        gateId,
        kind: 'approval',
        title,
        description,
        isDeployGate: options?.gateMeta?.isDeployGate,
      });
    });
  }

  requestReviewGate(
    title: string,
    description: string,
    options?: ApprovalOptions
  ): Promise<ReviewGateResult> {
    if (this.signal.aborted) {
      return Promise.reject(new PipelineAbortedError('Workflow aborted by user.'));
    }
    const gateId = `gate-${++this.gateCounter}`;
    const isDeployGate = options?.gateMeta?.isDeployGate;
    return new Promise<ReviewGateResult>((resolve, reject) => {
      this.pendingGates.set(gateId, (val) => {
        if ((val as { __aborted?: boolean } | undefined)?.__aborted || this.signal.aborted) {
          return reject(new PipelineAbortedError('Workflow aborted by user.'));
        }
        if (val && typeof val === 'object' && 'action' in val) {
          const obj = val as { action?: string; feedback?: string };
          if (obj.action === 'approve') return resolve({ action: 'approve' });
          if (obj.action === 'revise') {
            const feedback = typeof obj.feedback === 'string' ? obj.feedback.trim() : '';
            if (feedback || isDeployGate) {
              return resolve({ action: 'revise', feedback });
            }
          }
        }
        resolve({ action: 'cancel' });
      });
      this.emitUiEvent({
        type: 'gate_request',
        gateId,
        kind: 'review',
        title,
        description,
        isDeployGate,
        isInteractiveChat: options?.gateMeta?.isInteractiveChat,
        prUrl: options?.gateMeta?.prUrl,
      });
    });
  }

  promptInput(title: string, prompt: string, options?: PromptInputOptions): Promise<string> {
    if (this.signal.aborted) {
      return Promise.reject(new PipelineAbortedError('Workflow aborted by user.'));
    }
    const gateId = `gate-${++this.gateCounter}`;
    return new Promise<string>((resolve, reject) => {
      this.pendingGates.set(gateId, (val) => {
        if ((val as { __aborted?: boolean } | undefined)?.__aborted || this.signal.aborted) {
          return reject(new PipelineAbortedError('Workflow aborted by user.'));
        }
        resolve(typeof val === 'string' ? val : '');
      });
      this.emitUiEvent({
        type: 'gate_request',
        gateId,
        kind: 'input',
        title,
        description: prompt,
      });
    });
  }

  async generateCompletion(
    messages: ChatMessage[],
    tools: ToolDefinition[],
    tier: 'fast' | 'standard' | 'reasoning',
    meta?: CompletionMeta
  ): Promise<string> {
    if (this.signal.aborted) {
      throw new PipelineAbortedError('Workflow aborted by user.');
    }
    const requestId = `llm-${++this.reqCounter}`;
    const toolsByName = new Map<string, ToolDefinition>();
    for (const t of tools) {
      toolsByName.set(t.name, t);
    }
    const serializedTools = tools.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
    }));
    const { onTextDelta, onReasoningDelta, ...serializableMeta } = meta ?? {};

    return new Promise<string>((resolve, reject) => {
      this.pendingLlm.set(requestId, {
        resolve,
        reject,
        toolsByName,
        onTextDelta,
        onReasoningDelta,
      });
      emit({
        type: 'llm_request',
        requestId,
        messages,
        tools: serializedTools,
        tier,
        meta: serializableMeta,
        streamText: Boolean(onTextDelta),
        streamReasoning: Boolean(onReasoningDelta),
      });
    });
  }
}

async function runFlowInWorker(
  msg: FlowWorkerStartPayload,
  signal: AbortSignal,
  onAdapterReady: (adapter: IpcFlowHostAdapter) => void
): Promise<void> {
  const cfg = await loadHarnessConfig(msg.workspaceRoot).catch(() => undefined);
  const mcpManager = new McpClientManager(msg.workspaceRoot, { sandbox: cfg?.sandbox });
  const mcpTimeout = new Promise<ToolDefinition[]>((resolve) => {
    const t = setTimeout(() => resolve([]), 10_000);
    t.unref();
  });
  await Promise.race([
    mcpManager.start().catch(() => [] as ToolDefinition[]),
    mcpTimeout,
    new Promise<ToolDefinition[]>((_, reject) => {
      if (signal.aborted) {
        reject(new PipelineAbortedError('Workflow aborted by user.'));
        return;
      }
      signal.addEventListener(
        'abort',
        () => reject(new PipelineAbortedError('Workflow aborted by user.')),
        { once: true }
      );
    }),
  ]);

  const adapter = new IpcFlowHostAdapter(msg, signal, (role) => mcpManager.getTools(role));
  onAdapterReady(adapter);

  try {
    const flow = defaultFlowRegistry.require(msg.flowId);
    await flow.run(msg.userRequest, adapter, msg.options);
  } finally {
    const closeTimeout = new Promise<void>((resolve) => {
      const t = setTimeout(resolve, signal.aborted ? 2_000 : 10_000);
      t.unref();
    });
    await Promise.race([
      mcpManager.close().catch(() => {}),
      closeTimeout,
    ]);
  }
}

async function main(): Promise<void> {
  process.stdout.on('error', () => {});
  process.stdin.on('error', () => {});
  registerBuiltinFlows();
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  const abortController = new AbortController();
  let adapter: IpcFlowHostAdapter | undefined;
  let started = false;

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg: InboundMessage;
    try {
      msg = JSON.parse(trimmed) as InboundMessage;
    } catch {
      return;
    }

    if (msg.type === 'start' && !started) {
      started = true;
      runFlowInWorker(msg, abortController.signal, (a) => {
        adapter = a;
      })
        .then(() => {
          emit({ type: 'flow_finished', success: true });
          rl.close();
          process.exit(0);
        })
        .catch((err: unknown) => {
          const aborted = abortController.signal.aborted || err instanceof PipelineAbortedError;
          emit({
            type: 'flow_finished',
            success: false,
            aborted,
            error: err instanceof Error ? err.message : String(err),
          });
          rl.close();
          process.exit(0);
        });
      return;
    }

    if (msg.type === 'abort') {
      abortController.abort();
      adapter?.abortAllPending();
      return;
    }

    if (msg.type === 'gate_response' && adapter) {
      adapter.resolveGate(msg.gateId, msg.value);
      return;
    }

    if (msg.type === 'llm_delta' && adapter) {
      adapter.handleLlmDelta(msg.requestId, msg.kind, msg.delta);
      return;
    }

    if (msg.type === 'tool_call_request' && adapter) {
      void adapter.handleToolCallRequest(msg.requestId, msg.callId, msg.toolName, msg.args);
      return;
    }

    if (msg.type === 'llm_response' && adapter) {
      adapter.resolveLlm(msg.requestId, msg.content, msg.error);
    }
  });

  process.once('SIGTERM', () => {
    abortController.abort();
    adapter?.abortAllPending();
  });
}

main().catch((err) => {
  const message = err instanceof Error ? err.stack ?? err.message : String(err);
  try {
    process.stderr.write(`[flow-worker fatal] ${message}\n`);
  } catch {
    // Ignore broken stderr
  }
  emit({
    type: 'flow_finished',
    success: false,
    error: err instanceof Error ? err.message : String(err),
  });
  process.exit(1);
});
