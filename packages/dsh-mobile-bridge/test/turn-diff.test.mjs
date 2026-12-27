import assert from "node:assert/strict";
import test from "node:test";
import { TurnDiffService } from "../src/turn-diff.ts";
import { Bridge } from "../src/bridge.ts";
import { CAP_SESSION_TURN_DIFF, parseTurnDiffArgs } from "@dsh-mobile/protocol";

const coordinates = { sessionId: "s1", seq: 12 };
const maxBytes = 1024;
const signal = new AbortController().signal;
const file = (path, added = 1, deleted = 1) => ({ path, added, deleted });
const replacement = {
  kind: "text", path: "src/app.ts", before: true, after: true, coarse: false,
  hunks: [{ oldStart: 2, oldLines: 1, newStart: 2, newLines: 1, lines: ["-before", "+after"] }],
};

function fixture(files, patch = replacement) {
  let current = true;
  const calls = [];
  const host = {
    summary: (sessionId, seq) => current && sessionId === coordinates.sessionId && seq === coordinates.seq
      ? { total: files.length, files } : undefined,
    async diff(sessionId, seq, index, signal) {
      calls.push({ sessionId, seq, index, signal });
      return patch;
    },
  };
  return { service: new TurnDiffService(() => host), calls, dispose: () => { current = false; } };
}

test("reads snapshot coordinates and preserves host indexes after filtering paths", async () => {
  const { service, calls, dispose } = fixture([file("../private"), file("/outside"), file("src/app.ts", 3, 2)]);
  assert.deepEqual(service.summary(coordinates, maxBytes), {
    files: [{ index: 2, path: "src/app.ts", added: 3, deleted: 2 }], total: 1, added: 3, deleted: 2, limited: true,
  });
  assert.equal(service.summary({ ...coordinates, sessionId: "s2" }, maxBytes), null);
  assert.equal(service.summary({ ...coordinates, seq: 13 }, maxBytes), null);
  assert.equal(await service.patch({ ...coordinates, index: 0 }, maxBytes, signal), null);
  assert.equal(calls.length, 0);
  const { path, ...expected } = replacement;
  assert.deepEqual(await service.patch({ ...coordinates, index: 2 }, maxBytes, signal), expected);
  assert.deepEqual(calls, [{ ...coordinates, index: 2, signal }]);
  dispose();
  assert.equal(service.summary(coordinates, maxBytes), null);
  assert.equal(await service.patch({ ...coordinates, index: 2 }, maxBytes, signal), null);
});

test("suppresses empty snapshots and bounds aggregate summary and patch frames", async () => {
  assert.equal(fixture([]).service.summary(coordinates, maxBytes), null);
  assert.equal(fixture([file("C:/outside")]).service.summary(coordinates, maxBytes), null);
  const files = [file("src/app.ts"), ...Array.from({ length: 50 }, (_, index) => file(`src/file-${index}.ts`))];
  const summary = fixture(files).service.summary(coordinates, maxBytes);
  assert.equal(summary.total, 51);
  assert.equal(summary.added, 51);
  assert.equal(summary.limited, true);
  assert.ok(Buffer.byteLength(JSON.stringify(summary)) <= maxBytes);
  const hugePatch = { ...replacement, hunks: [{ ...replacement.hunks[0], lines: ["-x", `+${"漢".repeat(400)}`] }] };
  assert.deepEqual(await fixture(files, hugePatch).service.patch({ ...coordinates, index: 0 }, maxBytes, signal), { kind: "too-large" });
});

test("an unloaded host service discards a comparison that settles late", async () => {
  const files = [file("src/app.ts")];
  let settle;
  let host = { summary: () => ({ files, total: 1 }), diff: () => new Promise((resolve) => { settle = resolve; }) };
  const service = new TurnDiffService(() => host);
  const reading = service.patch({ ...coordinates, index: 0 }, maxBytes, signal);
  host = undefined;
  settle(replacement);
  assert.equal(await reading, null);
  assert.equal(service.available, false);
});

test("a turn diff request accepts numbers only and cannot carry any path", () => {
  assert.deepEqual(parseTurnDiffArgs(coordinates, false), coordinates);
  assert.throws(() => parseTurnDiffArgs({ ...coordinates, seq: "12" }, false), { code: "protocol/args-invalid" });
  assert.throws(() => parseTurnDiffArgs({ ...coordinates, index: 0, path: "src/app.ts" }, true), { code: "protocol/args-invalid" });
});

test("Bridge only exposes an exclusive peer's negotiated diff read and fences a late response", async () => {
  let settle;
  const files = [file("src/app.ts")];
  let host = { summary: () => ({ files, total: 1 }), diff: () => new Promise((resolve) => { settle = resolve; }) };
  const bridge = new Bridge({ get: (name) => name === "workspaceChanges" ? host : undefined }, {});
  bridge.workspaces = { available: true, captureSessionEnvironment: async () => ({ identity: 'env' }), environmentCurrent: () => true };
  bridge.store = { current: { version: 3 } };
  let admitted = { admit: true };
  bridge.platformPlane = { admission: { recheckConnection: () => admitted } };
  const connection = { id: "c1", generation: 1, state: "ready", bindingId: "b1", deviceId: "d1", authEpoch: 1,
    platformPrincipal: { accountId: "acc_1" }, platformAuthorization: { mode: "exclusive" },
    capturePublicationGuard: () => () => { if (!admitted.admit) throw new BridgeError(admitted.code); },
    negotiatedCapabilities: [CAP_SESSION_TURN_DIFF], signal, close() {}, send() { return true; } };
  const request = (kind, args = coordinates) => bridge.handleRequest(connection, { t: "req", id: "r1", method: `session/turn-diff/${kind}`, args });
  assert.equal(bridge.platformCapabilities(false).includes(CAP_SESSION_TURN_DIFF), true);
  assert.equal(bridge.platformCapabilities(true).includes(CAP_SESSION_TURN_DIFF), false);
  assert.equal((await request("summary")).value.total, 1);
  admitted = { admit: false, code: "auth/role-forbidden" };
  assert.equal((await request("summary")).error.code, "auth/role-forbidden");
  admitted = { admit: true };
  const reading = request("patch", { ...coordinates, index: 0 });
  await new Promise(resolve => setImmediate(resolve));
  connection.generation++;
  settle(replacement);
  assert.equal((await reading).error.code, "protocol/not-authenticated");
  connection.negotiatedCapabilities = [];
  assert.equal((await request("summary")).error.code, "protocol/unsupported-capability");
  host = undefined;
  assert.equal(bridge.platformCapabilities(false).includes(CAP_SESSION_TURN_DIFF), false);
});
