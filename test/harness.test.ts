import * as assert from 'node:assert/strict';
import * as fsSync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { after, test } from 'node:test';

const TEST_SPECS_ROOT = fsSync.mkdtempSync(path.join(os.tmpdir(), 'sf-sdd-test-specs-'));
if (!process.env.SF_SDD_SPECS_ROOT) {
  process.env.SF_SDD_SPECS_ROOT = TEST_SPECS_ROOT;
}
after(async () => {
  await fs.rm(TEST_SPECS_ROOT, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
});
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
import {
  addImprovementProposals,
  listImprovementProposals,
  updateImprovementProposalStatus,
} from '../src/core/improvementStore.ts';
import { collectFrictionFromSession } from '../src/core/frictionCollector.ts';
import { evaluateRunFriction } from '../src/core/evaluationAgent.ts';
import { applySkillProposal } from '../src/core/skillApplier.ts';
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
import { createSwarmPlanSchema } from '../src/config/schemas/swarmPlan.ts';
import { loadSfdxProjectInfo } from '../src/utils/sfdxProject.ts';
import {
  runLocalMetadataPreflightGate,
  validateSalesforceXmlContent,
} from '../src/core/gates/localMetadataPreflightGate.ts';
import { inferMetadataComponentSpec } from '../src/core/gates/sharedSandboxRetrieveGate.ts';
import { buildCodebaseFingerprint } from '../src/core/codebaseFingerprint.ts';
import { createDirectApiProvider } from '../src/providers/directApiProviders.ts';
import { buildCopilotSdkSandboxConfig } from '../src/providers/copilotCliProvider.ts';
import { buildDockerRunArgs } from '../src/core/dockerSandbox.ts';
import { resolveProviderName } from '../src/providers/providerFactory.ts';
import { EVAL_SCENARIOS } from '../src/evals/scenarios.ts';
import { formatEvalScorecardMarkdown, runEvalSuite } from '../src/evals/evalRunner.ts';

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
  assert.ok(html.includes('id="quickProviderSelect"'));
  assert.ok(html.includes('id="providerSelect"'));
  assert.ok(html.includes('id="tierFastModelInput"'));
  assert.ok(html.includes('id="minCoverageInput"'));
  assert.ok(html.includes('data-tab="evals"'));
  assert.ok(html.includes('id="evalsPanel"'));
});

