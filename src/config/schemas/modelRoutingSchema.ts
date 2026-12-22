import { z } from 'zod';

export class ModelRoutingConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ModelRoutingConfigError';
  }
}

export const ModelIdSchema = z
  .string()
  .trim()
  .min(1, 'Model ID cannot be empty')
  .refine((val) => !/\s/.test(val), 'Model ID must not contain whitespace');

export const RoutingProviderSchema = z.enum(['copilot', 'anthropic', 'openai', 'gemini']);
export const RoutingTierSchema = z.enum(['fast', 'standard', 'reasoning']);
export const RoutingComplexitySchema = z.enum(['low', 'medium', 'high']);
export const RoutingFlowModeSchema = z.enum(['sdd', 'system-design', 'build-on-the-go']);
export const ReasoningEffortSchema = z.enum(['low', 'medium', 'high']);
export const ThinkingBudgetTokensSchema = z.number().int().min(1024).max(128_000);

export const ReasoningBudgetConfigSchema = z.object({
  reasoningEffort: ReasoningEffortSchema.optional(),
  thinkingBudgetTokens: ThinkingBudgetTokensSchema.optional(),
});

export const RoutingContextConditionSchema = z.object({
  minInputTokens: z.number().int().min(0).optional(),
  maxInputTokens: z.number().int().min(0).optional(),
  complexity: RoutingComplexitySchema.optional(),
  flowMode: z.union([RoutingFlowModeSchema, z.array(RoutingFlowModeSchema).min(1)]).optional(),
  minFileCount: z.number().int().min(0).optional(),
  maxFileCount: z.number().int().min(0).optional(),
  roles: z.array(z.string().min(1)).min(1).optional(),
  specialty: z.string().min(1).optional(),
});

export const ContextRoutingRuleSchema = z.object({
  id: z.string().min(1),
  description: z.string().optional(),
  when: RoutingContextConditionSchema,
  targetModel: ModelIdSchema.optional(),
  targetTier: RoutingTierSchema.optional(),
  reasoningEffort: ReasoningEffortSchema.optional(),
  thinkingBudgetTokens: ThinkingBudgetTokensSchema.optional(),
});

export const RoutingProfileSchema = z.object({
  description: z.string().optional(),
  provider: RoutingProviderSchema.optional(),
  globalDefault: ModelIdSchema,
  reasoningEffort: ReasoningEffortSchema.optional(),
  thinkingBudgetTokens: ThinkingBudgetTokensSchema.optional(),
  tierModels: z
    .object({
      fast: ModelIdSchema.optional(),
      standard: ModelIdSchema.optional(),
      reasoning: ModelIdSchema.optional(),
    })
    .default({}),
  tierReasoning: z
    .object({
      fast: ReasoningBudgetConfigSchema.optional(),
      standard: ReasoningBudgetConfigSchema.optional(),
      reasoning: ReasoningBudgetConfigSchema.optional(),
    })
    .optional(),
  roleDefaults: z.record(z.string().min(1), ModelIdSchema).default({}),
  roleReasoning: z.record(z.string().min(1), ReasoningBudgetConfigSchema).optional(),
  escalationChain: z.array(ModelIdSchema).min(1).optional(),
  escalationReasoning: ReasoningBudgetConfigSchema.optional(),
  roleEscalationChains: z.record(z.string().min(1), z.array(ModelIdSchema).min(1)).default({}),
  maxRetriesBeforeEscalation: z.number().int().min(1).max(10).default(1),
  contextRules: z.array(ContextRoutingRuleSchema).default([]),
  fallbackChains: z.record(z.string().min(1), z.array(ModelIdSchema).min(1)).default({}),
});

export const CircuitBreakerConfigSchema = z.object({
  enabled: z.boolean().default(true),
  failureThreshold: z.number().int().min(1).default(3),
  cooldownMs: z.number().int().min(0).default(60_000),
});

export const DEFAULT_CIRCUIT_BREAKER_CONFIG = {
  enabled: true,
  failureThreshold: 3,
  cooldownMs: 60_000,
} as const;

function detectFallbackCycle(
  chains: Record<string, string[]>,
  start: string,
  visiting: Set<string>,
  visited: Set<string>
): string[] | undefined {
  if (visited.has(start)) return undefined;
  visiting.add(start);
  const nextList = chains[start] ?? [];
  for (const next of nextList) {
    if (visiting.has(next)) {
      return [start, next];
    }
    if (chains[next]) {
      const cycle = detectFallbackCycle(chains, next, visiting, visited);
      if (cycle) return [start, ...cycle];
    }
  }
  visiting.delete(start);
  visited.add(start);
  return undefined;
}

