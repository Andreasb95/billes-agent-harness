import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { ROLE_POLICIES, isToolAllowed, resolveEffectiveTier } from '../src/config/agentPolicies.ts';
import { getUiHtml } from '../src/adapters/ui/uiHtml.ts';
import { UiEvent, WebUiHostAdapter } from '../src/adapters/ui/webUiHostAdapter.ts';
import { runSalesforceSddPipeline } from '../src/core/sfSddOrchestrator.ts';
import { saveSpecSession } from '../src/core/specStore.ts';
import { loadLastWorkspaceRoot, startWebUiServer } from '../src/adapters/ui/webUiServer.ts';
import { buildComparePrUrl, createFeatureBranch, getCurrentBranch } from '../src/tools/gitTools.ts';
import { execGit } from '../src/utils/processRunner.ts';
import { ArchitectBriefSchema } from '../src/config/schemas/architectBrief.ts';
import {
  HarnessConfigSchema,
  SonarQubeToolConfigSchema,
  loadHarnessConfig,
} from '../src/config/schemas/qualityConfig.ts';
import { ReviewVerdictSchema } from '../src/config/schemas/reviewVerdict.ts';
import { SwarmPlanSchema, TestPackage, WorkPackage } from '../src/config/schemas/swarmPlan.ts';
import { TesterReportSchema } from '../src/config/schemas/testerReport.ts';
import { routeFailuresToPackages } from '../src/core/gates/errorRouter.ts';
import { loadRoleReferences } from '../src/core/referenceLoader.ts';
import { discoverSkills, indexRoleSkills, loadSkillContent, preloadRoleSkills } from '../src/core/skillLoader.ts';
import { createSpecId, listSpecSessions, loadSpecSession, saveSpecSession } from '../src/core/specStore.ts';
import { createQualityToolsTool, runConfiguredQualityTool } from '../src/tools/qualityTools.ts';
import { createScopedTools } from '../src/tools/scopedFileTools.ts';
import {
  compressApexTestResult,
  compressDeployValidationResult,
  compressSoqlResult,
  createSfCliTool,
  createSfDeployTool,
  resolveScopedSourceDirs,
} from '../src/tools/sfCliTool.ts';
import { extractJsonString } from '../src/utils/jsonExtractor.ts';
import { toCompactPromptSchemaJson, toSchemaJson } from '../src/utils/processRunner.ts';
import { BudgetExceededError, UsageTracker } from '../src/core/usageTracker.ts';
import { computeContextWindowBreakdown } from '../src/core/contextWindow.ts';
import { wrapToolsWithBudget } from '../src/providers/llmDecorators.ts';
import { createLoadReferenceTool } from '../src/core/referenceLoader.ts';
import { DeveloperHandoverSchema, verifyDeveloperHandover } from '../src/config/schemas/developerHandover.ts';
import { formatDesignDecisionsSection } from '../src/config/schemas/designDecisions.ts';
import { findOwningPackages } from '../src/core/stages/reviewAndDeployStages.ts';
import { createReplayAdapter, createRunRecorder, RunRecording } from '../src/core/runRecorder.ts';
import { getProjectKey, getSpecsDir } from '../src/core/specStore.ts';

test('extractJsonString handles fenced JSON and embedded JSON prose', () => {
  const fenced = 'Here is the plan:\n```json\n{"ok": true}\n```\nDone.';
  assert.equal(extractJsonString(fenced), '{"ok": true}');

  const raw = 'Intro text {"a": 1, "b": {"c": 2}} trailing text';
  assert.equal(extractJsonString(raw), '{"a": 1, "b": {"c": 2}}');
});

test('toSchemaJson generates JSON schemas for refined Zod v4 schemas without throwing', () => {
  const briefJson = toSchemaJson(ArchitectBriefSchema);
  const swarmJson = toSchemaJson(SwarmPlanSchema);
  const testerJson = toSchemaJson(TesterReportSchema);
  const reviewJson = toSchemaJson(ReviewVerdictSchema);

  assert.equal(briefJson.type, 'object');
  assert.equal(swarmJson.type, 'object');
  assert.equal(testerJson.type, 'object');
  assert.equal(reviewJson.type, 'object');
});

test('SwarmPlanSchema validates clean DAG and rejects file conflicts and cycles', () => {
  const validPlan = {
    architectureSummary: 'Account tier service and trigger handler with unit tests.',
    complexity: 'medium',
    complexityRationale: 'Touches service, trigger, and test classes.',
    suggestedBranchName: 'feature/account-tier',
    detectedMockingPattern: 'fflib_ApexMocks',
    existingFilesToRetrieve: ['force-app/main/default/classes/AccountTriggerHandler.cls'],
    developerPackages: [
      {
        id: 'wp-apex-service',
        specialty: 'apex-backend',
        title: 'Implement AccountTierService',
        instructions: 'Create bulkified AccountTierService with sharing.',
        allowedFiles: [
          'force-app/main/default/classes/AccountTierService.cls',
          'force-app/main/default/classes/AccountTierService.cls-meta.xml',
        ],
        dependsOn: [],
      },
      {
        id: 'wp-apex-trigger',
        specialty: 'apex-trigger',
        title: 'Wire AccountTriggerHandler',
        instructions: 'Invoke AccountTierService in before update.',
        allowedFiles: [
          'force-app/main/default/classes/AccountTriggerHandler.cls',
          'force-app/main/default/classes/AccountTriggerHandler.cls-meta.xml',
        ],
        dependsOn: ['wp-apex-service'],
      },
    ],
    testPackages: [
      {
        id: 'tp-account-tier',
        title: 'Unit test AccountTierService and trigger',
        instructions: 'Use fflib_ApexMocks to test positive, negative, and 200-record bulk paths.',
        targetDeveloperPackages: ['wp-apex-service', 'wp-apex-trigger'],
        testClassNames: ['AccountTierServiceTest'],
        allowedFiles: [
          'force-app/main/default/classes/AccountTierServiceTest.cls',
          'force-app/main/default/classes/AccountTierServiceTest.cls-meta.xml',
        ],
      },
    ],
  };

  assert.equal(SwarmPlanSchema.safeParse(validPlan).success, true);

  // Conflict between developer and test package
  const conflictPlan = structuredClone(validPlan);
  conflictPlan.testPackages[0].allowedFiles.push('force-app/main/default/classes/AccountTierService.cls');
  assert.equal(SwarmPlanSchema.safeParse(conflictPlan).success, false);

  // Circular dependency
  const cyclicPlan = structuredClone(validPlan);
  cyclicPlan.developerPackages[0].dependsOn = ['wp-apex-trigger'];
  assert.equal(SwarmPlanSchema.safeParse(cyclicPlan).success, false);

  // Path traversal rejected
  const traversalPlan = structuredClone(validPlan);
  traversalPlan.developerPackages[0].allowedFiles = ['force-app/../secret.txt'];
  assert.equal(SwarmPlanSchema.safeParse(traversalPlan).success, false);
});

test('ReviewVerdictSchema rejects approved=true when critical or major issues exist', () => {
  const invalidVerdict = {
    approved: true,
    simplicityAssessment: 'Too complex.',
    securityAndBulkificationAssessment: 'SOQL inside loop.',
    testAndMockingAssessment: 'Uses real mocking.',
    summary: 'Cannot approve with critical SOQL in loop.',
    issues: [
      {
        severity: 'critical',
        ownerRole: 'developer',
        filePath: 'force-app/main/default/classes/AccountTierService.cls',
        description: 'SOQL query inside for loop.',
        recommendation: 'Move SOQL query outside the loop and map by AccountId.',
      },
    ],
  };

  assert.equal(ReviewVerdictSchema.safeParse(invalidVerdict).success, false);

  const validApproved = {
    ...invalidVerdict,
    issues: [
      {
        severity: 'minor',
        ownerRole: 'tester',
        filePath: 'force-app/main/default/classes/AccountTierServiceTest.cls',
        description: 'Consider adding clearer assertion message.',
        recommendation: 'Add message argument to Assert.areEqual.',
      },
    ],
  };
  assert.equal(ReviewVerdictSchema.safeParse(validApproved).success, true);
});

