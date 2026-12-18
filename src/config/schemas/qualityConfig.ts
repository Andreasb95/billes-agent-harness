import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { z } from 'zod';

const ToolIdSchema = z
  .string()
  .regex(/^[a-z0-9-]+$/, 'Tool ID must contain only lowercase letters, digits, and hyphens');

const BaseToolFields = {
  id: ToolIdSchema,
  name: z.string().min(2),
  enabled: z.boolean().default(true),
  autoRunBeforeReview: z.boolean().default(true),
  timeoutMs: z.number().int().min(5000).max(600_000).default(120_000),
};

export const SonarQubeToolConfigSchema = z.object({
  ...BaseToolFields,
  preset: z.literal('sonarqube'),
  mode: z.enum(['api', 'scanner']).default('api'),
  hostUrl: z.string().url(),
  projectKey: z.string().min(1),
  organization: z.string().min(1).optional(),
  tokenEnvVar: z
    .string()
    .regex(/^[A-Z0-9_]+$/, 'tokenEnvVar must be an uppercase environment variable name')
    .default('SONAR_TOKEN'),
  onePasswordRef: z
    .string()
    .regex(
      /^op:\/\/[a-zA-Z0-9._ -]+\/[a-zA-Z0-9._ -]+(\/[a-zA-Z0-9._ -]+)+$/,
      'onePasswordRef must be a valid op://vault/item/field secret reference'
    )
    .optional(),
  sources: z.string().min(1).default('force-app'),
});

export const SfCodeAnalyzerToolConfigSchema = z.object({
  ...BaseToolFields,
  preset: z.literal('sf-code-analyzer'),
  ruleSelector: z.string().min(1).default('Recommended'),
  severityThreshold: z.number().int().min(1).max(5).default(3),
  timeoutMs: z.number().int().min(5000).max(600_000).default(180_000),
});

export const PmdToolConfigSchema = z.object({
  ...BaseToolFields,
  preset: z.literal('pmd'),
  ruleset: z.string().min(1),
  command: z.string().min(1).default('pmd'),
});

export const EslintToolConfigSchema = z.object({
  ...BaseToolFields,
  preset: z.literal('eslint'),
  command: z.string().min(1).default('npx'),
  extraArgs: z.array(z.string()).default([]),
});

export const CustomQualityToolConfigSchema = z.object({
  ...BaseToolFields,
  preset: z.literal('custom'),
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
  workingDir: z
    .string()
    .refine((d) => !d.includes('..') && !path.isAbsolute(d), 'workingDir must be workspace-relative without ".."')
    .optional(),
});

export const QualityToolConfigSchema = z.discriminatedUnion('preset', [
  SonarQubeToolConfigSchema,
  SfCodeAnalyzerToolConfigSchema,
  PmdToolConfigSchema,
  EslintToolConfigSchema,
  CustomQualityToolConfigSchema,
]);

export const RetryLimitsSchema = z.object({
  jsonSchemaAttempts: z.number().int().min(1).max(10).default(3),
  devTestCycles: z.number().int().min(1).max(10).default(3),
  reviewRounds: z.number().int().min(1).max(5).default(2),
  reviewRepairCycles: z.number().int().min(1).max(10).default(2),
});

export const DEFAULT_RETRY_LIMITS = {
  jsonSchemaAttempts: 3,
  devTestCycles: 3,
  reviewRounds: 2,
  reviewRepairCycles: 2,
} as const;

export const BudgetsConfigSchema = z.object({
  maxToolCallsPerAgent: z.number().int().min(1).max(1000).default(40),
  maxCreditsPerRun: z.number().min(0).optional(),
  maxTokensPerRun: z.number().int().min(0).optional(),
  maxAgentTurns: z.number().int().min(1).max(200).default(25),
});

export const DEFAULT_BUDGETS = {
  maxToolCallsPerAgent: 40,
  maxAgentTurns: 25,
} as const;

export const LlmProviderNameSchema = z.enum(['copilot', 'anthropic', 'openai', 'gemini']);

export const TierModelsConfigSchema = z.object({
  fast: z.string().min(1).optional(),
  standard: z.string().min(1).optional(),
  reasoning: z.string().min(1).optional(),
});

export const ValidationConfigSchema = z.object({
  minApexCoveragePct: z.number().int().min(0).max(100).default(75),
  enforceLwcJest: z.boolean().default(true),
  enforceLocalMetadataPreflight: z.boolean().default(true),
});

