import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import {
  ArrowLeft,
  ArrowRight,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Compass,
  Eye,
  FileSpreadsheet,
  FileText,
  FlaskConical,
  GripVertical,
  Lock,
  Plug,
  Rocket,
  RotateCcw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Star,
  X,
  Zap,
} from 'lucide-react';
import { fetchFromHost } from '../transport';
import {
  HarnessConfig,
  McpServerConfigItem,
  ProviderModelOption,
  RolePolicySummary,
  SddRole,
  SkillMetaItem,
} from '../types';
import { MarkdownView } from './MarkdownView';
import { Select } from './Select';
import { ToggleSwitch } from './ToggleSwitch';

import type { FlowAgentPolicyOverride } from '../../../../config/schemas/qualityConfig';

interface AgentsSkillsViewProps {
  qualityConfig?: HarnessConfig;
  availableModels?: ProviderModelOption[];
  availableSkills?: SkillMetaItem[];
  rolePolicies?: Record<string, RolePolicySummary>;
  onSaveFlowConfig: (
    agents: NonNullable<HarnessConfig['agents']>,
    roleModels: Record<string, string>
  ) => Promise<void>;
  onSaveConfig?: (config: HarnessConfig) => Promise<void>;
}

const FLOW_POLICY_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'sdd', label: 'SDD Flow' },
  { value: 'factory-sdd', label: 'Factory Spec-to-PR' },
  { value: 'system-design', label: 'System Design' },
  { value: 'build-on-the-go', label: 'Build on the Go' },
];

const COMMON_TOGGLEABLE_TOOLS: string[] = [
  'run_workspace_command',
  'sf_cli',
  'git_diff',
  'run_quality_tool',
  'edit_project_file',
  'write_project_file',
];

const COMMON_TOGGLEABLE_SF_OPS: string[] = [
  'soql_query',
  'describe_sobject',
  'list_metadata',
  'sobject_list',
  'apex_logs',
  'org_limits',
  'retrieve',
  'validate',
  'apex_run',
];

type FlowPolicyMap = Record<string, Record<string, FlowAgentPolicyOverride>>;

function extractFlowPolicies(config?: HarnessConfig): FlowPolicyMap {
  const out: FlowPolicyMap = {};
  if (!config?.flows) {
    return out;
  }
  for (const [flowId, flowCfg] of Object.entries(config.flows)) {
    if (!flowCfg?.agentPolicies) {
      continue;
    }
    const rolesMap: Record<string, FlowAgentPolicyOverride> = {};
    for (const [roleId, pol] of Object.entries(flowCfg.agentPolicies)) {
      if (!pol) continue;
      rolesMap[roleId] = {
        addTools: [...(pol.addTools || [])],
        removeTools: [...(pol.removeTools || [])],
        addSfOperations: [...(pol.addSfOperations || [])],
        removeSfOperations: [...(pol.removeSfOperations || [])],
        addSkills: [...(pol.addSkills || [])],
        removeSkills: [...(pol.removeSkills || [])],
        ...(pol.extraInstructions ? { extraInstructions: pol.extraInstructions } : {}),
      };
    }
    if (Object.keys(rolesMap).length > 0) {
      out[flowId] = rolesMap;
    }
  }
  return out;
}

function isPolicyOverrideEmpty(pol?: FlowAgentPolicyOverride): boolean {
  if (!pol) return true;
  return (
    (pol.addTools?.length ?? 0) === 0 &&
    (pol.removeTools?.length ?? 0) === 0 &&
    (pol.addSfOperations?.length ?? 0) === 0 &&
    (pol.removeSfOperations?.length ?? 0) === 0 &&
    (pol.addSkills?.length ?? 0) === 0 &&
    (pol.removeSkills?.length ?? 0) === 0 &&
    !(pol.extraInstructions && pol.extraInstructions.trim().length > 0)
  );
}

interface FlowRoleMeta {
  id: string;
  label: string;
  flowType: string;
  subtitle: string;
  triggerLabel: string;
  handoverLabel: string;
  defaultTier: string;
  color: string;
  Icon: React.FC<{ size?: number; strokeWidth?: number }>;
}

const FLOW_ROLES: FlowRoleMeta[] = [
  {
    id: 'business-developer',
    label: 'Business Developer',
    flowType: 'Intake & Spec',
    subtitle: 'Translates stakeholder request into structured ArchitectBrief & Acceptance Criteria.',
    triggerLabel: 'Stakeholder Feature Request & Attached Files',
    handoverLabel: 'ArchitectBrief JSON → Human Spec Approval → Solution Architect',
    defaultTier: 'standard',
    color: '#a855f7',
    Icon: FileSpreadsheet,
  },
  {
    id: 'architect',
    label: 'Solution Architect',
    flowType: 'Architecture & DAG',
    subtitle: 'Analyzes codebase fingerprint & blast radius to plan conflict-free WorkPackages.',
    triggerLabel: 'Approved ArchitectBrief + Codebase Fingerprint',
    handoverLabel: 'SwarmPlan DAG → Human Plan Gate → Developer Swarm',
    defaultTier: 'reasoning',
    color: '#3b82f6',
    Icon: Compass,
  },
  {
    id: 'developer',
    label: 'Developer Swarm',
    flowType: 'Parallel Build',
    subtitle: 'Implements scoped Apex, Triggers, Flows, LWC & Metadata packages in parallel.',
    triggerLabel: 'Assigned WorkPackage & Shared-Sandbox Retrieved Files',
    handoverLabel: 'DeveloperHandover JSON → Tester Swarm',
    defaultTier: 'standard',
    color: '#f59e0b',
    Icon: Code2,
  },
  {
    id: 'tester',
    label: 'Tester Swarm',
    flowType: 'Verification Loop',
    subtitle: 'Verifies Acceptance Criteria with mocked Apex tests, LWC Jest & coverage checks.',
    triggerLabel: 'DeveloperHandover + Authoritative Acceptance Criteria',
    handoverLabel: 'TesterReport JSON → Critical Reviewer (or Retry Loop)',
    defaultTier: 'standard',
    color: '#14b8a6',
    Icon: FlaskConical,
  },
  {
    id: 'reviewer',
    label: 'Critical Reviewer',
    flowType: 'Quality Audit',
    subtitle: 'Audits security, bulkification, simplicity & automated static analysis tools.',
    triggerLabel: 'Passing Developer + Tester Diff & Quality Tool Results',
    handoverLabel: 'ReviewVerdict JSON → Git Branch Push & Human Deploy Gate',
    defaultTier: 'reasoning',
    color: '#6366f1',
    Icon: ShieldCheck,
  },
  {
    id: 'deploy-manager',
    label: 'Deploy Manager',
    flowType: 'Release Action',
    subtitle: 'Executes validated deployment or 0Af Quick-Deploy to the human-selected org.',
    triggerLabel: 'Human Deploy Approval + Locked Target Org',
    handoverLabel: 'Deployment Result & Pre-Deploy Rollback Snapshot',
    defaultTier: 'fast',
    color: '#10b981',
    Icon: Rocket,
  },
];

function computeDefaultRoleSkills(
  rolePolicies: Record<string, RolePolicySummary>
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const r of FLOW_ROLES) {
    const pol = rolePolicies[r.id];
    out[r.id] = pol
      ? Array.from(new Set([...pol.requiredSkills, ...pol.allowedOptionalSkills]))
      : [];
  }
  return out;
}

