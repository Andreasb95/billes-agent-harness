import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  auditSalesforceBestPractices,
  collectSfdxPackageFiles,
  EVAL_RUBRIC_MAX_WEIGHTS,
} from '../src/evals/evalRunner';
import { EVAL_SCENARIOS } from '../src/evals/scenarios';
import { loadSfdxProjectInfo } from '../src/utils/sfdxProject';

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-sf7-eval-test-'));
  try {
    await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}

async function writeFiles(root: string, files: Record<string, string>): Promise<void> {
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, rel);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, content, 'utf-8');
  }
}

test('EVAL_SCENARIOS contains all 14 enterprise scenarios with unique IDs, valid rubric weights, and valid seed workspaces', async () => {
  assert.equal(EVAL_SCENARIOS.length, 14, 'Expected 14 eval scenarios (8 existing + 6 new enterprise scenarios)');

  const ids = EVAL_SCENARIOS.map((s) => s.id);
  assert.equal(new Set(ids).size, EVAL_SCENARIOS.length, 'Scenario IDs must be unique');

  const expectedNewIds = [
    'lwc-jest-wire-test',
    'cmdt-config-driven-service',
    'async-batch-queueable-finalizer',
    'platform-event-pubsub',
    'fls-sharing-hardening',
    'multi-package-sfdx-feature',
  ];
  for (const id of expectedNewIds) {
    assert.ok(ids.includes(id), `Missing expected enterprise scenario: ${id}`);
  }

  // Verify rubric weights sum cleanly to 100
  const rubricSum =
    EVAL_RUBRIC_MAX_WEIGHTS.pipelineAndReviewPoints +
    EVAL_RUBRIC_MAX_WEIGHTS.metadataPreflightPoints +
    EVAL_RUBRIC_MAX_WEIGHTS.bestPracticesPoints +
    EVAL_RUBRIC_MAX_WEIGHTS.scenarioAssertionsPoints;
  assert.equal(rubricSum, 100, 'Eval rubric max weights must sum to 100');

  // Verify every scenario has valid metadata and parseable sfdx-project.json seed workspace
  for (const scenario of EVAL_SCENARIOS) {
    assert.ok(scenario.title.trim().length > 0, `${scenario.id}: title must be non-empty`);
    assert.ok(scenario.domain.trim().length > 0, `${scenario.id}: domain must be non-empty`);
    assert.ok(scenario.featureRequest.trim().length > 10, `${scenario.id}: featureRequest must be descriptive`);
    assert.ok(scenario.seedFiles['sfdx-project.json'], `${scenario.id}: seedFiles must include sfdx-project.json`);

    await withTempDir(async (tmp) => {
      await writeFiles(tmp, scenario.seedFiles);
      const sfdxInfo = await loadSfdxProjectInfo(tmp);
      assert.equal(sfdxInfo.hasSfdxProjectJson, true, `${scenario.id}: sfdx-project.json must parse cleanly`);
      assert.ok(sfdxInfo.packageDirs.length >= 1, `${scenario.id}: must define at least one package directory`);

      if (scenario.id === 'multi-package-sfdx-feature') {
        assert.deepEqual(sfdxInfo.packageDirs, ['core-pkg', 'sales-pkg']);
      }

      // Calling verifyWorkspace on the unedited seed should run without throwing
      const initialAssertions = await scenario.verifyWorkspace(tmp);
      assert.ok(Array.isArray(initialAssertions) && initialAssertions.length >= 1);
    });
  }
});

