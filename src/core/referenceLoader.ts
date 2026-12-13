import * as fs from 'node:fs/promises';
import { resolveAgentFile } from './agentAssets';

export async function loadReferenceContent(workspaceRoot: string, referenceName: string): Promise<string> {
  if (!/^[a-z0-9-]+$/.test(referenceName)) {
    throw new Error(`Invalid reference name: "${referenceName}". Expected lowercase alphanumeric with hyphens.`);
  }
  const refPath = await resolveAgentFile(workspaceRoot, 'references', `${referenceName}.md`);
  return fs.readFile(refPath, 'utf-8');
}

export async function loadRoleReferences(workspaceRoot: string, referenceNames: string[]): Promise<string> {
  if (referenceNames.length === 0) return '';
  const contents = await Promise.all(
    referenceNames.map((name) => loadReferenceContent(workspaceRoot, name))
  );
  return `## Reference Knowledge\n\n${contents.join('\n\n---\n\n')}`;
}
