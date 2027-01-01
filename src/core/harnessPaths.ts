import * as crypto from 'node:crypto';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * Returns the user-local root directory where the harness stores all generated
 * configurations, specs, reports, job queues, checkpoints, and worker state so
 * target repositories remain clean.
 *
 * Defaults to `~/.billes-agent-harness` (overridable via `BILLES_HARNESS_HOME`).
 */
export function getHarnessUserHomeDir(): string {
  const envHome = process.env.BILLES_HARNESS_HOME?.trim();
  if (envHome) {
    return path.resolve(envHome);
  }
  return path.join(os.homedir(), '.billes-agent-harness');
}

/**
 * Computes a deterministic, filesystem-safe key for a workspace root path.
 */
export function getProjectStorageKey(workspaceRoot: string): string {
  const resolved = path.resolve(workspaceRoot);
  const base =
    path
      .basename(resolved)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'project';
  const hash = crypto.createHash('sha1').update(resolved).digest('hex').slice(0, 8);
  return `${base}-${hash}`;
}

/**
 * Returns the user-local per-project data directory (or a subpath inside it)
 * under `~/.billes-agent-harness/projects/<project-key>/...`.
 */
export function getProjectDataDir(workspaceRoot: string, ...subpaths: string[]): string {
  return path.join(
    getHarnessUserHomeDir(),
    'projects',
    getProjectStorageKey(workspaceRoot),
    ...subpaths
  );
}

/**
 * Returns the legacy in-repo `.harness/...` path for read-only backwards-compatibility
 * fallback when loading pre-existing project files.
 */
export function getLegacyRepoHarnessDir(workspaceRoot: string, ...subpaths: string[]): string {
  return path.join(path.resolve(workspaceRoot), '.harness', ...subpaths);
}
