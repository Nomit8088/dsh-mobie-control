/**
 * Host-side deliverable file reads (protocol §5.11): coordinate resolution,
 * declaration-is-capability authorization, kind detection, limit enforcement
 * and the preview/download purpose gate — exercised against an in-memory
 * filesystem and a minimal session log.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { FileService } from "../src/files.ts";

const WORKSPACE = "D:\\ws";
const OUTSIDE = "C:\\Users\\nomit\\.ssh";

/** In-memory FsTarget: identity is the resolved absolute path. */
function fakeFs(files) {
  const targets = new Map();
  const asTarget = (absolute) => {
    if (!targets.has(absolute)) targets.set(absolute, { __path: absolute });
    return targets.get(absolute);
  };
  const normalize = (path, cwd) => {
    const isAbsolute = /^[A-Za-z]:[\\/]/.test(path) || path.startsWith("/");
    if (isAbsolute) return path.replace(/\//g, "\\").replace(/\\+$/, "");
    return (cwd ?? WORKSPACE) + "\\" + path.replace(/\//g, "\\");
  };
  return {
    resolve: async (path, opts) => asTarget(normalize(path, opts?.cwd)),
    processPath: (target) => target.__path,
    contains: (parent, child) => {
      const p = parent.__path.endsWith("\\") ? parent.__path : parent.__path + "\\";
      return child.__path === parent.__path || child.__path.startsWith(p);
    },
    stat: async (target) => {
      const file = files.get(target.__path);
      if (file === undefined) return undefined;
      return { version: file.version, type: "file", size: file.bytes.length };
    },
    readByteRange: async (target, range) => {
      const file = files.get(target.__path);
      if (file === undefined) throw new Error("missing " + target.__path);
      return file.bytes.subarray(range.offset, range.offset + range.length);
    },
  };
}

/** Minimal SessionService: pages exactly the requested seq, lists cwd. */
function fakeSessions(events, cwd = WORKSPACE) {
  return {
    page: async (args) => {
      const records = events
        .filter((event) => event.seq >= args.throughSeq && event.seq < (args.beforeSeq ?? Number.MAX_SAFE_INTEGER))
        .map((event) => ({ type: "event", event }));
      // fitPageToBudget keeps oldest-first order; the service re-sorts nothing.
      return { records, hasMore: false };
    },
    list: async () => ({ items: [{ sessionId: "s_1", cwd }] }),
  };
}

function presentedEvent(seq, files, turn = 2) {
  return { type: "deliverables/presented", seq, time: 1, data: { turn, callId: "call_x", files } };
}

const TEXT_BYTES = new TextEncoder().encode("# hello\ndeliverable body\n");

function makeService(files, events, options = {}) {
  return new FileService({
    fs: fakeFs(files),
    sessions: fakeSessions(events),
    limits: {
      chunkBytes: 8,
      maxBytes: 1024,
      previewMaxBytes: 64,
      maxInFlight: 2,
      listMaxItems: 8,
      ...options.limits,
    },
  });
}

const SCOPE = { deviceId: "d1", bindingId: "b1" };

test("stat resolves coordinates to the declared file with inWorkspace", async () => {
  const service = makeService(
    new Map([["D:\\ws\\docs\\report.md", { version: "v1", bytes: TEXT_BYTES }]]),
    [presentedEvent(9, [{ path: "docs/report.md", description: "报告" }])],
  );
  const value = await service.stat(SCOPE, { sessionId: "s_1", target: { seq: 9, index: 0 } });
  assert.equal(value.name, "report.md");
  assert.equal(value.kind, "text");
  assert.equal(value.previewable, true);
  assert.equal(value.inWorkspace, true);
  assert.equal(value.bytes, TEXT_BYTES.length);
  assert.equal(value.version, "v1");
  assert.equal(value.description, undefined); // description lives on the event, not the stat
});

test("stat reports out-of-workspace declarations instead of hiding them", async () => {
  const secret = new TextEncoder().encode("-----BEGIN PRIVATE KEY-----\n");
  const service = makeService(
    new Map([[OUTSIDE + "\\id_rsa", { version: "v9", bytes: secret }]]),
    [presentedEvent(4, [{ path: OUTSIDE + "\\id_rsa" }])],
  );
  const value = await service.stat(SCOPE, { sessionId: "s_1", target: { seq: 4, index: 0 } });
  assert.equal(value.inWorkspace, false);
  assert.equal(value.kind, "text");
  // The threat-model contract: the phone gets the flag and the full path so it
  // can confirm before any byte leaves the machine.
  assert.equal(value.path, OUTSIDE + "\\id_rsa");
});

test("coordinates are the only address: wrong seq/index is not-found", async () => {
  const service = makeService(
    new Map([["D:\\ws\\a.md", { version: "v1", bytes: TEXT_BYTES }]]),
    [presentedEvent(9, [{ path: "a.md" }])],
  );
  await assert.rejects(() => service.stat(SCOPE, { sessionId: "s_1", target: { seq: 8, index: 0 } }), (error) => error.code === "file/not-found");
  await assert.rejects(() => service.stat(SCOPE, { sessionId: "s_1", target: { seq: 9, index: 3 } }), (error) => error.code === "file/not-found");
});

test("undeclared paths are unreachable even when the file exists", async () => {
  const service = makeService(
    new Map([["D:\\ws\\secret.env", { version: "v1", bytes: TEXT_BYTES }]]),
    [presentedEvent(9, [{ path: "a.md" }])], // declares a.md only
  );
  await assert.rejects(() => service.stat(SCOPE, { sessionId: "s_1", target: { seq: 9, index: 0 } }), (error) => error.code === "file/not-found");
});

test("malformed declaration payloads fail closed as not-found", async () => {
  const events = [
    { type: "deliverables/presented", seq: 2, time: 1, data: { turn: "bogus", files: [{ path: "a.md" }] } },
  ];
  const service = makeService(new Map([["D:\\ws\\a.md", { version: "v1", bytes: TEXT_BYTES }]]), events);
  await assert.rejects(() => service.stat(SCOPE, { sessionId: "s_1", target: { seq: 2, index: 0 } }), (error) => error.code === "file/not-found");
});

test("binary kind is detected by NUL sampling, and preview purpose is refused", async () => {
  const binary = new Uint8Array([0x25, 0x50, 0x00, 0x44, 0x46]); // %PDF with NUL
  const service = makeService(new Map([["D:\\ws\\out.pdf", { version: "v1", bytes: binary }]]), [presentedEvent(3, [{ path: "out.pdf" }])]);
  const value = await service.stat(SCOPE, { sessionId: "s_1", target: { seq: 3, index: 0 } });
  assert.equal(value.kind, "binary");
  assert.equal(value.previewable, false);
  await assert.rejects(
    () => service.read(SCOPE, "conn1", { sessionId: "s_1", target: { seq: 3, index: 0 }, purpose: "preview" }),
    (error) => error.code === "file/binary-unsupported",
  );
});

test("read windows: default length, eof semantics and base64 payload", async () => {
  const service = makeService(new Map([["D:\\ws\\a.md", { version: "v1", bytes: TEXT_BYTES }]]), [presentedEvent(5, [{ path: "a.md" }])]);
  const value = await service.read(SCOPE, "conn1", { sessionId: "s_1", target: { seq: 5, index: 0 }, purpose: "preview" });
  assert.equal(value.length, Math.min(8, TEXT_BYTES.length));
  assert.deepEqual(Buffer.from(value.data, "base64"), Buffer.from(TEXT_BYTES.subarray(0, 8)));
  assert.equal(value.eof, 8 >= TEXT_BYTES.length);
  const tail = await service.read(SCOPE, "conn1", { sessionId: "s_1", target: { seq: 5, index: 0 }, offset: TEXT_BYTES.length, length: 8, purpose: "preview" });
  assert.equal(tail.length, 0);
  assert.equal(tail.eof, true); // offset at EOF: empty window, eof true
});

test("over-limit length is refused, never shortened", async () => {
  const service = makeService(new Map([["D:\\ws\\a.md", { version: "v1", bytes: TEXT_BYTES }]]), [presentedEvent(5, [{ path: "a.md" }])]);
  await assert.rejects(
    () => service.read(SCOPE, "conn1", { sessionId: "s_1", target: { seq: 5, index: 0 }, length: 9, purpose: "download" }),
    (error) => error.code === "file/too-large" && error.details.limit === 8,
  );
});

test("whole-file cap refuses before the first window", async () => {
  const service = makeService(new Map([["D:\\ws\\big.bin", { version: "v1", bytes: new Uint8Array(2048) }]]), [presentedEvent(6, [{ path: "big.bin" }])]);
  await assert.rejects(
    () => service.read(SCOPE, "conn1", { sessionId: "s_1", target: { seq: 6, index: 0 }, purpose: "download" }),
    (error) => error.code === "file/too-large",
  );
});

test("expectedVersion mismatch fails as file/conflict, not not-found", async () => {
  const service = makeService(new Map([["D:\\ws\\a.md", { version: "v2", bytes: TEXT_BYTES }]]), [presentedEvent(5, [{ path: "a.md" }])]);
  await assert.rejects(
    () => service.read(SCOPE, "conn1", { sessionId: "s_1", target: { seq: 5, index: 0 }, purpose: "preview", expectedVersion: "v1" }),
    (error) => error.code === "file/conflict",
  );
});

test("stat marks modified and previewable=false beyond the preview budget", async () => {
  const bigText = new Uint8Array(128).fill(0x61); // preview budget is 64
  const service = makeService(new Map([["D:\\ws\\big.md", { version: "v2", bytes: bigText }]]), [presentedEvent(7, [{ path: "big.md" }])]);
  const value = await service.stat(SCOPE, { sessionId: "s_1", target: { seq: 7, index: 0 }, expectedVersion: "v1" });
  assert.equal(value.kind, "text");
  assert.equal(value.previewable, false);
  assert.equal(value.modified, true);
});

test("empty scope is refused (defense in depth for future relay paths)", async () => {
  const service = makeService(new Map([["D:\\ws\\a.md", { version: "v1", bytes: TEXT_BYTES }]]), [presentedEvent(5, [{ path: "a.md" }])]);
  await assert.rejects(
    () => service.stat({ deviceId: "", bindingId: "" }, { sessionId: "s_1", target: { seq: 5, index: 0 } }),
    (error) => error.code === "protocol/not-authenticated",
  );
});

test("file/list folds declarations and keeps the newest per path", async () => {
  const events = [
    presentedEvent(1, [{ path: "docs/a.md", description: "旧版" }]),
    presentedEvent(2, [{ path: "docs/b.md" }]),
    presentedEvent(3, [{ path: "docs/a.md", description: "新版" }]),
    { type: "assistant/message", seq: 4, time: 1, data: {} },
  ];
  const files = new Map([
    ["D:\\ws\\docs\\a.md", { version: "v1", bytes: TEXT_BYTES }],
    ["D:\\ws\\docs\\b.md", { version: "v1", bytes: TEXT_BYTES }],
  ]);
  const service = makeService(files, events);
  const value = await service.list(SCOPE, { sessionId: "s_1" });
  assert.equal(value.items.length, 2);
  const a = value.items.find((item) => item.name === "a.md");
  assert.equal(a.seq, 3); // newest declaration wins
  assert.equal(a.description, "新版");
  assert.equal(a.inWorkspace, true);
  assert.equal(a.kind, "text");
});

test("file/list keeps absent files visible with absent:true", async () => {
  const service = makeService(new Map(), [presentedEvent(2, [{ path: "gone.md" }])]);
  const value = await service.list(SCOPE, { sessionId: "s_1" });
  assert.equal(value.items.length, 1);
  assert.equal(value.items[0].absent, true);
});

test("read is serialized by the per-connection window cap", async () => {
  const files = new Map([["D:\\ws\\a.md", { version: "v1", bytes: TEXT_BYTES }]]);
  let inFlight = 0;
  let peak = 0;
  const service = new FileService({
    fs: {
      ...fakeFs(files),
      readByteRange: async (target, range, signal) => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 5));
        inFlight -= 1;
        return files.get(target.__path).bytes.subarray(range.offset, range.offset + range.length);
      },
    },
    sessions: fakeSessions([presentedEvent(5, [{ path: "a.md" }])]),
    limits: { chunkBytes: 8, maxBytes: 1024, previewMaxBytes: 64, maxInFlight: 2, listMaxItems: 8 },
  });
  await Promise.all([
    service.read(SCOPE, "conn1", { sessionId: "s_1", target: { seq: 5, index: 0 }, purpose: "preview" }),
    service.read(SCOPE, "conn1", { sessionId: "s_1", target: { seq: 5, index: 0 }, offset: 8, purpose: "preview" }),
    service.read(SCOPE, "conn1", { sessionId: "s_1", target: { seq: 5, index: 0 }, offset: 16, purpose: "preview" }),
  ]);
  assert.ok(peak <= 2, "window cap respected, peak=" + peak);
});

