import assert from "node:assert/strict";
import test from "node:test";
import {
  BRIDGE_CAPABILITIES,
  CAP_FORGE_REVIEW,
  FORGE_METHODS,
  forgeChangeRequestCanonicalId,
  forgePrefixForFamily,
  forgeShortRepoName,
  isForgeChangeRequestUrl,
  isForgeMethod,
  parseForgeChangeRequestKey,
  parseForgeDetailArgs,
  parseForgeDetailValue,
  parseForgeDiffFilesArgs,
  parseForgeDiffFilesValue,
  parseForgeDiffPatchArgs,
  parseForgeDiffPatchValue,
  parseForgeListArgs,
  parseForgeListValue,
  parseForgeSessionBindingsArgs,
  parseForgeSessionBindingsValue,
  parseForgeSessionLinkArgs,
  parseForgeSessionLinkValue,
  parseForgeSessionUnlinkValue,
} from "../src/index.ts";

test("CAP_FORGE_REVIEW is declared in BRIDGE_CAPABILITIES and FORGE_METHODS recognized", () => {
  assert.equal(CAP_FORGE_REVIEW, "forge/review/v1");
  assert.ok(BRIDGE_CAPABILITIES.includes(CAP_FORGE_REVIEW));
  for (const method of FORGE_METHODS) assert.equal(isForgeMethod(method), true);
  assert.equal(isForgeMethod("forge/merge"), false);
});

test("canonical id strictly separates cross-platform, multi-host, cross-repo same-number requests", () => {
  const gh86 = parseForgeChangeRequestKey({
    forge: "GitHub",
    host: "GitHub.com",
    repository: "Nomit8088/dsh-mobie-control",
    number: 86,
    url: "https://github.com/Nomit8088/dsh-mobie-control/pull/86",
  });
  const gl86 = parseForgeChangeRequestKey({
    forge: "gitlab",
    host: "gitlab.internal.corp",
    repository: "corp/platform-api",
    number: 86,
    url: "https://gitlab.internal.corp/corp/platform-api/-/merge_requests/86",
  });
  const ghOther86 = parseForgeChangeRequestKey({
    forge: "github",
    host: "github.com",
    repository: "Nomit8088/bridge-core",
    number: 86,
    url: "https://github.com/Nomit8088/bridge-core/pull/86",
  });
  assert.equal(gh86.forge, "github");
  assert.equal(gh86.host, "github.com");
  assert.notEqual(forgeChangeRequestCanonicalId(gh86), forgeChangeRequestCanonicalId(gl86));
  assert.notEqual(forgeChangeRequestCanonicalId(gh86), forgeChangeRequestCanonicalId(ghOther86));
  assert.equal(forgePrefixForFamily(gh86.forge), "#");
  assert.equal(forgePrefixForFamily(gl86.forge), "!");
  assert.equal(forgeShortRepoName("corp/group/platform-api"), "platform-api");
});

test("URL and argument parsers reject credentials, non-http schemes, path traversal, and unknown keys", () => {
  assert.equal(isForgeChangeRequestUrl("https://github.com/a/b/pull/1"), true);
  assert.equal(isForgeChangeRequestUrl("https://user:pass@github.com/a/b/pull/1"), false);
  assert.equal(isForgeChangeRequestUrl("file:///etc/passwd"), false);
  assert.equal(isForgeChangeRequestUrl("javascript:alert(1)"), false);

  assert.deepEqual(parseForgeListArgs(undefined), {});
  assert.deepEqual(parseForgeListArgs({ filter: "mergeable", refresh: true, limit: 25 }), {
    filter: "mergeable",
    refresh: true,
    limit: 25,
  });
  assert.throws(() => parseForgeListArgs({ filter: "unknown" }));
  assert.throws(() => parseForgeListArgs({ limit: 0 }));
  assert.throws(() => parseForgeListArgs({ extra: 1 }));

  assert.deepEqual(parseForgeDetailArgs({ url: "https://github.com/a/b/pull/86" }), {
    url: "https://github.com/a/b/pull/86",
  });
  assert.throws(() => parseForgeDetailArgs({ url: "ftp://github.com/a/b/pull/86" }));

  assert.deepEqual(parseForgeDiffFilesArgs({ url: "https://github.com/a/b/pull/86", headSha: "deadbeef" }), {
    url: "https://github.com/a/b/pull/86",
    headSha: "deadbeef",
  });
  assert.throws(() => parseForgeDiffFilesArgs({ url: "https://github.com/a/b/pull/86", headSha: "not-a-sha!" }));

  assert.deepEqual(parseForgeDiffPatchArgs({ url: "https://github.com/a/b/pull/86", path: "src/index.ts" }), {
    url: "https://github.com/a/b/pull/86",
    path: "src/index.ts",
  });
  assert.throws(() => parseForgeDiffPatchArgs({ url: "https://github.com/a/b/pull/86", path: "../secret" }));
  assert.throws(() => parseForgeDiffPatchArgs({ url: "https://github.com/a/b/pull/86", path: ".git/config" }));

  assert.deepEqual(parseForgeSessionBindingsArgs({ sessionId: "s_1" }), { sessionId: "s_1" });
  assert.deepEqual(parseForgeSessionLinkArgs({ sessionId: "s_1", url: "https://github.com/a/b/pull/86" }), {
    sessionId: "s_1",
    url: "https://github.com/a/b/pull/86",
  });
  assert.throws(() => parseForgeSessionLinkArgs({ sessionId: "", url: "https://github.com/a/b/pull/86" }));
});

