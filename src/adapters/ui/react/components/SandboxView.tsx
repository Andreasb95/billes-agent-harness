import React, { useEffect, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import {
  AlertTriangle,
  ArrowRight,
  Ban,
  Box,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileCode2,
  Folder,
  Globe,
  RotateCcw,
  Shield,
  Trash2,
  X,
} from 'lucide-react';
import { HarnessConfig } from '../types';
import { fetchFromHost } from '../transport';
import { Select } from './Select';
import { ToggleSwitch } from './ToggleSwitch';

interface RollbackFileEntry {
  relPath: string;
  sha256?: string | null;
  existedBefore: boolean;
}

interface RollbackSnapshot {
  runId: string;
  targetOrg: string;
  createdAt: string;
  files: RollbackFileEntry[];
}

interface RollbackActionResult {
  runId: string;
  dryRun: boolean;
  success: boolean;
  targetOrg?: string;
  restoredFiles?: string[];
  deletedComponents?: string[];
  deployId?: string;
  message: string;
}

function normalizeRollbackFiles(files: unknown[]): RollbackFileEntry[] {
  return files
    .map((entry): RollbackFileEntry | null => {
      if (typeof entry === 'string') {
        return { relPath: entry, existedBefore: true };
      }
      if (entry && typeof entry === 'object' && 'relPath' in entry) {
        const obj = entry as { relPath?: unknown; sha256?: unknown; existedBefore?: unknown };
        if (typeof obj.relPath === 'string') {
          return {
            relPath: obj.relPath,
            sha256: typeof obj.sha256 === 'string' ? obj.sha256 : null,
            existedBefore: Boolean(obj.existedBefore),
          };
        }
      }
      return null;
    })
    .filter((f): f is RollbackFileEntry => f !== null);
}

interface SandboxViewProps {
  qualityConfig?: HarnessConfig;
  dockerStatus: { available: boolean; detail?: string } | null;
  onSaveSandbox: (sandbox: NonNullable<HarnessConfig['sandbox']>) => Promise<void>;
  onCheckDocker: () => Promise<void>;
  onOpenAllowlist: () => void;
  onOpenWritePaths: () => void;
}

export const SandboxView: React.FC<SandboxViewProps> = ({
  qualityConfig,
  dockerStatus,
  onSaveSandbox,
  onCheckDocker,
  onOpenAllowlist,
  onOpenWritePaths,
}) => {
  const sb = qualityConfig?.sandbox;
  const [mode, setMode] = useState<'auto' | 'copilot' | 'docker' | 'none'>(sb?.mode || 'auto');
  const [copilotEnabled, setCopilotEnabled] = useState<boolean>(sb?.enabled ?? true);
  const [dockerImage, setDockerImage] = useState(sb?.docker?.image || 'node:20-bookworm-slim');
  const [dockerNetwork, setDockerNetwork] = useState<'none' | 'bridge' | 'host'>(sb?.docker?.networkMode || 'none');
  const [dockerMemory, setDockerMemory] = useState(sb?.docker?.memoryLimit || '2g');
  const [dockerCpus, setDockerCpus] = useState(sb?.docker?.cpuLimit || '2');
  const [dockerMountMode, setDockerMountMode] = useState<'rw' | 'ro'>(sb?.docker?.mountMode || 'rw');
  const [saving, setSaving] = useState(false);
  const [rollbacks, setRollbacks] = useState<RollbackSnapshot[]>([]);
  const [expandedSnapshots, setExpandedSnapshots] = useState<Record<string, boolean>>({});
  const [pendingRollback, setPendingRollback] = useState<RollbackSnapshot | null>(null);
  const [rollbackBusyRunId, setRollbackBusyRunId] = useState<string | null>(null);
  const [rollbackResult, setRollbackResult] = useState<RollbackActionResult | null>(null);

  const loadRollbacks = async () => {
    try {
      const data = await fetchFromHost<{
        snapshots?: Array<{ runId: string; targetOrg: string; createdAt: string; files: unknown[] }>;
      }>('/api/rollback');
      if (data) {
        const normalized = (Array.isArray(data.snapshots) ? data.snapshots : []).map((s) => ({
          runId: s.runId,
          targetOrg: s.targetOrg,
          createdAt: s.createdAt,
          files: normalizeRollbackFiles(Array.isArray(s.files) ? s.files : []),
        }));
        setRollbacks(normalized);
      }
    } catch {
      // Ignore if host doesn't support rollback snapshots
    }
  };

  useEffect(() => {
    void loadRollbacks();
    if (dockerStatus === null) {
      void onCheckDocker().catch(() => {});
    }
  }, []);

  const handleRollback = async (runId: string, dryRun: boolean) => {
    setRollbackBusyRunId(runId);
    setRollbackResult({
      runId,
      dryRun,
      success: true,
      message: `${dryRun ? 'Dry-run validating' : 'Rolling back'} ${runId}...`,
    });
    try {
      const data = await fetchFromHost<{
        message?: string;
        success?: boolean;
        targetOrg?: string;
        restoredFiles?: string[];
        deletedComponents?: string[];
        deployId?: string;
      }>('/api/rollback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ runId, dryRun }),
      });
      setRollbackResult({
        runId,
        dryRun,
        success: data?.success !== false,
        targetOrg: data?.targetOrg,
        restoredFiles: Array.isArray(data?.restoredFiles) ? data.restoredFiles : undefined,
        deletedComponents: Array.isArray(data?.deletedComponents) ? data.deletedComponents : undefined,
        deployId: data?.deployId,
        message: data?.message || (data?.success !== false ? 'Succeeded' : 'Failed'),
      });
    } catch (err) {
      setRollbackResult({
        runId,
        dryRun,
        success: false,
        message: err instanceof Error ? err.message : 'Rollback request failed',
      });
    } finally {
      setRollbackBusyRunId(null);
    }
  };

  const toggleSnapshotExpanded = (runId: string) => {
    setExpandedSnapshots((prev) => ({ ...prev, [runId]: !prev[runId] }));
  };

  useEffect(() => {
    if (!sb) {
      return;
    }
    setMode(sb.mode || 'auto');
    setCopilotEnabled(sb.enabled ?? true);
    if (sb.docker) {
      setDockerImage(sb.docker.image || 'node:20-bookworm-slim');
      setDockerNetwork(sb.docker.networkMode || 'none');
      setDockerMemory(sb.docker.memoryLimit || '2g');
      setDockerCpus(sb.docker.cpuLimit || '2');
      setDockerMountMode(sb.docker.mountMode || 'rw');
    }
  }, [sb]);

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSaveSandbox({
        mode,
        enabled: mode === 'copilot' || mode === 'auto' ? copilotEnabled : false,
        addCurrentWorkingDirectory: sb?.addCurrentWorkingDirectory ?? true,
        sandboxMcpServers: sb?.sandboxMcpServers ?? true,
        sandboxLspServers: sb?.sandboxLspServers ?? true,
        sandboxExtensions: sb?.sandboxExtensions ?? true,
        allowBypass: sb?.allowBypass ?? false,
        allowDevToolAccess: sb?.allowDevToolAccess ?? true,
        readonlyPaths: sb?.readonlyPaths || [],
        readwritePaths: sb?.readwritePaths || [],
        allowedHosts: sb?.allowedHosts || [],
        docker: {
          image: dockerImage.trim() || 'node:20-bookworm-slim',
          networkMode: dockerNetwork,
          memoryLimit: dockerMemory.trim() || '2g',
          cpuLimit: dockerCpus.trim() || '2',
          mountMode: dockerMountMode,
          workdir: sb?.docker?.workdir || '/workspace',
          autoRemove: sb?.docker?.autoRemove ?? true,
          extraArgs: sb?.docker?.extraArgs || [],
        },
      });
    } finally {
      setSaving(false);
    }
  };

  const activeProvider = qualityConfig?.provider || 'copilot';
  const copilotUnavailable = activeProvider !== 'copilot';
  const copilotDisabled = copilotUnavailable && mode !== 'copilot';
  const copilotUnavailableReason = `Requires Copilot provider (current: ${activeProvider})`;

  const dockerUnavailable = dockerStatus !== null && !dockerStatus.available;
  const dockerDisabled = dockerUnavailable && mode !== 'docker';
  const disabledCardStyle: React.CSSProperties = {
    opacity: 0.48,
    cursor: 'not-allowed',
    filter: 'grayscale(0.6)',
  };

  const activeSandboxLabel = mode === 'docker' ? 'Docker Container' : mode === 'copilot' ? 'Copilot OS Sandbox' : 'Host Execution';
  const hostsCount = (sb?.allowedHosts || []).length;
  const pathsCount = (sb?.readwritePaths || []).length;

  return (
    <section id="view-sandbox" className="view-section active">
      <div className="run-telemetry-strip" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
        <div className="telemetry-metric">
          <span className="telemetry-label">Execution Mode</span>
          <span className="telemetry-value">{activeSandboxLabel}</span>
        </div>
        <button
          type="button"
          className="telemetry-metric"
          style={{ textAlign: 'left', cursor: 'pointer' }}
          onClick={onOpenAllowlist}
        >
          <span className="telemetry-label">Allowed Hosts</span>
          <span className="telemetry-value">{hostsCount}</span>
        </button>
        <button
          type="button"
          className="telemetry-metric"
          style={{ textAlign: 'left', cursor: 'pointer' }}
          onClick={onOpenWritePaths}
        >
          <span className="telemetry-label">Allowed Paths</span>
          <span className="telemetry-value">{pathsCount}</span>
        </button>
      </div>

      <div className="card">
        <div className="launcher-header">
          <h2>Agent Sandbox Settings</h2>
          <p>Choose how agents are isolated during execution &mdash; via Copilot SDK&apos;s built-in OS sandbox or an isolated Docker container.</p>
        </div>

        <div className="flow-cards-grid" id="sandboxModeCards">
          <button
            type="button"
            className={`flow-mode-card${mode === 'copilot' ? ' active' : ''}`}
            data-sandbox-mode="copilot"
            disabled={copilotDisabled}
            aria-disabled={copilotDisabled}
            title={copilotUnavailable ? copilotUnavailableReason : 'Copilot SDK Sandbox'}
            style={copilotDisabled ? disabledCardStyle : undefined}
            onClick={() => {
              if (!copilotDisabled) {
                setMode('copilot');
              }
            }}
          >
            <div className="flow-card-top">
              <div className="flow-card-icon">
                <Shield size={18} strokeWidth={1.9} aria-hidden="true" />
              </div>
              <span className={`pill ${copilotUnavailable ? 'pill-aborted' : 'pill-open'}`}>
                {copilotUnavailable ? 'Unavailable' : 'OS Sandbox'}
              </span>
            </div>
            <div>
              <h3 className="flow-card-title">Copilot SDK Sandbox</h3>
              <p className="flow-card-sub">
                {copilotUnavailable ? copilotUnavailableReason : 'Built-in OS isolation'}
              </p>
            </div>
            <ul className="flow-card-points">
              <li>Built into <code>@github/copilot-sdk</code></li>
              <li>Controls filesystem paths &amp; network hosts</li>
              <li>Confines MCP, LSP &amp; extension processes</li>
            </ul>
          </button>
          <button
            type="button"
            className={`flow-mode-card${mode === 'docker' ? ' active' : ''}`}
            data-sandbox-mode="docker"
            disabled={dockerDisabled}
            aria-disabled={dockerDisabled}
            title={
              dockerUnavailable
                ? dockerStatus?.detail || 'Docker is not installed or daemon is not running.'
                : 'Docker Container'
            }
            style={dockerDisabled ? disabledCardStyle : undefined}
            onClick={() => {
              if (!dockerDisabled) {
                setMode('docker');
              }
            }}
          >
            <div className="flow-card-top">
              <div className="flow-card-icon">
                <Box size={18} strokeWidth={1.9} aria-hidden="true" />
              </div>
              <span className={`pill ${dockerUnavailable ? 'pill-aborted' : 'pill-open'}`}>
                {dockerUnavailable ? 'Unavailable' : 'Container'}
              </span>
            </div>
            <div>
              <h3 className="flow-card-title">Docker Container</h3>
              <p className="flow-card-sub">
                {dockerUnavailable
                  ? dockerStatus?.detail || 'Docker not installed or not running'
                  : 'Full container isolation'}
              </p>
            </div>
            <ul className="flow-card-points">
              <li>Runs inside an isolated Docker image</li>
              <li>Configure network, CPU &amp; RAM limits</li>
              <li>Mount workspace as <code>rw</code> or <code>ro</code></li>
            </ul>
          </button>
          <button type="button" className={`flow-mode-card${mode === 'none' ? ' active' : ''}`} data-sandbox-mode="none" onClick={() => setMode('none')}>
            <div className="flow-card-top">
              <div className="flow-card-icon">
                <Ban size={18} strokeWidth={1.9} aria-hidden="true" />
              </div>
              <span className="pill pill-completed">Default</span>
            </div>
            <div>
              <h3 className="flow-card-title">None (Host)</h3>
              <p className="flow-card-sub">Direct host execution</p>
            </div>
            <ul className="flow-card-points">
              <li>Executes commands directly on your host OS</li>
              <li>Useful on Windows when Docker is unavailable</li>
              <li>Guarded by role policies &amp; path checks</li>
            </ul>
          </button>
        </div>

        {mode === 'copilot' && (
          <div id="sandboxConfigCopilot" className="sandbox-config-panel">
            <h3>Copilot SDK OS Sandbox Policy</h3>
            <div style={{ marginBottom: 12 }}>
              <ToggleSwitch
                id="sbCopilotEnabledSwitch"
                checked={copilotEnabled}
                onCheckedChange={setCopilotEnabled}
                label="Enable Copilot OS Sandbox"
              />
            </div>
            <div className="subcard" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
              <div style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
                <strong>{(sb?.allowedHosts || []).length}</strong> allowed hosts &middot;{' '}
                <strong>{(sb?.readwritePaths || []).length}</strong> extra allowed paths configured
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button type="button" className="btn-secondary btn-sm btn-with-icon" onClick={onOpenAllowlist}>
                  <Globe size={14} strokeWidth={2} aria-hidden="true" />
                  <span>Allowed Hosts</span>
                  <ArrowRight size={13} strokeWidth={2} aria-hidden="true" />
                </button>
                <button type="button" className="btn-secondary btn-sm btn-with-icon" onClick={onOpenWritePaths}>
                  <Folder size={14} strokeWidth={2} aria-hidden="true" />
                  <span>Allowed Paths</span>
                  <ArrowRight size={13} strokeWidth={2} aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>
        )}

        {mode === 'docker' && (
          <div id="sandboxConfigDocker" className="sandbox-config-panel">
            <div className="card-header-row" style={{ marginBottom: 10 }}>
              <h3 style={{ margin: 0 }}>Docker Container Policy</h3>
              <button id="checkDockerBtn" type="button" className="btn-secondary btn-sm" onClick={() => void onCheckDocker()}>
                Check Docker Daemon
              </button>
            </div>
            {dockerStatus && (
              <div id="dockerStatusBanner" className="sandbox-status-banner">
                {dockerStatus.available ? '✅ Docker daemon is running' : `⚠️ ${dockerStatus.detail || 'Docker unavailable'}`}
              </div>
            )}
            <div className="row">
              <div>
                <label htmlFor="sbDockerImage">Docker Image</label>
                <input id="sbDockerImage" type="text" value={dockerImage} onChange={(e) => setDockerImage(e.target.value)} />
              </div>
              <div>
                <label htmlFor="sbDockerNetwork">Container Network</label>
                <Select
                  id="sbDockerNetwork"
                  value={dockerNetwork}
                  onValueChange={(v) => setDockerNetwork(v as 'none' | 'bridge' | 'host')}
                  options={[
                    { value: 'none', label: 'none (Air-gapped — no internet)' },
                    { value: 'bridge', label: 'bridge (Allow outbound CLI/API calls)' },
                    { value: 'host', label: 'host' },
                  ]}
                />
              </div>
            </div>
            <div className="row" style={{ marginTop: 10 }}>
              <div>
                <label htmlFor="sbDockerMemory">Memory Limit</label>
                <input id="sbDockerMemory" type="text" value={dockerMemory} onChange={(e) => setDockerMemory(e.target.value)} />
              </div>
              <div>
                <label htmlFor="sbDockerCpus">CPU Limit</label>
                <input id="sbDockerCpus" type="text" value={dockerCpus} onChange={(e) => setDockerCpus(e.target.value)} />
              </div>
            </div>
            <div style={{ marginTop: 10 }}>
              <label htmlFor="sbDockerMountMode">Workspace Mount Mode</label>
              <Select
                id="sbDockerMountMode"
                value={dockerMountMode}
                onValueChange={(v) => setDockerMountMode(v as 'rw' | 'ro')}
                options={[
                  { value: 'rw', label: 'rw (Read-Write)' },
                  { value: 'ro', label: 'ro (Read-Only)' },
                ]}
              />
            </div>
          </div>
        )}

        {mode === 'none' && (
          <div id="sandboxConfigNone" className="sandbox-config-panel">
            <div className="flow-stub-banner">
              <div>OS and container sandboxing are disabled. Agents are constrained only by harness role policies, path-traversal guards, and production-org blocks.</div>
            </div>
          </div>
        )}

        <div className="actions" style={{ marginTop: 18 }}>
          <button id="saveSandboxBtn" className="btn-primary" type="button" disabled={saving} onClick={() => void handleSave()}>
            {saving ? 'Saving...' : 'Save Sandbox Settings'}
          </button>
        </div>
      </div>

      <div className="card" style={{ marginTop: 16 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
          <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 6 }}>
            <RotateCcw size={16} /> Shared Sandbox Rollback Snapshots
          </h3>
          <button type="button" className="btn-secondary btn-sm" onClick={() => void loadRollbacks()}>
            Refresh
          </button>
        </div>
        <p className="muted" style={{ marginBottom: 12 }}>
          Pre-deploy metadata snapshots saved in <code>.harness/rollback/</code>. Run a dry-run preview or reverse-deploy if a shared sandbox breaks.
        </p>
        {rollbackResult && (
          <div
            className="subcard"
            role="status"
            style={{
              marginBottom: 12,
              borderColor: rollbackResult.success ? 'var(--border-strong)' : 'var(--status-danger-border, var(--border-strong))',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                {rollbackResult.success ? (
                  <CheckCircle2 size={15} style={{ color: 'var(--status-success-text)', flexShrink: 0 }} aria-hidden="true" />
                ) : (
                  <AlertTriangle size={15} style={{ color: 'var(--status-danger-text, #ef4444)', flexShrink: 0 }} aria-hidden="true" />
                )}
                <span className={`pill ${rollbackResult.success ? 'pill-completed' : 'pill-aborted'}`}>
                  {rollbackBusyRunId === rollbackResult.runId
                    ? rollbackResult.dryRun
                      ? 'Dry-Run Running'
                      : 'Rollback Running'
                    : rollbackResult.dryRun
                      ? rollbackResult.success
                        ? 'Dry-Run Passed'
                        : 'Dry-Run Failed'
                      : rollbackResult.success
                        ? 'Rollback Succeeded'
                        : 'Rollback Failed'}
                </span>
                <code style={{ fontSize: '0.78rem' }}>{rollbackResult.runId}</code>
                {rollbackResult.targetOrg && (
                  <span className="muted" style={{ fontSize: '0.78rem' }}>
                    Org: <code>{rollbackResult.targetOrg}</code>
                  </span>
                )}
                {rollbackResult.deployId && (
                  <span className="muted" style={{ fontSize: '0.78rem' }}>
                    Deploy ID: <code>{rollbackResult.deployId}</code>
                  </span>
                )}
              </div>
              <button
                type="button"
                className="btn-secondary btn-xs"
                aria-label="Dismiss rollback result"
                onClick={() => setRollbackResult(null)}
              >
                <X size={12} aria-hidden="true" />
              </button>
            </div>
            <div style={{ marginTop: 8, fontSize: '0.84rem', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
              {rollbackResult.message}
            </div>
            {((rollbackResult.restoredFiles && rollbackResult.restoredFiles.length > 0) ||
              (rollbackResult.deletedComponents && rollbackResult.deletedComponents.length > 0)) && (
              <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6, fontSize: '0.78rem' }}>
                {rollbackResult.restoredFiles && rollbackResult.restoredFiles.length > 0 && (
                  <div>
                    <strong>Restored ({rollbackResult.restoredFiles.length}):</strong>{' '}
                    <span className="mono muted">{rollbackResult.restoredFiles.join(', ')}</span>
                  </div>
                )}
                {rollbackResult.deletedComponents && rollbackResult.deletedComponents.length > 0 && (
                  <div>
                    <strong style={{ color: 'var(--status-danger-text, #ef4444)' }}>
                      Deleted via destructiveChangesPost.xml ({rollbackResult.deletedComponents.length}):
                    </strong>{' '}
                    <span className="mono muted">{rollbackResult.deletedComponents.join(', ')}</span>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
        {rollbacks.length === 0 ? (
          <div className="muted">No rollback snapshots recorded yet.</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {rollbacks.map((rb) => {
              const isExpanded = Boolean(expandedSnapshots[rb.runId]);
              const restoreFiles = rb.files.filter((f) => f.existedBefore);
              const deleteFiles = rb.files.filter((f) => !f.existedBefore);
              const isBusy = rollbackBusyRunId === rb.runId;

              return (
                <div
                  key={rb.runId}
                  style={{
                    borderRadius: 8,
                    border: '1px solid var(--border-subtle)',
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 10,
                      padding: '8px 12px',
                      flexWrap: 'wrap',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, minWidth: 0, flex: '1 1 260px' }}>
                      <button
                        type="button"
                        className="btn-secondary btn-xs"
                        aria-expanded={isExpanded}
                        aria-label={`${isExpanded ? 'Collapse' : 'Expand'} files for snapshot ${rb.runId}`}
                        onClick={() => toggleSnapshotExpanded(rb.runId)}
                        style={{ marginTop: 2, flexShrink: 0 }}
                      >
                        {isExpanded ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}
                      </button>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <span style={{ fontWeight: 600, fontSize: '0.85rem' }}>{rb.runId}</span>
                          <span className="pill pill-open" style={{ fontSize: '0.72rem' }}>
                            {restoreFiles.length} restore
                          </span>
                          {deleteFiles.length > 0 && (
                            <span
                              className="pill pill-aborted"
                              style={{ fontSize: '0.72rem', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                              title="Newly created metadata will be deleted via destructiveChangesPost.xml"
                            >
                              <Trash2 size={11} aria-hidden="true" />
                              {deleteFiles.length} delete (destructive)
                            </span>
                          )}
                        </div>
                        <div className="muted" style={{ fontSize: '0.78rem', marginTop: 2 }}>
                          Org: <code>{rb.targetOrg}</code> · {rb.files.length} file(s) · {new Date(rb.createdAt).toLocaleString()}
                        </div>
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                      <button
                        type="button"
                        className="btn-secondary btn-sm"
                        disabled={rollbackBusyRunId !== null}
                        onClick={() => void handleRollback(rb.runId, true)}
                      >
                        {isBusy && rollbackResult?.dryRun ? 'Validating...' : 'Dry-Run Preview'}
                      </button>
                      <button
                        type="button"
                        className="btn-danger btn-sm"
                        disabled={rollbackBusyRunId !== null}
                        onClick={() => setPendingRollback(rb)}
                      >
                        {isBusy && !rollbackResult?.dryRun ? 'Rolling back...' : 'Rollback'}
                      </button>
                    </div>
                  </div>

                  {isExpanded && (
                    <div
                      style={{
                        borderTop: '1px solid var(--border-subtle)',
                        padding: '10px 12px',
                        background: 'var(--bg-subtle, rgba(127, 127, 127, 0.04))',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 10,
                      }}
                    >
                      {rb.files.length === 0 ? (
                        <div className="muted" style={{ fontSize: '0.8rem' }}>No file entries recorded in this snapshot.</div>
                      ) : (
                        <>
                          {restoreFiles.length > 0 && (
                            <div>
                              <div
                                style={{
                                  fontSize: '0.76rem',
                                  fontWeight: 600,
                                  marginBottom: 4,
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: 6,
                                }}
                              >
                                <span className="pill pill-open" style={{ fontSize: '0.7rem' }}>Restore</span>
                                <span className="muted">
                                  {restoreFiles.length} file{restoreFiles.length === 1 ? '' : 's'} restored to pre-deploy state
                                </span>
                              </div>
                              <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 3 }}>
                                {restoreFiles.map((f) => (
                                  <li
                                    key={`restore-${f.relPath}`}
                                    className="mono"
                                    style={{ fontSize: '0.76rem', display: 'flex', alignItems: 'center', gap: 6 }}
                                  >
                                    <FileCode2 size={12} style={{ flexShrink: 0, color: 'var(--accent-text)' }} aria-hidden="true" />
                                    <span style={{ wordBreak: 'break-all' }}>{f.relPath}</span>
                                  </li>
                                ))}
                              </ul>
                            </div>
                          )}

                          {deleteFiles.length > 0 && (
                            <div>
                              <div
                                style={{
                                  fontSize: '0.76rem',
                                  fontWeight: 600,
                                  marginBottom: 4,
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: 6,
                                  flexWrap: 'wrap',
                                }}
                              >
                                <span
                                  className="pill pill-aborted"
                                  style={{ fontSize: '0.7rem', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                                >
                                  <AlertTriangle size={11} aria-hidden="true" />
                                  Delete
                                </span>
                                <span style={{ color: 'var(--status-danger-text, #ef4444)' }}>
                                  {deleteFiles.length} newly created file{deleteFiles.length === 1 ? '' : 's'} will be deleted via{' '}
                                  <code>destructiveChangesPost.xml</code>
                                </span>
                              </div>
                              <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 3 }}>
                                {deleteFiles.map((f) => (
                                  <li
                                    key={`delete-${f.relPath}`}
                                    className="mono"
                                    style={{ fontSize: '0.76rem', display: 'flex', alignItems: 'center', gap: 6 }}
                                  >
                                    <Trash2 size={12} style={{ flexShrink: 0, color: 'var(--status-danger-text, #ef4444)' }} aria-hidden="true" />
                                    <span style={{ wordBreak: 'break-all' }}>{f.relPath}</span>
                                  </li>
                                ))}
                              </ul>
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {pendingRollback && (() => {
        const restoreCount = pendingRollback.files.filter((f) => f.existedBefore).length;
        const deleteFiles = pendingRollback.files.filter((f) => !f.existedBefore);
        const deleteCount = deleteFiles.length;
        const isExecuting = rollbackBusyRunId === pendingRollback.runId;

        return (
          <Dialog.Root
            open
            onOpenChange={(nextOpen) => {
              if (!nextOpen && !isExecuting) {
                setPendingRollback(null);
              }
            }}
          >
            <Dialog.Portal>
              <Dialog.Overlay className="imp-radix-overlay" />
              <Dialog.Content className="app-modal" aria-describedby={undefined}>
                <div className="app-modal-header">
                  <div>
                    <span className="gate-kicker">Destructive Org Action &middot; Rollback</span>
                    <Dialog.Title className="app-modal-title">Confirm Shared Sandbox Rollback</Dialog.Title>
                  </div>
                  <Dialog.Close asChild>
                    <button type="button" className="btn-secondary btn-xs" aria-label="Close dialog" disabled={isExecuting}>
                      <X size={14} aria-hidden="true" />
                    </button>
                  </Dialog.Close>
                </div>

                <div className="app-modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <p style={{ margin: 0, fontSize: '0.88rem' }}>
                    You are about to execute a live reverse-deployment against org{' '}
                    <code>{pendingRollback.targetOrg}</code> using snapshot{' '}
                    <code>{pendingRollback.runId}</code>.
                  </p>

                  <div className="subcard" style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: '0.84rem' }}>
                    <div>
                      <strong>Target Org:</strong> <code>{pendingRollback.targetOrg}</code>
                    </div>
                    <div>
                      <strong>Snapshot Run ID:</strong> <code>{pendingRollback.runId}</code>
                    </div>
                    <div>
                      <strong>Files to restore:</strong> {restoreCount} pre-existing file{restoreCount === 1 ? '' : 's'}
                    </div>
                    <div>
                      <strong>Newly created files to delete:</strong> {deleteCount} file{deleteCount === 1 ? '' : 's'}
                    </div>
                  </div>

                  {deleteCount > 0 && (
                    <div
                      className="flow-stub-banner"
                      role="alert"
                      style={{
                        borderColor: 'var(--status-danger-border, #ef4444)',
                        alignItems: 'flex-start',
                        flexDirection: 'column',
                        gap: 6,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
                        <AlertTriangle size={15} aria-hidden="true" />
                        <span>
                          Warning: {deleteCount} newly created metadata file{deleteCount === 1 ? '' : 's'} will be permanently deleted via{' '}
                          <code>destructiveChangesPost.xml</code>.
                        </span>
                      </div>
                      <ul
                        className="mono"
                        style={{
                          margin: 0,
                          paddingLeft: 18,
                          fontSize: '0.75rem',
                          maxHeight: 140,
                          overflowY: 'auto',
                          width: '100%',
                        }}
                      >
                        {deleteFiles.map((f) => (
                          <li key={f.relPath}>{f.relPath}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>

                <div className="app-modal-footer">
                  <Dialog.Close asChild>
                    <button type="button" className="btn-secondary btn-sm" disabled={isExecuting}>
                      Cancel
                    </button>
                  </Dialog.Close>
                  <button
                    type="button"
                    className="btn-danger btn-sm btn-with-icon"
                    disabled={isExecuting}
                    onClick={() => {
                      const runId = pendingRollback.runId;
                      setPendingRollback(null);
                      void handleRollback(runId, false);
                    }}
                  >
                    <RotateCcw size={14} aria-hidden="true" />
                    <span>Confirm Live Rollback</span>
                  </button>
                </div>
              </Dialog.Content>
            </Dialog.Portal>
          </Dialog.Root>
        );
      })()}
    </section>
  );
};
