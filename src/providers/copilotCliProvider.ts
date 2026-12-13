import { CopilotClient, approveAll } from '@github/copilot-sdk';
import { ChatMessage, ToolDefinition } from '../core/hostAdapter';

export function createCopilotCliProvider() {
  const client = new CopilotClient();

  return async function generateCompletion(
    messages: ChatMessage[],
    tools: ToolDefinition[],
    tier: 'fast' | 'standard' | 'reasoning'
  ): Promise<string> {
    const modelMap = {
      fast: 'gpt-4o-mini',
      standard: 'claude-sonnet-4.6',
      reasoning: 'claude-opus-4.6',
    };

    const session = await client.createSession({
      model: modelMap[tier],
      onPermissionRequest: approveAll,
      tools: tools.map((t) => ({
        name: t.name,
        description: t.description,
        parameters: t.inputSchema,
        handler: async (args: unknown) => t.execute(args),
      })),
    });

    try {
      const prompt = messages.map((m) => `[${m.role.toUpperCase()}]\n${m.content}`).join('\n\n');
      const result = await session.sendAndWait({ prompt }, 180_000);
      return result?.data.content ?? '';
    } finally {
      await session.disconnect();
    }
  };
}
