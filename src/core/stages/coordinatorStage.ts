import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { DeveloperHandover } from '../../config/schemas/developerHandover';
import { SwarmPlan, TestPackage, WorkPackage } from '../../config/schemas/swarmPlan';
import { mergeWorktreeFile } from '../../tools/gitTools';
import { DeveloperWorktreeResult } from '../swarmScheduler';
import { DevTestCycleState } from './devTestStage';

export interface WorktreeMergeConflict {
  filePath: string;
  pkgA: string;
  pkgB: string;
  message: string;
}

export interface CoordinatorResult {
  mergedFiles: string[];
  conflicts: WorktreeMergeConflict[];
  testPackages: TestPackage[];
  synthesizedTestPackages: boolean;
}

function toPascalIdentifier(raw: string): string {
  const parts = raw
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const joined = parts.map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join('');
  if (!joined) return 'Feature';
  return /^[A-Za-z]/.test(joined) ? joined : `Sf${joined}`;
}

function inferClassesDir(files: string[], packagePrefixes: string[]): string {
  for (const f of files) {
    const idx = f.indexOf('/classes/');
    if (idx !== -1) {
      return f.slice(0, idx + '/classes/'.length);
    }
  }
  const matchedPrefix =
    packagePrefixes.find((prefix) => {
      const norm = prefix.endsWith('/') ? prefix : `${prefix}/`;
      return files.some((f) => f.replace(/\\/g, '/').startsWith(norm));
    }) ??
    packagePrefixes[0] ??
    'force-app/';
  const normPrefix = matchedPrefix.endsWith('/') ? matchedPrefix : `${matchedPrefix}/`;
  return `${normPrefix}main/default/classes/`;
}

function extractApexAndTriggerNames(files: string[]): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const f of files) {
    const m = f.match(/\/([A-Za-z][A-Za-z0-9_]*)\.(cls|trigger)$/);
    if (m && !/^(?:Test_|TestDataFactory)/i.test(m[1]) && !/_?Tests?$/i.test(m[1]) && !seen.has(m[1])) {
      seen.add(m[1]);
      names.push(m[1]);
    }
  }
  return names;
}

function extractLwcTestFiles(files: string[]): string[] {
  const lwcDirs = new Set<string>();
  for (const f of files) {
    const m = f.match(/^(.*\/lwc\/([A-Za-z][A-Za-z0-9_]*))\//);
    if (m) {
      lwcDirs.add(`${m[1]}/__tests__/${m[2]}.test.js`);
    }
  }
  return Array.from(lwcDirs);
}

interface ClsFileEntry {
  /** Filename without `.cls`, e.g. `AccountServiceTest`. */
  className: string;
  /** Path relative to `classesDir` without leading slash, e.g. `tests/AccountServiceTest.cls`. */
  relToClassesDir: string;
}

interface ClassesDirIndex {
  absClassesDir: string;
  entries: ClsFileEntry[];
  byLowerName: Map<string, ClsFileEntry>;
  preferUnderscoreSuffix: boolean;
  /** Lazily populated once per index: token -> ordered list of `@IsTest` entries referencing that token. */
  testRefIndex?: Map<string, ClsFileEntry[]>;
  /** Ordered `@IsTest` entries with raw content (fallback for non-identifier target names). */
  testFileContents?: Array<{ entry: ClsFileEntry; content: string }>;
}

const CLS_DIR_BATCH_SIZE = 16;
const CLS_READ_BATCH_SIZE = 32;
const IDENTIFIER_TOKEN_REGEX = /[A-Za-z0-9_]+/g;

async function collectClsFilesRecursiveAsync(
  absDir: string,
  prefix = '',
  acc: ClsFileEntry[] = [],
  limit = 20_000
): Promise<ClsFileEntry[]> {
  if (acc.length >= limit) return acc;
  let entries;
  try {
    entries = await fs.readdir(absDir, { withFileTypes: true });
  } catch {
    return acc;
  }
  const subdirs: Array<{ absPath: string; relPrefix: string }> = [];
  for (const entry of entries) {
    if (acc.length >= limit) break;
    if (entry.name.startsWith('.')) continue;
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      subdirs.push({ absPath: path.join(absDir, entry.name), relPrefix: rel });
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.cls')) {
      acc.push({ className: entry.name.slice(0, -4), relToClassesDir: rel });
    }
  }
  for (let i = 0; i < subdirs.length && acc.length < limit; i += CLS_DIR_BATCH_SIZE) {
    const batch = subdirs.slice(i, i + CLS_DIR_BATCH_SIZE);
    const remaining = limit - acc.length;
    const nestedLists = await Promise.all(
      batch.map((sub) => collectClsFilesRecursiveAsync(sub.absPath, sub.relPrefix, [], remaining))
    );
    for (const list of nestedLists) {
      for (const item of list) {
        if (acc.length >= limit) break;
        acc.push(item);
      }
    }
  }
  return acc;
}

