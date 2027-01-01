import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * Contract test: the Rust adapter (crates/billes-harness-adapter/src/protocol.rs) and the
 * TypeScript bridge (src/adapters/rust/rustBridge.ts) must agree on command type tags
 * and on the bridge-level outbound frames. See PROTOCOL.md.
 */
const root = path.resolve(__dirname, '..', '..');
const rustSrc = fs.readFileSync(path.join(root, 'crates/billes-harness-adapter/src/protocol.rs'), 'utf8');
const tsSrc = fs.readFileSync(path.join(root, 'src/adapters/rust/rustBridge.ts'), 'utf8');

function snake(s: string): string {
  return s.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
}

function rustEnumVariants(name: string): string[] {
  const start = rustSrc.indexOf(`pub enum ${name} {`);
  assert.ok(start >= 0, `enum ${name} not found in protocol.rs`);
  const body = rustSrc.slice(start);
  const end = body.search(/\n}\n/);
  const block = body.slice(0, end);
  const variants: string[] = [];
  for (const m of block.matchAll(/^ {4}([A-Z][A-Za-z0-9]*)\s*(\{|\(|,)/gm)) {
    variants.push(snake(m[1]));
  }
  return variants;
}

function tsTags(typeName: string): string[] {
  const start = tsSrc.indexOf(`export type ${typeName} =`);
  assert.ok(start >= 0, `type ${typeName} not found in rustBridge.ts`);
  const block = tsSrc.slice(start, tsSrc.indexOf(';\n\n', start));
  return [...block.matchAll(/type: '([a-z_]+)'/g)].map((m) => m[1]);
}

test('Rust BridgeCommand variants match TS BridgeCommand tags', () => {
  const rust = rustEnumVariants('BridgeCommand').sort();
  const ts = tsTags('BridgeCommand').sort();
  assert.deepEqual(rust, ts);
});

test('TS bridge-level outbound frames are all known to the Rust BridgeEvent enum', () => {
  const rustEvents = new Set(rustEnumVariants('BridgeEvent'));
  const bridgeLevel = tsTags('BridgeOutboundMessage');
  for (const tag of bridgeLevel) {
    assert.ok(rustEvents.has(tag), `Rust BridgeEvent is missing variant for '${tag}'`);
  }
});

test('Rust client declares the same bridge protocol version as the TS server', () => {
  const tsVersion = /RUST_BRIDGE_PROTOCOL_VERSION = '([^']+)'/.exec(tsSrc)?.[1];
  const rustVersion = /BRIDGE_PROTOCOL_VERSION:\s*&str\s*=\s*"([^"]+)"/.exec(rustSrc)?.[1];
  assert.ok(tsVersion, 'TS version constant missing');
  assert.equal(rustVersion, tsVersion, 'Add `pub const BRIDGE_PROTOCOL_VERSION: &str` to protocol.rs');
});
