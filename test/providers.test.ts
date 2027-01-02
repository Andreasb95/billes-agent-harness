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
  assert.equal(resolveEffectiveTier('developer', { complexity: 'medium', cycle: 2 }), 'standard');
  assert.equal(resolveEffectiveTier('developer', { complexity: 'high', cycle: 2 }), 'reasoning');

  assert.equal(resolveEffectiveTier('tester', { complexity: 'low' }), 'fast');
  assert.equal(resolveEffectiveTier('tester', { complexity: 'medium' }), 'standard');
  assert.equal(resolveEffectiveTier('tester', { complexity: 'medium', cycle: 2 }), 'standard');
  assert.equal(resolveEffectiveTier('tester', { complexity: 'high' }), 'reasoning');

  assert.equal(resolveEffectiveTier('reviewer', { complexity: 'low' }), 'standard');
  assert.equal(resolveEffectiveTier('reviewer', { complexity: 'high' }), 'reasoning');
});

test('runRecorder records completions and createReplayAdapter replays fixture deterministically', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-harness-replay-'));
  const tmpSpecsRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-harness-replay-specs-'));
  const prevEnv = process.env.BILLES_SPECS_ROOT;
  process.env.BILLES_SPECS_ROOT = tmpSpecsRoot;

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

    await runHarnessPipeline(recording.featureRequest, recorder.adapter);

    const writtenCls = await fs.readFile(
      path.join(tmpDir, 'force-app/main/default/classes/AccountHelper.cls'),
      'utf-8'
    );
    assert.ok(writtenCls.includes('AccountHelper'));
    const savedRecording = recorder.getRecording();
    assert.equal(savedRecording.completions.length, 5);
  } finally {
    if (prevEnv === undefined) delete process.env.BILLES_SPECS_ROOT;
    else process.env.BILLES_SPECS_ROOT = prevEnv;
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
    await fs.rm(tmpSpecsRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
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
  assert.equal(EVAL_SCENARIOS.length, 14);
  const tmpOut = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-eval-out-'));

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

test('HarnessConfigSchema defaults sandbox to auto-enabled Copilot sandbox when supported and buildCopilotSdkSandboxConfig maps policies', () => {
  const defaultCfg = HarnessConfigSchema.parse({});
  assert.equal(defaultCfg.sandbox.mode, 'auto');
  assert.equal(defaultCfg.sandbox.enabled, true);
  assert.equal(defaultCfg.sandbox.sandboxMcpServers, true);
  assert.equal(defaultCfg.sandbox.allowBypass, false);

  const sdkDefault = buildCopilotSdkSandboxConfig(defaultCfg.sandbox, { sandboxSupported: true });
  assert.equal(sdkDefault.enabled, true);
  assert.deepEqual(buildCopilotSdkSandboxConfig(defaultCfg.sandbox, { sandboxSupported: false }), { enabled: false });
  assert.deepEqual(
    buildCopilotSdkSandboxConfig(HarnessConfigSchema.parse({ sandbox: { mode: 'none', enabled: false } }).sandbox),
    { enabled: false }
  );

  const copilotOnCfg = HarnessConfigSchema.parse({
    sandbox: { mode: 'copilot', enabled: true },
  });
  const sdkCopilotOn = buildCopilotSdkSandboxConfig(copilotOnCfg.sandbox);
  assert.equal(sdkCopilotOn.enabled, true);
  assert.equal(sdkCopilotOn.addCurrentWorkingDirectory, true);
  assert.deepEqual(sdkCopilotOn.userPolicy, { network: { allowLocalNetwork: true } });

  const customCfg = HarnessConfigSchema.parse({
    sandbox: {
      mode: 'copilot',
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
  assert.equal(sdkCustom.userPolicy?.network?.allowLocalNetwork, true);
  assert.deepEqual(sdkCustom.userPolicy?.network?.allowedHosts, [
    'login.salesforce.com',
    '127.0.0.1',
    'localhost',
    '::1',
  ]);

  const disabledSdk = buildCopilotSdkSandboxConfig({ ...copilotOnCfg.sandbox, enabled: false });
  assert.deepEqual(disabledSdk, { enabled: false });

  const prevEnv = process.env.BILLES_SANDBOX;
  try {
    process.env.BILLES_SANDBOX = 'false';
    assert.deepEqual(buildCopilotSdkSandboxConfig(copilotOnCfg.sandbox), { enabled: false });
  } finally {
    if (prevEnv === undefined) delete process.env.BILLES_SANDBOX;
    else process.env.BILLES_SANDBOX = prevEnv;
  }

  const html = getUiHtml('http');
  assert.ok(html.includes('view-sandbox'));
  assert.ok(html.includes('sbDockerImage'));
  assert.ok(html.includes('liveActivityStream'));
  assert.ok(html.includes('feedRoleFilter'));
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

test('HarnessConfigSchema validates onePassword secrets and listAvailableModelsForProvider returns provider models', async () => {
  const { listAvailableModelsForProvider } = await import('../src/providers/providerFactory.ts');

  const parsed = HarnessConfigSchema.parse({
    provider: 'anthropic',
    onePassword: {
      enabled: true,
      account: 'team.1password.com',
      secrets: [
        { envVar: 'ANTHROPIC_API_KEY', ref: 'op://Dev/Anthropic/api_key' },
        { envVar: 'SONAR_TOKEN', ref: 'op://Dev/SonarQube/token' },
      ],
    },
  });
  assert.equal(parsed.onePassword?.enabled, true);
  assert.equal(parsed.onePassword?.secrets.length, 2);

  const anthropicModels = await listAvailableModelsForProvider('anthropic', { fast: 'claude-custom-fast' });
  assert.ok(anthropicModels.some((m) => m.id === 'claude-sonnet-4-5'));
  assert.ok(anthropicModels.some((m) => m.id === 'claude-custom-fast'));

  const geminiModels = await listAvailableModelsForProvider('gemini');
  assert.ok(geminiModels.some((m) => m.id === 'gemini-2.5-pro'));
});

test('copilotCliProvider follows Copilot SDK best practices (defineTool + Zod, append mode, streaming, session.idle, session.error, cleanup)', async () => {
  const { z } = await import('zod');
  const { buildSdkTools, createCopilotCliProvider } = await import('../src/providers/copilotCliProvider.ts');

  // 1. defineTool + Zod runtime validation
  const zodSchema = z.object({ count: z.number().int().positive() });
  const sdkTools = buildSdkTools(
    [
      {
        name: 'sample_tool',
        description: 'Sample tool',
        inputSchema: { type: 'object', properties: { count: { type: 'number' } }, required: ['count'] },
        zodSchema,
        execute: async (args) => `ok:${(args as { count: number }).count}`,
      },
    ],
    () => {}
  );
  assert.equal(sdkTools.length, 1);
  assert.equal(sdkTools[0].name, 'sample_tool');
  const invalidRes = await sdkTools[0].handler!({ count: -1 }, {
    sessionId: 's1',
    toolCallId: 'tc1',
    toolName: 'sample_tool',
    arguments: { count: -1 },
  });
  assert.equal((invalidRes as { resultType?: string }).resultType, 'failure');
  const validRes = await sdkTools[0].handler!({ count: 3 }, {
    sessionId: 's1',
    toolCallId: 'tc2',
    toolName: 'sample_tool',
    arguments: { count: 3 },
  });
  assert.equal(validRes, 'ok:3');

  // 2. Session lifecycle: append systemMessage, streaming deltas + final message, session.idle, session.error, cleanup
  let capturedConfig: Record<string, unknown> | undefined;
  let unsubscribedCount = 0;
  let disconnectedCount = 0;
  let shouldEmitError = false;
  let listener: ((event: unknown) => void) | undefined;

  const mockClient = {
    start: async () => {},
    listModels: async () => [],
    stop: async () => {},
    forceStop: async () => {},
    createSession: async (cfg: Record<string, unknown>) => {
      capturedConfig = cfg;
      return {
        on: (cb: (event: unknown) => void) => {
          listener = cb;
          return () => {
            unsubscribedCount += 1;
            listener = undefined;
          };
        },
        send: async () => {
          queueMicrotask(() => {
            if (shouldEmitError) {
              listener?.({ type: 'session.error', data: { errorType: 'query', message: 'boom' } });
              return;
            }
            listener?.({ type: 'assistant.message_delta', data: { deltaContent: 'Hello ', messageId: 'm1' } });
            listener?.({ type: 'assistant.message_delta', data: { deltaContent: 'world', messageId: 'm1' } });
            listener?.({ type: 'assistant.message', data: { content: 'Hello world', messageId: 'm1' } });
            listener?.({ type: 'session.idle', data: {} });
          });
          return 'm1';
        },
        abort: async () => {},
        disconnect: async () => {
          disconnectedCount += 1;
        },
      };
    },
  };

  const deltas: string[] = [];
  const provider = createCopilotCliProvider({
    modelOverride: 'gpt-4.1',
    onTextDelta: (d) => deltas.push(d),
    clientFactory: () => mockClient as never,
  });

  try {
    const out = await provider(
      [
        { role: 'system', content: 'Guardrail-preserving instructions' },
        { role: 'user', content: 'Say hi' },
      ],
      [],
      'standard'
    );
    assert.equal(out, 'Hello world');
    assert.deepEqual(deltas, ['Hello ', 'world']);
    assert.equal(capturedConfig?.streaming, true);
    assert.deepEqual(capturedConfig?.systemMessage, {
      mode: 'append',
      content: 'Guardrail-preserving instructions',
    });
    assert.equal(unsubscribedCount, 1);
    assert.equal(disconnectedCount, 1);

    shouldEmitError = true;
    await assert.rejects(
      () => provider([{ role: 'user', content: 'Trigger error' }], [], 'standard'),
      /boom/
    );
    assert.equal(unsubscribedCount, 2);
    assert.equal(disconnectedCount, 2);
  } finally {
    await provider.dispose();
  }
});

test('createCopilotCliProvider prefers copilotUsage.totalNanoAiu over model multiplier cost for aiCredits', async () => {
  const { createCopilotCliProvider } = await import('../src/providers/copilotCliProvider.ts');
  let callIndex = 0;

  const mockClient = {
    async start() {},
    async stop() {},
    async listModels() {
      return [];
    },
    async createSession() {
      return {
        on(handler: (event: unknown) => void) {
          setImmediate(() => {
            callIndex += 1;
            if (callIndex === 1) {
              handler({
                type: 'assistant.usage',
                data: {
                  model: 'fusion',
                  inputTokens: 17900,
                  cacheReadTokens: 5600,
                  outputTokens: 26,
                  cost: 1,
                  copilotUsage: { totalNanoAiu: 130_000_000 },
                },
              });
            } else {
              handler({
                type: 'assistant.usage',
                data: {
                  model: 'fusion',
                  inputTokens: 1000,
                  outputTokens: 10,
                  cost: 1,
                },
              });
            }
            handler({ type: 'assistant.message', data: { content: 'Hej!' } });
            handler({ type: 'session.idle', data: {} });
          });
          return () => {};
        },
        async send() {},
        async disconnect() {},
      };
    },
  };

  const usages: Array<{ aiCredits: number }> = [];
  const provider = createCopilotCliProvider({
    modelOverride: 'fusion',
    onUsage: (u) => usages.push({ aiCredits: u.aiCredits }),
    clientFactory: () => mockClient as never,
  });

  try {
    await provider([{ role: 'user', content: 'hej' }], [], 'standard');
    await provider([{ role: 'user', content: 'hej igen' }], [], 'standard');
    assert.equal(usages.length, 2);
    assert.ok(Math.abs(usages[0].aiCredits - 0.13) < 1e-9);
    assert.equal(usages[1].aiCredits, 1);
  } finally {
    await provider.dispose();
  }
});

test('copilotCliProvider offloads oversized tool output, deduplicates usage, caps fallback cost per turn, and optimizes fusionTier/systemMessage/toolSearch', async () => {
  const { buildSdkTools, createCopilotCliProvider } = await import('../src/providers/copilotCliProvider.ts');
  const tmpWs = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-copilot-opt-'));
  const sessionConfigs: Array<Record<string, unknown>> = [];

  try {
    // 1. Verify buildSdkTools offloads large output to .harness/scratch/
    let recordedTokens = 0;
    const sdkTools = buildSdkTools(
      [
        {
          name: 'big_read',
          description: 'Returns large content',
          inputSchema: { type: 'object', properties: {} },
          execute: async () => 'A'.repeat(20_000),
        },
      ],
      (tokens) => {
        recordedTokens += tokens;
      },
      undefined,
      { workspaceRoot: tmpWs, sessionOrPackageId: 'wp-opt', maxInlineChars: 2_000 }
    );
    const offloadedOut = (await sdkTools[0].handler!(
      {},
      { sessionId: 's', toolCallId: 'tc-big', toolName: 'big_read', arguments: {} }
    )) as string;
    assert.match(offloadedOut, /OFF-CONTEXT SCRATCHPAD/);
    assert.ok(offloadedOut.length < 3_000);
    assert.ok(recordedTokens < 1_000);

    // 2. Verify usage dedup + fallback cost once per turn + systemMessage/fusionTier/toolSearch
    const mockClient = {
      async start() {},
      async stop() {},
      async listModels() {
        return [];
      },
      async createSession(cfg: Record<string, unknown>) {
        sessionConfigs.push(cfg);
        return {
          on(handler: (event: unknown) => void) {
            setImmediate(() => {
              // Duplicate usageId should be ignored
              handler({
                type: 'assistant.usage',
                data: {
                  model: 'claude-opus-4.5',
                  inputTokens: 1000,
                  outputTokens: 10,
                  cost: 3,
                  accounting: { usageId: 'u-dup', sequence: 1, sourceSessionId: 's' },
                },
              });
              handler({
                type: 'assistant.usage',
                data: {
                  model: 'claude-opus-4.5',
                  inputTokens: 1000,
                  outputTokens: 10,
                  cost: 3,
                  accounting: { usageId: 'u-dup', sequence: 1, sourceSessionId: 's' },
                },
              });
              // Second internal step in same turn without totalNanoAiu should NOT double-charge fallback cost
              handler({
                type: 'assistant.usage',
                data: {
                  model: 'claude-opus-4.5',
                  inputTokens: 1500,
                  outputTokens: 20,
                  cost: 3,
                  accounting: { usageId: 'u-step2', sequence: 2, sourceSessionId: 's' },
                },
              });
              handler({ type: 'assistant.message', data: { content: 'done' } });
              handler({ type: 'session.idle', data: {} });
            });
            return () => {};
          },
          async send() {},
          async disconnect() {},
        };
      },
    };

    const reportedCredits: number[] = [];
    const provider = createCopilotCliProvider({
      modelOverride: 'fusion',
      onUsage: (u) => reportedCredits.push(u.aiCredits),
      clientFactory: () => mockClient as never,
    });

    try {
      // Utility role without tools uses mode='replace'
      await provider([{ role: 'system', content: 'Compact only' }, { role: 'user', content: 'hi' }], [], 'fast', {
        role: 'compactor',
      });
      assert.equal((sessionConfigs[0].systemMessage as { mode?: string }).mode, 'replace');
      assert.equal(sessionConfigs[0].fusionTier, 'standard');

      // Medium reasoning stays fusionTier='standard' and SDD role uses mode='customize' + toolSearch when >10 tools
      const elevenTools = Array.from({ length: 11 }, (_, idx) => ({
        name: `t_${idx}`,
        description: 'tool',
        inputSchema: { type: 'object', properties: {} },
        execute: async () => 'ok',
      }));
      await provider(
        [{ role: 'system', content: 'Arch prompt' }, { role: 'user', content: 'plan' }],
        elevenTools,
        'reasoning',
        { role: 'architect', complexity: 'medium' }
      );
      assert.equal((sessionConfigs[1].systemMessage as { mode?: string }).mode, 'customize');
      assert.equal(sessionConfigs[1].fusionTier, 'standard');
      assert.deepEqual(sessionConfigs[1].toolSearch, { enabled: true, deferThreshold: 10 });

      // High complexity reasoning enables fusionTier='high'
      await provider([{ role: 'system', content: 'Arch prompt' }, { role: 'user', content: 'plan hard' }], [], 'reasoning', {
        role: 'architect',
        complexity: 'high',
      });
      assert.equal(sessionConfigs[2].fusionTier, 'high');

      // Usage events: duplicate u-dup filtered, and second step fallback cost capped to 0 (3 + 0)
      const sumFirstTurnCredits = reportedCredits[0] + reportedCredits[1];
      assert.equal(sumFirstTurnCredits, 3);
      assert.equal(reportedCredits[1], 0);
    } finally {
      await provider.dispose();
    }
  } finally {
    await fs.rm(tmpWs, { recursive: true, force: true }).catch(() => {});
  }
});

test('buildCopilotSdkSandboxConfig enables allowLocalNetwork and includes loopback hosts for UI when allowedHosts is set', () => {
  const defaultCfg = buildCopilotSdkSandboxConfig(undefined, { platform: 'win32', sandboxSupported: true });
  assert.equal(defaultCfg.enabled, true);
  assert.equal(defaultCfg.userPolicy?.network?.allowLocalNetwork, true);
  assert.equal(defaultCfg.userPolicy?.network?.allowedHosts, undefined);

  const customHostsCfg = buildCopilotSdkSandboxConfig(
    {
      mode: 'copilot',
      enabled: true,
      addCurrentWorkingDirectory: true,
      sandboxMcpServers: true,
      sandboxLspServers: true,
      sandboxExtensions: true,
      allowBypass: false,
      allowDevToolAccess: true,
      allowedHosts: ['api.github.com', 'login.salesforce.com'],
    },
    { platform: 'win32', sandboxSupported: true }
  );
  assert.equal(customHostsCfg.enabled, true);
  assert.equal(customHostsCfg.userPolicy?.network?.allowLocalNetwork, true);
  assert.deepEqual(customHostsCfg.userPolicy?.network?.allowedHosts, [
    'api.github.com',
    'login.salesforce.com',
    '127.0.0.1',
    'localhost',
    '::1',
  ]);
});
