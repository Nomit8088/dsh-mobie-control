// P7 authorization regressions over the real `/bot/v1` protocol (independent review findings): legacy
// sessions and schedules/topic lists/turn replay, owner-only spaces, private Skills and instructions in
// spaces, general-only unassigned topics, main-topic rules, task RPC main-topic check, Notion OAuth
// routes and knowledge purge. Synthetic data, loopback and temp dirs only.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import {
  BOT_CAP_CORE,
  BOT_CAP_DSH_DISPATCH,
  BOT_CAP_MANAGED_SKILLS,
  BOT_CAP_SCHEDULES,
  BOT_CAP_SKILLS,
  BOT_CAP_TASKS,
  BOT_CAP_TASKS_VIEW,
  BOT_CAP_TASK_QUEUE,
  BOT_CAP_THREADS,
} from "@dsh-mobile/protocol";
import { BotSpaceRouter, BotSpaceStore, BotThreadStore } from "../lib/index.js";
import { appClientFor, connectWs, createTaskServerFixture } from "./p456-transport-fixture.mjs";
import { LEGACY_CAPS, MARK, SPACES, SPACE_CAPS, createSpaceTransportFixture, toolOutputs, visible } from "./p7-transport-fixture.mjs";

const SCHED = `${MARK.dev}-SCHED`;

async function newTopic(client, title) {
  const res = await client.rpc("bot/thread/create", title === undefined ? {} : { title });
  assert.equal(res.ok, true, JSON.stringify(res.error));
  return res.value.thread.threadId;
}

async function boundTopics(t, options = {}) {
  const f = await createSpaceTransportFixture(t, options);
  const caps = options.schedules ? [...SPACE_CAPS, BOT_CAP_SCHEDULES] : SPACE_CAPS;
  const { client } = await f.connect(caps);
  const personal = await newTopic(client, "个人话题");
  const dev = await newTopic(client, "研发话题");
  const p = await f.turn(client, { threadId: personal, text: `健身计划 ${MARK.personal}`, spaceTarget: SPACES.personal });
  assert.equal(p.terminal?.status, "completed", JSON.stringify(p.res.error ?? p.terminal?.error));
  const d = await f.turn(client, { threadId: dev, text: `发布排查 ${MARK.dev}`, spaceTarget: SPACES.dev });
  assert.equal(d.terminal?.status, "completed", JSON.stringify(d.res.error ?? d.terminal?.error));
  return { f, client, personal, dev, caps };
}

async function subscribeFrames(client, args) {
  const res = await client.rpc("bot/turn/subscribe", args);
  const frames = [];
  if (!res.ok) return { res, frames };
  for (;;) {
    const frame = await client.waitForFrame(fr => fr.t !== "res", 1_000).catch(() => null);
    if (!frame) break;
    frames.push(frame);
    if (frame.t === "bot/turn/terminal") break;
  }
  return { res, frames };
}

test("legacy sessions never read or change schedules of bound topics (RPC and model tools)", { timeout: 90_000 }, async t => {
  const { f, client, dev } = await boundTopics(t, { schedules: true });
  const created = await client.rpc("bot/schedule/create", {
    threadId: dev, name: "研发巡检", prompt: `检查发布 ${SCHED}`, cron: "0 9 * * *", timezone: "Asia/Shanghai",
  });
  assert.equal(created.ok, true, JSON.stringify(created.error));
  const scheduleId = created.value.schedule.scheduleId;
  // The spaces session still sees and manages it.
  assert.ok(JSON.stringify((await client.rpc("bot/schedule/list", {})).value).includes(SCHED));

  const { client: legacy } = await f.connect([...LEGACY_CAPS, BOT_CAP_SCHEDULES]);
  const listed = await legacy.rpc("bot/schedule/list", {});
  assert.equal(listed.ok, true, JSON.stringify(listed.error));
  assert.equal(JSON.stringify(listed.value).includes(SCHED), false);
  for (const [method, args] of [
    ["bot/schedule/update", { scheduleId, name: "改名" }],
    ["bot/schedule/pause", { scheduleId }],
    ["bot/schedule/delete", { scheduleId }],
    ["bot/schedule/create", { threadId: dev, name: "x", prompt: "x", cron: "0 9 * * *", timezone: "Asia/Shanghai" }],
  ]) {
    const res = await legacy.rpc(method, args);
    assert.equal(res.error?.code, "permission/denied", method);
  }
  assert.equal(f.ledger.getScheduleOwner(scheduleId)?.status, "active");

  const turn = await f.turn(legacy, { text: "列出我的定时任务" }, { plan: [["bot_schedule_list", {}]] });
  assert.equal(turn.terminal?.status, "completed", JSON.stringify(turn.res.error ?? turn.terminal?.error));
  assert.equal(JSON.stringify(toolOutputs(turn.calls)).includes(SCHED), false);
  assert.equal(visible(turn.calls).includes(SCHED), false);
});

