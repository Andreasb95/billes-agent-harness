import { EventEmitter } from 'node:events';

export type PipelinePhase =
  | 'architect'
  | 'human_gate'
  | 'swarm'
  | 'validation'
  | 'self_healing'
  | 'blocked'
  | 'completed'
  | 'failed'
  | 'aborted';

export type AgentStatus = 'spawning' | 'running' | 'completed' | 'failed' | 'aborted';

export interface AgentTokenUsage {
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens?: number;
  total_tokens: number;
}

export interface PipelinePhaseEventPayload {
  run_id: string;
  phase: PipelinePhase;
  previous_phase?: PipelinePhase;
  detail?: string;
  timestamp: string;
}

export interface AgentUpdateEventPayload {
  run_id?: string;
  agent_id: string;
  role: string;
  status: AgentStatus;
  model?: string;
  tier?: 'fast' | 'standard' | 'reasoning';
  tokens?: AgentTokenUsage;
  detail?: string;
  timestamp: string;
}

export interface HumanGateRequiredPayload {
  run_id: string;
  gate_id: string;
  spec_path: string;
  summary: string;
  planned_files: string[];
  timestamp: string;
}

export interface QuarantineTriggeredPayload {
  run_id?: string;
  quarantine_id: string;
  file_path: string;
  guard_rule: string;
  reason: string;
  unified_diff: string;
  proposed_content: string;
  timestamp: string;
}

export interface SelfHealingProposalPayload {
  run_id?: string;
  proposal_id: string;
  target_file: string;
  rule_diff: string;
  reason: string;
  timestamp: string;
}

export interface LogEventPayload {
  level: 'info' | 'warn' | 'error' | 'debug';
  message: string;
  source?: string;
  timestamp: string;
}

export interface HarnessLifecycleSink {
  emitPipelinePhase(payload: Omit<PipelinePhaseEventPayload, 'timestamp'>): void;
  emitAgentUpdate(payload: Omit<AgentUpdateEventPayload, 'timestamp'>): void;
  emitHumanGateRequired(payload: Omit<HumanGateRequiredPayload, 'timestamp'>): void;
  emitQuarantineTriggered(payload: Omit<QuarantineTriggeredPayload, 'timestamp'>): void;
  emitSelfHealingProposal(payload: Omit<SelfHealingProposalPayload, 'timestamp'>): void;
  emitLog(payload: Omit<LogEventPayload, 'timestamp'>): void;
}

/**
 * Transport-agnostic internal EventEmitter for harness lifecycle events.
 * Allows the orchestrator, swarm scheduler, model router, file guards, and
 * self-healing pass to emit structured events without knowing about stdio/RPC.
 */
export class HarnessLifecycleEmitter extends EventEmitter implements HarnessLifecycleSink {
  private currentPhase?: PipelinePhase;

  getCurrentPhase(): PipelinePhase | undefined {
    return this.currentPhase;
  }

  emitPipelinePhase(payload: Omit<PipelinePhaseEventPayload, 'timestamp'>): void {
    const previous_phase = payload.previous_phase ?? this.currentPhase;
    this.currentPhase = payload.phase;
    const full: PipelinePhaseEventPayload = {
      ...payload,
      ...(previous_phase ? { previous_phase } : {}),
      timestamp: new Date().toISOString(),
    };
    this.emit('pipeline_phase', full);
  }

  emitAgentUpdate(payload: Omit<AgentUpdateEventPayload, 'timestamp'>): void {
    const full: AgentUpdateEventPayload = {
      ...payload,
      timestamp: new Date().toISOString(),
    };
    this.emit('agent_update', full);
  }

  emitHumanGateRequired(payload: Omit<HumanGateRequiredPayload, 'timestamp'>): void {
    const full: HumanGateRequiredPayload = {
      ...payload,
      timestamp: new Date().toISOString(),
    };
    this.emit('human_gate_required', full);
  }

  emitQuarantineTriggered(payload: Omit<QuarantineTriggeredPayload, 'timestamp'>): void {
    const full: QuarantineTriggeredPayload = {
      ...payload,
      timestamp: new Date().toISOString(),
    };
    this.emit('quarantine_triggered', full);
  }

  emitSelfHealingProposal(payload: Omit<SelfHealingProposalPayload, 'timestamp'>): void {
    const full: SelfHealingProposalPayload = {
      ...payload,
      timestamp: new Date().toISOString(),
    };
    this.emit('self_healing_proposal', full);
  }

  emitLog(payload: Omit<LogEventPayload, 'timestamp'>): void {
    const full: LogEventPayload = {
      ...payload,
      timestamp: new Date().toISOString(),
    };
    this.emit('log', full);
  }
}
