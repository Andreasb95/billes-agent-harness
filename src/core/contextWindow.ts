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
  userParts?: ContextWindowDetailItem[];
  toolItems: ContextWindowDetailItem[];
  toolResultItems?: ContextWindowDetailItem[];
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

function addDetailPart(parts: ContextWindowDetailItem[], name: string, text: string): void {
  const trimmed = text.trim();
  if (!trimmed) {
    return;
  }
  const tokens = estimateTokens(trimmed);
  const existing = parts.find((p) => p.name === name);
  if (existing) existing.tokens += tokens;
  else parts.push({ name, tokens });
}

function splitBySectionMatchers(
  messages: ChatMessage[],
  role: 'system' | 'user',
  defaultLabel: string,
  matchLine: (line: string) => string | undefined
): ContextWindowDetailItem[] {
  const parts: ContextWindowDetailItem[] = [];
  const roleMsgs = messages.filter((m) => m.role === role);
  if (roleMsgs.length === 0) {
    return parts;
  }

  const combined = roleMsgs.map((m) => m.content).join('\n\n');
  const lines = combined.split(/\r?\n/);
  let currentLabel = defaultLabel;
  let buffer: string[] = [];

  for (const line of lines) {
    const mapped = matchLine(line);
    if (mapped && mapped !== currentLabel) {
      addDetailPart(parts, currentLabel, buffer.join('\n'));
      currentLabel = mapped;
      buffer = [];
    }
    buffer.push(line);
  }
  addDetailPart(parts, currentLabel, buffer.join('\n'));

  return parts.sort((a, b) => b.tokens - a.tokens);
}

function splitSystemContentParts(messages: ChatMessage[]): ContextWindowDetailItem[] {
  return splitBySectionMatchers(messages, 'system', 'Role Instructions & Guardrails', (line) => {
    if (/^Available skills:/i.test(line)) return 'Available Skills Index';
    if (/^FEATURE CONSTRAINT:/i.test(line)) return 'Feature Constraints';
    if (/^(SFDX Package Directories|Repository Mode):/i.test(line)) return 'Codebase Context';

    const headingMatch = line.match(/^#{1,3}\s+(.+)$/);
    if (!headingMatch) return undefined;

    const lower = headingMatch[1].trim().toLowerCase();
    if (lower.includes('skill')) return 'Preloaded Skills';
    if (lower.includes('reference') || lower.includes('sandbox')) return 'References & Sandbox Rules';
    if (lower.includes('fingerprint') || lower.includes('codebase') || lower.includes('project')) {
      return 'Codebase Context';
    }
    if (lower.includes('output') || lower.includes('schema') || lower.includes('format')) {
      return 'Output Schema & Format';
    }
    return undefined;
  });
}

function splitUserContentParts(messages: ChatMessage[]): ContextWindowDetailItem[] {
  return splitBySectionMatchers(messages, 'user', 'Task Instructions', (line) => {
    if (/^Respond EXCLUSIVELY with valid JSON/i.test(line)) return 'JSON Output Schema';
    if (/^FEATURE REQUEST:/i.test(line)) return 'Feature Request';
    if (/^(ARCHITECT BRIEF|APPROVED BRIEF|SWARM PLAN|WORK PACKAGE|PACKAGE SPECIFICATION):/i.test(line)) {
      return 'Spec & Work Package';
    }
    if (/^(ATTACHED FILES|ATTACHED CONTEXT|USER ATTACHMENTS):/i.test(line)) return 'Attached Files';
    if (/^(BLAST RADIUS|DEPENDENCY GRAPH|AFFECTED FILES):/i.test(line)) return 'Blast Radius & Dependencies';
    if (/^(DESIGN DECISIONS|OPEN QUESTIONS):/i.test(line)) return 'Design Decisions';
    if (/^(TEST FAILURES|VALIDATION ERRORS|REVIEW ISSUES|BLOCKER):/i.test(line)) {
      return 'Errors & Review Feedback';
    }

    const headingMatch = line.match(/^#{1,3}\s+(.+)$/);
    if (!headingMatch) return undefined;

    const lower = headingMatch[1].trim().toLowerCase();
    if (lower.includes('schema') || lower.includes('json')) return 'JSON Output Schema';
    if (lower.includes('attach')) return 'Attached Files';
    if (lower.includes('blast') || lower.includes('depend')) return 'Blast Radius & Dependencies';
    if (lower.includes('brief') || lower.includes('spec') || lower.includes('package') || lower.includes('plan')) {
      return 'Spec & Work Package';
    }
    if (lower.includes('decision') || lower.includes('question')) return 'Design Decisions';
    if (lower.includes('error') || lower.includes('failure') || lower.includes('review') || lower.includes('issue')) {
      return 'Errors & Review Feedback';
    }
    return undefined;
  });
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
  toolResultsByTool?: Record<string, number>;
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
  const rawUserParts = splitUserContentParts(params.messages);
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
  const rawToolResultItems: ContextWindowDetailItem[] = Object.entries(params.toolResultsByTool ?? {})
    .filter(([, tokens]) => tokens > 0)
    .map(([name, tokens]) => ({ name, tokens: Math.round(tokens) }))
    .sort((a, b) => b.tokens - a.tokens);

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
        userParts: rawUserParts.map((p) => ({ name: p.name, tokens: Math.round(p.tokens * scale) })),
        toolItems: rawToolItems.map((t) => ({ name: t.name, tokens: Math.round(t.tokens * scale) })),
        ...(rawToolResultItems.length > 0
          ? {
              toolResultItems: rawToolResultItems.map((t) => ({
                name: t.name,
                tokens: Math.round(t.tokens * scale),
              })),
            }
          : {}),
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
      userParts: rawUserParts,
      toolItems: rawToolItems,
      ...(rawToolResultItems.length > 0 ? { toolResultItems: rawToolResultItems } : {}),
      messageCounts: { system: systemCount, user: userCount, assistant: assistantCount },
    },
    calibrated: false,
    timestamp: new Date().toISOString(),
  };
}
