import { CopilotClient, ModelInfo, approveAll } from '@github/copilot-sdk';
import { ChatMessage, CompletionMeta, ToolDefinition } from '../core/hostAdapter';

export interface ModelSelectionEvent {
  tier: 'fast' | 'standard' | 'reasoning';
  model: string;
  meta?: CompletionMeta;
}

export interface CopilotCliProviderOptions {
  modelOverride?: string;
  onModelSelected?: (event: ModelSelectionEvent) => void;
}

const TIER_PREFERENCES: Record<'fast' | 'standard' | 'reasoning', string[]> = {
  fast: ['gpt-4o-mini', 'gpt-4.1-mini', 'claude-haiku-4.5', 'gpt-4o', 'gpt-4.1'],
  standard: ['claude-sonnet-4.5', 'claude-sonnet-4', 'gpt-4.1', 'gpt-4o', 'claude-sonnet-4.6'],
  reasoning: [
    'claude-sonnet-4.5',
    'claude-sonnet-4',
    'claude-opus-4.5',
    'claude-opus-4.6',
    'o3',
    'o4-mini',
    'gpt-4.1',
    'gpt-4o',
  ],
};

function pickModelFromList(
  models: ModelInfo[],
  tier: 'fast' | 'standard' | 'reasoning'
): string | undefined {
  const enabled = models.filter((m) => m.policy?.state !== 'disabled');
  const pool = enabled.length > 0 ? enabled : models;
  if (pool.length === 0) return undefined;

  const availableIds = new Set(pool.map((m) => m.id));
  for (const candidate of TIER_PREFERENCES[tier]) {
    if (availableIds.has(candidate)) {
      return candidate;
    }
  }
  return pool[0].id;
}

export interface CopilotCliCompletionFn {
  (
    messages: ChatMessage[],
    tools: ToolDefinition[],
    tier: 'fast' | 'standard' | 'reasoning',
    meta?: CompletionMeta
  ): Promise<string>;
  dispose: () => Promise<void>;
}

export function createCopilotCliProvider(options?: CopilotCliProviderOptions): CopilotCliCompletionFn {
  const client = new CopilotClient();
  let startPromise: Promise<void> | undefined;
  let cachedModels: ModelInfo[] | undefined;

  async function ensureStartedAndListModels(): Promise<ModelInfo[]> {
    if (!startPromise) {
      startPromise = client.start();
    }
    await startPromise;
    if (!cachedModels) {
      try {
        cachedModels = await client.listModels();
      } catch {
        cachedModels = [];
      }
    }
    return cachedModels;
  }

  async function resolveModel(tier: 'fast' | 'standard' | 'reasoning'): Promise<string | undefined> {
    const perTier = process.env[`SF_SDD_MODEL_${tier.toUpperCase()}`];
    if (perTier?.trim()) {
      return perTier.trim();
    }

    if (tier !== 'fast') {
      const explicit = options?.modelOverride || process.env.SF_SDD_MODEL || process.env.COPILOT_MODEL;
      if (explicit?.trim()) {
        return explicit.trim();
      }
    }

    const models = await ensureStartedAndListModels();
    return pickModelFromList(models, tier);
  }

  const generateCompletion: CopilotCliCompletionFn = async function generateCompletion(
    messages: ChatMessage[],
    tools: ToolDefinition[],
    tier: 'fast' | 'standard' | 'reasoning',
    meta?: CompletionMeta
  ): Promise<string> {
    const chosenModel = await resolveModel(tier);
    options?.onModelSelected?.({
      tier,
      model: chosenModel ?? 'default',
      meta,
    });
    const prompt = messages.map((m) => `[${m.role.toUpperCase()}]\n${m.content}`).join('\n\n');

    const runWithModel = async (modelId?: string): Promise<string> => {
      let session;
      try {
        session = await client.createSession({
          ...(modelId ? { model: modelId } : {}),
          onPermissionRequest: approveAll,
          tools: tools.map((t) => ({
            name: t.name,
            description: t.description,
            parameters: t.inputSchema,
            handler: async (args: unknown) => t.execute(args),
          })),
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('Could not resolve @github/copilot-sdk-')) {
          throw new Error(
            `${msg}\n\nNote: If you ran dist/cli.js from inside an installed VS Code .vsix directory (which omits node_modules), run the CLI from your Salesforce DX project using the repo's dist/cli.js (where node_modules/@github/copilot-sdk-* is installed), or run "npm install" in the harness directory.`
          );
        }
        throw err;
      }

      try {
        const result = await session.sendAndWait({ prompt }, 180_000);
        return result?.data.content ?? '';
      } finally {
        await session.disconnect();
      }
    };

    try {
      return await runWithModel(chosenModel);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      if (chosenModel && /Model .* is not available/i.test(msg)) {
        // Retry once letting Copilot CLI select its default available model
        return await runWithModel(undefined);
      }
      throw err;
    }
  };

  generateCompletion.dispose = async () => {
    if (!startPromise) return;
    try {
      const result = await Promise.race([
        client.stop().then(() => 'stopped' as const),
        new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), 3000).unref()),
      ]);
      if (result === 'timeout') {
        await client.forceStop().catch(() => {});
      }
    } catch {
      await client.forceStop().catch(() => {});
    }
  };

  return generateCompletion;
}
