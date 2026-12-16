// Real phone store, loopback handshake, node task service and journal. Synthetic source, directory and host.
import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { BOT_CAP_TASK_INTERACTIONS, BOT_CAP_TASK_REFUSAL, BOT_CAP_TASKS_EXECUTE } from "@dsh-mobile/protocol";
import { TaskJournal, taskRefusal } from "@dsh-mobile/protocol/task-journal";
import { TaskService } from "../../../packages/bot-runtime/lib/task-service.js";
import { TaskCommands } from "../../../packages/bot-runtime/lib/task-command.js";
import { createTaskHarness, SPACE_1, waitFor } from "./support/bot-task-harness.mjs";
import { QUEUE_CAPS, QUEUE_MARKERS } from "./support/p456-queue-node.mjs";

async function setup(t, old = false) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const service = new TaskService({ db, now: Date.now });
  const journal = new TaskJournal(db);
  const commands = new TaskCommands(journal, service);
  const mac = { hostId: "mac", projectId: "demo", workspaceId: "w4", versionFamily: "4.5.x", title: "Demo",
    registered: true, archived: false, online: true, running: false, environmentRevision: 3, catalogRevision: 5,
    grantEpoch: 2, policyRevision: 7, switchRevision: 1, enforceableActions: ["inspect"], connectorRevisions: {}, skillIds: [] };
  const win = { ...mac, hostId: "win", workspaceId: "w5", versionFamily: "5.3", sessionId: "existing" };
  const directory = [mac, win];
  const history = ["  只分析日志。\n", "天气如何", "核对兼容性", "补充说明", "B，保留兼容", "摘要"].map((text, i) =>
    ({ messageId: `m${i}`, role: i === 5 ? "assistant" : "user", text, createdAt: 1000 + i }));
  const facts = history.map(({ messageId, text }) => ({ messageId, text, threadId: "thr_main", spaceId: SPACE_1, sourceRevision: 1, source: "human" }));
  const sources = {
    assertAccess() {}, async readMessage(id) { return facts.find(m => m.messageId === id); }, async discover() { return directory; },
    matchesLocal(items) { return items.every(m => facts.some(f => isDeepStrictEqual(f, m))); },
    matchesSnapshot(items, target) { return sources.matchesLocal(items) && directory.some(d => isDeepStrictEqual(d, target)); },
  };
  const view = { tasksViewSupported: true, taskQueueSupported: true, taskRefusalSupported: true, canExecute: true,
    resolveHost: () => ({ grantEpoch: 2, switchRevision: 1, online: true }) };
  const effects = { creates: 0, prompts: [], calls: [], errors: [], mode: "ok", filter: (_method, value) => value };
  const call = async (command, payload, statusOnly) => {
    assert.equal(statusOnly, false);
    const { requestId } = journal.status(command);
    const { target } = payload;
    effects.calls.push([command.kind, command.taskId, target.sessionId]);
    if (command.kind === "bind") {
      effects.creates++;
      directory.push({ ...target, sessionId: "created" });
      return { requestId, phase: "bound", sessionId: "created" };
    }
    if (effects.mode === "busy") return taskRefusal(command, requestId, target.sessionId, 1, "busy");
    effects.prompts.push(payload.messages.map(m => m.text));
    if (effects.mode === "lost") throw new Error("lost");
    return { requestId, phase: "completed", sessionId: target.sessionId, sourceSeq: 1, turnId: `turn_${effects.prompts.length}` };
  };
  const lookup = async () => null;
  const h = await createTaskHarness(t, {
    storeOptions: { now: () => Date.now() + (effects.offset ?? 0) },
    history: () => history, caps: old ? QUEUE_CAPS.filter(c => c !== BOT_CAP_TASKS_EXECUTE) : [...QUEUE_CAPS, BOT_CAP_TASK_REFUSAL, BOT_CAP_TASK_INTERACTIONS],
    markers: old ? { ...QUEUE_MARKERS, tasksExecute: undefined } : { ...QUEUE_MARKERS, taskInteractions: true },
    async handleTask({ method, args: { threadId, ...args } }, ok, fail) {
      const scope = { platformId: h.session.platformId, accountId: h.accountId, nodeId: h.nodeId, botId: h.botId, threadId,
        spaceId: SPACE_1, deviceId: h.session.deviceId, accountEpoch: 1, nodeEpoch: 1, deviceEpoch: 1, botGrantEpoch: 3 };
      try {
        let result;
        if (method === "bot/task/send") result = await commands.send(scope, args.taskId, sources, call);
        else if (method === "bot/task/status") result = await commands.status(scope, args, sources, lookup);
        else if (method === "bot/task/queue/submit") result = await commands.submitQueued(scope, args, sources, view, lookup, call);
        else if (method === "bot/task/queue/review") result = await commands.reviewQueuedRpc(scope, args, sources, view, lookup);
        else if (method.startsWith("bot/task/queue/")) result = await service.queueRpc(scope, method, args, sources, view);
        else {
          if (method === "bot/task/context/read" || method === "bot/task/resolve") args.limit = 1;
          result = await service.handle(scope, method, args, sources, view);
        }
        const receipt = result.receipt ?? result;
        delete receipt.refusalDigest;
        ok(await effects.filter(method, result));
      } catch (error) {
        effects.errors.push([method, error.code ?? error.message]);
        fail(error.code ?? "internal/error", "failed");
      }
    },
  });
  const { store } = h;
  const active = () => store.getSnapshot().active;
  await store.openBot(h.nodeId, h.botId);
  await waitFor(() => active()?.tasks.loaded && active().messages.length === history.length);
  const d = store.taskDispatch;
  const run = (action, route) => d.run(d.state, action, route);
  const choose = i => d.toggle(d.state, d.state.sources[i]);
  const start = async () => {
    d.start(store.taskDispatchContext());
    assert.deepEqual(d.state.sources.map(m => m.messageId), ["m0", "m1", "m2", "m3", "m4"]);
    choose(0);
    await run("resolve");
  };
  const allow = async () => {
    await run("prepare");
    assert.ok(d.state?.preview, JSON.stringify(effects.errors));
    await run("allow");
    assert.ok(d.state?.authorized, JSON.stringify(effects.errors));
    return d.state.preview.taskId;
  };
  const ready = async () => { await start(); await run("build", d.state.routes[1]); return allow(); };
  const sent = () => h.rpcCalls.filter(c => c.method === "bot/task/send");
  return { ...h, active, d, run, choose, start, allow, ready, directory, win, mac, effects, sent };
}

