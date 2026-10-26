/**
 * Device tool channel coverage (protocol §5.12):
 *  - phone-side executor: root containment, arg clamping, error codes,
 *    exactly-one-result, cooperative cancel;
 *  - bridge-side scope containment rules;
 *  - wire parsing of the new frame types (res / device result / progress).
 */
import test from "node:test";
import assert from "node:assert/strict";

import { DeviceExecutor, pathWithinRoots } from "../src/device/executor.ts";
import { createNativeDeviceKernel } from "../src/device/native-kernel.ts";
import { scopeCovers } from "../../../packages/dsh-mobile-bridge/src/device-tools.ts";
import { parseInboundFrame } from "@dsh-mobile/protocol";

function fakeKernel(overrides = {}) {
  return {
    fsRoots: () => ["/data/app/files"],
    fsList: async () => [{ name: "a.md", kind: "file", bytes: 3 }],
    fsRead: async () => ({ data: "AAEC", bytes: 4, eof: true }),
    mediaRecent: async () => [{ id: 1 }],
    calendarUpcoming: async () => [{ title: "站会" }],
    toolStates: async () => [{ id: "media.search", v: 1, state: "granted" }],
    ...overrides,
  };
}

function recordingSink() {
  const results = [];
  return { results, sendDeviceResult: (input) => results.push(input) };
}

test("pathWithinRoots enforces prefix containment on separator boundaries", () => {
  const roots = ["/data/app/files"];
  assert.equal(pathWithinRoots("/data/app/files", roots), true);
  assert.equal(pathWithinRoots("/data/app/files/x/y.txt", roots), true);
  assert.equal(pathWithinRoots("/data/app/files-evil/x", roots), false);
  assert.equal(pathWithinRoots("/data/other", roots), false);
});

test("executor refuses fs paths outside the kernel roots", async () => {
  const sink = recordingSink();
  const executor = new DeviceExecutor(fakeKernel(), sink);
  const replies = [];
  await executor.handle({ callId: "c1", tool: "fs.read", args: { path: "/etc/passwd" } }, (outcome) => replies.push(outcome));
  assert.equal(replies[0].ok, false);
  assert.equal(replies[0].code, "device/scope-not-granted");
  assert.equal(sink.results.length, 1);
  assert.equal(sink.results[0].ok, false);
  assert.equal(sink.results[0].error.code, "device/scope-not-granted");
});

test("executor happy path: one res, one result, structured value", async () => {
  const sink = recordingSink();
  const executor = new DeviceExecutor(fakeKernel(), sink);
  const replies = [];
  await executor.handle({ callId: "c2", tool: "fs.list", args: { root: "/data/app/files" } }, (outcome) => replies.push(outcome));
  assert.equal(replies[0].ok, true);
  assert.equal(sink.results.length, 1);
  assert.equal(sink.results[0].ok, true);
  assert.deepEqual(sink.results[0].value.entries, [{ name: "a.md", kind: "file", bytes: 3 }]);
});

test("unknown tool maps to device/unknown-tool", async () => {
  const sink = recordingSink();
  const executor = new DeviceExecutor(fakeKernel(), sink);
  const replies = [];
  await executor.handle({ callId: "c3", tool: "sms.send", args: {} }, (outcome) => replies.push(outcome));
  assert.equal(replies[0].code, "device/unknown-tool");
});

test("duplicate callId on one connection is refused as conflict", async () => {
  const sink = recordingSink();
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const executor = new DeviceExecutor(
    fakeKernel({ fsRead: async () => { await gate; return { data: "", bytes: 0, eof: true }; } }),
    sink,
  );
  const first = executor.handle({ callId: "c4", tool: "fs.read", args: { path: "/data/app/files/a" } }, () => {});
  const replies = [];
  await executor.handle({ callId: "c4", tool: "fs.read", args: { path: "/data/app/files/a" } }, (outcome) => replies.push(outcome));
  assert.equal(replies[0].code, "device/conflict");
  release();
  await first;
});

