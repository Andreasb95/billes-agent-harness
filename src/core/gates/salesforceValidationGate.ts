import * as path from 'node:path';
import { execSfDeploy } from '../../utils/processRunner';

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

export interface ValidationGateOptions {
  sourceDirs?: string[];
  testClasses?: string[];
}

export interface ValidationGateResult {
  success: boolean;
  componentFailures: ComponentFailure[];
  testFailures: ApexTestFailure[];
  coverageWarnings: string[];
  rawErrorSummary?: string;
}

export async function runSalesforceValidationGate(
  workspaceRoot: string,
  targetOrg: string,
  options?: ValidationGateOptions
): Promise<ValidationGateResult> {
  const sourceDirs = options?.sourceDirs?.length ? options.sourceDirs : ['force-app'];
  const cliArgs = ['project', 'deploy', 'validate'];

  for (const dir of sourceDirs) {
    cliArgs.push('--source-dir', dir);
  }

  cliArgs.push('--target-org', targetOrg);

  if (options?.testClasses && options.testClasses.length > 0) {
    cliArgs.push('--test-level', 'RunSpecifiedTests', '--tests', ...options.testClasses);
  }

  cliArgs.push('--json');

  const res = await execSfDeploy(cliArgs, workspaceRoot, { targetOrg, waitMinutes: 45 });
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
        success?: boolean;
        details?: {
          componentFailures?: unknown;
          runTestResult?: {
            failures?: unknown;
            codeCoverageWarnings?: unknown;
          };
        };
      };
    };

    if (parsed.status === 0 && parsed.result?.success === true) {
      return {
        success: true,
        componentFailures: [],
        testFailures: [],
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
      componentFailures,
      testFailures,
      coverageWarnings,
      rawErrorSummary: parsed.message,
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
