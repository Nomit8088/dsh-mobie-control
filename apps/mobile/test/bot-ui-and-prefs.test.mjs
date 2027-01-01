import test from "node:test";
import assert from "node:assert/strict";
import {
  botAppearancePreference,
  botHomePrefsStorageKey,
  botPrefKey,
  createBotHomePrefsStore,
  DEFAULT_BOT_HOME_PREFS,
  parseBotHomePrefs,
} from "../src/store/bot-home-prefs.ts";
import {
  addBotFolder,
  folderNameIssue,
  moveBotToFolder,
  parseBotFolderState,
  projectBotFolders,
} from "../src/store/bot-folders.ts";
import { BOT_AVATAR_ACCESSORIES, resolveBotAppearance } from "../src/theme/bot-appearance.ts";
import { BOT_CAP_COMPUTER } from "@dsh-mobile/protocol";
import {
  botFirstMessageExamples,
  botRowPreviewSubtitle,
  buildPresetCron,
  canManageBotComputerSettings,
  describeBotComputerCapsule,
  describeBotComputerModalStatus,
  describeBotComputerStatusStrip,
  describeBotSchedule,
  describeCronExpression,
  formatBotConfirmation,
  formatRemainingTtl,
  getBotConfirmationActions,
  humanizeBotComputerError,
  humanizeBotTool,
  parseClockText,
  shouldCollapseBotToolGroup,
  shouldShowBotComputerEntry,
  summarizeBotToolGroup,
} from "../src/ui/codex/bot-ui-helpers.ts";

function createMemoryStore() {
  const map = new Map();
  return {
    map,
    async get(key) {
      return map.get(key) ?? null;
    },
    async set(key, value) {
      map.set(key, value);
    },
    async delete(key) {
      map.delete(key);
    },
  };
}

test("bot-home-prefs isolates accounts and persists pin, workbench, mode, and cleanup", async () => {
  const storage = createMemoryStore();
  const scopeA = { platformOrigin: "https://platform.example.com", accountId: "acc_1" };
  const scopeB = { platformOrigin: "https://platform.example.com", accountId: "acc_2" };
  assert.notEqual(botHomePrefsStorageKey(scopeA), botHomePrefsStorageKey(scopeB));

  const storeA = createBotHomePrefsStore(storage, scopeA);
  const key1 = botPrefKey("bn_1", "bot_research");
  const key2 = botPrefKey("bn_1", "bot_digest");

  assert.equal(await storeA.togglePinned(key1), true);
  assert.equal(await storeA.togglePinned(key2), true);
  assert.deepEqual(storeA.getSnapshot().pinnedKeys, [key2, key1]);

  assert.equal(await storeA.toggleWorkbench(key1), true);
  assert.deepEqual(storeA.getSnapshot().inlineComputerKeys, []);
  await storeA.setInlineComputer(key1, true);
  await assert.rejects(storeA.setInlineComputer('group:bn_1:room', true));
  await storeA.setHomeMode("bots");
  await storeA.setWorkbenchBotsCollapsed(true);

  // Fresh store for same account reloads persisted state.
  const reloadedA = createBotHomePrefsStore(storage, scopeA);
  const loaded = await reloadedA.load();
  assert.deepEqual(loaded.pinnedKeys, [key2, key1]);
  assert.deepEqual(loaded.workbenchKeys, [key1]);
  assert.deepEqual(loaded.inlineComputerKeys, [key1]);
  assert.equal(loaded.homeMode, "bots");
  assert.equal(loaded.workbenchBotsCollapsed, true);

  // Different account sees clean defaults.
  const storeB = createBotHomePrefsStore(storage, scopeB);
  const loadedB = await storeB.load();
  assert.deepEqual(loadedB, DEFAULT_BOT_HOME_PREFS);

  // Removing a deleted/revoked key removes it from both pin and workbench lists.
  await reloadedA.removeKey(key1);
  assert.deepEqual(reloadedA.getSnapshot().pinnedKeys, [key2]);
  assert.deepEqual(reloadedA.getSnapshot().workbenchKeys, []);
  assert.deepEqual(reloadedA.getSnapshot().inlineComputerKeys, []);
});

