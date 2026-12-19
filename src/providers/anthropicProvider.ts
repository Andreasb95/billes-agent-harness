import { estimateTokens } from '../core/contextWindow';
import { LoopParams, executeAgentTool, fetchJsonWithRetry, reportTurnTelemetry } from './httpRetry';

export async function runAnthropicLoop(p: LoopParams): Promise<string> {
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
