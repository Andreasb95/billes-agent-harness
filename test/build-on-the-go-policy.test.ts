import test from 'node:test';
import assert from 'node:assert/strict';
import { BUILD_ON_THE_GO_POLICY, isToolAllowed } from '../src/config/agentPolicies';

test('BUILD_ON_THE_GO_POLICY grants broad coding, testing, git, quality, and SF CLI capabilities', () => {
  for (const tool of [
    'load_skill',
    'load_reference',
    'list_project_files',
    'search_project_files',
    'read_project_file',
    'write_project_file',
    'edit_project_file',
    'sf_cli',
    'sf_org_list',
    'run_lwc_jest',
    'verify_lwc_browser',
    'git_inspect',
    'git_diff',
    'run_quality_tool',
    'run_workspace_command',
    'mcp_salesforce_query',
    'mcp_salesforce-ai-atlas_search',
  ]) {
    assert.equal(
      isToolAllowed(tool, BUILD_ON_THE_GO_POLICY.allowedTools),
      true,
      `Expected ${tool} to be allowed in BUILD_ON_THE_GO_POLICY`
    );
  }

  for (const sfOp of [
    'retrieve',
    'soql_query',
    'describe_sobject',
    'validate',
    'validate_with_tests',
    'run_apex_tests',
    'run_agent_tests',
  ] as const) {
    assert.ok(
      BUILD_ON_THE_GO_POLICY.allowedSfOperations.includes(sfOp),
      `Expected SF CLI operation ${sfOp} to be allowed in BUILD_ON_THE_GO_POLICY`
    );
  }

  assert.equal(
    isToolAllowed('sf_deploy', BUILD_ON_THE_GO_POLICY.allowedTools),
    false,
    'sf_deploy remains restricted to deploy-manager'
  );
});
