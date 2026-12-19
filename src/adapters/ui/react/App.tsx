import React, { useCallback, useEffect, useState } from 'react';
import { GateModal, SettingsModal } from './components/Modals';
import { EvalsView } from './components/EvalsView';
import { HistoryView } from './components/HistoryView';
import { ImprovementsView } from './components/ImprovementsView';
import { LauncherView } from './components/LauncherView';
import { RunView } from './components/RunView';
import { SandboxView } from './components/SandboxView';
import { Sidebar } from './components/Sidebar';
import { fetchFromHost, getTransport, sendToHost, subscribeHostEvents } from './transport';
import {
  AppState,
  FLOW_MODES,
  FlowMode,
  HarnessConfig,
  NavKey,
  RunTabKey,
  SpecSession,
  ToastItem,
  UiEvent,
} from './types';

function createInitialState(): AppState {
  const initialTheme =
    typeof document !== 'undefined' && document.documentElement.getAttribute('data-theme') === 'light'
      ? 'light'
      : 'dark';
  let collapsed = false;
  try {
    collapsed = localStorage.getItem('sf-sdd-sidebar-collapsed') === '1';
  } catch {}

  return {
    initialized: false,
    theme: initialTheme,
    sidebarCollapsed: collapsed,
    mobileMenuOpen: false,
    activeNav: 'launcher',
    activeRunTab: 'feed',
    selectedFlowMode: 'sdd',
    activeRunFlowMode: 'sdd',
    workspaceRoot: '',
    isSalesforceProject: true,
    orgs: [],
    branches: [],
    specs: [],
    activeSpecId: null,
    activeSpec: null,
    qualityConfig: undefined,
    availableModels: [],
    evalScenarios: [],
    isEvalRunning: false,
    evalProgressMsg: '',
    improvements: [],
    isRunning: false,
    badgeState: '',
    badgeText: 'Ready',
    liveStatus: 'Waiting to start...',
    stageIndex: -1,
    cycle: null,
    rawFeed: '',
    packageStatuses: [],
    toolActivities: [],
    agentActivities: [],
    modelUsages: [],
    usageSummary: null,
    contextWindows: [],
    activeGate: null,
    gateMinimized: false,
    settingsOpen: false,
    activeSettingsTab: 'provider',
    dockerStatus: null,
    onePasswordStatus: null,
    toasts: [],
  };
}

