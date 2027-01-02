import test from "node:test";
import assert from "node:assert/strict";
import {
  BridgeError,
  CAP_TERMINAL,
  TERMINAL_LIMITS,
  TERMINAL_METHODS,
} from "@dsh-mobile/protocol";
import { TerminalBridgeService } from "../lib/terminal.js";
import { dispatchExtensionRpc } from "../lib/bridge-rpc-extensions.js";
import { createWorkbench, workbenchCaps } from "../lib/personal-workbench.js";

function makeSummary(overrides = {}) {
  return {
    id: "term-1",
    title: "zsh",
    shell: { path: "/bin/zsh", name: "zsh", args: ["-l"] },
    cwd: "/workspace/demo",
    cols: 80,
    rows: 24,
    state: "running",
    exitCode: null,
    origin: "user",
    control: "user",
    ...overrides,
  };
}

function makeEnv(overrides = {}) {
  return {
    cwd: "/workspace/demo",
    maxInputBytes: 65536,
    maxBufferedBytes: 262144,
    maxCols: 500,
    maxRows: 200,
    scrollback: 5000,
    ...overrides,
  };
}

function createFakeHost() {
  const peers = [];
  const invoked = [];
  const streams = [];
  let handBackMode = "needs-confirmation";
  let nextScreen = "\x1b[32mready$\x1b[0m ";
  let initialWritable = true;

  const gateway = {
    async invoke({ namespace, method, args, peer }) {
      invoked.push({ namespace, method, args, peer });
      if (namespace !== "terminal") throw new Error("unexpected namespace");
      switch (method) {
        case "list":
          return [makeSummary()];
        case "environment":
          return makeEnv();
        case "shells":
          return [{ path: "/bin/zsh", name: "zsh", args: ["-l"] }];
        case "create":
          return makeSummary({
            id: args.request.id,
            cols: args.request.cols,
            rows: args.request.rows,
          });
        case "rename":
        case "close":
          return undefined;
        case "handBack":
          return args.confirmed ? "returned" : handBackMode;
        default:
          throw Object.assign(new Error("unknown"), { code: "terminal/unavailable" });
      }
    },
    stream({ namespace, method, args, uplink, peer, signal }) {
      if (namespace !== "terminal") throw new Error("unexpected namespace");
      const queue = [];
      let wake;
      let done = false;
      const receivedUplink = [];
      const rec = {
        method,
        args,
        peer,
        signal,
        receivedUplink,
        aborted: false,
        push(frame) {
          if (done) return;
          queue.push(frame);
          if (wake) { const w = wake; wake = undefined; w(); }
        },
        end() {
          done = true;
          if (wake) { const w = wake; wake = undefined; w(); }
        },
      };
      streams.push(rec);

      signal?.addEventListener("abort", () => {
        rec.aborted = true;
        rec.end();
      });

      if (uplink) {
        (async () => {
          for await (const item of uplink) {
            receivedUplink.push(item);
          }
        })().catch(() => {});
      }

      if (method === "attach") {
        rec.push({
          type: "snapshot",
          sequence: 0,
          screen: nextScreen,
          info: makeSummary({ id: args.id }),
          writable: initialWritable,
        });
      }

      return {
        [Symbol.asyncIterator]() {
          return {
            async next() {
              while (queue.length === 0 && !done) {
                await new Promise((r) => { wake = r; });
              }
              if (queue.length > 0) return { value: queue.shift(), done: false };
              return { value: undefined, done: true };
            },
            async return() {
              done = true;
              if (wake) { const w = wake; wake = undefined; w(); }
              return { value: undefined, done: true };
            },
          };
        },
      };
    },
  };

  const connection = {
    createPeer(opts) {
      const peer = { opts, disposed: false, dispose() { peer.disposed = true; } };
      peers.push(peer);
      return peer;
    },
  };

  const services = new Map([
    ["terminalController", { present: true }],
    ["typertGateway", gateway],
    ["connection", connection],
  ]);

  return {
    services,
    peers,
    invoked,
    streams,
    setScreen(s) { nextScreen = s; },
    setWritable(w) { initialWritable = w; },
    setHandBackMode(m) { handBackMode = m; },
    getService: (name) => services.get(name),
  };
}

