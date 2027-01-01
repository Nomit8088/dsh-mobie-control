/**
 * Host-side deliverable file reads (protocol §5.11): coordinate resolution,
 * declaration-is-capability authorization, kind detection, limit enforcement
 * and the preview/download purpose gate — exercised against an in-memory
 * filesystem and a minimal session log.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from 'node:path';

import { FileService } from "../src/files.ts";
import { SessionService } from "../src/sessions.ts";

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

/** The host reads up to the inclusive cut, excluding beforeSeq, and returns a chronological page. */
function fakeSessions(events, pageRequests) {
  const indexed = new Map(events.map(event => [event.seq, event]));
  events = Array.from({ length: (events.at(-1)?.seq ?? -1) + 1 }, (_, seq) => indexed.get(seq) ?? { type: 'step/end', seq, time: 1, data: {} });
  return new SessionService({
    events: async (args) => {
      pageRequests?.push(args);
      const cursor = args.throughSeq ?? events.at(-1)?.seq ?? -1;
      assert.ok(cursor <= (events.at(-1)?.seq ?? -1), "the host rejects a cut beyond the observed end");
      const eligible = events.filter((event) => event.seq <= cursor && event.seq < (args.beforeSeq ?? Infinity));
      let start = 0;
      let messages = 0;
      for (let index = eligible.length - 1; index >= 0; index -= 1) {
        const event = eligible[index];
        if ((event.type === "assistant/message" || event.type === "user/message") && event.surfaceOp === "append") {
          messages += 1;
          if (messages >= (args.maxMessages ?? 50)) {
            start = index;
            break;
          }
        }
      }
      const records = eligible.slice(start).map((event) => ({ type: "event", event }));
      return { records, cursor, hasMore: start > 0 };
    },
    list: async () => ({ items: [{ sessionId: "s_1", cwd: WORKSPACE }] }),
  });
}

function presentedEvent(seq, files, turn = 2) {
  return { type: "deliverables/presented", seq, time: 1, data: { turn, callId: "call_x", files } };
}

function messageEvents(fromSeq, count) {
  return Array.from({ length: count }, (_, index) => ({
    type: "assistant/message", seq: fromSeq + index, time: 1, data: {}, surfaceOp: "append",
  }));
}

const TEXT_BYTES = new TextEncoder().encode("# hello\ndeliverable body\n");

