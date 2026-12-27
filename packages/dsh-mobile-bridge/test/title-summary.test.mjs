import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TitleSummaryService } from "../src/title-summary.ts";
import { SessionService } from "../src/sessions.ts";

const tick = () => new Promise((resolve) => setImmediate(resolve));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function deferred() { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; }
const row = (sessionId, extra = {}) => ({ sessionId, ...extra });
const title = (text) => ({ type: "session/title", data: { title: text } });
const human = (text, kind = "user") => ({ type: "user/message", data: { source: { kind }, content: [{ type: "text", text }] } });

function persistence(records, hooks = {}) {
  const counts = { stat: 0, open: 0, read: 0, close: 0, active: 0, maximum: 0, offsets: [] };
  return {
    records, counts,
    async stat(id, options) {
      counts.stat++;
      if (hooks.stat) await hooks.stat(id, options);
      const record = records[id];
      return record === undefined ? undefined : { header: record.header ?? { createdAt: 1, cwd: "D:/private/project" }, revision: record.revision ?? "r1" };
    },
    async open(id, access, options) {
      assert.equal(access, "read", "never take write ownership");
      counts.open++;
      if (hooks.open) await hooks.open(id, options);
      const record = records[id];
      counts.active++;
      counts.maximum = Math.max(counts.maximum, counts.active);
      let closed = false;
      return {
        header: record.header ?? { createdAt: 1, cwd: "D:/private/project" },
        async read(offset, length, options) {
          counts.read++;
          counts.offsets.push(offset);
          if (hooks.read) await hooks.read(id, offset, options);
          return { events: record.events.slice(offset, offset + length) };
        },
        async close() {
          assert.equal(closed, false, "each handle closed exactly once");
          closed = true;
          counts.close++;
          counts.active--;
        },
      };
    },
  };
}

async function fixture(t, records = {}, options = {}, hooks = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), "dsh-title-summary-"));
  const source = persistence(records, hooks);
  const service = new TitleSummaryService({ dataDir, persistence: source, waitBudgetMs: 100, ...options });
  t.after(async () => { await service.dispose(); await rm(dataDir, { recursive: true, force: true }); });
  return { dataDir, source, service };
}

async function eventually(fn) {
  const deadline = Date.now() + 2000;
  for (;;) {
    const result = await fn();
    if (result) return result;
    if (Date.now() > deadline) assert.fail("timed out waiting for background recovery");
    await sleep(5);
  }
}

test("scans through EOF and restores the latest genuine title, ahead of human fallback", async (t) => {
  const { service, source } = await fixture(t, {
    a: { events: [human("first human question"), title("old title"), { type: "turn/start" }, ...Array.from({ length: 8 }, () => ({ type: "tool/result" })), title("latest rename")] },
  }, { chunkSize: 2 });
  const value = await service.enrich([row("a", { blank: true })]);
  assert.equal(value.pending, false);
  assert.equal(value.items[0].title, "latest rename");
  assert.equal(value.items[0].blank, false);
  assert.deepEqual(source.counts.offsets, [0, 2, 4, 6, 8, 10, 12]);
  assert.equal(source.counts.open, source.counts.close);
});

test("persisted index is validated with stat and skips log reads across service recreation", async (t) => {
  const { service, source, dataDir } = await fixture(t, { a: { events: [title("real title")] } });
  assert.equal((await service.enrich([row("a")])).items[0].title, "real title");
  await service.dispose();
  const index = JSON.parse(await readFile(join(dataDir, "session-summaries.json"), "utf8"));
  assert.equal(index.entries.length, 1);
  assert.equal(index.entries[0].title, "real title");
  assert.equal(JSON.stringify(index).includes("private/project"), false, "header contents are hashed, not persisted");
  const second = new TitleSummaryService({ dataDir, persistence: source });
  t.after(() => second.dispose());
  const prior = source.counts.read;
  const statPrior = source.counts.stat;
  const value = await second.enrich([row("a")]);
  assert.equal(value.items[0].title, "real title");
  assert.equal(source.counts.read, prior);
  assert.ok(source.counts.stat > statPrior);
  // Dispose before the fixture removes the directory: a later write would
  // recreate it and race the cleanup.
  await second.dispose();
});

test("changed revision or immutable header invalidates a persisted title", async (t) => {
  const records = { a: { revision: "r1", header: { createdAt: 1 }, events: [title("old")] } };
  const { service, source } = await fixture(t, records);
  assert.equal((await service.enrich([row("a")])).items[0].title, "old");
  records.a.revision = "r2";
  records.a.events = [title("new")];
  assert.equal((await service.enrich([row("a")])).items[0].title, "new");
  records.a.header = { createdAt: 2 };
  records.a.events = [title("replacement")];
  assert.equal((await service.enrich([row("a")])).items[0].title, "replacement");
  assert.equal(source.counts.open, 3);
});

