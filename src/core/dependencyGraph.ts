import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { analyzeApexAst } from '../utils/apexAst';
import { execGit, execSf } from '../utils/processRunner';
import { loadSfdxProjectInfo } from '../utils/sfdxProject';

export type MetadataNodeKind =
  | 'ApexClass'
  | 'ApexTrigger'
  | 'Flow'
  | 'ValidationRule'
  | 'PermissionSet'
  | 'Profile'
  | 'CustomField'
  | 'LightningComponentBundle'
  | 'GenAiPlanner'
  | 'GenAiPlugin'
  | 'GenAiFunction'
  | 'GenAiPromptTemplate'
  | 'SObject';

export interface DependencyEdge {
  from: string;
  to: string;
  kind: 'calls' | 'tests' | 'triggers-on' | 'references-object' | 'invokes-apex' | 'imports-apex';
}

export type MetadataEdge = DependencyEdge;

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

const edgeKeySets = new WeakMap<MetadataDependencyGraph, Set<string>>();

interface AdjacencyIndex {
  edgeCount: number;
  outgoing: Map<string, DependencyEdge[]>;
  incoming: Map<string, DependencyEdge[]>;
}

const adjacencyCache = new WeakMap<MetadataDependencyGraph, AdjacencyIndex>();

function appendToAdjacency(index: AdjacencyIndex, edge: DependencyEdge): void {
  let outList = index.outgoing.get(edge.from);
  if (!outList) {
    outList = [];
    index.outgoing.set(edge.from, outList);
  }
  outList.push(edge);

  let inList = index.incoming.get(edge.to);
  if (!inList) {
    inList = [];
    index.incoming.set(edge.to, inList);
  }
  inList.push(edge);
}

/**
 * Returns lazily-built, WeakMap-cached outgoing and incoming adjacency maps
 * for O(1) edge neighborhood lookups per node. Automatically rebuilds if
 * `graph.edges` was mutated externally.
 */
export function getAdjacencyMaps(graph: MetadataDependencyGraph): {
  outgoing: Map<string, DependencyEdge[]>;
  incoming: Map<string, DependencyEdge[]>;
} {
  let cached = adjacencyCache.get(graph);
  if (!cached || cached.edgeCount !== graph.edges.length) {
    const outgoing = new Map<string, DependencyEdge[]>();
    const incoming = new Map<string, DependencyEdge[]>();
    const next: AdjacencyIndex = { edgeCount: graph.edges.length, outgoing, incoming };
    for (const edge of graph.edges) {
      appendToAdjacency(next, edge);
    }
    adjacencyCache.set(graph, next);
    cached = next;
  }
  return { outgoing: cached.outgoing, incoming: cached.incoming };
}

function getEdgeKeySet(graph: MetadataDependencyGraph): Set<string> {
  let set = edgeKeySets.get(graph);
  if (!set) {
    set = new Set<string>();
    for (const e of graph.edges) {
      set.add(`${e.from}\0${e.to}\0${e.kind}`);
    }
    edgeKeySets.set(graph, set);
  }
  return set;
}

function addEdge(graph: MetadataDependencyGraph, edge: DependencyEdge): void {
  if (edge.from === edge.to) {
    return;
  }
  const key = `${edge.from}\0${edge.to}\0${edge.kind}`;
  const keySet = getEdgeKeySet(graph);
  if (!keySet.has(key)) {
    keySet.add(key);
    graph.edges.push(edge);
    const cachedAdj = adjacencyCache.get(graph);
    if (cachedAdj) {
      if (cachedAdj.edgeCount === graph.edges.length - 1) {
        appendToAdjacency(cachedAdj, edge);
        cachedAdj.edgeCount = graph.edges.length;
      } else {
        adjacencyCache.delete(graph);
      }
    }
  }
}

function kebabToCamelCase(kebab: string): string {
  return kebab.toLowerCase().replace(/-([a-z0-9])/g, (_, ch: string) => ch.toUpperCase());
}

const STD_SOBJECTS = new Set([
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
]);
const CUSTOM_SOBJECT_REGEX = /^[A-Za-z][A-Za-z0-9_]*__(?:c|mdt|e|b)$/;
const IDENTIFIER_TOKEN_REGEX = /\b[A-Za-z_][A-Za-z0-9_]*\b/g;

export interface AtlasIntelligenceIndex {
  symbols?: Array<{
    name?: string;
    kind?: string;
    filePath?: string;
    sobject?: string;
    isTest?: boolean;
    references?: string[];
  }>;
  classes?: Record<string, { filePath?: string; isTest?: boolean; references?: string[]; sobjects?: string[] }>;
  dependencies?: Array<{ from?: string; to?: string; kind?: DependencyEdge['kind'] }>;
}

/**
 * Loads `.vscode/sf-intelligence-index.json` when available and merges its indexed
 * symbols and dependency edges into the metadata dependency graph.
 */
