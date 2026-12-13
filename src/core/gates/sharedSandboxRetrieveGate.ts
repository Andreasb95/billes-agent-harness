import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { execSf } from '../../utils/processRunner';

export interface SharedSandboxRetrieveResult {
  retrieved: string[];
  skippedNewOrMissing: string[];
  warnings: string[];
}

/**
 * Retrieves pre-existing metadata files from a shared development sandbox before any developer modifies them.
 * Files that do not yet exist locally or in the org are recorded gracefully without aborting new feature work.
 */
export async function retrieveExistingFilesFromSharedSandbox(
  workspaceRoot: string,
  targetOrg: string,
  candidateFiles: string[],
  retrievedFilesTracker: Set<string>
): Promise<SharedSandboxRetrieveResult> {
  const uniqueFiles = Array.from(new Set(candidateFiles.map((f) => f.replace(/\\/g, '/')))).filter(
    (f) => !f.endsWith('-meta.xml')
  );

  const retrieved: string[] = [];
  const skippedNewOrMissing: string[] = [];
  const warnings: string[] = [];

  for (const relFile of uniqueFiles) {
    const fullPath = path.resolve(workspaceRoot, relFile);
    let existsLocally = false;
    try {
      await fs.access(fullPath);
      existsLocally = true;
    } catch {
      existsLocally = false;
    }

    if (!existsLocally) {
      // Attempt retrieve anyway in case the file exists in the shared sandbox but not locally yet
      const res = await execSf(
        ['project', 'retrieve', 'start', '--source-dir', relFile, '--target-org', targetOrg, '--json'],
        workspaceRoot,
        120_000
      );
      if (res.exitCode === 0) {
        retrieved.push(relFile);
        retrievedFilesTracker.add(relFile);
        retrievedFilesTracker.add(`${relFile}-meta.xml`);
      } else {
        skippedNewOrMissing.push(relFile);
      }
      continue;
    }

    const res = await execSf(
      ['project', 'retrieve', 'start', '--source-dir', relFile, '--target-org', targetOrg, '--json'],
      workspaceRoot,
      120_000
    );

    if (res.exitCode === 0) {
      retrieved.push(relFile);
      retrievedFilesTracker.add(relFile);
      retrievedFilesTracker.add(`${relFile}-meta.xml`);
    } else {
      warnings.push(`Could not retrieve "${relFile}" from "${targetOrg}": ${res.stderr || res.stdout.slice(0, 300)}`);
      skippedNewOrMissing.push(relFile);
    }
  }

  return { retrieved, skippedNewOrMissing, warnings };
}
