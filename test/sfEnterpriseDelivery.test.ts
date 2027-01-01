import assert from 'node:assert/strict';
import * as fsSync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import test, { after } from 'node:test';

const TEST_SPECS_ROOT = fsSync.mkdtempSync(path.join(os.tmpdir(), 'billes-sf-ent-specs-'));
const PREV_SPECS_ROOT = process.env.BILLES_SPECS_ROOT;
process.env.BILLES_SPECS_ROOT = TEST_SPECS_ROOT;
after(() => {
  if (PREV_SPECS_ROOT === undefined) delete process.env.BILLES_SPECS_ROOT;
  else process.env.BILLES_SPECS_ROOT = PREV_SPECS_ROOT;
  fsSync.rmSync(TEST_SPECS_ROOT, { recursive: true, force: true });
});

import type { ArchitectBrief } from '../src/config/schemas/architectBrief';
import { buildPrHandoffPack, writeHandoffManifestArtifacts } from '../src/core/prHandoffPack';
import type { SpecSession } from '../src/core/specStore';
import { evaluateOrgHealthLimits } from '../src/tools/sfOrgUtils';

async function withTempWorkspace(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-sf-ent-ws-'));
  try {
    await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

function createSampleSession(): SpecSession {
  return {
    id: 'spec-sf-ent-001',
    featureTitle: 'Enterprise Order Sync',
    featureRequest: 'Sync orders with external ERP',
    attachedFiles: [],
    status: 'open',
    currentStage: 'deploy',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function createSampleBrief(): ArchitectBrief {
  return {
    featureTitle: 'Enterprise Order Sync',
    businessSummary: 'Synchronizes confirmed orders to ERP with retry handling.',
    userStory: 'As an operations manager, I want confirmed orders synced automatically.',
    acceptanceCriteria: ['Confirmed orders are queued for ERP sync'],
    assumptions: [],
    outOfScope: [],
    risksAndConstraints: [],
  };
}

test('writeHandoffManifestArtifacts generates valid package.xml and destructiveChangesPost.xml', async () => {
  await withTempWorkspace(async (ws) => {
    await fs.writeFile(
      path.join(ws, 'sfdx-project.json'),
      JSON.stringify({ packageDirectories: [{ path: 'force-app', default: true }], sourceApiVersion: '63.0' })
    );

    const artifacts = await writeHandoffManifestArtifacts(ws, 'spec-manifest-1', {
      changedFiles: [
        'force-app/main/default/classes/OrderSyncService.cls',
        'force-app/main/default/classes/OrderSyncService.cls-meta.xml',
        'force-app/main/default/flows/Order_AfterSave.flow-meta.xml',
        'README.md',
      ],
      deletedFiles: [
        'force-app/main/default/classes/LegacyOrderBatch.cls',
        'force-app/main/default/classes/LegacyOrderBatch.cls-meta.xml',
        'force-app/main/default/objects/Order/fields/Legacy_Flag__c.field-meta.xml',
        'docs/deprecated.md',
      ],
    });

    assert.ok(artifacts.packageXmlPath, 'Expected packageXmlPath to be generated');
    assert.ok(artifacts.destructiveChangesPostPath, 'Expected destructiveChangesPostPath to be generated');
    assert.equal(artifacts.deletedComponentCount, 2);

    const packageXml = await fs.readFile(artifacts.packageXmlPath!, 'utf-8');
    assert.match(packageXml, /<name>ApexClass<\/name>/);
    assert.match(packageXml, /<members>OrderSyncService<\/members>/);
    assert.match(packageXml, /<name>Flow<\/name>/);
    assert.match(packageXml, /<members>Order_AfterSave<\/members>/);
    assert.match(packageXml, /<version>63\.0<\/version>/);

    const destructiveXml = await fs.readFile(artifacts.destructiveChangesPostPath!, 'utf-8');
    assert.match(destructiveXml, /<name>ApexClass<\/name>/);
    assert.match(destructiveXml, /<members>LegacyOrderBatch<\/members>/);
    assert.match(destructiveXml, /<name>CustomField<\/name>/);
    assert.match(destructiveXml, /<members>Order\.Legacy_Flag__c<\/members>/);
    assert.doesNotMatch(destructiveXml, /<version>/, 'destructiveChangesPost.xml should omit <version>');
  });
});

test('writeHandoffManifestArtifacts omits destructiveChangesPost.xml when no SF metadata is deleted', async () => {
  await withTempWorkspace(async (ws) => {
    const artifacts = await writeHandoffManifestArtifacts(ws, 'spec-manifest-no-del', {
      changedFiles: ['force-app/main/default/classes/OrderSyncService.cls'],
      deletedFiles: ['docs/old-notes.md'],
      apiVersion: '62.0',
    });

    assert.ok(artifacts.packageXmlPath, 'Expected packageXmlPath to be generated');
    assert.equal(artifacts.destructiveChangesPostPath, undefined);
    assert.equal(artifacts.deletedComponentCount, 0);

    const destructivePath = path.join(path.dirname(artifacts.packageXmlPath!), 'destructiveChangesPost.xml');
    const exists = await fs
      .access(destructivePath)
      .then(() => true)
      .catch(() => false);
    assert.equal(exists, false, 'destructiveChangesPost.xml should not be written when no SF metadata is deleted');
  });
});

test('buildPrHandoffPack includes Deployment Manifests section referencing generated manifest paths', () => {
  const session = createSampleSession();
  const brief = createSampleBrief();

  const packWithManifests = buildPrHandoffPack(
    session,
    brief,
    ['force-app/main/default/classes/OrderSyncService.cls'],
    ['force-app/main/default/classes/LegacyOrderBatch.cls'],
    {
      packageXmlPath: '/tmp/handoffs/spec-sf-ent-001/package.xml',
      destructiveChangesPostPath: '/tmp/handoffs/spec-sf-ent-001/destructiveChangesPost.xml',
      deletedComponentCount: 1,
    }
  );

  assert.match(packWithManifests.markdown, /### Deployment Manifests/);
  assert.match(packWithManifests.markdown, /`package\.xml`.*\/tmp\/handoffs\/spec-sf-ent-001\/package\.xml/);
  assert.match(
    packWithManifests.markdown,
    /`destructiveChangesPost\.xml` \(1 component\(s\)\).*\/tmp\/handoffs\/spec-sf-ent-001\/destructiveChangesPost\.xml/
  );

  const packWithoutManifests = buildPrHandoffPack(
    session,
    brief,
    ['force-app/main/default/classes/OrderSyncService.cls'],
    []
  );
  assert.doesNotMatch(packWithoutManifests.markdown, /### Deployment Manifests/);
});

test('evaluateOrgHealthLimits flags healthy (<85%), warning (>=85%), and critical (>=95% or 0 remaining) limits', () => {
  const healthy = evaluateOrgHealthLimits([
    { name: 'DailyApiRequests', max: 100000, remaining: 80000 },
    { name: 'DataStorageMB', max: 1000, remaining: 200 },
    { name: 'FileStorageMB', max: 1000, remaining: 151 },
    { name: 'DailyAsyncApexExecutions', max: 250000, remaining: 250000 },
    { name: 'DailyBulkApiRequests', max: 10000, remaining: 5000 },
    { name: 'ZeroMaxLimit', max: 0, remaining: 0 },
  ]);

  assert.equal(healthy.ok, true);
  assert.equal(healthy.warnings.length, 0);
  assert.equal(healthy.critical.length, 0);
  assert.equal(healthy.limits.find((l) => l.name === 'DailyApiRequests')?.usedPct, 20);
  assert.equal(healthy.limits.find((l) => l.name === 'DataStorageMB')?.usedPct, 80);

  const warnOnly = evaluateOrgHealthLimits([
    { name: 'DailyApiRequests', max: 10000, remaining: 1500 }, // 85.0% used -> warning
    { name: 'DataStorageMB', max: 1000, remaining: 60 }, // 94.0% used -> warning
    { name: 'FileStorageMB', max: 1000, remaining: 500 }, // 50.0% used -> healthy
    { name: 'NonKeyLimit', max: 100, remaining: 0 }, // non-key -> not flagged
  ]);

  assert.equal(warnOnly.ok, true);
  assert.equal(warnOnly.critical.length, 0);
  assert.equal(warnOnly.warnings.length, 2);
  assert.match(warnOnly.warnings[0], /DailyApiRequests: 85\.0% used/);
  assert.match(warnOnly.warnings[1], /DataStorageMB: 94\.0% used/);

  const critical = evaluateOrgHealthLimits([
    { name: 'DailyApiRequests', max: 10000, remaining: 500 }, // 95.0% used -> critical
    { name: 'DailyAsyncApexExecutions', max: 5000, remaining: 0 }, // 0 remaining -> critical
    { name: 'DailyBulkApiRequests', max: 1000, remaining: 100 }, // 90.0% used -> warning
  ]);

  assert.equal(critical.ok, false);
  assert.equal(critical.critical.length, 2);
  assert.equal(critical.warnings.length, 1);
  assert.match(critical.critical[0], /DailyApiRequests: 95\.0% used/);
  assert.match(critical.critical[1], /DailyAsyncApexExecutions: 100\.0% used/);
  assert.match(critical.warnings[0], /DailyBulkApiRequests: 90\.0% used/);
});
