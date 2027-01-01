import { SddRole } from '../../config/agentPolicies';
import { HarnessConfig } from '../../config/schemas/qualityConfig';
import { ContextWindowBreakdown } from '../../core/contextWindow';
import { createLiveFrictionTracker } from '../../core/frictionCollector';
import { ChatMessage, CompletionMeta, ToolDefinition } from '../../core/hostAdapter';
import { FrictionMoment } from '../../core/improvementStore';
import { runFlowPipeline } from '../../core/harnessOrchestrator';
import { AttachedContextFile, FlowMode, listSpecSessions } from '../../core/specStore';
import { PipelineAbortedError } from '../../core/telemetry';
import { UsageEventInput, UsageTracker, WorkflowUsageSummary } from '../../core/usageTracker';
import { runWithProcessAbortSignal } from '../../utils/processRunner';
import { createUnifiedLlmProvider } from '../../providers/providerFactory';
import { launchFlowProcessBridge, resolveFlowWorkerEntry } from '../../workers/flowProcessBridge';
import { McpClientManager } from '../mcp/mcpClient';
import { UiEvent } from '../ui/uiEvents';
import { WebUiHostAdapter } from '../ui/webUiHostAdapter';

export interface StartCoordinatedRunOptions {
  workspaceRoot: string;
  featureRequest: string;
  flowMode?: FlowMode;
  agentRole?: SddRole;
  resumeSpecId?: string;
  resumeFrom?: string;
  attachedFiles: AttachedContextFile[];
  devOrg?: string;
  baseBranch?: string;
  skipTests?: boolean;
  routingProfile?: string;
  useWorktrees?: boolean;
  autoApproveSpec?: boolean;
  forceSpecToPr?: boolean;
  harnessConfig?: HarnessConfig;
  abortSignal: AbortSignal;
  emitEvent: (event: UiEvent) => void;
  completionDriver:
    | ReturnType<typeof createUnifiedLlmProvider>
    | ((
        messages: ChatMessage[],
        tools: ToolDefinition[],
        tier: 'fast' | 'standard' | 'reasoning',
        meta?: CompletionMeta
      ) => Promise<string>);
  externalToolsProvider?: () => ToolDefinition[];
  /** Run the flow in an isolated child process when dist/flow-worker.js is available (default: true). */
  isolateProcess?: boolean;
  onSpecIdResolved?: (specId: string) => void;
  onFinished?: (result: { activeRunSpecId?: string; liveMoments: FrictionMoment[] }) => Promise<void> | void;
}

export interface CoordinatedRunHandle {
  adapter: WebUiHostAdapter;
  usageTracker: UsageTracker;
  createProviderCallbacks: () => {
    onModelSelected: (info: { tier: 'fast' | 'standard' | 'reasoning'; model: string; meta?: CompletionMeta }) => void;
    onUsage: (u: UsageEventInput) => void;
    onContextWindow: (breakdown: ContextWindowBreakdown) => void;
  };
}

const usageUpdatedListeners = new WeakMap<UsageTracker, (summary: WorkflowUsageSummary) => void>();

/**
 * Creates a UsageTracker and provider telemetry callbacks wired to a UI event sink.
 */
export function createRunTelemetryWiring(
  harnessConfig: HarnessConfig | undefined,
  emitEvent: (event: UiEvent) => void
): {
  usageTracker: UsageTracker;
  providerCallbacks: {
    onModelSelected: (info: { tier: 'fast' | 'standard' | 'reasoning'; model: string; meta?: CompletionMeta }) => void;
    onUsage: (u: UsageEventInput) => void;
    onContextWindow: (breakdown: ContextWindowBreakdown) => void;
  };
} {
  const usageTracker = new UsageTracker({
    maxCreditsPerRun: harnessConfig?.budgets?.maxCreditsPerRun,
    maxTokensPerRun: harnessConfig?.budgets?.maxTokensPerRun,
    otlpEndpoint: harnessConfig?.telemetry?.otlpEndpoint,
    otlpHeaders: harnessConfig?.telemetry?.otlpHeaders,
    serviceName: harnessConfig?.telemetry?.serviceName,
  });

  return {
    usageTracker,
    providerCallbacks: {
      onModelSelected: ({ tier, model, meta }) => {
        emitEvent({
          type: 'model_used',
          role: meta?.role ?? 'unknown',
          packageId: meta?.packageId,
          tier,
          model,
          timestamp: new Date().toISOString(),
          ...(meta?.routingDecision ? { routingDecision: meta.routingDecision } : {}),
        });
      },
      onUsage: (u) => {
        const summary = usageTracker.recordUsage(u);
        usageUpdatedListeners.get(usageTracker)?.(summary);
        emitEvent({ type: 'workflow_usage', usage: summary });
      },
      onContextWindow: (breakdown) => {
        emitEvent({ type: 'context_window', breakdown });
      },
    },
  };
}

/**
 * Starts a coordinated workflow run with unified friction tracking, usage accounting,
 * spec_updated tracking, and run_started/run_finished event emission.
 */
