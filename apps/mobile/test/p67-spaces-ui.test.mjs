/**
 * P6/P7 presentation and Gateway policy store: space chip and picker, memory rows, classification preview, transfer
 * card, knowledge state mapping, the Gateway space policy draft/save rules, and the screen wiring.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { BOT_KNOWLEDGE_REASONS, BOT_KNOWLEDGE_STATES } from "@dsh-mobile/protocol";
import { EMPTY_BOT_SPACES } from "../src/store/bot-spaces.ts";
import { KNOWLEDGE_REASON_TEXT } from "../src/store/bot-knowledge.ts";
import {
  BotSpacePolicyStore,
  connectorResource,
  draftFromGrant,
  knowledgeResource,
  newSpacePolicyDraft,
  validateSpacePolicyDraft,
  withResource,
  withoutResource,
} from "../src/store/bot-space-policy.ts";
import {
  KNOWLEDGE_STATE_LABELS,
  NOTION_MCP_NOT_DEDICATED_TEXT,
  describeKnowledgeLibrary,
} from "../src/ui/codex/bot-knowledge-view.ts";
import {
  SPACES_LEGACY_MEMORY_TEXT,
  batchView,
  classifyPreviewView,
  composerSpaceChip,
  messageSpaceBadge,
  spaceDisplayName,
  spaceMemoryRow,
  spacePickerOptions,
  spacePolicyRow,
  threadSpaceSubtitle,
  transferCardView,
  transferSourceMessages,
} from "../src/ui/codex/bot-space-view.ts";
import { SPACE_PERSONAL, SPACE_TECH, memoryEntry, newSpacesState } from "./support/bot-spaces-node.mjs";

const items = newSpacesState().items;
const snap = extra => ({ ...EMPTY_BOT_SPACES, supported: true, connKey: "k", threadId: "thr_a", items, ...extra });

test("space names, topic subtitle and composer chip follow the node-reported route and the user's choice", () => {
  assert.equal(spaceDisplayName(items[0]), "个人空间");
  assert.equal(spaceDisplayName(items[1]), "Kingeye", "owner alias first");
  assert.equal(threadSpaceSubtitle({ ...EMPTY_BOT_SPACES }, "thr_a"), null, "old nodes show nothing");
  assert.equal(threadSpaceSubtitle(snap(), "thr_a"), null, "unbound topic");
  const bound = snap({ threadRoutes: { thr_a: { spaceId: SPACE_TECH, contextId: "thr_a" } } });
  assert.equal(threadSpaceSubtitle(bound, "thr_a"), "Kingeye");

  assert.equal(composerSpaceChip({ ...EMPTY_BOT_SPACES }, "thr_a").visible, false);
  assert.equal(composerSpaceChip(snap({ items: [] }), "thr_a").visible, false);
  assert.equal(composerSpaceChip(snap(), "thr_a").label, "选择空间");
  assert.equal(composerSpaceChip(bound, "thr_a").label, "空间：Kingeye");
  assert.equal(composerSpaceChip(snap({ selection: { threadId: "thr_a", spaceId: SPACE_PERSONAL, mode: "bind" } }), "thr_a").label, "本话题空间：个人空间");
  const temp = composerSpaceChip({ ...bound, selection: { threadId: "thr_a", spaceId: SPACE_PERSONAL, mode: "temporary" } }, "thr_a");
  assert.equal(temp.label, "仅下一条：个人空间");
  assert.match(temp.accessibilityLabel, /不改变本话题空间/);
  assert.equal(composerSpaceChip({ ...bound, selection: { threadId: "thr_b", spaceId: SPACE_PERSONAL, mode: "temporary" } }, "thr_a").label,
    "空间：Kingeye", "a choice for another topic is ignored");
});

test("picker notes say whether a choice binds the topic or applies to one message", () => {
  const empty = spacePickerOptions(snap(), "thr_a", true);
  assert.match(empty[0].note, /发送第一条消息后本话题归入/);
  const bound = snap({ threadRoutes: { thr_a: { spaceId: SPACE_TECH, contextId: "thr_a" } } });
  const options = spacePickerOptions(bound, "thr_a", false);
  assert.equal(options.find(o => o.spaceId === SPACE_TECH).note, "本话题当前空间");
  assert.equal(options.find(o => o.spaceId === SPACE_TECH).selected, true);
  assert.match(options.find(o => o.spaceId === SPACE_PERSONAL).note, /仅下一条消息使用，不改变本话题空间/);
  assert.equal(messageSpaceBadge({ mode: "primary", spaceId: SPACE_TECH, contextId: "c", threadId: "t", requestId: "r", turnId: "u" }, items), null);
  assert.equal(messageSpaceBadge({ mode: "temporary", spaceId: SPACE_PERSONAL, contextId: "ctx_1", threadId: "t", requestId: "r", turnId: "u" }, items), "临时 · 个人空间");
});

test("memory rows, classification preview with exact entries and the global warning, batch results", () => {
  const legacy = spaceMemoryRow(memoryEntry("u_1", "unclassified", { legacyLevel: "account" }));
  assert.equal(legacy.title, "content u_1");
  assert.match(legacy.meta, /原我的记忆（L1）/);
  assert.match(spaceMemoryRow(memoryEntry("g_1", "global", { evidence: "user_message" })).meta, /来自你的明确要求/);
  const entries = [memoryEntry("u_1", "unclassified"), memoryEntry("u_2", "unclassified")];
  const toSpace = classifyPreviewView({ batchId: "mb_1", target: { level: "space", spaceId: SPACE_TECH }, targetRevision: 1, entries, unknown: false }, items);
  assert.equal(toSpace.title, "将移动以下 2 条到「Kingeye」");
  assert.deepEqual(toSpace.lines, ["content u_1", "content u_2"]);
  assert.equal(toSpace.warning, null);
  const toGlobal = classifyPreviewView({ batchId: "mb_2", ownerActionId: "own_1", target: { level: "global" }, entries, unknown: false }, items);
  assert.match(toGlobal.title, /全局偏好/);
  assert.match(toGlobal.warning, /所有空间/);
  assert.equal(toGlobal.confirmLabel, "我确认提升为全局");
  assert.equal(classifyPreviewView({ batchId: "mb_2", target: { level: "global" }, entries, unknown: true }, items).confirmLabel, "核对并重试原批次");
  const batch = { batchId: "mb_1", target: { level: "space", spaceId: SPACE_TECH }, memoryIds: ["u_1"], changed: 1, revision: 1, undone: false };
  assert.deepEqual(batchView(batch, items), { text: "已移动 1 条到Kingeye", canUndo: true });
  assert.equal(batchView({ ...batch, undone: true }, items).canUndo, false);
  assert.match(SPACES_LEGACY_MEMORY_TEXT, /不会注入/);
});

test("transfer card shows exact text, bytes and expiry; only a pending unexpired card can be decided", () => {
  const card = {
    request: {}, transferId: "tr_1", digest: "a".repeat(64), expiresAt: 10_000, state: "pending", busy: false, unknown: false, error: null,
    preview: { fromSpaceId: SPACE_TECH, toSpaceId: SPACE_PERSONAL, targetRef: { libraryId: "lib_n", rootRef: "r_1" }, title: "笔记", text: "正文", bytes: 12 },
  };
  const view = transferCardView(card, items, 5_000);
  assert.equal(view.route, "Kingeye → 个人空间");
  assert.equal(view.target, "目标库 lib_n · 根页 r_1");
  assert.equal(view.text, "正文");
  assert.match(view.size, /12 字节/);
  assert.equal(view.canDecide, true);
  const expired = transferCardView(card, items, 10_000);
  assert.equal(expired.canDecide, false);
  assert.equal(expired.canPrepareAgain, true);
  assert.match(expired.status, /过期/);
  assert.equal(transferCardView({ ...card, state: "invalidated" }, items, 5_000).canPrepareAgain, true);
  assert.match(transferCardView({ ...card, state: "rejected" }, items, 5_000).status, /未创建任何内容/);
  assert.equal(transferCardView({ ...card, busy: true }, items, 5_000).canDecide, false);
  assert.deepEqual(transferSourceMessages([
    { messageId: "user:t1", role: "user", text: "a" }, { messageId: "local:req", role: "user", text: "b" }, { messageId: "assistant:t1", role: "assistant", text: " " },
  ]).map(m => m.messageId), ["user:t1"], "only node-assigned, non-empty messages");
});

test("every knowledge state and reason maps to plain text and a fixed action set", () => {
  for (const state of BOT_KNOWLEDGE_STATES) assert.ok(/[\u4e00-\u9fa5]/.test(KNOWLEDGE_STATE_LABELS[state]), state);
  for (const reason of BOT_KNOWLEDGE_REASONS) assert.ok(/[\u4e00-\u9fa5]/.test(KNOWLEDGE_REASON_TEXT[reason]), reason);
  const notion = { libraryId: "lib_n", spaceId: SPACE_PERSONAL, provider: "notion", actions: ["read", "write"], revision: 1 };
  const obsidian = { libraryId: "lib_o", spaceId: SPACE_TECH, provider: "obsidian", actions: ["read", "sync"], revision: 1 };
  const d = (view, state, extra = {}) => describeKnowledgeLibrary({ ...view, state, ...extra });
  assert.deepEqual(d(notion, "unconnected").actions, ["connect"]);
  assert.equal(d(notion, "unconnected").label, "未连接");
  assert.deepEqual(d(notion, "awaiting_roots").actions, ["roots", "disconnect"]);
  assert.deepEqual(d(notion, "ready", { roots: [{ rootId: "r_1", title: "收集箱" }] }).actions, ["query", "roots", "template", "disconnect"]);
  assert.equal(d(notion, "ready", { roots: [{ rootId: "r_1", title: "收集箱" }] }).roots, "根页：收集箱");
  assert.deepEqual(d({ ...notion, actions: ["read"] }, "ready").actions, ["query", "roots", "disconnect"], "no template without write");
  const stale = d(obsidian, "stale", { lastSyncedAt: Date.UTC(2026, 0, 2, 3, 4), reason: "offline" });
  assert.equal(stale.label, "可能过期");
  assert.match(stale.detail, /上次同步.*最后同步 \d+\/\d+ \d\d:\d\d/);
  assert.deepEqual(stale.actions, ["query", "sync"]);
  assert.deepEqual(d(obsidian, "conflict", { reason: "conflict" }).actions, ["sync"]);
  assert.equal(d(obsidian, "conflict").label, "冲突");
  assert.deepEqual(d(notion, "revoked").actions, ["connect"]);
  assert.equal(d(notion, "revoked").label, "已撤权");
  assert.equal(d(notion, "error", { reason: "unknown" }).detail, KNOWLEDGE_REASON_TEXT.unknown);
  assert.match(NOTION_MCP_NOT_DEDICATED_TEXT, /不能替代/);
});

// ---------------------------------------------------------------------------
// Gateway space policy store
// ---------------------------------------------------------------------------

const target = { nodeId: "bn_" + "a".repeat(32), botId: "mybot" };
const grant = {
  botId: "mybot", spaceId: "sp_personal", kind: "personal", revision: 3, enabled: true, egress: false,
  resources: [{ resourceType: "knowledge-library", resourceId: "lib_n", provider: "notion", actions: ["read"], revision: 2 }],
};

function fakeAccount() {
  const calls = [];
  const account = {
    login: "ls_1",
    items: [grant],
    getAuthorizedSession: () => ({ loginSessionId: account.login }),
    listBotSpacePolicies: async input => { calls.push(["list", input]); return account.listReply ?? { ok: true, value: { policyRevision: 4, items: account.items } }; },
    setBotSpacePolicy: async input => {
      calls.push(["set", input]);
      if (account.gate) await account.gate;
      return account.setReply ?? { ok: true, value: { spaceId: input.spaceId, revision: input.expectedRevision + 1, policyRevision: 5 } };
    },
  };
  return { account, calls };
}

test("policy drafts drop revisions, keep only the owner's picks and validate with the shared parser", () => {
  const draft = draftFromGrant(grant);
  assert.equal(draft.expectedRevision, 3);
  assert.deepEqual(draft.resources, [{ resourceType: "knowledge-library", resourceId: "lib_n", provider: "notion", actions: ["read"] }]);
  assert.deepEqual(knowledgeResource("lib_o", "obsidian", ["read", "sync"]).actions, ["read", "sync"], "old grants stay read-only");
  assert.deepEqual(knowledgeResource("lib_n", "notion", ["read", "sync"]).actions, ["read"], "provider limits");
  assert.deepEqual(connectorResource("google", true).actions, ["read", "write"]);
  let next = withResource(draft, connectorResource("mail", false));
  next = withResource(next, connectorResource("mail", true));
  assert.equal(next.resources.filter(r => r.resourceId === "mail").length, 1);
  next = withoutResource(next, "knowledge-library", "lib_n");
  assert.deepEqual(next.resources.map(r => r.resourceId), ["mail"]);
  assert.equal(validateSpacePolicyDraft(next, target, "reg_1"), null);
  assert.ok(validateSpacePolicyDraft({ ...next, spaceId: "bad id" }, target, "reg_1"));
  assert.ok(validateSpacePolicyDraft(withResource(next, knowledgeResource("bad/id", "notion", ["read"])), target, "reg_1"));
  assert.deepEqual(newSpacePolicyDraft("technical", "sp_x"), { spaceId: "sp_x", kind: "technical", enabled: true, egress: false, resources: [], expectedRevision: 0 });
  assert.deepEqual(spacePolicyRow(grant), { title: "个人空间 · sp_personal", note: "已启用 · 禁止外发 · 1 个知识库" });
});

test("policy store lists, saves with compare-and-set, re-reads on conflict and drops stale results", async () => {
  const { account, calls } = fakeAccount();
  let registration = { registrationId: "reg_1", epoch: 1 };
  const store = new BotSpacePolicyStore({ account, registration: () => registration, randomId: async () => "abc" });
  assert.equal(await store.newSpaceId(), "sp_abc");
  await store.open(target);
  assert.deepEqual(calls[0], ["list", { registrationId: "reg_1", ...target }]);
  assert.equal(store.getSnapshot().status, "ready");
  assert.equal(store.getSnapshot().items.length, 1);

  const saved = await store.save(draftFromGrant(grant));
  assert.equal(saved.ok, true);
  assert.deepEqual(calls[1], ["set", { registrationId: "reg_1", ...target, spaceId: "sp_personal", kind: "personal", enabled: true, egress: false,
    resources: [{ resourceType: "knowledge-library", resourceId: "lib_n", provider: "notion", actions: ["read"] }], expectedRevision: 3 }]);
  assert.equal(calls[2][0], "list", "re-read after save");

  account.setReply = { ok: false, error: "status", status: 409, code: "revision/conflict", recoverable: false };
  const conflict = await store.save(draftFromGrant(grant));
  assert.equal(conflict.ok, false);
  assert.match(conflict.message, /其他地方修改/);
  assert.equal(store.getSnapshot().conflict, true);
  assert.equal(calls.at(-1)[0], "list");

  delete account.setReply;
  const before = calls.length;
  assert.equal((await store.save({ ...draftFromGrant(grant), spaceId: "bad id" })).ok, false);
  assert.equal(calls.length, before, "invalid drafts never leave the phone");

  let release;
  account.gate = new Promise(resolve => { release = resolve; });
  const pending = store.save(draftFromGrant(grant));
  registration = { registrationId: "reg_1", epoch: 2 };
  release();
  assert.equal((await pending).message, "视图已变化", "registration change fences the result");
  delete account.gate;

  account.listReply = { ok: true, value: null };
  await store.refresh();
  assert.equal(store.getSnapshot().status, "unsupported");
  store.reset();
  assert.equal(store.getSnapshot().target, null);
});

test("policy store without the client methods stays unavailable", async () => {
  const store = new BotSpacePolicyStore({ account: { getAuthorizedSession: () => null }, registration: () => null });
  assert.equal(store.available, false);
  await store.open(target);
  assert.equal(store.getSnapshot().status, "unsupported");
});

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");

test("chat screen gates every space surface on negotiated spaces and keeps logic in the store", () => {
  const chat = read("../src/screens/BotChatScreen.tsx");
  assert.match(chat, /const supportsSpaces = isConnected && spacesSnapshot\.supported;/);
  assert.match(chat, /\{supportsSpaces \? \(\s*<>\s*<BotSpacesScreen/);
  assert.match(chat, /onOpenSpaces=\{supportsSpaces \? /);
  assert.match(chat, /subtitle=\{supportsSpaces \? SPACES_LEGACY_MEMORY_TEXT : undefined\}/);
  assert.match(chat, /threadSpaceSubtitle\(spacesSnapshot, spaceThreadId\)/);
  const parts = read("../src/ui/codex/BotSpaceChatParts.tsx");
  const screen = read("../src/screens/BotSpacesScreen.tsx");
  for (const source of [chat, parts, screen]) {
    assert.doesNotMatch(source, /\.rpc\(\s*"bot\/(space|knowledge)\//, "no RPC from UI");
  }
  assert.match(screen, /Linking\.openURL\(res\.value\.authUrl\)/, "existing external opener for Notion");
  assert.match(screen, /NOTION_MCP_NOT_DEDICATED_TEXT/);
  assert.match(screen, /confirmClassify\(memory\.preview!\.batchId, \{ confirmed: true \}\)/);
  assert.match(parts, /confirmTransfer\(card\.transferId, decision/);
  const settings = read("../src/screens/PersonalBotSettings.tsx");
  assert.match(settings, /store\.spacePolicies\.available/);
  assert.match(settings, /<BotSpacePolicyPanel/);
});

test("bot store forwards only the user's choice as spaceTarget and records turn routes", () => {
  const store = read("../src/store/bot-store.ts");
  assert.match(store, /spaceTarget = supportsBotSpaces\(conn\.context\) \? this\.spaces\.sendTarget\(targetThreadId\) : undefined;/);
  assert.match(store, /reference \? this\.knowledge\.referenceValid\(reference\)/);
  assert.match(store, /\.\.\.\(spaceTarget !== undefined \? \{ spaceTarget \} : \{\}\)/);
  assert.match(store, /if \(supportsBotSpaces\(active\.context\)\) \{\s*this\.spaces\.onTurnStarted\(frame\);\s*this\.recordCachedThreadSpace\(frame\.threadId, frame\.turnId\);/);
  assert.match(store, /if \(spaceTarget !== undefined && botErr\.code === "permission\/denied"\) this\.spaces\.markScopeDenied\(\);/);
});
