import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { BOT_CAP_PRIVATE_APPROVAL, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_THREADS, BotError } from "@dsh-mobile/protocol";
import { fixture, id, threadId, turnId, mac, win, delegation, args as planRequest } from "../../../packages/bot-runtime/test/v3-dispatch.fixture.mjs";
import { dispatchRows, dispatchSummary } from "../src/chat/dispatch-plan.ts";
import { askOutcome, bindOutcome, outcomeEntries, resolveOutcomeTarget, selectOutcome } from "../src/chat/dispatch-outcome.ts";
import { readBotHomeSource } from "../src/store/bot-home-tasks.ts";
import { dispatchTaskCount, resolveTaskAnchors } from "../src/chat/bot-task-anchors.ts";
import { dispatchProgressBps, PrivateDispatchController } from "../src/store/private-dispatch.ts";
import { PrivateRequests } from "../src/store/private-requests.ts";
import { mount } from "./p5-loop-ui.mjs";

const access = { threadId, hosts: new Set([mac, win]) };
const owner = { scope: "a".repeat(64), login: "b".repeat(64) };
const nodes = row => Array.isArray(row) ? row.flatMap(nodes) : row?.props ? [row, ...nodes(row.props.children)] : [];
const label = node => nodes(node).filter(n => n.type === "Text").flatMap(n => n.props.children).join("");

function panel() {
  const state = [];
  let cursor;
  const useState = init => {
    const index = cursor++;
    if (!(index in state)) state[index] = typeof init === "function" ? init() : init;
    return [state[index], next => { state[index] = typeof next === "function" ? next(state[index]) : next; }];
  };
  const render = mount({ renderer: {
    configure(modules) {
      Object.assign(modules["react-native"], { ScrollView: "ScrollView", TextInput: "TextInput", useWindowDimensions: () => ({ width: 320, height: 568 }) });
    },
    react: () => ({ useState, useRef: current => useState({ current })[0] }),
    load: load => load("ui/codex/DispatchSheet").DispatchSheet,
  } });
  return controller => {
    cursor = 0;
    return nodes(render({ controller, state: controller.getSnapshot().sheet, bottomInset: 12 }));
  };
}

// Real controller, durable-operation checks, protocol parser, Runtime and SQLite. Only storage and DSH hosts are substituted.
async function setup(t, { onOpenWorkbench, request } = {}) {
  const f = fixture(t), { view, previews } = await f.prepare(request);
  const memory = new Map();
  const requests = new PrivateRequests({ get: async k => memory.get(k) ?? null,
    set: async (k, v) => { memory.set(k, v); }, delete: async k => { memory.delete(k); } });
  const calls = [], errors = [];
  const conn = {
    context: { ...f.session.context, threadId, threadsSummary: {}, privateRecords: true, privateApproval: true, dispatchPlan: true,
      negotiatedCaps: [...f.session.context.negotiatedCaps, BOT_CAP_PRIVATE_APPROVAL, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_THREADS] },
    isOpen: () => true,
    async rpc(method, args) {
      calls.push({ method, args });
      if (method === "bot/dispatch/inspect" && f.data.loseInspect) throw new BotError("transport/idle-timeout");
      if (method === "bot/dispatch/control") {
        const journal = await requests.listDispatch(owner.scope);
        assert.ok(journal.some(r => r.operationId === args.operationId && r.planTurnId === turnId));
      }
      const response = await f.service.rpc(f.session, method, args, new AbortController().signal);
      if (method === "bot/dispatch/control" && f.data.loseControl) throw new BotError("transport/idle-timeout");
      return response;
    },
  };
  const controller = new PrivateDispatchController({ requests, onOpenWorkbench, getConnection: () => conn, getOwnerKeys: () => owner,
    getTopic: () => ({ threadId }), now: () => f.data.time, onError: message => errors.push(message) });
  controller.restrictHosts(access.hosts);
  const snap = () => controller.getSnapshot(), sheet = () => snap().sheet, plan = () => snap().plans[turnId];
  const rows = () => dispatchRows(turnId, Object.values(snap().tasks), snap(), access);
  await controller.openFromActionResult(f.data.hints[0]);
  assert.deepEqual(plan(), view, sheet().error ?? errors.join(" "));
  assert.equal(sheet().open, true);
  assert.equal(Object.keys(sheet().previews).length, 4);
  return { f, conn, controller, calls, requests, errors, snap, sheet, plan, rows, ids: previews.map(p => p.previewId) };
}

