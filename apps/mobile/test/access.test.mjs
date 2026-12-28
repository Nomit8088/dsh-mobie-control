import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { compileFunction } from "node:vm";
import ts from "typescript";
import { bootstrapTrust } from "@dsh-mobile/protocol";
import { trustBundleFor } from "../../../packages/dsh-mobile-bridge/test/trust-fixture.mjs";
import { createPlatformAccountClient } from "../src/agent/platform-account.ts";
import {
  PLATFORM_RETIREMENT_STORAGE_KEY as pendingKey, PLATFORM_TIME_STORAGE_KEY as timeKey,
  PLATFORM_TRUST_STORAGE_KEY as trustKey,
} from "../src/agent/platform-account-wire.ts";
import { platformEd25519Verify } from "../src/agent/platform-verify.ts";
import { platformLoginStorageKey } from "../src/contracts/platform-session.ts";
import { PLATFORM_SCOPE_RECORD_KEY as scopeKey } from "../src/store/platform-scope.ts";
import { ACCESS_KEY, inspectInstall } from "../src/agent/install-inspection.ts";
import { ACTIVE_KEY } from "../src/access/active.ts";
import { readAccess, prepareAccess, commitAccess, PlatformSetupError } from "../src/access/startup.ts";

const source = { origin: "https://platform.example.com", issuer: "example-a" };
const authority = { platformOrigin: source.origin, platformId: source.issuer };
const none = { schema: 1, kind: "none" };
const managed = { schema: 1, kind: "managed", ...source };
const raw = randomBytes(32);
const fingerprint = createHash("sha256").update(raw).digest("hex");
const identity = { deviceId: `d_${fingerprint.slice(0, 32)}`, publicKeyB64url: raw.toString("base64url") };
const loginKey = platformLoginStorageKey(identity.deviceId);
const login = { schemaVersion: 2, ...authority, deviceId: identity.deviceId, accountId: `acc_${"a".repeat(22)}`,
  deviceKeyFingerprint: fingerprint, loginSessionId: "old-login", rotation: 1,
  accessToken: randomBytes(32).toString("base64url"), refreshToken: randomBytes(32).toString("base64url"),
  accessExpiresAt: Date.now() + 60_000, absoluteExpiresAt: Date.now() + 3600_000 };
const scope = { schemaVersion: 1, accountId: login.accountId, hostId: `h_${"1".repeat(32)}`,
  registrationId: `reg_${"a".repeat(22)}`, bindingId: `b_${"2".repeat(32)}` };
const pending = { schemaVersion: 2, reason: "logout", scope, nextLoginSessionId: null, nextAccountId: null };
const bundle = trustBundleFor(source.issuer, randomBytes(32).toString("base64url"));
const trust = bootstrapTrust(bundle, { issuer: source.issuer, verify: platformEd25519Verify }).value;
const json = JSON.stringify;
const installed = { [loginKey]: json(login), [scopeKey]: json({ ...scope, ...authority }), [trustKey]: json({ ...authority, trust }),
  [timeKey]: json({ ...authority, schemaVersion: 1, lastTrustedNow: 123, consumedChallengeIds: [] }) };

function fixture(initial = null, preset = none) {
  let device = initial ? identity : null;
  const calls = [];
  const records = { ...initial };
  const store = {
    async get(key) { return records[key] ?? null; },
    async set(key, value) { calls.push(`write ${key}`); records[key] = value; },
    async delete(key) { calls.push(`delete ${key}`); delete records[key]; },
  };
  const crypto = {
    async getIdentity() { return device; },
    async ensureIdentity() { calls.push("ensure"); return device = identity; },
  };
  const native = {
    async inspectInstall(key) {
      assert.equal(key, pendingKey);
      return { state: device ? records[pendingKey] ? "retiring" : "managed" : "absent",
        ...(device && { identity: device }), records: { ...records } };
    },
    async readPlatformPreset() { return json(preset); },
    async probePlatformTrust(origin) { calls.push(`probe ${origin}`); return json(bundle); },
  };
  const client = createPlatformAccountClient({ crypto, store, origin: source.origin, platformId: source.issuer,
    transport: { kind: "android", origin: source.origin, authenticatedHttps: true, setGeneration() {},
      request() { calls.push("request"); throw new Error("offline"); } },
    onLoginRetired: () => { calls.push("retire login"); }, onScopeRetired: () => { calls.push("retire scope"); } });
  return { crypto, store, native, calls, records, client };
}

