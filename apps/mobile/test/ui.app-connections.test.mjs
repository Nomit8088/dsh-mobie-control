import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import ts from "typescript";
import {
  BOT_CAP_CLI_CONNECTORS,
  BOT_CAP_CONNECTOR_ACCESS,
  BOT_CAP_CTEAM_CONNECTION,
  BOT_CAP_DSH_DISPATCH,
  BOT_CAP_GITLAB_CONNECTION,
  BOT_CAP_GOOGLE_CONNECTION,
  BOT_CAP_OBSIDIAN_CONNECTION,
  BOT_CAP_MAIL_CONNECTION,
  BOT_CAP_MCP_CONNECTIONS,
  BotError,
} from "@dsh-mobile/protocol";

const source = new URL("../src/", import.meta.url);
const root = new URL("screens/AppConnectionsScreen.tsx", source).href;
const modules = new Set([
  root,
  new URL("store/bot-connector-access.ts", source).href,
  new URL("screens/bot-connector-types.ts", source).href,
  new URL("screens/connector-ui.tsx", source).href,
  new URL("screens/ConnectorAccessPanel.tsx", source).href,
  new URL("screens/mcp-presets.ts", source).href,
  new URL("screens/BotManagedSkills.tsx", source).href,
  new URL("screens/BotAppConnectionScreen.tsx", source).href,
  new URL("screens/BotCliConnectionScreen.tsx", source).href,
  new URL("screens/BotDshHostsScreen.tsx", source).href,
  new URL("screens/bot-app-connector-catalog.ts", source).href,
  new URL("screens/BotGoogleConnectionScreen.tsx", source).href,
  new URL("screens/BotMailConnectionScreen.tsx", source).href,
  new URL("screens/BotMcpConnectionScreen.tsx", source).href,
  new URL("screens/BotMcpPresetScreen.tsx", source).href,
  new URL("ui/codex/usePlatformAction.ts", source).href,
]);

const mocks = {
  react: ["useState", "useEffect", "useRef", "useCallback", "useMemo", "useSyncExternalStore"].map(name =>
    `export const ${name} = (...args) => globalThis.connectionTest.${name}(...args);`).join("\n"),
  "react/jsx-runtime": `export const Fragment = Symbol(); export const jsx = (type, props, key) => ({ type, props, key }); export const jsxs = jsx;`,
  "react-native": `export const Modal = 'Modal', Text = 'Text', TextInput = 'TextInput', View = 'View', ScrollView = 'ScrollView', Image = 'Image', Pressable = 'Pressable', RefreshControl = 'RefreshControl', Switch = 'Switch';
    export const StyleSheet = { hairlineWidth: 1 };
    export const Linking = { openURL: url => globalThis.connectionTest.openUrl(url) };
    export const Alert = { alert: (...args) => globalThis.connectionTest.alert(...args) };
    export const AppState = { get currentState() { return globalThis.connectionTest.appState; },
      addEventListener: (_, fn) => globalThis.connectionTest.listen(fn) };
    export const Keyboard = { dismiss: () => {} };`,
  "AppStoreProvider.tsx": "export const useAppStore = selector => selector(globalThis.connectionTest.store);",
  "BotSpacesScreen.tsx": "export const BotSpacesScreen = ({initialTab,botName,onClose}) => ({ type:'Knowledge',props:{label:initialTab,children:botName,onPress:onClose} });",
  "KeyboardViewport.tsx": "export const KeyboardViewport = 'KeyboardViewport';",
  "useScreenInsets.ts": "export const useScreenInsets = () => ({ top: 0, bottom: 0, left: 0, right: 0 }); export const screenEdges = () => ({});",
  "ToastHost.tsx": "export const ToastHost = 'ToastHost';",
  "ConnectorIcon.tsx": "export const ConnectorIcon = 'ConnectorIcon';",
  "ComputerIcon.tsx": "export const ComputerIcon = 'ComputerIcon';",
  "Controls.tsx": "export const CodexSwitch = 'Switch';",
  "SearchField.tsx": "export const SearchField = 'SearchField';",
  "Sheet.tsx": "export const SheetRow = 'SheetRow';",
  "icons.tsx": ["ChatBubbleIcon", "ChevronLeftIcon", "ChevronRightIcon", "RefreshIcon", "ClockIcon", "CloseIcon", "CodeBracketsIcon", "ConnectorsIcon", "FileIcon", "GlobeIcon", "MailIcon", "SearchIcon"]
    .map(name => `export const ${name} = '${name}';`).join("\n"),
  "Primitives.tsx": `export const ActionButton = 'ActionButton', Card = 'Card', Badge = 'Badge', Hint = 'Hint', Pill = 'Pill'; export const text = () => ({});`,
  "tokens.ts": `export const metrics = { space:{ xs:4, sm:8, md:12, lg:16, xl:20, xxl:24 }, radius:{ card:12, capsule:28 } };
    export const useCodexColors = () => ({
      bg: '#FFFFFF', bgElevated: '#F7F7F8', bgRow: '#F4F4F5', bgPill: '#EDEDEE', border: '#E4E4E7', hairline: '#F0F0F1',
      text: '#0D0D0D', textSecondary: '#52525B', textTertiary: '#6B6B74', accent: '#0D0D0D', accentInk: '#FFFFFF',
      online: '#15803D', onlineSoft: '#DCFCE7', warn: '#92400E', danger: '#B91C1C', dangerSoft: '#FEE2E2',
    });
    export const useCodexFonts = () => ({ body:15, title:16, small:13, tiny:12, header:18, large:20 });`,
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
const connectorAccessHelpers = await import(new URL("store/bot-connector-access.ts", source).href);
hooks.deregister();

const tick = () => new Promise(resolve => setImmediate(resolve));
const research = { nodeId: "node1", botId: "research", displayName: "研究 Bot" };
const support = { nodeId: "node1", botId: "support", displayName: "支持 Bot" };
const googleUrl = "https://accounts.google.com/o/oauth2/v2/auth?state=demo";
const mcpOauthUrl = "https://auth.notes.example/authorize?state=demo";
const sampleQr = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 1)]).toString("base64");

const fullContext = (overrides = {}) => ({
  leaseId: "lease1",
  nodeId: "node1",
  botId: "support",
  accountId: "alice",
  registrationId: "registration",
  authEpoch: { account: 1, node: 1, registration: 1, botGrant: 1 },
  negotiatedCaps: [BOT_CAP_CONNECTOR_ACCESS, BOT_CAP_CLI_CONNECTORS, BOT_CAP_GOOGLE_CONNECTION, BOT_CAP_MAIL_CONNECTION, BOT_CAP_MCP_CONNECTIONS],
  connectorAccess: true,
  cliConnectors: { github: true, feishu: true, wecom: true },
  googleConnection: true,
  mailConnection: { providers: ["qq"] },
  mcpConnections: { enabled: true, oauthEnabled: true, maxServers: 16 },
  ...overrides,
});

const unchanged = (left, right) => left && right && left.length === right.length && left.every((value, i) => Object.is(value, right[i]));

function fixture(options = {}) {
  let registration = { registrationId: "registration", epoch: 1 };
  let session = {
    platformOrigin: "https://cetus.example",
    platformId: "platform",
    accountId: "alice",
    loginSessionId: "alice-login",
    deviceId: "device",
    deviceKeyFingerprint: "key",
  };
  let current, cursor, tree, closed = false, alert, settingsTarget, settingsOpen = false, dshSettingsAuthorized = false;
  let active = null;
  let directoryBots = [];
  const listeners = new Set(), fibers = new Map(), effects = [];
  const cliRequests = [], googleRequests = [], mailRequests = [], mcpRequests = [], accessRequests = [], openedBots = [], urls = [], copied = [];
  const appRequests = [], dshDirectoryRequests = [], dshGrantRequests = [], dshRequests = [];
  let handleDshDirectory = () => ({ ok: false, error: "server", recoverable: false, status: 403 });
  let handleDshGrant = handleDshDirectory;
  let handleDshConnection = () => ({ botEnabled: false, hosts: [] });
  const appCaps = { gitlab: BOT_CAP_GITLAB_CONNECTION, cteam: BOT_CAP_CTEAM_CONNECTION, obsidian: BOT_CAP_OBSIDIAN_CONNECTION };
  const noSubscription = () => () => {};
  let open = () => Promise.resolve();
  let handleCli = ({ action }) => Promise.resolve(action === "list" ? { action, connections: [] } : { action: "view", connection: null });
  let handleGoogle = () => Promise.resolve({ action: "view", connection: null });
  let handleMail = ({ action }) => Promise.resolve(action === "list" ? { action, connections: [] } : { action: "view", connection: null });
  let handleMcp = () => Promise.resolve({ action: "list", servers: [] });
  let previewSeq = 1;
  const previewTargets = new Map();
  let handleAccess = input => {
    if (input.action === "list") {
      return Promise.resolve({ schemaVersion: 1, action: "list", snapshotRevision: 1, items: [] });
    }
    if (input.action === "preview") {
      const previewId = `prv_test_${previewSeq++}`;
      previewTargets.set(previewId, input);
      const requiresAuth = input.change.kind === "service" && input.change.policy.actions.length > 0;
      const before = input.change.kind === "disconnect"
        ? { connected: true }
        : input.change.kind === "exception"
          ? { kind: "exception", service: input.change.service, botId: input.change.botId, blocked: !input.change.blocked }
          : { kind: "service", policy: { service: input.change.policy.service, actions: [], resource: input.change.policy.resource, groupRead: false, scheduleRead: false } };
      const after = input.change.kind === "disconnect"
        ? { connected: false }
        : input.change.kind === "exception"
          ? { kind: "exception", service: input.change.service, botId: input.change.botId, blocked: input.change.blocked }
          : { kind: "service", policy: input.change.policy };
      return Promise.resolve({
        schemaVersion: 1,
        action: "preview",
        previewId,
        expiresAt: Date.now() + 60_000,
        revision: input.expectedRevision,
        before,
        after,
        affected: { following: 1, excluded: 0, pendingCards: 0, knownSchedules: 0, morePossible: false },
        upstreamAdded: requiresAuth ? ["scope:minimal"] : [],
        requiresAuth,
        preserveExceptions: true,
      });
    }
    if (input.action === "apply") {
      const req = previewTargets.get(input.previewId);
      const requiresAuth = req?.change.kind === "service" && req.change.policy.actions.length > 0;
      return Promise.resolve({
        schemaVersion: 1,
        action: "apply",
        operationId: input.operationId,
        state: requiresAuth ? "needs_auth" : "applied",
        revision: input.expectedRevision + (requiresAuth ? 0 : 1),
      });
    }
    return Promise.resolve({
      schemaVersion: 1,
      action: input.action,
      operationId: input.operationId,
      state: input.action === "cancel" ? "cancelled" : "applied",
      revision: 2,
    });
  };
  let handleApp = (_kind, { action }) => action === "list" ? { action, connections: [] } : { action, connection: null };
  const appConnection = kind => async (context, input, signal) => {
    appRequests.push({ kind, context, input, signal });
    return handleApp(kind, input);
  };

  const client = {
    getAuthorizedSession: () => session,
    currentGeneration: () => ({ bootId: "boot", taskGeneration: 1, connectionGeneration: 1 }),
    listBotDshHosts: async (registrationId, signal) => {
      dshDirectoryRequests.push({ registrationId, signal });
      return handleDshDirectory();
    },
    setBotDshHostGrant: async (input, signal) => {
      dshGrantRequests.push({ input, signal });
      return handleDshGrant(input);
    },
    subscribeSession: noSubscription,
    subscribeAccountProfile: noSubscription,
    getAccountProfile: () => session && { accountId: session.accountId, displayName: session.accountId },
  };
  const opStoreMap = options.opStoreMap ?? new Map();
  const opStorage = options.opStorage ?? {
    get: async key => opStoreMap.get(key) ?? null,
    set: async (key, value) => { opStoreMap.set(key, value); },
    delete: async key => { opStoreMap.delete(key); },
    _raw: opStoreMap,
  };
  const botStore = {
    getSnapshot: () => ({
      active,
      bots: directoryBots.map(bot => ({ nodeId: bot.nodeId, bot: { botId: bot.botId, displayName: bot.displayName } })),
      personal: { directory: null },
    }),
    getConnectorOpStorage: () => opStorage,
    subscribe: noSubscription,
    openBot: async (nodeId, botId) => { openedBots.push({ nodeId, botId }); },
    isCurrentConnectorAccess: context => context === active?.context && active.connectionState === "connected"
      && context.connectorAccess === true && context.negotiatedCaps.includes(BOT_CAP_CONNECTOR_ACCESS),
    connectorAccess: async (context, input, signal) => {
      accessRequests.push({ context, input, signal });
      return handleAccess(input);
    },
    subscribeConnectorChanged: noSubscription,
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
    isCurrentMailConnection: context => context === active?.context && active.connectionState === "connected"
      && context.mailConnection !== undefined && context.negotiatedCaps.includes(BOT_CAP_MAIL_CONNECTION),
    mailConnection: async (context, input, signal) => {
      mailRequests.push({ context, input, signal });
      return handleMail(input);
    },
    isCurrentMcpConnection: context => context === active?.context && active.connectionState === "connected"
      && context.mcpConnections?.enabled === true && context.negotiatedCaps.includes(BOT_CAP_MCP_CONNECTIONS),
    mcpConnection: async (context, input, signal) => {
      mcpRequests.push({ context, input, signal });
      return handleMcp(input);
    },
    isCurrentAppConnection: (kind, context) => context === active?.context && active.connectionState === "connected"
      && context[`${kind}Connection`] === true && context.negotiatedCaps.includes(appCaps[kind]),
    isCurrentDshConnection: context => context === active?.context && active.connectionState === "connected"
      && context.dshDispatch === true && context.negotiatedCaps.includes(BOT_CAP_DSH_DISPATCH),
    dshConnection: async (context, input, signal) => {
      dshRequests.push({ context, input, signal });
      return handleDshConnection(input);
    },
    gitlabConnection: appConnection("gitlab"),
    cteamConnection: appConnection("cteam"),
    obsidianConnection: appConnection("obsidian"),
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
      children: ["trailing", "headerExtension", "footer", "value", "leading", "children"]
        .map(field => render(values[field], `${path}.${field}`, seen)),
    };
  }

  function repaint() {
    globalThis.connectionTest = runtime;
    const seen = new Set();
    const rootNode = settingsOpen
      ? { type: BotConnectorSettingsRows, props: { onOpen: openConnector, dshAuthorized: dshSettingsAuthorized } }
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
    if (node?.type === "TextInput" && node.props.secureTextEntry) return "";
    return typeof node === "string" || typeof node === "number" ? String(node) : node?.children ? text(node.children) : "";
  }
  function lookup(label) {
    return nodes().find(node =>
      node.props?.label === label || node.props?.accessibilityLabel === label || node.props?.title === label,
    )?.props;
  }
  function get(label) {
    const result = lookup(label);
    assert.ok(result, `Missing "${label}" in:\n${text()}`);
    return result;
  }
  async function press(label) { const node = get(label); assert.ok(!node.disabled, `"${label}" is disabled`); node.onPress(); await flush(); }
  async function toggle(label, value) { const node = get(label); assert.ok(!node.disabled, `"${label}" is disabled`); node.onValueChange(value); await flush(); }
  async function typeText(label, value) { const node = get(label); node.onChangeText(value); await flush(); }
  async function confirm() { alert.choices.at(-1).onPress(); alert = null; await flush(); }
  async function back() {
    const backBtn = lookup("返回") ?? lookup("关闭");
    assert.ok(backBtn, `Missing back/close button in:\n${text()}`);
    backBtn.onPress();
    await flush();
  }
  function appState(value) { runtime.appState = value; for (const callback of listeners) callback(value); }

  return {
    cliRequests, googleRequests, mailRequests, mcpRequests, accessRequests, appRequests, openedBots, urls, copied,
    dshDirectoryRequests, dshGrantRequests, dshRequests,
    setDshDirectoryHandler: fn => { handleDshDirectory = fn; },
    setDshGrantHandler: fn => { handleDshGrant = fn; },
    setDshConnectionHandler: fn => { handleDshConnection = fn; },
    setDshSettingsAuthorized: allowed => { dshSettingsAuthorized = allowed; },
    get, lookup, text, press, toggle, typeText, confirm, back, appState, flush, opStorage,
    refresh: async () => { nodes().find(node => node.props?.refreshControl).props.refreshControl.props.onRefresh(); await flush(); },
    labels: () => nodes().flatMap(node => typeof node.props?.label === "string" ? [node.props.label] : []),
    getAlert: () => alert,
    openSettings: target => { settingsTarget = target; settingsOpen = true; },
    botStore,
    setDirectoryBots: bots => { directoryBots = bots; },
    setActiveBot: (target, context = fullContext()) => { active = target ? { ...target, context, connectionState: "connected" } : null; },
    setCliHandler: fn => { handleCli = fn; },
    setGoogleHandler: fn => { handleGoogle = fn; },
    setMailHandler: fn => { handleMail = fn; },
    setMcpHandler: fn => { handleMcp = fn; },
    setAccessHandler: fn => { handleAccess = fn; },
    setAppHandler: fn => { handleApp = fn; },
    setInitialConnector: id => { props.initialConnectorId = id; },
    setOpen: fn => { open = fn; },
    setRegistration: value => { registration = value; },
    setSession: value => { session = value; },
    dispose: () => { closed = true; repaint(); delete globalThis.connectionTest; },
  };
}

