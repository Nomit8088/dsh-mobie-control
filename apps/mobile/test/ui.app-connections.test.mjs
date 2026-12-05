import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import ts from "typescript";
import {
  BOT_CAP_CLI_CONNECTORS,
  BOT_CAP_GOOGLE_CONNECTION,
  BOT_CAP_MCP_CONNECTIONS,
} from "@dsh-mobile/protocol";

const source = new URL("../src/", import.meta.url);
const root = new URL("screens/AppConnectionsScreen.tsx", source).href;
const modules = new Set([
  root,
  new URL("screens/bot-connector-types.ts", source).href,
  new URL("screens/BotCliConnectionScreen.tsx", source).href,
  new URL("screens/BotGoogleConnectionScreen.tsx", source).href,
  new URL("screens/BotMcpConnectionScreen.tsx", source).href,
  new URL("ui/codex/usePlatformAction.ts", source).href,
]);

const mocks = {
  react: ["useState", "useEffect", "useRef", "useCallback", "useMemo", "useSyncExternalStore"].map(name =>
    `export const ${name} = (...args) => globalThis.connectionTest.${name}(...args);`).join("\n"),
  "react/jsx-runtime": `export const Fragment = Symbol(); export const jsx = (type, props, key) => ({ type, props, key }); export const jsxs = jsx;`,
  "react-native": `export const Modal = 'Modal', Text = 'Text', TextInput = 'TextInput', View = 'View', ScrollView = 'ScrollView', Image = 'Image';
    export const Linking = { openURL: url => globalThis.connectionTest.openUrl(url) };
    export const Alert = { alert: (...args) => globalThis.connectionTest.alert(...args) };
    export const AppState = { get currentState() { return globalThis.connectionTest.appState; },
      addEventListener: (_, fn) => globalThis.connectionTest.listen(fn) };
    export const Keyboard = { dismiss: () => {} };`,
  "AppStoreProvider.tsx": "export const useAppStore = selector => selector(globalThis.connectionTest.store);",
  "KeyboardViewport.tsx": "export const KeyboardViewport = 'KeyboardViewport';",
  "SearchField.tsx": "export const SearchField = 'SearchField';",
  "Sheet.tsx": "export const SheetRow = 'SheetRow';",
  "icons.tsx": ["ChatBubbleIcon", "ClockIcon", "CodeBracketsIcon", "ConnectorsIcon", "FileIcon", "GlobeIcon", "MailIcon", "SearchIcon"]
    .map(name => `export const ${name} = '${name}';`).join("\n"),
  "ManagementPage.tsx": ["ManagementGroup", "ManagementHero", "ManagementPage", "ManagementRow", "ManagementTile"]
    .map(name => `export const ${name} = '${name}';`).join("\n"),
  "Primitives.tsx": `export const ActionButton = 'ActionButton', Card = 'Card', Hint = 'Hint', Pill = 'Pill'; export const text = () => ({});`,
  "tokens.ts": `export const metrics = { space:{ xs:4, sm:8, md:12 }, radius:{ card:12 } }; export const useCodexColors = () => ({}); export const useCodexFonts = () => ({ body:15, small:13, tiny:11, header:17 });`,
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
const research = { nodeId: "node1", botId: "research", displayName: "研究 Bot" };
const support = { nodeId: "node2", botId: "support", displayName: "支持 Bot" };
const googleUrl = "https://accounts.google.com/o/oauth2/v2/auth?state=demo";
const mcpOauthUrl = "https://auth.notes.example/authorize?state=demo";
const sampleQr = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 1)]).toString("base64");

const fullContext = (overrides = {}) => ({
  leaseId: "lease1",
  registrationId: "registration",
  authEpoch: { account: 1, node: 1, registration: 1, botGrant: 1 },
  negotiatedCaps: [BOT_CAP_CLI_CONNECTORS, BOT_CAP_GOOGLE_CONNECTION, BOT_CAP_MCP_CONNECTIONS],
  cliConnectors: { github: true, feishu: true, wecom: true },
  googleConnection: true,
  mcpConnections: { enabled: true, oauthEnabled: true, maxServers: 16 },
  ...overrides,
});

const unchanged = (left, right) => left && right && left.length === right.length && left.every((value, i) => Object.is(value, right[i]));