test("a fresh install stays offline even with a managed preset", async () => {
  for (const preset of [none, managed]) {
    const { native, calls } = fixture(null, preset);
    assert.deepEqual(await readAccess(native), { kind: "choose", hasPreset: preset.kind === "managed" });
    assert.deepEqual(calls, []);
  }
});

test("signed presets must be explicit, complete and canonical", async () => {
  for (const bad of [undefined, null, {}, { ...none, issuer: "" }, { ...managed, schema: 2 }, { ...managed, extra: true },
    ...["", " x", "x\nq", "a".repeat(513), undefined].map(issuer => ({ ...managed, issuer })),
    ...["http://127.0.0.1:7000", "https://EXAMPLE.com", "https://a.example.com:443", "https://a.example.com/path"].map(origin => ({ ...managed, origin }))]) {
    const { native, calls } = fixture(installed);
    native.readPlatformPreset = async () => json(bad);
    await assert.rejects(readAccess(native), /平台配置异常，已保留原数据/);
    assert.deepEqual(calls, []);
  }
  const { native } = fixture();
  native.readPlatformPreset = async () => '{"schema":1,"kind":"managed","kind":"none"}';
  await assert.rejects(readAccess(native), /平台配置异常，已保留原数据/);
});

test("verified old source wins without a preset, or with a different preset, and never leaks credentials", async () => {
  for (const preset of [none, managed, { ...managed, issuer: "replaced" }, { ...managed, origin: "https://other.example.com" }]) {
    const { native, crypto, calls, client, records, store } = fixture(installed, preset);
    const plan = await readAccess(native);
    assert.equal(plan.kind, "managed");
    assert.deepEqual(plan.source, source);
    assert.ok(!json(plan).includes(login.refreshToken));
    const device = await prepareAccess(plan, crypto, store);
    assert.deepEqual(calls, []);
    assert.equal((await client.init(device)).ok, true);
    assert.deepEqual(client.getSession(), login);
    assert.deepEqual(client.getScope(), scope);
    assert.deepEqual(calls, []);
    await commitAccess(plan, device, store);
    assert.deepEqual(calls, [`write ${ACCESS_KEY}`]);
    const saved = JSON.parse(records[ACCESS_KEY]);
    assert.equal(saved.activeId, saved.profile.profileId);
    assert.equal(saved.revision, 1);
    const restored = await readAccess(native);
    await commitAccess(restored, device, store);
    assert.deepEqual(calls, [`write ${ACCESS_KEY}`]);
    for (const [key, value] of Object.entries(installed)) assert.equal(records[key], value);
  }
});

test("corrupt or mixed old records cannot reach initialization, including logout recovery", async () => {
  for (const changes of [
    { [loginKey]: "{" }, { [loginKey]: json({ ...login, schemaVersion: 3 }) },
    { [loginKey]: json({ ...login, deviceKeyFingerprint: "0".repeat(64) }) },
    { [loginKey]: json({ ...login, platformOrigin: "http://127.0.0.1:8000" }) },
    { [`${loginKey}other`]: json(login) }, { [scopeKey]: json({ ...scope, ...authority, platformId: "other" }) },
    { [scopeKey]: json({ ...scope, ...authority, accountId: `acc_${"b".repeat(22)}` }) },
    { [trustKey]: json({ ...authority, trust: { ...trust, issuer: "other" } }) },
    { [timeKey]: json({ ...authority, schemaVersion: 2 }) }, { [pendingKey]: "{}" },
    { [pendingKey]: json(pending), [trustKey]: "broken" }, { [ACCESS_KEY]: json({ schema: 2 }) },
    { [pendingKey]: json({ ...pending, scope: { ...scope, platformId: "other" } }) },
    { [scopeKey]: json({ ...scope, ...authority, revision: "unexpected" }) },
    { [ACCESS_KEY]: json({ schema: 1, revision: 1, activeId: "missing" }) },
  ]) {
    const { native, calls, records } = fixture({ ...installed, ...changes }, managed);
    assert.equal((await inspectInstall(native)).state, "ambiguous");
    await assert.rejects(readAccess(native), /平台配置异常，已保留原数据/);
    assert.deepEqual(calls, []);
    assert.deepEqual(records, { ...installed, ...changes });
  }
});