test("V3 手机核对同一委托，展开、改稿、保留选择，按最后一条真实回复落位", async t => {
  const { controller, f, snap, plan, sheet, rows, ids } = await setup(t);
  const user = { role: "user", messageId: `user:${turnId}`, text: delegation };
  const messages = [user, { role: "assistant", messageId: "a" }, { role: "assistant", messageId: "b" },
    { role: "assistant", messageId: "receipt", dispatchReceipt: {} }];
  const anchors = resolveTaskAnchors({ messages, locatedMessages: new Map(messages.map(m => [m.messageId, m])), tasks: [], threadId,
    turnIdFor: () => turnId, sheet: sheet() });
  assert.equal(anchors.pendingMessageId, "b");
  assert.deepEqual([...anchors.turnByMessageId], [["b", turnId]]);
  assert.equal(dispatchTaskCount([], snap(), access), 4);
  assert.equal(dispatchTaskCount([], snap(), { threadId, hosts: new Set([mac]) }), 0);
  assert.equal(dispatchTaskCount([], snap(), { ...access, threadId: "other" }), 0);
  const draw = panel();
  const checks = () => draw(controller).filter(n => n.props.accessibilityRole === "checkbox");
  assert.equal(checks().length, 4);
  const stale = sheet();
  controller.setInstructionScrollY(200);
  checks()[1].props.onPress();
  assert.deepEqual(sheet().selected, [ids[0], ids[2], ids[3]]);
  controller.minimize();
  await controller.reopen();
  assert.deepEqual(sheet().selected, [ids[0], ids[2], ids[3]]);
  await controller.controlPlan(plan(), "authorize", stale.selected, stale);
  assert.equal(f.data.sent.length, 0);
  controller.reviewPlan(plan(), ids[0]);
  assert.ok(draw(controller).some(n => n.props.accessibilityLabel === "展开查看完整派发指令"));
  const old = sheet().preview;
  assert.ok(await controller.reviseInstruction(old, "仅调整移动端导航\n保留搜索"));
  await flush();
  assert.equal(sheet().preview.revision, old.revision + 1);
  assert.equal(await controller.reviseInstruction(old, "旧版"), false);
  assert.equal(rows()[1].preview.instruction, "检查兼容性");
  await controller.controlPlan(plan(), "authorize", [ids[0]], sheet());
  await flush();
  assert.deepEqual(f.data.sent.map(v => v.text), ["仅调整移动端导航\n保留搜索"]);
  assert.deepEqual(sheet().selected, [ids[2], ids[3]]);
  assert.equal(sheet().open, true);
  assert.equal(dispatchTaskCount(Object.values(snap().tasks), snap(), access), 4);
  await controller.dismiss();
  assert.deepEqual(plan().items.map(i => i.state), ["submitted", "cancelled", "cancelled", "cancelled"]);
  assert.equal(sheet().open, false);
});

test("V3 批量授权、独立执行和依赖推进，双击、丢回执、进程恢复只查原号", async t => {
  const { controller, f, snap, plan, sheet, rows, calls, requests } = await setup(t);
  f.data.loseControl = true;
  const shown = sheet();
  await Promise.all([1, 2].map(() => controller.controlPlan(shown.plan, "authorize", shown.selected, shown)));
  const id = sheet().unverifiedOperationId;
  assert.ok(id);
  assert.equal(calls.filter(c => c.method === "bot/dispatch/control").length, 1);
  await controller.controlPlan(plan(), "authorize", shown.selected, sheet());
  await flush();
  assert.equal(f.data.sent.length, 2);
  f.data.loseControl = false;
  controller.reset();
  controller.restrictHosts(access.hosts);
  await controller.reconcilePending(id);
  assert.equal(calls.filter(c => c.method === "bot/dispatch/control").length, 1);
  assert.ok(calls.some(c => c.method === "bot/dispatch/plan" && c.args.operationId === id));
  assert.equal((await requests.listDispatch(owner.scope)).length, 0);
  assert.deepEqual(plan().items.map(i => i.state), ["submitted", "submitted", "waiting", "waiting"]);
  assert.equal(dispatchSummary(rows(), plan()).shown.length, 3);
  assert.deepEqual(rows().map(r => r.index), [1, 2, 3, 4]);
  assert.equal(dispatchTaskCount(Object.values(snap().tasks), snap(), access), 4);
  await controller.controlPlan(plan(), "pause");
  assert.equal(plan().paused, true);
  for (const item of plan().items.slice(0, 2)) {
    f.data.states.set(item.attemptId, "completed");
    await controller.inspectTask(item.dispatchId, item.attemptId);
  }
  await flush();
  assert.equal(f.data.sent.length, 2);
  await controller.controlPlan(plan(), "resume");
  await flush();
  assert.equal(f.data.sent.length, 3);
  assert.equal(f.data.sent[2].text, "回归验证");
  await controller.controlPlan(plan(), "withdraw", [plan().items[3].previewId]);
  assert.equal(plan().items[3].state, "pending");
  const third = plan().items[2];
  f.data.states.set(third.attemptId, "completed");
  await controller.inspectTask(third.dispatchId, third.attemptId);
  await flush();
  assert.equal(f.data.sent.length, 3);
  assert.equal(dispatchTaskCount(Object.values(snap().tasks), snap(), access), 1);
});

