import { readFileSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const digest = data => createHash('sha256').update(data).digest('hex');
const validHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const keys = ['run','owner','device','target','project','workspace','session','generation','task','command','request','message','turn','input','authorization','artifact'];
const stages = ['confirmed','accepted','running','disconnected','restored','completed','presented'];
const services = ['botReady','gatewayControlOnly','tailnetPinned','ownerVerified','deviceVerified','workspaceVerified','hostConditionalStop','hostInputProof','nativeBoundary','androidTransaction'];

// Offline evidence comparison only. Neither input is trusted to grant permission.
export function inspect(expected, observed, now = Date.now()) {
  const checks = {};
  const manifest = JSON.parse(readFileSync(resolve(expected.bridgeRoot, 'package.json'), 'utf8'));
  const entry = realpathSync(resolve(expected.bridgeRoot, 'lib/index.js'));
  const host = JSON.parse(readFileSync(resolve(expected.dshRoot, 'package.json'), 'utf8'));
  checks.host = host.version === '0.3.0-rc.3' && realpathSync(expected.dshRoot) === realpathSync(observed.dshRoot) && host.name === '@deepseek-ai/dsh' && host.version === manifest.engines.dsh && host.version === observed.runningVersion;
  const version = typeof observed.nodeVersion === 'string' && /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/.exec(observed.nodeVersion);
  const [, major, minor, patch] = version ? version.map(Number) : [];
  checks.node = major === 24 && (minor > 22 || minor === 22 && patch >= 3)
    || major === 26 && (minor > 13 || minor === 13 && patch >= 1) || major > 26;
  checks.bridge = manifest.name === '@dsh-mobile/bridge' && realpathSync(observed.loadedEntry) === entry && digest(readFileSync(entry)) === expected.entryHash && observed.loadedHash === expected.entryHash;
  for (const key of keys) checks[key] = validHash(expected[key]) && observed[key] === expected[key];
  for (const key of services) checks[key] = observed[key] === true;
  checks.lease = Number.isSafeInteger(observed.issued) && Number.isSafeInteger(observed.expires) && observed.issued <= now && now < observed.expires && observed.expires - observed.issued <= 25000;
  checks.timeline = Array.isArray(observed.events) && observed.events.length === stages.length && stages.every((stage, i) => {
    const event = observed.events[i];
    return event?.stage === stage && event.seq === i + 1 && event.run === expected.run && event.command === expected.command && event.turn === expected.turn;
  });
  checks.once = observed.submissions === 1 && observed.effects === 1 && observed.replays === 0;
  checks.stop = observed.oldStopRejected === true && observed.continuationUnaffected === true;
  checks.release = observed.descendantsExited === true && observed.handlesClosed === true;
  const blocked = Object.keys(checks).filter(key => !checks[key]);
  return { mode: 'read-only', verdict: blocked.length ? 'blocked' : 'consistent-for-review', authorized: false, checkedAt: now, checks, blocked,
    evidenceHash: digest(JSON.stringify(observed)), original: Object.fromEntries(keys.filter(key => checks[key]).map(key => [key, expected[key]])) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length === 3 && process.argv[2] === '--template') {
    const identity = Object.fromEntries(keys.map(key => [key, null]));
    const expected = { bridgeRoot: null, dshRoot: null, entryHash: null, ...identity };
    const observed = { dshRoot: null, runningVersion: null, nodeVersion: null, loadedEntry: null, loadedHash: null,
      ...identity, ...Object.fromEntries(services.map(key => [key, null])), issued: null, expires: null,
      events: stages.map((stage, i) => ({ stage, seq: i + 1, run: null, command: null, turn: null })),
      submissions: null, effects: null, replays: null, oldStopRejected: null, continuationUnaffected: null,
      descendantsExited: null, handlesClosed: null };
    console.log(JSON.stringify({ expected, observed }, null, 2));
  } else try {
    if (process.argv.length !== 5 || process.argv[2] !== '--read-only') throw Error();
    const report = inspect(...process.argv.slice(3).map(file => JSON.parse(readFileSync(file, 'utf8'))));
    console.log(JSON.stringify(report, null, 2));
    if (report.blocked.length) process.exitCode = 1;
  } catch {
    console.log(JSON.stringify({ mode: 'read-only', verdict: 'invalid-evidence', authorized: false }));
    process.exitCode = 2;
  }
}
