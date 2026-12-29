import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { compileFunction } from "node:vm";
import ts from "typescript";
import * as tasks from "../src/store/home-tasks.ts";
import { emptyComputers } from "../src/store/platform-computers.ts";
import { activeHostOverview } from "../src/store/host-home-tasks.ts";
import { hostTargetKey } from "../src/store/notification-prefs.ts";
import { connectShared, fixture as sharedHost, ok } from "./platform-business-harness.mjs";

const source = readFileSync(new URL("../src/ui/hooks/useHomeTasks.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
const load = compileFunction(outputText, ["require", "exports", "setTimeout", "clearTimeout"]);

// Run the production hook and its cleanup functions with a controlled clock and deferred read responses.
function fixture() {
  let cursor = 0;
  const slots = [], effects = [], timers = new Map();
  const useRef = current => slots[cursor++] ??= { current };
  function useMemo(create, deps) {
    const slot = useRef({}).current;
    if (!slot.deps || deps.some((value, i) => !Object.is(slot.deps[i], value))) {
      slot.deps = deps;
      slot.value = create();
    }
    return slot.value;
  }
  const react = { useRef, useMemo, useSyncExternalStore: (_, read) => read(), useCallback: (fn, deps) => useMemo(() => fn, deps),
    useState(value) { const ref = useRef(value); return [ref.current, next => { ref.current = typeof next === "function" ? next(ref.current) : next; }]; },
    useEffect(fn, deps) {
      const last = useRef();
      useMemo(() => effects.push(() => { last.current?.(); last.current = fn(); }), deps);
    } };
  const modules = { react, "home-tasks.ts": tasks, "platform-business.ts": { activeHostOverview }, "notification-prefs.ts": { hostTargetKey } };
  const exports = {};
  load(id => modules[id.split("/").at(-1)], exports, (fn, ms) => { timers.set(fn, ms); return fn; }, fn => timers.delete(fn));
  const f = { bots: [], hosts: [], details: [], scope: "grant-1", now: 1 };
  const pending = (list, props) => new Promise((resolve, reject) => list.push({ ...props, resolve, reject }));
  const input = { enabled: true, hasWorkbench: false, accountId: "u", registrationId: "r", epoch: 1, unread: {},
    client: { sampleTrustedTime: () => ({ now: f.now }) },
    directory: { ...emptyComputers(), rows: [{ hostId: "h", mode: "shared", status: "enabled", approval: "approved", pendingModeOperationId: null }] },
    business: { getSnapshot: () => undefined, readHostOverview: args => pending(f.hosts, args), readHostTaskDetail: args => pending(f.details, args),
      subscribeSessionRetirement(listener) { f.retire = listener; return () => { f.retire = undefined; }; } },
    botStore: { getSnapshot: () => ({ directoryStatus: "ready" }), homeTaskScope: () => f.scope,
      readHomeTasks: (signal, publish) => pending(f.bots, { signal, publish }) } };
  return Object.assign(f, { input,
    render() {
      cursor = 0;
      const state = exports.useHomeTasks(input);
      for (const fn of effects.splice(0)) fn();
      return state;
    },
    expire() { for (const [fn, ms] of timers) if (ms === 90_000) { timers.delete(fn); fn(); } },
  });
}

const sourceA = { key: "bot:a", label: "Bot", status: "partial", items: [{ key: "one", sourceKey: "bot:a", bucket: "running", updatedAt: 1 }] };

test("CET-031 纯 Bot 不连电脑，临时摘要到期后可刷新，退后台不接收迟到结果", async () => {
  const f = fixture();
  assert.equal(f.render().busy, true);
  f.bots[0].resolve([sourceA]);
  await setImmediate();
  assert.equal(f.render().snapshot.items.length, 1);
  assert.equal(f.bots.length, 1);
  f.expire();
  const expired = f.render();
  assert.equal(expired.busy, false);
  assert.equal(expired.snapshot.sources[0].status, "unavailable");
  assert.equal(expired.snapshot.items.length, 0);
  expired.requestRefresh();
  f.render();
  f.bots[1].publish([sourceA]);
  assert.equal(f.render().snapshot.items.length, 1);
  f.input.enabled = false;
  assert.equal(f.render().snapshot.items.length, 0);
  assert.equal(f.bots[1].signal.aborted, true);
  f.bots[1].resolve([sourceA]);
  await setImmediate();
  f.input.enabled = true;
  assert.equal(f.render().snapshot.items.length, 0);
  assert.equal(f.bots.length, 3);
  assert.equal(f.hosts.length, 0);
});

test("CET-031 同授权刷新保留已读行，换授权立即清空，查询失败可再次读取", async () => {
  const f = fixture();
  f.render();
  f.bots[0].resolve([sourceA]);
  await setImmediate();
  f.render().requestRefresh();
  f.render();
  f.bots[1].publish([{ ...sourceA, status: "loading", items: [] }]);
  assert.equal(f.render().snapshot.items.length, 1);
  f.scope = "grant-2";
  assert.equal(f.render().snapshot.items.length, 0);
  f.bots[1].resolve([sourceA]);
  f.bots[2].reject(new Error("offline"));
  await setImmediate();
  const failed = f.render();
  assert.equal(failed.busy, false);
  assert.equal(failed.snapshot.sources[0].status, "unavailable");
  assert.equal(failed.snapshot.items.length, 0);
});

test("CET-031 仅查看详情时读取原树，离开详情及撤权取消请求", async () => {
  const f = fixture();
  f.input.hasWorkbench = true;
  f.input.botStore = undefined;
  f.render();
  const run = { hostId: "h", sessionId: "s", updatedAt: 1, treeId: "t", status: "active" };
  f.hosts[0].resolve({ bindingId: "b", policyRevision: 2, runningSessions: [run], checkedAt: 1 });
  await setImmediate();
  const state = f.render();
  assert.equal(f.details.length, 0);
  state.onDetailChange(state.snapshot.items[0]);
  assert.equal(f.details[0].treeId, "t");
  state.onDetailChange();
  assert.equal(f.details[0].signal.aborted, true);
  f.details[0].resolve({ ...run, progressBps: 5400 });
  await setImmediate();
  assert.equal(f.render().snapshot.items[0].progressBps, undefined);
  state.onDetailChange(state.snapshot.items[0]);
  f.input.directory = { ...f.input.directory, denied: new Map([["h", {}]]) };
  assert.equal(f.render().snapshot.items.length, 0);
  assert.equal(f.details[1].signal.aborted, true);
  assert.equal(f.hosts.length, 1);
});

test("CET-031 仅看归档时，收到共享会话撤权立即移除首页、抽屉及电脑计数中的对应内容", async t => {
  const f = fixture();
  const host = sharedHost({ shared: true });
  const hostId = host.verifiedBinding.hostId;
  const { store, transport } = await connectShared(t, host, { rpc: ({ method, args }) => {
    if (method === "host/info") return ok({ caps: ["session/list", "pending/list"] });
    if (method === "session/list") return ok({ items: args.archived === "only" ? [] : [
      { sessionId: "retire", running: true }, { sessionId: "keep", running: true }] });
    if (method === "pending/list") return ok({ items: ["retire", "keep"].map(sessionId => ({ kind: "approval", agentId: "a",
      sessionId, pendingId: "p", createdAt: host.now, answerable: true, toolName: "read" })) });
    throw Error(method);
  } });
  await store.setArchivedFilter("only");
  Object.assign(f.input, { business: store, hasWorkbench: true, botStore: undefined, registrationId: host.registrationId,
    accountId: host.accountId, directory: { ...f.input.directory, rows: [{ ...f.input.directory.rows[0], hostId }] } });
  f.now = host.now;
  f.render();
  await setImmediate();
  const before = f.render();
  assert.equal(before.snapshot.items.length, 4);
  transport.sockets[0].push({ t: "session/access/revoked", sessionId: "retire" });
  const after = f.render();
  assert.deepEqual(after.snapshot.items.map(item => item.origin.sessionId), ["keep", "keep"]);
  assert.equal(after.overview.get(hostId).running, 1);
  assert.equal(after.overview.get(hostId).pending, 1);
  assert.equal(store.getSnapshot().archivedFilter, "only");
});

test("CET-031 跨电脑撤权只清原来源的会话，迟到的概览和详情不能恢复已清内容", async () => {
  const f = fixture();
  const directory = f.input.directory;
  Object.assign(f.input, { hasWorkbench: true, botStore: undefined,
    directory: { ...directory, rows: [...directory.rows, { ...directory.rows[0], hostId: "second" }] } });
  const result = hostId => {
    const row = { hostId, sessionId: "same", updatedAt: 1, sessionTitle: "同名" };
    return { bindingId: hostId, policyRevision: 2, runningSessions: [row], checkedAt: 1,
      recentTurns: [{ ...row, seq: 1, at: 1, outcome: "succeeded" }], pendingItems: [{ ...row, kind: "approval", pendingId: "p", createdAt: 1 }] };
  };
  f.render();
  for (const request of f.hosts) request.resolve(result(request.hostId));
  await setImmediate();
  const view = f.render();
  assert.equal(view.snapshot.items.length, 6);
  view.onDetailChange(view.snapshot.items.find(item => item.origin.hostId === "second" && item.bucket === "running"));
  view.requestRefresh();
  f.render();
  for (const request of f.hosts.slice(2)) request.resolve(result(request.hostId));
  f.retire("second", "same");
  assert.equal(f.details[0].signal.aborted, true);
  assert.equal(f.render().snapshot.items.length, 3);
  f.details[0].resolve({ hostId: "second", sessionId: "same", progressBps: 7500 });
  await setImmediate();
  const refreshed = f.render();
  assert.deepEqual(refreshed.snapshot.items.map(item => item.origin.hostId), ["h", "h", "h"]);
  assert.equal(refreshed.overview.get("second").pending, undefined);
  assert.equal(refreshed.overview.get("second").running, undefined);
  f.input.enabled = false;
  f.render();
  assert.equal(f.retire, undefined);
});
