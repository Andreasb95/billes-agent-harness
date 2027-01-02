import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { SwarmPlan } from '../../config/schemas/swarmPlan';
import {
  commitBranchChanges,
  createFeatureBranch,
  createGitWorktree,
  getCurrentBranch,
  isGitRepo,
  listGitBranches,
  resolveUniqueBranchName,
} from '../../tools/gitTools';
import {
  createEphemeralScratchOrg,
  fetchOrgLimits,
  isProductionOrg,
  listAuthenticatedOrgs,
} from '../../tools/sfCliTool';
import { assessOrgConnectionAndVersion, SfOrgInfo } from '../../tools/sfOrgUtils';
import { loadSfdxProjectInfo } from '../../utils/sfdxProject';
import { retrieveExistingFilesFromSharedSandbox } from '../gates/sharedSandboxRetrieveGate';
import { isSpecToPrMode } from '../autonomy';
import { PipelineContext, STAGE_ORDER, persistSession } from './pipelineHelpers';

const SKIP_ORG_CHOICE = 'Skip org validation (offline workspace mode)';
const CREATE_SCRATCH_ORG_CHOICE = 'Create ephemeral Scratch Org (isolated)';
const WORKTREE_UNTRACKED_ITEMS = ['sfdx-project.json', '.agent', '.vscode/sf-intelligence-index.json'];

async function mirrorUntrackedItems(srcRoot: string, dstRoot: string): Promise<void> {
  for (const untrackedItem of WORKTREE_UNTRACKED_ITEMS) {
    const srcPath = path.join(srcRoot, untrackedItem);
    const dstPath = path.join(dstRoot, untrackedItem);
    const dstExists = await fs
      .access(dstPath)
      .then(() => true)
      .catch(() => false);
    if (!dstExists) {
      await fs.mkdir(path.dirname(dstPath), { recursive: true }).catch(() => {});
      await fs.cp(srcPath, dstPath, { recursive: true }).catch(() => {});
    }
  }
}

async function isExistingDirectory(dirPath: string): Promise<boolean> {
  return fs
    .stat(dirPath)
    .then((s) => s.isDirectory())
    .catch(() => false);
}

export interface BranchAndSyncResult {
  inGitRepo: boolean;
  baseBranch?: string;
  featureBranch?: string;
  worktreePath?: string;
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
  const primaryWorkspaceRoot = adapter.workspaceRoot;
  const resumedPastBranchSync = STAGE_ORDER[session.currentStage] > STAGE_ORDER['branch-and-sync'];
  let baseBranch: string | undefined = session.baseBranch ?? adapter.baseBranch;
  let featureBranch: string | undefined = session.featureBranch;
  const inGitRepo = await isGitRepo(adapter.workspaceRoot);

