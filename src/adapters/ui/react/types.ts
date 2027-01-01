import type { SddRole } from '../../../config/agentPolicies';
import type { HarnessConfig } from '../../../config/schemas/qualityConfig';
import type { ContextWindowBreakdown } from '../../../core/contextWindow';
import type { ImprovementProposal } from '../../../core/improvementStore';
import type { FlowMode, SpecSession, SpecSummary } from '../../../core/specStore';
import type { WorkflowUsageSummary } from '../../../core/usageTracker';
import type { EvalSuiteReport } from '../../../evals/evalRunner';
import type { ConfiguredProviderOption, ProviderModelOption } from '../../../providers/providerFactory';
import type { SfOrgInfo } from '../../../tools/sfOrgUtils';
import type {
  AgentActivityItem,
  EvalScenarioMeta,
  GateRequestEvent,
  ModelUsageInfo,
  PackageStatusInfo,
  ToolActivityInfo,
  UiEvent,
} from '../uiEvents';

export type NavKey =
  | 'launcher'
  | 'factory'
  | 'history'
  | 'history-design'
  | 'history-prototype'
  | 'run'
  | 'sandbox'
  | 'mcp'
  | 'routing'
  | 'agents'
  | 'allowlist'
  | 'writepaths'
  | 'improvements';
export type RunTabKey = 'feed' | 'tools' | 'overview' | 'dag' | 'tests' | 'review' | 'context';
export type SettingsTabKey = 'capabilities' | 'provider' | 'budgets' | 'factory' | 'quality' | 'onepassword';

export interface McpServerConfigItem {
  name: string;
  transport: 'stdio' | 'http';
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
  disabled?: boolean;
  toolPermissions?: 'auto-allow' | 'require-approval';
  agentScope?: SddRole[];
  sourceFile?: '.mcp.json' | '.vscode/mcp.json';
}

export interface SkillMetaItem {
  name: string;
  description: string;
}

export interface RolePolicySummary {
  requiredSkills: string[];
  allowedOptionalSkills: string[];
  allowedTools: string[];
  allowedSfOperations: string[];
  tier: string;
}

export interface ToastItem {
  id: string;
  message: string;
  variant: 'info' | 'success' | 'error';
}

export interface AttachedFileItem {
  name: string;
  content: string;
}

export interface FlowMetadataUi {
  id: string;
  name: string;
  description: string;
  kind: string;
  supportsWorktrees: boolean;
  supportsResume: boolean;
  supportsSpecToPr: boolean;
  uiHints?: {
    launcherTitle?: string;
    thinkingLabel?: string;
    bannerLabel?: string;
  };
}

export interface FlowModeConfig {
  id: FlowMode;
  name: string;
  subtitle: string;
  buttonLabel: string;
  cardTitle: string;
  promptLabel: string;
  promptPlaceholder: string;
  endpointTag: string;
  showOrgBranch: boolean;
  showSkipTests: boolean;
}

export const FLOW_MODES: Record<FlowMode, FlowModeConfig> = {
  sdd: {
    id: 'sdd',
    name: 'SDD Flow',
    subtitle: 'Spec-Driven Development',
    buttonLabel: 'Start SDD Flow',
    cardTitle: 'SDD Flow — Configuration',
    promptLabel: 'What would you like to build or change in Salesforce?',
    promptPlaceholder:
      "Example: When an Account's AnnualRevenue is updated to >= 1,000,000, automatically set Customer_Tier__c to Gold and notify the Account Owner.",
    endpointTag: '6-Agent Pipeline',
    showOrgBranch: true,
    showSkipTests: true,
  },
  'system-design': {
    id: 'system-design',
    name: 'Factory Spec',
    subtitle: 'Spec & Architecture',
    buttonLabel: 'Start Spec Builder',
    cardTitle: 'Factory Spec — Interactive Spec Builder',
    promptLabel: 'Describe the feature or problem you want to turn into a Factory Spec',
    promptPlaceholder:
      'Example: Build an Order to ERP integration using Platform Events with retry handling and status tracking...',
    endpointTag: 'Spec → Factory',
    showOrgBranch: true,
    showSkipTests: false,
  },
  'build-on-the-go': {
    id: 'build-on-the-go',
    name: 'Build on the Go',
    subtitle: 'Prototyping',
    buttonLabel: 'Start Build on the Go',
    cardTitle: 'Build on the Go — Rapid Prototype',
    promptLabel: 'Describe what you want to quickly prototype or test',
    promptPlaceholder:
      'Example: Build a quick LWC component showing open Cases for an Account with inline status updates...',
    endpointTag: 'Rapid Prototype',
    showOrgBranch: true,
    showSkipTests: true,
  },
};

export interface AppState {
  initialized: boolean;
  theme: 'light' | 'dark' | 'cyberpunk';
  sidebarCollapsed: boolean;
  mobileMenuOpen: boolean;
  activeNav: NavKey;
  activeRunTab: RunTabKey;
  selectedFlowMode: FlowMode;
  activeRunFlowMode: FlowMode;
  workspaceRoot: string;
  isSalesforceProject: boolean;
  orgs: SfOrgInfo[];
  branches: string[];
  currentBranch?: string;
  specs: SpecSummary[];
  activeSpecId: string | null;
  activeSpec: SpecSession | null;
  qualityConfig: HarnessConfig | undefined;
  modelOverride?: string;
  availableProviders: ConfiguredProviderOption[];
  availableModels: ProviderModelOption[];
  availableSkills?: SkillMetaItem[];
  rolePolicies?: Record<string, RolePolicySummary>;
  evalScenarios: EvalScenarioMeta[];
  latestEvalReport?: EvalSuiteReport;
  isEvalRunning: boolean;
  evalProgressMsg: string;
  improvements: ImprovementProposal[];
  isRunning: boolean;
  badgeState: '' | 'running' | 'waiting' | 'done' | 'error';
  badgeText: string;
  liveStatus: string;
  stageIndex: number;
  cycle: { cycle: number; maxCycles: number } | null;
  rawFeed: string;
  packageStatuses: PackageStatusInfo[];
  toolActivities: ToolActivityInfo[];
  agentActivities: AgentActivityItem[];
  modelUsages: ModelUsageInfo[];
  usageSummary: WorkflowUsageSummary | null;
  contextWindows: ContextWindowBreakdown[];
  activeGate: GateRequestEvent | null;
  gateMinimized: boolean;
  settingsOpen: boolean;
  activeSettingsTab: SettingsTabKey;
  dockerStatus: { available: boolean; detail?: string } | null;
  onePasswordStatus: { available: boolean; signedIn?: boolean; detail?: string } | null;
  toasts: ToastItem[];
}

export type {
  AgentActivityItem,
  ContextWindowBreakdown,
  ConfiguredProviderOption,
  EvalScenarioMeta,
  EvalSuiteReport,
  FlowMode,
  GateRequestEvent,
  HarnessConfig,
  ImprovementProposal,
  ModelUsageInfo,
  PackageStatusInfo,
  ProviderModelOption,
  SddRole,
  SfOrgInfo,
  SpecSession,
  SpecSummary,
  ToolActivityInfo,
  UiEvent,
  WorkflowUsageSummary,
};
