import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import {
  FlowAgentPolicyOverrideSchema,
  FlowOverrideConfigSchema,
  HarnessConfigSchema,
} from '../src/config/schemas/qualityConfig';
import {
  ROLE_POLICIES,
  VALID_SF_CLI_OPERATIONS,
  isToolAllowed,
  resolveRolePolicy,
  type SddRole,
} from '../src/config/agentPolicies';

describe('FlowAgentPolicyOverrideSchema & FlowOverrideConfigSchema', () => {
  it('parses agentPolicies with default empty arrays and optional extraInstructions', () => {
    const parsed = FlowOverrideConfigSchema.parse({
      agentPolicies: {
        developer: {},
      },
    });

    assert.ok(parsed.agentPolicies);
    assert.deepEqual(parsed.agentPolicies.developer, {
      addTools: [],
      removeTools: [],
      addSfOperations: [],
      removeSfOperations: [],
      addSkills: [],
      removeSkills: [],
    });
    assert.equal(parsed.agentPolicies.developer.extraInstructions, undefined);
  });

  it('parses custom overrides inside HarnessConfigSchema.flows', () => {
    const parsed = HarnessConfigSchema.parse({
      flows: {
        'build-on-the-go': {
          enabled: true,
          agentPolicies: {
            developer: {
              addTools: ['git_diff'],
              removeTools: ['fast_apply_file'],
              addSfOperations: ['apex_run'],
              removeSfOperations: ['retrieve'],
              addSkills: ['dx-code-analyzer-run'],
              removeSkills: ['flows'],
              extraInstructions: 'Prefer small incremental edits.',
            },
          },
        },
      },
    });

    const devOverride = parsed.flows?.['build-on-the-go']?.agentPolicies?.developer;
    assert.ok(devOverride);
    assert.deepEqual(devOverride.addTools, ['git_diff']);
    assert.deepEqual(devOverride.removeTools, ['fast_apply_file']);
    assert.deepEqual(devOverride.addSfOperations, ['apex_run']);
    assert.deepEqual(devOverride.removeSfOperations, ['retrieve']);
    assert.deepEqual(devOverride.addSkills, ['dx-code-analyzer-run']);
    assert.deepEqual(devOverride.removeSkills, ['flows']);
    assert.equal(devOverride.extraInstructions, 'Prefer small incremental edits.');
  });

  it('rejects empty string entries in override arrays', () => {
    const res = FlowAgentPolicyOverrideSchema.safeParse({
      addTools: [''],
    });
    assert.equal(res.success, false);
  });
});

