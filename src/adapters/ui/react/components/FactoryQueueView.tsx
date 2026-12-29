import React, { useCallback, useEffect, useState } from 'react';
import {
  ExternalLink,
  FolderInput,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Square,
  Terminal,
  Trash2,
  XCircle,
} from 'lucide-react';
import type { FactoryJob } from '../../../../core/jobQueue';
import type { WorkerPoolStatus } from '../../../../core/workerPool';
import type { SfOrgInfo } from '../../../../tools/sfOrgUtils';
import { fetchFromHost } from '../transport';

interface FactoryQueueViewProps {
  orgs: SfOrgInfo[];
  onToast: (message: string, variant?: 'info' | 'success' | 'error') => void;
}

const STATUS_COLORS: Record<FactoryJob['status'], string> = {
  queued: 'var(--text-secondary, #94a3b8)',
  running: 'var(--accent-primary, #3b82f6)',
  pr_opened: '#22c55e',
  completed: '#22c55e',
  draft_pr: '#f59e0b',
  failed: '#ef4444',
  cancelled: '#64748b',
};

export const FactoryQueueView: React.FC<FactoryQueueViewProps> = ({ orgs, onToast }) => {
  const [jobs, setJobs] = useState<FactoryJob[]>([]);
  const [worker, setWorker] = useState<WorkerPoolStatus>({
    running: false,
    workerPoolId: 'idle',
    concurrency: 2,
    activeJobIds: [],
    processedCount: 0,
  });
  const [concurrency, setConcurrency] = useState(2);
  const [workerDevOrg, setWorkerDevOrg] = useState('');
  const [title, setTitle] = useState('');
  const [featureRequest, setFeatureRequest] = useState('');
  const [baseBranch, setBaseBranch] = useState('');
  const [jobDevOrg, setJobDevOrg] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [selectedLogJobId, setSelectedLogJobId] = useState<string | null>(null);
  const [logContent, setLogContent] = useState('');

  const nonProdOrgs = orgs.filter((o) => {
    const typeLower = (o.type || '').toLowerCase();
    return o.isSandbox || o.isScratch || typeLower.includes('sandbox') || typeLower.includes('scratch');
  });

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
  }, []);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 3000);
    return () => clearInterval(timer);
  }, [refresh]);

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
            devOrg: (jobDevOrg || workerDevOrg).trim() || undefined,
            autoApproveSpec: true,
          }),
        }
      );
      if (res) {
        setJobs(res.jobs);
        setTitle('');
        setFeatureRequest('');
        onToast(`Enqueued "${res.job.title}"`, 'success');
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
          body: JSON.stringify({ devOrg: workerDevOrg.trim() || undefined }),
        }
      );
      if (res) {
        setJobs(res.jobs);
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
          concurrency,
          devOrg: workerDevOrg.trim() || undefined,
        }),
      });
      if (res) {
        setWorker(res.worker);
        onToast(
          res.worker.running
            ? `Factory Worker Pool started (concurrency=${res.worker.concurrency})`
            : 'Factory Worker Pool stopped',
          'info'
        );
      }
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : 'Failed to toggle worker', 'error');
    }
  };

  const handleJobAction = async (jobId: string, action: 'retry' | 'cancel' | 'delete') => {
    try {
      const res = await fetchFromHost<{ jobs: FactoryJob[] }>('/api/factory/jobs/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jobId, action }),
      });
      if (res) setJobs(res.jobs);
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : `Failed to ${action} job`, 'error');
    }
  };

  const handleViewLogs = async (jobId: string) => {
    setSelectedLogJobId(jobId);
    try {
      const res = await fetchFromHost<{ log: string }>(
        `/api/factory/jobs/log?id=${encodeURIComponent(jobId)}`
      );
      setLogContent(res?.log || '(No logs recorded yet)');
    } catch {
      setLogContent('(Failed to load logs)');
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', padding: '4px 0' }}>
      <div className="card" style={{ padding: '16px', display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '12px' }}>
        <div>
          <h3 style={{ margin: 0, fontSize: '15px', fontWeight: 600 }}>
            Factory Worker Pool
          </h3>
          <p style={{ margin: '4px 0 0', fontSize: '12px', opacity: 0.75 }}>
            Status:{' '}
            <strong style={{ color: worker.running ? '#22c55e' : 'inherit' }}>
              {worker.running ? `Running (${worker.activeJobIds.length}/${worker.concurrency} active)` : 'Stopped'}
            </strong>
            {worker.running && worker.defaultDevOrg ? ` · Sandbox: ${worker.defaultDevOrg}` : ''}
            {' · '}Processed: {worker.processedCount}
          </p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <label style={{ fontSize: '12px', display: 'flex', alignItems: 'center', gap: '6px' }}>
            Sandbox:
            <select
              value={workerDevOrg}
              disabled={worker.running}
              onChange={(e) => setWorkerDevOrg(e.target.value)}
              style={{ padding: '4px 8px', borderRadius: '6px', maxWidth: '180px' }}
              title="Default sandbox/scratch org used by Factory Workers when a job has no org specified"
            >
              <option value="">(Offline / Per-Job)</option>
              {nonProdOrgs.map((o) => (
                <option key={o.alias} value={o.alias}>
                  {o.alias}{o.isDefault ? ' (default)' : ''}
                </option>
              ))}
            </select>
          </label>
          <label style={{ fontSize: '12px', display: 'flex', alignItems: 'center', gap: '6px' }}>
            Concurrency:
            <input
              type="number"
              min={1}
              max={8}
              value={concurrency}
              disabled={worker.running}
              onChange={(e) => setConcurrency(Math.max(1, Math.min(8, Number(e.target.value) || 1)))}
              style={{ width: '56px', padding: '4px 6px', borderRadius: '6px' }}
            />
          </label>
          <button
            type="button"
            className={worker.running ? 'btn-secondary' : 'btn-primary'}
            onClick={handleWorkerToggle}
            style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}
          >
            {worker.running ? <Square size={14} /> : <Play size={14} />}
            {worker.running ? 'Stop Workers' : 'Start Workers'}
          </button>
          <button
            type="button"
            className="btn-secondary"
            onClick={handleIngest}
            title="Scan .harness/inbox/ for .md spec files"
            style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}
          >
            <FolderInput size={14} />
            Ingest Inbox
          </button>
          <button
            type="button"
            className="btn-secondary"
            onClick={() => void refresh()}
            title="Refresh queue"
          >
            <RefreshCw size={14} />
          </button>
        </div>
      </div>

      <form className="card" onSubmit={handleEnqueue} style={{ padding: '16px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
        <h3 style={{ margin: 0, fontSize: '15px', fontWeight: 600 }}>Enqueue Spec</h3>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <input
            type="text"
            placeholder="Optional title (derived from spec if empty)"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            style={{ flex: '2 1 240px', padding: '8px 10px', borderRadius: '6px' }}
          />
          <input
            type="text"
            placeholder="Base branch (default: main)"
            value={baseBranch}
            onChange={(e) => setBaseBranch(e.target.value)}
            style={{ flex: '1 1 140px', padding: '8px 10px', borderRadius: '6px' }}
          />
          <select
            value={jobDevOrg}
            onChange={(e) => setJobDevOrg(e.target.value)}
            style={{ flex: '1 1 160px', padding: '8px 10px', borderRadius: '6px' }}
            title="Optional sandbox override for this spec"
          >
            <option value="">
              {workerDevOrg ? `Use worker sandbox (${workerDevOrg})` : 'Sandbox: (Offline / Default)'}
            </option>
            {nonProdOrgs.map((o) => (
              <option key={o.alias} value={o.alias}>
                {o.alias}{o.isDefault ? ' (default)' : ''}
              </option>
            ))}
          </select>
        </div>
        <textarea
          rows={4}
          placeholder="Paste your feature specification or acceptance criteria here... Workers will isolate a git worktree, implement, test, review, and open a PR."
          value={featureRequest}
          onChange={(e) => setFeatureRequest(e.target.value)}
          style={{ width: '100%', padding: '8px 10px', borderRadius: '6px', resize: 'vertical' }}
        />
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <button
            type="submit"
            className="btn-primary"
            disabled={submitting || !featureRequest.trim()}
            style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}
          >
            <Plus size={14} />
            {submitting ? 'Enqueuing...' : 'Add to Factory Queue'}
          </button>
        </div>
      </form>

      <div className="card" style={{ padding: '16px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
        <h3 style={{ margin: 0, fontSize: '15px', fontWeight: 600 }}>
          Jobs ({jobs.length})
        </h3>
        {jobs.length === 0 ? (
          <p style={{ margin: 0, fontSize: '13px', opacity: 0.7 }}>
            No jobs in queue yet. Add a spec above, drop `.md` files into `.harness/inbox/`, or run `billes-harness enqueue`.
          </p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {jobs.map((job) => (
              <div
                key={job.id}
                style={{
                  border: '1px solid var(--border-subtle, rgba(255,255,255,0.1))',
                  borderRadius: '8px',
                  padding: '10px 12px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '12px',
                  flexWrap: 'wrap',
                }}
              >
                <div style={{ minWidth: 0, flex: '1 1 260px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                    <span
                      style={{
                        fontSize: '11px',
                        fontWeight: 700,
                        textTransform: 'uppercase',
                        color: STATUS_COLORS[job.status],
                      }}
                    >
                      {job.status}
                    </span>
                    <strong style={{ fontSize: '13px' }}>{job.title}</strong>
                    <span style={{ fontSize: '11px', opacity: 0.6 }}>{job.id}</span>
                  </div>
                  <div style={{ fontSize: '12px', opacity: 0.75, marginTop: '4px', display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
                    {job.devOrg && <span>Sandbox: <code>{job.devOrg}</code></span>}
                    {job.branchName && <span>Branch: <code>{job.branchName}</code></span>}
                    {typeof job.costUsd === 'number' && <span>Cost: ${job.costUsd.toFixed(4)}</span>}
                    {job.error && <span style={{ color: '#ef4444' }}>{job.error}</span>}
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  {job.prUrl && (
                    <a
                      href={job.prUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="btn-primary"
                      style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', textDecoration: 'none', padding: '4px 10px', fontSize: '12px' }}
                    >
                      <ExternalLink size={12} />
                      Open PR
                    </a>
                  )}
                  <button
                    type="button"
                    className="btn-secondary"
                    title="View logs"
                    onClick={() => void handleViewLogs(job.id)}
                  >
                    <Terminal size={13} />
                  </button>
                  {(job.status === 'failed' || job.status === 'cancelled' || job.status === 'draft_pr') && (
                    <button
                      type="button"
                      className="btn-secondary"
                      title="Retry job"
                      onClick={() => void handleJobAction(job.id, 'retry')}
                    >
                      <RotateCcw size={13} />
                    </button>
                  )}
                  {(job.status === 'queued' || job.status === 'running') && (
                    <button
                      type="button"
                      className="btn-secondary"
                      title="Cancel job"
                      onClick={() => void handleJobAction(job.id, 'cancel')}
                    >
                      <XCircle size={13} />
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-secondary"
                    title="Delete job"
                    onClick={() => void handleJobAction(job.id, 'delete')}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {selectedLogJobId && (
        <div className="card" style={{ padding: '16px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong style={{ fontSize: '13px' }}>Logs: {selectedLogJobId}</strong>
            <button type="button" className="btn-secondary" onClick={() => setSelectedLogJobId(null)}>
              Close
            </button>
          </div>
          <pre style={{ margin: 0, maxHeight: '280px', overflow: 'auto', fontSize: '11px', whiteSpace: 'pre-wrap' }}>
            {logContent}
          </pre>
        </div>
      )}
    </div>
  );
};
