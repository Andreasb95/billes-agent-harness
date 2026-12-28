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
 * Resolves an .agent/ file path, preferring the harness's bundled .agent/ directory
 * and falling back to a workspace-local .agent/ file only if not present in the harness.
 */
export async function resolveAgentFile(workspaceRoot: string, ...subPaths: string[]): Promise<string> {
  const harnessCandidate = path.join(getHarnessRoot(), '.agent', ...subPaths);
  try {
    await fs.access(harnessCandidate);
    return harnessCandidate;
  } catch {
    const workspaceCandidate = path.join(workspaceRoot, '.agent', ...subPaths);
    try {
      await fs.access(workspaceCandidate);
      return workspaceCandidate;
    } catch {
      return harnessCandidate;
    }
  }
}

/**
 * Returns ordered .agent/<subDir> directories (bundled harness root first, then workspace fallback),
 * deduplicated when running inside the harness repository itself.
 */
export function getAgentSearchDirs(workspaceRoot: string, subDir: string): string[] {
  const harnessDir = path.resolve(getHarnessRoot(), '.agent', subDir);
  const workspaceDir = path.resolve(workspaceRoot, '.agent', subDir);
  return harnessDir === workspaceDir ? [harnessDir] : [harnessDir, workspaceDir];
}
