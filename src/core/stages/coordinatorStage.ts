import * as fs from 'node:fs';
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

function collectClsFilesRecursive(absDir: string, prefix = '', acc: ClsFileEntry[] = [], limit = 20_000): ClsFileEntry[] {
  if (acc.length >= limit) return acc;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(absDir, { withFileTypes: true });
  } catch {
    return acc;
  }
  for (const entry of entries) {
    if (acc.length >= limit) break;
    if (entry.name.startsWith('.')) continue;
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      collectClsFilesRecursive(path.join(absDir, entry.name), rel, acc, limit);
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.cls')) {
      acc.push({ className: entry.name.slice(0, -4), relToClassesDir: rel });
    }
  }
  return acc;
}

/**
 * Deterministically builds TestPackages from the merged Developer WorkPackages,
 * actual delivered files, and DeveloperHandover metadata when the Architect
 * deferred test planning (`plan.testPackages.length === 0`).
 */
function resolvePreferredTestClassName(
  workspaceRoot: string | undefined,
  classesDir: string,
  baseTargetName: string,
  fallbackBaseName: string
): { className: string; relPath?: string } {
  if (workspaceRoot) {
    const absClassesDir = path.resolve(workspaceRoot, classesDir);
    try {
      const clsEntries = collectClsFilesRecursive(absClassesDir);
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
          const hit = clsEntries.find((e) => e.className.toLowerCase() === cand);
          if (hit) {
            return { className: hit.className, relPath: `${classesDir}${hit.relToClassesDir}` };
          }
        }

        // General match for arbitrary prefixes/suffixes (e.g. API_ConsentService_Test.cls, Test_ConsentService.cls)
        const compactBase = lowerBase.replace(/_/g, '');
        const fuzzyHit = clsEntries.find((e) => {
          const lower = e.className.toLowerCase();
          if (lower === lowerBase) return false;
          const compact = lower.replace(/_/g, '');
          return compact.includes('test') && compact.includes(compactBase);
        });
        if (fuzzyHit) {
          return { className: fuzzyHit.className, relPath: `${classesDir}${fuzzyHit.relToClassesDir}` };
        }

        // Content fallback: any @IsTest class in classesDir (including subfolders) referencing the target class name
        const targetRefRegex = new RegExp(`\\b${baseTargetName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`);
        const testNamedFirst = [
          ...clsEntries.filter((e) => /test/i.test(e.className)),
          ...clsEntries.filter((e) => !/test/i.test(e.className)),
        ].slice(0, 1000);
        for (const e of testNamedFirst) {
          if (e.className.toLowerCase() === lowerBase) continue;
          try {
            const content = fs.readFileSync(path.join(absClassesDir, e.relToClassesDir), 'utf-8');
            if (/@isTest\b|\btestMethod\b/i.test(content) && targetRefRegex.test(content)) {
              return { className: e.className, relPath: `${classesDir}${e.relToClassesDir}` };
            }
          } catch {
            // Ignore unreadable files
          }
        }
      }

      // If no existing test file matches this target, respect the directory's dominant suffix convention (_Test vs Test)
      const underscoreCount = clsEntries.filter((e) => /_tests?$/i.test(e.className)).length;
      const camelCount = clsEntries.filter(
        (e) => /[A-Za-z0-9]tests?$/i.test(e.className) && !/_tests?$/i.test(e.className)
      ).length;
      if (underscoreCount > camelCount && baseTargetName) {
        return { className: `${baseTargetName}_Test` };
      }
    } catch {
      // Directory may not exist yet; fall back to default naming
    }
  }
  return { className: fallbackBaseName };
}

export function synthesizeTestPackagesFromDeveloperOutput(params: {
  plan: SwarmPlan;
  handovers: DeveloperHandover[];
  workedFilesByPackage: Map<string, Set<string>>;
  packagePrefixes?: string[];
  workspaceRoot?: string;
}): TestPackage[] {
  const { plan, handovers, workedFilesByPackage, packagePrefixes = ['force-app/'] } = params;
  const defaultPrefix = packagePrefixes[0] ?? 'force-app/';
  const handoverByPkg = new Map(handovers.map((h) => [h.packageId, h]));
  const usedTestClasses = new Set<string>();
  const usedAllowedFiles = new Set<string>(
    plan.developerPackages.flatMap((p) => p.allowedFiles.map((f) => f.replace(/\\/g, '/')))
  );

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
        const preferred = resolvePreferredTestClassName(
          params.workspaceRoot,
          classesDir,
          apexName,
          `${apexName}Test`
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
      const fallbackBaseName = `${toPascalIdentifier(pkg.id.replace(/^wp-/, ''))}Test`;
      const preferred = resolvePreferredTestClassName(
        params.workspaceRoot,
        classesDir,
        '',
        fallbackBaseName
      );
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
    testPackages = synthesizeTestPackagesFromDeveloperOutput({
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
