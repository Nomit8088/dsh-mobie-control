import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { compileFunction } from "node:vm";
import ts from "typescript";
import * as protocol from "@dsh-mobile/protocol";
import { platformGenerationMatches } from "../src/contracts/platform-transport.ts";
import { canCreatePersonalBot } from "../src/store/bot-store.ts";
import { openBotDshReceipt } from "../src/store/bot-dsh-view.ts";
import * as identity from "../src/theme/appearance-identity.ts";
import * as appearance from "../src/theme/bot-appearance.ts";
import * as view from "../src/ui/codex/bot-create-view.ts";
import * as personalView from "../src/ui/codex/personal-bot-view.ts";
import { codexColors, metrics } from "../src/ui/codex/palette.ts";

const noop = () => {};
const jsx = (type, props) => ({ type, props });
const stub = new Proxy({}, { get: (_, name) => name });
const sources = new Map();

function load(file, modules) {
  if (!sources.has(file)) {
    const source = readFileSync(new URL(`../src/${file}.tsx`, import.meta.url), "utf8");
    const { outputText } = ts.transpileModule(source, { compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
    } });
    sources.set(file, compileFunction(outputText, ["require", "exports"]));
  }
  const exports = {};
  sources.get(file)(id => modules[id] ?? modules[id.split("/").pop()] ?? stub, exports);
  return exports;
}

function visit(node) {
  if (Array.isArray(node)) return node.flatMap(visit);
  if (!node?.props) return [];
  if (typeof node.type === "function") return visit(node.type(node.props));
  return [node.props, ...visit(node.props.children), ...visit(node.props.footer)];
}

// Run the actual form, picker and group entry callbacks with native widgets replaced by inspectable elements.
function form({ eligible = true, landscape = false, groups, join = false, retryAccessory = false } = {}) {
  const hooks = [], events = [];
  let cursor = 0;
  const modules = {
    react: { useEffect: noop, useSyncExternalStore: (_, read) => read(), useRef: current => hooks[cursor++] ??= { current },
      useState(value) {
        const index = cursor++;
        if (!(index in hooks)) hooks[index] = typeof value === "function" ? value() : value;
        return [hooks[index], next => { hooks[index] = next; }];
      } },
    "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" },
    "react-native": { ...Object.fromEntries(["Text", "View", "ScrollView", "Pressable", "Image", "TextInput"].map(k => [k, k])),
      Keyboard: { dismiss: noop }, useWindowDimensions: () => ({ width: landscape ? 720 : 320 }),
      Alert: { alert: (_, __, buttons) => events.push(buttons) } },
    "@dsh-mobile/protocol": protocol,
    "AppStoreProvider.tsx": { useAppStore: selector => selector({ showToast: noop, deps: { pluginClipboard: { copy: async value => events.push(value) } } }) },
    "bot-store.ts": { canCreatePersonalBot }, "bot-create-view.ts": view, "personal-bot-view.ts": personalView,
    "tokens.ts": { metrics, useCodexColors: () => codexColors(landscape ? "dark" : "light"), useCodexFonts: () => metrics.font },
    "Primitives.tsx": { ActionButton: "ActionButton", Badge: "Badge", Card: "Card", Hint: "Hint", text: (_, style) => style },
    "Motion.tsx": { ScalePressable: "ScalePressable", useHaptics: () => noop },
    "useLayoutFrame.ts": { useLayoutFrame: () => ({ landscape }), useKeyboardOpen: () => false }, "ThemeProvider.tsx": { useTheme: () => ({ reduceMotion: false }) },
    "appearance-identity.ts": identity, "bot-appearance.ts": appearance, "avatar-motion.ts": { requestAvatarMotion: noop },
    "bot-avatar-accessory-images.ts": { BOT_PICKER_ACCESSORY_IMAGES: stub },
  };
  modules["Controls.tsx"] = load("ui/codex/Controls", modules);
  modules["BotAppearancePicker.tsx"] = load("ui/codex/BotAppearancePicker", modules);
  const Screen = join ? load("screens/BotSharedGroupScreens", modules).BotSharedGroupJoinScreen
    : load("screens/CreatePersonalBotScreen", modules).CreatePersonalBotScreen;
  const personal = { scope: 7, status: "ready", error: null, createIntent: null, submitting: false,
    directory: { creation: { available: eligible, limit: 1, used: eligible ? 0 : 1 }, bots: [] } };
  const item = { operationId: "op", nodeId: "node", botId: "bot", state: "ready" };
  const store = {
    getSnapshot: () => ({ personal }), findPersonalBot: () => item,
    async createPersonalBot(scope, displayName, avatar, accessory, instructions) {
      events.push({ scope, displayName, avatar, accessory, instructions });
      if (instructions.trim() || retryAccessory) personal.createIntent = { operationId: "op", displayName, avatar, accessory,
        instructions: instructions.trim() || undefined, target: { ...item, retryAccessory } };
      return { ok: true, value: item };
    },
    async saveCreatedBotSettings(scope, operationId) { events.push([scope, operationId]); return retryAccessory ? item : "conflict"; },
    updateCreatedBotInstructions(scope, operationId, prompt) { events.push([scope, operationId, prompt]); },
  };
  const props = { store, scope: 7, isCurrent: () => true, onAccepted: item => events.push(item.botId),
    groupController: { getSnapshot: () => groups ?? { scope: null, nodes: [] },
      saveShared: async input => { events.push(input); return { nodeId: "node", groupId: "g" }; } },
    onGroupAction: action => events.push(action), onEntered: target => events.push(target) };
  const render = () => { cursor = 0; return visit(Screen(props)); };
  const get = label => render().find(p => p.accessibilityLabel === label || p.label === label);
  return { render, get, events, personal };
}

