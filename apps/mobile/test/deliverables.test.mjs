/**
 * Deliverable preview coverage (protocol §5.11, S16):
 *  - `extractPresentedFiles` validation mirrors the official Web client;
 *  - base64 window decode (the host returns padded standard base64);
 *  - cache LRU eviction plan + key material;
 *  - the reducer turns `deliverables/presented` into deliverable cards
 *    WITHOUT counting them as unknown events (the pre-fix behaviour was a
 *    silent drop, so these cases pin the regression).
 */
import test from "node:test";
import assert from "node:assert/strict";

import { extractPresentedFiles, presentedBasename, presentedExt, isSilentEventType } from "../src/chat/parse.ts";
import { createChatReducer } from "../src/chat/reducer.ts";
import { decodeBase64, downloadDeliverable, purposeForKind } from "../src/preview/reader.ts";
import { cacheKeyMaterial, evictionPlan, DeliverableCache, promoteCachedPart } from "../src/preview/cache.ts";

function presentedData(files, turn = 3) {
  return { turn, callId: "call_1", files };
}

test("extractPresentedFiles accepts a valid declaration", () => {
  const views = extractPresentedFiles(presentedData([{ path: "D:\\work\\docs\\report.md", description: "调研报告" }]), 2091);
  assert.equal(views.length, 1);
  assert.equal(views[0].seq, 2091);
  assert.equal(views[0].index, 0);
  assert.equal(views[0].name, "report.md");
  assert.equal(views[0].ext, "md");
  assert.equal(views[0].description, "调研报告");
});

test("basename honors both separators (Windows host)", () => {
  assert.equal(presentedBasename("D:\\a\\b\\note.txt"), "note.txt");
  assert.equal(presentedBasename("/tmp/secret"), "secret");
  assert.equal(presentedBasename("plain.md"), "plain.md");
});

test("ext extraction: dotfiles and empty names degrade to empty ext", () => {
  assert.equal(presentedExt(".gitignore"), "");
  assert.equal(presentedExt("a.tar.GZ"), "gz");
  assert.equal(presentedExt("noext"), "");
});

test("extractPresentedFiles rejects malformed payloads without throwing", () => {
  const bad = [
    undefined,
    null,
    "string",
    { turn: 0, callId: "c", files: [] }, // turn < 1
    { turn: 1.5, callId: "c", files: [] }, // not a safe integer
    { turn: 1, callId: "", files: [] }, // empty callId
    { turn: 1, files: [] }, // no callId
    { turn: 1, callId: "c", files: {} }, // files not an array
    { turn: 1, callId: "c", files: [{ path: "  " }] }, // blank path
    { turn: 1, callId: "c", files: [{ path: "a.md", description: 7 }] }, // non-string description
  ];
  for (const payload of bad) {
    assert.deepEqual(extractPresentedFiles(payload, 1), [], "should return [] for " + JSON.stringify(payload));
  }
});

test("malformed file entries are skipped, valid siblings survive", () => {
  const views = extractPresentedFiles(
    presentedData([{ path: "ok.md" }, { nope: true }, { path: "also-ok.txt", description: "x" }]),
    5,
  );
  assert.equal(views.length, 2);
  assert.equal(views[0].index, 0);
  // Index stays the ORIGINAL array position — it is the host-side coordinate.
  assert.equal(views[1].index, 2);
});

test("deliverables/presented is no longer a silent event type", () => {
  assert.equal(isSilentEventType("deliverables/presented"), false);
  // …while other consumed metadata stays silent.
  assert.equal(isSilentEventType("approval/decided"), true);
});

test("reducer renders a deliverable card and does not count unknown events", () => {
  const reducer = createChatReducer("s_1");
  // Live events require a snapshot first (protocol §6.6); replay both records
  // through the snapshot path, which exercises the same durable switch.
  reducer.applySnapshot(
    {
      cursor: 2,
      hasMore: false,
      projections: {},
      records: [
        { type: "event", event: { type: "turn/start", seq: 1, time: 1, data: {} } },
        { type: "event", event: { type: "deliverables/presented", seq: 2, time: 1_700_000_000_000, data: presentedData([{ path: "/w/report.md" }]) } },
      ],
    },
    "s_1",
  );
  const state = reducer.getState();
  assert.equal(state.unknownEvents, 0);
  const item = state.items.find((entry) => entry.seq === 2);
  assert.ok(item);
  assert.equal(item.kind, "deliverable");
  assert.equal(item.files.length, 1);
  assert.equal(item.files[0].name, "report.md");
});