test("knowledge management requires an explicit, connected Bot with negotiated hub support", async () => {
  const f = fixture();
  try {
    let hub = true;
    f.botStore.knowledge = { subscribe: () => () => {}, getSnapshot: () => ({ hub }) };
    f.setActiveBot(research);
    await f.flush();
    assert.equal(f.lookup("知识库"), undefined);
    assert.ok(f.get("Obsidian"));
    assert.ok(f.get("Notion"));
    f.openSettings(research);
    await f.flush();
    await f.press("连接应用");
    assert.equal(f.lookup("Obsidian"), undefined);
    assert.equal(f.lookup("共享 Vault 与 Skills"), undefined);
    assert.equal(f.lookup("Notion"), undefined);
    assert.equal(f.lookup("Notion MCP"), undefined);
    await f.press("知识库");
    assert.match(f.text(), /研究 Bot/);
    await f.press("knowledge");
    await f.press("高级 MCP");
    assert.equal(f.lookup("知识库"), undefined);
    assert.match(f.text(), /单独授权给账号，不受知识库根页限制/);
    await f.press("Notion MCP");
    assert.ok(f.get("连接 Notion"));
    await f.back();
    hub = false;
    await f.flush();
    assert.equal(f.lookup("知识库"), undefined);
    assert.ok(f.lookup("Obsidian"));
    assert.ok(f.get("Notion"));
    hub = true;
    f.setActiveBot(support);
    await f.flush();
    assert.equal(f.lookup("知识库"), undefined);
  } finally { f.dispose(); }
});

test("knowledge-capable Bot settings retain only existing shared Vault and Skills management", async () => {
  const f = fixture();
  try {
    f.botStore.knowledge = { subscribe: () => () => {}, getSnapshot: () => ({ hub: true }) };
    f.setActiveBot(research, fullContext({ negotiatedCaps: [BOT_CAP_OBSIDIAN_CONNECTION], obsidianConnection: true }));
    let connection = { remoteUrl: "https://git.example.com/shared.git", branch: "main", skillsSubdir: "skills",
      writePolicy: "always_ask", state: "connected", revision: 3, botEnabled: true };
    f.setAppHandler((kind, input) => {
      assert.equal(kind, "obsidian");
      if (input.action === "disconnect") connection = null;
      return { action: input.action, connection };
    });
    f.openSettings(research);
    await f.flush();
    await f.press("连接应用");
    assert.ok(f.get("知识库"));
    assert.equal(f.lookup("Obsidian"), undefined);
    await f.press("共享 Vault 与 Skills");
    assert.match(f.text(), /Skills 目录.*skills/);
    await f.press("断开连接");
    await f.confirm();
    assert.equal(f.lookup("Git 仓库地址（HTTPS）"), undefined);
    await f.back();
    assert.equal(f.lookup("共享 Vault 与 Skills"), undefined);
    assert.ok(f.get("知识库"));
  } finally { f.dispose(); }
});

test("managed skill switches are scoped to the explicitly selected Bot, never a borrowed channel", async () => {
  const f = fixture();
  try {
    const spaceId = `space_${"1".repeat(32)}`;
    const context = fullContext({ managedSkillSpaceId: spaceId });
    const skill = { spaceId, skillId: `skill_${"a".repeat(32)}`, name: "Roadmap", slug: "plan", version: "2.0",
      enabled: true, available: false, unavailableReason: "connector", revision: 7, requiredConnectors: ["gitlab"],
      requiresSkills: [`skill_${"b".repeat(32)}`], resources: ["project.root"] };
    const requests = [];
    f.botStore.isCurrentManagedSkillConnection = c => c === context;
    f.botStore.refreshManagedSkills = (c, change) => requests.push({ c, change });
    f.setActiveBot({ ...research, managedSkills: { items: [skill], busy: false } }, context);
    await f.flush();
    assert.doesNotMatch(f.text(), /受管技能/);
    assert.equal(requests.length, 0);
    f.openSettings(research);
    await f.flush();
    await f.press("连接应用");
    assert.match(f.text(), /Roadmap.*2.0.*所需应用未连接.*gitlab.*project.root.*依赖技能/);
    const toggle = f.get("为 研究 Bot 启用受管技能 Roadmap plan");
    assert.equal(toggle.value, true);
    toggle.onValueChange(false);
    assert.deepEqual(requests, [{ c: context, change: undefined }, { c: context, change: { skill, enabled: false } }]);
    f.setActiveBot(support);
    await f.flush();
    assert.doesNotMatch(f.text(), /受管技能|Roadmap/);
  } finally { f.dispose(); }
});

test("dispatch rows show the run mode and missing conditions without a switch", async () => {
  const f = fixture();
  try {
    const spaceId = `space_${"1".repeat(32)}`;
    const context = fullContext({ managedSkillSpaceId: spaceId });
    const host = (n, name, installed) => ({ hostId: `h_${String(n).repeat(32)}`, name, installed });
    const dispatch = { spaceId, name: "Remote", slug: "remote", version: "p.1", description: "", enabled: false, revision: 0,
      requiredConnectors: ["gitlab", "dsh"], requiresSkills: [], resources: [], mode: "dispatch" };
    const items = [
      { ...dispatch, skillId: `skill_${"c".repeat(32)}`, available: false, missing: ["connector", "not-installed"], missingConnectors: ["gitlab"],
        hosts: [host(1, "Office Mac", false), host(2, "Home PC", false)] },
      { ...dispatch, skillId: `skill_${"d".repeat(32)}`, name: "Lonely", slug: "lonely", available: false, missing: ["dsh-host", "unknown"],
        missingConnectors: [], hosts: [] },
      { ...dispatch, skillId: `skill_${"e".repeat(32)}`, name: "Ready", slug: "ready", available: true, missing: [], missingConnectors: [],
        hosts: [host(1, "Office Mac", true)] },
    ];
    const requests = [];
    f.botStore.isCurrentManagedSkillConnection = c => c === context;
    f.botStore.refreshManagedSkills = (c, change) => requests.push({ c, change });
    f.setActiveBot({ ...research, managedSkills: { items, busy: false } }, context);
    f.openSettings(research);
    await f.flush();
    await f.press("连接应用");
    const text = f.text();
    assert.match(text, /Remote.*p\.1.*缺连接器 gitlab.*电脑未安装：Office Mac、Home PC.*执行电脑 · Office Mac（未安装）、Home PC（未安装）/);
    assert.match(text, /Lonely.*p\.1.*未分配 DSH 电脑.*电脑安装状态未知/);
    assert.match(text, /Ready.*p\.1.*执行电脑 · Office Mac（已安装）/);
    const badges = f.labels().filter(label => ["Bot 发起、电脑执行", "可用", "不可用"].includes(label));
    assert.deepEqual(badges, ["Bot 发起、电脑执行", "不可用", "Bot 发起、电脑执行", "不可用", "Bot 发起、电脑执行", "可用"]);
    assert.doesNotMatch(text, /此 Bot 已关闭/);
    for (const item of items) assert.equal(f.lookup(`为 研究 Bot 启用受管技能 ${item.name} ${item.slug}`), undefined);
    assert.deepEqual(requests, [{ c: context, change: undefined }]);
  } finally { f.dispose(); }
});

function gatewaySkills({ supported = true, library = false } = {}) {
  const hex = c => c.repeat(32);
  const accountId = "alice";
  const own = { targetKind: "node", targetId: `bn_${hex("1")}`, accountId, botId: "research", spaceId: `space_${hex("5")}` };
  const release = c => `release_${hex(c)}`;
  const base = { slug: "plan", description: "", ownerKind: "shared", ownerId: "owner", publishMode: "confirm", canFork: false, removals: [],
    targets: [own], currentVersion: "2.0", currentReleaseId: release("2"), revision: 7 };
  const used = { ...base, skillId: `skill_${hex("a")}`, name: "Roadmap", role: "use",
    candidates: [{ candidateId: `candidate_${hex("e")}`, state: "conflict", version: "2.1" }],
    releases: [{ releaseId: release("1"), version: "1.0", createdAt: 1 }],
    installs: [{ target: own, desiredReleaseId: release("2"), desiredVersion: "2.0", desiredRevision: 3, state: "applied", action: "install", appliedVersion: "2.0", appliedReleaseId: release("2") }] };
  const fork = { ...base, skillId: `skill_${hex("b")}`, name: "Drafts", role: "maintain", ownerKind: "personal", ownerId: accountId,
    upstreamId: `skill_${hex("a")}`, baseReleaseId: release("1"), upstream: { state: "available", releaseId: release("9"), version: "3.0", modified: false },
    releases: [{ releaseId: release("2"), version: "2.0", createdAt: 2 }, { releaseId: release("1"), version: "1.0", createdAt: 1 }],
    installs: [{ target: own, desiredRevision: 4, state: "removed", action: "remove" }], removals: [{ mode: "local", target: own, revision: 6, removedAt: 1 }] };
  const calls = [];
  let previewGate = null;
  const account = {
    getAuthorizedSession: () => ({ platformOrigin: "https://cetus.example", platformId: "platform", accountId, loginSessionId: "alice-login",
      deviceId: "device", deviceKeyFingerprint: "key" }),
    currentGeneration: () => ({ bootId: "boot", taskGeneration: 1, connectionGeneration: 1 }),
    async skillResource(method, registrationId, body) {
      calls.push({ method, body });
      if (!supported) return { ok: true, value: { supported: false } };
      if (method === "list") return { ok: true, value: { supported: true, value: { items: [used, fork], ...(library ? { library: true } : {}) } } };
      if (method === "preview") {
        await previewGate?.promise;
        return { ok: true, value: { supported: true, value: { revision: 7, changeDigest: "d".repeat(64), confirmationId: `confirmation_${hex("c")}`,
          expiresAt: Date.now() + 300_000, diff: { files: [], scopeChanges: ["targets"], targets: [own] } } } };
      }
      return { ok: true, value: { supported: true, value: { revision: 8, state: "uninstalled" } } };
    },
  };
  let n = 0;
  return { account, calls, crypto: { randomBytes: async size => Uint8Array.from({ length: size }, () => ++n) },
    holdPreview: () => { let release; previewGate = { promise: new Promise(r => { release = r; }) }; return () => { release(); previewGate = null; }; } };
}

async function openManagedSkills(f, gateway) {
  const { SkillResourcesStore } = await import("../src/store/skill-resources.ts");
  const store = new SkillResourcesStore({ account: gateway.account, crypto: gateway.crypto });
  store.reset({ registrationId: "registration", epoch: 1 });
  const context = fullContext({ managedSkillSpaceId: `space_${"1".repeat(32)}` });
  f.botStore.isCurrentManagedSkillConnection = c => c === context;
  f.botStore.refreshManagedSkills = () => {};
  f.botStore.skillResources = store;
  f.setActiveBot({ ...research, managedSkills: { items: [], busy: false } }, context);
  f.openSettings(research);
  await f.flush();
  await f.press("连接应用");
  return store;
}

