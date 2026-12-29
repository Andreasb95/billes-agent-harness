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
import { compactSkillDescription, discoverSkills, indexRoleSkills, loadSkillContent, preloadRoleSkills } from '../src/core/skillLoader.ts';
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


test('scopedFileTools enforces allowedFiles and shared sandbox retrieve-before-edit guard', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-harness-test-'));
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
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }
});

test('createFeatureBranch handles unborn git repositories with no commits yet', async () => {
  const tmpRepo = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-harness-unborn-git-'));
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
    buildComparePrUrl('git@github.com:Andreasb95/billes-agent-harness.git', 'main', 'feature/my-pr'),
    'https://github.com/Andreasb95/billes-agent-harness/compare/main...feature%2Fmy-pr?expand=1'
  );
  assert.equal(
    buildComparePrUrl('https://github.com/Andreasb95/billes-agent-harness.git', undefined, 'feature/my-pr'),
    'https://github.com/Andreasb95/billes-agent-harness/pull/new/feature%2Fmy-pr'
  );
  assert.equal(
    buildComparePrUrl('https://gitlab.com/org/repo.git', 'main', 'feature/my-pr'),
    'https://gitlab.com/org/repo/-/merge_requests/new?merge_request[source_branch]=feature%2Fmy-pr'
  );
});

test('resolveScopedSourceDirs restricts validation and deployment strictly to worked-on files', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-harness-scope-'));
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
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }
});

test('sf_cli validate and sf_deploy block unworked files and track newly written files', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-harness-sfcli-scope-'));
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
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }
});

test('scopedFileTools enforces forbidTestClasses and writePrerequisites guards', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-harness-guards-'));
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
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }
});

test('read_project_file supports startLine/endLine pagination and preloadRoleSkills loads SKILL.md', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-harness-read-'));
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
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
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
  assert.ok(index.length < 450);

  const compacted = compactSkillDescription(
    'Generate Salesforce Flows. TRIGGER when: user says create a flow. DO NOT TRIGGER when: Apex triggers.'
  );
  assert.equal(compacted, 'Generate Salesforce Flows.');
  const longCompacted = compactSkillDescription('A '.repeat(120), 80);
  assert.ok(longCompacted.length <= 80);
  assert.ok(longCompacted.endsWith('…'));

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-harness-cap-'));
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
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }
});

test('edit_project_file, search_project_files, line-shrinkage guard, and Tester quality guards work end-to-end', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-harness-edit-search-'));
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
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }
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

  const args = buildDockerRunArgs(dockerCfg.sandbox.docker, '/tmp/my-sf-repo', 'sf', ['org', 'list'], ['./force-app']);
  assert.ok(args.includes('--rm'));
  assert.ok(args.some((a) => a.endsWith(':/app/force-app:rw')));
  assert.ok(args.includes('bridge'));
  assert.ok(args.includes('4g'));
  assert.ok(args.includes('--pids-limit=128'));
  assert.equal(args[args.length - 4], 'salesforce/cli:latest-slim');
  assert.deepEqual(args.slice(-3), ['sf', 'org', 'list']);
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

test('runSalesforceValidationGate refuses to fall back to force-app when sourceDirs is omitted or empty', async () => {
  const { runSalesforceValidationGate } = await import('../src/core/gates/salesforceValidationGate.ts');
  await assert.rejects(
    () => runSalesforceValidationGate(process.cwd(), 'dev-sandbox'),
    /VALIDATION BLOCKED.*sourceDirs is required/
  );
  await assert.rejects(
    () => runSalesforceValidationGate(process.cwd(), 'dev-sandbox', { sourceDirs: [] }),
    /VALIDATION BLOCKED.*sourceDirs is required/
  );
});

test('sf_cli retrieve blocks broad force-app root retrieves and omitted sourceDir without scoped files', async () => {
  const { createSfCliTool } = await import('../src/tools/sfCliTool.ts');
  const tool = createSfCliTool(process.cwd(), ['retrieve'], { defaultOrg: 'dev-sandbox' });

  await assert.rejects(
    () => tool.execute({ operation: 'retrieve', sourceDir: 'force-app' }),
    /RETRIEVE BLOCKED.*too broad/
  );
  await assert.rejects(
    () => tool.execute({ operation: 'retrieve', sourceDir: 'force-app/main/default' }),
    /RETRIEVE BLOCKED.*too broad/
  );
  await assert.rejects(
    () => tool.execute({ operation: 'retrieve' }),
    /RETRIEVE BLOCKED.*Provide specific file or component path/
  );
});

test('allowUnrestrictedWorkspaceWrites permits editing existing files and creating files outside force-app while blocking .git/', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-harness-botg-writes-'));
  try {
    const existingCls = 'force-app/main/default/classes/ExistingSvc.cls';
    const configRel = 'scripts/apex/run.apex';
    await fs.mkdir(path.dirname(path.join(tmpDir, existingCls)), { recursive: true });
    await fs.writeFile(path.join(tmpDir, existingCls), 'public class ExistingSvc {\n  public static void run() {}\n}\n', 'utf-8');

    const writtenFiles = new Set<string>();
    const tools = createScopedTools(tmpDir, [], undefined, {
      allowCreateUnderPrefixes: ['force-app'],
      allowUnrestrictedWorkspaceWrites: true,
      writtenFiles,
    });
    const editTool = tools.find((t) => t.name === 'edit_project_file')!;
    const writeTool = tools.find((t) => t.name === 'write_project_file')!;

    await editTool.execute({
      filePath: existingCls,
      target: 'public static void run() {}',
      replacement: 'public static void run() { System.debug(1); }',
    });
    const updated = await fs.readFile(path.join(tmpDir, existingCls), 'utf-8');
    assert.ok(updated.includes('System.debug(1);'));
    assert.ok(writtenFiles.has(existingCls));

    await writeTool.execute({
      filePath: configRel,
      content: 'ExistingSvc.run();\n',
    });
    assert.ok(writtenFiles.has(configRel));

    await assert.rejects(
      () => writeTool.execute({ filePath: '.git/config', content: 'bad' }),
      /ACCESS DENIED.*Writing inside "\.git\/"/
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }
});
