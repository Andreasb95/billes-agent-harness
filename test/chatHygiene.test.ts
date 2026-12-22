import test from 'node:test';
import assert from 'node:assert/strict';
import {
  accumulateSessionChatUsage,
  CHAT_HYGIENE_MIN_CHARS,
  CHAT_HYGIENE_MIN_MESSAGES,
  CHAT_HYGIENE_MIN_MESSAGES_MIN_CHARS,
  EMPTY_SESSION_CHAT_USAGE,
  evaluateChatContextHygiene,
  formatTokenCount,
} from '../src/adapters/ui/react/chatHygiene';

test('evaluateChatContextHygiene stays quiet for short threads and small message-only threads', () => {
  const shortStatus = evaluateChatContextHygiene([
    { content: 'Fix the Apex trigger null check' },
    { content: 'Updated AccountTriggerHandler.cls' },
  ]);
  assert.equal(shortStatus.messageCount, 2);
  assert.equal(shortStatus.shouldSuggestReset, false);

  const manyShortMsgs = Array.from({ length: 12 }, (_, idx) => ({
    content: `short msg ${idx} `.repeat(10),
  }));
  const manyShortStatus = evaluateChatContextHygiene(manyShortMsgs);
  assert.equal(manyShortStatus.shouldSuggestReset, false);
});

test('evaluateChatContextHygiene triggers at message count + min chars threshold', () => {
  const perMsgLen = Math.ceil(CHAT_HYGIENE_MIN_MESSAGES_MIN_CHARS / CHAT_HYGIENE_MIN_MESSAGES);
  const messages = Array.from({ length: CHAT_HYGIENE_MIN_MESSAGES }, () => ({
    content: 'a'.repeat(perMsgLen),
  }));

  const status = evaluateChatContextHygiene(messages);
  assert.equal(status.messageCount, CHAT_HYGIENE_MIN_MESSAGES);
  assert.equal(status.shouldSuggestReset, true);
});

test('evaluateChatContextHygiene triggers at character length threshold', () => {
  const status = evaluateChatContextHygiene([
    { content: 'a'.repeat(CHAT_HYGIENE_MIN_CHARS) },
  ]);

  assert.equal(status.messageCount, 1);
  assert.equal(status.estimatedChars, CHAT_HYGIENE_MIN_CHARS);
  assert.equal(status.shouldSuggestReset, true);
});

test('accumulateSessionChatUsage sums tokens, credits, and turns', () => {
  const afterTurn1 = accumulateSessionChatUsage(EMPTY_SESSION_CHAT_USAGE, {
    inputTokens: 1200,
    cacheReadTokens: 300,
    outputTokens: 450,
    aiCredits: 0.0125,
  });
  const afterTurn2 = accumulateSessionChatUsage(afterTurn1, {
    inputTokens: 800,
    outputTokens: 250,
    aiCredits: 0.0075,
  });

  assert.equal(afterTurn2.turns, 2);
  assert.equal(afterTurn2.inputTokens, 2000);
  assert.equal(afterTurn2.cacheReadTokens, 300);
  assert.equal(afterTurn2.outputTokens, 700);
  assert.ok(Math.abs(afterTurn2.aiCredits - 0.02) < 1e-9);
});

test('formatTokenCount formats small, thousands, and millions', () => {
  assert.equal(formatTokenCount(420), '420');
  assert.equal(formatTokenCount(1540), '1.5k');
  assert.equal(formatTokenCount(1_250_000), '1.25M');
});