for (const landscape of [false, true]) {
  test(`creation ${landscape ? "landscape" : "portrait"} preserves identity, multiline prompt and settings-only retry`, async () => {
    const { get, render, events } = form({ landscape, groups: { scope: 3, nodes: [], canJoinShared: true } });
    const radios = render().filter(p => p.accessibilityRole === "radio" && p.pressedScale);
    assert.equal(radios.length, 13 + 7);
    assert.deepEqual(radios.filter(p => p.accessibilityState.checked).map(p => p.accessibilityLabel), ["Cetus 鲸鱼娘", "无装饰"]);
    assert.equal(get("创建并开始聊天").disabled, true);
    get("Bot 名称").onChangeText("🐳".repeat(81));
    assert.equal(get("创建并开始聊天").disabled, true);
    get("Bot 名称").onChangeText("🐳".repeat(80));
    get("呆猫").onPress();
    get("短围巾").onPress();
    assert.equal(get("性格提示（可选）").multiline, true);
    const prompt = "第一行\n第二行";
    get("性格提示（可选）").onChangeText(prompt);
    get("群聊").onPress();
    get("个人 Bot").onPress();
    assert.equal(get("性格提示（可选）").value, prompt);
    const create = get("创建并开始聊天");
    assert.equal(create.disabled, false);
    create.onPress(); create.onPress();
    await tick();
    assert.deepEqual(events, [{ scope: 7, displayName: "🐳".repeat(80), avatar: "kit-t:teal", accessory: "scarf", instructions: prompt }, [7, "op"]]);
    assert.equal(get("Bot 名称").editable, false);
    assert.equal(get("呆猫").disabled, true);
    assert.equal(get("性格提示（可选）").editable, true);
    get("复制提示").onPress();
    get("重试保存性格提示").onPress();
    await tick();
    assert.deepEqual(events.slice(2), [prompt, [7, "op"]]);
    get("跳过并打开 Bot").onPress();
    const buttons = events.pop();
    assert.equal(buttons[0].style, "cancel");
    buttons[1].onPress();
    assert.deepEqual(events.slice(-2), [[7, "op", null], "bot"]);
  });
}

test("a blank prompt goes straight to the accepted Bot without a settings call", async () => {
  const { get, events } = form();
  get("Bot 名称").onChangeText("测试");
  get("性格提示（可选）").onChangeText("  \n");
  get("创建并开始聊天").onPress();
  await tick();
  assert.equal(events.length, 2);
  assert.equal(events[1], "bot");
});

