import * as fs from 'node:fs/promises';
import * as path from 'node:path';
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

export async function loadSkillContent(
  workspaceRoot: string,
  skillName: string,
  subPath?: string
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
    return fs.readFile(targetPath, 'utf-8');
  }

  const skillContent = await fs.readFile(path.join(skillRoot, 'SKILL.md'), 'utf-8');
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
