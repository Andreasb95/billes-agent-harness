import { LlmProviderName } from '../config/schemas/qualityConfig';
import {
  CopilotCliCompletionFn,
  CopilotCliProviderOptions,
  createCopilotCliProvider,
} from './copilotCliProvider';
import { createDirectApiProvider } from './directApiProviders';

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
 * Resolves the active LLM provider name from explicit flag, `SF_SDD_PROVIDER` env var,
 * `sf-sdd.config.json`, or defaults to `'copilot'`.
 */
export function resolveProviderName(
  explicit?: string,
  configured?: LlmProviderName
): LlmProviderName {
  const candidate = (explicit ?? process.env.SF_SDD_PROVIDER ?? configured ?? 'copilot').trim().toLowerCase();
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
