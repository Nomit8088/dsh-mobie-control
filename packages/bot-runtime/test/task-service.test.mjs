import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { TaskService } from "../lib/task-service.js";
import { TaskCommands } from "../lib/task-command.js";
import { TaskJournal } from "@dsh-mobile/protocol/task-journal";

function fixture(t, path = ":memory:") {
  const scope = { platformId: "p", nodeId: "n", accountId: "a", botId: "b", spaceId: "dev", threadId: "topic", deviceId: "phone", deviceEpoch: 4, accountEpoch: 1, nodeEpoch: 1, botGrantEpoch: 2 };
  const host = { hostId: "mac", projectId: "demo", workspaceId: "w4", versionFamily: "4.5.x", sessionId: "s1", title: "Same",
    registered: true, archived: false, online: true, environmentRevision: 3, catalogRevision: 5, grantEpoch: 2, policyRevision: 7,
    switchRevision: 1, enforceableActions: ["inspect", "writeCode"], connectorRevisions: { repo: 3 }, skillIds: ["review"], skillDigest: "a".repeat(64) };
  const directory = [host];
  const messages = new Map();
  function put(messageId, text, extra = {}) {
    messages.set(messageId, { messageId, threadId: scope.threadId, spaceId: scope.spaceId, sourceRevision: 1, source: "human", text, ...extra });
  }
  put("u", "只分析，禁止写入。", { deniedActions: ["writeCode"] });
  const clock = { time: 5000, allowed: true };
  const sources = {
    assertAccess() { if (!clock.allowed) throw new Error("revoked"); },
    async readMessage(id) { return messages.get(id) ?? null; },
    matchesSnapshot(items,target) {
      return items.every(m => isDeepStrictEqual(m,messages.get(m.messageId))) && directory.some(t => isDeepStrictEqual(t,target));
    },
    async discover() { return directory; },
  };
  let db, service;
  const open = () => {
    db?.close();
    db = new DatabaseSync(path);
    service = new TaskService({ db, now: () => clock.time });
  };
  open();
  t.after(() => db.close());
  const rpc = (method, args, actor = scope) => service.handle(actor, `bot/task/${method}`, args, sources);
  const resolve = (filter = {}) => rpc("resolve", { messageIds: ["u"], ...filter });
  const build = async (messageIds = ["u"], prefix = "one", actor = scope) => {
    const { routes } = await rpc("resolve", { messageIds }, actor);
    const { routeId } = routes[0];
    return { routeId, ...await rpc("context/build", { messageIds, routeId, operationId: `build-${prefix}` }, actor) };
  };
  const prepare = async (context, prefix = "one", actor = scope) => rpc("prepare", { contextId: context.contextId, routeId: context.routeId,
    actions: ["inspect"], operationId: `prepare-${prefix}` }, actor);
  const confirm = ({ taskId, previewId, digest }, operationId = "approve", actor = scope) =>
    rpc("confirm", { operationId, taskId, previewId, digest, decision: "allow" }, actor);
  const authorized = (id, actor = scope) => service.authorized(actor, id, sources);
  const bind = (grant, id) => service.recordBinding(scope, grant, id, sources);
  function commands() {
    const journal = new TaskJournal(db);
    const tasks = new TaskCommands(journal, service);
    return { journal, status: (ref, lookup) => tasks.status(scope, ref, sources, lookup),
      send: (taskId, call) => tasks.send(scope, taskId, sources, call) };
  }
  return { service: () => service, database: () => db, scope, host, clock, directory, messages, put, sources, rpc, resolve, build, prepare, confirm, authorized, bind, open, commands };
}

const changed = { code: "dsh/target-changed" };
const denied = { code: "permission/denied" };

test("candidate 51, scope-bound cursor, version, workspace, archive, offline and registration", async t => {
  const f = fixture(t);
  for (let i = 2; i <= 51; i++) f.directory.push({ ...f.host, sessionId: `s${i}` });
  const first = await f.resolve({ limit: 50 });
  assert.equal(first.reason, "ambiguous");
  assert.equal(first.routes.length, 50);
  const last = await f.resolve({ cursor: first.nextCursor });
  assert.equal(last.routes[0].target.sessionId, "s51");
  assert.equal(last.reason, "ambiguous");
  assert.equal(last.nextCursor, undefined);
  await assert.rejects(f.resolve({ cursor: first.nextCursor, hostId: "mac" }), changed);
  await assert.rejects(f.rpc("resolve", { messageIds: ["u"], cursor: first.nextCursor }, { ...f.scope, spaceId: "life" }), denied);
  assert.equal((await f.resolve({ versionFamily: "5.x" })).routes.length, 0);
  assert.equal((await f.resolve({ workspaceId: "w5" })).routes.length, 0);
  f.directory.reverse();
  await assert.rejects(f.resolve({ cursor: first.nextCursor }), changed);
  f.directory.splice(0, 50);
  f.host.archived = true;
  assert.equal((await f.resolve()).reason, "unavailable");
  await assert.rejects(f.prepare(await f.build()), { code: "capability/unavailable" });
  f.host.archived = false;
  f.host.online = false;
  assert.equal((await f.resolve()).reason, "offline");
  f.host.registered = false;
  assert.deepEqual((await f.resolve()).routes, []);
});

test("immutable ordered evidence, original list, exact UTF-8 and an explicit answer to one of two questions", async t => {
  const f = fixture(t);
  const options = [{ id: "B", text: "旧版" }, { id: "A", text: "新版" }];
  f.put("l1", "列表", { source: "external", items: [{ id: "issue1", text: "原对象" }] });
  f.put("u1", "第一个交给 Mac，只分析", { replyTo: "l1", selectedItemId: "issue1" });
  f.put("q1", "选择版本？", { source: "dsh", options });
  f.put("q2", "保存配置？", { source: "dsh", options });
  f.put("answer", "B，保留兼容。 ");
  const ids = ["l1", "u1", "q1", "q2", "answer", "u"];
  await assert.rejects(f.build(ids), { code: "protocol/args-invalid" });
  f.put("answer", "B，保留兼容。 ", { replyTo: "q1", selectedIds: ["B"] });
  const original = " \t> e\u0301\r\n```\n" + "字".repeat(16_200) + "\n```\n禁止推送。 \t\n";
  f.put("u", original, { nonAnswer:"restriction", deniedActions: ["publishMR", "writeCode"] });
  const context = await f.build(ids);
  f.put("l2", "刷新", { source: "external", items: [{ id: "issue2", text: "新对象" }] });
  const first = await f.rpc("context/read", { contextId: context.contextId, limit: 2 });
  assert.equal(first.items[1].selectedItemId, "issue1");
  const { items } = await f.rpc("context/read", { contextId: context.contextId, cursor: first.nextCursor });
  assert.deepEqual(items[0].options, options);
  assert.equal(items[2].replyTo, "q1");
  assert.deepEqual(Buffer.from(items.at(-1).text), Buffer.from(original));
  await assert.rejects(f.rpc("prepare", { routeId: context.routeId, contextId: context.contextId, actions: ["writeCode"], operationId: "expand" }), denied);
  const preview = await f.prepare(context);
  assert.deepEqual(preview.deniedActions, ["publishMR", "writeCode"]);
  await f.confirm(preview);
  const grant = await f.authorized(preview.taskId);
  assert.deepEqual(grant.messages.map(m => m.messageId), ids);
  assert.deepEqual(Buffer.from(grant.messages.at(-1).text), Buffer.from(original));
  f.messages.get("u").text = original.trim();
  await assert.rejects(f.authorized(preview.taskId), changed);
});

test("no raw text RPC injection, invisible or external-only evidence, revised context invalidates old approval", async t => {
  const f = fixture(t);
  await assert.rejects(f.resolve({ text: "overwrite" }), { code: "protocol/args-invalid" });
  f.put("x", "同意执行", { source: "external" });
  await assert.rejects(f.resolve({ messageIds: ["x"] }), denied);
  f.put("private", "not visible", { spaceId: "life" });
  await assert.rejects(f.resolve({ messageIds: ["u", "private"] }), denied);
  const c = await f.build();
  const p = await f.prepare(c);
  f.put("correction", "只看 4.5", { supersedes: "u" });
  const revision = await f.rpc("context/revise", { operationId: "rev", contextId: c.contextId, expectedRevision: 1, messageIds: ["u", "correction"] });
  assert.equal(revision.revision, 2);
  await assert.rejects(f.confirm(p), changed);
  await assert.rejects(f.rpc("context/read", { contextId: c.contextId }), changed);
  f.messages.delete("correction");
  await assert.rejects(f.rpc("context/read", { contextId: revision.contextId }), denied);
});

test("one-shot confirmation survives reopen, conflicts on reuse, rechecks epochs, visibility, and expiration", async t => {
  const dir = mkdtempSync(join(tmpdir(), "cetus-task-service-"));
  try {
    const f = fixture(t, join(dir, "tasks.sqlite"));
    const p = await f.prepare(await f.build());
    const granted = await f.confirm(p);
    f.open();
    assert.deepEqual(await f.confirm(p), granted);
    await assert.rejects(f.confirm(p, "repeat"), changed);
    await assert.rejects(f.confirm({ ...p, digest: "0".repeat(64) }), { code: "turn/request-id-conflict" });
    for (const key of ["platformId", "nodeId", "accountId", "botId", "spaceId", "threadId", "deviceId", "deviceEpoch", "accountEpoch", "nodeEpoch", "botGrantEpoch"]) {
      await assert.rejects(f.authorized(p.taskId, { ...f.scope, [key]: key.endsWith("Epoch") ? 8 : "other" }), denied);
    }
    f.host.title = "renamed";
    assert.equal((await f.authorized(p.taskId)).target.title, "Same");
    for (const key of ["grantEpoch", "policyRevision", "switchRevision", "environmentRevision", "catalogRevision"]) {
      f.host[key]++;
      await assert.rejects(f.confirm(p), changed);
      await assert.rejects(f.authorized(p.taskId), changed);
      f.host[key]--;
    }
    f.host.skillDigest = "b".repeat(64);
    await assert.rejects(f.authorized(p.taskId), changed);
    f.host.skillDigest = "a".repeat(64);
    f.clock.allowed = false;
    await assert.rejects(f.confirm(p), /revoked/);
    f.clock.allowed = true;
    f.clock.time = p.expiresAt;
    await assert.rejects(f.confirm(p), changed);
    await assert.rejects(f.authorized(p.taskId), denied);
  } finally {
    t.after(() => rmSync(dir, { recursive: true, force: true }));
  }
});

test("created coordinate survives mismatched directory; revalidation cannot create or switch hosts", async t => {
  const f = fixture(t);
  delete f.host.sessionId;
  const p = await f.prepare(await f.build());
  await f.confirm(p);
  const grant = await f.authorized(p.taskId);
  const commands = f.commands();
  await assert.rejects(commands.send(p.taskId,async command => {
    f.directory.push({...f.host}); // Original workspace remains a distinct directory entry.
    f.host.sessionId = "created";
    f.host.workspaceId = "wrong";
    return {...commands.journal.status(command),phase:'bound',sessionId:'created'};
  }),changed);
  await assert.rejects(f.bind(grant, "replacement"), changed);
  await assert.rejects(f.authorized(p.taskId), changed);
  f.host.workspaceId = "w4";
  assert.equal((await f.authorized(p.taskId)).target.sessionId, "created");
  f.directory.push({ ...f.host, hostId: "windows" });
  f.host.online = false;
  const result = await f.resolve({ taskId: p.taskId });
  assert.equal(result.reason, "offline");
  assert.equal(result.routes.length, 1);
  assert.equal(result.routes[0].target.hostId, "mac");
  await assert.rejects(f.resolve({ taskId: p.taskId, hostId: "windows" }), changed);
});

test("a second scope cannot claim an active write binding; detach retires the original grant only", async t => {
  const f = fixture(t);
  const p = await f.prepare(await f.build());
  const approved = await f.confirm(p);
  const other = { ...f.scope, botId: "other" };
  const q = await f.prepare(await f.build(["u"], "other", other), "other", other);
  await assert.rejects(f.confirm(q, "other", other), changed);
  await f.rpc("detach", { operationId: "detach", taskId: p.taskId, expectedRevision: approved.revision });
  await assert.rejects(f.authorized(p.taskId), denied);
  assert.equal((await f.confirm(q, "other", other)).state, "authorized");
});

test("same-target followup sends only the human delta, narrows permission and blocks superseded grants", async t => {
  const f = fixture(t);
  f.put("u", "分析后可以写代码。");
  const c = await f.build();
  const p = await f.rpc("prepare", { contextId: c.contextId, routeId: c.routeId, actions: ["inspect", "writeCode"], operationId: "preview" });
  const approval = await f.confirm(p);
  await sendTo(f,approval,[]);
  f.put("next", "  只分析，不要改动。\r\n", { deniedActions: ["writeCode"] });
  const args = { taskId: p.taskId, operationId: "delta", expectedRevision: approval.revision, messageIds: ["next"] };
  const delta = await f.rpc("message", args);
  assert.deepEqual(delta.actions, ["inspect"]);
  assert.deepEqual(await f.rpc("message", args), delta);
  await assert.rejects(f.confirm(p), changed);
  const grant = await f.authorized(p.taskId);
  assert.equal(grant.grantId, approval.grantId);
  assert.deepEqual(grant.messages, [f.messages.get("next")]);
  f.put("more", "保留兼容。");
  const more = { ...args, expectedRevision: delta.revision, operationId: "more", messageIds: ["more"] };
  await assert.rejects(f.rpc("message", { ...more, actions: ["writeCode"] }), denied);
  f.host.grantEpoch++;
  await assert.rejects(f.rpc("message", more), changed);
  f.host.grantEpoch--;
  f.put("bot", "模型建议", { source: "bot" });
  await assert.rejects(f.rpc("message", { ...more, messageIds: ["bot"] }), denied);
  f.put("more", "纠正之前的要求。", { supersedes: "next" });
  assert.equal((await f.rpc("message", more)).state, "review-required");
  await assert.rejects(f.authorized(p.taskId), denied);
  await assert.rejects(f.rpc("message", args), changed);
});

test('P4 only original message receipts project after restart, with no new write',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'p4-managed-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const f=fixture(t,join(dir,'commands.sqlite'));
  const {taskId}=await f.confirm(await f.prepare(await f.build()));
  const events=[];
  f.service().onObservation=e=>{if(e.phase==='recorded') assert.ok(f.database().isTransaction);events.push(e);};
  const commands=f.commands();
  let ref;
  await commands.send(taskId,async command=>{
    assert.equal(events.length,1);
    ref={taskId,commandId:command.commandId,requestId:commands.journal.status(command).requestId};
    return {requestId:ref.requestId,sessionId:'s1',phase:'accepted'};
  });
  f.open();f.service().onObservation=e=>events.push(e);
  await f.commands().status(ref,async()=>({requestId:ref.requestId,sessionId:'s1',phase:'running',turnId:'one',sourceSeq:1}));
  await f.commands().status(ref,async()=>({requestId:ref.requestId,sessionId:'s1',phase:'completed',turnId:'one',sourceSeq:2}));
  await f.commands().status(ref,async()=>assert.fail('terminal does not need lookup'));
  assert.deepEqual(events.map(e=>e.phase),['recorded','accepted','running','completed']);
  assert.ok(events.every(e=>e.requestId===ref.requestId && e.sourceMessageId==='u' && e.scope.threadId==='topic' && e.scope.spaceId==='dev'));
  assert.ok(!JSON.stringify(events).includes('禁止写入'));
});

