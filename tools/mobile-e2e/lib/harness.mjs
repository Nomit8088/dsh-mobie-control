#!/usr/bin/env node
/**
 * mobile-e2e harness: scenario registry, real-DSH host lifecycle, per-scenario
 * cleanup, result.json / evidence.log and exit-code semantics.
 *
 * Stage 1 (no protocol client dependency): process orchestration, admin helpers,
 * desktop owner client, port preflight/cleanup. Stage 2 scenarios import the
 * real App protocol client through lib/app.mjs and are SKIPped (never faked)
 * until that client is available.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import crypto from 'node:crypto';
import {
  initEvidence,
  progress,
  evidence,
  step,
  assertStep,
  getSteps,
  nowIso,
  sleep,
  sanitizeFixture,
  truncate,
  redactDeep,
  redactText,
} from './evidence.mjs';
import {
  DshProcess,
  writePatchFile,
  ensurePortsFree,
  waitPortClosed,
  resolveDshBin,
  dshVersion,
} from './dsh.mjs';
import { adminBase, adminGet, adminPost, adminInfo, adminPairNew, adminBindings, adminDebug, waitAdminReady, describePairingIssue } from './admin.mjs';
import { DesktopOwner } from './owner-desktop.mjs';
import { loadAppRuntime, createPhone, pairPhone, openProtocolConnection, createAppClientFor, createAppClientImplFor, closePhone, createMemoryStore } from './app.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, '..', '..', '..');
export const OUT_DIR = path.join(ROOT, '.tmp', 'mobile-e2e');
const WORKSPACE_DIR = path.join(OUT_DIR, 'workspace');
const REDUCER_FIXTURE_DIR = path.join(ROOT, 'tools', 'reducer-fixtures', 'real');

const PARENT_PORT_HINT =
  '3999/3780/3781 belong to the default instance and are sometimes used by the Lead bridge-probe; ' +
  'the second instance defaults to 3998/3788/3789 (--port2/--bridge-port2/--admin-port2).';

function hostConfig(options, index) {
  if (index === 0) {
    return { port: options.port, bridgePort: options.bridgePort, adminPort: options.adminPort };
  }
  if (index === 1) {
    return { port: options.port2, bridgePort: options.bridgePort2, adminPort: options.adminPort2 };
  }
  throw new Error('only two real DSH hosts are supported (R7)');
}

function withTimeout(promise, timeoutMs, label) {
  let timer;
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('timeout after ' + timeoutMs + 'ms: ' + label)), timeoutMs);
  });
  promise.catch(() => { /* swallow late rejection after timeout */ });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** Scenario modules export a default definition; validate + normalise. */
export function normalizeScenario(moduleValue, source) {
  const def = moduleValue && moduleValue.default ? moduleValue.default : moduleValue;
  if (!def || typeof def !== 'object') throw new Error('scenario module ' + source + ' has no default export');
  if (typeof def.id !== 'string' || def.id.length === 0) throw new Error('scenario ' + source + ' has no id');
  if (typeof def.run !== 'function') throw new Error('scenario ' + def.id + ' has no run()');
  const needs = Object.assign({ hosts: 1, desktop: false, app: false, llm: false }, def.needs || {});
  return Object.assign({ stage: 1, timeoutMs: undefined, name: def.id }, def, { needs, source });
}

export function selectScenarios(all, options) {
  const byId = new Map(all.map((def) => [def.id, def]));
  let selected = all;
  if (options.only && options.only !== 'all') {
    const requested = options.only.split(',').map((item) => item.trim()).filter(Boolean);
    const unknown = requested.filter((id) => !byId.has(id));
    if (unknown.length > 0) {
      throw new Error('unknown scenario id(s): ' + unknown.join(', ') + '. available: ' + all.map((def) => def.id).join(', '));
    }
    selected = requested.map((id) => byId.get(id));
  }
  if (options.stage && options.stage !== 'all') {
    selected = selected.filter((def) => String(def.stage) === String(options.stage));
  } else if (options.only === 'all') {
    // Default full matrix excludes opt-in capture scenarios (stage 3), which are
    // long and only fetched on demand (`--only r1-mid` / `--stage 3`).
    selected = selected.filter((def) => def.defaultRun !== false);
  }
  return selected;
}