test("a local-only failure reports the accepted Bot and only offers a decoration retry", async () => {
  const { get, render, events } = form({ retryAccessory: true });
  get("Bot 名称").onChangeText("测试");
  get("短围巾").onPress();
  get("创建并开始聊天").onPress();
  await tick();
  assert.equal(get("继续原请求"), undefined);
  assert.match(render().flatMap(p => p.children).join(""), /Bot 已创建。装饰未保存到手机.*名称与头像/);
  const retry = get("重试保存装饰");
  assert.equal(retry.disabled, false);
  retry.onPress();
  await tick();
  assert.deepEqual(events.slice(1), [[7, "op"], "bot"]);
});

test("group entry survives exhausted personal quota, enforces a same-node minimum and keeps full invite tokens", async () => {
  const groups = { scope: 3, nodes: [{ candidates: [1] }, { candidates: [2] }], canCreateShared: true, canJoinShared: true };
  const entry = form({ eligible: false, groups });
  assert.equal(entry.get("群聊").accessibilityState.selected, true);
  assert.equal(entry.get("新建个人群").disabled, true);
  entry.get("新建协作群").onPress();
  entry.get("输入邀请码加入").onPress();
  groups.nodes[0].candidates.push(3);
  entry.get("新建个人群").onPress();
  assert.deepEqual(entry.events, ["shared", "join", "personal"]);
  const { get, events } = form({ join: true, groups });
  const token = `bgi_${protocol.b64urlEncode(new Uint8Array(32).fill(11))}`;
  assert.ok(get("邀请码").maxLength >= token.length);
  get("邀请码").onChangeText(token.slice(0, 12));
  assert.equal(get("加入协作群").disabled, true);
  get("邀请码").onChangeText(token);
  get("加入协作群").onPress();
  await tick();
  assert.deepEqual(events, [{ action: "join", token }, { nodeId: "node", groupId: "g", shared: true }]);
  assert.equal(get("邀请码").value, "");
});

function navigator(route) {
  const surfaces = [], retired = [];
  const generation = { bootId: "test", connectionGeneration: 1, taskGeneration: 1 };
  const active = { nodeId: "n", botId: "b", context: { threadId: "t" } };
  const personal = { scope: 7 };
  const groups = { scope: 3, nodes: [{ candidates: [1, 2] }], canCreateShared: true, canJoinShared: true };
  const state = { routes: [{ name: "home" }, route], back() { state.routes = state.routes.slice(0, -1); }, deps: {
    botStore: { getSnapshot: () => ({ personal, active }), groups: { getSnapshot: () => groups }, coord: {
      subscribe: () => noop, getSnapshot: () => ({ ...active, threadId: "t", online: true, goals: [{ events: ["event"] }] }),
    } },
    notificationCenter: { setAppForeground: noop, setActiveSurface: value => surfaces.push(value.kind) },
    platformPush: { observeOpens: noop, observeBotOpens: noop, observeGroupOpens: noop, retireReadEvents: (_, __, events) => retired.push(...events) },
    platformAccount: { currentGeneration: () => ({ ...generation }), getAuthorizedSession: () => ({ loginSessionId: "login" }) },
  } };
  const api = { getState: () => state, setState: patch => Object.assign(state, patch) };
  const { AppNavigator } = load("screens/AppNavigator", {
    react: { useEffect: fn => fn(), useLayoutEffect: fn => fn(), useRef: current => ({ current }), useCallback: fn => fn,
      useState: value => [value, noop], useSyncExternalStore: (_, read) => read() },
    "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" },
    "react-native": { View: "View", StyleSheet: { absoluteFill: {} }, AppState: { currentState: "active", addEventListener: noop },
      BackHandler: { addEventListener: (_, press) => { state.pressBack = press; } } },
    "AppStoreProvider.tsx": { useAppStoreApi: () => api, useAppStore: selector => selector(state) },
    "tokens.ts": { useCodexColors: () => codexColors("light") }, "useScreenInsets.ts": { useScreenInsets: () => ({ bottom: 0 }) },
    "platform-session-recovery.ts": { recoveryDraftText: () => "" }, "platform-transport.ts": { platformGenerationMatches },
    "bot-create-view.ts": view, "bot-dsh-view.ts": { openBotDshReceipt },
    "platform-computers.ts": { emptyComputers: () => ({}), computerPresentation: () => ({ title: "Mac" }) },
  });
  return { state, personal, groups, generation, surfaces, retired, render: () => visit(AppNavigator()).find(p => p.onShowChat || p.onAccepted) };
}