export const AgentsSkillsView: React.FC<AgentsSkillsViewProps> = ({
  qualityConfig,
  availableModels = [],
  availableSkills = [],
  rolePolicies = {},
  onSaveFlowConfig,
  onSaveConfig,
}) => {
  const defaultRoleSkillsMap = useMemo(() => computeDefaultRoleSkills(rolePolicies), [rolePolicies]);
  const rulesInputRef = useRef<HTMLTextAreaElement | null>(null);

  const buildInitialRoleSkills = (): Record<string, string[]> => {
    const configured = qualityConfig?.agents?.roleSkills || {};
    const merged: Record<string, string[]> = {};
    for (const r of FLOW_ROLES) {
      const req = rolePolicies[r.id]?.requiredSkills || [];
      const base = configured[r.id] !== undefined ? configured[r.id] : defaultRoleSkillsMap[r.id] || [];
      merged[r.id] = Array.from(new Set([...req, ...base]));
    }
    return merged;
  };

  // null = Overview Roster Cards; string = Single-Agent Flow Builder
  const [activeAgentId, setActiveAgentId] = useState<string | null>(null);
  const [pendingAgentTarget, setPendingAgentTarget] = useState<string | null | undefined>(undefined);
  const [skillSearch, setSkillSearch] = useState<string>('');
  const [toolboxFilter, setToolboxFilter] = useState<'all' | 'attached' | 'unassigned'>('all');
  const [draggingSkill, setDraggingSkill] = useState<string | null>(null);
  const [dragTargetZone, setDragTargetZone] = useState<'required' | 'optional' | null>(null);

  const [disabledSkills, setDisabledSkills] = useState<string[]>(qualityConfig?.agents?.disabledSkills || []);
  const [roleSkills, setRoleSkills] = useState<Record<string, string[]>>(buildInitialRoleSkills);
  const [roleRequiredSkills, setRoleRequiredSkills] = useState<Record<string, string[]>>(
    qualityConfig?.agents?.roleRequiredSkills || {}
  );
  const [roleInstructions, setRoleInstructions] = useState<Record<string, string>>(
    qualityConfig?.agents?.roleInstructions || {}
  );
  const [roleModels, setRoleModels] = useState<Record<string, string>>(qualityConfig?.models?.roles || {});
  const [saving, setSaving] = useState(false);

  // Per-Flow Agent Permissions state (persisted into config.flows[flowId].agentPolicies[role])
  const [selectedFlowId, setSelectedFlowId] = useState<string>('sdd');
  const [flowPermissionsOpen, setFlowPermissionsOpen] = useState<boolean>(true);
  const [flowPolicies, setFlowPolicies] = useState<FlowPolicyMap>(() => extractFlowPolicies(qualityConfig));
  const [savedFlowPolicies, setSavedFlowPolicies] = useState<FlowPolicyMap>(() =>
    extractFlowPolicies(qualityConfig)
  );
  const [savingFlowPermissions, setSavingFlowPermissions] = useState<boolean>(false);
  const [flowPermissionsSavedNotice, setFlowPermissionsSavedNotice] = useState<boolean>(false);

  // Connected MCP Servers state (synced with /api/mcp)
  const [mcpServers, setMcpServers] = useState<McpServerConfigItem[]>([]);
  const [mcpSavingName, setMcpSavingName] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchFromHost<{ servers?: McpServerConfigItem[] }>('/api/mcp')
      .then((res) => {
        if (!cancelled && Array.isArray(res?.servers)) {
          setMcpServers(res.servers);
        }
      })
      .catch(() => {
        // Optional in SSR / offline views
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const getMcpLockReason = (server: McpServerConfigItem, roleId: SddRole): string | null => {
    if (server.disabled) {
      return 'Paused in MCP Servers';
    }
    const normalized = server.name.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_');
    if (normalized === 'salesforce' && roleId !== 'architect') {
      return 'Locked to Solution Architect by security policy';
    }
    if (
      normalized === 'salesforce-ai-atlas' &&
      (roleId === 'business-developer' || roleId === 'deploy-manager')
    ) {
      return 'Locked by security policy for this role';
    }
    if (normalized !== 'salesforce' && normalized !== 'salesforce-ai-atlas' && roleId === 'deploy-manager') {
      return 'Deploy Manager is isolated from external MCPs';
    }
    return null;
  };

  const getPermittedRolesForServer = (server: McpServerConfigItem): SddRole[] =>
    FLOW_ROLES.map((r) => r.id as SddRole).filter((r) => !getMcpLockReason({ ...server, disabled: false }, r));

  const isMcpEnabledForRole = (server: McpServerConfigItem, roleId: SddRole): boolean => {
    if (getMcpLockReason(server, roleId)) return false;
    const scope = server.agentScope || [];
    return scope.length === 0 || scope.includes(roleId);
  };

  const toggleMcpForRole = async (server: McpServerConfigItem, roleId: SddRole, enable: boolean) => {
    const permitted = getPermittedRolesForServer(server);
    const currentScope = server.agentScope && server.agentScope.length > 0 ? server.agentScope : permitted;
    const nextScope = enable
      ? Array.from(new Set([...currentScope, roleId]))
      : currentScope.filter((r) => r !== roleId);

    setMcpSavingName(server.name);
    try {
      const payload =
        nextScope.length === 0
          ? { ...server, agentScope: [], disabled: true }
          : {
              ...server,
              agentScope: nextScope.length === permitted.length ? [] : nextScope,
            };
      const res = await fetchFromHost<{ servers?: McpServerConfigItem[] }>('/api/mcp', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (Array.isArray(res?.servers)) {
        setMcpServers(res.servers);
      }
    } finally {
      setMcpSavingName(null);
    }
  };

  // Skill Content Preview Modal state
  const [previewSkill, setPreviewSkill] = useState<string | null>(null);
  const [previewFile, setPreviewFile] = useState<string>('SKILL.md');
  const [previewContent, setPreviewContent] = useState<string>('');
  const [previewResources, setPreviewResources] = useState<string[]>([]);
  const [previewLoading, setPreviewLoading] = useState<boolean>(false);
  const [previewRaw, setPreviewRaw] = useState<boolean>(false);

  const openSkillPreview = async (skillName: string, subFile?: string) => {
    setPreviewSkill(skillName);
    setPreviewFile(subFile || 'SKILL.md');
    setPreviewLoading(true);
    try {
      const qs = new URLSearchParams({ name: skillName });
      if (subFile && subFile !== 'SKILL.md') {
        qs.set('file', subFile);
      }
      const res = await fetchFromHost<{
        content?: string;
        resources?: string[];
        error?: string;
      }>(`/api/skills/content?${qs.toString()}`);
      if (res?.error) {
        setPreviewContent(`⚠️ ${res.error}`);
      } else {
        setPreviewContent(res?.content || '(Empty skill file)');
        if (Array.isArray(res?.resources)) {
          setPreviewResources(res.resources);
        }
      }
    } catch (err: unknown) {
      setPreviewContent(`⚠️ ${err instanceof Error ? err.message : 'Unable to load skill content.'}`);
    } finally {
      setPreviewLoading(false);
    }
  };

  useEffect(() => {
    setDisabledSkills(qualityConfig?.agents?.disabledSkills || []);
    setRoleSkills(buildInitialRoleSkills());
    setRoleRequiredSkills(qualityConfig?.agents?.roleRequiredSkills || {});
    setRoleInstructions(qualityConfig?.agents?.roleInstructions || {});
    setRoleModels(qualityConfig?.models?.roles || {});
    const extracted = extractFlowPolicies(qualityConfig);
    setFlowPolicies(extracted);
    setSavedFlowPolicies(extracted);
  }, [qualityConfig, defaultRoleSkillsMap]);

  const persistedComparableSkills = useMemo(() => {
    const configured = qualityConfig?.agents?.roleSkills || {};
    const map: Record<string, string[]> = {};
    for (const r of FLOW_ROLES) {
      const req = rolePolicies[r.id]?.requiredSkills || [];
      const base = configured[r.id] !== undefined ? configured[r.id] : defaultRoleSkillsMap[r.id] || [];
      map[r.id] = Array.from(new Set([...req, ...base]));
    }
    return map;
  }, [qualityConfig, rolePolicies, defaultRoleSkillsMap]);

  const isRoleFlowPolicyModified = (roleId: string): boolean => {
    for (const flow of FLOW_POLICY_OPTIONS) {
      const cur = flowPolicies[flow.value]?.[roleId];
      const saved = savedFlowPolicies[flow.value]?.[roleId];
      const curEmpty = isPolicyOverrideEmpty(cur);
      const savedEmpty = isPolicyOverrideEmpty(saved);
      if (curEmpty && savedEmpty) continue;
      if (JSON.stringify(cur || {}) !== JSON.stringify(saved || {})) {
        return true;
      }
    }
    return false;
  };

  const isRoleModified = (roleId: string): boolean => {
    const skillsChanged =
      JSON.stringify(roleSkills[roleId] || []) !== JSON.stringify(persistedComparableSkills[roleId] || []);
    const reqChanged =
      JSON.stringify(roleRequiredSkills[roleId] || []) !==
      JSON.stringify(qualityConfig?.agents?.roleRequiredSkills?.[roleId] || []);
    const rulesChanged =
      (roleInstructions[roleId] || '').trim() !==
      (qualityConfig?.agents?.roleInstructions?.[roleId] || '').trim();
    const modelChanged =
      (roleModels[roleId] || '') !== (qualityConfig?.models?.roles?.[roleId] || '');
    return skillsChanged || reqChanged || rulesChanged || modelChanged || isRoleFlowPolicyModified(roleId);
  };

  const updateFlowRolePolicy = (
    flowId: string,
    roleId: string,
    updater: (prev: FlowAgentPolicyOverride) => FlowAgentPolicyOverride
  ) => {
    setFlowPermissionsSavedNotice(false);
    setFlowPolicies((prev) => {
      const currentFlow = prev[flowId] || {};
      const currentRole: FlowAgentPolicyOverride = currentFlow[roleId] || {
        addTools: [],
        removeTools: [],
        addSfOperations: [],
        removeSfOperations: [],
        addSkills: [],
        removeSkills: [],
      };
      const nextRole = updater({
        addTools: [...(currentRole.addTools || [])],
        removeTools: [...(currentRole.removeTools || [])],
        addSfOperations: [...(currentRole.addSfOperations || [])],
        removeSfOperations: [...(currentRole.removeSfOperations || [])],
        addSkills: [...(currentRole.addSkills || [])],
        removeSkills: [...(currentRole.removeSkills || [])],
        ...(currentRole.extraInstructions !== undefined
          ? { extraInstructions: currentRole.extraInstructions }
          : {}),
      });
      const nextFlowRoles = { ...currentFlow };
      if (isPolicyOverrideEmpty(nextRole)) {
        delete nextFlowRoles[roleId];
      } else {
        nextFlowRoles[roleId] = nextRole;
      }
      const nextAll = { ...prev };
      if (Object.keys(nextFlowRoles).length === 0) {
        delete nextAll[flowId];
      } else {
        nextAll[flowId] = nextFlowRoles;
      }
      return nextAll;
    });
  };

  const toggleFlowTool = (flowId: string, roleId: string, toolName: string) => {
    if (toolName === 'sf_deploy') {
      return;
    }
    const baseTools = rolePolicies[roleId]?.allowedTools || [];
    const inBase = baseTools.includes(toolName);
    updateFlowRolePolicy(flowId, roleId, (pol) => {
      const currentlyEnabled =
        (inBase || pol.addTools.includes(toolName)) && !pol.removeTools.includes(toolName);
      if (currentlyEnabled) {
        pol.addTools = pol.addTools.filter((t) => t !== toolName);
        if (inBase && !pol.removeTools.includes(toolName)) {
          pol.removeTools = [...pol.removeTools, toolName];
        }
      } else {
        pol.removeTools = pol.removeTools.filter((t) => t !== toolName);
        if (!inBase && !pol.addTools.includes(toolName)) {
          pol.addTools = [...pol.addTools, toolName];
        }
      }
      return pol;
    });
  };

  const toggleFlowSfOp = (flowId: string, roleId: string, opName: string) => {
    const baseOps = rolePolicies[roleId]?.allowedSfOperations || [];
    const inBase = baseOps.includes(opName);
    updateFlowRolePolicy(flowId, roleId, (pol) => {
      const currentlyEnabled =
        (inBase || pol.addSfOperations.includes(opName)) && !pol.removeSfOperations.includes(opName);
      if (currentlyEnabled) {
        pol.addSfOperations = pol.addSfOperations.filter((op) => op !== opName);
        if (inBase && !pol.removeSfOperations.includes(opName)) {
          pol.removeSfOperations = [...pol.removeSfOperations, opName];
        }
      } else {
        pol.removeSfOperations = pol.removeSfOperations.filter((op) => op !== opName);
        if (!inBase && !pol.addSfOperations.includes(opName)) {
          pol.addSfOperations = [...pol.addSfOperations, opName];
        }
      }
      return pol;
    });
  };

  const buildMergedFlowsConfig = (
    baseFlows: HarnessConfig['flows'] | undefined,
    policiesMap: FlowPolicyMap
  ): HarnessConfig['flows'] => {
    const nextFlows: NonNullable<HarnessConfig['flows']> = { ...(baseFlows || {}) };
    const allFlowIds = new Set([...Object.keys(nextFlows), ...Object.keys(policiesMap)]);
    for (const flowId of allFlowIds) {
      const existingFlow = nextFlows[flowId] || {};
      const editedRoles = policiesMap[flowId] || {};
      const cleanedAgentPolicies: Record<string, FlowAgentPolicyOverride> = {};
      for (const [roleKey, pol] of Object.entries(editedRoles)) {
        if (isPolicyOverrideEmpty(pol)) continue;
        cleanedAgentPolicies[roleKey] = {
          addTools: pol.addTools || [],
          removeTools: pol.removeTools || [],
          addSfOperations: pol.addSfOperations || [],
          removeSfOperations: pol.removeSfOperations || [],
          addSkills: pol.addSkills || [],
          removeSkills: pol.removeSkills || [],
          ...(pol.extraInstructions?.trim() ? { extraInstructions: pol.extraInstructions.trim() } : {}),
        };
      }
      if (Object.keys(cleanedAgentPolicies).length > 0) {
        nextFlows[flowId] = {
          ...existingFlow,
          agentPolicies: cleanedAgentPolicies,
        };
      } else if (nextFlows[flowId]) {
        const rest = { ...existingFlow };
        delete rest.agentPolicies;
        if (Object.keys(rest).length === 0) {
          delete nextFlows[flowId];
        } else {
          nextFlows[flowId] = rest;
        }
      }
    }
    return Object.keys(nextFlows).length > 0 ? nextFlows : undefined;
  };

  const persistFlowPermissions = async (overrideBase?: HarnessConfig) => {
    setSavingFlowPermissions(true);
    try {
      let baseCfg: HarnessConfig = overrideBase || qualityConfig || ({} as HarnessConfig);
      if (!overrideBase && !onSaveConfig) {
        const latest = await fetchFromHost<{ config?: HarnessConfig }>('/api/config').catch(() => undefined);
        if (latest?.config) {
          baseCfg = latest.config;
        }
      }
      const nextFlows = buildMergedFlowsConfig(baseCfg.flows, flowPolicies);
      const nextCfg: HarnessConfig = {
        ...baseCfg,
        ...(nextFlows ? { flows: nextFlows } : { flows: undefined }),
      };
      if (onSaveConfig) {
        await onSaveConfig(nextCfg);
      } else {
        await fetchFromHost('/api/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ config: nextCfg }),
        });
      }
      setSavedFlowPolicies(extractFlowPolicies(nextCfg));
      setFlowPermissionsSavedNotice(true);
    } finally {
      setSavingFlowPermissions(false);
    }
  };

  const isDirty =
    JSON.stringify(disabledSkills) !== JSON.stringify(qualityConfig?.agents?.disabledSkills || []) ||
    FLOW_ROLES.some((r) => isRoleModified(r.id));

  const assignSkillToZone = (roleId: string, skillName: string, zone: 'required' | 'optional') => {
    if (!skillName) {
      return;
    }
    const codeRequired = rolePolicies[roleId]?.requiredSkills || [];
    if (codeRequired.includes(skillName)) {
      return;
    }

    setRoleSkills((prev) => {
      const cur = prev[roleId] || [];
      return cur.includes(skillName) ? prev : { ...prev, [roleId]: [...cur, skillName] };
    });
    setDisabledSkills((prev) => prev.filter((s) => s !== skillName));

    setRoleRequiredSkills((prev) => {
      const cur = prev[roleId] || [];
      const copy = { ...prev };
      if (zone === 'required') {
        copy[roleId] = cur.includes(skillName) ? cur : [...cur, skillName];
      } else {
        const next = cur.filter((s) => s !== skillName);
        if (next.length > 0) {
          copy[roleId] = next;
        } else {
          delete copy[roleId];
        }
      }
      return copy;
    });
  };

  const detachSkillFromRole = (roleId: string, skillName: string) => {
    const codeRequired = rolePolicies[roleId]?.requiredSkills || [];
    if (codeRequired.includes(skillName)) {
      return;
    }
    setRoleSkills((prev) => ({
      ...prev,
      [roleId]: (prev[roleId] || []).filter((s) => s !== skillName),
    }));
    setRoleRequiredSkills((prev) => {
      const cur = prev[roleId] || [];
      const next = cur.filter((s) => s !== skillName);
      const copy = { ...prev };
      if (next.length > 0) {
        copy[roleId] = next;
      } else {
        delete copy[roleId];
      }
      return copy;
    });
  };

  const resetRoleToDefault = (roleId: string) => {
    setRoleSkills((prev) => ({
      ...prev,
      [roleId]: [...(defaultRoleSkillsMap[roleId] || [])],
    }));
    setRoleRequiredSkills((prev) => {
      const copy = { ...prev };
      delete copy[roleId];
      return copy;
    });
  };

  const resetAllRoles = () => {
    setRoleSkills({ ...defaultRoleSkillsMap });
    setRoleRequiredSkills({});
    setDisabledSkills([]);
  };

  const discardRoleChanges = (roleId: string) => {
    setRoleSkills((prev) => ({
      ...prev,
      [roleId]: [...(persistedComparableSkills[roleId] || [])],
    }));
    setRoleRequiredSkills((prev) => {
      const persistedReq = qualityConfig?.agents?.roleRequiredSkills?.[roleId];
      const copy = { ...prev };
      if (persistedReq && persistedReq.length > 0) {
        copy[roleId] = [...persistedReq];
      } else {
        delete copy[roleId];
      }
      return copy;
    });
    setRoleInstructions((prev) => {
      const persistedInstr = qualityConfig?.agents?.roleInstructions?.[roleId];
      const copy = { ...prev };
      if (persistedInstr !== undefined) {
        copy[roleId] = persistedInstr;
      } else {
        delete copy[roleId];
      }
      return copy;
    });
    setRoleModels((prev) => {
      const persistedModel = qualityConfig?.models?.roles?.[roleId];
      const copy = { ...prev };
      if (persistedModel !== undefined) {
        copy[roleId] = persistedModel;
      } else {
        delete copy[roleId];
      }
      return copy;
    });
    setFlowPolicies((prev) => {
      const next = { ...prev };
      for (const flow of FLOW_POLICY_OPTIONS) {
        const persistedRole = savedFlowPolicies[flow.value]?.[roleId];
        const nextFlowRoles = { ...(next[flow.value] || {}) };
        if (persistedRole) {
          nextFlowRoles[roleId] = { ...persistedRole };
        } else {
          delete nextFlowRoles[roleId];
        }
        if (Object.keys(nextFlowRoles).length > 0) {
          next[flow.value] = nextFlowRoles;
        } else {
          delete next[flow.value];
        }
      }
      return next;
    });
  };

  const requestAgentSwitch = (targetId: string | null) => {
    if (activeAgentId && targetId !== activeAgentId && isRoleModified(activeAgentId)) {
      setPendingAgentTarget(targetId);
      return;
    }
    setPendingAgentTarget(undefined);
    setActiveAgentId(targetId);
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const cleanedInstructions: Record<string, string> = {};
      for (const [roleKey, text] of Object.entries(roleInstructions)) {
        if (text && text.trim()) {
          cleanedInstructions[roleKey] = text.trim();
        }
      }
      const cleanedRoleModels: Record<string, string> = {};
      for (const [roleKey, modelId] of Object.entries(roleModels)) {
        if (modelId && modelId.trim()) {
          cleanedRoleModels[roleKey] = modelId.trim();
        }
      }
      const customizedRoleSkills: Record<string, string[]> = {};
      for (const r of FLOW_ROLES) {
        const current = roleSkills[r.id] || [];
        const def = defaultRoleSkillsMap[r.id] || [];
        const same = current.length === def.length && current.every((s, idx) => s === def[idx]);
        if (!same) {
          customizedRoleSkills[r.id] = current;
        }
      }
      const cleanedRequired: Record<string, string[]> = {};
      for (const [roleKey, list] of Object.entries(roleRequiredSkills)) {
        if (Array.isArray(list) && list.length > 0) {
          cleanedRequired[roleKey] = Array.from(new Set(list));
        }
      }
      const nextAgents = {
        disabledSkills,
        roleSkills: customizedRoleSkills,
        roleRequiredSkills: cleanedRequired,
        roleInstructions: cleanedInstructions,
      };
      const hasFlowPolicyChanges = FLOW_ROLES.some((r) => isRoleFlowPolicyModified(r.id));
      await onSaveFlowConfig(nextAgents, cleanedRoleModels);
      if (hasFlowPolicyChanges) {
        const baseCfg = qualityConfig || ({} as HarnessConfig);
        const existingModels = baseCfg.models || {};
        const hasAnyModelCfg =
          Boolean(existingModels.fast) ||
          Boolean(existingModels.standard) ||
          Boolean(existingModels.reasoning) ||
          Object.keys(cleanedRoleModels).length > 0;
        const nextModels = hasAnyModelCfg
          ? {
              ...(existingModels.fast ? { fast: existingModels.fast } : {}),
              ...(existingModels.standard ? { standard: existingModels.standard } : {}),
              ...(existingModels.reasoning ? { reasoning: existingModels.reasoning } : {}),
              ...(Object.keys(cleanedRoleModels).length > 0 ? { roles: cleanedRoleModels } : {}),
            }
          : undefined;
        await persistFlowPermissions({
          ...baseCfg,
          models: nextModels,
          agents: nextAgents,
        });
      }
    } finally {
      setSaving(false);
    }
  };

  const renderConnector = (height = 22) => (
    <div
      aria-hidden="true"
      style={{
        width: 2,
        height,
        background: 'var(--border-strong, rgba(148,163,184,0.4))',
        margin: '0 auto',
      }}
    />
  );

  // =========================================================================
  // LEVEL 1: AGENT ROSTER CARDS OVERVIEW
  // =========================================================================
  if (!activeAgentId) {
    return (
      <section id="view-agents" className="view-section active">
        <div className="run-telemetry-strip" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
          <div className="telemetry-metric">
            <span className="telemetry-label">Pipeline Roles</span>
            <span className="telemetry-value">{FLOW_ROLES.length}</span>
          </div>
          <div className="telemetry-metric">
            <span className="telemetry-label">Available Skills</span>
            <span className="telemetry-value">{availableSkills.length}</span>
          </div>
          <div className="telemetry-metric">
            <span className="telemetry-label">Active Provider</span>
            <span className="telemetry-value">{qualityConfig?.provider || 'copilot'}</span>
          </div>
        </div>

        <div className="card" style={{ padding: 18 }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              flexWrap: 'wrap',
              paddingBottom: 14,
              borderBottom: '1px solid var(--border-subtle)',
              marginBottom: 18,
            }}
          >
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 9, flexWrap: 'wrap' }}>
                <Bot size={20} strokeWidth={2.1} />
                <h2 style={{ margin: 0, fontSize: '1.18rem' }}>Agents &amp; Skills Studio</h2>
                <span className="pill pill-open" style={{ fontSize: '0.7rem' }}>
                  Experimental
                </span>
              </div>
              <p style={{ margin: '4px 0 0', fontSize: '0.82rem', color: 'var(--text-muted)' }}>
                Select an agent card below to open its dedicated Flow Builder and drag &amp; drop Required or Optional skills.
              </p>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              {isDirty && (
                <span className="pill pill-open" style={{ fontSize: '0.73rem' }}>
                  Unsaved changes
                </span>
              )}
              <button
                type="button"
                className="btn-secondary btn-sm btn-with-icon"
                onClick={resetAllRoles}
                title="Reset all agent skills to default policy"
              >
                <RotateCcw size={14} strokeWidth={2} />
                <span>Reset Defaults</span>
              </button>
              <button
                id="saveAgentsSkillsBtn"
                type="button"
                className="btn-primary btn-sm btn-with-icon"
                disabled={saving || !isDirty}
                onClick={() => void handleSave()}
              >
                <Check size={14} strokeWidth={2.2} />
                <span>{saving ? 'Saving...' : 'Save Changes'}</span>
              </button>
            </div>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(285px, 1fr))',
              gap: 14,
            }}
          >
            {FLOW_ROLES.map((role) => {
              const pol = rolePolicies[role.id];
              const codeReq = pol?.requiredSkills || [];
              const userReq = roleRequiredSkills[role.id] || [];
              const reqSet = new Set([...codeReq, ...userReq]);
              const allAssigned = (roleSkills[role.id] || []).filter(
                (s) => reqSet.has(s) || !disabledSkills.includes(s)
              );
              const reqCount = allAssigned.filter((s) => reqSet.has(s)).length;
              const optCount = allAssigned.length - reqCount;
              const modelLabel = roleModels[role.id] || pol?.tier || role.defaultTier;
              const hasRules = Boolean(roleInstructions[role.id]?.trim());
              const modified = isRoleModified(role.id);
              const RoleIcon = role.Icon;

              return (
                <button
                  key={role.id}
                  type="button"
                  data-agent-card={role.id}
                  className="flow-mode-card"
                  onClick={() => setActiveAgentId(role.id)}
                  style={{
                    textAlign: 'left',
                    padding: 16,
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    gap: 12,
                    borderColor: modified ? `${role.color}88` : undefined,
                  }}
                >
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 10 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <div
                          style={{
                            width: 36,
                            height: 36,
                            borderRadius: 10,
                            background: role.color,
                            color: '#fff',
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            flexShrink: 0,
                          }}
                        >
                          <RoleIcon size={18} strokeWidth={2.1} />
                        </div>
                        <div>
                          <div style={{ fontSize: '0.67rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: role.color }}>
                            {role.flowType}
                          </div>
                          <div style={{ fontSize: '0.96rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                            {role.label}
                          </div>
                        </div>
                      </div>
                      <span className="pill" style={{ fontSize: '0.68rem', padding: '2px 8px' }}>
                        {modelLabel}
                      </span>
                    </div>

                    <p style={{ margin: 0, fontSize: '0.78rem', color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                      {role.subtitle}
                    </p>
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8, width: '100%' }}>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                      <span
                        style={{
                          fontSize: '0.71rem',
                          fontWeight: 600,
                          padding: '2px 8px',
                          borderRadius: 6,
                          background: `${role.color}1c`,
                          border: `1px solid ${role.color}55`,
                          color: 'var(--text-primary)',
                        }}
                      >
                        ★ {reqCount} Required
                      </span>
                      <span
                        style={{
                          fontSize: '0.71rem',
                          padding: '2px 8px',
                          borderRadius: 6,
                          background: 'var(--bg-surface-2)',
                          border: '1px solid var(--border-subtle)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        ⚡ {optCount} Optional
                      </span>
                      {hasRules && (
                        <span
                          style={{
                            fontSize: '0.71rem',
                            fontWeight: 600,
                            padding: '2px 8px',
                            borderRadius: 6,
                            background: 'var(--accent-soft)',
                            color: 'var(--accent-text)',
                          }}
                        >
                          ● Custom Rules
                        </span>
                      )}
                    </div>

                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        paddingTop: 8,
                        borderTop: '1px solid var(--border-subtle)',
                        fontSize: '0.73rem',
                        color: 'var(--text-muted)',
                      }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <Lock size={11} strokeWidth={2} />
                        {(pol?.allowedTools || []).length} tools &middot; {(pol?.allowedSfOperations || []).length} SF ops
                      </span>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontWeight: 600, color: role.color }}>
                        {modified ? 'Edited · Open Builder' : 'Open Flow Builder'}
                        <ArrowRight size={13} strokeWidth={2.2} />
                      </span>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </section>
    );
  }

  // =========================================================================
  // LEVEL 2: SINGLE-AGENT FLOW BUILDER
  // =========================================================================
  const activeRole = FLOW_ROLES.find((r) => r.id === activeAgentId) || FLOW_ROLES[2];
  const activePolicy = rolePolicies[activeRole.id];
  const codeRequiredList = activePolicy?.requiredSkills || [];
  const codeRequiredSet = new Set(codeRequiredList);
  const userRequiredList = roleRequiredSkills[activeRole.id] || [];
  const allRequiredSet = new Set([...codeRequiredList, ...userRequiredList]);

  const activeAssigned = (roleSkills[activeRole.id] || []).filter(
    (s) => allRequiredSet.has(s) || !disabledSkills.includes(s)
  );
  const activeRequiredSkills = activeAssigned.filter((s) => allRequiredSet.has(s));
  const activeOptionalSkills = activeAssigned.filter((s) => !allRequiredSet.has(s));

  const filteredToolboxSkills = availableSkills.filter((sk) => {
    const q = skillSearch.trim().toLowerCase();
    if (q && !sk.name.toLowerCase().includes(q) && !(sk.description || '').toLowerCase().includes(q)) {
      return false;
    }
    const isAttached = activeAssigned.includes(sk.name);
    if (toolboxFilter === 'attached' && !isAttached) {
      return false;
    }
    if (toolboxFilter === 'unassigned' && isAttached) {
      return false;
    }
    return true;
  });

  const currentRulesText = roleInstructions[activeRole.id] || '';
  const approxRuleTokens = Math.ceil(currentRulesText.trim().length / 4);

  const renderDraggableSkillChip = (sk: string, zone: 'required' | 'optional') => {
    const isLocked = codeRequiredSet.has(sk);
    return (
      <span
        key={sk}
        draggable={!isLocked}
        onDragStart={(e) => {
          if (isLocked) {
            return;
          }
          e.dataTransfer.setData('text/plain', sk);
          e.dataTransfer.effectAllowed = 'move';
          setDraggingSkill(sk);
        }}
        onDragEnd={() => {
          setDraggingSkill(null);
          setDragTargetZone(null);
        }}
        title={
          isLocked
            ? 'Required by code policy (cannot be removed)'
            : zone === 'required'
              ? 'Always preloaded into prompt — drag to Optional or click × to remove'
              : 'Lazy-loaded via load_skill — drag to Required or click × to remove'
        }
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 5,
          fontSize: '0.75rem',
          padding: '4px 9px',
          borderRadius: 7,
          background: zone === 'required' ? `${activeRole.color}1f` : 'var(--bg-surface-2)',
          border:
            zone === 'required'
              ? `1px solid ${activeRole.color}88`
              : '1px solid var(--border-subtle)',
          color: 'var(--text-primary)',
          fontWeight: zone === 'required' ? 600 : 500,
          cursor: isLocked ? 'default' : 'grab',
        }}
      >
        {isLocked ? (
          <Lock size={11} strokeWidth={2.2} />
        ) : zone === 'required' ? (
          <Star size={11} strokeWidth={2.2} style={{ color: activeRole.color }} />
        ) : (
          <Zap size={11} strokeWidth={2} style={{ color: 'var(--text-muted)' }} />
        )}
        <button
          type="button"
          onClick={() => void openSkillPreview(sk)}
          title={`View contents of ${sk}`}
          style={{
            background: 'transparent',
            border: 'none',
            color: 'inherit',
            font: 'inherit',
            padding: 0,
            cursor: 'pointer',
            textDecoration: 'underline',
            textDecorationColor: 'var(--border-subtle)',
            textUnderlineOffset: 2,
          }}
        >
          {sk}
        </button>
        {!isLocked && (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, marginLeft: 2 }}>
            {zone === 'required' ? (
              <button
                type="button"
                className="btn-secondary btn-xs"
                aria-label={`Move ${sk} to Optional`}
                title={`Move ${sk} to Optional`}
                onClick={() => assignSkillToZone(activeRole.id, sk, 'optional')}
                style={{ fontSize: '0.64rem', padding: '1px 5px', lineHeight: 1.2 }}
              >
                Opt
              </button>
            ) : (
              <button
                type="button"
                className="btn-secondary btn-xs"
                aria-label={`Move ${sk} to Required`}
                title={`Move ${sk} to Required`}
                onClick={() => assignSkillToZone(activeRole.id, sk, 'required')}
                style={{ fontSize: '0.64rem', padding: '1px 5px', lineHeight: 1.2 }}
              >
                Req
              </button>
            )}
            <button
              type="button"
              className="btn-secondary btn-xs"
              aria-label={`Remove ${sk}`}
              title={`Remove ${sk} from ${activeRole.label}`}
              onClick={() => detachSkillFromRole(activeRole.id, sk)}
              style={{
                fontSize: '0.64rem',
                padding: '1px 5px',
                lineHeight: 1.2,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 2,
              }}
            >
              <X size={10} strokeWidth={2.2} aria-hidden="true" />
              <span>Remove</span>
            </button>
          </span>
        )}
      </span>
    );
  };

  return (
    <section id="view-agents" className="view-section active">
      <div className="card" style={{ padding: 16 }}>
        {/* Breadcrumb + Fast Agent Switcher Toolbar */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            flexWrap: 'wrap',
            paddingBottom: 14,
            borderBottom: '1px solid var(--border-subtle)',
            marginBottom: 16,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn-secondary btn-sm btn-with-icon"
              onClick={() => requestAgentSwitch(null)}
            >
              <ArrowLeft size={14} strokeWidth={2.1} />
              <span>All Agents</span>
            </button>

            <span style={{ color: 'var(--text-muted)' }}>/</span>

            <div style={{ minWidth: 215 }}>
              <Select
                id="singleAgentFlowSwitcher"
                value={activeRole.id}
                onValueChange={(nextRole) => requestAgentSwitch(nextRole)}
                options={FLOW_ROLES.map((r) => ({
                  value: r.id,
                  label: `${r.label}${isRoleModified(r.id) ? ' ●' : ''}`,
                }))}
              />
            </div>

            <span className="pill pill-open" style={{ fontSize: '0.68rem' }}>
              Experimental
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            {isDirty && (
              <span className="pill pill-open" style={{ fontSize: '0.73rem' }}>
                Unsaved changes
              </span>
            )}
            <button
              type="button"
              className="btn-secondary btn-sm btn-with-icon"
              onClick={() => resetRoleToDefault(activeRole.id)}
              title={`Reset ${activeRole.label} skills to default`}
            >
              <RotateCcw size={14} strokeWidth={2} />
              <span>Reset Agent</span>
            </button>
            <button
              id="saveAgentsSkillsBtn"
              type="button"
              className="btn-primary btn-sm btn-with-icon"
              disabled={saving || !isDirty}
              onClick={() => void handleSave()}
            >
              <Check size={14} strokeWidth={2.2} />
              <span>{saving ? 'Saving...' : 'Save Agent Flow'}</span>
            </button>
          </div>
        </div>

        {/* Unsaved Changes Confirmation Banner */}
        {pendingAgentTarget !== undefined && (
          <div
            role="alert"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              flexWrap: 'wrap',
              padding: '10px 14px',
              marginBottom: 14,
              borderRadius: 10,
              background: 'rgba(245, 158, 11, 0.12)',
              border: '1px solid rgba(245, 158, 11, 0.45)',
              fontSize: '0.82rem',
            }}
          >
            <span>
              <strong>Unsaved changes</strong> for <strong>{activeRole.label}</strong>. Save or discard before switching?
            </span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <button
                type="button"
                className="btn-primary btn-xs"
                disabled={saving}
                onClick={async () => {
                  const target = pendingAgentTarget;
                  await handleSave();
                  setPendingAgentTarget(undefined);
                  setActiveAgentId(target);
                }}
              >
                {saving ? 'Saving...' : 'Save'}
              </button>
              <button
                type="button"
                className="btn-danger btn-xs"
                disabled={saving}
                onClick={() => {
                  const target = pendingAgentTarget;
                  discardRoleChanges(activeRole.id);
                  setPendingAgentTarget(undefined);
                  setActiveAgentId(target);
                }}
              >
                Discard
              </button>
              <button
                type="button"
                className="btn-secondary btn-xs"
                disabled={saving}
                onClick={() => setPendingAgentTarget(undefined)}
              >
                Stay
              </button>
            </div>
          </div>
        )}

        {/* 3-Column Single-Agent Studio */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'minmax(230px, 280px) minmax(0, 1fr) minmax(250px, 320px)',
            gap: 14,
            alignItems: 'start',
          }}
        >
          {/* LEFT: Skills Toolbox */}
          <div className="subcard" style={{ padding: 12, minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, fontSize: '0.86rem' }}>
                <Sparkles size={15} strokeWidth={2} />
                <span>Skills Toolbox</span>
              </div>
              <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                {availableSkills.length} total
              </span>
            </div>

            <div style={{ position: 'relative', marginBottom: 8 }}>
              <Search
                size={13}
                strokeWidth={2}
                aria-hidden="true"
                style={{ position: 'absolute', left: 9, top: '50%', transform: 'translateY(-50%)', opacity: 0.6 }}
              />
              <input
                id="agentsViewSkillSearch"
                type="text"
                placeholder="Search skills to drag..."
                value={skillSearch}
                onChange={(e) => setSkillSearch(e.target.value)}
                style={{ paddingLeft: 28, fontSize: '0.8rem' }}
              />
            </div>

            <div style={{ display: 'flex', gap: 4, marginBottom: 10 }}>
              {(['all', 'attached', 'unassigned'] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  className={`btn-secondary btn-xs${toolboxFilter === f ? ' active' : ''}`}
                  style={{
                    flex: 1,
                    textTransform: 'capitalize',
                    borderColor: toolboxFilter === f ? activeRole.color : undefined,
                  }}
                  onClick={() => setToolboxFilter(f)}
                >
                  {f}
                </button>
              ))}
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 7, maxHeight: 560, overflowY: 'auto' }}>
              {filteredToolboxSkills.length === 0 ? (
                <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', padding: 8, textAlign: 'center' }}>
                  No matching skills.
                </div>
              ) : (
                filteredToolboxSkills.map((skill) => {
                  const isReq = allRequiredSet.has(skill.name);
                  const isOpt = !isReq && activeOptionalSkills.includes(skill.name);
                  const isCodeLocked = codeRequiredSet.has(skill.name);
                  const isGloballyEnabled = !disabledSkills.includes(skill.name);

                  return (
                    <div
                      key={skill.name}
                      draggable={!isCodeLocked}
                      onDragStart={(e) => {
                        e.dataTransfer.setData('text/plain', skill.name);
                        e.dataTransfer.effectAllowed = 'copy';
                        setDraggingSkill(skill.name);
                      }}
                      onDragEnd={() => {
                        setDraggingSkill(null);
                        setDragTargetZone(null);
                      }}
                      style={{
                        padding: '8px 9px',
                        borderRadius: 8,
                        border:
                          isReq || isOpt
                            ? `1px solid ${activeRole.color}77`
                            : '1px solid var(--border-subtle)',
                        background: 'var(--bg-surface)',
                        cursor: isCodeLocked ? 'default' : 'grab',
                        opacity: isGloballyEnabled || isReq ? 1 : 0.5,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6,
                      }}
                      title="Drag into Required Skills or Optional Skills on the canvas"
                    >
                      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 6 }}>
                        <GripVertical
                          size={14}
                          strokeWidth={2}
                          style={{ color: 'var(--text-muted)', marginTop: 2, flexShrink: 0 }}
                        />
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ fontSize: '0.8rem', fontWeight: 600, wordBreak: 'break-word' }}>
                            {skill.name}
                          </div>
                          {skill.description && (
                            <div
                              style={{
                                fontSize: '0.71rem',
                                color: 'var(--text-muted)',
                                marginTop: 2,
                                display: '-webkit-box',
                                WebkitLineClamp: 2,
                                WebkitBoxOrient: 'vertical',
                                overflow: 'hidden',
                              }}
                            >
                              {skill.description}
                            </div>
                          )}
                        </div>
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 5 }}>
                        <button
                          type="button"
                          className="btn-secondary btn-xs btn-with-icon"
                          onClick={() => void openSkillPreview(skill.name)}
                          style={{ fontSize: '0.67rem', padding: '2px 7px' }}
                          title={`Inspect SKILL.md for ${skill.name}`}
                        >
                          <Eye size={11} strokeWidth={2} />
                          <span>Inspect</span>
                        </button>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            className="btn-secondary btn-xs"
                            disabled={isReq}
                            aria-label={`Set ${skill.name} as Required`}
                            onClick={() => assignSkillToZone(activeRole.id, skill.name, 'required')}
                            style={{
                              fontSize: '0.67rem',
                              padding: '2px 7px',
                              borderColor: isReq ? activeRole.color : undefined,
                            }}
                            title="Add as Required (always preloaded)"
                          >
                            {isReq ? '★ Req' : 'Req'}
                          </button>
                          <button
                            type="button"
                            className="btn-secondary btn-xs"
                            disabled={isOpt || isCodeLocked}
                            aria-label={`Set ${skill.name} as Optional`}
                            onClick={() => assignSkillToZone(activeRole.id, skill.name, 'optional')}
                            style={{
                              fontSize: '0.67rem',
                              padding: '2px 7px',
                              borderColor: isOpt ? activeRole.color : undefined,
                            }}
                            title="Add as Optional (on-demand via load_skill)"
                          >
                            {isOpt ? '⚡ Opt' : 'Opt'}
                          </button>
                          {(isReq || isOpt) && !isCodeLocked && (
                            <button
                              type="button"
                              className="btn-secondary btn-xs"
                              aria-label={`Remove ${skill.name}`}
                              onClick={() => detachSkillFromRole(activeRole.id, skill.name)}
                              style={{
                                fontSize: '0.67rem',
                                padding: '2px 7px',
                              }}
                              title={`Remove ${skill.name} from ${activeRole.label}`}
                            >
                              Remove
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* CENTER: Single-Agent Execution Flow Canvas */}
          <div
            style={{
              minWidth: 0,
              borderRadius: 12,
              border: '1px solid var(--border-subtle)',
              padding: '24px 18px',
              backgroundImage: 'radial-gradient(var(--border-subtle) 1.2px, transparent 1.2px)',
              backgroundSize: '18px 18px',
              backgroundColor: 'var(--bg-app)',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              minHeight: 620,
            }}
          >
            {/* Agent Header Node */}
            <div
              style={{
                width: '100%',
                maxWidth: 480,
                borderRadius: 12,
                padding: '12px 15px',
                background: 'var(--bg-surface)',
                border: `2px solid ${activeRole.color}`,
                boxShadow: `0 4px 18px ${activeRole.color}22`,
                display: 'flex',
                alignItems: 'center',
                gap: 12,
              }}
            >
              <div
                style={{
                  width: 38,
                  height: 38,
                  borderRadius: 10,
                  background: activeRole.color,
                  color: '#fff',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                <activeRole.Icon size={19} strokeWidth={2.1} />
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: '0.68rem', fontWeight: 700, textTransform: 'uppercase', color: activeRole.color }}>
                  {activeRole.flowType}
                </div>
                <div style={{ fontSize: '0.98rem', fontWeight: 700 }}>{activeRole.label}</div>
              </div>
              <span className="pill" style={{ fontSize: '0.71rem' }}>
                {roleModels[activeRole.id] || activePolicy?.tier || activeRole.defaultTier}
              </span>
            </div>

            {renderConnector(20)}

            {/* 2. REQUIRED SKILLS DROP-NODE */}
            <div
              data-drop-zone="required"
              onDragOver={(e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'copy';
                if (dragTargetZone !== 'required') {
                  setDragTargetZone('required');
                }
              }}
              onDragLeave={() => {
                if (dragTargetZone === 'required') {
                  setDragTargetZone(null);
                }
              }}
              onDrop={(e) => {
                e.preventDefault();
                const dropped = e.dataTransfer.getData('text/plain') || draggingSkill;
                setDragTargetZone(null);
                setDraggingSkill(null);
                if (dropped) {
                  assignSkillToZone(activeRole.id, dropped, 'required');
                }
              }}
              style={{
                width: '100%',
                maxWidth: 480,
                borderRadius: 12,
                padding: '14px 16px',
                background: 'var(--bg-surface)',
                border:
                  dragTargetZone === 'required'
                    ? `2px dashed ${activeRole.color}`
                    : `1.5px solid ${activeRole.color}66`,
                boxShadow: dragTargetZone === 'required' ? `0 0 0 4px ${activeRole.color}26` : undefined,
                transition: 'all 0.14s ease',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontWeight: 700, fontSize: '0.86rem' }}>
                  <Star size={15} strokeWidth={2.2} style={{ color: activeRole.color }} />
                  <span>Required Skills ({activeRequiredSkills.length})</span>
                </div>
                <span className="pill" style={{ fontSize: '0.65rem' }}>
                  Always Preloaded
                </span>
              </div>
              <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)', marginBottom: 10 }}>
                Drop skills here to inject full <code>SKILL.md</code> instructions directly into the system prompt on every run.
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, minHeight: 30, alignItems: 'center' }}>
                {activeRequiredSkills.length === 0 ? (
                  <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', fontStyle: 'italic' }}>
                    {draggingSkill ? `+ Drop "${draggingSkill}" here as Required` : 'Drag skills here to make them Required'}
                  </span>
                ) : (
                  activeRequiredSkills.map((sk) => renderDraggableSkillChip(sk, 'required'))
                )}
              </div>
            </div>

            {renderConnector(20)}

            {/* 3. OPTIONAL SKILLS DROP-NODE */}
            <div
              data-drop-zone="optional"
              onDragOver={(e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'copy';
                if (dragTargetZone !== 'optional') {
                  setDragTargetZone('optional');
                }
              }}
              onDragLeave={() => {
                if (dragTargetZone === 'optional') {
                  setDragTargetZone(null);
                }
              }}
              onDrop={(e) => {
                e.preventDefault();
                const dropped = e.dataTransfer.getData('text/plain') || draggingSkill;
                setDragTargetZone(null);
                setDraggingSkill(null);
                if (dropped) {
                  assignSkillToZone(activeRole.id, dropped, 'optional');
                }
              }}
              style={{
                width: '100%',
                maxWidth: 480,
                borderRadius: 12,
                padding: '14px 16px',
                background: 'var(--bg-surface)',
                border:
                  dragTargetZone === 'optional'
                    ? `2px dashed ${activeRole.color}`
                    : '1px solid var(--border-subtle)',
                boxShadow: dragTargetZone === 'optional' ? `0 0 0 4px ${activeRole.color}26` : undefined,
                transition: 'all 0.14s ease',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontWeight: 700, fontSize: '0.86rem' }}>
                  <Zap size={15} strokeWidth={2.1} style={{ color: '#14b8a6' }} />
                  <span>Optional Skills ({activeOptionalSkills.length})</span>
                </div>
                <span className="pill" style={{ fontSize: '0.65rem' }}>
                  On-Demand via load_skill
                </span>
              </div>
              <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)', marginBottom: 10 }}>
                Drop skills here so the agent sees a compact index and loads full content only when needed (saves tokens).
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, minHeight: 30, alignItems: 'center' }}>
                {activeOptionalSkills.length === 0 ? (
                  <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', fontStyle: 'italic' }}>
                    {draggingSkill ? `+ Drop "${draggingSkill}" here as Optional` : 'Drag skills here to make them Optional'}
                  </span>
                ) : (
                  activeOptionalSkills.map((sk) => renderDraggableSkillChip(sk, 'optional'))
                )}
              </div>
            </div>

            {renderConnector(20)}

            {/* 4. PROJECT RULES NODE */}
            <div
              role="button"
              tabIndex={0}
              onClick={() => rulesInputRef.current?.focus()}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  rulesInputRef.current?.focus();
                }
              }}
              style={{
                width: '100%',
                maxWidth: 480,
                borderRadius: 12,
                padding: '12px 16px',
                background: 'var(--bg-surface)',
                border: currentRulesText.trim()
                  ? `1.5px solid ${activeRole.color}77`
                  : '1px solid var(--border-subtle)',
                cursor: 'pointer',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontWeight: 700, fontSize: '0.84rem' }}>
                  <FileText size={14} strokeWidth={2.1} />
                  <span>Project Rules &amp; Instructions</span>
                </div>
                <span className="pill" style={{ fontSize: '0.65rem' }}>
                  {currentRulesText.trim() ? `~${approxRuleTokens} tokens` : 'None'}
                </span>
              </div>
              <div
                style={{
                  fontSize: '0.75rem',
                  color: currentRulesText.trim() ? 'var(--text-secondary)' : 'var(--text-muted)',
                  fontStyle: currentRulesText.trim() ? 'normal' : 'italic',
                  whiteSpace: 'pre-wrap',
                }}
              >
                {currentRulesText.trim()
                  ? currentRulesText.trim().slice(0, 160) + (currentRulesText.trim().length > 160 ? '...' : '')
                  : 'Click to edit custom project instructions in the right panel...'}
              </div>
            </div>

            {renderConnector(20)}

            {/* 5. SECURITY GUARDRAILS NODE (Read-only) */}
            {activePolicy && (
              <>
                <div
                  style={{
                    width: '100%',
                    maxWidth: 480,
                    boxSizing: 'border-box',
                    borderRadius: 12,
                    padding: '12px 16px',
                    background: 'rgba(127,127,127,0.06)',
                    border: '1px solid var(--border-subtle)',
                    fontSize: '0.75rem',
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      flexWrap: 'wrap',
                      gap: 6,
                      marginBottom: 8,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700 }}>
                      <Lock size={13} strokeWidth={2.1} />
                      <span>Security Guardrails</span>
                    </div>
                    <span className="pill" style={{ fontSize: '0.64rem' }}>
                      Enforced in code &middot; Read-only
                    </span>
                  </div>

                  <div style={{ marginBottom: activePolicy.allowedSfOperations.length > 0 ? 8 : 0 }}>
                    <div style={{ fontWeight: 700, marginBottom: 5, color: 'var(--text-secondary)' }}>
                      Allowed Tools
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                      {activePolicy.allowedTools.map((t) => (
                        <code
                          key={t}
                          style={{
                            display: 'inline-block',
                            padding: '2px 7px',
                            borderRadius: 5,
                            background: 'var(--bg-surface)',
                            border: '1px solid var(--border-subtle)',
                            fontSize: '0.71rem',
                            wordBreak: 'break-word',
                            overflowWrap: 'anywhere',
                          }}
                        >
                          {t}
                        </code>
                      ))}
                    </div>
                  </div>

                  {activePolicy.allowedSfOperations.length > 0 && (
                    <div>
                      <div style={{ fontWeight: 700, marginBottom: 5, color: 'var(--text-secondary)' }}>
                        SF CLI Operations
                      </div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                        {activePolicy.allowedSfOperations.map((op) => (
                          <code
                            key={op}
                            style={{
                              display: 'inline-block',
                              padding: '2px 7px',
                              borderRadius: 5,
                              background: 'var(--bg-surface)',
                              border: '1px solid var(--border-subtle)',
                              fontSize: '0.71rem',
                              wordBreak: 'break-word',
                              overflowWrap: 'anywhere',
                            }}
                          >
                            {op}
                          </code>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                <div
                  style={{
                    marginTop: 12,
                    padding: 10,
                    borderRadius: 8,
                    background: 'var(--bg-subtle)',
                    border: '1px solid var(--border-subtle)',
                    fontSize: '0.78rem',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      marginBottom: 8,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700 }}>
                      <Plug size={13} strokeWidth={2.1} />
                      <span>Connected MCP Integrations</span>
                    </div>
                    <span className="pill" style={{ fontSize: '0.64rem' }}>
                      Synced with MCP Servers
                    </span>
                  </div>

                  {mcpServers.length === 0 ? (
                    <div style={{ color: 'var(--text-muted)', fontSize: '0.75rem' }}>
                      No MCP servers configured yet. Add one in the <strong>MCP Servers</strong> tab to connect it to roles.
                    </div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {mcpServers.map((srv) => {
                        const roleId = activeRole.id as SddRole;
                        const lockReason = getMcpLockReason(srv, roleId);
                        const enabled = isMcpEnabledForRole(srv, roleId);
                        return (
                          <div
                            key={srv.name}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 8,
                              padding: '6px 8px',
                              borderRadius: 6,
                              background: 'var(--bg-surface)',
                              border: '1px solid var(--border-subtle)',
                            }}
                          >
                            <div style={{ minWidth: 0 }}>
                              <div style={{ fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
                                <span>{srv.name}</span>
                                <span className="pill" style={{ fontSize: '0.62rem' }}>
                                  {srv.transport}
                                </span>
                              </div>
                              {lockReason && (
                                <div style={{ color: 'var(--text-muted)', fontSize: '0.7rem', marginTop: 2 }}>
                                  {lockReason}
                                </div>
                              )}
                            </div>
                            {lockReason ? (
                              <span
                                className="pill"
                                title={lockReason}
                                style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: '0.66rem' }}
                              >
                                <Lock size={11} />
                                <span>Locked</span>
                              </span>
                            ) : (
                              <ToggleSwitch
                                checked={enabled}
                                disabled={mcpSavingName === srv.name}
                                label={`Toggle ${srv.name} for ${activeRole.label}`}
                                onCheckedChange={(checked) => void toggleMcpForRole(srv, roleId, checked)}
                              />
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* 6. PER-FLOW PERMISSIONS CARD */}
                {(() => {
                  const currentFlowOverride = flowPolicies[selectedFlowId]?.[activeRole.id];
                  const baseTools = activePolicy.allowedTools || [];
                  const baseOps = activePolicy.allowedSfOperations || [];
                  const addTools = currentFlowOverride?.addTools || [];
                  const removeTools = currentFlowOverride?.removeTools || [];
                  const addOps = currentFlowOverride?.addSfOperations || [];
                  const removeOps = currentFlowOverride?.removeSfOperations || [];
                  const effectiveTools = Array.from(
                    new Set([...baseTools, ...addTools].filter((t) => !removeTools.includes(t)))
                  ).filter((t) => activeRole.id === 'deploy-manager' || t !== 'sf_deploy');
                  const effectiveOps = Array.from(
                    new Set([...baseOps, ...addOps].filter((op) => !removeOps.includes(op)))
                  );
                  const flowExtraInstructions = currentFlowOverride?.extraInstructions || '';
                  const selectedFlowLabel =
                    FLOW_POLICY_OPTIONS.find((f) => f.value === selectedFlowId)?.label || selectedFlowId;
                  const roleFlowDirty = isRoleFlowPolicyModified(activeRole.id);

                  return (
                    <div
                      data-section="flow-permissions"
                      style={{
                        width: '100%',
                        maxWidth: 480,
                        boxSizing: 'border-box',
                        marginTop: 12,
                        borderRadius: 12,
                        padding: '12px 16px',
                        background: 'var(--bg-surface)',
                        border: roleFlowDirty
                          ? `1.5px solid ${activeRole.color}88`
                          : '1px solid var(--border-subtle)',
                        fontSize: '0.76rem',
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => setFlowPermissionsOpen((prev) => !prev)}
                        aria-expanded={flowPermissionsOpen}
                        style={{
                          width: '100%',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          background: 'transparent',
                          border: 'none',
                          padding: 0,
                          color: 'inherit',
                          cursor: 'pointer',
                          textAlign: 'left',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, fontSize: '0.84rem' }}>
                          {flowPermissionsOpen ? (
                            <ChevronDown size={14} strokeWidth={2.2} />
                          ) : (
                            <ChevronRight size={14} strokeWidth={2.2} />
                          )}
                          <SlidersHorizontal size={14} strokeWidth={2.1} style={{ color: activeRole.color }} />
                          <span>Flow Permissions</span>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          {roleFlowDirty && (
                            <span className="pill pill-open" style={{ fontSize: '0.64rem' }}>
                              Modified
                            </span>
                          )}
                          <span className="pill" style={{ fontSize: '0.64rem' }}>
                            {effectiveTools.length} tools &middot; {effectiveOps.length} SF ops
                          </span>
                        </div>
                      </button>

                      {flowPermissionsOpen && (
                        <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 12 }}>
                          <div>
                            <label
                              htmlFor="flowPermissionsSelector"
                              style={{ display: 'block', fontSize: '0.73rem', fontWeight: 600, marginBottom: 4 }}
                            >
                              Target Flow
                            </label>
                            <Select
                              id="flowPermissionsSelector"
                              value={selectedFlowId}
                              onValueChange={(nextFlow) => {
                                setSelectedFlowId(nextFlow);
                                setFlowPermissionsSavedNotice(false);
                              }}
                              options={FLOW_POLICY_OPTIONS}
                            />
                          </div>

                          <div>
                            <div
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                marginBottom: 6,
                              }}
                            >
                              <span style={{ fontWeight: 700, color: 'var(--text-secondary)' }}>
                                Tool Overrides ({selectedFlowLabel})
                              </span>
                              <span style={{ fontSize: '0.68rem', color: 'var(--text-muted)' }}>
                                Click to grant or revoke
                              </span>
                            </div>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                              {COMMON_TOGGLEABLE_TOOLS.map((tool) => {
                                const enabled = effectiveTools.includes(tool);
                                const isAdded = addTools.includes(tool);
                                const isRemoved = removeTools.includes(tool);
                                return (
                                  <button
                                    key={tool}
                                    type="button"
                                    aria-pressed={enabled}
                                    data-flow-tool-pill={tool}
                                    onClick={() => toggleFlowTool(selectedFlowId, activeRole.id, tool)}
                                    style={{
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      gap: 4,
                                      padding: '3px 8px',
                                      borderRadius: 999,
                                      fontSize: '0.71rem',
                                      fontFamily: 'var(--font-mono, monospace)',
                                      cursor: 'pointer',
                                      background: enabled ? `${activeRole.color}22` : 'var(--bg-surface-2)',
                                      border: enabled
                                        ? `1px solid ${activeRole.color}`
                                        : isRemoved
                                          ? '1px dashed rgba(239, 68, 68, 0.65)'
                                          : '1px solid var(--border-subtle)',
                                      color: enabled ? 'var(--text-primary)' : 'var(--text-muted)',
                                      textDecoration: isRemoved ? 'line-through' : 'none',
                                    }}
                                    title={
                                      isAdded
                                        ? `Added for ${selectedFlowLabel} — click to revert`
                                        : isRemoved
                                          ? `Removed for ${selectedFlowLabel} — click to restore`
                                          : enabled
                                            ? `Enabled by default — click to remove for ${selectedFlowLabel}`
                                            : `Not enabled by default — click to add for ${selectedFlowLabel}`
                                    }
                                  >
                                    {enabled ? <Check size={10} strokeWidth={2.4} /> : <span>+</span>}
                                    <span>{tool}</span>
                                  </button>
                                );
                              })}

                              {/* Hard security lock indicator for sf_deploy */}
                              <span
                                data-flow-tool-locked="sf_deploy"
                                title="sf_deploy is locked to deploy-manager by security policy and cannot be granted to other roles"
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 4,
                                  padding: '3px 8px',
                                  borderRadius: 999,
                                  fontSize: '0.71rem',
                                  fontFamily: 'var(--font-mono, monospace)',
                                  background:
                                    activeRole.id === 'deploy-manager'
                                      ? 'rgba(16, 185, 129, 0.16)'
                                      : 'rgba(127, 127, 127, 0.1)',
                                  border:
                                    activeRole.id === 'deploy-manager'
                                      ? '1px solid rgba(16, 185, 129, 0.6)'
                                      : '1px solid var(--border-subtle)',
                                  color: 'var(--text-muted)',
                                  cursor: 'not-allowed',
                                }}
                              >
                                <Lock size={10} strokeWidth={2.2} />
                                <span>sf_deploy</span>
                                <span style={{ fontFamily: 'inherit', fontSize: '0.64rem', opacity: 0.85 }}>
                                  (locked to deploy-manager)
                                </span>
                              </span>
                            </div>
                          </div>

                          <div>
                            <div
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                marginBottom: 6,
                              }}
                            >
                              <span style={{ fontWeight: 700, color: 'var(--text-secondary)' }}>
                                SF CLI Operation Overrides
                              </span>
                              <span style={{ fontSize: '0.68rem', color: 'var(--text-muted)' }}>
                                Effective: {effectiveOps.length}
                              </span>
                            </div>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                              {COMMON_TOGGLEABLE_SF_OPS.map((op) => {
                                const enabled = effectiveOps.includes(op);
                                const isAdded = addOps.includes(op);
                                const isRemoved = removeOps.includes(op);
                                return (
                                  <button
                                    key={op}
                                    type="button"
                                    aria-pressed={enabled}
                                    data-flow-sfop-pill={op}
                                    onClick={() => toggleFlowSfOp(selectedFlowId, activeRole.id, op)}
                                    style={{
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      gap: 4,
                                      padding: '3px 8px',
                                      borderRadius: 999,
                                      fontSize: '0.71rem',
                                      fontFamily: 'var(--font-mono, monospace)',
                                      cursor: 'pointer',
                                      background: enabled ? `${activeRole.color}22` : 'var(--bg-surface-2)',
                                      border: enabled
                                        ? `1px solid ${activeRole.color}`
                                        : isRemoved
                                          ? '1px dashed rgba(239, 68, 68, 0.65)'
                                          : '1px solid var(--border-subtle)',
                                      color: enabled ? 'var(--text-primary)' : 'var(--text-muted)',
                                      textDecoration: isRemoved ? 'line-through' : 'none',
                                    }}
                                    title={
                                      isAdded
                                        ? `Added for ${selectedFlowLabel} — click to revert`
                                        : isRemoved
                                          ? `Removed for ${selectedFlowLabel} — click to restore`
                                          : enabled
                                            ? `Enabled by default — click to remove for ${selectedFlowLabel}`
                                            : `Not enabled by default — click to add for ${selectedFlowLabel}`
                                    }
                                  >
                                    {enabled ? <Check size={10} strokeWidth={2.4} /> : <span>+</span>}
                                    <span>{op}</span>
                                  </button>
                                );
                              })}
                            </div>
                          </div>

                          <div>
                            <label
                              htmlFor="flowPermissionsExtraInstructions"
                              style={{ display: 'block', fontSize: '0.73rem', fontWeight: 600, marginBottom: 4 }}
                            >
                              Flow-Specific Extra Instructions ({selectedFlowLabel})
                            </label>
                            <textarea
                              id="flowPermissionsExtraInstructions"
                              rows={3}
                              placeholder={`Optional instructions appended to ${activeRole.label} only when running ${selectedFlowLabel}...`}
                              value={flowExtraInstructions}
                              onChange={(e) => {
                                const nextVal = e.target.value;
                                updateFlowRolePolicy(selectedFlowId, activeRole.id, (pol) => ({
                                  ...pol,
                                  extraInstructions: nextVal,
                                }));
                              }}
                              style={{ width: '100%', fontSize: '0.76rem' }}
                            />
                          </div>

                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 8,
                              paddingTop: 6,
                              borderTop: '1px solid var(--border-subtle)',
                            }}
                          >
                            <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>
                              {flowPermissionsSavedNotice
                                ? `Saved to flows.${selectedFlowId}.agentPolicies.${activeRole.id}`
                                : `Saves to config.flows["${selectedFlowId}"].agentPolicies["${activeRole.id}"]`}
                            </span>
                            <button
                              id="saveFlowPermissionsBtn"
                              type="button"
                              className="btn-primary btn-xs btn-with-icon"
                              disabled={savingFlowPermissions || !roleFlowDirty}
                              onClick={() => void persistFlowPermissions()}
                            >
                              <Check size={12} strokeWidth={2.2} />
                              <span>{savingFlowPermissions ? 'Saving...' : 'Save Flow Permissions'}</span>
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })()}
              </>
            )}
          </div>

          {/* RIGHT: Agent Properties & Rules Inspector */}
          <div className="subcard" style={{ padding: 14, minWidth: 0 }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                paddingBottom: 10,
                borderBottom: '1px solid var(--border-subtle)',
                marginBottom: 12,
              }}
            >
              <div
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: 8,
                  background: activeRole.color,
                  color: '#fff',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                <activeRole.Icon size={16} strokeWidth={2.1} />
              </div>
              <div>
                <div style={{ fontSize: '0.68rem', fontWeight: 700, textTransform: 'uppercase', color: activeRole.color }}>
                  Agent Properties
                </div>
                <div style={{ fontWeight: 700, fontSize: '0.94rem' }}>{activeRole.label}</div>
              </div>
            </div>

            <div style={{ marginBottom: 14 }}>
              <label htmlFor="flowInspectorModelSelect">LLM Model Override</label>
              <Select
                id="flowInspectorModelSelect"
                value={roleModels[activeRole.id] || ''}
                onValueChange={(val) =>
                  setRoleModels((prev) => ({
                    ...prev,
                    [activeRole.id]: val,
                  }))
                }
                options={[
                  {
                    value: '',
                    label: `Default (${activePolicy?.tier || activeRole.defaultTier} tier)`,
                  },
                  ...availableModels.map((m) => ({ value: m.id, label: m.label || m.id })),
                ]}
              />
            </div>

            <div style={{ marginBottom: 14 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
                <label htmlFor="agentsViewExtraInstructions" style={{ margin: 0 }}>
                  Project Rules &amp; Instructions
                </label>
                {approxRuleTokens > 0 && (
                  <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>
                    ~{approxRuleTokens} tokens
                  </span>
                )}
              </div>
              <textarea
                ref={rulesInputRef}
                id="agentsViewExtraInstructions"
                rows={6}
                placeholder="Optional project rules appended to this agent's system prompt (e.g. naming conventions, Nebula Logger, trigger patterns)..."
                value={currentRulesText}
                onChange={(e) =>
                  setRoleInstructions((prev) => ({
                    ...prev,
                    [activeRole.id]: e.target.value,
                  }))
                }
              />
            </div>

            <div
              style={{
                padding: 10,
                borderRadius: 8,
                background: 'var(--bg-surface)',
                border: '1px solid var(--border-subtle)',
                fontSize: '0.76rem',
                marginBottom: 12,
              }}
            >
              <strong style={{ display: 'block', marginBottom: 6 }}>Effective Configuration Summary</strong>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 3 }}>
                <span style={{ color: 'var(--text-muted)' }}>Preloaded (Required):</span>
                <strong>{activeRequiredSkills.length} skills</strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 3 }}>
                <span style={{ color: 'var(--text-muted)' }}>Indexed (Optional):</span>
                <strong>{activeOptionalSkills.length} skills</strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span style={{ color: 'var(--text-muted)' }}>Globally Disabled Skills:</span>
                <strong>{disabledSkills.length}</strong>
              </div>
            </div>

            {disabledSkills.length > 0 && (
              <div
                style={{
                  padding: 10,
                  borderRadius: 8,
                  background: 'rgba(245,158,11,0.08)',
                  border: '1px solid rgba(245,158,11,0.3)',
                  fontSize: '0.74rem',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                  <span>
                    <strong>{disabledSkills.length}</strong> globally disabled skill(s)
                  </span>
                  <button
                    type="button"
                    className="btn-secondary btn-xs"
                    onClick={() => setDisabledSkills([])}
                  >
                    Re-enable all
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Skill Content Preview Modal */}
      <Dialog.Root
        open={Boolean(previewSkill)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setPreviewSkill(null);
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="imp-radix-overlay" />
          <Dialog.Content
            className="app-modal app-modal-lg"
            aria-describedby={undefined}
            style={{ maxWidth: 820, width: '92vw', maxHeight: '85vh', display: 'flex', flexDirection: 'column' }}
          >
            <div className="app-modal-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <Sparkles size={17} strokeWidth={2.1} style={{ color: activeRole.color }} />
                <Dialog.Title className="app-modal-title" style={{ margin: 0 }}>
                  Skill: {previewSkill}
                </Dialog.Title>
                <span className="pill" style={{ fontSize: '0.68rem' }}>
                  {previewFile}
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <button
                  type="button"
                  className="btn-secondary btn-xs"
                  onClick={() => setPreviewRaw((v) => !v)}
                >
                  {previewRaw ? 'Rendered Markdown' : 'Raw Source'}
                </button>
                <Dialog.Close asChild>
                  <button className="icon-btn" type="button" aria-label="Close">
                    <X size={16} strokeWidth={2} />
                  </button>
                </Dialog.Close>
              </div>
            </div>

            {previewResources.length > 1 && previewSkill && (
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: 6,
                  padding: '8px 16px',
                  borderBottom: '1px solid var(--border-subtle)',
                  background: 'var(--bg-surface-2)',
                }}
              >
                {previewResources.map((file) => (
                  <button
                    key={file}
                    type="button"
                    className={`btn-secondary btn-xs${previewFile === file ? ' active' : ''}`}
                    style={{
                      fontSize: '0.7rem',
                      borderColor: previewFile === file ? activeRole.color : undefined,
                    }}
                    onClick={() => void openSkillPreview(previewSkill, file)}
                  >
                    {file}
                  </button>
                ))}
              </div>
            )}

            <div className="app-modal-body" style={{ overflowY: 'auto', padding: 18, flex: 1 }}>
              {previewLoading ? (
                <div style={{ fontSize: '0.84rem', color: 'var(--text-muted)' }}>Loading skill content...</div>
              ) : previewRaw ? (
                <pre
                  style={{
                    margin: 0,
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                    fontSize: '0.78rem',
                    lineHeight: 1.5,
                    fontFamily: 'var(--font-mono, monospace)',
                  }}
                >
                  {previewContent}
                </pre>
              ) : (
                <MarkdownView content={previewContent} className="markdown-body" />
              )}
            </div>

            <div className="app-modal-footer">
              {previewSkill && !codeRequiredSet.has(previewSkill) && (
                <div style={{ display: 'flex', gap: 8, marginRight: 'auto' }}>
                  <button
                    type="button"
                    className="btn-secondary btn-sm"
                    disabled={allRequiredSet.has(previewSkill)}
                    onClick={() => assignSkillToZone(activeRole.id, previewSkill, 'required')}
                  >
                    {allRequiredSet.has(previewSkill) ? '★ Already Required' : '+ Set as Required'}
                  </button>
                  <button
                    type="button"
                    className="btn-secondary btn-sm"
                    disabled={!allRequiredSet.has(previewSkill) && activeOptionalSkills.includes(previewSkill)}
                    onClick={() => assignSkillToZone(activeRole.id, previewSkill, 'optional')}
                  >
                    {!allRequiredSet.has(previewSkill) && activeOptionalSkills.includes(previewSkill)
                      ? '⚡ Already Optional'
                      : '+ Set as Optional'}
                  </button>
                </div>
              )}
              <Dialog.Close asChild>
                <button type="button" className="btn-primary btn-sm">
                  Close
                </button>
              </Dialog.Close>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </section>
  );
};
