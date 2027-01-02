import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { execSfDeploy } from '../../utils/processRunner';
import { resolveSourceDirsOrManifestArgs } from '../../utils/sfdxProject';
import { extractSalesforceRemediationHints, type SfRemediationHint } from '../../tools/sfErrorHints';
import { formatUncoveredLineRanges } from '../../tools/sfOutputFormatter';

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

export interface CoverageSourceSnippet {
  range: string;
  startLine: number;
  endLine: number;
  snippet: string;
}

export interface ApexCoverageFailure {
  className: string;
  coveragePct: number;
  requiredPct: number;
  uncoveredLines: number[];
  uncoveredRanges?: string;
  sourceSnippets?: CoverageSourceSnippet[];
}

export type CoverageFailure = ApexCoverageFailure;

export interface ApexCoverageEntry {
  name: string;
  numLinesCovered: number;
  numLinesUncovered: number;
  coveragePct?: number;
  uncoveredLines?: number[];
}

export interface ApexCoverageGap {
  name: string;
  coveragePct: number;
  numLinesCovered: number;
  numLinesUncovered: number;
  totalLines: number;
  uncoveredLines?: number[];
  uncoveredRanges?: string;
}

export interface ApexCoverageSummary {
  overallPct: number;
  totalLines: number;
  coveredLines: number;
  totalClasses: number;
  belowThresholdClasses: ApexCoverageGap[];
  zeroCoverageClasses: string[];
  highestRiskGaps: ApexCoverageGap[];
}

const MAX_HIGHEST_RISK_GAPS = 5;

/**
 * Computes structured Apex code coverage telemetry across classes/triggers,
 * highlighting below-threshold classes, 0%-coverage classes, and the top 5
 * highest-risk gaps sorted descending by uncovered line count.
 */
export function computeApexCoverageSummary(
  entries: Array<{
    name: string;
    numLinesCovered: number;
    numLinesUncovered: number;
    coveragePct?: number;
    uncoveredLines?: number[];
  }>,
  minCoveragePct = 75
): ApexCoverageSummary {
  if (!Array.isArray(entries) || entries.length === 0) {
    return {
      overallPct: 100,
      totalLines: 0,
      coveredLines: 0,
      totalClasses: 0,
      belowThresholdClasses: [],
      zeroCoverageClasses: [],
      highestRiskGaps: [],
    };
  }

  const threshold = Number.isFinite(minCoveragePct) ? Math.max(0, minCoveragePct) : 75;
  let totalLines = 0;
  let coveredLines = 0;
  const normalized: ApexCoverageGap[] = [];

  for (const entry of entries) {
    const name = String(entry.name ?? '').trim() || 'Unknown';
    const numLinesCovered = Math.max(0, Math.trunc(Number(entry.numLinesCovered) || 0));
    const numLinesUncovered = Math.max(0, Math.trunc(Number(entry.numLinesUncovered) || 0));
    const classTotalLines = numLinesCovered + numLinesUncovered;

    totalLines += classTotalLines;
    coveredLines += numLinesCovered;

    const coveragePct =
      typeof entry.coveragePct === 'number' && Number.isFinite(entry.coveragePct)
        ? Math.round(Math.min(100, Math.max(0, entry.coveragePct)))
        : classTotalLines > 0
          ? Math.round((numLinesCovered / classTotalLines) * 100)
          : 100;

    const cleanUncoveredLines = Array.isArray(entry.uncoveredLines)
      ? entry.uncoveredLines.filter((n) => Number.isFinite(n) && n > 0).map((n) => Math.trunc(n))
      : undefined;
    const uncoveredRanges =
      cleanUncoveredLines && cleanUncoveredLines.length > 0
        ? formatUncoveredLineRanges(cleanUncoveredLines)
        : undefined;

    normalized.push({
      name,
      coveragePct,
      numLinesCovered,
      numLinesUncovered,
      totalLines: classTotalLines,
      ...(cleanUncoveredLines && cleanUncoveredLines.length > 0 ? { uncoveredLines: cleanUncoveredLines } : {}),
      ...(uncoveredRanges ? { uncoveredRanges } : {}),
    });
  }

  const overallPct = totalLines > 0 ? Math.round((coveredLines / totalLines) * 100) : 100;

  const belowThresholdClasses = normalized
    .filter((item) => item.coveragePct < threshold)
    .sort(
      (a, b) =>
        a.coveragePct - b.coveragePct ||
        b.numLinesUncovered - a.numLinesUncovered ||
        a.name.localeCompare(b.name)
    );

  const zeroCoverageClasses = normalized
    .filter((item) => item.coveragePct === 0)
    .map((item) => item.name);

  const highestRiskGaps = normalized
    .filter((item) => item.numLinesUncovered > 0)
    .sort(
      (a, b) =>
        b.numLinesUncovered - a.numLinesUncovered ||
        a.coveragePct - b.coveragePct ||
        a.name.localeCompare(b.name)
    )
    .slice(0, MAX_HIGHEST_RISK_GAPS);

  return {
    overallPct,
    totalLines,
    coveredLines,
    totalClasses: normalized.length,
    belowThresholdClasses,
    zeroCoverageClasses,
    highestRiskGaps,
  };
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
  remediationHints?: SfRemediationHint[];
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
        const allUncoveredLines = uncovList
          .map((loc) => Number((loc as Record<string, unknown>).line ?? 0))
          .filter((n) => n > 0);
        const uncoveredLines = allUncoveredLines.slice(0, 25);
        const uncoveredRanges = formatUncoveredLineRanges(allUncoveredLines);
        coverageFailures.push({
          className: name,
          coveragePct: pct,
          requiredPct: effectiveReq,
          uncoveredLines,
          ...(uncoveredRanges ? { uncoveredRanges } : {}),
        });
      }
    }
  }

  return coverageFailures;
}