test("V3 打开工作台回执时覆盖原私聊，系统返回还原原路由和任务列表", async () => {
  const route = { name: "bot_chat", nodeId: "n", botId: "b", personalScope: 7 };
  const h = navigator(route);
  const list = { name: "task_list", initialBucket: "running" };
  h.state.routes.splice(1, 0, list);
  h.state.navigate = next => { h.state.routes = [...h.state.routes, next]; };
  const selected = { active: null, sessionId: null };
  h.state.deps.botStore.isCurrentDshConnection = () => true;
  h.state.deps.platformOverlay = { getApprovedRegistration: () => ({ registrationId: "reg" }), getReadyRegistrationId: () => "reg" };
  h.state.deps.platformBusiness = { getSnapshot: () => selected, closeSelection: () => { selected.sessionId = null; },
    openHostSession: async ({ hostId, registrationId, sessionId }) => {
      Object.assign(selected, { active: { hostId, registrationId, bindingId: "bound" }, sessionId });
      return { ok: true };
    } };
  const bot = h.render();
  assert.equal(bot.covered, false);
  bot.onOpenDshReceipt({ hostId: "h", hostName: "Mac", sessionId: "s" });
  await tick();
  assert.equal(h.state.routes.at(-2), route);
  assert.equal(h.render().covered, true);
  assert.equal(h.surfaces.at(-1), "dsh");
  assert.equal(h.state.pressBack(), true);
  assert.equal(selected.sessionId, null);
  assert.equal(h.state.routes.at(-1), route);
  assert.equal(h.render().covered, false);
  assert.equal(h.state.pressBack(), true);
  assert.equal(h.state.routes.at(-1), list);
});

test("home settings preserve unread events until the exact active route switches to chat", () => {
  const route = { name: "bot_chat", nodeId: "n", botId: "b", personalScope: 7, initialSettings: true };
  const h = navigator(route);
  const settings = h.render();
  assert.equal(settings.initialSettings, true);
  assert.deepEqual(h.surfaces, ["other"]);
  assert.deepEqual(h.retired, []);
  assert.equal(h.state.pressBack(), true);
  h.render();
  assert.deepEqual(h.surfaces, ["other", "home"]);
  assert.deepEqual(h.retired, []);
  h.state.routes.push({ ...route });
  settings.onShowChat();
  assert.equal(h.state.routes.at(-1).initialSettings, true, "late callbacks cannot change a fresh route to the same Bot");
  const next = h.render();
  h.personal.scope++;
  next.onShowChat();
  assert.equal(h.state.routes.at(-1).initialSettings, true);
  h.personal.scope--;
  next.onShowChat();
  assert.equal(h.render().initialSettings, false);
  assert.equal(h.surfaces.at(-1), "bot");
  assert.deepEqual(h.retired, ["event"]);
});

test("late create callbacks cannot replace the current page and group routes recheck eligibility", () => {
  const route = { name: "bot_create", personalScope: 7, groupScope: 3 };
  const h = navigator(route);
  const first = h.render();
  h.generation.connectionGeneration++;
  first.onAccepted({ nodeId: "n", botId: "b" });
  assert.equal(first.isCurrent(), false);
  assert.equal(h.state.routes.at(-1), route);
  const second = h.render();
  h.groups.canCreateShared = false;
  h.groups.nodes[0].candidates.pop();
  second.onGroupAction("shared");
  second.onGroupAction("personal");
  assert.equal(h.state.routes.at(-1), route);
  second.onGroupAction("join");
  second.onAccepted({ nodeId: "n", botId: "b" });
  assert.deepEqual(h.state.routes, [{ name: "home" }, { name: "bot_group_join", groupScope: 3 }]);
});
