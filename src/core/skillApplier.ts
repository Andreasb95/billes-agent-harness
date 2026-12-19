import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { getAgentSearchDirs } from './agentAssets';
import { ImprovementProposal } from './improvementStore';

export interface ApplySkillResult {
  skillName: string;
  actionApplied: 'created' | 'updated';
  filePath: string;
  relativePath: string;
}

/**
 * Normalizes a skill folder name or title into a safe kebab-case directory name.
 */
export function normalizeSkillName(rawName: string): string {
  const base = path.basename(String(rawName || '').trim());
  const slug = base
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'learned-skill';
}

function buildNewSkillContent(skillName: string, proposal: ImprovementProposal): string {
  const body = (proposal.proposedChange || '').trim();
  if (body.startsWith('---')) {
    return `${body}\n`;
  }
  const safeDesc = (proposal.summary || proposal.title || 'Learned Salesforce skill')
    .replace(/\r?\n+/g, ' ')
    .replace(/"/g, '\\"')
    .trim();
  return [
    '---',
    `name: ${skillName}`,
    `description: "${safeDesc}"`,
    '---',
    '',
    `# ${proposal.title || skillName}`,
    '',
    body,
    '',
  ].join('\n');
}

async function readIfExists(filePath: string): Promise<string | undefined> {
  try {
    return await fs.readFile(filePath, 'utf-8');
  } catch {
    return undefined;
  }
}

/**
 * Creates a new skill or appends an addition to an existing skill under
 * `<workspaceRoot>/.agent/skills/<skillName>/SKILL.md` when a proposal is accepted.
 */
export async function applySkillProposal(
  workspaceRoot: string,
  proposal: ImprovementProposal
): Promise<ApplySkillResult> {
  const skillName = normalizeSkillName(proposal.targetName || proposal.title);
  const searchDirs = getAgentSearchDirs(workspaceRoot, 'skills');
  const workspaceSkillsDir = searchDirs[0];
  const targetSkillDir = path.join(workspaceSkillsDir, skillName);
  const targetSkillFile = path.join(targetSkillDir, 'SKILL.md');

  let existingContent: string | undefined;
  for (const dir of searchDirs) {
    existingContent = await readIfExists(path.join(dir, skillName, 'SKILL.md'));
    if (existingContent !== undefined) break;
  }

  const shouldUpdate =
    existingContent !== undefined &&
    (proposal.skillAction === 'update' || proposal.skillAction === undefined);

  await fs.mkdir(targetSkillDir, { recursive: true });

  if (shouldUpdate && existingContent !== undefined) {
    const addition = (proposal.proposedChange || '').trim();
    const alreadyPresent = addition.length > 0 && existingContent.includes(addition);
    const nextContent = alreadyPresent
      ? existingContent
      : `${existingContent.trimEnd()}\n\n${addition}\n`;
    await fs.writeFile(targetSkillFile, nextContent, 'utf-8');
    return {
      skillName,
      actionApplied: 'updated',
      filePath: targetSkillFile,
      relativePath: path.relative(workspaceRoot, targetSkillFile).replace(/\\/g, '/'),
    };
  }

  const content = buildNewSkillContent(skillName, proposal);
  await fs.writeFile(targetSkillFile, content, 'utf-8');
  return {
    skillName,
    actionApplied: 'created',
    filePath: targetSkillFile,
    relativePath: path.relative(workspaceRoot, targetSkillFile).replace(/\\/g, '/'),
  };
}
