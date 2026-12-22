import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUp,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  FileCode2,
  FileJson,
  FileSpreadsheet,
  FileText,
  Loader2,
  Paperclip,
  Play,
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

interface RunViewProps {
  activeRunTab: RunTabKey;
  activeRunFlowMode: FlowMode;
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

const STEPS: { label: string; tab: RunTabKey }[] = [
  { label: 'Business Dev', tab: 'overview' },
  { label: 'Architect', tab: 'overview' },
  { label: 'Sandbox Sync', tab: 'tools' },
  { label: 'Developer', tab: 'dag' },
  { label: 'Tester', tab: 'tests' },
  { label: 'Reviewer', tab: 'review' },
  { label: 'Deploy', tab: 'feed' },
];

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
  const [feedKind, setFeedKind] = useState<'all' | 'milestones' | 'tools' | 'errors'>('all');
  const [feedSearch, setFeedSearch] = useState('');
  const [feedRole, setFeedRole] = useState('all');
  const [autoScroll, setAutoScroll] = useState(true);
  const [expandTools, setExpandTools] = useState(false);
  const [chatText, setChatText] = useState('');
  const [chatFiles, setChatFiles] = useState<AttachedFileItem[]>([]);
  const [chatDragOver, setChatDragOver] = useState(false);
  const [copiedTurnIdx, setCopiedTurnIdx] = useState<number | null>(null);
  const [reviewFilter, setReviewFilter] = useState<'all' | 'critical' | 'major' | 'minor'>('all');
  const [selectedDagPkgId, setSelectedDagPkgId] = useState<string | null>(null);

  const feedRef = useRef<HTMLDivElement>(null);
  const streamRef = useRef<HTMLDivElement>(null);
  const chatInputRef = useRef<HTMLTextAreaElement>(null);
  const chatFileInputRef = useRef<HTMLInputElement>(null);

  const isChatMode =
    activeRunFlowMode === 'system-design' ||
    activeRunFlowMode === 'build-on-the-go' ||
    Boolean(activeGate?.isInteractiveChat);
  const isWaitingChat = Boolean(isChatMode && activeGate?.isInteractiveChat && activeGate.kind === 'review');

