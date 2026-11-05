import test from "node:test";
import assert from "node:assert/strict";
import { createPluginClipboard } from "../src/plugins/clipboard.ts";

const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };

test("copy installs its owner synchronously before dispatch and preserves the original tap deadline", async () => {
  const wait = deferred(), calls = [];
  const clipboard = createPluginClipboard({ setPluginCopyOwner(token) { calls.push(["owner", token]); },
    copyPluginText(text, deadline, token) { calls.push(["copy", text, deadline, token]); return wait.promise; } });
  const pending = clipboard.copy("plugin text", 123_456);
  assert.equal(calls.length, 2); const token = calls[0][1]; assert.equal(typeof token, "string"); assert.ok(token.length > 0);
  assert.deepEqual(calls, [["owner", token], ["copy", "plugin text", 123_456, token]]);
  wait.resolve(); await pending; assert.equal(calls.length, 2);
});

test("retire synchronously clears the owner while an older native clipboard operation is still queued", async () => {
  const wait = deferred(), events = [], writes = []; let activeOwner;
  const clipboard = createPluginClipboard({ setPluginCopyOwner(token) { activeOwner = token; events.push(["owner", token]); },
    async copyPluginText(text, deadline, token) { events.push(["copy", token]); await wait.promise; if (token === activeOwner) writes.push(text); } });
  const old = clipboard.copy("old scope text", 99_999); assert.ok(activeOwner);
  assert.equal(clipboard.retire(), undefined); assert.equal(activeOwner, ""); assert.deepEqual(events.at(-1), ["owner", ""]);
  wait.resolve(); await old; assert.deepEqual(writes, []);
  await clipboard.copy("new explicit tap", 99_999); assert.deepEqual(writes, ["new explicit tap"]);
  clipboard.retire(); assert.equal(activeOwner, "");
});

test("old and missing native methods fail closed without invoking clipboard or installing an owner", async () => {
  for (const shape of ["missing", "old-copy-only", "owner-only"]) {
    const calls = [], native = {};
    if (shape === "old-copy-only") native.copyPluginText = (...args) => { calls.push(["copy", ...args]); return Promise.resolve(); };
    if (shape === "owner-only") native.setPluginCopyOwner = token => calls.push(["owner", token]);
    const clipboard = createPluginClipboard(native);
    await assert.rejects(clipboard.copy("text", 5000), /clipboard unavailable/); assert.deepEqual(calls, []);
    clipboard.retire(); assert.deepEqual(calls, shape === "owner-only" ? [["owner", ""]] : []);
  }
});

test("native clipboard errors are surfaced once with no retry or owner renewal", async () => {
  const calls = [], failure = new Error("native rejected stale tap");
  const clipboard = createPluginClipboard({ setPluginCopyOwner: token => calls.push(["owner", token]),
    copyPluginText: (...args) => { calls.push(["copy", ...args]); return Promise.reject(failure); } });
  await assert.rejects(clipboard.copy("text", 1000), error => error === failure);
  assert.equal(calls.length, 2); assert.equal(calls[1][2], 1000); assert.equal(calls[1][3], calls[0][1]);
  clipboard.retire(); assert.deepEqual(calls.at(-1), ["owner", ""]); assert.equal(calls.filter(call => call[0] === "copy").length, 1);
});

test("failed synchronous owner installation prevents native copy dispatch", async () => {
  let copied = false; const clipboard = createPluginClipboard({ setPluginCopyOwner() { throw new Error("retirement unavailable"); },
    async copyPluginText() { copied = true; } });
  await assert.rejects(clipboard.copy("text", 5000), /retirement unavailable/); assert.equal(copied, false);
});
