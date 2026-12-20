import { TestPackage, WorkPackage } from '../../config/schemas/swarmPlan';
import { TesterDefect } from '../../config/schemas/testerReport';
import { ValidationGateResult } from './salesforceValidationGate';

export interface RoutedRepairPlan {
  brokenDeveloperPackages: Map<string, string[]>;
  developerPackagesToRerun: WorkPackage[];
  brokenTestPackages: Map<string, string[]>;
  testPackagesToRerun: TestPackage[];
  unmappedErrors: string[];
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
  workedFilesByPackage?: Map<string, Set<string>>
): RoutedRepairPlan {
  const brokenDeveloperPackages = new Map<string, string[]>();
  const brokenTestPackages = new Map<string, string[]>();
  const unmappedErrors: string[] = [];

  const packageOwnsFile = (pkgId: string, allowedFiles: string[], filePath: string): boolean => {
    if (allowedFiles.includes(filePath)) {
      return true;
    }
    const worked = workedFilesByPackage?.get(pkgId);
    return worked ? worked.has(filePath) : false;
  };

  // 1. Route component compilation failures
  for (const failure of validationResult?.componentFailures ?? []) {
    const lineInfo = failure.lineNumber ? ` (line ${failure.lineNumber})` : '';
    const msg = `${failure.filePath}${lineInfo}: ${failure.problem}`;

    const devOwner = developerPackages.find((pkg) => packageOwnsFile(pkg.id, pkg.allowedFiles, failure.filePath));
    if (devOwner) {
      appendError(brokenDeveloperPackages, devOwner.id, msg);
      continue;
    }

    const testOwner = testPackages.find((pkg) => packageOwnsFile(pkg.id, pkg.allowedFiles, failure.filePath));
    if (testOwner) {
      appendError(brokenTestPackages, testOwner.id, msg);
      continue;
    }

    unmappedErrors.push(msg);
  }

  // 2. Route Apex test failures: to Developer ONLY if a production class/trigger is in the stacktrace, otherwise to Tester first
  for (const testFailure of validationResult?.testFailures ?? []) {
    const stackText = testFailure.stackTrace ? ` | Stack: ${testFailure.stackTrace}` : '';
    const msg = `Apex test failure in ${testFailure.className}.${testFailure.methodName}: ${testFailure.message}${stackText}`;

    const matchingTestPkg = testPackages.find((tp) => tp.testClassNames.includes(testFailure.className));
    let mappedToDev = false;

    if (testFailure.stackTrace) {
      for (const devPkg of developerPackages) {
        const candidateFiles = new Set<string>([
          ...devPkg.allowedFiles,
          ...(workedFilesByPackage?.get(devPkg.id) ?? []),
        ]);
        const hit = Array.from(candidateFiles).some((file) => {
          const match = file.match(/\/([A-Za-z0-9_]+)\.(cls|trigger)$/);
          return match
            ? testFailure.stackTrace!.includes(`Class.${match[1]}.`) ||
                testFailure.stackTrace!.includes(`Trigger.${match[1]}`)
            : false;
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
        new RegExp(`/${covFailure.className}\\.(cls|trigger)$`, 'i').test(f)
      );
    });

    const targetTestPkgs = owningDevPkg
      ? testPackages.filter((tp) => tp.targetDeveloperPackages.includes(owningDevPkg.id))
      : [];

    if (targetTestPkgs.length > 0) {
      for (const tp of targetTestPkgs) {
        appendError(brokenTestPackages, tp.id, msg);
      }
    } else if (testPackages.length > 0) {
      appendError(brokenTestPackages, testPackages[0].id, msg);
    } else {
      unmappedErrors.push(msg);
    }
  }

  // 3. Route Tester-reported defects directly to Developer packages
  for (const defect of testerDefects) {
    const testCtx = defect.testName ? ` [${defect.testName}]` : '';
    const msg = `${defect.filePath}${testCtx}: ${defect.reason}`;

    if (defect.targetPackageId && developerPackages.some((p) => p.id === defect.targetPackageId)) {
      appendError(brokenDeveloperPackages, defect.targetPackageId, msg);
      continue;
    }

    const devOwner = developerPackages.find((pkg) => pkg.allowedFiles.includes(defect.filePath));
    if (devOwner) {
      appendError(brokenDeveloperPackages, devOwner.id, msg);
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
