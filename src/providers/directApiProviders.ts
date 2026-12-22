import { ChatMessage, CompletionMeta, ToolDefinition } from '../core/hostAdapter';
import { runAnthropicLoop } from './anthropicProvider';
import { CopilotCliCompletionFn } from './copilotCliProvider';
import { runGeminiLoop } from './geminiProvider';
import { DirectApiProviderKind, DirectApiProviderOptions } from './httpRetry';
import { runOpenAiLoop } from './openaiProvider';

export type { DirectApiProviderKind, DirectApiProviderOptions } from './httpRetry';

const DEFAULT_TIER_MODELS: Record<DirectApiProviderKind, Record<'fast' | 'standard' | 'reasoning', string>> = {
  anthropic: {
    fast: 'claude-haiku-4-5',
    standard: 'claude-sonnet-4-5',
    reasoning: 'claude-opus-4-5',
  },
  openai: {
    fast: 'gpt-4.1-mini',
    standard: 'gpt-4.1',
    reasoning: 'o4-mini',
  },
  gemini: {
    fast: 'gemini-2.5-flash',
    standard: 'gemini-2.5-pro',
    reasoning: 'gemini-2.5-pro',
  },
};

function resolveApiKey(provider: DirectApiProviderKind, explicit?: string): string {
  if (explicit?.trim()) {
    return explicit.trim();
  }
  if (provider === 'anthropic') {
    const k = process.env.ANTHROPIC_API_KEY?.trim();
    if (k) {
      return k;
    }
    throw new Error('Missing ANTHROPIC_API_KEY environment variable for provider "anthropic".');
  }
  if (provider === 'openai') {
    const k = process.env.OPENAI_API_KEY?.trim();
    if (k) {
      return k;
    }
    throw new Error('Missing OPENAI_API_KEY environment variable for provider "openai".');
  }
  const k = (process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY)?.trim();
  if (k) {
    return k;
  }
  throw new Error('Missing GEMINI_API_KEY (or GOOGLE_API_KEY) environment variable for provider "gemini".');
}

function resolveDirectModel(
  provider: DirectApiProviderKind,
  tier: 'fast' | 'standard' | 'reasoning',
  options: DirectApiProviderOptions,
  role?: string
): string {
  const cfgRole = role ? options.tierModels?.roles?.[role]?.trim() : undefined;
  if (cfgRole) {
    return cfgRole;
  }
  const envTier = process.env[`BILLES_MODEL_${tier.toUpperCase()}`]?.trim();
  if (envTier) {
    return envTier;
  }
  const cfgTier = options.tierModels?.[tier]?.trim();
  if (cfgTier) {
    return cfgTier;
  }
  const explicit = (options.modelOverride ?? process.env.BILLES_MODEL)?.trim();
  if (explicit) {
    return explicit;
  }
  return DEFAULT_TIER_MODELS[provider][tier];
}

/**
 * Creates a dependency-free direct HTTP provider for Anthropic, OpenAI, or Gemini
 * with multi-turn tool execution, prompt caching, token/cache telemetry, and turn budgets.
 */
export function createDirectApiProvider(options: DirectApiProviderOptions): CopilotCliCompletionFn {
  const fetchFn = options.fetchImpl ?? fetch;
  const enableCaching = options.enablePromptCaching !== false;
  const maxTurns = Math.max(1, options.maxAgentTurns ?? 25);
  const timeoutMs = options.timeoutMs ?? 300_000;

  const generateCompletion: CopilotCliCompletionFn = async function generateCompletion(
    messages: ChatMessage[],
    tools: ToolDefinition[],
    tier: 'fast' | 'standard' | 'reasoning',
    meta?: CompletionMeta
  ): Promise<string> {
    const apiKey = resolveApiKey(options.provider, options.apiKey);
    const model =
      meta?.routingDecision?.selectedModel ??
      meta?.modelOverride?.trim() ??
      resolveDirectModel(options.provider, tier, options, meta?.role);
    const role = meta?.role ?? 'unknown';

    options.onModelSelected?.({ tier, model, meta });

    if (options.provider === 'anthropic') {
      return runAnthropicLoop({
        apiKey,
        baseUrl: (options.baseUrl ?? process.env.ANTHROPIC_BASE_URL ?? 'https://api.anthropic.com').replace(/\/+$/, ''),
        model,
        role,
        meta,
        messages,
        tools,
        enableCaching,
        maxTurns,
        timeoutMs,
        fetchFn,
        options,
      });
    }

    if (options.provider === 'openai') {
      return runOpenAiLoop({
        apiKey,
        baseUrl: (options.baseUrl ?? process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1').replace(/\/+$/, ''),
        model,
        role,
        meta,
        messages,
        tools,
        enableCaching,
        maxTurns,
        timeoutMs,
        fetchFn,
        options,
      });
    }

    return runGeminiLoop({
      apiKey,
      baseUrl: (
        options.baseUrl ??
        process.env.GEMINI_BASE_URL ??
        'https://generativelanguage.googleapis.com/v1beta'
      ).replace(/\/+$/, ''),
      model,
      role,
      meta,
      messages,
      tools,
      enableCaching,
      maxTurns,
      timeoutMs,
      fetchFn,
      options,
    });
  };

  generateCompletion.closeSession = async () => {};
  generateCompletion.dispose = async () => {};
  return generateCompletion;
}