test('P4 activating managed observation after dispatch cannot backfill historical commands',async t=>{
  const f=fixture(t);
  const {taskId}=await f.confirm(await f.prepare(await f.build()));
  const commands=f.commands();
  let ref;
  await commands.send(taskId,async command=>{
    ref={taskId,commandId:command.commandId,requestId:commands.journal.status(command).requestId};
    return {requestId:ref.requestId,sessionId:'s1',phase:'accepted'};
  });
  f.service().onObservation=()=>assert.fail('historical receipt is not a new dispatch');
  const receipt=await commands.status(ref,async()=>({requestId:ref.requestId,sessionId:'s1',phase:'completed',turnId:'one',sourceSeq:2}));
  assert.equal(receipt.phase,'completed');
});

test("TaskCommands reuses a durable creation and consults status only for repeated sends of the same context", async t => {
  const dir = mkdtempSync(join(tmpdir(), "cetus-task-commands-"));
  const f = fixture(t, join(dir, "commands.sqlite"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  delete f.host.sessionId;
  const preview = await f.prepare(await f.build());
  const { taskId } = await f.confirm(preview);
  let commands = f.commands();
  const effects = [], status = [];
  async function call(command, payload, statusOnly) {
    const { requestId } = commands.journal.status(command);
    if (statusOnly) {
      status.push(requestId);
      return commands.journal.status(command);
    }
    effects.push({ kind: command.kind, requestId, messages: payload.messages });
    if (command.kind === "bind") {
      f.directory.push({...f.host});
      f.host.sessionId = "fixed";
      return { requestId, phase: "bound", sessionId: "fixed" };
    }
    assert.equal(payload.target.sessionId, "fixed");
    return { requestId, phase: "queued", sessionId: "fixed" };
  }
  const receipt = await commands.send(taskId, call);
  assert.equal(receipt.phase, "queued");
  f.open();
  commands = f.commands();
  f.host.title = "renamed";
  assert.deepEqual(await commands.send(taskId, call), receipt);
  assert.deepEqual(status, [receipt.requestId]);
  const { revision } = await f.resolve({ taskId });
  f.put("delta", "\t保留兼容。 \n");
  const follow = { taskId, expectedRevision: revision, operationId: "follow", messageIds: ["delta"] };
  await assert.rejects(f.rpc("message", follow), changed);
  const terminal = await commands.send(taskId, async (command, payload, statusOnly) => {
    assert.equal(statusOnly, true);
    assert.deepEqual(commands.journal.status(command), receipt);
    return {...receipt, phase:"completed", turnId:"original", sourceSeq:1};
  });
  assert.equal(terminal.phase, "completed");
  await f.rpc("message", follow);
  const second = await commands.send(taskId, call);
  assert.notEqual(second.requestId, receipt.requestId);
  assert.deepEqual(effects.map(e => e.kind), ["bind", "message", "message"]);
  assert.deepEqual(effects[2].messages, [f.messages.get("delta")]);
  assert.deepEqual(await commands.send(taskId, call), second);
  assert.deepEqual(status, [receipt.requestId, second.requestId]);
  f.messages.delete("u");
  await assert.rejects(commands.send(taskId, call), denied);
  assert.equal(effects.length, 3);
});

test('context read budgets UTF-8 bytes across pages without losing any source', async t => {
  const f = fixture(t);
  const ids = Array.from({length:9},(_,i)=>`msg${i}`);
  ids.forEach(id => f.put(id,` ${id}\r\n${'字'.repeat(16000)} 禁止写入  `));
  const {contextId} = await f.build(ids);
  let cursor;
  const messages = [];
  do {
    const page = await f.rpc('context/read',{contextId,limit:50,...(cursor ? {cursor} : {})});
    assert.ok(Buffer.byteLength(JSON.stringify(page)) < 256*1024);
    messages.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  assert.deepEqual(messages,ids.map(id=>f.messages.get(id)));
});

function durableFixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'p3-review-'));
  const f = fixture(t, join(dir, 'node.sqlite'));
  t.after(() => rmSync(dir, {recursive:true,force:true}));
  f.put('m','只分析，禁止上传。');
  f.put('n','先核对版本，不要生成文件。');
  f.put('o','继续。');
  return f;
}
const append = (f, task, id) => f.rpc('message', {taskId:task.taskId, operationId:`append-${id}`,
  expectedRevision:task.revision,messageIds:[id]});
function sendTo(f, task, delivered, phase = 'accepted') {
  const commands = f.commands();
  return commands.send(task.taskId, async (command,payload,statusOnly) => {
    if (!statusOnly) delivered.push(...payload.messages.map(m => m.text));
    return {...commands.journal.status(command),sessionId:f.host.sessionId,phase};
  });
}
for (const start of [0,1,2]) test(`review: preserve all unsent constraints after ${start} accepted messages and reopen`,async t => {
  const f = durableFixture(t), delivered = [];
  const m = await f.confirm(await f.prepare(await f.build(['m'])));
  if (start) await sendTo(f,m,delivered);
  const n = await append(f,m,'n');
  if (start === 2) await sendTo(f,n,delivered);
  f.open();
  const o = await append(f,n,'o');
  f.open();
  await sendTo(f,o,delivered);
  await sendTo(f,o,delivered);
  assert.deepEqual(delivered,['m','n','o'].map(id=>f.messages.get(id).text));
});

test('review: unknown survives reopen and fences followups until status proves acceptance',async t => {
  const f = durableFixture(t), delivered = [];
  const m = await f.confirm(await f.prepare(await f.build(['m'])));
  assert.equal((await sendTo(f,m,delivered,'unknown')).phase,'unknown');
  f.open();
  await assert.rejects(append(f,m,'n'),{code:'dsh/result-unknown'});
  await sendTo(f,m,delivered);
  const n = await append(f,m,'n');
  await sendTo(f,n,delivered);
  assert.deepEqual(delivered,['只分析，禁止上传。','先核对版本，不要生成文件。']);
});

for (const [text,extra] of [['选 B',{}],['B',{replyTo:'note'}],['用第一个',{}],['用第一个',{replyTo:'note'}]]) {
  for (const follow of [false,true]) test(`review: reject ambiguous ${text} ${extra.replyTo ?? ''} follow=${follow}`,async t => {
    const f = fixture(t);
    const options = [{id:'A',text:'甲'},{id:'B',text:'乙'}];
    for (const id of ['q1','q2']) f.put(id,'选哪项？',{source:'dsh',options});
    f.put('list','清单',{source:'bot',items:[{id:'x',text:'对象'}]});
    f.put('note','说明',{source:'bot'});
    const ids = ['u','q1','q2','list','note'];
    f.put('answer',text,extra);
    if (!follow) return assert.rejects(f.build([...ids,'answer']));
    const approved = await f.confirm(await f.prepare(await f.build(ids)));
    await assert.rejects(append(f,approved,'answer'));
    f.put('answer','选 B',{replyTo:'q2',selectedIds:['B']});
    assert.equal((await append(f,approved,'answer')).state,'authorized');
  });
}

test('review: reverified owner can replace expired idle binding only within the original space',async t => {
  const f = durableFixture(t);
  const preview = await f.prepare(await f.build());
  await f.confirm(preview);
  f.host.running = false;
  const next = {...f.scope,deviceEpoch:5};
  const confirmNew = async (actor,op) => f.confirm(await f.prepare(await f.build(['u'],op,actor),op,actor),op,actor);
  await assert.rejects(confirmNew(next,'active'),changed);
  f.clock.time = preview.expiresAt;
  f.open();
  await assert.rejects(confirmNew({...next,botId:'other'},'cross'),changed);
  const restored = await confirmNew(next,'restore');
  assert.equal(restored.state,'authorized');
  await assert.rejects(f.authorized(preview.taskId),denied);
  await assert.rejects(confirmNew(next,'concurrent'),changed);
});

test('review: previewable messages exceeding complete payload budget fail before approval',async t => {
  const f = fixture(t);
  const ids = Array.from({length:6},(_,i)=>`long${i}`);
  for (const id of ids) f.put(id,'z');
  const length = Buffer.byteLength(JSON.stringify(ids.map(id=>f.messages.get(id))));
  f.put('long0','z'.repeat(1+1048393-length-5*174000));
  for (const id of ids.slice(1)) f.put(id,'z'.repeat(174000));
  const c = await f.build(ids);
  await assert.rejects(f.prepare(c),{code:'protocol/args-invalid'});
});

test('review: connector keys outside the platform encoding fail before authorization',async t => {
  const f = fixture(t);
  f.host.connectorRevisions = {'repo-main':1};
  await assert.rejects(async()=>f.prepare(await f.build()),{code:'protocol/args-invalid'});
});

test('review: expired unknown command cannot be detached, revised or displaced',async t => {
  const f = durableFixture(t);
  const c = await f.build(['m']);
  const p = await f.prepare(c);
  const m = await f.confirm(p);
  await sendTo(f,m,[],'unknown');
  f.open();
  const unknown = {code:'dsh/result-unknown'};
  await assert.rejects(f.rpc('detach',{taskId:m.taskId,operationId:'detach',expectedRevision:m.revision}),unknown);
  await assert.rejects(f.rpc('context/revise',{contextId:c.contextId,operationId:'rewrite',messageIds:['o'],expectedRevision:1}),unknown);
  f.clock.time = p.expiresAt;
  const newer = {...f.scope,deviceEpoch:5};
  const q = await f.prepare(await f.build(['o'],'new',newer),'new',newer);
  await assert.rejects(f.confirm(q,'new',newer),unknown);
});

test('review: legacy edit offset cannot silently drop unsent messages',async t => {
  const f = durableFixture(t);
  const m = await f.confirm(await f.prepare(await f.build(['m'])));
  const n = await append(f,m,'n');
  f.database().prepare(`UPDATE task_records SET data=json_set(json_remove(data,'$.acceptedCount'),'$.deltaStart',1)
    WHERE kind='context' AND id=?`).run(n.contextId);
  f.open();
  await assert.rejects(sendTo(f,n,[]),{code:'dsh/result-unknown'});
});

test('review: pending question requires a valid selection even with arbitrary wording; ordinary text is preserved',async t => {
  const f = fixture(t);
  f.put('english','I need a report on branch B.\n```\nlet x = 1\n```');
  const p = await f.prepare(await f.build(['english']));
  await f.confirm(p);
  assert.equal((await f.authorized(p.taskId)).messages[0].text,f.messages.get('english').text);
  f.put('q','怎么做？',{source:'dsh',options:[{id:'v2',text:'采用第二套'}]});
  f.put('note','说明',{source:'bot'});
  for (const extra of [{},{replyTo:'note'},{replyTo:'q',selectedIds:['other']}]) {
    f.put('a','照第二套来吧',extra);
    await assert.rejects(f.build(['q','note','a'],'ambiguous'));
  }
});

test('review: oversized pending batch rolls back and can be split only after proven acceptance',async t => {
  const f = durableFixture(t);
  const ids = ['a','b','c','d','e'];
  // The evidence fits the context budget, but the unsent batch plus its envelope does not.
  for (const id of [...ids,'last']) f.put(id,'界'.repeat(58200));
  const m = await f.confirm(await f.prepare(await f.build(ids)));
  await assert.rejects(append(f,m,'last'),{code:'protocol/args-invalid'});
  f.open();
  const delivered = [];
  await sendTo(f,m,delivered);
  const next = await append(f,m,'last');
  await sendTo(f,next,delivered);
  assert.equal(delivered.length,6);
});

