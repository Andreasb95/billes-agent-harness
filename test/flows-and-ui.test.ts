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
import { buildComparePrUrl, commitAndPushBranch, createFeatureBranch, getChangedFilesBetweenBranches, getCurrentBranch } from '../src/tools/gitTools.ts';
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
import { discoverSkills, indexRoleSkills, loadSkillContent, preloadRoleSkills } from '../src/core/skillLoader.ts';
import { createSpecId, listSpecSessions, loadSpecSession } from '../src/core/specStore.ts';
import { createQualityToolsTool, runConfiguredQualityTool } from '../src/tools/qualityTools.ts';
import { createScopedTools } from '../src/tools/scopedFileTools.ts';
import { waitForDeployGateOrRevision } from '../src/core/stages/deployStage.ts';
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
  assert.ok(pkg.contributes?.languageModelTools?.some((t) => t.name === 'billes-agent-harness_runPipeline'));
  assert.ok(pkg.contributes?.commands?.some((c) => c.command === 'billes-agent-harness.runPipeline'));
  assert.ok(pkg.contributes?.commands?.some((c) => c.command === 'billes-agent-harness.openUi'));
  assert.ok(!pkg.activationEvents?.some((e) => e.startsWith('onChatParticipant:')));

  const agentMd = await fs.readFile(path.join(process.cwd(), '.github', 'agents', 'agent-harness.agent.md'), 'utf-8');
  assert.match(agentMd, /billesAgentHarness/);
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
  assert.match(httpHtml, /EventSource\(/);
  assert.match(httpHtml, /\/api\/events/);
  assert.match(vscodeHtml, /acquireVsCodeApi/);
  assert.match(httpHtml, /contextFilesInput/);
  assert.match(httpHtml, /specList/);
  assert.match(httpHtml, /gateBackdrop/);
  assert.match(httpHtml, /spec-item/);

  // Verify embedded <script> in both transports has valid JS syntax
  for (const html of [httpHtml, vscodeHtml]) {
    const match = html.match(/<script>([\s\S]*?)<\/script>/);
    assert.ok(match, 'Expected <script> block in UI HTML');
    assert.doesNotThrow(() => new Function(match[1]));
  }
});

test('startWebUiServer reports isSalesforceProject and allows switching workspaceRoot', async () => {
  const tmpDir1 = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-harness-ws1-'));
  const tmpDir2 = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-harness-ws2-'));
  const stateFilePath = path.join(tmpDir1, 'ui-state.json');
  await fs.writeFile(path.join(tmpDir2, 'sfdx-project.json'), '{"packageDirectories":[]}', 'utf8');

  const server = await startWebUiServer(tmpDir1, { openBrowser: false, stateFilePath, skipOrgLookup: true });
  const authHeaders = { 'X-Billes-Token': server.authToken };
  try {
    const res1 = await fetch(`${server.url}/api/context`, { headers: authHeaders });
    assert.equal(res1.status, 200);
    const ctx1 = (await res1.json()) as { workspaceRoot: string; isSalesforceProject: boolean };
    assert.equal(ctx1.workspaceRoot, tmpDir1);
    assert.equal(ctx1.isSalesforceProject, false);

    const res2 = await fetch(`${server.url}/api/workspace`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders },
      body: JSON.stringify({ workspaceRoot: tmpDir2 }),
    });
    assert.equal(res2.status, 200);
    const ctx2 = (await res2.json()) as { workspaceRoot: string; isSalesforceProject: boolean };
    assert.equal(ctx2.workspaceRoot, tmpDir2);
    assert.equal(ctx2.isSalesforceProject, true);
    assert.equal(await loadLastWorkspaceRoot(stateFilePath), tmpDir2);

    const resBad = await fetch(`${server.url}/api/workspace`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders },
      body: JSON.stringify({ workspaceRoot: path.join(tmpDir2, 'does-not-exist') }),
    });
    assert.equal(resBad.status, 400);
  } finally {
    server.close();
    await fs.rm(tmpDir1, { recursive: true, force: true });
    await fs.rm(tmpDir2, { recursive: true, force: true });
  }
});

