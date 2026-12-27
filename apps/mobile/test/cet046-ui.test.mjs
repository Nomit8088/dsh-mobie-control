import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { compileFunction } from "node:vm";
import ts from "typescript";
import * as protocol from "@dsh-mobile/protocol";
import * as policy from "../src/store/bot-space-policy.ts";
import * as knowledge from "../src/ui/codex/bot-knowledge-view.ts";
import * as spaces from "../src/ui/codex/bot-space-view.ts";
import { codexColors, metrics } from "../src/ui/codex/palette.ts";

const commit = "a".repeat(40);
const host = { hostId: `h_${"b".repeat(32)}`, label: "开发机", state: "behind", commit: "c".repeat(40) };
const git = { libraryId: "a", provider: "obsidian", label: "笔记", revision: 2, mode: "read", branch: "main", autoSync: false, suggest: false, managed: false };
const notion = { ...git, libraryId: "b", provider: "notion", branch: undefined };
const binding = { spaceId: "s1", libraryId: "a", provider: "obsidian", revision: 3, state: "ready", actions: ["read", "sync", "manage", "write"] };
const point = { spaceId: "s1", libraryId: "a", ref: "docs/guide.md" };
const ok = value => ({ ok: true, value });
const jsx = (type, props, key) => ({ type, props, key });
const stub = new Proxy({}, { get: (_, key) => key });
const modules = ["BotSpacesScreen", "BotKnowledgeScreen", "BotKnowledgeNotes", "BotKnowledgeArt", "BotKnowledgeSync", "BotKnowledgeAccess"];
const sources = new Map(modules.map(name => {
  const source = readFileSync(new URL(`../src/screens/${name}.tsx`, import.meta.url), "utf-8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
  } });
  return [`./${name}.tsx`, compileFunction(outputText, ["require", "exports"])];
}));

