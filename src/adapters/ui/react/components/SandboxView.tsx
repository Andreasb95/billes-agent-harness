import React, { useEffect, useState } from 'react';
import { HarnessConfig } from '../types';

interface SandboxViewProps {
  qualityConfig?: HarnessConfig;
  dockerStatus: { available: boolean; detail?: string } | null;
  onSaveSandbox: (sandbox: NonNullable<HarnessConfig['sandbox']>) => Promise<void>;
  onCheckDocker: () => Promise<void>;
}

export const SandboxView: React.FC<SandboxViewProps> = ({
  qualityConfig,
  dockerStatus,
  onSaveSandbox,
  onCheckDocker,
}) => {
  const sb = qualityConfig?.sandbox;
  const [mode, setMode] = useState<'copilot' | 'docker' | 'none'>(sb?.mode || 'copilot');
  const [copilotEnabled, setCopilotEnabled] = useState<boolean>(sb?.enabled ?? true);
  const [copilotWritePaths, setCopilotWritePaths] = useState((sb?.readwritePaths || []).join(', '));
  const [copilotNetDomains, setCopilotNetDomains] = useState((sb?.allowedHosts || []).join(', '));
  const [dockerImage, setDockerImage] = useState(sb?.docker?.image || 'node:20-bookworm-slim');
  const [dockerNetwork, setDockerNetwork] = useState<'none' | 'bridge' | 'host'>(sb?.docker?.networkMode || 'none');
  const [dockerMemory, setDockerMemory] = useState(sb?.docker?.memoryLimit || '2g');
  const [dockerCpus, setDockerCpus] = useState(sb?.docker?.cpuLimit || '2');
  const [dockerMountMode, setDockerMountMode] = useState<'rw' | 'ro'>(sb?.docker?.mountMode || 'rw');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!sb) return;
    setMode(sb.mode || 'copilot');
    setCopilotEnabled(sb.enabled ?? true);
    setCopilotWritePaths((sb.readwritePaths || []).join(', '));
    setCopilotNetDomains((sb.allowedHosts || []).join(', '));
    if (sb.docker) {
      setDockerImage(sb.docker.image || 'node:20-bookworm-slim');
      setDockerNetwork(sb.docker.networkMode || 'none');
      setDockerMemory(sb.docker.memoryLimit || '2g');
      setDockerCpus(sb.docker.cpuLimit || '2');
      setDockerMountMode(sb.docker.mountMode || 'rw');
    }
  }, [sb]);

  const parseCsv = (v: string) => v.split(',').map((x) => x.trim()).filter(Boolean);

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSaveSandbox({
        mode,
        enabled: mode === 'copilot' ? copilotEnabled : false,
        addCurrentWorkingDirectory: sb?.addCurrentWorkingDirectory ?? true,
        sandboxMcpServers: sb?.sandboxMcpServers ?? true,
        sandboxLspServers: sb?.sandboxLspServers ?? true,
        sandboxExtensions: sb?.sandboxExtensions ?? true,
        allowBypass: sb?.allowBypass ?? false,
        allowDevToolAccess: sb?.allowDevToolAccess ?? true,
        readonlyPaths: sb?.readonlyPaths || [],
        readwritePaths: parseCsv(copilotWritePaths),
        allowedHosts: parseCsv(copilotNetDomains),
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

  return (
    <section id="view-sandbox" className="view-section active">
      <div className="card">
        <div className="launcher-header">
          <h2>Agent Sandbox Settings</h2>
          <p>Choose how agents are isolated during execution &mdash; via Copilot SDK&apos;s built-in OS sandbox or an isolated Docker container.</p>
        </div>

        <div className="flow-cards-grid" id="sandboxModeCards">
          <button type="button" className={`flow-mode-card${mode === 'copilot' ? ' active' : ''}`} data-sandbox-mode="copilot" onClick={() => setMode('copilot')}>
            <div className="flow-card-top">
              <div className="flow-card-icon">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" /></svg>
              </div>
              <span className="pill pill-completed">Default</span>
            </div>
            <div>
              <h3 className="flow-card-title">Copilot SDK Sandbox</h3>
              <p className="flow-card-sub">Built-in OS isolation</p>
            </div>
            <ul className="flow-card-points">
              <li>Built into <code>@github/copilot-sdk</code></li>
              <li>Controls filesystem paths &amp; network hosts</li>
              <li>Confines MCP, LSP &amp; extension processes</li>
            </ul>
          </button>
          <button type="button" className={`flow-mode-card${mode === 'docker' ? ' active' : ''}`} data-sandbox-mode="docker" onClick={() => setMode('docker')}>
            <div className="flow-card-top">
              <div className="flow-card-icon">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" /></svg>
              </div>
              <span className="pill pill-open">Container</span>
            </div>
            <div>
              <h3 className="flow-card-title">Docker Container</h3>
              <p className="flow-card-sub">Full container isolation</p>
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
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10" /><line x1="4.93" x2="19.07" y1="4.93" y2="19.07" /></svg>
              </div>
              <span className="pill pill-minor">Unisolated</span>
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
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10, fontWeight: 500, cursor: 'pointer' }}>
              <input type="checkbox" style={{ width: 'auto' }} checked={copilotEnabled} onChange={(e) => setCopilotEnabled(e.target.checked)} />
              <span>Enable Copilot OS Sandbox</span>
            </label>
            <div className="row">
              <div>
                <label htmlFor="sbCopilotWritePaths">Read/Write Paths (comma-separated)</label>
                <input id="sbCopilotWritePaths" type="text" value={copilotWritePaths} onChange={(e) => setCopilotWritePaths(e.target.value)} />
              </div>
              <div>
                <label htmlFor="sbCopilotNetDomains">Allowed Hosts (comma-separated)</label>
                <input id="sbCopilotNetDomains" type="text" value={copilotNetDomains} onChange={(e) => setCopilotNetDomains(e.target.value)} />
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
                <select id="sbDockerNetwork" value={dockerNetwork} onChange={(e) => setDockerNetwork(e.target.value as 'none' | 'bridge' | 'host')}>
                  <option value="none">none (Air-gapped — no internet)</option>
                  <option value="bridge">bridge (Allow outbound CLI/API calls)</option>
                  <option value="host">host</option>
                </select>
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
              <select id="sbDockerMountMode" value={dockerMountMode} onChange={(e) => setDockerMountMode(e.target.value as 'rw' | 'ro')}>
                <option value="rw">rw (Read-Write)</option>
                <option value="ro">ro (Read-Only)</option>
              </select>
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
    </section>
  );
};
