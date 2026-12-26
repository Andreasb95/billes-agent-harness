import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { ROLE_POLICIES, SddRole } from '../config/agentPolicies';
import { AgentsConfig, loadHarnessConfig } from '../config/schemas/qualityConfig';
import { getAgentSearchDirs } from './agentAssets';

export interface SkillMeta {
  name: string;
  description: string;
  dirPath: string;
}

function stripYamlQuotes(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

async function collectSubFiles(dirPath: string, skillRoot: string, results: string[]): Promise<void> {
  let entries;
  try {
    entries = await fs.readdir(dirPath, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    const full = path.join(dirPath, entry.name);
    let isDir = entry.isDirectory();
    let isFile = entry.isFile();
    if (!isDir && !isFile && entry.isSymbolicLink()) {
      try {
        const st = await fs.stat(full);
        isDir = st.isDirectory();
        isFile = st.isFile();
      } catch {
        continue;
      }
    }
    if (isDir) {
      await collectSubFiles(full, skillRoot, results);
    } else if (isFile) {
      const rel = path.relative(skillRoot, full).replace(/\\/g, '/');
      if (rel !== 'SKILL.md') {
        results.push(rel);
      }
    }
  }
}

async function resolveSkillRoot(workspaceRoot: string, skillName: string): Promise<string> {
  const searchDirs = getAgentSearchDirs(workspaceRoot, 'skills');
  for (const dir of searchDirs) {
    const candidate = path.join(dir, skillName);
    try {
      await fs.access(path.join(candidate, 'SKILL.md'));
      return candidate;
    } catch {}
  }
  return path.join(searchDirs[0], skillName);
}

export async function discoverSkills(workspaceRoot: string): Promise<SkillMeta[]> {
  const seen = new Set<string>();
  const results: SkillMeta[] = [];

  for (const skillsDir of getAgentSearchDirs(workspaceRoot, 'skills')) {
    try {
      const entries = await fs.readdir(skillsDir, { withFileTypes: true });
      for (const entry of entries) {
        if (seen.has(entry.name)) continue;
        let isDir = entry.isDirectory();
        if (!isDir && entry.isSymbolicLink()) {
          try {
            isDir = (await fs.stat(path.join(skillsDir, entry.name))).isDirectory();
          } catch {
            continue;
          }
        }
        if (!isDir) continue;
        const skillFile = path.join(skillsDir, entry.name, 'SKILL.md');
        try {
          const content = await fs.readFile(skillFile, 'utf-8');
          const descMatch = content.match(/description:\s*(.+)/);
          seen.add(entry.name);
          results.push({
            name: entry.name,
            description: descMatch ? stripYamlQuotes(descMatch[1]) : 'Salesforce skill documentation',
            dirPath: path.join(skillsDir, entry.name),
          });
        } catch {
          // Ignore folders without a readable SKILL.md
        }
      }
    } catch {
      // Directory does not exist
    }
  }

  return results;
}

export async function listSkillResources(workspaceRoot: string, skillName: string): Promise<string[]> {
  if (!/^[a-z0-9-]+$/.test(skillName)) {
    throw new Error(`Invalid skill name: "${skillName}". Expected lowercase alphanumeric with hyphens.`);
  }
  const skillRoot = await resolveSkillRoot(workspaceRoot, skillName);
  const files: string[] = [];
  await collectSubFiles(skillRoot, skillRoot, files);
  return files.sort();
}

function sliceLinesIfRequested(
  content: string,
  options?: { startLine?: number; endLine?: number }
): string {
  if (options?.startLine === undefined && options?.endLine === undefined) {
    return content;
  }
  const lines = content.split(/\r?\n/);
  const startIdx = Math.max(0, (options.startLine ?? 1) - 1);
  const endIdx = options.endLine !== undefined ? Math.min(lines.length, options.endLine) : lines.length;
  return lines.slice(startIdx, endIdx).join('\n');
}

export async function loadSkillContent(
  workspaceRoot: string,
  skillName: string,
  subPath?: string,
  options?: { startLine?: number; endLine?: number }
): Promise<string> {
  if (!/^[a-z0-9-]+$/.test(skillName)) {
    throw new Error(`Invalid skill name: "${skillName}". Expected lowercase alphanumeric with hyphens.`);
  }

  const skillRoot = await resolveSkillRoot(workspaceRoot, skillName);

  if (subPath) {
    const cleanSub = subPath.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!cleanSub || cleanSub.includes('..') || path.isAbsolute(subPath)) {
      throw new Error(`Invalid skill subPath: "${subPath}". Path traversal is forbidden.`);
    }
    const targetPath = path.resolve(skillRoot, cleanSub);
    if (targetPath !== skillRoot && !targetPath.startsWith(skillRoot + path.sep)) {
      throw new Error(`Skill subPath "${subPath}" escapes skill directory.`);
    }
    const content = await fs.readFile(targetPath, 'utf-8');
    return sliceLinesIfRequested(content, options);
  }

  const skillContent = await fs.readFile(path.join(skillRoot, 'SKILL.md'), 'utf-8');
  if (options?.startLine !== undefined || options?.endLine !== undefined) {
    return sliceLinesIfRequested(skillContent, options);
  }
  const resources = await listSkillResources(workspaceRoot, skillName);

  if (resources.length === 0) {
    return skillContent;
  }

  return [
    skillContent.trimEnd(),
    '',
    '## Bundled Skill Files (load via load_skill with subPath)',
    ...resources.map((r) => `- ${r}`),
  ].join('\n');
}

export function resolveEffectiveRoleSkills(
  role: SddRole | undefined,
  defaultSkills: string[],
  agentsCfg?: Pick<AgentsConfig, 'disabledSkills' | 'roleSkills' | 'roleRequiredSkills'>
): string[] {
  const disabled = new Set(agentsCfg?.disabledSkills ?? []);
  const codeRequired = role ? ROLE_POLICIES[role].requiredSkills : [];
  const userRequired = role ? agentsCfg?.roleRequiredSkills?.[role] ?? [] : [];
  const allRequired = [...codeRequired, ...userRequired];
  const requiredSet = new Set(allRequired);
  const customRoleList = role ? agentsCfg?.roleSkills?.[role] : undefined;
  const baseList =
    customRoleList !== undefined ? [...allRequired, ...customRoleList] : [...allRequired, ...defaultSkills];
  const unique = Array.from(new Set(baseList));
  return unique.filter((name) => requiredSet.has(name) || !disabled.has(name));
}

async function resolveEnabledSkillNames(
  workspaceRoot: string,
  skillNames: string[],
  options?: { disabledSkills?: string[]; role?: SddRole }
): Promise<string[]> {
  if (options?.disabledSkills) {
    const disabled = new Set(options.disabledSkills);
    return skillNames.filter((name) => !disabled.has(name));
  }
  try {
    const cfg = await loadHarnessConfig(workspaceRoot);
    return resolveEffectiveRoleSkills(options?.role, skillNames, cfg.agents);
  } catch {
    return skillNames;
  }
}

/**
 * Preloads SKILL.md + bundled file manifest for a list of skills,
 * avoiding eager loading of bundled sub-files until requested via `load_skill`.
 */
export async function preloadRoleSkills(
  workspaceRoot: string,
  skillNames: string[],
  options?: { disabledSkills?: string[]; role?: SddRole }
): Promise<string> {
  const enabledNames = await resolveEnabledSkillNames(workspaceRoot, skillNames, options);
  if (enabledNames.length === 0) {
    return '';
  }
  const loaded: string[] = [];
  for (const name of enabledNames) {
    try {
      const content = await loadSkillContent(workspaceRoot, name);
      loaded.push(`### Skill: ${name}\n\n${content}`);
    } catch {
      // Skip missing skills gracefully
    }
  }
  if (loaded.length === 0) {
    return '';
  }
  return `## Preloaded Skills\n\n${loaded.join('\n\n---\n\n')}`;
}

/**
 * Compacts a verbose SKILL.md description into a concise single-line summary
 * suitable for lazy-load skill indexes.
 */
export function compactSkillDescription(description: string, maxChars = 140): string {
  const normalized = description.replace(/\s+/g, ' ').trim();
  if (!normalized) {
    return '';
  }

  // Strip verbose routing boilerplate ("TRIGGER when: ...", "DO NOT TRIGGER when: ...")
  // when a concise leading summary is present.
  const withoutRoutingNoise = normalized
    .replace(/\s+(?:DO NOT TRIGGER|TRIGGER|ALWAYS ACTIVATE)\s+when\b[\s\S]*$/i, '')
    .trim();
  const base = withoutRoutingNoise.length >= 24 ? withoutRoutingNoise : normalized;

  if (base.length <= maxChars) {
    return base;
  }
  const cut = base.slice(0, maxChars - 1);
  const lastSpace = cut.lastIndexOf(' ');
  const trimmed = lastSpace > Math.floor(maxChars * 0.5) ? cut.slice(0, lastSpace) : cut;
  return `${trimmed.replace(/[.,;:\s]+$/, '')}…`;
}

/**
 * Returns a compact index (name + description) for a role's skills so the agent
 * can lazy-load full SKILL.md instructions on demand via `load_skill`.
 */
export async function indexRoleSkills(
  workspaceRoot: string,
  skillNames: string[],
  options?: { disabledSkills?: string[]; role?: SddRole }
): Promise<string> {
  const enabledNames = await resolveEnabledSkillNames(workspaceRoot, skillNames, options);
  if (enabledNames.length === 0) {
    return '';
  }
  const discovered = await discoverSkills(workspaceRoot);
  const byName = new Map(discovered.map((s) => [s.name, s]));
  const lines: string[] = [];
  for (const name of enabledNames) {
    const meta = byName.get(name);
    if (meta) {
      lines.push(`- ${meta.name}: ${compactSkillDescription(meta.description)}`);
    }
  }
  if (lines.length === 0) {
    return '';
  }
  return [
    '## Available Skills (lazy-load via load_skill only when needed)',
    ...lines,
  ].join('\n');
}