test("cancel aborts the in-flight call and reports device/cancelled", async () => {
  const sink = recordingSink();
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const executor = new DeviceExecutor(
    fakeKernel({
      fsRead: async (_path, _offset, _max, signal) => {
        await gate;
        signal?.throwIfAborted();
        return { data: "", bytes: 0, eof: true };
      },
    }),
    sink,
  );
  const pending = executor.handle({ callId: "c5", tool: "fs.read", args: { path: "/data/app/files/a" } }, () => {});
  executor.cancel("c5");
  release();
  await pending;
  assert.equal(sink.results.length, 1);
  assert.equal(sink.results[0].error.code, "device/cancelled");
});

test("fs.read maxBytes is clamped to the frame budget", async () => {
  const sink = recordingSink();
  const seen = [];
  const executor = new DeviceExecutor(
    fakeKernel({ fsRead: async (_p, _o, maxBytes) => { seen.push(maxBytes); return { data: "", bytes: 0, eof: true }; } }),
    sink,
  );
  await executor.handle({ callId: "c6", tool: "fs.read", args: { path: "/data/app/files/a", maxBytes: 10 * 1024 * 1024 } }, () => {});
  assert.equal(seen[0], 180 * 1024);
});

// ---------------------------------------------------------------------------
// write gate (D2)
// ---------------------------------------------------------------------------

function fakeWriteGate(steps) {
  return {
    confirmations: [],
    resolveWrite: async (path, bytes) => steps.resolve(path, bytes),
    approveWrite: async (grantId, prefix) => ({ ticketId: "wt_1" }),
    consumeTicket: async () => steps.consume(),
    confirmWrite: async (path, bytes) => {
      steps.confirm(path, bytes);
      return steps.confirmResult;
    },
  };
}

test("fs.write without a gate refuses with device/unavailable", async () => {
  const sink = recordingSink();
  const executor = new DeviceExecutor(fakeKernel({ fsWrite: async () => ({ bytes: 1 }) }), sink);
  const replies = [];
  await executor.handle({ callId: "w0", tool: "fs.write", args: { path: "/data/app/files/a", data: "AA==" } }, (o) => replies.push(o));
  assert.equal(replies[0].code, "device/unavailable");
});

test("fs.write: policy deny refuses; needs-confirm + user reject ⇒ device/user-rejected", async () => {
  const sink = recordingSink();
  const gate = {
    resolveWrite: async () => ({ kind: "deny", reason: "read-only" }),
    approveWrite: async () => ({ ticketId: "x" }),
    consumeTicket: async () => ({ ok: true }),
    confirmWrite: async () => false,
  };
  const executor = new DeviceExecutor(fakeKernel({ fsWrite: async () => ({ bytes: 1 }) }), sink, undefined, gate);
  const replies = [];
  await executor.handle({ callId: "w1", tool: "fs.write", args: { path: "/data/app/files/a", data: "AA==" } }, (o) => replies.push(o));
  assert.equal(replies[0].code, "device/scope-not-granted");

  const gate2 = { ...gate, resolveWrite: async () => ({ kind: "needs-confirm", grant: { grantId: "g1" }, prompt: { path: "p" } }) };
  const executor2 = new DeviceExecutor(fakeKernel({ fsWrite: async () => ({ bytes: 1 }) }), sink, undefined, gate2);
  const replies2 = [];
  await executor2.handle({ callId: "w2", tool: "fs.write", args: { path: "/data/app/files/a", data: "AA==" } }, (o) => replies2.push(o));
  assert.equal(replies2[0].code, "device/user-rejected");
});

test("fs.write: confirmed ticket writes exactly once and reports written bytes", async () => {
  const sink = recordingSink();
  const writes = [];
  const gate = {
    resolveWrite: async () => ({ kind: "needs-confirm", grant: { grantId: "g1" }, prompt: { path: "p" } }),
    approveWrite: async () => ({ ticketId: "wt_9" }),
    consumeTicket: async () => ({ ok: true }),
    confirmWrite: async () => true,
  };
  const kernel = fakeKernel({ fsWrite: async (path, data, append) => { writes.push([path, data, append]); return { bytes: 3 }; } });
  const executor = new DeviceExecutor(kernel, sink, undefined, gate);
  const replies = [];
  await executor.handle({ callId: "w3", tool: "fs.write", args: { path: "/data/app/files/n.txt", data: "AAEC", append: true } }, (o) => replies.push(o));
  assert.equal(replies[0].ok, true);
  assert.deepEqual(writes, [["/data/app/files/n.txt", "AAEC", true]]);
  assert.equal(sink.results[0].value.written, 3);
});

