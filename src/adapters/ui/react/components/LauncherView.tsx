import React, { useEffect, useRef, useState } from 'react';
import { FileCode2, FileJson, FileSpreadsheet, FileText, Layers, LayoutGrid, Play, RefreshCw, UploadCloud, X, Zap } from 'lucide-react';
import { fetchFromHost } from '../transport';
import { AttachedFileItem, FLOW_MODES, FlowMetadataUi, FlowMode, FlowModeConfig, HarnessConfig, ProviderModelOption, SddRole, SfOrgInfo } from '../types';
import { Select } from './Select';

const BUILTIN_FLOW_IDS = new Set<string>(['sdd', 'system-design', 'build-on-the-go']);

interface LauncherViewProps {
  selectedFlowMode: FlowMode | string;
  orgs: SfOrgInfo[];
  orgsLoading?: boolean;
  onRefreshOrgs?: () => void;
  branches: string[];
  currentBranch?: string;
  availableModels: ProviderModelOption[];
  modelOverride?: string;
  activeProvider: string;
  sandboxMode?: 'auto' | 'copilot' | 'docker' | 'none';
  qualityConfig?: HarnessConfig;
  isSalesforceProject?: boolean;
  isRunning: boolean;
  initialFlows?: FlowMetadataUi[];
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

const LauncherViewInner: React.FC<LauncherViewProps> = ({
  selectedFlowMode,
  orgs,
  orgsLoading = false,
  onRefreshOrgs,
  branches,
  currentBranch,
  availableModels,
  modelOverride,
  activeProvider,
  sandboxMode = 'none',
  qualityConfig,
  isSalesforceProject = true,
  isRunning,
  initialFlows = [],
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
  const [discoveredFlows, setDiscoveredFlows] = useState<FlowMetadataUi[]>(initialFlows);
  const branchTouchedRef = useRef(false);
  const modelTouchedRef = useRef(false);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let cancelled = false;
    void fetchFromHost<{ flows?: FlowMetadataUi[] } | FlowMetadataUi[]>('/api/flows')
      .then((res) => {
        if (cancelled || !res) return;
        const list = Array.isArray(res) ? res : Array.isArray(res.flows) ? res.flows : [];
        if (list.length > 0) {
          setDiscoveredFlows(list);
        }
      })
      .catch(() => {
        // Fail silently with built-in defaults so SSR and offline environments never break
      });
    return () => {
      cancelled = true;
    };
  }, []);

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

