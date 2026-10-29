import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { base64Encode, SESSION_ATTACHMENT_LIMITS } from "@dsh-mobile/protocol";
import { MessageImageReader } from "../src/attachments/message-images.ts";
import { extractUserAttachments } from "../src/chat/parse.ts";

const data = Uint8Array.from({ length: 25 }, (_, index) => index * 7);
const idOf = bytes => "sha256:" + createHash("sha256").update(bytes).digest("hex");
const id = idOf(data);
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
function windowOf(bytes, args, chunkBytes = 7) {
  const offset = args.offset ?? 0;
  const part = bytes.slice(offset, offset + Math.min(args.length ?? chunkBytes, chunkBytes));
  return { attachmentId: idOf(bytes), mediaType: "image/png", bytes: bytes.length, width: 5, height: 5, offset, length: part.length, data: base64Encode(part), eof: offset + part.length === bytes.length };
}
function harness(overrides = {}) {
  const calls = [];
  const options = { sessionId: "session-a", isCurrent: () => true, read: async args => { calls.push(args); return windowOf(data, args); }, ...overrides };
  return { calls, options, reader: new MessageImageReader(options) };
}

test("durable parser retains only a valid digest and never an event URL/path/data", () => {
  const images = extractUserAttachments({ content: [
    { type: "image", attachment: { attachmentId: id, name: "photo.png", uri: "https://evil", path: "C:/secret", data: "bad", mediaType: "image/png", width: 5, height: 5, bytes: 25 } },
    { type: "image", attachment: { attachmentId: "att_upload123", name: "legacy.png" } },
    { type: "file", attachment: { attachmentId: "file://secret", name: "report.pdf", bytes: 123 } },
  ] });
  assert.deepEqual(images[0], { kind: "image", name: "photo.png", attachmentId: id, mediaType: "image/png", width: 5, height: 5, bytes: 25 });
  assert.equal(images[1].attachmentId, undefined);
  assert.equal(images[2].attachmentId, undefined);
  assert.equal(images[2].bytes, 123);
});

test("reader joins shorter bounded windows, validates digest, caches and deduplicates", async () => {
  const { reader, calls } = harness();
  const a = reader.load(id), b = reader.load(id);
  assert.equal(a, b);
  const expected = "data:image/png;base64," + base64Encode(data);
  assert.equal(await a, expected);
  assert.deepEqual(calls.map(call => call.offset), [0, 7, 14, 21]);
  assert.ok(calls.every(call => call.sessionId === "session-a" && call.attachmentId === id && call.length === SESSION_ATTACHMENT_LIMITS.chunkBytes));
  assert.equal(await reader.load(id), expected);
  assert.equal(calls.length, 4);
});

for (const [name, corrupt] of [
  ["wrong reference", value => ({ ...value, attachmentId: "sha256:" + "0".repeat(64) })],
  ["wrong offset", value => ({ ...value, offset: 1 })],
  ["truncated eof", value => ({ ...value, eof: true })],
  ["empty nonfinal window", value => ({ ...value, length: 0, data: "" })],
  ["unsafe MIME", value => ({ ...value, mediaType: "image/svg+xml" })],
  ["over byte cap", value => ({ ...value, bytes: SESSION_ATTACHMENT_LIMITS.maxBytes + 1 })],
  ["over pixel cap", value => ({ ...value, width: 16384, height: 16384 })],
  ["invalid base64", value => ({ ...value, data: "!!!!" })],
]) test("reader refuses " + name, async () => {
  const { reader } = harness({ read: async args => corrupt(windowOf(data, args)) });
  await assert.rejects(reader.load(id));
});

test("reader rejects changing metadata between windows", async () => {
  const { reader } = harness({ read: async args => ({ ...windowOf(data, args), width: args.offset ? 6 : 5 }) });
  await assert.rejects(reader.load(id), /已变化/);
});

test("reader verifies the full canonical image digest before publishing", async () => {
  const { reader } = harness({ read: async args => {
    const value = windowOf(data, args); const corrupted = data.slice(value.offset, value.offset + value.length); corrupted[0] ^= 1;
    return { ...value, data: base64Encode(corrupted) };
  } });
  await assert.rejects(reader.load(id), /完整性/);
});

test("reader discards a late response after a binding/session/connection change", async () => {
  const held = deferred(); let current = true;
  const { reader, calls } = harness({ isCurrent: () => current, read: async args => { calls.push(args); await held.promise; return windowOf(data, args); } });
  const pending = reader.load(id);
  await Promise.resolve(); current = false; held.resolve();
  await assert.rejects(pending, /已变化/);
  await assert.rejects(reader.load(id), /已变化/);
  assert.equal(calls.length, 1);
});

