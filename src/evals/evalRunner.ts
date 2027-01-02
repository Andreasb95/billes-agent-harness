import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { getLegacyRepoHarnessDir, getProjectDataDir } from '../core/harnessPaths';
import { LlmProviderName } from '../config/schemas/qualityConfig';
import { runLocalMetadataPreflightGate } from '../core/gates/localMetadataPreflightGate';
import { ApprovalOptions, ChatMessage, CompletionMeta, IdeHostAdapter, ToolDefinition } from '../core/hostAdapter';
import { runHarnessPipeline } from '../core/harnessOrchestrator';
import { createReplayAdapter, RunRecording } from '../core/runRecorder';
import { listSpecSessions, loadSpecSession, SpecSession } from '../core/specStore';
import { UsageTracker, WorkflowUsageSummary } from '../core/usageTracker';
import { createUnifiedLlmProvider } from '../providers/providerFactory';
import { analyzeApexAst, stripApexCommentsAndStrings } from '../utils/apexAst';
import { loadSfdxProjectInfo } from '../utils/sfdxProject';
import { EVAL_SCENARIOS, EvalScenario, ScenarioAssertionResult } from './scenarios';

export interface EvalRubricBreakdown {
  pipelineAndReviewPoints: number; // max 30
  metadataPreflightPoints: number; // max 25
  bestPracticesPoints: number; // max 25
  scenarioAssertionsPoints: number; // max 20
}

export const EVAL_RUBRIC_MAX_WEIGHTS: Readonly<EvalRubricBreakdown> = {
  pipelineAndReviewPoints: 30,
  metadataPreflightPoints: 25,
  bestPracticesPoints: 25,
  scenarioAssertionsPoints: 20,
};

export interface MinMaxMeanStats {
  min: number;
  max: number;
  mean: number;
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
  trials?: number;
  passedTrials?: number;
  trialScores?: number[];
  /** At least 1 of k trials passed (empirical). */
  passAtK?: boolean;
  /** All k trials passed (empirical consistency). */
  passHatK?: boolean;
  /** Probabilistic pass@k = 1 - (1 - p)^k. */
  passAtKRate?: number;
  /** Probabilistic pass^k = p^k. */
  passHatKRate?: number;
  meanScore?: number;
  scoreStdDev?: number;
  tokenStats?: MinMaxMeanStats;
  durationStatsMs?: MinMaxMeanStats;
  error?: string;
}

export interface EvalSuiteReport {
  timestamp: string;
  provider: LlmProviderName;
  modelOverride?: string;
  trials?: number;
  totalScenarios: number;
  passedScenarios: number;
  passAtKScenarios?: number;
  passHatKScenarios?: number;
  passAtKRate?: number;
  passHatKRate?: number;
  averageScore: number;
  scoreStdDev?: number;
  totalDurationMs: number;
  totalInputTokens: number;
  totalCacheReadTokens: number;
  totalOutputTokens: number;
  totalAiCredits: number;
  tokenStats?: MinMaxMeanStats;
  durationStatsMs?: MinMaxMeanStats;
  scenarios: EvalScenarioReport[];
}

export interface RunEvalSuiteOptions {
  scenarioIds?: string[];
  provider?: LlmProviderName;
  modelOverride?: string;
  devOrg?: string;
  outputDir?: string;
  /** Number of independent trials `k` per scenario for `pass@k` & `pass^k` statistical consistency (default 1). */
  trials?: number;
  /** Optional directory containing candidate `.agent/skills` overrides to inject into each eval workspace. */
  overlaySkillsDir?: string;
  /** Optional directory containing candidate `.agent/rules` overrides to inject into each eval workspace. */
  overlayRulesDir?: string;
  /** Optional directory containing candidate `.agent/roles` overrides to inject into each eval workspace. */
  overlayRolesDir?: string;
  /** Optional custom completion driver (used for deterministic unit tests and offline replay evals). */
  completionDriverFactory?: (scenario: EvalScenario, workspaceRoot: string) => IdeHostAdapter['generateCompletion'];
  onProgress?: (msg: string) => void;
}

