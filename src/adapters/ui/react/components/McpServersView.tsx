import React, { useCallback, useEffect, useState } from 'react';
import { fetchFromHost } from '../transport';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Plug,
  Plus,
  RefreshCw,
  Sparkles,
  Terminal,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import { McpServerConfigItem, SddRole } from '../types';
import { Select } from './Select';
import { ToggleSwitch } from './ToggleSwitch';

interface McpServersViewProps {
  onNotify: (message: string, variant?: 'info' | 'success' | 'error') => void;
  onServerCountChange?: (count: number) => void;
}

const ALL_SDD_ROLES: Array<{ id: SddRole; label: string }> = [
  { id: 'business-developer', label: 'Business Dev' },
  { id: 'architect', label: 'Architect' },
  { id: 'developer', label: 'Developer' },
  { id: 'tester', label: 'Tester' },
  { id: 'reviewer', label: 'Reviewer' },
  { id: 'deploy-manager', label: 'Deploy Mgr' },
];

interface McpPresetTemplate {
  id: string;
  label: string;
  name: string;
  transport: 'stdio' | 'http';
  target: string;
  args: string;
  pairs: Array<{ key: string; value: string }>;
}

const MCP_PRESETS: McpPresetTemplate[] = [
  {
    id: 'salesforce-dx',
    label: 'Salesforce DX MCP',
    name: 'salesforce',
    transport: 'stdio',
    target: 'npx',
    args: '-y @salesforce/mcp --orgs DEFAULT_TARGET_ORG --toolsets all',
    pairs: [],
  },
  {
    id: 'github',
    label: 'GitHub MCP',
    name: 'github',
    transport: 'stdio',
    target: 'npx',
    args: '-y @modelcontextprotocol/server-github',
    pairs: [{ key: 'GITHUB_PERSONAL_ACCESS_TOKEN', value: '${env:GITHUB_TOKEN}' }],
  },
  {
    id: 'linear',
    label: 'Linear MCP',
    name: 'linear',
    transport: 'http',
    target: 'https://mcp.linear.app/mcp',
    args: '',
    pairs: [{ key: 'Authorization', value: 'Bearer ${env:LINEAR_API_KEY}' }],
  },
];

interface TestResultState {
  testing?: boolean;
  ok?: boolean;
  toolCount?: number;
  tools?: string[];
  error?: string;
}

type SecretSourceKind = 'env' | '1password' | 'literal';

interface OnePasswordSecretRefItem {
  envVar: string;
  ref: string;
}

interface McpSecretPairEditorProps {
  transport: 'stdio' | 'http';
  entries: Array<[string, string]>;
  onePasswordSecrets: OnePasswordSecretRefItem[];
  onAdd: (key: string, value: string) => void;
  onRemove: (key: string) => void;
  addLabel?: string;
}

function describeSecretSource(
  val: string,
  onePasswordSecrets: OnePasswordSecretRefItem[]
): { badge: string; display: string } {
  const m = val.match(/\$\{env:([A-Za-z0-9_]+)\}/);
  if (m) {
    const varName = m[1];
    const opMatch = onePasswordSecrets.find((s) => s.envVar === varName);
    return {
      badge: opMatch ? '1Password' : 'Env (.env)',
      display: val,
    };
  }
  return { badge: 'Direct', display: '••••••••' };
}