function fixture() {
  let registration = { registrationId: "registration", epoch: 1 };
  let session = {
    platformOrigin: "https://cetus.example",
    platformId: "platform",
    accountId: "alice",
    loginSessionId: "alice-login",
    deviceId: "device",
    deviceKeyFingerprint: "key",
  };
  let current, cursor, tree, closed = false, alert, settingsTarget, settingsOpen = false;
  let active = null;
  let directoryBots = [];
  const listeners = new Set(), fibers = new Map(), effects = [];
  const cliRequests = [], googleRequests = [], mcpRequests = [], openedBots = [], urls = [], copied = [];
  const noSubscription = () => () => {};
  let open = () => Promise.resolve();
  let handleCli = ({ action }) => Promise.resolve(action === "list" ? { action, connections: [] } : { action: "view", connection: null });
  let handleGoogle = () => Promise.resolve({ action: "view", connection: null });
  let handleMcp = () => Promise.resolve({ action: "list", servers: [] });

  const client = {
    getAuthorizedSession: () => session,
    subscribeSession: noSubscription,
    subscribeAccountProfile: noSubscription,
    getAccountProfile: () => session && { accountId: session.accountId, displayName: session.accountId },
  };
  const botStore = {
    getSnapshot: () => ({
      active,
      bots: directoryBots.map(bot => ({ nodeId: bot.nodeId, bot: { botId: bot.botId, displayName: bot.displayName } })),
      personal: { directory: null },
    }),
    subscribe: noSubscription,
    openBot: async (nodeId, botId) => { openedBots.push({ nodeId, botId }); },
    isCurrentCliConnection: context => context === active?.context && active.connectionState === "connected"
      && context.cliConnectors !== undefined && context.negotiatedCaps.includes(BOT_CAP_CLI_CONNECTORS),
    cliConnection: async (context, input, signal) => {
      cliRequests.push({ context, input, signal });
      return handleCli(input);
    },
    isCurrentGoogleConnection: context => context === active?.context && active.connectionState === "connected"
      && context.googleConnection === true && context.negotiatedCaps.includes(BOT_CAP_GOOGLE_CONNECTION),
    googleConnection: async (context, input, signal) => {
      googleRequests.push({ context, input, signal });
      return handleGoogle(input);
    },
    isCurrentMcpConnection: context => context === active?.context && active.connectionState === "connected"
      && context.mcpConnections?.enabled === true && context.negotiatedCaps.includes(BOT_CAP_MCP_CONNECTIONS),
    mcpConnection: async (context, input, signal) => {
      mcpRequests.push({ context, input, signal });
      return handleMcp(input);
    },
  };
  const pluginClipboard = {
    copy: async text => { copied.push(text); },
    retire: () => {},
  };

  const runtime = {
    store: {
      deps: {
        botStore,
        pluginClipboard,
        platformOverlay: { getApprovedRegistration: () => registration, subscribeApprovedRegistration: noSubscription },
      },
    },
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
    useMemo(fn, deps) {
      const index = cursor++;
      if (!unchanged(current[index]?.deps, deps)) current[index] = { value: fn(), deps };
      return current[index].value;
    },
    useEffect(fn, deps) {
      const index = cursor++, previous = current[index];
      if (unchanged(previous?.deps, deps)) return;
      const entry = current[index] = { deps };
      effects.push(() => { previous?.cleanup?.(); entry.cleanup = fn(); });
    },
  };

  const props = {
    client,
    onClose: () => {
      if (settingsTarget) settingsOpen = true;
      else closed = true;
    },
  };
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
    return {
      type,
      props: values,
      children: ["trailing", "footer", "value", "children"].map(field => render(values[field], `${path}.${field}`, seen)),
    };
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
    assert.ok(result, `Missing "${label}" in:\n${text()}`);
    return result;
  }
  async function press(label) { const node = get(label); assert.ok(!node.disabled, `"${label}" is disabled`); node.onPress(); await flush(); }
  async function typeText(label, value) { const node = get(label); node.onChangeText(value); await flush(); }
  async function confirm() { alert.choices.at(-1).onPress(); alert = null; await flush(); }
  async function back() { nodes().find(node => node.type === "ManagementPage").props.onBack(); await flush(); }
  function appState(value) { runtime.appState = value; for (const callback of listeners) callback(value); }

  return {
    cliRequests, googleRequests, mcpRequests, openedBots, urls, copied,
    get, lookup, text, press, typeText, confirm, back, appState, flush,
    getAlert: () => alert,
    openSettings: target => { settingsTarget = target; settingsOpen = true; },
    setDirectoryBots: bots => { directoryBots = bots; },
    setActiveBot: (target, context = fullContext()) => { active = target ? { ...target, context, connectionState: "connected" } : null; },
    setCliHandler: fn => { handleCli = fn; },
    setGoogleHandler: fn => { handleGoogle = fn; },
    setMcpHandler: fn => { handleMcp = fn; },
    setOpen: fn => { open = fn; },
    setRegistration: value => { registration = value; },
    setSession: value => { session = value; },
    dispose: () => { closed = true; repaint(); delete globalThis.connectionTest; },
  };
}