test("partial or inaccessible installations never become a new install", async () => {
  for (const snapshot of [{ state: "absent", records: installed }, { state: "absent", identity }, { state: "absent", records: [] },
    { state: "managed", identity, records: {} }, { state: "managed", records: installed },
    { state: "managed", identity: { ...identity, publicKeyB64url: randomBytes(32).toString("base64url") }, records: installed },
    { state: "retiring", identity, records: installed }, { state: "ambiguous" }, { state: "future" }]) {
    const { native, calls } = fixture(null, managed);
    native.inspectInstall = async () => snapshot;
    await assert.rejects(readAccess(native), /已保留原数据/);
    assert.deepEqual(calls, []);
  }
  for (const inspect of [async () => { throw new Error("sensitive native failure"); }, async () => ({ state: "unavailable" }), undefined]) {
    const { native, calls } = fixture(null, managed);
    native.inspectInstall = inspect;
    await assert.rejects(readAccess(native), /暂时无法读取此设备身份/);
    assert.deepEqual(calls, []);
  }
});

test("Android cannot bypass inspection or generate replacement keys on login or registration", async () => {
  const f = fixture(installed);
  assert.equal((await f.client.init()).ok, false);
  assert.deepEqual(f.calls, []);
  const plan = await readAccess(f.native);
  const device = await prepareAccess(plan, f.crypto, f.store);
  assert.equal((await f.client.init(device)).ok, true);
  f.crypto.getIdentity = async () => null;
  assert.equal((await f.client.login({ username: "test", password: "test" })).error, "storage");
  assert.equal((await f.client.registerPhone()).error, "storage");
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.records, installed);
});

