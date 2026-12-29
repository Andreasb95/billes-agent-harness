import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { z } from 'zod';
import { validateSalesforceXmlContent } from '../core/gates/localMetadataPreflightGate';
import { ToolDefinition } from '../core/hostAdapter';
import { execGh, execGit, toSchemaJson } from '../utils/processRunner';
import { loadSfdxProjectInfo } from '../utils/sfdxProject';
import { wrapUntrustedExternalContent } from '../utils/untrustedContent';

const BRANCH_NAME_REGEX = /^[a-zA-Z0-9._/-]+$/;

export interface GitPushResult {
  committed: boolean;
  pushed: boolean;
  branch: string;
  message: string;
}

export interface PullRequestResult {
  created: boolean;
  url?: string;
  compareUrl?: string;
  message: string;
}

export interface PullRequestComment {
  author: string;
  body: string;
  rawBody?: string;
  suspicious?: boolean;
  path?: string;
  line?: number;
  createdAt?: string;
}

export interface GitWorktreeInfo {
  path: string;
  head?: string;
  branch?: string;
  bare?: boolean;
}

export async function isGitRepo(workspaceRoot: string): Promise<boolean> {
  const res = await execGit(['rev-parse', '--is-inside-work-tree'], workspaceRoot);
  return res.exitCode === 0 && res.stdout.trim() === 'true';
}

export async function getCurrentBranch(workspaceRoot: string): Promise<string | undefined> {
  const res = await execGit(['rev-parse', '--abbrev-ref', 'HEAD'], workspaceRoot);
  if (res.exitCode === 0) {
    const branch = res.stdout.trim();
    if (branch) {
      return branch;
    }
  }
  const sym = await execGit(['symbolic-ref', '--short', 'HEAD'], workspaceRoot);
  if (sym.exitCode === 0) {
    const branch = sym.stdout.trim();
    if (branch) {
      return branch;
    }
  }
  return undefined;
}

export async function listGitBranches(workspaceRoot: string): Promise<string[]> {
  const res = await execGit(['branch', '--format=%(refname:short)'], workspaceRoot);
  if (res.exitCode !== 0) {
    return [];
  }
  return res.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

async function branchExistsLocallyOrRemote(workspaceRoot: string, branchName: string): Promise<boolean> {
  const localRef = await execGit(['rev-parse', '--verify', `refs/heads/${branchName}`], workspaceRoot);
  if (localRef.exitCode === 0) {
    return true;
  }
  const remoteRef = await execGit(['rev-parse', '--verify', `refs/remotes/origin/${branchName}`], workspaceRoot);
  return remoteRef.exitCode === 0;
}

/**
 * Ensures a newly created spec branch never collides with an existing local or remote
 * branch (e.g. from another spec with the same suggestedBranchName).
 */
export async function resolveUniqueBranchName(
  workspaceRoot: string,
  desiredBranch: string,
  sessionId?: string
): Promise<string> {
  const trimmed = desiredBranch.trim();
  if (!BRANCH_NAME_REGEX.test(trimmed) || trimmed.includes('..')) {
    throw new Error(`Invalid new branch name: "${desiredBranch}".`);
  }

  if (!(await branchExistsLocallyOrRemote(workspaceRoot, trimmed))) {
    return trimmed;
  }

  const sanitizedSession = (sessionId ?? '')
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 8);
  if (sanitizedSession) {
    const withSession = `${trimmed}-${sanitizedSession}`;
    if (!(await branchExistsLocallyOrRemote(workspaceRoot, withSession))) {
      return withSession;
    }
  }

  for (let i = 2; i <= 100; i++) {
    const candidate = `${trimmed}-${i}`;
    if (!(await branchExistsLocallyOrRemote(workspaceRoot, candidate))) {
      return candidate;
    }
  }

  return `${trimmed}-${Date.now()}`;
}

