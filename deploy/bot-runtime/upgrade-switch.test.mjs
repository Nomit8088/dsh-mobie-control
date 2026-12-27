import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { createBotRestorePoint, restoreBotRestorePoint, verifyBotRestorePoint } from './restore-point.mjs';
import { executeUpgrade, inspectCurrent } from './upgrade-switch.mjs';
import { atomicWrite } from './upgrade-switch-docker.mjs';

const repo = 'registry.example.test/bot';
const old = `${repo}@sha256:${'1'.repeat(64)}`, next = `${repo}@sha256:${'2'.repeat(64)}`;
const build = ref => `sha256:${(ref === old ? 'a' : 'b').repeat(64)}`;
const intent = { fromReference: old, fromVersion: '1.0.0', toReference: next, toVersion: '1.1.0',
  operationId: 'op_test', expectedAuthEpoch: 2, buildReference: build(old) };
const token = Buffer.alloc(32, 1).toString('base64url');
const cliError = code => { throw Object.assign(new Error(code), { code }); };

// Emulate the Docker CLI and loopback responses only. The gate, override, SQLite snapshot and restore are real.
function fixture(t, fault = '', keys = '') {
  const root = mkdtempSync(join(tmpdir(), 'switch-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [gateDir, restoreDir, stateDir, configDir, dataDir] = ['gate', 'points', 'state', 'config', 'volume'].map(name => {
    const path = join(root, name); mkdirSync(path); return path;
  });
  const gatePath = join(gateDir, 'gate'), configPath = join(configDir, 'bots.json');
  const gate = () => readFileSync(gatePath, 'utf8').trim();
  writeFileSync(gatePath, 'serving');
  writeFileSync(join(gateDir, 'token'), token, { mode: 0o640 });
  writeFileSync(configPath, JSON.stringify({ nodeId: 'test' }));
  const keyEnv = keys ? {
    BOT_CONNECTOR_ENCRYPTION_KEY_FILE: keys === 'outside' ? '/opt/custom/main.key' : '/etc/cetus-bot/main.key',
    BOT_GOOGLE_ENCRYPTION_KEY_FILE: '/etc/cetus-bot/google.key',
  } : {};
  const localKeys = {};
  for (const [name, path] of Object.entries(keyEnv)) {
    localKeys[name] = join(configDir, basename(path));
    writeFileSync(localKeys[name], Buffer.alloc(32, name.includes('GOOGLE') ? 2 : 3).toString('base64url'));
  }
  const db = new DatabaseSync(join(dataDir, 'ledger.sqlite'));
  db.exec('CREATE TABLE tasks(id INTEGER PRIMARY KEY)'); db.close();
  const marker = join(dataDir, 'marker'); writeFileSync(marker, 'original');
  const composeFiles = ['compose.yml', 'dns-and-ports.yml', 'docker-compose.upgrade.yml'].map(n => join(root, n));
  const options = { project: 'bot', composeFiles, gateDir, restoreDir, stateDir, targetId: 'test', allowedRepositories: [repo],
    allowAbsent: ['mastra.sqlite', 'knowledge.sqlite', 'task-files', 'managed-skills', 'knowledge-git'], healthTimeoutMs: 10 };
  const override = join(stateDir, 'docker-compose.upgrade.override.yml');
  const history = [];
  let id = 'a'.repeat(64), ref = old, files = composeFiles, state = 'running', mode = 'serving';
  let second = fault === 'writer', verifyCount = 0, desired = old, restart = 'unless-stopped';
  const image = r => `sha256:${(r === old ? '3' : '4').repeat(64)}`;
  const baseline = join(stateDir, 'compose.sha256');
  const custom = join(root, 'custom');
  const ports = { '17991/tcp': [{ HostIp: '127.0.0.1', HostPort: '17991' }], '8788/tcp': [{ HostIp: '127.0.0.1', HostPort: '8788' }],
    '8789/tcp': [{ HostIp: '127.0.0.1', HostPort: '18789' }] };
  let drift = '';
  const scratch = { '/tmp': 'rw,noexec,nosuid,size=256m', '/dev/shm': 'rw,noexec,nosuid,size=512m' };
  const tasks = '/var/lib/cetus-bot/task-files';
  function serviceTmpfs(actual) {
    const entries = { ...scratch };
    if (drift === (actual ? 'old-only' : 'new-only') || drift === 'both' || (actual && state === 'created' && drift === 'candidate')) {
      entries[tasks] = 'rw,size=8m,mode=1777';
    }
    if (drift.startsWith('protect:')) entries[drift.slice(8)] = 'rw';
    if (actual && drift === 'unknown-tmpfs') entries['/opt/unknown'] = 'rw';
    if (actual && drift === 'missing-tmpfs') delete entries['/tmp'];
    if (actual && drift === 'tmpfs-flags') entries['/tmp'] = 'rw,exec,nosuid,size=256m';
    if (actual && drift === 'tmpfs-size') entries['/dev/shm'] = 'rw,noexec,nosuid,size=1m';
    return entries;
  }
  function inject(stage) {
    if (fault !== stage && fault !== `${stage}-aba`) return;
    assert.equal(gate(), 'isolated');
    assert(existsSync(join(gateDir, 'isolation.lock')));
    writeFileSync(gatePath, 'serving\n');
    const db = new DatabaseSync(join(dataDir, 'ledger.sqlite'));
    try { db.exec('INSERT INTO tasks VALUES(42)'); } finally { db.close(); }
    if (fault.endsWith('-aba')) {
      // Windows disallows replacing an open file. Exercise the in-place variant there.
      if (process.platform === 'win32') writeFileSync(gatePath, 'isolated\n');
      else atomicWrite(gatePath, 'isolated\n');
    }
    history.push('business-write');
  }
  async function command(args) {
    assert(!args.join(' ').includes(token));
    if (args[0] === 'compose') {
      const used = args.flatMap((v, i) => v === '-f' ? [args[i + 1]] : []);
      assert.deepEqual(used.slice(0, 3), composeFiles);
      if (used.includes(override)) {
        const model = JSON.parse(readFileSync(override, 'utf8'));
        desired = model.services['bot-runtime'].image;
        assert.deepEqual(model, { services: { 'bot-runtime': { image: desired } } });
      }
      if (args.includes('config')) return JSON.stringify({ volumes: { data: { name: 'bot-data' } }, services: { 'bot-runtime': {
        image: desired, restart, deploy: { replicas: 1 }, dns: ['1.1.1.1'], environment: { BOT_DATA_DIR: '/var/lib/cetus-bot', ...keyEnv },
        ports: (drift === 'omit-port' ? [8788, 17991] : [8788, 17991, 8789]).map(port => ({ host_ip: '127.0.0.1',
          target: port, published: port === 8789 ? '18789' : String(port) })),
        tmpfs: Object.entries(serviceTmpfs(false)).map(([target, opts]) => `${target}:${opts}`),
        volumes: [{ type: 'volume', source: 'data', target: '/var/lib/cetus-bot',
          volume: drift === 'sub-different' ? { subpath: 'second-node' }
            : ['sub-new', 'sub-both'].includes(drift) ? { subpath: 'other-node' } : {} },
          { type: 'tmpfs', target: drift === 'long-protected' ? tasks : '/opt/scratch', tmpfs: { size: '8388608', mode: 1023 } },
          ...(drift === 'omit-mount' ? [] : [{ type: 'bind', source: custom, target: '/opt/custom', read_only: true }]),
          { type: 'bind', source: configDir, target: '/etc/cetus-bot', read_only: true },
          { type: 'bind', source: gateDir, target: '/run/cetus-upgrade', read_only: true }],
      } } });
      assert(args.includes('--no-start') && args.includes('--no-build') && args.includes('--no-deps') && args.includes('never'));
      assert.notEqual(state, 'running'); assert.equal(gate(), 'isolated');
      files = used; state = 'created'; ref = desired; id = (ref === old ? 'c' : 'b').repeat(64);
      return '';
    }
    if (args[0] === 'ps') {
      if (verifyCount === 2 && args.includes('-q') && !history.includes('business-write')) inject('before-restore');
      return args.includes('-aq') ? id : [state === 'running' && id, second && 'd'.repeat(64)].filter(Boolean).join('\n');
    }
    if (args[0] === 'image') {
      const r = args.at(-1);
      return JSON.stringify([{ Id: image(r), RepoDigests: fault === 'no-digest' ? [] : [r], Config: {
        User: '10001:10001', Entrypoint: ['node', '/opt/cetus-bot/deploy/bot-runtime/entrypoint.mjs'],
        Labels: fault === 'old-build' ? {} : { 'io.cetus.upgrade-gate': 'v1' },
      } }]);
    }
    if (args[0] === 'container') {
      if (args.includes('--format')) return JSON.stringify([{ Name: 'bot-data', RW: true }]);
      assert.equal(args.at(-1), id);
      const configured = structuredClone(ports), actual = { ...structuredClone(ports), '9999/tcp': null };
      if (drift === 'missing-configured') delete configured['8789/tcp'];
      if (drift === 'missing-published') delete actual['8789/tcp'];
      if (drift === 'different-published') actual['8789/tcp'][0].HostPort = '27889';
      if (drift === 'extra-published') actual['8789/tcp'].push({ HostIp: '127.0.0.1', HostPort: '27889' });
      if (drift === 'extra-configured' && state === 'created') configured['8888/tcp'] = [{ HostIp: '127.0.0.1', HostPort: '8888' }];
      const target = drift === 'long-protected' ? tasks : '/opt/scratch';
      const subpath = ['sub-old', 'sub-both', 'sub-different'].includes(drift)
        || (state === 'created' && drift === (ref === old ? 'sub-rollback' : 'sub-candidate'));
      // Docker leaves both Mounts.Name and Mounts.Source unchanged for a volume subpath.
      const dataMount = { Type: 'volume', Source: 'bot-data', Target: '/var/lib/cetus-bot',
        VolumeOptions: subpath ? { Subpath: 'other-node' } : { NoCopy: false, Subpath: '' } };
      const tmpfs = { Type: 'tmpfs', Target: drift === 'long-target' ? '/other' : target, ReadOnly: drift === 'long-ro',
        TmpfsOptions: { SizeBytes: drift === 'long-size' ? 1 : 8388608, Mode: drift === 'long-mode' ? 511 : 1023 } };
      return JSON.stringify([{ Id: id, Image: image(ref), State: { Status: state, Running: state === 'running' },
        Config: { User: '10001:10001', Image: fault === 'tag' ? 'bot:latest' : ref,
          Labels: { 'com.docker.compose.project.config_files': (fault === 'omitted' ? files.slice(1) : files).join(',') },
          Env: ['BOT_DATA_DIR=/var/lib/cetus-bot', 'BOT_CONFIG_PATH=/etc/cetus-bot/bots.json', 'BOT_UPGRADE_GATE_FILE=/run/cetus-upgrade/gate',
            ...Object.entries(keyEnv).map(([name, path]) => `${name}=${path}`),
            ...(keys === 'duplicate' ? ['BOT_GOOGLE_ENCRYPTION_KEY_FILE=/etc/cetus-bot/other.key'] : [])] },
        HostConfig: { Dns: fault === 'drift' ? [] : ['1.1.1.1'], ReadonlyRootfs: true, CapDrop: ['ALL'],
          Tmpfs: serviceTmpfs(true), Mounts: drift === 'long-missing' ? [dataMount] : [dataMount, tmpfs],
          SecurityOpt: ['no-new-privileges:true'], PortBindings: configured }, NetworkSettings: { Ports: state === 'created' ? {} : actual },
        Mounts: [{ Type: 'volume', Source: dataDir, Name: 'bot-data', Destination: '/var/lib/cetus-bot', RW: true },
          { Type: 'bind', Source: configDir, Destination: '/etc/cetus-bot', RW: false },
          ...(drift === 'long-live-missing' ? [] : [{ Type: 'tmpfs', Source: '', Destination: target, RW: drift !== 'long-live-ro' }]),
          ...(drift === 'missing-bind' ? [] : [{ Type: 'bind', Source: custom, Destination: '/opt/custom', RW: false }]),
          { Type: 'bind', Source: gateDir, Destination: '/run/cetus-upgrade', RW: fault === 'writable-gate' }] }]);
    }
    if (args[0] === 'stop') {
      assert.deepEqual(args.slice(1), ['--timeout', '-1', id]); state = 'exited'; history.push('stop');
      if (fault === 'racing-writer') second = true;
      if (ref === next) inject('candidate-stop');
      return id;
    }
    if (args[0] === 'pull') {
      assert.equal(state, 'exited'); assert.equal(args[1], next); history.push('pull');
      if (fault === 'pull-lost') cliError('upgrade/docker-unknown');
      if (fault === 'pull') cliError('upgrade/docker-failed');
      return '';
    }
    if (args[0] === 'start') {
      assert.equal(gate(), 'isolated'); assert.equal(state, 'created'); history.push(ref === next ? 'start-new' : 'start-old');
      if (ref === next && fault === 'start') cliError('upgrade/docker-failed');
      state = 'running'; mode = 'isolated';
      if (ref === next) writeFileSync(marker, 'migration');
      return id;
    }
    assert.equal(args[0], 'run'); assert(args.includes(mode === 'serving' && ref === next ? next : old) && args.includes('--read-only') && args.includes('none'));
    const expected = args.includes('verify') ? [] : Object.entries(localKeys);
    assert.equal(args.filter(s => s === '--env').length, expected.length);
    for (const [i, [name, source]] of expected.entries()) {
      const target = `/etc/cetus-bot/.restore-key-${i}`;
      assert(args.includes(`type=bind,source=${source},target=${target},readonly`));
      assert(args.includes(`${name}=${target}`));
      assert(!args.join(' ').includes(readFileSync(source, 'utf8')));
    }
    if (args.includes('-e')) {
      if (keys === 'legacy-tool') {
        assert(args.at(-1).includes('tool.externalCredentialFacts'));
        cliError('upgrade/docker-failed');
      }
      if (!history.includes('stop')) {
        assert(args.includes('type=volume,source=bot-data,target=/var/lib/cetus-bot,readonly,volume-nocopy'));
        if (fault === 'missing-component') cliError('upgrade/docker-failed');
      }
      return JSON.stringify({ nodeId: 'test', version: args.includes(next) ? '1.1.0' : '1.0.0', ready: true,
        digest: (fault === 'config-drift' && history.includes('pull') ? 'e' : 'a').repeat(64) });
    }
    assert.notEqual(state, 'running');
    const point = join(restoreDir, basename(args.find(v => v.startsWith('/points/'))));
    const params = { dataDir, configPath, runtimeVersion: '1.0.0', allowAbsent: options.allowAbsent, env: localKeys };
    if (args.includes('create')) {
      if (fault === 'create') cliError('upgrade/docker-failed');
      history.push('create'); const p = await createBotRestorePoint({ ...params, outputDir: point });
      return JSON.stringify({ id: p.manifest.id, manifestSha256: p.manifestSha256 });
    }
    if (args.includes('verify')) {
      history.push('verify'); verifyCount++;
      if (fault === 'tamper' && verifyCount === 2) writeFileSync(join(point, 'data', 'marker'), 'corrupt');
      const p = verifyBotRestorePoint(point);
      if (verifyCount === 2) inject('reverify');
      return JSON.stringify({ id: p.manifest.id, versions: p.manifest.versions, manifestSha256: p.manifestSha256 });
    }
    history.push('restore'); assert(args.includes('restore'));
    if (keys === 'rotated') writeFileSync(localKeys.BOT_GOOGLE_ENCRYPTION_KEY_FILE, Buffer.alloc(32, 4).toString('base64url'));
    const p = await restoreBotRestorePoint({ ...params, restorePoint: point });
    return JSON.stringify({ restorePointId: p.restorePointId, state: p.journal.state });
  }
  async function request(url, init) {
    assert.equal(init.redirect, 'error');
    if (url === 'http://127.0.0.1:8788/healthz') {
      assert(!init.headers); return Response.json({ ok: true, nodeId: 'test' });
    }
    assert(url.startsWith('http://127.0.0.1:17991/internal/upgrade/'));
    assert.equal(init.headers.authorization, `Bearer ${token}`);
    const action = url.split('/').at(-1);
    if (fault === 'crash' && ref === next) throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } });
    if (action !== 'status') assert.equal(JSON.parse(init.body).operationId, intent.operationId);
    if (action === 'drain') {
      history.push('drain'); assert.equal(gate(), 'draining'); mode = fault === 'busy' ? 'draining' : 'drained';
      if (fault === 'drain-lost') throw new DOMException('timeout', 'TimeoutError');
    }
    if (action === 'resume') {
      assert.equal(gate(), 'serving'); history.push('resume'); mode = 'serving';
      if (ref === next) writeFileSync(marker, 'live');
      if (fault === 'resume-lost') throw new TypeError('disconnected');
    }
    const unhealthy = mode === 'isolated' && (fault === 'rollback-health' || (ref === next &&
      (['health', 'tamper'].includes(fault) || /^(rollback-report|candidate-stop|reverify|before-restore)/.test(fault))));
    return Response.json({ state: mode, nodeId: 'test', operationId: intent.operationId, authEpoch: 2, busy: false, busyReasons: [],
      health: unhealthy ? 'unhealthy' : 'healthy', actualReference: build(ref), buildReference: build(ref),
      reported: mode === 'serving' && !(ref === next && fault === 'p1-lost'), version: ref === old ? '1.0.0' : '1.1.0' },
    { status: mode === 'draining' ? 409 : 200 });
  }
  const report = async (phase, details) => {
    if (phase !== 'draining') assert.match(details.rollbackReference, /^rp_/);
    if (fault === 'disconnect' && history.includes('pull')) throw new Error('disconnected');
    history.push(phase);
    if (phase === 'verifying' && history.indexOf(phase) !== history.length - 1) inject('rollback-report');
  };
  return { history, gate, marker: () => readFileSync(marker, 'utf8'), state: () => state,
    sentinel() {
      const db = new DatabaseSync(join(dataDir, 'ledger.sqlite'), { readOnly: true });
      try { return db.prepare('SELECT count(*) AS n FROM tasks WHERE id=42').get().n; } finally { db.close(); }
    },
    baseline: () => existsSync(baseline) ? readFileSync(baseline, 'utf8') : null,
    changeModel(value) { if (value === 'restart') restart = 'always'; else drift = value; },
    inspect: () => inspectCurrent(options, { command, request }),
    execute: (extra = {}) => executeUpgrade(options, { ...intent, ...extra }, { report, command, request }) };
}