test("Gateway skills render upstream, conflict and removal states with role-gated preview and confirmation", async () => {
  const f = fixture();
  try {
    const gateway = gatewaySkills();
    await openManagedSkills(f, gateway);
    const text = f.text();
    assert.match(text, /平台技能/);
    assert.match(text, /Roadmap · v2\.0.*候选 v2\.1 与当前版本冲突，需在管理端三方核对/);
    assert.match(text, /Drafts · v2\.0.*上游有更新 v3\.0/);
    assert.ok(f.get("已安装 · v2.0"));
    assert.ok(f.get("已卸载"));
    // Rollback and upstream tracking are maintainer-only.
    assert.equal(f.lookup("Roadmap · v2.0 切换到 v1.0"), undefined);
    assert.ok(f.get("Drafts · v2.0 切换到 v1.0"));
    assert.ok(f.get("Drafts · v2.0 忽略本次更新"));
    assert.ok(f.get("Drafts · v2.0 采用上游 v3.0"));
    assert.ok(f.get("恢复 Drafts · v2.0 Bot research"));
    assert.equal(f.lookup("本机卸载 Drafts · v2.0 Bot research"), undefined);

    const release = gateway.holdPreview();
    f.get("本机卸载 Roadmap · v2.0 Bot research").onPress();
    await f.flush();
    assert.equal(f.get("本机卸载 Roadmap · v2.0 Bot research").disabled, true, "busy disables every action");
    f.get("本机卸载 Roadmap · v2.0 Bot research").onPress();
    release();
    await f.flush();
    assert.deepEqual(gateway.calls.map(call => call.method), ["list", "preview"]);
    assert.match(f.text(), /本机卸载 · Roadmap.*影响目标 · Bot research.*有效至/);
    assert.equal(f.get("恢复 Drafts · v2.0 Bot research").disabled, true, "one confirmation at a time");
    await f.press("确认");
    assert.deepEqual(gateway.calls.map(call => call.method), ["list", "preview", "remove", "list"]);
    assert.equal(gateway.calls[2].body.confirmationId, `confirmation_${"c".repeat(32)}`);
    assert.match(f.text(), /已在本机卸载/);
  } finally { f.dispose(); }
});

test("library mode lists only personal skills with conflicts and install states, without multi-user controls", async () => {
  const f = fixture();
  try {
    const gateway = gatewaySkills({ library: true });
    await openManagedSkills(f, gateway);
    const text = f.text();
    assert.match(text, /个人技能库/);
    assert.doesNotMatch(text, /平台技能|Roadmap|上游|切换到|忽略本次更新|采用上游/);
    assert.match(text, /Drafts · v2\.0/);
    assert.ok(f.get("已卸载"));
    for (const label of ["恢复 Drafts · v2.0 Bot research", "本机卸载 Drafts · v2.0 Bot research", "Drafts · v2.0 切换到 v1.0",
      "Drafts · v2.0 忽略本次更新", "Drafts · v2.0 采用上游 v3.0"]) assert.equal(f.lookup(label), undefined, label);
    assert.deepEqual(gateway.calls.map(call => call.method), ["list"]);
  } finally { f.dispose(); }
});

test("Gateway skills section is hidden when the Gateway lacks the resource API", async () => {
  const f = fixture();
  try {
    const gateway = gatewaySkills({ supported: false });
    await openManagedSkills(f, gateway);
    assert.deepEqual(gateway.calls.map(call => call.method), ["list"]);
    assert.doesNotMatch(f.text(), /平台技能/);
  } finally { f.dispose(); }
});

test("account-level connector hub hides Bot topology, lists Gmail/Drive/Calendar flat, and supports category filtering", async () => {
  const f = fixture();
  try {
    await f.flush();
    assert.match(f.text(), /还没有可用的远程 Bot/);

    f.setDirectoryBots([research, support]);
    await f.flush();
    assert.deepEqual(f.openedBots, [{ nodeId: research.nodeId, botId: research.botId }]);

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
      connection: {
        email: "alice@example.com",
        revision: 1,
        state: "connected",
        services: ["gmail", "calendar", "drive"],
        grantedServices: ["gmail", "calendar", "drive"],
      },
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

    // Pure account-level: zero Bot names or node/Bot selectors rendered
    const renderedText = f.text();
    assert.doesNotMatch(renderedText, /研究 Bot|支持 Bot|当前 Bot|连接节点/);
    assert.match(renderedText, /已连接 5 个/);

    // Flat Google apps + CLI apps + Custom MCP
    assert.equal(f.get("Gmail").accessibilityValue.text, "已连接");
    assert.equal(f.get("Google Drive").accessibilityValue.text, "已连接");
    assert.equal(f.get("Google Calendar").accessibilityValue.text, "已连接");
    assert.equal(f.get("GitHub").accessibilityValue.text, "已连接");
    assert.equal(f.get("飞书").accessibilityValue.text, "连接");
    assert.equal(f.get("企业微信").accessibilityValue.text, "连接");
    assert.equal(f.get("Notes").accessibilityValue.text, "已连接");

    // Category filter: 开发 -> shows GitHub, hides Gmail/飞书
    await f.press("开发");
    assert.ok(f.lookup("GitHub"));
    assert.equal(f.lookup("Gmail"), undefined);
    assert.equal(f.lookup("飞书"), undefined);

    // Category filter: 已连接 -> shows connected items, hides disconnected 飞书
    await f.press("已连接");
    assert.ok(f.lookup("Gmail"));
    assert.ok(f.lookup("GitHub"));
    assert.ok(f.lookup("Notes"));
    assert.equal(f.lookup("飞书"), undefined);
  } finally { f.dispose(); }
});

test("a slow or failed connector does not reset other results or claim an empty account, and a retry only reads its own endpoint", async () => {
  const f = fixture();
  try {
    f.setActiveBot(research);
    const waiting = Promise.withResolvers();
    f.setCliHandler(() => waiting.promise);
    f.setGoogleHandler(() => ({ action: "view", connection: { state: "connected", services: ["drive"] } }));
    await f.flush();
    assert.equal(f.get("GitHub").accessibilityState.busy, true);
    assert.equal(f.get("Google Drive").accessibilityValue.text, "已连接");
    assert.doesNotMatch(f.text(), /已连接 \d+ 个/);
    waiting.reject(new Error("transport")); await f.flush();
    assert.equal(f.get("GitHub").accessibilityValue.text, "重试");
    assert.match(f.get("GitHub").accessibilityHint, /读取失败/);
    assert.equal(f.get("Google Drive").accessibilityValue.text, "已连接");
    const retry = Promise.withResolvers();
    f.setCliHandler(() => retry.promise);
    const press = f.get("GitHub").onPress;
    press(); press(); await f.flush();
    assert.equal(f.get("GitHub").disabled, true);
    assert.equal(f.cliRequests.length, 2);
    assert.equal(f.googleRequests.length, 1);
    retry.resolve({ action: "list", connections: [{ connector: "github", state: "connected" }] }); await f.flush();
    assert.equal(f.get("GitHub").accessibilityValue.text, "已连接");
    assert.match(f.text(), /已连接 2 个/);
    f.setCliHandler(() => { throw Error("no response"); });
    await f.refresh();
    assert.match(f.get("GitHub").accessibilityHint, /读取失败.*上次核实.*已连接/);
    assert.doesNotMatch(f.text(), /已连接 \d+ 个/);
    f.setActiveBot(research, fullContext({ leaseId: "new" })); await f.flush();
    assert.doesNotMatch(f.get("GitHub").accessibilityHint, /上次核实/);
    f.setGoogleHandler(() => ({ action: "view", connection: null })); await f.refresh(); await f.press("已连接");
    assert.match(f.text(), /状态待核实/);assert.doesNotMatch(f.text(), /还没有已连接的应用/);
    await f.press("全部");f.setCliHandler(() => ({ action: "list", connections: [] }));await f.press("GitHub");
    assert.equal(f.get("GitHub").accessibilityValue.text, "连接");
    assert.match(f.text(), /已连接 0 个/);
  } finally { f.dispose(); }
});

test("failed MCP detail refresh offers a retry, only a verified list can report a missing service", async () => {
  const f = fixture();
  try {
    f.setActiveBot(research);
    f.setInitialConnector("mcp");
    f.setMcpHandler(() => ({ action: "list", servers: [{ serverId: "s", name: "Notes", url: "https://notes.example", state: "ready", authMode: "none", toolCount: 0, toolNames: [] }] }));
    await f.flush(); await f.press("Notes");
    f.setMcpHandler(() => { throw Error("no list"); }); await f.press("刷新");
    assert.match(f.text(), /无法读取自定义 MCP 列表/);
    assert.doesNotMatch(f.text(), /不存在|没有该 MCP|已配置 0/);
    f.setMcpHandler(() => ({ action: "list", servers: [] })); await f.press("重试");
    assert.match(f.text(), /最新列表中没有该 MCP 服务/);
  } finally { f.dispose(); }
});

test("Google and GitHub details distinguish read failures from verified disconnection", async () => {
  for (const connector of ["google", "github"]) {
    const f = fixture();
    try {
      f.setActiveBot(research); f.setInitialConnector(connector);
      if (connector === "google") {
        f.setAccessHandler(() => { throw Error("transport"); });
        await f.flush();
        assert.match(f.text(), /待核实|无法读取/); assert.doesNotMatch(f.text(), /未连接/);
        f.setAccessHandler(() => ({ schemaVersion: 1, action: "list", snapshotRevision: 1, items: [] }));
        await f.press("重试");
        assert.match(f.text(), /未连接/);
      } else {
        f.setCliHandler(() => { throw Error("transport"); });
        await f.flush();
        assert.match(f.text(), /读取失败/); assert.doesNotMatch(f.text(), /未连接/);
        f.setCliHandler(() => ({ action: "view", connection: null }));
        await f.press("重试");
        assert.match(f.text(), /未连接/);
      }
    } finally { f.dispose(); }
  }
});

test("global Bot DSH management requires a non-empty device-proof directory and clears when denied", async () => {
  const f = fixture();
  try {
    const title = "DSH 开发主机";
    const nodeId = "bn_" + "3".repeat(32);
    const host = { hostId: "h_" + "4".repeat(32), displayName: "Studio", displayAlias: "Work Bench",
      status: "revoked", grantEpoch: 0, revision: 0 };
    f.setDshDirectoryHandler(() => ({ ok: true, value: { nodeId, hosts: [] } }));
    await f.flush();
    assert.equal(f.lookup(title), undefined);
    assert.equal(f.lookup("搜索应用和 MCP"), undefined);
    assert.equal(f.dshDirectoryRequests[0].registrationId, "registration");
    f.setDshDirectoryHandler(() => ({ ok: true, value: { nodeId, hosts: [host] } }));
    f.appState("background");
    await f.flush();
    f.appState("active");
    await f.flush();
    assert.ok(f.lookup(title));
    await f.typeText("搜索应用和 MCP", "unmatched");
    assert.equal(f.lookup(title), undefined);
    await f.typeText("搜索应用和 MCP", "work bench");
    await f.press(title);
    assert.equal(f.get("授权 Work Bench").value, false);
    assert.equal(f.lookup("允许此 Bot 派发"), undefined);
    assert.equal(f.dshRequests.length, 0);
    f.appState("background");
    f.setDshDirectoryHandler(() => ({ ok: false, status: 403, recoverable: false }));
    await f.flush();
    f.appState("active");
    await f.flush();
    assert.doesNotMatch(f.text(), /DSH 开发主机|Work Bench/);
  } finally { f.dispose(); }
});

test("Bot Settings show the per-Bot switch and host settings only on the authorized node", async () => {
  const f = fixture();
  try {
    const title = "DSH 开发主机";
    const target = { ...research, nodeId: "bn_" + "1".repeat(32) };
    const registrationId = "reg_AAAAAAAAAAAAAAAAAAAAAA";
    const hostId = "h_" + "2".repeat(32);
    let host = { hostId, displayName: "Studio", displayAlias: null, status: "revoked", grantEpoch: 0, revision: 0 };
    let botEnabled = false;
    let conflict = true;
    f.setRegistration({ registrationId, epoch: 1 });
    f.setActiveBot(target, fullContext({ nodeId: target.nodeId }));
    f.openSettings(target);
    await f.flush();
    assert.equal(f.lookup(title), undefined);
    f.setActiveBot(target, fullContext({ nodeId: target.nodeId, negotiatedCaps: [BOT_CAP_DSH_DISPATCH], dshDispatch: true }));
    f.setDshSettingsAuthorized(true);
    f.setDshDirectoryHandler(() => ({ ok: true, value: { nodeId: target.nodeId, hosts: [host] } }));
    f.setDshConnectionHandler(input => {
      if (input.action === "toggle") botEnabled = input.botEnabled;
      return { botEnabled, hosts: host.status === "enabled" ? [{ hostId, displayName: "Studio", displayAlias: null, online: true }] : [] };
    });
    f.setDshGrantHandler(input => {
      if (conflict) {
        conflict = false;
        host = { ...host, grantEpoch: 2, revision: 2 };
        return { ok: false, status: 409, code: "revision/conflict" };
      }
      host = { ...host, status: input.enabled ? "enabled" : "revoked", grantEpoch: 3, revision: 3 };
      return { ok: true, value: host };
    });
    await f.flush();
    await f.press(title);
    assert.equal(f.get("允许此 Bot 派发").value, false);
    assert.equal(f.get("授权 Studio").value, false);
    f.get("允许此 Bot 派发").onValueChange(true);
    await f.flush();
    assert.equal(f.get("允许此 Bot 派发").value, true);
    assert.deepEqual(f.dshRequests.filter(req => req.input.action === "toggle").map(req => req.input), [{ action: "toggle", botEnabled: true }]);
    f.get("授权 Studio").onValueChange(true);
    await f.flush();
    assert.match(f.text(), /授权已在别处更新/);
    assert.equal(f.dshGrantRequests.length, 1, "a CAS conflict cannot automatically retry the write");
    assert.equal(f.get("授权 Studio").value, false);
    f.get("授权 Studio").onValueChange(true);
    await f.flush();
    assert.equal(f.get("授权 Studio").value, true);
    assert.match(f.text(), /已授权 · 在线/);
    assert.deepEqual(f.dshGrantRequests.map(req => req.input), [0, 2].map(expectedRevision => ({
      nodeId: target.nodeId, hostId, enabled: true, expectedRevision, registrationId,
    })));
    f.setActiveBot(target, fullContext({ nodeId: target.nodeId, negotiatedCaps: [BOT_CAP_DSH_DISPATCH] }));
    await f.flush();
    assert.doesNotMatch(f.text(), /DSH 开发主机|Studio/);
  } finally { f.dispose(); }
});