test("legacy sessions do not list bound topics and cannot update, clear or delete them", { timeout: 60_000 }, async t => {
  const { f, personal, dev } = await boundTopics(t);
  const { client: legacy } = await f.connect(LEGACY_CAPS);
  const list = await legacy.rpc("bot/thread/list", {});
  assert.equal(list.ok, true, JSON.stringify(list.error));
  const ids = list.value.threads.map(thread => thread.threadId);
  assert.equal(ids.includes(personal) || ids.includes(dev), false);
  assert.equal(ids.some(id => id.startsWith("ctx_")), false);
  assertNoMarker(JSON.stringify(list.value), [MARK.personal, MARK.dev, "个人话题", "研发话题"]);
  for (const [method, args] of [
    ["bot/thread/update", { threadId: dev, title: "x" }],
    ["bot/thread/clear", { threadId: dev }],
    ["bot/thread/delete", { threadId: dev }],
  ]) {
    const res = await legacy.rpc(method, args);
    assert.equal(res.error?.code, "permission/denied", method);
  }
  assert.equal(f.ledger.spaces.threadScope(f.botId, f.accountId, dev)?.spaceId, SPACES.dev);
});

function assertNoMarker(text, markers) {
  for (const marker of markers) assert.equal(text.includes(marker), false, marker);
}

test("bot/turn/subscribe never replays a bound or revoked space's turn to a session that may not see it", { timeout: 60_000 }, async t => {
  const { f, client, personal, dev } = await boundTopics(t);
  const p = await f.turn(client, { threadId: personal, text: "今天练什么" });
  assert.equal(p.terminal.status, "completed");
  const d = await f.turn(client, { threadId: dev, text: "继续排查" });
  assert.equal(d.terminal.status, "completed");

  const { client: legacy } = await f.connect(LEGACY_CAPS);
  const named = await legacy.rpc("bot/turn/subscribe", { turnId: p.terminal.turnId });
  assert.equal(named.error?.code, "permission/denied");
  const latest = await subscribeFrames(legacy, {});
  assert.equal(latest.res.ok, true);
  assert.equal(latest.res.value.turnId, null);
  assert.equal(latest.frames.length, 0);

  // Spaces session: allowed while the space is granted; the named topic must be the turn's own.
  const { client: modern } = await f.connect();
  const ok = await subscribeFrames(modern, { turnId: d.terminal.turnId, threadId: dev });
  assert.equal(ok.res.value.turnId, d.terminal.turnId);
  const mismatched = await modern.rpc("bot/turn/subscribe", { turnId: d.terminal.turnId, threadId: personal });
  assert.equal(mismatched.error?.code, "permission/denied");

  await f.resign(state => { state.dev = false; });
  const revoked = await modern.rpc("bot/turn/subscribe", { turnId: d.terminal.turnId, threadId: dev });
  assert.equal(revoked.error?.code, "permission/denied");
  const stillPersonal = await subscribeFrames(modern, { turnId: p.terminal.turnId, threadId: personal });
  assert.equal(stillPersonal.res.value.turnId, p.terminal.turnId);
});

