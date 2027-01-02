import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { BUILD_ON_THE_GO_POLICY, ROLE_POLICIES, isToolAllowed } from '../src/config/agentPolicies.ts';
import {
  buildRetrieveMetadataArgs,
  compressApexDebugLog,
  createSfCliTool,
  validateMetadataSpecs,
} from '../src/tools/sfCliTool.ts';

test('compressApexDebugLog extracts critical error/debug/limit lines and drops verbose noise', () => {
  const rawLog = [
    '61.0 APEX_CODE,FINEST;APEX_PROFILING,INFO;DB,INFO',
    '14:23:01.001 (1000)|EXECUTION_STARTED',
    '14:23:01.002 (2000)|CODE_UNIT_STARTED|[EXTERNAL]|01p000000000001|AccountService.updateTier',
    '14:23:01.003 (3000)|METHOD_ENTRY|[10]|01p000000000001|AccountService.updateTier(List<Account>)',
    '14:23:01.004 (4000)|VARIABLE_ASSIGNMENT|[12]|acc|{"Name":"Acme"}',
    '14:23:01.005 (5000)|STATEMENT_EXECUTE|[14]',
    '14:23:01.006 (6000)|HEAP_ALLOCATE|[14]|Bytes:32',
    '14:23:01.010 (10000)|SOQL_EXECUTE_BEGIN|[15]|Aggregations:0|SELECT Id, AnnualRevenue FROM Account',
    '14:23:01.020 (20000)|USER_DEBUG|[18]|DEBUG|Evaluating tier for Acme',
    '14:23:01.030 (30000)|DML_BEGIN|[22]|Op:Update|Type:Account|Rows:1',
    '14:23:01.040 (40000)|VALIDATION_FAIL|[22]|Account.Tier_Required: Tier is required',
    '14:23:01.045 (45000)|FLOW_ELEMENT_ERROR|Update_Account_Tier|FIELD_CUSTOM_VALIDATION_EXCEPTION',
    '14:23:01.050 (50000)|EXCEPTION_THROWN|[22]|System.DmlException: Update failed.',
    '14:23:01.055 (55000)|FATAL_ERROR|System.DmlException: Update failed. First exception on row 0',
    'Class.AccountService.updateTier: line 22, column 1',
    '14:23:01.060 (60000)|CUMULATIVE_LIMIT_USAGE',
    '14:23:01.061 (61000)|LIMIT_USAGE_FOR_NS|(default)|',
    '  Number of SOQL queries: 1 out of 100',
    '  Number of DML statements: 1 out of 150',
    '14:23:01.062 (62000)|CUMULATIVE_LIMIT_USAGE_END',
    '14:23:01.063 (63000)|EXECUTION_FINISHED',
  ].join('\n');

  const compressed = compressApexDebugLog(rawLog);

  // Important lines preserved
  assert.match(compressed, /SOQL_EXECUTE_BEGIN/);
  assert.match(compressed, /USER_DEBUG\|\[18\]\|DEBUG\|Evaluating tier for Acme/);
  assert.match(compressed, /DML_BEGIN\|\[22\]\|Op:Update/);
  assert.match(compressed, /VALIDATION_FAIL/);
  assert.match(compressed, /FLOW_ELEMENT_ERROR/);
  assert.match(compressed, /EXCEPTION_THROWN/);
  assert.match(compressed, /FATAL_ERROR/);
  assert.match(compressed, /Class\.AccountService\.updateTier: line 22, column 1/);
  assert.match(compressed, /LIMIT_USAGE_FOR_NS/);
  assert.match(compressed, /Number of SOQL queries: 1 out of 100/);

  // Verbose noise dropped
  assert.doesNotMatch(compressed, /VARIABLE_ASSIGNMENT/);
  assert.doesNotMatch(compressed, /STATEMENT_EXECUTE/);
  assert.doesNotMatch(compressed, /METHOD_ENTRY/);
  assert.doesNotMatch(compressed, /HEAP_ALLOCATE/);
  assert.doesNotMatch(compressed, /CODE_UNIT_STARTED/);
  assert.doesNotMatch(compressed, /EXECUTION_FINISHED/);

  // Empty log returns empty string
  assert.equal(compressApexDebugLog('   \n  '), '');
});

test('compressApexDebugLog caps cleanly at maxLines while preserving tail errors and limits', () => {
  const manyDebugLines = Array.from(
    { length: 200 },
    (_, i) => `14:23:01.${String(i).padStart(3, '0')} (${i})|USER_DEBUG|[${i}]|DEBUG|Msg ${i}`
  );
  manyDebugLines.push('14:23:02.000 (999999)|FATAL_ERROR|System.LimitException: Too many SOQL queries: 101');
  manyDebugLines.push('14:23:02.001 (999999)|LIMIT_USAGE_FOR_NS|(default)|');
  manyDebugLines.push('  Number of SOQL queries: 101 out of 100');

  const compressed = compressApexDebugLog(manyDebugLines.join('\n'), 20);
  const outputLines = compressed.split('\n');
  assert.ok(outputLines.length <= 20, `Expected <= 20 lines, got ${outputLines.length}`);
  assert.match(compressed, /omitted/);
  assert.match(compressed, /FATAL_ERROR/);
  assert.match(compressed, /LIMIT_USAGE_FOR_NS/);
});

