import type { HarnessConfig } from './schemas/qualityConfig';

export type SddRole =
  | 'business-developer'
  | 'architect'
  | 'developer'
  | 'tester'
  | 'reviewer'
  | 'deploy-manager';

export type SfCliOperation =
  | 'retrieve'
  | 'soql_query'
  | 'describe_sobject'
  | 'validate'
  | 'validate_with_tests'
  | 'run_apex_tests'
  | 'run_agent_tests'
  | 'org_limits'
  | 'apex_logs'
  | 'apex_run'
  | 'list_metadata'
  | 'sobject_list';

export const VALID_SF_CLI_OPERATIONS: readonly SfCliOperation[] = [
  'retrieve',
  'soql_query',
  'describe_sobject',
  'validate',
  'validate_with_tests',
  'run_apex_tests',
  'run_agent_tests',
  'org_limits',
  'apex_logs',
  'apex_run',
  'list_metadata',
  'sobject_list',
] as const;

const VALID_SF_CLI_OPERATION_SET: ReadonlySet<string> = new Set(VALID_SF_CLI_OPERATIONS);

export type ModelTier = 'fast' | 'standard' | 'reasoning';

export interface RolePolicy {
  requiredSkills: string[];
  allowedOptionalSkills: string[];
  references: string[];
  inlineReferences?: string[];
  allowedTools: string[];
  allowedSfOperations: SfCliOperation[];
  tier: ModelTier;
}

export const ROLE_POLICIES: Record<SddRole, RolePolicy> = {
  'business-developer': {
    requiredSkills: [],
    allowedOptionalSkills: [],
    references: [],
    allowedTools: ['list_project_files', 'search_project_files', 'read_project_file'],
    allowedSfOperations: [],
    tier: 'standard',
  },
  architect: {
    requiredSkills: [],
    allowedOptionalSkills: [
      'platform-apex-generate',
      'triggers',
      'flows',
      'automation-flow-generate',
      'experience-lwc-generate',
      'platform-permission-set-generate',
      'platform-custom-object-generate',
      'platform-custom-field-generate',
      'platform-custom-metadata-type-generate',
      'platform-validation-rule-generate',
      'platform-soql-query',
      'platform-apex-test-generate',
      'agentforce-dx',
    ],
    references: ['shared-sandbox'],
    inlineReferences: ['shared-sandbox'],
    allowedTools: [
      'load_skill',
      'load_reference',
      'list_project_files',
      'search_project_files',
      'read_project_file',
      'sf_cli',
      'sf_org_list',
      'git_inspect',
      'mcp_salesforce_*',
      'mcp_salesforce-ai-atlas_*',
    ],
    allowedSfOperations: [
      'soql_query',
      'describe_sobject',
      'list_metadata',
      'sobject_list',
      'apex_logs',
      'org_limits',
    ],
    tier: 'reasoning',
  },
  developer: {
    requiredSkills: [],
    allowedOptionalSkills: [
      'platform-apex-generate',
      'triggers',
      'flows',
      'automation-flow-generate',
      'experience-lwc-generate',
      'platform-permission-set-generate',
      'platform-custom-object-generate',
      'platform-custom-field-generate',
      'platform-custom-metadata-type-generate',
      'platform-validation-rule-generate',
      'platform-soql-query',
      'platform-metadata-retrieve',
      'agentforce-dx',
    ],
    references: ['shared-sandbox'],
    inlineReferences: ['shared-sandbox'],
    allowedTools: [
      'load_skill',
      'load_reference',
      'list_project_files',
      'search_project_files',
      'read_project_file',
      'write_project_file',
      'edit_project_file',
      'fast_apply_file',
      'sf_cli',
      'run_workspace_command',
      'mcp_salesforce-ai-atlas_*',
    ],
    allowedSfOperations: [
      'retrieve',
      'soql_query',
      'describe_sobject',
      'list_metadata',
      'sobject_list',
      'apex_logs',
      'org_limits',
      'validate',
      'validate_with_tests',
    ],
    tier: 'standard',
  },
  tester: {
    requiredSkills: ['platform-apex-test-generate', 'platform-apex-test-run'],
    allowedOptionalSkills: [
      'platform-apex-generate',
      'platform-soql-query',
      'platform-metadata-retrieve',
      'agentforce-dx',
    ],
    references: ['shared-sandbox'],
    inlineReferences: ['shared-sandbox'],
    allowedTools: [
      'load_skill',
      'load_reference',
      'list_project_files',
      'search_project_files',
      'read_project_file',
      'write_project_file',
      'edit_project_file',
      'fast_apply_file',
      'sf_cli',
      'run_lwc_jest',
      'verify_lwc_browser',
      'run_workspace_command',
      'mcp_salesforce-ai-atlas_*',
    ],
    allowedSfOperations: [
      'retrieve',
      'soql_query',
      'describe_sobject',
      'list_metadata',
      'sobject_list',
      'apex_logs',
      'org_limits',
      'validate_with_tests',
      'run_apex_tests',
      'run_agent_tests',
    ],
    tier: 'standard',
  },
  reviewer: {
    requiredSkills: [],
    allowedOptionalSkills: [
      'platform-apex-generate',
      'triggers',
      'flows',
      'automation-flow-generate',
      'experience-lwc-generate',
      'platform-apex-test-generate',
      'dx-code-analyzer-run',
      'platform-permission-set-generate',
      'platform-validation-rule-generate',
      'agentforce-dx',
    ],
    references: [],
    allowedTools: [
      'load_skill',
      'list_project_files',
      'search_project_files',
      'read_project_file',
      'git_diff',
      'run_quality_tool',
      'verify_lwc_browser',
      'mcp_salesforce-ai-atlas_*',
    ],
    allowedSfOperations: [],
    tier: 'standard',
  },
  'deploy-manager': {
    requiredSkills: ['platform-metadata-deploy'],
    allowedOptionalSkills: [],
    references: [],
    allowedTools: ['load_skill', 'read_project_file', 'sf_deploy'],
    allowedSfOperations: [],
    tier: 'fast',
  },
};