test("unified connector hub connects to a ready Bot node with zero Gateway connector dependency", async () => {
  const f = fixture();
  try {
    // No remote Bots yet -> clear prompt
    await f.flush();
    assert.match(f.text(), /还没有可用的远程 Bot/);
    assert.doesNotMatch(f.text(), /此平台尚未启用 GitHub/);

    // Ready Bots appear -> automatically connects to the first ready Bot
    f.setDirectoryBots([research, support]);
    await f.flush();
    assert.deepEqual(f.openedBots, [{ nodeId: research.nodeId, botId: research.botId }]);

    // Once connected, hub displays live statuses for GitHub, Google, Feishu, WeCom, and Custom MCP
    f.setActiveBot(research);
    f.setCliHandler(({ action }) => {
      if (action === "list") {
        return {
          action: "list",
          connections: [{ connector: "github", label: "octocat", revision: 1, state: "connected", enabledForBot: true }],
        };
      }
      return { action: "view", connection: null };
    });
    f.setGoogleHandler(() => ({
      action: "view",
      connection: { email: "alice@example.com", revision: 1, state: "connected", services: ["gmail"], grantedServices: ["gmail"] },
    }));
    f.setMcpHandler(() => ({
      action: "list",
      servers: [{
        serverId: "mcp_0123456789abcdef012345",
        name: "Notes",
        url: "https://notes.mcp.example/mcp",
        authMode: "bearer",
        revision: 1,
        state: "ready",
        enabledForBot: true,
        toolCount: 3,
        toolNames: ["read_note", "write_note", "list_notes"],
      }],
    }));
    await f.flush();

    assert.equal(f.get("GitHub").value, "已连接");
    assert.equal(f.get("Google").value, "已连接");
    assert.equal(f.get("飞书").value, "未连接");
    assert.equal(f.get("企业微信").value, "未连接");
    assert.equal(f.get("管理自定义 MCP").value, "1 个服务");
    assert.equal(f.get("Notes").value, "已启用");
  } finally { f.dispose(); }
});

test("GitHub gh CLI screen supports device-code login, clipboard copy, PAT login, per-Bot toggle, and disconnect", async () => {
  const f = fixture();
  try {
    f.openSettings(support);
    f.setActiveBot(support);
    let connection = null;
    let attemptState = "pending";
    f.setCliHandler(input => {
      switch (input.action) {
        case "view": return { action: "view", connection };
        case "start":
          return {
            action: "start",
            attemptId: "att_gh_1",
            expiresAt: Date.now() + 60_000,
            challenge: { kind: "device_code", userCode: "ABCD-1234", verificationUrl: "https://github.com/login/device" },
          };
        case "status":
          return { action: "status", state: attemptState };
        case "token":
          assert.equal(input.token, "ghp_1234567890abcdef");
          connection = { connector: "github", label: "octocat", revision: 1, state: "connected", enabledForBot: true };
          return { action: "token", connection };
        case "toggle":
          assert.equal(input.revision, connection.revision);
          connection = { ...connection, revision: connection.revision + 1, enabledForBot: input.enabled };
          return { action: "toggle", connection };
        case "disconnect":
          assert.equal(input.revision, connection.revision);
          connection = null;
          return { action: "disconnect", connection: null };
        default: assert.fail(`unexpected cli action ${input.action}`);
      }
    });
    await f.flush();
    await f.press("GitHub");

    // Start device-code flow
    await f.press("连接 GitHub");
    assert.match(f.text(), /ABCD-1234/);
    await f.press("复制验证码并打开 GitHub");
    assert.deepEqual(f.copied, ["ABCD-1234"]);
    assert.deepEqual(f.urls, ["https://github.com/login/device"]);

    // Return from browser -> auto-checks status
    attemptState = "connected";
    connection = { connector: "github", label: "octocat", revision: 1, state: "connected", enabledForBot: true };
    f.appState("background");
    f.appState("active");
    await f.flush();

    assert.equal(f.get("octocat").value, "已连接");
    assert.equal(f.get("在此 Bot 中启用 GitHub").value, true);

    // Opt-out for this Bot
    f.get("在此 Bot 中启用 GitHub").onValueChange(false);
    await f.flush();
    assert.equal(f.get("在此 Bot 中启用 GitHub").value, false);

    // Disconnect account-level GitHub login
    await f.press("断开 GitHub 连接");
    assert.match(f.getAlert().message, /所有 Bot/);
    await f.confirm();
    assert.ok(f.get("未连接"));

    // PAT login flow
    await f.press("使用 Personal Access Token 连接");
    await f.typeText("GitHub Personal Access Token", "ghp_1234567890abcdef");
    await f.press("使用 Token 登录");
    assert.equal(f.get("octocat").value, "已连接");
    assert.equal(f.get("在此 Bot 中启用 GitHub").value, true);
  } finally { f.dispose(); }
});

