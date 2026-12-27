import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { parseBotKnowledgeBrowseResponse } from "@dsh-mobile/protocol";
import { KnowledgeGit } from "../lib/knowledge-git.js";
import { KnowledgeNode } from "../lib/knowledge-node.js";
import { authorizeKnowledge } from "../lib/knowledge-scope.js";
import { isKnowledgeNotePath, writeKnowledgeNote } from "../lib/knowledge-writer.js";
import { ObsidianVaultError } from "../lib/obsidian-git.js";
import { git, knowledgeGitFixture } from "./knowledge-git-fixture.mjs";
import { fixture } from "./knowledge-scope-fixture.mjs";

const run = promisify(execFile);
const head = repo => git(repo, "rev-parse", "refs/heads/main");
const note = "notes/same.md";
const secret = "private-fixture-token";
const authorization = `Basic ${Buffer.from(`oauth2:${secret}`).toString("base64")}`;
const onPosix = process.platform === "win32" ? test.skip : test;

test("confirmed writes reject unscoped, aliased or protected paths and malformed drafts before Git", async () => {
  for (const ref of ["same.md", "notes-other/a.md", "notes/A.txt", "notes//a.md", "notes/../a.md", "notes/a.md/",
    "notes/.obsidian/x.md", "notes/．git/x.md", "notes/.cetus-conflicts/x.md", "notes/Skills/x.md", "notes/PRN.md",
    "notes/x\\a.md", "notes/%2e%2e/x.md", "notes/x\u200d.md", "notes/git~1/x.md", "notes/" + "书".repeat(85) + ".md"]) {
    assert.equal(isKnowledgeNotePath(ref, "notes"), false, ref);
  }
  assert.ok(isKnowledgeNotePath("notes/记录/专题[1].MD", "notes"));
  assert.ok(isKnowledgeNotePath("index.md"));
  let calls = 0;
  for (const invalid of [{ ref: "outside.md" }, { text: "" }, { text: "\0" }, { text: "\ud800" }, { baseVersion: "HEAD" }, { previewId: "" }]) {
    const result = await writeKnowledgeNote({ notesSubdir: "notes", check() { calls++; } },
      { ref: note, text: "append", previewId: "id", baseVersion: "a".repeat(40), ...invalid });
    assert.deepEqual(result, { state: "failed" });
  }
  assert.equal(calls, 0);
});

async function writer(t) {
  const f = await knowledgeGitFixture(t, "原文\n");
  const change = { ref: note, text: "\r\n  追加\t ", previewId: "preview-1", baseVersion: await head(f.bare) };
  const calls = [];
  const options = { dataDir: f.dataDir, remote: { ...f.remote, authorization }, notesSubdir: "notes", gitRunner: async command => {
    const { bin, cwd, args, env, signal } = command;
    calls.push(args);
    const network = ["ls-remote", "clone", "push"].includes(args[0]);
    assert.equal(args.includes(f.remote.url), network);
    assert.equal(Object.values(env).includes(`Authorization: ${authorization}`), network);
    assert.equal(args.join(" ").includes(authorization), false);
    if (!["commit", "push"].includes(args[0])) return f.gitRunner(command);
    try {
      const { stdout } = await run(bin, args.map(arg => arg === f.remote.url ? f.bare : arg), {
        cwd, signal, encoding: "buffer", env: { ...env, GIT_ALLOW_PROTOCOL: "file" },
      });
      return { code: 0, stdout };
    } catch (error) {
      if (typeof error.code !== "number") throw error;
      return { code: error.code, stdout: error.stdout };
    }
  } };
  return { ...f, options, change, calls };
}

