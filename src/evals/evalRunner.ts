import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { LlmProviderName } from '../config/schemas/qualityConfig';
import { runLocalMetadataPreflightGate } from '../core/gates/localMetadataPreflightGate';
import { ApprovalOptions, ChatMessage, CompletionMeta, IdeHostAdapter, ToolDefinition } from '../core/hostAdapter';
import { runHarnessPipeline } from '../core/harnessOrchestrator';
import { createReplayAdapter, RunRecording } from '../core/runRecorder';
import { listSpecSessions, loadSpecSession, SpecSession } from '../core/specStore';
import { UsageTracker, WorkflowUsageSummary } from '../core/usageTracker';
import { createUnifiedLlmProvider } from '../providers/providerFactory';
import { EVAL_SCENARIOS, EvalScenario, ScenarioAssertionResult } from './scenarios';

export interface EvalRubricBreakdown {
  pipelineAndReviewPoints: number; // max 30
  metadataPreflightPoints: number; // max 25
  bestPracticesPoints: number; // max 25
  scenarioAssertionsPoints: number; // max 20
}

export interface EvalScenarioReport {
  scenarioId: string;
  title: string;
  domain: string;
  passed: boolean;
  score: number;
  rubric: EvalRubricBreakdown;
  durationMs: number;
  pipelineCompleted: boolean;
  reviewerApproved: boolean;
  preflightFailures: string[];
  bestPracticeFindings: string[];
  scenarioAssertions: ScenarioAssertionResult[];
  usage: WorkflowUsageSummary;
  error?: string;
}

export interface EvalSuiteReport {
  timestamp: string;
  provider: LlmProviderName;
  modelOverride?: string;
  totalScenarios: number;
  passedScenarios: number;
  averageScore: number;
  totalDurationMs: number;
  totalInputTokens: number;
  totalCacheReadTokens: number;
  totalOutputTokens: number;
  totalAiCredits: number;
  scenarios: EvalScenarioReport[];
}

export interface RunEvalSuiteOptions {
  scenarioIds?: string[];
  provider?: LlmProviderName;
  modelOverride?: string;
  devOrg?: string;
  outputDir?: string;
  /** Optional directory containing candidate `.agent/skills` overrides to inject into each eval workspace. */
  overlaySkillsDir?: string;
  /** Optional directory containing candidate `.agent/roles` overrides to inject into each eval workspace. */
  overlayRolesDir?: string;
  /** Optional custom completion driver (used for deterministic unit tests and offline replay evals). */
  completionDriverFactory?: (scenario: EvalScenario, workspaceRoot: string) => IdeHostAdapter['generateCompletion'];
  onProgress?: (msg: string) => void;
}

async function seedScenarioWorkspace(workspaceRoot: string, seedFiles: Record<string, string>): Promise<void> {
  for (const [relPath, content] of Object.entries(seedFiles)) {
    const full = path.join(workspaceRoot, relPath);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, content, 'utf-8');
  }
}

async function collectWorkspaceFiles(dir: string, root = dir, out: string[] = []): Promise<string[]> {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.name.startsWith('.') || e.name === 'node_modules') continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) await collectWorkspaceFiles(full, root, out);
    else if (e.isFile()) out.push(path.relative(root, full).replace(/\\/g, '/'));
  }
  return out;
}

