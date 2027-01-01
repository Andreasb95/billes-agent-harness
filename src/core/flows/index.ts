import { buildOnTheGoFlow } from './buildOnTheGoFlow';
import { factorySddFlow } from './factorySddFlow';
import { applyFlowOverrideConfig, applyPerFlowConfigOverrides, loadWorkspaceFlows } from './flowLoader';
import {
  defaultFlowRegistry,
  FlowDefinition,
  FlowKind,
  FlowMetadata,
  FlowRegistry,
  FlowRunOptions,
  FlowUiHints,
} from './flowRegistry';
import { sddFlow } from './sddFlow';
import { systemDesignFlow } from './systemDesignFlow';

let registered = false;

/**
 * Registers all built-in modular flows in the default FlowRegistry.
 * Safe to call multiple times (idempotent).
 */
export function registerBuiltinFlows(registry: FlowRegistry = defaultFlowRegistry): FlowRegistry {
  if (registry === defaultFlowRegistry && registered) {
    return registry;
  }
  registry.register(sddFlow);
  registry.register(factorySddFlow);
  registry.register(systemDesignFlow);
  registry.register(buildOnTheGoFlow);
  if (registry === defaultFlowRegistry) {
    registered = true;
  }
  return registry;
}

registerBuiltinFlows();

export {
  applyFlowOverrideConfig,
  applyPerFlowConfigOverrides,
  buildOnTheGoFlow,
  defaultFlowRegistry,
  factorySddFlow,
  loadWorkspaceFlows,
  sddFlow,
  systemDesignFlow,
  FlowRegistry,
};
export type { FlowDefinition, FlowKind, FlowMetadata, FlowRunOptions, FlowUiHints };
