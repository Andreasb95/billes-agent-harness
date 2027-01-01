import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { getProjectDataDir } from '../../core/harnessPaths';
import {
  DEFAULT_CIRCUIT_BREAKER_CONFIG,
  ModelRoutingConfig,
  ModelRoutingConfigError,
  validateModelRoutingConfigWithIssues,
} from './modelRoutingSchema';
import { LlmProviderName, TierModelsConfig } from './qualityConfig';

export * from './modelRoutingSchema';

export const DEFAULT_MODEL_ROUTING_CONFIG: ModelRoutingConfig = {
  version: 1,
  defaultProfile: 'fusion-efficient',
  circuitBreaker: { ...DEFAULT_CIRCUIT_BREAKER_CONFIG },
  profiles: {
    'fusion-efficient': {
      description:
        'Maximizes effectiveness per token: uses Copilot Fusion for core reasoning/coding and 0-credit fast models (gpt-4.1-mini) for fast-apply, compaction, boilerplate & deploy.',
      globalDefault: 'fusion',
      tierModels: {
        fast: 'gpt-4.1-mini',
        standard: 'fusion',
        reasoning: 'fusion',
      },
      tierReasoning: {
        fast: { reasoningEffort: 'low' },
        standard: { reasoningEffort: 'medium' },
        reasoning: { reasoningEffort: 'high', thinkingBudgetTokens: 8192 },
      },
      roleDefaults: {
        planner: 'fusion',
        'business-developer': 'fusion',
        architect: 'fusion',
        developer: 'fusion',
        tester: 'fusion',
        reviewer: 'fusion',
        'deploy-manager': 'gpt-4.1-mini',
        'fast-apply': 'gpt-4.1-mini',
        compactor: 'gpt-4.1-mini',
      },
      roleReasoning: {
        architect: { reasoningEffort: 'medium', thinkingBudgetTokens: 4096 },
        reviewer: { reasoningEffort: 'medium', thinkingBudgetTokens: 4096 },
        'deploy-manager': { reasoningEffort: 'low' },
        'fast-apply': { reasoningEffort: 'low' },
        compactor: { reasoningEffort: 'low' },
      },
      escalationChain: ['fusion'],
      escalationReasoning: { reasoningEffort: 'high', thinkingBudgetTokens: 16384 },
      maxRetriesBeforeEscalation: 1,
      roleEscalationChains: {},
      contextRules: [
        {
          id: 'low-complexity-boilerplate',
          description: 'Use fast, low-token model for low-complexity tasks touching <= 2 files',
          when: { complexity: 'low', maxFileCount: 2 },
          targetTier: 'fast',
        },
      ],
      fallbackChains: {
        fusion: ['claude-sonnet-4.5', 'gpt-4.1'],
        'claude-haiku-4.5': ['gpt-4.1-mini', 'gpt-4o-mini'],
      },
    },
    fusion: {
      description: 'Uses Copilot Fusion across all agent roles and steps by default.',
      globalDefault: 'fusion',
      tierModels: {
        fast: 'fusion',
        standard: 'fusion',
        reasoning: 'fusion',
      },
      roleDefaults: {
        planner: 'fusion',
        'business-developer': 'fusion',
        architect: 'fusion',
        developer: 'fusion',
        tester: 'fusion',
        reviewer: 'fusion',
        'deploy-manager': 'fusion',
      },
      escalationChain: ['fusion'],
      maxRetriesBeforeEscalation: 1,
      roleEscalationChains: {},
      contextRules: [],
      fallbackChains: {
        fusion: ['claude-sonnet-4.5', 'gpt-4.1'],
      },
    },
    balanced: {
      description: 'Balances speed, cost, and reasoning quality across SDD roles.',
      globalDefault: 'claude-sonnet-4.5',
      tierModels: {
        fast: 'claude-haiku-4.5',
        standard: 'claude-sonnet-4.5',
        reasoning: 'claude-opus-4.5',
      },
      tierReasoning: {
        fast: { reasoningEffort: 'low' },
        standard: { reasoningEffort: 'medium', thinkingBudgetTokens: 4096 },
        reasoning: { reasoningEffort: 'high', thinkingBudgetTokens: 12288 },
      },
      roleDefaults: {
        planner: 'claude-sonnet-4.5',
        'business-developer': 'claude-sonnet-4.5',
        architect: 'claude-opus-4.5',
        developer: 'claude-sonnet-4.5',
        tester: 'claude-sonnet-4.5',
        reviewer: 'claude-opus-4.5',
        'deploy-manager': 'claude-haiku-4.5',
      },
      roleReasoning: {
        architect: { reasoningEffort: 'high', thinkingBudgetTokens: 12288 },
        developer: { reasoningEffort: 'medium' },
        tester: { reasoningEffort: 'medium' },
        reviewer: { reasoningEffort: 'high', thinkingBudgetTokens: 10240 },
        'deploy-manager': { reasoningEffort: 'low' },
      },
      escalationChain: ['claude-haiku-4.5', 'claude-sonnet-4.5', 'claude-opus-4.5'],
      escalationReasoning: { reasoningEffort: 'high', thinkingBudgetTokens: 16384 },
      maxRetriesBeforeEscalation: 1,
      roleEscalationChains: {
        reviewer: ['claude-opus-4.5'],
      },
      contextRules: [
        {
          id: 'large-context-window',
          description: 'Escalate to high-capacity reasoning model when input exceeds 60k tokens',
          when: { minInputTokens: 60_000 },
          targetTier: 'reasoning',
        },
        {
          id: 'system-design-architecture',
          description: 'Use reasoning model for system design sparring',
          when: { flowMode: 'system-design' },
          targetTier: 'reasoning',
        },
        {
          id: 'high-complexity-multi-file',
          description: 'Use reasoning model for high-complexity or broad multi-file changes',
          when: { complexity: 'high', minFileCount: 5 },
          targetTier: 'reasoning',
        },
        {
          id: 'low-complexity-boilerplate',
          description: 'Use fast model for low-complexity or small metadata tasks',
          when: { complexity: 'low', maxFileCount: 2 },
          targetTier: 'fast',
        },
      ],
      fallbackChains: {
        'claude-opus-4.5': ['claude-sonnet-4.5', 'gpt-4.1'],
        'claude-sonnet-4.5': ['gpt-4.1', 'claude-haiku-4.5'],
        'claude-haiku-4.5': ['gpt-4.1-mini', 'gpt-4o-mini'],
        reasoning: ['claude-sonnet-4.5', 'gpt-4.1'],
        standard: ['gpt-4.1', 'claude-haiku-4.5'],
        fast: ['gpt-4.1-mini'],
      },
    },
    'max-quality': {
      description: 'Maximizes reasoning depth and code quality regardless of cost.',
      globalDefault: 'claude-opus-4.5',
      tierModels: {
        fast: 'claude-sonnet-4.5',
        standard: 'claude-opus-4.5',
        reasoning: 'claude-opus-4.5',
      },
      tierReasoning: {
        fast: { reasoningEffort: 'medium' },
        standard: { reasoningEffort: 'high', thinkingBudgetTokens: 12288 },
        reasoning: { reasoningEffort: 'high', thinkingBudgetTokens: 20480 },
      },
      roleDefaults: {
        planner: 'claude-opus-4.5',
        'business-developer': 'claude-opus-4.5',
        architect: 'claude-opus-4.5',
        developer: 'claude-opus-4.5',
        tester: 'claude-opus-4.5',
        reviewer: 'claude-opus-4.5',
        'deploy-manager': 'claude-sonnet-4.5',
      },
      escalationChain: ['claude-sonnet-4.5', 'claude-opus-4.5'],
      maxRetriesBeforeEscalation: 1,
      roleEscalationChains: {},
      contextRules: [],
      fallbackChains: {
        'claude-opus-4.5': ['o3', 'claude-sonnet-4.5'],
        'claude-sonnet-4.5': ['gpt-4.1'],
      },
    },
    'fast-cheap': {
      description: 'Optimizes for lowest latency and token cost, escalating only on failure.',
      globalDefault: 'claude-haiku-4.5',
      tierModels: {
        fast: 'claude-haiku-4.5',
        standard: 'claude-haiku-4.5',
        reasoning: 'claude-sonnet-4.5',
      },
      roleDefaults: {
        planner: 'claude-haiku-4.5',
        'business-developer': 'claude-haiku-4.5',
        architect: 'claude-sonnet-4.5',
        developer: 'claude-haiku-4.5',
        tester: 'claude-haiku-4.5',
        reviewer: 'claude-sonnet-4.5',
        'deploy-manager': 'claude-haiku-4.5',
      },
      escalationChain: ['claude-haiku-4.5', 'claude-sonnet-4.5', 'claude-opus-4.5'],
      maxRetriesBeforeEscalation: 1,
      roleEscalationChains: {},
      contextRules: [
        {
          id: 'very-large-context',
          description: 'Upgrade to standard model when context exceeds 80k tokens',
          when: { minInputTokens: 80_000 },
          targetTier: 'reasoning',
        },
      ],
      fallbackChains: {
        'claude-haiku-4.5': ['gpt-4.1-mini', 'gpt-4o-mini'],
        'claude-sonnet-4.5': ['gpt-4.1', 'claude-haiku-4.5'],
        'claude-opus-4.5': ['claude-sonnet-4.5'],
      },
    },
  },
};

