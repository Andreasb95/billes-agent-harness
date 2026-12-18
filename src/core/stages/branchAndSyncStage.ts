import { SwarmPlan } from '../../config/schemas/swarmPlan';
import { createFeatureBranch, getCurrentBranch, isGitRepo, listGitBranches } from '../../tools/gitTools';
import { listAuthenticatedOrgs } from '../../tools/sfCliTool';
import { retrieveExistingFilesFromSharedSandbox } from '../gates/sharedSandboxRetrieveGate';
import { PipelineContext, STAGE_ORDER, persistSession } from './pipelineHelpers';

const SKIP_ORG_CHOICE = 'Skip org validation (offline workspace mode)';

export interface BranchAndSyncResult {
  inGitRepo: boolean;
  baseBranch?: string;
  featureBranch?: string;
  devOrg?: string;
  retrievedFiles: Set<string>;
  allPlannedFiles: string[];
}

/**
 * Stage 3: Creates the feature branch (if in a Git repo), selects a shared dev sandbox org,
 * and retrieves pre-existing planned files before coding starts.
 */
export async function runBranchAndSandboxSyncStage(
  ctx: PipelineContext,
  plan: SwarmPlan
): Promise<BranchAndSyncResult> {
  const { adapter, session } = ctx;
  const resumedPastBranchSync = STAGE_ORDER[session.currentStage] > STAGE_ORDER['branch-and-sync'];
  let baseBranch: string | undefined = session.baseBranch ?? adapter.baseBranch;
  let featureBranch: string | undefined = session.featureBranch;
  const inGitRepo = await isGitRepo(adapter.workspaceRoot);

  if (resumedPastBranchSync && (!inGitRepo || featureBranch)) {
    adapter.streamText(
      `\nResuming past branch & sandbox sync (${featureBranch ? `branch \`${featureBranch}\`` : 'no git'}${session.devOrg ? `, org \`${session.devOrg}\`` : ''}).\n`
    );
  } else if (inGitRepo) {
    const branches = await listGitBranches(adapter.workspaceRoot);
    const current = await getCurrentBranch(adapter.workspaceRoot);

    if (baseBranch && branches.length > 0 && !branches.includes(baseBranch)) {
      baseBranch = undefined;
    }
    if (!baseBranch) {
      if (branches.length === 0) {
        baseBranch = current ?? 'main';
      } else {
        baseBranch = await adapter.promptInput(
          'Select Base Git Branch',
          'Which existing branch should the Architect create the feature branch from?',
          {
            choices: branches,
            defaultValue: current && branches.includes(current) ? current : branches[0],
            allowCustom: true,
            requireHuman: true,
          }
        );
      }
    }

    featureBranch = await adapter.promptInput(
      'Confirm Feature Branch Name',
      'Enter the name for the new feature branch:',
      {
        defaultValue: plan.suggestedBranchName,
        requireHuman: true,
      }
    );

    adapter.reportProgress(`Creating branch "${featureBranch}" from "${baseBranch}"...`);
    await createFeatureBranch(adapter.workspaceRoot, baseBranch, featureBranch);
    session.baseBranch = baseBranch;
    session.featureBranch = featureBranch;
    adapter.streamText(`\nCreated and checked out branch \`${featureBranch}\` from \`${baseBranch}\`.\n`);
  } else {
    adapter.streamText('\nWorkspace is not a Git repository — skipping branch creation.\n');
  }

  let devOrg = session.devOrg ?? adapter.devOrg;
  if (!resumedPastBranchSync && !devOrg) {
    const orgs = await listAuthenticatedOrgs(adapter.workspaceRoot);
    if (orgs.length > 0) {
      const orgLabels = orgs.map((o) => (o.alias ? `${o.alias} (${o.type}: ${o.username})` : o.username));
      const selection = await adapter.promptInput(
        'Select Development Sandbox Org',
        'Select the shared development sandbox for retrieve/query/validate, or skip for offline mode:',
        {
          choices: [...orgLabels, SKIP_ORG_CHOICE],
          defaultValue: orgLabels[0],
          allowCustom: true,
          requireHuman: true,
        }
      );
      if (selection !== SKIP_ORG_CHOICE) {
        const matched = orgs.find(
          (o) => selection === o.alias || selection === o.username || selection.startsWith(`${o.alias} (`)
        );
        devOrg = matched?.alias ?? matched?.username ?? selection.split(' ')[0];
      }
    }
  }
  session.devOrg = devOrg;

  const retrievedFiles = new Set<string>();
  const allPlannedFiles = Array.from(
    new Set([
      ...plan.existingFilesToRetrieve,
      ...plan.developerPackages.flatMap((p) => p.allowedFiles),
      ...plan.testPackages.flatMap((p) => p.allowedFiles),
    ])
  );

  if (resumedPastBranchSync) {
    const persisted = session.retrievedFiles ?? allPlannedFiles;
    for (const f of persisted) retrievedFiles.add(f);
  } else if (devOrg) {
    adapter.reportProgress(`Shared Sandbox Sync: retrieving existing files from "${devOrg}" before coding...`);
    const retrieveRes = await retrieveExistingFilesFromSharedSandbox(
      adapter.workspaceRoot,
      devOrg,
      allPlannedFiles,
      retrievedFiles
    );
    session.retrievedFiles = Array.from(retrievedFiles);
    adapter.streamText(
      `\n### 3. Shared Sandbox Retrieve (${devOrg})\n- Retrieved existing files: ${retrieveRes.retrieved.length}\n- New/not-yet-in-org files: ${retrieveRes.skippedNewOrMissing.length}\n`
    );
    if (retrieveRes.driftedFiles.length > 0) {
      adapter.streamText(
        `- **Org Drift Synced (${retrieveRes.driftedFiles.length} file(s) differed in sandbox vs Git base):** ${retrieveRes.driftedFiles.map((f) => `\`${f}\``).join(', ')}\n`
      );
    }
    if (retrieveRes.warnings.length > 0) {
      adapter.streamText(`- Warnings:\n${retrieveRes.warnings.map((w) => `  - ${w}`).join('\n')}\n`);
    }
  } else {
    adapter.streamText('\n### 3. Offline Mode\nNo Salesforce org selected; skipping shared sandbox retrieve and CLI validation.\n');
  }

  if (!resumedPastBranchSync) {
    session.currentStage = 'development-and-test';
    await persistSession(adapter, session);
  }

  return {
    inGitRepo,
    baseBranch,
    featureBranch,
    devOrg,
    retrievedFiles,
    allPlannedFiles,
  };
}
