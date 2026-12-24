import test from 'node:test';
import assert from 'node:assert/strict';
import {
  accumulateSessionChatUsage,
  EMPTY_SESSION_CHAT_USAGE,
  formatTokenCount,
} from '../src/adapters/ui/react/chatHygiene';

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
