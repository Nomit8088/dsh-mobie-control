#!/usr/bin/env node
// Cold-restart deployment for the dsh-mobile bridge in platform v3 mode.
//
// Why this exists: changing persistence ownership (enable mobile-platform-provider,
// disable session-persistence-jsonl) over HMR races Cordis' concurrent create/remove
// and can strand sessionPersistence (workspace / session-controller / mobile-bridge
// go `pending`). The reliable switch is a cold restart after a passing preflight.
// This driver also refuses v2/stale-copy layouts and rebuilds lib so source and the
// runtime artifact cannot drift.
//
// Usage:
//   node tools/bridge-v3-deploy.mjs                 # validate only, no restart (default)
//   node tools/bridge-v3-deploy.mjs --yes           # build + cold restart + verify
//   node tools/bridge-v3-deploy.mjs --yes --no-build
//   node tools/bridge-v3-deploy.mjs --yes --log=/tmp/dsh-web.log --profile-name=web
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const profileDir = process.env.DSH_PROFILE_DIR || join(process.env.HOME || '', '.dsh/profiles/web');
const nodeBin = existsSync('/opt/homebrew/bin/node') ? '/opt/homebrew/bin/node' : process.execPath;
const dshBin = process.env.DSH_BIN || '/opt/homebrew/bin/dsh';
const logPath = typeof argsValue('log') === 'string' ? argsValue('log') : '/tmp/dsh-web.log';

function argsValue(name) {
  const hit = process.argv.slice(2).find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return undefined;
  return hit.includes('=') ? hit.slice(hit.indexOf('=') + 1) : true;
}
const has = (name) => process.argv.slice(2).includes(`--${name}`);

const problems = [];
const notes = [];
const ok = (m) => console.log(`  \u2714 ${m}`);
const fail = (m) => { problems.push(m); console.log(`  \u2718 ${m}`); };
const warn = (m) => { notes.push(m); console.log(`  \u26a0 ${m}`); };
const die = (m) => { console.error(`ABORT: ${m}`); process.exit(1); };

// ---- 1. refuse v2 / stale-copy layouts ---------------------------------------------
console.log(`== profile manifest: ${profileDir}`);
let manifest;
try { manifest = JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8')); }
catch (e) { die(`cannot read ${profileDir}/package.json: ${e.message}`); }

const dep = manifest.dependencies?.['@dsh-mobile/bridge'];
const bundles = manifest.dsh?.profile?.bundles ?? [];
if (!dep) fail('@dsh-mobile/bridge is not a profile dependency (install it first: `dsh plugin --profile web add <checkout>`)');
else if (!dep.startsWith('link:') && !dep.startsWith('file:')) {
  fail(`dependency is "${dep}" (a pinned/stale copy). This is how a v2-era hand-copied bridge sneaks back in; reinstall with ` +
    '`dsh plugin --profile web add "/Volumes/EXT-1TB/ agentPrograms/dsh-mobie-control/packages/dsh-mobile-bridge"`.');
} else ok(`dependency ${dep}`);
if (!bundles.includes('@dsh-mobile/bridge')) fail('@dsh-mobile/bridge is not selected in dsh.profile.bundles (its bundle patch would not apply)');
else ok('bundle is selected in dsh.profile.bundles');
try {
  const installed = realpathSync(join(profileDir, 'node_modules/@dsh-mobile/bridge'));
  const checkout = realpathSync(join(repoRoot, 'packages/dsh-mobile-bridge'));
  if (installed !== checkout) fail(`installed bridge resolves to ${installed}, not the checkout ${checkout}`);
  else ok('installed bridge resolves to the checkout (no stale copy)');
} catch (e) { fail(`node_modules/@dsh-mobile/bridge missing or broken: ${e.message}`); }

// ---- 2. profile must be v3, not v2 --------------------------------------------------
console.log('== v3 configuration');
const patchPath = join(profileDir, 'cordis.patch.yml');
const patch = existsSync(patchPath) ? readFileSync(patchPath, 'utf8') : '';
const pick = (re) => re.exec(patch)?.[1];
const origin = pick(/platformOrigin:\s*'([^']+)'/);
const platformId = pick(/platformId:\s*'([^']+)'/);
if (!origin || !platformId) fail('platformOrigin/platformId missing: this would deploy the retired v2 path');
else ok(`platform origin/id present (${origin})`);
if (!/platformProviderEnabled:\s*true/.test(patch)) fail('platformProviderEnabled is not true');
else ok('platformProviderEnabled: true');
if (!/platformHistoryRoot:\s*'([^']+)'/.test(patch)) fail('platformHistoryRoot missing');
else ok('platformHistoryRoot set');
if (!/runtimeRoot:\s*'([^']+)'/.test(patch)) fail('provider runtimeRoot missing');
else ok('provider runtimeRoot set');
if (!/id:\s*session-persistence-jsonl[\s\S]{0,160}?disabled:\s*true/.test(patch)) {
  fail('session-persistence-jsonl is not disabled (provider must own persistence in v3)');
} else ok('stock session-persistence-jsonl disabled');