test("CET-074 取消置顶回到原分组，工作台重复移除不反向添加，群聊不能进入工作台", async () => {
  const storage = createMemoryStore();
  const scope = { platformOrigin: "https://platform.example.com", accountId: "acc_shortcuts" };
  const store = createBotHomePrefsStore(storage, scope);
  const key = botPrefKey("bn_first", "writer");
  const { id } = await store.createFolder("写作", key);
  await store.setFolderCollapsed(id, true);
  await store.setWorkbenchBotsCollapsed(true);
  await Promise.all([store.togglePinned(key, true), store.toggleWorkbench(key, true)]);
  assert.equal(store.getSnapshot().workbenchBotsCollapsed, false);
  await Promise.all([store.toggleWorkbench(key, false), store.toggleWorkbench(key, false)]);
  assert.deepEqual(store.getSnapshot().workbenchKeys, []);
  assert.deepEqual(store.getSnapshot().pinnedKeys, [key]);
  await store.toggleWorkbench(key, true);
  await store.togglePinned(key, false);
  const restored = await createBotHomePrefsStore(storage, scope).load();
  assert.deepEqual(restored.folders[0].botKeys, [key]);
  assert.equal(restored.folders[0].collapsed, false);
  assert.deepEqual(restored.workbenchKeys, [key]);
  assert.deepEqual(restored.pinnedKeys, []);
  for (const prefix of ["group:", "shared:"]) await assert.rejects(store.toggleWorkbench(prefix + key, true));
  assert.deepEqual(parseBotHomePrefs(JSON.stringify({ version: 1, workbenchKeys: ["group:x:y", "shared:x:y", key] })).workbenchKeys, [key]);
});

test("CET-074 读写失败不覆盖偏好，后续保存不夹带失败的置顶、常用项和分组", async () => {
  const storage = createMemoryStore();
  const scope = { platformOrigin: "https://platform.example.com", accountId: "acc_storage" };
  const key = botPrefKey("bn_first", "writer");
  const saved = createBotHomePrefsStore(storage, scope);
  await saved.togglePinned(key);
  const store = createBotHomePrefsStore(storage, scope);
  const { get, set } = storage;
  storage.get = async () => { throw new Error("read failed"); };
  await store.load();
  await assert.rejects(store.toggleWorkbench(key, true), /read failed/);
  storage.get = get;
  assert.deepEqual((await store.load()).pinnedKeys, [key]);
  storage.set = async () => { throw new Error("write failed"); };
  await assert.rejects(store.togglePinned(key, false), /write failed/);
  await assert.rejects(store.toggleWorkbench(key, true), /write failed/);
  await assert.rejects(store.createFolder("不应保存", key), /write failed/);
  await store.setHomeMode("bots");
  assert.equal(store.getSnapshot().homeMode, "workbench");
  assert.deepEqual(store.getSnapshot().pinnedKeys, [key]);
  assert.deepEqual(store.getSnapshot().workbenchKeys, []);
  storage.set = set;
  await Promise.all([store.createFolder("工作"), store.createFolder("生活"), store.setHomeMode("bots")]);
  const restored = await createBotHomePrefsStore(storage, scope).load();
  assert.equal(restored.homeMode, "bots");
  assert.deepEqual(restored.pinnedKeys, [key]);
  assert.deepEqual(restored.workbenchKeys, []);
  assert.deepEqual(restored.folders.map(folder => folder.name), ["工作", "生活"]);
});

