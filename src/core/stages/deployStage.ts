import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { ROLE_POLICIES, isToolAllowed } from '../../config/agentPolicies';
import { ArchitectBrief } from '../../config/schemas/architectBrief';
import { SwarmPlan } from '../../config/schemas/swarmPlan';
import {
  commitAndPushBranch,
  createOrGetPullRequest,
  fetchPullRequestFeedback,
  getChangedFilesBetweenBranches,
  getDeletedFilesBetweenBranches,
} from '../../tools/gitTools';
import { createScopedTools } from '../../tools/scopedFileTools';
import { createSfDeployTool, isProductionOrg, listAuthenticatedOrgs } from '../../tools/sfCliTool';
import { wrapToolsWithTelemetry } from '../telemetry';
import { BranchAndSyncResult } from './branchAndSyncStage';
import { DevTestCycleState, computeFilesContentHash, resolveExistingApexTestClasses } from './devTestStage';
import { resolveTargetedTestClasses } from '../dependencyGraph';
import {
  buildPrHandoffPack,
  formatPrBodyWithinLimit,
  getHandoffManifestDir,
  savePrHandoffPack,
  writeHandoffManifestArtifacts,
  type HandoffManifestArtifacts,
} from '../prHandoffPack';
import { checkSharedSandboxConflicts, createRollbackSnapshot } from '../rollbackSnapshot';
import { resolveEffectiveDeployTestPlan } from '../salesforceScope';
import { PipelineContext, askReviewGate, persistSession } from './pipelineHelpers';

