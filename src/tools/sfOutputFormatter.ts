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

export function compressDeployValidationResult(parsed: unknown): unknown {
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
        componentFailures?: unknown[];
        runTestResult?: {
          numTestsRun?: number;
          numFailures?: number;
          failures?: unknown[];
          codeCoverageWarnings?: unknown[];
        };
      };
    };
  };
  if (!obj.result) {
    return parsed;
  }
  const r = obj.result;
  return {
    status: obj.status,
    message: obj.message,
    success: r.success,
    deployStatus: r.status,
    numberComponentErrors: r.numberComponentErrors ?? 0,
    numberTestErrors: r.numberTestErrors ?? 0,
    componentFailures: (r.details?.componentFailures ?? []).slice(0, 30),
    testSummary: r.details?.runTestResult
      ? {
          numTestsRun: r.details.runTestResult.numTestsRun,
          numFailures: r.details.runTestResult.numFailures,
          failures: (r.details.runTestResult.failures ?? []).slice(0, 30),
          codeCoverageWarnings: (r.details.runTestResult.codeCoverageWarnings ?? []).slice(0, 20),
        }
      : undefined,
  };
}

export function compressApexTestResult(parsed: unknown): unknown {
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
  const failures = obj.result.tests
    .filter((t) => t.Outcome && t.Outcome !== 'Pass')
    .slice(0, 30);
  return {
    status: obj.status,
    message: obj.message,
    summary: obj.result.summary,
    failedTests: failures,
  };
}
