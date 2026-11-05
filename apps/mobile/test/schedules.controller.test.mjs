import test from "node:test";
import assert from "node:assert/strict";
import { createSchedulesController } from "../src/schedules/controller.ts";
import { createScheduleDraft, scheduleDraftArgs, scheduleDraftProblem, scheduleRuleLabel } from "../src/schedules/model.ts";

const caps = ["read", "history", "update", "delete", "pause", "resume", "run"].map(name => `schedule/${name}`);
const entry = (extra = {}) => ({ id: "schedule-1", sessionId: "session-1", title: "检查", prompt: "核对系统状态", kind: "daily",
  scheduledAt: "2030-01-01T01:00:00Z", time: "09:00:00.000", timeZone: "Asia/Shanghai", status: "active", ...extra });
const history = (extra = {}) => ({ id: "schedule-1", records: [], earlierRecordsUnavailable: false, earlierRecordsPruned: false, retention: { days: 30, records: 100 }, ...extra });
function deferred() { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }
function harness(overrides = {}) {
  const calls = [], listeners = new Set(); let sequence = 0;
  const client = { capabilities: caps, scheduleCatalog: async () => ({ schedules: [entry()] }), scheduleGet: async args => ({ schedule: entry(args) }),
    scheduleHistory: async () => history(), scheduleUpdate: async args => { calls.push(["update", args]); return { schedule: entry({ title: args.title, prompt: args.prompt }) }; },
    scheduleDelete: async args => { calls.push(["delete", args]); return { id: args.id, deleted: true }; },
    schedulePause: async args => { calls.push(["pause", args]); return { id: args.id, record: args.expected, status: "paused", changed: true }; },
    scheduleResume: async args => { calls.push(["resume", args]); return { id: args.id, record: args.expected, status: "active", changed: true }; },
    scheduleRun: async args => { calls.push(["run", args]); return { id: args.id, requestId: args.requestId, outcome: "accepted", messageId: "message-1", deliveredAt: "2030-01-01T01:00:01Z" }; },
    ...overrides };
  let state = { currentHostId: "host-1", hosts: [{ binding: { hostId: "host-1", bindingId: "binding-1" }, revoked: false }],
    phase: { kind: "ready", generation: 1, hostBootId: "boot-1" }, activeSessionId: "session-1", routes: [{ name: "sessions" }, { name: "schedules" }],
    deps: { client, crypto: { randomBytes: async length => new Uint8Array(length).fill(++sequence) } } };
  const store = { getState: () => state, subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); } };
  const controller = createSchedulesController(store);
  return { controller, client, calls, store, listeners, set(patch) { state = { ...state, ...patch }; for (const listener of listeners) listener(); },
    async load(row = entry()) { await controller.refresh(); await controller.select(row); },
    dispose() { controller.dispose(); assert.equal(listeners.size, 0); } };
}

test("schedule unknown, empty and unsupported remain different facts", async () => {
  const h = harness({ scheduleCatalog: async () => ({ schedules: [] }) });
  assert.equal(h.controller.getSnapshot().schedules, null);
  await h.controller.refresh(); assert.deepEqual(h.controller.getSnapshot().schedules, []); h.dispose();
  let invoked = false;
  const old = harness({ capabilities: undefined, scheduleCatalog: async () => { invoked = true; return { schedules: [] }; } });
  await old.controller.refresh(); assert.equal(invoked, false); assert.equal(old.controller.getSnapshot().schedules, null);
  assert.equal(old.controller.getSnapshot().capabilities.read, false); old.dispose();
  const missing = harness({ scheduleRun: undefined }); assert.equal(missing.controller.getSnapshot().capabilities.run, false); missing.dispose();
});

test("catalog failures preserve unknown and never fabricate empty", async () => {
  const h = harness({ scheduleCatalog: async () => { throw new Error("offline"); } });
  await h.controller.refresh(); assert.equal(h.controller.getSnapshot().schedules, null); assert.match(h.controller.getSnapshot().error, /读取计划失败/); h.dispose();
});

