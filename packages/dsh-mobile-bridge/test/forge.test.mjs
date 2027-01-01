import assert from "node:assert/strict";
import test from "node:test";
import {
  BridgeError,
  CAP_FORGE_REVIEW,
  FORGE_METHODS,
  forgeChangeRequestCanonicalId,
} from "@dsh-mobile/protocol";
import { inject } from "../src/index.ts";
import { ForgeBridgeService, parseUnifiedDiffFiles } from "../src/forge.ts";
import { dispatchExtensionRpc } from "../src/bridge-rpc-extensions.ts";

function makeFakeHost() {
  const ghRef = {
    repository: { forge: "github", host: "github.com", owner: "Nomit8088", name: "dsh-mobie-control" },
    number: 86,
  };
  const glRef = {
    repository: { forge: "gitlab", host: "gitlab.internal.corp", owner: "corp", name: "platform-api" },
    number: 86,
  };
  const ghUrl = "https://github.com/Nomit8088/dsh-mobie-control/pull/86";
  const glUrl = "https://gitlab.internal.corp/corp/platform-api/-/merge_requests/86";

  const bindingsBySession = new Map([
    ["s_1", [{ url: ghUrl, origin: "tracked", dismissed: false }]],
    ["s_2", [{ url: glUrl, origin: "discovered", dismissed: false }]],
  ]);
  const liveSessions = new Map([
    ["s_1", { id: "s_1" }],
  ]);
  let flushed = [];
  let resolvedCold = [];

  const snapshots = new Map([
    [ghUrl, {
      ref: ghRef,
      url: ghUrl,
      title: "feat(forge): readonly review",
      state: "open",
      draft: false,
      author: "alice",
      headBranch: "feat/cet-086",
      headSha: "aaaa1111",
      baseBranch: "master",
      additions: 120,
      deletions: 12,
      mergeability: "mergeable",
      mergeReady: true,
      reviewDecision: "approved",
      reviewers: [{ kind: "user", login: "bob", requested: false, codeOwner: false, verdict: "approved" }],
      checks: [{ name: "unit", state: "success", workflow: "CI", url: null, startedAt: null, completedAt: null }],
      checksRollup: "success",
      unresolvedThreads: 0,
      updatedAt: "2026-12-31T10:00:00.000Z",
    }],
    [glUrl, {
      ref: glRef,
      url: glUrl,
      title: "fix(auth): webhook timeout",
      state: "open",
      draft: false,
      author: "chan",
      headBranch: "fix/webhook",
      headSha: "bbbb2222",
      baseBranch: "main",
      additions: 40,
      deletions: 8,
      mergeability: "mergeable",
      mergeReady: false,
      reviewDecision: "changes-requested",
      reviewers: [{ kind: "user", login: "david", requested: true, codeOwner: false, verdict: "changes-requested" }],
      checks: [{ name: "e2e", state: "failure", workflow: "GitLab CI", url: null, startedAt: null, completedAt: null }],
      checksRollup: "failure",
      unresolvedThreads: 1,
      updatedAt: "2026-12-31T09:00:00.000Z",
    }],
  ]);

  const sampleDiff = [
    "diff --git a/src/forge.ts b/src/forge.ts",
    "new file mode 100644",
    "--- /dev/null",
    "+++ b/src/forge.ts",
    "@@ -0,0 +1,3 @@",
    "+export const a = 1;",
    "+export const b = 2;",
    "+export const c = 3;",
    "diff --git a/test/forge.test.mjs b/test/forge.test.mjs",
    "--- a/test/forge.test.mjs",
    "+++ b/test/forge.test.mjs",
    "@@ -1,2 +1,2 @@",
    "-old",
    "+new",
    " ctx",
    "diff --git a/assets/logo.png b/assets/logo.png",
    "Binary files /dev/null and b/assets/logo.png differ",
  ].join("\n");

  const forge = {
    describe(family) {
      return family === "github" ? { forge: "github", label: "GitHub" } : { forge: "gitlab", label: "GitLab" };
    },
    changeRequestFromUrl(url) {
      const clean = url.replace(/\/+$/, "");
      if (clean === ghUrl) return ghRef;
      if (clean === glUrl) return glRef;
      return undefined;
    },
    changeRequestUrl(ref) {
      return ref.repository.forge === "github" ? ghUrl : glUrl;
    },
    viewer: {
      sources() {
        return [
          { forge: "github", hosts: ["github.com"], filters: new Set(["review-requested", "authored", "involved"]), maxItems: 50 },
          { forge: "gitlab", hosts: ["gitlab.internal.corp"], filters: new Set(["review-requested", "authored", "involved"]), maxItems: 50 },
        ];
      },
      async list(family, query) {
        if (family === "github" && query.filter === "review-requested") {
          return {
            viewer: "chan",
            total: 1,
            items: [{
              ref: ghRef,
              state: "open",
              url: ghUrl,
              title: "feat(forge): readonly review",
              draft: false,
              author: { login: "alice" },
              headSha: "aaaa1111",
              checksRollup: "success",
              reviewDecision: "approved",
              updatedAt: "2026-12-31T10:00:00.000Z",
            }],
          };
        }
        if (family === "gitlab" && query.filter === "authored") {
          return {
            viewer: "chan",
            total: 1,
            items: [{
              ref: glRef,
              state: "open",
              url: glUrl,
              title: "fix(auth): webhook timeout",
              draft: false,
              author: { login: "chan" },
              headSha: "bbbb2222",
              checksRollup: "failure",
              reviewDecision: "changes-requested",
              updatedAt: "2026-12-31T09:00:00.000Z",
            }],
          };
        }
        return { viewer: "chan", total: 0, items: [] };
      },
    },
    status: {
      latest(ref) {
        const u = forge.changeRequestUrl(ref);
        const snap = snapshots.get(u);
        return snap ? { key: u, fetchedAt: 1000, snapshot: snap } : undefined;
      },
      async fetchChecks(ref) {
        const u = forge.changeRequestUrl(ref);
        return snapshots.get(u) ?? { code: "not-found", message: "missing" };
      },
    },
    code: {
      async diff() {
        return sampleDiff;
      },
    },
    discussion: {
      async readDescription() {
        return { body: "PR description body", labels: [{ name: "cet-086", color: "3b66f5" }], createdAt: "2026-12-31T08:00:00.000Z" };
      },
      async readActivity() {
        return {
          items: [
            { kind: "commit", at: "2026-12-31T08:30:00.000Z", actor: { login: "alice" }, sha: "aaaa1111", title: "feat: initial" },
            { kind: "review", at: "2026-12-31T09:30:00.000Z", actor: { login: "bob" }, verdict: "approved", body: "LGTM", comments: 1, url: null },
          ],
          truncated: false,
        };
      },
    },
    review: {
      async read(_ref, headSha) {
        return {
          headSha,
          threads: [{
            path: "src/forge.ts",
            side: "R",
            subject: "line",
            current: { startLine: 2, endLine: 2 },
            original: { startLine: 2, endLine: 2 },
            resolved: false,
            comments: [{ author: { login: "bob" }, body: "check boundary", createdAt: "2026-12-31T09:30:00.000Z" }],
          }],
        };
      },
    },
  };

  const forgeSession = {
    changeRequests(session) {
      return (bindingsBySession.get(session.id) ?? [])
        .filter((b) => !b.dismissed)
        .map((b) => ({ url: b.url, origin: b.origin, ref: forge.changeRequestFromUrl(b.url) ?? null, update: null }));
    },
    track(session, url) {
      const list = bindingsBySession.get(session.id) ?? [];
      const existing = list.find((b) => b.url === url);
      if (existing) existing.dismissed = false;
      else list.push({ url, origin: "tracked", dismissed: false });
      bindingsBySession.set(session.id, list);
    },
    dismiss(session, url) {
      const list = bindingsBySession.get(session.id) ?? [];
      for (const b of list) {
        if (b.url === url) b.dismissed = true;
      }
    },
  };

  const sessionsStore = {
    get(id) { return liveSessions.get(id); },
    async flush(session) { flushed.push(session.id); return true; },
  };

  const sessionProjections = {
    getProjectionsFromCache(header) {
      return { values: { forgeChangeRequests: bindingsBySession.get(header.id) ?? [] } };
    },
  };

  const controller = {
    async resolveAgent(sessionId) {
      resolvedCold.push(sessionId);
      const session = { id: sessionId };
      liveSessions.set(sessionId, session);
      return { agent: { session } };
    },
    async projections({ sessionId }) {
      return { values: { forgeChangeRequests: bindingsBySession.get(sessionId) ?? [] } };
    },
  };

  const services = new Map([
    ["forge", forge],
    ["forgeSession", forgeSession],
    ["sessions", sessionsStore],
    ["sessionProjections", sessionProjections],
  ]);

  const ownerSessions = [
    { sessionId: "s_1", title: "CET-086 协议梳理", workspaceId: "w_1", updatedAt: 2000 },
    { sessionId: "s_2", title: "MR !86 鉴权修复", workspaceId: "w_2", updatedAt: 1500 },
    { sessionId: "s_3", title: "空闲会话", workspaceId: "w_1", updatedAt: 1000 },
  ];

  const service = new ForgeBridgeService({
    getService: (name) => services.get(name),
    controller,
    listOwnerSessions: async () => ownerSessions,
    workspaceTitle: (wid) => (wid === "w_1" ? "dsh-mobie-control" : "platform-api"),
    now: () => 1700000000000,
  });

  return { service, services, ghUrl, glUrl, flushed, resolvedCold, forge };
}