export function launchCoordinatedRun(
  opts: StartCoordinatedRunOptions,
  usageTracker: UsageTracker
): { adapter: WebUiHostAdapter; done: Promise<void> } {
  const liveFriction = createLiveFrictionTracker();
  let activeRunSpecId: string | undefined = opts.resumeSpecId;
  const workerEntryPath =
    opts.isolateProcess !== false && !opts.externalToolsProvider
      ? resolveFlowWorkerEntry(opts.workspaceRoot)
      : undefined;

  const mcpManager = workerEntryPath
    ? undefined
    : new McpClientManager(opts.workspaceRoot, {
        sandbox: opts.harnessConfig?.sandbox,
      });
  const mcpStartPromise = mcpManager
    ? Promise.race([
        mcpManager.start().catch(() => [] as ToolDefinition[]),
        new Promise<ToolDefinition[]>((resolve) => setTimeout(() => resolve([]), 10_000)),
        new Promise<ToolDefinition[]>((_, reject) => {
          if (opts.abortSignal.aborted) {
            reject(new PipelineAbortedError('Workflow aborted by user.'));
            return;
          }
          opts.abortSignal.addEventListener(
            'abort',
            () => reject(new PipelineAbortedError('Workflow aborted by user.')),
            { once: true }
          );
        }),
      ])
    : Promise.resolve([] as ToolDefinition[]);

  const combinedExternalToolsProvider = (role?: SddRole): ToolDefinition[] => {
    const hostTools = opts.externalToolsProvider ? opts.externalToolsProvider() : [];
    const mcpTools = mcpManager ? mcpManager.getTools(role) : [];
    if (mcpTools.length === 0) return hostTools;
    const seen = new Set(hostTools.map((t) => t.name));
    return [...hostTools, ...mcpTools.filter((t) => !seen.has(t.name))];
  };

  const handleUiEvent = (ev: UiEvent) => {
    if (ev.type === 'tool_activity' && ev.status === 'running') {
      const summary = usageTracker.recordToolCall(ev.role, ev.packageId);
      opts.emitEvent({ type: 'workflow_usage', usage: summary });
    }
    if (ev.type === 'tool_activity') {
      liveFriction.recordToolActivity(ev);
    }
    if (ev.type === 'spec_updated' && ev.spec?.id) {
      activeRunSpecId = ev.spec.id;
      opts.onSpecIdResolved?.(ev.spec.id);
    }
    opts.emitEvent(ev);
  };

  const adapter = new WebUiHostAdapter(
    opts.workspaceRoot,
    opts.devOrg,
    opts.baseBranch,
    handleUiEvent,
    opts.completionDriver,
    combinedExternalToolsProvider,
    opts.abortSignal,
    opts.skipTests
  );

  const wrappedAdapter = liveFriction.wrapAdapter(adapter);
  usageUpdatedListeners.set(usageTracker, (summary) => {
    adapter.onUsageUpdated?.(summary);
  });

  opts.emitEvent({
    type: 'run_started',
    featureRequest: opts.featureRequest || `Resuming ${opts.resumeSpecId}`,
    flowMode: opts.flowMode,
    agentRole: opts.agentRole,
    resumeSpecId: opts.resumeSpecId,
    skipTests: opts.skipTests,
  });

  const executeFlow = (): Promise<void> => {
    if (workerEntryPath) {
      const flowId = opts.forceSpecToPr ? 'factory-sdd' : opts.flowMode ?? 'sdd';
      const bridge = launchFlowProcessBridge({
        flowId,
        userRequest: opts.featureRequest,
        workspaceRoot: opts.workspaceRoot,
        devOrg: opts.devOrg,
        baseBranch: opts.baseBranch,
        skipTests: opts.skipTests,
        options: {
          attachedFiles: opts.attachedFiles.length > 0 ? opts.attachedFiles : undefined,
          resumeSpecId: opts.resumeSpecId,
          resumeFrom: opts.resumeFrom,
          flowMode: opts.flowMode,
          agentRole: opts.agentRole,
          routingProfile: opts.routingProfile,
          useWorktrees: opts.useWorktrees,
          autoApproveSpec: opts.autoApproveSpec,
          forceSpecToPr: opts.forceSpecToPr,
        },
        abortSignal: opts.abortSignal,
        emitEvent: handleUiEvent,
        completionDriver: opts.completionDriver,
        workerEntryPath,
      });
      adapter.resolveGate = bridge.resolveGate;
      adapter.cancelAllGates = bridge.abortPendingGates;
      return bridge.done;
    }

    return runWithProcessAbortSignal(opts.abortSignal, () =>
      runFlowPipeline(opts.featureRequest, wrappedAdapter, {
        attachedFiles: opts.attachedFiles.length > 0 ? opts.attachedFiles : undefined,
        resumeSpecId: opts.resumeSpecId,
        resumeFrom: opts.resumeFrom,
        flowMode: opts.flowMode,
        agentRole: opts.agentRole,
        routingProfile: opts.routingProfile,
        useWorktrees: opts.useWorktrees,
        autoApproveSpec: opts.autoApproveSpec,
        forceSpecToPr: opts.forceSpecToPr,
      })
    );
  };

  const done = mcpStartPromise
    .then(() => executeFlow())
    .then(() => opts.emitEvent({ type: 'run_finished', success: true }))
    .catch((err: unknown) => {
      const aborted = opts.abortSignal.aborted || err instanceof PipelineAbortedError;
      opts.emitEvent({
        type: 'run_finished',
        success: false,
        aborted,
        error: err instanceof Error ? err.message : String(err),
      });
    })
    .finally(async () => {
      if (mcpManager) {
        await Promise.race([
          mcpManager.close().catch(() => {}),
          new Promise<void>((resolve) => setTimeout(resolve, opts.abortSignal.aborted ? 2_000 : 10_000)),
        ]);
      }
      const specs = await listSpecSessions(opts.workspaceRoot).catch(() => []);
      opts.emitEvent({ type: 'specs_updated', specs });
      await opts.onFinished?.({
        activeRunSpecId: activeRunSpecId ?? specs[0]?.id,
        liveMoments: liveFriction.getMoments(),
      });
    });

  return { adapter, done };
}