onPosix("a confirmed append and creation publish only the exact bytes and leave the reader untouched", async t => {
  const f = await writer(t);
  const reader = new KnowledgeGit({ ...f, storageKey: "reader", notesSubdir: "notes" });
  const initial = await reader.sync();
  let baseVersion = initial.commit;
  for (const [ref, prior] of [[note, "原文\n"], ["notes/记录/专题[1].MD", ""]]) {
    const result = await writeKnowledgeNote(f.options, { ...f.change, ref, baseVersion });
    const commit = await head(f.bare);
    assert.deepEqual(result, { state: "pushed", commit });
    assert.equal(await git(f.bare, "rev-list", "--parents", "-n", "1", commit), `${commit} ${baseVersion}`);
    assert.equal(await git(f.bare, "-c", "core.quotePath=false", "diff", "--name-only", baseVersion, commit), ref);
    const blob = await run("git", ["cat-file", "blob", `${commit}:${ref}`], { cwd: f.bare, encoding: "buffer" });
    assert.deepEqual(blob.stdout, Buffer.from(prior + f.change.text));
    const push = f.calls.findLast(args => args[0] === "push");
    assert.ok(push.includes(`--force-with-lease=refs/heads/main:${baseVersion}`));
    assert.equal(push.at(-1), `${commit}:refs/heads/main`);
    assert.equal(push.includes("--force"), false);
    baseVersion = commit;
  }
  assert.equal(await reader.currentCommit(), initial.commit);
  assert.equal((await reader.read(note)).content, "原文\n");
  assert.deepEqual(await writeKnowledgeNote(f.options, f.change), { state: "conflict" });
  assert.equal(f.calls.filter(([verb]) => verb === "push").length, 2);
  assert.deepEqual(await readdir(f.dataDir), ["knowledge-git"]);
  assert.equal((await reader.sync()).commit, baseVersion);
  assert.equal((await reader.read(note)).content, "原文\n" + f.change.text);
});

for (const race of ["advance", "delete", "rewind"]) {
  onPosix(`a branch ${race} after final verification cannot be overwritten`, async t => {
    const f = await writer(t);
    const baseVersion = await f.advance("second");
    const branch = "refs/heads/main";
    await git(f.bare, "branch", "other", baseVersion);
    await git(f.bare, "symbolic-ref", "HEAD", "refs/heads/other");
    let peer;
    const result = await writeKnowledgeNote({ ...f.options, gitRunner: async command => {
      if (command.args[0] === "push") {
        if (race === "advance") await f.advance("newer");
        else if (race === "delete") await git(f.bare, "update-ref", "-d", branch, baseVersion);
        else await git(f.bare, "update-ref", branch, f.change.baseVersion, baseVersion);
        peer = await git(f.bare, "for-each-ref", "--format=%(objectname)", branch);
      }
      return f.options.gitRunner(command);
    } }, { ...f.change, baseVersion });
    assert.deepEqual(result, { state: "conflict" });
    assert.equal(await git(f.bare, "for-each-ref", "--format=%(objectname)", branch), peer);
    assert.deepEqual(await readdir(f.dataDir), []);
  });
}

for (const reachable of [true, false]) {
  onPosix(`lost push acknowledgement with ${reachable ? "verified" : "unreachable"} destination never replays`, async t => {
    const f = await writer(t);
    let pushed = false;
    const result = await writeKnowledgeNote({ ...f.options, gitRunner: async command => {
      if (pushed && !reachable) throw new Error(secret);
      const reply = await f.options.gitRunner(command);
      if (command.args[0] === "push") { pushed = true; throw new Error(secret); }
      return reply;
    } }, f.change);
    assert.deepEqual(result, { state: reachable ? "pushed" : "unknown", commit: await head(f.bare) });
    assert.equal(f.calls.filter(([verb]) => verb === "push").length, 1);
    assert.deepEqual(await readdir(f.dataDir), []);
  });
}

onPosix("a missing receive-pack status cannot prove rejection or publication", async t => {
  const f = await writer(t);
  let candidate;
  const result = await writeKnowledgeNote({ ...f.options, gitRunner: async command => {
    if (command.args[0] !== "push") return f.options.gitRunner(command);
    const update = command.args.at(-1);
    candidate = update.split(":")[0];
    return { code: 1, stdout: Buffer.from(`!\t${update}\t[remote failure] (remote failed to report status)\n`) };
  } }, f.change);
  assert.deepEqual(result, { state: "unknown", commit: candidate });
  assert.equal(await head(f.bare), f.change.baseVersion);
});

onPosix("a commit containing any other path is never sent to the remote", async t => {
  const f = await writer(t);
  const result = await writeKnowledgeNote({ ...f.options, gitRunner: async command => {
    const reply = await f.options.gitRunner(command);
    if (command.args[0] === "commit") {
      await writeFile(join(command.cwd, "outside.md"), "unconfirmed");
      await git(command.cwd, "commit", "-a", "--amend", "--no-edit");
    }
    return reply;
  } }, f.change);
  assert.deepEqual(result, { state: "conflict" });
  assert.equal(f.calls.some(([verb]) => verb === "push"), false);
  assert.equal(await head(f.bare), f.change.baseVersion);
});

