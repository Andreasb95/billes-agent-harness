import * as crypto from 'node:crypto';
import * as path from 'node:path';
import { loadHarnessConfig, type HarnessConfig } from '../config/schemas/qualityConfig';
import { createUnifiedLlmProvider, resolveProviderName } from '../providers/providerFactory';
import { estimateRunCostUsd } from './autonomy';
import { runFlowPipeline } from './harnessOrchestrator';
import { HeadlessHostAdapter } from './headlessHostAdapter';
import {
  appendJobLog,
  claimNextJob,
  ingestInboxSpecs,
  renewJobLease,
  updateJobStatus,
  type FactoryJob,
} from './jobQueue';
import { notifyJobFinished } from './notifier';
import type { SpecSession } from './specStore';
import { UsageTracker, type WorkflowUsageSummary } from './usageTracker';

export interface WorkerPoolStatus {
  running: boolean;
  workerPoolId: string;
  concurrency: number;
  defaultDevOrg?: string;
  activeJobIds: string[];
  processedCount: number;
  startedAt?: string;
}

export interface JobExecutionResult {
  status: 'pr_opened' | 'draft_pr' | 'completed' | 'failed';
  specId?: string;
  prUrl?: string;
  branchName?: string;
  costUsd?: number;
  error?: string;
}

export interface FactoryWorkerPoolOptions {
  workspaceRoot: string;
  concurrency?: number;
  pollIntervalMs?: number;
  defaultDevOrg?: string;
  providerOverride?: string;
  modelOverride?: string;
  once?: boolean;
  onLog?: (message: string) => void;
  onJobUpdated?: (job: FactoryJob) => void;
  /** Optional custom runner for testing without live LLM/Git calls. */
  jobRunner?: (job: FactoryJob, signal: AbortSignal) => Promise<JobExecutionResult>;
}

export class FactoryWorkerPool {
  private readonly workspaceRoot: string;
  private readonly workerPoolId: string;
  private readonly concurrency: number;
  private readonly pollIntervalMs: number;
  private readonly defaultDevOrg?: string;
  private readonly providerOverride?: string;
  private readonly modelOverride?: string;
  private readonly once: boolean;
  private readonly onLog?: (message: string) => void;
  private readonly onJobUpdated?: (job: FactoryJob) => void;
  private readonly jobRunner?: FactoryWorkerPoolOptions['jobRunner'];

  private running = false;
  private startedAt?: string;
  private processedCount = 0;
  private readonly activeJobs = new Map<string, AbortController>();
  private loopPromise?: Promise<void>;

  constructor(options: FactoryWorkerPoolOptions) {
    this.workspaceRoot = path.resolve(options.workspaceRoot);
    this.workerPoolId = `worker-${process.pid}-${crypto.randomBytes(2).toString('hex')}`;
    this.concurrency = Math.max(1, options.concurrency ?? 2);
    this.pollIntervalMs = Math.max(200, options.pollIntervalMs ?? 5000);
    this.defaultDevOrg = options.defaultDevOrg?.trim() || undefined;
    this.providerOverride = options.providerOverride;
    this.modelOverride = options.modelOverride;
    this.once = Boolean(options.once);
    this.onLog = options.onLog;
    this.onJobUpdated = options.onJobUpdated;
    this.jobRunner = options.jobRunner;
  }

  getStatus(): WorkerPoolStatus {
    return {
      running: this.running,
      workerPoolId: this.workerPoolId,
      concurrency: this.concurrency,
      ...(this.defaultDevOrg ? { defaultDevOrg: this.defaultDevOrg } : {}),
      activeJobIds: Array.from(this.activeJobs.keys()),
      processedCount: this.processedCount,
      startedAt: this.startedAt,
    };
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.startedAt = new Date().toISOString();
    this.log(`Factory Worker Pool "${this.workerPoolId}" started (concurrency=${this.concurrency}).`);
    this.loopPromise = this.pollLoop();
  }