test("fs.write: exhausted ticket refuses before any kernel write", async () => {
  const sink = recordingSink();
  const writes = [];
  const gate = {
    resolveWrite: async () => ({ kind: "allow", grant: { grantId: "g1" }, viaTicket: { ticketId: "wt_0" } }),
    approveWrite: async () => ({ ticketId: "x" }),
    consumeTicket: async () => ({ ok: false, reason: "ticket-exhausted" }),
    confirmWrite: async () => true,
  };
  const kernel = fakeKernel({ fsWrite: async (p) => { writes.push(p); return { bytes: 1 }; } });
  const executor = new DeviceExecutor(kernel, sink, undefined, gate);
  const replies = [];
  await executor.handle({ callId: "w4", tool: "fs.write", args: { path: "/data/app/files/a", data: "AA==" } }, (o) => replies.push(o));
  assert.equal(replies[0].ok, false);
  assert.equal(writes.length, 0);
});

test("fs.write: payload above the frame budget is refused pre-gate", async () => {
  const sink = recordingSink();
  const gate = { resolveWrite: async () => { throw new Error("gate must not run"); }, approveWrite: async () => ({ ticketId: "x" }), consumeTicket: async () => ({ ok: true }), confirmWrite: async () => true };
  const executor = new DeviceExecutor(fakeKernel({ fsWrite: async () => ({ bytes: 1 }) }), sink, undefined, gate);
  const replies = [];
  const huge = "A".repeat(Math.ceil((180 * 1024 + 16) * 4 / 3));
  await executor.handle({ callId: "w5", tool: "fs.write", args: { path: "/data/app/files/a", data: huge } }, (o) => replies.push(o));
  assert.equal(replies[0].code, "device/too-large");
});

// ---------------------------------------------------------------------------
// read policy gate + per-write confirmation + live roots
// ---------------------------------------------------------------------------

test("fs.read/fs.list pass the L2 read gate; deny ⇒ device/scope-not-granted", async () => {
  const sink = recordingSink();
  const targets = [];
  const readGate = {
    resolveRead: async (target) => {
      targets.push(target);
      return target === "/data/app/files/secret.txt" ? { kind: "deny", reason: "no-grant" } : { kind: "allow" };
    },
  };
  const executor = new DeviceExecutor(fakeKernel(), sink, undefined, undefined, readGate);

  const denied = [];
  await executor.handle({ callId: "g1", tool: "fs.read", args: { path: "/data/app/files/secret.txt" } }, (o) => denied.push(o));
  assert.equal(denied[0].code, "device/scope-not-granted");
  assert.match(denied[0].message, /no-grant/);

  const allowed = [];
  await executor.handle({ callId: "g2", tool: "fs.read", args: { path: "/data/app/files/a.md" } }, (o) => allowed.push(o));
  assert.equal(allowed[0].ok, true);

  // Containment is checked first: an out-of-roots target never reaches the policy.
  const outside = [];
  await executor.handle({ callId: "g3", tool: "fs.read", args: { path: "/etc/passwd" } }, (o) => outside.push(o));
  assert.equal(outside[0].code, "device/scope-not-granted");
  assert.deepEqual(targets, ["/data/app/files/secret.txt", "/data/app/files/a.md"]);
});

