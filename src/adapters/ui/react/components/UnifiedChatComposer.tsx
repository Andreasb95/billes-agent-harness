import React, { useEffect, useRef, useState } from 'react';
import { fetchFromHost } from '../transport';
import {
  Activity,
  Bot,
  Database,
  FileCode2,
  FileJson,
  FileSpreadsheet,
  FileText,
  GitBranch,
  Paperclip,
  Plug,
  Send,
  Settings,
  Slash,
  X,
  Zap,
} from 'lucide-react';
import { AttachedFileItem, ProviderModelOption } from '../types';
import { formatTokenCount, SessionChatUsage } from '../chatHygiene';

export interface SlashCommandOption {
  command: string;
  description: string;
  template: string;
  category?: 'core' | 'provider' | 'skill';
}

export const DEFAULT_SLASH_COMMANDS: SlashCommandOption[] = [
  { command: '/plan', description: 'Create a step-by-step implementation plan before editing', template: '/plan ', category: 'core' },
  { command: '/explain', description: 'Explain code, architecture, or #file', template: '/explain ', category: 'core' },
  { command: '/fix', description: 'Diagnose and fix a bug or failing test', template: '/fix ', category: 'core' },
  { command: '/test', description: 'Write or review unit tests', template: '/test ', category: 'core' },
  { command: '/review', description: 'Critical code review of #file or #git-diff', template: '/review ', category: 'core' },
  { command: '/mcp', description: 'Inspect or invoke connected MCP tools', template: '/mcp ', category: 'core' },
  { command: '/compact', description: 'Summarize & compact chat history to save context', template: '/compact', category: 'core' },
  { command: '/clear', description: 'Clear chat conversation', template: '/clear', category: 'core' },
  { command: '/help', description: 'Show available slash commands and # mentions', template: '/help', category: 'core' },
];

export const SALESFORCE_SLASH_COMMANDS: SlashCommandOption[] = [
  { command: '/soql', description: 'Generate or run a SOQL query against the target org', template: '/soql ', category: 'core' },
  { command: '/describe', description: 'Describe a Salesforce SObject schema & fields', template: '/describe ', category: 'core' },
  { command: '/logs', description: 'Inspect recent Apex debug logs from the target org', template: '/logs ', category: 'core' },
];

interface ContextSuggestion {
  tag: string;
  label: string;
  hint: string;
  kind: 'builtin' | 'file';
}

const BUILTIN_CONTEXT_ITEMS: ContextSuggestion[] = [
  { tag: 'git-diff', label: '#git-diff', hint: 'Current git status & diff', kind: 'builtin' },
  { tag: 'mcp', label: '#mcp', hint: 'Connected MCP servers & tools', kind: 'builtin' },
  { tag: 'config', label: '#config', hint: 'Harness config & capabilities', kind: 'builtin' },
];

const SALESFORCE_CONTEXT_ITEMS: ContextSuggestion[] = [
  { tag: 'org-limits', label: '#org-limits', hint: 'Salesforce org API & governor limits', kind: 'builtin' },
  { tag: 'apex-logs', label: '#apex-logs', hint: 'Recent Apex debug logs', kind: 'builtin' },
  { tag: 'sobject:', label: '#sobject:', hint: 'Describe SObject schema (e.g. #sobject:Account)', kind: 'builtin' },
];

export interface UnifiedChatComposerProps {
  inputId?: string;
  sendBtnId?: string;
  placeholder?: string;
  disabled?: boolean;
  sending?: boolean;
  activeProvider?: string;
  salesforceEnabled?: boolean;
  availableModels?: ProviderModelOption[];
  selectedModel?: string;
  onSelectModel?: (model: string) => void;
  selectedAgent?: string;
  onSelectAgent?: (agent: string) => void;
  showAgentSelector?: boolean;
  showModelSelector?: boolean;
  slashCommands?: SlashCommandOption[];
  sessionUsage?: SessionChatUsage;
  onSlashSpecial?: (command: '/clear' | '/help' | '/compact') => void;
  onNotify: (msg: string, variant?: 'info' | 'success' | 'error') => void;
  onSubmit: (payload: {
    text: string;
    attachedFiles: AttachedFileItem[];
    contextTags: string[];
  }) => void;
}

