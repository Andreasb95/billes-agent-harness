import {
  CopilotClient,
  ModelInfo,
  SandboxConfig,
  SessionEvent,
  Tool,
  ToolResultObject,
  approveAll,
  defineTool,
} from '@github/copilot-sdk';
import { z } from 'zod';
import { CopilotSandboxConfig, DEFAULT_COPILOT_SANDBOX_CONFIG } from '../config/schemas/qualityConfig';
import { ToolConcurrencyGateOptions, wrapToolsWithConcurrencyGate } from './llmDecorators';
import { ContextWindowBreakdown, computeContextWindowBreakdown, estimateTokens } from '../core/contextWindow';
import { ChatMessage, CompletionMeta, ToolDefinition } from '../core/hostAdapter';
import { DEFAULT_MAX_INLINE_TOOL_RESULT_CHARS, maybeOffloadToolResult } from '../core/scratchpad';
import { PipelineAbortedError } from '../core/telemetry';

export const COPILOT_TOOL_SEARCH_DEFER_THRESHOLD = 7;

export interface ModelSelectionEvent {
  tier: 'fast' | 'standard' | 'reasoning';
  model: string;
  meta?: CompletionMeta;
}

export interface UsageReportedEvent {
  role: string;
  packageId?: string;
  model: string;
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  aiCredits: number;
  maxPromptTokens?: number;
}

export interface CopilotCliProviderOptions {
  modelOverride?: string;
  tierModels?: {
    fast?: string;
    standard?: string;
    reasoning?: string;
    roles?: Record<string, string>;
  };
  timeoutMs?: number;
  maxAgentTurns?: number;
  maxParallelToolCalls?: number;
  maxInlineToolResultChars?: number;
  sandbox?: CopilotSandboxConfig;
  workingDirectory?: string;
  signal?: AbortSignal;
  onModelSelected?: (event: ModelSelectionEvent) => void;
  onUsage?: (event: UsageReportedEvent) => void;
  onContextWindow?: (breakdown: ContextWindowBreakdown) => void;
  onTextDelta?: (delta: string, meta?: CompletionMeta) => void;
  onReasoningDelta?: (delta: string, meta?: CompletionMeta) => void;
  /** Optional factory for injecting a mock/custom CopilotClient (useful for testing). */
  clientFactory?: () => Pick<CopilotClient, 'start' | 'listModels' | 'createSession' | 'stop' | 'forceStop'>;
}

/**
 * Returns true if the current platform supports the GitHub Copilot SDK OS-level sandbox.
 */
export function isCopilotSandboxSupported(platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'darwin' || platform === 'linux' || platform === 'win32';
}

/**
 * Converts harness sandbox settings (plus optional `BILLES_SANDBOX` env override)
 * into `@github/copilot-sdk`'s `SandboxConfig`.
 * When `mode` is `'auto'` (the default), auto-enables Copilot sandbox when supported on the host OS.
 */
export function buildCopilotSdkSandboxConfig(
  cfg?: CopilotSandboxConfig,
  opts?: { platform?: NodeJS.Platform; sandboxSupported?: boolean }
): SandboxConfig {
  const envFlag = process.env.BILLES_SANDBOX?.trim().toLowerCase();
  const resolved = cfg ?? DEFAULT_COPILOT_SANDBOX_CONFIG;
  const supported = opts?.sandboxSupported ?? isCopilotSandboxSupported(opts?.platform);
  const modeEnabled =
    resolved.mode === 'auto'
      ? resolved.enabled !== false && supported
      : resolved.mode
        ? resolved.mode === 'copilot' && resolved.enabled
        : resolved.enabled;
  const enabled =
    envFlag === '0' || envFlag === 'false'
      ? false
      : envFlag === '1' || envFlag === 'true'
        ? true
        : modeEnabled;

  if (!enabled) {
    return { enabled: false };
  }

  const hasFsPolicy =
    (resolved.readonlyPaths?.length ?? 0) > 0 || (resolved.readwritePaths?.length ?? 0) > 0;
  const configuredHosts = resolved.allowedHosts ?? [];
  const hasNetPolicy = configuredHosts.length > 0;
  const effectiveAllowedHosts = hasNetPolicy
    ? Array.from(new Set([...configuredHosts, '127.0.0.1', 'localhost', '::1']))
    : undefined;

  return {
    enabled: true,
    addCurrentWorkingDirectory: resolved.addCurrentWorkingDirectory,
    sandboxMcpServers: resolved.sandboxMcpServers,
    sandboxLspServers: resolved.sandboxLspServers,
    sandboxExtensions: resolved.sandboxExtensions,
    allowBypass: resolved.allowBypass,
    allowDevToolAccess: resolved.allowDevToolAccess,
    userPolicy: {
      ...(hasFsPolicy
        ? {
            filesystem: {
              ...(resolved.readonlyPaths?.length ? { readonlyPaths: resolved.readonlyPaths } : {}),
              ...(resolved.readwritePaths?.length ? { readwritePaths: resolved.readwritePaths } : {}),
            },
          }
        : {}),
      network: {
        allowLocalNetwork: true,
        ...(effectiveAllowedHosts ? { allowedHosts: effectiveAllowedHosts } : {}),
      },
    },
  };
}

