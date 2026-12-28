import { closeSync, fstatSync, fsyncSync, lstatSync, openSync, readFileSync, readdirSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { BridgeError, isPersonalKey, personalHash, type PersonalIdentity } from '@dsh-mobile/protocol';
import { inspectPersonalIdentity } from '@dsh-mobile/protocol/personal-network';
import { PersonalStore } from '@dsh-mobile/protocol/personal-store';
import { PersonalVpn } from '@dsh-mobile/protocol/personal-vpn';
import { supportedDsh } from './host-version.ts';
import { stableDomainId } from './physical-domain.ts';
import type { ProviderReader } from './platform-provider.ts';
import { BridgeStore } from './store.ts';

type Profile = { home: string; dir: string; name: string; installAnchor: string; runtimeVersion?: string };
type Status = 'unused' | 'ready' | 'released';
const exists = (path: string) => !!lstatSync(path, { throwIfNoEntry: false });
function deny(): never { throw new BridgeError('permission/denied', 'personal domain transition unavailable'); }

function directory(path: string) {
  const st = lstatSync(path, { bigint: true });
  if (!isAbsolute(path) || !st.isDirectory() || !st.ino || realpathSync.native(path) !== path) deny();
  return st;
}

export function personalHistoryDigest({ home, name, dir }: Profile) {
  const root = join(home, 'sessions');
  return stableDomainId(directory(root), ['cetus/personal/history/v1', root, name, stableDomainId(directory(dir))]);
}

function profileOf(ctx: ProviderReader) {
  return ctx.get('profileContext') as Profile | undefined;
}

/** Never derive a writable home from the process environment, a remote request or a saved directory hint. */
function verified(ctx: ProviderReader, profile: Profile) {
  const { home, dir, name, installAnchor, runtimeVersion } = profile;
  if (!name || /[\\/]/.test(name) || name === '.' || name === '..' || name === 'node_modules' || dir !== join(home, 'profiles', name)
    || (runtimeVersion !== undefined && runtimeVersion !== supportedDsh) || !isAbsolute(installAnchor)
    || realpathSync.native(installAnchor) !== installAnchor || !Object.is(ctx.reflect?._getImpl('profileContext', true)?.value, profile)) deny();
  directory(home);
  directory(dir);
  const manifest = JSON.parse(readFileSync(installAnchor, 'utf8'));
  if (manifest.name !== '@deepseek-ai/dsh' || manifest.version !== supportedDsh) deny();
}

function read(file: string) {
  const st = lstatSync(file, { throwIfNoEntry: false });
  if (!st) return;
  if (realpathSync.native(file) !== file || !st.isFile() || st.nlink !== 1 || !st.size || st.size > 2048
    || (process.platform !== 'win32' && (st.uid !== process.geteuid!() || (st.mode & 0o077)))) deny();
  return readFileSync(file, 'utf8');
}

function createOnce(file: string, value: string) {
  const fd = openSync(file, 'wx', 0o600);
  try { writeFileSync(fd, value); fsyncSync(fd); } finally { closeSync(fd); }
  if (process.platform !== 'win32') {
    const dir = openSync(dirname(file), 'r');
    try { fsyncSync(dir); } finally { closeSync(dir); }
  }
  if (read(file) !== value) deny();
}

const lockPath = (home: string) => join(home, '.cetus-bridge-admission.lock');

/** Guard first enrollment too, when there may be no personal databases to lock yet. A torn guard blocks reuse. */
function lock(home: string) {
  const path = lockPath(home);
  try {
    const fd = openSync(path, 'wx', 0o600);
    const held = fstatSync(fd, { bigint: true });
    const check = () => {
      const current = lstatSync(path, { bigint: true });
      if (!current.isFile() || current.nlink !== 1n || current.dev !== held.dev || current.ino !== held.ino || realpathSync.native(path) !== path) deny();
    };
    return { check, [Symbol.dispose]() {
      try { check(); unlinkSync(path); } finally { closeSync(fd); }
    } };
  } catch { return deny(); }
}

function location(home: string, dataDir: string) {
  const personal = join(dataDir, 'personal');
  const pair = (name: string) => {
    const outside = join(home, `.cetus-personal-${name}.v1`), inside = join(personal, `${name}.v1`);
    const current = () => {
      const a = read(outside), b = read(inside);
      if (a !== b) deny();
      return a;
    };
    return { current, present: () => exists(outside) || exists(inside), save(value: string) {
      createOnce(outside, value);
      createOnce(inside, value);
      if (current() !== value) deny();
    } };
  };
  const standard = join(home, 'mobile-bridge');
  if (dataDir !== standard && exists(join(standard, 'personal'))) deny();
  const enrollment = pair('enrollment'), release = pair('release');
  const managed = join(home, '.cetus-managed-bridge.v1');
  const available = () => {
    if (exists(lockPath(home)) || exists(managed) || release.present()) deny();
  };
  return { home, standard, dataDir, personal, managed, enrollment, release, available };
}
type Location = ReturnType<typeof location>;

function registration(at: Location, domain: string, expected?: PersonalIdentity) {
  const storage = stableDomainId(directory(at.personal), [at.dataDir, stableDomainId(directory(at.dataDir))]);
  const saved = at.enrollment.current();
  // Reject another directory/profile before even examining its local identity.
  if (saved !== undefined) {
    const fields = JSON.parse(saved);
    if (!Array.isArray(fields) || fields[0] !== domain || fields[1] !== storage || fields.length !== 3 || !isPersonalKey(fields[2])) deny();
  }
  const { identity, ownerRef } = inspectPersonalIdentity(at.personal, 'workbench');
  if (expected && personalHash(expected) !== personalHash(identity)) deny();
  const value = JSON.stringify([domain, storage, personalHash([identity, ownerRef])]);
  if (saved !== undefined && saved !== value) deny();
  return { value, identity };
}

/** Read-only until explicit owner enable. Reserve only after the personal service has the exclusive store lock. */
export function personalReservation(profile: Profile, dataDir: string, domain: string) {
  const at = location(profile.home, dataDir);
  at.available();
  let enrolled = at.enrollment.current();
  if (enrolled) registration(at, domain);
  else if (exists(at.personal)) deny();
  const recheck = () => {
    at.available();
    if (at.enrollment.current() !== enrolled) deny();
  };
  return { recheck, reserve(identity: PersonalIdentity) {
    try {
      recheck();
      using guard = lock(at.home);
      const { value } = registration(at, domain, identity);
      if (at.release.present() || exists(at.managed) || at.enrollment.current() !== enrolled) deny();
      guard.check();
      if (!enrolled) at.enrollment.save(value);
      enrolled = value;
    } catch { deny(); }
  } };
}

/** Even half a release is a permanent stop for the personal writer, including offline administration. */
export function isPersonalRetired(ctx: ProviderReader, dataDir: string): boolean {
  try {
    const profile = profileOf(ctx);
    return profile?.home ? location(profile.home, dataDir).release.present() : exists(join(dataDir, 'personal', 'release.v1'));
  } catch { return true; }
}

function inspect(ctx: ProviderReader, dataDir: string, options: { managed?: boolean; guard?: ReturnType<typeof lock>; confirm?: () => void } = {}): Status {
  const profile = profileOf(ctx);
  if (!profile?.home) {
    if (exists(join(dataDir, 'personal'))) deny();
    return 'unused';
  }
  if (options.guard) options.guard.check();
  else if (exists(lockPath(profile.home))) deny();
  const at = location(profile.home, dataDir);
  if (!at.enrollment.present() && !at.release.present() && !exists(at.personal)) return 'unused';
  const released = at.release.current();
  if ((!released && options.managed) || (released && !isPersonalKey(released))) deny();
  verified(ctx, profile);
  const domain = personalHistoryDigest(profile);
  const enrolled = at.enrollment.current();
  if (!enrolled) deny();
  const { identity } = registration(at, domain);
  return PersonalStore.inspectReleased(at.personal, identity, ledger => {
    const snapshot = () => {
      if (profileOf(ctx) !== profile || personalHistoryDigest(profile) !== domain || at.enrollment.current() !== enrolled || registration(at, domain).value !== enrolled
        || read(join(at.personal, 'listener.json')) !== 'null') deny();
      const allowed = new Set(['listener.json', 'identity.json', 'routes.json', 'routes.json.witness', 'personal.sqlite',
        'personal-checkpoint.sqlite', 'enrollment.v1', 'release.v1']);
      if (readdirSync(at.personal).some(name => !allowed.has(name))) deny();
      const routes = PersonalVpn.inspect(at.personal, identity);
      if (!routes || routes.domain !== domain || routes.vpn !== null) deny();
      return personalHash(['cetus/personal/release/v1', enrolled, ledger, routes]);
    };
    const proof = snapshot();
    if (released !== undefined) {
      if (released !== proof) deny();
      return 'released';
    }
    if (!options.confirm) return 'ready';
    // Never interrupt a still-active listener merely because another process tried to release it.
    using guard = lock(at.home);
    options.confirm();
    verified(ctx, profile);
    if (snapshot() !== proof || at.release.present()) deny();
    guard.check();
    at.release.save(proof);
    return 'released';
  });
}

export async function personalTransitionStatus(ctx: ProviderReader, dataDir: string): Promise<Status | 'blocked'> {
  try { return inspect(ctx, dataDir); } catch { return 'blocked'; }
}

/** Platform configuration alone never releases a personal installation. No recovery, claim, listener or history access. */
export async function assertPersonalReleased(ctx: ProviderReader, dataDir: string): Promise<void> {
  try { inspect(ctx, dataDir, { managed: true }); } catch { deny(); }
}

export async function releasePersonalDomain(ctx: ProviderReader, dataDir: string, check: () => void): Promise<void> {
  try {
    check();
    if (inspect(ctx, dataDir, { confirm: check }) !== 'released') deny();
  } catch { deny(); }
}

export async function withManagedAdmission<T>(ctx: ProviderReader, dataDir: string, initialize: () => Promise<T>): Promise<T> {
  await assertPersonalReleased(ctx, dataDir);
  const profile = profileOf(ctx);
  // Legacy contexts lacking a local profile have no path to personal activation.
  if (!profile?.home || !profile.dir || !profile.installAnchor || !ctx.reflect) return initialize();
  const at = location(profile.home, dataDir);
  // A pre-existing default store or custom-storage hint already blocks a competing personal enrollment.
  if (exists(at.managed) || (dataDir === at.standard && exists(join(dataDir, 'bridge-state.json')))) return initialize();
  try { verified(ctx, profile); } catch { return deny(); }
  using guard = lock(profile.home);
  try { inspect(ctx, dataDir, { guard, managed: true }); } catch { return deny(); }
  const value = await initialize();
  guard.check();
  // Default storage is already inspected on every personal admission. Do not open or claim a managed history.
  if (value instanceof BridgeStore && dataDir !== at.standard && !exists(at.managed)) {
    const canonical = realpathSync.native(dataDir);
    const file = lstatSync(value.filePath);
    if (profileOf(ctx) !== profile || value.dataDir !== dataDir || !value.current.host?.hostId
      || value.filePath !== join(dataDir, 'bridge-state.json') || realpathSync.native(value.filePath) !== join(canonical, 'bridge-state.json')
      || !file.isFile() || file.nlink !== 1) deny();
    createOnce(at.managed, stableDomainId(directory(canonical), ['cetus/managed/storage/v1']));
  }
  return value;
}
