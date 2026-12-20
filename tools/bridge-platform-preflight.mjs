#!/usr/bin/env node
// Preflight / post-check for switching the dsh-mobile bridge to platform v3.
//
// Catches the two failure modes that broke real deployments:
//   1) persistence handoff done over HMR (sessionPersistence lost, plugins stuck `pending`);
//   2) history-root artifacts the domain catalog rejects (e.g. `session.lock` lease files).
//
// Usage:
//   node tools/bridge-platform-preflight.mjs            # preflight using the web profile
//   node tools/bridge-platform-preflight.mjs --admin    # also query a running bridge /admin/debug
//   node tools/bridge-platform-preflight.mjs --profile /path/to/profile --admin
//
// Exit 0 = deployable (policy may still be pending console approval)
// Exit 1 = a hard blocker was found, do NOT restart into it
// Exit 2 = profile is not configured for v3 yet
import { createHash } from 'node:crypto';
import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import { existsSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Built module; absent before the first build, so the identity check is optional.
const physical = await import(new URL('../packages/dsh-mobile-bridge/lib/physical-domain.js', import.meta.url))
  .catch(() => null);
const bridgeVersion = await import(new URL('../packages/dsh-mobile-bridge/lib/host-version.js', import.meta.url))
  .catch(() => null);

const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const m = /^--([^=]+)(?:=(.*))?$/.exec(a);
  return m ? [m[1], m[2] ?? true] : [a, true];
}));

const profileDir = typeof args.profile === 'string'
  ? resolve(args.profile)
  : (process.env.DSH_PROFILE_DIR || join(process.env.HOME || '', '.dsh/profiles/web'));
const profilePatch = join(profileDir, 'cordis.patch.yml');

const problems = [];
const warnings = [];
const ok = (m) => console.log(`  \u2714 ${m}`);
const fail = (m) => { problems.push(m); console.log(`  \u2718 ${m}`); };
const warn = (m) => { warnings.push(m); console.log(`  \u26a0 ${m}`); };

function pick(text, re) { const m = re.exec(text); return m ? m[1] : undefined; }

const generation = /^session(?:\.v(3|4))?\.jsonl(?:\.zstd)?$/;

// ---- 1. read profile configuration -------------------------------------------------
console.log(`== profile: ${profilePatch}`);
if (!existsSync(profilePatch)) {
  console.log('  (no patch file)');
  process.exit(2);
}
const patch = await readFile(profilePatch, 'utf8');
const platformOrigin = pick(patch, /platformOrigin:\s*'([^']+)'/);
const platformId = pick(patch, /platformId:\s*'([^']+)'/);
const providerEnabled = /platformProviderEnabled:\s*true/.test(patch);
const historyRoot = pick(patch, /platformHistoryRoot:\s*'([^']+)'/);
const runtimeRoot = pick(patch, /runtimeRoot:\s*'([^']+)'/);
const providerRoot = pick(patch, /^\s*root:\s*'([^']+)'/m);
const stockDisabled = /id:\s*session-persistence-jsonl[\s\S]{0,160}?disabled:\s*true/.test(patch);

if (!platformOrigin || !platformId) {
  console.log('  profile has no platformOrigin/platformId; not a v3 profile.');
  process.exit(2);
}
ok(`platformOrigin = ${platformOrigin}`);
ok(`platformId     = ${platformId}`);

// ---- 2. origin must be a public HTTPS DNS origin and its keyset must match -----------
console.log('== origin trust');
try {
  const { parsePublicPlatformOrigin } = await import(
    new URL('../packages/mobile-protocol/lib/platform.js', import.meta.url).href);
  const parsed = parsePublicPlatformOrigin(platformOrigin);
  if (parsed !== platformOrigin) {
    fail(`platformOrigin "${platformOrigin}" is not a canonical public HTTPS DNS origin `
      + `(\\*.ts.net / Funnel / IP are rejected; use e.g. https://platform.example.com)`);
  } else ok('origin passes parsePublicPlatformOrigin');
} catch (error) {
  warn(`could not load protocol validator: ${error.message}`);
}
try {
  const res = await fetch(`${platformOrigin}/api/v1/trust/keys`, { redirect: 'error' });
  if (!res.ok) fail(`GET /api/v1/trust/keys -> HTTP ${res.status}`);
  else {
    const body = await res.json();
    const ks = body.keyset ?? body;
    if (ks?.issuer !== platformId) fail(`keyset issuer ${ks?.issuer ?? '(none)'} != configured platformId ${platformId}`);
    else ok('keyset issuer matches platformId');
    if (ks?.audience?.platformId && ks.audience.platformId !== platformId) fail(`keyset audience.platformId ${ks.audience.platformId} != ${platformId}`);
    else if (ks?.audience?.platformId) ok('keyset audience.platformId matches');
  }
} catch (error) {
  fail(`cannot reach ${platformOrigin}/api/v1/trust/keys: ${error.message}`);
}