test("switch waits for an in-flight refresh commit and fences every subsequent credential mutation", async () => {
  const f = fixture(installed);
  assert.equal((await f.client.init(identity)).ok, true);
  f.crypto.randomBytes = async n => randomBytes(n);
  const next = { ...login, refreshToken: randomBytes(32).toString("base64url"), rotation: 2 };
  let reply;
  f.client.proven = async target => {
    await target.beforeDispatch();
    return new Promise(resolve => { reply = () => resolve({ ok: true, value: { status: 200, body: json({
      ...next, principal: { ...next, account: { accountId: login.accountId } },
    }) } }); });
  };
  const refresh = f.client.refresh();
  let prepared = false;
  const freeze = f.client.prepareAccessSwitch().then(ok => { prepared = ok; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(prepared, false);
  reply();
  assert.equal((await refresh).ok, true);
  await freeze;
  assert.equal(prepared, true);
  assert.equal(JSON.parse(f.records[loginKey]).refreshToken, next.refreshToken);
  assert.equal((await f.client.refresh()).ok, false);
  assert.equal((await f.client.logout({ offline: true })).ok, false);
  assert.equal((await f.client.login({ username: "x", password: "x" })).ok, false);
  assert.deepEqual(f.calls, [`write ${loginKey}`]);
});

test("a refresh lost after dispatch blocks switching, an unreachable challenge does not", async () => {
  for (const submitted of [true, false]) {
    const f = fixture(installed);
    assert.equal((await f.client.init(identity)).ok, true);
    f.crypto.randomBytes = async n => randomBytes(n);
    f.client.proven = async target => {
      if (submitted) await target.beforeDispatch();
      return { ok: false, error: "network", recoverable: true };
    };
    assert.equal((await f.client.refresh()).ok, false);
    assert.equal(await f.client.prepareAccessSwitch(), !submitted);
    assert.deepEqual(f.calls, []);
    assert.deepEqual(f.records, installed);
  }
});

test("a completed logout restores the original platform without reviving the login", async () => {
  const f = fixture({ [trustKey]: installed[trustKey], [timeKey]: installed[timeKey] });
  const plan = await readAccess(f.native);
  assert.deepEqual(plan.source, source);
  const device = await prepareAccess(plan, f.crypto, f.store);
  assert.equal((await f.client.init(device)).ok, true);
  assert.equal(f.client.getAuthorizedSession(), null);
  assert.equal(f.records[trustKey], installed[trustKey]);
  assert.equal(f.records[timeKey], installed[timeKey]);
  assert.equal(f.calls.some(call => call === "ensure" || call === "request" || call.startsWith("retire")), false);
});

test("a parked or personal profile never starts or retires a valid managed login", async () => {
  for (const activeId of [null, `workbench:${"1".repeat(32)}`]) {
    const original = { ...installed, [ACTIVE_KEY]: json({ schema: 1, activeId, revision: 7, intent: null }) };
    const f = fixture(original, { ...managed, issuer: "different" });
    const route = await readAccess(f.native);
    assert.equal(route.kind, activeId ? "personal" : "choose");
    assert.equal(route.hasManaged, true);
    await assert.rejects(readAccess(f.native, { kind: "preset" }));
    assert.equal((await f.client.init(identity)).ok, false);
    assert.deepEqual(f.calls, []);
    assert.deepEqual(f.records, original);
  }
});

test("staged logout cannot be bypassed with a personal profile or switch intent", async () => {
  const personal = `workbench:${"1".repeat(32)}`;
  for (const active of [{ activeId: personal, intent: null }, { activeId: "managed",
    intent: { fromId: "managed", toId: personal, expectedRevision: 5, phase: "freezing" } }]) {
    const original = { ...installed, [pendingKey]: json(pending), [ACTIVE_KEY]: json({ schema: 1, revision: 5, ...active }) };
    const f = fixture(original);
    await assert.rejects(readAccess(f.native), /已保留原数据/);
    assert.deepEqual(f.records, original);
    assert.deepEqual(f.calls, []);
  }
});

test("a pending switch cannot resurrect the old account after the new session is committed", async () => {
  const next = { ...login, accountId: `acc_${"b".repeat(22)}`, loginSessionId: "new-login" };
  const marker = { ...pending, reason: "switch", nextAccountId: next.accountId, nextLoginSessionId: next.loginSessionId };
  const f = fixture({ ...installed, [loginKey]: json(next), [pendingKey]: json(marker) });
  const plan = await readAccess(f.native);
  const device = await prepareAccess(plan, f.crypto, f.store);
  assert.equal((await f.client.init(device)).ok, true);
  assert.deepEqual(f.client.getAuthorizedSession(), next);
  assert.equal(f.client.getScope(), null);
  assert.equal(f.records[pendingKey], undefined);
  assert.equal(f.calls.filter(x => x === "retire scope").length, 1);
});

test("an unconfirmed account switch cannot revive the previous login or retire an unverified scope", async () => {
  const marker = { ...pending, reason: "switch", nextAccountId: `acc_${"b".repeat(22)}`, nextLoginSessionId: "new-login" };
  const records = { ...installed, [pendingKey]: json(marker) };
  const f = fixture(records, { ...managed, issuer: "replacement" });
  await assert.rejects(readAccess(f.native), /已保留原数据/);
  assert.equal((await f.client.init(identity)).ok, false);
  assert.equal(f.client.getAuthorizedSession(), null);
  assert.deepEqual(f.records, records);
  assert.deepEqual(f.calls, []);
});

test("a source or identity changed after inspection cannot trigger cleanup or key regeneration", async () => {
  for (const change of [f => { f.records[trustKey] = "broken"; }, f => { f.crypto.getIdentity = async () => null; },
    f => { f.records[loginKey] = json({ ...login, platformId: "other" }); }, f => { f.records[pendingKey] = "{}"; },
    f => { f.store.get = async key => { if (key === trustKey) throw new Error("locked"); return f.records[key] ?? null; }; }]) {
    const f = fixture({ ...installed, [pendingKey]: json(pending) });
    const plan = await readAccess(f.native);
    const device = await prepareAccess(plan, f.crypto, f.store);
    change(f);
    assert.equal((await f.client.init(device)).ok, false);
    assert.deepEqual(f.calls, []);
  }
});

test("valid interrupted logout and natural expiry follow the original retirement policy", async () => {
  for (const changes of [{ [pendingKey]: json(pending) }, { [loginKey]: json({ ...login, accessExpiresAt: 1, absoluteExpiresAt: 2 }) }]) {
    const f = fixture({ ...installed, ...changes });
    const plan = await readAccess(f.native);
    assert.equal(plan.kind, "managed");
    const device = await prepareAccess(plan, f.crypto, f.store);
    assert.deepEqual(f.calls, []);
    assert.equal((await f.client.init(device)).ok, true);
    assert.equal(f.client.getAuthorizedSession(), null);
    assert.equal(f.records[loginKey], undefined);
    assert.equal(f.records[pendingKey], undefined);
    assert.ok(f.calls.includes("retire scope"));
    assert.equal(f.records[trustKey], installed[trustKey]);
  }
});

test("U03 a crash during absolute expiry never orphans the old scope or leaves a login eligible for revival", async () => {
  const expired = json({ ...login, accessExpiresAt: 1, absoluteExpiresAt: 2 });
  for (const point of ["intent", "scope", "login", "cleared"]) {
    const f = fixture({ ...installed, [loginKey]: expired });
    const plan = await readAccess(f.native);
    const device = await prepareAccess(plan, f.crypto, f.store);
    let cut = false;
    for (const action of ["set", "delete"]) {
      const run = f.store[action];
      f.store[action] = async (key, value) => {
        if (cut) throw Error("interrupted");
        await run(key, value);
        const step = key === pendingKey ? (action === "set" ? "intent" : "cleared") :
          key === loginKey ? "login" : key === scopeKey ? "scope" : null;
        if (point === step) { cut = true; throw Error("interrupted"); }
      };
    }
    assert.equal((await f.client.init(device)).ok, false, point);
    assert.equal(cut, true);
    assert.equal(f.calls[0], `write ${pendingKey}`);
    assert.equal(f.client.getAuthorizedSession(), null);
    const restarted = fixture(f.records, { ...managed, issuer: "new-packaged-issuer" });
    const recovered = await readAccess(restarted.native);
    assert.equal(recovered.kind, "managed");
    assert.deepEqual(recovered.source, source);
    assert.equal((await restarted.client.init(await prepareAccess(recovered, restarted.crypto, restarted.store))).ok, true);
    assert.equal(restarted.client.getAuthorizedSession(), null);
    assert.equal(restarted.client.getScope(), null);
    for (const key of [loginKey, scopeKey, pendingKey]) assert.equal(restarted.records[key], undefined);
    for (const key of [timeKey, trustKey]) assert.equal(restarted.records[key], installed[key]);
    assert.ok(!restarted.calls.some(call => call === "ensure" || call === "request"));
  }
});

test("U03 old login as the sole source survives logout before access activation without creating a replacement device", async () => {
  for (const changes of [{ [pendingKey]: json(pending) }, { [loginKey]: json({ ...login, accessExpiresAt: 1, absoluteExpiresAt: 2 }) }]) {
    const f = fixture({ [scopeKey]: installed[scopeKey], [loginKey]: installed[loginKey], ...changes });
    const plan = await readAccess(f.native);
    assert.deepEqual(f.calls, []);
    const device = await prepareAccess(plan, f.crypto, f.store);
    assert.equal((await f.client.init(device)).ok, true);
    assert.equal(f.records[loginKey], undefined);
    const staged = JSON.parse(f.records[ACCESS_KEY]);
    assert.deepEqual(staged.profile.sourceRef, source);
    assert.equal(staged.activeId, null);
    assert.equal(staged.deviceId, identity.deviceId);
    assert.equal(staged.revision, 0);
    assert.equal(json(staged).includes(login.accessToken), false);
    const lost = fixture();
    Object.assign(lost.records, f.records);
    await assert.rejects(readAccess(lost.native), /已保留原数据/);
    assert.deepEqual(lost.calls, []);
    const next = fixture(f.records, { ...managed, issuer: "unrelated" });
    const restored = await readAccess(next.native);
    assert.deepEqual(restored.source, source);
    const existing = await prepareAccess(restored, next.crypto, next.store);
    assert.equal((await next.client.init(existing)).ok, true);
    await commitAccess(restored, existing, next.store);
    assert.equal(JSON.parse(next.records[ACCESS_KEY]).revision, 1);
    assert.equal(next.client.getSession(), null);
    assert.ok(!next.calls.includes("ensure"));
  }
});

test("U03 a stale legacy migration plan cannot create a key or stage an unverified source", async () => {
  for (const change of ["no-proof", "lost", "key", "origin", "trust", "index", "inactive", "profile"]) {
    const f = fixture({ [loginKey]: installed[loginKey] });
    const plan = await readAccess(f.native);
    assert.equal(plan.stageLegacySource, true);
    if (change === "no-proof") delete plan.identity;
    if (change === "lost") f.crypto.getIdentity = async () => null;
    if (change === "key") f.crypto.getIdentity = async () => ({ ...identity, publicKeyB64url: randomBytes(32).toString("base64url") });
    if (change === "origin") f.records[loginKey] = json({ ...login, platformOrigin: "https://other.example.com" });
    if (change === "trust") f.records[trustKey] = installed[trustKey];
    if (change === "index") f.records[ACCESS_KEY] = json(plan.index);
    if (change === "inactive") f.records[ACTIVE_KEY] = json({ schema: 1, revision: 1, activeId: null, intent: null });
    if (change === "profile") plan.index.profile.sourceRef = { ...source, issuer: "other" };
    const before = { ...f.records };
    await assert.rejects(prepareAccess(plan, f.crypto, f.store), undefined, change);
    assert.deepEqual(f.calls, [], change);
    assert.deepEqual(f.records, before, change);
  }
});

test("U03 duplicated keys in sealed records cannot disguise a conflicting origin, version or retirement decision", async () => {
  for (const [key, raw, prefix] of [[loginKey, installed[loginKey], '"platformOrigin":"https://elsewhere.example.org",'],
    [loginKey, installed[loginKey], '"platform\\u004frigin":"https://elsewhere.example.org",'],
    [scopeKey, installed[scopeKey], '"schemaVersion":2,'], [trustKey, installed[trustKey], '"platformId":"other",'],
    [timeKey, installed[timeKey], '"lastTrustedNow":999,'], [pendingKey, json(pending), '"reason":"switch",']]) {
    const original = { ...installed, [key]: `{${prefix}${raw.slice(1)}` };
    const f = fixture(original);
    await assert.rejects(readAccess(f.native), /已保留原数据/);
    assert.equal((await f.client.init(identity)).ok, false);
    assert.deepEqual(f.calls, []);
    assert.deepEqual(f.records, original);
  }
});

test("manual setup pins the signed issuer before any writes and resumes an interrupted choice", async () => {
  const f = fixture();
  const plan = await readAccess(f.native, { kind: "manual", ...source });
  assert.deepEqual(f.calls, [`probe ${source.origin}`]);
  const create = f.crypto.ensureIdentity;
  f.crypto.ensureIdentity = async () => { throw new Error("locked"); };
  await assert.rejects(prepareAccess(plan, f.crypto, f.store));
  const staged = JSON.parse(f.records[ACCESS_KEY]);
  assert.equal(staged.activeId, null);
  assert.equal(staged.revision, 0);
  const resumed = await readAccess(f.native);
  assert.deepEqual(resumed.source, source);
  const device = await prepareAccess(resumed, { ...f.crypto, ensureIdentity: create }, f.store);
  assert.deepEqual(JSON.parse(f.records[trustKey]), { ...authority, trust });
  const restarted = await readAccess(f.native);
  assert.equal((await f.client.init(device)).ok, true);
  assert.deepEqual(f.client.getTrust(), trust);
  await commitAccess(restarted, device, f.store);
  assert.equal(JSON.parse(f.records[ACCESS_KEY]).revision, 1);
  assert.deepEqual((await readAccess(f.native)).source, source);
  assert.equal(f.calls.filter(c => c === "ensure").length, 1);
});

test("a newer index or a failed secure-store read-back never becomes an active choice", async () => {
  const f = fixture(null, managed);
  const plan = await readAccess(f.native, { kind: "preset" });
  f.store.set = async () => {};
  await assert.rejects(prepareAccess(plan, f.crypto, f.store));
  assert.deepEqual(f.calls, []);
  const old = fixture(installed);
  const original = await readAccess(old.native);
  old.records[ACCESS_KEY] = json({ schema: 2, revision: 3 });
  await assert.rejects(commitAccess(original, identity, old.store));
  assert.deepEqual(old.calls, []);
});

test("no manual trust override, credential writes, or raw errors on malformed or stale input", async () => {
  const manual = { kind: "manual", ...source };
  for (const selection of [{ ...manual, issuer: "" }, { ...manual, origin: "http://localhost" }, { kind: "preset" }]) {
    const { native, calls } = fixture();
    await assert.rejects(readAccess(native, selection));
    assert.deepEqual(calls, []);
  }
  for (const preset of [managed, none]) {
    const f = fixture(installed, preset);
    await assert.rejects(readAccess(f.native, manual));
    assert.deepEqual(f.calls, []);
  }
  for (const probe of [async () => "{}", async () => { throw new Error("sensitive native failure"); },
    async () => json({ ...bundle, keyset: { ...bundle.keyset, signature: "Z".repeat(86) } }),
    async () => json(trustBundleFor("different", raw.toString("base64url")))]) {
    const f = fixture();
    f.native.probePlatformTrust = probe;
    await assert.rejects(readAccess(f.native, manual), /无法验证平台|平台暂不可用/);
    assert.deepEqual(f.calls, []);
  }
  const f = fixture();
  f.native.probePlatformTrust = async () => { f.native.inspectInstall = async () => ({ state: "unavailable" }); return json(bundle); };
  await assert.rejects(readAccess(f.native, manual), /暂时无法读取此设备身份/);
  assert.deepEqual(f.calls, []);
});

function screenFixture(props) {
  const source = readFileSync(new URL("../src/screens/AccessScreen.tsx", import.meta.url), "utf8");
  const load = compileFunction(ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022,
  } }).outputText, ["exports", "require"]);
  const state = [];
  let cursor = 0;
  const jsx = (type, props) => ({ type, props });
  const mocks = {
    jsx, jsxs: jsx, PlatformSetupError, Text: "text", TextInput: "input", View: "view", PlatformEntryPage: "page", ActionButton: "button",
    ChatDemoScreen: "demo", PersonalReleaseButton: "release", Keyboard: { dismiss() {} }, text: () => ({}), useCodexColors: () => ({}), useCodexFonts: () => ({}),
    metrics: { space: {}, radius: {} },
    useState(initial) { const i = cursor++; state[i] ??= initial; return [state[i], next => { state[i] = next; }]; },
    useRef(initial) { return state[cursor++] ??= { current: initial }; },
    useEffect() {},
  };
  const exports = {};
  load(exports, () => mocks);
  function render() {
    cursor = 0;
    return exports.AccessScreen(props);
  }
  function children(node) {
    if (Array.isArray(node)) return node.flatMap(children);
    return node?.props ? [node, ...children(node.props.children)] : [];
  }
  return { render, release: () => children(render()).find(n => n.type === "release"),
    field: label => children(render()).find(n => (n.props.label ?? n.props.accessibilityLabel) === label)?.props,
    alert: () => children(render()).find(n => n.props.accessibilityRole === "alert")?.props.children };
}

