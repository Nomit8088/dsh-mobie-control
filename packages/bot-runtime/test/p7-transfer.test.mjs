// P7 E08 ∩ E09/E10: confirmed cross-space transfer from the development space into the personal
// Notion library. Synthetic data only: two-space fixture, mock Notion upstream, temp ledger.
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  BotSpaceService,
  BotSpaceTransfers,
  SPACE_TRANSFER_DEFAULT_TTL_MS,
  redactTransferText,
} from "../lib/index.js";
import { personalKnowledge } from "../lib/knowledge-personal.js";
import { IDS, MARK, createActor, createPolicy, createTwoSpaceFixture } from "./p7-fixture.mjs";

const LIB = "lib_p7_personal_notion";
const DEV_LIB = "lib_p7_dev_notes";
const EXCERPT_MARK = "ZQXDEXC7";
const CODE_MARK = "ZQXDCODE7";
const EXCERPT = `排查方法：先看网关日志 ${EXCERPT_MARK}，再按顺序重启。`;
const DEV_SOURCE = [
  EXCERPT,
  `客户 ACME 的入口 https://build.kingeye.internal/ops?id=1 以及 10.2.3.4:8080、mini.corp.example.com，`,
  `联系人 ops@kingeye.example，记录 acc_p7secret0 与 /Users/dev/kingeye/conf。`,
  "```",
  `const key = "${CODE_MARK}";`,
  "```",
  `正文标记 ${MARK.devBody}`,
].join("\n");
const DEV_LEAKS = [MARK.devBody, MARK.devTitle, MARK.devSummary, MARK.devMemory, CODE_MARK, "kingeye", "10.2.3.4",
  "ops@", "acc_p7secret0", "/Users/dev", "https://", "corp.example"];

function binding(overrides = {}) {
  return {
    platformId: IDS.platformId, nodeId: IDS.nodeId, accountId: IDS.accountId, botId: IDS.botId, spaceId: IDS.personal,
    libraryId: LIB, provider: "notion", connectionId: "conn_p7_notion", connectionRevision: 1, policyRevision: 1,
    bindingRevision: 1, enabled: true, connected: true, actions: ["manage", "read", "write"], ...overrides,
  };
}

/** Mock Notion upstream (shape of the P6 knowledge-notion fixture). */
function notionMock() {
  const items = new Map();
  const add = (id, parentId, kind, value) => items.set(id, { id, parentId, kind, value, readable: true, writable: true, truncated: false });
  add("root-a", null, "page", "Personal A");
  add("root-b", null, "page", "Personal B");
  const state = { revision: 1, pages: 0 };
  const creates = [];
  const api = {
    async exchange() { return { token: "synthetic-token", expiresAt: Date.now() + 3_600_000 }; },
    async revision() { return `r${state.revision}`; },
    async inspect(_token, id) { return items.has(id) ? { ...items.get(id) } : { id, readable: false }; },
    async children(_token, parentId) {
      return { ids: [...items.values()].filter(item => item.parentId === parentId).map(item => item.id), nextCursor: null, truncated: false };
    },
    async create(_token, draft, revision) {
      assert.equal(revision, `r${state.revision}`);
      creates.push({ ...draft });
      const id = `page-${++state.pages}`;
      add(id, draft.parentId, "page", draft.title);
      draft.text.split("\n").forEach((line, index) => add(`${id}-b${index}`, id, "text", line));
      state.revision++;
      return { id };
    },
  };
  return { api, items, creates, state };
}

async function setup({ policy = {}, ttlMs } = {}) {
  const f = createTwoSpaceFixture();
  const base = createPolicy();
  f.policyState.value = createPolicy({
    bindings: [binding(), binding({ spaceId: IDS.dev, libraryId: DEV_LIB, connectionId: "conn_p7_dev" })],
    ...policy,
    spaces: policy.spaces ?? base.spaces,
  });
  const clock = { now: 1_800_000_000_000 };
  const roots = { [LIB]: ["root-a"], [DEV_LIB]: ["root-dev"] };
  const transfers = new BotSpaceTransfers({
    store: f.ledger.spaceTransfers, router: f.router, threads: f.ledger.threads, now: () => clock.now, ttlMs,
    targetRoots: target => target.accountId === IDS.accountId && target.botId === IDS.botId ? roots[target.libraryId] : undefined,
  });
  const db = new DatabaseSync(join(f.dir, "ledger.sqlite"), { readOnly: true });
  const count = (sql, ...args) => db.prepare(sql).get(...args).n;

  // Index synthetic history: one dev message with the excerpt + leak candidates, one other dev message, one personal one.
  const { botId, accountId } = IDS;
  f.ledger.threads.indexHistoryMessages(botId, accountId, f.devThread.threadId, [
    { messageId: "msg_dev_1", role: "user", content: DEV_SOURCE, createdAt: 1 },
    { messageId: "msg_dev_2", role: "assistant", content: `${MARK.devSummary} ${MARK.devMemory} 发布灰度`, createdAt: 2 },
  ], 2, { spaceId: IDS.dev, contextId: f.devThread.threadId });
  f.ledger.threads.indexHistoryMessages(botId, accountId, f.personalThread.threadId, [
    { messageId: "msg_personal_1", role: "user", content: `健身计划 ${MARK.personalBody}`, createdAt: 3 },
  ], 3, { spaceId: IDS.personal, contextId: f.personalThread.threadId });

  // Personal Notion connection, authorized in the personal topic, root page `root-a`.
  const notion = notionMock();
  const personal = personalKnowledge(f.router.route(f.personalActor.current).knowledge, LIB, notion.api);
  await personal.connection.completeAuthorization(personal.connection.beginAuthorization(), "synthetic-code");
  await personal.connection.selectRoots(["root-a"]);
  const writes = { calls: 0 };
  const writer = async (draft, check) => {
    writes.calls++;
    assert.deepEqual(Object.keys(draft).sort(), ["libraryId", "rootRef", "text", "title", "toSpaceId", "transferId"]);
    const preview = await personal.connection.previewTemplate(draft.rootRef, draft.title, draft.text);
    check();
    const page = await personal.connection.confirmTemplate(preview.previewId);
    return { pageId: page.id };
  };
  const service = new BotSpaceService({ router: f.router, labels: f.ledger.spaceLabels, transfers, writer });
  const contextsBefore = count("SELECT COUNT(*) AS n FROM space_contexts");
  return {
    ...f, clock, roots, transfers, notion, personal, writer, writes, service, count,
    devPrepare: (extra = {}) => transfers.prepare(f.devActor.current, {
      sourceRefs: [{ messageId: "msg_dev_1", excerpt: EXCERPT }], toSpaceId: IDS.personal,
      targetRef: { libraryId: LIB, rootRef: "root-a" }, title: "排查方法", ...extra,
    }),
    rows: () => count("SELECT COUNT(*) AS n FROM space_transfers"),
    state: transferId => db.prepare("SELECT state FROM space_transfers WHERE transfer_id = ?").get(transferId)?.state,
    async selectRoots(ids) {
      await personal.connection.selectRoots(ids);
      roots[LIB] = ids;
    },
    notionText: () => [...notion.items.values()].map(item => item.value).join("\n"),
    contextsBefore,
    close() {
      db.close();
      f.close();
    },
  };
}

