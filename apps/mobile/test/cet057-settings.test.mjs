import assert from "node:assert/strict";
import test from "node:test";
import * as p from "@dsh-mobile/protocol";
import { mount } from "./p5-loop-ui.mjs";

process.env.EXPO_PUBLIC_CETUS_PRIVATE_CHAT_V2 = "1";
const { createTaskHarness, waitFor } = await import("./support/bot-task-harness.mjs");
const threadId = "thr_main", turnId = "turn_a";
const computer = { daemonOnline: true, displayReady: true, screenLocked: false, tccReady: true, execEnabled: true,
  controlMode: "bot_active", display: { width: 1280, height: 800 } };
const offer = { scopeId: "offer_a", active: false, hostId: "mac-mini", origin: "https://gitlab.example.com",
  project: "cetus/mobile", projectHash: "a".repeat(64), tabId: "aaeb9280-4021-4b12-b150-e079307a9446",
  targetHash: "b".repeat(64), target: "同项目议题列表", kind: "paginate" };
const base = { schemaVersion: 1, threadId, turnId };

async function fixture(t, { stage = "enforce", options = true } = {}) {
  const h = await createTaskHarness(t, {
    caps: [p.BOT_CAP_CORE, p.BOT_CAP_THREADS, p.BOT_CAP_PRIVATE_RECORDS, p.BOT_CAP_PRIVATE_APPROVAL,
      p.BOT_CAP_COMPUTER, p.BOT_CAP_AUTO_REVIEW, ...(options ? [p.BOT_CAP_MODEL_OPTIONS] : [])],
    markers: { threadsSummary: { activeThreadId: threadId, totalCount: 2 }, privateRecords: true, privateApproval: true,
      computer: { enabled: true, ...computer }, ...(options && { modelOptions: true }), ...(stage && { autoReview: stage }) },
  });
  const node = { trust: { ...offer, expiresAt: Date.now() + 60_000 }, settings: { enabled: true, revision: 1, execPolicy: "always_ask" } };
  const pending = { confirmId: "cf1", toolCallId: "call1", turnId, argsDigest: "f".repeat(64),
    source: { threadId, turnId, requestId: "r1", sourceMessageId: "m1", sourceKind: "user", sourceRevision: 1 },
    decision: "pending", execution: "not_started", revision: 1, mode: "live", title: "发布评论", target: "议题", impact: "新增评论",
    risk: "项目成员可见", needsSecondCheck: true, allowTurnGrant: false, updatedAt: Date.now(), expiresAt: Date.now() + 60_000 };
  h.setHandler(({ method, args }, reply, fail) => {
    if (node.handle?.(method, args, reply, fail)) return true;
    if (method === "bot/private/records") reply({ schemaVersion: 1, snapshotRevision: 1, serverTime: Date.now(), tasks: [],
      operations: [], cards: args.threadId === threadId ? [pending] : [] });
    else if (method === "bot/computer/settings/get") reply(node.settings);
    else if (method === "bot/computer/settings/set") {
      node.settings = { ...node.settings, revision: node.settings.revision + 1, autoReview: args.autoReview };
      reply(node.settings);
    } else if (method === "bot/model/options") reply({ modelCatalog: ["deepseek-chat", "review-only"], selectedModel: "review-only",
      modelEfforts: {}, selectedReasoningEffort: null, imageModels: [], attachmentMimeTypes: [] });
    else if (method === "bot/private/trust") {
      if (args.action === "grant") node.trust.active = true;
      if (args.action === "revoke") node.trust = undefined;
      reply({ schemaVersion: 1, turnId, trust: node.trust });
    } else return false;
    return true;
  });
  const { store } = h, active = () => store.getSnapshot().active;
  await store.openBot(h.nodeId, h.botId);
  await waitFor(() => active()?.privateCards?.length && active().threads.length === 2);
  const push = frame => [...h.activeSockets].at(-1).send(JSON.stringify(frame));
  push({ t: "bot/turn/started", threadId, turnId, seq: 1, requestId: "r1", startedAt: Date.now(), model: "deepseek-chat" });
  await waitFor(() => active().streaming?.turnId === turnId);
  const state = () => active()?.autoReview;
  const change = (change, expected = state()) => store.updateAutoReview({ change, expected });
  return { ...h, active, push, node, state, change, calls: method => h.rpcCalls.filter(c => c.method === method).map(c => c.args) };
}

