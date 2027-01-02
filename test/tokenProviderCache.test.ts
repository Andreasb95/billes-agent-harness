import assert from 'node:assert/strict';
import test from 'node:test';
import { runAnthropicLoop } from '../src/providers/anthropicProvider';
import {
  COPILOT_TOOL_SEARCH_DEFER_THRESHOLD,
  createCopilotCliProvider,
} from '../src/providers/copilotCliProvider';
import { runGeminiLoop } from '../src/providers/geminiProvider';
import {
  DEFAULT_HISTORY_COMPACTION_RATIO,
  LoopParams,
  MAX_DISCRETE_COMPACTION_TOKENS,
  buildCompactionToolLedger,
  extractToolKeyArg,
  resolveDiscreteCompactionThreshold,
} from '../src/providers/httpRetry';
import { resolvePromptCacheKey, runOpenAiLoop } from '../src/providers/openaiProvider';
import { ToolDefinition } from '../src/core/hostAdapter';

function makeTool(name: string, result = 'ok'): ToolDefinition {
  return {
    name,
    description: `Tool ${name}`,
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string' }, command: { type: 'string' } },
    },
    execute: async () => result,
  };
}

test('TOK-3: resolveDiscreteCompactionThreshold caps 1M-window models at MAX_DISCRETE_COMPACTION_TOKENS while preserving smaller ratios and overrides', () => {
  assert.equal(MAX_DISCRETE_COMPACTION_TOKENS, 80_000);

  // 1M-window models capped at 80,000 when MAX_DISCRETE_COMPACTION_TOKENS is applied
  assert.equal(
    resolveDiscreteCompactionThreshold('openai', 'gpt-4.1', DEFAULT_HISTORY_COMPACTION_RATIO, MAX_DISCRETE_COMPACTION_TOKENS),
    80_000
  );
  assert.equal(
    resolveDiscreteCompactionThreshold('gemini', 'gemini-3-pro', DEFAULT_HISTORY_COMPACTION_RATIO, MAX_DISCRETE_COMPACTION_TOKENS),
    80_000
  );
  assert.equal(
    resolveDiscreteCompactionThreshold('gemini', 'gemini-2.5-pro', DEFAULT_HISTORY_COMPACTION_RATIO, MAX_DISCRETE_COMPACTION_TOKENS),
    80_000
  );
  assert.equal(
    resolveDiscreteCompactionThreshold('anthropic', 'claude-sonnet-4.6', DEFAULT_HISTORY_COMPACTION_RATIO, MAX_DISCRETE_COMPACTION_TOKENS),
    80_000
  );

  // Smaller model / lower ratio stays below the 80,000 ceiling
  assert.equal(
    resolveDiscreteCompactionThreshold('openai', 'gpt-4o', 0.35, MAX_DISCRETE_COMPACTION_TOKENS),
    Math.floor(128_000 * 0.35)
  );

  // Explicit caller override above 80,000 is honored
  assert.equal(
    resolveDiscreteCompactionThreshold('openai', 'gpt-4.1', DEFAULT_HISTORY_COMPACTION_RATIO, 150_000),
    150_000
  );
});

test('TOK-3: buildCompactionToolLedger deduplicates repeated identical actions, formats concisely, and truncates to maxEntries', () => {
  assert.equal(buildCompactionToolLedger([]), '');

  const ledger = buildCompactionToolLedger([
    { toolName: 'read_project_file', keyArg: 'AccountService.cls', ok: true },
    { toolName: 'read_project_file', keyArg: 'AccountService.cls', ok: true },
    { toolName: 'edit_project_file', keyArg: 'AccountService.cls', ok: true },
    { toolName: 'sf_cli', keyArg: 'validate', ok: false },
    { toolName: 'read_project_file', keyArg: 'AccountService.cls', ok: true },
    { toolName: 'sf_cli', keyArg: 'validate', ok: true },
  ]);

  // Repeated identical read_project_file(AccountService.cls) -> ok appears only once
  const readMatches = ledger.match(/read_project_file\(AccountService\.cls\) -> ok/g) ?? [];
  assert.equal(readMatches.length, 1);

  assert.match(ledger, /- edit_project_file\(AccountService\.cls\) -> ok/);
  assert.match(ledger, /- sf_cli\(validate\) -> err/);
  assert.match(ledger, /- sf_cli\(validate\) -> ok/);

  // Truncation keeps the most recent maxEntries and notes omitted count
  const manyEntries = Array.from({ length: 10 }, (_, idx) => ({
    toolName: 'read_project_file',
    keyArg: `Class${idx}.cls`,
    ok: true,
  }));
  const truncated = buildCompactionToolLedger(manyEntries, 3);
  assert.match(truncated, /\(\+7 earlier action\(s\) omitted\)/);
  assert.doesNotMatch(truncated, /Class0\.cls/);
  assert.match(truncated, /Class7\.cls/);
  assert.match(truncated, /Class8\.cls/);
  assert.match(truncated, /Class9\.cls/);

  // extractToolKeyArg extracts basenames for paths and commands for CLI tools
  assert.equal(
    extractToolKeyArg('read_project_file', { path: 'force-app/main/default/classes/AccountService.cls' }),
    'AccountService.cls'
  );
  assert.equal(extractToolKeyArg('sf_cli', { command: 'project deploy validate' }), 'project deploy validate');
});

