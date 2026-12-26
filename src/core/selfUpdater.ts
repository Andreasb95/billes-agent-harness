import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { getHarnessRoot } from './agentAssets';

const execFileAsync = promisify(execFile);

export const DEFAULT_GITHUB_REPO = 'Andreasb95/billes-agent-harness';

export interface GitHubReleaseAsset {
  name: string;
  browser_download_url: string;
  url?: string;
}

export interface GitHubReleasePayload {
  tag_name: string;
  html_url: string;
  body?: string;
  assets?: GitHubReleaseAsset[];
}

export interface UpdateCheckResult {
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  releaseUrl: string;
  releaseNotes: string;
  assetName?: string;
  assetDownloadUrl?: string;
  assetApiUrl?: string;
}

export interface UpdateApplyResult {
  updated: boolean;
  previousVersion: string;
  newVersion: string;
  dependenciesUpdated: boolean;
  restartRequired: boolean;
  message: string;
}

export interface SelfUpdaterOptions {
  harnessRoot?: string;
  repo?: string;
  token?: string;
  fetchFn?: typeof fetch;
  extractTarGzFn?: (archivePath: string, destDir: string) => Promise<void>;
  installDepsFn?: (harnessRoot: string) => Promise<void>;
}

/**
 * Compares two semver strings (`v0.1.0` or `0.1.0`).
 * Returns > 0 if `a > b`, < 0 if `a < b`, and 0 if equal.
 */
export function compareSemver(a: string, b: string): number {
  const normalize = (v: string): [number, number, number] => {
    const clean = v.trim().replace(/^v/i, '').split('-')[0] ?? '0.0.0';
    const parts = clean.split('.').map((p) => {
      const n = Number.parseInt(p, 10);
      return Number.isFinite(n) ? n : 0;
    });
    return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];
  };

  const [aMaj, aMin, aPatch] = normalize(a);
  const [bMaj, bMin, bPatch] = normalize(b);

  if (aMaj !== bMaj) {
    return aMaj - bMaj;
  }
  if (aMin !== bMin) {
    return aMin - bMin;
  }
  return aPatch - bPatch;
}

export async function getCurrentHarnessVersion(harnessRoot = getHarnessRoot()): Promise<string> {
  const pkgPath = path.join(harnessRoot, 'package.json');
  const raw = await fs.readFile(pkgPath, 'utf-8');
  const parsed = JSON.parse(raw) as { version?: unknown };
  return typeof parsed.version === 'string' && parsed.version.trim() ? parsed.version.trim() : '0.0.0';
}

function buildGitHubHeaders(token?: string, accept = 'application/vnd.github+json'): Record<string, string> {
  const resolvedToken = token ?? process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;
  const headers: Record<string, string> = {
    Accept: accept,
    'User-Agent': 'billes-agent-harness-updater',
  };
  if (resolvedToken?.trim()) {
    headers.Authorization = `Bearer ${resolvedToken.trim()}`;
  }
  return headers;
}

function selectReleaseArchiveAsset(assets: GitHubReleaseAsset[] | undefined): GitHubReleaseAsset | undefined {
  if (!assets || assets.length === 0) {
    return undefined;
  }
  return (
    assets.find((a) => a.name.endsWith('.tar.gz') && a.name.includes('billes-agent-harness')) ??
    assets.find((a) => a.name.endsWith('.tar.gz'))
  );
}

export async function checkForGitHubReleaseUpdate(options?: SelfUpdaterOptions): Promise<UpdateCheckResult> {
  const harnessRoot = options?.harnessRoot ?? getHarnessRoot();
  const repo = options?.repo ?? DEFAULT_GITHUB_REPO;
  const fetchImpl = options?.fetchFn ?? fetch;

  const currentVersion = await getCurrentHarnessVersion(harnessRoot);
  const apiUrl = `https://api.github.com/repos/${repo}/releases/latest`;
  const res = await fetchImpl(apiUrl, {
    headers: buildGitHubHeaders(options?.token),
  });

  if (!res.ok) {
    if (res.status === 404) {
      throw new Error(`No published GitHub Releases found for ${repo}.`);
    }
    throw new Error(`GitHub Release check failed (${res.status} ${res.statusText}).`);
  }

  const release = (await res.json()) as GitHubReleasePayload;
  const latestVersion = release.tag_name.replace(/^v/i, '').trim();
  const asset = selectReleaseArchiveAsset(release.assets);

  return {
    currentVersion,
    latestVersion,
    updateAvailable: compareSemver(latestVersion, currentVersion) > 0,
    releaseUrl: release.html_url,
    releaseNotes: release.body ?? '',
    assetName: asset?.name,
    assetDownloadUrl: asset?.browser_download_url,
    assetApiUrl: asset?.url,
  };
}

