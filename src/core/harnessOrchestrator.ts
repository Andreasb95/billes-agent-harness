import { defaultFlowRegistry, loadWorkspaceFlows, registerBuiltinFlows } from './flows';
import { FlowRunOptions } from './flows/flowRegistry';
import { sddFlow } from './flows/sddFlow';
import { IdeHostAdapter } from './hostAdapter';
import { loadSpecSession, normalizeFlowMode } from './specStore';

export type RunPipelineOptions = FlowRunOptions;

/**
 * Dispatches execution to the selected workflow module via the FlowRegistry.
 */
export async function runFlowPipeline(
  userRequest: string,
  adapter: IdeHostAdapter,
  options?: RunPipelineOptions
): Promise<void> {
  registerBuiltinFlows();
  await loadWorkspaceFlows(adapter.workspaceRoot, defaultFlowRegistry).catch(() => []);

  let effectiveMode: string | undefined = options?.flowMode;
  if (!effectiveMode && options?.resumeSpecId) {
    const existing = await loadSpecSession(adapter.workspaceRoot, options.resumeSpecId).catch(
      () => undefined
    );
    effectiveMode = existing?.flowMode;
  }

  const flowId = options?.forceSpecToPr
    ? 'factory-sdd'
    : typeof effectiveMode === 'string' && defaultFlowRegistry.has(effectiveMode)
      ? effectiveMode
      : normalizeFlowMode(effectiveMode);

  const flow = defaultFlowRegistry.require(flowId);
  return flow.run(userRequest, adapter, options);
}

/**
 * Backwards-compatible entrypoint for the standard SDD pipeline (and factory-sdd when forceSpecToPr is set).
 */
export async function runHarnessPipeline(
  userFeatureRequest: string,
  adapter: IdeHostAdapter,
  options?: RunPipelineOptions
): Promise<void> {
  registerBuiltinFlows();
  const flowId = options?.forceSpecToPr ? 'factory-sdd' : sddFlow.metadata.id;
  return defaultFlowRegistry.require(flowId).run(userFeatureRequest, adapter, options);
}