test('startWebUiServer exposes evalScenarios in /api/context and serves /api/evals', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-sdd-ui-evals-'));
  const server = await startWebUiServer(tmpDir, { openBrowser: false, persistWorkspace: false, skipOrgLookup: true });
  try {
    const ctxRes = await fetch(`${server.url}/api/context`);
    assert.equal(ctxRes.status, 200);
    const ctxJson = (await ctxRes.json()) as { evalScenarios: Array<{ id: string }> };
    assert.equal(ctxJson.evalScenarios.length, 6);

    const evalsRes = await fetch(`${server.url}/api/evals`);
    assert.equal(evalsRes.status, 200);
    const evalsJson = (await evalsRes.json()) as { scenarios: Array<{ id: string }> };
    assert.equal(evalsJson.scenarios.length, 6);
  } finally {
    server.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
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

test('edit_project_file, search_project_files, line-shrinkage guard, and Tester quality guards work end-to-end', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-sdd-edit-search-'));
  try {
    const svcRel = 'force-app/main/default/classes/LargeService.cls';
    const testRel = 'force-app/main/default/classes/LargeServiceTest.cls';
    const flowRel = 'force-app/main/default/flows/AccountFlow.flow-meta.xml';
    await fs.mkdir(path.dirname(path.join(tmpDir, svcRel)), { recursive: true });

    const fortyLines = Array.from({ length: 40 }, (_, i) => `  // line ${i + 1}: existing logic`).join('\n');
    await fs.writeFile(
      path.join(tmpDir, svcRel),
      `public with sharing class LargeService {\n${fortyLines}\n  public static String greet() { return 'hi'; }\n}`,
      'utf-8'
    );

    const loadedSkills = new Set<string>();
    const tools = createScopedTools(tmpDir, [svcRel, testRel, flowRel], undefined, {
      forbidDeprecatedTestPatterns: true,
      writePrerequisites: {
        extensions: ['.flow-meta.xml'],
        requiredAnySkill: ['flows', 'automation-flow-generate'],
        loadedReferences: new Set(),
        loadedSkills,
      },
    });
    const writeTool = tools.find((t) => t.name === 'write_project_file')!;
    const editTool = tools.find((t) => t.name === 'edit_project_file')!;
    const searchTool = tools.find((t) => t.name === 'search_project_files')!;

    // Search finds greet() method with file and line number
    const searchRes = (await searchTool.execute({
      query: 'greet()',
      filePattern: '.cls',
    })) as { matchCount: number; matches: Array<{ filePath: string; line: number }> };
    assert.equal(searchRes.matchCount, 1);
    assert.equal(searchRes.matches[0].filePath, svcRel);

    // Accidental >35% truncation via write_project_file is blocked by LINE SHRINKAGE GUARD
    await assert.rejects(
      () =>
        writeTool.execute({
          filePath: svcRel,
          content: 'public with sharing class LargeService {\n  // oops truncated\n}',
        }),
      /LINE SHRINKAGE GUARD/
    );

    // Surgical edit via edit_project_file preserves all 40 existing lines cleanly
    const editRes = (await editTool.execute({
      filePath: svcRel,
      target: "public static String greet() { return 'hi'; }",
      replacement: "public static String greet() { return 'hello salesforce'; }",
    })) as { status: string; editsApplied: number };
    assert.equal(editRes.status, 'edited');
    assert.equal(editRes.editsApplied, 1);
    const updatedContent = await fs.readFile(path.join(tmpDir, svcRel), 'utf-8');
    assert.ok(updatedContent.includes('line 40: existing logic'));
    assert.ok(updatedContent.includes('hello salesforce'));

    // Tester guards reject @IsTest(SeeAllData=true) and deprecated System.assertEquals at write time
    await assert.rejects(
      () =>
        writeTool.execute({
          filePath: testRel,
          content: '@IsTest(SeeAllData=true) private class LargeServiceTest {}',
        }),
      /SEEALLDATA GUARD/
    );
    await assert.rejects(
      () =>
        writeTool.execute({
          filePath: testRel,
          content:
            "@IsTest private class LargeServiceTest { @IsTest static void t() { System.assertEquals('a', 'a'); } }",
        }),
      /MODERN ASSERT GUARD/
    );

    // Modern Assert.areEqual passes cleanly
    const okTest = (await writeTool.execute({
      filePath: testRel,
      content: "@IsTest private class LargeServiceTest { @IsTest static void t() { Assert.areEqual('a', 'a'); } }",
    })) as { status: string };
    assert.equal(okTest.status, 'created');

    // requiredAnySkill blocks .flow-meta.xml until either 'flows' or 'automation-flow-generate' is loaded
    await assert.rejects(
      () => writeTool.execute({ filePath: flowRel, content: '<Flow/>' }),
      /WRITE PREREQUISITE GUARD/
    );
    loadedSkills.add('flows');
    const okFlow = (await writeTool.execute({ filePath: flowRel, content: '<Flow/>' })) as { status: string };
    assert.equal(okFlow.status, 'created');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('loadSfdxProjectInfo and createSwarmPlanSchema support multi-package enterprise SFDX repositories', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-sdd-multipkg-'));
  try {
    await fs.writeFile(
      path.join(tmpDir, 'sfdx-project.json'),
      JSON.stringify({
        packageDirectories: [{ path: 'core-crm', default: true }, { path: 'packages/integrations' }],
        sourceApiVersion: '63.0',
      }),
      'utf-8'
    );

    const info = await loadSfdxProjectInfo(tmpDir);
    assert.equal(info.hasSfdxProjectJson, true);
    assert.deepEqual(info.packagePrefixes, ['core-crm/', 'packages/integrations/']);
    assert.equal(info.sourceApiVersion, '63.0');

    const multiSchema = createSwarmPlanSchema(info.packagePrefixes);
    const parsed = multiSchema.safeParse({
      architectureSummary: 'Multi-package service and integration.',
      complexity: 'medium',
      complexityRationale: 'Spans two unlocked packages.',
      suggestedBranchName: 'feat/multi-pkg',
      detectedMockingPattern: 'StubProvider',
      developerPackages: [
        {
          id: 'wp-core',
          specialty: 'apex-backend',
          title: 'Core Service',
          instructions: 'Implement CoreAccountService in core-crm.',
          allowedFiles: ['core-crm/main/default/classes/CoreAccountService.cls'],
        },
        {
          id: 'wp-int',
          specialty: 'apex-backend',
          title: 'Integration Client',
          instructions: 'Implement ErpClient in packages/integrations.',
          allowedFiles: ['packages/integrations/main/default/classes/ErpClient.cls'],
          dependsOn: ['wp-core'],
        },
      ],
      testPackages: [
        {
          id: 'tp-core',
          title: 'Core Service Test',
          instructions: 'Test CoreAccountService and ErpClient.',
          targetDeveloperPackages: ['wp-core', 'wp-int'],
          testClassNames: ['CoreAccountServiceTest'],
          allowedFiles: ['core-crm/main/default/classes/CoreAccountServiceTest.cls'],
        },
      ],
    });
    assert.equal(parsed.success, true);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('localMetadataPreflightGate catches missing companion -meta.xml, unescaped ampersands, and mismatched XML tags', async () => {
  assert.ok(validateSalesforceXmlContent('<Flow><label>R&D</label></Flow>')?.problem.includes('Unescaped "&"'));
  assert.ok(validateSalesforceXmlContent('<Flow><label>R&amp;D</status></Flow>')?.problem.includes('Mismatched XML tag'));
  assert.ok(validateSalesforceXmlContent('<ApexClass><apiVersion>bad</apiVersion></ApexClass>')?.problem.includes('Invalid <apiVersion>'));
  assert.equal(
    validateSalesforceXmlContent(
      '<?xml version="1.0" encoding="UTF-8"?>\n<ApexClass xmlns="http://soap.sforce.com/2006/04/metadata"><apiVersion>62.0</apiVersion><status>Active</status></ApexClass>'
    ),
    undefined
  );

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-sdd-preflight-'));
  try {
    const clsRel = 'force-app/main/default/classes/MissingMeta.cls';
    const badXmlRel = 'force-app/main/default/permissionsets/Bad.permissionset-meta.xml';
    await fs.mkdir(path.dirname(path.join(tmpDir, clsRel)), { recursive: true });
    await fs.mkdir(path.dirname(path.join(tmpDir, badXmlRel)), { recursive: true });
    await fs.writeFile(path.join(tmpDir, clsRel), 'public class MissingMeta {}', 'utf-8');
    await fs.writeFile(path.join(tmpDir, badXmlRel), '<PermissionSet><label>Sales & Ops</label></PermissionSet>', 'utf-8');

    const res = await runLocalMetadataPreflightGate(tmpDir, [clsRel, badXmlRel], { requireCompanionMeta: true });
    assert.equal(res.success, false);
    assert.equal(res.failures.length, 2);
    assert.ok(res.failures.some((f) => f.filePath === clsRel && f.problem.includes('Missing companion metadata')));
    assert.ok(res.failures.some((f) => f.filePath === badXmlRel && f.problem.includes('Unescaped "&"')));
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('routeFailuresToPackages routes Apex coverage threshold failures with uncovered line numbers to Tester', () => {
  const devPackages: WorkPackage[] = [
    {
      id: 'wp-tier',
      specialty: 'apex-backend',
      title: 'TierService',
      instructions: 'Implement TierService.',
      requiredSkills: [],
      allowedFiles: ['force-app/main/default/classes/TierService.cls'],
      dependsOn: [],
    },
  ];
  const testPackages: TestPackage[] = [
    {
      id: 'tp-tier',
      title: 'TierServiceTest',
      instructions: 'Test TierService.',
      targetDeveloperPackages: ['wp-tier'],
      testClassNames: ['TierServiceTest'],
      allowedFiles: ['force-app/main/default/classes/TierServiceTest.cls'],
    },
  ];

  const repair = routeFailuresToPackages(devPackages, testPackages, {
    success: false,
    componentFailures: [],
    testFailures: [],
    coverageFailures: [
      {
        className: 'TierService',
        coveragePct: 58,
        requiredPct: 75,
        uncoveredLines: [34, 35, 41],
      },
    ],
    coverageWarnings: [],
  });

  assert.deepEqual(repair.developerPackagesToRerun, []);
  assert.deepEqual(repair.testPackagesToRerun.map((p) => p.id), ['tp-tier']);
  const msgs = repair.brokenTestPackages.get('tp-tier') ?? [];
  assert.equal(msgs.length, 1);
  assert.match(msgs[0], /58%.*required >= 75%.*34, 35, 41/);
});

test('buildCodebaseFingerprint detects mocking framework, existing SObject triggers, conventions, and metadata specs', async () => {
  assert.equal(inferMetadataComponentSpec('force-app/main/default/classes/Foo.cls'), 'ApexClass:Foo');
  assert.equal(inferMetadataComponentSpec('force-app/main/default/triggers/AccTrg.trigger'), 'ApexTrigger:AccTrg');
  assert.equal(inferMetadataComponentSpec('force-app/main/default/lwc/tierBadge/tierBadge.js'), 'LightningComponentBundle:tierBadge');

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-sdd-fp-'));
  try {
    await fs.writeFile(
      path.join(tmpDir, 'sfdx-project.json'),
      JSON.stringify({ packageDirectories: [{ path: 'force-app', default: true }], sourceApiVersion: '62.0' }),
      'utf-8'
    );
    await fs.writeFile(path.join(tmpDir, 'AGENTS.md'), 'Always use Nebula Logger instead of System.debug.', 'utf-8');
    await fs.mkdir(path.join(tmpDir, 'force-app/main/default/classes'), { recursive: true });
    await fs.mkdir(path.join(tmpDir, 'force-app/main/default/triggers'), { recursive: true });
    await fs.writeFile(
      path.join(tmpDir, 'force-app/main/default/classes/TestDataFactory.cls'),
      '@IsTest public class TestDataFactory {}',
      'utf-8'
    );
    await fs.writeFile(
      path.join(tmpDir, 'force-app/main/default/classes/OrderServiceTest.cls'),
      '@IsTest private class OrderServiceTest { static void t() { fflib_ApexMocks mocks = new fflib_ApexMocks(); } }',
      'utf-8'
    );
    await fs.writeFile(
      path.join(tmpDir, 'force-app/main/default/triggers/AccountTrigger.trigger'),
      'trigger AccountTrigger on Account (before insert, before update) { new AccountTriggerHandler().run(); }',
      'utf-8'
    );

    const fp = await buildCodebaseFingerprint(tmpDir);
    assert.ok(fp.detectedMockingPatterns.includes('fflib_ApexMocks'));
    assert.ok(fp.detectedTriggerFrameworks.includes('TriggerHandler.run() pattern'));
    assert.ok(fp.triggersBySObject.Account?.[0].includes('AccountTrigger'));
    assert.ok(fp.testUtilityClasses.includes('TestDataFactory'));
    assert.match(fp.promptSection, /Nebula Logger/);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('createDirectApiProvider executes tool loops and reports cached tokens for Anthropic, OpenAI, and Gemini', async () => {
  assert.equal(resolveProviderName('anthropic'), 'anthropic');
  assert.equal(resolveProviderName(undefined, 'gemini'), 'gemini');
  assert.throws(() => resolveProviderName('unknown-llm'), /Unsupported LLM provider/);

  const echoTool = {
    name: 'ping_org',
    description: 'Ping org',
    inputSchema: { $schema: 'http://json-schema.org/draft-07/schema#', type: 'object', properties: {}, additionalProperties: false },
    execute: async () => ({ ok: true }),
  };

  // 1. Anthropic with ephemeral prompt caching + tool_use -> tool_result
  const anthropicBodies: Array<Record<string, unknown>> = [];
  const anthropicUsages: Array<{ inputTokens: number; cacheReadTokens: number }> = [];
  let anthropicTurn = 0;
  const anthropic = createDirectApiProvider({
    provider: 'anthropic',
    apiKey: 'sk-ant-test',
    onUsage: (u) => anthropicUsages.push({ inputTokens: u.inputTokens, cacheReadTokens: u.cacheReadTokens }),
    fetchImpl: (async (_url: unknown, init?: RequestInit) => {
      anthropicTurn++;
      anthropicBodies.push(JSON.parse(String(init?.body ?? '{}')));
      if (anthropicTurn === 1) {
        return new Response(
          JSON.stringify({
            content: [{ type: 'tool_use', id: 'tu_1', name: 'ping_org', input: {} }],
            usage: { input_tokens: 200, cache_creation_input_tokens: 800, cache_read_input_tokens: 0, output_tokens: 40 },
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          content: [{ type: 'text', text: 'anthropic-done' }],
          usage: { input_tokens: 150, cache_creation_input_tokens: 0, cache_read_input_tokens: 800, output_tokens: 20 },
        }),
        { status: 200 }
      );
    }) as typeof fetch,
  });

  const antOut = await anthropic(
    [
      { role: 'system', content: 'Salesforce Developer role prompt' },
      { role: 'user', content: 'Check org' },
    ],
    [echoTool],
    'standard',
    { role: 'developer', packageId: 'wp-1' }
  );
  assert.equal(antOut, 'anthropic-done');
  const firstAntSys = (anthropicBodies[0].system as Array<Record<string, unknown>>)[0];
  const firstAntTool = (anthropicBodies[0].tools as Array<Record<string, unknown>>)[0];
  assert.deepEqual(firstAntSys.cache_control, { type: 'ephemeral' });
  assert.deepEqual(firstAntTool.cache_control, { type: 'ephemeral' });
  assert.equal(anthropicUsages[1].cacheReadTokens, 800);

  // 2. OpenAI tool_calls loop + cached_tokens
  let openAiTurn = 0;
  let openAiCached = 0;
  const openai = createDirectApiProvider({
    provider: 'openai',
    apiKey: 'sk-oai-test',
    onUsage: (u) => {
      openAiCached += u.cacheReadTokens;
    },
    fetchImpl: (async () => {
      openAiTurn++;
      if (openAiTurn === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'ping_org', arguments: '{}' } }],
                },
              },
            ],
            usage: { prompt_tokens: 500, completion_tokens: 25, prompt_tokens_details: { cached_tokens: 320 } },
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { role: 'assistant', content: 'openai-done' } }],
          usage: { prompt_tokens: 540, completion_tokens: 15, prompt_tokens_details: { cached_tokens: 400 } },
        }),
        { status: 200 }
      );
    }) as typeof fetch,
  });
  assert.equal(await openai([{ role: 'user', content: 'Ping' }], [echoTool], 'fast'), 'openai-done');
  assert.equal(openAiCached, 720);

  // 3. Gemini functionCall -> functionResponse loop + schema sanitization
  let geminiTurn = 0;
  const geminiBodies: Array<Record<string, unknown>> = [];
  const gemini = createDirectApiProvider({
    provider: 'gemini',
    apiKey: 'gem-test',
    fetchImpl: (async (_url: unknown, init?: RequestInit) => {
      geminiTurn++;
      geminiBodies.push(JSON.parse(String(init?.body ?? '{}')));
      if (geminiTurn === 1) {
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ functionCall: { name: 'ping_org', args: {} } }] } }],
            usageMetadata: { promptTokenCount: 300, cachedContentTokenCount: 100, candidatesTokenCount: 20 },
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: 'gemini-done' }] } }],
          usageMetadata: { promptTokenCount: 350, cachedContentTokenCount: 250, candidatesTokenCount: 12 },
        }),
        { status: 200 }
      );
    }) as typeof fetch,
  });
  assert.equal(
    await gemini(
      [
        { role: 'system', content: 'Sys' },
        { role: 'user', content: 'Go' },
      ],
      [echoTool],
      'reasoning'
    ),
    'gemini-done'
  );
  const gemToolsJson = JSON.stringify(geminiBodies[0].tools);
  assert.equal(gemToolsJson.includes('$schema'), false);
  assert.equal(gemToolsJson.includes('additionalProperties'), false);
});

