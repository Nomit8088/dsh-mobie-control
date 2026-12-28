import assert from "node:assert/strict";
import test from "node:test";
import { renderBot } from "./personal-bot-render.mjs";

function view(canWrite = true) {
  const calls = [];
  const state = { subscriptionKey: 1, threadId: "main", threads: [{ threadId: "main", title: "主话题" }, { threadId: "two", title: "第二题" }],
    operations: [], messages: [], issue: "", models: { modelCatalog: ["local/test"], selectedModel: "local/test" } };
  const bot = { getSnapshot: () => state, client: { binding: { name: "本地助手" }, native: {}, supports: () => false },
    pendingCount: () => state.operations.length, canWrite: () => canWrite, alerts: {},
    send: async (text, reserved) => { reserved?.("original"); calls.push(text); return { status: "running", operationId: "original" }; },
    open: async id => { state.threadId = id; state.subscriptionKey++; } };
  return { ...renderBot(bot), calls, state, bot };
}

test("personal Bot keeps per-thread drafts and sends only once on a double tap", async () => {
  const { field, calls, state } = view();
  field("输入消息").onChangeText("first");
  state.threadId = "two";
  assert.equal(field("输入消息").value, "");
  state.threadId = "main";
  const send = field("发送").onPress;
  send(); send();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ["first"]);
  assert.equal(field("输入消息").value, "");
});

test("X01 old Bot input callbacks cannot edit or send across topic switches and reopenings", async () => {
  const { field, calls, bot } = view();
  const edit = field("输入消息").onChangeText;
  edit("original");
  const send = field("发送").onPress;
  for (const id of ["two", "main"]) {
    await bot.open(id);
    edit("stale"); send();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls, []);
    assert.equal(field("输入消息").value, id === "main" ? "original" : "");
  }
});

test("B03 Bot settings cannot submit an obsolete title or accept controls from a previous page", async () => {
  const { field, bot, calls } = view();
  bot.createThread = async title => { calls.push(title); return { status: "completed" }; };
  field("话题与设置").onPress();
  const edit = field("新话题标题").onChangeText;
  edit("first");
  const old = field("新建话题").onPress;
  edit("second");
  old(); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, []);
  const create = field("新建话题").onPress;
  create(); await new Promise(resolve => setImmediate(resolve));
  field("话题与设置").onPress();
  edit("late"); create(); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ["second"]);
  assert.equal(field("新话题标题").value, "");
});

test("B02 old model controls cannot revert a later selection or repeat a completed selection", async () => {
  const { field, bot, state, calls } = view();
  state.models.modelCatalog.push("local/other");
  bot.setModel = async selectedModel => {
    calls.push(selectedModel);
    state.models = { ...state.models, selectedModel };
  };
  field("话题与设置").onPress();
  const select = field("local/other").onPress;
  select(); await new Promise(resolve => setImmediate(resolve));
  select(); await new Promise(resolve => setImmediate(resolve));
  field("local/test").onPress(); await new Promise(resolve => setImmediate(resolve));
  select(); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ["local/other", "local/test"]);
});

test("B03 a later edit including identical text survives a delayed Bot acknowledgement", async () => {
  for (const value of ["same", "new", ""]) {
    const { field, bot, state, render } = view();
    let finish;
    bot.send = async (_, reserved) => {
      reserved?.("original");
      return new Promise(resolve => { finish = () => resolve({ status: "unknown", operationId: "original" }); });
    };
    const edit = field("输入消息").onChangeText;
    edit("same"); field("发送").onPress();
    edit(value); finish();
    await new Promise(resolve => setImmediate(resolve));
    state.operations = [{ operationId: "original", method: "bot/turn/send", resourceId: "main", status: "not_dispatched" }];
    render();
    assert.equal(field("输入消息").value, value);
  }
});

test("B03 storage failure after dispatch cannot leave an already completed Bot draft ready to resend", async () => {
  const { field, bot, state, render } = view();
  bot.send = async (_, reserved) => { reserved?.("original"); throw new Error("storage/unavailable"); };
  field("输入消息").onChangeText("sent"); field("发送").onPress();
  await new Promise(resolve => setImmediate(resolve));
  state.operations = [{ operationId: "original", method: "bot/turn/send", resourceId: "main", status: "completed" }];
  render();
  assert.equal(field("输入消息").value, "");
});

test("a changed Bot model keeps the original draft and the actionable model warning", async () => {
  const { field, render, bot, state } = view();
  bot.send = async () => {
    state.issue = "模型已变更，请刷新模型。";
    throw new Error("turn/model-not-allowed");
  };
  field("输入消息").onChangeText("keep this");
  field("发送").onPress();
  await new Promise(resolve => setImmediate(resolve));
  assert.match(JSON.stringify(render()), /请刷新模型/);
  assert.doesNotMatch(JSON.stringify(render()), /操作未能核实/);
  assert.equal(field("输入消息").value, "keep this");
});

test("read-only Bot exposes history without chat, model writes or tools", () => {
  const { field, render } = view(false);
  assert.equal(field("发送"), undefined);
  field("话题与设置").onPress();
  assert.equal(field("新建话题"), undefined);
  assert.equal(field("local/test"), undefined);
  assert.doesNotMatch(JSON.stringify(render()), /长期记忆|审批|工具|连接器|定时任务/);
});

test("only a proven not-dispatched turn restores its own unsent text without sending again", async () => {
  const { field, render, calls, state } = view();
  field("输入消息").onChangeText("typed once");
  field("发送").onPress();
  await new Promise(resolve => setImmediate(resolve));
  state.operations = [{ operationId: "other", method: "bot/turn/send", resourceId: "main", status: "not_dispatched" }];
  render();
  assert.equal(field("输入消息").value, "");
  state.operations[0].operationId = "original";
  state.threadId = "two";
  render();
  assert.equal(field("输入消息").value, "");
  state.threadId = "main";
  assert.equal(field("输入消息").value, "typed once");
  assert.deepEqual(calls, ["typed once"]);
});
