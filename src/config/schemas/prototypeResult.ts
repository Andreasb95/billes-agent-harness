import { z } from 'zod';

export const PrototypeIterationResultSchema = z.object({
  title: z.string().min(3),
  summary: z.string().min(10),
  filesChanged: z.array(z.string().min(1)).default([]),
  howToTest: z.string().min(5),
  validationNotes: z.string().default(''),
  nextIdeas: z.array(z.string().min(3)).default([]),
});

export type PrototypeIterationResult = z.infer<typeof PrototypeIterationResultSchema>;
