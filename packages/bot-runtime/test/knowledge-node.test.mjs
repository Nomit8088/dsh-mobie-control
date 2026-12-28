import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { KnowledgeNode } from "../lib/knowledge-node.js";
import { getKnowledgeGitRoot } from "../lib/knowledge-git.js";
import { authorizeKnowledge } from "../lib/knowledge-scope.js";
import { ObsidianVaultError } from "../lib/obsidian-git.js";
import { fixture } from "./knowledge-scope-fixture.mjs";
import { git, knowledgeGitFixture } from "./knowledge-git-fixture.mjs";

const request = { path: "notes/same.md" };
const head = cwd => git(cwd, "rev-parse", "HEAD");
const digest = async file => createHash("sha256").update(await readFile(file)).digest("hex");

test("P6 node isolates same-name notes, fast-forwards, rejects stale reads and preserves unpublished work", async t => {
  const a = await knowledgeGitFixture(t, "# alpha\n#onlyA");
  const b = await knowledgeGitFixture(t, "# beta\n#onlyB");
  const { session, binding, current } = fixture();
  session.bindings.push(fixture("obsidian", "b").binding);
  const protectedUrls = [];
  const node = new KnowledgeNode({ async protectKnowledgeGit(url) { protectedUrls.push(url); } });
  let failure, delay;
  const options = { dataDir: a.dataDir, remote: a.remote, notesSubdir: "notes", gitRunner: async command => {
    if (delay) await delay.promise;
    if (failure && ["fetch", "ls-remote"].includes(command.args[0])) throw new ObsidianVaultError(failure);
    return a.gitRunner(command);
  } };
  const cleanup = await node.attach(current, "a", options);
  const removeB = await node.attach(current, "b", { ...options, remote: b.remote, gitRunner: b.gitRunner });
  assert.deepEqual(protectedUrls, [a.remote.url, b.remote.url]);
  const storageKey = authorizeKnowledge(current, "a", "obsidian", "read").key;
  const root = getKnowledgeGitRoot({ ...options, storageKey });
  assert.deepEqual(node.tools(current, "a"), {});
  await Promise.all([node.sync(current, "a"), node.sync(current, "b")]);
  const tools = node.tools(current, "a");
  assert.deepEqual(Object.keys(tools), ["knowledge_read"]);
  assert.match((await tools.knowledge_read(request)).items[0].content, /onlyA/);
  assert.match((await node.query(current, "b", request)).items[0].content, /onlyB/);
  assert.deepEqual((await tools.knowledge_read({ query: "onlyB" })).items, []);
  await assert.rejects(node.query(current, "a", { path: "../b/notes/same.md" }));
  const advanced = await a.advance("# changed");
  const synced = await node.sync(current, "a");
  assert.equal(synced.commit, advanced);
  assert.match((await tools.knowledge_read(request)).items[0].content, /changed/);
  failure = "offline";
  assert.equal((await node.sync(current, "a")).status, "offline");
  const stale = await tools.knowledge_read(request);
  assert.equal(stale.stale, true);
  assert.equal(stale.lastSyncedAt, synced.lastSyncedAt);
  failure = "authentication-failed";
  await assert.rejects(node.sync(current, "a"), { code: failure });
  assert.deepEqual(node.tools(current, "a"), {});
  await assert.rejects(tools.knowledge_read(request));
  failure = undefined;
  await node.sync(current, "a");
  delay = Promise.withResolvers();
  const pending = tools.knowledge_read(request);
  await assert.rejects(node.sync(current, "a"), /busy/);
  binding.enabled = false;
  assert.deepEqual(node.tools(current, "a"), {});
  delay.resolve();
  await assert.rejects(pending, /scope\/denied/);
  delay = undefined;
  binding.enabled = true;
  session.scopeRevision++;
  await assert.rejects(tools.knowledge_read(request), /scope\/denied/);
  session.spaceId = "personal";
  await assert.rejects(node.query(current, "a", request), /scope\/denied/);
  session.spaceId = "space";
  const file = join(root, request.path);
  await writeFile(file, "private commit");
  await git(root, "add", request.path);
  await git(root, "commit", "-m", "fixture-only local work");
  const local = await head(root);
  assert.notEqual(local, advanced);
  assert.equal((await node.sync(current, "a")).status, "conflict");
  await assert.rejects(node.query(current, "a", request));
  await writeFile(file, "additional unsaved changes");
  const sha256 = await digest(file);
  await assert.rejects(cleanup());
  assert.equal(await digest(file), sha256);
  assert.equal(await head(root), local);
  assert.equal(await head(a.bare), advanced);
  await removeB();
  await assert.rejects(node.query(current, "b", request));
  const commands = [...a.commands, ...b.commands];
  const counts = Object.fromEntries(["commit", "push", "fetch"].map(name => [name, commands.filter(c => c === name).length]));
  assert.equal(counts.commit, 0);
  assert.equal(counts.push, 0);
  assert.ok(counts.fetch > 0);
  t.diagnostic(JSON.stringify({ counts, remote: advanced, local, sha256 }));
});

