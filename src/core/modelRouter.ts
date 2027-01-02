import {
  ContextRoutingRule,
  DEFAULT_MODEL_ROUTING_CONFIG,
  ModelRoutingConfig,
  ModelRoutingConfigError,
  ReasoningBudgetConfig,
  ReasoningEffort,
  RoutingComplexity,
  RoutingFlowMode,
  RoutingProfile,
  RoutingTier,
} from '../config/schemas/modelRoutingConfig';

export interface ModelRoutingRequest {
  role?: string;
  packageId?: string;
  tier?: RoutingTier;
  explicitOverride?: string;
  attemptNumber?: number;
  escalationReason?: string;
  previousAttemptFailed?: boolean;
  estimatedInputTokens?: number;
  complexity?: RoutingComplexity;
  flowMode?: RoutingFlowMode;
  fileCount?: number;
  specialty?: string;
  excludedModels?: string[];
  reasoningEffort?: ReasoningEffort;
  thinkingBudgetTokens?: number;
}

export interface RoutingDecision {
  selectedModel: string;
  profile: string;
  matchedRule: string;
  attemptNumber: number;
  escalationReason?: string;
  fallbackUsed: boolean;
  fallbackFrom?: string;
  role?: string;
  packageId?: string;
  estimatedInputTokens?: number;
  reasoningEffort?: ReasoningEffort;
  thinkingBudgetTokens?: number;
  timestamp: string;
}

export const DEFAULT_MAX_DECISION_HISTORY = 500;

export interface CircuitBreakerState {
  state: 'closed' | 'open' | 'half-open';
  failures: number;
  openedAt?: number;
  nextRetryAt?: number;
  probeInFlight?: boolean;
}

export interface ModelRouterOptions {
  profile?: string;
  nowFn?: () => number;
  onDecision?: (decision: RoutingDecision) => void;
  maxDecisionHistory?: number;
}

interface InternalCircuitRecord {
  failures: number;
  openedAt?: number;
  probeInFlight?: boolean;
}

const ROLE_ALIASES: Record<string, string[]> = {
  planner: ['business-developer'],
  'business-developer': ['planner'],
};

function matchesContextRule(rule: ContextRoutingRule, req: ModelRoutingRequest): boolean {
  const { when } = rule;
  if (when.minInputTokens !== undefined) {
    if (req.estimatedInputTokens === undefined || req.estimatedInputTokens < when.minInputTokens) {
      return false;
    }
  }
  if (when.maxInputTokens !== undefined) {
    if (req.estimatedInputTokens === undefined || req.estimatedInputTokens > when.maxInputTokens) {
      return false;
    }
  }
  if (when.complexity !== undefined && req.complexity !== when.complexity) {
    return false;
  }
  if (when.flowMode !== undefined) {
    if (req.flowMode === undefined) return false;
    if (Array.isArray(when.flowMode)) {
      if (!when.flowMode.includes(req.flowMode)) return false;
    } else if (when.flowMode !== req.flowMode) {
      return false;
    }
  }
  if (when.minFileCount !== undefined) {
    if (req.fileCount === undefined || req.fileCount < when.minFileCount) {
      return false;
    }
  }
  if (when.maxFileCount !== undefined) {
    if (req.fileCount === undefined || req.fileCount > when.maxFileCount) {
      return false;
    }
  }
  if (when.roles !== undefined) {
    if (!req.role || !when.roles.includes(req.role)) {
      return false;
    }
  }
  if (when.specialty !== undefined && req.specialty !== when.specialty) {
    return false;
  }
  return true;
}

/**
 * Returns true if an error represents a transient provider failure (429, timeout,
 * 5xx outage, or network failure) eligible for fallback routing.
 */