test("V3 失去一台电脑的授权后，另一台的已提交回执不能单独重排成整组成果", async t => {
  const { controller, f, snap, plan, sheet, ids } = await setup(t);
  await controller.controlPlan(plan(), 'authorize', ids.slice(0, 2), sheet());
  await flush();
  const [item] = plan().items;
  f.data.states.set(item.attemptId, 'completed');
  await controller.inspectTask(item.dispatchId, item.attemptId);
  const limited = { threadId, hosts: new Set([mac]) };
  controller.restrictHosts(limited.hosts);
  assert.equal(plan(), undefined);
  assert.equal(snap().tasks[item.attemptId].planMember, true);
  assert.deepEqual(dispatchRows(turnId, Object.values(snap().tasks), snap(), limited), []);
});

test("V3 未执行授权可跨重启恢复，失权撤下整张混合计划，旧引用不复活", async t => {
  const { controller, f, snap, plan, sheet, ids } = await setup(t);
  await controller.controlPlan(plan(), "authorize", [ids[3]], sheet());
  assert.equal(f.data.sent.length, 0);
  controller.reset();
  controller.restrictHosts(access.hosts);
  await f.restart();
  await controller.reconcilePending();
  assert.equal(plan()?.items[3].state, "waiting");
  controller.reviewPlan(plan());
  const old = sheet();
  controller.restrictHosts(new Set([mac]));
  assert.equal(sheet().open, false);
  assert.equal(plan(), undefined);
  assert.deepEqual(snap().previews, {});
  controller.restrictHosts(access.hosts);
  await controller.controlPlan(old.plan, "authorize", old.selected, old);
  assert.equal(f.data.sent.length, 0);
});

test("V3 修改思考强度只影响当前目标，另一端已改稿的旧版本被拒绝且不误报丢回执", async t => {
  const { controller, f, snap, plan, sheet, rows, ids, requests } = await setup(t);
  controller.reviewPlan(plan(), ids[1]);
  const p = sheet().preview;
  await controller.reviseModel(p.catalog.models[0], { ...p.choice, reasoningEffort: "low" });
  await flush();
  assert.equal(sheet().preview.choice.reasoningEffort, "low");
  assert.equal(rows()[0].preview.choice.reasoningEffort, "high");
  const old = sheet();
  await f.rpc("revise", { previewId: ids[1], expectedRevision: old.preview.revision, operationId: id(), instruction: "在 Windows 上检查新版本" });
  await controller.controlPlan(old.plan, "authorize", [ids[1]], old);
  await flush();
  assert.equal(f.data.sent.length, 0);
  assert.deepEqual(snap().checkingPlans, {});
  assert.equal((await requests.listDispatch(owner.scope)).some(r => r.planTurnId === turnId), false);
  assert.equal(sheet().preview.instruction, "在 Windows 上检查新版本");
  await controller.controlPlan(plan(), "authorize", [ids[1]], sheet());
  await flush();
  assert.equal(f.data.sent[0].bound.target.hostId, win);
  assert.equal(f.data.sent[0].bound.choice.reasoningEffort, "low");
});

test("V3 缺失执行回执时保留原卡并仅按原号核实，过期成功仍计待核实", async t => {
  const { controller, f, snap, plan, sheet, rows, ids } = await setup(t);
  f.data.loseInspect = true;
  await controller.controlPlan(plan(), "authorize", [ids[0]], sheet());
  await flush();
  assert.deepEqual(rows().map(r => r.state), ["check", "draft", "draft", "draft"]);
  assert.equal(dispatchTaskCount([], snap(), access), 4);
  const { dispatchId, attemptId } = rows()[0].item;
  f.data.loseInspect = false;
  f.data.states.set(attemptId, "completed");
  const receipt = await controller.inspectTask(dispatchId, attemptId);
  await flush();
  assert.equal(rows()[0].state, "done");
  assert.equal(dispatchTaskCount([receipt], snap(), access), 3);
  assert.equal(dispatchTaskCount([{ ...receipt, freshness: "stale" }], snap(), access), 4);
  assert.equal(f.data.sent.length, 1);
});