for (const at of ['rollback-report', 'candidate-stop', 'reverify', 'before-restore', 'before-restore-aba']) {
  test(`gate drift at ${at}: no restore or restart, committed SQLite sentinel survives`, async t => {
    const f = fixture(t, at);
    const outcome = await f.execute();
    assert.equal(outcome.phase, 'unknown');
    assert.equal(outcome.errorCode, 'upgrade/gate');
    assert.equal(f.gate(), at.endsWith('-aba') ? 'isolated' : 'serving');
    assert.equal(f.sentinel(), 1);
    assert(!f.history.some(step => ['restore', 'start-old', 'resume'].includes(step)));
    assert.equal(f.history.at(-1), 'business-write');
  });
}

test('external keys are mounted individually and read-only for snapshot and rollback, never for offline verification', async t => {
  const f = fixture(t, 'health', 'both');
  assert.equal((await f.execute()).phase, 'rolled-back');
  assert.equal(f.marker(), 'original');
});

test('a changed external key blocks rollback even if the last config probe succeeded', async t => {
  const f = fixture(t, 'health', 'rotated');
  assert.equal((await f.execute()).phase, 'unknown');
  assert.equal(f.gate(), 'isolated');
  assert(!f.history.includes('start-old'));
  assert.equal(f.marker(), 'migration');
});

