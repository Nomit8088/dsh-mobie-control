// Local release materials only. The existing offline signer remains the only signing step.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, parse, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { gunzipSync, gzipSync } from 'node:zlib';
import {
  BRIDGE_RELEASE_DSH as dsh, RELEASE_MANIFEST_VERSION, isReleaseReferenceAllowed, platformCanonicalJson,
} from '../../packages/mobile-protocol/src/index.ts';
import { runReleaseManifest } from './release-manifest.mjs';

const repository = 'https://github.com/Nomit8088/dsh-mobie-control';
const name = '@dsh-mobile/bridge';
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const fullCommit = /^[0-9a-f]{40}$/;
const maxTar = 256 * 1024 * 1024;
const maxPackage = 64 * 1024 * 1024;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const json = value => Buffer.from(platformCanonicalJson(value) + '\n');

/** DSH format 1 uses Unix seconds. The signed release window uses Unix milliseconds. */
export function bridgeMarketIndex({ version, dsh: runtime, commit, issuedAt }) {
  if (typeof version !== 'string' || !stable.test(version) || version.split('.').some(part => !Number.isSafeInteger(Number(part)))
    || runtime !== dsh || typeof commit !== 'string' || !fullCommit.test(commit)
    || !Number.isSafeInteger(issuedAt) || issuedAt <= 0 || issuedAt >= 1e14) throw new Error('Invalid Bridge market version');
  return { format: 1, title: 'Cetus', plugins: [{ name, title: 'Cetus Bridge', versions: [{
    version, publishTimestamp: Math.floor(issuedAt / 1000), engines: { dsh },
    source: { type: 'git', url: repository, commit, path: 'bridge' },
  }] }] };
}

