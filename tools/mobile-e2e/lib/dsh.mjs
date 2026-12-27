#!/usr/bin/env node
/**
 * Real-DSH process orchestration for the mobile e2e harness.
 *
 * Replicated from tools/bridge-probe/bridge-probe.mjs (P1 verified) with two
 * changes required by P2:
 *   - every port is a parameter (the harness also runs a second instance for R7);
 *   - all paths are explicit (per-run output dirs, per-host bridge data dirs).
 *
 * Windows specifics preserved: `taskkill /PID <pid> /T /F` kill-tree and TCP
 * port-release polling. Nothing here modifies the P1 probe.
 */
import { spawn, execFile } from 'node:child_process';
import { createWriteStream, existsSync, realpathSync, readFileSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { connect as netConnect } from 'node:net';
import { promisify } from 'node:util';
import { evidence, progress, redactText, sleep } from './evidence.mjs';
import { resolveTailnetHost } from './tailnet.mjs';
import { checkBridgeRuntime } from '../../bridge-probe/runtime.mjs';
import { supportedDsh } from '../../../packages/dsh-mobile-bridge/src/host-version.ts';

const execFileAsync = promisify(execFile);

// ---------------------------------------------------------------------------
// ports
// ---------------------------------------------------------------------------
export function isPortOpen(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const socket = netConnect({ port, host });
    let settled = false;
    const done = (open) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(750);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

export async function waitPortClosed(port, timeoutMs, host = '127.0.0.1') {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!(await isPortOpen(port, host))) return true;
    await sleep(200);
  }
  return !(await isPortOpen(port, host));
}

export async function waitPortOpen(port, timeoutMs, host = '127.0.0.1') {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isPortOpen(port, host)) return true;
    await sleep(200);
  }
  return isPortOpen(port, host);
}

/**
 * Preflight: refuse to start when any configured port is already taken.
 * The Lead's bridge-probe owns 3999/3780/3781 by default; an overlap means the
 * evidence would be unattributable, so this fails fast instead of interfering.
 */
export async function ensurePortsFree(ports, label) {
  const busy = [];
  const endpoints = ports.map((value) => typeof value === 'number' ? { port: value, host: '127.0.0.1' } : value);
  for (const { port, host } of endpoints) if (await isPortOpen(port, host)) busy.push(host + ':' + port);
  if (busy.length > 0) {
    const message =
      label +
      ': TCP port(s) already in use: ' +
      busy.join(', ') +
      '. Another bridge-probe/e2e instance may be running; pass --port/--bridge-port/--admin-port (and --port2/--bridge-port2/--admin-port2) to pick free ports, or wait for the other run to finish.';
    evidence('port preflight failed', { label, busy, all: ports });
    throw new Error(message);
  }
  progress('port preflight OK (' + label + '): ' + endpoints.map(({ host, port }) => host + ':' + port).join(', ') + ' free');
  return true;
}

