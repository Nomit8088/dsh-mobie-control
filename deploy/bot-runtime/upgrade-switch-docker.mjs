import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, posix } from 'node:path';
import { isDeepStrictEqual, promisify } from 'node:util';
import { isBotUpgradeReference } from '../../packages/mobile-protocol/lib/index.js';
import { connectorKeyFiles, CONNECTOR_KEY_VARS } from './connector-keys.mjs';

const service = 'bot-runtime';
const data = '/var/lib/cetus-bot';
const config = '/etc/cetus-bot';
const gate = '/run/cetus-upgrade';
const tool = '/opt/cetus-bot/deploy/bot-runtime/restore-point.mjs';
const run = promisify(execFile);

export function check(ok, code = 'upgrade/unverified') {
  if (!ok) throw Object.assign(new Error(code), { code });
}

export function atomicWrite(path, body) {
  const temp = `${path}.${randomBytes(12).toString('hex')}`;
  writeFileSync(temp, body, { flag: 'wx', mode: 0o644, flush: true });
  renameSync(temp, path);
  if (process.platform !== 'win32') {
    const fd = openSync(dirname(path), 'r');
    try { fsyncSync(fd); } finally { closeSync(fd); }
  }
}

async function docker(args, timeout = 60_000) {
  try {
    const { stdout } = await run('docker', args, { timeout, maxBuffer: 8 * 1024 * 1024, windowsHide: true });
    return stdout.trim();
  } catch (error) {
    // Never propagate CLI stderr, rendered Compose secrets or an ambiguous CLI timeout as a definite failure.
    check(false, Number.isInteger(error.code) && !error.killed ? 'upgrade/docker-failed' : 'upgrade/docker-unknown');
  }
}

