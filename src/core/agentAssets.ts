import * as fs from 'node:fs/promises';
import * as path from 'node:path';

/**
 * Returns the root directory of the SDD harness installation (parent of dist/ or src/).
 */
export function getHarnessRoot(): string {
  const dirName = path.basename(__dirname);
  if (dirName === 'dist') {
    return path.resolve(__dirname, '..');
  }
  // When running unbundled TypeScript from src/core/
  return path.resolve(__dirname, '..', '..');
}

/**
 * Returns the writable .agent/ directory for learned skills and role prompt updates
 * inside the harness's own repository (overridable via `BILLES_AGENT_ROOT` for tests).
 */
export function getWritableAgentRoot(): string {
  const envRoot = process.env.BILLES_AGENT_ROOT?.trim();
  if (envRoot) {
    return path.resolve(envRoot);
  }
  return path.join(getHarnessRoot(), '.agent');
}

/**
 * Resolves an .agent/ file path, preferring the writable/harness .agent/ directory
 * and falling back to a workspace-local .agent/ file only if not present in the harness.
 */
export async function resolveAgentFile(workspaceRoot: string, ...subPaths: string[]): Promise<string> {
  const writableCandidate = path.join(getWritableAgentRoot(), ...subPaths);
  const harnessCandidate = path.join(getHarnessRoot(), '.agent', ...subPaths);
  const workspaceCandidate = path.join(workspaceRoot, '.agent', ...subPaths);
  for (const candidate of [writableCandidate, harnessCandidate, workspaceCandidate]) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // Try next candidate
    }
  }
  return harnessCandidate;
}

/**
 * Returns ordered .agent/<subDir> directories (writable/harness root first, then workspace fallback),
 * deduplicated.
 */
export function getAgentSearchDirs(workspaceRoot: string, subDir: string): string[] {
  const writableDir = path.resolve(getWritableAgentRoot(), subDir);
  const harnessDir = path.resolve(getHarnessRoot(), '.agent', subDir);
  const workspaceDir = path.resolve(workspaceRoot, '.agent', subDir);
  return Array.from(new Set([writableDir, harnessDir, workspaceDir]));
}
