import { CopilotClient, ModelInfo, SandboxConfig, ToolResultObject, approveAll } from '@github/copilot-sdk';
import { CopilotSandboxConfig, DEFAULT_COPILOT_SANDBOX_CONFIG } from '../config/schemas/qualityConfig';
import { ContextWindowBreakdown, computeContextWindowBreakdown, estimateTokens } from '../core/contextWindow';
import { ChatMessage, CompletionMeta, ToolDefinition } from '../core/hostAdapter';
import { PipelineAbortedError } from '../core/telemetry';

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
  sandbox?: CopilotSandboxConfig;
  workingDirectory?: string;
  signal?: AbortSignal;
  onModelSelected?: (event: ModelSelectionEvent) => void;
  onUsage?: (event: UsageReportedEvent) => void;
  onContextWindow?: (breakdown: ContextWindowBreakdown) => void;
}

/**
 * Converts harness sandbox settings (plus optional `BILLES_SANDBOX` env override)
 * into `@github/copilot-sdk`'s `SandboxConfig`.
 */
export function buildCopilotSdkSandboxConfig(cfg?: CopilotSandboxConfig): SandboxConfig {
  const envFlag = process.env.BILLES_SANDBOX?.trim().toLowerCase();
  const resolved = cfg ?? DEFAULT_COPILOT_SANDBOX_CONFIG;
  const modeEnabled = resolved.mode ? resolved.mode === 'copilot' && resolved.enabled : resolved.enabled;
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
  const hasNetPolicy = (resolved.allowedHosts?.length ?? 0) > 0;

  return {
    enabled: true,
    addCurrentWorkingDirectory: resolved.addCurrentWorkingDirectory,
    sandboxMcpServers: resolved.sandboxMcpServers,
    sandboxLspServers: resolved.sandboxLspServers,
    sandboxExtensions: resolved.sandboxExtensions,
    allowBypass: resolved.allowBypass,
    allowDevToolAccess: resolved.allowDevToolAccess,
    ...(hasFsPolicy || hasNetPolicy
      ? {
          userPolicy: {
            ...(hasFsPolicy
              ? {
                  filesystem: {
                    ...(resolved.readonlyPaths?.length ? { readonlyPaths: resolved.readonlyPaths } : {}),
                    ...(resolved.readwritePaths?.length ? { readwritePaths: resolved.readwritePaths } : {}),
                  },
                }
              : {}),
            ...(hasNetPolicy
              ? {
                  network: {
                    allowedHosts: resolved.allowedHosts,
                  },
                }
              : {}),
          },
        }
      : {}),
  };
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
  if (pool.length === 0) return undefined;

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

export function createCopilotCliProvider(options?: CopilotCliProviderOptions): CopilotCliCompletionFn {
  const client = new CopilotClient();
  let startPromise: Promise<void> | undefined;
  let cachedModels: ModelInfo[] | undefined;
  const activeSessions = new Map<string, Awaited<ReturnType<CopilotClient['createSession']>>>();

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
      if (fastPick) return fastPick;
    }

    // Default standard/reasoning to Copilot Fusion unless disabled
    if (!process.env.BILLES_DISABLE_FUSION) {
      return 'fusion';
    }

    const models = await ensureStartedAndListModels();
    return pickModelFromList(models, tier);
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

    const chosenModel = await resolveModel(tier, meta?.role);
    if (effectiveSignal?.aborted) {
      throw new PipelineAbortedError('Workflow aborted by user.');
    }
    options?.onModelSelected?.({
      tier,
      model: chosenModel ?? 'fusion',
      meta,
    });

    const systemParts: string[] = [];
    const conversationParts: string[] = [];
    for (const m of messages) {
      if (m.role === 'system') {
        systemParts.push(m.content);
      } else {
        conversationParts.push(`[${m.role.toUpperCase()}]\n${m.content}`);
      }
    }
    const systemContent = systemParts.join('\n\n').trim();
    const prompt = conversationParts.join('\n\n');
    let toolResultsTokens = 0;

    const runWithModel = async (modelId?: string): Promise<string> => {
      const sessionKey = meta?.sessionKey;
      const existingSession = sessionKey ? activeSessions.get(sessionKey) : undefined;
      let session = existingSession;
      const fusionTier = modelId === 'fusion' ? (tier === 'reasoning' ? 'high' : 'standard') : undefined;
      if (!session) {
        try {
          const sandboxConfig = buildCopilotSdkSandboxConfig(options?.sandbox);
          session = await client.createSession({
            ...(modelId ? { model: modelId } : {}),
            ...(fusionTier ? { fusionTier } : {}),
            ...(options?.workingDirectory ? { workingDirectory: options.workingDirectory } : {}),
            ...(systemContent ? { systemMessage: { mode: 'replace', content: systemContent } } : {}),
            sandboxConfig,
            availableTools: tools.map((t) => t.name),
            infiniteSessions: { enabled: false },
            onPermissionRequest: approveAll,
            tools: tools.map((t) => ({
              name: t.name,
              description: t.description,
              parameters: t.inputSchema,
              handler: async (args: unknown): Promise<ToolResultObject | unknown> => {
                try {
                  const res = await t.execute(args);
                  const text = typeof res === 'string' ? res : JSON.stringify(res);
                  toolResultsTokens += estimateTokens(text);
                  if (res && typeof res === 'object' && 'error' in res && (res as { error?: unknown }).error) {
                    const errText = String((res as { error: unknown }).error);
                    return {
                      textResultForLlm: text,
                      resultType: 'failure',
                      error: errText,
                    } satisfies ToolResultObject;
                  }
                  return res;
                } catch (err: unknown) {
                  const errMsg = err instanceof Error ? err.message : String(err);
                  toolResultsTokens += estimateTokens(errMsg);
                  return {
                    textResultForLlm: errMsg,
                    resultType: 'failure',
                    error: errMsg,
                  } satisfies ToolResultObject;
                }
              },
            })),
          });
          if (sessionKey) {
            activeSessions.set(sessionKey, session);
          }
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

      let turnCount = 0;
      let abortReasonError: Error | undefined;

      const unsubscribeTurn = session.on('assistant.turn_start', () => {
        turnCount += 1;
        if (options?.maxAgentTurns !== undefined && turnCount > options.maxAgentTurns) {
          abortReasonError = new Error(
            `Agent turn budget exceeded (${turnCount} > ${options.maxAgentTurns} turns).`
          );
          void session.abort().catch(() => {});
        }
      });

      const unsubscribeUsage = session.on('assistant.usage', (event) => {
        const d = event.data;
        const role = meta?.role ?? 'unknown';
        const usedModel = d.model || modelId || 'fusion';
        const inputTokens = d.inputTokens ?? 0;
        const cacheReadTokens = d.cacheReadTokens ?? 0;
        const cacheWriteTokens = d.cacheWriteTokens ?? 0;
        const outputTokens = d.outputTokens ?? 0;
        const aiCredits = d.cost ?? 0;

        try {
          options?.onUsage?.({
            role,
            packageId: meta?.packageId,
            model: usedModel,
            inputTokens,
            cacheReadTokens,
            cacheWriteTokens,
            outputTokens,
            aiCredits,
            maxPromptTokens: d.maxPromptTokens,
          });
        } catch (err: unknown) {
          abortReasonError = err instanceof Error ? err : new Error(String(err));
          void session.abort().catch(() => {});
        }

        options?.onContextWindow?.(
          computeContextWindowBreakdown({
            role,
            packageId: meta?.packageId,
            model: usedModel,
            messages,
            tools,
            toolResultsTokens,
            actualInputTokens: inputTokens > 0 ? inputTokens : undefined,
            maxPromptTokens: d.maxPromptTokens,
          })
        );
      });

      const turnPrompt = existingSession
        ? [...messages].reverse().find((m) => m.role === 'user')?.content ?? prompt
        : prompt;

      let onSignalAbort: (() => void) | undefined;
      const signalAbortPromise = effectiveSignal
        ? new Promise<never>((_, reject) => {
            onSignalAbort = () => {
              const err = new PipelineAbortedError('Workflow aborted by user.');
              abortReasonError = err;
              void session?.abort().catch(() => {});
              reject(err);
            };
            if (effectiveSignal.aborted) {
              onSignalAbort();
            } else {
              effectiveSignal.addEventListener('abort', onSignalAbort, { once: true });
            }
          })
        : undefined;

      try {
        const sendPromise = session.sendAndWait({ prompt: turnPrompt }, options?.timeoutMs ?? 3_600_000);
        const result = signalAbortPromise
          ? await Promise.race([sendPromise, signalAbortPromise])
          : await sendPromise;
        if (abortReasonError) {
          throw abortReasonError;
        }
        return result?.data.content ?? '';
      } finally {
        if (effectiveSignal && onSignalAbort) {
          effectiveSignal.removeEventListener('abort', onSignalAbort);
        }
        unsubscribeTurn();
        unsubscribeUsage();
        if (!sessionKey || effectiveSignal?.aborted) {
          if (sessionKey) activeSessions.delete(sessionKey);
          await session.disconnect().catch(() => {});
        }
      }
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
    const session = activeSessions.get(sessionKey);
    if (!session) return;
    activeSessions.delete(sessionKey);
    await session.disconnect().catch(() => {});
  };

  generateCompletion.dispose = async () => {
    for (const [key, session] of activeSessions.entries()) {
      activeSessions.delete(key);
      await session.disconnect().catch(() => {});
    }
    if (!startPromise) return;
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
