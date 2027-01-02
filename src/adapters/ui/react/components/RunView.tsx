import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowUp,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  ExternalLink,
  FileCode2,
  FileJson,
  FileSpreadsheet,
  FileText,
  FolderInput,
  Layers,
  Loader2,
  Paperclip,
  Play,
  ShieldAlert,
  ShieldCheck,
  Square,
  User,
  Wrench,
  X,
} from 'lucide-react';
import {
  AgentActivityItem,
  AttachedFileItem,
  ContextWindowBreakdown,
  FlowMode,
  GateRequestEvent,
  ModelUsageInfo,
  NavKey,
  PackageStatusInfo,
  RunTabKey,
  SpecSession,
  ToolActivityInfo,
  WorkflowUsageSummary,
} from '../types';
import { MarkdownView } from './MarkdownView';
import { SwarmDagView } from './SwarmDagView';
import { UnifiedChatComposer } from './UnifiedChatComposer';
import { fetchFromHost } from '../transport';

interface RunViewProps {
  activeRunTab: RunTabKey;
  activeRunFlowMode: FlowMode;
  salesforceEnabled?: boolean;
  isRunning: boolean;
  liveStatus: string;
  stageIndex: number;
  cycle: { cycle: number; maxCycles: number } | null;
  usageSummary: WorkflowUsageSummary | null;
  rawFeed: string;
  activeSpec: SpecSession | null;
  packageStatuses: PackageStatusInfo[];
  toolActivities: ToolActivityInfo[];
  agentActivities: AgentActivityItem[];
  modelUsages: ModelUsageInfo[];
  contextWindows: ContextWindowBreakdown[];
  activeGate: GateRequestEvent | null;
  onSelectTab: (tab: RunTabKey) => void;
  onChatReply: (gateId: string, feedback: string) => void;
  onChatApprove: (gateId: string) => void;
  onChatCancel: (gateId: string) => void;
  onStopRun: () => void;
  onResumeSpec: (id: string) => void;
  onNavigate: (nav: NavKey, tab?: RunTabKey) => void;
  onToast: (msg: string, variant?: 'info' | 'success' | 'error') => void;
}

const STEPS: { label: string; tab: RunTabKey; stageIdx: number; sfOnly?: boolean }[] = [
  { label: 'Business Dev', tab: 'overview', stageIdx: 0 },
  { label: 'Architect', tab: 'overview', stageIdx: 1 },
  { label: 'Sandbox Sync', tab: 'tools', stageIdx: 2, sfOnly: true },
  { label: 'Developer', tab: 'dag', stageIdx: 3 },
  { label: 'Tester', tab: 'tests', stageIdx: 4 },
  { label: 'Reviewer', tab: 'review', stageIdx: 5 },
  { label: 'Deploy', tab: 'feed', stageIdx: 6, sfOnly: true },
];

const ACTIVITY_WINDOW_STEP = 150;

const ROLE_META = [
  { id: 'business-developer', label: 'Business Developer' },
  { id: 'architect', label: 'Solution Architect' },
  { id: 'developer', label: 'Developer Swarm' },
  { id: 'tester', label: 'Tester Swarm' },
  { id: 'reviewer', label: 'Critical Reviewer' },
  { id: 'deploy-manager', label: 'Deploy Manager' },
];

interface ChatTurn {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

interface SandboxConflictResponse {
  hasConflicts: boolean;
  conflictedFiles: string[];
  checkedFiles: string[];
  warnings?: string[];
  error?: string;
}

interface BlastRadiusResponse {
  seedComponents?: string[];
  impactedFiles?: string[];
  callers?: string[];
  callees?: string[];
  impactedTriggers?: string[];
  impactedFlows?: string[];
  impactedValidationRules?: string[];
  impactedPermissionSets?: string[];
  impactedTestClasses?: string[];
  toolingEdgesCount?: number;
  error?: string;
}

function parseChatTurns(md: string): ChatTurn[] {
  const text = String(md || '');
  if (!text.trim()) {
    return [];
  }
  const parts = text.split(/(?:^|\n)\*\*You:\*\*\s*/);
  if (parts.length <= 1 && !text.startsWith('**You:**')) {
    return [{ role: 'assistant', content: text.trim() }];
  }
  const turns: ChatTurn[] = [];
  if (parts[0] && parts[0].trim()) {
    turns.push({ role: 'system', content: parts[0].trim() });
  }
  for (let i = 1; i < parts.length; i++) {
    const seg = parts[i];
    const splitIdx = seg.indexOf('\n\n');
    const userText = splitIdx === -1 ? seg.trim() : seg.slice(0, splitIdx).trim();
    const assistantText = splitIdx === -1 ? '' : seg.slice(splitIdx + 2).trim();
    if (userText) turns.push({ role: 'user', content: userText });
    if (assistantText) turns.push({ role: 'assistant', content: assistantText });
  }
  return turns;
}

export const RunView: React.FC<RunViewProps> = ({
  activeRunTab,
  activeRunFlowMode,
  salesforceEnabled = true,
  isRunning,
  liveStatus,
  stageIndex,
  cycle,
  usageSummary,
  rawFeed,
  activeSpec,
  packageStatuses,
  toolActivities,
  agentActivities,
  modelUsages,
  contextWindows,
  activeGate,
  onSelectTab,
  onChatReply,
  onChatApprove,
  onChatCancel,
  onStopRun,
  onResumeSpec,
  onNavigate,
  onToast,
}) => {
  const [feedKind, setFeedKind] = useState<'all' | 'milestones' | 'reasoning' | 'tools' | 'errors'>('all');
  const [feedSearch, setFeedSearch] = useState('');
  const [feedRole, setFeedRole] = useState('all');
  const [activityVisibleLimit, setActivityVisibleLimit] = useState(ACTIVITY_WINDOW_STEP);
  const [autoScroll, setAutoScroll] = useState(true);
  const [expandTools, setExpandTools] = useState(false);
  const [chatText, setChatText] = useState('');
  const [chatFiles, setChatFiles] = useState<AttachedFileItem[]>([]);
  const [chatDragOver, setChatDragOver] = useState(false);
  const [copiedTurnIdx, setCopiedTurnIdx] = useState<number | null>(null);
  const [reviewFilter, setReviewFilter] = useState<'all' | 'critical' | 'major' | 'minor'>('all');
  const [selectedDagPkgId, setSelectedDagPkgId] = useState<string | null>(null);
  const [collapsedContextKeys, setCollapsedContextKeys] = useState<Record<string, boolean>>({});
  const [showAllToolsKeys, setShowAllToolsKeys] = useState<Record<string, boolean>>({});
  const [conflictChecking, setConflictChecking] = useState(false);
  const [conflictResult, setConflictResult] = useState<SandboxConflictResponse | null>(null);
  const [conflictError, setConflictError] = useState<string | null>(null);
  const [blastLoading, setBlastLoading] = useState(false);
  const [blastResult, setBlastResult] = useState<BlastRadiusResponse | null>(null);
  const [blastError, setBlastError] = useState<string | null>(null);

  useEffect(() => {
    setConflictResult(null);
    setConflictError(null);
    setBlastResult(null);
    setBlastError(null);
  }, [activeSpec?.id]);

  const feedRef = useRef<HTMLDivElement>(null);
  const streamRef = useRef<HTMLDivElement>(null);
  const chatInputRef = useRef<HTMLTextAreaElement>(null);
  const chatFileInputRef = useRef<HTMLInputElement>(null);
  const programmaticScrollRef = useRef(false);

  const isChatMode =
    activeRunFlowMode === 'system-design' ||
    activeRunFlowMode === 'build-on-the-go' ||
    Boolean(activeGate?.isInteractiveChat);
  const isWaitingChat = Boolean(isChatMode && activeGate?.isInteractiveChat && activeGate.kind === 'review');

  const scrollContainerToBottom = (el: HTMLDivElement | null) => {
    if (!el) return;
    programmaticScrollRef.current = true;
    el.scrollTop = el.scrollHeight;
    requestAnimationFrame(() => {
      if (el) el.scrollTop = el.scrollHeight;
      requestAnimationFrame(() => {
        programmaticScrollRef.current = false;
      });
    });
  };

  const handleContainerScroll = (el: HTMLDivElement | null) => {
    if (!el || programmaticScrollRef.current) {
      return;
    }
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distanceFromBottom > 64 && autoScroll) {
      setAutoScroll(false);
    } else if (distanceFromBottom <= 24 && !autoScroll) {
      setAutoScroll(true);
    }
  };

  useEffect(() => {
    if (isWaitingChat && chatInputRef.current) {
      chatInputRef.current.focus();
    }
  }, [isWaitingChat, activeGate?.gateId]);

  useEffect(() => {
    if (autoScroll && feedRef.current) {
      scrollContainerToBottom(feedRef.current);
    }
  }, [rawFeed, toolActivities.length, agentActivities.length, isWaitingChat, autoScroll]);

  useEffect(() => {
    if (autoScroll && streamRef.current) {
      scrollContainerToBottom(streamRef.current);
    }
  }, [agentActivities.length, toolActivities.length, autoScroll]);

  const chatTurns = useMemo(() => (isChatMode ? parseChatTurns(rawFeed) : []), [isChatMode, rawFeed]);

  const latestTool = toolActivities.length > 0 ? toolActivities[toolActivities.length - 1] : null;
  const chatHint = useMemo(() => {
    if (isWaitingChat) {
      return activeGate?.description || 'Your turn — reply below to continue chatting.';
    }
    if (latestTool && isRunning) {
      return latestTool.status === 'running'
        ? `Running ${latestTool.toolName}${latestTool.summary ? `: ${latestTool.summary}` : '...'}`
        : `Finished ${latestTool.toolName} — thinking...`;
    }
    return activeRunFlowMode === 'system-design' ? 'Architect is thinking...' : 'Building prototype iteration...';
  }, [isWaitingChat, activeGate?.description, latestTool, isRunning, activeRunFlowMode]);

