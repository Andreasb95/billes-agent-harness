import { HarnessConfig } from '../../config/schemas/qualityConfig';
import { STAGE_ORDER } from '../stages/pipelineHelpers';
import { FlowDefinition, FlowRunOptions } from './flowRegistry';
import { runSddPipeline } from './sddFlow';

/**
 * Derives the isolated Factory (`spec-to-pr`) HarnessConfig by applying factory-specific
 * budgets, retry limits, and autonomous PR policies without mutating standard SDD runs.
 */
export function resolveFactorySddConfig(
  baseConfig: HarnessConfig,
  options?: FlowRunOptions
): HarnessConfig {
  const fCfg = baseConfig.factory;
  return {
    ...baseConfig,
    budgets: {
      ...baseConfig.budgets,
      ...(fCfg?.maxCreditsPerRun !== undefined ? { maxCreditsPerRun: fCfg.maxCreditsPerRun } : {}),
      ...(fCfg?.maxTokensPerRun !== undefined ? { maxTokensPerRun: fCfg.maxTokensPerRun } : {}),
      ...(fCfg?.maxToolCallsPerAgent !== undefined
        ? { maxToolCallsPerAgent: fCfg.maxToolCallsPerAgent }
        : {}),
      ...(fCfg?.maxParallelToolCalls !== undefined
        ? { maxParallelToolCalls: fCfg.maxParallelToolCalls }
        : {}),
      ...(fCfg?.maxAgentTurns !== undefined ? { maxAgentTurns: fCfg.maxAgentTurns } : {}),
    },
    retries: {
      ...baseConfig.retries,
      ...(fCfg?.devTestCycles !== undefined ? { devTestCycles: fCfg.devTestCycles } : {}),
      ...(fCfg?.reviewRounds !== undefined ? { reviewRounds: fCfg.reviewRounds } : {}),
      ...(fCfg?.reviewRepairCycles !== undefined
        ? { reviewRepairCycles: fCfg.reviewRepairCycles }
        : {}),
    },
    autonomy: {
      ...baseConfig.autonomy,
      mode: 'spec-to-pr',
      autoCreatePr: true,
      skipDeployGate: true,
      ...(fCfg?.maxRunCostUsd !== undefined ? { maxRunCostUsd: fCfg.maxRunCostUsd } : {}),
      ...(options?.autoApproveSpec !== undefined
        ? { autoApproveSpec: options.autoApproveSpec }
        : {}),
    },
  };
}

/**
 * Autonomous Factory Spec-to-PR flow. Uses its own FlowDefinition and config resolver
 * so Factory behavior can be customized independently of interactive SDD runs.
 */
export const factorySddFlow: FlowDefinition = {
  metadata: {
    id: 'factory-sdd',
    name: 'Factory Spec-to-PR',
    description: 'Autonomous Spec-to-PR pipeline executed by Factory Workers in isolated worktrees.',
    kind: 'autonomous',
    supportsWorktrees: true,
    supportsResume: true,
    supportsSpecToPr: true,
    hiddenFromLauncher: true,
    uiHints: {
      launcherTitle: 'Factory Spec-to-PR',
      thinkingLabel: 'Factory Worker executing Spec-to-PR...',
      bannerLabel: 'Factory Spec-to-PR',
    },
  },
  resolveConfig: resolveFactorySddConfig,
  shouldSkipFingerprintOnResume: (session) =>
    STAGE_ORDER[session.currentStage] >= STAGE_ORDER['deploy'],
  run: (userRequest, adapter, options) =>
    runSddPipeline(userRequest, adapter, options, {
      resolveConfig: (baseConfig) => resolveFactorySddConfig(baseConfig, options),
      shouldSkipFingerprintOnResume: (session) =>
        STAGE_ORDER[session.currentStage] >= STAGE_ORDER['deploy'],
    }),
};
