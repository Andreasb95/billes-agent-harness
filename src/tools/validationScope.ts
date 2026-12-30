import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { buildLocalDependencyGraph } from '../core/dependencyGraph';
export {
  extractApexTestClassNames,
  requiresUnitTests,
  resolveEffectiveDeployTestPlan,
  type DeployTestPlan,
} from '../core/salesforceScope';

export interface ExpandedValidationScope {
  validationPaths: string[];
  addedAllowedDependencies: string[];
  unscopedLocalDependencies: string[];
}

const COMPILER_DEPENDENCY_PATTERNS: RegExp[] = [
  /\bInvalid type:\s*([A-Za-z_][A-Za-z0-9_]*)/gi,
  /\bDependent class is invalid and needs recompilation:\s*(?:Class\s+)?([A-Za-z_][A-Za-z0-9_]*)/gi,
  /\bVariable does not exist:\s*([A-Za-z_][A-Za-z0-9_]*)/gi,
  /\bField does not exist:\s*([A-Za-z_][A-Za-z0-9_]*)/gi,
  /\bInvalid field\s+[A-Za-z_][A-Za-z0-9_.]*\s+for\s+SObject\s+([A-Za-z_][A-Za-z0-9_]*)/gi,
  /\bSObject type\s+([A-Za-z_][A-Za-z0-9_]*)\s+is not supported/gi,
  /\bConstructor not defined:\s*\[([A-Za-z_][A-Za-z0-9_]*)\]/gi,
  /\bMethod does not exist or incorrect signature:[\s\S]*?\bfrom the type\s+([A-Za-z_][A-Za-z0-9_]*)/gi,
  /\bType is not visible:\s*([A-Za-z_][A-Za-z0-9_]*)/gi,
];

function isApexSourceFile(relPath: string): boolean {
  return /\.(cls|trigger)$/i.test(relPath);
}

function normalizeRel(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\/+/, '').trim();
}

async function fileExists(workspaceRoot: string, relPath: string): Promise<boolean> {
  return fs
    .stat(path.resolve(workspaceRoot, relPath))
    .then((s) => s.isFile())
    .catch(() => false);
}

const VALIDATION_NODE_KINDS = new Set([
  'ApexClass',
  'ApexTrigger',
  'Flow',
  'LightningComponentBundle',
  'PermissionSet',
  'GenAiFunction',
  'ValidationRule',
]);

const VALIDATION_EDGE_KINDS = new Set([
  'calls',
  'tests',
  'triggers-on',
  'invokes-apex',
  'imports-apex',
]);

/**
 * Expands a scoped Salesforce validation path list with referenced local metadata dependencies
 * (Apex, Triggers, Flows, LWC, PermissionSets, GenAiFunctions)
 * ONLY when those dependencies are already permitted in `allowedFiles`.
 * Local dependencies outside `allowedFiles` are never added automatically.
 */
