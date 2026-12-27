/**
 * Home drawer「我的记忆与 Skills」: entry visibility, per-node account library store
 * (anchor selection, account-scope pinning, capability gating, retirement on disconnect,
 * Bot loss, revocation, account/registration change) and the node picker / L1-only memory /
 * toggle-free Skills screens.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import ts from "typescript";
import { BOT_CAP_CORE, BOT_CAP_MEMORY, BOT_CAP_SKILLS } from "@dsh-mobile/protocol";
import { BotAccountLibraryStore, showsAccountLibraryEntry } from "../src/store/bot-account-library.ts";

const tick = () => new Promise(resolve => setImmediate(resolve));
async function settle() { for (let i = 0; i < 6; i++) await tick(); }

const NODE_A = "bn_" + "a".repeat(32);
const NODE_B = "bn_" + "b".repeat(32);

function memoryItem(memoryId, scope, content) {
  return {
    memoryId, scope, ...(scope === "bot" ? { botId: "alpha" } : {}), category: "profile", content, tags: [],
    pinned: false, locked: false, source: "explicit", confidence: 100, createdAt: 1, updatedAt: 1,
  };
}

function skillSummary(slug) {
  return {
    skillId: `sk_${slug.replace(/-/g, "_")}`, slug, source: "manual", name: "周报", description: "整理周报", tags: [],
    requiredConnectors: [], editable: true, disabledForBot: false, revision: 1, updatedAt: 1,
  };
}

// ---------------------------------------------------------------------------
// Store harness
// ---------------------------------------------------------------------------

function directoryItem(nodeId, botId, { label = nodeId === NODE_A ? "节点A" : "节点B", grantEpoch = 1, presence = "online" } = {}) {
  return { nodeId, nodeDisplayName: label, bot: { botId, displayName: botId, description: "" }, role: "user", grantEpoch,
    presence, presenceValidForMs: null };
}

function personalItem(nodeId, botId, state = "ready") {
  return { nodeId, botId, displayName: `Bot ${botId}`, avatar: { kind: "preset", id: "whale" }, revision: 1, operationId: `op_${botId}`, state };
}

function storeHarness({ caps = [BOT_CAP_CORE, BOT_CAP_MEMORY, BOT_CAP_SKILLS], connectResult } = {}) {
  let session = { platformOrigin: "https://cetus.example", platformId: "platform", accountId: "alice", loginSessionId: "login-1",
    deviceId: "device", deviceKeyFingerprint: "key" };
  let generation = { bootId: "boot", connectionGeneration: 1, taskGeneration: 1 };
  let snapshot = {
    directoryStatus: "ready",
    bots: [directoryItem(NODE_A, "alpha"), directoryItem(NODE_A, "beta", { presence: "unknown" }), directoryItem(NODE_B, "gamma")],
    personal: { scope: 7, status: "ready", directory: { schemaVersion: 1, creation: null,
      bots: [personalItem(NODE_A, "alpha"), personalItem(NODE_A, "beta"), personalItem(NODE_B, "gamma")] } },
  };
  const listeners = new Set();
  const bots = {
    getSnapshot: () => snapshot,
    subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
  };
  const connects = [];
  const conns = [];
  const account = {
    getAuthorizedSession: () => session,
    currentGeneration: () => generation,
    ensureBusinessTime: async () => ({ ok: true }),
    sampleTrustedTime: () => ({ now: Date.now(), lastTrustedNow: Date.now(), trusted: true }),
    connectBot: async request => {
      connects.push(request);
      return connectResult?.(request) ?? { ok: true, value: { binding: { botId: request.botId }, lease: { grantEpoch: 1 } } };
    },
  };
  const connect = async options => {
    const botId = options.binding.botId;
    const grantEpoch = snapshot.bots.find(item => item.bot.botId === botId)?.grantEpoch ?? 1;
    let open = true;
    const conn = {
      botId,
      options,
      rpcs: [],
      responses: {},
      closedWith: null,
      generation: options.generation,
      context: { registrationId: "reg-1", authEpoch: { account: 1, node: 1, registration: 1, botGrant: grantEpoch },
        negotiatedCaps: caps,
        ...(caps.includes(BOT_CAP_MEMORY) ? { memory: { enabled: true, maxPerScope: 300 } } : {}),
        ...(caps.includes(BOT_CAP_SKILLS) ? { skills: { enabled: true, maxPrivateSkills: 64, publicCount: 0, privateCount: 1 } } : {}) },
      isOpen: () => open,
      rpc: async (method, args) => {
        conn.rpcs.push({ method, args });
        const reply = conn.responses[method];
        return typeof reply === "function" ? reply(args) : reply;
      },
      close: (code, reason) => { open = false; conn.closedWith = { code, reason }; },
      drop: () => { open = false; options.onClosed({ code: 1006, reason: "network" }); },
      revoke: reason => { open = false; options.onRevoked({ t: "bot/access/revoked", nodeId: conn.context.nodeId, botId, reason }); },
    };
    conn.responses["bot/memory/list"] = args => ({ scope: args.scope, total: 2, limit: 300,
      items: [memoryItem("mem_1", "account", "称呼我为阿陈"), memoryItem("mem_2", "bot", "本 Bot 工作记忆")] });
    conn.responses["bot/memory/search"] = () => ({ items: [memoryItem("mem_1", "account", "称呼我为阿陈"), memoryItem("mem_2", "bot", "阿陈的工作")] });
    conn.responses["bot/memory/upsert"] = args => ({ item: memoryItem("mem_9", args.scope, args.content), created: true });
    conn.responses["bot/memory/clear"] = args => ({ scope: args.scope, deletedCount: 1 });
    conn.responses["bot/skill/list"] = () => ({ skills: [skillSummary("weekly-review")], maxPrivateSkills: 64 });
    conns.push(conn);
    return conn;
  };
  const library = new BotAccountLibraryStore({ account, crypto: {}, publicTransport: {}, bots, connect });
  library.confirmRegistration({ registrationId: "reg-1", epoch: 1 });
  return {
    library, connects, conns, account,
    get snapshot() { return snapshot; },
    setBots(update) { snapshot = update(snapshot); for (const listener of listeners) listener(); },
    switchLogin() { session = { ...session, accountId: "bob", loginSessionId: "login-2" }; },
    bumpGeneration() { generation = { ...generation, connectionGeneration: generation.connectionGeneration + 1 }; },
  };
}

test("drawer entry requires a current scope with at least one ready personal Bot", () => {
  const ready = { directoryStatus: "ready", bots: [], personal: { scope: 3, directory: { bots: [personalItem(NODE_A, "alpha")] } } };
  assert.equal(showsAccountLibraryEntry(ready), true);
  assert.equal(showsAccountLibraryEntry(null), false);
  assert.equal(showsAccountLibraryEntry({ ...ready, personal: { ...ready.personal, scope: null } }), false, "no account Bot authorization");
  assert.equal(showsAccountLibraryEntry({ ...ready, personal: { scope: 3, directory: null } }), false, "workbench-only account");
  assert.equal(showsAccountLibraryEntry({ ...ready, personal: { scope: 3, directory: { bots: [personalItem(NODE_A, "alpha", "preparing")] } } }), false);
  assert.equal(showsAccountLibraryEntry({ ...ready, directoryStatus: "unsupported" }), false);
});

test("nodes group ready anchors by node and skip non-ready personal Bots", () => {
  const h = storeHarness();
  assert.deepEqual(h.library.getSnapshot().nodes, [
    { nodeId: NODE_A, label: "节点A", online: true, anchors: 2 },
    { nodeId: NODE_B, label: "节点B", online: true, anchors: 1 },
  ]);
  h.setBots(s => ({ ...s, personal: { ...s.personal, directory: { ...s.personal.directory,
    bots: s.personal.directory.bots.map(bot => bot.botId === "gamma" ? { ...bot, state: "deleting" } : bot) } } }));
  assert.deepEqual(h.library.getSnapshot().nodes.map(node => node.nodeId), [NODE_A]);
});

test("open borrows an online ready Bot and pins memory requests to the account scope", async () => {
  const h = storeHarness();
  h.library.open(NODE_A, 99);
  assert.equal(h.library.getSnapshot().active, null, "a stale personal scope cannot open a node");
  h.library.open(NODE_A, 7);
  assert.equal(h.library.getSnapshot().active.state, "connecting");
  await settle();
  const active = h.library.getSnapshot().active;
  assert.equal(active.state, "online");
  assert.equal(active.botId, "alpha", "online anchor first");
  assert.deepEqual(active.memory, { maxPerScope: 300 });
  assert.equal(active.skills, true);
  assert.deepEqual(h.connects, [{ nodeId: NODE_A, botId: "alpha", registrationId: "reg-1", signal: h.connects[0].signal }]);

  const memory = h.library.memoryRequests(active.generation);
  const listed = await memory.listMemories({ scope: "bot", limit: 50 });
  assert.deepEqual(listed.items.map(item => item.memoryId), ["mem_1"], "non-account items are dropped");
  const found = await memory.searchMemories({ scope: "all", query: "阿陈" });
  assert.deepEqual(found.items.map(item => item.memoryId), ["mem_1"]);
  await memory.upsertMemory({ scope: "bot", category: "fact", content: "新的 L1" });
  await memory.clearMemories({ scope: "bot", includeLocked: false });
  const conn = h.conns[0];
  assert.deepEqual(conn.rpcs.map(call => [call.method, call.args.scope]), [
    ["bot/memory/list", "account"], ["bot/memory/search", "account"], ["bot/memory/upsert", "account"], ["bot/memory/clear", "account"],
  ]);
  const skills = h.library.skillRequests(active.generation);
  assert.deepEqual((await skills.listSkills(true)).skills.map(skill => skill.slug), ["weekly-review"]);
  assert.equal("personalSettings" in skills, false, "no per-Bot enablement over the library connection");

  h.library.close();
  assert.equal(h.library.getSnapshot().active, null);
  assert.equal(conn.closedWith?.reason, "account-library-released");
  await assert.rejects(memory.listMemories({ scope: "account" }), /重新进入/);
});

test("missing capabilities hide the matching request surface", async () => {
  const h = storeHarness({ caps: [BOT_CAP_CORE, BOT_CAP_SKILLS] });
  h.library.open(NODE_B, 7);
  await settle();
  const active = h.library.getSnapshot().active;
  assert.equal(active.state, "online");
  assert.equal(active.memory, null);
  assert.equal(h.library.memoryRequests(active.generation), null);
  assert.ok(h.library.skillRequests(active.generation));
});

test("disconnect retires the connection generation and reconnect dials again", async () => {
  const h = storeHarness();
  h.library.open(NODE_A, 7);
  await settle();
  const first = h.library.getSnapshot().active;
  const memory = h.library.memoryRequests(first.generation);
  h.conns[0].drop();
  const offline = h.library.getSnapshot().active;
  assert.equal(offline.state, "offline");
  assert.ok(offline.generation > first.generation);
  assert.equal(offline.memory, null);
  assert.equal(h.library.memoryRequests(first.generation), null);
  await assert.rejects(memory.listMemories({ scope: "account" }), /重新进入/);
  h.library.reconnect();
  await settle();
  assert.equal(h.library.getSnapshot().active.state, "online");
  assert.equal(h.conns.length, 2);
});

test("platform generation change fences requests already handed to the UI", async () => {
  const h = storeHarness();
  h.library.open(NODE_A, 7);
  await settle();
  const memory = h.library.memoryRequests(h.library.getSnapshot().active.generation);
  h.bumpGeneration();
  await assert.rejects(memory.listMemories({ scope: "account" }), /重新进入/);
  assert.equal(h.conns[0].rpcs.length, 0);
});

test("anchor Bot loss, revocation, account switch and registration change retire the node", async () => {
  const h = storeHarness();
  h.library.open(NODE_B, 7);
  await settle();
  h.setBots(s => ({ ...s, personal: { ...s.personal, directory: { ...s.personal.directory,
    bots: s.personal.directory.bots.map(bot => bot.botId === "gamma" ? { ...bot, state: "deleting" } : bot) } } }));
  let active = h.library.getSnapshot().active;
  assert.equal(active.state, "unavailable");
  assert.match(active.error, /没有可用的个人 Bot/);
  assert.equal(h.conns[0].closedWith?.reason, "account-library-released");
  h.library.reconnect();
  assert.equal(h.conns.length, 1, "no anchor left on the node");

  h.library.open(NODE_A, 7);
  await settle();
  const alpha = h.conns.at(-1);
  alpha.revoke("grant_revoked");
  active = h.library.getSnapshot().active;
  assert.equal(active.state, "unavailable");
  assert.equal(h.library.getSnapshot().nodes.find(node => node.nodeId === NODE_A).anchors, 1, "revoked anchor is blocked");
  h.library.reconnect();
  await settle();
  assert.equal(h.library.getSnapshot().active.botId, "beta", "another ready Bot on the same node");

  const beta = h.conns.at(-1);
  h.switchLogin();
  h.setBots(s => ({ ...s, personal: { ...s.personal, scope: 8 } }));
  active = h.library.getSnapshot().active;
  assert.equal(active.state, "unavailable");
  assert.equal(beta.closedWith?.reason, "account-library-released");
  h.library.reconnect();
  assert.equal(h.conns.length, 3, "a node opened under an old scope never redials");

  const fresh = storeHarness();
  fresh.library.open(NODE_A, 7);
  await settle();
  fresh.library.confirmRegistration({ registrationId: "reg-1", epoch: 2 });
  assert.equal(fresh.library.getSnapshot().active.state, "unavailable");
  assert.equal(fresh.conns[0].closedWith?.reason, "account-library-released");
});

test("a forbidden bot-connect blocks that anchor and foreground loss pauses the socket", async () => {
  const h = storeHarness({ connectResult: request => request.botId === "gamma" ? { ok: false, status: 403, code: "permission/denied" } : null });
  h.library.open(NODE_B, 7);
  await settle();
  assert.equal(h.library.getSnapshot().active.state, "unavailable");
  assert.deepEqual(h.library.getSnapshot().nodes.map(node => node.nodeId), [NODE_A]);

  h.library.open(NODE_A, 7);
  await settle();
  h.library.setForeground(false);
  assert.equal(h.library.getSnapshot().active.state, "offline");
  assert.equal(h.conns[0].closedWith?.reason, "account-library-released");
  h.library.setForeground(true);
  await settle();
  assert.equal(h.library.getSnapshot().active.state, "online");
  assert.equal(h.conns.length, 2);
});

// ---------------------------------------------------------------------------
// Screen harness
// ---------------------------------------------------------------------------

const source = new URL("../src/", import.meta.url);
const root = new URL("screens/BotAccountLibraryScreen.tsx", source).href;
const modules = new Set([root, new URL("screens/BotMemoryScreen.tsx", source).href, new URL("screens/BotSkillsScreen.tsx", source).href]);
const mocks = {
  react: ["useState", "useEffect", "useLayoutEffect", "useRef", "useCallback", "useMemo", "useSyncExternalStore"].map(name =>
    `export const ${name} = (...args) => globalThis.libraryTest.${name}(...args);`).join("\n"),
  "react/jsx-runtime": `export const Fragment = Symbol(); export const jsx = (type, props, key) => ({ type, props, key }); export const jsxs = jsx;`,
  "react-native": `export const Modal = 'Modal', Text = 'Text', TextInput = 'TextInput', View = 'View', ScrollView = 'ScrollView', Pressable = 'Pressable', ActivityIndicator = 'ActivityIndicator';
    export const StyleSheet = { create: value => value, hairlineWidth: 1 };
    export const AppState = { get currentState() { return globalThis.libraryTest.appState; },
      addEventListener: (_, fn) => globalThis.libraryTest.listen(fn) };`,
  "AppStoreProvider.tsx": "export const useAppStore = selector => selector({ showToast: (...args) => globalThis.libraryTest.toasts.push(args) });",
  "bot-group-store.ts": "export const groupErrorMessage = () => '群聊错误';",
  "bot-ui-helpers.ts": "export const formatBotMemoryCategory = value => value; export const formatLocalDateTime = () => '刚刚';",
  "Controls.tsx": "export const CodexSwitch = 'Switch';",
  "ThemeProvider.tsx": "export const useTheme = () => ({ reduceMotion: true });",
  "Motion.tsx": "export const BusyIndicator = 'ActivityIndicator';",
  "icons.tsx": "export const LaptopIcon = 'LaptopIcon', ThinkIcon = 'ThinkIcon', SparkIcon = 'SparkIcon';",
  "ManagementPage.tsx": "export const ManagementHero = 'ManagementHero', ManagementPage = 'ManagementPage', ManagementGroup = 'ManagementGroup', ManagementRow = 'ManagementRow';",
  "MarkdownBlock.tsx": "export const MarkdownBlock = 'MarkdownBlock';",
  "Primitives.tsx": "export const ActionButton = 'ActionButton', Badge = 'Badge', Card = 'Card', Hint = 'Hint', Pill = 'Pill'; export const text = () => ({});",
  "SearchField.tsx": "export const SearchField = 'SearchField';",
  "Sheet.tsx": "export const CodexSheet = 'CodexSheet';",
  "tokens.ts": `export const metrics = { space: { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 24 }, radius: { card: 12 } };
    export const useCodexColors = () => new Proxy({}, { get: () => '#000' });
    export const useCodexFonts = () => new Proxy({}, { get: () => 14 });`,
  "KeyboardViewport.tsx": "export const KeyboardViewport = 'KeyboardViewport';",
  "useScreenInsets.ts": "export const useScreenInsets = () => ({ top: 0, bottom: 0, left: 0, right: 0 });",
};
const hooks = registerHooks({
  resolve(specifier, context, next) {
    const name = specifier.includes(".ts") ? specifier.split("/").at(-1) : specifier;
    if (modules.has(context.parentURL) && Object.hasOwn(mocks, name)) return { url: `library-test:${name}`, shortCircuit: true };
    return next(specifier, context);
  },
  load(url, context, next) {
    if (modules.has(url)) {
      const { outputText } = ts.transpileModule(readFileSync(new URL(url), "utf8"), {
        compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      });
      return { format: "module", source: outputText, shortCircuit: true };
    }
    if (url.startsWith("library-test:")) return { format: "module", source: mocks[url.slice(13)], shortCircuit: true };
    return next(url, context);
  },
});
const { BotAccountLibraryScreen } = await import(root);
hooks.deregister();

const unchanged = (left, right) => left && right && left.length === right.length && left.every((value, i) => Object.is(value, right[i]));

function fakeLibrary(nodes) {
  let snapshot = { scope: 7, nodes, active: null };
  const calls = [];
  const memoryCalls = [];
  let generation = 0;
  const library = {
    calls, memoryCalls,
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    set(patch) { snapshot = { ...snapshot, ...patch }; },
    setActive(patch) { snapshot = { ...snapshot, active: { ...snapshot.active, ...patch } }; },
    open(nodeId, scope) {
      calls.push(["open", nodeId, scope]);
      const node = snapshot.nodes.find(item => item.nodeId === nodeId);
      snapshot = { ...snapshot, active: { nodeId, label: node.label, scope, generation: ++generation, state: "online", botId: "alpha",
        botName: "Bot alpha", memory: { maxPerScope: 300 }, skills: true, error: null } };
    },
    close() { calls.push(["close"]); snapshot = { ...snapshot, active: null }; },
    reconnect() { calls.push(["reconnect"]); },
    setForeground(value) { calls.push(["foreground", value]); },
    memoryRequests: gen => snapshot.active?.memory && snapshot.active.generation === gen ? {
      listMemories: async args => { memoryCalls.push(["list", args.scope]); return { scope: "account", items: [memoryItem("mem_1", "account", "称呼我为阿陈")], total: 1, limit: 300 }; },
      searchMemories: async args => { memoryCalls.push(["search", args.scope]); return { items: [] }; },
      upsertMemory: async () => ({}),
      deleteMemory: async () => ({}),
      clearMemories: async () => ({ deletedCount: 0 }),
    } : null,
    skillRequests: gen => snapshot.active?.skills && snapshot.active.generation === gen ? {
      listSkills: async () => ({ skills: [skillSummary("weekly-review")], maxPrivateSkills: 64 }),
      getSkill: async () => { throw new Error("unused"); },
      upsertSkill: async () => ({}),
      deleteSkill: async () => ({}),
    } : null,
  };
  return library;
}

function screenHarness(library) {
  let current, cursor, tree, mounted = true, backs = 0;
  const fibers = new Map(), effects = [], listeners = new Set();
  const runtime = {
    appState: "active",
    toasts: [],
    listen(fn) { listeners.add(fn); return { remove: () => listeners.delete(fn) }; },
    useState(initial) {
      const fiber = current, index = cursor++;
      if (!(index in fiber)) fiber[index] = typeof initial === "function" ? initial() : initial;
      return [fiber[index], next => { fiber[index] = typeof next === "function" ? next(fiber[index]) : next; }];
    },
    useRef(initial) { const index = cursor++; return current[index] ??= { current: initial }; },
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
  runtime.useLayoutEffect = runtime.useEffect;
  const props = { library, scope: 7, onBack: () => { backs++; } };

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
    return { type, props: values,
      children: ["trailing", "children"].map(field => render(values[field], `${path}.${field}`, seen)) };
  }
  function repaint() {
    globalThis.libraryTest = runtime;
    const seen = new Set();
    tree = mounted ? render({ type: BotAccountLibraryScreen, props }, "root", seen) : null;
    for (const [name, slots] of fibers) if (!seen.has(name)) {
      for (const slot of slots) slot?.cleanup?.();
      fibers.delete(name);
    }
    for (const effect of effects.splice(0)) effect();
  }
  async function flush() { for (let i = 0; i < 5; i++) { repaint(); await tick(); } }
  function nodes(value = tree) {
    if (Array.isArray(value)) return value.flatMap(node => nodes(node ?? null));
    return value && typeof value === "object" ? [value, ...nodes(value.children ?? null)] : [];
  }
  function text(node = tree) {
    if (Array.isArray(node)) return node.map(item => text(item ?? null)).join(" ");
    return typeof node === "string" || typeof node === "number" ? String(node) : node?.children ? text(node.children) : "";
  }
  function find(predicate) { return nodes().find(node => predicate(node.props ?? {}, node.type))?.props; }
  function get(label) {
    const found = find(p => p.label === label || p.title === label || p.accessibilityLabel === label);
    assert.ok(found, `Missing "${label}" in:\n${text()}`);
    return found;
  }
  async function press(label) { get(label).onPress(); await flush(); }
  return {
    flush, text, nodes, get, find, press,
    get backs() { return backs; },
    async unmount() { mounted = false; await flush(); },
    titles: () => nodes().filter(node => node.type === "ManagementPage").map(node => node.props.title),
  };
}

const twoNodes = [
  { nodeId: NODE_A, label: "节点A", online: true, anchors: 2 },
  { nodeId: NODE_B, label: "节点B", online: false, anchors: 1 },
];

test("multiple nodes show a picker first; back from a node returns to the picker", async () => {
  const library = fakeLibrary(twoNodes);
  const ui = screenHarness(library);
  await ui.flush();
  assert.deepEqual(ui.titles(), ["我的记忆与 Skills"]);
  assert.match(ui.text(), /不跨节点同步/);
  assert.ok(ui.get("节点A") && ui.get("节点B"));
  assert.equal(library.calls.some(call => call[0] === "open"), false);
  await ui.press("节点B");
  assert.deepEqual(library.calls.filter(call => call[0] === "open"), [["open", NODE_B, 7]]);
  assert.deepEqual(ui.titles(), ["我的记忆与 Skills"]);
  const page = ui.find((_p, type) => type === "ManagementPage");
  page.onBack();
  await ui.flush();
  assert.ok(library.calls.some(call => call[0] === "close"));
  assert.deepEqual(ui.titles(), ["我的记忆与 Skills"]);
  assert.equal(ui.backs, 0);
});

test("a single node opens directly; memory is L1-only and Skills have no per-Bot switch", async () => {
  const library = fakeLibrary([twoNodes[0]]);
  const ui = screenHarness(library);
  await ui.flush();
  assert.deepEqual(library.calls.filter(call => call[0] === "open"), [["open", NODE_A, 7]]);
  assert.deepEqual(library.calls.find(call => call[0] === "foreground"), ["foreground", true]);
  assert.deepEqual(ui.titles(), ["我的记忆与 Skills"]);
  assert.equal(ui.find((_p, type) => type === "ManagementHero").title, "节点A");

  await ui.press("我的记忆（L1）");
  await new Promise(resolve => setTimeout(resolve, 10));
  await ui.flush();
  assert.ok(ui.titles().includes("我的记忆（L1）"));
  assert.match(ui.text(), /仅在此节点共享/);
  assert.match(ui.text(), /称呼我为阿陈/);
  assert.doesNotMatch(ui.text(), /本 Bot 记忆（L2）/);
  assert.ok(library.memoryCalls.length > 0 && library.memoryCalls.every(([, scope]) => scope === "account"));
  ui.find(p => p.title === "我的记忆（L1）").onBack();
  await ui.flush();

  await ui.press("我的 Skills");
  await new Promise(resolve => setTimeout(resolve, 10));
  await ui.flush();
  assert.ok(ui.titles().includes("我的 Skills"));
  assert.match(ui.text(), /周报/);
  assert.equal(ui.nodes().filter(node => node.type === "Switch").length, 0, "no per-Bot enable switch");
  ui.find(p => p.title === "我的 Skills").onBack();
  await ui.flush();

  ui.find((_p, type) => type === "ManagementPage").onBack();
  await ui.flush();
  assert.equal(ui.backs, 1, "single node: back leaves the page");
  await ui.unmount();
  assert.equal(library.calls.at(-1)[0], "close", "leaving the page closes the connection");
});

test("missing capabilities hide entries and retirement closes open panels", async () => {
  const library = fakeLibrary([twoNodes[0]]);
  const ui = screenHarness(library);
  await ui.flush();
  library.setActive({ memory: null, generation: 50 });
  await ui.flush();
  assert.equal(ui.find(p => p.label === "我的记忆（L1）"), undefined);
  assert.match(ui.text(), /此节点未开放记忆管理能力/);
  assert.ok(ui.get("我的 Skills"));

  await ui.press("我的 Skills");
  assert.ok(ui.titles().includes("我的 Skills"));
  library.setActive({ state: "offline", generation: 51, skills: false, error: "与此节点的连接已断开。" });
  await ui.flush();
  assert.deepEqual(ui.titles(), ["我的记忆与 Skills"], "panel closed after retirement");
  assert.match(ui.text(), /与此节点的连接已断开/);
  await ui.press("重新连接");
  assert.deepEqual(library.calls.at(-1), ["reconnect"]);

  library.setActive({ state: "online", generation: 52, skills: true, memory: { maxPerScope: 300 } });
  await ui.flush();
  assert.equal(ui.titles().includes("我的 Skills"), false, "a reconnect does not reopen the previous panel");
});
