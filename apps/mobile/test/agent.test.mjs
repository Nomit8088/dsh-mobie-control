/**
 * On-device assistant coverage (需求③, D3):
 *  - T0 offline routing: reminder/sms/open/photo phrasings, loose time parse;
 *  - arg validation: missing/unknown/wrong-typed fields refuse;
 *  - T2 loop: invalid JSON and hallucinated args are fed back, never executed;
 *    external skills confirm with the STRUCTURED summary; bounded tool calls.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { T0_SKILLS, matchSkillOffline, parseLooseTime, validateSkillArgs, isAllowedDeepLink } from "../src/agent/skills.ts";
import { runAgentTurn } from "../src/agent/loop.ts";
import { createDeepSeekModel } from "../src/agent/deepseek.ts";

const NOW = new Date("2026-10-24T10:00:00").getTime();

function skillById(id) {
  const skill = T0_SKILLS.find((candidate) => candidate.id === id);
  assert.ok(skill, "skill exists: " + id);
  return skill;
}

test("offline router: reminder phrasing lands on calendar.insert with a future time", () => {
  const match = matchSkillOffline("提醒我 18:30 开会", NOW);
  assert.ok(match);
  assert.equal(match.skill.id, "calendar.insert");
  assert.equal(typeof match.args.beginMs, "number");
  assert.ok(match.args.beginMs > NOW);
});

test("offline router: sms draft phrasing extracts number and body", () => {
  const match = matchSkillOffline("给 13800138000 发短信 我晚点到", NOW);
  assert.ok(match);
  assert.equal(match.skill.id, "sms.draft");
  assert.equal(match.args.phoneNumber, "13800138000");
  assert.equal(match.args.body, "我晚点到");
});

test("offline router: open phrasing upgrades bare domains to https", () => {
  const match = matchSkillOffline("打开 example.com/train", NOW);
  assert.ok(match);
  assert.equal(match.skill.id, "app.open");
  assert.equal(match.args.url, "https://example.com/train");
});

test("offline router: photo phrasing hits photos.recent (read risk)", () => {
  const match = matchSkillOffline("看看最近的照片", NOW);
  assert.ok(match);
  assert.equal(match.skill.id, "photos.recent");
  assert.equal(match.skill.risk, "read");
});

test("offline router: unmatched input returns null (falls through to T2)", () => {
  assert.equal(matchSkillOffline("帮我订下周去上海的高铁票", NOW), null);
});

test("parseLooseTime: past time today rolls to tomorrow; 明天 wins", () => {
  const rolled = parseLooseTime("提醒我 8:00 喝水", NOW);
  assert.ok(rolled > NOW);
  const tomorrow = parseLooseTime("明天 9点 站会", NOW);
  const expected = new Date(NOW);
  expected.setDate(expected.getDate() + 1);
  expected.setHours(9, 0, 0, 0);
  assert.equal(tomorrow, expected.getTime());
});

test("validateSkillArgs: required, unknown and wrong-typed fields refuse", () => {
  const skill = skillById("sms.draft");
  assert.equal(validateSkillArgs(skill, {}).ok, false);
  assert.equal(validateSkillArgs(skill, { phoneNumber: "1", body: "hi", extra: 1 }).ok, false);
  assert.equal(validateSkillArgs(skill, { phoneNumber: "1", body: 7 }).ok, false);
  assert.equal(validateSkillArgs(skill, { phoneNumber: "1", body: "hi" }).ok, true);
});

// ---------------------------------------------------------------------------
// T2 loop
// ---------------------------------------------------------------------------

function fakeContext(overrides = {}) {
  return {
    mediaRecent: async () => [{ id: 1 }],
    openCalendarDraft: async () => true,
    openSmsDraft: async () => true,
    openDeepLink: async () => true,
    now: () => NOW,
    ...overrides,
  };
}

test("loop: happy path executes a valid tool and returns the final text", async () => {
  const calls = [];
  const confirmations = [];
  const script = [
    { tool_calls: [{ name: "photos.recent", arguments: JSON.stringify({ limit: 5 }) }] },
    { text: "找到 1 张" },
  ];
  let step = 0;
  const result = await runAgentTurn({
    input: "最近的照片",
    skills: T0_SKILLS,
    context: fakeContext(),
    callModel: async (request) => {
      calls.push(request.messages.length);
      const response = script[step];
      step += 1;
      return response ?? { text: "" };
    },
    confirm: async (skill, args) => {
      confirmations.push(skill.summarize(args));
      return true;
    },
  });
  assert.equal(result.text, "找到 1 张");
  assert.equal(result.toolCalls, 1);
  assert.deepEqual(confirmations, []); // read-risk: no confirmation
});

test("loop: hallucinated/invalid JSON args are fed back, never executed", async () => {
  const executed = [];
  const context = fakeContext({
    mediaRecent: async (...args) => {
      executed.push(args);
      return [];
    },
  });
  const events = [];
  const script = [
    { tool_calls: [{ name: "photos.recent", arguments: "{not json" }] },
    { tool_calls: [{ name: "photos.recent", arguments: JSON.stringify({ limit: "many" }) }] },
    { text: "参数有误，已放弃" },
  ];
  let step = 0;
  const result = await runAgentTurn({
    input: "找照片",
    skills: T0_SKILLS,
    context,
    callModel: async () => {
      const response = script[step];
      step += 1;
      return response ?? { text: "" };
    },
    onEvent: (event) => events.push(event),
  });
  assert.equal(executed.length, 0);
  assert.equal(events.filter((event) => event.kind === "tool-rejected").length, 2);
  assert.equal(result.text, "参数有误，已放弃");
});

test("loop: external skill refuses without confirmation and runs with it", async () => {
  const opened = [];
  const context = fakeContext({
    openDeepLink: async (url) => {
      opened.push(url);
      return true;
    },
  });
  const callOnce = (confirm) =>
    runAgentTurn({
      input: "打开 https://example.com",
      skills: T0_SKILLS,
      context,
      callModel: async () => ({ tool_calls: [{ name: "app.open", arguments: JSON.stringify({ url: "https://example.com" }) }] }),
      ...(confirm === null ? {} : { confirm }),
    });
  const refused = await callOnce(async () => false);
  assert.equal(opened.length, 0);

  const script = [
    undefined, // placeholder — see callModel below
  ];
  void script;
  let turn = 0;
  const allowed = await runAgentTurn({
    input: "打开 https://example.com",
    skills: T0_SKILLS,
    context,
    callModel: async () => {
      turn += 1;
      return turn === 1
        ? { tool_calls: [{ name: "app.open", arguments: JSON.stringify({ url: "https://example.com" }) }] }
        : { text: "已打开" };
    },
    confirm: async () => true,
  });
  assert.equal(allowed.text, "已打开");
  assert.deepEqual(opened, ["https://example.com"]);
  void refused;
});

test("loop: caps tool calls at the budget", async () => {
  let modelCalls = 0;
  const result = await runAgentTurn({
    input: "loop",
    skills: T0_SKILLS,
    context: fakeContext(),
    maxToolCalls: 2,
    callModel: async (request) => {
      modelCalls += 1;
      if (request.tools.length === 0) return { text: "收尾" };
      return { tool_calls: [{ name: "photos.recent", arguments: "{}" }] };
    },
    confirm: async () => true,
  });
  assert.ok(result.text.length > 0);
  assert.equal(result.toolCalls, 2);
});

// ---------------------------------------------------------------------------
// tool_call id round-trip (OpenAI wire shape)
// ---------------------------------------------------------------------------

test("deepseek adapter round-trips tool_call ids in the OpenAI wire shape", async () => {
  const bodies = [];
  const fetchImpl = async (_url, init) => {
    bodies.push(JSON.parse(init.body));
    const first = bodies.length === 1;
    return {
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          choices: [
            {
              message: first
                ? {
                    content: null,
                    tool_calls: [
                      { id: "call_abc123", type: "function", function: { name: "photos.recent", arguments: JSON.stringify({ limit: 3 }) } },
                    ],
                  }
                : { content: "找到 3 张" },
            },
          ],
        }),
    };
  };
  const callModel = createDeepSeekModel({ apiKey: "test-key", fetchImpl });
  const result = await runAgentTurn({
    input: "最近的照片",
    skills: T0_SKILLS,
    context: fakeContext({ mediaRecent: async () => [{ id: 1 }, { id: 2 }, { id: 3 }] }),
    callModel,
  });

  assert.equal(result.text, "找到 3 张");
  assert.equal(bodies.length, 2);

  // The SECOND outbound request carries the assistant tool call + its result.
  const messages = bodies[1].messages;
  const assistant = messages.find((message) => message.role === "assistant");
  assert.ok(assistant, "assistant message is sent back");
  assert.equal(assistant.tool_calls.length, 1);
  assert.equal(assistant.tool_calls[0].id, "call_abc123");
  assert.equal(assistant.tool_calls[0].type, "function");
  assert.equal(assistant.tool_calls[0].function.name, "photos.recent");
  assert.equal(assistant.tool_calls[0].function.arguments, JSON.stringify({ limit: 3 }));
  assert.equal(assistant.tool_calls[0].name, undefined); // never the flat loop shape

  const tool = messages.find((message) => message.role === "tool");
  assert.ok(tool, "tool result is sent back");
  assert.equal(tool.tool_call_id, "call_abc123"); // real model id, not "name:N"
  assert.match(tool.content, /"count":3/);
});

test("deepseek adapter synthesises a unique id when the API omits one", async () => {
  const bodies = [];
  const fetchImpl = async (_url, init) => {
    bodies.push(JSON.parse(init.body));
    const first = bodies.length === 1;
    return {
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          choices: [
            {
              message: first
                ? {
                    tool_calls: [
                      { function: { name: "photos.recent", arguments: "{}" } },
                      { function: { name: "photos.recent", arguments: "{}" } },
                    ],
                  }
                : { content: "完成" },
            },
          ],
        }),
    };
  };
  const callModel = createDeepSeekModel({ apiKey: "test-key", fetchImpl });
  await runAgentTurn({ input: "照片", skills: T0_SKILLS, context: fakeContext(), callModel });

  const assistant = bodies[1].messages.find((message) => message.role === "assistant");
  const ids = assistant.tool_calls.map((call) => call.id);
  assert.equal(ids.length, 2);
  assert.ok(ids.every((id) => typeof id === "string" && id.length > 0));
  assert.notEqual(ids[0], ids[1]); // unique within the turn
  const toolIds = bodies[1].messages.filter((message) => message.role === "tool").map((message) => message.tool_call_id);
  assert.deepEqual(toolIds, ids); // tool_call_id mirrors the model call ids
});

test("loop: a transport without ids still gets matching tool_call_id values", async () => {
  const senders = [];
  let step = 0;
  await runAgentTurn({
    input: "最近的照片",
    skills: T0_SKILLS,
    context: fakeContext(),
    callModel: async (request) => {
      senders.push(request.messages);
      step += 1;
      return step === 1 ? { tool_calls: [{ name: "photos.recent", arguments: "{}" }] } : { text: "ok" };
    },
  });
  const assistant = senders[1].find((message) => message.role === "assistant");
  const tool = senders[1].find((message) => message.role === "tool");
  assert.equal(typeof assistant.tool_calls[0].id, "string");
  assert.equal(assistant.tool_calls[0].type, "function");
  assert.equal(assistant.tool_calls[0].id, tool.tool_call_id);
});

// ---------------------------------------------------------------------------
// deep-link scheme whitelist + confirmation card content
// ---------------------------------------------------------------------------

test("app.open only accepts the whitelisted URL schemes", async () => {
  assert.equal(isAllowedDeepLink("https://example.com/x"), true);
  assert.equal(isAllowedDeepLink("http://example.com"), true);
  assert.equal(isAllowedDeepLink("mailto:a@b.c"), true);
  assert.equal(isAllowedDeepLink("tel:+8613800138000"), true);
  assert.equal(isAllowedDeepLink("sms:10086"), true);
  assert.equal(isAllowedDeepLink("geo:31.2,121.5"), true);
  assert.equal(isAllowedDeepLink("HTTPS://EXAMPLE.COM"), true); // scheme is case-insensitive

  const refused = [
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "file:///data/data/com.example/db",
    "content://com.android.contacts/data",
    "intent://scan/#Intent;scheme=zxing;end",
    "dshmobile://open",
    "ftp://host/file",
    "example.com", // bare host is not a URL at the skill boundary
  ];
  for (const url of refused) {
    assert.equal(isAllowedDeepLink(url), false, "must refuse " + url);
  }

  const opened = [];
  const skill = skillById("app.open");
  const context = fakeContext({
    openDeepLink: async (url) => {
      opened.push(url);
      return true;
    },
  });
  await assert.rejects(() => skill.execute({ url: "javascript:alert(1)" }, context), /不支持的链接协议/);
  assert.deepEqual(opened, []);
  await skill.execute({ url: "https://example.com/x" }, context);
  assert.deepEqual(opened, ["https://example.com/x"]);
});

test("sms.draft confirmation summary shows the structured body, not prose", () => {
  const skill = skillById("sms.draft");
  const summary = skill.summarize({ phoneNumber: "13800138000", body: "我晚点到，先开会" });
  assert.match(summary, /13800138000/);
  assert.match(summary, /我晚点到，先开会/);
  // Confirmation is scrollable and must show the complete structured body.
  const full = skill.summarize({ phoneNumber: "1", body: "x".repeat(500) });
  assert.ok(full.includes("x".repeat(500)), "confirmation must not hide the end of the message");
});
