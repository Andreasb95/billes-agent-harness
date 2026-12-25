import type { ModelRoutingConfig, RoutingValidationIssue } from '../../../../../config/schemas/modelRoutingSchema';

const VALID_PROVIDERS = new Set(['copilot', 'anthropic', 'openai', 'gemini']);
const VALID_TIERS = new Set(['fast', 'standard', 'reasoning']);
const VALID_COMPLEXITIES = new Set(['low', 'medium', 'high']);
const VALID_FLOW_MODES = new Set(['sdd', 'system-design', 'build-on-the-go']);
const VALID_REASONING_EFFORTS = new Set(['low', 'medium', 'high']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isValidModelId(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return trimmed.length > 0 && !/\s/.test(trimmed);
}

function validateModelId(value: unknown, path: string, issues: RoutingValidationIssue[]): void {
  if (typeof value !== 'string' || value.trim().length === 0) {
    issues.push({ path, message: 'Model ID cannot be empty' });
    return;
  }
  if (/\s/.test(value.trim())) {
    issues.push({ path, message: 'Model ID must not contain whitespace' });
  }
}

function validateThinkingBudget(value: unknown, path: string, issues: RoutingValidationIssue[]): void {
  if (value === undefined) return;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1024 || value > 128_000) {
    issues.push({
      path,
      message: 'thinkingBudgetTokens must be an integer between 1024 and 128000.',
    });
  }
}

function validateReasoningEffort(value: unknown, path: string, issues: RoutingValidationIssue[]): void {
  if (value === undefined) return;
  if (typeof value !== 'string' || !VALID_REASONING_EFFORTS.has(value)) {
    issues.push({ path, message: 'reasoningEffort must be "low", "medium", or "high".' });
  }
}

function validateReasoningBudgetConfig(value: unknown, path: string, issues: RoutingValidationIssue[]): void {
  if (value === undefined) return;
  if (!isPlainObject(value)) {
    issues.push({ path, message: 'Expected a reasoning budget object.' });
    return;
  }
  validateReasoningEffort(value.reasoningEffort, `${path}.reasoningEffort`, issues);
  validateThinkingBudget(value.thinkingBudgetTokens, `${path}.thinkingBudgetTokens`, issues);
}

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

/**
 * Lightweight browser-side validator mirroring `ModelRoutingConfigSchema` without
 * bundling Zod into `dist/ui-client.js`. Authoritative Zod validation still runs
 * on the server in `PUT /api/routing/config`.
 */
