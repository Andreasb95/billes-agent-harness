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
const uiEventsSrc = fs.readFileSync(path.join(root, 'src/adapters/ui/uiEvents.ts'), 'utf8');
const hostApiSrc = fs.readFileSync(path.join(root, 'src/adapters/rust/hostApi.ts'), 'utf8');

function snake(s: string): string {
  return s.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
}

function camel(s: string): string {
  return s.replace(/_([a-z0-9])/g, (_m, c: string) => c.toUpperCase());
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

function rustStructCamelFields(name: string): string[] {
  const start = rustSrc.indexOf(`pub struct ${name} {`);
  assert.ok(start >= 0, `struct ${name} not found in protocol.rs`);
  const body = rustSrc.slice(start);
  const end = body.search(/\n}\n/);
  const block = body.slice(0, end);
  const fields: string[] = [];
  for (const m of block.matchAll(/^ {4}pub ([a-z][a-z0-9_]*):/gm)) {
    fields.push(camel(m[1]));
  }
  return fields;
}

function tsTags(typeName: string, source = tsSrc): string[] {
  const start = source.indexOf(`export type ${typeName} =`);
  assert.ok(start >= 0, `type ${typeName} not found`);
  const end = source.indexOf(';\n\n', start);
  const block = end >= 0 ? source.slice(start, end) : source.slice(start);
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

test('All TS UiEvent tags are known to the Rust BridgeEvent enum', () => {
  const rustEvents = new Set(rustEnumVariants('BridgeEvent'));
  const uiTags = [...new Set([...tsTags('GateRequestEvent', uiEventsSrc), ...tsTags('UiEvent', uiEventsSrc)])];
  assert.ok(uiTags.length > 0, 'Expected UiEvent tags');
  for (const tag of uiTags) {
    assert.ok(rustEvents.has(tag), `Rust BridgeEvent is missing UiEvent variant for '${tag}'`);
  }
});

test('Rust StartRunParams includes all TS start_run camelCase fields', () => {
  const rustFields = new Set(rustStructCamelFields('StartRunParams'));
  const startIdx = tsSrc.indexOf("type: 'start_run';");
  assert.ok(startIdx >= 0, 'start_run branch not found in rustBridge.ts');
  const endIdx = tsSrc.indexOf('}', startIdx);
  const branch = tsSrc.slice(startIdx, endIdx);
  const tsFields = [...branch.matchAll(/^\s+([a-zA-Z0-9_]+)\??:/gm)]
    .map((m) => m[1])
    .filter((name) => name !== 'type' && name !== 'requestId');
  assert.ok(tsFields.length > 0, 'Expected start_run fields');
  for (const field of tsFields) {
    assert.ok(rustFields.has(field), `Rust StartRunParams is missing field '${field}'`);
  }
});

test('Rust HostMethod serde renames match TS HostMethod literals', () => {
  const tsStart = hostApiSrc.indexOf('export type HostMethod =');
  assert.ok(tsStart >= 0, 'HostMethod not found in hostApi.ts');
  const tsBlock = hostApiSrc.slice(tsStart, hostApiSrc.indexOf(';', tsStart));
  const tsMethods = [...tsBlock.matchAll(/'([a-z]+\/[a-z]+)'/g)].map((m) => m[1]).sort();

  const rustStart = rustSrc.indexOf('pub enum HostMethod {');
  assert.ok(rustStart >= 0, 'HostMethod not found in protocol.rs');
  const rustBlock = rustSrc.slice(rustStart, rustSrc.indexOf('\n}\n', rustStart));
  const rustMethods = [...rustBlock.matchAll(/#\[serde\(rename = "([^"]+)"\)\]/g)].map((m) => m[1]).sort();

  assert.deepEqual(rustMethods, tsMethods);
});

test('Rust client declares the same bridge protocol version as the TS server', () => {
  const tsVersion = /RUST_BRIDGE_PROTOCOL_VERSION = '([^']+)'/.exec(tsSrc)?.[1];
  const rustVersion = /BRIDGE_PROTOCOL_VERSION:\s*&str\s*=\s*"([^"]+)"/.exec(rustSrc)?.[1];
  assert.ok(tsVersion, 'TS version constant missing');
  assert.equal(rustVersion, tsVersion, 'Add `pub const BRIDGE_PROTOCOL_VERSION: &str` to protocol.rs');
});
