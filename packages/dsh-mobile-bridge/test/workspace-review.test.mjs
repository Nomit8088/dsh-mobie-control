import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { WORKSPACE_REVIEW_LIMITS } from "@dsh-mobile/protocol";
import { WorkspaceReviewService, parseUnifiedGitDiff } from "../lib/workspace-review.js";

function git(cwd, args) {
  execFileSync("git", args, {
    cwd,
    env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
      GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
    stdio: "pipe",
  });
}

function makeTempDir(t, prefix) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function repoForReview(t) {
  const dir = makeTempDir(t, "bridge-ws-review-");
  const repo = join(dir, "repository");
  mkdirSync(repo);
  git(repo, ["init", "-b", "main"]);
  writeFileSync(join(repo, ".gitattributes"), "*.txt diff=local filter=local\n");
  writeFileSync(join(repo, "tracked.txt"), "old\n");
  git(repo, ["add", "."]);
  git(repo, ["commit", "-m", "initial"]);
  writeFileSync(join(repo, "tracked.txt"), "new value\n");
  const marker = join(dir, "called");
  const helper = join(dir, "local.sh");
  writeFileSync(helper, `#!/bin/sh\nprintf called >> '${marker.replaceAll("\\", "/").replaceAll("'", "'\\''")}'\n`, { mode: 0o755 });
  const service = new WorkspaceReviewService({ resolveSessionCwd: async () => repo });
  const signal = new AbortController().signal;
  const summary = () => service.gitDiffSummary({ sessionId: "s" }, 256 * 1024, signal, () => {});
  const patch = (path = "tracked.txt") => service.gitDiffPatch({ sessionId: "s", path }, 256 * 1024, signal, () => {});
  return { repo, dir, marker, helper: helper.replaceAll("\\", "/"), summary, patch };
}

test("Git review disables text converters, external diffs and file monitors without updating the index", async t => {
  const { repo, marker, helper, summary, patch } = repoForReview(t);
  for (const key of ["core.fsmonitor", "diff.local.textconv", "diff.external"]) git(repo, ["config", key, helper]);
  const index = join(repo, ".git", "index");
  const before = readFileSync(index);
  const mtime = statSync(index, { bigint: true }).mtimeNs;
  const result = await summary();
  const diff = await patch();
  assert.equal(existsSync(marker), false);
  assert.equal(result.files[0].path, "tracked.txt");
  assert.deepEqual(diff.hunks[0].lines, ["-old", "+new value"]);
  // A stale stat with unchanged content is where Git would normally try to refresh its index.
  writeFileSync(join(repo, "tracked.txt"), "old\n");
  utimesSync(join(repo, "tracked.txt"), 1_600_000_000, 1_600_000_000);
  assert.equal((await summary()).total, 0);
  assert.equal(existsSync(marker), false);
  assert.deepEqual(readFileSync(index), before);
  assert.equal(statSync(index, { bigint: true }).mtimeNs, mtime);
});

test("Git review refuses configured filters and included configuration before running repository helpers", async t => {
  const { repo, marker, helper, summary, patch } = repoForReview(t);
  git(repo, ["config", "filter.local.clean", helper]);
  for (const read of [summary, patch]) {
    await assert.rejects(read(), { code: "file/resource-forbidden" });
    assert.equal(existsSync(marker), false);
  }
  git(repo, ["config", "--unset", "filter.local.clean"]);
  git(repo, ["config", "include.path", "other.config"]);
  await assert.rejects(summary(), { code: "file/resource-forbidden" });
  assert.equal(existsSync(marker), false);
});

test("Git review treats a file name containing brackets as a literal pathspec", async t => {
  const { repo, patch } = repoForReview(t);
  for (const name of ["[a].txt", "a.txt"]) writeFileSync(join(repo, name), "first\n");
  git(repo, ["add", "."]);
  git(repo, ["commit", "-m", "literal"]);
  writeFileSync(join(repo, "[a].txt"), "literal\n");
  writeFileSync(join(repo, "a.txt"), "other\n");
  assert.deepEqual((await patch("[a].txt"))?.hunks[0].lines, ["-first", "+literal"]);
});

