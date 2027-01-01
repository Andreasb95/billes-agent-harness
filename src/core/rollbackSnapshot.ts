import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { execSf, execSfDeploy } from '../utils/processRunner';
import {
  buildPackageXmlFromSpecs,
  inferMetadataComponentSpec,
  loadSfdxProjectInfo,
  resolveSourceDirsOrManifestArgs,
} from '../utils/sfdxProject';
import { assertNotProductionOrg } from '../tools/sfOrgUtils';
import { getSpecsDir } from './specStore';

export interface RollbackFileEntry {
  relPath: string;
  sha256: string | null;
  existedBefore: boolean;
}

export interface RollbackManifest {
  version: 1;
  runId: string;
  targetOrg: string;
  createdAt: string;
  files: RollbackFileEntry[];
}

export interface SandboxConflictCheckResult {
  hasConflicts: boolean;
  conflictedFiles: string[];
  checkedFiles: string[];
  warnings: string[];
}

export function getRollbackDir(workspaceRoot: string, runId?: string): string {
  const base = path.join(getSpecsDir(workspaceRoot), 'rollback');
  if (!runId) {
    return base;
  }
  return path.join(base, runId.replace(/[^a-zA-Z0-9._-]/g, '_'));
}

async function sha256IfPresent(fullPath: string): Promise<string | null> {
  try {
    const buf = await fs.readFile(fullPath);
    return crypto.createHash('sha256').update(buf).digest('hex');
  } catch {
    return null;
  }
}

function expandWithCompanionMeta(files: string[]): string[] {
  const set = new Set<string>();
  for (const raw of files) {
    const norm = raw.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!norm || norm.includes('..') || path.isAbsolute(raw)) {
      continue;
    }
    set.add(norm);
    if (
      (/\.(cls|trigger|page|component|resource)$/i.test(norm) ||
        /\/lwc\/([A-Za-z0-9_]+)\/\1\.js$/i.test(norm)) &&
      !norm.endsWith('-meta.xml')
    ) {
      set.add(`${norm}-meta.xml`);
    }
  }
  return Array.from(set).sort();
}

/**
 * Saves a pre-deploy metadata snapshot to `.harness/rollback/<run-id>/` so a shared sandbox
 * deployment can be reversed if something breaks unexpectedly.
 */
