import { ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import * as fsSync from 'node:fs';
import * as path from 'node:path';
import * as readline from 'node:readline';
import type { ImprovementProposal } from '../core/improvementStore';
import { getLegacyRepoHarnessDir, getProjectDataDir } from '../core/harnessPaths';
import type { FactoryJob } from '../core/jobQueue';
import type { WorkerPoolStatus } from '../core/workerPool';

export interface FactoryProcessControllerOptions {
  workspaceRoot: string;
  concurrency?: number;
  autoScale?: boolean;
  pollIntervalMs?: number;
  defaultDevOrg?: string;
  providerOverride?: string;
  modelOverride?: string;
  once?: boolean;
  detached?: boolean;
  isolateJobs?: boolean;
  workerEntryPath?: string;
  onLog?: (message: string) => void;
  onJobUpdated?: (job: FactoryJob) => void;
  onStatusUpdated?: (status: WorkerPoolStatus) => void;
  onImprovementsUpdated?: (proposals: ImprovementProposal[]) => void;
}

/**
 * Resolves the compiled `dist/factory-worker.js` entrypoint from either `__dirname`
 * (when running from `dist/`) or `<workspaceRoot>/dist/`.
 */
export function resolveFactoryWorkerEntry(workspaceRoot: string, explicitPath?: string): string {
  const candidates = [
    explicitPath,
    path.resolve(__dirname, 'factory-worker.js'),
    path.resolve(__dirname, '../dist/factory-worker.js'),
    path.resolve(__dirname, '../../dist/factory-worker.js'),
    path.resolve(workspaceRoot, 'dist/factory-worker.js'),
  ].filter((p): p is string => Boolean(p));

  for (const candidate of candidates) {
    if (fsSync.existsSync(candidate)) {
      return candidate;
    }
  }
  return path.resolve(workspaceRoot, 'dist/factory-worker.js');
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    return (err as NodeJS.ErrnoException)?.code === 'EPERM';
  }
}

/**
 * Reads `.harness/factory/worker-status.json` and verifies whether the recorded PID
 * is still alive so a restarted UI can detect an already-running detached daemon.
 */
export function readPersistedWorkerStatus(workspaceRoot: string): WorkerPoolStatus | null {
  const userLocalPath = getProjectDataDir(workspaceRoot, 'factory', 'worker-status.json');
  const legacyPath = getLegacyRepoHarnessDir(workspaceRoot, 'factory', 'worker-status.json');
  const statusPath = fsSync.existsSync(userLocalPath)
    ? userLocalPath
    : fsSync.existsSync(legacyPath)
      ? legacyPath
      : null;
  if (!statusPath) {
    return null;
  }
  try {
    const raw = fsSync.readFileSync(statusPath, 'utf-8');
    const parsed = JSON.parse(raw) as {
      pid?: number;
      updatedAt?: string;
      status?: WorkerPoolStatus;
    };
    const status = parsed.status;
    if (!status || typeof status !== 'object') {
      return null;
    }
    const pid = typeof parsed.pid === 'number' ? parsed.pid : status.pid;
    const alive = typeof pid === 'number' ? isPidAlive(pid) : false;
    return {
      ...status,
      ...(typeof pid === 'number' ? { pid } : {}),
      running: Boolean(status.running) && alive,
      ...(alive ? {} : { activeJobIds: [] }),
    };
  } catch {
    return null;
  }
}

/**
 * Host-side controller that spawns and supervises the Factory Worker in a dedicated
 * child process, communicating via NDJSON over stdio.
 */
export class FactoryProcessController {
  private readonly options: FactoryProcessControllerOptions;
  private child?: ChildProcessWithoutNullStreams;
  private rl?: readline.Interface;
  private stopping = false;
  private cachedStatus: WorkerPoolStatus;

  constructor(options: FactoryProcessControllerOptions) {
    this.options = options;
    this.cachedStatus = {
      running: false,
      workerPoolId: 'idle',
      concurrency: options.concurrency ?? 8,
      autoScale: options.autoScale ?? true,
      maxConcurrency: options.concurrency ?? 8,
      ...(options.defaultDevOrg ? { defaultDevOrg: options.defaultDevOrg } : {}),
      activeJobIds: [],
      processedCount: 0,
    };
  }

  getStatus(): WorkerPoolStatus {
    return this.cachedStatus;
  }

