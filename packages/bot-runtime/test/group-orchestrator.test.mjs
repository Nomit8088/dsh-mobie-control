import assert from "node:assert/strict";
import { test } from "node:test";
import { BotError } from "@dsh-mobile/protocol";
import { BotLedger, GroupOrchestrator, planGroupSpeakers, resolveGroupExecutionPrivacy } from "../lib/index.js";

const bots = [
  { botId: "bot_a", name: "架构 Architect", persona: "expert", specialty: "data model" },
  { botId: "bot_b", name: "产品 Product", specialty: "用户需求与排期", capabilities: ["calendar"] },
  { botId: "bot_c", name: "测试 Quality", specialty: "test coverage and replay" },
];
const all = { routingMode: "all", maxChainReplies: 2 };
const ownerAccountId = `acc_${Buffer.alloc(16, 1).toString("base64url")}`;
const trigger = `acc_${Buffer.alloc(16, 2).toString("base64url")}`;
const nodeId = `bn_${"a".repeat(32)}`;

test("routing prioritizes explicit unique mentions, respects mode and ranks bilingual expertise", () => {
  const auto = { routingMode: "auto", maxChainReplies: 5 };
  assert.deepEqual(planGroupSpeakers({ group: all, bots, text: "all" }), ["bot_a", "bot_b"]);
  assert.deepEqual(planGroupSpeakers({ group: all, bots, text: "all", mentions: ["bot_c", "missing", "bot_c", "bot_a", "bot_b"] }), ["bot_c", "bot_a"]);
  assert.deepEqual(planGroupSpeakers({ group: { ...all, routingMode: "mention_only" }, bots, text: "hello" }), []);
  assert.deepEqual(planGroupSpeakers({ group: auto, bots, text: "梳理用户需求与排期，calendar" }), ["bot_b"]);
  assert.deepEqual(planGroupSpeakers({ group: auto, bots, text: "data model and test coverage" }), ["bot_c", "bot_a"]);
  assert.deepEqual(planGroupSpeakers({ group: auto, bots, text: "follow up", recentContext: "calendar" }), ["bot_b"]);
});

test("multi-account projection removes every account-private surface with usage charged to the trigger", () => {
  const shared = resolveGroupExecutionPrivacy({ visibilityMode: "multi_account", ownerAccountId, quotaMode: "owner_account" }, trigger, "bot_a");
  assert.deepEqual(shared, { quotaAccountId: trigger, personalMemory: false, personalInstructions: false,
    privateConnectors: false, dshDispatch: false, computer: false, browser: false, privateSkills: false });
  const personal = resolveGroupExecutionPrivacy({ visibilityMode: "single_account", ownerAccountId, quotaMode: "trigger_account" }, ownerAccountId, "bot_a");
  assert.equal(personal.personalMemory, false);
  assert.equal(personal.personalInstructions, false);
  assert.equal(personal.privateConnectors, true);
  assert.equal(personal.privateSkills, true);
  assert.equal(resolveGroupExecutionPrivacy({ visibilityMode: "single_account", ownerAccountId, quotaMode: "trigger_account" }, trigger, "bot_a").privateConnectors, false);
});

function fixture(t, buildEvents, { maxChainReplies = 3, hotWindowTokens = 256, routingMode = "auto", visibilityMode = "single_account" } = {}) {
  const ledger = new BotLedger(":memory:");
  const { groups } = ledger;
  const botIds = bots.map(bot => bot.botId);
  const policy = { groupId: "grp_shared_orchestrator", ownerAccountId, title: "Test Group", groupEpoch: 1, membershipRevision: 2, botIds,
    members: [{ accountId: ownerAccountId, role: "owner", displayName: "Owner", accountEpoch: 1, memberEpoch: 1 },
      { accountId: trigger, role: "member", displayName: "Trigger", accountEpoch: 1, memberEpoch: 2 }] };
  let group;
  if (visibilityMode === "multi_account") {
    groups.applySharedGroups(nodeId, [policy]);
    group = groups.getGroup(policy.groupId);
    if (group.routingMode !== routingMode || group.maxChainReplies !== maxChainReplies) {
      group = groups.updateGroup(group.groupId, group.revision, { routingMode, maxChainReplies });
    }
  } else {
    group = groups.createGroup({ nodeId, ownerAccountId, title: "Test Group", routingMode, maxChainReplies, botIds });
  }
  const anchor = { nodeId, accountId: ownerAccountId, botId: "bot_anchor" };
  const events = [];
  const finished = Promise.withResolvers();
  const engine = {
    async *sendTurnStream(input) {
      const { turnId, requestId } = input;
      const base = { turnId, requestId, threadId: `group:${group.groupId}` };
      yield { ...base, type: "started", model: "mock/model-a", startedAt: Date.now() };
      yield* buildEvents(input, base);
    },
  };
  const orchestrator = new GroupOrchestrator({ store: groups, engine, now: Date.now, hotWindowTokens, hotMaxMessages: 200,
    memoryBudgetTokens: 100, memoryRecallTopK: 5, assertAnchor: () => {},
    assertGroupAccess: (viewer, current) => {
      if (current.visibilityMode === "multi_account" && !groups.listMembers(current.groupId).some(m => m.memberId === viewer.accountId)) {
        throw new BotError("group/forbidden");
      }
    },
    resolveSpeaker: (viewer, _group, id) => {
      const bot = bots.find(entry => entry.botId === id);
      return bot && { ...bot, actor: { ...viewer, botId: id, context: { selectedModel: "mock/model-a" },
        scope: { botId: id, accountId: viewer.accountId } } };
    },
    assertSpeaker: () => {},
    routingCapabilities: async bot => { assert.equal(visibilityMode, "single_account"); return bot.capabilities ?? []; },
    turnTools: async () => { assert.equal(visibilityMode, "single_account"); return {}; },
    confirmationVisible: () => true,
    broadcast: (_group, frame) => {
      events.push(frame);
      if (frame.t === "bot/group/chain/terminal") finished.resolve(frame);
    },
  });
  t.after(async () => { await orchestrator.close(); ledger.close(); });
  return { ledger, groups, group, policy, anchor, events, finished, orchestrator };
}