export async function mergeAtlasIntelligenceIndex(
  workspaceRoot: string,
  graph: MetadataDependencyGraph
): Promise<number> {
  const indexPath = path.join(workspaceRoot, '.vscode', 'sf-intelligence-index.json');
  let raw: string;
  try {
    raw = await fs.readFile(indexPath, 'utf-8');
  } catch {
    return 0;
  }

  let parsed: AtlasIntelligenceIndex;
  try {
    parsed = JSON.parse(raw) as AtlasIntelligenceIndex;
  } catch {
    return 0;
  }

  let mergedCount = 0;

  if (Array.isArray(parsed.symbols)) {
    for (const sym of parsed.symbols) {
      if (!sym?.name) continue;
      const kind = (sym.kind as MetadataNodeKind) || 'ApexClass';
      const nodeId = sym.name.includes(':') ? sym.name : `${kind}:${sym.name}`;
      const shortName = sym.name.includes(':') ? sym.name.split(':')[1] : sym.name;
      addNode(graph, {
        id: nodeId,
        name: shortName,
        kind,
        ...(sym.filePath ? { filePath: sym.filePath.replace(/\\/g, '/') } : {}),
        ...(sym.isTest !== undefined ? { isTestClass: sym.isTest } : {}),
        ...(sym.sobject ? { sobject: sym.sobject } : {}),
      });
      mergedCount++;

      if (sym.sobject) {
        addNode(graph, { id: `SObject:${sym.sobject}`, name: sym.sobject, kind: 'SObject' });
        addEdge(graph, {
          from: nodeId,
          to: `SObject:${sym.sobject}`,
          kind: kind === 'ApexTrigger' ? 'triggers-on' : 'references-object',
        });
      }

      for (const ref of sym.references ?? []) {
        const refId = ref.includes(':') ? ref : `ApexClass:${ref}`;
        const [refKind, refName] = refId.split(':') as [MetadataNodeKind, string];
        addNode(graph, { id: refId, name: refName, kind: refKind });
        addEdge(graph, {
          from: nodeId,
          to: refId,
          kind: sym.isTest ? 'tests' : 'calls',
        });
      }
    }
  }

  if (parsed.classes && typeof parsed.classes === 'object') {
    for (const [clsName, info] of Object.entries(parsed.classes)) {
      if (!clsName || !info) continue;
      const fromId = `ApexClass:${clsName}`;
      addNode(graph, {
        id: fromId,
        name: clsName,
        kind: 'ApexClass',
        ...(info.filePath ? { filePath: info.filePath.replace(/\\/g, '/') } : {}),
        ...(info.isTest !== undefined ? { isTestClass: info.isTest } : {}),
      });
      mergedCount++;
      for (const target of info.references ?? []) {
        const toId = target.includes(':') ? target : `ApexClass:${target}`;
        const [tKind, tName] = toId.split(':') as [MetadataNodeKind, string];
        addNode(graph, { id: toId, name: tName, kind: tKind });
        addEdge(graph, { from: fromId, to: toId, kind: info.isTest ? 'tests' : 'calls' });
      }
      for (const sobj of info.sobjects ?? []) {
        addNode(graph, { id: `SObject:${sobj}`, name: sobj, kind: 'SObject' });
        addEdge(graph, { from: fromId, to: `SObject:${sobj}`, kind: 'references-object' });
      }
    }
  }

  if (Array.isArray(parsed.dependencies)) {
    for (const dep of parsed.dependencies) {
      if (!dep?.from || !dep?.to) continue;
      const fromId = dep.from.includes(':') ? dep.from : `ApexClass:${dep.from}`;
      const toId = dep.to.includes(':') ? dep.to : `ApexClass:${dep.to}`;
      const [fKind, fName] = fromId.split(':') as [MetadataNodeKind, string];
      const [tKind, tName] = toId.split(':') as [MetadataNodeKind, string];
      addNode(graph, { id: fromId, name: fName, kind: fKind });
      addNode(graph, { id: toId, name: tName, kind: tKind });
      addEdge(graph, { from: fromId, to: toId, kind: dep.kind ?? 'calls' });
      mergedCount++;
    }
  }

  return mergedCount;
}
interface CachedGraphEntry {
  cacheKey: string;
  builtAt: number;
  graph: MetadataDependencyGraph;
}

const GRAPH_CACHE = new Map<string, CachedGraphEntry>();
const GRAPH_CACHE_TTL_MS = 30_000;

export function clearDependencyGraphCache(): void {
  GRAPH_CACHE.clear();
}

async function computeWorkspaceGraphCacheKey(workspaceRoot: string): Promise<string> {
  const [headRes, statusRes] = await Promise.all([
    execGit(['rev-parse', 'HEAD'], workspaceRoot).catch(() => ({ exitCode: 1, stdout: '', stderr: '' })),
    execGit(['status', '--porcelain'], workspaceRoot).catch(() => ({ exitCode: 1, stdout: '', stderr: '' })),
  ]);
  if (headRes.exitCode !== 0) {
    return `nogit:${Math.floor(Date.now() / 5_000)}`;
  }
  return `${headRes.stdout.trim()}|${statusRes.stdout.trim()}`;
}

function cloneDependencyGraph(graph: MetadataDependencyGraph): MetadataDependencyGraph {
  return {
    nodes: new Map(graph.nodes),
    edges: [...graph.edges],
  };
}

/**
 * Builds a fast local metadata dependency graph across Apex classes/triggers, Flows,
 * Validation Rules, Permission Sets, Agentforce GenAi metadata, and Lightning Web Components,
 * using Apex AST comment/string-stripping and `.vscode/sf-intelligence-index.json` when available.
 * Caches the graph in-memory by Git HEAD + working tree status for rapid enterprise reuse.
 */