export interface SdkToolOffloadOptions {
  workspaceRoot?: string;
  sessionOrPackageId?: string;
  maxInlineChars?: number;
}

export function buildSdkTools(
  tools: ToolDefinition[],
  onToolTokens: (tokens: number, toolName?: string) => void,
  gateOptions?: ToolConcurrencyGateOptions,
  offloadOptions?: SdkToolOffloadOptions
): Tool<unknown>[] {
  const gatedTools = wrapToolsWithConcurrencyGate(tools, gateOptions);
  const maxInlineChars = offloadOptions?.maxInlineChars ?? DEFAULT_MAX_INLINE_TOOL_RESULT_CHARS;
  let sdkCallSeq = 0;

  return gatedTools.map((t) => {
    const runtimeSchema: z.ZodType<unknown> =
      t.zodSchema ??
      (t.inputSchema?.type === 'object' ? z.record(z.string(), z.unknown()) : z.unknown());

    return defineTool<unknown>(t.name, {
      description: t.description,
      parameters: t.inputSchema,
      handler: async (args: unknown, invocation?: { toolCallId?: string }): Promise<ToolResultObject | unknown> => {
        const parsed = runtimeSchema.safeParse(args);
        if (!parsed.success) {
          const errMsg = `Invalid tool arguments for "${t.name}": ${parsed.error.issues
            .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
            .join('; ')}`;
          onToolTokens(estimateTokens(errMsg), t.name);
          return {
            textResultForLlm: errMsg,
            resultType: 'failure',
            error: errMsg,
          } satisfies ToolResultObject;
        }

        const toolCallId = invocation?.toolCallId ?? `sdk-${++sdkCallSeq}`;
        try {
          const res = await t.execute(parsed.data);
          const rawText = typeof res === 'string' ? res : JSON.stringify(res);
          const offloaded = await maybeOffloadToolResult(rawText, {
            workspaceRoot: offloadOptions?.workspaceRoot,
            sessionOrPackageId: offloadOptions?.sessionOrPackageId ?? 'copilot',
            toolCallId,
            toolName: t.name,
            maxInlineChars,
          });
          const effectiveText = offloaded.text;
          onToolTokens(estimateTokens(effectiveText), t.name);

          if (res && typeof res === 'object' && 'error' in res && (res as { error?: unknown }).error) {
            const errText = String((res as { error: unknown }).error);
            return {
              textResultForLlm: effectiveText,
              resultType: 'failure',
              error: errText,
            } satisfies ToolResultObject;
          }
          if (effectiveText !== rawText) {
            return effectiveText;
          }
          return res;
        } catch (err: unknown) {
          const errMsg = err instanceof Error ? err.message : String(err);
          const offloaded = await maybeOffloadToolResult(errMsg, {
            workspaceRoot: offloadOptions?.workspaceRoot,
            sessionOrPackageId: offloadOptions?.sessionOrPackageId ?? 'copilot',
            toolCallId,
            toolName: t.name,
            maxInlineChars,
          });
          onToolTokens(estimateTokens(offloaded.text), t.name);
          return {
            textResultForLlm: offloaded.text,
            resultType: 'failure',
            error: offloaded.text,
          } satisfies ToolResultObject;
        }
      },
    });
  });
}

