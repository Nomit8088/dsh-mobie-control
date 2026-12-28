import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compileFunction } from "node:vm";
import test from "node:test";
import ts from "typescript";
import { resourceMime } from "../src/preview/model.ts";

const source = readFileSync(new URL("../src/personal/sensitive/android-save.ts", import.meta.url), "utf8");
const load = compileFunction(ts.transpileModule(source, { compilerOptions: {
  module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
} }).outputText, ["exports", "require"]);

function fixture(fault) {
  const events = [], exports = {};
  const file = { uri: "content://fixture/tree/primary/document/primary%3Afile.png", exists: true, size: 0,
    open(mode) { events.push(["open-output", mode]); }, delete() { events.push("delete-output"); } };
  const directory = {
    uri: fault === "route" ? "file:///fixture" : "content://fixture/tree/primary",
    createFile(name, mime) { events.push(["create-output", name, mime]); return file; },
  };
  class Temp {
    constructor(cache, name) { events.push(["temp", cache, name]); }
    create(options) {
      assert.equal(options.overwrite, false);
      if (fault === "collision") throw Error("exists");
      this.exists = true;
    }
    open(mode) {
      assert.equal(mode, "rw");
      if (fault === "open") throw Error("cannot open");
      return { size: fault === "size" ? 1 : 0, offset: 0,
        writeBytes: () => { assert.equal(this.exists, false); events.push("write"); }, close: () => events.push("closed") };
    }
    delete() {
      events.push("unlink");
      if (fault === "unlink") throw Error("cannot unlink");
      if (fault !== "still-linked") this.exists = false;
    }
  }
  const modules = {
    "expo-crypto": { randomUUID: () => "random-name" },
    "expo-file-system": { Directory: class { constructor(uri) { assert.equal(uri, directory.uri); return directory; } },
      File: Temp, FileMode: { ReadWrite: "rw", WriteOnly: "w" }, Paths: { cache: "private" } },
    "../../preview/model.ts": { resourceMime },
  };
  load(exports, name => modules[name]);
  let live = true;
  const client = { binding: { keyRef: "local" }, connectionId: "active", check() { if (!live) throw Error("retired"); },
    native: { async pickPersonalExportDirectory(ref, connection) {
      assert.equal(ref, "local"); assert.equal(connection, "active");
      events.push("pick");
      if (fault === "stale") live = false;
      return fault === "cancel" ? null : directory.uri;
    } } };
  if (fault === "missing") delete client.native.pickPersonalExportDirectory;
  return { events, file, choose: () => exports.choosePersonalDestination(client, "private.png") };
}

test("A04 the private Android scratch name disappears before the first byte, with no remote filename in cache", async () => {
  const f = fixture(), out = await f.choose();
  assert.deepEqual(f.events, ["pick"]);
  const handle = out.stage();
  await handle.writeBytes(Uint8Array.of(42));
  assert.deepEqual(f.events, ["pick", ["temp", "private", "cetus-random-name"], "unlink", "write"]);
  const doc = out.create();
  doc.open(); doc.delete(); handle.close();
  assert.deepEqual(f.events.slice(-4), [["create-output", "private.png", "image/png"], ["open-output", "w"], "delete-output", "closed"]);
});

test("A04 cancelled picker and unexpected destination never open a scratch file or document", async () => {
  for (const fault of ["cancel", "route", "stale", "missing"]) {
    const f = fixture(fault);
    await assert.rejects(f.choose());
    assert.deepEqual(f.events, fault === "missing" ? [] : ["pick"]);
  }
});

test("A04 an unverifiable document, tree root or different provider must never be opened or removed", async () => {
  for (const patch of [{ exists: false }, { size: 4 }, ...["content://fixture/tree/primary", "content://other/tree/primary/document/id",
    "content://fixture/tree/primary/document/primary", "content://fixture/tree/primary/document/%70rimary",
    "content://fixture/tree/other/document/id", "content://fixture/tree/primary/document/id?x=1"].map(uri => ({ uri }))]) {
    const f = fixture(), out = await f.choose();
    Object.assign(f.file, patch);
    assert.throws(() => out.create(), /cleanup-unknown/);
    assert.ok(!f.events.includes("delete-output") && !f.events.some(e => e[0] === "open-output"));
  }
  const f = fixture(), out = await f.choose(), doc = out.create();
  f.file.exists = false;
  assert.throws(() => doc.delete(), /cleanup-unknown/);
  assert.ok(!f.events.includes("delete-output"));
});

test("A04 failure to open or unlink private storage stops before content, a collision never removes another file", async () => {
  for (const fault of ["collision", "open", "unlink", "still-linked", "size"]) {
    const f = fixture(fault), out = await f.choose();
    assert.throws(() => out.stage());
    assert.ok(!f.events.includes("write") && !f.events.some(e => e[0] === "create-output"));
    assert.equal(f.events.includes("closed"), !["collision", "open"].includes(fault));
    if (fault === "collision") assert.ok(!f.events.includes("unlink"));
  }
});
