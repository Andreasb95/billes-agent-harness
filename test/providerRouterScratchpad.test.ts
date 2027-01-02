import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import test from 'node:test';
import { ModelRoutingConfig } from '../src/config/schemas/modelRoutingConfig';
import { ContextWindowBreakdown } from '../src/core/contextWindow';
import { DEFAULT_MAX_DECISION_HISTORY, ModelRouter } from '../src/core/modelRouter';
import {
  maybeOffloadToolResult,
  pruneOldScratchpadSessions,
} from '../src/core/scratchpad';
import { runAnthropicLoop } from '../src/providers/anthropicProvider';
import { reportTurnTelemetry } from '../src/providers/httpRetry';

test('pruneOldScratchpadSessions removes stale session directories while preserving recent ones', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-scratch-prune-'));
  try {
    // Missing scratch directory returns zeros cleanly
    const emptyRes = await pruneOldScratchpadSessions(tmpDir);
    assert.deepEqual(emptyRes, { removedDirs: 0, freedBytes: 0 });

    const scratchRoot = path.join(tmpDir, '.harness', 'scratch');
    const oldSessionDir = path.join(scratchRoot, 'old-session');
    const recentSessionDir = path.join(scratchRoot, 'recent-session');
    await fs.mkdir(oldSessionDir, { recursive: true });
    await fs.mkdir(recentSessionDir, { recursive: true });

    const oldPayload = 'A'.repeat(2048);
    const recentPayload = 'B'.repeat(1024);
    await fs.writeFile(path.join(oldSessionDir, 'call-1.txt'), oldPayload, 'utf-8');
    await fs.writeFile(path.join(recentSessionDir, 'call-2.txt'), recentPayload, 'utf-8');

    // Backdate oldSessionDir by 48 hours
    const oldTime = new Date(Date.now() - 48 * 60 * 60 * 1000);
    await fs.utimes(oldSessionDir, oldTime, oldTime);

    const pruned = await pruneOldScratchpadSessions(tmpDir, 24 * 60 * 60 * 1000);
    assert.equal(pruned.removedDirs, 1);
    assert.equal(pruned.freedBytes, Buffer.byteLength(oldPayload, 'utf-8'));

    // Old directory removed, recent directory preserved
    await assert.rejects(() => fs.stat(oldSessionDir));
    const recentStat = await fs.stat(recentSessionDir);
    assert.equal(recentStat.isDirectory(), true);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
});

test('maybeOffloadToolResult extracts structure-aware JSON summary for oversized sf_cli payloads and falls back to head/tail for plain text', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-scratch-json-'));
  try {
    const failures = Array.from({ length: 12 }, (_, idx) => ({
      fullName: `AccountHelper_${idx}`,
      componentType: 'ApexClass',
      fileName: `force-app/main/default/classes/AccountHelper_${idx}.cls`,
      lineNumber: idx + 10,
      problem: `Variable does not exist: foo_${idx} ${'x'.repeat(200)}`,
    }));

    const sfCliPayload = JSON.stringify(
      {
        status: 1,
        name: 'DeployFailed',
        message: 'Deploy failed with 12 component errors.',
        result: {
          success: false,
          status: 'Failed',
          numberComponentsTotal: 25,
          numberComponentsDeployed: 13,
          numberComponentErrors: 12,
          summary: {
            outcome: 'Failed',
            testsRan: 10,
            failing: 2,
          },
          details: {
            componentFailures: failures,
            componentSuccesses: Array.from({ length: 40 }, (_, i) => ({
              fullName: `HealthyClass_${i}`,
              body: 'padding-'.repeat(40),
            })),
          },
        },
        warnings: ['Deprecated API version'],
      },
      null,
      2
    );

    const res = await maybeOffloadToolResult(sfCliPayload, {
      workspaceRoot: tmpDir,
      sessionOrPackageId: 'pkg-deploy',
      toolCallId: 'sf-deploy-1',
      toolName: 'sf_cli',
      maxInlineChars: 2_000,
    });

    assert.equal(res.offloaded, true);
    assert.ok(res.scratchRelativePath?.includes('.harness/scratch/pkg-deploy/sf-deploy-1.txt'));
    assert.match(res.text, /OFF-CONTEXT SCRATCHPAD/);
    assert.match(res.text, /"topLevelKeys"/);
    assert.match(res.text, /"status":\s*1/);
    assert.match(res.text, /"name":\s*"DeployFailed"/);
    assert.match(res.text, /"success":\s*false/);
    assert.match(res.text, /"numberComponentsTotal":\s*25/);
    assert.match(res.text, /"numberComponentErrors":\s*12/);
    assert.match(res.text, /"componentFailureCount":\s*12/);
    assert.match(res.text, /"outcome":\s*"Failed"/);
    assert.match(res.text, /AccountHelper_0/);
    // Should be capped to first 5 failures rather than dumping all 12
    assert.doesNotMatch(res.text, /AccountHelper_11/);

    // Verify full raw JSON was persisted on disk
    const persisted = await fs.readFile(path.resolve(tmpDir, res.scratchRelativePath!), 'utf-8');
    assert.equal(persisted, sfCliPayload);

    // Non-JSON text should fall back to head/tail slicing
    const plainText = `HEAD_MARKER\n${'line of log output\n'.repeat(300)}TAIL_MARKER`;
    const plainRes = await maybeOffloadToolResult(plainText, {
      workspaceRoot: tmpDir,
      sessionOrPackageId: 'pkg-deploy',
      toolCallId: 'plain-1',
      maxInlineChars: 1_500,
    });
    assert.equal(plainRes.offloaded, true);
    assert.match(plainRes.text, /HEAD_MARKER/);
    assert.match(plainRes.text, /TAIL_MARKER/);
    assert.match(plainRes.text, /Omitted \d+ middle chars/);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
});

