import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { HarnessLifecycleSink } from '../../core/lifecycleEvents';
import { PipelineAbortedError } from '../../core/telemetry';

export type HumanGateResolution =
  | { approved: true; editedSpec?: string }
  | { approved: false; feedback: string };

interface PendingGate {
  gateId: string;
  specPath: string;
  resolve: (resolution: HumanGateResolution) => void;
  reject: (err: Error) => void;
}

/**
 * Asynchronous Promise-based Human Gate manager for RPC mode.
 * Pauses the pipeline after the Architect stage without blocking on terminal stdin.
 */
export class RpcGateManager {
  private readonly pending = new Map<string, PendingGate>();

  constructor(
    private readonly workspaceRoot: string,
    private readonly lifecycle: HarnessLifecycleSink
  ) {}

  getPendingGateIds(): string[] {
    return Array.from(this.pending.keys());
  }

  /**
   * Emits `human_gate_required`, transitions pipeline phase to `blocked`,
   * and awaits `approve_gate` or `reject_gate` for the generated `gate_id`.
   */
  requestGate(params: {
    runId: string;
    specPath: string;
    summary: string;
    plannedFiles: string[];
    signal?: AbortSignal;
  }): Promise<HumanGateResolution> {
    if (params.signal?.aborted) {
      return Promise.reject(new PipelineAbortedError('Workflow aborted before human gate.'));
    }

    const gateId = `gate_${crypto.randomUUID()}`;

    return new Promise<HumanGateResolution>((resolve, reject) => {
      const cleanupAbort = () => {
        if (this.pending.delete(gateId)) {
          reject(new PipelineAbortedError('Human gate aborted.'));
        }
      };

      const onAbort = () => cleanupAbort();
      params.signal?.addEventListener('abort', onAbort, { once: true });

      this.pending.set(gateId, {
        gateId,
        specPath: params.specPath,
        resolve: (res) => {
          params.signal?.removeEventListener('abort', onAbort);
          resolve(res);
        },
        reject: (err) => {
          params.signal?.removeEventListener('abort', onAbort);
          reject(err);
        },
      });

      this.lifecycle.emitHumanGateRequired({
        run_id: params.runId,
        gate_id: gateId,
        spec_path: params.specPath,
        summary: params.summary,
        planned_files: params.plannedFiles,
      });

      this.lifecycle.emitPipelinePhase({
        run_id: params.runId,
        phase: 'blocked',
        detail: `Waiting for human gate approval (${gateId})`,
      });
    });
  }

  /**
   * Approves a pending gate. If `editedSpec` is provided, deterministically updates `spec_path`
   * on disk before releasing the awaiting pipeline stage.
   */
  async approveGate(gateId: string, editedSpec?: string): Promise<boolean> {
    const entry = this.pending.get(gateId);
    if (!entry) {
      return false;
    }
    this.pending.delete(gateId);

    if (editedSpec !== undefined) {
      const resolvedPath = path.isAbsolute(entry.specPath)
        ? entry.specPath
        : path.resolve(this.workspaceRoot, entry.specPath);
      await fs.mkdir(path.dirname(resolvedPath), { recursive: true });
      await fs.writeFile(resolvedPath, editedSpec, 'utf-8');
    }

    entry.resolve({ approved: true, ...(editedSpec !== undefined ? { editedSpec } : {}) });
    return true;
  }

  /**
   * Rejects a pending gate and returns human feedback to the Architect stage for revision.
   */
  rejectGate(gateId: string, feedback: string): boolean {
    const entry = this.pending.get(gateId);
    if (!entry) {
      return false;
    }
    this.pending.delete(gateId);
    entry.resolve({ approved: false, feedback });
    return true;
  }

  /**
   * Aborts all pending gates (used on global abort or graceful shutdown).
   */
  cancelAll(reason = 'Human gate cancelled.'): void {
    for (const [gateId, entry] of this.pending.entries()) {
      this.pending.delete(gateId);
      entry.reject(new PipelineAbortedError(reason));
    }
  }
}
