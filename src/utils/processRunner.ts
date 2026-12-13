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
 * Escapes a single argument for safe invocation under Windows cmd.exe when launching .cmd/.bat shims.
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

async function resolveWindowsCommand(command: string): Promise<{ kind: 'direct' | 'cmd'; path: string }> {
  if (path.isAbsolute(command) || command.includes('/') || command.includes('\\')) {
    const lower = command.toLowerCase();
    return { kind: lower.endsWith('.cmd') || lower.endsWith('.bat') ? 'cmd' : 'direct', path: command };
  }

  const lower = command.toLowerCase();
  if (lower.endsWith('.exe')) return { kind: 'direct', path: command };
  if (lower.endsWith('.cmd') || lower.endsWith('.bat')) return { kind: 'cmd', path: command };

  const pathEntries = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  for (const dir of pathEntries) {
    const exeCandidate = path.join(dir, `${command}.exe`);
    try {
      await fs.access(exeCandidate);
      return { kind: 'direct', path: exeCandidate };
    } catch {}

    for (const ext of ['.cmd', '.bat']) {
      const shimCandidate = path.join(dir, `${command}${ext}`);
      try {
        await fs.access(shimCandidate);
        return { kind: 'cmd', path: shimCandidate };
      } catch {}
    }
  }

  return { kind: 'direct', path: command };
}

export async function execLocalCommand(
  command: string,
  args: string[],
  cwd: string,
  timeoutMs = 120_000,
  extraEnv?: Record<string, string | undefined>
): Promise<CommandResult> {
  const env = extraEnv ? { ...process.env, ...extraEnv } : process.env;

  try {
    if (process.platform === 'win32') {
      const resolved = await resolveWindowsCommand(command);
      if (resolved.kind === 'cmd') {
        const comSpec = process.env.ComSpec || 'cmd.exe';
        const cmdLine = [escapeWindowsCmdArg(resolved.path), ...args.map(escapeWindowsCmdArg)].join(' ');
        const { stdout, stderr } = await execFileAsync(comSpec, ['/d', '/s', '/c', `"${cmdLine}"`], {
          cwd,
          env,
          timeout: timeoutMs,
          maxBuffer: 10 * 1024 * 1024,
          windowsVerbatimArguments: true,
        });
        return { stdout, stderr, exitCode: 0 };
      }

      const { stdout, stderr } = await execFileAsync(resolved.path, args, {
        cwd,
        env,
        timeout: timeoutMs,
        maxBuffer: 10 * 1024 * 1024,
      });
      return { stdout, stderr, exitCode: 0 };
    }

    const { stdout, stderr } = await execFileAsync(command, args, {
      cwd,
      env,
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
  return execLocalCommand('git', args, cwd, timeoutMs);
}

export async function execSf(args: string[], cwd: string, timeoutMs = 180_000): Promise<CommandResult> {
  return execLocalCommand('sf', args, cwd, timeoutMs);
}

export async function execGh(args: string[], cwd: string, timeoutMs = 60_000): Promise<CommandResult> {
  return execLocalCommand('gh', args, cwd, timeoutMs);
}