test("CET-074 满 64 项不误报添加成功，也不静默挤掉已有项", async () => {
  const storage = createMemoryStore();
  const scope = { platformOrigin: "https://platform.example.com", accountId: "acc_full" };
  const keys = Array.from({ length: 64 }, (_, i) => botPrefKey("bn_first", `bot_${i}`));
  await storage.set(botHomePrefsStorageKey(scope), JSON.stringify({ version: 1, pinnedKeys: keys, workbenchKeys: keys }));
  const store = createBotHomePrefsStore(storage, scope);
  const extra = botPrefKey("bn_second", "bot_0");
  await assert.rejects(store.toggleWorkbench(extra, true), RangeError);
  await assert.rejects(store.togglePinned(extra, true), RangeError);
  assert.deepEqual(store.getSnapshot().pinnedKeys, keys);
  assert.deepEqual(store.getSnapshot().workbenchKeys, keys);
  await store.toggleWorkbench(keys[0], false);
  assert.equal(await store.toggleWorkbench(extra, true), true);
  assert.deepEqual(store.getSnapshot().workbenchKeys, [...keys.slice(1), extra]);
});

test("parseBotHomePrefs falls back safely on malformed input", () => {
  assert.deepEqual(parseBotHomePrefs(null), DEFAULT_BOT_HOME_PREFS);
  assert.deepEqual(parseBotHomePrefs("not-json"), DEFAULT_BOT_HOME_PREFS);
  assert.deepEqual(parseBotHomePrefs(JSON.stringify({ version: 99, pinnedKeys: ["a"] })), DEFAULT_BOT_HOME_PREFS);
  const sanitized = parseBotHomePrefs(
    JSON.stringify({
      version: 1,
      pinnedKeys: ["bn:1", "bn:1", "", "bad\u0000key"],
      workbenchKeys: ["bn:2"],
      homeMode: "invalid",
      workbenchBotsCollapsed: "yes",
    }),
  );
  assert.deepEqual(sanitized.pinnedKeys, ["bn:1"]);
  assert.deepEqual(sanitized.workbenchKeys, ["bn:2"]);
  assert.equal(sanitized.homeMode, "workbench");
  assert.equal(sanitized.workbenchBotsCollapsed, false);
  assert.deepEqual(sanitized.folders, []);
  assert.equal(sanitized.ungroupedCollapsed, false);
});