test('review: last-moment running state and competing confirmations fence recovery',async t => {
  const f = durableFixture(t);
  const p = await f.prepare(await f.build());
  await f.confirm(p);
  f.clock.time = p.expiresAt;
  f.open();
  const actor = {...f.scope,deviceEpoch:5};
  const one = await f.prepare(await f.build(['u'],'one-new',actor),'one-new',actor);
  const two = await f.prepare(await f.build(['u'],'two-new',actor),'two-new',actor);
  f.host.running = true;
  await assert.rejects(f.confirm(one,'recover1',actor),changed);
  f.host.running = false;
  const results = await Promise.allSettled([f.confirm(one,'recover1',actor),f.confirm(two,'recover2',actor)]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(results.find(r=>r.status==='rejected').reason.code,'dsh/target-changed');
});

async function reprepare(f, task, messageIds, prefix='review') {
  const {routes:[{routeId}]} = await f.resolve({taskId:task.taskId,messageIds});
  const context = await f.rpc('context/build',{routeId,messageIds,operationId:`build-${prefix}`});
  return f.prepare({...context,routeId},prefix);
}

for (const running of [undefined,true,false]) test(`r3: running receipt blocks takeover with directory running=${running}`, async t => {
  const f = durableFixture(t);
  const p = await f.prepare(await f.build(['m']));
  const task = await f.confirm(p);
  const commands = f.commands();
  await commands.send(task.taskId,async c=>({...commands.journal.status(c),sessionId:'s1',phase:'running',turnId:'turn',sourceSeq:2}));
  f.clock.time=p.expiresAt;
  f.open();
  const actor={...f.scope,deviceEpoch:5};
  const next=await f.prepare(await f.build(['o'],'new',actor),'new',actor);
  if (running!==undefined) f.host.running=running;
  await assert.rejects(f.confirm(next,'new',actor),changed);
  await assert.rejects(f.authorized(next.taskId,actor),denied);
});

test('r3: recovery needs explicit idle and a newer terminal receipt for the running turn',async t=>{
  const f=durableFixture(t);
  const p=await f.prepare(await f.build());
  const task=await f.confirm(p);
  const commands=f.commands();
  const report=(phase,sourceSeq,turnId='turn')=>commands.send(task.taskId,async c=>({
    ...commands.journal.status(c),sessionId:'s1',turnId,phase,sourceSeq}));
  await report('running',2);
  await assert.rejects(report('completed',3,'another'));
  assert.equal((await report('completed',3)).phase,'completed');
  f.clock.time=p.expiresAt;
  f.open();
  const actor={...f.scope,accountEpoch:2};
  const next=await f.prepare(await f.build(['o'],'recover',actor),'recover',actor);
  await assert.rejects(f.confirm(next,'new',actor),changed);
  f.host.running=false;
  assert.equal((await f.confirm(next,'new',actor)).state,'authorized');
});

for (const accepted of [false,true]) test(`r3: reconfirm correction with accepted=${accepted} preserves preview, sends only outstanding evidence`,async t=>{
  const f=durableFixture(t), received=[];
  const task=await f.confirm(await f.prepare(await f.build(['m'])));
  if (accepted) await sendTo(f,task,received);
  f.messages.get('n').supersedes='m';
  assert.equal((await append(f,task,'n')).state,'review-required');
  f.open();
  const p=await reprepare(f,task,['m','n']);
  assert.deepEqual((await f.rpc('context/read',{contextId:p.contextId})).items.map(m=>m.messageId),['m','n']);
  const next=await f.confirm(p,'review');
  f.open();
  assert.deepEqual(await f.confirm(p,'review'),next);
  await sendTo(f,next,received);
  f.open();
  await sendTo(f,next,received);
  assert.deepEqual(received,['m','n'].map(id=>f.messages.get(id).text));
  await assert.rejects(reprepare(f,next,['m','n'],'empty'),changed);
});

test('r3: reapproval checks exact ordered history, source revision and original bytes',async t=>{
  const f=durableFixture(t), received=[];
  const task=await f.confirm(await f.prepare(await f.build(['m','n'])));
  await sendTo(f,task,received);
  f.open();
  await assert.rejects(reprepare(f,task,['n','m','o'],'order'),changed);
  await assert.rejects(reprepare(f,task,['n','o'],'remove'),changed);
  f.messages.get('m').sourceRevision++;
  await assert.rejects(reprepare(f,task,['m','n','o'],'revision'),changed);
  f.messages.get('m').sourceRevision--;
  f.messages.get('m').text+=' ';
  await assert.rejects(reprepare(f,task,['m','n','o'],'bytes'),changed);
  f.messages.get('m').text=f.messages.get('m').text.trim();
  const p=await reprepare(f,task,['m','n','o'],'valid');
  await sendTo(f,await f.confirm(p,'valid'),received);
  assert.deepEqual(received,['m','n','o'].map(id=>f.messages.get(id).text));
});

// Reproduce the pre-fix ordering by committing the original intent after its successor exists.
// No SQL edits to receipts: the public journal writes the same durable unknown intent.
test('r3: unresolved older intent blocks all replacement paths across restarts',async t=>{
  const f=durableFixture(t);
  const p=await f.prepare(await f.build(['m']));
  const task=await f.confirm(p);
  const {taskHash}=await import('@dsh-mobile/protocol/task-journal');
  const {platformId,accountId,nodeId,botId,spaceId}=f.scope;
  const n=await append(f,task,'n');
  const c={platformId,accountId,nodeId,botId,spaceId,hostId:f.host.hostId,taskId:task.taskId,kind:'message',
    commandId:taskHash([task.taskId,'message',p.contextId]),revision:1,payloadDigest:taskHash('old')};
  f.commands().journal.begin(c);
  f.open();
  const unknown={code:'dsh/result-unknown'};
  await assert.rejects(sendTo(f,n,[]),unknown);
  await assert.rejects(append(f,n,'o'),unknown);
  await assert.rejects(f.rpc('context/revise',{contextId:n.contextId,expectedRevision:2,operationId:'revise',messageIds:['o']}),unknown);
  await assert.rejects(reprepare(f,n,['o']),unknown);
  await assert.rejects(f.rpc('detach',{taskId:n.taskId,expectedRevision:n.revision,operationId:'drop'}),unknown);
  f.clock.time=p.expiresAt;
  f.host.running=false;
  f.open();
  const actor={...f.scope,nodeEpoch:2};
  const next=await f.prepare(await f.build(['o'],'new',actor),'new',actor);
  await assert.rejects(f.confirm(next,'new',actor),unknown);
  assert.equal(f.commands().journal.status(c).phase,'unknown');
});

for (const follow of [false,true]) test(`r3: outstanding questions keep independent identities follow=${follow}`,async t=>{
  const f=durableFixture(t);
  const options=[{id:'A',text:'一'},{id:'B',text:'二'}];
  for (const q of ['q1','q2']) f.put(q,'选择',{source:'dsh',options});
  f.put('one','B',{replyTo:'q1',selectedIds:['B']});
  f.put('note','背景',{source:'bot'});
  const ids=['m','q1','q2','note','one'];
  const task=follow && await f.confirm(await f.prepare(await f.build(ids)));
  if (task) await sendTo(f,task,[]);
  f.open();
  const answer=()=>task ? append(f,task,'two') : f.build([...ids,'two'],'answer');
  for (const extra of [{},{replyTo:'note'},{replyTo:'q1',selectedIds:['A']}]) {
    f.put('two','另一个问题选 A。',extra);
    await assert.rejects(answer());
  }
  f.put('two','另一个问题选 A。',{replyTo:'q2',selectedIds:['A']});
  assert.ok((await answer()).contextId);
});

test('r3: selecting a question or refreshed list cannot resolve the original list',async t=>{
  const f=fixture(t);
  f.put('q','问题',{source:'bot',options:[{id:'A',text:'是'}]});
  for (const id of ['original','refresh']) f.put(id,'列表',{source:'external',items:[{id,text:id}]});
  f.put('choice','A',{replyTo:'q',selectedIds:['A']});
  f.put('fresh','用第一个',{replyTo:'refresh',selectedItemId:'refresh'});
  const ids=['q','original','refresh','choice','fresh'];
  f.put('answer','还是原来那个');
  await assert.rejects(f.build([...ids,'answer']));
  f.put('answer','还是原来那个',{replyTo:'original',selectedItemId:'refresh'});
  await assert.rejects(f.build([...ids,'answer']));
  f.put('answer','还是原来那个',{replyTo:'original',selectedItemId:'original'});
  assert.ok((await f.build([...ids,'answer'])).contextId);
});

test('r3: stale preview without receipt progress cannot replay an accepted instruction',async t=>{
  const f=durableFixture(t), received=[];
  const task=await f.confirm(await f.prepare(await f.build(['m'])));
  await sendTo(f,task,received);
  f.messages.get('n').supersedes='m';
  await append(f,task,'n');
  const p=await reprepare(f,task,['m','n']);
  const oldPreview=()=>f.database().prepare(`UPDATE task_records SET data=json_remove(data,'$.acceptedCount') WHERE kind='context' AND id=?`).run(p.contextId);
  oldPreview();
  f.open();
  await assert.rejects(f.confirm(p,'old-preview'),changed);
  const replacement=await reprepare(f,task,['m','n'],'replacement');
  await f.confirm(replacement,'replacement');
  await sendTo(f,task,received);
  assert.deepEqual(received,['m','n'].map(id=>f.messages.get(id).text));
});

test('r3: code and constraints never discharge a pending question',async t=>{
  const f=fixture(t);
  f.put('q','选项',{source:'dsh',options:[{id:'A',text:'是'}]});
  f.put('code','```ts\nconst x = "A";\n```');
  f.messages.get('u').nonAnswer='restriction';
  const ids=['q','code','u'];
  f.put('a','另一个问题选 A。');
  await assert.rejects(f.build([...ids,'a']));
  f.put('a','另一个问题选 A。',{replyTo:'q',selectedIds:['A']});
  const c=await f.build([...ids,'a']);
  assert.equal((await f.rpc('context/read',{contextId:c.contextId})).items[1].text,f.messages.get('code').text);
});

async function expiredBinding(t) {
  const f = durableFixture(t);
  f.host.running = false;
  const old = await f.prepare(await f.build(['m']));
  await f.confirm(old);
  f.clock.time = old.expiresAt;
  f.open();
  const actor = {...f.scope, deviceEpoch:5};
  const preview = await f.prepare(await f.build(['n'],'next',actor),'next',actor);
  const holder = () => f.database().prepare('SELECT task_id FROM task_bindings').get().task_id;
  return {f,old,actor,preview,holder};
}

for (const change of ['busy','missing','revision','idle']) test(`r4: ${change} during takeover evidence read`,async t=>{
  const {f,old,actor,preview,holder} = await expiredBinding(t);
  const read = f.sources.readMessage;
  f.sources.readMessage = id => {
    if (change === 'busy') f.host.running = true;
    if (change === 'missing') delete f.host.running;
    if (change === 'revision') f.host.catalogRevision++;
    return read(id);
  };
  const result = f.confirm(preview,'takeover',actor);
  if (change === 'idle') assert.equal((await result).state,'authorized');
  else await assert.rejects(result,changed);
  f.open();
  assert.equal(holder(),change === 'idle' ? preview.taskId : old.taskId);
  assert.equal(f.database().prepare('SELECT count(*) n FROM task_commands').get().n,0);
});

for (const change of ['busy','missing','revision']) test(`r4: ${change} before first takeover write, status remains available`,async t=>{
  const {f,actor,preview,holder} = await expiredBinding(t);
  const confirmed = await f.confirm(preview,'takeover',actor);
  Object.assign(f.scope,actor);
  f.open();
  const next = await append(f,confirmed,'o');
  const read = f.sources.readMessage;
  f.sources.readMessage = id => {
    if (change==='busy') f.host.running=true;
    if (change==='missing') delete f.host.running;
    if (change==='revision') f.host.policyRevision=8;
    return read(id);
  };
  const received=[];
  await assert.rejects(sendTo(f,next,received),changed);
  assert.deepEqual(received,[]);
  assert.equal(holder(),preview.taskId);
  assert.equal(f.database().prepare('SELECT count(*) n FROM task_commands').get().n,0);
  f.sources.readMessage=read;
  f.host.running=false;
  f.host.policyRevision=7;
  await sendTo(f,next,received);
  f.host.running=true;
  f.open();
  await sendTo(f,next,received);
  assert.deepEqual(received,['n','o'].map(id=>f.messages.get(id).text));
});

for (const phase of ['running','queued']) for (const early of [false,true]) test(`r4: ${phase} terminal before append=${early} across node and host restarts`,async t=>{
  const f=durableFixture(t);
  const ctx=await f.build(['m']);
  const task=await f.confirm(await f.prepare(ctx));
  const path=join(tmpdir(),`p3-${task.taskId}.sqlite`);
  let hostDb=new DatabaseSync(path);
  t.after(()=>{hostDb.close();rmSync(path,{force:true});});
  const restart=()=>{f.open();hostDb.close();hostDb=new DatabaseSync(path);};
  let original;
  const received=[];
  const run=(state,seq,turnId='turnM',sessionId='s1')=>f.commands().send(task.taskId,async(c,p,statusOnly)=>{
    const host=new TaskJournal(hostDb);
    original??=c;
    assert.deepEqual(c,original);
    if (!statusOnly) {
      assert.equal(host.begin(c).fresh,true);
      received.push(p.messages.map(m=>m.messageId));
    }
    const receipt={...host.status(c),sessionId,phase:state,sourceSeq:seq,turnId};
    if (!statusOnly) return host.record(c,receipt);
    if (!state) return null;
    if (turnId!=='turnM'||sessionId!=='s1'||seq<=2) return receipt;
    return host.record(c,receipt);
  });
  await run(phase,2);
  restart();
  f.host.running=true;
  if (!early) {
    await assert.rejects(append(f,task,'n'),changed);
    await assert.rejects(reprepare(f,task,['m','n']),changed);
    await assert.rejects(f.rpc('context/revise',{operationId:'edit',contextId:ctx.contextId,expectedRevision:1,messageIds:['m','n']}),changed);
    await assert.rejects(f.rpc('detach',{operationId:'drop',taskId:task.taskId,expectedRevision:task.revision}),changed);
    assert.equal((await run(null)).phase,phase);
    assert.equal((await run('completed',1)).phase,phase);
    await assert.rejects(run('completed',2));
    await assert.rejects(run('completed',3,'other'));
    await assert.rejects(run('completed',3,'turnM','other'));
    restart();
    assert.equal(f.commands().journal.status(original).phase,phase);
  }
  assert.equal((await run('completed',3)).phase,'completed');
  restart();
  assert.deepEqual(f.commands().journal.status(original),new TaskJournal(hostDb).status(original));
  f.host.running=false;
  const next=await append(f,task,'n');
  await f.commands().send(task.taskId,async(c,p,statusOnly)=>{
    assert.equal(statusOnly,false);
    assert.notEqual(c.commandId,original.commandId);
    const host=new TaskJournal(hostDb);
    received.push(p.messages.map(m=>m.messageId));
    return host.record(c,{...host.begin(c).receipt,sessionId:'s1',phase:'completed',sourceSeq:1,turnId:'turnN'});
  });
  assert.deepEqual(received,[['m'],['n']]);
  assert.equal((await f.rpc('detach',{operationId:'release',taskId:next.taskId,expectedRevision:next.revision})).state,'detached');
});

function questions(f) {
  for (const q of ['q1','q2']) f.put(q,'选择',{source:'dsh',options:[{id:'A',text:'一'},{id:'B',text:'二'}]});
  f.put('a','B',{replyTo:'q1',selectedIds:['B']});
  return ['m','q1','q2','a'];
}
for (const write of [false,true]) test(`r4: mixed denial without reply coordinates withheld, write=${write}`,async t=>{
  const f=durableFixture(t),ids=questions(f),received=[];
  const original='另一个问题选 A。不要修改代码。';
  f.put('mixed',original,{deniedActions:['writeCode']});
  await assert.rejects(f.build([...ids,'mixed'],'mixed'),{code:'protocol/args-invalid'});
  const {routeId,contextId}=await f.build(ids);
  const p=await f.rpc('prepare',{routeId,contextId,operationId:'prepare',actions:write?['inspect','writeCode']:['inspect']});
  const task=await f.confirm(p);
  if (!write) await sendTo(f,task,received);
  await assert.rejects(append(f,task,'mixed'),{code:'protocol/args-invalid'});
  f.open();
  if (write) await assert.rejects(sendTo(f,task,received),denied);
  assert.ok(!received.includes(original));
  f.put('linked',original,{replyTo:'q2',selectedIds:['A']});
  const next=await append(f,task,'linked');
  assert.deepEqual(next.actions,['inspect']);
  await sendTo(f,next,received);
  assert.deepEqual(received,[...ids,'linked'].map(id=>f.messages.get(id).text));
});

test('r4: trusted standalone restriction preserves pending question and exact bytes',async t=>{
  const f=durableFixture(t),ids=questions(f),received=[];
  const task=await f.confirm(await f.prepare(await f.build(ids)));
  f.put('pure',' 不要修改代码。\r\n',{deniedActions:['writeCode'],nonAnswer:'restriction'});
  const next=await append(f,task,'pure');
  await sendTo(f,next,received);
  assert.equal(received.at(-1),f.messages.get('pure').text);
  f.open();
  f.put('bad','另一个问题选 A。');
  await assert.rejects(append(f,next,'bad'));
  f.put('good','另一个问题选 A。',{replyTo:'q2',selectedIds:['A'],deniedActions:['writeCode']});
  await sendTo(f,await append(f,next,'good'),received);
  assert.equal(received.at(-1),f.messages.get('good').text);
});

test('r4: reapproval before takeover first submission cannot bypass idle check',async t=>{
  const {f,actor,preview}=await expiredBinding(t);
  const task=await f.confirm(preview,'takeover',actor);
  Object.assign(f.scope,actor);
  const next=await reprepare(f,task,['n','o']);
  await f.confirm(next,'again');
  f.open();
  f.host.running=true;
  await assert.rejects(sendTo(f,task,[]),changed);
  assert.equal(f.database().prepare('SELECT count(*) n FROM task_commands').get().n,0);
});

test('r4: withholding ambiguous text preserves status-only lookup and restricts later review',async t=>{
  const f=durableFixture(t),ids=questions(f);
  const {routeId,contextId}=await f.build(ids);
  const task=await f.confirm(await f.rpc('prepare',{routeId,contextId,operationId:'prep',actions:['inspect','writeCode']}));
  const send=(phase,sourceSeq)=>f.commands().send(task.taskId,async(c,p,only)=>{
    assert.equal(only,sourceSeq===2);
    assert.deepEqual(p.messages.map(m=>m.messageId),ids);
    return {...f.commands().journal.status(c),sessionId:'s1',turnId:'turn',phase,sourceSeq};
  });
  await send('running',1);
  f.put('mixed','另一个选 A。禁止修改代码。',{deniedActions:['writeCode']});
  await assert.rejects(append(f,task,'mixed'),{code:'protocol/args-invalid'});
  f.open();
  assert.equal((await send('completed',2)).phase,'completed');
  f.put('answer','A',{replyTo:'q2',selectedIds:['A']});
  const messageIds=[...ids,'answer'];
  const {routes:[r]}=await f.resolve({taskId:task.taskId,messageIds});
  const c=await f.rpc('context/build',{routeId:r.routeId,messageIds,operationId:'new'});
  await assert.rejects(f.rpc('prepare',{routeId:r.routeId,contextId:c.contextId,operationId:'expand',actions:['writeCode']}),denied);
  const p=await f.prepare({...c,routeId:r.routeId},'limited');
  assert.deepEqual(p.deniedActions,['writeCode']);
});

test('r4: a binding released during evidence read cannot silently become an initial claim',async t=>{
  const {f,old,actor,preview}=await expiredBinding(t);
  const read=f.sources.readMessage;
  f.sources.readMessage=async id=>{
    await f.rpc('detach',{taskId:old.taskId,expectedRevision:old.revision+1,operationId:'concurrent'});
    return read(id);
  };
  await assert.rejects(f.confirm(preview,'race',actor),changed);
  assert.equal(f.database().prepare('SELECT count(*) n FROM task_bindings').get().n,0);
});

async function writableQuestions(t, list=false) {
  const f=durableFixture(t), ids=questions(f);
  if (list) {
    for (const id of ['q1','q2']) f.put(id,'清单',{source:'dsh',items:[{id:'A',text:'一'},{id:'B',text:'二'}]});
    f.put('a','第二个',{replyTo:'q1',selectedItemId:'B'});
  }
  const {routeId,contextId}=await f.build(ids);
  const task=await f.confirm(await f.rpc('prepare',{routeId,contextId,operationId:'write',actions:['inspect','writeCode']}));
  return {f,ids,task};
}

for (const list of [false,true]) for (const invalid of ['missing','invalid','wrong-kind','answered','duplicate']) {
  test(`r5: ${list?'list':'options'} ${invalid} keeps denial through clarification and review`,async t=>{
    const {f,ids,task}=await writableQuestions(t,list);
    const pick=id=>list?{selectedItemId:id}:{selectedIds:[id]};
    const bad={missing:{},invalid:pick('C'),'wrong-kind':list?{selectedIds:['A']}:{selectedItemId:'A'},
      answered:pick('A'),duplicate:list?pick('A'):{selectedIds:['A','A']}};
    const both=list && invalid==='duplicate';
    if (both) f.put('prior','第一项',{replyTo:'q2',...pick('A')});
    f.put('mixed','另一个选 A，禁止修改代码。',{replyTo:invalid==='answered'?'q1':'q2',...bad[invalid],deniedActions:['writeCode']});
    await assert.rejects(f.rpc('message',{taskId:task.taskId,operationId:'mixed',expectedRevision:task.revision,
      messageIds:both?['prior','mixed']:['mixed']}));
    f.open();
    const received=[];
    await assert.rejects(sendTo(f,task,received),denied);
    assert.deepEqual(received,[]);
    f.put('answer',list?'第一项':'A',{replyTo:'q2',...pick('A')});
    const messageIds=[...ids,'answer'];
    const {routes:[{routeId}]}=await f.resolve({taskId:task.taskId,messageIds});
    const {contextId}=await f.rpc('context/build',{messageIds,routeId,operationId:'new'});
    await assert.rejects(f.rpc('prepare',{routeId,contextId,operationId:'expand',actions:['writeCode']}),denied);
    const next=await append(f,task,'answer');
    assert.deepEqual(next.actions,['inspect']);
    f.open();
    await sendTo(f,next,received);
    assert.deepEqual(received,messageIds.map(id=>f.messages.get(id).text));
  });
}

for (const fault of ['thread','foreign-reply','revision','source','revoked','unavailable','rpc','stale-task']) {
  test(`r5: ${fault} cannot narrow another grant`,async t=>{
    const {f,task}=await writableQuestions(t);
    f.put('mixed','不要写。',{deniedActions:['writeCode'],replyTo:fault==='foreign-reply'?'other':'q2',
      ...({thread:{threadId:'elsewhere'},source:{source:'bot'},unavailable:{unavailable:true}}[fault])});
    if (fault==='revision') f.messages.get('m').sourceRevision++;
    if (fault==='revoked') f.clock.allowed=false;
    await assert.rejects(f.rpc('message',{operationId:'bad',taskId:task.taskId,expectedRevision:task.revision-Number(fault==='stale-task'),
      messageIds:['mixed'],...(fault==='rpc'?{deniedActions:['writeCode']}:{})}));
    f.clock.allowed=true;
    f.messages.get('m').sourceRevision=1;
    f.open();
    assert.deepEqual((await f.authorized(task.taskId)).actions,['inspect','writeCode']);
  });
}

async function acceptedTask(t) {
  const f=durableFixture(t),context=await f.build(['m']),task=await f.confirm(await f.prepare(context));
  const received=[];
  const receipt=await sendTo(f,task,received);
  const status=(phase,sourceSeq)=>({...receipt,phase,turnId:'turnM',sourceSeq});
  const query=fn=>f.commands().send(task.taskId,async(c,p,only)=>{
    assert.equal(only,true);
    assert.deepEqual(p.messages.map(m=>m.messageId),['m']);
    return fn(c);
  });
  return {f,context,task,received,status,query,receipt};
}

for (const phase of ['running','queued','completed','accepted']) test(`r5: late ${phase} protects all context changes`,async t=>{
  const {f,task,context,received,status,query,receipt}=await acceptedTask(t);
  const entered=Promise.withResolvers(),resume=Promise.withResolvers();
  const delayed=query(()=>{entered.resolve();return resume.promise;});
  await entered.promise;
  try {
    const other=new DatabaseSync(f.database().location());
    try {
      other.exec('PRAGMA busy_timeout=0; BEGIN IMMEDIATE; ROLLBACK');
      const service=new TaskService({db:other,now:()=>f.clock.time});
      await assert.rejects(service.handle(f.scope,'bot/task/detach',{operationId:'drop',taskId:task.taskId,expectedRevision:task.revision},f.sources),changed);
    } finally {other.close();}
    await assert.rejects(append(f,task,'n'),changed);
    await assert.rejects(reprepare(f,task,['m','n']),changed);
    await assert.rejects(f.rpc('context/revise',{contextId:context.contextId,operationId:'edit',expectedRevision:1,messageIds:['m','n']}),changed);
    await assert.rejects(query(()=>receipt),changed);
  } finally {resume.resolve(phase==='accepted'?receipt:status(phase,2));await delayed;}
  assert.equal((await delayed).phase,phase);
  f.open();
  if (phase==='running'||phase==='queued') {
    await assert.rejects(append(f,task,'n'),changed);
    assert.equal((await query(()=>status('completed',3))).phase,'completed');
  }
  await sendTo(f,await append(f,task,'n'),received);
  assert.deepEqual(received,['m','n'].map(id=>f.messages.get(id).text));
});

for (const fault of ['exception','empty','unknown','wrong-request','write-failure','closed']) test(`r5: interrupted query ${fault} recovers only through original status`,async t=>{
  const {f,task,query,status,receipt,received}=await acceptedTask(t);
  if (fault==='write-failure') f.database().exec(`CREATE TEMP TRIGGER fail_record BEFORE UPDATE ON task_commands BEGIN SELECT RAISE(ABORT,'write failure'); END`);
  const pending=query(()=>{
    if (fault==='exception') throw new Error('transport');
    if (fault==='closed') f.open();
    if (fault==='empty') return null;
    if (fault==='unknown') return {...receipt,phase:'unknown'};
    if (fault==='wrong-request') return {...status('completed',2),requestId:'other'};
    return status('running',2);
  });
  if (fault==='empty'||fault==='unknown') await pending;
  else await assert.rejects(pending);
  f.open();
  await assert.rejects(append(f,task,'n'),changed);
  assert.equal((await query(()=>status('completed',3))).phase,'completed');
  await sendTo(f,await append(f,task,'n'),received);
  assert.deepEqual(received,['m','n'].map(id=>f.messages.get(id).text));
});

for (const change of ['append','prepare','revise','detach']) test(`r5: ${change} before status registration fences stale caller`,async t=>{
  const {f,task,context,query,receipt}=await acceptedTask(t);
  const read=f.sources.readMessage, entered=Promise.withResolvers(), resume=Promise.withResolvers();
  f.sources.readMessage=async id=>{entered.resolve();await resume.promise;return read(id);};
  let called=false;
  const late=query(()=>{called=true;return receipt;});
  await entered.promise;
  f.sources.readMessage=read;
  try {
    if (change==='append') await append(f,task,'n');
    if (change==='prepare') await reprepare(f,task,['m','n']);
    if (change==='revise') await f.rpc('context/revise',{contextId:context.contextId,operationId:'edit',expectedRevision:1,messageIds:['m','n']});
    if (change==='detach') await f.rpc('detach',{operationId:'release',taskId:task.taskId,expectedRevision:task.revision});
  } finally {resume.resolve();}
  await assert.rejects(late,changed);
  assert.equal(called,false);
});

test('r5: interruption after terminal receipt leaves exact check recoverable',async t=>{
  const {f,task,query,status}=await acceptedTask(t);
  f.database().exec(`CREATE TEMP TRIGGER fail_finish BEFORE DELETE ON task_records WHEN OLD.kind='statusCheck'
    BEGIN SELECT RAISE(ABORT,'interrupt cleanup'); END`);
  await assert.rejects(query(()=>status('completed',3)),/interrupt cleanup/);
  f.open();
  assert.equal((await query(()=>status('completed',3))).phase,'completed');
  assert.equal((await append(f,task,'n')).state,'authorized');
});

test('r5: an invalid selection during status saves denial without changing the original payload',async t=>{
  const {f,task,ids}=await writableQuestions(t);
  const received=[], receipt=await sendTo(f,task,received);
  const entered=Promise.withResolvers(),resume=Promise.withResolvers();
  const delayed=f.commands().send(task.taskId,async(c,p,only)=>{
    assert.equal(only,true);
    assert.deepEqual(p.actions,['inspect','writeCode']);
    entered.resolve();await resume.promise;
    return {...receipt,phase:'running',turnId:'m',sourceSeq:1};
  });
  await entered.promise;
  f.put('bad','禁止写入。',{replyTo:'q2',selectedIds:['C'],deniedActions:['writeCode']});
  try {await assert.rejects(append(f,task,'bad'));} finally {resume.resolve();await delayed;}
  f.open();
  await f.commands().send(task.taskId,async(c,p,only)=>{
    assert.equal(only,true);
    assert.deepEqual(p.messages.map(m=>m.messageId),ids);
    return {...receipt,phase:'completed',turnId:'m',sourceSeq:2};
  });
  f.put('answer','A',{replyTo:'q2',selectedIds:['A']});
  const next=await append(f,task,'answer');
  assert.deepEqual(next.actions,['inspect']);
  await sendTo(f,next,received);
  assert.deepEqual(received,[...ids,'answer'].map(id=>f.messages.get(id).text));
});

test('r5: denial already tied to another task in this thread cannot restrict the current task',async t=>{
  const {f,task}=await writableQuestions(t);
  const foreign=await f.prepare(await f.build(['u'],'foreign'),'foreign');
  assert.notEqual(foreign.taskId,task.taskId);
  await assert.rejects(append(f,task,'u'));
  f.open();
  assert.deepEqual((await f.authorized(task.taskId)).actions,['inspect','writeCode']);
});

test('r5: a second process cannot take over a live query, SIGKILL leaves status-only recovery',async t=>{
  const {f,task,query,receipt,received}=await acceptedTask(t);
  const child=spawn(process.execPath,['--input-type=module','-e',`
    import {DatabaseSync} from 'node:sqlite';
    import {TaskService} from '${new URL('../lib/task-service.js',import.meta.url)}';
    import {TaskCommands} from '${new URL('../lib/task-command.js',import.meta.url)}';
    import {isDeepStrictEqual} from 'node:util';
    import {TaskJournal} from '${import.meta.resolve('@dsh-mobile/protocol/task-journal')}';
    const input=JSON.parse(process.argv[1]);
    const db=new DatabaseSync(input.path);
    const service=new TaskService({db,now:()=>5000});
    const journal=new TaskJournal(db);
    const commands=new TaskCommands(journal,service);
    await commands.send(input.scope,input.id,{
      assertAccess(){},matchesSnapshot(ms,t){return isDeepStrictEqual(ms,[input.message]) && isDeepStrictEqual(t,input.host)},async discover(){return [input.host]},async readMessage(){return input.message}
    },async(c,p,only)=>{
      process.send({only,requestId:journal.status(c).requestId});
      await new Promise(resolve=>process.once('message',resolve));
    });
  `,JSON.stringify({scope:f.scope,id:task.taskId,host:f.host,message:f.messages.get('m'),path:f.database().location()})],
  {stdio:['ignore','ignore','inherit','ipc']});
  const exit=once(child,'exit');
  try {
    const [event]=await Promise.race([once(child,'message'),exit]);
    assert.deepEqual(event,{only:true,requestId:receipt.requestId});
    await assert.rejects(query(()=>receipt),changed);
    await assert.rejects(append(f,task,'n'),changed);
  } finally {
    child.kill('SIGKILL');
    await exit;
  }
  f.open();
  await assert.rejects(append(f,task,'n'),changed);
  assert.deepEqual(await query(()=>receipt),receipt);
  await sendTo(f,await append(f,task,'n'),received);
  assert.deepEqual(received,['m','n'].map(id=>f.messages.get(id).text));
});

async function twoSessions(t,pending=false) {
  const {f,task:a,ids}=await writableQuestions(t);
  f.put('stop','另一个问题选 A。不要改甲文档。',{deniedActions:['writeCode']});
  f.put('q3','环境？',{source:'dsh',options:[{id:'A',text:'一'},{id:'B',text:'二'}]});
  f.host.sessionId='s2';
  const second=pending?['n','q3']:['n'];
  const {routeId,contextId}=await f.build(second,'other');
  const b=await f.confirm(await f.rpc('prepare',{routeId,contextId,operationId:'other',actions:['inspect','writeCode']}),'allow-other');
  f.host.sessionId='s1';
  return {f,a,b,ids,second};
}

for (const mode of ['plain','pending','edited','legacy']) test(`r6: rejected denial stays with its task across reopen (${mode})`,async t=>{
  const {f,a,b,ids,second}=await twoSessions(t,mode==='pending');
  const invalid={code:'protocol/args-invalid'};
  await assert.rejects(append(f,a,'stop'),invalid);
  f.open();
  await assert.rejects(append(f,a,'stop'),invalid);
  await assert.rejects(f.authorized(a.taskId),denied);
  if (mode==='legacy') {
    // Simulate the old action-only row with no source attribution.
    f.database().exec(`DELETE FROM task_records WHERE kind IN ('restrictionSource','restrictionOrigin')`);
    f.open();
  }
  if (mode==='edited') f.put('stop','修改后的同一消息',{sourceRevision:2});
  f.host.sessionId='s2';
  await assert.rejects(append(f,b,'stop'),denied);
  f.open();
  assert.deepEqual((await f.authorized(b.taskId)).actions,['inspect','writeCode']);
  const sent=[];
  await sendTo(f,b,sent);
  assert.deepEqual(sent,second.map(id=>f.messages.get(id).text));
  f.host.sessionId='s1';
  f.put('ok','A',{replyTo:'q2',selectedIds:['A']});
  const next=await append(f,a,'ok');
  assert.deepEqual(next.actions,['inspect']);
  await sendTo(f,next,sent);
  assert.deepEqual(sent,[...second,...ids,'ok'].map(id=>f.messages.get(id).text));
});

test('r6: explicit new preview can cite unlinked history without releasing the first denial',async t=>{
  const {f,a,b}=await twoSessions(t);
  await assert.rejects(append(f,a,'stop'),{code:'protocol/args-invalid'});
  f.host.sessionId='s2';
  const preview=await reprepare(f,b,['n','stop']);
  assert.deepEqual(preview.deniedActions,['writeCode']);
  await assert.rejects(f.authorized(b.taskId));
  await f.confirm(preview,'confirm-history');
  f.open();
  assert.deepEqual((await f.authorized(b.taskId)).actions,['inspect']);
  const sent=[];
  await sendTo(f,b,sent);
  assert.deepEqual(sent,['n','stop'].map(id=>f.messages.get(id).text));
  f.host.sessionId='s1';
  await assert.rejects(f.authorized(a.taskId),denied);
  await assert.rejects(append(f,a,'stop'),{code:'protocol/args-invalid'});
});

for (const first of ['a','b']) test(`r6: two connections claim one denial, ${first} completes first`,async t=>{
  const {f,a,b}=await twoSessions(t,true);
  const db=new DatabaseSync(f.database().location());
  t.after(()=>db.close());
  const other=new TaskService({db,now:()=>f.clock.time});
  const started=Promise.withResolvers(),resume=Promise.withResolvers();
  const run=async key=>{
    const task=key==='a'?a:b;
    const sources={...f.sources,discover:async()=>[{...f.host,sessionId:key==='a'?'s1':'s2'}],readMessage:async id=>{
      if (id==='stop' && key!==first) {started.resolve();await resume.promise;}
      return f.messages.get(id);
    }};
    const args={operationId:`attempt-${key}`,taskId:task.taskId,expectedRevision:task.revision,messageIds:['stop']};
    return (key==='a'?new TaskService({db:f.database(),now:()=>f.clock.time}):other).handle(f.scope,'bot/task/message',args,sources);
  };
  const late=run(first==='a'?'b':'a');
  await started.promise;
  try {await assert.rejects(run(first),{code:'protocol/args-invalid'});} finally {resume.resolve();}
  await assert.rejects(late,denied);
  const rows=f.database().prepare(`SELECT id FROM task_records WHERE kind='restrictions'`).all();
  assert.deepEqual(rows.map(row=>row.id),[first==='a'?a.taskId:b.taskId]);
});

async function workerSend(f,task,ref) {
  const {Worker}=await import('node:worker_threads');
  const worker=new Worker(`
    const {parentPort,workerData:d}=require('node:worker_threads');
    const {DatabaseSync}=require('node:sqlite');
    (async()=>{
      const {TaskService}=await import(d.service);
      const {TaskCommands}=await import(d.commands);
      const {TaskJournal}=await import(d.journal);
      const db=new DatabaseSync(d.path),journal=new TaskJournal(db),calls=[];
      try {
        const node=new TaskCommands(journal,new TaskService({db,now:()=>5000}));
        const result=await node[d.ref ? 'status' : 'send'](d.scope,d.ref ?? d.id,{assertAccess(){},async discover(){return [d.host]},async readMessage(){return d.message}},
          async(c,p,only)=>{calls.push(only);return journal.status(c)});
        parentPort.postMessage({calls,status:result.phase});
      } catch(e) {parentPort.postMessage({calls,status:e.code});} finally {db.close();}
    })();`,{eval:true,workerData:{service:new URL('../lib/task-service.js',import.meta.url).href,
      commands:new URL('../lib/task-command.js',import.meta.url).href,journal:import.meta.resolve('@dsh-mobile/protocol/task-journal'),
      path:f.database().location(),scope:f.scope,id:task.taskId,host:f.host,message:f.messages.get('m'),ref}});
  const exit=once(worker,'exit');
  const [out]=await Promise.race([once(worker,'message'),exit]);
  assert.equal((await exit)[0],0);
  return out;
}

test('r6: Worker cannot register even a fresh command',async t=>{
  const f=durableFixture(t),task=await f.confirm(await f.prepare(await f.build(['m'])));
  assert.deepEqual(await workerSend(f,task),{calls:[],status:changed.code});
  assert.equal(f.database().prepare('SELECT count(*) n FROM task_commands').get().n,0);
});

for (const caller of ['Worker','second module']) test(`r6: ${caller} cannot replace a live query`,async t=>{
  const {f,task,context,received,status,query,receipt}=await acceptedTask(t);
  const entered=Promise.withResolvers(),resume=Promise.withResolvers();
  const original=query(()=>{entered.resolve();return resume.promise;});
  await entered.promise;
  try {
    if (caller==='Worker') assert.deepEqual(await workerSend(f,task),{calls:[],status:changed.code});
    else {
      const {TaskService:Other}=await import('../lib/task-service.js?another');
      const db=new DatabaseSync(f.database().location());
      try {
        const node=new TaskCommands(new TaskJournal(db),new Other({db,now:()=>f.clock.time}));
        await assert.rejects(node.send(f.scope,task.taskId,f.sources,async()=>receipt),changed);
      } finally {db.close();}
    }
    await assert.rejects(query(()=>receipt),changed);
    await assert.rejects(append(f,task,'n'),changed);
    await assert.rejects(reprepare(f,task,['m','n']),changed);
    await assert.rejects(f.rpc('context/revise',{contextId:context.contextId,operationId:'edit',expectedRevision:1,messageIds:['m','n']}),changed);
    await assert.rejects(f.rpc('detach',{operationId:'drop',taskId:task.taskId,expectedRevision:task.revision}),changed);
  } finally {resume.resolve(status('running',2));await original;}
  f.open();
  assert.equal((await query(()=>status('completed',3))).phase,'completed');
  await sendTo(f,await append(f,task,'n'),received);
  assert.deepEqual(received,['m','n'].map(id=>f.messages.get(id).text));
});

test('r6: foreign denial rolls back the entire batch and leaves unrelated sources available',async t=>{
  const {f,a,b}=await twoSessions(t);
  await assert.rejects(append(f,a,'stop'),{code:'protocol/args-invalid'});
  f.host.sessionId='s2';
  await assert.rejects(f.rpc('message',{taskId:b.taskId,expectedRevision:b.revision,operationId:'batch',messageIds:['u','stop']}),denied);
  f.open();
  assert.deepEqual((await f.authorized(b.taskId)).actions,['inspect','writeCode']);
  f.host.sessionId='s1';
  f.messages.get('u').nonAnswer='restriction';
  assert.deepEqual((await append(f,a,'u')).actions,['inspect']);
});

test('r6: another denial on a legacy task cannot certify unknown historical sources',async t=>{
  const {f,a,b}=await twoSessions(t);
  f.database().prepare(`INSERT INTO task_records SELECT owner,'restrictions',id,'["writeCode"]' FROM task_records WHERE kind='task' AND id=?`).run(a.taskId);
  f.open();
  await assert.rejects(append(f,a,'u'),{code:'protocol/args-invalid'});
  f.host.sessionId='s2';
  await assert.rejects(append(f,b,'stop'),denied);
  const preview=await reprepare(f,b,['n','stop']);
  assert.deepEqual(preview.deniedActions,['writeCode']);
  await f.confirm(preview,'approve-legacy');
  assert.deepEqual((await f.authorized(b.taskId)).actions,['inspect']);
});

async function interruptedCommand(t, kind) {
  const f = durableFixture(t);
  if (kind === 'bind') delete f.host.sessionId;
  const task = await f.confirm(await f.prepare(await f.build(['m'])));
  const commands = f.commands();
  let original;
  await assert.rejects(commands.send(task.taskId, async (command, payload, only) => {
    original = { command, only, requestId: commands.journal.status(command).requestId };
    throw new Error('response lost');
  }), { code: 'dsh/result-unknown' });
  assert.equal(original.only, false);
  assert.equal(original.command.kind, kind);
  const { command, requestId } = original;
  const ref = { taskId: task.taskId, commandId: command.commandId, requestId };
  const receipt = { requestId, sessionId: 's1', phase: kind === 'bind' ? 'bound' : 'accepted' };
  const status = lookup => f.commands().status(ref, lookup);
  f.open();
  return { f, task, ref, command, receipt, status };
}

for (const kind of ['bind', 'message']) {
  test(`status: ${kind} survives reopen without creating a command, adopting a binding or changing the task`, async t => {
    const { f, ref, command, receipt, status } = await interruptedCommand(t, kind);
    const snapshot = () => ['task_records', 'task_bindings'].map(table => f.database().prepare(`SELECT * FROM ${table} ORDER BY rowid`).all());
    const before = snapshot(), calls = [];
    const lookup = async (...args) => { calls.push(args); return receipt; };
    assert.deepEqual(await status(lookup), receipt);
    f.open();
    assert.deepEqual(await status(lookup), receipt);
    assert.deepEqual(calls, Array(kind === 'bind' ? 1 : 2).fill([command, ref.requestId]));
    assert.deepEqual(snapshot(), before);
    assert.deepEqual(f.database().prepare('SELECT command_id FROM task_commands').all().map(r => r.command_id), [ref.commandId]);
    if (kind === 'bind') {
      f.directory.push({...f.host, sessionId:receipt.sessionId});
      const writes = [];
      await f.commands().send(ref.taskId, async (c, p, only) => {
        writes.push([c.kind, only]);
        return { requestId: f.commands().journal.status(c).requestId, sessionId: 's1', phase: 'queued' };
      });
      assert.deepEqual(writes, [['message', false]]);
    }
  });

  test(`status: ${kind} excludes concurrent status and send, recovers only the original check`, async t => {
    const { f, ref, task, status, receipt } = await interruptedCommand(t, kind);
    const entered = Promise.withResolvers(), resume = Promise.withResolvers();
    const pending = status(() => { entered.resolve(); return resume.promise; });
    await entered.promise;
    try {
      await assert.rejects(status(assert.fail), changed);
      await assert.rejects(f.commands().send(ref.taskId, assert.fail), changed);
      await assert.rejects(append(f, task, 'n'), kind === 'bind' ? denied : changed);
    } finally { resume.resolve(null); }
    assert.deepEqual(await pending, { requestId: ref.requestId, phase: 'unknown' });
    f.open();
    await assert.rejects(append(f, task, 'n'), kind === 'bind' ? denied : changed);
    assert.deepEqual(await status(async () => receipt), receipt);
  });

  test(`status: ${kind} cannot create a missing intent or accept a different request`, async t => {
    const { f, ref } = await interruptedCommand(t, kind);
    let calls = 0;
    const query = key => f.commands().status(key, async () => { calls++; return null; });
    for (const field of ['commandId','requestId']) await assert.rejects(query({...ref,[field]:'other'}), changed);
    f.database().exec('DELETE FROM task_commands');
    await assert.rejects(query(ref), changed);
    assert.equal(calls, 0);
    assert.equal(f.database().prepare('SELECT count(*) n FROM task_commands').get().n, 0);
    assert.equal(f.database().prepare("SELECT count(*) n FROM task_records WHERE kind='statusCheck'").get().n, 0);
  });
}

for (const fault of ['revoked','expired','source','target','session','request','missing sequence','transport']) {
  test(`status: ${fault} during lookup cannot release or advance original intent`, async t => {
    const { f, task, command, receipt, status } = await interruptedCommand(t, 'message');
    const reply = {...receipt, phase:'completed', turnId:'turn', sourceSeq:7};
    const operation = status(async () => {
      if (fault === 'revoked') f.clock.allowed = false;
      if (fault === 'expired') f.clock.time = Number.MAX_SAFE_INTEGER;
      if (fault === 'source') f.put('m', 'changed');
      if (fault === 'target') f.host.environmentRevision++;
      if (fault === 'session') reply.sessionId = 'other';
      if (fault === 'request') reply.requestId = 'other';
      if (fault === 'missing sequence') delete reply.sourceSeq;
      if (fault === 'transport') throw new Error('lost');
      return reply;
    });
    await assert.rejects(operation, ({revoked:/revoked/,expired:denied,'missing sequence':/invalid receipt/,
      transport:{code:'dsh/result-unknown'}})[fault] ?? changed);
    f.open();
    assert.equal(f.commands().journal.status(command).phase,'unknown');
    assert.equal(f.database().prepare("SELECT id FROM task_records WHERE kind='statusCheck'").get().id, task.taskId);
  });
}

test('status: stale terminal and missing evidence cannot replace running or release its check', async t => {
  const { f, task, command, receipt, status } = await interruptedCommand(t, 'message');
  const running = {...receipt, phase:'running', turnId:'turn', sourceSeq:7};
  assert.deepEqual(await status(async () => running), running);
  for (const value of [null, {...running, phase:'completed', sourceSeq:6}]) {
    assert.equal((await status(async () => value)).phase, 'unknown');
    assert.deepEqual(f.commands().journal.status(command), running);
    await assert.rejects(append(f, task, 'n'), changed);
  }
  await assert.rejects(status(async () => ({...running, phase:'completed', turnId:'wrong', sourceSeq:8})), /invalid receipt/);
  const done = {...running, phase:'completed', sourceSeq:8};
  assert.deepEqual(await status(async () => done), done);
  assert.deepEqual(await status(assert.fail), done);
  await append(f, task, 'n');
  await assert.rejects(status(assert.fail), changed);
});

test('status: a fresh process reads only the persisted command and sources after an interrupted bind', async t => {
  const { f, ref, status, receipt } = await interruptedCommand(t, 'bind');
  const child = spawn(process.execPath, ['--input-type=module','-e',`
    import { DatabaseSync } from 'node:sqlite';
    import { TaskService } from '${new URL('../lib/task-service.js',import.meta.url)}';
    import { TaskCommands } from '${new URL('../lib/task-command.js',import.meta.url)}';
    import {isDeepStrictEqual} from 'node:util';
    import { TaskJournal } from '${import.meta.resolve('@dsh-mobile/protocol/task-journal')}';
    const d = JSON.parse(process.argv[1]);
    const db = new DatabaseSync(d.path);
    const node = new TaskCommands(new TaskJournal(db), new TaskService({db,now:()=>5000}));
    await node.status(d.scope,d.ref,{assertAccess(){},matchesSnapshot(ms,t){return isDeepStrictEqual(ms,[d.message]) && isDeepStrictEqual(t,d.host)},async discover(){return [d.host]},async readMessage(){return d.message}},
      async (command,requestId) => { process.send({commandId:command.commandId,requestId}); await new Promise(r=>process.once('message',r)); });
  `, JSON.stringify({scope:f.scope,ref,host:f.host,message:f.messages.get('m'),path:f.database().location()})],
  {stdio:['ignore','ignore','inherit','ipc']});
  const exit = once(child,'exit');
  try {
    const [event] = await Promise.race([once(child,'message'),exit]);
    assert.deepEqual(event,{commandId:ref.commandId,requestId:ref.requestId});
    await assert.rejects(status(assert.fail),changed);
  } finally { child.kill('SIGKILL'); await exit; }
  f.open();
  assert.deepEqual(await status(async () => receipt),receipt);
  assert.equal(f.database().prepare('SELECT count(*) n FROM task_commands').get().n,1);
});

test('status: a missing workspace cannot be replaced by a discovered session', async t => {
  const { f, status } = await interruptedCommand(t, 'bind');
  f.host.sessionId = 's1';
  await assert.rejects(status(assert.fail), changed);
  assert.equal(f.database().prepare('SELECT count(*) n FROM task_bindings').get().n, 0);
});

test('status: Worker cannot acquire a check for an existing intent', async t => {
  const { f, task, ref } = await interruptedCommand(t, 'message');
  assert.deepEqual(await workerSend(f,task,ref), {calls:[],status:changed.code});
  assert.equal(f.database().prepare("SELECT count(*) n FROM task_records WHERE kind='statusCheck'").get().n, 0);
});

test('status: same command ID with conflicting original digest stops before lookup', async t => {
  const { f, ref, status } = await interruptedCommand(t, 'message');
  f.database().prepare('UPDATE task_commands SET digest=? WHERE command_id=?').run('f'.repeat(64),ref.commandId);
  await assert.rejects(status(assert.fail), /command conflict/);
  assert.equal(f.database().prepare("SELECT count(*) n FROM task_records WHERE kind='statusCheck'").get().n, 0);
});

for (const kind of ['bind','message']) test(`status: ${kind} can recover from a read-only host journal`, async t => {
  const { f, command, receipt, status } = await interruptedCommand(t, kind);
  const path = f.database().location() + '.host';
  const db = new DatabaseSync(path);
  try {
    const host = new TaskJournal(db);
    assert.equal(host.begin(command).receipt.requestId, receipt.requestId);
    host.record(command,receipt);
  } finally { db.close(); }
  const read = new DatabaseSync(path,{readOnly:true});
  try {
    const journal = new TaskJournal(read);
    assert.deepEqual(await status(async (c, id) => {
      const evidence = journal.status(c);
      assert.equal(evidence.requestId,id);
      return evidence;
    }),receipt);
    assert.equal(read.prepare('SELECT total_changes() n').get().n,0);
  } finally { read.close(); }
});

test('status: wrong unknown request fails closed, expiry forbids even cached results', async t => {
  const { f, status, receipt } = await interruptedCommand(t, 'bind');
  await assert.rejects(status(async () => ({requestId:'other',phase:'unknown'})),changed);
  assert.deepEqual(await status(async () => receipt),receipt);
  f.clock.time = Number.MAX_SAFE_INTEGER;
  await assert.rejects(status(assert.fail),denied);
});

const pendingChecks = f => f.database().prepare("SELECT count(*) n FROM task_records WHERE kind='statusCheck'").get().n;
for (const kind of ['bind','message']) for (const fault of ['revoked','expired','source','target']) {
  test(`status: explicit ${kind} retry cannot clear an interrupted check after ${fault}`, async t => {
    const {f,ref,command,receipt,status} = await interruptedCommand(t,kind);
    await status(async () => null);
    const calls = [];
    await assert.rejects(f.commands().send(ref.taskId,async (c,p,only) => {
      calls.push([c.kind,only]);
      if (fault === 'revoked') f.clock.allowed = false;
      if (fault === 'expired') f.clock.time = Number.MAX_SAFE_INTEGER;
      if (fault === 'source') f.put('m','changed');
      if (fault === 'target') f.host.policyRevision++;
      return receipt;
    }),fault === 'revoked' ? /revoked/ : fault === 'expired' ? denied : changed);
    assert.deepEqual(calls,[[kind,true]]);
    assert.equal(f.commands().journal.status(command).phase,'unknown');
    assert.equal(pendingChecks(f),1);
    assert.equal(f.database().prepare("SELECT json_extract(data,'$.state') state FROM task_records WHERE kind='task'").get().state,'authorized');
  });
}

test('status: a late initial bind cannot clear an interrupted lookup using only the cached binding', async t => {
  const f = durableFixture(t);
  delete f.host.sessionId;
  const {taskId} = await f.confirm(await f.prepare(await f.build(['m'])));
  const started = Promise.withResolvers(), resume = Promise.withResolvers();
  const first = f.commands().send(taskId,async command => {
    started.resolve({taskId,commandId:command.commandId,requestId:f.commands().journal.status(command).requestId});
    return resume.promise;
  });
  const ref = await started.promise;
  await f.commands().status(ref,async () => null);
  const bound = {phase:'bound',sessionId:'s1',requestId:ref.requestId};
  resume.resolve(bound);
  await assert.rejects(first,changed);
  f.open();
  f.directory.push({...f.host,sessionId:'s1'});
  const calls = [];
  const result = await f.commands().send(taskId,async (c,p,only) => { calls.push([c.kind,only]); return null; });
  assert.equal(result.phase,'unknown');
  assert.deepEqual(calls,[['bind',true]]);
  assert.equal(pendingChecks(f),1);
  assert.deepEqual(await f.commands().status(ref,async () => bound),bound);
  assert.equal(pendingChecks(f),0);
  assert.equal(f.database().prepare('SELECT count(*) n FROM task_commands').get().n,1);
});

for (const fault of ['text','revision','missing','restriction','directory']) {
  test(`status: reject ${fault} changed during final directory await`, async t => {
    const {f,status,receipt,command} = await interruptedCommand(t,'message');
    await assert.rejects(status(async () => {
      f.sources.discover = async () => {
        const snapshot = structuredClone(f.directory);
        if (fault === 'text') f.put('m','changed');
        if (fault === 'revision') f.messages.get('m').sourceRevision++;
        if (fault === 'missing') f.messages.delete('m');
        if (fault === 'restriction') f.messages.get('m').deniedActions = ['inspect'];
        if (fault === 'directory') f.host.grantEpoch++;
        return snapshot;
      };
      return {...receipt,phase:'completed',turnId:'turn',sourceSeq:7};
    }),changed);
    assert.equal(f.commands().journal.status(command).phase,'unknown');
    assert.equal(pendingChecks(f),1);
  });
}

for (const cached of [false,true]) for (const fault of ['expiry','target','missing fence','async fence']) {
  test(`status: ${fault} at ${cached ? 'cached return' : 'lookup'} boundary`, async t => {
    const {f,status,receipt} = await interruptedCommand(t,'message');
    if (cached) await status(async () => ({...receipt,phase:'completed',turnId:'turn',sourceSeq:7}));
    const service = f.service(), acquire = service.statusCommand.bind(service);
    service.statusCommand = async (...args) => {
      const result = await acquire(...args);
      if (fault === 'expiry') f.clock.time = Number.MAX_SAFE_INTEGER;
      if (fault === 'target') f.host.environmentRevision++;
      if (fault === 'missing fence') delete f.sources.matchesSnapshot;
      if (fault === 'async fence') f.sources.matchesSnapshot = async () => true;
      return result;
    };
    let calls = 0;
    await assert.rejects(status(async () => { calls++; return null; }),changed);
    assert.equal(calls,0);
    assert.equal(pendingChecks(f),cached ? 0 : 1);
  });
}

test('status: reject cached terminal for a foreign session before lookup', async t => {
  const {f,status,receipt} = await interruptedCommand(t,'message');
  await status(async () => ({...receipt,phase:'completed',turnId:'turn',sourceSeq:7}));
  f.database().exec("UPDATE task_commands SET receipt=json_set(receipt,'$.sessionId','other')");
  await assert.rejects(status(assert.fail),/invalid persisted receipt/);
});

for (const fault of ['revoked','expired']) test(`status: do not adopt a binding when ${fault} at adoption`, async t => {
  const f = durableFixture(t);
  delete f.host.sessionId;
  const task = await f.confirm(await f.prepare(await f.build(['m'])));
  const grant = await f.authorized(task.taskId);
  if (fault === 'revoked') f.clock.allowed = false;
  else f.clock.time = Number.MAX_SAFE_INTEGER;
  await assert.rejects(f.bind(grant,'s1'),fault === 'revoked' ? /revoked/ : changed);
  assert.equal(f.database().prepare("SELECT json_extract(data,'$.state') state FROM task_records WHERE kind='task'").get().state,'authorized');
});

for (const fault of ['principal','digest','request_id','revision','session','queued','running','missing row','legacy']) {
  test(`status: ${fault} in prior context blocks reconciliation, append and replacement`,async t=>{
    const {f,command,task,receipt,status}=await interruptedCommand(t,'message');
    await status(async()=>receipt);
    const next=await append(f,task,'n');
    let ref;
    await f.commands().send(task.taskId,async c=>{
      ref={taskId:c.taskId,commandId:c.commandId,requestId:f.commands().journal.status(c).requestId};
      return null;
    });
    const db=f.database();
    if(fault==='legacy') db.prepare("DELETE FROM task_records WHERE kind='command' AND id=?").run(command.commandId);
    else if(fault==='missing row') db.prepare('DELETE FROM task_commands WHERE command_id=?').run(command.commandId);
    else if(['session','queued','running'].includes(fault)) {
      const prior=fault==='session'?{...receipt,sessionId:'wrong'}:{...receipt,phase:fault,turnId:'old',sourceSeq:2};
      db.prepare('UPDATE task_commands SET receipt=? WHERE command_id=?').run(JSON.stringify(prior),command.commandId);
    } else db.prepare(`UPDATE task_commands SET ${fault}=? WHERE command_id=?`).run(fault==='revision'?123:'wrong',command.commandId);
    f.open();
    let calls=0;
    const lookup=async()=>{calls++;return {...receipt,requestId:ref.requestId,phase:'completed',turnId:'t',sourceSeq:3};};
    const error=fault==='legacy'?{code:'dsh/result-unknown'}:['request_id','running','queued'].includes(fault)?/invalid persisted receipt/:
      ['principal','digest','revision'].includes(fault)?/command conflict/:changed;
    await assert.rejects(f.commands().status(ref,lookup),error);
    await assert.rejects(f.commands().send(task.taskId,lookup),error);
    assert.equal(calls,0);
    await assert.rejects(append(f,next,'o'));
    await assert.rejects(f.rpc('detach',{taskId:task.taskId,expectedRevision:next.revision,operationId:'drop'}));
    assert.equal(pendingChecks(f),0);
  });
}

for (const kind of ['bind','message']) for (const fault of ['text','policy','missing','async','access','expiry']) {
  test(`first ${kind}: reject ${fault} at intent registration`,async t=>{
    const f=durableFixture(t);
    if (kind==='bind') delete f.host.sessionId;
    const task=await f.confirm(await f.prepare(await f.build(['m'])));
    const commands=f.commands(),begin=commands.journal.begin.bind(commands.journal);
    commands.journal.begin=(command,check)=>begin(command,()=>{
      if (fault==='text') f.put('m','edited');
      if (fault==='policy') f.host.policyRevision++;
      if (fault==='missing') delete f.sources.matchesSnapshot;
      if (fault==='async') f.sources.matchesSnapshot=async()=>true;
      if (fault==='access') f.clock.allowed=false;
      if (fault==='expiry') f.clock.time=Number.MAX_SAFE_INTEGER;
      check();
    });
    let writes=0;
    await assert.rejects(commands.send(task.taskId,async()=>{writes++;return null}),fault==='access'?/revoked/:changed);
    assert.equal(writes,0);
    assert.equal(f.database().prepare('SELECT count(*) n FROM task_commands').get().n,0);
    assert.equal(f.database().prepare("SELECT count(*) n FROM task_records WHERE kind IN ('firstCall','command')").get().n,0);
  });
}

test('fresh delta: original prefix changed during final directory await cannot be skipped',async t=>{
  const {f,task}=await acceptedTask(t);
  await append(f,task,'n');
  f.sources.discover=async()=>{const saved=structuredClone(f.directory);f.put('m','changed');return saved;};
  const seen=[],matches=f.sources.matchesSnapshot;
  f.sources.matchesSnapshot=(items,target)=>{seen.push(items.map(m=>m.messageId));return matches(items,target)};
  await assert.rejects(f.commands().send(task.taskId,assert.fail),changed);
  assert.deepEqual(seen,[['m','n']]);
  assert.equal(f.database().prepare('SELECT count(*) n FROM task_commands').get().n,1);
});

for (const fault of ['missing intent','unknown','wrong session','text','policy','missing fence']) {
  test(`binding adoption requires matching original proof and snapshot: ${fault}`,async t=>{
    const f=durableFixture(t);
    delete f.host.sessionId;
    const task=await f.confirm(await f.prepare(await f.build(['m'])));
    const grant=await f.authorized(task.taskId);
    f.directory.push({...f.host,sessionId:'created'});
    if(fault==='missing intent') await assert.rejects(f.bind(grant,'created'),changed);
    else {
      const c=f.commands();let ref;
      await c.send(task.taskId,async command=>{
        ref={taskId:task.taskId,commandId:command.commandId,requestId:c.journal.status(command).requestId};
        return null;
      });
      if(fault!=='unknown') await c.status(ref,async()=>({requestId:ref.requestId,phase:'bound',sessionId:'created'}));
      if(fault==='text') f.put('m','changed');
      if(fault==='policy') f.host.policyRevision++;
      if(fault==='missing fence') delete f.sources.matchesSnapshot;
      await assert.rejects(f.bind(grant,fault==='wrong session'?'other':'created'),changed);
    }
    assert.equal(f.database().prepare("SELECT json_extract(data,'$.target.sessionId') id FROM task_records WHERE kind='task'").get().id,null);
    assert.equal(f.database().prepare('SELECT count(*) n FROM task_bindings').get().n,0);
  });
}

test('late running cannot strand successor after independent accepted lookup',async t=>{
  const f=durableFixture(t),task=await f.confirm(await f.prepare(await f.build(['m'])));
  const call=f.commands(),started=Promise.withResolvers(),late=Promise.withResolvers();
  const first=call.send(task.taskId,async command=>{
    started.resolve({taskId:task.taskId,commandId:command.commandId,requestId:call.journal.status(command).requestId});
    return late.promise;
  });
  const ref=await started.promise, receipt={requestId:ref.requestId,phase:'accepted',sessionId:'s1'};
  const running={...receipt,phase:'running',turnId:'turn-1',sourceSeq:2};
  try {
    assert.deepEqual(await f.commands().status(ref,async()=>receipt),receipt);
    assert.equal(pendingChecks(f),0);
    await assert.rejects(append(f,task,'n'),changed);
    await assert.rejects(f.rpc('detach',{taskId:task.taskId,expectedRevision:task.revision,operationId:'drop'}),changed);
    await assert.rejects(reprepare(f,task,['m','n']),changed);
  } finally {late.resolve(running);assert.deepEqual(await first,running);}
  f.open();
  await assert.rejects(append(f,task,'n'),changed);
  const done={...running,phase:'completed',sourceSeq:3};
  assert.deepEqual(await f.commands().status(ref,async()=>done),done);
  const next=await append(f,task,'n'),received=[];
  await sendTo(f,next,received);
  assert.deepEqual(received,[f.messages.get('n').text]);
});

test('first return does not clear an independent stale status check for the same PID',async t=>{
  const f=durableFixture(t),task=await f.confirm(await f.prepare(await f.build(['m'])));
  const commands=f.commands(),entered=Promise.withResolvers(),reply=Promise.withResolvers();
  const first=commands.send(task.taskId,async command=>{
    entered.resolve({taskId:task.taskId,commandId:command.commandId,requestId:commands.journal.status(command).requestId});
    return reply.promise;
  });
  const ref=await entered.promise,receipt={phase:'accepted',sessionId:'s1',requestId:ref.requestId};
  const started=Promise.withResolvers(),late=Promise.withResolvers();
  const status=f.commands().status(ref,()=>{started.resolve();return late.promise});
  await started.promise;
  const running={...receipt,phase:'running',turnId:'turn',sourceSeq:2};
  reply.resolve(running);assert.deepEqual(await first,running);
  try {await assert.rejects(f.commands().status(ref,assert.fail),changed);}
  finally {late.resolve({...receipt,turnId:'turn',sourceSeq:1});}
  assert.equal((await status).phase,'unknown');
  assert.equal(pendingChecks(f),1);
  await assert.rejects(append(f,task,'n'),changed);
  await f.commands().status(ref,async()=>({...running,phase:'completed',sourceSeq:3}));
  assert.equal(pendingChecks(f),0);
  await append(f,task,'n');
});

test('a killed first caller allows exact status recovery but no replacement on restart alone',async t=>{
  const f=durableFixture(t),task=await f.confirm(await f.prepare(await f.build(['m'])));
  const child=spawn(process.execPath,['--input-type=module','-e',`
    import {DatabaseSync} from 'node:sqlite';
    import {TaskService} from '${new URL('../lib/task-service.js',import.meta.url)}';
    import {TaskCommands} from '${new URL('../lib/task-command.js',import.meta.url)}';
    import {isDeepStrictEqual} from 'node:util';
    import {TaskJournal} from '${import.meta.resolve('@dsh-mobile/protocol/task-journal')}';
    const {scope,taskId,host,message,path}=JSON.parse(process.argv[1]);
    const db=new DatabaseSync(path),journal=new TaskJournal(db);
    const commands=new TaskCommands(journal,new TaskService({db,now:()=>5000}));
    await commands.send(scope,taskId,{
      assertAccess(){},matchesSnapshot(ms,t){return isDeepStrictEqual(ms,[message]) && isDeepStrictEqual(t,host)},
      async discover(){return [host]},async readMessage(){return message}
    },async(c,p,only)=>{
      if(only) throw Error('expected fresh command');
      process.send({taskId,commandId:c.commandId,requestId:journal.status(c).requestId});
      await new Promise(resolve=>process.once('message',resolve));
    });
  `,JSON.stringify({scope:f.scope,taskId:task.taskId,host:f.host,message:f.messages.get('m'),path:f.database().location()})],
  {stdio:['ignore','ignore','inherit','ipc']});
  const exit=once(child,'exit');let ref,receipt;
  try {
    [ref]=await Promise.race([once(child,'message'),exit]);
    receipt={phase:'accepted',sessionId:'s1',requestId:ref.requestId};
    assert.deepEqual(await f.commands().status(ref,async()=>receipt),receipt);
    await assert.rejects(append(f,task,'n'),changed);
  } finally {child.kill('SIGKILL');await exit;}
  f.open();
  await assert.rejects(append(f,task,'n'),changed);
  await f.commands().status(ref,async()=>null);
  await assert.rejects(append(f,task,'n'),changed);
  assert.deepEqual(await f.commands().status(ref,async()=>receipt),receipt);
  await append(f,task,'n');
});

test('a reopened old handle cannot write a late first response after status recovery',async t=>{
  const f=durableFixture(t),task=await f.confirm(await f.prepare(await f.build(['m'])));
  const commands=f.commands(),old=f.database(),started=Promise.withResolvers(),late=Promise.withResolvers();
  const first=commands.send(task.taskId,async command=>{
    started.resolve({taskId:task.taskId,commandId:command.commandId,requestId:commands.journal.status(command).requestId});
    return late.promise;
  });
  const key=await started.promise,receipt={phase:'accepted',sessionId:'s1',requestId:key.requestId};
  f.open();
  assert.deepEqual(await f.commands().status(key,async()=>receipt),receipt);
  const next=await append(f,task,'n');
  old.open();
  try {
    late.resolve({...receipt,phase:'running',turnId:'t1',sourceSeq:2});
    await assert.rejects(first,changed);
  } finally {old.close();}
  const received=[];
  await sendTo(f,next,received);
  assert.deepEqual(received,[f.messages.get('n').text]);
});

test('first call rechecks expiry after intent commit without launching a fresh retry',async t=>{
  const f=durableFixture(t),task=await f.confirm(await f.prepare(await f.build(['m'])));
  const commands=f.commands(),begin=commands.journal.begin.bind(commands.journal);
  commands.journal.begin=(...args)=>{const result=begin(...args);f.clock.time=Number.MAX_SAFE_INTEGER;return result;};
  let writes=0;
  await assert.rejects(commands.send(task.taskId,async()=>{writes++;return null}),changed);
  assert.equal(writes,0);
  assert.equal(f.database().prepare("SELECT json_extract(receipt,'$.phase') phase FROM task_commands").get().phase,'unknown');
});

async function pendingFirst(t) {
  const f=durableFixture(t),task=await f.confirm(await f.prepare(await f.build(['m'])));
  const c=f.commands(),entered=Promise.withResolvers(),late=Promise.withResolvers();
  const first=c.send(task.taskId,async command=>{
    entered.resolve({taskId:task.taskId,commandId:command.commandId,requestId:c.journal.status(command).requestId});
    return late.promise;
  });
  const ref=await entered.promise;
  const accepted={requestId:ref.requestId,phase:'accepted',sessionId:'s1',turnId:'t1',sourceSeq:1};
  return {f,task,ref,first,late,accepted,running:{...accepted,phase:'running',sourceSeq:2}};
}

for(const fault of ['different turn','same seq','older seq','projection aborted','projection reverted']) {
  test(`first call: ${fault} requires a fresh exact lookup before any successor`,async t=>{
    const {f,task,ref,first,late,accepted,running}=await pendingFirst(t);
    const prior=fault==='projection aborted'?{requestId:ref.requestId,sessionId:'s1',phase:'accepted'}:accepted;
    assert.deepEqual(await f.commands().status(ref,async()=>prior),prior);
    if(fault==='projection aborted') f.database().exec(`CREATE TEMP TRIGGER fail BEFORE UPDATE ON task_commands
      BEGIN SELECT RAISE(ABORT,'fixture'); END`);
    if(fault==='projection reverted') f.database().exec(`CREATE TEMP TRIGGER revert AFTER UPDATE ON task_commands
      WHEN NEW.receipt<>OLD.receipt BEGIN UPDATE task_commands SET receipt=OLD.receipt WHERE command_id=OLD.command_id; END`);
    late.resolve({...running,turnId:fault==='different turn'?'t2':'t1',sourceSeq:fault==='same seq'?1:fault==='older seq'?0:2});
    await assert.rejects(first,fault==='different turn'?/invalid receipt/:fault==='same seq'?/conflicting receipt/:
      fault==='projection aborted'?/fixture/:changed);
    f.open();
    await assert.rejects(append(f,task,'n'),changed);
    await assert.rejects(f.rpc('detach',{taskId:task.taskId,expectedRevision:task.revision,operationId:'drop'}),changed);
    await assert.rejects(reprepare(f,task,['m','n']),changed);
    await assert.rejects(f.commands().status({...ref,requestId:'foreign'},assert.fail),changed);
    assert.equal((await f.commands().status(ref,async()=>prior)).phase,'unknown');
    await assert.rejects(append(f,task,'n'),changed);
    const calls=[];
    await f.commands().send(task.taskId,async(command,payload,only)=>{calls.push([command.commandId,only]);return null;});
    assert.deepEqual(calls,[[ref.commandId,true]]);
    f.open();
    assert.equal((await f.commands().status(ref,async()=>prior)).phase,'unknown');
    await assert.rejects(append(f,task,'n'),changed);
    assert.deepEqual(await f.commands().status(ref,async()=>running),running);
    await assert.rejects(append(f,task,'n'),changed);
    await f.commands().status(ref,async()=>({...running,phase:'completed',sourceSeq:3}));
    const delivered=[];
    await sendTo(f,await append(f,task,'n'),delivered);
    assert.deepEqual(delivered,[f.messages.get('n').text]);
  });
}

for(const clean of [true,false]) test(`first call: concurrent status cannot erase a failed projection, empty=${clean}`,async t=>{
  const {f,task,ref,first,late,accepted,running}=await pendingFirst(t);
  await f.commands().status(ref,async()=>accepted);
  const entered=Promise.withResolvers(),resume=Promise.withResolvers();
  const lookup=f.commands().status(ref,()=>{entered.resolve();return resume.promise;});
  await entered.promise;
  const done={...running,phase:'completed',sourceSeq:3};
  try {
    late.resolve(clean?null:{...running,turnId:'t2'});
    if(clean) assert.deepEqual(await first,accepted);
    else await assert.rejects(first,/invalid receipt/);
    await assert.rejects(f.commands().status(ref,assert.fail),changed);
  } finally {resume.resolve(done);}
  assert.deepEqual(await lookup,done);
  f.open();
  if(!clean){
    await assert.rejects(append(f,task,'n'),changed);
    let lookups=0;
    assert.deepEqual(await f.commands().status(ref,async()=>{lookups++;return done;}),done);
    assert.equal(lookups,1);
  }
  await append(f,task,'n');
});

for(const fault of ['session replaced','proof replaced','proof missing','proof insert ignored']) {
  test(`binding: ${fault} cannot authorize cached adoption`,async t=>{
    const {f,ref,receipt,status}=await interruptedCommand(t,'bind');
    const db=f.database();
    if(fault==='proof insert ignored'){
      db.exec(`CREATE TEMP TRIGGER block BEFORE INSERT ON task_binding_proofs BEGIN SELECT RAISE(IGNORE); END`);
      await assert.rejects(status(async()=>receipt),changed);
    } else {
      await status(async()=>receipt);
      if(fault==='session replaced') db.exec("UPDATE task_commands SET receipt=json_set(receipt,'$.sessionId','other')");
      if(fault==='proof replaced') db.exec("UPDATE task_binding_proofs SET digest='wrong'");
      if(fault==='proof missing') db.exec('DELETE FROM task_binding_proofs');
    }
    f.open();
    f.directory.push({...f.host,sessionId:'s1'},{...f.host,sessionId:'other'});
    const grant=await f.authorized(ref.taskId);
    await assert.rejects(f.bind(grant,fault==='session replaced'?'other':'s1'),changed);
    const calls=[];
    const retry=f.commands().send(ref.taskId,async(c,p,only)=>{calls.push([c.commandId,only]);return null;});
    if(fault==='session replaced'||fault==='proof replaced') {
      await assert.rejects(retry,changed);
      assert.deepEqual(calls,[]);
    } else {
      assert.equal((await retry).phase,'unknown');
      assert.deepEqual(calls,[[ref.commandId,true]]);
      assert.deepEqual(await status(async()=>receipt),receipt);
    }
    assert.equal(f.database().prepare('SELECT count(*) n FROM task_bindings').get().n,0);
    assert.equal(f.database().prepare('SELECT count(*) n FROM task_commands').get().n,1);
  });
}

test('status projection failure survives a repeated accepted reply',async t=>{
  const {f,task,query,status,receipt}=await acceptedTask(t);
  f.database().exec(`CREATE TEMP TRIGGER fail BEFORE UPDATE ON task_commands BEGIN SELECT RAISE(ABORT,'fixture'); END`);
  await assert.rejects(query(()=>status('running',2)),/fixture/);
  f.open();
  // Explicit retry still reports its cached receipt. Only the independent status API reports freshness.
  let ref;
  assert.deepEqual(await query(c=>{ref={taskId:task.taskId,commandId:c.commandId,requestId:receipt.requestId};return receipt;}),receipt);
  assert.equal((await f.commands().status(ref,async()=>receipt)).phase,'unknown');
  await assert.rejects(append(f,task,'n'),changed);
  assert.equal((await query(()=>status('completed',3))).phase,'completed');
  await append(f,task,'n');
});

for(const stage of ['first','status','concurrent']) test(`projection floor: ${stage} retains the original turn and sequence`,async t=>{
  const {f,task,ref,first,late,accepted,running}=await pendingFirst(t);
  await f.commands().status(ref,async()=>accepted);
  const high={...running,sourceSeq:10};
  const started=Promise.withResolvers(),resume=Promise.withResolvers();
  let pending;
  if(stage==='concurrent') {
    pending=f.commands().status(ref,async()=>{started.resolve();return resume.promise;});
    await started.promise;
  }
  f.database().exec(`CREATE TEMP TRIGGER fail BEFORE UPDATE ON task_commands BEGIN SELECT RAISE(ABORT,'fixture'); END`);
  if(stage==='status') {
    await assert.rejects(f.commands().status(ref,async()=>high),/fixture/);
    late.resolve(null);
    assert.deepEqual(await first,accepted);
  } else {
    late.resolve(high);
    await assert.rejects(first,/fixture/);
  }
  f.database().exec('DROP TRIGGER fail');
  if(pending){
    resume.resolve({...running,phase:'completed'});
    assert.equal((await pending).phase,'unknown');
  }
  const done={...high,phase:'completed',sourceSeq:11};
  for(const reply of [accepted,{...done,sourceSeq:2},{...high,phase:'completed'},
    {...high,phase:'queued',sourceSeq:11},{...running,sourceSeq:7},{...done,turnId:'other'},null]) {
    f.open();
    assert.equal((await f.commands().status(ref,async()=>reply)).phase,'unknown');
    await assert.rejects(append(f,task,'n'),changed);
  }
  assert.deepEqual(await f.commands().status(ref,async()=>high),high);
  f.open();
  assert.equal((await f.commands().status(ref,async()=>({...done,sourceSeq:2}))).phase,'unknown');
  await assert.rejects(append(f,task,'n'),changed);
  assert.deepEqual(await f.commands().status(ref,async()=>done),done);
  await append(f,task,'n');
});

test('r7: a failed original turn blocks appends and re-preparation on its session',async t=>{
  const {f,task,receipt,query}=await acceptedTask(t);
  const failed={...receipt,phase:'failed',turnId:'turnM',sourceSeq:5};
  assert.deepEqual(await query(()=>failed),failed);
  // The failed turn is a submitted fact. Status is served from the journal without another call.
  let calls=0;
  assert.deepEqual(await f.commands().send(task.taskId,async()=>{calls++;return null;}),failed);
  assert.equal(calls,0);
  const {revision}=await f.resolve({taskId:task.taskId,messageIds:['n']});
  await assert.rejects(append(f,{...task,revision},'n'),changed);
  await assert.rejects(reprepare(f,{...task,revision},['m','n']),changed);
  f.open();
  await assert.rejects(append(f,{...task,revision},'n'),changed);
  // Leaving the task remains possible.
  assert.equal((await f.rpc('detach',{taskId:task.taskId,expectedRevision:revision,operationId:'leave'})).state,'detached');
});

test('r7: a failed earlier context still blocks the session after an append',async t=>{
  const {f,task,receipt}=await acceptedTask(t);
  const {revision}=await f.resolve({taskId:task.taskId,messageIds:['n']});
  await append(f,{...task,revision},'n');
  const second=[];await sendTo(f,{...task,revision},second);
  const rows=f.database().prepare("SELECT data FROM task_records WHERE kind='command'").all().map(r=>JSON.parse(r.data).command)
    .filter(c=>c.kind==='message');
  assert.equal(rows.length,2);
  const first=rows.find(c=>new TaskJournal(f.database()).status(c)?.requestId===receipt.requestId);
  new TaskJournal(f.database()).record(first,{...receipt,phase:'failed',turnId:'turnM',sourceSeq:5});
  const now=await f.resolve({taskId:task.taskId,messageIds:['o']});
  f.put('o','third');
  await assert.rejects(append(f,{...task,revision:now.revision},'o'),changed);
});

import { BotLedger } from '../lib/ledger.js';
import { BotWssServer } from '../lib/transport.js';

test('r8 U1: pre-turn cancelled receipt (no turnId, monotonic sourceSeq) closes accepted/queued task and allows detach',async t=>{
  for(const observed of ['accepted','queued']) {
    const {f,task,receipt,query}=await acceptedTask(t);
    if(observed==='queued') {
      const q={...receipt,phase:'queued',sourceSeq:0};
      assert.deepEqual(await query(()=>q),q);
      // While queued, detach and append are blocked.
      await assert.rejects(f.rpc('detach',{taskId:task.taskId,expectedRevision:task.revision,operationId:'blocked-detach'}),changed);
      await assert.rejects(append(f,task,'n'),changed);
    }
    // Missing sourceSeq on cancelled or turnless failed must be rejected and leave task unclosed.
    await assert.rejects(query(()=>({...receipt,phase:'cancelled'})),/invalid receipt/);
    await assert.rejects(query(()=>({...receipt,phase:'failed',sourceSeq:1})),/invalid receipt/);
    // Same sequence as queued cannot become cancelled.
    if(observed==='queued') await assert.rejects(query(()=>({...receipt,phase:'cancelled',sourceSeq:0})),/conflicting receipt/);
    const cancelled={...receipt,phase:'cancelled',sourceSeq:1};
    assert.deepEqual(await query(()=>cancelled),cancelled);
    // Served from local journal on repeat send with zero external calls.
    let calls=0;
    assert.deepEqual(await f.commands().send(task.taskId,async()=>{calls++;return null;}),cancelled);
    assert.equal(calls,0);
    // Blocks further appends and re-preparation on the dead session, while allowing detach.
    const {revision}=await f.resolve({taskId:task.taskId,messageIds:['n']});
    await assert.rejects(append(f,{...task,revision},'n'),changed);
    await assert.rejects(reprepare(f,{...task,revision},['m','n']),changed);
    assert.equal((await f.rpc('detach',{taskId:task.taskId,expectedRevision:revision,operationId:'detach-cancelled'})).state,'detached');
  }
});

test('r8 U5: production BotWssServer.createTaskSources implements synchronous matchesSnapshot',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'cetus-u5-src-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const ledger=new BotLedger(join(dir,'ledger.sqlite'));
  t.after(()=>ledger.close());
  const scope={platformId:'p',nodeId:'n',accountId:'acc_1',botId:'bot_1',spaceId:'sp_1',threadId:'main',
    deviceId:'dev_1',deviceEpoch:1,accountEpoch:1,nodeEpoch:1,botGrantEpoch:1};
  const texts=new Map([['m1','检查构建失败原因']]);
  ledger.rememberTaskInput(scope,'m1',texts.get('m1'));
  const candidate={hostId:'h_0123456789abcdef0123456789abcdef',projectId:'proj',versionFamily:'4.5.x',workspaceId:'w1',
    title:'Demo',registered:true,archived:false,online:true,environmentRevision:1,catalogRevision:1,grantEpoch:2,
    policyRevision:5,switchRevision:3,enforceableActions:['inspect'],skillIds:[],connectorRevisions:{},expiresAt:Date.now()+60_000};
  const candidate2={...candidate,workspaceId:'w2',sessionId:'s2'};
  let targetAuthorized=true, accessOk=true, currentItems=[candidate,candidate2];
  const session={accountId:scope.accountId,botId:scope.botId,nodeId:scope.nodeId,deviceId:scope.deviceId,
    scope:{accountId:scope.accountId,botId:scope.botId,nodeId:scope.nodeId,permissions:{dshDispatch:true}},
    context:{tasks:true,managedSkillSpaceId:scope.spaceId,dshDispatch:true,negotiatedCaps:['bot/v1/tasks']},
    authEpoch:{account:1,node:1,registration:1,botGrant:1}};
  const server=new BotWssServer({
    admission:{platformId:'p',checkRuntimeAccess:()=>({allowed:true})},
    engine:{readTaskText:(_s,id)=>texts.get(id)??null},
    ledger,
    sandbox:{},
    dshDispatch:{
      discoverTasks:async(_s,_sc,filter)=>currentItems.filter(c=>
        (!filter.workspaceId||c.workspaceId===filter.workspaceId)&&(!filter.sessionId||c.sessionId===filter.sessionId)),
      matchesAuthorizedTarget:(_s,cand)=>targetAuthorized && cand.hostId===candidate.hostId && cand.grantEpoch===candidate.grantEpoch,
    },
  });
  const sources=server.createTaskSources(session,'main',scope,()=>{if(!accessOk)throw new Error('revoked');});
  assert.equal(typeof sources.matchesSnapshot,'function');
  const discovered=await sources.discover({});
  const msg=await sources.readMessage('m1');
  assert.ok(msg);
  assert.equal(sources.matchesSnapshot([msg],discovered[0]),true);
  // Empty messages list fails closed.
  assert.equal(sources.matchesSnapshot([],discovered[0]),false);
  // Interleaved filtered discover for another target does not clobber the first target's snapshot.
  await sources.discover({workspaceId:'w2',sessionId:'s2'});
  assert.equal(sources.matchesSnapshot([msg],discovered[0]),true);
  assert.equal(sources.matchesSnapshot([msg],candidate2),true);
  // Re-discovering a slice where the target vanished clears it from the snapshot.
  currentItems=[candidate];
  await sources.discover({workspaceId:'w2',sessionId:'s2'});
  assert.equal(sources.matchesSnapshot([msg],candidate2),false);
  assert.equal(sources.matchesSnapshot([msg],discovered[0]),true);
  // Mutated message text fails snapshot synchronously.
  texts.set('m1','被篡改的正文');
  assert.equal(sources.matchesSnapshot([msg],discovered[0]),false);
  // Secret-bearing text fails snapshot synchronously.
  texts.set('m1','API_KEY=sk-secret123456789012345');
  assert.equal(sources.matchesSnapshot([msg],discovered[0]),false);
  // Restore valid text; changed target or lost target authorization fails snapshot.
  texts.set('m1','检查构建失败原因');
  assert.equal(sources.matchesSnapshot([msg],discovered[0]),true);
  assert.equal(sources.matchesSnapshot([msg],{...discovered[0],workspaceId:'w2'}),false);
  targetAuthorized=false;
  assert.equal(sources.matchesSnapshot([msg],discovered[0]),false);
  targetAuthorized=true;
  accessOk=false;
  assert.throws(()=>sources.matchesSnapshot([msg],discovered[0]),/revoked/);
  // Missing dshDispatch fails closed in both discover() and matchesSnapshot().
  const noDispatchServer=new BotWssServer({
    admission:{platformId:'p',checkRuntimeAccess:()=>({allowed:true})},
    engine:{readTaskText:(_s,id)=>texts.get(id)??null},
    ledger,sandbox:{},
  });
  const noDispatchSources=noDispatchServer.createTaskSources(session,'main',scope,()=>{});
  await assert.rejects(noDispatchSources.discover({}),{code:'permission/denied'});
  assert.equal(noDispatchSources.matchesSnapshot([msg],discovered[0]),false);
});

