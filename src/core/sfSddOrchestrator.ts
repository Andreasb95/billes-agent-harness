import { loadHarnessConfig } from '../config/schemas/qualityConfig';
import { deleteEphemeralScratchOrg } from '../tools/sfCliTool';
import { buildCodebaseFingerprint } from './codebaseFingerprint';
import { IdeHostAdapter } from './hostAdapter';
import { discoverSkills } from './skillLoader';
import {
  AttachedContextFile,
  SpecSession,
  createSpecId,
  loadSpecSession,
} from './specStore';
import { runBranchAndSandboxSyncStage } from './stages/branchAndSyncStage';
import { createDevTestCycleState, runDevTestValidationCycle } from './stages/devTestStage';
import {
  PipelineContext,
  RolePrompts,
  STAGE_ORDER,
  formatAttachedFilesSection,
  persistSession,
  readRoleMd,
} from './stages/pipelineHelpers';
import { runReviewAndDeployStages } from './stages/reviewAndDeployStages';
import { runArchitectStage, runBusinessDeveloperStage } from './stages/specAndPlanStages';
import { PipelineAbortedError } from './telemetry';

export interface RunPipelineOptions {
  attachedFiles?: AttachedContextFile[];
  resumeSpecId?: string;
}

async function loadAllRolePrompts(workspaceRoot: string): Promise<RolePrompts> {
  const [businessDeveloper, architect, developer, tester, reviewer, deployManager] = await Promise.all([
    readRoleMd(workspaceRoot, 'business-developer'),
    readRoleMd(workspaceRoot, 'architect'),
    readRoleMd(workspaceRoot, 'developer'),
    readRoleMd(workspaceRoot, 'tester'),
    readRoleMd(workspaceRoot, 'reviewer'),
    readRoleMd(workspaceRoot, 'deploy-manager'),
  ]);
  return {
    'business-developer': businessDeveloper,
    architect,
    developer,
    tester,
    reviewer,
    'deploy-manager': deployManager,
  };
}

/**
 * Executes the end-to-end Salesforce SDD pipeline from stakeholder request through
 * architecture, sandbox sync, parallel development/testing, code review, and deployment.
 */
export async function runSalesforceSddPipeline(
  userFeatureRequest: string,
  adapter: IdeHostAdapter,
  options?: RunPipelineOptions
): Promise<void> {
  const existingSession = options?.resumeSpecId
    ? await loadSpecSession(adapter.workspaceRoot, options.resumeSpecId)
    : undefined;

  const effectiveRequest = (userFeatureRequest || existingSession?.featureRequest || '').trim();
  if (!effectiveRequest) {
    throw new Error('Feature request cannot be empty.');
  }

  const attachedFiles = options?.attachedFiles?.length
    ? options.attachedFiles
    : existingSession?.attachedFiles ?? [];

  const now = new Date().toISOString();
  const session: SpecSession = existingSession
    ? {
        ...existingSession,
        attachedFiles,
        status: 'open',
        lastError: undefined,
        devOrg: adapter.devOrg ?? existingSession.devOrg,
        baseBranch: adapter.baseBranch ?? existingSession.baseBranch,
        skipTests: adapter.skipTests ?? existingSession.skipTests,
      }
    : {
        id: createSpecId(effectiveRequest),
        featureTitle: effectiveRequest.slice(0, 80),
        featureRequest: effectiveRequest,
        attachedFiles,
        status: 'open',
        currentStage: 'business-developer',
        devOrg: adapter.devOrg,
        baseBranch: adapter.baseBranch,
        skipTests: adapter.skipTests,
        transcript: '',
        createdAt: now,
        updatedAt: now,
      };

  const emitText = (markdown: string) => {
    session.transcript += markdown;
    adapter.streamText(markdown);
  };

  if (existingSession?.transcript) {
    adapter.streamText(
      `${existingSession.transcript}\n---\n**Resuming spec \`${session.id}\` from stage \`${session.currentStage}\`...**\n\n`
    );
  }

  await persistSession(adapter, session);

  try {
    const [rolePrompts, harnessConfig, skills, fingerprint] = await Promise.all([
      loadAllRolePrompts(adapter.workspaceRoot),
      loadHarnessConfig(adapter.workspaceRoot),
      discoverSkills(adapter.workspaceRoot),
      buildCodebaseFingerprint(adapter.workspaceRoot),
    ]);

    const ctx: PipelineContext = {
      adapter,
      session,
      rolePrompts,
      harnessConfig,
      skillIndex: skills.map((s) => `- ${s.name}: ${s.description}`).join('\n'),
      attachedSection: formatAttachedFilesSection(attachedFiles),
      projectFingerprint: fingerprint.promptSection || undefined,
      emitText,
    };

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
