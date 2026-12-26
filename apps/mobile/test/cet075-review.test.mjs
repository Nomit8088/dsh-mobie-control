import assert from "node:assert/strict";
import test from "node:test";
import * as p from "@dsh-mobile/protocol";
import { mount } from "./p5-loop-ui.mjs";

process.env.EXPO_PUBLIC_CETUS_PRIVATE_CHAT_V2 = "1";
const { createTaskHarness, waitFor } = await import("./support/bot-task-harness.mjs");
const { supportsBotReviewRouting } = await import("../src/transport/bot-connection.ts");
const local = { mode: "smart", route: "node" };
const current = { mode: "smart", route: "current" };
const selected = { mode: "smart", route: "selected", reviewModelId: "other" };
const get = "bot/computer/settings/get", set = "bot/computer/settings/set";

async function fixture(t, { routing = true, stage = "enforce", state = "ready", preference } = {}) {
  const h = await createTaskHarness(t, {
    caps: [p.BOT_CAP_CORE, p.BOT_CAP_THREADS, p.BOT_CAP_PRIVATE_RECORDS, p.BOT_CAP_PRIVATE_APPROVAL, p.BOT_CAP_COMPUTER,
      p.BOT_CAP_AUTO_REVIEW, p.BOT_CAP_MODEL_OPTIONS, p.BOT_CAP_REVIEW_ROUTING],
    markers: { threadsSummary: { activeThreadId: "thr_main", totalCount: 2 }, privateRecords: true, privateApproval: true,
      autoReview: stage, ...(routing && { reviewRouting: true }), modelOptions: true,
      computer: { enabled: true, daemonOnline: true, displayReady: true, screenLocked: false, tccReady: true, execEnabled: true,
        controlMode: "idle", display: { width: 1280, height: 800 } } },
  });
  const node = {
    settings: { enabled: true, revision: 1, execPolicy: "always_ask", ...(routing && { localReviewState: state }),
      ...(preference && { autoReview: preference }) },
    models: { modelCatalog: ["deepseek-chat", "other"], selectedModel: "deepseek-chat", modelEfforts: {},
      selectedReasoningEffort: null, imageModels: [], attachmentMimeTypes: [] },
  };
  h.setHandler(({ method, args }, reply, fail) => {
    if (node.handle?.(method, args, reply, fail)) return true;
    if (method === "bot/private/records") reply({ schemaVersion: 1, snapshotRevision: 1, serverTime: Date.now(), tasks: [], operations: [], cards: [] });
    else if (method === get) reply(node.settings);
    else if (method === set) {
      const { expectedRevision, ...patch } = args;
      assert.equal(expectedRevision, node.settings.revision);
      Object.assign(node.settings, patch, { revision: expectedRevision + 1 });
      reply(node.settings);
    } else if (method === "bot/model/options") reply(node.models);
    else if (method === "bot/model/set") { node.models.selectedModel = args.model; reply({ model: args.model }); }
    else return false;
    return true;
  });
  const { store } = h, active = () => store.getSnapshot().active, review = () => active()?.autoReview;
  await store.openBot(h.nodeId, h.botId);
  await waitFor(() => active()?.threads.length === 2 && active()?.privateCards);
  const ui = mount({ ...h, active, variant: true });
  const view = () => ui.view("AutoReviewSettings");
  const press = label => ui.press(view(), label);
  const row = title => view().find(n => n.props.title === title)?.props;
  const change = (change, expected = review()) => store.updateAutoReview({ expected, change });
  const calls = method => h.rpcCalls.filter(c => c.method === method).map(c => c.args);
  const ready = () => waitFor(() => review()?.phase === "ready");
  press(/^电脑操作审批$/);
  await ready();
  return { ...h, active, review, view, ready, press, row, text: () => ui.text(view()), node, change, calls };
}