// Run the real screens and their effects, replacing native controls with their public props.
function mount(t, input = {}) {
  const calls = [], saved = new Map();
  let confirmation;
  const context = { botId: "bot", nodeId: "node", accountId: "account", registrationId: "r" };
  const session = { ...context, platformOrigin: "https://test.example", platformId: "platform" };
  const state = { hub: true, supported: true, connKey: "connection", threadId: "thread", busy: null,
    catalog: { items: [git, notion], notionAvailable: true }, ...input.state };
  const spacesState = { ...state, loaded: true, knowledge: true, threadRoutes: {}, items: [
    { spaceId: "s1", label: "研发", kind: "technical", revision: 1 }, { spaceId: "s2", label: "生活", kind: "personal", revision: 2 },
  ] };
  const views = [{ ...binding }, { ...binding, provider: "notion", spaceId: "s2", libraryId: "b", actions: ["read", "manage", "write"], roots: [{ rootId: "root", title: "根页" }] }];
  const policies = { status: "ready", target: context, items: [{ ...spacesState.items[0], enabled: true, egress: false,
    resources: [{ resourceId: input.connector ?? "mail", resourceType: "connector", actions: ["read"], revision: 2 }] }] };
  const data = getSnapshot => ({ getSnapshot, subscribe: () => () => {} });
  const store = {
    getSnapshot: () => ({ active: { context } }), privateDraftOwner: () => "owner", pendingSpacesReconnect: async () => "skipped", knowledgeSpace: () => "s1",
    spaces: { ...data(() => spacesState), list: async () => ok(spacesState.items) },
    spacePolicies: { ...data(() => policies), open() {}, close() {}, async save(draft) {
      calls.push(["save", draft]); spacesState.items[0].revision++;
      views.push({ ...binding, libraryId: "new", actions: ["sync", "manage"], state: "unconnected" });
      return ok();
    } },
    knowledge: { ...data(() => state),
      async catalog() { calls.push(["catalog"]); return ok(state.catalog); },
      libraries: id => ({ loaded: true, items: views.filter(view => view.spaceId === id) }),
      library: (id, libraryId) => views.find(view => view.spaceId === id && view.libraryId === libraryId),
      async list(id) { calls.push(["list", id]); return ok(this.libraries(id).items); },
      async register(args) { calls.push(["register", args]); const item = { ...git, label: args.label, libraryId: "new" }; state.catalog.items.push(item); return ok({ item }); },
      async forget(...args) { calls.push(["forget", ...args]); return ok({ removed: true }); },
      async browse(spaceId, libraryId, args) {
        calls.push(["browse", spaceId, libraryId, args]);
        if (!args.prefix) return ok({ items: [{ kind: "folder", title: "文档", ref: "docs" }] });
        return ok(args.cursor ? { items: [{ kind: "note", title: "另一篇", ref: "docs/other.md" }] }
          : { nextCursor: "second", items: [{ kind: "note", title: "指南", ref: point.ref }] });
      },
      async query(spaceId, libraryId, args) {
        calls.push(["query", spaceId, libraryId, args]);
        return ok({ items: [{ title: "指南", ref: args.ref ?? point.ref, content: "# 机密内容", truncated: true }], freshness: "stale" });
      },
      cite(...args) { calls.push(["cite", ...args]); return ok(); },
      async status() { return ok({ botCommit: commit, remoteCommit: commit, hosts: [host], events: [{ state: "updated", at: 1 }] }); },
      async pull(...args) { calls.push(["pull", ...args]); return ok({ state: "pulled", commit }); },
      async sync(...args) { calls.push(["sync", ...args]); return ok({ status: "updated" }); },
      async settings(...args) { calls.push(["settings", ...args]); return ok(); },
      async setDefault(spaceId) { calls.push(["default", spaceId]); return ok(); },
      async loadRoots(spaceId, libraryId) { state.roots = { spaceId, libraryId, items: views[1].roots, selected: [], loading: false }; return ok(); },
      toggleRoot(rootId) { state.roots.selected.push(rootId); },
      async selectRoots(...args) { calls.push(["roots", ...args]); return ok(); },
    },
  };
  const deps = { platformAccount: { getAuthorizedSession: () => session }, settingsStore: {
    get: async key => saved.get(key) ?? null, set: async (key, value) => saved.set(key, value),
  } };
  const effects = [], fibers = new Map();
  let current, index, tree;
  const hooks = {
    useSyncExternalStore: (_, get) => get(),
    useState(initial) {
      const slots = current, i = index++;
      if (!(i in slots)) slots[i] = typeof initial === "function" ? initial() : initial;
      return [slots[i], next => { slots[i] = typeof next === "function" ? next(slots[i]) : next; }];
    },
    useRef(initial) { return hooks.useState({ current: initial })[0]; },
    useEffect(effect, deps) {
      const slots = current, i = index++;
      const old = slots[i];
      if (old && deps.every((dep, j) => dep === old.deps[j])) return;
      effects.push(() => { old?.cleanup?.(); slots[i] = { deps, cleanup: effect() }; });
    },
  };
  const imports = {
    react: hooks, "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" }, "@dsh-mobile/protocol": protocol,
    "react-native": { View: "View", Text: "Text", Modal: "Modal", Image: "Image", Pressable: "Pressable", Alert: { alert: (...args) => { confirmation = args; } } },
    "../ui/codex/tokens.ts": { metrics, useCodexFonts: () => metrics.font, useCodexColors: () => codexColors("light") },
    "../theme/ThemeProvider.tsx": { useTheme: () => ({ resolvedScheme: "light" }) },
    "../ui/codex/Primitives.tsx": { ActionButton: "Button", Hint: "Hint", Badge: "Badge", Card: "Card", text: () => ({}) },
    "../ui/codex/bot-ui-helpers.ts": { formatLocalDateTime: String }, "../store/bot-space-policy.ts": policy,
    "../ui/codex/bot-knowledge-view.ts": knowledge, "../ui/codex/bot-space-view.ts": spaces,
    "../store/AppStoreProvider.tsx": { useAppStore: fn => fn({ deps }) },
  };
  for (const [name, fn] of [...sources].reverse()) fn(id => imports[id] ?? stub, imports[name] = {});
  const props = { store, canMutate: true, visible: true, botName: "小鲸", initialTab: "knowledge",
    onClose: () => calls.push(["close"]), onToast: (...args) => calls.push(["toast", ...args]), ...input.props };
  function render(node, path, seen) {
    if (Array.isArray(node)) return node.forEach((child, i) => render(child, `${path}.${i}`, seen));
    if (!node?.props) { if (typeof node === "string") tree.push({ content: node }); return; }
    const { type, props, key } = node;
    const id = `${path}:${type.name ?? type}:${key ?? ""}`;
    if (typeof type === "function") {
      seen.add(id);
      if (!fibers.has(id)) fibers.set(id, []);
      current = fibers.get(id); index = 0;
      render(type(props), id, seen);
    } else {
      tree.push({ type, ...props });
      for (const field of ["trailing", "children", "footer", "value"]) render(props[field], `${id}.${field}`, seen);
    }
  }
  const clean = slots => slots.forEach(slot => slot?.cleanup?.());
  t.after(() => { for (const slots of fibers.values()) clean(slots); });
  const flush = async () => {
    for (let i = 0; i < 4; i++) {
      const seen = new Set(); tree = [];
      render(jsx(imports["./BotSpacesScreen.tsx"].BotSpacesScreen, props), "root", seen);
      for (const [id, slots] of fibers) if (!seen.has(id)) { clean(slots); fibers.delete(id); }
      effects.splice(0).forEach(effect => effect());
      await new Promise(resolve => setImmediate(resolve));
    }
  };
  const find = label => tree.find(node => node.label === label || node.accessibilityLabel === label);
  const get = label => { const node = find(label); assert.ok(node, `Missing ${label} in ${tree.map(n => n.label ?? n.accessibilityLabel ?? n.content).filter(Boolean)}`); return node; };
  return { state, views, calls, saved, store, flush, find, get, tree: () => tree, alert: () => confirmation,
    async tap(label) { const node = get(label); assert.ok(!node.disabled); node.onPress(); await flush(); },
    async back() { tree.find(n => n.type === "ManagementPage").onBack(); await flush(); },
    async type(label, value) { get(label).onChangeText(value); await flush(); },
  };
}