export function validateRoutingDraft(
  raw: unknown
): { success: true; data: ModelRoutingConfig } | { success: false; issues: RoutingValidationIssue[] } {
  const issues: RoutingValidationIssue[] = [];

  if (!isPlainObject(raw)) {
    return {
      success: false,
      issues: [{ path: '<root>', message: 'Model routing configuration must be an object.' }],
    };
  }

  if (raw.version !== undefined && raw.version !== 1) {
    issues.push({ path: 'version', message: 'version must be 1.' });
  }

  if (raw.circuitBreaker !== undefined) {
    if (!isPlainObject(raw.circuitBreaker)) {
      issues.push({ path: 'circuitBreaker', message: 'circuitBreaker must be an object.' });
    } else {
      const cb = raw.circuitBreaker;
      if (cb.enabled !== undefined && typeof cb.enabled !== 'boolean') {
        issues.push({ path: 'circuitBreaker.enabled', message: 'enabled must be a boolean.' });
      }
      if (
        cb.failureThreshold !== undefined &&
        (typeof cb.failureThreshold !== 'number' || !Number.isInteger(cb.failureThreshold) || cb.failureThreshold < 1)
      ) {
        issues.push({
          path: 'circuitBreaker.failureThreshold',
          message: 'failureThreshold must be an integer >= 1.',
        });
      }
      if (cb.cooldownMs !== undefined && !isNonNegativeInt(cb.cooldownMs)) {
        issues.push({ path: 'circuitBreaker.cooldownMs', message: 'cooldownMs must be an integer >= 0.' });
      }
    }
  }

  if (!isPlainObject(raw.profiles)) {
    issues.push({ path: 'profiles', message: 'At least one routing profile must be defined in "profiles".' });
    return { success: false, issues };
  }

  const profileNames = Object.keys(raw.profiles);
  if (profileNames.length === 0) {
    issues.push({ path: 'profiles', message: 'At least one routing profile must be defined in "profiles".' });
    return { success: false, issues };
  }

  const defaultProfile = raw.defaultProfile === undefined ? 'balanced' : raw.defaultProfile;
  if (typeof defaultProfile !== 'string' || defaultProfile.length === 0) {
    issues.push({ path: 'defaultProfile', message: 'defaultProfile cannot be empty.' });
  } else if (!Object.prototype.hasOwnProperty.call(raw.profiles, defaultProfile)) {
    issues.push({
      path: 'defaultProfile',
      message: `defaultProfile "${defaultProfile}" does not exist in profiles (${profileNames.join(', ')}).`,
    });
  }

  for (const [profileName, profileRaw] of Object.entries(raw.profiles)) {
    const pBase = `profiles.${profileName}`;
    if (!profileName) {
      issues.push({ path: 'profiles', message: 'Profile name cannot be empty.' });
    }
    if (!isPlainObject(profileRaw)) {
      issues.push({ path: pBase, message: `Profile "${profileName}" must be an object.` });
      continue;
    }

    if (profileRaw.provider !== undefined) {
      if (typeof profileRaw.provider !== 'string' || !VALID_PROVIDERS.has(profileRaw.provider)) {
        issues.push({ path: `${pBase}.provider`, message: 'Invalid routing provider.' });
      }
    }

    validateModelId(profileRaw.globalDefault, `${pBase}.globalDefault`, issues);
    validateReasoningEffort(profileRaw.reasoningEffort, `${pBase}.reasoningEffort`, issues);
    validateThinkingBudget(profileRaw.thinkingBudgetTokens, `${pBase}.thinkingBudgetTokens`, issues);

    if (profileRaw.tierModels !== undefined) {
      if (!isPlainObject(profileRaw.tierModels)) {
        issues.push({ path: `${pBase}.tierModels`, message: 'tierModels must be an object.' });
      } else {
        for (const tierKey of ['fast', 'standard', 'reasoning'] as const) {
          if (profileRaw.tierModels[tierKey] !== undefined) {
            validateModelId(profileRaw.tierModels[tierKey], `${pBase}.tierModels.${tierKey}`, issues);
          }
        }
      }
    }

    if (profileRaw.tierReasoning !== undefined) {
      if (!isPlainObject(profileRaw.tierReasoning)) {
        issues.push({ path: `${pBase}.tierReasoning`, message: 'tierReasoning must be an object.' });
      } else {
        for (const tierKey of ['fast', 'standard', 'reasoning'] as const) {
          validateReasoningBudgetConfig(profileRaw.tierReasoning[tierKey], `${pBase}.tierReasoning.${tierKey}`, issues);
        }
      }
    }

    if (profileRaw.roleDefaults !== undefined) {
      if (!isPlainObject(profileRaw.roleDefaults)) {
        issues.push({ path: `${pBase}.roleDefaults`, message: 'roleDefaults must be an object.' });
      } else {
        for (const [role, modelId] of Object.entries(profileRaw.roleDefaults)) {
          if (!role) {
            issues.push({ path: `${pBase}.roleDefaults`, message: 'Role name cannot be empty.' });
          }
          validateModelId(modelId, `${pBase}.roleDefaults.${role}`, issues);
        }
      }
    }

    if (profileRaw.roleReasoning !== undefined) {
      if (!isPlainObject(profileRaw.roleReasoning)) {
        issues.push({ path: `${pBase}.roleReasoning`, message: 'roleReasoning must be an object.' });
      } else {
        for (const [role, cfg] of Object.entries(profileRaw.roleReasoning)) {
          validateReasoningBudgetConfig(cfg, `${pBase}.roleReasoning.${role}`, issues);
        }
      }
    }

    if (profileRaw.escalationChain !== undefined) {
      if (!Array.isArray(profileRaw.escalationChain) || profileRaw.escalationChain.length === 0) {
        issues.push({ path: `${pBase}.escalationChain`, message: 'escalationChain must contain at least one model ID.' });
      } else {
        profileRaw.escalationChain.forEach((modelId, idx) => {
          validateModelId(modelId, `${pBase}.escalationChain.${idx}`, issues);
        });
      }
    }

    validateReasoningBudgetConfig(profileRaw.escalationReasoning, `${pBase}.escalationReasoning`, issues);

    if (profileRaw.roleEscalationChains !== undefined) {
      if (!isPlainObject(profileRaw.roleEscalationChains)) {
        issues.push({ path: `${pBase}.roleEscalationChains`, message: 'roleEscalationChains must be an object.' });
      } else {
        for (const [role, chain] of Object.entries(profileRaw.roleEscalationChains)) {
          if (!Array.isArray(chain) || chain.length === 0) {
            issues.push({
              path: `${pBase}.roleEscalationChains.${role}`,
              message: `Escalation chain for role "${role}" must contain at least one model ID.`,
            });
          } else {
            chain.forEach((modelId, idx) => {
              validateModelId(modelId, `${pBase}.roleEscalationChains.${role}.${idx}`, issues);
            });
          }
        }
      }
    }

    if (profileRaw.maxRetriesBeforeEscalation !== undefined) {
      const m = profileRaw.maxRetriesBeforeEscalation;
      if (typeof m !== 'number' || !Number.isInteger(m) || m < 1 || m > 10) {
        issues.push({
          path: `${pBase}.maxRetriesBeforeEscalation`,
          message: 'maxRetriesBeforeEscalation must be an integer between 1 and 10.',
        });
      }
    }

    if (profileRaw.contextRules !== undefined) {
      if (!Array.isArray(profileRaw.contextRules)) {
        issues.push({ path: `${pBase}.contextRules`, message: 'contextRules must be an array.' });
      } else {
        profileRaw.contextRules.forEach((rule, idx) => {
          const rBase = `${pBase}.contextRules.${idx}`;
          if (!isPlainObject(rule)) {
            issues.push({ path: rBase, message: 'Context rule must be an object.' });
            return;
          }
          const ruleId = typeof rule.id === 'string' ? rule.id : '';
          if (!ruleId) {
            issues.push({ path: `${rBase}.id`, message: 'Context rule id cannot be empty.' });
          }
          if (rule.targetModel !== undefined) {
            validateModelId(rule.targetModel, `${rBase}.targetModel`, issues);
          }
          if (rule.targetTier !== undefined && (typeof rule.targetTier !== 'string' || !VALID_TIERS.has(rule.targetTier))) {
            issues.push({ path: `${rBase}.targetTier`, message: 'targetTier must be "fast", "standard", or "reasoning".' });
          }
          if (!rule.targetModel && !rule.targetTier) {
            issues.push({
              path: rBase,
              message: `Context rule "${ruleId}" in profile "${profileName}" must specify either targetModel or targetTier.`,
            });
          }
          validateReasoningEffort(rule.reasoningEffort, `${rBase}.reasoningEffort`, issues);
          validateThinkingBudget(rule.thinkingBudgetTokens, `${rBase}.thinkingBudgetTokens`, issues);

          if (!isPlainObject(rule.when)) {
            issues.push({ path: `${rBase}.when`, message: 'Context rule "when" condition must be an object.' });
            return;
          }
          const w = rule.when;
          if (w.minInputTokens !== undefined && !isNonNegativeInt(w.minInputTokens)) {
            issues.push({ path: `${rBase}.when.minInputTokens`, message: 'minInputTokens must be a non-negative integer.' });
          }
          if (w.maxInputTokens !== undefined && !isNonNegativeInt(w.maxInputTokens)) {
            issues.push({ path: `${rBase}.when.maxInputTokens`, message: 'maxInputTokens must be a non-negative integer.' });
          }
          if (
            typeof w.minInputTokens === 'number' &&
            typeof w.maxInputTokens === 'number' &&
            w.minInputTokens > w.maxInputTokens
          ) {
            issues.push({
              path: `${rBase}.when`,
              message: `Context rule "${ruleId}" has minInputTokens (${w.minInputTokens}) > maxInputTokens (${w.maxInputTokens}).`,
            });
          }
          if (w.minFileCount !== undefined && !isNonNegativeInt(w.minFileCount)) {
            issues.push({ path: `${rBase}.when.minFileCount`, message: 'minFileCount must be a non-negative integer.' });
          }
          if (w.maxFileCount !== undefined && !isNonNegativeInt(w.maxFileCount)) {
            issues.push({ path: `${rBase}.when.maxFileCount`, message: 'maxFileCount must be a non-negative integer.' });
          }
          if (
            typeof w.minFileCount === 'number' &&
            typeof w.maxFileCount === 'number' &&
            w.minFileCount > w.maxFileCount
          ) {
            issues.push({
              path: `${rBase}.when`,
              message: `Context rule "${ruleId}" has minFileCount (${w.minFileCount}) > maxFileCount (${w.maxFileCount}).`,
            });
          }
          if (w.complexity !== undefined && (typeof w.complexity !== 'string' || !VALID_COMPLEXITIES.has(w.complexity))) {
            issues.push({ path: `${rBase}.when.complexity`, message: 'complexity must be "low", "medium", or "high".' });
          }
          if (w.flowMode !== undefined) {
            if (Array.isArray(w.flowMode)) {
              if (w.flowMode.length === 0 || w.flowMode.some((fm) => typeof fm !== 'string' || !VALID_FLOW_MODES.has(fm))) {
                issues.push({ path: `${rBase}.when.flowMode`, message: 'flowMode array must contain valid flow modes.' });
              }
            } else if (typeof w.flowMode !== 'string' || !VALID_FLOW_MODES.has(w.flowMode)) {
              issues.push({ path: `${rBase}.when.flowMode`, message: 'Invalid flowMode value.' });
            }
          }
          if (w.roles !== undefined) {
            if (!Array.isArray(w.roles) || w.roles.length === 0 || w.roles.some((r) => typeof r !== 'string' || !r)) {
              issues.push({ path: `${rBase}.when.roles`, message: 'roles must be a non-empty array of role strings.' });
            }
          }
          if (w.specialty !== undefined && (typeof w.specialty !== 'string' || !w.specialty)) {
            issues.push({ path: `${rBase}.when.specialty`, message: 'specialty must be a non-empty string.' });
          }
        });
      }
    }

    if (profileRaw.fallbackChains !== undefined) {
      if (!isPlainObject(profileRaw.fallbackChains)) {
        issues.push({ path: `${pBase}.fallbackChains`, message: 'fallbackChains must be an object.' });
      } else {
        const stringChains: Record<string, string[]> = {};
        for (const [key, chain] of Object.entries(profileRaw.fallbackChains)) {
          const cPath = `${pBase}.fallbackChains.${key}`;
          if (!Array.isArray(chain) || chain.length === 0) {
            issues.push({ path: cPath, message: `Fallback chain for "${key}" must contain at least one model ID.` });
            continue;
          }
          const validEntries: string[] = [];
          chain.forEach((modelId, idx) => {
            validateModelId(modelId, `${cPath}.${idx}`, issues);
            if (isValidModelId(modelId)) {
              validEntries.push(modelId.trim());
            }
          });
          stringChains[key] = validEntries;

          if (validEntries.includes(key)) {
            issues.push({
              path: cPath,
              message: `Fallback chain for "${key}" in profile "${profileName}" cannot reference itself.`,
            });
          }
          if (new Set(validEntries).size !== validEntries.length) {
            issues.push({
              path: cPath,
              message: `Fallback chain for "${key}" in profile "${profileName}" contains duplicate model IDs.`,
            });
          }
        }

        const visited = new Set<string>();
        for (const key of Object.keys(stringChains)) {
          const cycle = detectFallbackCycle(stringChains, key, new Set<string>(), visited);
          if (cycle) {
            issues.push({
              path: `${pBase}.fallbackChains.${key}`,
              message: `Circular fallback chain detected in profile "${profileName}": ${cycle.join(' -> ')}.`,
            });
          }
        }
      }
    }
  }

  if (issues.length > 0) {
    return { success: false, issues };
  }
  return { success: true, data: raw as ModelRoutingConfig };
}
