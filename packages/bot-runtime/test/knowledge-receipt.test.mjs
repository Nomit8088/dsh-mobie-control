import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { isDeepStrictEqual } from "node:util";

const paths = ["Article.md", "MOC.md"];
const digest = bytes => createHash("sha256").update(bytes).digest("hex");

// Synthetic original host session. Neither the approval nor the remote comes from a Bot tool.
function fixture(t, { unpublished = false } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cetus-receipt-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const host = join(root, "host");
  const remote = join(root, "vault.git");
  const node = join(root, "node");
  const env = {
    PATH: process.env.PATH, HOME: root, LC_ALL: "C", GIT_ALLOW_PROTOCOL: "file",
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0",
    GIT_AUTHOR_NAME: "Host", GIT_AUTHOR_EMAIL: "host@example.invalid",
    GIT_COMMITTER_NAME: "Host", GIT_COMMITTER_EMAIL: "host@example.invalid",
  };
  function run(cwd, ...args) {
    if (cwd === node) assert.ok(["fetch", "merge", "grep", "rev-parse"].includes(args[0]));
    return execFileSync("git", args, { cwd, env, timeout: 10_000, stdio: "pipe" });
  }
  const git = (cwd, ...args) => run(cwd, ...args).toString().trimEnd();
  const staged = (...args) => execFileSync("git", args, {
    cwd: host, env: { ...env, GIT_INDEX_FILE: join(root, "proposal.index") }, encoding: "utf8", timeout: 10_000,
  }).trimEnd();
  const blobDigest = (cwd, ref) => digest(run(cwd, "show", ref));
  const head = cwd => git(cwd, "rev-parse", "HEAD");
  const write = (path, text) => writeFileSync(join(host, path), text);
  git(root, "init", "-b", "main", host);
  write("Article.md", "# Previous\n");
  write("MOC.md", "# Index\n");
  git(host, "add", "--", ...paths);
  git(host, "commit", "-m", "Seed");
  git(root, "clone", "-q", "--bare", "--no-local", host, remote);
  git(host, "remote", "add", "origin", remote);
  git(root, "clone", "-q", "--no-local", remote, node);
  if (unpublished) git(host, "commit", "--allow-empty", "-m", "Unpublished before preview");
  const baseHead = head(host);
  const scope = { changeId: "change-1", libraryId: "research", repoRef: "vault", action: "commit+push", policyRevision: 3 };
  write("Article.md", "# Synthetic result\n[[MOC]]\n");
  write("MOC.md", "# Index\n[[Article]]\n");
  function preview() {
    return {
      ...scope, branch: git(host, "symbolic-ref", "HEAD"), baseHead: head(host),
      affected: paths.map(path => {
        const file = join(host, path);
        const stat = lstatSync(file);
        if (!stat.isFile() || (stat.mode & 0o100)) return { path, mode: "unsupported" };
        return { path, mode: "100644", before: blobDigest(host, `HEAD:${path}`), after: digest(readFileSync(file)) };
      }),
    };
  }
  const approvedScope = { ...scope };
  const approved = preview();
  const confirmation = structuredClone(approved);
  const calls = { commit: 0, push: 0, verify: 0 };
  let commit;
  const remoteTip = () => git(remote, "for-each-ref", "--format=%(refname) %(objectname)", approved.branch)
    .split("\n").find(line => line.startsWith(`${approved.branch} `))?.split(" ")[1];
  function reconcile() {
    calls.verify++;
    const tip = remoteTip();
    if (tip && git(remote, "rev-list", tip).split("\n").includes(commit)) {
      if (head(node) === commit && git(node, "grep", "-F", "Synthetic result", "--", "Article.md")) {
        return { state: "searchable", commit };
      }
      return { state: "pushed", commit };
    }
    return { state: "committed", commit };
  }
  function matchesApproval(candidate) {
    const changed = git(host, "diff", "--no-renames", "--name-only", "-z", approved.baseHead, candidate);
    if (changed !== approved.affected.map(({ path }) => `${path}\0`).join("")) return false;
    return approved.affected.every(({ path, mode, before, after }) =>
      git(host, "ls-tree", candidate, "--", path).startsWith(`${mode} blob `) &&
      blobDigest(host, `${approved.baseHead}:${path}`) === before && blobDigest(host, `${candidate}:${path}`) === after);
  }
  const authorized = () => isDeepStrictEqual(confirmation, approved) && isDeepStrictEqual(scope, approvedScope);
  const targetValid = () => git(host, "remote", "get-url", "--push", "origin") === remote &&
    git(host, "rev-parse", "--symbolic-full-name", "HEAD") === approved.branch && remoteTip() === approved.baseHead;
  function unchanged() {
    const status = git(host, "--no-optional-locks", "status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignored");
    return status === paths.map(path => ` M ${path}\0`).join("") && targetValid() &&
      isDeepStrictEqual(preview(), approved) && authorized();
  }
  let consumed = false;
  function execute({ loseAck = false, beforeCommit, beforeUpdate } = {}) {
    if (!authorized()) return { state: "conflict" };
    if (commit) return reconcile();
    if (consumed) return { state: "conflict" };
    consumed = true;
    if (!unchanged()) return { state: "conflict" };
    staged("read-tree", approved.baseHead);
    staged("add", "--", ...paths);
    beforeCommit?.(staged);
    const tree = staged("write-tree");
    if (!matchesApproval(tree) || !unchanged()) return { state: "conflict" };
    calls.commit++;
    const candidate = git(host, "commit-tree", tree, "-p", approved.baseHead, "-m", approved.changeId);
    beforeUpdate?.();
    if (git(host, "show", "-s", "--format=%P %T", candidate) !== `${approved.baseHead} ${tree}` ||
        !targetValid() || !authorized()) return { state: "conflict", commit: candidate };
    try {
      git(host, "update-ref", approved.branch, candidate, approved.baseHead);
    } catch (error) {
      if (head(host) === approved.baseHead) throw error;
      return { state: "conflict", commit: candidate };
    }
    git(host, "read-tree", "-i", "-m", approved.baseHead, candidate);
    if (git(host, "status", "--porcelain", "--ignored") || !targetValid() || !authorized()) {
      return { state: "conflict", commit: candidate };
    }
    commit = candidate;
    calls.push++;
    git(host, "push", "-q", remote, `${commit}:${approved.branch}`);
    return loseAck ? { state: "committed", commit } : reconcile();
  }
  function advanceRemote() {
    const peer = join(root, "peer");
    git(root, "clone", "-q", "--no-local", remote, peer);
    writeFileSync(join(peer, "MOC.md"), "# Peer index\n");
    git(peer, "commit", "-am", "Peer index update");
    git(peer, "push", "-q", "origin", "main");
  }
  return { git, blobDigest, host, remote, node, head, write, scope, confirmation, calls, execute, advanceRemote, baseHead };
}

