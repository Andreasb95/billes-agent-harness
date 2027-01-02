import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  buildCodebaseFingerprint,
  formatCodebaseFingerprintForPrompt,
} from '../src/core/codebaseFingerprint';
import {
  assessOrgConnectionAndVersion,
  createEphemeralScratchOrg,
  SfOrgInfo,
} from '../src/tools/sfOrgUtils';

async function writeFixtureFile(root: string, relPath: string, content: string): Promise<void> {
  const full = path.join(root, relPath);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, content, 'utf-8');
}

test('buildCodebaseFingerprint detects Record-Triggered Flows, LWC + Jest, LMC, CMDT, Platform Events, Credentials, and Permission Sets', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-fp-test-'));
  try {
    await writeFixtureFile(
      tmpDir,
      'sfdx-project.json',
      JSON.stringify({
        packageDirectories: [{ path: 'force-app', default: true }],
        sourceApiVersion: '62.0',
      })
    );

    // Apex trigger on Account
    await writeFixtureFile(
      tmpDir,
      'force-app/main/default/triggers/AccountTrigger.trigger',
      'trigger AccountTrigger on Account (before insert, after update) { new AccountTriggerHandler().run(); }'
    );

    // Record-Triggered Flows (AfterSave + BeforeSave) and a non-record Scheduled Flow
    await writeFixtureFile(
      tmpDir,
      'force-app/main/default/flows/Account_After_Save.flow-meta.xml',
      `<?xml version="1.0" encoding="UTF-8"?>
<Flow xmlns="http://soap.sforce.com/2006/04/metadata">
  <start>
    <object>Account</object>
    <recordTriggerType>CreateAndUpdate</recordTriggerType>
    <triggerType>RecordAfterSave</triggerType>
  </start>
</Flow>`
    );
    await writeFixtureFile(
      tmpDir,
      'force-app/main/default/flows/Opportunity_Before_Save.flow-meta.xml',
      `<?xml version="1.0" encoding="UTF-8"?>
<Flow xmlns="http://soap.sforce.com/2006/04/metadata">
  <start>
    <object>Opportunity</object>
    <recordTriggerType>Update</recordTriggerType>
    <triggerType>RecordBeforeSave</triggerType>
  </start>
</Flow>`
    );
    await writeFixtureFile(
      tmpDir,
      'force-app/main/default/flows/Nightly_Account_Cleanup.flow-meta.xml',
      `<?xml version="1.0" encoding="UTF-8"?>
<Flow xmlns="http://soap.sforce.com/2006/04/metadata">
  <start>
    <object>Account</object>
    <triggerType>Scheduled</triggerType>
  </start>
</Flow>`
    );

    // LWC components: 2 total, 1 with Jest test
    await writeFixtureFile(tmpDir, 'force-app/main/default/lwc/accountCard/accountCard.js', 'export default class AccountCard {}');
    await writeFixtureFile(tmpDir, 'force-app/main/default/lwc/accountCard/__tests__/accountCard.test.js', 'describe("accountCard", () => {});');
    await writeFixtureFile(tmpDir, 'force-app/main/default/lwc/dealBanner/dealBanner.js', 'export default class DealBanner {}');

    // Lightning Message Channel
    await writeFixtureFile(
      tmpDir,
      'force-app/main/default/messageChannels/AccountSelectedChannel.messageChannel-meta.xml',
      '<LightningMessageChannel xmlns="http://soap.sforce.com/2006/04/metadata"></LightningMessageChannel>'
    );

    // Custom Metadata Type (__mdt) & Platform Event (__e)
    await writeFixtureFile(
      tmpDir,
      'force-app/main/default/objects/Pricing_Rule__mdt/Pricing_Rule__mdt.object-meta.xml',
      '<CustomObject xmlns="http://soap.sforce.com/2006/04/metadata"></CustomObject>'
    );
    await writeFixtureFile(
      tmpDir,
      'force-app/main/default/objects/Order_Synced__e/Order_Synced__e.object-meta.xml',
      '<CustomObject xmlns="http://soap.sforce.com/2006/04/metadata"></CustomObject>'
    );

    // Named Credential & External Credential
    await writeFixtureFile(
      tmpDir,
      'force-app/main/default/namedCredentials/ERP_Endpoint.namedCredential-meta.xml',
      '<NamedCredential xmlns="http://soap.sforce.com/2006/04/metadata"></NamedCredential>'
    );
    await writeFixtureFile(
      tmpDir,
      'force-app/main/default/externalCredentials/ERP_OAuth.externalCredential-meta.xml',
      '<ExternalCredential xmlns="http://soap.sforce.com/2006/04/metadata"></ExternalCredential>'
    );

    // Permission Sets
    await writeFixtureFile(
      tmpDir,
      'force-app/main/default/permissionsets/Sales_Ops_Admin.permissionset-meta.xml',
      '<PermissionSet xmlns="http://soap.sforce.com/2006/04/metadata"></PermissionSet>'
    );

    const fp = await buildCodebaseFingerprint(tmpDir);

    assert.deepEqual(fp.recordTriggeredFlowsBySObject, {
      Account: ['Account_After_Save (RecordAfterSave)'],
      Opportunity: ['Opportunity_Before_Save (RecordBeforeSave)'],
    });
    assert.equal(fp.lwcComponentsCount, 2);
    assert.equal(fp.lwcWithJestCount, 1);
    assert.deepEqual(fp.messageChannels, ['AccountSelectedChannel']);
    assert.deepEqual(fp.customMetadataTypes, ['Pricing_Rule__mdt']);
    assert.deepEqual(fp.platformEvents, ['Order_Synced__e']);
    assert.deepEqual(fp.namedCredentials, ['ERP_Endpoint', 'ERP_OAuth']);
    assert.deepEqual(fp.permissionSets, ['Sales_Ops_Admin']);

    const formatted = formatCodebaseFingerprintForPrompt(fp);
    assert.equal(formatted, fp.promptSection);
    assert.match(formatted, /Existing Record-Triggered Flows by SObject.*Account: Account_After_Save \(RecordAfterSave\)/);
    assert.match(formatted, /Opportunity: Opportunity_Before_Save \(RecordBeforeSave\)/);
    assert.match(formatted, /LWC Inventory.*2 component\(s\) \(1 with Jest tests\); Message Channels: AccountSelectedChannel/);
    assert.match(formatted, /Custom Metadata Types \(__mdt\).*Pricing_Rule__mdt/);
    assert.match(formatted, /Platform Events \(__e\).*Order_Synced__e/);
    assert.match(formatted, /Named \/ External Credentials.*ERP_Endpoint, ERP_OAuth/);
    assert.match(formatted, /Permission Sets.*Sales_Ops_Admin/);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('assessOrgConnectionAndVersion flags expired, expiring-soon, disconnected, and API-version-drifted orgs', () => {
  const fixedNow = Date.parse('2026-06-15T12:00:00.000Z');

  // 1. Expired scratch org (past expirationDate & status Expired)
  const expiredOrg: SfOrgInfo = {
    alias: 'scratch-old',
    username: 'test-old@example.com',
    type: 'Scratch Org',
    isScratch: true,
    status: 'Expired',
    expirationDate: '2026-06-10',
    connectedStatus: 'Connected',
    apiVersion: '62.0',
  };
  const expiredRes = assessOrgConnectionAndVersion(expiredOrg, '62.0', fixedNow);
  assert.equal(expiredRes.critical.length, 1);
  assert.match(expiredRes.critical[0], /expired/i);
  assert.equal(expiredRes.warnings.length, 0);

  // 2. Expiring soon scratch org (within 2 days)
  const expiringSoonOrg: SfOrgInfo = {
    alias: 'scratch-soon',
    username: 'test-soon@example.com',
    type: 'Scratch Org',
    isScratch: true,
    status: 'Active',
    expirationDate: '2026-06-16',
    connectedStatus: 'Connected',
    apiVersion: '62.0',
  };
  const soonRes = assessOrgConnectionAndVersion(expiringSoonOrg, '62.0', fixedNow);
  assert.equal(soonRes.critical.length, 0);
  assert.equal(soonRes.warnings.length, 1);
  assert.match(soonRes.warnings[0], /expires soon/i);

  // 3. Disconnected / auth-error org
  const disconnectedOrg: SfOrgInfo = {
    alias: 'dev-sandbox',
    username: 'dev@example.com.dev',
    type: 'Sandbox',
    isSandbox: true,
    connectedStatus: 'RefreshTokenAuthError',
    apiVersion: '62.0',
  };
  const discRes = assessOrgConnectionAndVersion(disconnectedOrg, '62.0', fixedNow);
  assert.equal(discRes.critical.length, 1);
  assert.match(discRes.critical[0], /disconnected|authentication error/i);
  assert.match(discRes.critical[0], /RefreshTokenAuthError/);

  // 4. sourceApiVersion > org.apiVersion drift
  const olderApiOrg: SfOrgInfo = {
    alias: 'dev-older-api',
    username: 'dev@example.com.older',
    type: 'Sandbox',
    isSandbox: true,
    connectedStatus: 'Connected',
    apiVersion: '60.0',
  };
  const driftRes = assessOrgConnectionAndVersion(olderApiOrg, '62.0', fixedNow);
  assert.equal(driftRes.critical.length, 0);
  assert.equal(driftRes.warnings.length, 1);
  assert.match(driftRes.warnings[0], /API version mismatch.*62\.0.*60\.0/i);

  // 5. Healthy active org with plenty of time and matching API version
  const healthyOrg: SfOrgInfo = {
    alias: 'scratch-ok',
    username: 'test-ok@example.com',
    type: 'Scratch Org',
    isScratch: true,
    status: 'Active',
    expirationDate: '2026-06-25',
    connectedStatus: 'Connected',
    apiVersion: '62.0',
  };
  const healthyRes = assessOrgConnectionAndVersion(healthyOrg, '62.0', fixedNow);
  assert.equal(healthyRes.critical.length, 0);
  assert.equal(healthyRes.warnings.length, 0);
});

test('createEphemeralScratchOrg fails fast when definition file is missing', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-scratch-missing-'));
  try {
    await assert.rejects(
      () => createEphemeralScratchOrg(tmpDir, { alias: 'test-scratch-1' }),
      /Scratch org definition file not found at "config\/project-scratch-def\.json"/
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
