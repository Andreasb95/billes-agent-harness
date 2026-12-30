import * as path from 'node:path';
import { execSfDeploy } from '../../utils/processRunner';
import { resolveSourceDirsOrManifestArgs } from '../../utils/sfdxProject';

export interface ComponentFailure {
  filePath: string;
  componentType: string;
  fullName: string;
  lineNumber?: number;
  problem: string;
}

export interface ApexTestFailure {
  className: string;
  methodName: string;
  message: string;
  stackTrace?: string;
}

export interface ApexCoverageFailure {
  className: string;
  coveragePct: number;
  requiredPct: number;
  uncoveredLines: number[];
}

export interface ValidationGateOptions {
  sourceDirs?: string[];
  testClasses?: string[];
  testLevel?: 'NoTestRun' | 'RunSpecifiedTests' | 'RunLocalTests';
  minCoveragePct?: number;
  requiredApexClasses?: string[];
  requiredTriggerNames?: string[];
}

export interface ValidationGateResult {
  success: boolean;
  jobId?: string;
  componentFailures: ComponentFailure[];
  testFailures: ApexTestFailure[];
  coverageFailures?: ApexCoverageFailure[];
  coverageWarnings: string[];
  rawErrorSummary?: string;
}

export function evaluateValidationCoverageFailures(
  rawCov: unknown,
  options?: {
    minCoveragePct?: number;
    requiredApexClasses?: string[];
    requiredTriggerNames?: string[];
    testsWereRequested?: boolean;
  }
): ApexCoverageFailure[] {
  const covEntries = Array.isArray(rawCov) ? rawCov : rawCov ? [rawCov] : [];
  const minCov = options?.minCoveragePct ?? 0;
  const targetApexSet = new Set((options?.requiredApexClasses ?? []).map((c) => c.toLowerCase()));
  const triggerSet = new Set((options?.requiredTriggerNames ?? []).map((t) => t.toLowerCase()));
  const coverageFailures: ApexCoverageFailure[] = [];

  if (covEntries.length === 0) {
    if (!options?.testsWereRequested && (triggerSet.size > 0 || (minCov > 0 && targetApexSet.size > 0))) {
      for (const trg of options?.requiredTriggerNames ?? []) {
        coverageFailures.push({
          className: trg,
          coveragePct: 0,
          requiredPct: Math.max(1, minCov),
          uncoveredLines: [],
        });
      }
      if (minCov > 0) {
        for (const cls of options?.requiredApexClasses ?? []) {
          if (triggerSet.has(cls.toLowerCase())) continue;
          coverageFailures.push({
            className: cls,
            coveragePct: 0,
            requiredPct: minCov,
            uncoveredLines: [],
          });
        }
      }
    }
    return coverageFailures;
  }

  if ((minCov > 0 && targetApexSet.size > 0) || triggerSet.size > 0) {
    for (const rawEntry of covEntries) {
      const entry = rawEntry as Record<string, unknown>;
      const name = String(entry.name ?? '');
      const lowerName = name.toLowerCase();
      const isTrigger = triggerSet.has(lowerName);
      if (!name || (!targetApexSet.has(lowerName) && !isTrigger)) continue;
      const numLocations = Number(entry.numLocations ?? 0);
      const numNotCovered = Number(entry.numLocationsNotCovered ?? 0);
      if (numLocations <= 0) continue;
      const pct = Math.round(((numLocations - numNotCovered) / numLocations) * 100);
      const effectiveReq = isTrigger ? Math.max(1, minCov) : minCov;
      if (pct < effectiveReq || (isTrigger && pct === 0)) {
        const rawUncovered = entry.locationsNotCovered;
        const uncovList = Array.isArray(rawUncovered)
          ? rawUncovered
          : rawUncovered
            ? [rawUncovered]
            : [];
        const uncoveredLines = uncovList
          .map((loc) => Number((loc as Record<string, unknown>).line ?? 0))
          .filter((n) => n > 0)
          .slice(0, 25);
        coverageFailures.push({
          className: name,
          coveragePct: pct,
          requiredPct: effectiveReq,
          uncoveredLines,
        });
      }
    }
  }

  return coverageFailures;
}