test('runEvalSuite scores 100/100 on trigger-handler-one-per-object and writes Markdown + JSON scorecards', async () => {
  assert.equal(EVAL_SCENARIOS.length, 6);
  const tmpOut = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-sdd-eval-out-'));

  try {
    const { report, jsonPath, markdownPath } = await runEvalSuite({
      scenarioIds: ['trigger-handler-one-per-object'],
      provider: 'anthropic',
      outputDir: tmpOut,
      completionDriverFactory: () => async (_messages, tools, _tier, meta) => {
        if (meta?.role === 'business-developer') {
          return JSON.stringify({
            featureTitle: 'DK Account Default Industry',
            businessSummary: 'Default Industry to Technology for DK Accounts when blank.',
            userStory: 'As a sales user I want DK Accounts defaulted to Technology.',
            acceptanceCriteria: ['DK Accounts with blank Industry default to Technology'],
            functionalRequirements: ['Default Industry in before trigger handler'],
            nonFunctionalRequirements: [],
            affectedDomains: ['trigger', 'apex'],
            edgeCases: [],
            assumptions: [],
            openQuestions: [],
            designDecisions: [],
            architectPrompt: 'Extend existing AccountTriggerHandler without creating a second Account trigger.',
          });
        }
        if (meta?.role === 'architect') {
          return JSON.stringify({
            architectureSummary: 'Extend existing AccountTriggerHandler.handleBefore and add unit test.',
            complexity: 'low',
            complexityRationale: 'Single handler extension.',
            suggestedBranchName: 'feat/dk-account-industry',
            detectedMockingPattern: 'StubProvider',
            existingFilesToRetrieve: ['force-app/main/default/classes/AccountTriggerHandler.cls'],
            openQuestions: [],
            designDecisions: [],
            developerPackages: [
              {
                id: 'wp-handler',
                specialty: 'apex-trigger',
                title: 'Extend AccountTriggerHandler',
                instructions: 'Preserve trim() and set Industry = Technology for DK.',
                requiredSkills: [],
                allowedFiles: [
                  'force-app/main/default/classes/AccountTriggerHandler.cls',
                  'force-app/main/default/classes/AccountTriggerHandler.cls-meta.xml',
                ],
                dependsOn: [],
              },
            ],
            testPackages: [
              {
                id: 'tp-handler',
                title: 'Test AccountTriggerHandler',
                instructions: 'Verify DK default and Name trim.',
                targetDeveloperPackages: ['wp-handler'],
                testClassNames: ['AccountTriggerHandlerTest'],
                allowedFiles: [
                  'force-app/main/default/classes/AccountTriggerHandlerTest.cls',
                  'force-app/main/default/classes/AccountTriggerHandlerTest.cls-meta.xml',
                ],
              },
            ],
          });
        }
        if (meta?.role === 'developer') {
          const editTool = tools.find((t) => t.name === 'edit_project_file')!;
          await editTool.execute({
            filePath: 'force-app/main/default/classes/AccountTriggerHandler.cls',
            target: 'if (acc.Name != null) {\n                acc.Name = acc.Name.trim();\n            }',
            replacement:
              "if (acc.Name != null) {\n                acc.Name = acc.Name.trim();\n            }\n            if (acc.BillingCountry == 'DK' && String.isBlank(acc.Industry)) {\n                acc.Industry = 'Technology';\n            }",
          });
          return JSON.stringify({
            packageId: 'wp-handler',
            status: 'completed',
            summary: 'Extended AccountTriggerHandler.handleBefore with DK Industry default.',
            filesWritten: ['force-app/main/default/classes/AccountTriggerHandler.cls'],
            entryPoints: ['AccountTriggerHandler.handleBefore'],
            mockableCollaborators: [],
            fixedClaims: [
              {
                filePath: 'force-app/main/default/classes/AccountTriggerHandler.cls',
                description: 'Added DK Industry default while preserving Name.trim()',
              },
            ],
            blockers: [],
          });
        }
        if (meta?.role === 'tester') {
          const writeTool = tools.find((t) => t.name === 'write_project_file')!;
          await writeTool.execute({
            filePath: 'force-app/main/default/classes/AccountTriggerHandlerTest.cls',
            content:
              "@IsTest\nprivate class AccountTriggerHandlerTest {\n    @IsTest static void defaultsDkIndustry() {\n        Account a = new Account(Name = ' Lego ', BillingCountry = 'DK');\n        AccountTriggerHandler.handleBefore(new List<Account>{ a }, null);\n        Assert.areEqual('Lego', a.Name);\n        Assert.areEqual('Technology', a.Industry);\n    }\n}\n",
          });
          await writeTool.execute({
            filePath: 'force-app/main/default/classes/AccountTriggerHandlerTest.cls-meta.xml',
            content:
              '<?xml version="1.0" encoding="UTF-8"?>\n<ApexClass xmlns="http://soap.sforce.com/2006/04/metadata">\n    <apiVersion>62.0</apiVersion>\n    <status>Active</status>\n</ApexClass>\n',
          });
          return JSON.stringify({
            packageId: 'tp-handler',
            passed: true,
            mockingPatternUsed: 'Pure SObject in-memory unit test',
            testClassesCreatedOrUpdated: ['AccountTriggerHandlerTest'],
            cliValidationExecuted: false,
            testsSummary: 'Verified DK Industry default and Name trim.',
            acceptanceCriteriaCoverage: [
              {
                criterion: 'DK Accounts with blank Industry default to Technology',
                coveredByTests: ['AccountTriggerHandlerTest.defaultsDkIndustry'],
                status: 'covered',
              },
            ],
            defectsForDeveloper: [],
          });
        }
        return JSON.stringify({
          approved: true,
          simplicityAssessment: 'Minimal surgical extension.',
          securityAndBulkificationAssessment: 'Bulkified with sharing.',
          testAndMockingAssessment: 'Modern Assert.areEqual without DML.',
          summary: 'Approved cleanly with full test coverage.',
          issues: [],
        });
      },
    });

    assert.equal(report.totalScenarios, 1);
    assert.equal(report.passedScenarios, 1, JSON.stringify(report.scenarios[0], null, 2));
    assert.equal(report.averageScore, 100);
    assert.equal(report.scenarios[0].score, 100);
    assert.ok(jsonPath && markdownPath);
    const md = formatEvalScorecardMarkdown(report);
    assert.match(md, /100\/100/);
    assert.match(md, /trigger-handler-one-per-object/);
  } finally {
    await fs.rm(tmpOut, { recursive: true, force: true });
  }
});

