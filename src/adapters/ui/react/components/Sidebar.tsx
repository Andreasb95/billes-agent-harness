import React, { useEffect, useState } from 'react';
import {
  Award,
  Bot,
  Box,
  ChevronRight,
  Download,
  Factory,
  Folder,
  Globe,
  Hammer,
  History,
  Layers,
  LayoutGrid,
  Lightbulb,
  Moon,
  PanelLeft,
  Plug,
  Plus,
  Route,
  Settings,
  Sun,
  Terminal,
  Zap,
} from 'lucide-react';
import { NavKey } from '../types';

interface SidebarProps {
  activeNav: NavKey | 'evals';
  theme: 'light' | 'dark' | 'cyberpunk';
  sidebarCollapsed: boolean;
  sandboxMode: 'auto' | 'copilot' | 'docker' | 'none';
  allowedHostsCount: number;
  writePathsCount: number;
  mcpCount?: number;
  activeProvider: string;
  historyCount: number;
  designHistoryCount: number;
  prototypeHistoryCount: number;
  newImprovementsCount: number;
  isRunning: boolean;
  liveStatus: string;
  onNavigate: (nav: NavKey | 'evals') => void;
  onNewFlow: () => void;
  onToggleCollapse: () => void;
  onToggleTheme: () => void;
  onSetTheme?: (theme: 'light' | 'dark' | 'cyberpunk') => void;
  workspaceRoot?: string;
  currentBranch?: string;
  orgsCount?: number;
  onOpenSettings: () => void;
  updateAvailableVersion?: string;
  isUpdating?: boolean;
  onApplyUpdate?: () => void;
}