async function loadClassesDirIndex(absClassesDir: string): Promise<ClassesDirIndex | null> {
  const entries = await collectClsFilesRecursiveAsync(absClassesDir);
  if (entries.length === 0) {
    try {
      await fs.access(absClassesDir);
    } catch {
      return null;
    }
  }
  const byLowerName = new Map<string, ClsFileEntry>();
  let underscoreCount = 0;
  let camelCount = 0;
  for (const entry of entries) {
    const lower = entry.className.toLowerCase();
    if (!byLowerName.has(lower)) {
      byLowerName.set(lower, entry);
    }
    if (/_tests?$/i.test(entry.className)) {
      underscoreCount++;
    } else if (/[A-Za-z0-9]tests?$/i.test(entry.className)) {
      camelCount++;
    }
  }
  return {
    absClassesDir,
    entries,
    byLowerName,
    preferUnderscoreSuffix: underscoreCount > camelCount,
  };
}

async function ensureTestContentIndex(index: ClassesDirIndex): Promise<void> {
  if (index.testRefIndex) return;
  const testRefIndex = new Map<string, ClsFileEntry[]>();
  const testFileContents: Array<{ entry: ClsFileEntry; content: string }> = [];

  const testNamedFirst = [
    ...index.entries.filter((e) => /test/i.test(e.className)),
    ...index.entries.filter((e) => !/test/i.test(e.className)),
  ].slice(0, 1000);

  for (let i = 0; i < testNamedFirst.length; i += CLS_READ_BATCH_SIZE) {
    const batch = testNamedFirst.slice(i, i + CLS_READ_BATCH_SIZE);
    const loaded = await Promise.all(
      batch.map(async (entry) => {
        try {
          const content = await fs.readFile(path.join(index.absClassesDir, entry.relToClassesDir), 'utf-8');
          return { entry, content };
        } catch {
          return null;
        }
      })
    );
    for (const item of loaded) {
      if (!item) continue;
      if (!/@isTest\b|\btestMethod\b/i.test(item.content)) continue;
      testFileContents.push(item);
      const seenTokens = new Set<string>();
      for (const m of item.content.matchAll(IDENTIFIER_TOKEN_REGEX)) {
        const token = m[0];
        if (seenTokens.has(token)) continue;
        seenTokens.add(token);
        let list = testRefIndex.get(token);
        if (!list) {
          list = [];
          testRefIndex.set(token, list);
        }
        list.push(item.entry);
      }
    }
  }

  index.testRefIndex = testRefIndex;
  index.testFileContents = testFileContents;
}

/**
 * Deterministically builds TestPackages from the merged Developer WorkPackages,
 * actual delivered files, and DeveloperHandover metadata when the Architect
 * deferred test planning (`plan.testPackages.length === 0`).
 */