test("仅回显能力的旧节点不显示设置，传输层拒绝新写入及读取授权", async t => {
  const h = await fixture(t, { stage: null });
  const ui = mount({ ...h, variant: true });
  assert.deepEqual(ui.view("AutoReviewSettings"), []);
  assert.ok(h.observedOffers[0].caps.includes(p.BOT_CAP_AUTO_REVIEW));
  assert.equal(h.store.autoReviewAvailable(), false);
  assert.equal(await h.store.refreshAutoReview(), false);
  await assert.rejects(h.store.connection.rpc("bot/private/trust", { ...base, action: "get" }), { code: "capability/unavailable" });
  await assert.rejects(h.store.setComputerSettings({ autoReview: { mode: "smart" }, expectedRevision: 1 }), { code: "capability/unavailable" });
  assert.deepEqual(h.calls("bot/private/trust"), []);
  assert.deepEqual(h.calls("bot/computer/settings/set"), []);
});

test("私聊菜单展示最新授权范围，取消不发请求，确认和撤销分别发送一次", async t => {
  const h = await fixture(t);
  const ui = mount({ ...h, variant: true });
  const view = () => ui.view("AutoReviewSettings");
  ui.press(view(), /^电脑操作审批$/);
  await waitFor(() => h.state()?.phase === "ready");
  ui.press(view(), /^信任本次任务$/);
  const scope = view().find(row => row.type?.name === "TrustScope");
  assert.deepEqual(scope.props.trust, h.node.trust);
  assert.equal(scope.props.task, turnId);
  assert.match(ui.text(view()), /已挂起的请求仍需处理/);
  ui.press(view(), /^取消$/);
  assert.equal(h.calls("bot/private/trust").length, 1);
  ui.press(view(), /^信任本次任务$/);
  ui.press(view(), /^确认信任以上范围$/);
  await waitFor(() => h.state()?.trust?.active);
  ui.press(view(), /^撤销本次任务信任$/);
  await waitFor(() => h.state()?.phase === "ready" && !h.state().trust);
  assert.deepEqual(h.calls("bot/private/trust").map(args => args.action), ["get", "grant", "revoke"]);
  assert.deepEqual(h.calls("bot/private/decide"), []);
});

test("仅建议模式在开启前说明将来的自动执行，审核模型可切换并恢复复用", async t => {
  const h = await fixture(t, { stage: "shadow" });
  const ui = mount({ ...h, variant: true });
  const view = () => ui.view("AutoReviewSettings");
  ui.press(view(), /^电脑操作审批$/);
  await waitFor(() => h.state()?.phase === "ready");
  assert.ok(!view().some(n => n.props.label === "信任本次任务"));
  ui.press(view(), /^智能审批$/);
  assert.match(ui.text(view()), /仅提供建议.*节点开放自动审批后/);
  assert.match(ui.text(view()), /审核方式 · 复用当前 Bot 模型/);
  assert.ok(!view().some(n => n.props.title?.includes("跟随节点默认")));
  assert.deepEqual(h.calls("bot/computer/settings/set"), []);
  ui.press(view(), /^确认开启智能审批$/);
  await waitFor(() => h.state()?.preference?.mode === "smart");
  for (const label of [/^review-only$/, /^复用当前 Bot 模型$/]) {
    ui.press(view(), /^审核方式$/);
    if (!h.state().preference.reviewModelId) ui.press(view(), /^指定已授权模型$/);
    ui.press(view(), label);
    ui.press(view(), /^确认更改审核方式$/);
    await waitFor(() => h.state()?.phase === "ready");
  }
  ui.press(view(), /^每次确认$/);
  await waitFor(() => h.state()?.preference?.mode === "manual");
  assert.deepEqual(h.calls("bot/computer/settings/set"), [
    { autoReview: { mode: "smart" }, expectedRevision: 1 },
    { autoReview: { mode: "smart", reviewModelId: "review-only" }, expectedRevision: 2 },
    { autoReview: { mode: "smart" }, expectedRevision: 3 },
    { autoReview: { mode: "manual" }, expectedRevision: 4 },
  ]);
});