// Read the pinned objects without checkout, replacement refs, smudge filters or lazy network fetches.
function releaseFiles(repo, commit) {
  if (!repo || !fullCommit.test(commit)) throw new Error('Expected a local repository and full Git commit');
  const root = resolve(repo);
  const gitDir = existsSync(join(root, '.git')) ? join(root, '.git') : root;
  const git = (args, input, maxBuffer = 2 * 1024 * 1024) => execFileSync('git', [
    '--no-replace-objects', '--git-dir', gitDir, ...args,
  ], { input, maxBuffer, stdio: 'pipe', env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' } });
  if (git(['cat-file', '-t', commit]).toString().trim() !== 'commit') throw new Error('Expected a Git commit');
  // Sibling workspace files, .gitattributes and installer config must not influence the checkout.
  if (!/^040000 tree [0-9a-f]{40}\tbridge\0$/.test(git(['ls-tree', '-z', commit]).toString('latin1'))) {
    throw new Error('Expected a standalone release root containing only bridge/');
  }
  const list = git(['ls-tree', '-rz', '--full-tree', `${commit}:bridge`]).toString('latin1');
  if (!list.endsWith('\0')) throw new Error('Missing Bridge tree');
  const paths = new Set();
  const entries = list.slice(0, -1).split('\0').map(line => {
    const [, id, file] = /^100644 blob ([0-9a-f]{40})\t(.+)$/.exec(line) ?? [];
    if (!file || paths.has(file.toLowerCase())
      || !['package.json', 'cordis.patch.yml', 'client/index.js'].includes(file)
        && !/^lib\/(?:[\w-]+\/)*[\w-][\w.-]*\.(?:js|d\.ts)$/.test(file)
      || /\/(?:node_modules\/|(?:con|prn|aux|nul|com\d|lpt\d)[./])/i.test(file)) throw new Error('Invalid Bridge tree entry');
    paths.add(file.toLowerCase());
    return { id, file };
  });
  const blobs = git(['cat-file', '--batch'], entries.map(({ id }) => id + '\n').join(''), maxTar);
  const files = new Map();
  let offset = 0;
  for (const { id, file } of entries) {
    const end = blobs.indexOf(10, offset);
    const header = end < 0 ? null : /^([0-9a-f]{40}) blob (\d+)$/.exec(blobs.toString('ascii', offset, end));
    if (header?.[1] !== id) throw new Error('Missing Git blob');
    const size = Number(header[2]);
    offset = end + 1 + size;
    if (blobs[offset] !== 10) throw new Error('Truncated Git blob');
    files.set(file, blobs.subarray(end + 1, offset));
    offset++;
  }
  if (offset !== blobs.length) throw new Error('Unexpected Git blob');
  return files;
}

function checkPackage(files) {
  for (const path of ['package.json', 'cordis.patch.yml', 'client/index.js', 'lib/index.js', 'lib/types.js', 'lib/host-version.js', 'lib/protocol/index.js']) {
    if (!files.get(path)?.length) throw new Error('Missing Bridge file');
  }
  const metadata = files.get('package.json');
  if (metadata.length > 1024 * 1024) throw new Error('Oversize package manifest');
  const pkg = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(metadata));
  const versions = [...files.get('lib/types.js').toString().matchAll(/export const BRIDGE_VERSION = ["']([^"']+)["'];/g)];
  const hosts = [...files.get('lib/host-version.js').toString().matchAll(/^export const supportedDsh = ["']([^"']+)["'];$/gm)];
  if (pkg.name !== name || pkg.engines?.dsh !== dsh || pkg.type !== 'module' || pkg.main !== './lib/index.js'
    || hosts.length !== 1 || hosts[0][1] !== dsh
    || versions.length !== 1 || versions[0][1] !== pkg.version || pkg.dsh?.manifestVersion !== 1
    || pkg.dsh.bundle?.patch?.length !== 1 || pkg.dsh.bundle.patch[0] !== './cordis.patch.yml'
    || pkg.exports?.['.']?.default !== pkg.main || pkg.exports['./client'] !== './client/index.js' || './src/*' in pkg.exports
    || pkg.imports?.['#protocol'] !== './lib/protocol/index.js' || pkg.imports['#protocol/*'] !== './lib/protocol/*.js'
    || Object.keys(pkg.imports).length !== 2 || 'scripts' in pkg || 'workspaces' in pkg || JSON.stringify(pkg).includes('workspace:')
    || ['devDependencies', 'optionalDependencies', 'peerDependencies', 'bundledDependencies', 'bundleDependencies', 'pnpm', 'packageManager'].some(key => key in pkg)
    || !Object.keys(pkg.dependencies ?? {}).length || Object.values(pkg.dependencies).some(v => typeof v !== 'string' || !stable.test(v))) {
    throw new Error('Invalid standalone Bridge metadata');
  }
  for (const bytes of files.values()) {
    if (bytes.includes('@dsh-mobile/protocol')) throw new Error('Unresolved workspace import');
  }
  return pkg.version;
}

// One USTAR representation of the approved files. Compare the entire uncompressed archive
// on verification, including modes, names, padding and end blocks, without extracting it.
function archive(files) {
  const parts = [];
  let length = 1024;
  for (const file of [...files.keys()].sort()) {
    const data = files.get(file);
    const path = `package/${file}`;
    const split = path.length > 100 ? path.lastIndexOf('/') : -1;
    if (split > 155 || path.length - split - 1 > 100) throw new Error('Unsupported tar path');
    const padding = (512 - data.length % 512) % 512;
    length += 512 + data.length + padding;
    if (length > maxTar) throw new Error('Oversize Bridge tree');
    const header = Buffer.alloc(512);
    header.write(path.slice(split + 1));
    if (split !== -1) header.write(path.slice(0, split), 345);
    header.write('0000644', 100);
    header.write('0000000', 108);
    header.write('0000000', 116);
    header.write(data.length.toString(8).padStart(11, '0'), 124);
    header.write('00000000000', 136);
    header.fill(32, 148, 156);
    header[156] = 48;
    header.write('ustar', 257);
    header.write('00', 263);
    header.write(header.reduce((a, b) => a + b, 0).toString(8).padStart(6, '0') + '\0 ', 148);
    parts.push(header, data, Buffer.alloc(padding));
  }
  return Buffer.concat([...parts, Buffer.alloc(1024)], length);
}

// The allowed GitHub asset URL is already covered by the v1 signature. Never put this
// index or the manifest inside the commit that the index itself must identify.
function materials(repo, commit, issuedAt) {
  const files = releaseFiles(repo, commit);
  const version = checkPackage(files);
  const index = json(bridgeMarketIndex({ version, dsh, commit, issuedAt }));
  const indexSha256 = sha256(index);
  const filename = `bridge-${commit}-${indexSha256}.tgz`;
  const reference = `${repository}/releases/download/bridge%2Fv${version}/${filename}`;
  return { index, files, tar: archive(files), info: { version, commit, indexSha256, filename, reference } };
}

function prepare(values) {
  const issuedAt = Number(values['issued-at']), expiresAt = Number(values['expires-at']);
  const now = Date.now();
  if (!values['out-dir'] || !Number.isSafeInteger(issuedAt) || !Number.isSafeInteger(expiresAt)
    || issuedAt <= 0 || issuedAt > now || expiresAt <= now || expiresAt > 8_640_000_000_000_000) throw new Error('Invalid release window or output');
  const { index, tar, info } = materials(values.repo, values.commit, issuedAt);
  const bytes = gzipSync(tar);
  const sha = sha256(bytes);
  if (bytes.length > maxPackage || !isReleaseReferenceAllowed('bridge', info.version, info.reference, sha)) throw new Error('Invalid Bridge artifact');
  const body = json({ v: RELEASE_MANIFEST_VERSION, product: 'bridge', target: 'npm', version: info.version,
    reference: info.reference, sha256: sha, sizeBytes: bytes.length, compatibility: { protocol: 'mobile/v3', dsh }, issuedAt, expiresAt });
  const out = resolve(values['out-dir']);
  mkdirSync(out, { mode: 0o700 });
  const write = (file, data) => writeFileSync(join(out, file), data, { flag: 'wx' });
  write(info.filename, bytes);
  write('index.json', index);
  write('body.json', body);
  return { ...info, sha256: sha, sizeBytes: bytes.length, verified: false };
}

// For a quiescent physical directory supplied by the operator. Never discover a profile,
// resolve an installed link, import the candidate, or traverse into external dependencies.
function checkInstallation(directory, files) {
  if (!directory) throw new Error('Expected an explicit installation directory');
  const absolute = resolve(directory);
  let root = parse(absolute).root;
  if (root === absolute) throw new Error('Expected an installed package');
  for (const part of absolute.slice(root.length).split(sep)) {
    root = join(root, part);
    if (!lstatSync(root).isDirectory()) throw new Error('Expected a physical installation directory');
  }
  const folders = new Set();
  for (const file of files.keys()) {
    for (let i = file.indexOf('/'); i !== -1; i = file.indexOf('/', i + 1)) folders.add(file.slice(0, i));
  }
  let count = 0;
  function visit(prefix) {
    for (const entry of readdirSync(join(root, prefix))) {
      const relative = prefix + entry;
      const path = join(root, relative);
      const stat = lstatSync(path);
      if (stat.isDirectory() && folders.has(relative)) {
        visit(relative + '/');
        continue;
      }
      const expected = files.get(relative);
      if (!expected || !stat.isFile() || stat.size !== expected.length || !readFileSync(path).equals(expected)) {
        throw new Error('Unexpected installed Bridge entry');
      }
      count++;
    }
  }
  visit('');
  if (count !== files.size) throw new Error('Missing installed Bridge file');
}

async function verify(values) {
  const file = values['bridge-package'];
  const index = values.index;
  for (const path of [file, index, values.input, values['public-key-file']]) {
    if (!lstatSync(path).isFile()) throw new Error('Expected regular input files');
  }
  const signed = await runReleaseManifest(['verify', '--input', values.input, '--public-key-file', values['public-key-file'], '--bridge-package', file]);
  const commit = /\/bridge-([0-9a-f]{40})-[0-9a-f]{64}\.tgz$/.exec(signed.reference)?.[1];
  if (!commit || signed.product !== 'bridge' || signed.target !== 'npm' || signed.compatibility.protocol !== 'mobile/v3'
      || signed.compatibility.dsh !== dsh || (values.commit !== undefined && values.commit !== commit)) throw new Error('Unexpected Bridge target');
  const expected = materials(values.repo, commit, signed.issuedAt);
  if (expected.info.version !== signed.version || expected.info.reference !== signed.reference
    || lstatSync(index).size !== expected.index.length || !readFileSync(index).equals(expected.index)) throw new Error('Bridge market index mismatch');
  // Bind this second read to the digest that the offline signer verified, even if the file changed in between.
  if (lstatSync(file).size !== signed.sizeBytes) throw new Error('Bridge package size changed');
  const bytes = readFileSync(file);
  if (bytes.length !== signed.sizeBytes || sha256(bytes) !== signed.sha256
    || !gunzipSync(bytes, { maxOutputLength: maxTar }).equals(expected.tar)) throw new Error('Bridge Git tree mismatch');
  const installedVerified = values['installed-dir'] !== undefined;
  if (installedVerified) checkInstallation(values['installed-dir'], expected.files);
  if (Date.now() >= signed.expiresAt) throw new Error('Expired release');
  return { ...expected.info, sha256: signed.sha256, sizeBytes: signed.sizeBytes, verified: true,
    installedVerified, externalDependenciesVerified: false };
}

export async function runBridgeMarket([mode, ...args]) {
  if (mode !== 'prepare' && mode !== 'verify') throw new Error('Expected prepare or verify');
  const option = { type: 'string' };
  const { values } = parseArgs({ args, options: { repo: option, commit: option, ...(mode === 'prepare'
    ? { 'issued-at': option, 'expires-at': option, 'out-dir': option }
    : { input: option, index: option, 'bridge-package': option, 'public-key-file': option, 'installed-dir': option }) } });
  return mode === 'prepare' ? prepare(values) : verify(values);
}

if (import.meta.main) {
  try { console.log(JSON.stringify(await runBridgeMarket(process.argv.slice(2)))); }
  catch {
    console.error('Bridge market validation failed. Check the local commit, release window, inputs and output directory.');
    process.exitCode = 1;
  }
}
