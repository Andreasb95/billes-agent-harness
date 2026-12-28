import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { WebUiHostAdapter } from '../src/adapters/ui/webUiHostAdapter';
import { PipelineAbortedError } from '../src/core/telemetry';
import { execLocalCommand, runWithProcessAbortSignal } from '../src/utils/processRunner';

test('runWithProcessAbortSignal aborts a long-running child process immediately with PipelineAbortedError', async () => {
  const ac = new AbortController();
  const startedAt = Date.now();
  setTimeout(() => ac.abort(), 150);

  await assert.rejects(
    () =>
      runWithProcessAbortSignal(ac.signal, () =>
        execLocalCommand(
          process.execPath,
          ['-e', 'setTimeout(() => {}, 30000)'],
          process.cwd(),
          30_000
        )
      ),
    (err: unknown) => err instanceof Error && err.name === 'PipelineAbortedError'
  );

  const elapsed = Date.now() - startedAt;
  assert.ok(elapsed < 5000, `Expected child process to abort quickly, took ${elapsed}ms`);
});

test('WebUiHostAdapter.cancelAllGates rejects pending promptInput/approval/review gates with PipelineAbortedError when signal is aborted', async () => {
  const ac = new AbortController();
  const adapter = new WebUiHostAdapter(
    process.cwd(),
    undefined,
    undefined,
    () => {},
    async () => ''
    ,
    undefined,
    ac.signal
  );

  const approvalPromise = adapter.requestApproval('Approve', 'Desc');
  const inputPromise = adapter.promptInput('Open Question', 'Pick one', { defaultValue: 'fallback' });
  const reviewPromise = adapter.requestReviewGate('Review', 'Desc');

  ac.abort();
  adapter.cancelAllGates();

  await assert.rejects(approvalPromise, (err: unknown) => err instanceof PipelineAbortedError);
  await assert.rejects(inputPromise, (err: unknown) => err instanceof PipelineAbortedError);
  await assert.rejects(reviewPromise, (err: unknown) => err instanceof PipelineAbortedError);
});
