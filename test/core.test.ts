import * as assert from 'node:assert/strict';
import * as fsSync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { after, test } from 'node:test';

const TEST_SPECS_ROOT = fsSync.mkdtempSync(path.join(os.tmpdir(), 'billes-harness-test-specs-'));
if (!process.env.BILLES_SPECS_ROOT) {
  process.env.BILLES_SPECS_ROOT = TEST_SPECS_ROOT;
}
after(async () => {
  await fs.rm(TEST_SPECS_ROOT, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
});
import { ROLE_POLICIES, isToolAllowed, resolveEffectiveTier } from '../src/config/agentPolicies.ts';
import { getUiHtml } from '../src/adapters/ui/uiHtml.ts';
import { UiEvent, WebUiHostAdapter } from '../src/adapters/ui/webUiHostAdapter.ts';
import { runHarnessPipeline } from '../src/core/harnessOrchestrator.ts';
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
import {
  coordinateDeveloperWorktrees,
  synthesizeTestPackagesFromDeveloperOutput,
} from '../src/core/stages/coordinatorStage.ts';
import { createDevTestCycleState } from '../src/core/stages/devTestStage.ts';
import { TesterReportSchema } from '../src/config/schemas/testerReport.ts';
import {
  addImprovementProposals,
  listImprovementProposals,
  updateImprovementProposalStatus,
} from '../src/core/improvementStore.ts';
import { collectFrictionFromSession, createLiveFrictionTracker } from '../src/core/frictionCollector.ts';
import { evaluateRunFriction } from '../src/core/evaluationAgent.ts';
import { applySkillProposal } from '../src/core/skillApplier.ts';
import { routeFailuresToPackages } from '../src/core/gates/errorRouter.ts';
import { loadRoleReferences } from '../src/core/referenceLoader.ts';
import { discoverSkills, indexRoleSkills, loadSkillContent, preloadRoleSkills } from '../src/core/skillLoader.ts';
import { createSpecId, listSpecSessions, loadSpecSession } from '../src/core/specStore.ts';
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

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-harness-quality-'));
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

    await fs.writeFile(path.join(tmpDir, 'harness.config.json'), JSON.stringify(cfg), 'utf-8');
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

test('agentAssets resolves bundled .agent/ skills and references when run from an external Salesforce project', async () => {
  const externalSfProject = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-external-proj-'));
  try {
    // Even if the target repo has stale/conflicting .agent/ files, harness repo assets win
    await fs.mkdir(path.join(externalSfProject, '.agent', 'roles'), { recursive: true });
    await fs.mkdir(path.join(externalSfProject, '.agent', 'skills', 'platform-apex-generate'), { recursive: true });
    await fs.mkdir(path.join(externalSfProject, '.agent', 'references'), { recursive: true });
    await fs.writeFile(path.join(externalSfProject, '.agent', 'roles', 'developer.md'), 'STALE TARGET REPO DEVELOPER');
    await fs.writeFile(
      path.join(externalSfProject, '.agent', 'skills', 'platform-apex-generate', 'SKILL.md'),
      '---\nname: platform-apex-generate\ndescription: Stale\n---\nSTALE TARGET SKILL'
    );
    await fs.writeFile(
      path.join(externalSfProject, '.agent', 'references', 'shared-sandbox.md'),
      'STALE TARGET REFERENCE'
    );

    const skills = await discoverSkills(externalSfProject);
    assert.ok(skills.some((s) => s.name === 'platform-apex-generate'));

    const apexSkill = await loadSkillContent(externalSfProject, 'platform-apex-generate');
    assert.match(apexSkill, /platform-apex-generate/);
    assert.doesNotMatch(apexSkill, /STALE TARGET SKILL/);

    const ref = await loadRoleReferences(externalSfProject, ['shared-sandbox']);
    assert.match(ref, /Shared Development Sandbox Reference/);
    assert.doesNotMatch(ref, /STALE TARGET REFERENCE/);

    const { resolveAgentFile } = await import('../src/core/agentAssets.ts');
    const devRolePath = await resolveAgentFile(externalSfProject, 'roles', 'developer.md');
    const devRoleContent = await fs.readFile(devRolePath, 'utf-8');
    assert.match(devRoleContent, /Senior Salesforce Developer/);
    assert.doesNotMatch(devRoleContent, /STALE TARGET REPO DEVELOPER/);
  } finally {
    await fs.rm(externalSfProject, { recursive: true, force: true });
  }
});

test('specStore persists open/completed specs with attached files for history and resume', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-harness-specstore-'));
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

test('specStore stores specs under BILLES_SPECS_ROOT/<project-key> and migrates legacy .harness/specs', async () => {
  const tmpProject = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-harness-proj-'));
  const tmpSpecsRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-harness-specs-root-'));
  const prevEnv = process.env.BILLES_SPECS_ROOT;
  process.env.BILLES_SPECS_ROOT = tmpSpecsRoot;

  try {
    const legacyDir = path.join(tmpProject, '.harness', 'specs');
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
    if (prevEnv === undefined) delete process.env.BILLES_SPECS_ROOT;
    else process.env.BILLES_SPECS_ROOT = prevEnv;
    await fs.rm(tmpProject, { recursive: true, force: true });
    await fs.rm(tmpSpecsRoot, { recursive: true, force: true });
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

test('loadSfdxProjectInfo and createSwarmPlanSchema support multi-package enterprise SFDX repositories', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-harness-multipkg-'));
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

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-harness-preflight-'));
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

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-harness-fp-'));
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

test('Async post-run evaluation: collects friction, runs read-only evaluation agent, and updates proposal status', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-harness-imp-test-'));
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
    assert.ok(html.includes('improvements'));
    assert.ok(html.includes('view-improvements'));
    assert.ok(html.includes('navCountImprovements'));
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('applySkillProposal creates new skill and updates existing skill on accept', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-harness-skill-apply-'));
  const targetWorkspace = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-target-ws-'));
  const prevAgentRoot = process.env.BILLES_AGENT_ROOT;
  process.env.BILLES_AGENT_ROOT = path.join(tmpRoot, '.agent');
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
        headers: { 'Content-Type': 'application/json', 'X-Billes-Token': server.authToken },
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

      // Verify applying a skill for a separate target workspace writes to harness agent root, not targetWorkspace
      const [externalProp] = await addImprovementProposals(targetWorkspace, [
        {
          title: 'External Workspace Isolation',
          summary: 'Skills must live in harness repo, not target workspace.',
          targetType: 'skill',
          targetName: 'external-ws-isolation',
          skillAction: 'create',
          source: { runId: 'spec-4', flowType: 'SDD' },
          problemDescription: 'Target workspace was polluted.',
          proposedChange: 'Keep skills in harness repo.',
          frictionMoments: [],
          priority: 'high',
        },
      ]);
      const extRes = await applySkillProposal(targetWorkspace, externalProp);
      assert.ok(extRes.filePath.startsWith(path.join(tmpRoot, '.agent')));
      await assert.rejects(() => fs.access(path.join(targetWorkspace, '.agent')));
    } finally {
      await server.close();
    }
  } finally {
    if (prevAgentRoot === undefined) {
      delete process.env.BILLES_AGENT_ROOT;
    } else {
      process.env.BILLES_AGENT_ROOT = prevAgentRoot;
    }
    await fs.rm(tmpRoot, { recursive: true, force: true });
    await fs.rm(targetWorkspace, { recursive: true, force: true });
  }
});

test('handleMcpRequest serves initialize, tools/list, and billes_get_config for Antigravity', async () => {
  const { handleMcpRequest } = await import('../src/adapters/mcp/mcpServer.ts');
  const initResp = (await handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'initialize' }, process.cwd())) as {
    result: { serverInfo: { name: string } };
  };
  assert.equal(initResp.result.serverInfo.name, 'billes-agent-harness');

  const listResp = (await handleMcpRequest({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, process.cwd())) as {
    result: { tools: Array<{ name: string }> };
  };
  const names = listResp.result.tools.map((t) => t.name);
  assert.ok(names.includes('billes_get_config'));
  assert.ok(names.includes('billes_preflight'));
  assert.ok(names.includes('billes_validate'));

  const callResp = (await handleMcpRequest(
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'billes_get_config', arguments: {} } },
    process.cwd()
  )) as { result: { content: Array<{ text: string }> } };
  const cfg = JSON.parse(callResp.result.content[0].text) as { orgStrategy: string };
  assert.equal(cfg.orgStrategy, 'shared-sandbox');
});

test('createLiveFrictionTracker.wrapAdapter preserves class prototype methods like streamText', () => {
  const emitted: string[] = [];
  const adapter = new WebUiHostAdapter(process.cwd(), undefined, undefined, (ev) => {
    if (ev.type === 'markdown') emitted.push(ev.chunk);
  });
  const tracker = createLiveFrictionTracker();
  const wrapped = tracker.wrapAdapter(adapter);
  assert.equal(typeof wrapped.streamText, 'function');
  wrapped.streamText('hello');
  assert.deepEqual(emitted, ['hello']);
});

test('computeContextWindowBreakdown populates detailed systemParts and per-tool token breakdown', () => {
  const breakdown = computeContextWindowBreakdown({
    role: 'developer',
    model: 'claude-sonnet-4-5',
    messages: [
      {
        role: 'system',
        content: 'Follow Apex rules.\n\n## Preloaded Skills\nUse bulkification.\n\n## References\nShared sandbox.',
      },
      { role: 'user', content: 'Implement AccountGoldTierHandler' },
    ],
    tools: [
      {
        name: 'write_project_file',
        description: 'Write a file inside allowedFiles',
        inputSchema: { type: 'object', properties: { filePath: { type: 'string' }, content: { type: 'string' } } },
        execute: async () => ({}),
      },
      {
        name: 'sf_cli',
        description: 'Run Salesforce CLI',
        inputSchema: { type: 'object', properties: { command: { type: 'string' } } },
        execute: async () => ({}),
      },
    ],
    actualInputTokens: 500,
  });

  assert.equal(breakdown.calibrated, true);
  assert.equal(breakdown.totalTokens, 500);
  assert.ok(breakdown.details);
  assert.ok(breakdown.details.systemParts.length >= 2);
  assert.ok((breakdown.details.userParts?.length ?? 0) >= 1);
  assert.equal(breakdown.details.toolItems.length, 2);
  assert.equal(breakdown.details.messageCounts.user, 1);

  const sddBreakdown = computeContextWindowBreakdown({
    role: 'architect',
    model: 'claude-sonnet-4-5',
    messages: [
      {
        role: 'system',
        content: 'You are Solution Architect.\n\nAvailable skills:\n- apex: Apex rules\n\nFEATURE CONSTRAINT: None',
      },
      {
        role: 'user',
        content:
          'Plan the feature.\n\nRespond EXCLUSIVELY with valid JSON matching this schema:\n{"type":"object"}\n\nFEATURE REQUEST:\nBuild Account sync.\n\nATTACHED FILES:\n- spec.md',
      },
    ],
    tools: [],
    toolResultsTokens: 1200,
    toolResultsByTool: {
      read_project_file: 900,
      search_project_files: 300,
    },
  });
  assert.ok(sddBreakdown.details?.systemParts.some((p) => p.name === 'Available Skills Index'));
  assert.ok(sddBreakdown.details?.systemParts.some((p) => p.name === 'Feature Constraints'));
  assert.ok(sddBreakdown.details?.userParts?.some((p) => p.name === 'JSON Output Schema'));
  assert.ok(sddBreakdown.details?.userParts?.some((p) => p.name === 'Feature Request'));
  assert.ok(sddBreakdown.details?.userParts?.some((p) => p.name === 'Attached Files'));
  assert.equal(sddBreakdown.details?.toolResultItems?.[0]?.name, 'read_project_file');
  assert.equal(sddBreakdown.details?.toolResultItems?.[0]?.tokens, 900);
});

test('selfUpdater checks GitHub Releases and applies archive updates with dependency detection', async () => {
  const {
    applyGitHubReleaseUpdate,
    checkForGitHubReleaseUpdate,
    compareSemver,
  } = await import('../src/core/selfUpdater.ts');

  assert.ok(compareSemver('v0.2.0', '0.1.0') > 0);
  assert.equal(compareSemver('v0.1.0', '0.1.0'), 0);
  assert.ok(compareSemver('0.1.0', '0.1.1') < 0);

  const tmpHarnessRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-self-update-'));
  try {
    await fs.mkdir(path.join(tmpHarnessRoot, 'dist'), { recursive: true });
    await fs.mkdir(path.join(tmpHarnessRoot, '.agent', 'skills'), { recursive: true });
    await fs.writeFile(path.join(tmpHarnessRoot, 'dist', 'cli.js'), 'old-cli', 'utf-8');
    await fs.writeFile(
      path.join(tmpHarnessRoot, 'package.json'),
      JSON.stringify({ name: 'billes-agent-harness', version: '0.1.0', dependencies: { zod: '^4.0.0' } }),
      'utf-8'
    );

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith('/releases/latest')) {
        return new Response(
          JSON.stringify({
            tag_name: 'v0.2.0',
            html_url: 'https://github.com/Andreasb95/billes-agent-harness/releases/tag/v0.2.0',
            body: 'Release notes',
            assets: [
              {
                name: 'billes-agent-harness-v0.2.0.tar.gz',
                browser_download_url: 'https://example.invalid/billes-agent-harness-v0.2.0.tar.gz',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(Buffer.from('fake-tar-gz'), { status: 200 });
    };

    const check = await checkForGitHubReleaseUpdate({
      harnessRoot: tmpHarnessRoot,
      fetchFn: mockFetch,
    });
    assert.equal(check.currentVersion, '0.1.0');
    assert.equal(check.latestVersion, '0.2.0');
    assert.equal(check.updateAvailable, true);
    assert.equal(check.assetName, 'billes-agent-harness-v0.2.0.tar.gz');

    let installedDeps = false;
    const result = await applyGitHubReleaseUpdate({
      harnessRoot: tmpHarnessRoot,
      fetchFn: mockFetch,
      extractTarGzFn: async (_archivePath, destDir) => {
        await fs.mkdir(path.join(destDir, 'dist'), { recursive: true });
        await fs.mkdir(path.join(destDir, '.agent', 'skills'), { recursive: true });
        await fs.writeFile(path.join(destDir, 'dist', 'cli.js'), 'new-cli-v0.2.0', 'utf-8');
        await fs.writeFile(path.join(destDir, '.agent', 'skills', 'new.md'), '# New skill', 'utf-8');
        await fs.writeFile(
          path.join(destDir, 'package.json'),
          JSON.stringify({
            name: 'billes-agent-harness',
            version: '0.2.0',
            dependencies: { zod: '^4.1.0' },
          }),
          'utf-8'
        );
      },
      installDepsFn: async () => {
        installedDeps = true;
      },
    });

    assert.equal(result.updated, true);
    assert.equal(result.previousVersion, '0.1.0');
    assert.equal(result.newVersion, '0.2.0');
    assert.equal(result.dependenciesUpdated, true);
    assert.equal(installedDeps, true);
    assert.equal(await fs.readFile(path.join(tmpHarnessRoot, 'dist', 'cli.js'), 'utf-8'), 'new-cli-v0.2.0');
    assert.equal(await fs.readFile(path.join(tmpHarnessRoot, '.agent', 'skills', 'new.md'), 'utf-8'), '# New skill');
  } finally {
    await fs.rm(tmpHarnessRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }).catch(() => {});
  }
});

test('agents config disables skills and appends project-specific roleInstructions', async () => {
  const { saveHarnessConfig } = await import('../src/config/schemas/qualityConfig.ts');
  const { indexRoleSkills, preloadRoleSkills } = await import('../src/core/skillLoader.ts');
  const { readRoleMd } = await import('../src/core/stages/pipelineHelpers.ts');

  const tmpWs = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-agents-cfg-'));
  try {
    await saveHarnessConfig(tmpWs, {
      agents: {
        disabledSkills: ['triggers'],
        roleSkills: {
          tester: ['flows'],
        },
        roleRequiredSkills: {
          developer: ['flows'],
        },
        roleInstructions: {
          developer: 'Always use Nebula Logger in Apex classes.',
        },
      },
    });

    const indexed = await indexRoleSkills(tmpWs, ['triggers', 'flows']);
    assert.ok(!indexed.includes('- triggers:'));
    assert.ok(indexed.includes('- flows:'));

    const testerIndexed = await indexRoleSkills(
      tmpWs,
      ['platform-apex-test-generate', 'platform-soql-query'],
      { role: 'tester' }
    );
    assert.ok(testerIndexed.includes('- platform-apex-test-generate:'));
    assert.ok(!testerIndexed.includes('- platform-soql-query:'));
    assert.ok(testerIndexed.includes('- flows:'));

    const preloaded = await preloadRoleSkills(tmpWs, ['triggers', 'flows']);
    assert.ok(!preloaded.includes('### Skill: triggers'));
    assert.ok(preloaded.includes('### Skill: flows'));

    const devPrompt = await readRoleMd(tmpWs, 'developer');
    assert.ok(devPrompt.includes('### Skill: flows'));
    assert.ok(devPrompt.includes('Project-Specific Role Instructions'));
    assert.ok(devPrompt.includes('Always use Nebula Logger in Apex classes.'));
  } finally {
    await fs.rm(tmpWs, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }).catch(() => {});
  }
});

test('SwarmPlanSchema allows empty testPackages and Coordinator merges worktrees and synthesizes TestPackages', async () => {
  const plan = SwarmPlanSchema.parse({
    architectureSummary: 'Service and trigger split into independent developer packages.',
    complexity: 'medium',
    complexityRationale: 'Two independent components.',
    suggestedBranchName: 'feature/coord-test',
    detectedMockingPattern: 'System.StubProvider',
    developerPackages: [
      {
        id: 'wp-service',
        specialty: 'apex-backend',
        title: 'Account Tier Service',
        instructions: 'Implement AccountTierService class.',
        allowedFiles: [
          'force-app/main/default/classes/AccountTierService.cls',
          'force-app/main/default/classes/AccountTierService.cls-meta.xml',
        ],
        dependsOn: [],
      },
      {
        id: 'wp-lwc',
        specialty: 'lwc-frontend',
        title: 'Tier Badge LWC',
        instructions: 'Implement tierBadge LWC component.',
        allowedFiles: [
          'force-app/main/default/lwc/tierBadge/tierBadge.js',
          'force-app/main/default/lwc/tierBadge/tierBadge.js-meta.xml',
        ],
        dependsOn: ['wp-service'],
      },
    ],
    testPackages: [],
  });
  assert.equal(plan.testPackages.length, 0);

  const primaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-coord-primary-'));
  const wt1 = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-coord-wt1-'));
  const wt2 = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-coord-wt2-'));
  let wt1Cleaned = false;
  let wt2Cleaned = false;

  try {
    await fs.mkdir(path.join(wt1, 'force-app/main/default/classes'), { recursive: true });
    await fs.writeFile(
      path.join(wt1, 'force-app/main/default/classes/AccountTierService.cls'),
      'public class AccountTierService {}',
      'utf-8'
    );
    await fs.writeFile(
      path.join(wt1, 'force-app/main/default/classes/AccountTierService.cls-meta.xml'),
      '<ApexClass xmlns="http://soap.sforce.com/2006/04/metadata"><apiVersion>62.0</apiVersion></ApexClass>',
      'utf-8'
    );

    await fs.mkdir(path.join(wt2, 'force-app/main/default/lwc/tierBadge'), { recursive: true });
    await fs.writeFile(
      path.join(wt2, 'force-app/main/default/lwc/tierBadge/tierBadge.js'),
      'export default class TierBadge {}',
      'utf-8'
    );

    const state = createDevTestCycleState(plan, undefined, new Set());
    const result = await coordinateDeveloperWorktrees({
      primaryWorkspaceRoot: primaryRoot,
      plan,
      state,
      worktreeResults: [
        {
          packageId: 'wp-service',
          worktreeRoot: wt1,
          isGitWorktree: false,
          writtenFiles: [
            'force-app/main/default/classes/AccountTierService.cls',
            'force-app/main/default/classes/AccountTierService.cls-meta.xml',
          ],
          cleanup: async () => {
            wt1Cleaned = true;
          },
        },
        {
          packageId: 'wp-lwc',
          worktreeRoot: wt2,
          isGitWorktree: false,
          writtenFiles: ['force-app/main/default/lwc/tierBadge/tierBadge.js'],
          cleanup: async () => {
            wt2Cleaned = true;
          },
        },
      ],
      handovers: [
        {
          packageId: 'wp-service',
          status: 'completed',
          summary: 'Implemented AccountTierService.',
          filesWritten: ['force-app/main/default/classes/AccountTierService.cls'],
          entryPoints: ['AccountTierService.assignTier'],
          mockableCollaborators: [],
          fixedClaims: [],
          blockers: [],
          notesForTester: 'Verify tier assignment.',
        },
      ],
      packagePrefixes: ['force-app/'],
    });

    assert.equal(wt1Cleaned, true);
    assert.equal(wt2Cleaned, true);
    assert.equal(result.conflicts.length, 0);
    assert.equal(result.mergedFiles.length, 3);
    assert.equal(result.synthesizedTestPackages, true);
    assert.equal(result.testPackages.length, 2);
    assert.equal(result.testPackages[0].id, 'tp-service');
    assert.deepEqual(result.testPackages[0].testClassNames, ['AccountTierServiceTest']);
    assert.ok(result.testPackages[0].allowedFiles.includes('force-app/main/default/classes/AccountTierServiceTest.cls'));
    assert.ok(result.testPackages[1].allowedFiles.includes('force-app/main/default/lwc/tierBadge/__tests__/tierBadge.test.js'));

    const mergedApex = await fs.readFile(
      path.join(primaryRoot, 'force-app/main/default/classes/AccountTierService.cls'),
      'utf-8'
    );
    assert.equal(mergedApex, 'public class AccountTierService {}');
  } finally {
    await fs.rm(primaryRoot, { recursive: true, force: true }).catch(() => {});
    await fs.rm(wt1, { recursive: true, force: true }).catch(() => {});
    await fs.rm(wt2, { recursive: true, force: true }).catch(() => {});
  }
});

test('resolveExistingApexTestClasses drops non-existent planned test classes and discovers @IsTest files', async () => {
  const { resolveExistingApexTestClasses } = await import('../src/core/stages/devTestStage.ts');
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-resolve-tests-'));
  try {
    const classesDir = path.join(tmpRoot, 'force-app', 'main', 'default', 'classes');
    await fs.mkdir(classesDir, { recursive: true });
    await fs.writeFile(
      path.join(classesDir, 'ActualServiceTest.cls'),
      '@IsTest\nprivate class ActualServiceTest {\n  @IsTest static void testIt() {}\n}\n',
      'utf-8'
    );
    await fs.writeFile(
      path.join(classesDir, 'ActualService.cls'),
      'public class ActualService {}\n',
      'utf-8'
    );

    const res = await resolveExistingApexTestClasses(
      tmpRoot,
      ['MissingGhostTest', 'ActualServiceTest'],
      [
        'force-app/main/default/classes/ActualService.cls',
        'force-app/main/default/classes/ActualServiceTest.cls',
      ]
    );
    assert.deepEqual(res.testClasses, ['ActualServiceTest']);
    assert.deepEqual(res.skippedNonExistent, ['MissingGhostTest']);
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
  }
});

test('requestMaxCyclesTestOverride prompts human approval and returns decision', async () => {
  const { requestMaxCyclesTestOverride } = await import('../src/core/stages/devTestStage.ts');
  let capturedTitle = '';
  let capturedDesc = '';
  const approveAdapter = {
    requestApproval: async (title: string, desc: string) => {
      capturedTitle = title;
      capturedDesc = desc;
      return true;
    },
  } as unknown as import('../src/core/hostAdapter.ts').IdeHostAdapter;

  const approved = await requestMaxCyclesTestOverride(approveAdapter, 3, ['Assertion failed on line 42']);
  assert.equal(approved, true);
  assert.match(capturedTitle, /Override Test Failure.*3 Cycles/);
  assert.match(capturedDesc, /Assertion failed on line 42/);

  const rejectAdapter = {
    requestApproval: async () => false,
  } as unknown as import('../src/core/hostAdapter.ts').IdeHostAdapter;
  const rejected = await requestMaxCyclesTestOverride(rejectAdapter, 3, ['Still failing']);
  assert.equal(rejected, false);
});

test('reconcileTestPackagesWithExistingClasses & Coordinator resolve _Test naming convention (e.g. ConsentService_Test)', async () => {
  const { reconcileTestPackagesWithExistingClasses } = await import('../src/core/stages/devTestStage.ts');
  const { synthesizeTestPackagesFromDeveloperOutput } = await import('../src/core/stages/coordinatorStage.ts');
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-underscore-test-'));
  try {
    const classesDir = path.join(tmpRoot, 'force-app', 'main', 'default', 'classes');
    await fs.mkdir(classesDir, { recursive: true });
    await fs.writeFile(path.join(classesDir, 'ConsentService.cls'), 'public class ConsentService {}\n', 'utf-8');
    await fs.writeFile(
      path.join(classesDir, 'ConsentService_Test.cls'),
      '@IsTest private class ConsentService_Test {}\n',
      'utf-8'
    );

    const synthesized = await synthesizeTestPackagesFromDeveloperOutput({
      plan: {
        complexity: 'low',
        reasoning: 'test',
        developerPackages: [
          {
            id: 'wp-consent',
            title: 'Consent',
            specialty: 'apex',
            instructions: 'Update ConsentService',
            allowedFiles: ['force-app/main/default/classes/ConsentService.cls'],
            dependsOn: [],
          },
        ],
        testPackages: [],
      },
      handovers: [],
      workedFilesByPackage: new Map(),
      workspaceRoot: tmpRoot,
    });
    assert.deepEqual(synthesized[0].testClassNames, ['ConsentService_Test']);
    assert.ok(synthesized[0].allowedFiles.includes('force-app/main/default/classes/ConsentService_Test.cls'));

    const planned = [
      {
        id: 'tp-consent',
        title: 'Verify Consent',
        instructions: 'Test ConsentService',
        targetDeveloperPackages: ['wp-consent'],
        testClassNames: ['ConsentServiceTest'],
        allowedFiles: [
          'force-app/main/default/classes/ConsentServiceTest.cls',
          'force-app/main/default/classes/ConsentServiceTest.cls-meta.xml',
        ],
      },
    ];
    const changed = await reconcileTestPackagesWithExistingClasses(tmpRoot, planned);
    assert.equal(changed, true);
    assert.deepEqual(planned[0].testClassNames, ['ConsentService_Test']);
    assert.ok(planned[0].allowedFiles.includes('force-app/main/default/classes/ConsentService_Test.cls'));
    assert.ok(!planned[0].allowedFiles.includes('force-app/main/default/classes/ConsentServiceTest.cls'));

    // Also verify arbitrary prefix like API_ConsentService_Test
    await fs.rm(path.join(classesDir, 'ConsentService_Test.cls'));
    await fs.writeFile(
      path.join(classesDir, 'API_ConsentService_Test.cls'),
      '@IsTest private class API_ConsentService_Test {}\n',
      'utf-8'
    );
    const apiPlanned = [
      {
        id: 'tp-api',
        title: 'Verify API Consent',
        instructions: 'Test ConsentService',
        targetDeveloperPackages: ['wp-consent'],
        testClassNames: ['ConsentServiceTest'],
        allowedFiles: ['force-app/main/default/classes/ConsentServiceTest.cls'],
      },
    ];
    const apiChanged = await reconcileTestPackagesWithExistingClasses(tmpRoot, apiPlanned);
    assert.equal(apiChanged, true);
    assert.deepEqual(apiPlanned[0].testClassNames, ['API_ConsentService_Test']);
    assert.ok(apiPlanned[0].allowedFiles.includes('force-app/main/default/classes/API_ConsentService_Test.cls'));
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
  }
});

test('requestMaxCyclesTestOverride prompts human approval and returns decision', async () => {
  const { requestMaxCyclesTestOverride } = await import('../src/core/stages/devTestStage.ts');
  let capturedTitle = '';
  let capturedDesc = '';
  const approveAdapter = {
    requestApproval: async (title: string, desc: string) => {
      capturedTitle = title;
      capturedDesc = desc;
      return true;
    },
  } as unknown as import('../src/core/hostAdapter.ts').IdeHostAdapter;

  const approved = await requestMaxCyclesTestOverride(approveAdapter, 3, ['Assertion failed on line 42']);
  assert.equal(approved, true);
  assert.match(capturedTitle, /Override Test Failure.*3 Cycles/);
  assert.match(capturedDesc, /Assertion failed on line 42/);

  const rejectAdapter = {
    requestApproval: async () => false,
  } as unknown as import('../src/core/hostAdapter.ts').IdeHostAdapter;
  const rejected = await requestMaxCyclesTestOverride(rejectAdapter, 3, ['Still failing']);
  assert.equal(rejected, false);
});

test('prepareIsolatedCandidateWorkspace throws when source workspace does not exist', async () => {
  const { prepareIsolatedCandidateWorkspace } = await import('../src/core/swarmScheduler.ts');
  const missingRoot = path.join(os.tmpdir(), `billes-nonexistent-${Date.now()}`);
  const pkg: WorkPackage = {
    id: 'wp-consent',
    specialty: 'apex-backend',
    title: 'Consent Service',
    instructions: 'Update ConsentService.',
    requiredSkills: [],
    allowedFiles: ['force-app/main/default/classes/ConsentService.cls'],
    dependsOn: [],
  };

  await assert.rejects(
    () => prepareIsolatedCandidateWorkspace(missingRoot, pkg, 1),
    /does not exist or is not a directory/
  );
});

test('runBranchAndSandboxSyncStage recreates missing/prunable Git worktree on resume', async () => {
  const { runBranchAndSandboxSyncStage } = await import('../src/core/stages/branchAndSyncStage.ts');
  const { createGitWorktree, removeGitWorktree } = await import('../src/tools/gitTools.ts');
  const { execGit } = await import('../src/utils/processRunner.ts');

  const tmpRepo = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-resume-wt-repo-'));
  const wtPath = path.join(os.tmpdir(), `billes-resume-wt-${Date.now()}`);
  try {
    await execGit(['init', '-b', 'main'], tmpRepo);
    await execGit(['config', 'user.email', 'test@example.com'], tmpRepo);
    await execGit(['config', 'user.name', 'Test User'], tmpRepo);
    const clsDir = path.join(tmpRepo, 'force-app', 'main', 'default', 'classes');
    await fs.mkdir(clsDir, { recursive: true });
    await fs.writeFile(path.join(clsDir, 'ConsentService.cls'), 'public class ConsentService {}', 'utf-8');
    await execGit(['add', '.'], tmpRepo);
    await execGit(['commit', '-m', 'init'], tmpRepo);
    // Untracked sfdx-project.json to verify mirroring on recreation
    await fs.writeFile(
      path.join(tmpRepo, 'sfdx-project.json'),
      JSON.stringify({ packageDirectories: [{ path: 'force-app', default: true }], sourceApiVersion: '62.0' }),
      'utf-8'
    );

    const created = await createGitWorktree(tmpRepo, {
      worktreePath: wtPath,
      baseBranch: 'main',
      featureBranch: 'feat/consent-fix',
    });

    // Simulate OS / temp cleanup deleting the worktree folder while git still tracks it as prunable
    await fs.rm(created.worktreePath, { recursive: true, force: true });
    assert.equal(await fs.stat(created.worktreePath).then(() => true).catch(() => false), false);

    const streamed: string[] = [];
    const adapter = {
      workspaceRoot: tmpRepo,
      streamText: (s: string) => streamed.push(s),
      reportProgress: () => {},
      promptInput: async () => {
        throw new Error('Should not prompt on resume');
      },
      requestApproval: async () => true,
    } as unknown as import('../src/core/hostAdapter.ts').IdeHostAdapter;

    const session = {
      id: 'spec-resume-wt-1',
      featureTitle: 'Consent Fix',
      featureRequest: 'Fix ConsentService',
      attachedFiles: [],
      status: 'open',
      currentStage: 'development-and-test',
      baseBranch: 'main',
      featureBranch: 'feat/consent-fix',
      worktreePath: created.worktreePath,
      retrievedFiles: ['force-app/main/default/classes/ConsentService.cls'],
      transcript: '',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } as import('../src/core/specStore.ts').SpecSession;

    const ctx = {
      adapter,
      session,
      harnessConfig: { features: { salesforce: false } },
    } as unknown as import('../src/core/stages/pipelineHelpers.ts').PipelineContext;

    const plan = {
      architectureSummary: 'Fix ConsentService',
      complexity: 'low',
      complexityRationale: 'Single class',
      suggestedBranchName: 'feat/consent-fix',
      detectedMockingPattern: 'StubProvider',
      existingFilesToRetrieve: ['force-app/main/default/classes/ConsentService.cls'],
      developerPackages: [],
      testPackages: [],
    } as unknown as SwarmPlan;

    const res = await runBranchAndSandboxSyncStage(ctx, plan);
    assert.ok(res.worktreePath);
    assert.equal(adapter.workspaceRoot, res.worktreePath);
    assert.ok(streamed.some((m) => m.includes('Worktree Restored on Resume')));
    const restoredCls = await fs.readFile(
      path.join(res.worktreePath, 'force-app', 'main', 'default', 'classes', 'ConsentService.cls'),
      'utf-8'
    );
    assert.match(restoredCls, /class ConsentService/);
    const mirroredSfdx = await fs.readFile(path.join(res.worktreePath, 'sfdx-project.json'), 'utf-8');
    assert.match(mirroredSfdx, /force-app/);

    await removeGitWorktree(tmpRepo, res.worktreePath);
  } finally {
    await fs.rm(wtPath, { recursive: true, force: true }).catch(() => {});
    await fs.rm(tmpRepo, { recursive: true, force: true }).catch(() => {});
  }
});