test('r8 P2-1: failed/cancelled session blocks late confirm and checkCurrentGrant on a new command',async t=>{
  const {f,task,receipt}=await acceptedTask(t);
  // Prepare a follow-up preview before the original turn cancels, then record cancellation before confirm.
  const {revision}=await f.resolve({taskId:task.taskId,messageIds:['m','n']});
  const prep=await reprepare(f,{...task,revision},['m','n']);
  const rows=f.database().prepare("SELECT data FROM task_records WHERE kind='command'").all().map(r=>JSON.parse(r.data).command)
    .filter(c=>c.kind==='message');
  new TaskJournal(f.database()).record(rows[0],{...receipt,phase:'cancelled',sourceSeq:1});
  await assert.rejects(f.confirm(prep,'confirm-after-cancel'),changed);
});

async function createdTask(t) {
  const f = durableFixture(t);
  delete f.host.sessionId;
  const {taskId} = await f.confirm(await f.prepare(await f.build(['m'])));
  const commands = f.commands();
  let ref;
  await commands.send(taskId, async command => {
    const {requestId} = commands.journal.status(command);
    if (command.kind === 'bind') {
      f.directory.push({...f.host});
      f.host.sessionId = 'created';
      return {requestId, phase:'bound', sessionId:'created'};
    }
    ref = {taskId, requestId, commandId:command.commandId};
    return {requestId, phase:'accepted', sessionId:'created'};
  });
  f.open();
  f.host.catalogRevision++;
  return {f, ref};
}