test("reducer ignores a malformed deliverables event entirely", () => {
  const reducer = createChatReducer("s_1");
  reducer.applySnapshot(
    {
      cursor: 1,
      hasMore: false,
      projections: {},
      records: [{ type: "event", event: { type: "deliverables/presented", seq: 1, time: 1, data: { turn: "x" } } }],
    },
    "s_1",
  );
  const state = reducer.getState();
  assert.equal(state.items.length, 0);
  assert.equal(state.unknownEvents, 0);
});

test("decodeBase64 round-trips padded standard base64", () => {
  assert.deepEqual([...decodeBase64("")], []);
  assert.deepEqual([...decodeBase64("AA==")], [0]);
  assert.deepEqual([...decodeBase64("/w==")], [0xff]);
  assert.deepEqual([...decodeBase64("AAEC")], [0x00, 0x01, 0x02]);
  assert.deepEqual([...decodeBase64("aGVsbG8=")], [...Buffer.from("hello")]);
  assert.deepEqual([...decodeBase64("AA EC\n")], [0x00, 0x01, 0x02]);
});

test("decodeBase64 rejects invalid characters and over-padding", () => {
  assert.throws(() => decodeBase64("A==="));
  assert.throws(() => decodeBase64("A*=="));
});

test("purposeForKind: only text previews", () => {
  assert.equal(purposeForKind("text"), "preview");
  assert.equal(purposeForKind("binary"), "download");
  assert.equal(purposeForKind("unknown"), "download");
  assert.equal(purposeForKind(undefined), "download");
});

test("downloadDeliverable streams ordered windows until eof", async () => {
  const chunks = [
    { offset: 0, length: 3, data: Buffer.from("abc").toString("base64"), eof: false, version: "v1", bytes: 5 },
    { offset: 3, length: 2, data: Buffer.from("de").toString("base64"), eof: true, version: "v1", bytes: 5 },
  ];
  let call = 0;
  const seen = [];
  const api = {
    stat: async () => ({}),
    read: async (args) => {
      const chunk = chunks[call];
      call += 1;
      assert.equal(args.sessionId, "s_1");
      assert.equal(args.target.seq, 7);
      assert.equal(args.length, 3);
      assert.equal(args.offset, call === 1 ? 0 : 3);
      return chunk;
    },
  };
  const outcome = await downloadDeliverable(api, { sessionId: "s_1", seq: 7, index: 0 }, { chunkBytes: 3, purpose: "preview" }, async (chunk, offset) => {
    seen.push([Buffer.from(chunk).toString(), offset]);
  });
  assert.deepEqual(seen, [["abc", 0], ["de", 3]]);
  assert.equal(outcome.received, 5);
  assert.equal(outcome.version, "v1");
});

test("downloadDeliverable honors abort between windows", async () => {
  const controller = new AbortController();
  const api = {
    stat: async () => ({}),
    read: async () => {
      controller.abort();
      return { data: Buffer.from("abc").toString("base64"), eof: false };
    },
  };
  await assert.rejects(
    () => downloadDeliverable(api, { sessionId: "s", seq: 1, index: 0 }, { chunkBytes: 3, purpose: "download", signal: controller.signal }, async () => {}),
    (error) => error.name === "AbortError",
  );
});

test("evictionPlan keeps budget and protects the fresh key", () => {
  const entries = [
    { key: "old", name: "a", ext: "md", bytes: 60, lastAccessMs: 1, verified: true },
    { key: "mid", name: "b", ext: "md", bytes: 30, lastAccessMs: 2, verified: true },
    { key: "new", name: "c", ext: "md", bytes: 30, lastAccessMs: 3, verified: true },
  ];
  assert.deepEqual(evictionPlan(entries, 200), []);
  assert.deepEqual(evictionPlan(entries, 120), []); // exactly at budget: nothing to evict
  // Over budget: evict LRU first ("old", 60B) which alone restores budget.
  assert.deepEqual(evictionPlan(entries, 80), ["old"]);
  assert.deepEqual(evictionPlan(entries, 30), ["old", "mid"]);
  // keepKey protects the newest entry even though it is the largest.
  assert.deepEqual(evictionPlan(entries, 40, "new"), ["old", "mid"]);
});

test("cacheKeyMaterial joins with NUL so path parts cannot forge boundaries", () => {
  const a = cacheKeyMaterial("h1", "s/1", 2, 0, "v1");
  const b = cacheKeyMaterial("h1", "s", 2, 0, "v1");
  assert.equal(a.includes("s/1"), true);
  assert.notEqual(a, b);
});

