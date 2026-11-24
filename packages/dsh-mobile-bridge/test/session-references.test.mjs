import assert from "node:assert/strict";
import test from "node:test";
import { CAP_SESSION_REFERENCES, SESSION_REFERENCE_LIMITS } from "@dsh-mobile/protocol";
import { Bridge } from "../src/bridge.ts";

const args = { sessionId: "s1", query: "", quoted: false };
const mention = "@[Other session](dsh-session:Im90aGVyIg)";

function fixture({ mode = "exclusive", fixedOwner = true, accountId = "owner", sources = true } = {}) {
  const calls = [];
  const agent = {};
  const services = {
    fileReferences: {
      async list(current, query, signal) {
        assert.equal(this, services.fileReferences);
        assert.equal(current, agent);
        assert.equal(query, "");
        assert.ok(signal instanceof AbortSignal);
        calls.push("files");
        return [
          { path: "Work Folder", kind: "directory" }, { path: "README.md", kind: "file" },
          { path: 'unrepresentable"file', kind: "file" }, { path: "README.md", kind: "file" },
        ];
      },
    },
    sessionReferenceResolver: {
      async remoteExportCandidates(current, query, signal) {
        assert.equal(this, services.sessionReferenceResolver);
        assert.equal(current, agent);
        assert.equal(query, "");
        assert.ok(signal instanceof AbortSignal);
        calls.push("sessions");
        return [{ mention, label: "Original label", displayTitle: "Other session", cwd: "/private" }];
      },
    },
  };
  const bridge = new Bridge({
    sessionController: { async resolveAgent(id) { calls.push("resolve"); assert.equal(id, "s1"); return { agent }; } },
    get: name => sources ? services[name] : undefined,
  }, {});
  bridge.store = { current: {
    devices: { d1: { deviceId: "d1" } },
    bindings: { b1: { bindingId: "b1", deviceId: "d1", role: "viewer", authEpoch: 1,
      certificateExpiresAt: Date.now() + 60_000 } },
  } };
  const policy = { mode, exclusiveOwnerAccountId: "owner", ...(fixedOwner ? { fixedOwnerDomainId: "domain" } : {}) };
  bridge.platformPlane = { admission: { recheckConnection: () => ({ admit: true }) }, authority: { effectivePolicy: () => policy } };
  const principal = { accountId };
  const context = { mode, principal, actions: ["session.read"] };
  const platformMode = mode !== "legacy";
  const caps = platformMode ? bridge.platformCapabilities(mode === "shared", context) : bridge.capabilities();
  const connection = {
    platformMode, ...(platformMode && { platformPrincipal: principal, platformContext: context, platformAuthorization: { mode } }),
    bindingId: "b1", deviceId: "d1", authEpoch: 1, close() {},
    capturePublicationGuard: () => () => {}, signal: new AbortController().signal,
    negotiatedCapabilities: caps,
  };
  const request = (params = args) => bridge.handleRequest(connection, { t: "req", id: "r1", method: CAP_SESSION_REFERENCES, args: params });
  return { caps, calls, connection, policy, request, services };
}

test("reference RPC advertises only to the fixed owner with available host services", async () => {
  for (const options of [{ mode: "legacy" }, { mode: "shared" }, { fixedOwner: false }, { accountId: "other" }, { sources: false }]) {
    const { caps, calls, connection, request } = fixture(options);
    assert.equal(caps.includes(CAP_SESSION_REFERENCES), false);
    const response = await request();
    assert.equal(response.ok, false);
    assert.deepEqual(calls, []);
    if (options.sources !== false) {
      // A stale or fabricated capability never bypasses the mode and owner recheck.
      connection.negotiatedCapabilities = [...caps, CAP_SESSION_REFERENCES];
      assert.equal((await request()).ok, false);
      assert.deepEqual(calls, []);
    }
  }
});

test("reference RPC forwards the resolved agent and preserves DSH file and session mention grammar", async () => {
  const { caps, calls, request } = fixture();
  assert.equal(caps.includes(CAP_SESSION_REFERENCES), true);
  assert.deepEqual((await request()).value, { available: true, candidates: [
    { kind: "directory", label: "Work Folder/", mention: '@"Work Folder/' },
    { kind: "file", label: "README.md", mention: "@README.md" },
    { kind: "session", label: "Other session", mention },
  ] });
  assert.deepEqual((await request({ ...args, quoted: true })).value, { available: true, candidates: [
    { kind: "directory", label: "Work Folder/", mention: '@"Work Folder/' },
    { kind: "file", label: "README.md", mention: '@"README.md"' },
  ] });
  assert.deepEqual(calls, ["resolve", "files", "sessions", "resolve", "files"]);
});

test("reference RPC rejects oversized queries and degrades when sources fail", async () => {
  const { calls, request, services } = fixture();
  const invalid = await request({ ...args, query: "x".repeat(SESSION_REFERENCE_LIMITS.queryChars + 1) });
  assert.equal(invalid.error.code, "protocol/args-invalid");
  assert.deepEqual(calls, []);
  services.fileReferences.list = async () => { throw new Error("private host error"); };
  assert.deepEqual((await request()).value, { available: true, candidates: [{ kind: "session", label: "Other session", mention }] });
  assert.deepEqual((await request({ ...args, quoted: true })).value, { available: false });
});

test("reference RPC fences results when fixed-owner authority changes during the host call", async () => {
  const { policy, request, services } = fixture();
  services.fileReferences.list = async () => {
    delete policy.fixedOwnerDomainId;
    return [{ path: "README.md", kind: "file" }];
  };
  assert.equal((await request()).error.code, "protocol/unsupported-capability");
});