test('getUiHtml renders upgraded tabs, settings modal, and stop button', () => {
  const html = getUiHtml('http');
  assert.match(html, /Live Feed/);
  assert.match(html, /Tools &/);
  assert.match(html, /Swarm &/);
  assert.match(html, /Tests &/);
  assert.match(html, /Review &/);
  assert.match(html, /settingsBackdrop/);
  assert.match(html, /stopBtn/);
});

test('startWebUiServer serves /api/config, /api/cancel, and DELETE /api/spec', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-harness-ui-api-'));
  const server = await startWebUiServer(tmpDir, { openBrowser: false, persistWorkspace: false });
  const authHeaders = { 'X-Billes-Token': server.authToken };
  try {
    const cfgRes = await fetch(`${server.url}/api/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders },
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

    const cancelRes = await fetch(`${server.url}/api/cancel`, { method: 'POST', headers: authHeaders });
    assert.equal(cancelRes.status, 200);

    const delMissing = await fetch(`${server.url}/api/spec?id=nonexistent-spec`, { method: 'DELETE', headers: authHeaders });
    assert.equal(delMissing.status, 404);
  } finally {
    server.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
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

test('runHarnessPipeline persists spec and emits spec_updated without stack overflow', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-harness-orch-'));
  let updatedCount = 0;
  try {
    await runHarnessPipeline('Add a simple Account field', {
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

test('runHarnessPipeline skips branch, sandbox, and dev/test when resuming from review stage', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-harness-resume-rev-'));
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

    await runHarnessPipeline(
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
  assert.ok(html.includes('model_used'));
  assert.ok(html.includes('modelUsages'));
});

test('getUiHtml renders Context Window tab, usage bar, startup overlay, skipTests, and budget fields', () => {
  const html = getUiHtml('http');
  assert.ok(html.includes('Context Window'));
  assert.ok(html.includes('usageBar'));
  assert.ok(html.includes('startupOverlay'));
  assert.ok(html.includes('skipTestsCheckbox'));
  assert.ok(html.includes('budgetToolCallsInput'));
  assert.ok(html.includes('budgetCreditsInput'));
  assert.ok(html.includes('quickModelSelect'));
  assert.ok(html.includes('providerSelect'));
  assert.ok(!html.includes('data-nav="evals"'));
});

test('startWebUiServer exposes evalScenarios in /api/context and serves /api/evals', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-harness-ui-evals-'));
  const server = await startWebUiServer(tmpDir, { openBrowser: false, persistWorkspace: false, skipOrgLookup: true });
  const authHeaders = { 'X-Billes-Token': server.authToken };
  try {
    const ctxRes = await fetch(`${server.url}/api/context`, { headers: authHeaders });
    assert.equal(ctxRes.status, 200);
    const ctxJson = (await ctxRes.json()) as { evalScenarios: Array<{ id: string }> };
    assert.equal(ctxJson.evalScenarios.length, EVAL_SCENARIOS.length);
    assert.equal(ctxJson.evalScenarios.length, 14);

    const evalsRes = await fetch(`${server.url}/api/evals`, { headers: authHeaders });
    assert.equal(evalsRes.status, 200);
    const evalsJson = (await evalsRes.json()) as { scenarios: Array<{ id: string }> };
    assert.equal(evalsJson.scenarios.length, EVAL_SCENARIOS.length);
    assert.equal(evalsJson.scenarios.length, 14);
  } finally {
    server.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('formatArchitectBlockerResponse formats raw JSON blocker output into readable Markdown', async () => {
  const { formatArchitectBlockerResponse } = await import('../src/core/stages/blockerResolutionStage.ts');
  const rawJson = JSON.stringify({
    complexity: 'medium',
    complexityRationale: 'One new field and trigger.',
    suggestedBranchName: 'feature/account-gold-tier',
    developerPackages: [
      { packageName: 'wp-field', type: 'metadata-config', allowedFiles: ['Account_Tier__c.field-meta.xml'], notes: 'Create field' },
    ],
    businessQuestions: [
      { id: 'Q3-approval', question: 'Is Account_Tier__c approved?' },
    ],
  });
  const formatted = formatArchitectBlockerResponse(rawJson);
  assert.ok(!formatted.trim().startsWith('{'));
  assert.ok(formatted.includes('**Complexity:** `medium`'));
  assert.ok(formatted.includes('#### Developer Packages'));
  assert.ok(formatted.includes('#### Questions Requiring Confirmation'));
  assert.ok(formatted.includes('Is Account_Tier__c approved?'));
});

test('getUiHtml removes quickProviderSelect from Start Flow and renders quickModelSelect, 1Password, Quality Tools, and UX stream controls', () => {
  const html = getUiHtml('http');
  assert.ok(!html.includes('quickProviderSelect'));
  assert.ok(html.includes('quickModelSelect'));
  assert.ok(html.includes('activeProviderPill'));
  assert.ok(html.includes('opSecretsList'));
  assert.ok(html.includes('addQualityToolBtn'));
  assert.ok(html.includes('feedKindPills'));
  assert.ok(html.includes('jumpLatestBtn'));
  assert.ok(html.includes('+ Add to Existing Skill'));
  assert.ok(html.includes('Create New Skill'));
});

test('shouldAutoResolveBlockers auto-resolves technical/file-scope/dependency blockers once and escalates business-rule or repeated blockers', async () => {
  const { shouldAutoResolveBlockers } = await import('../src/core/stages/blockerResolutionStage.ts');
  const techBlocked = [
    {
      packageId: 'pkg-1',
      status: 'blocked' as const,
      summary: 'Missing helper',
      filesWritten: [],
      entryPoints: [],
      mockableCollaborators: [],
      fixedClaims: [],
      blockers: [{ id: 'B1', question: 'Which helper?', category: 'technical' as const, blockingFiles: [] }],
    },
  ];
  assert.equal(shouldAutoResolveBlockers(techBlocked), true);
  assert.equal(shouldAutoResolveBlockers(techBlocked, new Map([['pkg-1', ['already tried']]])), false);

  const bizBlocked = [
    {
      ...techBlocked[0],
      blockers: [{ id: 'B2', question: 'What is Gold threshold?', category: 'business-rule' as const, blockingFiles: [] }],
    },
  ];
  assert.equal(shouldAutoResolveBlockers(bizBlocked), false);
});

test('runFlowPipeline executes System Design (Architect Sparring) with revision loop and zero code changes', async () => {
  const { runFlowPipeline } = await import('../src/core/harnessOrchestrator.ts');
  const { listSpecSessions, loadSpecSession } = await import('../src/core/specStore.ts');
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-harness-sysdesign-'));
  const specsRoot = path.join(tmpDir, 'specs');
  const prevSpecsRoot = process.env.BILLES_SPECS_ROOT;
  process.env.BILLES_SPECS_ROOT = specsRoot;

  try {
    await fs.writeFile(
      path.join(tmpDir, 'sfdx-project.json'),
      JSON.stringify({ packageDirectories: [{ path: 'force-app', default: true }], sourceApiVersion: '62.0' }),
      'utf-8'
    );

    let llmCalls = 0;
    let gateCalls = 0;
    const mockAdapter: any = {
      workspaceRoot: tmpDir,
      streamText() {},
      reportProgress() {},
      onSpecUpdated() {},
      async requestApproval() {
        return true;
      },
      async requestReviewGate() {
        gateCalls += 1;
        if (gateCalls === 1) {
          return { action: 'revise', feedback: 'Compare Platform Events vs CDC more explicitly.' };
        }
        return { action: 'approve' };
      },
      async promptInput(_title: string, _prompt: string, opts?: { defaultValue?: string }) {
        return opts?.defaultValue ?? 'Platform Events';
      },
      async generateCompletion(_messages: any[], tools: any[]) {
        llmCalls += 1;
        // Architect flow must never expose write/edit tools
        assert.ok(!tools.some((t) => t.name === 'write_project_file' || t.name === 'edit_project_file'));
        return JSON.stringify({
          title: llmCalls === 1 ? 'Order ERP Sync v1' : 'Order ERP Sync v2 (PE vs CDC)',
          problemStatement: 'Synchronize Salesforce Orders to external ERP reliably at high volume.',
          recommendedApproach:
            llmCalls === 1
              ? 'Use Platform Events with an async trigger.'
              : 'Use Platform Events for explicit business payloads over CDC.',
          dataModelChanges: [{ objectName: 'Order', changeType: 'new-field', details: 'Add External_Sync_Status__c' }],
          interfacesAndIntegration: [
            { name: 'Order_Sync__e', pattern: 'Platform Event', direction: 'outbound', details: 'Publishes order updates' },
          ],
          tradeOffs: [
            {
              option: 'Platform Events vs CDC',
              pros: ['Explicit contract', 'Decoupled'],
              cons: ['Requires publisher trigger'],
              recommendation: 'Use Platform Events for controlled payload',
            },
          ],
          risksAndGovernorLimits: ['Daily event publishing limit (250k/day)'],
          openQuestions: [
            {
              id: 'Q1',
              question: 'Which replay retention window is required?',
              recommendedAnswer: '72 hours',
            },
          ],
          nextStepSuggestion: 'Hand off signed-off design to SDD Flow for implementation.',
        });
      },
    };

    await runFlowPipeline('Design Order to ERP integration', mockAdapter, { flowMode: 'system-design' });
    assert.equal(llmCalls, 2);
    assert.equal(gateCalls, 2);

    const summaries = await listSpecSessions(tmpDir);
    assert.equal(summaries.length, 1);
    assert.equal(summaries[0].flowMode, 'system-design');
    assert.equal(summaries[0].status, 'completed');

    const full = await loadSpecSession(tmpDir, summaries[0].id);
    assert.equal(full.designApproved, true);
    assert.ok(full.transcript.includes('**You:** Design Order to ERP integration'));
    assert.ok(full.transcript.includes('**You:** Compare Platform Events vs CDC more explicitly.'));

    const { listJobs } = await import('../src/core/jobQueue.ts');
    const jobs = await listJobs(tmpDir);
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].status, 'queued');
    assert.equal(jobs[0].autoApproveSpec, true);
    assert.ok(jobs[0].specPath?.includes('factory-specs'));
    const savedSpecPath = path.isAbsolute(jobs[0].specPath!)
      ? jobs[0].specPath!
      : path.join(tmpDir, jobs[0].specPath!);
    const savedSpec = await fs.readFile(savedSpecPath, 'utf-8');
    assert.ok(savedSpec.includes('Order ERP Sync v2'));
  } finally {
    if (prevSpecsRoot === undefined) delete process.env.BILLES_SPECS_ROOT;
    else process.env.BILLES_SPECS_ROOT = prevSpecsRoot;
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('runFlowPipeline executes Build on the Go rapid prototyping with iterative revisions', async () => {
  const { runFlowPipeline } = await import('../src/core/harnessOrchestrator.ts');
  const { listSpecSessions, loadSpecSession } = await import('../src/core/specStore.ts');
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-harness-botg-'));
  const specsRoot = path.join(tmpDir, 'specs');
  const prevSpecsRoot = process.env.BILLES_SPECS_ROOT;
  process.env.BILLES_SPECS_ROOT = specsRoot;

  try {
    await fs.writeFile(
      path.join(tmpDir, 'sfdx-project.json'),
      JSON.stringify({ packageDirectories: [{ path: 'force-app', default: true }], sourceApiVersion: '62.0' }),
      'utf-8'
    );

    let llmCalls = 0;
    let gateCalls = 0;
    const mockAdapter: any = {
      workspaceRoot: tmpDir,
      streamText() {},
      reportProgress() {},
      onSpecUpdated() {},
      async requestApproval() {
        return true;
      },
      async requestReviewGate() {
        gateCalls += 1;
        if (gateCalls === 1) {
          return { action: 'revise', feedback: 'Add a helper method to the prototype class.' };
        }
        return { action: 'approve' };
      },
      async promptInput() {
        return '';
      },
      async generateCompletion(_messages: any[], tools: any[]) {
        llmCalls += 1;
        const writeTool = tools.find((t) => t.name === 'write_project_file');
        assert.ok(writeTool, 'Build on the Go must expose write_project_file');
        await writeTool.execute({
          filePath: 'force-app/main/default/classes/QuickProto.cls',
          content:
            llmCalls === 1
              ? 'public with sharing class QuickProto {\n  public static String ping() { return \'v1\'; }\n}\n'
              : 'public with sharing class QuickProto {\n  public static String ping() { return \'v2\'; }\n  public static Integer count() { return 1; }\n}\n',
        });
        return JSON.stringify({
          title: 'QuickProto PoC',
          summary: llmCalls === 1 ? 'Initial QuickProto class created.' : 'Added count helper in iteration 2.',
          filesChanged: ['force-app/main/default/classes/QuickProto.cls'],
          howToTest: 'Call QuickProto.ping() in Anonymous Apex.',
          validationNotes: 'Ready for quick verification.',
          nextIdeas: ['Add LWC wrapper'],
        });
      },
    };

    await runFlowPipeline('Prototype a quick Apex ping utility', mockAdapter, { flowMode: 'build-on-the-go' });
    assert.equal(llmCalls, 2);
    assert.equal(gateCalls, 2);

    const summaries = await listSpecSessions(tmpDir);
    assert.equal(summaries.length, 1);
    assert.equal(summaries[0].flowMode, 'build-on-the-go');
    assert.equal(summaries[0].status, 'completed');

    const full = await loadSpecSession(tmpDir, summaries[0].id);
    assert.ok(full.transcript.includes('**You:** Prototype a quick Apex ping utility'));
    assert.ok(full.transcript.includes('**You:** Add a helper method to the prototype class.'));
    assert.ok(full.createdFiles?.includes('force-app/main/default/classes/QuickProto.cls'));
    const written = await fs.readFile(path.join(tmpDir, 'force-app/main/default/classes/QuickProto.cls'), 'utf-8');
    assert.ok(written.includes('count()'));
  } finally {
    if (prevSpecsRoot === undefined) delete process.env.BILLES_SPECS_ROOT;
    else process.env.BILLES_SPECS_ROOT = prevSpecsRoot;
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('getUiHtml renders System Design and Build on the Go as live flows without stub markers', () => {
  const html = getUiHtml('http');
  assert.ok(!html.includes('Coming Soon (UI Stub)'));
  assert.ok(!html.includes('flow-mode-card is-stub'));
  assert.ok(html.includes('Start Spec Builder'));
  assert.ok(html.includes('Start Build on the Go'));
  assert.ok(html.includes('quickAgentSelect'));
});

test('runFlowPipeline supports optional agentRole and runs without requiring all skills', async () => {
  const { runFlowPipeline } = await import('../src/core/harnessOrchestrator.ts');
  const { loadSpecSession, listSpecSessions } = await import('../src/core/specStore.ts');
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-harness-agent-opt-'));
  const specsRoot = path.join(tmpDir, 'specs');
  const prevSpecsRoot = process.env.BILLES_SPECS_ROOT;
  process.env.BILLES_SPECS_ROOT = specsRoot;

  try {
    await fs.writeFile(
      path.join(tmpDir, 'sfdx-project.json'),
      JSON.stringify({ packageDirectories: [{ path: 'force-app', default: true }], sourceApiVersion: '62.0' }),
      'utf-8'
    );

    const observedRoles: string[] = [];
    const mockAdapter: any = {
      workspaceRoot: tmpDir,
      streamText() {},
      reportProgress() {},
      onSpecUpdated() {},
      async requestApproval() {
        return true;
      },
      async requestReviewGate() {
        return { action: 'approve' };
      },
      async promptInput() {
        return '';
      },
      async generateCompletion(_messages: any[], _tools: any[], _tier: any, meta?: { role?: string }) {
        if (meta?.role) observedRoles.push(meta.role);
        return JSON.stringify({
          title: 'Agent-Free Prototype',
          summary: 'Created prototype without requiring all skills.',
          filesChanged: [],
          howToTest: 'Inspect generated output.',
          validationNotes: '',
          nextIdeas: [],
        });
      },
    };

    // 1. No agent selected -> runs freely without requiring all skills
    await runFlowPipeline('Quick experiment', mockAdapter, { flowMode: 'build-on-the-go' });
    assert.deepEqual(observedRoles, ['developer']);

    // 2. Explicit agent selected -> persists agentRole and invokes that role
    await runFlowPipeline('Review-oriented prototype', mockAdapter, {
      flowMode: 'build-on-the-go',
      agentRole: 'reviewer',
    });
    assert.deepEqual(observedRoles, ['developer', 'reviewer']);

    const summaries = await listSpecSessions(tmpDir);
    assert.equal(summaries.length, 2);
    const latest = await loadSpecSession(tmpDir, summaries[0].id);
    assert.equal(latest.agentRole, 'reviewer');
  } finally {
    if (prevSpecsRoot === undefined) delete process.env.BILLES_SPECS_ROOT;
    else process.env.BILLES_SPECS_ROOT = prevSpecsRoot;
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('startWebUiServer persists Light/Dark theme locally in ui-state.json across server restarts', async () => {
  const { startWebUiServer, saveLastWorkspaceRoot, loadUiState } = await import('../src/adapters/ui/webUiServer.ts');
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-harness-theme-'));
  const stateFilePath = path.join(tmpDir, 'ui-state.json');

  try {
    await saveLastWorkspaceRoot(tmpDir, stateFilePath);
    const server1 = await startWebUiServer(tmpDir, {
      openBrowser: false,
      persistWorkspace: true,
      stateFilePath,
      skipOrgLookup: true,
    });
    try {
      const res = await fetch(`${server1.url}/api/theme`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Billes-Token': server1.authToken },
        body: JSON.stringify({ theme: 'light' }),
      });
      assert.equal(res.status, 200);
      const state = await loadUiState(stateFilePath);
      assert.equal(state.theme, 'light');
      assert.equal(state.lastWorkspaceRoot, path.resolve(tmpDir));
    } finally {
      server1.close();
    }

    // Restart on a new ephemeral port and verify GET / renders saved theme immediately
    const server2 = await startWebUiServer(tmpDir, {
      openBrowser: false,
      persistWorkspace: true,
      stateFilePath,
      skipOrgLookup: true,
    });
    try {
      const htmlRes = await fetch(`${server2.url}/`);
      const html = await htmlRes.text();
      assert.ok(html.includes('data-theme="light"'));
      assert.ok(html.includes('var serverTheme = "light"'));
    } finally {
      server2.close();
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('getUiHtml renders interactive chat bar and WebUiHostAdapter forwards isInteractiveChat', async () => {
  const html = getUiHtml('http');
  assert.ok(html.includes('interactiveChatBar'));
  assert.ok(html.includes('chatInput'));
  assert.ok(html.includes('chatSendBtn'));
  assert.ok(html.includes('chatApproveBtn'));
  assert.ok(html.includes('mermaid.min.js'));

  const inlineScripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.ok(inlineScripts.length >= 2);
  for (const script of inlineScripts) {
    new Function(script);
  }
  assert.ok(html.includes('isChatMode'));

  const events: UiEvent[] = [];
  const adapter = new WebUiHostAdapter(
    process.cwd(),
    undefined,
    undefined,
    (ev) => events.push(ev),
    async () => 'ok'
  );
  const p = adapter.requestReviewGate('Chat Turn', 'Reply below', {
    gateMeta: { isInteractiveChat: true },
  });
  const gateEv = events.find((e): e is Extract<UiEvent, { type: 'gate_request' }> => e.type === 'gate_request');
  assert.ok(gateEv);
  assert.equal(gateEv.isInteractiveChat, true);
  assert.equal(adapter.resolveGate(gateEv.gateId, { action: 'revise', feedback: 'Follow up question' }), true);
  const res = await p;
  assert.deepEqual(res, { action: 'revise', feedback: 'Follow up question' });
});

test('waitForDeployGateOrRevision surfaces retry notice in modal description when no PR comments are found', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-deploy-gate-'));
  try {
    const descriptions: string[] = [];
    let callCount = 0;

    const session: any = {
      id: 'spec-test-deploy-gate',
      featureRequest: 'Test',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      status: 'running',
      currentStage: 'deploy',
      cycles: 0,
      architectChatTurns: [],
      developerReports: [],
      testerReports: [],
      attachedFiles: [],
    };

    const ctx: any = {
      adapter: {
        workspaceRoot: tmpDir,
        streamText: () => {},
        reportProgress: () => {},
        requestApproval: async () => false,
        promptInput: async () => '',
        generateCompletion: async () => '',
        requestReviewGate: async (_title: string, description: string) => {
          descriptions.push(description);
          callCount++;
          if (callCount === 1) {
            return { action: 'revise', feedback: '' };
          }
          return { action: 'revise', feedback: 'Please rename the field' };
        },
      },
      session,
      harnessConfig: HarnessConfigSchema.parse({}),
      rolePrompts: {},
      emitText: () => {},
    };

    const plan: any = {
      architectureSummary: 'Summary',
      suggestedBranchName: 'feat/test',
      developerPackages: [
        { id: 'dev-1', title: 'Dev 1', instructions: 'Do it', allowedFiles: ['force-app/main/default/classes/Foo.cls'], dependencies: [] },
      ],
      testPackages: [],
    };

    const state: any = {
      activeDevPackages: plan.developerPackages,
      activeTestPackages: [],
      devFeedbackByPackage: new Map(),
      testFeedbackByPackage: new Map(),
      createdFiles: new Set(),
      latestDeveloperReports: new Map(),
      latestTesterReports: new Map(),
    };

    const outcome = await waitForDeployGateOrRevision(
      ctx,
      plan,
      state,
      { inGitRepo: false, retrievedFiles: new Set(), allPlannedFiles: [] }
    );

    assert.equal(outcome, 'revise');
    assert.equal(descriptions.length, 2);
    assert.ok(!descriptions[0].includes('No Git Pull Request is linked'));
    assert.ok(descriptions[1].includes('No Git Pull Request is linked'));
    assert.deepEqual(state.devFeedbackByPackage.get('dev-1'), ['[Human Reviewer Feedback]: Please rename the field']);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('commitAndPushBranch pushes detached HEAD commits to target branch and getChangedFilesBetweenBranches lists actual diff', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-git-push-'));
  const bareOrigin = path.join(tmpDir, 'origin.git');
  const workDir = path.join(tmpDir, 'work');
  try {
    await fs.mkdir(bareOrigin, { recursive: true });
    await fs.mkdir(workDir, { recursive: true });
    await execGit(['init', '--bare', bareOrigin], tmpDir);
    await execGit(['init', '-b', 'main'], workDir);
    await execGit(['config', 'user.email', 'test@example.com'], workDir);
    await execGit(['config', 'user.name', 'Test User'], workDir);
    await execGit(['remote', 'add', 'origin', bareOrigin], workDir);

    await fs.writeFile(path.join(workDir, 'README.md'), 'init\n', 'utf-8');
    await execGit(['add', 'README.md'], workDir);
    await execGit(['commit', '-m', 'init'], workDir);
    await execGit(['push', '-u', 'origin', 'main'], workDir);

    // Create feature branch, then detach HEAD at main to simulate worktree detached fallback
    await execGit(['branch', 'feat/detached-test'], workDir);
    await execGit(['checkout', '--detach', 'main'], workDir);

    await fs.mkdir(path.join(workDir, 'force-app', 'classes'), { recursive: true });
    await fs.writeFile(path.join(workDir, 'force-app', 'classes', 'MyClass.cls'), 'public class MyClass {}', 'utf-8');

    const pushRes = await commitAndPushBranch(
      workDir,
      'feat/detached-test',
      'feat: add MyClass',
      ['force-app/classes/MyClass.cls', 'force-app/classes/NonExistent.cls']
    );

    assert.equal(pushRes.committed, true);
    assert.equal(pushRes.pushed, true);

    const changed = await getChangedFilesBetweenBranches(workDir, 'main');
    assert.deepEqual(changed, ['force-app/classes/MyClass.cls']);

    // Verify origin/feat/detached-test actually received the commit
    const lsRemote = await execGit(['ls-tree', '-r', '--name-only', 'origin/feat/detached-test'], workDir);
    assert.ok(lsRemote.stdout.includes('force-app/classes/MyClass.cls'));
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