test("Git review supports linked worktrees but rejects an unrelated gitdir pointer", async t => {
  const { dir, repo } = repoForReview(t);
  const checkout = join(dir, "linked");
  git(repo, ["worktree", "add", "--detach", checkout, "HEAD"]);
  const unrelated = join(dir, "unrelated");
  mkdirSync(unrelated);
  const service = new WorkspaceReviewService({ resolveSessionCwd: async id => id === "s" ? checkout : unrelated });
  writeFileSync(join(checkout, "tracked.txt"), "linked\n");
  const patch = (sessionId = "s") => service.gitDiffPatch({ sessionId, path: "tracked.txt" }, 256 * 1024, new AbortController().signal, () => {});
  assert.deepEqual((await patch()).hunks[0].lines, ["-old", "+linked"]);
  writeFileSync(join(unrelated, ".git"), `gitdir: ${join(repo, ".git").replaceAll("\\", "/")}\n`);
  await assert.rejects(patch("other"), { code: "file/resource-forbidden" });
});

test("Git review ignores inherited repository selection and Git config injection", async t => {
  const { repo, helper, marker } = repoForReview(t);
  const other = repoForReview(t).repo;
  git(other, ["branch", "-m", "unrelated"]);
  const override = {
    GIT_DIR: join(other, ".git"), GIT_WORK_TREE: other,
    GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.fsmonitor", GIT_CONFIG_VALUE_0: helper,
  };
  const previous = { ...process.env };
  try {
    Object.assign(process.env, override);
    const { WorkspaceReviewService: Service } = await import("../lib/workspace-review.js?ambient");
    const service = new Service({ resolveSessionCwd: async () => repo });
    const result = await service.gitDiffSummary({ sessionId: "s" }, 256 * 1024, new AbortController().signal, () => {});
    assert.equal(result.branch, "main");
    assert.equal(existsSync(marker), false);
  } finally {
    for (const key of Object.keys(override)) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  }
});

test("Git review fences configuration changes between read-only commands", async t => {
  const { repo, helper, marker } = repoForReview(t);
  const service = new WorkspaceReviewService({ resolveSessionCwd: async () => repo });
  let checks = 0;
  const check = () => {
    if (++checks === 5) git(repo, ["config", "filter.local.clean", helper]);
  };
  await assert.rejects(service.gitDiffSummary({ sessionId: "s" }, 256 * 1024, new AbortController().signal, check), { code: "file/resource-forbidden" });
  assert.equal(existsSync(marker), false);
});