test("bot folders stay local, drop corrupt entries, and do not wipe pins", async () => {
  const legacy = parseBotHomePrefs(JSON.stringify({ version: 1, pinnedKeys: ["bn:keep"], homeMode: "bots" }));
  assert.deepEqual(legacy.pinnedKeys, ["bn:keep"]);
  assert.deepEqual(legacy.folders, []);

  const parsed = parseBotHomePrefs(JSON.stringify({
    version: 1,
    pinnedKeys: ["bn:1"],
    ungroupedCollapsed: true,
    folders: [
      { id: "nope", name: "Bad", botKeys: ["bn:1"] },
      { id: "fld_0123456789abcdef", name: "  TG_INFO  ", botKeys: ["bn:1", "bn:1", "bad\u0000"], collapsed: true },
      { id: "fld_0123456789abcdef", name: "duplicate id", botKeys: ["bn:9"] },
      { id: "fld_fedcba9876543210", name: "未分组", botKeys: ["bn:2"] },
      { id: "fld_aaaaaaaaaaaaaaaa", name: "redbook", botKeys: ["bn:1", "bn:3"], collapsed: false },
    ],
  }));
  assert.deepEqual(parsed.pinnedKeys, ["bn:1"]);
  assert.equal(parsed.ungroupedCollapsed, true);
  assert.deepEqual(parsed.folders.map(folder => ({ id: folder.id, name: folder.name, botKeys: folder.botKeys, collapsed: folder.collapsed })), [
    { id: "fld_0123456789abcdef", name: "TG_INFO", botKeys: ["bn:1"], collapsed: true },
    { id: "fld_aaaaaaaaaaaaaaaa", name: "redbook", botKeys: ["bn:3"], collapsed: false },
  ]);

  assert.equal(folderNameIssue("  ", []), "empty");
  assert.equal(folderNameIssue("未分组", []), "reserved");
  assert.equal(folderNameIssue("a".repeat(25), []), "too-long");
  assert.equal(folderNameIssue("一".repeat(24), []), null);
  assert.equal(folderNameIssue("TG_INFO", parsed.folders), "duplicate");
  assert.equal(folderNameIssue("bad\u0000name", []), "invalid");

  const storage = createMemoryStore();
  const scope = { platformOrigin: "https://platform.example.com", accountId: "acc_folders" };
  const store = createBotHomePrefsStore(storage, scope);
  const research = botPrefKey("bn_1", "bot_research");
  const digest = botPrefKey("bn_1", "bot_digest");
  await store.togglePinned(research);
  const created = await store.createFolder("  redbook  ", research);
  assert.equal(created.ok, true);
  assert.equal(store.getSnapshot().pinnedKeys[0], research);
  assert.equal(store.getSnapshot().folders.length, 1);
  assert.equal(store.getSnapshot().folders[0].name, "redbook");
  assert.deepEqual(store.getSnapshot().folders[0].botKeys, [research]);
  assert.equal(store.getSnapshot().folders[0].collapsed, false);

  assert.equal((await store.createFolder("redbook")).ok, false);
  assert.equal((await store.createFolder("未分组")).error, "reserved");
  assert.equal(await store.moveBot(digest, created.id), true);
  assert.equal(await store.moveBot(digest, created.id), false);
  assert.deepEqual(store.getSnapshot().folders[0].botKeys, [research, digest]);

  const second = await store.createFolder("TG_INFO", digest);
  assert.equal(second.ok, true);
  assert.deepEqual(store.getSnapshot().folders[0].botKeys, [research]);
  assert.deepEqual(store.getSnapshot().folders[1].botKeys, [digest]);
  await store.moveFolder(second.id, -1);
  assert.deepEqual(store.getSnapshot().folders.map(folder => folder.name), ["TG_INFO", "redbook"]);
  await store.setFolderCollapsed(second.id, false);
  assert.equal(store.getSnapshot().folders[0].collapsed, false);
  const renamed = await store.renameFolder(second.id, "TG_INFO 2");
  assert.equal(renamed.ok, true);
  await store.deleteFolder(created.id);
  assert.deepEqual(store.getSnapshot().folders.map(folder => folder.id), [second.id]);

  const rows = [{ key: research }, { key: digest }, { key: botPrefKey("bn_1", "loose") }];
  const projected = projectBotFolders(rows, [research], store.getSnapshot().folders);
  assert.equal(projected.mode, "folders");
  assert.deepEqual(projected.pinned.map(row => row.key), [research]);
  assert.equal(projected.folders[0].pinnedHidden, 0);
  assert.deepEqual(projected.folders[0].rows.map(row => row.key), [digest]);
  assert.deepEqual(projected.ungrouped.map(row => row.key), [botPrefKey("bn_1", "loose")]);
  const typed = projectBotFolders(rows, [research], []);
  assert.equal(typed.mode, "typed");
  assert.equal(typed.ungrouped.length, 2);

  await store.removeKey(digest);
  assert.deepEqual(store.getSnapshot().folders[0].botKeys, []);
  assert.deepEqual(store.getSnapshot().pinnedKeys, [research]);

  const reloaded = createBotHomePrefsStore(storage, scope);
  const loaded = await reloaded.load();
  assert.equal(loaded.folders[0].name, "TG_INFO 2");
  assert.deepEqual(loaded.pinnedKeys, [research]);
  const otherAccount = createBotHomePrefsStore(storage, { ...scope, accountId: "acc_other" });
  assert.deepEqual((await otherAccount.load()).folders, []);

  const joined = moveBotToFolder(parseBotFolderState({ folders: loaded.folders }), research, loaded.folders[0].id);
  assert.deepEqual(joined.folders[0].botKeys, [research]);
  const moved = moveBotToFolder(joined, research, null);
  assert.deepEqual(moved.folders[0].botKeys, []);
  const limit = { folders: Array.from({ length: 32 }, (_, index) => ({
    id: `fld_${index.toString(16).padStart(16, "0")}`,
    name: `g${index}`,
    botKeys: [],
    collapsed: true,
  })), ungroupedCollapsed: false };
  assert.equal(addBotFolder(limit, "overflow", undefined, "fld_ffffffffffffffff").error, "limit");
});