export async function pushAndOpenPullRequest(
  ctx: PipelineContext,
  brief: ArchitectBrief,
  branchInfo: BranchAndSyncResult,
  allModifiedFiles: string[]
): Promise<{ prUrl?: string; prCompareUrl?: string }> {
  const { adapter, emitText } = ctx;
  if (!branchInfo.inGitRepo || !branchInfo.featureBranch) {
    return {};
  }

  adapter.reportProgress(`Committing and pushing approved changes to branch "${branchInfo.featureBranch}"...`);
  const pushRes = await commitAndPushBranch(
    adapter.workspaceRoot,
    branchInfo.featureBranch,
    `feat: ${brief.featureTitle}`,
    allModifiedFiles,
    {
      baseBranch: branchInfo.baseBranch,
      syncBaseBranch: ctx.harnessConfig.git?.syncBaseBranch ?? 'merge',
    }
  );
  emitText(`\n### 6. Git Branch Push & Pull Request\n${pushRes.message}\n`);
  if (pushRes.baseSync?.conflict) {
    emitText(`\n> [!WARNING]\n> **Base Branch Sync Conflict:** ${pushRes.baseSync.message}\n`);
  }

  if (!pushRes.pushed) {
    return {};
  }

  adapter.reportProgress(`Creating Pull Request for branch "${branchInfo.featureBranch}"...`);
  const [gitChangedFiles, gitDeletedFiles] = await Promise.all([
    getChangedFilesBetweenBranches(adapter.workspaceRoot, branchInfo.baseBranch, { diffFilter: 'ACMRT' }),
    getDeletedFilesBetweenBranches(adapter.workspaceRoot, branchInfo.baseBranch),
  ]);
  const prFiles = gitChangedFiles.length > 0 ? gitChangedFiles : allModifiedFiles;
  const manifestArtifacts = await writeHandoffManifestArtifacts(adapter.workspaceRoot, ctx.session.id, {
    changedFiles: prFiles,
    deletedFiles: gitDeletedFiles,
  }).catch((): HandoffManifestArtifacts => ({ deletedComponentCount: 0 }));
  const handoffPack = buildPrHandoffPack(ctx.session, brief, prFiles, gitDeletedFiles, manifestArtifacts);
  const handoffPath = await savePrHandoffPack(adapter.workspaceRoot, ctx.session.id, handoffPack).catch(() => undefined);
  if (handoffPath) {
    emitText(`- **PR / Copado Handoff Pack:** Saved to \`${handoffPath}\`\n`);
  }
  if (manifestArtifacts.packageXmlPath) {
    emitText(`- **Deployment Manifest (\`package.xml\`):** Saved to \`${manifestArtifacts.packageXmlPath}\`\n`);
  }
  if (manifestArtifacts.destructiveChangesPostPath) {
    emitText(
      `- **Destructive Manifest (\`destructiveChangesPost.xml\`):** Saved to \`${manifestArtifacts.destructiveChangesPostPath}\` (${manifestArtifacts.deletedComponentCount} component(s))\n`
    );
  }
  if (handoffPack.postDeployFlags.length > 0) {
    emitText(
      `- **Post-Deploy / Destructive Flags (${handoffPack.postDeployFlags.length}):**\n${handoffPack.postDeployFlags.slice(0, 30).map((fl) => `  - [${fl.category}] \`${fl.filePath}\` — ${fl.actionRequired}`).join('\n')}${handoffPack.postDeployFlags.length > 30 ? `\n  - ... (+${handoffPack.postDeployFlags.length - 30} more in handoff pack)` : ''}\n`
    );
  }
  const prBody = formatPrBodyWithinLimit(
    pushRes.baseSync?.conflict
      ? `> [!WARNING]\n> **Base Branch Sync Conflict:** ${pushRes.baseSync.message}\n\n${handoffPack.markdown}`
      : handoffPack.markdown,
    handoffPath
  );

  const prRes = await createOrGetPullRequest(adapter.workspaceRoot, {
    headBranch: branchInfo.featureBranch,
    baseBranch: branchInfo.baseBranch,
    title: `feat: ${brief.featureTitle}`,
    body: prBody,
  });

  if (prRes.url) {
    ctx.session.prUrl = prRes.url;
    await persistSession(adapter, ctx.session);
    emitText(`**Pull Request:** [${prRes.url}](${prRes.url})\n`);
  } else if (prRes.compareUrl) {
    ctx.session.prUrl = prRes.compareUrl;
    await persistSession(adapter, ctx.session);
    emitText(`${prRes.message}\n**Open PR:** [${prRes.compareUrl}](${prRes.compareUrl})\n`);
  } else {
    emitText(`${prRes.message}\n`);
  }

  return { prUrl: prRes.url, prCompareUrl: prRes.compareUrl };
}

function isActualPullRequestUrl(url?: string): url is string {
  return Boolean(url && /\/pull\/\d+(?:[/?#]|$)/i.test(url));
}

async function collectPrFeedback(
  ctx: PipelineContext,
  plan: SwarmPlan,
  branchInfo: BranchAndSyncResult,
  modalFeedback?: string,
  resolvedPrUrl?: string
): Promise<{
  items: string[];
  byPackage: Map<string, string[]>;
  error?: string;
  skippedOldCount: number;
}> {
  const { adapter, session, emitText } = ctx;
  const items: string[] = [];
  const byPackage = new Map<string, string[]>();
  let error: string | undefined;
  let skippedOldCount = 0;

  const prTarget = isActualPullRequestUrl(resolvedPrUrl)
    ? resolvedPrUrl
    : branchInfo.inGitRepo && branchInfo.featureBranch
      ? branchInfo.featureBranch
      : undefined;

  if (prTarget) {
    adapter.reportProgress(`Fetching Pull Request comments for "${prTarget}"...`);
    const prCommentsRes = await fetchPullRequestFeedback(adapter.workspaceRoot, prTarget);
    if (prCommentsRes.error) {
      error = prCommentsRes.error;
      emitText(`\nWarning fetching PR comments: ${prCommentsRes.error}\n`);
    }

    for (const comment of prCommentsRes.comments) {
      if (comment.createdAt && session.lastPrFeedbackAt && comment.createdAt <= session.lastPrFeedbackAt) {
        skippedOldCount++;
        continue;
      }
      const loc = comment.path ? `${comment.path}${comment.line ? `:${comment.line}` : ''}` : 'PR';
      const formatted = `[PR comment by @${comment.author} on ${loc}]: ${comment.body}`;
      items.push(formatted);

      if (comment.path) {
        const matchedPkg = plan.developerPackages.find((p) =>
          p.allowedFiles.some((f) => f === comment.path || f.endsWith(comment.path!) || comment.path!.endsWith(f))
        );
        if (matchedPkg) {
          byPackage.set(matchedPkg.id, [...(byPackage.get(matchedPkg.id) ?? []), formatted]);
        }
      }
    }
  }

  if (modalFeedback?.trim()) {
    items.push(`[Human Reviewer Feedback]: ${modalFeedback.trim()}`);
  }

  const mappedItems = new Set(Array.from(byPackage.values()).flat());
  const generalFeedback = items.filter((item) => !mappedItems.has(item));
  if (generalFeedback.length > 0) {
    for (const pkg of plan.developerPackages) {
      byPackage.set(pkg.id, [...(byPackage.get(pkg.id) ?? []), ...generalFeedback]);
    }
  }

  return { items, byPackage, error, skippedOldCount };
}

export async function waitForDeployGateOrRevision(
  ctx: PipelineContext,
  plan: SwarmPlan,
  state: DevTestCycleState,
  branchInfo: BranchAndSyncResult,
  prUrl?: string,
  prCompareUrl?: string
): Promise<'approve' | 'cancel' | 'revise'> {
  const { adapter, session, emitText } = ctx;
  const prSummary = prUrl ? `\n\nPull Request: ${prUrl}` : prCompareUrl ? `\n\nCreate PR: ${prCompareUrl}` : '';
  let retryNotice: string | undefined;

  while (true) {
    const resolvedPrUrl = prUrl ?? prCompareUrl ?? session.prUrl;
    const baseDescription = `Reviewer approved the implementation${branchInfo.featureBranch ? ` on branch "${branchInfo.featureBranch}"` : ''}.${prSummary}\n\nReview the PR on GitHub, then **Approve** to deploy or **Request Changes** to pull your PR comments and revise the code.`;
    const description = retryNotice ? `${retryNotice}\n\n${baseDescription}` : baseDescription;

    const decision = await askReviewGate(
      adapter,
      'Human Review & Deployment Authorization',
      description,
      { isDeployGate: true, prUrl: resolvedPrUrl }
    );

    if (decision.action === 'approve' || decision.action === 'cancel') {
      return decision.action;
    }

    const feedback = await collectPrFeedback(ctx, plan, branchInfo, decision.feedback, resolvedPrUrl);
    if (feedback.items.length === 0) {
      if (feedback.error) {
        retryNotice = `> **Warning:** Could not read PR comments (${feedback.error}). Type your feedback in the box below or resolve the GitHub CLI/PR issue and try again.`;
        emitText(`\nCould not read PR comments (${feedback.error}).\n`);
      } else if (feedback.skippedOldCount > 0) {
        retryNotice = `> **Note:** No new PR comments found (${feedback.skippedOldCount} earlier comment(s) were already processed). Add a new comment on the GitHub PR or type feedback in the box below.`;
        emitText(`\nNo new PR comments found (${feedback.skippedOldCount} earlier comment(s) already processed). Add a new comment on the GitHub PR or type feedback in the modal.\n`);
      } else if (!branchInfo.inGitRepo && !isActualPullRequestUrl(resolvedPrUrl)) {
        retryNotice = `> **Note:** No Git Pull Request is linked to this session. Type your requested changes in the box below.`;
        emitText('\nNo Git Pull Request linked. Type feedback in the modal.\n');
      } else {
        retryNotice = `> **Note:** No PR comments or feedback found yet. Add comments on the GitHub PR or type feedback in the box below.`;
        emitText('\nNo PR comments or feedback found. Add comments on the GitHub PR or type feedback in the modal.\n');
      }
      continue;
    }

    emitText(
      `\n### Human PR Feedback Received (${feedback.items.length} item(s))\n${feedback.items.map((f) => `- ${f}`).join('\n')}\n`
    );

    state.activeDevPackages = plan.developerPackages.filter((p) => feedback.byPackage.has(p.id));
    if (state.activeDevPackages.length === 0) {
      state.activeDevPackages = plan.developerPackages;
    }
    state.activeTestPackages = plan.testPackages;
    state.devFeedbackByPackage = feedback.byPackage;
    state.testFeedbackByPackage = new Map();

    session.lastPrFeedbackAt = new Date().toISOString();
    session.currentStage = 'review';
    await persistSession(adapter, session);
    return 'revise';
  }
}