test('HarnessConfigSchema defaults Copilot sandbox on and buildCopilotSdkSandboxConfig maps policies', () => {
  const defaultCfg = HarnessConfigSchema.parse({});
  assert.equal(defaultCfg.sandbox.enabled, true);
  assert.equal(defaultCfg.sandbox.sandboxMcpServers, true);
  assert.equal(defaultCfg.sandbox.allowBypass, false);

  const sdkDefault = buildCopilotSdkSandboxConfig(defaultCfg.sandbox);
  assert.equal(sdkDefault.enabled, true);
  assert.equal(sdkDefault.addCurrentWorkingDirectory, true);
  assert.equal(sdkDefault.userPolicy, undefined);

  const customCfg = HarnessConfigSchema.parse({
    sandbox: {
      enabled: true,
      allowBypass: true,
      readonlyPaths: ['/etc/ssl'],
      readwritePaths: ['./force-app'],
      allowedHosts: ['login.salesforce.com'],
    },
  });
  const sdkCustom = buildCopilotSdkSandboxConfig(customCfg.sandbox);
  assert.equal(sdkCustom.enabled, true);
  assert.equal(sdkCustom.allowBypass, true);
  assert.deepEqual(sdkCustom.userPolicy?.filesystem?.readonlyPaths, ['/etc/ssl']);
  assert.deepEqual(sdkCustom.userPolicy?.filesystem?.readwritePaths, ['./force-app']);
  assert.deepEqual(sdkCustom.userPolicy?.network?.allowedHosts, ['login.salesforce.com']);

  const disabledSdk = buildCopilotSdkSandboxConfig({ ...defaultCfg.sandbox, enabled: false });
  assert.deepEqual(disabledSdk, { enabled: false });

  const prevEnv = process.env.SF_SDD_SANDBOX;
  try {
    process.env.SF_SDD_SANDBOX = 'false';
    assert.deepEqual(buildCopilotSdkSandboxConfig(defaultCfg.sandbox), { enabled: false });
  } finally {
    if (prevEnv === undefined) delete process.env.SF_SDD_SANDBOX;
    else process.env.SF_SDD_SANDBOX = prevEnv;
  }

  const html = getUiHtml('http');
  assert.ok(html.includes('id="openSandboxesFromSettingsBtn"'));
  assert.ok(html.includes('data-nav="sandboxes"'));
  assert.ok(html.includes('id="view-sandboxes"'));
  assert.ok(html.includes('id="dkImageInput"'));
  assert.ok(html.includes('id="liveActivityStream"'));
  assert.ok(html.includes('id="feedRoleFilter"'));
});