test("Feishu and WeCom CLI screens handle verification URL and QR challenges safely", async () => {
  const f = fixture();
  try {
    f.openSettings(support);
    f.setActiveBot(support);
    f.setCliHandler(input => {
      if (input.action === "view") return { action: "view", connection: null };
      if (input.action === "start" && input.connector === "feishu") {
        return {
          action: "start",
          attemptId: "att_fs_1",
          expiresAt: Date.now() + 60_000,
          challenge: { kind: "url", url: "https://accounts.feishu.cn/oauth/device?code=123" },
        };
      }
      if (input.action === "start" && input.connector === "wecom") {
        return {
          action: "start",
          attemptId: "att_wc_1",
          expiresAt: Date.now() + 60_000,
          challenge: { kind: "qr", qrPngBase64: sampleQr },
        };
      }
      return { action: input.action, state: "cancelled" };
    });

    await f.flush();
    await f.press("飞书");
    await f.press("连接飞书");
    assert.deepEqual(f.urls, ["https://accounts.feishu.cn/oauth/device?code=123"]);
    await f.press("取消本次授权");
    await f.back();

    await f.press("企业微信");
    await f.press("连接企业微信");
    assert.ok(f.get("企业微信 登录二维码"));
  } finally { f.dispose(); }
});

test("Google screen defaults all services on for connect-and-use and applies immediate per-Bot toggles", async () => {
  const f = fixture();
  try {
    f.openSettings(support);
    f.setActiveBot(support);
    let connection = null, state = "pending";
    f.setGoogleHandler(input => {
      switch (input.action) {
        case "view": return { action: "view", connection };
        case "start": return { action: "start", attemptId: "g_1", authorizationUrl: googleUrl, expiresAt: Date.now() + 60_000 };
        case "status": return { action: "status", state };
        case "grant":
          connection = { ...connection, revision: input.revision + 1, grantedServices: input.services };
          return { action: "grant", connection };
        case "disconnect":
          connection = null;
          return { action: "disconnect", connection: null };
        default: assert.fail(`unexpected google action ${input.action}`);
      }
    });

    await f.flush();
    await f.press("Google");
    // All 3 services default ON so user taps "连接 Google" once
    assert.equal(f.get("连接 Google").disabled, false);
    assert.match(f.get("Gmail").subtitle, /发送邮件/);
    assert.match(f.get("Google Calendar").subtitle, /创建、修改与删除/);
    assert.match(f.get("Google Drive").subtitle, /创建与更新/);

    await f.press("连接 Google");
    assert.deepEqual(f.urls, [googleUrl]);
    assert.deepEqual(f.googleRequests.at(-1).input, { action: "start", services: ["gmail", "calendar", "drive"] });

    // Complete consent -> auto-enabled across all approved services
    state = "connected";
    connection = {
      email: "alice@example.com",
      revision: 1,
      state: "connected",
      services: ["gmail", "calendar", "drive"],
      grantedServices: ["gmail", "calendar", "drive"],
    };
    f.appState("background");
    f.appState("active");
    await f.flush();
    assert.equal(f.get("alice@example.com").value, "已连接");
    assert.equal(f.get("在此 Bot 中启用 Google").value, true);

    // Toggle off whole Bot immediately via master switch
    f.get("在此 Bot 中启用 Google").onValueChange(false);
    await f.flush();
    assert.deepEqual(f.googleRequests.at(-1).input, { action: "grant", revision: 1, services: [] });
    assert.equal(f.get("在此 Bot 中启用 Google").value, false);

    // Disconnect confirmation fenced on unmount
    await f.press("断开 Google 账号");
    await f.back();
    await f.confirm();
    assert.notEqual(f.googleRequests.at(-1).input.action, "disconnect");
  } finally { f.dispose(); }
});