  async stop(): Promise<void> {
    this.running = false;
    for (const controller of this.activeJobs.values()) {
      controller.abort();
    }
    if (this.loopPromise) {
      await this.loopPromise.catch(() => {});
    }
    this.log(`Factory Worker Pool "${this.workerPoolId}" stopped.`);
  }

  async waitForCompletion(): Promise<void> {
    if (this.loopPromise) {
      await this.loopPromise;
    }
  }

  private log(msg: string): void {
    this.onLog?.(`[${new Date().toISOString()}] ${msg}\n`);
  }

  private async pollLoop(): Promise<void> {
    while (this.running) {
      try {
        const cfg = await loadHarnessConfig(this.workspaceRoot).catch(() => undefined);
        const ingested = await ingestInboxSpecs(this.workspaceRoot, {
          inboxDir: cfg?.factory?.inboxDir,
          baseBranch: cfg?.autonomy?.defaultBaseBranch,
        }).catch(() => []);
        for (const job of ingested) {
          this.log(`Ingested inbox spec "${job.specPath ?? job.title}" -> ${job.id}`);
          this.onJobUpdated?.(job);
        }

        while (this.running && this.activeJobs.size < this.concurrency) {
          const claimed = await claimNextJob(this.workspaceRoot, this.workerPoolId);
          if (!claimed) break;
          this.onJobUpdated?.(claimed);
          this.launchJob(claimed, cfg);
        }

        if (this.once && this.activeJobs.size === 0) {
          this.running = false;
          break;
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.log(`Worker poll error: ${msg}`);
      }

      if (!this.running) break;
      await new Promise((resolve) => setTimeout(resolve, this.pollIntervalMs));
    }

    // Wait for any in-flight jobs if stopping gracefully
    while (this.activeJobs.size > 0) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  private launchJob(job: FactoryJob, harnessConfig?: HarnessConfig): void {
    const controller = new AbortController();
    this.activeJobs.set(job.id, controller);
    this.log(`Claimed job ${job.id} ("${job.title}")`);

    const leaseTimer = setInterval(() => {
      void renewJobLease(this.workspaceRoot, job.id, this.workerPoolId).catch(() => {});
    }, 60_000);

    void (async () => {
      try {
        const result = this.jobRunner
          ? await this.jobRunner(job, controller.signal)
          : await this.executePipelineJob(job, controller.signal, harnessConfig);

        const updated = await updateJobStatus(this.workspaceRoot, job.id, {
          status: result.status,
          specId: result.specId,
          prUrl: result.prUrl,
          branchName: result.branchName,
          costUsd: result.costUsd,
          error: result.error,
          finishedAt: new Date().toISOString(),
          leaseExpiresAt: undefined,
        });

        this.processedCount += 1;
        if (updated) {
          this.onJobUpdated?.(updated);
          await notifyJobFinished(updated, harnessConfig?.factory).catch(() => {});
        }
        this.log(
          `Finished job ${job.id} -> ${result.status}${result.prUrl ? ` (${result.prUrl})` : ''}`
        );
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        const updated = await updateJobStatus(this.workspaceRoot, job.id, {
          status: 'failed',
          error: msg,
          finishedAt: new Date().toISOString(),
          leaseExpiresAt: undefined,
        });
        this.processedCount += 1;
        if (updated) {
          this.onJobUpdated?.(updated);
          await notifyJobFinished(updated, harnessConfig?.factory).catch(() => {});
        }
        this.log(`Job ${job.id} failed: ${msg}`);
      } finally {
        clearInterval(leaseTimer);
        this.activeJobs.delete(job.id);
      }
    })();
  }

  private async executePipelineJob(
    job: FactoryJob,
    signal: AbortSignal,
    loadedConfig?: HarnessConfig
  ): Promise<JobExecutionResult> {
    const harnessConfig = loadedConfig ?? (await loadHarnessConfig(this.workspaceRoot).catch(() => undefined));
    const providerName = job.provider ?? this.providerOverride ?? harnessConfig?.provider;
    const modelOverride = job.model ?? this.modelOverride;
    const baseBranch = job.baseBranch ?? harnessConfig?.autonomy?.defaultBaseBranch ?? 'main';

    let capturedSpecId: string | undefined;
    let capturedPrUrl: string | undefined;
    let capturedBranch: string | undefined;
    let latestUsage: WorkflowUsageSummary | undefined;

    const usageTracker = new UsageTracker({
      maxCreditsPerRun: harnessConfig?.budgets?.maxCreditsPerRun,
      maxTokensPerRun: harnessConfig?.budgets?.maxTokensPerRun,
      otlpEndpoint: harnessConfig?.telemetry?.otlpEndpoint,
      otlpHeaders: harnessConfig?.telemetry?.otlpHeaders,
      serviceName: harnessConfig?.telemetry?.serviceName,
    });

    const activeProvider = resolveProviderName(providerName, harnessConfig?.provider);
    const provider = createUnifiedLlmProvider({
      provider: activeProvider,
      workingDirectory: this.workspaceRoot,
      modelOverride,
      tierModels: harnessConfig?.models,
      sandbox: harnessConfig?.sandbox,
      onUsage: (u) => usageTracker.recordUsage({ ...u, provider: activeProvider }),
    });

    const logBuffer: string[] = [];
    let flushTimer: ReturnType<typeof setTimeout> | undefined;
    const flushLogs = () => {
      if (logBuffer.length === 0) return;
      const chunk = logBuffer.splice(0, logBuffer.length).join('');
      void appendJobLog(this.workspaceRoot, job.id, chunk).catch(() => {});
    };

    const adapter = new HeadlessHostAdapter({
      workspaceRoot: this.workspaceRoot,
      devOrg: job.devOrg ?? this.defaultDevOrg,
      baseBranch,
      useWorktrees: true,
      signal,
      completionDriver: (messages, tools, tier, meta) =>
        provider(messages, tools, tier, meta),
      onLog: (line) => {
        logBuffer.push(line);
        if (!flushTimer) {
          flushTimer = setTimeout(() => {
            flushTimer = undefined;
            flushLogs();
          }, 500);
        }
      },
      onSpecUpdated: (spec) => {
        const s = spec as Partial<SpecSession> | undefined;
        if (s?.id) capturedSpecId = s.id;
        if (s?.prUrl) capturedPrUrl = s.prUrl;
        if (s?.featureBranch) capturedBranch = s.featureBranch;
      },
      onUsageUpdated: (summary) => {
        latestUsage = summary;
      },
    });

    try {
      await runFlowPipeline(job.featureRequest, adapter, {
        flowMode: 'sdd',
        attachedFiles: job.attachedFiles,
        useWorktrees: true,
        autoApproveSpec: job.autoApproveSpec,
        forceSpecToPr: true,
      });

      const costUsd = latestUsage ? estimateRunCostUsd(latestUsage) : undefined;
      return {
        status: capturedPrUrl ? 'pr_opened' : 'completed',
        specId: capturedSpecId,
        prUrl: capturedPrUrl,
        branchName: capturedBranch,
        costUsd,
      };
    } catch (err: unknown) {
      const costUsd = latestUsage ? estimateRunCostUsd(latestUsage) : undefined;
      const msg = err instanceof Error ? err.message : String(err);
      if (capturedPrUrl) {
        return {
          status: 'draft_pr',
          specId: capturedSpecId,
          prUrl: capturedPrUrl,
          branchName: capturedBranch,
          costUsd,
          error: msg,
        };
      }
      return {
        status: 'failed',
        specId: capturedSpecId,
        branchName: capturedBranch,
        costUsd,
        error: msg,
      };
    } finally {
      if (flushTimer) clearTimeout(flushTimer);
      flushLogs();
      await provider.dispose().catch(() => {});
    }
  }
}