test("fs.write is confirmed on the phone EVERY time, ticket or not", async () => {
  const sink = recordingSink();
  const confirmations = [];
  const writes = [];
  let resolutions = 0;
  const gate = {
    resolveWrite: async () => {
      resolutions += 1;
      return resolutions === 1
        ? { kind: "needs-confirm", grant: { grantId: "g1" }, prompt: { path: "/data/app/files/n.txt" } }
        : { kind: "allow", grant: { grantId: "g1" }, viaTicket: { ticketId: "wt_1" } };
    },
    approveWrite: async () => ({ ticketId: "wt_1" }),
    consumeTicket: async () => ({ ok: true }),
    confirmWrite: async (path, bytes) => {
      confirmations.push([path, bytes]);
      return true;
    },
  };
  const kernel = fakeKernel({ fsWrite: async (path) => { writes.push(path); return { bytes: 3 }; } });
  const executor = new DeviceExecutor(kernel, sink, undefined, gate);

  const first = [];
  await executor.handle({ callId: "c1", tool: "fs.write", args: { path: "/data/app/files/n.txt", data: "AAEC" } }, (o) => first.push(o));
  const second = [];
  await executor.handle({ callId: "c2", tool: "fs.write", args: { path: "/data/app/files/n.txt", data: "AAEC" } }, (o) => second.push(o));

  assert.equal(first[0].ok, true);
  assert.equal(second[0].ok, true);
  assert.equal(confirmations.length, 2); // the live ticket must NOT skip the alert
  assert.deepEqual(writes, ["/data/app/files/n.txt", "/data/app/files/n.txt"]);
});

test("fs.write: a ticket-backed write still refuses when the user declines", async () => {
  const sink = recordingSink();
  const writes = [];
  let confirmed = 0;
  const gate = {
    resolveWrite: async () => ({ kind: "allow", grant: { grantId: "g1" }, viaTicket: { ticketId: "wt_1" } }),
    approveWrite: async () => ({ ticketId: "wt_1" }),
    consumeTicket: async () => ({ ok: true }),
    confirmWrite: async () => {
      confirmed += 1;
      return false;
    },
  };
  const executor = new DeviceExecutor(fakeKernel({ fsWrite: async (p) => { writes.push(p); return { bytes: 1 }; } }), sink, undefined, gate);
  const replies = [];
  await executor.handle({ callId: "c3", tool: "fs.write", args: { path: "/data/app/files/a", data: "AA==" } }, (o) => replies.push(o));
  assert.equal(replies[0].code, "device/user-rejected");
  assert.equal(confirmed, 1);
  assert.equal(writes.length, 0);
});

test("fs.write refuses a target outside the kernel roots before any gate runs", async () => {
  const sink = recordingSink();
  let gateRuns = 0;
  const gate = {
    resolveWrite: async () => {
      gateRuns += 1;
      return { kind: "allow", grant: { grantId: "g1" }, viaTicket: { ticketId: "wt_1" } };
    },
    approveWrite: async () => ({ ticketId: "wt_1" }),
    consumeTicket: async () => ({ ok: true }),
    confirmWrite: async () => {
      gateRuns += 1;
      return true;
    },
  };
  const writes = [];
  const executor = new DeviceExecutor(fakeKernel({ fsWrite: async (p) => { writes.push(p); return { bytes: 1 }; } }), sink, undefined, gate);
  const replies = [];
  await executor.handle({ callId: "c4", tool: "fs.write", args: { path: "/data/other/x.txt", data: "AA==" } }, (o) => replies.push(o));
  assert.equal(replies[0].code, "device/scope-not-granted");
  assert.equal(gateRuns, 0);
  assert.equal(writes.length, 0);
});