export async function createFeatureBranch(
  workspaceRoot: string,
  baseBranch: string,
  newBranch: string
): Promise<void> {
  if (!BRANCH_NAME_REGEX.test(baseBranch) || baseBranch.includes('..')) {
    throw new Error(`Invalid base branch name: "${baseBranch}".`);
  }
  if (!BRANCH_NAME_REGEX.test(newBranch) || newBranch.includes('..')) {
    throw new Error(`Invalid new branch name: "${newBranch}".`);
  }

  const hasHead = (await execGit(['rev-parse', '--verify', 'HEAD'], workspaceRoot)).exitCode === 0;
  if (!hasHead) {
    const current = await getCurrentBranch(workspaceRoot);
    if (current === newBranch) {
      return;
    }
    const orphanCreate = await execGit(['checkout', '-b', newBranch], workspaceRoot);
    if (orphanCreate.exitCode !== 0) {
      throw new Error(
        `Failed to create initial branch "${newBranch}": ${orphanCreate.stderr || orphanCreate.stdout}`
      );
    }
    return;
  }

  const localBase = await execGit(['rev-parse', '--verify', `refs/heads/${baseBranch}`], workspaceRoot);
  if (localBase.exitCode === 0) {
    const checkoutBase = await execGit(['checkout', baseBranch], workspaceRoot);
    if (checkoutBase.exitCode !== 0) {
      throw new Error(`Failed to check out base branch "${baseBranch}": ${checkoutBase.stderr || checkoutBase.stdout}`);
    }
  } else {
    const remoteBase = await execGit(['rev-parse', '--verify', `refs/remotes/origin/${baseBranch}`], workspaceRoot);
    if (remoteBase.exitCode !== 0) {
      throw new Error(
        `Base branch "${baseBranch}" does not exist locally or on origin.`
      );
    }
    const checkoutRemoteBase = await execGit(['checkout', '-b', baseBranch, `origin/${baseBranch}`], workspaceRoot);
    if (checkoutRemoteBase.exitCode !== 0) {
      throw new Error(
        `Failed to check out remote base branch "origin/${baseBranch}": ${checkoutRemoteBase.stderr || checkoutRemoteBase.stdout}`
      );
    }
  }

  const existing = await execGit(['rev-parse', '--verify', `refs/heads/${newBranch}`], workspaceRoot);
  if (existing.exitCode === 0) {
    const checkoutExisting = await execGit(['checkout', newBranch], workspaceRoot);
    if (checkoutExisting.exitCode !== 0) {
      throw new Error(`Failed to switch to existing branch "${newBranch}": ${checkoutExisting.stderr}`);
    }
    return;
  }

  const createRes = await execGit(['checkout', '-b', newBranch], workspaceRoot);
  if (createRes.exitCode !== 0) {
    throw new Error(`Failed to create feature branch "${newBranch}": ${createRes.stderr || createRes.stdout}`);
  }
}

export async function listGitWorktrees(workspaceRoot: string): Promise<GitWorktreeInfo[]> {
  const res = await execGit(['worktree', 'list', '--porcelain'], workspaceRoot);
  if (res.exitCode !== 0 || !res.stdout.trim()) {
    return [];
  }
  const worktrees: GitWorktreeInfo[] = [];
  let current: GitWorktreeInfo | undefined;
  for (const rawLine of res.stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) {
      if (current) {
        worktrees.push(current);
        current = undefined;
      }
      continue;
    }
    if (line.startsWith('worktree ')) {
      if (current) worktrees.push(current);
      current = { path: line.slice('worktree '.length).trim() };
    } else if (current && line.startsWith('HEAD ')) {
      current.head = line.slice('HEAD '.length).trim();
    } else if (current && line.startsWith('branch ')) {
      current.branch = line.slice('branch '.length).trim().replace(/^refs\/heads\//, '');
    } else if (current && line === 'bare') {
      current.bare = true;
    }
  }
  if (current) {
    worktrees.push(current);
  }
  return worktrees;
}

export async function removeGitWorktree(workspaceRoot: string, worktreePath: string): Promise<void> {
  const absTarget = path.isAbsolute(worktreePath) ? worktreePath : path.resolve(workspaceRoot, worktreePath);
  await execGit(['worktree', 'prune'], workspaceRoot, 120_000).catch(() => {});
  await execGit(['worktree', 'remove', '--force', absTarget], workspaceRoot, 120_000).catch(() => {});
  await fs.rm(absTarget, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }).catch(() => {});
  await execGit(['worktree', 'prune'], workspaceRoot, 120_000).catch(() => {});
}

export interface WorktreeFileMergeResult {
  merged: boolean;
  conflict: boolean;
  filePath: string;
  message?: string;
}

const XML_CONFLICT_BLOCK_RE = /<<<<<<<[^\r\n]*\r?\n([\s\S]*?)=======\r?\n([\s\S]*?)>>>>>>>[^\r\n]*(?:\r?\n)?/g;