export async function executeDeployManagerStage(
  ctx: PipelineContext,
  brief: ArchitectBrief,
  plan: SwarmPlan,
  devOrg: string | undefined,
  allModifiedFiles: string[]
): Promise<void> {
  const { adapter, session, rolePrompts, emitText } = ctx;
  const orgs = await listAuthenticatedOrgs(adapter.workspaceRoot);
  const nonProdOrgs = orgs.filter((o) => !isProductionOrg(o));
  const orgChoices = nonProdOrgs.map((o) => (o.alias ? `${o.alias} (${o.type}: ${o.username})` : o.username));

  const orgSelection = await adapter.promptInput(
    'Select Target Deployment Org (Production Blocked)',
    'Which non-production Salesforce org should the Deploy Manager deploy to?',
    {
      choices: orgChoices.length > 0 ? orgChoices : devOrg ? [devOrg] : undefined,
      defaultValue: devOrg,
      allowCustom: true,
      requireHuman: true,
      gateMeta: { isOrgSelectionGate: true },
    }
  );

  const matchedDeployOrg = orgs.find(
    (o) => orgSelection === o.alias || orgSelection === o.username || orgSelection.startsWith(`${o.alias} (`)
  );
  const targetDeployOrg = matchedDeployOrg?.alias ?? matchedDeployOrg?.username ?? orgSelection.trim().split(' ')[0];

  if (!targetDeployOrg) {
    throw new Error('No target org provided for deployment.');
  }
  if (isProductionOrg(matchedDeployOrg, targetDeployOrg)) {
    throw new Error(
      `PRODUCTION DEPLOYMENT BLOCKED: "${targetDeployOrg}" is a Production/Dev Hub org. Deploying to production is disabled in this harness.`
    );
  }

  const plannedSpecTests = plan.testPackages.flatMap((tp) => tp.testClassNames);
  const { testClasses: resolvedSpecTests } = await resolveExistingApexTestClasses(
    adapter.workspaceRoot,
    plannedSpecTests,
    allModifiedFiles
  );
  const graphTestClasses =
    resolvedSpecTests.length === 0
      ? await resolveTargetedTestClasses(adapter.workspaceRoot, allModifiedFiles).catch(() => [])
      : [];
  const additionalTestClasses = Array.from(new Set([...resolvedSpecTests, ...graphTestClasses]));
  const deployTestPlan = resolveEffectiveDeployTestPlan({
    changedFiles: allModifiedFiles,
    additionalTestClasses,
  });
  const allTestClasses = deployTestPlan.testClasses;

  const orgTestLevelMap = ctx.harnessConfig.validation.defaultTestLevelByOrg ?? {};
  const matchedOrgDefault =
    orgTestLevelMap[targetDeployOrg] ??
    Object.entries(orgTestLevelMap).find(([k]) => k.toLowerCase() === targetDeployOrg.toLowerCase())?.[1];

  let testLevelChoice: 'NoTestRun' | 'RunSpecifiedTests' | 'RunLocalTests';
  if (!deployTestPlan.requiresTests) {
    testLevelChoice = 'NoTestRun';
    emitText('\n- **Deploy Test Level:** `NoTestRun` (rent deklarativ ændring — `requiresUnitTests = false`)\n');
  } else {
    const defaultLevel =
      deployTestPlan.testLevel === 'RunLocalTests'
        ? 'RunLocalTests'
        : matchedOrgDefault ?? deployTestPlan.testLevel;
    const prompted = await adapter.promptInput(
      'Select Deployment Test Level',
      'Choose the Apex test level for deployment:',
      {
        choices: ['RunSpecifiedTests', 'RunLocalTests', 'NoTestRun'],
        defaultValue: defaultLevel,
        requireHuman: true,
      }
    );
    testLevelChoice =
      prompted === 'RunLocalTests' || prompted === 'NoTestRun' ? prompted : 'RunSpecifiedTests';
    if (testLevelChoice === 'RunSpecifiedTests' && allTestClasses.length === 0) {
      testLevelChoice = 'RunLocalTests';
    }
  }

  let destructiveManifestPath: string | undefined;
  const candidateDestructivePath = path.join(
    getHandoffManifestDir(adapter.workspaceRoot, session.id),
    'destructiveChangesPost.xml'
  );
  const hasExistingDestructiveManifest = await fs
    .access(candidateDestructivePath)
    .then(() => true)
    .catch(() => false);
  if (hasExistingDestructiveManifest) {
    destructiveManifestPath = candidateDestructivePath;
  } else if (session.baseBranch) {
    const deletedFiles = await getDeletedFilesBetweenBranches(adapter.workspaceRoot, session.baseBranch).catch(() => []);
    if (deletedFiles.length > 0) {
      const generated = await writeHandoffManifestArtifacts(adapter.workspaceRoot, session.id, {
        changedFiles: allModifiedFiles,
        deletedFiles,
      }).catch((): HandoffManifestArtifacts => ({ deletedComponentCount: 0 }));
      destructiveManifestPath = generated.destructiveChangesPostPath;
    }
  }

  let allowDestructiveChanges = false;
  let approvedDestructiveManifestPath: string | undefined;
  if (destructiveManifestPath) {
    allowDestructiveChanges = await adapter.requestApproval(
      'Confirm Destructive Metadata Changes',
      `Deleted Salesforce metadata components were detected and written to:\n\n\`${destructiveManifestPath}\`\n\nDo you explicitly authorize applying \`--post-destructive-changes\` during deployment to "${targetDeployOrg}"? (Declining proceeds safely without destructive deletions.)`
    );
    if (allowDestructiveChanges) {
      approvedDestructiveManifestPath = destructiveManifestPath;
      emitText(
        `\n- **Destructive Changes Authorized:** Applying \`${destructiveManifestPath}\` via \`--post-destructive-changes\`.\n`
      );
    } else {
      emitText(
        `\n- **Destructive Changes Declined:** Proceeding with non-destructive deployment (\`${destructiveManifestPath}\` will NOT be applied).\n`
      );
    }
  }

  const deployPolicy = ROLE_POLICIES['deploy-manager'];
  const sfDeployTool = createSfDeployTool(adapter.workspaceRoot, targetDeployOrg, {
    allowedDeployFiles: allModifiedFiles,
    allowDestructiveChanges,
  });

  // Feature #4: Pre-deploy rollback snapshot & Shared Sandbox SHA-256 conflict re-check
  await createRollbackSnapshot(adapter.workspaceRoot, session.id, targetDeployOrg, allModifiedFiles).catch(() => {});
  if (session.baselineFileHashes && Object.keys(session.baselineFileHashes).length > 0) {
    const conflictCheck = await checkSharedSandboxConflicts(
      adapter.workspaceRoot,
      targetDeployOrg,
      allModifiedFiles,
      session.baselineFileHashes
    ).catch(() => ({ hasConflicts: false, conflictedFiles: [], checkedFiles: [], warnings: [] }));
    if (conflictCheck.hasConflicts) {
      const proceed = await adapter.requestApproval(
        'Shared Sandbox Conflict Warning',
        `Another developer modified the following file(s) in "${targetDeployOrg}" since your initial retrieve:\n\n${conflictCheck.conflictedFiles.map((f) => `- ${f}`).join('\n')}\n\nProceed with deployment anyway?`
      );
      if (!proceed) {
        throw new Error(
          `Deployment aborted by user due to shared sandbox conflict on: ${conflictCheck.conflictedFiles.join(', ')}`
        );
      }
    }
  }

  adapter.reportProgress(`Deploy Manager deploying to "${targetDeployOrg}"...`);
  let deployReport: string;
  try {
    type RawDeployPayload = {
      status?: number;
      result?: {
        id?: string;
        status?: string;
        success?: boolean;
        numberComponentsDeployed?: number;
        numberComponentsTotal?: number;
        numberTestsCompleted?: number;
        numberTestsTotal?: number;
      };
    };

    let rawDeployRes: RawDeployPayload | undefined;
    let usedQuickDeploy = false;

    if (
      !approvedDestructiveManifestPath &&
      session.validatedDeployJob &&
      session.validatedDeployJob.targetOrg === targetDeployOrg &&
      testLevelChoice === 'RunSpecifiedTests'
    ) {
      const currentHash = await computeFilesContentHash(adapter.workspaceRoot, allModifiedFiles);
      if (currentHash === session.validatedDeployJob.filesHash) {
        adapter.reportProgress(
          `Attempting Salesforce Quick-Deploy (validated job ${session.validatedDeployJob.jobId}) on "${targetDeployOrg}"...`
        );
        try {
          const quickRes = (await sfDeployTool.execute({
            targetOrg: targetDeployOrg,
            quickDeployJobId: session.validatedDeployJob.jobId,
          })) as RawDeployPayload;
          if (quickRes?.result?.success || quickRes?.status === 0) {
            rawDeployRes = quickRes;
            usedQuickDeploy = true;
          } else {
            adapter.reportProgress('Quick-Deploy did not succeed — falling back to full deployment...');
          }
        } catch {
          adapter.reportProgress('Quick-Deploy failed or expired — falling back to full deployment...');
        }
      }
    }

    if (!rawDeployRes) {
      rawDeployRes = (await sfDeployTool.execute({
        targetOrg: targetDeployOrg,
        sourceDirs: allModifiedFiles,
        testLevel: testLevelChoice,
        ...(testLevelChoice === 'RunSpecifiedTests' ? { testClasses: allTestClasses } : {}),
        ...(approvedDestructiveManifestPath ? { destructiveManifestPath: approvedDestructiveManifestPath } : {}),
      })) as RawDeployPayload;
    }

    const r = rawDeployRes?.result;
    if (r?.success || rawDeployRes?.status === 0) {
      deployReport = [
        `- **Status:** ${r?.status ?? 'Succeeded'}${usedQuickDeploy ? ' (Quick-Deploy)' : ''}`,
        r?.id ? `- **Deploy ID:** \`${r.id}\`` : '',
        r?.numberComponentsDeployed !== undefined
          ? `- **Components:** ${r.numberComponentsDeployed}/${r.numberComponentsTotal ?? r.numberComponentsDeployed}`
          : '',
        r?.numberTestsTotal !== undefined
          ? `- **Tests:** ${r.numberTestsCompleted ?? 0}/${r.numberTestsTotal}`
          : '',
      ]
        .filter(Boolean)
        .join('\n');
    } else {
      throw new Error(`Deployment did not succeed: ${JSON.stringify(rawDeployRes).slice(0, 2000)}`);
    }
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : String(err);
    const deployTools = wrapToolsWithTelemetry(
      adapter,
      'deploy-manager',
      [...createScopedTools(adapter.workspaceRoot, []), sfDeployTool].filter((t) =>
        isToolAllowed(t.name, deployPolicy.allowedTools)
      )
    );
    deployReport = await adapter.generateCompletion(
      [
        {
          role: 'system',
          content: `${rolePrompts['deploy-manager']}\n\nLoad skill via load_skill if needed: ${deployPolicy.requiredSkills.join(', ')}`,
        },
        {
          role: 'user',
          content: [
            `Human reviewer has approved deployment of "${brief.featureTitle}" to targetOrg="${targetDeployOrg}".`,
            `Test level: ${testLevelChoice}`,
            testLevelChoice === 'RunSpecifiedTests' ? `Test classes: ${allTestClasses.join(', ')}` : '',
            `Source paths to deploy: ${allModifiedFiles.join(', ')}.`,
            approvedDestructiveManifestPath
              ? `Approved post-destructive manifest: ${approvedDestructiveManifestPath}`
              : '',
            `Direct deterministic sf_deploy failed with:\n${errMsg}`,
            'Diagnose the failure, retry sf_deploy if appropriate, or report the Deploy ID, status, and errors.',
          ]
            .filter(Boolean)
            .join('\n\n'),
        },
      ],
      deployTools,
      deployPolicy.tier,
      { role: 'deploy-manager' }
    );
  }

  emitText(`\n### 7. Deployment Report (${targetDeployOrg})\n${deployReport}\n`);
  session.status = 'completed';
  session.currentStage = 'completed';
  await persistSession(adapter, session);
}
