import { TestPackage, WorkPackage } from '../../config/schemas/swarmPlan';
import { TesterDefect } from '../../config/schemas/testerReport';
import { computeBlastRadius, MetadataDependencyGraph } from '../dependencyGraph';
import { ValidationGateResult } from './salesforceValidationGate';

export interface RoutedRepairPlan {
  brokenDeveloperPackages: Map<string, string[]>;
  developerPackagesToRerun: WorkPackage[];
  brokenTestPackages: Map<string, string[]>;
  testPackagesToRerun: TestPackage[];
  unmappedErrors: string[];
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function appendError(map: Map<string, string[]>, key: string, message: string): void {
  const list = map.get(key) ?? [];
  if (!list.includes(message)) {
    list.push(message);
    map.set(key, list);
  }
}

export function routeFailuresToPackages(
  developerPackages: WorkPackage[],
  testPackages: TestPackage[],
  validationResult?: ValidationGateResult,
  testerDefects: TesterDefect[] = [],
  workedFilesByPackage?: Map<string, Set<string>>,
  depGraph?: MetadataDependencyGraph
): RoutedRepairPlan {
  const brokenDeveloperPackages = new Map<string, string[]>();
  const brokenTestPackages = new Map<string, string[]>();
  const unmappedErrors: string[] = [];

  const normalizeRelPath = (p: string): string =>
    p
      .replace(/\\/g, '/')
      .replace(/^\/+/, '')
      .replace(/^unpackaged\//i, '')
      .trim();

  const extractComponentStem = (p: string): string => {
    const clean = normalizeRelPath(p).replace(/-meta\.xml$/i, '');
    const base = clean.split('/').pop() ?? '';
    return base.replace(/\.[a-z0-9]+$/i, '').toLowerCase();
  };

  const getPackageCandidateFiles = (pkgId: string, allowedFiles: string[]): string[] => [
    ...allowedFiles,
    ...(workedFilesByPackage?.get(pkgId) ?? []),
  ];

  const packageOwnsFile = (
    pkgId: string,
    allowedFiles: string[],
    filePath: string,
    fullName?: string
  ): boolean => {
    const targetNorm = normalizeRelPath(filePath).toLowerCase();
    const candidates = getPackageCandidateFiles(pkgId, allowedFiles);

    if (targetNorm) {
      for (const cand of candidates) {
        const candNorm = normalizeRelPath(cand).toLowerCase();
        if (!candNorm) continue;
        if (
          candNorm === targetNorm ||
          candNorm.endsWith(`/${targetNorm}`) ||
          targetNorm.endsWith(`/${candNorm}`)
        ) {
          return true;
        }
      }
    }

    const cleanFull = (fullName ?? '').trim().toLowerCase();
    if (cleanFull && cleanFull !== 'unknown') {
      const fullTail = cleanFull.includes('.') ? cleanFull.split('.').pop()! : cleanFull;
      for (const cand of candidates) {
        const stem = extractComponentStem(cand);
        if (stem && (stem === cleanFull || stem === fullTail)) {
          return true;
        }
      }
    }

    return false;
  };

  // Lazily compute blast radius at most once per routeFailuresToPackages call
  let cachedImpactedNames: Set<string> | undefined;
  const getImpactedNames = (): Set<string> => {
    if (cachedImpactedNames) return cachedImpactedNames;
    if (!depGraph) {
      cachedImpactedNames = new Set();
      return cachedImpactedNames;
    }
    const blast = computeBlastRadius(depGraph, [
      ...developerPackages.flatMap((p) => getPackageCandidateFiles(p.id, p.allowedFiles)),
    ]);
    cachedImpactedNames = new Set(
      [
        ...blast.callers,
        ...blast.impactedTriggers,
        ...blast.impactedFlows,
        ...blast.impactedValidationRules,
      ].map((n) => n.toLowerCase())
    );
    return cachedImpactedNames;
  };

  // 1. Route component compilation failures
  for (const failure of validationResult?.componentFailures ?? []) {
    const lineInfo = failure.lineNumber ? ` (line ${failure.lineNumber})` : '';
    const label = failure.filePath || failure.fullName || 'UnknownComponent';
    const msg = `${label}${lineInfo}: ${failure.problem}`;

    const devOwner = developerPackages.find((pkg) =>
      packageOwnsFile(pkg.id, pkg.allowedFiles, failure.filePath, failure.fullName)
    );
    if (devOwner) {
      appendError(brokenDeveloperPackages, devOwner.id, msg);
      continue;
    }

    const testOwner = testPackages.find(
      (pkg) =>
        packageOwnsFile(pkg.id, pkg.allowedFiles, failure.filePath, failure.fullName) ||
        pkg.testClassNames.some((tc) => tc.toLowerCase() === (failure.fullName ?? '').toLowerCase())
    );
    if (testOwner) {
      appendError(brokenTestPackages, testOwner.id, msg);

      // If a test class fails to compile due to a missing variable/method/type/field,
      // also route to the owning or target Developer package(s) so missing production members can self-heal.
      const isSymbolContractError =
        /\b(Variable does not exist|Method does not exist|Field does not exist|Invalid type|Invalid field|Type is not visible|Constructor not defined|Dependent class is invalid)\b/i.test(
          failure.problem
        );
      if (isSymbolContractError) {
        const problemLower = failure.problem.toLowerCase();
        const matchingDevOwners = developerPackages.filter((devPkg) => {
          const candFiles = getPackageCandidateFiles(devPkg.id, devPkg.allowedFiles);
          return candFiles.some((f) => {
            const stem = extractComponentStem(f);
            return stem.length > 0 && problemLower.includes(stem);
          });
        });
        const targetDevs =
          matchingDevOwners.length > 0
            ? matchingDevOwners
            : developerPackages.filter((p) => testOwner.targetDeveloperPackages.includes(p.id));
        for (const devPkg of targetDevs) {
          appendError(
            brokenDeveloperPackages,
            devPkg.id,
            `Tester compile error in ${label}${lineInfo}: ${failure.problem} — verify whether a required variable, field, method, or class in your package is missing or has a mismatched signature.`
          );
        }
      }
      continue;
    }

    if (depGraph) {
      const impactedNames = getImpactedNames();
      const failureName = (failure.fullName ?? '').toLowerCase();
      const failureStem = extractComponentStem(failure.filePath ?? '');
      if (
        (failureName && impactedNames.has(failureName)) ||
        (failureStem && impactedNames.has(failureStem))
      ) {
        for (const devPkg of developerPackages) {
          appendError(
            brokenDeveloperPackages,
            devPkg.id,
            `Impacted downstream component failure in ${label}${lineInfo}: ${failure.problem} — verify whether your changes broke an existing Flow, Trigger, ValidationRule, or caller.`
          );
        }
        continue;
      }
    }

    unmappedErrors.push(msg);
  }

  // 2. Route Apex test failures: to Developer ONLY if a production class/trigger is in the stacktrace, otherwise to Tester first
  for (const testFailure of validationResult?.testFailures ?? []) {
    const stackText = testFailure.stackTrace ? ` | Stack: ${testFailure.stackTrace}` : '';
    const msg = `Apex test failure in ${testFailure.className}.${testFailure.methodName}: ${testFailure.message}${stackText}`;

    const failureClassLower = testFailure.className.toLowerCase();
    const matchingTestPkg = testPackages.find((tp) =>
      tp.testClassNames.some((tc) => tc.toLowerCase() === failureClassLower)
    );
    let mappedToDev = false;

    if (testFailure.stackTrace) {
      const lowerStack = testFailure.stackTrace.toLowerCase();
      for (const devPkg of developerPackages) {
        const candidateFiles = new Set<string>([
          ...devPkg.allowedFiles,
          ...(workedFilesByPackage?.get(devPkg.id) ?? []),
        ]);
        const hit = Array.from(candidateFiles).some((file) => {
          const match = file.match(/\/([A-Za-z0-9_]+)\.(cls|trigger)$/i);
          if (!match) return false;
          const stemLower = match[1].toLowerCase();
          return lowerStack.includes(`class.${stemLower}.`) || lowerStack.includes(`trigger.${stemLower}`);
        });
        if (hit) {
          appendError(brokenDeveloperPackages, devPkg.id, msg);
          mappedToDev = true;
        }
      }
    }

    if (matchingTestPkg) {
      appendError(brokenTestPackages, matchingTestPkg.id, msg);
    } else if (!mappedToDev) {
      unmappedErrors.push(msg);
    }
  }

  // 2b. Route Apex code coverage threshold failures directly to Tester packages with uncovered line numbers
  for (const covFailure of validationResult?.coverageFailures ?? []) {
    const linesHint =
      covFailure.uncoveredLines.length > 0
        ? ` (uncovered lines: ${covFailure.uncoveredLines.join(', ')})`
        : '';
    const msg = `Apex coverage for ${covFailure.className} is ${covFailure.coveragePct}% (required >= ${covFailure.requiredPct}%)${linesHint}. Add assertions/tests exercising those branches.`;

    const owningDevPkg = developerPackages.find((pkg) => {
      const candidateFiles = new Set<string>([
        ...pkg.allowedFiles,
        ...(workedFilesByPackage?.get(pkg.id) ?? []),
      ]);
      return Array.from(candidateFiles).some((f) =>
        new RegExp(`/${escapeRegex(covFailure.className)}\\.(cls|trigger)$`, 'i').test(f)
      );
    });

    const targetTestPkgs = owningDevPkg
      ? testPackages.filter((tp) => tp.targetDeveloperPackages.includes(owningDevPkg.id))
      : [];

    if (targetTestPkgs.length > 0) {
      for (const tp of targetTestPkgs) {
        appendError(brokenTestPackages, tp.id, msg);
      }
    } else if (owningDevPkg && testPackages.length > 0) {
      appendError(brokenTestPackages, testPackages[0].id, msg);
    } else {
      unmappedErrors.push(msg);
    }
  }

  // 2c. Route Salesforce codeCoverageWarnings (e.g. org-wide <75% or 0% trigger warnings) to Tester packages
  const covFailureNamesLower = new Set(
    (validationResult?.coverageFailures ?? []).map((cf) => cf.className.toLowerCase())
  );
  for (const warning of validationResult?.coverageWarnings ?? []) {
    const trimmed = warning.trim();
    if (!trimmed) continue;
    const warningLower = trimmed.toLowerCase();

    // Skip if already represented by a more specific per-class coverageFailure with line numbers
    const alreadyCoveredBySpecificFailure = Array.from(covFailureNamesLower).some((cls) =>
      new RegExp(`\\b${escapeRegex(cls)}\\b`, 'i').test(trimmed)
    );
    if (alreadyCoveredBySpecificFailure) continue;

    const matchingDevPkgs = developerPackages.filter((pkg) => {
      const candidateFiles = getPackageCandidateFiles(pkg.id, pkg.allowedFiles);
      return candidateFiles.some((f) => {
        const stem = extractComponentStem(f);
        return stem.length > 0 && new RegExp(`\\b${escapeRegex(stem)}\\b`, 'i').test(warningLower);
      });
    });

    const targetTestPkgs =
      matchingDevPkgs.length > 0
        ? testPackages.filter((tp) =>
            tp.targetDeveloperPackages.some((devId) => matchingDevPkgs.some((dp) => dp.id === devId))
          )
        : [];

    const msg = `Apex coverage warning: ${trimmed}. Inspect uncovered lines via sf_cli validate_with_tests and add test coverage.`;
    if (targetTestPkgs.length > 0) {
      for (const tp of targetTestPkgs) {
        appendError(brokenTestPackages, tp.id, msg);
      }
    } else if (testPackages.length > 0 && (validationResult?.coverageFailures?.length ?? 0) === 0) {
      // Aggregate/org-level coverage warning with no per-class breakdown: route to all test packages
      for (const tp of testPackages) {
        appendError(brokenTestPackages, tp.id, msg);
      }
    } else if ((validationResult?.coverageFailures?.length ?? 0) === 0) {
      unmappedErrors.push(msg);
    }
  }

  // 3. Route Tester-reported defects directly to Developer packages (ignoring external files outside the spec)
  const isSpecificMetadataFile = (p: string): boolean =>
    /\.(cls|trigger|flow-meta\.xml|validationRule-meta\.xml|permissionset-meta\.xml|field-meta\.xml|object-meta\.xml|layout-meta\.xml|flexipage-meta\.xml|md-meta\.xml|namedCredential-meta\.xml|externalCredential-meta\.xml|genAiPlanner-meta\.xml|genAiPlannerBundle|genAiPlugin-meta\.xml|genAiFunction-meta\.xml|genAiPromptTemplate-meta\.xml|js-meta\.xml|js|html|css)(-meta\.xml)?$/i.test(
      p.trim()
    );

  for (const defect of testerDefects) {
    const testCtx = defect.testName ? ` [${defect.testName}]` : '';
    const msg = `${defect.filePath}${testCtx}: ${defect.reason}`;

    const devOwner = developerPackages.find((pkg) =>
      packageOwnsFile(pkg.id, pkg.allowedFiles, defect.filePath, defect.filePath)
    );
    if (devOwner) {
      appendError(brokenDeveloperPackages, devOwner.id, msg);
      continue;
    }

    const testOwner = testPackages.find((tp) =>
      packageOwnsFile(tp.id, tp.allowedFiles, defect.filePath, defect.filePath)
    );
    if (isSpecificMetadataFile(defect.filePath) && !testOwner) {
      // Defect explicitly points to an external metadata/Apex file not owned by any spec package
      unmappedErrors.push(msg);
      continue;
    }

    if (defect.targetPackageId && developerPackages.some((p) => p.id === defect.targetPackageId)) {
      appendError(brokenDeveloperPackages, defect.targetPackageId, msg);
    } else if (testOwner) {
      appendError(brokenTestPackages, testOwner.id, msg);
    } else {
      unmappedErrors.push(msg);
    }
  }

  // 4. Transitive closure over developer package dependsOn
  const rerunDevIds = new Set<string>(brokenDeveloperPackages.keys());
  let added = true;
  while (added) {
    added = false;
    for (const pkg of developerPackages) {
      if (!rerunDevIds.has(pkg.id) && pkg.dependsOn.some((dep) => rerunDevIds.has(dep))) {
        rerunDevIds.add(pkg.id);
        added = true;
      }
    }
  }

  // Any TestPackage targeting a re-run Developer package must also re-run
  const rerunTestIds = new Set<string>(brokenTestPackages.keys());
  for (const tp of testPackages) {
    if (tp.targetDeveloperPackages.some((devId) => rerunDevIds.has(devId))) {
      rerunTestIds.add(tp.id);
    }
  }

  return {
    brokenDeveloperPackages,
    developerPackagesToRerun: developerPackages.filter((p) => rerunDevIds.has(p.id)),
    brokenTestPackages,
    testPackagesToRerun: testPackages.filter((p) => rerunTestIds.has(p.id)),
    unmappedErrors,
  };
}
