import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createFeatureBranch, resolveUniqueBranchName } from '../src/tools/gitTools';
import { execGit } from '../src/utils/processRunner';

test('resolveUniqueBranchName avoids collision when a second spec suggests an existing branch', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-harness-branch-col-'));
  try {
    await execGit(['init'], tmpDir);
    await execGit(['config', 'user.email', 'test@example.com'], tmpDir);
    await execGit(['config', 'user.name', 'Test User'], tmpDir);
    await fs.writeFile(path.join(tmpDir, 'README.md'), 'init\n', 'utf-8');
    await execGit(['add', 'README.md'], tmpDir);
    await execGit(['commit', '-m', 'init'], tmpDir);
    await execGit(['branch', '-M', 'main'], tmpDir);

    // Spec 1 creates feat/account-sync
    const branch1 = await resolveUniqueBranchName(tmpDir, 'feat/account-sync', 'spec_1111aaaa');
    assert.equal(branch1, 'feat/account-sync');
    await createFeatureBranch(tmpDir, 'main', branch1);

    // Spec 2 suggests the exact same branch name -> gets a unique session-suffixed branch
    const branch2 = await resolveUniqueBranchName(tmpDir, 'feat/account-sync', 'spec_2222bbbb');
    assert.equal(branch2, 'feat/account-sync-spec_222');
    assert.notEqual(branch2, branch1);
    await createFeatureBranch(tmpDir, 'main', branch2);

    // Spec 3 with same session prefix falls back to numeric suffix
    const branch3 = await resolveUniqueBranchName(tmpDir, 'feat/account-sync', 'spec_2222bbbb');
    assert.equal(branch3, 'feat/account-sync-2');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
