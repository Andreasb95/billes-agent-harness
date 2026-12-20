import { ContextWindowBreakdown, computeContextWindowBreakdown } from '../core/contextWindow';
import { ChatMessage, CompletionMeta, ToolDefinition } from '../core/hostAdapter';
import { ModelSelectionEvent, UsageReportedEvent } from './copilotCliProvider';

export type DirectApiProviderKind = 'anthropic' | 'openai' | 'gemini';

export interface DirectApiProviderOptions {
  provider: DirectApiProviderKind;
  apiKey?: string;
  baseUrl?: string;
  modelOverride?: string;
  tierModels?: {
    fast?: string;
    standard?: string;
    reasoning?: string;
    roles?: Record<string, string>;
  };
  timeoutMs?: number;
  maxAgentTurns?: number;
  maxHttpRetries?: number;
  retryBaseDelayMs?: number;
  enablePromptCaching?: boolean;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  onModelSelected?: (event: ModelSelectionEvent) => void;
  onUsage?: (event: UsageReportedEvent) => void;
  onContextWindow?: (breakdown: ContextWindowBreakdown) => void;
}

export interface LoopParams {
  apiKey: string;
  baseUrl: string;
  model: string;
  role: string;
  meta?: CompletionMeta;
  messages: ChatMessage[];
  tools: ToolDefinition[];
  enableCaching?: boolean;
  maxTurns: number;
  timeoutMs: number;
  fetchFn: typeof fetch;
  options: DirectApiProviderOptions;
}

const MAX_PROMPT_TOKENS_BY_PROVIDER: Record<DirectApiProviderKind, number> = {
  anthropic: 200_000,
  openai: 128_000,
  gemini: 1_000_000,
};

const RETRYABLE_HTTP_STATUSES = new Set([429, 500, 502, 503, 504, 529]);

export async function executeAgentTool(
  tools: ToolDefinition[],
  name: string,
  args: unknown
): Promise<{ text: string; isError: boolean }> {
  const tool = tools.find((t) => t.name === name);
  if (!tool) {
    return { text: JSON.stringify({ error: `Unknown tool: "${name}"` }), isError: true };
  }
  try {
    const out = await tool.execute(args ?? {});
    const text = typeof out === 'string' ? out : JSON.stringify(out);
    const hasErrField = Boolean(out && typeof out === 'object' && 'error' in out && (out as { error?: unknown }).error);
    return { text, isError: hasErrField };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { text: msg, isError: true };
  }
}

function parseRetryAfterMs(headerVal: string | null): number | undefined {
  if (!headerVal) {
    return undefined;
  }
  const seconds = Number(headerVal);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(30_000, Math.round(seconds * 1000));
  }
  const dateMs = Date.parse(headerVal);
  if (Number.isFinite(dateMs)) {
    return Math.min(30_000, Math.max(0, dateMs - Date.now()));
  }
  return undefined;
}

async function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    return;
  }
  if (signal?.aborted) {
    throw signal.reason instanceof Error ? signal.reason : new Error('Request aborted.');
  }
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason instanceof Error ? signal.reason : new Error('Request aborted.'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function fetchJsonWithRetry<T>(params: {
  providerLabel: string;
  url: string;
  init: Omit<RequestInit, 'signal'>;
  timeoutMs: number;
  externalSignal?: AbortSignal;
  maxRetries?: number;
  baseDelayMs?: number;
  fetchFn: typeof fetch;
}): Promise<T> {
  const maxRetries = Math.max(0, params.maxRetries ?? 3);
  const baseDelayMs = Math.max(0, params.baseDelayMs ?? 1000);

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (params.externalSignal?.aborted) {
      throw params.externalSignal.reason instanceof Error
        ? params.externalSignal.reason
        : new Error('Request aborted.');
    }

    const timeoutSignal = AbortSignal.timeout(params.timeoutMs);
    const signal = params.externalSignal
      ? AbortSignal.any([timeoutSignal, params.externalSignal])
      : timeoutSignal;

    try {
      const res = await params.fetchFn(params.url, { ...params.init, signal });
      if (res.ok) {
        return (await res.json()) as T;
      }

      const errBody = await res.text();
      if (attempt < maxRetries && RETRYABLE_HTTP_STATUSES.has(res.status)) {
        const retryAfter = parseRetryAfterMs(res.headers.get('retry-after'));
        const jitter = baseDelayMs > 0 ? Math.floor(Math.random() * Math.min(250, baseDelayMs)) : 0;
        const delayMs = retryAfter ?? Math.min(30_000, baseDelayMs * 2 ** attempt) + jitter;
        await sleepWithAbort(delayMs, params.externalSignal);
        continue;
      }

      throw new Error(`${params.providerLabel} API HTTP ${res.status}: ${errBody.slice(0, 800)}`);
    } catch (err: unknown) {
      if (params.externalSignal?.aborted) {
        throw err;
      }
      const isHttpError = err instanceof Error && err.message.startsWith(`${params.providerLabel} API HTTP `);
      if (isHttpError || attempt >= maxRetries) {
        throw err;
      }
      const jitter = baseDelayMs > 0 ? Math.floor(Math.random() * Math.min(250, baseDelayMs)) : 0;
      const delayMs = Math.min(30_000, baseDelayMs * 2 ** attempt) + jitter;
      await sleepWithAbort(delayMs, params.externalSignal);
    }
  }

  throw new Error(`${params.providerLabel} API request failed after retries.`);
}

export function reportTurnTelemetry(params: {
  options: DirectApiProviderOptions;
  provider: DirectApiProviderKind;
  role: string;
  packageId?: string;
  model: string;
  messages: ChatMessage[];
  tools: ToolDefinition[];
  toolResultsTokens: number;
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
}): void {
  const maxPromptTokens = MAX_PROMPT_TOKENS_BY_PROVIDER[params.provider];
  params.options.onUsage?.({
    role: params.role,
    packageId: params.packageId,
    model: params.model,
    inputTokens: params.inputTokens,
    cacheReadTokens: params.cacheReadTokens,
    cacheWriteTokens: params.cacheWriteTokens,
    outputTokens: params.outputTokens,
    aiCredits: 0,
    maxPromptTokens,
  });

  params.options.onContextWindow?.(
    computeContextWindowBreakdown({
      role: params.role,
      packageId: params.packageId,
      model: params.model,
      messages: params.messages,
      tools: params.tools,
      toolResultsTokens: params.toolResultsTokens,
      actualInputTokens: params.inputTokens > 0 ? params.inputTokens : undefined,
      maxPromptTokens,
    })
  );
}
