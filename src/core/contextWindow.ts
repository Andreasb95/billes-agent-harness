import { ChatMessage, ToolDefinition } from './hostAdapter';

export interface ContextWindowSegments {
  system: number;
  tools: number;
  user: number;
  assistant: number;
  toolResults: number;
}

export interface ContextWindowBreakdown {
  role: string;
  packageId?: string;
  model?: string;
  totalTokens: number;
  maxPromptTokens?: number;
  segments: ContextWindowSegments;
  calibrated: boolean;
  timestamp: string;
}

/**
 * Rough token estimator (~4 chars per token).
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

/**
 * Computes a segmented context window breakdown for an agent invocation,
 * optionally calibrated against the model's reported input token count.
 */
export function computeContextWindowBreakdown(params: {
  role: string;
  packageId?: string;
  model?: string;
  messages: ChatMessage[];
  tools: ToolDefinition[];
  toolResultsTokens?: number;
  actualInputTokens?: number;
  maxPromptTokens?: number;
}): ContextWindowBreakdown {
  let system = 0;
  let user = 0;
  let assistant = 0;

  for (const msg of params.messages) {
    const tokens = estimateTokens(msg.content);
    if (msg.role === 'system') system += tokens;
    else if (msg.role === 'user') user += tokens;
    else if (msg.role === 'assistant') assistant += tokens;
  }

  const toolsText = params.tools
    .map((t) => `${t.name}\n${t.description}\n${JSON.stringify(t.inputSchema)}`)
    .join('\n');
  const tools = estimateTokens(toolsText);
  const toolResults = Math.max(0, Math.round(params.toolResultsTokens ?? 0));

  const rawTotal = system + tools + user + assistant + toolResults;
  const actual = params.actualInputTokens;

  if (actual !== undefined && actual > 0 && rawTotal > 0) {
    const scale = actual / rawTotal;
    const scaled: ContextWindowSegments = {
      system: Math.round(system * scale),
      tools: Math.round(tools * scale),
      user: Math.round(user * scale),
      assistant: Math.round(assistant * scale),
      toolResults: Math.round(toolResults * scale),
    };
    const diff = actual - (scaled.system + scaled.tools + scaled.user + scaled.assistant + scaled.toolResults);
    if (diff !== 0) {
      scaled.user = Math.max(0, scaled.user + diff);
    }
    return {
      role: params.role,
      ...(params.packageId ? { packageId: params.packageId } : {}),
      ...(params.model ? { model: params.model } : {}),
      totalTokens: actual,
      ...(params.maxPromptTokens ? { maxPromptTokens: params.maxPromptTokens } : {}),
      segments: scaled,
      calibrated: true,
      timestamp: new Date().toISOString(),
    };
  }

  return {
    role: params.role,
    ...(params.packageId ? { packageId: params.packageId } : {}),
    ...(params.model ? { model: params.model } : {}),
    totalTokens: rawTotal,
    ...(params.maxPromptTokens ? { maxPromptTokens: params.maxPromptTokens } : {}),
    segments: { system, tools, user, assistant, toolResults },
    calibrated: false,
    timestamp: new Date().toISOString(),
  };
}