for (const method of ['send','status']) test(`R12 restart: ${method} reads the existing host turn after catalog advancement`, async t => {
  const {f, ref} = await createdTask(t);
  const phase = method === 'send' ? 'failed' : 'completed';;
  const reply = {requestId:ref.requestId, sessionId:'created', phase, turnId:'1', sourceSeq:8};
  const commands = f.commands();
  let reads = 0;
  const lookup = command => {
    assert.equal(command.commandId, ref.commandId);
    reads++;
    return reply;
  };
  const result = method === 'status' ? await commands.status(ref,lookup) : await commands.send(ref.taskId, (cmd, payload, statusOnly) => {
    assert.equal(statusOnly,true);
    return lookup(cmd);
  });
  assert.deepEqual(result,reply);
  assert.equal(reads,1);
});

test('R12 new connection: append three rounds across title and catalog changes', async t => {
  const {f, ref:{taskId}} = await createdTask(t);
  const delivered = [];
  for (const id of ['n','o','u']) {
    f.open();
    f.host.title = `title-${id}`;
    f.host.catalogRevision++;
    const {revision} = await f.resolve({taskId});
    await append(f,{taskId,revision},id);
    await sendTo(f,{taskId},delivered);
  }
  assert.deepEqual(delivered,['n','o','u'].map(id => f.messages.get(id).text));
});

