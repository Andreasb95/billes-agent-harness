import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';

const execFileAsync = promisify(execFile);

export interface CommandResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

/**
 * Converts a Zod v4 schema into a plain JSON Schema object safely,
 * even when refinements (.superRefine) are attached.
 */
export function toSchemaJson(schema: z.ZodType): Record<string, unknown> {
  return z.toJSONSchema(schema, { unrepresentable: 'any' }) as Record<string, unknown>;
}

/**
 * Escapes a single argument for safe invocation under Windows cmd.exe when launching .cmd shims.
 */
function escapeWindowsCmdArg(arg: string): string {
  if (/[\r\n\0]/.test(arg)) {
    throw new Error('Command argument contains forbidden control characters.');
  }
  const escaped = arg
    .replace(/"/g, '\\"')
    .replace(/%/g, '%%')
    .replace(/!/g, '^!');
  return `"${escaped}"`;
}

async function resolveWindowsSfBinary(): Promise<{ kind: 'exe' | 'cmd'; path: string }> {
  const pathEntries = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  for (const dir of pathEntries) {
    const exeCandidate = path.join(dir, 'sf.exe');
    try {
      await fs.access(exeCandidate);
      return { kind: 'exe', path: exeCandidate };
    } catch {}
    const cmdCandidate = path.join(dir, 'sf.cmd');
    try {
      await fs.access(cmdCandidate);
      return { kind: 'cmd', path: cmdCandidate };
    } catch {}
  }
  return { kind: 'cmd', path: 'sf.cmd' };
}

async function runCommand(
  executable: 'git' | 'sf',
  args: string[],
  cwd: string,
  timeoutMs: number
): Promise<CommandResult> {
  try {
    if (executable === 'sf' && process.platform === 'win32') {
      const resolved = await resolveWindowsSfBinary();
      if (resolved.kind === 'exe') {
        const { stdout, stderr } = await execFileAsync(resolved.path, args, {
          cwd,
          timeout: timeoutMs,
          maxBuffer: 10 * 1024 * 1024,
        });
        return { stdout, stderr, exitCode: 0 };
      }

      const comSpec = process.env.ComSpec || 'cmd.exe';
      const cmdLine = [escapeWindowsCmdArg(resolved.path), ...args.map(escapeWindowsCmdArg)].join(' ');
      const { stdout, stderr } = await execFileAsync(comSpec, ['/d', '/s', '/c', `"${cmdLine}"`], {
        cwd,
        timeout: timeoutMs,
        maxBuffer: 10 * 1024 * 1024,
        windowsVerbatimArguments: true,
      });
      return { stdout, stderr, exitCode: 0 };
    }

    const { stdout, stderr } = await execFileAsync(executable, args, {
      cwd,
      timeout: timeoutMs,
      maxBuffer: 10 * 1024 * 1024,
    });
    return { stdout, stderr, exitCode: 0 };
  } catch (err: unknown) {
    const execErr = err as {
      stdout?: string;
      stderr?: string;
      code?: number | string;
      message?: string;
    };
    return {
      stdout: execErr.stdout ?? '',
      stderr: execErr.stderr ?? execErr.message ?? 'Command execution failed',
      exitCode: typeof execErr.code === 'number' ? execErr.code : 1,
    };
  }
}

export async function execGit(args: string[], cwd: string, timeoutMs = 60_000): Promise<CommandResult> {
  return runCommand('git', args, cwd, timeoutMs);
}

export async function execSf(args: string[], cwd: string, timeoutMs = 180_000): Promise<CommandResult> {
  return runCommand('sf', args, cwd, timeoutMs);
}