test("CTeam is hidden from the global list, category, search, and detail route until the live context authorizes it", async () => {
  const f = fixture();
  try {
    f.setDirectoryBots([research]);
    await f.flush();
    assert.equal(f.lookup("CTeam"), undefined);
    await f.press("办公效率");
    await f.typeText("搜索应用和 MCP", "cteam");
    assert.match(f.text(), /没有找到匹配的应用/);
    assert.doesNotMatch(f.text(), /CTeam|团队服务/);

    f.setActiveBot(research, fullContext({ negotiatedCaps: [BOT_CAP_CTEAM_CONNECTION] }));
    await f.flush();
    assert.equal(f.lookup("CTeam"), undefined);
    f.setInitialConnector("cteam");
    await f.flush();
    assert.doesNotMatch(f.text(), /CTeam|团队服务/);
    assert.equal(f.appRequests.length, 0);

    f.setInitialConnector(undefined);
    f.setActiveBot(research, fullContext({ negotiatedCaps: [BOT_CAP_CTEAM_CONNECTION], cteamConnection: true }));
    await f.flush();
    await f.typeText("搜索应用和 MCP", "cteam");
    assert.ok(f.lookup("CTeam"));
    await f.press("CTeam");
    await f.typeText("CTeam 用户 ID", "team-member");
    await f.typeText("访问令牌", "demo-token");
    assert.equal(f.get("访问令牌").secureTextEntry, true);
    assert.doesNotMatch(f.text(), /demo-token/);
    f.setActiveBot(research, fullContext({ negotiatedCaps: [BOT_CAP_CTEAM_CONNECTION] }));
    await f.flush();
    assert.doesNotMatch(f.text(), /CTeam|团队服务/);
    assert.equal(f.lookup("访问令牌"), undefined);
  } finally { f.dispose(); }
});

test("GitLab app search recognizes instance aliases and Bot settings use the exact Bot for testing, toggling, and disconnecting", async () => {
  const f = fixture();
  const context = fullContext({ negotiatedCaps: [BOT_CAP_GITLAB_CONNECTION], gitlabConnection: true });
  const firstId = "c".repeat(32);
  const secondId = "d".repeat(32);
  let revision = 5;
  let connections = [
    { instanceId: firstId, baseUrl: "https://gitlab.example.com", alias: "Team Forge", state: "connected", botEnabled: true },
    { instanceId: secondId, baseUrl: "https://other.example.com", alias: null, state: "connected", botEnabled: true },
  ];
  f.setAppHandler((kind, input) => {
    assert.equal(kind, "gitlab");
    if (input.action === "list") return { action: "list", connections: connections.map(connection => ({ ...connection, revision })) };
    const index = connections.findIndex(connection => connection.instanceId === input.instanceId);
    assert.notEqual(index, -1);
    if (input.action === "toggle") {
      assert.equal(input.revision, revision++);
      connections[index].botEnabled = input.botEnabled;
    }
    if (input.action === "disconnect") {
      assert.equal(input.revision, revision++);
      connections = connections.filter(connection => connection.instanceId !== input.instanceId);
      return { action: input.action, connection: null };
    }
    return { action: input.action, connection: { ...connections[index], revision } };
  });
  try {
    f.setActiveBot(research, context);
    await f.flush();
    await f.press("开发");
    await f.typeText("搜索应用和 MCP", "team forge");
    assert.equal(f.get("GitLab").accessibilityValue.text, "已连接");

    f.openSettings(support);
    await f.flush();
    await f.press("连接应用");
    assert.deepEqual(f.openedBots.at(-1), { nodeId: support.nodeId, botId: support.botId });
    f.setActiveBot(support, context);
    await f.flush();
    await f.press("GitLab");
    await f.press("测试连接");
    assert.match(f.text(), /连接测试通过/);
    assert.match(f.text(), /Team Forge/);
    assert.match(f.text(), /支持 Bot/);
    f.get("允许此 Bot 使用").onValueChange(false);
    await f.flush();
    assert.deepEqual(f.appRequests.findLast(item => item.input.action === "toggle").input,
      { action: "toggle", instanceId: firstId, revision: 5, botEnabled: false });
    assert.equal(f.get("允许此 Bot 使用").value, false);

    await f.press("断开连接");
    await f.confirm();
    await f.press("断开连接");
    await f.confirm();
    assert.deepEqual(f.appRequests.filter(item => item.input.action === "disconnect").map(item => item.input), [
      { action: "disconnect", instanceId: firstId, revision: 6 },
      { action: "disconnect", instanceId: secondId, revision: 7 },
    ]);
    assert.match(f.text(), /已断开连接/);
  } finally { f.dispose(); }
});

test("Obsidian accepts a masked token, reports sync conflict, and saves write policy by revision", async () => {
  const f = fixture();
  let connection = null;
  f.setAppHandler((kind, input) => {
    assert.equal(kind, "obsidian");
    if (input.action === "connect") connection = {
      remoteUrl: input.remoteUrl, branch: input.branch, notesSubdir: input.notesSubdir, skillsSubdir: input.skillsSubdir,
      writePolicy: input.writePolicy, state: "connected", revision: 3, botEnabled: true,
    };
    if (input.action === "update_policy") connection = { ...connection, revision: 4, writePolicy: input.writePolicy };
    return { action: input.action, connection, ...(input.action === "sync" ? { status: "conflict" } : {}) };
  });
  try {
    f.setActiveBot(research, fullContext({ negotiatedCaps: [BOT_CAP_OBSIDIAN_CONNECTION], obsidianConnection: true }));
    await f.flush();
    await f.press("Obsidian");
    await f.typeText("Git 仓库地址（HTTPS）", "https://git.example.com/wiki.git");
    await f.typeText("笔记目录（可选）", "notes");
    await f.typeText("Skills 目录（可选）", "skills");
    await f.typeText("访问令牌", "git-token");
    assert.equal(f.get("访问令牌").secureTextEntry, true);
    assert.equal(f.get("访问令牌").importantForAutofill, "no");
    await f.press("验证并保存");
    assert.deepEqual(f.appRequests.at(-1).input, {
      action: "connect", remoteUrl: "https://git.example.com/wiki.git", branch: "main", accessToken: "git-token",
      writePolicy: "always_ask", notesSubdir: "notes", skillsSubdir: "skills",
    });
    assert.equal(f.lookup("访问令牌"), undefined);
    await f.press("立即同步");
    assert.match(f.text(), /本地和远程存在冲突/);
    await f.press("允许自动写笔记");
    assert.deepEqual(f.appRequests.at(-1).input, { action: "update_policy", revision: 3, writePolicy: "auto_notes" });
    assert.match(f.text(), /已保存写入策略/);
    await f.press("断开连接");
    assert.match(f.getAlert().message, /未同步的笔记修改/);
  } finally { f.dispose(); }
});

test("GitHub screen supports device-code login, PAT login, and account-level disconnect without per-Bot switches", async () => {
  const f = fixture();
  try {
    f.openSettings(support);
    f.setActiveBot(support);
    let connection = null;
    let attemptState = "pending";
    f.setCliHandler(input => {
      switch (input.action) {
        case "list": return { action: "list", connections: connection ? [connection] : [] };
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
        case "disconnect":
          assert.equal(input.revision, connection.revision);
          connection = null;
          return { action: "disconnect", connection: null };
        default: assert.fail(`unexpected cli action ${input.action}`);
      }
    });
    await f.flush();

    // Bot settings row collapses to a single account-level entry
    await f.press("连接应用");
    await f.press("GitHub");
    assert.doesNotMatch(f.text(), /当前 Bot|在此 Bot 中启用/);

    await f.press("连接 GitHub");
    // P1 #8: preview card must be shown before any apply or start RPC
    assert.match(f.text(), /变更前/);
    assert.match(f.text(), /变更后/);
    assert.equal(f.accessRequests.filter(r => r.input.action === "apply").length, 0);
    await f.press("确认并继续授权");
    assert.match(f.text(), /ABCD-1234/);
    await f.press("复制验证码并打开 GitHub");
    assert.deepEqual(f.copied, ["ABCD-1234"]);
    assert.deepEqual(f.urls, ["https://github.com/login/device"]);

    attemptState = "connected";
    connection = { connector: "github", label: "octocat", revision: 1, state: "connected", enabledForBot: true };
    f.appState("background");
    f.appState("active");
    await f.flush();

    assert.match(f.text(), /octocat/);
    assert.doesNotMatch(f.text(), /在此 Bot 中启用/);

    await f.press("断开 GitHub 连接");
    assert.match(f.text(), /变更前/);
    assert.match(f.text(), /已断开连接/);
    await f.press("确认断开 GitHub");
    assert.match(f.text(), /未连接/);

    await f.press("使用 Personal Access Token 连接");
    await f.typeText("GitHub Personal Access Token", "ghp_1234567890abcdef");
    await f.press("使用 Token 登录");
    assert.match(f.text(), /变更前/);
    await f.press("确认并继续授权");
    assert.match(f.text(), /octocat/);
  } finally { f.dispose(); }
});

test("T19 opening a Bot's settings only reads, restoring an exception requires explicit press and triggers no OAuth", async () => {
  const f = fixture();
  try {
    f.setActiveBot(support);
    f.openSettings(support);
    let cliBlocked = true;
    const cli = () => ({ connector: "feishu", label: "test", revision: 5, state: "connected", enabledForBot: !cliBlocked });
    f.setCliHandler(({ action }) => action === "list" ? { action, connections: [cli()] } : { action, connection: cli() });
    let calBlocked = true;
    let previewSeq = 1;
    const previews = new Map();
    f.setAccessHandler(input => {
      if (input.action === "list") {
        if (input.view === "members") {
          return {
            schemaVersion: 1, action: "list", snapshotRevision: 7,
            items: [{
              botId: support.botId, displayName: support.displayName, following: !calBlocked, blocked: calBlocked,
              blockedBy: calBlocked ? "service" : null, effectiveActions: calBlocked ? [] : ["search", "read"],
            }],
          };
        }
        return {
          schemaVersion: 1, action: "list", snapshotRevision: 7,
          items: [{
            target: { app: "google", instance: "default" }, service: "calendar", revision: 7,
            connection: "connected", accountLabel: "test@example.com",
            policy: { service: "calendar", actions: ["search", "read"], resource: { kind: "primary" }, groupRead: false, scheduleRead: false },
            upstream: { state: "verified", labels: ["calendar.events.owned.readonly"] },
            following: calBlocked ? 0 : 1, excluded: calBlocked ? 1 : 0, blocked: calBlocked,
          }],
        };
      }
      if (input.action === "preview") {
        const previewId = `prv_t19_${previewSeq++}`;
        previews.set(previewId, input);
        return {
          schemaVersion: 1, action: "preview", previewId, expiresAt: Date.now() + 60_000, revision: input.expectedRevision,
          before: { kind: "exception", service: input.change.service, botId: input.change.botId, blocked: true },
          after: { kind: "exception", service: input.change.service, botId: input.change.botId, blocked: false },
          affected: { following: 1, excluded: 0, pendingCards: 0, knownSchedules: 0, morePossible: false },
          upstreamAdded: [], requiresAuth: false, preserveExceptions: true,
        };
      }
      if (input.action === "apply") {
        const req = previews.get(input.previewId);
        if (req?.target.app === "feishu") cliBlocked = false;
        if (req?.target.app === "google") calBlocked = false;
        return { schemaVersion: 1, action: "apply", operationId: input.operationId, state: "applied", revision: input.expectedRevision + 1 };
      }
      return { schemaVersion: 1, action: input.action, operationId: input.operationId, state: "applied", revision: 8 };
    });
    await f.flush();
    await f.press("连接应用");
    await f.press("飞书");
    assert.ok(f.cliRequests.every(({ input }) => ["list", "view"].includes(input.action)));
    await f.press("恢复 支持 Bot 访问 飞书");
    assert.equal(f.accessRequests.filter(({ input }) => input.action === "apply").length, 0);
    await f.press("确认恢复访问");
    assert.ok(f.accessRequests.some(({ input }) => input.action === "apply"));
    await f.back();
    await f.press("Google Calendar");
    assert.ok(f.googleRequests.every(({ input }) => input.action === "view"));
    await f.press("支持 Bot 恢复 Google Calendar");
    await f.press("确认变更");
    assert.equal(calBlocked, false);
    assert.deepEqual(f.urls, []);
  } finally { f.dispose(); }
});