test("TerminalBridgeService probes optional host services lazily", async () => {
  const empty = new TerminalBridgeService({ getService: () => undefined });
  assert.equal(empty.available, false);
  await assert.rejects(
    () => empty.list("c1", { sessionId: "s1" }, () => {}),
    (err) => err instanceof BridgeError && err.code === "terminal/unavailable",
  );

  const host = createFakeHost();
  const svc = new TerminalBridgeService({ getService: host.getService });
  assert.equal(svc.available, true);
});

test("TerminalBridgeService CRUD, handBack, attach snapshot chunking, coalesced output, monotonic input, and detach without killing PTY", async () => {
  const host = createFakeHost();
  // Create a screen larger than a 2048-char chunk (by using small maxFrameBytes)
  const bigScreen = "A".repeat(5000);
  host.setScreen(bigScreen);

  const svc = new TerminalBridgeService({
    getService: host.getService,
    maxFrameBytes: 8192,
    coalesceMs: 10,
  });

  const listed = await svc.list("conn-1", { sessionId: "sess-1" }, () => {});
  assert.equal(listed.items.length, 1);
  assert.equal(listed.environment?.cwd, "/workspace/demo");

  const created = await svc.create("conn-1", { sessionId: "sess-1", terminalId: "term-new", cols: 100, rows: 30 }, () => {});
  assert.equal(created.terminal.id, "term-new");

  const hb1 = await svc.handBack("conn-1", { sessionId: "sess-1", terminalId: "term-1", confirmed: false }, () => {});
  assert.equal(hb1.outcome, "needs-confirmation");
  const hb2 = await svc.handBack("conn-1", { sessionId: "sess-1", terminalId: "term-1", confirmed: true }, () => {});
  assert.equal(hb2.outcome, "returned");

  const emitted = [];
  const attached = await svc.attach(
    "conn-1",
    { sessionId: "sess-1", terminalId: "term-1", retain: true },
    () => {},
    (frame) => { emitted.push(frame); return true; },
  );
  assert.equal(attached.writable, true);
  assert.equal(emitted.length, 0, "snapshot must not emit synchronously before attach RPC resolves");

  // Let microtask emit initial snapshot chunks
  await new Promise((r) => setTimeout(r, 25));
  const snapshots = emitted.filter((f) => f.t === "terminal/snapshot");
  assert.ok(snapshots.length >= 2, "large screen should be chunked");
  assert.equal(snapshots.map((s) => s.screen).join(""), bigScreen);
  assert.equal(snapshots[0].chunkIndex, 0);
  assert.equal(snapshots[0].chunkCount, snapshots.length);

  // Verify retain stream was opened alongside attach
  assert.equal(host.streams.filter((s) => s.method === "retain").length, 1);

  const attachStream = host.streams.find((s) => s.method === "attach");
  // Coalesce rapid output chunks and flush before state frame
  attachStream.push({ type: "output", sequence: 1, data: "hello " });
  attachStream.push({ type: "output", sequence: 2, data: "world\r\n" });
  attachStream.push({ type: "state", info: makeSummary({ control: "agent" }), writable: false });
  attachStream.push({ type: "ack", sequence: 1, refusal: "read-only" });

  await new Promise((r) => setTimeout(r, 30));
  const afterSnap = emitted.slice(snapshots.length);
  assert.equal(afterSnap[0].t, "terminal/output");
  assert.equal(afterSnap[0].data, "hello world\r\n");
  assert.equal(afterSnap[1].t, "terminal/state");
  assert.equal(afterSnap[1].writable, false);
  assert.equal(afterSnap[2].t, "terminal/ack");
  assert.equal(afterSnap[2].refusal, "read-only");

  // Input + resize monotonic sequence enforcement
  svc.input("conn-1", { attachId: attached.attachId, sequence: 1, data: "ls\r", typed: true }, () => {});
  svc.resize("conn-1", { attachId: attached.attachId, sequence: 2, cols: 90, rows: 28 }, () => {});
  svc.input("conn-1", { attachId: attached.attachId, sequence: 3, data: "\x1b[1;1R", typed: false }, () => {});
  assert.throws(
    () => svc.input("conn-1", { attachId: attached.attachId, sequence: 3, data: "dup" }, () => {}),
    (err) => err instanceof BridgeError && err.code === "protocol/args-invalid",
  );
  await new Promise((r) => setTimeout(r, 15));
  assert.deepEqual(attachStream.receivedUplink, [
    { type: "write", sequence: 1, data: "ls\r", typed: true },
    { type: "resize", sequence: 2, cols: 90, rows: 28 },
    { type: "write", sequence: 3, data: "\x1b[1;1R", typed: false },
  ]);

  // Detach does NOT call DSH terminal/close
  svc.detach("conn-1", { attachId: attached.attachId }, () => {});
  assert.equal(attachStream.aborted, true);
  assert.equal(host.invoked.filter((c) => c.method === "close").length, 0);
  assert.equal(emitted.at(-1).t, "terminal/closed");
  assert.equal(emitted.at(-1).reason, "detached");

  // Revoke disposes peer without calling close
  svc.revokeConnection("conn-1");
  assert.equal(host.peers[0].disposed, true);
  assert.equal(host.invoked.filter((c) => c.method === "close").length, 0);
});

