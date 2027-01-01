import { createCoreScheduleTools } from "../lib/capabilities/registry.js";
import { DEFAULT_BOT_ACCOUNT_QUOTAS } from "@dsh-mobile/protocol";
import { z } from "zod";
import { BotDshDispatch } from "../lib/dsh-dispatch.js";
import { createDshDispatchTools, flattenDshActionBranches, getDshActionBranches } from "../lib/capabilities/dsh-dispatch.js";
import { ActionTools } from "../lib/engine/action-tools.js";
import { estimateTextTokens } from "../lib/memory-guard.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveModelContextWindow } from "../lib/engine/mastra-engine.js";
import { DISPATCH_CONTEXT_RULES } from "../lib/dispatch-config-service.js";
import { setup } from "./p2-engine-fixture.mjs";
import { IDS } from "./p7-fixture.mjs";

const system = call => call.prompt.find(m => m.role === "system").content;
const threadFor = f => f.ledger.threads.createThread(IDS.botId, IDS.accountId, "CET-67").threadId;

for (const stablePrefix of [undefined, false]) test(`engine stablePrefix=${stablePrefix}`, async t => {
  const { f, turn } = await setup(t, { spaces: false, p2: stablePrefix === undefined ? undefined : { stablePrefix } });
  const { calls } = await turn(threadFor(f), "你好");
  const prompt = system(calls[0]);
  assert.match(prompt, /Current UTC date:/);
  assert.match(prompt, /Memory Context/);
  assert.equal(prompt.indexOf("Current UTC date:") > prompt.indexOf("Memory Context"), stablePrefix !== false);
});

test("context window: explicit override, terminal capacity only, bounded inference", () => {
  const resolve = (id, overrides) => resolveModelContextWindow(id, overrides, 40_000);
  assert.equal(resolve("m@500k", { "m@500k": 2048 }), 2048);
  for (const [suffix, expected] of [["500k", 500000], ["128K", 128000], ["200k", 200000], ["1k", 4096], ["9999k", 1000000]]) {
    assert.equal(resolve(`provider/model@${suffix}`), expected);
  }
  for (const id of ["m@20261226", "m@4.1k", "m-128k", "m@128k-preview", "m@v3"]) assert.equal(resolve(id), 40000);
});

for (const override of [false, true]) test(`large window preserves complete constraints, override=${override}`, async t => {
  const modelId = "mock/p7-engine@128k";
  const { f, turn } = await setup(t, { spaces: false, modelId, memory: { hotWindowTokens: 40000, autoExtract: false },
    p2: { budget: true, dynamic: true, ...(override && { modelWindows: { [modelId]: 40000 } }) } });
  const thread = threadFor(f);
  const rules = ["甲", "乙", "丙"].map(c => `请勿透露以下内容${c.repeat(9000)}。`);
  for (const rule of rules.slice(0, 2)) assert.equal((await turn(thread, rule)).terminal.status, "completed");
  const { calls, terminal } = await turn(thread, rules[2]);
  if (override) {
    assert.equal(calls.length, 0);
    assert.equal(terminal.error.code, "turn/quota-exceeded");
  } else {
    assert.equal(terminal.status, "completed", terminal.error?.message);
    for (const rule of rules) assert.ok(JSON.stringify(calls[0].prompt).includes(rule));
  }
});

test("budget keeps both pinned tiers byte-stable ahead of recall and earlier constraints", async t => {
  const { f, turn } = await setup(t, { spaces: false, memory: { autoExtract: false, hotWindowTokens: 40000, pinnedBudgetTokens: 1800 }, p2: { budget: true } });
  const thread = threadFor(f);
  const item = { accountId: IDS.accountId, actor: "user", category: "fact", pinned: true };
  f.ledger.memories.upsert({ ...item, scope: "account", content: "固定账号偏好" });
  f.ledger.memories.upsert({ ...item, scope: "bot", botId: IDS.botId, content: "固定项目偏好" });
  for (const tag of ["alpha", "beta"]) f.ledger.memories.upsert({ ...item, scope: "bot", botId: IDS.botId,
    pinned: false, tags: [tag], content: `${tag} 项目资料` });
  const rule = "永远别公开我的手机号。";
  await turn(thread, rule);
  for (let i = 0; i < 4; i++) await turn(thread, `旧话题 ${i}`);
  const prefixes = [];
  for (const tag of ["alpha", "beta"]) {
    const { calls } = await turn(thread, `查一下 ${tag} 进度`);
    const prefix = system(calls[0]);
    const tail = JSON.stringify(calls[0].prompt.findLast(m => m.role === "user").content);
    assert.doesNotMatch(prefix, /Turn Recalled Memory|Earlier Thread Summary/);
    assert.match(tail, /Turn Recalled Memory/);
    assert.match(prefix, /固定账号偏好/);
    assert.match(prefix, /固定项目偏好/);
    assert.ok(tail.includes(`${tag} 项目资料`));
    assert.ok(tail.includes("Earlier Thread Summary") && tail.includes(rule));
    prefixes.push(Buffer.from(prefix));
  }
  assert.deepEqual(prefixes[0], prefixes[1]);
});

