export const CHAT_HYGIENE_MIN_MESSAGES = 24;
export const CHAT_HYGIENE_MIN_MESSAGES_MIN_CHARS = 8_000;
export const CHAT_HYGIENE_MIN_CHARS = 50_000;

export interface ChatContextHygieneStatus {
  messageCount: number;
  estimatedChars: number;
  shouldSuggestReset: boolean;
}

export interface SessionChatUsage {
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  aiCredits: number;
  turns: number;
}

export const EMPTY_SESSION_CHAT_USAGE: SessionChatUsage = {
  inputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  outputTokens: 0,
  aiCredits: 0,
  turns: 0,
};

export function accumulateSessionChatUsage(
  prev: SessionChatUsage,
  delta?: Partial<Omit<SessionChatUsage, 'turns'>>
): SessionChatUsage {
  if (!delta) return prev;
  return {
    inputTokens: prev.inputTokens + (delta.inputTokens ?? 0),
    cacheReadTokens: prev.cacheReadTokens + (delta.cacheReadTokens ?? 0),
    cacheWriteTokens: prev.cacheWriteTokens + (delta.cacheWriteTokens ?? 0),
    outputTokens: prev.outputTokens + (delta.outputTokens ?? 0),
    aiCredits: prev.aiCredits + (delta.aiCredits ?? 0),
    turns: prev.turns + 1,
  };
}

export function formatTokenCount(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(2)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}k`;
  return String(Math.round(count));
}

/**
 * Evaluates whether an active chat thread has grown long enough that
 * re-sending conversation history on every prompt may noticeably increase
 * token and AI credit usage.
 */
export function evaluateChatContextHygiene(
  messages: ReadonlyArray<{ content: string }>
): ChatContextHygieneStatus {
  const messageCount = messages.length;
  let estimatedChars = 0;
  for (const message of messages) {
    estimatedChars += message.content.length;
  }
  return {
    messageCount,
    estimatedChars,
    shouldSuggestReset:
      estimatedChars >= CHAT_HYGIENE_MIN_CHARS ||
      (messageCount >= CHAT_HYGIENE_MIN_MESSAGES &&
        estimatedChars >= CHAT_HYGIENE_MIN_MESSAGES_MIN_CHARS),
  };
}