const TIER_PREFERENCES: Record<'fast' | 'standard' | 'reasoning', string[]> = {
  fast: ['gpt-4o-mini', 'gpt-4.1-mini', 'claude-haiku-4.5', 'gpt-4o', 'gpt-4.1'],
  standard: ['claude-sonnet-4.5', 'claude-sonnet-4', 'gpt-4.1', 'gpt-4o', 'claude-sonnet-4.6'],
  reasoning: [
    'claude-sonnet-4.5',
    'claude-sonnet-4',
    'claude-opus-4.5',
    'claude-opus-4.6',
    'o3',
    'o4-mini',
    'gpt-4.1',
    'gpt-4o',
  ],
};

function pickModelFromList(
  models: ModelInfo[],
  tier: 'fast' | 'standard' | 'reasoning'
): string | undefined {
  const enabled = models.filter((m) => m.policy?.state !== 'disabled');
  const pool = enabled.length > 0 ? enabled : models;
  if (pool.length === 0) {
    return undefined;
  }

  const availableIds = new Set(pool.map((m) => m.id));
  for (const candidate of TIER_PREFERENCES[tier]) {
    if (availableIds.has(candidate)) {
      return candidate;
    }
  }
  return pool[0].id;
}

export interface CopilotCliCompletionFn {
  (
    messages: ChatMessage[],
    tools: ToolDefinition[],
    tier: 'fast' | 'standard' | 'reasoning',
    meta?: CompletionMeta
  ): Promise<string>;
  closeSession: (sessionKey: string) => Promise<void>;
  dispose: () => Promise<void>;
}

type CopilotClientLike = Pick<CopilotClient, 'start' | 'listModels' | 'createSession' | 'stop' | 'forceStop'>;
type CopilotSessionLike = Awaited<ReturnType<CopilotClient['createSession']>>;

function splitChatMessages(messages: ChatMessage[]): {
  systemContent: string;
  prompt: string;
  latestUserPrompt: string;
} {
  const systemParts: string[] = [];
  const conversationParts: string[] = [];
  let latestUserPrompt = '';

  for (const m of messages) {
    if (m.role === 'system') {
      systemParts.push(m.content);
    } else {
      if (m.role === 'user') {
        latestUserPrompt = m.content;
      }
      conversationParts.push(`[${m.role.toUpperCase()}]\n${m.content}`);
    }
  }

  const prompt = conversationParts.join('\n\n');
  return {
    systemContent: systemParts.join('\n\n').trim(),
    prompt,
    latestUserPrompt: latestUserPrompt || prompt,
  };
}

function createSettledPromise(): {
  promise: Promise<void>;
  resolve: () => void;
  reject: (err: Error) => void;
} {
  let settled = false;
  let resolveFn!: () => void;
  let rejectFn!: (err: Error) => void;

  const promise = new Promise<void>((resolve, reject) => {
    resolveFn = () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    };
    rejectFn = (err: Error) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    };
  });

  return { promise, resolve: resolveFn, reject: rejectFn };
}

const NANO_AIU_PER_AIU = 1e9;

interface UsageTurnState {
  seenUsageIds: Set<string>;
  billedFallbackCostInTurn: boolean;
}

/**
 * Resolves AI credits from `assistant.usage` event data.
 * Prefers `copilotUsage.totalNanoAiu` (1 AI credit = 1e9 nano-AIU).
 * When falling back to `d.cost` (billing multiplier), only counts it once per
 * user-initiated turn so multi-step internal tool loops do not multiply `d.cost` by N.
 */
function resolveAiCredits(
  d: Extract<SessionEvent, { type: 'assistant.usage' }>['data'],
  turnState?: UsageTurnState
): number {
  const totalNanoAiu = d.copilotUsage?.totalNanoAiu;
  if (typeof totalNanoAiu === 'number' && Number.isFinite(totalNanoAiu)) {
    return totalNanoAiu / NANO_AIU_PER_AIU;
  }
  const fallbackCost = d.cost ?? 0;
  if (fallbackCost <= 0 || !turnState) {
    return fallbackCost;
  }
  if (d.initiator === 'sub-agent' || turnState.billedFallbackCostInTurn) {
    return 0;
  }
  turnState.billedFallbackCostInTurn = true;
  return fallbackCost;
}