for (const [adapter, allowed, dynamic] of [["", "chat", true], ["", "responses", false], ["responses", "responses", true],
  ["responses", "chat", false], [null, "chat", false]]) test(`provider ${adapter ?? "unknown"} with ${allowed} allowlist`, async t => {
  const { f, turn } = await setup(t, { spaces: false, adapter, p2: { dynamic: true, adapters: [allowed] } });
  const { calls } = await turn(threadFor(f), "今天好累");
  assert.equal(calls[0].tools.includes("bot_schedule_list"), !dynamic);
});

test("verified turn permits direct status answers and distinguishes file declarations from delivery", () => {
  assert.match(DISPATCH_CONTEXT_RULES, /result=succeeded and verification=matched.*failed\/cancelled\/interrupted.*without calling `bot_dsh_read`/);
  assert.match(DISPATCH_CONTEXT_RULES, /running or unverified.*live session details or logs/);
  assert.match(DISPATCH_CONTEXT_RULES, /only this run.*Never infer overall task completion, delivery or readability.*declarations only/);
  assert.match(DISPATCH_CONTEXT_RULES, /unknown file list, stale or offline/);
  assert.doesNotMatch(DISPATCH_CONTEXT_RULES, /complete unless|verified terminal task/);
});

const mac = `h_${"a".repeat(32)}`, office = `h_${"b".repeat(32)}`, denied = `h_${"c".repeat(32)}`;
const action = "preflight_dispatch";
const session = { context: { dshDispatch: true }, scope: { permissions: { dshDispatch: true } } };
function fixture() {
  const hosts = [mac, office, denied].map((hostId, i) => ({ hostId, displayName: ["Dev Mac", "Dev PC", "Private"][i], displayAlias: `Desk${i}`, grantEpoch: 1 }));
  const allowed = new Set([mac, office]), controller = new AbortController(), calls = [], offline = new Set();
  const service = new BotDshDispatch({
    ledger: { getDshDispatchSettings: () => ({ enabled: true, revision: 1 }) },
    admission: { checkRuntimeAccess: () => ({ allowed: true }), getAccountPolicy: () => ({ status: "enabled", permissions: session.scope.permissions, dshHosts: hosts }) },
  });
  const data = {
    "workspace/list": { items: [{ workspaceId: "w1", title: "Cetus", path: "/hidden" }, { workspaceId: "w2", title: "Other", path: "/secret" }] },
    "session/list/page": { items: [{ workspaceId: "w1", sessionId: "s1", title: "Recent" }], hasMore: false },
    "pending/snapshot": { items: [] },
    "dispatch/catalog": { models: [{ id: "model" }], partial: false },
  };
  service.withHost = async (_, host, revision, signal, run) => {
    calls.push([host.hostId, "connect"]);
    if (offline.has(host.hostId)) throw Error("offline");
    return run({ request: async (method, args) => {
      calls.push([host.hostId, method, args]);
      if (!data[method]) throw Error("private diagnostic");
      return data[method];
    } });
  };
  service.configCatalog = async (_, { target }) => {
    calls.push([target.hostId, "dispatch/catalog", target]);
    if (!data["dispatch/catalog"]) throw Error("private diagnostic");
    return { catalog: data["dispatch/catalog"] };
  };
  const { tools } = createDshDispatchTools({ service, session, signal: controller.signal, hosts: allowed });
  const run = (args = {}) => service.read(session, { action, ...args }, controller.signal, allowed);
  return { run, tools, service, calls, allowed, offline, data, hosts, controller };
}
test("preflight strict flat schema stays compact and pins authorized targets across projections", async t => {
  const { tools, allowed, calls } = fixture();
  const schema = tools.bot_dsh_read.inputSchema;
  const previous = flattenDshActionBranches(getDshActionBranches(schema).filter(b => b.shape.action.value !== action));
  const size = s => estimateTextTokens(JSON.stringify(z.toJSONSchema(s, { io: "input" })));
  const delta = size(schema) - size(previous);
  t.diagnostic(`preflight schema ${size(previous)} -> ${size(schema)} estimated tokens (+${delta})`);
  assert.ok(delta > 0 && delta <= 60);
  for (const key of ["hostQuery", "workspaceQuery"]) {
    assert.equal(schema.parse({ action, [key]: " x " })[key], "x");
    for (const value of [" ", "x".repeat(129)]) assert.equal(schema.safeParse({ action, [key]: value }).success, false);
    assert.equal(schema.safeParse({ action: "list_hosts", [key]: "x" }).success, false);
  }
  for (const args of [{ cwd: "/" }, { hostId: "bad" }, { sessionId: "/" }, { workspaceId: "/" }]) assert.equal(schema.safeParse({ action, ...args }).success, false);
  const project = (text, dynamic) => new ActionTools().project(tools, text, "scope", dynamic, undefined, allowed);
  for (const [text, intent] of [["你好"], ["创建会话", "create"], ["按刚才确认的方案开发", "continue"], ["修改登录页面", "dispatch"]]) {
    const projected = project(text, !!intent);
    if (intent) assert.equal(projected.intent, intent);
    const read = projected.tools.bot_dsh_read;
    assert.ok(read.inputSchema.safeParse({ action }).success);
    assert.ok(read.inputSchema.safeParse({ action, hostId: mac }).success);
    await assert.rejects(read.execute({ action, hostId: denied }), { code: "permission/denied" });
  }
  const locked = project(`${mac} workspaceId=w1 sessionId=s1`, false).tools.bot_dsh_read.inputSchema;
  const pinned = { action, hostId: mac, workspaceId: "w1", sessionId: "s1" };
  assert.ok(locked.safeParse(pinned).success);
  for (const override of [{ hostId: undefined }, { hostId: office }, { workspaceId: "w2" }, { sessionId: "s2" }]) assert.equal(locked.safeParse({ ...pinned, ...override }).success, false);
  assert.equal(calls.length, 0);
});
test("preflight never dials excluded hosts or fans out across ambiguous targets", async () => {
  const { run, calls } = fixture();
  await assert.rejects(run({ hostId: denied }), { code: "permission/denied" });
  assert.equal((await run({ hostQuery: "private" })).partial, true);
  assert.equal(calls.length, 0);
  for (const args of [{}, { hostQuery: "dev" }]) {
    const result = await run(args);
    assert.equal(result.ambiguousHost, true);
    assert.deepEqual(result.hosts.map(h => h.hostId), [mac, office]);
    assert.equal(result.selectedHost, undefined);
  }
  assert.deepEqual(calls, [[mac, "connect"], [office, "connect"]]);
  const result = await run({ hostQuery: "DESK0" });
  assert.ok(result.ambiguousWorkspace);
  assert.equal(result.selectedWorkspace, undefined);
  assert.equal((await run({ hostId: mac, workspaceQuery: "absent" })).partial, true);
  assert.ok(calls.every(([, m]) => ["connect", "workspace/list"].includes(m)));
  assert.doesNotMatch(JSON.stringify(result), /hidden|secret/);
});
test("preflight matches aliases, IDs and titles, reads in parallel and passes continuation session", async () => {
  const { run, calls, data, service } = fixture();
  let release;
  data["session/list/page"] = new Promise(resolve => { release = resolve; });
  const catalog = service.configCatalog;
  service.configCatalog = (...args) => {
    release({ items: Array.from({ length: 12 }, (_, i) => ({ sessionId: `s${i}`, workspaceId: "w1" })), hasMore: false });
    return catalog(...args);
  };
  const result = await run({ hostQuery: "mAC", workspaceQuery: "ETU", sessionId: "s1" });
  assert.equal(result.selectedHost.hostId, mac);
  assert.equal(result.selectedWorkspace.workspaceId, "w1");
  assert.equal(result.sessions.length, 8);
  assert.ok(result.partial && result.warnings.length);
  assert.equal(result.modelCatalog.models[0].id, "model");
  assert.ok(calls.every(([h]) => h === mac));
  assert.deepEqual(calls.find(([, m]) => m === "dispatch/catalog")[2], { hostId: mac, workspaceId: "w1", mode: "continue", route: "ordinary", sessionId: "s1" });
  const create = fixture();
  create.allowed.delete(office);
  create.data["workspace/list"].items.pop();
  const ok = await create.run();
  assert.equal(ok.partial, false);
  assert.equal(ok.sessions[0].title, "Recent");
  assert.equal(create.calls.find(([, m]) => m === "dispatch/catalog")[2].mode, "create");
});
test("preflight handles offline hosts, incomplete workspace lists and independent read failures", async () => {
  const { run, offline, data, calls } = fixture();
  offline.add(office);
  const onlyOnline = await run({ workspaceId: "w1" });
  assert.equal(onlyOnline.selectedHost.hostId, mac);
  assert.ok(onlyOnline.partial && onlyOnline.warnings.includes("host_offline"));
  const unavailable = await run({ hostId: office });
  assert.ok(unavailable.partial && unavailable.warnings.length && !unavailable.selectedHost);
  assert.ok(calls.every(([h, m]) => h !== office || m === "connect"));
  for (const failed of ["workspace/list", "session/list/page", "dispatch/catalog"]) {
    const saved = data[failed];
    delete data[failed];
    const result = await run({ hostId: mac, workspaceId: "w1" });
    assert.ok(result.partial && result.warnings.length);
    assert.doesNotMatch(JSON.stringify(result), /private diagnostic/);
    assert.equal(!!result.modelCatalog, failed === "session/list/page");
    assert.equal(!!result.sessions, failed === "dispatch/catalog");
    data[failed] = saved;
  }
  for (const catalog of [{ models: [] }, { models: [{}], partial: true }]) {
    data["dispatch/catalog"] = catalog;
    assert.ok((await run({ hostId: mac, workspaceId: "w1" })).partial);
  }
  data["workspace/list"].truncated = true;
  const partial = await run({ hostId: mac, workspaceId: "w1" });
  assert.ok(partial.partial && !partial.selectedWorkspace && !partial.sessions);
});
test("preflight rejects stale grants and cancellation even when another read succeeds", async () => {
  const mixed = fixture();
  mixed.offline.add(office);
  mixed.service.configCatalog = async () => { mixed.allowed.delete(office); throw Error("revoked"); };
  await assert.rejects(mixed.run({ workspaceId: "w1" }), { code: "dsh/target-changed" });
  for (const abort of [false, true]) {
    const { run, service, hosts, controller } = fixture();
    service.configCatalog = async () => {
      if (abort) controller.abort(); else hosts[0].grantEpoch++;
      throw Error("unavailable");
    };
    await assert.rejects(run({ hostId: mac, workspaceId: "w1" }), abort ? { name: "AbortError" } : { code: "dsh/target-changed" });
  }
});

