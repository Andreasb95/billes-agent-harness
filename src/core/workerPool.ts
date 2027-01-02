import * as crypto from 'node:crypto';
import * as path from 'node:path';
import { loadHarnessConfig, type HarnessConfig } from '../config/schemas/qualityConfig';
import { createUnifiedLlmProvider, resolveProviderName } from '../providers/providerFactory';
import { estimateRunCostUsd } from './autonomy';
import { evaluateRunFriction } from './evaluationAgent';
import { collectFrictionFromSession, createLiveFrictionTracker } from './frictionCollector';
import { runFlowPipeline } from './harnessOrchestrator';
import { HeadlessHostAdapter } from './headlessHostAdapter';
import type { ContextWindowBreakdown } from './contextWindow';
import type { ModelUsageUpdate, ToolActivityUpdate } from './hostAdapter';
import {
  launchFlowProcessBridge,
  resolveFlowWorkerEntry,
  type FlowProcessHandle,
} from '../workers/flowProcessBridge';
import { listImprovementProposals, type ImprovementProposal } from './improvementStore';
import {
  appendJobLog,
  claimNextJob,
  DEFAULT_MAX_ATTEMPTS,
  ingestInboxSpecs,
  isTransientJobError,
  listJobs,
  renewJobLease,
  updateJobStatus,
  type FactoryJob,
  type FactoryJobTelemetry,
  type FactoryJobToolEntry,
} from './jobQueue';
import { notifyJobFinished } from './notifier';
import {
  ScratchOrgPool,
  ScratchOrgPoolExhaustedError,
  type FactoryOrgMode,
} from './scratchOrgPool';
import { loadSpecSession, type SpecSession, type SpecStage } from './specStore';
import { UsageTracker, type WorkflowUsageSummary } from './usageTracker';

export interface ScratchOrgPoolLike {
  acquire(jobId: string): Promise<{ alias: string } | string>;
  release(alias: string, options?: { failed?: boolean }): Promise<void>;
}

function isScratchOrgPoolExhaustedError(err: unknown): boolean {
  return (
    err instanceof ScratchOrgPoolExhaustedError ||
    (err instanceof Error &&
      (err.name === 'ScratchOrgPoolExhaustedError' ||
        /scratch org pool exhausted/i.test(err.message)))
  );
}

export interface WorkerPoolStatus {
  running: boolean;
  workerPoolId: string;
  pid?: number;
  memoryMb?: number;
  detached?: boolean;
  concurrency: number;
  autoScale?: boolean;
  maxConcurrency?: number;
  defaultDevOrg?: string;
  orgMode?: FactoryOrgMode;
  activeJobIds: string[];
  processedCount: number;
  startedAt?: string;
}

export interface JobExecutionResult {
  status: 'pr_opened' | 'draft_pr' | 'completed' | 'failed';
  specId?: string;
  currentStage?: SpecStage;
  stageTimingsMs?: Partial<Record<SpecStage, number>>;
  prUrl?: string;
  branchName?: string;
  costUsd?: number;
  usageSummary?: WorkflowUsageSummary;
  error?: string;
}

export interface FactoryWorkerPoolOptions {
  workspaceRoot: string;
  concurrency?: number;
  autoScale?: boolean;
  pollIntervalMs?: number;
  retryBaseDelayMs?: number;
  defaultDevOrg?: string;
  orgMode?: FactoryOrgMode;
  scratchOrgPool?: ScratchOrgPoolLike;
  avoidConflicts?: boolean;
  providerOverride?: string;
  modelOverride?: string;
  once?: boolean;
  detached?: boolean;
  isolateJobs?: boolean;
  onLog?: (message: string) => void;
  onJobUpdated?: (job: FactoryJob) => void;
  onImprovementsUpdated?: (proposals: ImprovementProposal[]) => void;
  /** Optional custom runner for testing without live LLM/Git calls. */
  jobRunner?: (job: FactoryJob, signal: AbortSignal) => Promise<JobExecutionResult>;
}

