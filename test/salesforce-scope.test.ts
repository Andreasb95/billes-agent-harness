import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { DEFAULT_MODEL_ROUTING_CONFIG } from '../src/config/schemas/modelRoutingConfig';
import { DEFAULT_VALIDATION_CONFIG, HarnessConfigSchema } from '../src/config/schemas/qualityConfig';
import type { ArchitectBrief } from '../src/config/schemas/architectBrief';
import type { SwarmPlan } from '../src/config/schemas/swarmPlan';
import { HeadlessHostAdapter } from '../src/core/headlessHostAdapter';
import { ModelRouter } from '../src/core/modelRouter';
import type { SpecSession } from '../src/core/specStore';
import { evaluateValidationCoverageFailures } from '../src/core/gates/salesforceValidationGate';
import {
  buildSalesforceScopePromptInstruction,
  classifySalesforceScope,
  DECLARATIVE_BLOCK_ERROR_MESSAGE,
  extractApexTestClassNames,
  requiresUnitTests,
  resolveEffectiveDeployTestPlan,
} from '../src/core/salesforceScope';
import { synthesizeTestPackagesFromDeveloperOutput } from '../src/core/stages/coordinatorStage';
import { createDevTestCycleState, runDevTestValidationCycle } from '../src/core/stages/devTestStage';
import type { PipelineContext } from '../src/core/stages/pipelineHelpers';
import { createScopedTools } from '../src/tools/scopedFileTools';
import { requiresUnitTests as reexportedRequiresUnitTests } from '../src/tools/validationScope';

function makeBrief(overrides: Partial<ArchitectBrief> = {}): ArchitectBrief {
  return {
    featureTitle: 'Add Account Priority Field',
    businessSummary: 'Add a custom picklist field and permission set for Account Priority.',
    userStory: 'As a sales rep, I want to set Account Priority on Account records.',
    acceptanceCriteria: ['Field Account.Priority__c exists and is editable via Permission Set'],
    functionalRequirements: ['Create custom field Priority__c on Account', 'Grant FLS in Sales_Ops permission set'],
    nonFunctionalRequirements: [],
    affectedDomains: ['data-model', 'permissions'],
    edgeCases: [],
    assumptions: [],
    openQuestions: [],
    designDecisions: [],
    architectPrompt: 'Create declarative metadata for Account.Priority__c and permission set.',
    ...overrides,
  };
}

function makePlan(overrides: Partial<SwarmPlan> = {}): SwarmPlan {
  return {
    architectureSummary: 'Declarative metadata update for Account field and permission set.',
    complexity: 'low',
    complexityRationale: 'Only declarative metadata.',
    suggestedBranchName: 'feat/account-priority',
    detectedMockingPattern: 'None',
    existingFilesToRetrieve: [],
    openQuestions: [],
    designDecisions: [],
    developerPackages: [
      {
        id: 'wp-meta',
        specialty: 'metadata-config',
        title: 'Account Priority Metadata',
        instructions: 'Create Priority__c field and permission set.',
        requiredSkills: [],
        allowedFiles: [
          'force-app/main/default/objects/Account/fields/Priority__c.field-meta.xml',
          'force-app/main/default/permissionsets/Sales_Ops.permissionset-meta.xml',
        ],
        dependsOn: [],
      },
    ],
    testPackages: [],
    ...overrides,
  };
}

test('classifySalesforceScope classifies declarative, apex, and mixed specs deterministically', () => {
  assert.equal(classifySalesforceScope({ brief: makeBrief() }), 'declarative');
  assert.equal(classifySalesforceScope({ plan: makePlan() }), 'declarative');

  const apexPlan = makePlan({
    developerPackages: [
      {
        id: 'wp-apex',
        specialty: 'apex-backend',
        title: 'Account Service',
        instructions: 'Implement AccountService.cls.',
        requiredSkills: [],
        allowedFiles: [
          'force-app/main/default/classes/AccountService.cls',
          'force-app/main/default/classes/AccountService.cls-meta.xml',
        ],
        dependsOn: [],
      },
    ],
  });
  assert.equal(classifySalesforceScope({ plan: apexPlan }), 'apex');

  const mixedPlan = makePlan({
    developerPackages: [
      ...makePlan().developerPackages,
      ...apexPlan.developerPackages,
    ],
  });
  assert.equal(classifySalesforceScope({ plan: mixedPlan }), 'mixed');

  assert.equal(
    classifySalesforceScope({ requestText: 'Tilføj et nyt felt på Account og opdater et Flow' }),
    'declarative'
  );
  assert.equal(
    classifySalesforceScope({ requestText: 'Create an Apex trigger on Opportunity and a custom field' }),
    'mixed'
  );
});

