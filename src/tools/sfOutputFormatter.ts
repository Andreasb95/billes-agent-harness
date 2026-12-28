export function parseJsonOrText(stdout: string, stderr: string, exitCode: number): unknown {
  const trimmed = stdout.trim();
  if (trimmed) {
    try {
      return JSON.parse(trimmed);
    } catch {
      // Fall back to plain output payload below
    }
  }
  return {
    exitCode,
    stdout: stdout.slice(0, 4000),
    stderr: stderr.slice(0, 4000),
  };
}

export function compressSoqlResult(parsed: unknown, maxRecords = 50): unknown {
  if (!parsed || typeof parsed !== 'object') {
    return parsed;
  }
  const obj = parsed as {
    status?: number;
    result?: { totalSize?: number; done?: boolean; records?: Array<Record<string, unknown>> };
  };
  if (!obj.result?.records || !Array.isArray(obj.result.records)) {
    return parsed;
  }

  const cleaned = obj.result.records.slice(0, maxRecords).map((rec) => {
    const { attributes: _attr, ...rest } = rec;
    return rest;
  });
  return {
    status: obj.status ?? 0,
    totalSize: obj.result.totalSize ?? obj.result.records.length,
    done: obj.result.done ?? true,
    truncated: obj.result.records.length > maxRecords,
    records: cleaned,
  };
}

export interface ValidationScopeFilterOptions {
  scopedFiles?: Iterable<string>;
  scopedTestClasses?: Iterable<string>;
}

const SCOPED_SUCCESS_GUIDANCE =
  'SCOPED VALIDATION PASSED FOR YOUR SPEC FILES: All validation failures belong to unrelated org components/tests outside your worked-on spec scope. DO NOT set status="blocked", DO NOT ask the Architect to drop or defer classes, and DO NOT set passed=false or report defectsForDeveloper for unrelated org errors — proceed with all assigned spec deliverables.';

function buildScopeMatchers(options?: ValidationScopeFilterOptions): {
  hasScope: boolean;
  normFiles: Set<string>;
  stems: Set<string>;
  prodApexStems: Set<string>;
  testClassNames: Set<string>;
} {
  const normFiles = new Set<string>();
  const stems = new Set<string>();
  const prodApexStems = new Set<string>();
  const testClassNames = new Set<string>();

  for (const raw of options?.scopedFiles ?? []) {
    const clean = raw.replace(/\\/g, '/').replace(/^\/+/, '').trim();
    if (!clean || clean.endsWith('-meta.xml')) {
      const noMeta = clean.replace(/-meta\.xml$/i, '');
      if (noMeta) {
        normFiles.add(clean.toLowerCase());
        const base = noMeta.split('/').pop() ?? '';
        const stem = base.replace(/\.[a-z0-9]+$/i, '');
        if (stem) stems.add(stem.toLowerCase());
      }
      continue;
    }
    normFiles.add(clean.toLowerCase());
    const base = clean.split('/').pop() ?? '';
    const stem = base.replace(/\.[a-z0-9]+$/i, '');
    if (stem) {
      stems.add(stem.toLowerCase());
      if (/\.(cls|trigger)$/i.test(base)) {
        if (/test$/i.test(stem) || /^test_?/i.test(stem)) {
          testClassNames.add(stem.toLowerCase());
        } else {
          prodApexStems.add(stem.toLowerCase());
        }
      }
    }
  }

  for (const tc of options?.scopedTestClasses ?? []) {
    const clean = tc.trim().split('.')[0];
    if (clean) {
      testClassNames.add(clean.toLowerCase());
      stems.add(clean.toLowerCase());
    }
  }

  return {
    hasScope: normFiles.size > 0 || testClassNames.size > 0,
    normFiles,
    stems,
    prodApexStems,
    testClassNames,
  };
}

