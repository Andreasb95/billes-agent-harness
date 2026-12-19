import React, { useEffect, useState } from 'react';
import {
  Box,
  ChevronRight,
  Folder,
  Globe,
  History,
  Layers,
  Lightbulb,
  Moon,
  PanelLeft,
  Plus,
  Settings,
  Sun,
  Terminal,
  Zap,
} from 'lucide-react';
import { NavKey } from '../types';

interface SidebarProps {
  activeNav: NavKey;
  theme: 'light' | 'dark' | 'cyberpunk';
  sidebarCollapsed: boolean;
  sandboxMode: 'copilot' | 'docker' | 'none';
  allowedHostsCount: number;
  writePathsCount: number;
  activeProvider: string;
  historyCount: number;
  newImprovementsCount: number;
  isRunning: boolean;
  liveStatus: string;
  onNavigate: (nav: NavKey) => void;
  onNewFlow: () => void;
  onToggleCollapse: () => void;
  onToggleTheme: () => void;
  onOpenSettings: () => void;
}

export const Sidebar: React.FC<SidebarProps> = React.memo(({
  activeNav,
  theme,
  sidebarCollapsed,
  sandboxMode,
  allowedHostsCount,
  writePathsCount,
  historyCount,
  newImprovementsCount,
  isRunning,
  liveStatus,
  onNavigate,
  onNewFlow,
  onToggleCollapse,
  onToggleTheme,
  onOpenSettings,
}) => {
  const sandboxLabel = sandboxMode === 'docker' ? 'Docker' : sandboxMode === 'none' ? 'Host' : 'Copilot';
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
              <span className="brand-name">Billes Agent Harness</span>
              <span className="brand-sub">Multi-Agent Salesforce</span>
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
          <button type="button" className={`nav-item${activeNav === 'run' ? ' active' : ''}`} data-nav="run" title="Active Run" onClick={() => onNavigate('run')}>
            <Terminal size={16} strokeWidth={1.8} aria-hidden="true" />
            <span className="nav-label">Active Run</span>
          </button>
          <button type="button" className={`nav-item${activeNav === 'history' ? ' active' : ''}`} data-nav="history" title="Spec History" onClick={() => onNavigate('history')}>
            <History size={16} strokeWidth={1.8} aria-hidden="true" />
            <span className="nav-label">Spec History</span>
            <span id="navCountSpecs" className="nav-badge">{historyCount}</span>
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
        </div>

        <div className="nav-group">
          <div className="nav-group-label">Configuration</div>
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
        <div className="sidebar-status-row" title="System status">
          <span id="sidebarStatusDot" className={`dot${isRunning ? ' active' : ''}`}></span>
          <span className="sidebar-footer-text" id="sidebarSystemStatus">
            {isRunning ? liveStatus || 'Running...' : 'System Ready'}
          </span>
        </div>
        <button id="settingsBtn" className="sidebar-footer-btn" type="button" title="Settings" onClick={onOpenSettings}>
          <Settings size={16} strokeWidth={1.8} aria-hidden="true" />
          <span className="sidebar-footer-text">Settings</span>
        </button>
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