test("creating Bot folders without Web Crypto restores saved preferences and moves the selected Bot", async t => {
  t.mock.getter(globalThis, "crypto", () => undefined);
  t.mock.method(Date, "now", () => 1_800_000_000_000);
  const storage = createMemoryStore();
  const scope = { platformOrigin: "https://platform.example.com", accountId: "acc_folders" };
  const bot = { key: botPrefKey("bn_1", "bot_research") };
  const saved = createBotHomePrefsStore(storage, scope);
  await saved.togglePinned(botPrefKey("bn_1", "bot_digest"));
  const previous = await saved.createFolder("旧分组", bot.key);
  assert.equal(previous.ok, true);

  const store = createBotHomePrefsStore(storage, scope);
  const created = await store.createFolder("新分组", bot.key);
  assert.equal(created.ok, true);
  assert.match(created.id, /^fld_[0-9a-f]{16}$/);
  assert.notEqual(created.id, previous.id);
  const reloaded = await createBotHomePrefsStore(storage, scope).load();
  const projected = projectBotFolders([bot], reloaded.pinnedKeys, reloaded.folders);
  assert.deepEqual(reloaded.pinnedKeys, [botPrefKey("bn_1", "bot_digest")]);
  assert.equal(projected.mode, "folders");
  assert.deepEqual(projected.folders.map(group => [group.folder.name, group.rows]), [["旧分组", []], ["新分组", [bot]]]);
  assert.equal(projected.folders[1].folder.collapsed, false);
  assert.deepEqual(projected.ungrouped, []);
});

test("Bot appearances retain per-account and per-Bot choices with a Cetus fallback", async () => {
  const storage = createMemoryStore();
  const scope = { platformOrigin: "https://platform.example.com", accountId: "acc_1" };
  const store = createBotHomePrefsStore(storage, scope);
  const key = botPrefKey("bn_1", "assistant");
  const personal = botPrefKey("bn_1", "personal");
  const appearance = (avatar, botKey = key, prefs = store) =>
    resolveBotAppearance(avatar, botAppearancePreference(prefs.getSnapshot(), botKey));

  assert.deepEqual(BOT_AVATAR_ACCESSORIES.map(item => item.id), [null, "scarf", "glasses", "bow", "topHat", "starClip", "cape"]);
  assert.deepEqual(appearance(null), { avatar: "whale:blue", accessory: null });
  const selected = { avatar: "moon:violet", accessory: "topHat" };
  await Promise.all([store.setAppearance(key, selected), store.setAppearance(personal, { avatar: null, accessory: "cape" }), store.togglePinned(key)]);
  assert.deepEqual(appearance(null), selected);
  assert.deepEqual(appearance("spark:blue", personal), { avatar: "spark:blue", accessory: "cape" });

  const restarted = createBotHomePrefsStore(storage, scope);
  await restarted.load();
  assert.deepEqual(appearance(null, key, restarted), selected);
  assert.deepEqual(restarted.getSnapshot().pinnedKeys, [key]);
  const other = createBotHomePrefsStore(storage, { ...scope, accountId: "acc_2" });
  await other.load();
  assert.deepEqual(appearance("invalid", key, other), { avatar: "whale:blue", accessory: null });

  await assert.rejects(restarted.setAppearance(key, { avatar: null, accessory: "headset" }), /Invalid Bot appearance/);
  const save = storage.set;
  storage.set = async () => { throw new Error("write failed"); };
  await assert.rejects(restarted.setAppearance(key, { avatar: "wave:teal", accessory: "bow" }), /write failed/);
  assert.deepEqual(appearance(null, key, restarted), selected);
  storage.set = save;
  await restarted.removeKey(key);
  assert.deepEqual(appearance(null, key, restarted), { avatar: "whale:blue", accessory: null });
});

