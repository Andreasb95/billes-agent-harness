import { ROLE_POLICIES, SddRole, isToolAllowed } from '../../config/agentPolicies';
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
} from '../../core/hostAdapter';
import { ContextWindowBreakdown } from '../../core/contextWindow';
import { SpecSession } from '../../core/specStore';
import { PipelineAbortedError } from '../../core/telemetry';
import { WorkflowUsageSummary } from '../../core/usageTracker';
import { GateRequestEvent, UiEvent } from './uiEvents';

const ABORT_GATE_SENTINEL = Symbol('ABORT_GATE_SENTINEL');

export type { UiEvent } from './uiEvents';

function inferStageIndex(status: string): number {
  const s = status.toLowerCase();
  if (s.includes('business developer')) {
    return 0;
  }
  if (s.includes('architect') || s.includes('branch')) {
    return 1;
  }
  if (s.includes('shared sandbox')) {
    return 2;
  }
  if (s.includes('developer') || s.includes('compiling')) {
    return 3;
  }
  if (s.includes('tester') || s.includes('validation') || s.includes('apex tests')) {
    return 4;
  }
  if (s.includes('reviewer') || s.includes('quality') || s.includes('pushing')) {
    return 5;
  }
  if (s.includes('deploy')) {
    return 6;
  }
  return -1;
}

export class WebUiHostAdapter implements IdeHostAdapter {
  public useWorktrees?: boolean;
  public commandHost?: import('../../tools/workspaceCommandTool').CommandHost;
  public fileBackend?: import('../../core/fileBackend').FileBackend;
  private pendingGates = new Map<string, (value: unknown) => void>();
  private gateCounter = 0;

  constructor(
    public workspaceRoot: string,
    public readonly devOrg: string | undefined,
    public readonly baseBranch: string | undefined,
    private readonly emitEvent: (event: UiEvent) => void,
    private readonly llmClient: (
      messages: ChatMessage[],
      tools: ToolDefinition[],
      tier: 'fast' | 'standard' | 'reasoning',
      meta?: CompletionMeta
    ) => Promise<string>,
    private readonly externalToolsProvider?: (role?: SddRole) => ToolDefinition[],
    public readonly signal?: AbortSignal,
    public readonly skipTests?: boolean
  ) {}

  streamText(markdown: string): void {
    this.emitEvent({ type: 'markdown', chunk: markdown });
  }

  reportProgress(status: string): void {
    this.emitEvent({
      type: 'status',
      message: status,
      stageIndex: inferStageIndex(status),
    });
  }

  onSpecUpdated(spec: unknown): void {
    if (spec && typeof spec === 'object') {
      this.emitEvent({ type: 'spec_updated', spec: spec as SpecSession });
    }
  }

  onPackageStatus(update: PackageStatusUpdate): void {
    this.emitEvent({ type: 'package_status', ...update });
  }

  onToolActivity(activity: ToolActivityUpdate): void {
    this.emitEvent({ type: 'tool_activity', ...activity });
  }

  onReasoningActivity(activity: ReasoningActivityUpdate): void {
    this.emitEvent({ type: 'reasoning_activity', ...activity });
  }

  onModelUsed(usage: ModelUsageUpdate): void {
    this.emitEvent({ type: 'model_used', ...usage });
  }

  onUsageUpdated(usage: WorkflowUsageSummary): void {
    this.emitEvent({ type: 'workflow_usage', usage });
  }

  onContextWindow(breakdown: ContextWindowBreakdown): void {
    this.emitEvent({ type: 'context_window', breakdown });
  }

  onCycleUpdate(cycle: number, maxCycles: number): void {
    this.emitEvent({ type: 'cycle_update', cycle, maxCycles });
  }

