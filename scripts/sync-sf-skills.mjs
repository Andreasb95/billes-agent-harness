import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const REPO_URL = 'https://github.com/forcedotcom/sf-skills.git';

const OFFICIAL_SKILLS = [
  'platform-apex-generate',
  'platform-apex-test-generate',
  'platform-apex-test-run',
  'automation-flow-generate',
  'experience-lwc-generate',
  'platform-permission-set-generate',
  'platform-custom-object-generate',
  'platform-custom-field-generate',
  'platform-custom-metadata-type-generate',
  'platform-validation-rule-generate',
  'platform-soql-query',
  'platform-metadata-retrieve',
  'platform-metadata-deploy',
  'dx-code-analyzer-run',
];

async function runGit(args, cwd) {
  await execFileAsync('git', args, { cwd, maxBuffer: 20 * 1024 * 1024 });
}

async function copyDir(src, dest) {
  await fs.mkdir(dest, { recursive: true });
  const entries = await fs.readdir(src, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      await copyDir(srcPath, destPath);
    } else if (entry.isFile()) {
      await fs.copyFile(srcPath, destPath);
    }
  }
}

async function sync() {
  const workspaceRoot = process.cwd();
  const skillsDestRoot = path.join(workspaceRoot, '.agent', 'skills');
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-skills-sync-'));

  try {
    console.log(`Cloning sparse metadata from ${REPO_URL}...`);
    await runGit(
      ['clone', '--depth', '1', '--filter=blob:none', '--sparse', REPO_URL, tmpDir],
      workspaceRoot
    );

    const sparsePaths = ['LICENSE.txt', ...OFFICIAL_SKILLS.map((name) => `skills/${name}`)];
    await runGit(['sparse-checkout', 'set', '--no-cone', ...sparsePaths], tmpDir);

    await fs.mkdir(skillsDestRoot, { recursive: true });

    // Copy upstream Apache-2.0 LICENSE.txt for attribution
    const licenseSrc = path.join(tmpDir, 'LICENSE.txt');
    try {
      await fs.access(licenseSrc);
      await fs.copyFile(licenseSrc, path.join(skillsDestRoot, 'SF-SKILLS-LICENSE.txt'));
    } catch {
      console.warn('Warning: LICENSE.txt file was not found in upstream repository.');
    }

    for (const skillName of OFFICIAL_SKILLS) {
      const srcDir = path.join(tmpDir, 'skills', skillName);
      const destDir = path.join(skillsDestRoot, skillName);

      try {
        await fs.access(path.join(srcDir, 'SKILL.md'));
      } catch {
        throw new Error(`Expected official skill "${skillName}" was not found at ${srcDir}`);
      }

      await fs.rm(destDir, { recursive: true, force: true });
      await copyDir(srcDir, destDir);
      console.log(`Synced official skill: ${skillName}`);
    }

    console.log(`\nSuccessfully synced ${OFFICIAL_SKILLS.length} official Salesforce skills into .agent/skills/.`);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

sync().catch((err) => {
  console.error('Failed to sync official Salesforce skills:', err instanceof Error ? err.message : err);
  process.exit(1);
});
