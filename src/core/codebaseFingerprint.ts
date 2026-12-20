import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { loadSfdxProjectInfo } from '../utils/sfdxProject';

export interface CodebaseFingerprint {
  packageDirs: string[];
  sourceApiVersion: string;
  detectedMockingPatterns: string[];
  detectedTriggerFrameworks: string[];
  triggersBySObject: Record<string, string[]>;
  testUtilityClasses: string[];
  atlasIndexed: boolean;
  projectConventions?: string;
  promptSection: string;
}

async function walkPackageFiles(dir: string, root: string, out: string[], limit = 1500): Promise<void> {
  if (out.length >= limit) {
    return;
  }
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (out.length >= limit) break;
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await walkPackageFiles(full, root, out, limit);
    } else if (entry.isFile()) {
      out.push(path.relative(root, full).replace(/\\/g, '/'));
    }
  }
}

async function loadProjectConventionsIfPresent(workspaceRoot: string): Promise<string | undefined> {
  const candidates = [
    path.join(workspaceRoot, '.agent', 'memory', 'project-conventions.md'),
    path.join(workspaceRoot, 'AGENTS.md'),
  ];
  for (const filePath of candidates) {
    try {
      const text = (await fs.readFile(filePath, 'utf-8')).trim();
      if (text) {
        return text.length > 3000 ? `${text.slice(0, 3000)}\n... [truncated]` : text;
      }
    } catch {
      // Optional convention file not present
    }
  }
  return undefined;
}

async function hasAtlasIntelligenceIndex(workspaceRoot: string): Promise<boolean> {
  try {
    const st = await fs.stat(path.join(workspaceRoot, '.vscode', 'sf-intelligence-index.json'));
    return st.isFile() && st.size > 10;
  } catch {
    return false;
  }
}

/**
 * Scans the target Salesforce DX repository in milliseconds to deterministically
 * detect mocking patterns, trigger frameworks, existing triggers per SObject,
 * TestDataFactory classes, and project conventions before LLM agents run.
 */
