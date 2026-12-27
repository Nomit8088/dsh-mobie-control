// Disposable Git smart HTTP remote. Lives only inside p3-namespace.sh's private network.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { generate } from 'selfsigned';
import { bridgeMarketIndex, runBridgeMarket } from '../release/bridge-market.mjs';
import { runReleaseManifest } from '../release/release-manifest.mjs';
import { BRIDGE_RELEASE_DSH, generateEd25519Identity } from '../../packages/mobile-protocol/src/index.ts';
import { fixture } from './p3-versions.mjs';

const hostname = 'gateway.fixture.example.com';
const folder = 'bridge';

function createRepo(scratch, packages) {
  const cwd = join(scratch, 'cetus/release.git');
  mkdirSync(cwd, { recursive: true });
  assert.equal(realpathSync(cwd), cwd);
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'cetus-market');
  assert.equal(git('rev-parse', '--show-toplevel'), cwd);
  // The source checkout and the deployed directory are different targets in the same disposable Git remote.
  const raw = join(cwd, 'packages/dsh-mobile-bridge');
  for (const path of ['package.json', 'lib', 'client', 'cordis.patch.yml']) {
    cpSync(resolve('packages/dsh-mobile-bridge', path), join(raw, path), { recursive: true });
  }
  const commit = title => {
    git('-c', 'user.email=test@fixture.invalid', '-c', 'user.name=Probe', 'commit', '-q', '-m', title);
    return git('rev-parse', 'HEAD');
  };
  git('add', '--', 'packages');
  const rawCommit = commit('source package');
  git('read-tree', '--empty');
  const commits = {};
  for (const [version, source] of Object.entries(packages)) {
    cpSync(source, join(cwd, folder), { recursive: true });
    git('add', '--', folder);
    commits[version] = commit(`fixture ${version}`);
  }
  return { cwd, rawCommit, commits, setIndex(body) {
    writeFileSync(join(cwd, 'index.json'), body);
    git('add', '--', 'index.json');
    commit('fixture index');
  } };
}

// Verify the exact release index with the unmodified DSH parser before adapting just the
// transport hostname for loopback. The local test index does not carry a Cetus signature.
async function signedRelease(scratch, repo, cli, commit) {
  const require = createRequire(join(cli, 'package.json'));
  const { parseMarketIndex, marketInstallTarget } = await import(require.resolve('@deepseek-ai/dsh-plugin-market-index'));
  const out = join(scratch, 'offline');
  const issuedAt = Date.now();
  const pinned = ['--repo', repo, '--commit', commit];
  const result = await runBridgeMarket(['prepare', ...pinned, '--issued-at', String(issuedAt), '--expires-at', String(issuedAt + 3600000), '--out-dir', out]);
  const key = await generateEd25519Identity();
  for (const field of ['privateKey', 'publicKey']) writeFileSync(join(out, field), Buffer.from(key[field]).toString('base64url'), { mode: 0o600, flag: 'wx' });
  const materials = ['--public-key-file', join(out, 'publicKey'), '--bridge-package', join(out, result.filename)];
  const signed = join(out, 'signed.json'), index = join(out, 'index.json');
  await runReleaseManifest(['sign', ...materials, '--input', join(out, 'body.json'), '--out', signed, '--private-key-file', join(out, 'privateKey')]);
  const verify = installed => runBridgeMarket(['verify', ...pinned, ...materials, '--input', signed, '--index', index,
    ...installed ? ['--installed-dir', installed] : []]);
  const proof = await verify();
  assert(proof.verified && proof.version === fixture.upgrade);
  const content = JSON.parse(readFileSync(index));
  const [entry] = parseMarketIndex(content, 'git+https://github.com/Nomit8088/dsh-mobie-control.git?ref=cetus-market').plugins;
  const { spec } = marketInstallTarget(entry.name, entry.versions[0]);
  assert.equal(spec, `git+https://github.com/Nomit8088/dsh-mobie-control.git#${commit}&path:/bridge`);
  return { proof, content, verify, spec };
}