const scopeDenied = message => error => {
  assert.equal(error.code, "permission/denied");
  assert.match(error.message, /^scope\/denied/);
  if (message) assert.match(error.message, message);
  return true;
};

test("egress-denied source yields no preview and stores no row", async () => {
  const devClosed = createPolicy().spaces.map(space => space.spaceId === IDS.dev ? { ...space, egress: false } : space);
  const s = await setup({ policy: { spaces: devClosed } });
  try {
    let caught;
    assert.throws(() => s.devPrepare(), error => (caught = error, scopeDenied(/egress/)(error)));
    assert.equal(JSON.stringify({ message: caught.message, details: caught.details }).includes(EXCERPT_MARK), false);
    assert.equal(s.rows(), 0);
    assert.equal(s.notion.creates.length, 0);
  } finally { s.close(); }
});

test("personal space with egress=false cannot be prepared towards dev", async () => {
  const s = await setup();
  try {
    assert.throws(() => s.transfers.prepare(s.personalActor.current, {
      sourceRefs: [{ messageId: "msg_personal_1" }], toSpaceId: IDS.dev, targetRef: { libraryId: DEV_LIB, rootRef: "root-dev" },
    }), scopeDenied(/egress/));
    assert.equal(s.rows(), 0);
  } finally { s.close(); }
});

test("prepare builds only a minimal redacted candidate from owned source messages", async () => {
  const s = await setup();
  try {
    const prepared = s.devPrepare();
    assert.equal(prepared.preview.text, redactTransferText(EXCERPT));
    assert.ok(prepared.preview.text.includes(EXCERPT_MARK));
    assert.match(prepared.digest, /^[0-9a-f]{64}$/);
    assert.equal(prepared.expiresAt, s.clock.now + SPACE_TRANSFER_DEFAULT_TTL_MS);
    assert.equal(prepared.preview.bytes, Buffer.byteLength(prepared.preview.title) + Buffer.byteLength(prepared.preview.text));
    assert.deepEqual(prepared.preview.targetRef, { libraryId: LIB, rootRef: "root-a" });
    assert.equal(prepared.preview.fromSpaceId, IDS.dev);

    // Whole message without an excerpt: code, links, hosts, IPs, e-mail, paths and internal IDs are removed.
    const whole = s.transfers.prepare(s.devActor.current, {
      sourceRefs: [{ messageId: "msg_dev_1" }], toSpaceId: IDS.personal, targetRef: { libraryId: LIB, rootRef: "root-a" },
    });
    for (const leak of [CODE_MARK, "kingeye", "10.2.3.4", "ops@", "acc_p7secret0", "/Users/dev", "https://", "corp.example", "const key"]) {
      assert.equal(whole.preview.text.includes(leak), false, leak);
    }
    assert.match(whole.preview.text, /\[code removed\]/);
    assert.match(whole.preview.text, /\[link removed\]/);
    assert.match(whole.preview.text, /\[email removed\]/);
    assert.match(whole.preview.text, /\[address removed\]/);

    // Excerpt must be an exact substring of the source.
    assert.throws(() => s.devPrepare({ sourceRefs: [{ messageId: "msg_dev_1", excerpt: `${EXCERPT}x` }] }),
      error => error.code === "protocol/args-invalid");
    // Sources from another space, another topic or unknown IDs are denied without detail.
    for (const sourceRefs of [
      [{ messageId: "msg_dev_1" }, { messageId: "msg_personal_1" }],
      [{ messageId: "msg_personal_1" }],
      [{ messageId: "msg_missing" }],
    ]) {
      assert.throws(() => s.transfers.prepare(s.devActor.current, { sourceRefs, toSpaceId: IDS.personal, targetRef: { libraryId: LIB, rootRef: "root-a" } }),
        scopeDenied());
    }
    // Unbound target root, unknown library and logged-out actor.
    assert.throws(() => s.devPrepare({ targetRef: { libraryId: LIB, rootRef: "root-b" } }), scopeDenied(/root/));
    assert.throws(() => s.devPrepare({ targetRef: { libraryId: "lib_unknown", rootRef: "root-a" } }), scopeDenied());
    s.devActor.state.loggedIn = false;
    assert.throws(() => s.devPrepare(), scopeDenied());
    s.devActor.state.loggedIn = true;
    // Group chats and non-owner accounts never prepare.
    assert.throws(() => s.transfers.prepare(createActor("group:p7", {}).current, {
      sourceRefs: [{ messageId: "msg_dev_1" }], toSpaceId: IDS.personal, targetRef: { libraryId: LIB, rootRef: "root-a" },
    }), scopeDenied());
    assert.equal(s.rows(), 2);
    assert.equal(s.notion.creates.length, 0);
  } finally { s.close(); }
});

