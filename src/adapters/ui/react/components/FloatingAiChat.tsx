import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Maximize2,
  Minimize2,
  Paperclip,
  Sparkles,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import { AttachedFileItem, ProviderModelOption } from '../types';
import {
  accumulateSessionChatUsage,
  EMPTY_SESSION_CHAT_USAGE,
  evaluateChatContextHygiene,
  SessionChatUsage,
} from '../chatHygiene';
import { MarkdownView } from './MarkdownView';
import {
  DEFAULT_SLASH_COMMANDS,
  SlashCommandOption,
  UnifiedChatComposer,
} from './UnifiedChatComposer';

interface FloatingAiChatProps {
  activeProvider: string;
  salesforceEnabled?: boolean;
  modelOverride?: string;
  availableModels: ProviderModelOption[];
  onNotify: (message: string, variant?: 'info' | 'success' | 'error') => void;
}

interface ChatMessageItem {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  model?: string;
  attachedFileNames?: string[];
  toolsUsed?: Array<{ name: string; ok: boolean }>;
}

export const FloatingAiChat: React.FC<FloatingAiChatProps> = ({
  activeProvider,
  salesforceEnabled = true,
  modelOverride,
  availableModels,
  onNotify,
}) => {
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [mode, setMode] = useState<'ask' | 'agent'>('agent');
  const [selectedAgent, setSelectedAgent] = useState('');
  const [selectedModel, setSelectedModel] = useState(modelOverride || '');
  const [messages, setMessages] = useState<ChatMessageItem[]>([]);
  const [sending, setSending] = useState(false);
  const [hygieneBannerDismissed, setHygieneBannerDismissed] = useState(false);
  const [sessionUsage, setSessionUsage] = useState<SessionChatUsage>(EMPTY_SESSION_CHAT_USAGE);
  const [slashCommands, setSlashCommands] = useState<SlashCommandOption[]>(DEFAULT_SLASH_COMMANDS);

  const hygiene = useMemo(() => evaluateChatContextHygiene(messages), [messages]);

  const listEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setSelectedModel(modelOverride || '');
  }, [modelOverride]);

  useEffect(() => {
    if (open) {
      listEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, open, sending]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void fetch(`/api/chat/commands?provider=${encodeURIComponent(activeProvider)}`)
      .then((r) => r.json())
      .then((data: { commands?: SlashCommandOption[] }) => {
        if (!cancelled && Array.isArray(data.commands) && data.commands.length > 0) {
          setSlashCommands(data.commands);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, activeProvider]);

  const handleSlashSpecial = async (command: '/clear' | '/help' | '/compact') => {
    if (command === '/clear') {
      setMessages([]);
      setHygieneBannerDismissed(false);
      setSessionUsage(EMPTY_SESSION_CHAT_USAGE);
      return;
    }
    if (command === '/compact') {
      if (messages.length < 2 || sending) {
        onNotify('Nothing to compact yet.', 'info');
        return;
      }
      setSending(true);
      try {
        const res = await fetch('/api/chat/compact', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            messages: messages.map((m) => ({ role: m.role, content: m.content })),
            modelOverride: selectedModel || undefined,
          }),
        });
        const data = (await res.json()) as { summary?: string; error?: string };
        if (!res.ok) {
          throw new Error(data.error || 'Failed to compact conversation');
        }
        setMessages([
          {
            id: `compact-${Date.now()}`,
            role: 'assistant',
            content: `**Conversation Compacted (${messages.length} messages summarized):**\n\n${data.summary || ''}`,
          },
        ]);
        setHygieneBannerDismissed(false);
        onNotify('Chat history compacted.', 'success');
      } catch (err: unknown) {
        onNotify(err instanceof Error ? err.message : 'Compact failed', 'error');
      } finally {
        setSending(false);
      }
      return;
    }
    setMessages((prev) => [
      ...prev,
      {
        id: `help-${Date.now()}`,
        role: 'assistant',
        content:
          '**Available Slash Commands:**\n- `/plan` — Create a step-by-step implementation plan before editing\n- `/explain` — Explain code, architecture, or `#file`\n- `/fix` — Diagnose and fix a bug or failing test\n- `/test` — Write or review unit tests\n- `/review` — Critical code review of `#file` or `#git-diff`\n- `/mcp` — Inspect or invoke connected MCP tools\n- `/compact` — Summarize & compact chat history to save context\n- `/skill:<name>` — Load and apply a workspace skill\n- `/clear` — Clear conversation\n\n**Files & Context (`#`):**\nAttach files via drag & drop or the paperclip button, or type `#` to attach workspace files, `#git-diff`, `#mcp`, or `#config`.',
      },
    ]);
  };

  const handleSend = async (payload: {
    text: string;
    attachedFiles: AttachedFileItem[];
    contextTags: string[];
  }) => {
    if (sending) return;
    const raw = payload.text.trim();
    if (!raw && payload.attachedFiles.length === 0) return;

    const userMsg: ChatMessageItem = {
      id: `u-${Date.now()}`,
      role: 'user',
      content: raw || '(Attached files)',
      attachedFileNames: payload.attachedFiles.map((f) => f.name),
    };
    const nextHistory = [...messages, userMsg];
    setMessages(nextHistory);
    setSending(true);

    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: nextHistory.map((m) => ({ role: m.role, content: m.content })),
          mode,
          agentRole: selectedAgent || undefined,
          modelOverride: selectedModel || undefined,
          contextTags: payload.contextTags,
          attachedFiles: payload.attachedFiles,
        }),
      });
      const data = (await res.json()) as {
        reply?: string;
        model?: string;
        toolsUsed?: Array<{ name: string; ok: boolean }>;
        usage?: Partial<Omit<SessionChatUsage, 'turns'>>;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || 'Chat request failed');
      }
      if (data.usage) {
        setSessionUsage((prev) => accumulateSessionChatUsage(prev, data.usage));
      }
      setMessages((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          role: 'assistant',
          content: data.reply || '(No response)',
          model: data.model,
          toolsUsed: data.toolsUsed,
        },
      ]);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to send chat message';
      onNotify(msg, 'error');
      setMessages((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          role: 'assistant',
          content: `**Error:** ${msg}`,
        },
      ]);
    } finally {
      setSending(false);
    }
  };

  if (!open) {
    return (
      <button
        type="button"
        id="floatingAiChatFab"
        className="floating-chat-fab"
        onClick={() => setOpen(true)}
        title="Open AI Chat (/ commands, # context & file attachments)"
      >
        <Sparkles size={17} strokeWidth={2} aria-hidden="true" />
        <span>AI Chat</span>
      </button>
    );
  }

  return (
    <section
      id="floatingAiChatPanel"
      className={`floating-chat-panel${expanded ? ' expanded' : ''}`}
      aria-label="General AI Chat"
    >
      <header className="floating-chat-header">
        <div className="floating-chat-title-wrap">
          <Sparkles size={16} strokeWidth={2} aria-hidden="true" />
          <span className="floating-chat-title">AI Chat</span>
          <span className="pill pill-open" style={{ fontSize: '0.66rem', margin: 0 }}>
            {activeProvider}
          </span>
        </div>
        <div className="floating-chat-header-actions">
          <button
            type="button"
            className={`floating-mode-pill${mode === 'ask' ? ' active' : ''}`}
            onClick={() => setMode('ask')}
            title="Read-only inspection + MCP tools"
          >
            Ask
          </button>
          <button
            type="button"
            className={`floating-mode-pill${mode === 'agent' ? ' active' : ''}`}
            onClick={() => setMode('agent')}
            title="Can read, edit files & run MCP tools"
          >
            Agent
          </button>
          <button
            type="button"
            className="icon-btn"
            title="Clear chat (start a new conversation)"
            onClick={() => {
              setMessages([]);
              setHygieneBannerDismissed(false);
              setSessionUsage(EMPTY_SESSION_CHAT_USAGE);
            }}
          >
            <Trash2 size={14} strokeWidth={1.9} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="icon-btn"
            title={expanded ? 'Compact size' : 'Expand size'}
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>
          <button
            type="button"
            className="icon-btn"
            title="Minimize chat"
            onClick={() => setOpen(false)}
          >
            <X size={15} />
          </button>
        </div>
      </header>

      <div className="floating-chat-messages">
        {messages.length === 0 ? (
          <div className="floating-chat-empty">
            <p style={{ margin: '0 0 10px', fontWeight: 600 }}>
              Quick AI Assistant &amp; Workspace Test
            </p>
            <p style={{ margin: '0 0 12px', fontSize: '0.78rem', color: 'var(--text-muted)' }}>
              Type <code>/</code> for commands, <code>#</code> for files &amp; context, or attach files via drag &amp; drop.
            </p>
            <p style={{ margin: '0 0 12px', fontSize: '0.74rem', color: 'var(--text-muted)' }}>
              Continue this thread while iterating on the same task; use <code>/compact</code> or start a new chat (<code>/clear</code>) when switching tasks to reduce AI credit usage.
            </p>
            <div className="floating-chat-starters">
              <button
                type="button"
                className="mcp-seg-pill"
                onClick={() => void handleSend({ text: '/explain #git-diff', attachedFiles: [], contextTags: ['git-diff'] })}
              >
                /explain #git-diff
              </button>
              <button
                type="button"
                className="mcp-seg-pill"
                onClick={() => void handleSend({ text: '/mcp List available MCP tools and how to use them', attachedFiles: [], contextTags: ['mcp'] })}
              >
                /mcp tools
              </button>
              <button
                type="button"
                className="mcp-seg-pill"
                onClick={() => void handleSend({ text: '/plan ', attachedFiles: [], contextTags: [] })}
              >
                /plan
              </button>
            </div>
          </div>
        ) : (
          messages.map((m) => (
            <div key={m.id} className={`floating-chat-msg is-${m.role}`}>
              <div className="floating-chat-msg-meta">
                <span>{m.role === 'user' ? 'You' : m.model || 'Assistant'}</span>
              </div>
              {m.attachedFileNames && m.attachedFileNames.length > 0 && (
                <div className="floating-chat-tools">
                  {m.attachedFileNames.map((fn) => (
                    <span key={fn} className="floating-tool-pill">
                      <Paperclip size={10} aria-hidden="true" />
                      <span>{fn}</span>
                    </span>
                  ))}
                </div>
              )}
              {m.toolsUsed && m.toolsUsed.length > 0 && (
                <div className="floating-chat-tools">
                  {m.toolsUsed.map((t, idx) => (
                    <span key={`${t.name}-${idx}`} className="floating-tool-pill">
                      <Wrench size={10} aria-hidden="true" />
                      <span>{t.name}</span>
                    </span>
                  ))}
                </div>
              )}
              <div className="floating-chat-msg-body">
                {m.role === 'assistant' ? (
                  <MarkdownView content={m.content} />
                ) : (
                  <div style={{ whiteSpace: 'pre-wrap' }}>{m.content}</div>
                )}
              </div>
            </div>
          ))
        )}
        {sending && (
          <div className="floating-chat-msg is-assistant">
            <div className="floating-chat-msg-body" style={{ color: 'var(--text-muted)', fontSize: '0.8rem' }}>
              Thinking &amp; running tools...
            </div>
          </div>
        )}
        <div ref={listEndRef} />
      </div>

      {hygiene.shouldSuggestReset && !hygieneBannerDismissed && (
        <div className="floating-chat-hygiene-banner" role="status">
          <div className="floating-chat-hygiene-text">
            <AlertTriangle size={13} strokeWidth={2} aria-hidden="true" style={{ flexShrink: 0 }} />
            <span>
              Long thread ({hygiene.messageCount} msgs · ~{Math.max(1, Math.round(hygiene.estimatedChars / 1000))}k chars). Each prompt re-processes earlier context, increasing AI credit usage.
            </span>
          </div>
          <div className="floating-chat-hygiene-actions">
            <button
              type="button"
              className="mcp-seg-pill"
              disabled={sending}
              onClick={() => void handleSlashSpecial('/compact')}
              title="Summarize history and continue this task"
            >
              Compact
            </button>
            <button
              type="button"
              className="mcp-seg-pill"
              disabled={sending}
              onClick={() => void handleSlashSpecial('/clear')}
              title="Start a fresh conversation for a new task"
            >
              New chat
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={() => setHygieneBannerDismissed(true)}
              aria-label="Dismiss context length tip"
              title="Dismiss"
            >
              <X size={12} />
            </button>
          </div>
        </div>
      )}

      <UnifiedChatComposer
        inputId="floatingAiChatInput"
        sendBtnId="floatingAiChatSendBtn"
        sending={sending}
        activeProvider={activeProvider}
        salesforceEnabled={salesforceEnabled}
        availableModels={availableModels}
        selectedModel={selectedModel}
        onSelectModel={setSelectedModel}
        selectedAgent={selectedAgent}
        onSelectAgent={setSelectedAgent}
        slashCommands={slashCommands}
        sessionUsage={sessionUsage}
        onSlashSpecial={handleSlashSpecial}
        onNotify={onNotify}
        onSubmit={(p) => void handleSend(p)}
      />
    </section>
  );
};