  const filteredActivities = useMemo(() => {
    const q = feedSearch.trim().toLowerCase();
    return agentActivities.filter((a) => {
      if (feedRole !== 'all' && a.role !== feedRole) {
        return false;
      }
      if (feedKind === 'milestones' && a.kind !== 'status' && a.kind !== 'package') {
        return false;
      }
      if (feedKind === 'reasoning' && a.kind !== 'reasoning') {
        return false;
      }
      if (feedKind === 'tools' && a.kind !== 'tool') {
        return false;
      }
      if (feedKind === 'errors' && a.status !== 'error') {
        return false;
      }
      if (q) {
        const hay = `${a.role} ${a.title} ${a.detail || ''} ${a.packageId || ''}`.toLowerCase();
        if (!hay.includes(q)) {
          return false;
        }
      }
      return true;
    });
  }, [agentActivities, feedKind, feedRole, feedSearch]);

  useEffect(() => {
    setActivityVisibleLimit(ACTIVITY_WINDOW_STEP);
  }, [feedKind, feedRole, feedSearch, activeSpec?.id]);

  const errorCount = useMemo(
    () => agentActivities.reduce((acc, a) => (a.status === 'error' ? acc + 1 : acc), 0),
    [agentActivities]
  );

  const hiddenActivityCount = Math.max(0, filteredActivities.length - activityVisibleLimit);
  const visibleActivities = useMemo(
    () =>
      hiddenActivityCount > 0
        ? filteredActivities.slice(filteredActivities.length - activityVisibleLimit)
        : filteredActivities,
    [filteredActivities, activityVisibleLimit, hiddenActivityCount]
  );

  const chatReasoningActivities = useMemo(
    () => (isChatMode ? agentActivities.filter((a) => a.kind === 'reasoning' && a.detail) : []),
    [isChatMode, agentActivities]
  );

  const hasRunningTool = useMemo(
    () => toolActivities.some((t) => t.status === 'running'),
    [toolActivities]
  );

  const roleToolsSummary = useMemo(() => {
    const toolsByRole = new Map<string, ToolActivityInfo[]>();
    const runningByRole = new Set<string>();
    for (const t of toolActivities) {
      let list = toolsByRole.get(t.role);
      if (!list) {
        list = [];
        toolsByRole.set(t.role, list);
      }
      list.push(t);
      if (t.status === 'running') {
        runningByRole.add(t.role);
      }
    }
    const modelsByRole = new Map<string, ModelUsageInfo[]>();
    for (const m of modelUsages) {
      let list = modelsByRole.get(m.role);
      if (!list) {
        list = [];
        modelsByRole.set(m.role, list);
      }
      list.push(m);
    }
    const activeRoles: {
      roleInfo: (typeof ROLE_META)[number];
      items: ToolActivityInfo[];
      isRoleRunning: boolean;
      roleModels: ModelUsageInfo[];
    }[] = [];
    const idleRoles: (typeof ROLE_META)[number][] = [];
    for (const roleInfo of ROLE_META) {
      const items = toolsByRole.get(roleInfo.id) || [];
      const roleModels = modelsByRole.get(roleInfo.id) || [];
      if (items.length > 0 || roleModels.length > 0) {
        activeRoles.push({
          roleInfo,
          items,
          isRoleRunning: runningByRole.has(roleInfo.id),
          roleModels,
        });
      } else {
        idleRoles.push(roleInfo);
      }
    }
    return { activeRoles, idleRoles };
  }, [toolActivities, modelUsages]);

  const handleAddChatFiles = async (fileList: FileList | null) => {
    if (!fileList) {
      return;
    }
    const next: AttachedFileItem[] = [...chatFiles];
    for (const f of Array.from(fileList)) {
      if (f.size > 2 * 1024 * 1024) {
        onToast(`File "${f.name}" exceeds 2 MB limit.`, 'error');
        continue;
      }
      const content = await f.text();
      if (!next.some((x) => x.name === f.name)) next.push({ name: f.name, content });
    }
    setChatFiles(next);
  };

  const getChatFileIcon = (name: string) => {
    const ext = name.split('.').pop()?.toLowerCase();
    if (ext === 'json') {
      return <FileJson size={13} strokeWidth={2} aria-hidden="true" />;
    }
    if (ext === 'csv' || ext === 'tsv') {
      return <FileSpreadsheet size={13} strokeWidth={2} aria-hidden="true" />;
    }
    if (ext === 'xml') {
      return <FileCode2 size={13} strokeWidth={2} aria-hidden="true" />;
    }
    return <FileText size={13} strokeWidth={2} aria-hidden="true" />;
  };

  const submitChat = () => {
    if (!isWaitingChat || !activeGate) {
      return;
    }
    const trimmed = chatText.trim();
    if (!trimmed && chatFiles.length === 0) {
      chatInputRef.current?.focus();
      return;
    }
    const filesSection =
      chatFiles.length > 0
        ? [
            '[Attached Reference Files]',
            ...chatFiles.map((f) => `--- ${f.name} ---\n${f.content}`),
          ].join('\n\n')
        : '';
    const composed = [trimmed, filesSection].filter(Boolean).join('\n\n');
    setChatText('');
    setChatFiles([]);
    onChatReply(activeGate.gateId, composed);
  };

  const plan = activeSpec?.plan;
  const brief = activeSpec?.brief;
  const dagCount = (plan?.developerPackages?.length || 0) + (plan?.testPackages?.length || 0);
  const testReports = activeSpec?.testerReports || [];
  const quarantinedFailures = activeSpec?.quarantinedFailures || [];
  const qualityResults = activeSpec?.qualityResults || [];
  const reviewIssues = activeSpec?.reviewVerdict?.issues || [];
  const hasNoActiveRun = !isRunning && !activeSpec && !rawFeed.trim() && agentActivities.length === 0;

  const sfTrackedFiles = useMemo(() => {
    const set = new Set<string>();
    for (const f of activeSpec?.retrievedFiles || []) set.add(f);
    for (const f of activeSpec?.driftedFiles || []) set.add(f);
    for (const f of activeSpec?.createdFiles || []) set.add(f);
    for (const wp of activeSpec?.plan?.developerPackages || []) {
      for (const f of wp.allowedFiles || []) set.add(f);
    }
    for (const tp of activeSpec?.plan?.testPackages || []) {
      for (const f of tp.allowedFiles || []) set.add(f);
    }
    return Array.from(set);
  }, [activeSpec]);

