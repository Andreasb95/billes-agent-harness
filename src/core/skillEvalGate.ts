import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { LlmProviderName } from '../config/schemas/qualityConfig';
import { EvalScenarioReport, EvalSuiteReport, RunEvalSuiteOptions, runEvalSuite } from '../evals/evalRunner';
import { EVAL_SCENARIOS } from '../evals/scenarios';
import type { ImprovementProposal } from './improvementStore';
import { applyImprovementProposal } from './skillApplier';

export interface EvalGateMetricsSnapshot {
  passed: boolean;
  score: number;
  durationMs: number;
  llmCalls: number;
  toolCalls: number;
  totalTokens: number;
}

export interface SkillEvalGateDiff {
  proposalId: string;
  scenarioId: string;
  testedAt: string;
  baseline: EvalGateMetricsSnapshot;
  candidate: EvalGateMetricsSnapshot;
  delta: {
    scoreDelta: number;
    durationMsDelta: number;
    llmCallsDelta: number;
    tokensDelta: number;
    improved: boolean;
  };
}

function toMetricsSnapshot(report: EvalSuiteReport): EvalGateMetricsSnapshot {
  const s: EvalScenarioReport | undefined = report.scenarios[0];
  return {
    passed: Boolean(s?.passed),
    score: s?.score ?? 0,
    durationMs: s?.durationMs ?? report.totalDurationMs,
    llmCalls: s?.usage.totalCalls ?? 0,
    toolCalls: s?.usage.totalToolCalls ?? 0,
    totalTokens:
      (s?.usage.totalInputTokens ?? report.totalInputTokens) +
      (s?.usage.totalOutputTokens ?? report.totalOutputTokens),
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
 * with and without the candidate skill overlay.
 */
export async function runSkillEvalGate(
  workspaceRoot: string,
  proposal: ImprovementProposal,
  options?: {
    scenarioId?: string;
    provider?: LlmProviderName;
    modelOverride?: string;
    completionDriverFactory?: RunEvalSuiteOptions['completionDriverFactory'];
    onProgress?: (msg: string) => void;
  }
): Promise<SkillEvalGateDiff> {
  const scenarioId = options?.scenarioId ?? inferEvalScenarioForProposal(proposal);
  const tmpOverlayRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-skill-gate-'));

  try {
    await applyImprovementProposal(tmpOverlayRoot, proposal);
    const overlaySkillsDir =
      proposal.targetType === 'agent-prompt' ? undefined : path.join(tmpOverlayRoot, '.agent', 'skills');
    const overlayRolesDir =
      proposal.targetType === 'agent-prompt' ? path.join(tmpOverlayRoot, '.agent', 'roles') : undefined;

    options?.onProgress?.(`Running baseline eval [${scenarioId}] before ${proposal.targetType} change...`);
    const baselineRes = await runEvalSuite({
      scenarioIds: [scenarioId],
      provider: options?.provider,
      modelOverride: options?.modelOverride,
      completionDriverFactory: options?.completionDriverFactory,
      onProgress: options?.onProgress,
    });

    options?.onProgress?.(`Running candidate eval [${scenarioId}] with proposed ${proposal.targetType}...`);
    const candidateRes = await runEvalSuite({
      scenarioIds: [scenarioId],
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
    const durationMsDelta = candidate.durationMs - baseline.durationMs;
    const llmCallsDelta = candidate.llmCalls - baseline.llmCalls;
    const tokensDelta = candidate.totalTokens - baseline.totalTokens;

    return {
      proposalId: proposal.id,
      scenarioId,
      testedAt: new Date().toISOString(),
      baseline,
      candidate,
      delta: {
        scoreDelta,
        durationMsDelta,
        llmCallsDelta,
        tokensDelta,
        improved:
          candidate.passed &&
          (scoreDelta > 0 || (scoreDelta === 0 && (!baseline.passed || tokensDelta <= 0))),
      },
    };
  } finally {
    await fs.rm(tmpOverlayRoot, { recursive: true, force: true }).catch(() => {});
  }
}
