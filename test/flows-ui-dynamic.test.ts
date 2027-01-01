import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LauncherView } from '../src/adapters/ui/react/components/LauncherView.tsx';
import { FactoryQueueView } from '../src/adapters/ui/react/components/FactoryQueueView.tsx';
import type { FlowMetadataUi } from '../src/adapters/ui/react/types.ts';

test('LauncherView SSR renders built-in flows cleanly by default', () => {
  const html = renderToStaticMarkup(
    React.createElement(LauncherView, {
      selectedFlowMode: 'sdd',
      orgs: [],
      branches: ['main'],
      currentBranch: 'main',
      availableModels: [],
      activeProvider: 'copilot',
      isRunning: false,
      onSelectFlowMode: () => {},
      onStart: () => {},
      onOpenSettings: () => {},
      onToast: () => {},
    })
  );

  assert.match(html, /data-flow-mode="sdd"/);
  assert.match(html, /data-flow-mode="system-design"/);
  assert.match(html, /data-flow-mode="build-on-the-go"/);
  assert.match(html, /SDD Flow/);
  assert.match(html, /Factory Spec/);
  assert.match(html, /Build on the Go/);
  assert.match(html, /Start SDD Flow/);
});

test('LauncherView SSR renders additional custom flows without duplicating built-ins and handles custom selection', () => {
  const flows: FlowMetadataUi[] = [
    {
      id: 'sdd',
      name: 'SDD Flow',
      description: 'Built-in SDD flow',
      kind: 'builtin',
      supportsWorktrees: true,
      supportsResume: true,
      supportsSpecToPr: true,
    },
    {
      id: 'security-audit',
      name: 'Security Audit',
      description: 'Run targeted Salesforce security and FLS audit',
      kind: 'custom',
      supportsWorktrees: false,
      supportsResume: true,
      supportsSpecToPr: false,
      uiHints: {
        launcherTitle: 'Security Audit Flow',
        bannerLabel: 'Audit Pipeline',
      },
    },
  ];

  const html = renderToStaticMarkup(
    React.createElement(LauncherView, {
      selectedFlowMode: 'security-audit',
      orgs: [],
      branches: ['main'],
      currentBranch: 'main',
      availableModels: [],
      activeProvider: 'copilot',
      isRunning: false,
      initialFlows: flows,
      onSelectFlowMode: () => {},
      onStart: () => {},
      onOpenSettings: () => {},
      onToast: () => {},
    })
  );

  // Built-in flow should appear exactly once
  const sddMatches = html.match(/data-flow-mode="sdd"/g) ?? [];
  assert.equal(sddMatches.length, 1);

  // Custom flow tab and configuration card render cleanly
  assert.match(html, /data-flow-mode="security-audit"/);
  assert.match(html, /Security Audit Flow/);
  assert.match(html, /Audit Pipeline/);
  assert.match(html, /Run targeted Salesforce security and FLS audit/);
});

test('FactoryQueueView SSR renders worker PID, memory, uptime, and Restart Worker control when running', () => {
  const startedAt = new Date(Date.now() - 125_000).toISOString();
  const html = renderToStaticMarkup(
    React.createElement(FactoryQueueView, {
      orgs: [],
      branches: ['main'],
      currentBranch: 'main',
      initialWorker: {
        running: true,
        workerPoolId: 'pool-obs-1',
        concurrency: 2,
        autoScale: true,
        maxConcurrency: 8,
        activeJobIds: ['job-1'],
        processedCount: 4,
        startedAt,
        pid: 42424,
        memoryMb: 256.4,
      },
      onToast: () => {},
    })
  );

  assert.match(html, /PID: 42424/);
  assert.match(html, /Mem: 256 MB/);
  assert.match(html, /Uptime:/);
  assert.match(html, /Restart Worker/);
  assert.match(html, /Stop Workers/);
});

test('FactoryQueueView SSR omits Restart Worker and process metadata when stopped', () => {
  const html = renderToStaticMarkup(
    React.createElement(FactoryQueueView, {
      orgs: [],
      onToast: () => {},
    })
  );

  assert.match(html, /Stopped/);
  assert.doesNotMatch(html, /Restart Worker/);
  assert.doesNotMatch(html, /PID:/);
  assert.doesNotMatch(html, /Mem:/);
});