async function resolvePreferredTestClassName(
  workspaceRoot: string | undefined,
  classesDir: string,
  baseTargetName: string,
  fallbackBaseName: string,
  dirIndexCache: Map<string, ClassesDirIndex | null>
): Promise<{ className: string; relPath?: string }> {
  if (workspaceRoot) {
    const absClassesDir = path.resolve(workspaceRoot, classesDir);
    let index = dirIndexCache.get(absClassesDir);
    if (index === undefined) {
      index = await loadClassesDirIndex(absClassesDir);
      dirIndexCache.set(absClassesDir, index);
    }
    if (index) {
      if (baseTargetName) {
        const lowerBase = baseTargetName.toLowerCase();
        const candidates = [
          `${lowerBase}test`,
          `${lowerBase}_test`,
          `${lowerBase}tests`,
          `test${lowerBase}`,
          `test_${lowerBase}`,
        ];
        for (const cand of candidates) {
          const hit = index.byLowerName.get(cand);
          if (hit) {
            return { className: hit.className, relPath: `${classesDir}${hit.relToClassesDir}` };
          }
        }

        // General match for arbitrary prefixes/suffixes (e.g. API_ConsentService_Test.cls, Test_ConsentService.cls)
        const compactBase = lowerBase.replace(/_/g, '');
        const fuzzyHit = index.entries.find((e) => {
          const lower = e.className.toLowerCase();
          if (lower === lowerBase) return false;
          const compact = lower.replace(/_/g, '');
          return compact.includes('test') && compact.includes(compactBase);
        });
        if (fuzzyHit) {
          return { className: fuzzyHit.className, relPath: `${classesDir}${fuzzyHit.relToClassesDir}` };
        }

        // Content fallback: any @IsTest class in classesDir (including subfolders) referencing the target class name
        await ensureTestContentIndex(index);
        if (/^[A-Za-z0-9_]+$/.test(baseTargetName)) {
          const matches = index.testRefIndex?.get(baseTargetName);
          if (matches) {
            const hit = matches.find((e) => e.className.toLowerCase() !== lowerBase);
            if (hit) {
              return { className: hit.className, relPath: `${classesDir}${hit.relToClassesDir}` };
            }
          }
        } else if (index.testFileContents) {
          const targetRefRegex = new RegExp(`\\b${baseTargetName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`);
          for (const { entry, content } of index.testFileContents) {
            if (entry.className.toLowerCase() === lowerBase) continue;
            if (targetRefRegex.test(content)) {
              return { className: entry.className, relPath: `${classesDir}${entry.relToClassesDir}` };
            }
          }
        }
      }

      // If no existing test file matches this target, respect the directory's dominant suffix convention (_Test vs Test)
      if (index.preferUnderscoreSuffix && baseTargetName) {
        return { className: `${baseTargetName}_Test` };
      }
    }
  }
  return { className: fallbackBaseName };
}

export async function synthesizeTestPackagesFromDeveloperOutput(params: {
  plan: SwarmPlan;
  handovers: DeveloperHandover[];
  workedFilesByPackage: Map<string, Set<string>>;
  packagePrefixes?: string[];
  workspaceRoot?: string;
}): Promise<TestPackage[]> {
  const { plan, handovers, workedFilesByPackage, packagePrefixes = ['force-app/'] } = params;
  const handoverByPkg = new Map(handovers.map((h) => [h.packageId, h]));
  const usedTestClasses = new Set<string>();
  const usedAllowedFiles = new Set<string>(
    plan.developerPackages.flatMap((p) => p.allowedFiles.map((f) => f.replace(/\\/g, '/')))
  );
  const dirIndexCache = new Map<string, ClassesDirIndex | null>();

  const testPackages: TestPackage[] = [];

  for (const pkg of plan.developerPackages) {
    const worked = Array.from(workedFilesByPackage.get(pkg.id) ?? pkg.allowedFiles);
    const handover = handoverByPkg.get(pkg.id);
    const allPkgFiles = Array.from(
      new Set([
        ...pkg.allowedFiles,
        ...worked,
        ...(handover?.filesWritten ?? []),
      ])
    ).map((f) => f.replace(/\\/g, '/'));

    const apexNames = extractApexAndTriggerNames(allPkgFiles);
    const lwcTests = extractLwcTestFiles(allPkgFiles);
    const classesDir = inferClassesDir(allPkgFiles, packagePrefixes);

    const pkgTestClasses: string[] = [];
    const candidateAllowed: string[] = [];

    if (apexNames.length > 0) {
      for (const apexName of apexNames) {
        const preferred = await resolvePreferredTestClassName(
          params.workspaceRoot,
          classesDir,
          apexName,
          `${apexName}Test`,
          dirIndexCache
        );
        // Include all existing matching test classes in the repo, plus a new test class
        // for the primary target if no existing test class was found for any class in the package.
        if (!preferred.relPath && pkgTestClasses.length > 0) {
          continue;
        }
        const baseName = preferred.className;
        let testClassName = baseName.slice(0, 40);
        let suffix = 2;
        while (usedTestClasses.has(testClassName)) {
          testClassName = `${baseName.slice(0, 37)}_${suffix++}`;
        }
        usedTestClasses.add(testClassName);

        const clsPath =
          preferred.relPath && testClassName === baseName
            ? preferred.relPath
            : `${classesDir}${testClassName}.cls`;
        const metaPath = `${clsPath}-meta.xml`;
        if (!usedAllowedFiles.has(clsPath)) {
          pkgTestClasses.push(testClassName);
          candidateAllowed.push(clsPath);
          usedAllowedFiles.add(clsPath);
          if (!usedAllowedFiles.has(metaPath)) {
            candidateAllowed.push(metaPath);
            usedAllowedFiles.add(metaPath);
          }
        }
      }
    } else if (lwcTests.length === 0) {
      // Declarative-only packages (no Apex classes/triggers and no LWC components) do not need Apex test classes.
      continue;
    }

    for (const lwcTest of lwcTests) {
      if (!usedAllowedFiles.has(lwcTest)) {
        candidateAllowed.push(lwcTest);
        usedAllowedFiles.add(lwcTest);
      }
    }

    if (candidateAllowed.length === 0) {
      continue;
    }

    const handoverNotes: string[] = [];
    if (handover?.summary) handoverNotes.push(`Developer summary: ${handover.summary}`);
    if (handover?.entryPoints.length) handoverNotes.push(`Entry points: ${handover.entryPoints.join(', ')}`);
    if (handover?.mockableCollaborators.length) {
      handoverNotes.push(`Mockable collaborators: ${handover.mockableCollaborators.join(', ')}`);
    }
    if (handover?.notesForTester) handoverNotes.push(`Notes for Tester: ${handover.notesForTester}`);

    const tpId = `tp-${pkg.id.replace(/^wp-/, '')}`;
    testPackages.push({
      id: tpId,
      title: `Verify ${pkg.title}`,
      instructions: [
        `Write and run unit/integration tests covering developer package "${pkg.id}" (${pkg.title}).`,
        `Delivered files: ${allPkgFiles.join(', ')}.`,
        ...handoverNotes,
      ].join(' '),
      targetDeveloperPackages: [pkg.id],
      testClassNames: pkgTestClasses,
      allowedFiles: candidateAllowed,
    });
  }

  return testPackages;
}