test("humanizeBotTool maps browser, SSRF block, search, and schedule steps cleanly", () => {
  const webDone = humanizeBotTool({ toolName: "bot_browser_open", phase: "completed", summary: "example.com" });
  assert.equal(webDone.kind, "web");
  assert.equal(webDone.label, "已完成只读网页浏览");
  assert.equal(webDone.blocked, false);

  const blocked = humanizeBotTool({
    toolName: "bot_browser_navigate",
    phase: "failed",
    summary: "blocked private loopback SSRF target",
  });
  assert.equal(blocked.blocked, true);
  assert.match(blocked.label, /隔离保护/);

  const shot = humanizeBotTool({ toolName: "bot_browser_screenshot", phase: "completed" });
  assert.equal(shot.label, "已截取网页截图");

  const search = humanizeBotTool({ toolName: "bot_search", phase: "started" });
  assert.equal(search.kind, "search");
  assert.equal(search.label, "正在联网检索");
});

test("humanizeBotTool gives Chinese labels to connector and DSH tools", () => {
  const tools = ["bot_gitlab_read", "bot_gitlab_write", "bot_cteam_read", "bot_obsidian_read",
    "bot_obsidian_write", "bot_dsh_read", "bot_dsh_dispatch", "bot_dsh_stop", "bot_thread_suggest_new"];
  for (const toolName of tools) {
    for (const phase of ["started", "progress", "completed", "failed", "awaiting_confirmation"]) {
      const view = humanizeBotTool({ toolName, phase });
      assert.doesNotMatch(view.label, /bot_/, `${toolName} ${phase}`);
      assert.equal(view.kind, "tool");
    }
  }
  assert.equal(humanizeBotTool({ toolName: "bot_gitlab_read", phase: "started" }).label, "正在读取 GitLab");
  assert.equal(humanizeBotTool({ toolName: "bot_gitlab_write", phase: "awaiting_confirmation" }).label, "等待确认写入 GitLab");
  assert.equal(humanizeBotTool({ toolName: "bot_cteam_read", phase: "completed" }).label, "已查询 CTeam 工作项");
  const dispatch = summary => humanizeBotTool({ toolName: "bot_dsh_dispatch", phase: "completed", summary });
  assert.equal(dispatch().label, "已处理 DSH 派发请求");
  assert.equal(dispatch("已准备派发配置，等待确认").detail, "已准备派发配置，等待确认");
  assert.doesNotMatch(JSON.stringify(dispatch("已向 DSH 主机派发任务")), /已派发|已向 DSH|已受理/);
  const stop = (phase, summary) => humanizeBotTool({ toolName: "bot_dsh_stop", phase, summary });
  assert.equal(stop("awaiting_confirmation").label, "等待确认请求停止指定会话的当前回合");
  assert.equal(stop("completed").label, "已处理停止请求，是否停止待核实");
  assert.doesNotMatch(JSON.stringify(stop("completed", "已停止 DSH 会话回合")), /已停止/);
  assert.equal(stop("failed", "permission forbidden").label, "已被安全策略拦截");
  assert.equal(stop("failed", "已拒绝").detail, "已拒绝");
  assert.equal(humanizeBotTool({ toolName: "bot_thread_suggest_new", phase: "completed" }).label, "已建议另开话题");
  assert.equal(humanizeBotTool({ toolName: "constructor", phase: "started" }).label, "constructor · 正在处理");
});

test("formatBotConfirmation and formatRemainingTtl build structured 6-tuple verification rows", () => {
  const sched = formatBotConfirmation({
    confirmId: "cfm_1",
    turnId: "t_1",
    toolCallId: "tc_1",
    toolName: "bot_schedule_create",
    title: "确认创建定时例程",
    summary: "每天 9 点汇总新闻",
    argsDigest: "abc",
    argsPreview: { name: "早报", cron: "0 9 * * *", timezone: "Asia/Shanghai", prompt: "汇总 AI 动态" },
    createdAt: 1000,
    expiresAt: 1000 + 125_000,
  });
  assert.equal(sched.approveLabel, "确认创建");
  assert.ok(sched.rows.some(r => r.label === "触发频率" && r.value.includes("每天 09:00")));
  assert.ok(sched.rows.some(r => r.label === "作用范围" && r.value.includes("不触碰手机本机")));

  const dl = formatBotConfirmation({
    confirmId: "cfm_2",
    turnId: "t_2",
    toolCallId: "tc_2",
    toolName: "bot_browser_download",
    title: "",
    summary: "下载 PDF",
    argsDigest: "def",
    argsPreview: { url: "https://cdn.example.com/report.pdf", fileName: "report.pdf", maxBytes: 10 * 1024 * 1024 },
    createdAt: 1000,
    expiresAt: 1000 + 30_000,
  });
  assert.equal(dl.approveLabel, "确认下载");
  assert.ok(dl.rows.some(r => r.label === "来源域名" && r.value.includes("cdn.example.com")));

  const ttlNormal = formatRemainingTtl(1000 + 125_000, 1000);
  assert.equal(ttlNormal.label, "剩余 02:05");
  assert.equal(ttlNormal.expired, false);
  assert.equal(ttlNormal.urgent, false);

  const ttlUrgent = formatRemainingTtl(1000 + 45_000, 1000);
  assert.equal(ttlUrgent.urgent, true);
  assert.equal(ttlUrgent.expired, false);

  const ttlExpired = formatRemainingTtl(1000, 2000);
  assert.equal(ttlExpired.expired, true);
  assert.equal(ttlExpired.label, "已过期");
});

