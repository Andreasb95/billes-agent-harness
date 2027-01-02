import { extractSalesforceRemediationHints } from './sfErrorHints';

export function formatUncoveredLineRanges(lines: number[]): string {
  if (!Array.isArray(lines) || lines.length === 0) {
    return '';
  }
  const uniqueSorted = Array.from(
    new Set(lines.filter((n) => Number.isFinite(n) && n > 0).map((n) => Math.trunc(n)))
  ).sort((a, b) => a - b);

  if (uniqueSorted.length === 0) {
    return '';
  }

  const ranges: string[] = [];
  let start = uniqueSorted[0];
  let end = uniqueSorted[0];

  for (let i = 1; i < uniqueSorted.length; i++) {
    const current = uniqueSorted[i];
    if (current === end + 1) {
      end = current;
    } else {
      ranges.push(start === end ? String(start) : `${start}-${end}`);
      start = current;
      end = current;
    }
  }
  ranges.push(start === end ? String(start) : `${start}-${end}`);
  return ranges.join(', ');
}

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
  scopedClasses?: Iterable<string>;
}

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
        if (/tests?$/i.test(stem) || /^tests?_?/i.test(stem)) {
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

  for (const rawClass of options?.scopedClasses ?? []) {
    const clean = rawClass
      .replace(/\\/g, '/')
      .replace(/^\/+/, '')
      .replace(/-meta\.xml$/i, '')
      .trim();
    if (!clean) continue;
    const base = clean.split('/').pop() ?? '';
    const stem = base.replace(/\.(cls|trigger)$/i, '').split('.')[0];
    if (stem) {
      const lower = stem.toLowerCase();
      stems.add(lower);
      prodApexStems.add(lower);
    }
  }

  return {
    hasScope: normFiles.size > 0 || testClassNames.size > 0 || prodApexStems.size > 0,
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

interface SummarizedCodeCoverage {
  name: string;
  type?: string;
  coveragePct: number;
  numLocations?: number;
  numLocationsNotCovered?: number;
  uncoveredLines: number[];
  uncoveredRanges: string;
}

function projectComponentFailure(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object') return raw;
  const f = raw as Record<string, unknown>;
  const fileName = f.fileName ?? f.filePath;
  return {
    ...(fileName !== undefined ? { fileName } : {}),
    ...(f.fullName !== undefined ? { fullName: f.fullName } : {}),
    ...(f.lineNumber !== undefined ? { lineNumber: f.lineNumber } : {}),
    ...(f.columnNumber !== undefined ? { columnNumber: f.columnNumber } : {}),
    ...(f.problem !== undefined ? { problem: f.problem } : {}),
    ...(f.problemType !== undefined ? { problemType: f.problemType } : {}),
  };
}

function projectDeployTestFailure(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object') return raw;
  const t = raw as Record<string, unknown>;
  return {
    ...(t.name !== undefined ? { name: t.name } : {}),
    ...(t.methodName !== undefined ? { methodName: t.methodName } : {}),
    ...(t.message !== undefined ? { message: t.message } : {}),
    ...(t.stackTrace !== undefined ? { stackTrace: t.stackTrace } : {}),
  };
}

const APEX_TEST_SUMMARY_KEYS = [
  'outcome',
  'testsRan',
  'passing',
  'failing',
  'passRate',
  'testRunCoverage',
  'orgWideCoverage',
] as const;

function projectApexTestSummary(raw: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const out: Record<string, unknown> = {};
  for (const key of APEX_TEST_SUMMARY_KEYS) {
    if (raw[key] !== undefined) {
      out[key] = raw[key];
    }
  }
  return out;
}

function projectApexTestFailure(raw: Record<string, unknown>): Record<string, unknown> {
  const fullName = raw.FullName ?? raw.fullName;
  const methodName = raw.MethodName ?? raw.methodName;
  const message = raw.Message ?? raw.message;
  const stackTrace = raw.StackTrace ?? raw.stackTrace;
  const projected: Record<string, unknown> = {
    ...(fullName !== undefined ? { fullName } : {}),
    ...(methodName !== undefined ? { methodName } : {}),
    ...(message !== undefined ? { message } : {}),
    ...(stackTrace !== undefined ? { stackTrace } : {}),
  };
  if (fullName !== undefined) {
    // Non-enumerable backward-compatibility alias so JSON serialization emits only `fullName`
    Object.defineProperty(projected, 'FullName', {
      value: fullName,
      enumerable: false,
      configurable: true,
    });
  }
  return projected;
}

export function compressAgentTestResult(parsed: unknown): unknown {
  if (!parsed || typeof parsed !== 'object') {
    return parsed;
  }
  const obj = parsed as {
    status?: number;
    message?: string;
    result?: Record<string, unknown>;
  };
  if (!obj.result || typeof obj.result !== 'object') {
    return parsed;
  }
  const r = obj.result;
  const rawCases = Array.isArray(r.testCases)
    ? r.testCases
    : Array.isArray(r.tests)
      ? r.tests
      : undefined;
  if (!rawCases && !r.summary) {
    return parsed;
  }

  const cases = rawCases ?? [];
  let passed = 0;
  let failed = 0;
  const failedTestCases: Array<Record<string, unknown>> = [];

  for (const item of cases) {
    if (!item || typeof item !== 'object') continue;
    const tc = item as Record<string, unknown>;
    const rawStatus = String(tc.status ?? tc.result ?? tc.outcome ?? '').toLowerCase();
    const isPass = rawStatus === 'pass' || rawStatus === 'passed' || rawStatus === 'completed';
    if (isPass) {
      passed += 1;
      continue;
    }
    failed += 1;
    if (failedTestCases.length < 25) {
      const inputs = tc.inputs && typeof tc.inputs === 'object' ? (tc.inputs as Record<string, unknown>) : undefined;
      const utterance = inputs?.utterance ?? tc.utterance;
      const rawResults = Array.isArray(tc.testResults) ? tc.testResults : [];
      const failedAssertions = rawResults
        .filter((ar) => {
          if (!ar || typeof ar !== 'object') return false;
          const resVal = String((ar as Record<string, unknown>).result ?? (ar as Record<string, unknown>).status ?? '').toLowerCase();
          return resVal !== 'pass' && resVal !== 'passed';
        })
        .slice(0, 10)
        .map((ar) => {
          const a = ar as Record<string, unknown>;
          return {
            ...(a.name !== undefined ? { name: a.name } : {}),
            ...(a.result !== undefined ? { result: a.result } : {}),
            ...(a.expectedValue !== undefined ? { expectedValue: a.expectedValue } : {}),
            ...(a.actualValue !== undefined ? { actualValue: a.actualValue } : {}),
            ...(a.explanation !== undefined ? { explanation: String(a.explanation).slice(0, 300) } : {}),
          };
        });
      failedTestCases.push({
        ...(tc.testNumber !== undefined ? { testNumber: tc.testNumber } : {}),
        ...(tc.status !== undefined ? { status: tc.status } : {}),
        ...(utterance !== undefined ? { utterance: String(utterance).slice(0, 300) } : {}),
        ...(tc.errorMessage !== undefined ? { errorMessage: String(tc.errorMessage).slice(0, 400) } : {}),
        ...(failedAssertions.length > 0 ? { failedAssertions } : {}),
      });
    }
  }

  return {
    status: obj.status,
    ...(obj.message ? { message: obj.message } : {}),
    ...(r.runId !== undefined ? { runId: r.runId } : {}),
    ...(r.subjectName !== undefined ? { subjectName: r.subjectName } : {}),
    ...(r.status !== undefined ? { testStatus: r.status } : {}),
    summary:
      cases.length > 0
        ? { total: cases.length, passed, failed }
        : r.summary,
    ...(failedTestCases.length > 0 ? { failedTestCases } : {}),
  };
}

function summarizeCodeCoverageEntries(
  rawCov: unknown,
  matchers?: ReturnType<typeof buildScopeMatchers>
): SummarizedCodeCoverage[] {
  const unwrapped =
    rawCov && typeof rawCov === 'object' && !Array.isArray(rawCov) && 'coverage' in rawCov
      ? (rawCov as { coverage?: unknown }).coverage
      : rawCov;
  const entries = Array.isArray(unwrapped) ? unwrapped : unwrapped ? [unwrapped] : [];
  const summarized: SummarizedCodeCoverage[] = [];

  for (const rawEntry of entries) {
    if (!rawEntry || typeof rawEntry !== 'object') continue;
    const entry = rawEntry as Record<string, unknown>;
    const name = String(entry.name ?? '');
    if (!name) continue;

    let numLocations = entry.numLocations !== undefined ? Number(entry.numLocations) : undefined;
    let numNotCovered =
      entry.numLocationsNotCovered !== undefined ? Number(entry.numLocationsNotCovered) : undefined;

    let uncoveredLines: number[] = [];
    if (entry.locationsNotCovered !== undefined) {
      const rawUncov = entry.locationsNotCovered;
      const uncovList = Array.isArray(rawUncov) ? rawUncov : rawUncov ? [rawUncov] : [];
      uncoveredLines = uncovList
        .map((loc) => Number((loc as Record<string, unknown>)?.line ?? 0))
        .filter((n) => n > 0);
    } else if (entry.lines && typeof entry.lines === 'object') {
      const lineEntries = Object.entries(entry.lines as Record<string, unknown>);
      const total = lineEntries.length;
      const uncov = lineEntries
        .filter(([, covered]) => Number(covered) === 0)
        .map(([line]) => Number(line))
        .filter((n) => n > 0);
      if (numLocations === undefined) numLocations = total;
      if (numNotCovered === undefined) numNotCovered = uncov.length;
      uncoveredLines = uncov;
    }

    let coveragePct: number;
    if (typeof entry.coveredPercent === 'number') {
      coveragePct = Math.round(entry.coveredPercent);
    } else if (numLocations && numLocations > 0 && numNotCovered !== undefined) {
      coveragePct = Math.round(((numLocations - numNotCovered) / numLocations) * 100);
    } else {
      continue;
    }

    const isScoped = Boolean(matchers?.hasScope && matchers.prodApexStems.has(name.toLowerCase()));
    if (coveragePct >= 100 && !isScoped) {
      continue;
    }

    summarized.push({
      name,
      ...(entry.type ? { type: String(entry.type) } : {}),
      coveragePct,
      ...(numLocations !== undefined ? { numLocations } : {}),
      ...(numNotCovered !== undefined ? { numLocationsNotCovered: numNotCovered } : {}),
      uncoveredLines: uncoveredLines.slice(0, 25),
      uncoveredRanges: formatUncoveredLineRanges(uncoveredLines),
    });
  }

  // Prioritize scoped (worked-on) classes first, then lowest coveragePct so worked-on gaps are never displaced
  summarized.sort((a, b) => {
    const aScoped = matchers?.hasScope && matchers.prodApexStems.has(a.name.toLowerCase()) ? 1 : 0;
    const bScoped = matchers?.hasScope && matchers.prodApexStems.has(b.name.toLowerCase()) ? 1 : 0;
    if (aScoped !== bScoped) return bScoped - aScoped;
    return a.coveragePct - b.coveragePct;
  });
  return summarized.slice(0, 25);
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
      id?: string;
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
          codeCoverage?: unknown[] | unknown;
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
    scopeMetadata.scopedSuccess = false;
    scopeMetadata.scopedComponentErrorCount = scopedComp.length;
    scopeMetadata.unrelatedComponentErrorCount = unrelatedComp.length;
    scopeMetadata.scopedTestErrorCount = scopedTests.length;
    scopeMetadata.unrelatedTestErrorCount = unrelatedTests.length;
  }

  const errorMessages: string[] = [];
  if (typeof obj.message === 'string' && obj.message.trim()) {
    errorMessages.push(obj.message);
  }
  for (const raw of compList) {
    if (raw && typeof raw === 'object') {
      const f = raw as Record<string, unknown>;
      if (typeof f.problem === 'string') errorMessages.push(f.problem);
      if (typeof f.message === 'string') errorMessages.push(f.message);
    } else if (typeof raw === 'string') {
      errorMessages.push(raw);
    }
  }
  for (const raw of testFailList) {
    if (raw && typeof raw === 'object') {
      const t = raw as Record<string, unknown>;
      if (typeof t.message === 'string') errorMessages.push(t.message);
      if (typeof t.Message === 'string') errorMessages.push(t.Message);
      if (typeof t.stackTrace === 'string') errorMessages.push(t.stackTrace);
      if (typeof t.StackTrace === 'string') errorMessages.push(t.StackTrace);
    } else if (typeof raw === 'string') {
      errorMessages.push(raw);
    }
  }
  for (const raw of covWarnList) {
    if (raw && typeof raw === 'object') {
      const w = raw as Record<string, unknown>;
      if (typeof w.message === 'string') errorMessages.push(w.message);
      if (typeof w.name === 'string') errorMessages.push(w.name);
    } else if (typeof raw === 'string') {
      errorMessages.push(raw);
    }
  }
  const remediationHints = extractSalesforceRemediationHints(errorMessages);

  return {
    status: obj.status,
    message: obj.message,
    ...(typeof r.id === 'string' && r.id ? { jobId: r.id } : {}),
    success: r.success,
    deployStatus: r.status,
    numberComponentErrors: r.numberComponentErrors ?? 0,
    numberTestErrors: r.numberTestErrors ?? 0,
    ...scopeMetadata,
    componentFailures: compList.slice(0, 30).map(projectComponentFailure),
    testSummary: r.details?.runTestResult
      ? {
          numTestsRun: r.details.runTestResult.numTestsRun,
          numFailures: r.details.runTestResult.numFailures,
          failures: testFailList.slice(0, 30).map(projectDeployTestFailure),
          codeCoverage: summarizeCodeCoverageEntries(r.details.runTestResult.codeCoverage, matchers),
          codeCoverageWarnings: covWarnList.slice(0, 20),
        }
      : undefined,
    ...(remediationHints.length > 0 ? { remediationHints } : {}),
  };
}

export function compressApexTestResult(
  rawOrParsed: unknown,
  scopeOptions?: ValidationScopeFilterOptions | Iterable<string>
): unknown {
  let parsed = rawOrParsed;
  if (typeof parsed === 'string') {
    const trimmed = parsed.trim();
    if (!trimmed) return rawOrParsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return rawOrParsed;
    }
  }
  if (!parsed || typeof parsed !== 'object') {
    return parsed;
  }
  const obj = parsed as {
    status?: number;
    message?: string;
    result?: {
      summary?: Record<string, unknown>;
      tests?: Array<{ FullName?: string; Outcome?: string; Message?: string; StackTrace?: string }>;
      coverage?: unknown;
    };
  };
  if (!obj.result?.tests) {
    return parsed;
  }
  const normalizedScopeOptions: ValidationScopeFilterOptions | undefined =
    scopeOptions && typeof scopeOptions === 'object' && Symbol.iterator in scopeOptions
      ? { scopedClasses: scopeOptions as Iterable<string> }
      : (scopeOptions as ValidationScopeFilterOptions | undefined);
  const failures = obj.result.tests.filter((t) => t.Outcome && t.Outcome !== 'Pass');
  const matchers = buildScopeMatchers(normalizedScopeOptions);
  const scopeMetadata: Record<string, unknown> = {};
  if (matchers.hasScope && failures.length > 0) {
    const scopedFailures = failures.filter((t) => isTestFailureInScope(t, matchers));
    const unrelatedFailures = failures.filter((t) => !isTestFailureInScope(t, matchers));
    scopeMetadata.scopedSuccess = false;
    scopeMetadata.scopedTestErrorCount = scopedFailures.length;
    scopeMetadata.unrelatedTestErrorCount = unrelatedFailures.length;
  }
  const codeCoverage = summarizeCodeCoverageEntries(obj.result.coverage, matchers);
  const errorMessages: string[] = [];
  if (typeof obj.message === 'string' && obj.message.trim()) {
    errorMessages.push(obj.message);
  }
  for (const t of failures) {
    if (typeof t.Message === 'string') errorMessages.push(t.Message);
    if (typeof t.StackTrace === 'string') errorMessages.push(t.StackTrace);
  }
  const remediationHints = extractSalesforceRemediationHints(errorMessages);

  return {
    status: obj.status,
    message: obj.message,
    ...scopeMetadata,
    summary: projectApexTestSummary(obj.result.summary),
    failedTests: failures.slice(0, 30).map((f) => projectApexTestFailure(f as Record<string, unknown>)),
    ...(codeCoverage.length > 0 ? { codeCoverage } : {}),
    ...(remediationHints.length > 0 ? { remediationHints } : {}),
  };
}