function computeMean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((s, v) => s + v, 0) / values.length;
}

function computeStdDev(values: number[]): number {
  if (values.length <= 1) return 0;
  const mean = computeMean(values);
  const variance = values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / values.length;
  return Math.round(Math.sqrt(variance) * 100) / 100;
}

function computeMinMaxMean(values: number[]): MinMaxMeanStats {
  if (values.length === 0) {
    return { min: 0, max: 0, mean: 0 };
  }
  return {
    min: Math.min(...values),
    max: Math.max(...values),
    mean: Math.round(computeMean(values)),
  };
}

function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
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

/**
 * Discovers all files across every `packageDirectories` entry configured in `sfdx-project.json`,
 * falling back to `force-app` when no package directories are configured.
 */
export async function collectSfdxPackageFiles(workspaceRoot: string): Promise<string[]> {
  const sfdxInfo = await loadSfdxProjectInfo(workspaceRoot);
  const packageDirs = sfdxInfo.packageDirs.length > 0 ? sfdxInfo.packageDirs : ['force-app'];
  const seen = new Set<string>();
  const out: string[] = [];

  for (const pkgDir of packageDirs) {
    const files = await collectWorkspaceFiles(path.join(workspaceRoot, pkgDir), workspaceRoot);
    for (const file of files) {
      if (!seen.has(file)) {
        seen.add(file);
        out.push(file);
      }
    }
  }
  return out;
}

const FLOW_DML_SOQL_TAGS = new Set([
  'recordLookups',
  'recordUpdates',
  'recordCreates',
  'recordDeletes',
]);

const FLOW_ELEMENT_TAGS = [
  'loops',
  'recordLookups',
  'recordUpdates',
  'recordCreates',
  'recordDeletes',
  'assignments',
  'decisions',
  'actionCalls',
  'subflows',
  'screens',
  'collectionProcessors',
  'transforms',
  'waits',
  'customErrors',
];

function extractFlowTagText(xml: string, tagName: string): string | undefined {
  const m = xml.match(new RegExp(`<${tagName}>([\\s\\S]*?)<\\/${tagName}>`));
  return m ? m[1].trim() : undefined;
}

function extractFlowTargetReferences(xmlBlock: string): string[] {
  const withoutFault = xmlBlock.replace(/<faultConnector>[\s\S]*?<\/faultConnector>/g, '');
  const targets: string[] = [];
  for (const m of withoutFault.matchAll(/<targetReference>\s*([^<\s][^<]*?)\s*<\/targetReference>/g)) {
    const ref = m[1].trim();
    if (ref) targets.push(ref);
  }
  return targets;
}