test("chooser keeps unavailable targets closed, routes demo and personal independently, and supports returning", () => {
  const props = { hasPreset: false, onManaged: () => assert.fail("unexpected managed startup") };
  const { render, field } = screenFixture(props);
  assert.ok(field("连接我的电脑").disabled);
  assert.ok(field("连接我的 Bot").disabled);
  field("体验离线演示").onPress();
  assert.equal(render().type, "demo");
  render().props.onBack();
  props.personalScreen = "personal";
  field("连接我的电脑").onPress();
  assert.equal(render().type, "personal");
  assert.equal(render().props.kind, "workbench");
  render().props.onBack();
  assert.equal(render().type, "page");
});

test("personal release entry stays off the original platform and its setup form", () => {
  const props = { hasPreset: false, personalScreen: "personal", onManaged: () => assert.fail("unexpected startup") };
  for (const hasPreset of [true, false]) {
    assert.ok(screenFixture({ ...props, hasPreset }).release());
    assert.equal(screenFixture({ ...props, hasPreset, hasManaged: true }).release(), undefined);
  }
  const page = screenFixture(props);
  page.field("登录已有平台").onPress();
  assert.equal(page.release(), undefined);
});

test("platform setup can be cancelled, and double taps start at most one request", async () => {
  const calls = [];
  let finish;
  const { field } = screenFixture({ hasPreset: false, onManaged: selection => {
    calls.push(selection);
    return new Promise(resolve => { finish = resolve; });
  } });
  field("登录已有平台").onPress();
  assert.ok(field("验证并继续").disabled);
  field("返回").onPress();
  assert.deepEqual(calls, []);
  field("登录已有平台").onPress();
  field("平台地址").onChangeText(source.origin);
  field("平台标识").onChangeText(source.issuer);
  const submit = field("验证并继续").onPress;
  const first = submit();
  submit();
  assert.deepEqual(calls, [{ kind: "manual", ...source }]);
  assert.ok(field("返回").disabled);
  finish();
  await first;
});

