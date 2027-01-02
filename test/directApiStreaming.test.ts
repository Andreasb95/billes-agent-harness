import assert from 'node:assert/strict';
import test from 'node:test';
import { runAnthropicLoop } from '../src/providers/anthropicProvider';
import { UsageReportedEvent } from '../src/providers/copilotCliProvider';
import { runGeminiLoop } from '../src/providers/geminiProvider';
import {
  fetchSseOrJsonWithRetry,
  iterateSseEvents,
} from '../src/providers/httpRetry';
import { runOpenAiLoop } from '../src/providers/openaiProvider';

function createSseStream(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
}

function createSseResponse(chunks: string[], status = 200): Response {
  return new Response(createSseStream(chunks), {
    status,
    headers: { 'content-type': 'text/event-stream; charset=utf-8' },
  });
}

test('iterateSseEvents parses CRLF/LF chunk boundaries, comments, multi-line data, and trailing events', async () => {
  const stream = createSseStream([
    ': keep-alive comment\r\n',
    'event: delta\r',
    '\ndata: line-1\ndata: line-2\n\n',
    'data: {"ok":true}',
  ]);

  const events: Array<{ event?: string; data: string }> = [];
  for await (const evt of iterateSseEvents(stream)) {
    events.push(evt);
  }

  assert.deepEqual(events, [
    { event: 'delta', data: 'line-1\nline-2' },
    { data: '{"ok":true}' },
  ]);
});