export function isRetryableProviderError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof Error && err.name === 'AbortError') {
    return false;
  }
  const msg = err instanceof Error ? err.message : String(err);
  const status =
    (err as { status?: number; statusCode?: number })?.status ??
    (err as { statusCode?: number })?.statusCode;
  if (typeof status === 'number') {
    return status === 429 || status === 408 || (status >= 500 && status <= 599);
  }
  return /\b(429|500|502|503|504|529|rate.?limit|too many requests|timeout|timed out|etimedout|econnreset|econnrefused|enotfound|overloaded|service unavailable|bad gateway|gateway timeout|fetch failed)\b/i.test(
    msg
  );
}

function mergeReasoningBudgets(
  ...sources: Array<ReasoningBudgetConfig | undefined>
): ReasoningBudgetConfig {
  let reasoningEffort: ReasoningEffort | undefined;
  let thinkingBudgetTokens: number | undefined;
  for (const src of sources) {
    if (!src) continue;
    if (reasoningEffort === undefined && src.reasoningEffort !== undefined) {
      reasoningEffort = src.reasoningEffort;
    }
    if (thinkingBudgetTokens === undefined && src.thinkingBudgetTokens !== undefined) {
      thinkingBudgetTokens = src.thinkingBudgetTokens;
    }
  }
  return {
    ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
    ...(thinkingBudgetTokens !== undefined ? { thinkingBudgetTokens } : {}),
  };
}

/**
 * Deterministic, configurable model router supporting named profiles,
 * multi-dimensional routing rules, reasoning budgets, retry escalation, fallback chains, and circuit breakers.
 */
export class ModelRouter {
  private readonly config: ModelRoutingConfig;
  private activeProfileName: string;
  private readonly nowFn: () => number;
  private readonly onDecision?: (decision: RoutingDecision) => void;
  private readonly maxDecisionHistory: number;
  private readonly circuits = new Map<string, InternalCircuitRecord>();
  private readonly decisionHistory: RoutingDecision[] = [];

  constructor(config: ModelRoutingConfig = DEFAULT_MODEL_ROUTING_CONFIG, options?: ModelRouterOptions) {
    this.config = config;
    this.nowFn = options?.nowFn ?? (() => Date.now());
    this.onDecision = options?.onDecision;
    this.maxDecisionHistory = Math.max(0, Math.floor(options?.maxDecisionHistory ?? DEFAULT_MAX_DECISION_HISTORY));

    const requestedProfile = options?.profile?.trim() || config.defaultProfile;
    if (!config.profiles[requestedProfile]) {
      const available = Object.keys(config.profiles).join(', ');
      throw new ModelRoutingConfigError(
        `Unknown routing profile "${requestedProfile}". Available profiles: ${available}`
      );
    }
    this.activeProfileName = requestedProfile;
  }

  getProfileName(): string {
    return this.activeProfileName;
  }

  getProfile(): RoutingProfile {
    return this.config.profiles[this.activeProfileName];
  }

  listProfiles(): string[] {
    return Object.keys(this.config.profiles);
  }

  setProfile(profileName: string): void {
    const trimmed = profileName.trim();
    if (!this.config.profiles[trimmed]) {
      const available = Object.keys(this.config.profiles).join(', ');
      throw new ModelRoutingConfigError(
        `Unknown routing profile "${trimmed}". Available profiles: ${available}`
      );
    }
    this.activeProfileName = trimmed;
  }

  getDecisionHistory(): RoutingDecision[] {
    return [...this.decisionHistory];
  }

  getCircuitState(model: string): CircuitBreakerState {
    const cb = this.config.circuitBreaker;
    const rec = this.circuits.get(model);
    if (!rec || !cb.enabled) {
      return { state: 'closed', failures: rec?.failures ?? 0, probeInFlight: false };
    }
    if (rec.openedAt !== undefined) {
      const elapsed = this.nowFn() - rec.openedAt;
      if (elapsed >= cb.cooldownMs) {
        return {
          state: 'half-open',
          failures: rec.failures,
          openedAt: rec.openedAt,
          nextRetryAt: rec.openedAt + cb.cooldownMs,
          probeInFlight: Boolean(rec.probeInFlight),
        };
      }
      return {
        state: 'open',
        failures: rec.failures,
        openedAt: rec.openedAt,
        nextRetryAt: rec.openedAt + cb.cooldownMs,
        probeInFlight: false,
      };
    }
    return { state: 'closed', failures: rec.failures, probeInFlight: false };
  }

