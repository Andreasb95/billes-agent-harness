import * as fs from 'node:fs/promises';
import { z } from 'zod';
import { ROLE_POLICIES, SddRole } from '../../config/agentPolicies';
import { HarnessConfig, loadHarnessConfig } from '../../config/schemas/qualityConfig';
import { extractJsonString } from '../../utils/jsonExtractor';
import { resolveAgentFile } from '../agentAssets';
import { preloadRoleSkills } from '../skillLoader';
import { findCheckpointForTarget, restoreStepCheckpoint } from '../checkpointStore';
import { buildCodebaseFingerprint } from '../codebaseFingerprint';
import { ChatMessage, CompletionMeta, GateMeta, IdeHostAdapter, ReviewGateResult, ToolDefinition } from '../hostAdapter';
import { discoverSkills } from '../skillLoader';
import {
  AttachedContextFile,
  FlowMode,
  SpecSession,
  SpecStage,
  createSpecId,
  loadSpecSession,
  saveSpecSession,
} from '../specStore';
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
  if (files.length === 0) {
    return '';
  }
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
  let prompt = await fs.readFile(rolePath, 'utf-8');
  try {
    const cfg = await loadHarnessConfig(workspaceRoot);
    const userRequired = cfg.agents?.roleRequiredSkills?.[role] ?? [];
    if (userRequired.length > 0) {
      const preloaded = await preloadRoleSkills(workspaceRoot, userRequired, { disabledSkills: [] });
      if (preloaded) {
        prompt = `${prompt}\n\n${preloaded}`;
      }
    }
    const extra = cfg.agents?.roleInstructions?.[role]?.trim();
    if (extra) {
      prompt = `${prompt}\n\n## Project-Specific Role Instructions\n${extra}\n`;
    }
  } catch {
    // Ignore missing/invalid config when reading base role prompt
  }
  return prompt;
}

/**
 * Loads all 6 role markdown prompts in parallel.
 */
export async function loadAllRolePrompts(workspaceRoot: string): Promise<RolePrompts> {
  const [businessDeveloper, architect, developer, tester, reviewer, deployManager] = await Promise.all([
    readRoleMd(workspaceRoot, 'business-developer'),
    readRoleMd(workspaceRoot, 'architect'),
    readRoleMd(workspaceRoot, 'developer'),
    readRoleMd(workspaceRoot, 'tester'),
    readRoleMd(workspaceRoot, 'reviewer'),
    readRoleMd(workspaceRoot, 'deploy-manager'),
  ]);
  return {
    'business-developer': businessDeveloper,
    architect,
    developer,
    tester,
    reviewer,
    'deploy-manager': deployManager,
  };
}

export interface InitPipelineContextOptions {
  flowMode: FlowMode;
  initialStage: SpecStage;
  agentRole?: SddRole;
  attachedFiles?: AttachedContextFile[];
  resumeSpecId?: string;
  resumeFrom?: string;
}

/**
 * Filters a skill index string to skills permitted for a specific role, or returns all
 * discovered skills when no role is forced. Missing skills never block execution.
 */
export function filterSkillIndexForRole(skillIndex: string, role?: SddRole): string {
  if (!skillIndex.trim()) {
    return '';
  }
  if (!role) {
    return skillIndex;
  }
  const policy = ROLE_POLICIES[role];
  const allowed = new Set([...policy.requiredSkills, ...policy.allowedOptionalSkills]);
  return skillIndex
    .split('\n')
    .filter((line) => {
      const m = line.match(/^- ([a-z0-9-]+):/);
      return !m || allowed.has(m[1]);
    })
    .join('\n');
}

export function applyResumeTargetToSession(session: SpecSession, resumeFrom: string): string | undefined {
  const target = resumeFrom.trim().toLowerCase();
  if (!target) {
    return undefined;
  }
  if (target === 'business-developer') {
    session.currentStage = 'business-developer';
    session.briefApproved = false;
    return undefined;
  }
  if (target === 'architect') {
    session.currentStage = 'architect';
    session.planApproved = false;
    return undefined;
  }
  if (target === 'branch-and-sync') {
    session.currentStage = 'branch-and-sync';
    return undefined;
  }
  if (target === 'developer' || target === 'tester' || target === 'development-and-test') {
    session.currentStage = 'development-and-test';
    return target === 'tester' ? 'tester' : undefined;
  }
  if (target === 'reviewer' || target === 'review') {
    session.currentStage = 'review';
    if (session.reviewVerdict) {
      session.reviewVerdict = { ...session.reviewVerdict, approved: false };
    }
    return undefined;
  }
  if (target === 'deploy-manager' || target === 'deploy') {
    session.currentStage = 'deploy';
    return undefined;
  }
  // Assume WorkPackage ID (e.g. dev-1, test-1)
  session.currentStage = 'development-and-test';
  return resumeFrom.trim();
}

/**
 * Initializes or resumes a SpecSession and builds the shared PipelineContext.
 */
