import * as fs from 'node:fs/promises';
import { SddRole } from '../config/agentPolicies';
import { loadHarnessConfig } from '../config/schemas/qualityConfig';
import { removeGitWorktree } from '../tools/gitTools';
import { deleteEphemeralScratchOrg } from '../tools/sfCliTool';
import { saveStepCheckpoint } from './checkpointStore';
import { assertRunCostWithinBudget, isSpecToPrMode, openDraftPrOnFailure } from './autonomy';
import { runBuildOnTheGoFlow, runCompletedSpecContinuationChat } from './flows/buildOnTheGoFlow';
import { runSystemDesignFlow } from './flows/systemDesignFlow';
import { IdeHostAdapter } from './hostAdapter';
import type { ModelRouter } from './modelRouter';
import {
  AttachedContextFile,
  FlowMode,
  loadSpecSession,
  normalizeFlowMode,
} from './specStore';
import { runBranchAndSandboxSyncStage } from './stages/branchAndSyncStage';
import { createDevTestCycleState, runDevTestValidationCycle } from './stages/devTestStage';
import {
  STAGE_ORDER,
  initPipelineContext,
  persistSession,
} from './stages/pipelineHelpers';
import { runReviewAndDeployStages } from './stages/reviewAndDeployStages';
import { runArchitectStage, runBusinessDeveloperStage } from './stages/specAndPlanStages';
import { PipelineAbortedError } from './telemetry';

export interface RunPipelineOptions {
  attachedFiles?: AttachedContextFile[];
  resumeSpecId?: string;
  resumeFrom?: string;
  flowMode?: FlowMode;
  agentRole?: SddRole;
  modelRouter?: ModelRouter;
  routingProfile?: string;
  useWorktrees?: boolean;
  autoApproveSpec?: boolean;
  forceSpecToPr?: boolean;
}

/**
 * Dispatches execution to the selected workflow mode (SDD, System Design, or Build on the Go).
 */
export async function runFlowPipeline(
  userRequest: string,
  adapter: IdeHostAdapter,
  options?: RunPipelineOptions
): Promise<void> {
  let effectiveMode = options?.flowMode;
  if (!effectiveMode && options?.resumeSpecId) {
    const existing = await loadSpecSession(adapter.workspaceRoot, options.resumeSpecId).catch(() => undefined);
    effectiveMode = existing?.flowMode;
  }
  const mode = normalizeFlowMode(effectiveMode);
  if (mode === 'system-design') {
    return runSystemDesignFlow(userRequest, adapter, options);
  }
  if (mode === 'build-on-the-go') {
    return runBuildOnTheGoFlow(userRequest, adapter, options);
  }
  return runHarnessPipeline(userRequest, adapter, options);
}

/**
 * Executes the end-to-end Salesforce SDD pipeline from stakeholder request through
 * architecture, sandbox sync, parallel development/testing, code review, and deployment.
 */
export async function runHarnessPipeline(
  userFeatureRequest: string,
  adapter: IdeHostAdapter,
  options?: RunPipelineOptions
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
  });
  if (options?.forceSpecToPr) {
    const fCfg = ctx.harnessConfig.factory;
    ctx.harnessConfig = {
      ...ctx.harnessConfig,
      budgets: {
        ...ctx.harnessConfig.budgets,
        ...(fCfg?.maxCreditsPerRun !== undefined ? { maxCreditsPerRun: fCfg.maxCreditsPerRun } : {}),
        ...(fCfg?.maxTokensPerRun !== undefined ? { maxTokensPerRun: fCfg.maxTokensPerRun } : {}),
        ...(fCfg?.maxToolCallsPerAgent !== undefined ? { maxToolCallsPerAgent: fCfg.maxToolCallsPerAgent } : {}),
        ...(fCfg?.maxParallelToolCalls !== undefined ? { maxParallelToolCalls: fCfg.maxParallelToolCalls } : {}),
        ...(fCfg?.maxAgentTurns !== undefined ? { maxAgentTurns: fCfg.maxAgentTurns } : {}),
      },
      retries: {
        ...ctx.harnessConfig.retries,
        ...(fCfg?.devTestCycles !== undefined ? { devTestCycles: fCfg.devTestCycles } : {}),
        ...(fCfg?.reviewRounds !== undefined ? { reviewRounds: fCfg.reviewRounds } : {}),
        ...(fCfg?.reviewRepairCycles !== undefined ? { reviewRepairCycles: fCfg.reviewRepairCycles } : {}),
      },
      autonomy: {
        ...ctx.harnessConfig.autonomy,
        mode: 'spec-to-pr',
        autoCreatePr: true,
        skipDeployGate: true,
        ...(fCfg?.maxRunCostUsd !== undefined ? { maxRunCostUsd: fCfg.maxRunCostUsd } : {}),
        ...(options.autoApproveSpec !== undefined
          ? { autoApproveSpec: options.autoApproveSpec }
          : {}),
      },
    };
  }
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