  requestApproval(title: string, description: string, options?: ApprovalOptions): Promise<boolean> {
    if (this.signal?.aborted) {
      return Promise.reject(new PipelineAbortedError('Workflow aborted by user.'));
    }
    const gateId = `gate-${++this.gateCounter}`;
    return new Promise<boolean>((resolve, reject) => {
      this.pendingGates.set(gateId, (val) => {
        if (val === ABORT_GATE_SENTINEL || this.signal?.aborted) {
          return reject(new PipelineAbortedError('Workflow aborted by user.'));
        }
        resolve(Boolean(val));
      });
      const ev: GateRequestEvent = {
        type: 'gate_request',
        gateId,
        kind: 'approval',
        title,
        description,
        isDeployGate: options?.gateMeta?.isDeployGate,
      };
      this.emitEvent(ev);
    });
  }

  requestReviewGate(title: string, description: string, options?: ApprovalOptions): Promise<ReviewGateResult> {
    if (this.signal?.aborted) {
      return Promise.reject(new PipelineAbortedError('Workflow aborted by user.'));
    }
    const gateId = `gate-${++this.gateCounter}`;
    const isDeployGate = options?.gateMeta?.isDeployGate;
    return new Promise<ReviewGateResult>((resolve, reject) => {
      this.pendingGates.set(gateId, (val) => {
        if (val === ABORT_GATE_SENTINEL || this.signal?.aborted) {
          return reject(new PipelineAbortedError('Workflow aborted by user.'));
        }
        if (val && typeof val === 'object' && 'action' in val) {
          const obj = val as { action?: string; feedback?: string };
          if (obj.action === 'approve') {
            return resolve({ action: 'approve' });
          }
          if (obj.action === 'revise') {
            const feedback = typeof obj.feedback === 'string' ? obj.feedback.trim() : '';
            if (feedback || isDeployGate) {
              return resolve({ action: 'revise', feedback });
            }
          }
        }
        resolve({ action: 'cancel' });
      });
      this.emitEvent({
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
    if (this.signal?.aborted) {
      return Promise.reject(new PipelineAbortedError('Workflow aborted by user.'));
    }
    const gateId = `gate-${++this.gateCounter}`;
    return new Promise<string>((resolve, reject) => {
      this.pendingGates.set(gateId, (val) => {
        if (val === ABORT_GATE_SENTINEL || this.signal?.aborted) {
          return reject(new PipelineAbortedError('Workflow aborted by user.'));
        }
        const str = typeof val === 'string' ? val.trim() : '';
        if (!str) {
          if (options?.defaultValue) {
            resolve(options.defaultValue);
          } else {
            reject(new Error(`No input provided for "${title}".`));
          }
        } else {
          resolve(str);
        }
      });
      this.emitEvent({
        type: 'gate_request',
        gateId,
        kind: 'input',
        title,
        description: prompt,
        choices: options?.choices,
        defaultValue: options?.defaultValue,
        allowCustom: options?.allowCustom,
        isOrgSelectionGate: options?.gateMeta?.isOrgSelectionGate,
      });
    });
  }

  resolveGate(gateId: string, value: unknown): boolean {
    const resolver = this.pendingGates.get(gateId);
    if (!resolver) {
      return false;
    }
    this.pendingGates.delete(gateId);
    this.emitEvent({ type: 'gate_resolved', gateId });
    resolver(value);
    return true;
  }

  cancelAllGates(): void {
    const sentinel = this.signal?.aborted ? ABORT_GATE_SENTINEL : false;
    for (const [gateId, resolver] of this.pendingGates) {
      this.emitEvent({ type: 'gate_resolved', gateId });
      resolver(sentinel);
    }
    this.pendingGates.clear();
  }

  generateCompletion(
    messages: ChatMessage[],
    tools: ToolDefinition[],
    tier: 'fast' | 'standard' | 'reasoning',
    meta?: CompletionMeta
  ): Promise<string> {
    const effectiveMeta = this.signal && !meta?.signal ? { ...meta, signal: this.signal } : meta;
    return this.llmClient(messages, tools, tier, effectiveMeta);
  }

  getExternalTools(role?: SddRole): ToolDefinition[] {
    const raw = this.externalToolsProvider ? this.externalToolsProvider(role) : [];
    if (!role) {
      return raw;
    }
    const allowedPatterns = ROLE_POLICIES[role]?.allowedTools ?? [];
    return raw.filter((t) => isToolAllowed(t.name, allowedPatterns));
  }
}
