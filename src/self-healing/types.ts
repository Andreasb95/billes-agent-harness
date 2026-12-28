import type { SelfHealingConfig } from '../config/schemas/qualityConfig';

export type { SelfHealingConfig };

export type FailureSource = 'preflight' | 'test_gate' | 'review_gate';

export interface FailureSignature {
  signatureHash: string;
  source: FailureSource;
  code: string;
  occurrences: number;
  specIds: string[];
  sampleMessages: string[];
  affectedFiles: string[];
  firstSeenAt?: string;
  lastSeenAt?: string;
}

export interface HealingProposal {
  proposalId: string;
  signatureHash: string;
  targetFile: string;
  rationale: string;
  unifiedDiff: string;
  createdAt: string;
  expiresAt?: string;
}

export interface EvalScenarioOutcome {
  scenarioId: string;
  passed: boolean;
  score: number;
}

export interface EvalReplaySummary {
  passed: number;
  failed: number;
  total: number;
  averageScore: number;
  scenarioResults: EvalScenarioOutcome[];
}

export interface ValidationVerdict {
  approved: boolean;
  reason: string;
  baseline: EvalReplaySummary;
  candidate: EvalReplaySummary;
  regressions: string[];
  improvements: string[];
  validatedAt: string;
}

export interface StagedProposalRecord {
  proposal: HealingProposal;
  verdict: ValidationVerdict;
  status: 'pending_review';
  stagedAt: string;
  branchName?: string;
  prUrl?: string;
}

export interface SelfHealingPassOptions {
  repoRoot: string;
  recordingPath: string;
  minOccurrences?: number;
  dryRun?: boolean;
  onProgress?: (msg: string) => void;
}

export interface SelfHealingPassResult {
  signaturesDetected: number;
  proposalsGenerated: number;
  proposalsApproved: number;
  stagedFiles: string[];
  results: Array<{
    signature: FailureSignature;
    proposal: HealingProposal | null;
    verdict?: ValidationVerdict;
    stagedPath?: string;
    branchName?: string;
    prUrl?: string;
  }>;
}