export const ModelRoutingConfigSchema = z
  .object({
    version: z.literal(1).default(1),
    defaultProfile: z.string().min(1).default('balanced'),
    circuitBreaker: CircuitBreakerConfigSchema.default({ ...DEFAULT_CIRCUIT_BREAKER_CONFIG }),
    profiles: z.record(z.string().min(1), RoutingProfileSchema),
  })
  .superRefine((cfg, ctx) => {
    const profileNames = Object.keys(cfg.profiles);
    if (profileNames.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'At least one routing profile must be defined in "profiles".',
        path: ['profiles'],
      });
      return;
    }
    if (!cfg.profiles[cfg.defaultProfile]) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `defaultProfile "${cfg.defaultProfile}" does not exist in profiles (${profileNames.join(', ')}).`,
        path: ['defaultProfile'],
      });
    }

    for (const [profileName, profile] of Object.entries(cfg.profiles)) {
      profile.contextRules.forEach((rule, idx) => {
        if (!rule.targetModel && !rule.targetTier) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `Context rule "${rule.id}" in profile "${profileName}" must specify either targetModel or targetTier.`,
            path: ['profiles', profileName, 'contextRules', idx],
          });
        }
        if (
          rule.when.minInputTokens !== undefined &&
          rule.when.maxInputTokens !== undefined &&
          rule.when.minInputTokens > rule.when.maxInputTokens
        ) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `Context rule "${rule.id}" has minInputTokens (${rule.when.minInputTokens}) > maxInputTokens (${rule.when.maxInputTokens}).`,
            path: ['profiles', profileName, 'contextRules', idx, 'when'],
          });
        }
        if (
          rule.when.minFileCount !== undefined &&
          rule.when.maxFileCount !== undefined &&
          rule.when.minFileCount > rule.when.maxFileCount
        ) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `Context rule "${rule.id}" has minFileCount (${rule.when.minFileCount}) > maxFileCount (${rule.when.maxFileCount}).`,
            path: ['profiles', profileName, 'contextRules', idx, 'when'],
          });
        }
      });

      const visited = new Set<string>();
      for (const [key, chain] of Object.entries(profile.fallbackChains)) {
        if (chain.includes(key)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `Fallback chain for "${key}" in profile "${profileName}" cannot reference itself.`,
            path: ['profiles', profileName, 'fallbackChains', key],
          });
        }
        if (new Set(chain).size !== chain.length) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `Fallback chain for "${key}" in profile "${profileName}" contains duplicate model IDs.`,
            path: ['profiles', profileName, 'fallbackChains', key],
          });
        }
        const cycle = detectFallbackCycle(profile.fallbackChains, key, new Set<string>(), visited);
        if (cycle) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `Circular fallback chain detected in profile "${profileName}": ${cycle.join(' -> ')}.`,
            path: ['profiles', profileName, 'fallbackChains', key],
          });
        }
      }
    }
  });

export type ReasoningEffort = z.infer<typeof ReasoningEffortSchema>;
export type ReasoningBudgetConfig = z.infer<typeof ReasoningBudgetConfigSchema>;
export type RoutingTier = z.infer<typeof RoutingTierSchema>;
export type RoutingComplexity = z.infer<typeof RoutingComplexitySchema>;
export type RoutingFlowMode = z.infer<typeof RoutingFlowModeSchema>;
export type RoutingContextCondition = z.infer<typeof RoutingContextConditionSchema>;
export type ContextRoutingRule = z.infer<typeof ContextRoutingRuleSchema>;
export type RoutingProfile = z.infer<typeof RoutingProfileSchema>;
export type CircuitBreakerConfig = z.infer<typeof CircuitBreakerConfigSchema>;
export type ModelRoutingConfig = z.infer<typeof ModelRoutingConfigSchema>;

export interface RoutingValidationIssue {
  path: string;
  message: string;
}

/**
 * Validates a raw model-routing config and returns either the parsed config
 * or structured field-level validation issues (shared by API and UI).
 */
export function validateModelRoutingConfigWithIssues(
  raw: unknown
): { success: true; data: ModelRoutingConfig } | { success: false; issues: RoutingValidationIssue[] } {
  const result = ModelRoutingConfigSchema.safeParse(raw);
  if (result.success) {
    return { success: true, data: result.data };
  }
  return {
    success: false,
    issues: result.error.issues.map((issue) => ({
      path: issue.path.length > 0 ? issue.path.join('.') : '<root>',
      message: issue.message,
    })),
  };
}