// ---------------------------------------------------------------------------
// dsh binary / env
// ---------------------------------------------------------------------------
export function resolveDshBin() {
  if (process.env.DSH_BIN) return realpathSync(process.env.DSH_BIN);
  const candidates = [];
  if (process.env.APPDATA) candidates.push(path.join(process.env.APPDATA, 'npm', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'));
  candidates.push('C:/Users/nomit/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/lib/bin.js');
  for (const candidate of candidates) if (candidate && existsSync(candidate)) return candidate;
  throw new Error('cannot locate dsh lib/bin.js (set DSH_BIN)');
}

export function dshVersion(bin) {
  try {
    const entry = realpathSync(bin ?? resolveDshBin());
    const root = path.dirname(path.dirname(entry));
    if (entry !== path.join(root, 'lib', 'bin.js') || !statSync(entry).isFile()) return 'unknown';
    return checkBridgeRuntime(root);
  } catch {
    return 'unknown';
  }
}

export function buildChildEnv(extra = {}) {
  const env = Object.assign({}, process.env);
  // Do not inherit a parent DSH session's connection context. DSH_HOME is kept
  // on purpose: the temporary instance reuses the machine's credentials and
  // model config, exactly like the P1 probe (documented limitation).
  for (const key of ['DSH_WEB_URL', 'DSH_SESSION_ID', 'DSH_SHELL', 'DSH_PROFILE', 'DSH_PROFILE_DIR']) delete env[key];
  env.NO_COLOR = '1';
  return Object.assign(env, extra);
}

export async function killTree(pid) {
  if (!pid) return { skipped: true };
  try {
    const result = await execFileAsync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
    return { pid, ok: true, stdout: result.stdout.trim() };
  } catch (error) {
    return { pid, ok: false, stderr: String(error.message || error).trim() };
  }
}

// ---------------------------------------------------------------------------
// bridge profile patch
// ---------------------------------------------------------------------------
export function installedStandardPresetPath() {
  const dshRoot = path.dirname(path.dirname(resolveDshBin()));
  return path.join(dshRoot, 'node_modules', '@deepseek-ai', 'dsh-web-app', 'presets', 'standard.patch.yml');
}

/**
 * Shipped `standard` preset plus tool-ask-user mode: timed.
 * Only needed by ask_user_question scenarios (q1-* / S29 question fixtures); the
 * preset file is used verbatim except for that one config block.
 */
export function buildStandardPresetOverride() {
  const file = installedStandardPresetPath();
  if (!existsSync(file)) throw new Error('cannot locate shipped standard preset at ' + file);
  const lines = readFileSync(file, 'utf8').split('\n');
  const presetIdLine = lines.findIndex((line) => line.trim() === '- id: preset-standard');
  const configLine = lines.findIndex((line, index) => index > presetIdLine && line.trim() === 'config:');
  if (presetIdLine < 0 || configLine < 0) throw new Error('unexpected standard preset layout in ' + file);
  const configLines = lines.slice(configLine + 1).map((line) => (line.startsWith('    ') ? line.slice(4) : line));
  const askUserLine = configLines.findIndex((line) => line.startsWith('      - id: tool-ask-user'));
  if (askUserLine < 0) throw new Error('standard preset does not contain tool-ask-user');
  let insertLine = askUserLine + 1;
  while (insertLine < configLines.length && !configLines[insertLine].startsWith('      - id: ')) insertLine += 1;
  configLines.splice(insertLine, 0, '        config:', '          mode: timed', '          timeout: 30');
  return ['- id: preset-standard', '  config:', ...configLines].join('\n');
}

/**
 * Write the bridge plugin patch for one temporary dsh instance.
 * Exercise the same built entry as the packaged plugin.
 */
export function writePatchFile({ root, patchPath, bridgePort, adminPort, dataDir, hostName, tailnetHost, timedAskUser = false }) {
  const bridge = path.join(root, 'packages', 'dsh-mobile-bridge');
  const version = dshVersion();
  const manifest = JSON.parse(readFileSync(path.join(bridge, 'package.json'), 'utf8'));
  if (version !== supportedDsh || manifest.name !== '@dsh-mobile/bridge' || manifest.engines?.dsh !== supportedDsh) {
    throw new Error('Expected DSH ' + supportedDsh);
  }
  const entry = realpathSync(path.join(bridge, 'lib', 'index.js'));
  const bindHost = resolveTailnetHost(tailnetHost);
  const configLines = [
    '- insert:',
    '    - id: dsh-mobile-bridge',
    '      name: "' + entry.replace(/\\/g, '/') + '"',
    '      config:',
    '        host: "' + bindHost + '"',
    '        port: ' + bridgePort,
    '        adminHost: "127.0.0.1"',
    '        adminPort: ' + adminPort,
    '        hostName: "' + String(hostName).replace(/"/g, "'") + '"',
    '        dataDir: "' + dataDir.replace(/\\/g, '/') + '"',
    '        maxMessages: 50',
  ];
  const lines = configLines.slice();
  if (timedAskUser) {
    lines.push('', buildStandardPresetOverride(), '');
  } else {
    lines.push('');
  }
  const yaml = lines.join('\n');
  mkdirSync(path.dirname(patchPath), { recursive: true });
  writeFileSync(patchPath, yaml);
  evidence('bridge patch', { path: patchPath, timedAskUser, yaml: yaml.replace(/dataDir: "[^"]*"/, 'dataDir: "<run dir>"') });
  return yaml;
}

// ---------------------------------------------------------------------------
// dsh process
// ---------------------------------------------------------------------------
/**
 * The bridge can print its admin token URL before `dsh web:` when its async
 * startup is awaited by Cordis. Only accept a completed official startup line
 * for the configured web port; a partial stdout chunk can split the token.
 */
export function extractDshWebUrl(stdout, expectedPort) {
  const plain = stdout.replace(/\x1b\[[0-9;]*m/g, '');
  for (const match of plain.matchAll(/^dsh web:[ \t]+(https?:\/\/[^\s]+)[ \t]*\r?\n/gm)) {
    try {
      const url = new URL(match[1]);
      if (!url.searchParams.get('token')) continue;
      if (expectedPort !== undefined && Number(url.port || (url.protocol === 'https:' ? 443 : 80)) !== expectedPort) continue;
      return url.href;
    } catch {
      // A startup diagnostic is not an authenticated URL.
    }
  }
  return undefined;
}

export class DshProcess {
  constructor({ child, label, port, bridgePort, adminPort, outFile, errFile }) {
    this.child = child;
    this.pid = child.pid;
    this.label = label;
    this.port = port;
    this.bridgePort = bridgePort;
    this.adminPort = adminPort;
    this.outFile = outFile;
    this.errFile = errFile;
    this.stdout = '';
    this.stderr = '';
    this.tokenUrl = undefined;
    this.launchToken = undefined;
    this.httpBase = undefined;
    this.killed = false;
    this.outStream = undefined;
    this.errStream = undefined;
  }

  static async launch({ root, outDir, label, port, bridgePort, adminPort, patchPath, timeoutMs = 120000, env = {} }) {
    const dshBin = resolveDshBin();
    if (dshVersion(dshBin) !== supportedDsh) throw new Error('Expected DSH ' + supportedDsh);
    mkdirSync(outDir, { recursive: true });
    const outFile = path.join(outDir, 'dsh-' + label + '-stdout.log');
    const errFile = path.join(outDir, 'dsh-' + label + '-stderr.log');
    const child = spawn(
      process.execPath,
      [dshBin, '--profile', 'web', '--patch', patchPath, '--port', String(port), '--no-open'],
      { cwd: root, env: buildChildEnv(env), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
    );
    const instance = new DshProcess({ child, label, port, bridgePort, adminPort, outFile, errFile });
    instance.outStream = createWriteStream(outFile, { flags: 'w' });
    instance.errStream = createWriteStream(errFile, { flags: 'w' });
    const tokenUrl = await new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error(label + ': timed out after ' + timeoutMs + 'ms waiting for dsh web URL'));
      }, timeoutMs);
      child.stdout.on('data', (chunk) => {
        instance.stdout += chunk;
        instance.outStream.write(chunk);
        const webUrl = extractDshWebUrl(instance.stdout, port);
        if (webUrl !== undefined && !settled) {
          settled = true;
          clearTimeout(timer);
          resolve(webUrl);
        }
      });
      child.stderr.on('data', (chunk) => {
        instance.stderr += chunk;
        instance.errStream.write(chunk);
      });
      child.once('error', (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      });
      child.once('exit', (code, signal) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error(label + ': dsh exited before URL (code=' + code + ' signal=' + signal + ') stderr=' + instance.stderr.slice(-2000)));
      });
    });
    instance.tokenUrl = tokenUrl;
    instance.launchToken = new URL(tokenUrl).searchParams.get('token');
    instance.httpBase = new URL(tokenUrl).origin;
    progress('dsh[' + label + '] started pid=' + instance.pid + ' web=' + instance.httpBase + ' bridgePort=' + bridgePort + ' adminPort=' + adminPort + ' url=' + redactText(tokenUrl));
    return instance;
  }

  /** Kill this instance's whole tree and wait for its web port to be released. */
  async kill({ timeoutMs = 20000 } = {}) {
    if (this.killed) return { pid: this.pid, ok: true, alreadyKilled: true };
    this.killed = true;
    const result = await killTree(this.pid);
    try { this.outStream && this.outStream.end(); } catch { /* ignore */ }
    try { this.errStream && this.errStream.end(); } catch { /* ignore */ }
    const released = await waitPortClosed(this.port, timeoutMs);
    progress('dsh[' + this.label + '] killed ' + JSON.stringify(result) + ' webPortReleased=' + released);
    return Object.assign({}, result, { webPortReleased: released });
  }
}