  isCircuitOpen(model: string): boolean {
    return this.getCircuitState(model).state === 'open';
  }

  private isModelUnavailable(model: string): boolean {
    const state = this.getCircuitState(model);
    return state.state === 'open' || (state.state === 'half-open' && Boolean(state.probeInFlight));
  }

  private acquireHalfOpenProbe(model: string): boolean {
    const cb = this.config.circuitBreaker;
    if (!cb.enabled) return false;
    const rec = this.circuits.get(model);
    if (!rec || rec.openedAt === undefined || rec.probeInFlight) {
      return false;
    }
    if (this.nowFn() - rec.openedAt >= cb.cooldownMs) {
      rec.probeInFlight = true;
      return true;
    }
    return false;
  }

  private releaseHalfOpenProbe(model: string): void {
    const rec = this.circuits.get(model);
    if (rec && rec.probeInFlight) {
      rec.probeInFlight = false;
    }
  }

  recordSuccess(model: string): void {
    this.circuits.delete(model);
  }

  recordFailure(model: string, _error?: unknown): CircuitBreakerState {
    const cb = this.config.circuitBreaker;
    const existing = this.circuits.get(model) ?? { failures: 0 };
    const failures = existing.failures + 1;
    const openedAt =
      cb.enabled && failures >= cb.failureThreshold ? this.nowFn() : existing.openedAt;
    this.circuits.set(model, { failures, openedAt, probeInFlight: false });
    return this.getCircuitState(model);
  }

  resetCircuits(): void {
    this.circuits.clear();
  }

  getFallbackChain(primaryModel: string, tier?: RoutingTier): string[] {
    const profile = this.getProfile();
    const byModel = profile.fallbackChains[primaryModel] ?? [];
    const byTier = tier ? profile.fallbackChains[tier] ?? [] : [];
    const seen = new Set<string>([primaryModel]);
    const result: string[] = [];
    for (const candidate of [...byModel, ...byTier]) {
      if (!seen.has(candidate)) {
        seen.add(candidate);
        result.push(candidate);
      }
    }
    return result;
  }

  private resolveRoleReasoning(profile: RoutingProfile, role?: string): ReasoningBudgetConfig | undefined {
    if (!role || !profile.roleReasoning) return undefined;
    const candidates = [role, ...(ROLE_ALIASES[role] ?? [])];
    for (const r of candidates) {
      if (profile.roleReasoning[r]) {
        return profile.roleReasoning[r];
      }
    }
    return undefined;
  }

