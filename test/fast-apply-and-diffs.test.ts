import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createScopedTools } from '../src/tools/scopedFileTools';

test('edit_project_file supports startLine/endLine disambiguation and whitespace-tolerant indentation fallback', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-harness-diffs-'));
  try {
    const rel = 'force-app/main/default/classes/DemoService.cls';
    const full = path.join(tmpDir, rel);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(
      full,
      [
        'public class DemoService {',
        '    public static void first() {',
        '        Integer x = 1;',
        '    }',
        '    public static void second() {',
        '        Integer x = 1;',
        '    }',
        '}',
      ].join('\n'),
      'utf-8'
    );

    const tools = createScopedTools(tmpDir, [rel]);
    const editTool = tools.find((t) => t.name === 'edit_project_file')!;

    // Disambiguate using startLine/endLine and mismatched leading indentation
    const res = (await editTool.execute({
      filePath: rel,
      target: 'Integer x = 1;',
      replacement: 'Integer x = 42;',
      startLine: 5,
      endLine: 7,
    })) as { status: string; editsApplied: number };

    assert.equal(res.status, 'edited');
    assert.equal(res.editsApplied, 1);

    const updated = await fs.readFile(full, 'utf-8');
    const lines = updated.split('\n');
    assert.equal(lines[2], '        Integer x = 1;');
    assert.equal(lines[5], '        Integer x = 42;');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('edit_project_file validates all hunks atomically before writing to disk', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-harness-atomic-'));
  try {
    const rel = 'force-app/main/default/classes/AtomicService.cls';
    const full = path.join(tmpDir, rel);
    await fs.mkdir(path.dirname(full), { recursive: true });
    const original = ['public class AtomicService {', '    public static Integer a = 1;', '}'].join('\n');
    await fs.writeFile(full, original, 'utf-8');

    const tools = createScopedTools(tmpDir, [rel]);
    const editTool = tools.find((t) => t.name === 'edit_project_file')!;

    await assert.rejects(
      () =>
        editTool.execute({
          filePath: rel,
          edits: [
            { target: 'Integer a = 1;', replacement: 'Integer a = 2;' },
            { target: 'DOES_NOT_EXIST', replacement: 'x' },
          ],
        }),
      /EDIT TARGET NOT FOUND/
    );

    assert.equal(await fs.readFile(full, 'utf-8'), original);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('fast_apply_file merges partial codeEdit via fastApplyFn and enforces shrinkage and content guards', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-harness-fast-apply-'));
  try {
    const rel = 'force-app/main/default/classes/LargeService.cls';
    const full = path.join(tmpDir, rel);
    await fs.mkdir(path.dirname(full), { recursive: true });
    const existingLines = ['public class LargeService {'];
    for (let i = 1; i <= 40; i++) {
      existingLines.push(`    public static Integer m${i}() { return ${i}; }`);
    }
    existingLines.push('}');
    const existing = existingLines.join('\n');
    await fs.writeFile(full, existing, 'utf-8');

    let nextMerged = '';
    const tools = createScopedTools(tmpDir, [rel], undefined, {
      forbidTestClasses: true,
      fastApplyFn: async () => nextMerged,
    });
    const fastApplyTool = tools.find((t) => t.name === 'fast_apply_file')!;
    assert.ok(fastApplyTool, 'fast_apply_file should be registered when fastApplyFn is provided');

    // Valid merge with markdown fences stripped automatically
    nextMerged = '```apex\n' + existing.replace('return 1;', 'return 99;') + '\n```';
    const res = (await fastApplyTool.execute({
      filePath: rel,
      instructions: 'Update m1 return value',
      codeEdit: '// ... existing code ...\n    public static Integer m1() { return 99; }\n// ... existing code ...',
    })) as { status: string; linesBefore: number; linesAfter: number };
    assert.equal(res.status, 'fast_applied');
    assert.ok((await fs.readFile(full, 'utf-8')).includes('return 99;'));

    // Shrinkage guard rejects accidental truncation
    nextMerged = 'public class LargeService {}';
    await assert.rejects(
      () =>
        fastApplyTool.execute({
          filePath: rel,
          instructions: 'Truncate',
          codeEdit: 'public class LargeService {}',
        }),
      /FAST APPLY SHRINKAGE GUARD/
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('write_project_file blocks full overwrite of >=60-line existing files unless overwriteExisting=true', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-harness-overwrite-'));
  try {
    const rel = 'force-app/main/default/classes/BigClass.cls';
    const full = path.join(tmpDir, rel);
    await fs.mkdir(path.dirname(full), { recursive: true });
    const lines = ['public class BigClass {'];
    for (let i = 1; i <= 65; i++) {
      lines.push(`    public static Integer v${i} = ${i};`);
    }
    lines.push('}');
    const original = lines.join('\n');
    await fs.writeFile(full, original, 'utf-8');

    const tools = createScopedTools(tmpDir, [rel]);
    const writeTool = tools.find((t) => t.name === 'write_project_file')!;

    await assert.rejects(
      () => writeTool.execute({ filePath: rel, content: original }),
      /OVERWRITE GUARD/
    );

    const allowed = (await writeTool.execute({
      filePath: rel,
      content: original.replace('v1 = 1', 'v1 = 2'),
      overwriteExisting: true,
    })) as { status: string };
    assert.equal(allowed.status, 'written');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