for (const change of ["host", "binding", "generation", "boot", "session", "offline", "route", "client", "revoked"]) {
  test(`schedule live ${change} retirement rejects an A→B→A late catalog and old confirmation`, async () => {
    const read = deferred(); const h = harness({ scheduleCatalog: () => read.promise });
    await h.controller.select(entry()); h.controller.requestAction("delete", h.controller.getSnapshot().selected);
    const confirmation = h.controller.getSnapshot().confirmation;
    const first = h.store.getState(); const pending = h.controller.refresh();
    const patch = change === "host" ? { currentHostId: "host-2" } : change === "binding" ? { hosts: [{ binding: { hostId: "host-1", bindingId: "binding-2" } }] } :
      change === "generation" ? { phase: { ...first.phase, generation: 2 } } : change === "boot" ? { phase: { ...first.phase, hostBootId: "boot-2" } } :
        change === "session" ? { activeSessionId: "session-2" } : change === "offline" ? { phase: { kind: "reconnecting" } } :
          change === "route" ? { routes: [{ name: "sessions" }] } : change === "client" ? { deps: { ...first.deps, client: { ...h.client } } } :
            { hosts: [{ ...first.hosts[0], revoked: true }] };
    h.set(patch); h.set(first); read.resolve({ schedules: [entry()] }); await pending;
    assert.equal(h.controller.getSnapshot().schedules, null); assert.equal(h.controller.getSnapshot().selected, null);
    await h.controller.confirm(confirmation); assert.deepEqual(h.calls, []); h.dispose();
  });
}

test("selection scope includes session and rejects late detail/history on same schedule id", async () => {
  const get = deferred(), past = deferred();
  const h = harness({ scheduleGet: args => args.sessionId === "session-1" ? get.promise : Promise.resolve({ schedule: entry({ sessionId: "session-2" }) }),
    scheduleHistory: args => args.sessionId === "session-1" ? past.promise : Promise.resolve(history()) });
  const first = h.controller.select(entry()); await h.controller.select(entry({ sessionId: "session-2" }));
  get.resolve({ schedule: entry({ title: "旧详情" }) }); past.resolve(history({ records: [{ scheduledAt: "2030-01-01T01:00:00Z", deliveredAt: "2030-01-01T01:00:01Z", messageId: "old" }] }));
  await first; assert.equal(h.controller.getSnapshot().selected.sessionId, "session-2"); assert.deepEqual(h.controller.getSnapshot().history.records, []); h.dispose();
});

for (const action of ["pause", "resume", "run", "delete"]) {
  test(`${action} requires explicit captured confirmation and sends one pure-record CAS`, async () => {
    const flight = deferred(); const h = harness();
    const row = entry({ status: action === "resume" ? "paused" : "active", lastDelivery: { scheduledAt: "2029-12-31T01:00:00Z", deliveredAt: "2029-12-31T01:00:01Z", messageId: "last" } });
    h.client[`schedule${action[0].toUpperCase()}${action.slice(1)}`] = async args => { h.calls.push([action, args]); return flight.promise; };
    await h.load(row); // authoritative get agrees with the catalog record below
    h.client.scheduleGet = async () => ({ schedule: row }); await h.controller.refreshDetail();
    h.controller.requestAction(action, row); assert.equal(h.calls.length, 0);
    const confirmation = h.controller.getSnapshot().confirmation; assert.ok(confirmation);
    const one = h.controller.confirm(confirmation), two = h.controller.confirm(confirmation);
    await Promise.resolve(); await Promise.resolve(); assert.equal(h.calls.length, 1);
    const args = h.calls[0][1]; assert.equal(args.expectedStatus, row.status); assert.equal(args.sessionId, row.sessionId);
    assert.equal(args.expected.id, row.id); assert.equal("sessionId" in args.expected, false); assert.equal("status" in args.expected, false); assert.equal("lastDelivery" in args.expected, false);
    flight.resolve(action === "run" ? { id: row.id, requestId: args.requestId, outcome: "accepted" } : action === "delete" ? { id: row.id, deleted: true } :
      { id: row.id, record: args.expected, status: action === "pause" ? "paused" : "active", changed: true });
    await Promise.all([one, two]); assert.equal(h.controller.getSnapshot().busy, false);
    assert.equal(h.controller.getSnapshot().confirmation, null);
    if (action === "run") assert.match(h.controller.getSnapshot().notice, /不代表.*完成/);
    else if (action === "delete") assert.equal(h.controller.getSnapshot().selected, null);
    else assert.equal(h.controller.getSnapshot().selected.status, action === "pause" ? "paused" : "active");
    h.dispose();
  });
}

