import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { stripApexCommentsAndStrings } from '../utils/apexAst';
import { loadSfdxProjectInfo } from '../utils/sfdxProject';

export interface CodebaseFingerprint {
  packageDirs: string[];
  sourceApiVersion: string;
  detectedMockingPatterns: string[];
  detectedTriggerFrameworks: string[];
  triggersBySObject: Record<string, string[]>;
  testUtilityClasses: string[];
  atlasIndexed: boolean;
  atlasSymbolCount?: number;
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

interface AtlasFingerprintSummary {
  indexed: boolean;
  symbolCount: number;
  triggersBySObject: Record<string, string[]>;
  mockingPatterns: string[];
}

async function loadAtlasIntelligenceSummary(workspaceRoot: string): Promise<AtlasFingerprintSummary> {
  const indexPath = path.join(workspaceRoot, '.vscode', 'sf-intelligence-index.json');
  try {
    const st = await fs.stat(indexPath);
    if (!st.isFile() || st.size <= 10) {
      return { indexed: false, symbolCount: 0, triggersBySObject: {}, mockingPatterns: [] };
    }
    const raw = await fs.readFile(indexPath, 'utf-8');
    const parsed = JSON.parse(raw) as {
      symbols?: Array<{ name?: string; kind?: string; sobject?: string; filePath?: string }>;
      classes?: Record<string, unknown>;
      mockingPatterns?: string[];
    };
    const symbols = Array.isArray(parsed.symbols) ? parsed.symbols : [];
    const classesObj = parsed.classes && typeof parsed.classes === 'object' ? Object.keys(parsed.classes) : [];
    const triggersBySObject: Record<string, string[]> = {};
    const mockingPatterns = new Set<string>(Array.isArray(parsed.mockingPatterns) ? parsed.mockingPatterns : []);

    for (const sym of symbols) {
      if (!sym?.name) continue;
      if (sym.kind === 'ApexTrigger' && sym.sobject) {
        const label = sym.filePath ? `${sym.name} (${sym.filePath})` : sym.name;
        triggersBySObject[sym.sobject] = [...(triggersBySObject[sym.sobject] ?? []), label];
      }
      if (/^fflib_ApexMocks$/i.test(sym.name)) mockingPatterns.add('fflib_ApexMocks');
      if (/^UniversalMocker$/i.test(sym.name)) mockingPatterns.add('UniversalMocker');
    }
    for (const cls of classesObj) {
      if (/^fflib_ApexMocks$/i.test(cls)) mockingPatterns.add('fflib_ApexMocks');
      if (/^UniversalMocker$/i.test(cls)) mockingPatterns.add('UniversalMocker');
    }

    return {
      indexed: true,
      symbolCount: symbols.length + classesObj.length,
      triggersBySObject,
      mockingPatterns: Array.from(mockingPatterns),
    };
  } catch {
    // Malformed or unreadable JSON still counts as file presence only if non-empty
    try {
      const st = await fs.stat(indexPath);
      return { indexed: st.isFile() && st.size > 10, symbolCount: 0, triggersBySObject: {}, mockingPatterns: [] };
    } catch {
      return { indexed: false, symbolCount: 0, triggersBySObject: {}, mockingPatterns: [] };
    }
  }
}

/**
 * Scans the target Salesforce DX repository in milliseconds to deterministically
 * detect mocking patterns, trigger frameworks, existing triggers per SObject,
 * TestDataFactory classes, and project conventions before LLM agents run.
 */
export async function buildCodebaseFingerprint(workspaceRoot: string): Promise<CodebaseFingerprint> {
  const sfdx = await loadSfdxProjectInfo(workspaceRoot);
  const [atlasSummary, projectConventions] = await Promise.all([
    loadAtlasIntelligenceSummary(workspaceRoot),
    loadProjectConventionsIfPresent(workspaceRoot),
  ]);
  const atlasIndexed = atlasSummary.indexed;

  const files: string[] = [];
  for (const pkgDir of sfdx.packageDirs) {
    await walkPackageFiles(path.join(workspaceRoot, pkgDir), workspaceRoot, files);
  }

  const mockingSet = new Set<string>(atlasSummary.mockingPatterns);
  const triggerFwSet = new Set<string>();
  const triggersBySObject: Record<string, string[]> = {};
  for (const [obj, list] of Object.entries(atlasSummary.triggersBySObject)) {
    triggersBySObject[obj] = [...list];
  }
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

  // Sample up to 25 test classes to confirm actual mocking usage in code (comment/string-stripped)
  const sampleTests = classFiles.filter((f) => /Test\.cls$/i.test(f)).slice(0, 25);
  for (const testRel of sampleTests) {
    try {
      const rawContent = await fs.readFile(path.join(workspaceRoot, testRel), 'utf-8');
      const content = stripApexCommentsAndStrings(rawContent);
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
      const rawHead = (await fs.readFile(path.join(workspaceRoot, trgRel), 'utf-8')).slice(0, 1600);
      const head = stripApexCommentsAndStrings(rawHead);
      const m = head.match(/\btrigger\s+([A-Za-z0-9_]+)\s+on\s+([A-Za-z0-9_]+)\s*\(/i);
      if (m) {
        const trgName = m[1];
        const sobject = m[2];
        const label = `${trgName} (${trgRel})`;
        const existingList = triggersBySObject[sobject] ?? [];
        if (!existingList.includes(label)) {
          triggersBySObject[sobject] = [...existingList, label];
        }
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
      const countLabel = atlasSummary.symbolCount > 0 ? ` (${atlasSummary.symbolCount} indexed symbols)` : '';
      lines.push(`- **Salesforce AI Atlas Index**: Available (.vscode/sf-intelligence-index.json)${countLabel}`);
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
    ...(atlasSummary.symbolCount > 0 ? { atlasSymbolCount: atlasSummary.symbolCount } : {}),
    projectConventions,
    promptSection: lines.join('\n'),
  };
}
