import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { compileFunction } from "node:vm";
import * as react from "react";
import * as jsx from "react/jsx-runtime";
import ts from "typescript";
import * as computers from "../src/store/platform-computers.ts";
import * as preferences from "../src/store/platform-host-preferences.ts";
import * as mute from "../src/store/notification-prefs.ts";
import * as webhooks from "../src/store/platform-webhooks.ts";
import * as push from "../src/store/platform-push.ts";
import * as accountView from "../src/ui/codex/platform-account-view.ts";
import { codexColors, metrics, scaledCodexFonts } from "../src/ui/codex/palette.ts";
import { resolveLayoutFrame } from "../src/ui/hooks/layout-frame.ts";

const a = `h_${"1".repeat(32)}`, b = `h_${"2".repeat(32)}`;
const rows = [a, b].map(hostId => ({ hostId, displayName: "Daisy", osVersion: "macOS", mode: "shared",
  status: "enabled", approval: "approved", pendingModeOperationId: null }));
const identity = { accountId: "owner", platformId: "platform", platformOrigin: "https://example.com", registrationId: "phone" };
const login = { ...identity, loginSessionId: "signed-in", deviceKeyFingerprint: "device" };

function compile(path) {
  const source = readFileSync(new URL(`../src/${path}.tsx`, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } });
  const run = compileFunction(outputText, ["require", "exports"]);
  const stub = new Proxy({}, { get: (_, name) => name });
  return modules => {
    const exports = {};
    run(id => modules[id] ?? modules[id.split("/").at(-1)] ?? stub, exports);
    return exports;
  };
}
const loadManagement = compile("ui/codex/ManagementPage");
const loadScreens = compile("screens/PlatformComputersScreen");
const nodes = item => Array.isArray(item) ? item.flatMap(nodes)
  : react.isValidElement(item) ? [item, ...nodes(item.props.children)] : [];