test("plugin inject list never declares forge or forgeSession so hosts without forge-bundle load cleanly", () => {
  assert.ok(!inject.includes("forge"));
  assert.ok(!inject.includes("forgeSession"));
});

test("lazy probe degrades cleanly when ctx.forge or ctx.forgeSession is absent", async () => {
  const services = new Map();
  const svc = new ForgeBridgeService({
    getService: (name) => services.get(name),
    controller: { async resolveAgent() { return { error: {} }; }, async projections() { return null; } },
    listOwnerSessions: async () => [],
  });
  assert.equal(svc.available, false);
  await assert.rejects(() => svc.list({}, () => {}, new AbortController().signal), (err) => err instanceof BridgeError && err.code === "forge/unavailable");
});

test("cross-platform same-number PR #86 and self-hosted GitLab MR !86 stay strictly isolated", async () => {
  const { service, ghUrl, glUrl, resolvedCold } = makeFakeHost();
  assert.equal(service.available, true);
  const signal = new AbortController().signal;

  const list = await service.list({}, () => {}, signal);
  assert.equal(list.items.length, 2);
  assert.deepEqual(list.counts, { all: 2, mergeable: 1, authored: 1, involved: 2 });

  const ghItem = list.items.find((i) => i.key.forge === "github");
  const glItem = list.items.find((i) => i.key.forge === "gitlab");
  assert.ok(ghItem && glItem);
  assert.equal(ghItem.key.number, 86);
  assert.equal(glItem.key.number, 86);
  assert.notEqual(forgeChangeRequestCanonicalId(ghItem.key), forgeChangeRequestCanonicalId(glItem.key));
  assert.deepEqual(ghItem.linkedSessionIds, ["s_1"]);
  assert.deepEqual(glItem.linkedSessionIds, ["s_2"]);
  // Reading list & bindings must NEVER wake cold session s_2.
  assert.equal(resolvedCold.length, 0);

  const ghDetail = await service.detail({ url: ghUrl }, () => {}, signal);
  const glDetail = await service.detail({ url: glUrl }, () => {}, signal);
  assert.equal(ghDetail.key.forge, "github");
  assert.equal(ghDetail.prefix, "#");
  assert.equal(ghDetail.linkedSessions.map((s) => s.sessionId).join(","), "s_1");
  assert.equal(glDetail.key.forge, "gitlab");
  assert.equal(glDetail.prefix, "!");
  assert.equal(glDetail.linkedSessions.map((s) => s.sessionId).join(","), "s_2");
});