test("默认人工，独立审核池只写当前 Bot 偏好，拒绝非授权模型、旧修订和重复点按", async t => {
  const h = await fixture(t);
  assert.equal(await h.store.refreshAutoReview(), true);
  const first = h.state();
  assert.deepEqual(first.preference, { mode: "manual" });
  assert.deepEqual(first.models, ["deepseek-chat", "review-only"]);
  const change = { mode: "smart", reviewModelId: "review-only" };
  assert.deepEqual(await Promise.all([h.change(change), h.change(change, first)]), [true, false]);
  assert.equal(await h.change({ mode: "manual" }, first), false);
  assert.equal(h.active().selectedModel, "deepseek-chat");
  assert.equal(h.active().privateCards[0].decision, "pending");
  assert.equal(await h.change({ mode: "smart", reviewModelId: "other-account" }), false);
  assert.deepEqual(h.calls("bot/computer/settings/set"), [{ autoReview: change, expectedRevision: 1 }]);
  for (const method of ["bot/model/set", "bot/confirm/respond", "bot/private/decide"]) assert.deepEqual(h.calls(method), []);
  assert.equal(h.node.settings.execPolicy, "always_ask");
});

test("仅建议节点不能授予任务信任，未提供在线目录时沿用已授权的握手选项", async t => {
  const h = await fixture(t, { stage: "shadow", options: false });
  await h.store.refreshAutoReview();
  assert.deepEqual(h.state().models, ["deepseek-chat"]);
  assert.deepEqual(h.calls("bot/model/options"), []);
  assert.equal(await h.change("grant"), false);
  assert.ok(h.calls("bot/private/trust").every(args => args.action === "get"));
});

test("智能审批转交人工时，即使返回旧的可授范围也不能信任本次任务", async t => {
  const h = await fixture(t);
  h.node.settings.autoReview = { mode: "smart" };
  const ui = mount({ ...h, variant: true });
  const view = () => ui.view("AutoReviewSettings");
  ui.press(view(), /^电脑操作审批$/);
  await waitFor(() => h.state()?.phase === "ready");
  assert.equal(h.state().trust, undefined);
  assert.match(ui.text(view()), /不能授予任务信任/);
  assert.equal(await h.change("grant"), false);
  assert.ok(h.calls("bot/private/trust").every(args => args.action === "get"));
});

test("跨话题、退到后台、接管和任务终止均退役原授权及迟到回执", async t => {
  const h = await fixture(t);
  await h.store.refreshAutoReview();
  const first = h.state();
  assert.equal(await h.change("grant"), true);
  assert.equal(h.state().trust.active, true);
  assert.equal(await h.change("revoke"), true);
  assert.equal(h.state().trust, undefined);
  assert.deepEqual(h.calls("bot/private/trust"), [{ ...base, action: "get" }, { ...base, action: "grant", scopeId: offer.scopeId },
    { ...base, action: "revoke", scopeId: offer.scopeId }]);
  assert.equal(h.active().privateCards[0].decision, "pending");
  assert.deepEqual(h.calls("bot/private/decide"), []);
  h.node.trust = { ...offer, expiresAt: Date.now() + 30_000 };
  await h.store.refreshAutoReview();
  const received = Promise.withResolvers();
  h.node.handle = (m, args, reply) => { if (args.action === "grant") { received.resolve(reply); return true; } };
  const delayed = h.change("grant");
  const reply = await received.promise;
  h.push({ t: "bot/computer/state", ...computer, controlMode: "human_takeover", at: Date.now() });
  await waitFor(() => !h.state());
  reply({ schemaVersion: 1, turnId, trust: { ...h.node.trust, active: true } });
  assert.equal(await delayed, false);
  assert.equal(h.store.autoReviewAvailable(turnId), false);
  h.push({ t: "bot/computer/state", ...computer, at: Date.now() });
  await waitFor(() => h.store.autoReviewAvailable(turnId));
  await h.store.refreshAutoReview();
  h.store.setForeground(false);
  assert.equal(h.state(), undefined);
  h.store.setForeground(true);
  await h.store.refreshAutoReview();
  h.push({ t: "bot/turn/terminal", threadId, turnId, seq: 2, status: "cancelled", requestId: "r1", finishedAt: Date.now(), text: "已停止" });
  await waitFor(() => !h.active().streaming);
  assert.equal(h.state(), undefined);
  await h.store.refreshAutoReview();
  assert.equal(h.state().trust, undefined);
  const old = h.state();
  await h.store.selectThread("thr_second");
  await h.store.selectThread(threadId);
  assert.equal(await h.change({ mode: "smart" }, old), false);
  assert.equal(await h.change("grant", first), false);
  await h.cache.flush();
  assert.doesNotMatch([...h.storage.map.values()].join(""), /offer_a|gitlab\.example\.com|review-only/);
});