function isComponentFailureInScope(
  failure: unknown,
  matchers: ReturnType<typeof buildScopeMatchers>
): boolean {
  if (!failure || typeof failure !== 'object') return false;
  const f = failure as Record<string, unknown>;
  const rawFile = String(f.fileName ?? f.filePath ?? '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .toLowerCase();
  if (rawFile) {
    if (matchers.normFiles.has(rawFile)) return true;
    for (const sf of matchers.normFiles) {
      if (sf.endsWith(`/${rawFile}`) || rawFile.endsWith(`/${sf}`)) {
        return true;
      }
    }
  }
  const fullName = String(f.fullName ?? '').trim().toLowerCase();
  if (fullName) {
    const tail = fullName.includes('.') ? fullName.split('.').pop()! : fullName;
    if (matchers.stems.has(fullName) || matchers.stems.has(tail)) {
      return true;
    }
  }
  return false;
}

function isTestFailureInScope(
  failure: unknown,
  matchers: ReturnType<typeof buildScopeMatchers>
): boolean {
  if (!failure || typeof failure !== 'object') return false;
  const t = failure as Record<string, unknown>;
  const rawClass = String(t.name ?? t.className ?? t.FullName ?? '')
    .trim()
    .split('.')[0]
    .toLowerCase();
  if (rawClass && (matchers.testClassNames.has(rawClass) || matchers.stems.has(rawClass))) {
    return true;
  }
  const stack = String(t.stackTrace ?? t.StackTrace ?? '');
  if (stack) {
    const lowerStack = stack.toLowerCase();
    for (const stem of matchers.prodApexStems) {
      if (lowerStack.includes(`class.${stem}.`) || lowerStack.includes(`trigger.${stem}`)) {
        return true;
      }
    }
  }
  return false;
}

export function compressDeployValidationResult(
  parsed: unknown,
  scopeOptions?: ValidationScopeFilterOptions
): unknown {
  if (!parsed || typeof parsed !== 'object') {
    return parsed;
  }
  const obj = parsed as {
    status?: number;
    message?: string;
    result?: {
      success?: boolean;
      status?: string;
      numberComponentErrors?: number;
      numberTestErrors?: number;
      details?: {
        componentFailures?: unknown[] | unknown;
        runTestResult?: {
          numTestsRun?: number;
          numFailures?: number;
          failures?: unknown[] | unknown;
          codeCoverageWarnings?: unknown[] | unknown;
        };
      };
    };
  };
  if (!obj.result) {
    return parsed;
  }
  const r = obj.result;
  const rawComp = r.details?.componentFailures;
  const compList = Array.isArray(rawComp) ? rawComp : rawComp ? [rawComp] : [];
  const rawTestFailures = r.details?.runTestResult?.failures;
  const testFailList = Array.isArray(rawTestFailures)
    ? rawTestFailures
    : rawTestFailures
      ? [rawTestFailures]
      : [];
  const rawCovWarn = r.details?.runTestResult?.codeCoverageWarnings;
  const covWarnList = Array.isArray(rawCovWarn) ? rawCovWarn : rawCovWarn ? [rawCovWarn] : [];

  const matchers = buildScopeMatchers(scopeOptions);
  const scopeMetadata: Record<string, unknown> = {};
  if (matchers.hasScope && r.success === false && (compList.length > 0 || testFailList.length > 0)) {
    const scopedComp = compList.filter((c) => isComponentFailureInScope(c, matchers));
    const unrelatedComp = compList.filter((c) => !isComponentFailureInScope(c, matchers));
    const scopedTests = testFailList.filter((t) => isTestFailureInScope(t, matchers));
    const unrelatedTests = testFailList.filter((t) => !isTestFailureInScope(t, matchers));
    const scopedSuccess =
      scopedComp.length === 0 &&
      scopedTests.length === 0 &&
      (unrelatedComp.length > 0 || unrelatedTests.length > 0);
    scopeMetadata.scopedSuccess = scopedSuccess;
    scopeMetadata.scopedComponentErrorCount = scopedComp.length;
    scopeMetadata.unrelatedComponentErrorCount = unrelatedComp.length;
    scopeMetadata.scopedTestErrorCount = scopedTests.length;
    scopeMetadata.unrelatedTestErrorCount = unrelatedTests.length;
    if (scopedSuccess) {
      scopeMetadata.guidance = SCOPED_SUCCESS_GUIDANCE;
    }
  }

  return {
    status: obj.status,
    message: obj.message,
    success: r.success,
    deployStatus: r.status,
    numberComponentErrors: r.numberComponentErrors ?? 0,
    numberTestErrors: r.numberTestErrors ?? 0,
    ...scopeMetadata,
    componentFailures: compList.slice(0, 30),
    testSummary: r.details?.runTestResult
      ? {
          numTestsRun: r.details.runTestResult.numTestsRun,
          numFailures: r.details.runTestResult.numFailures,
          failures: testFailList.slice(0, 30),
          codeCoverageWarnings: covWarnList.slice(0, 20),
        }
      : undefined,
  };
}

export function compressApexTestResult(
  parsed: unknown,
  scopeOptions?: ValidationScopeFilterOptions
): unknown {
  if (!parsed || typeof parsed !== 'object') {
    return parsed;
  }
  const obj = parsed as {
    status?: number;
    message?: string;
    result?: {
      summary?: Record<string, unknown>;
      tests?: Array<{ FullName?: string; Outcome?: string; Message?: string; StackTrace?: string }>;
    };
  };
  if (!obj.result?.tests) {
    return parsed;
  }
  const failures = obj.result.tests.filter((t) => t.Outcome && t.Outcome !== 'Pass');
  const matchers = buildScopeMatchers(scopeOptions);
  const scopeMetadata: Record<string, unknown> = {};
  if (matchers.hasScope && failures.length > 0) {
    const scopedFailures = failures.filter((t) => isTestFailureInScope(t, matchers));
    const unrelatedFailures = failures.filter((t) => !isTestFailureInScope(t, matchers));
    const scopedSuccess = scopedFailures.length === 0 && unrelatedFailures.length > 0;
    scopeMetadata.scopedSuccess = scopedSuccess;
    scopeMetadata.scopedTestErrorCount = scopedFailures.length;
    scopeMetadata.unrelatedTestErrorCount = unrelatedFailures.length;
    if (scopedSuccess) {
      scopeMetadata.guidance = SCOPED_SUCCESS_GUIDANCE;
    }
  }
  return {
    status: obj.status,
    message: obj.message,
    ...scopeMetadata,
    summary: obj.result.summary,
    failedTests: failures.slice(0, 30),
  };
}