export async function buildCodebaseFingerprint(workspaceRoot: string): Promise<CodebaseFingerprint> {
  const sfdx = await loadSfdxProjectInfo(workspaceRoot);
  const [atlasIndexed, projectConventions] = await Promise.all([
    hasAtlasIntelligenceIndex(workspaceRoot),
    loadProjectConventionsIfPresent(workspaceRoot),
  ]);

  const files: string[] = [];
  for (const pkgDir of sfdx.packageDirs) {
    await walkPackageFiles(path.join(workspaceRoot, pkgDir), workspaceRoot, files);
  }

  const mockingSet = new Set<string>();
  const triggerFwSet = new Set<string>();
  const triggersBySObject: Record<string, string[]> = {};
  const testUtilityClasses: string[] = [];

  const triggerFiles = files.filter((f) => f.endsWith('.trigger'));
  const classFiles = files.filter((f) => f.endsWith('.cls'));

  for (const clsFile of classFiles) {
    const base = path.basename(clsFile, '.cls');
    if (/TestDataFactory|TestFactory|DataFactory|Mock|Stub/i.test(base)) {
      testUtilityClasses.push(base);
    }
    if (/^fflib_ApexMocks$/i.test(base)) mockingSet.add('fflib_ApexMocks');
    if (/^UniversalMocker$/i.test(base)) mockingSet.add('UniversalMocker');
    if (/^fflib_SObjectDomain$/i.test(base)) triggerFwSet.add('fflib_SObjectDomain');
    if (/^MetadataTriggerHandler$/i.test(base)) triggerFwSet.add('MetadataTriggerHandler (NPSPSP/Trigger Actions)');
    if (/^TriggerHandler$/i.test(base)) triggerFwSet.add('TriggerHandler base class');
  }

  // Sample up to 25 test classes to confirm actual mocking usage in code
  const sampleTests = classFiles.filter((f) => /Test\.cls$/i.test(f)).slice(0, 25);
  for (const testRel of sampleTests) {
    try {
      const content = await fs.readFile(path.join(workspaceRoot, testRel), 'utf-8');
      if (/\bfflib_ApexMocks\b/.test(content)) mockingSet.add('fflib_ApexMocks');
      if (/\bTest\.createStub\s*\(/.test(content) || /\bStubProvider\b/.test(content)) {
        mockingSet.add('System.StubProvider (Test.createStub)');
      }
      if (/\bUniversalMocker\b/.test(content)) mockingSet.add('UniversalMocker');
      if (/\bHttpCalloutMock\b/.test(content)) mockingSet.add('HttpCalloutMock');
    } catch {
      // Ignore unreadable file
    }
  }

  // Parse trigger headers (`trigger <Name> on <SObject> (...)`) to map existing triggers per SObject
  for (const trgRel of triggerFiles.slice(0, 60)) {
    try {
      const head = (await fs.readFile(path.join(workspaceRoot, trgRel), 'utf-8')).slice(0, 1200);
      const m = head.match(/\btrigger\s+([A-Za-z0-9_]+)\s+on\s+([A-Za-z0-9_]+)\s*\(/i);
      if (m) {
        const trgName = m[1];
        const sobject = m[2];
        triggersBySObject[sobject] = [...(triggersBySObject[sobject] ?? []), `${trgName} (${trgRel})`];
      }
      if (/\bfflib_SObjectDomain\.triggerHandler\b/.test(head)) triggerFwSet.add('fflib_SObjectDomain');
      if (/\bnew\s+[A-Za-z0-9_]*TriggerHandler\s*\(\s*\)\.run\s*\(/.test(head)) {
        triggerFwSet.add('TriggerHandler.run() pattern');
      }
    } catch {
      // Ignore unreadable trigger
    }
  }

  const detectedMockingPatterns = Array.from(mockingSet);
  const detectedTriggerFrameworks = Array.from(triggerFwSet);

  const lines: string[] = [];
  if (
    sfdx.hasSfdxProjectJson ||
    files.length > 0 ||
    atlasIndexed ||
    projectConventions
  ) {
    lines.push('## Pre-Flight Project Architecture Fingerprint');
    lines.push(`- **SFDX Package Directories**: ${sfdx.packageDirs.join(', ')} (sourceApiVersion: ${sfdx.sourceApiVersion})`);
    if (detectedMockingPatterns.length > 0) {
      lines.push(`- **Detected Mocking Patterns**: ${detectedMockingPatterns.join(', ')}`);
    }
    if (detectedTriggerFrameworks.length > 0) {
      lines.push(`- **Detected Trigger Framework**: ${detectedTriggerFrameworks.join(', ')}`);
    }
    const triggerEntries = Object.entries(triggersBySObject);
    if (triggerEntries.length > 0) {
      const formatted = triggerEntries
        .slice(0, 20)
        .map(([obj, trgs]) => `${obj}: ${trgs.join(', ')}`)
        .join('; ');
      lines.push(`- **Existing SObject Triggers (maintain one-trigger-per-object)**: ${formatted}`);
    }
    if (testUtilityClasses.length > 0) {
      lines.push(`- **Existing Test Utilities / Factories**: ${testUtilityClasses.slice(0, 15).join(', ')}`);
    }
    if (atlasIndexed) {
      lines.push('- **Salesforce AI Atlas Index**: Available (.vscode/sf-intelligence-index.json)');
    }
    if (projectConventions) {
      lines.push(`\n### Project-Specific Conventions\n${projectConventions}`);
    }
  }

  return {
    packageDirs: sfdx.packageDirs,
    sourceApiVersion: sfdx.sourceApiVersion,
    detectedMockingPatterns,
    detectedTriggerFrameworks,
    triggersBySObject,
    testUtilityClasses,
    atlasIndexed,
    projectConventions,
    promptSection: lines.join('\n'),
  };
}
