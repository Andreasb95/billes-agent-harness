import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CHAT_HYGIENE_MIN_CHARS,
  CHAT_HYGIENE_MIN_MESSAGES,
  evaluateChatContextHygiene,
} from '../src/adapters/ui/react/chatHygiene';

test('evaluateChatContextHygiene stays quiet for short threads', () => {
  const status = evaluateChatContextHygiene([
    { content: 'Fix the Apex trigger null check' },
    { content: 'Updated AccountTriggerHandler.cls' },
  ]);

  assert.equal(status.messageCount, 2);
  assert.equal(status.shouldSuggestReset, false);
});

test('evaluateChatContextHygiene triggers at message count threshold', () => {
  const messages = Array.from({ length: CHAT_HYGIENE_MIN_MESSAGES }, (_, idx) => ({
    content: `msg ${idx}`,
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
