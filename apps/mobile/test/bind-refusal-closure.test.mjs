// Real phone store over loopback + real Bot TaskService/TaskCommands + real Bridge HostCommands (task-host.ts).
// Stand-ins: DSH session adapter (busy/unverified/creating), transport-level channel handshake, gateway lease.
import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BOT_CAP_TASK_COMMAND_READ, BOT_CAP_TASK_ANCHORS, parseBotTaskStatusReceipt, BOT_CAP_TASK_BIND_REFUSAL, BOT_CAP_TASK_INTERACTIONS, BOT_CAP_TASK_REFUSAL,
} from "@dsh-mobile/protocol";
import { taskHash, BIND_REFUSAL_VERSION, TaskJournal, agreeBindRefusal } from "@dsh-mobile/protocol/task-journal";
import { TaskService } from "../../../packages/bot-runtime/lib/task-service.js";
import { TaskCommands } from "../../../packages/bot-runtime/lib/task-command.js";
import { projectTaskExecuteValue } from "../../../packages/bot-runtime/lib/transport.js";
import { HostCommands } from "../../../packages/dsh-mobile-bridge/lib/task-host.js";
import { BotTaskSnapshotCache } from "../src/store/bot-task-cache.ts";
import { describeBindRefusal } from "../src/store/bot-tasks.ts";
import { canExplicitlyReconcileCommand, describeBotTaskState } from "../src/ui/codex/bot-task-view.ts";
import { createTaskHarness, SPACE_1, waitFor } from "./support/bot-task-harness.mjs";
import { QUEUE_CAPS, QUEUE_MARKERS } from "./support/p456-queue-node.mjs";

const CHANNEL = agreeBindRefusal({ authenticated: true, version: BIND_REFUSAL_VERSION },
  { authenticated: true, version: BIND_REFUSAL_VERSION });

