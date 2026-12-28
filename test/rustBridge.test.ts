import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { RUST_BRIDGE_PROTOCOL_VERSION, startRustBridge } from '../src/adapters/rust/rustBridge';

function createLineCollector(stream: PassThrough): {
  nextMessage: () => Promise<Record<string, unknown>>;
} {
  const queue: Record<string, unknown>[] = [];
  const waiters: Array<(msg: Record<string, unknown>) => void> = [];
  let buffer = '';

  stream.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8');
    let idx = buffer.indexOf('\n');
    while (idx !== -1) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (line) {
        const parsed = JSON.parse(line) as Record<string, unknown>;
        const waiter = waiters.shift();
        if (waiter) {
          waiter(parsed);
        } else {
          queue.push(parsed);
        }
      }
      idx = buffer.indexOf('\n');
    }
  });

  return {
    nextMessage: () => {
      const queued = queue.shift();
      if (queued) {
        return Promise.resolve(queued);
      }
      return new Promise((resolve) => waiters.push(resolve));
    },
  };
}

test('startRustBridge emits bridge_ready, handles ping, api_request, invalid JSON, and shutdown', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const collector = createLineCollector(output);

  const bridge = startRustBridge({
    workspaceRoot: process.cwd(),
    input,
    output,
    redirectConsoleToStderr: false,
  });

  const ready = await collector.nextMessage();
  assert.equal(ready.type, 'bridge_ready');
  assert.equal(ready.protocolVersion, RUST_BRIDGE_PROTOCOL_VERSION);

  // ping -> pong
  input.write(`${JSON.stringify({ type: 'ping', requestId: 'p1' })}\n`);
  const pong = await collector.nextMessage();
  assert.equal(pong.type, 'pong');
  assert.equal(pong.requestId, 'p1');

  // invalid JSON -> bridge_error
  input.write('{bad-json\n');
  const errEv = await collector.nextMessage();
  assert.equal(errEv.type, 'bridge_error');

  // api_request -> api_response
  input.write(`${JSON.stringify({ type: 'api_request', requestId: 'a1', method: 'GET', endpoint: '/api/config' })}\n`);
  const apiRes = await collector.nextMessage();
  assert.equal(apiRes.type, 'api_response');
  assert.equal(apiRes.requestId, 'a1');
  assert.equal(apiRes.status, 200);
  assert.ok(apiRes.body && typeof apiRes.body === 'object');

  // shutdown -> ack & closes cleanly
  input.write(`${JSON.stringify({ type: 'shutdown', requestId: 's1' })}\n`);
  const ack = await collector.nextMessage();
  assert.equal(ack.type, 'ack');
  assert.equal(ack.requestId, 's1');
  assert.equal(ack.ok, true);

  await bridge.done;
});
