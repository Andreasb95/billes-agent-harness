import { estimateTokens } from '../core/contextWindow';
import { LoopParams, executeAgentTool, fetchJsonWithRetry, reportTurnTelemetry } from './httpRetry';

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