test("E02 stable numbers across reorder, switch target, revise paged evidence, explicit create once", async t => {
  const f = await setup(t);
  const { d, run, effects } = f;
  await f.start();
  const stale = d.state;
  f.directory.reverse();
  await run("resolve");
  assert.deepEqual(d.state.routes.map(r => [r.ordinal, r.target.hostId]), [[1, "mac"], [2, "win"]]);
  await d.run(stale, "build", stale.routes[0]);
  assert.equal(d.state.route, undefined);
  await run("build", d.state.routes[1]);
  const old = d.state;
  await run("build", d.state.routes[0]);
  await d.run(old, "prepare");
  assert.equal(d.state.preview, undefined);
  f.choose(2);
  await run("revise");
  assert.deepEqual(d.state.evidence.items.map(m => m.text), ["  只分析日志。\n", "核对兼容性"]);
  const taskId = await f.allow();
  assert.equal(f.sent().length, 0);
  const button = d.state;
  await Promise.all([d.run(button, "send"), d.run(button, "send")]);
  assert.equal(f.sent().length, 1, JSON.stringify(effects));
  assert.equal(effects.creates, 1, JSON.stringify(effects));
  assert.deepEqual(effects.prompts, [["  只分析日志。\n", "核对兼容性"]]);
  assert.deepEqual(effects.calls, [["bind", taskId, undefined], ["message", taskId, "created"]]);
  assert.ok(f.rpcCalls.some(c => c.method === "bot/task/context/read" && c.args.cursor));
});

