import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { z } from 'zod';
import { getProjectDataDir } from '../../core/harnessPaths';

const ToolIdSchema = z
  .string()
  .regex(/^[a-z0-9-]+$/, 'Tool ID must contain only lowercase letters, digits, and hyphens');

const BaseToolFields = {
  id: ToolIdSchema,
  name: z.string().min(2),
  enabled: z.boolean().default(true),
  autoRunBeforeReview: z.boolean().default(true),
  timeoutMs: z.number().int().min(5000).max(600_000).default(120_000),
};

export const SonarQubeToolConfigSchema = z.object({
  ...BaseToolFields,
  preset: z.literal('sonarqube'),
  mode: z.enum(['api', 'scanner']).default('api'),
  hostUrl: z.string().url(),
  projectKey: z.string().min(1),
  organization: z.string().min(1).optional(),
  tokenEnvVar: z
    .string()
    .regex(/^[A-Z0-9_]+$/, 'tokenEnvVar must be an uppercase environment variable name')
    .default('SONAR_TOKEN'),
  onePasswordRef: z
    .string()
    .regex(
      /^op:\/\/[a-zA-Z0-9._ -]+\/[a-zA-Z0-9._ -]+(\/[a-zA-Z0-9._ -]+)+$/,
      'onePasswordRef must be a valid op://vault/item/field secret reference'
    )
    .optional(),
  sources: z.string().min(1).default('force-app'),
});

export const SfCodeAnalyzerToolConfigSchema = z.object({
  ...BaseToolFields,
  preset: z.literal('sf-code-analyzer'),
  ruleSelector: z.string().min(1).default('Recommended'),
  severityThreshold: z.number().int().min(1).max(5).default(3),
  projectWideContext: z.boolean().optional(),
  timeoutMs: z.number().int().min(5000).max(600_000).default(180_000),
});

export const PmdToolConfigSchema = z.object({
  ...BaseToolFields,
  preset: z.literal('pmd'),
  ruleset: z.string().min(1),
  command: z.string().min(1).default('pmd'),
});

export const EslintToolConfigSchema = z.object({
  ...BaseToolFields,
  preset: z.literal('eslint'),
  command: z.string().min(1).default('npx'),
  extraArgs: z.array(z.string()).default([]),
});

export const CustomQualityToolConfigSchema = z.object({
  ...BaseToolFields,
  preset: z.literal('custom'),
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
  workingDir: z
    .string()
    .refine((d) => !d.includes('..') && !path.isAbsolute(d), 'workingDir must be workspace-relative without ".."')
    .optional(),
});

export const QualityToolConfigSchema = z.discriminatedUnion('preset', [
  SonarQubeToolConfigSchema,
  SfCodeAnalyzerToolConfigSchema,
  PmdToolConfigSchema,
  EslintToolConfigSchema,
  CustomQualityToolConfigSchema,
]);

export const RetryLimitsSchema = z.object({
  jsonSchemaAttempts: z.number().int().min(1).max(10).default(3),
  devTestCycles: z.number().int().min(1).max(10).default(3),
  reviewRounds: z.number().int().min(1).max(5).default(2),
  reviewRepairCycles: z.number().int().min(1).max(10).default(2),
});

export const DEFAULT_RETRY_LIMITS = {
  jsonSchemaAttempts: 3,
  devTestCycles: 3,
  reviewRounds: 2,
  reviewRepairCycles: 2,
} as const;

export const BudgetsConfigSchema = z.object({
  maxToolCallsPerAgent: z.number().int().min(1).max(1000).default(45),
  maxParallelToolCalls: z.number().int().min(1).max(32).default(8),
  maxCreditsPerRun: z.number().min(0).optional(),
  maxTokensPerRun: z.number().int().min(0).optional(),
  maxAgentTurns: z.number().int().min(1).max(200).default(18),
  fastApplyEnabled: z.boolean().default(false),
});

export const DEFAULT_BUDGETS = {
  maxToolCallsPerAgent: 45,
  maxParallelToolCalls: 8,
  maxAgentTurns: 18,
  fastApplyEnabled: false,
} as const;

export const FormattingConfigSchema = z.object({
  autoFormat: z.boolean().default(true),
  maxLineLength: z.number().int().min(60).max(200).default(120),
});

export const DEFAULT_FORMATTING_CONFIG = {
  autoFormat: true,
  maxLineLength: 120,
} as const;

export type FormattingConfig = z.infer<typeof FormattingConfigSchema>;

export const LlmProviderNameSchema = z.enum(['copilot', 'anthropic', 'openai', 'gemini']);

export const TierModelsConfigSchema = z.object({
  fast: z.string().min(1).optional(),
  standard: z.string().min(1).optional(),
  reasoning: z.string().min(1).optional(),
  roles: z.record(z.string(), z.string().min(1)).optional(),
});

export const OnePasswordSecretRefSchema = z.object({
  envVar: z
    .string()
    .regex(/^[A-Z0-9_]+$/, 'envVar must be an uppercase environment variable name'),
  ref: z
    .string()
    .regex(
      /^(op:\/\/[a-zA-Z0-9._ -]+\/[a-zA-Z0-9._ -]+(\/[a-zA-Z0-9._ -]+)+|[a-zA-Z0-9._ -]+(\/[a-zA-Z0-9._ -]+)+)$/,
      'ref must be op://vault/item/field or item/field (when default vault is set)'
    ),
});