test("diff files and per-file patch enforce frame budget and surface binary/test/threads", async () => {
  const { service, ghUrl, forge } = makeFakeHost();
  const signal = new AbortController().signal;

  const files = await service.diffFiles({ url: ghUrl }, () => {}, signal);
  assert.equal(files.files.length, 3);
  assert.equal(files.files[0]?.status, "added");
  assert.equal(files.files[0]?.isTest, false);
  assert.equal(files.files[0]?.threadCount, 1);
  assert.equal(files.files[1]?.isTest, true);
  assert.equal(files.files[2]?.binary, true);

  const textPatch = await service.diffPatch({ url: ghUrl, path: "src/forge.ts" }, () => {}, signal);
  assert.equal(textPatch.patch.kind, "text");
  assert.equal(textPatch.threads?.length, 1);

  const binPatch = await service.diffPatch({ url: ghUrl, path: "assets/logo.png" }, () => {}, signal);
  assert.equal(binPatch.patch.kind, "binary");

  // Huge diff file returns too-large instead of blowing the 1 MiB frame budget.
  const hugeLines = Array.from({ length: 1500 }, (_, i) => `+line ${i}`).join("\n");
  forge.code.diff = async () => `diff --git a/big.ts b/big.ts\n--- /dev/null\n+++ b/big.ts\n@@ -0,0 +1,1500 @@\n${hugeLines}\n`;
  const hugePatch = await service.diffPatch({ url: ghUrl, headSha: "cccc3333", path: "big.ts" }, () => {}, signal);
  assert.equal(hugePatch.patch.kind, "too-large");

  // Direct parser smoke check for rename
  const renamed = parseUnifiedDiffFiles("diff --git a/old.ts b/new.ts\nrename from old.ts\nrename to new.ts\n@@ -1,1 +1,1 @@\n-a\n+b\n");
  assert.equal(renamed[0]?.status, "renamed");
  assert.equal(renamed[0]?.oldPath, "old.ts");
  assert.equal(renamed[0]?.path, "new.ts");
});