test("CET-075 新连接预选节点，首次与换方式均明确确认，保留对话状态和命令策略", async t => {
  const h = await fixture(t, { stage: "shadow" });
  assert.ok(h.observedOffers[0].caps.includes(p.BOT_CAP_REVIEW_ROUTING));
  assert.ok(supportsBotReviewRouting(h.active().context));
  assert.deepEqual(h.review().preference, { mode: "manual" });
  h.press(/^智能审批$/);
  assert.match(h.text(), /审核方式 · 跟随节点默认（本地独立审核）/);
  assert.match(h.text(), /仅提供建议.*节点开放自动审批后.*GitLab\.com/);
  h.press(/^复用当前 Bot 模型$/);
  h.press(/^取消$/);
  assert.deepEqual(h.calls(set), []);
  h.press(/^智能审批$/);
  assert.equal(h.row("跟随节点默认（本地独立审核）").selected, true);
  const submit = h.view().find(n => n.props.label === "确认开启智能审批").props.onPress;
  submit(); submit();
  await h.ready();
  assert.deepEqual(h.review().preference, local);
  h.press(/^审核方式$/);
  h.press(/^指定已授权模型$/);
  assert.equal(h.row("deepseek-chat").disabled, true);
  assert.match(h.row("deepseek-chat").note, /复用当前/);
  h.press(/^other$/);
  assert.match(h.text(), /指定已授权模型 · other/);
  assert.equal(h.calls(set).length, 1);
  h.press(/^确认更改审核方式$/);
  await h.ready();
  h.press(/^审核方式$/);
  h.press(/^复用当前 Bot 模型$/);
  h.press(/^确认更改审核方式$/);
  await h.ready();
  h.press(/^每次确认$/);
  await h.ready();
  assert.deepEqual(h.calls(set), [local, selected, current, { mode: "manual" }].map((autoReview, i) => ({ expectedRevision: i + 1, autoReview })));
  assert.equal(h.active().selectedModel, "deepseek-chat");
  assert.deepEqual(h.active().modelCatalog, ["deepseek-chat"]);
  assert.equal(h.node.settings.execPolicy, "always_ask");
  assert.deepEqual(h.calls("bot/model/set"), []);
  assert.deepEqual(h.calls("bot/private/decide"), []);
});

test("CET-075 仅回显新能力时沿用旧设置，严格区分协商结果、旧记录和新写入", async t => {
  const h = await fixture(t, { routing: false });
  const context = h.active().context;
  assert.equal(supportsBotReviewRouting(context), false);
  assert.equal(supportsBotReviewRouting({ ...context, reviewRouting: true,
    negotiatedCaps: context.negotiatedCaps.filter(c => c !== p.BOT_CAP_REVIEW_ROUTING) }), false);
  h.press(/^智能审批$/);
  assert.match(h.text(), /审核方式 · 复用当前 Bot 模型/);
  assert.equal(h.row("跟随节点默认（本地独立审核）"), undefined);
  await assert.rejects(h.store.connection.rpc(set, { expectedRevision: 1, autoReview: local }), { code: "capability/unavailable" });
  h.press(/^确认开启智能审批$/);
  await h.ready();
  assert.deepEqual(h.calls(set), [{ expectedRevision: 1, autoReview: { mode: "smart" } }]);
  h.node.settings.localReviewState = "ready";
  await assert.rejects(h.store.getComputerSettings(), { code: "protocol/bad-frame" });
  const newer = await fixture(t);
  await assert.rejects(newer.store.setComputerSettings({ autoReview: { mode: "smart" }, expectedRevision: 1 }), { code: "protocol/args-invalid" });
  delete newer.node.settings.localReviewState;
  assert.equal(await newer.store.refreshAutoReview(), false);
  assert.equal(newer.review().phase, "error");
  assert.deepEqual(newer.calls(set), []);
});

