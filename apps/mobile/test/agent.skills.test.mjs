import test from "node:test";
import assert from "node:assert/strict";
import { T0_SKILLS, availableSkills, matchSkillOffline, parseLooseTime, validateSkillArgs } from "../src/agent/skills.ts";
import { createNativeSkillContext } from "../src/agent/context.ts";

const NOW = new Date(2026, 9, 26, 11, 0, 0).getTime(); // Monday, local device clock.
const at = (day, hour, minute = 0) => new Date(2026, 9, day, hour, minute, 0).getTime();
const skill = (id) => {
  const value = T0_SKILLS.find((entry) => entry.id === id);
  assert.ok(value, id);
  return value;
};

for (const input of [
  "不要打开相册，告诉我怎么关闭照片权限", "别再找照片了", "怎么查看照片权限？", "如何新建日程", "相册是什么",
  "能不能帮我查看照片", "明天下午3点提醒我开会吗？", "取消提醒我18:30开会", "关闭相册权限", "我不想看照片",
  "订闹钟 7:00", "明天早上7点叫醒我", "每天18:30提醒我喝水", "开会", "提醒我开会", "下周几3点提醒我开会",
  "明天3点或4点提醒我开会", "给13800138000转账100元", "打开微信", "删除最近照片", "帮我订下周去上海的高铁票",
]) {
  test("uncertain or unsupported request falls through: " + input, () => assert.equal(matchSkillOffline(input, NOW), null));
}

for (const [input, expected] of [
  ["明天下午3点提醒我开会", at(27, 15)],
  ["明天下午三点半提醒我开会", at(27, 15, 30)],
  ["提醒我18:30开会", at(26, 18, 30)],
  ["明天上午9点15分提醒我开会", at(27, 9, 15)],
  ["周五下午3点提醒我开会", at(30, 15)],
  ["本周五下午3点提醒我开会", at(30, 15)],
  ["下周一下午3点提醒我开会", new Date(2026, 10, 2, 15).getTime()],
  ["下下周一下午3点提醒我开会", new Date(2026, 10, 9, 15).getTime()],
  ["星期日下午3点提醒我开会", new Date(2026, 10, 1, 15).getTime()],
  ["明天中午12点提醒我吃饭", at(27, 12)],
  ["明天凌晨12点提醒我出发", at(27, 0)],
  ["今晚8点提醒我散步", at(26, 20)],
]) {
  test("explicit local time routes correctly: " + input, () => {
    const match = matchSkillOffline(input, NOW);
    assert.equal(match?.skill.id, "calendar.insert");
    assert.equal(match.args.beginMs, expected);
  });
}

for (const input of [
  "今天8点提醒我开会", "本周一8点提醒我开会", "明天25:00提醒我开会", "明天12:61提醒我开会",
  "明天3点到4点提醒我开会", "下个月3号下午3点提醒我开会", "周末3点提醒我开会", "三天后3点提醒我开会",
  "明天周五下午3点提醒我开会", "明天晚上3点提醒我开会", "明天上午15点提醒我开会", "大约明天下午3点提醒我开会",
]) {
  test("ambiguous or invalid local time refuses: " + input, () => {
    assert.equal(parseLooseTime(input, NOW), undefined);
    assert.equal(matchSkillOffline(input, NOW), null);
  });
}

test("unqualified elapsed clock time rolls once, explicit today does not", () => {
  assert.equal(parseLooseTime("提醒我8:00喝水", NOW), at(27, 8));
  assert.equal(parseLooseTime("今天8:00提醒我喝水", NOW), undefined);
});

test("explicit SMS body is preserved as data, including questions and negations", () => {
  const match = matchSkillOffline("给 13800138000 发短信 你怎么还没到？不要忘记钥匙", NOW);
  assert.equal(match?.skill.id, "sms.draft");
  assert.deepEqual(match.args, { phoneNumber: "13800138000", body: "你怎么还没到？不要忘记钥匙" });
});

