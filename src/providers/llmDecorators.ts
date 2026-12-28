import { ToolDefinition } from '../core/hostAdapter';

export const DEFAULT_MAX_TOOL_CALLS_PER_AGENT = 40;
export const DEFAULT_MAX_PARALLEL_TOOL_CALLS = 8;
export const DEFAULT_SERIALIZED_TOOLS = ['sf_cli', 'sf_deploy', 'lwc_jest'] as const;

export interface ToolBudgetOptions {
  maxToolCalls?: number;
  onToolCall?: (toolName: string, count: number, limit: number) => void;
  onBudgetExhausted?: (count: number, limit: number) => void;
}

export interface ToolConcurrencyGateOptions {
  maxParallelToolCalls?: number;
  serializedTools?: Iterable<string>;
}

export interface ToolConcurrencyGate {
  run: <T>(toolName: string, fn: () => Promise<T>) => Promise<T>;
}

/**
 * Creates a concurrency gate that caps simultaneous tool executions at `maxParallelToolCalls`
 * while serializing heavy/stateful tools (e.g. `sf_cli`, `sf_deploy`, `lwc_jest`) so they
 * never contend on org or workspace locks.
 */
export function createToolConcurrencyGate(options?: ToolConcurrencyGateOptions): ToolConcurrencyGate {
  const maxParallel = Math.max(1, options?.maxParallelToolCalls ?? DEFAULT_MAX_PARALLEL_TOOL_CALLS);
  const serializedSet = new Set(options?.serializedTools ?? DEFAULT_SERIALIZED_TOOLS);

  let active = 0;
  const waiters: Array<() => void> = [];
  let serializedChain: Promise<void> = Promise.resolve();

  const acquireSlot = async (): Promise<void> => {
    if (active < maxParallel) {
      active += 1;
      return;
    }
    await new Promise<void>((resolve) => waiters.push(resolve));
    active += 1;
  };

  const releaseSlot = (): void => {
    active = Math.max(0, active - 1);
    const next = waiters.shift();
    if (next) {
      next();
    }
  };

  const runWithSlot = async <T>(fn: () => Promise<T>): Promise<T> => {
    await acquireSlot();
    try {
      return await fn();
    } finally {
      releaseSlot();
    }
  };

  return {
    run: <T>(toolName: string, fn: () => Promise<T>): Promise<T> => {
      if (!serializedSet.has(toolName)) {
        return runWithSlot(fn);
      }
      const next = serializedChain.then(() => runWithSlot(fn));
      serializedChain = next.then(
        () => undefined,
        () => undefined
      );
      return next;
    },
  };
}

/**
 * Wraps a tool list with a shared concurrency gate so parallel tool-call dispatches
 * (e.g. from `@github/copilot-sdk`) respect `maxParallelToolCalls` and heavy-tool serialization.
 */
export function wrapToolsWithConcurrencyGate(
  tools: ToolDefinition[],
  options?: ToolConcurrencyGateOptions
): ToolDefinition[] {
  const gate = createToolConcurrencyGate(options);
  return tools.map((tool) => ({
    ...tool,
    execute: (args: unknown) => gate.run(tool.name, () => tool.execute(args)),
  }));
}

/**
 * Executes a batch of LLM tool calls in parallel under a concurrency gate,
 * preserving the input order of results.
 */
export async function executeToolBatch<TInput, TOutput>(
  items: TInput[],
  options: {
    getToolName: (item: TInput) => string;
    worker: (item: TInput, index: number) => Promise<TOutput>;
    gate?: ToolConcurrencyGate;
    maxParallelToolCalls?: number;
    serializedTools?: Iterable<string>;
    onBatchComplete?: (info: { batchSize: number; durationMs: number }) => void;
  }
): Promise<TOutput[]> {
  const gate =
    options.gate ??
    createToolConcurrencyGate({
      maxParallelToolCalls: options.maxParallelToolCalls,
      serializedTools: options.serializedTools,
    });
  const startedAt = Date.now();
  const results = await Promise.all(
    items.map((item, idx) => gate.run(options.getToolName(item), () => options.worker(item, idx)))
  );
  if (items.length > 1) {
    options.onBatchComplete?.({ batchSize: items.length, durationMs: Date.now() - startedAt });
  }
  return results;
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
