import React, { useEffect, useRef, useState } from 'react';
import { FileCode2, FileJson, FileSpreadsheet, FileText, LayoutGrid, Play, UploadCloud, X, Zap } from 'lucide-react';
import { AttachedFileItem, FLOW_MODES, FlowMode, ProviderModelOption, SddRole, SfOrgInfo } from '../types';
import { Select } from './Select';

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
  const fileInputRef = useRef<HTMLInputElement>(null);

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
    if (!fileList || fileList.length === 0) {
      return;
    }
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
    if (loaded.length === 0) {
      return;
    }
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

  const getFileIcon = (name: string) => {
    const ext = name.split('.').pop()?.toLowerCase();
    if (ext === 'json') {
      return <FileJson size={15} strokeWidth={1.9} aria-hidden="true" />;
    }
    if (ext === 'csv' || ext === 'tsv') {
      return <FileSpreadsheet size={15} strokeWidth={1.9} aria-hidden="true" />;
    }
    if (ext === 'xml') {
      return <FileCode2 size={15} strokeWidth={1.9} aria-hidden="true" />;
    }
    return <FileText size={15} strokeWidth={1.9} aria-hidden="true" />;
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
              <FileText size={18} strokeWidth={1.9} aria-hidden="true" />
            </div>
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
              <LayoutGrid size={18} strokeWidth={1.9} aria-hidden="true" />
            </div>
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
              <Zap size={18} strokeWidth={1.9} aria-hidden="true" />
            </div>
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
              <Select
                id="orgSelect"
                value={selectedOrg}
                onValueChange={setSelectedOrg}
                options={[
                  { value: '', label: 'Ask during workflow / Offline mode' },
                  ...nonProdOrgs.map((o) => {
                    const key = o.alias || o.username;
                    return {
                      value: key,
                      label: o.alias ? `${o.alias} (${o.type}: ${o.username})` : o.username,
                    };
                  }),
                ]}
              />
              <div id="orgPills" className="org-pills">
                {nonProdOrgs.slice(0, 6).map((o) => {
                  const key = o.alias || o.username;
                  const getFileIcon = (name: string) => {
    const ext = name.split('.').pop()?.toLowerCase();
    if (ext === 'json') {
      return <FileJson size={15} strokeWidth={1.9} aria-hidden="true" />;
    }
    if (ext === 'csv' || ext === 'tsv') {
      return <FileSpreadsheet size={15} strokeWidth={1.9} aria-hidden="true" />;
    }
    if (ext === 'xml') {
      return <FileCode2 size={15} strokeWidth={1.9} aria-hidden="true" />;
    }
    return <FileText size={15} strokeWidth={1.9} aria-hidden="true" />;
  };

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
              <Select
                id="branchSelect"
                value={selectedBranch}
                onValueChange={(val) => {
                  branchTouchedRef.current = true;
                  setSelectedBranch(val);
                }}
                options={[
                  { value: '', label: 'Ask during workflow' },
                  ...branches.map((b) => ({ value: b, label: b })),
                ]}
              />
            </div>
          </div>
        )}

        <div style={{ marginTop: 14 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
            <label htmlFor="contextFilesInput" style={{ margin: 0 }}>
              Reference Files <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>(optional)</span>
            </label>
            {attachedFiles.length > 1 && (
              <button
                type="button"
                className="btn-secondary btn-xs"
                onClick={() => setAttachedFiles([])}
              >
                Clear all ({attachedFiles.length})
              </button>
            )}
          </div>
          <div
            id="dropZone"
            role="button"
            tabIndex={0}
            className={`drop-zone-modern${dragOver ? ' drag-over' : ''}`}
            onClick={() => fileInputRef.current?.click()}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                fileInputRef.current?.click();
              }
            }}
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
              ref={fileInputRef}
              id="contextFilesInput"
              type="file"
              multiple
              accept=".csv,.json,.txt,.md,.xml,.tsv"
              className="sr-only"
              onChange={(e) => {
                void handleAddFiles(e.target.files);
                e.target.value = '';
              }}
            />
            <div className="drop-zone-empty">
              <div className="drop-zone-icon-badge">
                <UploadCloud size={18} strokeWidth={1.9} aria-hidden="true" />
              </div>
              <div className="drop-zone-text">
                <strong>Drop files here</strong> or <span className="drop-zone-link">browse</span>
                <div className="drop-zone-sub">
                  CSV, JSON, MD, TXT, XML &middot; max 2 MB each
                </div>
              </div>
            </div>

            {attachedFiles.length > 0 && (
              <div id="attachedFilesList" className="drop-zone-files" onClick={(e) => e.stopPropagation()}>
                {attachedFiles.map((f) => (
                  <div key={f.name} className="attached-file-pill">
                    <span className="attached-file-icon">{getFileIcon(f.name)}</span>
                    <span className="attached-file-name">{f.name}</span>
                    <span className="attached-file-size">{Math.max(1, Math.round(f.content.length / 1024))} KB</span>
                    <button
                      type="button"
                      className="sandbox-chip-remove"
                      aria-label={`Remove ${f.name}`}
                      title={`Remove ${f.name}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setAttachedFiles((prev) => prev.filter((x) => x.name !== f.name));
                      }}
                    >
                      <X size={12} strokeWidth={2.2} aria-hidden="true" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="actions" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <label htmlFor="quickAgentSelect" style={{ margin: 0, fontSize: '0.8rem' }}>Agent:</label>
              <Select
                id="quickAgentSelect"
                className="radix-select-compact"
                value={agentRole}
                onValueChange={setAgentRole}
                options={[
                  { value: '', label: 'Auto (Optional)' },
                  { value: 'business-developer', label: 'Business Developer' },
                  { value: 'architect', label: 'Solution Architect' },
                  { value: 'developer', label: 'Developer' },
                  { value: 'tester', label: 'Tester' },
                  { value: 'reviewer', label: 'Critical Reviewer' },
                  { value: 'deploy-manager', label: 'Deploy Manager' },
                ]}
              />
            </div>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <label htmlFor="quickModelSelect" style={{ margin: 0, fontSize: '0.8rem' }}>Model:</label>
              <Select
                id="quickModelSelect"
                className="radix-select-compact"
                value={selectedModel}
                onValueChange={(val) => {
                  modelTouchedRef.current = true;
                  setSelectedModel(val);
                }}
                options={[
                  { value: '', label: 'Default (Tier Routing)' },
                  ...availableModels.map((m) => ({ value: m.id, label: m.label || m.id })),
                ]}
              />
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
          <button
            id="startBtn"
            className="btn-primary btn-with-icon"
            type="button"
            disabled={isRunning}
            title="Launch workflow (Ctrl+Enter)"
            onClick={handleStart}
          >
            <Play size={14} strokeWidth={2.2} aria-hidden="true" />
            <span>Start</span>
          </button>
        </div>
      </div>
    </section>
  );
};
