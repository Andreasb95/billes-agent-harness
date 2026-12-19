import { ContextWindowBreakdown, computeContextWindowBreakdown, estimateTokens } from '../core/contextWindow';
import { ChatMessage, CompletionMeta, ToolDefinition } from '../core/hostAdapter';
import { CopilotCliCompletionFn, ModelSelectionEvent, UsageReportedEvent } from './copilotCliProvider';

export type DirectApiProviderKind = 'anthropic' | 'openai' | 'gemini';

export interface DirectApiProviderOptions {
  provider: DirectApiProviderKind;
  apiKey?: string;
  baseUrl?: string;
  modelOverride?: string;
  tierModels?: Partial<Record<'fast' | 'standard' | 'reasoning', string>>;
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

const DEFAULT_TIER_MODELS: Record<DirectApiProviderKind, Record<'fast' | 'standard' | 'reasoning', string>> = {
  anthropic: {
    fast: 'claude-haiku-4-5',
    standard: 'claude-sonnet-4-5',
    reasoning: 'claude-opus-4-5',
  },
  openai: {
    fast: 'gpt-4.1-mini',
    standard: 'gpt-4.1',
    reasoning: 'o4-mini',
  },
  gemini: {
    fast: 'gemini-2.5-flash',
    standard: 'gemini-2.5-pro',
    reasoning: 'gemini-2.5-pro',
  },
};

const MAX_PROMPT_TOKENS_BY_PROVIDER: Record<DirectApiProviderKind, number> = {
  anthropic: 200_000,
  openai: 128_000,
  gemini: 1_000_000,
};

function resolveApiKey(provider: DirectApiProviderKind, explicit?: string): string {
  if (explicit?.trim()) return explicit.trim();
  if (provider === 'anthropic') {
    const k = process.env.ANTHROPIC_API_KEY?.trim();
    if (k) return k;
    throw new Error('Missing ANTHROPIC_API_KEY environment variable for provider "anthropic".');
  }
  if (provider === 'openai') {
    const k = process.env.OPENAI_API_KEY?.trim();
    if (k) return k;
    throw new Error('Missing OPENAI_API_KEY environment variable for provider "openai".');
  }
  const k = (process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY)?.trim();
  if (k) return k;
  throw new Error('Missing GEMINI_API_KEY (or GOOGLE_API_KEY) environment variable for provider "gemini".');
}

function resolveDirectModel(
  provider: DirectApiProviderKind,
  tier: 'fast' | 'standard' | 'reasoning',
  options: DirectApiProviderOptions
): string {
  const envTier = process.env[`SF_SDD_MODEL_${tier.toUpperCase()}`]?.trim();
  if (envTier) return envTier;
  const cfgTier = options.tierModels?.[tier]?.trim();
  if (cfgTier) return cfgTier;
  const explicit = (options.modelOverride ?? process.env.SF_SDD_MODEL)?.trim();
  if (explicit) return explicit;
  return DEFAULT_TIER_MODELS[provider][tier];
}

async function executeAgentTool(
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

function stripUnsupportedGeminiSchemaKeys(schema: unknown): unknown {
  if (Array.isArray(schema)) {
    return schema.map(stripUnsupportedGeminiSchemaKeys);
  }
  if (!schema || typeof schema !== 'object') {
    return schema;
  }
  const unsupported = new Set(['$schema', 'additionalProperties', 'default', 'exclusiveMinimum', 'exclusiveMaximum']);
  const cleaned: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(schema as Record<string, unknown>)) {
    if (unsupported.has(k)) continue;
    cleaned[k] = stripUnsupportedGeminiSchemaKeys(v);
  }
  return cleaned;
}

/**
 * Creates a dependency-free direct HTTP provider for Anthropic, OpenAI, or Gemini
 * with multi-turn tool execution, prompt caching, token/cache telemetry, and turn budgets.
 */
export function createDirectApiProvider(options: DirectApiProviderOptions): CopilotCliCompletionFn {
  const fetchFn = options.fetchImpl ?? fetch;
  const enableCaching = options.enablePromptCaching !== false;
  const maxTurns = Math.max(1, options.maxAgentTurns ?? 25);
  const timeoutMs = options.timeoutMs ?? 300_000;

  const generateCompletion: CopilotCliCompletionFn = async function generateCompletion(
    messages: ChatMessage[],
    tools: ToolDefinition[],
    tier: 'fast' | 'standard' | 'reasoning',
    meta?: CompletionMeta
  ): Promise<string> {
    const apiKey = resolveApiKey(options.provider, options.apiKey);
    const model = resolveDirectModel(options.provider, tier, options);
    const role = meta?.role ?? 'unknown';

    options.onModelSelected?.({ tier, model, meta });

    if (options.provider === 'anthropic') {
      return runAnthropicLoop({
        apiKey,
        baseUrl: (options.baseUrl ?? process.env.ANTHROPIC_BASE_URL ?? 'https://api.anthropic.com').replace(/\/+$/, ''),
        model,
        role,
        meta,
        messages,
        tools,
        enableCaching,
        maxTurns,
        timeoutMs,
        fetchFn,
        options,
      });
    }

    if (options.provider === 'openai') {
      return runOpenAiLoop({
        apiKey,
        baseUrl: (options.baseUrl ?? process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1').replace(/\/+$/, ''),
        model,
        role,
        meta,
        messages,
        tools,
        maxTurns,
        timeoutMs,
        fetchFn,
        options,
      });
    }

    return runGeminiLoop({
      apiKey,
      baseUrl: (
        options.baseUrl ??
        process.env.GEMINI_BASE_URL ??
        'https://generativelanguage.googleapis.com/v1beta'
      ).replace(/\/+$/, ''),
      model,
      role,
      meta,
      messages,
      tools,
      maxTurns,
      timeoutMs,
      fetchFn,
      options,
    });
  };

  generateCompletion.closeSession = async () => {};
  generateCompletion.dispose = async () => {};
  return generateCompletion;
}

interface LoopParams {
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

const RETRYABLE_HTTP_STATUSES = new Set([429, 500, 502, 503, 504, 529]);

function parseRetryAfterMs(headerVal: string | null): number | undefined {
  if (!headerVal) return undefined;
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
  if (ms <= 0) return;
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

async function fetchJsonWithRetry<T>(params: {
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

function reportTurnTelemetry(params: {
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

async function runAnthropicLoop(p: LoopParams): Promise<string> {
  const systemText = p.messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n\n')
    .trim();

  const systemBlocks = systemText
    ? [
        {
          type: 'text',
          text: systemText,
          ...(p.enableCaching ? { cache_control: { type: 'ephemeral' } } : {}),
        },
      ]
    : undefined;

  const anthropicTools = p.tools.map((t, idx) => ({
    name: t.name,
    description: t.description,
    input_schema: t.inputSchema,
    ...(p.enableCaching && idx === p.tools.length - 1 ? { cache_control: { type: 'ephemeral' } } : {}),
  }));

  const convo: Array<{ role: 'user' | 'assistant'; content: unknown }> = p.messages
    .filter((m) => m.role !== 'system')
    .map((m) => ({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: m.content,
    }));

  let toolResultsTokens = 0;

  for (let turn = 1; turn <= p.maxTurns; turn++) {
    const data = await fetchJsonWithRetry<{
      content?: Array<{ type: string; text?: string; id?: string; name?: string; input?: unknown }>;
      usage?: {
        input_tokens?: number;
        cache_read_input_tokens?: number;
        cache_creation_input_tokens?: number;
        output_tokens?: number;
      };
    }>({
      providerLabel: 'Anthropic',
      url: `${p.baseUrl}/v1/messages`,
      init: {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': p.apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: p.model,
          max_tokens: 8192,
          ...(systemBlocks ? { system: systemBlocks } : {}),
          ...(anthropicTools.length > 0 ? { tools: anthropicTools } : {}),
          messages: convo,
        }),
      },
      timeoutMs: p.timeoutMs,
      externalSignal: p.meta?.signal ?? p.options.signal,
      maxRetries: p.options.maxHttpRetries,
      baseDelayMs: p.options.retryBaseDelayMs,
      fetchFn: p.fetchFn,
    });

    const rawIn = data.usage?.input_tokens ?? 0;
    const cacheRead = data.usage?.cache_read_input_tokens ?? 0;
    const cacheWrite = data.usage?.cache_creation_input_tokens ?? 0;
    const outTok = data.usage?.output_tokens ?? 0;

    reportTurnTelemetry({
      options: p.options,
      provider: 'anthropic',
      role: p.role,
      packageId: p.meta?.packageId,
      model: p.model,
      messages: p.messages,
      tools: p.tools,
      toolResultsTokens,
      inputTokens: rawIn + cacheRead + cacheWrite,
      cacheReadTokens: cacheRead,
      cacheWriteTokens: cacheWrite,
      outputTokens: outTok,
    });

    const blocks = data.content ?? [];
    const toolUses = blocks.filter((b) => b.type === 'tool_use');
    if (toolUses.length === 0) {
      return blocks
        .filter((b) => b.type === 'text')
        .map((b) => b.text ?? '')
        .join('');
    }

    convo.push({ role: 'assistant', content: blocks });
    const toolResults: Array<Record<string, unknown>> = [];
    for (const call of toolUses) {
      const executed = await executeAgentTool(p.tools, call.name ?? '', call.input);
      toolResultsTokens += estimateTokens(executed.text);
      toolResults.push({
        type: 'tool_result',
        tool_use_id: call.id,
        content: executed.text,
        ...(executed.isError ? { is_error: true } : {}),
      });
    }
    convo.push({ role: 'user', content: toolResults });
  }

  throw new Error(`Agent turn budget exceeded (${p.maxTurns} turns) on Anthropic provider.`);
}

async function runOpenAiLoop(p: LoopParams): Promise<string> {
  const openAiMessages: Array<Record<string, unknown>> = p.messages.map((m) => ({
    role: m.role,
    content: m.content,
  }));

  const openAiTools = p.tools.map((t) => ({
    type: 'function',
    function: {
      name: t.name,
      description: t.description,
      parameters: t.inputSchema,
    },
  }));

  let toolResultsTokens = 0;

  for (let turn = 1; turn <= p.maxTurns; turn++) {
    const data = await fetchJsonWithRetry<{
      choices?: Array<{
        message?: {
          role?: string;
          content?: string | null;
          tool_calls?: Array<{ id: string; type: string; function: { name: string; arguments: string } }>;
        };
      }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        prompt_tokens_details?: { cached_tokens?: number };
      };
    }>({
      providerLabel: 'OpenAI',
      url: `${p.baseUrl}/chat/completions`,
      init: {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${p.apiKey}`,
        },
        body: JSON.stringify({
          model: p.model,
          messages: openAiMessages,
          ...(openAiTools.length > 0 ? { tools: openAiTools } : {}),
        }),
      },
      timeoutMs: p.timeoutMs,
      externalSignal: p.meta?.signal ?? p.options.signal,
      maxRetries: p.options.maxHttpRetries,
      baseDelayMs: p.options.retryBaseDelayMs,
      fetchFn: p.fetchFn,
    });

    const promptTok = data.usage?.prompt_tokens ?? 0;
    const cachedTok = data.usage?.prompt_tokens_details?.cached_tokens ?? 0;
    const outTok = data.usage?.completion_tokens ?? 0;

    reportTurnTelemetry({
      options: p.options,
      provider: 'openai',
      role: p.role,
      packageId: p.meta?.packageId,
      model: p.model,
      messages: p.messages,
      tools: p.tools,
      toolResultsTokens,
      inputTokens: promptTok,
      cacheReadTokens: cachedTok,
      cacheWriteTokens: 0,
      outputTokens: outTok,
    });

    const msg = data.choices?.[0]?.message;
    if (!msg) return '';
    const calls = msg.tool_calls ?? [];
    if (calls.length === 0) {
      return msg.content ?? '';
    }

    openAiMessages.push({
      role: 'assistant',
      content: msg.content ?? null,
      tool_calls: calls,
    });

    for (const call of calls) {
      let parsedArgs: unknown = {};
      try {
        parsedArgs = call.function.arguments ? JSON.parse(call.function.arguments) : {};
      } catch {
        parsedArgs = {};
      }
      const executed = await executeAgentTool(p.tools, call.function.name, parsedArgs);
      toolResultsTokens += estimateTokens(executed.text);
      openAiMessages.push({
        role: 'tool',
        tool_call_id: call.id,
        content: executed.text,
      });
    }
  }

  throw new Error(`Agent turn budget exceeded (${p.maxTurns} turns) on OpenAI provider.`);
}

async function runGeminiLoop(p: LoopParams): Promise<string> {
  const systemText = p.messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n\n')
    .trim();

  const contents: Array<{ role: 'user' | 'model'; parts: Array<Record<string, unknown>> }> = p.messages
    .filter((m) => m.role !== 'system')
    .map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }],
    }));

  const geminiTools =
    p.tools.length > 0
      ? [
          {
            functionDeclarations: p.tools.map((t) => ({
              name: t.name,
              description: t.description,
              parameters: stripUnsupportedGeminiSchemaKeys(t.inputSchema),
            })),
          },
        ]
      : undefined;

  let toolResultsTokens = 0;

  for (let turn = 1; turn <= p.maxTurns; turn++) {
    const endpoint = `${p.baseUrl}/models/${encodeURIComponent(p.model)}:generateContent?key=${encodeURIComponent(p.apiKey)}`;
    const data = await fetchJsonWithRetry<{
      candidates?: Array<{
        content?: {
          parts?: Array<{
            text?: string;
            thought?: boolean;
            thoughtSignature?: string;
            functionCall?: { name: string; args?: Record<string, unknown> };
          }>;
        };
      }>;
      usageMetadata?: {
        promptTokenCount?: number;
        cachedContentTokenCount?: number;
        candidatesTokenCount?: number;
      };
    }>({
      providerLabel: 'Gemini',
      url: endpoint,
      init: {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(systemText ? { systemInstruction: { parts: [{ text: systemText }] } } : {}),
          ...(geminiTools ? { tools: geminiTools } : {}),
          contents,
        }),
      },
      timeoutMs: p.timeoutMs,
      externalSignal: p.meta?.signal ?? p.options.signal,
      maxRetries: p.options.maxHttpRetries,
      baseDelayMs: p.options.retryBaseDelayMs,
      fetchFn: p.fetchFn,
    });

    const promptTok = data.usageMetadata?.promptTokenCount ?? 0;
    const cachedTok = data.usageMetadata?.cachedContentTokenCount ?? 0;
    const outTok = data.usageMetadata?.candidatesTokenCount ?? 0;

    reportTurnTelemetry({
      options: p.options,
      provider: 'gemini',
      role: p.role,
      packageId: p.meta?.packageId,
      model: p.model,
      messages: p.messages,
      tools: p.tools,
      toolResultsTokens,
      inputTokens: promptTok,
      cacheReadTokens: cachedTok,
      cacheWriteTokens: 0,
      outputTokens: outTok,
    });

    const parts = data.candidates?.[0]?.content?.parts ?? [];
    const fnCalls = parts.filter((part) => Boolean(part.functionCall));
    if (fnCalls.length === 0) {
      return parts
        .filter((part) => !part.thought && typeof part.text === 'string')
        .map((part) => part.text ?? '')
        .join('');
    }

    contents.push({ role: 'model', parts: parts as Array<Record<string, unknown>> });
    const responseParts: Array<Record<string, unknown>> = [];
    for (const callPart of fnCalls) {
      const fc = callPart.functionCall!;
      const executed = await executeAgentTool(p.tools, fc.name, fc.args ?? {});
      toolResultsTokens += estimateTokens(executed.text);
      let responseObj: Record<string, unknown>;
      try {
        const parsed = JSON.parse(executed.text);
        responseObj = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : { result: parsed };
      } catch {
        responseObj = executed.isError ? { error: executed.text } : { output: executed.text };
      }
      responseParts.push({
        functionResponse: {
          name: fc.name,
          response: responseObj,
        },
      });
    }
    contents.push({ role: 'user', parts: responseParts });
  }

  throw new Error(`Agent turn budget exceeded (${p.maxTurns} turns) on Gemini provider.`);
}
