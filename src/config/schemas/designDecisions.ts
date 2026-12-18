import { z } from 'zod';

export const OpenQuestionSchema = z.object({
  id: z.string().min(1),
  question: z.string().min(5),
  context: z.string().optional(),
  recommendedAnswer: z.string().min(1),
  selectedAnswer: z.string().optional(),
});

export const DesignDecisionSchema = z.object({
  id: z.string().min(1),
  topic: z.string().min(2),
  decision: z.string().min(5),
  rationale: z.string().optional(),
  binding: z.boolean().default(true),
});

export type OpenQuestion = z.infer<typeof OpenQuestionSchema>;
export type DesignDecision = z.infer<typeof DesignDecisionSchema>;

/**
 * Formats binding design decisions and resolved open questions into a prompt block
 * for Developer, Tester, and Reviewer agents.
 */
export function formatDesignDecisionsSection(
  briefDecisions?: DesignDecision[],
  planDecisions?: DesignDecision[],
  openQuestions?: OpenQuestion[]
): string {
  const decisions = [...(briefDecisions ?? []), ...(planDecisions ?? [])].filter((d) => d.binding !== false);
  const answered = (openQuestions ?? []).filter((q) => Boolean(q.selectedAnswer || q.recommendedAnswer));

  const lines: string[] = [];
  if (decisions.length > 0) {
    lines.push('## Binding Design Decisions (MUST follow)');
    for (const d of decisions) {
      const rat = d.rationale ? ` (Rationale: ${d.rationale})` : '';
      lines.push(`- [${d.id}] **${d.topic}**: ${d.decision}${rat}`);
    }
  }

  if (answered.length > 0) {
    if (lines.length > 0) lines.push('');
    lines.push('## Resolved Open Questions');
    for (const q of answered) {
      const ans = q.selectedAnswer ?? q.recommendedAnswer;
      lines.push(`- [${q.id}] ${q.question} -> **Answer**: ${ans}`);
    }
  }

  return lines.join('\n');
}
