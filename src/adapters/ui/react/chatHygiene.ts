export const CHAT_HYGIENE_MIN_MESSAGES = 8;
export const CHAT_HYGIENE_MIN_CHARS = 12_000;

export interface ChatContextHygieneStatus {
  messageCount: number;
  estimatedChars: number;
  shouldSuggestReset: boolean;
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
      messageCount >= CHAT_HYGIENE_MIN_MESSAGES || estimatedChars >= CHAT_HYGIENE_MIN_CHARS,
  };
}