test("manual setup shows safe errors in place and a preset skips the form", async () => {
  const manual = screenFixture({ hasPreset: false, onManaged: async () => { throw new PlatformSetupError("平台暂不可用"); } });
  manual.field("登录已有平台").onPress();
  manual.field("平台地址").onChangeText(source.origin);
  manual.field("平台标识").onChangeText(source.issuer);
  await manual.field("验证并继续").onPress();
  assert.equal(manual.alert(), "平台暂不可用");
  assert.equal(manual.field("平台地址").value, source.origin);
  assert.equal(manual.field("返回").disabled, false);
  const calls = [];
  const preset = screenFixture({ hasPreset: true, onManaged: async selection => { calls.push(selection); } });
  await preset.field("登录已有平台").onPress();
  assert.deepEqual(calls, [{ kind: "preset" }]);
  assert.equal(preset.field("平台地址"), undefined);
});

test("parked users resume the existing managed profile or select an exact personal binding", async () => {
  const calls = [];
  const parked = screenFixture({ hasPreset: false, hasManaged: true, personalScreen: "personal",
    onManaged: () => assert.fail("cannot replace the stored platform"),
    onResume: () => calls.push("managed"), onSelect: async keyRef => calls.push(keyRef) });
  parked.field("返回原托管平台").onPress();
  assert.equal(parked.field("平台地址"), undefined);
  parked.field("连接我的电脑").onPress();
  await parked.render().props.onSelect("1".repeat(32));
  assert.deepEqual(calls, ["managed", "1".repeat(32)]);
});

test("the Bot chooser passes only the requested kind and binding into activation", async () => {
  const calls = [];
  const { field, render } = screenFixture({ hasPreset: false, personalScreen: "personal",
    onManaged: () => assert.fail("unexpected platform"), onSelect: async (key, kind) => calls.push([key, kind]) });
  field("连接我的 Bot").onPress();
  assert.equal(render().props.kind, "bot");
  await render().props.onSelect("2".repeat(32));
  assert.deepEqual(calls, [["2".repeat(32), "bot"]]);
});