export const OnePasswordConfigSchema = z.object({
  enabled: z.boolean().default(false),
  account: z.string().min(1).optional(),
  vault: z.string().min(1).optional(),
  secrets: z.array(OnePasswordSecretRefSchema).default([]),
});

export const ValidationQuarantineCategorySchema = z.enum([
  'unit_test',
  'class_validation',
  'quality_gate',
]);
export type ValidationQuarantineCategory = z.infer<typeof ValidationQuarantineCategorySchema>;

export const ValidationQuarantineConfigSchema = z.object({
  enabled: z.boolean().default(true),
  appliesTo: z
    .array(ValidationQuarantineCategorySchema)
    .default(['unit_test', 'class_validation', 'quality_gate']),
  verifyOnBaseBranch: z.boolean().default(true),
  maxQuarantinedFailures: z.number().int().min(0).max(50).default(5),
  failClosedOnAmbiguity: z.boolean().default(true),
});

export type ValidationQuarantineConfig = z.infer<typeof ValidationQuarantineConfigSchema>;
export type TestQuarantineConfig = ValidationQuarantineConfig;

export const DEFAULT_VALIDATION_QUARANTINE_CONFIG: {
  enabled: boolean;
  appliesTo: ValidationQuarantineCategory[];
  verifyOnBaseBranch: boolean;
  maxQuarantinedFailures: number;
  failClosedOnAmbiguity: boolean;
} = {
  enabled: true,
  appliesTo: ['unit_test', 'class_validation', 'quality_gate'],
  verifyOnBaseBranch: true,
  maxQuarantinedFailures: 5,
  failClosedOnAmbiguity: true,
};

export const ValidationConfigSchema = z.object({
  minApexCoveragePct: z.number().int().min(0).max(100).default(75),
  enforceLwcJest: z.boolean().default(true),
  enforceLwcBrowserQa: z.boolean().default(false),
  enforceLocalMetadataPreflight: z.boolean().default(true),
  requireTriggerCoverage: z.boolean().default(true),
  runLocalTestsOnMetadataChanges: z.boolean().default(false),
  ignoreUnrelatedValidationErrors: z.boolean().default(false),
  scopeToChangedAndBlastRadius: z.boolean().default(true),
  defaultTestLevelByOrg: z
    .record(z.string(), z.enum(['RunSpecifiedTests', 'RunLocalTests', 'NoTestRun']))
    .optional(),
  quarantine: ValidationQuarantineConfigSchema.default({
    ...DEFAULT_VALIDATION_QUARANTINE_CONFIG,
    appliesTo: [...DEFAULT_VALIDATION_QUARANTINE_CONFIG.appliesTo],
  }),
});

export const DEFAULT_VALIDATION_CONFIG = {
  minApexCoveragePct: 75,
  enforceLwcJest: true,
  enforceLwcBrowserQa: false,
  enforceLocalMetadataPreflight: true,
  requireTriggerCoverage: true,
  runLocalTestsOnMetadataChanges: false,
  ignoreUnrelatedValidationErrors: false,
  scopeToChangedAndBlastRadius: true,
  quarantine: {
    ...DEFAULT_VALIDATION_QUARANTINE_CONFIG,
    appliesTo: [...DEFAULT_VALIDATION_QUARANTINE_CONFIG.appliesTo],
  },
};

export const ContextEngineeringConfigSchema = z.object({
  maxInlineToolResultChars: z.number().int().min(1000).max(200_000).default(8_000),
  compactionThresholdRatio: z.number().min(0.3).max(0.95).default(0.65),
});

export const DEFAULT_CONTEXT_ENGINEERING_CONFIG = {
  maxInlineToolResultChars: 8_000,
  compactionThresholdRatio: 0.65,
} as const;

export const BaseBranchSyncModeSchema = z.enum(['merge', 'rebase', 'warn-only', 'off']);
export type BaseBranchSyncMode = z.infer<typeof BaseBranchSyncModeSchema>;

export const GitWorktreeConfigSchema = z.object({
  useWorktrees: z.boolean().default(false),
  worktreesDir: z.string().min(1).default('.harness/worktrees'),
  cleanupWorktreeOnComplete: z.boolean().default(true),
  autoFetchBaseBranch: z.boolean().optional(),
  syncBaseBranch: BaseBranchSyncModeSchema.optional(),
});

export const DEFAULT_GIT_WORKTREE_CONFIG = {
  useWorktrees: false,
  worktreesDir: '.harness/worktrees',
  cleanupWorktreeOnComplete: true,
} as const;

export const SwarmExecutionConfigSchema = z.object({
  bestOfN: z.number().int().min(1).max(5).default(1),
  splitSmallPackages: z.boolean().default(false),
});

export const DEFAULT_SWARM_EXECUTION_CONFIG = {
  bestOfN: 1,
  splitSmallPackages: false,
} as const;

