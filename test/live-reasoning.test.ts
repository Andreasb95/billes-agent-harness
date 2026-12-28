import test from 'node:test';
import assert from 'node:assert/strict';
import { createCopilotCliProvider } from '../src/providers/copilotCliProvider';
import { IdeHostAdapter, ReasoningActivityUpdate } from '../src/core/hostAdapter';
import { ModelRouter } from '../src/core/modelRouter';
import { createRoutedAdapter } from '../src/core/stages/pipelineHelpers';
import { SpecSession } from '../src/core/specStore';

test('copilotCliProvider forwards assistant.reasoning_delta to meta.onReasoningDelta', async () => {
  const deltas: string[] = [];
  const provider = createCopilotCliProvider({
    clientFactory: () => ({
      start: async () => {},
      listModels: async () => [],
      stop: async () => [],
      forceStop: async () => {},
      createSession: async () =>
        ({
          on: (cb: (e: { type: string; data?: unknown }) => void) => {
            setTimeout(() => {
              cb({ type: 'assistant.reasoning_delta', data: { deltaContent: 'Analyzing class... ' } });
              cb({ type: 'assistant.reasoning_delta', data: { deltaContent: 'Checking fields.' } });
              cb({ type: 'assistant.message', data: { content: 'Done' } });
              cb({ type: 'session.idle' });
            }, 5);
            return () => {};
          },
          send: async () => 'msg-1',
          abort: async () => {},
          disconnect: async () => {},
        }) as never,
    }),
  });

  const out = await provider([{ role: 'user', content: 'hi' }], [], 'reasoning', {
    onReasoningDelta: (d) => deltas.push(d),
  });

  assert.equal(out, 'Done');
  assert.deepEqual(deltas, ['Analyzing class... ', 'Checking fields.']);
});

test('createRoutedAdapter streams reasoning_activity running and done updates to IdeHostAdapter', async () => {
  const events: ReasoningActivityUpdate[] = [];
  const baseAdapter: IdeHostAdapter = {
    workspaceRoot: process.cwd(),
    streamText: () => {},
    reportProgress: () => {},
    onReasoningActivity: (ev) => events.push(ev),
    requestApproval: async () => true,
    promptInput: async () => '',
    generateCompletion: async (_msgs, _tools, _tier, meta) => {
      meta?.onReasoningDelta?.('Step 1. ');
      meta?.onReasoningDelta?.('Step 2.');
      return 'final answer';
    },
  };

  const router = new ModelRouter();
  const session: SpecSession = {
    id: 'spec-1',
    featureRequest: 'Test',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    status: 'open',
    stage: 'development-and-test',
  };

  const routed = createRoutedAdapter(baseAdapter, router, session);
  const res = await routed.generateCompletion([{ role: 'user', content: 'hello' }], [], 'standard', {
    role: 'developer',
    packageId: 'pkg-1',
  });

  assert.equal(res, 'final answer');
  assert.equal(events.length, 3);
  assert.equal(events[0].status, 'running');
  assert.equal(events[0].text, 'Step 1. ');
  assert.equal(events[1].status, 'running');
  assert.equal(events[1].text, 'Step 1. Step 2.');
  assert.equal(events[2].status, 'done');
  assert.equal(events[2].role, 'developer');
  assert.equal(events[2].packageId, 'pkg-1');
});
