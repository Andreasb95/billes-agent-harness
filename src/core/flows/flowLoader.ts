import * as fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { z } from 'zod';
import { getLegacyRepoHarnessDir, getProjectDataDir } from '../harnessPaths';
import {
  FlowOverrideConfig,
  FlowOverrideConfigSchema,
  HarnessConfig,
} from '../../config/schemas/qualityConfig';
import { buildOnTheGoFlow } from './buildOnTheGoFlow';
import { factorySddFlow } from './factorySddFlow';
import {
  defaultFlowRegistry,
  FlowDefinition,
  FlowKind,
  FlowMetadata,
  FlowRegistry,
  FlowRunOptions,
} from './flowRegistry';
import { runSddPipeline, sddFlow } from './sddFlow';
import { systemDesignFlow } from './systemDesignFlow';

const FLOW_KINDS: readonly FlowKind[] = ['pipeline', 'interactive', 'autonomous'];

const DeclarativeFlowUiHintsSchema = z.object({
  launcherTitle: z.string().min(1).optional(),
  thinkingLabel: z.string().min(1).optional(),
  bannerLabel: z.string().min(1).optional(),
});

export const DeclarativeFlowConfigSchema = z.object({
  id: z.string().trim().min(1),
  name: z.string().trim().min(1),
  description: z.string().trim().min(1),
  kind: z.enum(['pipeline', 'interactive', 'autonomous']).default('pipeline'),
  baseFlow: z.enum(['sdd', 'system-design', 'build-on-the-go', 'factory-sdd']).default('sdd'),
  supportsWorktrees: z.boolean().optional(),
  supportsResume: z.boolean().optional(),
  supportsSpecToPr: z.boolean().optional(),
  hiddenFromLauncher: z.boolean().optional(),
  configOverrides: FlowOverrideConfigSchema.optional(),
  uiHints: DeclarativeFlowUiHintsSchema.optional(),
});

export type DeclarativeFlowConfig = z.infer<typeof DeclarativeFlowConfigSchema>;

function stripUndefined<T extends Record<string, unknown>>(obj: T): Partial<T> {
  const result: Partial<T> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value !== undefined) {
      result[key as keyof T] = value as T[keyof T];
    }
  }
  return result;
}

/**
 * Applies a FlowOverrideConfig onto a cloned HarnessConfig without mutating baseConfig.
 */
export function applyFlowOverrideConfig(
  baseConfig: HarnessConfig,
  override?: FlowOverrideConfig
): HarnessConfig {
  const cloned: HarnessConfig = {
    ...baseConfig,
    budgets: { ...baseConfig.budgets },
    retries: { ...baseConfig.retries },
    git: { ...baseConfig.git },
    autonomy: {
      ...baseConfig.autonomy,
      ...(baseConfig.autonomy?.planGuardrails
        ? {
            planGuardrails: {
              ...baseConfig.autonomy.planGuardrails,
              protectedPaths: [...(baseConfig.autonomy.planGuardrails.protectedPaths ?? [])],
            },
          }
        : {}),
    },
  };

  if (!override) {
    return cloned;
  }

  if (override.routingProfile !== undefined) {
    cloned.routingProfile = override.routingProfile;
  }
  if (override.useWorktrees !== undefined) {
    cloned.git = {
      ...cloned.git,
      useWorktrees: override.useWorktrees,
    };
  }
  if (override.budgets) {
    cloned.budgets = {
      ...cloned.budgets,
      ...stripUndefined(override.budgets),
    };
  }
  if (override.retries) {
    cloned.retries = {
      ...cloned.retries,
      ...stripUndefined(override.retries),
    };
  }
  if (override.autonomy) {
    cloned.autonomy = {
      ...cloned.autonomy,
      ...stripUndefined(override.autonomy),
    };
  }

  return cloned;
}

/**
 * Merges `baseConfig.flows?.[flowId]` into a cloned HarnessConfig without mutating baseConfig.
 */
export function applyPerFlowConfigOverrides(
  baseConfig: HarnessConfig,
  flowId: string
): HarnessConfig {
  return applyFlowOverrideConfig(baseConfig, baseConfig.flows?.[flowId]);
}

const BUILTIN_BASE_FLOWS: Record<DeclarativeFlowConfig['baseFlow'], FlowDefinition> = {
  sdd: sddFlow,
  'factory-sdd': factorySddFlow,
  'system-design': systemDesignFlow,
  'build-on-the-go': buildOnTheGoFlow,
};

