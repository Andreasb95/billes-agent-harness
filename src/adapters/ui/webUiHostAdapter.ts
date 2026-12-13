import {
  ApprovalOptions,
  ChatMessage,
  IdeHostAdapter,
  PromptInputOptions,
  ReviewGateResult,
  ToolDefinition,
} from '../../core/hostAdapter';

export type UiEvent =
  | { type: 'run_started'; featureRequest: string }
  | { type: 'status'; message: string; stageIndex: number }
  | { type: 'markdown'; chunk: string }
  | {
      type: 'gate_request';
      gateId: string;
      kind: 'approval' | 'review' | 'input';
      title: string;
      description: string;
      choices?: string[];
      defaultValue?: string;
      allowCustom?: boolean;
    }
  | { type: 'gate_resolved'; gateId: string }
  | { type: 'run_finished'; success: boolean; error?: string };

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

export class WebUiHostAdapter implements IdeHostAdapter {
  private pendingGates = new Map<string, (value: unknown) => void>();
  private gateCounter = 0;

  constructor(
    public readonly workspaceRoot: string,
    public readonly devOrg: string | undefined,
    public readonly baseBranch: string | undefined,
    private readonly emitEvent: (event: UiEvent) => void,
    private readonly llmClient: (
      messages: ChatMessage[],
      tools: ToolDefinition[],
      tier: 'fast' | 'standard' | 'reasoning'
    ) => Promise<string>,
    private readonly externalToolsProvider?: () => ToolDefinition[]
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

  requestApproval(title: string, description: string, _options?: ApprovalOptions): Promise<boolean> {
    const gateId = `gate-${++this.gateCounter}`;
    return new Promise<boolean>((resolve) => {
      this.pendingGates.set(gateId, (val) => resolve(Boolean(val)));
      this.emitEvent({
        type: 'gate_request',
        gateId,
        kind: 'approval',
        title,
        description,
      });
    });
  }

  requestReviewGate(title: string, description: string, _options?: ApprovalOptions): Promise<ReviewGateResult> {
    const gateId = `gate-${++this.gateCounter}`;
    return new Promise<ReviewGateResult>((resolve) => {
      this.pendingGates.set(gateId, (val) => {
        if (val && typeof val === 'object' && 'action' in val) {
          const obj = val as { action?: string; feedback?: string };
          if (obj.action === 'approve') return resolve({ action: 'approve' });
          if (obj.action === 'revise' && typeof obj.feedback === 'string' && obj.feedback.trim()) {
            return resolve({ action: 'revise', feedback: obj.feedback.trim() });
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
      });
    });
  }

  promptInput(title: string, prompt: string, options?: PromptInputOptions): Promise<string> {
    const gateId = `gate-${++this.gateCounter}`;
    return new Promise<string>((resolve, reject) => {
      this.pendingGates.set(gateId, (val) => {
        const str = typeof val === 'string' ? val.trim() : '';
        if (!str) {
          reject(new Error(`No input provided for "${title}".`));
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
      });
    });
  }

  resolveGate(gateId: string, value: unknown): boolean {
    const resolver = this.pendingGates.get(gateId);
    if (!resolver) return false;
    this.pendingGates.delete(gateId);
    this.emitEvent({ type: 'gate_resolved', gateId });
    resolver(value);
    return true;
  }

  cancelAllGates(): void {
    for (const [gateId, resolver] of this.pendingGates) {
      this.emitEvent({ type: 'gate_resolved', gateId });
      resolver(false);
    }
    this.pendingGates.clear();
  }

  generateCompletion(
    messages: ChatMessage[],
    tools: ToolDefinition[],
    tier: 'fast' | 'standard' | 'reasoning'
  ): Promise<string> {
    return this.llmClient(messages, tools, tier);
  }

  getExternalTools(): ToolDefinition[] {
    return this.externalToolsProvider ? this.externalToolsProvider() : [];
  }
}