test("P6 shared checkout: a read cannot pair new content with the old verified commit", async t => {
  const f = await knowledgeGitFixture(t, "old");
  const { current } = fixture();
  const options = { dataDir: f.dataDir, remote: f.remote, notesSubdir: "notes", gitRunner: f.gitRunner };
  const [x, y] = [1, 2].map(() => new KnowledgeNode({ async protectKnowledgeGit() {} }));
  for (const node of [x, y]) { const cleanup = await node.attach(current, "a", options); t.after(() => cleanup()); }
  const first = await x.sync(current, "a");
  await f.advance("new");
  const last = await y.sync(current, "a");
  assert.notEqual(first.commit, last.commit);
  // Both nodes share one on-disk checkout: y's sync changed the working tree under x's replica.
  await assert.rejects(x.query(current, "a", request), { message: "knowledge/unverified" });
  assert.deepEqual(x.tools(current, "a"), {});
  const again = await x.sync(current, "a");
  assert.equal(again.commit, last.commit);
  const restored = await x.query(current, "a", request);
  assert.equal(restored.commit, last.commit);
  assert.match(restored.items[0].content, /new/);
  assert.equal(restored.stale, false);
  await f.advance("newer");
  const third = await y.sync(current, "a");
  assert.notEqual(third.commit, last.commit);
  await assert.rejects(x.query(current, "a", { query: "newer" }), { message: "knowledge/unverified" });
});

test("a quota failure stays local, revocation drains a delayed read before cleanup", async t => {
  const f = await knowledgeGitFixture(t, "synthetic-bearer " + "x".repeat(30000));
  const { current, session } = fixture();
  session.bindings.push(fixture("obsidian", "small").binding);
  const node = new KnowledgeNode({ async protectKnowledgeGit() {} });
  const remote = { ...f.remote, authorization: "Bearer synthetic-bearer" };
  const { dataDir, gitRunner } = f;
  const started = Promise.withResolvers();
  const resume = Promise.withResolvers();
  let delayed = false;
  const revoke = await node.attach(current, "a", { dataDir, remote, gitRunner: async command => {
    if (delayed) {
      started.resolve();
      await resume.promise;
    }
    return gitRunner(command);
  } });
  await node.attach(current, "small", { dataDir, remote, gitRunner, maxVaultBytes: 32 });
  await node.sync(current, "a");
  await assert.rejects(node.sync(current, "small"));
  assert.deepEqual(node.tools(current, "small"), {});
  const tool = node.tools(current, "a").knowledge_read;
  const { items } = await tool(request);
  assert.ok(items[0].truncated);
  assert.ok(!items[0].content.includes("synthetic-bearer"));
  assert.ok((await tool({ query: "same.md" })).items.length);
  delayed = true;
  const pending = tool(request);
  await started.promise;
  const removed = revoke();
  assert.deepEqual(node.tools(current, "a"), {});
  resume.resolve();
  await assert.rejects(pending, /scope\/denied/);
  await removed;
  await assert.rejects(tool(request), /scope\/denied/);
});