test("Feishu (including post-init step) and WeCom CLI screens handle URL and QR challenges without Bot labels", async () => {
  const f = fixture();
  try {
    f.setDirectoryBots([support]);
    f.setActiveBot(support);
    let feishuView = null;
    f.setCliHandler(input => {
      if (input.action === "list") return { action: "list", connections: feishuView ? [feishuView] : [] };
      if (input.action === "view") return { action: "view", connection: input.connector === "feishu" ? feishuView : null };
      if (input.action === "start" && input.connector === "feishu") {
        return {
          action: "start",
          attemptId: "att_fs_1",
          expiresAt: Date.now() + 60_000,
          challenge: { kind: "url", url: "https://open.feishu.cn/page/cli?user_code=INIT-1234" },
        };
      }
      if (input.action === "status" && input.attemptId === "att_fs_1") {
        feishuView = { connector: "feishu", label: "应用已初始化，请继续授权", revision: 1, state: "reauthorize", enabledForBot: false };
        return { action: "status", state: "connected" };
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
    assert.doesNotMatch(f.text(), /当前 Bot/);
    await f.press("连接飞书");
    await f.press("确认并继续授权");
    assert.deepEqual(f.urls, ["https://open.feishu.cn/page/cli?user_code=INIT-1234"]);
    await f.press("检查授权结果");
    assert.match(f.text(), /飞书应用已创建/);
    await f.back();

    await f.press("企业微信");
    await f.press("连接企业微信");
    await f.press("确认并继续授权");
    assert.ok(f.get("企业微信 登录二维码"));
  } finally { f.dispose(); }
});

test("Google entry connects minimal primary Calendar read-only via preview/apply and fences disconnect on unmount", async () => {
  const f = fixture();
  try {
    f.setDirectoryBots([support]);
    f.setActiveBot(support);
    let connected = false, state = "pending", rev = 1;
    let previewSeq = 1;
    const previews = new Map();
    f.setGoogleHandler(input => {
      switch (input.action) {
        case "view": return { action: "view", connection: connected ? { email: "alice@example.com", revision: rev, state: "connected", services: ["calendar"], grantedServices: ["calendar"] } : null };
        case "start":
          assert.ok(typeof input.changeOperationId === "string" && input.changeOperationId.length >= 16);
          return { action: "start", attemptId: "g_1", authorizationUrl: googleUrl, expiresAt: Date.now() + 60_000 };
        case "status": return { action: "status", state };
        default: assert.fail(`unexpected google action ${input.action}`);
      }
    });
    f.setAccessHandler(input => {
      if (input.action === "list") {
        if (input.view === "members") {
          return { schemaVersion: 1, action: "list", snapshotRevision: rev, items: [{ botId: support.botId, displayName: support.displayName, following: true, blocked: false, blockedBy: null, effectiveActions: connected ? ["search", "read"] : [] }] };
        }
        return {
          schemaVersion: 1, action: "list", snapshotRevision: rev,
          items: [
            {
              target: { app: "google", instance: "default" }, service: "calendar", revision: rev,
              connection: connected ? "connected" : "disconnected", accountLabel: connected ? "alice@example.com" : undefined,
              policy: { service: "calendar", actions: connected ? ["search", "read"] : [], resource: { kind: "primary" }, groupRead: false, scheduleRead: false },
              upstream: { state: connected ? "verified" : "unknown", labels: connected ? ["calendar.events.owned.readonly"] : [] },
              following: 1, excluded: 0,
            },
          ],
        };
      }
      if (input.action === "preview") {
        const previewId = `prv_g_${previewSeq++}`;
        previews.set(previewId, input);
        const requiresAuth = input.change.kind === "service";
        return {
          schemaVersion: 1, action: "preview", previewId, expiresAt: Date.now() + 60_000, revision: rev,
          before: input.change.kind === "disconnect"
            ? { connected: true }
            : { kind: "service", policy: { service: "calendar", actions: connected ? ["search", "read"] : [], resource: { kind: "primary" }, groupRead: false, scheduleRead: false } },
          after: input.change.kind === "disconnect"
            ? { connected: false }
            : { kind: "service", policy: input.change.policy },
          affected: { following: 1, excluded: 0, pendingCards: 0, knownSchedules: 0, morePossible: false },
          upstreamAdded: requiresAuth ? ["calendar.events.owned.readonly"] : [], requiresAuth, preserveExceptions: true,
        };
      }
      if (input.action === "apply") {
        const req = previews.get(input.previewId);
        if (req?.change.kind === "disconnect") {
          connected = false;
          rev += 1;
          return { schemaVersion: 1, action: "apply", operationId: input.operationId, state: "applied", revision: rev };
        }
        return { schemaVersion: 1, action: "apply", operationId: input.operationId, state: "needs_auth", revision: rev };
      }
      return { schemaVersion: 1, action: input.action, operationId: input.operationId, state: connected ? "applied" : "pending", revision: rev };
    });

    await f.flush();
    await f.press("Google Calendar");
    assert.match(f.text(), /Google Calendar/);
    assert.match(f.text(), /Gmail/);
    assert.match(f.text(), /Google Drive/);

    // Minimal primary Calendar read-only connect goes through preview -> apply -> start(changeOperationId)
    await f.press("连接 Google 主日历（仅查看）");
    assert.match(f.text(), /calendar\.events\.owned\.readonly/);
    await f.press("继续前往 Google 授权");
    assert.deepEqual(f.urls, [googleUrl]);
    const lastPreview = f.accessRequests.find(r => r.input.action === "preview")?.input;
    assert.equal(lastPreview.change.kind, "service");
    assert.equal(lastPreview.change.policy.service, "calendar");
    assert.deepEqual(lastPreview.change.policy.actions, ["search", "read"]);
    assert.deepEqual(lastPreview.change.policy.resource, { kind: "primary" });

    state = "connected";
    connected = true;
    rev = 2;
    f.appState("background");
    f.appState("active");
    await f.flush();

    assert.match(f.text(), /alice@example\.com/);
    assert.match(f.text(), /仅查看/);

    // Disconnect preview confirmation fenced on unmount
    await f.press("断开 Google 账号");
    await f.back();
    await f.confirm();
    assert.equal(connected, true);
  } finally { f.dispose(); }
});

test("Custom Remote MCP screen validates HTTPS URLs, supports OAuth 2.1 login, tool listing, and account-level delete", async () => {
  const f = fixture();
  try {
    f.setDirectoryBots([support]);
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
        case "delete": {
          const idx = servers.findIndex(s => s.serverId === input.serverId);
          if (idx >= 0) servers.splice(idx, 1);
          return { action: "delete", serverId: input.serverId };
        }
        default: assert.fail(`unexpected mcp action ${input.action}`);
      }
    });

    await f.flush();
    await f.press("管理自定义 MCP");
    await f.press("添加自定义 MCP");

    await f.typeText("MCP 服务名称", "Notion");
    await f.typeText("MCP 服务地址", "http://127.0.0.1:8080/mcp");
    await f.press("保存 MCP 服务");
    assert.match(f.text(), /有效的公网 HTTPS MCP 地址/);
    assert.equal(f.mcpRequests.filter(r => r.input.action === "create").length, 0);

    await f.typeText("MCP 服务地址", "https://mcp.notion.example/mcp");
    await f.press("保存 MCP 服务");
    assert.equal(f.mcpRequests.at(-1).input.action, "create");
    assert.match(f.text(), /待授权登录/);
    assert.doesNotMatch(f.text(), /当前 Bot|在此 Bot 中启用/);

    await f.press("前往授权登录");
    assert.match(f.text(), /变更前/);
    await f.press("确认并前往授权");
    assert.deepEqual(f.urls, [mcpOauthUrl]);
    oauthState = "connected";
    f.appState("background");
    f.appState("active");
    await f.flush();
    assert.match(f.text(), /已就绪/);
    assert.match(f.text(), /create_issue/);

    await f.press("删除 MCP 服务");
    assert.match(f.text(), /变更前/);
    await f.press("确认删除 Notion");
    assert.match(f.text(), /还没有添加自定义 MCP/);
  } finally { f.dispose(); }
});

test("QQ Mail screen validates credentials, connects with space-stripped auth code, tests, and disconnects", async () => {
  const f = fixture();
  try {
    f.setDirectoryBots([support]);
    f.setActiveBot(support);
    let conn = null;
    f.setMailHandler(input => {
      switch (input.action) {
        case "list": return { action: "list", connections: conn ? [conn] : [] };
        case "view": return { action: "view", connection: conn };
        case "connect":
          assert.equal(input.email, "123456@qq.com");
          assert.equal(input.authCode, "abcd1234efgh5678");
          conn = { provider: "qq", email: input.email, revision: 1, state: "connected" };
          return { action: "connect", connection: conn };
        case "test":
          return { action: "test", connection: conn };
        case "disconnect":
          assert.equal(input.revision, conn.revision);
          conn = null;
          return { action: "disconnect", connection: null };
        default: assert.fail(`unexpected mail action ${input.action}`);
      }
    });

    await f.flush();
    assert.equal(f.get("QQ 邮箱").accessibilityValue.text, "连接");
    await f.press("QQ 邮箱");
    assert.match(f.text(), /如何获取 QQ 邮箱授权码/);

    await f.typeText("QQ 邮箱地址", " 123456@QQ.com ");
    await f.typeText("IMAP / SMTP 授权码", "abcd 1234 efgh 5678");
    await f.press("验证并连接 QQ 邮箱");
    assert.match(f.text(), /变更前/);
    assert.equal(f.mailRequests.filter(r => r.input.action === "connect").length, 0);
    await f.press("确认并验证连接");
    assert.match(f.text(), /123456@qq\.com/);
    assert.match(f.text(), /已连接/);

    await f.press("测试连接");
    assert.match(f.text(), /验证正常/);

    await f.press("断开 QQ 邮箱");
    assert.match(f.text(), /已断开连接/);
    await f.press("确认断开 QQ 邮箱");
    assert.match(f.text(), /未连接/);
  } finally { f.dispose(); }
});

test("Official Remote MCP preset catalog supports 1-tap no-auth connect (Context7) and OAuth 2.1 connect (Notion) without duplicating custom MCP", async () => {
  const f = fixture();
  try {
    f.setDirectoryBots([support]);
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
            toolNames: input.authMode === "oauth" ? undefined : ["resolve-library-id", "query-docs"],
          };
          servers.push(server);
          return { action: "create", server };
        }
        case "oauth_start":
          return {
            action: "oauth_start",
            serverId: input.serverId,
            attemptId: "preset_oauth_1",
            authorizationUrl: "https://mcp.notion.com/authorize?state=demo",
            expiresAt: Date.now() + 60_000,
          };
        case "oauth_status":
          if (oauthState === "connected") {
            const idx = servers.findIndex(s => s.url === "https://mcp.notion.com/mcp");
            if (idx >= 0) servers[idx] = { ...servers[idx], revision: 2, state: "ready", toolCount: 4, toolNames: ["search", "fetch"] };
          }
          return { action: "oauth_status", state: oauthState };
        case "delete": {
          const idx = servers.findIndex(s => s.serverId === input.serverId);
          if (idx >= 0) servers.splice(idx, 1);
          return { action: "delete", serverId: input.serverId };
        }
        default: assert.fail(`unexpected mcp action ${input.action}`);
      }
    });

    await f.flush();
    assert.equal(f.get("Context7").accessibilityValue.text, "连接");
    assert.equal(f.get("Notion").accessibilityValue.text, "连接");
    assert.equal(f.get("Vercel").accessibilityValue.text, "连接");
    assert.equal(f.get("DeepWiki").accessibilityValue.text, "连接");

    // No-auth preset Context7 now requires explicit permission preview & confirmation (P1-03)
    await f.press("Context7");
    await f.press("一键连接 Context7");
    assert.match(f.text(), /变更前/);
    await f.press("确认变更");
    assert.match(f.text(), /resolve-library-id/);
    assert.match(f.text(), /已同步 2 个可用工具/);
    await f.back();

    // Hub shows Context7 as connected once (not duplicated under custom MCP)
    assert.equal(f.get("Context7").accessibilityValue.text, "已连接");
    assert.match(f.text(), /已连接 1 个/);

    // OAuth 2.1 connect for Notion preset
    await f.press("Notion");
    await f.press("连接 Notion");
    assert.match(f.text(), /变更前/);
    assert.equal(f.urls.length, 0);
    await f.press("确认并前往授权");
    assert.deepEqual(f.urls, ["https://mcp.notion.com/authorize?state=demo"]);
    oauthState = "connected";
    f.appState("background");
    f.appState("active");
    await f.flush();
    assert.match(f.text(), /已同步 4 个可用工具/);

    await f.press("断开 Notion");
    assert.match(f.text(), /已断开连接/);
    await f.press("确认断开 Notion");
    assert.match(f.text(), /未连接/);
  } finally { f.dispose(); }
});