test("auto handoffs are bounded, sequential, group-only and cannot hand back to the active speaker", async t => {
  const inputs = [];
  const fx = fixture(t, async function* (input, coordinates) {
    inputs.push(input);
    const ctx = input.groupContext;
    if (ctx.handoff) {
      assert.equal(ctx.handoff.request(ctx.speakerBotId), false);
      const target = ctx.speakerBotId === "bot_a" ? "bot_b" : "bot_a";
      assert.equal(ctx.handoff.request(target), true);
      assert.equal(ctx.handoff.request("bot_c"), false);
    }
    yield { ...coordinates, type: "terminal", status: "completed", text: `answer ${ctx.speakerBotId}`, finishedAt: Date.now() };
  });
  const { groups, group, orchestrator, anchor } = fx;
  for (let i = 0; i < 30; i++) groups.appendMessage({ groupId: group.groupId, senderKind: "account", senderId: ownerAccountId,
    senderName: "Owner", text: "设计测试数据模型与回放流程。".repeat(8) });
  groups.upsertMemory({ groupId: group.groupId, actor: "user", content: "Shared checklist", pinned: true });
  const sent = orchestrator.start(anchor, group, { groupId: group.groupId, requestId: "handoff", text: "Architect" }, "Owner");
  const terminal = await fx.finished.promise;
  assert.equal(terminal.status, "completed");
  assert.deepEqual(inputs.map(input => input.scope.botId), ["bot_a", "bot_b", "bot_a"]);
  assert.equal(inputs[2].groupContext.handoff, undefined);
  assert.equal(inputs[1].groupContext.messages.at(-1).senderId, "bot_a");
  assert.equal(inputs[1].groupContext.messages.at(-1).text, "answer bot_a");
  assert.equal(inputs[1].groupContext.memories[0].content, "Shared checklist");
  assert.ok(inputs[0].groupContext.summary);
  assert.ok(groups.getSummary(group.groupId).throughSeq < sent.message.seq);
  assert.equal(groups.getChain(group.groupId, sent.chainId).replyCount, 3);
  assert.deepEqual(fx.events.filter(event => event.t === "bot/group/turn/terminal").map(event => event.queuedBotIds),
    [["bot_b"], ["bot_a"], []]);
  assert.deepEqual(fx.events.map(event => event.seq), fx.events.map((_event, i) => i + 1));
});

test("multi-account orchestration skips private routing and tool assembly and projects only group memory", async t => {
  const inputs = [];
  const fx = fixture(t, async function* (input, coordinates) {
    inputs.push(input);
    yield { ...coordinates, type: "terminal", status: "completed", text: "Public collaboration", finishedAt: Date.now() };
  }, { visibilityMode: "multi_account" });
  const { groups, group, orchestrator, anchor } = fx;
  groups.upsertMemory({ groupId: group.groupId, actor: "user", content: "Group reference only", pinned: true });
  assert.throws(() => orchestrator.start(anchor, group, { groupId: group.groupId, requestId: "private-input", text: "files",
    attachments: [{ attachmentId: "att_private" }] }, "Owner"), { code: "group/forbidden" });
  orchestrator.start({ ...anchor, accountId: trigger }, group, { groupId: group.groupId, requestId: "shared-input", text: "用户需求与排期 calendar" }, "Trigger");
  assert.equal((await fx.finished.promise).status, "completed");
  assert.equal(inputs.length, 1);
  assert.equal(inputs[0].scope.botId, "bot_a", "private expertise and connected calendar did not influence selection");
  assert.ok(inputs[0].groupContext.members.every(member => member.specialty === undefined));
  assert.equal(inputs[0].groupContext.memories[0].content, "Group reference only");
  assert.equal(inputs[0].groupContext.privacy.privateConnectors, false);
  assert.equal(inputs[0].appConnectorActor, undefined);
  assert.equal(inputs[0].scope.accountId, trigger);
  assert.equal(inputs[0].modelOverride, "mock/model-a");
});

