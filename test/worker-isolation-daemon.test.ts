import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import test from 'node:test';
import { FactoryWorkerPool } from '../src/core/workerPool';
import {
  FactoryProcessController,
  readPersistedWorkerStatus,
} from '../src/workers/factoryProcessController';

async function waitFor(predicate: () => boolean, timeoutMs = 8000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return predicate();
}

test('WorkerPoolStatus includes pid, memoryMb, and optional detached flag', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'worker-status-test-'));
  try {
    const pool = new FactoryWorkerPool({
      workspaceRoot: tmpDir,
      concurrency: 2,
      detached: true,
      isolateJobs: true,
    });
    const status = pool.getStatus();
    assert.equal(status.pid, process.pid);
    assert.equal(typeof status.memoryMb, 'number');
    assert.ok((status.memoryMb ?? 0) > 0, 'memoryMb should be a positive integer');
    assert.equal(status.detached, true);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
});

test('FactoryProcessController.restart() and forceKill() manage real child processes cleanly', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'factory-ctrl-lifecycle-'));
  const controller = new FactoryProcessController({
    workspaceRoot: tmpDir,
    concurrency: 1,
    pollIntervalMs: 500,
    detached: true,
    isolateJobs: true,
  });

  try {
    controller.start();
    assert.equal(controller.getStatus().running, true);
    const firstPid = controller.getStatus().pid;
    assert.equal(typeof firstPid, 'number');
    assert.ok((firstPid ?? 0) > 0);

    // Wait for worker to write its persisted status file with detached: true
    const persistedLive = await waitFor(() => {
      const s = readPersistedWorkerStatus(tmpDir);
      return Boolean(s && s.running && s.pid === firstPid && s.detached === true);
    });
    assert.equal(persistedLive, true, 'detached worker should persist live status');

    // Restart should stop the first child and spawn a new one with a different PID
    await controller.restart();
    assert.equal(controller.getStatus().running, true);
    const secondPid = controller.getStatus().pid;
    assert.equal(typeof secondPid, 'number');
    assert.notEqual(secondPid, firstPid, 'restart should spawn a fresh worker PID');

    // Wait for the restarted worker to emit status / write status file
    const restartedPersisted = await waitFor(() => {
      const s = readPersistedWorkerStatus(tmpDir);
      return Boolean(s && s.running && s.pid === secondPid);
    });
    assert.equal(restartedPersisted, true, 'restarted worker should persist its live status');

    // forceKill should immediately mark controller not running and terminate the OS process
    controller.forceKill();
    assert.equal(controller.getStatus().running, false);

    const markedDead = await waitFor(() => {
      const s = readPersistedWorkerStatus(tmpDir);
      return Boolean(s && s.running === false);
    });
    assert.equal(markedDead, true, 'killed worker PID should be detected as running: false');
  } finally {
    controller.forceKill();
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {});
  }
});

test('readPersistedWorkerStatus detects a live PID and marks a dead PID as running: false', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'persisted-status-test-'));
  try {
    // Missing file returns null
    assert.equal(readPersistedWorkerStatus(tmpDir), null);

    const statusDir = path.join(tmpDir, '.harness', 'factory');
    const statusPath = path.join(statusDir, 'worker-status.json');
    await fs.mkdir(statusDir, { recursive: true });

    // Live PID (current process) -> running: true
    await fs.writeFile(
      statusPath,
      JSON.stringify({
        pid: process.pid,
        updatedAt: new Date().toISOString(),
        status: {
          running: true,
          workerPoolId: `worker-${process.pid}`,
          pid: process.pid,
          memoryMb: 64,
          detached: true,
          concurrency: 2,
          activeJobIds: ['job-1'],
          processedCount: 3,
        },
      }),
      'utf-8'
    );

    const liveStatus = readPersistedWorkerStatus(tmpDir);
    assert.ok(liveStatus);
    assert.equal(liveStatus.running, true);
    assert.equal(liveStatus.pid, process.pid);
    assert.equal(liveStatus.detached, true);
    assert.deepEqual(liveStatus.activeJobIds, ['job-1']);

    // Spawn a short-lived --once worker so we have a guaranteed dead PID after it exits
    const onceController = new FactoryProcessController({
      workspaceRoot: tmpDir,
      concurrency: 1,
      pollIntervalMs: 200,
      once: true,
    });
    onceController.start();
    const deadPid = onceController.getStatus().pid!;
    await waitFor(() => !onceController.getStatus().running);
    await onceController.stop();

    // Write a stale status file claiming running: true for the now-dead PID
    await fs.writeFile(
      statusPath,
      JSON.stringify({
        pid: deadPid,
        updatedAt: new Date().toISOString(),
        status: {
          running: true,
          workerPoolId: `worker-${deadPid}`,
          pid: deadPid,
          memoryMb: 50,
          detached: true,
          concurrency: 1,
          activeJobIds: ['stale-job'],
          processedCount: 1,
        },
      }),
      'utf-8'
    );

    const deadStatus = readPersistedWorkerStatus(tmpDir);
    assert.ok(deadStatus);
    assert.equal(deadStatus.running, false);
    assert.equal(deadStatus.pid, deadPid);
    assert.deepEqual(deadStatus.activeJobIds, []);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {});
  }
});
