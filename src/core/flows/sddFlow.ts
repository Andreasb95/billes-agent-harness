import * as fs from 'node:fs/promises';
import { HarnessConfig, loadHarnessConfig } from '../../config/schemas/qualityConfig';
import { removeGitWorktree } from '../../tools/gitTools';
import { deleteEphemeralScratchOrg } from '../../tools/sfCliTool';
import { assertRunCostWithinBudget, isSpecToPrMode, openDraftPrOnFailure } from '../autonomy';
import { saveStepCheckpoint } from '../checkpointStore';
import { IdeHostAdapter } from '../hostAdapter';
import { SpecSession } from '../specStore';
import { runBranchAndSandboxSyncStage } from '../stages/branchAndSyncStage';
import { createDevTestCycleState, runDevTestValidationCycle } from '../stages/devTestStage';
import { STAGE_ORDER, initPipelineContext, persistSession } from '../stages/pipelineHelpers';
import { runReviewAndDeployStages } from '../stages/reviewAndDeployStages';
import { runArchitectStage, runBusinessDeveloperStage } from '../stages/specAndPlanStages';
import { PipelineAbortedError } from '../telemetry';
import { runCompletedSpecContinuationChat } from './buildOnTheGoFlow';
import { FlowDefinition, FlowRunOptions } from './flowRegistry';

export interface SddPipelineHooks {
  resolveConfig?: (baseConfig: HarnessConfig) => HarnessConfig;
  shouldSkipFingerprintOnResume?: (session: SpecSession) => boolean;
}

/**
 * Executes the 6-agent Salesforce Spec-Driven Development (SDD) pipeline.
 * Accepts optional hooks so specialized variants (such as autonomous Factory runs)
 * can customize configuration without embedding exceptions inside SDD.
 */