test("schedule helpers translate common Cron expressions and build valid presets", () => {
  assert.equal(describeCronExpression("0 9 * * *"), "每天 09:00");
  assert.equal(describeCronExpression("30 8 * * 1-5"), "工作日 08:30");
  assert.equal(describeCronExpression("0 10 * * 1"), "每周一 10:00");
  assert.equal(describeCronExpression("*/30 * * * *"), "每隔 30 分钟");

  assert.deepEqual(parseClockText("09:30"), { hour: 9, minute: 30 });
  assert.deepEqual(parseClockText("9：05"), { hour: 9, minute: 5 });
  assert.equal(parseClockText("25:00"), null);

  assert.equal(buildPresetCron("daily", 9, 0), "0 9 * * *");
  assert.equal(buildPresetCron("weekday", 8, 30), "30 8 * * 1-5");
  assert.equal(buildPresetCron("weekly", 10, 0, 1), "0 10 * * 1");

  const view = describeBotSchedule({
    scheduleId: "sch_1",
    botId: "bot_1",
    threadId: "main:bot_1:acc_1",
    prompt: "整理新闻",
    cron: "0 9 * * *",
    status: "active",
    nextFireAt: Date.UTC(2026, 11, 2, 1, 0),
    lastFireAt: Date.UTC(2026, 11, 1, 1, 0),
    createdAt: 1000,
    updatedAt: 1000,
  });
  assert.equal(view.cadence, "每天 09:00");
  assert.ok(view.nextLabel?.startsWith("下次 "));
  assert.ok(view.lastLabel?.startsWith("上次 "));
});


test("Bot first-message examples use only features advertised by the node", () => {
  const labels = features => botFirstMessageExamples(features).map(example => example.label);
  assert.deepEqual(labels(undefined), ["整理想法", "起草消息"]);
  assert.deepEqual(labels({ webSearch: "available", webRead: "disabled", imageModels: [], attachmentMimeTypes: ["application/pdf"] }),
    ["联网查资料", "提取 PDF 待办"]);
  assert.deepEqual(labels({ webSearch: "available", webRead: "available", imageModels: ["vision"], attachmentMimeTypes: ["image/jpeg"] }),
    ["总结网页", "解读图片"]);
});

