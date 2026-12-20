import { ChatMessage, ToolDefinition } from './hostAdapter';

export interface ContextWindowSegments {
  system: number;
  tools: number;
  user: number;
  assistant: number;
  toolResults: number;
}

export interface ContextWindowDetailItem {
  name: string;
  tokens: number;
}

export interface ContextWindowDetails {
  systemParts: ContextWindowDetailItem[];
  toolItems: ContextWindowDetailItem[];
  messageCounts: {
    system: number;
    user: number;
    assistant: number;
  };
}

export interface ContextWindowBreakdown {
  role: string;
  packageId?: string;
  model?: string;
  totalTokens: number;
  maxPromptTokens?: number;
  segments: ContextWindowSegments;
  details?: ContextWindowDetails;
  calibrated: boolean;
  timestamp: string;
}

/**
 * Rough token estimator (~4 chars per token).
 */
export function estimateTokens(text: string): number {
  if (!text) {
    return 0;
  }
  return Math.ceil(text.length / 4);
}

function splitSystemContentParts(messages: ChatMessage[]): ContextWindowDetailItem[] {
  const parts: ContextWindowDetailItem[] = [];
  const systemMsgs = messages.filter((m) => m.role === 'system');
  if (systemMsgs.length === 0) {
    return parts;
  }

  const combined = systemMsgs.map((m) => m.content).join('\n\n');
  const lines = combined.split(/\r?\n/);
  let currentLabel = 'Role Instructions & Guardrails';
  let buffer: string[] = [];

  const flush = () => {
    const text = buffer.join('\n').trim();
    if (!text) {
      return;
    }
    const tokens = estimateTokens(text);
    const existing = parts.find((p) => p.name === currentLabel);
    if (existing) existing.tokens += tokens;
    else parts.push({ name: currentLabel, tokens });
    buffer = [];
  };

  for (const line of lines) {
    const headingMatch = line.match(/^#{1,3}\s+(.+)$/);
    if (headingMatch) {
      const heading = headingMatch[1].trim();
      const lower = heading.toLowerCase();
      let mapped: string | undefined;
      if (lower.includes('skill')) mapped = 'Preloaded Skills';
      else if (lower.includes('reference') || lower.includes('sandbox')) mapped = 'References & Sandbox Rules';
      else if (lower.includes('fingerprint') || lower.includes('codebase') || lower.includes('project')) {
        mapped = 'Codebase Context';
      } else if (lower.includes('output') || lower.includes('schema') || lower.includes('format')) {
        mapped = 'Output Schema & Format';
      }
      if (mapped && mapped !== currentLabel) {
        flush();
        currentLabel = mapped;
      }
    }
    buffer.push(line);
  }
  flush();

  return parts.sort((a, b) => b.tokens - a.tokens);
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
  let systemCount = 0;
  let userCount = 0;
  let assistantCount = 0;

  for (const msg of params.messages) {
    const tokens = estimateTokens(msg.content);
    if (msg.role === 'system') {
      system += tokens;
      systemCount++;
    } else if (msg.role === 'user') {
      user += tokens;
      userCount++;
    } else if (msg.role === 'assistant') {
      assistant += tokens;
      assistantCount++;
    }
  }

  const rawSystemParts = splitSystemContentParts(params.messages);
  const rawToolItems: ContextWindowDetailItem[] = params.tools
    .map((t) => ({
      name: t.name,
      tokens: estimateTokens(`${t.name}\n${t.description}\n${JSON.stringify(t.inputSchema)}`),
    }))
    .sort((a, b) => b.tokens - a.tokens);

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
      details: {
        systemParts: rawSystemParts.map((p) => ({ name: p.name, tokens: Math.round(p.tokens * scale) })),
        toolItems: rawToolItems.map((t) => ({ name: t.name, tokens: Math.round(t.tokens * scale) })),
        messageCounts: { system: systemCount, user: userCount, assistant: assistantCount },
      },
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
    details: {
      systemParts: rawSystemParts,
      toolItems: rawToolItems,
      messageCounts: { system: systemCount, user: userCount, assistant: assistantCount },
    },
    calibrated: false,
    timestamp: new Date().toISOString(),
  };
}