test("native kernel re-reads roots once the TTL expires (SAF grant added mid-session)", async () => {
  const clock = { at: 0 };
  const granted = ["/data/app/files"];
  const native = {
    devicePermissionStates: async () => [{ id: "fs.read", v: 1, state: "granted", granted: [...granted] }],
    ensureDevicePermission: async () => true,
    deviceFsList: async (root) => [{ name: root, kind: "directory" }],
    deviceFsRead: async () => ({ data: "", bytes: 0, eof: true }),
    deviceMediaRecent: async () => [],
    deviceCalendarUpcoming: async () => [],
  };
  const kernel = createNativeDeviceKernel(native, { rootsTtlMs: 0, now: () => clock.at });
  const executor = new DeviceExecutor(kernel, recordingSink());
  const list = async (callId, root) => {
    const replies = [];
    await executor.handle({ callId, tool: "fs.list", args: { root } }, (o) => replies.push(o));
    return replies[0];
  };

  // Nothing read yet ⇒ empty (fail-closed), not "everything is allowed".
  assert.deepEqual(kernel.fsRoots(), []);
  assert.equal((await list("r1", "/data/app/files")).ok, true);
  assert.equal((await list("r2", "/data/app/other")).code, "device/scope-not-granted");

  granted.push("/data/app/other");
  clock.at += 10;
  const after = await list("r3", "/data/app/other");
  assert.equal(after.ok, true);
  assert.deepEqual(kernel.fsRoots(), ["/data/app/files", "/data/app/other"]);
});

test("native kernel immediately refreshes explicit permission probes despite a positive TTL", async () => {
  const clock = { at: 0 };
  const granted = ["/data/app/files"];
  const native = {
    devicePermissionStates: async () => [{ id: "fs.read", v: 1, state: "granted", granted: [...granted] }],
    ensureDevicePermission: async () => true,
    deviceFsList: async () => [],
    deviceFsRead: async () => ({ data: "", bytes: 0, eof: true }),
    deviceMediaRecent: async () => [],
    deviceCalendarUpcoming: async () => [],
  };
  const kernel = createNativeDeviceKernel(native, { rootsTtlMs: 2000, now: () => clock.at });
  await kernel.refreshFsRoots();
  assert.deepEqual(kernel.fsRoots(), ["/data/app/files"]);

  granted.push("/data/app/other");
  clock.at += 100;
  await kernel.refreshFsRoots(); // explicit probes observe grants inside the TTL
  assert.deepEqual(kernel.fsRoots(), ["/data/app/files", "/data/app/other"]);

  clock.at += 5000;
  await kernel.refreshFsRoots(); // TTL expired: re-read
  assert.deepEqual(kernel.fsRoots(), ["/data/app/files", "/data/app/other"]);
});

// ---------------------------------------------------------------------------
// bridge scope rules
// ---------------------------------------------------------------------------

test("scopeCovers: exact, wildcard, and path-prefix semantics", () => {
  assert.equal(scopeCovers("fs.read:/DCIM", "fs.read:/DCIM"), true);
  assert.equal(scopeCovers("fs.read:/DCIM", "fs.read:/DCIM/Camera/x.jpg"), true);
  assert.equal(scopeCovers("fs.read:/DCIM", "fs.read:/DCIM-evil"), false);
  assert.equal(scopeCovers("fs.read:*", "fs.read:/anything"), true);
  assert.equal(scopeCovers("fs.read:/DC", "fs.read:/DCIM"), false);
  assert.equal(scopeCovers("calendar.read:*", "calendar.read:*"), true);
});

// ---------------------------------------------------------------------------
// wire frames
// ---------------------------------------------------------------------------

test("parseInboundFrame accepts phone res / device result / progress", () => {
  const res = parseInboundFrame(JSON.stringify({ t: "res", id: "h_abc", ok: true, value: { accepted: true } }));
  assert.equal(res.t, "res");

  const result = parseInboundFrame(
    JSON.stringify({ t: "device/tool/result", callId: "dc_1", ok: false, error: { code: "device/permission-denied", message: "x", retryable: false } }),
  );
  assert.equal(result.t, "device/tool/result");
  assert.equal(result.error.code, "device/permission-denied");

  const progress = parseInboundFrame(JSON.stringify({ t: "device/tool/progress", callId: "dc_1", seq: 0, phase: "reading", done: 5 }));
  assert.equal(progress.t, "device/tool/progress");
  assert.equal(progress.done, 5);
});

test("parseInboundFrame rejects a failed result without an error body", () => {
  assert.throws(() => parseInboundFrame(JSON.stringify({ t: "device/tool/result", callId: "dc_1", ok: false })));
});