test("CET-079 Rework P1 #5: custom MCP & preset MCP delete/OAuth use connector_access revision (not config revision) with zero connector/conflict", async () => {
  const f = fixture();
  try {
    f.setDirectoryBots([support]);
    f.setActiveBot(support);
    const customServer = {
      serverId: "mcp_custom_rev_mismatch",
      name: "Internal Docs",
      url: "https://mcp.internal.example/mcp",
      authMode: "bearer",
      revision: 1, // Config revision is 1
      state: "ready",
      enabledForBot: true,
      toolCount: 1,
      toolNames: ["search_docs"],
    };
    const presetServer = {
      serverId: "mcp_preset_rev_mismatch",
      name: "Context7",
      url: "https://mcp.context7.com/mcp",
      authMode: "none",
      revision: 1, // Config revision is 1
      state: "ready",
      enabledForBot: true,
      toolCount: 2,
      toolNames: ["resolve-library-id", "query-docs"],
    };
    const servers = [customServer, presetServer];
    const accessRevisions = new Map([
      [customServer.serverId, 2], // Access policy revision is 2!
      [presetServer.serverId, 4], // Access policy revision is 4!
    ]);
    let seq = 1;
    const previews = new Map();

    f.setMcpHandler(input => {
      if (input.action === "list") return { action: "list", servers: [...servers] };
      assert.fail(`unexpected mcp action ${input.action}`);
    });
    f.setAccessHandler(input => {
      if (input.action === "list") {
        if (input.view === "members") {
          return {
            schemaVersion: 1, action: "list", snapshotRevision: 4,
            items: [{ botId: support.botId, displayName: support.displayName, following: true, blocked: false, blockedBy: null, effectiveActions: ["read"] }],
          };
        }
        return {
          schemaVersion: 1, action: "list", snapshotRevision: 4,
          items: servers.map(s => ({
            target: { app: "mcp", instance: s.serverId },
            service: "mcp",
            revision: accessRevisions.get(s.serverId) ?? 1,
            connection: "connected",
            instanceLabel: s.name,
            policy: { service: "mcp", actions: ["read"], resource: { kind: "account" }, groupRead: false, scheduleRead: false },
            upstream: { state: "verified", labels: ["mcp"] },
            following: 1, excluded: 0,
          })),
        };
      }
      if (input.action === "preview") {
        const expected = accessRevisions.get(input.target.instance);
        if (input.expectedRevision !== expected) {
          throw new BotError("connector/conflict", `Expected revision ${expected}, got ${input.expectedRevision}`);
        }
        const previewId = `prv_mcp5_${seq++}`;
        previews.set(previewId, input);
        return {
          schemaVersion: 1, action: "preview", previewId, expiresAt: Date.now() + 60_000, revision: expected,
          before: { connected: true }, after: { connected: false },
          affected: { following: 1, excluded: 0, pendingCards: 0, knownSchedules: 0, morePossible: false },
          upstreamAdded: [], requiresAuth: false, preserveExceptions: true,
        };
      }
      if (input.action === "apply") {
        const req = previews.get(input.previewId);
        const idx = servers.findIndex(s => s.serverId === req.target.instance);
        if (idx >= 0) servers.splice(idx, 1);
        return { schemaVersion: 1, action: "apply", operationId: input.operationId, state: "applied", revision: input.expectedRevision + 1 };
      }
      return { schemaVersion: 1, action: input.action, operationId: input.operationId, state: "applied", revision: 5 };
    });

    await f.flush();
    // 1. Delete custom MCP: must send expectedRevision=2 (NOT server.revision=1)
    await f.press("管理自定义 MCP");
    await f.press("Internal Docs");
    await f.press("删除 MCP 服务");
    const customPreview = f.accessRequests.find(r => r.input.action === "preview" && r.input.target.instance === customServer.serverId);
    assert.equal(customPreview.input.expectedRevision, 2);
    await f.press("确认删除 Internal Docs");
    assert.match(f.text(), /已删除 Internal Docs/);
    await f.back();

    // 2. Disconnect preset MCP: must send expectedRevision=4 (NOT server.revision=1)
    await f.press("Context7");
    await f.press("断开 Context7");
    const presetPreview = f.accessRequests.find(r => r.input.action === "preview" && r.input.target.instance === presetServer.serverId);
    assert.equal(presetPreview.input.expectedRevision, 4);
    await f.press("确认断开 Context7");
    assert.match(f.text(), /已断开 Context7/);
  } finally { f.dispose(); }
});

test("CET-079 Rework P1 #7 & #8: full permission management across QQ Mail, GitHub, Feishu, WeCom, MCP, Google whole-app (*) exception, before/after diff & pendingCards", async () => {
  const f = fixture();
  try {
    f.setDirectoryBots([support, research]);
    f.setActiveBot(support);
    f.openSettings(support);
    let googleRev = 2;
    let googleAppBlocked = false;
    let githubRev = 2;
    let githubPolicy = { service: "github", actions: ["list", "view"], resource: { kind: "account" }, groupRead: false, scheduleRead: false };
    let qqRev = 2;
    let qqPolicy = { service: "mail", actions: ["list_folders", "list", "search", "read"], resource: { kind: "account" }, groupRead: false, scheduleRead: false };
    let feishuRev = 2;
    let wecomRev = 2;
    let seq = 1;
    const previews = new Map();

    f.setGoogleHandler(input => {
      if (input.action === "view") {
        return { action: "view", connection: { email: "alice@example.com", revision: googleRev, state: "connected", services: ["calendar", "drive"], grantedServices: ["calendar", "drive"] } };
      }
      assert.fail(`unexpected google action ${input.action}`);
    });
    f.setMailHandler(input => {
      const conn = { provider: "qq", email: "123456@qq.com", revision: 1, state: "connected" };
      if (input.action === "list") return { action: "list", connections: [conn] };
      if (input.action === "view") return { action: "view", connection: conn };
      assert.fail(`unexpected mail action ${input.action}`);
    });
    f.setCliHandler(input => {
      const conns = [
        { connector: "github", label: "octocat", revision: 1, state: "connected", enabledForBot: true },
        { connector: "feishu", label: "lark-user", revision: 1, state: "connected", enabledForBot: true },
        { connector: "wecom", label: "wecom-user", revision: 1, state: "connected", enabledForBot: true },
      ];
      if (input.action === "list") return { action: "list", connections: conns };
      if (input.action === "view") return { action: "view", connection: conns.find(c => c.connector === input.connector) ?? null };
      assert.fail(`unexpected cli action ${input.action}`);
    });

    f.setAccessHandler(input => {
      if (input.action === "list") {
        if (input.view === "members") {
          const blocked = input.target.app === "google" ? googleAppBlocked : false;
          return {
            schemaVersion: 1, action: "list", snapshotRevision: 9,
            items: [
              { botId: support.botId, displayName: support.displayName, following: !blocked, blocked, blockedBy: blocked ? "app" : null, effectiveActions: blocked ? [] : ["read"] },
              { botId: research.botId, displayName: research.displayName, following: true, blocked: false, blockedBy: null, effectiveActions: ["read"] },
            ],
          };
        }
        return {
          schemaVersion: 1, action: "list", snapshotRevision: 9,
          items: [
            {
              target: { app: "google", instance: "default" }, service: "calendar", revision: googleRev,
              connection: "connected", accountLabel: "alice@example.com",
              policy: { service: "calendar", actions: ["search", "read"], resource: { kind: "primary" }, groupRead: false, scheduleRead: false },
              upstream: { state: "verified", labels: ["calendar.events.owned.readonly"] },
              following: googleAppBlocked ? 1 : 2, excluded: googleAppBlocked ? 1 : 0, blocked: googleAppBlocked, blockedBy: googleAppBlocked ? "app" : undefined,
            },
            {
              target: { app: "google", instance: "default" }, service: "drive", revision: googleRev,
              connection: "connected", accountLabel: "alice@example.com",
              policy: { service: "drive", actions: ["search", "read"], resource: { kind: "selected", ids: ["folder_ok"] }, groupRead: false, scheduleRead: false },
              upstream: { state: "verified", labels: ["drive.readonly"] },
              following: googleAppBlocked ? 1 : 2, excluded: googleAppBlocked ? 1 : 0, blocked: googleAppBlocked,
            },
            {
              target: { app: "qq", instance: "default" }, service: "mail", revision: qqRev,
              connection: "connected", accountLabel: "123456@qq.com",
              policy: qqPolicy, upstream: { state: "verified", labels: ["imap", "smtp"] },
              following: 2, excluded: 0,
            },
            {
              target: { app: "github", instance: "default" }, service: "github", revision: githubRev,
              connection: "connected", accountLabel: "octocat",
              policy: githubPolicy, upstream: { state: "verified", labels: ["repo"] },
              following: 2, excluded: 0,
            },
            {
              target: { app: "feishu", instance: "default" }, service: "calendar", revision: feishuRev,
              connection: "connected", accountLabel: "lark-user",
              policy: { service: "calendar", actions: ["search", "read"], resource: { kind: "primary" }, groupRead: false, scheduleRead: false },
              upstream: { state: "verified", labels: ["calendar"] },
              following: 2, excluded: 0,
            },
            {
              target: { app: "wecom", instance: "default" }, service: "doc", revision: wecomRev,
              connection: "connected", accountLabel: "wecom-user",
              policy: { service: "doc", actions: ["search", "read"], resource: { kind: "account" }, groupRead: false, scheduleRead: false },
              upstream: { state: "verified", labels: ["doc"] },
              following: 2, excluded: 0,
            },
          ],
        };
      }
      if (input.action === "preview") {
        const previewId = `prv_p78_${seq++}`;
        previews.set(previewId, input);
        const before = input.change.kind === "exception"
          ? { kind: "exception", service: input.change.service, botId: input.change.botId, blocked: !input.change.blocked }
          : input.target.app === "github"
            ? { kind: "service", policy: githubPolicy }
            : { kind: "service", policy: qqPolicy };
        const after = input.change.kind === "exception"
          ? { kind: "exception", service: input.change.service, botId: input.change.botId, blocked: input.change.blocked }
          : { kind: "service", policy: input.change.policy };
        return {
          schemaVersion: 1, action: "preview", previewId, expiresAt: Date.now() + 60_000, revision: input.expectedRevision,
          before, after,
          affected: { following: 2, excluded: 0, pendingCards: 3, knownSchedules: 1, morePossible: false },
          upstreamAdded: [], requiresAuth: false, preserveExceptions: true,
        };
      }
      if (input.action === "apply") {
        const req = previews.get(input.previewId);
        if (req.target.app === "google" && req.change.kind === "exception" && req.change.service === "*") {
          googleAppBlocked = req.change.blocked;
          googleRev += 1;
        }
        if (req.target.app === "github" && req.change.kind === "service") {
          githubPolicy = req.change.policy;
          githubRev += 1;
        }
        return { schemaVersion: 1, action: "apply", operationId: input.operationId, state: "applied", revision: input.expectedRevision + 1 };
      }
      return { schemaVersion: 1, action: input.action, operationId: input.operationId, state: "applied", revision: 10 };
    });

    await f.flush();
    await f.press("连接应用");
    // Bot -> Apps effective summary card visible on hub!
    assert.match(f.text(), /「支持 Bot」当前有效权限/);

    // 1. Google whole-app (*) single-Bot exception + Drive update_file disabled notice
    await f.press("Google Calendar");
    await f.press("支持 Bot 整应用关闭");
    assert.match(f.text(), /变更前/);
    assert.match(f.text(), /变更后/);
    assert.match(f.text(), /3 笔/);
    assert.match(f.text(), /有 3 笔待确认审批将因此失效/);
    // Zero apply before confirmation!
    assert.equal(f.accessRequests.filter(r => r.input.action === "apply").length, 0);
    await f.press("确认执行");
    assert.equal(googleAppBlocked, true);
    const appExcPreview = f.accessRequests.find(r => r.input.action === "preview" && r.input.target.app === "google");
    assert.equal(appExcPreview.input.change.service, "*");
    assert.equal(appExcPreview.input.change.blocked, true);

    // Check Google Drive does NOT offer update_file and explains why
    await f.press("Google Drive");
    assert.match(f.text(), /覆盖更新文件（已禁用）/);
    assert.match(f.text(), /If-Match/);
    await f.back();
    await f.back();

    // 2. GitHub permission manager: enable create_issue + selected repo allowlist + preview before apply
    await f.press("GitHub");
    assert.match(f.text(), /获权 Bot 与单 Bot 例外/);
    await f.press("编辑服务权限与写入开关");
    await f.toggle("创建 Issue（逐次确认）", true);
    await f.toggle("仅限定指定仓库", true);
    await f.typeText("限定仓库列表", "acme/cetus");
    await f.press("预览权限变更");
    assert.match(f.text(), /变更前/);
    assert.match(f.text(), /变更后/);
    assert.match(f.text(), /3 笔/);
    assert.equal(f.accessRequests.filter(r => r.input.action === "apply" && r.input.expectedRevision === 2).length, 1); // only Google's earlier apply
    await f.press("确认变更");
    assert.deepEqual(githubPolicy.resource, { kind: "selected", ids: ["acme/cetus"] });
    assert.ok(githubPolicy.actions.includes("create_issue"));
    await f.back();

    // 3. QQ Mail permission manager shows disabled-delete explanation & two-way Bot list
    await f.press("QQ 邮箱");
    assert.match(f.text(), /删除邮件保持禁用/);
    assert.match(f.text(), /获权 Bot 与单 Bot 例外/);
    await f.back();

    // 4. Feishu shows multi-service tabs (日历/Google Drive->云文档/消息)
    await f.press("飞书");
    assert.match(f.text(), /按服务管理权限/);
    assert.match(f.text(), /日历/);
    assert.match(f.text(), /消息/);
    assert.match(f.text(), /获权 Bot 与单 Bot 例外/);
    await f.back();

    // 5. WeCom shows read-only doc & write-disabled note
    await f.press("企业微信");
    assert.match(f.text(), /企业微信写操作保持禁用/);
    assert.match(f.text(), /获权 Bot 与单 Bot 例外/);
  } finally { f.dispose(); }
});