export const App: React.FC = () => {
  const [state, setState] = useState<AppState>(createInitialState);
  const [projectBarOpen, setProjectBarOpen] = useState(false);

  const showToast = useCallback((message: string, variant: ToastItem['variant'] = 'info') => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setState((prev) => ({ ...prev, toasts: [...prev.toasts, { id, message, variant }] }));
    setTimeout(() => {
      setState((prev) => ({ ...prev, toasts: prev.toasts.filter((t) => t.id !== id) }));
    }, 3200);
  }, []);

  useEffect(() => {
    document.body.classList.toggle('sidebar-collapsed', state.sidebarCollapsed);
  }, [state.sidebarCollapsed]);

  useEffect(() => {
    document.body.classList.toggle('sidebar-mobile-open', state.mobileMenuOpen);
  }, [state.mobileMenuOpen]);

  useEffect(() => {
    const overlay = document.getElementById('startupOverlay');
    if (overlay) overlay.classList.add('hidden');

    const handleCopyClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      const btn = target?.closest('.copy-code-btn') as HTMLElement | null;
      if (btn?.dataset.code) {
        const text = decodeURIComponent(btn.dataset.code);
        navigator.clipboard
          ?.writeText(text)
          .then(() => {
            const orig = btn.textContent;
            btn.textContent = 'Copied!';
            setTimeout(() => {
              btn.textContent = orig;
            }, 1200);
          })
          .catch(() => {});
      }
    };
    document.addEventListener('click', handleCopyClick);
    return () => document.removeEventListener('click', handleCopyClick);
  }, []);

  const handleHostEvent = useCallback((raw: UiEvent | Record<string, unknown>) => {
    const ev = raw as UiEvent;
    setState((prev) => {
      switch (ev.type) {
        case 'context': {
          return {
            ...prev,
            initialized: true,
            workspaceRoot: ev.workspaceRoot || prev.workspaceRoot,
            isSalesforceProject: ev.isSalesforceProject !== false,
            orgs: ev.orgs || [],
            branches: ev.branches || [],
            currentBranch: ev.currentBranch,
            specs: ev.specs || [],
            qualityConfig: ev.qualityConfig || prev.qualityConfig,
            modelOverride: ev.modelOverride,
            availableModels: ev.availableModels || prev.availableModels,
            evalScenarios: ev.evalScenarios || prev.evalScenarios,
            latestEvalReport: ev.latestEvalReport ?? prev.latestEvalReport,
            improvements: ev.improvements || prev.improvements,
          };
        }
        case 'specs_updated':
          return { ...prev, specs: ev.specs || [] };
        case 'improvements_updated':
          return { ...prev, improvements: ev.proposals || [] };
        case 'spec_loaded':
        case 'spec_updated': {
          const spec = ev.spec;
          const nextMode: FlowMode = spec.flowMode || prev.activeRunFlowMode || 'sdd';
          const stageToStep: Record<string, number> = {
            'business-developer': 0,
            architect: 1,
            'branch-and-sync': 2,
            'development-and-test': 3,
            tester: 4,
            review: 5,
            deploy: 6,
            completed: 7,
          };
          const nextStage = spec.currentStage in stageToStep ? stageToStep[spec.currentStage] : prev.stageIndex;
          if (ev.type === 'spec_loaded') {
            return {
              ...prev,
              activeSpecId: spec.id,
              activeSpec: spec,
              activeRunFlowMode: nextMode,
              stageIndex: nextStage,
              rawFeed: spec.transcript || `### ${spec.featureTitle}\n\n${spec.featureRequest}`,
              liveStatus: `Viewing spec: ${spec.featureTitle} (${spec.status})`,
              activeNav: 'run',
              activeRunTab: 'feed',
            };
          }
          return {
            ...prev,
            activeSpecId: spec.id,
            activeSpec: spec,
            activeRunFlowMode: nextMode,
            stageIndex: nextStage,
          };
        }
        case 'snapshot': {
          const mode = ev.activeSpec?.flowMode || prev.activeRunFlowMode;
          return {
            ...prev,
            initialized: true,
            rawFeed: ev.rawFeed || prev.rawFeed,
            activeSpec: ev.activeSpec || prev.activeSpec,
            activeSpecId: ev.activeSpec?.id || prev.activeSpecId,
            activeRunFlowMode: mode,
            packageStatuses: ev.packageStatuses || [],
            toolActivities: ev.toolActivities || [],
            agentActivities: ev.agentActivities || [],
            modelUsages: ev.modelUsages || [],
            usageSummary: ev.usageSummary || prev.usageSummary,
            contextWindows: ev.contextWindows || prev.contextWindows,
            cycle: ev.cycle || null,
            isRunning: ev.isRunning,
            stageIndex: ev.stageIndex >= 0 ? ev.stageIndex : prev.stageIndex,
            liveStatus: ev.liveStatus || prev.liveStatus,
            badgeState: ev.isRunning ? 'running' : prev.badgeState,
            badgeText: ev.isRunning ? 'Running' : prev.badgeText,
            activeGate: ev.activeGate || null,
          };
        }
        case 'run_started':
          return {
            ...prev,
            isRunning: true,
            activeRunFlowMode: ev.flowMode || 'sdd',
            activeSpecId: ev.resumeSpecId || null,
            activeSpec: ev.resumeSpecId ? prev.activeSpec : null,
            stageIndex: -1,
            cycle: null,
            rawFeed: ev.resumeSpecId ? prev.rawFeed : '',
            packageStatuses: [],
            toolActivities: [],
            agentActivities: [],
            modelUsages: [],
            usageSummary: null,
            contextWindows: [],
            activeGate: null,
            gateMinimized: false,
            badgeState: 'running',
            badgeText: 'Running',
            liveStatus: 'Starting workflow...',
            activeNav: 'run',
            activeRunTab: 'feed',
          };
        case 'status':
          return {
            ...prev,
            liveStatus: ev.message,
            stageIndex: ev.stageIndex >= 0 ? ev.stageIndex : prev.stageIndex,
            agentActivities: [
              ...prev.agentActivities.slice(-199),
              {
                id: `status-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                timestamp: new Date().toISOString(),
                role: 'orchestrator',
                kind: 'status',
                status: 'done',
                title: ev.message,
              },
            ],
          };
        case 'cycle_update':
          return { ...prev, cycle: { cycle: ev.cycle, maxCycles: ev.maxCycles } };
        case 'package_status': {
          const next = prev.packageStatuses.filter((p) => p.packageId !== ev.packageId);
          next.push(ev);
          return { ...prev, packageStatuses: next };
        }
        case 'tool_activity': {
          const idx = prev.toolActivities.findIndex((t) => t.id === ev.id);
          const nextTools = [...prev.toolActivities];
          if (idx !== -1) nextTools[idx] = ev;
          else nextTools.push(ev);
          return { ...prev, toolActivities: nextTools };
        }
        case 'model_used': {
          const key = `${ev.role}:${ev.packageId ?? ''}`;
          const nextModels = prev.modelUsages.filter((m) => `${m.role}:${m.packageId ?? ''}` !== key);
          nextModels.push(ev);
          return { ...prev, modelUsages: nextModels };
        }
        case 'agent_activity':
          return {
            ...prev,
            agentActivities: [...prev.agentActivities.slice(-199), ev.item],
          };
        case 'workflow_usage':
          return { ...prev, usageSummary: ev.usage };
        case 'context_window': {
          const key = `${ev.breakdown.role}:${ev.breakdown.packageId ?? ''}`;
          const nextCw = prev.contextWindows.filter((c) => `${c.role}:${c.packageId ?? ''}` !== key);
          nextCw.push(ev.breakdown);
          return { ...prev, contextWindows: nextCw };
        }
        case 'markdown':
          return { ...prev, rawFeed: prev.rawFeed + ev.chunk };
        case 'gate_request':
          return {
            ...prev,
            activeGate: ev,
            gateMinimized: false,
            badgeState: 'waiting',
            badgeText: 'Waiting for your input',
          };
        case 'gate_resolved':
          return {
            ...prev,
            activeGate: null,
            gateMinimized: false,
            badgeState: 'running',
            badgeText: 'Running',
          };
        case 'eval_started':
          return {
            ...prev,
            isEvalRunning: true,
            evalProgressMsg: `Running ${ev.scenarioIds?.length || 0} benchmark scenario(s) on ${ev.provider || 'copilot'}...`,
            badgeState: 'running',
            badgeText: 'Running Evals',
          };
        case 'eval_progress':
          return {
            ...prev,
            evalProgressMsg: ev.message || '',
            liveStatus: ev.message || 'Running benchmark...',
          };
        case 'eval_finished':
          return {
            ...prev,
            isEvalRunning: false,
            latestEvalReport: ev.report || prev.latestEvalReport,
            evalProgressMsg: ev.report
              ? `Completed: ${ev.report.passedScenarios}/${ev.report.totalScenarios} passed (Avg ${ev.report.averageScore}/100)`
              : `Benchmark error: ${ev.error || 'Unknown error'}`,
            badgeState: ev.report ? 'done' : 'error',
            badgeText: ev.report ? 'Evals Done' : 'Eval Failed',
          };
        case 'run_finished':
          return {
            ...prev,
            isRunning: false,
            activeGate: null,
            gateMinimized: false,
            badgeState: ev.success ? 'done' : ev.aborted ? 'waiting' : 'error',
            badgeText: ev.success ? 'Completed' : ev.aborted ? 'Aborted' : 'Failed',
            liveStatus: ev.success
              ? 'Workflow completed.'
              : ev.aborted
                ? 'Workflow aborted by user.'
                : `Error: ${ev.error || 'Unknown error'}`,
            rawFeed: ev.success
              ? prev.rawFeed
              : ev.aborted
                ? `${prev.rawFeed}\n\n[Aborted] Workflow stopped by user.\n`
                : `${prev.rawFeed}\n\n[Error] ${ev.error || 'Unknown error'}\n`,
          };
        default:
          return prev;
      }
    });
  }, []);

  useEffect(() => {
    return subscribeHostEvents(handleHostEvent);
  }, [handleHostEvent]);

  const toggleTheme = useCallback(() => {
    setState((prev) => {
      const next = prev.theme === 'light' ? 'dark' : 'light';
      document.documentElement.setAttribute('data-theme', next);
      try {
        localStorage.setItem('sf-sdd-theme', next);
      } catch {}
      void sendToHost('theme', { theme: next }).catch(() => {});
      return { ...prev, theme: next };
    });
  }, []);

  const toggleSidebarCollapse = useCallback(() => {
    setState((prev) => {
      const next = !prev.sidebarCollapsed;
      try {
        localStorage.setItem('sf-sdd-sidebar-collapsed', next ? '1' : '0');
      } catch {}
      return { ...prev, sidebarCollapsed: next };
    });
  }, []);

  const navigateTo = useCallback((nav: NavKey, tab?: RunTabKey) => {
    setState((prev) => ({
      ...prev,
      activeNav: nav,
      activeRunTab: tab || prev.activeRunTab,
      mobileMenuOpen: false,
    }));
  }, []);

  const handleOpenSettings = useCallback(() => {
    setState((p) => ({ ...p, settingsOpen: true }));
  }, []);

  const handleNewFlow = useCallback(() => {
    navigateTo('launcher');
  }, [navigateTo]);

  const handleSetWorkspace = async (root: string) => {
    if (getTransport() === 'vscode') return;
    try {
      const ctx = await fetchFromHost<Record<string, unknown>>('/api/workspace', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceRoot: root }),
      });
      if (ctx) handleHostEvent({ type: 'context', ...ctx });
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleBrowseFolder = async () => {
    if (getTransport() === 'vscode') return;
    try {
      const res = await fetchFromHost<{ cancelled?: boolean } & Record<string, unknown>>('/api/browse-folder', {
        method: 'POST',
      });
      if (res && !res.cancelled) handleHostEvent({ type: 'context', ...res });
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleViewSpec = async (id: string) => {
    try {
      if (getTransport() === 'vscode') {
        await sendToHost('loadSpec', { id });
        return;
      }
      const res = await fetchFromHost<{ spec?: SpecSession }>(`/api/spec?id=${encodeURIComponent(id)}`);
      if (res?.spec) handleHostEvent({ type: 'spec_loaded', spec: res.spec });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to load spec.', 'error');
    }
  };

  const handleDeleteSpec = async (id: string) => {
    try {
      if (getTransport() === 'vscode') {
        await sendToHost('deleteSpec', { id });
        showToast('Spec deleted.', 'success');
        return;
      }
      await fetchFromHost(`/api/spec?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
      setState((prev) => ({
        ...prev,
        specs: prev.specs.filter((s) => s.id !== id),
        activeSpecId: prev.activeSpecId === id ? null : prev.activeSpecId,
        activeSpec: prev.activeSpecId === id ? null : prev.activeSpec,
      }));
      showToast('Spec deleted.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to delete spec.', 'error');
    }
  };

  const handleSaveConfig = async (config: HarnessConfig, modelOverride?: string) => {
    try {
      if (getTransport() === 'vscode') {
        await sendToHost('saveConfig', { config, modelOverride });
        showToast('Settings saved.', 'success');
        return;
      }
      const res = await fetchFromHost<{ config: HarnessConfig; modelOverride?: string }>('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ config, modelOverride }),
      });
      if (res) {
        setState((prev) => ({ ...prev, qualityConfig: res.config, modelOverride: res.modelOverride }));
        showToast('Settings saved.', 'success');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to save settings.', 'error');
      throw err;
    }
  };

  const handleUpdateImprovement = async (
    id: string,
    status: 'new' | 'accepted' | 'rejected' | 'implemented',
    rejectionNote?: string
  ) => {
    try {
      if (getTransport() === 'vscode') {
        await sendToHost('updateImprovement', { id, status, rejectionNote });
        return;
      }
      const res = await fetchFromHost<{ proposals: AppState['improvements'] }>('/api/improvements', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, status, rejectionNote }),
      });
      if (res?.proposals) {
        setState((prev) => ({ ...prev, improvements: res.proposals }));
        showToast(`Proposal marked ${status}.`, 'success');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to update proposal.', 'error');
    }
  };

  const runActionSafe = useCallback(
    (action: string, payload: Record<string, unknown>) => {
      void sendToHost(action, payload).catch((err) => {
        showToast(err instanceof Error ? err.message : `Action "${action}" failed.`, 'error');
      });
    },
    [showToast]
  );

  const newImpCount = state.improvements.filter((p) => p.status === 'new').length;
  const pageTitle =
    state.activeNav === 'launcher'
      ? 'Start Flow'
      : state.activeNav === 'history'
        ? 'Spec History'
        : state.activeNav === 'sandbox'
          ? 'Agent Sandbox'
        : state.activeNav === 'improvements'
          ? 'Improvements'
          : state.activeNav === 'evals' || state.activeRunTab === 'evals'
            ? 'Evals & Benchmarks'
            : 'Active Run';

  return (
    <>
      <div id="toastContainer" className="toast-container" aria-live="polite">
        {state.toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.variant}`}>{t.message}</div>
        ))}
      </div>

      <div id="sidebarBackdrop" className="sidebar-backdrop" onClick={() => setState((p) => ({ ...p, mobileMenuOpen: false }))} />

      <div className="app-shell">
        <Sidebar
          activeNav={state.activeNav}
          theme={state.theme}
          sidebarCollapsed={state.sidebarCollapsed}
          sandboxMode={state.qualityConfig?.sandbox?.mode || 'copilot'}
          activeProvider={state.qualityConfig?.provider || 'copilot'}
          historyCount={state.specs.length}
          newImprovementsCount={newImpCount}
          isRunning={state.isRunning}
          liveStatus={state.liveStatus}
          onNavigate={navigateTo}
          onNewFlow={handleNewFlow}
          onToggleCollapse={toggleSidebarCollapse}
          onToggleTheme={toggleTheme}
          onOpenSettings={handleOpenSettings}
        />

        <div className="main-wrapper">
          <header className="topbar">
            <div className="topbar-left">
              <button
                id="mobileMenuBtn"
                className="icon-btn mobile-menu-btn"
                type="button"
                aria-label="Open menu"
                onClick={() => setState((p) => ({ ...p, mobileMenuOpen: !p.mobileMenuOpen }))}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="3" x2="21" y1="6" y2="6" /><line x1="3" x2="21" y1="12" y2="12" /><line x1="3" x2="21" y1="18" y2="18" /></svg>
              </button>
              <div className="topbar-breadcrumb">
                <div className="topbar-title-row">
                  <h1 id="pageTitle" className="topbar-title">{pageTitle}</h1>
                  {(state.activeNav === 'launcher' || state.activeNav === 'run') && (
                    <span id="activeFlowPill" className="pill pill-open">
                      {FLOW_MODES[state.activeNav === 'run' ? state.activeRunFlowMode : state.selectedFlowMode]?.name || 'SDD Flow'}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  id="workspaceToggleBtn"
                  className="workspace-switcher-btn"
                  title="Switch Salesforce DX workspace folder"
                  onClick={() => setProjectBarOpen((v) => !v)}
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" /></svg>
                  <span className="topbar-sub" id="workspaceLabel">
                    {state.workspaceRoot || 'Loading project context...'}
                  </span>
                  <span className="workspace-switch-hint">Switch</span>
                </button>
              </div>
            </div>
            <div className="header-actions">
              <button
                id="refreshContextBtn"
                className="btn-secondary btn-sm"
                type="button"
                title="Refresh workspace context"
                onClick={() => {
                  if (getTransport() === 'http') {
                    void fetchFromHost<Record<string, unknown>>('/api/context').then((ctx) => {
                      if (ctx) handleHostEvent({ type: 'context', ...ctx });
                    });
                  }
                }}
              >
                <span>Refresh</span>
              </button>
              {state.isRunning && (
                <button
                  id="stopBtn"
                  className="btn-danger btn-sm"
                  type="button"
                  onClick={() => void sendToHost('cancel', {})}
                >
                  Stop Workflow
                </button>
              )}
              <div className="badge">
                <span id="statusDot" className={`dot${state.badgeState ? ` ${state.badgeState}` : ''}`}></span>
                <span id="statusBadge">{state.badgeText}</span>
              </div>
            </div>
          </header>

          <main className="main-content">
            {getTransport() === 'http' && (projectBarOpen || !state.isSalesforceProject) && (
              <div className="project-bar" id="projectBar">
                <input
                  id="workspacePathInput"
                  type="text"
                  placeholder="Path to your Salesforce DX project folder (containing sfdx-project.json)"
                  value={state.workspaceRoot}
                  onChange={(e) => setState((p) => ({ ...p, workspaceRoot: e.target.value }))}
                />
                <button id="setWorkspaceBtn" className="btn-secondary btn-sm" type="button" onClick={() => void handleSetWorkspace(state.workspaceRoot)}>
                  Set Project
                </button>
                <button id="browseWorkspaceBtn" className="btn-primary btn-sm" type="button" onClick={() => void handleBrowseFolder()}>
                  Browse Folder...
                </button>
                {!state.isSalesforceProject && (
                  <div id="projectWarning" className="project-warn">
                    No sfdx-project.json found in this folder. Select your Salesforce DX project folder above.
                  </div>
                )}
              </div>
            )}

            {state.activeGate && state.gateMinimized && !state.activeGate.isInteractiveChat && (
              <div className="card gate-card" id="gateMinimizedBar">
                <div className="gate-minimized-bar">
                  <div>
                    <strong id="gateMinimizedTitle">{state.activeGate.title}</strong>
                    <span style={{ color: 'var(--text-muted)', fontSize: '0.86rem', marginLeft: 8 }}>Waiting for your review</span>
                  </div>
                  <button
                    id="reopenGateBtn"
                    className="btn-primary btn-sm"
                    type="button"
                    onClick={() => setState((p) => ({ ...p, gateMinimized: false }))}
                  >
                    Open Review Window
                  </button>
                </div>
              </div>
            )}

            {state.activeNav === 'launcher' && (
              <LauncherView
                selectedFlowMode={state.selectedFlowMode}
                orgs={state.orgs}
                branches={state.branches}
                currentBranch={state.currentBranch}
                availableModels={state.availableModels}
                modelOverride={state.modelOverride}
                activeProvider={state.qualityConfig?.provider || 'copilot'}
                isRunning={state.isRunning}
                onSelectFlowMode={(mode) => setState((p) => ({ ...p, selectedFlowMode: mode }))}
                onStart={(params) => runActionSafe('start', params as unknown as Record<string, unknown>)}
                onOpenSettings={handleOpenSettings}
                onToast={showToast}
              />
            )}

            {state.activeNav === 'history' && (
              <HistoryView
                specs={state.specs}
                activeSpecId={state.activeSpecId}
                isRunning={state.isRunning}
                onNewSpec={() => navigateTo('launcher')}
                onViewSpec={(id) => void handleViewSpec(id)}
                onResumeSpec={(id) => runActionSafe('start', { resumeSpecId: id })}
                onDeleteSpec={(id) => void handleDeleteSpec(id)}
              />
            )}

            {state.activeNav === 'run' && (
              <RunView
                activeRunTab={state.activeRunTab}
                activeRunFlowMode={state.activeRunFlowMode}
                isRunning={state.isRunning}
                liveStatus={state.liveStatus}
                stageIndex={state.stageIndex}
                cycle={state.cycle}
                usageSummary={state.usageSummary}
                rawFeed={state.rawFeed}
                activeSpec={state.activeSpec}
                packageStatuses={state.packageStatuses}
                toolActivities={state.toolActivities}
                agentActivities={state.agentActivities}
                modelUsages={state.modelUsages}
                contextWindows={state.contextWindows}
                activeGate={state.activeGate}
                evalScenarios={state.evalScenarios}
                latestEvalReport={state.latestEvalReport}
                isEvalRunning={state.isEvalRunning}
                evalProgressMsg={state.evalProgressMsg}
                onSelectTab={(tab) => setState((p) => ({ ...p, activeRunTab: tab }))}
                onChatReply={(gateId, feedback) => runActionSafe('gate', { gateId, value: { action: 'revise', feedback } })}
                onChatApprove={(gateId) => runActionSafe('gate', { gateId, value: { action: 'approve' } })}
                onChatCancel={(gateId) => runActionSafe('gate', { gateId, value: { action: 'cancel' } })}
                onStopRun={() => runActionSafe('cancel', {})}
                onRunEval={(scenarioIds) => runActionSafe('run_eval', { scenarioIds })}
                onNavigate={navigateTo}
                onToast={showToast}
              />
            )}

            {state.activeNav === 'sandbox' && (
              <SandboxView
                qualityConfig={state.qualityConfig}
                dockerStatus={state.dockerStatus}
                onCheckDocker={async () => {
                  const st = await fetchFromHost<{ available: boolean; detail?: string }>('/api/sandbox/docker-check');
                  if (st) setState((p) => ({ ...p, dockerStatus: st }));
                }}
                onSaveSandbox={async (sandbox) => {
                  const nextCfg = { ...(state.qualityConfig || ({} as HarnessConfig)), sandbox };
                  await handleSaveConfig(nextCfg, state.modelOverride);
                }}
              />
            )}

            {state.activeNav === 'evals' && (
              <EvalsView
                evalScenarios={state.evalScenarios}
                latestEvalReport={state.latestEvalReport}
                isEvalRunning={state.isEvalRunning}
                isRunning={state.isRunning}
                evalProgressMsg={state.evalProgressMsg}
                onRunEval={(scenarioIds) => runActionSafe('run_eval', { scenarioIds })}
              />
            )}

            {state.activeNav === 'improvements' && (
              <ImprovementsView
                proposals={state.improvements}
                specs={state.specs}
                onRefresh={() => {
                  void fetchFromHost<{ proposals: AppState['improvements'] }>('/api/improvements').then((res) => {
                    if (res?.proposals) setState((p) => ({ ...p, improvements: res.proposals }));
                  });
                }}
                onUpdateStatus={handleUpdateImprovement}
                onViewSpec={(id) => void handleViewSpec(id)}
                onToast={showToast}
              />
            )}
          </main>
        </div>
      </div>

      <GateModal
        gate={state.activeGate}
        minimized={state.gateMinimized}
        onMinimize={() => setState((p) => ({ ...p, gateMinimized: true }))}
        onResolve={(gateId, value) => void sendToHost('gate', { gateId, value })}
      />

      <SettingsModal
        open={state.settingsOpen}
        qualityConfig={state.qualityConfig}
        modelOverride={state.modelOverride}
        availableModels={state.availableModels}
        onePasswordStatus={state.onePasswordStatus}
        onClose={() => setState((p) => ({ ...p, settingsOpen: false }))}
        onSaveConfig={handleSaveConfig}
      />
    </>
  );
};
