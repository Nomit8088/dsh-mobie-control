import assert from "node:assert/strict";
import test from "node:test";
import {
  BRIDGE_CAPABILITIES, WORKSPACE_MANAGEMENT_METHODS, WORKSPACE_RECEIPT_PAGE_LIMIT,
  isWorkspaceManagementMethod, parseWorkspaceManagementArgs as parseArgs, parseWorkspaceManagementValue as parseValue,
} from "../lib/index.js";

const target = { workspaceId: "w1" };
const operation = { ...target, operationId: "op-1" };
const requests = {
  "workspace/management/get": target,
  "workspace/reorder": { ...operation, orderRevision: "sequence-1", beforeWorkspaceId: "w2" },
  "workspace/rename/checked": { ...operation, revision: "r1", title: "官网改版" },
  "workspace/remove/checked": { ...operation, revision: "r1" },
  "workspace/operation/status": operation,
  "workspace/archive/preview": { ...target, includePinned: false },
  "workspace/archive/commit": { ...operation, revision: "r1", previewId: "p1", includePinned: false },
  "workspace/archive/status": { ...operation, cursor: "page-2", limit: 2 },
};
const badArgs = (method, raw) => assert.throws(() => parseArgs(method, raw), { code: "protocol/args-invalid" });
const badValue = (method, raw, args) => assert.throws(() => parseValue(method, raw, args), { code: "protocol/bad-frame" });

test("CET-084 optional methods stay outside default capabilities and accept only their exact fields", () => {
  assert.deepEqual(WORKSPACE_MANAGEMENT_METHODS, Object.keys(requests));
  for (const [method, raw] of Object.entries(requests)) {
    assert.equal(BRIDGE_CAPABILITIES.includes(method), false);
    assert.equal(isWorkspaceManagementMethod(method), true);
    assert.deepEqual(parseArgs(method, raw), raw);
    assert.notEqual(parseArgs(method, raw), raw);
    for (const extra of [{ path: "/tmp/a" }, { accountId: "other" }, { stopActivity: true }, { sessionIds: [] }, { recursive: true }]) {
      badArgs(method, { ...raw, ...extra });
    }
    for (const workspaceId of [null, "", "  ", "../other", "w/2", "w\\2", "x".repeat(257)]) badArgs(method, { ...raw, workspaceId });
    if (raw.operationId) {
      for (const operationId of [null, "", "  ", "op\n2", "a".repeat(129)]) badArgs(method, { ...raw, operationId });
    }
    for (const key of Object.keys(raw)) {
      if (["cursor", "limit", "beforeWorkspaceId"].includes(key)) continue;
      const { [key]: _, ...incomplete } = raw;
      badArgs(method, incomplete);
    }
  }
  for (const method of ["workspace/remove", "workspace/rename", "session/reorder", "workspace/archive/all"]) {
    assert.equal(isWorkspaceManagementMethod(method), false);
    badArgs(method, operation);
  }
  let reads = 0;
  badArgs("workspace/management/get", { get workspaceId() { reads++; return "w1"; } });
  assert.equal(reads, 0);
});

test("CET-084 B01/B02 a checked change and its status are bound to one target, operation and action", () => {
  const reorder = "workspace/reorder";
  const last = { ...operation, orderRevision: "sequence-1" };
  assert.deepEqual(parseArgs(reorder, last), last);
  badArgs(reorder, { ...last, beforeWorkspaceId: "w1" });
  const ordered = { ...operation, action: "reorder", state: "completed", workspaceIds: ["w1", "w2"], orderRevision: "sequence-2" };
  assert.deepEqual(parseValue(reorder, ordered, requests[reorder]), ordered);
  badValue(reorder, ordered, last);
  for (const workspaceIds of [["w2", "w1"], ["w1", "w2", "w1"], ["w2"], ["w1", "w3", "w2"]]) {
    badValue(reorder, { ...ordered, workspaceIds }, requests[reorder]);
  }
  const rename = "workspace/rename/checked";
  for (const title of ["", " ", " padded", "padded ", "x\u0000", "x\u007f", "x".repeat(257), "😀".repeat(129)]) {
    badArgs(rename, { ...requests[rename], title });
  }
  assert.equal(parseArgs(rename, { ...requests[rename], title: "名".repeat(256) }).title.length, 256);
  const removed = { ...operation, action: "remove", state: "completed", removed: true };
  const renamed = { ...operation, action: "rename", state: "completed", revision: "r2" };
  badValue(rename, removed);
  badValue("workspace/remove/checked", renamed);
  badValue("workspace/remove/checked", { ...removed, removed: false });
  const status = "workspace/operation/status";
  const unknown = { ...operation, action: "remove", state: "unknown" };
  for (const item of [ordered, renamed, removed, unknown]) {
    assert.deepEqual(parseValue(status, item, operation), item);
    badValue(status, { ...item, workspaceId: "other" }, operation);
    badValue(status, { ...item, operationId: "op-2" }, operation);
  }
  badValue(status, { ...unknown, removed: true });
  badValue(status, { ...unknown, action: "archive" });
});