test('fetchSseOrJsonWithRetry retries transient 429/503 before streaming begins and falls back to JSON', async () => {
  let attempts = 0;
  const res = await fetchSseOrJsonWithRetry<{ text: string }>({
    providerLabel: 'Test',
    url: 'https://example.test/stream',
    init: { method: 'POST', body: '{}' },
    timeoutMs: 5_000,
    maxRetries: 2,
    baseDelayMs: 1,
    fetchFn: (async () => {
      attempts += 1;
      if (attempts === 1) {
        return new Response('rate limited', { status: 429 });
      }
      return createSseResponse(['data: {"part":"hello"}\n\n', 'data: {"part":" world"}\n\n']);
    }) as typeof fetch,
    consumeSse: async (events) => {
      let text = '';
      for await (const evt of events) {
        text += (JSON.parse(evt.data) as { part: string }).part;
      }
      return { text };
    },
  });

  assert.equal(attempts, 2);
  assert.equal(res.streamed, true);
  assert.deepEqual(res.data, { text: 'hello world' });

  // Non-SSE application/json response falls back cleanly without invoking consumeSse
  let sseConsumed = false;
  const jsonFallback = await fetchSseOrJsonWithRetry<{ ok: boolean }>({
    providerLabel: 'Test',
    url: 'https://example.test/json',
    init: { method: 'POST', body: '{}' },
    timeoutMs: 5_000,
    fetchFn: (async () =>
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as typeof fetch,
    consumeSse: async () => {
      sseConsumed = true;
      return { ok: false };
    },
  });

  assert.equal(sseConsumed, false);
  assert.equal(jsonFallback.streamed, false);
  assert.deepEqual(jsonFallback.data, { ok: true });
});

test('Anthropic SSE streams thinking, text, and tool_use input_json_delta with usage and signature preservation', async () => {
  const textDeltas: string[] = [];
  const reasoningDeltas: string[] = [];
  const usageEvents: UsageReportedEvent[] = [];
  const capturedBodies: Array<Record<string, unknown>> = [];
  let executedArgs: unknown;

  let turn = 0;
  const result = await runAnthropicLoop({
    apiKey: 'ant-key',
    baseUrl: 'https://api.anthropic.com',
    model: 'claude-sonnet-4-5',
    role: 'developer',
    meta: {
      onTextDelta: (d) => textDeltas.push(d),
      onReasoningDelta: (d) => reasoningDeltas.push(d),
    },
    messages: [{ role: 'user', content: 'Inspect Account.cls' }],
    tools: [
      {
        name: 'read_file',
        description: 'Read a file',
        inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
        execute: async (args) => {
          executedArgs = args;
          return 'public class Account {}';
        },
      },
    ],
    maxTurns: 4,
    timeoutMs: 5_000,
    fetchFn: (async (_url: unknown, init?: RequestInit) => {
      capturedBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      turn += 1;
      if (turn === 1) {
        return createSseResponse([
          'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":120,"cache_read_input_tokens":30,"cache_creation_input_tokens":10,"output_tokens":1}}}\n\n',
          'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}\n\n',
          'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"Checking "}}\n\n',
          'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"Account.cls"}}\n\n',
          'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"sig-part-1"}}\n\n',
          'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"-part-2"}}\n\n',
          'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
          'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_1","name":"read_file","input":{}}}\n\n',
          'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\""}}\n\n',
          'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"Account.cls\\"}"}}\n\n',
          'event: content_block_stop\ndata: {"type":"content_block_stop","index":1}\n\n',
          'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":45}}\n\n',
          'event: message_stop\ndata: {"type":"message_stop"}\n\n',
        ]);
      }

      return createSseResponse([
        'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":200,"output_tokens":1}}}\n\n',
        'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"File "}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"verified."}}\n\n',
        'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
        'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":12}}\n\n',
        'event: message_stop\ndata: {"type":"message_stop"}\n\n',
      ]);
    }) as typeof fetch,
    options: {
      provider: 'anthropic',
      onUsage: (u) => usageEvents.push(u),
    },
  });

  assert.equal(result, 'File verified.');
  assert.equal(capturedBodies[0].stream, true);
  assert.deepEqual(executedArgs, { path: 'Account.cls' });
  assert.deepEqual(reasoningDeltas, ['Checking ', 'Account.cls']);
  assert.deepEqual(textDeltas, ['File ', 'verified.']);

  // Verify thinking block + reassembled signature preserved on Turn 2 assistant message
  const turn2Messages = capturedBodies[1].messages as Array<{ role: string; content: Array<Record<string, unknown>> }>;
  const assistantTurn = turn2Messages.find((m) => m.role === 'assistant');
  assert.ok(assistantTurn);
  assert.equal(assistantTurn.content[0].type, 'thinking');
  assert.equal(assistantTurn.content[0].thinking, 'Checking Account.cls');
  assert.equal(assistantTurn.content[0].signature, 'sig-part-1-part-2');

  // Verify usage telemetry merged message_start + message_delta
  assert.equal(usageEvents.length, 2);
  assert.equal(usageEvents[0].inputTokens, 160);
  assert.equal(usageEvents[0].cacheReadTokens, 30);
  assert.equal(usageEvents[0].cacheWriteTokens, 10);
  assert.equal(usageEvents[0].outputTokens, 45);
  assert.equal(usageEvents[1].outputTokens, 12);
});

test('OpenAI Chat Completions SSE streams text, reasoning, chunked tool_calls by index, and usage', async () => {
  const textDeltas: string[] = [];
  const reasoningDeltas: string[] = [];
  const usageEvents: UsageReportedEvent[] = [];
  const capturedBodies: Array<Record<string, unknown>> = [];
  let executedArgs: unknown;

  let turn = 0;
  const result = await runOpenAiLoop({
    apiKey: 'oai-key',
    baseUrl: 'https://proxy.example.com/v1',
    model: 'gpt-5',
    role: 'developer',
    meta: {
      onTextDelta: (d) => textDeltas.push(d),
      onReasoningDelta: (d) => reasoningDeltas.push(d),
    },
    messages: [{ role: 'user', content: 'Check status' }],
    tools: [
      {
        name: 'get_status',
        description: 'Get org status',
        inputSchema: { type: 'object', properties: { org: { type: 'string' } }, required: ['org'] },
        execute: async (args) => {
          executedArgs = args;
          return JSON.stringify({ healthy: true });
        },
      },
    ],
    maxTurns: 4,
    timeoutMs: 5_000,
    fetchFn: (async (_url: unknown, init?: RequestInit) => {
      capturedBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      turn += 1;
      if (turn === 1) {
        return createSseResponse([
          'data: {"choices":[{"delta":{"reasoning_content":"Need org status."}}]}\n\n',
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_abc","type":"function","function":{"name":"get_sta","arguments":"{\\"org\\":"}}]}}]}\n\n',
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"tus","arguments":"\\"dev\\"}"}}]}}]}\n\n',
          'data: {"choices":[],"usage":{"prompt_tokens":90,"completion_tokens":20,"prompt_tokens_details":{"cached_tokens":15}}}\n\n',
          'data: [DONE]\n\n',
        ]);
      }

      return createSseResponse([
        'data: {"choices":[{"delta":{"content":"Org is "}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"healthy."}}]}\n\n',
        'data: {"choices":[],"usage":{"prompt_tokens":110,"completion_tokens":8}}\n\n',
        'data: [DONE]\n\n',
      ]);
    }) as typeof fetch,
    options: {
      provider: 'openai',
      useResponsesApi: false,
      onUsage: (u) => usageEvents.push(u),
    },
  });

  assert.equal(result, 'Org is healthy.');
  assert.equal(capturedBodies[0].stream, true);
  assert.deepEqual(capturedBodies[0].stream_options, { include_usage: true });
  assert.deepEqual(executedArgs, { org: 'dev' });
  assert.deepEqual(reasoningDeltas, ['Need org status.']);
  assert.deepEqual(textDeltas, ['Org is ', 'healthy.']);
  assert.equal(usageEvents.length, 2);
  assert.equal(usageEvents[0].inputTokens, 90);
  assert.equal(usageEvents[0].cacheReadTokens, 15);
  assert.equal(usageEvents[0].outputTokens, 20);
  assert.equal(usageEvents[1].outputTokens, 8);
});