test("错回合、过期、错范围和未知结果均不显示已授权，不重发写入", async t => {
  const h = await fixture(t);
  h.node.handle = (m, args, reply) => { if (args.action === "get") { reply({ schemaVersion: 1, turnId: "other", trust: h.node.trust }); return true; } };
  await h.store.refreshAutoReview();
  assert.equal(h.state().trustError, true);
  assert.equal(h.state().trust, undefined);
  h.node.handle = null;
  h.node.trust.expiresAt = Date.now() - 1000;
  await h.store.refreshAutoReview();
  assert.equal(await h.change("grant"), false);
  h.node.trust.expiresAt = Date.now() + 60_000;
  h.node.handle = (m, args, reply) => { if (args.action === "grant") {
    reply({ schemaVersion: 1, turnId, trust: { ...h.node.trust, scopeId: "different", active: true } }); return true;
  } };
  await h.store.refreshAutoReview();
  assert.equal(await h.change("grant"), false);
  assert.equal(h.state().phase, "error");
  await h.store.refreshAutoReview();
  assert.equal(h.calls("bot/private/trust").filter(args => args.action === "grant").length, 1);
});

test("其他手机撤销时只重读同话题授权，未变化的通知不打断当前确认", async t => {
  const h = await fixture(t);
  await h.store.refreshAutoReview();
  const initial = h.state();
  const frame = { t: "bot/private/changed", schemaVersion: 1, kind: "operation", id: "op_AAECAwQFBgcICQoLDA0ODw", threadId };
  h.push({ ...frame, revision: 2, threadId: "thr_second" });
  h.push({ ...frame, revision: 3 });
  await waitFor(() => h.calls("bot/private/trust").length >= 2);
  assert.equal(h.state(), initial);
  h.node.trust.active = true;
  h.push({ ...frame, revision: 4 });
  await waitFor(() => h.state()?.trust?.active);
  const granted = h.state();
  h.node.trust = undefined;
  h.push({ ...frame, revision: 5 });
  await waitFor(() => !h.state().trust);
  assert.equal(await h.change("revoke", granted), false);
  assert.deepEqual(h.calls("bot/private/trust").map(c => c.action), ["get", "get", "get", "get"]);
  assert.equal(h.calls("bot/computer/settings/get").length, 1);
  assert.equal(h.calls("bot/model/options").length, 1);
});

test("迟到的偏好写入不能回填切题后的同名上下文，换登录立即丢弃授权", async t => {
  const h = await fixture(t);
  await h.store.refreshAutoReview();
  const pending = Promise.withResolvers();
  h.node.handle = (method, args, reply) => {
    if (method === "bot/computer/settings/set") { pending.resolve(reply); return true; }
  };
  const delayed = h.change({ mode: "smart" });
  const reply = await pending.promise;
  await h.store.selectThread("thr_second");
  await h.store.selectThread(threadId);
  await h.store.refreshAutoReview();
  const current = h.state();
  reply({ ...h.node.settings, revision: 2, autoReview: { mode: "smart" } });
  assert.equal(await delayed, false);
  assert.equal(h.state(), current);
  assert.deepEqual(current.preference, { mode: "manual" });
  h.replaceLogin();
  h.store.syncSession();
  assert.equal(h.state(), undefined);
  assert.equal(await h.change("grant", current), false);
  assert.equal(h.calls("bot/computer/settings/set").length, 1);
});

test("读取过程中收到另一台设备撤销的通知，补查范围并丢弃旧结论", async t => {
  const h = await fixture(t);
  const pending = Promise.withResolvers();
  h.node.handle = (_, args, reply) => {
    if (args.action === "get") { pending.resolve(reply); return true; }
  };
  const reading = h.store.refreshAutoReview();
  const reply = await pending.promise;
  h.node.handle = null;
  const stale = { ...h.node.trust, active: true };
  h.node.trust = undefined;
  h.push({ t: "bot/private/changed", schemaVersion: 1, kind: "operation", id: "op_AAECAwQFBgcICQoLDA0ODw", threadId, revision: 6 });
  reply({ schemaVersion: 1, turnId, trust: stale });
  await reading;
  await waitFor(() => h.state()?.phase === "ready" && !h.state().trust);
  assert.deepEqual(h.calls("bot/private/trust").map(c => c.action), ["get", "get"]);
});