test("changing the authoritative record invalidates a previously captured confirmation", async () => {
  const h = harness(); await h.load(); const selected = h.controller.getSnapshot().selected;
  h.controller.requestAction("delete", selected); const confirmation = h.controller.getSnapshot().confirmation;
  h.client.scheduleGet = async () => ({ schedule: entry({ prompt: "其他端编辑" }) }); await h.controller.refreshDetail();
  await h.controller.confirm(confirmation); assert.deepEqual(h.calls, []); h.dispose();
});

test("run unknown or transport failure never auto-retries and a late reply cannot affect another host", async () => {
  const h = harness({ scheduleRun: async args => { h.calls.push(["run", args]); return { id: args.id, requestId: args.requestId, outcome: "unknown" }; } });
  await h.load(); h.controller.requestAction("run", h.controller.getSnapshot().selected); await h.controller.confirm(h.controller.getSnapshot().confirmation);
  assert.equal(h.calls.length, 1); assert.match(h.controller.getSnapshot().notice, /未知.*不会自动重投/);
  h.client.scheduleRun = async args => { h.calls.push(["run", args]); throw new Error("timeout"); };
  h.controller.requestAction("run", h.controller.getSnapshot().selected); await h.controller.confirm(h.controller.getSnapshot().confirmation);
  assert.equal(h.calls.length, 2); assert.match(h.controller.getSnapshot().error, /不会自动重试/); h.dispose();
  const late = deferred(), other = harness({ schedulePause: () => late.promise }); await other.load();
  other.controller.requestAction("pause", other.controller.getSnapshot().selected); const pending = other.controller.confirm(other.controller.getSnapshot().confirmation);
  other.set({ currentHostId: "another" }); late.resolve({ id: entry().id, record: entry(), status: "paused", changed: true }); await pending;
  assert.equal(other.controller.getSnapshot().selected, null); assert.equal(other.controller.getSnapshot().notice, undefined); other.dispose();
});

test("edit conflict refreshes authority while retaining the original draft CAS, with no write replay", async () => {
  const h = harness({ scheduleUpdate: async args => { h.calls.push(["update", args]); throw { code: "schedule/conflict" }; } });
  await h.load(); h.controller.beginEdit(h.controller.getSnapshot().selected);
  let draft = h.controller.getSnapshot().draft; h.controller.changeDraft(draft, { title: "手机草稿" }); draft = h.controller.getSnapshot().draft;
  h.client.scheduleGet = async () => ({ schedule: entry({ title: "电脑新标题" }) });
  await h.controller.saveDraft(draft);
  assert.equal(h.calls.length, 1); assert.equal(h.controller.getSnapshot().selected.title, "电脑新标题");
  assert.equal(h.controller.getSnapshot().draft.title, "手机草稿"); assert.equal(h.controller.getSnapshot().draft.expected.title, "检查");
  await h.controller.saveDraft(h.controller.getSnapshot().draft); assert.equal(h.calls.length, 1); assert.match(h.controller.getSnapshot().error, /其他端变化/); h.dispose();
});

test("history pages use host cursor, dedupe receipts and preserve unavailable/pruned facts", async () => {
  const receipt = { scheduledAt: "2030-01-01T01:00:00Z", deliveredAt: "2030-01-01T01:00:01Z", messageId: "one", prompt: "实际投递" };
  const seen = []; const h = harness({ scheduleHistory: async args => { seen.push(args); return args.before ? history({ records: [receipt], earlierRecordsPruned: true }) :
    history({ records: [receipt], nextBefore: "one", earlierRecordsUnavailable: true }); } });
  await h.load(); await h.controller.readHistory(true);
  assert.equal(seen[1].before, "one"); assert.equal(h.controller.getSnapshot().history.records.length, 1);
  assert.equal(h.controller.getSnapshot().history.earlierRecordsPruned, true); assert.equal(h.controller.getSnapshot().history.records[0].prompt, "实际投递"); h.dispose();
});

