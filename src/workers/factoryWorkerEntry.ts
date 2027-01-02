import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as readline from 'node:readline';
import { loadHarnessConfig } from '../config/schemas/qualityConfig';
import { getProjectDataDir } from '../core/harnessPaths';
import { FactoryWorkerPool } from '../core/workerPool';

interface WorkerInboundCommand {
  type: 'wakeup' | 'abort_job' | 'stop' | 'get_status' | 'ping';
  jobId?: string;
  id?: string;
}

function getFlagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx >= 0 && idx + 1 < args.length) {
    return args[idx + 1];
  }
  return undefined;
}

function emitEvent(event: Record<string, unknown>): void {
  try {
    process.stdout.write(`${JSON.stringify(event)}\n`);
  } catch {
    // Ignore broken pipe if parent disconnected
  }
}

async function writeStatusFile(workspaceRoot: string, status: unknown): Promise<void> {
  try {
    const statusPath = getProjectDataDir(workspaceRoot, 'factory', 'worker-status.json');
    await fs.mkdir(path.dirname(statusPath), { recursive: true });
    await fs.writeFile(
      statusPath,
      JSON.stringify({ pid: process.pid, updatedAt: new Date().toISOString(), status }, null, 2),
      'utf-8'
    );
  } catch {
    // Best-effort status persistence
  }
}

async function main(): Promise<void> {
  process.stdout.on('error', () => {});
  process.stdin.on('error', () => {});

  const args = process.argv.slice(2);
  const workspaceRoot = path.resolve(
    getFlagValue(args, '--project') ?? getFlagValue(args, '--cwd') ?? process.cwd()
  );
  const cfg = await loadHarnessConfig(workspaceRoot).catch(() => undefined);
  const concurrencyRaw = getFlagValue(args, '--concurrency');
  const concurrency = concurrencyRaw ? Math.max(1, Number(concurrencyRaw) || 2) : cfg?.factory?.concurrency ?? 8;
  const autoScaleRaw = getFlagValue(args, '--auto-scale');
  const autoScale = autoScaleRaw !== undefined ? autoScaleRaw !== 'false' : true;
  const pollRaw = getFlagValue(args, '--poll-interval');
  const pollIntervalMs = pollRaw ? Math.max(200, Number(pollRaw) || 5000) : cfg?.factory?.pollIntervalMs ?? 5000;
  const defaultDevOrg = getFlagValue(args, '--dev-org');
  const providerOverride = getFlagValue(args, '--provider');
  const modelOverride = getFlagValue(args, '--model');
  const once = args.includes('--once');
  const detached = args.includes('--detached');
  const isolateJobs = args.includes('--isolate-jobs');

  const pool = new FactoryWorkerPool({
    workspaceRoot,
    concurrency,
    autoScale,
    pollIntervalMs,
    defaultDevOrg,
    providerOverride,
    modelOverride,
    once,
    detached,
    isolateJobs,
    onLog: (message) => {
      emitEvent({ type: 'log', message });
    },
    onJobUpdated: (job) => {
      const status = pool.getStatus();
      emitEvent({ type: 'job_updated', job, status });
      void writeStatusFile(workspaceRoot, status);
    },
    onImprovementsUpdated: (proposals) => {
      emitEvent({ type: 'improvements_updated', proposals });
    },
  });

  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const cmd = JSON.parse(trimmed) as WorkerInboundCommand;
      if (cmd.type === 'wakeup') {
        pool.wakeUp();
      } else if (cmd.type === 'abort_job' && cmd.jobId) {
        pool.abortJob(cmd.jobId);
      } else if (cmd.type === 'get_status') {
        emitEvent({ type: 'status', status: pool.getStatus() });
      } else if (cmd.type === 'ping') {
        emitEvent({
          type: 'pong',
          ...(cmd.id !== undefined ? { id: cmd.id } : {}),
          pid: process.pid,
          timestamp: new Date().toISOString(),
        });
      } else if (cmd.type === 'stop') {
        void shutdown();
      }
    } catch {
      // Ignore malformed command lines
    }
  });

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    await pool.stop();
    const finalStatus = pool.getStatus();
    emitEvent({ type: 'status', status: finalStatus });
    await writeStatusFile(workspaceRoot, finalStatus);
    rl.close();
  };

  process.once('SIGINT', () => {
    void shutdown();
  });
  process.once('SIGTERM', () => {
    void shutdown();
  });

  pool.start();
  const initialStatus = pool.getStatus();
  emitEvent({ type: 'status', status: initialStatus });
  await writeStatusFile(workspaceRoot, initialStatus);

  await pool.waitForCompletion();
  const endStatus = pool.getStatus();
  emitEvent({ type: 'status', status: endStatus });
  await writeStatusFile(workspaceRoot, endStatus);
  rl.close();
  process.exit(0);
}

main().catch((err) => {
  emitEvent({
    type: 'fatal',
    error: err instanceof Error ? err.message : String(err),
  });
  process.exit(1);
});