test("shared chat posts immediately during an active chain and keeps per-account receipts", { timeout: 5_000 }, async t => {
  const speakerStarted = Promise.withResolvers();
  const interrupted = Promise.withResolvers();
  t.after(() => interrupted.resolve());
  let turns = 0;
  const fx = fixture(t, async function* (input, coordinates) {
    turns++;
    input.signal.addEventListener("abort", interrupted.resolve, { once: true });
    speakerStarted.resolve(input.signal);
    await interrupted.promise;
    yield { ...coordinates, type: "terminal", status: "cancelled", finishedAt: Date.now() };
  }, { visibilityMode: "multi_account", routingMode: "mention_only" });
  const { group, groups, policy, anchor, orchestrator, events } = fx;
  const { groupId } = group;
  const member = { ...anchor, accountId: trigger };
  const human = { groupId, requestId: "same-id", text: "Hi group" };
  const active = orchestrator.start(member, group, { ...human, mentions: ["bot_a"] }, "Trigger");
  const signal = await speakerStarted.promise;
  const snapshot = orchestrator.snapshot(groupId, anchor);
  assert.equal(snapshot.triggerAccountId, trigger);
  assert.equal(snapshot.requestId, human.requestId);
  const posted = orchestrator.start(anchor, group, human, "Owner");
  assert.equal(posted.status, "completed");
  assert.notEqual(posted.chainId, active.chainId);
  assert.equal(posted.message.chainId, undefined);
  assert.deepEqual(events.at(-1), { t: "bot/group/message/created", groupId, message: posted.message });
  assert.deepEqual(orchestrator.start(anchor, group, human, "Owner"), { ...posted, duplicate: true });
  assert.throws(() => orchestrator.start(anchor, group, { ...human, text: "Changed" }, "Owner"), { code: "group/conflict" });
  assert.equal(groups.getChainByRequest(groupId, human.requestId, trigger).chainId, active.chainId);
  assert.equal(groups.getChainByRequest(groupId, human.requestId, ownerAccountId).chainId, posted.chainId);
  assert.equal(events.filter(frame => frame.t === "bot/group/message/created").length, 1);
  assert.equal(turns, 1);
  assert.equal(orchestrator.cancel(groupId, active.chainId, "stranger"), false);
  groups.applySharedGroups(nodeId, [{ ...policy, title: "Renamed" }]);
  orchestrator.enforcePolicy(groupId);
  assert.equal(signal.aborted, false);
  assert.equal(orchestrator.cancel(groupId, active.chainId, ownerAccountId), true);
  assert.equal((await fx.finished.promise).status, "cancelled");
  assert.deepEqual(groups.listMessages(groupId).items.map(message => message.senderId), [trigger, ownerAccountId]);
});

test("shared speakers skip interleaved chat and stop after the trigger is removed", { timeout: 5_000 }, async t => {
  const first = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const second = Promise.withResolvers();
  const interrupted = Promise.withResolvers();
  const fx = fixture(t, async function* (input, coordinates) {
    if (input.scope.botId === "bot_a") {
      input.signal.addEventListener("abort", resume.resolve, { once: true });
      first.resolve();
      await resume.promise;
      yield { ...coordinates, type: "terminal", status: "completed", text: "First reply", finishedAt: Date.now() };
      return;
    }
    input.signal.addEventListener("abort", interrupted.resolve, { once: true });
    yield { ...coordinates, type: "tool_progress", toolName: "bot_web_search", toolCallId: "search",
      phase: "failed", summary: "Sensitive provider detail", at: Date.now() };
    second.resolve(input);
    await interrupted.promise;
    yield { ...coordinates, type: "delta", kind: "text", delta: "A reply after revocation", at: Date.now() };
  }, { visibilityMode: "multi_account", routingMode: "mention_only" });
  t.after(() => { resume.resolve(); interrupted.resolve(); });
  const { group, groups, policy, anchor, orchestrator, events } = fx;
  const { groupId } = group;
  const member = { ...anchor, accountId: trigger };
  const active = orchestrator.start(member, group, { groupId, requestId: "chain", text: "Question", mentions: ["bot_a", "bot_b"] }, "Trigger");
  await first.promise;
  orchestrator.start(anchor, group, { groupId, requestId: "chat", text: "Interleaved chat" }, "Owner");
  resume.resolve();
  const input = await second.promise;
  assert.deepEqual(input.groupContext.messages.map(message => message.text), ["First reply"]);
  assert.equal(events.find(frame => frame.t === "bot/group/tool/progress").summary, undefined);
  groups.applySharedGroups(nodeId, [{ ...policy, members: [policy.members[0]], membershipRevision: 3 }]);
  orchestrator.enforcePolicy(groupId);
  assert.equal(input.signal.aborted, true);
  assert.equal((await fx.finished.promise).status, "partial");
  assert.equal(groups.getChain(groupId, active.chainId).replyCount, 1);
  assert.deepEqual(groups.listMessages(groupId).items.map(message => message.text), ["Question", "Interleaved chat", "First reply"]);
});
