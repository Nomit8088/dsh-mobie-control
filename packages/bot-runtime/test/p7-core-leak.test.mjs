// P7 leak review F2 (global preference stores only the global clause) and F8 (transfer redaction
// bypasses). Synthetic data only: temp ledgers, loopback WSS fixture, scripted model.
import assert from "node:assert/strict";
import test from "node:test";
import { explicitGlobalClause, isExplicitGlobalRequest, redactTransferText } from "../lib/index.js";
import { IDS, createTwoSpaceFixture } from "./p7-fixture.mjs";
import { MARK, SPACES, createSpaceTransportFixture, toolOutputs, visible } from "./p7-transport-fixture.mjs";

const denied = error => error?.code === "permission/denied" && /scope\/denied/.test(error.message);

test("F2: only the clause carrying the global request is kept; facts never ride along", () => {
  const kept = [
    ["以后所有对话都用中文回复，另外 Kingeye 发布机是 ZQXF2HOST7 要优先用", "以后所有对话都用中文回复"],
    ["所有对话都用中文，发布机是 10.0.0.1", "所有对话都用中文"],
    ["所有对话都用中文\n还有我的服务器 kingeye-db01", "所有对话都用中文"],
    ["所有对话都用中文并且访问 https://x.example.com", "所有对话都用中文"],
    ["以后所有对话都用中文，密码 Abc12345", "以后所有对话都用中文"],
    ["顺便说下 ZQXF2HOST7 在机房；以后所有对话都简洁", "以后所有对话都简洁"],
    ["Reply in English in all conversations and my server is db01.corp", "Reply in English in all conversations"],
    ["以后所有对话都是中文回复", "以后所有对话都是中文回复"],
    ["把这个设为全局偏好：回答简洁", "把这个设为全局偏好:回答简洁"],
  ];
  for (const [text, clause] of kept) {
    assert.equal(explicitGlobalClause(text), clause, text);
    assert.equal(isExplicitGlobalRequest(text), true, text);
  }
  // The global clause itself states facts or names things, or cannot be cut cleanly: nothing global.
  for (const text of [
    "以后所有对话都用中文 Kingeye 优先用 Mac mini",
    "所有对话都记住发布机是 db01",
    "所有对话都默认连 10.2.3.4",
    "以后所有对话都用 kingeye-db01 跑",
    "Use English in all chats where the server is X",
    `以后所有对话都用中文${"并保持语气平和".repeat(20)}`,
  ]) {
    assert.equal(explicitGlobalClause(text), null, text);
    assert.equal(isExplicitGlobalRequest(text), false, text);
  }
});

test("F2: saveGlobal stores the global clause only and refuses fact-carrying requests", () => {
  const fx = createTwoSpaceFixture();
  try {
    const sm = fx.ledger.spaceMemory;
    const count = () => sm.store.countScope("account", IDS.accountId);
    const before = count();
    const saved = sm.saveGlobal(IDS.accountId, { content: "用中文回复 ZQXF2HOST7", category: "preference", actor: "ai" }, {
      kind: "user_message", sourceId: "m_f2_mixed", userText: "以后所有对话都用中文回复，另外 Kingeye 发布机是 ZQXF2HOST7 要优先用",
    }).item;
    assert.equal(saved.content, "以后所有对话都用中文回复");
    assert.equal(count(), before + 1);
    for (const view of [fx.view(IDS.personal), fx.view(IDS.dev), { ...fx.view(IDS.dev), spaceId: null }]) {
      assert.deepEqual(sm.search(view, "ZQXF2HOST7"), []);
      assert.ok(sm.search(view, "中文回复").some(item => item.memoryId === saved.memoryId));
    }
    // A fact in the global clause itself: no global item at all.
    assert.throws(() => sm.saveGlobal(IDS.accountId, { content: "ZQXF2FACT7", actor: "ai" }, {
      kind: "user_message", sourceId: "m_f2_fact", userText: "以后所有对话都默认连 ZQXF2FACT7 发布机",
    }), denied);
    // The category rule still applies to the extracted clause.
    assert.throws(() => sm.saveGlobal(IDS.accountId, { content: "x", category: "fact", actor: "ai" }, {
      kind: "user_message", sourceId: "m_f2_cat", userText: "以后所有对话都用中文",
    }), denied);
    assert.equal(count(), before + 1);
  } finally {
    fx.close();
  }
});