test("turns routed to a space get no free-text instructions or private Skills; legacy turns keep them", { timeout: 60_000 }, async t => {
  const { f, client, personal } = await boundTopics(t);
  const profile = f.ledger.getPersonalSettingsProfile(f.botId, f.accountId);
  f.ledger.setPersonalSettingsProfile(f.botId, f.accountId, { expectedRevision: profile.revision, instructions: `研发规范 ${MARK.dev}-instr` });
  f.ledger.skills.upsert(f.accountId, {
    slug: "kingeye-release", source: "manual", name: "Kingeye 发布", description: `发布流程 ${MARK.dev}-skill`,
    tags: [], requiredConnectors: [], content: `# 发布\n内部步骤 ${MARK.dev}-skillbody`,
  });
  const routed = await f.turn(client, { threadId: personal, text: "今天怎么安排" }, { plan: [["bot_skill_read", { slug: "kingeye-release" }]] });
  assert.equal(routed.terminal.status, "completed", JSON.stringify(routed.terminal.error));
  assertNoMarker(visible(routed.calls), [`${MARK.dev}-instr`, `${MARK.dev}-skill`, `${MARK.dev}-skillbody`]);

  const { client: legacy } = await f.connect(LEGACY_CAPS);
  const plain = await f.turn(legacy, { text: "普通聊天" });
  const text = visible(plain.calls);
  assert.ok(text.includes(`${MARK.dev}-instr`) && text.includes(`${MARK.dev}-skill`));
});

test("the main topic stays general: no binding, no temporary context", { timeout: 60_000 }, async t => {
  const f = await createSpaceTransportFixture(t);
  const { client, accepted } = await f.connect();
  const main = accepted.context.threadId;
  const bind = await f.turn(client, { threadId: main, text: `主话题 ${MARK.personal}`, spaceTarget: SPACES.personal });
  assert.equal(bind.res.error?.code, "permission/denied");
  assert.equal(f.ledger.spaces.threadScope(f.botId, f.accountId, main), null);
  const resolve = await client.rpc("bot/space/resolve", { threadId: main, messageId: "user:m1", explicitTarget: SPACES.dev });
  assert.equal(resolve.error?.code, "permission/denied");
  // Ordinary chat on the main topic still works for both kinds of client.
  assert.equal((await f.turn(client, { text: "普通聊天" })).terminal.status, "completed");
  const { client: legacy } = await f.connect(LEGACY_CAPS);
  assert.equal((await f.turn(legacy, { text: "普通聊天" })).terminal.status, "completed");
});

test("derived policies follow signed content even when revisions stay the same", { timeout: 60_000 }, async t => {
  const f = await createSpaceTransportFixture(t);
  const before = f.runtime.spaces.policy(f.accountId, f.botId);
  assert.equal(before.spaces.find(s => s.spaceId === SPACES.dev).egress, true);
  await f.resign(state => { state.devEgress = false; }, { keepRevisions: true });
  const after = f.runtime.spaces.policy(f.accountId, f.botId);
  assert.equal(after.revision, before.revision);
  assert.equal(after.spaces.find(s => s.spaceId === SPACES.dev).egress, false);
});