onPosix("revocation, note quota, binary notes and Git content conversion all stop publication", async t => {
  const f = await writer(t);
  let revoked = false;
  const result = await writeKnowledgeNote({ ...f.options, check() { if (revoked) throw new Error("scope/denied"); },
    gitRunner: async command => {
      const reply = await f.options.gitRunner(command);
      if (command.args[0] === "commit") revoked = true;
      return reply;
    } }, f.change);
  assert.deepEqual(result, { state: "failed" });
  assert.equal(f.calls.at(-1)[0], "commit");
  assert.deepEqual(await writeKnowledgeNote({ ...f.options, maxNoteBytes: Buffer.byteLength(f.change.text) }, f.change), { state: "failed" });
  assert.deepEqual(await writeKnowledgeNote(f.options, { ...f.change, baseVersion: await f.advance(Buffer.from([0xff])) }), { state: "failed" });
  await writeFile(join(f.workspace, ".gitattributes"), "*.md text eol=lf\n");
  const baseVersion = await f.advance("converted\n");
  assert.deepEqual(await writeKnowledgeNote(f.options, { ...f.change, baseVersion }), { state: "conflict" });
  assert.equal(f.calls.some(([verb]) => verb === "push"), false);
  assert.deepEqual(await readdir(f.dataDir), []);
  assert.equal(await head(f.bare), baseVersion);
});

onPosix("browse pages only immediate scoped entries and binds cursors to the verified snapshot", async t => {
  const f = await knowledgeGitFixture(t);
  const notes = join(f.workspace, "notes");
  await mkdir(join(notes, "dir"));
  await mkdir(join(notes, ".obsidian"));
  for (const file of ["dir/same.md", ".obsidian/config.md", "other.txt", `${secret}.md`]) await writeFile(join(notes, file), "hidden");
  await Promise.all(Array.from({ length: 201 }, (_, i) => writeFile(join(notes, `item${i}.md`), "body")));
  const commit = await f.advance("synced");
  const { current, binding } = fixture();
  const key = authorizeKnowledge(current, "a", "obsidian", "read").key;
  const protectedRepos = [];
  const node = new KnowledgeNode({ async protectKnowledgeGit(...args) { protectedRepos.push(args); } });
  let offline = false;
  const options = { ...f, notesSubdir: "notes", remote: { ...f.remote, authorization }, gitRunner: command => {
    if (offline && command.args[0] === "fetch") throw new ObsidianVaultError("offline");
    return f.gitRunner(command);
  } };
  await assert.rejects(node.attach(current, "a", options, "other"), /scope\/denied/);
  await node.attach(current, "a", options, "owner");
  assert.deepEqual(protectedRepos, [[f.remote.url, "owner"]]);
  await assert.rejects(node.browse(current, "a"), /unverified/);
  const synced = await node.sync(current, "a");
  assert.equal(node.describe(key).verified.commit, commit);
  const first = await node.browse(current, "a");
  assert.deepEqual(parseBotKnowledgeBrowseResponse(first), first);
  assert.equal(first.freshness, "fresh");
  assert.deepEqual(first.items[0], { kind: "folder", ref: "notes/dir", title: "dir" });
  const entries = [...first.items];
  let cursor = first.nextCursor;
  while (cursor) {
    const page = await node.browse(current, "a", { cursor });
    entries.push(...page.items);
    cursor = page.nextCursor;
  }
  assert.equal(new Set(entries.map(item => item.ref)).size, 203);
  assert.equal(entries.length, 203);
  assert.ok(entries.every(item => /^notes\/(dir|same\.md|item\d+\.md)$/.test(item.ref)));
  const nested = await node.browse(current, "a", { prefix: "notes/dir" });
  assert.deepEqual(nested.items, [{ kind: "note", ref: "notes/dir/same.md", title: "same" }]);
  for (const prefix of ["", "outside", "notes/..", "notes/.obsidian"]) {
    await assert.rejects(node.browse(current, "a", { prefix }), { code: "invalid-path" });
  }
  await assert.rejects(node.browse(current, "a", { prefix: "notes/dir", cursor: first.nextCursor }), /unverified/);
  offline = true;
  await node.sync(current, "a");
  const stale = await node.browse(current, "a");
  assert.equal(stale.freshness, "stale");
  assert.equal(stale.lastSyncedAt, synced.lastSyncedAt);
  assert.equal(node.describe(key).verified.commit, commit);
  offline = false;
  await f.advance("updated");
  await node.sync(current, "a");
  await assert.rejects(node.browse(current, "a", { cursor: first.nextCursor }), /unverified/);
  binding.enabled = false;
  await assert.rejects(node.browse(current, "a"), /scope\/denied/);
  assert.ok(!f.commands.some(verb => ["commit", "push"].includes(verb)));
});