function overlaps(a, b) {
  a = a.replaceAll('\\', '/'); b = b.replaceAll('\\', '/');
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`) || a === '/' || b === '/';
}

// Docker does not preserve Compose list order. Keep multiplicity, including multiple bindings for one target.
function sameEntries(expected, actual) {
  const keys = rows => rows.map(row => JSON.stringify(row)).sort();
  return isDeepStrictEqual(keys(expected), keys(actual));
}

const protectedPaths = [data, config, gate, '/var/run/cetus-upgrade', '/opt/cetus-bot', '/usr/local/bin/node'];

function safeTarget(target) {
  return typeof target === 'string' && posix.isAbsolute(target) && posix.normalize(target) === target
    && !target.endsWith('/') && !target.includes('\\') && !protectedPaths.some(path => overlaps(target, path));
}

// Service tmpfs goes only to HostConfig.Tmpfs. Long-form tmpfs is represented in
// HostConfig.Mounts (options) AND Mounts (effective destination and access).
function matchesTmpfs(effective, host) {
  const declared = (effective.tmpfs ?? []).map(spec => {
    const [target, ...options] = spec.split(':');
    return [target, options.join(':')];
  });
  const actual = Object.entries(host.Tmpfs ?? {});
  const short = ([target, options]) => {
    check(safeTarget(target) && typeof options === 'string', 'upgrade/compose-drift');
    // Keep option order: repeated or conflicting flags can have last-wins semantics.
    return [target, options.split(',').map(part => part.trim())];
  };
  const long = (target, readOnly = false, size = 0, mode = 0) => {
    check(safeTarget(target) && typeof readOnly === 'boolean' && /^\d+$/.test(String(size))
      && Number.isSafeInteger(Number(size)) && Number.isSafeInteger(mode) && mode >= 0, 'upgrade/compose-drift');
    return [target, readOnly, Number(size), mode];
  };
  const volumes = effective.volumes.filter(m => m.type === 'tmpfs').map(m => {
    check(!m.source && Object.keys(m.tmpfs ?? {}).every(k => ['size', 'mode'].includes(k)), 'upgrade/compose-drift');
    return long(m.target, m.read_only, m.tmpfs?.size, m.tmpfs?.mode);
  });
  const configured = (host.Mounts ?? []).filter(m => m.Type === 'tmpfs').map(m => {
    check(!m.Source && Object.keys(m.TmpfsOptions ?? {}).every(k => ['SizeBytes', 'Mode'].includes(k)), 'upgrade/compose-drift');
    return long(m.Target, m.ReadOnly, m.TmpfsOptions?.SizeBytes, m.TmpfsOptions?.Mode);
  });
  const targets = [...declared.map(([target]) => target), ...effective.volumes.map(m => m.target)];
  return new Set(targets).size === targets.length && sameEntries(declared.map(short), actual.map(short))
    && sameEntries(volumes, configured);
}

function matchesDeployment(effective, c, running) {
  // Mounts.Name and Source still identify the volume root when Docker exposes only a subdirectory.
  // Short-form root mounts may have no HostConfig.Mounts entry at all.
  for (const mount of c.HostConfig.Mounts ?? []) {
    if (mount.Target === data && (mount.Type !== 'volume' || (mount.VolumeOptions?.Subpath ?? '') !== '')) return false;
  }
  if (!matchesTmpfs(effective, c.HostConfig)) return false;
  const mounts = effective.volumes.map(m => [m.type, m.target, m.source ?? '', !m.read_only]);
  const live = c.Mounts.map(m => [m.Type, m.Destination, m.Type === 'volume' ? m.Name : m.Source, m.RW]);
  const ports = effective.ports.map(p => [`${p.target}/${p.protocol ?? 'tcp'}`, p.host_ip, String(p.published)]);
  // A Dockerfile EXPOSE with no host binding is represented by null in NetworkSettings.Ports.
  const published = bindings => Object.entries(bindings).flatMap(([key, entries]) =>
    (entries ?? []).map(b => [key, b.HostIp, b.HostPort]));
  return sameEntries(mounts, live) && sameEntries(ports, published(c.HostConfig.PortBindings))
    && (!running || sameEntries(ports, published(c.NetworkSettings.Ports)));
}

export function deployment(options, dispatch = docker, guard = action => action()) {
  // Check at dispatch, after any asynchronous inspect, model or writer checks.
  const command = (args, timeout) => guard(() => dispatch(args, timeout),
    ['stop', 'start', 'pull'].includes(args[0]) || (args[0] === 'compose' && args.includes('--force-recreate'))
      || (args[0] === 'run' && (args.includes('create') || args.includes('restore'))));
  const { project, composeFiles, stateDir, gateDir, restoreDir, allowedRepositories } = options;
  const directories = [stateDir, gateDir, restoreDir];
  check(/^[a-z0-9][a-z0-9_-]*$/.test(project ?? '') && Array.isArray(composeFiles) && composeFiles.length
    && [...composeFiles, ...directories].every(p => isAbsolute(p) && !p.includes(','))
    && (options.allowAbsent === undefined || (Array.isArray(options.allowAbsent)
      && options.allowAbsent.every(s => typeof s === 'string' && /^[a-z.-]+$/.test(s)))));
  const canonical = directories.map(p => realpathSync(p));
  check(canonical.every((dir, i) => !canonical.slice(i + 1).some(other => overlaps(dir, other))));
  const override = join(stateDir, 'docker-compose.upgrade.override.yml');
  const baseline = join(stateDir, 'compose.sha256');
  check(!composeFiles.includes(override));
  const files = () => existsSync(override) ? [...composeFiles, override] : composeFiles;
  const compose = (...args) => command(['compose', '-p', project, ...files().flatMap(p => ['-f', p]), ...args]);
  async function model() {
    const doc = JSON.parse(await compose('config', '--format', 'json'));
    const effective = doc.services[service];
    for (const mount of effective.volumes ?? []) {
      // Preflight, snapshot and restore all mount the entire named volume.
      if (mount.target === data) check(mount.type === 'volume' && (mount.volume?.subpath ?? '') === '', 'upgrade/compose-drift');
      if (mount.type === 'volume') mount.source = doc.volumes[mount.source].name;
    }
    return effective;
  }
  const inspect = async (type, id) => JSON.parse(await command([type, 'inspect', id]))[0];
  async function attempt(action, code) {
    try { return await action(); } catch (error) {
      if (error.code === 'upgrade/docker-failed') check(false, code);
      throw error;
    }
  }
  const ids = async () => (await command(['ps', '-aq', '--no-trunc', '--filter', `label=com.docker.compose.project=${project}`,
    '--filter', `label=com.docker.compose.service=${service}`])).split(/\s+/).filter(Boolean);
  let initial, volume, configDir, oldImage, configDigest, candidateId;

  function pinned(ref) {
    check(isBotUpgradeReference(ref) && allowedRepositories.includes(ref.split('@')[0]), 'upgrade/unpinned');
    return ref;
  }

  async function image(ref) {
    const info = await inspect('image', pinned(ref));
    check(info.RepoDigests?.includes(ref) && info.Config?.Labels?.['io.cetus.upgrade-gate'] === 'v1'
      && info.Config.User === '10001:10001' && isDeepStrictEqual(info.Config.Entrypoint, ['node', '/opt/cetus-bot/deploy/bot-runtime/entrypoint.mjs']));
    return info.Id;
  }

  async function writers(expectedId) {
    const running = (await command(['ps', '-q', '--no-trunc'])).split(/\s+/).filter(Boolean);
    if (expectedId) check(running.includes(expectedId));
    for (const id of running) {
      if (id === expectedId) continue;
      const mounts = JSON.parse(await command(['container', 'inspect', '--format', '{{json .Mounts}}', id]));
      check(!(mounts ?? []).some(m => m.RW && (m.Name === volume.Name || (m.Source && overlaps(m.Source, volume.Source)))), 'upgrade/other-writer');
    }
  }

  async function container(ref, state = 'running') {
    const list = await ids();
    check(list.length === 1 && /^[a-f0-9]{64}$/.test(list[0]));
    const c = await inspect('container', list[0]);
    const labels = c.Config.Labels;
    const host = c.HostConfig;
    const effective = await model();
    ref ??= pinned(c.Config.Image);
    // Compose's internal config-hash can change with CLI flags. Compare the resolved deployment itself.
    check(Object.entries(effective.environment).every(([key, value]) => value == null
      ? !c.Config.Env.some(v => v.startsWith(`${key}=`)) : c.Config.Env.includes(`${key}=${value}`))
      && isDeepStrictEqual(host.Dns ?? [], effective.dns ?? [])
      && matchesDeployment(effective, c, state === 'running'), 'upgrade/compose-drift');
    // Never let an image-only default or an ambiguous environment select an unobserved key.
    for (const name of CONNECTOR_KEY_VARS) {
      const selected = c.Config.Env.filter(entry => entry.startsWith(`${name}=`));
      check(selected.length <= 1 && (selected[0]?.slice(name.length + 1) || '') === (effective.environment[name] || ''), 'upgrade/compose-drift');
    }
    check(c.Id === list[0] && c.State.Status === state && c.Config.Image === ref && c.Image === await image(ref)
      && labels['com.docker.compose.project.config_files'] === files().join(',') && effective.image === ref
      && (effective.deploy?.replicas ?? 1) === 1 && (effective.scale ?? 1) === 1 && !effective.entrypoint
      && (!initial || isDeepStrictEqual(effective, { ...initial, image: ref }))
      && c.Config.User === '10001:10001' && host.ReadonlyRootfs && !host.Privileged && !host.CapAdd?.length
      && host.CapDrop?.some(v => v === 'ALL' || v === 'CAP_ALL') && host.SecurityOpt?.some(v => /^no-new-privileges[:=]true$/.test(v))
      && host.NetworkMode !== 'host' && c.Config.Env.includes(`BOT_UPGRADE_GATE_FILE=${gate}/gate`)
      && c.Config.Env.includes(`BOT_DATA_DIR=${data}`) && c.Config.Env.includes(`BOT_CONFIG_PATH=${config}/bots.json`));
    const mount = target => c.Mounts.find(m => m.Destination === target);
    const v = mount(data), cfg = mount(config), g = mount(gate);
    check(v?.Type === 'volume' && v.RW && v.Name && v.Source && cfg?.Type === 'bind' && !cfg.RW && !cfg.Source.includes(',')
      && g?.Type === 'bind' && !g.RW && g.Source === gateDir
      && (!volume || (v.Name === volume.Name && v.Source === volume.Source && cfg.Source === configDir))
      && c.Mounts.every(m => m === v || m === cfg || m === g || (safeTarget(m.Destination)
        && (m.Type === 'tmpfs' || (!m.RW && ['bind', 'volume'].includes(m.Type)))))
      && c.Mounts.every(m => !m.Source?.includes('docker.sock') && !m.Destination.includes('docker.sock')
        && (m.Type !== 'bind' || ![stateDir, restoreDir, '/etc/cetus-upgrade-agent'].some(dir => overlaps(m.Source, dir)))));
    const port = c.Config.Env.find(s => s.startsWith('BOT_LISTEN_PORT='))?.split('=')[1] ?? '8788';
    const bindings = state === 'running' ? c.NetworkSettings.Ports : host.PortBindings;
    const local = key => bindings[`${key}/tcp`];
    check(Object.values(bindings).every(entries => !entries || entries.every(e => e.HostIp === '127.0.0.1'))
      && local(17991)?.length === 1 && local(17991)[0].HostPort === '17991' && local(port)?.length === 1);
    initial ??= effective;
    volume ??= v;
    configDir ??= cfg.Source;
    oldImage ??= ref;
    await writers(state === 'running' ? c.Id : null);
    const digest = createHash('sha256').update(JSON.stringify({ project, composeFiles, service: { ...effective, image: null } })).digest('hex');
    if (!existsSync(baseline) && state === 'running' && !candidateId) atomicWrite(baseline, `${digest}\n`);
    check(readFileSync(baseline, 'utf8').trim() === digest, 'upgrade/compose-drift');
    return { id: c.Id, ref, healthPort: local(port)[0].HostPort };
  }

  async function stop(id) {
    // Docker's default timeout sends SIGKILL. Leave a stuck writer alone and require reconciliation.
    await command(['stop', '--timeout', '-1', id]);
    check((await inspect('container', id)).State.Status === 'exited');
    await writers(null);
  }

  async function stopCandidate(ref) {
    const list = await ids();
    check(list.length <= 1);
    if (list.length) {
      const c = await inspect('container', list[0]);
      check(c.Config.Image === ref || c.Config.Image === oldImage);
      if (c.State.Running || c.State.Restarting) {
        check(c.Id === candidateId);
        await stop(c.Id);
      }
      else check(['created', 'exited'].includes(c.State.Status));
    }
    await writers(null);
  }

  async function start(ref) {
    await writers(null);
    await guard(() => atomicWrite(override, `${JSON.stringify({ services: { [service]: { image: pinned(ref) } } })}\n`), true);
    check(isDeepStrictEqual(await model(), { ...initial, image: ref }));
    await attempt(() => compose('up', '--no-start', '--force-recreate', '--no-build', '--no-deps', '--pull', 'never', service), 'upgrade/start-failed');
    const created = await container(ref, 'created');
    candidateId = created.id;
    await attempt(() => command(['start', created.id]), 'upgrade/start-failed');
    return created;
  }

  function snapshotKeys(args) {
    const keys = connectorKeyFiles(initial.environment);
    // The helper only needs the individual key files that the existing read-only config bind supplies.
    for (const [index, { name, path }] of keys.entries()) {
      const file = posix.basename(path);
      check(path === `${config}/${file}` && /^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(file) && file !== 'bots.json', 'upgrade/config-drift');
      const source = join(configDir, file);
      const stat = lstatSync(source, { throwIfNoEntry: false });
      check(stat?.isFile() && stat.nlink === 1, 'upgrade/config-drift');
      const target = `${config}/.restore-key-${index}`;
      args.push('--mount', `type=bind,source=${source},target=${target},readonly`, '--env', `${name}=${target}`);
    }
    return keys.length;
  }

  async function snapshot(action, dir, version) {
    const cfg = `${config}/bots.json`;
    const point = posix.join('/points', dir);
    const preflight = action === 'preflight';
    const args = ['run', '--rm', '--pull', 'never', '--network', 'none', '--read-only', '--user', '10001:10001',
      '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true', '--entrypoint', 'node',
      '--mount', `type=bind,source=${join(configDir, 'bots.json')},target=${cfg},readonly`,
      '--mount', `type=bind,source=${restoreDir},target=/points${action === 'create' || preflight ? '' : ',readonly'}`];
    const keyCount = action === 'verify' ? 0 : snapshotKeys(args);
    if (preflight || action === 'check') {
      if (preflight) args.push('--mount', `type=volume,source=${volume.Name},target=${data},readonly,volume-nocopy`);
      const script = `import fs from 'node:fs'; import { createHash } from 'node:crypto'; import * as tool from '${tool}';
        if (${preflight}) {
          fs.accessSync('/points', fs.constants.W_OK);
          const absent = ${JSON.stringify(options.allowAbsent ?? [])};
          if (absent.some(n => n === 'ledger.sqlite' || !tool.REQUIRED_COMPONENTS.includes(n))) process.exit(1);
          for (const name of tool.REQUIRED_COMPONENTS) {
            const entry = fs.lstatSync('${data}/' + name, { throwIfNoEntry: false });
            if (!entry ? !absent.includes(name) : name.endsWith('.sqlite') ? !entry.isFile() : !entry.isDirectory()) process.exit(1);
          }
        }
        const bytes = fs.readFileSync('${cfg}');
        const digest = createHash('sha256').update(bytes);
        if (${keyCount}) {
          const keys = tool.externalCredentialFacts?.('${data}');
          if (keys?.length !== ${keyCount}) process.exit(1);
          digest.update(JSON.stringify(keys));
        }
        console.log(JSON.stringify({nodeId:JSON.parse(bytes).nodeId, digest:digest.digest('hex'),
          version:JSON.parse(fs.readFileSync('/opt/cetus-bot/packages/bot-runtime/package.json')).version,
          ready:['createBotRestorePoint','verifyBotRestorePoint','restoreBotRestorePoint'].every(k=>typeof tool[k]==='function')}))`;
      const info = JSON.parse(await command([...args, oldImage, '--input-type=module', '-e', script]));
      check(info.ready && info.nodeId === options.targetId && info.version === version);
      configDigest ??= info.digest;
      check(/^[a-f0-9]{64}$/.test(configDigest) && info.digest === configDigest, 'upgrade/config-drift');
      return;
    }
    await writers(null);
    if (action !== 'verify') args.push('--mount', `type=volume,source=${volume.Name},target=${data}`);
    args.push(oldImage, tool, action, action === 'create' ? '--output-dir' : '--restore-point', point);
    if (action !== 'verify') args.push('--data-dir', data, '--config', cfg, '--runtime-version', version);
    if (action === 'create' && options.allowAbsent?.length) args.push('--allow-absent', options.allowAbsent.join(','));
    return JSON.parse(await command(args, 1_800_000));
  }

  return { pinned, container, stop, stopCandidate, start, snapshot, image,
    pull: ref => attempt(() => command(['pull', pinned(ref)], 1_800_000), 'upgrade/pull-failed') };
}
