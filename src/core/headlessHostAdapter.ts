import type { ContextWindowBreakdown } from './contextWindow';
import type {
  ApprovalOptions,
  ChatMessage,
  CompletionMeta,
  IdeHostAdapter,
  ModelUsageUpdate,
  PromptInputOptions,
  ReviewGateResult,
  ToolActivityUpdate,
  ToolDefinition,
} from './hostAdapter';
import type { WorkflowUsageSummary } from './usageTracker';

export interface HeadlessHostAdapterOptions {
  workspaceRoot: string;
  devOrg?: string;
  baseBranch?: string;
  skipTests?: boolean;
  useWorktrees?: boolean;
  signal?: AbortSignal;
  completionDriver: (
    messages: ChatMessage[],
    tools: ToolDefinition[],
    tier: 'fast' | 'standard' | 'reasoning',
    meta?: CompletionMeta
  ) => Promise<string>;
  onLog?: (line: string) => void;
  onProgress?: (status: string) => void;
  onToolActivity?: (activity: ToolActivityUpdate) => void;
  onModelUsed?: (usage: ModelUsageUpdate) => void;
  onContextWindow?: (breakdown: ContextWindowBreakdown) => void;
  onSpecUpdated?: (spec: unknown) => void;
  onUsageUpdated?: (usage: WorkflowUsageSummary) => void;
  externalToolsProvider?: () => ToolDefinition[];
}

/**
 * Non-interactive IdeHostAdapter for background factory workers.
 * Never blocks on stdin; auto-approves non-requireHuman gates and logs all output.
 */
export class HeadlessHostAdapter implements IdeHostAdapter {
  public workspaceRoot: string;
  public devOrg?: string;
  public baseBranch?: string;
  public skipTests?: boolean;
  public useWorktrees?: boolean;
  public readonly isHeadless = true;
  public signal?: AbortSignal;

  private readonly completionDriver: HeadlessHostAdapterOptions['completionDriver'];
  private readonly onLog?: (line: string) => void;
  private readonly onProgressCb?: (status: string) => void;
  private readonly onToolActivityCb?: (activity: ToolActivityUpdate) => void;
  private readonly onModelUsedCb?: (usage: ModelUsageUpdate) => void;
  private readonly onContextWindowCb?: (breakdown: ContextWindowBreakdown) => void;
  private readonly onSpecUpdatedCb?: (spec: unknown) => void;
  private readonly onUsageUpdatedCb?: (usage: WorkflowUsageSummary) => void;
  private readonly externalToolsProvider?: () => ToolDefinition[];

  constructor(options: HeadlessHostAdapterOptions) {
    this.workspaceRoot = options.workspaceRoot;
    this.devOrg = options.devOrg;
    this.baseBranch = options.baseBranch;
    this.skipTests = options.skipTests;
    this.useWorktrees = options.useWorktrees ?? true;
    this.signal = options.signal;
    this.completionDriver = options.completionDriver;
    this.onLog = options.onLog;
    this.onProgressCb = options.onProgress;
    this.onToolActivityCb = options.onToolActivity;
    this.onModelUsedCb = options.onModelUsed;
    this.onContextWindowCb = options.onContextWindow;
    this.onSpecUpdatedCb = options.onSpecUpdated;
    this.onUsageUpdatedCb = options.onUsageUpdated;
    this.externalToolsProvider = options.externalToolsProvider;
  }

  streamText(markdown: string): void {
    this.onLog?.(markdown);
  }

  reportProgress(status: string): void {
    this.onLog?.(`[progress] ${status}\n`);
    this.onProgressCb?.(status);
  }

  onSpecUpdated(spec: unknown): void {
    this.onSpecUpdatedCb?.(spec);
  }

  onToolActivity(activity: ToolActivityUpdate): void {
    this.onToolActivityCb?.(activity);
  }

  onModelUsed(usage: ModelUsageUpdate): void {
    this.onModelUsedCb?.(usage);
  }

  onContextWindow(breakdown: ContextWindowBreakdown): void {
    this.onContextWindowCb?.(breakdown);
  }

  onUsageUpdated(usage: WorkflowUsageSummary): void {
    this.onUsageUpdatedCb?.(usage);
  }

  async requestApproval(
    title: string,
    _description: string,
    options?: ApprovalOptions
  ): Promise<boolean> {
    if (options?.requireHuman) {
      this.onLog?.(`[gate:blocked] Human-only gate "${title}" cannot be auto-approved in headless worker mode.\n`);
      return false;
    }
    this.onLog?.(`[gate:approved] ${title}\n`);
    return true;
  }

  async requestReviewGate(
    title: string,
    _description: string,
    options?: ApprovalOptions
  ): Promise<ReviewGateResult> {
    if (options?.requireHuman) {
      this.onLog?.(`[review-gate:blocked] Human-only gate "${title}" requires interactive review.\n`);
      return { action: 'cancel' };
    }
    this.onLog?.(`[review-gate:approved] ${title}\n`);
    return { action: 'approve' };
  }

  async promptInput(
    title: string,
    _prompt: string,
    options?: PromptInputOptions
  ): Promise<string> {
    if (options?.requireHuman) {
      throw new Error(`Interactive input required for "${title}" in headless worker mode.`);
    }
    const resolved =
      options?.defaultValue ??
      options?.choices?.[0] ??
      'Proceed with best-practice defaults based on the provided specification.';
    this.onLog?.(`[prompt:auto] ${title} -> ${resolved}\n`);
    return resolved;
  }

  async generateCompletion(
    messages: ChatMessage[],
    tools: ToolDefinition[],
    tier: 'fast' | 'standard' | 'reasoning',
    meta?: CompletionMeta
  ): Promise<string> {
    return this.completionDriver(messages, tools, tier, meta);
  }

  getExternalTools(): ToolDefinition[] {
    return this.externalToolsProvider ? this.externalToolsProvider() : [];
  }
}
