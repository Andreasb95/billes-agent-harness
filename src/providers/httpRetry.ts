import { ContextWindowBreakdown, computeContextWindowBreakdown, estimateTokens } from '../core/contextWindow';
import { ChatMessage, CompletionMeta, ToolDefinition } from '../core/hostAdapter';
import { DEFAULT_MAX_INLINE_TOOL_RESULT_CHARS, maybeOffloadToolResult } from '../core/scratchpad';
import { getModelContextWindow } from './providerFactory';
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
  maxParallelToolCalls?: number;
  maxHttpRetries?: number;
  retryBaseDelayMs?: number;
  enablePromptCaching?: boolean;
  promptCacheKey?: string;
  useResponsesApi?: boolean;
  workingDirectory?: string;
  maxInlineToolResultChars?: number;
  compactionThresholdRatio?: number;
  maxCompactionTokens?: number;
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

export const MAX_PROMPT_TOKENS_BY_PROVIDER: Record<DirectApiProviderKind, number> = {
  anthropic: 200_000,
  openai: 1_000_000,
  gemini: 1_000_000,
};

export const DEFAULT_HISTORY_COMPACTION_RATIO = 0.65;
export const MAX_DISCRETE_COMPACTION_TOKENS = 80_000;

export interface CompactionToolLedgerEntry {
  toolName: string;
  keyArg?: string;
  ok: boolean;
}

const COMPACTION_LEDGER_ARG_KEYS = [
  'path',
  'filePath',
  'file',
  'targetPath',
  'command',
  'action',
  'subcommand',
  'query',
  'soql',
  'pattern',
  'dir',
  'directory',
  'testName',
  'name',
  'id',
] as const;

const PATH_LIKE_ARG_KEYS = new Set(['path', 'filePath', 'file', 'targetPath']);

/**
 * Extracts a short, deterministic key argument label for the compaction tool ledger
 * (e.g., `AccountService.cls` for file paths, `validate` for `sf_cli` commands).
 */
export function extractToolKeyArg(toolName: string, args: unknown): string | undefined {
  if (!args || typeof args !== 'object') {
    return undefined;
  }
  const obj = args as Record<string, unknown>;
  for (const key of COMPACTION_LEDGER_ARG_KEYS) {
    const val = obj[key];
    if (typeof val === 'string') {
      const cleaned = val.replace(/\s+/g, ' ').trim();
      if (!cleaned) continue;
      let display = cleaned;
      if (PATH_LIKE_ARG_KEYS.has(key)) {
        const segments = cleaned.split(/[\\/]/).filter(Boolean);
        if (segments.length > 0) {
          display = segments[segments.length - 1];
        }
      }
      return display.length > 60 ? `${display.slice(0, 57)}...` : display;
    }
  }
  if (Array.isArray(obj.args)) {
    const parts = obj.args
      .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      .slice(0, 3);
    if (parts.length > 0) {
      const joined = parts.join(' ').replace(/\s+/g, ' ').trim();
      return joined.length > 60 ? `${joined.slice(0, 57)}...` : joined;
    }
  }
  if (toolName === 'sf_cli' && typeof obj.cmd === 'string' && obj.cmd.trim().length > 0) {
    const cleaned = obj.cmd.replace(/\s+/g, ' ').trim();
    return cleaned.length > 60 ? `${cleaned.slice(0, 57)}...` : cleaned;
  }
  return undefined;
}

/**
 * Formats a compact, 0-cost deterministic ledger of dropped tool actions for discrete
 * context checkpoint resets so the model knows what it already read, edited, and validated.
 */
