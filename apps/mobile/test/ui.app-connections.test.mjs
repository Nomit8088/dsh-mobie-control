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
} from "@dsh-mobile/protocol";

const source = new URL("../src/", import.meta.url);
const root = new URL("screens/AppConnectionsScreen.tsx", source).href;
const modules = new Set([
  root,
  new URL("store/bot-connector-access.ts", source).href,
  new URL("screens/bot-connector-types.ts", source).href,
  new URL("screens/connector-ui.tsx", source).href,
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
      return Promise.resolve({
        schemaVersion: 1,
        action: "preview",
        previewId,
        expiresAt: Date.now() + 60_000,
        revision: input.expectedRevision,
        before: { connection: "disconnected", policies: [], blockedBots: [] },
        after: { connection: "connected", policies: [], blockedBots: [] },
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
  const botStore = {
    getSnapshot: () => ({
      active,
      bots: directoryBots.map(bot => ({ nodeId: bot.nodeId, bot: { botId: bot.botId, displayName: bot.displayName } })),
      personal: { directory: null },
    }),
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
    get, lookup, text, press, typeText, confirm, back, appState, flush,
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
    assert.match(f.getAlert().message, /所有 Bot/);
    await f.confirm();
    assert.match(f.text(), /未连接/);

    await f.press("使用 Personal Access Token 连接");
    await f.typeText("GitHub Personal Access Token", "ghp_1234567890abcdef");
    await f.press("使用 Token 登录");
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
          before: { connection: "connected", policies: [], blockedBots: [] },
          after: { connection: "connected", policies: [], blockedBots: [] },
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
    assert.ok(f.accessRequests.some(({ input }) => input.action === "apply"));
    await f.back();
    await f.press("Google Calendar");
    assert.ok(f.googleRequests.every(({ input }) => input.action === "view"));
    await f.press("支持 Bot（当前）");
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
    assert.deepEqual(f.urls, ["https://open.feishu.cn/page/cli?user_code=INIT-1234"]);
    await f.press("检查授权结果");
    assert.match(f.text(), /飞书应用已创建/);
    await f.back();

    await f.press("企业微信");
    await f.press("连接企业微信");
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
          before: { connection: connected ? "connected" : "disconnected", policies: [], blockedBots: [] },
          after: { connection: input.change.kind === "disconnect" ? "disconnected" : "connected", policies: [], blockedBots: [] },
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
    assert.deepEqual(f.urls, [mcpOauthUrl]);
    oauthState = "connected";
    f.appState("background");
    f.appState("active");
    await f.flush();
    assert.match(f.text(), /已就绪/);
    assert.match(f.text(), /create_issue/);

    await f.press("删除 MCP 服务");
    await f.confirm();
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
    assert.match(f.text(), /123456@qq\.com/);
    assert.match(f.text(), /已连接/);

    await f.press("测试连接");
    assert.match(f.text(), /验证正常/);

    await f.press("断开 QQ 邮箱");
    await f.confirm();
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

    // 1-tap connect for no-auth preset Context7
    await f.press("Context7");
    await f.press("一键连接 Context7");
    assert.match(f.text(), /resolve-library-id/);
    assert.match(f.text(), /已同步 2 个可用工具/);
    await f.back();

    // Hub shows Context7 as connected once (not duplicated under custom MCP)
    assert.equal(f.get("Context7").accessibilityValue.text, "已连接");
    assert.match(f.text(), /已连接 1 个/);

    // OAuth 2.1 connect for Notion preset
    await f.press("Notion");
    await f.press("连接 Notion");
    assert.deepEqual(f.urls, ["https://mcp.notion.com/authorize?state=demo"]);
    oauthState = "connected";
    f.appState("background");
    f.appState("active");
    await f.flush();
    assert.match(f.text(), /已同步 4 个可用工具/);

    await f.press("断开 Notion");
    await f.confirm();
    assert.match(f.text(), /未连接/);
  } finally { f.dispose(); }
});
