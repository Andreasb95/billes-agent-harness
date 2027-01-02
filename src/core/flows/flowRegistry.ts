import { SddRole } from '../../config/agentPolicies';
import { HarnessConfig } from '../../config/schemas/qualityConfig';
import { IdeHostAdapter } from '../hostAdapter';
import type { ModelRouter } from '../modelRouter';
import { AttachedContextFile, FlowMode, SpecSession } from '../specStore';

export type FlowKind = 'pipeline' | 'interactive' | 'autonomous';

export interface FlowUiHints {
  launcherTitle?: string;
  thinkingLabel?: string;
  bannerLabel?: string;
}

export interface FlowMetadata {
  id: string;
  name: string;
  description: string;
  kind: FlowKind;
  supportsWorktrees?: boolean;
  supportsResume?: boolean;
  supportsSpecToPr?: boolean;
  hiddenFromLauncher?: boolean;
  uiHints?: FlowUiHints;
}

export interface FlowRunOptions {
  attachedFiles?: AttachedContextFile[];
  resumeSpecId?: string;
  resumeFrom?: string;
  flowMode?: FlowMode | string;
  agentRole?: SddRole;
  modelRouter?: ModelRouter;
  routingProfile?: string;
  useWorktrees?: boolean;
  autoApproveSpec?: boolean;
  forceSpecToPr?: boolean;
}

export interface FlowDefinition {
  metadata: FlowMetadata;
  /** Allows a flow to derive its own effective HarnessConfig without mutating other flows. */
  resolveConfig?: (baseConfig: HarnessConfig, options?: FlowRunOptions) => HarnessConfig;
  /** Optional hook to skip codebase fingerprinting on resume for specific stages. */
  shouldSkipFingerprintOnResume?: (session: SpecSession, options?: FlowRunOptions) => boolean;
  /** Executes the flow end-to-end. */
  run: (userRequest: string, adapter: IdeHostAdapter, options?: FlowRunOptions) => Promise<void>;
}

export type FlowLoadDiagnosticCode =
  | 'invalid_export'
  | 'missing_metadata'
  | 'id_collision'
  | 'load_error';

export interface FlowLoadDiagnostic {
  flowId?: string;
  filePath?: string;
  severity: 'error' | 'warning';
  code: FlowLoadDiagnosticCode;
  message: string;
}

export interface FlowRegisterOptions {
  allowOverride?: boolean;
  sourcePath?: string;
  builtin?: boolean;
}

/**
 * Registry of modular agent workflows. Each flow is self-contained and registered
 * by ID so new or customized flows can be added without modifying existing flows.
 */
export class FlowRegistry {
  private readonly flows = new Map<string, FlowDefinition>();
  private readonly flowSources = new Map<string, { builtin: boolean; sourcePath?: string }>();
  private diagnostics: FlowLoadDiagnostic[] = [];

  addDiagnostic(diag: FlowLoadDiagnostic): void {
    this.diagnostics.push({ ...diag });
  }

  getDiagnostics(): FlowLoadDiagnostic[] {
    return this.diagnostics.map((d) => ({ ...d }));
  }

  clearDiagnostics(): void {
    this.diagnostics = [];
  }

  isBuiltin(id: string): boolean {
    return this.flowSources.get(id)?.builtin ?? false;
  }

  register(flow: FlowDefinition, options?: FlowRegisterOptions): boolean {
    const id = flow.metadata.id;
    const existing = this.flows.get(id);
    const existingSource = this.flowSources.get(id);

    if (existing) {
      if (
        existing === flow ||
        (options?.sourcePath && existingSource?.sourcePath === options.sourcePath)
      ) {
        this.flows.set(id, flow);
        return true;
      }

      if (options?.allowOverride !== true) {
        const isWorkspaceOverridingBuiltin =
          Boolean(options?.sourcePath) && (existingSource?.builtin ?? false);

        if (isWorkspaceOverridingBuiltin) {
          this.addDiagnostic({
            flowId: id,
            filePath: options?.sourcePath,
            severity: 'warning',
            code: 'id_collision',
            message: `Workspace flow "${id}" (${options?.sourcePath}) collides with built-in flow "${id}". Keeping built-in flow.`,
          });
          return false;
        }

        this.addDiagnostic({
          flowId: id,
          filePath: options?.sourcePath,
          severity: 'warning',
          code: 'id_collision',
          message: options?.sourcePath
            ? `Flow "${id}" (${options.sourcePath}) collides with an already registered flow "${id}".`
            : `Flow "${id}" collides with an already registered flow "${id}". Pass { allowOverride: true } to override without a warning.`,
        });
      }
    }

    this.flows.set(id, flow);
    this.flowSources.set(id, {
      builtin: options?.builtin ?? !options?.sourcePath,
      sourcePath: options?.sourcePath,
    });
    return true;
  }

  get(id: string): FlowDefinition | undefined {
    return this.flows.get(id);
  }

  require(id: string): FlowDefinition {
    const flow = this.flows.get(id);
    if (!flow) {
      const available = Array.from(this.flows.keys()).join(', ') || '(none)';
      throw new Error(`Unknown flow "${id}". Registered flows: ${available}`);
    }
    return flow;
  }

  has(id: string): boolean {
    return this.flows.has(id);
  }

  list(options?: { includeHidden?: boolean }): FlowMetadata[] {
    const all = Array.from(this.flows.values()).map((f) => f.metadata);
    if (options?.includeHidden) {
      return all;
    }
    return all.filter((m) => !m.hiddenFromLauncher);
  }
}

export const defaultFlowRegistry = new FlowRegistry();