test('ModelRouter enforces half-open single-probe guard and clears probeInFlight on success, failure, or non-retryable error', async () => {
  let now = 10_000;
  const cfg: ModelRoutingConfig = {
    version: 1,
    defaultProfile: 'balanced',
    circuitBreaker: {
      enabled: true,
      failureThreshold: 1,
      cooldownMs: 30_000,
    },
    profiles: {
      balanced: {
        globalDefault: 'primary-model',
        tierModels: { fast: 'fast-model', standard: 'primary-model', reasoning: 'reasoning-model' },
        roleDefaults: { developer: 'primary-model' },
        escalationChain: ['primary-model'],
        roleEscalationChains: {},
        contextRules: [],
        fallbackChains: {
          'primary-model': ['fallback-1', 'fallback-2'],
        },
      },
    },
  };

  const router = new ModelRouter(cfg, { nowFn: () => now });

  // Trip circuit on primary-model
  router.recordFailure('primary-model', new Error('503 Service Unavailable'));
  assert.equal(router.getCircuitState('primary-model').state, 'open');

  // Advance past cooldown -> half-open
  now += 31_000;
  assert.equal(router.getCircuitState('primary-model').state, 'half-open');
  assert.equal(router.getCircuitState('primary-model').probeInFlight, false);

  // Start Caller 1 probe and hold it open
  let releaseProbe!: () => void;
  const probeGate = new Promise<void>((resolve) => {
    releaseProbe = resolve;
  });

  const caller1Models: string[] = [];
  const caller1Promise = router.executeWithFallback({ role: 'developer' }, async (dec) => {
    caller1Models.push(dec.selectedModel);
    await probeGate;
    return 'caller1-ok';
  });

  // While Caller 1 probe is in flight, circuit state reports probeInFlight = true
  assert.equal(router.getCircuitState('primary-model').state, 'half-open');
  assert.equal(router.getCircuitState('primary-model').probeInFlight, true);

  // Concurrent Caller 2 skips primary-model and routes to fallback-1
  const caller2Models: string[] = [];
  const caller2Result = await router.executeWithFallback({ role: 'developer' }, async (dec) => {
    caller2Models.push(dec.selectedModel);
    return 'caller2-ok';
  });
  assert.equal(caller2Result.result, 'caller2-ok');
  assert.deepEqual(caller2Models, ['fallback-1']);
  assert.equal(caller2Result.decision.fallbackUsed, true);
  assert.equal(caller2Result.decision.fallbackFrom, 'primary-model');

  // Finish Caller 1 probe -> circuit closes and clears probeInFlight
  releaseProbe();
  const caller1Result = await caller1Promise;
  assert.equal(caller1Result.result, 'caller1-ok');
  assert.deepEqual(caller1Models, ['primary-model']);
  assert.equal(router.getCircuitState('primary-model').state, 'closed');
  assert.equal(router.getCircuitState('primary-model').probeInFlight, false);

  // Trip again, advance to half-open, and verify a non-retryable error still clears probeInFlight
  router.recordFailure('primary-model', new Error('503 Service Unavailable'));
  now += 31_000;
  await assert.rejects(
    () =>
      router.executeWithFallback({ role: 'developer' }, async () => {
        throw new Error('Non-retryable schema mismatch');
      }),
    /Non-retryable schema mismatch/
  );
  assert.equal(router.getCircuitState('primary-model').state, 'half-open');
  assert.equal(router.getCircuitState('primary-model').probeInFlight, false);
});