test('Docker sandbox mode configures docker run args and disables Copilot OS sandbox', () => {
  const dockerCfg = HarnessConfigSchema.parse({
    sandbox: {
      mode: 'docker',
      docker: {
        image: 'salesforce/cli:latest-slim',
        networkMode: 'bridge',
        memoryLimit: '4g',
        cpuLimit: '2',
        mountMode: 'ro',
        workdir: '/app',
        autoRemove: true,
        extraArgs: ['--pids-limit=128'],
      },
    },
  });

  assert.equal(dockerCfg.sandbox.mode, 'docker');
  assert.deepEqual(buildCopilotSdkSandboxConfig(dockerCfg.sandbox), { enabled: false });

  const args = buildDockerRunArgs(dockerCfg.sandbox.docker, '/tmp/my-sf-repo', 'sf', ['org', 'list']);
  assert.ok(args.includes('--rm'));
  assert.ok(args.includes('bridge'));
  assert.ok(args.includes('4g'));
  assert.ok(args.includes('--pids-limit=128'));
  assert.equal(args[args.length - 4], 'salesforce/cli:latest-slim');
  assert.deepEqual(args.slice(-3), ['sf', 'org', 'list']);
});

test('Async post-run evaluation: collects friction, runs read-only evaluation agent, and updates proposal status', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-sdd-imp-test-'));
  try {
    const fakeSession = {
      id: 'spec-test-friction-1',
      featureTitle: 'Add Tiered Discount',
      featureRequest: 'Add tiered discount logic on Account',
      attachedFiles: [],
      status: 'completed' as const,
      currentStage: 'completed' as const,
      developerHandovers: [
        {
          packageId: 'pkg-1',
          status: 'blocked' as const,
          summary: 'Missing clarity on discount threshold',
          filesWritten: [],
          entryPoints: [],
          mockableCollaborators: [],
          fixedClaims: [],
          blockers: [
            {
              id: 'b1',
              question: 'Should Gold tier apply 15% or 20%?',
              category: 'business-rule' as const,
              blockingFiles: ['AccountService.cls'],
            },
          ],
        },
      ],
      reviewOverride: {
        reason: 'Accepted minor naming issue for now',
        overriddenAt: new Date().toISOString(),
        overriddenIssuesCount: 1,
      },
      transcript: '> **Repeated Failure Detected:** Injecting oscillation-breaker escalation guidance into retry prompt.\n',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const report = collectFrictionFromSession(fakeSession, [], 'SDD');
    assert.ok(report.moments.length >= 3);
    assert.ok(report.moments.some((m) => m.kind === 'blocker'));
    assert.ok(report.moments.some((m) => m.kind === 'override'));
    assert.ok(report.moments.some((m) => m.kind === 'retry'));

    let passedToolsLength = -1;
    const result = await evaluateRunFriction(tmpRoot, report, async (_messages, tools) => {
      passedToolsLength = tools.length;
      return JSON.stringify({
        proposals: [
          {
            title: 'Præcisér rabat-regler i Business Developer prompt',
            summary: 'Business Developer bør altid afklare eksakte procentsatser før Architect.',
            targetType: 'agent-prompt',
            targetName: '.agent/roles/business-developer.md',
            stage: 'business-developer',
            problemDescription: 'Developer blev blokeret fordi rabat-satser ikke var specificeret.',
            proposedChange: 'Tilføj tjekliste: "Bekræft altid eksakte tærskelværdier og procentsatser."',
            priority: 'high',
            relatedMomentIndices: [0],
          },
        ],
      });
    });

    assert.equal(passedToolsLength, 0, 'Evaluation agent must not receive any write/tool definitions');
    assert.equal(result.createdProposals.length, 1);
    assert.equal(result.createdProposals[0].status, 'new');
    assert.equal(result.createdProposals[0].priority, 'high');

    // Add a low-priority proposal directly and verify sorting
    await addImprovementProposals(tmpRoot, [
      {
        title: 'Low prio note',
        summary: 'Minor checklist improvement',
        targetType: 'guardrail',
        source: { runId: 'spec-test-friction-1', flowType: 'SDD' },
        problemDescription: 'Minor issue',
        proposedChange: 'Add minor rule',
        frictionMoments: [],
        priority: 'low',
      },
    ]);

    const all = await listImprovementProposals(tmpRoot);
    assert.equal(all.length, 2);
    assert.equal(all[0].priority, 'high');
    assert.equal(all[1].priority, 'low');

    const rejected = await updateImprovementProposalStatus(tmpRoot, all[0].id, 'rejected', 'Allerede dækket');
    assert.equal(rejected?.status, 'rejected');
    assert.equal(rejected?.rejectionNote, 'Allerede dækket');

    const html = getUiHtml('http');
    assert.ok(html.includes('data-nav="improvements"'));
    assert.ok(html.includes('id="view-improvements"'));
    assert.ok(html.includes('id="navCountImprovements"'));
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('applySkillProposal creates new skill and updates existing skill on accept', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-sdd-skill-apply-'));
  try {
    const [createdProposal] = await addImprovementProposals(tmpRoot, [
      {
        title: 'Apex Trigger Recursion Guard',
        summary: 'Prevent recursive trigger execution with a static Set<Id>.',
        targetType: 'skill',
        targetName: 'apex-recursion-guard',
        skillAction: 'create',
        source: { runId: 'spec-1', flowType: 'SDD' },
        problemDescription: 'Agents forgot recursion guard on update triggers.',
        proposedChange: 'Always track processed IDs in a static Set<Id>.',
        frictionMoments: [],
        priority: 'high',
      },
    ]);

    const createRes = await applySkillProposal(tmpRoot, createdProposal);
    assert.equal(createRes.actionApplied, 'created');
    assert.equal(createRes.relativePath, '.agent/skills/apex-recursion-guard/SKILL.md');
    const createdMd = await fs.readFile(createRes.filePath, 'utf-8');
    assert.match(createdMd, /^---\nname: apex-recursion-guard/m);
    assert.match(createdMd, /Always track processed IDs in a static Set<Id>\./);

    const allAfterUpdate = await addImprovementProposals(tmpRoot, [
      {
        title: 'Add Bulk Test Rule',
        summary: 'Require 251 records in bulk tests.',
        targetType: 'skill',
        targetName: 'apex-recursion-guard',
        skillAction: 'update',
        source: { runId: 'spec-2', flowType: 'SDD' },
        problemDescription: 'Tests only inserted 1 record.',
        proposedChange: '## Learned Rule: Bulk Testing\nInsert at least 251 records.',
        frictionMoments: [],
        priority: 'medium',
      },
    ]);
    const updateProposal = allAfterUpdate.find((p) => p.title === 'Add Bulk Test Rule');
    assert.ok(updateProposal);

    const updateRes = await applySkillProposal(tmpRoot, updateProposal);
    assert.equal(updateRes.actionApplied, 'updated');
    const updatedMd = await fs.readFile(updateRes.filePath, 'utf-8');
    assert.match(updatedMd, /Always track processed IDs in a static Set<Id>\./);
    assert.match(updatedMd, /## Learned Rule: Bulk Testing/);

    // Re-applying same update is idempotent (does not duplicate section)
    await applySkillProposal(tmpRoot, updateProposal);
    const afterIdempotentMd = await fs.readFile(updateRes.filePath, 'utf-8');
    assert.equal(afterIdempotentMd, updatedMd);

    // Verify PATCH /api/improvements applies skill when status === 'accepted'
    const server = await startWebUiServer(tmpRoot, { openBrowser: false, persistWorkspace: false, skipOrgLookup: true });
    try {
      const [apiProp] = await addImprovementProposals(tmpRoot, [
        {
          title: 'SOQL With Security Enforced',
          summary: 'Require WITH USER_MODE in SOQL.',
          targetType: 'skill',
          targetName: 'soql-user-mode',
          skillAction: 'create',
          source: { runId: 'spec-3', flowType: 'SDD' },
          problemDescription: 'SOQL lacked USER_MODE.',
          proposedChange: 'Always include WITH USER_MODE in SOQL queries.',
          frictionMoments: [],
          priority: 'high',
        },
      ]);
      const patchRes = await fetch(`${server.url}/api/improvements`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: apiProp.id, status: 'accepted' }),
      });
      assert.equal(patchRes.status, 200);
      const patchJson = (await patchRes.json()) as {
        updated: { status: string; appliedSkillPath?: string };
        appliedSkill?: { actionApplied: string; relativePath: string };
      };
      assert.equal(patchJson.updated.status, 'accepted');
      assert.equal(patchJson.updated.appliedSkillPath, '.agent/skills/soql-user-mode/SKILL.md');
      assert.equal(patchJson.appliedSkill?.actionApplied, 'created');
      const diskContent = await fs.readFile(path.join(tmpRoot, '.agent', 'skills', 'soql-user-mode', 'SKILL.md'), 'utf-8');
      assert.match(diskContent, /WITH USER_MODE/);
    } finally {
      await server.close();
    }
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('createDirectApiProvider retries transient 429 responses and respects AbortSignal', async () => {
  const { createDirectApiProvider } = await import('../src/providers/directApiProviders.ts');
  let attempts = 0;
  const mockFetch = (async () => {
    attempts += 1;
    if (attempts < 3) {
      return new Response('rate limited', { status: 429, headers: { 'retry-after': '0' } });
    }
    return new Response(
      JSON.stringify({
        choices: [{ message: { role: 'assistant', content: 'ok after retry' } }],
        usage: { prompt_tokens: 10, completion_tokens: 2 },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  const provider = createDirectApiProvider({
    provider: 'openai',
    apiKey: 'test-key',
    maxHttpRetries: 3,
    retryBaseDelayMs: 1,
    fetchImpl: mockFetch,
  });

  const out = await provider([{ role: 'user', content: 'hi' }], [], 'fast');
  assert.equal(out, 'ok after retry');
  assert.equal(attempts, 3);

  const ac = new AbortController();
  ac.abort(new Error('user cancelled'));
  await assert.rejects(
    () => provider([{ role: 'user', content: 'hi' }], [], 'fast', { signal: ac.signal }),
    /user cancelled/
  );
});

test('execCommandWithSandbox runs host command when mode is none and respects docker mode', async () => {
  const { execCommandWithSandbox } = await import('../src/core/dockerSandbox.ts');
  const hostRes = await execCommandWithSandbox(
    {
      mode: 'none',
      enabled: false,
      addCurrentWorkingDirectory: true,
      sandboxMcpServers: true,
      sandboxLspServers: true,
      sandboxExtensions: true,
      allowBypass: false,
      allowDevToolAccess: true,
      readonlyPaths: [],
      readwritePaths: [],
      allowedHosts: [],
    },
    process.cwd(),
    process.execPath,
    ['-e', 'console.log("sandbox-host-ok")']
  );
  assert.equal(hostRes.exitCode, 0);
  assert.match(hostRes.stdout, /sandbox-host-ok/);
});

test('isProductionOrg blocks production/devhub orgs and HarnessConfigSchema validates orgStrategy', async () => {
  const { isProductionOrg } = await import('../src/tools/sfCliTool.ts');
  assert.equal(isProductionOrg({ username: 'admin@prod.com', type: 'Org', isSandbox: false }), true);
  assert.equal(isProductionOrg({ username: 'hub@prod.com', type: 'Dev Hub' }), true);
  assert.equal(isProductionOrg(undefined, 'production'), true);
  assert.equal(isProductionOrg({ username: 'dev@sb.com', type: 'Sandbox', isSandbox: true }), false);
  assert.equal(isProductionOrg({ username: 'test@scratch.com', type: 'Scratch Org', isScratch: true }), false);

  const parsed = HarnessConfigSchema.parse({
    orgStrategy: 'scratch-org',
    validation: { runLocalTestsOnMetadataChanges: true, requireTriggerCoverage: true },
  });
  assert.equal(parsed.orgStrategy, 'scratch-org');
  assert.equal(parsed.validation.runLocalTestsOnMetadataChanges, true);
  assert.equal(parsed.validation.requireTriggerCoverage, true);
});

test('handleMcpRequest serves initialize, tools/list, and sf_sdd_get_config for Antigravity', async () => {
  const { handleMcpRequest } = await import('../src/adapters/mcp/mcpServer.ts');
  const initResp = (await handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'initialize' }, process.cwd())) as {
    result: { serverInfo: { name: string } };
  };
  assert.equal(initResp.result.serverInfo.name, 'sf-sdd-agent-harness');

  const listResp = (await handleMcpRequest({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, process.cwd())) as {
    result: { tools: Array<{ name: string }> };
  };
  const names = listResp.result.tools.map((t) => t.name);
  assert.ok(names.includes('sf_sdd_get_config'));
  assert.ok(names.includes('sf_sdd_preflight'));
  assert.ok(names.includes('sf_sdd_validate'));

  const callResp = (await handleMcpRequest(
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'sf_sdd_get_config', arguments: {} } },
    process.cwd()
  )) as { result: { content: Array<{ text: string }> } };
  const cfg = JSON.parse(callResp.result.content[0].text) as { orgStrategy: string };
  assert.equal(cfg.orgStrategy, 'shared-sandbox');
});
