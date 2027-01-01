import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { DEFAULT_SELF_HEALING_CONFIG, loadHarnessConfig } from '../config/schemas/qualityConfig';
import { getLegacyRepoHarnessDir, getProjectDataDir } from '../core/harnessPaths';
import { deliverHealingProposalPr } from './delivery';
import { detectRecurringFailures } from './detector';
import { generateProposal } from './proposer';
import type {
  SelfHealingPassOptions,
  SelfHealingPassResult,
  StagedProposalRecord,
} from './types';
import { assertDiffPathsAllowed, assertPathAllowed, validateProposalInWorktree } from './validator';

export * from './types';
export { deliverHealingProposalPr } from './delivery';
export { detectRecurringFailures, hashFailureSignature, normalizeSignatureKey } from './detector';
export { generateProposal } from './proposer';
export {
  assertDiffPathsAllowed,
  assertPathAllowed,
  extractDiffTouchedPaths,
  summarizeEvalReport,
  validateProposalInWorktree,
} from './validator';

/**
 * Orchestrates the Evidence-Gated Self-Healing pass:
 *   Detect -> Propose -> Validate -> Stage (to `.harness/proposals/<proposalId>.json`)
 */
export async function runSelfHealingPass(
  options: SelfHealingPassOptions
): Promise<SelfHealingPassResult> {
  const harnessCfg = await loadHarnessConfig(options.repoRoot).catch(() => undefined);
  const config = harnessCfg?.selfHealing ?? { ...DEFAULT_SELF_HEALING_CONFIG };
  const minOccurrences = options.minOccurrences ?? config.minOccurrences ?? 2;
  const userCheckpointsDir = getProjectDataDir(options.repoRoot, 'checkpoints');
  const legacyCheckpointsDir = getLegacyRepoHarnessDir(options.repoRoot, 'checkpoints');
  const proposalsDir = getProjectDataDir(options.repoRoot, 'proposals');

  options.onProgress?.(`Scanning checkpoints in ${userCheckpointsDir} (minOccurrences=${minOccurrences})...`);
  let signatures = await detectRecurringFailures(userCheckpointsDir, minOccurrences);
  if (signatures.length === 0) {
    signatures = await detectRecurringFailures(legacyCheckpointsDir, minOccurrences);
  }

  const results: SelfHealingPassResult['results'] = [];
  const stagedFiles: string[] = [];
  let proposalsGenerated = 0;
  let proposalsApproved = 0;

  for (const signature of signatures) {
    options.onProgress?.(
      `Proposing fix for ${signature.source}:${signature.code} (${signature.occurrences} occurrences)...`
    );
    const proposal = await generateProposal(signature, {
      repoRoot: options.repoRoot,
      config,
    });

    if (!proposal) {
      results.push({ signature, proposal: null });
      continue;
    }

    proposalsGenerated += 1;

    // Enforce allowlist before touching any worktree
    assertPathAllowed(proposal.targetFile, config);
    assertDiffPathsAllowed(proposal.unifiedDiff, config);

    options.onProgress?.(`Validating ${proposal.proposalId} (${proposal.targetFile}) in isolated worktree...`);
    const verdict = await validateProposalInWorktree(
      options.repoRoot,
      options.recordingPath,
      proposal,
      config
    );

    let stagedPath: string | undefined;
    let branchName: string | undefined;
    let prUrl: string | undefined;
    if (verdict.approved) {
      proposalsApproved += 1;
      if (!options.dryRun) {
        if (config.delivery === 'pull_request') {
          const baseBranch = harnessCfg?.autonomy?.defaultBaseBranch ?? 'main';
          options.onProgress?.(`Opening self-healing PR for ${proposal.proposalId} against "${baseBranch}"...`);
          const deliveryRes = await deliverHealingProposalPr({
            repoRoot: options.repoRoot,
            proposal,
            verdict,
            signature,
            baseBranch,
            config,
          }).catch((err: unknown) => {
            const msg = err instanceof Error ? err.message : String(err);
            options.onProgress?.(`Self-healing PR delivery skipped: ${msg}`);
            return undefined;
          });
          if (deliveryRes?.delivered) {
            branchName = deliveryRes.branchName;
            prUrl = deliveryRes.prUrl ?? deliveryRes.compareUrl;
          }
        }

        await fs.mkdir(proposalsDir, { recursive: true });
        stagedPath = path.join(proposalsDir, `${proposal.proposalId}.json`);
        const record: StagedProposalRecord = {
          proposal,
          verdict,
          status: 'pending_review',
          stagedAt: new Date().toISOString(),
          ...(branchName ? { branchName } : {}),
          ...(prUrl ? { prUrl } : {}),
        };
        await fs.writeFile(stagedPath, JSON.stringify(record, null, 2), 'utf-8');
        stagedFiles.push(stagedPath);
      }
    }

    results.push({
      signature,
      proposal,
      verdict,
      ...(stagedPath ? { stagedPath } : {}),
      ...(branchName ? { branchName } : {}),
      ...(prUrl ? { prUrl } : {}),
    });
  }

  return {
    signaturesDetected: signatures.length,
    proposalsGenerated,
    proposalsApproved,
    stagedFiles,
    results,
  };
}