test("CET-075 旧偏好不迁移，节点停用、不可用、未知和未授权均不自动改选", async t => {
  const h = await fixture(t);
  for (const preference of [{ mode: "smart" }, { mode: "smart", reviewModelId: "other" }, { mode: "manual", reviewModelId: "other" }]) {
    h.node.settings.autoReview = preference;
    await h.store.refreshAutoReview();
    assert.deepEqual(h.review().preference, preference);
    h.press(/^智能审批$/);
    assert.match(h.text(), preference.reviewModelId ? /指定已授权模型 · other/ : /复用当前 Bot 模型/);
    h.press(/^取消$/);
  }
  for (const state of ["disabled", "unavailable", "unknown", "unauthorized"]) {
    h.node.settings.localReviewState = state;
    delete h.node.settings.autoReview;
    await h.store.refreshAutoReview();
    h.press(/^智能审批$/);
    assert.match(h.text(), /审核方式 · 复用当前 Bot 模型/);
    assert.equal(h.row("跟随节点默认（本地独立审核）").disabled, true);
    h.press(/^取消$/);
    h.node.settings.autoReview = local;
    await h.store.refreshAutoReview();
    assert.match(h.row("审核方式").note, /跟随节点默认/);
    assert.match(h.text(), /保留原选择.*人工确认.*不会改用其他模型/);
  }
  assert.deepEqual(h.calls(set), []);
  await h.store.setComputerSettings({ execPolicy: "smart", expectedRevision: 1 });
  assert.deepEqual(h.calls(set), [{ execPolicy: "smart", expectedRevision: 1 }]);
  assert.deepEqual(h.node.settings.autoReview, local);
});

test("CET-075 设置冲突、审核撤权和指定模型失权只读取最新结果，不重放或猜测保存成功", async t => {
  const h = await fixture(t);
  for (const [code, change, notice] of [["personal/settings-conflict", current, /其他设备/], ["permission/denied", local, /权限已变化/],
    ["turn/model-not-allowed", selected, /已不可用/], ["capability/unavailable", current, /暂不可用/]]) {
    const previous = h.review();
    const reads = h.calls(get).length, writes = h.calls(set).length;
    h.node.handle = (method, args, reply, fail) => {
      if (method !== set) return;
      h.node.settings.revision++;
      if (code === "personal/settings-conflict") h.node.settings.autoReview = local;
      if (code === "permission/denied") { delete h.node.settings.autoReview; h.node.settings.localReviewState = "unauthorized"; }
      if (code === "turn/model-not-allowed") h.node.models.modelCatalog = ["deepseek-chat"];
      fail(code, "ignored"); return true;
    };
    assert.equal(await h.change(change), false);
    assert.match(h.text(), notice);
    assert.deepEqual(h.review().preference, h.node.settings.autoReview ?? { mode: "manual" });
    assert.equal(h.review().revision, previous.revision + 1);
    assert.equal(await h.change(change, previous), false);
    assert.equal(h.calls(get).length, reads + 1);
    assert.equal(h.calls(set).length, writes + 1);
  }
  assert.deepEqual(h.review().models, ["deepseek-chat"]);
  h.node.handle = (method, _, reply) => {
    if (method === set) { reply({ ...h.node.settings, revision: 6, autoReview: local }); return true; }
  };
  assert.equal(await h.change(current), false);
  assert.match(h.review().message, /待核实/);
  assert.equal(h.calls(get).length, 5);
});

