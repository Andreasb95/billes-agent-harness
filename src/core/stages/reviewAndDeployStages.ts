import { ArchitectBrief } from '../../config/schemas/architectBrief';
import { SwarmPlan } from '../../config/schemas/swarmPlan';
import { runSalesforceValidationGate } from '../gates/salesforceValidationGate';
import { isSpecToPrMode } from '../autonomy';
import { requiresUnitTests } from '../salesforceScope';
import { BranchAndSyncResult } from './branchAndSyncStage';
import { executeDeployManagerStage, pushAndOpenPullRequest, waitForDeployGateOrRevision } from './deployStage';
import { DevTestCycleState, collectWorkedOnFiles, runDevTestValidationCycle } from './devTestStage';
import { PipelineContext, persistSession } from './pipelineHelpers';
import { runReviewerRoundLoop } from './reviewStage';

export { findOwningPackages, type OwningPackagesResult } from './reviewStage';

/**
 * Stage 6 & 7: Runs the Critical Code Review loop, pushes the branch / PR, handles human PR revision
 * cycles, and executes the scoped Deploy Manager upon approval.
 */
export async function runReviewAndDeployStages(
  ctx: PipelineContext,
  brief: ArchitectBrief,
  plan: SwarmPlan,
  state: DevTestCycleState,
  branchInfo: BranchAndSyncResult
): Promise<void> {
  const { adapter, session, harnessConfig, emitText } = ctx;
  let allModifiedFiles = collectWorkedOnFiles(plan, state.createdFiles, state.developerWorkedFilesByPackage);
  const retryLimits = harnessConfig.retries;

  while (true) {
    if (session.currentStage === 'deploy' && session.reviewVerdict?.approved) {
      adapter.streamText('\nResuming at Human Review & Deployment stage (Code Review already approved).\n');
    } else {
      await runReviewerRoundLoop(ctx, brief, plan, state, branchInfo, allModifiedFiles);
      allModifiedFiles = collectWorkedOnFiles(plan, state.createdFiles, state.developerWorkedFilesByPackage);
      session.currentStage = 'deploy';
      await persistSession(adapter, session);
    }

    const hasHighRiskMetadata = allModifiedFiles.some((f) =>
      /\.(trigger|validationRule-meta\.xml|flow-meta\.xml)$/i.test(f)
    );
    const needsUnitTests = requiresUnitTests(allModifiedFiles);
    if (
      harnessConfig.validation.runLocalTestsOnMetadataChanges &&
      branchInfo.devOrg &&
      hasHighRiskMetadata &&
      needsUnitTests &&
      allModifiedFiles.length > 0 &&
      !(adapter.skipTests || session.skipTests)
    ) {
      adapter.reportProgress(`Running risk-based RunLocalTests regression check on "${branchInfo.devOrg}"...`);
      const localTestsRes = await runSalesforceValidationGate(adapter.workspaceRoot, branchInfo.devOrg, {
        sourceDirs: allModifiedFiles,
        testLevel: 'RunLocalTests',
      });
      if (!localTestsRes.success) {
        const failureSummary =
          localTestsRes.rawErrorSummary ?? `${localTestsRes.testFailures.length} test failure(s)`;
        emitText(
          `\n> [!WARNING]\n> **RunLocalTests regression check failed on \`${branchInfo.devOrg}\`:** ${failureSummary}\n`
        );
        const proceed = await adapter.requestApproval(
          `RunLocalTests Regression Check Failed on ${branchInfo.devOrg}`,
          `Risk-based RunLocalTests regression check detected failures:\n\n- ${failureSummary}\n\nApprove to override and continue to PR/Deploy, or Reject to abort.`,
          { requireHuman: true }
        );
        if (!proceed) {
          throw new Error(`Aborted due to RunLocalTests regression check failure: ${failureSummary}`);
        }
      } else {
        emitText(`\n- **RunLocalTests Regression Check (\`${branchInfo.devOrg}\`):** Passed\n`);
      }
    }

    const autonomousMode = isSpecToPrMode(harnessConfig);
    const shouldCreatePr = !autonomousMode || harnessConfig.autonomy.autoCreatePr;
    const { prUrl, prCompareUrl } = shouldCreatePr
      ? await pushAndOpenPullRequest(ctx, brief, branchInfo, allModifiedFiles)
      : {};

    if (autonomousMode && harnessConfig.autonomy.skipDeployGate) {
      session.status = 'completed';
      session.currentStage = 'completed';
      await persistSession(adapter, session);
      const prLink = prUrl ?? prCompareUrl ?? session.prUrl;
      emitText(
        `\n> **Autonomous \`spec-to-pr\` Run Complete:** ${prLink ? `Pull Request ready for human review: ${prLink}` : 'Branch pushed (deploy gate skipped).'}\n`
      );
      return;
    }

    const gateOutcome = await waitForDeployGateOrRevision(ctx, plan, state, branchInfo, prUrl, prCompareUrl);

    if (gateOutcome === 'approve') {
      break;
    }
    if (gateOutcome === 'cancel') {
      session.status = 'completed';
      session.currentStage = 'completed';
      await persistSession(adapter, session);
      emitText('\nHandover complete. Deployment was skipped by human reviewer.\n');
      return;
    }

    await runDevTestValidationCycle(ctx, brief, plan, state, retryLimits.reviewRepairCycles);
    allModifiedFiles = collectWorkedOnFiles(plan, state.createdFiles, state.developerWorkedFilesByPackage);
  }

  if (ctx.harnessConfig.features?.salesforce === false) {
    session.status = 'completed';
    session.currentStage = 'completed';
    await persistSession(adapter, session);
    emitText('\nSalesforce features are disabled in settings — skipping Salesforce Deploy Manager stage.\n');
    return;
  }

  await executeDeployManagerStage(ctx, brief, plan, branchInfo.devOrg, allModifiedFiles);
}
