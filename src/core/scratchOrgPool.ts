import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { getProjectDataDir } from './harnessPaths';
import { createEphemeralScratchOrg, deleteEphemeralScratchOrg } from '../tools/sfOrgUtils';

export type FactoryOrgMode = 'sandbox' | 'scratch-org-pool';

export interface ScratchOrgPoolConfig {
  maxPoolSize?: number;
  devHub?: string;
  definitionFile?: string;
  durationDays?: number;
  recycleAfterRuns?: number;
}

export interface ScratchOrgPoolEntry {
  alias: string;
  username?: string;
  status: 'available' | 'leased' | 'retiring';
  leasedByJobId?: string;
  createdAt: string;
  expiresAt: string;
  lastUsedAt?: string;
  runCount: number;
}

export interface ScratchOrgPoolStatus {
  orgMode: FactoryOrgMode;
  maxPoolSize: number;
  total: number;
  available: number;
  leased: number;
  orgs: ScratchOrgPoolEntry[];
}

export interface ScratchOrgPoolDeps {
  createOrg?: (opts: {
    workspaceRoot: string;
    alias: string;
    definitionFile: string;
    durationDays: number;
    devHub?: string;
  }) => Promise<{ alias: string; username?: string }>;
  deleteOrg?: (alias: string, workspaceRoot: string) => Promise<void>;
  now?: () => number;
}

export class ScratchOrgPoolExhaustedError extends Error {
  public readonly maxPoolSize: number;
  public readonly leasedCount: number;

  constructor(maxPoolSize: number, leasedCount: number) {
    super(
      `Scratch org pool exhausted (${leasedCount}/${maxPoolSize} orgs leased). Wait for a running job to release an org or increase factory.scratchOrgPool.maxPoolSize.`
    );
    this.name = 'ScratchOrgPoolExhaustedError';
    this.maxPoolSize = maxPoolSize;
    this.leasedCount = leasedCount;
  }
}

interface PersistedScratchOrgPoolState {
  version: 1;
  orgs: ScratchOrgPoolEntry[];
}

const DEFAULT_MAX_POOL_SIZE = 4;
const DEFAULT_DEFINITION_FILE = 'config/project-scratch-def.json';
const DEFAULT_DURATION_DAYS = 1;
const DEFAULT_RECYCLE_AFTER_RUNS = 5;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

const poolMutationQueues = new Map<string, Promise<unknown>>();

async function withPoolMutationLock<T>(statePath: string, fn: () => Promise<T>): Promise<T> {
  const prev = poolMutationQueues.get(statePath) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(() => fn());
  const sentinel = next.then(
    () => undefined,
    () => undefined
  );
  poolMutationQueues.set(statePath, sentinel);
  try {
    return await next;
  } finally {
    if (poolMutationQueues.get(statePath) === sentinel) {
      poolMutationQueues.delete(statePath);
    }
  }
}

function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(min, Math.min(max, Math.floor(value)));
}

function isEntryExpired(entry: ScratchOrgPoolEntry, nowMs: number): boolean {
  const expiresMs = Date.parse(entry.expiresAt);
  return !Number.isFinite(expiresMs) || expiresMs <= nowMs;
}

export class ScratchOrgPool {
  private readonly workspaceRoot: string;
  private readonly maxPoolSize: number;
  private readonly devHub?: string;
  private readonly definitionFile: string;
  private readonly durationDays: number;
  private readonly recycleAfterRuns: number;
  private readonly createOrg: NonNullable<ScratchOrgPoolDeps['createOrg']>;
  private readonly deleteOrg: NonNullable<ScratchOrgPoolDeps['deleteOrg']>;
  private readonly now: NonNullable<ScratchOrgPoolDeps['now']>;

