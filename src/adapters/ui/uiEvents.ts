import type { SddRole } from '../../config/agentPolicies';
import { HarnessConfig } from '../../config/schemas/qualityConfig';
import { ContextWindowBreakdown } from '../../core/contextWindow';
import { ImprovementProposal } from '../../core/improvementStore';
import type { FactoryJob } from '../../core/jobQueue';
import type { RoutingDecision } from '../../core/modelRouter';
import { FlowMode, SpecSession, SpecSummary } from '../../core/specStore';
import { WorkflowUsageSummary } from '../../core/usageTracker';
import type { WorkerPoolStatus } from '../../core/workerPool';
import { EvalSuiteReport } from '../../evals/evalRunner';
import { ConfiguredProviderOption, ProviderModelOption } from '../../providers/providerFactory';
import { SfOrgInfo } from '../../tools/sfCliTool';

export interface EvalScenarioMeta {
  id: string;
  title: string;
  domain: string;
  featureRequest: string;
}

export interface PackageStatusInfo {
  packageId: string;
  kind: 'developer' | 'tester';
  title: string;
  specialty?: string;
  status: 'pending' | 'running' | 'passed' | 'failed';
  cycle: number;
  errorSummary?: string;
}

export interface ToolActivityInfo {
  id: string;
  role: string;
  packageId?: string;
  toolName: string;
  summary: string;
  status: 'running' | 'done' | 'error';
  durationMs?: number;
  timestamp: string;
}

export interface ModelUsageInfo {
  role: string;
  packageId?: string;
  tier: 'fast' | 'standard' | 'reasoning';
  model: string;
  timestamp: string;
  routingDecision?: RoutingDecision;
}

export interface AgentActivityItem {
  id: string;
  timestamp: string;
  role: string;
  packageId?: string;
  kind: 'status' | 'model' | 'tool' | 'package' | 'turn' | 'reasoning';
  status?: 'running' | 'done' | 'error';
  title: string;
  detail?: string;
  durationMs?: number;
}

export type GateRequestEvent = {
  type: 'gate_request';
  gateId: string;
  kind: 'approval' | 'review' | 'input';
  title: string;
  description: string;
  choices?: string[];
  defaultValue?: string;
  allowCustom?: boolean;
  isDeployGate?: boolean;
  isOrgSelectionGate?: boolean;
  isInteractiveChat?: boolean;
  prUrl?: string;
};

export type UiEvent =
  | {
      type: 'context';
      workspaceRoot: string;
      isSalesforceProject?: boolean;
      orgs: SfOrgInfo[];
      branches: string[];
      currentBranch?: string;
      specs: SpecSummary[];
      qualityConfig?: HarnessConfig;
      modelOverride?: string;
      availableProviders?: ConfiguredProviderOption[];
      availableModels?: ProviderModelOption[];
      availableSkills?: Array<{ name: string; description: string }>;
      rolePolicies?: Record<
        string,
        {
          requiredSkills: string[];
          allowedOptionalSkills: string[];
          allowedTools: string[];
          allowedSfOperations: string[];
          tier: string;
        }
      >;
      evalScenarios?: EvalScenarioMeta[];
      latestEvalReport?: EvalSuiteReport;
      improvements?: ImprovementProposal[];
    }
  | { type: 'specs_updated'; specs: SpecSummary[] }
  | { type: 'orgs_updated'; orgs: SfOrgInfo[] }
  | { type: 'factory_updated'; jobs: FactoryJob[]; worker: WorkerPoolStatus }
  | { type: 'improvements_updated'; proposals: ImprovementProposal[] }
  | { type: 'evaluation_started'; runId: string }
  | { type: 'evaluation_finished'; runId: string; createdCount: number; skippedReason?: string; error?: string }
  | { type: 'spec_loaded'; spec: SpecSession }
  | { type: 'spec_updated'; spec: SpecSession }
  | { type: 'run_started'; featureRequest: string; flowMode?: FlowMode; agentRole?: SddRole; resumeSpecId?: string; skipTests?: boolean }
  | { type: 'status'; message: string; stageIndex: number }
  | { type: 'markdown'; chunk: string }
  | { type: 'cycle_update'; cycle: number; maxCycles: number }
  | ({ type: 'package_status' } & PackageStatusInfo)
  | ({ type: 'tool_activity' } & ToolActivityInfo)
  | {
      type: 'reasoning_activity';
      id: string;
      role: string;
      packageId?: string;
      text: string;
      status: 'running' | 'done';
      timestamp: string;
    }
  | ({ type: 'model_used' } & ModelUsageInfo)
  | { type: 'agent_activity'; item: AgentActivityItem }
  | { type: 'workflow_usage'; usage: WorkflowUsageSummary }
  | { type: 'context_window'; breakdown: ContextWindowBreakdown }
  | GateRequestEvent
  | { type: 'gate_resolved'; gateId: string }
  | { type: 'run_finished'; success: boolean; error?: string; aborted?: boolean }
  | { type: 'eval_started'; scenarioIds: string[]; provider: string }
  | { type: 'eval_progress'; message: string }
  | {
      type: 'eval_finished';
      success: boolean;
      report?: EvalSuiteReport;
      markdownPath?: string;
      jsonPath?: string;
      error?: string;
    }
  | {
      type: 'snapshot';
      isRunning: boolean;
      rawFeed: string;
      stageIndex: number;
      liveStatus: string;
      activeSpec?: SpecSession;
      activeGate?: GateRequestEvent;
      packageStatuses: PackageStatusInfo[];
      toolActivities: ToolActivityInfo[];
      modelUsages?: ModelUsageInfo[];
      agentActivities?: AgentActivityItem[];
      usageSummary?: WorkflowUsageSummary;
      contextWindows?: ContextWindowBreakdown[];
      cycle?: { cycle: number; maxCycles: number };
    };
