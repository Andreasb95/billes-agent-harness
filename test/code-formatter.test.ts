import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  collapseMultilineApexParameterLists,
  formatChangedFiles,
} from '../src/utils/codeFormatter';

test('collapseMultilineApexParameterLists collapses short multiline method signatures and calls', () => {
  const input = [
    'public with sharing class AccountService {',
    '    public static List<Account> getActiveAccounts(',
    '        Set<Id> accountIds,',
    '        Boolean includeInactive',
    '    ) {',
    '        Assert.areEqual(',
    '            0,',
    '            accountIds.size(),',
    "            'Expected empty set'",
    '        );',
    '        return new List<Account>();',
    '    }',
    '}',
  ].join('\n');

  const expected = [
    'public with sharing class AccountService {',
    '    public static List<Account> getActiveAccounts(Set<Id> accountIds, Boolean includeInactive) {',
    "        Assert.areEqual(0, accountIds.size(), 'Expected empty set');",
    '        return new List<Account>();',
    '    }',
    '}',
  ].join('\n');

  assert.equal(collapseMultilineApexParameterLists(input, 120), expected);
});

test('collapseMultilineApexParameterLists preserves signatures exceeding maxLineLength, comments, and strings', () => {
  const input = [
    'public with sharing class LongService {',
    '    public static void veryLongMethodNameWithManyParameters(',
    '        String firstVeryLongParameterName,',
    '        String secondVeryLongParameterName,',
    '        Integer thirdVeryLongParameterName',
    '    ) {',
    '        // Keep commented calls untouched',
    '        doSomething(',
    '            firstVeryLongParameterName, // inline comment',
    '            secondVeryLongParameterName',
    '        );',
    "        String literal = 'a(\\n  b,\\n  c\\n)';",
    '    }',
    '}',
  ].join('\n');

  assert.equal(collapseMultilineApexParameterLists(input, 100), input);
});

test('formatChangedFiles formats Apex files on disk via built-in fallback and respects autoFormat=false', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-harness-fmt-'));
  try {
    const clsRel = 'force-app/main/default/classes/SampleService.cls';
    const clsFull = path.join(tmpDir, clsRel);
    await fs.mkdir(path.dirname(clsFull), { recursive: true });
    const ugly = [
      'public class SampleService {',
      '    public static Integer add(',
      '        Integer a,',
      '        Integer b',
      '    ) {',
      '        return a + b;',
      '    }',
      '}',
    ].join('\n');
    await fs.writeFile(clsFull, ugly, 'utf-8');

    const skipped = await formatChangedFiles(tmpDir, [clsRel], { autoFormat: false });
    assert.equal(skipped.method, 'skipped');
    assert.equal(await fs.readFile(clsFull, 'utf-8'), ugly);

    const formatted = await formatChangedFiles(tmpDir, [clsRel], { autoFormat: true, maxLineLength: 120 });
    assert.equal(formatted.method, 'builtin');
    assert.deepEqual(formatted.formattedFiles, [clsRel]);

    const after = await fs.readFile(clsFull, 'utf-8');
    assert.ok(after.includes('public static Integer add(Integer a, Integer b) {'));
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