for (const keys of ['outside', 'duplicate', 'legacy-tool']) {
  test(`external key layout ${keys} is refused before drain`, async t => {
    const f = fixture(t, '', keys);
    await assert.rejects(f.inspect());
    assert.equal((await f.execute()).phase, 'unknown');
    assert.deepEqual(f.history, ['draining']);
    assert.equal(f.gate(), 'serving');
  });
}

test('preserves Compose overrides, verifies stopped snapshot and isolated health before releasing', async t => {
  const f = fixture(t);
  assert.equal(f.baseline(), null);
  assert.equal((await f.inspect()).currentReference, old);
  const digest = f.baseline();
  assert.match(digest, /^[0-9a-f]{64}\n$/);
  const result = await f.execute();
  assert.equal(result.phase, 'reconciled'); assert.equal(result.actualReference, next); assert.equal(result.buildReference, build(next));
  assert.deepEqual(f.history, ['draining', 'drain', 'stop', 'create', 'verify', 'running', 'pull', 'running', 'start-new', 'verifying', 'verifying', 'resume']);
  assert.equal(f.gate(), 'serving'); assert.equal(f.marker(), 'live');
  assert.equal((await f.inspect()).currentReference, next);
  assert.equal(f.baseline(), digest);
});

for (const drift of ['omit-mount', 'omit-port', 'missing-configured', 'missing-published', 'different-published', 'extra-published', 'missing-bind',
  'sub-old', 'sub-new', 'sub-both', 'sub-different',
  'unknown-tmpfs', 'missing-tmpfs', 'tmpfs-flags', 'tmpfs-size', 'old-only', 'new-only', 'both',
  'long-protected', 'long-missing', 'long-live-missing', 'long-live-ro', 'long-target', 'long-ro', 'long-size', 'long-mode',
  ...['/', '/var/lib', '/var/lib/cetus-bot', '/var/lib/cetus-bot/managed-skills', '/var/lib/cetus-bot/knowledge-git',
    '/var/lib/cetus-bot/ledger.sqlite', '/etc/cetus-bot', '/run/cetus-upgrade/gate', '/var/run/cetus-upgrade',
    '/opt/cetus-bot/packages', '/tmp/../var/lib/cetus-bot/task-files'].map(path => `protect:${path}`)]) {
  test(`reject ${drift} before creating a baseline or draining the running container`, async t => {
    const f = fixture(t);
    f.changeModel(drift);
    await assert.rejects(f.inspect(), { code: 'upgrade/compose-drift' });
    assert.equal((await f.execute()).errorCode, 'upgrade/compose-drift');
    assert.equal(f.baseline(), null);
    assert.equal(f.gate(), 'serving'); assert.equal(f.state(), 'running');
    assert(!f.history.includes('drain') && !f.history.includes('stop') && !f.history.includes('create'));
    f.changeModel('');
    assert.equal((await f.inspect()).currentReference, old);
    assert.match(f.baseline(), /^[0-9a-f]{64}\n$/);
  });
}

