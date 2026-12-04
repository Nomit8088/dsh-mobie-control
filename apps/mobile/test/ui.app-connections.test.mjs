import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import ts from "typescript";
import { BOT_CAP_GOOGLE_CONNECTION } from "@dsh-mobile/protocol";

const source = new URL("../src/", import.meta.url);
const root = new URL("screens/AppConnectionsScreen.tsx", source).href;
const modules = new Set([
  root, new URL("screens/AppConnectionManagement.tsx", source).href,
  new URL("screens/BotGoogleConnectionScreen.tsx", source).href,
  new URL("screens/BotOfficeCliConnectionScreen.tsx", source).href,
  new URL("screens/useAppConnections.ts", source).href, new URL("ui/codex/usePlatformAction.ts", source).href,
]);
const mocks = {
  react: ["useState", "useEffect", "useRef", "useCallback", "useSyncExternalStore"].map(name =>
    `export const ${name} = (...args) => globalThis.connectionTest.${name}(...args);`).join("\n"),
  "react/jsx-runtime": `export const Fragment = Symbol(); export const jsx = (type, props, key) => ({ type, props, key }); export const jsxs = jsx;`,
  "react-native": `export const Modal = 'Modal', Text = 'Text', ScrollView = 'ScrollView', Image = 'Image';
    export const Linking = { openURL: url => globalThis.connectionTest.openUrl(url) };
    export const Alert = { alert: (...args) => globalThis.connectionTest.alert(...args) };
    export const AppState = { get currentState() { return globalThis.connectionTest.appState; },
      addEventListener: (_, fn) => globalThis.connectionTest.listen(fn) };
    export const Keyboard = { dismiss: () => {} };`,
  "AppStoreProvider.tsx": "export const useAppStore = selector => selector(globalThis.connectionTest.store);",
  "KeyboardViewport.tsx": "export const KeyboardViewport = 'KeyboardViewport';",
  "SearchField.tsx": "export const SearchField = 'SearchField';",
  "Sheet.tsx": "export const SheetRow = 'SheetRow';",
  "icons.tsx": ["ChatBubbleIcon", "ClockIcon", "CodeBracketsIcon", "FileIcon", "GlobeIcon", "MailIcon", "SearchIcon"]
    .map(name => `export const ${name} = '${name}';`).join("\n"),
  "ManagementPage.tsx": ["ManagementGroup", "ManagementHero", "ManagementPage", "ManagementRow", "ManagementTile"]
    .map(name => `export const ${name} = '${name}';`).join("\n"),
  "Primitives.tsx": `export const ActionButton = 'ActionButton', Card = 'Card', Hint = 'Hint', Pill = 'Pill'; export const text = () => ({});`,
  "tokens.ts": `export const metrics = { space:{ sm:8 } }; export const useCodexColors = () => ({}); export const useCodexFonts = () => ({});`,
  "Controls.tsx": "export const CodexSwitch = 'CodexSwitch';",
};
const hooks = registerHooks({
  resolve(specifier, context, next) {
    const name = specifier.includes(".ts") ? specifier.split("/").at(-1) : specifier;
    if (modules.has(context.parentURL) && Object.hasOwn(mocks, name)) {
      return { url: `connector-test:${name}`, shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (modules.has(url)) {
      const { outputText } = ts.transpileModule(readFileSync(new URL(url), "utf8"), {
        compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      });
      return { format: "module", source: outputText, shortCircuit: true };
    }
    if (url.startsWith("connector-test:")) return { format: "module", source: mocks[url.slice(15)], shortCircuit: true };
    return next(url, context);
  },
});
const { AppConnectionsModal, BotConnectorSettingsRows } = await import(root);
hooks.deregister();

const tick = () => new Promise(resolve => setImmediate(resolve));
const initial = { action: "list", enabledConnectors: ["github"], connections: [], bots: [] };
const connector = { connectionId: "connection", connectorId: "github", label: "alice", revision: 1, state: "connected", grants: [] };
const research = { nodeId: "node1", botId: "research", displayName: "研究 Bot" };
const support = { nodeId: "node2", botId: "research", displayName: "支持 Bot" };
const googleUrl = "https://accounts.google.com/o/oauth2/v2/auth?state=demo";
const googleAuth = (overrides = {}) => ({
  leaseId: "lease1", registrationId: "registration", authEpoch: { account: 1, node: 1, registration: 1, botGrant: 1 },
  negotiatedCaps: [BOT_CAP_GOOGLE_CONNECTION], googleConnection: true, ...overrides,
});
const ok = value => ({ ok: true, value });
const unchanged = (left, right) => left && right && left.length === right.length && left.every((value, i) => Object.is(value, right[i]));

function fixture() {
  let registration = { registrationId: "registration", epoch: 1 };
  let session = { platformOrigin: "https://cetus.example", platformId: "platform", accountId: "alice", loginSessionId: "alice-login",
    deviceId: "device", deviceKeyFingerprint: "key" };
  let current, cursor, tree, closed = false, alert, settingsTarget, settingsOpen = false, active = null;
  const listeners = new Set(), fibers = new Map(), effects = [], requests = [], googleRequests = [], urls = [];
  const noSubscription = () => () => {};
  let handle = () => ok(initial), open = () => Promise.resolve();
  let handleGoogle = () => Promise.resolve({ action: "view", connection: null });
  const client = { getAuthorizedSession: () => session, subscribeSession: noSubscription, subscribeAccountProfile: noSubscription,
    getAccountProfile: () => session && { accountId: session.accountId, displayName: session.accountId },
    appConnectionRequest: async (registrationId, input, options) => {
      requests.push({ registrationId, input, options });
      return handle(input);
    },
  };
  const botStore = {
    getSnapshot: () => ({ active }), subscribe: noSubscription,
    isCurrentGoogleConnection: context => context === active?.context && active.connectionState === "connected",
    googleConnection: async (context, input, signal) => {
      googleRequests.push({ context, input, signal });
      return handleGoogle(input);
    },
  };
  const runtime = {
    store: { deps: { botStore, platformOverlay: { getApprovedRegistration: () => registration, subscribeApprovedRegistration: noSubscription } } },
    appState: "active",
    listen(fn) { listeners.add(fn); return { remove: () => listeners.delete(fn) }; },
    openUrl(url) { urls.push(url); return open(); },
    alert(title, message, choices) { alert = { title, message, choices }; },
    useState(initialValue) {
      const fiber = current, index = cursor++;
      if (!(index in fiber)) fiber[index] = typeof initialValue === "function" ? initialValue() : initialValue;
      return [fiber[index], next => { fiber[index] = typeof next === "function" ? next(fiber[index]) : next; }];
    },
    useRef(initialValue) { const index = cursor++; return current[index] ??= { current: initialValue }; },
    useSyncExternalStore(_subscribe, snapshot) { return snapshot(); },
    useCallback(fn, deps) {
      const index = cursor++;
      if (!unchanged(current[index]?.deps, deps)) current[index] = { fn, deps };
      return current[index].fn;
    },
    useEffect(fn, deps) {
      const index = cursor++, previous = current[index];
      if (unchanged(previous?.deps, deps)) return;
      const entry = current[index] = { deps };
      effects.push(() => { previous?.cleanup?.(); entry.cleanup = fn(); });
    },
  };
  const props = { client, onClose: () => {
    if (settingsTarget) settingsOpen = true;
    else closed = true;
  } };
  const openConnector = route => {
    props.target = settingsTarget;
    props.initialConnectorId = route.initialConnectorId;
    settingsOpen = false;
  };
  function render(node, path, seen) {
    if (Array.isArray(node)) return node.map((child, index) => render(child, `${path}.${index}`, seen));
    if (!node || typeof node !== "object") return node;
    const { type, props: values, key } = node;
    if (typeof type === "symbol") return render(values.children, path, seen);
    if (typeof type === "function") {
      const name = `${path}:${type.name}:${key ?? ""}`;
      seen.add(name);
      if (!fibers.has(name)) fibers.set(name, []);
      const before = current, previousCursor = cursor;
      current = fibers.get(name);
      cursor = 0;
      const child = type(values);
      current = before;
      cursor = previousCursor;
      return render(child, name, seen);
    }
    return { type, props: values, children: ["trailing", "footer", "value", "children"].map(field => render(values[field], `${path}.${field}`, seen)) };
  }
  function repaint() {
    globalThis.connectionTest = runtime;
    const seen = new Set();
    const rootNode = settingsOpen
      ? { type: BotConnectorSettingsRows, props: { onOpen: openConnector } }
      : { type: AppConnectionsModal, props };
    tree = closed ? null : render(rootNode, "root", seen);
    for (const [name, slots] of fibers) if (!seen.has(name)) {
      for (const slot of slots) slot?.cleanup?.();
      fibers.delete(name);
    }
    for (const effect of effects.splice(0)) effect();
  }
  async function flush() { for (let i = 0; i < 4; i++) { repaint(); await tick(); } }
  function nodes(value = tree) {
    if (Array.isArray(value)) return value.flatMap(node => nodes(node ?? null));
    return value && typeof value === "object" ? [value, ...nodes(value.children ?? null)] : [];
  }
  function text(node = tree) {
    if (Array.isArray(node)) return node.map(item => text(item ?? null)).join(" ");
    return typeof node === "string" ? node : node?.children ? text(node.children) : "";
  }
  function lookup(label) {
    return nodes().find(node => node.props.label === label || node.props.accessibilityLabel === label || node.props.title === label)?.props;
  }
  function get(label) {
    const result = lookup(label);
    assert.ok(result, `Missing ${label} in ${text()}`);
    return result;
  }
  async function press(label) { const node = get(label); assert.ok(!node.disabled); node.onPress(); await flush(); }
  async function confirm() { alert.choices.at(-1).onPress(); alert = null; await flush(); }
  async function back() { nodes().find(node => node.type === "ManagementPage").props.onBack(); await flush(); }
  function appState(value) { runtime.appState = value; for (const callback of listeners) callback(value); }
  return { requests, googleRequests, urls, get, lookup, text, press, confirm, back, appState, flush,
    getAlert: () => alert,
    openSettings: target => { settingsTarget = target; settingsOpen = true; },
    setHandler: value => { handle = value; }, setOpen: value => { open = value; },
    setRegistration: value => { registration = value; }, setSession: value => { session = value; },
    setGoogleHandler: value => { handleGoogle = value; },
    setGoogleBot: (target, context = googleAuth()) => { active = target ? { ...target, context, connectionState: "connected" } : null; },
    dispose: () => { closed = true; repaint(); delete globalThis.connectionTest; },
    actions: () => requests.map(record => record.input.action),
  };
}

test("connector catalog retains legacy rows and a failed refresh clears the previous connection count", async () => {
  const f = fixture();
  try {
    f.setHandler(() => ok(null));
    await f.flush();
    assert.ok(f.get("已连接"));
    assert.ok(f.get("GitHub"));
    assert.ok(f.get("Hacker News"));
    assert.equal(f.lookup("Google"), undefined);
    assert.equal(f.lookup("Gmail"), undefined);
    await f.press("已连接");
    assert.match(f.text(), /当前平台版本暂不支持/);
    f.setHandler(() => ok({ ...initial, connections: [connector] }));
    await f.press("刷新");
    await f.back();
    assert.ok(f.get("已连接 1 个"));
    await f.press("已连接 1 个");
    f.setHandler(() => ({ ok: false, error: "network", recoverable: true }));
    await f.press("刷新");
    assert.match(f.text(), /读取应用连接未完成/);
    await f.back();
    assert.ok(f.get("已连接"));
    assert.ok(!f.text().includes("已连接 0 个"));
    assert.ok(!f.text().includes("已连接 1 个"));
  } finally { f.dispose(); }
});

test("returning before the browser result keeps the attempt and the same login can check it again", async () => {
  const f = fixture();
  const opening = Promise.withResolvers();
  try {
    let state = "pending", directory = initial;
    f.setOpen(() => opening.promise);
    f.setHandler(({ action, attemptId }) => {
      if (action === "start") return ok({ action, attemptId: "attempt", authorizationUrl: "https://github.com/login/oauth/authorize?state=demo" });
      if (action === "status") { assert.equal(attemptId, "attempt"); return ok({ action, state, connectionId: state === "connected" ? connector.connectionId : null }); }
      if (action === "disconnect") return ok({ action, connectionId: connector.connectionId });
      return ok(directory);
    });
    await f.flush();
    await f.press("GitHub");
    await f.press("连接 GitHub");
    assert.deepEqual(f.urls, ["https://github.com/login/oauth/authorize?state=demo"]);
    f.appState("background");
    f.appState("active");
    await f.flush();
    assert.deepEqual(f.actions(), ["list", "start"]);
    opening.resolve();
    await f.flush();
    assert.deepEqual(f.actions(), ["list", "start", "status"]);
    assert.match(f.text(), /尚未完成授权/);
    state = "connected";
    directory = { ...initial, connections: [connector] };
    await f.press("检查授权结果");
    assert.deepEqual(f.actions(), ["list", "start", "status", "status", "list"]);
    assert.match(f.text(), /GitHub 授权已完成/);
    assert.match(f.text(), /在 Bot 设置中打开 GitHub/);
    assert.equal(f.lookup("保存仓库授权"), undefined);
    await f.press("断开 GitHub 账号");
    await f.confirm();
    assert.equal(f.actions().at(-1), "disconnect");
    await f.back();
    assert.ok(f.get("已连接 0 个"));
  } finally { opening.resolve(); f.dispose(); }
});

test("Bot settings opens GitHub directly and keeps grants scoped to that Bot", async () => {
  const f = fixture();
  try {
    f.openSettings(support);
    const otherGrant = { nodeId: research.nodeId, botId: research.botId, resourceIds: ["2:20"] };
    let connection = { ...connector, grants: [otherGrant] }, resources = [];
    let installation = null;
    f.setHandler(input => {
      const { action } = input;
      switch (action) {
        case "list": return ok({ ...initial, connections: [connection], bots: [research, support] });
        case "installation":
          assert.equal(input.connectorId, "github");
          return ok(installation);
        case "resources": return ok({ action, connectionId: connection.connectionId, revision: connection.revision, resources });
        case "grant":
          assert.equal(input.revision, connection.revision);
          assert.equal(input.nodeId, support.nodeId);
          assert.equal(input.botId, support.botId);
          connection = { ...connection, revision: connection.revision + 1, grants: input.resourceIds.length
            ? [otherGrant, { nodeId: input.nodeId, botId: input.botId, resourceIds: input.resourceIds }] : [otherGrant] };
          return ok({ action, connection });
        default: assert.fail(`Unexpected ${action} request`);
      }
    });
    await f.flush();
    await f.press("GitHub");
    assert.match(f.text(), /支持 Bot/);
    assert.equal(f.lookup("断开 GitHub 账号"), undefined);
    assert.match(f.text(), /在目标账号或组织安装/);
    await f.press("打开 GitHub 安装页面");
    assert.deepEqual(f.urls, ["https://github.com/settings/installations"]);
    installation = { action: "installation", installationUrl: "https://github.com.evil.example/apps/cetus-demo/installations/new" };
    await f.press("打开 GitHub 安装页面");
    assert.equal(f.urls.length, 1);
    assert.match(f.text(), /安装链接无效/);
    installation = { action: "installation", installationUrl: "https://github.com/apps/cetus-demo/installations/new" };
    await f.press("打开 GitHub 安装页面");
    assert.equal(f.urls.at(-1), installation.installationUrl);
    resources = [{ id: "1:10", label: "team/private" }];
    f.appState("background");
    f.appState("active");
    await f.flush();
    f.get("授权 team/private").onValueChange(true);
    await f.flush();
    await f.press("保存仓库授权");
    assert.deepEqual(connection.grants[1].resourceIds, ["1:10"]);
    await f.back();
    await f.press("更多连接器");
    assert.equal(f.get("GitHub").value, "已授权 1 个仓库");
    assert.equal(f.lookup("Gmail"), undefined);
    await f.press("Google");
    assert.match(f.text(), /请连接此 Bot 后管理 Google/);
    assert.equal(f.googleRequests.length, 0);
    await f.back();
    await f.press("GitHub");
    await f.press("撤销此 Bot 的访问");
    await f.confirm();
    assert.deepEqual(connection.grants, [otherGrant]);
    await f.back();
    assert.equal(f.get("GitHub").value, "未授权此 Bot");
  } finally { f.dispose(); }
});

test("a Bot context only edits the matching node and a cross-origin authorization never opens", async () => {
  const f = fixture();
  try {
    f.openSettings(support);
    let connection = { ...connector }, enabled = true;
    f.setHandler(input => {
      if (input.action === "list") return ok({ ...initial, enabledConnectors: enabled ? ["github"] : [],
        bots: [research, support], connections: connection ? [connection] : [] });
      if (input.action === "resources") return ok({ action: "resources", connectionId: connector.connectionId, revision: 1,
        resources: [{ id: "1:10", label: "team/private" }] });
      assert.equal(input.action, "start");
      return ok({ action: "start", attemptId: "attempt", authorizationUrl: "https://github.com.evil.example/login/oauth/authorize" });
    });
    await f.flush();
    await f.press("GitHub");
    assert.match(f.text(), /支持 Bot/);
    assert.ok(!f.text().includes("选择 Bot"));
    assert.ok(!f.text().includes("研究 Bot"));
    assert.ok(f.get("授权 team/private"));
    connection = null;
    enabled = false;
    await f.press("刷新");
    assert.equal(f.get("连接 GitHub").disabled, true);
    assert.match(f.text(), /此平台尚未启用 GitHub/);
    enabled = true;
    await f.press("刷新");
    await f.press("连接 GitHub");
    assert.deepEqual(f.urls, []);
    assert.match(f.text(), /授权链接无效/);
  } finally { f.dispose(); }
});

test("registration refresh and account switch discard previous page data and late browser URLs", async () => {
  const f = fixture();
  const pending = Promise.withResolvers();
  try {
    f.setHandler(({ action }) => action === "start" ? pending.promise : ok(initial));
    await f.flush();
    assert.equal(f.requests[0].registrationId, "registration");
    await f.press("GitHub");
    await f.press("连接 GitHub");
    f.setRegistration({ registrationId: "registration", epoch: 2 });
    await f.flush();
    assert.equal(f.requests[1].options.registrationIsCurrent(), false);
    assert.equal(f.requests[2].options.registrationIsCurrent(), true);
    assert.equal(f.requests[2].registrationId, "registration");
    pending.resolve(ok({ action: "start", attemptId: "attempt", authorizationUrl: "https://github.com/login/oauth/authorize" }));
    await f.flush();
    assert.deepEqual(f.urls, []);
    assert.ok(f.get("已连接 0 个"));
    f.setSession(null);
    await f.flush();
    assert.equal(f.text(), "");
    assert.equal(f.requests[2].options.registrationIsCurrent(), false);
  } finally { pending.resolve(); f.dispose(); }
});

test("Google OAuth accepts partial consent and keeps per-Bot grants separate from node-account disconnect", async () => {
  const f = fixture();
  try {
    f.openSettings(support);
    f.setGoogleBot(support);
    const attemptId = "attempt_1";
    let connection = null, state = "pending";
    f.setGoogleHandler(input => {
      const { action } = input;
      switch (action) {
        case "view": return { action, connection };
        case "start": return { action, attemptId, authorizationUrl: googleUrl, expiresAt: Date.now() + 60_000 };
        case "status": assert.equal(input.attemptId, attemptId); return { action, state };
        case "grant":
          assert.equal(input.revision, connection.revision);
          connection = { ...connection, revision: input.revision + 1, grantedServices: input.services };
          return { action, connection };
        case "disconnect":
          assert.equal(input.revision, connection.revision);
          connection = null;
          return { action, connection };
        default: assert.fail(`Unexpected Google action ${action}`);
      }
    });
    await f.flush();
    await f.press("Google");
    assert.equal(f.get("当前 Bot").value, "支持 Bot");
    assert.equal(f.get("连接 Google").disabled, true);
    assert.match(f.get("Gmail").subtitle, /整个邮箱/);
    assert.match(f.get("Google Calendar").subtitle, /主日历/);
    assert.match(f.get("Google Drive").subtitle, /账号可访问.*文档和纯文本/);
    f.get("请求 Google 授权 Gmail").onValueChange(true);
    f.get("请求 Google 授权 Google Drive").onValueChange(true);
    await f.flush();
    await f.press("连接 Google");
    assert.deepEqual(f.urls, [googleUrl]);
    assert.deepEqual(f.googleRequests.at(-1).input, { action: "start", services: ["gmail", "drive"] });
    f.appState("background");
    f.appState("active");
    await f.flush();
    assert.match(f.text(), /尚未完成授权/);
    state = "connected";
    connection = { email: "alice@example.com", revision: 1, state: "connected", services: ["gmail"], grantedServices: [] };
    await f.press("检查授权结果");
    assert.match(f.text(), /只批准了部分服务/);
    assert.equal(f.get("alice@example.com").value, "已连接");
    assert.equal(f.lookup("允许此 Bot 访问 Google Drive"), undefined);
    assert.equal(f.get("允许此 Bot 访问 Gmail").value, false);
    assert.equal(f.get("保存此 Bot 的访问权限").disabled, true);
    f.get("允许此 Bot 访问 Gmail").onValueChange(true);
    await f.flush();
    await f.press("保存此 Bot 的访问权限");
    assert.deepEqual(f.googleRequests.at(-1).input, { action: "grant", revision: 1, services: ["gmail"] });
    await f.press("撤销此 Bot 的访问");
    assert.match(f.getAlert().message, /其他 Bot 的授权继续有效/);
    await f.confirm();
    assert.deepEqual(f.googleRequests.at(-1).input, { action: "grant", revision: 2, services: [] });
    assert.equal(f.get("alice@example.com").value, "已连接");
    await f.press("断开 Google 账号");
    assert.match(f.getAlert().message, /当前 Cetus 账号在此节点上的所有 Bot/);
    assert.equal(f.googleRequests.at(-1).input.action, "grant");
    await f.confirm();
    assert.deepEqual(f.googleRequests.at(-1).input, { action: "disconnect", revision: 3 });
    assert.ok(f.get("未连接"));
    assert.deepEqual(f.requests, [], "The Google page never calls Gateway's connector API");
  } finally { f.dispose(); }
});

test("Google requests existing scopes alongside additions and checks or cancels attempts across same-scope socket replacement", async () => {
  const f = fixture();
  try {
    f.openSettings(support);
    f.setGoogleBot(support);
    const connection = { email: "alice@example.com", revision: 1, state: "connected", services: ["gmail"], grantedServices: [] };
    f.setGoogleHandler(({ action }) => action === "view" ? { action, connection }
      : action === "start" ? { action, attemptId: "attempt_2", authorizationUrl: googleUrl, expiresAt: Date.now() + 60_000 }
      : { action, state: action === "status" ? "pending" : "cancelled" });
    await f.flush();
    await f.press("Google");
    f.get("请求 Google 授权 Google Calendar").onValueChange(true);
    await f.flush();
    await f.press("添加 Google 服务");
    assert.deepEqual(f.googleRequests.at(-1).input, { action: "start", services: ["gmail", "calendar"] });
    f.setGoogleBot(null);
    await f.flush();
    assert.match(f.text(), /请连接此 Bot/);
    f.setGoogleBot(support, googleAuth({ leaseId: "lease2" }));
    await f.flush();
    assert.deepEqual(f.googleRequests.at(-1).input, { action: "status", attemptId: "attempt_2" });
    assert.equal(f.googleRequests.at(-1).context.leaseId, "lease2");
    await f.press("取消本次授权");
    assert.deepEqual(f.googleRequests.at(-2).input, { action: "cancel", attemptId: "attempt_2" });
    assert.match(f.text(), /已取消本次 Google 授权/);
    assert.equal(f.get("alice@example.com").value, "已连接");
  } finally { f.dispose(); }
});

test("Google only uses the selected Bot and discards claims from old grants, registrations, and browser responses", async () => {
  const f = fixture();
  const pending = Promise.withResolvers();
  try {
    f.openSettings(support);
    f.setGoogleBot(research);
    await f.flush();
    await f.press("Google");
    assert.match(f.text(), /请连接此 Bot/);
    f.setGoogleBot(support, googleAuth({ googleConnection: undefined }));
    await f.flush();
    assert.match(f.text(), /尚未配置 Google 或需要升级/);
    assert.deepEqual(f.googleRequests, []);
    f.setGoogleBot(support);
    f.setGoogleHandler(({ action }) => action === "view" ? { action, connection: null } :
      { action, attemptId: "attempt_3", authorizationUrl: "https://accounts.google.com.evil.test/o/oauth2/v2/auth?state=demo" });
    await f.flush();
    f.get("请求 Google 授权 Gmail").onValueChange(true);
    await f.flush();
    await f.press("连接 Google");
    assert.match(f.text(), /授权链接无效/);
    assert.deepEqual(f.urls, []);
    f.setGoogleHandler(({ action }) => action === "view" ? { action, connection: null } :
      { action, attemptId: "attempt_3", authorizationUrl: googleUrl });
    await f.press("连接 Google");
    assert.deepEqual(f.urls, [googleUrl]);
    f.setGoogleBot(support, googleAuth({ leaseId: "lease2", authEpoch: { account: 1, node: 1, registration: 1, botGrant: 2 } }));
    await f.flush();
    assert.equal(f.googleRequests.at(-1).input.action, "view");
    assert.equal(f.lookup("取消本次授权"), undefined);
    f.setGoogleHandler(({ action }) => action === "view" ? { action, connection: null } : pending.promise);
    f.get("请求 Google 授权 Gmail").onValueChange(true);
    await f.flush();
    await f.press("连接 Google");
    const inFlight = f.googleRequests.at(-1);
    f.setRegistration({ registrationId: "registration", epoch: 2 });
    f.setGoogleBot(support, googleAuth({ leaseId: "lease3", authEpoch: { account: 1, node: 1, registration: 2, botGrant: 2 } }));
    await f.flush();
    assert.equal(inFlight.signal.aborted, true);
    pending.resolve({ action: "start", attemptId: "attempt_4", authorizationUrl: googleUrl });
    await f.flush();
    assert.deepEqual(f.urls, [googleUrl]);
    assert.equal(f.lookup("取消本次授权"), undefined);
  } finally { pending.resolve(); f.dispose(); }
});

test("a stale Google disconnect confirmation cannot dispatch after closing the page", async () => {
  const f = fixture();
  try {
    f.openSettings(support);
    f.setGoogleBot(support);
    f.setGoogleHandler(({ action }) => ({ action, connection: {
      email: "alice@example.com", revision: 1, state: "reauthorize", services: ["gmail"], grantedServices: ["gmail"],
    } }));
    await f.flush();
    await f.press("Google");
    assert.equal(f.get("alice@example.com").value, "需重新授权");
    assert.equal(f.get("允许此 Bot 访问 Gmail").disabled, true);
    await f.press("断开 Google 账号");
    await f.back();
    await f.confirm();
    assert.deepEqual(f.googleRequests.map(record => record.input.action), ["view"]);
  } finally { f.dispose(); }
});
