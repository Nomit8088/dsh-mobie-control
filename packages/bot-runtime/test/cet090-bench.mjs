// Offline only. Same script even when the legacy projection omits a requested tool.
import assert from "node:assert/strict";
import test from "node:test";
import { baseline, calendar, trial } from "./cet090-fixture.mjs";

const modes = { static: { dynamic: false, readToolTrial: { enabled: false } }, dynamic: { dynamic: true, readToolTrial: { enabled: false } }, trial: { dynamic: true, readToolTrial: trial() } };
const bytes = data => Buffer.byteLength(JSON.stringify(data));
const timings = samples => {
  if (samples.includes(null)) return null;
  const sorted = samples.sort((a, b) => a - b);
  return { p50: +sorted[1].toFixed(2), p95: +sorted[2].toFixed(2) };
};

test("CET-090 frozen script, offline model and synthetic services", async t => {
  const rows = new Map();
  const baseTime = Date.now();
  let elapsed = 0;
  t.mock.method(Date, "now", () => baseTime + elapsed);
  for (const adapter of ["chat", null]) for (let i = 0; i < 3; i++) for (const [mode, opts] of Object.entries(modes)) {
    elapsed = 0;
    const h = await baseline(t, { ...opts, count: 16, adapter });
    const topic = h.fresh();
    const samples = adapter === null ? [["unsupported", topic, "查询上午日历", [calendar("上午")]]] : [
      ["cold", topic, "你好。今晚吃什么比较好？", []],
      ["new-topic", h.fresh(), "刚才那个做完没？", []],
      ["calendar", topic, "查询上午日历", [calendar("上午")]],
      ["warm", topic, "那下午呢？", [calendar("下午")], 10_000],
      ["expired", topic, "那下午呢？", [calendar("下午")], 360_000],
      ["large", h.fresh(), "帮我查一下库存", []],
      ["multi", h.fresh(), "查询 Agenda 和 Inbox 的会议", [["mcp_demo_0", {}], ["mcp_demo_1", {}]]],
    ];
    for (const [scenario, thread, text, calls, ms] of samples) {
      elapsed = ms ?? elapsed;
      const r = await h.run(thread, text, calls.length ? [calls] : []);
      const count = kind => r.effects.filter(e => e.kind === kind).length;
      const { budget, routing } = r.observation;
      assert.equal(r.terminal.status, "completed");
      assert.equal(routing.routingMode, mode === "static" || !adapter ? "static" : "dynamic");
      assert.equal(routing.readToolTrial, mode === "trial" ? adapter ? "unimplemented" : "adapter" : "off");
      assert.equal(r.metered, r.calls.length * 10);
      assert.equal(count("load"), count("release"));
      assert.deepEqual(r.paired, new Set(r.attempts.keys()));
      const key = `${scenario}/${mode}`;
      if (!rows.has(key)) rows.set(key, []);
      rows.get(key).push({ scenario, mode, actual: routing.routingMode, fallback: routing.readToolTrial,
        requests: r.calls.length, definitions: r.calls.map(c => c.tools.length),
        definitionBytes: r.calls.map(c => bytes(c.definitions ?? [])), inputBytes: r.calls.map(c => bytes([c.prompt, c.definitions ?? []])),
        discoveryAttempts: count("discovery"), reads: count("read"), rejected: count("rejected"),
        opened: count("load"), released: count("release"), scriptUsage: r.usage, metered: r.metered, budget,
        firstResultMs: r.firstResultMs, elapsedMs: r.elapsedMs });
    }
    h.trace.assertReadOnly();
  }
  const results = [...rows.values()].map(group => {
    const { firstResultMs, elapsedMs, ...sample } = group[0];
    for (const row of group) assert.deepEqual(row.definitions, sample.definitions);
    return { ...sample, firstResultMs: timings(group.map(r => r.firstResultMs)), elapsedMs: timings(group.map(r => r.elapsedMs)) };
  });
  for (const r of results.filter(r => r.mode === "trial")) {
    const old = results.find(o => o.mode === "dynamic" && o.scenario === r.scenario);
    for (const key of ["requests", "definitions", "definitionBytes", "reads", "rejected", "opened", "released", "scriptUsage"]) {
      assert.deepEqual(r[key], old[key], `${r.scenario}/${key}`);
    }
  }
  console.log(JSON.stringify({ repetitions: 3, model: "scripted-v2", mockServices: 16, providerCache: null, cost: null, results }));
});