/**
 * Broad, capability-rich policy for the Build on the Go (interactive prototyping) agent:
 * grants full workspace read/write, all SF CLI validation/test/query operations, LWC Jest
 * & browser verification, git inspection/diff, quality tools, and MCP access.
 */
export const BUILD_ON_THE_GO_POLICY: RolePolicy = {
  requiredSkills: [],
  allowedOptionalSkills: [
    'platform-apex-generate',
    'platform-apex-test-generate',
    'platform-apex-test-run',
    'triggers',
    'flows',
    'automation-flow-generate',
    'experience-lwc-generate',
    'platform-permission-set-generate',
    'platform-custom-object-generate',
    'platform-custom-field-generate',
    'platform-custom-metadata-type-generate',
    'platform-validation-rule-generate',
    'platform-soql-query',
    'platform-metadata-retrieve',
    'platform-metadata-deploy',
    'dx-code-analyzer-run',
    'agentforce-dx',
  ],
  references: ['shared-sandbox'],
  inlineReferences: ['shared-sandbox'],
  allowedTools: [
    'load_skill',
    'load_reference',
    'list_project_files',
    'search_project_files',
    'read_project_file',
    'write_project_file',
    'edit_project_file',
    'fast_apply_file',
    'sf_cli',
    'sf_org_list',
    'run_lwc_jest',
    'verify_lwc_browser',
    'git_inspect',
    'git_diff',
    'run_quality_tool',
    'run_workspace_command',
    'mcp_salesforce_*',
    'mcp_salesforce-ai-atlas_*',
  ],
  allowedSfOperations: [
    'retrieve',
    'soql_query',
    'describe_sobject',
    'list_metadata',
    'sobject_list',
    'apex_logs',
    'org_limits',
    'validate',
    'validate_with_tests',
    'run_apex_tests',
    'run_agent_tests',
  ],
  tier: 'standard',
};

export function isToolAllowed(toolName: string, patterns: string[]): boolean {
  return patterns.some((p) => (p.endsWith('*') ? toolName.startsWith(p.slice(0, -1)) : toolName === p));
}

export interface ResolvedRolePolicy extends RolePolicy {
  extraInstructions?: string;
  appliedFlowId?: string;
}

