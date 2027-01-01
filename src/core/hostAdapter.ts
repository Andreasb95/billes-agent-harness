import type { z } from 'zod';
import type { ContextWindowBreakdown } from './contextWindow';
import type { HarnessLifecycleSink } from './lifecycleEvents';
import type { RoutingDecision } from './modelRouter';
import type { QuarantineStore } from './quarantineStore';
import type { WorkflowUsageSummary } from './usageTracker';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** Optional Zod schema for runtime argument validation and SDK `defineTool` integration. */
  zodSchema?: z.ZodType<unknown>;
  execute: (args: unknown) => Promise<unknown>;
}

export interface GateMeta {
  isDeployGate?: boolean;
  isOrgSelectionGate?: boolean;
  isInteractiveChat?: boolean;
  prUrl?: string;
}

export interface ApprovalOptions {
  /** When true, --yes / auto-approve flags MUST NOT skip human confirmation. */
  requireHuman?: boolean;
  gateMeta?: GateMeta;
}

export interface PromptInputOptions {
  defaultValue?: string;
  choices?: string[];
  allowCustom?: boolean;
  /** When true, --yes / auto-approve flags MUST NOT skip human input. */
  requireHuman?: boolean;
  gateMeta?: GateMeta;
}

export interface ReviewGateResult {
  action: 'approve' | 'revise' | 'cancel';
  feedback?: string;
}

export interface PackageStatusUpdate {
  packageId: string;
  kind: 'developer' | 'tester';
  title: string;
  specialty?: string;
  status: 'pending' | 'running' | 'passed' | 'failed';
  cycle: number;
  errorSummary?: string;
}

export interface ToolActivityUpdate {
  id: string;
  role: string;
  packageId?: string;
  toolName: string;
  summary: string;
  status: 'running' | 'done' | 'error';
  durationMs?: number;
  timestamp: string;
}

export interface ReasoningActivityUpdate {
  id: string;
  role: string;
  packageId?: string;
  text: string;
  status: 'running' | 'done';
  timestamp: string;
}

export interface StructuredOutputSchemaSpec {
  name: string;
  schema: Record<string, unknown>;
  zodSchema?: z.ZodType<unknown>;
}

export interface CompletionMeta {
  role?: string;
  packageId?: string;
  sessionKey?: string;
  signal?: AbortSignal;
  onTextDelta?: (delta: string) => void;
  onReasoningDelta?: (delta: string) => void;
  attemptNumber?: number;
  escalationReason?: string;
  previousAttemptFailed?: boolean;
  complexity?: 'low' | 'medium' | 'high';
  flowMode?: 'sdd' | 'system-design' | 'build-on-the-go';
  fileCount?: number;
  specialty?: string;
  modelOverride?: string;
  routingDecision?: RoutingDecision;
  reasoningEffort?: 'low' | 'medium' | 'high';
  thinkingBudgetTokens?: number;
  responseSchema?: StructuredOutputSchemaSpec;
  workspaceRoot?: string;
  promptCacheKey?: string;
}

export interface ModelUsageUpdate {
  role: string;
  packageId?: string;
  tier: 'fast' | 'standard' | 'reasoning';
  model: string;
  timestamp: string;
  routingDecision?: RoutingDecision;
}

export interface IdeHostAdapter {
  workspaceRoot: string;
  runId?: string;
  devOrg?: string;
  baseBranch?: string;
  skipTests?: boolean;
  useWorktrees?: boolean;
  isHeadless?: boolean;
  signal?: AbortSignal;
  lifecycle?: HarnessLifecycleSink;
  quarantineStore?: QuarantineStore;
  /** Optional file IO backend; set by IDE hosts so agents see editor buffers. */
  fileBackend?: import('./fileBackend').FileBackend;
  /** Optional IDE terminal + permission prompt for run_workspace_command. */
  commandHost?: import('../tools/workspaceCommandTool').CommandHost;
  registerAgentAbortSignal?(agentId: string, role: string): AbortSignal;
  unregisterAgentAbortSignal?(agentId: string): void;
  streamText(markdown: string): void;
  reportProgress(status: string): void;
  onSpecUpdated?(spec: unknown): void;
  onPackageStatus?(update: PackageStatusUpdate): void;
  onToolActivity?(activity: ToolActivityUpdate): void;
  onReasoningActivity?(activity: ReasoningActivityUpdate): void;
  onModelUsed?(usage: ModelUsageUpdate): void;
  onUsageUpdated?(usage: WorkflowUsageSummary): void;
  onContextWindow?(breakdown: ContextWindowBreakdown): void;
  onCycleUpdate?(cycle: number, maxCycles: number): void;
  requestApproval(title: string, description: string, options?: ApprovalOptions): Promise<boolean>;
  requestReviewGate?(title: string, description: string, options?: ApprovalOptions): Promise<ReviewGateResult>;
  promptInput(title: string, prompt: string, options?: PromptInputOptions): Promise<string>;
  generateCompletion(
    messages: ChatMessage[],
    tools: ToolDefinition[],
    tier: 'fast' | 'standard' | 'reasoning',
    meta?: CompletionMeta
  ): Promise<string>;
  closeSession?(sessionKey: string): Promise<void>;
  getExternalTools?(): ToolDefinition[];
}