test("schedule create accepts exactly one timing option and enforces one-off delay bounds independent of cron cadence quota", () => {
  const schema = minScheduleIntervalSec => createCoreScheduleTools({ quotas: { minScheduleIntervalSec } }, {}).bot_schedule_create.inputSchema;
  const input = schema(DEFAULT_BOT_ACCOUNT_QUOTAS.minScheduleIntervalSec);
  const cron = "0 9 * * *", runAt = Date.now() + 600_000, delaySeconds = 60;
  for (const timing of [{ cron }, { runAt }, { delaySeconds }, { delaySeconds: 600 }, { delaySeconds: 31_536_000 }]) {
    assert.ok(input.safeParse({ prompt: "check", ...timing }).success);
  }
  for (const timing of [{}, { cron, runAt }, { cron, delaySeconds }, { runAt, delaySeconds }, { cron, runAt, delaySeconds },
    { cron: " " }, ...[59, 60.5, 31_536_001, "60", null].map(delaySeconds => ({ delaySeconds }))]) {
    assert.equal(input.safeParse({ prompt: "check", ...timing }).success, false);
  }
});

test("relative reminder rejects invalid calls before confirmation and preserves the approved deadline under default quotas", async t => {
  let clock = Date.now();
  const { f, turn, engine, scope } = await setup(t, { spaces: false, engineOptions: { now: () => clock } });
  const thread = f.ledger.threads.createThread(IDS.botId, IDS.accountId, "Reminder").threadId;
  const delaySeconds = 600;
  const runAt = clock + delaySeconds * 1000;
  const plan = timing => [["bot_schedule_create", { prompt: "check", ...timing }]];
  const schedules = () => engine.listSchedules(scope(thread));
  for (const timing of [{ delaySeconds, runAt }, { delaySeconds, cron: "0 9 * * *" }, { delaySeconds: 59 }]) {
    const result = await turn(thread, "创建定时提醒", { plan: plan(timing) });
    assert.ok(result.calls[0].tools.includes("bot_schedule_create"));
    assert.equal(result.confirmations.length, 0);
    assert.deepEqual(await schedules(), []);
  }
  const { confirmations } = await turn(thread, "创建定时提醒", { plan: plan({ delaySeconds }), onApproval: async ({ confirmation }) => {
    assert.deepEqual(await schedules(), []);
    assert.equal(confirmation.argsPreview.runAt, runAt);
    assert.ok(confirmation.summary.includes(String(runAt)));
    clock += 15_000;
  } });
  assert.equal(confirmations.length, 1);
  const rows = await schedules();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].runAt, runAt);
  assert.equal(f.ledger.getScheduleOwner(rows[0].scheduleId).runAt, runAt);
});
