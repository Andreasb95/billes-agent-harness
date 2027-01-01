import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { getUiHtml, getUiHtmlAsset } from '../src/adapters/ui/uiHtml.ts';
import { UiSnapshotState, startWebUiServer } from '../src/adapters/ui/webUiServer.ts';
import type { SpecSession } from '../src/core/specStore.ts';

function makeSampleSpec(transcript: string): SpecSession {
  const now = new Date().toISOString();
  return {
    id: 'spec-perf-1',
    featureTitle: 'Perf Snapshot Spec',
    featureRequest: 'Verify snapshot avoids duplicating transcript',
    attachedFiles: [],
    status: 'open',
    currentStage: 'development-and-test',
    transcript,
    createdAt: now,
    updatedAt: now,
  };
}

test('UiSnapshotState.toSnapshotEvent strips duplicate activeSpec.transcript when rawFeed is present', () => {
  const snapshotState = new UiSnapshotState();
  const originalTranscript = '# Full Transcript\n\n' + 'Line of output.\n'.repeat(200);
  const spec = makeSampleSpec(originalTranscript);

  snapshotState.applyEvent({ type: 'spec_updated', spec });
  snapshotState.applyEvent({ type: 'markdown', chunk: '### Live Stream\nWorking on Apex class...' });

  const event = snapshotState.toSnapshotEvent(true);
  assert.equal(event.type, 'snapshot');
  assert.equal(event.isRunning, true);
  assert.equal(event.rawFeed, '### Live Stream\nWorking on Apex class...');
  assert.ok(event.activeSpec, 'Expected activeSpec in snapshot');
  assert.equal(event.activeSpec.id, 'spec-perf-1');
  assert.equal(event.activeSpec.featureTitle, 'Perf Snapshot Spec');
  assert.equal('transcript' in event.activeSpec, false, 'Expected transcript to be omitted from snapshot activeSpec');
  assert.equal(event.activeSpec.transcript, undefined);

  // Original SpecSession and in-memory state must remain untouched
  assert.equal(spec.transcript, originalTranscript);
  assert.equal(snapshotState.activeSpec?.transcript, originalTranscript);
});

test('UiSnapshotState.toSnapshotEvent preserves activeSpec.transcript when rawFeed is empty', () => {
  const snapshotState = new UiSnapshotState();
  const spec = makeSampleSpec('Loaded transcript without live rawFeed');

  snapshotState.applyEvent({ type: 'spec_loaded', spec });

  const event = snapshotState.toSnapshotEvent(false);
  assert.equal(event.type, 'snapshot');
  assert.equal(event.rawFeed, '');
  assert.equal(event.activeSpec?.transcript, 'Loaded transcript without live rawFeed');
});

test('getUiHtmlAsset returns stable cached ETag and non-render-blocking external asset tags', () => {
  const asset1 = getUiHtmlAsset('http', 'dark', 'tok-123');
  const asset2 = getUiHtmlAsset('http', 'dark', 'tok-123');
  const assetOtherTheme = getUiHtmlAsset('http', 'light', 'tok-123');

  assert.ok(asset1.etag.length > 0, 'Expected non-empty ETag');
  assert.equal(asset1.etag, asset2.etag, 'Expected identical ETag on repeated calls');
  assert.equal(asset1.html, asset2.html, 'Expected cached HTML string to match');
  assert.equal(asset1.html, getUiHtml('http', 'dark', 'tok-123'));
  assert.notEqual(asset1.etag, assetOtherTheme.etag, 'Expected different ETag when theme changes');

  // External Google Fonts stylesheet must be non-render-blocking (media="print" + onload)
  assert.match(asset1.html, /fonts\.googleapis\.com[^>]*media="print"/);
  assert.match(asset1.html, /fonts\.googleapis\.com[^>]*onload="this\.media='all'"/);

  // External Mermaid script must be non-render-blocking (async) with offline fallback
  assert.match(asset1.html, /<script[^>]*mermaid[^>]*\basync\b/);

  // VS Code transport must not reference external CDNs
  const vscodeAsset = getUiHtmlAsset('vscode', 'dark');
  assert.doesNotMatch(vscodeAsset.html, /fonts\.googleapis\.com/);
  assert.doesNotMatch(vscodeAsset.html, /cdn\.jsdelivr\.net\/npm\/mermaid/);
});

test('startWebUiServer supports ETag 304 on GET / and ?refreshOrgs=true on GET /api/context', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-harness-webui-perf-'));
  const server = await startWebUiServer(tmpDir, {
    openBrowser: false,
    persistWorkspace: false,
    skipOrgLookup: true,
  });
  const authHeaders = { 'X-Billes-Token': server.authToken };

  try {
    const res1 = await fetch(`${server.url}/`);
    assert.equal(res1.status, 200);
    const etag = res1.headers.get('etag');
    assert.ok(etag, 'Expected ETag header on GET /');
    assert.equal(res1.headers.get('cache-control'), 'no-cache');
    const body1 = await res1.text();
    assert.ok(body1.includes('<!DOCTYPE html>'));

    const res304 = await fetch(`${server.url}/`, {
      headers: { 'If-None-Match': etag },
    });
    assert.equal(res304.status, 304);
    assert.equal(res304.headers.get('etag'), etag);
    assert.equal(res304.headers.get('cache-control'), 'no-cache');
    assert.equal(await res304.text(), '');

    const ctxRes = await fetch(`${server.url}/api/context?refreshOrgs=true`, {
      headers: authHeaders,
    });
    assert.equal(ctxRes.status, 200);
    const ctx = (await ctxRes.json()) as { workspaceRoot: string; orgs: unknown[] };
    assert.equal(ctx.workspaceRoot, tmpDir);
    assert.ok(Array.isArray(ctx.orgs));
  } finally {
    server.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
