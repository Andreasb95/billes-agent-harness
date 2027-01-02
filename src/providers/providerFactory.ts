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

export interface AvailableModelMetadata {
  id: string;
  label: string;
  provider: LlmProviderName;
  tier: 'fast' | 'balanced' | 'reasoning';
  contextWindow: number;
  /** Copilot premium request billing multiplier (e.g. 0, 0.33, 1, 3), when known. */
  billingMultiplier?: number;
}

const COPILOT_MULTIPLIERS_FALLBACK: Record<string, number> = {
  'gpt-4.1': 0,
  'gpt-4.1-mini': 0,
  'gpt-4o': 0,
  'gpt-4o-mini': 0,
  'claude-haiku-4.5': 0.33,
  'o4-mini': 0.33,
  'claude-sonnet-4.5': 1,
  o3: 1,
  'claude-opus-4.5': 3,
};

const CONTEXT_WINDOWS_BY_MODEL: Record<string, number> = {
  'fusion': 200_000,
  'claude-sonnet-4.5': 200_000,
  'claude-haiku-4.5': 200_000,
  'claude-opus-4.5': 200_000,
  'claude-sonnet-4-5': 200_000,
  'claude-haiku-4-5': 200_000,
  'claude-opus-4-5': 200_000,
  'gpt-4.1': 1_000_000,
  'gpt-4.1-mini': 1_000_000,
  'gpt-4.1-nano': 1_000_000,
  'gpt-4o': 128_000,
  'gpt-4o-mini': 128_000,
  'o4-mini': 200_000,
  o3: 200_000,
  o1: 200_000,
  'gemini-2.5-pro': 1_000_000,
  'gemini-2.5-flash': 1_000_000,
  'gemini-2.5-flash-lite': 1_000_000,
};

const CONTEXT_WINDOW_PATTERNS: Array<{ pattern: RegExp; tokens: number }> = [
  { pattern: /^gpt-4\.1(?:$|-)/, tokens: 1_000_000 },
  { pattern: /^gpt-5(?:$|[.-])/, tokens: 400_000 },
  { pattern: /^(?:o1|o3|o4-mini)(?:$|-)/, tokens: 200_000 },
  { pattern: /^claude-(?:sonnet-4|opus-4|haiku-4|3[.-]7|3[.-]5)/, tokens: 200_000 },
  { pattern: /^gemini-(?:2\.0|2\.5|3)(?:$|[.-])/, tokens: 1_000_000 },
];

const DEFAULT_CONTEXT_WINDOW_TOKENS = 128_000;

/**
 * Returns the known context window size (in tokens) for a model ID,
 * supporting exact lookups plus normalized prefix/pattern matching,
 * falling back to 128k tokens for unrecognized models.
 */
export function getModelContextWindow(modelId?: string): number {
  if (!modelId) return DEFAULT_CONTEXT_WINDOW_TOKENS;
  const trimmed = modelId.trim();
  if (!trimmed) return DEFAULT_CONTEXT_WINDOW_TOKENS;
  if (CONTEXT_WINDOWS_BY_MODEL[trimmed] !== undefined) {
    return CONTEXT_WINDOWS_BY_MODEL[trimmed];
  }
  const normalized = trimmed.toLowerCase();
  if (CONTEXT_WINDOWS_BY_MODEL[normalized] !== undefined) {
    return CONTEXT_WINDOWS_BY_MODEL[normalized];
  }
  for (const entry of CONTEXT_WINDOW_PATTERNS) {
    if (entry.pattern.test(normalized)) {
      return entry.tokens;
    }
  }
  return DEFAULT_CONTEXT_WINDOW_TOKENS;
}

function inferTierFromModelId(id: string, hint?: 'fast' | 'standard' | 'reasoning'): 'fast' | 'balanced' | 'reasoning' {
  if (hint === 'fast') return 'fast';
  if (hint === 'reasoning') return 'reasoning';
  if (hint === 'standard') return 'balanced';
  const lower = id.toLowerCase();
  if (/(haiku|mini|flash|lite|nano|fast)/.test(lower)) return 'fast';
  if (/(opus|o3|o4|reason|thinking)/.test(lower)) return 'reasoning';
  return 'balanced';
}

/**
 * Dynamically fetches available models with metadata across configured providers,
 * querying live Copilot SDK models when Copilot is configured (with curated fallback).
 */