export async function runSalesforceValidationGate(
  workspaceRoot: string,
  targetOrg: string,
  options?: ValidationGateOptions
): Promise<ValidationGateResult> {
  const sourceDirs = (options?.sourceDirs ?? []).map((s) => s.trim()).filter(Boolean);
  if (sourceDirs.length === 0) {
    throw new Error(
      'VALIDATION BLOCKED: sourceDirs is required and must contain at least one worked-on file or directory (refusing to fall back to "force-app").'
    );
  }
  const resolvedSourceArgs = await resolveSourceDirsOrManifestArgs(workspaceRoot, sourceDirs);
  const cliArgs = ['project', 'deploy', 'validate', ...resolvedSourceArgs.args, '--target-org', targetOrg];

  if (options?.testLevel === 'NoTestRun') {
    cliArgs.push('--test-level', 'NoTestRun');
  } else if (options?.testLevel === 'RunLocalTests') {
    cliArgs.push('--test-level', 'RunLocalTests');
  } else if (options?.testClasses && options.testClasses.length > 0) {
    cliArgs.push('--test-level', 'RunSpecifiedTests', '--tests', ...options.testClasses);
  }

  cliArgs.push('--json');

  let res;
  try {
    res = await execSfDeploy(cliArgs, workspaceRoot, { targetOrg, waitMinutes: 45 });
  } finally {
    await resolvedSourceArgs.cleanup();
  }
  const stdout = res.stdout.trim();

  if (!stdout) {
    return {
      success: false,
      componentFailures: [],
      testFailures: [],
      coverageWarnings: [],
      rawErrorSummary: res.stderr || 'sf project deploy validate returned no output.',
    };
  }

  try {
    const parsed = JSON.parse(stdout) as {
      status?: number;
      message?: string;
      result?: {
        id?: string;
        success?: boolean;
        details?: {
          componentFailures?: unknown;
          runTestResult?: {
            failures?: unknown;
            codeCoverage?: unknown;
            codeCoverageWarnings?: unknown;
          };
        };
      };
    };

    const jobId = typeof parsed.result?.id === 'string' && parsed.result.id ? parsed.result.id : undefined;

    const rawCov = parsed.result?.details?.runTestResult?.codeCoverage;
    const minCov = options?.minCoveragePct ?? 0;
    const testsWereRequested =
      options?.testLevel === 'RunLocalTests' || Boolean(options?.testClasses && options.testClasses.length > 0);
    const coverageFailures = evaluateValidationCoverageFailures(rawCov, {
      minCoveragePct: minCov,
      requiredApexClasses: options?.requiredApexClasses,
      requiredTriggerNames: options?.requiredTriggerNames,
      testsWereRequested,
    });

    if (parsed.status === 0 && parsed.result?.success === true && coverageFailures.length === 0) {
      return {
        success: true,
        ...(jobId ? { jobId } : {}),
        componentFailures: [],
        testFailures: [],
        coverageFailures: [],
        coverageWarnings: [],
      };
    }

    const rawCompFailures = parsed.result?.details?.componentFailures;
    const compList = Array.isArray(rawCompFailures)
      ? rawCompFailures
      : rawCompFailures
        ? [rawCompFailures]
        : [];

    const componentFailures: ComponentFailure[] = compList.map((raw: unknown) => {
      const f = raw as Record<string, unknown>;
      const rawFile = String(f.fileName ?? '');
      const normalizedFile = path.isAbsolute(rawFile)
        ? path.relative(workspaceRoot, rawFile).replace(/\\/g, '/')
        : rawFile.replace(/\\/g, '/');

      return {
        filePath: normalizedFile,
        componentType: String(f.componentType ?? 'Unknown'),
        fullName: String(f.fullName ?? 'Unknown'),
        lineNumber: f.lineNumber ? Number(f.lineNumber) : undefined,
        problem: String(f.problem ?? 'Unknown Salesforce compiler error'),
      };
    });

    const rawTestFailures = parsed.result?.details?.runTestResult?.failures;
    const testList = Array.isArray(rawTestFailures)
      ? rawTestFailures
      : rawTestFailures
        ? [rawTestFailures]
        : [];

    const testFailures: ApexTestFailure[] = testList.map((raw: unknown) => {
      const t = raw as Record<string, unknown>;
      return {
        className: String(t.name ?? 'UnknownTestClass'),
        methodName: String(t.methodName ?? 'unknownMethod'),
        message: String(t.message ?? 'Apex test assertion or runtime failure'),
        stackTrace: t.stackTrace ? String(t.stackTrace) : undefined,
      };
    });

    const rawCovWarnings = parsed.result?.details?.runTestResult?.codeCoverageWarnings;
    const covList = Array.isArray(rawCovWarnings)
      ? rawCovWarnings
      : rawCovWarnings
        ? [rawCovWarnings]
        : [];
    const coverageWarnings = covList.map((raw: unknown) => {
      const w = raw as Record<string, unknown>;
      return String(w.message ?? w.name ?? 'Code coverage warning');
    });

    return {
      success: false,
      ...(jobId ? { jobId } : {}),
      componentFailures,
      testFailures,
      coverageFailures,
      coverageWarnings,
      rawErrorSummary:
        parsed.message ??
        (coverageFailures.length > 0
          ? `Apex code coverage below ${minCov}% threshold for ${coverageFailures.map((c) => `${c.className} (${c.coveragePct}%)`).join(', ')}.`
          : undefined),
    };
  } catch {
    return {
      success: false,
      componentFailures: [],
      testFailures: [],
      coverageWarnings: [],
      rawErrorSummary: stdout.slice(0, 800),
    };
  }
}
