import { z } from 'zod';
import { SddRole } from '../config/agentPolicies';
import { extractJsonString } from '../utils/jsonExtractor';
import { ChatMessage, CompletionMeta, ToolDefinition } from './hostAdapter';
import {
  ImprovementProposal,
  RunFrictionReport,
  addImprovementProposals,
  saveFrictionReport,
} from './improvementStore';
import { discoverSkills } from './skillLoader';
import { readRoleMd } from './stages/pipelineHelpers';

export const EvaluationProposalItemSchema = z.object({
  title: z.string().min(4),
  summary: z.string().min(10),
  targetType: z.enum(['skill', 'agent-prompt', 'guardrail', 'workflow']),
  targetName: z.string().optional(),
  stage: z.string().optional(),
  problemDescription: z.string().min(10),
  proposedChange: z.string().min(10),
  priority: z.enum(['low', 'medium', 'high']).default('medium'),
  relatedMomentIndices: z.array(z.number().int().nonnegative()).default([]),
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

  const assetContext = await buildAssetContext(workspaceRoot);

  const momentsText = report.moments
    .map(
      (m, idx) =>
        `[${idx}] (${m.kind} | stage=${m.stage}${m.role ? ` | role=${m.role}` : ''}) ${m.summary}\nEvidence:\n${m.evidence}`
    )
    .join('\n\n---\n\n');

  const systemPrompt = [
    'Du er en dedikeret Post-Run Evaluerings-agent for et Salesforce SDD multi-agent harness.',
    'Dit formål er IKKE at løse brugerens oprindelige opgave, men at analysere hvor agenterne havde brug for ekstra instrukser, afklaring, rettelser eller gentagne forsøg — og udarbejde konkrete, handlingsbare forbedringsforslag til:',
    '- Nye eller opdaterede skills (`skill`)',
    '- Præcisering af agent-prompts / roller / instrukser (`agent-prompt`)',
    '- Bedre guardrails / tjeklister / validering (`guardrail`)',
    '- Workflow- eller stage-forbedringer (`workflow`)',
    '',
    'VIGTIGE REGLER:',
    '1. Du må ALDRIG foreslå automatisk redigering — dine forslag lægges i en indbakke til manuel godkendelse.',
    '2. Skriv konkrete forslag (`proposedChange`), gerne som færdig tekst, regel eller diff-lignende blok klar til kopiering ind i en skill- eller role-fil.',
    '3. Hvis et friktionsmoment er trivielt eller engangs-specifikt, så lad være med at oprette støj-forslag.',
    '4. Svar UDELUKKENDE med valid JSON der matcher schemaet: { "proposals": [ { "title", "summary", "targetType", "targetName", "stage", "problemDescription", "proposedChange", "priority", "relatedMomentIndices" } ] }.',
  ].join('\n');

  const userPrompt = [
    `# Run Metadata`,
    `- Run ID: ${report.runId}`,
    `- Flow Type: ${report.flowType}`,
    `- Run Status: ${report.runStatus}`,
    report.featureTitle ? `- Feature: ${report.featureTitle}` : '',
    '',
    `# Opsamlede friktions-øjelikke (${report.moments.length})`,
    momentsText,
    '',
    assetContext,
    '',
    'Returnér JSON med 0-5 velbegrundede forbedringsforslag på dansk (kode/tekniske termer på engelsk).',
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

  const before = Date.now();
  const toSave = parsed.proposals.map((p) => {
    const matchedMoments = p.relatedMomentIndices
      .map((i) => report.moments[i])
      .filter((m): m is NonNullable<typeof m> => Boolean(m));
    return {
      title: p.title,
      summary: p.summary,
      targetType: p.targetType,
      targetName: p.targetName,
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
    };
  });

  const allProposals = await addImprovementProposals(workspaceRoot, toSave);
  const createdProposals = allProposals.filter(
    (p) => new Date(p.createdAt).getTime() >= before - 1000
  );

  return { report, createdProposals };
}
