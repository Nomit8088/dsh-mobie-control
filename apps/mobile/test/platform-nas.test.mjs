import assert from "node:assert/strict";
import test from "node:test";
import { CAP_NAS, NAS_LIMITS } from "@dsh-mobile/protocol";
import { connectShared, fixture, ok } from "./platform-business-harness.mjs";

const resource = { resourceId: `nas_${Buffer.alloc(16, 1).toString("base64url")}`, displayName: "Shared files" };
const file = { resourceId: resource.resourceId, path: ["reports", "summary.txt"] };
const version = "a".repeat(64);
const page = (isCurrent = () => true) => ({ signal: new AbortController().signal, isCurrent });
const rejected = (code) => ({ ok: false, error: { code } });

async function setup(t, handleNas, { offered = true, authorizedSession } = {}) {
  const host = fixture({ shared: true });
  const requests = [];
  const { store, transport } = await connectShared(t, host, { accountOptions: { authorizedSession }, rpc({ method, args }) {
    if (method === "host/info") return ok({ caps: ["session/list", ...(offered ? [CAP_NAS] : [])] });
    if (method === "session/list") return ok({ items: [] });
    assert.match(method, /^nas\//);
    requests.push({ method, args });
    return handleNas(method, args);
  } });
  const owner = store.getSnapshot().active;
  return { store, owner, transport, requests, nas: store.nasFor(owner), host };
}

function chunk(bytes, args, { size = bytes.length, pinned = version } = {}) {
  return ok({ bytesBase64: bytes.subarray(args.offset, args.offset + args.length).toString("base64"),
    offset: args.offset, size, version: pinned });
}

test("NAS lists resources and directories and reads exact version-pinned windows on the selected v3 socket", async t => {
  const data = Buffer.alloc(NAS_LIMITS.chunkBytes + 7, 0xab);
  const directory = { entries: [{ name: "reports", kind: "directory", size: null },
    { name: "summary.txt", kind: "file", size: data.length }], truncated: true };
  const { store, owner, transport, nas, requests } = await setup(t, (method, args) => {
    switch (method) {
      case "nas/list": return ok({ resources: [resource] });
      case "nas/directory": return ok(directory);
      case "nas/read": return chunk(data, args);
      default: throw Error(method);
    }
  });
  assert.equal(nas.status(), "ready");
  assert.equal(store.nasFor({ ...owner }), null);
  assert.deepEqual(await nas.list(page()), { resources: [resource] });
  const root = { resourceId: resource.resourceId, path: [] };
  assert.deepEqual(await nas.directory(root, page()), directory);
  assert.deepEqual(Buffer.from(await nas.read(file, page())), data);
  assert.deepEqual(requests, [
    { method: "nas/list", args: {} },
    { method: "nas/directory", args: root },
    { method: "nas/read", args: { ...file, offset: 0, length: NAS_LIMITS.chunkBytes } },
    { method: "nas/read", args: { ...file, offset: NAS_LIMITS.chunkBytes, length: 7, version } },
  ]);
  assert.equal(transport.opened.length, 1);
  assert.equal(store.getSnapshot().active, owner);
  assert.equal(store.getSnapshot().fileBytes, null);
});

test("NAS fails closed on missing capability, wrong login and retired active connections", async t => {
  const noNas = await setup(t, () => assert.fail("unsupported connection must not dispatch NAS"), { offered: false });
  assert.equal(noNas.nas.status(), "unsupported");
  await assert.rejects(noNas.nas.list(page()), { code: "protocol/unsupported-capability" });
  assert.deepEqual(noNas.requests, []);

  let changeAccount = false;
  const switched = await setup(t, () => assert.fail("retired account must not dispatch NAS"), {
    authorizedSession: session => changeAccount ? { ...session, loginSessionId: "replacement" } : session,
  });
  changeAccount = true;
  assert.equal(switched.nas.status(), "disconnected");
  await assert.rejects(switched.nas.list(page()), { code: "authority/unavailable" });
  assert.deepEqual(switched.requests, []);
  switched.store.disconnect();
  assert.equal(switched.store.nasFor(switched.owner), null);
});

test("NAS rejects unsafe targets and malformed results and preserves authorization failures", async t => {
  const { nas, requests } = await setup(t, (method, args) => {
    if (method === "nas/list") return ok({ resources: [resource, resource] });
    if (method === "nas/read") return rejected("permission/denied");
    if (args.path.length === 0) return ok({ entries: [{ name: "../escaped.txt", kind: "file", size: 4 }], truncated: false });
    return rejected("resource/not-found");
  });
  await assert.rejects(nas.directory({ ...file, path: [".."] }, page()), { code: "request/invalid" });
  await assert.rejects(nas.directory({ ...file, path: Array(NAS_LIMITS.depth + 1).fill("a") }, page()), { code: "request/invalid" });
  await assert.rejects(nas.read({ ...file, path: [] }, page()), { code: "request/invalid" });
  assert.deepEqual(requests, []);
  await assert.rejects(nas.list(page()), { code: "protocol/bad-frame" });
  await assert.rejects(nas.directory({ ...file, path: [] }, page()), { code: "protocol/bad-frame" });
  await assert.rejects(nas.directory(file, page()), { code: "resource/not-found" });
  await assert.rejects(nas.read(file, page()), { code: "permission/denied" });
});

test("NAS validates byte windows, handles empty files and refuses version or size changes", async t => {
  const data = Buffer.alloc(NAS_LIMITS.chunkBytes + 2, 0x4d);
  let reply;
  const { nas, requests } = await setup(t, (_method, args) => reply(args));
  reply = args => chunk(Buffer.alloc(0), args);
  assert.equal((await nas.read(file, page())).length, 0);
  reply = () => ok({ bytesBase64: "YR==", version, offset: 0, size: 1 });
  await assert.rejects(nas.read(file, page()), { code: "protocol/bad-frame" });
  reply = () => ok({ bytesBase64: "YQ==", version, offset: 0, size: 2 });
  await assert.rejects(nas.read(file, page()), { code: "protocol/bad-frame" });
  reply = () => ok({ bytesBase64: "YQ==", version, offset: 1, size: 2 });
  await assert.rejects(nas.read(file, page()), { code: "protocol/bad-frame" });
  reply = args => chunk(data, args, { pinned: args.offset === 0 ? version : "b".repeat(64) });
  await assert.rejects(nas.read(file, page()), { code: "file/conflict" });
  reply = args => chunk(data, args, { size: data.length + (args.offset === 0 ? 0 : 1) });
  await assert.rejects(nas.read(file, page()), { code: "file/conflict" });
  reply = args => args.offset === 0 ? chunk(data, args) : rejected("permission/denied");
  await assert.rejects(nas.read(file, page()), { code: "permission/denied" });
  reply = args => chunk(data, args);
  const before = requests.length;
  await assert.rejects(nas.read(file, page(), NAS_LIMITS.chunkBytes), { code: "file/preview-too-large" });
  assert.equal(requests.length - before, 1);
  reply = args => chunk(data, args, { size: NAS_LIMITS.fileBytes + 1 });
  await assert.rejects(nas.read(file, page()), { code: "protocol/bad-frame" });
});

test("NAS discards late page and disconnect responses before advancing the window", async t => {
  const data = Buffer.alloc(NAS_LIMITS.chunkBytes + 1, 0x9c);
  let pending;
  const { store, nas, requests, host, owner } = await setup(t, (_method, args) => pending.promise.then(() => chunk(data, args)));
  let current = true;
  pending = Promise.withResolvers();
  const abandoned = nas.read(file, page(() => current));
  current = false;
  pending.resolve();
  await assert.rejects(abandoned, { code: "transport/request-cancelled" });
  assert.deepEqual(requests.map(({ args }) => args.offset), [0]);

  pending = Promise.withResolvers();
  const controller = new AbortController();
  const cancelled = nas.read(file, { signal: controller.signal, isCurrent: () => true });
  await Promise.resolve();
  controller.abort();
  pending.resolve();
  await assert.rejects(cancelled, { code: "transport/request-cancelled" });
  assert.deepEqual(requests.map(({ args }) => args.offset), [0, 0]);

  pending = Promise.withResolvers();
  const disconnected = nas.read(file, page());
  await Promise.resolve();
  store.disconnect();
  pending.resolve();
  await assert.rejects(disconnected, { code: "authority/unavailable" });
  assert.deepEqual(requests.map(({ args }) => args.offset), [0, 0, 0]);
  assert.deepEqual(await store.connect({ hostId: host.verifiedBinding.hostId, registrationId: host.registrationId }), { ok: true });
  await store.loadCapabilities();
  assert.equal(store.nasFor(owner), null);
  assert.equal(nas.status(), "disconnected");
  assert.equal(store.nasFor(store.getSnapshot().active).status(), "ready");
});