export const MODEL_ROUTING_CONFIG_FILE = 'model-routing.config.json';
export const HARNESS_MODEL_ROUTING_CONFIG_FILE = path.join('.harness', MODEL_ROUTING_CONFIG_FILE);

/**
 * Validates and parses a raw model-routing configuration object.
 * Fails fast with a descriptive `ModelRoutingConfigError` if invalid.
 */
export function parseModelRoutingConfig(raw: unknown, sourceLabel = MODEL_ROUTING_CONFIG_FILE): ModelRoutingConfig {
  const result = validateModelRoutingConfigWithIssues(raw);
  if (!result.success) {
    const details = result.issues.map((i) => `${i.path}: ${i.message}`).join('; ');
    throw new ModelRoutingConfigError(`Invalid ${sourceLabel}: ${details}`);
  }
  return result.data;
}

/**
 * Atomically validates and persists `model-routing.config.json` (write to temp file + rename).
 */
export async function saveModelRoutingConfig(
  workspaceRoot: string,
  rawConfig: unknown,
  explicitPath?: string
): Promise<ModelRoutingConfig> {
  const validated = parseModelRoutingConfig(rawConfig, MODEL_ROUTING_CONFIG_FILE);
  const targetPath = explicitPath
    ? path.isAbsolute(explicitPath)
      ? explicitPath
      : path.join(workspaceRoot, explicitPath)
    : getProjectDataDir(workspaceRoot, MODEL_ROUTING_CONFIG_FILE);

  await fs.mkdir(path.dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmpPath, `${JSON.stringify(validated, null, 2)}\n`, 'utf-8');
  await fs.rename(tmpPath, targetPath);
  return validated;
}

