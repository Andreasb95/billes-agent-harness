import { z } from 'zod';

export const ReviewIssueSchema = z.object({
  severity: z.enum(['critical', 'major', 'minor']),
  ownerRole: z.enum(['developer', 'tester']),
  packageId: z.string().optional(),
  filePath: z.string().min(1),
  description: z.string().min(5),
  recommendation: z.string().min(5),
});

export const ReviewVerdictSchema = z
  .object({
    approved: z.boolean(),
    simplicityAssessment: z.string().min(5),
    securityAndBulkificationAssessment: z.string().min(5),
    testAndMockingAssessment: z.string().min(5),
    summary: z.string().min(10),
    issues: z.array(ReviewIssueSchema).default([]),
  })
  .superRefine((verdict, ctx) => {
    const hasBlockingIssue = verdict.issues.some((i) => i.severity === 'critical' || i.severity === 'major');
    if (verdict.approved && hasBlockingIssue) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'ReviewVerdict cannot set approved=true when critical or major issues exist.',
        path: ['approved'],
      });
    }
  });

export type ReviewIssue = z.infer<typeof ReviewIssueSchema>;
export type ReviewVerdict = z.infer<typeof ReviewVerdictSchema>;