test("Custom Remote MCP screen validates HTTPS URLs, supports Bearer & OAuth 2.1 login, tool listing, toggle, and delete", async () => {
  const f = fixture();
  try {
    f.openSettings(support);
    f.setActiveBot(support);
    const servers = [];
    let oauthState = "pending";
    f.setMcpHandler(input => {
      switch (input.action) {
        case "list": return { action: "list", servers: [...servers] };
        case "create": {
          const server = {
            serverId: `mcp_0123456789abcdef0123${String(servers.length + 1).padStart(2, "0")}`,
            name: input.name,
            url: input.url,
            authMode: input.authMode,
            revision: 1,
            state: input.authMode === "oauth" ? "needs_auth" : "ready",
            enabledForBot: true,
            toolCount: input.authMode === "oauth" ? null : 2,
            toolNames: input.authMode === "oauth" ? undefined : ["search_docs", "create_page"],
          };
          servers.push(server);
          return { action: "create", server };
        }
        case "oauth_start":
          return { action: "oauth_start", serverId: input.serverId, attemptId: "mcp_att_1", authorizationUrl: mcpOauthUrl, expiresAt: Date.now() + 60_000 };
        case "oauth_status": {
          if (oauthState === "connected") {
            const idx = servers.findIndex(s => s.authMode === "oauth");
            if (idx >= 0) servers[idx] = { ...servers[idx], revision: 2, state: "ready", toolCount: 1, toolNames: ["create_issue"] };
          }
          return { action: "oauth_status", state: oauthState };
        }
        case "toggle": {
          const idx = servers.findIndex(s => s.serverId === input.serverId);
          servers[idx] = { ...servers[idx], revision: input.revision + 1, enabledForBot: input.enabled };
          return { action: "toggle", server: servers[idx] };
        }
        case "delete": {
          const idx = servers.findIndex(s => s.serverId === input.serverId);
          if (idx >= 0) servers.splice(idx, 1);
          return { action: "delete", serverId: input.serverId };
        }
        default: assert.fail(`unexpected mcp action ${input.action}`);
      }
    });

    await f.flush();
    await f.press("自定义 MCP");
    await f.press("添加自定义 MCP");

    // Reject non-HTTPS URL before sending RPC
    await f.typeText("MCP 服务名称", "Notion");
    await f.typeText("MCP 服务地址", "http://127.0.0.1:8080/mcp");
    await f.press("保存 MCP 服务");
    assert.match(f.text(), /有效的公网 HTTPS MCP 地址/);
    assert.equal(f.mcpRequests.filter(r => r.input.action === "create").length, 0);

    // Valid OAuth MCP server
    await f.typeText("MCP 服务地址", "https://mcp.notion.example/mcp");
    await f.press("保存 MCP 服务");
    assert.equal(f.mcpRequests.at(-1).input.action, "create");
    assert.equal(f.get("连接状态").value, "待授权登录");

    // Start OAuth login -> opens browser -> foreground return completes
    await f.press("前往授权登录");
    assert.deepEqual(f.urls, [mcpOauthUrl]);
    oauthState = "connected";
    f.appState("background");
    f.appState("active");
    await f.flush();
    assert.equal(f.get("连接状态").value, "已就绪");
    assert.ok(f.get("create_issue"));

    // Toggle off & delete
    f.get("在此 Bot 中启用 Notion").onValueChange(false);
    await f.flush();
    assert.equal(f.get("在此 Bot 中启用 Notion").value, false);

    await f.press("删除 MCP 服务");
    await f.confirm();
    assert.ok(f.get("还没有添加自定义 MCP"));
  } finally { f.dispose(); }
});