for (const drift of ['restart', 'omit-mount', 'omit-port', 'old-only', 'new-only', 'both',
  'sub-old', 'sub-new', 'sub-both', 'sub-different']) {
  test(`a fresh process detects same-path override change (${drift}) without overwriting the baseline`, async t => {
    const f = fixture(t);
    await f.inspect();
    const digest = f.baseline();
    f.changeModel(drift);
    await assert.rejects(f.inspect(), { code: 'upgrade/compose-drift' });
    assert.equal(f.baseline(), digest);
    assert.equal(f.gate(), 'serving'); assert.deepEqual(f.history, []);
    assert.equal((await f.execute()).errorCode, 'upgrade/compose-drift');
    assert.deepEqual(f.history, ['draining']); // report only, no drain request
    assert.equal(f.baseline(), digest);
  });
}

for (const drift of ['sub-candidate', 'sub-rollback']) {
  test(`reject ${drift} in HostConfig before starting the recreated container`, async t => {
    const rollback = drift === 'sub-rollback';
    const f = fixture(t, rollback ? 'health' : '');
    f.changeModel(drift);
    const result = await f.execute();
    assert.equal(result.phase, 'unknown');
    assert.equal(result.errorCode, 'upgrade/compose-drift');
    assert.equal(f.state(), 'created');
    assert.equal(f.gate(), 'isolated');
    assert.equal(f.history.includes('restore'), rollback);
    assert(!f.history.includes(rollback ? 'start-old' : 'start-new'));
    assert(!f.history.includes('resume'));
  });
}

