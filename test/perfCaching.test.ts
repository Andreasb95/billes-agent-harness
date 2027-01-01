import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { getGitDiff } from '../src/tools/gitTools';
import {
  describeSObjectWithCache,
  RawSObjectDescribeField,
  RawSObjectDescribePayload,
} from '../src/tools/sfCliTool';

const execFileAsync = promisify(execFile);

async function runGit(args: string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd });
  return stdout.trim();
}

test('describeSObjectWithCache caches raw payload and serves pagination and filter changes in-memory', async () => {
  const fields: RawSObjectDescribeField[] = [
    { name: 'Id', label: 'Record ID', type: 'id', nillable: false, custom: false },
    { name: 'Name', label: 'Account Name', type: 'string', nillable: false, custom: false },
    { name: 'Special_Code__c', label: 'Special Code', type: 'string', nillable: true, custom: true },
    { name: 'Region__c', label: 'Sales Region', type: 'picklist', nillable: false, custom: true },
  ];
  for (let i = 1; i <= 61; i += 1) {
    fields.push({
      name: `StandardField${i}`,
      label: `Standard Field ${i}`,
      type: 'string',
      nillable: true,
      custom: false,
    });
  }

  const rawPayload: RawSObjectDescribePayload = {
    result: {
      name: 'Account',
      label: 'Account',
      custom: false,
      fields,
    },
  };

  const cache = new Map<string, RawSObjectDescribePayload>();
  let fetchCount = 0;
  const fetcher = async () => {
    fetchCount += 1;
    return rawPayload;
  };

  // Page 1 (offset 0) fetches once and prioritizes custom/required fields
  const page1 = (await describeSObjectWithCache(cache, 'dev-sandbox', 'Account', fetcher)) as {
    totalFieldCount: number;
    matchedFieldCount: number;
    offset: number;
    returnedFieldCount: number;
    truncated?: boolean;
    nextOffset?: number;
    fields: Array<{ name: string; custom?: boolean; required?: boolean }>;
  };
  assert.equal(fetchCount, 1);
  assert.equal(page1.totalFieldCount, 65);
  assert.equal(page1.matchedFieldCount, 65);
  assert.equal(page1.offset, 0);
  assert.equal(page1.returnedFieldCount, 50);
  assert.equal(page1.truncated, true);
  assert.equal(page1.nextOffset, 50);
  assert.deepEqual(
    page1.fields.slice(0, 4).map((f) => f.name),
    ['Id', 'Name', 'Special_Code__c', 'Region__c']
  );

  // Page 2 (offset 50) reuses cached payload without re-fetching
  const page2 = (await describeSObjectWithCache(cache, 'dev-sandbox', 'Account', fetcher, {
    offset: 50,
  })) as {
    offset: number;
    returnedFieldCount: number;
    truncated?: boolean;
    fields: Array<{ name: string }>;
  };
  assert.equal(fetchCount, 1);
  assert.equal(page2.offset, 50);
  assert.equal(page2.returnedFieldCount, 15);
  assert.equal(page2.truncated, undefined);

  // customOnly filter reuses cached payload (also case-insensitive SObject key)
  const customOnly = (await describeSObjectWithCache(cache, 'dev-sandbox', 'account', fetcher, {
    customOnly: true,
  })) as {
    matchedFieldCount: number;
    fields: Array<{ name: string; custom?: boolean }>;
  };
  assert.equal(fetchCount, 1);
  assert.equal(customOnly.matchedFieldCount, 2);
  assert.deepEqual(
    customOnly.fields.map((f) => f.name),
    ['Special_Code__c', 'Region__c']
  );

  // fieldFilter reuses cached payload
  const filtered = (await describeSObjectWithCache(cache, 'dev-sandbox', 'Account', fetcher, {
    fieldFilter: 'special',
  })) as {
    matchedFieldCount: number;
    fields: Array<{ name: string }>;
  };
  assert.equal(fetchCount, 1);
  assert.equal(filtered.matchedFieldCount, 1);
  assert.equal(filtered.fields[0].name, 'Special_Code__c');

  // Different org triggers a fresh fetch
  await describeSObjectWithCache(cache, 'other-sandbox', 'Account', fetcher);
  assert.equal(fetchCount, 2);

  // Error payload without result.fields is not cached
  let errFetchCount = 0;
  const errFetcher = async (): Promise<RawSObjectDescribePayload> => {
    errFetchCount += 1;
    return { status: 1, message: 'Not found' } as unknown as RawSObjectDescribePayload;
  };
  await describeSObjectWithCache(cache, 'dev-sandbox', 'Missing__c', errFetcher);
  await describeSObjectWithCache(cache, 'dev-sandbox', 'Missing__c', errFetcher);
  assert.equal(errFetchCount, 2);
});

test('getGitDiff returns complete combined status, working tree, staged, and branch diff', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-git-diff-test-'));
  try {
    await runGit(['init'], tmpDir);
    await runGit(['config', 'user.email', 'test@example.com'], tmpDir);
    await runGit(['config', 'user.name', 'Test User'], tmpDir);

    const fileA = path.join(tmpDir, 'a.txt');
    const fileB = path.join(tmpDir, 'b.txt');
    const fileC = path.join(tmpDir, 'c.txt');
    await fs.writeFile(fileA, 'base-a\n', 'utf-8');
    await fs.writeFile(fileB, 'base-b\n', 'utf-8');
    await fs.writeFile(fileC, 'base-c\n', 'utf-8');
    await runGit(['add', '.'], tmpDir);
    await runGit(['commit', '-m', 'initial'], tmpDir);

    const baseBranch = await runGit(['rev-parse', '--abbrev-ref', 'HEAD'], tmpDir);
    await runGit(['checkout', '-b', 'feature/perf-test'], tmpDir);

    // 1. Committed change vs baseBranch
    await fs.writeFile(fileA, 'base-a\ncommitted-line\n', 'utf-8');
    await runGit(['add', 'a.txt'], tmpDir);
    await runGit(['commit', '-m', 'commit on feature branch'], tmpDir);

    // 2. Staged change
    await fs.writeFile(fileB, 'base-b\nstaged-line\n', 'utf-8');
    await runGit(['add', 'b.txt'], tmpDir);

    // 3. Unstaged working tree change
    await fs.writeFile(fileC, 'base-c\nunstaged-line\n', 'utf-8');

    const diff = await getGitDiff(tmpDir, baseBranch);
    assert.match(diff, /=== GIT STATUS ===/);
    assert.match(diff, /b\.txt/);
    assert.match(diff, /c\.txt/);
    assert.match(diff, /=== WORKING TREE DIFF ===[\s\S]*\+unstaged-line/);
    assert.match(diff, /=== STAGED DIFF ===[\s\S]*\+staged-line/);
    assert.match(diff, new RegExp(`=== COMMITTED DIFF vs ${baseBranch} ===[\\s\\S]*\\+committed-line`));

    // Without baseBranch omits committed diff section
    const noBaseDiff = await getGitDiff(tmpDir);
    assert.doesNotMatch(noBaseDiff, /=== COMMITTED DIFF/);
    assert.match(noBaseDiff, /\+unstaged-line/);
    assert.match(noBaseDiff, /\+staged-line/);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
});