  const customFlows = discoveredFlows.filter((f) => f && typeof f.id === 'string' && !BUILTIN_FLOW_IDS.has(f.id));
  const selectedCustomFlow = customFlows.find((f) => f.id === selectedFlowMode);
  const cfg: FlowModeConfig =
    FLOW_MODES[selectedFlowMode as FlowMode] ||
    (selectedCustomFlow
      ? {
          id: selectedCustomFlow.id as FlowMode,
          name: selectedCustomFlow.name,
          subtitle: selectedCustomFlow.kind || 'Custom Flow',
          buttonLabel: selectedCustomFlow.uiHints?.launcherTitle || `Start ${selectedCustomFlow.name}`,
          cardTitle: `${selectedCustomFlow.uiHints?.launcherTitle || selectedCustomFlow.name} — Configuration`,
          promptLabel: selectedCustomFlow.description || `Describe what you want to run with ${selectedCustomFlow.name}`,
          promptPlaceholder: selectedCustomFlow.description || 'Describe your task or feature request...',
          endpointTag: selectedCustomFlow.uiHints?.bannerLabel || selectedCustomFlow.kind || 'Custom Flow',
          showOrgBranch: true,
          showSkipTests: true,
        }
      : FLOW_MODES.sdd);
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
    const sfEnabled = qualityConfig?.features?.salesforce ?? true;
    onStart({
      featureRequest: trimmed,
      flowMode: cfg.id,
      agentRole: (agentRole || undefined) as SddRole | undefined,
      attachedFiles,
      modelOverride: selectedModel || undefined,
      devOrg: sfEnabled ? (selectedOrg || undefined) : undefined,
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

  const sfEnabled = qualityConfig?.features?.salesforce ?? true;
  const sandboxLabel = sandboxMode === 'docker' ? 'Docker' : sandboxMode === 'copilot' ? 'Copilot' : 'Host';
  const configuredTools = (qualityConfig?.reviewer?.qualityTools || [])
    .filter((t) => t.enabled !== false)
    .map((t) => t.name || t.id);
  const pipelineSteps =
    selectedFlowMode === 'sdd'
      ? [
          { name: '1. Business Developer', tag: 'Spec & AC' },
          { name: '2. Solution Architect', tag: 'Plan & Gate' },
          { name: '3. Developer Swarm', tag: sfEnabled ? 'Apex & LWC' : 'Code & Files' },
          { name: '4. Tester Swarm', tag: skipTests ? 'Skipped' : sfEnabled ? '>=85% Cov' : 'Tests & QA' },
          { name: '5. Critical Reviewer', tag: 'Quality & Diff' },
          ...(sfEnabled ? [{ name: '6. Deploy Manager', tag: 'Sandbox Gate' }] : []),
        ]
      : selectedFlowMode === 'system-design'
        ? [
            { name: '1. Spec & Architect Chat', tag: 'Read-Only' },
            { name: '2. Scope & Acceptance Criteria', tag: 'Codebase-Aware' },
            { name: '3. Save & Queue Spec', tag: 'Factory Queue' },
          ]
        : selectedCustomFlow
          ? [
              { name: selectedCustomFlow.name, tag: selectedCustomFlow.uiHints?.bannerLabel || selectedCustomFlow.kind || 'Custom' },
              ...(selectedCustomFlow.supportsWorktrees ? [{ name: 'Git Worktrees', tag: 'Supported' }] : []),
              ...(selectedCustomFlow.supportsResume ? [{ name: 'Session Resume', tag: 'Supported' }] : []),
              ...(selectedCustomFlow.supportsSpecToPr ? [{ name: 'Spec-to-PR', tag: 'Supported' }] : []),
            ]
          : [
              { name: '1. Rapid Prototype', tag: 'Interactive' },
              { name: '2. Iterative Build', tag: 'Workspace' },
              { name: '3. Quick Validate', tag: skipTests ? 'No Tests' : sfEnabled ? 'Apex / Jest' : 'Tests / Lint' },
            ];

  return (
    <section id="view-launcher" className="view-section active">
      <div className="launcher-header">
        <h2>Start Flow</h2>
        <p>Select pipeline mode, target environment, and feature specification.</p>
      </div>

      <div className="launcher-split-grid">
        <div className="launcher-main">
          <div className="card" id="startCard" style={{ marginBottom: 0 }}>
            <div className="card-header-row">
              <h2 id="startCardTitle">{cfg.cardTitle}</h2>
              <span id="startCardModeTag" className="pill pill-open">{cfg.endpointTag}</span>
            </div>

            <div className="flow-mode-tabs" id="flowCardsGrid" role="tablist" aria-label="Flow modes">
              <button
                type="button"
                role="tab"
                aria-selected={selectedFlowMode === 'sdd'}
                className={`flow-mode-tab flow-mode-card${selectedFlowMode === 'sdd' ? ' active' : ''}`}
                data-flow-mode="sdd"
                onClick={() => onSelectFlowMode('sdd')}
              >
                <FileText size={15} strokeWidth={1.9} aria-hidden="true" />
                <span>SDD Flow</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={selectedFlowMode === 'system-design'}
                className={`flow-mode-tab flow-mode-card${selectedFlowMode === 'system-design' ? ' active' : ''}`}
                data-flow-mode="system-design"
                onClick={() => onSelectFlowMode('system-design')}
              >
                <LayoutGrid size={15} strokeWidth={1.9} aria-hidden="true" />
                <span>Factory Spec</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={selectedFlowMode === 'build-on-the-go'}
                className={`flow-mode-tab flow-mode-card${selectedFlowMode === 'build-on-the-go' ? ' active' : ''}`}
                data-flow-mode="build-on-the-go"
                onClick={() => onSelectFlowMode('build-on-the-go')}
              >
                <Zap size={15} strokeWidth={1.9} aria-hidden="true" />
                <span>Build on the Go</span>
              </button>
              {customFlows.map((flow) => (
                <button
                  key={flow.id}
                  type="button"
                  role="tab"
                  aria-selected={selectedFlowMode === flow.id}
                  className={`flow-mode-tab flow-mode-card${selectedFlowMode === flow.id ? ' active' : ''}`}
                  data-flow-mode={flow.id}
                  data-flow-kind={flow.kind}
                  title={flow.description}
                  onClick={() => onSelectFlowMode(flow.id as FlowMode)}
                >
                  <Layers size={15} strokeWidth={1.9} aria-hidden="true" />
                  <span>{flow.uiHints?.launcherTitle || flow.name}</span>
                </button>
              ))}
            </div>

        <label htmlFor="featureInput" id="featureInputLabel">
          {!sfEnabled && cfg.id === 'sdd' ? 'What would you like to build or change?' : cfg.promptLabel}
        </label>
        <textarea
          ref={promptRef}
          id="featureInput"
          style={{ maxHeight: '260px', overflowY: 'auto' }}
          placeholder={
            !sfEnabled && cfg.id === 'sdd'
              ? 'Example: Add a new API endpoint with input validation, error handling, and unit tests.'
              : !sfEnabled && cfg.id === 'build-on-the-go'
                ? 'Example: Prototype a CLI command or UI component with unit tests.'
                : cfg.promptPlaceholder
          }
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
            {sfEnabled && (
              <div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 6 }}>
                  <label htmlFor="orgSelect" style={{ margin: 0 }}>Development Sandbox (optional)</label>
                  {onRefreshOrgs && (
                    <button
                      type="button"
                      className="icon-btn"
                      title="Refresh Salesforce orgs"
                      aria-label="Refresh Salesforce orgs"
                      disabled={orgsLoading}
                      onClick={onRefreshOrgs}
                      style={{ padding: '2px 6px' }}
                    >
                      <RefreshCw
                        size={12}
                        strokeWidth={2}
                        className={orgsLoading ? 'spin-icon' : undefined}
                        aria-hidden="true"
                      />
                    </button>
                  )}
                </div>
                <Select
                  id="orgSelect"
                  value={selectedOrg}
                  onValueChange={setSelectedOrg}
                  options={[
                    {
                      value: '',
                      label:
                        orgsLoading && orgs.length === 0
                          ? 'Loading Salesforce orgs…'
                          : 'Ask during workflow / Offline mode',
                    },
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
            )}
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
            <span>{cfg.buttonLabel}</span>
          </button>
        </div>
      </div>
        </div>

        <aside className="launcher-aside" aria-label="Preflight summary">
          <div className="preflight-card">
            <div className="preflight-head">
              <h3>Org &amp; Sandbox Preflight</h3>
              <span className={`pill ${isSalesforceProject ? 'pill-passed' : 'pill-warn'}`}>
                {isSalesforceProject ? 'Ready' : 'Non-SFDX'}
              </span>
            </div>
            <div className="preflight-rows">
              <div className="preflight-row">
                <span className="preflight-key">Target Org</span>
                <span className={`preflight-val${selectedOrg ? ' ok' : ''}`}>
                  {selectedOrg ||
                    (orgsLoading && orgs.length === 0
                      ? 'Loading Salesforce orgs…'
                      : nonProdOrgs.length > 0
                        ? `${nonProdOrgs.length} sandbox(es) available`
                        : 'Offline / Ask')}
                </span>
              </div>
              <div className="preflight-row">
                <span className="preflight-key">Base Branch</span>
                <span className="preflight-val">{selectedBranch || currentBranch || 'Auto / Ask'}</span>
              </div>
              <div className="preflight-row">
                <span className="preflight-key">Provider</span>
                <span className="preflight-val">{PROVIDER_DISPLAY[activeProvider] || activeProvider}</span>
              </div>
              <div className="preflight-row">
                <span className="preflight-key">Sandbox Mode</span>
                <span className="preflight-val">{sandboxLabel}</span>
              </div>
              <div className="preflight-row">
                <span className="preflight-key">Execution Mode</span>
                <button
                  type="button"
                  className="btn-link"
                  onClick={onOpenSettings}
                  title="Configure Autonomous Mode in Settings"
                  style={{
                    background: 'none',
                    border: 'none',
                    padding: 0,
                    cursor: 'pointer',
                    color: qualityConfig?.autonomy?.mode === 'spec-to-pr' ? 'var(--accent)' : 'inherit',
                    fontWeight: qualityConfig?.autonomy?.mode === 'spec-to-pr' ? 600 : 500,
                    fontSize: 'inherit',
                  }}
                >
                  {qualityConfig?.autonomy?.mode === 'spec-to-pr' ? 'Autonomous (spec-to-pr)' : 'Interactive'}
                </button>
              </div>
            </div>
          </div>

          <div className="preflight-card">
            <div className="preflight-head">
              <h3>{selectedFlowMode === 'sdd' ? '6-Agent Pipeline' : cfg.name}</h3>
              <span className="pipeline-step-tag">{cfg.endpointTag}</span>
            </div>
            <ol className="pipeline-list">
              {pipelineSteps.map((step) => (
                <li key={step.name} className="pipeline-step-row">
                  <span className="pipeline-step-name">{step.name}</span>
                  <span className="pipeline-step-tag">{step.tag}</span>
                </li>
              ))}
            </ol>
          </div>

          <div className="preflight-card">
            <div className="preflight-head">
              <h3>Quality Gates Enabled</h3>
            </div>
            <div className="gate-pill-list">
              {configuredTools.length > 0 ? (
                configuredTools.map((toolName) => (
                  <span key={toolName} className="gate-pill">{toolName}</span>
                ))
              ) : (
                <>
                  <span className="gate-pill">Local XML Preflight</span>
                  <span className="gate-pill">Critical Review</span>
                </>
              )}
              {cfg.showSkipTests && (
                <span className="gate-pill">
                  {skipTests ? 'Apex Tests: Skipped' : 'Apex Tests >= 85%'}
                </span>
              )}
            </div>
          </div>
        </aside>
      </div>
    </section>
  );
};

export const LauncherView = React.memo(LauncherViewInner);
LauncherView.displayName = 'LauncherView';
