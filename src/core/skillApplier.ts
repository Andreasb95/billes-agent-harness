import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { getAgentSearchDirs, getWritableAgentRoot, resolveAgentFile } from './agentAssets';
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
 * the harness's own `.agent/skills/<skillName>/SKILL.md` when a proposal is accepted.
 */
export async function applySkillProposal(
  workspaceRoot: string,
  proposal: ImprovementProposal
): Promise<ApplySkillResult> {
  const skillName = normalizeSkillName(proposal.targetName || proposal.title);
  const searchDirs = getAgentSearchDirs(workspaceRoot, 'skills');
  const agentRoot = getWritableAgentRoot();
  const harnessSkillsDir = path.join(agentRoot, 'skills');
  const targetSkillDir = path.join(harnessSkillsDir, skillName);
  const targetSkillFile = path.join(targetSkillDir, 'SKILL.md');
  const relativeBase = path.dirname(agentRoot);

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
      relativePath: path.relative(relativeBase, targetSkillFile).replace(/\\/g, '/'),
    };
  }

  const content = buildNewSkillContent(skillName, proposal);
  await fs.writeFile(targetSkillFile, content, 'utf-8');
  return {
    skillName,
    actionApplied: 'created',
    filePath: targetSkillFile,
    relativePath: path.relative(relativeBase, targetSkillFile).replace(/\\/g, '/'),
  };
}

const VALID_ROLES = new Set([
  'business-developer',
  'architect',
  'developer',
  'tester',
  'reviewer',
  'deploy-manager',
]);

/**
 * Applies an `agent-prompt` proposal to the harness's own `.agent/roles/<role>.md`.
 */
export async function applyAgentPromptProposal(
  workspaceRoot: string,
  proposal: ImprovementProposal
): Promise<ApplySkillResult> {
  const rawRole = normalizeSkillName(proposal.targetName || proposal.source.stage || 'developer');
  const roleName = VALID_ROLES.has(rawRole) ? rawRole : 'developer';
  const agentRoot = getWritableAgentRoot();
  const rolesDir = path.join(agentRoot, 'roles');
  const targetRoleFile = path.join(rolesDir, `${roleName}.md`);
  const relativeBase = path.dirname(agentRoot);

  let existingContent = await readIfExists(targetRoleFile);
  if (existingContent === undefined) {
    try {
      const resolved = await resolveAgentFile(workspaceRoot, 'roles', `${roleName}.md`);
      existingContent = await readIfExists(resolved);
    } catch {
      existingContent = undefined;
    }
  }

  await fs.mkdir(rolesDir, { recursive: true });
  const addition = (proposal.proposedChange || '').trim();
  const base = (existingContent ?? `# ${roleName}\n`).trimEnd();
  const alreadyPresent = addition.length > 0 && base.includes(addition);
  const nextContent = alreadyPresent ? `${base}\n` : `${base}\n\n${addition}\n`;
  await fs.writeFile(targetRoleFile, nextContent, 'utf-8');

  return {
    skillName: roleName,
    actionApplied: existingContent !== undefined ? 'updated' : 'created',
    filePath: targetRoleFile,
    relativePath: path.relative(relativeBase, targetRoleFile).replace(/\\/g, '/'),
  };
}

/**
 * Applies an accepted `ImprovementProposal` to either `.agent/skills/` or `.agent/roles/`.
 */
export async function applyImprovementProposal(
  workspaceRoot: string,
  proposal: ImprovementProposal
): Promise<ApplySkillResult> {
  if (proposal.targetType === 'agent-prompt') {
    return applyAgentPromptProposal(workspaceRoot, proposal);
  }
  return applySkillProposal(workspaceRoot, proposal);
}