test("approve writes exactly the preview bytes once under the bound root; replay writes nothing", async () => {
  const s = await setup();
  try {
    const prepared = s.devPrepare();
    const confirmed = s.transfers.confirm(s.devActor.current, { transferId: prepared.transferId, digest: prepared.digest, decision: "approve" });
    assert.equal(confirmed.state, "approved");
    assert.match(confirmed.approvedRef, /^apr_/);
    assert.equal(s.notion.creates.length, 0, "approval alone does not write");

    const written = await s.transfers.consume(s.devActor.current, confirmed.approvedRef, s.writer);
    assert.equal(written.state, "written");
    assert.deepEqual(s.notion.creates, [{ parentId: "root-a", title: prepared.preview.title, text: prepared.preview.text }]);
    assert.equal(Buffer.byteLength(s.notion.creates[0].title) + Buffer.byteLength(s.notion.creates[0].text), prepared.preview.bytes);
    assert.equal(s.notion.items.get(written.pageId).parentId, "root-a");
    assert.equal(s.state(prepared.transferId), "written");

    // Replay: confirm again, consume again, or approve via the service: no second write.
    assert.throws(() => s.transfers.confirm(s.devActor.current, { transferId: prepared.transferId, digest: prepared.digest, decision: "approve" }),
      scopeDenied(/no longer pending/));
    await assert.rejects(s.transfers.consume(s.devActor.current, confirmed.approvedRef, s.writer), scopeDenied(/already used/));
    await assert.rejects(s.service.writeApproved(s.devActor.current, confirmed.approvedRef), scopeDenied());
    assert.equal(s.notion.creates.length, 1);
    assert.equal(s.writes.calls, 1);

    // Dev markers other than the excerpt never reach the personal library.
    const library = s.notionText();
    assert.ok(library.includes(EXCERPT_MARK));
    for (const leak of DEV_LEAKS) assert.equal(library.includes(leak), false, leak);
    // The research context is not carried into the personal space: no new context, no personal history rows.
    assert.equal(s.count("SELECT COUNT(*) AS n FROM space_contexts"), s.contextsBefore);
    assert.equal(s.count("SELECT COUNT(*) AS n FROM thread_history_index WHERE space_id = ?", IDS.personal), 1);
    assert.equal(s.count("SELECT COUNT(*) AS n FROM thread_history_index WHERE space_id = ? AND content LIKE ?", IDS.personal, `%${EXCERPT_MARK}%`), 0);
    // The stored row no longer holds the preview after the terminal state.
    assert.equal(s.count("SELECT COUNT(*) AS n FROM space_transfers WHERE text <> '' OR title <> ''"), 0);
  } finally { s.close(); }
});

test("changing the target root after preview rejects the old confirmation and creates no page", async () => {
  const s = await setup();
  try {
    const prepared = s.devPrepare();
    await s.selectRoots(["root-b"]);
    assert.throws(() => s.transfers.confirm(s.devActor.current, { transferId: prepared.transferId, digest: prepared.digest, decision: "approve" }),
      scopeDenied(/changed/));
    assert.equal(s.state(prepared.transferId), "invalidated");
    // Restoring the root does not revive it.
    await s.selectRoots(["root-a"]);
    assert.throws(() => s.transfers.confirm(s.devActor.current, { transferId: prepared.transferId, digest: prepared.digest, decision: "approve" }),
      scopeDenied());

    // Root changed between approval and write: the approved reference is refused.
    const second = s.devPrepare();
    const approved = s.transfers.confirm(s.devActor.current, { transferId: second.transferId, digest: second.digest, decision: "approve" });
    await s.selectRoots(["root-b"]);
    await assert.rejects(s.transfers.consume(s.devActor.current, approved.approvedRef, s.writer), scopeDenied(/changed/));
    assert.equal(s.writes.calls, 0);
    assert.equal(s.notion.creates.length, 0);
    assert.equal([...s.notion.items.keys()].some(id => id.startsWith("page-")), false);
  } finally { s.close(); }
});

test("reject and cancel create no page and never yield a reference", async () => {
  const s = await setup();
  try {
    for (const decision of ["reject", "cancel"]) {
      const prepared = s.devPrepare();
      const result = s.transfers.confirm(s.devActor.current, { transferId: prepared.transferId, digest: prepared.digest, decision });
      assert.deepEqual(result, { state: decision === "reject" ? "rejected" : "cancelled" });
      assert.throws(() => s.transfers.confirm(s.devActor.current, { transferId: prepared.transferId, digest: prepared.digest, decision: "approve" }),
        scopeDenied());
    }
    assert.equal(s.notion.creates.length, 0);
    assert.equal(s.count("SELECT COUNT(*) AS n FROM space_transfers WHERE approved_ref IS NOT NULL"), 0);
  } finally { s.close(); }
});

