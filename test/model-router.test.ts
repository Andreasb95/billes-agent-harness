import assert from 'node:assert/strict';
import * as fsSync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import test, { after } from 'node:test';

const TEST_SPECS_ROOT = fsSync.mkdtempSync(path.join(os.tmpdir(), 'billes-model-router-specs-'));
const PREV_SPECS_ROOT = process.env.BILLES_SPECS_ROOT;
process.env.BILLES_SPECS_ROOT = TEST_SPECS_ROOT;
after(() => {
  if (PREV_SPECS_ROOT === undefined) delete process.env.BILLES_SPECS_ROOT;
  else process.env.BILLES_SPECS_ROOT = PREV_SPECS_ROOT;
  fsSync.rmSync(TEST_SPECS_ROOT, { recursive: true, force: true });
});
import {
  DEFAULT_MODEL_ROUTING_CONFIG,
  ModelRoutingConfig,
  ModelRoutingConfigError,
  loadModelRoutingConfig,
  parseModelRoutingConfig,
} from '../src/config/schemas/modelRoutingConfig';
import { runHarnessPipeline } from '../src/core/harnessOrchestrator';
import { ChatMessage, CompletionMeta, IdeHostAdapter, ToolDefinition } from '../src/core/hostAdapter';
import { ModelRouter, RoutingDecision } from '../src/core/modelRouter';
import {
  compactMessagesForTokenBudget,
  computeDynamicTokenThreshold,
  summarizeAndCompactMessages,
} from '../src/core/stages/pipelineHelpers';
import { getSpecsDir, loadSpecSession } from '../src/core/specStore';
import { compactToolResultText } from '../src/providers/httpRetry';
import { createDirectApiProvider } from '../src/providers/directApiProviders';

test('parseModelRoutingConfig fails fast on invalid config, missing profile, or circular fallbacks', () => {
  assert.throws(
    () =>
      parseModelRoutingConfig({
        version: 1,
        defaultProfile: 'nonexistent',
        profiles: {
          balanced: { globalDefault: 'claude-sonnet-4.5' },
        },
      }),
    (err: unknown) => err instanceof ModelRoutingConfigError && err.message.includes('nonexistent')
  );

  assert.throws(
    () =>
      parseModelRoutingConfig({
        version: 1,
        defaultProfile: 'balanced',
        profiles: {
          balanced: {
            globalDefault: 'model-a',
            fallbackChains: {
              'model-a': ['model-b'],
              'model-b': ['model-a'],
            },
          },
        },
      }),
    (err: unknown) => err instanceof ModelRoutingConfigError && /Circular fallback chain/i.test(err.message)
  );

  assert.throws(
    () =>
      parseModelRoutingConfig({
        version: 1,
        defaultProfile: 'balanced',
        profiles: {
          balanced: {
            globalDefault: 'model-a',
            contextRules: [
              {
                id: 'bad-range',
                when: { minInputTokens: 50_000, maxInputTokens: 10_000 },
                targetModel: 'model-a',
              },
            ],
          },
        },
      }),
    (err: unknown) => err instanceof ModelRoutingConfigError && /minInputTokens/i.test(err.message)
  );
});