test("TerminalBridgeService enforces attachment limit and recheckAll revokes immediately", async () => {
  const host = createFakeHost();
  const svc = new TerminalBridgeService({ getService: host.getService });
  let authorized = true;
  const auth = () => { if (!authorized) throw new BridgeError("permission/denied"); };
  const emitted = [];

  for (let i = 0; i < TERMINAL_LIMITS.maxAttachmentsPerConnection; i++) {
    await svc.attach("conn-lim", { sessionId: "s1", terminalId: `t-${i}` }, auth, (f) => { emitted.push(f); return true; });
  }
  await assert.rejects(
    () => svc.attach("conn-lim", { sessionId: "s1", terminalId: "t-overflow" }, auth, () => true),
    (err) => err instanceof BridgeError && err.code === "terminal/limit-reached",
  );
  assert.equal(svc.activeAttachmentCount, TERMINAL_LIMITS.maxAttachmentsPerConnection);

  authorized = false;
  svc.recheckAll();
  assert.equal(svc.activeAttachmentCount, 0);
  const closedEvents = emitted.filter((f) => f.t === "terminal/closed");
  assert.equal(closedEvents.length, TERMINAL_LIMITS.maxAttachmentsPerConnection);
  assert.ok(closedEvents.every((f) => f.reason === "revoked"));
});