async function setup(t, { outcome = "busy", anchors = false, oldEndpoint = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "c7-bind-refusal-"));
  const nodePath = join(dir, "node.db"), hostPath = join(dir, "host.db");
  let nodeDb, hostDb;
  // Node runs after hooks in registration order. Windows won't unlink open SQLite files.
  t.after(() => {
    if (nodeDb?.isOpen) nodeDb.close();
    if (hostDb?.isOpen) hostDb.close();
    rmSync(dir, { recursive: true, force: true });
  });
  nodeDb = new DatabaseSync(nodePath);
  hostDb = new DatabaseSync(hostPath);
  let service = new TaskService({ db: nodeDb, now: Date.now });
  let journal = new TaskJournal(nodeDb);
  let commands = new TaskCommands(journal, service);
  const channel = oldEndpoint ? undefined : CHANNEL;
  const counts = { intent: 0, create: 0, submit: 0, delivery: 0, status: 0 };
  const state = { outcome, contradiction: false, sessionId: `s_${"c".repeat(32)}`, original: null };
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
  const view = { taskAnchors: anchors, tasksViewSupported: true, taskQueueSupported: true, taskRefusalSupported: true, bindRefusalSupported: true,
    canExecute: true, resolveHost: () => ({ grantEpoch: 2, switchRevision: 1, online: true }) };
  const effects = { database: () => nodeDb, view, errors: [], filter: (_method, value) => value };
  effects.status=ref=>commands.status(states.scope,ref,sources,lookup);
  effects.read=(ref,scope={},access=sources)=>service.readCommand({...states.scope,...scope},ref,access,view);
  effects.append=async(taskId,expectedRevision,messageId='m1')=>{
    await service.handle(states.scope,'bot/task/message',{taskId,messageIds:[messageId],operationId:`append_${messageId}`,expectedRevision},sources,view);
    return commands.send(states.scope,taskId,sources,call);
  };
  const adapter = {
    authorize(command, payload) {
      sources.assertAccess();
      if (command.kind === "bind" && state.original) assert.deepEqual(command, state.original);
    },
    async canRefuse() { return counts.create === 0; },
    async bind(command, requestId, payload, decide) {
      counts.intent++;
      state.original = structuredClone(command);
      if (!decide) return null; // old Bridge: no negotiated decision exists
      const decision = state.outcome === "busy" ? "busy" : state.outcome === "unverified" ? "unverified" : "creating";
      if (!decide(decision)) return null;
      counts.create++;
      directory.push({ ...mac, sessionId: state.sessionId });
      if (state.outcome === "lost") throw new Error("create response lost after entering creation");
      return state.sessionId;
    },
    async evidence(command,requestId) {
      if (command.kind==='message' && effects.complete===counts.submit)
        return {phase:'completed',sessionId:state.sessionId,requestId,turnId:'original',sourceSeq:7};
    },
    async submit(command, requestId, payload) {
      counts.submit++;
      return { accepted: true, sessionId: payload.target.sessionId };
    },
  };
  let host = new HostCommands(new TaskJournal(hostDb), adapter, channel);
  const call = Object.assign(async (command, payload, statusOnly) => {
    assert.equal(statusOnly, false);
    counts.delivery++;
    const out = await host.run(command, payload, false, states.scope);
    if (command.kind === 'message' && effects.reply) {
      assert.equal(out.phase,'accepted');
      effects.accepted = out;
      if (effects.reply === 'null') return null;
      if (effects.reply === 'unknown') return {requestId:out.requestId,phase:'unknown'};
      if (effects.reply === 'throw') throw Error('reply lost');
    }
    return effects.lose ? null : out;
  }, channel ? { bindChannel: channel } : {});
  const lookup = Object.assign(async (command, requestId, expectedEpoch) => {
    counts.status++;
    effects.lookup = {kind:command.kind,requestId};
    if (state.contradiction) return { requestId, phase: "bound", sessionId: state.sessionId };
    return host.run(command, undefined, true, states.scope);
  }, channel ? { bindChannel: channel } : {});
  const states = { scope: null };
  const h = await createTaskHarness(t, {
    taskCache: storage => new BotTaskSnapshotCache(storage),
    history: () => history,
    caps: [...QUEUE_CAPS, ...(anchors ? [BOT_CAP_TASK_ANCHORS,BOT_CAP_TASK_COMMAND_READ] : []), BOT_CAP_TASK_REFUSAL, BOT_CAP_TASK_INTERACTIONS, BOT_CAP_TASK_BIND_REFUSAL],
    markers: { ...QUEUE_MARKERS, ...(anchors ? {taskAnchors:true,taskCommandRead:true} : {}), taskInteractions: true },
    async handleTask({ method, args: { threadId, ...args } }, ok, fail) {
      const scope = { platformId: h.session.platformId, accountId: h.accountId, nodeId: h.nodeId, botId: h.botId, threadId,
        spaceId: SPACE_1, deviceId: h.session.deviceId, accountEpoch: 1, nodeEpoch: 1, deviceEpoch: 1, botGrantEpoch: 3 };
      states.scope = scope;
      try {
        let result;
        if (method === "bot/task/send") result = await commands.send(scope, args.taskId, sources, call);
        else if (method === "bot/task/command/get") {
          (effects.reads??=[]).push(args);
          result = await service.readCommand(scope,args,sources,view);
        }
        else if (method === "bot/task/status") result = await commands.status(scope, args, sources, lookup);
        else if (method === "bot/task/queue/submit") result = await commands.submitQueued(scope, args, sources, view, lookup, call);
        else if (method === "bot/task/queue/review") result = await commands.reviewQueuedRpc(scope, args, sources, view, lookup);
        else if (method.startsWith("bot/task/queue/")) result = await service.queueRpc(scope, method, args, sources, view);
        else {
          if (method === "bot/task/context/read" || method === "bot/task/resolve") args.limit = 1;
          result = await service.handle(scope, method, args, sources, view);
        }
        if (method === "bot/task/send" || method === "bot/task/status") {
          result = projectTaskExecuteValue(method, result, { taskRefusalSupported: true, bindRefusalSupported: true });
        }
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
  const ready = async () => { await start(); await run("build", d.state.routes[0]); return allow(); };
  function reopenNode() {
    nodeDb.close();
    nodeDb = new DatabaseSync(nodePath);
    service = new TaskService({ db: nodeDb, now: Date.now });
    journal = new TaskJournal(nodeDb);
    commands = new TaskCommands(journal, service);
  }
  function reopenHost() {
    hostDb.close();
    hostDb = new DatabaseSync(hostPath);
    host = new HostCommands(new TaskJournal(hostDb), adapter, channel);
  }
  const sent = () => h.rpcCalls.filter(c => c.method === "bot/task/send");
  let visible, page, selectable;
  store.subscribe(() => {
    const task = active()?.tasks.detail?.task;
    if (task) {
      visible = task.state;
      page = [describeBotTaskState(task.state,task.latestCommand),describeBindRefusal(task.latestCommand)];
      selectable = d.available(store.taskDispatchContext(),"m0");
    }
  });
  t.after(() => t.diagnostic(JSON.stringify({outcome,oldEndpoint,...counts,retries: Math.max(0,sent().length-1),
    visible, page, selectable, errors: effects.errors})));
  return { ...h, active, d, run, choose, start, allow, ready, counts, state, effects, sent, reopenNode, reopenHost, directory, mac, win };
}

async function refused(t, outcome) {
  const f = await setup(t, { outcome });
  const taskId = await f.ready();
  await f.run("send");
  await waitFor(() => f.active().tasks.detail?.task?.latestCommand?.bindRefusal);
  const detail = f.active().tasks.detail;
  const task = detail.task, command = task.latestCommand;
  assert.equal(task.taskId, taskId);
  assert.equal(command.kind, "bind");
  assert.equal(command.phase, "unknown");
  assert.equal(command.bindRefusal.refusal, outcome);
  assert.equal(command.needsVerification, false);
  assert.equal(task.state, "cancelled");
  assert.equal(task.needsVerification, false);
  assert.equal(task.canReconcileStatus, false);
  assert.equal(describeBotTaskState(task.state, command).label, "创建前已拒绝");
  assert.match(describeBindRefusal(command), /未创建会话/);
  const gate = canExplicitlyReconcileCommand(task, command,
    { executeSupported: f.active().tasks.executeSupported, connected: true, offlineReadOnly: false, revoked: false });
  assert.equal(gate.allowed, false);
  assert.match(gate.reason, /创建前拒绝/);
  assert.equal(f.counts.delivery, 1);
  assert.equal(f.counts.intent, 1);
  assert.equal(f.counts.create, 0);
  assert.equal(f.sent().length, 1);
  assert.equal(f.rpcCalls.filter(c => c.method === "bot/task/status").length, 0);
  return { f, taskId, command };
}

for (const outcome of ["busy", "unverified"]) {
  test(`App shows a verified pre-create ${outcome} refusal and only offers a new confirmed task`, async t => {
    const { f, taskId } = await refused(t, outcome);
    // Selecting the same source again is allowed only through the normal new-task confirmation flow.
    f.d.cancel();
    f.store.closeTaskDetail();
    f.d.start(f.store.taskDispatchContext());
    assert.ok(f.d.state.sources.some(m => m.messageId === "m0"));
    assert.equal(f.d.state.authorized, undefined);
    assert.equal(f.d.state.preview, undefined);
    // Node and host restart keep the durable observation and the App still sees the refusal.
    f.reopenNode();
    f.reopenHost();
    await f.store.openTaskDetail(taskId);
    await f.store.refreshTaskDetail(taskId);
    const task = f.active().tasks.detail.task;
    assert.equal(task.latestCommand.bindRefusal.refusal, outcome);
    assert.equal(task.state, "cancelled");
    assert.equal(f.counts.create, 0);
  });
}

test("created session then lost response stays unknown and never shows a refusal", async t => {
  const f = await setup(t, { outcome: "lost" });
  const taskId = await f.ready();
  await f.run("send");
  await waitFor(() => f.active().tasks.detail?.task?.needsVerification);
  const task = f.active().tasks.detail.task;
  assert.equal(task.latestCommand.phase, "unknown");
  assert.equal(task.latestCommand.bindRefusal, undefined);
  assert.equal(task.needsVerification, true);
  assert.equal(task.latestCommand.needsVerification, true);
  const { commandId, requestId } = task.latestCommand;
  assert.equal(f.counts.create, 1);
  assert.equal(f.sent().length, 1);
  await f.store.reconcileTaskStatus(taskId, commandId, requestId);
  await waitFor(() => f.active().tasks.detail?.reconcileMessage);
  assert.match(f.active().tasks.detail.reconcileMessage, /结果待核实/);
  assert.equal(f.active().tasks.detail.task.latestCommand.bindRefusal, undefined);
  // A fresh node process cannot turn the lost response into a refusal either.
  f.reopenNode(); f.reopenHost();
  await f.store.refreshTaskDetail(taskId);
  assert.equal(f.active().tasks.detail.task.latestCommand.bindRefusal, undefined);
  assert.equal(f.active().tasks.detail.task.needsVerification, true);
  assert.equal(f.counts.delivery, 1);
  assert.equal(f.counts.create, 1);
});

test("successful creation binds the session and never emits a bind refusal", async t => {
  const f = await setup(t, { outcome: "bound" });
  const taskId = await f.ready();
  await f.run("send");
  await waitFor(() => f.active().tasks.detail?.commands?.some(c => c.kind === "bind" && c.phase === "bound"));
  const detail = f.active().tasks.detail;
  const bind = detail.commands.find(c => c.kind === "bind");
  assert.ok(bind);
  assert.equal(bind.phase, "bound");
  assert.equal(bind.bindRefusal, undefined);
  assert.equal(detail.task.latestCommand.bindRefusal, undefined);
  assert.equal(detail.task.target.sessionId, `s_${"c".repeat(32)}`);
  assert.notEqual(detail.task.state, "cancelled");
  assert.equal(f.counts.create, 1);
  assert.equal(f.counts.submit, 1);
  assert.equal(taskId, detail.task.taskId);
});

test("old endpoint without negotiation keeps the legacy unknown result", async t => {
  const f = await setup(t, { outcome: "busy", oldEndpoint: true });
  const taskId = await f.ready();
  await f.run("send");
  await waitFor(() => f.active().tasks.detail?.task?.latestCommand?.kind === "bind");
  const task = f.active().tasks.detail.task;
  assert.equal(task.latestCommand.phase, "unknown");
  assert.equal(task.latestCommand.bindRefusal, undefined);
  assert.equal(task.needsVerification, true);
  assert.equal(task.state, "verifying");
  assert.equal(f.counts.intent, 1);
  assert.equal(f.counts.create, 0);
  assert.match(f.active().tasks.detail.task.summary ?? "", /核对|待/);
  assert.equal(taskId, task.taskId);
});

test("a contradicting bound reply freezes the refusal and the App returns to unknown", async t => {
  const { f, taskId, command } = await refused(t, "busy");
  f.state.contradiction = true;
  await f.store.reconcileTaskStatus(taskId, command.commandId, command.requestId);
  await waitFor(() => f.active().tasks.detail?.reconcileMessage);
  f.state.contradiction = false;
  await f.store.refreshTaskDetail(taskId);
  const task = f.active().tasks.detail.task;
  assert.equal(task.latestCommand.bindRefusal, undefined);
  assert.equal(task.needsVerification, true);
  assert.notEqual(task.state, "cancelled");
  // The durable node row keeps the conflict; another clean lookup cannot resurrect the refusal.
  await f.store.reconcileTaskStatus(taskId, task.latestCommand.commandId, task.latestCommand.requestId);
  await f.store.refreshTaskDetail(taskId);
  assert.equal(f.active().tasks.detail.task.latestCommand.bindRefusal, undefined);
});

test("concurrent first send creates once and the App still reaches the verified refusal", async t => {
  const f = await setup(t, { outcome: "busy" });
  await f.ready();
  const button = f.d.state;
  await Promise.all([f.d.run(button, "send"), f.d.run(button, "send")]);
  await waitFor(() => f.active().tasks.detail?.task?.latestCommand?.bindRefusal);
  assert.equal(f.counts.delivery, 1);
  assert.equal(f.counts.intent, 1);
  assert.equal(f.counts.create, 0);
  assert.equal(f.sent().length, 1);
  assert.equal(f.active().tasks.detail.task.latestCommand.bindRefusal.refusal, "busy");
});

test('disagreeing status quarantines source, list, detail and offline snapshot across refresh',async t => {
  const {f,taskId,command} = await refused(t,'busy');
  const snapshot = () => f.taskCache.getLatestBotSnapshot(f.nodeId,f.botId,3);
  assert.equal(snapshot().details[taskId].task.state,'verifying');
  f.effects.filter = (method,value) => method === 'bot/task/status'
    ? {...value,bindRefusal:{refusal:'unverified',sourceSeq:2}} : value;
  await f.store.reconcileTaskStatus(taskId,command.commandId,command.requestId);
  assert.equal(f.active().tasks.detail.task.state,'verifying');
  f.reopenNode(); f.reopenHost();
  await f.store.refreshTaskDetail(taskId);
  await f.store.refreshTasks();
  assert.equal(f.active().tasks.items.find(t=>t.taskId===taskId).state,'verifying');
  assert.equal(f.active().tasks.detail.task.state,'verifying');
  assert.equal(f.d.available(f.store.taskDispatchContext(),'m0'),false);
  await f.taskCache.flush();
  assert.doesNotMatch(JSON.stringify(snapshot()),/bindRefusal|未创建|重新发起/);
  const reopened = new BotTaskSnapshotCache(f.storage);
  await reopened.init(f.session);
  reopened.confirmRegistration({registrationId:f.registrationId,epoch:f.regEpoch()});
  const restored = reopened.getLatestBotSnapshot(f.nodeId,f.botId,3);
  assert.match(restored.details[taskId].task.summary,/冲突/);
  assert.doesNotMatch(JSON.stringify(restored),/bindRefusal|未创建|重新发起/);
  reopened.retireBot(f.nodeId,f.botId);
  assert.equal(reopened.getLatestBotSnapshot(f.nodeId,f.botId,3),null);
  assert.equal(f.taskCache.getLatestBotSnapshot(f.nodeId,f.botId,4),null);
  assert.equal(f.counts.delivery,1);
  assert.equal(f.counts.create,0);
  assert.equal(f.counts.status,1);
  f.dropSockets();
  await waitFor(()=>f.active()?.connectionState !== 'connected');
  assert.doesNotMatch(JSON.stringify(f.active()?.tasks),/bindRefusal|未创建|重新发起/);
});

for (const change of ['login','detail-generation']) test(`late refusal cannot cross ${change}`,async t => {
  const {f,taskId,command} = await refused(t,'busy');
  const gate = Promise.withResolvers(), arrived = Promise.withResolvers();
  f.effects.filter = async (method,value) => {
    if (method === 'bot/task/status') {
      arrived.resolve(); await gate.promise;
      return {...value,bindRefusal:{refusal:'unverified',sourceSeq:10}};
    }
    return value;
  };
  const pending = f.store.reconcileTaskStatus(taskId,command.commandId,command.requestId);
  await arrived.promise;
  if (change === 'login') { f.replaceLogin(); f.store.syncSession(); }
  else f.store.closeTaskDetail();
  gate.resolve();
  assert.equal(await pending,null);
  assert.ok(!f.active()?.tasks.detail);
  assert.equal(f.counts.status,1);
  assert.equal(f.sent().length,1);
});

for(const lose of [false,true]) test(lose?'lost host refusal then explicit lookup':'send proof contradicts later list and detail', async t=>{
 const f=await setup(t);const id=await f.ready(); f.effects.lose=lose;
 f.effects.filter=(m,v)=>{ if(m==='bot/task/send'&&!lose){assert.equal(v.bindRefusal.refusal,'busy');const sent={...v,bindRefusal:{refusal:'unverified',sourceSeq:2}};console.log('send',sent);return sent} return v };
 await f.run('send');await waitFor(()=>f.active().tasks.detail?.task?.latestCommand?.kind==='bind');
 const cmd=f.active().tasks.detail.task.latestCommand;
 if(lose){assert.equal(cmd.bindRefusal,undefined);const v=await f.store.reconcileTaskStatus(id,cmd.commandId,cmd.requestId);console.log('lookup',v);}
 await f.store.refreshTasks(); await f.store.refreshTaskDetail(id);
 const {task}=f.active().tasks.detail;f.d.cancel();f.store.closeTaskDetail();f.d.start(f.store.taskDispatchContext());
 const selectable=f.d.state.sources.some(m=>m.messageId==='m0');console.log({state:task.state,label:describeBindRefusal(task.latestCommand),selectable,counts:f.counts});
 assert.equal(f.counts.delivery,1);assert.equal(f.counts.create,0);assert.equal(task.state,lose?'cancelled':'verifying');assert.equal(selectable,lose);
});


for(const [reason,seq] of [['busy',1],['busy',2],['unverified',1]]) test(`send ${reason}/${seq} vs live busy/1`,async t=>{
 const f=await setup(t);const id=await f.ready(); let sent;
 f.effects.filter=(m,v)=>{if(m==='bot/task/send'){sent={...v,bindRefusal:{refusal:reason,sourceSeq:seq}};return sent}return v};
 await f.run('send');await waitFor(()=>f.active().tasks.detail?.task?.latestCommand?.kind==='bind');await f.store.refreshTasks();await f.store.refreshTaskDetail(id);
 const {task}=f.active().tasks.detail;const cmd=task.latestCommand;assert.equal(sent.requestId,cmd.requestId);assert.equal(task.taskId,id);
 f.d.cancel();f.store.closeTaskDetail();f.d.start(f.store.taskDispatchContext());const selectable=f.d.state.sources.some(m=>m.messageId==='m0');
 const consistent=reason==='busy'&&seq===1;console.log({id,cmd:cmd.commandId,sent,live:cmd.bindRefusal,label:describeBindRefusal(cmd),selectable});
 assert.deepEqual([task.state,selectable,!!describeBindRefusal(cmd)],consistent?['cancelled',true,true]:['verifying',false,false]);
});

for (const reverse of [false,true]) test(`first proof and refreshed evidence stay frozen after old value returns, reverse=${reverse}`,async t => {
  const f = await setup(t);
  const id = await f.ready();
  const release = Promise.withResolvers(), entered = Promise.withResolvers();
  f.effects.filter = async (method,value) => {
    if (method === 'bot/task/send') {
      entered.resolve(); await release.promise;
      return {...value,bindRefusal:{refusal:'unverified',sourceSeq:2}};
    }
    return value;
  };
  const sending = f.run('send');
  await entered.promise;
  if (reverse) await f.store.refreshTasks();
  assert.equal(f.d.available(f.store.taskDispatchContext(),'m0'),false);
  release.resolve(); await sending;
  await waitFor(()=>f.active().tasks.detail?.task.latestCommand);
  await f.store.refreshTasks(); await f.store.refreshTaskDetail(id);
  f.reopenHost(); f.reopenNode();
  for (let i=0;i<2;i++) {
    await f.store.refreshTaskDetail(id); await f.store.refreshTasks();
    const tasks=f.active().tasks;
    for (const task of [tasks.detail.task,...tasks.items,...tasks.summaryItems].filter(x=>x.taskId===id)) {
      assert.equal(task.state,'verifying');
      assert.doesNotMatch(JSON.stringify([task,describeBotTaskState(task.state,task.latestCommand)]),/未创建|重新选择|bindRefusal/);
    }
    assert.equal(f.d.available(f.store.taskDispatchContext(),'m0'),false);
  }
  await f.taskCache.flush();
  const restored=new BotTaskSnapshotCache(f.storage); await restored.init(f.session);
  assert.deepEqual(restored.dispatchLocks,f.taskCache.dispatchLocks);
  assert.ok([...restored.dispatchLocks.values()].includes('conflict'));
  assert.equal(f.counts.delivery,1); assert.equal(f.counts.create,0);
  f.dropSockets(); await waitFor(()=>f.active()?.connectionState!=='connected');
  assert.equal(f.d.available(f.store.taskDispatchContext(),'m0'),false);
});

test('reopened locks require matching identity, grant, original command and live proof',async t => {
  const {f,taskId,command} = await refused(t,'busy');
  await f.taskCache.flush();
  const cache = new BotTaskSnapshotCache(f.storage);
  await cache.init(f.session);
  const current = f.store.taskDispatchContext();
  let ctx = current;
  const { BotTaskDispatch } = await import('../src/store/bot-task-dispatch.ts');
  const next = new BotTaskDispatch({...f.d.host,locks:cache.dispatchLocks,context:()=>ctx});
  assert.equal(next.available(ctx,'m0'),true);
  ctx = null;
  assert.equal(next.available(current,'m0'),false);
  ctx = {...current,authEpoch:{...current.authEpoch,botGrant:current.authEpoch.botGrant+1}};
  assert.equal(next.available(ctx,'m0'),false);
  next.status(ctx,taskId,command.commandId,command.requestId,command.bindRefusal,true);
  assert.equal(next.available(ctx,'m0'),false);
  ctx = {...current,accountId:'other'};
  assert.equal(next.available(current,'m0'),false);
  next.status(ctx,taskId,command.commandId,command.requestId,{refusal:'unverified',sourceSeq:2},true);
  ctx = current;
  assert.equal(next.available(ctx,'m0'),true);
  next.status(ctx,taskId,'wrong',command.requestId,command.bindRefusal,true);
  assert.equal(next.available(ctx,'m0'),false);
  assert.equal(f.counts.delivery,1);
});

test('new preview cannot send if original proof changes after selection',async t => {
  const {f,taskId,command} = await refused(t,'busy');
  f.d.cancel(); f.store.closeTaskDetail();
  const nextId = await f.ready();
  assert.notEqual(nextId,taskId);
  f.d.status(f.store.taskDispatchContext(),taskId,command.commandId,command.requestId,{refusal:'unverified',sourceSeq:2},true);
  await f.run('send');
  assert.equal(f.sent().length,1);
  assert.equal(f.counts.delivery,1);
  assert.equal(f.counts.create,0);
  assert.equal(f.d.available(f.store.taskDispatchContext(),'m0'),false);
});

function inspectStep(f,mode,step) {
  const {task,commands} = f.active().tasks.detail;
  const cmd = task.latestCommand;
  const options = {executeSupported:f.active().tasks.executeSupported,connected:true,offlineReadOnly:false,revoked:false};
  const gate = canExplicitlyReconcileCommand(task,commands.find(c=>c.commandId===cmd.commandId),options);
  const selectable = f.d.available(f.store.taskDispatchContext(),'m0');
  console.log('STEP '+JSON.stringify({mode,step,task:task.taskId,command:cmd.commandId,request:cmd.requestId,
    phase:cmd.phase,state:task.state,summary:task.summary,view:describeBotTaskState(task.state,cmd),hint:describeBindRefusal(cmd),
    canExecute:task.canExecute,gate,selectable,...f.counts,retries:Math.max(0,f.sent().length-1)}));
  return gate;
}

for (const reverse of [false,true])
for(const mode of ['matching','different','bound']) test(mode+(reverse?'-reverse':''),async t=>{
 const f=await setup(t); const id=await f.ready(); f.effects.lose=true;let sent;
 const label=mode+(reverse?'-reverse':'');
 const arrived=Promise.withResolvers(), release=Promise.withResolvers();
 f.effects.filter=async (m,v)=>{if(m==='bot/task/send'){arrived.resolve();await release.promise;sent=mode==='matching'?v:mode==='different'?{requestId:'task_'+'f'.repeat(64),phase:'unknown'}:{requestId:v.requestId,phase:'bound',sessionId:'s_'+'c'.repeat(32)};assert.deepEqual(parseBotTaskStatusReceipt(sent),sent);return sent}return v};
 const run=f.run('send'); await arrived.promise;
 if(reverse) await f.store.refreshTasks();
 release.resolve(); await run;await waitFor(()=>f.active().tasks.detail?.task?.latestCommand?.kind==='bind');
 inspectStep(f,label,'send'); f.reopenHost(); f.reopenNode();
 await f.store.refreshTasks(); await f.store.refreshTaskDetail(id);
 inspectStep(f,label,'reopen');
 const {task}=f.active().tasks.detail;const cmd=task.latestCommand;
 const gate=canExplicitlyReconcileCommand(task,cmd,{executeSupported:f.active().tasks.executeSupported,connected:true,offlineReadOnly:false,revoked:false});
 if(gate.allowed)await f.store.reconcileTaskStatus(id,cmd.commandId,cmd.requestId);
 await f.store.refreshTaskDetail(id);await f.store.refreshTasks(); const result=f.active().tasks.detail.task;
 inspectStep(f,label,'after');
 if(mode!=='matching') {
   assert.equal(result.state,'verifying');
   assert.equal(describeBindRefusal(result.latestCommand),null);
   assert.equal(inspectStep(f,label,'frozen').allowed,false);
   const before=f.counts.status;
   await f.store.reconcileTaskStatus(id,cmd.commandId,cmd.requestId);
   assert.equal(f.counts.status,before);
   if(mode==='different') assert.equal(before,0);
 }
 f.d.cancel(); f.store.closeTaskDetail();f.d.start(f.store.taskDispatchContext());const available=f.d.state.sources.some(x=>x.messageId==='m0');console.log({mode,sent,request:cmd.requestId,gate:gate.allowed,counts:f.counts,available,label:describeBindRefusal(result.latestCommand)});assert.equal(available,mode==='matching');
});

for(const mode of ['host','phone','phone-error']) test(mode,async t=>{
 const f=await setup(t); const id=await f.ready();f.effects.lose=mode==='host';let sent;
 f.effects.filter=(m,v)=>{if(m==='bot/task/send'){sent=v;if(mode==='phone')return {requestId:v.requestId,phase:'unknown'};if(mode==='phone-error')throw Error('lost after node recorded')}return v};
 await f.run('send');await waitFor(()=>f.active().tasks.detail?.task?.latestCommand?.kind==='bind');
 inspectStep(f,mode,'send'); f.reopenHost(); f.reopenNode();
 await f.store.refreshTaskDetail(id);await f.store.refreshTasks();const {task}=f.active().tasks.detail;const cmd=task.latestCommand;
 assert.equal(inspectStep(f,mode,'reopen').allowed,true);
 if(mode!=='host') {
   assert.equal(task.canExecute,false);
   for (const patch of [{revoked:true},{offlineReadOnly:true},{connected:false},{executeSupported:false}]) {
     assert.equal(canExplicitlyReconcileCommand(task,cmd,{executeSupported:true,connected:true,...patch}).allowed,false);
   }
   assert.equal(canExplicitlyReconcileCommand({...task},cmd,{executeSupported:true,connected:true}).allowed,false);
   assert.equal(canExplicitlyReconcileCommand(task,{...cmd,requestId:'other'},{executeSupported:true,connected:true}).allowed,false);
 }
 const gate=canExplicitlyReconcileCommand(task,cmd,{executeSupported:f.active().tasks.executeSupported,connected:true,offlineReadOnly:false,revoked:false});
 console.log({mode,sent,summary:task.summary,cmd,gate,counts:f.counts});assert.equal(cmd.requestId,sent.requestId);assert.equal(gate.allowed,true);
 await f.store.reconcileTaskStatus(id,cmd.commandId,cmd.requestId);assert.equal(f.counts.status,1);assert.equal(f.d.available(f.store.taskDispatchContext(),'m0'),true)

 inspectStep(f,mode,'status');
 assert.equal(f.counts.delivery,1); assert.equal(f.counts.create,0);
 f.d.cancel(); f.store.closeTaskDetail(); f.d.start(f.store.taskDispatchContext());
 assert.ok(f.d.state.sources.some(m=>m.messageId==='m0'));
 assert.equal(f.d.state.authorized,undefined); assert.equal(f.d.state.preview,undefined);
 f.choose(0); await f.run('resolve'); await f.run('build',f.d.state.routes[0]);
 await f.run('prepare'); assert.notEqual(f.d.state.preview.taskId,id); assert.ok(!f.d.state.authorized);
 await f.run('allow'); assert.equal(f.d.state.authorized,true); assert.equal(f.sent().length,1);
});

for (const failAt of [1,2]) test(`lock write failure ${failAt} retains original intent`,async t=>{
  const f=await setup(t); const id=await f.ready();
  const set=f.storage.set.bind(f.storage); let writes=0;
  f.storage.set=async (key,value)=>{
    if(key==='bot.dispatch.locks.v1' && ++writes===failAt) throw Error('simulated full disk');
    return set(key,value);
  };
  await f.run('send'); await f.taskCache.flush();
  assert.equal(f.counts.delivery,failAt-1);
  assert.equal(f.d.available(f.store.taskDispatchContext(),'m0'),false);
  assert.ok(f.taskCache.dispatchLocks.has('failed'));
  f.storage.set=set;
  // A failed transaction must never overwrite a potentially newer snapshot on flush.
  const before = await f.storage.get('bot.dispatch.locks.v1');
  await assert.rejects(f.taskCache.saveDispatchLocks());
  const reopened=new BotTaskSnapshotCache(f.storage); await reopened.init(f.session);
  assert.ok(reopened.dispatchLocks.has('failed'));
  assert.equal(await f.storage.get('bot.dispatch.locks.v1'),before);
  assert.ok(f.taskCache.dispatchLocks.size>1);
  assert.equal(f.counts.create,0);
  t.diagnostic(JSON.stringify({id,writes,failAt,...f.counts,selectable:false}));
});

for (const change of ['request','session','command']) test(`sticky ${change} mismatch after initial identity`,async t=>{
  const f=await setup(t); const id=await f.ready(); f.effects.lose=true;
  const sessionId='s_'+'d'.repeat(32);
  f.effects.filter=(method,v)=>{
    if(method==='bot/task/send' && change==='session') return {requestId:v.requestId,phase:'bound',sessionId};
    if(method==='bot/task/status' && change==='request') return {...v,requestId:'task_'+'e'.repeat(64)};
    if(method==='bot/task/status' && change==='session') return {requestId:v.requestId,phase:'bound',sessionId:'s_'+'a'.repeat(32)};
    return v;
  };
  await f.run('send'); await waitFor(()=>f.active().tasks.detail?.task.latestCommand);
  const task=f.active().tasks.detail.task, cmd=task.latestCommand;
  assert.equal(inspectStep(f,change,'initial').allowed,true);
  if(change==='command') {
    const different={...cmd,commandId:'a'.repeat(64)};
    const context=f.store.taskDispatchContext();
    f.d.inspect(context,{...f.active().tasks,items:[{...task,latestCommand:different}]},new Set());
  } else await f.store.reconcileTaskStatus(id,cmd.commandId,cmd.requestId);
  f.reopenNode(); f.reopenHost();
  await f.store.refreshTasks(); await f.store.refreshTaskDetail(id);
  assert.equal(inspectStep(f,change,'frozen').allowed,false);
  const n=f.counts.status;
  await f.store.reconcileTaskStatus(id,cmd.commandId,cmd.requestId);
  assert.equal(f.counts.status,n);
  assert.equal(f.d.available(f.store.taskDispatchContext(),'m0'),false);
  assert.equal(f.counts.delivery,1);
});

for(const outcome of ['busy','unverified']) test(`lost response after ${outcome}: no forged UI or duplicate query`,async t=>{
 const f=await setup(t,{outcome});const id=await f.ready();f.effects.filter=(m,v)=>{if(m==='bot/task/send')throw Error('lost');return v};await f.run('send');await waitFor(()=>f.active().tasks.detail?.task?.latestCommand?.kind==='bind');
 f.reopenHost();f.reopenNode();await f.store.refreshTasks();await f.store.refreshTaskDetail(id);const {task}=f.active().tasks.detail;const cmd=task.latestCommand;
 const gate=(x,c=cmd)=>canExplicitlyReconcileCommand(x,c,{executeSupported:true,connected:true,offlineReadOnly:false,revoked:false}).allowed;
 assert.equal(gate(task),true);assert.equal(task.canExecute,false);assert.equal(gate(structuredClone(task)),false);assert.equal(gate(task,{...cmd,commandId:'wrong'}),false);
 const status=(req=cmd.requestId)=>f.store.reconcileTaskStatus(id,cmd.commandId,req);assert.equal(await status('wrong'),null);assert.equal(f.counts.status,0);
 const results=await Promise.all([status(),status()]);assert.equal(f.counts.status,1);assert.equal(results.filter(Boolean).length,1);assert.equal(results.find(Boolean).bindRefusal.refusal,outcome);assert.equal(f.counts.create,0);assert.equal(f.counts.delivery,1);
 f.d.cancel();f.store.closeTaskDetail();f.d.start(f.store.taskDispatchContext());assert.ok(f.d.state.sources.some(x=>x.messageId==='m0'));assert.ok(!f.d.state.authorized&&!f.d.state.preview);
});
for (const n of [1,2]) test(`transient lock write ${n}: reopen without manual resave`,async t=>{
 const f=await setup(t);await f.ready();const save=f.storage.set.bind(f.storage);let i=0;f.storage.set=async(k,v)=>{if(k==='bot.dispatch.locks.v1'&&++i===n)throw Error('fault');return save(k,v)};await f.run('send');await f.taskCache.flush();const other=new BotTaskSnapshotCache(f.storage);await other.init(f.session);assert.equal(other.dispatchLocks.get('failed'),'1');assert.equal(f.counts.delivery,n-1);assert.equal(f.counts.create,0);
});

for (const reply of ['normal','null','unknown','throw']) for (const first of ['list','detail'])
test(`message after successful binding ${reply} ${first} first`,async t=>{
  const f=await setup(t,{outcome:'created'}), id=await f.ready();
  f.effects.reply=reply;
  let receipt, raw;
  f.effects.filter=(m,v)=>{
    if(m==='bot/task/send') receipt=v;
    if(m==='bot/task/get' && v.commands?.length) raw=structuredClone(v.commands);
    return v;
  };
  if(first==='list') {
    const refresh=f.d.host.refresh;
    f.d.host.refresh=()=>{};
    await f.run('send');
    f.d.host.refresh=refresh;
    await f.store.refreshTasks();
    assert.equal(f.active().tasks.items.find(x=>x.taskId===id).latestCommand.kind,'message');
    await f.taskCache.flush();
    const restored=new BotTaskSnapshotCache(f.storage); await restored.init(f.session);
    const {BotTaskDispatch}=await import('../src/store/bot-task-dispatch.ts');
    f.store.taskDispatch=new BotTaskDispatch({...f.d.host,locks:restored.dispatchLocks,persist:()=>restored.saveDispatchLocks()});
    f.d=f.store.taskDispatch; f.taskCache=restored;
    await f.store.openTaskDetail(id);
  } else await f.run('send');
  await waitFor(()=>f.active().tasks.detail?.task.latestCommand?.kind==='message');
  f.reopenHost(); f.reopenNode();
  if(first==='list') await f.store.refreshTasks();
  await f.store.refreshTaskDetail(id);
  if(first==='detail') await f.store.refreshTasks();
  const before=f.active().tasks.detail.commands;
  const latest=f.active().tasks.detail.task.latestCommand;
  await f.store.reconcileTaskStatus(id,latest.commandId,latest.requestId);
  await f.store.refreshTaskDetail(id); await f.taskCache.flush();
  const cache=new BotTaskSnapshotCache(f.storage); await cache.init(f.session);
  const {task,commands}=f.active().tasks.detail;
  const bind=raw.find(c=>c.kind==='bind'), message=raw.find(c=>c.kind==='message');
  const conflict=[...cache.dispatchLocks.values()].includes('conflict');
  const selectable=f.d.available(f.store.taskDispatchContext(),'m0');
  console.log('MESSAGE '+JSON.stringify({reply,first,id,receipt,before,raw,commands,conflict,selectable,lookup:f.effects.lookup,...f.counts,retries:f.sent().length-1}));
  assert.equal(bind.phase,'bound'); assert.equal(message.phase,'accepted');
  assert.equal(f.effects.accepted.requestId,message.requestId);
  if(reply!=='throw'||receipt) assert.equal(receipt.requestId,message.requestId);
  assert.deepEqual(f.effects.lookup,{kind:'message',requestId:message.requestId});
  assert.equal(f.counts.create,1); assert.equal(f.counts.submit,1); assert.equal(f.counts.status,1);
  assert.equal(f.counts.delivery,2); assert.equal(f.sent().length,1); assert.equal(selectable,false);
  assert.equal(latest.kind,'message'); assert.equal(latest.bindRefusal,undefined);
  assert.doesNotMatch(task.summary,/未创建|重新发起/);
  assert.deepEqual(commands,raw); assert.equal(before.find(c=>c.kind==='bind').phase,'bound');
  assert.equal(conflict,false); assert.ok(![...f.taskCache.dispatchLocks.values()].includes('conflict'));
});

for (const fault of ['wrong-request','missing-bind','missing-message','other-session','revoked'])
test(`untyped message cannot bypass ${fault}`,async t=>{
  const f=await setup(t,{outcome:'created'}), id=await f.ready();
  f.effects.reply='unknown';
  f.effects.filter=(method,v)=>{
    if(method==='bot/task/send' && fault==='wrong-request') return {...v,requestId:'task_'+'f'.repeat(64)};
    if(method!=='bot/task/get' || !v.commands?.length) return v;
    if(fault==='missing-bind') return {...v,commands:v.commands.filter(c=>c.kind!=='bind')};
    if(fault==='missing-message') return {...v,commands:v.commands.filter(c=>c.kind!=='message')};
    if(fault==='other-session') return {...v,commands:v.commands.map(c=>c.kind==='bind'?{...c,sessionId:'s_'+'d'.repeat(32)}:c)};
    return v;
  };
  await f.run('send'); await waitFor(()=>f.active().tasks.detail?.task.latestCommand?.kind==='message');
  const {task,commands}=f.active().tasks.detail;
  const msg=task.latestCommand;
  if(fault==='revoked') {
    assert.equal(canExplicitlyReconcileCommand(task,msg,{executeSupported:true,connected:true,offlineReadOnly:false,revoked:true}).allowed,false);
    f.replaceLogin(); f.store.syncSession();
  }
  assert.equal(await f.store.reconcileTaskStatus(id,msg.commandId,msg.requestId),null);
  assert.equal(f.counts.status,0); assert.equal(f.counts.delivery,2);
  assert.equal(f.d.available(f.store.taskDispatchContext(),'m0'),false);
  assert.equal(msg.bindRefusal,undefined);
  if(['wrong-request','other-session'].includes(fault)) assert.ok([...f.taskCache.dispatchLocks.values()].includes('conflict'));
  console.log('BOUNDARY '+JSON.stringify({fault,id,commands,...f.counts,retries:f.sent().length-1}));
});

async function followup(f,id,route,source,lose) {
  f.effects.reply=lose?'null':'normal';
  if(route==='append') return f.effects.append(id,f.active().tasks.detail.task.revision,source);
  await waitFor(()=>f.active().tasks.queue?.loaded);
  const staged=await f.store.stageTaskQueueItem(id,source);
  assert.ok(staged.ok,JSON.stringify([staged,f.effects.errors]));
  const {itemId}=staged.value;
  const review=await f.store.reviewTaskQueueItem(id,itemId);
  assert.ok(review.ok,JSON.stringify([review,f.effects.errors]));
  const submitted=await f.store.submitTaskQueueItem(id,itemId,{confirmed:true});
  assert.ok(submitted.ok,JSON.stringify([submitted,f.effects.errors]));
  return f.effects.accepted;
}
const queryGate=(task,cmd)=>canExplicitlyReconcileCommand(task,cmd,{connected:true,executeSupported:true,revoked:false,offlineReadOnly:false});
for(const route of ['queue','append']) for(const lose of [false,true])
test(`followup ${route} lost=${lose}`,async t=>{
  const f=await setup(t,{outcome:'created'}), id=await f.ready(); let raw;
  f.effects.filter=(m,v)=>{if(m==='bot/task/get'&&v.commands?.length)raw=structuredClone(v.commands);return v};
  await f.run('send'); await waitFor(()=>f.active().tasks.detail?.task?.latestCommand?.kind==='message');
  const detail=()=>f.active().tasks.detail;
  const first=detail().task.latestCommand;
  assert.equal(first.phase,'accepted'); f.effects.complete=1;
  await f.store.reconcileTaskStatus(id,first.commandId,first.requestId);await f.store.refreshTaskDetail(id);
  assert.equal(detail().task.latestCommand.phase,'completed');
  const receipt=await followup(f,id,route,route==='queue'?'m3':'m1',lose);
  f.reopenHost(); f.reopenNode(); const start=f.counts.status;
  await f.store.refreshTasks(); await f.store.refreshTaskDetail(id);
  const cmd=detail().task.latestCommand,gate=queryGate(detail().task,cmd);
  const result=await f.store.reconcileTaskStatus(id,cmd.commandId,cmd.requestId);
  await f.store.refreshTaskDetail(id);await f.taskCache.flush();
  const reopened=new BotTaskSnapshotCache(f.storage);await reopened.init(f.session);
  const conflict=[...reopened.dispatchLocks.values()].includes('conflict');
  console.log('FOLLOW '+JSON.stringify({route,lose,id,gate,first,cmd,receipt,raw,app:detail().commands,result,queries:f.counts.status-start,lookup:f.effects.lookup,counts:f.counts,conflict,locked:!f.d.available(f.store.taskDispatchContext(),'m0'),resends:f.sent().length-1}));
  assert.equal(raw.length,3); assert.equal(cmd.requestId,receipt.requestId);assert.equal(f.counts.create,1);assert.equal(f.counts.submit,2);
  assert.equal(f.counts.status-start,1);assert.equal(result.phase,'accepted');assert.equal(raw[0].phase,'bound');assert.deepEqual(detail().commands,raw);assert.equal(conflict,false);
  assert.equal(gate.allowed,true);assert.equal(f.counts.delivery,3);assert.equal(f.sent().length,1);
  assert.equal(f.d.available(f.store.taskDispatchContext(),'m0'),false);
  assert.deepEqual(f.effects.lookup,{kind:'message',requestId:cmd.requestId});
});

for (const route of ['queue','append']) test(`three messages after first unknown ${route}`,async t=>{
  const f=await setup(t,{outcome:'created'}),id=await f.ready();
  f.effects.reply='unknown'; let raw;
  f.effects.filter=(m,v)=>{if(m==='bot/task/get'&&v.commands?.length)raw=structuredClone(v.commands);return v};
  await f.run('send'); await waitFor(()=>f.active().tasks.detail?.task.latestCommand?.kind==='message');
  const d=()=>f.active().tasks.detail;
  const original=d().task.latestCommand;
  assert.equal(original.phase,'unknown');
  for(let i=1;i<=3;i++) {
    f.reopenNode(); f.reopenHost();
    if(i%2===0) await f.store.refreshTasks();
    await f.store.refreshTaskDetail(id);
    if(i%2===1) await f.store.refreshTasks();
    const cmd=d().task.latestCommand;
    assert.equal(cmd.revision,original.revision);
    assert.equal(d().commands[0].phase,'bound');
    assert.equal(d().commands[1].commandId,original.commandId);
    assert.equal(d().commands[1].requestId,original.requestId);
    const gate=queryGate(d().task,cmd); assert.equal(gate.allowed,true);
    const start=f.counts.status;
    if(i>1) {
      assert.equal(queryGate(d().task,original).allowed,false);
      assert.equal(queryGate(d().task,{...cmd,requestId:original.requestId}).allowed,false);
      assert.equal(await f.store.reconcileTaskStatus(id,original.commandId,original.requestId),null);
      assert.equal(await f.store.reconcileTaskStatus(id,cmd.commandId,original.requestId),null);
    }
    f.effects.complete=i<3?i:0;
    const result=await f.store.reconcileTaskStatus(id,cmd.commandId,cmd.requestId);
    assert.equal(f.counts.status-start,1); assert.equal(result.requestId,cmd.requestId);
    assert.equal(result.phase,i<3?'completed':'accepted');
    await f.store.refreshTaskDetail(id); await f.taskCache.flush();
    const cache=new BotTaskSnapshotCache(f.storage); await cache.init(f.session);
    const conflict=[...cache.dispatchLocks.values()].includes('conflict');
    console.log('THREE '+JSON.stringify({route,id,i,gate,cmd,result,app:d().commands,raw,lookup:f.effects.lookup,counts:f.counts,conflict,locked:!f.d.available(f.store.taskDispatchContext(),'m0'),resends:f.sent().length-1}));
    assert.equal(conflict,false); assert.deepEqual(d().commands,raw);
    assert.equal(f.d.available(f.store.taskDispatchContext(),'m0'),false);
    if(i<3) await followup(f,id,route,i===1?'m3':'m2',true);
  }
  assert.equal(f.counts.create,1);assert.equal(f.counts.submit,3);assert.equal(f.counts.delivery,4);assert.equal(f.sent().length,1);
});

for(const fault of ['duplicate','duplicate-request','missing-history','missing-first','missing-bind','missing-current','wrong-request','wrong-session','wrong-command','revoke'])
test(`same revision guarded ${fault}`,async t=>{
  const f=await setup(t,{outcome:'created'}),id=await f.ready();
  await f.run('send');await waitFor(()=>f.active().tasks.detail?.task.latestCommand?.kind==='message');
  const d=()=>f.active().tasks.detail;
  const first=d().task.latestCommand;
  f.effects.complete=1;
  await f.store.reconcileTaskStatus(id,first.commandId,first.requestId);await f.store.refreshTaskDetail(id);
  await followup(f,id,'queue','m3',false);await f.store.refreshTaskDetail(id);
  const good=d().task.latestCommand; const start=f.counts.status;
  f.effects.filter=(method,v)=>{
    if(method!=='bot/task/get') return v;
    const [b,a,c]=v.commands;
    const rows={duplicate:[b,a,c,c],'duplicate-request':[b,a,{...c,requestId:a.requestId}],'missing-history':[c],'missing-first':[b,c],'missing-bind':[a,c],'missing-current':[b,a],
      'wrong-request':[b,a,{...c,requestId:'task_'+'e'.repeat(64)}],
      'wrong-session':[b,a,{...c,sessionId:'s_'+'e'.repeat(32)}],
      'wrong-command':[b,a,{...c,commandId:'e'.repeat(64)}]};
    return {...v,commands:rows[fault]??v.commands};
  };
  await f.store.refreshTaskDetail(id);
  const {task,commands}=d();
  const gate=canExplicitlyReconcileCommand(task,good,{connected:true,executeSupported:true,revoked:fault==='revoke',offlineReadOnly:false});
  if(fault==='revoke'){f.replaceLogin();f.store.syncSession();}
  const res=await f.store.reconcileTaskStatus(id,good.commandId,good.requestId);
  console.log('GUARD '+JSON.stringify({fault,id,gate,good,commands,res,counts:f.counts,queries:f.counts.status-start}));
  assert.equal(gate.allowed,false); assert.equal(res,null); assert.equal(f.counts.status,start);
  assert.equal(f.d.available(f.store.taskDispatchContext(),'m0'),false);
  if(fault.startsWith('missing')||fault.startsWith('duplicate')) {
    assert.ok(![...f.taskCache.dispatchLocks.values()].includes('conflict'));
    f.effects.filter=(_,v)=>v; await f.store.refreshTaskDetail(id);
    assert.equal(queryGate(d().task,good).allowed,true);
    assert.equal((await f.store.reconcileTaskStatus(id,good.commandId,good.requestId)).phase,'accepted');
  }
});

for (const fault of ['both missing','both reordered','legacy','index reordered','read']) test(`direct command history ${fault}`,async t=>{
  const f=await setup(t,{outcome:'created',anchors:true}), taskId=await f.ready();
  f.effects.reply='unknown';
  const detail=()=>f.active().tasks.detail;
  await f.run('send'); await waitFor(()=>detail()?.task.latestCommand?.kind==='message');
  for(let i=1;i<=2;i++) {
    const cmd=detail().task.latestCommand;
    f.effects.complete=i;
    assert.equal((await f.store.reconcileTaskStatus(taskId,cmd.commandId,cmd.requestId)).phase,'completed');
    await followup(f,taskId,'append',`m${i}`,true);
    await f.store.refreshTaskDetail(taskId);
  }
  f.reopenNode();
  const db=f.effects.database(), middle=detail().commands[2], {commandId,requestId}=detail().task.latestCommand;
  const ref={taskId,commandId,requestId};
  if(fault==='read') {
    const original={taskId,commandId:middle.commandId,requestId:middle.requestId};
    const before=db.prepare('SELECT total_changes() AS n').get().n;
    assert.deepEqual(await f.effects.read(original),{taskId,command:middle});
    await assert.rejects(f.effects.read({...original,requestId}));
    await assert.rejects(f.effects.read(original,{deviceId:'other'}));
    await assert.rejects(f.effects.read(original,{}, {assertAccess(){throw Error('revoked')}}));
    f.effects.view.canExecute=false;
    await assert.rejects(f.effects.read(original));
    assert.equal(db.prepare('SELECT total_changes() AS n').get().n,before);
  } else {
    if(fault==='legacy') db.exec("DELETE FROM task_records WHERE kind='commandHead'");
    else for(const [table,column] of [['task_records','id'],['task_commands','command_id']]) {
      const sql=fault==='both missing'?`DELETE FROM ${table}`:`UPDATE ${table} SET rowid=(SELECT max(rowid)+1 FROM ${table})`;
      assert.equal(db.prepare(`${sql} WHERE ${column}=?`).run(middle.commandId).changes,1);
      if(fault==='index reordered') break;
    }
    f.effects.view.taskAnchors=false;
    await assert.rejects(f.effects.status(ref));
    await f.store.refreshTaskDetail(taskId);
    assert.equal(detail().task.canReconcileStatus,false);
    f.effects.view.taskAnchors=true;
    await assert.rejects(f.effects.read(ref));
  }
  assert.equal(f.counts.status,2); assert.equal(f.counts.create,1); assert.equal(f.counts.submit,3);
});

// Insert journal-backed historical messages between two real submissions. No host calls for the synthetic prefix.
function fillHistory(db, total, latest, sessionId) {
  const journal = new TaskJournal(db);
  const { owner, data } = db.prepare("SELECT owner,data FROM task_records WHERE kind='command' AND id=?").get(latest.commandId);
  const base = JSON.parse(data);
  const context = db.prepare("SELECT data FROM task_records WHERE kind='context' AND owner=? ORDER BY rowid LIMIT 1").get(owner);
  const insert = db.prepare('INSERT INTO task_records VALUES (?,?,?,?)');
  for (let i=3;i<total;i++) {
    const contextId = `history_${i}`;
    const command = {...base.command, commandId:taskHash([base.command.taskId,'message',contextId])};
    insert.run(owner,'context',contextId,JSON.stringify({...JSON.parse(context.data),contextId}));
    insert.run(owner,'command',command.commandId,JSON.stringify({command,contextId}));
    const { receipt } = journal.begin(command);
    journal.record(command,{...receipt,phase:'completed',sessionId,sourceSeq:i,turnId:`turn_${i}`});
  }
  db.prepare('UPDATE task_records SET rowid=(SELECT max(rowid)+1 FROM task_records) WHERE id=?').run(latest.commandId);
  db.prepare('UPDATE task_commands SET rowid=(SELECT max(rowid)+1 FROM task_commands) WHERE command_id=?').run(latest.commandId);
  // This fixture synthesizes a complete ordered log. Faults are applied only after sealing it.
  let digest=taskHash([owner,base.command.taskId]);
  for(const row of db.prepare("SELECT data FROM task_records WHERE owner=? AND kind='command' ORDER BY rowid").iterate(owner)) {
    const {command,contextId}=JSON.parse(row.data);
    digest=taskHash([digest,command,contextId]);
  }
  db.prepare("UPDATE task_records SET data=? WHERE owner=? AND kind='commandHead' AND id=?")
    .run(JSON.stringify({digest}),owner,base.command.taskId);
}

for (const total of [199,200,201,500,1000,1201]) test(`bounded history ${total}`, async t => {
  const f=await setup(t,{outcome:'created',anchors:true}), id=await f.ready();
  const detail=()=>f.active().tasks.detail;
  f.effects.reply='unknown'; await f.run('send'); await waitFor(()=>detail()?.task.latestCommand?.kind==='message');
  const first=detail().task.latestCommand;
  f.effects.complete=1;
  await f.store.reconcileTaskStatus(id,first.commandId,first.requestId);
  await f.store.refreshTaskDetail(id);
  await followup(f,id,'append','m1',true);
  await f.store.refreshTaskDetail(id);
  const latest=detail().task.latestCommand;
  assert.notEqual(first.commandId,latest.commandId);
  fillHistory(f.effects.database(),total,latest,detail().task.target.sessionId);
  f.reopenNode(); f.reopenHost(); await f.taskCache.flush();
  const cache=new BotTaskSnapshotCache(f.storage); await cache.init(f.session);
  const {BotTaskDispatch}=await import('../src/store/bot-task-dispatch.ts');
  f.store.taskDispatch=new BotTaskDispatch({...f.d.host,locks:cache.dispatchLocks,persist:()=>cache.saveDispatchLocks()});
  await f.store.refreshTaskDetail(id);
  assert.equal(detail().commands.length,Math.min(total,200));
  assert.equal(detail().commandAnchors?.total,total>200?total:undefined);
  if(total>200) assert.equal(detail().commandAnchors.first.commandId,first.commandId);
  const count=f.counts.status;
  assert.equal(await f.store.reconcileTaskStatus(id,latest.commandId,first.requestId),null);
  assert.equal(queryGate(detail().task,latest).allowed,true);
  assert.equal((await f.store.reconcileTaskStatus(id,latest.commandId,latest.requestId))?.requestId,latest.requestId);
  assert.equal(f.counts.status,count+1);
  if(total>200) {
    const db=f.effects.database();
    const middle=taskHash([id,'message',`history_${Math.floor(total/2)}`]);
    const damage = [
      ["DELETE FROM task_records WHERE kind='command' AND id=?",middle],
      ["UPDATE task_commands SET receipt='{}' WHERE command_id=?",middle],
      ["UPDATE task_records SET rowid=(SELECT max(rowid)+1 FROM task_records) WHERE kind='command' AND id=?",middle],
    ];
    for (const [sql,key] of damage) {
      db.exec('SAVEPOINT fault');
      assert.equal(db.prepare(sql).run(key).changes,1);
      await f.store.refreshTaskDetail(id);
      assert.equal(detail().commandAnchors,undefined,sql);
      assert.equal(queryGate(detail().task,latest).allowed,false);
      db.exec('ROLLBACK TO fault; RELEASE fault');
    }
    f.effects.view.taskAnchors=false; await f.store.refreshTaskDetail(id);
    assert.equal(detail().commandAnchors,undefined);
    assert.equal(queryGate(detail().task,latest).allowed,false);
  }
  assert.equal(f.counts.create,1); assert.equal(f.counts.submit,2); assert.equal(f.sent().length,1);
});

for (const fault of ['duplicate','truncated','silent','interrupted','capacity','continuous']) test(`lock integrity ${fault}`, async t => {
  const f=await setup(t,{outcome:'created'});
  await f.ready();
  const key='bot.dispatch.locks.v1';
  const save=f.storage.set.bind(f.storage);
  if (fault==='capacity') for(let i=0;i<4096;i++) f.taskCache.dispatchLocks.set(taskHash(i),'pending');
  if (fault==='continuous') f.storage.set=async()=>{throw Error('ENOSPC')};
  if (fault==='silent') f.storage.set=async(k,v)=>k===key ? undefined : save(k,v);
  await f.run('send'); await f.taskCache.flush();
  if (['capacity','continuous','silent'].includes(fault)) {
    assert.equal(f.counts.delivery,0);
    assert.equal(f.taskCache.dispatchLocks.get('failed'),'1');
  } else {
    await waitFor(()=>f.active().tasks.detail?.task.latestCommand?.kind==='message');
    await f.taskCache.flush();
    const raw=await f.storage.get(key);
    const pairs=JSON.parse(raw);
    if (fault==='duplicate') await save(key,JSON.stringify([...pairs,pairs[0]]));
    if (fault==='truncated') await save(key,JSON.stringify(pairs.slice(1)));
    if (fault==='interrupted') await save('bot.dispatch.locks.guard.v1','writing');
    const cache=new BotTaskSnapshotCache(f.storage); await cache.init(f.session);
    assert.equal(cache.dispatchLocks.get('failed'),'1');
    assert.equal(f.counts.delivery,2);
  }
});

for (const reason of ['historical','contradiction','missing']) test(`immutable conflict review ${reason}`,async t => {
  const f=await setup(t,{outcome:'created'}), id=await f.ready();
  await f.run('send'); await waitFor(()=>f.active().tasks.detail?.task.latestCommand?.kind==='message');
  const context=f.store.taskDispatchContext(), intent=f.d.intent(context,id);
  const locks=f.taskCache.dispatchLocks;
  locks.set(intent,'conflict');
  if (reason==='contradiction') locks.set(`${intent}/session`,taskHash('different'));
  if (reason==='missing') locks.delete(`${intent}/messageRequest`);
  await f.taskCache.saveDispatchLocks();
  f.reopenNode(); await f.store.refreshTaskDetail(id); await f.taskCache.flush();
  const detail=f.active().tasks.detail, latest=detail.task.latestCommand;
  assert.match(detail.reconcileMessage,reason==='historical'?/历史误判/:reason==='missing'?/证据不足/:/证据冲突/);
  assert.equal(queryGate(detail.task,latest).allowed,false);
  assert.equal(await f.store.reconcileTaskStatus(id,latest.commandId,latest.requestId),null);
  const cache=new BotTaskSnapshotCache(f.storage); await cache.init(f.session);
  assert.equal(cache.dispatchLocks.get(intent),'conflict');
  assert.ok(cache.dispatchLocks.has(`${intent}/review`));
  assert.equal(f.counts.status,0); assert.equal(f.sent().length,1);
  assert.equal(f.d.available(context,'m0'),false);
});

for (const mode of ['reflected-cap','legacy','budget']) test(`history fallback ${mode}`,async t=>{
  const f=await setup(t,{outcome:'created',anchors:mode==='budget'}), id=await f.ready();
  await f.run('send'); await waitFor(()=>f.active().tasks.detail?.task.latestCommand?.kind==='message');
  const d=()=>f.active().tasks.detail;
  const first=d().task.latestCommand;
  f.effects.complete=1;
  await f.store.reconcileTaskStatus(id,first.commandId,first.requestId);
  await f.store.refreshTaskDetail(id);
  await followup(f,id,'append','m1',true); await f.store.refreshTaskDetail(id);
  const latest=d().task.latestCommand;
  const db=f.effects.database();
  fillHistory(db,201,latest,d().task.target.sessionId);
  f.effects.view.taskAnchors=true;
  if (mode==='budget') {
    db.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<8193)
      INSERT INTO task_records SELECT (SELECT owner FROM task_records WHERE kind='command' LIMIT 1),'context','over_'||i,'{}' FROM n`);
  } else if(mode==='reflected-cap') {
    const ctx=f.store.taskDispatchContext();
    ctx.negotiatedCaps=[...ctx.negotiatedCaps,BOT_CAP_TASK_ANCHORS];
    assert.equal(ctx.taskAnchors,undefined);
  }
  const count=f.counts.status;
  await f.store.refreshTaskDetail(id);
  if (mode==='budget') {
    assert.equal(d().commandAnchors.total,201);
    assert.equal((await f.store.reconcileTaskStatus(id,latest.commandId,latest.requestId)).requestId,latest.requestId);
    assert.equal(f.counts.status,count+1); assert.equal(f.sent().length,1);
    return;
  }
  assert.ok(d().error);
  assert.equal(d().commandAnchors,undefined);
  assert.equal(await f.store.reconcileTaskStatus(id,latest.commandId,latest.requestId),null);
  assert.equal(f.counts.status,count); assert.equal(f.sent().length,1);
});

test('legacy lock upgrade and old writer after rollback retain freeze',async t=>{
  const f=await setup(t,{outcome:'created'}), id=await f.ready();
  await f.run('send'); await waitFor(()=>f.active().tasks.detail?.task.latestCommand?.kind==='message');
  await f.taskCache.flush();
  const key='bot.dispatch.locks.v1',guard='bot.dispatch.locks.guard.v1';
  await f.storage.delete(guard);
  const cache=new BotTaskSnapshotCache(f.storage); await cache.init(f.session);
  assert.deepEqual(cache.dispatchLocks,f.taskCache.dispatchLocks);
  await cache.saveDispatchLocks();
  const old=new Map(JSON.parse(await f.storage.get(key)));
  const intent=f.d.intent(f.store.taskDispatchContext(),id);
  assert.equal(old.get(intent),'pending');
  old.set(intent,'conflict'); await f.storage.set(key,JSON.stringify([...old]));
  const reopened=new BotTaskSnapshotCache(f.storage); await reopened.init(f.session);
  assert.equal(reopened.dispatchLocks.get('failed'),'1');
  assert.equal(f.sent().length,1);
});

for(const fault of ['suffix','orphan-pin','orphan-intent','only-pending']) test(`legacy lock corruption ${fault}`,async t=>{
  const f=await setup(t,{outcome:'created'}),id=await f.ready();
  await f.run('send'); await waitFor(()=>f.active().tasks.detail?.task.latestCommand?.kind==='message');
  await f.taskCache.flush();
  const context=f.store.taskDispatchContext(),intent=f.d.intent(context,id);
  const pairs=[...f.taskCache.dispatchLocks];
  if(fault==='suffix') pairs.push([`${intent}/commanD`,taskHash(0)]);
  if(fault==='orphan-pin') pairs.push([`${taskHash(0)}/command`,taskHash(1)]);
  if(fault==='orphan-intent') pairs.push([taskHash(0),'pending']);
  if(fault==='only-pending') pairs.splice(0,pairs.length,[intent,'pending']);
  await f.storage.delete('bot.dispatch.locks.guard.v1');
  await f.storage.set('bot.dispatch.locks.v1',JSON.stringify(pairs));
  const cache=new BotTaskSnapshotCache(f.storage); await cache.init(f.session);
  const {BotTaskDispatch}=await import('../src/store/bot-task-dispatch.ts');
  const dispatch=new BotTaskDispatch({...f.d.host,locks:cache.dispatchLocks});
  const cmd=f.active().tasks.detail.task.latestCommand;
  assert.equal(dispatch.canQueryMessage(context,id,cmd.commandId,cmd.requestId),false);
  assert.equal(dispatch.available(context,'m0'),false);
  assert.equal(cache.dispatchLocks.get('failed'),'1');
});

for(const mode of ['matched','conflict','wrong-request','legacy','revoked','unknown','accepted']) test(`owner conflict audit ${mode}`,async t=>{
  const f=await setup(t,{outcome:'created',anchors:mode!=='legacy'}), id=await f.ready();
  if(mode==='unknown') f.effects.reply='unknown';
  await f.run('send'); await waitFor(()=>f.active().tasks.detail?.task.latestCommand?.kind==='message');
  const context=f.store.taskDispatchContext(),intent=f.d.intent(context,id);
  if(mode==='matched'||mode==='conflict') {
    const cmd=f.active().tasks.detail.task.latestCommand;
    f.effects.complete=1;
    assert.equal((await f.store.reconcileTaskStatus(id,cmd.commandId,cmd.requestId)).phase,'completed');
    if(mode==='conflict') f.taskCache.dispatchLocks.set(`${intent}/session`,taskHash('different'));
  }
  const status=f.counts.status;
  f.taskCache.dispatchLocks.set(intent,'conflict'); await f.taskCache.saveDispatchLocks();
  await f.store.refreshTaskDetail(id);
  if(mode==='legacy') context.negotiatedCaps=[...context.negotiatedCaps,BOT_CAP_TASK_COMMAND_READ,BOT_CAP_TASK_ANCHORS];
  if(mode==='revoked') f.effects.view.canExecute=false;
  if(mode==='wrong-request') f.effects.filter=(m,v)=>m==='bot/task/command/get'?{...v,command:{...v.command,requestId:'foreign'}}:v;
  const active=()=>f.active().tasks.detail;
  assert.equal(!!active().canReviewConflict,mode!=='legacy');
  await Promise.all([f.store.reviewTaskConflict(id),f.store.reviewTaskConflict(id)]);
  await f.taskCache.flush();
  const cache=new BotTaskSnapshotCache(f.storage); await cache.init(f.session);
  const audit=[...cache.dispatchLocks.keys()].filter(k=>k.startsWith(`${intent}/audit/`));
  assert.equal(audit.length,mode==='legacy'?0:1);
  if(audit.length) assert.ok(audit[0].endsWith(['matched','conflict'].includes(mode)?`/${mode}`:'/unknown'));
  assert.equal(cache.dispatchLocks.get(intent),'conflict');
  assert.equal(f.effects.reads?.length??0,mode==='legacy'?0:['wrong-request','revoked'].includes(mode)?1:2);
  assert.equal(f.counts.status,status); assert.equal(f.counts.create,1); assert.equal(f.counts.submit,1);
  assert.equal(active().task.canReconcileStatus,false); assert.equal(f.d.available(context,'m0'),false);
});

test('lock capacity beyond 4096 survives restart and stale writers cannot erase it',async t=>{
  const f=await setup(t),cache=f.taskCache,stale=new BotTaskSnapshotCache(f.storage);
  await stale.init(f.session);
  for(let i=0;i<2100;i++) {
    const intent=taskHash(['intent',i]);
    cache.dispatchLocks.set(taskHash(i),intent);cache.dispatchLocks.set(intent,'conflict');
  }
  await cache.saveDispatchLocks();
  await assert.rejects(stale.saveDispatchLocks());await stale.flush();
  const reopened=new BotTaskSnapshotCache(f.storage);await reopened.init(f.session);
  assert.deepEqual(reopened.dispatchLocks,cache.dispatchLocks);
});


test('lock writers with distinct wrappers over one backend serialize before comparing',async t=>{
  const f=await setup(t);
  const firstDone=Promise.withResolvers();
  const writers=await Promise.all([0,1].map(async i=>{
    const wrapped={commitDispatchLocks:f.storage.commitDispatchLocks,get:k=>f.storage.get(k),set:async(k,v)=>{
      if(i===1 && k==='bot.dispatch.locks.guard.v1') await firstDone.promise;
      return f.storage.set(k,v);
    },delete:k=>f.storage.delete(k)};
    const cache=new BotTaskSnapshotCache(wrapped);await cache.init(f.session);
    const intent=taskHash(['intent',i]);
    cache.dispatchLocks.set(taskHash(i),intent);cache.dispatchLocks.set(intent,'conflict');
    return cache;
  }));
  const results=await Promise.allSettled([writers[0].saveDispatchLocks().finally(firstDone.resolve),writers[1].saveDispatchLocks()]);
  assert.deepEqual(results.map(r=>r.status),['fulfilled','rejected']);
  const reopened=new BotTaskSnapshotCache(f.storage);await reopened.init(f.session);
  assert.deepEqual(reopened.dispatchLocks,writers[0].dispatchLocks);
});


test('lease revoked during lock prewrite blocks send and retains intent',async t=>{
  const f=await setup(t),id=await f.ready(),context=f.store.taskDispatchContext();
  const save=f.storage.set.bind(f.storage);
  f.storage.set=async(k,v)=>{
    await save(k,v);
    if(k==='bot.dispatch.locks.v1') context.leaseExpiresAt=0;
  };
  await f.run('send');await f.taskCache.flush();
  const cache=new BotTaskSnapshotCache(f.storage);await cache.init(f.session);
  assert.equal(cache.dispatchLocks.get(f.d.intent(context,id)),'pending');
  assert.equal(f.counts.delivery,0);assert.equal(f.counts.create,0);assert.equal(f.counts.submit,0);
});

test('old refusal without command head never authorizes reuse or status',async t=>{
  const f=await setup(t,{anchors:true}),id=await f.ready();
  await f.run('send');await waitFor(()=>f.active().tasks.detail?.task.latestCommand?.bindRefusal);
  const cmd=f.active().tasks.detail.task.latestCommand;
  f.effects.database().exec("DELETE FROM task_records WHERE kind='commandHead'");
  await f.store.refreshTasks();await f.store.refreshTaskDetail(id);
  assert.equal(f.active().tasks.detail.task.latestCommand.bindRefusal,undefined);
  assert.equal(f.d.available(f.store.taskDispatchContext(),'m0'),false);
  await assert.rejects(f.effects.status({taskId:id,commandId:cmd.commandId,requestId:cmd.requestId}));
  assert.equal(f.counts.status,0);assert.equal(f.counts.create,0);assert.equal(f.counts.submit,0);
});

test('same-millisecond manual reviews append separate audit records',async t=>{
  const f=await setup(t,{outcome:'created',anchors:true}), id=await f.ready();
  await f.run('send');await waitFor(()=>f.active().tasks.detail?.task.latestCommand?.kind==='message');
  const context=f.store.taskDispatchContext(),intent=f.d.intent(context,id);
  f.taskCache.dispatchLocks.set(intent,'conflict');await f.taskCache.saveDispatchLocks();
  await f.store.refreshTaskDetail(id);
  const at=Date.now();f.d.host.now=()=>at;
  await f.store.reviewTaskConflict(id);await f.store.reviewTaskConflict(id);await f.taskCache.flush();
  const cache=new BotTaskSnapshotCache(f.storage);await cache.init(f.session);
  assert.equal([...cache.dispatchLocks.keys()].filter(k=>k.startsWith(`${intent}/audit/${at}/`)).length,2);
  assert.equal(cache.dispatchLocks.get(intent),'conflict');assert.equal(f.counts.status,0);
});


test('owner audits original bind alone without reactivating a refused source',async t=>{
  const f=await setup(t,{anchors:true}),id=await f.ready();
  await f.run('send');await waitFor(()=>f.active().tasks.detail?.task.latestCommand?.bindRefusal);
  const ctx=f.store.taskDispatchContext(),intent=f.d.intent(ctx,id);
  f.taskCache.dispatchLocks.set(intent,'conflict');await f.taskCache.saveDispatchLocks();
  await f.store.refreshTaskDetail(id);
  await f.store.reviewTaskConflict(id);await f.taskCache.flush();
  assert.equal(f.effects.reads?.length,1);
  assert.equal(f.d.available(ctx,'m0'),false);assert.equal(f.taskCache.dispatchLocks.get(intent),'conflict');
  assert.equal(f.counts.create,0);assert.equal(f.counts.submit,0);assert.equal(f.counts.status,0);
});

test('full valid lock table blocks new delivery without evicting a single pair',async t=>{
  const f=await setup(t);await f.ready();
  for(let i=0;i<4096;i++) {
    const intent=taskHash(['intent',i]);
    f.taskCache.dispatchLocks.set(taskHash(i),intent);f.taskCache.dispatchLocks.set(intent,'conflict');
  }
  await f.taskCache.saveDispatchLocks();
  const before=await f.storage.get('bot.dispatch.locks.v1');
  await f.run('send'); await f.taskCache.flush();
  assert.equal(f.counts.delivery,0);assert.equal(f.counts.create,0);assert.equal(f.counts.submit,0);
  assert.equal(await f.storage.get('bot.dispatch.locks.v1'),before);
  const cache=new BotTaskSnapshotCache(f.storage);await cache.init(f.session);
  assert.deepEqual(cache.dispatchLocks,f.taskCache.dispatchLocks);
});
