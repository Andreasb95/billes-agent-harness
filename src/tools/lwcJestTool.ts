import { z } from 'zod';
import { CopilotSandboxConfig } from '../config/schemas/qualityConfig';
import { execCommandWithSandbox } from '../core/dockerSandbox';
import { ToolDefinition } from '../core/hostAdapter';
import { toSchemaJson } from '../utils/processRunner';

const RunLwcJestSchema = z.object({
  testPathPattern: z.string().min(1).optional(),
  coverage: z.boolean().default(false),
});

export interface LwcJestRunResult {
  exitCode: number;
  passed: boolean;
  summary?: {
    numTotalTests: number;
    numPassedTests: number;
    numFailedTests: number;
  };
  failedTests?: Array<{
    testFilePath: string;
    fullName: string;
    failureMessages: string[];
  }>;
  output: string;
}

/**
 * Parses `sfdx-lwc-jest --json` output into a compact, token-efficient summary
 * so failed assertions are surfaced cleanly without mid-JSON truncation.
 */
export function formatLwcJestResult(stdout: string, stderr: string, exitCode: number): LwcJestRunResult {
  const combined = [stdout, stderr].filter(Boolean).join('\n').trim();
  const jsonStart = stdout.indexOf('{');
  if (jsonStart !== -1) {
    try {
      const parsed = JSON.parse(stdout.slice(jsonStart)) as {
        success?: boolean;
        numTotalTests?: number;
        numPassedTests?: number;
        numFailedTests?: number;
        testResults?: Array<{
          name?: string;
          status?: string;
          message?: string;
          assertionResults?: Array<{
            status?: string;
            fullName?: string;
            title?: string;
            failureMessages?: string[];
          }>;
        }>;
      };

      if (typeof parsed.numTotalTests === 'number') {
        const failedTests: Array<{ testFilePath: string; fullName: string; failureMessages: string[] }> = [];
        for (const suite of parsed.testResults ?? []) {
          const suiteName = suite.name ?? 'unknown';
          const assertions = suite.assertionResults ?? [];
          const failedAssertions = assertions.filter((a) => a.status === 'failed');
          if (failedAssertions.length > 0) {
            for (const a of failedAssertions) {
              failedTests.push({
                testFilePath: suiteName,
                fullName: a.fullName ?? a.title ?? 'unknown',
                failureMessages: (a.failureMessages ?? []).map((m) => m.slice(0, 1500)).slice(0, 5),
              });
            }
          } else if (suite.status === 'failed' && suite.message) {
            failedTests.push({
              testFilePath: suiteName,
              fullName: 'Suite execution failure',
              failureMessages: [suite.message.slice(0, 1500)],
            });
          }
        }

        const summary = {
          numTotalTests: parsed.numTotalTests,
          numPassedTests: parsed.numPassedTests ?? 0,
          numFailedTests: parsed.numFailedTests ?? failedTests.length,
        };
        const summaryLine = `LWC Jest: ${summary.numPassedTests}/${summary.numTotalTests} passed (${summary.numFailedTests} failed).`;
        const failureText = failedTests
          .slice(0, 15)
          .map((f) => `FAIL ${f.fullName} (${f.testFilePath}):\n${f.failureMessages.join('\n')}`)
          .join('\n\n');

        return {
          exitCode,
          passed: exitCode === 0 && summary.numFailedTests === 0,
          summary,
          ...(failedTests.length > 0 ? { failedTests: failedTests.slice(0, 20) } : {}),
          output: failureText ? `${summaryLine}\n\n${failureText}`.slice(0, 12_000) : summaryLine,
        };
      }
    } catch {
      // Fall back to truncated raw output below
    }
  }

  const truncated = combined.length > 15_000 ? `${combined.slice(0, 15_000)}\n... [truncated]` : combined;
  return {
    exitCode,
    passed: exitCode === 0,
    output: truncated,
  };
}

/**
 * Creates the `run_lwc_jest` tool for Tester agents to execute Lightning Web Component Jest unit tests.
 */
export function createLwcJestTool(workspaceRoot: string, sandboxCfg?: CopilotSandboxConfig): ToolDefinition {
  return {
    name: 'run_lwc_jest',
    description: 'Run Lightning Web Component (LWC) Jest tests via sfdx-lwc-jest / npx.',
    inputSchema: toSchemaJson(RunLwcJestSchema),
    execute: async (rawArgs) => {
      const { testPathPattern, coverage } = RunLwcJestSchema.parse(rawArgs ?? {});
      const args = ['sfdx-lwc-jest', '--json'];
      if (coverage) args.push('--coverage');
      if (testPathPattern) args.push('--testPathPattern', testPathPattern);

      const res = await execCommandWithSandbox(sandboxCfg, workspaceRoot, 'npx', args, 180_000);
      return formatLwcJestResult(res.stdout, res.stderr, res.exitCode);
    },
  };
}
