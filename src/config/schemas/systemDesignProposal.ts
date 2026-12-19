import { z } from 'zod';
import { OpenQuestionSchema } from './designDecisions';

export const DataModelChangeSchema = z.object({
  objectName: z.string().min(1),
  changeType: z.enum(['new-object', 'new-field', 'modify', 'relationship', 'none']),
  details: z.string().min(5),
});

export const InterfaceSpecSchema = z.object({
  name: z.string().min(1),
  pattern: z.string().min(2),
  direction: z.enum(['inbound', 'outbound', 'internal', 'bidirectional']),
  details: z.string().min(5),
});

export const ArchitectureTradeOffSchema = z.object({
  option: z.string().min(2),
  pros: z.array(z.string().min(2)).min(1),
  cons: z.array(z.string().min(2)).min(1),
  recommendation: z.string().min(5),
});

export const SystemDesignProposalSchema = z.object({
  title: z.string().min(3),
  problemStatement: z.string().min(10),
  recommendedApproach: z.string().min(15),
  dataModelChanges: z.array(DataModelChangeSchema).default([]),
  interfacesAndIntegration: z.array(InterfaceSpecSchema).default([]),
  tradeOffs: z.array(ArchitectureTradeOffSchema).min(1),
  risksAndGovernorLimits: z.array(z.string().min(5)).min(1),
  openQuestions: z.array(OpenQuestionSchema).default([]),
  nextStepSuggestion: z.string().min(5),
});

export type SystemDesignProposal = z.infer<typeof SystemDesignProposalSchema>;