const SKIP_SEARCH_DIRS = new Set(['node_modules', '.git', '.sfdx', '.sf', 'dist', 'target', '.vscode']);
const MAX_SNIPPET_FILE_BYTES = 512 * 1024;
const MAX_LINES_PER_SNIPPET = 12;

function collapseUncoveredLineRanges(lines: number[]): Array<{ start: number; end: number }> {
  const uniqueSorted = Array.from(
    new Set(lines.filter((n) => Number.isFinite(n) && n > 0).map((n) => Math.trunc(n)))
  ).sort((a, b) => a - b);
  if (uniqueSorted.length === 0) return [];

  const ranges: Array<{ start: number; end: number }> = [];
  let start = uniqueSorted[0];
  let end = uniqueSorted[0];
  for (let i = 1; i < uniqueSorted.length; i++) {
    const cur = uniqueSorted[i];
    if (cur === end + 1) {
      end = cur;
    } else {
      ranges.push({ start, end });
      start = cur;
      end = cur;
    }
  }
  ranges.push({ start, end });
  return ranges;
}

async function findApexSourceFile(workspaceRoot: string, className: string): Promise<string | null> {
  const trimmed = className.trim();
  if (!trimmed || /[\\/]/.test(trimmed)) return null;

  const directCandidates = [
    path.join(workspaceRoot, 'force-app', 'main', 'default', 'classes', `${trimmed}.cls`),
    path.join(workspaceRoot, 'force-app', 'main', 'default', 'triggers', `${trimmed}.trigger`),
    path.join(workspaceRoot, 'classes', `${trimmed}.cls`),
    path.join(workspaceRoot, 'triggers', `${trimmed}.trigger`),
    path.join(workspaceRoot, `${trimmed}.cls`),
    path.join(workspaceRoot, `${trimmed}.trigger`),
  ];

  for (const candidate of directCandidates) {
    try {
      const st = await fs.stat(candidate);
      if (st.isFile() && st.size <= MAX_SNIPPET_FILE_BYTES) {
        return candidate;
      }
    } catch {
      // Try next candidate
    }
  }

  const targetCls = `${trimmed.toLowerCase()}.cls`;
  const targetTrg = `${trimmed.toLowerCase()}.trigger`;
  const queue: Array<{ dir: string; depth: number }> = [{ dir: workspaceRoot, depth: 0 }];
  let visited = 0;

  while (queue.length > 0 && visited < 2000) {
    const current = queue.shift()!;
    let entries;
    try {
      entries = await fs.readdir(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      visited++;
      if (visited > 2000) break;
      const fullPath = path.join(current.dir, entry.name);
      if (entry.isFile()) {
        const lower = entry.name.toLowerCase();
        if (lower === targetCls || lower === targetTrg) {
          try {
            const st = await fs.stat(fullPath);
            if (st.size <= MAX_SNIPPET_FILE_BYTES) {
              return fullPath;
            }
          } catch {
            // Ignore unreadable file
          }
        }
      } else if (entry.isDirectory() && current.depth < 6 && !SKIP_SEARCH_DIRS.has(entry.name)) {
        queue.push({ dir: fullPath, depth: current.depth + 1 });
      }
    }
  }

  return null;
}

/**
 * Reads local `.cls` / `.trigger` source files (bounded, non-throwing) and attaches
 * compact `±1` line source snippets around the first few uncovered line ranges.
 */
export async function enrichCoverageFailuresWithSourceSnippets(
  workspaceRoot: string,
  failures: CoverageFailure[],
  maxSnippetsPerClass = 3
): Promise<CoverageFailure[]> {
  if (!Array.isArray(failures) || failures.length === 0) {
    return [];
  }

  const limit = Math.max(0, Math.trunc(maxSnippetsPerClass));
  const results: CoverageFailure[] = [];

  for (const failure of failures) {
    const uncoveredRanges =
      failure.uncoveredRanges || formatUncoveredLineRanges(failure.uncoveredLines);
    const base: CoverageFailure = {
      ...failure,
      ...(uncoveredRanges ? { uncoveredRanges } : {}),
    };

    if (limit === 0 || !workspaceRoot || failure.uncoveredLines.length === 0) {
      results.push(base);
      continue;
    }

    try {
      const sourceFile = await findApexSourceFile(workspaceRoot, failure.className);
      if (!sourceFile) {
        results.push(base);
        continue;
      }

      const content = await fs.readFile(sourceFile, 'utf8');
      const fileLines = content.split(/\r?\n/);
      if (fileLines.length === 0) {
        results.push(base);
        continue;
      }

      const uncoveredSet = new Set(
        failure.uncoveredLines.filter((n) => Number.isFinite(n) && n > 0).map((n) => Math.trunc(n))
      );
      const ranges = collapseUncoveredLineRanges(failure.uncoveredLines).slice(0, limit);
      const snippets: CoverageSourceSnippet[] = [];

      for (const range of ranges) {
        if (range.start > fileLines.length) continue;
        const ctxStart = Math.max(1, range.start - 1);
        const ctxEnd = Math.min(fileLines.length, range.end + 1, ctxStart + MAX_LINES_PER_SNIPPET - 1);
        const width = String(ctxEnd).length;
        const renderedLines: string[] = [];

        for (let lineNo = ctxStart; lineNo <= ctxEnd; lineNo++) {
          const marker = uncoveredSet.has(lineNo) ? '>' : ' ';
          const paddedNo = String(lineNo).padStart(width, ' ');
          renderedLines.push(`${marker} ${paddedNo} | ${fileLines[lineNo - 1] ?? ''}`);
        }

        snippets.push({
          range: range.start === range.end ? String(range.start) : `${range.start}-${range.end}`,
          startLine: ctxStart,
          endLine: ctxEnd,
          snippet: renderedLines.join('\n'),
        });
      }

      results.push({
        ...base,
        ...(snippets.length > 0 ? { sourceSnippets: snippets } : {}),
      });
    } catch {
      results.push(base);
    }
  }

  return results;
}

export function formatCoverageFailuresFeedback(
  failures: CoverageFailure[],
  minCoveragePct?: number
): string {
  if (!Array.isArray(failures) || failures.length === 0) {
    return '';
  }

  const thresholdLabel =
    minCoveragePct !== undefined ? `${minCoveragePct}%` : `${failures[0].requiredPct}%`;
  const header = `Apex code coverage below ${thresholdLabel} threshold for ${failures
    .map((c) => `${c.className} (${c.coveragePct}%)`)
    .join(', ')}.`;

  const details: string[] = [header];
  for (const failure of failures) {
    const ranges = failure.uncoveredRanges || formatUncoveredLineRanges(failure.uncoveredLines);
    if (ranges) {
      details.push(`${failure.className} uncovered lines: ${ranges}`);
    }
    if (failure.sourceSnippets && failure.sourceSnippets.length > 0) {
      for (const s of failure.sourceSnippets) {
        details.push(`[${failure.className} lines ${s.range}]\n${s.snippet}`);
      }
    }
  }

  return details.join('\n');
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
    const rawErrorSummary = res.stderr || 'sf project deploy validate returned no output.';
    const remediationHints = extractSalesforceRemediationHints([rawErrorSummary]);
    return {
      success: false,
      componentFailures: [],
      testFailures: [],
      coverageWarnings: [],
      ...(remediationHints.length > 0 ? { remediationHints } : {}),
      rawErrorSummary,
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

    const enrichedCoverageFailures =
      coverageFailures.length > 0
        ? await enrichCoverageFailuresWithSourceSnippets(workspaceRoot, coverageFailures)
        : [];
    const coverageFeedback =
      enrichedCoverageFailures.length > 0
        ? formatCoverageFailuresFeedback(enrichedCoverageFailures, minCov)
        : undefined;

    const hintInputs: string[] = [];
    if (typeof parsed.message === 'string' && parsed.message.trim()) {
      hintInputs.push(parsed.message);
    }
    for (const cf of componentFailures) {
      hintInputs.push(cf.problem);
    }
    for (const tf of testFailures) {
      hintInputs.push(tf.message);
      if (tf.stackTrace) hintInputs.push(tf.stackTrace);
    }
    for (const cw of coverageWarnings) {
      hintInputs.push(cw);
    }
    if (coverageFeedback) {
      hintInputs.push(coverageFeedback);
    }
    const remediationHints = extractSalesforceRemediationHints(hintInputs);

    const rawErrorSummary =
      parsed.message && coverageFeedback
        ? `${parsed.message}\n${coverageFeedback}`
        : parsed.message ?? coverageFeedback;

    return {
      success: false,
      ...(jobId ? { jobId } : {}),
      componentFailures,
      testFailures,
      coverageFailures: enrichedCoverageFailures,
      coverageWarnings,
      ...(remediationHints.length > 0 ? { remediationHints } : {}),
      rawErrorSummary,
    };
  } catch {
    const rawErrorSummary = stdout.slice(0, 800);
    const remediationHints = extractSalesforceRemediationHints([rawErrorSummary]);
    return {
      success: false,
      componentFailures: [],
      testFailures: [],
      coverageWarnings: [],
      ...(remediationHints.length > 0 ? { remediationHints } : {}),
      rawErrorSummary,
    };
  }
}
