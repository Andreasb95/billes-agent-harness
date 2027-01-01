import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import test from 'node:test';
import {
  getDefaultHarnessConfig,
  HarnessConfigSchema,
} from '../src/config/schemas/qualityConfig';
import {
  applyPerFlowConfigOverrides,
  FlowRegistry,
  loadWorkspaceFlows,
  registerBuiltinFlows,
} from '../src/core/flows';
import type { IdeHostAdapter } from '../src/core/hostAdapter';

test('HarnessConfigSchema parses per-flow overrides cleanly', () => {
  const parsed = HarnessConfigSchema.parse({
    provider: 'copilot',
    flows: {
      sdd: {
        enabled: true,
        routingProfile: 'balanced',
        useWorktrees: true,
        budgets: {
          maxCreditsPerRun: 250,
          maxTokensPerRun: 120_000,
          maxToolCallsPerAgent: 60,
          maxParallelToolCalls: 12,
          maxAgentTurns: 25,
        },
        retries: {
          devTestCycles: 4,
          reviewRounds: 3,
          reviewRepairCycles: 4,
        },
        autonomy: {
          mode: 'spec-to-pr',
          autoCreatePr: true,
          skipDeployGate: true,
          autoApproveSpec: true,
          maxRunCostUsd: 15.5,
        },
      },
      'custom-audit': {
        enabled: false,
        budgets: {
          maxAgentTurns: 8,
        },
      },
    },
  });

  assert.equal(parsed.flows?.sdd?.enabled, true);
  assert.equal(parsed.flows?.sdd?.routingProfile, 'balanced');
  assert.equal(parsed.flows?.sdd?.useWorktrees, true);
  assert.equal(parsed.flows?.sdd?.budgets?.maxCreditsPerRun, 250);
  assert.equal(parsed.flows?.sdd?.budgets?.maxTokensPerRun, 120_000);
  assert.equal(parsed.flows?.sdd?.budgets?.maxToolCallsPerAgent, 60);
  assert.equal(parsed.flows?.sdd?.budgets?.maxParallelToolCalls, 12);
  assert.equal(parsed.flows?.sdd?.budgets?.maxAgentTurns, 25);
  assert.equal(parsed.flows?.sdd?.retries?.devTestCycles, 4);
  assert.equal(parsed.flows?.sdd?.retries?.reviewRounds, 3);
  assert.equal(parsed.flows?.sdd?.retries?.reviewRepairCycles, 4);
  assert.equal(parsed.flows?.sdd?.autonomy?.mode, 'spec-to-pr');
  assert.equal(parsed.flows?.sdd?.autonomy?.autoCreatePr, true);
  assert.equal(parsed.flows?.sdd?.autonomy?.skipDeployGate, true);
  assert.equal(parsed.flows?.sdd?.autonomy?.autoApproveSpec, true);
  assert.equal(parsed.flows?.sdd?.autonomy?.maxRunCostUsd, 15.5);
  assert.equal(parsed.flows?.['custom-audit']?.enabled, false);
  assert.equal(parsed.flows?.['custom-audit']?.budgets?.maxAgentTurns, 8);

  const invalid = HarnessConfigSchema.safeParse({
    flows: {
      sdd: {
        retries: { reviewRounds: 99 },
      },
    },
  });
  assert.equal(invalid.success, false);
});

test('applyPerFlowConfigOverrides merges overrides without mutating baseConfig', () => {
  const baseConfig = getDefaultHarnessConfig();
  baseConfig.routingProfile = 'default-profile';
  baseConfig.git.useWorktrees = false;
  baseConfig.budgets.maxToolCallsPerAgent = 45;
  baseConfig.budgets.maxAgentTurns = 18;
  baseConfig.retries.devTestCycles = 3;
  baseConfig.retries.reviewRounds = 2;
  baseConfig.autonomy.mode = 'interactive';
  baseConfig.autonomy.autoApproveSpec = false;
  baseConfig.autonomy.maxRunCostUsd = 5.0;
  baseConfig.flows = {
    'fast-sdd': {
      routingProfile: 'speed',
      useWorktrees: true,
      budgets: {
        maxCreditsPerRun: 50,
        maxAgentTurns: 10,
      },
      retries: {
        devTestCycles: 1,
        reviewRounds: 1,
      },
      autonomy: {
        mode: 'spec-to-pr',
        autoApproveSpec: true,
        maxRunCostUsd: 2.5,
      },
    },
  };

  const merged = applyPerFlowConfigOverrides(baseConfig, 'fast-sdd');

  assert.equal(merged.routingProfile, 'speed');
  assert.equal(merged.git.useWorktrees, true);
  assert.equal(merged.budgets.maxCreditsPerRun, 50);
  assert.equal(merged.budgets.maxAgentTurns, 10);
  assert.equal(merged.budgets.maxToolCallsPerAgent, 45);
  assert.equal(merged.retries.devTestCycles, 1);
  assert.equal(merged.retries.reviewRounds, 1);
  assert.equal(merged.retries.reviewRepairCycles, 2);
  assert.equal(merged.autonomy.mode, 'spec-to-pr');
  assert.equal(merged.autonomy.autoApproveSpec, true);
  assert.equal(merged.autonomy.maxRunCostUsd, 2.5);

  // Verify baseConfig was not mutated
  assert.equal(baseConfig.routingProfile, 'default-profile');
  assert.equal(baseConfig.git.useWorktrees, false);
  assert.equal(baseConfig.budgets.maxCreditsPerRun, undefined);
  assert.equal(baseConfig.budgets.maxAgentTurns, 18);
  assert.equal(baseConfig.retries.devTestCycles, 3);
  assert.equal(baseConfig.retries.reviewRounds, 2);
  assert.equal(baseConfig.autonomy.mode, 'interactive');
  assert.equal(baseConfig.autonomy.autoApproveSpec, false);
  assert.equal(baseConfig.autonomy.maxRunCostUsd, 5.0);

  // Unmatched flow ID returns an independent clone
  const unchanged = applyPerFlowConfigOverrides(baseConfig, 'non-existent-flow');
  assert.notEqual(unchanged, baseConfig);
  assert.notEqual(unchanged.budgets, baseConfig.budgets);
  assert.equal(unchanged.routingProfile, 'default-profile');
});