test('retrieve metadataSpecs rejects wildcards and >20 specs, and accepts valid Type:Member specs', async () => {
  // Valid specs
  const validSpecs = ['ApexClass:AccountService', 'CustomField:Account.Tier__c'];
  assert.deepEqual(validateMetadataSpecs(validSpecs), validSpecs);
  assert.deepEqual(buildRetrieveMetadataArgs(['ApexClass:AccountService']), [
    '--metadata',
    'ApexClass:AccountService',
  ]);

  const tool = createSfCliTool(process.cwd(), ['retrieve'], { defaultOrg: 'dev-sandbox' });

  // Reject wildcard *
  await assert.rejects(
    () =>
      tool.execute({
        operation: 'retrieve',
        targetOrg: 'dev-sandbox',
        metadataSpecs: ['ApexClass:*'],
      }),
    /RETRIEVE BLOCKED.*Invalid metadataSpec/
  );

  // Reject invalid characters / missing member
  await assert.rejects(
    () =>
      tool.execute({
        operation: 'retrieve',
        targetOrg: 'dev-sandbox',
        metadataSpecs: ['ApexClass'],
      }),
    /RETRIEVE BLOCKED.*Invalid metadataSpec/
  );

  // Reject >20 specs
  const tooMany = Array.from({ length: 21 }, (_, i) => `ApexClass:Class${i}`);
  await assert.rejects(
    () =>
      tool.execute({
        operation: 'retrieve',
        targetOrg: 'dev-sandbox',
        metadataSpecs: tooMany,
      }),
    /RETRIEVE BLOCKED.*at most 20/
  );

  // Reject combining metadataSpecs with sourceDir
  await assert.rejects(
    () =>
      tool.execute({
        operation: 'retrieve',
        targetOrg: 'dev-sandbox',
        sourceDir: 'force-app/main/default/classes/AccountService.cls',
        metadataSpecs: ['ApexClass:AccountService'],
      }),
    /Cannot combine metadataSpecs with sourceDir/
  );
});

test('apex_run blocks production org aliases and empty apexCode', async () => {
  const tool = createSfCliTool(process.cwd(), ['apex_run']);

  await assert.rejects(
    () =>
      tool.execute({
        operation: 'apex_run',
        targetOrg: 'prod',
        apexCode: 'System.debug(1);',
      }),
    /PRODUCTION DEPLOYMENT BLOCKED/
  );

  await assert.rejects(
    () =>
      tool.execute({
        operation: 'apex_run',
        targetOrg: 'production',
        apexCode: 'System.debug(1);',
      }),
    /PRODUCTION DEPLOYMENT BLOCKED/
  );

  await assert.rejects(
    () =>
      tool.execute({
        operation: 'apex_run',
        targetOrg: 'dev-sandbox',
        apexCode: '   ',
      }),
    /requires non-empty apexCode/
  );

  // Denied when role policy does not opt into apex_run
  const readOnlyTool = createSfCliTool(process.cwd(), ['apex_logs']);
  await assert.rejects(
    () =>
      readOnlyTool.execute({
        operation: 'apex_run',
        targetOrg: 'dev-sandbox',
        apexCode: 'System.debug(1);',
      }),
    /OPERATION DENIED/
  );
});

test('list_metadata rejects invalid metadataType strings and apex_logs validates logId', async () => {
  const tool = createSfCliTool(process.cwd(), ['list_metadata', 'apex_logs', 'sobject_list'], {
    defaultOrg: 'dev-sandbox',
  });

  for (const badType of ['', 'ApexClass*', '123Invalid', 'Apex Class', 'Apex;rm -rf /', 'A'.repeat(65)]) {
    await assert.rejects(
      () =>
        tool.execute({
          operation: 'list_metadata',
          targetOrg: 'dev-sandbox',
          metadataType: badType,
        }),
      /Invalid metadataType/
    );
  }

  await assert.rejects(
    () =>
      tool.execute({
        operation: 'apex_logs',
        targetOrg: 'dev-sandbox',
        logId: '001000000000001AAA',
      }),
    /Invalid Apex logId/
  );

  await assert.rejects(
    () =>
      tool.execute({
        operation: 'sobject_list',
        targetOrg: 'dev-sandbox',
        sobject: 'invalid_category',
      }),
    /Invalid sobject category/
  );
});

test('ROLE_POLICIES and BUILD_ON_THE_GO_POLICY grant discovery ops while preserving separation of duties', () => {
  const discoveryOps = ['list_metadata', 'sobject_list', 'apex_logs', 'org_limits'] as const;

  for (const role of ['architect', 'developer', 'tester'] as const) {
    for (const op of discoveryOps) {
      assert.ok(
        ROLE_POLICIES[role].allowedSfOperations.includes(op),
        `Expected ${role} to allow ${op}`
      );
    }
    assert.ok(
      !ROLE_POLICIES[role].allowedSfOperations.includes('apex_run'),
      `Expected ${role} to keep apex_run opt-in`
    );
  }

  for (const op of discoveryOps) {
    assert.ok(
      BUILD_ON_THE_GO_POLICY.allowedSfOperations.includes(op),
      `Expected BUILD_ON_THE_GO_POLICY to allow ${op}`
    );
  }

  // Separation of duties preserved
  assert.equal(isToolAllowed('sf_cli', ROLE_POLICIES.reviewer.allowedTools), false);
  assert.deepEqual(ROLE_POLICIES.reviewer.allowedSfOperations, []);
  assert.equal(isToolAllowed('sf_cli', ROLE_POLICIES['deploy-manager'].allowedTools), false);
  assert.equal(isToolAllowed('sf_deploy', ROLE_POLICIES['deploy-manager'].allowedTools), true);
  assert.deepEqual(ROLE_POLICIES['deploy-manager'].allowedSfOperations, []);
});