test("ended schedules cannot edit, pause, resume or run; optional capabilities gate all writes", async () => {
  const h = harness({ scheduleGet: async () => ({ schedule: entry({ status: "inactive" }) }) }); await h.load(entry({ status: "inactive" }));
  const row = h.controller.getSnapshot().selected;
  for (const action of ["pause", "resume", "run"]) { h.controller.requestAction(action, row); assert.equal(h.controller.getSnapshot().confirmation, null); }
  h.controller.beginEdit(row); assert.equal(h.controller.getSnapshot().draft, null);
  h.client.capabilities = ["schedule/read"]; h.set({}); h.controller.requestAction("delete", row); assert.equal(h.controller.getSnapshot().confirmation, null); assert.deepEqual(h.calls, []); h.dispose();
});

test("reentrant view listeners retiring scope prevent even the captured read dispatch", async () => {
  for (const kind of ["catalog", "detail", "history"]) {
    let dispatched = 0; const h = harness();
    const method = kind === "catalog" ? "scheduleCatalog" : kind === "detail" ? "scheduleGet" : "scheduleHistory";
    h.client[method] = async () => { dispatched++; throw new Error("retired read dispatched"); };
    let retired = false;
    const remove = h.controller.subscribe(() => {
      const snapshot = h.controller.getSnapshot();
      if (!retired && (kind === "catalog" ? snapshot.loading : kind === "detail" ? snapshot.detailLoading : snapshot.historyLoading)) {
        retired = true; h.set({ phase: { kind: "recovering" } });
      }
    });
    if (kind === "catalog") await h.controller.refresh(); else await h.controller.select(entry());
    assert.equal(dispatched, 0); assert.equal(h.controller.getSnapshot().online, false); remove(); h.dispose();
  }
});

test("failed authoritative refresh fences all writes until success and retains editor contents", async () => {
  const h = harness(); await h.load(); h.controller.beginEdit(h.controller.getSnapshot().selected);
  h.controller.changeDraft(h.controller.getSnapshot().draft, { title: "保留草稿" });
  h.client.scheduleGet = async () => { throw { code: "schedule/not-found" }; }; await h.controller.refreshDetail();
  const snapshot = h.controller.getSnapshot(); assert.equal(snapshot.detailUnavailable, true); assert.equal(snapshot.draft.title, "保留草稿");
  await h.controller.saveDraft(snapshot.draft); h.controller.requestAction("delete", snapshot.selected); assert.deepEqual(h.calls, []);
  assert.equal(h.controller.getSnapshot().confirmation, null);
  h.client.scheduleGet = async () => ({ schedule: entry() }); await h.controller.refreshDetail();
  assert.equal(h.controller.getSnapshot().detailUnavailable, false); await h.controller.saveDraft(h.controller.getSnapshot().draft);
  assert.equal(h.calls.length, 1); h.dispose();
});

test("editor preserves exact rule/zone/CAS unless timing is explicitly changed", () => {
  const original = entry({ kind: "weekly", weekdays: [1, 3, 7], time: "09:01:02.123", timeZone: "Etc/UTC" });
  const draft = createScheduleDraft(original); const args = scheduleDraftArgs({ ...draft, title: "新标题" });
  assert.equal(args.change, undefined); assert.equal(args.expected.timeZone, "Etc/UTC"); assert.deepEqual(args.expected.weekdays, [1, 3, 7]);
  const weekly = scheduleDraftArgs({ ...draft, changeTiming: true }); assert.deepEqual(weekly.change, { kind: "weekly", weekly: { time: "09:01:02.123", time_zone: "Etc/UTC", weekdays: [1, 3, 7] } });
  assert.match(scheduleRuleLabel(original), /一、三、日/);
  for (const [kind, expected] of [["at", { kind: "at", at: original.scheduledAt }], ["every", { kind: "every", every_seconds: 3600 }],
    ["daily", { kind: "daily", daily: { time: original.time, time_zone: "Etc/UTC" } }], ["cron", { kind: "cron", cron: { expression: "0 9 * * *", time_zone: "Etc/UTC" } }]]) {
    assert.deepEqual(scheduleDraftArgs({ ...draft, changeTiming: true, kind }).change, expected);
  }
  for (const patch of [{ title: "" }, { prompt: " " }, { changeTiming: true, kind: "every", everySeconds: "59" },
    { changeTiming: true, kind: "every", everySeconds: "60.5" }, { changeTiming: true, weekdays: "1,1" }, { changeTiming: true, timeZone: "unknown/zone" },
    { changeTiming: true, kind: "at", at: "2030-01-01 09:00" }]) assert.ok(scheduleDraftProblem({ ...draft, ...patch }));
});