test("many-to-many session link and unlink sync bidirectionally via forgeSession.track / dismiss", async () => {
  const { service, ghUrl, glUrl, flushed, resolvedCold } = makeFakeHost();
  const signal = new AbortController().signal;

  // Link cold session s_2 to GitHub #86 (now s_2 has BOTH glUrl and ghUrl; ghUrl has BOTH s_1 and s_2)
  const linked = await service.linkSession({ sessionId: "s_2", url: `${ghUrl}/` }, () => {}, signal);
  assert.deepEqual(linked.linkedSessions.map((s) => s.sessionId).sort(), ["s_1", "s_2"]);
  assert.ok(resolvedCold.includes("s_2"));
  assert.ok(flushed.includes("s_2"));

  const bindings = await service.sessionBindings({ sessionId: "s_2" }, () => {}, signal);
  assert.equal(bindings.sessions.length, 1);
  assert.equal(bindings.sessions[0]?.items.length, 2);

  // Unlink s_1 from ghUrl -> only s_2 remains on ghUrl; glUrl on s_2 is untouched
  const unlinked = await service.unlinkSession({ sessionId: "s_1", url: ghUrl }, () => {}, signal);
  assert.deepEqual(unlinked.linkedSessions.map((s) => s.sessionId), ["s_2"]);

  const glBindings = await service.detail({ url: glUrl }, () => {}, signal);
  assert.deepEqual(glBindings.linkedSessions.map((s) => s.sessionId), ["s_2"]);
});

test("extension RPC strictly denies shared instances and non-owners with permission/denied", async () => {
  const { service, ghUrl } = makeFakeHost();
  const conn = {
    id: "c_1",
    generation: 1,
    signal: new AbortController().signal,
    negotiatedCapabilities: [CAP_FORGE_REVIEW],
  };

  for (const method of FORGE_METHODS) {
    const args = method === "forge/list" || method === "forge/session/bindings"
      ? {}
      : method === "forge/detail" || method === "forge/diff/files"
        ? { url: ghUrl }
        : method === "forge/diff/patch"
          ? { url: ghUrl, path: "src/forge.ts" }
          : { sessionId: "s_1", url: ghUrl };

    // Shared connection -> permission/denied
    await assert.rejects(
      () => dispatchExtensionRpc({
        shared: true,
        canUseForge: () => true,
        forge: () => service,
        objectGuard: () => {},
      }, conn, { t: "req", id: "r1", method, args }),
      (err) => err instanceof BridgeError && err.code === "permission/denied",
    );

    // Non-owner exclusive connection -> permission/denied
    await assert.rejects(
      () => dispatchExtensionRpc({
        shared: false,
        canUseForge: () => false,
        forge: () => service,
        objectGuard: () => {},
      }, conn, { t: "req", id: "r2", method, args }),
      (err) => err instanceof BridgeError && err.code === "permission/denied",
    );
  }

  // Exclusive owner succeeds
  const ok = await dispatchExtensionRpc({
    shared: false,
    canUseForge: () => true,
    forge: () => service,
    objectGuard: () => {},
  }, conn, { t: "req", id: "r3", method: "forge/list", args: {} });
  assert.equal(ok?.ok, true);
});