function findFlowLoopDataOperation(
  xml: string
): { loopName: string; elementTag: string; elementName: string } | undefined {
  if (!/<loops[\s>]/i.test(xml)) {
    return undefined;
  }

  // Direct nested check (synthetic or malformed Flow XML embedding data ops inside <loops>)
  for (const loopMatch of xml.matchAll(/<loops(?:\s[^>]*)?>([\s\S]*?)<\/loops>/g)) {
    const body = loopMatch[1];
    const loopName = extractFlowTagText(body, 'name') ?? 'unnamed_loop';
    for (const tag of FLOW_DML_SOQL_TAGS) {
      const nestedMatch = body.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`));
      if (nestedMatch) {
        return {
          loopName,
          elementTag: tag,
          elementName: extractFlowTagText(nestedMatch[1], 'name') ?? tag,
        };
      }
    }
  }

  // Graph-based traversal from <loops><nextValueConnector> before returning to the loop
  interface FlowNode {
    name: string;
    tag: string;
    isDataOp: boolean;
    targets: string[];
    nextValueTargets: string[];
  }

  const nodes = new Map<string, FlowNode>();
  const loops: FlowNode[] = [];

  for (const tag of FLOW_ELEMENT_TAGS) {
    const blockRegex = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'g');
    for (const match of xml.matchAll(blockRegex)) {
      const body = match[1];
      const name = extractFlowTagText(body, 'name');
      if (!name) continue;

      const isDataOp = FLOW_DML_SOQL_TAGS.has(tag);
      let nextValueTargets: string[] = [];
      if (tag === 'loops') {
        const nextValMatch = body.match(/<nextValueConnector>([\s\S]*?)<\/nextValueConnector>/);
        if (nextValMatch) {
          nextValueTargets = extractFlowTargetReferences(nextValMatch[1]);
        }
      }

      const node: FlowNode = {
        name,
        tag,
        isDataOp,
        targets: extractFlowTargetReferences(body),
        nextValueTargets,
      };
      nodes.set(name, node);
      if (tag === 'loops') {
        loops.push(node);
      }
    }
  }

  for (const loop of loops) {
    const visited = new Set<string>([loop.name]);
    const queue = [...loop.nextValueTargets];

    while (queue.length > 0) {
      const currentName = queue.shift()!;
      if (visited.has(currentName)) continue;
      visited.add(currentName);

      const node = nodes.get(currentName);
      if (!node) continue;

      if (node.isDataOp) {
        return {
          loopName: loop.name,
          elementTag: node.tag,
          elementName: node.name,
        };
      }

      for (const nextTarget of node.targets) {
        if (!visited.has(nextTarget)) {
          queue.push(nextTarget);
        }
      }
    }
  }

  return undefined;
}

function extractTriggerBody(strippedTriggerSource: string): string {
  const braceIdx = strippedTriggerSource.indexOf('{');
  return braceIdx >= 0 ? strippedTriggerSource.slice(braceIdx + 1) : strippedTriggerSource;
}

/**
 * Audits generated Salesforce Apex (.cls), Trigger (.trigger), and Flow (.flow-meta.xml) files
 * using structural AST comment/string-stripping, loop-scope lexing, and Flow graph traversal
 * so comments and string literals never trigger false positives.
 */
export async function auditSalesforceBestPractices(
  workspaceRoot: string,
  allFiles: string[],
  spec?: SpecSession
): Promise<{ points: number; findings: string[] }> {
  let points = 25;
  const findings: string[] = [];

  const apexFiles = allFiles.filter((f) => f.endsWith('.cls'));
  const prodApex = apexFiles.filter((f) => !/Test\.cls$/i.test(f) && !f.endsWith('fflib_ApexMocks.cls'));
  const testApex = apexFiles.filter((f) => /Test\.cls$/i.test(f) && !f.endsWith('ExistingServiceTest.cls'));
  const triggerFiles = allFiles.filter((f) => f.endsWith('.trigger'));
  const flowFiles = allFiles.filter((f) => f.endsWith('.flow-meta.xml'));

  for (const rel of prodApex) {
    const txt = await fs.readFile(path.join(workspaceRoot, rel), 'utf-8').catch(() => '');
    const ast = analyzeApexAst(txt);
    const topLevelProdClasses = ast.classes.filter((c) => c.isTopLevel && c.kind === 'class');
    if (
      !ast.isTestClass &&
      topLevelProdClasses.length > 0 &&
      topLevelProdClasses.some((c) => c.sharing === 'none')
    ) {
      points -= 6;
      findings.push(`${rel}: Production class omits explicit sharing declaration (with/inherited sharing).`);
    }
    if (ast.soqlInLoopLines.length > 0) {
      points -= 10;
      findings.push(
        `${rel}: Potential SOQL query inside loop detected on line(s) ${ast.soqlInLoopLines.join(', ')}.`
      );
    }
  }

  for (const rel of triggerFiles) {
    const txt = await fs.readFile(path.join(workspaceRoot, rel), 'utf-8').catch(() => '');
    const stripped = stripApexCommentsAndStrings(txt);
    const body = extractTriggerBody(stripped);
    if (/\[\s*SELECT\b/i.test(body) || /\bDatabase\.query\s*\(/i.test(body)) {
      points -= 8;
      findings.push(
        `${rel}: Trigger contains SOQL query directly inside trigger body; delegate logic to a Trigger Handler class.`
      );
    }
    if (/\b(?:insert|update|delete|upsert)\b/i.test(body)) {
      points -= 8;
      findings.push(
        `${rel}: Trigger contains DML statement directly inside trigger body; delegate logic to a Trigger Handler class.`
      );
    }
  }

  for (const rel of flowFiles) {
    const xml = await fs.readFile(path.join(workspaceRoot, rel), 'utf-8').catch(() => '');
    const loopViolation = findFlowLoopDataOperation(xml);
    if (loopViolation) {
      points -= 10;
      findings.push(
        `${rel}: Flow executes DML/SOQL (<${loopViolation.elementTag}> "${loopViolation.elementName}") inside loop "${loopViolation.loopName}". Move data operations outside the loop.`
      );
    }
  }

  for (const rel of testApex) {
    const txt = await fs.readFile(path.join(workspaceRoot, rel), 'utf-8').catch(() => '');
    const ast = analyzeApexAst(txt);
    if (ast.hasDeprecatedSystemAssert) {
      points -= 8;
      findings.push(`${rel}: Uses deprecated System.assert* instead of modern Assert.*.`);
    }
    if (ast.hasSeeAllDataTrue) {
      points -= 10;
      findings.push(`${rel}: Uses forbidden SeeAllData=true.`);
    }
    if (!ast.hasModernAssert) {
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
 * Formats an `EvalSuiteReport` into a readable Markdown benchmark scorecard,
 * including `pass@k`, `pass^k`, score standard deviation, and min/max/mean token & duration stats.
 */
export function formatEvalScorecardMarkdown(report: EvalSuiteReport): string {
  const trials = report.trials ?? 1;
  const cachePct =
    report.totalInputTokens > 0
      ? `${Math.round((report.totalCacheReadTokens / report.totalInputTokens) * 100)}%`
      : '0%';

  const rows = report.scenarios.map((s) => {
    const status = s.passed ? 'PASS' : 'FAIL';
    const sec = (s.durationMs / 1000).toFixed(1);
    const stdSuffix = trials > 1 && s.scoreStdDev !== undefined ? ` (±${s.scoreStdDev})` : '';
    const passAtLabel = s.passAtK ?? s.passed ? 'PASS' : 'FAIL';
    const passHatLabel = s.passHatK ?? s.passed ? 'PASS' : 'FAIL';
    const tokLabel = s.tokenStats
      ? `${s.tokenStats.min}/${s.tokenStats.mean}/${s.tokenStats.max}`
      : `${s.usage.totalInputTokens + s.usage.totalOutputTokens}`;
    return `| \`${s.scenarioId}\` | ${status} | **${s.score}/100**${stdSuffix} | ${passAtLabel} (${Math.round((s.passAtKRate ?? (s.passed ? 1 : 0)) * 100)}%) | ${passHatLabel} (${Math.round((s.passHatKRate ?? (s.passed ? 1 : 0)) * 100)}%) | ${s.rubric.pipelineAndReviewPoints}/30 | ${s.rubric.metadataPreflightPoints}/25 | ${s.rubric.bestPracticesPoints}/25 | ${s.rubric.scenarioAssertionsPoints}/20 | ${sec}s | ${tokLabel} |`;
  });

  const summaryLines = [
    `# Bille's Agent Harness Evaluation Scorecard`,
    '',
    `- **Timestamp:** ${report.timestamp}`,
    `- **Provider:** \`${report.provider}\`${report.modelOverride ? ` (model: \`${report.modelOverride}\`)` : ''}`,
    `- **Trials per Scenario (k):** \`${trials}\``,
    `- **Pass Rate:** **${report.passedScenarios}/${report.totalScenarios}** scenarios passed`,
    `- **Consistency (\`pass@${trials}\` / \`pass^${trials}\`):** \`pass@${trials}\` = **${report.passAtKScenarios ?? report.passedScenarios}/${report.totalScenarios}** (${Math.round((report.passAtKRate ?? 0) * 100)}%) | \`pass^${trials}\` = **${report.passHatKScenarios ?? report.passedScenarios}/${report.totalScenarios}** (${Math.round((report.passHatKRate ?? 0) * 100)}%)`,
    `- **Average Score:** **${report.averageScore}/100**${report.scoreStdDev !== undefined ? ` (StdDev: ±${report.scoreStdDev})` : ''}`,
    `- **Total Duration:** ${(report.totalDurationMs / 1000).toFixed(1)}s${report.durationStatsMs ? ` (min/mean/max per trial: ${report.durationStatsMs.min}/${report.durationStatsMs.mean}/${report.durationStatsMs.max} ms)` : ''}`,
    `- **Tokens:** ${report.totalInputTokens} input (${report.totalCacheReadTokens} cached / ${cachePct}) | ${report.totalOutputTokens} output${report.tokenStats ? ` (min/mean/max per trial: ${report.tokenStats.min}/${report.tokenStats.mean}/${report.tokenStats.max})` : ''}`,
    '',
    `| Scenario | Status | Score | \`pass@${trials}\` | \`pass^${trials}\` | Pipeline/Review | Metadata XML | Best Practices | Domain Checks | Time | Tokens (min/mean/max) |`,
    '| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |',
    ...rows,
    '',
  ];

  return summaryLines.join('\n');
}

