import { estimateTokens } from '../core/contextWindow';
import {
  CompactionToolLedgerEntry,
  DEFAULT_HISTORY_COMPACTION_RATIO,
  LoopParams,
  MAX_DISCRETE_COMPACTION_TOKENS,
  SseEvent,
  buildCompactionToolLedger,
  executeAndPrepareToolResult,
  extractToolKeyArg,
  fetchJsonWithRetry,
  fetchSseOrJsonWithRetry,
  reportTurnTelemetry,
  resolveDiscreteCompactionThreshold,
} from './httpRetry';
import { executeToolBatch } from './llmDecorators';

export function stripUnsupportedGeminiSchemaKeys(schema: unknown): unknown {
  if (Array.isArray(schema)) {
    return schema.map(stripUnsupportedGeminiSchemaKeys);
  }
  if (!schema || typeof schema !== 'object') {
    return schema;
  }
  const unsupported = new Set([
    '$schema',
    'additionalProperties',
    'default',
    'exclusiveMinimum',
    'exclusiveMaximum',
  ]);
  const cleaned: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(schema as Record<string, unknown>)) {
    if (unsupported.has(k)) continue;
    cleaned[k] = stripUnsupportedGeminiSchemaKeys(v);
  }
  return cleaned;
}

function resolveGeminiThinkingBudget(p: LoopParams): number | undefined {
  if (typeof p.meta?.thinkingBudgetTokens === 'number' && p.meta.thinkingBudgetTokens >= 0) {
    return p.meta.thinkingBudgetTokens;
  }
  const routedBudget = p.meta?.routingDecision?.thinkingBudgetTokens;
  if (typeof routedBudget === 'number' && routedBudget >= 0 && /gemini-(2\.5|3)/i.test(p.model)) {
    return routedBudget;
  }
  if (p.meta?.reasoningEffort) {
    const map: Record<'low' | 'medium' | 'high', number> = {
      low: 2048,
      medium: 8192,
      high: 16384,
    };
    return map[p.meta.reasoningEffort];
  }
  return undefined;
}

interface GeminiPart {
  text?: string;
  thought?: boolean;
  thoughtSignature?: string;
  functionCall?: { name: string; args?: Record<string, unknown> };
  [key: string]: unknown;
}

interface GeminiResponse {
  candidates?: Array<{
    content?: {
      parts?: GeminiPart[];
    };
  }>;
  usageMetadata?: {
    promptTokenCount?: number;
    cachedContentTokenCount?: number;
    candidatesTokenCount?: number;
  };
}

async function consumeGeminiSseStream(
  events: AsyncGenerator<SseEvent>,
  callbacks: {
    onTextDelta?: (delta: string) => void;
    onReasoningDelta?: (delta: string) => void;
  }
): Promise<GeminiResponse> {
  const mergedParts: GeminiPart[] = [];
  let usageMetadata: GeminiResponse['usageMetadata'];

  for await (const evt of events) {
    const raw = evt.data.trim();
    if (!raw || raw === '[DONE]') {
      continue;
    }
    let chunk: GeminiResponse & { error?: { message?: string } };
    try {
      chunk = JSON.parse(raw);
    } catch {
      continue;
    }

    if (chunk.error) {
      throw new Error(`Gemini stream error: ${chunk.error.message ?? raw}`);
    }
    if (chunk.usageMetadata) {
      usageMetadata = chunk.usageMetadata;
    }

    const chunkParts = chunk.candidates?.[0]?.content?.parts ?? [];
    for (const part of chunkParts) {
      if (part.thought && typeof part.text === 'string' && part.text.length > 0) {
        callbacks.onReasoningDelta?.(part.text);
      } else if (!part.thought && typeof part.text === 'string' && part.text.length > 0) {
        callbacks.onTextDelta?.(part.text);
      }

      if (part.functionCall) {
        mergedParts.push({ ...part });
        continue;
      }

      const last = mergedParts[mergedParts.length - 1];
      if (part.thought && typeof part.text === 'string') {
        if (
          last &&
          last.thought &&
          typeof last.text === 'string' &&
          !last.functionCall &&
          (!last.thoughtSignature || !part.thoughtSignature || last.thoughtSignature === part.thoughtSignature)
        ) {
          last.text += part.text;
          if (part.thoughtSignature) {
            last.thoughtSignature = part.thoughtSignature;
          }
        } else {
          mergedParts.push({ ...part });
        }
        continue;
      }

      if (!part.thought && typeof part.text === 'string') {
        if (
          last &&
          !last.thought &&
          typeof last.text === 'string' &&
          !last.functionCall &&
          !last.thoughtSignature &&
          !part.thoughtSignature
        ) {
          last.text += part.text;
        } else {
          mergedParts.push({ ...part });
        }
        continue;
      }

      mergedParts.push({ ...part });
    }
  }

  return {
    candidates: [{ content: { parts: mergedParts } }],
    ...(usageMetadata ? { usageMetadata } : {}),
  };
}

