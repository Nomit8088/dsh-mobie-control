/**
 * Pure-Bot home with group chats: group pin keys in the shared pin list, the mixed pin stage, the
 * 「群聊」 section rows, section order, the single "+" create entry and the 「个人 Bot | 群聊」 create screen rules.
 * The 「群聊」 section is rendered once through a transpile harness to check its header and row actions.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import ts from "typescript";
import { botGroupPinKey, botPrefKey, createBotHomePrefsStore, parseBotHomePrefs } from "../src/store/bot-home-prefs.ts";
import { moveBotToFolder, projectBotFolders } from "../src/store/bot-folders.ts";
import {
  botHomeBlocks,
  homeGroupEntries,
  homeGroupSectionRows,
  projectHomePins,
} from "../src/ui/codex/bot-home-view.ts";
import {
  botCreateLayout,
  botCreateOptions,
  botCreateTab,
  homeCreateButtonLabel,
  personalCreateBlockedReason,
  personalGroupBlockedReason,
  showsHomeCreateButton,
} from "../src/ui/codex/bot-create-view.ts";

const NODE = "bn_" + "a".repeat(32);
const OTHER = "bn_" + "b".repeat(32);

function memoryStorage() {
  const map = new Map();
  return { map, get: async key => map.get(key) ?? null, set: async (key, value) => { map.set(key, value); }, delete: async key => { map.delete(key); } };
}

const member = (botId, displayName = botId) => ({ botId, displayName, status: "active", ready: true });

function personalGroup(groupId, title, members = [member("alpha", "Alpha"), member("beta", "Beta")], latestMessage = null) {
  return { group: { nodeId: NODE, groupId, title, updatedAt: 1 }, members, latestMessage, running: false };
}

function sharedGroup(groupId, title) {
  return { nodeId: NODE, groupId, title, revision: 1, ownerAccountId: "acc_x", groupEpoch: 1, membershipRevision: 1,
    members: [{ accountId: "acc_x", displayName: "小林" }], botIds: ["gamma"], bots: [member("gamma", "Gamma")] };
}

const groupsSnapshot = (patch = {}) => ({
  scope: 4, nodes: [], groups: [], sharedGroups: [], sharedNodes: [], canCreateShared: false, canJoinShared: false,
  refreshingShared: false, sharedError: null, refreshing: false, directoryError: null, active: null, ...patch,
});

const readyPersonal = (patch = {}) => ({
  scope: 7, status: "ready", refreshing: false, error: null, createIntent: null, submitting: false, journalError: false,
  directory: { schemaVersion: 1, creation: { limit: 3, used: 1, available: true }, bots: [] }, ...patch,
});
const fullPersonal = () => readyPersonal({ directory: { schemaVersion: 1, creation: { limit: 3, used: 3, available: false }, bots: [] } });
const node = candidates => ({ nodeId: NODE, label: "节点A", candidates: Array.from({ length: candidates }, (_, i) => ({ nodeId: NODE, botId: `b${i}` })), limits: {} });

// ----- Pin keys -------------------------------------------------------------------------------------------------

test("group pin keys are prefixed, distinct per kind and never look like Bot keys", () => {
  const personal = botGroupPinKey({ nodeId: NODE, groupId: "grp_one" });
  const shared = botGroupPinKey({ nodeId: NODE, groupId: "grp_one", shared: true });
  assert.equal(personal, `group:${NODE}:grp_one`);
  assert.equal(shared, `shared:${NODE}:grp_one`);
  assert.notEqual(personal, shared);
  assert.ok(!personal.startsWith("bn_") && botPrefKey(NODE, "alpha").startsWith("bn_"));
});

test("Bots and groups share one pin order that persists, while Bot-only projections ignore group keys", async () => {
  const storage = memoryStorage();
  const scope = { platformOrigin: "https://cetus.example", accountId: "acc_1" };
  const store = createBotHomePrefsStore(storage, scope);
  const bot = botPrefKey(NODE, "alpha");
  const group = botGroupPinKey({ nodeId: NODE, groupId: "grp_one" });
  const shared = botGroupPinKey({ nodeId: NODE, groupId: "grp_two", shared: true });
  assert.equal(await store.togglePinned(bot), true);
  assert.equal(await store.togglePinned(group), true);
  assert.equal(await store.togglePinned(shared), true);
  assert.deepEqual(store.getSnapshot().pinnedKeys, [shared, group, bot], "newest pin first, like Bot pins");

  const reloaded = createBotHomePrefsStore(storage, scope);
  assert.deepEqual((await reloaded.load()).pinnedKeys, [shared, group, bot]);
  const raw = JSON.parse([...storage.map.values()][0]);
  assert.equal(raw.version, 1, "same record version; older builds just ignore keys they cannot match");
  assert.deepEqual(parseBotHomePrefs(JSON.stringify(raw)).pinnedKeys, [shared, group, bot]);

  assert.equal(await reloaded.togglePinned(group), false);
  assert.deepEqual(reloaded.getSnapshot().pinnedKeys, [shared, bot]);

  const rows = [{ key: bot }, { key: botPrefKey(NODE, "beta") }];
  const projected = projectBotFolders(rows, reloaded.getSnapshot().pinnedKeys, []);
  assert.deepEqual(projected.pinned.map(row => row.key), [bot], "group keys never become Bot rows");
  assert.deepEqual(projected.ungrouped.map(row => row.key), [botPrefKey(NODE, "beta")]);
  const folders = { folders: [{ id: "fld_0000000000000001", name: "工作", botKeys: [], collapsed: false }], ungroupedCollapsed: false };
  assert.deepEqual(projectBotFolders(rows, [shared], moveBotToFolder(folders, bot, "fld_0000000000000001").folders).folders[0].rows.map(row => row.key), [bot]);
});

// ----- Pin stage and 群聊 rows ----------------------------------------------------------------------------------

test("pin stage mixes Bots and groups in pin order and skips groups that no longer exist", () => {
  const entries = homeGroupEntries(groupsSnapshot({
    groups: [personalGroup("grp_one", "周报群")], sharedGroups: [sharedGroup("grp_two", "家庭群")],
  }));
  assert.deepEqual(entries.map(entry => [entry.kind, entry.key]), [
    ["personal", `group:${NODE}:grp_one`], ["shared", `shared:${NODE}:grp_two`],
  ]);
  const bot = { key: botPrefKey(NODE, "alpha") };
  const pins = projectHomePins(
    [`shared:${NODE}:grp_two`, `group:${OTHER}:grp_gone`, bot.key, `group:${NODE}:grp_one`, bot.key],
    [bot],
    entries,
  );
  assert.deepEqual(pins.map(item => [item.kind, item.key]), [
    ["group", `shared:${NODE}:grp_two`], ["bot", bot.key], ["group", `group:${NODE}:grp_one`],
  ]);
  assert.equal(pins[0].entry.title, "家庭群");
  assert.deepEqual(projectHomePins([`group:${NODE}:grp_one`], [], []), [], "groups not loaded yet render nothing");
});

test("the 群聊 section hides pinned groups unless searching, and search covers titles and members", () => {
  const entries = homeGroupEntries(groupsSnapshot({
    groups: [personalGroup("grp_one", "周报群"), personalGroup("grp_three", "闲聊", [member("writer", "写手"), member("beta")])],
    sharedGroups: [sharedGroup("grp_two", "家庭群")],
  }));
  const pinned = [`group:${NODE}:grp_one`];
  assert.deepEqual(homeGroupSectionRows(entries, pinned, "").map(entry => entry.title), ["闲聊", "家庭群"]);
  assert.deepEqual(homeGroupSectionRows(entries, pinned, " 周报 ").map(entry => entry.title), ["周报群"], "pinned groups are searchable");
  assert.deepEqual(homeGroupSectionRows(entries, pinned, "写手").map(entry => entry.title), ["闲聊"]);
  assert.deepEqual(homeGroupSectionRows(entries, pinned, "小林").map(entry => entry.title), ["家庭群"], "shared members match");
  assert.deepEqual(homeGroupSectionRows(entries, pinned, "gamma").map(entry => entry.title), ["家庭群"], "shared Bots match");
  assert.deepEqual(homeGroupSectionRows(entries, [...pinned, `group:${NODE}:grp_three`, `shared:${NODE}:grp_two`], ""), []);
});

// ----- Section order --------------------------------------------------------------------------------------------

test("home order is pin stage, then 群聊, then the Bot sections", () => {
  const base = { searching: false, pinnedCount: 2, groupRowCount: 1, groupError: false, botCount: 3, folderMode: false, folderCount: 0, ungroupedCount: 2 };
  const kinds = input => botHomeBlocks({ ...base, ...input }).map(block => block.kind === "folder" ? `folder:${block.index}` : block.kind);
  assert.deepEqual(kinds({}), ["pinned", "groups", "botStatus", "bots"]);
  assert.deepEqual(kinds({ folderMode: true, folderCount: 2, ungroupedCount: 1 }), ["pinned", "groups", "botStatus", "folder:0", "folder:1", "ungrouped"]);
  assert.deepEqual(kinds({ folderMode: true, folderCount: 1, ungroupedCount: 0 }), ["pinned", "groups", "botStatus", "folder:0"]);
  assert.deepEqual(kinds({ groupRowCount: 0 }), ["pinned", "botStatus", "bots"], "no unpinned groups hides 群聊");
  assert.deepEqual(kinds({ groupRowCount: 0, groupError: true }), ["pinned", "groups", "botStatus", "bots"], "errors still show");
  assert.deepEqual(kinds({ pinnedCount: 0, ungroupedCount: 0 }), ["groups", "botStatus"]);
  assert.deepEqual(kinds({ searching: true }), ["groups", "botStatus", "search"], "search hides the stage");
  assert.deepEqual(kinds({ botCount: 0, ungroupedCount: 0 }), ["pinned", "groups", "botStatus"]);
  assert.deepEqual(kinds({ botCount: 0, ungroupedCount: 0, folderMode: true, folderCount: 1 }), ["pinned", "groups", "botStatus", "folder:0"],
    "empty folders stay manageable after the last Bot leaves");
});

// ----- "+" entry -------------------------------------------------------------------------------------------------

test("the home + shows for any create or join path and keeps the refresh fallback otherwise", () => {
  const show = (personal, groups) => showsHomeCreateButton(botCreateOptions(personal, groups));
  assert.equal(show(readyPersonal(), null), true, "personal Bot only");
  assert.equal(show(fullPersonal(), groupsSnapshot()), false, "nothing possible: refresh fallback");
  assert.equal(show(fullPersonal(), groupsSnapshot({ nodes: [node(2)] })), true, "personal group");
  assert.equal(show(fullPersonal(), groupsSnapshot({ nodes: [node(1)] })), false, "one candidate cannot form a group");
  assert.equal(show(fullPersonal(), groupsSnapshot({ canCreateShared: true })), true, "shared group");
  assert.equal(show(readyPersonal({ scope: null, status: "idle", directory: null }), groupsSnapshot({ canJoinShared: true })), true, "join only");
  assert.equal(show(fullPersonal(), groupsSnapshot({ scope: null, canJoinShared: true, nodes: [node(3)] })), false, "no group scope");

  const intent = readyPersonal({ createIntent: { operationId: "op_1", displayName: "小助手" } });
  assert.equal(show(intent, null), true);
  assert.equal(homeCreateButtonLabel(botCreateOptions(intent, groupsSnapshot({ canCreateShared: true }))), "继续创建个人 Bot");
  assert.equal(homeCreateButtonLabel(botCreateOptions(readyPersonal(), null)), "创建个人 Bot");
  assert.equal(homeCreateButtonLabel(botCreateOptions(readyPersonal(), groupsSnapshot({ canJoinShared: true }))), "创建 Bot 或群聊");
  assert.equal(homeCreateButtonLabel(botCreateOptions(fullPersonal(), groupsSnapshot({ canJoinShared: true }))), "新建或加入群聊");
});

// ----- Create screen ----------------------------------------------------------------------------------------------

test("create screen opens on 个人 Bot by default and shows the toggle only when both sides exist", () => {
  const layout = (personal, groups) => botCreateLayout(botCreateOptions(personal, groups));
  assert.deepEqual(layout(readyPersonal(), groupsSnapshot({ nodes: [node(2)], canCreateShared: true })),
    { initialTab: "personal", showToggle: true, personalForm: true });
  assert.deepEqual(layout(readyPersonal(), null), { initialTab: "personal", showToggle: false, personalForm: true }, "personal only");
  assert.deepEqual(layout(readyPersonal(), groupsSnapshot({ nodes: [node(1)] })), { initialTab: "personal", showToggle: true, personalForm: true },
    "group chat is enabled but needs more Bots: the 群聊 tab explains why");

  assert.deepEqual(layout(fullPersonal(), groupsSnapshot({ canJoinShared: true })), { initialTab: "group", showToggle: true, personalForm: false },
    "quota full: open on 群聊, personal tab shows the reason");
  assert.deepEqual(layout(readyPersonal({ directory: { schemaVersion: 1, creation: null, bots: [] } }), groupsSnapshot({ canCreateShared: true })),
    { initialTab: "group", showToggle: true, personalForm: false }, "no create permission");
  assert.deepEqual(layout(readyPersonal({ scope: null, status: "idle", directory: null }), groupsSnapshot({ canJoinShared: true })),
    { initialTab: "group", showToggle: false, personalForm: false }, "no personal Bot surface: groups only");
  assert.deepEqual(layout(fullPersonal(), groupsSnapshot()), { initialTab: "personal", showToggle: false, personalForm: true },
    "no group side: the original form with its inline reason");

  const intent = readyPersonal({ createIntent: { operationId: "op_1", displayName: "小助手" } });
  assert.equal(layout(intent, groupsSnapshot({ canCreateShared: true })).initialTab, "personal", "a pending request resumes on 个人 Bot");

  const both = layout(readyPersonal(), groupsSnapshot({ canCreateShared: true }));
  assert.equal(botCreateTab(both, "group"), "group");
  const onlyPersonal = layout(readyPersonal(), groupsSnapshot());
  assert.equal(botCreateTab(onlyPersonal, "group"), "personal", "a vanished group side falls back to the remaining tab");
});

test("create screen reasons name the blocking condition", () => {
  assert.equal(personalCreateBlockedReason(fullPersonal()), "个人 Bot 名额已满（3/3）。");
  assert.equal(personalCreateBlockedReason(readyPersonal({ directory: { schemaVersion: 1, creation: null, bots: [] } })), "当前账号未开通个人 Bot 创建权限。");
  assert.equal(personalCreateBlockedReason(readyPersonal({ scope: null })), "当前账号未开通个人 Bot。");
  assert.equal(personalCreateBlockedReason(readyPersonal({ refreshing: true, directory: null })), "正在核对创建资格…");
  assert.equal(personalGroupBlockedReason(botCreateOptions(readyPersonal(), groupsSnapshot({ nodes: [node(2)] }))), null);
  assert.match(personalGroupBlockedReason(botCreateOptions(readyPersonal(), groupsSnapshot({ nodes: [node(1)] }))), /至少需要 2 个/);
  assert.equal(personalGroupBlockedReason(botCreateOptions(readyPersonal(), groupsSnapshot({ canJoinShared: true }))), "暂无支持群聊的 Bot 节点");
});

// ----- 群聊 section render ----------------------------------------------------------------------------------------

const source = new URL("../src/", import.meta.url);
const root = new URL("ui/codex/BotGroupHomeSection.tsx", source).href;
const mocks = {
  "react/jsx-runtime": "export const Fragment = Symbol('Fragment'); export const jsx = (type, props, key) => ({ type, props, key }); export const jsxs = jsx;",
  "react-native": "export const Pressable = 'Pressable', Text = 'Text', View = 'View'; export const StyleSheet = { create: value => value, hairlineWidth: 1 };",
  "BotAvatar.tsx": "export const BotAvatar = 'BotAvatar', BotPinBadge = 'BotPinBadge', BotUnreadBadge = 'BotUnreadBadge';",
  "Motion.tsx": "export const RotatingChevron = 'RotatingChevron';",
  "Primitives.tsx": "export const Badge = 'Badge', Hint = 'Hint'; export const text = () => ({});",
  "tokens.ts": `export const metrics = { space: { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 24 }, radius: { card: 12 } };
    export const useCodexColors = () => new Proxy({}, { get: () => '#000' });
    export const useCodexFonts = () => new Proxy({}, { get: () => 14 });`,
};
const hooks = registerHooks({
  resolve(specifier, context, next) {
    const name = specifier.includes(".ts") ? specifier.split("/").at(-1) : specifier;
    if (context.parentURL === root && Object.hasOwn(mocks, name)) return { url: `group-home-test:${name}`, shortCircuit: true };
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === root) {
      const { outputText } = ts.transpileModule(readFileSync(new URL(url), "utf8"), {
        compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      });
      return { format: "module", source: outputText, shortCircuit: true };
    }
    if (url.startsWith("group-home-test:")) return { format: "module", source: mocks[url.slice(16)], shortCircuit: true };
    return next(url, context);
  },
});
const { BotGroupHomeSection, BotGroupPinnedTile } = await import(root);
hooks.deregister();

function render(node) {
  if (Array.isArray(node)) return node.flatMap(render);
  if (!node || typeof node !== "object") return node === null || node === undefined || node === false ? [] : [node];
  if (typeof node.type === "function") return render(node.type(node.props));
  if (typeof node.type === "symbol") return render(node.props.children);
  return [{ type: node.type, props: node.props, children: render(node.props.children) }];
}
const flatten = nodes => nodes.flatMap(node => typeof node === "object" ? [node, ...flatten(node.children)] : []);
const textOf = nodes => nodes.map(node => typeof node === "object" ? textOf(node.children) : String(node)).join("");

test("the 群聊 section uses a collapsible header without action buttons and long-press opens the group menu", () => {
  const entries = homeGroupEntries(groupsSnapshot({ groups: [personalGroup("grp_one", "周报群")], sharedGroups: [sharedGroup("grp_two", "家庭群")] }));
  const opened = [];
  const menus = [];
  let toggled = 0;
  const props = { rows: entries, expanded: true, directoryError: null, sharedError: "协作群暂时不可用", onToggle: () => { toggled++; },
    onOpen: target => opened.push(target), onMenu: entry => menus.push(entry.key) };
  const tree = render({ type: BotGroupHomeSection, props });
  const all = flatten(tree);
  const text = textOf(tree);
  assert.doesNotMatch(text, /输入邀请码|新建群聊/, "creation lives behind the home +");
  assert.equal(all.some(node => node.type === "ActionButton"), false);
  const header = all.find(node => node.props.accessibilityLabel === "群聊，2 个");
  assert.equal(header.props.accessibilityState.expanded, true);
  assert.ok(all.some(node => node.type === "RotatingChevron"));
  header.props.onPress();
  assert.equal(toggled, 1);
  assert.match(text, /协作群暂时不可用/);

  const row = all.find(node => node.props.accessibilityLabel?.startsWith("家庭群，协作群"));
  assert.deepEqual(row.props.accessibilityActions.map(action => action.name), ["longpress"]);
  row.props.onPress();
  row.props.onLongPress();
  row.props.onAccessibilityAction({ nativeEvent: { actionName: "longpress" } });
  assert.deepEqual(opened, [{ nodeId: NODE, groupId: "grp_two", shared: true }]);
  assert.deepEqual(menus, [`shared:${NODE}:grp_two`, `shared:${NODE}:grp_two`]);

  const collapsed = flatten(render({ type: BotGroupHomeSection, props: { ...props, expanded: false, sharedError: null } }));
  assert.equal(collapsed.some(node => node.props.accessibilityLabel?.startsWith("周报群")), false);
  const errorsOnly = flatten(render({ type: BotGroupHomeSection, props: { ...props, rows: [], directoryError: "群聊目录暂不可用" } }));
  assert.equal(errorsOnly.some(node => node.props.accessibilityLabel?.startsWith("群聊，")), false, "no header without rows");
  assert.match(textOf(errorsOnly), /群聊目录暂不可用/);

  const tile = flatten(render({ type: BotGroupPinnedTile, props: { entry: entries[0], onOpen: props.onOpen, onMenu: props.onMenu } }));
  assert.match(tile[0].props.accessibilityLabel, /^置顶个人群 周报群，2 位 Bot/);
  assert.equal(tile[0].props.style({ pressed: false })[0].width, "50%");
  assert.equal(tile.find(node => node.type === "BotPinBadge").props.name, "周报群");
  assert.equal(tile.filter(node => node.type === "BotAvatar").length, 2);
});
