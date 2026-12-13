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
 * Resolves an .agent/ file path, preferring a workspace-local override if present,
 * and falling back to the harness's bundled .agent/ directory.
 */
export async function resolveAgentFile(workspaceRoot: string, ...subPaths: string[]): Promise<string> {
  const workspaceCandidate = path.join(workspaceRoot, '.agent', ...subPaths);
  try {
    await fs.access(workspaceCandidate);
    return workspaceCandidate;
  } catch {
    return path.join(getHarnessRoot(), '.agent', ...subPaths);
  }
}

/**
 * Returns ordered .agent/<subDir> directories (workspace override first, then bundled harness root),
 * deduplicated when running inside the harness repository itself.
 */
export function getAgentSearchDirs(workspaceRoot: string, subDir: string): string[] {
  const workspaceDir = path.resolve(workspaceRoot, '.agent', subDir);
  const harnessDir = path.resolve(getHarnessRoot(), '.agent', subDir);
  return workspaceDir === harnessDir ? [workspaceDir] : [workspaceDir, harnessDir];
}