test("policy, space or binding revision change between prepare and confirm is rejected", async () => {
  const changes = {
    policy: p => ({ ...p, revision: p.revision + 1 }),
    sourceSpace: p => ({ ...p, spaces: p.spaces.map(sp => sp.spaceId === IDS.dev ? { ...sp, revision: sp.revision + 1 } : sp) }),
    targetSpace: p => ({ ...p, spaces: p.spaces.map(sp => sp.spaceId === IDS.personal ? { ...sp, revision: sp.revision + 1 } : sp) }),
    sourceEgress: p => ({ ...p, spaces: p.spaces.map(sp => sp.spaceId === IDS.dev ? { ...sp, egress: false } : sp) }),
    binding: p => ({ ...p, bindings: p.bindings.map(b => b.libraryId === LIB ? { ...b, bindingRevision: 2 } : b) }),
    connection: p => ({ ...p, bindings: p.bindings.map(b => b.libraryId === LIB ? { ...b, connectionRevision: 2 } : b) }),
    writeRevoked: p => ({ ...p, bindings: p.bindings.map(b => b.libraryId === LIB ? { ...b, actions: ["manage", "read"] } : b) }),
  };
  for (const [name, change] of Object.entries(changes)) {
    const s = await setup();
    try {
      const prepared = s.devPrepare();
      s.policyState.value = change(s.policyState.value);
      assert.throws(() => s.transfers.confirm(s.devActor.current, { transferId: prepared.transferId, digest: prepared.digest, decision: "approve" }),
        scopeDenied(), name);
      assert.equal(s.state(prepared.transferId), "invalidated", name);
      assert.equal(s.notion.creates.length, 0, name);
    } finally { s.close(); }
  }
  // Same for a change after approval and before the write.
  const s = await setup();
  try {
    const prepared = s.devPrepare();
    const approved = s.transfers.confirm(s.devActor.current, { transferId: prepared.transferId, digest: prepared.digest, decision: "approve" });
    s.policyState.value = { ...s.policyState.value, revision: 9 };
    await assert.rejects(s.transfers.consume(s.devActor.current, approved.approvedRef, s.writer), scopeDenied());
    assert.equal(s.writes.calls, 0);
  } finally { s.close(); }
});

test("expired, wrong digest, foreign actor and in-flight revocation are rejected", async () => {
  const s = await setup({ ttlMs: 60_000 });
  try {
    const expired = s.devPrepare();
    s.clock.now += 60_000;
    assert.throws(() => s.transfers.confirm(s.devActor.current, { transferId: expired.transferId, digest: expired.digest, decision: "approve" }),
      scopeDenied(/expired/));
    assert.equal(s.state(expired.transferId), "expired");

    const digest = s.devPrepare();
    assert.throws(() => s.transfers.confirm(s.devActor.current, { transferId: digest.transferId, digest: "0".repeat(64), decision: "approve" }),
      scopeDenied(/digest/));
    assert.throws(() => s.transfers.confirm(s.devActor.current, { transferId: digest.transferId, digest: digest.digest, decision: "approve" }),
      scopeDenied());

    // Another topic, another account or a logged-out actor cannot see or confirm the transfer.
    const owned = s.devPrepare();
    const args = { transferId: owned.transferId, digest: owned.digest, decision: "approve" };
    assert.throws(() => s.transfers.confirm(s.personalActor.current, args), scopeDenied());
    assert.throws(() => s.transfers.confirm(createActor(s.devThread.threadId, { accountId: IDS.otherAccountId }).current, args), scopeDenied());
    s.devActor.state.loggedIn = false;
    assert.throws(() => s.transfers.confirm(s.devActor.current, args), scopeDenied());
    s.devActor.state.loggedIn = true;
    assert.equal(s.state(owned.transferId), "pending");

    // Approved reference expires with the transfer.
    const late = s.devPrepare();
    const approved = s.transfers.confirm(s.devActor.current, { transferId: late.transferId, digest: late.digest, decision: "approve" });
    s.clock.now += 60_000;
    await assert.rejects(s.transfers.consume(s.devActor.current, approved.approvedRef, s.writer), scopeDenied(/expired/));

    // Revocation while the writer runs, before its final check: nothing is created, the transfer is
    // invalidated (not unknown) and the reference is spent.
    const inflight = s.devPrepare();
    const ok = s.transfers.confirm(s.devActor.current, { transferId: inflight.transferId, digest: inflight.digest, decision: "approve" });
    const revoking = async (draft, check) => {
      s.policyState.value = { ...s.policyState.value, revision: 5 };
      return s.writer(draft, check);
    };
    await assert.rejects(s.transfers.consume(s.devActor.current, ok.approvedRef, revoking));
    assert.equal(s.state(inflight.transferId), "invalidated");
    assert.equal(s.notion.creates.length, 0);
    await assert.rejects(s.transfers.consume(s.devActor.current, ok.approvedRef, s.writer), scopeDenied());
    assert.equal(s.notion.creates.length, 0);
  } finally { s.close(); }
});