test('created candidate with a service tmpfs shadowing task-files is never started', async t => {
  const f = fixture(t);
  f.changeModel('candidate');
  assert.equal((await f.execute()).errorCode, 'upgrade/compose-drift');
  assert.equal(f.state(), 'created');
  assert(!f.history.includes('start-new'));
});

test('check the created container before starting it even when runtime port bindings are not available yet', async t => {
  const f = fixture(t);
  f.changeModel('extra-configured');
  assert.equal((await f.execute()).errorCode, 'upgrade/compose-drift');
  assert.equal(f.state(), 'created'); assert.equal(f.gate(), 'isolated');
  assert(!f.history.includes('start-new'));
});

for (const fault of ['tag', 'no-digest', 'old-build', 'writer', 'omitted', 'writable-gate', 'drift', 'missing-component']) {
  test(`preflight blocks ${fault}`, async t => {
    const f = fixture(t, fault); await assert.rejects(f.inspect()); assert.deepEqual(f.history, []);
  });
}

test('stale auth, wrong repository and busy drain never stop a writer', async t => {
  const f = fixture(t, 'busy');
  assert.equal((await f.execute({ expectedAuthEpoch: 3 })).phase, 'failed');
  assert.equal((await f.execute({ toReference: next.replace(repo, repo + '-other') })).errorCode, 'upgrade/unpinned');
  assert.equal((await f.execute()).errorCode, 'upgrade/busy');
  assert.equal(f.gate(), 'serving'); assert(!f.history.includes('stop'));
});