function reportUsageAndContext(params: {
  event: Extract<SessionEvent, { type: 'assistant.usage' }>;
  modelId?: string;
  meta?: CompletionMeta;
  messages: ChatMessage[];
  tools: ToolDefinition[];
  toolResultsTokens: number;
  toolResultsByTool?: Record<string, number>;
  options?: CopilotCliProviderOptions;
  turnState?: UsageTurnState;
}): void {
  const { event, modelId, meta, messages, tools, toolResultsTokens, toolResultsByTool, options, turnState } = params;
  const d = event.data;
  const usageId = d.accounting?.usageId ?? d.apiCallId;
  if (usageId && turnState) {
    if (turnState.seenUsageIds.has(usageId)) {
      return;
    }
    turnState.seenUsageIds.add(usageId);
  }
  const role = meta?.role ?? 'unknown';
  const usedModel = d.model || modelId || 'fusion';
  const inputTokens = d.inputTokens ?? 0;

  options?.onUsage?.({
    role,
    packageId: meta?.packageId,
    model: usedModel,
    inputTokens,
    cacheReadTokens: d.cacheReadTokens ?? 0,
    cacheWriteTokens: d.cacheWriteTokens ?? 0,
    outputTokens: d.outputTokens ?? 0,
    aiCredits: resolveAiCredits(d, turnState),
    maxPromptTokens: d.maxPromptTokens,
  });

  options?.onContextWindow?.(
    computeContextWindowBreakdown({
      role,
      packageId: meta?.packageId,
      model: usedModel,
      messages,
      tools,
      toolResultsTokens,
      toolResultsByTool,
      actualInputTokens: inputTokens > 0 ? inputTokens : undefined,
      maxPromptTokens: d.maxPromptTokens,
    })
  );
}

function buildSessionSystemMessage(
  systemContent: string,
  meta?: CompletionMeta,
  toolCount = 0
):
  | {
      systemMessage:
        | { mode: 'append'; content: string }
        | { mode: 'replace'; content: string }
        | {
            mode: 'customize';
            sections: Record<string, { action: 'remove' }>;
            content: string;
          };
    }
  | Record<string, never> {
  if (!systemContent) {
    return {};
  }
  const role = meta?.role;
  if (
    toolCount === 0 &&
    (role === 'compactor' || role === 'fast-apply' || role === 'evaluation-agent')
  ) {
    return { systemMessage: { mode: 'replace' as const, content: systemContent } };
  }
  if (
    role === 'business-developer' ||
    role === 'architect' ||
    role === 'developer' ||
    role === 'tester' ||
    role === 'reviewer' ||
    role === 'deploy-manager'
  ) {
    return {
      systemMessage: {
        mode: 'customize' as const,
        sections: {
          tone: { action: 'remove' as const },
          code_change_rules: { action: 'remove' as const },
          tool_efficiency: { action: 'remove' as const },
          custom_instructions: { action: 'remove' as const },
          last_instructions: { action: 'remove' as const },
        },
        content: systemContent,
      },
    };
  }
  return { systemMessage: { mode: 'append' as const, content: systemContent } };
}