test("knowledge hub opens only on negotiated nodes, preserving the per-space legacy panel", async t => {
  const ui = mount(t, { state: { hub: false } });
  await ui.flush();
  assert.ok(ui.find("立即同步"));
  assert.equal(ui.find("连接知识库"), undefined);
  assert.deepEqual(ui.calls, [["list", "s1"]]);
});

test("same-name libraries, folder paging, verified Markdown, favorites and chat citation retain exact coordinates", async t => {
  const ui = mount(t);
  await ui.flush();
  await ui.tap("笔记 · a，Obsidian，就绪");
  await ui.tap("文档");
  await ui.tap("加载更多");
  assert.ok(ui.find("另一篇"));
  assert.deepEqual(ui.calls.at(-1), ["browse", "s1", "a", { prefix: "docs", cursor: "second" }]);
  await ui.tap("指南");
  assert.deepEqual(ui.calls.at(-1), ["query", "s1", "a", { ref: point.ref }]);
  assert.equal(ui.tree().find(node => node.type === "MarkdownBlock").linksEnabled, false);
  assert.ok(ui.tree().some(node => node.content?.includes("可能过期")));
  assert.ok(ui.tree().some(node => node.content?.includes("只显示部分")));
  await ui.tap("收藏");
  const [raw] = ui.saved.values();
  assert.deepEqual(JSON.parse(raw), [point]);
  assert.doesNotMatch(raw, /机密内容|指南/);
  await ui.back(); await ui.back(); await ui.back();
  assert.ok(ui.find("指南"));
  await ui.tap("我的收藏");
  assert.deepEqual(ui.calls.at(-1), ["query", "s1", "a", { ref: point.ref }]);
  await ui.tap("指南");
  await ui.tap("引用到对话");
  assert.deepEqual(ui.calls.slice(-2), [["cite", "s1", "a", point.ref, "指南"], ["close"]]);
  ui.views[0].state = "revoked";
  await ui.flush();
  assert.equal(ui.find("引用到对话"), undefined);
  assert.equal(ui.tree().find(node => node.type === "MarkdownBlock"), undefined);
});

test("scoped search never fans out to unrelated spaces, and the connector entry cannot attach a citation", async t => {
  const ui = mount(t, { props: { initialSpaceId: "s1", fromConnections: true } });
  await ui.flush();
  await ui.type("搜索笔记和文件夹", "指南");
  await new Promise(resolve => setTimeout(resolve, 350));
  await ui.flush();
  assert.deepEqual(ui.calls.filter(c => c[0] === "query"), [["query", "s1", "a", { query: "指南" }]]);
  await ui.tap("指南");
  assert.equal(ui.find("引用到对话"), undefined);
});

test("matching paths open an authorized folder in the correct Git library only", async t => {
  const ui = mount(t);
  await ui.flush();
  await ui.type("搜索笔记和文件夹", "docs");
  await new Promise(resolve => setTimeout(resolve, 350));
  await ui.flush();
  assert.equal(ui.tree().filter(row => row.label === "docs").length, 1);
  await ui.tap("docs");
  assert.deepEqual(ui.calls.at(-1), ["browse", "s1", "a", { prefix: "docs" }]);
});