export async function initPipelineContext(
  userRequest: string,
  adapter: IdeHostAdapter,
  opts: InitPipelineContextOptions
): Promise<{ ctx: PipelineContext; effectiveRequest: string; resumePackageId?: string }> {
  let existingSession = opts.resumeSpecId
    ? await loadSpecSession(adapter.workspaceRoot, opts.resumeSpecId)
    : undefined;
  let resumePackageId: string | undefined;

  if (existingSession && opts.resumeFrom) {
    const checkpoint = await findCheckpointForTarget(
      adapter.workspaceRoot,
      existingSession.id,
      opts.resumeFrom
    ).catch(() => undefined);
    if (checkpoint) {
      existingSession = await restoreStepCheckpoint(adapter.workspaceRoot, checkpoint);
      adapter.streamText(
        `\nRestored checkpoint \`${checkpoint.checkpointId}\` (${checkpoint.label}) for \`${existingSession.id}\`.\n`
      );
    }
    resumePackageId = applyResumeTargetToSession(existingSession, opts.resumeFrom);
  }

  const effectiveRequest = (userRequest || existingSession?.featureRequest || '').trim();
  if (!effectiveRequest) {
    throw new Error('Feature request cannot be empty.');
  }

  const attachedFiles = opts.attachedFiles?.length
    ? opts.attachedFiles
    : existingSession?.attachedFiles ?? [];

  const now = new Date().toISOString();
  const session: SpecSession = existingSession
    ? {
        ...existingSession,
        flowMode: existingSession.flowMode ?? opts.flowMode,
        agentRole: opts.agentRole ?? existingSession.agentRole,
        attachedFiles,
        status: 'open',
        lastError: undefined,
        devOrg: adapter.devOrg ?? existingSession.devOrg,
        baseBranch: adapter.baseBranch ?? existingSession.baseBranch,
        skipTests: adapter.skipTests ?? existingSession.skipTests,
      }
    : {
        id: createSpecId(effectiveRequest),
        flowMode: opts.flowMode,
        agentRole: opts.agentRole,
        featureTitle: effectiveRequest.slice(0, 80),
        featureRequest: effectiveRequest,
        attachedFiles,
        status: 'open',
        currentStage: opts.initialStage,
        devOrg: adapter.devOrg,
        baseBranch: adapter.baseBranch,
        skipTests: adapter.skipTests,
        transcript: '',
        createdAt: now,
        updatedAt: now,
      };

  const emitText = (markdown: string) => {
    session.transcript += markdown;
    adapter.streamText(markdown);
  };

  if (existingSession?.transcript) {
    adapter.streamText(
      `${existingSession.transcript}\n---\n**Resuming \`${session.id}\` from stage \`${session.currentStage}\`...**\n\n`
    );
  }

  await persistSession(adapter, session);

  const [rolePrompts, harnessConfig, skills, fingerprint] = await Promise.all([
    loadAllRolePrompts(adapter.workspaceRoot),
    loadHarnessConfig(adapter.workspaceRoot),
    discoverSkills(adapter.workspaceRoot).catch(() => []),
    buildCodebaseFingerprint(adapter.workspaceRoot),
  ]);

  const ctx: PipelineContext = {
    adapter,
    session,
    rolePrompts,
    harnessConfig,
    skillIndex: skills.map((s) => `- ${s.name}: ${s.description}`).join('\n'),
    attachedSection: formatAttachedFilesSection(attachedFiles),
    projectFingerprint: fingerprint.promptSection || undefined,
    emitText,
  };

  return { ctx, effectiveRequest, resumePackageId };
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
  gateMeta?: GateMeta;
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

    const decision = await askReviewGate(adapter, opts.gateTitle, opts.gateDescription, opts.gateMeta);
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

/**
 * Reconstructs conversational chat history when resuming or continuing a session,
 * falling back to the saved transcript when structured chatMessages are unavailable.
 */
export function buildResumedChatMessages(
  systemPrompt: string,
  effectiveRequest: string,
  attachedSection: string,
  session: SpecSession,
  isResume: boolean
): { messages: ChatMessage[]; hasPriorAssistantReply: boolean } {
  const messages: ChatMessage[] = [{ role: 'system', content: systemPrompt }];

  if (isResume && session.chatMessages && session.chatMessages.length > 0) {
    for (const msg of session.chatMessages) {
      messages.push({ role: msg.role, content: msg.content });
    }
    const last = session.chatMessages[session.chatMessages.length - 1];
    return {
      messages,
      hasPriorAssistantReply: last?.role === 'assistant',
    };
  }

  if (isResume && session.transcript.trim()) {
    messages.push({
      role: 'user',
      content: [effectiveRequest, attachedSection].filter(Boolean).join('\n\n'),
    });
    messages.push({
      role: 'assistant',
      content: `Here is our previous session context and transcript:\n\n${session.transcript.trim()}`,
    });
    return {
      messages,
      hasPriorAssistantReply: true,
    };
  }

  messages.push({
    role: 'user',
    content: [effectiveRequest, attachedSection].filter(Boolean).join('\n\n'),
  });
  return {
    messages,
    hasPriorAssistantReply: false,
  };
}

/**
 * Syncs non-system chat turns back onto the SpecSession for future continuation.
 */
export function syncSessionChatMessages(session: SpecSession, messages: ChatMessage[]): void {
  session.chatMessages = messages
    .filter((m): m is { role: 'user' | 'assistant'; content: string } => m.role === 'user' || m.role === 'assistant')
    .map((m) => ({ role: m.role, content: m.content }));
}