test('auditSalesforceBestPractices flags Flow DML/SOQL inside loops and passes bulkified Flows', async () => {
  const dirtyFlowXml = `<?xml version="1.0" encoding="UTF-8"?>
<Flow xmlns="http://soap.sforce.com/2006/04/metadata">
    <apiVersion>62.0</apiVersion>
    <processType>AutoLaunchedFlow</processType>
    <status>Active</status>
    <loops>
        <name>Loop_Accounts</name>
        <nextValueConnector>
            <targetReference>Update_Account_In_Loop</targetReference>
        </nextValueConnector>
    </loops>
    <recordUpdates>
        <name>Update_Account_In_Loop</name>
        <connector>
            <targetReference>Loop_Accounts</targetReference>
        </connector>
    </recordUpdates>
</Flow>`;

  const cleanBulkifiedFlowXml = `<?xml version="1.0" encoding="UTF-8"?>
<Flow xmlns="http://soap.sforce.com/2006/04/metadata">
    <apiVersion>62.0</apiVersion>
    <processType>AutoLaunchedFlow</processType>
    <status>Active</status>
    <loops>
        <name>Loop_Accounts</name>
        <nextValueConnector>
            <targetReference>Assign_Account_Fields</targetReference>
        </nextValueConnector>
        <noMoreValuesConnector>
            <targetReference>Bulk_Update_Accounts</targetReference>
        </noMoreValuesConnector>
    </loops>
    <assignments>
        <name>Assign_Account_Fields</name>
        <connector>
            <targetReference>Loop_Accounts</targetReference>
        </connector>
    </assignments>
    <recordUpdates>
        <name>Bulk_Update_Accounts</name>
    </recordUpdates>
</Flow>`;

  await withTempDir(async (tmp) => {
    const dirtyPath = 'force-app/main/default/flows/Dirty_Loop_Flow.flow-meta.xml';
    const cleanPath = 'force-app/main/default/flows/Clean_Bulk_Flow.flow-meta.xml';
    await writeFiles(tmp, {
      [dirtyPath]: dirtyFlowXml,
      [cleanPath]: cleanBulkifiedFlowXml,
    });

    const dirtyAudit = await auditSalesforceBestPractices(tmp, [dirtyPath]);
    assert.ok(dirtyAudit.points < 25, 'Dirty flow with DML in loop should lose points');
    assert.ok(
      dirtyAudit.findings.some((f) => f.includes('recordUpdates') && f.includes('Loop_Accounts')),
      `Expected loop DML finding, got: ${dirtyAudit.findings.join('; ')}`
    );

    const cleanAudit = await auditSalesforceBestPractices(tmp, [cleanPath]);
    assert.equal(cleanAudit.points, 25, 'Clean bulkified flow should score full 25 best-practice points');
    assert.equal(cleanAudit.findings.length, 0, `Expected zero findings, got: ${cleanAudit.findings.join('; ')}`);
  });
});

test('auditSalesforceBestPractices flags SOQL and DML inside triggers and passes clean logic-less triggers', async () => {
  const dirtyTrigger = `trigger AccountTrigger on Account (after insert, after update) {
    List<Contact> contacts = [SELECT Id, AccountId FROM Contact WHERE AccountId IN :Trigger.new];
    update contacts;
}`;

  const cleanTrigger = `// Never run [SELECT Id FROM Account] or insert/update directly in a trigger
trigger AccountTrigger on Account (before insert, before update, after delete) {
    String note = 'Do not delete or upsert here';
    AccountTriggerHandler.handle(Trigger.new, Trigger.oldMap, Trigger.operationType);
}`;

  await withTempDir(async (tmp) => {
    const dirtyPath = 'force-app/main/default/triggers/DirtyAccountTrigger.trigger';
    const cleanPath = 'force-app/main/default/triggers/CleanAccountTrigger.trigger';
    await writeFiles(tmp, {
      [dirtyPath]: dirtyTrigger,
      [cleanPath]: cleanTrigger,
    });

    const dirtyAudit = await auditSalesforceBestPractices(tmp, [dirtyPath]);
    assert.ok(dirtyAudit.points < 25, 'Trigger with embedded SOQL/DML should lose points');
    assert.ok(
      dirtyAudit.findings.some((f) => f.includes('SOQL query directly inside trigger body')),
      `Expected trigger SOQL finding, got: ${dirtyAudit.findings.join('; ')}`
    );
    assert.ok(
      dirtyAudit.findings.some((f) => f.includes('DML statement directly inside trigger body')),
      `Expected trigger DML finding, got: ${dirtyAudit.findings.join('; ')}`
    );

    const cleanAudit = await auditSalesforceBestPractices(tmp, [cleanPath]);
    assert.equal(cleanAudit.points, 25, 'Clean logic-less trigger should score full 25 best-practice points');
    assert.equal(cleanAudit.findings.length, 0, `Expected zero findings, got: ${cleanAudit.findings.join('; ')}`);
  });
});

