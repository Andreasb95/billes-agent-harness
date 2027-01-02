import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { z } from 'zod';
import { DEFAULT_SELF_HEALING_CONFIG, loadHarnessConfig } from '../config/schemas/qualityConfig';
import type { ChatMessage, CompletionMeta } from '../core/hostAdapter';
import type { CopilotCliCompletionFn } from '../providers/copilotCliProvider';
import { createUnifiedLlmProvider } from '../providers/providerFactory';
import { extractJsonString } from '../utils/jsonExtractor';
import { toSchemaJson } from '../utils/processRunner';
import type { FailureSignature, HealingProposal, SelfHealingConfig } from './types';

const ProposalOutputSchema = z.object({
  applicable: z.boolean(),
  targetFile: z.string().optional(),
  rationale: z.string().optional(),
  unifiedDiff: z.string().optional(),
});

export interface GenerateProposalOptions {
  repoRoot: string;
  config?: SelfHealingConfig;
  completionFn?: CopilotCliCompletionFn;
  modelOverride?: string;
}

async function collectAllowlistedFiles(repoRoot: string, prefixes: string[]): Promise<string[]> {
  const results: string[] = [];
  async function walk(dir: string): Promise<void> {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile() && /\.(md|txt)$/i.test(entry.name)) {
        results.push(path.relative(repoRoot, full).replace(/\\/g, '/'));
      }
    }
  }

  for (const prefix of prefixes) {
    const clean = prefix.replace(/\\/g, '/').replace(/\/+$/, '');
    await walk(path.join(repoRoot, clean));
  }
  return results.sort();
}

function scoreFileRelevance(relPath: string, signature: FailureSignature): number {
  const haystack = `${signature.code} ${signature.sampleMessages.join(' ')} ${signature.affectedFiles.join(' ')}`.toLowerCase();
  const tokens = relPath
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3 && t !== 'agent' && t !== 'skills' && t !== 'rules' && t !== 'skill');
  let score = 0;
  for (const tok of tokens) {
    if (haystack.includes(tok)) score += 2;
  }
  if (relPath.endsWith('SKILL.md')) score += 1;
  return score;
}

/**
 * Uses the repo's LLM client with Structured Outputs JSON Schema to propose a minimal
 * unified diff against an allowlisted `.agent/skills/` or `.agent/rules/` file, or `null`
 * if no rule/skill fix applies.
 */
export async function generateProposal(
  signature: FailureSignature,
  options: GenerateProposalOptions
): Promise<HealingProposal | null> {
  const harnessCfg = await loadHarnessConfig(options.repoRoot).catch(() => undefined);
  const config: SelfHealingConfig =
    options.config ?? harnessCfg?.selfHealing ?? { ...DEFAULT_SELF_HEALING_CONFIG };

  const allowlistedFiles = await collectAllowlistedFiles(options.repoRoot, config.mutablePathPrefixes);
  if (allowlistedFiles.length === 0) {
    return null;
  }

  const rankedFiles = [...allowlistedFiles]
    .sort((a, b) => scoreFileRelevance(b, signature) - scoreFileRelevance(a, signature))
    .slice(0, 6);

  const fileSnippets = await Promise.all(
    rankedFiles.map(async (relPath) => {
      const content = await fs.readFile(path.join(options.repoRoot, relPath), 'utf-8').catch(() => '');
      const capped = content.length > 6000 ? `${content.slice(0, 6000)}\n... [truncated]` : content;
      return `### FILE: ${relPath}\n\`\`\`markdown\n${capped}\n\`\`\``;
    })
  );

  const ownedProvider = options.completionFn
    ? undefined
    : createUnifiedLlmProvider({
        provider: harnessCfg?.provider ?? 'copilot',
        modelOverride: options.modelOverride ?? harnessCfg?.models?.reasoning ?? harnessCfg?.models?.standard,
      });
  const completionFn = options.completionFn ?? ownedProvider!;

  const messages: ChatMessage[] = [
    {
      role: 'system',
      content: [
        'You are the Self-Healing Proposer for billes-agent-harness.',
        'Your ONLY permitted action is proposing a minimal unified diff to an existing allowlisted file under:',
        config.mutablePathPrefixes.map((p) => `- ${p}`).join('\n'),
        'HARD INVARIANT: NEVER propose edits to src/, test/, .harness/, config files, or evaluators.',
        'If the recurring failure cannot be mitigated by updating a skill or rule markdown file, set applicable=false.',
        'When applicable=true, return a valid unified diff (with `--- a/<path>` and `+++ b/<path>` headers) targeting a single allowlisted file.',
      ].join('\n'),
    },
    {
      role: 'user',
      content: [
        '## Recurring Failure Signature',
        JSON.stringify(signature, null, 2),
        '',
        '## Candidate Allowlisted Files (read-only)',
        fileSnippets.join('\n\n'),
      ].join('\n'),
    },
  ];

  const meta: CompletionMeta = {
    role: 'self-healing-proposer',
    workspaceRoot: options.repoRoot,
    responseSchema: {
      name: 'HealingProposalOutput',
      schema: toSchemaJson(ProposalOutputSchema),
      zodSchema: ProposalOutputSchema,
    },
  };

  let raw: string;
  try {
    raw = await completionFn(messages, [], 'reasoning', meta);
  } finally {
    if (ownedProvider) {
      await ownedProvider.dispose?.().catch(() => {});
    }
  }
  const parsedJson = JSON.parse(extractJsonString(raw));
  const validated = ProposalOutputSchema.parse(parsedJson);

  if (!validated.applicable || !validated.targetFile || !validated.unifiedDiff || !validated.rationale) {
    return null;
  }

  const createdAt = new Date().toISOString();
  const expiresAt = config.proposalTtlDays
    ? new Date(Date.now() + config.proposalTtlDays * 86_400_000).toISOString()
    : undefined;
  const shortHash = crypto
    .createHash('sha256')
    .update(`${signature.signatureHash}:${validated.targetFile}:${createdAt}`)
    .digest('hex')
    .slice(0, 12);

  return {
    proposalId: `prop-${shortHash}`,
    signatureHash: signature.signatureHash,
    targetFile: validated.targetFile.replace(/\\/g, '/').replace(/^\/+/, ''),
    rationale: validated.rationale.trim(),
    unifiedDiff: validated.unifiedDiff,
    createdAt,
    ...(expiresAt ? { expiresAt } : {}),
  };
}