/**
 * Coordinator stage: merges all isolated developer worktrees back into the primary
 * workspace, detects any merge conflicts, and synthesizes `testPackages` from the
 * actual delivered files and handovers if not already defined.
 */
export async function coordinateDeveloperWorktrees(params: {
  primaryWorkspaceRoot: string;
  plan: SwarmPlan;
  state: DevTestCycleState;
  worktreeResults: DeveloperWorktreeResult[];
  handovers: DeveloperHandover[];
  packagePrefixes?: string[];
}): Promise<CoordinatorResult> {
  const { primaryWorkspaceRoot, plan, state, worktreeResults, handovers, packagePrefixes } = params;
  const mergedOwnerByFile = new Map<string, string>();
  const mergedFiles: string[] = [];
  const conflicts: WorktreeMergeConflict[] = [];

  try {
    for (const wt of worktreeResults) {
      const pkgWorked = state.developerWorkedFilesByPackage.get(wt.packageId) ?? new Set<string>();
      for (const relFile of wt.writtenFiles) {
        const normRel = relFile.replace(/\\/g, '/').replace(/^\/+/, '');
        const previousOwner = mergedOwnerByFile.get(normRel);
        const res = await mergeWorktreeFile(primaryWorkspaceRoot, wt.worktreeRoot, normRel, previousOwner);
        if (res.conflict) {
          conflicts.push({
            filePath: normRel,
            pkgA: previousOwner ?? 'unknown',
            pkgB: wt.packageId,
            message: res.message ?? `Merge conflict on "${normRel}".`,
          });
        } else if (res.merged) {
          mergedOwnerByFile.set(normRel, wt.packageId);
          mergedFiles.push(normRel);
          state.createdFiles.add(normRel);
          pkgWorked.add(normRel);
        }
      }
      state.developerWorkedFilesByPackage.set(wt.packageId, pkgWorked);
    }
  } finally {
    await Promise.all(worktreeResults.map((wt) => wt.cleanup().catch(() => {})));
  }

  let testPackages = plan.testPackages;
  let synthesizedTestPackages = false;

  if (testPackages.length === 0) {
    testPackages = await synthesizeTestPackagesFromDeveloperOutput({
      plan,
      handovers,
      workedFilesByPackage: state.developerWorkedFilesByPackage,
      packagePrefixes,
      workspaceRoot: primaryWorkspaceRoot,
    });
    plan.testPackages = testPackages;
    state.activeTestPackages = testPackages;
    synthesizedTestPackages = true;
  }

  return {
    mergedFiles: Array.from(new Set(mergedFiles)),
    conflicts,
    testPackages,
    synthesizedTestPackages,
  };
}
