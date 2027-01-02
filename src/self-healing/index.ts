import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { DEFAULT_SELF_HEALING_CONFIG, loadHarnessConfig } from '../config/schemas/qualityConfig';
import { getLegacyRepoHarnessDir, getProjectDataDir } from '../core/harnessPaths';
import { deliverHealingProposalPr } from './delivery';
import { detectRecurringFailures } from './detector';
import { generateProposal } from './proposer';
import type {
  FailureSignature,
  SelfHealingPassOptions,
  SelfHealingPassResult,
  StagedProposalRecord,
} from './types';
import { assertDiffPathsAllowed, assertPathAllowed, validateProposalInWorktree } from './validator';

export * from './types';
export { deliverHealingProposalPr, normalizeUnifiedDiffTrailingNewline } from './delivery';
export { detectRecurringFailures, hashFailureSignature, normalizeSignatureKey } from './detector';
export { generateProposal } from './proposer';
export {
  assertDiffPathsAllowed,
  assertPathAllowed,
  extractDiffTouchedPaths,
  summarizeEvalReport,
  validateProposalInWorktree,
  type ValidateProposalOptions,
  type ValidateWorktreeDeps,
} from './validator';

/**
 * Merges failure signatures collected from both user and legacy checkpoint directories,
 * deduplicating overlapping spec IDs, sample messages, and affected files before enforcing `minOccurrences`.
 */
export function mergeFailureSignatures(
  primary: FailureSignature[],
  secondary: FailureSignature[],
  minOccurrences = 2
): FailureSignature[] {
  const threshold = Math.max(1, Math.floor(minOccurrences));
  const merged = new Map<
    string,
    {
      signatureHash: string;
      source: FailureSignature['source'];
      code: string;
      occurrences: number;
      specIds: Set<string>;
      sampleMessages: string[];
      seenMessages: Set<string>;
      affectedFiles: Set<string>;
      firstSeenAt?: string;
      lastSeenAt?: string;
    }
  >();

  const absorb = (sig: FailureSignature) => {
    const existing = merged.get(sig.signatureHash);
    if (!existing) {
      const seenMessages = new Set<string>();
      const sampleMessages: string[] = [];
      for (const msg of sig.sampleMessages) {
        if (!seenMessages.has(msg) && sampleMessages.length < 5) {
          seenMessages.add(msg);
          sampleMessages.push(msg);
        }
      }
      merged.set(sig.signatureHash, {
        signatureHash: sig.signatureHash,
        source: sig.source,
        code: sig.code,
        occurrences: sig.occurrences,
        specIds: new Set(sig.specIds),
        sampleMessages,
        seenMessages,
        affectedFiles: new Set(sig.affectedFiles),
        firstSeenAt: sig.firstSeenAt,
        lastSeenAt: sig.lastSeenAt,
      });
      return;
    }

    const newSpecIds = sig.specIds.filter((id) => !existing.specIds.has(id));
    if (sig.specIds.length === 0) {
      existing.occurrences += sig.occurrences;
    } else if (newSpecIds.length === sig.specIds.length) {
      existing.occurrences += sig.occurrences;
    } else if (newSpecIds.length > 0) {
      existing.occurrences += Math.max(
        1,
        Math.round((sig.occurrences * newSpecIds.length) / sig.specIds.length)
      );
    }

    for (const id of sig.specIds) {
      existing.specIds.add(id);
    }
    for (const msg of sig.sampleMessages) {
      if (!existing.seenMessages.has(msg) && existing.sampleMessages.length < 5) {
        existing.seenMessages.add(msg);
        existing.sampleMessages.push(msg);
      }
    }
    for (const f of sig.affectedFiles) {
      existing.affectedFiles.add(f);
    }
    if (sig.firstSeenAt && (!existing.firstSeenAt || sig.firstSeenAt < existing.firstSeenAt)) {
      existing.firstSeenAt = sig.firstSeenAt;
    }
    if (sig.lastSeenAt && (!existing.lastSeenAt || sig.lastSeenAt > existing.lastSeenAt)) {
      existing.lastSeenAt = sig.lastSeenAt;
    }
  };

  for (const sig of primary) absorb(sig);
  for (const sig of secondary) absorb(sig);

  return Array.from(merged.values())
    .filter((g) => g.occurrences >= threshold)
    .map((g) => ({
      signatureHash: g.signatureHash,
      source: g.source,
      code: g.code,
      occurrences: g.occurrences,
      specIds: Array.from(g.specIds).sort(),
      sampleMessages: g.sampleMessages,
      affectedFiles: Array.from(g.affectedFiles).sort(),
      ...(g.firstSeenAt ? { firstSeenAt: g.firstSeenAt } : {}),
      ...(g.lastSeenAt ? { lastSeenAt: g.lastSeenAt } : {}),
    }))
    .sort((a, b) => {
      if (b.occurrences !== a.occurrences) {
        return b.occurrences - a.occurrences;
      }
      return a.signatureHash.localeCompare(b.signatureHash);
    });
}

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

  options.onProgress?.(
    `Scanning checkpoints in ${userCheckpointsDir} and ${legacyCheckpointsDir} (minOccurrences=${minOccurrences})...`
  );
  const sameCheckpointDir = path.resolve(userCheckpointsDir) === path.resolve(legacyCheckpointsDir);
  const userSignatures = await detectRecurringFailures(userCheckpointsDir, 1);
  const legacySignatures = sameCheckpointDir
    ? []
    : await detectRecurringFailures(legacyCheckpointsDir, 1);
  const signatures = mergeFailureSignatures(userSignatures, legacySignatures, minOccurrences);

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
      config,
      {
        provider: harnessCfg?.provider,
        modelOverride: harnessCfg?.models?.standard,
      }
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
