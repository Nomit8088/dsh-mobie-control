import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { KnowledgeGit, getKnowledgeGitRoot } from "../lib/knowledge-git.js";
import { git, knowledgeGitFixture } from "./knowledge-git-fixture.mjs";

async function checkout(t) {
  const f = await knowledgeGitFixture(t, "seed");
  const options = { ...f, storageKey: "library", notesSubdir: "notes" };
  const provider = new KnowledgeGit(options);
  const root = getKnowledgeGitRoot(options);
  const head = await git(f.bare, "rev-parse", "HEAD");
  assert.deepEqual(await provider.sync(), { status: "synced", commit: head });
  t.after(() => assert.deepEqual(f.commands.filter(c => ["commit", "push"].includes(c)), []));
  return { ...f, options, provider, root, head };
}

const unsafe = { code: "unsafe-vault" };
const note = "notes/same.md";

test("read-only Git restricts search, path and cleanup to one library and serializes reconnect", async t => {
  const { provider, options, root, advance, commands } = await checkout(t);
  assert.equal((await provider.search("same.md"))[0].path, note);
  assert.deepEqual(await provider.search("outside"), []);
  for (const path of ["outside.md", "notes/../outside.md", "notes-other/same.md", ".cetus-conflicts/secret.md"]) {
    await assert.rejects(provider.read(path), { code: "invalid-path" });
  }
  await assert.rejects(provider.list({ prefix: "" }), { code: "invalid-path" });
  const other = new KnowledgeGit({ ...options, storageKey: "other" });
  await other.sync();
  const commit = await advance("next");
  const reconnect = new KnowledgeGit(options);
  assert.deepEqual(await Promise.all([provider.sync(), reconnect.sync()]), [{ status: "synced", commit }, { status: "unchanged", commit }]);
  assert.equal(commands.filter(c => c === "merge").length, 1);
  assert.equal((await reconnect.read(note)).content, "next");
  assert.equal((await other.read(note)).content, "seed");
  await reconnect.cleanup();
  await reconnect.cleanup();
  await assert.rejects(readFile(join(root, note)), { code: "ENOENT" });
  assert.equal((await other.read(note)).content, "seed");
});

test("unpublished local commit and edit survive reads, reconnect and cleanup without fetch or push", async t => {
  const { options, root, head, bare, commands } = await checkout(t);
  await writeFile(join(root, note), "pending");
  await git(root, "commit", "-am", "Local fixture only");
  const local = await git(root, "rev-parse", "HEAD");
  const restored = new KnowledgeGit(options);
  assert.deepEqual(await restored.sync(), { status: "conflict", reason: "pending-local", commit: local });
  await assert.rejects(restored.read(note), unsafe);
  await assert.rejects(restored.cleanup(), unsafe);
  await writeFile(join(root, note), "uncommitted");
  assert.equal((await restored.sync()).reason, "local-changes");
  await assert.rejects(restored.cleanup(), unsafe);
  assert.equal(await readFile(join(root, note), "utf8"), "uncommitted");
  assert.equal(await git(root, "rev-parse", "HEAD"), local);
  assert.equal(await git(bare, "rev-parse", "HEAD"), head);
  assert.equal(commands.includes("fetch"), false);
});

for (const kind of ["branch", "stash", "ignored", "stage", "backup"]) {
  test(`preserve ${kind} on cleanup and reconnect`, async t => {
    const { provider, root } = await checkout(t);
    const extra = join(dirname(root), kind);
    if (kind === "branch") await git(root, "branch", "local-only");
    if (kind === "stash") {
      await writeFile(join(root, note), "pending");
      await git(root, "stash");
    }
    if (kind === "ignored") {
      await mkdir(join(root, ".git/info"), { recursive: true });
      await writeFile(join(root, ".git/info/exclude"), "notes/local.md\n");
      await writeFile(join(root, "notes/local.md"), "private");
    }
    if (kind === "stage" || kind === "backup") {
      await mkdir(extra);
      await writeFile(join(extra, "local.md"), "private");
      await assert.rejects(provider.sync(), unsafe);
    } else assert.equal((await provider.sync()).status, "conflict");
    await assert.rejects(provider.search("private"), unsafe);
    await assert.rejects(provider.cleanup(), unsafe);
    if (kind === "stage" || kind === "backup") assert.equal(await readFile(join(extra, "local.md"), "utf8"), "private");
    if (kind === "branch") await git(root, "rev-parse", "local-only");
    if (kind === "stash") await git(root, "rev-parse", "refs/stash");
    if (kind === "ignored") assert.equal(await readFile(join(root, "notes/local.md"), "utf8"), "private");
  });
}

test("remote rewind and a local edit during fetch never replace the published checkout", async t => {
  const { options, gitRunner, advance, provider, root, head, bare } = await checkout(t);
  const next = await advance("upstream");
  const racing = new KnowledgeGit({ ...options, gitRunner: async command => {
    const result = await gitRunner(command);
    if (command.args[0] === "fetch") await writeFile(join(root, note), "concurrent");
    return result;
  } });
  assert.equal((await racing.sync()).reason, "local-changes");
  assert.equal(await readFile(join(root, note), "utf8"), "concurrent");
  assert.equal(await git(root, "rev-parse", "HEAD"), head);
  await writeFile(join(root, note), "seed");
  assert.equal((await provider.sync()).commit, next);
  await git(bare, "update-ref", "refs/heads/main", head, next);
  assert.deepEqual(await provider.sync(), { status: "conflict", reason: "diverged", commit: next });
  await assert.rejects(new KnowledgeGit(options).cleanup(), unsafe);
  await assert.rejects(provider.read(note), unsafe);
  assert.equal(await git(root, "rev-parse", "HEAD"), next);
  assert.equal(await git(bare, "rev-parse", "HEAD"), head);
});

test("revocation during fetch prevents publication and subsequent Git calls", async t => {
  const { options, gitRunner, advance, root, head, commands } = await checkout(t);
  await advance("unavailable");
  let allowed = true;
  const provider = new KnowledgeGit({ ...options, check() { if (!allowed) throw new Error("revoked"); },
    gitRunner: async command => {
      const result = await gitRunner(command);
      if (command.args[0] === "fetch") allowed = false;
      return result;
    } });
  await assert.rejects(provider.sync());
  assert.equal(commands.at(-1), "fetch");
  assert.equal(await git(root, "rev-parse", "HEAD"), head);
});