describe('resolveRolePolicy', () => {
  it('exposes all 12 VALID_SF_CLI_OPERATIONS', () => {
    assert.equal(VALID_SF_CLI_OPERATIONS.length, 12);
    assert.ok(VALID_SF_CLI_OPERATIONS.includes('apex_run'));
    assert.ok(VALID_SF_CLI_OPERATIONS.includes('retrieve'));
  });

  it('adds apex_run and run_workspace_command to developer in build-on-the-go while keeping factory-sdd untouched', () => {
    const config = HarnessConfigSchema.parse({
      flows: {
        'build-on-the-go': {
          agentPolicies: {
            developer: {
              addTools: ['run_workspace_command', 'git_diff'],
              addSfOperations: ['apex_run'],
            },
          },
        },
      },
    });

    const botgPolicy = resolveRolePolicy('developer', config, 'build-on-the-go');
    const factoryPolicy = resolveRolePolicy('developer', config, 'factory-sdd');

    assert.equal(botgPolicy.appliedFlowId, 'build-on-the-go');
    assert.ok(botgPolicy.allowedSfOperations.includes('apex_run'));
    assert.ok(botgPolicy.allowedTools.includes('run_workspace_command'));
    assert.ok(botgPolicy.allowedTools.includes('git_diff'));
    // Deduplication check: run_workspace_command is already in base developer policy
    assert.equal(
      botgPolicy.allowedTools.filter((t) => t === 'run_workspace_command').length,
      1
    );

    assert.equal(factoryPolicy.appliedFlowId, undefined);
    assert.ok(!factoryPolicy.allowedSfOperations.includes('apex_run'));
    assert.ok(!factoryPolicy.allowedTools.includes('git_diff'));
  });

  it('applies removeTools and removeSfOperations cleanly', () => {
    const config = HarnessConfigSchema.parse({
      flows: {
        'strict-review': {
          agentPolicies: {
            developer: {
              removeTools: ['write_project_file'],
              removeSfOperations: ['retrieve'],
            },
          },
        },
      },
    });

    const resolved = resolveRolePolicy('developer', config, 'strict-review');
    assert.ok(!resolved.allowedTools.includes('write_project_file'));
    assert.ok(!resolved.allowedSfOperations.includes('retrieve'));
    assert.ok(resolved.allowedTools.includes('read_project_file'));
    assert.ok(resolved.allowedSfOperations.includes('soql_query'));
  });

  it('enforces HARD SAFETY LOCK stripping sf_deploy and wildcards for all non-deploy roles while deploy-manager keeps sf_deploy', () => {
    const nonDeployRoles: SddRole[] = [
      'developer',
      'architect',
      'tester',
      'reviewer',
      'business-developer',
    ];

    for (const role of nonDeployRoles) {
      const config = HarnessConfigSchema.parse({
        flows: {
          'unsafe-flow': {
            agentPolicies: {
              [role]: {
                addTools: ['sf_deploy', '*', 'sf_*', 'sf_d*', 'git_diff'],
              },
            },
          },
        },
      });

      const resolved = resolveRolePolicy(role, config, 'unsafe-flow');
      assert.equal(
        isToolAllowed('sf_deploy', resolved.allowedTools),
        false,
        `Expected sf_deploy to be blocked for role "${role}"`
      );
      assert.ok(!resolved.allowedTools.includes('sf_deploy'));
      assert.ok(!resolved.allowedTools.includes('*'));
      assert.ok(!resolved.allowedTools.includes('sf_*'));
      assert.ok(!resolved.allowedTools.includes('sf_d*'));
      assert.ok(resolved.allowedTools.includes('git_diff'));
    }

    const deployConfig = HarnessConfigSchema.parse({
      flows: {
        'deploy-flow': {
          agentPolicies: {
            'deploy-manager': {
              addTools: ['sf_deploy', 'git_diff'],
            },
          },
        },
      },
    });

    const deployResolved = resolveRolePolicy('deploy-manager', deployConfig, 'deploy-flow');
    assert.equal(isToolAllowed('sf_deploy', deployResolved.allowedTools), true);
    assert.ok(deployResolved.allowedTools.includes('sf_deploy'));
    assert.ok(deployResolved.allowedTools.includes('git_diff'));
  });

  it('applies addSkills, removeSkills (from both optional and required), extraInstructions, and ignores invalid SF ops', () => {
    const config = HarnessConfigSchema.parse({
      flows: {
        'custom-tester': {
          agentPolicies: {
            tester: {
              addSkills: ['dx-code-analyzer-run', 'platform-apex-generate'],
              removeSkills: ['platform-apex-test-run', 'agentforce-dx'],
              addSfOperations: ['apex_run', 'not_a_real_sf_op', 'deploy_prod'],
              extraInstructions: '   Focus on bulk trigger tests.   ',
            },
          },
        },
      },
    });

    const resolved = resolveRolePolicy('tester', config, 'custom-tester');
    assert.ok(resolved.allowedOptionalSkills.includes('dx-code-analyzer-run'));
    // Deduplication check: platform-apex-generate was already in tester allowedOptionalSkills
    assert.equal(
      resolved.allowedOptionalSkills.filter((s) => s === 'platform-apex-generate').length,
      1
    );
    assert.ok(!resolved.requiredSkills.includes('platform-apex-test-run'));
    assert.ok(resolved.requiredSkills.includes('platform-apex-test-generate'));
    assert.ok(!resolved.allowedOptionalSkills.includes('agentforce-dx'));

    assert.ok(resolved.allowedSfOperations.includes('apex_run'));
    assert.ok(!resolved.allowedSfOperations.includes('not_a_real_sf_op' as never));
    assert.ok(!resolved.allowedSfOperations.includes('deploy_prod' as never));

    assert.equal(resolved.extraInstructions, 'Focus on bulk trigger tests.');
    assert.equal(resolved.appliedFlowId, 'custom-tester');
  });

  it('omits extraInstructions when whitespace-only', () => {
    const config = HarnessConfigSchema.parse({
      flows: {
        'blank-instructions': {
          agentPolicies: {
            reviewer: {
              extraInstructions: '   \n\t  ',
            },
          },
        },
      },
    });

    const resolved = resolveRolePolicy('reviewer', config, 'blank-instructions');
    assert.equal(resolved.extraInstructions, undefined);
    assert.equal(resolved.appliedFlowId, 'blank-instructions');
  });

  it('never mutates global ROLE_POLICIES and always returns a fresh object', () => {
    const snapshot = structuredClone(ROLE_POLICIES);

    const config = HarnessConfigSchema.parse({
      flows: {
        mutator: {
          agentPolicies: {
            developer: {
              addTools: ['git_diff'],
              removeTools: ['write_project_file'],
              addSfOperations: ['apex_run'],
              removeSfOperations: ['retrieve'],
              addSkills: ['dx-code-analyzer-run'],
              removeSkills: ['flows'],
              extraInstructions: 'Test immutability',
            },
          },
        },
      },
    });

    const withOverride = resolveRolePolicy('developer', config, 'mutator');
    withOverride.allowedTools.push('mutated_tool');
    withOverride.allowedOptionalSkills.push('mutated_skill');

    const withoutOverride1 = resolveRolePolicy('developer');
    const withoutOverride2 = resolveRolePolicy('developer');

    assert.notEqual(withoutOverride1, ROLE_POLICIES.developer);
    assert.notEqual(withoutOverride1, withoutOverride2);
    assert.notEqual(withoutOverride1.allowedTools, ROLE_POLICIES.developer.allowedTools);
    withoutOverride1.allowedTools.push('another_mutation');

    assert.deepEqual(ROLE_POLICIES, snapshot);
  });
});
