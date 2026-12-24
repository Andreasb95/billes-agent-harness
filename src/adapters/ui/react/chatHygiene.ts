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