  constructor(workspaceRoot: string, config?: ScratchOrgPoolConfig, deps?: ScratchOrgPoolDeps) {
    this.workspaceRoot = workspaceRoot;
    this.maxPoolSize = clampInt(config?.maxPoolSize, DEFAULT_MAX_POOL_SIZE, 1, 16);
    const trimmedDevHub = config?.devHub?.trim();
    this.devHub = trimmedDevHub ? trimmedDevHub : undefined;
    const trimmedDef = config?.definitionFile?.trim();
    this.definitionFile = trimmedDef ? trimmedDef : DEFAULT_DEFINITION_FILE;
    this.durationDays = clampInt(config?.durationDays, DEFAULT_DURATION_DAYS, 1, 30);
    this.recycleAfterRuns = clampInt(config?.recycleAfterRuns, DEFAULT_RECYCLE_AFTER_RUNS, 1, 50);

    this.createOrg =
      deps?.createOrg ??
      ((opts) =>
        createEphemeralScratchOrg(opts.workspaceRoot, {
          alias: opts.alias,
          definitionFile: opts.definitionFile,
          durationDays: opts.durationDays,
          devHub: opts.devHub,
        }));
    this.deleteOrg =
      deps?.deleteOrg ?? ((alias, root) => deleteEphemeralScratchOrg(root, alias));
    this.now = deps?.now ?? (() => Date.now());
  }

  private getStatePath(): string {
    return getProjectDataDir(this.workspaceRoot, 'scratch-org-pool.json');
  }