export function buildCompactionToolLedger(
  entries: Array<{ toolName: string; keyArg?: string; ok: boolean }>,
  maxEntries = 30
): string {
  if (!entries || entries.length === 0) {
    return '';
  }

  const effectiveMax = Math.max(1, Math.floor(maxEntries));
  // Deduplicate repeated identical (toolName, keyArg, ok) actions, preserving latest chronological position
  const dedupedReversed: CompactionToolLedgerEntry[] = [];
  const seen = new Set<string>();
  for (let i = entries.length - 1; i >= 0; i--) {
    const raw = entries[i];
    const toolName = (raw.toolName ?? '').trim();
    if (!toolName) continue;
    const keyArg = raw.keyArg ? raw.keyArg.replace(/\s+/g, ' ').trim() : undefined;
    const normalizedArg = keyArg && keyArg.length > 60 ? `${keyArg.slice(0, 57)}...` : keyArg;
    const sig = `${toolName}\0${normalizedArg ?? ''}\0${raw.ok ? '1' : '0'}`;
    if (seen.has(sig)) continue;
    seen.add(sig);
    dedupedReversed.push({
      toolName,
      ...(normalizedArg ? { keyArg: normalizedArg } : {}),
      ok: Boolean(raw.ok),
    });
  }

  const deduped = dedupedReversed.reverse();
  if (deduped.length === 0) {
    return '';
  }

  const omitted = Math.max(0, deduped.length - effectiveMax);
  const visible = omitted > 0 ? deduped.slice(-effectiveMax) : deduped;

  const lines: string[] = [
    'Compacted tool ledger (already completed — do not re-read unchanged files):',
  ];
  if (omitted > 0) {
    lines.push(`... (+${omitted} earlier action(s) omitted)`);
  }
  for (const item of visible) {
    const call = item.keyArg ? `${item.toolName}(${item.keyArg})` : item.toolName;
    lines.push(`- ${call} -> ${item.ok ? 'ok' : 'err'}`);
  }
  return lines.join('\n');
}

const RETRYABLE_HTTP_STATUSES = new Set([429, 500, 502, 503, 504, 529]);

/**
 * Legacy helper preserved for backward compatibility.
 * Note: Provider turn loops no longer mutate prior turns in-place to preserve KV-cache prefixes.
 */
export function compactToolResultText(text: string, maxChars = 600): string {
  if (text.length <= maxChars || text.includes('older tool output compacted')) {
    return text;
  }
  return `${text.slice(0, maxChars)}\n... [older tool output compacted: ${text.length} chars total]`;
}

/**
 * Computes the discrete token threshold (default 65% of maxPromptTokens) above which
 * a single checkpoint-reset compaction is triggered instead of per-turn history mutation.
 * When `maxCompactionTokens` is supplied (e.g. `MAX_DISCRETE_COMPACTION_TOKENS = 80_000`),
 * caps the threshold so 1M-window models still compact at a practical ceiling.
 */
export function resolveDiscreteCompactionThreshold(
  provider: DirectApiProviderKind,
  model: string,
  ratio = DEFAULT_HISTORY_COMPACTION_RATIO,
  maxCompactionTokens?: number
): number {
  const modelWindow = getModelContextWindow(model);
  const providerCap = MAX_PROMPT_TOKENS_BY_PROVIDER[provider];
  const effectiveMax = Math.max(16_000, Math.min(modelWindow || providerCap, providerCap));
  const clampedRatio = Math.min(0.95, Math.max(0.3, ratio));
  const computed = Math.floor(effectiveMax * clampedRatio);
  if (
    typeof maxCompactionTokens === 'number' &&
    Number.isFinite(maxCompactionTokens) &&
    maxCompactionTokens > 0
  ) {
    return Math.min(computed, Math.floor(maxCompactionTokens));
  }
  return computed;
}

/**
 * Converts a JSON Schema into an OpenAI-strict-compatible JSON Schema
 * (`additionalProperties: false` and all object properties listed in `required`,
 * marking originally optional properties as nullable).
 */
