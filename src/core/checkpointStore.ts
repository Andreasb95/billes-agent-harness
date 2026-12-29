import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { SddRole } from '../config/agentPolicies';
import { getSpecsDir, type SpecSession, type SpecStage } from './specStore';
import type { WorkflowUsageSummary } from './usageTracker';

export interface StepCheckpoint {
  version: 1;
  checkpointId: string;
  specId: string;
  stage: SpecStage;
  role?: SddRole;
  packageId?: string;
  label: string;
  createdAt: string;
  sessionSnapshot: SpecSession;
  /** Map of relative path -> UTF-8 content at checkpoint time (null means file did not exist yet). */
  fileSnapshots: Record<string, string | null>;
  usageSummary?: WorkflowUsageSummary;
}

export interface CheckpointFailureEntry {
  source: 'preflight' | 'test_gate' | 'review_gate';
  code: string;
  message: string;
  files: string[];
  recordedAt?: string;
}

export function getCheckpointsDir(workspaceRoot: string, specId: string): string {
  const safeSpecId = specId.replace(/[^a-zA-Z0-9._-]/g, '_');
  return path.join(getSpecsDir(workspaceRoot), 'checkpoints', safeSpecId);
}

/**
 * Appends structured gate/preflight rejection entries to `.harness/checkpoints/<specId>/failures.json`.
 */
export async function recordCheckpointFailures(
  workspaceRoot: string,
  specId: string,
  entries: CheckpointFailureEntry[]
): Promise<void> {
  if (entries.length === 0) return;
  const dir = getCheckpointsDir(workspaceRoot, specId);
  await fs.mkdir(dir, { recursive: true });
  const failuresPath = path.join(dir, 'failures.json');

  let existing: CheckpointFailureEntry[] = [];
  try {
    const raw = await fs.readFile(failuresPath, 'utf-8');
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      existing = parsed as CheckpointFailureEntry[];
    }
  } catch {
    // No existing failures.json or unreadable; start fresh
  }

  const now = new Date().toISOString();
  const normalized = entries.map((e) => ({
    source: e.source,
    code: e.code,
    message: e.message,
    files: Array.from(new Set(e.files.map((f) => f.replace(/\\/g, '/')))),
    recordedAt: e.recordedAt ?? now,
  }));

  await fs.writeFile(failuresPath, JSON.stringify([...existing, ...normalized], null, 2), 'utf-8');
}

/**
 * Loads previously recorded checkpoint failures for a spec (empty array if none).
 */
