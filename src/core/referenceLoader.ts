import * as fs from 'node:fs/promises';
import { resolveAgentFile } from './agentAssets';
import { ToolDefinition } from './hostAdapter';

export async function loadReferenceContent(workspaceRoot: string, referenceName: string): Promise<string> {
  if (!/^[a-z0-9-]+$/.test(referenceName)) {
    throw new Error(`Invalid reference name: "${referenceName}". Expected lowercase alphanumeric with hyphens.`);
  }
  const refPath = await resolveAgentFile(workspaceRoot, 'references', `${referenceName}.md`);
  return fs.readFile(refPath, 'utf-8');
}

/**
 * Embeds only `inlineReferences` directly into the prompt and indexes remaining
 * `referenceNames` so the agent can lazy-load them via `load_reference`.
 */
export async function loadRoleReferences(
  workspaceRoot: string,
  referenceNames: string[],
  inlineReferences?: string[]
): Promise<string> {
  if (referenceNames.length === 0) {
    return '';
  }

  const inlineSet = new Set(inlineReferences ?? referenceNames);
  const toEmbed = referenceNames.filter((name) => inlineSet.has(name));
  const lazyOnly = referenceNames.filter((name) => !inlineSet.has(name));

  const sections: string[] = [];
  if (toEmbed.length > 0) {
    const contents = await Promise.all(toEmbed.map((name) => loadReferenceContent(workspaceRoot, name)));
    sections.push(`## Reference Knowledge\n\n${contents.join('\n\n---\n\n')}`);
  }

  if (lazyOnly.length > 0) {
    sections.push(
      [
        '## Available Reference Documents (lazy-load via load_reference)',
        ...lazyOnly.map((name) => `- ${name}`),
      ].join('\n')
    );
  }

  return sections.join('\n\n');
}

/**
 * Creates a `load_reference` tool for lazy-loading reference documents on demand.
 */
export function createLoadReferenceTool(
  workspaceRoot: string,
  allowedReferences?: string[],
  onLoaded?: (referenceName: string) => void
): ToolDefinition {
  return {
    name: 'load_reference',
    description: 'Load a reference document by name (e.g., "shared-sandbox", "apex-standards", "architecture").',
    inputSchema: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description: 'Reference document name without .md extension.',
        },
      },
      required: ['name'],
    },
    execute: async (args: unknown) => {
      const { name } = (args ?? {}) as { name?: string };
      if (!name || typeof name !== 'string') {
        throw new Error('load_reference requires a string "name" argument.');
      }
      if (allowedReferences && allowedReferences.length > 0 && !allowedReferences.includes(name)) {
        throw new Error(
          `Reference "${name}" is not in the allowed references for this role (${allowedReferences.join(', ')}).`
        );
      }
      const content = await loadReferenceContent(workspaceRoot, name);
      onLoaded?.(name);
      return { name, content };
    },
  };
}