test("response parsers validate list, detail, diff, and session binding payloads", () => {
  const ghKey = {
    forge: "github",
    host: "github.com",
    repository: "Nomit8088/dsh-mobie-control",
    number: 86,
    url: "https://github.com/Nomit8088/dsh-mobie-control/pull/86",
  };
  const glKey = {
    forge: "gitlab",
    host: "gitlab.internal.corp",
    repository: "corp/platform-api",
    number: 86,
    url: "https://gitlab.internal.corp/corp/platform-api/-/merge_requests/86",
  };

  const list = parseForgeListValue({
    items: [
      {
        key: ghKey,
        shortRepo: "dsh-mobie-control",
        prefix: "#",
        title: "feat(forge): readonly review",
        state: "open",
        draft: false,
        author: "alice",
        headBranch: "feat/cet-086",
        baseBranch: "master",
        headSha: "abcdef12",
        checksRollup: "success",
        reviewDecision: "approved",
        mergeability: "mergeable",
        mergeReady: true,
        additions: 120,
        deletions: 10,
        approvalsApproved: 2,
        approvalsTotal: 2,
        commentsCount: 3,
        categories: ["mergeable", "involved"],
        linkedSessionIds: ["s_1"],
        updatedAt: "2026-12-31T10:00:00.000Z",
      },
      {
        key: glKey,
        shortRepo: "platform-api",
        prefix: "!",
        title: "fix(auth): webhook timeout",
        state: "open",
        draft: false,
        author: "chan",
        headSha: "12345678",
        checksRollup: "failure",
        reviewDecision: "changes-requested",
        mergeability: "mergeable",
        categories: ["authored", "involved"],
        linkedSessionIds: [],
        updatedAt: "2026-12-31T09:00:00.000Z",
      },
    ],
    counts: { all: 2, mergeable: 1, authored: 1, involved: 2 },
    hosts: [
      { forge: "github", host: "github.com", label: "GitHub", state: "ready" },
      { forge: "gitlab", host: "gitlab.internal.corp", label: "GitLab", state: "ready" },
    ],
    fetchedAt: 1700000000000,
  });
  assert.equal(list.items.length, 2);
  assert.equal(list.counts.mergeable, 1);

  // Duplicate canonical id is rejected
  assert.throws(() => parseForgeListValue({
    ...list,
    items: [list.items[0], list.items[0]],
  }));

  const detail = parseForgeDetailValue({
    key: ghKey,
    shortRepo: "dsh-mobie-control",
    prefix: "#",
    title: "feat(forge): readonly review",
    state: "open",
    draft: false,
    author: "alice",
    headBranch: "feat/cet-086",
    baseBranch: "master",
    headSha: "abcdef12",
    additions: 120,
    deletions: 10,
    mergeability: "mergeable",
    mergeReady: true,
    reviewDecision: "approved",
    checksRollup: "success",
    checks: [{ name: "unit", state: "success", workflow: "CI", url: null, startedAt: null, completedAt: null }],
    reviewers: [{ kind: "user", login: "bob", requested: false, codeOwner: false, verdict: "approved" }],
    unresolvedThreads: 0,
    description: "Details here",
    labels: [{ name: "feature", color: "3b66f5" }],
    activity: [
      { kind: "commit", at: "2026-12-31T08:00:00.000Z", actor: "alice", sha: "abcdef1", title: "init" },
      { kind: "review", at: "2026-12-31T09:00:00.000Z", actor: "bob", verdict: "approved", body: "LGTM", comments: 0 },
      { kind: "comment", at: "2026-12-31T09:30:00.000Z", actor: "alice", body: "Thanks" },
    ],
    linkedSessions: [{ sessionId: "s_1", title: "CET-086", workspaceId: "w_1", workspaceTitle: "dsh", updatedAt: 1000, origin: "tracked" }],
    updatedAt: "2026-12-31T10:00:00.000Z",
    fetchedAt: 1700000000000,
  });
  assert.equal(detail.linkedSessions.length, 1);

  const files = parseForgeDiffFilesValue({
    key: ghKey,
    headSha: "abcdef12",
    files: [{ index: 0, path: "src/forge.ts", status: "added", added: 10, deleted: 0, isTest: false }],
    total: 1,
    added: 10,
    deleted: 0,
    limited: false,
  });
  assert.equal(files.files[0]?.status, "added");

  const patch = parseForgeDiffPatchValue({
    headSha: "abcdef12",
    path: "src/forge.ts",
    patch: {
      kind: "text",
      coarse: false,
      before: false,
      after: false,
      hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 1, lines: ["+export const ok = true;"] }],
    },
    threads: [{ side: "R", line: 1, resolved: false, comments: [{ author: "bob", body: "nice", createdAt: "2026-12-31T09:00:00.000Z" }] }],
  });
  assert.equal(patch.patch.kind, "text");

  const bindings = parseForgeSessionBindingsValue({
    sessions: [{ sessionId: "s_1", items: [{ key: ghKey, shortRepo: "dsh-mobie-control", prefix: "#", origin: "tracked", title: "feat" }] }],
  });
  assert.equal(bindings.sessions[0]?.items[0]?.origin, "tracked");

  const linkRes = parseForgeSessionLinkValue({
    sessionId: "s_1",
    key: ghKey,
    origin: "tracked",
    linkedSessions: [{ sessionId: "s_1", origin: "tracked" }],
  });
  assert.equal(linkRes.linkedSessions.length, 1);

  const unlinkRes = parseForgeSessionUnlinkValue({
    sessionId: "s_1",
    key: ghKey,
    linkedSessions: [],
  });
  assert.equal(unlinkRes.linkedSessions.length, 0);
});
