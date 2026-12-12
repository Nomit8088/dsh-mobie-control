import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { link, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { platformCanonicalJson, resolveSkillDependencies, skillCanonicalDigest } from '@dsh-mobile/protocol';
import { assertSkillText, MAX_BUNDLE_BYTES, packSkillBundle, verifySkillBundle } from '../src/skill-bundle.ts';

const sha = data => createHash('sha256').update(data).digest('hex');
const encode = obj => Buffer.from(platformCanonicalJson(obj));
const id = n => 'skill_' + String(n).padStart(32, '0');
const base = { schema: 1, slug: 'review-commit', name: 'Synthetic', description: 'Fixture only', version: '1.0.0',
  executors: ['dsh'], requiredConnectors: [], requiresSkills: [], resources: [], platforms: ['darwin'], modelInvocable: true };
async function fixture(t, fields = {}, extra = {}) {
  const root = await mkdtemp(join(tmpdir(), 'skill-bundle-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [path, data] of Object.entries({ 'SKILL.md': '# Synthetic\r\n', 'manifest.yaml': JSON.stringify({ ...base, ...fields }), ...extra })) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), data);
  }
  return root;
}

test('packs deterministic byte-exact files and binds the manifest, tree and whole artifact', async t => {
  const root = await fixture(t, { slug: 'cw-design' }, { 'templates/design.md': '模板', 'scripts/check.js': 'throw Error()' });
  const bytes = await packSkillBundle(root);
  assert.deepEqual(bytes, await packSkillBundle(root));
  const result = verifySkillBundle(bytes);
  const { manifest } = result;
  assert.equal(manifest.slug, 'cw-design');
  assert.deepEqual(manifest.files.map(f => f.path), ['SKILL.md', 'manifest.yaml', 'scripts/check.js', 'templates/design.md']);
  assert.deepEqual(manifest.files.at(-1), { path: 'templates/design.md', bytes: 6, digest: sha('模板') });
  assert.equal(manifest.files[0].digest, sha('# Synthetic\r\n'));
  assert.deepEqual(result, { manifest, bundleDigest: sha(bytes), treeDigest: skillCanonicalDigest(manifest.files), manifestDigest: skillCanonicalDigest(manifest) });
});

test('synthetic alias requires explicit invocation and dependency resolution uses exact IDs', async t => {
  const rows = [];
  for (const fields of [{}, { slug: 'grill-me', modelInvocable: false, requiresSkills: [id(2)] }, { slug: 'grilling' },
    { slug: 'cw-bugfix', requiresSkills: [id(4)], requiredConnectors: ['cteam'], resources: ['project.python'] },
    { slug: 'cw-dev-env', resources: ['project.root'], requiredConnectors: ['dsh'] }]) {
    const { manifest } = verifySkillBundle(await packSkillBundle(await fixture(t, fields)));
    rows.push({ skillId: id(rows.length), manifest });
  }
  const ctx = { executor: 'dsh', invocation: 'user', platform: 'darwin' };
  assert.deepEqual(resolveSkillDependencies(id(1), rows, ctx).skillIds, [id(2), id(1)]);
  assert.equal(resolveSkillDependencies(id(1), rows, { ...ctx, invocation: 'model' }), null);
  assert.equal(resolveSkillDependencies(id(1), rows.filter(r => r.skillId !== id(2)), ctx), null);
  assert.deepEqual(resolveSkillDependencies(id(3), rows, ctx), { skillIds: [id(4), id(3)], requiredConnectors: ['cteam', 'dsh'], resources: ['project.python', 'project.root'] });
});

test('rejects noncanonical wire data, mismatched metadata, partial and extra content', async t => {
  const bytes = await packSkillBundle(await fixture(t));
  for (const bad of [bytes.subarray(1), Buffer.from('{"contents":[' + '['.repeat(70000) + '],"manifest":{}}'), Buffer.concat([bytes, Buffer.from(' ')]), Buffer.alloc(MAX_BUNDLE_BYTES + 1)]) {
    assert.throws(() => verifySkillBundle(bad));
  }
  for (const mutate of [b => b.contents.pop(), b => b.contents.push(''), b => b.contents[0] += '=',
    b => b.contents[0] = 'YWJj', b => b.manifest.files[0].bytes++, b => b.manifest.files[0].digest = '0'.repeat(64),
    b => b.manifest.slug = 'changed', b => b.manifest.files.reverse(), b => b.extra = true]) {
    const bundle = JSON.parse(bytes);
    mutate(bundle);
    assert.throws(() => verifySkillBundle(encode(bundle)));
  }
});

test('rejects hostile paths and collisions even with freshly computed file hashes', async t => {
  const bytes = await packSkillBundle(await fixture(t));
  for (const paths of [['/bad'], ['../bad'], ['scripts/../bad'], ['scripts/a\\b'], ['scripts/D:bad'], ['scripts/NUL.txt'],
    ['other/file'], ['scripts/.git/config'], ['scripts/cache/x'], ['scripts/.env'], ['references/credentials.json'], ['templates/key.pem'], ['templates/token=example.txt'],
    ['templates/e\u0301'], ['references/ß', 'references/SS'].sort(), ['scripts/a.zip'], ['scripts/COM¹.log'],
    ['scripts/x', 'scripts/x'], ['scripts/A', 'scripts/a'], ['scripts/A/file', 'scripts/a/other'], ['scripts/A', 'scripts/a/file'],
    ['scripts/' + 'a/'.repeat(8) + 'x'], ['scripts/' + 'a'.repeat(241)]]) {
    const b = JSON.parse(bytes);
    for (const path of paths) {
      b.manifest.files.push({ path, bytes: 1, digest: sha('x') });
      b.contents.push('eA');
    }
    assert.throws(() => verifySkillBundle(encode(b)), paths.join(','));
  }
});

test('rejects local configuration, credentials, malformed input, binary and oversized files', async t => {
  for (const extra of [{ 'scripts/cw-env.json': '{}' }, { 'references/__pycache__/x': 'x' }, { 'SKILL.md': ' ' },
    { 'manifest.yaml': JSON.stringify(base).replace('{', '{"schema":1,') }, { 'manifest.yaml': 'schema: 1' },
    ...['/Users/example/x', 'D:\\fixture\\x', '/home/test/x', 'CTEAM_ACCESS_TOKEN=fake', '-----BEGIN PRIVATE KEY-----',
      Buffer.from([0xff]), Buffer.alloc(1024 * 1024 + 1, 65)].map(data => ({ 'templates/a.md': data }))]) {
    await assert.rejects(packSkillBundle(await fixture(t, {}, extra)), Object.keys(extra).join());
  }
});

test('flat YAML keeps original bytes and metadata cannot contain local paths or credentials', async t => {
  const yaml = Object.entries(base).map(([key, value]) => `${key}: ${Array.isArray(value) ? `[${value}]` : value}`).join('\n');
  const { manifest } = verifySkillBundle(await packSkillBundle(await fixture(t, {}, { 'manifest.yaml': yaml })));
  assert.equal(manifest.files[1].digest, sha(yaml));
  assert.doesNotThrow(() => assertSkillText('https://example.invalid/docs project.root'));
  for (const value of ['/custom/project', 'See /work/tree', 'api_key=synthetic', 'https://user:pass@example.invalid']) {
    assert.throws(() => assertSkillText(value), /^Error: Invalid or unsafe skill bundle$/);
  }
  await assert.rejects(packSkillBundle(join(await fixture(t), 'never-disclose')), /^Error: Invalid or unsafe skill bundle$/);
  assert.throws(() => verifySkillBundle(Buffer.from('never-disclose')), /^Error: Invalid or unsafe skill bundle$/);
  await assert.rejects(packSkillBundle(await fixture(t, {}, { 'manifest.yaml': yaml + '\nschema: 1' })));
});

test('bounds expanded size, file count and canonical candidate size separately', async t => {
  const unit = Buffer.alloc(1024 * 1024, 97);
  const root = await fixture(t, {}, { 'templates/a': unit });
  assert.equal(verifySkillBundle(await packSkillBundle(root)).manifest.files.at(-1).bytes, unit.length);
  for (const name of ['b', 'c', 'd', 'e']) await writeFile(join(root, 'templates', name), unit);
  await assert.rejects(packSkillBundle(root));
  for (const [count, length] of [[255, 4], [240, 210]]) {
    const b = JSON.parse(await packSkillBundle(await fixture(t)));
    for (let i = 0; i < count; i++) {
      b.manifest.files.push({ path: 'templates/' + String(i).padStart(length, '0'), bytes: 0, digest: sha('') });
      b.contents.push('');
    }
    assert.throws(() => verifySkillBundle(encode(b)));
  }
});

test('rejects linked roots, directory links and hard links', async t => {
  const root = await fixture(t);
  const other = await fixture(t);
  if (process.platform !== 'win32') {
    const linked = await fixture(t);
    await mkdir(join(linked, 'scripts'));
    await symlink(join(other, 'SKILL.md'), join(linked, 'scripts', 'linked'));
    await assert.rejects(packSkillBundle(linked));
  }
  const ref = join(root, 'references');
  await symlink(other, ref, 'junction');
  await assert.rejects(packSkillBundle(ref));
  await assert.rejects(packSkillBundle(root));
  await link(join(other, 'SKILL.md'), join(root, 'copy'));
  await assert.rejects(packSkillBundle(other));
});
