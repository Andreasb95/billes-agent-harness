import { z } from 'zod';
import { SddRole } from '../config/agentPolicies';
import { extractJsonString } from '../utils/jsonExtractor';
import { ChatMessage, CompletionMeta, ToolDefinition } from './hostAdapter';
import {
  ImprovementProposal,
  RunFrictionReport,
  listImprovementProposals,
  saveFrictionReport,
  upsertImprovementProposals,
} from './improvementStore';
import { discoverSkills } from './skillLoader';
import { readRoleMd } from './stages/pipelineHelpers';

export const EvaluationProposalItemSchema = z.object({
  title: z.string().min(4),
  summary: z.string().min(10),
  targetType: z.enum(['skill', 'agent-prompt', 'guardrail', 'workflow']).default('skill'),
  skillAction: z.enum(['create', 'update']).optional(),
  targetName: z.string().min(2).optional(),
  stage: z.string().optional(),
  problemDescription: z.string().min(10),
  proposedChange: z.string().min(10),
  priority: z.enum(['low', 'medium', 'high']).default('medium'),
  relatedMomentIndices: z.array(z.number().int().nonnegative()).default([]),
  updateExistingProposalId: z.string().min(1).optional(),
});

export const EvaluationOutputSchema = z.object({
  proposals: z.array(EvaluationProposalItemSchema).max(6).default([]),
});

export type EvaluationCompletionFn = (
  messages: ChatMessage[],
  tools: ToolDefinition[],
  tier: 'fast' | 'standard' | 'reasoning',
  meta?: CompletionMeta
) => Promise<string>;

export interface EvaluateRunResult {
  report: RunFrictionReport;
  createdProposals: ImprovementProposal[];
  updatedProposals?: ImprovementProposal[];
  skippedReason?: string;
}

const ROLES_TO_INSPECT: SddRole[] = [
  'business-developer',
  'architect',
  'developer',
  'tester',
  'reviewer',
  'deploy-manager',
];

async function buildAssetContext(workspaceRoot: string): Promise<string> {
  const [skills, roleEntries] = await Promise.all([
    discoverSkills(workspaceRoot).catch(() => []),
    Promise.all(
      ROLES_TO_INSPECT.map(async (role) => {
        const content = await readRoleMd(workspaceRoot, role).catch(() => '');
        const preview = content.trim().slice(0, 700);
        return `### Role: ${role}\n${preview || '(empty)'}`;
      })
    ),
  ]);

  const skillSection =
    skills.length > 0
      ? skills.map((s) => `- ${s.name}: ${s.description}`).join('\n')
      : '(ingen skills fundet)';

  return [
    '## Eksisterende Skills',
    skillSection,
    '',
    '## Eksisterende Agent-Roller (uddrag)',
    roleEntries.join('\n\n'),
  ].join('\n');
}

/**
 * Runs the read-only Post-Run Evaluation Agent on a collected RunFrictionReport.
 * Never modifies existing skills, prompts, or code; only creates ImprovementProposals
 * in the inbox store.
 */