async function auditSalesforceBestPractices(
  workspaceRoot: string,
  allFiles: string[],
  spec?: SpecSession
): Promise<{ points: number; findings: string[] }> {
  let points = 25;
  const findings: string[] = [];

  const apexFiles = allFiles.filter((f) => f.endsWith('.cls'));
  const prodApex = apexFiles.filter((f) => !/Test\.cls$/i.test(f) && !f.endsWith('fflib_ApexMocks.cls'));
  const testApex = apexFiles.filter((f) => /Test\.cls$/i.test(f) && !f.endsWith('ExistingServiceTest.cls'));

  for (const rel of prodApex) {
    const txt = await fs.readFile(path.join(workspaceRoot, rel), 'utf-8').catch(() => '');
    if (/\bclass\s+[A-Za-z0-9_]+/.test(txt) && !/\b(with|inherited|without)\s+sharing\s+class\b/i.test(txt)) {
      points -= 6;
      findings.push(`${rel}: Production class omits explicit sharing declaration (with/inherited sharing).`);
    }
    if (/for\s*\([^)]*\)\s*\{[\s\S]{0,250}\[\s*SELECT\s+/i.test(txt)) {
      points -= 10;
      findings.push(`${rel}: Potential SOQL query inside loop detected.`);
    }
  }

  for (const rel of testApex) {
    const txt = await fs.readFile(path.join(workspaceRoot, rel), 'utf-8').catch(() => '');
    if (/\bSystem\s*\.\s*assert/i.test(txt)) {
      points -= 8;
      findings.push(`${rel}: Uses deprecated System.assert* instead of modern Assert.*.`);
    }
    if (/SeeAllData\s*=\s*true/i.test(txt)) {
      points -= 10;
      findings.push(`${rel}: Uses forbidden SeeAllData=true.`);
    }
    if (!/\bAssert\s*\./.test(txt)) {
      points -= 8;
      findings.push(`${rel}: Contains no modern Assert.* calls.`);
    }
  }

  if (testApex.length > 0) {
    const hasCoverageTrace = (spec?.testerReports ?? []).some((r) => r.acceptanceCriteriaCoverage.length > 0);
    if (!hasCoverageTrace) {
      points -= 5;
      findings.push('TesterReport is missing acceptanceCriteriaCoverage traceability entries.');
    }
  }

  return { points: Math.max(0, points), findings };
}

/**
 * Formats an `EvalSuiteReport` into a readable Markdown benchmark scorecard.
 */
export function formatEvalScorecardMarkdown(report: EvalSuiteReport): string {
  const cachePct =
    report.totalInputTokens > 0
      ? `${Math.round((report.totalCacheReadTokens / report.totalInputTokens) * 100)}%`
      : '0%';

  const rows = report.scenarios.map((s) => {
    const status = s.passed ? 'PASS' : 'FAIL';
    const sec = (s.durationMs / 1000).toFixed(1);
    return `| \`${s.scenarioId}\` | ${status} | **${s.score}/100** | ${s.rubric.pipelineAndReviewPoints}/30 | ${s.rubric.metadataPreflightPoints}/25 | ${s.rubric.bestPracticesPoints}/25 | ${s.rubric.scenarioAssertionsPoints}/20 | ${sec}s | ${s.usage.totalCalls} / ${s.usage.totalToolCalls} |`;
  });

  return [
    `# Billes Agent Harness Evaluation Scorecard`,
    '',
    `- **Timestamp:** ${report.timestamp}`,
    `- **Provider:** \`${report.provider}\`${report.modelOverride ? ` (model: \`${report.modelOverride}\`)` : ''}`,
    `- **Pass Rate:** **${report.passedScenarios}/${report.totalScenarios}** scenarios passed`,
    `- **Average Score:** **${report.averageScore}/100**`,
    `- **Total Duration:** ${(report.totalDurationMs / 1000).toFixed(1)}s`,
    `- **Tokens:** ${report.totalInputTokens} input (${report.totalCacheReadTokens} cached / ${cachePct}) | ${report.totalOutputTokens} output`,
    '',
    '| Scenario | Status | Score | Pipeline/Review | Metadata XML | Best Practices | Domain Checks | Time | LLM / Tool Calls |',
    '| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |',
    ...rows,
    '',
  ].join('\n');
}

/**
 * Runs the Salesforce SDD benchmark evaluation suite across selected scenarios,
 * producing a deterministic 100-point rubric scorecard per scenario.
 */
export async function runEvalSuite(options?: RunEvalSuiteOptions): Promise<{
  report: EvalSuiteReport;
  jsonPath?: string;
  markdownPath?: string;
}> {
  const providerName = options?.provider ?? 'copilot';
  const selected =
    options?.scenarioIds && options.scenarioIds.length > 0
      ? EVAL_SCENARIOS.filter((s) => options.scenarioIds!.includes(s.id))
      : EVAL_SCENARIOS;

  if (selected.length === 0) {
    throw new Error(
      `No matching eval scenarios found. Available IDs: ${EVAL_SCENARIOS.map((s) => s.id).join(', ')}`
    );
  }

  const scenarioReports: EvalScenarioReport[] = [];
  const suiteStart = Date.now();

  for (const scenario of selected) {
    options?.onProgress?.(`Running eval scenario [${scenario.id}]: ${scenario.title}...`);
    const tmpWorkspace = await fs.mkdtemp(path.join(os.tmpdir(), `billes-eval-${scenario.id}-`));
    const tmpSpecsRoot = await fs.mkdtemp(path.join(os.tmpdir(), `billes-eval-specs-`));
    const prevSpecsEnv = process.env.BILLES_SPECS_ROOT;
    process.env.BILLES_SPECS_ROOT = tmpSpecsRoot;

    const usageTracker = new UsageTracker();
    const start = Date.now();
    let sharedProvider: ReturnType<typeof createUnifiedLlmProvider> | undefined;

    try {
      await seedScenarioWorkspace(tmpWorkspace, scenario.seedFiles);
      if (options?.overlaySkillsDir) {
        const targetSkillsDir = path.join(tmpWorkspace, '.agent', 'skills');
        await fs.mkdir(targetSkillsDir, { recursive: true });
        await fs.cp(options.overlaySkillsDir, targetSkillsDir, { recursive: true, force: true }).catch(() => {});
      }
      if (options?.overlayRolesDir) {
        const targetRolesDir = path.join(tmpWorkspace, '.agent', 'roles');
        await fs.mkdir(targetRolesDir, { recursive: true });
        await fs.cp(options.overlayRolesDir, targetRolesDir, { recursive: true, force: true }).catch(() => {});
      }

      let completionFn: IdeHostAdapter['generateCompletion'];
      if (options?.completionDriverFactory) {
        completionFn = options.completionDriverFactory(scenario, tmpWorkspace);
      } else {
        sharedProvider = createUnifiedLlmProvider({
          provider: providerName,
          modelOverride: options?.modelOverride,
          workingDirectory: tmpWorkspace,
          onUsage: (u) => {
            usageTracker.recordUsage(u);
          },
        });
        completionFn = sharedProvider;
      }

      const SKIP_ORG_CHOICE = 'Skip org validation (offline workspace mode)';
      const adapter: IdeHostAdapter = {
        workspaceRoot: tmpWorkspace,
        devOrg: options?.devOrg,
        streamText: () => {},
        reportProgress: (msg) => options?.onProgress?.(`  [${scenario.id}] ${msg}`),
        onToolActivity: (ev) => {
          if (ev.status === 'running') {
            usageTracker.recordToolCall(ev.role, ev.packageId);
          }
        },
        requestApproval: async (_title: string, _desc: string, opts?: ApprovalOptions) => {
          if (opts?.gateMeta?.isDeployGate) {
            return false;
          }
          return true;
        },
        requestReviewGate: async (_title: string, _desc: string, opts?: ApprovalOptions) => {
          if (opts?.gateMeta?.isDeployGate) {
            return { action: 'cancel' };
          }
          return { action: 'approve' };
        },
        promptInput: async (_title, _prompt, promptOpts) => {
          if (!options?.devOrg && promptOpts?.choices?.includes(SKIP_ORG_CHOICE)) {
            return SKIP_ORG_CHOICE;
          }
          if (promptOpts?.defaultValue) {
            return promptOpts.defaultValue;
          }
          if (promptOpts?.choices && promptOpts.choices.length > 0) {
            return promptOpts.choices[0];
          }
          return SKIP_ORG_CHOICE;
        },
        generateCompletion: async (
          messages: ChatMessage[],
          tools: ToolDefinition[],
          tier: 'fast' | 'standard' | 'reasoning',
          meta?: CompletionMeta
        ) => {
          if (options?.completionDriverFactory) {
            usageTracker.recordUsage({ role: meta?.role ?? 'unknown', packageId: meta?.packageId });
          }
          return completionFn(messages, tools, tier, meta);
        },
      };

      let pipelineError: string | undefined;
      try {
        await runHarnessPipeline(scenario.featureRequest, adapter);
      } catch (err: unknown) {
        pipelineError = err instanceof Error ? err.message : String(err);
      }

      const specs = await listSpecSessions(tmpWorkspace);
      const latestSpec = specs[0] ? await loadSpecSession(tmpWorkspace, specs[0].id) : undefined;
      const pipelineCompleted = latestSpec?.status === 'completed' && !pipelineError;
      const reviewerApproved = Boolean(latestSpec?.reviewVerdict?.approved && !latestSpec?.reviewOverride);

      const pipelineAndReviewPoints = (pipelineCompleted ? 15 : 0) + (reviewerApproved ? 15 : 0);

      const allForceAppFiles = await collectWorkspaceFiles(path.join(tmpWorkspace, 'force-app'), tmpWorkspace);
      const preflight = await runLocalMetadataPreflightGate(tmpWorkspace, allForceAppFiles, {
        requireCompanionMeta: true,
      });
      const preflightFailures = preflight.failures.map((f) => `${f.filePath}: ${f.problem}`);
      const metadataPreflightPoints =
        pipelineError || allForceAppFiles.length === 0 ? 0 : Math.max(0, 25 - preflightFailures.length * 10);

      const bp = await auditSalesforceBestPractices(tmpWorkspace, allForceAppFiles, latestSpec);
      const assertions = await scenario.verifyWorkspace(tmpWorkspace);
      const passedAssertions = assertions.filter((a) => a.passed).length;
      const scenarioAssertionsPoints =
        pipelineError
          ? 0
          : assertions.length > 0
            ? Math.round((passedAssertions / assertions.length) * 20)
            : 20;

      const rubric: EvalRubricBreakdown = {
        pipelineAndReviewPoints,
        metadataPreflightPoints,
        bestPracticesPoints: pipelineError ? 0 : bp.points,
        scenarioAssertionsPoints,
      };
      const score =
        rubric.pipelineAndReviewPoints +
        rubric.metadataPreflightPoints +
        rubric.bestPracticesPoints +
        rubric.scenarioAssertionsPoints;

      scenarioReports.push({
        scenarioId: scenario.id,
        title: scenario.title,
        domain: scenario.domain,
        passed: pipelineCompleted && score >= 80,
        score,
        rubric,
        durationMs: Date.now() - start,
        pipelineCompleted,
        reviewerApproved,
        preflightFailures,
        bestPracticeFindings: bp.findings,
        scenarioAssertions: assertions,
        usage: usageTracker.getSummary(),
        ...(pipelineError ? { error: pipelineError } : {}),
      });
    } finally {
      if (sharedProvider) {
        await sharedProvider.dispose().catch(() => {});
      }
      if (prevSpecsEnv === undefined) delete process.env.BILLES_SPECS_ROOT;
      else process.env.BILLES_SPECS_ROOT = prevSpecsEnv;
      await fs.rm(tmpWorkspace, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
      await fs.rm(tmpSpecsRoot, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    }
  }

  const totalScenarios = scenarioReports.length;
  const passedScenarios = scenarioReports.filter((s) => s.passed).length;
  const averageScore =
    totalScenarios > 0
      ? Math.round(scenarioReports.reduce((sum, s) => sum + s.score, 0) / totalScenarios)
      : 0;

  const report: EvalSuiteReport = {
    timestamp: new Date().toISOString(),
    provider: providerName,
    ...(options?.modelOverride ? { modelOverride: options.modelOverride } : {}),
    totalScenarios,
    passedScenarios,
    averageScore,
    totalDurationMs: Date.now() - suiteStart,
    totalInputTokens: scenarioReports.reduce((s, r) => s + r.usage.totalInputTokens, 0),
    totalCacheReadTokens: scenarioReports.reduce((s, r) => s + r.usage.totalCacheReadTokens, 0),
    totalOutputTokens: scenarioReports.reduce((s, r) => s + r.usage.totalOutputTokens, 0),
    totalAiCredits: scenarioReports.reduce((s, r) => s + r.usage.totalAiCredits, 0),
    scenarios: scenarioReports,
  };

  let jsonPath: string | undefined;
  let markdownPath: string | undefined;
  if (options?.outputDir) {
    await fs.mkdir(options.outputDir, { recursive: true });
    const stamp = report.timestamp.replace(/[:.]/g, '-').slice(0, 19);
    jsonPath = path.join(options.outputDir, `eval-${stamp}.json`);
    markdownPath = path.join(options.outputDir, `eval-${stamp}.md`);
    await fs.writeFile(jsonPath, JSON.stringify(report, null, 2), 'utf-8');
    await fs.writeFile(markdownPath, formatEvalScorecardMarkdown(report), 'utf-8');
  }

  return { report, jsonPath, markdownPath };
}

export async function loadLatestEvalReport(workspaceRoot: string): Promise<EvalSuiteReport | undefined> {
  const dir = path.join(workspaceRoot, '.harness', 'evals');
  try {
    const files = (await fs.readdir(dir)).filter((f) => f.startsWith('eval-') && f.endsWith('.json')).sort().reverse();
    if (files.length === 0) {
      return undefined;
    }
    const raw = await fs.readFile(path.join(dir, files[0]), 'utf-8');
    return JSON.parse(raw) as EvalSuiteReport;
  } catch {
    return undefined;
  }
}

export function getEvalScenariosMeta() {
  return EVAL_SCENARIOS.map(({ id, title, domain, featureRequest }) => ({
    id,
    title,
    domain,
    featureRequest,
  }));
}

export interface WhatIfReplayOptions {
  recordingPath: string;
  provider?: LlmProviderName;
  modelOverride?: string;
  overlaySkillsDir?: string;
  /** When true, replays recorded completions deterministically instead of calling a live LLM. */
  offlineReplay?: boolean;
  onProgress?: (msg: string) => void;
}

export interface WhatIfReplayResult {
  recordingPath: string;
  featureRequest: string;
  matchedScenarioId?: string;
  report: EvalSuiteReport;
}

/**
 * Re-runs a recorded run (`RunRecording`) against the eval suite — either offline via
 * `createReplayAdapter` or live with a new model/skill overlay ("What-If Eval Replay").
 */
export async function runWhatIfEvalReplay(options: WhatIfReplayOptions): Promise<WhatIfReplayResult> {
  const raw = await fs.readFile(options.recordingPath, 'utf-8');
  const recording = JSON.parse(raw) as RunRecording;

  const matched =
    EVAL_SCENARIOS.find(
      (s) => s.featureRequest.trim().toLowerCase() === recording.featureRequest.trim().toLowerCase()
    ) ?? EVAL_SCENARIOS[0];

  const { report } = await runEvalSuite({
    scenarioIds: [matched.id],
    provider: options.provider,
    modelOverride: options.modelOverride,
    overlaySkillsDir: options.overlaySkillsDir,
    onProgress: options.onProgress,
    ...(options.offlineReplay
      ? {
          completionDriverFactory: (_scenario, workspaceRoot) => {
            const stubAdapter: IdeHostAdapter = {
              workspaceRoot,
              streamText: () => {},
              reportProgress: () => {},
              requestApproval: async () => true,
              promptInput: async () => '',
              generateCompletion: async () => '',
            };
            return createReplayAdapter(stubAdapter, recording).generateCompletion;
          },
        }
      : {}),
  });

  return {
    recordingPath: options.recordingPath,
    featureRequest: recording.featureRequest,
    matchedScenarioId: matched.id,
    report,
  };
}