export async function loadCheckpointFailures(
  workspaceRoot: string,
  specId: string
): Promise<CheckpointFailureEntry[]> {
  const failuresPath = path.join(getCheckpointsDir(workspaceRoot, specId), 'failures.json');
  try {
    const raw = await fs.readFile(failuresPath, 'utf-8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as CheckpointFailureEntry[]) : [];
  } catch {
    return [];
  }
}

function collectCandidateFiles(session: SpecSession, extraFiles: string[] = []): string[] {
  const files = new Set<string>(extraFiles);
  for (const f of session.retrievedFiles ?? []) files.add(f);
  for (const f of session.createdFiles ?? []) files.add(f);
  for (const pkg of session.plan?.developerPackages ?? []) {
    for (const f of pkg.allowedFiles) files.add(f);
  }
  for (const pkg of session.plan?.testPackages ?? []) {
    for (const f of pkg.allowedFiles) files.add(f);
  }
  for (const list of Object.values(session.workedFilesByPackage ?? {})) {
    for (const f of list) files.add(f);
  }
  return Array.from(files).map((f) => f.replace(/\\/g, '/'));
}

async function captureFileSnapshots(
  workspaceRoot: string,
  relFiles: string[]
): Promise<Record<string, string | null>> {
  const entries = await Promise.all(
    relFiles.map(async (rel) => {
      const full = path.resolve(workspaceRoot, rel);
      try {
        return [rel, await fs.readFile(full, 'utf-8')] as const;
      } catch {
        return [rel, null] as const;
      }
    })
  );
  return Object.fromEntries(entries);
}

/**
 * Persists a deterministic step-checkpoint (workspace file snapshot + SpecSession + usage)
 * under `.harness/checkpoints/<specId>/`.
 */
export async function saveStepCheckpoint(
  workspaceRoot: string,
  session: SpecSession,
  opts: {
    stage: SpecStage;
    role?: SddRole;
    packageId?: string;
    label?: string;
    extraFiles?: string[];
  }
): Promise<StepCheckpoint> {
  const dir = getCheckpointsDir(workspaceRoot, session.id);
  await fs.mkdir(dir, { recursive: true });

  const existingEntries = await fs.readdir(dir).catch(() => [] as string[]);
  const existingCount = existingEntries.filter((e) => e.endsWith('.json') && e !== 'failures.json').length;
  const seq = String(existingCount + 1).padStart(3, '0');
  const tag = opts.packageId ?? opts.role ?? opts.stage;
  const safeTag = tag.replace(/[^a-zA-Z0-9._-]/g, '_');
  const checkpointId = `${seq}-${safeTag}`;

  const relFiles = collectCandidateFiles(session, opts.extraFiles);
  const fileSnapshots = await captureFileSnapshots(workspaceRoot, relFiles);

  const checkpoint: StepCheckpoint = {
    version: 1,
    checkpointId,
    specId: session.id,
    stage: opts.stage,
    ...(opts.role ? { role: opts.role } : {}),
    ...(opts.packageId ? { packageId: opts.packageId } : {}),
    label: opts.label ?? `Stage ${opts.stage}${opts.packageId ? ` (${opts.packageId})` : opts.role ? ` (${opts.role})` : ''}`,
    createdAt: new Date().toISOString(),
    sessionSnapshot: structuredClone(session),
    fileSnapshots,
    ...(session.usageSummary ? { usageSummary: session.usageSummary } : {}),
  };

  await fs.writeFile(path.join(dir, `${checkpointId}.json`), JSON.stringify(checkpoint, null, 2), 'utf-8');
  return checkpoint;
}

/**
 * Lists all saved step-checkpoints for a spec in chronological order.
 */
export async function listStepCheckpoints(
  workspaceRoot: string,
  specId: string
): Promise<StepCheckpoint[]> {
  const dir = getCheckpointsDir(workspaceRoot, specId);
  let entries: string[];
  try {
    entries = await fs.readdir(dir);
  } catch {
    return [];
  }
  const jsonFiles = entries.filter((e) => e.endsWith('.json') && e !== 'failures.json').sort();
  const parsed = await Promise.all(
    jsonFiles.map(async (file): Promise<StepCheckpoint | undefined> => {
      try {
        const raw = await fs.readFile(path.join(dir, file), 'utf-8');
        return JSON.parse(raw) as StepCheckpoint;
      } catch {
        // Skip malformed checkpoint file
        return undefined;
      }
    })
  );
  return parsed.filter((cp): cp is StepCheckpoint => cp !== undefined);
}

/**
 * Finds the latest matching checkpoint by checkpointId, WorkPackage ID (`dev-1`, `test-1`),
 * agent role (`developer`, `tester`, `reviewer`, `architect`, `business-developer`, `deploy-manager`),
 * or pipeline stage (`review`, `development-and-test`, etc.).
 */
export async function findCheckpointForTarget(
  workspaceRoot: string,
  specId: string,
  target: string
): Promise<StepCheckpoint | undefined> {
  const checkpoints = await listStepCheckpoints(workspaceRoot, specId);
  const norm = target.trim().toLowerCase();
  if (!norm) {
    return undefined;
  }

  for (let i = checkpoints.length - 1; i >= 0; i--) {
    const cp = checkpoints[i];
    if (
      cp.checkpointId.toLowerCase() === norm ||
      cp.packageId?.toLowerCase() === norm ||
      cp.role?.toLowerCase() === norm ||
      cp.stage.toLowerCase() === norm
    ) {
      return cp;
    }
  }
  return undefined;
}

/**
 * Restores workspace files from a `StepCheckpoint` onto disk and returns a cloned
 * `SpecSession` ready to resume from that point.
 */
export async function restoreStepCheckpoint(
  workspaceRoot: string,
  checkpoint: StepCheckpoint
): Promise<SpecSession> {
  await Promise.all(
    Object.entries(checkpoint.fileSnapshots).map(async ([rel, content]) => {
      const full = path.resolve(workspaceRoot, rel);
      if (content === null) {
        await fs.rm(full, { force: true }).catch(() => {});
      } else {
        await fs.mkdir(path.dirname(full), { recursive: true });
        await fs.writeFile(full, content, 'utf-8');
      }
    })
  );
  return structuredClone(checkpoint.sessionSnapshot);
}