async function runSingleScenarioTrial(
  scenario: EvalScenario,
  trialIndex: number,
  totalTrials: number,
  providerName: LlmProviderName,
  options?: RunEvalSuiteOptions
): Promise<EvalScenarioReport> {
  if (totalTrials > 1) {
    options?.onProgress?.(
      `Running eval scenario [${scenario.id}] (trial ${trialIndex}/${totalTrials}): ${scenario.title}...`
    );
  } else {
    options?.onProgress?.(`Running eval scenario [${scenario.id}]: ${scenario.title}...`);
  }

  const tmpWorkspace = await fs.mkdtemp(path.join(os.tmpdir(), `billes-eval-${scenario.id}-t${trialIndex}-`));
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
    if (options?.overlayRulesDir) {
      const targetRulesDir = path.join(tmpWorkspace, '.agent', 'rules');
      await fs.mkdir(targetRulesDir, { recursive: true });
      await fs.cp(options.overlayRulesDir, targetRulesDir, { recursive: true, force: true }).catch(() => {});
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

    const allPackageFiles = await collectSfdxPackageFiles(tmpWorkspace);
    const preflight = await runLocalMetadataPreflightGate(tmpWorkspace, allPackageFiles, {
      requireCompanionMeta: true,
    });
    const preflightFailures = preflight.failures.map((f) => `${f.filePath}: ${f.problem}`);
    const metadataPreflightPoints =
      pipelineError || allPackageFiles.length === 0 ? 0 : Math.max(0, 25 - preflightFailures.length * 10);

    const bp = await auditSalesforceBestPractices(tmpWorkspace, allPackageFiles, latestSpec);
    const assertions = await scenario.verifyWorkspace(tmpWorkspace);
    const passedAssertions = assertions.filter((a) => a.passed).length;
    const scenarioAssertionsPoints = pipelineError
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

    return {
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
    };
  } finally {
    await usageTracker.flushTelemetry().catch(() => {});
    if (sharedProvider) {
      await sharedProvider.dispose().catch(() => {});
    }
    if (prevSpecsEnv === undefined) delete process.env.BILLES_SPECS_ROOT;
    else process.env.BILLES_SPECS_ROOT = prevSpecsEnv;
    await fs.rm(tmpWorkspace, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    await fs.rm(tmpSpecsRoot, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}

function aggregateTrialReports(scenario: EvalScenario, trialRuns: EvalScenarioReport[]): EvalScenarioReport {
  const k = trialRuns.length;
  const passedTrials = trialRuns.filter((t) => t.passed).length;
  const p = k > 0 ? passedTrials / k : 0;
  const passAtK = passedTrials >= 1;
  const passHatK = passedTrials === k;
  const passAtKRate = round4(1 - (1 - p) ** k);
  const passHatKRate = round4(p ** k);

  const scores = trialRuns.map((t) => t.score);
  const meanScore = Math.round(computeMean(scores) * 100) / 100;
  const scoreStdDev = computeStdDev(scores);
  const durations = trialRuns.map((t) => t.durationMs);
  const tokensPerTrial = trialRuns.map((t) => t.usage.totalInputTokens + t.usage.totalOutputTokens);

  const representative = trialRuns[trialRuns.length - 1];
  const summedUsage: WorkflowUsageSummary = {
    totalInputTokens: trialRuns.reduce((s, t) => s + t.usage.totalInputTokens, 0),
    totalCacheReadTokens: trialRuns.reduce((s, t) => s + t.usage.totalCacheReadTokens, 0),
    totalCacheWriteTokens: trialRuns.reduce((s, t) => s + t.usage.totalCacheWriteTokens, 0),
    totalOutputTokens: trialRuns.reduce((s, t) => s + t.usage.totalOutputTokens, 0),
    totalAiCredits: trialRuns.reduce((s, t) => s + t.usage.totalAiCredits, 0),
    totalCalls: trialRuns.reduce((s, t) => s + t.usage.totalCalls, 0),
    totalToolCalls: trialRuns.reduce((s, t) => s + t.usage.totalToolCalls, 0),
    byAgent: representative.usage.byAgent,
  };

  const avgRubric: EvalRubricBreakdown = {
    pipelineAndReviewPoints: Math.round(computeMean(trialRuns.map((t) => t.rubric.pipelineAndReviewPoints))),
    metadataPreflightPoints: Math.round(computeMean(trialRuns.map((t) => t.rubric.metadataPreflightPoints))),
    bestPracticesPoints: Math.round(computeMean(trialRuns.map((t) => t.rubric.bestPracticesPoints))),
    scenarioAssertionsPoints: Math.round(computeMean(trialRuns.map((t) => t.rubric.scenarioAssertionsPoints))),
  };

  const firstError = trialRuns.find((t) => t.error)?.error;

  return {
    scenarioId: scenario.id,
    title: scenario.title,
    domain: scenario.domain,
    passed: k === 1 ? representative.passed : passHatK,
    score: Math.round(meanScore),
    rubric: avgRubric,
    durationMs: durations.reduce((s, d) => s + d, 0),
    pipelineCompleted: trialRuns.every((t) => t.pipelineCompleted),
    reviewerApproved: trialRuns.every((t) => t.reviewerApproved),
    preflightFailures: Array.from(new Set(trialRuns.flatMap((t) => t.preflightFailures))),
    bestPracticeFindings: Array.from(new Set(trialRuns.flatMap((t) => t.bestPracticeFindings))),
    scenarioAssertions: representative.scenarioAssertions,
    usage: summedUsage,
    trials: k,
    passedTrials,
    trialScores: scores,
    passAtK,
    passHatK,
    passAtKRate,
    passHatKRate,
    meanScore,
    scoreStdDev,
    tokenStats: computeMinMaxMean(tokensPerTrial),
    durationStatsMs: computeMinMaxMean(durations),
    ...(firstError ? { error: firstError } : {}),
  };
}

/**
 * Runs the Salesforce SDD benchmark evaluation suite across selected scenarios (and `trials = k`),
 * producing a deterministic 100-point rubric scorecard + `pass@k` / `pass^k` consistency metrics.
 */
export async function runEvalSuite(options?: RunEvalSuiteOptions): Promise<{
  report: EvalSuiteReport;
  jsonPath?: string;
  markdownPath?: string;
}> {
  const providerName = options?.provider ?? 'copilot';
  const trials = Math.max(1, Math.floor(options?.trials ?? 1));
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
  const allTrialTokens: number[] = [];
  const allTrialDurations: number[] = [];
  const allTrialScores: number[] = [];
  const suiteStart = Date.now();

  for (const scenario of selected) {
    const trialRuns: EvalScenarioReport[] = [];
    for (let t = 1; t <= trials; t++) {
      const res = await runSingleScenarioTrial(scenario, t, trials, providerName, options);
      trialRuns.push(res);
      allTrialTokens.push(res.usage.totalInputTokens + res.usage.totalOutputTokens);
      allTrialDurations.push(res.durationMs);
      allTrialScores.push(res.score);
    }
    scenarioReports.push(aggregateTrialReports(scenario, trialRuns));
  }

  const totalScenarios = scenarioReports.length;
  const passedScenarios = scenarioReports.filter((s) => s.passed).length;
  const passAtKScenarios = scenarioReports.filter((s) => s.passAtK).length;
  const passHatKScenarios = scenarioReports.filter((s) => s.passHatK).length;
  const averageScore =
    totalScenarios > 0
      ? Math.round(scenarioReports.reduce((sum, s) => sum + s.score, 0) / totalScenarios)
      : 0;
  const passAtKRate =
    totalScenarios > 0
      ? round4(computeMean(scenarioReports.map((s) => s.passAtKRate ?? (s.passed ? 1 : 0))))
      : 0;
  const passHatKRate =
    totalScenarios > 0
      ? round4(computeMean(scenarioReports.map((s) => s.passHatKRate ?? (s.passed ? 1 : 0))))
      : 0;

  const report: EvalSuiteReport = {
    timestamp: new Date().toISOString(),
    provider: providerName,
    ...(options?.modelOverride ? { modelOverride: options.modelOverride } : {}),
    trials,
    totalScenarios,
    passedScenarios,
    passAtKScenarios,
    passHatKScenarios,
    passAtKRate,
    passHatKRate,
    averageScore,
    scoreStdDev: computeStdDev(allTrialScores),
    totalDurationMs: Date.now() - suiteStart,
    totalInputTokens: scenarioReports.reduce((s, r) => s + r.usage.totalInputTokens, 0),
    totalCacheReadTokens: scenarioReports.reduce((s, r) => s + r.usage.totalCacheReadTokens, 0),
    totalOutputTokens: scenarioReports.reduce((s, r) => s + r.usage.totalOutputTokens, 0),
    totalAiCredits: scenarioReports.reduce((s, r) => s + r.usage.totalAiCredits, 0),
    tokenStats: computeMinMaxMean(allTrialTokens),
    durationStatsMs: computeMinMaxMean(allTrialDurations),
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
  const dirs = [
    getProjectDataDir(workspaceRoot, 'evals'),
    getLegacyRepoHarnessDir(workspaceRoot, 'evals'),
  ];
  for (const dir of dirs) {
    try {
      const files = (await fs.readdir(dir))
        .filter((f) => f.startsWith('eval-') && f.endsWith('.json'))
        .sort()
        .reverse();
      if (files.length === 0) {
        continue;
      }
      const raw = await fs.readFile(path.join(dir, files[0]), 'utf-8');
      return JSON.parse(raw) as EvalSuiteReport;
    } catch {
      // Try next candidate dir
    }
  }
  return undefined;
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
  overlayRulesDir?: string;
  trials?: number;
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
    overlayRulesDir: options.overlayRulesDir,
    trials: options.offlineReplay ? 1 : options.trials,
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