test("BotSpaceService parses frames strictly and keeps existing wire errors", async () => {
  const s = await setup();
  try {
    const dev = s.devThread.threadId;
    const list = await s.service.handle("bot/space/list", s.devActor.current, { threadId: dev });
    assert.deepEqual(list.items.map(item => [item.spaceId, item.egress, item.labelRevision]), [[IDS.personal, false, 0], [IDS.dev, true, 0]]);
    assert.deepEqual(await s.service.handle("bot/space/configure", s.devActor.current,
      { threadId: dev, spaceId: IDS.dev, label: "Kingeye 研发", expectedRevision: 0 }), { spaceId: IDS.dev, revision: 1 });
    await assert.rejects(s.service.handle("bot/space/configure", s.devActor.current,
      { threadId: dev, spaceId: IDS.dev, label: "x", expectedRevision: 0 }), error => error.code === "protocol/args-invalid");
    await assert.rejects(s.service.handle("bot/space/configure", s.devActor.current,
      { threadId: dev, spaceId: IDS.dev, label: "x", expectedRevision: 1, egress: false }), error => error.code === "protocol/args-invalid");
    await assert.rejects(s.service.handle("bot/space/configure", createActor(dev, { accountId: IDS.otherAccountId }).current,
      { threadId: dev, spaceId: IDS.dev, label: "x", expectedRevision: 1 }), scopeDenied());
    assert.equal((await s.service.handle("bot/space/list", s.devActor.current, { threadId: dev })).items[1].label, "Kingeye 研发");
    assert.equal(s.policyState.value.spaces.find(sp => sp.spaceId === IDS.dev).egress, true, "configure never touches policy");

    assert.deepEqual(await s.service.handle("bot/space/resolve", s.devActor.current, { threadId: dev, messageId: "m_new" }),
      { mode: "primary", spaceId: IDS.dev, contextId: dev });
    const temporary = await s.service.handle("bot/space/resolve", s.devActor.current, { threadId: dev, messageId: "m_new", explicitTarget: IDS.personal });
    assert.equal(temporary.mode, "temporary");
    assert.match(temporary.contextId, /^ctx_/);
    const empty = s.ledger.threads.createThread(IDS.botId, IDS.accountId, "new");
    const chooser = await s.service.handle("bot/space/resolve", createActor(empty.threadId).current, { threadId: empty.threadId, messageId: "m1" });
    assert.equal(chooser.mode, "choose");
    assert.equal(chooser.choices.length, 2);
    // An explicit target on that empty topic binds it as primary; a later different target is only temporary.
    const emptyActor = createActor(empty.threadId).current;
    assert.deepEqual(await s.service.handle("bot/space/resolve", emptyActor, { threadId: empty.threadId, messageId: "m1", explicitTarget: IDS.dev }),
      { mode: "primary", spaceId: IDS.dev, contextId: empty.threadId });
    assert.equal(s.ledger.spaces.threadScope(IDS.botId, IDS.accountId, empty.threadId)?.spaceId, IDS.dev);
    const second = await s.service.handle("bot/space/resolve", emptyActor, { threadId: empty.threadId, messageId: "m2", explicitTarget: IDS.personal });
    assert.equal(second.mode, "temporary");
    assert.equal(s.ledger.spaces.threadScope(IDS.botId, IDS.accountId, empty.threadId)?.spaceId, IDS.dev);
    // A non-empty unbound topic is never bound by an explicit target.
    const busy = s.ledger.threads.createThread(IDS.botId, IDS.accountId, "busy");
    s.ledger.threads.indexHistoryMessages(IDS.botId, IDS.accountId, busy.threadId, [{ messageId: "m_busy", role: "user", content: "旧内容", createdAt: 1 }]);
    const busyRoute = await s.service.handle("bot/space/resolve", createActor(busy.threadId).current,
      { threadId: busy.threadId, messageId: "m3", explicitTarget: IDS.dev });
    assert.equal(busyRoute.mode, "temporary");
    assert.equal(s.ledger.spaces.threadScope(IDS.botId, IDS.accountId, busy.threadId), null);

    // Thread mismatch between frame and live actor, malformed frames.
    await assert.rejects(s.service.handle("bot/space/list", s.devActor.current, { threadId: s.personalThread.threadId }), scopeDenied());
    await assert.rejects(s.service.handle("bot/space/transfer/prepare", s.devActor.current, { threadId: dev, sourceRefs: [], toSpaceId: IDS.personal,
      targetRef: { libraryId: LIB, rootRef: "root-a" } }), error => error.code === "protocol/args-invalid");

    const prepared = await s.service.handle("bot/space/transfer/prepare", s.devActor.current, { threadId: dev,
      sourceRefs: [{ messageId: "msg_dev_1", excerpt: EXCERPT }], toSpaceId: IDS.personal, targetRef: { libraryId: LIB, rootRef: "root-a" } });
    assert.equal(prepared.preview.text, redactTransferText(EXCERPT));
    const confirmed = await s.service.handle("bot/space/transfer/confirm", s.devActor.current,
      { threadId: dev, transferId: prepared.transferId, digest: prepared.digest, decision: "approve" });
    const written = await s.service.writeApproved(s.devActor.current, confirmed.approvedRef);
    assert.equal(written.state, "written");
    assert.equal(s.notion.creates.length, 1);

    // Classify delegates to the injected migration only after parsing; absent → denied.
    await assert.rejects(s.service.handle("bot/space/memory/classify", s.devActor.current,
      { threadId: dev, batchId: "b1", memoryIds: ["m1"], targetLevel: "space", spaceId: IDS.dev }), scopeDenied());
    const calls = [];
    const withMigration = new BotSpaceService({ router: s.router, labels: s.ledger.spaceLabels, transfers: s.transfers,
      migration: { classify(current, input) { calls.push([current().threadId, input]); return { revision: 2, changed: 1 }; } } });
    assert.deepEqual(await withMigration.handle("bot/space/memory/classify", s.devActor.current,
      { threadId: dev, batchId: "b1", memoryIds: ["m1"], targetLevel: "space", spaceId: IDS.dev }), { revision: 2, changed: 1 });
    assert.deepEqual(calls, [[dev, { batchId: "b1", memoryIds: ["m1"], targetLevel: "space", spaceId: IDS.dev }]]);
    await assert.rejects(withMigration.handle("bot/space/memory/classify", s.devActor.current,
      { threadId: dev, batchId: "b2", memoryIds: ["m1"], targetLevel: "global", spaceId: IDS.dev }), error => error.code === "protocol/args-invalid");
    await assert.rejects(withMigration.handle("bot/space/unknown", s.devActor.current, {}), error => error.code === "protocol/unknown-method");
    assert.equal(calls.length, 1);
  } finally { s.close(); }
});