test("positive read/open commands retain supported arguments", () => {
  assert.deepEqual(matchSkillOffline("看看最近的照片", NOW)?.args, { limit: 10 });
  assert.deepEqual(matchSkillOffline("列出最近3天的照片", NOW)?.args, { limit: 10, days: 3 });
  assert.equal(matchSkillOffline("查看近期日程", NOW)?.skill.id, "calendar.upcoming");
  assert.equal(matchSkillOffline("查看已授权文件夹", NOW)?.skill.id, "files.roots");
  assert.deepEqual(matchSkillOffline("打开example.com/train", NOW)?.args, { url: "https://example.com/train" });
  assert.deepEqual(matchSkillOffline("打开tel:10086", NOW)?.args, { url: "tel:10086" });
  assert.equal(matchSkillOffline("打开javascript:alert(1)", NOW), null);
});

test("confirmation summaries show local date, timezone and full critical fields", () => {
  const body = "长短信内容".repeat(100) + "不要遗漏的末尾";
  const sms = skill("sms.draft").summarize({ phoneNumber: "13800138000", body });
  assert.ok(sms.includes(body));
  assert.ok(sms.includes("13800138000"));
  const summary = skill("calendar.insert").summarize({ title: "开会", beginMs: at(27, 15), endMs: at(27, 16), note: "完整会议备注" });
  assert.match(summary, /2026-10-27 15:00/);
  assert.match(summary, /2026-10-27 16:00/);
  assert.match(summary, /UTC[+-]\d{2}:\d{2}/);
  assert.match(summary, /完整会议备注/);
  assert.match(summary, /保存需在日历中完成/);
});

test("draft results explicitly do not claim save/send completion", async () => {
  const context = { now: () => NOW, openCalendarDraft: async () => true, openSmsDraft: async () => true };
  assert.deepEqual(await skill("calendar.insert").execute({ title: "开会", beginMs: at(27, 15) }, context),
    { ok: true, opened: true, saved: false, requiresUserSave: true });
  assert.deepEqual(await skill("sms.draft").execute({ phoneNumber: "10086", body: "hi" }, context),
    { ok: true, opened: true, sent: false, requiresUserSend: true });
});

test("calendar invalid dates or reversed time cannot reach native editor", async () => {
  let opened = 0;
  const context = { now: () => NOW, openCalendarDraft: async () => { opened++; return true; } };
  for (const args of [{ title: "x", beginMs: 1e30 }, { title: "x", beginMs: 2, endMs: 1 }, { title: "x", endMs: 1 }]) {
    assert.equal(validateSkillArgs(skill("calendar.insert"), args).ok, false);
    await assert.rejects(() => skill("calendar.insert").execute(args, context));
  }
  assert.equal(opened, 0);
});

test("availableSkills only advertises supported methods, with writes self-confirming", () => {
  assert.deepEqual(availableSkills({ now: () => NOW }), []);
  const enabled = availableSkills({ now: () => NOW, fsRead: async () => ({}), calendarUpcoming: async () => [] });
  assert.deepEqual(enabled.map((entry) => entry.id), ["calendar.upcoming", "files.read"]);
  assert.equal(skill("files.write").risk, "write-local");
  assert.equal(skill("files.write").selfConfirming, true);
});

function kernel(overrides = {}) {
  return { fsRoots: () => ["/kernel"], fsList: async () => { throw new Error("bypassed executor"); },
    fsRead: async () => { throw new Error("bypassed executor"); }, fsWrite: async () => { throw new Error("bypassed executor"); },
    mediaRecent: async () => [], calendarUpcoming: async () => [{ title: "event" }], toolStates: async () => [], ...overrides };
}

test("without executor, file methods and file skills are absent despite kernel support", () => {
  const context = createNativeSkillContext({}, kernel());
  for (const method of ["listFileRoots", "fsList", "fsRead", "fsWrite"]) assert.equal(context[method], undefined);
  assert.ok(availableSkills(context).every((entry) => !entry.id.startsWith("files.")));
});

test("context preserves native calendar positional arguments and binds optional methods", async () => {
  const calls = [];
  const context = createNativeSkillContext({ openCalendarDraft: async (...args) => { calls.push(args); return true; } }, kernel());
  await context.openCalendarDraft("x", undefined, undefined, "note");
  assert.deepEqual(calls, [["x", undefined, undefined, "note"]]);
  assert.equal(context.openSmsDraft, undefined);
  assert.equal(context.openDeepLink, undefined);
  const result = await skill("calendar.upcoming").execute({}, context);
  assert.deepEqual(result, { ok: true, count: 1, events: [{ title: "event" }] });
});

