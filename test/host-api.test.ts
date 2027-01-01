import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import * as os from 'node:os';
import { startRustBridge } from '../src/adapters/rust/rustBridge';

function lines(stream: PassThrough): Array<Record<string, any>> {
  const out: Array<Record<string, any>> = [];
  let buf = '';
  stream.on('data', (c: Buffer) => {
    buf += c.toString('utf8');
    let i = buf.indexOf('\n');
    while (i !== -1) {
      const l = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (l) out.push(JSON.parse(l));
      i = buf.indexOf('\n');
    }
  });
  return out;
}

const tick = () => new Promise((r) => setTimeout(r, 20));

test('host API round-trips a request through host_request / host_response', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const frames = lines(output);
  const bridge = startRustBridge({ workspaceRoot: os.tmpdir(), input, output, redirectConsoleToStderr: false });

  const pending = bridge.hostApi.readFile('src/a.ts');
  await tick();
  const req = frames.find((f) => f.type === 'host_request');
  assert.ok(req, 'host_request emitted');
  assert.equal(req.method, 'fs/read');
  assert.deepEqual(req.params, { path: 'src/a.ts' });

  input.write(JSON.stringify({ type: 'host_response', requestId: req.requestId, ok: true, result: { content: 'hi', dirty: true } }) + '\n');
  assert.deepEqual(await pending, { content: 'hi', dirty: true });
  bridge.close();
  await bridge.done;
});

test('host API rejects on error response and on bridge close', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const frames = lines(output);
  const bridge = startRustBridge({ workspaceRoot: os.tmpdir(), input, output, redirectConsoleToStderr: false });

  const failing = bridge.hostApi.requestPermission('shell', 'rm -rf');
  await tick();
  const req = frames.find((f) => f.type === 'host_request');
  input.write(JSON.stringify({ type: 'host_response', requestId: req!.requestId, ok: false, error: 'denied' }) + '\n');
  await assert.rejects(failing, /denied/);

  const inflight = bridge.hostApi.getDiagnostics();
  const rejected = assert.rejects(inflight, /Bridge closed/);
  bridge.close();
  await bridge.done;
  await rejected;
});