test("redaction normalizes and strips hidden characters before matching and removes phone numbers", () => {
  const cases = [
    ["pass\u0001word=hunter2", ["hunter2"]],
    ["pass\u200bword=hunter2", ["hunter2"]],
    ["ghp\u0002_ABCDEFGHijklmnop1234", ["ABCDEFGH", "ghp"]],
    ["ghp\u200d_ABCDEFGHijklmnop1234", ["ABCDEFGH", "ghp"]],
    ["内网 10\u0003.0.0.1", ["10.0.0.1", "10"]],
    ["内网 10\u2060.0.0.1", ["10.0.0.1"]],
    ["内网 １０.０.０.１", ["10.0.0.1", "１０"]],
    ["link ｈｔｔｐｓ://ex\u00ADample.com/x", ["example", "https"]],
    ["客户张三 电话 13800138000 报价 120万", ["13800138000"]],
    ["电话 138-0013-8000 或 +86 138 0013 8000", ["0013", "8000"]],
    ["电话 １３８００１３８０００", ["13800138000"]],
    ["座机 010-12345678", ["12345678"]],
    ["call +1 (555) 123-4567 or +44 20 7946 0958", ["555", "4567", "7946", "0958"]],
    ["office (021) 6123 4567", ["6123", "4567"]],
  ];
  for (const [input, leaks] of cases) {
    const output = redactTransferText(input);
    for (const leak of leaks) assert.equal(output.includes(leak), false, `${JSON.stringify(input)} -> ${JSON.stringify(output)}`);
    assert.equal(/[\p{Cf}]|[^\P{Cc}\n\t]/u.test(output), false, JSON.stringify(output));
  }
  assert.match(redactTransferText("电话 13800138000"), /\[phone removed\]/);
  // Ordinary prose, times and versions survive.
  assert.equal(redactTransferText("会议 12:30 讨论 v1.2 版本，预算 120 万。"), "会议 12:30 讨论 v1.2 版本,预算 120 万。");
});

test("bypass forms are removed from the preview and the written page holds exactly the preview bytes", async () => {
  const s = await setup();
  try {
    const source = [
      "数据库密码：ZQXPW2024abc，令牌是 9fK2xQ7LmPz",
      "主机 10.0.0\u034F.12、10.2\uFE0F.3.4、10。20。30。40，访问 kingeye\u034F.corp",
      "key=QWxhZGRpbjpvcGVuIHNlc2FtZQ== 登录 kingeye-db01 跑 migrate",
      "执行 SELECT * FROM customer WHERE name='张三'",
      `结论：按顺序重启即可 ${EXCERPT_MARK}`,
    ].join("\n");
    s.ledger.threads.indexHistoryMessages(IDS.botId, IDS.accountId, s.devThread.threadId, [
      { messageId: "msg_dev_bypass", role: "user", content: source, createdAt: 4 },
    ], 4, { spaceId: IDS.dev, contextId: s.devThread.threadId });
    const prepared = s.transfers.prepare(s.devActor.current, {
      sourceRefs: [{ messageId: "msg_dev_bypass" }], toSpaceId: IDS.personal, targetRef: { libraryId: LIB, rootRef: "root-a" }, title: "密码：ZQXPW2024abc",
    });
    const leaks = ["ZQXPW2024abc", "9fK2xQ7LmPz", "10.0.0", "3.4", "10.20", "kingeye", "QWxhZGRp", "db01", "customer", "张三", "\u034F", "\uFE0F"];
    for (const leak of leaks) assert.equal(`${prepared.preview.title}\n${prepared.preview.text}`.includes(leak), false, leak);
    assert.equal(prepared.preview.text, redactTransferText(source));
    assert.ok(prepared.preview.text.includes(`结论:按顺序重启即可 ${EXCERPT_MARK}`));
    const { approvedRef } = s.transfers.confirm(s.devActor.current, { transferId: prepared.transferId, digest: prepared.digest, decision: "approve" });
    assert.equal((await s.transfers.consume(s.devActor.current, approvedRef, s.writer)).state, "written");
    assert.deepEqual(s.notion.creates, [{ parentId: "root-a", title: prepared.preview.title, text: prepared.preview.text }]);
    for (const leak of leaks) assert.equal(s.notionText().includes(leak), false, leak);
  } finally { s.close(); }
});