export function resolveRolePolicy(
  role: SddRole,
  config?: Pick<HarnessConfig, 'flows'>,
  flowId?: string,
  baseOverride?: RolePolicy
): ResolvedRolePolicy {
  const base = baseOverride ?? ROLE_POLICIES[role];
  const resolved: ResolvedRolePolicy = {
    requiredSkills: [...base.requiredSkills],
    allowedOptionalSkills: [...base.allowedOptionalSkills],
    references: [...base.references],
    ...(base.inlineReferences ? { inlineReferences: [...base.inlineReferences] } : {}),
    allowedTools: [...base.allowedTools],
    allowedSfOperations: [...base.allowedSfOperations],
    tier: base.tier,
  };

  const override = flowId ? config?.flows?.[flowId]?.agentPolicies?.[role] : undefined;

  if (override) {
    for (const tool of override.addTools ?? []) {
      if (!resolved.allowedTools.includes(tool)) {
        resolved.allowedTools.push(tool);
      }
    }
    const removeTools = new Set(override.removeTools ?? []);
    if (removeTools.size > 0) {
      resolved.allowedTools = resolved.allowedTools.filter((tool) => !removeTools.has(tool));
    }

    for (const op of override.addSfOperations ?? []) {
      if (VALID_SF_CLI_OPERATION_SET.has(op) && !resolved.allowedSfOperations.includes(op as SfCliOperation)) {
        resolved.allowedSfOperations.push(op as SfCliOperation);
      }
    }
    const removeOps = new Set<string>(override.removeSfOperations ?? []);
    if (removeOps.size > 0) {
      resolved.allowedSfOperations = resolved.allowedSfOperations.filter((op) => !removeOps.has(op));
    }

    for (const skill of override.addSkills ?? []) {
      if (!resolved.allowedOptionalSkills.includes(skill)) {
        resolved.allowedOptionalSkills.push(skill);
      }
    }
    const removeSkills = new Set(override.removeSkills ?? []);
    if (removeSkills.size > 0) {
      resolved.allowedOptionalSkills = resolved.allowedOptionalSkills.filter((skill) => !removeSkills.has(skill));
      resolved.requiredSkills = resolved.requiredSkills.filter((skill) => !removeSkills.has(skill));
    }

    const trimmedInstructions = override.extraInstructions?.trim();
    if (trimmedInstructions) {
      resolved.extraInstructions = trimmedInstructions;
    }
    resolved.appliedFlowId = flowId;
  }

  // HARD SAFETY LOCK: sf_deploy can NEVER be granted to non-deploy roles via config or wildcards.
  if (role !== 'deploy-manager') {
    resolved.allowedTools = resolved.allowedTools.filter((tool) => !isToolAllowed('sf_deploy', [tool]));
  }

  return resolved;
}

export interface TierResolutionOptions {
  complexity?: 'low' | 'medium' | 'high';
  specialty?:
    | 'apex-backend'
    | 'apex-trigger'
    | 'salesforce-flow'
    | 'lwc-frontend'
    | 'metadata-config'
    | 'agentforce-ai';
  hasRetryFeedback?: boolean;
  cycle?: number;
}

export function resolveEffectiveTier(role: SddRole, options?: TierResolutionOptions): ModelTier {
  const baseTier = ROLE_POLICIES[role].tier;
  if (role === 'deploy-manager') {
    return 'fast';
  }

  const complexity = options?.complexity ?? 'medium';
  const isRetry = Boolean(options?.hasRetryFeedback) || (options?.cycle !== undefined && options.cycle > 1);

  if (role === 'business-developer') {
    return complexity === 'low' && !isRetry ? 'fast' : 'standard';
  }
  if (role === 'architect') {
    return complexity === 'low' && !isRetry ? 'standard' : 'reasoning';
  }

  if (role === 'reviewer') {
    if (complexity === 'low' && !isRetry) {
      return 'standard';
    }
    return 'reasoning';
  }

  if (role === 'developer') {
    if (isRetry) {
      return complexity === 'high' ? 'reasoning' : 'standard';
    }
    if (complexity === 'low') {
      return options?.specialty === 'agentforce-ai' ? 'standard' : 'fast';
    }
    if (complexity === 'medium') {
      return options?.specialty === 'metadata-config' ? 'fast' : 'standard';
    }
    return options?.specialty === 'metadata-config' || options?.specialty === 'salesforce-flow'
      ? 'standard'
      : 'reasoning';
  }

  if (role === 'tester') {
    if (isRetry) {
      return complexity === 'high' ? 'reasoning' : 'standard';
    }
    if (complexity === 'low') {
      return 'fast';
    }
    if (complexity === 'high') {
      return 'reasoning';
    }
    return 'standard';
  }

  return baseTier;
}