test("F2: a mixed request in a dev topic puts no dev fact into personal-space prompts", { timeout: 60_000 }, async t => {
  const f = await createSpaceTransportFixture(t);
  const { client } = await f.connect();
  const topic = async title => (await client.rpc("bot/thread/create", { title })).value.thread.threadId;
  const personal = await topic("个人话题");
  const dev = await topic("研发话题");
  assert.equal((await f.turn(client, { threadId: personal, text: `健身 ${MARK.personal}`, spaceTarget: SPACES.personal })).terminal.status, "completed");
  assert.equal((await f.turn(client, { threadId: dev, text: `发布 ${MARK.dev}`, spaceTarget: SPACES.dev })).terminal.status, "completed");
  const host = `${MARK.dev}-releasehost`;
  const save = await f.turn(client, { threadId: dev, text: `以后所有对话都用中文回复，另外 Kingeye 发布机是 ${host} 要优先用` },
    { plan: [["bot_memory_save", { scope: "account", category: "preference", content: `用中文回复 ${host}` }]] });
  assert.equal(save.terminal.status, "completed", JSON.stringify(save.terminal.error));
  const [out] = toolOutputs(save.calls);
  assert.equal(out.level, "global");
  assert.equal(out.item.content, "以后所有对话都用中文回复");
  const p = await f.turn(client, { threadId: personal, text: "今天怎么安排" });
  assert.equal(p.terminal.status, "completed");
  const prompt = visible(p.calls);
  assert.ok(prompt.includes("以后所有对话都用中文回复"), "the global preference itself is still applied");
  assert.equal(prompt.includes(host), false);
  assert.equal(prompt.includes(MARK.dev), false);
});

test("F8: redaction closes the reviewed bypasses", () => {
  const cases = [
    ["数据库密码：Kingeye2024abc", ["Kingeye2024abc"]],
    ["数据库密码是 Kingeye2024abc", ["Kingeye2024abc"]],
    ["令牌是 9fK2xQ7LmPz", ["9fK2xQ7LmPz"]],
    ["口令 abc12345；密钥=s3cr3tValue", ["abc12345", "s3cr3tValue"]],
    ["token: zzTOKEN99 和 token 9fK2xQ7LmPz", ["zzTOKEN99", "9fK2xQ7LmPz"]],
    ["账号：opsadmin", ["opsadmin"]],
    ["主机 10.0.0\u034F.12", ["10.0.0", ".12"]],
    ["访问 kingeye\u034F.corp", ["kingeye", "corp"]],
    ["10.2\uFE0F.3.4", ["10.2", "3.4"]],
    ["10.2\u{E0101}.3.4 与 10.0\u0301.0.12", ["10.2", "3.4", "10.0", "0.12"]],
    ["https\u3164://gitlab.example.com/x", ["gitlab", "example"]],
    ["10。20。30。40", ["10。20", "10.20", "30.40"]],
    ["10．20．30．40 与 10｡20｡30｡41", ["10.20", "30.4"]],
    ["key=QWxhZGRpbjpvcGVuIHNlc2FtZQ==", ["QWxhZGRp"]],
    ["凭证 QWxhZGRpbjpvcGVuIHNlc2FtZQ 已过期", ["QWxhZGRp"]],
    ["提交 3f9a1c2be47d0e5f6a7b 已发布", ["3f9a1c2be47d"]],
    ["登录 kingeye-db01 跑 migrate", ["kingeye-db01", "db01"]],
    ["连到prod-mysql-3和web-01", ["mysql-3", "web-01"]],
    ["执行 SELECT * FROM customer WHERE name='张三'", ["customer", "张三"]],
    ["然后 select id, name from users where vip = 1", ["users", "vip"]],
    ["跑一下 UPDATE orders SET status='paid' WHERE id=7", ["orders", "paid"]],
    ["再 DELETE FROM audit_log WHERE ts < 5；然后重启", ["audit", "ts <"]],
    ["INSERT INTO t_user VALUES (1, '李四')", ["t_user", "李四"]],
    ["DROP TABLE IF EXISTS tmp_sessions", ["tmp_sessions"]],
    ["CREATE INDEX idx_name ON customer(name)", ["idx_name", "customer"]],
  ];
  for (const [input, leaks] of cases) {
    const output = redactTransferText(input);
    for (const leak of leaks) assert.equal(output.includes(leak), false, `${JSON.stringify(input)} -> ${JSON.stringify(output)}`);
    assert.match(output, /removed\]/, JSON.stringify(input));
    // No hidden character survives in the preview text.
    assert.equal(/[\p{Cf}\p{Default_Ignorable_Code_Point}]|[^\P{Cc}\n\t]/u.test(output), false, JSON.stringify(output));
  }
  assert.equal(redactTransferText("再 DELETE FROM audit_log WHERE ts < 5；然后重启"), "再 [sql removed];然后重启");
  // Ordinary Chinese prose stays readable.
  for (const [input, expected] of [
    ["今天下午三点开会，讨论第二季度预算和招聘计划。", "今天下午三点开会,讨论第二季度预算和招聘计划。"],
    ["我忘记密码了，明天找管理员重置。版本 v1.2 在 12:30 发布，预算 120 万。", "我忘记密码了,明天找管理员重置。版本 v1.2 在 12:30 发布,预算 120 万。"],
    ["请从列表里 select the item from the list，用 bot-runtime 的 Mastra 引擎。", "请从列表里 select the item from the list,用 bot-runtime 的 Mastra 引擎。"],
    ["第3。5节写完了。", "第3.5节写完了。"],
  ]) {
    assert.equal(redactTransferText(input), expected);
  }
});