test("dispatchExtensionRpc restricts terminal/* to exclusive owner with CAP_TERMINAL", async () => {
  const host = createFakeHost();
  const svc = new TerminalBridgeService({ getService: host.getService });

  const baseCtx = {
    shared: false,
    listScope: undefined,
    objectGuard: () => {},
    captureLocalScope: async () => ({ check: () => {} }),
    handleNasRequest: async () => { throw new Error("unused"); },
    interactionGuard: () => () => {},
    pluginSessionGuard: () => async () => {},
    attachmentScope: () => { throw new Error("unused"); },
    fileScope: () => { throw new Error("unused"); },
    previewContext: () => { throw new Error("unused"); },
    deviceConnection: () => { throw new Error("unused"); },
    schedules: {},
    pluginInteractions: {},
    notifications: undefined,
    attachments: () => { throw new Error("unused"); },
    files: () => { throw new Error("unused"); },
    filePreviews: () => { throw new Error("unused"); },
    deviceTools: () => { throw new Error("unused"); },
    pending: () => { throw new Error("unused"); },
    devPreview: () => undefined,
    forge: () => undefined,
    canUseForge: () => false,
    terminal: () => svc,
    canUseTerminal: () => true,
  };

  const conn = {
    id: "conn-ext",
    generation: 1,
    signal: new AbortController().signal,
    negotiatedCapabilities: [CAP_TERMINAL],
    send: () => true,
  };

  // Exclusive owner succeeds
  const okRes = await dispatchExtensionRpc(baseCtx, conn, {
    t: "req", id: "r1", method: "terminal/list", args: { sessionId: "sess-1" },
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.value.items.length, 1);

  // Shared connection denied
  await assert.rejects(
    () => dispatchExtensionRpc({ ...baseCtx, shared: true }, conn, {
      t: "req", id: "r2", method: "terminal/list", args: { sessionId: "sess-1" },
    }),
    (err) => err instanceof BridgeError && err.code === "permission/denied",
  );

  // Non-owner denied
  await assert.rejects(
    () => dispatchExtensionRpc({ ...baseCtx, canUseTerminal: () => false }, conn, {
      t: "req", id: "r3", method: "terminal/list", args: { sessionId: "sess-1" },
    }),
    (err) => err instanceof BridgeError && err.code === "permission/denied",
  );

  // Missing negotiated CAP_TERMINAL denied
  await assert.rejects(
    () => dispatchExtensionRpc(baseCtx, { ...conn, negotiatedCapabilities: [] }, {
      t: "req", id: "r4", method: "terminal/list", args: { sessionId: "sess-1" },
    }),
    (err) => err instanceof BridgeError && err.code === "protocol/unsupported-capability",
  );

  svc.stop();
});

test("Personal direct workbench allows terminal for authorized sessions and denies unauthorized sessions", async () => {
  const host = createFakeHost();
  const terminal = new TerminalBridgeService({ getService: host.getService });
  const deps = {
    ctx: { get: host.getService },
    controller: { list: async () => ({ items: [] }), events: async () => ({}), prompt: async () => ({}), follow: () => () => {} },
    sessions: {
      listVisible: async () => [{ sessionId: "sess-allowed", title: "Allowed", workspaceId: "ws-1" }],
      closeConnection() {},
      activeSubscriptionIds: () => [],
    },
    workspaces: {
      archivedSessionIds: () => [],
      workspaceIdFor: (id) => (id === "sess-allowed" ? "ws-1" : undefined),
    },
    terminal,
    domain: async () => ({
      digest: "d".repeat(64),
      recheck() {},
      checkSession: async () => "h".repeat(64),
      recheckSession() {},
    }),
  };

  const advertised = workbenchCaps(deps);
  for (const method of TERMINAL_METHODS) {
    assert.ok(advertised.includes(method), `personal workbenchCaps should include ${method}`);
  }

  const scope = {
    rules: [{ type: "session", id: "sess-allowed", actions: ["session.read"] }],
  };
  const { prepareWorkbench } = await import("../lib/personal-workbench.js");
  const witness = await prepareWorkbench(deps, scope);

  const emitted = [];
  const wb = await createWorkbench(deps, {
    scope,
    witness,
    bindingId: "bind-1",
    grantRev: 1,
    connectionId: "pconn-1",
    caps: advertised,
    recheck() {},
    emit(frame) { emitted.push(frame); },
  });

  // Authorized session works even with only session.read (per user decision: any authorized session allows terminal)
  const list = await wb.request({ t: "req", id: "p1", method: "terminal/list", args: { sessionId: "sess-allowed" } });
  assert.equal(list.items.length, 1);

  const attached = await wb.request({ t: "req", id: "p2", method: "terminal/attach", args: { sessionId: "sess-allowed", terminalId: "term-1" } });
  assert.ok(attached.attachId);
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(emitted.some((f) => f.t === "terminal/snapshot" && f.attachId === attached.attachId));

  // Unauthorized session is denied
  await assert.rejects(
    () => wb.request({ t: "req", id: "p3", method: "terminal/list", args: { sessionId: "sess-other" } }),
    (err) => err instanceof BridgeError && err.code === "permission/denied",
  );

  // Closing workbench revokes terminal peer & attachments
  wb.close();
  assert.equal(terminal.activeAttachmentCount, 0);
  assert.equal(host.peers[0].disposed, true);
});