test('buildSalesforceScopePromptInstruction returns exact prompt fragments', () => {
  assert.equal(
    buildSalesforceScopePromptInstruction('declarative'),
    'Opgaven er rent deklarativ. Opret IKKE Apex testklasser og kør IKKE unit tests. Fokusér udelukkende på valid metadata og ren deployment.'
  );
  assert.equal(
    buildSalesforceScopePromptInstruction('mixed'),
    'Opgaven indeholder både deklarativ metadata og Apex. Skriv KUN unit tests for Apex-koden (klasser/triggers) — ikke for felter, flows eller permission sets.'
  );
  assert.equal(buildSalesforceScopePromptInstruction('apex'), '');
});

test('write_project_file blocks *Test.cls when salesforceScope is declarative and no non-test Apex was written', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-decl-guard-'));
  try {
    const createdFiles = new Set<string>();
    const writtenFiles = new Set<string>();
    const tools = createScopedTools(tmpDir, [], undefined, {
      allowUnrestrictedWorkspaceWrites: true,
      createdFiles,
      writtenFiles,
      salesforceScope: 'declarative',
    });
    const writeTool = tools.find((t) => t.name === 'write_project_file')!;

    // Declarative metadata write succeeds
    const fieldRel = 'force-app/main/default/objects/Account/fields/Priority__c.field-meta.xml';
    await writeTool.execute({
      filePath: fieldRel,
      content: '<?xml version="1.0" encoding="UTF-8"?><CustomField xmlns="http://soap.sforce.com/2006/04/metadata"/>',
    });

    // Attempting to write *Test.cls is blocked before touching disk
    const testRel = 'force-app/main/default/classes/AccountPriorityTest.cls';
    await assert.rejects(
      () =>
        writeTool.execute({
          filePath: testRel,
          content: '@IsTest private class AccountPriorityTest {}',
        }),
      (err: Error) => err.message === DECLARATIVE_BLOCK_ERROR_MESSAGE
    );

    const testExists = await fs
      .stat(path.join(tmpDir, testRel))
      .then(() => true)
      .catch(() => false);
    assert.equal(testExists, false, 'Blocked *Test.cls must not be written to disk');

    // If a non-test Apex class IS written, *Test.cls becomes allowed (post-override consistency)
    const apexRel = 'force-app/main/default/classes/AccountHelper.cls';
    await writeTool.execute({
      filePath: apexRel,
      content: 'public with sharing class AccountHelper {}',
    });
    await writeTool.execute({
      filePath: testRel,
      content: '@IsTest private class AccountPriorityTest {}',
    });
    const testExistsAfterApex = await fs
      .stat(path.join(tmpDir, testRel))
      .then(() => true)
      .catch(() => false);
    assert.equal(testExistsAfterApex, true);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('requiresUnitTests and resolveEffectiveDeployTestPlan enforce truth-source post-override', () => {
  const declarativeFiles = [
    'force-app/main/default/objects/Account/fields/Priority__c.field-meta.xml',
    'force-app/main/default/objects/Custom__c/Custom__c.object-meta.xml',
    'force-app/main/default/flows/Account_Sync.flow-meta.xml',
    'force-app/main/default/permissionsets/Sales_Ops.permissionset-meta.xml',
    'force-app/main/default/layouts/Account-Account Layout.layout-meta.xml',
    'force-app/main/default/tabs/Custom__c.tab-meta.xml',
  ];
  assert.equal(requiresUnitTests(declarativeFiles), false);
  assert.equal(reexportedRequiresUnitTests(declarativeFiles), false);
  assert.deepEqual(resolveEffectiveDeployTestPlan({ changedFiles: declarativeFiles }), {
    requiresTests: false,
    testLevel: 'NoTestRun',
    testClasses: [],
  });

  const mixedWithTests = [
    ...declarativeFiles,
    'force-app/main/default/classes/AccountService.cls',
    'force-app/main/default/classes/AccountServiceTest.cls',
    'force-app/main/default/classes/AccountServiceTest.cls-meta.xml',
  ];
  assert.equal(requiresUnitTests(mixedWithTests), true);
  assert.deepEqual(extractApexTestClassNames(mixedWithTests), ['AccountServiceTest']);
  assert.deepEqual(resolveEffectiveDeployTestPlan({ changedFiles: mixedWithTests }), {
    requiresTests: true,
    testLevel: 'RunSpecifiedTests',
    testClasses: ['AccountServiceTest'],
  });

  const apexWithoutTests = [
    ...declarativeFiles,
    'force-app/main/default/triggers/AccountTrigger.trigger',
  ];
  assert.equal(requiresUnitTests(apexWithoutTests), true);
  assert.deepEqual(resolveEffectiveDeployTestPlan({ changedFiles: apexWithoutTests }), {
    requiresTests: true,
    testLevel: 'RunLocalTests',
    testClasses: [],
  });
});

test('synthesizeTestPackagesFromDeveloperOutput skips declarative-only packages and does not fail coverage with NoTestRun', async () => {
  const plan = makePlan();
  const worked = new Map<string, Set<string>>([
    ['wp-meta', new Set(plan.developerPackages[0].allowedFiles)],
  ]);

  const synthesized = await synthesizeTestPackagesFromDeveloperOutput({
    plan,
    handovers: [],
    workedFilesByPackage: worked,
  });
  assert.equal(synthesized.length, 0, 'Declarative-only packages must not synthesize Apex TestPackages');

  const covFailures = evaluateValidationCoverageFailures([], {
    minCoveragePct: 0,
    requiredApexClasses: [],
    requiredTriggerNames: [],
    testsWereRequested: false,
  });
  assert.deepEqual(covFailures, []);
});

test('E2E scenario: permission set for custom Apex API skips unit tests on existing/irrelevant Apex classes', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-permset-api-e2e-'));
  try {
    // Seed SFDX workspace with custom Apex API class + unrelated Apex classes (none have tests)
    await fs.writeFile(
      path.join(tmpDir, 'sfdx-project.json'),
      JSON.stringify({
        packageDirectories: [{ path: 'force-app', default: true }],
        sourceApiVersion: '62.0',
      })
    );
    const classesDir = path.join(tmpDir, 'force-app', 'main', 'default', 'classes');
    await fs.mkdir(classesDir, { recursive: true });
    await fs.writeFile(
      path.join(classesDir, 'CustomApiController.cls'),
      'public with sharing class CustomApiController { public static List<Account> getAccounts() { return [SELECT Id, Name, Industry FROM Account]; } }'
    );
    await fs.writeFile(
      path.join(classesDir, 'CustomApiController.cls-meta.xml'),
      '<?xml version="1.0" encoding="UTF-8"?><ApexClass xmlns="http://soap.sforce.com/2006/04/metadata"><apiVersion>62.0</apiVersion><status>Active</status></ApexClass>'
    );
    await fs.writeFile(
      path.join(classesDir, 'UnrelatedBillingService.cls'),
      'public with sharing class UnrelatedBillingService { public static void run() {} }'
    );
    await fs.writeFile(
      path.join(classesDir, 'LegacyOrderHelper.cls'),
      'public with sharing class LegacyOrderHelper { public static void help() {} }'
    );

    const requestText =
      'Lav permission sets med de objekt- og felt-adgange der er påkrævet for at kunne bruge vores custom Apex API (CustomApiController).';
    const brief = makeBrief({
      featureTitle: 'Custom Apex API Permission Set',
      businessSummary:
        'Create a Permission Set granting object and field permissions required to invoke CustomApiController (custom Apex API).',
      functionalRequirements: [
        'Create Permission Set Custom_Api_Access with Account object Read and Industry field Read access.',
      ],
      affectedDomains: ['permissions', 'data-model'],
      architectPrompt: 'Create declarative Permission Set Custom_Api_Access for the custom Apex API.',
    });
    const plan = makePlan({
      architectureSummary: 'Declarative Permission Set for custom Apex API access.',
      developerPackages: [
        {
          id: 'wp-permset',
          specialty: 'metadata-config',
          title: 'Custom API Permission Set',
          instructions:
            'Inspect CustomApiController.cls to identify required object/field access, then create Custom_Api_Access.permissionset-meta.xml.',
          requiredSkills: [],
          allowedFiles: [
            'force-app/main/default/permissionsets/Custom_Api_Access.permissionset-meta.xml',
          ],
          dependsOn: [],
        },
      ],
    });

    // 1. Pre-gate classifies all three stages as declarative despite "custom Apex API" mention
    assert.equal(classifySalesforceScope({ requestText }), 'declarative');
    assert.equal(classifySalesforceScope({ requestText, brief }), 'declarative');
    const scope = classifySalesforceScope({ requestText, brief, plan });
    assert.equal(scope, 'declarative');

    let developerCalls = 0;
    let testerCalls = 0;
    let sawDeclarativePrompt = false;
    let guardBlockedTestWrite = false;
    const cycleUpdates: number[] = [];

    const adapter = new HeadlessHostAdapter({
      workspaceRoot: tmpDir,
      completionDriver: async (messages, tools, _tier, meta) => {
        if (meta?.role === 'tester') {
          testerCalls++;
          throw new Error('Tester must NOT be invoked for declarative permission set spec');
        }
        if (meta?.role === 'developer') {
          developerCalls++;
          const sys = messages.find((m) => m.role === 'system')?.content ?? '';
          if (sys.includes(buildSalesforceScopePromptInstruction('declarative'))) {
            sawDeclarativePrompt = true;
          }

          // Simulate Developer reading CustomApiController.cls, trying (and failing) to write a Test.cls,
          // and then writing the PermissionSet XML.
          const readTool = tools.find((t) => t.name === 'read_project_file');
          assert.ok(readTool, 'Developer must have read_project_file tool');
          await readTool.execute({
            filePath: 'force-app/main/default/classes/CustomApiController.cls',
          });

          const writeTool = tools.find((t) => t.name === 'write_project_file')!;
          try {
            await writeTool.execute({
              filePath: 'force-app/main/default/classes/CustomApiControllerTest.cls',
              content: '@IsTest private class CustomApiControllerTest {}',
            });
          } catch (err) {
            if (err instanceof Error && err.message === DECLARATIVE_BLOCK_ERROR_MESSAGE) {
              guardBlockedTestWrite = true;
            }
          }

          await writeTool.execute({
            filePath: 'force-app/main/default/permissionsets/Custom_Api_Access.permissionset-meta.xml',
            content: [
              '<?xml version="1.0" encoding="UTF-8"?>',
              '<PermissionSet xmlns="http://soap.sforce.com/2006/04/metadata">',
              '  <label>Custom API Access</label>',
              '  <objectPermissions>',
              '    <allowRead>true</allowRead>',
              '    <object>Account</object>',
              '  </objectPermissions>',
              '</PermissionSet>',
            ].join('\n'),
          });

          return JSON.stringify({
            packageId: 'wp-permset',
            status: 'completed',
            summary: 'Created Custom_Api_Access permission set for CustomApiController.',
            filesWritten: [
              'force-app/main/default/permissionsets/Custom_Api_Access.permissionset-meta.xml',
            ],
            entryPoints: [],
            mockableCollaborators: [],
            notesForTester: '',
            blockers: [],
          });
        }
        return '{}';
      },
    });
    adapter.onCycleUpdate = (cycle) => cycleUpdates.push(cycle);

    const harnessConfig = HarnessConfigSchema.parse({
      autonomy: { mode: 'spec-to-pr', autoApproveSpec: true, autoApprovePlan: true },
      validation: {
        ...DEFAULT_VALIDATION_CONFIG,
        enforceLocalMetadataPreflight: true,
      },
    });
    const session: SpecSession = {
      id: 'spec-permset-api',
      flowMode: 'sdd',
      featureTitle: brief.featureTitle,
      featureRequest: requestText,
      attachedFiles: [],
      status: 'open',
      currentStage: 'development-and-test',
      salesforceScope: scope,
      brief,
      briefApproved: true,
      plan,
      planApproved: true,
      transcript: '',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const ctx: PipelineContext = {
      adapter,
      session,
      rolePrompts: {
        'business-developer': 'BD',
        architect: 'Arch',
        developer: 'Dev',
        tester: 'Tester',
        reviewer: 'Reviewer',
        'deploy-manager': 'Deploy',
      },
      harnessConfig,
      modelRouter: new ModelRouter(DEFAULT_MODEL_ROUTING_CONFIG),
      skillIndex: '',
      attachedSection: '',
      salesforceScope: scope,
      emitText: () => {},
    };

    const state = createDevTestCycleState(plan, undefined, new Set(), session);
    await runDevTestValidationCycle(ctx, brief, plan, state, 3);

    assert.equal(developerCalls, 1);
    assert.equal(testerCalls, 0, 'Tester swarm must not run for declarative permission set');
    assert.equal(sawDeclarativePrompt, true, 'Declarative prompt instruction must be injected');
    assert.equal(guardBlockedTestWrite, true, 'Write-guard must block *Test.cls on declarative task');
    assert.deepEqual(cycleUpdates, [1], 'Must finish in 1 cycle with no retry/self-healing loop');
    assert.equal(state.testStepStatus, 'skipped');
    assert.equal(session.testStepStatus, 'skipped');
    assert.equal(plan.testPackages.length, 0, 'No irrelevant Apex testPackages synthesized');

    const changedFiles = Array.from(state.createdFiles);
    assert.deepEqual(resolveEffectiveDeployTestPlan({ changedFiles }), {
      requiresTests: false,
      testLevel: 'NoTestRun',
      testClasses: [],
    });
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
