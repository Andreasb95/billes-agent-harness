import * as fs from 'node:fs/promises';
import * as path from 'node:path';

export interface SfdxProjectInfo {
  hasSfdxProjectJson: boolean;
  /** Normalized package directory prefixes always ending with `/`, e.g. `['force-app/', 'core-crm/']`. */
  packagePrefixes: string[];
  /** Raw package directory names without trailing slash, e.g. `['force-app', 'core-crm']`. */
  packageDirs: string[];
  /** Configured `sourceApiVersion` from `sfdx-project.json` (defaults to `'62.0'`). */
  sourceApiVersion: string;
}

const DEFAULT_SFDX_INFO: SfdxProjectInfo = {
  hasSfdxProjectJson: false,
  packagePrefixes: ['force-app/'],
  packageDirs: ['force-app'],
  sourceApiVersion: '62.0',
};

/**
 * Reads `sfdx-project.json` in `workspaceRoot` to dynamically discover all SFDX
 * `packageDirectories` and `sourceApiVersion`, falling back cleanly to `force-app/`.
 */
export async function loadSfdxProjectInfo(workspaceRoot: string): Promise<SfdxProjectInfo> {
  const filePath = path.join(workspaceRoot, 'sfdx-project.json');
  let raw: string;
  try {
    raw = await fs.readFile(filePath, 'utf-8');
  } catch {
    return DEFAULT_SFDX_INFO;
  }

  try {
    const parsed = JSON.parse(raw) as {
      packageDirectories?: Array<{ path?: string; default?: boolean }>;
      sourceApiVersion?: string | number;
    };

    const dirs: string[] = [];
    for (const entry of parsed.packageDirectories ?? []) {
      if (typeof entry?.path !== 'string') continue;
      const clean = entry.path
        .trim()
        .replace(/\\/g, '/')
        .replace(/^\.\/+/, '')
        .replace(/^\/+|\/+$/g, '');
      if (clean && !clean.includes('..') && !dirs.includes(clean)) {
        dirs.push(clean);
      }
    }

    const packageDirs = dirs.length > 0 ? dirs : ['force-app'];
    const packagePrefixes = packageDirs.map((d) => `${d}/`);
    const apiRaw = parsed.sourceApiVersion !== undefined ? String(parsed.sourceApiVersion).trim() : '';
    const sourceApiVersion = /^\d+(\.\d+)?$/.test(apiRaw)
      ? apiRaw.includes('.')
        ? apiRaw
        : `${apiRaw}.0`
      : '62.0';

    return {
      hasSfdxProjectJson: true,
      packagePrefixes,
      packageDirs,
      sourceApiVersion,
    };
  } catch {
    return DEFAULT_SFDX_INFO;
  }
}