test("only exact local connection failure diagnostics permit stale reads", async () => {
  const { classifyGitFailure } = await import("../lib/obsidian-git.js");
  const url = "https://fixture.invalid/test.git";
  const args = ["fetch", "--", url, "refs/heads/main"];
  const prefix = `fatal: unable to access '${url}/': `;
  const offline = prefix + "Failed to connect to fixture.invalid port 443 after 5 ms: Could not connect to server";
  assert.equal(classifyGitFailure(args, offline), "offline");
  assert.equal(classifyGitFailure(args, prefix + "The requested URL returned error: 403"), "authentication-failed");
  for (const message of ["remote: " + offline, "unauthorized\n" + offline, offline + "\n401", prefix + "TLS error",
    offline.replace("fixture.invalid port", "another.invalid port")]) assert.equal(classifyGitFailure(args, message), undefined);
});

test("revocation during sync blocks subsequent fetch and publication", async t => {
  const f = await knowledgeGitFixture(t);
  const { current, binding } = fixture();
  const node = new KnowledgeNode({ async protectKnowledgeGit() {} });
  let revokeAfter;
  const options = { dataDir: f.dataDir, remote: f.remote, gitRunner: async command => {
    const result = await f.gitRunner(command);
    if (command.args[0] === revokeAfter) binding.enabled = false;
    return result;
  } };
  await node.attach(current, "a", options);
  const base = await node.sync(current, "a");
  const storageKey = authorizeKnowledge(current, "a", "obsidian", "read").key;
  const root = getKnowledgeGitRoot({ ...options, storageKey });
  await f.advance("later");
  for (revokeAfter of ["status", "fetch"]) {
    binding.enabled = true;
    f.commands.length = 0;
    await assert.rejects(node.sync(current, "a"), /scope\/denied/);
    assert.equal(f.commands.at(-1), revokeAfter);
    assert.equal(await head(root), base.commit);
  }
});

test(process.platform === 'win32' ? 'Windows rejects vault Git before starting a POSIX process group and classifies synthetic diagnostics'
  : 'Git worker keeps diagnostics private and reports only recognized failures', async t => {
  const { ObsidianGit, classifyGitFailure, runObsidianGitProcess } = await import("../lib/obsidian-git.js");
  const f = await knowledgeGitFixture(t);
  const args = ["fetch", "--", f.remote.url, "refs/heads/main"];
  const auth = `fatal: Authentication failed for '${f.remote.url}'`;
  const offline = `fatal: unable to access '${f.remote.url}/': Failed to connect to fixture.invalid port 443: Connection refused`;
  if (process.platform === 'win32') {
    const runner = t.mock.fn(assert.fail);
    await assert.rejects(new ObsidianGit('git', runner).run(f.dataDir, args), { code: 'git-unavailable' });
    assert.equal(runner.mock.callCount(), 0);
    assert.equal(classifyGitFailure(args, auth), 'authentication-failed');
    assert.equal(classifyGitFailure(args, offline), 'offline');
    assert.equal(classifyGitFailure(args, 'remote: synthetic-secret'), undefined);
    return;
  }
  const bin = join(f.dataDir, "mock-git");
  await writeFile(bin, '#!/bin/sh\nprintf "%s\\n" "$DIAGNOSTIC" >&2\nexit 128\n', { mode: 0o700 });
  const run = DIAGNOSTIC => runObsidianGitProcess({ bin, cwd: f.dataDir, env: { DIAGNOSTIC }, args });
  await assert.rejects(run(auth), { code: "authentication-failed" });
  await assert.rejects(run(offline), { code: "offline" });
  const result = await run("remote: synthetic-secret");
  assert.deepEqual(result, { code: 128, stdout: Buffer.alloc(0) });
});

test("failed cleanup remains sealed until explicit cleanup after owner resolution", async t => {
  const f = await knowledgeGitFixture(t);
  const { current } = fixture();
  const node = new KnowledgeNode({ async protectKnowledgeGit() {} });
  const cleanup = await node.attach(current, "a", f);
  await node.sync(current, "a");
  const storageKey = authorizeKnowledge(current, "a", "obsidian", "read").key;
  const file = join(getKnowledgeGitRoot({ ...f, storageKey }), request.path);
  const original = await readFile(file);
  await writeFile(file, "synthetic pending");
  await assert.rejects(cleanup(), { code: "unsafe-vault" });
  assert.deepEqual(node.tools(current, "a"), {});
  assert.equal(await readFile(file, "utf8"), "synthetic pending");
  await writeFile(file, original);
  await cleanup();
  await assert.rejects(readFile(file), { code: "ENOENT" });
});