export const TelemetryExportConfigSchema = z.object({
  otlpEndpoint: z.string().url().optional(),
  otlpHeaders: z.record(z.string(), z.string()).default({}),
  serviceName: z.string().min(1).default('billes-agent-harness'),
  captureContent: z.boolean().default(false),
});

export type ContextEngineeringConfig = z.infer<typeof ContextEngineeringConfigSchema>;
export type GitWorktreeConfig = z.infer<typeof GitWorktreeConfigSchema>;
export type SwarmExecutionConfig = z.infer<typeof SwarmExecutionConfigSchema>;
export type TelemetryExportConfig = z.infer<typeof TelemetryExportConfigSchema>;

export const OrgEnvironmentModeSchema = z.enum(['shared-sandbox', 'scratch-org', 'individual-sandbox']);

export const ScratchOrgConfigSchema = z.object({
  definitionFile: z.string().min(1).default('config/project-scratch-def.json'),
  durationDays: z.number().int().min(1).max(30).default(7),
  deleteOnComplete: z.boolean().default(false),
});

export const DEFAULT_SCRATCH_ORG_CONFIG = {
  definitionFile: 'config/project-scratch-def.json',
  durationDays: 7,
  deleteOnComplete: false,
} as const;

export const WorkspaceCommandsConfigSchema = z.object({
  enabled: z.boolean().default(true),
  allowedCommands: z.array(z.string().min(1)).optional(),
  timeoutMs: z.number().int().min(1000).max(600_000).default(120_000),
  maxOutputChars: z.number().int().min(500).max(100_000).default(16_000),
});

export type WorkspaceCommandsConfig = z.infer<typeof WorkspaceCommandsConfigSchema>;

export const SandboxModeSchema = z.enum(['auto', 'copilot', 'docker', 'none']);

export const DockerSandboxConfigSchema = z.object({
  image: z.string().min(1).default('node:20-bookworm-slim'),
  networkMode: z.enum(['none', 'bridge', 'host']).default('none'),
  memoryLimit: z.string().min(1).default('2g'),
  cpuLimit: z.string().min(1).default('2'),
  mountMode: z.enum(['rw', 'ro']).default('rw'),
  workdir: z.string().min(1).default('/workspace'),
  autoRemove: z.boolean().default(true),
  extraArgs: z.array(z.string().min(1)).default([]),
});

export const DEFAULT_DOCKER_SANDBOX_CONFIG = {
  image: 'node:20-bookworm-slim',
  networkMode: 'none' as const,
  memoryLimit: '2g',
  cpuLimit: '2',
  mountMode: 'rw' as const,
  workdir: '/workspace',
  autoRemove: true,
  extraArgs: [] as string[],
};

export const CopilotSandboxConfigSchema = z.object({
  mode: SandboxModeSchema.default('auto'),
  enabled: z.boolean().default(true),
  addCurrentWorkingDirectory: z.boolean().default(true),
  sandboxMcpServers: z.boolean().default(true),
  sandboxLspServers: z.boolean().default(true),
  sandboxExtensions: z.boolean().default(true),
  allowBypass: z.boolean().default(false),
  allowDevToolAccess: z.boolean().default(true),
  readonlyPaths: z.array(z.string().min(1)).default([]),
  readwritePaths: z.array(z.string().min(1)).default([]),
  allowedHosts: z.array(z.string().min(1)).default([]),
  docker: DockerSandboxConfigSchema.default({ ...DEFAULT_DOCKER_SANDBOX_CONFIG }),
});

export const DEFAULT_COPILOT_SANDBOX_CONFIG = {
  mode: 'auto' as const,
  enabled: true,
  addCurrentWorkingDirectory: true,
  sandboxMcpServers: true,
  sandboxLspServers: true,
  sandboxExtensions: true,
  allowBypass: false,
  allowDevToolAccess: true,
  readonlyPaths: [] as string[],
  readwritePaths: [] as string[],
  allowedHosts: [] as string[],
  docker: { ...DEFAULT_DOCKER_SANDBOX_CONFIG },
};

export const AgentsConfigSchema = z.object({
  disabledSkills: z.array(z.string().min(1)).default([]),
  roleSkills: z.record(z.string(), z.array(z.string().min(1))).default({}),
  roleRequiredSkills: z.record(z.string(), z.array(z.string().min(1))).default({}),
  roleInstructions: z.record(z.string(), z.string()).default({}),
});

export const FeaturesConfigSchema = z.object({
  salesforce: z.boolean().default(true),
  agentforce: z.boolean().default(true),
});

export const DEFAULT_FEATURES_CONFIG = {
  salesforce: true,
  agentforce: true,
} as const;

export const DEFAULT_MUTABLE_PATH_PREFIXES = ['.agent/skills/', '.agent/rules/'] as const;
export const DEFAULT_IMMUTABLE_PATH_PREFIXES = [
  'src/',
  'test/',
  '.harness/',
  'harness.config.json',
  '.harness/harness.config.json',
  'model-routing.config.json',
] as const;

export const SelfHealingDeliverySchema = z.enum(['proposal_file', 'pull_request']);
export type SelfHealingDelivery = z.infer<typeof SelfHealingDeliverySchema>;

