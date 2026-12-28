import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { closeSync, mkdtempSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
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

// Run the production entry point with a private index and no inherited Git worktree.
function repository(t) {
  const parent = realpathSync.native(tmpdir());
  const root = mkdtempSync(join(parent, 'cetus-docs-'));
  t.after(() => {
    assert.equal(dirname(root), parent);
    assert.equal(realpathSync.native(root), root);
    rmSync(root, { recursive: true, maxRetries: 3 });
  });
  const scratch = join(root, 'scratch');
  mkdirSync(scratch);
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
    HOME: root, USERPROFILE: root, TMP: scratch, TEMP: scratch, TMPDIR: scratch, GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: join(root, 'empty-config'), GIT_CEILING_DIRECTORIES: parent };
  const git = (...args) => execFileSync('git', args, { cwd: root, env, stdio: 'inherit' });
  function run() {
    const log = join(root, 'check.log');
    const fd = openSync(log, 'w');
    let child;
    try {
      child = spawnSync(process.execPath, [fileURLToPath(new URL('./check-links.mjs', import.meta.url))],
        { cwd: root, env, stdio: ['ignore', fd, fd], timeout: 15000 });
    } finally { closeSync(fd); }
    if (child.error) throw child.error;
    assert.deepEqual(readdirSync(scratch), []);
    return { status: child.status, output: readFileSync(log, 'utf8') };
  }
  return { root, git, run };
}

test('CLI checks tracked and untracked Markdown with spaces and Unicode, filters ignored and generated files, and fails on broken links', t => {
  const { root, git, run } = repository(t);
  git('init', '--quiet', '--template=');
  writeFileSync(join(root, 'tracked.md'), '[new](<新 说明.md>)');
  git('add', '--', 'tracked.md');
  writeFileSync(join(root, '.gitignore'), 'tracked.md\nignored.md\n');
  writeFileSync(join(root, 'ignored.md'), '[x](ignored-missing)');
  for (const dir of ['.tmp', '.verify-smoke']) {
    mkdirSync(join(root, dir));
    writeFileSync(join(root, dir, 'test.md'), '[x](generated-missing)');
  }
  const file = join(root, '新 说明.md');
  writeFileSync(file, '[old](tracked.md)\n[bad](missing.md)');
  const bad = run();
  assert.equal(bad.status, 1, bad.output);
  assert.match(bad.output, /新 说明\.md:2: missing\.md \(target missing\)/);
  assert.match(bad.output, /2 Markdown files, 3 local links, 1 errors/);
  writeFileSync(file, '[old](tracked.md)');
  const good = run();
  assert.equal(good.status, 0, good.output);
  assert.match(good.output, /2 Markdown files, 2 local links, 0 errors/);
});

test('CLI never reports an empty success when Git cannot list the worktree', t => {
  const result = repository(t).run();
  assert.equal(result.status, 1);
  assert.doesNotMatch(result.output, /0 errors/);
  assert.match(result.output, /git ls-files/);
});
