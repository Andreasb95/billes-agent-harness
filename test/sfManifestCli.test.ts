import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { dispatchSharedHarnessApi, type HarnessApiContext } from '../src/adapters/shared/harnessApiDispatcher';
import { execGit } from '../src/utils/processRunner';
import { generateManifestSummary, loadSfdxProjectInfo } from '../src/utils/sfdxProject';

function makeCtx(workspaceRoot: string): HarnessApiContext {
  return {
    getWorkspaceRoot: () => workspaceRoot,
    getModelOverride: () => undefined,
    setModelOverride: () => {},
  };
}

async function withTempWorkspace(prefix: string, fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  try {
    await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {});
  }
}

test('loadSfdxProjectInfo parses 2GP package, versionName, versionNumber, default, and dependencies', async () => {
  await withTempWorkspace('billes-sfdx-2gp-', async (ws) => {
    await fs.writeFile(
      path.join(ws, 'sfdx-project.json'),
      JSON.stringify(
        {
          sourceApiVersion: '63.0',
          packageDirectories: [
            {
              path: 'packages/core-crm',
              package: 'CoreCRM',
              versionName: 'Winter 26',
              versionNumber: '1.4.0.NEXT',
              default: true,
              dependencies: [
                { package: 'BaseLogger', versionNumber: '2.1.0.LATEST' },
                { package: 'SharedSchema' },
              ],
            },
            {
              path: './packages/billing-ext/',
              package: 'BillingExt',
              versionName: 'v0.9',
              versionNumber: '0.9.0.NEXT',
              default: false,
              dependencies: [{ package: 'CoreCRM', versionNumber: '1.4.0.LATEST' }],
            },
          ],
        },
        null,
        2
      ),
      'utf-8'
    );

    const info = await loadSfdxProjectInfo(ws);
    assert.equal(info.hasSfdxProjectJson, true);
    assert.equal(info.sourceApiVersion, '63.0');
    assert.deepEqual(info.packageDirs, ['packages/core-crm', 'packages/billing-ext']);
    assert.deepEqual(info.packagePrefixes, ['packages/core-crm/', 'packages/billing-ext/']);

    assert.ok(info.packages, 'Expected packages array to be populated');
    assert.equal(info.packages.length, 2);

    assert.deepEqual(info.packages[0], {
      path: 'packages/core-crm',
      package: 'CoreCRM',
      versionName: 'Winter 26',
      versionNumber: '1.4.0.NEXT',
      default: true,
      dependencies: [
        { package: 'BaseLogger', versionNumber: '2.1.0.LATEST' },
        { package: 'SharedSchema' },
      ],
    });

    assert.deepEqual(info.packages[1], {
      path: 'packages/billing-ext',
      package: 'BillingExt',
      versionName: 'v0.9',
      versionNumber: '0.9.0.NEXT',
      default: false,
      dependencies: [{ package: 'CoreCRM', versionNumber: '1.4.0.LATEST' }],
    });
  });
});

test('generateManifestSummary produces package.xml, destructiveChangesPost.xml, and unmappedFiles', async () => {
  await withTempWorkspace('billes-manifest-sum-', async (ws) => {
    await fs.writeFile(
      path.join(ws, 'sfdx-project.json'),
      JSON.stringify({
        sourceApiVersion: '63.0',
        packageDirectories: [{ path: 'force-app', default: true }],
      }),
      'utf-8'
    );

    const summary = await generateManifestSummary(ws, {
      changedFiles: [
        'force-app/main/default/classes/AccountService.cls',
        'force-app/main/default/classes/AccountService.cls-meta.xml',
        'force-app/main/default/lwc/accountCard/accountCard.js',
        'force-app/main/default/lwc/accountCard/accountCard.html',
        'README.md',
        'scripts/deploy.sh',
      ],
      deletedFiles: [
        'force-app/main/default/classes/LegacyHelper.cls',
        'force-app/main/default/classes/LegacyHelper.cls-meta.xml',
        'force-app/main/default/objects/Account/fields/Old_Field__c.field-meta.xml',
        'docs/old-guide.md',
      ],
    });

    assert.equal(summary.apiVersion, '63.0');
    assert.equal(summary.includedCount, 2);
    assert.equal(summary.deletedCount, 2);
    assert.deepEqual(summary.unmappedFiles, ['README.md', 'scripts/deploy.sh', 'docs/old-guide.md']);

    assert.ok(summary.packageXml, 'Expected packageXml to be generated');
    assert.match(summary.packageXml, /<name>ApexClass<\/name>/);
    assert.match(summary.packageXml, /<members>AccountService<\/members>/);
    assert.match(summary.packageXml, /<name>LightningComponentBundle<\/name>/);
    assert.match(summary.packageXml, /<members>accountCard<\/members>/);
    assert.match(summary.packageXml, /<version>63\.0<\/version>/);

    assert.ok(summary.destructiveChangesPostXml, 'Expected destructiveChangesPostXml to be generated');
    assert.match(summary.destructiveChangesPostXml, /<name>ApexClass<\/name>/);
    assert.match(summary.destructiveChangesPostXml, /<members>LegacyHelper<\/members>/);
    assert.match(summary.destructiveChangesPostXml, /<name>CustomField<\/name>/);
    assert.match(summary.destructiveChangesPostXml, /<members>Account\.Old_Field__c<\/members>/);
    assert.doesNotMatch(summary.destructiveChangesPostXml, /<version>/);
  });
});