// Drive the screen and directory with in-memory storage, synthetic device services and hook state.
async function fixture(t) {
  const host = { status: "connected", preferences: { backgroundEnabled: true, pushEnabled: true,
    reminders: { enabled: true, kinds: ["approval", "question"] } } };
  const service = { running: true, status: "running", userStopped: false };
  const env = { width: 390, height: 844, fontScale: 1, theme: "light", host, service, login, calls: [], toasts: [],
    notifications: { notificationsEnabled: true, channels: { "cetus-interactions": true } },
    list: { ok: true, value: { rows, presence: [{ hostId: b, state: "offline", validForMs: 60000 }] } },
    business: { active: { ...identity, hostId: a }, caps: ["notification/pending"] },
    muted: { scope: identity, mutedTargets: {} }, push: { status: "active", hosts: new Map([[a, "syncing"]]) } };
  const account = { getAuthorizedSession: () => env.login, listComputerDirectory: async () => env.list,
    listPushWebhooks: async () => ({ ok: true, value: { enabled: true, webhooks: [] } }) };
  const records = new Map();
  const storage = { get: async key => records.get(key) ?? null, set: async (key, value) => records.set(key, value),
    delete: async key => records.delete(key) };
  const directory = new computers.PlatformComputers({ account, storage, onListVerified() {} });
  t.after(() => directory.setForeground(false));
  directory.setForeground(true);
  directory.confirmRegistration({ registrationId: identity.registrationId, epoch: 1 });
  await directory.refresh();
  await setImmediate();
  const app = { navigate: route => env.calls.push(route), showToast: (...args) => env.toasts.push(args), deps: {
    platformAccount: account, platformComputers: directory, platformOverlay: { getReadyRegistrationId: () => identity.registrationId },
    platformBusiness: { getSnapshot: () => env.business, verifyHostAccess: async id => env.calls.push(["verify", id]) },
    platformBackground: { getSnapshot: () => ({ identity, hosts: new Map([[a, host]]), service }),
      updatePreferences: async (scope, patch) => { env.calls.push([scope, patch]); return true; },
      resume: async () => { env.calls.push("resume"); return true; } },
    platformPush: { getSnapshot: () => env.push }, notificationSettings: { channelsSupported: true },
    notificationPrefs: { getSnapshot: () => env.muted, setTargetMuted: (...args) => env.calls.push(args) },
  } };
  let cursor = 0;
  const hooks = [];
  const modules = {
    react: { ...react, useContext: () => env.layout, useSyncExternalStore: (_, read) => read(),
      useRef: current => hooks[cursor++] ??= { current },
      useState(initial) { const i = cursor++; if (!(i in hooks)) hooks[i] = initial; return [hooks[i], value => { hooks[i] = value; }]; },
      useEffect(fn, deps) {
        const i = cursor++, old = hooks[i];
        if (old && deps.every((value, index) => Object.is(value, old.deps[index]))) return;
        old?.cleanup?.();
        hooks[i] = { deps, cleanup: fn() };
      } },
    "react/jsx-runtime": jsx,
    "react-native": { View: "View", Text: "Text", TextInput: "TextInput", Pressable: "Pressable", ScrollView: "ScrollView",
      RefreshControl: "RefreshControl", StyleSheet: { hairlineWidth: 1 }, AppState: { currentState: "active" },
      Keyboard: { dismiss() {} }, useWindowDimensions: () => env },
    "AppStoreProvider.tsx": { useAppStore: read => read(app) }, "platform-computers.ts": computers,
    "platform-host-preferences.ts": preferences, "platform-account-view.ts": accountView, "notification-prefs.ts": mute,
    "platform-webhooks.ts": webhooks, "platform-push.ts": push, "PlatformAccountControls.tsx": { useOverlayState: () => "ready" },
    "notification-settings.ts": { useNotificationSettings: () => ({ snapshot: env.notifications }) },
    "layout-frame.ts": { resolveLayoutFrame },
    "useScreenInsets.ts": { screenEdges: () => ({}), useScreenInsets: () => ({ left: 0, right: 0, bottom: 12 }) },
    "tokens.ts": { metrics, useCodexFonts: () => scaledCodexFonts(1), useCodexColors: () => codexColors(env.theme), useCodexFontScale: () => 1 },
    "Primitives.tsx": { text: (fontSize, options) => ({ fontSize, ...options }), Hint: "Hint", ActionButton: "ActionButton", Card: "Card" },
  };
  const management = loadManagement(modules);
  const screens = loadScreens({ ...modules, "ManagementPage.tsx": management });
  let mountedKey;
  const detail = () => {
    const child = screens.PlatformComputerDetailScreen({ hostId: a });
    if (child.key !== mountedKey) {
      for (const hook of hooks) hook?.cleanup?.();
      hooks.length = 0;
      mountedKey = child.key;
    }
    cursor = 0;
    return nodes(child.type(child.props));
  };
  const row = label => detail().find(n => n.type === management.ManagementRow && n.props.label === label)?.props;
  const sheet = () => detail().find(n => n.type === "CodexSheet" && n.props.visible);
  const find = test => nodes(sheet()).find(node => test(node.props, node.type))?.props;
  return Object.assign(env, { storage, directory, management, detail, row, sheet, find,
    listRows: () => nodes(screens.PlatformComputersScreen()).filter(n => n.type === management.ManagementRow).map(n => n.props),
    hero: () => detail().find(n => n.type === management.ManagementHero)?.props });
}

test("D01 name counts code points, leaves failed edits open and restores only the name", async t => {
  const ui = await fixture(t);
  const input = () => ui.find((_, type) => type === "TextInput");
  const button = label => ui.find(p => p.label === label);
  ui.row("显示名").onPress();
  input().onChangeText("汉".repeat(33));
  assert.equal(button("保存").disabled, true);
  input().onChangeText("a\u0000b");
  assert.equal(button("保存").disabled, true);
  const name = "🐋".repeat(32);
  input().onChangeText(name);
  assert.ok(ui.find(p => p.accessibilityLabel === "已输入 32 个字符，最多 32 个"));
  const write = ui.storage.set;
  ui.storage.set = async () => { throw Error("storage"); };
  button("保存").onPress();
  await setImmediate();
  assert.equal(input().value, name);
  assert.match(ui.find(p => p.accessibilityLiveRegion === "polite").children, /未能保存/);
  assert.equal(ui.hero().title, "Daisy");
  assert.deepEqual(ui.toasts, []);
  ui.storage.set = write;
  button("保存").onPress();
  await setImmediate();
  assert.equal(ui.sheet(), undefined);
  assert.deepEqual(ui.toasts.at(-1), ["已保存本机显示名", "success"]);
  assert.equal(ui.hero().title, name);
  assert.match(ui.hero().subtitle, /原名 Daisy/);
  ui.row("图标").onPress();
  ui.find(p => p.accessibilityLabel === "工作站").onPress();
  await setImmediate();
  ui.row("显示名").onPress();
  button("恢复原名").onPress();
  await setImmediate();
  assert.equal(ui.hero().title, "Daisy");
  assert.equal(ui.row("图标").value, "工作站");
  assert.equal(ui.listRows()[1].leading.props.children.props.iconKey, "monitor");
});

