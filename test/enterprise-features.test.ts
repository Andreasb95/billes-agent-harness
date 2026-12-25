import assert from 'node:assert/strict';
import * as fsSync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import test, { after } from 'node:test';

const TEST_SPECS_ROOT = fsSync.mkdtempSync(path.join(os.tmpdir(), 'billes-ent-specs-'));
const PREV_SPECS_ROOT = process.env.BILLES_SPECS_ROOT;
process.env.BILLES_SPECS_ROOT = TEST_SPECS_ROOT;
after(() => {
  if (PREV_SPECS_ROOT === undefined) delete process.env.BILLES_SPECS_ROOT;
  else process.env.BILLES_SPECS_ROOT = PREV_SPECS_ROOT;
  fsSync.rmSync(TEST_SPECS_ROOT, { recursive: true, force: true });
});
import {
  computeBlastRadius,
  buildLocalDependencyGraph,
  formatBlastRadiusForPrompt,
  resolveTargetedTestClasses,
} from '../src/core/dependencyGraph';
import {
  findCheckpointForTarget,
  listStepCheckpoints,
  restoreStepCheckpoint,
  saveStepCheckpoint,
} from '../src/core/checkpointStore';
import { applyResumeTargetToSession } from '../src/core/stages/pipelineHelpers';
import { createRollbackSnapshot, listRollbackSnapshots } from '../src/core/rollbackSnapshot';
import { buildPrHandoffPack, detectPostDeployFlags, savePrHandoffPack } from '../src/core/prHandoffPack';
import { runSkillEvalGate } from '../src/core/skillEvalGate';
import { applyImprovementProposal } from '../src/core/skillApplier';
import { addImprovementProposals, updateImprovementProposalEvalGate } from '../src/core/improvementStore';
import type { SpecSession } from '../src/core/specStore';

