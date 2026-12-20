import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { execSf } from '../utils/processRunner';
import { loadSfdxProjectInfo } from '../utils/sfdxProject';

export type MetadataNodeKind =
  | 'ApexClass'
  | 'ApexTrigger'
  | 'Flow'
  | 'ValidationRule'
  | 'PermissionSet'
  | 'LightningComponentBundle'
  | 'SObject';

export interface DependencyEdge {
  from: string;
  to: string;
  kind: 'calls' | 'tests' | 'triggers-on' | 'references-object' | 'invokes-apex' | 'imports-apex';
}

export interface MetadataNode {
  id: string;
  name: string;
  kind: MetadataNodeKind;
  filePath?: string;
  isTestClass?: boolean;
  sobject?: string;
}

export interface MetadataDependencyGraph {
  nodes: Map<string, MetadataNode>;
  edges: DependencyEdge[];
}

export interface BlastRadiusResult {
  seedComponents: string[];
  impactedFiles: string[];
  callers: string[];
  callees: string[];
  impactedTriggers: string[];
  impactedFlows: string[];
  impactedValidationRules: string[];
  impactedPermissionSets: string[];
  impactedTestClasses: string[];
  toolingEdgesCount: number;
}

const SKIP_DIRS = new Set(['.git', '.harness', '.sf', '.sfdx', 'node_modules', 'dist', 'coverage']);

async function walkFiles(dir: string, root: string, out: string[]): Promise<void> {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await walkFiles(full, root, out);
    } else if (entry.isFile()) {
      out.push(path.relative(root, full).replace(/\\/g, '/'));
    }
  }
}

function addNode(graph: MetadataDependencyGraph, node: MetadataNode): void {
  const existing = graph.nodes.get(node.id);
  if (!existing || (!existing.filePath && node.filePath)) {
    graph.nodes.set(node.id, { ...existing, ...node });
  }
}

function addEdge(graph: MetadataDependencyGraph, edge: DependencyEdge): void {
  if (edge.from === edge.to) {
    return;
  }
  const dup = graph.edges.some((e) => e.from === edge.from && e.to === edge.to && e.kind === edge.kind);
  if (!dup) {
    graph.edges.push(edge);
  }
}

function extractSObjectMentions(content: string): string[] {
  const matches = new Set<string>();
  const customMatches = content.match(/\b[A-Za-z][A-Za-z0-9_]*__(?:c|mdt|e|b)\b/g) ?? [];
  for (const m of customMatches) {
    matches.add(m);
  }
  const stdObjects = [
    'Account',
    'Contact',
    'Opportunity',
    'Case',
    'Lead',
    'Task',
    'Event',
    'Order',
    'OrderItem',
    'Quote',
    'Contract',
    'Asset',
    'Campaign',
    'Product2',
    'Pricebook2',
    'PricebookEntry',
    'User',
  ];
  for (const std of stdObjects) {
    if (new RegExp(`\\b${std}\\b`).test(content)) {
      matches.add(std);
    }
  }
  return Array.from(matches);
}

/**
 * Builds a fast local metadata dependency graph across Apex classes/triggers, Flows,
 * Validation Rules, Permission Sets, and Lightning Web Components.
 */
