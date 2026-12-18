import { ToolDefinition } from '../core/hostAdapter';

export const DEFAULT_MAX_TOOL_CALLS_PER_AGENT = 40;

export interface ToolBudgetOptions {
  maxToolCalls?: number;
  onToolCall?: (toolName: string, count: number, limit: number) => void;
  onBudgetExhausted?: (count: number, limit: number) => void;
}

/**
 * Wraps an agent's tool list with a per-invocation tool-call budget.
 * Once the budget is exhausted, subsequent tool calls return a structured failure
 * instructing the agent to finish immediately.
 */
export function wrapToolsWithBudget(
  tools: ToolDefinition[],
  options?: ToolBudgetOptions
): ToolDefinition[] {
  const limit = Math.max(1, options?.maxToolCalls ?? DEFAULT_MAX_TOOL_CALLS_PER_AGENT);
  let calls = 0;

  return tools.map((tool) => ({
    ...tool,
    execute: async (args: unknown) => {
      calls += 1;
      options?.onToolCall?.(tool.name, calls, limit);

      if (calls > limit) {
        options?.onBudgetExhausted?.(calls, limit);
        throw new Error(
          `Tool call budget exhausted (${limit} calls reached). Stop calling tools and return your final response immediately.`
        );
      }

      return tool.execute(args);
    },
  }));
}