test("WorkspaceReviewService lists git diff summary and patches for staged, unstaged, deleted, and untracked files", async (t) => {
  const repo = makeTempDir(t, "bridge-ws-git-");
  git(repo, ["init", "-b", "main"]);
  mkdirSync(join(repo, "src"), { recursive: true });
  writeFileSync(join(repo, "src", "app.ts"), "const a = 1;\nconst b = 2;\n");
  writeFileSync(join(repo, "src", "old.ts"), "export const old = true;\n");
  git(repo, ["add", "."]);
  git(repo, ["commit", "-m", "init"]);

  // Unstaged modification
  writeFileSync(join(repo, "src", "app.ts"), "const a = 1;\nconst b = 3;\nconst c = 4;\n");
  // Staged deletion
  rmSync(join(repo, "src", "old.ts"));
  git(repo, ["add", "-u", "src/old.ts"]);
  // Staged addition
  writeFileSync(join(repo, "src", "staged.ts"), "export const x = 42;\n");
  git(repo, ["add", "src/staged.ts"]);
  // Untracked text & binary files
  writeFileSync(join(repo, "src", "new.ts"), "line 1\nline 2\n");
  writeFileSync(join(repo, "src", "bin.dat"), Buffer.from([0x00, 0x01, 0x02, 0xff]));

  const service = new WorkspaceReviewService({
    resolveSessionCwd: async (id) => (id === "s_1" ? repo : undefined),
  });
  const signal = new AbortController().signal;
  const authorize = () => {};

  const summary = await service.gitDiffSummary({ sessionId: "s_1" }, 256 * 1024, signal, authorize);
  assert.ok(summary);
  assert.equal(summary.isGitRepo, true);
  assert.equal(summary.branch, "main");
  assert.equal(summary.limited, false);

  const byPath = new Map(summary.files.map((f) => [f.path, f]));
  assert.equal(byPath.get("src/app.ts")?.status, "modified");
  assert.equal(byPath.get("src/app.ts")?.unstaged, true);
  assert.equal(byPath.get("src/app.ts")?.added, 2);
  assert.equal(byPath.get("src/app.ts")?.deleted, 1);

  assert.equal(byPath.get("src/old.ts")?.status, "deleted");
  assert.equal(byPath.get("src/old.ts")?.staged, true);

  assert.equal(byPath.get("src/staged.ts")?.status, "added");
  assert.equal(byPath.get("src/staged.ts")?.staged, true);

  assert.equal(byPath.get("src/new.ts")?.status, "untracked");
  assert.equal(byPath.get("src/new.ts")?.added, 2);

  assert.equal(byPath.get("src/bin.dat")?.status, "untracked");
  assert.equal(byPath.get("src/bin.dat")?.binary, true);

  // Patch for modified file
  const modPatch = await service.gitDiffPatch({ sessionId: "s_1", path: "src/app.ts" }, 256 * 1024, signal, authorize);
  assert.equal(modPatch?.kind, "text");
  assert.ok(modPatch.hunks.length >= 1);
  assert.ok(modPatch.hunks[0].lines.includes("-const b = 2;"));
  assert.ok(modPatch.hunks[0].lines.includes("+const b = 3;"));

  // Patch for untracked text file
  const untrackedPatch = await service.gitDiffPatch({ sessionId: "s_1", path: "src/new.ts" }, 256 * 1024, signal, authorize);
  assert.equal(untrackedPatch?.kind, "text");
  assert.equal(untrackedPatch.before, false);
  assert.equal(untrackedPatch.after, true);
  assert.deepEqual(untrackedPatch.hunks[0].lines, ["+line 1", "+line 2"]);

  // Patch for untracked binary file
  const binPatch = await service.gitDiffPatch({ sessionId: "s_1", path: "src/bin.dat" }, 256 * 1024, signal, authorize);
  assert.deepEqual(binPatch, { kind: "binary" });

  // Patch for deleted file
  const delPatch = await service.gitDiffPatch({ sessionId: "s_1", path: "src/old.ts" }, 256 * 1024, signal, authorize);
  assert.equal(delPatch?.kind, "text");
  assert.equal(delPatch.after, false);
});

test("WorkspaceReviewService confines git diff to session cwd subdirectory and handles non-git dirs", async (t) => {
  const repo = makeTempDir(t, "bridge-ws-sub-");
  git(repo, ["init", "-b", "main"]);
  mkdirSync(join(repo, "sub"), { recursive: true });
  mkdirSync(join(repo, "other"), { recursive: true });
  writeFileSync(join(repo, "sub", "a.ts"), "1\n");
  writeFileSync(join(repo, "other", "secret.ts"), "secret\n");
  git(repo, ["add", "."]);
  git(repo, ["commit", "-m", "init"]);

  writeFileSync(join(repo, "sub", "a.ts"), "2\n");
  writeFileSync(join(repo, "other", "secret.ts"), "changed-secret\n");

  const nonGit = makeTempDir(t, "bridge-ws-nongit-");
  // CI may place TEMP below a real checkout. Bound discovery with an uninitialized .git.
  mkdirSync(join(nonGit, ".git"));
  const service = new WorkspaceReviewService({
    resolveSessionCwd: async (id) => (id === "sub" ? join(repo, "sub") : id === "plain" ? nonGit : undefined),
  });
  const signal = new AbortController().signal;

  const subSummary = await service.gitDiffSummary({ sessionId: "sub" }, 256 * 1024, signal, () => {});
  assert.equal(subSummary?.isGitRepo, true);
  assert.deepEqual(subSummary?.files.map((f) => f.path), ["a.ts"]);

  const plainSummary = await service.gitDiffSummary({ sessionId: "plain" }, 256 * 1024, signal, () => {});
  assert.deepEqual(plainSummary, {
    isGitRepo: false,
    files: [],
    total: 0,
    added: 0,
    deleted: 0,
    limited: false,
  });
});

