import * as fs from 'node:fs/promises';
import { z } from 'zod';
import { SddRole } from '../../config/agentPolicies';
import { HarnessConfig } from '../../config/schemas/qualityConfig';
import { extractJsonString } from '../../utils/jsonExtractor';
import { resolveAgentFile } from '../agentAssets';
import { ChatMessage, CompletionMeta, GateMeta, IdeHostAdapter, ReviewGateResult, ToolDefinition } from '../hostAdapter';
import { AttachedContextFile, SpecSession, SpecStage, saveSpecSession } from '../specStore';
import { assertNotAborted } from '../telemetry';

export const STAGE_ORDER: Record<SpecStage, number> = {
  'business-developer': 0,
  architect: 1,
  'branch-and-sync': 2,
  'development-and-test': 3,
  review: 4,
  deploy: 5,
  completed: 6,
};

export type RolePrompts = Record<SddRole, string>;

export interface PipelineContext {
  adapter: IdeHostAdapter;
  session: SpecSession;
  rolePrompts: RolePrompts;
  harnessConfig: HarnessConfig;
  skillIndex: string;
  attachedSection: string;
  projectFingerprint?: string;
  emitText: (markdown: string) => void;
}

/**
 * Formats attached reference files into a bounded prompt section.
 */
export function formatAttachedFilesSection(files: AttachedContextFile[]): string {
  if (files.length === 0) return '';
  const MAX_CHARS_PER_FILE = 20_000;
  const parts = files.map((file) => {
    const content =
      file.content.length > MAX_CHARS_PER_FILE
        ? `${file.content.slice(0, MAX_CHARS_PER_FILE)}\n... [truncated at ${MAX_CHARS_PER_FILE} chars]`
        : file.content;
    return `=== ATTACHED DATA FILE: ${file.name} ===\n${content}`;
  });
  return `ATTACHED REFERENCE DATA FILES (use these exact rules/values in the specification):\n\n${parts.join('\n\n')}`;
}

/**
 * Loads a role markdown prompt from the workspace or bundled agent assets.
 */
export async function readRoleMd(workspaceRoot: string, role: SddRole): Promise<string> {
  const rolePath = await resolveAgentFile(workspaceRoot, 'roles', `${role}.md`);
  return fs.readFile(rolePath, 'utf-8');
}

/**
 * Persists the current spec session and notifies any UI listener.
 */
export async function persistSession(adapter: IdeHostAdapter, session: SpecSession): Promise<void> {
  await saveSpecSession(adapter.workspaceRoot, session);
  adapter.onSpecUpdated?.(session);
}

/**
 * Requests a human review gate decision, falling back to binary approval when needed.
 */
export async function askReviewGate(
  adapter: IdeHostAdapter,
  title: string,
  description: string,
  gateMeta?: GateMeta
): Promise<ReviewGateResult> {
  if (adapter.requestReviewGate) {
    return adapter.requestReviewGate(title, description, { gateMeta });
  }
  const approved = await adapter.requestApproval(title, description, { gateMeta });
  return { action: approved ? 'approve' : 'cancel' };
}

/**
 * Prompts an agent to produce JSON matching a Zod schema, retrying on parse or validation errors.
 */
export async function generateValidatedJson<T>(
  adapter: IdeHostAdapter,
  messages: ChatMessage[],
  tools: ToolDefinition[],
  schema: z.ZodType<T>,
  tier: 'fast' | 'standard' | 'reasoning',
  label: string,
  maxAttempts = 3,
  meta?: CompletionMeta
): Promise<T> {
  const limit = Math.max(1, maxAttempts);
  const sessionKey =
    limit > 1
      ? meta?.sessionKey ?? `${meta?.role ?? 'json'}-${meta?.packageId ?? 'main'}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
      : meta?.sessionKey;
  const callMeta = sessionKey ? { ...meta, sessionKey } : meta;

  try {
    for (let attempt = 1; attempt <= limit; attempt++) {
      assertNotAborted(adapter);
      adapter.reportProgress(`${label} (attempt ${attempt}/${limit})...`);
      const raw = await adapter.generateCompletion(messages, tools, tier, callMeta);
      messages.push({ role: 'assistant', content: raw });

      try {
        const parsed = JSON.parse(extractJsonString(raw));
        const res = schema.safeParse(parsed);
        if (res.success) {
          return res.data;
        }
        const errMsg = res.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('\n');
        messages.push({
          role: 'user',
          content: `Fix these JSON validation errors and respond ONLY with valid JSON:\n${errMsg}`,
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Invalid JSON';
        messages.push({
          role: 'user',
          content: `Invalid JSON (${msg}). Respond ONLY with raw JSON matching the schema.`,
        });
      }
    }
  } finally {
    if (sessionKey) {
      await adapter.closeSession?.(sessionKey);
    }
  }

  throw new Error(`${label} failed to produce valid JSON after ${limit} attempts.`);
}

export interface InteractiveJsonStageOptions<T> {
  ctx: PipelineContext;
  role: SddRole;
  messages: ChatMessage[];
  tools: ToolDefinition[];
  schema: z.ZodType<T>;
  tier: 'fast' | 'standard' | 'reasoning';
  generationLabel: string;
  gateTitle: string;
  gateDescription: string;
  existingValue?: T;
  isAlreadyApproved?: boolean;
  onGenerated: (value: T) => Promise<void>;
  onApproved: () => Promise<void>;
  onCancelledMessage: string;
  buildRevisionPrompt: (feedback: string) => string;
  feedbackLogPrefix: string;
}

/**
 * Runs an interactive JSON-generation + human-approval/revision loop, supporting session resume.
 * Returns the approved value or undefined if the user cancelled.
 */
export async function runInteractiveJsonStage<T>(opts: InteractiveJsonStageOptions<T>): Promise<T | undefined> {
  const { ctx, messages } = opts;
  const { adapter, session, harnessConfig, emitText } = ctx;

  if (opts.existingValue && opts.isAlreadyApproved) {
    return opts.existingValue;
  }

  if (opts.existingValue) {
    messages.push({ role: 'assistant', content: JSON.stringify(opts.existingValue) });
  }

  let current = opts.existingValue;
  while (true) {
    if (!current || messages[messages.length - 1].role === 'user') {
      current = await generateValidatedJson(
        adapter,
        messages,
        opts.tools,
        opts.schema,
        opts.tier,
        opts.generationLabel,
        harnessConfig.retries.jsonSchemaAttempts,
        { role: opts.role }
      );
      await opts.onGenerated(current);
    }

    const decision = await askReviewGate(adapter, opts.gateTitle, opts.gateDescription);
    if (decision.action === 'approve') {
      await opts.onApproved();
      return current;
    }
    if (decision.action === 'cancel') {
      session.status = 'aborted';
      await persistSession(adapter, session);
      emitText(opts.onCancelledMessage);
      return undefined;
    }

    const feedback = decision.feedback?.trim() ?? '';
    emitText(`\n**${opts.feedbackLogPrefix}:** ${feedback}\n`);
    messages.push({
      role: 'user',
      content: opts.buildRevisionPrompt(feedback),
    });
  }
}