function createDeclarativeFlowDefinition(
  spec: DeclarativeFlowConfig,
  registry: FlowRegistry
): FlowDefinition {
  const base = registry.get(spec.baseFlow) ?? BUILTIN_BASE_FLOWS[spec.baseFlow];

  const resolveConfig = (baseConfig: HarnessConfig, options?: FlowRunOptions): HarnessConfig => {
    const afterBase = base.resolveConfig ? base.resolveConfig(baseConfig, options) : baseConfig;
    const afterDeclarative = spec.configOverrides
      ? applyFlowOverrideConfig(afterBase, spec.configOverrides)
      : afterBase;
    return applyPerFlowConfigOverrides(afterDeclarative, spec.id);
  };

  const metadata: FlowMetadata = {
    id: spec.id,
    name: spec.name,
    description: spec.description,
    kind: spec.kind,
    supportsWorktrees: spec.supportsWorktrees ?? base.metadata.supportsWorktrees,
    supportsResume: spec.supportsResume ?? base.metadata.supportsResume,
    supportsSpecToPr: spec.supportsSpecToPr ?? base.metadata.supportsSpecToPr,
    hiddenFromLauncher: spec.hiddenFromLauncher ?? false,
    uiHints: spec.uiHints
      ? { ...base.metadata.uiHints, ...spec.uiHints }
      : base.metadata.uiHints,
  };

  return {
    metadata,
    resolveConfig,
    shouldSkipFingerprintOnResume: base.shouldSkipFingerprintOnResume,
    run: (userRequest, adapter, options) => {
      const mergedOptions: FlowRunOptions = {
        ...options,
        routingProfile: options?.routingProfile ?? spec.configOverrides?.routingProfile,
        useWorktrees: options?.useWorktrees ?? spec.configOverrides?.useWorktrees,
        autoApproveSpec:
          options?.autoApproveSpec ?? spec.configOverrides?.autonomy?.autoApproveSpec,
      };
      if (spec.baseFlow === 'sdd' || spec.baseFlow === 'factory-sdd') {
        return runSddPipeline(userRequest, adapter, mergedOptions, {
          resolveConfig: (cfg) => resolveConfig(cfg, mergedOptions),
          shouldSkipFingerprintOnResume: base.shouldSkipFingerprintOnResume
            ? (session) => base.shouldSkipFingerprintOnResume!(session, mergedOptions)
            : undefined,
        });
      }
      return base.run(userRequest, adapter, mergedOptions);
    },
  };
}

function isValidFlowDefinition(candidate: unknown): candidate is FlowDefinition {
  if (!candidate || typeof candidate !== 'object') {
    return false;
  }
  const flow = candidate as Partial<FlowDefinition>;
  if (!flow.metadata || typeof flow.metadata !== 'object') {
    return false;
  }
  if (typeof flow.metadata.id !== 'string' || flow.metadata.id.trim().length === 0) {
    return false;
  }
  if (typeof flow.metadata.name !== 'string' || flow.metadata.name.trim().length === 0) {
    return false;
  }
  if (typeof flow.metadata.description !== 'string') {
    return false;
  }
  if (!FLOW_KINDS.includes(flow.metadata.kind)) {
    return false;
  }
  if (typeof flow.run !== 'function') {
    return false;
  }
  return true;
}

function extractModuleFlowDefinition(exported: unknown): FlowDefinition | undefined {
  if (isValidFlowDefinition(exported)) {
    return exported;
  }
  if (exported && typeof exported === 'object') {
    const rec = exported as Record<string, unknown>;
    if (isValidFlowDefinition(rec.flow)) {
      return rec.flow;
    }
    if (isValidFlowDefinition(rec.default)) {
      return rec.default;
    }
  }
  return undefined;
}

/**
 * Scans `<workspaceRoot>/.harness/flows/` for `.json` declarative flow files and
 * `.cjs`/`.js` custom flow modules, gracefully skipping malformed files, and
 * registers valid flows into `registry`.
 */
export async function loadWorkspaceFlows(
  workspaceRoot: string,
  registry: FlowRegistry = defaultFlowRegistry
): Promise<FlowMetadata[]> {
  const candidateDirs = [
    getLegacyRepoHarnessDir(workspaceRoot, 'flows'),
    getProjectDataDir(workspaceRoot, 'flows'),
  ];
  const loaded: FlowMetadata[] = [];

  for (const flowsDir of candidateDirs) {
    let entries;
    try {
      entries = await fs.readdir(flowsDir, { withFileTypes: true });
    } catch {
      continue;
    }

    const sortedEntries = [...entries].sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of sortedEntries) {
      if (!entry.isFile()) {
        continue;
      }
      const ext = path.extname(entry.name).toLowerCase();
      const fullPath = path.join(flowsDir, entry.name);

      if (ext === '.json') {
        try {
          const raw = await fs.readFile(fullPath, 'utf-8');
          const parsed = JSON.parse(raw);
          const validated = DeclarativeFlowConfigSchema.safeParse(parsed);
          if (!validated.success) {
            continue;
          }
          const flowDef = createDeclarativeFlowDefinition(validated.data, registry);
          registry.register(flowDef);
          loaded.push(flowDef.metadata);
        } catch {
          // Gracefully skip malformed JSON flow files
        }
      } else if (ext === '.cjs' || ext === '.js') {
        try {
          const resolvedPath = path.resolve(fullPath);
          const nodeRequire = createRequire(resolvedPath);
          if (nodeRequire.cache[resolvedPath]) {
            delete nodeRequire.cache[resolvedPath];
          }
          const mod: unknown = nodeRequire(resolvedPath);
          const flowDef = extractModuleFlowDefinition(mod);
          if (!flowDef) {
            continue;
          }
          registry.register(flowDef);
          loaded.push(flowDef.metadata);
        } catch {
          // Gracefully skip malformed JS/CJS custom flow modules
        }
      }
    }
  }

  return loaded;
}