test("E03 existing session, queue only, verified refusal reuses task and sends outstanding suffix only", async t => {
  const f = await setup(t);
  const { d, store, run, effects, active } = f;
  const taskId = await f.ready();
  await run("send");
  assert.deepEqual(effects.prompts, [["  只分析日志。\n"]], JSON.stringify(effects));
  await waitFor(() => active().tasks.queue?.loaded);
  const staged = await store.stageTaskQueueItem(taskId, "m3");
  assert.ok(staged.ok, JSON.stringify([staged, effects]));
  const { itemId } = staged.value;
  assert.ok((await store.reviewTaskQueueItem(taskId, itemId)).ok);
  effects.mode = "busy";
  const result = await store.submitTaskQueueItem(taskId, itemId, { confirmed: true });
  assert.ok(result.ok, JSON.stringify([result, effects]));
  assert.equal(effects.prompts.length, 1);
  const original = active().tasks.detail.task;
  assert.equal(original.latestCommand.refusal, "busy");
  await d.start(store.taskDispatchContext(), original);
  assert.equal(d.state.routes.length, 1, JSON.stringify(effects));
  await run("build", d.state.routes[0]);
  assert.deepEqual(d.state.evidence.items.map(m => m.messageId), ["m0", "m3"]);
  assert.equal(await f.allow(), taskId);
  effects.mode = "ok";
  await run("send");
  assert.deepEqual(effects.prompts, [["  只分析日志。\n"], ["补充说明"]], JSON.stringify(effects));
  assert.equal(effects.creates, 0);
  assert.deepEqual(effects.calls, Array(3).fill(["message", taskId, "existing"]));
  assert.equal(f.rpcCalls.filter(c => c.method === "bot/task/queue/submit").length, 1);
  assert.ok(!f.rpcCalls.some(c => ["bot/task/message", "bot/task/detach", "bot/turn/send"].includes(c.method)));
});

test("deny never sends and invalidates old allow", async t => {
  const f = await setup(t);
  await f.start();
  await f.run("build", f.d.state.routes[1]);
  await f.run("prepare");
  const preview = f.d.state;
  await f.run("deny");
  await f.d.run(preview, "allow");
  assert.match(f.d.state.notice, /已拒绝/);
  assert.equal(f.sent().length, 0);
  assert.deepEqual(f.effects.calls, []);
});

for (const change of ["running", "versionFamily", "environmentRevision", "policyRevision", "grantEpoch", "login", "offline"]) {
  test(`E04 authorized preview fenced on ${change}`, async t => {
    const f = await setup(t);
    await f.ready();
    const old = f.d.state;
    if (change === "offline") { f.dropSockets(); await waitFor(() => !f.store.taskDispatchContext()); }
    else if (change === "login") { f.replaceLogin(); f.store.syncSession(); }
    else if (change === "running") f.win.running = true;
    else if (change === "versionFamily") f.win.versionFamily = "default";
    else f.win[change]++;
    await f.d.run(old, "send");
    assert.equal(f.sent().length, 0);
    assert.deepEqual(f.effects.calls, []);
  });
}

test("old endpoint hides dispatch", async t => {
  const f = await setup(t, true);
  assert.equal(f.store.taskDispatchContext(), null);
});

test("E03 two open questions cannot be answered by plain queue text", async t => {
  const f = await setup(t);
  const taskId = await f.ready();
  f.effects.filter = (method, result) => {
    if (method === "bot/task/get" && result.task.state === "completed") {
      result.pendingHints = ["q1", "q2"].map(interactionKey => ({ taskId, sessionId: "existing", interactionKey, state: "open", kind: "question" }));
    }
    return result;
  };
  await f.run("send");
  await waitFor(() => f.active().tasks.queue?.loaded);
  assert.equal(f.active().tasks.detail.pendingHints.length, 2);
  const staged = await f.store.stageTaskQueueItem(taskId, "m3");
  assert.ok(staged.ok);
  const { itemId } = staged.value;
  await f.store.reviewTaskQueueItem(taskId, itemId);
  const refused = await f.store.submitTaskQueueItem(taskId, itemId, { confirmed: true });
  assert.match(refused.message, /工作台/);
  assert.equal((await f.store.stageTaskQueueItem(taskId, "m4")).ok, false);
  assert.equal(f.rpcCalls.filter(c => /queue\/submit|pending\/respond|task\/message/.test(c.method)).length, 0);
  assert.equal(f.effects.prompts.length, 1);
});

