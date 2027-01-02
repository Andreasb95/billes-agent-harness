import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { dispatchSharedHarnessApi, HarnessApiContext } from '../src/adapters/shared/harnessApiDispatcher';

function makeCtx(workspaceRoot: string): HarnessApiContext {
  return {
    getWorkspaceRoot: () => workspaceRoot,
    getModelOverride: () => undefined,
    setModelOverride: () => {},
  };
}

test('POST /api/sf/soql validates targetOrg, SELECT prefix, and rejects semicolons', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-sf-soql-'));
  const ctx = makeCtx(tmpRoot);
  try {
    // Missing targetOrg
    const missingOrg = await dispatchSharedHarnessApi('POST', '/api/sf/soql', { query: 'SELECT Id FROM Account' }, ctx);
    assert.ok(missingOrg);
    assert.equal(missingOrg.status, 400);

    // Invalid targetOrg
    const badOrg = await dispatchSharedHarnessApi(
      'POST',
      '/api/sf/soql',
      { targetOrg: 'bad org; rm -rf', query: 'SELECT Id FROM Account' },
      ctx
    );
    assert.ok(badOrg);
    assert.equal(badOrg.status, 400);

    // Missing query
    const missingQuery = await dispatchSharedHarnessApi('POST', '/api/sf/soql', { targetOrg: 'dev-sandbox' }, ctx);
    assert.ok(missingQuery);
    assert.equal(missingQuery.status, 400);

    // Non-SELECT query
    const nonSelect = await dispatchSharedHarnessApi(
      'POST',
      '/api/sf/soql',
      { targetOrg: 'dev-sandbox', query: 'DELETE FROM Account' },
      ctx
    );
    assert.ok(nonSelect);
    assert.equal(nonSelect.status, 400);

    // Semicolon (stacked query)
    const stacked = await dispatchSharedHarnessApi(
      'POST',
      '/api/sf/soql',
      { targetOrg: 'dev-sandbox', query: 'SELECT Id FROM Account; SELECT Id FROM Contact' },
      ctx
    );
    assert.ok(stacked);
    assert.equal(stacked.status, 400);

    // Trailing semicolon
    const trailingSemi = await dispatchSharedHarnessApi(
      'POST',
      '/api/sf/soql',
      { targetOrg: 'dev-sandbox', query: 'select Id from Account;' },
      ctx
    );
    assert.ok(trailingSemi);
    assert.equal(trailingSemi.status, 400);
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('POST /api/sf/describe validates targetOrg, sobject, and offset', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-sf-describe-'));
  const ctx = makeCtx(tmpRoot);
  try {
    // Missing targetOrg
    const missingOrg = await dispatchSharedHarnessApi('POST', '/api/sf/describe', { sobject: 'Account' }, ctx);
    assert.ok(missingOrg);
    assert.equal(missingOrg.status, 400);

    // Invalid targetOrg
    const badOrg = await dispatchSharedHarnessApi(
      'POST',
      '/api/sf/describe',
      { targetOrg: 'org with spaces', sobject: 'Account' },
      ctx
    );
    assert.ok(badOrg);
    assert.equal(badOrg.status, 400);

    // Missing sobject
    const missingObj = await dispatchSharedHarnessApi('POST', '/api/sf/describe', { targetOrg: 'dev-sandbox' }, ctx);
    assert.ok(missingObj);
    assert.equal(missingObj.status, 400);

    // Invalid sobject (starts with digit / special chars / too long)
    for (const badSobject of ['123Account', 'Account;DROP', 'My-Object__c', 'A'.repeat(82)]) {
      const res = await dispatchSharedHarnessApi(
        'POST',
        '/api/sf/describe',
        { targetOrg: 'dev-sandbox', sobject: badSobject },
        ctx
      );
      assert.ok(res);
      assert.equal(res.status, 400, `Expected 400 for invalid sobject "${badSobject}"`);
    }

    // Invalid offset
    const badOffset = await dispatchSharedHarnessApi(
      'POST',
      '/api/sf/describe',
      { targetOrg: 'dev-sandbox', sobject: 'Account', offset: -5 },
      ctx
    );
    assert.ok(badOffset);
    assert.equal(badOffset.status, 400);
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('GET /api/sf/logs validates targetOrg, logId, and number', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-sf-logs-'));
  const ctx = makeCtx(tmpRoot);
  try {
    // Missing targetOrg
    const missingOrg = await dispatchSharedHarnessApi('GET', '/api/sf/logs', {}, ctx);
    assert.ok(missingOrg);
    assert.equal(missingOrg.status, 400);

    // Invalid targetOrg
    const badOrg = await dispatchSharedHarnessApi('GET', '/api/sf/logs?targetOrg=bad%20org', {}, ctx);
    assert.ok(badOrg);
    assert.equal(badOrg.status, 400);

    // Invalid logId
    for (const badLogId of ['001000000000000AAA', '07Lshort', '07L1234567890123456789']) {
      const res = await dispatchSharedHarnessApi(
        'GET',
        `/api/sf/logs?targetOrg=dev-sandbox&logId=${encodeURIComponent(badLogId)}`,
        {},
        ctx
      );
      assert.ok(res);
      assert.equal(res.status, 400, `Expected 400 for invalid logId "${badLogId}"`);
    }

    // Invalid number (out of 1..10 range or non-integer)
    for (const badNum of ['0', '11', '-1', 'abc', '2.5']) {
      const res = await dispatchSharedHarnessApi(
        'GET',
        `/api/sf/logs?targetOrg=dev-sandbox&number=${encodeURIComponent(badNum)}`,
        {},
        ctx
      );
      assert.ok(res);
      assert.equal(res.status, 400, `Expected 400 for invalid number "${badNum}"`);
    }
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('GET /api/sf/metadata validates targetOrg and metadataType', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-sf-metadata-'));
  const ctx = makeCtx(tmpRoot);
  try {
    // Missing targetOrg
    const missingOrg = await dispatchSharedHarnessApi('GET', '/api/sf/metadata?metadataType=ApexClass', {}, ctx);
    assert.ok(missingOrg);
    assert.equal(missingOrg.status, 400);

    // Missing metadataType
    const missingType = await dispatchSharedHarnessApi('GET', '/api/sf/metadata?targetOrg=dev-sandbox', {}, ctx);
    assert.ok(missingType);
    assert.equal(missingType.status, 400);

    // Invalid metadataType
    for (const badType of ['A', '123ApexClass', 'Apex*', 'Apex Class']) {
      const res = await dispatchSharedHarnessApi(
        'GET',
        `/api/sf/metadata?targetOrg=dev-sandbox&metadataType=${encodeURIComponent(badType)}`,
        {},
        ctx
      );
      assert.ok(res);
      assert.equal(res.status, 400, `Expected 400 for invalid metadataType "${badType}"`);
    }
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('GET /api/sf/sobjects validates targetOrg and scope', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-sf-sobjects-'));
  const ctx = makeCtx(tmpRoot);
  try {
    // Missing targetOrg
    const missingOrg = await dispatchSharedHarnessApi('GET', '/api/sf/sobjects', {}, ctx);
    assert.ok(missingOrg);
    assert.equal(missingOrg.status, 400);

    // Invalid targetOrg
    const badOrg = await dispatchSharedHarnessApi('GET', '/api/sf/sobjects?targetOrg=bad!org', {}, ctx);
    assert.ok(badOrg);
    assert.equal(badOrg.status, 400);

    // Invalid scope
    for (const badScope of ['invalid', 'tooling', 'metadata']) {
      const res = await dispatchSharedHarnessApi(
        'GET',
        `/api/sf/sobjects?targetOrg=dev-sandbox&scope=${encodeURIComponent(badScope)}`,
        {},
        ctx
      );
      assert.ok(res);
      assert.equal(res.status, 400, `Expected 400 for invalid scope "${badScope}"`);
    }
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('GET /api/flows returns flows alongside workspace flow-load diagnostics', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-flows-diag-'));
  const ctx = makeCtx(tmpRoot);
  try {
    // Clean workspace: diagnostics should be an empty array
    const cleanRes = await dispatchSharedHarnessApi('GET', '/api/flows', {}, ctx);
    assert.ok(cleanRes);
    assert.equal(cleanRes.status, 200);
    assert.ok(Array.isArray(cleanRes.body.flows));
    assert.ok((cleanRes.body.flows as unknown[]).length > 0);
    assert.ok(Array.isArray(cleanRes.body.diagnostics));
    assert.equal((cleanRes.body.diagnostics as unknown[]).length, 0);

    // Seed an invalid declarative flow JSON under .harness/flows/
    const flowsDir = path.join(tmpRoot, '.harness', 'flows');
    await fs.mkdir(flowsDir, { recursive: true });
    await fs.writeFile(
      path.join(flowsDir, 'broken-flow.json'),
      JSON.stringify({ id: 'broken-flow' }), // missing required name & description
      'utf8'
    );

    const diagRes = await dispatchSharedHarnessApi('GET', '/api/flows', {}, ctx);
    assert.ok(diagRes);
    assert.equal(diagRes.status, 200);
    assert.ok(Array.isArray(diagRes.body.flows));
    const diagnostics = diagRes.body.diagnostics as Array<{
      filePath?: string;
      severity?: string;
      code?: string;
      message?: string;
    }>;
    assert.ok(Array.isArray(diagnostics));
    assert.equal(diagnostics.length, 1);
    assert.equal(diagnostics[0].severity, 'error');
    assert.equal(diagnostics[0].code, 'missing_metadata');
    assert.ok(String(diagnostics[0].filePath ?? '').endsWith('broken-flow.json'));
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