test("CET-079 Rework P1 #9: settings operationId persists in KeyValueStore across network error and process restart, reconciles via status", async () => {
  const sharedPersistedMap = new Map();
  let capturedOperationId = null;
  let applyAttempts = 0;

  // Phase 1: apply fails with network disconnect -> MUST NOT wipe persisted operationId!
  const f1 = fixture({ opStoreMap: sharedPersistedMap });
  try {
    f1.setDirectoryBots([support]);
    f1.setActiveBot(support);
    f1.setMailHandler(input => {
      const conn = { provider: "qq", email: "123456@qq.com", revision: 1, state: "connected" };
      return input.action === "list" ? { action: "list", connections: [conn] } : { action: "view", connection: conn };
    });
    f1.setAccessHandler(input => {
      if (input.action === "list") {
        if (input.view === "members") {
          return { schemaVersion: 1, action: "list", snapshotRevision: 2, items: [{ botId: support.botId, displayName: support.displayName, following: true, blocked: false, blockedBy: null, effectiveActions: ["read"] }] };
        }
        return {
          schemaVersion: 1, action: "list", snapshotRevision: 2,
          items: [{
            target: { app: "qq", instance: "default" }, service: "mail", revision: 2,
            connection: "connected", accountLabel: "123456@qq.com",
            policy: { service: "mail", actions: ["list_folders", "list", "search", "read"], resource: { kind: "account" }, groupRead: false, scheduleRead: false },
            upstream: { state: "verified", labels: ["imap"] },
            following: 1, excluded: 0,
          }],
        };
      }
      if (input.action === "preview") {
        return {
          schemaVersion: 1, action: "preview", previewId: "prv_net_1", expiresAt: Date.now() + 60_000, revision: 2,
          before: { connected: true }, after: { connected: false },
          affected: { following: 1, excluded: 0, pendingCards: 0, knownSchedules: 0, morePossible: false },
          upstreamAdded: [], requiresAuth: false, preserveExceptions: true,
        };
      }
      if (input.action === "apply") {
        applyAttempts += 1;
        capturedOperationId = input.operationId;
        throw new BotError("transport/idle-timeout", "network dropped mid-flight");
      }
      assert.fail(`unexpected access action ${input.action}`);
    });

    await f1.flush();
    await f1.press("QQ 邮箱");
    await f1.press("断开 QQ 邮箱");
    await f1.press("确认断开 QQ 邮箱");
    assert.equal(applyAttempts, 1);
    assert.ok(capturedOperationId && capturedOperationId.startsWith("op_"));
    // Persisted storage MUST still contain the operationId after network failure!
    const rawStored = sharedPersistedMap.get(connectorAccessHelpers.CONNECTOR_PENDING_OPS_STORAGE_KEY);
    assert.ok(rawStored && rawStored.includes(capturedOperationId), "operationId must stay persisted after network error");
  } finally { f1.dispose(); }

  // Phase 2: simulate process restart by clearing the ACTUAL in-memory identity (alice/node1) and asserting cache is empty!
  connectorAccessHelpers.clearPendingConnectorOp("alice", "node1", { app: "qq", instance: "default" });
  assert.equal(
    connectorAccessHelpers.getPendingConnectorOp("alice", "node1", { app: "qq", instance: "default" }),
    null,
    "in-memory cache for alice/node1 must be empty before simulated restart",
  );
  const f2 = fixture({ opStoreMap: sharedPersistedMap });
  try {
    f2.setDirectoryBots([support]);
    f2.setActiveBot(support);
    let reconciledOpId = null;
    f2.setMailHandler(input => {
      return input.action === "list" ? { action: "list", connections: [] } : { action: "view", connection: null };
    });
    f2.setAccessHandler(input => {
      if (input.action === "list") return { schemaVersion: 1, action: "list", snapshotRevision: 3, items: [] };
      if (input.action === "status") {
        reconciledOpId = input.operationId;
        return { schemaVersion: 1, action: "status", operationId: input.operationId, state: "applied", revision: 3 };
      }
      assert.fail(`unexpected access action after restart: ${input.action}`);
    });

    await f2.flush();
    await f2.press("QQ 邮箱");
    // Recovery banner MUST appear automatically from KeyValueStore after restart!
    assert.match(f2.text(), /有未核实的权限变更/);
    await f2.press("核实原操作结果");
    assert.equal(reconciledOpId, capturedOperationId);
    assert.match(f2.text(), /原权限变更已核实生效/);
    // Once terminal state ("applied") is verified, persisted entry is cleanly cleared
    assert.equal(sharedPersistedMap.get(connectorAccessHelpers.CONNECTOR_PENDING_OPS_STORAGE_KEY), undefined);
  } finally { f2.dispose(); }
});

test("CET-079 R2 P1-02: Google screen and ConnectorAccessPanel handle blockedBy='both' (dual block), restore app with blocked:false while preserving service block", async () => {
  const f = fixture();
  try {
    f.setDirectoryBots([support, research]);
    f.setActiveBot(support);
    let googleState = { appBlocked: true, svcBlocked: true };
    let githubState = { appBlocked: true, svcBlocked: true };
    let seq = 1;
    const previews = new Map();

    const blockedByOf = st => st.appBlocked && st.svcBlocked ? "both" : st.appBlocked ? "app" : st.svcBlocked ? "service" : null;

    f.setGoogleHandler(input => {
      if (input.action === "view") {
        return { action: "view", connection: { email: "alice@example.com", revision: 2, state: "connected", services: ["calendar"], grantedServices: ["calendar"] } };
      }
      assert.fail(`unexpected google action ${input.action}`);
    });
    f.setCliHandler(input => {
      const conn = { connector: "github", label: "octocat", revision: 2, state: "connected", enabledForBot: false };
      return input.action === "list" ? { action: "list", connections: [conn] } : { action: "view", connection: conn };
    });
    f.setAccessHandler(input => {
      if (input.action === "list") {
        if (input.view === "members") {
          const st = input.target.app === "google" ? googleState : githubState;
          const bb = blockedByOf(st);
          return {
            schemaVersion: 1, action: "list", snapshotRevision: 3,
            items: [
              { botId: support.botId, displayName: support.displayName, following: bb === null, blocked: bb !== null, blockedBy: bb, effectiveActions: bb === null ? ["read"] : [] },
              { botId: research.botId, displayName: research.displayName, following: true, blocked: false, blockedBy: null, effectiveActions: ["read"] },
            ],
          };
        }
        return {
          schemaVersion: 1, action: "list", snapshotRevision: 3,
          items: [
            {
              target: { app: "google", instance: "default" }, service: "calendar", revision: 3,
              connection: "connected", accountLabel: "alice@example.com",
              policy: { service: "calendar", actions: ["search", "read"], resource: { kind: "primary" }, groupRead: false, scheduleRead: false },
              upstream: { state: "verified", labels: ["calendar.events.owned.readonly"] },
              following: 1, excluded: 1,
            },
            {
              target: { app: "github", instance: "default" }, service: "github", revision: 3,
              connection: "connected", accountLabel: "octocat",
              policy: { service: "github", actions: ["list", "view"], resource: { kind: "account" }, groupRead: false, scheduleRead: false },
              upstream: { state: "verified", labels: ["repo"] },
              following: 1, excluded: 1,
            },
          ],
        };
      }
      if (input.action === "preview") {
        const previewId = `prv_both_${seq++}`;
        previews.set(previewId, input);
        return {
          schemaVersion: 1, action: "preview", previewId, expiresAt: Date.now() + 60_000, revision: input.expectedRevision,
          before: { kind: "exception", service: input.change.service, botId: input.change.botId, blocked: !input.change.blocked },
          after: { kind: "exception", service: input.change.service, botId: input.change.botId, blocked: input.change.blocked },
          affected: { following: 1, excluded: 1, pendingCards: 0, knownSchedules: 0, morePossible: false },
          upstreamAdded: [], requiresAuth: false, preserveExceptions: true,
        };
      }
      if (input.action === "apply") {
        const req = previews.get(input.previewId);
        const st = req.target.app === "google" ? googleState : githubState;
        if (req.change.service === "*") st.appBlocked = req.change.blocked;
        else st.svcBlocked = req.change.blocked;
        return { schemaVersion: 1, action: "apply", operationId: input.operationId, state: "applied", revision: input.expectedRevision + 1 };
      }
      return { schemaVersion: 1, action: input.action, operationId: input.operationId, state: "applied", revision: 4 };
    });

    await f.flush();

    // 1. Google screen with blockedBy="both": must show "支持 Bot 恢复整应用" and send blocked:false while preserving svcBlocked=true!
    await f.press("Google Calendar");
    await f.press("支持 Bot 恢复整应用");
    const googleAppRestorePreview = f.accessRequests.filter(r => r.input.action === "preview" && r.input.target.app === "google").at(-1);
    assert.deepEqual(googleAppRestorePreview.input.change, { kind: "exception", service: "*", botId: support.botId, blocked: false });
    await f.press("确认变更");
    assert.equal(googleState.appBlocked, false);
    assert.equal(googleState.svcBlocked, true, "restoring whole-app must preserve original service exception");
    // Now blockedBy="service", so UI must offer "支持 Bot 恢复 Google Calendar"
    assert.ok(f.lookup("支持 Bot 恢复 Google Calendar"), "service restore button must remain available after whole-app restore");
    await f.back();

    // 2. ConnectorAccessPanel (GitHub) with blockedBy="both": must show "支持 Bot 恢复整应用" and send blocked:false while preserving svcBlocked=true!
    await f.press("GitHub");
    await f.press("支持 Bot 恢复整应用");
    const ghAppRestorePreview = f.accessRequests.filter(r => r.input.action === "preview" && r.input.target.app === "github").at(-1);
    assert.deepEqual(ghAppRestorePreview.input.change, { kind: "exception", service: "*", botId: support.botId, blocked: false });
    await f.press("确认变更");
    assert.equal(githubState.appBlocked, false);
    assert.equal(githubState.svcBlocked, true, "restoring whole-app on ConnectorAccessPanel must preserve service exception");
    assert.ok(f.lookup("支持 Bot 恢复GitHub"), "service restore button must appear when blockedBy transitions from both to service");
  } finally { f.dispose(); }
});

test("CET-079 R2 P1-03 App: static custom MCP (bearer) and no-auth preset (Context7) require preview+apply; cancel leaves policy empty and Bot unauthorized", async () => {
  const f = fixture();
  try {
    f.setDirectoryBots([support]);
    f.setActiveBot(support);
    const servers = [];
    const policies = new Map(); // serverId -> actions[]
    let failVerification = true;
    let seq = 1;
    const previews = new Map();

    f.setMcpHandler(input => {
      if (input.action === "list") {
        return {
          action: "list",
          servers: servers.map(s => (policies.get(s.serverId) ?? []).length > 0
            ? { ...s, state: "ready", enabledForBot: true, toolCount: 1, toolNames: ["read_doc"] } : s),
        };
      }
      if (input.action === "create") {
        const server = {
          serverId: `mcp_static_${seq++}`,
          name: input.name,
          url: input.url,
          authMode: input.authMode,
          revision: 1,
          state: "needs_auth",
          enabledForBot: false,
          toolCount: null,
        };
        servers.push(server);
        policies.set(server.serverId, []);
        return { action: "create", server };
      }
      assert.fail(`unexpected mcp action ${input.action}`);
    });
    f.setAccessHandler(input => {
      if (input.action === "list") {
        if (input.view === "members") {
          const actions = policies.get(input.target.instance) ?? [];
          return {
            schemaVersion: 1, action: "list", snapshotRevision: 2,
            items: [{ botId: support.botId, displayName: support.displayName, following: true, blocked: false, blockedBy: null, effectiveActions: actions }],
          };
        }
        return {
          schemaVersion: 1, action: "list", snapshotRevision: 2,
          items: servers.map(s => ({
            target: { app: "mcp", instance: s.serverId }, service: "mcp", revision: 1,
            connection: "connected", instanceLabel: s.name,
            policy: { service: "mcp", actions: policies.get(s.serverId) ?? [], resource: { kind: "account" }, groupRead: false, scheduleRead: false },
            upstream: { state: "verified", labels: [`MCP ${s.authMode}`] },
            following: 1, excluded: 0,
          })),
        };
      }
      if (input.action === "preview") {
        const previewId = `prv_static_${seq++}`;
        previews.set(previewId, input);
        const cur = policies.get(input.target.instance) ?? [];
        return {
          schemaVersion: 1, action: "preview", previewId, expiresAt: Date.now() + 60_000, revision: input.expectedRevision,
          before: { kind: "service", policy: { service: "mcp", actions: cur, resource: { kind: "account" }, groupRead: false, scheduleRead: false } },
          after: { kind: "service", policy: input.change.policy },
          affected: { following: 1, excluded: 0, pendingCards: 0, knownSchedules: 0, morePossible: false },
          upstreamAdded: [], requiresAuth: false, preserveExceptions: true,
        };
      }
      if (input.action === "apply") {
        const req = previews.get(input.previewId);
        if (failVerification) {
          failVerification = false;
          return { schemaVersion: 1, action: "apply", operationId: input.operationId, state: "failed", code: "capability/unavailable" };
        }
        policies.set(req.target.instance, [...req.change.policy.actions]);
        return { schemaVersion: 1, action: "apply", operationId: input.operationId, state: "applied", revision: input.expectedRevision + 1 };
      }
      return { schemaVersion: 1, action: input.action, operationId: input.operationId, state: "applied", revision: 2 };
    });

    await f.flush();

    // 1. Preset no-auth Context7: click connect -> shows preview card; BEFORE confirm policy is empty!
    await f.press("Context7");
    await f.press("一键连接 Context7");
    const c7Id = servers.find(s => s.name === "Context7")?.serverId;
    assert.ok(c7Id);
    assert.match(f.text(), /变更前/);
    assert.deepEqual(policies.get(c7Id), [], "preset no-auth MCP must remain unauthorized before preview confirmation");
    // Cancel preview -> STILL unauthorized!
    await f.press("返回修改");
    assert.deepEqual(policies.get(c7Id), [], "cancelling preview must keep preset MCP unauthorized");
    assert.match(f.text(), /已登记 · 待开启权限/);
    await f.press("开启只读权限");
    await f.press("确认变更");
    assert.deepEqual(policies.get(c7Id), []);
    assert.doesNotMatch(f.text(), /只读权限已生效/);
    // Re-open preview and confirm -> now read policy is applied!
    await f.press("开启只读权限");
    await f.press("确认变更");
    assert.deepEqual(policies.get(c7Id), ["read"]);
    await f.back();

    // 2. Custom static bearer MCP: save form -> shows preview card; cancel leaves unauthorized; confirm enables read!
    await f.press("管理自定义 MCP");
    await f.press("添加自定义 MCP");
    await f.press("鉴权方式 Bearer Token");
    await f.typeText("MCP 服务名称", "Internal Wiki");
    await f.typeText("MCP 服务地址", "https://wiki.internal.example/mcp");
    await f.typeText("MCP Bearer Token", "tok_123456");
    await f.press("保存并连接");
    const wikiId = servers.find(s => s.name === "Internal Wiki")?.serverId;
    assert.ok(wikiId);
    assert.match(f.text(), /变更前/);
    assert.match(f.text(), /确认后.*凭据连接 MCP 服务/);
    assert.deepEqual(policies.get(wikiId), [], "static custom MCP must remain unauthorized before preview confirmation");
    await f.press("返回修改");
    assert.deepEqual(policies.get(wikiId), [], "cancelling preview must keep static custom MCP unauthorized");
    assert.match(f.text(), /已登记 · 待开启权限/);
    await f.press("开启只读权限");
    await f.press("确认变更");
    assert.deepEqual(policies.get(wikiId), ["read"]);
  } finally { f.dispose(); }
});