test("consume: failures before the final check invalidate, only a started upstream write is unknown", async () => {
  const s = await setup();
  try {
    const approve = () => {
      const prepared = s.devPrepare();
      const { approvedRef } = s.transfers.confirm(s.devActor.current, { transferId: prepared.transferId, digest: prepared.digest, decision: "approve" });
      return { transferId: prepared.transferId, approvedRef };
    };
    // Writer fails before calling check().
    const early = approve();
    await assert.rejects(s.transfers.consume(s.devActor.current, early.approvedRef, async () => { throw new Error("offline"); }), scopeDenied(/not written/));
    assert.equal(s.state(early.transferId), "invalidated");
    // check() itself throws because the target root changed after the claim.
    const checked = approve();
    await assert.rejects(s.transfers.consume(s.devActor.current, checked.approvedRef, async (draft, check) => {
      s.roots[LIB] = ["root-b"];
      check();
      throw new Error("unreachable");
    }), scopeDenied(/changed/));
    assert.equal(s.state(checked.transferId), "invalidated");
    s.roots[LIB] = ["root-a"];
    // Writer returns without a page after the commit point: unknown.
    const blank = approve();
    await assert.rejects(s.transfers.consume(s.devActor.current, blank.approvedRef, async (_draft, check) => { check(); return {}; }), scopeDenied(/unknown/));
    assert.equal(s.state(blank.transferId), "unknown");
    // Upstream fails after check() passed: unknown, never offered again.
    const late = approve();
    s.notion.api.create = async () => { throw Object.assign(new Error("lost reply"), { status: 503 }); };
    await assert.rejects(s.transfers.consume(s.devActor.current, late.approvedRef, s.writer));
    assert.equal(s.state(late.transferId), "unknown");
    for (const { approvedRef } of [early, checked, blank, late]) {
      await assert.rejects(s.transfers.consume(s.devActor.current, approvedRef, s.writer), scopeDenied());
    }
    assert.equal(s.notion.creates.length, 0);
    // The service maps a pre-commit writer failure to invalidated, not unknown.
    const service = new BotSpaceService({ router: s.router, labels: s.ledger.spaceLabels, transfers: s.transfers,
      writer: async () => { throw new Error("offline"); } });
    const viaService = approve();
    await assert.rejects(service.writeApproved(s.devActor.current, viaService.approvedRef), error => error.details?.state === "invalidated");
    assert.equal(s.state(viaService.transferId), "invalidated");
  } finally { s.close(); }
});

test("expired pending and approved transfers are swept and lose their preview text", async () => {
  const s = await setup({ ttlMs: 60_000 });
  try {
    const pending = s.devPrepare();
    const approvedPrep = s.devPrepare();
    s.transfers.confirm(s.devActor.current, { transferId: approvedPrep.transferId, digest: approvedPrep.digest, decision: "approve" });
    const rejected = s.devPrepare();
    s.transfers.confirm(s.devActor.current, { transferId: rejected.transferId, digest: rejected.digest, decision: "reject" });
    s.clock.now += 60_000;
    // Any later prepare sweeps first.
    const fresh = s.devPrepare();
    assert.equal(s.state(pending.transferId), "expired");
    assert.equal(s.state(approvedPrep.transferId), "expired");
    assert.equal(s.state(rejected.transferId), "rejected");
    assert.equal(s.state(fresh.transferId), "pending");
    assert.equal(s.count("SELECT COUNT(*) AS n FROM space_transfers WHERE state = 'expired' AND (text <> '' OR title <> '')"), 0);
    assert.equal(s.count("SELECT COUNT(*) AS n FROM space_transfers WHERE text LIKE ?", `%${EXCERPT_MARK}%`), 1);
    // Reject/cancel of an expired transfer reports expired; approve is denied.
    assert.deepEqual(s.transfers.confirm(s.devActor.current, { transferId: pending.transferId, digest: pending.digest, decision: "cancel" }), { state: "expired" });
    assert.throws(() => s.transfers.confirm(s.devActor.current, { transferId: pending.transferId, digest: pending.digest, decision: "approve" }), scopeDenied(/expired/));
    // Direct sweep is idempotent and reports the number of rows moved.
    s.clock.now += 60_000;
    assert.equal(s.ledger.spaceTransfers.sweepExpired(s.clock.now), 1);
    assert.equal(s.ledger.spaceTransfers.sweepExpired(s.clock.now), 0);
    assert.equal(s.state(fresh.transferId), "expired");
    assert.equal(s.notion.creates.length, 0);
  } finally { s.close(); }
});

test("consume: writer skipping or swallowing the commit check is never reported written", async () => {
  const s = await setup();
  try {
    const approve = () => {
      const prepared = s.devPrepare();
      const { approvedRef } = s.transfers.confirm(s.devActor.current, { transferId: prepared.transferId, digest: prepared.digest, decision: "approve" });
      return { transferId: prepared.transferId, approvedRef };
    };

    // Counterexample: the writer returns a page id without calling check() at all.
    const skipped = approve();
    await assert.rejects(s.transfers.consume(s.devActor.current, skipped.approvedRef, async () => ({ pageId: "mock-page" })),
      error => error.code === "permission/denied" && error.details?.state === "invalidated");
    assert.equal(s.state(skipped.transferId), "invalidated");
    assert.equal(s.notion.creates.length, 0);
    assert.equal(s.writes.calls, 0);

    // Counterexample: check() refuses because the actor is logged out, the writer swallows the
    // throw and returns a page id anyway. check() already invalidated the row.
    const swallowed = approve();
    let refused = false;
    await assert.rejects(s.transfers.consume(s.devActor.current, swallowed.approvedRef, async (_draft, check) => {
      s.devActor.state.loggedIn = false;
      try { check(); } catch { refused = true; }
      return { pageId: "mock-page" };
    }), error => error.code === "permission/denied" && error.details?.state === "invalidated");
    s.devActor.state.loggedIn = true;
    assert.equal(refused, true);
    assert.equal(s.state(swallowed.transferId), "invalidated");
    assert.equal(s.notion.creates.length, 0);

    // Both references are spent: no later consume can write.
    for (const { approvedRef } of [skipped, swallowed]) {
      await assert.rejects(s.transfers.consume(s.devActor.current, approvedRef, s.writer), scopeDenied());
    }
    assert.equal(s.writes.calls, 0);
    assert.equal(s.notion.creates.length, 0);
  } finally { s.close(); }
});

