import { z } from 'zod';
import { ToolDefinition } from '../core/hostAdapter';
import { execGh, execGit, toSchemaJson } from '../utils/processRunner';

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
  path?: string;
  line?: number;
  createdAt?: string;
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
  const stageTargets = filesToStage.length > 0 ? filesToStage : ['force-app'];
  const addRes = await execGit(['add', '--', ...stageTargets], workspaceRoot);
  if (addRes.exitCode !== 0) {
    throw new Error(`git add failed: ${addRes.stderr || addRes.stdout}`);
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

  const pushRes = await execGit(['push', '-u', 'origin', branchName], workspaceRoot, 120_000);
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
  headBranch: string
): Promise<{ prNumber?: number; comments: PullRequestComment[]; error?: string }> {
  const viewRes = await execGh(
    ['pr', 'view', headBranch, '--json', 'number,comments,reviews'],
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
      const body = (c.body ?? '').trim();
      if (!body) continue;
      comments.push({
        author: c.author?.login ?? 'reviewer',
        body,
        createdAt: c.createdAt,
      });
    }

    for (const r of parsed.reviews ?? []) {
      const body = (r.body ?? '').trim();
      if (!body) continue;
      comments.push({
        author: r.author?.login ?? 'reviewer',
        body: r.state ? `[${r.state}] ${body}` : body,
        createdAt: r.submittedAt,
      });
    }
  } catch {
    return { comments: [], error: 'Failed to parse gh pr view JSON output.' };
  }

  if (prNumber) {
    const inlineRes = await execGh(
      ['api', `repos/{owner}/{repo}/pulls/${prNumber}/comments`],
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
          const body = (item.body ?? '').trim();
          if (!body) continue;
          comments.push({
            author: item.user?.login ?? 'reviewer',
            body,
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
