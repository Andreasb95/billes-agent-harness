import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { execSf } from '../../utils/processRunner';
import { inferMetadataComponentSpec, resolveSourceDirsOrManifestArgs } from '../../utils/sfdxProject';

export { inferMetadataComponentSpec };

export interface SharedSandboxRetrieveResult {
  retrieved: string[];
  driftedFiles: string[];
  skippedNewOrMissing: string[];
  warnings: string[];
}

async function hashFileIfPresent(fullPath: string): Promise<string | undefined> {
  try {
    const buf = await fs.readFile(fullPath);
    return crypto.createHash('sha256').update(buf).digest('hex');
  } catch {
    return undefined;
  }
}

function isFatalOrgAuthError(output: string): boolean {
  return /NamedOrgNotFound|NoAuthInfoFound|RefreshTokenAuthError|INVALID_SESSION_ID|Expired access\/refresh token/i.test(
    output
  );
}

const COMPANION_META_REGEX = /\.(cls|trigger|resource|page|component|js)-meta\.xml$/i;

export function filterCompanionMetaFiles(candidateFiles: string[]): string[] {
  return Array.from(new Set(candidateFiles.map((f) => f.replace(/\\/g, '/')))).filter(
    (f) => !COMPANION_META_REGEX.test(f)
  );
}

function markRetrievedWithCompanion(relFile: string, tracker: Set<string>): void {
  tracker.add(relFile);
  if (/\.(cls|trigger|resource|page|component)$/i.test(relFile) || /\/lwc\/([A-Za-z0-9_]+)\/\1\.js$/i.test(relFile)) {
    tracker.add(`${relFile}-meta.xml`);
  }
}

/**
 * Retrieves pre-existing metadata files from a shared development sandbox before any developer modifies them.
 * Batches existing files into a single `sf project retrieve start` invocation (with chunked fallback)
 * and detects org drift by comparing pre/post file hashes.
 */