export async function createRollbackSnapshot(
  workspaceRoot: string,
  runId: string,
  targetOrg: string,
  files: string[]
): Promise<RollbackManifest> {
  const rollbackDir = getRollbackDir(workspaceRoot, runId);
  const filesDir = path.join(rollbackDir, 'files');
  await fs.mkdir(filesDir, { recursive: true });

  const FS_BATCH_SIZE = 32;
  const expanded = expandWithCompanionMeta(files);
  const entries: RollbackFileEntry[] = [];

  for (let i = 0; i < expanded.length; i += FS_BATCH_SIZE) {
    const batch = expanded.slice(i, i + FS_BATCH_SIZE);
    const batchEntries = await Promise.all(
      batch.map(async (relPath): Promise<RollbackFileEntry> => {
        const src = path.resolve(workspaceRoot, relPath);
        const sha256 = await sha256IfPresent(src);
        if (sha256 !== null) {
          const dest = path.join(filesDir, relPath);
          await fs.mkdir(path.dirname(dest), { recursive: true });
          await fs.copyFile(src, dest);
        }
        return {
          relPath,
          sha256,
          existedBefore: sha256 !== null,
        };
      })
    );
    entries.push(...batchEntries);
  }

  const manifest: RollbackManifest = {
    version: 1,
    runId,
    targetOrg,
    createdAt: new Date().toISOString(),
    files: entries,
  };

  await fs.writeFile(path.join(rollbackDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf-8');
  return manifest;
}

/**
 * Lists all saved rollback manifests under `.harness/rollback/`.
 */
export async function listRollbackSnapshots(workspaceRoot: string): Promise<RollbackManifest[]> {
  const base = getRollbackDir(workspaceRoot);
  let dirs: string[];
  try {
    dirs = await fs.readdir(base);
  } catch {
    return [];
  }
  const FS_BATCH_SIZE = 32;
  const manifests: RollbackManifest[] = [];
  for (let i = 0; i < dirs.length; i += FS_BATCH_SIZE) {
    const batch = dirs.slice(i, i + FS_BATCH_SIZE);
    const parsed = await Promise.all(
      batch.map(async (d) => {
        try {
          const raw = await fs.readFile(path.join(base, d, 'manifest.json'), 'utf-8');
          return JSON.parse(raw) as RollbackManifest;
        } catch {
          // Skip incomplete directories
          return undefined;
        }
      })
    );
    for (const m of parsed) {
      if (m) {
        manifests.push(m);
      }
    }
  }
  return manifests.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/**
 * Performs a fast SHA-256 re-check against `targetOrg` in a temporary retrieve directory
 * to detect if another developer modified any of `files` since the initial sandbox sync.
 */
export async function checkSharedSandboxConflicts(
  workspaceRoot: string,
  targetOrg: string,
  files: string[],
  baselineHashes: Record<string, string>
): Promise<SandboxConflictCheckResult> {
  const checkedFiles = Object.keys(baselineHashes);
  if (checkedFiles.length === 0 || files.length === 0) {
    return { hasConflicts: false, conflictedFiles: [], checkedFiles: [], warnings: [] };
  }

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-conflict-check-'));
  try {
    // Copy sfdx-project.json into temp dir so `sf project retrieve start` resolves paths
    await fs
      .copyFile(path.join(workspaceRoot, 'sfdx-project.json'), path.join(tmpDir, 'sfdx-project.json'))
      .catch(() => {});

    const FS_BATCH_SIZE = 32;
    for (let i = 0; i < checkedFiles.length; i += FS_BATCH_SIZE) {
      const batch = checkedFiles.slice(i, i + FS_BATCH_SIZE);
      await Promise.all(
        batch.map(async (rel) => {
          const src = path.resolve(workspaceRoot, rel);
          const dst = path.join(tmpDir, rel);
          await fs.mkdir(path.dirname(dst), { recursive: true });
          await fs.copyFile(src, dst).catch(() => {});
        })
      );
    }

    const resolvedArgs = await resolveSourceDirsOrManifestArgs(tmpDir, checkedFiles);
    const args = ['project', 'retrieve', 'start', ...resolvedArgs.args, '--target-org', targetOrg, '--json'];

    let res;
    try {
      res = await execSf(args, tmpDir, 90_000).catch((err) => ({
        exitCode: 1,
        stdout: '',
        stderr: err instanceof Error ? err.message : String(err),
      }));
    } finally {
      await resolvedArgs.cleanup();
    }

    if (res.exitCode !== 0) {
      return {
        hasConflicts: false,
        conflictedFiles: [],
        checkedFiles,
        warnings: [`Could not re-check "${targetOrg}" for conflicts: ${(res.stderr || res.stdout).slice(0, 200)}`],
      };
    }

    const conflictedFiles: string[] = [];
    for (let i = 0; i < checkedFiles.length; i += FS_BATCH_SIZE) {
      const batch = checkedFiles.slice(i, i + FS_BATCH_SIZE);
      const hashes = await Promise.all(
        batch.map((rel) => sha256IfPresent(path.join(tmpDir, rel)))
      );
      for (let j = 0; j < batch.length; j += 1) {
        const rel = batch[j];
        const currentOrgHash = hashes[j];
        if (currentOrgHash && baselineHashes[rel] && currentOrgHash !== baselineHashes[rel]) {
          conflictedFiles.push(rel);
        }
      }
    }

    return {
      hasConflicts: conflictedFiles.length > 0,
      conflictedFiles,
      checkedFiles,
      warnings: [],
    };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Generates and executes (or dry-runs) a reverse-deploy package from `.harness/rollback/<run-id>/`,
 * including `destructiveChangesPost.xml` for newly created components (`existedBefore: false`).
 */
export async function executeRollbackSnapshot(
  workspaceRoot: string,
  runId: string,
  opts?: { targetOrg?: string; dryRun?: boolean }
): Promise<{
  success: boolean;
  targetOrg: string;
  restoredFiles: string[];
  deletedComponents?: string[];
  deployId?: string;
  message: string;
}> {
  const rollbackDir = getRollbackDir(workspaceRoot, runId);
  const raw = await fs.readFile(path.join(rollbackDir, 'manifest.json'), 'utf-8');
  const manifest = JSON.parse(raw) as RollbackManifest;
  const targetOrg = opts?.targetOrg ?? manifest.targetOrg;
  await assertNotProductionOrg(workspaceRoot, targetOrg);

  const restorable = manifest.files.filter((f) => f.existedBefore).map((f) => f.relPath);
  const newlyCreatedSpecs = Array.from(
    new Set(
      manifest.files
        .filter((f) => !f.existedBefore && !/\.(cls|trigger|resource|page|component)-meta\.xml$/i.test(f.relPath))
        .map((f) => inferMetadataComponentSpec(f.relPath))
        .filter((s): s is string => Boolean(s))
    )
  );

  if (restorable.length === 0 && newlyCreatedSpecs.length === 0) {
    return {
      success: false,
      targetOrg,
      restoredFiles: [],
      message: `Rollback snapshot "${runId}" contains no pre-existing or destructible components to reverse-deploy.`,
    };
  }

  const filesDir = path.join(rollbackDir, 'files');
  await fs.mkdir(filesDir, { recursive: true });
  await fs
    .copyFile(path.join(workspaceRoot, 'sfdx-project.json'), path.join(filesDir, 'sfdx-project.json'))
    .catch(() => {});

  const sfdxInfo = await loadSfdxProjectInfo(workspaceRoot).catch(() => ({ sourceApiVersion: '62.0' }));
  let destructivePath: string | undefined;
  let emptyPackagePath: string | undefined;

  if (newlyCreatedSpecs.length > 0) {
    destructivePath = path.join(rollbackDir, 'destructiveChangesPost.xml');
    await fs.writeFile(
      destructivePath,
      buildPackageXmlFromSpecs(newlyCreatedSpecs, sfdxInfo.sourceApiVersion, { omitVersion: true }),
      'utf-8'
    );
  }

  let sourceArgs: { args: string[]; cleanup: () => Promise<void> };
  if (restorable.length > 0) {
    sourceArgs = await resolveSourceDirsOrManifestArgs(filesDir, restorable);
  } else {
    emptyPackagePath = path.join(rollbackDir, 'package.xml');
    await fs.writeFile(emptyPackagePath, buildPackageXmlFromSpecs([], sfdxInfo.sourceApiVersion), 'utf-8');
    sourceArgs = { args: ['--manifest', emptyPackagePath], cleanup: async () => {} };
  }

  const args = [
    'project',
    'deploy',
    opts?.dryRun ? 'validate' : 'start',
    ...sourceArgs.args,
    ...(destructivePath ? ['--post-destructive-changes', destructivePath] : []),
    '--target-org',
    targetOrg,
    '--json',
  ];

  let res;
  try {
    res = await execSfDeploy(args, filesDir, { targetOrg, waitMinutes: 30 });
  } finally {
    await sourceArgs.cleanup();
  }
  let deployId: string | undefined;
  let ok = res.exitCode === 0;
  try {
    const parsed = JSON.parse(res.stdout) as { status?: number; result?: { id?: string; success?: boolean } };
    deployId = parsed.result?.id;
    if (parsed.result?.success || parsed.status === 0) ok = true;
  } catch {
    // Keep exitCode-based ok
  }

  return {
    success: ok,
    targetOrg,
    restoredFiles: restorable,
    ...(newlyCreatedSpecs.length > 0 ? { deletedComponents: newlyCreatedSpecs } : {}),
    deployId,
    message: ok
      ? `${opts?.dryRun ? 'Dry-run validation' : 'Reverse-deploy rollback'} succeeded on "${targetOrg}" (${restorable.length} restored, ${newlyCreatedSpecs.length} deleted).`
      : `Rollback ${opts?.dryRun ? 'validation' : 'deploy'} failed on "${targetOrg}": ${(res.stderr || res.stdout).slice(0, 300)}`,
  };
}