export function toStrictOpenAiJsonSchema(rawSchema: Record<string, unknown>): Record<string, unknown> {
  function transform(node: unknown): unknown {
    if (Array.isArray(node)) {
      return node.map(transform);
    }
    if (!node || typeof node !== 'object') {
      return node;
    }
    const obj = node as Record<string, unknown>;
    const cleaned: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (k === '$schema' || k === 'default' || k === 'exclusiveMinimum' || k === 'exclusiveMaximum') {
        continue;
      }
      cleaned[k] = transform(v);
    }

    if (cleaned.type === 'object' && cleaned.properties && typeof cleaned.properties === 'object') {
      const props = cleaned.properties as Record<string, Record<string, unknown>>;
      const existingReq = new Set<string>(
        Array.isArray(cleaned.required) ? (cleaned.required as string[]) : []
      );
      const allKeys = Object.keys(props);
      const updatedProps: Record<string, unknown> = {};

      for (const key of allKeys) {
        const propSchema = props[key];
        if (existingReq.has(key)) {
          updatedProps[key] = propSchema;
        } else if (propSchema && typeof propSchema === 'object') {
          if (typeof propSchema.type === 'string' && propSchema.type !== 'null') {
            updatedProps[key] = { ...propSchema, type: [propSchema.type, 'null'] };
          } else if (Array.isArray(propSchema.anyOf)) {
            const hasNull = propSchema.anyOf.some(
              (entry) => entry && typeof entry === 'object' && (entry as { type?: string }).type === 'null'
            );
            updatedProps[key] = hasNull
              ? propSchema
              : { ...propSchema, anyOf: [...propSchema.anyOf, { type: 'null' }] };
          } else {
            updatedProps[key] = { anyOf: [propSchema, { type: 'null' }] };
          }
        } else {
          updatedProps[key] = propSchema;
        }
      }

      cleaned.properties = updatedProps;
      cleaned.required = allKeys;
      cleaned.additionalProperties = false;
    } else if (cleaned.type === 'object' && !cleaned.properties) {
      cleaned.properties = {};
      cleaned.required = [];
      cleaned.additionalProperties = false;
    }

    return cleaned;
  }

  return transform(rawSchema) as Record<string, unknown>;
}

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
    const hasErrField = Boolean(
      out && typeof out === 'object' && 'error' in out && (out as { error?: unknown }).error
    );
    return { text, isError: hasErrField };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { text: msg, isError: true };
  }
}

/**
 * Executes a tool and deterministically offloads outputs larger than `maxInlineToolResultChars`
 * (default 12,000 chars) to `.harness/scratch/<sessionOrPackageId>/<toolCallId>.txt`.
 */
export async function executeAndPrepareToolResult(
  p: LoopParams,
  toolCallId: string,
  toolName: string,
  args: unknown
): Promise<{ text: string; isError: boolean; tokens: number }> {
  const executed = await executeAgentTool(p.tools, toolName, args);
  const offloaded = await maybeOffloadToolResult(executed.text, {
    workspaceRoot: p.meta?.workspaceRoot ?? p.options.workingDirectory,
    sessionOrPackageId: p.meta?.sessionKey ?? p.meta?.packageId ?? p.role,
    toolCallId,
    toolName,
    maxInlineChars: p.options.maxInlineToolResultChars ?? DEFAULT_MAX_INLINE_TOOL_RESULT_CHARS,
  });
  return {
    text: offloaded.text,
    isError: executed.isError,
    tokens: estimateTokens(offloaded.text),
  };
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

export interface SseEvent {
  event?: string;
  data: string;
}

/**
 * Dependency-free Server-Sent Events (SSE) parser for `ReadableStream<Uint8Array>`.
 * Handles chunk boundaries, CRLF/LF line endings, comments, multi-line `data:` fields,
 * and final trailing events without a terminating blank line.
 */
export async function* iterateSseEvents(
  body: ReadableStream<Uint8Array>
): AsyncGenerator<SseEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let currentEvent: string | undefined;
  let dataLines: string[] = [];

  const flushEvent = (): SseEvent | undefined => {
    if (dataLines.length === 0) {
      currentEvent = undefined;
      return undefined;
    }
    const evt: SseEvent = {
      ...(currentEvent !== undefined ? { event: currentEvent } : {}),
      data: dataLines.join('\n'),
    };
    currentEvent = undefined;
    dataLines = [];
    return evt;
  };

  const processLine = (rawLine: string): SseEvent | undefined => {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (line === '') {
      return flushEvent();
    }
    if (line.startsWith(':')) {
      return undefined;
    }
    const colonIdx = line.indexOf(':');
    const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
    let value = colonIdx === -1 ? '' : line.slice(colonIdx + 1);
    if (value.startsWith(' ')) {
      value = value.slice(1);
    }
    if (field === 'event') {
      currentEvent = value;
    } else if (field === 'data') {
      dataLines.push(value);
    }
    return undefined;
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      let newlineIdx = buffer.indexOf('\n');
      while (newlineIdx !== -1) {
        const line = buffer.slice(0, newlineIdx);
        buffer = buffer.slice(newlineIdx + 1);
        const evt = processLine(line);
        if (evt) {
          yield evt;
        }
        newlineIdx = buffer.indexOf('\n');
      }
    }

    buffer += decoder.decode();
    if (buffer.length > 0) {
      const remainingLines = buffer.split('\n');
      for (const line of remainingLines) {
        const evt = processLine(line);
        if (evt) {
          yield evt;
        }
      }
    }
    const finalEvt = flushEvent();
    if (finalEvt) {
      yield finalEvt;
    }
  } finally {
    reader.releaseLock();
  }
}