test("M4.1: collapsible Bot tool group summary, allowTurnGrant buttons, list subtitle, and multi-Bot computer helpers", () => {
  // Tool group collapse threshold & summary
  const oneTool = [{ toolName: "bot_computer_exec", phase: "completed", summary: "ls -la · exit 0" }];
  assert.equal(shouldCollapseBotToolGroup(oneTool), false);

  const twoTools = [
    { toolName: "bot_computer_observe", phase: "completed", summary: "副屏画面 · Safari" },
    { toolName: "bot_computer_exec", phase: "started", summary: "git status" },
  ];
  assert.equal(shouldCollapseBotToolGroup(twoTools), true);
  const group = summarizeBotToolGroup(twoTools);
  assert.equal(group.total, 2);
  assert.equal(group.completed, 1);
  assert.equal(group.running, 1);
  assert.match(group.headline, /2 步工具调用/);
  assert.match(group.headline, /1\/2 完成/);
  assert.match(group.activeBrief ?? "", /git status/);

  // allowTurnGrant confirmation button labels
  const baseConfirmation = {
    confirmId: "cfm_1",
    turnId: "turn_1",
    toolCallId: "tc_1",
    toolName: "bot_computer_exec",
    title: "确认执行 Mac 本机命令",
    argsPreview: { bin: "git", args: ["commit", "-m", "hi"] },
    argsDigest: "a".repeat(64),
    expiresAt: Date.now() + 60_000,
    createdAt: Date.now(),
  };
  const l2Actions = getBotConfirmationActions({ ...baseConfirmation, allowTurnGrant: true });
  assert.equal(l2Actions.allowTurnGrant, true);
  assert.equal(l2Actions.approveOnceLabel, "仅本次允许");
  assert.equal(l2Actions.turnGrantLabel, "本回合免再问");
  assert.equal(l2Actions.rejectLabel, "拒绝");

  const l3Actions = getBotConfirmationActions(baseConfirmation);
  assert.equal(l3Actions.allowTurnGrant, false);
  assert.equal(l3Actions.approveOnceLabel, "批准执行");
  assert.equal(l3Actions.turnGrantLabel, undefined);

  // Bot list row subtitle priority (no legacy hint string!)
  assert.equal(
    botRowPreviewSubtitle({
      status: "online",
      hasCache: true,
      description: "我的助手",
      lastMessagePreview: "最新一条消息内容",
    }),
    "最新一条消息内容",
  );
  assert.equal(
    botRowPreviewSubtitle({
      status: "cached",
      hasCache: true,
      description: "我的助手",
      lastMessagePreview: "离线缓存的最新消息",
    }),
    "离线缓存的最新消息",
  );
  assert.equal(
    botRowPreviewSubtitle({
      status: "online",
      hasCache: false,
      description: "",
    }),
    "暂无对话",
  );
  assert.equal(
    botRowPreviewSubtitle({
      status: "online",
      hasCache: false,
      description: "代码助手",
    }),
    "代码助手",
  );

  // Per-Bot Mac toggle: botEnabled=false hides top-bar entry but keeps settings accessible to admin
  const adminCtx = { negotiatedCaps: [BOT_CAP_COMPUTER] };
  const disabledComputer = {
    enabled: true,
    botEnabled: false,
    execPolicy: "smart",
    daemonOnline: true,
    displayReady: true,
    screenLocked: false,
    tccReady: true,
    execEnabled: true,
    controlMode: "idle",
    display: { width: 1280, height: 800 },
  };
  assert.equal(canManageBotComputerSettings(adminCtx, disabledComputer, false), true);
  assert.equal(shouldShowBotComputerEntry(adminCtx, disabledComputer, false), false);
  assert.equal(describeBotComputerCapsule(disabledComputer, "idle", "bot_1"), null);

  // Cross-Bot mutex UI helpers
  assert.match(humanizeBotComputerError("computer/busy-by-other-bot", undefined, "Alpha"), /Alpha/);
  const busyByAlpha = {
    ...disabledComputer,
    botEnabled: true,
    controlMode: "bot_active",
    activeOwnerBotId: "bot_alpha",
    activeOwnerBotName: "Alpha",
  };
  assert.equal(describeBotComputerCapsule(busyByAlpha, "bot_active", "bot_beta")?.label, "其他 Bot 占用");
  assert.equal(describeBotComputerModalStatus(busyByAlpha, "bot_active", "bot_beta").label, "其他 Bot 使用中");
  assert.match(describeBotComputerStatusStrip(busyByAlpha, "bot_active", null, "bot_beta")?.label ?? "", /另一只 Bot（Alpha）正在使用 Mac 副屏/);
  // Owner Bot itself still sees normal operating label
  assert.equal(describeBotComputerCapsule(busyByAlpha, "bot_active", "bot_alpha")?.label, "正在操作 Mac");
});