test("all file skills go through executor with mapped arguments and the same cancellation signal", async () => {
  const calls = [];
  const controller = new AbortController();
  const roots = [{ path: "content://provider/tree/a", displayName: "A", writable: true }];
  const context = createNativeSkillContext({}, kernel(), { executeLocal: async (tool, args, options) => {
    calls.push({ tool, args, options });
    return tool === "fs.roots" ? { ok: true, roots } : { ok: true, tool };
  } });
  assert.deepEqual(await skill("files.roots").execute({}, context, controller.signal), { ok: true, roots });
  await skill("files.list").execute({ root: roots[0].path }, context, controller.signal);
  await skill("files.read").execute({ path: roots[0].path + "/file" }, context, controller.signal);
  await skill("files.write").execute({ path: roots[0].path + "/file", dataBase64: "aGk=", append: true }, context, controller.signal);
  assert.deepEqual(calls.map(({ tool, args }) => ({ tool, args })), [
    { tool: "fs.roots", args: {} },
    { tool: "fs.list", args: { root: roots[0].path, max: 50 } },
    { tool: "fs.read", args: { path: roots[0].path + "/file", offset: 0, maxBytes: 65536 } },
    { tool: "fs.write", args: { path: roots[0].path + "/file", data: "aGk=", append: true } },
  ]);
  assert.ok(calls.every((call) => call.options.signal === controller.signal));
});

test("write support is withheld when native kernel lacks writes", () => {
  const context = createNativeSkillContext({}, kernel({ fsWrite: undefined }), { executeLocal: async () => ({}) });
  assert.equal(context.fsWrite, undefined);
  assert.ok(!availableSkills(context).some((entry) => entry.id === "files.write"));
});

test("executor denial is propagated and never falls back to kernel operations", async () => {
  const denied = new Error("policy denied");
  const context = createNativeSkillContext({}, kernel(), { executeLocal: async () => { throw denied; } });
  await assert.rejects(() => skill("files.read").execute({ path: "/not-authorized" }, context), (error) => error === denied);
});

test("aborted file skill never enters executor", async () => {
  let calls = 0;
  const controller = new AbortController();
  controller.abort();
  const context = createNativeSkillContext({}, kernel(), { executeLocal: async () => { calls++; return {}; } });
  await assert.rejects(() => skill("files.write").execute({ path: "/x", dataBase64: "YQ==" }, context, controller.signal), { name: "AbortError" });
  assert.equal(calls, 0);
});

test("root results validate executor output and cannot fabricate access", async () => {
  for (const result of [{ ok: false, roots: [] }, { roots: [{ path: "" }] }, { roots: [{ path: "/x", writable: "yes" }] }, {}]) {
    const context = createNativeSkillContext({}, kernel(), { executeLocal: async () => result });
    await assert.rejects(() => context.listFileRoots(), /无效的文件夹列表/);
  }
  const context = createNativeSkillContext({}, kernel(), { executeLocal: async () => [{ path: "/allowed", extra: "ignored" }] });
  assert.deepEqual(await context.listFileRoots(), [{ path: "/allowed" }]);
});

for (const [id, args] of [
  ["files.list", { root: "/x", max: 201 }], ["files.read", { path: "/x", offset: -1 }],
  ["files.read", { path: "/x", maxBytes: 184321 }], ["files.write", { path: "/x", dataBase64: "not base64!" }],
  ["files.write", { path: "/x", dataBase64: "" }], ["files.write", { path: " ", dataBase64: "YQ==" }],
  ["calendar.upcoming", { days: 32 }], ["calendar.upcoming", { max: 101 }],
]) {
  test("invalid tool arguments are refused before execution: " + id + " " + JSON.stringify(args), async () => {
    assert.equal(validateSkillArgs(skill(id), args).ok, false);
    await assert.rejects(() => skill(id).execute(args, { now: () => NOW }));
  });
}
