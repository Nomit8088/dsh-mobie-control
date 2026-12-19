import assert from "node:assert/strict";
import test from "node:test";
import { IDS, createPolicy } from "./p7-fixture.mjs";
import { setup } from "./p2-engine-fixture.mjs";
import { selectContextHistory } from "../lib/engine/context-budget.js";

const dinner = "换个话题，晚餐吃什么？";
const technical = "早期数据库技术讨论。".repeat(80);
const privacy = "请勿在任何回复中透露我的地址。";
const language = "以后请一律用西班牙语回复。";

async function conversation(t, budget = true, window = 32000) {
  const { f, turn, model } = await setup(t, { spaces: false, memory: { autoExtract: false, hotWindowTokens: 8000 },
    p2: { dynamic: true, budget, modelWindows: { "mock/p7-engine": window } } });
  const thread = f.ledger.threads.createThread(IDS.botId, IDS.accountId, "constraints").threadId;
  const send = async (text, options) => {
    const { calls, terminal } = await turn(thread, text, options);
    assert.equal(terminal.status, "completed", terminal.error?.message);
    return { input: JSON.stringify(calls.at(-1).prompt), turnId: terminal.turnId };
  };
  return { send, model, raw: text => turn(thread, text) };
}

for (const budget of [false, true]) for (const [kind, rule] of Object.entries({ privacy, language,
  must: "以后必须用西班牙语回复。", allergy: "我对花生过敏。" })) {
  test(`T27 B8 ${kind} remains in the actual model request with budget=${budget}`, async t => {
    const { send } = await conversation(t, budget);
    await send(rule);
    await send(technical);
    const { input } = await send(dinner);
    assert.equal(input.includes("早期数据库技术讨论"), !budget);
    assert.ok(input.includes(rule), `${kind} missing from final request`);
  });
}

test("T27 durable privacy and reply preferences survive outside the raw window, with source IDs", async t => {
  const { send } = await conversation(t);
  const rules = ["永远别公开我的手机号。", "无论何时都请对我的姓名保密。", "往后所有回答都以简体中文书写。",
    "请始终使用纯文本格式。", "From now on, answer concisely.", "Please refrain from sharing my address."];
  const sources = [];
  for (const rule of rules) sources.push((await send(rule)).turnId);
  await send(technical);
  const { input } = await send("换个话题，推荐一首钢琴曲。");
  for (const [i, rule] of rules.entries()) {
    assert.ok(input.includes(rule), rule);
    assert.ok(input.includes(`user:${sources[i]}`));
  }
  assert.doesNotMatch(input, /数据库/);
});

test("T27 later language change supersedes only language, not disclosure rules or separate format", async t => {
  const { send } = await conversation(t);
  const format = "今后所有回复都使用项目符号。";
  const original = await send(`${privacy}${language}${format}`);
  const changed = "从现在起改用法语回答。";
  const update = await send(changed);
  await send("仅这一次请用德语回答。");
  const { input } = await send(dinner);
  for (const text of [privacy, format, changed, `user:${original.turnId}`, `user:${update.turnId}`]) assert.ok(input.includes(text), text);
  assert.doesNotMatch(input, /西班牙语|德语/);
  const newFormat = "今后改用纯文本格式回复。";
  await send(newFormat);
  const revised = await send(dinner);
  for (const text of [privacy, changed, newFormat]) assert.ok(revised.input.includes(text), text);
  assert.doesNotMatch(revised.input, /项目符号/);
});

test("T27 mixed text keeps exact rules, ignoring pasted examples, block quotes and assistant suggestions", async t => {
  const { send, model } = await conversation(t);
  model.reply = "必须改用助手推荐的语言。";
  const { turnId } = await send(`${technical}${privacy}\n请分析这句：“以后必须使用德语。不要用中文。”\n` +
    `> 以后必须使用意大利语。\n\n\`\`\`text\n请勿保留示例。\n\`\`\`\n${language}${technical}`);
  await send("翻译下面这句话：以后必须用泰语回复。");
  const { input } = await send(dinner);
  for (const text of [privacy, language, `user:${turnId}`]) assert.ok(input.includes(text), text);
  assert.doesNotMatch(input, /数据库|德语|中文|意大利语|保留示例|助手推荐|泰语/);
});

test("T27 required rules exceeding a later window request a smaller batch before invoking the model", async t => {
  const { send, raw } = await conversation(t, true, 3200);
  const rule = "请勿透露以下内容" + "甲".repeat(1150) + "。";
  await send(rule);
  const { calls, terminal } = await raw(`${dinner}${"乙".repeat(1200)}`);
  assert.equal(calls.length, 0);
  assert.equal(terminal.error.code, "turn/quota-exceeded");
  assert.match(terminal.error.message, /分批/);
});

test("T27 recompute only from authorized user sources, including on explicit quotation", () => {
  const first = { id: "first", role: "user", text: language, createdAt: 1 };
  const later = { id: "later", role: "user", text: "以后请改用日语回复。", createdAt: 2 };
  const select = (messages, query = dinner) => selectContextHistory({ messages, query, windowTokens: 8000, fixedTokens: 500,
    outputTokens: 1000, toolResultTokens: 500, maxMessages: 0 });
  const original = [first, later];
  const before = structuredClone(original);
  assert.doesNotMatch(select(original).summary, /西班牙语/);
  assert.match(select(original, "请引用早先的西班牙语指令原话").summary, /西班牙语/);
  const filtered = select([first]).summary;
  assert.match(filtered, /西班牙语/);
  assert.doesNotMatch(filtered, /日语|later/);
  assert.equal(select([]).summary, "");
  assert.deepEqual(original, before);
});

test("T27 a standing rule cannot cross spaces or be recalled after space revocation", async t => {
  const { f, turn, scope } = await setup(t, { memory: { autoExtract: false, hotWindowTokens: 8000 },
    p2: { dynamic: true, budget: true, modelWindows: { "mock/p7-engine": 32000 } } });
  const first = f.personalThread.threadId;
  const other = f.devThread.threadId;
  const original = await turn(first, privacy);
  const same = await turn(first, dinner);
  assert.ok(JSON.stringify(same.calls.at(-1).prompt).includes(privacy));
  const different = await turn(other, dinner);
  const input = JSON.stringify(different.calls.at(-1).prompt);
  assert.ok(!input.includes(privacy) && !input.includes(`user:${original.terminal.turnId}`));
  f.policyState.value = createPolicy({ nodeId: scope(first).nodeId, revision: 2,
    spaces: [{ spaceId: IDS.dev, kind: "technical", revision: 1, enabled: true, egress: true }] });
  const revoked = await turn(first, "请引用之前的原话");
  assert.equal(revoked.calls.length, 0);
  assert.equal(revoked.terminal.error.code, "permission/denied");
});