function makeService(files, events, options = {}) {
  return new FileService({
    workspaceRoot: async () => WORKSPACE,
    fs: fakeFs(files),
    sessions: fakeSessions(events, options.pageRequests),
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

test("W0 S009/S011/S018/S038/S039 identical declarations on two hosts do not pin bytes or permission", async () => {
  const log = [presentedEvent(3, [{ path: "sales.csv" }])];
  const a = { version: "v1", bytes: Buffer.from("east") }, b = { version: "v1", bytes: Buffer.from("all") };
  const host = file => makeService(new Map([[`${WORKSPACE}\\sales.csv`, file]]), log);
  const mac = host(a), win = host(b), args = { sessionId: "s_1", target: { seq: 3, index: 0 }, expectedVersion: "v1" };
  for (const [service, expected] of [[mac, "east"], [win, "all"]]) {
    const read = await service.read(SCOPE, "conn", args);
    assert.equal(Buffer.from(read.data, "base64").toString(), expected);
    assert.equal(read.eof, true);
  }
  Object.assign(a, { version: "v2", bytes: Buffer.from("new") });
  assert.equal((await mac.stat(SCOPE, args)).modified, true);
  await assert.rejects(mac.read(SCOPE, "conn", args), { code: "file/conflict" });
  const readBytes = win.fs.readByteRange;
  let allowed = true;
  win.fs.readByteRange = async (...input) => { const bytes = await readBytes(...input); allowed = false; return bytes; };
  await assert.rejects(win.read({ ...SCOPE, authorize() { if (!allowed) throw Error("revoked"); } }, "conn", args), /revoked/);
});

test("stat uses the exact history cut and original file index", async () => {
  const pageRequests = [];
  const service = makeService(
    new Map([["D:\\ws\\docs\\report.md", { version: "v1", bytes: TEXT_BYTES }]]),
    [
      presentedEvent(0, [{ path: "docs/report.md" }]),
      presentedEvent(9, [null, { path: "docs/report.md", description: "报告" }]),
      presentedEvent(10, [{ path: "later.md" }]),
    ],
    { pageRequests },
  );
  const value = await service.stat(SCOPE, { sessionId: "s_1", target: { seq: 9, index: 1 } });
  const original = await service.stat(SCOPE, { sessionId: "s_1", target: { seq: 0, index: 0 } });
  assert.deepEqual(original, value);
  assert.deepEqual(pageRequests, [
    { address: { kind: "session", sessionId: "s_1" }, throughSeq: 9, beforeSeq: 10, maxMessages: 1 },
    { address: { kind: "session", sessionId: "s_1" }, throughSeq: 0, beforeSeq: 1, maxMessages: 1 },
  ]);
  assert.equal(value.name, "report.md");
  assert.equal(value.kind, "text");
  assert.equal(value.previewable, true);
  assert.equal(value.inWorkspace, true);
  assert.equal(value.bytes, TEXT_BYTES.length);
  assert.equal(value.version, "v1");
  assert.equal(value.description, undefined); // description lives on the event, not the stat
});

test("relative declarations never fall back to the host cwd when session lookup fails", async () => {
  const sessions = fakeSessions([presentedEvent(5, [{ path: "a.md" }, { path: "/absolute.md" }])]);
  sessions.list = async () => { throw new Error("session list unavailable"); };
  const file = { version: "v1", bytes: TEXT_BYTES };
  const fs = fakeFs(new Map([[WORKSPACE + "\\a.md", file], ["\\absolute.md", file]]));
  const resolved = [];
  const resolve = fs.resolve;
  fs.resolve = (path, options) => { resolved.push(path); return resolve(path, options); };
  const service = new FileService({ fs, sessions });
  const args = { sessionId: "s_1", target: { seq: 5, index: 0 } };
  await assert.rejects(service.read(SCOPE, "c1", args), { code: "file/not-found" });
  await assert.rejects(service.locate(SCOPE, args), { code: "file/not-found" });
  await assert.rejects(service.declaredTarget(SCOPE, args), { code: "file/not-found" });
  assert.deepEqual(resolved, []);
  assert.equal((await service.stat(SCOPE, { ...args, target: { seq: 5, index: 1 } })).version, "v1");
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
  assert.equal(value.path, OUTSIDE + "\\id_rsa");
  const args = { sessionId: 's_1', target: { seq: 4, index: 0 } };
  const shared = { ...SCOPE, requireWorkspace: true };
  assert.equal((await service.stat(shared, args)).inWorkspace, false);
  await assert.rejects(service.read(shared, 'c', args), { code: 'permission/denied' });
  await assert.rejects(service.locate(shared, args), { code: 'permission/denied' });
  const first = await service.read(SCOPE, 'c', args);
  assert.deepEqual(Buffer.from(first.data, 'base64'), Buffer.from(secret.subarray(0, 8)));
});

test("coordinates are the only address: wrong seq/index is not-found", async () => {
  const service = makeService(
    new Map([["D:\\ws\\a.md", { version: "v1", bytes: TEXT_BYTES }]]),
    [presentedEvent(9, [{ path: "a.md" }]), ...messageEvents(11, 1)],
  );
  await assert.rejects(() => service.stat(SCOPE, { sessionId: "s_1", target: { seq: 10, index: 0 } }), (error) => error.code === "file/not-found");
  await assert.rejects(() => service.stat(SCOPE, { sessionId: "s_1", target: { seq: 11, index: 0 } }), (error) => error.code === "file/not-found");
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

test("empty connection scope is refused", async () => {
  const service = makeService(new Map([["D:\\ws\\a.md", { version: "v1", bytes: TEXT_BYTES }]]), [presentedEvent(5, [{ path: "a.md" }])]);
  await assert.rejects(
    () => service.stat({ deviceId: "", bindingId: "" }, { sessionId: "s_1", target: { seq: 5, index: 0 } }),
    (error) => error.code === "protocol/not-authenticated",
  );
});

test("file/list starts at the observed end and deduplicates paths across exclusive pages", async () => {
  const pageRequests = [];
  const events = [
    presentedEvent(1, [{ path: "docs/a.md", description: "旧版" }]),
    presentedEvent(2, [{ path: "docs/b.html" }]),
    ...messageEvents(3, 200),
    presentedEvent(203, [null, { path: "docs/a.md", description: "新版" }]),
  ];
  const files = new Map([
    ["D:\\ws\\docs\\a.md", { version: "v1", bytes: TEXT_BYTES }],
    ["D:\\ws\\docs\\b.html", { version: "v1", bytes: TEXT_BYTES }],
  ]);
  const service = makeService(files, events, { pageRequests });
  const value = await service.list(SCOPE, { sessionId: "s_1", maxItems: 2 });
  assert.deepEqual(pageRequests.slice(0, 2), [
    { address: { kind: "session", sessionId: "s_1" }, maxMessages: 200 },
    { address: { kind: "session", sessionId: "s_1" }, throughSeq: 203, beforeSeq: 3, maxMessages: 200 },
  ]);
  assert.deepEqual(value.items.map(({ name, seq, index }) => ({ name, seq, index })), [
    { name: "a.md", seq: 203, index: 1 },
    { name: "b.html", seq: 2, index: 0 },
  ]);
  const [markdown] = value.items;
  assert.equal(markdown.description, "新版");
  assert.equal(markdown.inWorkspace, true);
  assert.equal(markdown.kind, "text");
  assert.equal(value.truncated, false);
});

test("file/list spends the item budget on the newest unique paths", async () => {
  const service = makeService(new Map(), [
    presentedEvent(1, [{ path: "older.md" }, { path: "another.md" }]),
    presentedEvent(2, [{ path: "latest.md" }, { path: "latest.md" }]),
  ]);
  const value = await service.list(SCOPE, { sessionId: "s_1", maxItems: 2 });
  assert.deepEqual(value.items.map(({ name, seq }) => ({ name, seq })), [
    { name: "latest.md", seq: 2 },
    { name: "older.md", seq: 1 },
  ]);
  assert.equal(value.truncated, true);
});

test("file/list scans past an exactly full page before treating repeats as complete", async () => {
  const service = makeService(new Map(), [
    presentedEvent(0, [{ path: "a.md" }]),
    ...messageEvents(1, 200),
    presentedEvent(201, [{ path: "a.md" }]),
  ]);
  const value = await service.list(SCOPE, { sessionId: "s_1", maxItems: 1 });
  assert.deepEqual(value.items.map(({ seq }) => seq), [201]);
  assert.equal(value.truncated, false);
});

test("file/list of an empty session is complete", async () => {
  const service = makeService(new Map(), []);
  assert.deepEqual(await service.list(SCOPE, { sessionId: "s_1" }), {
    sessionId: "s_1", workspaceRoot: WORKSPACE, items: [], truncated: false,
  });
});

test("file/list keeps absent files visible with absent:true", async () => {
  const service = makeService(new Map(), [presentedEvent(2, [{ path: "gone.md" }])]);
  const value = await service.list(SCOPE, { sessionId: "s_1" });
  assert.equal(value.items.length, 1);
  assert.equal(value.items[0].absent, true);
});

test('file reads reject replacement links, unknown freshness and size changes before publication', async () => {
  const fs = fakeFs(new Map([[WORKSPACE + '\\a.md', { version: '1', bytes: TEXT_BYTES }]]));
  const sessions = fakeSessions([presentedEvent(5, [{ path: 'a.md' }])]);
  const args = { sessionId: 's_1', target: { seq: 5, index: 0 } };
  const file = new FileService({ fs, sessions, workspaceRoot: async () => WORKSPACE });
  // The in-memory filesystem uses Windows keys, the host returns native process paths.
  fs.processPath = () => resolve(WORKSPACE, 'a.md');
  fs.lstat = async () => ({ type: 'symlink' });
  await assert.rejects(file.read(SCOPE, 'conn', args), { code: 'file/not-regular-file' });
  fs.lstat = async () => ({ type: 'file' });
  fs.stat = async () => ({ type: 'file', size: TEXT_BYTES.length });
  await assert.rejects(file.read(SCOPE, 'conn', args), { code: 'file/unavailable' });
  let size = TEXT_BYTES.length;
  fs.stat = async () => ({ type: 'file', version: '1', size: size++ });
  await assert.rejects(file.stat(SCOPE, args), { code: 'file/conflict' });
  fs.stat = async () => ({ type: 'file', version: '1', size: TEXT_BYTES.length });
  let replacement = false;
  fs.lstat = async () => ({ type: replacement ? 'symlink' : 'file' });
  fs.readByteRange = async (_target, {offset, length}) => {
    replacement = true;
    return TEXT_BYTES.subarray(offset, offset + length);
  };
  await assert.rejects(file.read(SCOPE, 'conn', args), { code: 'file/not-regular-file' });
});

test("read is serialized by the per-connection window cap", async () => {
  const files = new Map([["D:\\ws\\a.md", { version: "v1", bytes: TEXT_BYTES }]]);
  let inFlight = 0;
  let peak = 0;
  const service = new FileService({
    workspaceRoot: async () => WORKSPACE,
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
    workspaceRoot: async () => WORKSPACE,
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

test("file/list reports whether history remains at the page limit", async () => {
  for (const [messageCount, truncated] of [[2000, false], [2001, true]]) {
    const pageRequests = [];
    const service = makeService(new Map(), messageEvents(0, messageCount), { pageRequests });
    const value = await service.list(SCOPE, { sessionId: "s_1" });
    assert.equal(value.items.length, 0);
    assert.equal(pageRequests.length, 10);
    assert.equal(value.truncated, truncated);
  }
});

test("file/list stops and reports partial history if the cursor cannot advance", async () => {
  const record = { type: "event", event: messageEvents(5, 1)[0] };
  for (const [pages, expectedCalls] of [[[record], 2], [[], 1]]) {
    const pageRequests = [];
    const service = new FileService({
      fs: fakeFs(new Map()),
      sessions: {
        page: async (request) => {
          pageRequests.push(request);
          return { records: pages, hasMore: true };
        },
        list: async () => ({ items: [{ sessionId: "s_1", cwd: WORKSPACE }] }),
      },
    });
    const value = await service.list(SCOPE, { sessionId: "s_1" });
    assert.equal(pageRequests.length, expectedCalls);
    assert.deepEqual(value.items, []);
    assert.equal(value.truncated, true);
  }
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
    workspaceRoot: async () => WORKSPACE,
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