export const DEFAULT_VALIDATION_CONFIG = {
  minApexCoveragePct: 75,
  enforceLwcJest: true,
  enforceLocalMetadataPreflight: true,
} as const;

export const HarnessConfigSchema = z
  .object({
    provider: LlmProviderNameSchema.default('copilot'),
    retries: RetryLimitsSchema.default({ ...DEFAULT_RETRY_LIMITS }),
    budgets: BudgetsConfigSchema.default({ ...DEFAULT_BUDGETS }),
    models: TierModelsConfigSchema.optional(),
    validation: ValidationConfigSchema.default({ ...DEFAULT_VALIDATION_CONFIG }),
    reviewer: z
      .object({
        qualityTools: z.array(QualityToolConfigSchema).default([]),
      })
      .default({ qualityTools: [] }),
  })
  .superRefine((config, ctx) => {
    const seenIds = new Set<string>();
    for (const tool of config.reviewer.qualityTools) {
      if (seenIds.has(tool.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Duplicate quality tool ID "${tool.id}" in reviewer.qualityTools.`,
          path: ['reviewer', 'qualityTools'],
        });
      }
      seenIds.add(tool.id);
    }
  });

export type SonarQubeToolConfig = z.infer<typeof SonarQubeToolConfigSchema>;
export type SfCodeAnalyzerToolConfig = z.infer<typeof SfCodeAnalyzerToolConfigSchema>;
export type PmdToolConfig = z.infer<typeof PmdToolConfigSchema>;
export type EslintToolConfig = z.infer<typeof EslintToolConfigSchema>;
export type CustomQualityToolConfig = z.infer<typeof CustomQualityToolConfigSchema>;
export type QualityToolConfig = z.infer<typeof QualityToolConfigSchema>;
export type RetryLimits = z.infer<typeof RetryLimitsSchema>;
export type BudgetsConfig = z.infer<typeof BudgetsConfigSchema>;
export type LlmProviderName = z.infer<typeof LlmProviderNameSchema>;
export type TierModelsConfig = z.infer<typeof TierModelsConfigSchema>;
export type ValidationConfig = z.infer<typeof ValidationConfigSchema>;
export type HarnessConfig = z.infer<typeof HarnessConfigSchema>;

export const CONFIG_FILE_NAME = 'sf-sdd.config.json';

export async function loadHarnessConfig(workspaceRoot: string): Promise<HarnessConfig> {
  const configPath = path.join(workspaceRoot, CONFIG_FILE_NAME);
  let raw: string;
  try {
    raw = await fs.readFile(configPath, 'utf-8');
  } catch (err: unknown) {
    const nodeErr = err as { code?: string };
    if (nodeErr.code === 'ENOENT') {
      return {
        provider: 'copilot',
        retries: { ...DEFAULT_RETRY_LIMITS },
        budgets: { ...DEFAULT_BUDGETS },
        validation: { ...DEFAULT_VALIDATION_CONFIG },
        reviewer: { qualityTools: [] },
      };
    }
    throw err;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Invalid JSON';
    throw new Error(`Failed to parse ${CONFIG_FILE_NAME}: ${msg}`);
  }

  const validated = HarnessConfigSchema.safeParse(parsed);
  if (!validated.success) {
    const details = validated.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid ${CONFIG_FILE_NAME}: ${details}`);
  }

  return validated.data;
}

export function getDefaultHarnessConfig(): HarnessConfig {
  return {
    provider: 'copilot',
    retries: { ...DEFAULT_RETRY_LIMITS },
    budgets: { ...DEFAULT_BUDGETS },
    validation: { ...DEFAULT_VALIDATION_CONFIG },
    reviewer: {
      qualityTools: [
        {
          id: 'sf-code-analyzer',
          name: 'Salesforce Code Analyzer',
          preset: 'sf-code-analyzer',
          enabled: true,
          autoRunBeforeReview: true,
          timeoutMs: 180_000,
          ruleSelector: 'Recommended',
          severityThreshold: 3,
        },
      ],
    },
  };
}

export async function saveHarnessConfig(workspaceRoot: string, rawConfig: unknown): Promise<HarnessConfig> {
  const validated = HarnessConfigSchema.safeParse(rawConfig);
  if (!validated.success) {
    const details = validated.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid ${CONFIG_FILE_NAME}: ${details}`);
  }
  const configPath = path.join(workspaceRoot, CONFIG_FILE_NAME);
  await fs.writeFile(configPath, JSON.stringify(validated.data, null, 2) + '\n', 'utf-8');
  return validated.data;
}