  if (resumedPastBranchSync && (!inGitRepo || featureBranch)) {
    if (inGitRepo && session.worktreePath && !(await isExistingDirectory(session.worktreePath))) {
      const missingPath = session.worktreePath;
      const fallbackBase = baseBranch ?? (await getCurrentBranch(primaryWorkspaceRoot)) ?? 'HEAD';
      adapter.reportProgress(
        `Missing Git worktree "${missingPath}" detected on resume — safely recreating on branch "${featureBranch ?? fallbackBase}"...`
      );
      const wt = await createGitWorktree(primaryWorkspaceRoot, {
        worktreePath: missingPath,
        baseBranch: fallbackBase,
        featureBranch,
      });
      await mirrorUntrackedItems(primaryWorkspaceRoot, wt.worktreePath);
      session.worktreePath = wt.worktreePath;
      await persistSession(adapter, session);
      adapter.workspaceRoot = wt.worktreePath;
      adapter.streamText(
        `\n> **Worktree Restored on Resume:** Previous Git worktree \`${missingPath}\` was missing/prunable and has been safely recreated at \`${wt.worktreePath}\` on branch \`${featureBranch ?? fallbackBase}\`.\n`
      );
    } else if (!inGitRepo && session.worktreePath && !(await isExistingDirectory(session.worktreePath))) {
      throw new Error(
        `Cannot resume session "${session.id}": recorded worktree "${session.worktreePath}" does not exist and "${primaryWorkspaceRoot}" is not a Git repository.`
      );
    }
    adapter.streamText(
      `\nResuming past branch & sandbox sync (${featureBranch ? `branch \`${featureBranch}\`` : 'no git'}${session.devOrg ? `, org \`${session.devOrg}\`` : ''}).\n`
    );
  } else if (inGitRepo) {
    const branches = await listGitBranches(adapter.workspaceRoot);
    const current = await getCurrentBranch(adapter.workspaceRoot);

    if (baseBranch && branches.length > 0 && !branches.includes(baseBranch)) {
      baseBranch = undefined;
    }
    const autonomousMode = isSpecToPrMode(ctx.harnessConfig);
    if (!baseBranch) {
      if (autonomousMode) {
        const preferredBase = ctx.harnessConfig.autonomy.defaultBaseBranch;
        if (branches.length === 0) {
          baseBranch = current ?? preferredBase ?? 'main';
        } else if (branches.includes(preferredBase)) {
          baseBranch = preferredBase;
        } else {
          baseBranch = current && branches.includes(current) ? current : branches[0];
        }
      } else if (branches.length === 0) {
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

    const requestedBranch = autonomousMode
      ? plan.suggestedBranchName
      : await adapter.promptInput(
          'Confirm Feature Branch Name',
          'Enter the name for the new feature branch:',
          {
            defaultValue: plan.suggestedBranchName,
            requireHuman: true,
          }
        );

    const isExistingSessionBranch = Boolean(session.featureBranch && session.featureBranch === requestedBranch);
    featureBranch = isExistingSessionBranch
      ? requestedBranch
      : await resolveUniqueBranchName(adapter.workspaceRoot, requestedBranch, session.id);

    if (featureBranch !== requestedBranch) {
      adapter.streamText(
        `\nBranch \`${requestedBranch}\` already exists — using unique branch \`${featureBranch}\` for this spec to prevent collisions.\n`
      );
    }

    const useWorktrees = Boolean(adapter.useWorktrees || ctx.harnessConfig.git?.useWorktrees);
    if (useWorktrees) {
      const configuredWorktreesDir = ctx.harnessConfig.git?.worktreesDir;
      const isOneDrivePath = /[\\/]OneDrive/i.test(adapter.workspaceRoot);
      const repoHash = crypto.createHash('sha256').update(adapter.workspaceRoot).digest('hex').slice(0, 10);
      const tempWorktreePath = path.join(os.tmpdir(), 'billes-worktrees', repoHash, session.id);
      const primaryWorktreePath =
        isOneDrivePath && !configuredWorktreesDir
          ? tempWorktreePath
          : path.join(configuredWorktreesDir ?? '.harness/worktrees', session.id);

      adapter.reportProgress(
        `Creating isolated Git worktree "${primaryWorktreePath}" on branch "${featureBranch}" from "${baseBranch}"...`
      );
      let wt: { worktreePath: string; branch?: string };
      try {
        wt = await createGitWorktree(adapter.workspaceRoot, {
          worktreePath: primaryWorktreePath,
          baseBranch,
          featureBranch,
        });
      } catch (firstErr) {
        if (primaryWorktreePath === tempWorktreePath) {
          throw firstErr;
        }
        adapter.streamText(
          `\nRetrying Git worktree creation in temp directory due to workspace lock/error...\n`
        );
        wt = await createGitWorktree(adapter.workspaceRoot, {
          worktreePath: tempWorktreePath,
          baseBranch,
          featureBranch,
        });
      }
      // Ensure untracked .agent/ skills, sfdx-project.json, or Atlas intelligence index are mirrored into the worktree if needed
      await mirrorUntrackedItems(adapter.workspaceRoot, wt.worktreePath);
      session.worktreePath = wt.worktreePath;
      session.baseBranch = baseBranch;
      session.featureBranch = featureBranch;
      adapter.workspaceRoot = wt.worktreePath;
      adapter.streamText(
        `\nCreated isolated Git worktree \`${wt.worktreePath}\` on branch \`${featureBranch}\` (primary workspace branch untouched).\n`
      );
    } else {
      adapter.reportProgress(`Creating branch "${featureBranch}" from "${baseBranch}"...`);
      await createFeatureBranch(adapter.workspaceRoot, baseBranch, featureBranch);
      session.baseBranch = baseBranch;
      session.featureBranch = featureBranch;
      adapter.streamText(`\nCreated and checked out branch \`${featureBranch}\` from \`${baseBranch}\`.\n`);
    }
  } else {
    adapter.streamText('\nWorkspace is not a Git repository — skipping branch creation.\n');
  }

  const sfEnabled = ctx.harnessConfig.features?.salesforce ?? true;
  const orgStrategy = ctx.harnessConfig.orgStrategy ?? 'shared-sandbox';
  let devOrg = sfEnabled ? (session.devOrg ?? adapter.devOrg) : undefined;
  let createdFreshScratchOrg = false;
  let cachedOrgs: SfOrgInfo[] | undefined;
  if (!sfEnabled && !resumedPastBranchSync) {
    adapter.streamText(
      '\nSalesforce features disabled in settings — running in local Git repository mode (skipping org selection and retrieve).\n'
    );
  }
  if (sfEnabled && !resumedPastBranchSync && !devOrg) {
    const allOrgs = await listAuthenticatedOrgs(adapter.workspaceRoot);
    cachedOrgs = allOrgs;
    const nonProdOrgs = allOrgs.filter((o) => !isProductionOrg(o));
    const orgLabels = nonProdOrgs.map((o) => (o.alias ? `${o.alias} (${o.type}: ${o.username})` : o.username));
    const choices = [
      ...(orgStrategy === 'scratch-org' ? [CREATE_SCRATCH_ORG_CHOICE] : []),
      ...orgLabels,
      SKIP_ORG_CHOICE,
    ];
    if (orgStrategy === 'scratch-org' || nonProdOrgs.length > 0) {
      const autonomousMode = isSpecToPrMode(ctx.harnessConfig);
      let selection: string;
      if (autonomousMode) {
        selection =
          orgStrategy === 'scratch-org'
            ? CREATE_SCRATCH_ORG_CHOICE
            : nonProdOrgs[0]
              ? orgLabels[0]
              : SKIP_ORG_CHOICE;
      } else {
        const strategyLabel =
          orgStrategy === 'scratch-org'
            ? 'scratch org'
            : orgStrategy === 'individual-sandbox'
              ? 'individual sandbox'
              : 'shared development sandbox';
        selection = await adapter.promptInput(
          'Select Development Org',
          `Select the ${strategyLabel} for retrieve/query/validate, or skip for offline mode:`,
          {
            choices,
            defaultValue: orgStrategy === 'scratch-org' ? CREATE_SCRATCH_ORG_CHOICE : orgLabels[0] ?? SKIP_ORG_CHOICE,
            allowCustom: true,
            requireHuman: true,
          }
        );
      }
      if (selection === CREATE_SCRATCH_ORG_CHOICE) {
        const alias = `billes-harness-${session.id.slice(0, 12)}`;
        adapter.reportProgress(`Creating ephemeral Scratch Org "${alias}"...`);
        const created = await createEphemeralScratchOrg(adapter.workspaceRoot, {
          alias,
          definitionFile: ctx.harnessConfig.scratchOrg?.definitionFile,
          durationDays: ctx.harnessConfig.scratchOrg?.durationDays,
        });
        devOrg = created.alias;
        session.ephemeralScratchOrg = created.alias;
        createdFreshScratchOrg = true;
        adapter.streamText(`\nCreated ephemeral Scratch Org \`${created.alias}\`${created.username ? ` (${created.username})` : ''}.\n`);
      } else if (selection !== SKIP_ORG_CHOICE) {
        const matched = nonProdOrgs.find(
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
  } else if (devOrg && createdFreshScratchOrg) {
    for (const f of allPlannedFiles) retrievedFiles.add(f);
    session.retrievedFiles = Array.from(retrievedFiles);
    adapter.streamText(`\n### 3. Isolated Scratch Org Ready (${devOrg})\n- Fresh scratch org; skipped shared-sandbox drift retrieve.\n`);
  } else if (devOrg) {
    const modeTitle =
      orgStrategy === 'individual-sandbox'
        ? `Individual Sandbox Sync (${devOrg})`
        : orgStrategy === 'scratch-org'
          ? `Scratch Org Sync (${devOrg})`
          : `Shared Sandbox Retrieve (${devOrg})`;
    adapter.reportProgress(`${modeTitle}: retrieving existing files before coding...`);
    const retrieveRes = await retrieveExistingFilesFromSharedSandbox(
      adapter.workspaceRoot,
      devOrg,
      allPlannedFiles,
      retrievedFiles
    );
    session.retrievedFiles = Array.from(retrievedFiles);
    session.driftedFiles = retrieveRes.driftedFiles;
    const baselineHashes: Record<string, string> = {};
    for (const rel of retrieveRes.retrieved) {
      try {
        const buf = await fs.readFile(path.resolve(adapter.workspaceRoot, rel));
        baselineHashes[rel] = crypto.createHash('sha256').update(buf).digest('hex');
      } catch {
        // Ignore missing files
      }
    }
    session.baselineFileHashes = baselineHashes;
    adapter.streamText(
      `\n### 3. ${modeTitle}\n- Retrieved existing files: ${retrieveRes.retrieved.length}\n- New/not-yet-in-org files: ${retrieveRes.skippedNewOrMissing.length}\n`
    );
    if (retrieveRes.driftedFiles.length > 0) {
      adapter.streamText(
        `- **Org Drift Synced (${retrieveRes.driftedFiles.length} file(s) differed in sandbox vs Git base):** ${retrieveRes.driftedFiles.map((f) => `\`${f}\``).join(', ')}\n`
      );
      if (inGitRepo) {
        const driftWithMeta = Array.from(
          new Set(
            retrieveRes.driftedFiles.flatMap((f) =>
              f.endsWith('-meta.xml') ? [f] : [f, `${f}-meta.xml`]
            )
          )
        );
        const driftCommit = await commitBranchChanges(
          adapter.workspaceRoot,
          `chore(billes-harness): sync shared sandbox baseline drift (${devOrg})`,
          driftWithMeta
        ).catch(() => undefined);
        if (driftCommit?.committed) {
          adapter.streamText(`- ${driftCommit.message}\n`);
        }
      }
    }
    if (retrieveRes.warnings.length > 0) {
      adapter.streamText(`- Warnings:\n${retrieveRes.warnings.map((w) => `  - ${w}`).join('\n')}\n`);
    }
  } else if (sfEnabled) {
    adapter.streamText('\n### 3. Offline Mode\nNo Salesforce org selected; skipping shared sandbox retrieve and CLI validation.\n');
  }

  if (sfEnabled && devOrg) {
    adapter.reportProgress(`Checking org health & governor/storage limits for "${devOrg}"...`);
    const [orgHealth, sfdxInfo, orgs] = await Promise.all([
      fetchOrgLimits(devOrg, adapter.workspaceRoot).catch(() => ({
        ok: true,
        warnings: [] as string[],
        critical: [] as string[],
        limits: [],
      })),
      loadSfdxProjectInfo(adapter.workspaceRoot).catch(() => undefined),
      cachedOrgs && !createdFreshScratchOrg
        ? Promise.resolve(cachedOrgs)
        : listAuthenticatedOrgs(adapter.workspaceRoot).catch(() => [] as SfOrgInfo[]),
    ]);
    const matchedOrg = orgs.find((o) => o.alias === devOrg || o.username === devOrg);
    const connAndVersion = matchedOrg
      ? assessOrgConnectionAndVersion(matchedOrg, sfdxInfo?.sourceApiVersion)
      : { warnings: [] as string[], critical: [] as string[] };
    const allCritical = [...connAndVersion.critical, ...orgHealth.critical];
    const allWarnings = [...connAndVersion.warnings, ...orgHealth.warnings];
    if (allCritical.length > 0 || allWarnings.length > 0) {
      const lines: string[] = [`\n> [!WARNING]\n> **Org Health & Limits Pre-Check (${devOrg}):**`];
      for (const c of allCritical) {
        lines.push(`> - **CRITICAL:** ${c}`);
      }
      for (const w of allWarnings) {
        lines.push(`> - **WARNING:** ${w}`);
      }
      adapter.streamText(`${lines.join('\n')}\n`);
    }
  }

  if (!resumedPastBranchSync) {
    session.currentStage = 'development-and-test';
    await persistSession(adapter, session);
  }

  return {
    inGitRepo,
    baseBranch,
    featureBranch,
    ...(session.worktreePath ? { worktreePath: session.worktreePath } : {}),
    devOrg,
    retrievedFiles,
    allPlannedFiles,
  };
}