// ---- 3. preflight (origin/issuer/runtime/history/catalog) ---------------------------
console.log('== preflight');
const pre = spawnSync(nodeBin, [join(repoRoot, 'tools/bridge-platform-preflight.mjs'), '--profile', profileDir], { stdio: 'inherit' });
if (pre.status !== 0) fail('preflight failed (see above); refusing to deploy');

if (problems.length) {
  console.error(`\nABORT: ${problems.length} blocker(s); nothing was changed.`);
  for (const p of problems) console.error(` - ${p}`);
  process.exit(1);
}

// ---- 4. build so runtime lib matches source -----------------------------------------
if (has('yes') && !has('no-build')) {
  console.log('== build:bridge');
  const build = spawnSync('pnpm', ['build:bridge'], { cwd: repoRoot, stdio: 'inherit' });
  if (build.status !== 0) die('pnpm build:bridge failed; not restarting');
}

// ---- 5. cold restart ---------------------------------------------------------------
const pidOf = () => {
  // macOS pgrep can miss detached PPID-1 processes; read ps directly.
  try {
    return execFileSync('ps', ['-Ao', 'pid=,command='], { encoding: 'utf8' }).split('\n')
      .map((line) => line.trim())
      .filter((line) => /\bdsh\b.*\bweb\b/.test(line) && !line.includes('bridge-v3-deploy'))
      .map((line) => Number(line.split(/\s+/)[0]))
      .filter((n) => Number.isInteger(n) && n > 0);
  } catch { return []; }
};
const waitGone = async (pid) => {
  for (let i = 0; i < 150; i++) {
    try { process.kill(pid, 0); } catch { return true; }
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
};

if (!has('yes')) {
  console.log('\nDRY RUN: validation passed. Re-run with --yes to build + cold restart.');
  console.log(`Restart plan: stop ${pidOf().join(',') || '(none)'} -> launch "${nodeBin} ${dshBin} web --no-open" -> log ${logPath}`);
  process.exit(0);
}

console.log('== cold restart');
for (const pid of pidOf()) {
  console.log(`  stopping PID ${pid}`);
  try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ }
  if (!(await waitGone(pid))) { console.log(`  forcing PID ${pid}`); try { process.kill(pid, 'SIGKILL'); } catch {} }
}
const out = openSync(logPath, 'a');
const child = spawn(nodeBin, [dshBin, 'web', '--no-open'], {
  cwd: process.env.HOME || '/', detached: true, stdio: ['ignore', out, out],
});
child.unref();
console.log(`  launched PID ${child.pid}; waiting for health`);

// ---- 6. post-start verification ----------------------------------------------------
const tokenPath = join(process.env.HOME || '', '.dsh/mobile-bridge/admin.token');
const health = async () => {
  try {
    const token = readFileSync(tokenPath, 'utf8').trim();
    const res = await fetch('http://127.0.0.1:3781/admin/debug', { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) return undefined;
    return await res.json();
  } catch { return undefined; }
};
let status;
const deadline = Date.now() + 60_000;
while (Date.now() < deadline) {
  status = await health();
  const p = status?.platform ?? status;
  if (p?.subConditions?.providerIdentity && p?.subConditions?.domain && p?.catalogRevision !== undefined) break;
  await new Promise((r) => setTimeout(r, 500));
}
const p = status?.platform ?? status;
if (!p || !p.subConditions?.providerIdentity) die(`post-start: providerIdentity not ready; see ${logPath}`);
if (!p.subConditions?.domain) die(`post-start: fixed-owner domain not ready; see ${logPath}`);
if (p.catalogRevision === undefined) die(`post-start: catalog not observed; see ${logPath}`);
ok(`providerIdentity=true domain=true catalogRevision=${p.catalogRevision}`);
if (p.available) { ok('/mobile/v3 is authorized and serving'); console.log('\nDEPLOYED: v3 is live.'); }
else {
  warn(`/mobile/v3 not authorized yet: reason=${p.reason} — approve the host in the platform /console (claim/policy/checkpoint)`);
  console.log('\nDEPLOYED: bridge is up; platform authorization still pending in /console.');
}