test("abort cancels only the matching in-flight coordinates", async () => {
  const files = new Map([["D:\\ws\\a.md", { version: "v1", bytes: TEXT_BYTES }]]);
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const service = new FileService({
    fs: {
      ...fakeFs(files),
      readByteRange: (target, range, signal) =>
        new Promise((resolve, reject) => {
          const fail = () => reject(new Error("aborted"));
          // Mirror real fs semantics: an already-aborted signal never fires
          // the event again, so check the state up front.
          if (signal?.aborted) {
            fail();
            return;
          }
          signal?.addEventListener("abort", fail);
          gate.then(() => resolve(files.get(target.__path).bytes.subarray(range.offset, range.offset + range.length)));
        }),
    },
    sessions: fakeSessions([presentedEvent(5, [{ path: "a.md" }])]),
    limits: { chunkBytes: 8, maxBytes: 1024, previewMaxBytes: 64, maxInFlight: 2, listMaxItems: 8 },
  });
  const pending = service.read(SCOPE, "conn1", { sessionId: "s_1", target: { seq: 5, index: 0 }, purpose: "preview" });
  service.abort(SCOPE, "conn1", { sessionId: "s_1", target: { seq: 5, index: 0 } });
  await assert.rejects(() => pending);
  release();
});

test("file/list reports truncated when the page budget runs out with hasMore", async () => {
  // The durable log still holds older records, but MAX_LIST_PAGES is spent:
  // reporting truncated=false here would read as a complete list.
  const filler = { type: "assistant/message", seq: 5, time: 1, data: {} };
  let pages = 0;
  const service = new FileService({
    fs: fakeFs(new Map()),
    sessions: {
      page: async () => {
        pages += 1;
        return { records: [{ type: "event", event: filler }], hasMore: true };
      },
      list: async () => ({ items: [{ sessionId: "s_1", cwd: WORKSPACE }] }),
    },
    limits: { chunkBytes: 8, maxBytes: 1024, previewMaxBytes: 64, maxInFlight: 2, listMaxItems: 8 },
  });
  const value = await service.list(SCOPE, { sessionId: "s_1" });
  assert.equal(value.items.length, 0);
  assert.equal(pages, 10, "stops at the page budget");
  assert.equal(value.truncated, true);
});

