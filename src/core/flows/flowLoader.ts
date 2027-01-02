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
  FlowLoadDiagnostic,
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

type ModuleExtractionResult =
  | { ok: true; flow: FlowDefinition }
  | { ok: false; diagnostic: FlowLoadDiagnostic };

function extractModuleFlowDefinition(exported: unknown, filePath: string): ModuleExtractionResult {
  if (!exported || typeof exported !== 'object' || Array.isArray(exported)) {
    const kind = exported === null ? 'null' : Array.isArray(exported) ? 'array' : typeof exported;
    return {
      ok: false,
      diagnostic: {
        filePath,
        severity: 'error',
        code: 'invalid_export',
        message: `Flow module must export an object (received ${kind}).`,
      },
    };
  }

  const rec = exported as Record<string, unknown>;
  if (Object.keys(rec).length === 0) {
    return {
      ok: false,
      diagnostic: {
        filePath,
        severity: 'error',
        code: 'invalid_export',
        message: 'Flow module has no default or named "flow" export.',
      },
    };
  }

  let candidate: Record<string, unknown>;
  if ('flow' in rec && rec.flow !== undefined) {
    if (!rec.flow || typeof rec.flow !== 'object' || Array.isArray(rec.flow)) {
      return {
        ok: false,
        diagnostic: {
          filePath,
          severity: 'error',
          code: 'invalid_export',
          message: 'Named export "flow" must be an object.',
        },
      };
    }
    candidate = rec.flow as Record<string, unknown>;
  } else if ('default' in rec && rec.default !== undefined) {
    if (!rec.default || typeof rec.default !== 'object' || Array.isArray(rec.default)) {
      return {
        ok: false,
        diagnostic: {
          filePath,
          severity: 'error',
          code: 'invalid_export',
          message: 'Default export must be an object.',
        },
      };
    }
    candidate = rec.default as Record<string, unknown>;
  } else {
    candidate = rec;
  }

  if (!candidate.metadata || typeof candidate.metadata !== 'object' || Array.isArray(candidate.metadata)) {
    return {
      ok: false,
      diagnostic: {
        filePath,
        severity: 'error',
        code: 'missing_metadata',
        message: 'Flow definition is missing required "metadata" object.',
      },
    };
  }

  const meta = candidate.metadata as Record<string, unknown>;
  const flowId = typeof meta.id === 'string' && meta.id.trim().length > 0 ? meta.id.trim() : undefined;
  const missingFields: string[] = [];

  if (!flowId) {
    missingFields.push('metadata.id');
  }
  if (typeof meta.name !== 'string' || meta.name.trim().length === 0) {
    missingFields.push('metadata.name');
  }
  if (typeof meta.description !== 'string') {
    missingFields.push('metadata.description');
  }
  if (!FLOW_KINDS.includes(meta.kind as FlowKind)) {
    missingFields.push('metadata.kind');
  }
  if (typeof candidate.run !== 'function') {
    missingFields.push('run');
  }

  if (missingFields.length > 0) {
    return {
      ok: false,
      diagnostic: {
        flowId,
        filePath,
        severity: 'error',
        code: 'missing_metadata',
        message: `Flow definition is missing or has invalid required fields: ${missingFields.join(', ')}.`,
      },
    };
  }

  return { ok: true, flow: candidate as unknown as FlowDefinition };
}

let lastFlowLoadDiagnostics: FlowLoadDiagnostic[] = [];

/**
 * Returns the diagnostics recorded during the most recent `loadWorkspaceFlows` invocation.
 */
export function getLastFlowLoadDiagnostics(): FlowLoadDiagnostic[] {
  return lastFlowLoadDiagnostics.map((d) => ({ ...d }));
}

/**
 * Scans `<workspaceRoot>/.harness/flows/` for `.json` declarative flow files and
 * `.cjs`/`.js` custom flow modules, records structured diagnostics for malformed
 * or colliding flows, and registers valid flows into `registry`.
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
  const diagnostics: FlowLoadDiagnostic[] = [];

  const recordDiagnostic = (diag: FlowLoadDiagnostic): void => {
    diagnostics.push(diag);
    registry.addDiagnostic(diag);
  };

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
          const parsed: unknown = JSON.parse(raw);
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            recordDiagnostic({
              filePath: fullPath,
              severity: 'error',
              code: 'invalid_export',
              message: 'Declarative flow JSON must be an object.',
            });
            continue;
          }
          const validated = DeclarativeFlowConfigSchema.safeParse(parsed);
          if (!validated.success) {
            const rawId = (parsed as Record<string, unknown>).id;
            const flowId = typeof rawId === 'string' && rawId.trim().length > 0 ? rawId.trim() : undefined;
            const issueSummary = validated.error.issues
              .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
              .join('; ');
            recordDiagnostic({
              flowId,
              filePath: fullPath,
              severity: 'error',
              code: 'missing_metadata',
              message: `Invalid declarative flow metadata: ${issueSummary}`,
            });
            continue;
          }
          const flowDef = createDeclarativeFlowDefinition(validated.data, registry);
          const beforeCount = registry.getDiagnostics().length;
          const registered = registry.register(flowDef, { sourcePath: fullPath });
          const added = registry.getDiagnostics().slice(beforeCount);
          diagnostics.push(...added);
          if (registered) {
            loaded.push(flowDef.metadata);
          }
        } catch (err) {
          recordDiagnostic({
            filePath: fullPath,
            severity: 'error',
            code: 'load_error',
            message: `Failed to load JSON flow file: ${err instanceof Error ? err.message : String(err)}`,
          });
        }
      } else if (ext === '.cjs' || ext === '.js') {
        try {
          const resolvedPath = path.resolve(fullPath);
          const nodeRequire = createRequire(resolvedPath);
          if (nodeRequire.cache[resolvedPath]) {
            delete nodeRequire.cache[resolvedPath];
          }
          const mod: unknown = nodeRequire(resolvedPath);
          const extracted = extractModuleFlowDefinition(mod, fullPath);
          if (!extracted.ok) {
            recordDiagnostic(extracted.diagnostic);
            continue;
          }
          const beforeCount = registry.getDiagnostics().length;
          const registered = registry.register(extracted.flow, { sourcePath: fullPath });
          const added = registry.getDiagnostics().slice(beforeCount);
          diagnostics.push(...added);
          if (registered) {
            loaded.push(extracted.flow.metadata);
          }
        } catch (err) {
          recordDiagnostic({
            filePath: fullPath,
            severity: 'error',
            code: 'load_error',
            message: `Failed to load flow module: ${err instanceof Error ? err.message : String(err)}`,
          });
        }
      }
    }
  }

  lastFlowLoadDiagnostics = diagnostics.map((d) => ({ ...d }));
  return loaded;
}