test("lost receipt: original command status only, no new send or reapproval", async t => {
  const f = await setup(t);
  const taskId = await f.ready();
  f.effects.mode = "lost";
  const button = f.d.state;
  await f.run("send");
  await waitFor(() => f.active().tasks.detail?.task.needsVerification);
  const task = f.active().tasks.detail.task;
  const { commandId, requestId } = task.latestCommand;
  await f.d.run(button, "send");
  await f.d.start(f.store.taskDispatchContext(), task);
  assert.equal(f.d.state, null);
  await f.store.reconcileTaskStatus(taskId, commandId, requestId);
  assert.deepEqual(f.rpcCalls.filter(c => c.method === "bot/task/status").map(c => c.args),
    [{ threadId: "thr_main", taskId, commandId, requestId }]);
  assert.equal(f.sent().length, 1);
  assert.equal(f.effects.prompts.length, 1);
});

test("secondary topic and stale response after closing a preview cannot dispatch", async t => {
  const f = await setup(t);
  await f.start();
  const gate = Promise.withResolvers();
  const entered = Promise.withResolvers();
  f.effects.filter = async (method, result) => {
    if (method === "bot/task/context/read") { entered.resolve(); await gate.promise; }
    return result;
  };
  const loading = f.run("build", f.d.state.routes[0]);
  await entered.promise;
  f.d.cancel();
  gate.resolve();
  await loading;
  assert.equal(f.d.state, null);
  await f.store.selectThread("thr_second");
  assert.equal(f.store.taskDispatchContext(), null);
  assert.equal(f.sent().length, 0);
});

for (const bad of ["preview", "page", "confirm", "expired", "revoked"]) test(`E04 refuses ${bad}`, async t => {
  const f = await setup(t);
  await f.start();
  f.effects.filter = (method, result) => {
    if (bad === "preview" && method === "bot/task/prepare") result.digest = "0".repeat(64);
    if (bad === "page" && method === "bot/task/context/read") result.items[0].text += " ";
    if (bad === "confirm" && method === "bot/task/confirm") result.taskId = "other";
    if (bad === "revoked" && method === "bot/task/confirm") throw Object.assign(new Error(), { code: "permission/denied" });
    return result;
  };
  await f.run("build", f.d.state.routes[1]);
  if (bad !== "page") await f.run("prepare");
  if (f.d.state.preview) await f.run("allow");
  if (bad === "expired") { f.effects.offset = 3600000; await f.run("send"); }
  else assert.ok(!f.d.state?.authorized);
  if (bad === "revoked") assert.equal(f.store.taskDispatchContext(), null);
  assert.equal(f.sent().length, 0);
});

test("E02 unverified legacy directory cannot build, approve or send", async t => {
  const f = await setup(t);
  f.mac.versionFamily = "default";
  f.win.environmentRevision = 0;
  await f.start();
  await f.run("build", f.d.state.routes[0]);
  assert.ok(!f.d.state.evidence);
  f.d.cancel();
  await f.start();
  await f.run("build", f.d.state.routes[1]);
  assert.ok(!f.rpcCalls.some(c => /context\/build|task\/(prepare|confirm|send)/.test(c.method)));
});

test("E04 backgrounding discards an authorized card, no automatic recovery", async t => {
  const f = await setup(t);
  await f.ready();
  const button = f.d.state;
  f.store.setForeground(false);
  f.store.setForeground(true);
  await f.d.run(button, "send");
  assert.equal(f.d.state, null);
  assert.equal(f.sent().length, 0);
});