async function withTempDir(fn: (dir: string) => Promise<void>) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-ent-test-'));
  try {
    await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

test('dependencyGraph builds local metadata graph, computes blast radius, and resolves RunSpecifiedTests', async () => {
  await withTempDir(async (ws) => {
    await fs.writeFile(
      path.join(ws, 'sfdx-project.json'),
      JSON.stringify({ packageDirectories: [{ path: 'force-app', default: true }], sourceApiVersion: '62.0' })
    );
    const clsDir = path.join(ws, 'force-app/main/default/classes');
    const trgDir = path.join(ws, 'force-app/main/default/triggers');
    const flowDir = path.join(ws, 'force-app/main/default/flows');
    const lwcDir = path.join(ws, 'force-app/main/default/lwc/accountCard');
    await fs.mkdir(clsDir, { recursive: true });
    await fs.mkdir(trgDir, { recursive: true });
    await fs.mkdir(flowDir, { recursive: true });
    await fs.mkdir(lwcDir, { recursive: true });

    await fs.writeFile(
      path.join(clsDir, 'AccountService.cls'),
      'public with sharing class AccountService { public static void sync(List<Account> accs) {} }'
    );
    await fs.writeFile(
      path.join(clsDir, 'AccountServiceTest.cls'),
      '@IsTest private class AccountServiceTest { @IsTest static void testSync() { AccountService.sync(new List<Account>()); } }'
    );
    await fs.writeFile(
      path.join(trgDir, 'AccountTrigger.trigger'),
      'trigger AccountTrigger on Account (before insert) { AccountService.sync(Trigger.new); }'
    );
    await fs.writeFile(
      path.join(flowDir, 'Account_Sync.flow-meta.xml'),
      '<Flow><actionName>AccountService</actionName><object>Account</object></Flow>'
    );
    await fs.writeFile(
      path.join(lwcDir, 'accountCard.js'),
      "import sync from '@salesforce/apex/AccountService.sync';\nimport NAME from '@salesforce/schema/Account.Name';"
    );

    const graph = await buildLocalDependencyGraph(ws);
    const blast = computeBlastRadius(graph, ['AccountService']);

    assert.ok(blast.callers.includes('AccountTrigger'));
    assert.ok(blast.callers.includes('Account_Sync'));
    assert.ok(blast.callers.includes('accountCard'));
    assert.ok(blast.impactedTestClasses.includes('AccountServiceTest'));
    assert.ok(blast.impactedTriggers.includes('AccountTrigger'));
    assert.ok(blast.impactedFlows.includes('Account_Sync'));
    assert.match(formatBlastRadiusForPrompt(blast), /AccountServiceTest/);

    const targetedTests = await resolveTargetedTestClasses(ws, ['force-app/main/default/classes/AccountService.cls']);
    assert.deepEqual(targetedTests, ['AccountServiceTest']);
  });
});

test('dependencyGraph single-pass token scan detects class calls, test edges, and custom/standard SObjects', async () => {
  await withTempDir(async (ws) => {
    await fs.writeFile(
      path.join(ws, 'sfdx-project.json'),
      JSON.stringify({ packageDirectories: [{ path: 'force-app', default: true }], sourceApiVersion: '62.0' })
    );
    const clsDir = path.join(ws, 'force-app/main/default/classes');
    await fs.mkdir(clsDir, { recursive: true });
    await fs.writeFile(
      path.join(clsDir, 'InvoiceHelper.cls'),
      'public with sharing class InvoiceHelper { public static void calc(List<Invoice__c> items) {} }'
    );
    await fs.writeFile(
      path.join(clsDir, 'InvoiceService.cls'),
      'public with sharing class InvoiceService { public static void run(Account a) { InvoiceHelper.calc(new List<Invoice__c>()); } }'
    );
    await fs.writeFile(
      path.join(clsDir, 'InvoiceServiceTest.cls'),
      '@IsTest private class InvoiceServiceTest { @IsTest static void testRun() { InvoiceService.run(new Account()); } }'
    );

    const graph = await buildLocalDependencyGraph(ws);
    assert.ok(
      graph.edges.some(
        (e) => e.from === 'ApexClass:InvoiceService' && e.to === 'ApexClass:InvoiceHelper' && e.kind === 'calls'
      )
    );
    assert.ok(
      graph.edges.some(
        (e) => e.from === 'ApexClass:InvoiceServiceTest' && e.to === 'ApexClass:InvoiceService' && e.kind === 'tests'
      )
    );
    assert.ok(
      graph.edges.some(
        (e) => e.from === 'ApexClass:InvoiceService' && e.to === 'SObject:Invoice__c' && e.kind === 'references-object'
      )
    );
    assert.ok(
      graph.edges.some(
        (e) => e.from === 'ApexClass:InvoiceService' && e.to === 'SObject:Account' && e.kind === 'references-object'
      )
    );
  });
});

test('checkpointStore saves per-WorkPackage snapshots and restores workspace files on time-travel resume', async () => {
  await withTempDir(async (ws) => {
    const fileRel = 'force-app/main/default/classes/OrderHelper.cls';
    const full = path.join(ws, fileRel);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, 'public with sharing class OrderHelper { /* v1 */ }', 'utf-8');

    const session: SpecSession = {
      id: 'spec-time-travel',
      featureTitle: 'Order Helper',
      featureRequest: 'Update OrderHelper',
      attachedFiles: [],
      status: 'open',
      currentStage: 'development-and-test',
      createdFiles: [fileRel],
      transcript: '',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const cp = await saveStepCheckpoint(ws, session, {
      stage: 'development-and-test',
      role: 'developer',
      packageId: 'dev-1',
      label: 'Developer dev-1',
    });
    assert.equal(cp.packageId, 'dev-1');
    assert.equal(cp.checkpointId, '001-dev-1');

    // Mutate file after checkpoint and verify sequential checkpoint numbering
    await fs.writeFile(full, 'public with sharing class OrderHelper { /* broken v2 */ }', 'utf-8');
    const cp2 = await saveStepCheckpoint(ws, session, {
      stage: 'development-and-test',
      role: 'developer',
      packageId: 'dev-2',
      label: 'Developer dev-2',
    });
    assert.equal(cp2.checkpointId, '002-dev-2');

    const checkpoints = await listStepCheckpoints(ws, session.id);
    assert.equal(checkpoints.length, 2);
    assert.equal(checkpoints[0].checkpointId, '001-dev-1');
    assert.equal(checkpoints[1].checkpointId, '002-dev-2');

    const found = await findCheckpointForTarget(ws, session.id, 'dev-1');
    assert.ok(found);

    const restoredSession = await restoreStepCheckpoint(ws, found!);
    assert.equal(restoredSession.id, 'spec-time-travel');
    const restoredContent = await fs.readFile(full, 'utf-8');
    assert.equal(restoredContent, 'public with sharing class OrderHelper { /* v1 */ }');

    const pkgId = applyResumeTargetToSession(restoredSession, 'dev-1');
    assert.equal(pkgId, 'dev-1');
    assert.equal(restoredSession.currentStage, 'development-and-test');
  });
});

test('rollbackSnapshot stores pre-deploy files and companion meta.xml in .harness/rollback/<runId>', async () => {
  await withTempDir(async (ws) => {
    const clsRel = 'force-app/main/default/classes/BillingSvc.cls';
    const metaRel = `${clsRel}-meta.xml`;
    await fs.mkdir(path.join(ws, 'force-app/main/default/classes'), { recursive: true });
    await fs.writeFile(path.join(ws, clsRel), 'public with sharing class BillingSvc {}', 'utf-8');
    await fs.writeFile(path.join(ws, metaRel), '<ApexClass xmlns="http://soap.sforce.com/2006/04/metadata"><apiVersion>62.0</apiVersion></ApexClass>', 'utf-8');

    const manifest = await createRollbackSnapshot(ws, 'run-rb-1', 'dev-sbx', [clsRel]);
    assert.equal(manifest.runId, 'run-rb-1');
    assert.equal(manifest.files.length, 2);
    assert.ok(manifest.files.every((f) => f.existedBefore && Boolean(f.sha256)));

    const list = await listRollbackSnapshots(ws);
    assert.equal(list.length, 1);
    assert.equal(list[0].targetOrg, 'dev-sbx');
  });
});

test('prHandoffPack builds enterprise PR/Copado review pack with AC checklist, 0Af ID, drift, quality, and flags', async () => {
  await withTempDir(async (ws) => {
    const session: SpecSession = {
      id: 'spec-pr-pack',
      featureTitle: 'Account Tier Sync',
      featureRequest: 'Sync account tier',
      attachedFiles: [],
      status: 'open',
      currentStage: 'deploy',
      driftedFiles: ['force-app/main/default/classes/AccountService.cls'],
      validatedDeployJob: {
        jobId: '0Af000000000123AAA',
        targetOrg: 'qa-sbx',
        filesHash: 'abc123def456',
        validatedAt: '2026-12-20T10:00:00.000Z',
      },
      testerReports: [
        {
          packageId: 'test-1',
          passed: true,
          testsSummary: '4/4 passed, 94% coverage',
          testClassesCreatedOrUpdated: ['AccountServiceTest'],
          defectsForDeveloper: [],
          acceptanceCriteriaCoverage: [
            {
              criterion: 'Sync tier when Revenue > 1M',
              coveredByTests: ['AccountServiceTest.testHighRevenueTier'],
              status: 'covered',
            },
          ],
        },
      ],
      qualityResults: [
        {
          id: 'pmd',
          name: 'PMD',
          preset: 'sf-pmd',
          status: 'passed',
          summary: '0 violations',
        },
      ],
      reviewVerdict: {
        approved: true,
        summary: 'Looks great',
        issues: [],
      },
      transcript: '',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const brief = {
      featureTitle: 'Account Tier Sync',
      businessSummary: 'Automatically sets account tier.',
      userStory: 'As a sales ops user, I want tiers synced.',
      acceptanceCriteria: ['Sync tier when Revenue > 1M', 'Log audit record'],
      functionalRequirements: [],
      nonFunctionalRequirements: [],
      affectedDomains: ['apex' as const],
      architectPrompt: 'Update AccountService',
      openQuestions: [],
    };

    const modified = [
      'force-app/main/default/classes/AccountService.cls',
      'force-app/main/default/permissionsets/Account_Tier_Admin.permissionset-meta.xml',
      'force-app/main/default/flows/Account_Tier.flow-meta.xml',
    ];

    const pack = buildPrHandoffPack(session, brief, modified, ['force-app/main/default/classes/OldHelper.cls']);
    assert.match(pack.markdown, /- \[x\] Sync tier when Revenue > 1M/);
    assert.match(pack.markdown, /- \[ \] Log audit record/);
    assert.match(pack.markdown, /0Af000000000123AAA/);
    assert.match(pack.markdown, /AccountService\.cls.*SHA-256/);
    assert.match(pack.markdown, /PMD.*PASSED/);
    assert.equal(pack.postDeployFlags.length, 3);
    assert.equal(detectPostDeployFlags(modified).length, 2);

    const saved = await savePrHandoffPack(ws, session.id, pack);
    const disk = await fs.readFile(saved, 'utf-8');
    assert.ok(disk.includes('Account Tier Sync'));
  });
});

test('skillEvalGate runs baseline vs candidate eval comparison and persists evalGateResult', async () => {
  await withTempDir(async (ws) => {
    const [proposal] = await addImprovementProposals(ws, [
      {
        title: 'Enforce Trigger Handler Pattern',
        summary: 'Always use one trigger per object with a handler class.',
        targetType: 'skill',
        targetName: 'trigger-handler-one-per-object',
        skillAction: 'create',
        source: { runId: 'run-1', flowType: 'SDD', featureTitle: 'Account Trigger' },
        problemDescription: 'Logic placed in trigger body.',
        proposedChange: 'Always delegate trigger logic to a handler class.',
        frictionMoments: [],
        priority: 'high',
      },
    ]);

    const diff = await runSkillEvalGate(ws, proposal, {
      scenarioId: 'trigger-handler-one-per-object',
      completionDriverFactory: () => async () => {
        throw new Error('offline stub');
      },
    });

    assert.equal(diff.proposalId, proposal.id);
    assert.equal(diff.scenarioId, 'trigger-handler-one-per-object');
    assert.equal(typeof diff.baseline.score, 'number');
    assert.equal(typeof diff.candidate.score, 'number');

    const updated = await updateImprovementProposalEvalGate(ws, proposal.id, diff);
    assert.ok(updated?.evalGateResult);
    assert.equal(updated?.evalGateResult?.scenarioId, 'trigger-handler-one-per-object');
  });
});

test('applyImprovementProposal routes agent-prompt proposals to .agent/roles/<role>.md', async () => {
  await withTempDir(async (ws) => {
    const [proposal] = await addImprovementProposals(ws, [
      {
        title: 'Architect must verify test classes in allowedFiles',
        summary: 'Ensure Solution Architect includes impacted test classes.',
        targetType: 'agent-prompt',
        targetName: 'architect',
        source: { runId: 'run-2', flowType: 'SDD', featureTitle: 'Account Sync' },
        problemDescription: 'Architect omitted existing test classes.',
        proposedChange: '## Learned Rule: Always include impacted *Test.cls files in allowedFiles.',
        frictionMoments: [],
        priority: 'high',
      },
    ]);

    const applied = await applyImprovementProposal(ws, proposal);
    assert.equal(applied.skillName, 'architect');
    assert.equal(applied.relativePath, '.agent/roles/architect.md');
    const content = await fs.readFile(applied.filePath, 'utf-8');
    assert.match(content, /Always include impacted \*Test\.cls files in allowedFiles/);
  });
});
