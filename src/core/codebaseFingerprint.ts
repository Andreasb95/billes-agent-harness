import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { stripApexCommentsAndStrings } from '../utils/apexAst';
import { loadSfdxProjectInfo } from '../utils/sfdxProject';

export interface CodebaseFingerprint {
  packageDirs: string[];
  sourceApiVersion: string;
  detectedMockingPatterns: string[];
  detectedTriggerFrameworks: string[];
  detectedLoggingFrameworks: string[];
  detectedArchitectureLayers: string[];
  agentforceAssets: {
    planners: number;
    plugins: number;
    functions: number;
    promptTemplates: number;
  };
  triggersBySObject: Record<string, string[]>;
  testUtilityClasses: string[];
  atlasIndexed: boolean;
  atlasSymbolCount?: number;
  projectConventions?: string;
  promptSection: string;
}

async function walkPackageFiles(dir: string, root: string, out: string[], limit = 50_000): Promise<void> {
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
  const loggingFwSet = new Set<string>();
  const archLayerSet = new Set<string>();
  const agentforceAssets = {
    planners: 0,
    plugins: 0,
    functions: 0,
    promptTemplates: 0,
  };
  const triggersBySObject: Record<string, string[]> = {};
  for (const [obj, list] of Object.entries(atlasSummary.triggersBySObject)) {
    triggersBySObject[obj] = [...list];
  }
  const testUtilityClasses: string[] = [];

  const triggerFiles = files.filter((f) => f.endsWith('.trigger'));
  const classFiles = files.filter((f) => f.endsWith('.cls'));

  for (const f of files) {
    const norm = f.replace(/\\/g, '/');
    if (norm.includes('/genAiPlanners/') || norm.endsWith('.genAiPlanner-meta.xml') || norm.endsWith('.genAiPlannerBundle')) {
      agentforceAssets.planners++;
    } else if (norm.includes('/genAiPlugins/') || norm.endsWith('.genAiPlugin-meta.xml')) {
      agentforceAssets.plugins++;
    } else if (norm.includes('/genAiFunctions/') || norm.endsWith('.genAiFunction-meta.xml')) {
      agentforceAssets.functions++;
    } else if (norm.includes('/genAiPromptTemplates/') || norm.endsWith('.genAiPromptTemplate-meta.xml')) {
      agentforceAssets.promptTemplates++;
    }
  }

  for (const clsFile of classFiles) {
    const base = path.basename(clsFile, '.cls');
    if (/TestDataFactory|TestFactory|DataFactory|Mock|Stub/i.test(base)) {
      testUtilityClasses.push(base);
    }
    if (/^fflib_ApexMocks$/i.test(base)) mockingSet.add('fflib_ApexMocks');
    if (/^UniversalMocker$/i.test(base)) mockingSet.add('UniversalMocker');
    if (/^fflib_SObjectDomain$/i.test(base)) {
      triggerFwSet.add('fflib_SObjectDomain');
      archLayerSet.add('fflib Domain');
    }
    if (/^fflib_SObjectSelector$/i.test(base)) archLayerSet.add('fflib Selector');
    if (/^fflib_SObjectUnitOfWork$/i.test(base)) archLayerSet.add('fflib UnitOfWork');
    if (/^MetadataTriggerHandler$/i.test(base)) triggerFwSet.add('MetadataTriggerHandler (NPSPSP/Trigger Actions)');
    if (/^TriggerHandler$/i.test(base)) triggerFwSet.add('TriggerHandler base class');
    if (/^NebulaLogger$|^Logger$/i.test(base)) loggingFwSet.add(`${base} (structured Apex logging)`);
    if (/^rflib_Logger/i.test(base)) loggingFwSet.add('rflib_Logger');
    if (/Selector$/i.test(base) && !/Test$/i.test(base)) archLayerSet.add('Selector layer (*Selector)');
    if (/Service$/i.test(base) && !/Test$/i.test(base)) archLayerSet.add('Service layer (*Service)');
  }

  // Sample up to 100 test classes to confirm actual mocking usage in code (comment/string-stripped)
  const sampleTests = classFiles.filter((f) => /Test\.cls$|_Test\.cls$/i.test(f)).slice(0, 100);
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
  for (const trgRel of triggerFiles.slice(0, 250)) {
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
  const detectedLoggingFrameworks = Array.from(loggingFwSet);
  const detectedArchitectureLayers = Array.from(archLayerSet);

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
    if (detectedArchitectureLayers.length > 0) {
      lines.push(`- **Detected Architecture Layers**: ${detectedArchitectureLayers.join(', ')}`);
    }
    if (detectedLoggingFrameworks.length > 0) {
      lines.push(`- **Detected Logging Framework**: ${detectedLoggingFrameworks.join(', ')}`);
    }
    const totalAgentforce =
      agentforceAssets.planners +
      agentforceAssets.plugins +
      agentforceAssets.functions +
      agentforceAssets.promptTemplates;
    if (totalAgentforce > 0) {
      lines.push(
        `- **Agentforce DX Assets**: ${agentforceAssets.planners} planner(s), ${agentforceAssets.plugins} topic(s), ${agentforceAssets.functions} action(s), ${agentforceAssets.promptTemplates} prompt template(s)`
      );
    }
    const triggerEntries = Object.entries(triggersBySObject).sort(([a], [b]) => a.localeCompare(b));
    if (triggerEntries.length > 0) {
      const formatted = triggerEntries
        .slice(0, 120)
        .map(([obj, trgs]) => `${obj}: ${trgs.map((t) => t.split(' ')[0]).join(', ')}`)
        .join('; ');
      const suffix = triggerEntries.length > 120 ? `; ... (+${triggerEntries.length - 120} more)` : '';
      lines.push(`- **Existing SObject Triggers (maintain one-trigger-per-object)**: ${formatted}${suffix}`);
    }
    if (testUtilityClasses.length > 0) {
      const utilSuffix = testUtilityClasses.length > 30 ? `, ... (+${testUtilityClasses.length - 30} more)` : '';
      lines.push(`- **Existing Test Utilities / Factories**: ${testUtilityClasses.slice(0, 30).join(', ')}${utilSuffix}`);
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
    detectedLoggingFrameworks,
    detectedArchitectureLayers,
    agentforceAssets,
    triggersBySObject,
    testUtilityClasses,
    atlasIndexed,
    ...(atlasSummary.symbolCount > 0 ? { atlasSymbolCount: atlasSummary.symbolCount } : {}),
    projectConventions,
    promptSection: lines.join('\n'),
  };
}