function scenarioAvailability(def, appRuntime) {
  if (!def.needs.app) return { ok: true };
  if (appRuntime.status === 'missing') {
    return { ok: false, reason: 'SKIP(App protocol client not ready): ' + appRuntime.reason };
  }
  if (appRuntime.status === 'error') {
    return { ok: false, reason: 'FAIL(App protocol client broken): ' + appRuntime.reason, fatal: true };
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// host handle
// ---------------------------------------------------------------------------
class HostHandle {
  constructor(ctx, index, config, dir) {
    this.ctx = ctx;
    this.index = index;
    this.label = index === 0 ? 'host-a' : 'host-b';
    this.config = config;
    this.dir = dir;
    this.dsh = undefined;
    this.adminInfo = undefined;
    this.desktop = undefined;
    this.killed = false;
  }

  get adminBase() {
    return adminBase(this.config.adminPort);
  }

  get ports() {
    return { dsh: this.config.port, bridge: this.config.bridgePort, admin: this.config.adminPort };
  }

  async launch() {
    const ctx = this.ctx;
    const config = this.config;
    mkdirSync(this.dir, { recursive: true });
    const patchPath = path.join(this.dir, 'bridge.patch.yml');
    const dataDir = path.join(this.dir, 'bridge-data');
    mkdirSync(dataDir, { recursive: true });
    writePatchFile({
      root: ROOT,
      patchPath,
      bridgePort: config.bridgePort,
      adminPort: config.adminPort,
      dataDir,
      hostName: 'P2 E2E ' + this.label,
      timedAskUser: ctx.options.timedAskUser,
    });
    this.dsh = await DshProcess.launch({
      root: ROOT,
      outDir: this.dir,
      label: this.label,
      port: config.port,
      bridgePort: config.bridgePort,
      adminPort: config.adminPort,
      patchPath,
      timeoutMs: ctx.options.bootTimeoutMs,
    });
    this.killed = false;
    await waitAdminReady(this.adminBase, ctx.options.bootTimeoutMs, this.label + ' bridge admin');
    this.adminInfo = await adminInfo(this.adminBase);
    const info = this.adminInfo;
    assertStep(
      'host/' + this.label + '/admin-info',
      info && info.host && typeof info.host.hostId === 'string' && info.host.hostId.length > 0 && typeof info.tlsFp === 'string' && info.tlsFp.length > 20 && Array.isArray(info.caps) && info.caps.length > 0,
      this.label + ' admin/info: hostId=' + (info && info.host && info.host.hostId) + ' caps=' + (info && info.caps ? info.caps.length : '?') + ' wsUrl=' + (info && info.wsUrl),
    );
    assertStep(
      'host/' + this.label + '/ws-url',
      typeof info.wsUrl === 'string' && info.wsUrl.startsWith('wss://') && info.wsUrl.endsWith('/mobile/v1') && info.wsUrl.includes(':' + config.bridgePort),
      this.label + ' wsUrl points at bridge port ' + config.bridgePort + ': ' + info.wsUrl,
    );
    evidence(this.label + ' admin/info', {
      host: info.host,
      hostPubKey: info.hostPubKey,
      tlsFp: info.tlsFp,
      wsUrl: info.wsUrl,
      adminUrl: info.adminUrl,
      caps: info.caps,
      startedAt: info.startedAt,
    });
    return this;
  }

  /** Kill the dsh tree and verify the three owned ports are released. */
  async kill() {
    const result = { label: this.label, pid: this.dsh && this.dsh.pid };
    if (this.dsh !== undefined && !this.dsh.killed) {
      result.killed = await this.dsh.kill();
    }
    this.dsh = undefined;
    this.killed = true;
    result.portsClosed = {
      dsh: await waitPortClosed(this.config.port, 30000),
      bridge: await waitPortClosed(this.config.bridgePort, 15000),
      admin: await waitPortClosed(this.config.adminPort, 15000),
    };
    result.ok = Object.values(result.portsClosed).every(Boolean);
    return result;
  }

  /** DSH restart (R5): same ports/data dir, persisted bridge TLS + identity. */
  async relaunch() {
    progress('dsh[' + this.label + '] relaunching (R5 style restart)');
    const killResult = await this.kill();
    if (!killResult.ok) throw new Error(this.label + ': ports were not released before relaunch: ' + JSON.stringify(killResult.portsClosed));
    await sleep(500);
    return this.launch();
  }
}

// ---------------------------------------------------------------------------
// context
// ---------------------------------------------------------------------------
function createContext(options, runDir, appRuntime, fixtures) {
  const ctx = {
    options,
    runDir,
    workspaceDir: WORKSPACE_DIR,
    appRuntime,
    hosts: [],
    fixtures,
    primaryPhones: new Map(),
    desktops: new Map(),
    globalCleanups: [],
    scenarioCleanups: [],
    currentScenario: undefined,

    host(index = 0) {
      const host = this.hosts[index];
      if (!host) throw new Error('host ' + index + ' not launched for this run (scenario needs.hosts=' + (this.currentScenario && this.currentScenario.needs.hosts) + ')');
      return host;
    },

    async ensureHosts(count) {
      for (let index = 0; index < count; index += 1) {
        if (this.hosts[index] === undefined) {
          const config = hostConfig(options, index);
          const dir = path.join(runDir, index === 0 ? 'host-a' : 'host-b');
          const host = new HostHandle(this, index, config, dir);
          evidence('launching temporary dsh host', { index, dir, config, dshBin: resolveDshBin(), dshVersion: dshVersion() });
          await host.launch();
          this.hosts[index] = host;
        } else if (this.hosts[index].dsh === undefined) {
          // A previous scenario intentionally killed the host (smoke / R5 style):
          // relaunch on the same ports + bridge data dir before the next scenario.
          progress('host ' + this.hosts[index].label + ' was killed by a previous scenario; relaunching');
          await this.hosts[index].launch();
        }
      }
    },

    adminJson(index, pathname, init) {
      const host = this.host(index);
      if (init === undefined) return adminGet(host.adminBase, pathname);
      return adminPost(host.adminBase, pathname, init);
    },

    adminPost(index, pathname, body) {
      return adminPost(this.host(index).adminBase, pathname, body);
    },

    adminBindings(index) {
      return adminBindings(this.host(index).adminBase);
    },

    adminDebug(index) {
      return adminDebug(this.host(index).adminBase);
    },

    async adminPairNew(index) {
      const issued = await adminPairNew(this.host(index).adminBase);
      evidence('admin /pair/new issued one-time pairing code', describePairingIssue(issued));
      return issued;
    },

    /** One cached fake phone (real App client) per host; paired on first use. */
    async primaryPhone(index = 0, label) {
      const key = String(index);
      if (this.primaryPhones.has(key)) return this.primaryPhones.get(key);
      const phone = await this.newPhone(index, label || 'phone-' + index);
      this.primaryPhones.set(key, phone);
      return phone;
    },

    /** A fresh fake phone (new device identity + fresh pairing claim). */
    async newPhone(index, label) {
      if (!this.appRuntime.available) throw new Error(this.appRuntime.reason);
      const phone = createPhone(this.appRuntime, label || 'phone');
      const pairResult = await pairPhone(this.appRuntime, phone, this.host(index).adminBase, {
        platform: options.platform,
        appVersion: options.appVersion,
      });
      phone.pairing = pairResult;
      this.globalCleanups.push(async () => closePhone(phone));
      return phone;
    },

    /** Desktop-equivalent official owner client for a host (R4 arbitration). */
    async ensureDesktop(index = 0) {
      const key = String(index);
      if (this.desktops.has(key)) return this.desktops.get(key);
      const host = this.host(index);
      const desktop = new DesktopOwner(host.dsh.httpBase, host.dsh.tokenUrl, 'desktop-' + host.label);
      await desktop.connect();
      this.desktops.set(key, desktop);
      this.globalCleanups.push(async () => desktop.close());
      return desktop;
    },

    /** Open a real App ProtocolConnection and register it for lifecycle cleanup. */
    openConnection(phone, hooks = {}) {
      const connection = openProtocolConnection(this.appRuntime, phone, hooks);
      this.scenarioCleanups.push(async () => {
        try { connection.close(); } catch { /* ignore */ }
      });
      return connection;
    },

    createAppClient(phone, events, extra = {}) {
      const client = createAppClientFor(this.appRuntime, phone, events, extra);
      this.scenarioCleanups.push(async () => {
        try { await client.disconnect({ stopReconnect: true }); } catch { /* ignore */ }
      });
      return client;
    },

    /** AppClientImpl (same real client, additive helpers hostInfo/createSession/rpc). */
    createAppClientImpl(phone, events, extra = {}) {
      const client = createAppClientImplFor(this.appRuntime, phone, events, extra);
      this.scenarioCleanups.push(async () => {
        try { await client.disconnect({ stopReconnect: true }); } catch { /* ignore */ }
      });
      return client;
    },

    memoryStore() {
      return createMemoryStore();
    },

    onScenarioCleanup(fn) {
      this.scenarioCleanups.push(fn);
    },

    beginScenario(def) {
      this.currentScenario = def;
      this.scenarioCleanups = [];
    },

    async endScenario() {
      const cleanups = this.scenarioCleanups.splice(0).reverse();
      for (const cleanup of cleanups) {
        try { await cleanup(); } catch (error) { progress('scenario cleanup warning: ' + String(error && error.message ? error.message : error)); }
      }
      this.currentScenario = undefined;
    },

    async runGlobalCleanups() {
      const cleanups = this.globalCleanups.splice(0).reverse();
      for (const cleanup of cleanups) {
        try { await cleanup(); } catch (error) { progress('global cleanup warning: ' + String(error && error.message ? error.message : error)); }
      }
    },

    /**
     * Write a real-event fixture for the S29 reducer cross-check
     * (tools/reducer-fixtures/real/, schema agreed with reducer-dev).
     */
    writeReducerFixture({ file, scenarioId, sessionId, steps, expect, notes }) {
      if (!/^[a-z0-9][a-z0-9._-]*\.json$/i.test(file)) throw new Error('invalid fixture filename: ' + file);
      mkdirSync(REDUCER_FIXTURE_DIR, { recursive: true });
      const payload = {
        schema: 'dsh-mobile/reducer-fixture@1',
        scenario: scenarioId,
        sessionId,
        capturedAt: nowIso(),
        source: { kind: 'mobile-e2e', notes: notes || 'captured by tools/mobile-e2e from a real dsh + bridge session' },
        steps: sanitizeFixture(steps),
        expect: sanitizeFixture(expect || {}),
      };
      const json = JSON.stringify(payload, null, 2);
      const fileContent = json + '\n';
      const fullPath = path.join(REDUCER_FIXTURE_DIR, file);
      writeFileSync(fullPath, fileContent);
      const record = {
        file: path.relative(ROOT, fullPath).replace(/\\/g, '/'),
        // Hashes cover the exact on-disk file bytes (including the trailing
        // newline) so Get-FileHash / sha256sum agree with this record.
        bytes: Buffer.byteLength(fileContent),
        sha256: crypto.createHash('sha256').update(fileContent).digest('hex'),
        scenario: scenarioId,
        steps: steps.length,
      };
      this.fixtures.push(record);
      evidence('reducer fixture written', record);
      return fullPath;
    },

    sleep,
    progress,
    evidence,
    step,
    assertStep,
    truncate,
  };
  return ctx;
}

// ---------------------------------------------------------------------------
// main runner
// ---------------------------------------------------------------------------
export async function runE2E({ options, scenarios, processErrors = [] }) {
  const runId = options.runId || nowIso().replace(/[:.]/g, '-');
  const runDir = path.join(OUT_DIR, runId);
  mkdirSync(runDir, { recursive: true });
  mkdirSync(WORKSPACE_DIR, { recursive: true });
  initEvidence({
    evidencePath: path.join(OUT_DIR, 'evidence.log'),
    progressPath: path.join(OUT_DIR, 'progress.log'),
  });
  const fixtures = [];
  const result = {
    schema: 'dsh-mobile/mobile-e2e@1',
    runId,
    startedAt: nowIso(),
    finishedAt: null,
    options: redactDeep(options),
    environment: {
      platform: process.platform,
      node: process.version,
      dshBin: resolveDshBin(),
      dshVersion: dshVersion(),
      workspace: WORKSPACE_DIR,
      outDir: OUT_DIR,
      runDir,
    },
    appClient: null,
    scenarios: [],
    steps: null,
    cleanup: null,
    fixtures,
    fatal: null,
    processErrors,
    ok: false,
  };
  progress('mobile-e2e run ' + runId + ' starting: ' + JSON.stringify({ port: options.port, bridgePort: options.bridgePort, adminPort: options.adminPort, port2: options.port2, bridgePort2: options.bridgePort2, adminPort2: options.adminPort2, only: options.only, stage: options.stage, keep: options.keep }));
  evidence('run options', result.options);
  evidence('environment', result.environment);

  const appRuntime = await loadAppRuntime();
  result.appClient = { status: appRuntime.status, available: appRuntime.available, reason: appRuntime.reason, files: appRuntime.files };
  evidence('App protocol client runtime probe', result.appClient);
  progress('App protocol client: ' + appRuntime.status + ' (' + appRuntime.reason + ')');

  const ctx = createContext(options, runDir, appRuntime, fixtures);
  const scenarioEntries = [];
  let selected = [];
  let fatalError;
  try {
    selected = selectScenarios(scenarios, options);
    // Skip unavailable app scenarios instead of provisioning hosts for them.
    const runnable = selected.filter((def) => scenarioAvailability(def, appRuntime).ok);
    const neededHosts = runnable.reduce((max, def) => Math.max(max, def.needs.hosts === undefined ? 1 : def.needs.hosts), 0);
    if (neededHosts > 0) {
      const ports = [];
      for (let index = 0; index < neededHosts; index += 1) {
        const config = hostConfig(options, index);
        ports.push(config.port, config.bridgePort, config.adminPort);
      }
      await ensurePortsFree(ports, 'e2e host ports');
      evidence('ports confirmed free before launch', { ports, hint: PARENT_PORT_HINT });
    }

    for (const def of selected) {
      const availability = scenarioAvailability(def, appRuntime);
      const entry = {
        id: def.id,
        name: def.name,
        stage: def.stage,
        status: 'pending',
        startedAt: nowIso(),
        finishedAt: null,
        detail: null,
        error: null,
        skipReason: null,
      };
      if (!availability.ok) {
        entry.status = availability.fatal ? 'fail' : 'skip';
        entry.skipReason = availability.reason;
        if (availability.fatal) entry.error = availability.reason;
        entry.finishedAt = nowIso();
        scenarioEntries.push(entry);
        progress('=== scenario ' + def.id + ' ' + entry.status.toUpperCase() + ': ' + availability.reason + ' ===');
        continue;
      }
      try {
        if (def.needs.hosts > 0) await ctx.ensureHosts(def.needs.hosts);
      } catch (error) {
        entry.status = 'fail';
        entry.error = truncate(String(error && error.stack ? error.stack : error), 8000);
        entry.finishedAt = nowIso();
        scenarioEntries.push(entry);
        progress('=== scenario ' + def.id + ' FAIL (host provisioning): ' + String(error && error.message ? error.message : error) + ' ===');
        continue;
      }
      progress('=== scenario ' + def.id + ' start ===');
      ctx.beginScenario(def);
      const timeoutMs = def.timeoutMs || (def.needs.llm ? options.llmTimeoutMs : options.scenarioTimeoutMs);
      try {
        const work = Promise.resolve().then(() => def.run(ctx));
        const detail = await withTimeout(work, timeoutMs, 'scenario ' + def.id);
        entry.status = 'pass';
        entry.detail = sanitizeFixture(detail === undefined ? null : detail);
        progress('=== scenario ' + def.id + ' PASS ===');
      } catch (error) {
        entry.status = 'fail';
        entry.error = truncate(String(error && error.stack ? error.stack : error), 8000);
        progress('=== scenario ' + def.id + ' FAIL: ' + String(error && error.message ? error.message : error) + ' ===');
      } finally {
        await ctx.endScenario();
        entry.finishedAt = nowIso();
        scenarioEntries.push(entry);
      }
    }
  } catch (error) {
    fatalError = error;
    result.fatal = truncate(String(error && error.stack ? error.stack : error), 12000);
    progress('FATAL: ' + String(error && error.message ? error.message : error));
  } finally {
    await ctx.endScenario();
    await ctx.runGlobalCleanups();
    const cleanup = { keep: options.keep, hosts: [], ports: {}, ok: true };
    if (!options.keep) {
      for (const host of ctx.hosts) {
        try {
          const hostCleanup = await host.kill();
          cleanup.hosts.push(hostCleanup);
        } catch (error) {
          cleanup.hosts.push({ label: host.label, error: String(error && error.message ? error.message : error), ok: false });
          cleanup.ok = false;
        }
      }
      for (const host of ctx.hosts) {
        cleanup.ports[host.label] = {
          dsh: await waitPortClosed(host.config.port, 30000),
          bridge: await waitPortClosed(host.config.bridgePort, 15000),
          admin: await waitPortClosed(host.config.adminPort, 15000),
        };
        if (!Object.values(cleanup.ports[host.label]).every(Boolean)) cleanup.ok = false;
      }
      evidence('cleanup: ports released', cleanup.ports);
      if (!cleanup.ok) progress('cleanup WARNING: some ports/processes did not settle; see result.json');
      // Let late socket close/error events surface before the result snapshot.
      await sleep(500);
    } else {
      cleanup.hosts = ctx.hosts.map((host) => ({
        label: host.label,
        pid: host.dsh ? host.dsh.pid : null,
        web: host.dsh ? host.dsh.httpBase : null,
        admin: host.adminBase,
        bridgePort: host.config.bridgePort,
      }));
      cleanup.hints = 'kept running (--keep). Inspect, then kill with: taskkill /PID <pid> /T /F';
      progress('cleanup skipped (--keep); kept hosts: ' + JSON.stringify(cleanup.hosts));
    }
    result.cleanup = cleanup;
    result.steps = getSteps();
    result.scenarios = scenarioEntries;
    result.finishedAt = nowIso();
    result.fixtures = fixtures;
    const failed = scenarioEntries.filter((entry) => entry.status === 'fail').length;
    const skipped = scenarioEntries.filter((entry) => entry.status === 'skip').length;
    const passed = scenarioEntries.filter((entry) => entry.status === 'pass').length;
    result.summary = { total: scenarioEntries.length, passed, failed, skipped };
    result.stability = { processErrors: processErrors.length };
    result.ok = fatalError === undefined && failed === 0 && (options.keep || cleanup.ok);
    writeFileSync(path.join(OUT_DIR, 'result.json'), JSON.stringify(result, null, 2));
    console.log('');
    console.log('scenario matrix:');
    for (const entry of scenarioEntries) {
      const suffix = entry.error ? '  ' + String(entry.error).split('\n')[0] : entry.skipReason ? '  ' + entry.skipReason : '';
      console.log('  ' + entry.id + '  ' + String(entry.status).toUpperCase() + suffix);
    }
    console.log('');
    console.log('summary: passed=' + passed + ' failed=' + failed + ' skipped=' + skipped);
    console.log('app protocol client: ' + appRuntime.status + (appRuntime.status === 'ready' ? '' : ' (' + appRuntime.reason + ')'));
    console.log('cleanup: ' + (options.keep ? 'skipped (--keep)' : cleanup.ok ? 'ports released' : 'INCOMPLETE — see result.json'));
    if (processErrors.length > 0) {
      console.log('process errors recorded (late socket close events; see result.json.processErrors): ' + processErrors.length);
      for (const error of processErrors.slice(0, 3)) console.log('  ' + error.kind + ': ' + error.message);
    }
    console.log('evidence: ' + path.join(OUT_DIR, 'evidence.log'));
    console.log('result.json: ' + path.join(OUT_DIR, 'result.json'));
    if (fixtures.length > 0) {
      console.log('reducer fixtures:');
      for (const fixture of fixtures) console.log('  ' + fixture.file + '  (' + fixture.steps + ' steps, sha256=' + fixture.sha256.slice(0, 16) + '...)');
    }
    console.log('result: ' + (result.ok ? 'PASS' : 'FAIL'));
    if (!result.ok) process.exitCode = 1;
  }
  return result;
}