test('POST /api/sf/manifest returns packageXml + destructiveChangesPostXml and supports baseBranch diff', async () => {
  await withTempWorkspace('billes-sf-manifest-api-', async (ws) => {
    const ctx = makeCtx(ws);
    await fs.writeFile(
      path.join(ws, 'sfdx-project.json'),
      JSON.stringify({
        sourceApiVersion: '62.0',
        packageDirectories: [{ path: 'force-app', default: true }],
      }),
      'utf-8'
    );

    // Explicit changedFiles + deletedFiles
    const explicitRes = await dispatchSharedHarnessApi(
      'POST',
      '/api/sf/manifest',
      {
        changedFiles: [
          'force-app/main/default/classes/InvoiceService.cls',
          'force-app/main/default/flows/Invoice_Notify.flow-meta.xml',
          'CHANGELOG.md',
        ],
        deletedFiles: ['force-app/main/default/classes/OldInvoiceBatch.cls'],
        apiVersion: '64.0',
      },
      ctx
    );

    assert.ok(explicitRes);
    assert.equal(explicitRes.status, 200);
    assert.equal(explicitRes.body.apiVersion, '64.0');
    assert.equal(explicitRes.body.includedCount, 2);
    assert.equal(explicitRes.body.deletedCount, 1);
    assert.deepEqual(explicitRes.body.unmappedFiles, ['CHANGELOG.md']);
    assert.equal(typeof explicitRes.body.packageXml, 'string');
    assert.match(explicitRes.body.packageXml as string, /<members>InvoiceService<\/members>/);
    assert.match(explicitRes.body.packageXml as string, /<members>Invoice_Notify<\/members>/);
    assert.match(explicitRes.body.packageXml as string, /<version>64\.0<\/version>/);
    assert.equal(typeof explicitRes.body.destructiveChangesPostXml, 'string');
    assert.match(explicitRes.body.destructiveChangesPostXml as string, /<members>OldInvoiceBatch<\/members>/);

    // Validation error on invalid changedFiles
    const badRes = await dispatchSharedHarnessApi(
      'POST',
      '/api/sf/manifest',
      { changedFiles: 'not-an-array' },
      ctx
    );
    assert.ok(badRes);
    assert.equal(badRes.status, 400);

    // Git branch diff via baseBranch when changedFiles is omitted
    await execGit(['init', '-b', 'main'], ws);
    await execGit(['config', 'user.email', 'test@example.com'], ws);
    await execGit(['config', 'user.name', 'Test User'], ws);

    const classesDir = path.join(ws, 'force-app', 'main', 'default', 'classes');
    await fs.mkdir(classesDir, { recursive: true });
    await fs.writeFile(path.join(classesDir, 'ToDelete.cls'), 'public class ToDelete {}', 'utf-8');
    await execGit(['add', '.'], ws);
    await execGit(['commit', '-m', 'base commit'], ws);

    await execGit(['checkout', '-b', 'feat/manifest-test'], ws);
    await fs.writeFile(path.join(classesDir, 'AddedService.cls'), 'public class AddedService {}', 'utf-8');
    await fs.rm(path.join(classesDir, 'ToDelete.cls'));
    await execGit(['add', '-A'], ws);
    await execGit(['commit', '-m', 'feature commit'], ws);

    const branchRes = await dispatchSharedHarnessApi(
      'POST',
      '/api/sf/manifest',
      { baseBranch: 'main' },
      ctx
    );

    assert.ok(branchRes);
    assert.equal(branchRes.status, 200);
    assert.equal(branchRes.body.apiVersion, '62.0');
    assert.equal(branchRes.body.includedCount, 1);
    assert.equal(branchRes.body.deletedCount, 1);
    assert.match(branchRes.body.packageXml as string, /<members>AddedService<\/members>/);
    assert.match(branchRes.body.destructiveChangesPostXml as string, /<members>ToDelete<\/members>/);
  });
});