export async function expandValidationScopeWithApexDependencies(params: {
  workspaceRoot: string;
  requestedPaths: string[];
  allowedFiles: Iterable<string>;
  includeAllowedMetadata?: boolean;
  includeAllAllowedWorkedFiles?: boolean;
}): Promise<ExpandedValidationScope> {
  const initialPaths = Array.from(new Set(params.requestedPaths.map(normalizeRel).filter(Boolean)));
  const allowedSet = new Set(Array.from(params.allowedFiles).map(normalizeRel).filter(Boolean));
  const initialSet = new Set(initialPaths);
  const validationSet = new Set(initialPaths);
  const addedAllowedDependencies: string[] = [];
  const unscopedLocalDependencies = new Set<string>();

  const graph = await buildLocalDependencyGraph(params.workspaceRoot);
  const seedNodeIds: string[] = [];

  for (const node of graph.nodes.values()) {
    if (!node.filePath || !VALIDATION_NODE_KINDS.has(node.kind)) {
      continue;
    }
    const rel = normalizeRel(node.filePath);
    if (
      initialSet.has(rel) ||
      initialPaths.some((p) => rel === p || rel.startsWith(`${p.replace(/\/+$/, '')}/`))
    ) {
      seedNodeIds.push(node.id);
    }
  }

  const visited = new Set<string>(seedNodeIds);
  const queue = [...seedNodeIds];

  while (queue.length > 0) {
    const currentId = queue.shift()!;
    for (const edge of graph.edges) {
      if (edge.from !== currentId) continue;
      if (!VALIDATION_EDGE_KINDS.has(edge.kind)) continue;

      const targetNode = graph.nodes.get(edge.to);
      if (!targetNode?.filePath) continue;
      if (!VALIDATION_NODE_KINDS.has(targetNode.kind)) continue;

      const depRel = normalizeRel(targetNode.filePath);
      if (allowedSet.has(depRel)) {
        if (!validationSet.has(depRel) && (await fileExists(params.workspaceRoot, depRel))) {
          validationSet.add(depRel);
          addedAllowedDependencies.push(depRel);
        }
        const metaRel = `${depRel}-meta.xml`;
        if (
          allowedSet.has(metaRel) &&
          !validationSet.has(metaRel) &&
          (await fileExists(params.workspaceRoot, metaRel))
        ) {
          validationSet.add(metaRel);
        }
        if (!visited.has(targetNode.id)) {
          visited.add(targetNode.id);
          queue.push(targetNode.id);
        }
      } else if (!initialSet.has(depRel)) {
        unscopedLocalDependencies.add(depRel);
      }
    }
  }

  const includeAllowedMetadata = params.includeAllowedMetadata ?? true;
  const includeAllAllowedWorkedFiles = params.includeAllAllowedWorkedFiles ?? false;

  // Ensure companion -meta.xml for requested paths and any worked-on metadata/files in allowedFiles are included
  for (const rel of Array.from(validationSet)) {
    const metaRel = `${rel}-meta.xml`;
    if (
      !rel.endsWith('-meta.xml') &&
      allowedSet.has(metaRel) &&
      !validationSet.has(metaRel) &&
      (await fileExists(params.workspaceRoot, metaRel))
    ) {
      validationSet.add(metaRel);
    }
  }

  for (const allowedRel of allowedSet) {
    if (validationSet.has(allowedRel)) continue;
    const shouldInclude =
      includeAllAllowedWorkedFiles ||
      (includeAllowedMetadata && !isApexSourceFile(allowedRel) && !allowedRel.endsWith('-meta.xml'));
    if (!shouldInclude) continue;
    if (await fileExists(params.workspaceRoot, allowedRel)) {
      validationSet.add(allowedRel);
      addedAllowedDependencies.push(allowedRel);
      const metaRel = `${allowedRel}-meta.xml`;
      if (
        !allowedRel.endsWith('-meta.xml') &&
        allowedSet.has(metaRel) &&
        !validationSet.has(metaRel) &&
        (await fileExists(params.workspaceRoot, metaRel))
      ) {
        validationSet.add(metaRel);
      }
    }
  }

  return {
    validationPaths: Array.from(validationSet),
    addedAllowedDependencies: Array.from(new Set(addedAllowedDependencies)),
    unscopedLocalDependencies: Array.from(unscopedLocalDependencies),
  };
}

/**
 * Inspects compiler failure messages for references to local Apex files that exist
 * in the workspace outside `allowedFiles`, returning hints for investigation/approval.
 */
export async function detectLocalDependencyHints(params: {
  workspaceRoot: string;
  failures: unknown[];
  allowedFiles: Iterable<string>;
}): Promise<string[]> {
  if (params.failures.length === 0) {
    return [];
  }

  const allowedSet = new Set(Array.from(params.allowedFiles).map(normalizeRel).filter(Boolean));
  const candidateNames = new Set<string>();

  for (const raw of params.failures) {
    if (!raw || typeof raw !== 'object') continue;
    const rec = raw as Record<string, unknown>;
    const text = [rec.problem, rec.message, rec.Message]
      .filter((v): v is string => typeof v === 'string' && v.length > 0)
      .join(' ');
    if (!text) continue;

    for (const pattern of COMPILER_DEPENDENCY_PATTERNS) {
      pattern.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(text)) !== null) {
        if (match[1]) {
          candidateNames.add(match[1].toLowerCase());
        }
      }
    }
  }

  if (candidateNames.size === 0) {
    return [];
  }

  const graph = await buildLocalDependencyGraph(params.workspaceRoot);
  const hints: string[] = [];

  for (const node of graph.nodes.values()) {
    if (!node.filePath || (node.kind !== 'ApexClass' && node.kind !== 'ApexTrigger')) {
      continue;
    }
    if (!candidateNames.has(node.name.toLowerCase())) {
      continue;
    }
    const rel = normalizeRel(node.filePath);
    if (!allowedSet.has(rel)) {
      hints.push(
        `Possible local dependency "${node.name}" (${rel}) exists outside the current task scope — investigate and approve it into scope if needed.`
      );
    }
  }

  return Array.from(new Set(hints));
}