/**
 * Builds a provider-aware default `ModelRoutingConfig` when no `model-routing.config.json`
 * is present, honoring any `models` (`TierModelsConfig`) from `harness.config.json`.
 */
export function buildDefaultModelRoutingConfigForProvider(
  provider: LlmProviderName = 'copilot',
  tierModels?: TierModelsConfig
): ModelRoutingConfig {
  const presets: Record<
    LlmProviderName,
    { fast: string; standard: string; reasoning: string; fallbacks: Record<string, string[]> }
  > = {
    copilot: {
      fast: 'claude-haiku-4.5',
      standard: 'claude-sonnet-4.5',
      reasoning: 'claude-opus-4.5',
      fallbacks: DEFAULT_MODEL_ROUTING_CONFIG.profiles.balanced.fallbackChains,
    },
    anthropic: {
      fast: 'claude-haiku-4-5',
      standard: 'claude-sonnet-4-5',
      reasoning: 'claude-opus-4-5',
      fallbacks: {
        'claude-opus-4-5': ['claude-sonnet-4-5'],
        'claude-sonnet-4-5': ['claude-haiku-4-5'],
      },
    },
    openai: {
      fast: 'gpt-4.1-mini',
      standard: 'gpt-4.1',
      reasoning: 'o4-mini',
      fallbacks: {
        'o4-mini': ['o3', 'gpt-4.1'],
        'gpt-4.1': ['gpt-4o', 'gpt-4.1-mini'],
        'gpt-4.1-mini': ['gpt-4o-mini'],
      },
    },
    gemini: {
      fast: 'gemini-2.5-flash',
      standard: 'gemini-2.5-pro',
      reasoning: 'gemini-2.5-pro',
      fallbacks: {
        'gemini-2.5-pro': ['gemini-2.5-flash'],
        'gemini-2.5-flash': ['gemini-2.5-flash-lite'],
      },
    },
  };

  const p = presets[provider];
  const fast = tierModels?.fast?.trim() || p.fast;
  const standard = tierModels?.standard?.trim() || p.standard;
  const reasoning = tierModels?.reasoning?.trim() || p.reasoning;
  const roleOverrides = tierModels?.roles ?? {};

  return {
    version: 1,
    defaultProfile: provider === 'copilot' && !tierModels ? 'fusion-efficient' : 'balanced',
    circuitBreaker: { ...DEFAULT_CIRCUIT_BREAKER_CONFIG },
    profiles: {
      ...DEFAULT_MODEL_ROUTING_CONFIG.profiles,
      balanced: {
        ...DEFAULT_MODEL_ROUTING_CONFIG.profiles.balanced,
        provider,
        globalDefault: standard,
        tierModels: { fast, standard, reasoning },
        roleDefaults: {
          planner: standard,
          'business-developer': standard,
          architect: reasoning,
          developer: standard,
          tester: standard,
          reviewer: reasoning,
          'deploy-manager': fast,
          ...roleOverrides,
        },
        escalationChain: [fast, standard, reasoning],
        roleEscalationChains: {
          developer: [standard, reasoning],
          tester: [standard, reasoning],
          reviewer: [reasoning],
        },
        fallbackChains: p.fallbacks,
      },
    },
  };
}

