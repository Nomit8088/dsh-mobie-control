import assert from "node:assert/strict";
import test from "node:test";
import {
  BRIDGE_CAPABILITIES,
  CAP_WORKSPACE_GIT_DIFF,
  CAP_WORKSPACE_TREE,
  PLATFORM_BUSINESS_CONNECT_PATH,
  WORKSPACE_REVIEW_LIMITS,
  isWorkspaceRelativePath,
  parsePlatformBusinessConnectResponse,
  parseWorkspaceFileReadArgs,
  parseWorkspaceFileReadValue,
  parseWorkspaceGitDiffPatchArgs,
  parseWorkspaceGitDiffSummary,
  parseWorkspaceGitDiffSummaryArgs,
  parseWorkspaceTreeArgs,
  parseWorkspaceTreeValue,
} from "../lib/index.js";

test("workspace review capabilities are advertised in BRIDGE_CAPABILITIES", () => {
  assert.equal(CAP_WORKSPACE_GIT_DIFF, "workspace/git-diff");
  assert.equal(CAP_WORKSPACE_TREE, "workspace/tree");
  assert.ok(BRIDGE_CAPABILITIES.includes(CAP_WORKSPACE_GIT_DIFF));
  assert.ok(BRIDGE_CAPABILITIES.includes(CAP_WORKSPACE_TREE));
  assert.equal(PLATFORM_BUSINESS_CONNECT_PATH, "/api/v1/business-connect");
});

test("isWorkspaceRelativePath rejects traversal, .git, absolute, colon, and control chars", () => {
  assert.equal(isWorkspaceRelativePath("src/app.ts"), true);
  assert.equal(isWorkspaceRelativePath("", true), true);
  assert.equal(isWorkspaceRelativePath("", false), false);
  for (const bad of [
    "/etc/passwd",
    "../secret",
    "src/../secret",
    ".",
    "src/./a",
    ".git",
    ".GIT/config",
    "sub/.git/HEAD",
    "a\\b",
    "C:foo",
    "a\u0000b",
    "a//b",
  ]) {
    assert.equal(isWorkspaceRelativePath(bad, true), false, `should reject ${JSON.stringify(bad)}`);
  }
});

test("workspace git diff args and summary parsers validate strictly", () => {
  assert.deepEqual(parseWorkspaceGitDiffSummaryArgs({ sessionId: "s_1" }), { sessionId: "s_1" });
  assert.throws(() => parseWorkspaceGitDiffSummaryArgs({ sessionId: "s_1", extra: 1 }));
  assert.deepEqual(parseWorkspaceGitDiffPatchArgs({ sessionId: "s_1", path: "src/index.ts" }), {
    sessionId: "s_1",
    path: "src/index.ts",
  });
  assert.throws(() => parseWorkspaceGitDiffPatchArgs({ sessionId: "s_1", path: ".git/config" }));
  assert.throws(() => parseWorkspaceGitDiffPatchArgs({ sessionId: "s_1", path: "../a.ts" }));

  const parsed = parseWorkspaceGitDiffSummary({
    isGitRepo: true,
    branch: "main",
    files: [{ index: 0, path: "src/a.ts", added: 4, deleted: 1, status: "modified", unstaged: true }],
    total: 1,
    added: 4,
    deleted: 1,
    limited: false,
  });
  assert.equal(parsed?.branch, "main");
  assert.equal(parsed?.files.length, 1);
  assert.equal(parseWorkspaceGitDiffSummary(null), null);
  assert.deepEqual(
    parseWorkspaceGitDiffSummary({ isGitRepo: false, files: [], total: 0, added: 0, deleted: 0, limited: false }),
    { isGitRepo: false, files: [], total: 0, added: 0, deleted: 0, limited: false },
  );
  assert.throws(() =>
    parseWorkspaceGitDiffSummary({
      isGitRepo: false,
      files: [{ index: 0, path: "a.ts", added: 1, deleted: 0, status: "added" }],
      total: 1,
      added: 1,
      deleted: 0,
      limited: false,
    }),
  );
});