export async function runGeminiLoop(p: LoopParams): Promise<string> {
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

  const thinkingBudget = resolveGeminiThinkingBudget(p);
  const generationConfig: Record<string, unknown> = {};
  if (thinkingBudget !== undefined) {
    generationConfig.thinkingConfig = { thinkingBudget };
  }
  if (p.meta?.responseSchema && !geminiTools) {
    generationConfig.responseMimeType = 'application/json';
    generationConfig.responseSchema = stripUnsupportedGeminiSchemaKeys(p.meta.responseSchema.schema);
  }
  const hasGenerationConfig = Object.keys(generationConfig).length > 0;

  const compactionThreshold = resolveDiscreteCompactionThreshold(
    'gemini',
    p.model,
    p.options.compactionThresholdRatio ?? DEFAULT_HISTORY_COMPACTION_RATIO,
    p.options.maxCompactionTokens ?? MAX_DISCRETE_COMPACTION_TOKENS
  );
  const toolsJsonLen = geminiTools ? JSON.stringify(geminiTools).length : 0;
  let toolResultsTokens = 0;
  const toolResultsByTool: Record<string, number> = {};
  const turnEntriesHistory: CompactionToolLedgerEntry[][] = [];
  const compactedLedgerEntries: CompactionToolLedgerEntry[] = [];

  const shouldStream = Boolean(p.meta?.onTextDelta || p.meta?.onReasoningDelta);

  for (let turn = 1; turn <= p.maxTurns; turn++) {
    const endpoint = shouldStream
      ? `${p.baseUrl}/models/${encodeURIComponent(p.model)}:streamGenerateContent?alt=sse&key=${encodeURIComponent(p.apiKey)}`
      : `${p.baseUrl}/models/${encodeURIComponent(p.model)}:generateContent?key=${encodeURIComponent(p.apiKey)}`;
    const requestInit: Omit<RequestInit, 'signal'> = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...(systemText ? { systemInstruction: { parts: [{ text: systemText }] } } : {}),
        ...(geminiTools ? { tools: geminiTools } : {}),
        ...(hasGenerationConfig ? { generationConfig } : {}),
        contents,
      }),
    };

    let data: GeminiResponse;
    let streamed = false;
    if (shouldStream) {
      const res = await fetchSseOrJsonWithRetry<GeminiResponse>({
        providerLabel: 'Gemini',
        url: endpoint,
        init: requestInit,
        timeoutMs: p.timeoutMs,
        externalSignal: p.meta?.signal ?? p.options.signal,
        maxRetries: p.options.maxHttpRetries,
        baseDelayMs: p.options.retryBaseDelayMs,
        fetchFn: p.fetchFn,
        consumeSse: (events) =>
          consumeGeminiSseStream(events, {
            onTextDelta: p.meta?.onTextDelta,
            onReasoningDelta: p.meta?.onReasoningDelta,
          }),
      });
      data = res.data;
      streamed = res.streamed;
    } else {
      data = await fetchJsonWithRetry<GeminiResponse>({
        providerLabel: 'Gemini',
        url: endpoint,
        init: requestInit,
        timeoutMs: p.timeoutMs,
        externalSignal: p.meta?.signal ?? p.options.signal,
        maxRetries: p.options.maxHttpRetries,
        baseDelayMs: p.options.retryBaseDelayMs,
        fetchFn: p.fetchFn,
      });
    }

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
      toolResultsByTool: { ...toolResultsByTool },
      inputTokens: promptTok,
      cacheReadTokens: cachedTok,
      cacheWriteTokens: 0,
      outputTokens: outTok,
    });

    const parts = data.candidates?.[0]?.content?.parts ?? [];
    if (!streamed) {
      for (const part of parts) {
        if (part.thought && typeof part.text === 'string' && part.text) {
          p.meta?.onReasoningDelta?.(`${part.text}\n`);
        }
      }
    }
    const fnCalls = parts.filter((part) => Boolean(part.functionCall));
    if (fnCalls.length === 0) {
      return parts
        .filter((part) => !part.thought && typeof part.text === 'string')
        .map((part) => part.text ?? '')
        .join('');
    }

    // Preserve all model parts verbatim (including `thought` and `thoughtSignature`) across tool turns
    contents.push({ role: 'model', parts: parts.map((part) => ({ ...part })) });

    const currentTurnEntries: CompactionToolLedgerEntry[] = [];
    const responseParts = await executeToolBatch(fnCalls, {
      getToolName: (callPart) => callPart.functionCall!.name,
      maxParallelToolCalls: p.options.maxParallelToolCalls,
      worker: async (callPart, idx) => {
        const fc = callPart.functionCall!;
        const callId = `gem-t${turn}-${idx}-${fc.name}`;
        const executed = await executeAndPrepareToolResult(p, callId, fc.name, fc.args ?? {});
        toolResultsTokens += executed.tokens;
        if (fc.name) {
          toolResultsByTool[fc.name] = (toolResultsByTool[fc.name] ?? 0) + executed.tokens;
          currentTurnEntries.push({
            toolName: fc.name,
            keyArg: extractToolKeyArg(fc.name, fc.args ?? {}),
            ok: !executed.isError,
          });
        }
        let responseObj: Record<string, unknown>;
        try {
          const parsed = JSON.parse(executed.text);
          responseObj =
            parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : { result: parsed };
        } catch {
          responseObj = executed.isError ? { error: executed.text } : { output: executed.text };
        }
        return {
          functionResponse: {
            name: fc.name,
            response: responseObj,
          },
        };
      },
    });
    turnEntriesHistory.push(currentTurnEntries);

    // Append-only between turns; ONLY reset once if estimated tokens exceed threshold
    contents.push({ role: 'user', parts: responseParts });

    const estimatedTokens = Math.ceil(
      (systemText.length + JSON.stringify(contents).length + toolsJsonLen) / 4
    );
    if (estimatedTokens > compactionThreshold && contents.length > 5) {
      const headUser = contents[0];
      const tailTurns = contents.slice(-2);
      const removedCount = contents.length - 3;
      if (turnEntriesHistory.length > 1) {
        compactedLedgerEntries.push(...turnEntriesHistory.slice(0, -1).flat());
        turnEntriesHistory.splice(0, turnEntriesHistory.length - 1);
      }
      const ledger = buildCompactionToolLedger(compactedLedgerEntries);
      const checkpointText = ledger
        ? `[Discrete context checkpoint reset: compacted ${removedCount} intermediate turn(s).]\n${ledger}`
        : `[Discrete context checkpoint reset: compacted ${removedCount} intermediate turn(s).]`;
      contents.length = 0;
      contents.push(
        headUser,
        {
          role: 'model',
          parts: [
            {
              text: checkpointText,
            },
          ],
        },
        {
          role: 'user',
          parts: [{ text: '[Checkpoint acknowledged. Continue from the latest state below.]' }],
        },
        ...tailTurns
      );
      const prevToolTokens = toolResultsTokens;
      toolResultsTokens = estimateTokens(JSON.stringify(tailTurns));
      if (prevToolTokens > 0) {
        const ratio = toolResultsTokens / prevToolTokens;
        for (const key of Object.keys(toolResultsByTool)) {
          toolResultsByTool[key] = Math.round(toolResultsByTool[key] * ratio);
        }
      }
    }
  }

  throw new Error(`Agent turn budget exceeded (${p.maxTurns} turns) on Gemini provider.`);
}