export async function evaluateRunFriction(
  workspaceRoot: string,
  report: RunFrictionReport,
  generateCompletion: EvaluationCompletionFn
): Promise<EvaluateRunResult> {
  await saveFrictionReport(workspaceRoot, report);

  if (report.moments.length === 0) {
    return {
      report,
      createdProposals: [],
      skippedReason: 'Ingen friktion eller instruks-behov registreret i dette run.',
    };
  }

  const existingSkills = await discoverSkills(workspaceRoot).catch(() => []);
  const existingSkillNames = new Set(existingSkills.map((s) => s.name));
  const allExistingProposals = await listImprovementProposals(workspaceRoot).catch(() => []);
  const openProposals = allExistingProposals.filter(
    (p) => p.status === 'new' || p.status === 'accepted'
  );
  const openProposalsSection =
    openProposals.length > 0
      ? openProposals
          .slice(0, 25)
          .map(
            (p) =>
              `- id="${p.id}" | status=${p.status} | targetType=${p.targetType}${p.targetName ? ` | targetName=${p.targetName}` : ''} | priority=${p.priority}\n  title: ${p.title}\n  summary: ${p.summary}`
          )
          .join('\n')
      : '(none)';
  const assetContext = await buildAssetContext(workspaceRoot);

  const momentsText = report.moments
    .map(
      (m, idx) =>
        `[${idx}] (${m.kind} | stage=${m.stage}${m.role ? ` | role=${m.role}` : ''}) ${m.summary}\nEvidence:\n${m.evidence}`
    )
    .join('\n\n---\n\n');

  const systemPrompt = [
    'You are a dedicated Post-Run Evaluation Agent for a Salesforce SDD multi-agent harness.',
    'Your purpose is NOT to solve the user\'s original task, but to analyze where agents needed extra instructions, clarification, fixes, or retries — and produce concrete, actionable improvements:',
    '- **Skill improvement** (`targetType: "skill"`): For reusable Salesforce domain/technical conventions, metadata XML rules, Apex/LWC/Flow/SOQL patterns, or CLI/tool usage rules:',
    '  - Either a NEW skill (`targetType: "skill"`, `skillAction: "create"`, `targetName: "<kebab-case-name>"`)',
    '  - Or an ADDITION to an EXISTING skill from the Existing Skills list (`targetType: "skill"`, `skillAction: "update"`, `targetName: "<existing-skill-name>"`)',
    '- **Agent-Role prompt improvement** (`targetType: "agent-prompt"`): For role-specific workflow, planning, handover, scoping, or review behavior (e.g. Architect allowedFiles scoping, Tester handover verification, Reviewer criteria) where `targetName` is one of: `business-developer`, `architect`, `developer`, `tester`, `reviewer`, `deploy-manager`.',
    '',
    'CRITICAL RULES:',
    '1. NEVER auto-edit files — your proposals go into an inbox for manual approval. When accepted by the user, the harness will automatically apply `skill` proposals to `.agent/skills/<targetName>/SKILL.md` and `agent-prompt` proposals to `.agent/roles/<targetName>.md`.',
    '2. Choose `targetType: "skill"` for technical/Salesforce rules and `targetType: "agent-prompt"` for role-behavior/process rules. Always provide `targetName` (kebab-case skill name, or exact role name for `agent-prompt`).',
    '3. For `targetType: "skill"` with `skillAction: "create"`, `proposedChange` MUST be a complete, ready-to-save `SKILL.md` file starting with YAML frontmatter (`---\\nname: <targetName>\\ndescription: <concise description>\\n---`).',
    '4. For `targetType: "skill"` with `skillAction: "update"`, or for `targetType: "agent-prompt"`, `proposedChange` MUST be a clean, self-contained Markdown section (e.g. `## Learned Rule: ...`) ready to append to the existing file.',
    '5. GENERALIZE FOR REUSABILITY: Improvements apply to ALL future features and repositories. NEVER include feature-specific domain values (e.g., specific picklist values like "Gold" or "Standard"), specific ticket class/field/object/branch names from this run, or one-off business requirements in `title`, `summary`, or `proposedChange`. Always abstract the lesson into a general, reusable rule.',
    '6. If a friction moment is trivial, one-off, or has no generalizable lesson for future runs, omit it (return `"proposals": []` if none generalize cleanly) — do not create noise.',
    '7. DEDUPLICATE AGAINST OPEN PROPOSALS: Check `# Open Existing Proposals`. If an open proposal (`new` or `accepted`) already addresses the same problem, root cause, or target skill/role, DO NOT create a duplicate proposal. Instead, set `updateExistingProposalId` to that open proposal\'s exact `id` and provide the refined/merged `title`, `summary`, `problemDescription`, `proposedChange`, and `priority`.',
    '8. Respond ONLY with valid JSON matching: { "proposals": [ { "title", "summary", "targetType": "skill" | "agent-prompt", "skillAction"?: "create" | "update", "targetName", "stage", "problemDescription", "proposedChange", "priority", "relatedMomentIndices", "updateExistingProposalId"?: "<open-proposal-id>" } ] }.',
  ].join('\n');

  const userPrompt = [
    `# Run Metadata`,
    `- Run ID: ${report.runId}`,
    `- Flow Type: ${report.flowType}`,
    `- Run Status: ${report.runStatus}`,
    report.featureTitle ? `- Feature: ${report.featureTitle}` : '',
    '',
    `# Collected Friction Moments (${report.moments.length})`,
    momentsText,
    '',
    `# Open Existing Proposals (${openProposals.length})`,
    openProposalsSection,
    '',
    assetContext,
    '',
    'Return JSON with 0-5 well-reasoned skill proposals (create new skill or update existing skill).',
  ]
    .filter(Boolean)
    .join('\n');

  // Strictly pass empty tools array so the evaluation agent cannot mutate any files
  const raw = await generateCompletion(
    [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    [],
    'standard',
    { role: 'evaluation-agent', sessionKey: `eval-${report.runId}` }
  );

  const jsonCandidate = extractJsonString(raw);
  const parsed = EvaluationOutputSchema.parse(JSON.parse(jsonCandidate));

  if (parsed.proposals.length === 0) {
    return {
      report,
      createdProposals: [],
      skippedReason: 'Evaluerings-agenten vurderede at kørslen ikke krævede nye instruks-forslag.',
    };
  }

  const toSave = parsed.proposals.map((p) => {
    const matchedMoments = p.relatedMomentIndices
      .map((i) => report.moments[i])
      .filter((m): m is NonNullable<typeof m> => Boolean(m));
    const normalizedTargetName = p.targetName?.trim();
    const resolvedSkillAction =
      p.skillAction ??
      (normalizedTargetName && existingSkillNames.has(normalizedTargetName) ? 'update' : 'create');
    return {
      title: p.title,
      summary: p.summary,
      targetType: p.targetType || 'skill',
      targetName: normalizedTargetName,
      skillAction: resolvedSkillAction,
      source: {
        runId: report.runId,
        flowType: report.flowType,
        stage: p.stage ?? matchedMoments[0]?.stage,
        featureTitle: report.featureTitle,
      },
      problemDescription: p.problemDescription,
      proposedChange: p.proposedChange,
      frictionMoments: matchedMoments.length > 0 ? matchedMoments : report.moments,
      priority: p.priority,
      ...(p.updateExistingProposalId ? { updateExistingProposalId: p.updateExistingProposalId } : {}),
    };
  });

  const { created, updated } = await upsertImprovementProposals(workspaceRoot, toSave);
  return { report, createdProposals: created, updatedProposals: updated };
}