export const SelfHealingConfigSchema = z.object({
  enabled: z.boolean().default(true),
  minOccurrences: z.number().int().min(1).max(100).default(2),
  requireHumanApproval: z.boolean().default(true),
  delivery: SelfHealingDeliverySchema.default('proposal_file'),
  mutablePathPrefixes: z.array(z.string().min(1)).default([...DEFAULT_MUTABLE_PATH_PREFIXES]),
  immutablePathPrefixes: z.array(z.string().min(1)).default([...DEFAULT_IMMUTABLE_PATH_PREFIXES]),
  proposalTtlDays: z.number().int().min(1).max(365).optional(),
});

export const DEFAULT_SELF_HEALING_CONFIG: {
  enabled: boolean;
  minOccurrences: number;
  requireHumanApproval: boolean;
  delivery: SelfHealingDelivery;
  mutablePathPrefixes: string[];
  immutablePathPrefixes: string[];
} = {
  enabled: true,
  minOccurrences: 2,
  requireHumanApproval: true,
  delivery: 'proposal_file',
  mutablePathPrefixes: [...DEFAULT_MUTABLE_PATH_PREFIXES],
  immutablePathPrefixes: [...DEFAULT_IMMUTABLE_PATH_PREFIXES],
};

export type SelfHealingConfig = z.infer<typeof SelfHealingConfigSchema>;

export const AutonomyModeSchema = z.enum(['interactive', 'spec-to-pr']);
export const AutonomyFailureActionSchema = z.enum(['open_draft_pr', 'abort']);

export const DEFAULT_AUTONOMY_PROTECTED_PATHS = [
  'src/self-healing/',
  '.harness/',
  '.github/workflows/',
] as const;

export const AutonomyPlanGuardrailsSchema = z.object({
  maxPackages: z.number().int().min(1).max(50).default(6),
  maxFilesChanged: z.number().int().min(1).max(500).default(25),
  protectedPaths: z.array(z.string().min(1)).default([...DEFAULT_AUTONOMY_PROTECTED_PATHS]),
  blockDestructiveChanges: z.boolean().default(true),
});

export const DEFAULT_AUTONOMY_PLAN_GUARDRAILS = {
  maxPackages: 6,
  maxFilesChanged: 25,
  protectedPaths: [...DEFAULT_AUTONOMY_PROTECTED_PATHS],
  blockDestructiveChanges: true,
};

export const AutonomyConfigSchema = z.object({
  mode: AutonomyModeSchema.default('interactive'),
  defaultBaseBranch: z.string().min(1).default('main'),
  autoApproveSpec: z.boolean().default(false),
  autoApprovePlan: z.boolean().default(true),
  planGuardrails: AutonomyPlanGuardrailsSchema.default({
    ...DEFAULT_AUTONOMY_PLAN_GUARDRAILS,
    protectedPaths: [...DEFAULT_AUTONOMY_PROTECTED_PATHS],
  }),
  maxDevRetries: z.number().int().min(1).max(20).default(3),
  maxRunCostUsd: z.number().min(0).max(1000).default(5.0),
  onFailure: AutonomyFailureActionSchema.default('open_draft_pr'),
  autoCreatePr: z.boolean().default(true),
  skipDeployGate: z.boolean().default(true),
});

export const DEFAULT_AUTONOMY_CONFIG = {
  mode: 'interactive' as const,
  defaultBaseBranch: 'main',
  autoApproveSpec: false,
  autoApprovePlan: true,
  planGuardrails: {
    ...DEFAULT_AUTONOMY_PLAN_GUARDRAILS,
    protectedPaths: [...DEFAULT_AUTONOMY_PROTECTED_PATHS],
  },
  maxDevRetries: 3,
  maxRunCostUsd: 5.0,
  onFailure: 'open_draft_pr' as const,
  autoCreatePr: true,
  skipDeployGate: true,
};

export const FactoryWebhookTypeSchema = z.enum(['generic', 'slack', 'discord', 'teams']);
export const FactoryOrgModeSchema = z.enum(['sandbox', 'scratch-org-pool']);

export const FactoryScratchOrgPoolConfigSchema = z.object({
  maxPoolSize: z.number().int().min(1).max(16).default(4),
  devHub: z.string().min(1).optional(),
  definitionFile: z.string().min(1).default('config/project-scratch-def.json'),
  durationDays: z.number().int().min(1).max(30).default(1),
  recycleAfterRuns: z.number().int().min(1).max(50).default(5),
});

export const FactoryConflictSchedulingConfigSchema = z.object({
  enabled: z.boolean().default(true),
});

export const FactoryPrWatchConfigSchema = z.object({
  enabled: z.boolean().default(false),
  pollIntervalMs: z.number().int().min(5_000).max(3_600_000).default(60_000),
  maxAutoRepairs: z.number().int().min(0).max(20).default(2),
  autoRepairOnCiFailure: z.boolean().default(true),
  autoRepairOnReviewComments: z.boolean().default(true),
});

export const FactoryExternalIntakeConfigSchema = z.object({
  github: z
    .object({
      enabled: z.boolean().default(false),
      repo: z.string().min(1).optional(),
      label: z.string().min(1).optional(),
    })
    .optional(),
  jira: z
    .object({
      enabled: z.boolean().default(false),
      baseUrl: z.string().url().optional(),
      jql: z.string().min(1).optional(),
      projectKey: z.string().min(1).optional(),
    })
    .optional(),
});