async function fetchResponseWithRetry(params: {
  providerLabel: string;
  url: string;
  init: Omit<RequestInit, 'signal'>;
  timeoutMs: number;
  externalSignal?: AbortSignal;
  maxRetries?: number;
  baseDelayMs?: number;
  fetchFn: typeof fetch;
}): Promise<Response> {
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
        return res;
      }

      const errBody = await res.text();
      if (attempt < maxRetries && RETRYABLE_HTTP_STATUSES.has(res.status)) {
        const retryAfter = parseRetryAfterMs(res.headers.get('retry-after'));
        const jitter = baseDelayMs > 0 ? Math.floor(Math.random() * Math.min(250, baseDelayMs)) : 0;
        const delayMs = retryAfter ?? Math.min(30_000, baseDelayMs * 2 ** attempt) + jitter;
        await sleepWithAbort(delayMs, params.externalSignal);
        continue;
      }

      const httpErr = new Error(`${params.providerLabel} API HTTP ${res.status}: ${errBody.slice(0, 800)}`) as Error & {
        status?: number;
      };
      httpErr.status = res.status;
      throw httpErr;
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
  const res = await fetchResponseWithRetry(params);
  return (await res.json()) as T;
}

/**
 * Performs a retry-protected HTTP request that transparently handles either
 * `text/event-stream` SSE responses (via `consumeSse`) or standard JSON responses
 * (for backward compatibility with non-streaming proxies and mocked tests).
 */
export async function fetchSseOrJsonWithRetry<T>(params: {
  providerLabel: string;
  url: string;
  init: Omit<RequestInit, 'signal'>;
  timeoutMs: number;
  externalSignal?: AbortSignal;
  maxRetries?: number;
  baseDelayMs?: number;
  fetchFn: typeof fetch;
  consumeSse: (events: AsyncGenerator<SseEvent>) => Promise<T>;
}): Promise<{ data: T; streamed: boolean }> {
  const res = await fetchResponseWithRetry(params);
  const contentType = res.headers?.get('content-type')?.toLowerCase() ?? '';
  if (contentType.includes('text/event-stream') && res.body) {
    const data = await params.consumeSse(iterateSseEvents(res.body));
    return { data, streamed: true };
  }
  const data = (await res.json()) as T;
  return { data, streamed: false };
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
  toolResultsByTool?: Record<string, number>;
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
      toolResultsByTool: params.toolResultsByTool,
      actualInputTokens: params.inputTokens > 0 ? params.inputTokens : undefined,
      maxPromptTokens,
    })
  );
}