export async function runSddPipeline(
  userFeatureRequest: string,
  adapter: IdeHostAdapter,
  options?: FlowRunOptions,
  hooks?: SddPipelineHooks
): Promise<void> {
  const primaryWorkspaceRoot = adapter.workspaceRoot;
  if (options?.useWorktrees) {
    adapter.useWorktrees = true;
  }
  const { ctx, effectiveRequest, resumePackageId } = await initPipelineContext(userFeatureRequest, adapter, {
    flowMode: 'sdd',
    initialStage: 'business-developer',
    agentRole: options?.agentRole,
    attachedFiles: options?.attachedFiles,
    resumeSpecId: options?.resumeSpecId,
    resumeFrom: options?.resumeFrom,
    modelRouter: options?.modelRouter,
    routingProfile: options?.routingProfile,
    resolveConfig: hooks?.resolveConfig,
    shouldSkipFingerprintOnResume:
      hooks?.shouldSkipFingerprintOnResume ??
      ((session) => STAGE_ORDER[session.currentStage] >= STAGE_ORDER['deploy']),
  });

  const { session, harnessConfig } = ctx;
  const autonomousMode = isSpecToPrMode(harnessConfig);
  const maxRunCostUsd = harnessConfig.autonomy?.maxRunCostUsd ?? 0;
  let latestUsage = undefined as Parameters<typeof assertRunCostWithinBudget>[0];
  const origOnUsageUpdated = adapter.onUsageUpdated?.bind(adapter);
  if (autonomousMode && maxRunCostUsd > 0) {
    adapter.onUsageUpdated = (summary) => {
      latestUsage = summary;
      origOnUsageUpdated?.(summary);
      assertRunCostWithinBudget(summary, maxRunCostUsd);
    };
  }
  const persistPrimarySession = async () => {
    const prevRoot = adapter.workspaceRoot;
    adapter.workspaceRoot = primaryWorkspaceRoot;
    try {
      await persistSession(adapter, session);
    } finally {
      adapter.workspaceRoot = prevRoot;
    }
  };

  if (options?.resumeSpecId && !options?.resumeFrom && session.currentStage === 'completed') {
    await runCompletedSpecContinuationChat(ctx, effectiveRequest);
    return;
  }

  try {
    // Stage 1: Business Developer -> ArchitectBrief
    const brief = await runBusinessDeveloperStage(ctx, effectiveRequest, options?.autoApproveSpec);
    if (!brief) {
      return;
    }
    await saveStepCheckpoint(adapter.workspaceRoot, session, {
      stage: 'business-developer',
      role: 'business-developer',
      label: 'Business Developer approved',
    }).catch(() => {});

    // Stage 2: Solution Architect -> SwarmPlan
    const runId = adapter.runId ?? session.id;
    adapter.lifecycle?.emitPipelinePhase({
      run_id: runId,
      phase: 'architect',
      detail: 'Solution Architect designing SwarmPlan',
    });
    let plan = await runArchitectStage(ctx, brief);
    if (!plan) {
      return;
    }
    await saveStepCheckpoint(adapter.workspaceRoot, session, {
      stage: 'architect',
      role: 'architect',
      label: 'Solution Architect plan approved',
    }).catch(() => {});

    // Stage 3: Feature Branch (or isolated Git Worktree) & Shared Sandbox Retrieve
    const branchInfo = await runBranchAndSandboxSyncStage(ctx, plan);
    if (session.worktreePath) {
      const worktreeExists = await fs
        .stat(session.worktreePath)
        .then((s) => s.isDirectory())
        .catch(() => false);
      if (!worktreeExists) {
        throw new Error(
          `Expected Git worktree "${session.worktreePath}" does not exist after branch-and-sync stage.`
        );
      }
      ctx.adapter.workspaceRoot = session.worktreePath;
      await persistPrimarySession();
    }
    await saveStepCheckpoint(primaryWorkspaceRoot, session, {
      stage: 'branch-and-sync',
      label: 'Branch & Sandbox sync completed',
    }).catch(() => {});

    // Stage 4 & 5: Developer Swarm <-> Tester Handover & Validation Loop
    const devTestState = createDevTestCycleState(
      plan,
      branchInfo.devOrg,
      branchInfo.retrievedFiles,
      session,
      ctx.resumeFailureContext,
      options?.resumeFrom
    );
    if (!resumePackageId && devTestState.activeDevPackages.length === 0 && devTestState.activeTestPackages.length > 0) {
      adapter.streamText(
        `- Resuming directly at **Tester** (all ${plan.developerPackages.length} Developer package(s) already completed without blockers).\n`
      );
    }
    if (resumePackageId) {
      if (resumePackageId === 'tester') {
        devTestState.activeDevPackages = [];
        devTestState.activeTestPackages = plan.testPackages;
      } else {
        const matchedDev = plan.developerPackages.filter((p) => p.id.toLowerCase() === resumePackageId.toLowerCase());
        const matchedTest = plan.testPackages.filter((p) => p.id.toLowerCase() === resumePackageId.toLowerCase());
        if (matchedDev.length > 0) {
          devTestState.activeDevPackages = matchedDev;
          devTestState.activeTestPackages = plan.testPackages;
        } else if (matchedTest.length > 0) {
          devTestState.activeDevPackages = [];
          devTestState.activeTestPackages = matchedTest;
        }
      }
    }
    if (STAGE_ORDER[session.currentStage] < STAGE_ORDER['review']) {
      adapter.lifecycle?.emitPipelinePhase({
        run_id: adapter.runId ?? session.id,
        phase: 'swarm',
        detail: 'Running Developer & Tester Swarm',
      });
      const devRetryLimit = autonomousMode
        ? harnessConfig.autonomy.maxDevRetries
        : harnessConfig.retries.devTestCycles;
      await runDevTestValidationCycle(ctx, brief, plan, devTestState, devRetryLimit);
      if (autonomousMode) {
        assertRunCostWithinBudget(latestUsage, maxRunCostUsd);
      }
      // Sync dynamically re-planned SwarmPlan if blocker resolution updated session.plan
      if (session.plan) {
        plan = session.plan;
      }
      session.currentStage = 'review';
      await persistPrimarySession();
      await saveStepCheckpoint(primaryWorkspaceRoot, session, {
        stage: 'development-and-test',
        role: 'tester',
        label: 'Development & Testing completed',
      }).catch(() => {});
    } else {
      adapter.streamText('\nResuming directly at Critical Code Review stage (Development & Testing already completed).\n');
    }

    // Stage 6 & 7: Critical Code Review, PR Handover, and Scoped Deploy Manager
    adapter.lifecycle?.emitPipelinePhase({
      run_id: adapter.runId ?? session.id,
      phase: 'validation',
      detail: 'Critical Code Review & Validation',
    });
    await runReviewAndDeployStages(ctx, brief, plan, devTestState, branchInfo);
    if (session.worktreePath) {
      await persistPrimarySession();
    }
    adapter.lifecycle?.emitPipelinePhase({
      run_id: adapter.runId ?? session.id,
      phase: 'completed',
      detail: 'Pipeline completed',
    });
  } catch (err: unknown) {
    const isAborted = adapter.signal?.aborted || err instanceof PipelineAbortedError;
    adapter.lifecycle?.emitPipelinePhase({
      run_id: adapter.runId ?? session.id,
      phase: isAborted ? 'aborted' : 'failed',
      detail: err instanceof Error ? err.message : String(err),
    });
    session.status = isAborted ? 'aborted' : 'failed';
    session.lastError = err instanceof Error ? err.message : String(err);
    if (
      !isAborted &&
      autonomousMode &&
      harnessConfig.autonomy.onFailure === 'open_draft_pr' &&
      session.briefApproved
    ) {
      const baseBranch =
        session.baseBranch ?? adapter.baseBranch ?? harnessConfig.autonomy.defaultBaseBranch ?? 'main';
      const draftRes = await openDraftPrOnFailure({
        workspaceRoot: adapter.workspaceRoot,
        session,
        baseBranch,
        error: err,
      }).catch(() => undefined);
      if (draftRes?.opened && (draftRes.prUrl || draftRes.compareUrl)) {
        session.prUrl = draftRes.prUrl ?? draftRes.compareUrl;
        adapter.streamText(
          `\n> **Draft PR Opened on Failure:** ${draftRes.prUrl ?? draftRes.compareUrl}\n`
        );
      }
    }
    await persistPrimarySession();
    throw err;
  } finally {
    if (origOnUsageUpdated) {
      adapter.onUsageUpdated = origOnUsageUpdated;
    }
    if (session.worktreePath && harnessConfig.git?.cleanupWorktreeOnComplete !== false) {
      if (session.status === 'completed' || session.status === 'aborted') {
        await removeGitWorktree(primaryWorkspaceRoot, session.worktreePath).catch(() => {});
      }
    }
    adapter.workspaceRoot = primaryWorkspaceRoot;
    ctx.adapter.workspaceRoot = primaryWorkspaceRoot;
    if (session.ephemeralScratchOrg) {
      const cfg = await loadHarnessConfig(primaryWorkspaceRoot).catch(() => undefined);
      if (cfg?.scratchOrg?.deleteOnComplete) {
        await deleteEphemeralScratchOrg(primaryWorkspaceRoot, session.ephemeralScratchOrg);
      }
    }
  }
}

export const sddFlow: FlowDefinition = {
  metadata: {
    id: 'sdd',
    name: '6-Agent Pipeline',
    description: 'End-to-end Spec-Driven Development pipeline from Business Developer to Deploy Manager.',
    kind: 'pipeline',
    supportsWorktrees: true,
    supportsResume: true,
    supportsSpecToPr: true,
    uiHints: {
      launcherTitle: '6-Agent Pipeline',
      thinkingLabel: 'Running SDD Pipeline...',
      bannerLabel: '6-Agent SDD Pipeline',
    },
  },
  shouldSkipFingerprintOnResume: (session) =>
    STAGE_ORDER[session.currentStage] >= STAGE_ORDER['deploy'],
  run: (userRequest, adapter, options) => runSddPipeline(userRequest, adapter, options),
};
