import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Folder,
  Info,
  Maximize2,
  Menu,
  RefreshCw,
  Search,
  Square,
} from 'lucide-react';
import type { FactoryJob } from '../../../core/jobQueue';
import type { WorkerPoolStatus } from '../../../core/workerPool';
import { CommandPalette } from './components/CommandPalette';
import { EvalsView } from './components/EvalsView';
import { FloatingAiChat } from './components/FloatingAiChat';
import { GateModal, SettingsModal } from './components/Modals';
import { AgentsSkillsView } from './components/AgentsSkillsView';
import { AllowlistView } from './components/AllowlistView';
import { FactoryQueueView } from './components/FactoryQueueView';
import { WritePathsView } from './components/WritePathsView';
import { HistoryView } from './components/HistoryView';
import { ImprovementsView } from './components/ImprovementsView';
import { LauncherView } from './components/LauncherView';
import { McpServersView } from './components/McpServersView';
import { ModelRoutingSettingsPage } from './components/routing/ModelRoutingSettingsPage';
import { RunView } from './components/RunView';
import { SandboxView } from './components/SandboxView';
import { Sidebar } from './components/Sidebar';
import { fetchFromHost, getTransport, sendToHost, subscribeHostEvents } from './transport';
import {
  createStreamingDeltaBuffer,
  RunStreamCoalescer,
  StreamingDeltaBatch,
} from './runStreamStore';
import {
  AppState,
  FLOW_MODES,
  FlowMode,
  HarnessConfig,
  NavKey,
  RunTabKey,
  AgentActivityItem,
  SfOrgInfo,
  SpecSession,
  ToastItem,
  UiEvent,
} from './types';

type AppNavKey = NavKey | 'evals';
type AppViewState = Omit<AppState, 'activeNav'> & { activeNav: AppNavKey };

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select' || target.isContentEditable;
}

function upsertAgentActivity(list: AgentActivityItem[], item: AgentActivityItem): AgentActivityItem[] {
  const idx = list.findIndex((a) => a.id === item.id);
  if (idx !== -1) {
    const next = [...list];
    next[idx] = item;
    return next;
  }
  return [...list.slice(-999), item];
}

