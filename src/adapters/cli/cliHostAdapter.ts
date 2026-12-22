import { stdin as input, stdout as output } from 'node:process';
import * as readline from 'node:readline/promises';
import { ROLE_POLICIES, SddRole, isToolAllowed } from '../../config/agentPolicies';
import {
  ApprovalOptions,
  ChatMessage,
  CompletionMeta,
  IdeHostAdapter,
  ModelUsageUpdate,
  PromptInputOptions,
  ReviewGateResult,
  ToolActivityUpdate,
  ToolDefinition,
} from '../../core/hostAdapter';

export class CliHostAdapter implements IdeHostAdapter {
  public useWorktrees?: boolean;

  constructor(
    public workspaceRoot: string,
    public readonly devOrg: string | undefined,
    public readonly baseBranch: string | undefined,
    private readonly autoApprove: boolean,
    private readonly llmClient: (
      messages: ChatMessage[],
      tools: ToolDefinition[],
      tier: 'fast' | 'standard' | 'reasoning',
      meta?: CompletionMeta
    ) => Promise<string>,
    public readonly skipTests?: boolean,
    private readonly toolActivityListener?: (activity: ToolActivityUpdate) => void,
    private readonly externalToolsProvider?: (role?: SddRole) => ToolDefinition[]
  ) {}

  onToolActivity(activity: ToolActivityUpdate): void {
    this.toolActivityListener?.(activity);
  }

  streamText(markdown: string): void {
    process.stdout.write(markdown);
  }

  reportProgress(status: string): void {
    console.log(`\n\x1b[36m${status}\x1b[0m`);
  }

  async requestApproval(title: string, description: string, options?: ApprovalOptions): Promise<boolean> {
    if (this.autoApprove && !options?.requireHuman) {
      console.log(`\n\x1b[33m[Auto-Approved] ${title}\x1b[0m`);
      return true;
    }

    const rl = readline.createInterface({ input, output });
    try {
      console.log(`\n\x1b[33m[Approval Required] ${title}: ${description}\x1b[0m`);
      const ans = await rl.question('Proceed? (y/N): ');
      return ['y', 'yes'].includes(ans.trim().toLowerCase());
    } finally {
      rl.close();
    }
  }

  async requestReviewGate(
    title: string,
    description: string,
    options?: ApprovalOptions
  ): Promise<ReviewGateResult> {
    if (this.autoApprove && !options?.requireHuman) {
      console.log(`\n\x1b[33m[Auto-Approved] ${title}\x1b[0m`);
      return { action: 'approve' };
    }

    const rl = readline.createInterface({ input, output });
    try {
      console.log(`\n\x1b[33m[Review Gate] ${title}: ${description}\x1b[0m`);
      const ans = (await rl.question('Approve (y), Revise with feedback (r), or Cancel (n)? [y/r/N]: '))
        .trim()
        .toLowerCase();

      if (ans === 'y' || ans === 'yes') {
        return { action: 'approve' };
      }
      if (ans === 'r' || ans === 'revise') {
        const feedback = (await rl.question('Enter feedback for revision: ')).trim();
        if (!feedback) {
          return { action: 'cancel' };
        }
        return { action: 'revise', feedback };
      }
      return { action: 'cancel' };
    } finally {
      rl.close();
    }
  }

  async promptInput(title: string, prompt: string, options?: PromptInputOptions): Promise<string> {
    if (this.autoApprove && !options?.requireHuman && options?.defaultValue) {
      console.log(`\n\x1b[33m[Auto-Selected] ${title}: ${options.defaultValue}\x1b[0m`);
      return options.defaultValue;
    }

    const rl = readline.createInterface({ input, output });
    try {
      console.log(`\n\x1b[33m[Input Required] ${title}\x1b[0m`);
      console.log(prompt);

      const choices = options?.choices ?? [];
      if (choices.length > 0) {
        choices.forEach((choice, idx) => {
          const defaultTag = choice === options?.defaultValue ? ' (default)' : '';
          console.log(`  [${idx + 1}] ${choice}${defaultTag}`);
        });
      }

      const defaultHint = options?.defaultValue ? ` [default: ${options.defaultValue}]` : '';
      const raw = (await rl.question(`Enter choice number or value${defaultHint}: `)).trim();

      if (!raw && options?.defaultValue) {
        return options.defaultValue;
      }

      if (choices.length > 0 && /^\d+$/.test(raw)) {
        const index = Number(raw) - 1;
        if (index >= 0 && index < choices.length) {
          return choices[index];
        }
      }

      if (raw) {
        return raw;
      }

      throw new Error(`No input provided for "${title}".`);
    } finally {
      rl.close();
    }
  }

  onModelUsed(usage: ModelUsageUpdate): void {
    const pkgLabel = usage.packageId ? ` (${usage.packageId})` : '';
    console.log(`\n[model] ${usage.role}${pkgLabel}: ${usage.model} [${usage.tier}]`);
  }

  generateCompletion(
    messages: ChatMessage[],
    tools: ToolDefinition[],
    tier: 'fast' | 'standard' | 'reasoning',
    meta?: CompletionMeta
  ): Promise<string> {
    return this.llmClient(messages, tools, tier, meta);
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
