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
  | 'run_apex_tests';

export interface RolePolicy {
  requiredSkills: string[];
  allowedOptionalSkills: string[];
  references: string[];
  allowedTools: string[];
  allowedSfOperations: SfCliOperation[];
  tier: 'fast' | 'standard' | 'reasoning';
}

export const ROLE_POLICIES: Record<SddRole, RolePolicy> = {
  'business-developer': {
    requiredSkills: [],
    allowedOptionalSkills: [],
    references: [],
    allowedTools: ['list_project_files', 'read_project_file'],
    allowedSfOperations: [],
    tier: 'reasoning',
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
    ],
    references: ['shared-sandbox'],
    allowedTools: [
      'load_skill',
      'list_project_files',
      'read_project_file',
      'sf_cli',
      'sf_org_list',
      'git_inspect',
      'mcp_salesforce_*',
    ],
    allowedSfOperations: ['soql_query', 'describe_sobject'],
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
    ],
    references: ['shared-sandbox'],
    allowedTools: ['load_skill', 'list_project_files', 'read_project_file', 'write_project_file', 'sf_cli'],
    allowedSfOperations: ['retrieve', 'soql_query', 'describe_sobject', 'validate'],
    tier: 'standard',
  },
  tester: {
    requiredSkills: ['platform-apex-test-generate', 'platform-apex-test-run'],
    allowedOptionalSkills: ['platform-apex-generate', 'platform-soql-query', 'platform-metadata-retrieve'],
    references: ['shared-sandbox'],
    allowedTools: ['load_skill', 'list_project_files', 'read_project_file', 'write_project_file', 'sf_cli'],
    allowedSfOperations: ['retrieve', 'soql_query', 'describe_sobject', 'validate_with_tests', 'run_apex_tests'],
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
    ],
    references: [],
    allowedTools: ['load_skill', 'list_project_files', 'read_project_file', 'git_diff', 'run_quality_tool'],
    allowedSfOperations: [],
    tier: 'reasoning',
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

export function isToolAllowed(toolName: string, patterns: string[]): boolean {
  return patterns.some((p) => (p.endsWith('*') ? toolName.startsWith(p.slice(0, -1)) : toolName === p));
}