for (const fault of ['pull', 'start', 'health', 'crash']) {
  test(`verified rollback on ${fault} failure before release`, async t => {
    const f = fixture(t, fault); const result = await f.execute();
    assert.equal(result.phase, 'rolled-back'); assert.equal(result.rollbackEvidence, 'verified');
    assert.equal(result.actualReference, old); assert.equal(result.buildReference, build(old));
    assert.deepEqual(f.history.slice(-5, -2), ['verify', 'restore', 'start-old']);
    assert.equal(f.marker(), 'original'); assert.equal(f.gate(), 'serving');
  });
}

test('a lost drain acknowledgement never causes a forced stop or a blind resume', async t => {
  const f = fixture(t, 'drain-lost'); assert.equal((await f.execute()).phase, 'unknown');
  assert.equal(f.gate(), 'draining'); assert.deepEqual(f.history, ['draining', 'drain']);
});

for (const fault of ['create', 'tamper', 'pull-lost', 'disconnect', 'racing-writer', 'rollback-health', 'resume-lost', 'p1-lost', 'config-drift']) {
  test(`unknown without unsafe data restore on ${fault}`, async t => {
    const f = fixture(t, fault); const result = await f.execute(); assert.equal(result.phase, 'unknown');
    if (fault !== 'rollback-health') assert(!f.history.includes('restore'));
    if (fault === 'resume-lost' || fault === 'p1-lost') {
      assert.equal(f.gate(), 'serving'); assert.equal(f.marker(), 'live');
    } else { assert.notEqual(f.gate(), 'serving'); assert.notEqual(f.state(), 'running'); }
  });
}