// ---- 3. runtimeRoot must hold a compatible DSH + Cordis + JSONL backend --------------
console.log(`== runtimeRoot: ${runtimeRoot ?? '(unset)'}`);
if (!runtimeRoot || !isAbsolute(runtimeRoot)) {
  fail('runtimeRoot is missing or not absolute (provider: absolute runtimeRoot required)');
} else {
  try {
    const dsh = JSON.parse(await readFile(join(runtimeRoot, 'package.json'), 'utf8'));
    if (dsh.name !== '@deepseek-ai/dsh') fail(`runtimeRoot package is ${dsh.name}, expected @deepseek-ai/dsh`);
    else {
      const expected = bridgeVersion?.supportedDsh;
      if (typeof expected !== 'string' || dsh.version !== expected) {
        fail(`dsh version ${dsh.version} unsupported (Bridge requires ${expected ?? '(unknown)'})`);
      } else ok(`dsh ${dsh.version} matches Bridge supported version`);
    }
    const cordis = JSON.parse(await readFile(join(runtimeRoot, 'node_modules/@deepseek-ai/cordis/package.json'), 'utf8'));
    if (!/^4\./.test(cordis.version)) fail(`cordis ${cordis.version} unsupported (need 4.x)`);
    else ok(`cordis ${cordis.version}`);
    const backend = join(runtimeRoot, 'node_modules/@deepseek-ai/dsh-session-persistence-jsonl/package.json');
    if (!existsSync(backend)) fail('dsh-session-persistence-jsonl not found under runtimeRoot');
    else ok('session-persistence-jsonl backend present');
  } catch (error) {
    fail(`runtimeRoot unusable: ${error.message}`);
  }
}

// ---- 4. history root must be canonical and free of catalog-rejected artifacts --------
console.log(`== history root: ${historyRoot ?? '(unset)'}`);
if (!historyRoot || !isAbsolute(historyRoot)) {
  fail('platformHistoryRoot is missing or not absolute');
} else {
  try {
    const canon = await realpath(historyRoot);
    if (canon !== resolve(historyRoot)) fail(`history root is not canonical (realpath=${canon})`);
    else ok('history root canonical');
    let sessions = 0;
    const issues = [];
    for (const project of await readdir(canon, { withFileTypes: true })) {
      if (project.name === '.cetus-fixed-owner.v1') continue;
      if (!project.isDirectory()) { issues.push('unknown-project-entry'); continue; }
      for (const session of await readdir(join(canon, project.name), { withFileTypes: true })) {
        if (!session.isDirectory()) { issues.push('unknown-session-entry'); continue; }
        const sdir = join(canon, project.name, session.name);
        let logs = 0;
        for (const file of await readdir(sdir, { withFileTypes: true })) {
          const st = await lstat(join(sdir, file.name), { bigint: true });
          if (file.name === 'session.lock') {
            if (!file.isFile() || !st.isFile() || st.nlink !== 1n) issues.push('aliased-artifact(session.lock)');
            continue;
          }
          if (!generation.test(file.name) || !file.isFile()) { issues.push(`unsupported-artifact(${file.name})`); continue; }
          if (!st.isFile() || st.nlink !== 1n) { issues.push(`aliased-artifact(${file.name})`); continue; }
          if (st.size === 0n) issues.push(`empty-artifact(${file.name})`);
          logs++;
        }
        if (logs === 0) issues.push('no-artifact');
        sessions++;
      }
    }
    if (issues.length) fail(`catalog would block: ${[...new Set(issues)].join(', ')}`);
    else ok(`catalog scan clean (${sessions} session dirs)`);
  } catch (error) {
    fail(`history root unusable: ${error.message}`);
  }
}

