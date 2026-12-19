import { z } from 'zod';
import { CopilotSandboxConfig } from '../config/schemas/qualityConfig';
import { execCommandWithSandbox } from '../core/dockerSandbox';
import { ToolDefinition } from '../core/hostAdapter';
import { toSchemaJson } from '../utils/processRunner';

const RunLwcJestSchema = z.object({
  testPathPattern: z.string().min(1).optional(),
  coverage: z.boolean().default(false),
});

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
      const combined = [res.stdout, res.stderr].filter(Boolean).join('\n').trim();
      const truncated = combined.length > 15_000 ? `${combined.slice(0, 15_000)}\n... [truncated]` : combined;

      return {
        exitCode: res.exitCode,
        passed: res.exitCode === 0,
        output: truncated,
      };
    },
  };
}
