#!/usr/bin/env node
/**
 * tools/mobile-e2e/run.mjs — P2 mobile/v2 e2e acceptance runner.
 *
 * Runs scripted scenarios against REAL processes:
 *   - real `dsh --profile web` with the dsh-mobile-bridge plugin (own patch;
 *     the P1 probe file is never modified);
 *   - real bridge TLS/WSS + loopback admin API;
 *   - stage 2: the REAL App protocol client from apps/mobile/src/protocol.
 *
 * Requires --tailnet-host <local Tailscale IP> or CETUS_TAILNET_HOST.
 * Admin/DSH owner stay loopback; phone/emulator must use system Tailscale.
 * Usage (PowerShell, from the repo root):
 *   node tools/mobile-e2e/run.mjs                       # all available scenarios
 *   node tools/mobile-e2e/run.mjs --only smoke          # stage-1 process smoke
 *   node tools/mobile-e2e/run.mjs --only basic,r2       # selected scenarios
 *   node tools/mobile-e2e/run.mjs --stage 1             # stage-1 only
 *   node tools/mobile-e2e/run.mjs --keep                # leave dsh running for debug
 *   node tools/mobile-e2e/run.mjs --list                # list scenario ids
 *
 * Ports: host A defaults to dsh 3999 / bridge 3780 / admin 3781; host B (R7)
 * defaults to 3998 / 3788 / 3789. Override with --port/--bridge-port/--admin-port
 * and --port2/--bridge-port2/--admin-port2. The runner refuses to start when a
 * configured port is already listening (the Lead bridge-probe also uses 3999).
 */
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { normalizeScenario, runE2E } from './lib/harness.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCENARIO_DIR = path.join(HERE, 'scenarios');
const argv = process.argv.slice(2);

function flagValue(name, fallback) {
  const index = argv.indexOf(name);
  if (index === -1) return fallback;
  const value = argv[index + 1];
  return value === undefined || value.startsWith('--') ? fallback : value;
}

function numberFlag(name, fallback) {
  const raw = flagValue(name, undefined);
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) throw new Error(name + ' expects a positive integer, got ' + raw);
  return value;
}

const OPTIONS = {
  tailnetHost: flagValue('--tailnet-host', process.env.CETUS_TAILNET_HOST),
  only: flagValue('--only', 'all'),
  stage: flagValue('--stage', 'all'),
  keep: argv.includes('--keep'),
  list: argv.includes('--list'),
  runId: flagValue('--run-id', undefined),
  port: numberFlag('--port', 3999),
  bridgePort: numberFlag('--bridge-port', 3780),
  adminPort: numberFlag('--admin-port', 3781),
  port2: numberFlag('--port2', 3998),
  bridgePort2: numberFlag('--bridge-port2', 3788),
  adminPort2: numberFlag('--admin-port2', 3789),
  scenarioTimeoutMs: numberFlag('--scenario-timeout', 240000),
  llmTimeoutMs: numberFlag('--llm-timeout', 300000),
  bootTimeoutMs: numberFlag('--boot-timeout', 120000),
  // timed tool-ask-user preset override is only needed for ask_user_question
  // scenarios; off by default so the patch stays minimal.
  timedAskUser: argv.includes('--timed-ask-user'),
  platform: flagValue('--platform', 'node-e2e'),
  appVersion: flagValue('--app-version', '0.1.0'),
};

async function loadScenarios() {
  const files = readdirSync(SCENARIO_DIR)
    .filter((file) => file.endsWith('.mjs'))
    .sort();
  const scenarios = [];
  for (const file of files) {
    const moduleValue = await import(pathToFileURL(path.join(SCENARIO_DIR, file)).href);
    scenarios.push(normalizeScenario(moduleValue, file));
  }
  return scenarios;
}

// Late TLS socket errors from closing sockets can surface as uncaught events
// after the owning connection is gone. The harness must not die before it has
// killed dsh and written result.json/evidence.log; every such error is recorded
// in result.json (reported honestly, never silently swallowed).
const processErrors = [];
process.on('uncaughtException', (error) => {
  processErrors.push({ kind: 'uncaughtException', message: String(error && error.message ? error.message : error), stack: String(error && error.stack ? error.stack : '').slice(0, 3000), at: new Date().toISOString() });
  console.error('[mobile-e2e] uncaughtException recorded (harness continues cleanup): ' + String(error && error.message ? error.message : error));
});
process.on('unhandledRejection', (reason) => {
  processErrors.push({ kind: 'unhandledRejection', message: String(reason && reason.message ? reason.message : reason), stack: String(reason && reason.stack ? reason.stack : '').slice(0, 3000), at: new Date().toISOString() });
  console.error('[mobile-e2e] unhandledRejection recorded (harness continues): ' + String(reason && reason.message ? reason.message : reason));
});

async function main() {
  const scenarios = await loadScenarios();
  if (OPTIONS.list) {
    console.log('scenarios (' + scenarios.length + '):');
    for (const def of scenarios) {
      const needs = [];
      if (def.needs.app) needs.push('app-client');
      if (def.needs.hosts > 1) needs.push('hosts=' + def.needs.hosts);
      if (def.needs.desktop) needs.push('desktop-owner');
      if (def.needs.llm) needs.push('real-llm');
      console.log('  ' + def.id.padEnd(10) + ' stage ' + def.stage + '  ' + def.name + (needs.length ? '  [' + needs.join(', ') + ']' : ''));
    }
    return;
  }
  await runE2E({ options: OPTIONS, scenarios, processErrors });
}

main().catch((error) => {
  console.error('mobile-e2e crashed:', error);
  process.exitCode = 1;
});