  private resolvePrimary(
    request: ModelRoutingRequest,
    profile: RoutingProfile
  ): {
    model: string;
    matchedRule: string;
    attemptNumber: number;
    escalationReason?: string;
    reasoning: ReasoningBudgetConfig;
  } {
    const attemptNumber = Math.max(1, request.attemptNumber ?? 1);
    const explicitReasoning: ReasoningBudgetConfig = {
      reasoningEffort: request.reasoningEffort,
      thinkingBudgetTokens: request.thinkingBudgetTokens,
    };
    const roleReasoning = this.resolveRoleReasoning(profile, request.role);
    const tierReasoning = request.tier ? profile.tierReasoning?.[request.tier] : undefined;
    const profileReasoning: ReasoningBudgetConfig = {
      reasoningEffort: profile.reasoningEffort,
      thinkingBudgetTokens: profile.thinkingBudgetTokens,
    };

    // 1. Explicit Step/Agent Override
    const explicit = request.explicitOverride?.trim();
    if (explicit) {
      return {
        model: explicit,
        matchedRule: 'explicit_override',
        attemptNumber,
        escalationReason: request.escalationReason,
        reasoning: mergeReasoningBudgets(explicitReasoning, roleReasoning, tierReasoning, profileReasoning),
      };
    }

    // 2. Escalation State (disabled for execution-only roles: developer & tester)
    const escalationDisabledForRole = request.role === 'developer' || request.role === 'tester';
    const escalationThreshold = profile.maxRetriesBeforeEscalation ?? 1;
    const shouldEscalate =
      !escalationDisabledForRole &&
      (attemptNumber > escalationThreshold ||
        Boolean(request.previousAttemptFailed) ||
        Boolean(request.escalationReason));
    if (shouldEscalate) {
      const roleChain = request.role ? profile.roleEscalationChains[request.role] : undefined;
      const chain = roleChain && roleChain.length > 0 ? roleChain : profile.escalationChain;
      if (chain && chain.length > 0) {
        const effectiveAttempt = Math.max(attemptNumber - (escalationThreshold - 1), 2);
        const idx = Math.min(effectiveAttempt - 1, chain.length - 1);
        const defaultEscalationReasoning: ReasoningBudgetConfig =
          profile.escalationReasoning ?? { reasoningEffort: 'high' };
        return {
          model: chain[idx],
          matchedRule: roleChain && roleChain.length > 0 ? `escalation:role:${request.role}` : 'escalation',
          attemptNumber,
          escalationReason: request.escalationReason ?? `retry_attempt_${attemptNumber}`,
          reasoning: mergeReasoningBudgets(
            explicitReasoning,
            defaultEscalationReasoning,
            roleReasoning,
            tierReasoning,
            profileReasoning
          ),
        };
      }
    }

    // 3. Context & Complexity Rules
    for (const rule of profile.contextRules) {
      if (matchesContextRule(rule, request)) {
        const target =
          rule.targetModel ??
          (rule.targetTier ? profile.tierModels[rule.targetTier] : undefined) ??
          profile.globalDefault;
        const ruleTierReasoning = rule.targetTier ? profile.tierReasoning?.[rule.targetTier] : undefined;
        return {
          model: target,
          matchedRule: `context_rule:${rule.id}`,
          attemptNumber,
          escalationReason: request.escalationReason,
          reasoning: mergeReasoningBudgets(
            explicitReasoning,
            { reasoningEffort: rule.reasoningEffort, thinkingBudgetTokens: rule.thinkingBudgetTokens },
            ruleTierReasoning,
            roleReasoning,
            tierReasoning,
            profileReasoning
          ),
        };
      }
    }

    // 4. Role-Based Defaults
    if (request.role) {
      const candidates = [request.role, ...(ROLE_ALIASES[request.role] ?? [])];
      for (const roleKey of candidates) {
        const roleModel = profile.roleDefaults[roleKey];
        if (roleModel) {
          return {
            model: roleModel,
            matchedRule: `role_default:${roleKey}`,
            attemptNumber,
            escalationReason: request.escalationReason,
            reasoning: mergeReasoningBudgets(explicitReasoning, roleReasoning, tierReasoning, profileReasoning),
          };
        }
      }
    }

    if (request.tier && profile.tierModels[request.tier]) {
      return {
        model: profile.tierModels[request.tier]!,
        matchedRule: `tier_default:${request.tier}`,
        attemptNumber,
        escalationReason: request.escalationReason,
        reasoning: mergeReasoningBudgets(explicitReasoning, tierReasoning, roleReasoning, profileReasoning),
      };
    }

    // 5. Global Default
    return {
      model: profile.globalDefault,
      matchedRule: 'global_default',
      attemptNumber,
      escalationReason: request.escalationReason,
      reasoning: mergeReasoningBudgets(explicitReasoning, roleReasoning, tierReasoning, profileReasoning),
    };
  }