test("file/list is not truncated when the log is exhausted", async () => {
  const service = makeService(new Map(), [presentedEvent(2, [{ path: "a.md" }])]);
  const value = await service.list(SCOPE, { sessionId: "s_1" });
  assert.equal(value.truncated, false);
});

test("releaseConnection rejects queued reads instead of parking them forever", async () => {
  let releaseFirst;
  const gate = new Promise((resolve) => (releaseFirst = resolve));
  const files = new Map([
    ["D:\\ws\\a.md", { version: "v1", bytes: TEXT_BYTES }],
    ["D:\\ws\\b.md", { version: "v1", bytes: TEXT_BYTES }],
  ]);
  const base = fakeFs(files);
  const service = new FileService({
    fs: {
      ...base,
      readByteRange: async (target, range) => {
        if (target.__path.endsWith("a.md")) await gate;
        return base.readByteRange(target, range);
      },
    },
    sessions: fakeSessions([presentedEvent(1, [{ path: "a.md" }]), presentedEvent(2, [{ path: "b.md" }])]),
    limits: { chunkBytes: 8, maxBytes: 1024, previewMaxBytes: 64, maxInFlight: 1, listMaxItems: 8 },
  });
  const first = service.read(SCOPE, "conn1", { sessionId: "s_1", target: { seq: 1, index: 0 }, length: 4, purpose: "preview" });
  first.catch(() => {});
  // The semaphore admits one read per connection; this one queues.
  const second = service.read(SCOPE, "conn1", { sessionId: "s_1", target: { seq: 2, index: 0 }, length: 4, purpose: "preview" });
  await Promise.resolve();
  service.releaseConnection("conn1");
  await assert.rejects(() => second, (error) => error.code === "file/unavailable");
  releaseFirst();
  const value = await first;
  assert.equal(value.length, 4);
});