test('R12 bound task still refuses real changes and catalog rollback', async t => {
  const {f,ref} = await createdTask(t);
  for (const [key,value] of Object.entries({grantEpoch:3,policyRevision:8,switchRevision:2,environmentRevision:4,
    archived:true,workspaceId:'other',sessionId:'other',catalogRevision:4})) {
    const old = f.host[key];
    f.host[key] = value;
    await assert.rejects(f.authorized(ref.taskId),changed,key);
    f.host[key] = old;
  }
});

for (const method of ['send','status']) test(`R12 lost bind: ${method} only queries the original command after host creation`, async t => {
  const {f, ref, command, status} = await interruptedCommand(t, 'bind');
  f.host.catalogRevision++;
  const reads = [];
  const lookup = c => { reads.push(c); return null; };
  const result = method === 'status' ? await status(lookup) : await f.commands().send(ref.taskId, (c, payload, only) => {
    assert.equal(only, true);
    return lookup(c);
  });
  assert.equal(result.phase, 'unknown');
  assert.deepEqual(reads, [command]);
  assert.equal(f.database().prepare('SELECT count(*) n FROM task_commands').get().n, 1);
});

for (const lost of [false, true]) test(`P5 refusal: recover original, preview again, never skip unsent text (lost=${lost})`, async t => {
  const { taskRefusal } = await import('@dsh-mobile/protocol/task-journal');
  const f = durableFixture(t);
  const task = await f.confirm(await f.prepare(await f.build(['m'])));
  const calls = [];
  let proof;
  const call = async (command, payload, statusOnly) => {
    calls.push(statusOnly);
    const { requestId } = f.commands().journal.status(command);
    proof = taskRefusal(command, requestId, f.host.sessionId, 1, 'busy');
    if (lost && !statusOnly) throw new Error('lost');
    return proof;
  };
  const send = () => f.commands().send(task.taskId, call);
  if (lost) {
    await assert.rejects(send(), { code: 'dsh/result-unknown' });
    await assert.rejects(append(f, task, 'n'));
  } else assert.deepEqual(await send(), proof);
  f.open();
  assert.deepEqual(await send(), proof);
  assert.deepEqual(await send(), proof);
  assert.deepEqual(calls, lost ? [false, true] : [false]);
  const get = taskRefusalSupported => f.service().handle(f.scope, 'bot/task/get', {taskId: task.taskId}, f.sources, {
    tasksViewSupported: true, taskRefusalSupported, canExecute: true,
    resolveHost: () => ({grantEpoch: 2, switchRevision: 1, online: true}),
  });
  const detail = await get(true);
  assert.match(detail.task.summary, /未执行/);
  assert.equal(detail.task.needsVerification, false);
  assert.equal(detail.commands.at(-1).refusal, 'busy');
  assert.equal((await get(false)).task.latestCommand.refusal, undefined);
  await assert.rejects(append(f, task, 'n'));
  const preview = await reprepare(f, task, ['m'], 'retry');
  assert.equal(preview.taskId, task.taskId);
  await assert.rejects(send());
  const approved = await f.confirm(preview, 'retry-approved');
  const delivered = [];
  await sendTo(f, approved, delivered);
  assert.deepEqual(delivered, [f.messages.get('m').text]);
});

