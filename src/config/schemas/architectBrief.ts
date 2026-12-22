import { z } from 'zod';
import { DesignDecisionSchema, OpenQuestionSchema } from './designDecisions';

export const SalesforceDomainSchema = z.enum([
  'apex',
  'trigger',
  'flow',
  'lwc',
  'permissions',
  'data-model',
  'integration',
  'agentforce',
]);

export const ArchitectBriefSchema = z.object({
  featureTitle: z.string().min(3),
  businessSummary: z.string().min(10),
  userStory: z.string().min(10),
  acceptanceCriteria: z.array(z.string().min(5)).min(1),
  functionalRequirements: z.array(z.string().min(5)).min(1),
  nonFunctionalRequirements: z.array(z.string()).default([]),
  affectedDomains: z.array(SalesforceDomainSchema).min(1),
  edgeCases: z.array(z.string()).default([]),
  assumptions: z.array(z.string()).default([]),
  openQuestions: z.array(OpenQuestionSchema).default([]),
  designDecisions: z.array(DesignDecisionSchema).default([]),
  architectPrompt: z.string().min(20),
});

export type ArchitectBrief = z.infer<typeof ArchitectBriefSchema>;