export function createCopilotCliProvider(options?: CopilotCliProviderOptions): CopilotCliCompletionFn {
  const client: CopilotClientLike = options?.clientFactory ? options.clientFactory() : new CopilotClient();
  let startPromise: Promise<void> | undefined;
  let cachedModels: ModelInfo[] | undefined;
  const activeSessions = new Map<string, CopilotSessionLike>();
  const seenUsageIdsBySession = new Map<string, Set<string>>();

  async function ensureStartedAndListModels(): Promise<ModelInfo[]> {
    if (!startPromise) {
      startPromise = client.start();
    }
    await startPromise;
    if (!cachedModels) {
      try {
        cachedModels = await client.listModels();
      } catch {
        cachedModels = [];
      }
    }
    return cachedModels;
  }

  async function resolveModel(tier: 'fast' | 'standard' | 'reasoning', role?: string): Promise<string | undefined> {
    const configuredRole = role ? options?.tierModels?.roles?.[role]?.trim() : undefined;
    if (configuredRole) {
      return configuredRole;
    }

    const perTierEnv = process.env[`BILLES_MODEL_${tier.toUpperCase()}`];
    if (perTierEnv?.trim()) {
      return perTierEnv.trim();
    }

    const configuredTier = options?.tierModels?.[tier];
    if (configuredTier?.trim()) {
      return configuredTier.trim();
    }

    const explicit = options?.modelOverride || process.env.BILLES_MODEL || process.env.COPILOT_MODEL;
    if (explicit?.trim()) {
      return explicit.trim();
    }

    // Use a genuine fast/low-cost model for 'fast' tier when available, rather than defaulting to standard Fusion
    if (tier === 'fast') {
      const models = await ensureStartedAndListModels();
      const fastPick = pickModelFromList(models, 'fast');
      if (fastPick) {
        return fastPick;
      }
    }

    // Default standard/reasoning to Copilot Fusion unless disabled
    if (!process.env.BILLES_DISABLE_FUSION) {
      return 'fusion';
    }

    const models = await ensureStartedAndListModels();
    return pickModelFromList(models, tier);
  }

  async function getOrCreateSession(params: {
    sessionKey?: string;
    modelId?: string;
    tier: 'fast' | 'standard' | 'reasoning';
    reasoningEffort?: 'low' | 'medium' | 'high';
    systemContent: string;
    tools: ToolDefinition[];
    meta?: CompletionMeta;
    onToolTokens: (tokens: number, toolName?: string) => void;
  }): Promise<{ session: CopilotSessionLike; isExisting: boolean }> {
    const existingSession = params.sessionKey ? activeSessions.get(params.sessionKey) : undefined;
    if (existingSession) {
      return { session: existingSession, isExisting: true };
    }

    const useHighFusion =
      params.tier === 'reasoning' &&
      (params.meta?.complexity === 'high' || params.meta?.routingDecision?.profile === 'max-quality');
    const fusionTier =
      params.modelId === 'fusion' ? (useHighFusion ? 'high' : 'standard') : undefined;
    const canSendReasoningEffort =
      Boolean(params.reasoningEffort) &&
      Boolean(params.modelId) &&
      params.modelId !== 'auto' &&
      params.modelId !== 'fusion';

    const buildCreateSessionConfig = (includeReasoningEffort: boolean) => {
      const sandboxConfig = buildCopilotSdkSandboxConfig(options?.sandbox);
      return {
        ...(params.modelId ? { model: params.modelId } : {}),
        ...(fusionTier ? { fusionTier } : {}),
        ...(includeReasoningEffort && canSendReasoningEffort ? { reasoningEffort: params.reasoningEffort } : {}),
        ...(options?.workingDirectory ? { workingDirectory: options.workingDirectory } : {}),
        ...buildSessionSystemMessage(params.systemContent, params.meta, params.tools.length),
        streaming: true,
        sandboxConfig,
        enableConfigDiscovery: false,
        enableOnDemandInstructionDiscovery: false,
        instructionDirectories: [],
        ...(params.tools.length > COPILOT_TOOL_SEARCH_DEFER_THRESHOLD
          ? { toolSearch: { enabled: true, deferThreshold: COPILOT_TOOL_SEARCH_DEFER_THRESHOLD } }
          : {}),
        availableTools: params.tools.map((t) => t.name),
        infiniteSessions: { enabled: false },
        onPermissionRequest: approveAll,
        tools: buildSdkTools(
          params.tools,
          params.onToolTokens,
          { maxParallelToolCalls: options?.maxParallelToolCalls },
          {
            workspaceRoot: params.meta?.workspaceRoot ?? options?.workingDirectory,
            sessionOrPackageId: params.sessionKey ?? params.meta?.packageId ?? params.meta?.role ?? 'copilot',
            maxInlineChars: options?.maxInlineToolResultChars,
          }
        ),
      };
    };

    try {
      let session: CopilotSessionLike;
      try {
        session = await client.createSession(buildCreateSessionConfig(true));
      } catch (innerErr: unknown) {
        const innerMsg = innerErr instanceof Error ? innerErr.message : String(innerErr);
        if (
          canSendReasoningEffort &&
          /reasoning\s+effort\s+is\s+not\s+supported|does\s+not\s+support\s+reasoning\s+effort/i.test(
            innerMsg
          )
        ) {
          session = await client.createSession(buildCreateSessionConfig(false));
        } else {
          throw innerErr;
        }
      }
      if (params.sessionKey) {
        activeSessions.set(params.sessionKey, session);
      }
      return { session, isExisting: false };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('Could not resolve @github/copilot-sdk-')) {
        throw new Error(
          `${msg}\n\nNote: If you ran dist/cli.js from inside an installed VS Code .vsix directory (which omits node_modules), run the CLI from your Salesforce DX project using the repo's dist/cli.js (where node_modules/@github/copilot-sdk-* is installed), or run "npm install" in the harness directory.`
        );
      }
      throw err;
    }
  }

  async function executeSessionTurn(params: {
    session: CopilotSessionLike;
    sessionKey?: string;
    modelId?: string;
    turnPrompt: string;
    messages: ChatMessage[];
    tools: ToolDefinition[];
    getToolResultsTokens: () => number;
    getToolResultsByTool?: () => Record<string, number>;
    meta?: CompletionMeta;
    effectiveSignal?: AbortSignal;
  }): Promise<string> {
    const {
      session,
      sessionKey,
      modelId,
      turnPrompt,
      messages,
      tools,
      getToolResultsTokens,
      getToolResultsByTool,
      meta,
      effectiveSignal,
    } = params;

    let turnCount = 0;
    let abortReasonError: Error | undefined;
    let streamedContent = '';
    let sawReasoningDelta = false;
    let finalContent: string | undefined;
    const idleWait = createSettledPromise();
    const sessionSeenIds = sessionKey
      ? (seenUsageIdsBySession.get(sessionKey) ??
        (() => {
          const s = new Set<string>();
          seenUsageIdsBySession.set(sessionKey, s);
          return s;
        })())
      : new Set<string>();
    const turnState: UsageTurnState = {
      seenUsageIds: sessionSeenIds,
      billedFallbackCostInTurn: false,
    };

    const failTurn = (err: Error, shouldAbortSession = true) => {
      abortReasonError = err;
      if (shouldAbortSession) {
        void session.abort().catch(() => {});
      }
      idleWait.reject(err);
    };

    const unsubscribe = session.on((event: SessionEvent) => {
      switch (event.type) {
        case 'assistant.turn_start': {
          turnCount += 1;
          if (options?.maxAgentTurns !== undefined && turnCount > options.maxAgentTurns) {
            failTurn(new Error(`Agent turn budget exceeded (${turnCount} > ${options.maxAgentTurns} turns).`));
          }
          break;
        }
        case 'assistant.usage': {
          try {
            reportUsageAndContext({
              event,
              modelId,
              meta,
              messages,
              tools,
              toolResultsTokens: getToolResultsTokens(),
              toolResultsByTool: getToolResultsByTool?.(),
              options,
              turnState,
            });
          } catch (err: unknown) {
            failTurn(err instanceof Error ? err : new Error(String(err)));
          }
          break;
        }
        case 'assistant.message_delta': {
          if (!event.agentId && !event.data.parentToolCallId && event.data.deltaContent) {
            streamedContent += event.data.deltaContent;
            meta?.onTextDelta?.(event.data.deltaContent);
            options?.onTextDelta?.(event.data.deltaContent, meta);
          }
          break;
        }
        case 'assistant.reasoning_delta': {
          const data = event.data as { deltaContent?: string; parentToolCallId?: string } | undefined;
          if (!event.agentId && !data?.parentToolCallId && data?.deltaContent) {
            sawReasoningDelta = true;
            meta?.onReasoningDelta?.(data.deltaContent);
            options?.onReasoningDelta?.(data.deltaContent, meta);
          }
          break;
        }
        case 'assistant.reasoning': {
          const data = event.data as { content?: string } | undefined;
          if (!event.agentId && data?.content && !sawReasoningDelta) {
            meta?.onReasoningDelta?.(data.content);
            options?.onReasoningDelta?.(data.content, meta);
          }
          break;
        }
        case 'assistant.message': {
          if (!event.agentId) {
            finalContent = event.data.content;
          }
          break;
        }
        case 'session.error': {
          const errData = event.data;
          idleWait.reject(
            abortReasonError ?? new Error(errData.message || `Copilot session error (${errData.errorType})`)
          );
          break;
        }
        case 'session.idle': {
          if (abortReasonError) {
            idleWait.reject(abortReasonError);
          } else {
            idleWait.resolve();
          }
          break;
        }
        default:
          break;
      }
    });

    const timeoutMs = options?.timeoutMs ?? 3_600_000;
    const timeoutHandle = setTimeout(() => {
      failTurn(new Error(`Copilot session timed out after ${timeoutMs}ms.`));
    }, timeoutMs);
    timeoutHandle.unref?.();

    let onSignalAbort: (() => void) | undefined;
    if (effectiveSignal) {
      onSignalAbort = () => failTurn(new PipelineAbortedError('Workflow aborted by user.'));
      if (effectiveSignal.aborted) {
        onSignalAbort();
      } else {
        effectiveSignal.addEventListener('abort', onSignalAbort, { once: true });
      }
    }

    try {
      await Promise.race([
        session.send({ prompt: turnPrompt }),
        idleWait.promise,
      ]);
      await idleWait.promise;
      if (abortReasonError) {
        throw abortReasonError;
      }
      return finalContent ?? streamedContent;
    } finally {
      clearTimeout(timeoutHandle);
      if (effectiveSignal && onSignalAbort) {
        effectiveSignal.removeEventListener('abort', onSignalAbort);
      }
      unsubscribe();
      if (!sessionKey || effectiveSignal?.aborted) {
        if (sessionKey) {
          activeSessions.delete(sessionKey);
          seenUsageIdsBySession.delete(sessionKey);
        }
        await Promise.race([
          session.disconnect().catch(() => {}),
          new Promise<void>((resolve) => setTimeout(resolve, 2_000)),
        ]);
      }
    }
  }

  const generateCompletion: CopilotCliCompletionFn = async function generateCompletion(
    messages: ChatMessage[],
    tools: ToolDefinition[],
    tier: 'fast' | 'standard' | 'reasoning',
    meta?: CompletionMeta
  ): Promise<string> {
    const effectiveSignal = meta?.signal ?? options?.signal;
    if (effectiveSignal?.aborted) {
      throw new PipelineAbortedError('Workflow aborted by user.');
    }

    const chosenModel =
      meta?.routingDecision?.selectedModel ??
      meta?.modelOverride?.trim() ??
      (await resolveModel(tier, meta?.role));
    if (effectiveSignal?.aborted) {
      throw new PipelineAbortedError('Workflow aborted by user.');
    }
    options?.onModelSelected?.({
      tier,
      model: chosenModel ?? 'fusion',
      meta,
    });

    const { systemContent, prompt, latestUserPrompt } = splitChatMessages(messages);
    let toolResultsTokens = 0;
    const toolResultsByTool: Record<string, number> = {};

    const runWithModel = async (modelId?: string): Promise<string> => {
      const { session, isExisting } = await getOrCreateSession({
        sessionKey: meta?.sessionKey,
        modelId,
        tier,
        reasoningEffort: meta?.reasoningEffort ?? meta?.routingDecision?.reasoningEffort,
        systemContent,
        tools,
        meta,
        onToolTokens: (tokens, toolName) => {
          toolResultsTokens += tokens;
          if (toolName) {
            toolResultsByTool[toolName] = (toolResultsByTool[toolName] ?? 0) + tokens;
          }
        },
      });

      return executeSessionTurn({
        session,
        sessionKey: meta?.sessionKey,
        modelId,
        turnPrompt: isExisting ? latestUserPrompt : prompt,
        messages,
        tools,
        getToolResultsTokens: () => toolResultsTokens,
        getToolResultsByTool: () => ({ ...toolResultsByTool }),
        meta,
        effectiveSignal,
      });
    };

    try {
      return await runWithModel(chosenModel);
    } catch (err: unknown) {
      if (err instanceof PipelineAbortedError || effectiveSignal?.aborted) {
        throw err instanceof PipelineAbortedError ? err : new PipelineAbortedError('Workflow aborted by user.');
      }
      const msg = err instanceof Error ? err.message : String(err);
      if (chosenModel && /Model .* is not available/i.test(msg)) {
        // Retry once letting Copilot CLI select its default available model
        return await runWithModel(undefined);
      }
      throw err;
    }
  };

  generateCompletion.closeSession = async (sessionKey: string) => {
    seenUsageIdsBySession.delete(sessionKey);
    const session = activeSessions.get(sessionKey);
    if (!session) {
      return;
    }
    activeSessions.delete(sessionKey);
    await session.disconnect().catch(() => {});
  };

  generateCompletion.dispose = async () => {
    seenUsageIdsBySession.clear();
    for (const [key, session] of activeSessions.entries()) {
      activeSessions.delete(key);
      await session.disconnect().catch(() => {});
    }
    if (!startPromise) {
      return;
    }
    try {
      const result = await Promise.race([
        client.stop().then(() => 'stopped' as const),
        new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), 3000).unref()),
      ]);
      if (result === 'timeout') {
        await client.forceStop().catch(() => {});
      }
    } catch {
      await client.forceStop().catch(() => {});
    }
  };

  return generateCompletion;
}