// ---- 5. stale fixed-owner evidence for a different platform must be reset ------------
console.log('== platform domain evidence');
try {
  const root = await realpath(historyRoot);
  const marker = join(root, '.cetus-fixed-owner.v1');
  const anchor = join(dirname(root), `.cetus-domain-${createHash('sha256').update(basename(root)).digest('hex')}.sqlite`);
  const hasMarker = existsSync(marker), hasAnchor = existsSync(anchor);
  if (!hasMarker && !hasAnchor) ok('no prior fixed-owner claim (fresh domain)');
  else if (hasMarker !== hasAnchor) warn(`half-present domain evidence (marker=${hasMarker} anchor=${hasAnchor}); rename both aside before first claim`);
  else {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(anchor, { readOnly: true });
    const row = db.prepare('SELECT domain, claim, floor FROM owner').get();
    db.close();
    const claim = JSON.parse(row.claim);
    if (claim.platformId !== platformId) {
      warn(`existing claim is for platformId ${claim.platformId}, not ${platformId}; `
        + 'back up and rename .cetus-fixed-owner.v1 + .cetus-domain-*.sqlite before enabling (new platform identity)');
    } else if (physical && typeof physical.stableDomainId === 'function') {
      // platformId alone is not enough: the claim must also belong to this
      // physical history root. `st_dev` is a mount id and may move across
      // reboots, so accept the legacy identity only when inode + birthtime match.
      const st = statSync(root, { bigint: true });
      const identity = { dev: st.dev, ino: st.ino, birthtimeNs: st.birthtimeNs };
      if (row.domain === physical.stableDomainId(identity)) ok('existing claim matches this history root');
      else if (physical.legacyDomainMatches(row.domain, identity)) {
        ok('existing claim uses the pre-mount-stability identity; it is adopted on start');
      } else fail('existing claim domain belongs to a different physical history root; do not restart into this configuration');
    } else ok(`existing claim matches platformId (identity module missing; rebuild to check the domain)`);
  }
} catch (error) {
  warn(`domain evidence check skipped: ${error.message}`);
}

// ---- 6. persistence handoff must be intentional -------------------------------------
console.log('== persistence handoff');
if (providerEnabled) {
  if (stockDisabled) ok('stock session-persistence-jsonl disabled + provider enabled (ownership mode)');
  else warn('provider enabled but stock session-persistence-jsonl still active (coexistence mode): '
    + 'never disable the stock row via HMR; use a cold restart');
} else {
  ok('platformProviderEnabled is false (v2/local mode)');
}

// ---- 7. optional post-start diagnostics ---------------------------------------------
if (args.admin) {
  console.log('== live /admin/debug');
  try {
    const token = (await readFile(join(process.env.HOME || '', '.dsh/mobile-bridge/admin.token'), 'utf8')).trim();
    const res = await fetch('http://127.0.0.1:3781/admin/debug', { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) fail(`/admin/debug -> HTTP ${res.status}`);
    else {
      const body = await res.json();
      const p = body.platform ?? body;
      const sub = p.subConditions ?? {};
      console.log(`  reason=${p.reason ?? '?'} providerIdentity=${sub.providerIdentity} domain=${sub.domain} `
        + `catalogRevision=${p.catalogRevision} claim=${sub.claim} policy=${sub.policy} checkpoint=${sub.checkpoint}`);
      if (!sub.providerIdentity) fail('providerIdentity is false (provider not mounted / catalog blocked)');
      if (!sub.domain) fail('domain is false (fixed-owner domain missing)');
      if (p.catalogRevision === undefined) fail('catalogRevision is undefined (catalog not observed)');
      if (p.available) ok('/mobile/v3 is authorized and serving');
      else warn(`/mobile/v3 not authorized yet: reason=${p.reason} (approve the host in the platform /console if policy/claim/checkpoint are false)`);
    }
  } catch (error) {
    fail(`cannot query /admin/debug: ${error.message}`);
  }
}

console.log('');
if (problems.length) {
  console.log(`FAIL: ${problems.length} blocker(s). Do not restart into this configuration.`);
  for (const p of problems) console.log(` - ${p}`);
  process.exit(1);
}
console.log(warnings.length
  ? `PASS with ${warnings.length} warning(s).`
  : 'PASS: configuration is deployable.');
