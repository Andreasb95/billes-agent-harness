import { estimateTokens } from '../core/contextWindow';
import {
  DEFAULT_HISTORY_COMPACTION_RATIO,
  LoopParams,
  executeAndPrepareToolResult,
  fetchJsonWithRetry,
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

  const systemBlocks = systemText
    ? [
        {
          type: 'text',
          text: systemText,
          ...(p.enableCaching ? { cache_control: { type: 'ephemeral' } } : {}),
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
    ...(p.enableCaching && idx === rawToolDefs.length - 1 ? { cache_control: { type: 'ephemeral' } } : {}),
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
    p.options.compactionThresholdRatio ?? DEFAULT_HISTORY_COMPACTION_RATIO
  );

  let toolResultsTokens = 0;
  const toolResultsByTool: Record<string, number> = {};

  for (let turn = 1; turn <= p.maxTurns; turn++) {
    const wireMessages = buildWireMessagesWithRollingCache(convo, p.enableCaching);
    const data = await fetchJsonWithRetry<{
      content?: AnthropicContentBlock[];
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
          max_tokens: maxTokens,
          ...(thinkingBudget ? { thinking: { type: 'enabled', budget_tokens: thinkingBudget } } : {}),
          ...(systemBlocks ? { system: systemBlocks } : {}),
          ...(anthropicTools.length > 0 ? { tools: anthropicTools } : {}),
          messages: wireMessages,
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
      toolResultsByTool: { ...toolResultsByTool },
      inputTokens: rawIn + cacheRead + cacheWrite,
      cacheReadTokens: cacheRead,
      cacheWriteTokens: cacheWrite,
      outputTokens: outTok,
    });

    const blocks = data.content ?? [];
    for (const block of blocks) {
      if (block.type === 'thinking' && block.thinking) {
        p.meta?.onReasoningDelta?.(`${block.thinking}\n`);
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

    // Append-only between turns; ONLY reset once if cumulative estimated prompt tokens exceed 65% of maxPromptTokens
    convo.push({ role: 'user', content: toolResults });

    const estimatedPromptTokens = estimateAnthropicConvoTokens(systemText, toolsJsonLen, convo);
    if (estimatedPromptTokens > compactionThreshold && convo.length > 5) {
      const removedCount = convo.length - 3;
      const headUser = convo[0];
      const tailTurns = convo.slice(-2);
      convo.length = 0;
      convo.push(
        headUser,
        {
          role: 'assistant',
          content: [
            {
              type: 'text',
              text: `[Discrete 65% context checkpoint reset: compacted ${removedCount} intermediate turn(s) to reclaim context window.]`,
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
