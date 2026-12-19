import assert from "node:assert/strict";
import { makePressureCase, pressureCases, replayPressure } from "../../src/chat/bot-reply-pressure.ts";
import { planReply } from "../../src/chat/bot-reply-plan.ts";

// Node 只计同步规划耗时。隔离 Release 入口直接引入上面的 TS 数据源与时钟驱动。
const args = process.argv.slice(2);
const names = pressureCases.filter(name => args.includes(name));
if (args.some(arg => ![...pressureCases, "--real", "--ten"].includes(arg))) {
  throw new Error("用法：node apps/mobile/test/fixtures/bot-reply-pressure.mjs [history text code table] [--real] [--ten]");
}

async function run(name, visit) {
  const { history, reply } = makePressureCase(name, visit);
  const rows = history.map(row => planReply(row));
  const times = [];
  let previous;
  let finalMs;
  let now = 0;
  const clock = args.includes("--real") ? undefined : { now: () => now, wait: ms => { now += ms; } };
  const start = performance.now();
  await replayPressure(reply, (source, delta) => {
    const before = performance.now();
    previous = planReply(source, previous, delta);
    const ms = performance.now() - before;
    if (delta === "append") times.push(ms);
    else finalMs = ms;
  }, clock);
  const elapsedMs = Math.round(performance.now() - start);
  assert.equal(times.length, 1800);
  assert.deepEqual(previous.parts, planReply(reply).parts);
  times.sort((a, b) => a - b);
  const percentile = p => +times[Math.ceil(times.length * p) - 1].toFixed(3);
  console.log(JSON.stringify({ name, visit, clock: clock ? "virtual" : "real", history: rows.length,
    bytes: Buffer.byteLength(reply.text), appends: times.length, elapsedMs,
    planP50Ms: percentile(0.5), planP95Ms: percentile(0.95), planMaxMs: percentile(1), finalMs: +finalMs.toFixed(3) }));
}

for (const name of names.length ? names : pressureCases) {
  for (let visit = 1; visit <= (args.includes("--ten") ? 10 : 1); visit++) await run(name, visit);
}
