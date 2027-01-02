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

export const SUBMIT_STRUCTURED_OUTPUT_TOOL = 'submit_structured_output';

interface AnthropicContentBlock {
  type: string;
  text?: string;
  thinking?: string;
  signature?: string;
  data?: string;
  id?: string;
  name?: string;
  input?: unknown;
  [key: string]: unknown;
}

interface AnthropicResponse {
  content?: AnthropicContentBlock[];
  stop_reason?: string | null;
  usage?: {
    input_tokens?: number;
    cache_read_input_tokens?: number;
    cache_creation_input_tokens?: number;
    output_tokens?: number;
  };
}

async function consumeAnthropicSseStream(
  events: AsyncGenerator<SseEvent>,
  callbacks: {
    onTextDelta?: (delta: string) => void;
    onReasoningDelta?: (delta: string) => void;
  }
): Promise<AnthropicResponse> {
  const blocksByIndex = new Map<number, AnthropicContentBlock>();
  const toolJsonByIndex = new Map<number, string>();
  const usage: NonNullable<AnthropicResponse['usage']> = {};
  let stopReason: string | null | undefined;

  const finalizeToolBlock = (index: number): void => {
    const block = blocksByIndex.get(index);
    if (!block || block.type !== 'tool_use') {
      return;
    }
    const rawJson = toolJsonByIndex.get(index);
    if (rawJson && rawJson.trim().length > 0) {
      try {
        block.input = JSON.parse(rawJson);
      } catch {
        if (block.input === undefined) {
          block.input = {};
        }
      }
    } else if (block.input === undefined) {
      block.input = {};
    }
  };

  for await (const evt of events) {
    const raw = evt.data.trim();
    if (!raw || raw === '[DONE]') {
      continue;
    }
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      continue;
    }

    const type = (typeof payload.type === 'string' ? payload.type : evt.event) ?? '';

    if (type === 'error') {
      const errObj = payload.error as { message?: string } | undefined;
      throw new Error(`Anthropic stream error: ${errObj?.message ?? raw}`);
    }

    if (type === 'message_start') {
      const msg = payload.message as { usage?: AnthropicResponse['usage'] } | undefined;
      if (msg?.usage) {
        if (typeof msg.usage.input_tokens === 'number') usage.input_tokens = msg.usage.input_tokens;
        if (typeof msg.usage.cache_read_input_tokens === 'number') {
          usage.cache_read_input_tokens = msg.usage.cache_read_input_tokens;
        }
        if (typeof msg.usage.cache_creation_input_tokens === 'number') {
          usage.cache_creation_input_tokens = msg.usage.cache_creation_input_tokens;
        }
        if (typeof msg.usage.output_tokens === 'number') usage.output_tokens = msg.usage.output_tokens;
      }
      continue;
    }

    if (type === 'content_block_start') {
      const index = typeof payload.index === 'number' ? payload.index : blocksByIndex.size;
      const rawBlock = (payload.content_block as AnthropicContentBlock | undefined) ?? { type: 'text', text: '' };
      const block: AnthropicContentBlock = { ...rawBlock };
      blocksByIndex.set(index, block);
      if (block.type === 'tool_use') {
        toolJsonByIndex.set(index, '');
      } else if (block.type === 'text' && typeof block.text === 'string' && block.text.length > 0) {
        callbacks.onTextDelta?.(block.text);
      } else if (block.type === 'thinking' && typeof block.thinking === 'string' && block.thinking.length > 0) {
        callbacks.onReasoningDelta?.(block.thinking);
      }
      continue;
    }

    if (type === 'content_block_delta') {
      const index = typeof payload.index === 'number' ? payload.index : Math.max(0, blocksByIndex.size - 1);
      const delta = payload.delta as Record<string, unknown> | undefined;
      if (!delta) continue;
      let block = blocksByIndex.get(index);
      if (!block) {
        block = { type: delta.type === 'thinking_delta' ? 'thinking' : 'text' };
        blocksByIndex.set(index, block);
      }

      if (delta.type === 'text_delta' && typeof delta.text === 'string') {
        block.text = (block.text ?? '') + delta.text;
        if (delta.text.length > 0) {
          callbacks.onTextDelta?.(delta.text);
        }
      } else if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string') {
        block.thinking = (block.thinking ?? '') + delta.thinking;
        if (delta.thinking.length > 0) {
          callbacks.onReasoningDelta?.(delta.thinking);
        }
      } else if (delta.type === 'signature_delta' && typeof delta.signature === 'string') {
        block.signature = (block.signature ?? '') + delta.signature;
      } else if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
        toolJsonByIndex.set(index, (toolJsonByIndex.get(index) ?? '') + delta.partial_json);
      }
      continue;
    }

    if (type === 'content_block_stop') {
      if (typeof payload.index === 'number') {
        finalizeToolBlock(payload.index);
      }
      continue;
    }

    if (type === 'message_delta') {
      const delta = payload.delta as { stop_reason?: string | null } | undefined;
      if (delta && 'stop_reason' in delta) {
        stopReason = delta.stop_reason;
      }
      const deltaUsage = payload.usage as AnthropicResponse['usage'] | undefined;
      if (deltaUsage) {
        if (typeof deltaUsage.output_tokens === 'number') usage.output_tokens = deltaUsage.output_tokens;
        if (typeof deltaUsage.input_tokens === 'number') usage.input_tokens = deltaUsage.input_tokens;
        if (typeof deltaUsage.cache_read_input_tokens === 'number') {
          usage.cache_read_input_tokens = deltaUsage.cache_read_input_tokens;
        }
        if (typeof deltaUsage.cache_creation_input_tokens === 'number') {
          usage.cache_creation_input_tokens = deltaUsage.cache_creation_input_tokens;
        }
      }
    }
  }

  for (const index of toolJsonByIndex.keys()) {
    finalizeToolBlock(index);
  }

  const content = Array.from(blocksByIndex.entries())
    .sort(([a], [b]) => a - b)
    .map(([, block]) => block);

  return {
    content,
    ...(stopReason !== undefined ? { stop_reason: stopReason } : {}),
    usage,
  };
}