test('TOK-3: resolvePromptCacheKey shares role-level KV-cache key across different packageIds', () => {
  const makeParams = (overrides: Partial<LoopParams>): LoopParams => ({
    apiKey: 'k',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4.1',
    role: 'developer',
    messages: [],
    tools: [],
    maxTurns: 2,
    timeoutMs: 1000,
    fetchFn: fetch,
    options: { provider: 'openai' },
    ...overrides,
  });

  const pkgA = resolvePromptCacheKey(
    makeParams({ role: 'developer', meta: { packageId: 'pkg-1', sessionKey: 'dev-pkg-1' } })
  );
  const pkgB = resolvePromptCacheKey(
    makeParams({ role: 'developer', meta: { packageId: 'pkg-2', sessionKey: 'dev-pkg-2' } })
  );
  const testerKey = resolvePromptCacheKey(
    makeParams({ role: 'tester', meta: { packageId: 'pkg-1', sessionKey: 'test-pkg-1' } })
  );

  assert.equal(pkgA, 'billes:developer');
  assert.equal(pkgB, 'billes:developer');
  assert.equal(pkgA, pkgB);
  assert.equal(testerKey, 'billes:tester');

  // Explicit promptCacheKey override still takes precedence; enableCaching=false disables key
  assert.equal(
    resolvePromptCacheKey(makeParams({ meta: { promptCacheKey: 'custom:key' } })),
    'custom:key'
  );
  assert.equal(resolvePromptCacheKey(makeParams({ enableCaching: false })), undefined);
});