  /**
   * Deterministically resolves the target model and records a `RoutingDecision`.
   */
  resolve(request: ModelRoutingRequest = {}): RoutingDecision {
    const profile = this.getProfile();
    const primary = this.resolvePrimary(request, profile);
    const excluded = new Set(request.excludedModels ?? []);
    const candidates = [primary.model, ...this.getFallbackChain(primary.model, request.tier)].filter(
      (m) => !excluded.has(m)
    );

    let selectedModel = primary.model;
    let fallbackUsed = excluded.has(primary.model);
    let fallbackFrom: string | undefined = fallbackUsed ? primary.model : undefined;

    if (candidates.length > 0) {
      const healthy = candidates.find((m) => !this.isModelUnavailable(m));
      if (healthy) {
        selectedModel = healthy;
        if (healthy !== primary.model) {
          fallbackUsed = true;
          fallbackFrom = primary.model;
        }
      } else {
        // All candidates have open circuits or active half-open probes; pick the first non-excluded candidate
        selectedModel = candidates[0];
        if (selectedModel !== primary.model) {
          fallbackUsed = true;
          fallbackFrom = primary.model;
        }
      }
    }

    const decision: RoutingDecision = {
      selectedModel,
      profile: this.activeProfileName,
      matchedRule: primary.matchedRule,
      attemptNumber: primary.attemptNumber,
      ...(primary.escalationReason ? { escalationReason: primary.escalationReason } : {}),
      fallbackUsed,
      ...(fallbackFrom ? { fallbackFrom } : {}),
      ...(request.role ? { role: request.role } : {}),
      ...(request.packageId ? { packageId: request.packageId } : {}),
      ...(request.estimatedInputTokens !== undefined
        ? { estimatedInputTokens: request.estimatedInputTokens }
        : {}),
      ...(primary.reasoning.reasoningEffort ? { reasoningEffort: primary.reasoning.reasoningEffort } : {}),
      ...(primary.reasoning.thinkingBudgetTokens !== undefined
        ? { thinkingBudgetTokens: primary.reasoning.thinkingBudgetTokens }
        : {}),
      timestamp: new Date(this.nowFn()).toISOString(),
    };

    if (this.maxDecisionHistory > 0) {
      this.decisionHistory.push(decision);
      if (this.decisionHistory.length > this.maxDecisionHistory) {
        this.decisionHistory.splice(0, this.decisionHistory.length - this.maxDecisionHistory);
      }
    }
    this.onDecision?.(decision);
    return decision;
  }

  /**
   * Executes an async operation with automatic fallback-chain traversal and circuit-breaker
   * tracking on transient provider errors (429, timeouts, 5xx outages).
   */
  async executeWithFallback<T>(
    request: ModelRoutingRequest,
    fn: (decision: RoutingDecision) => Promise<T>
  ): Promise<{ result: T; decision: RoutingDecision }> {
    const excludedModels = [...(request.excludedModels ?? [])];
    let lastError: unknown;

    // Resolve once to know the maximum candidate pool size
    const firstDecision = this.resolve({ ...request, excludedModels });
    const maxCandidates =
      1 + this.getFallbackChain(firstDecision.fallbackFrom ?? firstDecision.selectedModel, request.tier).length;

    let currentDecision = firstDecision;
    for (let idx = 0; idx < maxCandidates; idx++) {
      const probedModel = currentDecision.selectedModel;
      const acquiredProbe = this.acquireHalfOpenProbe(probedModel);
      try {
        const result = await fn(currentDecision);
        this.recordSuccess(probedModel);
        return { result, decision: currentDecision };
      } catch (err: unknown) {
        lastError = err;
        if (!isRetryableProviderError(err)) {
          throw err;
        }
        this.recordFailure(probedModel, err);
        excludedModels.push(probedModel);
        if (idx + 1 >= maxCandidates) {
          break;
        }
        const nextDecision = this.resolve({ ...request, excludedModels });
        if (excludedModels.includes(nextDecision.selectedModel)) {
          break;
        }
        currentDecision = nextDecision;
      } finally {
        if (acquiredProbe) {
          this.releaseHalfOpenProbe(probedModel);
        }
      }
    }

    throw lastError;
  }
}