test("V3 无电脑授权不探测，授权建立时只恢复一次，原操作日志未核实不换号控制", async t => {
  const { controller, f, calls, plan, sheet, ids, requests } = await setup(t);
  controller.reset();
  calls.length = 0;
  await controller.reconcilePending();
  assert.equal(calls.length, 0);
  controller.restrictHosts(access.hosts);
  await flush();
  await controller.reconcilePending();
  assert.equal(calls.filter(c => c.method === "bot/dispatch/plans").length, 1);
  controller.reviewPlan(plan());
  const entry = { ...owner, threadId, namespace: "confirm", operationId: id(), planTurnId: turnId, createdAt: f.data.time };
  assert.equal(await requests.reserveDispatch(entry), true);
  await controller.controlPlan(plan(), "authorize", [ids[0]], sheet());
  assert.equal(calls.some(c => c.method === "bot/dispatch/control"), false);
  await controller.reconcilePending(entry.operationId);
  assert.equal(sheet().unverifiedOperationId, entry.operationId);
  assert.equal(f.data.sent.length, 0);
});

test("V3 官网委托四项在同一账本推进，首页、原工作台、报告和选段追问同源，撤权后停止", async t => {
  const opened = [], sent = [];
  // The V3 example starts regression as soon as navigation is ready, then joins both Windows checks.
  const request = { ...planRequest, additionalItems: [
    { hostId: win, workspaceId: 'client', instruction: '检查兼容性', dependsOn: [] },
    { hostId: win, workspaceId: 'test', instruction: '回归验证', dependsOn: [1] },
    { hostId: win, workspaceId: 'report', instruction: '整理报告', dependsOn: [2, 3] },
  ] };
  const { controller, f, conn, plan, sheet, rows } = await setup(t, { request, onOpenWorkbench: value => opened.push(value) });
  const inspect = f.dsh.configInspect;
  const name = '移动端回归报告.md';
  f.dsh.configInspect = async (...args) => {
    const reply = await inspect(...args);
    if (reply.executionEnded && args[3].attemptId === plan().items[3].attemptId) reply.files = [{ seq: 8, index: 0, name }];
    return reply;
  };
  await controller.controlPlan(plan(), 'authorize', sheet().selected, sheet());
  await flush();
  for (const [index, count] of [[0, 2], [2, 3], [1, 3], [3, 4]]) {
    assert.equal(f.data.sent.length, count);
    const { dispatchId, attemptId } = plan().items[index];
    f.data.states.set(attemptId, 'completed');
    await controller.inspectTask(dispatchId, attemptId);
    await flush();
    await controller.refreshPlan(turnId);
    assert.equal(rows()[index].state, 'done');
  }
  const hosts = f.data.sent.map(x => x.bound.target.hostId);
  assert.deepEqual(hosts.slice(0, 2).sort(), [mac, win]);
  assert.deepEqual(hosts.slice(2), [win, win]);
  const tasks = rows().map(row => row.task);
  assert.equal(new Set(tasks.map(task => task.attemptId)).size, 4);
  const { nodeId, botId, accountId, authEpoch, leaseExpiresAt, bindingId } = f.session;
  const context = { ...conn.context, nodeId, botId, accountId, authEpoch, bindingId, leaseExpiresAt, policyExpiresAt: leaseExpiresAt,
    pendingConfirmations: [], threadsSummary: { activeThreadId: threadId, totalCount: 1 } };
  const { result, targets } = await readBotHomeSource({ entry: { nodeId, grantEpoch: authEpoch.botGrant, bot: { botId, displayName: '小鲸' } },
    conn: { context, rpc: (method, args) => method === 'bot/private/records'
      ? { schemaVersion: 1, serverTime: f.data.time, snapshotRevision: 1, operations: [], cards: [], tasks: f.service.tasksForRecords(f.session, args) }
      : conn.rpc(method, args) }, current: () => true, now: () => f.data.time, checking: new Set(), signal: new AbortController().signal });
  assert.equal(result.items.length, 4);
  assert.ok(result.items.every(item => item.bucket === 'done' && item.origin.threadId === threadId));
  const entries = outcomeEntries(tasks, plan());
  assert.equal(entries.length, 1);
  const [entry] = entries, task = entry.task;
  const home = result.items.find(item => item.origin.attemptId === task.attemptId);
  assert.equal(targets.get(home.key).link.dispatchId, task.dispatchId);
  await controller.resolveWorkbench(task.attemptId, task.workbenchRef);
  const resolved = await controller.resolveFileTarget(task.dispatchId, task.attemptId, entry.ref, () => true);
  assert.equal(opened[0].sessionId, resolved.res.sessionId);
  assert.equal(opened[0].hostId, win);
  // Only the file reader and the final chat transport are substituted here.
  const file = { name, target: { seq: 8, index: 0 }, sourceVersion: 'report-v1' };
  const source = bindOutcome(entry, resolved.res, file);
  const active = { context, activeThreadId: threadId, connectionSerial: 2, dshAccess: access };
  const store = { privateDispatch: controller, privateDraftScope: () => threadId, getSnapshot: () => ({ active }),
    knowledge: { getSnapshot: () => ({}) }, sendMessage: async (body, opts) => { sent.push({ body, opts }); return { ok: true }; } };
  const ask = () => askOutcome(store, [{ file, source, entry, current: resolved.current }], '这条怎么复现？',
    selectOutcome(source, '窄屏导航'), pin => resolveOutcomeTarget(controller, entry, pin, resolved.current), new AbortController().signal);
  await ask();
  assert.match(sent[0].body, /窄屏导航/);
  assert.ok(sent[0].body.includes(task.attemptId));
  assert.deepEqual(sent[0].opts.attachments, []);
  assert.equal(sent[0].opts.expectedScope, threadId);
  f.data.visible.delete(win);
  await assert.rejects(ask);
  assert.equal(sent.length, 1);
  assert.equal(f.data.sent.length, 4);
});