test("D01 switching accounts during a save hides the old draft and ignores its receipt", async t => {
  const ui = await fixture(t);
  const pending = Promise.withResolvers();
  const write = ui.storage.set;
  ui.storage.set = async (...args) => { await pending.promise; return write(...args); };
  ui.row("显示名").onPress();
  ui.find((_, type) => type === "TextInput").onChangeText("上一账号的草稿");
  ui.find(p => p.label === "保存").onPress();
  await setImmediate();
  assert.equal(ui.find((_, type) => type === "TextInput").editable, false);
  ui.login = { ...login, accountId: "another", loginSessionId: "new-login" };
  ui.directory.syncSession();
  await ui.directory.refresh();
  await setImmediate();
  assert.equal(ui.sheet()?.props.title, undefined);
  pending.resolve();
  await setImmediate();
  assert.deepEqual(ui.toasts, []);
  assert.equal(ui.hero().title, "Daisy");
  ui.row("显示名").onPress();
  assert.equal(ui.find((_, type) => type === "TextInput").value, "");
});

test("D01 icon radios use four or two columns, theme colors and confirmed selection", async t => {
  const ui = await fixture(t);
  ui.row("图标").onPress();
  const radios = () => nodes(ui.sheet()).filter(n => n.props.accessibilityRole === "radio").map(n => n.props);
  assert.deepEqual(radios().map(p => p.accessibilityLabel), ["台式机", "笔记本", "服务器", "工作站"]);
  for (const [width, fontScale, theme, basis] of [[390, 1, "light", "20%"], [320, 1, "dark", "45%"], [390, 2, "dark", "45%"]]) {
    Object.assign(ui, { width, fontScale, theme });
    const choices = radios();
    assert.deepEqual(choices.map(p => p.accessibilityState.checked), [true, false, false, false]);
    assert.ok(choices.every(p => p.style({}).flexBasis === basis && p.style({}).minHeight >= 44));
    assert.equal(choices[0].style({}).borderColor, codexColors(theme).replyActionInk);
  }
  ui.storage.set = async () => { throw Error("storage"); };
  radios()[2].onPress();
  await setImmediate();
  assert.equal(radios()[0].accessibilityState.checked, true);
  assert.equal(ui.toasts.length, 0);
  ui.sheet().props.onClose();
  assert.equal(ui.sheet(), undefined);
});

test("D01 only the plain management layout drops cards and stacks long values at large type", async t => {
  const ui = await fixture(t);
  const { ManagementPage, ManagementRow, ManagementHero } = ui.management;
  assert.equal(ManagementHero(ui.hero()).type, "Card");
  for (const [width, fontScale, inset, titleSize] of [[390, 1, 20, 20], [320, 2, 16, 18]]) {
    Object.assign(ui, { width, fontScale });
    const page = ManagementPage(ui.detail().find(n => n.type === ManagementPage).props);
    const scroll = nodes(page).find(n => n.type === "ScrollView").props;
    assert.equal(scroll.contentContainerStyle.padding, inset);
    ui.layout = scroll.children.props.value;
    const hero = ManagementHero(ui.hero());
    assert.equal(hero.type, "View");
    assert.equal(nodes(hero).find(n => n.props.accessibilityRole === "header").props.style.fontSize, titleSize);
    const name = ManagementRow(ui.row("显示名"));
    const value = nodes(name).find(n => n.props.children === "使用电脑原名");
    assert.equal(value.props.style.textAlign, fontScale === 1 ? "right" : "left");
  }
});

test("D02 directory opens the chosen host, keeps stale rows and never calls a denied or previous registration connected", async t => {
  const ui = await fixture(t);
  const [first, second] = ui.listRows();
  assert.match(first.subtitle, /当前连接 · 后台已连接/);
  assert.match(second.subtitle, /电脑离线/);
  second.onPress();
  assert.deepEqual(ui.calls, [{ name: "computer_detail", hostId: b }]);
  ui.list = { ok: false, error: "network", recoverable: false };
  await ui.directory.refresh();
  assert.match(ui.listRows()[1].subtitle, /电脑状态未知/);
  ui.business.active.registrationId = "other";
  assert.doesNotMatch(ui.hero().subtitle, /当前连接/);
  ui.business.active.registrationId = "phone";
  ui.directory.noteHostAccess({ session: login, registrationId: "phone", hostId: a,
    failure: { stage: "binding", code: "permission/denied", detail: "missing-phone-grant" } });
  assert.match(ui.hero().subtitle, /本机未获此电脑授权/);
  assert.equal(ui.row("前台状态").value, "授权受限");
  for (const label of ["后台长连接", "提醒", "独立推送", "审批", "提问", "回合结果"]) assert.equal(ui.row(label).disabled, true);
  ui.list = { ok: true, value: { rows: [], presence: null } };
  await ui.directory.refresh();
  assert.equal(ui.listRows()[0].label, "暂无电脑");
  assert.equal(ui.row("显示名"), undefined);
});