test("consume: a final unknown -> written transition that does not apply is a failure", async () => {
  const s = await setup();
  try {
    const prepared = s.devPrepare();
    const { approvedRef } = s.transfers.confirm(s.devActor.current, { transferId: prepared.transferId, digest: prepared.digest, decision: "approve" });
    const store = s.ledger.spaceTransfers;
    const original = store.transition;
    let attempts = 0;
    store.transition = function (...args) {
      if (args[2] === "written") { attempts++; return false; }
      return original.apply(this, args);
    };
    try {
      await assert.rejects(s.transfers.consume(s.devActor.current, approvedRef, async (_draft, check) => {
        check();
        return { pageId: "mock-page" };
      }), error => error.code === "permission/denied" && error.details?.state === "unknown");
    } finally { delete store.transition; }
    assert.equal(attempts, 1);
    assert.equal(s.state(prepared.transferId), "unknown");
    assert.equal(s.notion.creates.length, 0);
    await assert.rejects(s.transfers.consume(s.devActor.current, approvedRef, s.writer), scopeDenied());
    assert.equal(s.notion.creates.length, 0);
  } finally { s.close(); }
});

test("consume: revocation and expiry detected inside check never report written", async () => {
  const s = await setup({ ttlMs: 60_000 });
  try {
    const approve = () => {
      const prepared = s.devPrepare();
      const { approvedRef } = s.transfers.confirm(s.devActor.current, { transferId: prepared.transferId, digest: prepared.digest, decision: "approve" });
      return { transferId: prepared.transferId, approvedRef };
    };

    // check() re-authorizes live policy: a revision change after the claim is an authorization
    // failure inside check(), so the transfer is invalidated and nothing is written.
    const revoked = approve();
    await assert.rejects(s.transfers.consume(s.devActor.current, revoked.approvedRef, async (_draft, check) => {
      s.policyState.value = { ...s.policyState.value, revision: s.policyState.value.revision + 1 };
      check();
      return { pageId: "mock-page" };
    }), error => error.code === "permission/denied" && error.details?.state === "invalidated");
    assert.equal(s.state(revoked.transferId), "invalidated");
    assert.equal(s.notion.creates.length, 0);

    // The deadline passing before check() is seen there and ends the transfer as expired.
    const expired = approve();
    await assert.rejects(s.transfers.consume(s.devActor.current, expired.approvedRef, async (_draft, check) => {
      s.clock.now += 60_000;
      check();
      return { pageId: "mock-page" };
    }), error => error.code === "permission/denied" && error.details?.state === "expired");
    assert.equal(s.state(expired.transferId), "expired");
    assert.equal(s.notion.creates.length, 0);
  } finally { s.close(); }
});

test("consume: a concurrent sweepExpired closes the claim as expired and cannot produce written", async () => {
  const s = await setup({ ttlMs: 60_000 });
  try {
    const approve = () => {
      const prepared = s.devPrepare();
      const { approvedRef } = s.transfers.confirm(s.devActor.current, { transferId: prepared.transferId, digest: prepared.digest, decision: "approve" });
      return { transferId: prepared.transferId, approvedRef };
    };

    // Sweep while the writer holds the claim: the row is expired before check() can commit.
    const swept = approve();
    await assert.rejects(s.transfers.consume(s.devActor.current, swept.approvedRef, async (_draft, check) => {
      s.clock.now += 60_000;
      assert.equal(s.ledger.spaceTransfers.sweepExpired(s.clock.now), 1);
      assert.equal(s.state(swept.transferId), "expired");
      check();
      return { pageId: "mock-page" };
    }), error => error.code === "permission/denied" && error.details?.state === "expired");
    assert.equal(s.state(swept.transferId), "expired");
    assert.equal(s.notion.creates.length, 0);

    // The same race with a writer that never calls check() must not become a false written either.
    const sweptSkip = approve();
    await assert.rejects(s.transfers.consume(s.devActor.current, sweptSkip.approvedRef, async () => {
      s.clock.now += 60_000;
      assert.equal(s.ledger.spaceTransfers.sweepExpired(s.clock.now), 1);
      return { pageId: "mock-page" };
    }), error => error.code === "permission/denied" && error.details?.state === "expired");
    assert.equal(s.state(sweptSkip.transferId), "expired");
    assert.equal(s.notion.creates.length, 0);

    // After the commit point the row is unknown: sweepExpired cannot expire it and the write completes.
    const committed = approve();
    const written = await s.transfers.consume(s.devActor.current, committed.approvedRef, async (_draft, check) => {
      check();
      s.clock.now += 60_000;
      assert.equal(s.ledger.spaceTransfers.sweepExpired(s.clock.now), 0);
      assert.equal(s.state(committed.transferId), "unknown");
      return { pageId: "page-after-commit" };
    });
    assert.equal(written.state, "written");
    assert.equal(written.pageId, "page-after-commit");
    assert.equal(s.state(committed.transferId), "written");
  } finally { s.close(); }
});

test("consume: a lost reply after the commit point stays unknown and is never replayed", async () => {
  const s = await setup();
  try {
    const prepared = s.devPrepare();
    const { approvedRef } = s.transfers.confirm(s.devActor.current, { transferId: prepared.transferId, digest: prepared.digest, decision: "approve" });
    let calls = 0;
    const lost = async (_draft, check) => { calls++; check(); throw new Error("lost reply"); };
    await assert.rejects(s.transfers.consume(s.devActor.current, approvedRef, lost));
    assert.equal(calls, 1);
    assert.equal(s.state(prepared.transferId), "unknown");
    await assert.rejects(s.transfers.consume(s.devActor.current, approvedRef, lost), scopeDenied());
    assert.equal(calls, 1);
    assert.equal(s.notion.creates.length, 0);
  } finally { s.close(); }
});
