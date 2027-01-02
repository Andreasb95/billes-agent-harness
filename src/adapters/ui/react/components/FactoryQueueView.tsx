import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  FolderInput,
  Plus,
  RefreshCw,
  RotateCcw,
  Square,
  Terminal,
  Trash2,
  XCircle,
} from 'lucide-react';
import type { FactoryJob } from '../../../../core/jobQueue';
import type { FactoryOrgMode, ScratchOrgPoolStatus } from '../../../../core/scratchOrgPool';
import type { SpecSession, SpecStage } from '../../../../core/specStore';
import type { AgentUsageRecord } from '../../../../core/usageTracker';
import type { WorkerPoolStatus } from '../../../../core/workerPool';
import type { SfOrgInfo } from '../../../../tools/sfOrgUtils';
import { fetchFromHost } from '../transport';
import { MarkdownView } from './MarkdownView';

interface FactoryQueueViewProps {
  orgs: SfOrgInfo[];
  branches?: string[];
  currentBranch?: string;
  initialWorker?: WorkerPoolStatus & { pid?: number; memoryMb?: number };
  factoryJobs?: FactoryJob[];
  factoryWorker?: WorkerPoolStatus;
  factoryUpdateSeq?: number;
  onToast: (message: string, variant?: 'info' | 'success' | 'error') => void;
}

interface JobDetailResponse {
  job: FactoryJob;
  spec?: SpecSession;
  log: string;
}

type JobFilter = 'all' | 'active' | 'completed' | 'failed';

const STATUS_COLORS: Record<FactoryJob['status'], string> = {
  queued: 'var(--text-muted, #94a3b8)',
  running: 'var(--accent, #0ea5e9)',
  pr_opened: 'var(--status-success, #22c55e)',
  completed: 'var(--status-success, #22c55e)',
  draft_pr: 'var(--status-warn, #f59e0b)',
  failed: 'var(--status-danger, #ef4444)',
  dead_letter: 'var(--status-danger, #dc2626)',
  cancelled: 'var(--text-muted, #64748b)',
};

const STAGE_ORDER: SpecStage[] = [
  'business-developer',
  'architect',
  'branch-and-sync',
  'development-and-test',
  'review',
  'deploy',
  'completed',
];

const STAGE_LABELS: Record<SpecStage, string> = {
  'business-developer': 'Business Dev',
  architect: 'Architect',
  'branch-and-sync': 'Branch & Sync',
  'development-and-test': 'Dev & Test',
  review: 'Review',
  deploy: 'Deploy',
  completed: 'Completed',
};

function formatUsd(cost?: number): string {
  if (typeof cost !== 'number' || Number.isNaN(cost)) return '$0.00';
  if (cost >= 1) return `$${cost.toFixed(2)}`;
  if (cost === 0) return '$0.00';
  return `$${cost.toFixed(4)}`;
}