export class FactoryWorkerPool {
  private readonly workspaceRoot: string;
  private readonly workerPoolId: string;
  private readonly concurrency: number;
  private readonly autoScale: boolean;
  private currentQueuedCount = 0;
  private readonly pollIntervalMs: number;
  private readonly retryBaseDelayMs: number;
  private readonly defaultDevOrg?: string;
  private readonly orgMode?: FactoryOrgMode;
  private scratchOrgPool?: ScratchOrgPoolLike;
  private readonly avoidConflicts?: boolean;
  private readonly providerOverride?: string;
  private readonly modelOverride?: string;
  private readonly once: boolean;
  private readonly detached: boolean;
  private readonly isolateJobs: boolean;
  private readonly onLog?: (message: string) => void;
  private readonly onJobUpdated?: (job: FactoryJob) => void;
  private readonly onImprovementsUpdated?: (proposals: ImprovementProposal[]) => void;
  private readonly jobRunner?: FactoryWorkerPoolOptions['jobRunner'];

  private running = false;
  private startedAt?: string;
  private processedCount = 0;
  private readonly activeJobs = new Map<string, AbortController>();
  private loopPromise?: Promise<void>;
  private sleepResolve?: () => void;
  private sleepTimer?: ReturnType<typeof setTimeout>;

  constructor(options: FactoryWorkerPoolOptions) {
    this.workspaceRoot = path.resolve(options.workspaceRoot);
    this.workerPoolId = `worker-${process.pid}-${crypto.randomBytes(2).toString('hex')}`;
    this.autoScale = options.autoScale ?? true;
    this.concurrency = Math.max(1, options.concurrency ?? (this.autoScale ? 8 : 2));
    this.pollIntervalMs = Math.max(200, options.pollIntervalMs ?? 5000);
    this.retryBaseDelayMs = Math.max(0, options.retryBaseDelayMs ?? 5000);
    this.defaultDevOrg = options.defaultDevOrg?.trim() || undefined;
    this.orgMode = options.orgMode;
    this.scratchOrgPool = options.scratchOrgPool;
    this.avoidConflicts = options.avoidConflicts;
    this.providerOverride = options.providerOverride;
    this.modelOverride = options.modelOverride;
    this.once = Boolean(options.once);
    this.detached = Boolean(options.detached);
    this.isolateJobs = Boolean(options.isolateJobs);
    this.onLog = options.onLog;
    this.onJobUpdated = options.onJobUpdated;
    this.onImprovementsUpdated = options.onImprovementsUpdated;
    this.jobRunner = options.jobRunner;
  }