test("CET-075 切换对话模型不修改审核偏好，禁用撞名选择，专用标识不能用于聊天或审批设置", async t => {
  const h = await fixture(t, { preference: selected });
  const original = h.review();
  await h.store.refreshModelOptions();
  assert.equal(await h.store.setModel("other"), true);
  assert.equal(await h.change(current, original), false);
  await h.store.refreshAutoReview();
  assert.deepEqual(h.review().preference, selected);
  assert.match(h.text(), /指定模型与当前 Bot 模型相同.*复用当前 Bot 模型/);
  const key = `lr_${"a".repeat(32)}`;
  for (const id of [key, `local-review/${key}`]) {
    assert.equal(await h.store.setModel(id), false);
    assert.equal((await h.store.sendMessage("询问", { modelOverride: id })).ok, false);
    await assert.rejects(h.store.setComputerSettings({ autoReview: { ...selected, reviewModelId: id }, expectedRevision: 1 }), { code: "protocol/args-invalid" });
  }
  assert.deepEqual(h.calls("bot/turn/send"), []);
  assert.deepEqual(h.calls("bot/model/set"), [{ model: "other" }]);
  assert.deepEqual(h.calls(set), []);
  h.node.models.modelCatalog.push(key);
  await h.store.refreshAutoReview();
  assert.equal(h.review().models, null);
  assert.doesNotMatch(h.text(), /lr_/);
});

test("CET-075 异步重读期间切题、断线和换登录，旧回复不能重建审核状态", async t => {
  const h = await fixture(t);
  for (const action of ["topic", "connection", "account"]) {
    const held = Promise.withResolvers();
    h.node.handle = (method, _, reply, fail) => {
      if (method === set) { fail("personal/settings-conflict", "conflict"); return true; }
      if (method === get) { held.resolve(reply); return true; }
    };
    const change = h.change(local);
    const reply = await held.promise;
    h.node.handle = null;
    if (action === "topic") {
      await h.store.selectThread("thr_second");
      await h.store.selectThread("thr_main");
    } else if (action === "connection") {
      h.dropSockets();
      await waitFor(() => h.active()?.connectionState === "offline");
      await h.store.reconnectActive();
    } else { h.replaceLogin(); h.store.syncSession(); }
    if (action !== "account") await h.store.refreshAutoReview();
    const fresh = h.review();
    if (action !== "connection") reply({ ...h.node.settings, revision: 88, autoReview: local });
    assert.equal(await change, false);
    assert.equal(h.review(), fresh);
    if (action === "account") assert.equal(fresh, undefined);
    else assert.deepEqual(fresh.preference, { mode: "manual" });
  }
  assert.equal(h.calls(set).length, 3);
});

test("CET-075 审批列表和详情只接受本连接协商的方式，切换偏好不重写历史", async t => {
  const card = {
    source: { threadId: "thr_main", turnId: "turn1", requestId: "r1", sourceMessageId: "m1", sourceKind: "user", sourceRevision: 1 },
    turnId: "turn1", confirmId: "cf1", toolCallId: "call1", argsDigest: "f".repeat(64), decision: "approved", execution: "succeeded",
    revision: 2, mode: "live", title: "查询", target: "议题", impact: "翻页", risk: "只读", needsSecondCheck: false, allowTurnGrant: false,
    updatedAt: Date.now(), expiresAt: Date.now() + 60_000,
    review: { ...local, source: "ai", kind: "paginate", stage: "enforce", reason: "low_risk", reviewModelId: `local-review/lr_${"a".repeat(32)}` },
  };
  for (const routing of [false, true]) {
    const h = await fixture(t, { routing });
    h.node.handle = (method, args, reply) => {
      if (method === "bot/private/card") reply({ schemaVersion: 1, card, complete: false, details: [] });
      else if (method === "bot/private/records") reply({ schemaVersion: 1, snapshotRevision: 2, serverTime: Date.now(),
        cards: args.filter === "pending" ? [] : [card], operations: [], tasks: [] });
      else return false;
      return true;
    };
    await h.store.refreshPrivateRecords();
    assert.deepEqual(h.active().privateCards, routing ? [card] : []);
    if (routing) assert.equal(await h.change(current), true);
    const detail = await h.store.loadPrivateCard("cf1");
    if (routing) assert.deepEqual(detail?.card.review, card.review);
    else assert.equal(detail, null);
    await h.cache.flush();
    assert.doesNotMatch([...h.storage.map.values()].join(""), /local-review|lr_[a-f0-9]{32}/);
  }
});