for (const [reason, change] of Object.entries({
  "third file": f => f.write("Third.md", "unapproved"),
  "article edited": f => f.write("Article.md", "other text"),
  "MOC edited": f => f.write("MOC.md", "different index"),
  "unrelated staged content": f => { f.write("Other.md", "private"); f.git(f.host, "add", "Other.md"); },
  "unpublished history": f => f.git(f.host, "commit", "--allow-empty", "-m", "Private history"),
  "peer updated MOC": f => f.advanceRemote(),
  "branch switched": f => f.git(f.host, "switch", "-q", "-c", "other"),
  "push destination changed": f => f.git(f.host, "remote", "set-url", "--push", "origin", f.node),
  "authorization revised": f => f.scope.policyRevision++,
})) {
  test(`knowledge receipt requires a new preview after ${reason}`, t => {
    const f = fixture(t);
    change(f);
    const snapshot = () => [f.head(f.host), f.head(f.remote), f.git(f.host, "ls-files", "--stage"),
      f.git(f.host, "status", "--porcelain"), f.git(f.host, "diff", "--binary")];
    const before = snapshot();
    assert.deepEqual(f.execute(), { state: "conflict" });
    assert.deepEqual(snapshot(), before);
    assert.deepEqual(f.calls, { commit: 0, push: 0, verify: 0 });
  });
}

function advanceHost(f) {
  const tree = f.git(f.host, "rev-parse", "HEAD^{tree}");
  const parent = f.git(f.host, "commit-tree", tree, "-p", "HEAD", "-m", "Concurrent history");
  f.git(f.host, "update-ref", "HEAD", parent);
  return parent;
}

test("compare-and-swap preserves a competing host commit after the tree was committed", t => {
  const f = fixture(t);
  let concurrent;
  const receipt = f.execute({ beforeUpdate: () => { concurrent = advanceHost(f); } });
  assert.equal(receipt.state, "conflict");
  assert.equal(f.git(f.host, "rev-parse", `${receipt.commit}^`), f.baseHead);
  assert.equal(f.head(f.host), concurrent);
  assert.equal(f.head(f.remote), f.baseHead);
  assert.deepEqual(f.calls, { commit: 1, push: 0, verify: 0 });
});