test("workspace tree and file read parsers validate bounds and reject .git", () => {
  assert.deepEqual(parseWorkspaceTreeArgs({ sessionId: "s_1", path: "src", cursor: "100", limit: 50 }), {
    sessionId: "s_1",
    path: "src",
    cursor: "100",
    limit: 50,
  });
  assert.throws(() => parseWorkspaceTreeArgs({ sessionId: "s_1", limit: WORKSPACE_REVIEW_LIMITS.treeMaxLimit + 1 }));
  assert.throws(() => parseWorkspaceTreeArgs({ sessionId: "s_1", path: "../out" }));

  const tree = parseWorkspaceTreeValue({
    path: "src",
    entries: [
      { name: "sub", path: "src/sub", kind: "dir" },
      { name: "app.ts", path: "src/app.ts", kind: "file", bytes: 42, readable: true },
    ],
    hasMore: false,
  });
  assert.equal(tree.entries.length, 2);
  assert.throws(() =>
    parseWorkspaceTreeValue({
      path: "",
      entries: [{ name: ".git", path: ".git", kind: "dir" }],
      hasMore: false,
    }),
  );

  assert.deepEqual(parseWorkspaceFileReadArgs({ sessionId: "s_1", path: "README.md" }), {
    sessionId: "s_1",
    path: "README.md",
  });
  assert.throws(() => parseWorkspaceFileReadArgs({ sessionId: "s_1", path: "" }));

  const file = parseWorkspaceFileReadValue({
    path: "README.md",
    name: "README.md",
    bytes: 5,
    content: "hello",
  });
  assert.equal(file.content, "hello");
  assert.throws(() =>
    parseWorkspaceFileReadValue({
      path: "big.txt",
      name: "big.txt",
      bytes: WORKSPACE_REVIEW_LIMITS.fileMaxBytes + 1,
      content: "",
    }),
  );
});

test("parsePlatformBusinessConnectResponse enforces subject consistency", () => {
  const b64_16 = "AAAAAAAAAAAAAAAAAAAAAA";
  const b64_32 = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  const b64_64 = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  const hex64 = "a".repeat(64);
  const hostId = `h_${"1".repeat(32)}`;
  const deviceId = `d_${"2".repeat(32)}`;
  const bindingId = `b_${"3".repeat(32)}`;
  const accountId = `acc_${b64_16}`;
  const registrationId = `reg_${b64_16}`;
  const now = 1_760_000_000_000;
  const binding = {
    accountId,
    hostId,
    registrationId,
    deviceId,
    platformId: "plat_main",
    platformOrigin: "https://platform.example.com",
    deviceKeyFingerprint: hex64,
    bindingId,
    socketUrl: "wss://100.64.0.10:3780/mobile/v3",
    tlsSpkiSha256B64: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
    hostPublicKey: b64_32,
    hostKeyFingerprint: hex64,
    expiresAt: now + 3_600_000,
  };
  const lease = {
    schemaVersion: 1,
    purpose: "business-lease",
    issuer: "plat_main",
    audience: { kind: "host", hostId },
    kid: "k_1",
    payload: {
      schemaVersion: 1,
      accountId,
      hostId,
      registrationId,
      deviceId,
      leaseId: `lease_${b64_16}`,
      loginSessionId: `ls_${b64_16}`,
      deviceKeyFingerprint: hex64,
      authEpoch: { account: 1, host: 1, registration: 1, membership: 1, grant: 1 },
      policyRevision: 1,
      issuedAt: now,
      expiresAt: now + 86_400_000,
      loginAbsoluteExpiresAt: now + 86_400_000 * 30,
    },
    signature: b64_64,
  };

  const ok = parsePlatformBusinessConnectResponse({
    schemaVersion: 1,
    binding,
    lease,
    presence: { hostId, state: "online", validForMs: 30_000 },
  });
  assert.ok(ok);
  assert.equal(ok.presence?.state, "online");

  const nullPresence = parsePlatformBusinessConnectResponse({
    schemaVersion: 1,
    binding,
    lease,
    presence: null,
  });
  assert.ok(nullPresence);
  assert.equal(nullPresence.presence, null);

  // Presence for a different hostId must be rejected
  assert.equal(
    parsePlatformBusinessConnectResponse({
      schemaVersion: 1,
      binding,
      lease,
      presence: { hostId: `h_${"9".repeat(32)}`, state: "online", validForMs: 30_000 },
    }),
    null,
  );

  // Lease for a different deviceKeyFingerprint must be rejected
  assert.equal(
    parsePlatformBusinessConnectResponse({
      schemaVersion: 1,
      binding,
      lease: { ...lease, payload: { ...lease.payload, deviceKeyFingerprint: "b".repeat(64) } },
      presence: null,
    }),
    null,
  );
});