const McpSecretPairEditor: React.FC<McpSecretPairEditorProps> = ({
  transport,
  entries,
  onePasswordSecrets,
  onAdd,
  onRemove,
  addLabel = 'Add',
}) => {
  const [keyInput, setKeyInput] = useState('');
  const [source, setSource] = useState<SecretSourceKind>(
    onePasswordSecrets.length > 0 ? '1password' : 'env'
  );
  const [valueInput, setValueInput] = useState(
    onePasswordSecrets.length > 0 ? onePasswordSecrets[0].envVar : ''
  );
  const [bearerPrefix, setBearerPrefix] = useState(transport === 'http');

  useEffect(() => {
    setBearerPrefix(transport === 'http');
  }, [transport]);

  const handleSourceChange = (next: string) => {
    const kind: SecretSourceKind =
      next === '1password' || next === 'literal' ? next : 'env';
    setSource(kind);
    if (kind === '1password' && onePasswordSecrets.length > 0) {
      setValueInput(onePasswordSecrets[0].envVar);
    } else {
      setValueInput('');
    }
  };

  const handleCommit = () => {
    const k = keyInput.trim();
    const rawVal = valueInput.trim();
    if (!k || !rawVal) return;

    let formatted = rawVal;
    if (source === 'env' || source === '1password') {
      const cleanVar = rawVal.replace(/^\$\{env:/, '').replace(/\}$/, '').trim();
      const expr = `\${env:${cleanVar}}`;
      formatted = transport === 'http' && bearerPrefix ? `Bearer ${expr}` : expr;
    }

    onAdd(k, formatted);
    setKeyInput('');
    setValueInput(source === '1password' && onePasswordSecrets.length > 0 ? onePasswordSecrets[0].envVar : '');
  };

  return (
    <div className="mcp-secrets-section">
      <div className="mcp-secrets-header-row">
        <span className="mcp-secrets-heading">
          {transport === 'http' ? 'HTTP Headers & Secrets' : 'Environment Variables & Secrets'}
        </span>
        {transport === 'http' && source !== 'literal' && (
          <button
            type="button"
            className={`mcp-bearer-toggle${bearerPrefix ? ' active' : ''}`}
            onClick={() => setBearerPrefix((v) => !v)}
            title='Prefix value with "Bearer "'
          >
            {bearerPrefix && <Check size={12} strokeWidth={2.3} aria-hidden="true" />}
            <span>Prefix: Bearer</span>
          </button>
        )}
      </div>

      {entries.length > 0 && (
        <div className="mcp-secrets-list">
          {entries.map(([k, v]) => {
            const info = describeSecretSource(v, onePasswordSecrets);
            const badgeClass =
              info.badge === '1Password' ? 'is-1p' : info.badge === 'Direct' ? 'is-direct' : 'is-env';
            return (
              <div key={k} className="mcp-secret-entry">
                <div className="mcp-secret-entry-left">
                  <code className="mcp-secret-key">{k}</code>
                  <span className={`mcp-source-badge ${badgeClass}`}>{info.badge}</span>
                </div>
                <div className="mcp-secret-entry-right">
                  <code className="mcp-secret-val">{info.display}</code>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={`Remove ${k}`}
                    onClick={() => onRemove(k)}
                  >
                    <X size={13} strokeWidth={2} aria-hidden="true" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div className="mcp-secret-builder-grid">
        <label className="mcp-field-col mcp-col-target">
          <span className="mcp-field-label">1. Target Header / Var</span>
          <input
            type="text"
            placeholder={transport === 'http' ? 'Authorization' : 'GITHUB_TOKEN'}
            value={keyInput}
            onChange={(e) => setKeyInput(e.target.value)}
          />
        </label>

        <label className="mcp-field-col mcp-col-source">
          <span className="mcp-field-label">2. Secret Source</span>
          <Select
            value={source}
            onValueChange={handleSourceChange}
            options={[
              { value: '1password', label: '1Password' },
              { value: 'env', label: 'Env / .env' },
              { value: 'literal', label: 'Direct value' },
            ]}
          />
        </label>

        <div className="mcp-field-col mcp-col-value">
          <span className="mcp-field-label">3. Secret / Value</span>
          {source === '1password' && onePasswordSecrets.length > 0 ? (
            <Select
              value={valueInput}
              onValueChange={setValueInput}
              options={onePasswordSecrets.map((s) => ({
                value: s.envVar,
                label: `${s.envVar} (${s.ref})`,
              }))}
            />
          ) : (
            <input
              type={source === 'literal' ? 'password' : 'text'}
              placeholder={
                source === '1password'
                  ? 'e.g. MCP_TOKEN (Settings → 1Password)'
                  : source === 'env'
                    ? 'e.g. LINEAR_API_KEY'
                    : 'Paste value...'
              }
              value={valueInput}
              onChange={(e) => setValueInput(e.target.value)}
            />
          )}
        </div>

        <div className="mcp-field-col mcp-col-action">
          <button
            type="button"
            className="btn-secondary btn-sm btn-with-icon mcp-add-secret-btn"
            disabled={!keyInput.trim() || !valueInput.trim()}
            onClick={handleCommit}
          >
            <Plus size={13} strokeWidth={2.2} aria-hidden="true" />
            <span>{addLabel}</span>
          </button>
        </div>
      </div>

      {source === '1password' && onePasswordSecrets.length === 0 && (
        <div className="mcp-secret-hint">
          No 1Password secrets mapped yet — configure them under <strong>Settings &rarr; 1Password</strong>, or switch Source to <code>Env / .env</code>.
        </div>
      )}
    </div>
  );
};

export const McpServersView: React.FC<McpServersViewProps> = ({
  onNotify,
  onServerCountChange,
}) => {
  const [servers, setServers] = useState<McpServerConfigItem[]>([]);
  const [onePasswordSecrets, setOnePasswordSecrets] = useState<OnePasswordSecretRefItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [testResults, setTestResults] = useState<Record<string, TestResultState>>({});
  const [testingAll, setTestingAll] = useState(false);
  const [testAllSummary, setTestAllSummary] = useState<{ passed: number; failed: number; total: number } | null>(null);
  const [showAddForm, setShowAddForm] = useState(false);

  // Add server form state
  const [newName, setNewName] = useState('');
  const [newTransport, setNewTransport] = useState<'stdio' | 'http'>('stdio');
  const [newTarget, setNewTarget] = useState('');
  const [newArgs, setNewArgs] = useState('');
  const [newPairs, setNewPairs] = useState<Array<{ key: string; value: string }>>([]);
  const [savingNew, setSavingNew] = useState(false);

  const loadServers = useCallback(async () => {
    setLoading(true);
    try {
      const [data, cfgData] = await Promise.all([
        fetchFromHost<{ servers?: McpServerConfigItem[]; error?: string }>('/api/mcp'),
        fetchFromHost<{ config?: { onePassword?: { secrets?: OnePasswordSecretRefItem[] } } }>('/api/config').catch(
          () => null
        ),
      ]);
      const list = data?.servers || [];
      setServers(list);
      onServerCountChange?.(list.filter((s) => !s.disabled).length);

      if (cfgData) {
        setOnePasswordSecrets(cfgData.config?.onePassword?.secrets || []);
      }
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Failed to load MCP servers', 'error');
    } finally {
      setLoading(false);
    }
  }, [onNotify, onServerCountChange]);

  useEffect(() => {
    void loadServers();
  }, [loadServers]);

  const upsertServer = async (entry: McpServerConfigItem, successMsg?: string) => {
    try {
      const data = await fetchFromHost<{ servers?: McpServerConfigItem[]; error?: string }>('/api/mcp', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(entry),
      });
      const list = data?.servers || [];
      setServers(list);
      onServerCountChange?.(list.filter((s) => !s.disabled).length);
      if (successMsg) {
        onNotify(successMsg, 'success');
      }
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Failed to update MCP server', 'error');
    }
  };

  const handleAddServer = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newName.trim();
    const target = newTarget.trim();
    if (!name || !target) {
      onNotify('Server name and command/URL are required.', 'error');
      return;
    }
    setSavingNew(true);
    try {
      const parsedArgs = newArgs
        .split(/\s+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const pairRecord: Record<string, string> = {};
      for (const p of newPairs) {
        if (p.key.trim()) {
          pairRecord[p.key.trim()] = p.value;
        }
      }
      const entry: McpServerConfigItem =
        newTransport === 'http'
          ? {
              name,
              transport: 'http',
              url: target,
              ...(Object.keys(pairRecord).length > 0 ? { headers: pairRecord } : {}),
              toolPermissions: 'auto-allow',
            }
          : {
              name,
              transport: 'stdio',
              command: target,
              args: parsedArgs,
              ...(Object.keys(pairRecord).length > 0 ? { env: pairRecord } : {}),
              toolPermissions: 'auto-allow',
            };

      await upsertServer(entry, `Registered MCP server "${name}" in .mcp.json`);
      setNewName('');
      setNewTarget('');
      setNewArgs('');
      setNewPairs([]);
      setShowAddForm(false);
      setExpanded((prev) => ({ ...prev, [name]: true }));
    } finally {
      setSavingNew(false);
    }
  };

  const handleDeleteServer = async (name: string) => {
    try {
      const data = await fetchFromHost<{ servers?: McpServerConfigItem[]; error?: string }>(
        `/api/mcp?name=${encodeURIComponent(name)}`,
        { method: 'DELETE' }
      );
      const list = data?.servers || [];
      setServers(list);
      onServerCountChange?.(list.filter((s) => !s.disabled).length);
      onNotify(`Removed MCP server "${name}"`, 'success');
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Failed to remove MCP server', 'error');
    }
  };

  const handleTestConnection = async (server: McpServerConfigItem) => {
    setTestResults((prev) => ({ ...prev, [server.name]: { testing: true } }));
    try {
      const data = await fetchFromHost<{ ok?: boolean; toolCount?: number; tools?: string[]; error?: string }>(
        '/api/mcp/test',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(server),
        }
      );
      setTestResults((prev) => ({
        ...prev,
        [server.name]: {
          testing: false,
          ok: Boolean(data?.ok),
          toolCount: data?.toolCount ?? 0,
          tools: data?.tools ?? [],
          error: data?.error,
        },
      }));
      if (data?.ok) {
        onNotify(`Connected to "${server.name}" (${data.toolCount ?? 0} tools)`, 'success');
      } else {
        onNotify(data?.error || `Connection test failed for "${server.name}"`, 'error');
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Connection test failed';
      setTestResults((prev) => ({ ...prev, [server.name]: { testing: false, ok: false, error: msg } }));
      onNotify(msg, 'error');
    }
  };

  const applyPreset = (preset: McpPresetTemplate) => {
    setNewName(preset.name);
    setNewTransport(preset.transport);
    setNewTarget(preset.target);
    setNewArgs(preset.args);
    setNewPairs(preset.pairs.map((p) => ({ ...p })));
  };

  const handleTestAll = async () => {
    const enabledServers = servers.filter((s) => !s.disabled);
    if (enabledServers.length === 0) {
      onNotify('No enabled MCP servers to test.', 'info');
      return;
    }
    setTestingAll(true);
    setTestAllSummary(null);
    setTestResults((prev) => {
      const next = { ...prev };
      for (const s of enabledServers) {
        next[s.name] = { testing: true };
      }
      return next;
    });

    try {
      const settled = await Promise.allSettled(
        enabledServers.map(async (server) => {
          const data = await fetchFromHost<{ ok?: boolean; toolCount?: number; tools?: string[]; error?: string }>(
            '/api/mcp/test',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(server),
            }
          );
          return { server, data };
        })
      );

      let passed = 0;
      let failed = 0;
      const updates: Record<string, TestResultState> = {};

      settled.forEach((outcome, idx) => {
        const srv = enabledServers[idx];
        if (outcome.status === 'fulfilled' && outcome.value.data?.ok) {
          passed++;
          updates[srv.name] = {
            testing: false,
            ok: true,
            toolCount: outcome.value.data.toolCount ?? 0,
            tools: outcome.value.data.tools ?? [],
          };
        } else {
          failed++;
          const errMsg =
            outcome.status === 'rejected'
              ? outcome.reason instanceof Error
                ? outcome.reason.message
                : 'Connection test failed'
              : outcome.value.data?.error || 'Connection test failed';
          updates[srv.name] = {
            testing: false,
            ok: false,
            error: errMsg,
          };
        }
      });

      setTestResults((prev) => ({ ...prev, ...updates }));
      setTestAllSummary({ passed, failed, total: enabledServers.length });
      onNotify(
        failed === 0
          ? `All ${passed} enabled MCP server(s) connected.`
          : `MCP Test All: ${passed} passed, ${failed} failed.`,
        failed === 0 ? 'success' : 'error'
      );
    } finally {
      setTestingAll(false);
    }
  };

  const connectedCount = servers.filter((s) => !s.disabled).length;
  const pausedCount = servers.filter((s) => s.disabled).length;
  const exposedToolsCount = Object.values(testResults).reduce(
    (sum, r) => sum + (r.ok ? (r.toolCount ?? 0) : 0),
    0
  );

  return (
    <div className="view-shell">
      <div className="card">
        <div className="card-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <h2 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
              <Plug size={18} strokeWidth={1.9} aria-hidden="true" />
              <span>MCP Servers</span>
            </h2>
            <p className="mcp-summary-line" style={{ margin: '4px 0 0', fontSize: '0.82rem', color: 'var(--text-muted)' }}>
              {connectedCount} enabled · {exposedToolsCount} tools verified · {pausedCount} paused (configured via <code>.mcp.json</code>)
            </p>
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            {testAllSummary && (
              <span
                className={`pill ${testAllSummary.failed === 0 ? 'pill-completed' : 'pill-failed'}`}
                style={{ fontSize: '0.72rem', margin: 0 }}
                role="status"
              >
                {testAllSummary.passed}/{testAllSummary.total} passed
                {testAllSummary.failed > 0 ? ` · ${testAllSummary.failed} failed` : ''}
              </span>
            )}
            <button
              type="button"
              id="testAllMcpBtn"
              className="btn-secondary btn-sm btn-with-icon"
              onClick={() => void handleTestAll()}
              disabled={loading || testingAll || connectedCount === 0}
              title="Test all enabled MCP servers in parallel"
            >
              <Zap size={13} strokeWidth={2} aria-hidden="true" />
              <span>{testingAll ? 'Testing All...' : 'Test All'}</span>
            </button>
            <button
              type="button"
              className="btn-secondary btn-sm btn-with-icon"
              onClick={() => void loadServers()}
              disabled={loading}
            >
              <RefreshCw size={13} strokeWidth={2} aria-hidden="true" />
              <span>Refresh</span>
            </button>
            <button
              type="button"
              id="addMcpServerBtn"
              className="btn-primary btn-sm btn-with-icon"
              onClick={() => setShowAddForm((v) => !v)}
            >
              {showAddForm ? <X size={14} strokeWidth={2} aria-hidden="true" /> : <Plus size={14} strokeWidth={2} aria-hidden="true" />}
              <span>{showAddForm ? 'Cancel' : 'Add Server'}</span>
            </button>
          </div>
        </div>

        {showAddForm && (
          <form className="subcard mcp-add-form" onSubmit={(e) => void handleAddServer(e)}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', marginBottom: 10 }}>
              <div className="mcp-add-title" style={{ margin: 0 }}>Register MCP Server</div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <Sparkles size={12} strokeWidth={2} aria-hidden="true" />
                  <span>Presets:</span>
                </span>
                {MCP_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    className="btn-secondary btn-xs"
                    onClick={() => applyPreset(preset)}
                    title={`Pre-fill ${preset.label} configuration`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="mcp-add-grid">
              <div>
                <label htmlFor="mcpNewNameInput">Name</label>
                <input
                  id="mcpNewNameInput"
                  type="text"
                  placeholder="e.g. salesforce-ai-atlas"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="mcpNewTransportSelect">Transport</label>
                <Select
                  id="mcpNewTransportSelect"
                  value={newTransport}
                  onValueChange={(v) => setNewTransport(v === 'http' ? 'http' : 'stdio')}
                  options={[
                    { value: 'stdio', label: 'stdio (local command)' },
                    { value: 'http', label: 'http / sse (streamable HTTP)' },
                  ]}
                />
              </div>
              <div>
                <label htmlFor="mcpNewTargetInput">
                  {newTransport === 'http' ? 'Server URL' : 'Command'}
                </label>
                <input
                  id="mcpNewTargetInput"
                  type="text"
                  placeholder={newTransport === 'http' ? 'https://mcp.example.com/mcp' : 'npx'}
                  value={newTarget}
                  onChange={(e) => setNewTarget(e.target.value)}
                />
              </div>
            </div>
            {newTransport === 'stdio' && (
              <div style={{ marginTop: 10 }}>
                <label htmlFor="mcpNewArgsInput">Arguments (space-separated)</label>
                <input
                  id="mcpNewArgsInput"
                  type="text"
                  placeholder="e.g. -y @salesforce/mcp --orgs DEFAULT_TARGET_ORG"
                  value={newArgs}
                  onChange={(e) => setNewArgs(e.target.value)}
                />
              </div>
            )}
            <div className="mcp-add-divider">
              <McpSecretPairEditor
                transport={newTransport}
                entries={newPairs.map((p) => [p.key, p.value])}
                onePasswordSecrets={onePasswordSecrets}
                onAdd={(k, v) =>
                  setNewPairs((prev) => [...prev.filter((p) => p.key !== k), { key: k, value: v }])
                }
                onRemove={(k) => setNewPairs((prev) => prev.filter((p) => p.key !== k))}
                addLabel="Add"
              />
            </div>
            <div className="mcp-add-footer">
              <span className="mcp-secret-hint">Secrets are resolved at runtime and never written to git.</span>
              <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                className="btn-secondary btn-sm"
                onClick={() => setShowAddForm(false)}
              >
                Cancel
              </button>
              <button
                type="submit"
                id="saveNewMcpBtn"
                className="btn-primary btn-sm btn-with-icon"
                disabled={savingNew || !newName.trim() || !newTarget.trim()}
              >
                <Check size={14} strokeWidth={2.2} aria-hidden="true" />
                <span>{savingNew ? 'Saving...' : 'Save Server'}</span>
              </button>
              </div>
            </div>
          </form>
        )}

        <div className="mcp-accordion-list">
          {loading && servers.length === 0 ? (
            <div className="subcard" style={{ color: 'var(--text-muted)', fontSize: '0.84rem' }}>
              Loading MCP servers...
            </div>
          ) : servers.length === 0 ? (
            <div className="subcard" style={{ color: 'var(--text-muted)', fontSize: '0.84rem' }}>
              No MCP servers configured in <code>.mcp.json</code> or <code>.vscode/mcp.json</code> yet. Click <strong>Add Server</strong> to register one.
            </div>
          ) : (
            servers.map((server) => {
              const isOpen = Boolean(expanded[server.name]);
              const testState = testResults[server.name];
              const isDisabled = Boolean(server.disabled);
              const permMode = server.toolPermissions || 'auto-allow';
              const scopeRoles = server.agentScope || [];

              return (
                <div key={server.name} className={`mcp-server-row${isDisabled ? ' is-paused' : ''}`}>
                  <div className="mcp-server-header">
                    <button
                      type="button"
                      className="mcp-server-expand-btn"
                      onClick={() =>
                        setExpanded((prev) => ({ ...prev, [server.name]: !prev[server.name] }))
                      }
                      aria-expanded={isOpen}
                    >
                      <span
                        className={`mcp-status-dot ${isDisabled ? 'paused' : testState?.ok === false ? 'error' : 'active'}`}
                        aria-hidden="true"
                      />
                      <span className="mcp-server-title">{server.name}</span>
                      <span className="mcp-server-meta">
                        {server.transport}
                        {testState?.ok ? ` · ${testState.toolCount} tools` : ''}
                        {' · '}
                        {isDisabled ? 'Paused' : testState?.ok ? 'Connected' : 'Enabled'}
                      </span>
                      {server.sourceFile && (
                        <code className="mcp-source-tag">{server.sourceFile}</code>
                      )}
                    </button>

                    <div className="mcp-server-actions">
                      <ToggleSwitch
                        checked={!isDisabled}
                        onCheckedChange={(enabled) =>
                          void upsertServer(
                            { ...server, disabled: !enabled },
                            `${server.name} ${enabled ? 'enabled' : 'paused'}`
                          )
                        }
                        label=""
                      />
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label={isOpen ? 'Collapse details' : 'Expand details'}
                        onClick={() =>
                          setExpanded((prev) => ({ ...prev, [server.name]: !prev[server.name] }))
                        }
                      >
                        {isOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                      </button>
                    </div>
                  </div>

                  {isOpen && (
                    <div className="mcp-server-body">
                      <div className="mcp-detail-block">
                        <div className="mcp-detail-label">Connection</div>
                        <div className="mcp-connection-row">
                          <code className="mcp-connection-cmd">
                            <Terminal size={13} strokeWidth={1.8} style={{ verticalAlign: 'middle', marginRight: 6 }} />
                            {server.transport === 'http'
                              ? server.url
                              : `${server.command || ''} ${(server.args || []).join(' ')}`.trim()}
                          </code>
                          <div style={{ display: 'flex', gap: 8 }}>
                            <button
                              type="button"
                              className="btn-secondary btn-xs"
                              disabled={Boolean(testState?.testing)}
                              onClick={() => void handleTestConnection(server)}
                            >
                              {testState?.testing ? 'Testing...' : 'Test connection'}
                            </button>
                            <button
                              type="button"
                              className="btn-danger btn-xs btn-with-icon"
                              onClick={() => void handleDeleteServer(server.name)}
                            >
                              <Trash2 size={12} strokeWidth={2} aria-hidden="true" />
                              <span>Remove</span>
                            </button>
                          </div>
                        </div>
                        {testState && !testState.testing && (
                          <div
                            className={`mcp-test-feedback ${testState.ok ? 'ok' : 'err'}`}
                          >
                            {testState.ok
                              ? `Connected: ${testState.toolCount} tool(s) discovered${testState.tools && testState.tools.length > 0 ? ` (${testState.tools.slice(0, 5).join(', ')}${testState.tools.length > 5 ? ', ...' : ''})` : ''}.`
                              : `Error: ${testState.error || 'Connection failed'}`}
                          </div>
                        )}
                      </div>

                      <div className="mcp-detail-block">
                        <McpSecretPairEditor
                          transport={server.transport}
                          entries={Object.entries(server.transport === 'http' ? (server.headers || {}) : (server.env || {}))}
                          onePasswordSecrets={onePasswordSecrets}
                          onAdd={(k, v) => {
                            const existingMap = server.transport === 'http' ? (server.headers || {}) : (server.env || {});
                            const nextMap = { ...existingMap, [k]: v };
                            void upsertServer(
                              server.transport === 'http'
                                ? { ...server, headers: nextMap }
                                : { ...server, env: nextMap },
                              `Saved ${k} on "${server.name}"`
                            );
                          }}
                          onRemove={(k) => {
                            const existingMap = server.transport === 'http' ? (server.headers || {}) : (server.env || {});
                            const nextMap = { ...existingMap };
                            delete nextMap[k];
                            void upsertServer(
                              server.transport === 'http'
                                ? { ...server, headers: nextMap }
                                : { ...server, env: nextMap },
                              `Removed ${k} from "${server.name}"`
                            );
                          }}
                          addLabel="Save"
                        />
                      </div>

                      <div className="mcp-detail-grid">
                        <div className="mcp-detail-block">
                          <div className="mcp-detail-label">Tool Permissions</div>
                          <div className="mcp-pill-group">
                            {(['auto-allow', 'require-approval'] as const).map((mode) => (
                              <button
                                key={mode}
                                type="button"
                                className={`mcp-seg-pill${permMode === mode ? ' active' : ''}`}
                                onClick={() =>
                                  void upsertServer(
                                    { ...server, toolPermissions: mode },
                                    `Updated "${server.name}" permissions to ${mode}`
                                  )
                                }
                              >
                                {mode === 'auto-allow' ? 'Auto-allow' : 'Require approval'}
                              </button>
                            ))}
                          </div>
                        </div>

                        <div className="mcp-detail-block">
                          <div className="mcp-detail-label">
                            Agent Scope {scopeRoles.length === 0 ? '(All permitted roles)' : ''}
                          </div>
                          <div className="mcp-pill-group">
                            {ALL_SDD_ROLES.map((role) => {
                              const selected = scopeRoles.includes(role.id);
                              return (
                                <button
                                  key={role.id}
                                  type="button"
                                  className={`mcp-seg-pill${selected ? ' active' : ''}`}
                                  onClick={() => {
                                    const nextScope = selected
                                      ? scopeRoles.filter((r) => r !== role.id)
                                      : [...scopeRoles, role.id];
                                    void upsertServer({ ...server, agentScope: nextScope });
                                  }}
                                >
                                  {role.label}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