export async function buildLocalDependencyGraph(workspaceRoot: string): Promise<MetadataDependencyGraph> {
  const absRoot = path.resolve(workspaceRoot);
  const cacheKey = await computeWorkspaceGraphCacheKey(absRoot);
  const cached = GRAPH_CACHE.get(absRoot);
  if (cached && cached.cacheKey === cacheKey && Date.now() - cached.builtAt < GRAPH_CACHE_TTL_MS) {
    return cloneDependencyGraph(cached.graph);
  }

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
  const apexFiles: Array<{ rel: string; name: string; strippedContent: string; isTest: boolean }> = [];

  const fileMatchesTarget = (rel: string): boolean =>
    rel.endsWith('.cls') ||
    rel.endsWith('.trigger') ||
    rel.endsWith('.genAiPlanner-meta.xml') ||
    rel.endsWith('.genAiPlannerBundle-meta.xml') ||
    rel.endsWith('.genAiPlannerBundle') ||
    rel.endsWith('.genAiPlugin-meta.xml') ||
    rel.endsWith('.genAiFunction-meta.xml') ||
    rel.endsWith('.genAiPromptTemplate-meta.xml') ||
    rel.endsWith('.flow-meta.xml') ||
    rel.endsWith('.validationRule-meta.xml') ||
    rel.endsWith('.permissionset-meta.xml') ||
    rel.endsWith('.profile-meta.xml') ||
    /\/lwc\/([^/]+)\/[^/]+\.(?:js|html)$/.test(rel);

  const filesToRead = allFiles.filter((rel) => fileMatchesTarget(rel));
  const fileContents = new Map<string, string>();
  const READ_BATCH_SIZE = 32;
  for (let i = 0; i < filesToRead.length; i += READ_BATCH_SIZE) {
    const batch = filesToRead.slice(i, i + READ_BATCH_SIZE);
    const loaded = await Promise.all(
      batch.map(async (rel) => [rel, await fs.readFile(path.join(workspaceRoot, rel), 'utf-8').catch(() => '')] as const)
    );
    for (const [rel, content] of loaded) {
      fileContents.set(rel, content);
    }
  }

  for (const rel of allFiles) {
    if (rel.endsWith('.cls')) {
      const name = path.basename(rel, '.cls');
      const rawContent = fileContents.get(rel) ?? '';
      const ast = analyzeApexAst(rawContent);
      const isTest = ast.isTestClass || /Test$/i.test(name);
      apexClassNames.add(name);
      apexFiles.push({ rel, name, strippedContent: ast.strippedSource, isTest });
      addNode(graph, {
        id: `ApexClass:${name}`,
        name,
        kind: 'ApexClass',
        filePath: rel,
        isTestClass: isTest,
      });
    } else if (rel.endsWith('.trigger')) {
      const name = path.basename(rel, '.trigger');
      const rawContent = fileContents.get(rel) ?? '';
      const ast = analyzeApexAst(rawContent);
      const onMatch = ast.strippedSource.match(/\btrigger\s+[A-Za-z0-9_]+\s+on\s+([A-Za-z0-9_]+)/i);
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
      apexFiles.push({ rel, name: `TRIGGER:${name}`, strippedContent: ast.strippedSource, isTest: false });
    } else if (
      rel.endsWith('.genAiPlanner-meta.xml') ||
      rel.endsWith('.genAiPlannerBundle-meta.xml') ||
      rel.endsWith('.genAiPlannerBundle')
    ) {
      const name = path.basename(rel).replace(/\.genAiPlanner(?:Bundle)?(?:-meta\.xml)?$/, '');
      const content = fileContents.get(rel) ?? '';
      const plannerId = `GenAiPlanner:${name}`;
      addNode(graph, { id: plannerId, name, kind: 'GenAiPlanner', filePath: rel });
      for (const m of content.matchAll(/<(?:genAiPluginName|pluginName)>\s*([^<]+?)\s*<\/(?:genAiPluginName|pluginName)>/g)) {
        const pluginName = m[1].trim();
        if (pluginName) {
          addNode(graph, { id: `GenAiPlugin:${pluginName}`, name: pluginName, kind: 'GenAiPlugin' });
          addEdge(graph, { from: plannerId, to: `GenAiPlugin:${pluginName}`, kind: 'calls' });
        }
      }
      for (const m of content.matchAll(/<(?:genAiFunctionName|functionName)>\s*([^<]+?)\s*<\/(?:genAiFunctionName|functionName)>/g)) {
        const fnName = m[1].trim();
        if (fnName) {
          addNode(graph, { id: `GenAiFunction:${fnName}`, name: fnName, kind: 'GenAiFunction' });
          addEdge(graph, { from: plannerId, to: `GenAiFunction:${fnName}`, kind: 'calls' });
        }
      }
    } else if (rel.endsWith('.genAiPlugin-meta.xml')) {
      const name = path.basename(rel, '.genAiPlugin-meta.xml');
      const content = fileContents.get(rel) ?? '';
      const pluginId = `GenAiPlugin:${name}`;
      addNode(graph, { id: pluginId, name, kind: 'GenAiPlugin', filePath: rel });
      for (const m of content.matchAll(/<(?:functionName|genAiFunctionName)>\s*([^<]+?)\s*<\/(?:functionName|genAiFunctionName)>/g)) {
        const fnName = m[1].trim();
        if (fnName) {
          addNode(graph, { id: `GenAiFunction:${fnName}`, name: fnName, kind: 'GenAiFunction' });
          addEdge(graph, { from: pluginId, to: `GenAiFunction:${fnName}`, kind: 'calls' });
        }
      }
    } else if (rel.endsWith('.genAiFunction-meta.xml')) {
      const name = path.basename(rel, '.genAiFunction-meta.xml');
      const content = fileContents.get(rel) ?? '';
      addNode(graph, { id: `GenAiFunction:${name}`, name, kind: 'GenAiFunction', filePath: rel });
      const targetMatch = content.match(/<invocationTarget>\s*([^<]+?)\s*<\/invocationTarget>/);
      const typeMatch = content.match(/<invocationTargetType>\s*([^<]+?)\s*<\/invocationTargetType>/);
      if (targetMatch) {
        const target = targetMatch[1].trim();
        const targetType = (typeMatch?.[1] ?? 'apex').toLowerCase();
        if (targetType === 'flow') {
          addNode(graph, { id: `Flow:${target}`, name: target, kind: 'Flow' });
          addEdge(graph, { from: `GenAiFunction:${name}`, to: `Flow:${target}`, kind: 'calls' });
        } else if (targetType === 'generatepromptresponse' || targetType === 'prompttemplate') {
          addNode(graph, { id: `GenAiPromptTemplate:${target}`, name: target, kind: 'GenAiPromptTemplate' });
          addEdge(graph, { from: `GenAiFunction:${name}`, to: `GenAiPromptTemplate:${target}`, kind: 'calls' });
        } else {
          addNode(graph, { id: `ApexClass:${target}`, name: target, kind: 'ApexClass' });
          addEdge(graph, { from: `GenAiFunction:${name}`, to: `ApexClass:${target}`, kind: 'invokes-apex' });
        }
      }
    } else if (rel.endsWith('.genAiPromptTemplate-meta.xml')) {
      const name = path.basename(rel, '.genAiPromptTemplate-meta.xml');
      const content = fileContents.get(rel) ?? '';
      const promptId = `GenAiPromptTemplate:${name}`;
      addNode(graph, { id: promptId, name, kind: 'GenAiPromptTemplate', filePath: rel });

      let primaryEntity: string | undefined;
      for (const m of content.matchAll(/<(?:relatedEntity|objectName)>\s*([^<]+?)\s*<\/(?:relatedEntity|objectName)>/g)) {
        const obj = m[1].trim();
        if (obj) {
          primaryEntity ??= obj;
          addNode(graph, { id: `SObject:${obj}`, name: obj, kind: 'SObject' });
          addEdge(graph, { from: promptId, to: `SObject:${obj}`, kind: 'references-object' });
        }
      }
      for (const m of content.matchAll(/sobject:\/\/([A-Za-z][A-Za-z0-9_]*)/g)) {
        const obj = m[1];
        primaryEntity ??= obj;
        addNode(graph, { id: `SObject:${obj}`, name: obj, kind: 'SObject' });
        addEdge(graph, { from: promptId, to: `SObject:${obj}`, kind: 'references-object' });
      }
      for (const m of content.matchAll(/(?:apex:\/\/|\{!\$Apex:|<(?:apexClassName|apexClass)>\s*)([A-Za-z][A-Za-z0-9_]*)/g)) {
        const clsName = m[1].trim();
        addNode(graph, { id: `ApexClass:${clsName}`, name: clsName, kind: 'ApexClass' });
        addEdge(graph, { from: promptId, to: `ApexClass:${clsName}`, kind: 'invokes-apex' });
      }
      for (const m of content.matchAll(/(?:flow:\/\/|\{!\$Flow:)([A-Za-z][A-Za-z0-9_]*)/g)) {
        const flowName = m[1].trim();
        addNode(graph, { id: `Flow:${flowName}`, name: flowName, kind: 'Flow' });
        addEdge(graph, { from: promptId, to: `Flow:${flowName}`, kind: 'calls' });
      }
      for (const m of content.matchAll(/\{!\$Input:([A-Za-z][A-Za-z0-9_]*)\.([A-Za-z][A-Za-z0-9_]*)\}/g)) {
        const inputObj = m[1];
        const fieldName = m[2];
        const resolvedObj =
          STD_SOBJECTS.has(inputObj) || CUSTOM_SOBJECT_REGEX.test(inputObj)
            ? inputObj
            : primaryEntity;
        if (resolvedObj) {
          addNode(graph, { id: `SObject:${resolvedObj}`, name: resolvedObj, kind: 'SObject' });
          addEdge(graph, { from: promptId, to: `SObject:${resolvedObj}`, kind: 'references-object' });
          if (fieldName.endsWith('__c')) {
            const fieldId = `CustomField:${resolvedObj}.${fieldName}`;
            addNode(graph, { id: fieldId, name: `${resolvedObj}.${fieldName}`, kind: 'CustomField', sobject: resolvedObj });
            addEdge(graph, { from: promptId, to: fieldId, kind: 'references-object' });
          }
        }
      }
    } else if (rel.endsWith('.flow-meta.xml')) {
      const name = path.basename(rel, '.flow-meta.xml');
      const content = fileContents.get(rel) ?? '';
      addNode(graph, { id: `Flow:${name}`, name, kind: 'Flow', filePath: rel });
      const contentWithoutActionCalls = content.replace(/<actionCalls>[\s\S]*?<\/actionCalls>/g, (block) => {
        const actionType = block.match(/<actionType>\s*([^<]+?)\s*<\/actionType>/)?.[1]?.trim().toLowerCase();
        const actionName = block.match(/<actionName>\s*([^<]+?)\s*<\/actionName>/)?.[1]?.trim();
        if (actionName && (actionType === 'apex' || (!actionType && apexClassNames.has(actionName)))) {
          addNode(graph, { id: `ApexClass:${actionName}`, name: actionName, kind: 'ApexClass' });
          addEdge(graph, { from: `Flow:${name}`, to: `ApexClass:${actionName}`, kind: 'invokes-apex' });
        }
        return '';
      });
      for (const m of contentWithoutActionCalls.matchAll(/<actionName>([^<]+)<\/actionName>/g)) {
        const clsName = m[1].trim();
        addNode(graph, { id: `ApexClass:${clsName}`, name: clsName, kind: 'ApexClass' });
        addEdge(graph, { from: `Flow:${name}`, to: `ApexClass:${clsName}`, kind: 'invokes-apex' });
      }
      for (const sub of content.matchAll(/<subflows>[\s\S]*?<flowName>\s*([^<]+?)\s*<\/flowName>[\s\S]*?<\/subflows>/g)) {
        const subFlow = sub[1].trim();
        if (subFlow) {
          addNode(graph, { id: `Flow:${subFlow}`, name: subFlow, kind: 'Flow' });
          addEdge(graph, { from: `Flow:${name}`, to: `Flow:${subFlow}`, kind: 'calls' });
        }
      }
      for (const m of content.matchAll(/<object>([^<]+)<\/object>/g)) {
        const obj = m[1].trim();
        addNode(graph, { id: `SObject:${obj}`, name: obj, kind: 'SObject' });
        addEdge(graph, { from: `Flow:${name}`, to: `SObject:${obj}`, kind: 'references-object' });
      }
      for (const m of content.matchAll(/\b([A-Za-z][A-Za-z0-9_]*__mdt)\b/g)) {
        const mdt = m[1];
        addNode(graph, { id: `SObject:${mdt}`, name: mdt, kind: 'SObject' });
        addEdge(graph, { from: `Flow:${name}`, to: `SObject:${mdt}`, kind: 'references-object' });
      }
    } else if (rel.endsWith('.field-meta.xml')) {
      const objMatch = rel.match(/\/objects\/([^/]+)\/fields\//);
      const sobject = objMatch?.[1];
      const fieldName = path.basename(rel, '.field-meta.xml');
      if (sobject) {
        addNode(graph, { id: `SObject:${sobject}`, name: sobject, kind: 'SObject' });
        const fieldId = `CustomField:${sobject}.${fieldName}`;
        addNode(graph, {
          id: fieldId,
          name: `${sobject}.${fieldName}`,
          kind: 'CustomField',
          filePath: rel,
          sobject,
        });
        addEdge(graph, { from: fieldId, to: `SObject:${sobject}`, kind: 'references-object' });
      }
    } else if (rel.endsWith('.validationRule-meta.xml')) {
      const name = path.basename(rel, '.validationRule-meta.xml');
      const objMatch = rel.match(/\/objects\/([^/]+)\/validationRules\//);
      const sobject = objMatch?.[1];
      const vrId = `ValidationRule:${sobject ? `${sobject}.${name}` : name}`;
      const content = fileContents.get(rel) ?? '';
      addNode(graph, {
        id: vrId,
        name: sobject ? `${sobject}.${name}` : name,
        kind: 'ValidationRule',
        filePath: rel,
        sobject,
      });
      if (sobject) {
        addNode(graph, { id: `SObject:${sobject}`, name: sobject, kind: 'SObject' });
        addEdge(graph, {
          from: vrId,
          to: `SObject:${sobject}`,
          kind: 'references-object',
        });
      }
      const formulaMatch = content.match(/<errorConditionFormula>([\s\S]*?)<\/errorConditionFormula>/);
      if (formulaMatch) {
        const formula = formulaMatch[1];
        for (const mdtMatch of formula.matchAll(/\b([A-Za-z][A-Za-z0-9_]*__mdt)\b/g)) {
          const mdt = mdtMatch[1];
          addNode(graph, { id: `SObject:${mdt}`, name: mdt, kind: 'SObject' });
          addEdge(graph, { from: vrId, to: `SObject:${mdt}`, kind: 'references-object' });
        }
        // Cross-object custom relationship references (e.g. Parent_Obj__r.Status__c)
        const crossObjectFieldMatches = new Set<string>();
        for (const relMatch of formula.matchAll(/\b([A-Za-z][A-Za-z0-9_]*)__r\.([A-Za-z][A-Za-z0-9_]*__c)\b/g)) {
          const relObj = `${relMatch[1]}__c`;
          const relField = relMatch[2];
          crossObjectFieldMatches.add(relField);
          addNode(graph, { id: `SObject:${relObj}`, name: relObj, kind: 'SObject' });
          addEdge(graph, { from: vrId, to: `SObject:${relObj}`, kind: 'references-object' });
          const relFieldId = `CustomField:${relObj}.${relField}`;
          addNode(graph, { id: relFieldId, name: `${relObj}.${relField}`, kind: 'CustomField', sobject: relObj });
          addEdge(graph, { from: vrId, to: relFieldId, kind: 'references-object' });
        }
        const seenFields = new Set<string>();
        for (const fieldMatch of formula.matchAll(/\b([A-Za-z][A-Za-z0-9_]*__c)\b/g)) {
          const fieldRef = fieldMatch[1];
          if (seenFields.has(fieldRef) || crossObjectFieldMatches.has(fieldRef)) continue;
          seenFields.add(fieldRef);
          const fieldId = sobject ? `CustomField:${sobject}.${fieldRef}` : `CustomField:${fieldRef}`;
          const fieldLabel = sobject ? `${sobject}.${fieldRef}` : fieldRef;
          addNode(graph, {
            id: fieldId,
            name: fieldLabel,
            kind: 'CustomField',
            ...(sobject ? { sobject } : {}),
          });
          addEdge(graph, { from: vrId, to: fieldId, kind: 'references-object' });
        }
      }
    } else if (rel.endsWith('.permissionset-meta.xml')) {
      const name = path.basename(rel, '.permissionset-meta.xml');
      const content = fileContents.get(rel) ?? '';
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
    } else if (rel.endsWith('.profile-meta.xml')) {
      const name = path.basename(rel, '.profile-meta.xml');
      const content = fileContents.get(rel) ?? '';
      const profileId = `Profile:${name}`;
      addNode(graph, { id: profileId, name, kind: 'Profile', filePath: rel });
      for (const block of content.matchAll(/<classAccesses>([\s\S]*?)<\/classAccesses>/g)) {
        const inner = block[1];
        if (/<enabled>\s*false\s*<\/enabled>/i.test(inner)) continue;
        const clsName = inner.match(/<apexClass>\s*([^<]+?)\s*<\/apexClass>/)?.[1]?.trim();
        if (clsName) {
          addNode(graph, { id: `ApexClass:${clsName}`, name: clsName, kind: 'ApexClass' });
          addEdge(graph, { from: profileId, to: `ApexClass:${clsName}`, kind: 'calls' });
        }
      }
      for (const block of content.matchAll(/<objectPermissions>([\s\S]*?)<\/objectPermissions>/g)) {
        const obj = block[1].match(/<object>\s*([^<]+?)\s*<\/object>/)?.[1]?.trim();
        if (obj) {
          addNode(graph, { id: `SObject:${obj}`, name: obj, kind: 'SObject' });
          addEdge(graph, { from: profileId, to: `SObject:${obj}`, kind: 'references-object' });
        }
      }
      for (const block of content.matchAll(/<fieldPermissions>([\s\S]*?)<\/fieldPermissions>/g)) {
        const fieldFull = block[1].match(/<field>\s*([^<]+?)\s*<\/field>/)?.[1]?.trim();
        if (fieldFull) {
          const dotIdx = fieldFull.indexOf('.');
          const sobject = dotIdx !== -1 ? fieldFull.slice(0, dotIdx) : undefined;
          const fieldId = `CustomField:${fieldFull}`;
          addNode(graph, {
            id: fieldId,
            name: fieldFull,
            kind: 'CustomField',
            ...(sobject ? { sobject } : {}),
          });
          addEdge(graph, { from: profileId, to: fieldId, kind: 'references-object' });
          if (sobject) {
            addNode(graph, { id: `SObject:${sobject}`, name: sobject, kind: 'SObject' });
            addEdge(graph, { from: profileId, to: `SObject:${sobject}`, kind: 'references-object' });
          }
        }
      }
    } else if (/\/lwc\/([^/]+)\/[^/]+\.js$/.test(rel)) {
      const m = rel.match(/\/lwc\/([^/]+)\/([^/]+)\.js$/);
      const name = m?.[1] ?? path.basename(rel, '.js');
      const fileStem = m?.[2] ?? name;
      const isPrimaryJs = fileStem === name;
      const content = fileContents.get(rel) ?? '';
      addNode(graph, {
        id: `LightningComponentBundle:${name}`,
        name,
        kind: 'LightningComponentBundle',
        ...(isPrimaryJs ? { filePath: rel } : {}),
      });
      for (const imp of content.matchAll(/@salesforce\/apex\/([A-Za-z0-9_]+)\./g)) {
        const clsName = imp[1];
        addNode(graph, { id: `ApexClass:${clsName}`, name: clsName, kind: 'ApexClass' });
        addEdge(graph, {
          from: `LightningComponentBundle:${name}`,
          to: `ApexClass:${clsName}`,
          kind: 'imports-apex',
        });
      }
      for (const imp of content.matchAll(/@salesforce\/schema\/([A-Za-z0-9_]+)(?:\.([A-Za-z0-9_]+))?/g)) {
        const obj = imp[1];
        const field = imp[2];
        addNode(graph, { id: `SObject:${obj}`, name: obj, kind: 'SObject' });
        addEdge(graph, {
          from: `LightningComponentBundle:${name}`,
          to: `SObject:${obj}`,
          kind: 'references-object',
        });
        if (field && field.endsWith('__c')) {
          const fieldId = `CustomField:${obj}.${field}`;
          addNode(graph, { id: fieldId, name: `${obj}.${field}`, kind: 'CustomField', sobject: obj });
          addEdge(graph, {
            from: `LightningComponentBundle:${name}`,
            to: fieldId,
            kind: 'references-object',
          });
        }
      }
    } else if (/\/lwc\/([^/]+)\/[^/]+\.html$/.test(rel)) {
      const m = rel.match(/\/lwc\/([^/]+)\/[^/]+\.html$/);
      const name = m?.[1] ?? path.basename(rel, '.html');
      const content = fileContents.get(rel) ?? '';
      const lwcId = `LightningComponentBundle:${name}`;
      addNode(graph, { id: lwcId, name, kind: 'LightningComponentBundle' });
      for (const tag of content.matchAll(/<c-([a-z][a-z0-9-]*)(?=[\s/>])/gi)) {
        const childName = kebabToCamelCase(tag[1]);
        if (childName && childName !== name) {
          const childId = `LightningComponentBundle:${childName}`;
          addNode(graph, { id: childId, name: childName, kind: 'LightningComponentBundle' });
          addEdge(graph, { from: lwcId, to: childId, kind: 'calls' });
        }
      }
    }
  }

  for (const item of apexFiles) {
    const fromId = item.name.startsWith('TRIGGER:')
      ? `ApexTrigger:${item.name.slice('TRIGGER:'.length)}`
      : `ApexClass:${item.name}`;

    const seenTokens = new Set<string>();
    for (const m of item.strippedContent.matchAll(IDENTIFIER_TOKEN_REGEX)) {
      const token = m[0];
      if (seenTokens.has(token)) continue;
      seenTokens.add(token);

      if (token !== item.name && apexClassNames.has(token)) {
        addEdge(graph, {
          from: fromId,
          to: `ApexClass:${token}`,
          kind: item.isTest ? 'tests' : 'calls',
        });
      }
      if (STD_SOBJECTS.has(token) || CUSTOM_SOBJECT_REGEX.test(token)) {
        addNode(graph, { id: `SObject:${token}`, name: token, kind: 'SObject' });
        addEdge(graph, { from: fromId, to: `SObject:${token}`, kind: 'references-object' });
      }
    }
  }

  await mergeAtlasIntelligenceIndex(workspaceRoot, graph);

  GRAPH_CACHE.set(absRoot, {
    cacheKey,
    builtAt: Date.now(),
    graph: cloneDependencyGraph(graph),
  });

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
  const safeNames = Array.from(
    new Set(
      componentNames
        .map((n) => n.replace(/[^A-Za-z0-9_]/g, ''))
        .filter(Boolean)
    )
  );
  if (safeNames.length === 0) {
    return 0;
  }

  let totalAdded = 0;
  const CHUNK_SIZE = 20;
  for (let i = 0; i < safeNames.length; i += CHUNK_SIZE) {
    const chunk = safeNames.slice(i, i + CHUNK_SIZE);
    const inClause = chunk.map((n) => `'${n}'`).join(', ');
    const soql =
      `SELECT MetadataComponentName, MetadataComponentType, RefMetadataComponentName, RefMetadataComponentType ` +
      `FROM MetadataComponentDependency ` +
      `WHERE RefMetadataComponentName IN (${inClause}) OR MetadataComponentName IN (${inClause}) LIMIT 1000`;

    const res = await execSf(
      ['data', 'query', '--use-tooling-api', '--query', soql, '--target-org', targetOrg, '--json'],
      workspaceRoot,
      25_000
    ).catch(() => ({ exitCode: 1, stdout: '', stderr: '' }));

    if (res.exitCode !== 0 || !res.stdout) {
      continue;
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
      for (const r of records) {
        if (!r.MetadataComponentName || !r.RefMetadataComponentName) continue;
        const fromType = (r.MetadataComponentType ?? 'ApexClass') as MetadataNodeKind;
        const toType = (r.RefMetadataComponentType ?? 'ApexClass') as MetadataNodeKind;
        const fromId = `${fromType}:${r.MetadataComponentName}`;
        const toId = `${toType}:${r.RefMetadataComponentName}`;
        addNode(graph, { id: fromId, name: r.MetadataComponentName, kind: fromType });
        addNode(graph, { id: toId, name: r.RefMetadataComponentName, kind: toType });
        addEdge(graph, { from: fromId, to: toId, kind: 'calls' });
        totalAdded++;
      }
    } catch {
      // Ignore malformed chunk
    }
  }
  return totalAdded;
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
  const normalizedSeeds = seeds
    .map((s) => s.trim().replace(/\\/g, '/').replace(/^\/+/, ''))
    .filter(Boolean);

  for (const [id, node] of graph.nodes.entries()) {
    const lowerName = node.name.toLowerCase();
    const lowerId = id.toLowerCase();
    const lowerFilePath = node.filePath?.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
    const lowerFileBase = lowerFilePath ? path.posix.basename(lowerFilePath) : undefined;
    const lowerFileStem = lowerFileBase
      ? lowerFileBase.replace(
          /\.(cls|trigger|flow-meta\.xml|validationrule-meta\.xml|permissionset-meta\.xml|profile-meta\.xml|field-meta\.xml|genai[a-z]*-meta\.xml|js|html|css)(-meta\.xml)?$/i,
          ''
        )
      : undefined;

    for (const seed of normalizedSeeds) {
      const lowerSeed = seed.toLowerCase();
      const lowerSeedBase = path.posix.basename(lowerSeed);
      const isPathSeed = lowerSeed.includes('/') || lowerSeed.includes('.');

      if (!isPathSeed && (lowerName === lowerSeed || lowerId === lowerSeed)) {
        seedNodeIds.add(id);
        break;
      }
      if (lowerFilePath) {
        if (
          lowerFilePath === lowerSeed ||
          lowerFilePath.endsWith(`/${lowerSeed}`) ||
          (isPathSeed && lowerFileBase === lowerSeedBase) ||
          (!isPathSeed && lowerFileStem === lowerSeed)
        ) {
          seedNodeIds.add(id);
          break;
        }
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

  const { outgoing, incoming } = getAdjacencyMaps(graph);
  const directCallerIds = new Set<string>();

  for (const seedId of seedNodeIds) {
    const targetNode = graph.nodes.get(seedId);
    const inEdges = incoming.get(seedId);
    if (inEdges) {
      for (const edge of inEdges) {
        const callerNode = graph.nodes.get(edge.from);
        if (!callerNode) continue;
        // SObject nodes are shared across the entire org (e.g. Account, Opportunity).
        // Do NOT pull unrelated Apex classes or @IsTest classes into callers/impactedTestClasses
        // merely because they reference the same SObject; only surface object-level automation
        // (Triggers, ValidationRules, Flows) when an SObject itself is a seed.
        if (targetNode?.kind === 'SObject') {
          if (callerNode.kind === 'ApexTrigger') {
            impactedTriggers.add(callerNode.name);
            collectNodeFile(edge.from);
          } else if (callerNode.kind === 'Flow') {
            impactedFlows.add(callerNode.name);
            collectNodeFile(edge.from);
          } else if (callerNode.kind === 'ValidationRule') {
            impactedValidationRules.add(callerNode.name);
            collectNodeFile(edge.from);
          }
          continue;
        }

        callers.add(callerNode.name);
        collectNodeFile(edge.from);
        if (callerNode.kind !== 'SObject') {
          directCallerIds.add(edge.from);
        }
        if (callerNode.kind === 'ApexTrigger') impactedTriggers.add(callerNode.name);
        if (callerNode.kind === 'Flow') impactedFlows.add(callerNode.name);
        if (callerNode.kind === 'ValidationRule') impactedValidationRules.add(callerNode.name);
        if (callerNode.kind === 'PermissionSet') impactedPermissionSets.add(callerNode.name);
        if (callerNode.kind === 'ApexClass' && callerNode.isTestClass) {
          impactedTestClasses.add(callerNode.name);
        }
      }
    }

    const outEdges = outgoing.get(seedId);
    if (outEdges) {
      for (const edge of outEdges) {
        const calleeNode = graph.nodes.get(edge.to);
        if (calleeNode && calleeNode.kind !== 'SObject') {
          callees.add(calleeNode.name);
          collectNodeFile(edge.to);
        }
      }
    }
  }

  // Multi-hop transitive caller/test propagation (up to 3 hops, excluding shared SObject nodes)
  const visitedCallers = new Set<string>(seedNodeIds);
  for (const id of directCallerIds) {
    visitedCallers.add(id);
  }
  let frontier = directCallerIds;

  for (let hop = 0; hop < 2 && frontier.size > 0; hop++) {
    const nextFrontier = new Set<string>();
    for (const targetId of frontier) {
      const inEdges = incoming.get(targetId);
      if (!inEdges) continue;
      for (const edge of inEdges) {
        const callerNode = graph.nodes.get(edge.from);
        if (!callerNode || callerNode.kind === 'SObject') continue;
        collectNodeFile(edge.from);
        if (callerNode.kind === 'ApexClass' && callerNode.isTestClass) {
          impactedTestClasses.add(callerNode.name);
        } else if (hop === 0) {
          callers.add(callerNode.name);
        }
        if (callerNode.kind === 'ApexTrigger') impactedTriggers.add(callerNode.name);
        if (callerNode.kind === 'Flow') impactedFlows.add(callerNode.name);
        if (callerNode.kind === 'ValidationRule') impactedValidationRules.add(callerNode.name);
        if (callerNode.kind === 'PermissionSet') impactedPermissionSets.add(callerNode.name);
        if (!visitedCallers.has(edge.from)) {
          visitedCallers.add(edge.from);
          nextFrontier.add(edge.from);
        }
      }
    }
    frontier = nextFrontier;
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

const AMBIGUOUS_ENGLISH_SOBJECTS = new Set([
  'Case',
  'Order',
  'Lead',
  'Task',
  'Event',
  'User',
  'Contract',
]);
const TECHNICAL_CONTEXT_REGEX = /(?:__c|__mdt|__e|__b|\b[A-Z][a-z0-9]+[A-Z][A-Za-z0-9_]*\b)/;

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
  const knownGraphNames = new Map<string, string>();
  for (const node of graph.nodes.values()) {
    knownGraphNames.set(node.name.toLowerCase(), node.name);
  }

  const tokens = new Set<string>();
  for (const hint of textHints) {
    const trimmedHint = hint.trim();
    if (!trimmedHint) continue;
    const isShortDomainHint = trimmedHint.split(/\s+/).length <= 2;
    const hasTechnicalContext = TECHNICAL_CONTEXT_REGEX.test(trimmedHint);

    for (const m of trimmedHint.matchAll(/\b([A-Z][A-Za-z0-9_]{2,})\b/g)) {
      const candidate = m[1];
      const matched = knownGraphNames.get(candidate.toLowerCase());
      if (!matched) continue;
      if (AMBIGUOUS_ENGLISH_SOBJECTS.has(matched)) {
        const idx = m.index ?? 0;
        const inBackticks =
          idx > 0 &&
          trimmedHint[idx - 1] === '`' &&
          trimmedHint[idx + candidate.length] === '`';
        if (!isShortDomainHint && !inBackticks && !hasTechnicalContext) {
          continue;
        }
      }
      tokens.add(matched);
    }
    for (const m of trimmedHint.matchAll(/\b([A-Za-z][A-Za-z0-9_]*__(?:c|mdt|e|b))\b/g)) {
      tokens.add(m[1]);
    }
  }

  let toolingEdgesCount = 0;
  const nonSObjectTokens = Array.from(tokens).filter((t) => !STD_SOBJECTS.has(t));
  if (devOrg && nonSObjectTokens.length > 0) {
    toolingEdgesCount = await enrichGraphFromToolingApi(workspaceRoot, devOrg, graph, nonSObjectTokens);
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
  const blast = computeBlastRadius(graph, modifiedFiles);
  return blast.impactedTestClasses;
}

function formatCappedList(items: string[], max = 40): string {
  if (items.length <= max) return items.join(', ');
  return `${items.slice(0, max).join(', ')}, ... (+${items.length - max} more)`;
}

function extractFileComponentKeys(filePath: string): string[] {
  const norm = filePath.replace(/\\/g, '/');
  const keys: string[] = [];
  const base = path.posix.basename(norm);
  const stem = base.replace(
    /\.(cls|trigger|flow-meta\.xml|validationRule-meta\.xml|permissionset-meta\.xml|profile-meta\.xml|field-meta\.xml|genAi[A-Za-z]*-meta\.xml|js|html|css)(-meta\.xml)?$/i,
    ''
  );
  if (stem) {
    keys.push(stem.toLowerCase());
  }
  const vrMatch = norm.match(/\/objects\/([^/]+)\/validationRules\/([^/]+)\.validationRule-meta\.xml$/i);
  if (vrMatch) {
    keys.push(`${vrMatch[1]}.${vrMatch[2]}`.toLowerCase());
  }
  const lwcMatch = norm.match(/\/lwc\/([^/]+)\//i);
  if (lwcMatch) {
    keys.push(lwcMatch[1].toLowerCase());
  }
  return keys;
}

export interface FormatBlastRadiusOptions {
  maxPerCategory?: number;
  maxImpactedFiles?: number;
}

export function formatBlastRadiusForPrompt(
  blast: BlastRadiusResult,
  options?: FormatBlastRadiusOptions
): string {
  if (
    blast.seedComponents.length === 0 &&
    blast.impactedFiles.length === 0 &&
    blast.impactedTestClasses.length === 0
  ) {
    return '';
  }
  const maxPerCategory = options?.maxPerCategory ?? 40;
  const maxTestClasses = options?.maxPerCategory ?? 50;
  const maxImpactedFiles = options?.maxImpactedFiles ?? 60;

  const shownComponents = new Set<string>();
  const registerShown = (items: string[], limit: number) => {
    for (const item of items.slice(0, limit)) {
      const clean = item.includes(':') ? item.split(':').slice(1).join(':') : item;
      shownComponents.add(clean.toLowerCase());
    }
  };

  const lines = ['METADATA BLAST RADIUS & DEPENDENCY GRAPH:'];
  if (blast.seedComponents.length > 0) {
    registerShown(blast.seedComponents, maxPerCategory);
    lines.push(`- Matched Components: ${formatCappedList(blast.seedComponents, maxPerCategory)}`);
  }
  if (blast.callers.length > 0) {
    registerShown(blast.callers, maxPerCategory);
    lines.push(`- Direct Callers / Dependents: ${formatCappedList(blast.callers, maxPerCategory)}`);
  }
  if (blast.impactedTriggers.length > 0) {
    registerShown(blast.impactedTriggers, maxPerCategory);
    lines.push(`- Impacted Triggers: ${formatCappedList(blast.impactedTriggers, maxPerCategory)}`);
  }
  if (blast.impactedFlows.length > 0) {
    registerShown(blast.impactedFlows, maxPerCategory);
    lines.push(`- Impacted Flows: ${formatCappedList(blast.impactedFlows, maxPerCategory)}`);
  }
  if (blast.impactedValidationRules.length > 0) {
    registerShown(blast.impactedValidationRules, maxPerCategory);
    lines.push(`- Impacted Validation Rules: ${formatCappedList(blast.impactedValidationRules, maxPerCategory)}`);
  }
  if (blast.impactedPermissionSets.length > 0) {
    registerShown(blast.impactedPermissionSets, maxPerCategory);
    lines.push(`- Impacted Permission Sets: ${formatCappedList(blast.impactedPermissionSets, maxPerCategory)}`);
  }
  if (blast.impactedTestClasses.length > 0) {
    registerShown(blast.impactedTestClasses, maxTestClasses);
    lines.push(`- Impacted Apex Test Classes (for RunSpecifiedTests): ${formatCappedList(blast.impactedTestClasses, maxTestClasses)}`);
  }
  const dedupedImpactedFiles = blast.impactedFiles.filter(
    (filePath) => !extractFileComponentKeys(filePath).some((k) => shownComponents.has(k))
  );
  if (dedupedImpactedFiles.length > 0) {
    lines.push(`- Existing Impacted Files (include in allowedFiles if modified or inspected): ${formatCappedList(dedupedImpactedFiles, maxImpactedFiles)}`);
  }
  if (blast.toolingEdgesCount > 0) {
    lines.push(`- Tooling API MetadataComponentDependency edges merged: ${blast.toolingEdgesCount}`);
  }
  return lines.join('\n');
}