export async function retrieveExistingFilesFromSharedSandbox(
  workspaceRoot: string,
  targetOrg: string,
  candidateFiles: string[],
  retrievedFilesTracker: Set<string>
): Promise<SharedSandboxRetrieveResult> {
  const uniqueFiles = filterCompanionMetaFiles(candidateFiles);

  const retrieved: string[] = [];
  const driftedFiles: string[] = [];
  const skippedNewOrMissing: string[] = [];
  const warnings: string[] = [];

  const existingLocalFiles: string[] = [];
  const missingLocalFiles: string[] = [];
  const beforeHashes = new Map<string, string>();

  const FS_BATCH_SIZE = 32;
  for (let i = 0; i < uniqueFiles.length; i += FS_BATCH_SIZE) {
    const batch = uniqueFiles.slice(i, i + FS_BATCH_SIZE);
    const hashes = await Promise.all(
      batch.map((relFile) => hashFileIfPresent(path.resolve(workspaceRoot, relFile)))
    );
    for (let j = 0; j < batch.length; j += 1) {
      const relFile = batch[j];
      const hash = hashes[j];
      if (hash !== undefined) {
        existingLocalFiles.push(relFile);
        beforeHashes.set(relFile, hash);
      } else {
        missingLocalFiles.push(relFile);
      }
    }
  }

  // 1. Batch-retrieve all locally existing planned files in a single Salesforce CLI call
  if (existingLocalFiles.length > 0) {
    const resolvedArgs = await resolveSourceDirsOrManifestArgs(workspaceRoot, existingLocalFiles);
    const batchArgs = ['project', 'retrieve', 'start', ...resolvedArgs.args, '--target-org', targetOrg, '--json'];

    let batchRes;
    try {
      batchRes = await execSf(batchArgs, workspaceRoot, 180_000);
    } finally {
      await resolvedArgs.cleanup();
    }
    const combinedOut = `${batchRes.stdout}\n${batchRes.stderr}`;
    if (batchRes.exitCode !== 0 && isFatalOrgAuthError(combinedOut)) {
      throw new Error(
        `Shared sandbox retrieve failed due to Salesforce org authentication error on "${targetOrg}": ${batchRes.stderr || batchRes.stdout.slice(0, 400)}`
      );
    }

    if (batchRes.exitCode === 0) {
      for (const rel of existingLocalFiles) {
        retrieved.push(rel);
        markRetrievedWithCompanion(rel, retrievedFilesTracker);
      }
    } else {
      // Binary-split / chunked fallback so 1 missing file doesn't force N sequential CLI calls
      const retrieveRecursive = async (chunk: string[]): Promise<void> => {
        if (chunk.length === 0) return;
        const args = ['project', 'retrieve', 'start'];
        for (const rel of chunk) {
          args.push('--source-dir', rel);
        }
        args.push('--target-org', targetOrg, '--json');
        const res = await execSf(args, workspaceRoot, 120_000);
        if (res.exitCode === 0) {
          for (const rel of chunk) {
            retrieved.push(rel);
            markRetrievedWithCompanion(rel, retrievedFilesTracker);
          }
          return;
        }
        if (chunk.length === 1) {
          const rel = chunk[0];
          warnings.push(
            `Could not retrieve "${rel}" from "${targetOrg}": ${(res.stderr || res.stdout).slice(0, 260)}`
          );
          skippedNewOrMissing.push(rel);
          return;
        }
        const mid = Math.ceil(chunk.length / 2);
        await retrieveRecursive(chunk.slice(0, mid));
        await retrieveRecursive(chunk.slice(mid));
      };

      const INITIAL_CHUNK = 10;
      for (let i = 0; i < existingLocalFiles.length; i += INITIAL_CHUNK) {
        await retrieveRecursive(existingLocalFiles.slice(i, i + INITIAL_CHUNK));
      }
    }
  }

  // 2. Single batch metadata probe for files not yet on local disk (in case a teammate already created them in the sandbox)
  if (missingLocalFiles.length > 0) {
    const specs = new Map<string, string[]>();
    for (const rel of missingLocalFiles) {
      const spec = inferMetadataComponentSpec(rel);
      if (spec) {
        specs.set(spec, [...(specs.get(spec) ?? []), rel]);
      } else {
        skippedNewOrMissing.push(rel);
      }
    }

    if (specs.size > 0) {
      const metaArgs = ['project', 'retrieve', 'start'];
      for (const spec of specs.keys()) {
        metaArgs.push('--metadata', spec);
      }
      metaArgs.push('--target-org', targetOrg, '--json');
      await execSf(metaArgs, workspaceRoot, 120_000);

      const probedFiles = Array.from(specs.values()).flat();
      for (let i = 0; i < probedFiles.length; i += FS_BATCH_SIZE) {
        const batch = probedFiles.slice(i, i + FS_BATCH_SIZE);
        const afterHashes = await Promise.all(
          batch.map((rel) => hashFileIfPresent(path.resolve(workspaceRoot, rel)))
        );
        for (let j = 0; j < batch.length; j += 1) {
          const rel = batch[j];
          if (afterHashes[j] !== undefined) {
            retrieved.push(rel);
            driftedFiles.push(rel);
            markRetrievedWithCompanion(rel, retrievedFilesTracker);
          } else {
            skippedNewOrMissing.push(rel);
          }
        }
      }
    }
  }

  // 3. Detect org drift on locally existing files
  for (let i = 0; i < existingLocalFiles.length; i += FS_BATCH_SIZE) {
    const batch = existingLocalFiles.slice(i, i + FS_BATCH_SIZE);
    const nextHashes = await Promise.all(
      batch.map((rel) => hashFileIfPresent(path.resolve(workspaceRoot, rel)))
    );
    for (let j = 0; j < batch.length; j += 1) {
      const rel = batch[j];
      const prev = beforeHashes.get(rel);
      const next = nextHashes[j];
      if (prev && next && prev !== next) {
        driftedFiles.push(rel);
      }
    }
  }

  return { retrieved, driftedFiles, skippedNewOrMissing, warnings };
}
