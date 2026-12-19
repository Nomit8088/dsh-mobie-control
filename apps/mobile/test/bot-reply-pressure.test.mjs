import assert from "node:assert/strict";
import test from "node:test";
import { makePressureCase, replayPressure } from "../src/chat/bot-reply-pressure.ts";
import { planReply } from "../src/chat/bot-reply-plan.ts";

test("四组压力输入互相独立，字节数、代码行和表格数据行按真实解析结果计数", () => {
  const { history } = makePressureCase("history");
  assert.equal(history.length, 1000);
  assert.equal(new Set(history.map(row => row.messageId)).size, 1000);
  assert.deepEqual(history, makePressureCase("history").history);
  for (const name of ["text", "code", "table"]) {
    const { history, reply } = makePressureCase(name);
    assert.equal(history.length, 0);
    const nodes = planReply(reply).parts.flatMap(part => part.nodes);
    if (name === "text") assert.equal(Buffer.byteLength(reply.text), 100 * 1024);
    if (name === "code") {
      assert.equal(nodes[0].closed, true);
      assert.equal(nodes[0].content.split("\n").length, 2000);
    }
    if (name === "table") assert.equal(nodes[0].rows.length, 500);
  }
});

test("十次进入分别隔离，退出时取消待发更新和终帧", async () => {
  const scopes = new Set();
  for (let visit = 1; visit <= 10; visit++) {
    const { reply } = makePressureCase("history", visit);
    scopes.add(reply.scope);
    const controller = new AbortController();
    let now = 0;
    const seen = [];
    await replayPressure(reply, (_, delta) => seen.push(delta), {
      now: () => now,
      wait(ms) {
        now += ms;
        if (now > 50) controller.abort();
      },
    }, controller.signal);
    assert.equal(seen.length, 1);
    assert.equal(seen[0], "append");
  }
  assert.equal(scopes.size, 10);
});

for (const name of ["history", "text", "code", "table"]) {
  test(`${name} 每秒 30 次追加持续 60 秒，完整正文终帧与静态规划一致`, async () => {
    const { reply } = makePressureCase(name);
    let previous;
    let text = "";
    let count = 0;
    let now = 0;
    await replayPressure(reply, (source, delta) => {
      assert.equal(source.turnId, reply.turnId);
      assert.equal(source.scope, reply.scope);
      assert.equal(delta, count < 1800 ? "append" : "final");
      if (delta === "append") {
        assert.ok(source.text.startsWith(text) && source.text.length > text.length);
        assert.equal(now, Math.round((count + 1) * 1000 / 30));
      }
      previous = planReply(source, previous, delta);
      text = source.text;
      count++;
    }, { now: () => now, wait: ms => { now += ms; } });
    assert.equal(now, 60000);
    assert.equal(count, 1801);
    assert.equal(text, reply.text);
    assert.deepEqual(previous.parts, planReply(reply).parts);
  });
}
