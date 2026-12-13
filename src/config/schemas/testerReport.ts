import { z } from 'zod';

export const TesterDefectSchema = z.object({
  targetPackageId: z.string().optional(),
  filePath: z.string().min(1),
  testName: z.string().optional(),
  reason: z.string().min(5),
});

export const TesterReportSchema = z.object({
  packageId: z.string().min(1),
  passed: z.boolean(),
  mockingPatternUsed: z.string().min(3),
  testClassesCreatedOrUpdated: z.array(z.string()).default([]),
  cliValidationExecuted: z.boolean(),
  testsSummary: z.string().min(5),
  defectsForDeveloper: z.array(TesterDefectSchema).default([]),
});

export type TesterDefect = z.infer<typeof TesterDefectSchema>;
export type TesterReport = z.infer<typeof TesterReportSchema>;