  const handleCheckSandboxConflicts = async () => {
    if (!activeSpec) return;
    const targetOrg = activeSpec.validatedDeployJob?.targetOrg || activeSpec.devOrg;
    if (!targetOrg) {
      setConflictError('No target dev org configured on this spec session.');
      return;
    }
    setConflictChecking(true);
    setConflictError(null);
    try {
      const res = await fetchFromHost<SandboxConflictResponse>('/api/sandbox/conflicts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          specId: activeSpec.id,
          targetOrg,
          files: sfTrackedFiles,
        }),
      });
      if (res) {
        setConflictResult(res);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to check sandbox conflicts';
      setConflictError(msg);
      onToast(msg, 'error');
    } finally {
      setConflictChecking(false);
    }
  };

  const handleAnalyzeBlastRadius = async () => {
    if (!activeSpec) return;
    const hints =
      sfTrackedFiles.length > 0
        ? sfTrackedFiles
        : [activeSpec.featureTitle || activeSpec.featureRequest].filter(Boolean);
    if (hints.length === 0) {
      setBlastError('No changed or planned files available to analyze.');
      return;
    }
    setBlastLoading(true);
    setBlastError(null);
    try {
      const res = await fetchFromHost<BlastRadiusResponse>('/api/blast-radius', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          hints,
          devOrg: activeSpec.devOrg,
        }),
      });
      if (res) {
        setBlastResult(res);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to analyze blast radius';
      setBlastError(msg);
      onToast(msg, 'error');
    } finally {
      setBlastLoading(false);
    }
  };

  if (hasNoActiveRun && activeRunTab === 'feed') {
    return (
      <section id="view-run" className="view-section active">
        <div className="card">
          <div className="empty-state-box" style={{ padding: '44px 20px' }}>
            <div className="empty-state-title">No Active Run</div>
            <div className="empty-state-desc">
              There is no workflow running right now. Start a new flow or open a previous run from Spec History.
            </div>
            <div className="empty-state-actions">
              <button type="button" className="btn-primary btn-sm" onClick={() => onNavigate('launcher')}>
                Start New Flow
              </button>
              <button type="button" className="btn-secondary btn-sm" onClick={() => onNavigate('history')}>
                Spec History
              </button>
            </div>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section id="view-run" className="view-section active">
      {!isChatMode && (
        <div className="stepper" id="stepper">
          {STEPS.filter((s) => salesforceEnabled || !s.sfOnly).map((step, idx) => {
            const cls =
              step.stageIdx < stageIndex ? 'step done' : step.stageIdx === stageIndex ? 'step active' : 'step';
            return (
              <button
                key={step.label}
                type="button"
                className={`${cls} step-btn`}
                data-idx={idx}
                title={`Jump to ${step.label} details`}
                onClick={() => onSelectTab(step.tab)}
              >
                <div className="num">{idx + 1}</div>
                <div>{step.label}</div>
              </button>
            );
          })}
        </div>
      )}

      <div className="card">
        <div className="status-bar">
          <span id="liveStatus">{liveStatus}</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {cycle && (
              <span id="cycleBadge" className="pill pill-open">
                Cycle {cycle.cycle}/{cycle.maxCycles}
              </span>
            )}
            {activeSpec?.prUrl && (
              <a
                href={activeSpec.prUrl}
                target="_blank"
                rel="noreferrer"
                className="btn-secondary btn-sm btn-with-icon"
                style={{ textDecoration: 'none' }}
                title={activeSpec.prUrl}
              >
                <ExternalLink size={13} strokeWidth={2} aria-hidden="true" />
                <span>Open PR</span>
              </a>
            )}
            {!isRunning && activeSpec && (activeSpec.designApproved || activeSpec.briefApproved || activeSpec.status === 'completed') && (
              <button
                type="button"
                id="saveToFactoryInboxBtn"
                className="btn-secondary btn-sm btn-with-icon"
                title="Save this approved spec as a .md file in .harness/inbox/ for Software Factory Ingest Inbox"
                onClick={async () => {
                  try {
                    const res = await fetchFromHost<{ path: string; fileName: string }>(
                      '/api/factory/inbox/save',
                      {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ specId: activeSpec.id }),
                      }
                    );
                    if (res) {
                      onToast(`Saved to ${res.path} — ready for Factory Ingest Inbox`, 'success');
                    }
                  } catch (err: unknown) {
                    onToast(err instanceof Error ? err.message : 'Failed to save to inbox', 'error');
                  }
                }}
              >
                <FolderInput size={13} strokeWidth={2} aria-hidden="true" />
                <span>Save to Factory Inbox</span>
              </button>
            )}
            {!isRunning && activeSpec && (
              <button
                type="button"
                id="viewResumeSpecBtn"
                className="btn-primary btn-sm btn-with-icon"
                title={
                  activeSpec.status === 'completed'
                    ? 'Load session context into agent and continue'
                    : `Resume from stage ${activeSpec.currentStage}`
                }
                onClick={() => onResumeSpec(activeSpec.id)}
              >
                <Play size={13} strokeWidth={2} aria-hidden="true" />
                <span>{activeSpec.status === 'completed' ? 'Continue' : 'Resume'}</span>
              </button>
            )}
          </div>
        </div>

        {(isRunning || (usageSummary ?? activeSpec?.usageSummary) || contextWindows.length > 0) ? (() => {
          const effectiveUsage = usageSummary ?? activeSpec?.usageSummary ?? null;
          const latestCtx = contextWindows.length > 0 ? contextWindows[contextWindows.length - 1] : undefined;
          const ctxPct = latestCtx && latestCtx.maxPromptTokens
            ? Math.min(100, Math.round((latestCtx.totalTokens / latestCtx.maxPromptTokens) * 100))
            : 0;
          return (
            <div id="usageBar" className="run-telemetry-strip">
              <div className="telemetry-metric">
                <span className="telemetry-label">AI Credits</span>
                <span className="telemetry-value">
                  {effectiveUsage ? effectiveUsage.totalAiCredits.toFixed(4) : '0.0000'}
                  {effectiveUsage?.maxCreditsPerRun !== undefined && effectiveUsage.maxCreditsPerRun > 0
                    ? ` / ${effectiveUsage.maxCreditsPerRun}`
                    : ''}
                </span>
              </div>
              <div className="telemetry-metric">
                <span className="telemetry-label">Tokens (In / Out)</span>
                <span className="telemetry-value">
                  {effectiveUsage
                    ? `${effectiveUsage.totalInputTokens.toLocaleString()} / ${effectiveUsage.totalOutputTokens.toLocaleString()}`
                    : '0 / 0'}
                </span>
              </div>
              <div className="telemetry-metric">
                <span className="telemetry-label">Tool Calls</span>
                <span className="telemetry-value">{toolActivities.length || effectiveUsage?.totalToolCalls || 0}</span>
              </div>
              <div className="telemetry-metric">
                <span className="telemetry-label">Context Window</span>
                <span className="telemetry-value">
                  {latestCtx
                    ? `${latestCtx.totalTokens.toLocaleString()}${latestCtx.maxPromptTokens ? ` / ${Math.round(latestCtx.maxPromptTokens / 1000)}k (${ctxPct}%)` : ''}`
                    : '—'}
                </span>
                {latestCtx?.maxPromptTokens ? (
                  <div className="context-progress-track">
                    <div className="context-progress-fill" style={{ width: `${ctxPct}%` }} />
                  </div>
                ) : null}
              </div>
            </div>
          );
        })() : null}

        {!isChatMode && (modelUsages.length > 0 || (activeSpec?.routingDecisions?.length ?? 0) > 0) && (
          <div className="run-agent-models-strip" aria-label="Models used per agent role">
            <span className="run-agent-models-label">Agent Models</span>
            <div className="run-agent-models-pills">
              {ROLE_META.filter((r) => salesforceEnabled || r.id !== 'deploy-manager').map((r) => {
                const roleUsage = [...modelUsages].reverse().find((m) => m.role === r.id);
                const roleRoute = [...(activeSpec?.routingDecisions ?? [])]
                  .reverse()
                  .find((d) => d.role === r.id);
                const modelName = roleUsage?.model ?? roleRoute?.selectedModel;
                if (!modelName) return null;
                return (
                  <span key={r.id} className="run-agent-model-pill" title={`Role: ${r.label} (${roleUsage?.tier ?? 'standard'})`}>
                    <span className="run-agent-model-role">{r.label}:</span>
                    <code>{modelName}</code>
                  </span>
                );
              })}
            </div>
          </div>
        )}

        <div className="tabs-bar">
          <button type="button" className={`tab-btn${activeRunTab === 'feed' ? ' active' : ''}`} data-tab="feed" onClick={() => onSelectTab('feed')}>
            {isChatMode ? 'Chat' : 'Live Feed'}
          </button>
          <button type="button" className={`tab-btn${activeRunTab === 'tools' ? ' active' : ''}`} data-tab="tools" onClick={() => onSelectTab('tools')}>
            Tools &amp; Skills <span id="tabCountTools" className="tab-count">{toolActivities.length}</span>
          </button>
          {!isChatMode && (
            <>
              <button type="button" className={`tab-btn${activeRunTab === 'overview' ? ' active' : ''}`} data-tab="overview" onClick={() => onSelectTab('overview')}>
                Overview &amp; Spec
              </button>
              <button type="button" className={`tab-btn${activeRunTab === 'dag' ? ' active' : ''}`} data-tab="dag" onClick={() => onSelectTab('dag')}>
                Swarm &amp; DAG <span id="tabCountDag" className="tab-count">{dagCount}</span>
              </button>
              <button type="button" className={`tab-btn${activeRunTab === 'tests' ? ' active' : ''}`} data-tab="tests" onClick={() => onSelectTab('tests')}>
                Tests &amp; Coverage <span id="tabCountTests" className="tab-count">{testReports.length}</span>
              </button>
              <button type="button" className={`tab-btn${activeRunTab === 'review' ? ' active' : ''}`} data-tab="review" onClick={() => onSelectTab('review')}>
                Review &amp; Quality <span id="tabCountReview" className="tab-count">{reviewIssues.length}</span>
              </button>
            </>
          )}
          <button type="button" className={`tab-btn${activeRunTab === 'context' ? ' active' : ''}`} data-tab="context" onClick={() => onSelectTab('context')}>
            Context Window <span id="tabCountContext" className="tab-count">{contextWindows.length}</span>
          </button>
        </div>

        {/* TAB: LIVE FEED / CHAT */}
        {activeRunTab === 'feed' && (
          <div id="tab-feed" className="tab-panel active">
            <div className={`feed-split-grid${isChatMode ? ' chat-mode' : ''}`} id="feedSplitGrid">
              {!isChatMode && (
                <div className="feed-split-col">
                  <div className="live-feed-toolbar">
                    <div className="live-feed-toolbar-left">
                      <span className="live-pulse-label">
                        <span id="liveStreamDot" className={`dot${isRunning ? ' active' : ''}`}></span> Live Agent Stream
                      </span>
                      <span id="liveActivityCount" className="tab-count">{filteredActivities.length}</span>
                      <div className="feed-kind-pills" id="feedKindPills" role="group" aria-label="Filter by event kind">
                        <button type="button" className={`kind-pill${feedKind === 'all' ? ' active' : ''}`} onClick={() => setFeedKind('all')}>All</button>
                        <button type="button" className={`kind-pill${feedKind === 'milestones' ? ' active' : ''}`} onClick={() => setFeedKind('milestones')}>Milestones</button>
                        <button type="button" className={`kind-pill${feedKind === 'reasoning' ? ' active' : ''}`} onClick={() => setFeedKind('reasoning')}>Reasoning</button>
                        <button type="button" className={`kind-pill${feedKind === 'tools' ? ' active' : ''}`} onClick={() => setFeedKind('tools')}>Tools</button>
                        <button type="button" className={`kind-pill${feedKind === 'errors' ? ' active' : ''}`} onClick={() => setFeedKind('errors')}>
                          Errors <span id="feedErrorCount" className={`kind-err-badge${errorCount === 0 ? ' hidden' : ''}`}>{errorCount}</span>
                        </button>
                      </div>
                    </div>
                    <div className="live-feed-toolbar-right">
                      <input
                        id="feedSearchInput"
                        className="feed-search-input"
                        type="search"
                        placeholder="Filter file, tool, pkg..."
                        value={feedSearch}
                        onChange={(e) => setFeedSearch(e.target.value)}
                      />
                      <select id="feedRoleFilter" className="feed-role-select" value={feedRole} onChange={(e) => setFeedRole(e.target.value)}>
                        <option value="all">All agents</option>
                        <option value="orchestrator">Orchestrator</option>
                        <option value="business-developer">Business Dev</option>
                        <option value="architect">Architect</option>
                        <option value="developer">Developer</option>
                        <option value="tester">Tester</option>
                        <option value="reviewer">Reviewer</option>
                        {salesforceEnabled && <option value="deploy-manager">Deploy Manager</option>}
                      </select>
                      <button
                        id="toggleExpandToolsBtn"
                        className="btn-secondary btn-xs"
                        type="button"
                        onClick={() => setExpandTools((v) => !v)}
                      >
                        {expandTools ? 'Collapse tools' : 'Expand tools'}
                      </button>
                      <label className="feed-autoscroll-label">
                        <input id="feedAutoScroll" type="checkbox" checked={autoScroll} onChange={(e) => setAutoScroll(e.target.checked)} />
                        <span>Auto-scroll</span>
                      </label>
                    </div>
                  </div>
                  <div className="activity-stream-wrap">
                    <div
                      id="liveActivityStream"
                      className="activity-stream"
                      ref={streamRef}
                      onScroll={(e) => handleContainerScroll(e.currentTarget)}
                    >
                      {filteredActivities.length === 0 ? (
                        <div className="empty-state-box">
                          <div className="empty-state-title">
                            {isRunning ? 'Waiting for Agent Activity' : 'No Active Workflow'}
                          </div>
                          <div className="empty-state-desc">
                            {isRunning
                              ? 'Stage transitions, Swarm packages, and tool calls will stream here in real time.'
                              : 'Start a new workflow or open a previous spec from Spec History to inspect its run.'}
                          </div>
                          {!isRunning && !activeSpec && (
                            <div className="empty-state-actions">
                              <button type="button" className="btn-primary btn-sm" onClick={() => onNavigate('launcher')}>
                                Start New Flow
                              </button>
                              <button type="button" className="btn-secondary btn-sm" onClick={() => onNavigate('history')}>
                                Spec History
                              </button>
                            </div>
                          )}
                        </div>
                      ) : (
                        <>
                          {hiddenActivityCount > 0 && (
                            <div
                              className="activity-window-bar"
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: 8,
                                padding: '6px 10px',
                                marginBottom: 6,
                                borderRadius: 6,
                                border: '1px solid var(--border)',
                                background: 'var(--bg-elevated, rgba(255,255,255,0.03))',
                                fontSize: '0.76rem',
                                color: 'var(--text-muted, var(--muted))',
                              }}
                            >
                              <span>
                                Showing latest {visibleActivities.length} of {filteredActivities.length} events (
                                {hiddenActivityCount} older hidden)
                              </span>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                <button
                                  type="button"
                                  className="btn-secondary btn-xs"
                                  onClick={() => setActivityVisibleLimit((n) => n + ACTIVITY_WINDOW_STEP)}
                                >
                                  Show older (+{Math.min(ACTIVITY_WINDOW_STEP, hiddenActivityCount)})
                                </button>
                                <button
                                  type="button"
                                  className="btn-secondary btn-xs"
                                  onClick={() => setActivityVisibleLimit(filteredActivities.length)}
                                >
                                  Show all
                                </button>
                              </div>
                            </div>
                          )}
                          {visibleActivities.map((a) =>
                            a.kind === 'reasoning' ? (
                              <details
                                key={a.id}
                                className={`activity-row status-${a.status || 'done'}`}
                                open={a.status === 'running' || expandTools}
                                style={{ display: 'block' }}
                              >
                                <summary style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6 }}>
                                  <span className={`activity-badge role-${a.role}`}>{a.role}</span>
                                  <span className="activity-title">{a.title}</span>
                                  {a.packageId && (
                                    <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                                      ({a.packageId})
                                    </span>
                                  )}
                                </summary>
                                {a.detail && (
                                  <pre
                                    className="activity-detail"
                                    style={{
                                      marginTop: 6,
                                      whiteSpace: 'pre-wrap',
                                      fontSize: '0.76rem',
                                      lineHeight: 1.45,
                                      opacity: 0.9,
                                    }}
                                  >
                                    {a.detail}
                                  </pre>
                                )}
                              </details>
                            ) : (
                              <div key={a.id} className={`activity-row status-${a.status || 'done'}`}>
                                <span className={`activity-badge role-${a.role}`}>{a.role}</span>
                                <span className="activity-title">{a.title}</span>
                                {a.detail && <span className="activity-detail">{a.detail}</span>}
                                {a.durationMs !== undefined && <span className="activity-dur">{a.durationMs}ms</span>}
                              </div>
                            )
                          )}
                        </>
                      )}
                    </div>
                    <button
                      id="jumpLatestBtn"
                      className={`jump-latest-btn${autoScroll ? ' hidden' : ''}`}
                      type="button"
                      onClick={() => {
                        setAutoScroll(true);
                        if (streamRef.current) streamRef.current.scrollTop = streamRef.current.scrollHeight;
                      }}
                    >
                      &#8595; Jump to latest <span id="jumpLatestCount"></span>
                    </button>
                  </div>
                </div>
              )}

              <div className="feed-split-col">
                <div className="live-transcript-header">
                  <span>{isChatMode ? 'Interactive Chat' : 'Output & Transcript (Markdown)'}</span>
                  <div className="live-transcript-actions">
                    <button
                      id="copyTranscriptBtn"
                      className="btn-secondary btn-xs"
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(rawFeed || '').then(() => onToast('Transcript copied.', 'success')).catch(() => {});
                      }}
                    >
                      Copy
                    </button>
                    <button
                      id="scrollTranscriptBtn"
                      className="btn-secondary btn-xs"
                      type="button"
                      onClick={() => {
                        setAutoScroll(true);
                        scrollContainerToBottom(feedRef.current);
                      }}
                    >
                      &#8595; Latest
                    </button>
                  </div>
                </div>

                <div className={`feed${isChatMode ? ' chat-feed-modern' : ''}`} id="feed" ref={feedRef} onScroll={(e) => handleContainerScroll(e.currentTarget)}>
                  {!rawFeed.trim() ? (
                    <div className="chat-empty-thinking">
                      <Loader2 size={16} className="spin-icon" aria-hidden="true" />
                      <span>{isChatMode ? 'Starting conversation...' : 'No output yet.'}</span>
                    </div>
                  ) : isChatMode ? (
                    <div className="chat-thread">
                      {chatTurns.map((turn, i) => {
                        const isAssistant = turn.role === 'assistant';
                        const isUser = turn.role === 'user';
                        const roleLabel = isUser
                          ? 'You'
                          : turn.role === 'system'
                            ? 'System'
                            : activeRunFlowMode === 'system-design'
                              ? 'Architect'
                              : 'Builder';
                        return (
                          <div key={i} className={`chat-turn chat-turn-${turn.role}`}>
                            <div className="chat-turn-header">
                              <div className="chat-turn-author">
                                <span className={`chat-avatar role-${turn.role}`} aria-hidden="true">
                                  {isUser ? <User size={13} strokeWidth={2.2} /> : <Bot size={13} strokeWidth={2.2} />}
                                </span>
                                <span className="chat-author-name">{roleLabel}</span>
                              </div>
                              {isAssistant && (
                                <button
                                  type="button"
                                  className="chat-copy-msg-btn"
                                  title="Copy message"
                                  onClick={() => {
                                    navigator.clipboard
                                      ?.writeText(turn.content)
                                      .then(() => {
                                        setCopiedTurnIdx(i);
                                        setTimeout(() => setCopiedTurnIdx((cur) => (cur === i ? null : cur)), 1500);
                                      })
                                      .catch(() => {});
                                  }}
                                >
                                  {copiedTurnIdx === i ? <Check size={12} /> : <Copy size={12} />}
                                </button>
                              )}
                            </div>
                            <MarkdownView
                              content={turn.content}
                              className="chat-turn-body"
                              isStreaming={isRunning && i === chatTurns.length - 1}
                            />
                          </div>
                        );
                      })}

                      {chatReasoningActivities.length > 0 && (
                        <div className="chat-reasoning-list" style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 8 }}>
                          {chatReasoningActivities.map((r) => (
                              <details
                                key={r.id}
                                className="chat-tools-accordion"
                                open={r.status === 'running' || expandTools}
                              >
                                <summary className="chat-tools-summary">
                                  <span className="chat-tools-summary-left">
                                    <span className={`activity-badge role-${r.role}`}>{r.role}</span>
                                    <span>{r.status === 'running' ? 'Thinking...' : 'Reasoning'}</span>
                                  </span>
                                  <ChevronDown size={14} className="chat-tools-chevron" aria-hidden="true" />
                                </summary>
                                <pre
                                  className="activity-detail"
                                  style={{
                                    margin: '6px 10px 8px',
                                    whiteSpace: 'pre-wrap',
                                    fontSize: '0.76rem',
                                    lineHeight: 1.45,
                                    opacity: 0.9,
                                  }}
                                >
                                  {r.detail}
                                </pre>
                              </details>
                            ))}
                        </div>
                      )}

                      {toolActivities.length > 0 && (
                        <details className="chat-tools-accordion" open={hasRunningTool || expandTools}>
                          <summary className="chat-tools-summary">
                            <span className="chat-tools-summary-left">
                              <Wrench size={13} strokeWidth={2} aria-hidden="true" />
                              <span>
                                {hasRunningTool
                                  ? `Running ${toolActivities[toolActivities.length - 1].toolName}${toolActivities[toolActivities.length - 1].summary ? `: ${toolActivities[toolActivities.length - 1].summary}` : '...'}`
                                  : `Used ${toolActivities.length} tool${toolActivities.length === 1 ? '' : 's'}`}
                              </span>
                            </span>
                            <ChevronDown size={14} className="chat-tools-chevron" aria-hidden="true" />
                          </summary>
                          <div className="chat-tools-list" style={{ maxHeight: 280, overflowY: 'auto' }}>
                            {toolActivities.map((t) => (
                              <div key={t.id} className="chat-tool-item">
                                {t.status === 'running' ? (
                                  <Loader2 size={13} className="spin-icon text-accent" aria-hidden="true" />
                                ) : t.status === 'error' ? (
                                  <AlertCircle size={13} className="text-danger" aria-hidden="true" />
                                ) : (
                                  <CheckCircle2 size={13} className="text-success" aria-hidden="true" />
                                )}
                                <code className="chat-tool-name">{t.toolName}</code>
                                <span className="chat-tool-summary">{t.summary}</span>
                                {t.durationMs !== undefined && <span className="chat-tool-dur">{t.durationMs}ms</span>}
                              </div>
                            ))}
                          </div>
                        </details>
                      )}

                      {isRunning && !isWaitingChat && (
                        <div className="chat-thinking-row">
                          <Loader2 size={14} className="spin-icon" aria-hidden="true" />
                          <span>{chatHint}</span>
                        </div>
                      )}
                    </div>
                  ) : (
                    <MarkdownView content={rawFeed} isStreaming={isRunning} />
                  )}
                </div>

                {isChatMode && (isRunning || isWaitingChat) && (
                  <div id="interactiveChatBar" className={`chat-composer${isWaitingChat ? ' waiting-user' : ''}`}>
                    <div className="chat-composer-top">
                      <div className="interactive-chat-status">
                        <span id="chatStatusDot" className={`dot${isWaitingChat ? ' active' : ''}`}></span>
                        <span id="chatStatusHint">{chatHint}</span>
                      </div>
                      <div className="chat-composer-pills">
                        {activeRunFlowMode === 'build-on-the-go' && (
                          <button
                            id="chatApproveBtn"
                            className="btn-success btn-xs"
                            type="button"
                            disabled={!isWaitingChat}
                            onClick={() => activeGate && onChatApprove(activeGate.gateId)}
                          >
                            <Check size={12} strokeWidth={2.4} style={{ marginRight: 4 }} aria-hidden="true" />
                            Finish Prototype
                          </button>
                        )}
                        <button
                          id="chatCancelBtn"
                          className="btn-danger btn-xs"
                          type="button"
                          disabled={!isRunning && !isWaitingChat}
                          onClick={() => {
                            if (isWaitingChat && activeGate) {
                              onChatCancel(activeGate.gateId);
                            } else {
                              onStopRun();
                            }
                          }}
                        >
                          <Square size={10} fill="currentColor" style={{ marginRight: 4 }} aria-hidden="true" />
                          Stop
                        </button>
                      </div>
                    </div>

                    <UnifiedChatComposer
                      inputId="chatInput"
                      sendBtnId="chatSendBtn"
                      disabled={!isWaitingChat}
                      placeholder={
                        isWaitingChat
                          ? 'Ask a follow-up, / for commands, # for files, or drop files...'
                          : 'Waiting for agent response...'
                      }
                      showAgentSelector={false}
                      showModelSelector={false}
                      onNotify={onToast}
                      onSubmit={({ text, attachedFiles, contextTags }) => {
                        if (!isWaitingChat || !activeGate) return;
                        const filesSection =
                          attachedFiles.length > 0
                            ? [
                                '[Attached Reference Files]',
                                ...attachedFiles.map((f) => `--- ${f.name} ---\n${f.content}`),
                              ].join('\n\n')
                            : '';
                        const tagsNote =
                          contextTags.length > 0
                            ? `[Referenced Context: ${contextTags.map((t) => `#${t}`).join(', ')}]`
                            : '';
                        const composed = [text, tagsNote, filesSection].filter(Boolean).join('\n\n');
                        setAutoScroll(true);
                        onChatReply(activeGate.gateId, composed);
                      }}
                    />
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* TAB: TOOLS & SKILLS */}
        {activeRunTab === 'tools' && (
          <div id="tab-tools" className="tab-panel active">
            <div id="toolsPanel">
              {roleToolsSummary.activeRoles.length === 0 ? (
                <div className="empty-state-box" style={{ padding: '36px 20px' }}>
                  <div className="empty-state-title">No Tool Calls Yet</div>
                  <div className="empty-state-desc">
                    Tool calls and model usage per agent role will appear here as the workflow runs.
                  </div>
                </div>
              ) : (
                <>
                  <div className="role-grid">
                    {roleToolsSummary.activeRoles.map(({ roleInfo, items, isRoleRunning, roleModels }) => (
                      <div key={roleInfo.id} className={`role-card${isRoleRunning ? ' is-running' : ''}`}>
                        <div className="role-card-head">
                          <h4>{roleInfo.label}</h4>
                          <span className={`pill ${isRoleRunning ? 'pill-open' : items.length ? 'pill-completed' : ''}`}>
                            {isRoleRunning ? 'Running' : `${items.length} call${items.length === 1 ? '' : 's'}`}
                          </span>
                        </div>
                        {roleModels.map((rm) => (
                          <div key={`${rm.role}-${rm.packageId || ''}`} className="role-model-meta">
                            Model: <code>{rm.model}</code> ({rm.tier})
                          </div>
                        ))}
                        <div className="role-tool-list">
                          {items.slice(-20).map((t) => {
                            const hasDistinctSummary = Boolean(t.summary && t.summary.trim() !== t.toolName.trim());
                            return (
                              <div key={t.id} className="tool-item-modern">
                                <span className="tool-item-icon" aria-hidden="true">
                                  {t.status === 'running' ? (
                                    <Loader2 size={13} className="spin-icon text-accent" />
                                  ) : t.status === 'error' ? (
                                    <AlertCircle size={13} className="text-danger" />
                                  ) : (
                                    <CheckCircle2 size={13} className="text-success" />
                                  )}
                                </span>
                                <div className="tool-item-body">
                                  <code className="tool-item-name">{t.toolName}</code>
                                  {hasDistinctSummary && <span className="tool-item-summary">{t.summary}</span>}
                                </div>
                                {t.durationMs !== undefined && <span className="tool-item-dur">{t.durationMs}ms</span>}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                  {!isChatMode && roleToolsSummary.idleRoles.length > 0 && (
                    <div className="role-idle-strip">
                      <span className="role-idle-label">Idle agents:</span>
                      {roleToolsSummary.idleRoles.map((r) => (
                        <span key={r.id} className="role-idle-chip">{r.label}</span>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        )}

        {/* TAB: OVERVIEW & SPEC */}
        {!isChatMode && activeRunTab === 'overview' && (
          <div id="tab-overview" className="tab-panel active">
            <div id="overviewPanel">
              {!activeSpec ? (
                <span className="empty-feed">Start a workflow or select a spec from Spec History to inspect its details.</span>
              ) : activeSpec.flowMode === 'system-design' || activeSpec.flowMode === 'build-on-the-go' ? (
                <div className="subcard">
                  <h3>
                    {activeSpec.flowMode === 'system-design' ? 'Factory Spec — Interactive Spec Builder' : 'Build on the Go — Prototype'}
                    <span className={`pill pill-${activeSpec.status}`} style={{ marginLeft: 8 }}>{activeSpec.status}</span>
                  </h3>
                  <p><strong>Prompt:</strong> {activeSpec.featureRequest}</p>
                  {activeSpec.createdFiles && activeSpec.createdFiles.length > 0 && (
                    <div className="pkg-files" style={{ marginTop: 8 }}>
                      {activeSpec.createdFiles.map((f) => <span key={f} className="file-tag">{f}</span>)}
                    </div>
                  )}
                </div>
              ) : (
                <>
                  {(activeSpec.salesforceScope ||
                    (activeSpec.driftedFiles && activeSpec.driftedFiles.length > 0) ||
                    (activeSpec.retrievedFiles && activeSpec.retrievedFiles.length > 0) ||
                    activeSpec.validatedDeployJob ||
                    (salesforceEnabled && activeSpec.devOrg)) && (
                    <div className="subcard" style={{ marginBottom: 12 }} data-testid="sf-sandbox-sync-card">
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, marginBottom: 8 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <h3 style={{ margin: 0 }}>Salesforce Sandbox Sync &amp; Scope</h3>
                          {activeSpec.salesforceScope && (
                            <span className="pill pill-open" title="Detected Salesforce metadata scope">
                              {activeSpec.salesforceScope}
                            </span>
                          )}
                          {activeSpec.devOrg && (
                            <span style={{ fontSize: '0.78rem', color: 'var(--muted)' }}>
                              Org: <code>{activeSpec.devOrg}</code>
                            </span>
                          )}
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            className="btn-secondary btn-xs btn-with-icon"
                            disabled={conflictChecking || !(activeSpec.validatedDeployJob?.targetOrg || activeSpec.devOrg)}
                            onClick={handleCheckSandboxConflicts}
                            title="Check whether teammates modified any tracked files in the shared sandbox"
                          >
                            {conflictChecking ? (
                              <Loader2 size={12} className="spin-icon" aria-hidden="true" />
                            ) : (
                              <ShieldAlert size={12} strokeWidth={2} aria-hidden="true" />
                            )}
                            <span>{conflictChecking ? 'Checking...' : 'Check Sandbox Conflicts'}</span>
                          </button>
                          <button
                            type="button"
                            className="btn-secondary btn-xs btn-with-icon"
                            disabled={blastLoading}
                            onClick={handleAnalyzeBlastRadius}
                            title="Analyze impacted Apex callers, triggers, flows, and test classes"
                          >
                            {blastLoading ? (
                              <Loader2 size={12} className="spin-icon" aria-hidden="true" />
                            ) : (
                              <Layers size={12} strokeWidth={2} aria-hidden="true" />
                            )}
                            <span>{blastLoading ? 'Analyzing...' : 'Blast Radius'}</span>
                          </button>
                        </div>
                      </div>

                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, fontSize: '0.82rem', alignItems: 'center' }}>
                        <span>
                          <strong>Retrieved files:</strong> {activeSpec.retrievedFiles?.length ?? 0}
                        </span>
                        <span>
                          <strong>Drifted files:</strong>{' '}
                          <span
                            className={`pill ${
                              (activeSpec.driftedFiles?.length ?? 0) > 0 ? 'pill-failed' : 'pill-completed'
                            }`}
                          >
                            {activeSpec.driftedFiles?.length ?? 0}
                          </span>
                        </span>
                        {activeSpec.validatedDeployJob && (
                          <span>
                            <strong>Validated Deploy Job:</strong>{' '}
                            <code>{activeSpec.validatedDeployJob.jobId}</code> &rarr;{' '}
                            <code>{activeSpec.validatedDeployJob.targetOrg}</code>{' '}
                            <span style={{ color: 'var(--muted)' }}>
                              ({new Date(activeSpec.validatedDeployJob.validatedAt).toLocaleString()})
                            </span>
                          </span>
                        )}
                      </div>

                      {activeSpec.driftedFiles && activeSpec.driftedFiles.length > 0 && (
                        <div
                          style={{
                            marginTop: 8,
                            padding: '8px 10px',
                            borderRadius: 6,
                            border: '1px solid var(--warning, #f59e0b)',
                            background: 'rgba(245, 158, 11, 0.08)',
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.8rem', fontWeight: 600, marginBottom: 4 }}>
                            <AlertTriangle size={13} aria-hidden="true" />
                            <span>Org Drift Detected ({activeSpec.driftedFiles.length} file{activeSpec.driftedFiles.length === 1 ? '' : 's'})</span>
                          </div>
                          <div className="gate-wp-files">
                            {activeSpec.driftedFiles.map((f) => (
                              <span key={f} className="file-tag">{f}</span>
                            ))}
                          </div>
                        </div>
                      )}

                      {conflictError && (
                        <div style={{ marginTop: 8, fontSize: '0.8rem', color: 'var(--danger, #ef4444)' }}>
                          Conflict check error: {conflictError}
                        </div>
                      )}

                      {conflictResult && (
                        <div
                          style={{
                            marginTop: 8,
                            padding: '8px 10px',
                            borderRadius: 6,
                            border: `1px solid ${conflictResult.hasConflicts ? 'var(--danger, #ef4444)' : 'var(--success, #22c55e)'}`,
                            background: conflictResult.hasConflicts
                              ? 'rgba(239, 68, 68, 0.08)'
                              : 'rgba(34, 197, 94, 0.08)',
                            fontSize: '0.8rem',
                          }}
                        >
                          {conflictResult.hasConflicts ? (
                            <>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, marginBottom: 4 }}>
                                <AlertTriangle size={13} aria-hidden="true" />
                                <span>
                                  {conflictResult.conflictedFiles.length} Sandbox Conflict
                                  {conflictResult.conflictedFiles.length === 1 ? '' : 's'} Detected
                                </span>
                              </div>
                              <div className="gate-wp-files">
                                {conflictResult.conflictedFiles.map((f) => (
                                  <span key={f} className="file-tag">{f}</span>
                                ))}
                              </div>
                            </>
                          ) : (
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
                              <ShieldCheck size={14} aria-hidden="true" />
                              <span>
                                No conflicts detected ({conflictResult.checkedFiles.length} file
                                {conflictResult.checkedFiles.length === 1 ? '' : 's'} checked)
                              </span>
                            </div>
                          )}
                          {conflictResult.warnings && conflictResult.warnings.length > 0 && (
                            <ul style={{ margin: '6px 0 0 18px', padding: 0, color: 'var(--muted)' }}>
                              {conflictResult.warnings.map((w, idx) => (
                                <li key={idx}>{w}</li>
                              ))}
                            </ul>
                          )}
                        </div>
                      )}

                      {blastError && (
                        <div style={{ marginTop: 8, fontSize: '0.8rem', color: 'var(--danger, #ef4444)' }}>
                          Blast radius error: {blastError}
                        </div>
                      )}

                      {blastResult && (
                        <div
                          style={{
                            marginTop: 8,
                            padding: '8px 10px',
                            borderRadius: 6,
                            border: '1px solid var(--border)',
                            fontSize: '0.8rem',
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                            <strong>Blast Radius Summary</strong>
                            {typeof blastResult.toolingEdgesCount === 'number' && blastResult.toolingEdgesCount > 0 && (
                              <span style={{ color: 'var(--muted)', fontSize: '0.75rem' }}>
                                +{blastResult.toolingEdgesCount} Tooling API edges
                              </span>
                            )}
                          </div>
                          {(() => {
                            const sections: { label: string; items: string[] }[] = [
                              { label: 'Callers', items: blastResult.callers || [] },
                              { label: 'Triggers', items: blastResult.impactedTriggers || [] },
                              { label: 'Flows', items: blastResult.impactedFlows || [] },
                              { label: 'Test Classes', items: blastResult.impactedTestClasses || [] },
                              { label: 'Validation Rules', items: blastResult.impactedValidationRules || [] },
                            ].filter((s) => s.items.length > 0);
                            if (sections.length === 0) {
                              return (
                                <span style={{ color: 'var(--muted)' }}>
                                  No impacted callers, triggers, flows, or test classes found for tracked files.
                                </span>
                              );
                            }
                            return (
                              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 8 }}>
                                {sections.map((sec) => (
                                  <div key={sec.label}>
                                    <div style={{ fontWeight: 600, marginBottom: 4, fontSize: '0.76rem', color: 'var(--muted)' }}>
                                      {sec.label} ({sec.items.length})
                                    </div>
                                    <div className="gate-wp-files">
                                      {sec.items.map((item) => (
                                        <span key={item} className="file-tag">{item}</span>
                                      ))}
                                    </div>
                                  </div>
                                ))}
                              </div>
                            );
                          })()}
                        </div>
                      )}
                    </div>
                  )}

                  <div className="grid-2">
                    <div className="subcard">
                      <h3>Business Specification <span className={`pill pill-${activeSpec.status}`}>{activeSpec.status}</span></h3>
                      {brief ? (
                        <>
                          <p><strong>{brief.featureTitle}</strong></p>
                          <p style={{ color: 'var(--muted)', fontSize: '0.84rem' }}>{brief.businessSummary}</p>
                          <p style={{ fontSize: '0.84rem' }}><strong>User Story:</strong> {brief.userStory}</p>
                          <ul>{(brief.acceptanceCriteria || []).map((c, i) => <li key={i}>{c}</li>)}</ul>
                        </>
                      ) : (
                        <p className="empty-feed">Waiting for Business Developer...</p>
                      )}
                    </div>
                    <div className="subcard">
                      <h3>Solution Architecture</h3>
                      {plan ? (
                        <>
                          <p style={{ fontSize: '0.84rem' }}>{plan.architectureSummary}</p>
                          <p style={{ fontSize: '0.82rem' }}><strong>Complexity:</strong> {plan.complexity} &mdash; {plan.complexityRationale}</p>
                          <p style={{ fontSize: '0.82rem' }}><strong>Branch:</strong> <code>{activeSpec.featureBranch || plan.suggestedBranchName}</code></p>
                          {plan.developerPackages.length > 0 && (
                            <div className="gate-artifact-section" style={{ marginTop: 10 }}>
                              <span className="gate-artifact-label">Developer WorkPackages ({plan.developerPackages.length})</span>
                              <div className="gate-wp-list">
                                {plan.developerPackages.map((wp) => (
                                  <div key={wp.id} className="gate-wp-card">
                                    <div className="gate-wp-head">
                                      <span>
                                        <code>{wp.id}</code> &mdash; <strong>{wp.title}</strong>
                                      </span>
                                      <span className="pill pill-open">{wp.specialty}</span>
                                    </div>
                                    {wp.instructions && (
                                      <p className="gate-wp-instructions">{wp.instructions}</p>
                                    )}
                                    {wp.allowedFiles && wp.allowedFiles.length > 0 && (
                                      <div className="gate-wp-files">
                                        {wp.allowedFiles.map((f) => (
                                          <span key={f} className="file-tag">{f}</span>
                                        ))}
                                      </div>
                                    )}
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}
                        </>
                      ) : (
                        <p className="empty-feed">Waiting for Solution Architect...</p>
                      )}
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        {/* TAB: SWARM & DAG */}
        {activeRunTab === 'dag' && (
          <div id="tab-dag" className="tab-panel active">
            <div id="dagPanel">
              {!plan ? (
                <span className="empty-feed">Waiting for Solution Architect to decompose the SwarmPlan DAG...</span>
              ) : (
                <SwarmDagView
                  plan={plan}
                  packageStatuses={packageStatuses}
                  toolActivities={toolActivities}
                  selectedId={selectedDagPkgId}
                  onSelectId={setSelectedDagPkgId}
                />
              )}
            </div>
          </div>
        )}

        {/* TAB: TESTS & COVERAGE */}
        {activeRunTab === 'tests' && (
          <div id="tab-tests" className="tab-panel active">
            <div id="testsPanel">
              {testReports.length === 0 && quarantinedFailures.length === 0 ? (
                <span className="empty-feed">No test execution results yet.</span>
              ) : (
                <>
                  {testReports.map((tr) => (
                    <div key={tr.packageId} className="subcard" style={{ marginBottom: 12 }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, marginBottom: 6 }}>
                        <h4 style={{ margin: 0 }}>
                          <code>{tr.packageId}</code>{' '}
                          <span className={`pill ${tr.passed ? 'pill-completed' : 'pill-failed'}`}>
                            {tr.passed ? 'PASSED' : 'FAILED'}
                          </span>
                        </h4>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: '0.78rem' }}>
                          {tr.mockingPatternUsed && (
                            <span className="pill pill-open" title="Mocking pattern used">
                              Mocking: {tr.mockingPatternUsed}
                            </span>
                          )}
                          <span
                            className={`pill ${tr.cliValidationExecuted ? 'pill-completed' : 'pill-open'}`}
                            title="Whether Salesforce CLI validation / test execution ran"
                          >
                            {tr.cliValidationExecuted ? 'CLI Validation Executed' : 'CLI Validation Skipped'}
                          </span>
                        </div>
                      </div>

                      <p style={{ fontSize: '0.84rem', marginTop: 4 }}>{tr.testsSummary}</p>

                      {tr.testClassesCreatedOrUpdated && tr.testClassesCreatedOrUpdated.length > 0 && (
                        <div style={{ marginTop: 8 }}>
                          <span className="gate-artifact-label">
                            Test Classes Created / Updated ({tr.testClassesCreatedOrUpdated.length})
                          </span>
                          <div className="gate-wp-files" style={{ marginTop: 4 }}>
                            {tr.testClassesCreatedOrUpdated.map((cls) => (
                              <span key={cls} className="file-tag">{cls}</span>
                            ))}
                          </div>
                        </div>
                      )}

                      {tr.acceptanceCriteriaCoverage && tr.acceptanceCriteriaCoverage.length > 0 && (
                        <div style={{ marginTop: 10 }}>
                          <span className="gate-artifact-label">
                            Acceptance Criteria Traceability ({tr.acceptanceCriteriaCoverage.length})
                          </span>
                          <div className="routing-table-wrap" style={{ marginTop: 4 }}>
                            <table className="routing-table">
                              <thead>
                                <tr>
                                  <th>Acceptance Criterion</th>
                                  <th>Status</th>
                                  <th>Covering Tests</th>
                                </tr>
                              </thead>
                              <tbody>
                                {tr.acceptanceCriteriaCoverage.map((ac, idx) => {
                                  const statusStr = String(ac.status);
                                  const statusCls =
                                    statusStr === 'covered'
                                      ? 'pill-completed'
                                      : statusStr === 'failed' || statusStr === 'missing'
                                        ? 'pill-failed'
                                        : 'pill-open';
                                  return (
                                    <tr key={idx}>
                                      <td>{ac.criterion}</td>
                                      <td>
                                        <span className={`pill ${statusCls}`}>{statusStr}</span>
                                      </td>
                                      <td>
                                        {ac.coveredByTests && ac.coveredByTests.length > 0 ? (
                                          <div className="gate-wp-files">
                                            {ac.coveredByTests.map((t) => (
                                              <span key={t} className="file-tag">{t}</span>
                                            ))}
                                          </div>
                                        ) : (
                                          <span style={{ color: 'var(--muted)' }}>&mdash;</span>
                                        )}
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      )}

                      {tr.defectsForDeveloper && tr.defectsForDeveloper.length > 0 && (
                        <div
                          style={{
                            marginTop: 10,
                            padding: '8px 10px',
                            borderRadius: 6,
                            border: '1px solid var(--danger, #ef4444)',
                            background: 'rgba(239, 68, 68, 0.06)',
                          }}
                        >
                          <span className="gate-artifact-label" style={{ color: 'var(--danger, #ef4444)' }}>
                            Defects for Developer ({tr.defectsForDeveloper.length})
                          </span>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }}>
                            {tr.defectsForDeveloper.map((d, idx) => (
                              <div key={idx} className="issue-row" style={{ fontSize: '0.82rem' }}>
                                <strong>
                                  <code>{d.filePath}</code>
                                  {d.testName ? ` (${d.testName})` : ''}
                                  {d.targetPackageId ? ` [${d.targetPackageId}]` : ''}
                                </strong>
                                : {d.reason}
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  ))}

                  {quarantinedFailures.length > 0 && (
                    <details
                      className="subcard"
                      open
                      style={{
                        marginBottom: 12,
                        borderLeft: '3px solid var(--warning, #f59e0b)',
                      }}
                      data-testid="quarantined-failures-section"
                    >
                      <summary
                        style={{
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          fontWeight: 600,
                          fontSize: '0.9rem',
                        }}
                      >
                        <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <AlertTriangle size={14} aria-hidden="true" />
                          <span>Quarantined Pre-Existing Org Failures ({quarantinedFailures.length})</span>
                        </span>
                        <span className="pill pill-open">Isolated</span>
                      </summary>
                      <p style={{ fontSize: '0.78rem', color: 'var(--muted)', margin: '6px 0 8px' }}>
                        These failures were verified as unrelated to the current diff or pre-existing on the base branch and were isolated from blocking this run.
                      </p>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        {quarantinedFailures.map((qf, idx) => (
                          <div
                            key={`${qf.identifier}-${idx}`}
                            className="issue-row"
                            style={{ fontSize: '0.82rem', padding: '8px 10px', border: '1px solid var(--border)', borderRadius: 6 }}
                          >
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 4 }}>
                              <span className="pill pill-open">{qf.category}</span>
                              <strong><code>{qf.testName || qf.identifier}</code></strong>
                              {qf.filePath && <span className="file-tag">{qf.filePath}</span>}
                              <span className="pill pill-open" style={{ marginLeft: 'auto' }}>
                                {qf.reason === 'pre_existing_on_base_branch' ? 'Pre-existing on base branch' : 'Unrelated to diff'}
                              </span>
                            </div>
                            <div style={{ color: 'var(--muted)' }}>{qf.message}</div>
                            {qf.evidence && (
                              <div style={{ fontSize: '0.76rem', color: 'var(--muted)', marginTop: 3 }}>
                                <strong>Evidence:</strong> {qf.evidence}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    </details>
                  )}
                </>
              )}
            </div>
          </div>
        )}

        {/* TAB: REVIEW & QUALITY */}
        {activeRunTab === 'review' && (
          <div id="tab-review" className="tab-panel active">
            <div id="reviewPanel">
              {!activeSpec?.reviewVerdict && qualityResults.length === 0 ? (
                <span className="empty-feed">Waiting for Critical Code Reviewer...</span>
              ) : (
                <>
                  {activeSpec?.reviewVerdict && (
                    <div className="subcard" style={{ marginBottom: 12 }}>
                      <h3>
                        Critical Code Review{' '}
                        <span className={`pill ${activeSpec.reviewVerdict.approved ? 'pill-completed' : 'pill-failed'}`}>
                          {activeSpec.reviewVerdict.approved ? 'APPROVED' : 'CHANGES REQUESTED'}
                        </span>
                      </h3>
                      <p style={{ fontSize: '0.84rem' }}>{activeSpec.reviewVerdict.summary}</p>

                      {(activeSpec.reviewVerdict.simplicityAssessment ||
                        activeSpec.reviewVerdict.securityAndBulkificationAssessment ||
                        activeSpec.reviewVerdict.testAndMockingAssessment) && (
                        <div
                          style={{
                            display: 'grid',
                            gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                            gap: 10,
                            margin: '10px 0 12px',
                          }}
                        >
                          {activeSpec.reviewVerdict.simplicityAssessment && (
                            <div style={{ padding: '8px 10px', border: '1px solid var(--border)', borderRadius: 6, fontSize: '0.8rem' }}>
                              <div style={{ fontWeight: 600, marginBottom: 4 }}>Simplicity Assessment</div>
                              <div style={{ color: 'var(--muted)' }}>{activeSpec.reviewVerdict.simplicityAssessment}</div>
                            </div>
                          )}
                          {activeSpec.reviewVerdict.securityAndBulkificationAssessment && (
                            <div style={{ padding: '8px 10px', border: '1px solid var(--border)', borderRadius: 6, fontSize: '0.8rem' }}>
                              <div style={{ fontWeight: 600, marginBottom: 4 }}>Security &amp; Bulkification</div>
                              <div style={{ color: 'var(--muted)' }}>{activeSpec.reviewVerdict.securityAndBulkificationAssessment}</div>
                            </div>
                          )}
                          {activeSpec.reviewVerdict.testAndMockingAssessment && (
                            <div style={{ padding: '8px 10px', border: '1px solid var(--border)', borderRadius: 6, fontSize: '0.8rem' }}>
                              <div style={{ fontWeight: 600, marginBottom: 4 }}>Test &amp; Mocking Assessment</div>
                              <div style={{ color: 'var(--muted)' }}>{activeSpec.reviewVerdict.testAndMockingAssessment}</div>
                            </div>
                          )}
                        </div>
                      )}

                      <div style={{ display: 'flex', gap: 6, margin: '8px 0' }}>
                        {(['all', 'critical', 'major', 'minor'] as const).map((sev) => (
                          <button
                            key={sev}
                            type="button"
                            className={`btn-secondary btn-xs${reviewFilter === sev ? ' active' : ''}`}
                            onClick={() => setReviewFilter(sev)}
                          >
                            {sev}
                          </button>
                        ))}
                      </div>
                      {reviewIssues
                        .filter((i) => reviewFilter === 'all' || i.severity === reviewFilter)
                        .map((i, idx) => (
                          <div key={idx} className="issue-row" style={{ marginBottom: 8 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 3 }}>
                              <span
                                className={`pill ${
                                  i.severity === 'critical'
                                    ? 'pill-failed'
                                    : i.severity === 'major'
                                      ? 'pill-open'
                                      : 'pill-completed'
                                }`}
                              >
                                {i.severity.toUpperCase()}
                              </span>
                              {i.ownerRole && (
                                <span className="pill pill-open" title="Responsible role">
                                  {i.ownerRole}
                                </span>
                              )}
                              {i.packageId && (
                                <code style={{ fontSize: '0.75rem', color: 'var(--muted)' }}>{i.packageId}</code>
                              )}
                              <strong><code>{i.filePath}</code></strong>
                            </div>
                            <div style={{ fontSize: '0.83rem' }}>{i.description}</div>
                            {i.recommendation && (
                              <div style={{ fontSize: '0.8rem', color: 'var(--muted)', marginTop: 4 }}>
                                <strong>Recommendation:</strong> {i.recommendation}
                              </div>
                            )}
                          </div>
                        ))}
                    </div>
                  )}

                  {qualityResults.length > 0 && (
                    <div className="subcard" data-testid="quality-results-section">
                      <h3 style={{ marginBottom: 8 }}>
                        Static Analysis &amp; Quality Gates ({qualityResults.length})
                      </h3>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        {qualityResults.map((qr) => {
                          const statusCls =
                            qr.status === 'passed'
                              ? 'pill-completed'
                              : qr.status === 'findings' || qr.status === 'error'
                                ? 'pill-failed'
                                : 'pill-open';
                          return (
                            <div
                              key={qr.id}
                              style={{
                                padding: '8px 10px',
                                border: '1px solid var(--border)',
                                borderRadius: 6,
                                fontSize: '0.82rem',
                              }}
                            >
                              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                  <strong>{qr.name}</strong>
                                  <code style={{ fontSize: '0.75rem', color: 'var(--muted)' }}>{qr.preset}</code>
                                </div>
                                <span className={`pill ${statusCls}`}>{qr.status.toUpperCase()}</span>
                              </div>
                              <div style={{ marginTop: 4, color: 'var(--muted)' }}>{qr.summary}</div>
                              {qr.details && (
                                <details style={{ marginTop: 6 }}>
                                  <summary style={{ cursor: 'pointer', fontSize: '0.76rem', color: 'var(--muted)' }}>
                                    View tool output
                                  </summary>
                                  <pre
                                    style={{
                                      marginTop: 4,
                                      whiteSpace: 'pre-wrap',
                                      fontSize: '0.75rem',
                                      maxHeight: 220,
                                      overflowY: 'auto',
                                    }}
                                  >
                                    {qr.details}
                                  </pre>
                                </details>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        )}

        {/* TAB: CONTEXT WINDOW */}
        {activeRunTab === 'context' && (() => {
          const effectiveUsage = usageSummary ?? activeSpec?.usageSummary ?? null;
          return (
          <div id="tab-context" className="tab-panel active">
            <div id="contextPanel">
              {(modelUsages.length > 0 || (effectiveUsage && effectiveUsage.totalCalls > 0)) && (
                <div className="subcard" style={{ marginBottom: 12 }} data-testid="routing-efficiency-panel">
                  <div className="context-card-head" style={{ marginBottom: 8 }}>
                    <h4 style={{ margin: 0 }}>Model Routing &amp; Token Efficiency</h4>
                    {effectiveUsage && (
                      <span className="context-pct-label">
                        {effectiveUsage.totalCacheReadTokens.toLocaleString()} cached tokens
                      </span>
                    )}
                  </div>
                  <div className="routing-table-wrap">
                    <table className="routing-table">
                      <thead>
                        <tr>
                          <th>Role</th>
                          <th>Model</th>
                          <th>Matched Rule</th>
                          <th>Input / Output</th>
                          <th>Cached</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(modelUsages.length > 0
                          ? modelUsages
                          : Object.values(effectiveUsage?.byAgent ?? {}).map((a): ModelUsageInfo => ({
                              role: a.role,
                              packageId: a.packageId,
                              tier: 'standard',
                              model: a.model ?? 'unknown',
                              timestamp: '',
                            }))
                        ).map((mu, idx) => {
                          const agentKey = mu.packageId ? `${mu.role}:${mu.packageId}` : mu.role;
                          const agentUsage = effectiveUsage?.byAgent?.[agentKey];
                          const dec = mu.routingDecision;
                          return (
                            <tr key={`${agentKey}-${idx}`}>
                              <td>
                                <strong>{mu.role}</strong>
                                {mu.packageId ? ` (${mu.packageId})` : ''}
                              </td>
                              <td>
                                <code>{dec?.selectedModel ?? mu.model}</code>
                                {dec?.fallbackUsed && (
                                  <span className="routing-ctx-badge" style={{ marginLeft: 4 }}>
                                    fallback
                                  </span>
                                )}
                              </td>
                              <td>
                                <code>{dec?.matchedRule ?? mu.tier}</code>
                                {dec && dec.attemptNumber > 1 ? ` (attempt ${dec.attemptNumber})` : ''}
                              </td>
                              <td>
                                {agentUsage
                                  ? `${agentUsage.inputTokens.toLocaleString()} / ${agentUsage.outputTokens.toLocaleString()}`
                                  : '—'}
                              </td>
                              <td>
                                {agentUsage ? agentUsage.cacheReadTokens.toLocaleString() : '—'}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {contextWindows.length === 0 ? (
                <span className="empty-feed">Context window telemetry will appear here once agents run.</span>
              ) : (
                contextWindows.map((cw) => {
                  const cardKey = `${cw.role}-${cw.packageId || ''}`;
                  const pct = cw.maxPromptTokens ? Math.min(100, (cw.totalTokens / cw.maxPromptTokens) * 100) : 0;
                  const level = pct >= 90 ? 'danger' : pct >= 75 ? 'warn' : 'ok';
                  const denom = cw.maxPromptTokens && cw.maxPromptTokens > 0 ? cw.maxPromptTokens : Math.max(1, cw.totalTokens);
                  const promptTotal = Math.max(1, cw.totalTokens);
                  const segs = [
                    { key: 'system', label: 'System Prompt', tokens: cw.segments.system, cls: 'seg-system' },
                    { key: 'tools', label: 'Tool Definitions', tokens: cw.segments.tools, cls: 'seg-tools' },
                    { key: 'user', label: 'User / Task', tokens: cw.segments.user, cls: 'seg-user' },
                    { key: 'assistant', label: 'Assistant', tokens: cw.segments.assistant, cls: 'seg-assistant' },
                    { key: 'toolResults', label: 'Tool Results', tokens: cw.segments.toolResults, cls: 'seg-tool-results' },
                  ];
                  const isCollapsed = Boolean(collapsedContextKeys[cardKey]);
                  const showAllTools = Boolean(showAllToolsKeys[cardKey]);
                  const toolItems = cw.details?.toolItems ?? [];
                  const visibleTools = showAllTools ? toolItems : toolItems.slice(0, 8);
                  const toolResultItems = cw.details?.toolResultItems ?? [];
                  const systemParts = cw.details?.systemParts ?? [];
                  const userParts = cw.details?.userParts ?? [];

                  return (
                    <div key={cardKey} className="subcard context-agent-card" data-testid={`context-card-${cw.role}`} style={{ marginBottom: 12 }}>
                      <div className="context-card-head">
                        <div className="context-card-title-group">
                          <h4 style={{ margin: 0 }}>
                            {cw.role}
                            {cw.packageId ? ` (${cw.packageId})` : ''}
                            {cw.model ? ` — ${cw.model}` : ''}
                          </h4>
                          <span className={`context-cal-badge ${cw.calibrated ? 'calibrated' : 'estimated'}`}>
                            {cw.calibrated ? 'Calibrated' : 'Estimated'}
                          </span>
                        </div>
                        <div className="context-card-right">
                          <span className="context-pct-label">
                            {cw.totalTokens.toLocaleString()}
                            {cw.maxPromptTokens ? ` / ${cw.maxPromptTokens.toLocaleString()} (${pct.toFixed(1)}%)` : ' tokens'}
                          </span>
                          <button
                            type="button"
                            className="btn-secondary btn-xs"
                            aria-expanded={!isCollapsed}
                            onClick={() =>
                              setCollapsedContextKeys((prev) => ({ ...prev, [cardKey]: !prev[cardKey] }))
                            }
                          >
                            {isCollapsed ? 'Details' : 'Hide'}
                          </button>
                        </div>
                      </div>

                      <div
                        className="context-stacked-track"
                        role="progressbar"
                        aria-valuenow={Math.round(pct)}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        title={`Total: ${cw.totalTokens.toLocaleString()} tokens`}
                      >
                        {segs.map((s) => {
                          if (s.tokens <= 0) return null;
                          const widthPct = Math.max(0.5, (s.tokens / denom) * 100);
                          const sharePct = ((s.tokens / promptTotal) * 100).toFixed(1);
                          return (
                            <div
                              key={s.key}
                              className={`context-stacked-seg ${s.cls}`}
                              style={{ width: `${Math.min(100, widthPct)}%` }}
                              title={`${s.label}: ${s.tokens.toLocaleString()} tokens (${sharePct}%)`}
                            />
                          );
                        })}
                        {cw.maxPromptTokens && pct >= 90 ? (
                          <span className={`context-level-dot level-${level}`} title={`${pct.toFixed(1)}% of context window`} />
                        ) : null}
                      </div>

                      <div className="context-segment-legend">
                        {segs.map((s) => {
                          const sharePct = ((s.tokens / promptTotal) * 100).toFixed(1);
                          return (
                            <span key={s.key} className={`context-seg-pill${s.tokens === 0 ? ' is-zero' : ''}`}>
                              <span className={`context-seg-dot ${s.cls}`} />
                              <span className="context-seg-name">{s.label}:</span>
                              <strong>{s.tokens.toLocaleString()}</strong>
                              <span className="context-seg-pct">({sharePct}%)</span>
                            </span>
                          );
                        })}
                      </div>

                      {!isCollapsed && cw.details && (
                        <div className="context-details-grid">
                          <div className="context-detail-box">
                            <div className="context-detail-box-head">
                              <span>System Prompt Breakdown</span>
                              <span>{cw.segments.system.toLocaleString()} tok</span>
                            </div>
                            {systemParts.length === 0 ? (
                              <span className="context-detail-empty">No system prompt sections</span>
                            ) : (
                              <div className="context-detail-list">
                                {systemParts.map((part) => {
                                  const partPct = ((part.tokens / promptTotal) * 100).toFixed(1);
                                  const barW = Math.min(100, (part.tokens / Math.max(1, cw.segments.system)) * 100);
                                  return (
                                    <div key={part.name} className="context-detail-row">
                                      <div className="context-detail-row-top">
                                        <span className="context-detail-name">{part.name}</span>
                                        <span className="context-detail-val">
                                          {part.tokens.toLocaleString()} <small>({partPct}%)</small>
                                        </span>
                                      </div>
                                      <div className="context-mini-track">
                                        <div className="context-mini-fill seg-system" style={{ width: `${barW}%` }} />
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>

                          <div className="context-detail-box">
                            <div className="context-detail-box-head">
                              <span>User / Task Breakdown</span>
                              <span>{cw.segments.user.toLocaleString()} tok</span>
                            </div>
                            {userParts.length === 0 ? (
                              <span className="context-detail-empty">No user prompt sections</span>
                            ) : (
                              <div className="context-detail-list">
                                {userParts.map((part) => {
                                  const partPct = ((part.tokens / promptTotal) * 100).toFixed(1);
                                  const barW = Math.min(100, (part.tokens / Math.max(1, cw.segments.user)) * 100);
                                  return (
                                    <div key={part.name} className="context-detail-row">
                                      <div className="context-detail-row-top">
                                        <span className="context-detail-name">{part.name}</span>
                                        <span className="context-detail-val">
                                          {part.tokens.toLocaleString()} <small>({partPct}%)</small>
                                        </span>
                                      </div>
                                      <div className="context-mini-track">
                                        <div className="context-mini-fill seg-user" style={{ width: `${barW}%` }} />
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>

                          <div className="context-detail-box">
                            <div className="context-detail-box-head">
                              <span>Tool Definitions ({toolItems.length})</span>
                              <span>{cw.segments.tools.toLocaleString()} tok</span>
                            </div>
                            {toolItems.length === 0 ? (
                              <span className="context-detail-empty">No tools attached</span>
                            ) : (
                              <div className="context-detail-list">
                                {visibleTools.map((tool) => {
                                  const toolPct = ((tool.tokens / promptTotal) * 100).toFixed(1);
                                  const barW = Math.min(100, (tool.tokens / Math.max(1, cw.segments.tools)) * 100);
                                  return (
                                    <div key={tool.name} className="context-detail-row">
                                      <div className="context-detail-row-top">
                                        <code className="context-detail-code" title={tool.name}>{tool.name}</code>
                                        <span className="context-detail-val">
                                          {tool.tokens.toLocaleString()} <small>({toolPct}%)</small>
                                        </span>
                                      </div>
                                      <div className="context-mini-track">
                                        <div className="context-mini-fill seg-tools" style={{ width: `${barW}%` }} />
                                      </div>
                                    </div>
                                  );
                                })}
                                {toolItems.length > 8 && (
                                  <button
                                    type="button"
                                    className="btn-secondary btn-xs"
                                    style={{ alignSelf: 'flex-start', marginTop: 4 }}
                                    onClick={() =>
                                      setShowAllToolsKeys((prev) => ({ ...prev, [cardKey]: !prev[cardKey] }))
                                    }
                                  >
                                    {showAllTools ? 'Show top 8 tools' : `Show all ${toolItems.length} tools`}
                                  </button>
                                )}
                              </div>
                            )}
                          </div>

                          <div className="context-detail-box context-detail-box-compact">
                            <div className="context-detail-box-head">
                              <span>Conversation &amp; Results</span>
                              <span>{(cw.segments.assistant + cw.segments.toolResults).toLocaleString()} tok</span>
                            </div>
                            <div className="context-msg-stats">
                              <span>System msgs: <strong>{cw.details.messageCounts.system}</strong></span>
                              <span>User msgs: <strong>{cw.details.messageCounts.user}</strong></span>
                              <span>Assistant msgs: <strong>{cw.details.messageCounts.assistant}</strong></span>
                              <span>Assistant: <strong>{cw.segments.assistant.toLocaleString()} tok</strong></span>
                              <span>Tool results: <strong>{cw.segments.toolResults.toLocaleString()} tok</strong></span>
                            </div>
                            {toolResultItems.length > 0 && (
                              <div className="context-detail-list" style={{ marginTop: 6 }}>
                                {toolResultItems.map((res) => {
                                  const resPct = ((res.tokens / promptTotal) * 100).toFixed(1);
                                  const barW = Math.min(100, (res.tokens / Math.max(1, cw.segments.toolResults)) * 100);
                                  return (
                                    <div key={res.name} className="context-detail-row">
                                      <div className="context-detail-row-top">
                                        <code className="context-detail-code" title={res.name}>{res.name}</code>
                                        <span className="context-detail-val">
                                          {res.tokens.toLocaleString()} <small>({resPct}%)</small>
                                        </span>
                                      </div>
                                      <div className="context-mini-track">
                                        <div className="context-mini-fill seg-tool-results" style={{ width: `${barW}%` }} />
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
          );
        })()}

      </div>
    </section>
  );
};
