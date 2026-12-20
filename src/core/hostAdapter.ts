import type { z } from 'zod';
import type { ContextWindowBreakdown } from './contextWindow';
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

export interface CompletionMeta {
  role?: string;
  packageId?: string;
  sessionKey?: string;
  signal?: AbortSignal;
  onTextDelta?: (delta: string) => void;
}

export interface ModelUsageUpdate {
  role: string;
  packageId?: string;
  tier: 'fast' | 'standard' | 'reasoning';
  model: string;
  timestamp: string;
}

export interface IdeHostAdapter {
  workspaceRoot: string;
  devOrg?: string;
  baseBranch?: string;
  skipTests?: boolean;
  signal?: AbortSignal;
  streamText(markdown: string): void;
  reportProgress(status: string): void;
  onSpecUpdated?(spec: unknown): void;
  onPackageStatus?(update: PackageStatusUpdate): void;
  onToolActivity?(activity: ToolActivityUpdate): void;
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
