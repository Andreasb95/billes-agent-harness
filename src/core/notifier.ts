import { execFile } from 'node:child_process';
import type { FactoryConfig, FactoryWebhookType } from '../config/schemas/qualityConfig';
import type { FactoryJob } from './jobQueue';

export interface NotificationPayload {
  event: 'job.completed' | 'job.failed';
  jobId: string;
  title: string;
  status: FactoryJob['status'];
  prUrl?: string;
  branchName?: string;
  costUsd?: number;
  error?: string;
  timestamp: string;
}

function buildWebhookBody(type: FactoryWebhookType, payload: NotificationPayload): Record<string, unknown> {
  const statusEmoji = payload.status === 'pr_opened' || payload.status === 'completed' ? '✅' : '⚠️';
  const summaryLines = [
    `${statusEmoji} **Factory Job ${payload.status.toUpperCase()}**: ${payload.title}`,
    `• Job ID: \`${payload.jobId}\``,
    payload.prUrl ? `• PR: ${payload.prUrl}` : undefined,
    payload.branchName ? `• Branch: \`${payload.branchName}\`` : undefined,
    typeof payload.costUsd === 'number' ? `• Est. Cost: $${payload.costUsd.toFixed(4)}` : undefined,
    payload.error ? `• Error: ${payload.error}` : undefined,
  ].filter(Boolean);
  const text = summaryLines.join('\n');

  if (type === 'slack') {
    return { text };
  }
  if (type === 'discord') {
    return { content: text.slice(0, 1900) };
  }
  if (type === 'teams') {
    return {
      '@type': 'MessageCard',
      '@context': 'http://schema.org/extensions',
      summary: `${payload.title} (${payload.status})`,
      title: `${statusEmoji} Factory Job: ${payload.title}`,
      text: summaryLines.slice(1).join('<br/>'),
    };
  }
  return { ...payload };
}

export async function sendWebhookNotification(
  webhookUrl: string,
  webhookType: FactoryWebhookType,
  payload: NotificationPayload
): Promise<{ ok: boolean; status?: number; error?: string }> {
  try {
    const res = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(buildWebhookBody(webhookType, payload)),
    });
    if (!res.ok) {
      return { ok: false, status: res.status, error: `HTTP ${res.status}` };
    }
    return { ok: true, status: res.status };
  } catch (err: unknown) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export function sendDesktopNotification(title: string, message: string): void {
  const safeTitle = title.replace(/["'`$]/g, '').slice(0, 100);
  const safeMsg = message.replace(/["'`$]/g, '').slice(0, 220);

  if (process.platform === 'win32') {
    const script = [
      'Add-Type -AssemblyName System.Windows.Forms;',
      '$n = New-Object System.Windows.Forms.NotifyIcon;',
      '$n.Icon = [System.Drawing.SystemIcons]::Information;',
      '$n.BalloonTipIcon = [System.Windows.Forms.ToolTipIcon]::Info;',
      `$n.BalloonTipTitle = '${safeTitle.replace(/'/g, "''")}';`,
      `$n.BalloonTipText = '${safeMsg.replace(/'/g, "''")}';`,
      '$n.Visible = $true;',
      '$n.ShowBalloonTip(5000);',
    ].join(' ');
    execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], () => {});
  } else if (process.platform === 'darwin') {
    execFile(
      'osascript',
      ['-e', `display notification "${safeMsg}" with title "${safeTitle}"`],
      () => {}
    );
  } else {
    execFile('notify-send', [safeTitle, safeMsg], () => {});
  }
}

export async function notifyJobFinished(
  job: FactoryJob,
  factoryConfig?: Partial<FactoryConfig>
): Promise<void> {
  const payload: NotificationPayload = {
    event: job.status === 'failed' ? 'job.failed' : 'job.completed',
    jobId: job.id,
    title: job.title,
    status: job.status,
    prUrl: job.prUrl,
    branchName: job.branchName,
    costUsd: job.costUsd,
    error: job.error,
    timestamp: new Date().toISOString(),
  };

  if (factoryConfig?.desktopNotifications !== false) {
    const title =
      job.status === 'failed'
        ? `Factory Job Failed: ${job.title}`
        : `Factory PR Ready: ${job.title}`;
    const body = job.prUrl
      ? `PR opened: ${job.prUrl}`
      : job.error ?? `Status: ${job.status}`;
    sendDesktopNotification(title, body);
  }

  if (factoryConfig?.webhookUrl) {
    await sendWebhookNotification(
      factoryConfig.webhookUrl,
      factoryConfig.webhookType ?? 'generic',
      payload
    ).catch(() => {});
  }
}
