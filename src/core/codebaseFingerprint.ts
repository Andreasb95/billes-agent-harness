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
  recordTriggeredFlowsBySObject?: Record<string, string[]>;
  lwcComponentsCount?: number;
  lwcWithJestCount?: number;
  messageChannels?: string[];
  customMetadataTypes?: string[];
  platformEvents?: string[];
  namedCredentials?: string[];
  permissionSets?: string[];
  testUtilityClasses: string[];
  atlasIndexed: boolean;
  atlasSymbolCount?: number;
  projectConventions?: string;
  promptSection: string;
}

const FS_READ_BATCH_SIZE = 32;

async function runInBatches<T, R>(
  items: T[],
  batchSize: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = [];
  for (let i = 0; i < items.length; i += batchSize) {
    const batch = items.slice(i, i + batchSize);
    const batchResults = await Promise.all(batch.map(worker));
    results.push(...batchResults);
  }
  return results;
}

function formatCappedList(items: string[], maxItems: number): string {
  const shown = items.slice(0, maxItems).join(', ');
  return items.length > maxItems ? `${shown}, ... (+${items.length - maxItems} more)` : shown;
}

/**
 * Formats a `CodebaseFingerprint` into a compact, capped Markdown prompt section
 * for Architect, Developer, and Reviewer agents.
 */