export async function buildLocalDependencyGraph(workspaceRoot: string): Promise<MetadataDependencyGraph> {
  const graph: MetadataDependencyGraph = { nodes: new Map(), edges: [] };
  const sfdx = await loadSfdxProjectInfo(workspaceRoot).catch(() => ({ packagePrefixes: ['force-app'] }));
  const allFiles: string[] = [];
  for (const pkgPath of sfdx.packagePrefixes) {
    await walkFiles(path.resolve(workspaceRoot, pkgPath), workspaceRoot, allFiles);
  }
  if (allFiles.length === 0) {
    await walkFiles(workspaceRoot, workspaceRoot, allFiles);
  }

  const apexClassNames = new Set<string>();
  const apexFiles: Array<{ rel: string; name: string; content: string; isTest: boolean }> = [];

  for (const rel of allFiles) {
    if (rel.endsWith('.cls')) {
      const name = path.basename(rel, '.cls');
      const content = await fs.readFile(path.join(workspaceRoot, rel), 'utf-8').catch(() => '');
      const isTest = /@isTest\b/i.test(content) || /Test$/i.test(name);
      apexClassNames.add(name);
      apexFiles.push({ rel, name, content, isTest });
      addNode(graph, {
        id: `ApexClass:${name}`,
        name,
        kind: 'ApexClass',
        filePath: rel,
        isTestClass: isTest,
      });
    } else if (rel.endsWith('.trigger')) {
      const name = path.basename(rel, '.trigger');
      const content = await fs.readFile(path.join(workspaceRoot, rel), 'utf-8').catch(() => '');
      const onMatch = content.match(/\btrigger\s+[A-Za-z0-9_]+\s+on\s+([A-Za-z0-9_]+)/i);
      const sobject = onMatch?.[1];
      addNode(graph, {
        id: `ApexTrigger:${name}`,
        name,
        kind: 'ApexTrigger',
        filePath: rel,
        sobject,
      });
      if (sobject) {
        addNode(graph, { id: `SObject:${sobject}`, name: sobject, kind: 'SObject' });
        addEdge(graph, { from: `ApexTrigger:${name}`, to: `SObject:${sobject}`, kind: 'triggers-on' });
      }
      apexFiles.push({ rel, name: `TRIGGER:${name}`, content, isTest: false });
    } else if (rel.endsWith('.flow-meta.xml')) {
      const name = path.basename(rel, '.flow-meta.xml');
      const content = await fs.readFile(path.join(workspaceRoot, rel), 'utf-8').catch(() => '');
      addNode(graph, { id: `Flow:${name}`, name, kind: 'Flow', filePath: rel });
      for (const m of content.matchAll(/<actionName>([^<]+)<\/actionName>/g)) {
        const clsName = m[1].trim();
        addNode(graph, { id: `ApexClass:${clsName}`, name: clsName, kind: 'ApexClass' });
        addEdge(graph, { from: `Flow:${name}`, to: `ApexClass:${clsName}`, kind: 'invokes-apex' });
      }
      for (const m of content.matchAll(/<object>([^<]+)<\/object>/g)) {
        const obj = m[1].trim();
        addNode(graph, { id: `SObject:${obj}`, name: obj, kind: 'SObject' });
        addEdge(graph, { from: `Flow:${name}`, to: `SObject:${obj}`, kind: 'references-object' });
      }
    } else if (rel.endsWith('.validationRule-meta.xml')) {
      const name = path.basename(rel, '.validationRule-meta.xml');
      const objMatch = rel.match(/\/objects\/([^/]+)\/validationRules\//);
      const sobject = objMatch?.[1];
      addNode(graph, {
        id: `ValidationRule:${sobject ? `${sobject}.${name}` : name}`,
        name: sobject ? `${sobject}.${name}` : name,
        kind: 'ValidationRule',
        filePath: rel,
        sobject,
      });
      if (sobject) {
        addNode(graph, { id: `SObject:${sobject}`, name: sobject, kind: 'SObject' });
        addEdge(graph, {
          from: `ValidationRule:${sobject}.${name}`,
          to: `SObject:${sobject}`,
          kind: 'references-object',
        });
      }
    } else if (rel.endsWith('.permissionset-meta.xml')) {
      const name = path.basename(rel, '.permissionset-meta.xml');
      const content = await fs.readFile(path.join(workspaceRoot, rel), 'utf-8').catch(() => '');
      addNode(graph, { id: `PermissionSet:${name}`, name, kind: 'PermissionSet', filePath: rel });
      for (const m of content.matchAll(/<apexClass>([^<]+)<\/apexClass>/g)) {
        const clsName = m[1].trim();
        addNode(graph, { id: `ApexClass:${clsName}`, name: clsName, kind: 'ApexClass' });
        addEdge(graph, { from: `PermissionSet:${name}`, to: `ApexClass:${clsName}`, kind: 'calls' });
      }
      for (const m of content.matchAll(/<object>([^<]+)<\/object>/g)) {
        const obj = m[1].trim();
        addNode(graph, { id: `SObject:${obj}`, name: obj, kind: 'SObject' });
        addEdge(graph, { from: `PermissionSet:${name}`, to: `SObject:${obj}`, kind: 'references-object' });
      }
    } else if (/\/lwc\/([^/]+)\/\1\.js$/.test(rel)) {
      const m = rel.match(/\/lwc\/([^/]+)\//);
      const name = m?.[1] ?? path.basename(rel, '.js');
      const content = await fs.readFile(path.join(workspaceRoot, rel), 'utf-8').catch(() => '');
      addNode(graph, { id: `LightningComponentBundle:${name}`, name, kind: 'LightningComponentBundle', filePath: rel });
      for (const imp of content.matchAll(/@salesforce\/apex\/([A-Za-z0-9_]+)\./g)) {
        const clsName = imp[1];
        addNode(graph, { id: `ApexClass:${clsName}`, name: clsName, kind: 'ApexClass' });
        addEdge(graph, {
          from: `LightningComponentBundle:${name}`,
          to: `ApexClass:${clsName}`,
          kind: 'imports-apex',
        });
      }
      for (const imp of content.matchAll(/@salesforce\/schema\/([A-Za-z0-9_]+)(?:\.|\b)/g)) {
        const obj = imp[1];
        addNode(graph, { id: `SObject:${obj}`, name: obj, kind: 'SObject' });
        addEdge(graph, {
          from: `LightningComponentBundle:${name}`,
          to: `SObject:${obj}`,
          kind: 'references-object',
        });
      }
    }
  }

  for (const item of apexFiles) {
    const fromId = item.name.startsWith('TRIGGER:')
      ? `ApexTrigger:${item.name.slice('TRIGGER:'.length)}`
      : `ApexClass:${item.name}`;

    for (const targetClass of apexClassNames) {
      if (targetClass === item.name) continue;
      if (new RegExp(`\\b${targetClass}\\b`).test(item.content)) {
        addEdge(graph, {
          from: fromId,
          to: `ApexClass:${targetClass}`,
          kind: item.isTest ? 'tests' : 'calls',
        });
      }
    }

    for (const sobj of extractSObjectMentions(item.content)) {
      addNode(graph, { id: `SObject:${sobj}`, name: sobj, kind: 'SObject' });
      addEdge(graph, { from: fromId, to: `SObject:${sobj}`, kind: 'references-object' });
    }
  }

  return graph;
}

/**
 * Optionally enriches a local dependency graph using Salesforce Tooling API
 * `MetadataComponentDependency` against a connected sandbox org.
 */
export async function enrichGraphFromToolingApi(
  workspaceRoot: string,
  targetOrg: string,
  graph: MetadataDependencyGraph,
  componentNames: string[]
): Promise<number> {
  const safeNames = componentNames
    .map((n) => n.replace(/[^A-Za-z0-9_]/g, ''))
    .filter(Boolean)
    .slice(0, 20);
  if (safeNames.length === 0) {
    return 0;
  }

  const inClause = safeNames.map((n) => `'${n}'`).join(', ');
  const soql =
    `SELECT MetadataComponentName, MetadataComponentType, RefMetadataComponentName, RefMetadataComponentType ` +
    `FROM MetadataComponentDependency ` +
    `WHERE RefMetadataComponentName IN (${inClause}) OR MetadataComponentName IN (${inClause}) LIMIT 200`;

  const res = await execSf(
    ['data', 'query', '--use-tooling-api', '--query', soql, '--target-org', targetOrg, '--json'],
    workspaceRoot,
    25_000
  ).catch(() => ({ exitCode: 1, stdout: '', stderr: '' }));

  if (res.exitCode !== 0 || !res.stdout) {
    return 0;
  }

  try {
    const parsed = JSON.parse(res.stdout) as {
      result?: {
        records?: Array<{
          MetadataComponentName?: string;
          MetadataComponentType?: string;
          RefMetadataComponentName?: string;
          RefMetadataComponentType?: string;
        }>;
      };
    };
    const records = parsed.result?.records ?? [];
    let added = 0;
    for (const r of records) {
      if (!r.MetadataComponentName || !r.RefMetadataComponentName) continue;
      const fromType = (r.MetadataComponentType ?? 'ApexClass') as MetadataNodeKind;
      const toType = (r.RefMetadataComponentType ?? 'ApexClass') as MetadataNodeKind;
      const fromId = `${fromType}:${r.MetadataComponentName}`;
      const toId = `${toType}:${r.RefMetadataComponentName}`;
      addNode(graph, { id: fromId, name: r.MetadataComponentName, kind: fromType });
      addNode(graph, { id: toId, name: r.RefMetadataComponentName, kind: toType });
      addEdge(graph, { from: fromId, to: toId, kind: 'calls' });
      added++;
    }
    return added;
  } catch {
    return 0;
  }
}

/**
 * Computes the blast radius for a set of seed component names or file paths.
 */
export function computeBlastRadius(
  graph: MetadataDependencyGraph,
  seeds: string[],
  toolingEdgesCount = 0
): BlastRadiusResult {
  const seedNodeIds = new Set<string>();
  const normalizedSeeds = seeds.map((s) => s.trim()).filter(Boolean);

  for (const [id, node] of graph.nodes.entries()) {
    for (const seed of normalizedSeeds) {
      const lowerSeed = seed.toLowerCase();
      if (
        node.name.toLowerCase() === lowerSeed ||
        id.toLowerCase() === lowerSeed ||
        (node.filePath && node.filePath.toLowerCase().includes(lowerSeed))
      ) {
        seedNodeIds.add(id);
      }
    }
  }

  const callers = new Set<string>();
  const callees = new Set<string>();
  const impactedTriggers = new Set<string>();
  const impactedFlows = new Set<string>();
  const impactedValidationRules = new Set<string>();
  const impactedPermissionSets = new Set<string>();
  const impactedTestClasses = new Set<string>();
  const impactedFiles = new Set<string>();

  const collectNodeFile = (nodeId: string) => {
    const node = graph.nodes.get(nodeId);
    if (node?.filePath) impactedFiles.add(node.filePath);
  };

  for (const seedId of seedNodeIds) {
    collectNodeFile(seedId);
    const seedNode = graph.nodes.get(seedId);
    if (seedNode?.kind === 'ApexClass' && seedNode.isTestClass) {
      impactedTestClasses.add(seedNode.name);
    }
  }

  for (const edge of graph.edges) {
    if (seedNodeIds.has(edge.to)) {
      const callerNode = graph.nodes.get(edge.from);
      if (callerNode) {
        callers.add(callerNode.name);
        collectNodeFile(edge.from);
        if (callerNode.kind === 'ApexTrigger') impactedTriggers.add(callerNode.name);
        if (callerNode.kind === 'Flow') impactedFlows.add(callerNode.name);
        if (callerNode.kind === 'ValidationRule') impactedValidationRules.add(callerNode.name);
        if (callerNode.kind === 'PermissionSet') impactedPermissionSets.add(callerNode.name);
        if (callerNode.kind === 'ApexClass' && callerNode.isTestClass) {
          impactedTestClasses.add(callerNode.name);
        }
      }
    }
    if (seedNodeIds.has(edge.from)) {
      const calleeNode = graph.nodes.get(edge.to);
      if (calleeNode) {
        callees.add(calleeNode.name);
        collectNodeFile(edge.to);
      }
    }
  }

  // Second hop: if a seed is an Apex class, also include tests of its direct callers
  for (const callerName of callers) {
    const callerId = `ApexClass:${callerName}`;
    for (const edge of graph.edges) {
      if (edge.to === callerId) {
        const secondHop = graph.nodes.get(edge.from);
        if (secondHop?.kind === 'ApexClass' && secondHop.isTestClass) {
          impactedTestClasses.add(secondHop.name);
          collectNodeFile(edge.from);
        }
      }
    }
  }

  return {
    seedComponents: Array.from(seedNodeIds),
    impactedFiles: Array.from(impactedFiles).sort(),
    callers: Array.from(callers).sort(),
    callees: Array.from(callees).sort(),
    impactedTriggers: Array.from(impactedTriggers).sort(),
    impactedFlows: Array.from(impactedFlows).sort(),
    impactedValidationRules: Array.from(impactedValidationRules).sort(),
    impactedPermissionSets: Array.from(impactedPermissionSets).sort(),
    impactedTestClasses: Array.from(impactedTestClasses).sort(),
    toolingEdgesCount,
  };
}

/**
 * Extracts candidate component/SObject names from a feature request or brief text
 * and computes the project blast radius (optionally enriched via Tooling API).
 */
export async function analyzeFeatureBlastRadius(
  workspaceRoot: string,
  textHints: string[],
  devOrg?: string
): Promise<BlastRadiusResult> {
  const graph = await buildLocalDependencyGraph(workspaceRoot);
  const tokens = new Set<string>();
  const combined = textHints.join(' ');
  for (const m of combined.matchAll(/\b([A-Z][A-Za-z0-9_]{2,})\b/g)) {
    tokens.add(m[1]);
  }
  for (const m of combined.matchAll(/\b([A-Za-z][A-Za-z0-9_]*__(?:c|mdt|e|b))\b/g)) {
    tokens.add(m[1]);
  }

  let toolingEdgesCount = 0;
  if (devOrg && tokens.size > 0) {
    toolingEdgesCount = await enrichGraphFromToolingApi(workspaceRoot, devOrg, graph, Array.from(tokens));
  }

  return computeBlastRadius(graph, Array.from(tokens), toolingEdgesCount);
}

/**
 * Resolves targeted Apex test class names for `RunSpecifiedTests` based on modified files.
 */
export async function resolveTargetedTestClasses(
  workspaceRoot: string,
  modifiedFiles: string[]
): Promise<string[]> {
  const graph = await buildLocalDependencyGraph(workspaceRoot);
  const seeds = modifiedFiles.map((f) => path.basename(f).replace(/\.(cls|trigger|flow-meta\.xml|js)$/i, ''));
  const blast = computeBlastRadius(graph, seeds);
  return blast.impactedTestClasses;
}

export function formatBlastRadiusForPrompt(blast: BlastRadiusResult): string {
  if (
    blast.seedComponents.length === 0 &&
    blast.impactedFiles.length === 0 &&
    blast.impactedTestClasses.length === 0
  ) {
    return '';
  }
  const lines = ['METADATA BLAST RADIUS & DEPENDENCY GRAPH:'];
  if (blast.seedComponents.length > 0) {
    lines.push(`- Matched Components: ${blast.seedComponents.join(', ')}`);
  }
  if (blast.callers.length > 0) {
    lines.push(`- Direct Callers / Dependents: ${blast.callers.join(', ')}`);
  }
  if (blast.impactedTriggers.length > 0) {
    lines.push(`- Impacted Triggers: ${blast.impactedTriggers.join(', ')}`);
  }
  if (blast.impactedFlows.length > 0) {
    lines.push(`- Impacted Flows: ${blast.impactedFlows.join(', ')}`);
  }
  if (blast.impactedValidationRules.length > 0) {
    lines.push(`- Impacted Validation Rules: ${blast.impactedValidationRules.join(', ')}`);
  }
  if (blast.impactedPermissionSets.length > 0) {
    lines.push(`- Impacted Permission Sets: ${blast.impactedPermissionSets.join(', ')}`);
  }
  if (blast.impactedTestClasses.length > 0) {
    lines.push(`- Impacted Apex Test Classes (for RunSpecifiedTests): ${blast.impactedTestClasses.join(', ')}`);
  }
  if (blast.impactedFiles.length > 0) {
    lines.push(`- Existing Impacted Files (include in allowedFiles if modified or inspected): ${blast.impactedFiles.join(', ')}`);
  }
  if (blast.toolingEdgesCount > 0) {
    lines.push(`- Tooling API MetadataComponentDependency edges merged: ${blast.toolingEdgesCount}`);
  }
  return lines.join('\n');
}