async function defaultExtractTarGz(archivePath: string, destDir: string): Promise<void> {
  await execFileAsync('tar', ['-xzf', archivePath, '-C', destDir]);
}

async function defaultInstallDeps(harnessRoot: string): Promise<void> {
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  await execFileAsync(npmCmd, ['install', '--omit=dev'], { cwd: harnessRoot });
}

async function readDependenciesMap(pkgPath: string): Promise<string> {
  try {
    const raw = await fs.readFile(pkgPath, 'utf-8');
    const parsed = JSON.parse(raw) as { dependencies?: Record<string, string> };
    return JSON.stringify(parsed.dependencies ?? {});
  } catch {
    return '{}';
  }
}

async function resolveExtractedRoot(extractDir: string): Promise<string> {
  const directPkg = path.join(extractDir, 'package.json');
  try {
    await fs.access(directPkg);
    return extractDir;
  } catch {
    // Handle archives with a single top-level directory
    const entries = await fs.readdir(extractDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory()) {
        const candidate = path.join(extractDir, entry.name);
        try {
          await fs.access(path.join(candidate, 'package.json'));
          return candidate;
        } catch {
          // continue searching
        }
      }
    }
    throw new Error('Release archive does not contain a valid package.json.');
  }
}

async function replaceDirectoryContents(srcDir: string, destDir: string): Promise<void> {
  await fs.rm(destDir, { recursive: true, force: true });
  await fs.cp(srcDir, destDir, { recursive: true, force: true });
}

export async function applyGitHubReleaseUpdate(options?: SelfUpdaterOptions): Promise<UpdateApplyResult> {
  const harnessRoot = options?.harnessRoot ?? getHarnessRoot();
  const fetchImpl = options?.fetchFn ?? fetch;
  const extractTarGz = options?.extractTarGzFn ?? defaultExtractTarGz;
  const installDeps = options?.installDepsFn ?? defaultInstallDeps;

  const check = await checkForGitHubReleaseUpdate(options);
  if (!check.updateAvailable) {
    return {
      updated: false,
      previousVersion: check.currentVersion,
      newVersion: check.latestVersion,
      dependenciesUpdated: false,
      restartRequired: false,
      message: `Already on the latest version (v${check.currentVersion}).`,
    };
  }

  const downloadUrl = check.assetDownloadUrl ?? check.assetApiUrl;
  if (!downloadUrl) {
    throw new Error(
      `Release v${check.latestVersion} does not have a prebuilt .tar.gz asset attached (${check.releaseUrl}).`
    );
  }

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-harness-update-'));
  try {
    const archivePath = path.join(tempDir, check.assetName ?? 'release.tar.gz');
    const extractDir = path.join(tempDir, 'extracted');
    await fs.mkdir(extractDir, { recursive: true });

    const useApiUrl = Boolean(
      (options?.token ?? process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN) && check.assetApiUrl
    );
    const targetUrl = useApiUrl && check.assetApiUrl ? check.assetApiUrl : downloadUrl;
    const downloadRes = await fetchImpl(targetUrl, {
      headers: buildGitHubHeaders(
        options?.token,
        useApiUrl ? 'application/octet-stream' : 'application/octet-stream'
      ),
    });

    if (!downloadRes.ok) {
      throw new Error(`Failed to download release archive (${downloadRes.status} ${downloadRes.statusText}).`);
    }

    const bytes = Buffer.from(await downloadRes.arrayBuffer());
    await fs.writeFile(archivePath, bytes);

    await extractTarGz(archivePath, extractDir);
    const payloadRoot = await resolveExtractedRoot(extractDir);

    const prevDeps = await readDependenciesMap(path.join(harnessRoot, 'package.json'));
    const nextDeps = await readDependenciesMap(path.join(payloadRoot, 'package.json'));
    const depsChanged = prevDeps !== nextDeps;

    for (const dirName of ['dist', '.agent']) {
      const srcSub = path.join(payloadRoot, dirName);
      try {
        await fs.access(srcSub);
        await replaceDirectoryContents(srcSub, path.join(harnessRoot, dirName));
      } catch {
        // Skip if not present in archive
      }
    }

    for (const fileName of ['package.json', 'package-lock.json', 'README.md', 'LICENSE']) {
      const srcFile = path.join(payloadRoot, fileName);
      try {
        await fs.access(srcFile);
        await fs.copyFile(srcFile, path.join(harnessRoot, fileName));
      } catch {
        // Optional metadata file
      }
    }

    if (depsChanged) {
      await installDeps(harnessRoot);
    }

    return {
      updated: true,
      previousVersion: check.currentVersion,
      newVersion: check.latestVersion,
      dependenciesUpdated: depsChanged,
      restartRequired: true,
      message: `Updated Bille's Agent Harness from v${check.currentVersion} to v${check.latestVersion}.`,
    };
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 }).catch(() => {});
  }
}