export const FactoryConfigSchema = z.object({
  concurrency: z.number().int().min(1).max(64).default(8),
  pollIntervalMs: z.number().int().min(500).max(300_000).default(5000),
  inboxDir: z.string().min(1).default('.harness/inbox'),
  webhookUrl: z.string().url().optional(),
  webhookType: FactoryWebhookTypeSchema.default('generic'),
  desktopNotifications: z.boolean().default(true),
  autoStartWorker: z.boolean().default(false),
  orgMode: FactoryOrgModeSchema.default('sandbox'),
  scratchOrgPool: FactoryScratchOrgPoolConfigSchema.optional(),
  conflictScheduling: FactoryConflictSchedulingConfigSchema.default({ enabled: true }),
  prWatch: FactoryPrWatchConfigSchema.optional(),
  externalIntake: FactoryExternalIntakeConfigSchema.optional(),
  maxRunCostUsd: z.number().min(0).max(1000).optional(),
  maxCreditsPerRun: z.number().min(0).max(10_000).optional(),
  maxTokensPerRun: z.number().int().min(1000).max(10_000_000).optional(),
  maxToolCallsPerAgent: z.number().int().min(1).max(200).optional(),
  maxParallelToolCalls: z.number().int().min(1).max(32).optional(),
  maxAgentTurns: z.number().int().min(1).max(100).optional(),
  devTestCycles: z.number().int().min(1).max(10).optional(),
  reviewRounds: z.number().int().min(1).max(5).optional(),
  reviewRepairCycles: z.number().int().min(1).max(10).optional(),
});

export const DEFAULT_FACTORY_CONFIG = {
  concurrency: 8,
  pollIntervalMs: 5000,
  inboxDir: '.harness/inbox',
  webhookType: 'generic' as const,
  desktopNotifications: true,
  autoStartWorker: false,
  orgMode: 'sandbox' as const,
  conflictScheduling: { enabled: true },
};

export type FactoryWebhookType = z.infer<typeof FactoryWebhookTypeSchema>;
export type FactoryScratchOrgPoolConfig = z.infer<typeof FactoryScratchOrgPoolConfigSchema>;
export type FactoryConflictSchedulingConfig = z.infer<typeof FactoryConflictSchedulingConfigSchema>;
export type FactoryPrWatchConfig = z.infer<typeof FactoryPrWatchConfigSchema>;
export type FactoryExternalIntakeConfig = z.infer<typeof FactoryExternalIntakeConfigSchema>;
export type FactoryConfig = z.infer<typeof FactoryConfigSchema>;

export type AutonomyPlanGuardrails = z.infer<typeof AutonomyPlanGuardrailsSchema>;
export type AutonomyConfig = z.infer<typeof AutonomyConfigSchema>;

export type FeaturesConfig = z.infer<typeof FeaturesConfigSchema>;
export type AgentsConfig = z.infer<typeof AgentsConfigSchema>;

export const FlowBudgetsOverrideSchema = z.object({
  maxCreditsPerRun: z.number().min(0).optional(),
  maxTokensPerRun: z.number().int().min(0).optional(),
  maxToolCallsPerAgent: z.number().int().min(1).max(1000).optional(),
  maxParallelToolCalls: z.number().int().min(1).max(32).optional(),
  maxAgentTurns: z.number().int().min(1).max(200).optional(),
});

export const FlowRetriesOverrideSchema = z.object({
  devTestCycles: z.number().int().min(1).max(10).optional(),
  reviewRounds: z.number().int().min(1).max(5).optional(),
  reviewRepairCycles: z.number().int().min(1).max(10).optional(),
});

export const FlowAutonomyOverrideSchema = z.object({
  mode: AutonomyModeSchema.optional(),
  autoCreatePr: z.boolean().optional(),
  skipDeployGate: z.boolean().optional(),
  autoApproveSpec: z.boolean().optional(),
  maxRunCostUsd: z.number().min(0).max(1000).optional(),
});

export const FlowAgentPolicyOverrideSchema = z.object({
  addTools: z.array(z.string().min(1)).default([]),
  removeTools: z.array(z.string().min(1)).default([]),
  addSfOperations: z.array(z.string().min(1)).default([]),
  removeSfOperations: z.array(z.string().min(1)).default([]),
  addSkills: z.array(z.string().min(1)).default([]),
  removeSkills: z.array(z.string().min(1)).default([]),
  extraInstructions: z.string().optional(),
});
export type FlowAgentPolicyOverride = z.infer<typeof FlowAgentPolicyOverrideSchema>;

export const FlowOverrideConfigSchema = z.object({
  enabled: z.boolean().optional(),
  routingProfile: z.string().min(1).optional(),
  useWorktrees: z.boolean().optional(),
  budgets: FlowBudgetsOverrideSchema.optional(),
  retries: FlowRetriesOverrideSchema.optional(),
  autonomy: FlowAutonomyOverrideSchema.optional(),
  agentPolicies: z.record(z.string(), FlowAgentPolicyOverrideSchema).optional(),
});