  private async readEntries(): Promise<ScratchOrgPoolEntry[]> {
    const statePath = this.getStatePath();
    let raw: string;
    try {
      raw = await fs.readFile(statePath, 'utf-8');
    } catch (err: unknown) {
      const nodeErr = err as NodeJS.ErrnoException;
      if (nodeErr.code === 'ENOENT') {
        return [];
      }
      throw err;
    }

    try {
      const parsed = JSON.parse(raw) as PersistedScratchOrgPoolState | ScratchOrgPoolEntry[];
      const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.orgs) ? parsed.orgs : [];
      return list
        .filter((item): item is ScratchOrgPoolEntry => Boolean(item && typeof item.alias === 'string'))
        .map((item) => ({ ...item }));
    } catch {
      return [];
    }
  }

  private async writeEntriesAtomic(orgs: ScratchOrgPoolEntry[]): Promise<void> {
    const statePath = this.getStatePath();
    const dir = path.dirname(statePath);
    await fs.mkdir(dir, { recursive: true });
    const tmpPath = `${statePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    const payload: PersistedScratchOrgPoolState = {
      version: 1,
      orgs,
    };
    try {
      await fs.writeFile(tmpPath, JSON.stringify(payload, null, 2) + '\n', 'utf-8');
      await fs.rename(tmpPath, statePath);
    } catch (err) {
      await fs.unlink(tmpPath).catch(() => undefined);
      throw err;
    }
  }

  private async safeDeleteOrg(alias: string): Promise<void> {
    try {
      await this.deleteOrg(alias, this.workspaceRoot);
    } catch {
      // Best-effort cleanup; avoid blocking pool operations on stale/already-deleted orgs.
    }
  }

  private async pruneExpiredLocked(entries: ScratchOrgPoolEntry[]): Promise<{
    remaining: ScratchOrgPoolEntry[];
    prunedAliases: string[];
  }> {
    const nowMs = this.now();
    const remaining: ScratchOrgPoolEntry[] = [];
    const expired: ScratchOrgPoolEntry[] = [];

    for (const entry of entries) {
      if (isEntryExpired(entry, nowMs)) {
        expired.push(entry);
      } else {
        remaining.push(entry);
      }
    }

    const prunedAliases: string[] = [];
    for (const entry of expired) {
      await this.safeDeleteOrg(entry.alias);
      prunedAliases.push(entry.alias);
    }

    return { remaining, prunedAliases };
  }

  private generateAlias(existing: ScratchOrgPoolEntry[]): string {
    const existingSet = new Set(existing.map((e) => e.alias));
    for (let i = 0; i < 16; i += 1) {
      const candidate = `billes-pool-${crypto.randomBytes(4).toString('hex')}`;
      if (!existingSet.has(candidate)) {
        return candidate;
      }
    }
    return `billes-pool-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`;
  }

  async acquire(jobId: string): Promise<ScratchOrgPoolEntry> {
    return withPoolMutationLock(this.getStatePath(), async () => {
      const loaded = await this.readEntries();
      const { remaining: entries, prunedAliases } = await this.pruneExpiredLocked(loaded);
      const nowMs = this.now();
      const nowIso = new Date(nowMs).toISOString();

      const reusable = entries.find(
        (entry) =>
          entry.status === 'available' &&
          entry.runCount < this.recycleAfterRuns &&
          !isEntryExpired(entry, nowMs)
      );

      if (reusable) {
        reusable.status = 'leased';
        reusable.leasedByJobId = jobId;
        reusable.lastUsedAt = nowIso;
        await this.writeEntriesAtomic(entries);
        return { ...reusable };
      }

      if (entries.length < this.maxPoolSize) {
        const alias = this.generateAlias(entries);
        const created = await this.createOrg({
          workspaceRoot: this.workspaceRoot,
          alias,
          definitionFile: this.definitionFile,
          durationDays: this.durationDays,
          ...(this.devHub ? { devHub: this.devHub } : {}),
        });
        const createdNowMs = this.now();
        const createdIso = new Date(createdNowMs).toISOString();
        const expiresIso = new Date(createdNowMs + this.durationDays * ONE_DAY_MS).toISOString();

        const newEntry: ScratchOrgPoolEntry = {
          alias: created.alias || alias,
          ...(created.username ? { username: created.username } : {}),
          status: 'leased',
          leasedByJobId: jobId,
          createdAt: createdIso,
          expiresAt: expiresIso,
          lastUsedAt: createdIso,
          runCount: 0,
        };
        entries.push(newEntry);
        await this.writeEntriesAtomic(entries);
        return { ...newEntry };
      }

      if (prunedAliases.length > 0) {
        await this.writeEntriesAtomic(entries);
      }

      const leasedCount = entries.filter((entry) => entry.status === 'leased').length;
      throw new ScratchOrgPoolExhaustedError(this.maxPoolSize, leasedCount);
    });
  }

  async release(alias: string, options?: { failed?: boolean; forceRetire?: boolean }): Promise<void> {
    return withPoolMutationLock(this.getStatePath(), async () => {
      const entries = await this.readEntries();
      const idx = entries.findIndex((entry) => entry.alias === alias);
      if (idx === -1) {
        return;
      }

      const entry = entries[idx];
      const nowMs = this.now();
      entry.runCount += 1;
      entry.lastUsedAt = new Date(nowMs).toISOString();

      const shouldRetire =
        Boolean(options?.forceRetire || options?.failed) ||
        entry.runCount >= this.recycleAfterRuns ||
        isEntryExpired(entry, nowMs);

      if (shouldRetire) {
        entry.status = 'retiring';
        delete entry.leasedByJobId;
        await this.writeEntriesAtomic(entries);
        await this.safeDeleteOrg(entry.alias);
        const remaining = entries.filter((item) => item.alias !== alias);
        await this.writeEntriesAtomic(remaining);
        return;
      }

      entry.status = 'available';
      delete entry.leasedByJobId;
      await this.writeEntriesAtomic(entries);
    });
  }

  async pruneExpired(): Promise<string[]> {
    return withPoolMutationLock(this.getStatePath(), async () => {
      const entries = await this.readEntries();
      const { remaining, prunedAliases } = await this.pruneExpiredLocked(entries);
      if (prunedAliases.length > 0) {
        await this.writeEntriesAtomic(remaining);
      }
      return prunedAliases;
    });
  }

  async getStatus(orgMode: FactoryOrgMode = 'scratch-org-pool'): Promise<ScratchOrgPoolStatus> {
    const entries = await this.readEntries();
    return {
      orgMode,
      maxPoolSize: this.maxPoolSize,
      total: entries.length,
      available: entries.filter((entry) => entry.status === 'available').length,
      leased: entries.filter((entry) => entry.status === 'leased').length,
      orgs: entries.map((entry) => ({ ...entry })),
    };
  }
}