function createInitialState(): AppViewState {
  const attrTheme = typeof document !== 'undefined' ? document.documentElement.getAttribute('data-theme') : null;
  const initialTheme: 'light' | 'dark' | 'cyberpunk' =
    attrTheme === 'light' || attrTheme === 'cyberpunk' ? attrTheme : 'dark';
  let collapsed = false;
  try {
    collapsed = localStorage.getItem('billes-harness-sidebar-collapsed') === '1';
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
    availableProviders: [{ id: 'copilot', label: 'GitHub Copilot CLI' }],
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
  const [state, setState] = useState<AppViewState>(createInitialState);
  const [projectBarOpen, setProjectBarOpen] = useState(false);
  const [isStopping, setIsStopping] = useState(false);
  const [cmdkOpen, setCmdkOpen] = useState(false);
  const [updateAvailableVersion, setUpdateAvailableVersion] = useState<string | undefined>(undefined);
  const [isUpdating, setIsUpdating] = useState(false);
  const [orgsLoading, setOrgsLoading] = useState(true);
  const [refreshingContext, setRefreshingContext] = useState(false);
  const [factorySnapshot, setFactorySnapshot] = useState<{
    jobs: FactoryJob[];
    worker: WorkerPoolStatus;
    seq: number;
  } | null>(null);

  const showToast = useCallback((message: string, variant: ToastItem['variant'] = 'info') => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setState((prev) => ({ ...prev, toasts: [...prev.toasts, { id, message, variant }] }));
    setTimeout(() => {
      setState((prev) => ({ ...prev, toasts: prev.toasts.filter((t) => t.id !== id) }));
    }, 3200);
  }, []);

  const refreshLiveModels = useCallback(async (targetProvider?: string) => {
    if (getTransport() !== 'http') {
      return;
    }
    const prov = targetProvider || state.qualityConfig?.provider || 'copilot';
    try {
      const res = await fetchFromHost<{ provider?: string; models?: AppState['availableModels'] }>(
        `/api/models?provider=${encodeURIComponent(prov)}&live=${prov === 'copilot' ? 'true' : 'false'}`
      );
      if (res?.models && res.models.length > 0) {
        setState((prev) => ({ ...prev, availableModels: res.models! }));
      }
    } catch {
      // Fall back to static models silently if Copilot CLI is unavailable
    }
  }, [state.qualityConfig?.provider]);

  useEffect(() => {
    if (getTransport() !== 'http') {
      return;
    }
    const activeProv = state.qualityConfig?.provider || 'copilot';
    if (activeProv === 'copilot') {
      void refreshLiveModels('copilot');
    }
  }, [state.qualityConfig?.provider, refreshLiveModels]);

  useEffect(() => {
    if (getTransport() !== 'http') {
      return;
    }
    let cancelled = false;
    void fetchFromHost<{ updateAvailable?: boolean; latestVersion?: string }>('/api/update/check')
      .then((res) => {
        if (!cancelled && res?.updateAvailable && res.latestVersion) {
          setUpdateAvailableVersion(res.latestVersion);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const handleApplyUpdate = useCallback(async () => {
    if (getTransport() !== 'http' || isUpdating) {
      return;
    }
    setIsUpdating(true);
    try {
      const res = await fetchFromHost<{ updated?: boolean; message?: string; error?: string }>('/api/update/apply', {
        method: 'POST',
      });
      if (res?.error) {
        showToast(res.error, 'error');
        return;
      }
      setUpdateAvailableVersion(undefined);
      showToast(`${res?.message ?? 'Updated.'} Restart the UI to load the new version.`, 'success');
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'Update failed.', 'error');
    } finally {
      setIsUpdating(false);
    }
  }, [isUpdating, showToast]);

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
    return () => {
      document.removeEventListener('click', handleCopyClick);
    };
  }, []);

  const flushStreamBatch = useCallback((batch: StreamingDeltaBatch) => {
    if (!batch.markdownChunk && batch.reasoningEntries.length === 0) {
      return;
    }
    setState((prev) => {
      let nextAgentActivities = prev.agentActivities;
      if (batch.reasoningEntries.length > 0) {
        for (const entry of batch.reasoningEntries) {
          nextAgentActivities = upsertAgentActivity(nextAgentActivities, {
            id: entry.id,
            timestamp: entry.timestamp,
            role: entry.role,
            packageId: entry.packageId,
            kind: 'reasoning',
            status: entry.status,
            title: entry.status === 'running' ? 'Thinking...' : 'Reasoning',
            detail: entry.text,
          });
        }
      }
      return {
        ...prev,
        rawFeed: batch.markdownChunk ? prev.rawFeed + batch.markdownChunk : prev.rawFeed,
        agentActivities: nextAgentActivities,
      };
    });
  }, []);

  const streamCoalescerRef = useRef<RunStreamCoalescer | null>(null);
  if (!streamCoalescerRef.current) {
    streamCoalescerRef.current = createStreamingDeltaBuffer(flushStreamBatch);
  }

  useEffect(() => {
    return () => {
      streamCoalescerRef.current?.dispose();
    };
  }, []);

  const handleHostEvent = useCallback((raw: UiEvent | Record<string, unknown>) => {
    const rawType = (raw as { type?: string }).type;
    if (rawType === 'orgs_updated') {
      const nextOrgs = (raw as { orgs?: SfOrgInfo[] }).orgs;
      if (Array.isArray(nextOrgs)) {
        setState((prev) => ({ ...prev, orgs: nextOrgs }));
      }
      setOrgsLoading(false);
      return;
    }
    if (rawType === 'factory_updated') {
      const fEv = raw as Extract<UiEvent, { type: 'factory_updated' }>;
      setFactorySnapshot((prev) => ({
        jobs: Array.isArray(fEv.jobs) ? fEv.jobs : prev?.jobs ?? [],
        worker: fEv.worker,
        seq: (prev?.seq ?? 0) + 1,
      }));
      return;
    }
    if (rawType === 'context') {
      const loadingFlag = (raw as { orgsLoading?: boolean }).orgsLoading;
      setOrgsLoading(loadingFlag === true);
    }
    const ev = raw as UiEvent;
    const coalescer = streamCoalescerRef.current;

    if (ev.type === 'markdown') {
      coalescer?.pushMarkdown(ev.chunk);
      return;
    }
    if (ev.type === 'reasoning_activity') {
      coalescer?.pushReasoning({
        id: ev.id,
        role: ev.role,
        packageId: ev.packageId,
        text: ev.text,
        status: ev.status,
        timestamp: ev.timestamp,
      });
      return;
    }

    // Flush buffered streaming deltas synchronously before structural events
    // (snapshot, spec_updated, gate_request, run_finished, run_started, etc.)
    // so stream ordering is 100% deterministic.
    coalescer?.flushNow();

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
            availableProviders: ev.availableProviders || prev.availableProviders,
            availableModels: ev.availableModels || prev.availableModels,
            availableSkills: (ev.availableSkills as AppState['availableSkills']) ?? prev.availableSkills,
            rolePolicies: (ev.rolePolicies as AppState['rolePolicies']) ?? prev.rolePolicies,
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
          setIsStopping(false);
          return {
            ...prev,
            isRunning: true,
            activeRunFlowMode: ev.flowMode || 'sdd',
            activeSpecId: ev.resumeSpecId || null,
            activeSpec: ev.resumeSpecId ? prev.activeSpec : null,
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
          const nextActivities = upsertAgentActivity(prev.agentActivities, {
            id: `pkg-${ev.packageId}-${ev.cycle}`,
            timestamp: new Date().toISOString(),
            role: ev.kind,
            packageId: ev.packageId,
            kind: 'package',
            status: ev.status === 'running' ? 'running' : ev.status === 'failed' ? 'error' : 'done',
            title: `${ev.title} (${ev.status})`,
            detail: ev.errorSummary,
          });
          return { ...prev, packageStatuses: next, agentActivities: nextActivities };
        }
        case 'tool_activity': {
          const idx = prev.toolActivities.findIndex((t) => t.id === ev.id);
          const nextTools = [...prev.toolActivities];
          if (idx !== -1) nextTools[idx] = ev;
          else nextTools.push(ev);
          const nextActivities = upsertAgentActivity(prev.agentActivities, {
            id: `tool-${ev.id}`,
            timestamp: ev.timestamp,
            role: ev.role,
            packageId: ev.packageId,
            kind: 'tool',
            status: ev.status,
            title: ev.toolName,
            detail: ev.summary,
            durationMs: ev.durationMs,
          });
          return { ...prev, toolActivities: nextTools, agentActivities: nextActivities };
        }
        case 'model_used': {
          const key = `${ev.role}:${ev.packageId ?? ''}`;
          const nextModels = prev.modelUsages.filter((m) => `${m.role}:${m.packageId ?? ''}` !== key);
          nextModels.push(ev);
          const nextActivities = upsertAgentActivity(prev.agentActivities, {
            id: `model-${ev.role}-${ev.packageId ?? ''}-${ev.timestamp}`,
            timestamp: ev.timestamp,
            role: ev.role,
            packageId: ev.packageId,
            kind: 'model',
            status: 'done',
            title: `Model: ${ev.model} (${ev.tier})`,
          });
          return { ...prev, modelUsages: nextModels, agentActivities: nextActivities };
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
          setIsStopping(false);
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

  const applyTheme = useCallback((next: 'light' | 'dark' | 'cyberpunk') => {
    document.documentElement.setAttribute('data-theme', next);
    try {
      localStorage.setItem('billes-harness-theme', next);
    } catch {}
    void sendToHost('theme', { theme: next }).catch(() => {});
    setState((prev) => ({ ...prev, theme: next }));
  }, []);

  const toggleTheme = useCallback(() => {
    setState((prev) => {
      const next: 'light' | 'dark' | 'cyberpunk' =
        prev.theme === 'dark' ? 'cyberpunk' : prev.theme === 'cyberpunk' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      try {
        localStorage.setItem('billes-harness-theme', next);
      } catch {}
      void sendToHost('theme', { theme: next }).catch(() => {});
      return { ...prev, theme: next };
    });
  }, []);

  const toggleSidebarCollapse = useCallback(() => {
    setState((prev) => {
      const next = !prev.sidebarCollapsed;
      try {
        localStorage.setItem('billes-harness-sidebar-collapsed', next ? '1' : '0');
      } catch {}
      return { ...prev, sidebarCollapsed: next };
    });
  }, []);

  const toggleAiChat = useCallback(() => {
    const fab = document.getElementById('floatingAiChatFab');
    if (fab) {
      fab.click();
      return;
    }
    const minimizeBtn = document.querySelector<HTMLButtonElement>(
      '#floatingAiChatPanel button[title="Minimize chat"]'
    );
    minimizeBtn?.click();
  }, []);

  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setProjectBarOpen(false);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdkOpen((v) => !v);
        return;
      }
      if (isEditableTarget(e.target)) {
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        toggleSidebarCollapse();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === '/' || e.code === 'Slash')) {
        e.preventDefault();
        toggleAiChat();
      }
    };
    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [toggleSidebarCollapse, toggleAiChat]);

  const handleRefreshContext = useCallback(async (refreshOrgs = true) => {
    if (getTransport() !== 'http') {
      return;
    }
    setRefreshingContext(true);
    if (refreshOrgs) {
      setOrgsLoading(true);
    }
    try {
      const endpoint = refreshOrgs ? '/api/context?refreshOrgs=true' : '/api/context';
      const ctx = await fetchFromHost<Record<string, unknown>>(endpoint);
      if (ctx) {
        handleHostEvent({ type: 'context', ...ctx });
        if (ctx.orgsLoading !== true) {
          setOrgsLoading(false);
        }
      } else {
        setOrgsLoading(false);
      }
    } catch (err) {
      setOrgsLoading(false);
      showToast(err instanceof Error ? err.message : 'Failed to refresh workspace context.', 'error');
    } finally {
      setRefreshingContext(false);
    }
  }, [handleHostEvent, showToast]);

  const navigateTo = useCallback((nav: AppNavKey, tab?: RunTabKey) => {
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
    if (getTransport() === 'vscode') {
      return;
    }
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
    if (getTransport() === 'vscode') {
      return;
    }
    try {
      const res = await fetchFromHost<{ cancelled?: boolean } & Record<string, unknown>>('/api/browse-folder', {
        method: 'POST',
      });
      if (res && !res.cancelled) handleHostEvent({ type: 'context', ...res });
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleViewSpec = useCallback(async (id: string) => {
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
  }, [handleHostEvent, showToast]);

  const handleDeleteSpec = useCallback(async (id: string) => {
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
  }, [showToast]);

  const handleSaveConfig = useCallback(async (config: HarnessConfig, modelOverride?: string) => {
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
  }, [showToast]);

  const handleUpdateImprovement = useCallback(async (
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
  }, [showToast]);

  const runActionSafe = useCallback(
    (action: string, payload: Record<string, unknown>) => {
      void sendToHost(action, payload).catch((err) => {
        showToast(err instanceof Error ? err.message : `Action "${action}" failed.`, 'error');
      });
    },
    [showToast]
  );

  const handleRefreshOrgs = useCallback(() => {
    void handleRefreshContext(true);
  }, [handleRefreshContext]);

  const handleSelectFlowMode = useCallback((mode: FlowMode) => {
    setState((p) => ({ ...p, selectedFlowMode: mode }));
  }, []);

  const handleStartFlow = useCallback(
    (params: Parameters<React.ComponentProps<typeof LauncherView>['onStart']>[0]) => {
      runActionSafe('start', params as unknown as Record<string, unknown>);
    },
    [runActionSafe]
  );

  const handleNewSpecFromHistory = useCallback(() => {
    const targetMode: FlowMode =
      state.activeNav === 'history-design'
        ? 'system-design'
        : state.activeNav === 'history-prototype'
          ? 'build-on-the-go'
          : 'sdd';
    setState((p) => ({ ...p, selectedFlowMode: targetMode }));
    navigateTo('launcher');
  }, [state.activeNav, navigateTo]);

  const handleResumeSpec = useCallback(
    (id: string) => {
      runActionSafe('start', { resumeSpecId: id });
    },
    [runActionSafe]
  );

  const handleSelectRunTab = useCallback((tab: RunTabKey) => {
    setState((p) => ({ ...p, activeRunTab: tab }));
  }, []);

  const handleChatReply = useCallback(
    (gateId: string, feedback: string) => {
      runActionSafe('gate', { gateId, value: { action: 'revise', feedback } });
    },
    [runActionSafe]
  );

  const handleChatApprove = useCallback(
    (gateId: string) => {
      runActionSafe('gate', { gateId, value: { action: 'approve' } });
    },
    [runActionSafe]
  );

  const handleChatCancel = useCallback(
    (gateId: string) => {
      runActionSafe('gate', { gateId, value: { action: 'cancel' } });
    },
    [runActionSafe]
  );

  const handleStopRun = useCallback(() => {
    runActionSafe('cancel', {});
  }, [runActionSafe]);

  const handleRunEval = useCallback(
    (scenarioIds: string[]) => {
      runActionSafe('run_eval', { scenarioIds });
    },
    [runActionSafe]
  );

  const handleCloseSettings = useCallback(() => {
    setState((p) => ({ ...p, settingsOpen: false }));
  }, []);

  const handleMinimizeGate = useCallback(() => {
    setState((p) => ({ ...p, gateMinimized: true }));
  }, []);

  const handleResolveGate = useCallback((gateId: string, value: unknown) => {
    void sendToHost('gate', { gateId, value });
  }, []);

  const newImpCount = useMemo(
    () => state.improvements.filter((p) => p.status === 'new').length,
    [state.improvements]
  );
  const { sddCount, designCount, prototypeCount } = useMemo(() => {
    let sdd = 0;
    let design = 0;
    let prototype = 0;
    for (const s of state.specs) {
      const mode = s.flowMode || 'sdd';
      if (mode === 'system-design') design += 1;
      else if (mode === 'build-on-the-go') prototype += 1;
      else if (mode === 'sdd') sdd += 1;
    }
    return { sddCount: sdd, designCount: design, prototypeCount: prototype };
  }, [state.specs]);

  const pageTitle =
    state.activeNav === 'launcher'
      ? 'Start Flow'
      : state.activeNav === 'factory'
        ? 'Factory Queue'
      : state.activeNav === 'history'
        ? 'Spec History'
        : state.activeNav === 'history-design'
          ? 'Architect History'
          : state.activeNav === 'history-prototype'
            ? 'Prototype History'
        : state.activeNav === 'sandbox'
          ? 'Agent Sandbox'
        : state.activeNav === 'mcp'
          ? 'MCP Servers'
        : state.activeNav === 'routing'
          ? 'Model Routing'
        : state.activeNav === 'allowlist'
          ? 'Allowed Hosts'
        : state.activeNav === 'writepaths'
          ? 'Allowed Paths'
        : state.activeNav === 'improvements'
          ? 'Improvements'
        : state.activeNav === 'evals'
          ? 'Evals & Benchmarks'
          : 'Active Run';

  return (
    <>
      <div id="toastContainer" className="toast-container" aria-live="polite">
        {state.toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.variant}`}>
            {t.variant === 'success' ? (
              <CheckCircle2 size={15} strokeWidth={2} aria-hidden="true" />
            ) : t.variant === 'error' ? (
              <AlertCircle size={15} strokeWidth={2} aria-hidden="true" />
            ) : (
              <Info size={15} strokeWidth={2} aria-hidden="true" />
            )}
            <span>{t.message}</span>
          </div>
        ))}
      </div>

      <div id="sidebarBackdrop" className="sidebar-backdrop" onClick={() => setState((p) => ({ ...p, mobileMenuOpen: false }))} />

      <div className="app-shell">
        <Sidebar
          activeNav={state.activeNav}
          theme={state.theme}
          sidebarCollapsed={state.sidebarCollapsed}
          sandboxMode={state.qualityConfig?.sandbox?.mode || 'none'}
          allowedHostsCount={(state.qualityConfig?.sandbox?.allowedHosts || []).length}
          writePathsCount={(state.qualityConfig?.sandbox?.readwritePaths || []).length}
          activeProvider={state.qualityConfig?.provider || 'copilot'}
          historyCount={sddCount}
          designHistoryCount={designCount}
          prototypeHistoryCount={prototypeCount}
          newImprovementsCount={newImpCount}
          isRunning={state.isRunning}
          liveStatus={state.liveStatus}
          onNavigate={navigateTo}
          onNewFlow={handleNewFlow}
          onToggleCollapse={toggleSidebarCollapse}
          onToggleTheme={toggleTheme}
          onSetTheme={applyTheme}
          workspaceRoot={state.workspaceRoot}
          currentBranch={state.currentBranch}
          orgsCount={state.orgs.length}
          onOpenSettings={handleOpenSettings}
          updateAvailableVersion={updateAvailableVersion}
          isUpdating={isUpdating}
          onApplyUpdate={handleApplyUpdate}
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
                <Menu size={18} strokeWidth={2} aria-hidden="true" />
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
                  <Folder size={12} strokeWidth={2} aria-hidden="true" />
                  <span className="topbar-sub" id="workspaceLabel">
                    {state.workspaceRoot || 'Loading project context...'}
                  </span>
                  <span className="workspace-switch-hint">Switch</span>
                </button>
              </div>
            </div>
            <div className="header-actions">
              <button
                type="button"
                className="cmdk-trigger-btn"
                title="Open Command Palette (Ctrl+K)"
                onClick={() => setCmdkOpen(true)}
              >
                <Search size={13} strokeWidth={2} aria-hidden="true" />
                <span>Quick Jump</span>
                <kbd className="cmdk-kbd">Ctrl+K</kbd>
              </button>
              <button
                id="refreshContextBtn"
                className="btn-secondary btn-sm btn-with-icon"
                type="button"
                title="Refresh workspace context and Salesforce orgs"
                disabled={refreshingContext}
                onClick={() => void handleRefreshContext(true)}
              >
                <RefreshCw
                  size={13}
                  strokeWidth={2}
                  className={refreshingContext ? 'spin-icon' : undefined}
                  aria-hidden="true"
                />
                <span>{refreshingContext ? 'Refreshing...' : 'Refresh'}</span>
              </button>
              {state.isRunning && (
                <button
                  id="stopBtn"
                  className="btn-danger btn-sm btn-with-icon"
                  type="button"
                  disabled={isStopping}
                  onClick={() => {
                    setIsStopping(true);
                    showToast('Stopping workflow...', 'info');
                    void sendToHost('cancel', {});
                  }}
                >
                  <Square size={12} strokeWidth={2.2} aria-hidden="true" />
                  <span>{isStopping ? 'Stopping...' : 'Stop Workflow'}</span>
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
                    className="btn-primary btn-sm btn-with-icon"
                    type="button"
                    onClick={() => setState((p) => ({ ...p, gateMinimized: false }))}
                  >
                    <Maximize2 size={13} strokeWidth={2} aria-hidden="true" />
                    <span>Open Review Window</span>
                  </button>
                </div>
              </div>
            )}

            {state.activeNav === 'launcher' && (
              <LauncherView
                selectedFlowMode={state.selectedFlowMode}
                orgs={state.orgs}
                orgsLoading={orgsLoading}
                onRefreshOrgs={handleRefreshOrgs}
                branches={state.branches}
                currentBranch={state.currentBranch}
                availableModels={state.availableModels}
                modelOverride={state.modelOverride}
                activeProvider={state.qualityConfig?.provider || 'copilot'}
                sandboxMode={state.qualityConfig?.sandbox?.mode || 'none'}
                qualityConfig={state.qualityConfig}
                isSalesforceProject={state.isSalesforceProject}
                isRunning={state.isRunning}
                onSelectFlowMode={handleSelectFlowMode}
                onStart={handleStartFlow}
                onOpenSettings={handleOpenSettings}
                onToast={showToast}
              />
            )}

            {state.activeNav === 'factory' && (
              <FactoryQueueView
                orgs={state.orgs}
                branches={state.branches}
                currentBranch={state.currentBranch}
                factoryJobs={factorySnapshot?.jobs}
                factoryWorker={factorySnapshot?.worker}
                factoryUpdateSeq={factorySnapshot?.seq}
                onToast={showToast}
              />
            )}

            {(state.activeNav === 'history' ||
              state.activeNav === 'history-design' ||
              state.activeNav === 'history-prototype') && (
              <HistoryView
                specs={state.specs}
                flowFilter={
                  state.activeNav === 'history-design'
                    ? 'system-design'
                    : state.activeNav === 'history-prototype'
                      ? 'build-on-the-go'
                      : 'sdd'
                }
                activeSpecId={state.activeSpecId}
                isRunning={state.isRunning}
                onNewSpec={handleNewSpecFromHistory}
                onViewSpec={handleViewSpec}
                onResumeSpec={handleResumeSpec}
                onDeleteSpec={handleDeleteSpec}
              />
            )}

            {state.activeNav === 'run' && (
              <RunView
                activeRunTab={state.activeRunTab}
                activeRunFlowMode={state.activeRunFlowMode}
                salesforceEnabled={state.qualityConfig?.features?.salesforce ?? true}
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
                onSelectTab={handleSelectRunTab}
                onChatReply={handleChatReply}
                onChatApprove={handleChatApprove}
                onChatCancel={handleChatCancel}
                onStopRun={handleStopRun}
                onResumeSpec={handleResumeSpec}
                onNavigate={navigateTo}
                onToast={showToast}
              />
            )}

            {state.activeNav === 'agents' && (
              <AgentsSkillsView
                qualityConfig={state.qualityConfig}
                availableModels={state.availableModels}
                availableSkills={state.availableSkills}
                rolePolicies={state.rolePolicies}
                onSaveFlowConfig={async (agents, roleModels) => {
                  const baseCfg = state.qualityConfig || ({} as HarnessConfig);
                  const existingModels = baseCfg.models || {};
                  const hasAnyModelCfg =
                    Boolean(existingModels.fast) ||
                    Boolean(existingModels.standard) ||
                    Boolean(existingModels.reasoning) ||
                    Object.keys(roleModels).length > 0;
                  const nextModels = hasAnyModelCfg
                    ? {
                        ...(existingModels.fast ? { fast: existingModels.fast } : {}),
                        ...(existingModels.standard ? { standard: existingModels.standard } : {}),
                        ...(existingModels.reasoning ? { reasoning: existingModels.reasoning } : {}),
                        ...(Object.keys(roleModels).length > 0 ? { roles: roleModels } : {}),
                      }
                    : undefined;
                  const nextCfg: HarnessConfig = {
                    ...baseCfg,
                    models: nextModels,
                    agents,
                  };
                  await handleSaveConfig(nextCfg, state.modelOverride);
                }}
              />
            )}

            {state.activeNav === 'sandbox' && (
              <SandboxView
                qualityConfig={state.qualityConfig}
                dockerStatus={state.dockerStatus}
                onOpenAllowlist={() => navigateTo('allowlist')}
                onOpenWritePaths={() => navigateTo('writepaths')}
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

            {state.activeNav === 'allowlist' && (
              <AllowlistView
                qualityConfig={state.qualityConfig}
                onSaveAllowedHosts={async (allowedHosts) => {
                  const res = await fetchFromHost<{ allowedHosts: string[]; config: HarnessConfig }>(
                    '/api/sandbox/allowed-hosts',
                    {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ allowedHosts }),
                    }
                  );
                  if (res?.config) {
                    setState((p) => ({ ...p, qualityConfig: res.config }));
                    showToast('Saved .harness/allowed-hosts.json', 'success');
                  }
                }}
              />
            )}

            {state.activeNav === 'writepaths' && (
              <WritePathsView
                qualityConfig={state.qualityConfig}
                onSaveWritePaths={async (readwritePaths) => {
                  const res = await fetchFromHost<{ readwritePaths: string[]; config: HarnessConfig }>(
                    '/api/sandbox/allowed-paths',
                    {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ readwritePaths }),
                    }
                  );
                  if (res?.config) {
                    setState((p) => ({ ...p, qualityConfig: res.config }));
                    showToast('Saved .harness/allowed-paths.json', 'success');
                  }
                }}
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
                onViewSpec={handleViewSpec}
                onToast={showToast}
              />
            )}

            {state.activeNav === 'evals' && (
              <EvalsView
                evalScenarios={state.evalScenarios}
                latestEvalReport={state.latestEvalReport}
                isEvalRunning={state.isEvalRunning}
                isRunning={state.isRunning}
                evalProgressMsg={state.evalProgressMsg}
                onRunEval={handleRunEval}
              />
            )}

            {state.activeNav === 'routing' && (
              <ModelRoutingSettingsPage
                onNotify={showToast}
              />
            )}

            {state.activeNav === 'mcp' && (
              <McpServersView
                onNotify={showToast}
              />
            )}
          </main>
        </div>
      </div>

      <GateModal
        gate={state.activeGate}
        activeSpec={state.activeSpec}
        minimized={state.gateMinimized}
        onMinimize={handleMinimizeGate}
        onResolve={handleResolveGate}
      />

      <SettingsModal
        open={state.settingsOpen}
        qualityConfig={state.qualityConfig}
        modelOverride={state.modelOverride}
        availableProviders={state.availableProviders}
        availableModels={state.availableModels}
        onePasswordStatus={state.onePasswordStatus}
        onClose={handleCloseSettings}
        onSaveConfig={handleSaveConfig}
        onRefreshModels={refreshLiveModels}
      />

      <FloatingAiChat
        activeProvider={state.qualityConfig?.provider || 'copilot'}
        salesforceEnabled={state.qualityConfig?.features?.salesforce ?? true}
        modelOverride={state.modelOverride}
        availableModels={state.availableModels}
        onNotify={showToast}
      />

      <CommandPalette
        open={cmdkOpen}
        onOpenChange={setCmdkOpen}
        theme={state.theme}
        specs={state.specs}
        onNavigate={navigateTo}
        onNewFlow={handleNewFlow}
        onOpenSettings={handleOpenSettings}
        onToggleTheme={toggleTheme}
        onToggleSidebar={toggleSidebarCollapse}
        onToggleAiChat={toggleAiChat}
        onViewSpec={handleViewSpec}
      />
    </>
  );
};