test('loadWorkspaceFlows loads .json declarative and .cjs custom flows and skips malformed files', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'workspace-flows-test-'));
  try {
    const registry = new FlowRegistry();
    registerBuiltinFlows(registry);

    // Missing .harness/flows directory returns []
    const emptyLoaded = await loadWorkspaceFlows(tmpDir, registry);
    assert.deepEqual(emptyLoaded, []);

    const flowsDir = path.join(tmpDir, '.harness', 'flows');
    await fs.mkdir(flowsDir, { recursive: true });

    // 1. Valid declarative .json flow wrapping sdd
    await fs.writeFile(
      path.join(flowsDir, '01-express-sdd.json'),
      JSON.stringify(
        {
          id: 'express-sdd',
          name: 'Express SDD',
          description: 'Fast SDD variant with reduced turns and worktrees enabled.',
          kind: 'pipeline',
          baseFlow: 'sdd',
          configOverrides: {
            routingProfile: 'fast-tier',
            useWorktrees: true,
            budgets: {
              maxAgentTurns: 12,
              maxCreditsPerRun: 75,
            },
            retries: {
              devTestCycles: 2,
            },
          },
          uiHints: {
            launcherTitle: 'Express SDD',
            bannerLabel: 'Express SDD Mode',
          },
        },
        null,
        2
      ),
      'utf-8'
    );

    // 2. Valid .cjs custom flow module (module.exports = FlowDefinition)
    await fs.writeFile(
      path.join(flowsDir, '02-custom-audit.cjs'),
      `
module.exports = {
  metadata: {
    id: 'custom-security-audit',
    name: 'Custom Security Audit',
    description: 'Workspace-defined custom audit flow.',
    kind: 'interactive',
  },
  run: async (userRequest, adapter) => {
    adapter.streamMarkdown('AUDITED:' + userRequest);
  },
};
`,
      'utf-8'
    );

    // 3. Valid .cjs custom flow module using named export `flow`
    await fs.writeFile(
      path.join(flowsDir, '03-named-export.cjs'),
      `
module.exports.flow = {
  metadata: {
    id: 'named-export-flow',
    name: 'Named Export Flow',
    description: 'Exported via module.exports.flow',
    kind: 'autonomous',
  },
  run: async () => {},
};
`,
      'utf-8'
    );

    // 4. Malformed JSON file (should be skipped gracefully)
    await fs.writeFile(path.join(flowsDir, '04-broken.json'), '{ invalid json', 'utf-8');

    // 5. Schema-invalid JSON file (missing required fields, should be skipped)
    await fs.writeFile(
      path.join(flowsDir, '05-invalid-schema.json'),
      JSON.stringify({ id: '', name: '' }),
      'utf-8'
    );

    // 6. Malformed CJS module (throws on require, should be skipped)
    await fs.writeFile(
      path.join(flowsDir, '06-broken-module.cjs'),
      `throw new Error('intentional load failure');`,
      'utf-8'
    );

    const loaded = await loadWorkspaceFlows(tmpDir, registry);
    assert.equal(loaded.length, 3);
    assert.deepEqual(
      loaded.map((m) => m.id),
      ['express-sdd', 'custom-security-audit', 'named-export-flow']
    );

    // Verify declarative flow registration & resolveConfig
    const expressFlow = registry.require('express-sdd');
    assert.equal(expressFlow.metadata.name, 'Express SDD');
    assert.equal(expressFlow.metadata.uiHints?.launcherTitle, 'Express SDD');
    assert.equal(expressFlow.metadata.uiHints?.bannerLabel, 'Express SDD Mode');
    assert.ok(expressFlow.resolveConfig);

    const baseCfg = getDefaultHarnessConfig();
    const resolvedCfg = expressFlow.resolveConfig!(baseCfg);
    assert.equal(resolvedCfg.routingProfile, 'fast-tier');
    assert.equal(resolvedCfg.git.useWorktrees, true);
    assert.equal(resolvedCfg.budgets.maxAgentTurns, 12);
    assert.equal(resolvedCfg.budgets.maxCreditsPerRun, 75);
    assert.equal(resolvedCfg.retries.devTestCycles, 2);
    // Base config remains untouched
    assert.equal(baseCfg.git.useWorktrees, false);
    assert.equal(baseCfg.budgets.maxAgentTurns, 18);

    // Verify .cjs custom flow execution
    const auditFlow = registry.require('custom-security-audit');
    assert.equal(auditFlow.metadata.kind, 'interactive');
    let streamed = '';
    const mockAdapter = {
      workspaceRoot: tmpDir,
      streamMarkdown: (chunk: string) => {
        streamed += chunk;
      },
    } as unknown as IdeHostAdapter;
    await auditFlow.run('Check FLS', mockAdapter);
    assert.equal(streamed, 'AUDITED:Check FLS');

    assert.equal(registry.has('named-export-flow'), true);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
});