test("V3 百分比只采用当前运行核实过的加权值，步骤计数不推算进度", () => {
  const task = { delivery: "accepted", result: "running", freshness: "current", verification: "matched", runId: "run", taskId: "task", updatedAt: 100,
    progress: { treeId: "tree", sourceRevision: 2, observedAt: 90, weightedProgress: 6400, leaves: { done: 3, total: 5 } } };
  assert.equal(dispatchProgressBps(task), 6400);
  assert.equal(dispatchProgressBps({ ...task, progress: { ...task.progress, weightedProgress: 10000 } }), 9999);
  for (const patch of [{ result: "needs_user" }, { delivery: "unknown" }, { freshness: "stale" }, { taskId: undefined },
    { runId: undefined }, { verification: "pending" }, { progress: { ...task.progress, observedAt: 101 } },
    { progress: { ...task.progress, weightedProgress: undefined } }]) assert.equal(dispatchProgressBps({ ...task, ...patch }), undefined);
});

test("横屏普通派发面板及展开面板避开两侧系统导航，任务抽屉不重复留白", () => {
  const insets = { top: 20, bottom: 0, left: 0, right: 48 };
  let expanded = false;
  const render = mount({ renderer: {
    configure(modules) {
      modules["useScreenInsets.ts"].useScreenInsets = () => insets;
      Object.assign(modules["react-native"], { Modal: "Modal", ScrollView: "ScrollView", PanResponder: { create: () => ({ panHandlers: {} }) },
        Animated: { View: "AnimatedView", Value: class { interpolate() {} }, add() {}, multiply() {} } });
    },
    react: () => ({ Fragment: "Fragment", useRef: current => ({ current }), useMemo: fn => fn(),
      useState: initial => [initial || expanded, () => {}], useLayoutEffect() {}, useEffect() {} }),
    load: load => load("ui/codex/Sheet").CodexSheet,
  } });
  const panelStyle = snap => {
    const modal = render({ visible: true, bottomInset: 0, title: "派发工作计划", children: "内容", snap });
    const tree = nodes(modal.type(modal.props));
    if (!snap) assert.ok(tree.some(n => n.props.accessibilityLabel === "关闭"));
    return tree.find(n => n.type === "AnimatedView" && n.props.onLayout).props.style;
  };
  assert.equal(panelStyle().paddingRight, 48);
  expanded = true;
  assert.equal(panelStyle().paddingRight, 48);
  Object.assign(insets, { left: 48, right: 0 });
  assert.equal(panelStyle().paddingLeft, 48);
  const drawer = panelStyle({ height: 250, expandedHeight: 330, expanded: false, leftInset: 24 });
  assert.equal(drawer.marginLeft + drawer.paddingLeft, 48);
});
