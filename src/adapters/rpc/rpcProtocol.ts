import { z } from 'zod';

/**
 * Shared NDJSON contract between the TypeScript Agent Harness and the Rust AI Command Center (gpui-kit).
 * All enum variants use snake_case `type` tags matching Rust `#[serde(tag = "type", rename_all = "snake_case")]`.
 */

export const RPC_PROTOCOL_VERSION = '1.0';

export const PipelinePhaseSchema = z.enum([
  'architect',
  'human_gate',
  'swarm',
  'validation',
  'self_healing',
  'blocked',
  'completed',
  'failed',
  'aborted',
]);

export const AgentStatusSchema = z.enum([
  'spawning',
  'running',
  'completed',
  'failed',
  'aborted',
]);

export const LogLevelSchema = z.enum(['info', 'warn', 'error', 'debug']);

export const AgentTokenUsageSchema = z.object({
  input_tokens: z.number().int().nonnegative(),
  output_tokens: z.number().int().nonnegative(),
  cache_read_tokens: z.number().int().nonnegative().optional(),
  total_tokens: z.number().int().nonnegative(),
});

// ---------------------------------------------------------------------------
// Outbound Events (Harness -> Rust via stdout)
// ---------------------------------------------------------------------------

export const ReadyEventSchema = z.object({
  type: z.literal('ready'),
  protocol_version: z.string(),
  workspace_root: z.string(),
  timestamp: z.string(),
});

export const LogEventSchema = z.object({
  type: z.literal('log'),
  level: LogLevelSchema,
  message: z.string(),
  source: z.string().optional(),
  timestamp: z.string(),
});

export const PipelinePhaseEventSchema = z.object({
  type: z.literal('pipeline_phase'),
  run_id: z.string(),
  phase: PipelinePhaseSchema,
  previous_phase: PipelinePhaseSchema.optional(),
  detail: z.string().optional(),
  timestamp: z.string(),
});

export const AgentUpdateEventSchema = z.object({
  type: z.literal('agent_update'),
  run_id: z.string().optional(),
  agent_id: z.string(),
  role: z.string(),
  status: AgentStatusSchema,
  model: z.string().optional(),
  tier: z.enum(['fast', 'standard', 'reasoning']).optional(),
  tokens: AgentTokenUsageSchema.optional(),
  detail: z.string().optional(),
  timestamp: z.string(),
});

export const HumanGateRequiredEventSchema = z.object({
  type: z.literal('human_gate_required'),
  run_id: z.string(),
  gate_id: z.string(),
  spec_path: z.string(),
  summary: z.string(),
  planned_files: z.array(z.string()),
  timestamp: z.string(),
});

export const QuarantineTriggeredEventSchema = z.object({
  type: z.literal('quarantine_triggered'),
  run_id: z.string().optional(),
  quarantine_id: z.string(),
  file_path: z.string(),
  guard_rule: z.string(),
  reason: z.string(),
  unified_diff: z.string(),
  proposed_content: z.string(),
  timestamp: z.string(),
});

export const SelfHealingProposalEventSchema = z.object({
  type: z.literal('self_healing_proposal'),
  run_id: z.string().optional(),
  proposal_id: z.string(),
  target_file: z.string(),
  rule_diff: z.string(),
  reason: z.string(),
  timestamp: z.string(),
});

export const RunFinishedEventSchema = z.object({
  type: z.literal('run_finished'),
  run_id: z.string(),
  success: z.boolean(),
  aborted: z.boolean().optional(),
  error: z.string().optional(),
  timestamp: z.string(),
});

export const HarnessEventSchema = z.discriminatedUnion('type', [
  ReadyEventSchema,
  LogEventSchema,
  PipelinePhaseEventSchema,
  AgentUpdateEventSchema,
  HumanGateRequiredEventSchema,
  QuarantineTriggeredEventSchema,
  SelfHealingProposalEventSchema,
  RunFinishedEventSchema,
]);

export type HarnessEvent = z.infer<typeof HarnessEventSchema>;

// ---------------------------------------------------------------------------
// Inbound Commands (Rust -> Harness via stdin)
// ---------------------------------------------------------------------------

export const PingCommandSchema = z.object({
  type: z.literal('ping'),
  request_id: z.string().optional(),
});

export const StartRunCommandSchema = z.object({
  type: z.literal('start_run'),
  request_id: z.string().optional(),
  run_id: z.string().optional(),
  feature_request: z.string().min(1),
  workspace_root: z.string().optional(),
  dev_org: z.string().optional(),
  base_branch: z.string().optional(),
  provider: z.string().optional(),
  model: z.string().optional(),
  skip_tests: z.boolean().optional(),
  auto_approve_spec: z.boolean().optional(),
});

export const ApproveGateCommandSchema = z.object({
  type: z.literal('approve_gate'),
  request_id: z.string().optional(),
  gate_id: z.string().min(1),
  edited_spec: z.string().optional(),
});

export const RejectGateCommandSchema = z.object({
  type: z.literal('reject_gate'),
  request_id: z.string().optional(),
  gate_id: z.string().min(1),
  feedback: z.string().min(1),
});

export const ReleaseQuarantineCommandSchema = z.object({
  type: z.literal('release_quarantine'),
  request_id: z.string().optional(),
  quarantine_id: z.string().min(1),
  action: z.enum(['discard', 'patch', 'force']),
  patched_content: z.string().optional(),
});

export const ApplyRuleProposalCommandSchema = z.object({
  type: z.literal('apply_rule_proposal'),
  request_id: z.string().optional(),
  proposal_id: z.string().min(1),
});

export const AbortCommandSchema = z.object({
  type: z.literal('abort'),
  request_id: z.string().optional(),
  run_id: z.string().optional(),
  reason: z.string().optional(),
});

export const AbortAgentCommandSchema = z.object({
  type: z.literal('abort_agent'),
  request_id: z.string().optional(),
  agent_id: z.string().min(1),
  reason: z.string().optional(),
});

export const ShutdownCommandSchema = z.object({
  type: z.literal('shutdown'),
  request_id: z.string().optional(),
});

export const HarnessCommandSchema = z.discriminatedUnion('type', [
  PingCommandSchema,
  StartRunCommandSchema,
  ApproveGateCommandSchema,
  RejectGateCommandSchema,
  ReleaseQuarantineCommandSchema,
  ApplyRuleProposalCommandSchema,
  AbortCommandSchema,
  AbortAgentCommandSchema,
  ShutdownCommandSchema,
]);

export type HarnessCommand = z.infer<typeof HarnessCommandSchema>;

export type ParsedCommandResult =
  | { ok: true; command: HarnessCommand }
  | { ok: false; error: string };

/**
 * Parses and validates a single NDJSON line against `HarnessCommandSchema`.
 */
export function parseHarnessCommand(rawLine: string): ParsedCommandResult {
  let json: unknown;
  try {
    json = JSON.parse(rawLine);
  } catch (err) {
    return {
      ok: false,
      error: `Invalid JSON command: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const parsed = HarnessCommandSchema.safeParse(json);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `${i.path.join('.') || 'root'}: ${i.message}`)
      .join('; ');
    return {
      ok: false,
      error: `Invalid HarnessCommand schema: ${issues}`,
    };
  }

  return { ok: true, command: parsed.data };
}
