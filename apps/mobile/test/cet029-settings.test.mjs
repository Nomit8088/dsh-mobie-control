import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { compileFunction } from "node:vm";
import * as React from "react";
import * as jsx from "react/jsx-runtime";
import ts from "typescript";
import { codexColors, metrics } from "../src/ui/codex/palette.ts";
import { resolveLayoutFrame } from "../src/ui/hooks/layout-frame.ts";
import * as appearance from "../src/theme/appearance-identity.ts";
import * as accountView from "../src/ui/codex/platform-account-view.ts";
import { DEFAULT_NOTIFICATION_PREFS } from "../src/store/notification-prefs.ts";

const noop = () => {};
const stub = new Proxy({}, { get: (_, key) => key });
const nodes = value => Array.isArray(value) ? value.flatMap(nodes)
  : React.isValidElement(value) ? [value, ...nodes(value.props.children)] : [];
const row = (tree, label) => nodes(tree).find(node => node.props.label === label)?.props;

function fixture() {
  const hooks = [], calls = [], toasts = [];
  let cursor = 0;
  const theme = { resolvedScheme: "light", settings: { assistantName: "", simplifiedShadows: false }, motionReady: true,
    systemReduceMotion: true, reduceMotion: true, setSimplifiedShadows: value => calls.push(value) };
  const deps = { notificationSettings: {} };
  const effect = fn => { if (!(cursor in hooks)) hooks[cursor] = fn(); cursor++; };
  const modules = {
    react: { ...React, useContext: () => null, useCallback: fn => fn, useSyncExternalStore: (_, read) => read(),
      useEffect: effect, useLayoutEffect: effect, useRef: current => hooks[cursor++] ??= { current },
      useState(initial) {
        const i = cursor++;
        if (!(i in hooks)) hooks[i] = typeof initial === "function" ? initial() : initial;
        return [hooks[i], next => { hooks[i] = typeof next === "function" ? next(hooks[i]) : next; }];
      } },
    "react/jsx-runtime": jsx,
    "react-native": { View: "View", Text: "Text", Pressable: "Pressable", Image: "Image", TextInput: "TextInput",
      StyleSheet: { create: styles => styles }, useWindowDimensions: () => ({ width: 360, height: 840, fontScale: 1 }),
      Alert: { alert: (title, message, buttons) => calls.push({ title, message, buttons }) },
      AppState: { currentState: "active", addEventListener: noop } },
    "ThemeProvider.tsx": { useTheme: () => theme }, "appearance-identity.ts": appearance,
    "tokens.ts": { metrics, useCodexColors: () => codexColors(theme.resolvedScheme), useCodexFonts: () => metrics.font, useCodexFontScale: () => 1 },
    "Primitives.tsx": { ActionButton: "ActionButton", text: (_, opts) => opts },
    "layout-frame.ts": { resolveLayoutFrame }, "bot-ui-helpers.ts": { formatLocalDateTime: () => "明天" },
    "AppStoreProvider.tsx": { useAppStore: read => read({ deps, showToast: (...args) => toasts.push(args) }) },
    "notification-settings.ts": { useNotificationSettings: () => ({ refresh: noop, snapshot: { notificationsEnabled: true } }) },
    "notification-prefs.ts": { DEFAULT_NOTIFICATION_PREFS }, "platform-background.ts": { emptyPlatformBackground: () => ({ hosts: new Map() }) },
    "platform-push.ts": { unsupportedPlatformPush: noop, platformPushStatusLabel: noop }, "platform-account-view.ts": accountView,
    "PlatformAccountControls.tsx": { useOverlayState: () => null }, "UserAvatar.tsx": { useAccountAvatar: noop, UserAvatar: "UserAvatar" },
    "usePlatformAction.ts": { usePlatformAction: () => ({ run: fn => fn(new AbortController().signal) }) },
  };
  function load(path) {
    const src = readFileSync(new URL(`../src/${path}.tsx`, import.meta.url), "utf8");
    const compiled = ts.transpileModule(src, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
    const exports = {};
    compileFunction(compiled.outputText, ["require", "exports"])(id => modules[id] ?? modules[id.split("/").at(-1)] ?? stub, exports);
    return exports;
  }
  return { theme, calls, deps, toasts, load, render(fn) { cursor = 0; return fn(); } };
}

test("settings distinguish direct actions, expanding rows and navigation, respecting the system motion preference", () => {
  const ui = fixture();
  const { ManagementRow } = ui.load("ui/codex/ManagementPage");
  const glyphs = props => nodes(ManagementRow({ label: "操作", onPress: noop, ...props })).map(n => n.type);
  assert.ok(glyphs({}).includes("ChevronRightIcon"));
  assert.ok(!glyphs({ chevron: false }).includes("ChevronRightIcon"));
  for (const expanded of [true, false]) assert.ok(glyphs({ expanded }).includes("ChevronDownIcon"));
  const { SettingsAppearanceScreen } = ui.load("screens/SettingsScreen");
  const toggle = () => ManagementRow(row(ui.render(SettingsAppearanceScreen), "减少动画"));
  assert.deepEqual(toggle().props.accessibilityState, { disabled: true, checked: true, expanded: undefined });
  assert.match(toggle().props.accessibilityHint, /系统已开启/);
  ui.theme.systemReduceMotion = false; ui.theme.reduceMotion = false;
  assert.equal(toggle().props.disabled, false);
  toggle().props.onPress(); assert.deepEqual(ui.calls, [true]);
});

test("off switches and branded tiles use both resolved palettes", () => {
  const ui = fixture();
  const { CodexSwitch } = ui.load("ui/codex/Controls");
  const { ConnectorIcon } = ui.load("ui/codex/ConnectorIcon");
  for (const scheme of ["dark", "light"]) {
    ui.theme.resolvedScheme = scheme;
    const off = CodexSwitch({ value: false, accessibilityLabel: "开关", onValueChange: noop });
    assert.equal(off.props.children.props.style.backgroundColor, codexColors(scheme).textTertiary);
    assert.equal(off.props.children.props.children.props.style.backgroundColor, codexColors(scheme).invert);
    for (const size of [36, 44, 46]) {
      for (const kind of ["github", "linear", "sentry"]) assert.equal(ConnectorIcon({ kind, size }).props.style.borderWidth, scheme === "dark" ? 1 : 0);
      for (const kind of ["notion", "vercel"]) assert.equal(ConnectorIcon({ kind, size }).props.style.backgroundColor, "#FFFFFF");
    }
  }
});

test("notification test stays on its row, locks a duplicate press and reflects only the native result", async () => {
  const ui = fixture();
  const { SettingsNotificationsScreen } = ui.load("screens/SettingsScreen");
  const testRow = () => row(ui.render(SettingsNotificationsScreen), "试发通知");
  const waiting = Promise.withResolvers();
  ui.deps.notificationSettings.showTestNotification = () => { ui.calls.push("test"); return waiting.promise; };
  const action = testRow(); assert.equal(action.chevron, false); action.onPress(); action.onPress();
  assert.equal(testRow().disabled, true); assert.deepEqual(ui.calls, ["test"]); assert.deepEqual(ui.toasts, []);
  waiting.resolve("blocked"); await tick();
  assert.equal(testRow().leading.type, "AlertCircleIcon"); assert.equal(ui.toasts.at(-1)[1], "error");
  ui.deps.notificationSettings.showTestNotification = async () => "posted";
  testRow().onPress(); await tick();
  assert.equal(testRow().leading.type, "SuccessIcon"); assert.equal(ui.toasts.at(-1)[1], "success");
});

test("account ID copy waits for clipboard success and ignores late results after a login change", async () => {
  const ui = fixture();
  const { PlatformAccountScreen } = ui.load("screens/PlatformAccountScreen");
  const login = { accountId: "demo-account-123", loginSessionId: "owner" };
  const client = { getAuthorizedSession: () => login, getAccountProfile: noop, getRequestTimeline: () => [], getAccountDisplayName: () => "demo", getPlatformOrigin: () => "https://example.com",
    getProfile: async () => ({ ok: true }), listRegistrations: async () => ({ ok: true, value: [] }) };
  const clipboard = { copy: async () => { throw Error(); } };
  const screen = PlatformAccountScreen({ client, clipboard });
  const render = () => ui.render(() => screen.type(screen.props));
  const copy = row(render(), "复制账号 ID"); assert.equal(copy.chevron, false);
  await copy.onPress(); assert.equal(ui.toasts.at(-1)[1], "error");
  const pending = Promise.withResolvers(); clipboard.copy = () => pending.promise;
  const late = row(render(), "复制账号 ID").onPress(); login.loginSessionId = "other";
  pending.resolve(); await late; assert.equal(ui.toasts.length, 1);
  login.loginSessionId = "owner"; clipboard.copy = async id => ui.calls.push(id);
  await row(render(), "复制账号 ID").onPress(); assert.deepEqual(ui.calls, [login.accountId]);
  assert.equal(row(render(), "已复制账号 ID").leading.type, "SuccessIcon");
});

test("invite text has no action, the revoke button needs confirmation and rechecks owner and revision", async () => {
  const ui = fixture();
  const { BotSharedGroupInvitesScreen } = ui.load("screens/BotSharedGroupScreens");
  const view = { groupId: "g", revision: 3, members: [{ accountId: "me", role: "owner" }] };
  const state = { scope: 4, active: { accountId: "me", groupId: "g", sharedRole: "owner", sharedView: view } };
  const requests = [];
  const groupController = { getSnapshot: () => state, invites: async input => {
    requests.push(input);
    return { invites: [{ inviteId: "i", status: "active", usedCount: 1, maxUses: 2, expiresAt: Date.now() + 60000 }] };
  } };
  const render = () => ui.render(() => { const entry = BotSharedGroupInvitesScreen({ groupController }); return entry.type(entry.props); });
  render(); await tick();
  const invite = row(render(), "有效 · 已使用 1 / 2 次");
  assert.equal(invite.onPress, undefined); assert.equal(invite.value.props.label, "撤销");
  invite.value.props.onPress(); const alert = ui.calls.at(-1);
  assert.match(alert.message, /已加入的成员和其他邀请不受影响/);
  assert.equal(alert.buttons[0].style, "cancel"); assert.equal(requests.length, 1);
  const confirm = alert.buttons[1].onPress;
  state.active.sharedRole = "member"; confirm(); state.active.sharedRole = "owner";
  view.revision = 4; confirm(); assert.equal(requests.length, 1);
  row(render(), "有效 · 已使用 1 / 2 次").value.props.onPress(); ui.calls.at(-1).buttons[1].onPress();
  assert.deepEqual(requests.at(-1), { action: "revoke", expectedRevision: 4, inviteId: "i", groupId: "g" });
});