test("readers discard a late response when authorization has already disappeared", async t => {
  const ui = mount(t, { props: { initialNote: point } });
  let release;
  ui.store.knowledge.query = () => new Promise(resolve => { release = resolve; });
  await ui.flush();
  ui.views[0].state = "revoked";
  await ui.flush();
  release(ok({ items: [{ ...point, title: "stale", content: "should never render" }] }));
  await ui.flush();
  assert.equal(ui.tree().find(node => node.type === "MarkdownBlock"), undefined);
  assert.equal(ui.find("引用到对话"), undefined);
});

test("an unverified space update can be refreshed without resubmitting a registration or policy", async t => {
  const ui = mount(t);
  ui.state.catalog.items.push({ ...git, libraryId: "new", label: "新库" });
  ui.store.spaces.list = async () => ok([]);
  await ui.flush();
  await ui.tap("新库，Obsidian，待授权空间");
  await ui.tap("研发"); await ui.tap("保存授权并首次同步");
  assert.equal(ui.calls.some(c => c[0] === "sync"), false);
  ui.store.spaces.list = async () => ok(ui.store.spaces.getSnapshot().items);
  await ui.tap("刷新核对授权");
  assert.equal(ui.calls.filter(c => c[0] === "save").length, 1);
  assert.equal(ui.calls.filter(c => c[0] === "sync").length, 1);
  assert.equal(ui.calls.some(c => c[0] === "register"), false);
});

test("registration never saves the token in the policy, preserves unrelated resources and requires explicit write", async t => {
  const ui = mount(t);
  await ui.flush();
  await ui.tap("连接知识库"); await ui.tap("Obsidian");
  await ui.type("知识库名称", "新库");
  await ui.type("Git 仓库地址（HTTPS）", "https://example.test/docs.git");
  assert.ok(ui.get("访问令牌（可选）").secure);
  await ui.type("访问令牌（可选）", "secret");
  await ui.tap("登记并选择空间");
  assert.equal(ui.calls.at(-1)[1].token, "secret");
  await ui.tap("研发");
  assert.equal(ui.get("允许写入新库").checked, false);
  await ui.tap("设为默认空间");
  assert.deepEqual(ui.calls.at(-1), ["default", "s1"]);
  await ui.tap("保存授权并首次同步");
  const draft = ui.calls.find(c => c[0] === "save")[1];
  assert.deepEqual(draft.resources, [{ resourceId: "mail", resourceType: "connector", actions: ["read"] },
    { resourceType: "knowledge-library", resourceId: "new", provider: "obsidian", actions: ["read", "sync", "manage"] }]);
  assert.equal(draft.expectedRevision, 1);
  assert.doesNotMatch(JSON.stringify(draft), /secret|example.test/);
  assert.deepEqual(ui.calls.filter(c => c[0] === "sync"), [["sync", "s1", "new"]]);
});

test("binding a library alongside generic MCP explains the space-specific restriction before save", async t => {
  const ui = mount(t, { connector: "mcp" });
  const hint = () => ui.tree().some(row => row.content?.includes("聊天中将停用通用 MCP"));
  await ui.flush(); await ui.tap("管理"); await ui.tap("空间与授权"); await ui.tap("研发");
  assert.equal(hint(), false);
  await ui.tap("笔记 · a");
  assert.equal(hint(), true);
  await ui.tap("笔记 · a");
  assert.equal(hint(), false);
  assert.equal(ui.calls.some(c => c[0] === "save"), false);
});

test("Git status, explicit host pull and settings revisions are scoped to the selected library", async t => {
  const ui = mount(t);
  await ui.flush(); await ui.tap("笔记 · a，Obsidian，就绪"); await ui.tap("同步");
  await ui.tap("开发机，版本不同，查看版本");
  assert.equal(ui.alert()[2][1].text, "检查并拉取");
  assert.equal(ui.calls.some(c => c[0] === "pull"), false);
  ui.alert()[2][1].onPress(); await ui.flush();
  assert.deepEqual(ui.calls.find(c => c[0] === "pull"), ["pull", "s1", "a", host.hostId, commit]);
  await ui.tap("自动检查");
  assert.deepEqual(ui.calls.find(c => c[0] === "settings"), ["settings", "s1", "a", { expectedRevision: 2, mode: "read", autoSync: true, suggest: false }]);
  await ui.tap("设置"); await ui.tap("由 DSH 电脑写入");
  assert.equal(ui.calls.filter(c => c[0] === "settings").length, 1);
  ui.alert()[2][1].onPress(); await ui.flush();
  assert.equal(ui.calls.filter(c => c[0] === "settings").at(-1)[3].mode, "dsh");
});