test('ROLE_POLICIES enforces strict separation of duties', () => {
  // Only deploy-manager can use sf_deploy
  assert.equal(isToolAllowed('sf_deploy', ROLE_POLICIES['deploy-manager'].allowedTools), true);
  assert.equal(isToolAllowed('sf_deploy', ROLE_POLICIES.developer.allowedTools), false);
  assert.equal(isToolAllowed('sf_deploy', ROLE_POLICIES.tester.allowedTools), false);
  assert.equal(isToolAllowed('sf_deploy', ROLE_POLICIES.architect.allowedTools), false);
  assert.equal(isToolAllowed('sf_deploy', ROLE_POLICIES.reviewer.allowedTools), false);

  // Reviewer cannot write files
  assert.equal(isToolAllowed('write_project_file', ROLE_POLICIES.reviewer.allowedTools), false);

  // Developer vs Tester SF CLI operation segregation
  assert.ok(ROLE_POLICIES.developer.allowedSfOperations.includes('retrieve'));
  assert.ok(ROLE_POLICIES.developer.allowedSfOperations.includes('validate'));
  assert.ok(!ROLE_POLICIES.developer.allowedSfOperations.includes('run_apex_tests'));

  assert.ok(ROLE_POLICIES.tester.allowedSfOperations.includes('retrieve'));
  assert.ok(ROLE_POLICIES.tester.allowedSfOperations.includes('validate_with_tests'));
  assert.ok(ROLE_POLICIES.tester.allowedSfOperations.includes('run_apex_tests'));
});

