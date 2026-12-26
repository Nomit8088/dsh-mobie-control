// Linux probe fixture. The caller owns the temporary directory and awaits close().
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { findPackageJSON } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fixture } from './p3-versions.mjs';

const bridge = '@dsh-mobile/bridge';
const protocol = '@dsh-mobile/protocol';
const manifest = dir => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
const compile = cwd => execFileSync(process.execPath, [resolve('node_modules/typescript/bin/tsc'), '-p', 'tsconfig.build.json'],
  { cwd, stdio: 'inherit' });

function buildPackages(root, pack, market) {
  const source = resolve('packages/dsh-mobile-bridge');
  const candidate = join(root, 'packages/dsh-mobile-bridge');
  const shared = join(root, 'packages/mobile-protocol');
  const pkg = manifest(source);
  assert.equal(pkg.version, fixture.base);
  assert.equal(pkg.dependencies[protocol], 'workspace:*');
  cpSync('tsconfig.base.json', join(root, 'tsconfig.base.json'));
  for (const file of ['src', 'tsconfig.build.json', 'package.json']) {
    cpSync(join('packages/mobile-protocol', file), join(shared, file), { recursive: true });
  }
  for (const file of ['src', 'tsconfig.build.json', 'client', 'cordis.patch.yml', 'README.md']) {
    cpSync(join(source, file), join(candidate, file), { recursive: true });
  }

  // Resolve each edge from its real pnpm installation, including both installed tslib majors.
  const seen = new Set();
  function dependency(parent, name) {
    const dir = dirname(realpathSync(findPackageJSON(name, join(parent, 'package.json'))));
    if (!seen.has(dir)) {
      seen.add(dir);
      const dep = manifest(dir);
      assert.equal(dep.name, name);
      pack(dir, readdirSync(dir).filter(file => file !== 'node_modules'));
      for (const child of Object.keys(dep.dependencies ?? {})) dependency(dir, child);
    }
    return dir;
  }
  const modules = join(root, 'node_modules');
  mkdirSync(modules);
  symlinkSync(resolve('node_modules/@types'), join(modules, '@types'));
  for (const name of Object.keys(pkg.dependencies)) {
    const link = join(modules, name);
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(name === protocol ? shared : dependency(source, name), link);
  }
  if (!market) {
    compile(shared);
    pack(shared, ['package.json', 'lib', 'src']);
    pkg.dependencies[protocol] = manifest(shared).version;
  }

  // Pack the tracked baseline first. Compile every other version from the temporary TS sources.
  const files = ['package.json', 'lib', 'client', 'cordis.patch.yml', 'README.md'];
  const saveManifest = () => writeFileSync(join(candidate, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
  saveManifest();
  if (!market) cpSync(join(source, 'lib'), join(candidate, 'lib'), { recursive: true });
  pack(candidate, files);
  const read = name => readFileSync(join(source, 'src', name), 'utf8');
  const write = (name, text) => writeFileSync(join(candidate, 'src', name), text);
  const types = read('types.ts'), entry = read('index.ts'), admin = read('admin.ts');
  const declaration = `BRIDGE_VERSION = "${fixture.base}"`;
  assert(types.includes(declaration));
  assert.match(entry, /export async function apply\(/);
  assert.match(admin, /\{ ok: true, now: Date\.now\(\) \}/);
  write('admin.ts', admin.replace('{ ok: true, now: Date.now() }', '{ ok: true, now: Date.now(), p3Fixture: true }'));
  const versions = market ? [fixture.upgrade, fixture.applyFailure]
    : [fixture.upgrade, fixture.importFailure, fixture.applyFailure, fixture.downloadFailure, fixture.interrupted];
  for (const version of versions) {
    pkg.version = version;
    saveManifest();
    write('types.ts', types.replace(declaration, `BRIDGE_VERSION = "${version}"`));
    let code = entry;
    if (version === fixture.importFailure) code += '\nthrow new Error("p3-fixture-import");\n';
    if (version === fixture.applyFailure) code = entry.replace('export async function apply(',
      'export async function apply() { throw new Error("p3-fixture-apply"); }\nasync function originalApply(');
    write('index.ts', code);
    if (!market) compile(candidate);
    pack(candidate, files);
  }
}

export async function probeRegistry(dir, market = false) {
  mkdirSync(dir, { recursive: true });
  const root = mkdtempSync(join(resolve(dir), 'registry-'));
  const packages = {}, metadata = new Map(), downloads = new Map();
  const buildGit = market && (await import('../release/bridge-stage.mjs')).stageBridge;
  buildPackages(root, (cwd, files) => {
    const pkg = manifest(cwd), { name, version } = pkg;
    if (buildGit && name === bridge) {
      packages[version] = buildGit(join(root, `stage-${version}`), root).directory;
      return;
    }
    const filename = `${name.replace('/', '-')}-${version}.tgz`;
    const path = join(root, filename);
    execFileSync('tar', ['--format=ustar', '--sort=name', '--mtime=@0', '--owner=0', '--group=0', '--numeric-owner',
      '--hard-dereference', '--transform=s,^,package/,', '-czf', path, '--', ...files], { cwd, stdio: 'inherit' });
    const bytes = readFileSync(path);
    const hash = (alg, encoding) => createHash(alg).update(bytes).digest(encoding);
    const route = `${name}/-/${filename}`;
    pkg.dist = { tarball: route, integrity: `sha512-${hash('sha512', 'base64')}`, shasum: hash('sha1', 'hex') };
    const doc = metadata.get(name) ?? { name, 'dist-tags': {}, versions: {}, time: {} };
    doc.versions[version] = pkg;
    doc.time[version] = '2020-01-01T00:00:00.000Z'; // Stable fixture dates for pnpm's minimum release age.
    doc['dist-tags'].latest = name === bridge ? fixture.upgrade : version;
    metadata.set(name, doc);
    if (name === bridge) packages[version] = { path, sha256: hash('sha256', 'hex'), sizeBytes: bytes.length };
    // Keep valid metadata and local bytes for independent inspection. Only the download fails.
    if (name !== bridge || version !== fixture.downloadFailure) downloads.set(route, bytes);
  }, market);

  const server = createServer((req, res) => {
    let key;
    try { key = decodeURIComponent(new URL(req.url, 'http://localhost').pathname.slice(1)); }
    catch { return res.writeHead(400).end(); }
    if (req.method !== 'GET' && req.method !== 'HEAD') return res.writeHead(405).end();
    const file = downloads.get(key), doc = metadata.get(key);
    const body = file ?? Buffer.from(JSON.stringify(doc ?? { error: 'Not found' }));
    res.writeHead(file || doc ? 200 : 404, { 'content-type': file ? 'application/octet-stream' : 'application/json',
      'content-length': body.length }).end(body);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}/`;
  for (const doc of metadata.values()) for (const pkg of Object.values(doc.versions)) pkg.dist.tarball = url + pkg.dist.tarball;
  return { url, packages, close: () => server[Symbol.asyncDispose]() };
}
