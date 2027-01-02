import { estimateTokens } from '../core/contextWindow';
import {
  DEFAULT_HISTORY_COMPACTION_RATIO,
  LoopParams,
  executeAndPrepareToolResult,
  fetchJsonWithRetry,
  reportTurnTelemetry,
  resolveDiscreteCompactionThreshold,
  toStrictOpenAiJsonSchema,
} from './httpRetry';
import { executeToolBatch } from './llmDecorators';

function shouldUseOpenAiResponsesApi(p: LoopParams): boolean {
  if (p.options.useResponsesApi === true) return true;
  if (p.options.useResponsesApi === false) return false;
  return /^https:\/\/api\.openai\.com(\/v1)?$/i.test(p.baseUrl.replace(/\/+$/, ''));
}

function resolveOpenAiReasoningEffort(p: LoopParams): 'low' | 'medium' | 'high' | undefined {
  if (p.meta?.reasoningEffort) {
    return p.meta.reasoningEffort;
  }
  const routed = p.meta?.routingDecision?.reasoningEffort;
  if (routed && /^(o1|o3|o4|gpt-5)/i.test(p.model)) {
    return routed;
  }
  return undefined;
}

function resolvePromptCacheKey(p: LoopParams): string | undefined {
  if (p.enableCaching === false) return undefined;
  return (
    p.meta?.promptCacheKey ??
    p.options.promptCacheKey ??
    p.meta?.sessionKey ??
    `billes:${p.role}:${p.meta?.packageId ?? 'main'}`
  );
}

interface ResponsesOutputItem {
  type: string;
  id?: string;
  call_id?: string;
  name?: string;
  arguments?: string;
  summary?: unknown;
  encrypted_content?: string;
  content?: Array<{ type?: string; text?: string }>;
  [key: string]: unknown;
}

interface OpenAiHybridResponse {
  // Responses API fields
  output_text?: string;
  output?: ResponsesOutputItem[];
  // Legacy Chat Completions fields (for custom endpoints or legacy mock fetchImpls)
  choices?: Array<{
    message?: {
      role?: string;
      content?: string | null;
      tool_calls?: Array<{ id: string; type: string; function: { name: string; arguments: string } }>;
    };
  }>;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    input_tokens_details?: { cached_tokens?: number };
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number };
  };
}

async function runOpenAiChatCompletionsLoop(p: LoopParams): Promise<string> {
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

  const reasoningEffort = resolveOpenAiReasoningEffort(p);
  const promptCacheKey = resolvePromptCacheKey(p);
  const responseFormat = p.meta?.responseSchema
    ? {
        type: 'json_schema',
        json_schema: {
          name: p.meta.responseSchema.name,
          schema: toStrictOpenAiJsonSchema(p.meta.responseSchema.schema),
          strict: true,
        },
      }
    : undefined;

  const compactionThreshold = resolveDiscreteCompactionThreshold(
    'openai',
    p.model,
    p.options.compactionThresholdRatio ?? DEFAULT_HISTORY_COMPACTION_RATIO
  );
  const toolsJsonLen = JSON.stringify(openAiTools).length;
  let toolResultsTokens = 0;
  const toolResultsByTool: Record<string, number> = {};

  for (let turn = 1; turn <= p.maxTurns; turn++) {
    const data = await fetchJsonWithRetry<OpenAiHybridResponse>({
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
          ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
          ...(promptCacheKey ? { prompt_cache_key: promptCacheKey } : {}),
          ...(responseFormat ? { response_format: responseFormat } : {}),
        }),
      },
      timeoutMs: p.timeoutMs,
      externalSignal: p.meta?.signal ?? p.options.signal,
      maxRetries: p.options.maxHttpRetries,
      baseDelayMs: p.options.retryBaseDelayMs,
      fetchFn: p.fetchFn,
    });

    const promptTok = data.usage?.prompt_tokens ?? data.usage?.input_tokens ?? 0;
    const cachedTok =
      data.usage?.prompt_tokens_details?.cached_tokens ??
      data.usage?.input_tokens_details?.cached_tokens ??
      0;
    const outTok = data.usage?.completion_tokens ?? data.usage?.output_tokens ?? 0;

    reportTurnTelemetry({
      options: p.options,
      provider: 'openai',
      role: p.role,
      packageId: p.meta?.packageId,
      model: p.model,
      messages: p.messages,
      tools: p.tools,
      toolResultsTokens,
      toolResultsByTool: { ...toolResultsByTool },
      inputTokens: promptTok,
      cacheReadTokens: cachedTok,
      cacheWriteTokens: 0,
      outputTokens: outTok,
    });

    const msg = data.choices?.[0]?.message;
    if (!msg) {
      return '';
    }
    const calls = msg.tool_calls ?? [];
    if (calls.length === 0) {
      return msg.content ?? '';
    }

    openAiMessages.push({
      role: 'assistant',
      content: msg.content ?? null,
      tool_calls: calls,
    });

    const executedResults = await executeToolBatch(calls, {
      getToolName: (call) => call.function.name,
      maxParallelToolCalls: p.options.maxParallelToolCalls,
      worker: async (call, idx) => {
        let parsedArgs: unknown = {};
        try {
          parsedArgs = call.function.arguments ? JSON.parse(call.function.arguments) : {};
        } catch {
          parsedArgs = {};
        }
        const callId = call.id || `oai-t${turn}-${idx}`;
        const toolName = call.function.name;
        const executed = await executeAndPrepareToolResult(p, callId, toolName, parsedArgs);
        return { callId: call.id, toolName, executed };
      },
    });

    for (const item of executedResults) {
      toolResultsTokens += item.executed.tokens;
      if (item.toolName) {
        toolResultsByTool[item.toolName] = (toolResultsByTool[item.toolName] ?? 0) + item.executed.tokens;
      }
      openAiMessages.push({
        role: 'tool',
        tool_call_id: item.callId,
        content: item.executed.text,
      });
    }

    // Discrete 65% threshold checkpoint-reset (append-only on all normal turns)
    const estimatedTokens = Math.ceil((JSON.stringify(openAiMessages).length + toolsJsonLen) / 4);
    if (estimatedTokens > compactionThreshold && openAiMessages.length > 6) {
      const head = openAiMessages.slice(0, 2);
      const lastAssistantIdx = (() => {
        for (let i = openAiMessages.length - 1; i >= 2; i--) {
          if (openAiMessages[i].role === 'assistant') return i;
        }
        return openAiMessages.length - 2;
      })();
      const tail = openAiMessages.slice(lastAssistantIdx);
      const removed = lastAssistantIdx - 2;
      if (removed > 0) {
        openAiMessages.length = 0;
        openAiMessages.push(
          ...head,
          {
            role: 'user',
            content: `[Discrete 65% context checkpoint reset: compacted ${removed} intermediate message(s).]`,
          },
          ...tail
        );
        const prevToolTokens = toolResultsTokens;
        toolResultsTokens = estimateTokens(JSON.stringify(tail));
        if (prevToolTokens > 0) {
          const ratio = toolResultsTokens / prevToolTokens;
          for (const key of Object.keys(toolResultsByTool)) {
            toolResultsByTool[key] = Math.round(toolResultsByTool[key] * ratio);
          }
        }
      }
    }
  }

  throw new Error(`Agent turn budget exceeded (${p.maxTurns} turns) on OpenAI provider.`);
}

