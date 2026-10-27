import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { markdownLinks, localTarget, checkDocuments } from './check-links.mjs';

test('detects inline, image, reference and HTML links but ignores code samples', () => {
  const text = ['[guide](./guide.md#usage)', '![shot](<images/a b.png>)', '[ref]: other.md "title"', '<a href="next.md">Next</a>', '`[example](missing.md)`', '```md', '[example](missing.md)', '```', '~~~', '[example](missing.md)', '~~~'].join('\n');
  assert.deepEqual(markdownLinks(text).map(row => row.destination), ['./guide.md#usage','images/a b.png','other.md','next.md']);
});
test('URL fragments and external schemes are not filesystem dependencies', () => {
  const root = join(tmpdir(), 'docs-check');
  const file = join(root, 'docs', 'guide.md');
  assert.equal(localTarget(file, 'https://example.test/a', root), null);
  assert.equal(localTarget(file, '#usage', root), null);
  assert.equal(localTarget(file, 'D:\\external\\file.md', root), null);
  assert.equal(localTarget(file, '../a%20b.md#usage', root).path, join(root, 'a b.md'));
});
test('reports broken archived relative references and invalid encoding', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-docs-'));
  try {
    mkdirSync(join(root, 'archive'), { recursive:true });
    writeFileSync(join(root, 'README.md'), 'ok');
    const file = join(root, 'archive', 'note.md');
    writeFileSync(file, '[valid](../README.md)\n[broken](../missing.md)\n[malformed](%zz.md)\n');
    const result = checkDocuments(root, [file]);
    assert.equal(result.checkedLinks, 3);
    assert.deepEqual(result.errors.map(row => row.reason), ['target missing','invalid URL encoding']);
  } finally { rmSync(root, { recursive:true, force:true }); }
});