test('ModelRouter caps decisionHistory at default 500 entries and respects custom maxDecisionHistory', () => {
  assert.equal(DEFAULT_MAX_DECISION_HISTORY, 500);

  let now = 1_000;
  const router = new ModelRouter(undefined, { nowFn: () => (now += 10) });
  for (let i = 0; i < 650; i++) {
    router.resolve({ role: 'developer', packageId: `pkg-${i}` });
  }
  const history = router.getDecisionHistory();
  assert.equal(history.length, 500);
  assert.equal(history[0].packageId, 'pkg-150');
  assert.equal(history[history.length - 1].packageId, 'pkg-649');

  const smallRouter = new ModelRouter(undefined, { maxDecisionHistory: 5 });
  for (let i = 0; i < 12; i++) {
    smallRouter.resolve({ role: 'developer', packageId: `small-${i}` });
  }
  const smallHistory = smallRouter.getDecisionHistory();
  assert.equal(smallHistory.length, 5);
  assert.equal(smallHistory[0].packageId, 'small-7');
  assert.equal(smallHistory[4].packageId, 'small-11');
});

test('reportTurnTelemetry forwards toolResultsByTool into ContextWindowBreakdown and direct API loops populate it', async () => {
  const captured: ContextWindowBreakdown[] = [];
  reportTurnTelemetry({
    options: {
      provider: 'anthropic',
      onContextWindow: (b) => captured.push(b),
    },
    provider: 'anthropic',
    role: 'developer',
    model: 'claude-sonnet-4-5',
    messages: [{ role: 'user', content: 'Inspect files' }],
    tools: [],
    toolResultsTokens: 350,
    toolResultsByTool: {
      sf_cli: 250,
      read_project_file: 100,
    },
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 50,
  });

  assert.equal(captured.length, 1);
  assert.deepEqual(captured[0].details?.toolResultItems, [
    { name: 'sf_cli', tokens: 250 },
    { name: 'read_project_file', tokens: 100 },
  ]);

  // Verify runAnthropicLoop accumulates per-tool result tokens and forwards them on subsequent turns
  const loopBreakdowns: ContextWindowBreakdown[] = [];
  let turn = 0;
  const result = await runAnthropicLoop({
    apiKey: 'test-key',
    baseUrl: 'https://api.anthropic.com',
    model: 'claude-sonnet-4-5',
    role: 'developer',
    messages: [{ role: 'user', content: 'Run tools' }],
    tools: [
      {
        name: 'sf_cli',
        description: 'Run SF CLI',
        inputSchema: { type: 'object', properties: {} },
        execute: async () => 'S'.repeat(800),
      },
      {
        name: 'read_project_file',
        description: 'Read file',
        inputSchema: { type: 'object', properties: {} },
        execute: async () => 'R'.repeat(200),
      },
    ],
    maxTurns: 4,
    timeoutMs: 5_000,
    fetchFn: (async () => {
      turn += 1;
      if (turn === 1) {
        return new Response(
          JSON.stringify({
            content: [
              { type: 'tool_use', id: 'tu-1', name: 'sf_cli', input: {} },
              { type: 'tool_use', id: 'tu-2', name: 'read_project_file', input: {} },
            ],
            usage: { input_tokens: 100, output_tokens: 20 },
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          content: [{ type: 'text', text: 'all done' }],
          usage: { input_tokens: 0, output_tokens: 10 },
        }),
        { status: 200 }
      );
    }) as typeof fetch,
    options: {
      provider: 'anthropic',
      onContextWindow: (b) => loopBreakdowns.push(b),
    },
  });

  assert.equal(result, 'all done');
  assert.equal(loopBreakdowns.length, 2);
  assert.deepEqual(loopBreakdowns[1].details?.toolResultItems, [
    { name: 'sf_cli', tokens: 200 },
    { name: 'read_project_file', tokens: 50 },
  ]);
});