  getStatus(): WorkerPoolStatus {
    const effectiveConcurrency = this.autoScale
      ? Math.min(this.concurrency, this.activeJobs.size + this.currentQueuedCount)
      : this.concurrency;
    return {
      running: this.running,
      workerPoolId: this.workerPoolId,
      pid: process.pid,
      memoryMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
      ...(this.detached ? { detached: true } : {}),
      concurrency: effectiveConcurrency,
      autoScale: this.autoScale,
      maxConcurrency: this.concurrency,
      ...(this.defaultDevOrg ? { defaultDevOrg: this.defaultDevOrg } : {}),
      ...(this.orgMode ? { orgMode: this.orgMode } : {}),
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
    this.wakeUp();
    for (const controller of this.activeJobs.values()) {
      controller.abort();
    }
    if (this.loopPromise) {
      await this.loopPromise.catch(() => {});
    }
    this.log(`Factory Worker Pool "${this.workerPoolId}" stopped.`);
  }

  wakeUp(): void {
    if (this.sleepTimer) {
      clearTimeout(this.sleepTimer);
      this.sleepTimer = undefined;
    }
    if (this.sleepResolve) {
      const resolve = this.sleepResolve;
      this.sleepResolve = undefined;
      resolve();
    }
  }

  abortJob(jobId: string): boolean {
    const controller = this.activeJobs.get(jobId);
    if (!controller) return false;
    controller.abort();
    return true;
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

        const avoidConflicts =
          this.avoidConflicts ?? cfg?.factory?.conflictScheduling?.enabled ?? true;

        while (this.running && this.activeJobs.size < this.concurrency) {
          const claimed = await claimNextJob(this.workspaceRoot, this.workerPoolId, {
            avoidConflicts,
          });
          if (!claimed) break;
          this.onJobUpdated?.(claimed);
          this.launchJob(claimed, cfg);
        }

        if (this.autoScale) {
          const remaining = await listJobs(this.workspaceRoot, { status: 'queued' }).catch(() => []);
          this.currentQueuedCount = remaining.length;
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
      await new Promise<void>((resolve) => {
        this.sleepResolve = resolve;
        this.sleepTimer = setTimeout(() => {
          this.sleepTimer = undefined;
          this.sleepResolve = undefined;
          resolve();
        }, this.pollIntervalMs);
      });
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
      let acquiredScratchAlias: string | undefined;
      let activePool: ScratchOrgPoolLike | undefined;
      let jobFailed = false;
      try {
        const effectiveOrgMode: FactoryOrgMode =
          job.orgMode ?? this.orgMode ?? harnessConfig?.factory?.orgMode ?? 'sandbox';

        let effectiveDevOrg = job.devOrg ?? this.defaultDevOrg;
        if (effectiveOrgMode === 'scratch-org-pool' && !job.devOrg) {
          if (!this.scratchOrgPool) {
            this.scratchOrgPool = new ScratchOrgPool(
              this.workspaceRoot,
              harnessConfig?.factory?.scratchOrgPool
            );
          }
          activePool = this.scratchOrgPool;
          try {
            const acquired = await activePool.acquire(job.id);
            acquiredScratchAlias = typeof acquired === 'string' ? acquired : acquired.alias;
            effectiveDevOrg = acquiredScratchAlias;
            this.log(
              `Job ${job.id} acquired isolated scratch org "${acquiredScratchAlias}" from pool.`
            );
          } catch (err: unknown) {
            if (isScratchOrgPoolExhaustedError(err)) {
              const backoffMs = Math.max(100, this.retryBaseDelayMs);
              const nextRetryAt = new Date(Date.now() + backoffMs).toISOString();
              const updated = await updateJobStatus(this.workspaceRoot, job.id, {
                status: 'queued',
                workerId: undefined,
                leaseExpiresAt: undefined,
                nextRetryAt,
                attemptCount: Math.max(0, (job.attemptCount ?? 1) - 1),
                progressMessage: `Scratch org pool exhausted; re-queued for retry at ${nextRetryAt}`,
              });
              if (updated) {
                this.onJobUpdated?.(updated);
              }
              this.log(
                `Job ${job.id} re-queued because scratch org pool is exhausted (next retry at ${nextRetryAt}).`
              );
              return;
            }
            throw err;
          }
        }

        const effectiveJob: FactoryJob =
          effectiveDevOrg !== job.devOrg ? { ...job, devOrg: effectiveDevOrg } : job;

        const result = this.jobRunner
          ? await this.jobRunner(effectiveJob, controller.signal)
          : await this.executePipelineJob(effectiveJob, controller.signal, harnessConfig);

        if (result.status === 'failed') {
          jobFailed = true;
          await this.handleJobFailure(
            job,
            result.error ?? 'Job failed',
            controller.signal,
            harnessConfig,
            result
          );
          return;
        }

        const updated = await updateJobStatus(this.workspaceRoot, job.id, {
          status: result.status,
          specId: result.specId,
          currentStage: result.currentStage,
          stageTimingsMs: result.stageTimingsMs,
          prUrl: result.prUrl,
          branchName: result.branchName,
          costUsd: result.costUsd,
          usageSummary: result.usageSummary,
          error: result.error,
          lastError: result.error,
          finishedAt: new Date().toISOString(),
          leaseExpiresAt: undefined,
          nextRetryAt: undefined,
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
        jobFailed = true;
        await this.handleJobFailure(job, err, controller.signal, harnessConfig);
      } finally {
        if (acquiredScratchAlias && activePool) {
          await activePool
            .release(acquiredScratchAlias, { failed: jobFailed })
            .catch((err: unknown) => {
              const msg = err instanceof Error ? err.message : String(err);
              this.log(
                `Failed to release scratch org "${acquiredScratchAlias}" for job ${job.id}: ${msg}`
              );
            });
        }
        clearInterval(leaseTimer);
        this.activeJobs.delete(job.id);
      }
    })();
  }

  private async handleJobFailure(
    job: FactoryJob,
    errOrMessage: unknown,
    signal: AbortSignal,
    harnessConfig?: HarnessConfig,
    partialResult?: Partial<JobExecutionResult>
  ): Promise<void> {
    const msg =
      errOrMessage instanceof Error ? errOrMessage.message : String(errOrMessage ?? 'Unknown job error');
    const attemptCount = job.attemptCount ?? 1;
    const maxAttempts = job.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    const isTransient = !signal.aborted && isTransientJobError(errOrMessage);

    const commonFields: Partial<Omit<FactoryJob, 'id' | 'createdAt'>> = {
      ...(partialResult?.specId ? { specId: partialResult.specId } : {}),
      ...(partialResult?.currentStage ? { currentStage: partialResult.currentStage } : {}),
      ...(partialResult?.stageTimingsMs ? { stageTimingsMs: partialResult.stageTimingsMs } : {}),
      ...(partialResult?.branchName ? { branchName: partialResult.branchName } : {}),
      ...(typeof partialResult?.costUsd === 'number' ? { costUsd: partialResult.costUsd } : {}),
      ...(partialResult?.usageSummary ? { usageSummary: partialResult.usageSummary } : {}),
    };

    if (isTransient && attemptCount < maxAttempts) {
      const delayMs = this.retryBaseDelayMs * Math.pow(2, Math.max(0, attemptCount - 1));
      const nextRetryAt = new Date(Date.now() + delayMs).toISOString();
      const updated = await updateJobStatus(this.workspaceRoot, job.id, {
        ...commonFields,
        status: 'queued',
        workerId: undefined,
        leaseExpiresAt: undefined,
        nextRetryAt,
        error: msg,
        lastError: msg,
        progressMessage: `Transient error (attempt ${attemptCount}/${maxAttempts}); retrying at ${nextRetryAt}`,
      });
      if (updated) {
        this.onJobUpdated?.(updated);
      }
      this.log(
        `Job ${job.id} hit transient error (attempt ${attemptCount}/${maxAttempts}); re-queued for retry at ${nextRetryAt}: ${msg}`
      );
      return;
    }

    const finalStatus = isTransient && attemptCount >= maxAttempts ? 'dead_letter' : 'failed';
    const updated = await updateJobStatus(this.workspaceRoot, job.id, {
      ...commonFields,
      status: finalStatus,
      error: msg,
      lastError: msg,
      finishedAt: new Date().toISOString(),
      leaseExpiresAt: undefined,
      nextRetryAt: undefined,
    });
    this.processedCount += 1;
    if (updated) {
      this.onJobUpdated?.(updated);
      await notifyJobFinished(updated, harnessConfig?.factory).catch(() => {});
    }
    if (finalStatus === 'dead_letter') {
      this.log(
        `Job ${job.id} exhausted ${attemptCount}/${maxAttempts} attempt(s); moved to dead_letter: ${msg}`
      );
    } else {
      this.log(`Job ${job.id} failed: ${msg}`);
    }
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
    let capturedStage: SpecStage | undefined;
    let stageEnteredAtMs = Date.now();
    const stageTimingsMs: Partial<Record<SpecStage, number>> = {};
    let capturedPrUrl: string | undefined;
    let capturedBranch: string | undefined;
    let latestUsage: WorkflowUsageSummary | undefined;
    let latestTelemetry: FactoryJobTelemetry = {};

    let liveClosed = false;
    let pendingPatch: Partial<Omit<FactoryJob, 'id' | 'createdAt'>> = {};
    let livePatchTimer: ReturnType<typeof setTimeout> | undefined;
    let inFlightLiveWrite: Promise<void> | undefined;

    const flushLivePatch = () => {
      if (liveClosed || inFlightLiveWrite) return;
      const keys = Object.keys(pendingPatch);
      if (keys.length === 0) return;
      const patch = pendingPatch;
      pendingPatch = {};
      inFlightLiveWrite = updateJobStatus(this.workspaceRoot, job.id, patch)
        .then((updated) => {
          if (updated && !liveClosed) {
            this.onJobUpdated?.(updated);
          }
        })
        .catch(() => {})
        .finally(() => {
          inFlightLiveWrite = undefined;
          if (!liveClosed && Object.keys(pendingPatch).length > 0 && !livePatchTimer) {
            livePatchTimer = setTimeout(() => {
              livePatchTimer = undefined;
              flushLivePatch();
            }, 1000);
          }
        });
    };

    const scheduleLivePatch = (
      patch: Partial<Omit<FactoryJob, 'id' | 'createdAt'>>,
      immediate = false
    ) => {
      if (liveClosed) return;
      pendingPatch = { ...pendingPatch, ...patch };
      if (immediate) {
        if (livePatchTimer) {
          clearTimeout(livePatchTimer);
          livePatchTimer = undefined;
        }
        flushLivePatch();
        return;
      }
      if (!livePatchTimer && !inFlightLiveWrite) {
        livePatchTimer = setTimeout(() => {
          livePatchTimer = undefined;
          flushLivePatch();
        }, 1000);
      }
    };

    const usageTracker = new UsageTracker({
      maxCreditsPerRun:
        harnessConfig?.factory?.maxCreditsPerRun ?? harnessConfig?.budgets?.maxCreditsPerRun,
      maxTokensPerRun:
        harnessConfig?.factory?.maxTokensPerRun ?? harnessConfig?.budgets?.maxTokensPerRun,
      otlpEndpoint: harnessConfig?.telemetry?.otlpEndpoint,
      otlpHeaders: harnessConfig?.telemetry?.otlpHeaders,
      serviceName: harnessConfig?.telemetry?.serviceName,
    });

    const liveFriction = createLiveFrictionTracker();

    const logBuffer: string[] = [];
    let flushTimer: ReturnType<typeof setTimeout> | undefined;
    const flushLogs = () => {
      if (logBuffer.length === 0) return;
      const chunk = logBuffer.splice(0, logBuffer.length).join('');
      void appendJobLog(this.workspaceRoot, job.id, chunk).catch(() => {});
    };

    const handleLog = (line: string) => {
      logBuffer.push(line);
      if (!flushTimer) {
        flushTimer = setTimeout(() => {
          flushTimer = undefined;
          flushLogs();
        }, 500);
      }
    };

    const handleProgress = (status: string) => {
      scheduleLivePatch({ progressMessage: status });
    };

    const handleUsageUpdated = (summary: WorkflowUsageSummary) => {
      latestUsage = summary;
      scheduleLivePatch({
        usageSummary: summary,
        costUsd: estimateRunCostUsd(summary),
      });
    };

    const handleToolActivity = (activity: ToolActivityUpdate) => {
      liveFriction.recordToolActivity(activity);
      if (activity.status === 'running') {
        const summary = usageTracker.recordToolCall(activity.role, activity.packageId);
        handleUsageUpdated(summary);
      }
      const entry: FactoryJobToolEntry = {
        id: activity.id,
        toolName: activity.toolName,
        role: activity.role,
        summary: activity.summary,
        status: activity.status,
        ...(typeof activity.durationMs === 'number' ? { durationMs: activity.durationMs } : {}),
        timestamp: activity.timestamp,
      };
      const existingTools = latestTelemetry.recentTools ?? [];
      const idx = existingTools.findIndex((t) => t.id === entry.id);
      const nextTools =
        idx >= 0
          ? existingTools.map((t, i) => (i === idx ? entry : t))
          : [entry, ...existingTools].slice(0, 10);
      latestTelemetry = { ...latestTelemetry, recentTools: nextTools };
      scheduleLivePatch({ telemetry: latestTelemetry });
    };

    const handleModelUsed = (usage: ModelUsageUpdate) => {
      latestTelemetry = {
        ...latestTelemetry,
        activeModel: usage.model,
        activeTier: usage.tier,
        activeRole: usage.role,
        routingReason:
          usage.routingDecision?.escalationReason ?? usage.routingDecision?.matchedRule,
      };
      scheduleLivePatch({ telemetry: latestTelemetry });
    };

    const handleContextWindow = (breakdown: ContextWindowBreakdown) => {
      const maxTokens = breakdown.maxPromptTokens;
      const usagePct =
        maxTokens && maxTokens > 0
          ? Math.min(100, Math.round((breakdown.totalTokens / maxTokens) * 100))
          : undefined;
      latestTelemetry = {
        ...latestTelemetry,
        contextWindow: {
          usedTokens: breakdown.totalTokens,
          ...(maxTokens ? { maxTokens } : {}),
          ...(typeof usagePct === 'number' ? { usagePct } : {}),
          role: breakdown.role,
          ...(breakdown.model ? { model: breakdown.model } : {}),
        },
      };
      scheduleLivePatch({ telemetry: latestTelemetry });
    };

    const handleSpecUpdated = (spec: unknown) => {
      const s = spec as Partial<SpecSession> | undefined;
      const patch: Partial<Omit<FactoryJob, 'id' | 'createdAt'>> = {};
      let stageChanged = false;
      if (s?.id && s.id !== capturedSpecId) {
        capturedSpecId = s.id;
        patch.specId = s.id;
      }
      if (s?.currentStage && s.currentStage !== capturedStage) {
        const nowStageMs = Date.now();
        if (capturedStage) {
          stageTimingsMs[capturedStage] =
            (stageTimingsMs[capturedStage] ?? 0) + Math.max(0, nowStageMs - stageEnteredAtMs);
        }
        capturedStage = s.currentStage;
        stageEnteredAtMs = nowStageMs;
        patch.currentStage = s.currentStage;
        patch.stageTimingsMs = { ...stageTimingsMs };
        stageChanged = true;
      }
      if (s?.prUrl && s.prUrl !== capturedPrUrl) {
        capturedPrUrl = s.prUrl;
        patch.prUrl = s.prUrl;
      }
      if (s?.featureBranch && s.featureBranch !== capturedBranch) {
        capturedBranch = s.featureBranch;
        patch.branchName = s.featureBranch;
      }
      if (Object.keys(patch).length > 0) {
        scheduleLivePatch(patch, stageChanged);
      }
    };

    const activeProvider = resolveProviderName(providerName, harnessConfig?.provider);
    const provider = createUnifiedLlmProvider({
      provider: activeProvider,
      workingDirectory: this.workspaceRoot,
      modelOverride,
      tierModels: harnessConfig?.models,
      sandbox: harnessConfig?.sandbox,
      onUsage: (u) => {
        const summary = usageTracker.recordUsage({ ...u, provider: activeProvider });
        handleUsageUpdated(summary);
      },
    });

    const flowWorkerEntry = this.isolateJobs
      ? resolveFlowWorkerEntry(this.workspaceRoot)
      : undefined;

    try {
      if (flowWorkerEntry) {
        let handle: FlowProcessHandle | undefined;
        handle = launchFlowProcessBridge({
          flowId: 'factory-sdd',
          userRequest: job.featureRequest,
          workspaceRoot: this.workspaceRoot,
          devOrg: job.devOrg ?? this.defaultDevOrg,
          baseBranch,
          options: {
            attachedFiles: job.attachedFiles,
            useWorktrees: true,
            autoApproveSpec: job.autoApproveSpec,
          },
          abortSignal: signal,
          workerEntryPath: flowWorkerEntry,
          completionDriver: (messages, tools, tier, meta) =>
            provider(messages, tools, tier, meta),
          emitEvent: (ev) => {
            if (ev.type === 'markdown') {
              handleLog(ev.chunk);
            } else if (ev.type === 'status') {
              handleLog(`[progress] ${ev.message}\n`);
              handleProgress(ev.message);
            } else if (ev.type === 'tool_activity') {
              handleToolActivity(ev);
            } else if (ev.type === 'model_used') {
              handleModelUsed(ev);
            } else if (ev.type === 'context_window') {
              handleContextWindow(ev.breakdown);
            } else if (ev.type === 'spec_updated') {
              handleSpecUpdated(ev.spec);
            } else if (ev.type === 'workflow_usage') {
              handleUsageUpdated(ev.usage);
            } else if (ev.type === 'gate_request') {
              if (ev.isDeployGate) {
                handleLog(
                  `[gate:blocked] Deploy gate "${ev.title}" cannot be auto-approved in isolated worker mode.\n`
                );
                handle?.resolveGate(
                  ev.gateId,
                  ev.kind === 'approval' ? false : { action: 'cancel' }
                );
              } else if (ev.kind === 'approval') {
                handleLog(`[gate:approved] ${ev.title}\n`);
                handle?.resolveGate(ev.gateId, true);
              } else if (ev.kind === 'review') {
                handleLog(`[review-gate:approved] ${ev.title}\n`);
                handle?.resolveGate(ev.gateId, { action: 'approve' });
              } else {
                const resolved =
                  ev.defaultValue ??
                  ev.choices?.[0] ??
                  'Proceed with best-practice defaults based on the provided specification.';
                handleLog(`[prompt:auto] ${ev.title} -> ${resolved}\n`);
                handle?.resolveGate(ev.gateId, resolved);
              }
            }
          },
        });
        await handle.done;
      } else {
        const adapter = new HeadlessHostAdapter({
          workspaceRoot: this.workspaceRoot,
          devOrg: job.devOrg ?? this.defaultDevOrg,
          baseBranch,
          useWorktrees: true,
          signal,
          completionDriver: (messages, tools, tier, meta) =>
            provider(messages, tools, tier, meta),
          onLog: handleLog,
          onProgress: handleProgress,
          onToolActivity: handleToolActivity,
          onModelUsed: handleModelUsed,
          onContextWindow: handleContextWindow,
          onSpecUpdated: handleSpecUpdated,
          onUsageUpdated: handleUsageUpdated,
        });

        const wrappedAdapter = liveFriction.wrapAdapter(adapter);
        await runFlowPipeline(job.featureRequest, wrappedAdapter, {
          flowMode: 'factory-sdd',
          attachedFiles: job.attachedFiles,
          useWorktrees: true,
          autoApproveSpec: job.autoApproveSpec,
        });
      }

      const endMs = Date.now();
      if (capturedStage && capturedStage !== 'completed') {
        stageTimingsMs[capturedStage] =
          (stageTimingsMs[capturedStage] ?? 0) + Math.max(0, endMs - stageEnteredAtMs);
      }
      const costUsd = latestUsage ? estimateRunCostUsd(latestUsage) : undefined;
      return {
        status: capturedPrUrl ? 'pr_opened' : 'completed',
        specId: capturedSpecId,
        currentStage: capturedStage ?? 'completed',
        stageTimingsMs: Object.keys(stageTimingsMs).length > 0 ? { ...stageTimingsMs } : undefined,
        prUrl: capturedPrUrl,
        branchName: capturedBranch,
        costUsd,
        usageSummary: latestUsage,
      };
    } catch (err: unknown) {
      const endMs = Date.now();
      if (capturedStage) {
        stageTimingsMs[capturedStage] =
          (stageTimingsMs[capturedStage] ?? 0) + Math.max(0, endMs - stageEnteredAtMs);
      }
      const costUsd = latestUsage ? estimateRunCostUsd(latestUsage) : undefined;
      const msg = err instanceof Error ? err.message : String(err);
      if (capturedPrUrl) {
        return {
          status: 'draft_pr',
          specId: capturedSpecId,
          currentStage: capturedStage,
          stageTimingsMs: Object.keys(stageTimingsMs).length > 0 ? { ...stageTimingsMs } : undefined,
          prUrl: capturedPrUrl,
          branchName: capturedBranch,
          costUsd,
          usageSummary: latestUsage,
          error: msg,
        };
      }
      return {
        status: 'failed',
        specId: capturedSpecId,
        currentStage: capturedStage,
        stageTimingsMs: Object.keys(stageTimingsMs).length > 0 ? { ...stageTimingsMs } : undefined,
        branchName: capturedBranch,
        costUsd,
        usageSummary: latestUsage,
        error: msg,
      };
    } finally {
      if (capturedSpecId && harnessConfig?.selfHealing?.enabled !== false && !signal.aborted) {
        try {
          const session = await loadSpecSession(this.workspaceRoot, capturedSpecId).catch(() => undefined);
          if (session) {
            const report = collectFrictionFromSession(session, liveFriction.getMoments(), 'SDD');
            if (report.moments.length > 0) {
              const evalResult = await evaluateRunFriction(
                this.workspaceRoot,
                report,
                (messages, tools, _tier, meta) => provider(messages, tools, 'fast', meta)
              );
              if (evalResult.createdProposals.length > 0) {
                logBuffer.push(
                  `[improvements] Generated ${evalResult.createdProposals.length} improvement proposal(s).\n`
                );
                const all = await listImprovementProposals(this.workspaceRoot).catch(() => []);
                this.onImprovementsUpdated?.(all);
              }
            }
          }
        } catch {
          // Never fail a factory job due to post-run evaluation
        }
      }
      liveClosed = true;
      if (livePatchTimer) clearTimeout(livePatchTimer);
      pendingPatch = {};
      await inFlightLiveWrite;
      if (flushTimer) clearTimeout(flushTimer);
      flushLogs();
      await provider.dispose().catch(() => {});
    }
  }
}