test("CET-084 B02 incomplete or protected impact cannot authorize removal", () => {
  const method = "workspace/management/get";
  const actions = { reorder: false, rename: false, remove: false, preview: true, archive: false };
  const removeImpact = { complete: true, total: 135, unarchived: 126, blockedBy: ["active", "pending"] };
  const metadata = { ...target, revision: "r1", title: "官网改版", workspaceIds: ["w2", "w1"], orderRevision: "sequence-1", actions, removeImpact };
  assert.deepEqual(parseValue(method, metadata, target), metadata);
  badValue(method, { ...metadata, workspaceIds: ["w2"] });
  badValue(method, { ...metadata, actions: { ...actions, preview: false, archive: true } });
  badValue(method, { ...metadata, removeImpact: { ...removeImpact, total: 125 } });
  badValue(method, { ...metadata, removeImpact: { ...removeImpact, blockedBy: ["active", "active"] } });
  const allowed = { ...metadata, actions: { ...actions, remove: true } };
  badValue(method, allowed);
  badValue(method, { ...allowed, removeImpact: { ...removeImpact, complete: false, blockedBy: [] } });
  assert.equal(parseValue(method, { ...allowed, removeImpact: { ...removeImpact, blockedBy: [] } }).actions.remove, true);
});

test("CET-084 B03 a preview is bound to the pin choice and never issues a ticket for incomplete or empty scope", () => {
  const method = "workspace/archive/preview";
  const risks = { active: 1, pending: 1, worktree: 2, unknown: 12 };
  const preview = { ...target, includePinned: false, complete: true, revision: "r1", unarchived: 126,
    eligible: 109, skippedByReason: { ...risks, pinned: 1 }, previewId: "p1", expiresAt: 1000 };
  assert.deepEqual(parseValue(method, preview, requests[method]), preview);
  const included = { ...preview, includePinned: true, eligible: 110, skippedByReason: risks, previewId: "p2" };
  assert.deepEqual(parseValue(method, included, { ...target, includePinned: true }), included);
  badValue(method, included, requests[method]);
  for (const patch of [{ eligible: 110 }, { complete: false }, { includePinned: true }, { expiresAt: 0 },
    { skippedByReason: { ...risks, hidden: 1 } }, { eligible: 0, skippedByReason: { unknown: 126 } }]) {
    badValue(method, { ...preview, ...patch });
  }
  const { expiresAt, previewId, ...readOnly } = preview;
  assert.equal(parseValue(method, { ...readOnly, complete: false }).previewId, undefined);
  badValue(method, { ...readOnly, expiresAt });
  badValue(method, { ...readOnly, previewId });
});

test("CET-084 B04/B05 paginated receipts conserve the original total and keep an unresolved item distinct from success", () => {
  const status = "workspace/archive/status";
  const query = requests[status];
  for (const limit of [0, 1.5, WORKSPACE_RECEIPT_PAGE_LIMIT + 1]) badArgs(status, { ...query, limit });
  for (const cursor of ["", " ", "x".repeat(1025)]) badArgs(status, { ...query, cursor });
  const counts = { archived: 106, skipped: 17, failed: 2, unknown: 1, remaining: 0 };
  const failed = { sessionId: "s17", result: "failed", reason: "changed" };
  const unknown = { sessionId: "s19", result: "unknown", reason: "receipt_missing" };
  const receipt = { ...operation, state: "needs_check", unarchivedAtPreview: 126, counts,
    items: [failed, unknown], nextCursor: "page-3" };
  assert.deepEqual(parseValue("workspace/archive/commit", receipt, requests["workspace/archive/commit"]), receipt);
  assert.deepEqual(parseValue(status, receipt, query), receipt);
  const resolved = { ...receipt, state: "partial", counts: { ...counts, archived: 107, unknown: 0 },
    items: [failed, { sessionId: "s19", result: "archived" }] };
  assert.deepEqual(parseValue(status, resolved, query), resolved);
  const completed = { ...resolved, state: "completed", counts: { ...resolved.counts, archived: 109, failed: 0 }, items: [resolved.items[1]] };
  assert.deepEqual(parseValue(status, completed, query), completed);
  for (const patch of [{ state: "completed" }, { state: "partial" }, { counts: { ...counts, archived: 107 } },
    { items: [unknown, { ...unknown, sessionId: "s20" }] }, { items: [failed, failed] }, { items: [] },
    { items: [{ ...unknown, result: "archived" }] }, { items: [{ ...failed, path: "secret" }] },
    { items: [{ ...unknown, reason: "untrusted free text" }] }, { nextCursor: "page-2" }, { operationId: "other" }]) {
    badValue(status, { ...receipt, ...patch }, query);
  }
  badValue(status, receipt, { ...query, limit: 1 });
  badValue(status, { ...resolved, items: [unknown] });
});