test('OpenAI Responses API SSE streams reasoning summary, output text, and captures response.completed', async () => {
  const textDeltas: string[] = [];
  const reasoningDeltas: string[] = [];
  const usageEvents: UsageReportedEvent[] = [];
  let capturedUrl = '';
  let capturedBody: Record<string, unknown> = {};

  const result = await runOpenAiLoop({
    apiKey: 'oai-key',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-5',
    role: 'architect',
    meta: {
      onTextDelta: (d) => textDeltas.push(d),
      onReasoningDelta: (d) => reasoningDeltas.push(d),
    },
    messages: [{ role: 'user', content: 'Summarize architecture' }],
    tools: [],
    maxTurns: 2,
    timeoutMs: 5_000,
    fetchFn: (async (url: unknown, init?: RequestInit) => {
      capturedUrl = String(url);
      capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return createSseResponse([
        'event: response.reasoning_summary_text.delta\ndata: {"type":"response.reasoning_summary_text.delta","delta":"Analyzing layers..."}\n\n',
        'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"Clean "}\n\n',
        'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"architecture."}\n\n',
        'event: response.completed\ndata: {"type":"response.completed","response":{"output_text":"Clean architecture.","output":[{"type":"reasoning","summary":[{"text":"Analyzing layers..."}]},{"type":"message","content":[{"type":"output_text","text":"Clean architecture."}]}],"usage":{"input_tokens":150,"output_tokens":25,"input_tokens_details":{"cached_tokens":40}}}}\n\n',
      ]);
    }) as typeof fetch,
    options: {
      provider: 'openai',
      useResponsesApi: true,
      onUsage: (u) => usageEvents.push(u),
    },
  });

  assert.equal(capturedUrl, 'https://api.openai.com/v1/responses');
  assert.equal(capturedBody.stream, true);
  assert.equal(result, 'Clean architecture.');
  assert.deepEqual(reasoningDeltas, ['Analyzing layers...']);
  assert.deepEqual(textDeltas, ['Clean ', 'architecture.']);
  assert.equal(usageEvents.length, 1);
  assert.equal(usageEvents[0].inputTokens, 150);
  assert.equal(usageEvents[0].cacheReadTokens, 40);
  assert.equal(usageEvents[0].outputTokens, 25);
});