test("D03 landscape columns hold the settings, with one accessible switch and a host-scoped action per row", async t => {
  const ui = await fixture(t);
  Object.assign(ui, { width: 844, height: 390 });
  const { ManagementPage, ManagementGroup, ManagementRow } = ui.management;
  const page = ManagementPage(ui.detail().find(n => n.type === ManagementPage).props);
  const list = nodes(page).find(n => n.type === "ScrollView").props.children;
  ui.layout = list.props.value;
  const columns = nodes(list).find(n => n.props.style?.flexDirection === "row").props.children;
  assert.deepEqual(columns.map(column => nodes(column).filter(n => n.type === ManagementGroup).map(n => n.props.title)),
    [["显示", "连接"], ["通知", "提醒类型"]]);
  const action = ManagementRow(ui.row("后台长连接"));
  assert.equal(action.props.accessibilityRole, "switch");
  assert.equal(action.props.accessibilityState.checked, true);
  assert.equal(action.props.accessibilityHint, "后台已连接");
  assert.ok(nodes(action).some(n => n.props.importantForAccessibility === "no-hide-descendants" && n.props.pointerEvents === "none"));
  action.props.onPress();
  await setImmediate();
  assert.deepEqual(ui.calls.at(-1), [{ ...identity, hostId: a }, { backgroundEnabled: false }]);
  const toggleMute = ui.row("本机静音").onPress;
  toggleMute();
  assert.deepEqual(ui.calls.at(-1), [mute.hostTargetKey(a), { muted: true }]);
  ui.muted.scope = { ...identity, accountId: "other" };
  const before = ui.calls.length;
  toggleMute();
  assert.equal(ui.calls.length, before);
  assert.equal(ui.row("本机静音").disabled, true);
  assert.equal(ui.row("独立推送").subtitle, "推送待同步");
  assert.equal(ui.row("提醒").subtitle, "可接收在线提醒");
  ui.host.preferences.pushEnabled = false;
  assert.equal(ui.row("回合结果").disabled, true);
  ui.notifications.notificationsEnabled = false;
  assert.equal(ui.row("提醒").subtitle, "系统通知已关闭");
  ui.row("管理系统通知").onPress();
  assert.deepEqual(ui.calls.at(-1), { name: "settings_notifications" });
  ui.row("Webhook 离线提醒").onPress();
  assert.deepEqual(ui.calls.at(-1), { name: "settings_webhooks", hostId: a });
  ui.service.userStopped = true;
  ui.row("恢复后台服务").onPress();
  assert.equal(ui.calls.at(-1), "resume");
});

test("D03 reminder kinds, push, channel blocks and background restrictions retain separate actions", async t => {
  const ui = await fixture(t);
  const change = async (label, patch) => {
    ui.row(label).onPress();
    assert.equal(ui.row("提醒").disabled, true);
    await setImmediate();
    assert.deepEqual(ui.calls.at(-1), [{ ...identity, hostId: a }, patch]);
  };
  await change("审批", { reminders: { enabled: true, kinds: ["question"] } });
  await change("提醒", { reminders: { enabled: false, kinds: ["approval", "question"] } });
  await change("独立推送", { pushEnabled: false });
  ui.notifications.channels["cetus-interactions"] = false;
  assert.equal(ui.row("提醒").subtitle, "已选通知通道均已关闭");
  assert.equal(ui.row("提问").subtitle, "Android 通知通道已关闭");
  ui.host.preferences.reminders.enabled = false;
  assert.equal(ui.row("提问"), undefined);
  assert.equal(ui.row("独立推送").subtitle, "请开启并选择提醒类型");
  ui.service.backgroundRestricted = true;
  assert.equal(ui.row("后台长连接").subtitle, "Android 限制了后台运行");
  assert.ok(ui.row("打开 Android 后台设置"));
});