/**
 * Merges user-configured `harnessConfig.models` (tier overrides and per-role overrides from
 * the Agents & Skills / Settings UI) into an existing `ModelRoutingConfig` so they are not
 * silently ignored when `model-routing.config.json` is present.
 */
export function applyHarnessModelsToRoutingConfig(
  routingConfig: ModelRoutingConfig,
  models?: TierModelsConfig
): ModelRoutingConfig {
  if (!models) {
    return routingConfig;
  }
  const fast = models.fast?.trim();
  const standard = models.standard?.trim();
  const reasoning = models.reasoning?.trim();
  const rawRoles = models.roles ?? {};
  const cleanedRoles: Record<string, string> = {};
  for (const [role, modelId] of Object.entries(rawRoles)) {
    if (typeof modelId === 'string' && modelId.trim()) {
      cleanedRoles[role] = modelId.trim();
    }
  }
  if (cleanedRoles['business-developer'] && !cleanedRoles.planner) {
    cleanedRoles.planner = cleanedRoles['business-developer'];
  }
  if (!fast && !standard && !reasoning && Object.keys(cleanedRoles).length === 0) {
    return routingConfig;
  }

  const nextProfiles: ModelRoutingConfig['profiles'] = {};
  for (const [profileName, profile] of Object.entries(routingConfig.profiles)) {
    nextProfiles[profileName] = {
      ...profile,
      tierModels: {
        ...profile.tierModels,
        ...(fast ? { fast } : {}),
        ...(standard ? { standard } : {}),
        ...(reasoning ? { reasoning } : {}),
      },
      roleDefaults: {
        ...profile.roleDefaults,
        ...cleanedRoles,
      },
    };
  }
  return {
    ...routingConfig,
    profiles: nextProfiles,
  };
}

/**
 * Loads and validates `model-routing.config.json` from `.harness/model-routing.config.json`
 * or `<workspaceRoot>/model-routing.config.json`. Returns `undefined` if no config file
 * is present (unless `explicitPath` is specified, which fails fast if missing).
 */
export async function tryLoadModelRoutingConfig(
  workspaceRoot: string,
  explicitPath?: string
): Promise<ModelRoutingConfig | undefined> {
  const candidates = explicitPath
    ? [path.isAbsolute(explicitPath) ? explicitPath : path.join(workspaceRoot, explicitPath)]
    : [
        getProjectDataDir(workspaceRoot, MODEL_ROUTING_CONFIG_FILE),
        path.join(workspaceRoot, HARNESS_MODEL_ROUTING_CONFIG_FILE),
        path.join(workspaceRoot, MODEL_ROUTING_CONFIG_FILE),
      ];

  for (const candidate of candidates) {
    let rawText: string;
    try {
      rawText = await fs.readFile(candidate, 'utf-8');
    } catch (err: unknown) {
      const nodeErr = err as { code?: string };
      if (nodeErr.code === 'ENOENT') {
        if (explicitPath) {
          throw new ModelRoutingConfigError(`Model routing config file not found: ${candidate}`);
        }
        continue;
      }
      throw err;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Invalid JSON';
      throw new ModelRoutingConfigError(`Failed to parse ${candidate}: ${msg}`);
    }

    return parseModelRoutingConfig(parsed, candidate);
  }

  return undefined;
}

/**
 * Loads and validates `model-routing.config.json` from `.harness/model-routing.config.json`
 * or `<workspaceRoot>/model-routing.config.json`. Returns `DEFAULT_MODEL_ROUTING_CONFIG` if
 * no config file is present (unless `explicitPath` is specified, which fails fast if missing).
 */
export async function loadModelRoutingConfig(
  workspaceRoot: string,
  explicitPath?: string
): Promise<ModelRoutingConfig> {
  const loaded = await tryLoadModelRoutingConfig(workspaceRoot, explicitPath);
  return loaded ?? parseModelRoutingConfig(DEFAULT_MODEL_ROUTING_CONFIG, 'default');
}
