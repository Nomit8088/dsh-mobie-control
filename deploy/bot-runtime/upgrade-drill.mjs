// Disposable Linux namespace only. Never connect this fixture to a shared Docker engine.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { chmodSync, chownSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:https';
import { lookup } from 'node:dns/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { upgradeFixture } from '../../packages/gateway/test/upgrade-fixture.mjs';
import { releaseManifestContext, RELEASE_MANIFEST_VERSION } from '../../packages/mobile-protocol/lib/index.js';
import { createUpgradeAgent, loadAgentConfig } from './upgrade-agent.mjs';
import { executeUpgrade, inspectCurrent } from './upgrade-switch.mjs';

const repo = '127.0.0.1:5500/cetus-drill';
const host = 'upgrade.example.org';
const origin = `https://${host}`;
const bridge = '172.31.91.1';
const { DOCKER_HOST, NODE_EXTRA_CA_CERTS, DRILL_TLS_KEY } = process.env;
assert.equal(process.getuid(), 0, 'requires an isolated Linux test host for fixture ownership');
assert.match(DOCKER_HOST, /^unix:\/\/(?!\/(?:var\/)?run\/docker\.sock$)\//);
assert(!process.env.DOCKER_CONTEXT && !process.env.NODE_TLS_REJECT_UNAUTHORIZED);
assert.deepEqual((await lookup(host, { all: true })).map(entry => entry.address), [bridge]);
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', timeout: 180_000 }).trim();
assert.equal(JSON.parse(docker('network', 'inspect', 'bridge'))[0].IPAM.Config[0].Gateway, bridge);
assert.equal(docker('ps', '-aq'), '', 'a dedicated empty Docker daemon is required');
const refs = readFileSync(process.argv[2], 'utf8').trim().split(/\s+/);
const fault = process.argv[3];
const shadow = ['tmpfs-old', 'tmpfs-new', 'tmpfs-both'].includes(fault);
const subpath = ['sub-new', 'sub-old', 'sub-both', 'sub-different'].includes(fault);
assert(shadow || subpath || [undefined, 'revoke', 'resume-lost'].includes(fault));
assert.equal(refs.length, 3);
assert.equal(new Set(refs).size, 3);
for (const ref of refs) assert(ref.startsWith(repo + '@') && /^sha256:[a-f0-9]{64}$/.test(ref.split('@')[1]));
const root = mkdtempSync('/tmp/cetus-drill-');
console.log('Disposable drill directory', root);
const dir = name => { const path = join(root, name); mkdirSync(path); return path; };
const gateDir = dir('gate'), restoreDir = dir('points'), stateDir = dir('state'), cfg = dir('bot');
const project = `drill-${randomBytes(6).toString('hex')}`;
const offline = generateKeyPairSync('ed25519');
const releasePublicKey = offline.publicKey.export({ format: 'jwk' }).x;
const f = await upgradeFixture({ origin, releasePublicKey, botRepositories: [repo] });
const proxy = createServer({ key: readFileSync(DRILL_TLS_KEY), cert: readFileSync(NODE_EXTRA_CA_CERTS) }, (req, res) => {
  const upstream = request({ hostname: '127.0.0.1', port: f.port, method: req.method, path: req.url, headers: req.headers }, response => {
    res.writeHead(response.statusCode, response.headers);
    response.pipe(res);
  });
  upstream.on('error', () => res.destroy());
  res.on('close', () => upstream.destroy());
  req.pipe(upstream);
});
const api = '/api/v1/admin/upgrades';
async function admin(path, body) {
  const response = await f.admin(api + path, body);
  assert.equal(response.status, 200, response.json?.error?.code ?? path);
  return response.json;
}
const composeFiles = ['docker-compose.yml', 'docker-compose.upgrade.yml'].map(name => join(import.meta.dirname, name));
const local = join(root, 'test.yml');
composeFiles.push(local);
const override = join(stateDir, 'docker-compose.upgrade.override.yml');
const compose = (...args) => docker('compose', '-p', project, ...[...composeFiles, override].flatMap(file => ['-f', file]), ...args);
const write = (path, data, mode = 0o600) => {
  writeFileSync(path, typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data), { mode, flag: 'wx' });
};
const pem = key => key.export({ format: 'pem', type: 'pkcs8' });
let agent, started = false;
drill: try {
  await new Promise((resolve, reject) => proxy.once('error', reject).listen(443, bridge, resolve));
  const shared = { platformId: f.issuer, platformOrigin: origin };
  write(join(cfg, 'bots.json'), { ...shared, nodeId: f.nodeId, nodeDisplayName: 'Upgrade Node', dataDir: '/var/lib/cetus-bot',
    publicEndpoint: 'wss://bots.example.org/bot/v1', providers: {}, models: [] }, 0o644);
  write(join(cfg, 'node-ed25519.pem'), pem(f.nodeKey));
  chownSync(join(cfg, 'node-ed25519.pem'), 10001, 10001);
  write(join(cfg, 'ca.pem'), readFileSync(NODE_EXTRA_CA_CERTS), 0o644);
  write(join(gateDir, 'token'), randomBytes(32).toString('base64url'), 0o640);
  chownSync(join(gateDir, 'token'), 0, 10001);
  write(join(gateDir, 'gate'), 'serving\n', 0o644);
  chownSync(restoreDir, 10001, 10001);
  chmodSync(restoreDir, 0o700);
  Object.assign(process.env, { BOT_CONFIG_DIR: cfg, BOT_ENV_FILE: join(root, 'test.env'), BOT_UPGRADE_DIR: gateDir });
  write(process.env.BOT_ENV_FILE, 'NODE_EXTRA_CA_CERTS=/etc/cetus-bot/ca.pem\n');
  const custom = { extra_hosts: [`${host}:${bridge}`], dns: [bridge], ports: ['127.0.0.1:8789:8789'],
    volumes: [`${dir('custom')}:/opt/drill-readonly:ro`,
      { type: 'tmpfs', target: '/opt/scratch', tmpfs: { size: 8388608, mode: 0o1777 } }] };
  const taskPath = '/var/lib/cetus-bot/task-files';
  const unsafe = { ...custom, tmpfs: [`${taskPath}:rw,size=8m,mode=1777`] };
  const model = service => JSON.stringify({ services: { 'bot-runtime': service } });
  write(local, model(shadow && fault !== 'tmpfs-new' ? unsafe : custom));
  write(override, { services: { 'bot-runtime': { image: refs[0] } } });
  write(join(stateDir, 'config.json'), { ...shared, targetId: f.nodeId, project, composeFiles, gateDir, restoreDir,
    releaseTarget: 'linux-amd64', healthTimeoutMs: 45_000, allowAbsent: [] });
  write(join(stateDir, 'agent-ed25519.pem'), pem(generateKeyPairSync('ed25519').privateKey));
  write(join(stateDir, 'release-public.key'), releasePublicKey);
  const config = { ...loadAgentConfig(stateDir), stateDir, allowedRepositories: [repo] };
  docker('pull', refs[0]);
  started = true;
  const dataPath = '/var/lib/cetus-bot';
  const oldSub = fault === 'sub-new' ? '' : 'other-node';
  const newSub = fault === 'sub-old' ? '' : fault === 'sub-different' ? 'second-node' : 'other-node';
  const withSub = name => name ? { ...custom, volumes: [...custom.volumes,
    { type: 'volume', source: 'bot-runtime-data', target: dataPath, volume: { subpath: name } }] } : custom;
  if (subpath) {
    compose('run', '--rm', '--no-deps', '--entrypoint', 'node', 'bot-runtime', '-e', `
      for (const name of ['other-node','second-node']) require('node:fs').mkdirSync('${dataPath}/' + name)`);
    writeFileSync(local, model(withSub(oldSub)));
  }
  compose('up', '-d', '--no-build', '--pull', 'never');
  if (shadow || subpath) {
    const inspect = () => JSON.parse(docker('container', 'inspect', compose('ps', '-q', 'bot-runtime')))[0];
    // Probe an established service, including its graceful shutdown handlers, before exercising preflight.
    const deadline = Date.now() + 90_000;
    while (inspect().State.Health?.Status !== 'healthy') {
      assert(Date.now() < deadline, 'old container did not become healthy');
      await delay(1000);
    }
    const before = inspect();
    const value = randomBytes(16).toString('hex');
    const marker = `${taskPath}/sentinel.txt`;
    const read = () => docker('exec', before.Id, 'node', '-e', `process.stdout.write(require('node:fs').readFileSync('${marker}'))`);
    docker('exec', before.Id, 'node', '-e', `const fs=require('node:fs'); fs.mkdirSync('${taskPath}',{recursive:true}); fs.writeFileSync('${marker}','${value}',{flag:'wx'})`);
    assert.equal(read(), value);
    const sql = statement => docker('exec', before.Id, 'node', '-e', `
      const db = new (require('node:sqlite').DatabaseSync)('${dataPath}/knowledge.sqlite', {readOnly:${!statement}});
      ${statement ? `db.exec("CREATE TABLE drill(value TEXT); INSERT INTO drill VALUES('${value}')")` : ''}
      process.stdout.write(db.prepare('SELECT value FROM drill').get().value); db.close()`);
    if (subpath) assert.equal(sql(true), value);
    writeFileSync(local, model(subpath ? withSub(newSub) : fault === 'tmpfs-old' ? custom : unsafe));
    const desired = JSON.parse(compose('config', '--format', 'json')).services['bot-runtime'];
    const volume = before.Mounts.find(m => m.Destination === dataPath);
    if (subpath) {
      const actual = before.HostConfig.Mounts.find(m => m.Target === dataPath);
      const declaration = desired.volumes.find(m => m.target === dataPath);
      assert.equal(actual?.VolumeOptions?.Subpath ?? '', oldSub);
      assert.equal(declaration.volume?.subpath ?? '', newSub);
      assert.equal(volume.Name, `${project}_${declaration.source}`);
      console.log('volume', JSON.stringify({ volume, actual, declaration }));
    } else {
      assert.equal(Object.hasOwn(before.HostConfig.Tmpfs, taskPath), fault !== 'tmpfs-new');
      assert.equal(desired.tmpfs.some(entry => entry.startsWith(taskPath + ':')), fault !== 'tmpfs-old');
      console.log('mounts', JSON.stringify({ actual: before.HostConfig.Tmpfs, desired: desired.tmpfs,
        long: before.HostConfig.Mounts.filter(m => m.Type === 'tmpfs'), live: before.Mounts.filter(m => m.Type === 'tmpfs') }));
    }
    await assert.rejects(inspectCurrent(config), { code: 'upgrade/compose-drift' });
    assert(!existsSync(join(stateDir, 'compose.sha256')));
    const phases = [];
    const outcome = await executeUpgrade(config, { operationId: 'drill_guard', fromVersion: '1.0.0', fromReference: refs[0],
      toVersion: '1.1.0', toReference: refs[1] }, { report: phase => phases.push(phase) });
    assert.equal(outcome.phase, 'unknown');
    assert.equal(outcome.errorCode, 'upgrade/compose-drift');
    assert.deepEqual(phases, ['draining']); // No drain request: the on-disk gate must still be serving.
    const after = inspect();
    assert.equal(after.Id, before.Id);
    assert.equal(after.State.StartedAt, before.State.StartedAt);
    assert(after.State.Running);
    assert.equal(after.State.Health.Status, 'healthy');
    assert.equal(readFileSync(join(gateDir, 'gate'), 'utf8').trim(), 'serving');
    assert(!existsSync(join(stateDir, 'compose.sha256')));
    assert.deepEqual(readdirSync(restoreDir), []);
    assert.equal(read(), value);
    if (subpath) {
      assert.equal(sql(false), value);
      const ledgers = docker('run', '--rm', '--network', 'none', '--read-only', '--pull', 'never', '--entrypoint', 'node',
        '--mount', `type=volume,source=${volume.Name},target=/check,readonly,volume-nocopy`, refs[0], '-e', `
          const fs = require('node:fs');
          const dirs = ['','other-node','second-node'].filter(dir => fs.existsSync('/check/' + dir + '/ledger.sqlite'));
          process.stdout.write(JSON.stringify(dirs))`);
      assert.deepEqual(JSON.parse(ledgers), [oldSub]);
      console.log('SQLite row and task sentinel retained; only ledger at', oldSub || 'volume root');
    }
    console.log(fault, outcome.errorCode, before.Id, before.State.StartedAt, 'same running container, serving, no baseline, no snapshot, sentinel preserved');
    break drill;
  }
  for (const field of ['volumes', 'ports']) {
    writeFileSync(local, model({ ...custom, [field]: undefined }));
    try {
      await assert.rejects(inspectCurrent(config), { code: 'upgrade/compose-drift' });
      assert(!existsSync(join(stateDir, 'compose.sha256')));
      console.log('rejected omitted', field, 'before first baseline');
    } finally { writeFileSync(local, model(custom)); }
  }
  const sentinel = randomBytes(16).toString('hex');
  // The empty node has never enabled knowledge or written attachments. Seed all optional snapshot components.
  compose('exec', '-T', 'bot-runtime', 'node', '-e', `
    const fs = require('node:fs');
    process.chdir('/var/lib/cetus-bot');
    fs.writeFileSync('drill-sentinel','${sentinel}',{flag:'wx'});
    for (const dir of ['knowledge-git','managed-skills','task-files']) {
      fs.mkdirSync(dir,{recursive:true});
      fs.writeFileSync(dir + '/drill.txt','${sentinel}',{flag:'wx'});
    }
    const db = new (require('node:sqlite').DatabaseSync)('knowledge.sqlite');
    db.exec("CREATE TABLE drill(value TEXT); INSERT INTO drill VALUES('${sentinel}')");
    db.close();`);
  const readyBy = Date.now() + 90_000;
  while (true) {
    try { await inspectCurrent(config); break; } catch (error) {
      if (Date.now() > readyBy) throw error;
      await delay(2000);
    }
  }
  const binding = { agentId: config.executorId, nodeId: f.nodeId,
    fingerprint: createHash('sha256').update(Buffer.from(config.publicKey, 'base64url')).digest('hex'), password: f.password };
  let verifying = 0, revoked = false, resumed = false;
  const sql = statement => compose('exec', '-T', 'bot-runtime', 'node', '-e', `
    const db = new (require('node:sqlite').DatabaseSync)('/var/lib/cetus-bot/knowledge.sqlite');
    console.log(JSON.stringify(db.prepare(${JSON.stringify(statement)}).all())); db.close()`);
  agent = createUpgradeAgent(config, fault ? { execute: (hostConfig, intent, callbacks) => executeUpgrade(hostConfig, intent, {
    async report(phase, details) {
      await callbacks.report(phase, details);
      if (phase === 'verifying') verifying++;
    },
    async guard(action, renew) {
      if (fault === 'revoke' && verifying === 2 && !revoked) {
        await admin('/agents/revoke', binding);
        revoked = true;
      }
      return callbacks.guard(action, renew);
    },
    async request(url, init) {
      const response = await fetch(url, init);
      if (url.endsWith('/resume')) {
        resumed = true;
        assert.equal(response.status, 200);
        if (fault === 'resume-lost') {
          sql("INSERT INTO drill VALUES('after-serving')");
          throw new Error('simulated lost response after real resume');
        }
      }
      return response;
    },
  }) } : {});
  assert.equal(await agent.poll(), 'pending');
  await admin('/agents/approve', binding);
  const cases = fault ? [[1, '1.1.0', 'unknown']] : [[1, '1.1.0', 'reconciled'], [2, '1.2.0', 'rolled-back']];
  for (const [index, version, expected] of cases) {
    const reference = refs[index];
    const data = { v: RELEASE_MANIFEST_VERSION, product: 'bot-runtime', version, target: config.releaseTarget, reference,
      sha256: reference.split(':').at(-1), compatibility: { protocol: 'bot/v1', capabilities: [], minDatabaseVersion: 1 },
      issuedAt: Date.now() - 1000, expiresAt: Date.now() + 3600000 };
    const sig = sign(null, releaseManifestContext(data), offline.privateKey).toString('base64url');
    const { releaseId } = await f.publish({ ...data, sig: { alg: 'Ed25519', sig } });
    assert.equal(await agent.poll(), 'idle');
    const target = { targetProduct: 'bot-runtime', targetId: f.nodeId, releaseId };
    const { operationId, confirmationDigest } = await admin('/preflight', target);
    assert.equal((await admin('', { ...target, operationId, confirmationDigest, password: f.password })).phase, 'queued');
    console.log('queued', operationId, reference);
    let outcome;
    try { outcome = await agent.poll(); } catch (error) {
      if (fault !== 'revoke' || error.status !== 403) throw error;
      outcome = 'unknown';
    } finally {
      const detail = await admin('/' + operationId);
      write(join(root, `${operationId}.json`), detail);
      console.log(JSON.stringify(detail));
      assert.equal(detail.phase, expected);
      assert(detail.rollbackReference && (fault || detail.evidenceDigest));
      if (fault === 'revoke') assert.equal(detail.errorCode, 'upgrade/agent-revoked');
      const manifest = readdirSync(restoreDir).map(dir => readFileSync(join(restoreDir, dir, 'manifest.json')))
        .find(bytes => JSON.parse(bytes).id === detail.rollbackReference);
      assert(manifest);
      console.log('verified snapshot', detail.rollbackReference, createHash('sha256').update(manifest).digest('hex'));
    }
    assert.equal(outcome, expected);
    if (fault) {
      const gate = readFileSync(join(gateDir, 'gate'), 'utf8').trim();
      assert.equal(JSON.parse(docker('container', 'inspect', compose('ps', '-q', 'bot-runtime')))[0].Config.Image, refs[1]);
      if (fault === 'revoke') {
        assert(revoked && !resumed && gate === 'isolated' && existsSync(join(gateDir, 'isolation.lock')));
        console.log('unknown', operationId, 'revoked, isolated, no resume');
      } else {
        assert(resumed && gate === 'serving');
        assert.deepEqual(JSON.parse(sql("SELECT count(*) AS n FROM drill WHERE value='after-serving'")), [{ n: 1 }]);
        console.log('unknown', operationId, 'resume lost, serving, post-release SQLite row retained');
      }
      break;
    }
    const live = await inspectCurrent(config);
    assert.equal(live.currentReference, refs[1]);
    assert.equal(live.currentVersion, '1.1.0');
    assert.equal(live.health, 'healthy');
    const integrity = compose('exec', '-T', 'bot-runtime', 'node', '-e', `
      const { DatabaseSync } = require('node:sqlite');
      process.chdir('/var/lib/cetus-bot');
      for (const dir of ['knowledge-git','managed-skills','task-files']) {
        require('node:assert/strict').equal(require('fs').readFileSync(dir + '/drill.txt','utf8'),'${sentinel}');
      }
      for (const db of ['ledger.sqlite','mastra.sqlite','knowledge.sqlite']) {
        const conn = new DatabaseSync(db, { readOnly: true });
        require('node:assert/strict').equal(conn.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
        if (db === 'knowledge.sqlite') require('node:assert/strict').equal(conn.prepare('SELECT value FROM drill').get().value,'${sentinel}');
        conn.close();
      }
      if (${index} === 2) {
        const fs = require('node:fs');
        const journal = JSON.parse(fs.readFileSync('.restore-journal.json'));
        require('node:assert/strict').equal(journal.state, 'complete');
        require('node:assert/strict').equal(fs.readFileSync(journal.preRestore + '/drill-sentinel','utf8'), 'failed-candidate');
      }
      process.stdout.write(require('fs').readFileSync('drill-sentinel'));`);
    assert.equal(integrity, sentinel);
    console.log(expected, operationId, live.currentReference, live.buildReference, 'SQLite integrity and sentinel OK');
  }
} finally {
  agent?.close();
  proxy.closeAllConnections();
  proxy.close();
  await f.close();
  if (started) compose('down', '--timeout', '-1');
}
