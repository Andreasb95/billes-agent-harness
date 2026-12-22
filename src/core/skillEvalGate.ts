import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { LlmProviderName } from '../config/schemas/qualityConfig';
import { EvalScenarioReport, EvalSuiteReport, RunEvalSuiteOptions, runEvalSuite } from '../evals/evalRunner';
import { EVAL_SCENARIOS } from '../evals/scenarios';
import type { ImprovementProposal } from './improvementStore';
import { applyImprovementProposal } from './skillApplier';

export const RECOMMENDED_SKILL_EVAL_TRIALS = 3;

export interface EvalGateMetricsSnapshot {
  passed: boolean;
  trials: number;
  passAtK: boolean;
  passHatK: boolean;
  passHatKRate: number;
  score: number;
  scoreStdDev: number;
  durationMs: number;
  llmCalls: number;
  toolCalls: number;
  totalTokens: number;
}

export interface SkillEvalGateDiff {
  proposalId: string;
  scenarioId: string;
  trials: number;
  testedAt: string;
  baseline: EvalGateMetricsSnapshot;
  candidate: EvalGateMetricsSnapshot;
  delta: {
    scoreDelta: number;
    passHatKRateDelta: number;
    durationMsDelta: number;
    llmCallsDelta: number;
    tokensDelta: number;
    improved: boolean;
  };
}

function toMetricsSnapshot(report: EvalSuiteReport): EvalGateMetricsSnapshot {
  const s: EvalScenarioReport | undefined = report.scenarios[0];
  const trials = s?.trials ?? report.trials ?? 1;
  return {
    passed: Boolean(s?.passed),
    trials,
    passAtK: Boolean(s?.passAtK ?? s?.passed),
    passHatK: Boolean(s?.passHatK ?? s?.passed),
    passHatKRate: s?.passHatKRate ?? (s?.passed ? 1 : 0),
    score: s?.score ?? 0,
    scoreStdDev: s?.scoreStdDev ?? 0,
    durationMs: s?.durationStatsMs?.mean ?? s?.durationMs ?? report.totalDurationMs,
    llmCalls: Math.round((s?.usage.totalCalls ?? 0) / trials),
    toolCalls: Math.round((s?.usage.totalToolCalls ?? 0) / trials),
    totalTokens:
      s?.tokenStats?.mean ??
      Math.round(
        ((s?.usage.totalInputTokens ?? report.totalInputTokens) +
          (s?.usage.totalOutputTokens ?? report.totalOutputTokens)) /
          trials
      ),
  };
}

export function inferEvalScenarioForProposal(proposal: ImprovementProposal): string {
  const text = `${proposal.targetName ?? ''} ${proposal.title} ${proposal.summary} ${proposal.source.featureTitle ?? ''}`.toLowerCase();
  for (const s of EVAL_SCENARIOS) {
    if (text.includes(s.id.toLowerCase())) {
      return s.id;
    }
    const words = s.id.split('-').filter((w) => w.length >= 4);
    if (words.some((w) => text.includes(w))) {
      return s.id;
    }
  }
  return EVAL_SCENARIOS[0].id;
}

/**
 * Runs a before/after benchmark comparison on a pending `ImprovementProposal`
 * by staging the proposed skill in a temporary directory and running `runEvalSuite`
 * across `k` trials (default 3 for `pass^k` statistical consistency) with and without the candidate overlay.
 */
export async function runSkillEvalGate(
  _workspaceRoot: string,
  proposal: ImprovementProposal,
  options?: {
    scenarioId?: string;
    trials?: number;
    provider?: LlmProviderName;
    modelOverride?: string;
    completionDriverFactory?: RunEvalSuiteOptions['completionDriverFactory'];
    onProgress?: (msg: string) => void;
  }
): Promise<SkillEvalGateDiff> {
  const scenarioId = options?.scenarioId ?? inferEvalScenarioForProposal(proposal);
  const trials = Math.max(1, Math.floor(options?.trials ?? RECOMMENDED_SKILL_EVAL_TRIALS));
  const tmpOverlayRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-skill-gate-'));

  try {
    await applyImprovementProposal(tmpOverlayRoot, proposal);
    const overlaySkillsDir =
      proposal.targetType === 'agent-prompt' ? undefined : path.join(tmpOverlayRoot, '.agent', 'skills');
    const overlayRolesDir =
      proposal.targetType === 'agent-prompt' ? path.join(tmpOverlayRoot, '.agent', 'roles') : undefined;

    options?.onProgress?.(
      `Running baseline eval [${scenarioId}] (${trials} trial(s)) before ${proposal.targetType} change...`
    );
    const baselineRes = await runEvalSuite({
      scenarioIds: [scenarioId],
      trials,
      provider: options?.provider,
      modelOverride: options?.modelOverride,
      completionDriverFactory: options?.completionDriverFactory,
      onProgress: options?.onProgress,
    });

    options?.onProgress?.(
      `Running candidate eval [${scenarioId}] (${trials} trial(s)) with proposed ${proposal.targetType}...`
    );
    const candidateRes = await runEvalSuite({
      scenarioIds: [scenarioId],
      trials,
      provider: options?.provider,
      modelOverride: options?.modelOverride,
      overlaySkillsDir,
      overlayRolesDir,
      completionDriverFactory: options?.completionDriverFactory,
      onProgress: options?.onProgress,
    });

    const baseline = toMetricsSnapshot(baselineRes.report);
    const candidate = toMetricsSnapshot(candidateRes.report);
    const scoreDelta = candidate.score - baseline.score;
    const passHatKRateDelta = Math.round((candidate.passHatKRate - baseline.passHatKRate) * 10_000) / 10_000;
    const durationMsDelta = candidate.durationMs - baseline.durationMs;
    const llmCallsDelta = candidate.llmCalls - baseline.llmCalls;
    const tokensDelta = candidate.totalTokens - baseline.totalTokens;

    return {
      proposalId: proposal.id,
      scenarioId,
      trials,
      testedAt: new Date().toISOString(),
      baseline,
      candidate,
      delta: {
        scoreDelta,
        passHatKRateDelta,
        durationMsDelta,
        llmCallsDelta,
        tokensDelta,
        improved:
          candidate.passHatK &&
          (passHatKRateDelta > 0 ||
            scoreDelta > 0 ||
            (scoreDelta === 0 && (!baseline.passHatK || tokensDelta <= 0))),
      },
    };
  } finally {
    await fs.rm(tmpOverlayRoot, { recursive: true, force: true }).catch(() => {});
  }
}
