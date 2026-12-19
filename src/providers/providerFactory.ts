import { CopilotClient } from '@github/copilot-sdk';
import { LlmProviderName, TierModelsConfig } from '../config/schemas/qualityConfig';
import {
  CopilotCliCompletionFn,
  CopilotCliProviderOptions,
  createCopilotCliProvider,
} from './copilotCliProvider';
import { createDirectApiProvider } from './directApiProviders';

export interface ProviderModelOption {
  id: string;
  label: string;
  tierHint?: 'fast' | 'standard' | 'reasoning';
}

const STATIC_MODELS_BY_PROVIDER: Record<LlmProviderName, ProviderModelOption[]> = {
  copilot: [
    { id: 'claude-sonnet-4.5', label: 'Claude Sonnet 4.5 (Standard)', tierHint: 'standard' },
    { id: 'claude-haiku-4.5', label: 'Claude Haiku 4.5 (Fast)', tierHint: 'fast' },
    { id: 'claude-opus-4.5', label: 'Claude Opus 4.5 (Reasoning)', tierHint: 'reasoning' },
    { id: 'gpt-4.1', label: 'GPT-4.1 (Standard)', tierHint: 'standard' },
    { id: 'gpt-4.1-mini', label: 'GPT-4.1 Mini (Fast)', tierHint: 'fast' },
    { id: 'gpt-4o', label: 'GPT-4o', tierHint: 'standard' },
    { id: 'gpt-4o-mini', label: 'GPT-4o Mini (Fast)', tierHint: 'fast' },
    { id: 'o4-mini', label: 'o4-mini (Reasoning)', tierHint: 'reasoning' },
    { id: 'o3', label: 'o3 (Reasoning)', tierHint: 'reasoning' },
  ],
  anthropic: [
    { id: 'claude-sonnet-4-5', label: 'Claude Sonnet 4.5 (Standard)', tierHint: 'standard' },
    { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5 (Fast)', tierHint: 'fast' },
    { id: 'claude-opus-4-5', label: 'Claude Opus 4.5 (Reasoning)', tierHint: 'reasoning' },
  ],
  openai: [
    { id: 'gpt-4.1', label: 'GPT-4.1 (Standard)', tierHint: 'standard' },
    { id: 'gpt-4.1-mini', label: 'GPT-4.1 Mini (Fast)', tierHint: 'fast' },
    { id: 'o4-mini', label: 'o4-mini (Reasoning)', tierHint: 'reasoning' },
    { id: 'o3', label: 'o3 (Reasoning)', tierHint: 'reasoning' },
    { id: 'gpt-4o', label: 'GPT-4o', tierHint: 'standard' },
    { id: 'gpt-4o-mini', label: 'GPT-4o Mini', tierHint: 'fast' },
  ],
  gemini: [
    { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro (Standard / Reasoning)', tierHint: 'standard' },
    { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash (Fast)', tierHint: 'fast' },
    { id: 'gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash Lite', tierHint: 'fast' },
  ],
};

/**
 * Returns the list of selectable models for a given LLM provider, querying live Copilot SDK
 * models when `provider === 'copilot'` (with a fast timeout fallback to curated defaults)
 * and merging any custom `tierModels` configured by the user.
 */
export async function listAvailableModelsForProvider(
  provider: LlmProviderName,
  tierModels?: TierModelsConfig,
  options?: { queryLiveCopilot?: boolean }
): Promise<ProviderModelOption[]> {
  let base: ProviderModelOption[] = [...STATIC_MODELS_BY_PROVIDER[provider]];

  if (provider === 'copilot' && options?.queryLiveCopilot) {
    const client = new CopilotClient();
    try {
      const live = await Promise.race([
        (async () => {
          await client.start();
          return client.listModels();
        })(),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 2500)),
      ]);
      const enabled = live.filter((m) => m.policy?.state !== 'disabled');
      const pool = enabled.length > 0 ? enabled : live;
      if (pool.length > 0) {
        base = pool.map((m) => ({
          id: m.id,
          label: m.name && m.name !== m.id ? `${m.name} (${m.id})` : m.id,
        }));
      }
    } catch {
      // Fall back to curated defaults if Copilot CLI is unavailable or slow
    } finally {
      await client.stop().catch(() => {});
    }
  }

  const seen = new Set(base.map((m) => m.id));
  if (tierModels) {
    for (const [tier, id] of Object.entries(tierModels)) {
      if (typeof id === 'string' && id && !seen.has(id)) {
        seen.add(id);
        base.push({ id, label: `${id} (${tier} tier)` });
      }
    }
    if (tierModels.roles) {
      for (const [role, id] of Object.entries(tierModels.roles)) {
        if (id && !seen.has(id)) {
          seen.add(id);
          base.push({ id, label: `${id} (${role})` });
        }
      }
    }
  }

  return base;
}

export interface ConfiguredProviderOption {
  id: LlmProviderName;
  label: string;
}

const PROVIDER_LABELS: Record<LlmProviderName, string> = {
  copilot: 'GitHub Copilot CLI',
  anthropic: 'Anthropic Direct API',
  openai: 'OpenAI Direct API',
  gemini: 'Google Gemini Direct API',
};

/**
 * Returns only the LLM providers that are actually set up (via environment API keys,
 * 1Password secret mappings, or the built-in Copilot SDK), plus the currently active provider.
 */
export function listConfiguredProviders(config?: {
  provider?: LlmProviderName;
  onePassword?: { enabled?: boolean; secrets?: { envVar: string }[] };
}): ConfiguredProviderOption[] {
  const opVars = new Set(
    config?.onePassword?.enabled ? (config.onePassword.secrets || []).map((s) => s.envVar) : []
  );
  const hasEnvOrOp = (vars: string[]) =>
    vars.some((v) => Boolean(process.env[v]?.trim()) || opVars.has(v));

  const configured = new Set<LlmProviderName>(['copilot']);
  if (hasEnvOrOp(['ANTHROPIC_API_KEY'])) configured.add('anthropic');
  if (hasEnvOrOp(['OPENAI_API_KEY'])) configured.add('openai');
  if (hasEnvOrOp(['GEMINI_API_KEY', 'GOOGLE_API_KEY'])) configured.add('gemini');
  if (config?.provider) configured.add(config.provider);

  const order: LlmProviderName[] = ['copilot', 'anthropic', 'openai', 'gemini'];
  return order.filter((id) => configured.has(id)).map((id) => ({ id, label: PROVIDER_LABELS[id] }));
}

export interface UnifiedProviderOptions extends CopilotCliProviderOptions {
  provider?: LlmProviderName;
  apiKey?: string;
  baseUrl?: string;
  maxHttpRetries?: number;
  retryBaseDelayMs?: number;
  enablePromptCaching?: boolean;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

/**
 * Resolves the active LLM provider name from explicit flag, `BILLES_PROVIDER` env var,
 * `harness.config.json`, or defaults to `'copilot'`.
 */
export function resolveProviderName(
  explicit?: string,
  configured?: LlmProviderName
): LlmProviderName {
  const candidate = (explicit ?? process.env.BILLES_PROVIDER ?? configured ?? 'copilot').trim().toLowerCase();
  if (candidate === 'anthropic' || candidate === 'openai' || candidate === 'gemini' || candidate === 'copilot') {
    return candidate;
  }
  throw new Error(
    `Unsupported LLM provider "${candidate}". Expected one of: copilot, anthropic, openai, gemini.`
  );
}

/**
 * Unified factory returning a `CopilotCliCompletionFn`-compatible completion driver
 * backed by either GitHub Copilot SDK or direct Anthropic / OpenAI / Gemini HTTP APIs.
 */
export function createUnifiedLlmProvider(options?: UnifiedProviderOptions): CopilotCliCompletionFn {
  const provider = options?.provider ?? 'copilot';
  if (provider === 'copilot') {
    return createCopilotCliProvider(options);
  }
  return createDirectApiProvider({
    provider,
    apiKey: options?.apiKey,
    baseUrl: options?.baseUrl,
    modelOverride: options?.modelOverride,
    tierModels: options?.tierModels,
    timeoutMs: options?.timeoutMs,
    maxAgentTurns: options?.maxAgentTurns,
    maxHttpRetries: options?.maxHttpRetries,
    retryBaseDelayMs: options?.retryBaseDelayMs,
    enablePromptCaching: options?.enablePromptCaching,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
    onModelSelected: options?.onModelSelected,
    onUsage: options?.onUsage,
    onContextWindow: options?.onContextWindow,
  });
}
