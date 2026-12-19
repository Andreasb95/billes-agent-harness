import React, { useEffect, useRef, useState } from 'react';
import { AttachedFileItem, FLOW_MODES, FlowMode, ProviderModelOption, SddRole, SfOrgInfo } from '../types';

interface LauncherViewProps {
  selectedFlowMode: FlowMode;
  orgs: SfOrgInfo[];
  branches: string[];
  currentBranch?: string;
  availableModels: ProviderModelOption[];
  modelOverride?: string;
  activeProvider: string;
  isRunning: boolean;
  onSelectFlowMode: (mode: FlowMode) => void;
  onStart: (params: {
    featureRequest: string;
    flowMode: FlowMode;
    agentRole?: SddRole;
    attachedFiles: AttachedFileItem[];
    modelOverride?: string;
    devOrg?: string;
    baseBranch?: string;
    skipTests: boolean;
  }) => void;
  onOpenSettings: () => void;
  onToast: (msg: string, variant?: 'info' | 'success' | 'error') => void;
}

const PROVIDER_DISPLAY: Record<string, string> = {
  copilot: 'GitHub Copilot',
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  gemini: 'Gemini',
};

export const LauncherView: React.FC<LauncherViewProps> = ({
  selectedFlowMode,
  orgs,
  branches,
  currentBranch,
  availableModels,
  modelOverride,
  activeProvider,
  isRunning,
  onSelectFlowMode,
  onStart,
  onOpenSettings,
  onToast,
}) => {
  const [featureRequest, setFeatureRequest] = useState('');
  const [agentRole, setAgentRole] = useState<string>('');
  const [selectedOrg, setSelectedOrg] = useState<string>('');
  const [selectedBranch, setSelectedBranch] = useState<string>(currentBranch || '');
  const [selectedModel, setSelectedModel] = useState<string>(modelOverride || '');
  const [skipTests, setSkipTests] = useState(false);
  const [attachedFiles, setAttachedFiles] = useState<AttachedFileItem[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const branchTouchedRef = useRef(false);
  const modelTouchedRef = useRef(false);
  const promptRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!branchTouchedRef.current && currentBranch) {
      setSelectedBranch(currentBranch);
    }
  }, [currentBranch]);

  useEffect(() => {
    if (!modelTouchedRef.current && modelOverride !== undefined) {
      setSelectedModel(modelOverride);
    }
  }, [modelOverride]);

  const cfg = FLOW_MODES[selectedFlowMode] || FLOW_MODES.sdd;
  const nonProdOrgs = orgs.filter((o) => {
    const typeLower = (o.type || '').toLowerCase();
    return o.isSandbox || o.isScratch || typeLower.includes('sandbox') || typeLower.includes('scratch');
  });

  const handleAddFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const MAX_FILE_BYTES = 2 * 1024 * 1024;
    const loaded: AttachedFileItem[] = [];
    for (const file of Array.from(fileList)) {
      if (file.size > MAX_FILE_BYTES) {
        onToast(`Skipped "${file.name}" (exceeds 2 MB limit).`, 'error');
        continue;
      }
      const content = await file.text();
      loaded.push({ name: file.name, content });
    }
    if (loaded.length === 0) return;
    setAttachedFiles((prev) => {
      const next = [...prev];
      for (const item of loaded) {
        const idx = next.findIndex((x) => x.name === item.name);
        if (idx >= 0) next[idx] = item;
        else next.push(item);
      }
      return next;
    });
  };

  const handleStart = () => {
    const trimmed = featureRequest.trim();
    if (!trimmed) {
      onToast('Please describe the task or feature request first.', 'error');
      promptRef.current?.focus();
      return;
    }
    onStart({
      featureRequest: trimmed,
      flowMode: cfg.id,
      agentRole: (agentRole || undefined) as SddRole | undefined,
      attachedFiles,
      modelOverride: selectedModel || undefined,
      devOrg: selectedOrg || undefined,
      baseBranch: selectedBranch || undefined,
      skipTests,
    });
  };

  return (
    <section id="view-launcher" className="view-section active">
      <div className="launcher-header">
        <h2>Start a New Flow</h2>
        <p>Choose the workflow that best fits your task, configure options, and launch directly.</p>
      </div>

      <div className="flow-cards-grid" id="flowCardsGrid">
        <button
          type="button"
          className={`flow-mode-card${selectedFlowMode === 'sdd' ? ' active' : ''}`}
          data-flow-mode="sdd"
          onClick={() => onSelectFlowMode('sdd')}
        >
          <div className="flow-card-top">
            <div className="flow-card-icon">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><polyline points="14 2 14 8 20 8" /><line x1="16" x2="8" y1="13" y2="13" /><line x1="16" x2="8" y1="17" y2="17" /></svg>
            </div>
            <span className="pill pill-completed">Live</span>
          </div>
          <div>
            <h3 className="flow-card-title">SDD Flow</h3>
            <p className="flow-card-sub">Spec-Driven Development</p>
          </div>
          <ul className="flow-card-points">
            <li>Structured spec, architecture plan &amp; branch</li>
            <li>Parallel Developer &amp; Tester Swarm</li>
            <li>Critical Review &amp; approved deploy</li>
          </ul>
        </button>

        <button
          type="button"
          className={`flow-mode-card${selectedFlowMode === 'system-design' ? ' active' : ''}`}
          data-flow-mode="system-design"
          onClick={() => onSelectFlowMode('system-design')}
        >
          <div className="flow-card-top">
            <div className="flow-card-icon">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><rect width="7" height="7" x="3" y="3" rx="1" /><rect width="7" height="7" x="14" y="3" rx="1" /><rect width="7" height="7" x="14" y="14" rx="1" /><rect width="7" height="7" x="3" y="14" rx="1" /></svg>
            </div>
            <span className="pill pill-completed">Live</span>
          </div>
          <div>
            <h3 className="flow-card-title">System Design</h3>
            <p className="flow-card-sub">Architect Sparring</p>
          </div>
          <ul className="flow-card-points">
            <li>Interactive architecture &amp; data model chat</li>
            <li>Interface, Mermaid diagrams &amp; trade-offs</li>
            <li>No code changes before design sign-off</li>
          </ul>
        </button>

        <button
          type="button"
          className={`flow-mode-card${selectedFlowMode === 'build-on-the-go' ? ' active' : ''}`}
          data-flow-mode="build-on-the-go"
          onClick={() => onSelectFlowMode('build-on-the-go')}
        >
          <div className="flow-card-top">
            <div className="flow-card-icon">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" /></svg>
            </div>
            <span className="pill pill-completed">Live</span>
          </div>
          <div>
            <h3 className="flow-card-title">Build on the Go</h3>
            <p className="flow-card-sub">Prototyping</p>
          </div>
          <ul className="flow-card-points">
            <li>Fast, interactive coding chat &amp; prototypes</li>
            <li>Minimal upfront specification</li>
            <li>Ideal for experiments &amp; PoCs</li>
          </ul>
        </button>
      </div>

      <div className="card" id="startCard">
        <div className="card-header-row">
          <h2 id="startCardTitle">{cfg.cardTitle}</h2>
          <span id="startCardModeTag" className="pill pill-open">{cfg.endpointTag}</span>
        </div>

        <label htmlFor="featureInput" id="featureInputLabel">{cfg.promptLabel}</label>
        <textarea
          ref={promptRef}
          id="featureInput"
          placeholder={cfg.promptPlaceholder}
          value={featureRequest}
          onChange={(e) => setFeatureRequest(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !isRunning) {
              e.preventDefault();
              handleStart();
            }
          }}
        />

        {cfg.showOrgBranch && (
          <div className="row" id="flowOrgBranchRow">
            <div>
              <label htmlFor="orgSelect">Development Sandbox (optional)</label>
              <select id="orgSelect" value={selectedOrg} onChange={(e) => setSelectedOrg(e.target.value)}>
                <option value="">Ask during workflow / Offline mode</option>
                {nonProdOrgs.map((o) => {
                  const key = o.alias || o.username;
                  return (
                    <option key={key} value={key}>
                      {o.alias ? `${o.alias} (${o.type}: ${o.username})` : o.username}
                    </option>
                  );
                })}
              </select>
              <div id="orgPills" className="org-pills">
                {nonProdOrgs.slice(0, 6).map((o) => {
                  const key = o.alias || o.username;
                  return (
                    <button
                      key={key}
                      type="button"
                      className={`org-pill${selectedOrg === key ? ' active' : ''}`}
                      onClick={() => setSelectedOrg(selectedOrg === key ? '' : key)}
                    >
                      {o.alias || o.username}
                    </button>
                  );
                })}
              </div>
            </div>
            <div>
              <label htmlFor="branchSelect">Base Git Branch (optional)</label>
              <select
                id="branchSelect"
                value={selectedBranch}
                onChange={(e) => {
                  branchTouchedRef.current = true;
                  setSelectedBranch(e.target.value);
                }}
              >
                <option value="">Ask during workflow</option>
                {branches.map((b) => (
                  <option key={b} value={b}>{b}</option>
                ))}
              </select>
            </div>
          </div>
        )}

        <div style={{ marginTop: 12 }}>
          <label htmlFor="contextFilesInput">Attach Reference Files (drag &amp; drop or browse — CSV, JSON, MD, TXT, XML)</label>
          <div
            id="dropZone"
            className={`drop-zone${dragOver ? ' drag-over' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              void handleAddFiles(e.dataTransfer?.files ?? null);
            }}
          >
            <input
              id="contextFilesInput"
              type="file"
              multiple
              accept=".csv,.json,.txt,.md,.xml,.tsv"
              onChange={(e) => void handleAddFiles(e.target.files)}
            />
            <div id="attachedFilesList" className="file-chips">
              {attachedFiles.length === 0 ? (
                <span className="drop-zone-hint">Drop files here or click to attach context (max 2 MB each)</span>
              ) : (
                attachedFiles.map((f) => (
                  <span key={f.name} className="file-chip">
                    {f.name} ({Math.max(1, Math.round(f.content.length / 1024))}KB)
                    <button
                      type="button"
                      aria-label={`Remove ${f.name}`}
                      onClick={() => setAttachedFiles((prev) => prev.filter((x) => x.name !== f.name))}
                    >
                      &times;
                    </button>
                  </span>
                ))
              )}
            </div>
          </div>
        </div>

        <div className="actions">
          <button id="startBtn" className="btn-primary" type="button" disabled={isRunning} title="Launch workflow (Ctrl+Enter)" onClick={handleStart}>
            {cfg.buttonLabel}
          </button>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <label htmlFor="quickAgentSelect" style={{ margin: 0, fontSize: '0.8rem' }}>Agent:</label>
            <select
              id="quickAgentSelect"
              style={{ width: 'auto', padding: '6px 10px', fontSize: '0.82rem' }}
              value={agentRole}
              onChange={(e) => setAgentRole(e.target.value)}
            >
              <option value="">Auto (Optional)</option>
              <option value="business-developer">Business Developer</option>
              <option value="architect">Solution Architect</option>
              <option value="developer">Developer</option>
              <option value="tester">Tester</option>
              <option value="reviewer">Critical Reviewer</option>
              <option value="deploy-manager">Deploy Manager</option>
            </select>
          </div>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <label htmlFor="quickModelSelect" style={{ margin: 0, fontSize: '0.8rem' }}>Model:</label>
            <select
              id="quickModelSelect"
              style={{ width: 'auto', padding: '6px 10px', fontSize: '0.82rem' }}
              value={selectedModel}
              onChange={(e) => {
                modelTouchedRef.current = true;
                setSelectedModel(e.target.value);
              }}
            >
              <option value="">Default (Tier Routing)</option>
              {availableModels.map((m) => (
                <option key={m.id} value={m.id}>{m.label || m.id}</option>
              ))}
            </select>
          </div>
          <button
            id="activeProviderPill"
            type="button"
            className="btn-secondary btn-sm"
            title="Provider is configured in Settings"
            onClick={onOpenSettings}
          >
            Provider: <strong id="activeProviderLabel">{PROVIDER_DISPLAY[activeProvider] || activeProvider}</strong>
          </button>
          {cfg.showSkipTests && (
            <label id="skipTestsWrap" className="checkbox-inline" style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
              <input
                id="skipTestsCheckbox"
                type="checkbox"
                style={{ width: 'auto' }}
                checked={skipTests}
                onChange={(e) => setSkipTests(e.target.checked)}
              />
              <span>Skip Tests (<code>--skip-tests</code>)</span>
            </label>
          )}
        </div>
      </div>
    </section>
  );
};
