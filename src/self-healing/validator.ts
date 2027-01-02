import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { DEFAULT_SELF_HEALING_CONFIG, type LlmProviderName } from '../config/schemas/qualityConfig';
import { type EvalSuiteReport, runWhatIfEvalReplay } from '../evals/evalRunner';
import { createGitWorktree, removeGitWorktree } from '../tools/gitTools';
import { execGit } from '../utils/processRunner';
import type { EvalReplaySummary, HealingProposal, SelfHealingConfig, ValidationVerdict } from './types';

const HARD_IMMUTABLE_PREFIXES = [
  'src/',
  'test/',
  '.harness/',
  'harness.config.json',
  '.harness/harness.config.json',
  'model-routing.config.json',
  'evaluators/',
];

function normalizeRepoRelPath(rawPath: string): string {
  const replaced = rawPath.replace(/\\/g, '/').trim();
  if (!replaced || replaced.includes('\0')) {
    throw new Error(`Invalid file path "${rawPath}": empty or contains null byte.`);
  }
  if (replaced.startsWith('/') || /^[a-zA-Z]:/.test(replaced)) {
    throw new Error(`Blocked absolute path "${rawPath}": only repository-relative allowlisted paths are permitted.`);
  }
  const segments = replaced.split('/');
  if (segments.some((seg) => seg === '..')) {
    throw new Error(`Blocked path traversal "${rawPath}": ".." segments are forbidden.`);
  }
  const normalized = path.posix.normalize(replaced).replace(/^\.\//, '');
  if (normalized === '..' || normalized.startsWith('../')) {
    throw new Error(`Blocked path traversal "${rawPath}".`);
  }
  return normalized;
}

/**
 * Enforces the Core Architectural Invariant:
 * - Hard-blocks path traversal (`..`), absolute paths, immutable control-plane prefixes,
 *   and anything outside `config.mutablePathPrefixes` (`.agent/skills/`, `.agent/rules/`).
 */
export function assertPathAllowed(targetFile: string, config: SelfHealingConfig = { ...DEFAULT_SELF_HEALING_CONFIG }): string {
  const normalized = normalizeRepoRelPath(targetFile);
  const lower = normalized.toLowerCase();

  const immutableList = Array.from(
    new Set([...HARD_IMMUTABLE_PREFIXES, ...(config.immutablePathPrefixes ?? [])])
  ).map((p) => p.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase());

  for (const imm of immutableList) {
    const immNoSlash = imm.replace(/\/+$/, '');
    if (lower === immNoSlash || lower.startsWith(imm.endsWith('/') ? imm : `${imm}/`)) {
      throw new Error(`Blocked immutable control-plane path "${normalized}" (matches "${imm}").`);
    }
  }

  const mutableList = (config.mutablePathPrefixes ?? DEFAULT_SELF_HEALING_CONFIG.mutablePathPrefixes).map((p) =>
    p.replace(/\\/g, '/').replace(/^\/+/, '')
  );

  const isMutable = mutableList.some((prefix) => {
    const withSlash = prefix.endsWith('/') ? prefix : `${prefix}/`;
    return normalized.startsWith(withSlash);
  });

  if (!isMutable) {
    throw new Error(
      `Blocked path "${normalized}": outside mutable allowlist (${mutableList.join(', ')}).`
    );
  }

  return normalized;
}

/**
 * Parses `---` / `+++` (and `diff --git`) headers from a unified diff to extract every touched file path.
 */
export function extractDiffTouchedPaths(unifiedDiff: string): string[] {
  const paths = new Set<string>();
  for (const rawLine of unifiedDiff.split(/\r?\n/)) {
    if (rawLine.startsWith('--- ') || rawLine.startsWith('+++ ')) {
      let candidate = rawLine.slice(4).trim();
      // Strip optional trailing timestamp after tab
      const tabIdx = candidate.indexOf('\t');
      if (tabIdx !== -1) candidate = candidate.slice(0, tabIdx).trim();
      if (candidate === '/dev/null') continue;
      if (candidate.startsWith('a/') || candidate.startsWith('b/')) {
        candidate = candidate.slice(2);
      }
      if (candidate) {
        paths.add(candidate);
      }
    }
  }
  return Array.from(paths);
}

/**
 * Ensures the unified diff touches at least one file and every touched file passes `assertPathAllowed`.
 */
export function assertDiffPathsAllowed(
  unifiedDiff: string,
  config: SelfHealingConfig = { ...DEFAULT_SELF_HEALING_CONFIG }
): string[] {
  const touched = extractDiffTouchedPaths(unifiedDiff);
  if (touched.length === 0) {
    throw new Error('Invalid unified diff: no touched file headers (--- / +++) found.');
  }
  return touched.map((p) => assertPathAllowed(p, config));
}

export function summarizeEvalReport(report: EvalSuiteReport): EvalReplaySummary {
  const scenarioResults = report.scenarios.map((s) => ({
    scenarioId: s.scenarioId,
    passed: s.passed,
    score: s.score,
  }));
  const passed = scenarioResults.filter((s) => s.passed).length;
  const total = scenarioResults.length;
  return {
    passed,
    failed: total - passed,
    total,
    averageScore: report.averageScore,
    scenarioResults,
  };
}

export interface ValidateWorktreeDeps {
  runOfflineEval?: (opts: {
    recordingPath: string;
    overlaySkillsDir?: string;
    overlayRulesDir?: string;
    worktreePath?: string;
  }) => Promise<EvalReplaySummary>;
  createWorktree?: (repoRoot: string, worktreePath: string) => Promise<void>;
  applyPatch?: (worktreePath: string, unifiedDiff: string) => Promise<void>;
  removeWorktree?: (repoRoot: string, worktreePath: string) => Promise<void>;
}

export interface ValidateProposalOptions extends ValidateWorktreeDeps {
  /**
   * When true, replays recorded completions deterministically without calling a live LLM.
   * Defaults to `false` so candidate `.agent/skills` / `.agent/rules` overlays actually
   * influence model outputs during what-if validation; set `true` only for deterministic
   * dry/offline replay.
   */
  offlineReplay?: boolean;
  provider?: LlmProviderName;
  modelOverride?: string;
}

/**
 * Validates a `HealingProposal` in a temporary detached Git worktree using eval replay.
 * Approves ONLY if `regressions.length === 0` AND `candidate.passed > baseline.passed`.
 * Always removes the temporary worktree in a `finally` block.
 */
export async function validateProposalInWorktree(
  repoRoot: string,
  recordingPath: string,
  proposal: HealingProposal,
  config: SelfHealingConfig = { ...DEFAULT_SELF_HEALING_CONFIG },
  deps?: ValidateProposalOptions
): Promise<ValidationVerdict> {
  assertPathAllowed(proposal.targetFile, config);
  assertDiffPathsAllowed(proposal.unifiedDiff, config);

  const offlineReplay = deps?.offlineReplay ?? false;
  const runOfflineEval =
    deps?.runOfflineEval ??
    (async (opts) => {
      const res = await runWhatIfEvalReplay({
        recordingPath: opts.recordingPath,
        offlineReplay,
        provider: deps?.provider,
        modelOverride: deps?.modelOverride,
        overlaySkillsDir: opts.overlaySkillsDir,
        overlayRulesDir: opts.overlayRulesDir,
      });
      return summarizeEvalReport(res.report);
    });

  const baseline = await runOfflineEval({ recordingPath });

  const worktreePath = path.join(os.tmpdir(), `billes-heal-wt-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);

  try {
    if (deps?.createWorktree) {
      await deps.createWorktree(repoRoot, worktreePath);
    } else {
      await createGitWorktree(repoRoot, {
        worktreePath,
        baseBranch: 'HEAD',
        detach: true,
      });
    }

    if (deps?.applyPatch) {
      await deps.applyPatch(worktreePath, proposal.unifiedDiff);
    } else {
      const patchFile = path.join(worktreePath, '.billes-heal-candidate.patch');
      await fs.writeFile(patchFile, proposal.unifiedDiff.endsWith('\n') ? proposal.unifiedDiff : `${proposal.unifiedDiff}\n`, 'utf-8');
      try {
        const checkRes = await execGit(['apply', '--check', patchFile], worktreePath);
        if (checkRes.exitCode !== 0) {
          throw new Error(`git apply --check failed: ${checkRes.stderr || checkRes.stdout}`);
        }
        const applyRes = await execGit(['apply', patchFile], worktreePath);
        if (applyRes.exitCode !== 0) {
          throw new Error(`git apply failed: ${applyRes.stderr || applyRes.stdout}`);
        }
      } finally {
        await fs.rm(patchFile, { force: true }).catch(() => {});
      }
    }

    const worktreeSkillsDir = path.join(worktreePath, '.agent', 'skills');
    const hasSkillsDir = await fs
      .stat(worktreeSkillsDir)
      .then((s) => s.isDirectory())
      .catch(() => false);

    const worktreeRulesDir = path.join(worktreePath, '.agent', 'rules');
    const hasRulesDir = await fs
      .stat(worktreeRulesDir)
      .then((s) => s.isDirectory())
      .catch(() => false);

    const candidate = await runOfflineEval({
      recordingPath,
      worktreePath,
      ...(hasSkillsDir ? { overlaySkillsDir: worktreeSkillsDir } : {}),
      ...(hasRulesDir ? { overlayRulesDir: worktreeRulesDir } : {}),
    });

    const baselineMap = new Map(baseline.scenarioResults.map((s) => [s.scenarioId, s.passed]));
    const regressions: string[] = [];
    const improvements: string[] = [];

    for (const c of candidate.scenarioResults) {
      const wasPassed = baselineMap.get(c.scenarioId);
      if (wasPassed === true && !c.passed) {
        regressions.push(c.scenarioId);
      } else if (wasPassed === false && c.passed) {
        improvements.push(c.scenarioId);
      }
    }

    const approved = regressions.length === 0 && candidate.passed > baseline.passed;
    const reason = approved
      ? `Approved: ${candidate.passed}/${candidate.total} passed (up from ${baseline.passed}/${baseline.total}) with 0 regressions.`
      : regressions.length > 0
        ? `Rejected: ${regressions.length} regression(s) detected (${regressions.join(', ')}).`
        : `Rejected: no improvement over baseline (${candidate.passed}/${candidate.total} vs ${baseline.passed}/${baseline.total}).`;

    return {
      approved,
      reason,
      baseline,
      candidate,
      regressions,
      improvements,
      validatedAt: new Date().toISOString(),
    };
  } finally {
    if (deps?.removeWorktree) {
      await deps.removeWorktree(repoRoot, worktreePath).catch(() => {});
    } else {
      await removeGitWorktree(repoRoot, worktreePath).catch(() => {});
    }
  }
}
