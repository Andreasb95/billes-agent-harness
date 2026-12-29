import { HarnessLifecycleSink } from '../../core/lifecycleEvents';

/**
 * Manages a global `AbortController` per run and individual `AbortController`s per swarm agent.
 * Aborting the global controller automatically aborts all active agent signals via `AbortSignal.any`.
 */
export class RpcRunController {
  readonly runId: string;
  readonly globalController: AbortController;
  private readonly agentControllers = new Map<string, { controller: AbortController; role: string }>();

  constructor(
    runId: string,
    private readonly lifecycle?: HarnessLifecycleSink
  ) {
    this.runId = runId;
    this.globalController = new AbortController();
  }

  get signal(): AbortSignal {
    return this.globalController.signal;
  }

  /**
   * Registers a swarm agent and returns a combined `AbortSignal` linked to both
   * the global run controller and the agent's individual controller.
   */
  registerAgent(agentId: string, role: string): AbortSignal {
    const existing = this.agentControllers.get(agentId);
    if (existing) {
      existing.controller.abort(new Error(`Re-registered agent ${agentId}`));
    }
    const agentController = new AbortController();
    this.agentControllers.set(agentId, { controller: agentController, role });
    return AbortSignal.any([this.globalController.signal, agentController.signal]);
  }

  unregisterAgent(agentId: string): void {
    this.agentControllers.delete(agentId);
  }

  getAgentSignal(agentId: string): AbortSignal | undefined {
    const entry = this.agentControllers.get(agentId);
    if (!entry) {
      return undefined;
    }
    return AbortSignal.any([this.globalController.signal, entry.controller.signal]);
  }

  /**
   * Aborts the entire run and all active swarm agents.
   */
  abortRun(reason = 'Run aborted by RPC command.'): void {
    if (!this.globalController.signal.aborted) {
      this.globalController.abort(new Error(reason));
    }
    for (const [agentId, entry] of this.agentControllers.entries()) {
      if (!entry.controller.signal.aborted) {
        entry.controller.abort(new Error(reason));
        this.lifecycle?.emitAgentUpdate({
          run_id: this.runId,
          agent_id: agentId,
          role: entry.role,
          status: 'aborted',
          detail: reason,
        });
      }
    }
    this.lifecycle?.emitPipelinePhase({
      run_id: this.runId,
      phase: 'aborted',
      detail: reason,
    });
  }

  /**
   * Aborts a single swarm agent without cancelling the rest of the run.
   */
  abortAgent(agentId: string, reason = 'Agent aborted by RPC command.'): boolean {
    const entry = this.agentControllers.get(agentId);
    if (!entry) {
      return false;
    }
    if (!entry.controller.signal.aborted) {
      entry.controller.abort(new Error(reason));
      this.lifecycle?.emitAgentUpdate({
        run_id: this.runId,
        agent_id: agentId,
        role: entry.role,
        status: 'aborted',
        detail: reason,
      });
    }
    return true;
  }
}