export async function runOpenAiLoop(p: LoopParams): Promise<string> {
  if (!shouldUseOpenAiResponsesApi(p)) {
    return runOpenAiChatCompletionsLoop(p);
  }

  const instructions = p.messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n\n')
    .trim();

  const inputItems: Array<Record<string, unknown>> = p.messages
    .filter((m) => m.role !== 'system')
    .map((m) => ({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: m.content,
    }));

  const responsesTools = p.tools.map((t) => ({
    type: 'function',
    name: t.name,
    description: t.description,
    parameters: t.inputSchema,
  }));

  const reasoningEffort = resolveOpenAiReasoningEffort(p);
  const promptCacheKey = resolvePromptCacheKey(p);
  const textFormat = p.meta?.responseSchema
    ? {
        format: {
          type: 'json_schema',
          name: p.meta.responseSchema.name,
          schema: toStrictOpenAiJsonSchema(p.meta.responseSchema.schema),
          strict: true,
        },
      }
    : undefined;

  const compactionThreshold = resolveDiscreteCompactionThreshold(
    'openai',
    p.model,
    p.options.compactionThresholdRatio ?? DEFAULT_HISTORY_COMPACTION_RATIO
  );
  const toolsJsonLen = JSON.stringify(responsesTools).length;
  let toolResultsTokens = 0;
  const toolResultsByTool: Record<string, number> = {};

  for (let turn = 1; turn <= p.maxTurns; turn++) {
    let data: OpenAiHybridResponse;
    try {
      data = await fetchJsonWithRetry<OpenAiHybridResponse>({
        providerLabel: 'OpenAI',
        url: `${p.baseUrl}/responses`,
        init: {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${p.apiKey}`,
          },
          body: JSON.stringify({
            model: p.model,
            ...(instructions ? { instructions } : {}),
            input: inputItems,
            ...(responsesTools.length > 0 ? { tools: responsesTools } : {}),
            ...(reasoningEffort ? { reasoning: { effort: reasoningEffort } } : {}),
            ...(promptCacheKey ? { prompt_cache_key: promptCacheKey } : {}),
            ...(textFormat ? { text: textFormat } : {}),
          }),
        },
        timeoutMs: p.timeoutMs,
        externalSignal: p.meta?.signal ?? p.options.signal,
        maxRetries: p.options.maxHttpRetries,
        baseDelayMs: p.options.retryBaseDelayMs,
        fetchFn: p.fetchFn,
      });
    } catch (err: unknown) {
      const status = (err as { status?: number })?.status;
      if (turn === 1 && (status === 404 || status === 405 || status === 501)) {
        return runOpenAiChatCompletionsLoop(p);
      }
      throw err;
    }

    const inputTok = data.usage?.input_tokens ?? data.usage?.prompt_tokens ?? 0;
    const cachedTok =
      data.usage?.input_tokens_details?.cached_tokens ??
      data.usage?.prompt_tokens_details?.cached_tokens ??
      0;
    const outTok = data.usage?.output_tokens ?? data.usage?.completion_tokens ?? 0;

    reportTurnTelemetry({
      options: p.options,
      provider: 'openai',
      role: p.role,
      packageId: p.meta?.packageId,
      model: p.model,
      messages: p.messages,
      tools: p.tools,
      toolResultsTokens,
      toolResultsByTool: { ...toolResultsByTool },
      inputTokens: inputTok,
      cacheReadTokens: cachedTok,
      cacheWriteTokens: 0,
      outputTokens: outTok,
    });

    // Normalize either `/v1/responses` (`output` array) or legacy mock `{ choices: [...] }` payloads
    let outputItems: ResponsesOutputItem[] = Array.isArray(data.output) ? data.output : [];
    if (outputItems.length === 0 && Array.isArray(data.choices) && data.choices.length > 0) {
      const legacyMsg = data.choices[0]?.message;
      if (legacyMsg?.tool_calls && legacyMsg.tool_calls.length > 0) {
        outputItems = legacyMsg.tool_calls.map((tc) => ({
          type: 'function_call',
          call_id: tc.id,
          name: tc.function.name,
          arguments: tc.function.arguments,
        }));
      } else {
        return legacyMsg?.content ?? '';
      }
    }

    const fnCalls = outputItems.filter((item) => item.type === 'function_call');
    for (const item of outputItems) {
      if (item.type === 'reasoning' && Array.isArray((item as { summary?: Array<{ text?: string }> }).summary)) {
        const summaryText = ((item as { summary?: Array<{ text?: string }> }).summary ?? [])
          .map((s) => s.text ?? '')
          .filter(Boolean)
          .join('\n');
        if (summaryText) {
          p.meta?.onReasoningDelta?.(`${summaryText}\n`);
        }
      }
    }
    if (fnCalls.length === 0) {
      if (typeof data.output_text === 'string') {
        return data.output_text;
      }
      const texts: string[] = [];
      for (const item of outputItems) {
        if (item.type === 'message' && Array.isArray(item.content)) {
          for (const part of item.content) {
            if (typeof part.text === 'string') {
              texts.push(part.text);
            }
          }
        }
      }
      return texts.join('');
    }

    // Preserve ALL output items (including `reasoning` items and `function_call` items) across tool turns
    for (const item of outputItems) {
      inputItems.push(item as Record<string, unknown>);
    }

    const toolOutputs = await executeToolBatch(fnCalls, {
      getToolName: (call) => call.name ?? '',
      maxParallelToolCalls: p.options.maxParallelToolCalls,
      worker: async (call, idx) => {
        let parsedArgs: unknown = {};
        try {
          parsedArgs = call.arguments ? JSON.parse(call.arguments) : {};
        } catch {
          parsedArgs = {};
        }
        const callId = call.call_id ?? call.id ?? `resp-t${turn}-${idx}`;
        const toolName = call.name ?? '';
        const executed = await executeAndPrepareToolResult(p, callId, toolName, parsedArgs);
        return { callId, toolName, executed };
      },
    });

    for (const out of toolOutputs) {
      toolResultsTokens += out.executed.tokens;
      if (out.toolName) {
        toolResultsByTool[out.toolName] = (toolResultsByTool[out.toolName] ?? 0) + out.executed.tokens;
      }
      inputItems.push({
        type: 'function_call_output',
        call_id: out.callId,
        output: out.executed.text,
      });
    }

    // Discrete 65% threshold checkpoint-reset (append-only on all normal turns)
    const estimatedTokens = Math.ceil(
      (instructions.length + JSON.stringify(inputItems).length + toolsJsonLen) / 4
    );
    if (estimatedTokens > compactionThreshold && inputItems.length > 6) {
      const firstUser = inputItems[0];
      const latestTurnStart = Math.max(1, inputItems.length - (outputItems.length + toolOutputs.length));
      const tail = inputItems.slice(latestTurnStart);
      const removed = latestTurnStart - 1;
      if (removed > 0) {
        inputItems.length = 0;
        inputItems.push(
          firstUser,
          {
            role: 'user',
            content: `[Discrete 65% context checkpoint reset: compacted ${removed} intermediate item(s).]`,
          },
          ...tail
        );
        const prevToolTokens = toolResultsTokens;
        toolResultsTokens = estimateTokens(JSON.stringify(tail));
        if (prevToolTokens > 0) {
          const ratio = toolResultsTokens / prevToolTokens;
          for (const key of Object.keys(toolResultsByTool)) {
            toolResultsByTool[key] = Math.round(toolResultsByTool[key] * ratio);
          }
        }
      }
    }
  }

  throw new Error(`Agent turn budget exceeded (${p.maxTurns} turns) on OpenAI provider.`);
}