export const Sidebar: React.FC<SidebarProps> = React.memo(({
  activeNav,
  theme,
  sidebarCollapsed,
  sandboxMode,
  allowedHostsCount,
  writePathsCount,
  mcpCount = 0,
  historyCount,
  designHistoryCount,
  prototypeHistoryCount,
  newImprovementsCount,
  isRunning,
  liveStatus,
  onNavigate,
  onNewFlow,
  onToggleCollapse,
  onToggleTheme,
  onSetTheme,
  workspaceRoot,
  currentBranch,
  orgsCount = 0,
  onOpenSettings,
  updateAvailableVersion,
  isUpdating,
  onApplyUpdate,
}) => {
  const sandboxLabel = sandboxMode === 'docker' ? 'Docker' : sandboxMode === 'none' ? 'Host' : 'Copilot';
  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');
  const shortcutLabel = isMac ? '⌘K' : 'Ctrl+K';
  const isSandboxSection = activeNav === 'sandbox' || activeNav === 'allowlist' || activeNav === 'writepaths';
  const [sandboxMenuOpen, setSandboxMenuOpen] = useState(isSandboxSection);

  useEffect(() => {
    setSandboxMenuOpen(isSandboxSection);
  }, [isSandboxSection]);

  return (
    <aside className="sidebar" id="appSidebar" aria-label="Primary Navigation">
      <div className="sidebar-top">
        <div className="sidebar-brand-row">
          <div className="sidebar-brand">
            <div className="brand-logo" aria-hidden="true">
              <Layers size={16} strokeWidth={2.2} />
            </div>
            <div className="brand-text">
              <span className="brand-name">Bille's Agent Harness</span>
              <span className="brand-sub">Multi-Agent Dev Harness</span>
            </div>
          </div>
          <button
            id="collapseSidebarBtn"
            className="icon-btn sidebar-collapse-btn"
            type="button"
            title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            onClick={onToggleCollapse}
          >
            <PanelLeft size={16} strokeWidth={1.8} aria-hidden="true" />
          </button>
        </div>

        <button id="newFlowNavBtn" className="btn-new-flow" type="button" title="Start a new flow" onClick={onNewFlow}>
          <Plus size={16} strokeWidth={2.2} aria-hidden="true" />
          <span className="btn-new-flow-label">New Flow</span>
        </button>
      </div>

      <nav className="sidebar-nav">
        <div className="nav-group">
          <div className="nav-group-label">Workflow</div>
          <button type="button" className={`nav-item${activeNav === 'launcher' ? ' active' : ''}`} data-nav="launcher" title="Start Flow" onClick={() => onNavigate('launcher')}>
            <Zap size={16} strokeWidth={1.8} aria-hidden="true" />
            <span className="nav-label">Start Flow</span>
          </button>
          <button type="button" className={`nav-item${activeNav === 'factory' ? ' active' : ''}`} data-nav="factory" title="Factory Queue" onClick={() => onNavigate('factory')}>
            <Factory size={16} strokeWidth={1.8} aria-hidden="true" />
            <span className="nav-label">Factory Queue</span>
          </button>
          <button type="button" className={`nav-item${activeNav === 'run' ? ' active' : ''}`} data-nav="run" title="Active Run" onClick={() => onNavigate('run')}>
            <Terminal size={16} strokeWidth={1.8} aria-hidden="true" />
            <span className="nav-label">Active Run</span>
            {isRunning && (
              <span
                className="status-dot running"
                title={liveStatus || 'Run in progress'}
                aria-label="Run in progress"
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: '50%',
                  backgroundColor: 'var(--accent-primary, #3b82f6)',
                  marginLeft: 'auto',
                  flexShrink: 0,
                }}
              />
            )}
          </button>
          <button type="button" className={`nav-item${activeNav === 'history' ? ' active' : ''}`} data-nav="history" title="Spec History" onClick={() => onNavigate('history')}>
            <History size={16} strokeWidth={1.8} aria-hidden="true" />
            <span className="nav-label">Spec History</span>
            <span id="navCountSpecs" className="nav-badge">{historyCount}</span>
          </button>
          <button type="button" className={`nav-item${activeNav === 'history-design' ? ' active' : ''}`} data-nav="history-design" title="Architect History" onClick={() => onNavigate('history-design')}>
            <LayoutGrid size={16} strokeWidth={1.8} aria-hidden="true" />
            <span className="nav-label">Architect History</span>
            <span id="navCountDesign" className={`nav-badge${designHistoryCount === 0 ? ' hidden' : ''}`}>{designHistoryCount}</span>
          </button>
          <button type="button" className={`nav-item${activeNav === 'history-prototype' ? ' active' : ''}`} data-nav="history-prototype" title="Prototype History" onClick={() => onNavigate('history-prototype')}>
            <Hammer size={16} strokeWidth={1.8} aria-hidden="true" />
            <span className="nav-label">Prototype History</span>
            <span id="navCountPrototype" className={`nav-badge${prototypeHistoryCount === 0 ? ' hidden' : ''}`}>{prototypeHistoryCount}</span>
          </button>
        </div>

        <div className="nav-group">
          <div className="nav-group-label">Quality &amp; Learning</div>
          <button type="button" className={`nav-item${activeNav === 'improvements' ? ' active' : ''}`} data-nav="improvements" title="Improvements" onClick={() => onNavigate('improvements')}>
            <Lightbulb size={16} strokeWidth={1.8} aria-hidden="true" />
            <span className="nav-label">Improvements</span>
            <span id="navCountImprovements" className={`nav-badge${newImprovementsCount === 0 ? ' hidden' : ''}`}>
              {newImprovementsCount}
            </span>
          </button>
          <button type="button" className={`nav-item${activeNav === 'evals' ? ' active' : ''}`} data-nav="evals" title="Evals & Benchmarks" onClick={() => onNavigate('evals')}>
            <Award size={16} strokeWidth={1.8} aria-hidden="true" />
            <span className="nav-label">Evals</span>
          </button>
        </div>

        <div className="nav-group">
          <div className="nav-group-label">Configuration</div>
          <button
            type="button"
            className={`nav-item${activeNav === 'routing' ? ' active' : ''}`}
            data-nav="routing"
            title="Model Routing"
            onClick={() => onNavigate('routing')}
          >
            <Route size={16} strokeWidth={1.8} aria-hidden="true" />
            <span className="nav-label">Model Routing</span>
          </button>
          {typeof window !== 'undefined' &&
            new URLSearchParams(window.location.search).get('experimental') === '1' && (
              <button
                type="button"
                className={`nav-item${activeNav === 'agents' ? ' active' : ''}`}
                data-nav="agents"
                title="Agents & Skills (Experimental)"
                onClick={() => onNavigate('agents')}
              >
                <Bot size={16} strokeWidth={1.8} aria-hidden="true" />
                <span className="nav-label" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  Agents &amp; Skills
                </span>
                <span className="nav-badge" style={{ fontSize: '0.58rem', padding: '1px 5px', flexShrink: 0 }}>
                  Experimental
                </span>
              </button>
            )}
          <button
            type="button"
            className={`nav-item${activeNav === 'mcp' ? ' active' : ''}`}
            data-nav="mcp"
            title="MCP Servers"
            onClick={() => onNavigate('mcp')}
          >
            <Plug size={16} strokeWidth={1.8} aria-hidden="true" />
            <span className="nav-label">MCP Servers</span>
            <span id="navMcpBadge" className={`nav-badge${mcpCount === 0 ? ' hidden' : ''}`}>
              {mcpCount}
            </span>
          </button>
          <button
            type="button"
            className={`nav-item${activeNav === 'sandbox' ? ' active' : ''}`}
            data-nav="sandbox"
            title="Sandboxes"
            aria-expanded={sandboxMenuOpen}
            onClick={() => {
              if (activeNav === 'sandbox') {
                setSandboxMenuOpen((v) => !v);
              } else {
                setSandboxMenuOpen(true);
                onNavigate('sandbox');
              }
            }}
          >
            <Box size={16} strokeWidth={1.8} aria-hidden="true" />
            <span className="nav-label">Sandboxes</span>
            <span id="navSandboxModeBadge" className="nav-badge">{sandboxLabel}</span>
            <ChevronRight
              size={14}
              strokeWidth={1.8}
              className={`nav-label nav-chevron${sandboxMenuOpen ? ' open' : ''}`}
              style={{ flex: 'none' }}
              aria-hidden="true"
            />
          </button>
          <div className={`nav-submenu-wrap${sandboxMenuOpen ? ' open' : ''}`} aria-hidden={!sandboxMenuOpen}>
            <div className="nav-submenu-inner">
              <div className="nav-submenu" role="group" aria-label="Sandbox configuration">
                <button
                  type="button"
                  tabIndex={sandboxMenuOpen ? 0 : -1}
                  className={`nav-item nav-subitem${activeNav === 'allowlist' ? ' active' : ''}`}
                  data-nav="allowlist"
                  title="Allowed Hosts"
                  onClick={() => onNavigate('allowlist')}
                >
                  <Globe size={15} strokeWidth={1.8} aria-hidden="true" />
                  <span className="nav-label">Allowed Hosts</span>
                  <span id="navAllowlistBadge" className={`nav-badge${allowedHostsCount === 0 ? ' hidden' : ''}`}>
                    {allowedHostsCount}
                  </span>
                </button>
                <button
                  type="button"
                  tabIndex={sandboxMenuOpen ? 0 : -1}
                  className={`nav-item nav-subitem${activeNav === 'writepaths' ? ' active' : ''}`}
                  data-nav="writepaths"
                  title="Allowed Paths"
                  onClick={() => onNavigate('writepaths')}
                >
                  <Folder size={15} strokeWidth={1.8} aria-hidden="true" />
                  <span className="nav-label">Allowed Paths</span>
                  <span id="navWritePathsBadge" className={`nav-badge${writePathsCount === 0 ? ' hidden' : ''}`}>
                    {writePathsCount}
                  </span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </nav>

      <div className="sidebar-footer">
        {updateAvailableVersion && onApplyUpdate && (
          <button
            id="applyUpdateBtn"
            className="sidebar-footer-btn"
            type="button"
            disabled={isUpdating}
            title={`Update to v${updateAvailableVersion} from GitHub Releases`}
            onClick={onApplyUpdate}
          >
            <Download size={16} strokeWidth={1.8} aria-hidden="true" />
            <span className="sidebar-footer-text">
              {isUpdating ? 'Updating...' : `Update v${updateAvailableVersion}`}
            </span>
          </button>
        )}
        <div className="sidebar-footer-row">
          <button id="settingsBtn" className="sidebar-footer-btn" type="button" title="Settings" onClick={onOpenSettings}>
            <Settings size={16} strokeWidth={1.8} aria-hidden="true" />
            <span className="sidebar-footer-text">Settings</span>
          </button>
          <span className="kbd-chip" title={`Command Palette (${shortcutLabel})`}>{shortcutLabel}</span>
        </div>
        <button
          id="themeToggleBtn"
          className="sidebar-footer-btn"
          type="button"
          title="Switch theme (Dark / Aurora / Light)"
          aria-label="Switch theme (Dark / Aurora / Light)"
          onClick={onToggleTheme}
        >
          {theme === 'dark' ? (
            <Moon id="themeIconMoon" size={16} strokeWidth={1.8} aria-hidden="true" />
          ) : theme === 'cyberpunk' ? (
            <Zap id="themeIconAurora" size={16} strokeWidth={1.8} aria-hidden="true" />
          ) : (
            <Sun id="themeIconSun" size={16} strokeWidth={1.8} aria-hidden="true" />
          )}
          <span className="sidebar-footer-text" id="themeToggleLabel">
            {theme === 'dark' ? 'Theme: Dark' : theme === 'cyberpunk' ? 'Theme: Aurora' : 'Theme: Light'}
          </span>
        </button>
      </div>
    </aside>
  );
});