function resolveAnthropicThinkingBudget(p: LoopParams): number | undefined {
  const explicit = p.meta?.thinkingBudgetTokens;
  if (typeof explicit === 'number' && explicit >= 1024) {
    return explicit;
  }
  const routed = p.meta?.routingDecision?.thinkingBudgetTokens;
  if (typeof routed === 'number' && routed >= 1024 && !/haiku/i.test(p.model)) {
    return routed;
  }
  if (p.meta?.reasoningEffort && !/haiku/i.test(p.model)) {
    const map: Record<'low' | 'medium' | 'high', number> = {
      low: 2048,
      medium: 8192,
      high: 16384,
    };
    return map[p.meta.reasoningEffort];
  }
  return undefined;
}

/**
 * Attaches a rolling `cache_control: { type: 'ephemeral' }` breakpoint to the latest
 * user/tool-result turn without mutating the underlying append-only conversation array.
 */
function buildWireMessagesWithRollingCache(
  convo: Array<{ role: 'user' | 'assistant'; content: unknown }>,
  enableCaching?: boolean
): Array<{ role: 'user' | 'assistant'; content: unknown }> {
  if (!enableCaching || convo.length === 0) {
    return convo;
  }
  let lastUserIdx = -1;
  for (let i = convo.length - 1; i >= 0; i--) {
    if (convo[i].role === 'user') {
      lastUserIdx = i;
      break;
    }
  }
  if (lastUserIdx === -1) {
    return convo;
  }

  return convo.map((entry, idx) => {
    if (idx !== lastUserIdx) {
      return entry;
    }
    if (typeof entry.content === 'string') {
      return {
        role: 'user',
        content: [
          {
            type: 'text',
            text: entry.content,
            cache_control: { type: 'ephemeral' },
          },
        ],
      };
    }
    if (Array.isArray(entry.content) && entry.content.length > 0) {
      const clonedBlocks = (entry.content as Array<Record<string, unknown>>).map((b, bIdx, arr) =>
        bIdx === arr.length - 1 ? { ...b, cache_control: { type: 'ephemeral' } } : b
      );
      return {
        role: 'user',
        content: clonedBlocks,
      };
    }
    return entry;
  });
}

function estimateAnthropicConvoTokens(
  systemText: string,
  toolsJsonLen: number,
  convo: Array<{ role: 'user' | 'assistant'; content: unknown }>
): number {
  let chars = systemText.length + toolsJsonLen;
  for (const m of convo) {
    chars += typeof m.content === 'string' ? m.content.length : JSON.stringify(m.content).length;
  }
  return Math.ceil(chars / 4);
}

