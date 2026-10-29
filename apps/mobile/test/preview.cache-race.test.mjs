import test from "node:test";
import assert from "node:assert/strict";
import { DeliverableCache } from "../src/preview/cache.ts";

const ref = { sessionId: "s", seq: 1, index: 0 };
const meta = { name: "a.txt", kind: "text", bytes: 2, version: "v" };
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const reply = (data) => ({ offset: 0, length: data.length, bytes: data.length, eof: true, version: "v", data: Buffer.from(data).toString("base64") });
function ops() {
  let index = [];
  const files = new Map();
  return { files, now: () => 1,
    async readIndex() { return index; }, async writeIndex(next) { index = next; },
    async appendPart(key, data) { files.set(key + ".part", [...(files.get(key + ".part") ?? []), ...data]); },
    async discardPart(key) { files.delete(key + ".part"); },
    async promote(key, ext) { const bytes = files.get(key + ".part") ?? []; files.set(key + "." + ext, bytes); files.delete(key + ".part"); return bytes.length; },
    async removeEntry(key, ext) { files.delete(key + "." + ext); },
    async readText() { return ""; }, async readBytes() { return new Uint8Array(); },
    async clearAll() { files.clear(); },
  };
}

test("same-key replacement waits for cancelled disk transaction cleanup", async () => {
  const store = ops(); const cache = new DeliverableCache(store);
  const pending = deferred(); const started = deferred(); const abort = new AbortController();
  const old = cache.fetch("k", ref, meta, { read: async () => { started.resolve(); return pending.promise; } }, { chunkBytes: 2, signal: abort.signal });
  const oldFailure = assert.rejects(old);
  await started.promise; abort.abort();
  let newReads = 0;
  const newer = cache.fetch("k", ref, meta, { read: async () => { newReads += 1; return reply("BC"); } }, { chunkBytes: 2, skipCache: true });
  await Promise.resolve(); assert.equal(newReads, 0);
  pending.resolve(reply("AA"));
  await oldFailure;
  const result = await newer;
  assert.equal(result.verified, true); assert.equal(result.bytes, 2);
  assert.equal(Buffer.from(store.files.get("k.txt")).toString(), "BC");
});

test("forgetting host invalidates an in-flight download and waits for all writes before wipe", async () => {
  const store = ops(); const cache = new DeliverableCache(store);
  const pending = deferred(); const started = deferred();
  const fetch = cache.fetch("k", ref, meta, { read: async () => { started.resolve(); return pending.promise; } }, { chunkBytes: 2 });
  const failed = assert.rejects(fetch);
  await started.promise;
  const clear = cache.clearAll(); pending.resolve(reply("AA"));
  await Promise.all([failed, clear]);
  assert.equal(store.files.size, 0); assert.equal(await cache.lookup("k"), null);
});

test("disk truncation is refused even when received bytes and source stat agree", async () => {
  const store = ops(); store.promote = async () => 1;
  const cache = new DeliverableCache(store);
  await assert.rejects(cache.fetch("k", ref, meta, { read: async () => reply("AA") }, { chunkBytes: 2 }), /cached deliverable byte count/);
  assert.equal(await cache.lookup("k"), null);
});