export async function serveMarket(scratch, registry, cli) {
  assert.equal(process.pid, 1);
  assert.equal(scratch, realpathSync(process.env.HOME));
  const { cwd, rawCommit, commits, setIndex } = createRepo(scratch, registry.packages);
  const signed = await signedRelease(scratch, cwd, cli, commits[fixture.upgrade]);
  const tls = await generate([{ name: 'commonName', value: 'Cetus Git fixture' }], {
    keySize: 2048, algorithm: 'sha256', notBeforeDate: new Date(Date.now() - 60_000),
    extensions: [{ name: 'subjectAltName', altNames: [{ type: 2, value: hostname }] }],
  });
  const caFile = join(scratch, 'git-cert.pem');
  writeFileSync(caFile, tls.cert, { flag: 'wx' });
  let indexBody, uploadCount = 0;
  const server = createServer({ key: tls.private, cert: tls.cert }, async (req, res) => {
    if (req.url === '/index.json') return res.writeHead(200, { 'content-type': 'application/json' }).end(indexBody);
    if (!(req.method === 'GET' && req.url === '/cetus/release.git/info/refs?service=git-upload-pack')
        && !(req.method === 'POST' && req.url === '/cetus/release.git/git-upload-pack')) return res.writeHead(404).end();
    const data = [];
    for await (const part of req) data.push(part);
    const input = Buffer.concat(data);
    if (req.method === 'POST') uploadCount++;
    const [path, query] = req.url.split('?');
    const out = execFileSync('git', ['http-backend'], { maxBuffer: 32 * 1024 * 1024, input, env: {
      PATH: process.env.PATH, HOME: scratch, GIT_HTTP_EXPORT_ALL: '1', GIT_PROJECT_ROOT: scratch,
      REQUEST_METHOD: req.method, PATH_INFO: path, QUERY_STRING: query ?? '', CONTENT_LENGTH: String(input.length),
      CONTENT_TYPE: req.headers['content-type'] ?? '', HTTP_GIT_PROTOCOL: req.headers['git-protocol'] ?? '',
    } });
    const end = out.indexOf('\r\n\r\n');
    assert(end > 0);
    const type = /^Content-Type: (.+)$/im.exec(out.subarray(0, end).toString())[1];
    res.writeHead(200, { 'content-type': type }).end(out.subarray(end + 4));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `https://${hostname}:${server.address().port}`;
  const url = base + '/cetus/release';
  const index = `git+${url}.git?ref=cetus-market`;
  function publish(version, incompatible = false) {
    const content = version === fixture.upgrade ? structuredClone(signed.content)
      : bridgeMarketIndex({ version, dsh: BRIDGE_RELEASE_DSH, commit: commits[version], issuedAt: 1000 });
    const entry = content.plugins[0].versions[0];
    entry.source.url = url; // Never resolve the public repository in the disposable namespace.
    if (incompatible) entry.engines.dsh = '0.0.1';
    const body = JSON.stringify(content) + '\n';
    if (indexBody !== body) setIndex(body);
    indexBody = body;
  }
  async function probe({ setup, launch, check, readiness, afterUpdate, independentWriter, history, profile, snapshotFiles, digest, record, nextPlatform }) {
    const label = 'manager';
    publish(fixture.base);
    record('git-fixture', { commits, rawCommit, signed: signed.proof, spec: signed.spec });
    setup(label);
    const host = await launch(label);
    const discover = async (target, expected) => {
      publish(target);
      const { result } = await host.run('market');
      const [item] = result.versions;
      assert.equal(result.selected, target);
      assert.equal(item.spec, `git+${url}.git#${commits[target]}&path:/${folder}`);
      assert.equal(item.compatible, true);
      assert.equal(item.update, expected);
      return { spec: item.spec, target };
    };
    const initial = await discover(fixture.base, false);
    const raw = await host.run('git-install', { ...initial, spec: initial.spec.replace(commits[fixture.base], rawCommit).replace('path:/bridge', 'path:/packages/dsh-mobile-bridge') });
    assert.equal(raw.result.application, 'failed');
    assert.match(raw.result.diagnostic, /ERR_PNPM_WORKSPACE_PKG_NOT_FOUND/);
    assert(!raw.observation.spec);
    const installed = await host.run('git-install', initial);
    assert.equal(installed.result.application, 'applied');
    const baseline = await check(label, true);
    await independentWriter(host, label);
    const patch = join(profile(label), 'cordis.patch.yml');
    const config = digest(patch);
    const sessions = snapshotFiles(history(label));
    publish(fixture.upgrade, true);
    const incompatible = (await host.run('market')).result;
    assert(!incompatible.selected && !incompatible.versions[0].compatible);
    const candidate = await discover(fixture.upgrade, true);
    for (const spec of [candidate.spec.replace('/bridge', '/wrong'), candidate.spec.replace(commits[fixture.upgrade], 'cetus-market')]) {
      const refused = await host.run('git-update', { ...candidate, spec });
      assert.equal(refused.result.step, 'check');
      assert.equal(refused.result.target.error, 'invalid-spec');
      assert.equal(refused.observation.packageVersion, fixture.base);
    }
    const verify = async (running, version, waitForHealth = false) => {
      let live = await afterUpdate(version);
      const { observation } = await running.run();
      const until = performance.now() + 45_000;
      while ((!live.observedAt || (waitForHealth && live.reportedHealth !== 'healthy')) && performance.now() < until) {
        await delay(2000);
        live = await readiness(label);
      }
      if (waitForHealth) assert.equal(live.reportedHealth, 'healthy');
      assert(live.observedAt >= live.registeredAt && live.registeredAt > baseline.registeredAt);
      assert.equal(live.reference, observation.bound.tree);
      assert.deepEqual(live.upgradeCapabilities, []);
      assert.equal(live.identity, baseline.identity);
      assert.equal(live.version, version);
      assert.equal(live.gateway.bridgeVersion, version);
      assert.equal(live.mobile, 101);
      assert(live.pinned && live.owner && live.gateway.fixedOwner && live.conditions.floorMatch);
      assert.equal(live.candidateCode, version === fixture.upgrade);
      assert.equal(observation.packageVersion, version);
      assert.equal(observation.bound.sessions, 1);
      assert.equal(observation.bound.physicalDomain, installed.observation.bound.physicalDomain);
      assert.equal(digest(patch), config);
      assert.deepEqual(snapshotFiles(history(label)), sessions);
      record('git-ready', { version, sessions, config, installed: observation.bound.tree, live });
    };
    const failed = await host.run('git-update', await discover(fixture.applyFailure, true));
    assert.equal(failed.result.target.application, 'failed');
    assert.equal(failed.result.target.stage, 'enable');
    assert.match(failed.result.target.diagnostic, /p3-fixture-apply/);
    assert.equal(failed.result.restore.application, 'applied');
    await verify(host, fixture.base);
    const updated = await host.run('git-update', await discover(fixture.upgrade, true));
    assert.equal(updated.result.target.application, 'applied');
    await verify(host, fixture.upgrade);
    await discover(fixture.upgrade, false);
    await host.stop();
    const restarted = await launch(label);
    await check(label);
    await verify(restarted, fixture.upgrade, true);
    await restarted.stop();
    const installedProof = async label => {
      const proof = await signed.verify(join(profile(label), 'node_modules/@dsh-mobile/bridge'));
      assert(proof.verified && proof.installedVerified && !proof.externalDependenciesVerified);
      record('signed-install', { label, proof });
    };
    await installedProof('manager');
    // Migrate a real local profile dependency using the same manager, without relying on HMR.
    await nextPlatform();
    setup('sibling');
    const checkout = join(scratch, 'sibling/checkout');
    for (const file of ['package.json', 'client', 'cordis.patch.yml', 'lib', 'node_modules']) {
      cpSync(resolve('packages/dsh-mobile-bridge', file), join(checkout, file), { recursive: true });
    }
    const state = phase => record('link-target', { phase, modules: existsSync(join(checkout, 'node_modules')),
      code: snapshotFiles(join(checkout, 'lib')), manifest: digest(join(checkout, 'package.json')) });
    state('before');
    const empty = await launch('sibling');
    const linked = await empty.run('checkout');
    state('link');
    assert.match(linked.observation.spec, /^(link|file):/);
    await empty.stop();
    const local = await launch('sibling');
    const old = await check('sibling', true);
    await independentWriter(local, 'sibling');
    const original = snapshotFiles(history('sibling'));
    const linkedConfig = digest(join(profile('sibling'), 'cordis.patch.yml'));
    const localMarket = (await local.run('market')).result;
    assert.equal(localMarket.versions[0].update, false);
    const refused = await local.run('git-update', candidate);
    assert.equal(refused.result.step, 'check');
    assert.equal(refused.result.target.error, 'invalid-spec');
    state('check');
    const removed = await local.run('remove');
    assert(!removed.result.changed && removed.result.error === 'stop-profile');
    await local.stop();
    // Replacing a live link directly can remove node_modules in the linked workspace.
    // Use the supported stopped-profile CLI for both operations and keep the original checkout intact.
    const home = join(scratch, 'sibling');
    const plugin = async (action, target) => {
      const args = [join(cli, 'lib/bin.js'), 'plugin', '--profile', 'p3-lab', action, target];
      if (action === 'add') args.push(`--registry=${registry.url}`);
      await promisify(execFile)(process.execPath, args, {
        cwd: home, timeout: 90000, env: { HOME: home, PATH: process.env.PATH, DSH_HOME: join(home, '.dsh'),
          DSH_TELEMETRY_DISABLED: '1', CI: 'true', GIT_SSL_CAINFO: caFile, npm_config_registry: registry.url,
          NODE_EXTRA_CA_CERTS: caFile, GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1' },
      });
      state(action);
      assert(existsSync(join(checkout, 'node_modules/@deepseek-ai/cosmokit/package.json')));
      assert.equal(digest(join(profile('sibling'), 'cordis.patch.yml')), linkedConfig);
      return JSON.parse(readFileSync(join(profile('sibling'), 'package.json'))).dependencies?.['@dsh-mobile/bridge'];
    };
    assert.equal(await plugin('remove', '@dsh-mobile/bridge'), undefined);
    // pnpm may leave an undeclared link on disk. A subsequent add can clean its target.
    const link = join(profile('sibling'), 'node_modules/@dsh-mobile/bridge');
    const saved = join(home, 'retired-bridge-link');
    assert.equal(realpathSync(join(link, '..')), join(profile('sibling'), 'node_modules/@dsh-mobile'));
    assert(lstatSync(link).isSymbolicLink());
    assert.equal(realpathSync(link), checkout);
    const target = readlinkSync(link);
    assert.equal(lstatSync(saved, { throwIfNoEntry: false }), undefined);
    renameSync(link, saved);
    assert.equal(readlinkSync(saved), target);
    assert.equal(lstatSync(link, { throwIfNoEntry: false }), undefined);
    state('detached');
    assert.equal(await plugin('add', initial.spec), initial.spec);
    assert.notEqual(realpathSync(link), checkout);
    const gitCopy = await launch('sibling');
    assert.equal((await check('sibling')).identity, old.identity);
    const listing = (await gitCopy.run('market')).result;
    assert(listing.versions[0].update && listing.versions[0].spec === candidate.spec);
    const change = await gitCopy.run('git-update', candidate);
    assert.equal(change.result.target.application, 'restart-required');
    assert.equal(change.observation.packageVersion, fixture.upgrade);
    const beforeRestart = await readiness('sibling');
    assert.equal(beforeRestart.version, fixture.base);
    await gitCopy.stop();
    const fresh = await launch('sibling');
    const now = await check('sibling');
    assert.equal(now.version, fixture.upgrade);
    assert.equal(now.identity, old.identity);
    assert(now.candidateCode && now.pinned && now.mobile === 101);
    assert.deepEqual(snapshotFiles(history('sibling')), original);
    assert.equal(digest(join(profile('sibling'), 'cordis.patch.yml')), linkedConfig);
    assert.equal((await fresh.run()).observation.bound.sessions, 1);
    record('migrated', { beforeRestart: beforeRestart.version, version: now.version, identityPreserved: true, config: linkedConfig, sessions: original });
    await fresh.stop();
    await installedProof('sibling');
    assert(existsSync(join(checkout, 'node_modules/@deepseek-ai/cosmokit/package.json')));
    state('verified');
    assert(uploadCount > 0);
    record('git-transport', { uploadCount });
  }
  return { index, jsonUrl: base + '/index.json', caFile, probe, close: () => server[Symbol.asyncDispose]() };
}