test("promote waits until the moved file reports its size", async () => {
  const target = { size: 0 };
  const part = {
    exists: true,
    move() {
      return new Promise((resolve) => {
        setTimeout(() => {
          target.size = 18;
          resolve();
        }, 0);
      });
    },
  };
  assert.equal(await promoteCachedPart(part, target), 18);
  await assert.rejects(() => promoteCachedPart({ exists: false, move() {} }, target), /vanished before promote/);
});

// ---------------------------------------------------------------------------
// cache release path ("forget this computer")
// ---------------------------------------------------------------------------

test("raw windows reject changed identities, reordered bytes and false EOF", async () => {
  for (const patch of [{ version: "changed" }, { offset: 2 }, { length: 1 }, { bytes: 5, eof: true }]) {
    const api = { read: async () => ({ offset: 0, length: 3, data: Buffer.from("abc").toString("base64"), bytes: 3, eof: true, version: "v1", ...patch }) };
    await assert.rejects(downloadDeliverable(api, { sessionId: "s", seq: 1, index: 0 }, { chunkBytes: 3, purpose: "download", expectedVersion: "v1" }, async () => {}));
  }
});

test("explicit reload bypasses cache and a size mismatch never promotes a partial", async () => {
  const ops = memoryOps();
  await ops.writeIndex([{ key: "k", name: "a.md", ext: "md", bytes: 3, lastAccessMs: 1, verified: true, version: "v1" }]);
  const cache = new DeliverableCache(ops);
  let calls = 0;
  const api = { read: async () => { calls += 1; return { offset: 0, length: 3, data: Buffer.from("abc").toString("base64"), bytes: 3, eof: true, version: "v1" }; } };
  const ref = { sessionId: "s", seq: 1, index: 0 };
  const meta = { name: "a.md", kind: "text", bytes: 3, version: "v1" };
  await cache.fetch("k", ref, meta, api, { chunkBytes: 3 });
  assert.equal(calls, 0);
  await cache.fetch("k", ref, meta, api, { chunkBytes: 3, skipCache: true });
  assert.equal(calls, 1);
  await assert.rejects(cache.fetch("bad", ref, { ...meta, bytes: 4 }, api, { chunkBytes: 3 }));
  assert.equal(ops.files.has("bad.md"), false);
  assert.equal(ops.files.has("bad.part"), false);
});

function memoryOps() {
  const files = new Map();
  let index = [];
  return {
    files,
    cleared: 0,
    async appendPart(key, chunk) {
      files.set(key + ".part", [...(files.get(key + ".part") ?? []), ...chunk]);
    },
    async discardPart(key) {
      files.delete(key + ".part");
    },
    async promote(key, ext) {
      const bytes = (files.get(key + ".part") ?? []).length;
      files.delete(key + ".part");
      files.set(key + "." + ext, bytes);
      return bytes;
    },
    async readText() {
      return "text";
    },
    async readBytes() {
      return new Uint8Array();
    },
    async removeEntry(key, ext) {
      files.delete(key + "." + ext);
      files.delete(key + ".part");
    },
    async readIndex() {
      return index;
    },
    async writeIndex(entries) {
      index = entries;
    },
    now: () => 1,
  };
}

test("DeliverableCache.clearAll drops entries and the index (fallback path)", async () => {
  const ops = memoryOps();
  await ops.writeIndex([{ key: "k1", name: "a.md", ext: "md", bytes: 3, lastAccessMs: 1, verified: true }]);
  ops.files.set("k1.md", 3);
  const cache = new DeliverableCache(ops);
  assert.equal((await cache.lookup("k1")).key, "k1");

  await cache.clearAll();
  assert.deepEqual(await ops.readIndex(), []);
  assert.equal(ops.files.has("k1.md"), false);
  assert.equal(await cache.lookup("k1"), null); // nothing survives as a verified hit
});

test("DeliverableCache.clearAll prefers the adapter's wholesale wipe", async () => {
  const ops = memoryOps();
  await ops.writeIndex([{ key: "k1", name: "a.md", ext: "md", bytes: 3, lastAccessMs: 1, verified: true }]);
  ops.files.set("k1.md", 3);
  ops.files.set("orphan.part", 9); // in-flight part with no index entry
  ops.clearAll = async () => {
    ops.cleared += 1;
    ops.files.clear();
  };
  const cache = new DeliverableCache(ops);

  await cache.clearAll();
  assert.equal(ops.cleared, 1);
  assert.equal(ops.files.size, 0); // orphaned part removed too
  assert.deepEqual(await ops.readIndex(), []);
  assert.equal(await cache.lookup("k1"), null);
});