test('P5 refusal: a takeover still requires positive idle evidence on the first real submission', async t => {
  const { taskRefusal } = await import('@dsh-mobile/protocol/task-journal');
  const {f, actor, preview} = await expiredBinding(t);
  const task = await f.confirm(preview, 'takeover', actor);
  Object.assign(f.scope, actor);
  await f.commands().send(task.taskId, async c => taskRefusal(c, f.commands().journal.status(c).requestId, f.host.sessionId, 1, 'busy'));
  await f.confirm(await reprepare(f, task, ['n','o']), 'again');
  f.open();
  f.host.running = true;
  const delivered = [];
  await assert.rejects(sendTo(f, task, delivered), changed);
  assert.deepEqual(delivered, []);
});

test('history rejects substituted context identities and missing command heads', async t => {
  const f = fixture(t);
  const context = await f.build();
  const preview = await f.prepare(context);
  await f.confirm(preview);
  const db = f.database();
  const {owner,data} = db.prepare("SELECT owner,data FROM task_records WHERE kind='task'").get();
  const task = JSON.parse(data);
  const history = () => f.service().history(owner, task);
  assert.deepEqual(history(), []);
  db.exec('SAVEPOINT tamper');
  db.exec(`UPDATE task_records SET data=json_set(data,'$.contextId','different') WHERE kind='context'`);
  assert.throws(history);
  db.exec("ROLLBACK TO tamper; DELETE FROM task_records WHERE kind='commandHead'");
  assert.throws(history);
});

test('malformed legacy metadata cannot block another owner from opening the service', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE task_records(owner TEXT,kind TEXT,id TEXT,data TEXT,PRIMARY KEY(owner,kind,id)) STRICT');
  for (const kind of ['command','prepared','receipt']) db.prepare('INSERT INTO task_records VALUES(?,?,?,?)').run('bad',kind,'x','{');
  const service = new TaskService({db});
  const task = { taskId:'id', contextId:'ctx' };
  assert.throws(() => service.history('bad',task));
  assert.equal(db.prepare('SELECT count(*) n FROM task_records').get().n,3);
});

test('index creation failure stops startup and preserves legacy rows', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  new TaskService({db});
  db.exec(`DROP INDEX task_command_by_task;
    INSERT INTO task_records VALUES('old','command','id','{}');
    PRAGMA query_only=ON`);
  assert.throws(() => new TaskService({db}), /readonly/);
  assert.equal(db.prepare('SELECT data FROM task_records WHERE owner=?').get('old').data,'{}');
  db.exec('PRAGMA query_only=OFF');
  new TaskService({db});
  assert.equal(db.prepare('SELECT count(*) n FROM task_records').get().n,1);
});