test('TOK-3: Anthropic sets 1h cache TTL on static prefix when sf_cli/sf_deploy is present and standard ephemeral otherwise', async () => {
  const capturedBodies: Array<Record<string, unknown>> = [];
  const mockFetch = (async (_url: unknown, init?: RequestInit) => {
    capturedBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
    return new Response(
      JSON.stringify({
        content: [{ type: 'text', text: 'done' }],
        usage: { input_tokens: 50, output_tokens: 5 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  }) as typeof fetch;

  // With sf_cli -> ttl: '1h'
  await runAnthropicLoop({
    apiKey: 'ant-key',
    baseUrl: 'https://api.anthropic.com',
    model: 'claude-sonnet-4-5',
    role: 'developer',
    enableCaching: true,
    messages: [
      { role: 'system', content: 'System prompt' },
      { role: 'user', content: 'Deploy and validate' },
    ],
    tools: [makeTool('read_project_file'), makeTool('sf_cli')],
    maxTurns: 2,
    timeoutMs: 5_000,
    fetchFn: mockFetch,
    options: { provider: 'anthropic' },
  });

  const sfBody = capturedBodies[0];
  const sfSystem = sfBody.system as Array<{ cache_control?: Record<string, unknown> }>;
  const sfTools = sfBody.tools as Array<{ name: string; cache_control?: Record<string, unknown> }>;
  assert.deepEqual(sfSystem[0].cache_control, { type: 'ephemeral', ttl: '1h' });
  assert.equal(sfTools[0].cache_control, undefined);
  assert.deepEqual(sfTools[1].cache_control, { type: 'ephemeral', ttl: '1h' });

  // Without sf_cli/sf_deploy -> standard ephemeral without ttl
  await runAnthropicLoop({
    apiKey: 'ant-key',
    baseUrl: 'https://api.anthropic.com',
    model: 'claude-sonnet-4-5',
    role: 'reviewer',
    enableCaching: true,
    messages: [
      { role: 'system', content: 'System prompt' },
      { role: 'user', content: 'Review code' },
    ],
    tools: [makeTool('read_project_file')],
    maxTurns: 2,
    timeoutMs: 5_000,
    fetchFn: mockFetch,
    options: { provider: 'anthropic' },
  });

  const fastBody = capturedBodies[1];
  const fastSystem = fastBody.system as Array<{ cache_control?: Record<string, unknown> }>;
  const fastTools = fastBody.tools as Array<{ name: string; cache_control?: Record<string, unknown> }>;
  assert.deepEqual(fastSystem[0].cache_control, { type: 'ephemeral' });
  assert.deepEqual(fastTools[0].cache_control, { type: 'ephemeral' });
});

test('TOK-3: Discrete compaction embeds deterministic tool ledger across Anthropic, OpenAI (Chat + Responses), and Gemini', async () => {
  const largePayload = 'x'.repeat(3000);
  const tools = [
    makeTool('read_project_file', largePayload),
    makeTool('edit_project_file', largePayload),
  ];

  // 1) Anthropic
  {
    const bodies: Array<Record<string, unknown>> = [];
    let turn = 0;
    const res = await runAnthropicLoop({
      apiKey: 'k',
      baseUrl: 'https://api.anthropic.com',
      model: 'claude-sonnet-4-5',
      role: 'developer',
      messages: [{ role: 'user', content: 'Start' }],
      tools,
      maxTurns: 6,
      timeoutMs: 5_000,
      fetchFn: (async (_u: unknown, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
        turn++;
        if (turn === 1) {
          return new Response(
            JSON.stringify({
              content: [{ type: 'tool_use', id: 't1', name: 'read_project_file', input: { path: 'cls/AccountService.cls' } }],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        if (turn === 2) {
          return new Response(
            JSON.stringify({
              content: [{ type: 'tool_use', id: 't2', name: 'edit_project_file', input: { path: 'cls/AccountService.cls' } }],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        if (turn === 3) {
          return new Response(
            JSON.stringify({
              content: [{ type: 'tool_use', id: 't3', name: 'read_project_file', input: { path: 'cls/Other.cls' } }],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({ content: [{ type: 'text', text: 'ant-ok' }] }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }) as typeof fetch,
      options: { provider: 'anthropic', maxCompactionTokens: 1_200 },
    });
    assert.equal(res, 'ant-ok');
    const lastMessagesJson = JSON.stringify(bodies[bodies.length - 1].messages);
    assert.match(lastMessagesJson, /Compacted tool ledger/);
    assert.match(lastMessagesJson, /read_project_file\(AccountService\.cls\) -> ok/);
    assert.match(lastMessagesJson, /edit_project_file\(AccountService\.cls\) -> ok/);
  }

  // 2) OpenAI Chat Completions
  {
    const bodies: Array<Record<string, unknown>> = [];
    let turn = 0;
    const res = await runOpenAiLoop({
      apiKey: 'k',
      baseUrl: 'https://proxy.example.com/v1',
      model: 'gpt-4.1',
      role: 'developer',
      messages: [
        { role: 'system', content: 'Sys' },
        { role: 'user', content: 'Start' },
      ],
      tools,
      maxTurns: 6,
      timeoutMs: 5_000,
      fetchFn: (async (_u: unknown, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
        turn++;
        if (turn <= 3) {
          const toolName = turn === 2 ? 'edit_project_file' : 'read_project_file';
          const file = turn === 3 ? 'cls/Other.cls' : 'cls/AccountService.cls';
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    role: 'assistant',
                    content: null,
                    tool_calls: [
                      {
                        id: `c${turn}`,
                        type: 'function',
                        function: { name: toolName, arguments: JSON.stringify({ path: file }) },
                      },
                    ],
                  },
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'oai-chat-ok' } }] }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }) as typeof fetch,
      options: { provider: 'openai', useResponsesApi: false, maxCompactionTokens: 1_200 },
    });
    assert.equal(res, 'oai-chat-ok');
    const lastMessagesJson = JSON.stringify(bodies[bodies.length - 1].messages);
    assert.match(lastMessagesJson, /Compacted tool ledger/);
    assert.match(lastMessagesJson, /read_project_file\(AccountService\.cls\) -> ok/);
  }

  // 3) OpenAI Responses API
  {
    const bodies: Array<Record<string, unknown>> = [];
    let turn = 0;
    const res = await runOpenAiLoop({
      apiKey: 'k',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4.1',
      role: 'developer',
      messages: [{ role: 'user', content: 'Start' }],
      tools,
      maxTurns: 6,
      timeoutMs: 5_000,
      fetchFn: (async (_u: unknown, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
        turn++;
        if (turn <= 3) {
          const toolName = turn === 2 ? 'edit_project_file' : 'read_project_file';
          const file = turn === 3 ? 'cls/Other.cls' : 'cls/AccountService.cls';
          return new Response(
            JSON.stringify({
              output: [
                {
                  type: 'function_call',
                  call_id: `r${turn}`,
                  name: toolName,
                  arguments: JSON.stringify({ path: file }),
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({ output_text: 'oai-resp-ok', output: [] }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }) as typeof fetch,
      options: { provider: 'openai', useResponsesApi: true, maxCompactionTokens: 1_200 },
    });
    assert.equal(res, 'oai-resp-ok');
    const lastInputJson = JSON.stringify(bodies[bodies.length - 1].input);
    assert.match(lastInputJson, /Compacted tool ledger/);
    assert.match(lastInputJson, /read_project_file\(AccountService\.cls\) -> ok/);
  }

  // 4) Gemini
  {
    const bodies: Array<Record<string, unknown>> = [];
    let turn = 0;
    const res = await runGeminiLoop({
      apiKey: 'k',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      model: 'gemini-2.5-pro',
      role: 'developer',
      messages: [{ role: 'user', content: 'Start' }],
      tools,
      maxTurns: 6,
      timeoutMs: 5_000,
      fetchFn: (async (_u: unknown, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
        turn++;
        if (turn <= 3) {
          const toolName = turn === 2 ? 'edit_project_file' : 'read_project_file';
          const file = turn === 3 ? 'cls/Other.cls' : 'cls/AccountService.cls';
          return new Response(
            JSON.stringify({
              candidates: [
                {
                  content: {
                    parts: [{ functionCall: { name: toolName, args: { path: file } } }],
                  },
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({ candidates: [{ content: { parts: [{ text: 'gem-ok' }] } }] }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }) as typeof fetch,
      options: { provider: 'gemini', maxCompactionTokens: 1_200 },
    });
    assert.equal(res, 'gem-ok');
    const lastContentsJson = JSON.stringify(bodies[bodies.length - 1].contents);
    assert.match(lastContentsJson, /Compacted tool ledger/);
    assert.match(lastContentsJson, /read_project_file\(AccountService\.cls\) -> ok/);
  }
});

test('TOK-3: Copilot SDK enables toolSearch with deferThreshold 7 on 8+ tool roles', async () => {
  assert.equal(COPILOT_TOOL_SEARCH_DEFER_THRESHOLD, 7);

  const capturedConfigs: Array<Record<string, unknown>> = [];
  const provider = createCopilotCliProvider({
    clientFactory: () => ({
      start: async () => {},
      listModels: async () => [],
      stop: async () => [],
      forceStop: async () => {},
      createSession: async (cfg: unknown) => {
        capturedConfigs.push(cfg as Record<string, unknown>);
        let listener: ((evt: unknown) => void) | undefined;
        return {
          on: (fn: (evt: unknown) => void) => {
            listener = fn;
            return () => {
              listener = undefined;
            };
          },
          send: async () => {
            listener?.({ type: 'assistant.message', data: { content: 'ok' } });
            listener?.({ type: 'session.idle', data: {} });
            return 'msg-1';
          },
          abort: async () => {},
          disconnect: async () => {},
        } as never;
      },
    }),
  });

  // 8 tools (> 7) -> toolSearch enabled with deferThreshold: 7
  const eightTools = Array.from({ length: 8 }, (_, idx) => makeTool(`tool_${idx}`));
  await provider([{ role: 'user', content: 'Hi' }], eightTools, 'standard', { role: 'developer' });
  assert.deepEqual(capturedConfigs[0].toolSearch, { enabled: true, deferThreshold: 7 });

  // 7 tools (<= 7) -> toolSearch omitted
  const sevenTools = Array.from({ length: 7 }, (_, idx) => makeTool(`tool_${idx}`));
  await provider([{ role: 'user', content: 'Hi' }], sevenTools, 'standard', { role: 'reviewer' });
  assert.equal(capturedConfigs[1].toolSearch, undefined);

  await provider.dispose();
});