test("a slow current revision check never republishes an unconfirmed older title", async (t) => {
  const records = { a: { revision: "r1", events: [title("private old title")] } };
  const gate = deferred();
  let blocked = false;
  const { service } = await fixture(t, records, { waitBudgetMs: 20 }, {
    stat: () => blocked ? gate.promise : undefined,
  });
  await eventually(async () => (await service.enrich([row("a")])).items[0].title === "private old title");
  records.a = { revision: "r2", events: [human("new question"), { type: "turn/start" }] };
  blocked = true;
  try {
    assert.deepEqual(await service.enrich([row("a")]), { items: [row("a")], pending: true });
  } finally {
    blocked = false;
    gate.resolve();
  }
  await eventually(async () => (await service.enrich([row("a")])).items[0].title === "new question");
});

test("invalidating a title during another row's scan keeps the stale value out of the pending batch", async (t) => {
  const blocked = deferred(), release = deferred();
  const { service } = await fixture(t, { a: { events: [title("stale")] }, b: { events: [title("current")] } }, {}, {
    read: async (id) => { if (id === "b") { blocked.resolve(); await release.promise; } },
  });
  assert.equal((await service.enrich([row("a")])).items[0].title, "stale");
  const waiting = service.enrich([row("a"), row("b")]);
  await blocked.promise;
  service.invalidate("a");
  release.resolve();
  const result = await waiting;
  assert.deepEqual(result.items, [row("a"), row("b", { title: "current", blank: true })]);
});

test("only authorized untitled rows from the requested page reach storage and a revoked result cannot publish", async (t) => {
  const opened = [];
  const blocked = deferred(), release = deferred();
  const { service } = await fixture(t, {
    mine: { events: [human("private question"), { type: "turn/start" }] },
    other: { events: [title("private title")] },
    next: { events: [title("off page")] },
  }, { waitBudgetMs: 1000 }, {
    open: (id) => opened.push(id), read: async () => { blocked.resolve(); await release.promise; },
  });
  const sessions = new SessionService({ list: async () => ({ items: [row("other"), row("blank", { blank: true }),
    row("child", { origin: "subagent" }), row("named", { projections: { values: { title: "upstream" } } }), row("mine"), row("next")] }) },
  { summaryEnricher: service });
  t.after(() => sessions.dispose());
  const allowed = new Set(["mine", "next", "named", "child", "blank"]);
  const scope = { key: "actor", authorizationRevision: 1, authorize() {}, canRead: (id) => allowed.has(id) };
  const page = sessions.listPage({ limit: 2 }, scope);
  await blocked.promise;
  allowed.delete("mine");
  release.resolve();
  await assert.rejects(page, (error) => error.details?.restart === true && !error.message.includes("private"));
  assert.deepEqual(opened, ["mine"]);
});

test("bounded current-page queue runs at most two scans and returns pending without blocking", async (t) => {
  const gate = deferred();
  const records = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [String(i), { events: [title(`title-${i}`)] }]));
  const { service, source } = await fixture(t, records, { waitBudgetMs: 5, maxQueue: 2 }, { read: () => gate.promise });
  const page = Object.keys(records).map((id) => row(id));
  const first = await service.enrich(page);
  assert.equal(first.pending, true);
  assert.ok(first.items.every((item) => item.title === undefined));
  assert.equal(source.counts.open, 2);
  assert.equal(source.counts.maximum, 2);
  assert.equal(service.tasks.size, 4, "two active plus two waiting; overflow is deferred until the next request");
  gate.resolve();
  await eventually(async () => {
    const value = await service.enrich(page);
    return value.items.every((item) => item.title !== undefined) && !value.pending;
  });
  assert.equal(source.counts.maximum, 2);
  assert.equal(source.counts.active, 0);
});

test("failing reads do not fail the list, close handles, and retry after a short negative TTL", async (t) => {
  let fail = true;
  let now = 0;
  const { service, source } = await fixture(t, { a: { events: [title("recovered")] } }, { now: () => now, negativeTtlMs: 20 }, {
    read: () => { if (fail) throw new Error("private provider detail must not escape"); },
  });
  assert.deepEqual(await service.enrich([row("a")]), { items: [row("a")], pending: false });
  assert.equal(source.counts.close, 1);
  await service.enrich([row("a")]);
  assert.equal(source.counts.open, 1);
  now = 21;
  fail = false;
  assert.equal((await service.enrich([row("a")])).items[0].title, "recovered");
  assert.equal(source.counts.open, source.counts.close);
});

test("scan timeout clears pending and a later request can retry", async (t) => {
  let blocked = true;
  let now = 0;
  const { service, source } = await fixture(t, { a: { events: [title("retry")] } }, {
    waitBudgetMs: 2, scanTimeoutMs: 15, negativeTtlMs: 10, now: () => now,
  }, { read: () => blocked ? new Promise(() => {}) : undefined });
  assert.equal((await service.enrich([row("a")])).pending, true);
  await eventually(() => source.counts.close === 1);
  assert.equal((await service.enrich([row("a")])).pending, false);
  blocked = false;
  now = 11;
  await eventually(async () => (await service.enrich([row("a")])).items[0].title === "retry");
});