test("unbound registrations can resume or be removed by revision, never via a stale prompt or for an operator library", async t => {
  const orphan = { ...git, libraryId: "resume", label: "未完成" };
  const ui = mount(t, { state: { catalog: { items: [git, orphan, { ...orphan, libraryId: "static", label: "预设库", managed: true }] } } });
  await ui.flush(); await ui.tap("管理");
  assert.equal(ui.find("移除登记 预设库"), undefined);
  assert.equal(ui.find("移除登记 笔记"), undefined);
  await ui.tap("未完成");
  assert.ok(ui.find("研发"));
  await ui.back(); await ui.tap("移除登记 未完成");
  assert.equal(ui.calls.some(c => c[0] === "forget"), false);
  ui.state.catalog.items[1] = { ...orphan, revision: 3 };
  ui.alert()[2][1].onPress(); await ui.flush();
  assert.equal(ui.calls.some(c => c[0] === "forget"), false);
  await ui.tap("移除登记 未完成");
  ui.alert()[2][1].onPress(); await ui.flush();
  assert.deepEqual(ui.calls.find(c => c[0] === "forget"), ["forget", "resume", 3, { confirmed: true }]);
});

test("citation into a different space requires explicit confirmation and a current grant", async t => {
  const refs = [];
  const note = { ...point, spaceId: "s2", libraryId: "b", ref: "page" };
  const ui = mount(t, { props: { initialNote: note, onNewTopicCitation: payload => refs.push(payload) } });
  await ui.flush(); await ui.tap("引用到对话");
  assert.deepEqual(refs, []);
  assert.equal(ui.calls.some(c => c[0] === "cite"), false);
  ui.alert()[2][1].onPress();
  assert.deepEqual(refs, [{ ...note, title: "指南" }]);
  await ui.tap("引用到对话");
  ui.views.splice(1, 1);
  ui.alert()[2][1].onPress();
  assert.equal(refs.length, 1);
});

test("Notion root selection never assumes a workspace-wide grant or enables templates in read mode", async t => {
  const ui = mount(t);
  await ui.flush(); await ui.tap("笔记 · b，Notion，1 个根页面"); await ui.tap("授权范围");
  assert.equal(ui.find("初始化模板"), undefined);
  assert.equal(ui.find("自动检查"), undefined);
  await ui.tap("选择根页");
  assert.ok(ui.get("保存根页").disabled);
  ui.tree().find(node => node.accessibilityRole === "checkbox").onPress(); await ui.flush();
  await ui.tap("保存根页");
  assert.deepEqual(ui.calls.at(-1), ["roots", "s2", "b"]);
  await ui.tap("设置");
  assert.equal(ui.find("由 DSH 电脑写入"), undefined);
});

test("favorite identity includes every account and device scope, and malformed entries fail closed", () => {
  const context = { nodeId: "node", accountId: "account", registrationId: "reg", botId: "bot" };
  const session = { platformId: "platform", platformOrigin: "https://test.example" };
  const key = knowledge.knowledgeFavoritesKey(session, context);
  for (const name of Object.keys(context)) assert.notEqual(key, knowledge.knowledgeFavoritesKey(session, { ...context, [name]: "other" }));
  for (const name of Object.keys(session)) assert.notEqual(key, knowledge.knowledgeFavoritesKey({ ...session, [name]: "other" }, context));
  for (const name of Object.keys(point)) assert.notEqual(knowledge.knowledgeNoteKey(point), knowledge.knowledgeNoteKey({ ...point, [name]: "other" }));
  assert.throws(() => knowledge.readKnowledgeFavorites(JSON.stringify([{ ...point, ref: "../unsafe" }])));
  assert.deepEqual(knowledge.readKnowledgeFavorites(JSON.stringify([{ ...point, title: "not trusted" }])), [point]);
});

test("missing grants, stale copies, unverified commits and dirty hosts never offer pull", () => {
  const status = { botCommit: commit, remoteCommit: commit };
  assert.ok(knowledge.canPullKnowledge(binding, status, host));
  for (const action of ["read", "write", "sync", "manage"]) {
    assert.equal(knowledge.canPullKnowledge({ ...binding, actions: binding.actions.filter(a => a !== action) }, status, host), false);
  }
  for (const state of ["dirty", "conflict", "unknown", "offline", "current"]) assert.equal(knowledge.canPullKnowledge(binding, status, { ...host, state }), false);
  assert.equal(knowledge.canPullKnowledge({ ...binding, state: "stale" }, status, host), false);
  assert.equal(knowledge.canPullKnowledge(binding, { ...status, remoteCommit: undefined }, host), false);
});