test("clear rejects queued work and prevents active publication, then permits a fresh load", async () => {
  const held = deferred(); let hold = true;
  const { reader } = harness({ maxConcurrent: 1, read: async args => { if (hold) await held.promise; return windowOf(data, args); } });
  const first = reader.load(id);
  const second = reader.load(idOf(Uint8Array.of(1)));
  const firstRejects = assert.rejects(first, /已变化/);
  const secondRejects = assert.rejects(second, /取消/);
  await Promise.resolve(); reader.clear(); hold = false; held.resolve();
  await Promise.all([firstRejects, secondRejects]);
  assert.match(await reader.load(id), /^data:image\/png;base64,/);
});

test("LRU evicts encoded strings by budget and failed reads can retry", async () => {
  const dataB = Uint8Array.of(9, 8, 7), idB = idOf(dataB); let fail = true; const calls = [];
  const cacheBytes = ("data:image/png;base64," + base64Encode(data)).length * 2;
  const reader = new MessageImageReader({ sessionId: "a", isCurrent: () => true, cacheBytes, read: async args => {
    calls.push(args.attachmentId);
    if (fail) { fail = false; throw new Error("network failed"); }
    return windowOf(args.attachmentId === id ? data : dataB, args, 100);
  } });
  await assert.rejects(reader.load(id), /network/);
  await reader.load(id); await reader.load(idB); await reader.load(id);
  assert.equal(calls.filter(call => call === id).length, 3);
});

test("concurrent image reads have two slots and queued work checks live scope", async () => {
  let current = true, active = 0, peak = 0; const held = deferred(); const calls = [];
  const ids = [Uint8Array.of(1), Uint8Array.of(2), Uint8Array.of(3)].map(idOf);
  const reader = new MessageImageReader({ sessionId: "a", isCurrent: () => current, read: async args => {
    calls.push(args); active += 1; peak = Math.max(peak, active); await held.promise; active -= 1;
    return windowOf(Uint8Array.of(ids.indexOf(args.attachmentId) + 1), args);
  } });
  const results = ids.map(value => reader.load(value));
  const rejects = results.map(result => assert.rejects(result, /已变化/));
  await Promise.resolve(); assert.equal(calls.length, 2); current = false; held.resolve();
  await Promise.all(rejects); assert.equal(peak, 2); assert.equal(calls.length, 2);
});

test("invalid upload IDs/paths never dispatch a read", async () => {
  const { reader, calls } = harness();
  for (const input of ["att_upload123", "file:///x", "https://x", "sha256:" + "A".repeat(64)]) await assert.rejects(reader.load(input), /无效/);
  assert.equal(calls.length, 0);
});

test("one image leaving the list does not cancel another consumer of the same digest", async () => {
  const held = deferred(), a = new AbortController(), b = new AbortController();
  const { reader, calls } = harness({ read: async args => { calls.push(args); await held.promise; return windowOf(data, args, 100); } });
  const first = reader.load(id, a.signal), second = reader.load(id, b.signal);
  const rejected = assert.rejects(first, /取消/);
  await Promise.resolve(); a.abort(); held.resolve(); await rejected;
  assert.match(await second, /^data:image\/png;base64,/);
  assert.equal(calls.length, 1);
});

test("scrolling away cancels queued images and stops old downloads after their current window", async () => {
  const held = deferred(), active = new AbortController(), queued = new AbortController(); const calls = [];
  const other = Uint8Array.of(1), otherId = idOf(other);
  const reader = new MessageImageReader({ sessionId: "a", isCurrent: () => true, maxConcurrent: 1, read: async args => {
    calls.push(args); if (args.attachmentId === id) { await held.promise; return windowOf(data, args); }
    return windowOf(other, args);
  } });
  const first = reader.load(id, active.signal), second = reader.load(otherId, queued.signal);
  const rejects = [assert.rejects(first, /取消/), assert.rejects(second, /取消/)];
  await Promise.resolve(); active.abort(); queued.abort();
  const fresh = reader.load(otherId); held.resolve();
  await Promise.all(rejects); await fresh;
  assert.deepEqual(calls.map(args => [args.attachmentId, args.offset]), [[id, 0], [otherId, 0]]);
});

test("an already cancelled consumer never dispatches or adopts cached bytes", async () => {
  const { reader, calls } = harness(); const controller = new AbortController(); controller.abort();
  await assert.rejects(reader.load(id, controller.signal), /取消/); assert.equal(calls.length, 0);
  await reader.load(id); const count = calls.length;
  await assert.rejects(reader.load(id, controller.signal), /取消/); assert.equal(calls.length, count);
});