test('Gemini SSE calls :streamGenerateContent?alt=sse, streams thought & text, and preserves thoughtSignature and functionCall', async () => {
  const textDeltas: string[] = [];
  const reasoningDeltas: string[] = [];
  const usageEvents: UsageReportedEvent[] = [];
  const capturedUrls: string[] = [];
  const capturedBodies: Array<Record<string, unknown>> = [];
  let executedArgs: unknown;

  let turn = 0;
  const result = await runGeminiLoop({
    apiKey: 'gem-key',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    model: 'gemini-2.5-pro',
    role: 'developer',
    meta: {
      onTextDelta: (d) => textDeltas.push(d),
      onReasoningDelta: (d) => reasoningDeltas.push(d),
    },
    messages: [{ role: 'user', content: 'Query accounts' }],
    tools: [
      {
        name: 'run_soql',
        description: 'Run SOQL query',
        inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
        execute: async (args) => {
          executedArgs = args;
          return JSON.stringify({ totalSize: 3 });
        },
      },
    ],
    maxTurns: 4,
    timeoutMs: 5_000,
    fetchFn: (async (url: unknown, init?: RequestInit) => {
      capturedUrls.push(String(url));
      capturedBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      turn += 1;
      if (turn === 1) {
        return createSseResponse([
          'data: {"candidates":[{"content":{"parts":[{"thought":true,"text":"Planning "}]}}]}\n\n',
          'data: {"candidates":[{"content":{"parts":[{"thought":true,"text":"SOQL query","thoughtSignature":"gem-sig-123"}]}}]}\n\n',
          'data: {"candidates":[{"content":{"parts":[{"functionCall":{"name":"run_soql","args":{"query":"SELECT Id FROM Account"}},"thoughtSignature":"fc-sig-456"}]}}],"usageMetadata":{"promptTokenCount":80,"cachedContentTokenCount":20,"candidatesTokenCount":18}}\n\n',
        ]);
      }

      return createSseResponse([
        'data: {"candidates":[{"content":{"parts":[{"text":"Found "}]}}]}\n\n',
        'data: {"candidates":[{"content":{"parts":[{"text":"3 accounts."}]}}],"usageMetadata":{"promptTokenCount":130,"candidatesTokenCount":9}}\n\n',
      ]);
    }) as typeof fetch,
    options: {
      provider: 'gemini',
      onUsage: (u) => usageEvents.push(u),
    },
  });

  assert.equal(result, 'Found 3 accounts.');
  assert.match(capturedUrls[0], /:streamGenerateContent\?alt=sse&key=gem-key$/);
  assert.deepEqual(executedArgs, { query: 'SELECT Id FROM Account' });
  assert.deepEqual(reasoningDeltas, ['Planning ', 'SOQL query']);
  assert.deepEqual(textDeltas, ['Found ', '3 accounts.']);

  // Verify thought + thoughtSignature + functionCall preserved verbatim in Turn 2 contents
  const turn2Contents = capturedBodies[1].contents as Array<{ role: string; parts: Array<Record<string, unknown>> }>;
  const modelTurn = turn2Contents.find((c) => c.role === 'model');
  assert.ok(modelTurn);
  assert.equal(modelTurn.parts[0].thought, true);
  assert.equal(modelTurn.parts[0].text, 'Planning SOQL query');
  assert.equal(modelTurn.parts[0].thoughtSignature, 'gem-sig-123');
  assert.deepEqual(modelTurn.parts[1].functionCall, {
    name: 'run_soql',
    args: { query: 'SELECT Id FROM Account' },
  });
  assert.equal(modelTurn.parts[1].thoughtSignature, 'fc-sig-456');

  assert.equal(usageEvents.length, 2);
  assert.equal(usageEvents[0].inputTokens, 80);
  assert.equal(usageEvents[0].cacheReadTokens, 20);
  assert.equal(usageEvents[0].outputTokens, 18);
  assert.equal(usageEvents[1].outputTokens, 9);
});

test('Direct API providers gracefully fall back to application/json when streaming callbacks are provided', async () => {
  const antReasoning: string[] = [];
  const antOut = await runAnthropicLoop({
    apiKey: 'ant-key',
    baseUrl: 'https://api.anthropic.com',
    model: 'claude-sonnet-4-5',
    role: 'developer',
    meta: {
      onTextDelta: () => {},
      onReasoningDelta: (d) => antReasoning.push(d),
    },
    messages: [{ role: 'user', content: 'Hi' }],
    tools: [],
    maxTurns: 2,
    timeoutMs: 5_000,
    fetchFn: (async () =>
      new Response(
        JSON.stringify({
          content: [
            { type: 'thinking', thinking: 'Quick thought', signature: 's1' },
            { type: 'text', text: 'Anthropic JSON fallback' },
          ],
          usage: { input_tokens: 10, output_tokens: 5 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )) as typeof fetch,
    options: { provider: 'anthropic' },
  });
  assert.equal(antOut, 'Anthropic JSON fallback');
  assert.deepEqual(antReasoning, ['Quick thought\n']);

  const oaiOut = await runOpenAiLoop({
    apiKey: 'oai-key',
    baseUrl: 'https://proxy.example.com/v1',
    model: 'gpt-5',
    role: 'developer',
    meta: { onTextDelta: () => {} },
    messages: [{ role: 'user', content: 'Hi' }],
    tools: [],
    maxTurns: 2,
    timeoutMs: 5_000,
    fetchFn: (async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { role: 'assistant', content: 'OpenAI JSON fallback' } }],
          usage: { prompt_tokens: 10, completion_tokens: 5 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )) as typeof fetch,
    options: { provider: 'openai', useResponsesApi: false },
  });
  assert.equal(oaiOut, 'OpenAI JSON fallback');

  const gemOut = await runGeminiLoop({
    apiKey: 'gem-key',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    model: 'gemini-2.5-pro',
    role: 'developer',
    meta: { onTextDelta: () => {} },
    messages: [{ role: 'user', content: 'Hi' }],
    tools: [],
    maxTurns: 2,
    timeoutMs: 5_000,
    fetchFn: (async () =>
      new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: 'Gemini JSON fallback' }] } }],
          usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )) as typeof fetch,
    options: { provider: 'gemini' },
  });
  assert.equal(gemOut, 'Gemini JSON fallback');
});