for (const [reason, interfere] of Object.entries({
  "different parent": advanceHost,
  "additional staged path": f => { f.write("Private.md", "private"); f.git(f.host, "add", "Private.md"); },
  "changed blob": f => { f.write("Article.md", "changed"); f.git(f.host, "add", "Article.md"); },
  "executable mode": (_, staged) => staged("update-index", "--chmod=+x", "Article.md"),
  "extra proposal path": (f, staged) => staged("update-index", "--add", "--cacheinfo",
    `100644,${f.git(f.host, "rev-parse", "HEAD:MOC.md")},Private.md`),
  "substituted proposal blob": (f, staged) => staged("update-index", "--cacheinfo",
    `100644,${f.git(f.host, "rev-parse", "HEAD:MOC.md")},Article.md`),
  "concurrent revocation": f => f.scope.policyRevision++,
})) {
  test(`host rejects ${reason} before commit and preserves the original index`, t => {
    const f = fixture(t);
    const snapshot = () => [f.head(f.host), digest(readFileSync(join(f.host, ".git", "index")))];
    const original = snapshot();
    let concurrent;
    const receipt = f.execute({ beforeCommit: staged => {
      assert.deepEqual(snapshot(), original);
      interfere(f, staged);
      concurrent = snapshot();
    } });
    assert.ok(concurrent);
    assert.deepEqual(receipt, { state: "conflict" });
    assert.equal(f.execute().state, "conflict");
    assert.deepEqual(snapshot(), concurrent);
    assert.equal(f.head(f.remote), f.baseHead);
    assert.deepEqual(f.calls, { commit: 0, push: 0, verify: 0 });
  });
}

for (const action of ["advanced", "deleted"]) {
  test(`remote default still at baseline cannot mask approved branch being ${action}`, t => {
    const f = fixture(t);
    assert.equal(f.confirmation.branch, "refs/heads/main");
    f.git(f.remote, "branch", "other", f.baseHead);
    const receipt = f.execute({ beforeCommit: () => {
      if (action === "advanced") f.advanceRemote();
      f.git(f.remote, "symbolic-ref", "HEAD", "refs/heads/other");
      if (action === "deleted") f.git(f.remote, "update-ref", "-d", f.confirmation.branch, f.baseHead);
    } });
    assert.equal(f.head(f.remote), f.baseHead);
    assert.equal(f.head(f.host), f.baseHead);
    assert.deepEqual(receipt, { state: "conflict" });
    assert.deepEqual(f.calls, { commit: 0, push: 0, verify: 0 });
  });
}

test("an approved local baseline cannot publish older unrelated history", t => {
  const f = fixture(t, { unpublished: true });
  const published = f.head(f.remote);
  assert.notEqual(f.baseHead, published);
  assert.deepEqual(f.execute(), { state: "conflict" });
  assert.equal(f.head(f.host), f.baseHead);
  assert.equal(f.head(f.remote), published);
  assert.deepEqual(f.calls, { commit: 0, push: 0, verify: 0 });
});

test("confirmed push contains exactly the approved before and after bytes", t => {
  const f = fixture(t);
  const receipt = f.execute();
  assert.deepEqual(receipt, { state: "pushed", commit: f.head(f.remote) });
  for (const { path, before, after } of f.confirmation.affected) {
    assert.equal(f.blobDigest(f.remote, `HEAD^:${path}`), before);
    assert.equal(f.blobDigest(f.remote, `HEAD:${path}`), after);
  }
  assert.deepEqual(f.calls, { commit: 1, push: 1, verify: 1 });
});

test("knowledge receipt rejects substitutions in every confirmation field", t => {
  const f = fixture(t);
  const original = structuredClone(f.confirmation);
  for (const field of Object.keys(original)) {
    f.confirmation[field] = null;
    assert.deepEqual(f.execute(), { state: "conflict" }, field);
    f.confirmation[field] = original[field];
  }
  for (const field of ["path", "mode", "before", "after"]) {
    f.confirmation.affected = structuredClone(original.affected);
    f.confirmation.affected[1][field] = "different";
    assert.deepEqual(f.execute(), { state: "conflict" }, field);
  }
  assert.deepEqual(f.calls, { commit: 0, push: 0, verify: 0 });
});

test("lost push ACK reconciles the original commit and waits for node fast-forward and search", t => {
  const f = fixture(t);
  const local = f.execute({ loseAck: true });
  const commit = f.head(f.host);
  assert.deepEqual(local, { state: "committed", commit });
  assert.equal(f.head(f.remote), commit);
  assert.equal(f.head(f.node), f.baseHead);
  assert.equal(f.git(f.host, "rev-parse", "HEAD^"), f.baseHead);
  assert.deepEqual(f.git(f.host, "diff", "--name-only", f.baseHead, commit).split("\n"), paths);
  assert.deepEqual(f.calls, { commit: 1, push: 1, verify: 0 });
  assert.deepEqual(f.execute(), { state: "pushed", commit });
  f.git(f.node, "fetch", "-q", "origin", "main");
  assert.deepEqual(f.execute(), { state: "pushed", commit });
  f.git(f.node, "merge", "-q", "--ff-only", "FETCH_HEAD");
  assert.deepEqual(f.execute(), { state: "searchable", commit });
  f.advanceRemote();
  assert.deepEqual(f.execute(), { state: "searchable", commit });
  assert.equal(f.head(f.host), commit);
  assert.deepEqual(f.calls, { commit: 1, push: 1, verify: 4 });
  t.diagnostic(JSON.stringify({ calls: f.calls, base: f.baseHead, commit, remote: f.head(f.remote), node: f.head(f.node) }));
});