export async function fetchAllAvailableModelsWithMetadata(
  config?: {
    provider?: LlmProviderName;
    models?: TierModelsConfig;
    onePassword?: { enabled?: boolean; secrets?: { envVar: string }[] };
  },
  options?: { queryLiveCopilot?: boolean }
): Promise<AvailableModelMetadata[]> {
  const configuredProviders = listConfiguredProviders(config).map((p) => p.id);
  const seen = new Set<string>();
  const result: AvailableModelMetadata[] = [];

  for (const provider of configuredProviders) {
    if (provider === 'copilot' && options?.queryLiveCopilot !== false) {
      let livePulled = false;
      const client = new CopilotClient();
      try {
        const live = await Promise.race([
          (async () => {
            await client.start();
            return client.listModels();
          })(),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 3000)),
        ]);
        const enabled = live.filter((m) => m.policy?.state !== 'disabled');
        const pool = enabled.length > 0 ? enabled : live;
        if (pool.length > 0) {
          livePulled = true;
          if (!process.env.BILLES_DISABLE_FUSION && !pool.some((m) => m.id === 'fusion')) {
            seen.add('fusion');
            result.push({
              id: 'fusion',
              label: 'Copilot Fusion (Auto / Standard)',
              provider: 'copilot',
              tier: 'balanced',
              contextWindow: CONTEXT_WINDOWS_BY_MODEL['fusion'] ?? 200_000,
            });
          }
          for (const m of pool) {
            if (seen.has(m.id)) continue;
            seen.add(m.id);
            const rawCtx = (m as { capabilities?: { limits?: { max_context_window_tokens?: number } } })
              ?.capabilities?.limits?.max_context_window_tokens;
            const rawMultiplier = (m as { billing?: { multiplier?: number } })?.billing?.multiplier;
            const billingMultiplier =
              typeof rawMultiplier === 'number' && !Number.isNaN(rawMultiplier)
                ? rawMultiplier
                : COPILOT_MULTIPLIERS_FALLBACK[m.id];
            result.push({
              id: m.id,
              label: m.name && m.name !== m.id ? `${m.name} (${m.id})` : m.id,
              provider: 'copilot',
              tier: inferTierFromModelId(m.id),
              contextWindow:
                typeof rawCtx === 'number' && rawCtx > 0
                  ? rawCtx
                  : getModelContextWindow(m.id),
              ...(typeof billingMultiplier === 'number' ? { billingMultiplier } : {}),
            });
          }
        }
      } catch {
        // Fall back to curated defaults if Copilot CLI is unavailable or slow
      } finally {
        await client.stop().catch(() => {});
      }
      if (livePulled) {
        continue;
      }
    }

    for (const opt of STATIC_MODELS_BY_PROVIDER[provider]) {
      if (seen.has(opt.id)) continue;
      seen.add(opt.id);
      const billingMultiplier = provider === 'copilot' ? COPILOT_MULTIPLIERS_FALLBACK[opt.id] : undefined;
      result.push({
        id: opt.id,
        label: opt.label,
        provider,
        tier: inferTierFromModelId(opt.id, opt.tierHint),
        contextWindow: getModelContextWindow(opt.id),
        ...(typeof billingMultiplier === 'number' ? { billingMultiplier } : {}),
      });
    }
  }

  const tierModels = config?.models;
  if (tierModels) {
    for (const [tierKey, id] of Object.entries(tierModels)) {
      if (typeof id === 'string' && id && !seen.has(id)) {
        seen.add(id);
        result.push({
          id,
          label: `${id} (Custom)`,
          provider: config?.provider ?? 'copilot',
          tier: inferTierFromModelId(
            id,
            tierKey === 'fast' || tierKey === 'reasoning' || tierKey === 'standard' ? tierKey : undefined
          ),
          contextWindow: getModelContextWindow(id),
        });
      }
    }
  }

  return result;
}

/**
 * Returns rich metadata for all known models across providers (plus any custom `tierModels`),
 * used by the Model Routing UI to render capability badges and context window info.
 */
export function listAllAvailableModelsWithMetadata(
  tierModels?: TierModelsConfig
): AvailableModelMetadata[] {
  const seen = new Set<string>();
  const result: AvailableModelMetadata[] = [];
  const providers: LlmProviderName[] = ['copilot', 'anthropic', 'openai', 'gemini'];

  for (const provider of providers) {
    for (const opt of STATIC_MODELS_BY_PROVIDER[provider]) {
      if (seen.has(opt.id)) continue;
      seen.add(opt.id);
      const tier: AvailableModelMetadata['tier'] =
        opt.tierHint === 'fast' ? 'fast' : opt.tierHint === 'reasoning' ? 'reasoning' : 'balanced';
      const billingMultiplier = provider === 'copilot' ? COPILOT_MULTIPLIERS_FALLBACK[opt.id] : undefined;
      result.push({
        id: opt.id,
        label: opt.label,
        provider,
        tier,
        contextWindow: getModelContextWindow(opt.id),
        ...(typeof billingMultiplier === 'number' ? { billingMultiplier } : {}),
      });
    }
  }

  if (tierModels) {
    for (const [tierKey, id] of Object.entries(tierModels)) {
      if (typeof id === 'string' && id && !seen.has(id)) {
        seen.add(id);
        const tier: AvailableModelMetadata['tier'] =
          tierKey === 'fast' ? 'fast' : tierKey === 'reasoning' ? 'reasoning' : 'balanced';
        result.push({
          id,
          label: `${id} (Custom)`,
          provider: 'copilot',
          tier,
          contextWindow: getModelContextWindow(id),
        });
      }
    }
  }

  return result;
}

const STATIC_MODELS_BY_PROVIDER: Record<LlmProviderName, ProviderModelOption[]> = {
  copilot: [
    { id: 'fusion', label: 'Copilot Fusion (Auto / Standard)', tierHint: 'standard' },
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
  maxInlineToolResultChars?: number;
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
    maxParallelToolCalls: options?.maxParallelToolCalls,
    maxHttpRetries: options?.maxHttpRetries,
    retryBaseDelayMs: options?.retryBaseDelayMs,
    enablePromptCaching: options?.enablePromptCaching,
    maxInlineToolResultChars: options?.maxInlineToolResultChars,
    workingDirectory: options?.workingDirectory,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
    onModelSelected: options?.onModelSelected,
    onUsage: options?.onUsage,
    onContextWindow: options?.onContextWindow,
  });
}