export async function runAnthropicLoop(p: LoopParams): Promise<string> {
  const systemText = p.messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n\n')
    .trim();

  const hasSlowSfTool = p.tools.some((t) => t.name === 'sf_cli' || t.name === 'sf_deploy');
  const staticCacheControl: { type: 'ephemeral'; ttl?: '1h' } = hasSlowSfTool
    ? { type: 'ephemeral', ttl: '1h' }
    : { type: 'ephemeral' };

  const systemBlocks = systemText
    ? [
        {
          type: 'text',
          text: systemText,
          ...(p.enableCaching ? { cache_control: staticCacheControl } : {}),
        },
      ]
    : undefined;

  const rawToolDefs = [
    ...p.tools.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.inputSchema,
    })),
    ...(p.meta?.responseSchema
      ? [
          {
            name: SUBMIT_STRUCTURED_OUTPUT_TOOL,
            description:
              'Submit the final structured JSON payload strictly conforming to the required output schema once all tool work is complete.',
            input_schema: p.meta.responseSchema.schema,
          },
        ]
      : []),
  ];

  const anthropicTools = rawToolDefs.map((t, idx) => ({
    ...t,
    ...(p.enableCaching && idx === rawToolDefs.length - 1 ? { cache_control: staticCacheControl } : {}),
  }));
  const toolsJsonLen = JSON.stringify(anthropicTools).length;

  const convo: Array<{ role: 'user' | 'assistant'; content: unknown }> = p.messages
    .filter((m) => m.role !== 'system')
    .map((m) => ({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: m.content,
    }));

  const thinkingBudget = resolveAnthropicThinkingBudget(p);
  const maxTokens = thinkingBudget ? Math.max(8192, thinkingBudget + 4096) : 8192;
  const compactionThreshold = resolveDiscreteCompactionThreshold(
    'anthropic',
    p.model,
    p.options.compactionThresholdRatio ?? DEFAULT_HISTORY_COMPACTION_RATIO,
    p.options.maxCompactionTokens ?? MAX_DISCRETE_COMPACTION_TOKENS
  );

  let toolResultsTokens = 0;
  const toolResultsByTool: Record<string, number> = {};
  const turnEntriesHistory: CompactionToolLedgerEntry[][] = [];
  const compactedLedgerEntries: CompactionToolLedgerEntry[] = [];

  const shouldStream = Boolean(p.meta?.onTextDelta || p.meta?.onReasoningDelta);

  for (let turn = 1; turn <= p.maxTurns; turn++) {
    const wireMessages = buildWireMessagesWithRollingCache(convo, p.enableCaching);
    const requestInit: Omit<RequestInit, 'signal'> = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': p.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: p.model,
        max_tokens: maxTokens,
        ...(shouldStream ? { stream: true } : {}),
        ...(thinkingBudget ? { thinking: { type: 'enabled', budget_tokens: thinkingBudget } } : {}),
        ...(systemBlocks ? { system: systemBlocks } : {}),
        ...(anthropicTools.length > 0 ? { tools: anthropicTools } : {}),
        messages: wireMessages,
      }),
    };

    let data: AnthropicResponse;
    let streamed = false;
    if (shouldStream) {
      const res = await fetchSseOrJsonWithRetry<AnthropicResponse>({
        providerLabel: 'Anthropic',
        url: `${p.baseUrl}/v1/messages`,
        init: requestInit,
        timeoutMs: p.timeoutMs,
        externalSignal: p.meta?.signal ?? p.options.signal,
        maxRetries: p.options.maxHttpRetries,
        baseDelayMs: p.options.retryBaseDelayMs,
        fetchFn: p.fetchFn,
        consumeSse: (events) =>
          consumeAnthropicSseStream(events, {
            onTextDelta: p.meta?.onTextDelta,
            onReasoningDelta: p.meta?.onReasoningDelta,
          }),
      });
      data = res.data;
      streamed = res.streamed;
    } else {
      data = await fetchJsonWithRetry<AnthropicResponse>({
        providerLabel: 'Anthropic',
        url: `${p.baseUrl}/v1/messages`,
        init: requestInit,
        timeoutMs: p.timeoutMs,
        externalSignal: p.meta?.signal ?? p.options.signal,
        maxRetries: p.options.maxHttpRetries,
        baseDelayMs: p.options.retryBaseDelayMs,
        fetchFn: p.fetchFn,
      });
    }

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
      toolResultsByTool: { ...toolResultsByTool },
      inputTokens: rawIn + cacheRead + cacheWrite,
      cacheReadTokens: cacheRead,
      cacheWriteTokens: cacheWrite,
      outputTokens: outTok,
    });

    const blocks = data.content ?? [];
    if (!streamed) {
      for (const block of blocks) {
        if (block.type === 'thinking' && block.thinking) {
          p.meta?.onReasoningDelta?.(`${block.thinking}\n`);
        }
      }
    }
    const toolUses = blocks.filter((b) => b.type === 'tool_use');
    const structuredCall = toolUses.find((b) => b.name === SUBMIT_STRUCTURED_OUTPUT_TOOL);
    if (structuredCall && toolUses.length === 1) {
      return typeof structuredCall.input === 'string'
        ? structuredCall.input
        : JSON.stringify(structuredCall.input ?? {});
    }

    if (toolUses.length === 0) {
      return blocks
        .filter((b) => b.type === 'text')
        .map((b) => b.text ?? '')
        .join('');
    }

    // Preserve all assistant blocks (including `thinking` and `redacted_thinking`) untouched for KV-cache & signature validity
    convo.push({ role: 'assistant', content: blocks });

    let structuredPayloadFromBatch: string | undefined;
    const currentTurnEntries: CompactionToolLedgerEntry[] = [];
    const toolResults = await executeToolBatch(toolUses, {
      getToolName: (call) => call.name ?? '',
      maxParallelToolCalls: p.options.maxParallelToolCalls,
      worker: async (call, idx) => {
        if (call.name === SUBMIT_STRUCTURED_OUTPUT_TOOL) {
          structuredPayloadFromBatch =
            typeof call.input === 'string' ? call.input : JSON.stringify(call.input ?? {});
          return {
            type: 'tool_result',
            tool_use_id: call.id,
            content: 'Structured output captured.',
          };
        }
        const callId = call.id ?? `ant-t${turn}-${idx}`;
        const toolName = call.name ?? '';
        const executed = await executeAndPrepareToolResult(p, callId, toolName, call.input);
        toolResultsTokens += executed.tokens;
        if (toolName) {
          toolResultsByTool[toolName] = (toolResultsByTool[toolName] ?? 0) + executed.tokens;
          currentTurnEntries.push({
            toolName,
            keyArg: extractToolKeyArg(toolName, call.input),
            ok: !executed.isError,
          });
        }
        return {
          type: 'tool_result',
          tool_use_id: call.id,
          content: executed.text,
          ...(executed.isError ? { is_error: true } : {}),
        };
      },
    });

    if (structuredPayloadFromBatch !== undefined) {
      return structuredPayloadFromBatch;
    }

    turnEntriesHistory.push(currentTurnEntries);

    // Append-only between turns; ONLY reset once if cumulative estimated prompt tokens exceed threshold
    convo.push({ role: 'user', content: toolResults });

    const estimatedPromptTokens = estimateAnthropicConvoTokens(systemText, toolsJsonLen, convo);
    if (estimatedPromptTokens > compactionThreshold && convo.length > 5) {
      const removedCount = convo.length - 3;
      const headUser = convo[0];
      const tailTurns = convo.slice(-2);
      if (turnEntriesHistory.length > 1) {
        compactedLedgerEntries.push(...turnEntriesHistory.slice(0, -1).flat());
        turnEntriesHistory.splice(0, turnEntriesHistory.length - 1);
      }
      const ledger = buildCompactionToolLedger(compactedLedgerEntries);
      const checkpointText = ledger
        ? `[Discrete context checkpoint reset: compacted ${removedCount} intermediate turn(s) to reclaim context window.]\n${ledger}`
        : `[Discrete context checkpoint reset: compacted ${removedCount} intermediate turn(s) to reclaim context window.]`;
      convo.length = 0;
      convo.push(
        headUser,
        {
          role: 'assistant',
          content: [
            {
              type: 'text',
              text: checkpointText,
            },
          ],
        },
        {
          role: 'user',
          content: '[Checkpoint acknowledged. Continue from the latest state below.]',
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

  throw new Error(`Agent turn budget exceeded (${p.maxTurns} turns) on Anthropic provider.`);
}
