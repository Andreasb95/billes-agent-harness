import { estimateTokens } from '../core/contextWindow';
import { LoopParams, executeAgentTool, fetchJsonWithRetry, reportTurnTelemetry } from './httpRetry';

export async function runOpenAiLoop(p: LoopParams): Promise<string> {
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
