import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/**
 * Opens a URL in the user's default desktop browser.
 */
export function openBrowserUrl(url: string): void {
  if (process.platform === 'win32') {
    execFile('cmd.exe', ['/d', '/c', 'start', '', url], () => {});
  } else if (process.platform === 'darwin') {
    execFile('open', [url], () => {});
  } else {
    execFile('xdg-open', [url], () => {});
  }
}

/**
 * Opens a native OS folder picker dialog and returns the selected directory path, or undefined if cancelled.
 */
export async function pickFolderNative(initialDir: string): Promise<string | undefined> {
  if (process.platform === 'win32') {
    const safeInit = initialDir.replace(/'/g, "''");
    const psScript = [
      'Add-Type -AssemblyName System.Windows.Forms',
      '$d = New-Object System.Windows.Forms.FolderBrowserDialog',
      "$d.Description = 'Select your Salesforce DX project folder'",
      `$d.SelectedPath = '${safeInit}'`,
      'if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $d.SelectedPath }',
    ].join('; ');
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-STA', '-Command', psScript],
      { timeout: 120_000 }
    );
    return stdout.trim() || undefined;
  }

  if (process.platform === 'darwin') {
    const { stdout } = await execFileAsync(
      'osascript',
      ['-e', 'POSIX path of (choose folder with prompt "Select your Salesforce DX project folder")'],
      { timeout: 120_000 }
    );
    return stdout.trim() || undefined;
  }

  const { stdout } = await execFileAsync(
    'zenity',
    ['--file-selection', '--directory', '--title=Select Salesforce DX project folder'],
    { timeout: 120_000 }
  );
  return stdout.trim() || undefined;
}