test("CET-079 R2 P1-04: pending op blocks duplicate apply & preserves original operationId across conflict; storage.set failure blocks apply", async () => {
  // Part A: transport/idle-timeout closes preview, shows recovery banner, blocks duplicate apply, and never lets mismatched opId wipe original!
  const sharedMap = new Map();
  let applyCount = 0;
  let firstOpId = null;
  const f1 = fixture({ opStoreMap: sharedMap });
  try {
    f1.setDirectoryBots([support]);
    f1.setActiveBot(support);
    const conn = { provider: "qq", email: "123456@qq.com", revision: 1, state: "connected" };
    f1.setMailHandler(input => input.action === "list" ? { action: "list", connections: [conn] } : { action: "view", connection: conn });
    f1.setAccessHandler(input => {
      if (input.action === "list") {
        if (input.view === "members") {
          return { schemaVersion: 1, action: "list", snapshotRevision: 2, items: [{ botId: support.botId, displayName: support.displayName, following: true, blocked: false, blockedBy: null, effectiveActions: ["read"] }] };
        }
        return {
          schemaVersion: 1, action: "list", snapshotRevision: 2,
          items: [{
            target: { app: "qq", instance: "default" }, service: "mail", revision: 2,
            connection: "connected", accountLabel: "123456@qq.com",
            policy: { service: "mail", actions: ["list_folders", "list", "search", "read"], resource: { kind: "account" }, groupRead: false, scheduleRead: false },
            upstream: { state: "verified", labels: ["imap"] },
            following: 1, excluded: 0,
          }],
        };
      }
      if (input.action === "preview") {
        return {
          schemaVersion: 1, action: "preview", previewId: "prv_dup_1", expiresAt: Date.now() + 60_000, revision: 2,
          before: { connected: true }, after: { connected: false },
          affected: { following: 1, excluded: 0, pendingCards: 0, knownSchedules: 0, morePossible: false },
          upstreamAdded: [], requiresAuth: false, preserveExceptions: true,
        };
      }
      if (input.action === "apply") {
        applyCount += 1;
        if (applyCount === 1) {
          firstOpId = input.operationId;
          throw new BotError("transport/idle-timeout", "dropped");
        }
        throw new BotError("connector/conflict", "stale revision");
      }
      assert.fail(`unexpected ${input.action}`);
    });

    await f1.flush();
    await f1.press("QQ 邮箱");
    await f1.press("断开 QQ 邮箱");
    await f1.press("确认断开 QQ 邮箱");
    assert.equal(applyCount, 1);
    assert.ok(firstOpId);
    // Confirm button must NOT stay active to permit a duplicate apply!
    assert.equal(f1.lookup("确认断开 QQ 邮箱"), undefined, "preview confirm button must close after unknown apply error");
    assert.match(f1.text(), /有未核实的权限变更/, "recovery card must appear immediately while unresolved op exists");

    // Direct re-invocation of applyConfirmedPreview while pendingOp exists MUST refuse with ZERO extra apply RPCs and keep original opId!
    await assert.rejects(
      () => connectorAccessHelpers.applyConfirmedPreview(
        f1.botStore,
        f1.botStore.getSnapshot().active.context,
        {
          target: { app: "qq", instance: "default" },
          preview: {
            schemaVersion: 1, action: "preview", previewId: "prv_dup_2", expiresAt: Date.now() + 60_000, revision: 2,
            before: { connected: true }, after: { connected: false },
            affected: { following: 1, excluded: 0, pendingCards: 0, knownSchedules: 0, morePossible: false },
            upstreamAdded: [], requiresAuth: false, preserveExceptions: true,
          },
        },
      ),
      err => err instanceof BotError && err.code === "connector/conflict",
    );
    assert.equal(applyCount, 1, "must never send a second apply while original operationId is unresolved");
    const storedAfter = sharedMap.get(connectorAccessHelpers.CONNECTOR_PENDING_OPS_STORAGE_KEY);
    assert.ok(storedAfter && storedAfter.includes(firstOpId), "original operationId must still be persisted");

    // Mismatched delete must NOT wipe original operationId!
    await connectorAccessHelpers.deletePendingConnectorOp(f1.opStorage, "alice", "node1", { app: "qq", instance: "default" }, "op_wrong_id");
    assert.ok(sharedMap.get(connectorAccessHelpers.CONNECTOR_PENDING_OPS_STORAGE_KEY)?.includes(firstOpId));
    // Cleanup for Part B
    await connectorAccessHelpers.deletePendingConnectorOp(f1.opStorage, "alice", "node1", { app: "qq", instance: "default" }, firstOpId);
  } finally { f1.dispose(); }

  // Part B: storage.set throwing MUST block outbound apply (0 apply calls)!
  let partBApplies = 0;
  const failingStorage = {
    get: async () => null,
    set: async () => { throw new Error("KeyValueStore write failed"); },
    delete: async () => {},
  };
  const f2 = fixture({ opStorage: failingStorage });
  try {
    f2.setDirectoryBots([support]);
    f2.setActiveBot(support);
    const conn = { provider: "qq", email: "123456@qq.com", revision: 1, state: "connected" };
    f2.setMailHandler(input => input.action === "list" ? { action: "list", connections: [conn] } : { action: "view", connection: conn });
    f2.setAccessHandler(input => {
      if (input.action === "list") {
        if (input.view === "members") {
          return { schemaVersion: 1, action: "list", snapshotRevision: 2, items: [{ botId: support.botId, displayName: support.displayName, following: true, blocked: false, blockedBy: null, effectiveActions: ["read"] }] };
        }
        return {
          schemaVersion: 1, action: "list", snapshotRevision: 2,
          items: [{
            target: { app: "qq", instance: "default" }, service: "mail", revision: 2,
            connection: "connected", accountLabel: "123456@qq.com",
            policy: { service: "mail", actions: ["list_folders", "list", "search", "read"], resource: { kind: "account" }, groupRead: false, scheduleRead: false },
            upstream: { state: "verified", labels: ["imap"] },
            following: 1, excluded: 0,
          }],
        };
      }
      if (input.action === "preview") {
        return {
          schemaVersion: 1, action: "preview", previewId: "prv_fail_store", expiresAt: Date.now() + 60_000, revision: 2,
          before: { connected: true }, after: { connected: false },
          affected: { following: 1, excluded: 0, pendingCards: 0, knownSchedules: 0, morePossible: false },
          upstreamAdded: [], requiresAuth: false, preserveExceptions: true,
        };
      }
      if (input.action === "apply") {
        partBApplies += 1;
        return { schemaVersion: 1, action: "apply", operationId: input.operationId, state: "applied", revision: 3 };
      }
      assert.fail(`unexpected ${input.action}`);
    });

    await f2.flush();
    await f2.press("QQ 邮箱");
    await f2.press("断开 QQ 邮箱");
    await f2.press("确认断开 QQ 邮箱");
    assert.equal(partBApplies, 0, "storage.set failure MUST block outbound apply");
    assert.match(f2.text(), /无法保存权限变更记录/);
  } finally { f2.dispose(); }
});

function pendingOpsFixture(t, accountId) {
  const context = fullContext({ accountId });
  const calls = [];
  const rows = new Map();
  const storage = {
    get: async key => rows.get(key) ?? null,
    set: async (key, value) => { rows.set(key, value); },
    delete: async key => { rows.delete(key); },
  };
  const store = {
    getConnectorOpStorage: () => storage,
    async connectorAccess(_context, request) {
      calls.push(request);
      throw new BotError("transport/idle-timeout", "lost reply");
    },
  };
  const targets = new Set();
  const reset = () => {
    for (const target of targets) connectorAccessHelpers.clearPendingConnectorOp(accountId, context.nodeId, target);
  };
  t.after(reset);
  return {
    calls, storage, store, reset,
    raw: () => rows.get(connectorAccessHelpers.CONNECTOR_PENDING_OPS_STORAGE_KEY),
    submit(target, operationId) {
      targets.add(target);
      const preview = { action: "preview", previewId: `prv_${target.app}_${target.instance}`, revision: 2 };
      return connectorAccessHelpers.applyConfirmedPreview(store, context, { target, preview, operationId });
    },
    load: target => connectorAccessHelpers.loadPendingConnectorOp(storage, accountId, context.nodeId, target),
    retire: (target, id) => connectorAccessHelpers.deletePendingConnectorOp(storage, accountId, context.nodeId, target, id),
  };
}

test("CET-079 R3 P1-04: concurrent confirmations on the same target reserve one operation, including explicit ID reuse", async t => {
  const f = pendingOpsFixture(t, "same-target");
  const target = { app: "qq", instance: "default" };
  const results = await Promise.allSettled([f.submit(target), f.submit({ ...target })]);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(results.map(r => r.reason.code), ["transport/idle-timeout", "connector/conflict"]);
  const original = f.calls[0].operationId;
  f.reset();
  await assert.rejects(f.submit(target, original), { code: "connector/conflict" });
  assert.equal(f.calls.length, 1);
  assert.equal((await f.load(target)).operationId, original);
  await f.retire(target, original);
  f.store.connectorAccess = async (_context, input) => ({ action: "apply", state: "applied", operationId: input.operationId });
  assert.equal((await f.submit(target)).applied.state, "applied");
  assert.equal(f.raw(), undefined);
});

test("CET-079 R3 P1-04: parallel reservations, then concurrent retirement and reservation preserve other slots across restart", async t => {
  const f = pendingOpsFixture(t, "many-targets");
  const [qq, google, github] = ["qq", "google", "github"].map(app => ({ app, instance: "default" }));
  const dropped = target => assert.rejects(f.submit(target), { code: "transport/idle-timeout" });
  await Promise.all([dropped(qq), dropped(google)]);
  f.reset();
  for (const [i, target] of [qq, google].entries()) assert.equal((await f.load(target))?.operationId, f.calls[i].operationId);
  await Promise.all([f.retire(qq, f.calls[0].operationId), dropped(github)]);
  f.reset();
  assert.equal(await f.load(qq), null);
  assert.equal((await f.load(google)).operationId, f.calls[1].operationId);
  assert.equal((await f.load(github)).operationId, f.calls[2].operationId);
});

test("CET-079 R3 P1-04: unavailable or corrupt storage never authorizes a new apply or replaces unresolved records", async t => {
  const f = pendingOpsFixture(t, "read-error");
  const target = { app: "qq", instance: "default" };
  await assert.rejects(f.submit(target), { code: "transport/idle-timeout" });
  f.reset();
  const original = f.raw();
  const { get } = f.storage;
  for (const read of [async () => { throw Error("read failed"); }, async () => "{", async () => '{"bad":{}}']) {
    f.storage.get = read;
    await assert.rejects(f.submit(target), connectorAccessHelpers.ConnectorOpStorageError);
    assert.equal(f.calls.length, 1);
    assert.equal(f.raw(), original);
  }
  f.storage.get = get;
  f.store.getConnectorOpStorage = () => undefined;
  await assert.rejects(f.submit(target), connectorAccessHelpers.ConnectorOpStorageError);
  assert.equal(f.calls.length, 1);
  assert.equal((await f.load(target)).operationId, f.calls[0].operationId);
  f.storage.delete = async () => { throw Error("delete failed"); };
  await assert.rejects(f.retire(target, f.calls[0].operationId));
  assert.equal(connectorAccessHelpers.getPendingConnectorOp("read-error", "node1", target)?.operationId, f.calls[0].operationId);
  assert.equal(f.raw(), original);
});

test("CET-079 R3 P1-04: a full journal never evicts unresolved operations to allow another apply", async t => {
  const f = pendingOpsFixture(t, "at-capacity");
  const targets = Array.from({ length: 33 }, (_, i) => ({ app: "mcp", instance: `srv_${i}` }));
  for (const target of targets.slice(0, 32)) await assert.rejects(f.submit(target), { code: "transport/idle-timeout" });
  const full = f.raw();
  await assert.rejects(f.submit(targets[32]), connectorAccessHelpers.ConnectorOpStorageError);
  assert.equal(f.calls.length, 32);
  assert.equal(f.raw(), full);
  await f.retire(targets[0], f.calls[0].operationId);
  await assert.rejects(f.submit(targets[32]), { code: "transport/idle-timeout" });
  assert.equal(f.calls.length, 33);
});

test("CET-079 R3 P1-04: switching accounts isolates the cached ID without destroying restart recovery", async t => {
  const f = pendingOpsFixture(t, "first-account");
  const target = { app: "google", instance: "default" };
  await assert.rejects(f.submit(target), { code: "transport/idle-timeout" });
  await connectorAccessHelpers.clearPendingConnectorOpsForOtherAccounts("next-account");
  assert.equal(connectorAccessHelpers.getPendingConnectorOp("first-account", "node1", target), null);
  assert.equal(await connectorAccessHelpers.loadPendingConnectorOp(f.storage, "next-account", "node1", target), null);
  assert.equal((await f.load(target))?.operationId, f.calls[0].operationId);
});

test("CET-079 R3 P1-04: a failed reservation read-back never sends or strands an undelivered operation", async t => {
  const f = pendingOpsFixture(t, "read-back");
  const qq = { app: "qq", instance: "default" };
  const google = { app: "google", instance: "default" };
  await assert.rejects(f.submit(qq), { code: "transport/idle-timeout" });
  const original = f.raw();
  const { get, set } = f.storage;
  let reads = 0;
  f.storage.get = key => {
    if (++reads === 2) throw Error("could not verify reservation");
    return get(key);
  };
  await assert.rejects(f.submit(google), connectorAccessHelpers.ConnectorOpStorageError);
  assert.equal(f.raw(), original);
  f.storage.set = async () => {};
  await assert.rejects(f.submit(google), connectorAccessHelpers.ConnectorOpStorageError);
  assert.equal(f.raw(), original);
  assert.equal(f.calls.length, 1);
  f.storage.set = set;
  await assert.rejects(f.submit(google), { code: "transport/idle-timeout" });
});

test("CET-079 R3 P1-04: another operation's terminal response cannot retire this operation", async t => {
  const f = pendingOpsFixture(t, "wrong-receipt");
  const target = { app: "qq", instance: "default" };
  f.store.connectorAccess = async (_context, input) => {
    f.calls.push(input);
    return { action: "apply", state: "applied", operationId: connectorAccessHelpers.createConnectorOperationId() };
  };
  await assert.rejects(f.submit(target), /Unexpected connector apply response/);
  f.reset();
  assert.equal((await f.load(target)).operationId, f.calls[0].operationId);
});