test("spaces serve only the Bot owner, for every kind of space", () => {
  const db = new DatabaseSync(":memory:");
  const threads = new BotThreadStore(db);
  const store = new BotSpaceStore(db);
  const policy = (accountId, botId) => ({
    platformId: "plat", nodeId: "node", accountId, botId, ownerAccountId: "acc_owner", revision: 1,
    spaces: [
      { spaceId: "space_rd", kind: "technical", revision: 1, enabled: true, egress: false, resources: [] },
      { spaceId: "space_biz", kind: "business", revision: 1, enabled: true, egress: false, resources: [] },
    ],
    bindings: [],
  });
  const router = new BotSpaceRouter({ store, threads, policy });
  for (const accountId of ["acc_other", "acc_owner"]) {
    const thread = threads.createThread("bot_owner", accountId, "t");
    const actor = () => ({ platformId: "plat", nodeId: "node", accountId, botId: "bot_owner", threadId: thread.threadId,
      sessionId: "s1", private: true, capability: true, connectors: true });
    const allowed = ["space_rd", "space_biz"].map(spaceId => router.allowedSpace(actor(), spaceId) !== undefined);
    assert.deepEqual(allowed, accountId === "acc_owner" ? [true, true] : [false, false], accountId);
    if (accountId === "acc_other") assert.throws(() => router.bindThread(actor, "space_rd"), { code: "permission/denied" });
  }
  // A non-private owner actor is refused too.
  const thread = threads.createThread("bot_owner", "acc_owner", "t2");
  assert.equal(router.allowedSpace({ platformId: "plat", nodeId: "node", accountId: "acc_owner", botId: "bot_owner",
    threadId: thread.threadId, sessionId: "s1", private: false, capability: true, connectors: true }, "space_rd"), undefined);
});

test("Notion OAuth start and callback reach the knowledge port with headers and the request cookie", { timeout: 60_000 }, async t => {
  const f = await createSpaceTransportFixture(t);
  const origin = new URL(f.url.replace(/^ws/, "http")).origin;
  const start = await fetch(`${origin}/oauth/notion/start?state=st_1`, { redirect: "manual" });
  assert.equal(start.status, 302);
  assert.equal(start.headers.get("location"), "https://notion.example.com/authorize");
  assert.match(start.headers.get("set-cookie") ?? "", /HttpOnly/);
  const callback = await fetch(`${origin}/oauth/notion/callback?state=st_1&code=c1`, { headers: { Cookie: "cetus_kb=abc" } });
  assert.equal(callback.status, 200);
  assert.equal(callback.headers.get("cache-control"), "no-store");
  assert.deepEqual(f.port.oauth, [{ kind: "start", state: "st_1" }, { kind: "callback", state: "st_1", cookie: "cetus_kb=abc" }]);
});

test("purging a Bot user's data also purges its knowledge state", { timeout: 60_000 }, async t => {
  const f = await createSpaceTransportFixture(t);
  await f.runtime.engine.purgeUserData(f.botId, f.accountId);
  assert.deepEqual(f.port.purged, [[f.botId, f.accountId]]);
});

test("task RPC main-topic paths refuse other topics; bound topics are never task sources", { timeout: 60_000 }, async t => {
  const f = await createTaskServerFixture(t, { taskQueue: true });
  const ws = connectWs(f.url);
  t.after(() => ws.close());
  await ws.waitOpen();
  const caps = [BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_SKILLS, BOT_CAP_MANAGED_SKILLS, BOT_CAP_DSH_DISPATCH, BOT_CAP_TASKS, BOT_CAP_TASKS_VIEW, BOT_CAP_TASK_QUEUE];
  const accepted = await ws.handshake(appClientFor(f), caps);
  assert.equal(accepted.t, "bot/accepted", JSON.stringify(accepted));
  assert.equal(accepted.context.taskQueue, true);
  const other = f.ledger.threads.createThread(f.scope.botId, f.scope.accountId, "other").threadId;
  const onOther = await ws.rpc("bot/task/queue/list", { threadId: other, taskId: "task_x" });
  assert.equal(onOther.error?.code, "dsh/target-changed");
  const onMain = await ws.rpc("bot/task/queue/list", { threadId: f.threadId, taskId: "task_x" });
  assert.notEqual(onMain.error?.code, "dsh/target-changed");
  // A topic bound to a space is refused by every task path.
  f.ledger.spaces.bindThread(f.scope.botId, f.scope.accountId, other, "space_any");
  const bound = await ws.rpc("bot/task/resolve", { threadId: other, messageIds: ["m1"] });
  assert.equal(bound.error?.code, "permission/denied");
});
