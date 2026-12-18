export class BudgetExceededError extends Error {
  constructor(
    message: string,
    public readonly summary: WorkflowUsageSummary
  ) {
    super(message);
    this.name = 'BudgetExceededError';
  }
}

export interface UsageEventInput {
  role: string;
  packageId?: string;
  model?: string;
  inputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  outputTokens?: number;
  aiCredits?: number;
}

export interface AgentUsageRecord {
  key: string;
  role: string;
  packageId?: string;
  model?: string;
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  aiCredits: number;
  calls: number;
  toolCalls: number;
}

export interface WorkflowUsageSummary {
  totalInputTokens: number;
  totalCacheReadTokens: number;
  totalCacheWriteTokens: number;
  totalOutputTokens: number;
  totalAiCredits: number;
  totalCalls: number;
  totalToolCalls: number;
  maxCreditsPerRun?: number;
  maxTokensPerRun?: number;
  byAgent: Record<string, AgentUsageRecord>;
}

export interface UsageTrackerOptions {
  maxCreditsPerRun?: number;
  maxTokensPerRun?: number;
}

/**
 * Tracks per-agent and per-run token consumption, cache hits, tool calls, and AI credits.
 */
export class UsageTracker {
  private readonly agents = new Map<string, AgentUsageRecord>();
  private readonly maxCreditsPerRun?: number;
  private readonly maxTokensPerRun?: number;

  constructor(options?: UsageTrackerOptions) {
    this.maxCreditsPerRun = options?.maxCreditsPerRun;
    this.maxTokensPerRun = options?.maxTokensPerRun;
  }

  private getOrCreate(role: string, packageId?: string): AgentUsageRecord {
    const key = packageId ? `${role}:${packageId}` : role;
    let rec = this.agents.get(key);
    if (!rec) {
      rec = {
        key,
        role,
        ...(packageId ? { packageId } : {}),
        inputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 0,
        aiCredits: 0,
        calls: 0,
        toolCalls: 0,
      };
      this.agents.set(key, rec);
    }
    return rec;
  }

  recordUsage(input: UsageEventInput): WorkflowUsageSummary {
    const rec = this.getOrCreate(input.role, input.packageId);
    if (input.model) rec.model = input.model;
    rec.inputTokens += input.inputTokens ?? 0;
    rec.cacheReadTokens += input.cacheReadTokens ?? 0;
    rec.cacheWriteTokens += input.cacheWriteTokens ?? 0;
    rec.outputTokens += input.outputTokens ?? 0;
    rec.aiCredits += input.aiCredits ?? 0;
    rec.calls += 1;

    const summary = this.getSummary();
    this.checkBudget(summary);
    return summary;
  }

  recordToolCall(role: string, packageId?: string): WorkflowUsageSummary {
    const rec = this.getOrCreate(role, packageId);
    rec.toolCalls += 1;
    return this.getSummary();
  }

  checkBudget(summary: WorkflowUsageSummary = this.getSummary()): void {
    if (this.maxCreditsPerRun !== undefined && summary.totalAiCredits > this.maxCreditsPerRun) {
      throw new BudgetExceededError(
        `Run AI credit budget exceeded (${summary.totalAiCredits.toFixed(4)} > ${this.maxCreditsPerRun}).`,
        summary
      );
    }
    const uncachedInput = Math.max(0, summary.totalInputTokens - summary.totalCacheReadTokens);
    const effectiveInput = uncachedInput + Math.round(summary.totalCacheReadTokens * 0.1);
    const totalTokens = effectiveInput + summary.totalOutputTokens;
    if (this.maxTokensPerRun !== undefined && totalTokens > this.maxTokensPerRun) {
      throw new BudgetExceededError(
        `Run token budget exceeded (${totalTokens} > ${this.maxTokensPerRun}).`,
        summary
      );
    }
  }

  getSummary(): WorkflowUsageSummary {
    let totalInputTokens = 0;
    let totalCacheReadTokens = 0;
    let totalCacheWriteTokens = 0;
    let totalOutputTokens = 0;
    let totalAiCredits = 0;
    let totalCalls = 0;
    let totalToolCalls = 0;
    const byAgent: Record<string, AgentUsageRecord> = {};

    for (const [key, rec] of this.agents.entries()) {
      totalInputTokens += rec.inputTokens;
      totalCacheReadTokens += rec.cacheReadTokens;
      totalCacheWriteTokens += rec.cacheWriteTokens;
      totalOutputTokens += rec.outputTokens;
      totalAiCredits += rec.aiCredits;
      totalCalls += rec.calls;
      totalToolCalls += rec.toolCalls;
      byAgent[key] = { ...rec };
    }

    return {
      totalInputTokens,
      totalCacheReadTokens,
      totalCacheWriteTokens,
      totalOutputTokens,
      totalAiCredits,
      totalCalls,
      totalToolCalls,
      ...(this.maxCreditsPerRun !== undefined ? { maxCreditsPerRun: this.maxCreditsPerRun } : {}),
      ...(this.maxTokensPerRun !== undefined ? { maxTokensPerRun: this.maxTokensPerRun } : {}),
      byAgent,
    };
  }
}
