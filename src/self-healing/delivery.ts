import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  commitAndPushBranch,
  createGitWorktree,
  createOrGetPullRequest,
  isGitRepo,
  removeGitWorktree,
} from '../tools/gitTools';
import { execGit } from '../utils/processRunner';
import type {
  FailureSignature,
  HealingProposal,
  SelfHealingConfig,
  ValidationVerdict,
} from './types';
import { assertDiffPathsAllowed, assertPathAllowed } from './validator';

export interface DeliverHealingProposalPrOptions {
  repoRoot: string;
  proposal: HealingProposal;
  verdict: ValidationVerdict;
  signature: FailureSignature;
  baseBranch: string;
  config: SelfHealingConfig;
}

export interface DeliverHealingProposalPrResult {
  delivered: boolean;
  branchName: string;
  prUrl?: string;
  compareUrl?: string;
  message: string;
}

export function normalizeUnifiedDiffTrailingNewline(unifiedDiff: string): string {
  return unifiedDiff.endsWith('\n') ? unifiedDiff : `${unifiedDiff}\n`;
}

/**
 * Delivers an approved self-healing proposal as a separate Pull Request
 * from an isolated temporary Git worktree, never touching the active workspace branch.
 */
export async function deliverHealingProposalPr(
  options: DeliverHealingProposalPrOptions
): Promise<DeliverHealingProposalPrResult> {
  const { repoRoot, proposal, verdict, signature, baseBranch, config } = options;
  const branchName = `self-heal/${proposal.proposalId}`;

  assertPathAllowed(proposal.targetFile, config);
  assertDiffPathsAllowed(proposal.unifiedDiff, config);

  if (!(await isGitRepo(repoRoot))) {
    return {
      delivered: false,
      branchName,
      message: 'Workspace is not a Git repository; skipped self-healing PR delivery.',
    };
  }

  const tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-heal-pr-'));
  const worktreeDir = path.join(tmpBase, 'wt');
  const patchFile = path.join(tmpBase, `${proposal.proposalId}.patch`);

  try {
    await createGitWorktree(repoRoot, {
      worktreePath: worktreeDir,
      baseBranch,
      featureBranch: branchName,
    });

    await fs.writeFile(patchFile, normalizeUnifiedDiffTrailingNewline(proposal.unifiedDiff), 'utf-8');
    const checkRes = await execGit(['apply', '--check', patchFile], worktreeDir);
    if (checkRes.exitCode !== 0) {
      return {
        delivered: false,
        branchName,
        message: `git apply --check failed for self-healing PR: ${checkRes.stderr || checkRes.stdout}`,
      };
    }

    const applyRes = await execGit(['apply', patchFile], worktreeDir);
    if (applyRes.exitCode !== 0) {
      return {
        delivered: false,
        branchName,
        message: `git apply failed for self-healing PR: ${applyRes.stderr || applyRes.stdout}`,
      };
    }

    const pushRes = await commitAndPushBranch(
      worktreeDir,
      branchName,
      `chore(self-heal): ${signature.source}:${signature.code} (${proposal.proposalId})`,
      [proposal.targetFile]
    );
    if (!pushRes.pushed) {
      return {
        delivered: false,
        branchName,
        message: pushRes.message,
      };
    }

    const body = [
      `## Automated Evidence-Gated Self-Healing Proposal`,
      ``,
      `- **Proposal ID:** \`${proposal.proposalId}\``,
      `- **Failure Signature:** \`${signature.source}:${signature.code}\` (${signature.occurrences} occurrence(s))`,
      `- **Target File:** \`${proposal.targetFile}\``,
      `- **Eval Replay:** baseline ${verdict.baseline.passed}/${verdict.baseline.total} -> candidate ${verdict.candidate.passed}/${verdict.candidate.total} (regressions: ${verdict.regressions.length})`,
      ``,
      `### Rationale`,
      proposal.rationale,
    ].join('\n');

    const prRes = await createOrGetPullRequest(worktreeDir, {
      headBranch: branchName,
      baseBranch,
      title: `chore(self-heal): fix ${signature.source}:${signature.code}`,
      body,
    });

    return {
      delivered: Boolean(prRes.url || prRes.compareUrl),
      branchName,
      prUrl: prRes.url,
      compareUrl: prRes.compareUrl,
      message: prRes.message,
    };
  } finally {
    await removeGitWorktree(repoRoot, worktreeDir).catch(() => {});
    await fs.rm(tmpBase, { recursive: true, force: true }).catch(() => {});
  }
}