test('loadModelRoutingConfig falls back to defaults when absent and fails fast on malformed file', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-routing-cfg-'));
  try {
    const repoCfg = await loadModelRoutingConfig(process.cwd());
    assert.equal(repoCfg.defaultProfile, 'fusion-efficient');

    const defaultCfg = await loadModelRoutingConfig(tmpDir);
    assert.equal(defaultCfg.defaultProfile, 'fusion-efficient');
    assert.ok(defaultCfg.profiles['balanced']);
    assert.ok(defaultCfg.profiles['max-quality']);
    assert.ok(defaultCfg.profiles['fast-cheap']);

    await fs.writeFile(path.join(tmpDir, 'model-routing.config.json'), '{ invalid json', 'utf-8');
    await assert.rejects(
      () => loadModelRoutingConfig(tmpDir),
      (err: unknown) => err instanceof ModelRoutingConfigError
    );

    await assert.rejects(
      () => loadModelRoutingConfig(tmpDir, 'missing-routing.json'),
      (err: unknown) => err instanceof ModelRoutingConfigError && /not found/i.test(err.message)
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
});

test('compactMessagesForTokenBudget compacts middle turns dynamically and preserves last 6 messages', () => {
  assert.equal(computeDynamicTokenThreshold('fusion'), 140_000);
  assert.equal(computeDynamicTokenThreshold('gpt-4o'), 89_600);
  assert.equal(computeDynamicTokenThreshold('gpt-4.1'), 200_000);

  const big = 'x'.repeat(4000); // ~1000 tokens each
  const msgs: ChatMessage[] = [
    { role: 'system', content: 'System prompt' },
    { role: 'user', content: 'Initial request' },
    { role: 'assistant', content: big },
    { role: 'user', content: big },
    { role: 'assistant', content: 'Turn 2 reply' },
    { role: 'user', content: 'Turn 2 follow-up' },
    { role: 'assistant', content: 'Turn 3 reply' },
    { role: 'user', content: 'Turn 3 follow-up' },
    { role: 'assistant', content: 'Latest reply' },
    { role: 'user', content: 'Latest follow-up' },
  ];

  const compacted = compactMessagesForTokenBudget(msgs, 500);
  assert.equal(compacted.length, 9); // 2 head + 1 marker + 6 tail
  assert.equal(compacted[0].content, 'System prompt');
  assert.equal(compacted[1].content, 'Initial request');
  assert.match(compacted[2].content, /2 earlier intermediate message/);
  assert.equal(compacted[7].content, 'Latest reply');
  assert.equal(compacted[8].content, 'Latest follow-up');
});

test('summarizeAndCompactMessages uses fast summarizer and falls back gracefully on error', async () => {
  const big = 'x'.repeat(4000);
  const msgs: ChatMessage[] = [
    { role: 'system', content: 'System prompt' },
    { role: 'user', content: 'Initial request' },
    { role: 'assistant', content: big },
    { role: 'user', content: big },
    { role: 'assistant', content: 'T2' },
    { role: 'user', content: 'U2' },
    { role: 'assistant', content: 'T3' },
    { role: 'user', content: 'U3' },
    { role: 'assistant', content: 'Latest reply' },
    { role: 'user', content: 'Latest follow-up' },
  ];

  const summarized = await summarizeAndCompactMessages(msgs, 500, async () => '- Decided to use Apex helper.');
  assert.equal(summarized.length, 9);
  assert.match(summarized[2].content, /Compacted summary of 2 earlier message/);
  assert.match(summarized[2].content, /Decided to use Apex helper/);

  const fallback = await summarizeAndCompactMessages(msgs, 500, async () => {
    throw new Error('summarizer unavailable');
  });
  assert.equal(fallback.length, 9);
  assert.match(fallback[2].content, /2 earlier intermediate message\(s\) compacted/);
});

test('compactToolResultText helper remains backward-compatible while direct API loops keep tool turns 100% append-only for KV-cache stability', async () => {
  const short = 'small output';
  assert.equal(compactToolResultText(short), short);
  const long = 'A'.repeat(1200);
  const compacted = compactToolResultText(long);
  assert.ok(compacted.length < long.length);
  assert.match(compacted, /older tool output compacted: 1200 chars total/);

  // Simulate 4-turn OpenAI Responses API tool loop and verify earlier tool outputs are NOT mutated in-place
  let callIndex = 0;
  let seenTurn4Input: Array<Record<string, unknown>> = [];
  const driver = createDirectApiProvider({
    provider: 'openai',
    apiKey: 'test-key',
    fetchImpl: (async (_url, init) => {
      callIndex += 1;
      const body = JSON.parse(String(init?.body ?? '{}')) as { input: Array<Record<string, unknown>> };
      if (callIndex === 4) {
        seenTurn4Input = body.input;
        return new Response(JSON.stringify({ output_text: 'done', output: [] }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          output: [
            {
              type: 'function_call',
              call_id: `call-${callIndex}`,
              name: 'big_tool',
              arguments: '{}',
            },
          ],
        }),
        { status: 200 }
      );
    }) as typeof fetch,
  });

  const result = await driver(
    [{ role: 'user', content: 'Run tool 3 times' }],
    [
      {
        name: 'big_tool',
        description: 'returns medium output below scratchpad offload limit',
        inputSchema: { type: 'object', properties: {} },
        execute: async () => 'Z'.repeat(1500),
      },
    ],
    'standard'
  );
  assert.equal(result, 'done');
  const toolMsgs = seenTurn4Input.filter((m) => m.type === 'function_call_output');
  assert.equal(toolMsgs.length, 3);
  assert.equal(String(toolMsgs[0].output).length, 1500);
  assert.equal(String(toolMsgs[1].output).length, 1500);
  assert.equal(String(toolMsgs[2].output).length, 1500);
});

test('ModelRouter enforces strict precedence: override > escalation > context > role > global', () => {
  const router = new ModelRouter(DEFAULT_MODEL_ROUTING_CONFIG, { profile: 'balanced' });

  // 5. Global default when no role/context/escalation/override matches
  const globalDec = router.resolve({ role: 'unknown-role' });
  assert.equal(globalDec.selectedModel, 'claude-sonnet-4.5');
  assert.equal(globalDec.matchedRule, 'global_default');
  assert.equal(globalDec.profile, 'balanced');
  assert.equal(globalDec.fallbackUsed, false);

  // 4. Role-based default beats global default
  const roleDec = router.resolve({ role: 'architect' });
  assert.equal(roleDec.selectedModel, 'claude-opus-4.5');
  assert.equal(roleDec.matchedRule, 'role_default:architect');

  // 3. Context rule beats role default
  const contextDec = router.resolve({
    role: 'developer',
    estimatedInputTokens: 75_000,
  });
  assert.equal(contextDec.selectedModel, 'claude-opus-4.5');
  assert.equal(contextDec.matchedRule, 'context_rule:large-context-window');

  // 2. Escalation beats context rule and role default (for roles with escalation enabled)
  const escalationDec = router.resolve({
    role: 'reviewer',
    complexity: 'low',
    fileCount: 1,
    attemptNumber: 2,
    escalationReason: 'test_failed',
  });
  assert.equal(escalationDec.selectedModel, 'claude-opus-4.5');
  assert.equal(escalationDec.matchedRule, 'escalation:role:reviewer');
  assert.equal(escalationDec.attemptNumber, 2);
  assert.equal(escalationDec.escalationReason, 'test_failed');

  // Developer and Tester do not escalate on retry
  const devRetryDec = router.resolve({
    role: 'developer',
    complexity: 'medium',
    attemptNumber: 2,
    previousAttemptFailed: true,
  });
  assert.equal(devRetryDec.selectedModel, 'claude-sonnet-4.5');
  assert.equal(devRetryDec.matchedRule, 'role_default:developer');

  const testerRetryDec = router.resolve({
    role: 'tester',
    complexity: 'medium',
    attemptNumber: 2,
    previousAttemptFailed: true,
  });
  assert.equal(testerRetryDec.selectedModel, 'claude-sonnet-4.5');
  assert.equal(testerRetryDec.matchedRule, 'role_default:tester');

  // 1. Explicit override beats everything
  const overrideDec = router.resolve({
    role: 'architect',
    attemptNumber: 3,
    estimatedInputTokens: 90_000,
    explicitOverride: 'gpt-4.1',
  });
  assert.equal(overrideDec.selectedModel, 'gpt-4.1');
  assert.equal(overrideDec.matchedRule, 'explicit_override');
});

test('ModelRouter supports multi-dimensional context rules and named profiles', () => {
  const router = new ModelRouter(DEFAULT_MODEL_ROUTING_CONFIG, { profile: 'balanced' });

  // Low complexity + small file count -> fast tier
  const lowDec = router.resolve({ role: 'developer', complexity: 'low', fileCount: 2 });
  assert.equal(lowDec.selectedModel, 'claude-haiku-4.5');
  assert.equal(lowDec.matchedRule, 'context_rule:low-complexity-boilerplate');

  // High complexity + multi-file -> reasoning tier
  const highDec = router.resolve({ role: 'developer', complexity: 'high', fileCount: 6 });
  assert.equal(highDec.selectedModel, 'claude-opus-4.5');
  assert.equal(highDec.matchedRule, 'context_rule:high-complexity-multi-file');

  // Switch profile to fast-cheap
  router.setProfile('fast-cheap');
  assert.equal(router.getProfileName(), 'fast-cheap');
  const cheapDev = router.resolve({ role: 'developer' });
  assert.equal(cheapDev.selectedModel, 'claude-haiku-4.5');
  assert.equal(cheapDev.profile, 'fast-cheap');

  // Switch profile to max-quality
  router.setProfile('max-quality');
  const maxDev = router.resolve({ role: 'developer' });
  assert.equal(maxDev.selectedModel, 'claude-opus-4.5');
  assert.equal(maxDev.profile, 'max-quality');

  assert.throws(() => router.setProfile('invalid-profile'), ModelRoutingConfigError);
});

test('ModelRouter traverses fallback chains on transient errors and trips circuit breaker', async () => {
  let now = 1_000;
  const cfg: ModelRoutingConfig = {
    version: 1,
    defaultProfile: 'balanced',
    circuitBreaker: {
      enabled: true,
      failureThreshold: 2,
      cooldownMs: 30_000,
    },
    profiles: {
      balanced: {
        globalDefault: 'primary-model',
        tierModels: { fast: 'fast-model', standard: 'primary-model', reasoning: 'reasoning-model' },
        roleDefaults: { developer: 'primary-model' },
        escalationChain: ['fast-model', 'primary-model', 'reasoning-model'],
        roleEscalationChains: {},
        contextRules: [],
        fallbackChains: {
          'primary-model': ['fallback-1', 'fallback-2'],
        },
      },
    },
  };

  const decisions: RoutingDecision[] = [];
  const router = new ModelRouter(cfg, {
    nowFn: () => now,
    onDecision: (d) => decisions.push(d),
  });

  // First call: primary-model throws 429, fallback-1 succeeds
  const attempts: string[] = [];
  const res1 = await router.executeWithFallback({ role: 'developer' }, async (dec) => {
    attempts.push(dec.selectedModel);
    if (dec.selectedModel === 'primary-model') {
      const err = new Error('429 Too Many Requests') as Error & { status?: number };
      err.status = 429;
      throw err;
    }
    return 'ok-from-fallback';
  });
  assert.equal(res1.result, 'ok-from-fallback');
  assert.deepEqual(attempts, ['primary-model', 'fallback-1']);
  assert.equal(res1.decision.fallbackUsed, true);
  assert.equal(res1.decision.fallbackFrom, 'primary-model');

  // Second failure on primary-model trips circuit breaker (threshold = 2)
  await router.executeWithFallback({ role: 'developer' }, async (dec) => {
    if (dec.selectedModel === 'primary-model') {
      throw new Error('503 Service Unavailable');
    }
    return 'ok-2';
  });
  assert.equal(router.isCircuitOpen('primary-model'), true);
  assert.equal(router.getCircuitState('primary-model').state, 'open');

  // Subsequent resolve() immediately bypasses primary-model while circuit is open
  const bypassed = router.resolve({ role: 'developer' });
  assert.equal(bypassed.selectedModel, 'fallback-1');
  assert.equal(bypassed.fallbackUsed, true);
  assert.equal(bypassed.fallbackFrom, 'primary-model');

  // After cooldownMs elapses, circuit moves to half-open and allows probing primary-model again
  now += 31_000;
  assert.equal(router.getCircuitState('primary-model').state, 'half-open');
  const probe = router.resolve({ role: 'developer' });
  assert.equal(probe.selectedModel, 'primary-model');
  assert.equal(probe.fallbackUsed, false);
});

test('ModelRouter does not fall back on non-retryable errors', async () => {
  const router = new ModelRouter(DEFAULT_MODEL_ROUTING_CONFIG, { profile: 'balanced' });
  const tried: string[] = [];
  await assert.rejects(
    () =>
      router.executeWithFallback({ role: 'developer' }, async (dec) => {
        tried.push(dec.selectedModel);
        throw new Error('Invalid JSON schema argument');
      }),
    /Invalid JSON schema argument/
  );
  assert.deepEqual(tried, ['claude-sonnet-4.5']);
});

test('runHarnessPipeline wires injected ModelRouter and persists RoutingDecisions in SpecSession', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-router-pipeline-'));
  const specsRoot = path.join(tmpDir, 'specs');
  const prevSpecsRoot = process.env.BILLES_SPECS_ROOT;
  process.env.BILLES_SPECS_ROOT = specsRoot;

  try {
    const router = new ModelRouter(DEFAULT_MODEL_ROUTING_CONFIG, { profile: 'fast-cheap' });
    const observedMetas: CompletionMeta[] = [];

    const mockAdapter: IdeHostAdapter = {
      workspaceRoot: tmpDir,
      streamText: () => {},
      reportProgress: () => {},
      requestApproval: async () => false, // stop cleanly after Business Developer gate
      promptInput: async () => '',
      generateCompletion: async (
        _messages: ChatMessage[],
        _tools: ToolDefinition[],
        _tier: 'fast' | 'standard' | 'reasoning',
        meta?: CompletionMeta
      ) => {
        if (meta) observedMetas.push(meta);
        return JSON.stringify({
          featureTitle: 'Routed Feature',
          businessSummary: 'Test routing integration end to end.',
          userStory: 'As a developer, I want deterministic model routing.',
          acceptanceCriteria: ['Route Business Developer via ModelRouter'],
          functionalRequirements: ['Persist routing decisions in SpecSession'],
          affectedDomains: ['apex'],
          openQuestions: [],
          architectPrompt: 'Design an Apex helper class for Account processing.',
        });
      },
    };

    await runHarnessPipeline('Create an Account helper', mockAdapter, { modelRouter: router });

    assert.equal(observedMetas.length, 1);
    assert.ok(observedMetas[0].routingDecision);
    assert.equal(observedMetas[0].routingDecision.profile, 'fast-cheap');
    assert.equal(observedMetas[0].routingDecision.selectedModel, 'claude-haiku-4.5');
    assert.equal(observedMetas[0].routingDecision.matchedRule, 'role_default:business-developer');

    const specsDir = getSpecsDir(tmpDir);
    const specFiles = (await fs.readdir(specsDir)).filter((f) => f.endsWith('.json'));
    assert.equal(specFiles.length, 1);
    const specId = specFiles[0].replace(/\.json$/, '');
    const saved = await loadSpecSession(tmpDir, specId);
    assert.equal(saved.routingProfile, 'fast-cheap');
    assert.equal(saved.routingDecisions?.length, 1);
    assert.equal(saved.routingDecisions?.[0].selectedModel, 'claude-haiku-4.5');
  } finally {
    if (prevSpecsRoot === undefined) {
      delete process.env.BILLES_SPECS_ROOT;
    } else {
      process.env.BILLES_SPECS_ROOT = prevSpecsRoot;
    }
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
});

test('compactMessagesForTokenBudget compacts middle turns dynamically and preserves last 6 messages', () => {
  assert.equal(computeDynamicTokenThreshold('fusion'), 140_000);
  assert.equal(computeDynamicTokenThreshold('gpt-4o'), 89_600);
  assert.equal(computeDynamicTokenThreshold('gpt-4.1'), 200_000);

  const big = 'x'.repeat(4000); // ~1000 tokens each
  const msgs: ChatMessage[] = [
    { role: 'system', content: 'System prompt' },
    { role: 'user', content: 'Initial request' },
    { role: 'assistant', content: big },
    { role: 'user', content: big },
    { role: 'assistant', content: 'Turn 2 reply' },
    { role: 'user', content: 'Turn 2 follow-up' },
    { role: 'assistant', content: 'Turn 3 reply' },
    { role: 'user', content: 'Turn 3 follow-up' },
    { role: 'assistant', content: 'Latest reply' },
    { role: 'user', content: 'Latest follow-up' },
  ];

  const compacted = compactMessagesForTokenBudget(msgs, 500);
  assert.equal(compacted.length, 9); // 2 head + 1 marker + 6 tail
  assert.equal(compacted[0].content, 'System prompt');
  assert.equal(compacted[1].content, 'Initial request');
  assert.match(compacted[2].content, /2 earlier intermediate message/);
  assert.equal(compacted[7].content, 'Latest reply');
  assert.equal(compacted[8].content, 'Latest follow-up');
});

test('summarizeAndCompactMessages uses fast summarizer and falls back gracefully on error', async () => {
  const big = 'x'.repeat(4000);
  const msgs: ChatMessage[] = [
    { role: 'system', content: 'System prompt' },
    { role: 'user', content: 'Initial request' },
    { role: 'assistant', content: big },
    { role: 'user', content: big },
    { role: 'assistant', content: 'T2' },
    { role: 'user', content: 'U2' },
    { role: 'assistant', content: 'T3' },
    { role: 'user', content: 'U3' },
    { role: 'assistant', content: 'Latest reply' },
    { role: 'user', content: 'Latest follow-up' },
  ];

  const summarized = await summarizeAndCompactMessages(msgs, 500, async () => '- Decided to use Apex helper.');
  assert.equal(summarized.length, 9);
  assert.match(summarized[2].content, /Compacted summary of 2 earlier message/);
  assert.match(summarized[2].content, /Decided to use Apex helper/);

  const fallback = await summarizeAndCompactMessages(msgs, 500, async () => {
    throw new Error('summarizer unavailable');
  });
  assert.equal(fallback.length, 9);
  assert.match(fallback[2].content, /2 earlier intermediate message\(s\) compacted/);
});

test('compactToolResultText helper remains backward-compatible while direct API loops keep tool turns 100% append-only for KV-cache stability', async () => {
  const short = 'small output';
  assert.equal(compactToolResultText(short), short);
  const long = 'A'.repeat(1200);
  const compacted = compactToolResultText(long);
  assert.ok(compacted.length < long.length);
  assert.match(compacted, /older tool output compacted: 1200 chars total/);

  // Simulate 4-turn OpenAI Responses API tool loop and verify earlier tool outputs are NOT mutated in-place
  let callIndex = 0;
  let seenTurn4Input: Array<Record<string, unknown>> = [];
  const driver = createDirectApiProvider({
    provider: 'openai',
    apiKey: 'test-key',
    fetchImpl: (async (_url, init) => {
      callIndex += 1;
      const body = JSON.parse(String(init?.body ?? '{}')) as { input: Array<Record<string, unknown>> };
      if (callIndex === 4) {
        seenTurn4Input = body.input;
        return new Response(JSON.stringify({ output_text: 'done', output: [] }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          output: [
            {
              type: 'function_call',
              call_id: `call-${callIndex}`,
              name: 'big_tool',
              arguments: '{}',
            },
          ],
        }),
        { status: 200 }
      );
    }) as typeof fetch,
  });

  const result = await driver(
    [{ role: 'user', content: 'Run tool 3 times' }],
    [
      {
        name: 'big_tool',
        description: 'returns medium output below scratchpad offload limit',
        inputSchema: { type: 'object', properties: {} },
        execute: async () => 'Z'.repeat(1500),
      },
    ],
    'standard'
  );
  assert.equal(result, 'done');
  const toolMsgs = seenTurn4Input.filter((m) => m.type === 'function_call_output');
  assert.equal(toolMsgs.length, 3);
  assert.equal(String(toolMsgs[0].output).length, 1500);
  assert.equal(String(toolMsgs[1].output).length, 1500);
  assert.equal(String(toolMsgs[2].output).length, 1500);
});

test('initPipelineContext respects harness.config.json models.roles over model-routing.config.json and escalation', async () => {
  const { initPipelineContext } = await import('../src/core/stages/pipelineHelpers');
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-role-override-'));
  const specsRoot = path.join(tmpDir, 'specs');
  const prevSpecsRoot = process.env.BILLES_SPECS_ROOT;
  process.env.BILLES_SPECS_ROOT = specsRoot;

  try {
    await fs.writeFile(
      path.join(tmpDir, 'model-routing.config.json'),
      JSON.stringify({
        version: 1,
        defaultProfile: 'balanced',
        profiles: {
          balanced: {
            globalDefault: 'claude-opus-4.5',
            tierModels: { fast: 'claude-haiku-4.5', standard: 'claude-opus-4.5', reasoning: 'claude-opus-4.5' },
            roleDefaults: { 'business-developer': 'claude-opus-4.5' },
            escalationChain: ['claude-opus-4.5'],
            maxRetriesBeforeEscalation: 1,
            roleEscalationChains: {},
            contextRules: [
              {
                id: 'force-opus',
                when: { roles: ['business-developer'] },
                targetModel: 'claude-opus-4.5',
              },
            ],
            fallbackChains: {},
          },
        },
      }),
      'utf-8'
    );

    await fs.writeFile(
      path.join(tmpDir, 'harness.config.json'),
      JSON.stringify({
        models: {
          roles: {
            'business-developer': 'claude-haiku-4.5',
          },
        },
      }),
      'utf-8'
    );

    const observedModels: Array<string | undefined> = [];
    const mockAdapter: IdeHostAdapter = {
      workspaceRoot: tmpDir,
      streamText: () => {},
      reportProgress: () => {},
      requestApproval: async () => true,
      promptInput: async () => '',
      generateCompletion: async (_msgs, _tools, _tier, meta) => {
        observedModels.push(meta?.routingDecision?.selectedModel);
        return 'ok';
      },
    };

    const { ctx } = await initPipelineContext('Build a feature', mockAdapter, {
      flowMode: 'sdd',
      initialStage: 'business-developer',
    });

    // Even on retry attempt 2 (where escalation would normally fire) and with a matching contextRule,
    // the explicit per-role model from harness.config.json must not be overruled.
    await ctx.adapter.generateCompletion(
      [{ role: 'user', content: 'hello' }],
      [],
      'standard',
      { role: 'business-developer', attemptNumber: 2, previousAttemptFailed: true }
    );

    assert.deepEqual(observedModels, ['claude-haiku-4.5']);
    assert.equal(ctx.modelRouter.getProfile().roleDefaults['business-developer'], 'claude-haiku-4.5');
  } finally {
    if (prevSpecsRoot === undefined) {
      delete process.env.BILLES_SPECS_ROOT;
    } else {
      process.env.BILLES_SPECS_ROOT = prevSpecsRoot;
    }
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
});