test('collectSfdxPackageFiles discovers files across multi-package core-pkg and sales-pkg directories', async () => {
  await withTempDir(async (tmp) => {
    await writeFiles(tmp, {
      'sfdx-project.json': JSON.stringify({
        packageDirectories: [
          { path: 'core-pkg', default: true },
          { path: 'sales-pkg', default: false },
        ],
        sourceApiVersion: '62.0',
      }),
      'core-pkg/main/default/classes/CurrencyFormatter.cls':
        'public with sharing class CurrencyFormatter { public static String fmt(Decimal d) { return String.valueOf(d); } }',
      'core-pkg/main/default/classes/CurrencyFormatter.cls-meta.xml':
        '<?xml version="1.0" encoding="UTF-8"?><ApexClass xmlns="http://soap.sforce.com/2006/04/metadata"><apiVersion>62.0</apiVersion><status>Active</status></ApexClass>',
      'sales-pkg/main/default/classes/QuoteSummaryService.cls':
        'public with sharing class QuoteSummaryService { public static String summarize(Decimal total) { return CurrencyFormatter.fmt(total); } }',
      'sales-pkg/main/default/classes/QuoteSummaryService.cls-meta.xml':
        '<?xml version="1.0" encoding="UTF-8"?><ApexClass xmlns="http://soap.sforce.com/2006/04/metadata"><apiVersion>62.0</apiVersion><status>Active</status></ApexClass>',
      'unrelated-dir/ignored.cls': 'public class Ignored {}',
    });

    const files = await collectSfdxPackageFiles(tmp);
    assert.ok(files.includes('core-pkg/main/default/classes/CurrencyFormatter.cls'));
    assert.ok(files.includes('sales-pkg/main/default/classes/QuoteSummaryService.cls'));
    assert.ok(!files.includes('unrelated-dir/ignored.cls'), 'Should only scan configured SFDX package directories');

    // Also verify fallback to force-app when sfdx-project.json is absent
    await withTempDir(async (fallbackDir) => {
      await writeFiles(fallbackDir, {
        'force-app/main/default/classes/FallbackService.cls': 'public with sharing class FallbackService {}',
      });
      const fallbackFiles = await collectSfdxPackageFiles(fallbackDir);
      assert.deepEqual(fallbackFiles, ['force-app/main/default/classes/FallbackService.cls']);
    });
  });
});

test('multi-package-sfdx-feature verifyWorkspace passes when classes and tests exist in both core-pkg and sales-pkg', async () => {
  const scenario = EVAL_SCENARIOS.find((s) => s.id === 'multi-package-sfdx-feature');
  assert.ok(scenario, 'multi-package-sfdx-feature scenario must exist');

  await withTempDir(async (tmp) => {
    await writeFiles(tmp, {
      ...scenario.seedFiles,
      'core-pkg/main/default/classes/CurrencyFormatter.cls': 'public with sharing class CurrencyFormatter {}',
      'core-pkg/main/default/classes/CurrencyFormatterTest.cls': '@IsTest private class CurrencyFormatterTest {}',
      'sales-pkg/main/default/classes/QuoteSummaryService.cls': 'public with sharing class QuoteSummaryService {}',
      'sales-pkg/main/default/classes/QuoteSummaryServiceTest.cls': '@IsTest private class QuoteSummaryServiceTest {}',
    });

    const results = await scenario.verifyWorkspace(tmp);
    assert.equal(results.length, 2);
    assert.ok(
      results.every((r) => r.passed),
      `Expected all multi-package assertions to pass, got: ${JSON.stringify(results)}`
    );
  });
});