  start(): void {
    if (this.child && !this.child.killed) {
      return;
    }
    this.stopping = false;
    const entryPath = resolveFactoryWorkerEntry(
      this.options.workspaceRoot,
      this.options.workerEntryPath
    );
    const args: string[] = [entryPath, '--project', this.options.workspaceRoot];
    if (typeof this.options.concurrency === 'number') {
      args.push('--concurrency', String(this.options.concurrency));
    }
    if (typeof this.options.autoScale === 'boolean') {
      args.push('--auto-scale', String(this.options.autoScale));
    }
    if (typeof this.options.pollIntervalMs === 'number') {
      args.push('--poll-interval', String(this.options.pollIntervalMs));
    }
    if (this.options.defaultDevOrg) {
      args.push('--dev-org', this.options.defaultDevOrg);
    }
    if (this.options.providerOverride) {
      args.push('--provider', this.options.providerOverride);
    }
    if (this.options.modelOverride) {
      args.push('--model', this.options.modelOverride);
    }
    if (this.options.once) {
      args.push('--once');
    }
    if (this.options.detached) {
      args.push('--detached');
    }
    if (this.options.isolateJobs) {
      args.push('--isolate-jobs');
    }

    const child = spawn(process.execPath, args, {
      cwd: this.options.workspaceRoot,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: process.env,
      windowsHide: true,
      ...(this.options.detached ? { detached: true } : {}),
    });
    if (this.options.detached) {
      child.unref();
    }
    child.stdin.on('error', () => {});
    this.child = child;
    this.cachedStatus = {
      ...this.cachedStatus,
      running: true,
      workerPoolId: `worker-${child.pid ?? 'spawning'}`,
      ...(typeof child.pid === 'number' ? { pid: child.pid } : {}),
      ...(this.options.detached ? { detached: true } : {}),
      startedAt: new Date().toISOString(),
    };

    const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    this.rl = rl;
    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const msg = JSON.parse(trimmed) as {
          type?: string;
          status?: WorkerPoolStatus;
          job?: FactoryJob;
          proposals?: ImprovementProposal[];
          message?: string;
          error?: string;
        };
        if (msg.status) {
          const prev = this.cachedStatus;
          const changed =
            prev.running !== msg.status.running ||
            prev.processedCount !== msg.status.processedCount ||
            JSON.stringify(prev.activeJobIds) !== JSON.stringify(msg.status.activeJobIds);
          this.cachedStatus = msg.status;
          if (changed && !this.stopping) {
            this.options.onStatusUpdated?.(msg.status);
          }
        }
        if (msg.type === 'job_updated' && msg.job) {
          this.options.onJobUpdated?.(msg.job);
        } else if (msg.type === 'improvements_updated' && msg.proposals) {
          this.options.onImprovementsUpdated?.(msg.proposals);
        } else if (msg.type === 'log' && msg.message) {
          this.options.onLog?.(msg.message);
        } else if (msg.type === 'fatal' && msg.error) {
          this.options.onLog?.(`[factory-worker fatal] ${msg.error}\n`);
        }
      } catch {
        this.options.onLog?.(`${trimmed}\n`);
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      this.options.onLog?.(chunk.toString('utf-8'));
    });

    child.once('exit', () => {
      this.rl?.close();
      this.rl = undefined;
      this.child = undefined;
      const wasStopping = this.stopping;
      this.cachedStatus = {
        ...this.cachedStatus,
        running: false,
        activeJobIds: [],
      };
      if (!wasStopping) {
        this.options.onStatusUpdated?.(this.cachedStatus);
      }
    });
  }

  wakeUp(): void {
    this.sendCommand({ type: 'wakeup' });
  }

  abortJob(jobId: string): boolean {
    if (!this.child || this.child.killed) {
      return false;
    }
    this.sendCommand({ type: 'abort_job', jobId });
    return true;
  }

  async stop(): Promise<void> {
    const child = this.child;
    if (!child || child.exitCode !== null) {
      this.child = undefined;
      this.cachedStatus = { ...this.cachedStatus, running: false, activeJobIds: [] };
      return;
    }
    this.stopping = true;
    this.sendCommand({ type: 'stop' });

    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(killTimer);
        resolve();
      };
      const killTimer = setTimeout(() => {
        try {
          child.kill('SIGTERM');
        } catch {
          // Ignore
        }
        done();
      }, 4000);
      child.once('close', done);
    });
  }

  forceKill(): void {
    const child = this.child;
    this.stopping = true;
    this.rl?.close();
    this.rl = undefined;
    this.child = undefined;
    if (child && child.exitCode === null) {
      try {
        child.kill('SIGKILL');
      } catch {
        try {
          child.kill();
        } catch {
          // Ignore
        }
      }
    }
    this.cachedStatus = {
      ...this.cachedStatus,
      running: false,
      activeJobIds: [],
    };
  }

  async restart(): Promise<void> {
    await this.stop();
    this.start();
  }

  private sendCommand(cmd: Record<string, unknown>): void {
    if (
      !this.child ||
      this.child.exitCode !== null ||
      this.child.killed ||
      !this.child.stdin.writable ||
      (this.stopping && cmd.type !== 'stop')
    ) {
      return;
    }
    try {
      this.child.stdin.write(`${JSON.stringify(cmd)}\n`);
    } catch {
      // Ignore broken stdin
    }
  }
}