  const handleContainerScroll = (el: HTMLDivElement | null) => {
    if (!el) {
      return;
    }
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distanceFromBottom > 48 && autoScroll) {
      setAutoScroll(false);
    } else if (distanceFromBottom <= 16 && !autoScroll) {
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
      feedRef.current.scrollTop = feedRef.current.scrollHeight;
    }
  }, [rawFeed, autoScroll]);

  useEffect(() => {
    if (autoScroll && streamRef.current) {
      streamRef.current.scrollTop = streamRef.current.scrollHeight;
    }
  }, [agentActivities.length, autoScroll]);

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

  const errorCount = agentActivities.filter((a) => a.status === 'error').length;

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
  const reviewIssues = activeSpec?.reviewVerdict?.issues || [];
  const hasNoActiveRun = !isRunning && !activeSpec && !rawFeed.trim() && agentActivities.length === 0;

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
          {STEPS.map((step, idx) => {
            const cls =
              idx < stageIndex ? 'step done' : idx === stageIndex ? 'step active' : 'step';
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

        {(usageSummary && usageSummary.totalCalls > 0) || contextWindows.length > 0 ? (() => {
          const latestCtx = contextWindows.length > 0 ? contextWindows[contextWindows.length - 1] : undefined;
          const ctxPct = latestCtx && latestCtx.maxPromptTokens
            ? Math.min(100, Math.round((latestCtx.totalTokens / latestCtx.maxPromptTokens) * 100))
            : 0;
          return (
            <div id="usageBar" className="run-telemetry-strip">
              <div className="telemetry-metric">
                <span className="telemetry-label">AI Credits</span>
                <span className="telemetry-value">
                  {usageSummary ? usageSummary.totalAiCredits.toFixed(4) : '0.0000'}
                  {usageSummary?.maxCreditsPerRun !== undefined ? ` / ${usageSummary.maxCreditsPerRun}` : ''}
                </span>
              </div>
              <div className="telemetry-metric">
                <span className="telemetry-label">Tokens (In / Out)</span>
                <span className="telemetry-value">
                  {usageSummary
                    ? `${usageSummary.totalInputTokens.toLocaleString()} / ${usageSummary.totalOutputTokens.toLocaleString()}`
                    : '0 / 0'}
                </span>
              </div>
              <div className="telemetry-metric">
                <span className="telemetry-label">Tool Calls</span>
                <span className="telemetry-value">{toolActivities.length}</span>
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
                        <option value="deploy-manager">Deploy Manager</option>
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
                        filteredActivities.map((a) => (
                          <div key={a.id} className={`activity-row status-${a.status || 'done'}`}>
                            <span className={`activity-badge role-${a.role}`}>{a.role}</span>
                            <span className="activity-title">{a.title}</span>
                            {a.detail && (expandTools || a.kind !== 'tool') && (
                              <span className="activity-detail">{a.detail}</span>
                            )}
                            {a.durationMs !== undefined && <span className="activity-dur">{a.durationMs}ms</span>}
                          </div>
                        ))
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
                        if (feedRef.current) feedRef.current.scrollTop = feedRef.current.scrollHeight;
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

                      {toolActivities.length > 0 && (
                        <details className="chat-tools-accordion">
                          <summary className="chat-tools-summary">
                            <span className="chat-tools-summary-left">
                              <Wrench size={13} strokeWidth={2} aria-hidden="true" />
                              <span>
                                {toolActivities.some((t) => t.status === 'running')
                                  ? `Running ${toolActivities[toolActivities.length - 1].toolName}...`
                                  : `Used ${toolActivities.length} tool${toolActivities.length === 1 ? '' : 's'}`}
                              </span>
                            </span>
                            <ChevronDown size={14} className="chat-tools-chevron" aria-hidden="true" />
                          </summary>
                          <div className="chat-tools-list">
                            {toolActivities.slice(-15).map((t) => (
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

                    <div
                      className={`chat-composer-box${chatDragOver ? ' drag-over' : ''}`}
                      onDragOver={(e) => {
                        if (!isWaitingChat) {
                          return;
                        }
                        e.preventDefault();
                        setChatDragOver(true);
                      }}
                      onDragLeave={() => setChatDragOver(false)}
                      onDrop={(e) => {
                        if (!isWaitingChat) {
                          return;
                        }
                        e.preventDefault();
                        setChatDragOver(false);
                        void handleAddChatFiles(e.dataTransfer?.files ?? null);
                      }}
                    >
                      <input
                        ref={chatFileInputRef}
                        type="file"
                        multiple
                        accept=".csv,.json,.txt,.md,.xml,.tsv"
                        className="sr-only"
                        onChange={(e) => {
                          void handleAddChatFiles(e.target.files);
                          e.target.value = '';
                        }}
                      />
                      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
                        {chatFiles.length > 0 && (
                          <div className="chat-files-bar">
                            {chatFiles.map((f) => (
                              <span key={f.name} className="attached-file-pill">
                                <span className="attached-file-icon">{getChatFileIcon(f.name)}</span>
                                <span className="attached-file-name">{f.name}</span>
                                <span className="attached-file-size">{Math.max(1, Math.round(f.content.length / 1024))} KB</span>
                                <button
                                  type="button"
                                  className="sandbox-chip-remove"
                                  aria-label={`Remove ${f.name}`}
                                  onClick={() => setChatFiles((prev) => prev.filter((x) => x.name !== f.name))}
                                >
                                  <X size={11} strokeWidth={2.2} aria-hidden="true" />
                                </button>
                              </span>
                            ))}
                          </div>
                        )}
                        <textarea
                          ref={chatInputRef}
                          id="chatInput"
                          rows={1}
                          placeholder={isWaitingChat ? 'Ask a follow-up, drop files, or give feedback...' : 'Waiting for agent response...'}
                          disabled={!isWaitingChat}
                          value={chatText}
                          onChange={(e) => {
                            setChatText(e.target.value);
                            e.target.style.height = 'auto';
                            e.target.style.height = `${Math.min(e.target.scrollHeight, 160)}px`;
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && !e.shiftKey) {
                              e.preventDefault();
                              submitChat();
                              if (chatInputRef.current) chatInputRef.current.style.height = 'auto';
                            }
                          }}
                        />
                      </div>
                      <button
                        id="chatAttachBtn"
                        className="icon-btn chat-attach-btn"
                        type="button"
                        disabled={!isWaitingChat}
                        title="Attach reference files"
                        aria-label="Attach reference files"
                        onClick={() => chatFileInputRef.current?.click()}
                      >
                        <Paperclip size={16} strokeWidth={2} aria-hidden="true" />
                      </button>
                      <button
                        id="chatSendBtn"
                        className="chat-send-circle"
                        type="button"
                        disabled={!isWaitingChat || (!chatText.trim() && chatFiles.length === 0)}
                        title="Send message (Enter)"
                        aria-label="Send message"
                        onClick={() => {
                          submitChat();
                          if (chatInputRef.current) chatInputRef.current.style.height = 'auto';
                        }}
                      >
                        <ArrowUp size={16} strokeWidth={2.4} aria-hidden="true" />
                      </button>
                    </div>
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
              {(() => {
                const activeRoles = ROLE_META.filter(
                  (r) => toolActivities.some((t) => t.role === r.id) || modelUsages.some((m) => m.role === r.id)
                );
                const idleRoles = ROLE_META.filter((r) => !activeRoles.some((a) => a.id === r.id));

                if (activeRoles.length === 0) {
                  return (
                    <div className="empty-state-box" style={{ padding: '36px 20px' }}>
                      <div className="empty-state-title">No Tool Calls Yet</div>
                      <div className="empty-state-desc">
                        Tool calls and model usage per agent role will appear here as the workflow runs.
                      </div>
                    </div>
                  );
                }

                return (
                  <>
                    <div className="role-grid">
                      {activeRoles.map((roleInfo) => {
                        const items = toolActivities.filter((t) => t.role === roleInfo.id);
                        const isRoleRunning = items.some((t) => t.status === 'running');
                        const roleModels = modelUsages.filter((m) => m.role === roleInfo.id);
                        return (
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
                        );
                      })}
                    </div>
                    {!isChatMode && idleRoles.length > 0 && (
                      <div className="role-idle-strip">
                        <span className="role-idle-label">Idle agents:</span>
                        {idleRoles.map((r) => (
                          <span key={r.id} className="role-idle-chip">{r.label}</span>
                        ))}
                      </div>
                    )}
                  </>
                );
              })()}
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
                    {activeSpec.flowMode === 'system-design' ? 'System Design — Architect Chat' : 'Build on the Go — Prototype'}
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
                      </>
                    ) : (
                      <p className="empty-feed">Waiting for Solution Architect...</p>
                    )}
                  </div>
                </div>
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
              {testReports.length === 0 ? (
                <span className="empty-feed">No test execution results yet.</span>
              ) : (
                testReports.map((tr) => (
                  <div key={tr.packageId} className="subcard" style={{ marginBottom: 10 }}>
                    <h4>
                      {tr.packageId}{' '}
                      <span className={`pill ${tr.passed ? 'pill-completed' : 'pill-failed'}`}>
                        {tr.passed ? 'PASSED' : 'FAILED'}
                      </span>
                    </h4>
                    <p style={{ fontSize: '0.84rem' }}>{tr.testsSummary}</p>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {/* TAB: REVIEW & QUALITY */}
        {activeRunTab === 'review' && (
          <div id="tab-review" className="tab-panel active">
            <div id="reviewPanel">
              {!activeSpec?.reviewVerdict ? (
                <span className="empty-feed">Waiting for Critical Code Reviewer...</span>
              ) : (
                <div className="subcard">
                  <h3>
                    Critical Code Review{' '}
                    <span className={`pill ${activeSpec.reviewVerdict.approved ? 'pill-completed' : 'pill-failed'}`}>
                      {activeSpec.reviewVerdict.approved ? 'APPROVED' : 'CHANGES REQUESTED'}
                    </span>
                  </h3>
                  <p style={{ fontSize: '0.84rem' }}>{activeSpec.reviewVerdict.summary}</p>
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
                      <div key={idx} className="issue-row">
                        <strong>[{i.severity.toUpperCase()}] {i.filePath}</strong>: {i.description}
                      </div>
                    ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB: CONTEXT WINDOW */}
        {activeRunTab === 'context' && (
          <div id="tab-context" className="tab-panel active">
            <div id="contextPanel">
              {(modelUsages.length > 0 || (usageSummary && usageSummary.totalCalls > 0)) && (
                <div className="subcard" style={{ marginBottom: 12 }} data-testid="routing-efficiency-panel">
                  <div className="context-card-head" style={{ marginBottom: 8 }}>
                    <h4 style={{ margin: 0 }}>Model Routing &amp; Token Efficiency</h4>
                    {usageSummary && (
                      <span className="context-pct-label">
                        {usageSummary.totalCacheReadTokens.toLocaleString()} cached tokens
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
                          : Object.values(usageSummary?.byAgent ?? {}).map((a): ModelUsageInfo => ({
                              role: a.role,
                              packageId: a.packageId,
                              tier: 'standard',
                              model: a.model ?? 'unknown',
                              timestamp: '',
                            }))
                        ).map((mu, idx) => {
                          const agentKey = mu.packageId ? `${mu.role}:${mu.packageId}` : mu.role;
                          const agentUsage = usageSummary?.byAgent?.[agentKey];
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
                  const pct = cw.maxPromptTokens ? Math.min(100, (cw.totalTokens / cw.maxPromptTokens) * 100) : 0;
                  const level = pct >= 90 ? 'danger' : pct >= 75 ? 'warn' : 'ok';
                  return (
                    <div key={`${cw.role}-${cw.packageId || ''}`} className="subcard" style={{ marginBottom: 10 }}>
                      <div className="context-card-head">
                        <h4 style={{ margin: 0 }}>{cw.role}{cw.packageId ? ` (${cw.packageId})` : ''} &mdash; {cw.model}</h4>
                        <span className="context-pct-label">{pct.toFixed(1)}%</span>
                      </div>
                      <div className="context-progress-track" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
                        <div className={`context-progress-fill level-${level}`} style={{ width: `${pct}%` }} />
                      </div>
                      <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', margin: '6px 0 0' }}>
                        {cw.totalTokens.toLocaleString()} / {(cw.maxPromptTokens ?? 0).toLocaleString()} tokens
                      </p>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}

      </div>
    </section>
  );
};