test("invalidate cancels in-flight recovery and prevents late old-title publication or persistence", async (t) => {
  const gate = deferred();
  let hold = true;
  const records = { a: { revision: "r1", events: [title("stale")] } };
  const { service, source } = await fixture(t, records, { waitBudgetMs: 5 }, { read: () => hold ? gate.promise : undefined });
  const inFlight = service.enrich([row("a")]);
  await eventually(() => source.counts.open === 1);
  service.invalidate("a");
  assert.equal((await inFlight).items[0].title, undefined);
  records.a = { revision: "r2", events: [title("current")] };
  hold = false;
  gate.resolve();
  const value = await eventually(async () => {
    const next = await service.enrich([row("a")]);
    return next.items[0].title === "current" ? next : false;
  });
  assert.equal(value.items[0].title, "current");
  await service.dispose();
  assert.equal(source.counts.open, source.counts.close);
  const saved = JSON.parse(await readFile(service.filePath, "utf8"));
  assert.equal(saved.entries[0].title, "current");
});

test("dispose prevents stale writes and even closes a provider handle that opens after cancellation", async (t) => {
  const gate = deferred();
  const { service, source } = await fixture(t, { a: { events: [title("stale")] } }, { waitBudgetMs: 5 }, { open: () => gate.promise });
  const request = service.enrich([row("a")]);
  await eventually(() => source.counts.open === 1);
  await service.dispose();
  assert.equal((await request).items[0].title, undefined);
  gate.resolve();
  await eventually(() => source.counts.close === 1);
  assert.deepEqual(await service.enrich([row("a")]), { items: [row("a")], pending: false });
  assert.equal(source.counts.read, 0);
});

test("a revision changing during the scan never publishes a partial or old title", async (t) => {
  let change = true;
  let now = 0;
  const records = { a: { revision: "r1", events: [title("old")] } };
  const { service } = await fixture(t, records, { now: () => now, negativeTtlMs: 10 }, {
    read: () => { if (change) records.a.revision = "r2"; },
  });
  assert.equal((await service.enrich([row("a")])).items[0].title, undefined);
  change = false;
  now = 11;
  records.a.events = [title("new")];
  assert.equal((await service.enrich([row("a")])).items[0].title, "new");
});

test("already named upstream summaries are returned unchanged and do not touch persistence", async (t) => {
  const { service, source } = await fixture(t, { a: { events: [title("history")] } });
  const upstream = row("a", { title: "upstream rename", blank: false });
  const value = await service.enrich([upstream]);
  assert.equal(value.items[0], upstream);
  assert.equal(value.items[0].title, "upstream rename");
  assert.equal(source.counts.stat, 0);
  assert.equal(source.counts.open, 0);
});

test("fallback uses the first eligible human line, while empty/attachment/system-only sessions remain unnamed", async (t) => {
  const { service } = await fixture(t, {
    human: { events: [human("injected", "system"), human("\n  human question\nsecond line"), human("later message"), { type: "turn/start" }] },
    empty: { events: [] },
    attachment: { events: [{ type: "user/message", data: { source: { kind: "user" }, content: [{ type: "image", data: "not text" }] } }] },
    system: { events: [human("must not become title", "system"), { type: "turn/start" }] },
  }, { fallbackMaxChars: 8 });
  const value = await service.enrich([row("human"), row("empty"), row("attachment"), row("system")]);
  assert.equal(value.items[0].title, "human qu");
  assert.equal(value.items[0].blank, false);
  assert.equal(value.items[1].title, undefined);
  assert.equal(value.items[1].blank, true);
  assert.equal(value.items[2].title, undefined);
  assert.equal(value.items[2].blank, true);
  assert.equal(value.items[3].title, undefined);
  assert.equal(value.items[3].blank, false);
});

test("unavailable persistence leaves the list usable without pending polling", async (t) => {
  const { dataDir } = await fixture(t);
  const service = new TitleSummaryService({ dataDir });
  t.after(() => service.dispose());
  assert.deepEqual(await service.enrich([row("missing", { cwd: "D:/not-a-title" })]), {
    items: [row("missing", { cwd: "D:/not-a-title" })], pending: false,
  });
});

test("cache and durable index stay bounded", async (t) => {
  const { service } = await fixture(t, {
    a: { events: [title("a")] }, b: { events: [title("b")] }, c: { events: [title("c")] },
  }, { maxCacheEntries: 2 });
  for (const id of ["a", "b", "c"]) await service.enrich([row(id)]);
  await service.dispose();
  const index = JSON.parse(await readFile(service.filePath, "utf8"));
  assert.equal(index.entries.length, 2);
  assert.deepEqual(index.entries.map((entry) => entry.sessionId), ["b", "c"]);
});
