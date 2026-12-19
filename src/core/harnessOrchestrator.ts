import { SddRole } from '../config/agentPolicies';
import { loadHarnessConfig } from '../config/schemas/qualityConfig';
import { deleteEphemeralScratchOrg } from '../tools/sfCliTool';
import { runBuildOnTheGoFlow, runCompletedSpecContinuationChat } from './flows/buildOnTheGoFlow';
import { runSystemDesignFlow } from './flows/systemDesignFlow';
import { IdeHostAdapter } from './hostAdapter';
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
  flowMode?: FlowMode;
  agentRole?: SddRole;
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
  const { ctx, effectiveRequest } = await initPipelineContext(userFeatureRequest, adapter, {
    flowMode: 'sdd',
    initialStage: 'business-developer',
    agentRole: options?.agentRole,
    attachedFiles: options?.attachedFiles,
    resumeSpecId: options?.resumeSpecId,
  });
  const { session, harnessConfig } = ctx;

  if (options?.resumeSpecId && session.currentStage === 'completed') {
    await runCompletedSpecContinuationChat(ctx, effectiveRequest);
    return;
  }

  try {
    // Stage 1: Business Developer -> ArchitectBrief
    const brief = await runBusinessDeveloperStage(ctx, effectiveRequest);
    if (!brief) return;

    // Stage 2: Solution Architect -> SwarmPlan
    const plan = await runArchitectStage(ctx, brief);
    if (!plan) return;

    // Stage 3: Feature Branch & Shared Sandbox Retrieve
    const branchInfo = await runBranchAndSandboxSyncStage(ctx, plan);

    // Stage 4 & 5: Developer Swarm <-> Tester Handover & Validation Loop
    const devTestState = createDevTestCycleState(plan, branchInfo.devOrg, branchInfo.retrievedFiles, session);
    if (STAGE_ORDER[session.currentStage] < STAGE_ORDER['review']) {
      await runDevTestValidationCycle(ctx, brief, plan, devTestState, harnessConfig.retries.devTestCycles);
      session.currentStage = 'review';
      await persistSession(adapter, session);
    } else {
      adapter.streamText('\nResuming directly at Critical Code Review stage (Development & Testing already completed).\n');
    }

    // Stage 6 & 7: Critical Code Review, PR Handover, and Scoped Deploy Manager
    await runReviewAndDeployStages(ctx, brief, plan, devTestState, branchInfo);
  } catch (err: unknown) {
    const isAborted = adapter.signal?.aborted || err instanceof PipelineAbortedError;
    session.status = isAborted ? 'aborted' : 'failed';
    session.lastError = err instanceof Error ? err.message : String(err);
    await persistSession(adapter, session);
    throw err;
  } finally {
    if (session.ephemeralScratchOrg) {
      const cfg = await loadHarnessConfig(adapter.workspaceRoot).catch(() => undefined);
      if (cfg?.scratchOrg?.deleteOnComplete) {
        await deleteEphemeralScratchOrg(adapter.workspaceRoot, session.ephemeralScratchOrg);
      }
    }
  }
}