export function formatCodebaseFingerprintForPrompt(
  fp: Omit<CodebaseFingerprint, 'promptSection'>
): string {
  const lines: string[] = [];
  lines.push('## Pre-Flight Project Architecture Fingerprint');
  lines.push(`- **SFDX Package Directories**: ${fp.packageDirs.join(', ')} (sourceApiVersion: ${fp.sourceApiVersion})`);
  if (fp.detectedMockingPatterns.length > 0) {
    lines.push(`- **Detected Mocking Patterns**: ${fp.detectedMockingPatterns.join(', ')}`);
  }
  if (fp.detectedTriggerFrameworks.length > 0) {
    lines.push(`- **Detected Trigger Framework**: ${fp.detectedTriggerFrameworks.join(', ')}`);
  }
  if (fp.detectedArchitectureLayers.length > 0) {
    lines.push(`- **Detected Architecture Layers**: ${fp.detectedArchitectureLayers.join(', ')}`);
  }
  if (fp.detectedLoggingFrameworks.length > 0) {
    lines.push(`- **Detected Logging Framework**: ${fp.detectedLoggingFrameworks.join(', ')}`);
  }
  const totalAgentforce =
    fp.agentforceAssets.planners +
    fp.agentforceAssets.plugins +
    fp.agentforceAssets.functions +
    fp.agentforceAssets.promptTemplates;
  if (totalAgentforce > 0) {
    lines.push(
      `- **Agentforce DX Assets**: ${fp.agentforceAssets.planners} planner(s), ${fp.agentforceAssets.plugins} topic(s), ${fp.agentforceAssets.functions} action(s), ${fp.agentforceAssets.promptTemplates} prompt template(s)`
    );
  }
  const triggerEntries = Object.entries(fp.triggersBySObject).sort(([a], [b]) => a.localeCompare(b));
  if (triggerEntries.length > 0) {
    const formatted = triggerEntries
      .slice(0, 120)
      .map(([obj, trgs]) => `${obj}: ${trgs.map((t) => t.split(' ')[0]).join(', ')}`)
      .join('; ');
    const suffix = triggerEntries.length > 120 ? `; ... (+${triggerEntries.length - 120} more)` : '';
    lines.push(`- **Existing SObject Triggers (maintain one-trigger-per-object)**: ${formatted}${suffix}`);
  }
  const flowEntries = Object.entries(fp.recordTriggeredFlowsBySObject ?? {}).sort(([a], [b]) => a.localeCompare(b));
  if (flowEntries.length > 0) {
    const formatted = flowEntries
      .slice(0, 60)
      .map(([obj, flows]) => `${obj}: ${formatCappedList(flows, 5)}`)
      .join('; ');
    const suffix = flowEntries.length > 60 ? `; ... (+${flowEntries.length - 60} more)` : '';
    lines.push(`- **Existing Record-Triggered Flows by SObject**: ${formatted}${suffix}`);
  }
  const lwcCount = fp.lwcComponentsCount ?? 0;
  const lwcJestCount = fp.lwcWithJestCount ?? 0;
  const messageChannels = fp.messageChannels ?? [];
  if (lwcCount > 0 || messageChannels.length > 0) {
    const parts: string[] = [];
    if (lwcCount > 0) {
      parts.push(`${lwcCount} component(s) (${lwcJestCount} with Jest tests)`);
    }
    if (messageChannels.length > 0) {
      parts.push(`Message Channels: ${formatCappedList(messageChannels, 20)}`);
    }
    lines.push(`- **LWC Inventory**: ${parts.join('; ')}`);
  }
  const cmdts = fp.customMetadataTypes ?? [];
  if (cmdts.length > 0) {
    lines.push(`- **Custom Metadata Types (__mdt)**: ${formatCappedList(cmdts, 25)}`);
  }
  const events = fp.platformEvents ?? [];
  if (events.length > 0) {
    lines.push(`- **Platform Events (__e)**: ${formatCappedList(events, 25)}`);
  }
  const creds = fp.namedCredentials ?? [];
  if (creds.length > 0) {
    lines.push(`- **Named / External Credentials**: ${formatCappedList(creds, 25)}`);
  }
  const permSets = fp.permissionSets ?? [];
  if (permSets.length > 0) {
    lines.push(`- **Permission Sets**: ${formatCappedList(permSets, 25)}`);
  }
  if (fp.testUtilityClasses.length > 0) {
    lines.push(`- **Existing Test Utilities / Factories**: ${formatCappedList(fp.testUtilityClasses, 30)}`);
  }
  if (fp.atlasIndexed) {
    const countLabel = fp.atlasSymbolCount && fp.atlasSymbolCount > 0 ? ` (${fp.atlasSymbolCount} indexed symbols)` : '';
    lines.push(`- **Salesforce AI Atlas Index**: Available (.vscode/sf-intelligence-index.json)${countLabel}`);
  }
  if (fp.projectConventions) {
    lines.push(`\n### Project-Specific Conventions\n${fp.projectConventions}`);
  }
  return lines.join('\n');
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
  const flowFiles = files.filter((f) => f.endsWith('.flow-meta.xml'));

  const lwcComponents = new Set<string>();
  const lwcWithJest = new Set<string>();
  const messageChannelSet = new Set<string>();
  const cmdtSet = new Set<string>();
  const platformEventSet = new Set<string>();
  const namedCredSet = new Set<string>();
  const permSetSet = new Set<string>();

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

    // LWC components & Jest tests
    const lwcMatch = norm.match(/(?:^|\/)lwc\/([A-Za-z0-9_]+)\/(.+)$/);
    if (lwcMatch) {
      const compName = lwcMatch[1];
      const innerPath = lwcMatch[2];
      if (compName !== '__tests__' && compName !== '__mocks__') {
        lwcComponents.add(compName);
        if (/(?:^|\/)__tests__\/.+\.(?:test|spec)\.[jt]sx?$/i.test(innerPath) || /\.(?:test|spec)\.[jt]sx?$/i.test(innerPath)) {
          lwcWithJest.add(compName);
        }
      }
    }

    // Lightning Message Channels
    if (norm.endsWith('.messageChannel-meta.xml')) {
      messageChannelSet.add(path.basename(norm, '.messageChannel-meta.xml'));
    }

    // Custom Metadata Types (__mdt) & Platform Events (__e)
    const mdtMatch = norm.match(/(?:^|\/)objects\/([A-Za-z0-9_]+__mdt)(?:\/|$)/i);
    if (mdtMatch) {
      cmdtSet.add(mdtMatch[1]);
    }
    const peMatch = norm.match(/(?:^|\/)objects\/([A-Za-z0-9_]+__e)(?:\/|$)/i);
    if (peMatch) {
      platformEventSet.add(peMatch[1]);
    }

    // Named & External Credentials
    if (norm.endsWith('.namedCredential-meta.xml')) {
      namedCredSet.add(path.basename(norm, '.namedCredential-meta.xml'));
    } else if (norm.endsWith('.externalCredential-meta.xml')) {
      namedCredSet.add(path.basename(norm, '.externalCredential-meta.xml'));
    }

    // Permission Sets
    if (norm.endsWith('.permissionset-meta.xml')) {
      permSetSet.add(path.basename(norm, '.permissionset-meta.xml'));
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

  // Sample up to 100 test classes in bounded parallel batches to confirm actual mocking usage
  const sampleTests = classFiles.filter((f) => /Test\.cls$|_Test\.cls$/i.test(f)).slice(0, 100);
  const testMockResults = await runInBatches(sampleTests, FS_READ_BATCH_SIZE, async (testRel) => {
    try {
      const rawContent = await fs.readFile(path.join(workspaceRoot, testRel), 'utf-8');
      const content = stripApexCommentsAndStrings(rawContent);
      const found: string[] = [];
      if (/\bfflib_ApexMocks\b/.test(content)) found.push('fflib_ApexMocks');
      if (/\bTest\.createStub\s*\(/.test(content) || /\bStubProvider\b/.test(content)) {
        found.push('System.StubProvider (Test.createStub)');
      }
      if (/\bUniversalMocker\b/.test(content)) found.push('UniversalMocker');
      if (/\bHttpCalloutMock\b/.test(content)) found.push('HttpCalloutMock');
      return found;
    } catch {
      return [] as string[];
    }
  });
  for (const found of testMockResults) {
    for (const pattern of found) {
      mockingSet.add(pattern);
    }
  }

  // Parse trigger headers (`trigger <Name> on <SObject> (...)`) in bounded parallel batches
  const triggerParseResults = await runInBatches(triggerFiles.slice(0, 250), FS_READ_BATCH_SIZE, async (trgRel) => {
    try {
      const rawHead = (await fs.readFile(path.join(workspaceRoot, trgRel), 'utf-8')).slice(0, 1600);
      const head = stripApexCommentsAndStrings(rawHead);
      const m = head.match(/\btrigger\s+([A-Za-z0-9_]+)\s+on\s+([A-Za-z0-9_]+)\s*\(/i);
      const fws: string[] = [];
      if (/\bfflib_SObjectDomain\.triggerHandler\b/.test(head)) fws.push('fflib_SObjectDomain');
      if (/\bnew\s+[A-Za-z0-9_]*TriggerHandler\s*\(\s*\)\.run\s*\(/.test(head)) {
        fws.push('TriggerHandler.run() pattern');
      }
      return {
        sobject: m ? m[2] : undefined,
        label: m ? `${m[1]} (${trgRel})` : undefined,
        fws,
      };
    } catch {
      return undefined;
    }
  });
  for (const res of triggerParseResults) {
    if (!res) continue;
    if (res.sobject && res.label) {
      const existingList = triggersBySObject[res.sobject] ?? [];
      if (!existingList.includes(res.label)) {
        triggersBySObject[res.sobject] = [...existingList, res.label];
      }
    }
    for (const fw of res.fws) {
      triggerFwSet.add(fw);
    }
  }

  // Parse Record-Triggered Flows (.flow-meta.xml) in bounded parallel batches
  const recordTriggeredFlowsBySObject: Record<string, string[]> = {};
  const flowParseResults = await runInBatches(flowFiles.slice(0, 250), FS_READ_BATCH_SIZE, async (flowRel) => {
    try {
      const rawXml = await fs.readFile(path.join(workspaceRoot, flowRel), 'utf-8');
      const startMatch = rawXml.match(/<start\b[^>]*>([\s\S]*?)<\/start>/i);
      if (!startMatch) return undefined;
      const startXml = startMatch[1];
      const objMatch = startXml.match(/<object>\s*([^<\s]+)\s*<\/object>/i);
      const trigMatch = startXml.match(/<triggerType>\s*([^<\s]+)\s*<\/triggerType>/i);
      if (!objMatch || !trigMatch) return undefined;
      const triggerType = trigMatch[1].trim();
      if (!/^Record/i.test(triggerType)) return undefined;
      const flowName = path.basename(flowRel, '.flow-meta.xml');
      return {
        sobject: objMatch[1].trim(),
        label: `${flowName} (${triggerType})`,
      };
    } catch {
      return undefined;
    }
  });
  for (const res of flowParseResults) {
    if (!res) continue;
    const existingList = recordTriggeredFlowsBySObject[res.sobject] ?? [];
    if (!existingList.includes(res.label)) {
      recordTriggeredFlowsBySObject[res.sobject] = [...existingList, res.label];
    }
  }

  const detectedMockingPatterns = Array.from(mockingSet);
  const detectedTriggerFrameworks = Array.from(triggerFwSet);
  const detectedLoggingFrameworks = Array.from(loggingFwSet);
  const detectedArchitectureLayers = Array.from(archLayerSet);
  const messageChannels = Array.from(messageChannelSet).sort((a, b) => a.localeCompare(b));
  const customMetadataTypes = Array.from(cmdtSet).sort((a, b) => a.localeCompare(b));
  const platformEvents = Array.from(platformEventSet).sort((a, b) => a.localeCompare(b));
  const namedCredentials = Array.from(namedCredSet).sort((a, b) => a.localeCompare(b));
  const permissionSets = Array.from(permSetSet).sort((a, b) => a.localeCompare(b));

  const baseFingerprint: Omit<CodebaseFingerprint, 'promptSection'> = {
    packageDirs: sfdx.packageDirs,
    sourceApiVersion: sfdx.sourceApiVersion,
    detectedMockingPatterns,
    detectedTriggerFrameworks,
    detectedLoggingFrameworks,
    detectedArchitectureLayers,
    agentforceAssets,
    triggersBySObject,
    recordTriggeredFlowsBySObject,
    lwcComponentsCount: lwcComponents.size,
    lwcWithJestCount: lwcWithJest.size,
    messageChannels,
    customMetadataTypes,
    platformEvents,
    namedCredentials,
    permissionSets,
    testUtilityClasses,
    atlasIndexed,
    ...(atlasSummary.symbolCount > 0 ? { atlasSymbolCount: atlasSummary.symbolCount } : {}),
    projectConventions,
  };

  const hasProjectContent =
    sfdx.hasSfdxProjectJson ||
    files.length > 0 ||
    atlasIndexed ||
    Boolean(projectConventions);

  return {
    ...baseFingerprint,
    promptSection: hasProjectContent ? formatCodebaseFingerprintForPrompt(baseFingerprint) : '',
  };
}
