export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  execute: (args: unknown) => Promise<unknown>;
}

export interface ApprovalOptions {
  /** When true, --yes / auto-approve flags MUST NOT skip human confirmation. */
  requireHuman?: boolean;
}

export interface PromptInputOptions {
  defaultValue?: string;
  choices?: string[];
  allowCustom?: boolean;
  /** When true, --yes / auto-approve flags MUST NOT skip human input. */
  requireHuman?: boolean;
}

export interface ReviewGateResult {
  action: 'approve' | 'revise' | 'cancel';
  feedback?: string;
}

export interface IdeHostAdapter {
  workspaceRoot: string;
  devOrg?: string;
  baseBranch?: string;
  streamText(markdown: string): void;
  reportProgress(status: string): void;
  requestApproval(title: string, description: string, options?: ApprovalOptions): Promise<boolean>;
  requestReviewGate?(title: string, description: string, options?: ApprovalOptions): Promise<ReviewGateResult>;
  promptInput(title: string, prompt: string, options?: PromptInputOptions): Promise<string>;
  generateCompletion(
    messages: ChatMessage[],
    tools: ToolDefinition[],
    tier: 'fast' | 'standard' | 'reasoning'
  ): Promise<string>;
  getExternalTools?(): ToolDefinition[];
}