export type FlowBudgetsOverride = z.infer<typeof FlowBudgetsOverrideSchema>;
export type FlowRetriesOverride = z.infer<typeof FlowRetriesOverrideSchema>;
export type FlowAutonomyOverride = z.infer<typeof FlowAutonomyOverrideSchema>;
export type FlowOverrideConfig = z.infer<typeof FlowOverrideConfigSchema>;

export const HarnessConfigSchema = z
  .object({
    provider: LlmProviderNameSchema.default('copilot'),
    features: FeaturesConfigSchema.default({ ...DEFAULT_FEATURES_CONFIG }),
    orgStrategy: OrgEnvironmentModeSchema.default('shared-sandbox'),
    scratchOrg: ScratchOrgConfigSchema.default({ ...DEFAULT_SCRATCH_ORG_CONFIG }),
    retries: RetryLimitsSchema.default({ ...DEFAULT_RETRY_LIMITS }),
    budgets: BudgetsConfigSchema.default({ ...DEFAULT_BUDGETS }),
    formatting: FormattingConfigSchema.default({ ...DEFAULT_FORMATTING_CONFIG }),
    models: TierModelsConfigSchema.optional(),
    routingProfile: z.string().min(1).optional(),
    modelRoutingConfigPath: z.string().min(1).optional(),
    onePassword: OnePasswordConfigSchema.optional(),
    context: ContextEngineeringConfigSchema.default({ ...DEFAULT_CONTEXT_ENGINEERING_CONFIG }),
    git: GitWorktreeConfigSchema.default({ ...DEFAULT_GIT_WORKTREE_CONFIG }),
    swarm: SwarmExecutionConfigSchema.default({ ...DEFAULT_SWARM_EXECUTION_CONFIG }),
    telemetry: TelemetryExportConfigSchema.optional(),
    validation: ValidationConfigSchema.default({ ...DEFAULT_VALIDATION_CONFIG }),
    sandbox: CopilotSandboxConfigSchema.default({ ...DEFAULT_COPILOT_SANDBOX_CONFIG }),
    workspaceCommands: WorkspaceCommandsConfigSchema.optional(),
    agents: AgentsConfigSchema.optional(),
    autonomy: AutonomyConfigSchema.default({
      ...DEFAULT_AUTONOMY_CONFIG,
      planGuardrails: {
        ...DEFAULT_AUTONOMY_PLAN_GUARDRAILS,
        protectedPaths: [...DEFAULT_AUTONOMY_PROTECTED_PATHS],
      },
    }),
    factory: FactoryConfigSchema.default({
      ...DEFAULT_FACTORY_CONFIG,
      conflictScheduling: { ...DEFAULT_FACTORY_CONFIG.conflictScheduling },
    }),
    flows: z.record(z.string(), FlowOverrideConfigSchema).optional(),
    selfHealing: SelfHealingConfigSchema.default({ ...DEFAULT_SELF_HEALING_CONFIG }),
    reviewer: z
      .object({
        qualityTools: z.array(QualityToolConfigSchema).default([]),
      })
      .default({ qualityTools: [] }),
  })
  .superRefine((config, ctx) => {
    const seenIds = new Set<string>();
    for (const tool of config.reviewer.qualityTools) {
      if (seenIds.has(tool.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Duplicate quality tool ID "${tool.id}" in reviewer.qualityTools.`,
          path: ['reviewer', 'qualityTools'],
        });
      }
      seenIds.add(tool.id);
    }
  });

export type SonarQubeToolConfig = z.infer<typeof SonarQubeToolConfigSchema>;
export type SfCodeAnalyzerToolConfig = z.infer<typeof SfCodeAnalyzerToolConfigSchema>;
export type PmdToolConfig = z.infer<typeof PmdToolConfigSchema>;
export type EslintToolConfig = z.infer<typeof EslintToolConfigSchema>;
export type CustomQualityToolConfig = z.infer<typeof CustomQualityToolConfigSchema>;
export type QualityToolConfig = z.infer<typeof QualityToolConfigSchema>;
export type RetryLimits = z.infer<typeof RetryLimitsSchema>;
export type BudgetsConfig = z.infer<typeof BudgetsConfigSchema>;
export type LlmProviderName = z.infer<typeof LlmProviderNameSchema>;
export type TierModelsConfig = z.infer<typeof TierModelsConfigSchema>;
export type OnePasswordSecretRef = z.infer<typeof OnePasswordSecretRefSchema>;
export type OnePasswordConfig = z.infer<typeof OnePasswordConfigSchema>;
export type ValidationConfig = z.infer<typeof ValidationConfigSchema>;
export type OrgEnvironmentMode = z.infer<typeof OrgEnvironmentModeSchema>;
export type ScratchOrgConfig = z.infer<typeof ScratchOrgConfigSchema>;
export type SandboxMode = z.infer<typeof SandboxModeSchema>;
export type DockerSandboxConfig = z.infer<typeof DockerSandboxConfigSchema>;
export type CopilotSandboxConfig = z.infer<typeof CopilotSandboxConfigSchema>;
export type HarnessConfig = z.infer<typeof HarnessConfigSchema>;

export const CONFIG_DIR_NAME = '.harness';
export const CONFIG_FILE_NAME = path.join(CONFIG_DIR_NAME, 'harness.config.json');
export const ALLOWED_HOSTS_FILE_NAME = path.join(CONFIG_DIR_NAME, 'allowed-hosts.json');
export const WRITE_PATHS_FILE_NAME = path.join(CONFIG_DIR_NAME, 'allowed-paths.json');
const LEGACY_CONFIG_FILE_NAME = 'harness.config.json';
const LEGACY_ALLOWED_HOSTS_FILE_NAME = 'allowed-hosts.json';
const LEGACY_WRITE_PATHS_FILE_NAME = 'allowed-paths.json';

export const AllowedHostsFileSchema = z.object({
  allowedHosts: z.array(z.string().min(1)).default([]),
});

export const WritePathsFileSchema = z.object({
  readwritePaths: z.array(z.string().min(1)).default([]),
});

async function readOptionalJsonFile<T>(
  filePath: string,
  fileName: string,
  schema: z.ZodType<T>
): Promise<T | undefined> {
  let raw: string;
  try {
    raw = await fs.readFile(filePath, 'utf-8');
  } catch (err: unknown) {
    const nodeErr = err as { code?: string };
    if (nodeErr.code === 'ENOENT') {
      return undefined;
    }
    throw err;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Invalid JSON';
    throw new Error(`Failed to parse ${fileName}: ${msg}`);
  }
  const validated = schema.safeParse(parsed);
  if (!validated.success) {
    const details = validated.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid ${fileName}: ${details}`);
  }
  return validated.data;
}

export async function loadHarnessConfig(workspaceRoot: string): Promise<HarnessConfig> {
  const userLocalConfigPath = getProjectDataDir(workspaceRoot, 'harness.config.json');
  const legacyHarnessConfigPath = path.join(workspaceRoot, CONFIG_FILE_NAME);
  const legacyRootConfigPath = path.join(workspaceRoot, LEGACY_CONFIG_FILE_NAME);
  const candidateConfigs: Array<{ filePath: string; label: string }> = [
    { filePath: userLocalConfigPath, label: userLocalConfigPath },
    { filePath: legacyHarnessConfigPath, label: CONFIG_FILE_NAME },
    { filePath: legacyRootConfigPath, label: LEGACY_CONFIG_FILE_NAME },
  ];
  let baseConfig: HarnessConfig;
  let raw: string | undefined;
  let loadedName = CONFIG_FILE_NAME;
  for (const candidate of candidateConfigs) {
    try {
      raw = await fs.readFile(candidate.filePath, 'utf-8');
      loadedName = candidate.label;
      break;
    } catch (err: unknown) {
      const nodeErr = err as { code?: string };
      if (nodeErr.code !== 'ENOENT') throw err;
    }
  }

  if (raw === undefined) {
    baseConfig = {
      provider: 'copilot',
      features: { ...DEFAULT_FEATURES_CONFIG },
      orgStrategy: 'shared-sandbox',
      scratchOrg: { ...DEFAULT_SCRATCH_ORG_CONFIG },
      retries: { ...DEFAULT_RETRY_LIMITS },
      budgets: { ...DEFAULT_BUDGETS },
      formatting: { ...DEFAULT_FORMATTING_CONFIG },
      context: { ...DEFAULT_CONTEXT_ENGINEERING_CONFIG },
      git: { ...DEFAULT_GIT_WORKTREE_CONFIG },
      swarm: { ...DEFAULT_SWARM_EXECUTION_CONFIG },
      validation: { ...DEFAULT_VALIDATION_CONFIG },
      sandbox: { ...DEFAULT_COPILOT_SANDBOX_CONFIG },
      autonomy: {
        ...DEFAULT_AUTONOMY_CONFIG,
        planGuardrails: {
          ...DEFAULT_AUTONOMY_PLAN_GUARDRAILS,
          protectedPaths: [...DEFAULT_AUTONOMY_PROTECTED_PATHS],
        },
      },
      factory: {
        ...DEFAULT_FACTORY_CONFIG,
        conflictScheduling: { ...DEFAULT_FACTORY_CONFIG.conflictScheduling },
      },
      selfHealing: {
        ...DEFAULT_SELF_HEALING_CONFIG,
        mutablePathPrefixes: [...DEFAULT_SELF_HEALING_CONFIG.mutablePathPrefixes],
        immutablePathPrefixes: [...DEFAULT_SELF_HEALING_CONFIG.immutablePathPrefixes],
      },
      reviewer: { qualityTools: [] },
    };
  } else {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Invalid JSON';
      throw new Error(`Failed to parse ${loadedName}: ${msg}`);
    }

    const validated = HarnessConfigSchema.safeParse(parsed);
    if (!validated.success) {
      const details = validated.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
      throw new Error(`Invalid ${loadedName}: ${details}`);
    }
    baseConfig = validated.data;
  }

  const hostsFile =
    (await readOptionalJsonFile(
      getProjectDataDir(workspaceRoot, 'allowed-hosts.json'),
      'allowed-hosts.json',
      AllowedHostsFileSchema
    )) ??
    (await readOptionalJsonFile(
      path.join(workspaceRoot, ALLOWED_HOSTS_FILE_NAME),
      ALLOWED_HOSTS_FILE_NAME,
      AllowedHostsFileSchema
    )) ??
    (await readOptionalJsonFile(
      path.join(workspaceRoot, LEGACY_ALLOWED_HOSTS_FILE_NAME),
      LEGACY_ALLOWED_HOSTS_FILE_NAME,
      AllowedHostsFileSchema
    ));
  const pathsFile =
    (await readOptionalJsonFile(
      getProjectDataDir(workspaceRoot, 'allowed-paths.json'),
      'allowed-paths.json',
      WritePathsFileSchema
    )) ??
    (await readOptionalJsonFile(
      path.join(workspaceRoot, WRITE_PATHS_FILE_NAME),
      WRITE_PATHS_FILE_NAME,
      WritePathsFileSchema
    )) ??
    (await readOptionalJsonFile(
      path.join(workspaceRoot, LEGACY_WRITE_PATHS_FILE_NAME),
      LEGACY_WRITE_PATHS_FILE_NAME,
      WritePathsFileSchema
    ));

  if (hostsFile || pathsFile) {
    baseConfig = {
      ...baseConfig,
      sandbox: {
        ...baseConfig.sandbox,
        ...(hostsFile ? { allowedHosts: hostsFile.allowedHosts } : {}),
        ...(pathsFile ? { readwritePaths: pathsFile.readwritePaths } : {}),
      },
    };
  }

  return baseConfig;
}

export function getDefaultHarnessConfig(): HarnessConfig {
  return {
    provider: 'copilot',
    features: { ...DEFAULT_FEATURES_CONFIG },
    orgStrategy: 'shared-sandbox',
    scratchOrg: { ...DEFAULT_SCRATCH_ORG_CONFIG },
    retries: { ...DEFAULT_RETRY_LIMITS },
    budgets: { ...DEFAULT_BUDGETS },
    formatting: { ...DEFAULT_FORMATTING_CONFIG },
    context: { ...DEFAULT_CONTEXT_ENGINEERING_CONFIG },
    git: { ...DEFAULT_GIT_WORKTREE_CONFIG },
    swarm: { ...DEFAULT_SWARM_EXECUTION_CONFIG },
    validation: { ...DEFAULT_VALIDATION_CONFIG },
    sandbox: { ...DEFAULT_COPILOT_SANDBOX_CONFIG },
    autonomy: {
      ...DEFAULT_AUTONOMY_CONFIG,
      planGuardrails: {
        ...DEFAULT_AUTONOMY_PLAN_GUARDRAILS,
        protectedPaths: [...DEFAULT_AUTONOMY_PROTECTED_PATHS],
      },
    },
    factory: { ...DEFAULT_FACTORY_CONFIG },
    selfHealing: {
      ...DEFAULT_SELF_HEALING_CONFIG,
      mutablePathPrefixes: [...DEFAULT_SELF_HEALING_CONFIG.mutablePathPrefixes],
      immutablePathPrefixes: [...DEFAULT_SELF_HEALING_CONFIG.immutablePathPrefixes],
    },
    reviewer: {
      qualityTools: [
        {
          id: 'sf-code-analyzer',
          name: 'Salesforce Code Analyzer',
          preset: 'sf-code-analyzer',
          enabled: true,
          autoRunBeforeReview: true,
          timeoutMs: 180_000,
          ruleSelector: 'Recommended',
          severityThreshold: 3,
        },
      ],
    },
  };
}

export async function saveHarnessConfig(workspaceRoot: string, rawConfig: unknown): Promise<HarnessConfig> {
  const validated = HarnessConfigSchema.safeParse(rawConfig);
  if (!validated.success) {
    const details = validated.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid ${CONFIG_FILE_NAME}: ${details}`);
  }
  const configPath = getProjectDataDir(workspaceRoot, 'harness.config.json');
  await fs.mkdir(path.dirname(configPath), { recursive: true });
  await fs.writeFile(configPath, JSON.stringify(validated.data, null, 2) + '\n', 'utf-8');
  return validated.data;
}

export async function saveAllowedHostsConfig(workspaceRoot: string, allowedHosts: unknown): Promise<string[]> {
  const validated = AllowedHostsFileSchema.safeParse({ allowedHosts });
  if (!validated.success) {
    const details = validated.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid ${ALLOWED_HOSTS_FILE_NAME}: ${details}`);
  }
  const filePath = getProjectDataDir(workspaceRoot, 'allowed-hosts.json');
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(validated.data, null, 2) + '\n', 'utf-8');
  return validated.data.allowedHosts;
}

export async function saveWritePathsConfig(workspaceRoot: string, readwritePaths: unknown): Promise<string[]> {
  const validated = WritePathsFileSchema.safeParse({ readwritePaths });
  if (!validated.success) {
    const details = validated.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid ${WRITE_PATHS_FILE_NAME}: ${details}`);
  }
  const filePath = getProjectDataDir(workspaceRoot, 'allowed-paths.json');
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(validated.data, null, 2) + '\n', 'utf-8');
  return validated.data.readwritePaths;
}
