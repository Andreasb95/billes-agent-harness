import React, { useEffect, useState } from 'react';
import { AlertTriangle, ArrowRight, Ban, Box, Folder, Globe, RotateCcw, Shield } from 'lucide-react';
import { HarnessConfig } from '../types';
import { fetchFromHost } from '../transport';
import { Select } from './Select';
import { ToggleSwitch } from './ToggleSwitch';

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
  const [rollbacks, setRollbacks] = useState<Array<{ runId: string; targetOrg: string; createdAt: string; files: unknown[] }>>([]);
  const [rollbackStatus, setRollbackStatus] = useState<string>('');

  const loadRollbacks = async () => {
    try {
      const data = await fetchFromHost<{ snapshots?: Array<{ runId: string; targetOrg: string; createdAt: string; files: unknown[] }> }>('/api/rollback');
      if (data) {
        setRollbacks(Array.isArray(data.snapshots) ? data.snapshots : []);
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
    setRollbackStatus(`${dryRun ? 'Dry-run validating' : 'Rolling back'} ${runId}...`);
    try {
      const data = await fetchFromHost<{ message?: string; success?: boolean }>('/api/rollback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ runId, dryRun }),
      });
      setRollbackStatus(data?.message || (data?.success !== false ? 'Succeeded' : 'Failed'));
    } catch (err) {
      setRollbackStatus(err instanceof Error ? err.message : 'Rollback request failed');
    }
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
        {rollbackStatus && (
          <div className="flow-stub-banner" style={{ marginBottom: 10 }}>
            <AlertTriangle size={14} /> <span>{rollbackStatus}</span>
          </div>
        )}
        {rollbacks.length === 0 ? (
          <div className="muted">No rollback snapshots recorded yet.</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {rollbacks.map((rb) => (
              <div
                key={rb.runId}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  padding: '8px 12px',
                  borderRadius: 8,
                  border: '1px solid var(--border-subtle)',
                }}
              >
                <div>
                  <div style={{ fontWeight: 600, fontSize: '0.85rem' }}>{rb.runId}</div>
                  <div className="muted" style={{ fontSize: '0.78rem' }}>
                    Org: <code>{rb.targetOrg}</code> · {rb.files.length} file(s) · {new Date(rb.createdAt).toLocaleString()}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button type="button" className="btn-secondary btn-sm" onClick={() => void handleRollback(rb.runId, true)}>
                    Dry-Run Preview
                  </button>
                  <button type="button" className="btn-danger btn-sm" onClick={() => void handleRollback(rb.runId, false)}>
                    Rollback
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
};