test('shared-sandbox is configured as an agent reference rather than a skill', async () => {
  for (const role of ['architect', 'developer', 'tester'] as const) {
    assert.ok(ROLE_POLICIES[role].references.includes('shared-sandbox'));
    assert.ok(!ROLE_POLICIES[role].requiredSkills.includes('shared-sandbox'));
    assert.ok(!ROLE_POLICIES[role].allowedOptionalSkills.includes('shared-sandbox'));
  }

  const refBlock = await loadRoleReferences(process.cwd(), ['shared-sandbox']);
  assert.match(refBlock, /## Reference Knowledge/);
  assert.match(refBlock, /Shared Development Sandbox Reference/);
});

test('scopedFileTools enforces allowedFiles and shared sandbox retrieve-before-edit guard', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-sdd-test-'));
  try {
    const existingRel = 'force-app/main/default/classes/ExistingService.cls';
    const newRel = 'force-app/main/default/classes/NewService.cls';
    const forbiddenRel = 'force-app/main/default/classes/Other.cls';

    await fs.mkdir(path.dirname(path.join(tmpDir, existingRel)), { recursive: true });
    await fs.writeFile(path.join(tmpDir, existingRel), 'public class ExistingService {}', 'utf-8');

    const retrievedFiles = new Set<string>();
    const tools = createScopedTools(tmpDir, [existingRel, newRel], {
      requireRetrieveBeforeModify: true,
      retrievedFiles,
    });

    const writeTool = tools.find((t) => t.name === 'write_project_file')!;

    // Forbidden file outside allowedFiles is blocked
    await assert.rejects(
      () => writeTool.execute({ filePath: forbiddenRel, content: 'x' }),
      /ACCESS DENIED/
    );

    // Pre-existing file cannot be overwritten before retrieval
    await assert.rejects(
      () => writeTool.execute({ filePath: existingRel, content: 'updated' }),
      /SHARED SANDBOX GUARD/
    );

    // Once marked retrieved, existing file can be updated
    retrievedFiles.add(existingRel);
    const resExisting = await writeTool.execute({ filePath: existingRel, content: 'updated' });
    assert.deepEqual(resExisting, { status: 'written', filePath: existingRel });

    // Brand-new file can be created without prior retrieval
    const resNew = await writeTool.execute({ filePath: newRel, content: 'public class NewService {}' });
    assert.deepEqual(resNew, { status: 'created', filePath: newRel });

    // With allowCreateUnderPrefixes, Developer/Tester can create NEW files under force-app/
    // while pre-existing files outside allowedFiles, reserved files, and non-force-app paths remain blocked
    const createdFiles = new Set<string>();
    const reservedFile = 'force-app/main/default/classes/OtherPackageFile.cls';
    const preExistingOther = 'force-app/main/default/classes/PreExistingOther.cls';
    await fs.writeFile(path.join(tmpDir, preExistingOther), 'public class PreExistingOther {}', 'utf-8');

    const devCreateTools = createScopedTools(
      tmpDir,
      [existingRel],
      { requireRetrieveBeforeModify: true, retrievedFiles },
      {
        allowCreateUnderPrefixes: ['force-app/'],
        reservedFiles: [reservedFile],
        createdFiles,
      }
    );
    const createWriteTool = devCreateTools.find((t) => t.name === 'write_project_file')!;

    const helperRel = 'force-app/main/default/classes/TestDataFactory.cls';
    const resHelper = await createWriteTool.execute({ filePath: helperRel, content: '@IsTest public class TestDataFactory {}' });
    assert.deepEqual(resHelper, { status: 'created', filePath: helperRel });
    assert.ok(createdFiles.has(helperRel));

    // Iterative update to newly created file succeeds
    const resHelperUpdate = await createWriteTool.execute({ filePath: helperRel, content: '@IsTest public class TestDataFactory { /* v2 */ }' });
    assert.deepEqual(resHelperUpdate, { status: 'written', filePath: helperRel });

    // Pre-existing file outside allowedFiles cannot be overwritten
    await assert.rejects(
      () => createWriteTool.execute({ filePath: preExistingOther, content: 'overwrite' }),
      /ACCESS DENIED/
    );

    // Reserved file owned by another package is blocked
    await assert.rejects(
      () => createWriteTool.execute({ filePath: reservedFile, content: 'conflict' }),
      /FILE CONFLICT/
    );

    // New file outside force-app/ is blocked
    await assert.rejects(
      () => createWriteTool.execute({ filePath: 'package.json', content: '{}' }),
      /ACCESS DENIED/
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('routeFailuresToPackages routes compiler errors, Apex test failures, and transitive dependents', () => {
  const devPackages: WorkPackage[] = [
    {
      id: 'wp-service',
      specialty: 'apex-backend',
      title: 'Service',
      instructions: 'Implement service logic.',
      requiredSkills: [],
      allowedFiles: ['force-app/main/default/classes/TierService.cls'],
      dependsOn: [],
    },
    {
      id: 'wp-permset',
      specialty: 'metadata-config',
      title: 'Permission Set',
      instructions: 'Create permset.',
      requiredSkills: [],
      allowedFiles: ['force-app/main/default/permissionsets/TierUser.permissionset-meta.xml'],
      dependsOn: ['wp-service'],
    },
  ];

  const testPackages: TestPackage[] = [
    {
      id: 'tp-service',
      title: 'Service Test',
      instructions: 'Test TierService.',
      targetDeveloperPackages: ['wp-service'],
      testClassNames: ['TierServiceTest'],
      allowedFiles: ['force-app/main/default/classes/TierServiceTest.cls'],
    },
  ];

  const repair = routeFailuresToPackages(
    devPackages,
    testPackages,
    {
      success: false,
      componentFailures: [],
      testFailures: [
        {
          className: 'TierServiceTest',
          methodName: 'testBulkTier',
          message: 'AssertException: Expected Gold',
          stackTrace: 'Class.TierService.assignTier: line 22',
        },
      ],
      coverageWarnings: [],
    },
    []
  );

  assert.deepEqual(
    repair.developerPackagesToRerun.map((p) => p.id),
    ['wp-service', 'wp-permset']
  );
  assert.deepEqual(
    repair.testPackagesToRerun.map((p) => p.id),
    ['tp-service']
  );
});

test('discoverSkills and loadSkillContent support official sf-skills and bundled sub-files', async () => {
  const skills = await discoverSkills(process.cwd());
  const names = new Set(skills.map((s) => s.name));

  for (const expected of [
    'platform-apex-generate',
    'platform-apex-test-generate',
    'automation-flow-generate',
    'experience-lwc-generate',
    'platform-metadata-deploy',
    'flows',
    'triggers',
  ]) {
    assert.ok(names.has(expected), `Expected skill "${expected}" to be discovered`);
  }

  const apexSkill = skills.find((s) => s.name === 'platform-apex-generate')!;
  assert.ok(!apexSkill.description.startsWith('"') && !apexSkill.description.endsWith('"'));

  const testSkillMain = await loadSkillContent(process.cwd(), 'platform-apex-test-generate');
  assert.match(testSkillMain, /## Bundled Skill Files \(load via load_skill with subPath\)/);
  assert.match(testSkillMain, /references\/mocking-patterns\.md/);

  const mockingRef = await loadSkillContent(
    process.cwd(),
    'platform-apex-test-generate',
    'references/mocking-patterns.md'
  );
  assert.ok(mockingRef.length > 50);

  await assert.rejects(
    () => loadSkillContent(process.cwd(), 'platform-apex-test-generate', '../../package.json'),
    /Path traversal is forbidden/
  );
});

test('TesterReportSchema parses acceptanceCriteriaCoverage traceability records', () => {
  const report = {
    packageId: 'tp-account-tier',
    passed: true,
    mockingPatternUsed: 'fflib_ApexMocks',
    testClassesCreatedOrUpdated: ['AccountTierServiceTest'],
    cliValidationExecuted: true,
    testsSummary: 'All 4 test methods passed.',
    acceptanceCriteriaCoverage: [
      {
        criterion: 'Accounts with AnnualRevenue >= 1M get Gold tier',
        coveredByTests: ['AccountTierServiceTest.testAssignsGoldTier'],
        status: 'covered',
      },
    ],
    defectsForDeveloper: [],
  };

  const parsed = TesterReportSchema.safeParse(report);
  assert.equal(parsed.success, true);
  if (parsed.success) {
    assert.equal(parsed.data.acceptanceCriteriaCoverage.length, 1);
    assert.equal(parsed.data.acceptanceCriteriaCoverage[0].status, 'covered');
  }
});

test('HarnessConfigSchema, loadHarnessConfig, and Reviewer quality tools work end-to-end', async () => {
  // Reviewer policy grants run_quality_tool while staying read-only
  assert.equal(isToolAllowed('run_quality_tool', ROLE_POLICIES.reviewer.allowedTools), true);
  assert.equal(isToolAllowed('write_project_file', ROLE_POLICIES.reviewer.allowedTools), false);
  assert.equal(isToolAllowed('sf_deploy', ROLE_POLICIES.reviewer.allowedTools), false);

  // Duplicate tool IDs are rejected
  const dupConfig = {
    reviewer: {
      qualityTools: [
        { id: 'dup', name: 'Tool A', preset: 'sf-code-analyzer' },
        { id: 'dup', name: 'Tool B', preset: 'pmd', ruleset: 'category/apex/bestpractices.xml' },
      ],
    },
  };
  assert.equal(HarnessConfigSchema.safeParse(dupConfig).success, false);

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-sdd-quality-'));
  try {
    // Missing config returns empty qualityTools cleanly
    const defaultCfg = await loadHarnessConfig(tmpDir);
    assert.deepEqual(defaultCfg.reviewer.qualityTools, []);

    // Custom quality tool executes with {files} and {branch} expansion
    const cfg = HarnessConfigSchema.parse({
      reviewer: {
        qualityTools: [
          {
            id: 'node-echo',
            name: 'Node Quality Check',
            preset: 'custom',
            command: process.execPath,
            args: ['-e', 'console.log(JSON.stringify(process.argv.slice(1)))', '--', '--branch', '{branch}', '{files}'],
          },
          {
            id: 'sonar-api',
            name: 'SonarQube API',
            preset: 'sonarqube',
            mode: 'api',
            hostUrl: 'https://sonarcloud.io',
            projectKey: 'acme_sf',
            tokenEnvVar: 'NON_EXISTENT_SONAR_TOKEN_TEST',
          },
        ],
      },
    });

    await fs.writeFile(path.join(tmpDir, 'sf-sdd.config.json'), JSON.stringify(cfg), 'utf-8');
    const loaded = await loadHarnessConfig(tmpDir);
    assert.equal(loaded.reviewer.qualityTools.length, 2);

    const qTool = createQualityToolsTool(tmpDir, loaded.reviewer.qualityTools, {
      targetFiles: ['force-app/main/default/classes/AccountService.cls'],
      branch: 'feature/account-tier',
    });

    const listRes = (await qTool.execute({ action: 'list' })) as { tools: Array<{ id: string }> };
    assert.deepEqual(
      listRes.tools.map((t) => t.id),
      ['node-echo', 'sonar-api']
    );

    const customRes = (await qTool.execute({ action: 'run', toolId: 'node-echo' })) as {
      status: string;
      details: string;
    };
    assert.equal(customRes.status, 'passed');
    const echoedArgs = JSON.parse(customRes.details.trim()) as string[];
    assert.deepEqual(echoedArgs, [
      '--branch',
      'feature/account-tier',
      'force-app/main/default/classes/AccountService.cls',
    ]);

    // Missing SonarQube token env var degrades gracefully to unavailable
    const sonarRes = await runConfiguredQualityTool(tmpDir, loaded.reviewer.qualityTools[1], {
      targetFiles: ['force-app/main/default/classes/AccountService.cls'],
      branch: 'feature/account-tier',
    });
    assert.equal(sonarRes.status, 'unavailable');

    // onePasswordRef schema accepts valid op:// refs and rejects plaintext tokens
    const validOpTool = SonarQubeToolConfigSchema.safeParse({
      id: 'sonar-op',
      name: 'SonarQube 1Password',
      preset: 'sonarqube',
      hostUrl: 'https://sonarcloud.io',
      projectKey: 'acme_sf',
      tokenEnvVar: 'NON_EXISTENT_SONAR_TOKEN_TEST',
      onePasswordRef: 'op://Development/SonarQube/Api Section/token',
    });
    assert.equal(validOpTool.success, true);

    assert.equal(
      SonarQubeToolConfigSchema.safeParse({
        id: 'sonar-bad',
        name: 'SonarQube Plaintext',
        preset: 'sonarqube',
        hostUrl: 'https://sonarcloud.io',
        projectKey: 'acme_sf',
        onePasswordRef: 'squ_plaintext_secret_token',
      }).success,
      false
    );

    if (validOpTool.success) {
      const opRes = await runConfiguredQualityTool(tmpDir, validOpTool.data, {
        targetFiles: ['force-app/main/default/classes/AccountService.cls'],
      });
      assert.equal(opRes.status, 'unavailable');
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('VS Code extension manifest uses modern Language Model Tool and Custom Agent instead of deprecated Chat Participants', async () => {
  const pkgRaw = await fs.readFile(path.join(process.cwd(), 'package.json'), 'utf-8');
  const pkg = JSON.parse(pkgRaw) as {
    activationEvents?: string[];
    contributes?: {
      chatParticipants?: unknown;
      commands?: Array<{ command: string }>;
      languageModelTools?: Array<{ name: string; toolReferenceName?: string }>;
    };
  };

  assert.equal(pkg.contributes?.chatParticipants, undefined);
  assert.ok(pkg.contributes?.languageModelTools?.some((t) => t.name === 'sf-sdd-agent-harness_runPipeline'));
  assert.ok(pkg.contributes?.commands?.some((c) => c.command === 'sf-sdd-agent-harness.runPipeline'));
  assert.ok(pkg.contributes?.commands?.some((c) => c.command === 'sf-sdd-agent-harness.openUi'));
  assert.ok(!pkg.activationEvents?.some((e) => e.startsWith('onChatParticipant:')));

  const agentMd = await fs.readFile(path.join(process.cwd(), '.github', 'agents', 'sf-sdd.agent.md'), 'utf-8');
  assert.match(agentMd, /sfSddPipeline/);
});

test('agentAssets resolves bundled .agent/ skills and references when run from an external Salesforce project', async () => {
  const externalSfProject = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-external-proj-'));
  try {
    const skills = await discoverSkills(externalSfProject);
    assert.ok(skills.some((s) => s.name === 'platform-apex-generate'));

    const apexSkill = await loadSkillContent(externalSfProject, 'platform-apex-generate');
    assert.match(apexSkill, /platform-apex-generate/);

    const ref = await loadRoleReferences(externalSfProject, ['shared-sandbox']);
    assert.match(ref, /Shared Development Sandbox Reference/);
  } finally {
    await fs.rm(externalSfProject, { recursive: true, force: true });
  }
});

test('WebUiHostAdapter resolves approval/input gates and getUiHtml renders both transports', async () => {
  const events: UiEvent[] = [];
  const adapter = new WebUiHostAdapter(
    process.cwd(),
    undefined,
    undefined,
    (ev) => events.push(ev),
    async () => 'ok'
  );

  const approvalPromise = adapter.requestApproval('Approve Spec', 'Proceed?');
  const approvalEvent = events.find((e) => e.type === 'gate_request' && e.kind === 'approval');
  assert.ok(approvalEvent && approvalEvent.type === 'gate_request');
  assert.equal(adapter.resolveGate(approvalEvent.gateId, true), true);
  assert.equal(await approvalPromise, true);

  const inputPromise = adapter.promptInput('Select Branch', 'Pick base branch:', {
    choices: ['main', 'develop'],
    defaultValue: 'main',
  });
  const inputEvent = events.find((e) => e.type === 'gate_request' && e.kind === 'input');
  assert.ok(inputEvent && inputEvent.type === 'gate_request');
  assert.equal(adapter.resolveGate(inputEvent.gateId, 'develop'), true);
  assert.equal(await inputPromise, 'develop');

  const revisePromise = adapter.requestReviewGate('Approve Spec', 'Review spec');
  const reviseEvent = events.find((e) => e.type === 'gate_request' && e.kind === 'review');
  assert.ok(reviseEvent && reviseEvent.type === 'gate_request');
  assert.equal(adapter.resolveGate(reviseEvent.gateId, { action: 'revise', feedback: 'Add bulk test criterion' }), true);
  assert.deepEqual(await revisePromise, { action: 'revise', feedback: 'Add bulk test criterion' });

  const httpHtml = getUiHtml('http');
  const vscodeHtml = getUiHtml('vscode');
  assert.match(httpHtml, /EventSource\('\/api\/events'\)/);
  assert.match(vscodeHtml, /acquireVsCodeApi\(\)/);
  assert.match(httpHtml, /contextFilesInput/);
  assert.match(httpHtml, /specList/);
  assert.match(httpHtml, /gateBackdrop/);
  assert.match(httpHtml, /gateSpecPreview/);
  assert.match(httpHtml, /spec-item\.active/);

  // Verify embedded <script> in both transports has valid JS syntax
  for (const html of [httpHtml, vscodeHtml]) {
    const match = html.match(/<script>([\s\S]*?)<\/script>/);
    assert.ok(match, 'Expected <script> block in UI HTML');
    assert.doesNotThrow(() => new Function(match[1]));
  }
});

test('specStore persists open/completed specs with attached files for history and resume', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-sdd-specstore-'));
  try {
    const id = createSpecId('Account Tier Pricing');
    const now = new Date().toISOString();
    await saveSpecSession(tmpDir, {
      id,
      featureTitle: 'Account Tier Pricing',
      featureRequest: 'Calculate tier from CSV rules',
      attachedFiles: [{ name: 'tiers.csv', content: 'MinRevenue,Tier\n1000000,Gold' }],
      status: 'open',
      currentStage: 'architect',
      transcript: '### 1. Business Specification: Account Tier Pricing\n',
      createdAt: now,
      updatedAt: now,
    });

    const loaded = await loadSpecSession(tmpDir, id);
    assert.equal(loaded.attachedFiles[0].name, 'tiers.csv');
    assert.equal(loaded.currentStage, 'architect');

    const list = await listSpecSessions(tmpDir);
    assert.equal(list.length, 1);
    assert.equal(list[0].id, id);
    assert.equal(list[0].status, 'open');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('startWebUiServer reports isSalesforceProject and allows switching workspaceRoot', async () => {
  const tmpDir1 = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-sdd-ws1-'));
  const tmpDir2 = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-sdd-ws2-'));
  const stateFilePath = path.join(tmpDir1, 'ui-state.json');
  await fs.writeFile(path.join(tmpDir2, 'sfdx-project.json'), '{"packageDirectories":[]}', 'utf8');

  const server = await startWebUiServer(tmpDir1, { openBrowser: false, stateFilePath, skipOrgLookup: true });
  try {
    const res1 = await fetch(`${server.url}/api/context`);
    assert.equal(res1.status, 200);
    const ctx1 = (await res1.json()) as { workspaceRoot: string; isSalesforceProject: boolean };
    assert.equal(ctx1.workspaceRoot, tmpDir1);
    assert.equal(ctx1.isSalesforceProject, false);

    const res2 = await fetch(`${server.url}/api/workspace`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceRoot: tmpDir2 }),
    });
    assert.equal(res2.status, 200);
    const ctx2 = (await res2.json()) as { workspaceRoot: string; isSalesforceProject: boolean };
    assert.equal(ctx2.workspaceRoot, tmpDir2);
    assert.equal(ctx2.isSalesforceProject, true);
    assert.equal(await loadLastWorkspaceRoot(stateFilePath), tmpDir2);

    const resBad = await fetch(`${server.url}/api/workspace`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceRoot: path.join(tmpDir2, 'does-not-exist') }),
    });
    assert.equal(resBad.status, 400);
  } finally {
    server.close();
    await fs.rm(tmpDir1, { recursive: true, force: true });
    await fs.rm(tmpDir2, { recursive: true, force: true });
  }
});

test('createFeatureBranch handles unborn git repositories with no commits yet', async () => {
  const tmpRepo = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-sdd-unborn-git-'));
  try {
    const init = await execGit(['init'], tmpRepo);
    assert.equal(init.exitCode, 0);

    await createFeatureBranch(tmpRepo, 'main', 'feature/test-branch');
    const branch = await getCurrentBranch(tmpRepo);
    assert.equal(branch, 'feature/test-branch');
  } finally {
    await fs.rm(tmpRepo, { recursive: true, force: true });
  }
});

test('buildComparePrUrl builds GitHub and GitLab PR creation URLs from SSH and HTTPS remotes', () => {
  assert.equal(
    buildComparePrUrl('git@github.com:Andreasb95/sf-sdd-agent-harness.git', 'main', 'feature/my-pr'),
    'https://github.com/Andreasb95/sf-sdd-agent-harness/compare/main...feature%2Fmy-pr?expand=1'
  );
  assert.equal(
    buildComparePrUrl('https://github.com/Andreasb95/sf-sdd-agent-harness.git', undefined, 'feature/my-pr'),
    'https://github.com/Andreasb95/sf-sdd-agent-harness/pull/new/feature%2Fmy-pr'
  );
  assert.equal(
    buildComparePrUrl('https://gitlab.com/org/repo.git', 'main', 'feature/my-pr'),
    'https://gitlab.com/org/repo/-/merge_requests/new?merge_request[source_branch]=feature%2Fmy-pr'
  );
});

test('getUiHtml renders upgraded tabs, settings modal, and stop button', () => {
  const html = getUiHtml('http');
  assert.match(html, /Live Feed/);
  assert.match(html, /Tools &amp; Skills/);
  assert.match(html, /Swarm &amp; DAG/);
  assert.match(html, /Tests &amp; Coverage/);
  assert.match(html, /Review &amp; Quality/);
  assert.match(html, /id="settingsBackdrop"/);
  assert.match(html, /id="stopBtn"/);
});

test('startWebUiServer serves /api/config, /api/cancel, and DELETE /api/spec', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-sdd-ui-api-'));
  const server = await startWebUiServer(tmpDir, { openBrowser: false, persistWorkspace: false });
  try {
    const cfgRes = await fetch(`${server.url}/api/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        config: {
          retries: {
            jsonSchemaAttempts: 4,
            devTestCycles: 5,
            reviewRounds: 3,
            reviewRepairCycles: 1,
          },
          reviewer: {
            qualityTools: [
              {
                id: 'sf-code-analyzer',
                name: 'Salesforce Code Analyzer',
                preset: 'sf-code-analyzer',
                enabled: true,
                autoRunBeforeReview: true,
                ruleSelector: 'Recommended',
                severityThreshold: 3,
              },
            ],
          },
        },
        modelOverride: 'claude-sonnet-4',
      }),
    });
    assert.equal(cfgRes.status, 200);
    const cfgJson = (await cfgRes.json()) as {
      config: {
        retries: { jsonSchemaAttempts: number; devTestCycles: number; reviewRounds: number; reviewRepairCycles: number };
        reviewer: { qualityTools: Array<{ id: string }> };
      };
      modelOverride?: string;
    };
    assert.equal(cfgJson.config.retries.jsonSchemaAttempts, 4);
    assert.equal(cfgJson.config.retries.devTestCycles, 5);
    assert.equal(cfgJson.config.retries.reviewRounds, 3);
    assert.equal(cfgJson.config.retries.reviewRepairCycles, 1);
    assert.equal(cfgJson.config.reviewer.qualityTools[0].id, 'sf-code-analyzer');
    assert.equal(cfgJson.modelOverride, 'claude-sonnet-4');

    const cancelRes = await fetch(`${server.url}/api/cancel`, { method: 'POST' });
    assert.equal(cancelRes.status, 200);

    const delMissing = await fetch(`${server.url}/api/spec?id=nonexistent-spec`, { method: 'DELETE' });
    assert.equal(delMissing.status, 404);
  } finally {
    server.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('resolveEffectiveTier routes cheap models for low complexity and escalates on high or retry', () => {
  assert.equal(resolveEffectiveTier('deploy-manager'), 'fast');
  assert.equal(resolveEffectiveTier('business-developer'), 'standard');
  assert.equal(resolveEffectiveTier('business-developer', { complexity: 'low' }), 'fast');
  assert.equal(resolveEffectiveTier('architect'), 'reasoning');
  assert.equal(resolveEffectiveTier('architect', { complexity: 'low' }), 'standard');

  assert.equal(resolveEffectiveTier('developer', { complexity: 'low', specialty: 'apex-backend' }), 'fast');
  assert.equal(resolveEffectiveTier('developer', { complexity: 'medium', specialty: 'metadata-config' }), 'fast');
  assert.equal(resolveEffectiveTier('developer', { complexity: 'medium', specialty: 'apex-backend' }), 'standard');
  assert.equal(resolveEffectiveTier('developer', { complexity: 'high', specialty: 'apex-backend' }), 'reasoning');
  assert.equal(resolveEffectiveTier('developer', { complexity: 'low', hasRetryFeedback: true }), 'standard');
  assert.equal(resolveEffectiveTier('developer', { complexity: 'medium', cycle: 2 }), 'reasoning');

  assert.equal(resolveEffectiveTier('tester', { complexity: 'low' }), 'fast');
  assert.equal(resolveEffectiveTier('tester', { complexity: 'medium' }), 'standard');
  assert.equal(resolveEffectiveTier('tester', { complexity: 'high' }), 'reasoning');

  assert.equal(resolveEffectiveTier('reviewer', { complexity: 'low' }), 'standard');
  assert.equal(resolveEffectiveTier('reviewer', { complexity: 'high' }), 'reasoning');
});

test('WebUiHostAdapter allows revise with empty feedback on PR deploy gate', async () => {
  const events: UiEvent[] = [];
  const adapter = new WebUiHostAdapter(
    process.cwd(),
    undefined,
    undefined,
    (ev) => events.push(ev),
    async () => ''
  );

  const gatePromise = adapter.requestReviewGate(
    'Human Review & Deployment Authorization',
    'Review PR',
    { gateMeta: { isDeployGate: true, prUrl: 'https://github.com/org/repo/pull/1' } }
  );

  const req = events.find((e) => e.type === 'gate_request');
  assert.ok(req && req.type === 'gate_request');
  assert.equal(req.kind, 'review');
  assert.equal(req.isDeployGate, true);
  assert.equal(req.prUrl, 'https://github.com/org/repo/pull/1');

  adapter.resolveGate(req.gateId, { action: 'revise', feedback: '' });
  const result = await gatePromise;
  assert.equal(result.action, 'revise');
  assert.equal(result.feedback, '');
});

test('runSalesforceSddPipeline persists spec and emits spec_updated without stack overflow', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-sdd-orch-'));
  let updatedCount = 0;
  try {
    await runSalesforceSddPipeline('Add a simple Account field', {
      workspaceRoot: tmpDir,
      streamText: () => {},
      reportProgress: () => {},
      onSpecUpdated: () => {
        updatedCount++;
      },
      requestApproval: async () => false,
      requestReviewGate: async () => ({ action: 'cancel' }),
      promptInput: async () => '',
      generateCompletion: async () =>
        JSON.stringify({
          featureTitle: 'Account Field',
          businessSummary: 'Add a simple field on Account.',
          userStory: 'As a user I want a field on Account.',
          functionalRequirements: ['Add field'],
          acceptanceCriteria: ['Field exists on Account'],
          edgeCases: [],
          affectedDomains: ['data-model'],
          architectPrompt: 'Design a custom field on Account with appropriate field-level security.',
        }),
    });
    assert.ok(updatedCount >= 2);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('runSalesforceSddPipeline skips branch, sandbox, and dev/test when resuming from review stage', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-sdd-resume-rev-'));
  let promptInputCalled = false;
  let completionCalls = 0;
  try {
    await saveSpecSession(tmpDir, {
      id: 'spec-resume-review',
      featureTitle: 'Account Tier',
      featureRequest: 'Add Account tier',
      attachedFiles: [],
      status: 'failed',
      currentStage: 'review',
      baseBranch: 'main',
      featureBranch: 'feature/account-tier',
      briefApproved: true,
      brief: {
        featureTitle: 'Account Tier',
        businessSummary: 'Add Account tier classification logic.',
        userStory: 'As a sales rep I want Account tier classification.',
        functionalRequirements: ['Classify Account tier'],
        acceptanceCriteria: ['Tier is set on Account'],
        nonFunctionalRequirements: [],
        affectedDomains: ['apex'],
        edgeCases: [],
        assumptions: [],
        architectPrompt: 'Implement AccountTierService and tests.',
      },
      planApproved: true,
      plan: {
        architectureSummary: 'Simple Apex service and test.',
        complexity: 'low',
        complexityRationale: 'Single service class.',
        suggestedBranchName: 'feature/account-tier',
        detectedMockingPattern: 'StubProvider',
        existingFilesToRetrieve: [],
        developerPackages: [
          {
            id: 'wp-tier',
            specialty: 'apex-backend',
            title: 'AccountTierService',
            instructions: 'Create AccountTierService.',
            requiredSkills: [],
            allowedFiles: ['force-app/main/default/classes/AccountTierService.cls'],
            dependsOn: [],
          },
        ],
        testPackages: [
          {
            id: 'tp-tier',
            title: 'AccountTierServiceTest',
            instructions: 'Test AccountTierService.',
            targetDeveloperPackages: ['wp-tier'],
            testClassNames: ['AccountTierServiceTest'],
            allowedFiles: ['force-app/main/default/classes/AccountTierServiceTest.cls'],
          },
        ],
      },
      transcript: '',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    await runSalesforceSddPipeline(
      '',
      {
        workspaceRoot: tmpDir,
        streamText: () => {},
        reportProgress: () => {},
        requestApproval: async () => false,
        requestReviewGate: async () => ({ action: 'cancel' }),
        promptInput: async () => {
          promptInputCalled = true;
          return '';
        },
        generateCompletion: async () => {
          completionCalls++;
          return JSON.stringify({
            approved: true,
            simplicityAssessment: 'Clean and simple implementation.',
            securityAndBulkificationAssessment: 'Bulkified and enforces sharing.',
            testAndMockingAssessment: 'Uses StubProvider cleanly.',
            summary: 'All checks passed.',
            issues: [],
          });
        },
      },
      { resumeSpecId: 'spec-resume-review' }
    );

    assert.equal(promptInputCalled, false);
    assert.equal(completionCalls, 1);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('resolveScopedSourceDirs restricts validation and deployment strictly to worked-on files', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-sdd-scope-'));
  try {
    await fs.mkdir(path.join(tmpDir, 'force-app/main/default/classes'), { recursive: true });
    await fs.mkdir(path.join(tmpDir, 'force-app/main/default/lwc/myComp'), { recursive: true });
    await fs.writeFile(path.join(tmpDir, 'force-app/main/default/classes/Worked.cls'), 'public class Worked {}');
    await fs.writeFile(path.join(tmpDir, 'force-app/main/default/classes/Unrelated.cls'), 'public class Unrelated {}');
    await fs.writeFile(path.join(tmpDir, 'force-app/main/default/lwc/myComp/myComp.js'), 'export default class {}');
    await fs.writeFile(path.join(tmpDir, 'force-app/main/default/lwc/myComp/myComp.html'), '<template></template>');

    const allowed = new Set([
      'force-app/main/default/classes/Worked.cls',
      'force-app/main/default/lwc/myComp/myComp.js',
      'force-app/main/default/lwc/myComp/myComp.html',
    ]);

    await assert.rejects(
      () => resolveScopedSourceDirs(tmpDir, undefined, [], 'VALIDATION'),
      /VALIDATION BLOCKED/
    );

    const defaulted = await resolveScopedSourceDirs(tmpDir, undefined, allowed, 'VALIDATION');
    assert.deepEqual(defaulted, Array.from(allowed));

    const exact = await resolveScopedSourceDirs(
      tmpDir,
      ['force-app/main/default/classes/Worked.cls'],
      allowed,
      'DEPLOYMENT'
    );
    assert.deepEqual(exact, ['force-app/main/default/classes/Worked.cls']);

    // Directory where every file is worked on is allowed
    const lwcDir = await resolveScopedSourceDirs(
      tmpDir,
      ['force-app/main/default/lwc/myComp'],
      allowed,
      'VALIDATION'
    );
    assert.deepEqual(lwcDir, ['force-app/main/default/lwc/myComp']);

    // Directory containing unworked files (force-app or classes) is blocked
    await assert.rejects(
      () => resolveScopedSourceDirs(tmpDir, ['force-app'], allowed, 'DEPLOYMENT'),
      /DEPLOYMENT BLOCKED.*outside the worked-on scope/
    );
    await assert.rejects(
      () => resolveScopedSourceDirs(tmpDir, ['force-app/main/default/classes'], allowed, 'VALIDATION'),
      /VALIDATION BLOCKED.*outside the worked-on scope/
    );

    // Explicit unworked file is blocked
    await assert.rejects(
      () => resolveScopedSourceDirs(tmpDir, ['force-app/main/default/classes/Unrelated.cls'], allowed, 'DEPLOYMENT'),
      /DEPLOYMENT BLOCKED.*not in the worked-on files scope/
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('sf_cli validate and sf_deploy block unworked files and track newly written files', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-sdd-sfcli-scope-'));
  try {
    await fs.mkdir(path.join(tmpDir, 'force-app/main/default/classes'), { recursive: true });
    await fs.writeFile(path.join(tmpDir, 'force-app/main/default/classes/Worked.cls'), 'public class Worked {}');
    await fs.writeFile(path.join(tmpDir, 'force-app/main/default/classes/Other.cls'), 'public class Other {}');

    const devWorkedFiles = new Set<string>(['force-app/main/default/classes/Worked.cls']);
    const scopedTools = createScopedTools(tmpDir, ['force-app/main/default/classes/Worked.cls'], undefined, {
      allowCreateUnderPrefixes: ['force-app/'],
      writtenFiles: devWorkedFiles,
    });
    const writeTool = scopedTools.find((t) => t.name === 'write_project_file')!;
    await writeTool.execute({
      filePath: 'force-app/main/default/classes/NewHelper.cls',
      content: 'public class NewHelper {}',
    });
    assert.ok(devWorkedFiles.has('force-app/main/default/classes/NewHelper.cls'));

    const sfCli = createSfCliTool(tmpDir, ['validate', 'validate_with_tests'], {
      defaultOrg: 'dev-sandbox',
      allowedValidateFiles: devWorkedFiles,
    });

    await assert.rejects(
      () => sfCli.execute({ operation: 'validate', sourceDir: 'force-app' }),
      /VALIDATION BLOCKED/
    );
    await assert.rejects(
      () => sfCli.execute({ operation: 'validate_with_tests', sourceDirs: ['force-app/main/default/classes/Other.cls'] }),
      /VALIDATION BLOCKED/
    );

    const sfDeploy = createSfDeployTool(tmpDir, 'prod-org', {
      allowedDeployFiles: devWorkedFiles,
    });
    await assert.rejects(
      () => sfDeploy.execute({ targetOrg: 'prod-org', sourceDir: 'force-app' }),
      /DEPLOYMENT BLOCKED/
    );
    await assert.rejects(
      () => sfDeploy.execute({ targetOrg: 'prod-org', sourceDirs: ['force-app/main/default/classes/Other.cls'] }),
      /DEPLOYMENT BLOCKED/
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('WebUiHostAdapter emits model_used events and forwards CompletionMeta to llmClient', async () => {
  const events: UiEvent[] = [];
  let capturedMeta: unknown;
  const adapter = new WebUiHostAdapter(
    process.cwd(),
    undefined,
    undefined,
    (ev) => events.push(ev),
    async (_msgs, _tools, tier, meta) => {
      capturedMeta = { tier, meta };
      adapter.onModelUsed({
        role: meta?.role ?? 'unknown',
        packageId: meta?.packageId,
        tier,
        model: 'claude-sonnet-4.5',
        timestamp: new Date().toISOString(),
      });
      return 'ok';
    }
  );

  await adapter.generateCompletion([{ role: 'user', content: 'hi' }], [], 'standard', {
    role: 'developer',
    packageId: 'wp-1',
  });

  assert.deepEqual(capturedMeta, {
    tier: 'standard',
    meta: { role: 'developer', packageId: 'wp-1' },
  });
  const modelEv = events.find((e) => e.type === 'model_used');
  assert.ok(modelEv && modelEv.type === 'model_used');
  assert.equal(modelEv.role, 'developer');
  assert.equal(modelEv.packageId, 'wp-1');
  assert.equal(modelEv.model, 'claude-sonnet-4.5');
  assert.equal(modelEv.tier, 'standard');

  const html = getUiHtml('http');
  assert.ok(html.includes("case 'model_used':"));
  assert.ok(html.includes('renderPkgModel'));
});

test('UsageTracker tracks tokens, cache, credits and throws BudgetExceededError', () => {
  const tracker = new UsageTracker({ maxCreditsPerRun: 1.5 });
  tracker.recordUsage({
    role: 'developer',
    packageId: 'wp-1',
    model: 'fusion',
    inputTokens: 1000,
    cacheReadTokens: 400,
    outputTokens: 200,
    aiCredits: 0.75,
  });

  const summary = tracker.getSummary();
  assert.equal(summary.totalInputTokens, 1000);
  assert.equal(summary.totalCacheReadTokens, 400);
  assert.equal(summary.totalOutputTokens, 200);
  assert.equal(summary.byAgent['developer:wp-1'].aiCredits, 0.75);

  assert.throws(
    () =>
      tracker.recordUsage({
        role: 'reviewer',
        model: 'fusion',
        inputTokens: 500,
        outputTokens: 100,
        aiCredits: 0.8,
      }),
    BudgetExceededError
  );
});

test('computeContextWindowBreakdown calibrates segments against actualInputTokens', () => {
  const breakdown = computeContextWindowBreakdown({
    role: 'developer',
    model: 'fusion',
    messages: [
      { role: 'system', content: 'You are an Apex developer.' },
      { role: 'user', content: 'Implement AccountService.' },
    ],
    tools: [
      {
        name: 'write_project_file',
        description: 'Write a file',
        inputSchema: { type: 'object' },
        execute: async () => ({}),
      },
    ],
    actualInputTokens: 500,
    maxPromptTokens: 128000,
  });

  assert.equal(breakdown.calibrated, true);
  assert.equal(breakdown.totalTokens, 500);
  const sum =
    breakdown.segments.system +
    breakdown.segments.tools +
    breakdown.segments.user +
    breakdown.segments.assistant +
    breakdown.segments.toolResults;
  assert.equal(sum, 500);
});

test('wrapToolsWithBudget enforces per-agent tool call limit', async () => {
  const tools = wrapToolsWithBudget(
    [
      {
        name: 'ping',
        description: 'Ping',
        inputSchema: { type: 'object' },
        execute: async () => 'pong',
      },
    ],
    { maxToolCalls: 2 }
  );

  assert.equal(await tools[0].execute({}), 'pong');
  assert.equal(await tools[0].execute({}), 'pong');
  await assert.rejects(() => tools[0].execute({}), /Tool call budget exhausted/);
});

test('loadRoleReferences lazy-indexes non-inline references and createLoadReferenceTool loads them', async () => {
  const indexed = await loadRoleReferences(process.cwd(), ['shared-sandbox'], []);
  assert.ok(indexed.includes('Available Reference Documents'));
  assert.ok(indexed.includes('shared-sandbox'));

  const tool = createLoadReferenceTool(process.cwd(), ['shared-sandbox']);
  const loaded = (await tool.execute({ name: 'shared-sandbox' })) as { name: string; content: string };
  assert.equal(loaded.name, 'shared-sandbox');
  assert.ok(loaded.content.length > 20);
});

test('verifyDeveloperHandover flags unverified fixedClaims', () => {
  const handover = DeveloperHandoverSchema.parse({
    packageId: 'wp-1',
    status: 'completed',
    summary: 'Updated Apex classes.',
    fixedClaims: [
      { filePath: 'force-app/main/default/classes/A.cls', description: 'Fixed NPE' },
      { filePath: 'force-app/main/default/classes/B.cls', description: 'Claimed fix' },
    ],
    filesWritten: ['force-app/main/default/classes/A.cls'],
    blockers: [],
  });

  const result = verifyDeveloperHandover(handover, ['force-app/main/default/classes/A.cls']);
  assert.equal(result.verifiedFixedClaims.length, 1);
  assert.equal(result.unverifiedFixedClaims.length, 1);
  assert.equal(result.warnings.length, 1);
  assert.ok(result.warnings[0].includes('B.cls'));
});

test('formatDesignDecisionsSection formats binding decisions and resolved openQuestions', () => {
  const text = formatDesignDecisionsSection(
    [{ id: 'dd-1', topic: 'Sharing', decision: 'Use with sharing', binding: true }],
    [{ id: 'dd-2', topic: 'Optional', decision: 'Ignored if non-binding', binding: false }],
    [{ id: 'oq-1', question: 'Bulk limit?', recommendedAnswer: '200 records', selectedAnswer: '250 records' }]
  );
  assert.ok(text.includes('[dd-1] **Sharing**: Use with sharing'));
  assert.ok(!text.includes('dd-2'));
  assert.ok(text.includes('[oq-1] Bulk limit? -> **Answer**: 250 records'));
});

test('routeFailuresToPackages routes test failures without production stacktrace to Tester first', () => {
  const devPackages: WorkPackage[] = [
    {
      id: 'wp-service',
      specialty: 'apex-backend',
      title: 'Service',
      instructions: 'Implement service logic.',
      requiredSkills: [],
      allowedFiles: ['force-app/main/default/classes/TierService.cls'],
      dependsOn: [],
    },
  ];
  const testPackages: TestPackage[] = [
    {
      id: 'tp-service',
      title: 'Service Test',
      instructions: 'Test TierService.',
      targetDeveloperPackages: ['wp-service'],
      testClassNames: ['TierServiceTest'],
      allowedFiles: ['force-app/main/default/classes/TierServiceTest.cls'],
    },
  ];

  const repair = routeFailuresToPackages(
    devPackages,
    testPackages,
    {
      success: false,
      componentFailures: [],
      testFailures: [
        {
          className: 'TierServiceTest',
          methodName: 'testSetup',
          message: 'Test setup assertion failed',
          stackTrace: 'Class.TierServiceTest.testSetup: line 12',
        },
      ],
      coverageWarnings: [],
    },
    []
  );

  assert.deepEqual(repair.developerPackagesToRerun.map((p) => p.id), []);
  assert.deepEqual(repair.testPackagesToRerun.map((p) => p.id), ['tp-service']);
});

test('scopedFileTools enforces forbidTestClasses and writePrerequisites guards', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-sdd-guards-'));
  try {
    const loadedReferences = new Set<string>();
    const loadedSkills = new Set<string>();
    const tools = createScopedTools(
      tmpDir,
      ['force-app/main/default/classes/MyService.cls', 'force-app/main/default/classes/MyServiceTest.cls'],
      undefined,
      {
        forbidTestClasses: true,
        writePrerequisites: {
          extensions: ['.cls', '.trigger'],
          requiredReferences: ['apex-standards'],
          loadedReferences,
          loadedSkills,
        },
      }
    );
    const writeTool = tools.find((t) => t.name === 'write_project_file')!;

    await assert.rejects(
      () =>
        writeTool.execute({
          filePath: 'force-app/main/default/classes/MyServiceTest.cls',
          content: '@IsTest private class MyServiceTest {}',
        }),
      /TEST OWNERSHIP GUARD/
    );

    await assert.rejects(
      () =>
        writeTool.execute({
          filePath: 'force-app/main/default/classes/MyService.cls',
          content: 'public with sharing class MyService {}',
        }),
      /WRITE PREREQUISITE GUARD/
    );

    loadedReferences.add('apex-standards');
    const ok = (await writeTool.execute({
      filePath: 'force-app/main/default/classes/MyService.cls',
      content: 'public with sharing class MyService {}',
    })) as { status: string };
    assert.equal(ok.status, 'created');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('findOwningPackages locates owning developer and test packages', () => {
  const plan = SwarmPlanSchema.parse({
    architectureSummary: 'Account helper and test.',
    complexity: 'low',
    complexityRationale: 'Simple helper.',
    suggestedBranchName: 'feat/helper',
    detectedMockingPattern: 'StubProvider',
    developerPackages: [
      {
        id: 'wp-helper',
        specialty: 'apex-backend',
        title: 'Helper',
        instructions: 'Write AccountHelper.',
        allowedFiles: ['force-app/main/default/classes/AccountHelper.cls'],
      },
    ],
    testPackages: [
      {
        id: 'tp-helper',
        title: 'Helper Test',
        instructions: 'Write AccountHelperTest.',
        targetDeveloperPackages: ['wp-helper'],
        testClassNames: ['AccountHelperTest'],
        allowedFiles: ['force-app/main/default/classes/AccountHelperTest.cls'],
      },
    ],
  });

  const devOwners = findOwningPackages('force-app/main/default/classes/AccountHelper.cls', plan);
  assert.deepEqual(devOwners.developerPackages.map((p) => p.id), ['wp-helper']);
  assert.deepEqual(devOwners.testPackages.map((p) => p.id), []);
});

test('specStore stores specs under SF_SDD_SPECS_ROOT/<project-key> and migrates legacy .sf-sdd/specs', async () => {
  const tmpProject = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-sdd-proj-'));
  const tmpSpecsRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-sdd-specs-root-'));
  const prevEnv = process.env.SF_SDD_SPECS_ROOT;
  process.env.SF_SDD_SPECS_ROOT = tmpSpecsRoot;

  try {
    const legacyDir = path.join(tmpProject, '.sf-sdd', 'specs');
    await fs.mkdir(legacyDir, { recursive: true });
    const legacySpec = {
      id: 'spec-legacy-1',
      featureTitle: 'Legacy Spec',
      featureRequest: 'Legacy request',
      attachedFiles: [],
      status: 'open',
      currentStage: 'business-developer',
      transcript: '',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await fs.writeFile(path.join(legacyDir, 'spec-legacy-1.json'), JSON.stringify(legacySpec), 'utf-8');

    const list = await listSpecSessions(tmpProject);
    assert.equal(list.length, 1);
    assert.equal(list[0].id, 'spec-legacy-1');
    assert.ok(getSpecsDir(tmpProject).startsWith(tmpSpecsRoot));
    assert.ok(getSpecsDir(tmpProject).includes(getProjectKey(tmpProject)));
  } finally {
    if (prevEnv === undefined) delete process.env.SF_SDD_SPECS_ROOT;
    else process.env.SF_SDD_SPECS_ROOT = prevEnv;
    await fs.rm(tmpProject, { recursive: true, force: true });
    await fs.rm(tmpSpecsRoot, { recursive: true, force: true });
  }
});

test('runRecorder records completions and createReplayAdapter replays fixture deterministically', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-sdd-replay-'));
  const tmpSpecsRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-sdd-replay-specs-'));
  const prevEnv = process.env.SF_SDD_SPECS_ROOT;
  process.env.SF_SDD_SPECS_ROOT = tmpSpecsRoot;

  try {
    const fixtureRaw = await fs.readFile(path.join(process.cwd(), 'test', 'fixtures', 'sample-recording.json'), 'utf-8');
    const recording = JSON.parse(fixtureRaw) as RunRecording;

    const baseAdapter = {
      workspaceRoot: tmpDir,
      skipTests: false,
      streamText: () => {},
      reportProgress: () => {},
      requestApproval: async (title: string) => !title.toLowerCase().includes('deploy'),
      requestReviewGate: async (title: string) =>
        title.toLowerCase().includes('deploy') ? { action: 'cancel' as const } : { action: 'approve' as const },
      promptInput: async () => '',
      generateCompletion: async () => '',
    };

    const replayAdapter = createReplayAdapter(baseAdapter, recording);
    const recorder = createRunRecorder(replayAdapter, recording.featureRequest);

    await runSalesforceSddPipeline(recording.featureRequest, recorder.adapter);

    const writtenCls = await fs.readFile(
      path.join(tmpDir, 'force-app/main/default/classes/AccountHelper.cls'),
      'utf-8'
    );
    assert.ok(writtenCls.includes('AccountHelper'));
    const savedRecording = recorder.getRecording();
    assert.equal(savedRecording.completions.length, 5);
  } finally {
    if (prevEnv === undefined) delete process.env.SF_SDD_SPECS_ROOT;
    else process.env.SF_SDD_SPECS_ROOT = prevEnv;
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
    await fs.rm(tmpSpecsRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }
});

test('getUiHtml renders Context Window tab, usage bar, startup overlay, skipTests, and budget fields', () => {
  const html = getUiHtml('http');
  assert.ok(html.includes('data-tab="context"'));
  assert.ok(html.includes('id="usageBar"'));
  assert.ok(html.includes('id="startupOverlay"'));
  assert.ok(html.includes('id="skipTestsCheckbox"'));
  assert.ok(html.includes('id="budgetToolCallsInput"'));
  assert.ok(html.includes('id="budgetCreditsInput"'));
});

test('read_project_file supports startLine/endLine pagination and preloadRoleSkills loads SKILL.md', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-sdd-read-'));
  try {
    await fs.mkdir(path.join(tmpDir, 'force-app'), { recursive: true });
    await fs.writeFile(path.join(tmpDir, 'force-app', 'Sample.cls'), 'line1\nline2\nline3\nline4', 'utf-8');

    const tools = createScopedTools(tmpDir, []);
    const readTool = tools.find((t) => t.name === 'read_project_file')!;
    const slice = await readTool.execute({ filePath: 'force-app/Sample.cls', startLine: 2, endLine: 3 });
    assert.equal(slice, 'line2\nline3');

    const preloaded = await preloadRoleSkills(process.cwd(), ['platform-apex-test-generate']);
    assert.ok(preloaded.includes('### Skill: platform-apex-test-generate'));
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('sfCliTool compression helpers strip attributes, cap SOQL rows, and summarize validation/test outputs', () => {
  const soql = compressSoqlResult(
    {
      status: 0,
      result: {
        totalSize: 3,
        done: true,
        records: [
          { attributes: { type: 'Account', url: '/a/1' }, Id: '001', Name: 'A' },
          { attributes: { type: 'Account', url: '/a/2' }, Id: '002', Name: 'B' },
          { attributes: { type: 'Account', url: '/a/3' }, Id: '003', Name: 'C' },
        ],
      },
    },
    2
  ) as { truncated: boolean; totalSize: number; records: Array<Record<string, unknown>> };

  assert.equal(soql.totalSize, 3);
  assert.equal(soql.truncated, true);
  assert.equal(soql.records.length, 2);
  assert.equal('attributes' in soql.records[0], false);

  const deploy = compressDeployValidationResult({
    status: 1,
    result: {
      success: false,
      status: 'Failed',
      numberComponentErrors: 1,
      details: {
        componentFailures: [{ filePath: 'A.cls', problem: 'Syntax error' }],
        runTestResult: { numTestsRun: 5, numFailures: 0, failures: [], codeCoverageWarnings: [] },
      },
    },
  }) as { success: boolean; componentFailures: unknown[]; testSummary: { numTestsRun: number } };

  assert.equal(deploy.success, false);
  assert.equal(deploy.componentFailures.length, 1);
  assert.equal(deploy.testSummary.numTestsRun, 5);

  const apexTests = compressApexTestResult({
    status: 1,
    result: {
      summary: { passing: 9, failing: 1 },
      tests: [
        { FullName: 'T.passTest', Outcome: 'Pass' },
        { FullName: 'T.failTest', Outcome: 'Fail', Message: 'Assertion failed' },
      ],
    },
  }) as { failedTests: Array<{ FullName: string }> };

  assert.equal(apexTests.failedTests.length, 1);
  assert.equal(apexTests.failedTests[0].FullName, 'T.failTest');
});

test('indexRoleSkills returns compact index and read_project_file caps oversized full reads', async () => {
  const index = await indexRoleSkills(process.cwd(), ['platform-apex-generate', 'platform-apex-test-generate']);
  assert.ok(index.includes('## Available Skills (lazy-load via load_skill only when needed)'));
  assert.ok(index.includes('- platform-apex-generate:'));
  assert.ok(index.includes('- platform-apex-test-generate:'));
  assert.ok(index.length < 1500);

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-sdd-cap-'));
  try {
    await fs.mkdir(path.join(tmpDir, 'force-app'), { recursive: true });
    const bigContent = Array.from({ length: 350 }, (_, i) => `line-${i + 1}`).join('\n');
    await fs.writeFile(path.join(tmpDir, 'force-app', 'Big.cls'), bigContent, 'utf-8');

    const tools = createScopedTools(tmpDir, []);
    const readTool = tools.find((t) => t.name === 'read_project_file')!;
    const truncated = (await readTool.execute({ filePath: 'force-app/Big.cls' })) as string;
    assert.ok(truncated.includes('line-300'));
    assert.equal(truncated.includes('line-301'), false);
    assert.ok(truncated.includes('showing lines 1-300 of 350'));
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('toCompactPromptSchemaJson strips schema noise and load_skill supports line slicing', async () => {
  const compact = toCompactPromptSchemaJson(ReviewVerdictSchema);
  assert.equal(compact.includes('"$schema"'), false);
  assert.equal(compact.includes('"additionalProperties"'), false);

  const tools = createScopedTools(process.cwd(), []);
  const loadSkill = tools.find((t) => t.name === 'load_skill')!;
  const slice = (await loadSkill.execute({
    skillName: 'platform-apex-generate',
    startLine: 1,
    endLine: 5,
  })) as string;
  assert.ok(slice.split(/\r?\n/).length <= 5);
});