function formatTokens(count?: number): string {
  const n = count ?? 0;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function formatMsDuration(ms?: number): string {
  if (typeof ms !== 'number' || Number.isNaN(ms) || ms <= 0) return '—';
  const sec = Math.max(1, Math.round(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const remSec = sec % 60;
  if (min < 60) return `${min}m ${remSec}s`;
  const hr = Math.floor(min / 60);
  return `${hr}h ${min % 60}m`;
}

function formatDuration(startIso?: string, endIso?: string, nowMs: number = Date.now()): string {
  if (!startIso) return '—';
  const startMs = Date.parse(startIso);
  if (Number.isNaN(startMs)) return '—';
  const endMs = endIso ? Date.parse(endIso) : nowMs;
  const sec = Math.max(0, Math.floor((endMs - startMs) / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const remSec = sec % 60;
  if (min < 60) return `${min}m ${remSec}s`;
  const hr = Math.floor(min / 60);
  return `${hr}h ${min % 60}m`;
}

function estimateAgentCostUsd(rec: AgentUsageRecord): number {
  const uncachedInput = Math.max(0, rec.inputTokens - rec.cacheReadTokens);
  if (rec.inputTokens > 0 || rec.outputTokens > 0) {
    return (uncachedInput * 3 + rec.cacheReadTokens * 0.3 + rec.outputTokens * 15) / 1_000_000;
  }
  if (rec.aiCredits > 0) {
    return rec.aiCredits * 0.04;
  }
  return 0;
}

function getEffectiveStage(job: FactoryJob, spec?: SpecSession): SpecStage | undefined {
  if (job.currentStage) return job.currentStage;
  if (spec?.currentStage) return spec.currentStage;
  if (job.status === 'completed' || job.status === 'pr_opened') return 'completed';
  return undefined;
}

type LogSegment =
  | {
      kind: 'event';
      tag: 'progress' | 'auto' | 'approved' | 'blocked' | 'error';
      label: string;
      text: string;
    }
  | {
      kind: 'markdown';
      content: string;
    };

const EVENT_LINE_RE =
  /^\[(progress|prompt:auto|gate:approved|review-gate:approved|gate:blocked|review-gate:blocked)\]\s*(.*)$/i;

function parseLogSegments(rawLog: string): LogSegment[] {
  if (!rawLog) return [];
  const lines = rawLog.split(/\r?\n/);
  const segments: LogSegment[] = [];
  let mdBuffer: string[] = [];

  const flushMd = () => {
    const joined = mdBuffer.join('\n').trim();
    mdBuffer = [];
    if (joined) {
      segments.push({ kind: 'markdown', content: joined });
    }
  };

  for (const line of lines) {
    const match = line.match(EVENT_LINE_RE);
    if (match) {
      flushMd();
      const rawTag = match[1].toLowerCase();
      const text = match[2].trim();
      if (rawTag === 'progress') {
        segments.push({ kind: 'event', tag: 'progress', label: 'PROGRESS', text });
      } else if (rawTag === 'prompt:auto') {
        segments.push({ kind: 'event', tag: 'auto', label: 'AUTO', text });
      } else if (rawTag.endsWith('approved')) {
        segments.push({ kind: 'event', tag: 'approved', label: 'APPROVED', text });
      } else {
        segments.push({ kind: 'event', tag: 'blocked', label: 'BLOCKED', text });
      }
      continue;
    }
    if (/^(?:Error:|Failures detected|Failed to )/i.test(line.trim())) {
      flushMd();
      segments.push({ kind: 'event', tag: 'error', label: 'ERROR', text: line.trim() });
      continue;
    }
    mdBuffer.push(line);
  }
  flushMd();
  return segments;
}

const EVENT_TAG_COLORS: Record<Extract<LogSegment, { kind: 'event' }>['tag'], string> = {
  progress: 'var(--status-info, #3b82f6)',
  auto: 'var(--status-purple, #a855f7)',
  approved: 'var(--status-success, #22c55e)',
  blocked: 'var(--status-warn, #f59e0b)',
  error: 'var(--status-danger, #ef4444)',
};

const FactoryQueueViewInner: React.FC<FactoryQueueViewProps> = ({
  orgs,
  branches = [],
  currentBranch,
  initialWorker,
  factoryJobs,
  factoryWorker,
  factoryUpdateSeq,
  onToast,
}) => {
  const [jobs, setJobs] = useState<FactoryJob[]>(factoryJobs ?? []);
  const [worker, setWorker] = useState<WorkerPoolStatus>(
    factoryWorker ??
      initialWorker ?? {
        running: false,
        workerPoolId: 'idle',
        concurrency: 0,
        autoScale: true,
        maxConcurrency: 8,
        activeJobIds: [],
        processedCount: 0,
      }
  );
  const [restartingWorker, setRestartingWorker] = useState(false);
  const [maxWorkers, setMaxWorkers] = useState(8);
  const [workerDevOrg, setWorkerDevOrg] = useState('');
  const [title, setTitle] = useState('');
  const [featureRequest, setFeatureRequest] = useState('');
  const [baseBranch, setBaseBranch] = useState('');
  const [orgMode, setOrgMode] = useState<FactoryOrgMode>('sandbox');
  const [jobDevOrg, setJobDevOrg] = useState('');
  const [scratchPoolStatus, setScratchPoolStatus] = useState<ScratchOrgPoolStatus | null>(null);
  const [pruningPool, setPruningPool] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [enqueueOpen, setEnqueueOpen] = useState(true);
  const [filter, setFilter] = useState<JobFilter>('all');
  const [nowMs, setNowMs] = useState(() => Date.now());

  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [selectedDetail, setSelectedDetail] = useState<JobDetailResponse | null>(null);
  const [toolActivityOpen, setToolActivityOpen] = useState(false);
  const [logViewMode, setLogViewMode] = useState<'formatted' | 'raw'>('formatted');
  const [logFilter, setLogFilter] = useState<'all' | 'events' | 'errors'>('all');
  const logContainerRef = useRef<HTMLDivElement | null>(null);
  const shouldAutoScrollRef = useRef(true);
  const lastSseUpdateMsRef = useRef<number>(0);

  const nonProdOrgs = orgs.filter((o) => {
    const typeLower = (o.type || '').toLowerCase();
    return (
      o.isSandbox ||
      o.isScratch ||
      typeLower.includes('sandbox') ||
      typeLower.includes('scratch') ||
      typeLower.includes('developer')
    );
  });

  const fetchScratchPoolStatus = useCallback(async (syncDefaultMode = false) => {
    try {
      const res = await fetchFromHost<ScratchOrgPoolStatus>('/api/factory/scratch-pool');
      if (res) {
        setScratchPoolStatus(res);
        if (syncDefaultMode && (res.orgMode === 'sandbox' || res.orgMode === 'scratch-org-pool')) {
          setOrgMode(res.orgMode);
        }
      }
    } catch {
      // Ignore transient scratch pool status errors
    }
  }, []);

  const refresh = useCallback(async () => {
    try {
      const data = await fetchFromHost<{ jobs: FactoryJob[]; worker: WorkerPoolStatus }>(
        '/api/factory/jobs'
      );
      if (data) {
        setJobs(data.jobs ?? []);
        if (data.worker) {
          setWorker(data.worker);
        }
      }
    } catch {
      // Ignore transient poll errors
    }
    void fetchScratchPoolStatus(false);
  }, [fetchScratchPoolStatus]);

  // Consume SSE factory_updated snapshots immediately
  useEffect(() => {
    if (!factoryUpdateSeq) return;
    lastSseUpdateMsRef.current = Date.now();
    if (factoryJobs !== undefined) {
      setJobs(factoryJobs);
    }
    if (factoryWorker !== undefined) {
      setWorker(factoryWorker);
    }
  }, [factoryUpdateSeq, factoryJobs, factoryWorker]);

  // Initial fetch on mount
  useEffect(() => {
    void refresh();
    void fetchScratchPoolStatus(true);
  }, [refresh, fetchScratchPoolStatus]);

  // Refresh pool status when switching to Scratch Org Pool mode
  useEffect(() => {
    if (orgMode === 'scratch-org-pool') {
      void fetchScratchPoolStatus(false);
    }
  }, [orgMode, fetchScratchPoolStatus]);

  const hasRunningJobs = jobs.some((j) => j.status === 'running');

  // Slow 15s fallback reconciliation timer ONLY when SSE is stale or actively running
  useEffect(() => {
    const timer = setInterval(() => {
      const sseStale = Date.now() - lastSseUpdateMsRef.current >= 15_000;
      if (sseStale || hasRunningJobs || worker.running) {
        void refresh();
      }
    }, 15_000);
    return () => clearInterval(timer);
  }, [refresh, hasRunningJobs, worker.running]);

  // Auto-select the first running or most recent job in the master-detail view
  useEffect(() => {
    if (jobs.length === 0) {
      setSelectedJobId(null);
      return;
    }
    if (!selectedJobId || !jobs.some((j) => j.id === selectedJobId)) {
      const preferred = jobs.find((j) => j.status === 'running') ?? jobs[0];
      setSelectedJobId(preferred.id);
    }
  }, [jobs, selectedJobId]);

  // 1s live duration/burn-rate tick ONLY while at least one job is running
  useEffect(() => {
    if (!hasRunningJobs) return;
    const tick = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [hasRunningJobs]);

  const fetchJobDetail = useCallback(async (jobId: string) => {
    try {
      const res = await fetchFromHost<JobDetailResponse>(
        `/api/factory/jobs/detail?id=${encodeURIComponent(jobId)}`
      );
      if (res) {
        setSelectedDetail(res);
      }
    } catch {
      // Ignore transient detail poll errors
    }
  }, []);

  const selectedJob = useMemo(
    () => (selectedJobId ? jobs.find((j) => j.id === selectedJobId) : undefined),
    [jobs, selectedJobId]
  );
  const selectedJobStatus = selectedJob?.status;
  const selectedJobUpdatedAt = selectedJob?.updatedAt;
  const isSelectedJobActive = selectedJobStatus === 'running' || selectedJobStatus === 'queued';

  useEffect(() => {
    shouldAutoScrollRef.current = true;
  }, [selectedJobId]);

  // Fetch job detail once when selectedJobId changes or when SSE updates its status/updatedAt
  useEffect(() => {
    if (!selectedJobId) {
      setSelectedDetail(null);
      return;
    }
    void fetchJobDetail(selectedJobId);
  }, [selectedJobId, selectedJobStatus, selectedJobUpdatedAt, fetchJobDetail]);

  // Only poll detail logs every 3000ms while the selected job is actively running or queued
  useEffect(() => {
    if (!selectedJobId || !isSelectedJobActive) {
      return;
    }
    const timer = setInterval(() => {
      void fetchJobDetail(selectedJobId);
    }, 3000);
    return () => clearInterval(timer);
  }, [selectedJobId, isSelectedJobActive, fetchJobDetail]);

  useEffect(() => {
    const el = logContainerRef.current;
    if (!el || !shouldAutoScrollRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [selectedDetail?.log, logViewMode, logFilter]);

  const summary = useMemo(() => {
    let queued = 0;
    let running = 0;
    let completed = 0;
    let prOpened = 0;
    let failed = 0;
    let totalCostUsd = 0;
    let activeCostUsd = 0;
    let prCostUsd = 0;
    let wastedCostUsd = 0;
    let totalTokens = 0;
    let totalInputTokens = 0;
    let totalCacheReadTokens = 0;
    let totalCalls = 0;
    let totalToolCalls = 0;
    let cycleTimeSumMs = 0;
    let cycleTimeCount = 0;

    const roleMap = new Map<string, { costUsd: number; calls: number }>();
    const modelMap = new Map<string, { costUsd: number; calls: number }>();
    const stageMap = new Map<SpecStage, { sumMs: number; count: number }>();
    let activeBurnRateUsdPerHr = 0;
    let activeTokPerMin = 0;

    for (const j of jobs) {
      if (j.status === 'queued') queued += 1;
      else if (j.status === 'running') running += 1;
      else if (j.status === 'completed' || j.status === 'pr_opened' || j.status === 'draft_pr') {
        completed += 1;
        if (j.status === 'pr_opened') {
          prOpened += 1;
          prCostUsd += j.costUsd ?? 0;
        }
      } else if (j.status === 'failed' || j.status === 'cancelled') {
        failed += 1;
        wastedCostUsd += j.costUsd ?? 0;
      }

      const cost = j.costUsd ?? 0;
      totalCostUsd += cost;
      if (j.status === 'running') {
        activeCostUsd += cost;
        if (j.startedAt) {
          const elapsedMin = Math.max(0.1, (nowMs - Date.parse(j.startedAt)) / 60_000);
          activeBurnRateUsdPerHr += (cost / elapsedMin) * 60;
          if (j.usageSummary) {
            activeTokPerMin +=
              (j.usageSummary.totalInputTokens + j.usageSummary.totalOutputTokens) / elapsedMin;
          }
        }
      }

      if (j.startedAt && j.finishedAt) {
        const dur = Date.parse(j.finishedAt) - Date.parse(j.startedAt);
        if (!Number.isNaN(dur) && dur >= 0) {
          cycleTimeSumMs += dur;
          cycleTimeCount += 1;
        }
      }

      if (j.usageSummary) {
        totalTokens += j.usageSummary.totalInputTokens + j.usageSummary.totalOutputTokens;
        totalInputTokens += j.usageSummary.totalInputTokens;
        totalCacheReadTokens += j.usageSummary.totalCacheReadTokens;
        totalCalls += j.usageSummary.totalCalls;
        totalToolCalls += j.usageSummary.totalToolCalls;
        for (const rec of Object.values(j.usageSummary.byAgent)) {
          const agentCost = estimateAgentCostUsd(rec);
          const prev = roleMap.get(rec.role) ?? { costUsd: 0, calls: 0 };
          prev.costUsd += agentCost;
          prev.calls += rec.calls;
          roleMap.set(rec.role, prev);

          if (rec.model) {
            const mPrev = modelMap.get(rec.model) ?? { costUsd: 0, calls: 0 };
            mPrev.costUsd += agentCost;
            mPrev.calls += rec.calls;
            modelMap.set(rec.model, mPrev);
          }
        }
      }

      if (j.stageTimingsMs) {
        for (const stage of STAGE_ORDER) {
          const ms = j.stageTimingsMs[stage];
          if (typeof ms === 'number' && ms > 0) {
            const prev = stageMap.get(stage) ?? { sumMs: 0, count: 0 };
            prev.sumMs += ms;
            prev.count += 1;
            stageMap.set(stage, prev);
          }
        }
      }
    }

    const finishedTotal = completed + failed;
    const prConversionPct = finishedTotal > 0 ? Math.round((prOpened / finishedTotal) * 100) : 0;
    const avgCostPerPrUsd = prOpened > 0 ? prCostUsd / prOpened : 0;
    const avgCycleTimeMs = cycleTimeCount > 0 ? cycleTimeSumMs / cycleTimeCount : 0;
    const estimatedQueueDrainMs =
      queued > 0 && avgCycleTimeMs > 0
        ? Math.round((queued * avgCycleTimeMs) / Math.max(1, worker.concurrency || 1))
        : 0;
    const cacheHitPct =
      totalInputTokens > 0 ? Math.round((totalCacheReadTokens / totalInputTokens) * 100) : 0;
    const cacheSavingsUsd = (totalCacheReadTokens * (3 - 0.3)) / 1_000_000;

    const roleCosts = Array.from(roleMap.entries())
      .map(([role, v]) => ({ role, costUsd: v.costUsd, calls: v.calls }))
      .sort((a, b) => b.costUsd - a.costUsd);

    const modelCosts = Array.from(modelMap.entries())
      .map(([model, v]) => ({ model, costUsd: v.costUsd, calls: v.calls }))
      .sort((a, b) => b.costUsd - a.costUsd);

    const stageAverages = STAGE_ORDER.map((stage) => {
      const entry = stageMap.get(stage);
      return entry && entry.count > 0
        ? { stage, avgMs: entry.sumMs / entry.count, count: entry.count }
        : null;
    }).filter((x): x is { stage: SpecStage; avgMs: number; count: number } => x !== null);

    return {
      queued,
      running,
      completed,
      prOpened,
      finishedTotal,
      prConversionPct,
      failed,
      totalCostUsd,
      activeCostUsd,
      avgCostPerPrUsd,
      wastedCostUsd,
      avgCycleTimeMs,
      estimatedQueueDrainMs,
      totalTokens,
      cacheHitPct,
      cacheSavingsUsd,
      totalCalls,
      totalToolCalls,
      roleCosts,
      modelCosts,
      activeBurnRateUsdPerHr,
      activeTokPerMin,
      stageAverages,
    };
  }, [jobs, worker.concurrency, nowMs]);

  const filteredJobs = useMemo(() => {
    if (filter === 'all') return jobs;
    if (filter === 'active') return jobs.filter((j) => j.status === 'running' || j.status === 'queued');
    if (filter === 'completed') {
      return jobs.filter((j) => j.status === 'completed' || j.status === 'pr_opened' || j.status === 'draft_pr');
    }
    return jobs.filter((j) => j.status === 'failed' || j.status === 'cancelled');
  }, [jobs, filter]);

  const handlePruneScratchPool = async () => {
    if (pruningPool) return;
    setPruningPool(true);
    try {
      const res = await fetchFromHost<{ pruned: unknown; status?: ScratchOrgPoolStatus }>(
        '/api/factory/scratch-pool/prune',
        { method: 'POST' }
      );
      if (res?.status) {
        setScratchPoolStatus(res.status);
      } else {
        await fetchScratchPoolStatus(false);
      }
      const prunedCount = Array.isArray(res?.pruned)
        ? res.pruned.length
        : typeof res?.pruned === 'number'
          ? res.pruned
          : 0;
      onToast(
        prunedCount > 0
          ? `Pruned ${prunedCount} expired scratch org(s) from pool`
          : 'No expired scratch orgs to prune',
        'info'
      );
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : 'Failed to prune scratch org pool', 'error');
    } finally {
      setPruningPool(false);
    }
  };

  const handleEnqueue = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!featureRequest.trim()) return;
    setSubmitting(true);
    try {
      const res = await fetchFromHost<{ job: FactoryJob; jobs: FactoryJob[] }>(
        '/api/factory/jobs',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: title.trim() || undefined,
            featureRequest: featureRequest.trim(),
            baseBranch: baseBranch.trim() || undefined,
            orgMode,
            devOrg: orgMode === 'sandbox' ? (jobDevOrg || workerDevOrg).trim() || undefined : undefined,
            autoApproveSpec: true,
            autoStart: true,
            maxWorkers,
          }),
        }
      );
      if (res) {
        setJobs(res.jobs);
        setSelectedJobId(res.job.id);
        setTitle('');
        setFeatureRequest('');
        void refresh();
        onToast(`Enqueued "${res.job.title}" — worker started`, 'success');
      }
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : 'Failed to enqueue spec', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleIngest = async () => {
    try {
      const res = await fetchFromHost<{ ingested: FactoryJob[]; jobs: FactoryJob[] }>(
        '/api/factory/jobs/ingest',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            devOrg: workerDevOrg.trim() || undefined,
            autoStart: true,
            maxWorkers,
          }),
        }
      );
      if (res) {
        setJobs(res.jobs);
        void refresh();
        onToast(`Ingested ${res.ingested.length} spec(s) from .harness/inbox/`, 'success');
      }
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : 'Failed to ingest inbox', 'error');
    }
  };

  const handleWorkerToggle = async () => {
    try {
      const action = worker.running ? 'stop' : 'start';
      const res = await fetchFromHost<{ worker: WorkerPoolStatus }>('/api/factory/worker', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          autoScale: true,
          concurrency: maxWorkers,
          devOrg: workerDevOrg.trim() || undefined,
        }),
      });
      if (res) {
        setWorker(res.worker);
        onToast(
          res.worker.running
            ? `Factory Worker Pool started (auto-scale up to ${res.worker.maxConcurrency ?? maxWorkers})`
            : 'Factory Worker Pool stopped',
          'info'
        );
      }
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : 'Failed to toggle worker', 'error');
    }
  };

  const handleWorkerRestart = async () => {
    if (restartingWorker) return;
    setRestartingWorker(true);
    try {
      await fetchFromHost<{ worker: WorkerPoolStatus }>('/api/factory/worker', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'stop' }),
      });
      const res = await fetchFromHost<{ worker: WorkerPoolStatus }>('/api/factory/worker', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'start',
          autoScale: true,
          concurrency: maxWorkers,
          devOrg: workerDevOrg.trim() || undefined,
        }),
      });
      if (res) {
        setWorker(res.worker);
        onToast(
          res.worker.running
            ? `Factory Worker Pool restarted (auto-scale up to ${res.worker.maxConcurrency ?? maxWorkers})`
            : 'Factory Worker Pool restarted',
          'info'
        );
      }
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : 'Failed to restart worker', 'error');
    } finally {
      setRestartingWorker(false);
    }
  };

  const handleJobAction = async (jobId: string, action: 'retry' | 'cancel' | 'delete') => {
    try {
      const res = await fetchFromHost<{ jobs: FactoryJob[] }>('/api/factory/jobs/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jobId,
          action,
          ...(action === 'retry'
            ? {
                autoStart: true,
                maxWorkers,
                devOrg: workerDevOrg.trim() || undefined,
              }
            : {}),
        }),
      });
      if (res) {
        setJobs(res.jobs);
        if (action === 'delete' && selectedJobId === jobId) {
          setSelectedJobId(null);
        } else if (selectedJobId === jobId) {
          void fetchJobDetail(jobId);
        }
        if (action === 'retry') {
          void refresh();
          onToast('Job re-queued — worker started.', 'success');
        } else if (action === 'cancel') {
          onToast('Job cancelled.', 'info');
        } else if (action === 'delete') {
          onToast('Job deleted.', 'info');
        }
      }
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : `Failed to ${action} job`, 'error');
    }
  };

  // Active selected job for Right Detail Pane
  const fallbackJob = selectedJobId ? jobs.find((j) => j.id === selectedJobId) : undefined;
  const activeJob = selectedDetail?.job?.id === selectedJobId ? selectedDetail.job : fallbackJob;
  const activeSpec = selectedDetail?.job?.id === selectedJobId ? selectedDetail.spec : undefined;
  const activeLog = selectedDetail?.job?.id === selectedJobId ? selectedDetail.log : '';

  const effectiveStage = activeJob ? getEffectiveStage(activeJob, activeSpec) : undefined;
  const activeStageIdx = effectiveStage ? STAGE_ORDER.indexOf(effectiveStage) : -1;
  const activeUsage = activeJob?.usageSummary ?? activeSpec?.usageSummary;
  const activeTotalTokens = activeUsage ? activeUsage.totalInputTokens + activeUsage.totalOutputTokens : 0;
  const activeAgentRecords = activeUsage ? Object.values(activeUsage.byAgent) : [];

  const workerProcessMeta = worker as WorkerPoolStatus & { pid?: number; memoryMb?: number };
  const workerPid = typeof workerProcessMeta.pid === 'number' ? workerProcessMeta.pid : undefined;
  const workerMemoryMb = typeof workerProcessMeta.memoryMb === 'number' ? workerProcessMeta.memoryMb : undefined;
  const workerUptime = worker.running && worker.startedAt ? formatDuration(worker.startedAt, undefined, nowMs) : undefined;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', padding: '4px 0' }}>
      {/* TOP FACTORY COMMAND BAR */}
      <div
        className="card"
        style={{
          padding: '12px 16px',
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '12px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <h3 style={{ margin: 0, fontSize: '15px', fontWeight: 700 }}>
                Software Factory Command Center
              </h3>
              <span
                style={{
                  fontSize: '11px',
                  fontFamily: 'var(--font-mono)',
                  padding: '2px 8px',
                  borderRadius: '6px',
                  border: `1px solid ${worker.running ? 'var(--status-success-border)' : 'var(--border-strong)'}`,
                  background: worker.running ? 'var(--status-success-bg)' : 'var(--bg-surface-2)',
                  color: worker.running ? 'var(--status-success-text)' : 'var(--text-muted)',
                }}
              >
                {worker.running
                  ? worker.activeJobIds.length > 0
                    ? `Running (${worker.activeJobIds.length} active)`
                    : 'Idle (Auto-scale)'
                  : 'Stopped'}
              </span>
            </div>
            <p style={{ margin: '2px 0 0', fontSize: '11px', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
              Auto-scale max {worker.maxConcurrency ?? maxWorkers} · Processed: {worker.processedCount}
              {worker.defaultDevOrg ? ` · Sandbox: ${worker.defaultDevOrg}` : ''}
              {workerPid !== undefined ? ` · PID: ${workerPid}` : ''}
              {workerMemoryMb !== undefined ? ` · Mem: ${Math.round(workerMemoryMb)} MB` : ''}
              {workerUptime ? ` · Uptime: ${workerUptime}` : ''}
            </p>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <label
            style={{ fontSize: '11px', display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--text-muted)' }}
            title="Maximum number of parallel auto-scaled workers (default: 8)"
          >
            MAX WORKERS
            <input
              type="number"
              min={1}
              max={64}
              value={worker.running ? (worker.maxConcurrency ?? maxWorkers) : maxWorkers}
              disabled={worker.running}
              onChange={(e) => setMaxWorkers(Math.max(1, Math.min(64, Number(e.target.value) || 1)))}
              style={{ width: '56px', padding: '4px 6px', borderRadius: '6px', fontSize: '12px' }}
            />
          </label>
          <label style={{ fontSize: '11px', display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--text-muted)' }}>
            SANDBOX
            <select
              value={workerDevOrg}
              disabled={worker.running}
              onChange={(e) => setWorkerDevOrg(e.target.value)}
              style={{ padding: '4px 8px', borderRadius: '6px', maxWidth: '170px', fontSize: '12px' }}
              title="Default sandbox/scratch org used by Factory Workers when a job has no org specified"
            >
              <option value="">(Offline / Per-Job)</option>
              {nonProdOrgs.map((o) => {
                const key = o.alias || o.username;
                return (
                  <option key={key} value={key}>
                    {key}{o.isDefault ? ' (default)' : ''} ({o.type})
                  </option>
                );
              })}
            </select>
          </label>
          <button
            type="button"
            className="btn-secondary"
            onClick={handleIngest}
            title="Scan .harness/inbox/ for .md spec files"
            style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '12px' }}
          >
            <FolderInput size={13} />
            Ingest Inbox
          </button>
          <button
            type="button"
            className="btn-secondary"
            onClick={() => void refresh()}
            title="Refresh queue"
          >
            <RefreshCw size={13} />
          </button>
          {worker.running && (
            <>
              <button
                type="button"
                className="btn-secondary"
                disabled={restartingWorker}
                onClick={() => void handleWorkerRestart()}
                title="Stop and restart the Factory Worker process"
                style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12px' }}
              >
                <RotateCcw size={13} />
                {restartingWorker ? 'Restarting...' : 'Restart Worker'}
              </button>
              <button
                type="button"
                className="btn-secondary"
                onClick={handleWorkerToggle}
                style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12px' }}
              >
                <Square size={13} />
                Stop Workers
              </button>
            </>
          )}
        </div>
      </div>

      {/* COMPACT 8-KPI COMMAND CENTER RIBBON + 3-COLUMN BREAKDOWNS */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '8px' }}>
          <div className="card" style={{ padding: '10px 12px' }}>
            <div style={{ fontSize: '10px', color: 'var(--text-muted)', letterSpacing: '0.04em' }}>WORKER POOL</div>
            <div style={{ fontSize: '14px', fontWeight: 700, fontFamily: 'var(--font-mono)', marginTop: '2px', color: worker.running ? 'var(--status-success-text)' : 'inherit' }}>
              {worker.running ? `${worker.activeJobIds.length} / ${worker.maxConcurrency ?? maxWorkers} Active` : 'Stopped'}
            </div>
          </div>
          <div className="card" style={{ padding: '10px 12px' }} title="Running · Queued · Done · Failed/Cancelled">
            <div style={{ fontSize: '10px', color: 'var(--text-muted)', letterSpacing: '0.04em' }}>QUEUE</div>
            <div style={{ fontSize: '13px', fontWeight: 700, fontFamily: 'var(--font-mono)', marginTop: '2px' }}>
              {summary.running} run · {summary.queued} queue · {summary.completed} done · {summary.failed} fail
            </div>
          </div>
          <div className="card" style={{ padding: '10px 12px' }}>
            <div style={{ fontSize: '10px', color: 'var(--text-muted)', letterSpacing: '0.04em' }}>FACTORY COST</div>
            <div style={{ fontSize: '14px', fontWeight: 700, fontFamily: 'var(--font-mono)', marginTop: '2px', color: 'var(--accent-text)' }}>
              {formatUsd(summary.totalCostUsd)}
              {summary.activeBurnRateUsdPerHr > 0 ? ` · ${formatUsd(summary.activeBurnRateUsdPerHr)}/h` : ''}
            </div>
          </div>
          <div className="card" style={{ padding: '10px 12px' }}>
            <div style={{ fontSize: '10px', color: 'var(--text-muted)', letterSpacing: '0.04em' }}>TELEMETRY</div>
            <div style={{ fontSize: '14px', fontWeight: 700, fontFamily: 'var(--font-mono)', marginTop: '2px' }}>
              {formatTokens(summary.totalTokens)}
              {summary.activeTokPerMin > 0 ? ` · ${formatTokens(Math.round(summary.activeTokPerMin))}/m` : ` · ${summary.totalCalls}c`}
            </div>
          </div>
          <div className="card" style={{ padding: '10px 12px' }}>
            <div style={{ fontSize: '10px', color: 'var(--text-muted)', letterSpacing: '0.04em' }}>PR CONVERSION</div>
            <div style={{ fontSize: '14px', fontWeight: 700, fontFamily: 'var(--font-mono)', marginTop: '2px', color: 'var(--status-success-text)' }}>
              {summary.finishedTotal > 0 ? `${summary.prConversionPct}% (${summary.prOpened}/${summary.finishedTotal})` : '—'}
            </div>
          </div>
          <div className="card" style={{ padding: '10px 12px' }}>
            <div style={{ fontSize: '10px', color: 'var(--text-muted)', letterSpacing: '0.04em' }}>AVG COST / PR</div>
            <div style={{ fontSize: '14px', fontWeight: 700, fontFamily: 'var(--font-mono)', marginTop: '2px' }}>
              {summary.prOpened > 0 ? formatUsd(summary.avgCostPerPrUsd) : '—'}
              {summary.wastedCostUsd > 0 ? ` (${formatUsd(summary.wastedCostUsd)} waste)` : ''}
            </div>
          </div>
          <div className="card" style={{ padding: '10px 12px' }}>
            <div style={{ fontSize: '10px', color: 'var(--text-muted)', letterSpacing: '0.04em' }}>CYCLE &amp; ETA</div>
            <div style={{ fontSize: '14px', fontWeight: 700, fontFamily: 'var(--font-mono)', marginTop: '2px' }}>
              {formatMsDuration(summary.avgCycleTimeMs)}
              {summary.estimatedQueueDrainMs > 0 ? ` · ETA ${formatMsDuration(summary.estimatedQueueDrainMs)}` : ''}
            </div>
          </div>
          <div className="card" style={{ padding: '10px 12px' }}>
            <div style={{ fontSize: '10px', color: 'var(--text-muted)', letterSpacing: '0.04em' }}>CACHE SAVINGS</div>
            <div style={{ fontSize: '14px', fontWeight: 700, fontFamily: 'var(--font-mono)', marginTop: '2px', color: 'var(--status-purple-text)' }}>
              {formatUsd(summary.cacheSavingsUsd)} ({summary.cacheHitPct}%)
            </div>
          </div>
        </div>

        {(summary.roleCosts.length > 0 || summary.modelCosts.length > 0 || summary.stageAverages.length > 0) && (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '8px', fontFamily: 'var(--font-mono)', fontSize: '11px' }}>
            {summary.roleCosts.length > 0 && (
              <div className="card" style={{ padding: '7px 12px', display: 'flex', justifyContent: 'space-between', gap: '8px', overflow: 'hidden' }}>
                <span style={{ color: 'var(--text-muted)', flexShrink: 0 }}>ROLE COST:</span>
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {summary.roleCosts.slice(0, 4).map((r) => `${r.role} ${formatUsd(r.costUsd)}`).join(' · ')}
                </span>
              </div>
            )}
            {summary.modelCosts.length > 0 && (
              <div className="card" style={{ padding: '7px 12px', display: 'flex', justifyContent: 'space-between', gap: '8px', overflow: 'hidden' }}>
                <span style={{ color: 'var(--text-muted)', flexShrink: 0 }}>MODEL MIX:</span>
                <span style={{ color: 'var(--accent-text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {summary.modelCosts.slice(0, 3).map((m) => `${m.model} ${formatUsd(m.costUsd)}`).join(' · ')}
                </span>
              </div>
            )}
            {summary.stageAverages.length > 0 && (
              <div className="card" style={{ padding: '7px 12px', display: 'flex', justifyContent: 'space-between', gap: '8px', overflow: 'hidden' }}>
                <span style={{ color: 'var(--text-muted)', flexShrink: 0 }}>STAGE AVG:</span>
                <span style={{ color: 'var(--status-success-text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {summary.stageAverages.map((s) => `${STAGE_LABELS[s.stage]} ${formatMsDuration(s.avgMs)}`).join(' · ')}
                </span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* OPTION A: MASTER-DETAIL SPLIT WORKSPACE */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))',
          gap: '12px',
          alignItems: 'start',
        }}
      >
        {/* LEFT MASTER RAIL: COLLAPSIBLE ENQUEUE + JOB QUEUE */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', minWidth: 0 }}>
          {/* Collapsible Enqueue Spec Form */}
          <div className="card" style={{ padding: '12px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <button
              type="button"
              onClick={() => setEnqueueOpen((o) => !o)}
              style={{
                background: 'transparent',
                border: 'none',
                padding: 0,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                color: 'var(--text-primary)',
                cursor: 'pointer',
                width: '100%',
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '13px', fontWeight: 700 }}>
                <Plus size={14} color="var(--accent)" />
                Enqueue Salesforce Spec
              </span>
              <span style={{ fontSize: '11px', fontFamily: 'var(--font-mono)', color: 'var(--text-muted)', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                {enqueueOpen ? 'HIDE' : 'SHOW'}
                {enqueueOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
              </span>
            </button>

            {enqueueOpen && (
              <form onSubmit={handleEnqueue} style={{ display: 'flex', flexDirection: 'column', gap: '8px', paddingTop: '4px' }}>
                <input
                  type="text"
                  placeholder="Optional title (derived from spec if empty)"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  style={{ width: '100%', padding: '7px 10px', borderRadius: '6px', fontSize: '12px' }}
                />
                {/* Org Mode Selector: Sandbox vs Scratch Org Pool */}
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '8px',
                    flexWrap: 'wrap',
                  }}
                >
                  <span
                    style={{
                      fontSize: '10px',
                      fontWeight: 700,
                      letterSpacing: '0.04em',
                      color: 'var(--text-muted)',
                      fontFamily: 'var(--font-mono)',
                    }}
                  >
                    ORG MODE
                  </span>
                  <div style={{ display: 'inline-flex', gap: '4px' }}>
                    <button
                      type="button"
                      className={orgMode === 'sandbox' ? 'btn-primary' : 'btn-secondary'}
                      onClick={() => setOrgMode('sandbox')}
                      style={{ fontSize: '11px', padding: '3px 9px' }}
                    >
                      Sandbox
                    </button>
                    <button
                      type="button"
                      className={orgMode === 'scratch-org-pool' ? 'btn-primary' : 'btn-secondary'}
                      onClick={() => setOrgMode('scratch-org-pool')}
                      style={{ fontSize: '11px', padding: '3px 9px' }}
                    >
                      Scratch Org Pool
                    </button>
                  </div>
                </div>

                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: orgMode === 'sandbox' ? '1fr 1fr' : '1fr',
                    gap: '8px',
                  }}
                >
                  {branches.length > 0 ? (
                    <select
                      value={baseBranch}
                      onChange={(e) => setBaseBranch(e.target.value)}
                      style={{ width: '100%', padding: '7px 8px', borderRadius: '6px', fontSize: '12px' }}
                      title="Base git branch to create worktree from"
                    >
                      <option value="">Base branch (default: main)</option>
                      {branches.map((b) => (
                        <option key={b} value={b}>
                          {b}{b === currentBranch ? ' (current)' : ''}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type="text"
                      placeholder="Base branch (main)"
                      value={baseBranch}
                      onChange={(e) => setBaseBranch(e.target.value)}
                      style={{ width: '100%', padding: '7px 8px', borderRadius: '6px', fontSize: '12px' }}
                    />
                  )}
                  {orgMode === 'sandbox' && (
                    <select
                      value={jobDevOrg}
                      onChange={(e) => setJobDevOrg(e.target.value)}
                      style={{ width: '100%', padding: '7px 8px', borderRadius: '6px', fontSize: '12px' }}
                      title="Optional sandbox override for this spec"
                    >
                      <option value="">
                        {workerDevOrg ? `Sandbox: ${workerDevOrg}` : 'Sandbox: Default'}
                      </option>
                      {nonProdOrgs.map((o) => {
                        const key = o.alias || o.username;
                        return (
                          <option key={key} value={key}>
                            {key}{o.isDefault ? ' (default)' : ''}
                          </option>
                        );
                      })}
                    </select>
                  )}
                </div>

                {orgMode === 'scratch-org-pool' && (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '8px',
                      flexWrap: 'wrap',
                      padding: '6px 10px',
                      borderRadius: '6px',
                      border: '1px solid var(--border-subtle)',
                      background: 'var(--bg-surface-2)',
                      fontSize: '11px',
                      fontFamily: 'var(--font-mono)',
                    }}
                  >
                    <span style={{ color: 'var(--text-muted)' }}>
                      Scratch Pool:{' '}
                      <strong style={{ color: 'var(--status-success-text)' }}>
                        {scratchPoolStatus?.available ?? 0}
                      </strong>{' '}
                      avail /{' '}
                      <strong style={{ color: 'var(--accent-text)' }}>
                        {scratchPoolStatus?.leased ?? 0}
                      </strong>{' '}
                      leased /{' '}
                      <strong style={{ color: 'var(--text-primary)' }}>
                        {scratchPoolStatus?.maxPoolSize ?? 0}
                      </strong>{' '}
                      max
                    </span>
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={pruningPool}
                      onClick={() => void handlePruneScratchPool()}
                      style={{ fontSize: '11px', padding: '2px 8px' }}
                      title="Remove expired scratch orgs from the pool"
                    >
                      {pruningPool ? 'Pruning...' : 'Prune Expired'}
                    </button>
                  </div>
                )}
                <textarea
                  rows={3}
                  placeholder="Describe Salesforce Apex, LWC, or Flow feature spec..."
                  value={featureRequest}
                  onChange={(e) => setFeatureRequest(e.target.value)}
                  style={{ width: '100%', padding: '7px 10px', borderRadius: '6px', resize: 'vertical', fontSize: '12px' }}
                />
                <button
                  type="submit"
                  className="btn-primary"
                  disabled={submitting || !featureRequest.trim()}
                  style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '6px', fontSize: '12px' }}
                >
                  <Plus size={14} />
                  {submitting ? 'Enqueuing...' : 'Add to Factory Queue'}
                </button>
              </form>
            )}
          </div>

          {/* Job Queue List */}
          <div className="card" style={{ padding: '12px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '6px' }}>
              <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap' }}>
                {(['all', 'active', 'completed', 'failed'] as JobFilter[]).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    className={filter === tab ? 'btn-primary' : 'btn-secondary'}
                    onClick={() => setFilter(tab)}
                    style={{ fontSize: '11px', padding: '3px 8px', textTransform: 'capitalize' }}
                  >
                    {tab}
                  </button>
                ))}
              </div>
              <span style={{ fontSize: '11px', fontFamily: 'var(--font-mono)', color: 'var(--text-muted)' }}>
                {filteredJobs.length} JOBS
              </span>
            </div>

            {filteredJobs.length === 0 ? (
              <p style={{ margin: '4px 0', fontSize: '12px', color: 'var(--text-muted)' }}>
                No jobs in queue. Add a spec above or drop `.md` files into `.harness/inbox/`.
              </p>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', maxHeight: '620px', overflowY: 'auto' }}>
                {filteredJobs.map((job) => {
                  const stage = getEffectiveStage(job);
                  const stageIdx = stage ? STAGE_ORDER.indexOf(stage) : -1;
                  const isSelected = job.id === selectedJobId;
                  const jobOrgMode = (job as FactoryJob & { orgMode?: FactoryOrgMode }).orgMode;
                  const showOrgModeBadge =
                    Boolean(jobOrgMode) && (job.status === 'queued' || job.status === 'running');
                  return (
                    <div
                      key={job.id}
                      onClick={() => setSelectedJobId(job.id)}
                      style={{
                        border: isSelected
                          ? '2px solid var(--accent, #0ea5e9)'
                          : '1px solid var(--border-subtle)',
                        borderRadius: '8px',
                        padding: '10px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '6px',
                        cursor: 'pointer',
                        background: isSelected ? 'var(--accent-soft)' : 'var(--bg-surface-2)',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                        <strong style={{ fontSize: '12px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {job.title}
                        </strong>
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
                          {showOrgModeBadge && (
                            <span
                              style={{
                                fontSize: '10px',
                                fontWeight: 600,
                                fontFamily: 'var(--font-mono)',
                                padding: '1px 6px',
                                borderRadius: '4px',
                                border: `1px solid ${
                                  jobOrgMode === 'scratch-org-pool'
                                    ? 'var(--status-purple-border, var(--accent))'
                                    : 'var(--border-strong)'
                                }`,
                                background:
                                  jobOrgMode === 'scratch-org-pool'
                                    ? 'var(--status-purple-bg, var(--accent-soft))'
                                    : 'var(--bg-surface-3)',
                                color:
                                  jobOrgMode === 'scratch-org-pool'
                                    ? 'var(--status-purple-text, var(--accent-text))'
                                    : 'var(--text-muted)',
                              }}
                            >
                              {jobOrgMode === 'scratch-org-pool' ? 'Scratch Pool' : 'Sandbox'}
                            </span>
                          )}
                          <span
                            style={{
                              fontSize: '10px',
                              fontWeight: 700,
                              textTransform: 'uppercase',
                              color: STATUS_COLORS[job.status],
                            }}
                          >
                            {stage && job.status === 'running' ? STAGE_LABELS[stage] : job.status}
                          </span>
                        </div>
                      </div>

                      {/* 7-stage mini progress bar */}
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: '3px' }}>
                        {STAGE_ORDER.map((s, idx) => {
                          const done =
                            job.status === 'completed' ||
                            job.status === 'pr_opened' ||
                            stageIdx > idx;
                          const active = job.status === 'running' && stageIdx === idx;
                          const failedHere = job.status === 'failed' && stageIdx === idx;
                          const bg = failedHere
                            ? 'var(--status-danger)'
                            : active
                              ? 'var(--accent)'
                              : done
                                ? 'var(--status-success)'
                                : 'var(--bg-surface-3)';
                          return (
                            <div
                              key={s}
                              title={STAGE_LABELS[s]}
                              style={{ height: '4px', borderRadius: '2px', background: bg }}
                            />
                          );
                        })}
                      </div>

                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '11px', fontFamily: 'var(--font-mono)', color: 'var(--text-muted)' }}>
                        <span>{job.branchName || job.baseBranch || job.id}</span>
                        <span>{formatUsd(job.costUsd)} · {formatDuration(job.startedAt, job.finishedAt, nowMs)}</span>
                      </div>

                      <div
                        style={{ display: 'flex', alignItems: 'center', gap: '6px', paddingTop: '4px', borderTop: '1px solid var(--border-subtle)' }}
                        onClick={(e) => e.stopPropagation()}
                      >
                        {job.prUrl && (
                          <a
                            href={job.prUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="btn-primary"
                            style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', textDecoration: 'none', padding: '2px 8px', fontSize: '11px' }}
                          >
                            <ExternalLink size={11} />
                            PR
                          </a>
                        )}
                        {(job.status === 'failed' || job.status === 'cancelled' || job.status === 'draft_pr') && (
                          <button
                            type="button"
                            className="btn-secondary"
                            style={{ fontSize: '11px', padding: '2px 8px', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                            onClick={() => void handleJobAction(job.id, 'retry')}
                          >
                            <RotateCcw size={11} />
                            Retry
                          </button>
                        )}
                        {(job.status === 'queued' || job.status === 'running') && (
                          <button
                            type="button"
                            className="btn-secondary"
                            style={{ fontSize: '11px', padding: '2px 8px', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                            onClick={() => void handleJobAction(job.id, 'cancel')}
                          >
                            <XCircle size={11} />
                            Cancel
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn-secondary"
                          title="Delete job"
                          style={{ fontSize: '11px', padding: '2px 6px', marginLeft: 'auto' }}
                          onClick={() => void handleJobAction(job.id, 'delete')}
                        >
                          <Trash2 size={11} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* RIGHT PINNED DETAIL PANE: JOB DETAIL + FORMATTED LIVE LOGS */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', minWidth: 0 }}>
          {!activeJob ? (
            <div className="card" style={{ padding: '24px', textAlign: 'center', color: 'var(--text-muted)', fontSize: '13px' }}>
              Select a job from the queue on the left (or enqueue a new spec) to inspect live pipeline stages, telemetry, and logs.
            </div>
          ) : (
            <>
              {/* Job Detail Header + 7-Stage Stepper + Telemetry */}
              <div className="card" style={{ padding: '14px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px', borderBottom: '1px solid var(--border-subtle)', paddingBottom: '10px' }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                      <span style={{ fontSize: '11px', fontFamily: 'var(--font-mono)', padding: '2px 6px', borderRadius: '4px', background: 'var(--bg-surface-2)', border: '1px solid var(--border-subtle)', color: 'var(--accent-text)' }}>
                        {activeJob.id}
                      </span>
                      <span style={{ fontSize: '11px', fontWeight: 700, textTransform: 'uppercase', color: STATUS_COLORS[activeJob.status] }}>
                        {activeJob.status}
                      </span>
                      <h4 style={{ margin: 0, fontSize: '15px', fontWeight: 700 }}>{activeJob.title}</h4>
                    </div>
                    <div style={{ fontSize: '11px', fontFamily: 'var(--font-mono)', color: 'var(--text-muted)', marginTop: '4px', display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                      <span>Cost: <strong style={{ color: 'var(--text-primary)' }}>{formatUsd(activeJob.costUsd)}</strong></span>
                      <span>Tokens: {formatTokens(activeTotalTokens)}</span>
                      <span>Duration: {formatDuration(activeJob.startedAt, activeJob.finishedAt, nowMs)}</span>
                      {activeJob.branchName && <span>Branch: <code>{activeJob.branchName}</code></span>}
                      {activeJob.devOrg && <span>Sandbox: <code>{activeJob.devOrg}</code></span>}
                      {activeJob.telemetry?.activeModel && (
                        <span>
                          Model: <code>{activeJob.telemetry.activeModel}</code>
                          {activeJob.telemetry.activeTier ? ` (${activeJob.telemetry.activeTier})` : ''}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Context Window Meter + Actions */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                    {activeJob.telemetry?.contextWindow && (
                      <div style={{ width: '160px', display: 'flex', flexDirection: 'column', gap: '3px' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '10px', fontFamily: 'var(--font-mono)' }}>
                          <span style={{ color: 'var(--text-muted)' }}>CTX WINDOW</span>
                          <span style={{ color: 'var(--accent-text)' }}>
                            {formatTokens(activeJob.telemetry.contextWindow.usedTokens)}
                            {activeJob.telemetry.contextWindow.maxTokens
                              ? ` / ${formatTokens(activeJob.telemetry.contextWindow.maxTokens)}`
                              : ''}
                          </span>
                        </div>
                        {typeof activeJob.telemetry.contextWindow.usagePct === 'number' && (
                          <div style={{ height: '5px', borderRadius: '3px', background: 'var(--bg-surface-3)' }}>
                            <div
                              style={{
                                width: `${activeJob.telemetry.contextWindow.usagePct}%`,
                                height: '100%',
                                borderRadius: '3px',
                                background:
                                  activeJob.telemetry.contextWindow.usagePct > 85
                                    ? 'var(--status-danger)'
                                    : activeJob.telemetry.contextWindow.usagePct > 65
                                      ? 'var(--status-warn)'
                                      : 'var(--status-success)',
                              }}
                            />
                          </div>
                        )}
                      </div>
                    )}
                    {activeJob.prUrl && (
                      <a
                        href={activeJob.prUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="btn-primary"
                        style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', textDecoration: 'none', padding: '5px 10px', fontSize: '12px' }}
                      >
                        <ExternalLink size={12} />
                        Open PR
                      </a>
                    )}
                  </div>
                </div>

                {/* 7-Stage Horizontal Stepper */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(100px, 1fr))', gap: '6px', fontFamily: 'var(--font-mono)', fontSize: '11px' }}>
                  {STAGE_ORDER.map((stage, idx) => {
                    const isDone =
                      activeJob.status === 'completed' ||
                      activeJob.status === 'pr_opened' ||
                      activeStageIdx > idx;
                    const isActive =
                      (activeJob.status === 'running' && activeStageIdx === idx) ||
                      (stage === 'completed' && (activeJob.status === 'completed' || activeJob.status === 'pr_opened'));
                    const isFailedHere = activeJob.status === 'failed' && activeStageIdx === idx;
                    const border = isFailedHere
                      ? 'var(--status-danger)'
                      : isActive
                        ? 'var(--accent)'
                        : isDone
                          ? 'var(--status-success)'
                          : 'var(--border-subtle)';
                    const stageMs = activeJob.stageTimingsMs?.[stage];
                    return (
                      <div
                        key={stage}
                        style={{
                          border: `1px solid ${border}`,
                          borderRadius: '6px',
                          padding: '6px 8px',
                          background: 'var(--bg-surface-2)',
                          opacity: isDone || isActive || isFailedHere ? 1 : 0.55,
                        }}
                      >
                        <div style={{ fontWeight: isActive || isFailedHere ? 700 : 500, color: isFailedHere ? 'var(--status-danger-text)' : isActive ? 'var(--accent-text)' : isDone ? 'var(--status-success-text)' : 'inherit' }}>
                          {idx + 1}. {STAGE_LABELS[stage]}
                        </div>
                        <div style={{ fontSize: '10px', color: 'var(--text-muted)', marginTop: '2px' }}>
                          {typeof stageMs === 'number' && stageMs > 0 ? formatMsDuration(stageMs) : isActive ? 'RUN' : '—'}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {activeJob.error && (
                  <div style={{ fontSize: '12px', color: 'var(--status-danger-text)', background: 'var(--status-danger-bg)', border: '1px solid var(--status-danger-border)', borderRadius: '6px', padding: '8px 10px' }}>
                    {activeJob.error}
                  </div>
                )}

                {/* Collapsible Live Tool Activity + Per-Agent Telemetry */}
                {((activeJob.telemetry?.recentTools?.length ?? 0) > 0 || activeAgentRecords.length > 0) && (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '10px' }}>
                    {(activeJob.telemetry?.recentTools?.length ?? 0) > 0 && (
                      <div style={{ border: '1px solid var(--border-subtle)', borderRadius: '6px', padding: '8px 10px', background: 'var(--bg-surface-2)' }}>
                        <div
                          style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer' }}
                          onClick={() => setToolActivityOpen((o) => !o)}
                        >
                          <span style={{ fontSize: '11px', fontWeight: 700, fontFamily: 'var(--font-mono)' }}>
                            LIVE TOOL ACTIVITY ({activeJob.telemetry!.recentTools!.length})
                          </span>
                          <span style={{ fontSize: '10px', fontFamily: 'var(--font-mono)', color: 'var(--accent-text)' }}>
                            {toolActivityOpen ? 'COLLAPSE' : 'EXPAND'}
                          </span>
                        </div>
                        {!toolActivityOpen && activeJob.telemetry!.recentTools![0] && (
                          <div style={{ fontSize: '11px', fontFamily: 'var(--font-mono)', color: 'var(--text-muted)', marginTop: '4px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            Latest: <code>{activeJob.telemetry!.recentTools![0].toolName}</code> ({activeJob.telemetry!.recentTools![0].status})
                          </div>
                        )}
                        {toolActivityOpen && (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', marginTop: '6px', maxHeight: '160px', overflowY: 'auto' }}>
                            {activeJob.telemetry!.recentTools!.map((t) => {
                              const dotColor =
                                t.status === 'running' ? 'var(--accent)' : t.status === 'error' ? 'var(--status-danger)' : 'var(--status-success)';
                              return (
                                <div key={t.id} style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', fontSize: '11px', fontFamily: 'var(--font-mono)' }}>
                                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                    <span style={{ color: dotColor }}>●</span> {t.toolName} ({t.role}) {t.summary}
                                  </span>
                                  <span style={{ color: 'var(--text-muted)', flexShrink: 0 }}>
                                    {typeof t.durationMs === 'number' ? `${t.durationMs}ms` : t.status}
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}

                    {activeAgentRecords.length > 0 && (
                      <div style={{ border: '1px solid var(--border-subtle)', borderRadius: '6px', padding: '8px 10px', background: 'var(--bg-surface-2)', overflowX: 'auto' }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '11px', fontFamily: 'var(--font-mono)' }}>
                          <thead>
                            <tr style={{ color: 'var(--text-muted)', borderBottom: '1px solid var(--border-subtle)', textAlign: 'left' }}>
                              <th style={{ paddingBottom: '4px' }}>AGENT</th>
                              <th style={{ paddingBottom: '4px', textAlign: 'right' }}>TOKENS</th>
                              <th style={{ paddingBottom: '4px', textAlign: 'right' }}>CALLS</th>
                              <th style={{ paddingBottom: '4px', textAlign: 'right' }}>COST</th>
                            </tr>
                          </thead>
                          <tbody>
                            {activeAgentRecords.map((rec) => (
                              <tr key={rec.key} style={{ borderBottom: '1px solid var(--border-subtle)' }}>
                                <td style={{ padding: '4px 0' }}>{rec.role}{rec.packageId ? ` (${rec.packageId})` : ''}</td>
                                <td style={{ padding: '4px 0', textAlign: 'right' }}>{formatTokens(rec.inputTokens + rec.outputTokens)}</td>
                                <td style={{ padding: '4px 0', textAlign: 'right' }}>{rec.calls}</td>
                                <td style={{ padding: '4px 0', textAlign: 'right', color: 'var(--accent-text)', fontWeight: 600 }}>
                                  {formatUsd(estimateAgentCostUsd(rec))}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Structured Live Logs Panel */}
              <div className="card" style={{ padding: '14px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <Terminal size={14} />
                    <strong style={{ fontSize: '13px' }}>Live Logs</strong>
                    {(activeJob.status === 'running' || activeJob.status === 'queued') && (
                      <span style={{ fontSize: '11px', color: 'var(--accent-text)', fontWeight: 600 }}>
                        ● Live
                      </span>
                    )}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                    {logViewMode === 'formatted' && (
                      <>
                        {(['all', 'events', 'errors'] as const).map((f) => (
                          <button
                            key={f}
                            type="button"
                            className={logFilter === f ? 'btn-primary' : 'btn-secondary'}
                            onClick={() => setLogFilter(f)}
                            style={{ fontSize: '11px', padding: '2px 8px', textTransform: 'capitalize' }}
                          >
                            {f === 'events' ? 'Events Only' : f}
                          </button>
                        ))}
                      </>
                    )}
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => setLogViewMode((m) => (m === 'formatted' ? 'raw' : 'formatted'))}
                      style={{ fontSize: '11px', padding: '2px 8px' }}
                    >
                      {logViewMode === 'formatted' ? 'Raw' : 'Formatted'}
                    </button>
                    <button
                      type="button"
                      className="btn-secondary"
                      title="Copy raw log"
                      onClick={() => {
                        if (!activeLog) return;
                        void navigator.clipboard?.writeText(activeLog);
                        onToast('Log copied to clipboard', 'info');
                      }}
                      style={{ fontSize: '11px', padding: '2px 8px', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                    >
                      <Copy size={11} />
                      Copy
                    </button>
                  </div>
                </div>

                <div
                  ref={logContainerRef}
                  onScroll={() => {
                    const el = logContainerRef.current;
                    if (!el) return;
                    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
                    shouldAutoScrollRef.current = distanceFromBottom < 40;
                  }}
                  style={{
                    maxHeight: '460px',
                    overflow: 'auto',
                    borderRadius: '8px',
                    border: '1px solid var(--border-subtle)',
                    padding: '10px 12px',
                    background: 'var(--bg-code)',
                  }}
                >
                  {!activeLog ? (
                    <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>(No logs recorded yet)</div>
                  ) : logViewMode === 'raw' ? (
                    <pre style={{ margin: 0, fontSize: '11px', whiteSpace: 'pre-wrap' }}>{activeLog}</pre>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                      {(() => {
                        const segments = parseLogSegments(activeLog).filter((seg) => {
                          if (logFilter === 'events') return seg.kind === 'event';
                          if (logFilter === 'errors') {
                            return seg.kind === 'event' && (seg.tag === 'error' || seg.tag === 'blocked');
                          }
                          return true;
                        });
                        if (segments.length === 0) {
                          return <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>No matching log entries.</div>;
                        }
                        return segments.map((seg, i) => {
                          if (seg.kind === 'event') {
                            const color = EVENT_TAG_COLORS[seg.tag];
                            return (
                              <div
                                key={i}
                                style={{
                                  display: 'flex',
                                  alignItems: 'flex-start',
                                  gap: '8px',
                                  fontSize: '12px',
                                  padding: '5px 8px',
                                  borderRadius: '6px',
                                  borderLeft: `3px solid ${color}`,
                                  background: 'var(--bg-surface-2)',
                                }}
                              >
                                <span
                                  style={{
                                    fontSize: '10px',
                                    fontWeight: 700,
                                    color,
                                    minWidth: '64px',
                                    paddingTop: '1px',
                                    fontFamily: 'var(--font-mono)',
                                  }}
                                >
                                  {seg.label}
                                </span>
                                <span style={{ opacity: 0.92, lineHeight: 1.4 }}>{seg.text}</span>
                              </div>
                            );
                          }
                          return (
                            <div
                              key={i}
                              style={{
                                fontSize: '12px',
                                padding: '6px 10px',
                                borderRadius: '6px',
                                background: 'var(--bg-surface)',
                              }}
                            >
                              <MarkdownView content={seg.content} />
                            </div>
                          );
                        });
                      })()}
                    </div>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

export const FactoryQueueView = React.memo(FactoryQueueViewInner);
FactoryQueueView.displayName = 'FactoryQueueView';