test("WorkspaceReviewService tree and readFile enforce containment, filter .git, reject symlinks, binary, and oversized files", async (t) => {
  const root = makeTempDir(t, "bridge-ws-tree-");
  const outside = makeTempDir(t, "bridge-ws-outside-");
  writeFileSync(join(outside, "secret.txt"), "top-secret");

  mkdirSync(join(root, ".git"), { recursive: true });
  writeFileSync(join(root, ".git", "config"), "[core]\n");
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src", "alpha.ts"), "export const alpha = 1;\n");
  writeFileSync(join(root, "src", "beta.bin"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00]));
  writeFileSync(join(root, "src", "huge.txt"), "x".repeat(WORKSPACE_REVIEW_LIMITS.fileMaxBytes + 16));
  writeFileSync(join(root, "README.md"), "# Hello\n");
  try {
    symlinkSync(join(outside, "secret.txt"), join(root, "leak.txt"));
  } catch (error) {
    if (process.platform !== "win32" || error.code !== "EPERM") throw error;
    // Still exercise the leaf link refusal on Windows profiles without file symlink privileges.
    symlinkSync(outside, join(root, "leak.txt"), "junction");
  }
  symlinkSync(outside, join(root, "escape-dir"), process.platform === "win32" ? "junction" : "dir");

  const service = new WorkspaceReviewService({
    resolveSessionCwd: async () => root,
  });

  // Root tree omits .git and symlinks, sorts dirs before files
  const rootTree = await service.tree({ sessionId: "s_1" }, 256 * 1024, () => {});
  assert.deepEqual(
    rootTree.entries.map((e) => `${e.kind}:${e.path}`),
    ["dir:src", "file:README.md"],
  );
  assert.equal(rootTree.hasMore, false);

  // Subdirectory pagination
  const page1 = await service.tree({ sessionId: "s_1", path: "src", limit: 2 }, 256 * 1024, () => {});
  assert.equal(page1.entries.length, 2);
  assert.equal(page1.hasMore, true);
  assert.equal(page1.nextCursor, "2");
  const page2 = await service.tree({ sessionId: "s_1", path: "src", cursor: page1.nextCursor, limit: 2 }, 256 * 1024, () => {});
  assert.equal(page2.entries.length, 1);
  assert.equal(page2.hasMore, false);
  assert.equal(page2.entries[0].path, "src/huge.txt");
  assert.equal(page2.entries[0].readable, false);

  // Reading regular text file succeeds
  const readme = await service.readFile({ sessionId: "s_1", path: "README.md" }, 256 * 1024, () => {});
  assert.equal(readme.content, "# Hello\n");
  assert.equal(readme.bytes, 8);

  // Reject binary file
  await assert.rejects(
    () => service.readFile({ sessionId: "s_1", path: "src/beta.bin" }, 256 * 1024, () => {}),
    (err) => err?.code === "file/binary-unsupported",
  );

  // Reject oversized file without truncating
  await assert.rejects(
    () => service.readFile({ sessionId: "s_1", path: "src/huge.txt" }, 512 * 1024, () => {}),
    (err) => err?.code === "file/too-large",
  );

  // Reject symlinks (direct file and intermediate directory)
  await assert.rejects(
    () => service.readFile({ sessionId: "s_1", path: "leak.txt" }, 256 * 1024, () => {}),
    (err) => err?.code === "file/resource-forbidden",
  );
  await assert.rejects(
    () => service.readFile({ sessionId: "s_1", path: "escape-dir/secret.txt" }, 256 * 1024, () => {}),
    (err) => err?.code === "file/resource-forbidden",
  );
  await assert.rejects(
    () => service.tree({ sessionId: "s_1", path: "escape-dir" }, 256 * 1024, () => {}),
    (err) => err?.code === "file/resource-forbidden",
  );

  // Reject .git and traversal
  await assert.rejects(
    () => service.readFile({ sessionId: "s_1", path: ".git/config" }, 256 * 1024, () => {}),
    (err) => err?.code === "file/resource-forbidden",
  );
  await assert.rejects(
    () => service.readFile({ sessionId: "s_1", path: "../outside" }, 256 * 1024, () => {}),
    (err) => err?.code === "file/resource-forbidden",
  );
});

test("parseUnifiedGitDiff handles binary markers and budget caps", () => {
  assert.deepEqual(parseUnifiedGitDiff("Binary files a/x.png and b/x.png differ\n", 1024), { kind: "binary" });
  const huge = `@@ -1,1 +1,1 @@\n+${"a".repeat(2048)}\n`;
  assert.deepEqual(parseUnifiedGitDiff(huge, 128), { kind: "too-large" });
});