/**
 * Deterministically resolves additive XML merge conflicts (e.g. two worktrees appending
 * distinct `<fieldPermissions>`, `<labels>`, `<classAccesses>` blocks in the same Salesforce XML file).
 * Returns the merged XML string only if every conflict block resolves cleanly and the resulting XML is well-formed.
 */
export function tryResolveSalesforceXmlMergeConflict(conflictedContent: string): string | undefined {
  if (!conflictedContent.includes('<<<<<<<')) {
    return undefined;
  }

  let hasUnresolvable = false;
  const resolved = conflictedContent.replace(XML_CONFLICT_BLOCK_RE, (_full, ours: string, theirs: string) => {
    const oursTrim = ours.trim();
    const theirsTrim = theirs.trim();
    if (!oursTrim) return theirs;
    if (!theirsTrim) return ours;
    if (oursTrim === theirsTrim) return ours;

    const looksLikeCompleteElements = (chunk: string): boolean =>
      /^<[A-Za-z_][A-Za-z0-9_.:-]*[\s>]/.test(chunk) && /<\/[A-Za-z_][A-Za-z0-9_.:-]*>$/.test(chunk);

    if (!looksLikeCompleteElements(oursTrim) || !looksLikeCompleteElements(theirsTrim)) {
      hasUnresolvable = true;
      return _full;
    }

    const sep = ours.endsWith('\n') ? '' : '\n';
    return `${ours}${sep}${theirs}`;
  });

  if (hasUnresolvable || resolved.includes('<<<<<<<')) {
    return undefined;
  }

  const xmlError = validateSalesforceXmlContent(resolved);
  return xmlError ? undefined : resolved;
}

/**
 * Merges a single relative file from a developer worktree back into `primaryRoot`.
 * When `previousOwner` is undefined, the file is copied directly.
 * When another worktree already modified the same file in this round, performs a 3-way
 * `git merge-file` against HEAD (falling back to XML additive merge or conflict detection).
 */