export const UnifiedChatComposer: React.FC<UnifiedChatComposerProps> = ({
  inputId,
  sendBtnId,
  placeholder = 'Ask anything... (/ for commands, # for files, drop files here)',
  disabled = false,
  sending = false,
  activeProvider = 'copilot',
  salesforceEnabled = true,
  availableModels = [],
  selectedModel = '',
  onSelectModel,
  selectedAgent = '',
  onSelectAgent,
  showAgentSelector = true,
  showModelSelector = true,
  slashCommands,
  sessionUsage,
  onSlashSpecial,
  onNotify,
  onSubmit,
}) => {
  const [text, setText] = useState('');
  const [attachedFiles, setAttachedFiles] = useState<AttachedFileItem[]>([]);
  const [contextTags, setContextTags] = useState<string[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [agentMenuOpen, setAgentMenuOpen] = useState(false);
  const [fetchedCommands, setFetchedCommands] = useState<SlashCommandOption[]>(DEFAULT_SLASH_COMMANDS);

  // Autocomplete popover state ('/' or '#')
  const [triggerType, setTriggerType] = useState<'/' | '#' | null>(null);
  const [triggerQuery, setTriggerQuery] = useState('');
  const [triggerStartIdx, setTriggerStartIdx] = useState(-1);
  const [activeIdx, setActiveIdx] = useState(0);
  const [fileSuggestions, setFileSuggestions] = useState<string[]>([]);

  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (slashCommands) return;
    let cancelled = false;
    void fetchFromHost<{ commands?: SlashCommandOption[] }>(`/api/chat/commands?provider=${encodeURIComponent(activeProvider)}`)
      .then((data) => {
        if (!cancelled && data && Array.isArray(data.commands) && data.commands.length > 0) {
          setFetchedCommands(data.commands);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeProvider, slashCommands]);

  const baseSlashCommands = slashCommands ?? fetchedCommands;
  const effectiveSlashCommands = salesforceEnabled
    ? [
        ...baseSlashCommands,
        ...SALESFORCE_SLASH_COMMANDS.filter(
          (sfCmd) => !baseSlashCommands.some((c) => c.command.toLowerCase() === sfCmd.command.toLowerCase())
        ),
      ]
    : baseSlashCommands;

  const effectiveBuiltinContextItems = salesforceEnabled
    ? [...BUILTIN_CONTEXT_ITEMS, ...SALESFORCE_CONTEXT_ITEMS]
    : BUILTIN_CONTEXT_ITEMS;

  useEffect(() => {
    if (triggerType !== '#') return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void fetchFromHost<{ files?: string[] }>(`/api/chat/files?q=${encodeURIComponent(triggerQuery)}`)
        .then((data) => {
          if (!cancelled && data && Array.isArray(data.files)) {
            setFileSuggestions(data.files);
          }
        })
        .catch(() => {});
    }, 120);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [triggerType, triggerQuery]);

  const slashItems =
    triggerType === '/'
      ? effectiveSlashCommands
          .filter(
            (c) =>
              c.command.toLowerCase().includes(triggerQuery.toLowerCase()) ||
              c.description.toLowerCase().includes(triggerQuery.toLowerCase())
          )
          .slice(0, 12)
      : [];

  const hashItems: ContextSuggestion[] =
    triggerType === '#'
      ? [
          ...effectiveBuiltinContextItems.filter(
            (b) =>
              b.tag.toLowerCase().includes(triggerQuery.toLowerCase()) ||
              b.hint.toLowerCase().includes(triggerQuery.toLowerCase())
          ),
          ...fileSuggestions.map(
            (f): ContextSuggestion => ({
              tag: f,
              label: `#${f}`,
              hint: 'Workspace file',
              kind: 'file',
            })
          ),
        ].slice(0, 12)
      : [];

  const updateAutocompleteFromInput = (val: string, cursorPos: number) => {
    const beforeCursor = val.slice(0, cursorPos);
    const match = beforeCursor.match(/(?:^|\s)([/#])([^\s]*)$/);
    if (!match) {
      setTriggerType(null);
      setTriggerQuery('');
      setTriggerStartIdx(-1);
      return;
    }
    const symbol = match[1] as '/' | '#';
    const query = match[2] || '';
    const startIdx = beforeCursor.lastIndexOf(symbol);
    setTriggerType(symbol);
    setTriggerQuery(query);
    setTriggerStartIdx(startIdx);
    setActiveIdx(0);
  };

  const handleAddFiles = async (fileList: FileList | null) => {
    if (!fileList || disabled) return;
    const next: AttachedFileItem[] = [...attachedFiles];
    for (const f of Array.from(fileList)) {
      if (f.size > 2 * 1024 * 1024) {
        onNotify(`File "${f.name}" exceeds 2 MB limit.`, 'error');
        continue;
      }
      const content = await f.text();
      if (!next.some((x) => x.name === f.name)) {
        next.push({ name: f.name, content });
      }
    }
    setAttachedFiles(next);
  };

  const getFileIcon = (name: string) => {
    const ext = name.split('.').pop()?.toLowerCase();
    if (ext === 'json') return <FileJson size={12} strokeWidth={2} aria-hidden="true" />;
    if (ext === 'csv' || ext === 'tsv') return <FileSpreadsheet size={12} strokeWidth={2} aria-hidden="true" />;
    if (ext === 'xml') return <FileCode2 size={12} strokeWidth={2} aria-hidden="true" />;
    return <FileText size={12} strokeWidth={2} aria-hidden="true" />;
  };

  const applySlashSelection = (item: SlashCommandOption) => {
    if (item.command === '/clear' || item.command === '/help' || item.command === '/compact') {
      onSlashSpecial?.(item.command);
      setText('');
      if (item.command === '/clear') {
        setAttachedFiles([]);
        setContextTags([]);
      }
      setTriggerType(null);
      return;
    }
    const before = text.slice(0, triggerStartIdx);
    const after = text.slice(triggerStartIdx + 1 + triggerQuery.length);
    setText(`${before}${item.template}${after.trimStart()}`);
    setTriggerType(null);
    inputRef.current?.focus();
  };

  const applyHashSelection = (item: ContextSuggestion) => {
    const before = text.slice(0, triggerStartIdx);
    const after = text.slice(triggerStartIdx + 1 + triggerQuery.length);
    const trailingSpace = item.tag.endsWith(':') ? '' : ' ';
    setText(`${before}#${item.tag}${trailingSpace}${after.trimStart()}`);
    setContextTags((prev) => (prev.includes(item.tag) ? prev : [...prev, item.tag]));
    setTriggerType(null);
    inputRef.current?.focus();
  };

  const commitSubmit = () => {
    if (disabled || sending) return;
    const trimmed = text.trim();
    if (!trimmed && attachedFiles.length === 0) {
      inputRef.current?.focus();
      return;
    }
    if (trimmed === '/clear' || trimmed === '/help' || trimmed === '/compact') {
      onSlashSpecial?.(trimmed);
      setText('');
      if (trimmed === '/clear') {
        setAttachedFiles([]);
        setContextTags([]);
      }
      setTriggerType(null);
      return;
    }
    onSubmit({
      text: trimmed,
      attachedFiles,
      contextTags,
    });
    setText('');
    setAttachedFiles([]);
    setTriggerType(null);
    if (inputRef.current) {
      inputRef.current.style.height = 'auto';
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const activeListLen = triggerType === '/' ? slashItems.length : triggerType === '#' ? hashItems.length : 0;
    if (triggerType && activeListLen > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIdx((i) => (i + 1) % activeListLen);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIdx((i) => (i - 1 + activeListLen) % activeListLen);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        if (triggerType === '/') {
          applySlashSelection(slashItems[activeIdx] || slashItems[0]);
        } else {
          applyHashSelection(hashItems[activeIdx] || hashItems[0]);
        }
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setTriggerType(null);
        return;
      }
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      commitSubmit();
    }
  };

  return (
    <div
      className={`floating-chat-composer-wrap${dragOver ? ' drag-over' : ''}`}
      onDragOver={(e) => {
        if (disabled) return;
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        if (disabled) return;
        e.preventDefault();
        setDragOver(false);
        void handleAddFiles(e.dataTransfer?.files ?? null);
      }}
    >
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".csv,.json,.txt,.md,.xml,.tsv,.ts,.tsx,.js,.jsx,.cls,.trigger,.html,.css,.yml,.yaml"
        className="sr-only"
        onChange={(e) => {
          void handleAddFiles(e.target.files);
          e.target.value = '';
        }}
      />

      {triggerType === '/' && slashItems.length > 0 && (
        <div className="floating-chat-autocomplete" role="listbox" aria-label="Slash commands">
          {slashItems.map((item, idx) => (
            <button
              key={item.command}
              type="button"
              className={`floating-ac-item${idx === activeIdx ? ' active' : ''}`}
              onMouseDown={(e) => {
                e.preventDefault();
                applySlashSelection(item);
              }}
            >
              <span className="floating-ac-left">
                <Slash size={12} aria-hidden="true" />
                <code>{item.command}</code>
              </span>
              <span className="floating-ac-hint">{item.description}</span>
            </button>
          ))}
        </div>
      )}

      {triggerType === '#' && hashItems.length > 0 && (
        <div className="floating-chat-autocomplete" role="listbox" aria-label="Context mentions">
          {hashItems.map((item, idx) => (
            <button
              key={item.tag}
              type="button"
              className={`floating-ac-item${idx === activeIdx ? ' active' : ''}`}
              onMouseDown={(e) => {
                e.preventDefault();
                applyHashSelection(item);
              }}
            >
              <span className="floating-ac-left">
                {item.tag === 'git-diff' ? (
                  <GitBranch size={12} aria-hidden="true" />
                ) : item.tag === 'mcp' ? (
                  <Plug size={12} aria-hidden="true" />
                ) : item.tag === 'config' ? (
                  <Settings size={12} aria-hidden="true" />
                ) : item.tag === 'org-limits' || item.tag === 'apex-logs' ? (
                  <Activity size={12} aria-hidden="true" />
                ) : item.tag === 'sobject:' ? (
                  <Database size={12} aria-hidden="true" />
                ) : (
                  <FileCode2 size={12} aria-hidden="true" />
                )}
                <code>{item.label}</code>
              </span>
              <span className="floating-ac-hint">{item.hint}</span>
            </button>
          ))}
        </div>
      )}

      {(attachedFiles.length > 0 || contextTags.length > 0) && (
        <div className="floating-chat-context-bar">
          {attachedFiles.map((f) => (
            <span key={f.name} className="floating-ctx-chip is-file">
              {getFileIcon(f.name)}
              <span>{f.name}</span>
              <span style={{ color: 'var(--text-muted)', fontSize: '0.66rem' }}>
                {Math.max(1, Math.round(f.content.length / 1024))}KB
              </span>
              <button
                type="button"
                aria-label={`Remove ${f.name}`}
                onClick={() => setAttachedFiles((prev) => prev.filter((x) => x.name !== f.name))}
              >
                <X size={10} />
              </button>
            </span>
          ))}
          {contextTags.map((tag) => (
            <span key={tag} className="floating-ctx-chip">
              <code>#{tag}</code>
              <button
                type="button"
                aria-label={`Remove #${tag}`}
                onClick={() => setContextTags((prev) => prev.filter((t) => t !== tag))}
              >
                <X size={10} />
              </button>
            </span>
          ))}
        </div>
      )}

      <div className="floating-chat-input-row">
        <textarea
          ref={inputRef}
          id={inputId}
          rows={2}
          disabled={disabled}
          placeholder={placeholder}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            e.target.style.height = 'auto';
            e.target.style.height = `${Math.min(e.target.scrollHeight, 140)}px`;
            updateAutocompleteFromInput(e.target.value, e.target.selectionStart ?? e.target.value.length);
          }}
          onKeyDown={handleKeyDown}
        />
        <button
          type="button"
          id={sendBtnId}
          className="btn-primary btn-sm floating-chat-send-btn"
          disabled={disabled || sending || (!text.trim() && attachedFiles.length === 0)}
          onClick={commitSubmit}
          title="Send (Enter)"
        >
          <Send size={14} strokeWidth={2} aria-hidden="true" />
        </button>
      </div>

      <div className="floating-chat-footer-bar">
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', minWidth: 0, flex: 1, position: 'relative' }}>
          <button
            type="button"
            className="floating-agent-icon-btn"
            disabled={disabled}
            onClick={() => fileInputRef.current?.click()}
            title="Attach files (or drag & drop)"
            aria-label="Attach files"
          >
            <Paperclip size={14} strokeWidth={2} aria-hidden="true" />
          </button>

          {showAgentSelector && onSelectAgent && (
            <>
              <button
                type="button"
                id="floatingChatAgentBtn"
                className={`floating-agent-icon-btn${selectedAgent ? ' active' : ''}`}
                onClick={() => setAgentMenuOpen((v) => !v)}
                title={selectedAgent ? `Agent: ${selectedAgent}` : 'Select agent role (none)'}
                aria-label="Select agent role"
                aria-expanded={agentMenuOpen}
              >
                <Bot size={14} strokeWidth={2} aria-hidden="true" />
                {selectedAgent && <span className="floating-agent-dot" aria-hidden="true" />}
              </button>
              {agentMenuOpen && (
                <div className="floating-agent-popover" role="menu" aria-label="Select agent role">
                  {[
                    { id: '', label: 'No specific agent' },
                    { id: 'business-developer', label: 'Business Developer' },
                    { id: 'architect', label: 'Solution Architect' },
                    { id: 'developer', label: 'Developer' },
                    { id: 'tester', label: 'Tester' },
                    { id: 'reviewer', label: 'Critical Reviewer' },
                    ...(salesforceEnabled ? [{ id: 'deploy-manager', label: 'Deploy Manager' }] : []),
                  ].map((opt) => (
                    <button
                      key={opt.id || 'none'}
                      type="button"
                      role="menuitemradio"
                      aria-checked={selectedAgent === opt.id}
                      className={`floating-ac-item${selectedAgent === opt.id ? ' active' : ''}`}
                      onClick={() => {
                        onSelectAgent(opt.id);
                        setAgentMenuOpen(false);
                      }}
                    >
                      <span>{opt.label}</span>
                    </button>
                  ))}
                </div>
              )}
            </>
          )}

          {showModelSelector && onSelectModel && (
            <select
              aria-label="Chat model"
              className="floating-chat-model-select"
              value={selectedModel}
              onChange={(e) => onSelectModel(e.target.value)}
            >
              <option value="">Default ({activeProvider})</option>
              {availableModels.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {sessionUsage && (
            <div className="floating-usage-wrap">
              <button
                type="button"
                className="floating-agent-icon-btn"
                aria-label={`Session usage: ${formatTokenCount(sessionUsage.inputTokens + sessionUsage.outputTokens)} tokens, ${sessionUsage.aiCredits.toFixed(4)} AI credits`}
              >
                <Zap size={13} strokeWidth={2} aria-hidden="true" />
              </button>
              <div className="floating-usage-popover" role="tooltip">
                <div className="floating-usage-title">Session Usage ({sessionUsage.turns} {sessionUsage.turns === 1 ? 'turn' : 'turns'})</div>
                <div className="floating-usage-row">
                  <span>Total tokens</span>
                  <strong>{formatTokenCount(sessionUsage.inputTokens + sessionUsage.outputTokens)}</strong>
                </div>
                <div className="floating-usage-row">
                  <span>Input / Cached</span>
                  <span>{formatTokenCount(sessionUsage.inputTokens)} / {formatTokenCount(sessionUsage.cacheReadTokens)}</span>
                </div>
                <div className="floating-usage-row">
                  <span>Output</span>
                  <span>{formatTokenCount(sessionUsage.outputTokens)}</span>
                </div>
                <div className="floating-usage-row">
                  <span>AI Credits</span>
                  <strong>{sessionUsage.aiCredits.toFixed(4)}</strong>
                </div>
              </div>
            </div>
          )}
          <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
            Enter · Shift+Enter
          </span>
        </div>
      </div>
    </div>
  );
};