export async function mergeWorktreeFile(
  primaryRoot: string,
  worktreeRoot: string,
  relFile: string,
  previousOwner?: string
): Promise<WorktreeFileMergeResult> {
  const normRel = relFile.replace(/\\/g, '/').replace(/^\/+/, '');
  const srcPath = path.resolve(worktreeRoot, normRel);
  const dstPath = path.resolve(primaryRoot, normRel);

  const srcContent = await fs.readFile(srcPath, 'utf-8').catch(() => undefined);
  if (srcContent === undefined) {
    return { merged: false, conflict: false, filePath: normRel, message: 'Source file not found in worktree.' };
  }

  if (!previousOwner) {
    await fs.mkdir(path.dirname(dstPath), { recursive: true });
    await fs.writeFile(dstPath, srcContent, 'utf-8');
    return { merged: true, conflict: false, filePath: normRel };
  }

  const currentDstContent = await fs.readFile(dstPath, 'utf-8').catch(() => undefined);
  if (currentDstContent === srcContent) {
    return { merged: true, conflict: false, filePath: normRel };
  }

  if (!(await isGitRepo(primaryRoot))) {
    return {
      merged: false,
      conflict: true,
      filePath: normRel,
      message: `Merge conflict on "${normRel}" between "${previousOwner}" and current worktree (non-git workspace).`,
    };
  }

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-merge-'));
  try {
    const baseShow = await execGit(['show', `HEAD:${normRel}`], primaryRoot);
    const baseContent = baseShow.exitCode === 0 ? baseShow.stdout : '';
    const currentTmp = path.join(tmpDir, 'current');
    const baseTmp = path.join(tmpDir, 'base');
    const incomingTmp = path.join(tmpDir, 'incoming');

    await fs.writeFile(currentTmp, currentDstContent ?? '', 'utf-8');
    await fs.writeFile(baseTmp, baseContent, 'utf-8');
    await fs.writeFile(incomingTmp, srcContent, 'utf-8');

    const mergeRes = await execGit(['merge-file', '-p', currentTmp, baseTmp, incomingTmp], primaryRoot);
    if (mergeRes.exitCode === 0) {
      await fs.mkdir(path.dirname(dstPath), { recursive: true });
      await fs.writeFile(dstPath, mergeRes.stdout, 'utf-8');
      return { merged: true, conflict: false, filePath: normRel };
    }
    if (normRel.toLowerCase().endsWith('.xml') && mergeRes.stdout.includes('<<<<<<<')) {
      const xmlMerged = tryResolveSalesforceXmlMergeConflict(mergeRes.stdout);
      if (xmlMerged !== undefined) {
        await fs.mkdir(path.dirname(dstPath), { recursive: true });
        await fs.writeFile(dstPath, xmlMerged, 'utf-8');
        return { merged: true, conflict: false, filePath: normRel };
      }
    }
    return {
      merged: false,
      conflict: true,
      filePath: normRel,
      message: `3-way merge conflict on "${normRel}" between "${previousOwner}" and current worktree.`,
    };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function createGitWorktree(
  workspaceRoot: string,
  options: {
    worktreePath: string;
    baseBranch: string;
    featureBranch?: string;
    detach?: boolean;
  }
): Promise<{ worktreePath: string; branch?: string }> {
  const { baseBranch, featureBranch, detach } = options;
  if (!BRANCH_NAME_REGEX.test(baseBranch) || baseBranch.includes('..')) {
    throw new Error(`Invalid base branch name: "${baseBranch}".`);
  }
  if (featureBranch && (!BRANCH_NAME_REGEX.test(featureBranch) || featureBranch.includes('..'))) {
    throw new Error(`Invalid feature branch name: "${featureBranch}".`);
  }

  let absWorktree = path.isAbsolute(options.worktreePath)
    ? options.worktreePath
    : path.resolve(workspaceRoot, options.worktreePath);

  await removeGitWorktree(workspaceRoot, absWorktree);
  // If Windows/OneDrive kept a file lock in absWorktree so fs.rm couldn't remove it, pick a fresh sibling path
  const stillExists = await fs
    .access(absWorktree)
    .then(() => true)
    .catch(() => false);
  if (stillExists) {
    absWorktree = `${absWorktree}-${Date.now().toString(36)}`;
  }
  await fs.mkdir(path.dirname(absWorktree), { recursive: true });

  let baseRef = baseBranch;
  const normalizedBase = baseBranch.replace(/^remotes\//, '');
  const localBase = await execGit(['rev-parse', '--verify', `refs/heads/${normalizedBase}`], workspaceRoot);
  if (localBase.exitCode !== 0) {
    const directRef = await execGit(['rev-parse', '--verify', normalizedBase], workspaceRoot);
    if (directRef.exitCode === 0) {
      baseRef = normalizedBase;
    } else {
      const remoteBase = await execGit(['rev-parse', '--verify', `refs/remotes/origin/${normalizedBase}`], workspaceRoot);
      if (remoteBase.exitCode === 0) {
        baseRef = `origin/${normalizedBase}`;
      } else {
        const headVerify = await execGit(['rev-parse', '--verify', 'HEAD'], workspaceRoot);
        if (headVerify.exitCode === 0) {
          baseRef = 'HEAD';
        } else {
          throw new Error(`Cannot create git worktree: repository at "${workspaceRoot}" has no commits on "${baseBranch}".`);
        }
      }
    }
  }

  const WORKTREE_ADD_TIMEOUT_MS = 300_000;

  if (detach || !featureBranch) {
    const res = await execGit(['-c', 'core.longpaths=true', 'worktree', 'add', '--detach', absWorktree, baseRef], workspaceRoot, WORKTREE_ADD_TIMEOUT_MS);
    if (res.exitCode !== 0) {
      throw new Error(`Failed to create detached git worktree at "${absWorktree}": ${res.stderr || res.stdout}`);
    }
    return { worktreePath: absWorktree };
  }

  const existingFeature = await execGit(['rev-parse', '--verify', `refs/heads/${featureBranch}`], workspaceRoot);
  if (existingFeature.exitCode === 0) {
    const addExisting = await execGit(['-c', 'core.longpaths=true', 'worktree', 'add', absWorktree, featureBranch], workspaceRoot, WORKTREE_ADD_TIMEOUT_MS);
    if (addExisting.exitCode === 0) {
      return { worktreePath: absWorktree, branch: featureBranch };
    }
    // If featureBranch is already checked out in the primary workspace, fall back to detached HEAD at featureBranch
    const addDetached = await execGit(['-c', 'core.longpaths=true', 'worktree', 'add', '--detach', absWorktree, featureBranch], workspaceRoot, WORKTREE_ADD_TIMEOUT_MS);
    if (addDetached.exitCode !== 0) {
      throw new Error(`Failed to create git worktree for "${featureBranch}": ${addDetached.stderr || addDetached.stdout}`);
    }
    return { worktreePath: absWorktree, branch: featureBranch };
  }

  const createRes = await execGit(['-c', 'core.longpaths=true', 'worktree', 'add', '-b', featureBranch, absWorktree, baseRef], workspaceRoot, WORKTREE_ADD_TIMEOUT_MS);
  if (createRes.exitCode !== 0) {
    throw new Error(`Failed to create git worktree "${featureBranch}" at "${absWorktree}": ${createRes.stderr || createRes.stdout}`);
  }
  return { worktreePath: absWorktree, branch: featureBranch };
}

export async function getGitDiff(
  workspaceRoot: string,
  baseBranch?: string,
  options?: { statOnly?: boolean; filePath?: string }
): Promise<string> {
  const status = await execGit(['status', '--short'], workspaceRoot);
  const pathSuffix = options?.filePath ? ['--', options.filePath] : [];
  const statFlag = options?.statOnly ? ['--stat'] : [];
  const diffArgs = baseBranch
    ? ['diff', ...statFlag, `${baseBranch}...HEAD`, ...pathSuffix]
    : ['diff', ...statFlag, ...pathSuffix];
  const unstaged = await execGit(['diff', ...statFlag, ...pathSuffix], workspaceRoot);
  const staged = await execGit(['diff', '--cached', ...statFlag, ...pathSuffix], workspaceRoot);
  const branchDiff = baseBranch ? await execGit(diffArgs, workspaceRoot) : { stdout: '' };

  const combined = [
    '=== GIT STATUS ===',
    status.stdout.trim() || '(clean)',
    '',
    '=== WORKING TREE DIFF ===',
    unstaged.stdout.trim() || '(none)',
    '',
    '=== STAGED DIFF ===',
    staged.stdout.trim() || '(none)',
    baseBranch ? `\n=== COMMITTED DIFF vs ${baseBranch} ===\n${branchDiff.stdout.trim() || '(none)'}` : '',
  ].join('\n');

  const MAX_GIT_DIFF_CHARS = 16_000;
  if (combined.length <= MAX_GIT_DIFF_CHARS) {
    return combined;
  }
  return `${combined.slice(0, MAX_GIT_DIFF_CHARS)}\n... [truncated at ${MAX_GIT_DIFF_CHARS} chars; pass statOnly=true or filePath to inspect specific files]`;
}

export async function commitBranchChanges(
  workspaceRoot: string,
  commitMessage: string,
  filesToStage: string[] = ['force-app']
): Promise<{ committed: boolean; sha?: string; message: string }> {
  if (!(await isGitRepo(workspaceRoot))) {
    return { committed: false, message: 'Workspace is not a git repository; skipped checkpoint commit.' };
  }
  const stageTargets = filesToStage.length > 0 ? filesToStage : ['force-app'];
  const addRes = await execGit(['add', '--', ...stageTargets], workspaceRoot);
  if (addRes.exitCode !== 0) {
    return { committed: false, message: `git add failed: ${addRes.stderr || addRes.stdout}` };
  }

  const diffCheck = await execGit(['diff', '--cached', '--quiet'], workspaceRoot);
  if (diffCheck.exitCode === 0) {
    return { committed: false, message: 'No staged changes to commit.' };
  }

  const commitRes = await execGit(['commit', '-m', commitMessage], workspaceRoot);
  if (commitRes.exitCode !== 0) {
    return { committed: false, message: `git commit failed: ${commitRes.stderr || commitRes.stdout}` };
  }

  const shaRes = await execGit(['rev-parse', '--short', 'HEAD'], workspaceRoot);
  const sha = shaRes.exitCode === 0 ? shaRes.stdout.trim() : undefined;
  return {
    committed: true,
    sha,
    message: sha ? `Checkpoint commit ${sha}: ${commitMessage}` : `Checkpoint commit: ${commitMessage}`,
  };
}

export async function commitAndPushBranch(
  workspaceRoot: string,
  branchName: string,
  commitMessage: string,
  filesToStage: string[]
): Promise<GitPushResult> {
  let rawTargets: string[];
  if (filesToStage.length > 0) {
    const expanded = new Set<string>();
    for (const f of filesToStage) {
      const norm = f.replace(/\\/g, '/').replace(/^\/+/, '');
      if (!norm) continue;
      expanded.add(norm);
      if (
        (/\.(cls|trigger|page|component|resource)$/i.test(norm) ||
          /\/lwc\/([A-Za-z0-9_]+)\/\1\.js$/i.test(norm)) &&
        !norm.endsWith('-meta.xml')
      ) {
        expanded.add(`${norm}-meta.xml`);
      }
    }
    rawTargets = Array.from(expanded);
  } else {
    const sfdx = await loadSfdxProjectInfo(workspaceRoot).catch(() => ({ packageDirs: ['force-app'] }));
    rawTargets = sfdx.packageDirs;
  }
  const stageTargets: string[] = [];
  for (const raw of rawTargets) {
    const norm = raw.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!norm) continue;
    const abs = path.resolve(workspaceRoot, norm);
    const existsOnDisk = await fs
      .access(abs)
      .then(() => true)
      .catch(() => false);
    if (existsOnDisk) {
      stageTargets.push(norm);
    } else {
      // Include if tracked in Git (e.g. a deleted file)
      const tracked = await execGit(['ls-files', '--error-unmatch', '--', norm], workspaceRoot);
      if (tracked.exitCode === 0) {
        stageTargets.push(norm);
      }
    }
  }

  if (stageTargets.length > 0) {
    const addRes = await execGit(['add', '--', ...stageTargets], workspaceRoot);
    if (addRes.exitCode !== 0) {
      throw new Error(`git add failed: ${addRes.stderr || addRes.stdout}`);
    }
  }

  const diffCheck = await execGit(['diff', '--cached', '--quiet'], workspaceRoot);
  let committed = false;
  if (diffCheck.exitCode !== 0) {
    const commitRes = await execGit(['commit', '-m', commitMessage], workspaceRoot);
    if (commitRes.exitCode !== 0) {
      throw new Error(`git commit failed: ${commitRes.stderr || commitRes.stdout}`);
    }
    committed = true;
  }

  const remoteRes = await execGit(['remote'], workspaceRoot);
  const remotes = remoteRes.stdout
    .split(/\r?\n/)
    .map((r) => r.trim())
    .filter(Boolean);

  if (!remotes.includes('origin')) {
    return {
      committed,
      pushed: false,
      branch: branchName,
      message: 'Changes committed locally; skipped push because no "origin" remote is configured.',
    };
  }

  const currentBranch = await getCurrentBranch(workspaceRoot);
  const pushRefspec =
    !currentBranch || currentBranch === 'HEAD' || currentBranch !== branchName
      ? `HEAD:refs/heads/${branchName}`
      : branchName;

  const pushRes = await execGit(['push', '-u', 'origin', pushRefspec], workspaceRoot, 120_000);
  if (pushRes.exitCode !== 0) {
    return {
      committed,
      pushed: false,
      branch: branchName,
      message: `Committed locally on "${branchName}", but git push failed: ${pushRes.stderr || pushRes.stdout}`,
    };
  }

  return {
    committed,
    pushed: true,
    branch: branchName,
    message: `Committed and pushed branch "${branchName}" to origin.`,
  };
}

export async function getChangedFilesBetweenBranches(
  workspaceRoot: string,
  baseBranch?: string,
  options?: { diffFilter?: string }
): Promise<string[]> {
  let baseRef = baseBranch;
  if (baseBranch) {
    const localBase = await execGit(['rev-parse', '--verify', `refs/heads/${baseBranch}`], workspaceRoot);
    if (localBase.exitCode !== 0) {
      const remoteBase = await execGit(['rev-parse', '--verify', `refs/remotes/origin/${baseBranch}`], workspaceRoot);
      if (remoteBase.exitCode === 0) {
        baseRef = `origin/${baseBranch}`;
      } else {
        baseRef = undefined;
      }
    }
  }

  if (!baseRef) {
    return [];
  }

  const diffArgs = ['diff', '--name-only'];
  if (options?.diffFilter) {
    diffArgs.push(`--diff-filter=${options.diffFilter}`);
  }
  diffArgs.push(`${baseRef}...HEAD`);
  const diffRes = await execGit(diffArgs, workspaceRoot);
  if (diffRes.exitCode !== 0) {
    return [];
  }

  return diffRes.stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
}

export async function getDeletedFilesBetweenBranches(
  workspaceRoot: string,
  baseBranch?: string
): Promise<string[]> {
  return getChangedFilesBetweenBranches(workspaceRoot, baseBranch, { diffFilter: 'D' });
}

export function buildComparePrUrl(
  remoteUrl: string,
  baseBranch: string | undefined,
  headBranch: string
): string | undefined {
  const trimmed = remoteUrl.trim().replace(/\.git$/, '');
  if (!trimmed) {
    return undefined;
  }

  let webUrl: string | undefined;
  const sshMatch = trimmed.match(/^git@([^:]+):(.+)$/);
  if (sshMatch) {
    webUrl = `https://${sshMatch[1]}/${sshMatch[2]}`;
  } else if (trimmed.startsWith('https://') || trimmed.startsWith('http://')) {
    webUrl = trimmed;
  }
  if (!webUrl) {
    return undefined;
  }

  if (webUrl.includes('github.com')) {
    if (baseBranch && baseBranch !== headBranch) {
      return `${webUrl}/compare/${encodeURIComponent(baseBranch)}...${encodeURIComponent(headBranch)}?expand=1`;
    }
    return `${webUrl}/pull/new/${encodeURIComponent(headBranch)}`;
  }

  if (webUrl.includes('gitlab')) {
    return `${webUrl}/-/merge_requests/new?merge_request[source_branch]=${encodeURIComponent(headBranch)}`;
  }

  return undefined;
}

export async function createOrGetPullRequest(
  workspaceRoot: string,
  options: {
    headBranch: string;
    baseBranch?: string;
    title: string;
    body: string;
    draft?: boolean;
  }
): Promise<PullRequestResult> {
  const remoteRes = await execGit(['remote', 'get-url', 'origin'], workspaceRoot);
  const compareUrl =
    remoteRes.exitCode === 0
      ? buildComparePrUrl(remoteRes.stdout, options.baseBranch, options.headBranch)
      : undefined;

  const existing = await execGh(
    ['pr', 'view', options.headBranch, '--json', 'url', '--jq', '.url'],
    workspaceRoot
  );
  if (existing.exitCode === 0) {
    const url = existing.stdout.trim();
    if (url.startsWith('http')) {
      return {
        created: false,
        url,
        compareUrl,
        message: `Existing Pull Request: ${url}`,
      };
    }
  }

  const args = ['pr', 'create', '--head', options.headBranch, '--title', options.title, '--body', options.body];
  if (options.draft) {
    args.push('--draft');
  }
  if (options.baseBranch && options.baseBranch !== options.headBranch) {
    args.push('--base', options.baseBranch);
  }

  const createRes = await execGh(args, workspaceRoot);
  if (createRes.exitCode === 0) {
    const lines = createRes.stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const url = [...lines].reverse().find((l) => /^https?:\/\//.test(l));
    return {
      created: true,
      url,
      compareUrl,
      message: url ? `Created Pull Request: ${url}` : 'Created Pull Request.',
    };
  }

  const errMsg = (createRes.stderr || createRes.stdout || 'gh pr create failed').trim();
  return {
    created: false,
    compareUrl,
    message: compareUrl
      ? `Could not auto-create PR via gh (${errMsg}). Open PR manually: ${compareUrl}`
      : `Could not auto-create PR via gh (${errMsg}).`,
  };
}

export async function fetchPullRequestFeedback(
  workspaceRoot: string,
  prTarget: string
): Promise<{ prNumber?: number; comments: PullRequestComment[]; error?: string }> {
  const viewRes = await execGh(
    ['pr', 'view', prTarget, '--json', 'number,comments,reviews'],
    workspaceRoot
  );
  if (viewRes.exitCode !== 0) {
    return {
      comments: [],
      error: (viewRes.stderr || viewRes.stdout || 'Failed to query PR via gh CLI').trim(),
    };
  }

  const comments: PullRequestComment[] = [];
  let prNumber: number | undefined;

  try {
    const parsed = JSON.parse(viewRes.stdout) as {
      number?: number;
      comments?: Array<{ author?: { login?: string }; body?: string; createdAt?: string }>;
      reviews?: Array<{ author?: { login?: string }; body?: string; state?: string; submittedAt?: string }>;
    };
    prNumber = typeof parsed.number === 'number' ? parsed.number : undefined;

    for (const c of parsed.comments ?? []) {
      const rawBody = (c.body ?? '').trim();
      if (!rawBody) continue;
      const author = c.author?.login ?? 'reviewer';
      const guarded = wrapUntrustedExternalContent(rawBody, {
        source: 'github_pr_comment',
        label: `@${author}`,
      });
      comments.push({
        author,
        body: guarded.wrapped,
        rawBody,
        suspicious: guarded.suspicious,
        createdAt: c.createdAt,
      });
    }

    for (const r of parsed.reviews ?? []) {
      const rawText = (r.body ?? '').trim();
      if (!rawText) continue;
      const rawBody = r.state ? `[${r.state}] ${rawText}` : rawText;
      const author = r.author?.login ?? 'reviewer';
      const guarded = wrapUntrustedExternalContent(rawBody, {
        source: 'github_pr_review',
        label: `@${author}`,
      });
      comments.push({
        author,
        body: guarded.wrapped,
        rawBody,
        suspicious: guarded.suspicious,
        createdAt: r.submittedAt,
      });
    }
  } catch {
    return { comments: [], error: 'Failed to parse gh pr view JSON output.' };
  }

  if (prNumber) {
    const repoMatch = /^https?:\/\/[^/]+\/([^/]+\/[^/]+)\/pull\/\d+/i.exec(prTarget.trim());
    const repoSlug = repoMatch ? repoMatch[1] : '{owner}/{repo}';
    const inlineRes = await execGh(
      ['api', '--paginate', `repos/${repoSlug}/pulls/${prNumber}/comments`],
      workspaceRoot
    );
    if (inlineRes.exitCode === 0 && inlineRes.stdout.trim()) {
      try {
        const inlineItems = JSON.parse(inlineRes.stdout) as Array<{
          user?: { login?: string };
          body?: string;
          path?: string;
          line?: number;
          original_line?: number;
          created_at?: string;
        }>;
        for (const item of inlineItems) {
          const rawBody = (item.body ?? '').trim();
          if (!rawBody) continue;
          const author = item.user?.login ?? 'reviewer';
          const guarded = wrapUntrustedExternalContent(rawBody, {
            source: 'github_pr_inline_comment',
            label: `@${author}`,
          });
          comments.push({
            author,
            body: guarded.wrapped,
            rawBody,
            suspicious: guarded.suspicious,
            path: item.path,
            line: item.line ?? item.original_line,
            createdAt: item.created_at,
          });
        }
      } catch {
        // Ignore malformed inline comment JSON
      }
    }
  }

  return { prNumber, comments };
}

export function createGitInspectTool(workspaceRoot: string): ToolDefinition {
  return {
    name: 'git_inspect',
    description: 'Inspect current Git branch, available local branches, and working tree status.',
    inputSchema: { type: 'object', properties: {} },
    execute: async () => {
      const repo = await isGitRepo(workspaceRoot);
      if (!repo) {
        return { isGitRepo: false };
      }
      const [currentBranch, branches, statusRes] = await Promise.all([
        getCurrentBranch(workspaceRoot),
        listGitBranches(workspaceRoot),
        execGit(['status', '--short'], workspaceRoot),
      ]);
      return {
        isGitRepo: true,
        currentBranch,
        branches,
        status: statusRes.stdout.trim(),
      };
    },
  };
}

const GitDiffInputSchema = z.object({
  baseBranch: z.string().optional(),
  statOnly: z.boolean().optional(),
  filePath: z.string().optional(),
});

export function createGitDiffTool(workspaceRoot: string, defaultBaseBranch?: string): ToolDefinition {
  return {
    name: 'git_diff',
    description:
      'Inspect Git status and diffs for modified/added files during code review. Supports statOnly=true or filePath filtering to save tokens.',
    inputSchema: toSchemaJson(GitDiffInputSchema),
    execute: async (rawArgs) => {
      const { baseBranch, statOnly, filePath } = GitDiffInputSchema.parse(rawArgs ?? {});
      const repo = await isGitRepo(workspaceRoot);
      if (!repo) {
        return 'Workspace is not a Git repository; inspect files directly with read_project_file.';
      }
      return await getGitDiff(workspaceRoot, baseBranch ?? defaultBaseBranch, { statOnly, filePath });
    },
  };
}
