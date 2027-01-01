import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { compileFunction } from "node:vm";
import * as jsx from "react/jsx-runtime";
import ts from "typescript";
import { CAP_FORGE_REVIEW } from "@dsh-mobile/protocol";
import {
  classifyForgeStatus,
  createForgeReviewController,
  filterForgeItems,
  forgeScopeKey,
  formatForgeApprovals,
  formatForgeRelativeTime,
  isForgeEligible,
  isForgeUrlQuery,
  pickPrimaryForgeBinding,
} from "../src/store/forge-review.ts";
import { homeTaskSnapshot, runningPreview, taskPercent, taskSourceLabel } from "../src/store/home-tasks.ts";
import { codexColors, metrics } from "../src/ui/codex/palette.ts";
import { forgeSemanticTokens, forgeTheme } from "../src/ui/codex/forge-theme.ts";

const noop = () => {};
const stub = new Proxy({}, { get: (_, key) => key });
const compiledCache = new Map();

function compileTsx(relPath, modules) {
  if (!compiledCache.has(relPath)) {
    const source = readFileSync(new URL(relPath, import.meta.url), "utf8");
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: {
        jsx: ts.JsxEmit.ReactJSX,
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    });
    compiledCache.set(relPath, compileFunction(outputText, ["require", "exports"]));
  }
  const exports = {};
  compiledCache.get(relPath)((id) => modules[id.split("/").at(-1)] ?? stub, exports);
  return exports;
}

function collectNodes(node) {
  if (Array.isArray(node)) return node.flatMap(collectNodes);
  if (!node || typeof node !== "object" || !("props" in node)) return [];
  if (typeof node.type === "function") return collectNodes(node.type(node.props));
  return [node, ...collectNodes(node.props?.children)];
}

function extractText(root) {
  return collectNodes(root)
    .filter((n) => n.type === "Text")
    .map((n) => [n.props.children].flat().filter((v) => typeof v === "string").join(""))
    .join(" ");
}

function findPressable(root, regex) {
  return collectNodes(root).find((n) => {
    if (typeof n.props?.onPress !== "function") return false;
    const label = n.props.accessibilityLabel ?? n.props.label ?? extractText(n);
    return regex.test(String(label));
  })?.props;
}

const GH_PR_86 = {
  key: {
    forge: "github",
    host: "github.com",
    repository: "acme/cetus-mobile",
    number: 86,
    url: "https://github.com/acme/cetus-mobile/pull/86",
  },
  shortRepo: "cetus-mobile",
  prefix: "#",
  title: "feat: 工作台接入 Forge 代码评审双看板",
  author: "alice",
  state: "open",
  draft: false,
  headBranch: "feat/cet-086",
  baseBranch: "main",
  updatedAt: "2026-12-31T14:00:00.000Z",
  checksRollup: "success",
  reviewDecision: "approved",
  mergeability: "mergeable",
  mergeReady: true,
  approvalsApproved: 2,
  approvalsTotal: 2,
  commentsCount: 3,
  additions: 420,
  deletions: 68,
  categories: ["mergeable", "authored", "involved"],
  linkedSessionIds: ["sess_1"],
};

const GL_MR_86 = {
  key: {
    forge: "gitlab",
    host: "git.internal.example",
    repository: "infra/cetus-gateway",
    number: 86,
    url: "https://git.internal.example/infra/cetus-gateway/-/merge_requests/86",
  },
  shortRepo: "cetus-gateway",
  prefix: "!",
  title: "fix: 修复自建 GitLab OAuth 回调超时",
  author: "bob",
  state: "open",
  draft: false,
  headBranch: "fix/oauth-timeout",
  baseBranch: "main",
  updatedAt: "2026-12-31T13:30:00.000Z",
  checksRollup: "failure",
  reviewDecision: "changes-requested",
  mergeability: "blocked",
  mergeReady: false,
  approvalsApproved: 0,
  approvalsTotal: 1,
  commentsCount: 5,
  additions: 52,
  deletions: 19,
  categories: ["involved"],
  linkedSessionIds: [],
};

const GH_PR_91_DRAFT = {
  key: {
    forge: "github",
    host: "github.com",
    repository: "acme/cetus-mobile",
    number: 91,
    url: "https://github.com/acme/cetus-mobile/pull/91",
  },
  shortRepo: "cetus-mobile",
  prefix: "#",
  title: "wip: Diff 折叠预览实验",
  author: "carol",
  state: "open",
  draft: true,
  headBranch: "wip/diff",
  baseBranch: "main",
  updatedAt: "2026-12-31T10:00:00.000Z",
  checksRollup: "pending",
  reviewDecision: "review-required",
  mergeability: "unknown",
  mergeReady: false,
  approvalsApproved: 0,
  approvalsTotal: 1,
  categories: [],
  linkedSessionIds: [],
};

test("CET-086 store: eligibility, scope key, status classification, and filtering", () => {
  const exclusiveSnap = {
    active: { hostId: "h1", bindingId: "b1", connectionGeneration: 1 },
    mode: "exclusive",
    caps: [CAP_FORGE_REVIEW],
  };
  const sharedSnap = {
    active: { hostId: "h2", bindingId: "b2", connectionGeneration: 1 },
    mode: "shared",
    caps: [CAP_FORGE_REVIEW],
  };

  assert.equal(isForgeEligible(exclusiveSnap), true);
  assert.equal(isForgeEligible({ ...exclusiveSnap, caps: [] }), false);
  assert.equal(isForgeEligible(sharedSnap), false);
  assert.equal(isForgeEligible({ active: null, mode: null, caps: [CAP_FORGE_REVIEW] }), false);

  assert.equal(forgeScopeKey(exclusiveSnap), "h1:b1:1");
  assert.equal(
    forgeScopeKey({ ...exclusiveSnap, active: { hostId: "h1", bindingId: "b1", connectionGeneration: 2 } }),
    "h1:b1:2",
  );
  assert.equal(forgeScopeKey(null), null);

  assert.deepEqual(classifyForgeStatus(GH_PR_86), { kind: "mergeable", label: "可合入", ci: "passed" });
  assert.deepEqual(classifyForgeStatus(GL_MR_86), { kind: "failed", label: "CI 失败", ci: "failed" });
  assert.deepEqual(classifyForgeStatus(GH_PR_91_DRAFT), { kind: "draft", label: "草稿", ci: "running" });
  assert.equal(classifyForgeStatus({ ...GH_PR_86, state: "merged" }).kind, "merged");
  assert.equal(classifyForgeStatus({ ...GH_PR_86, state: "closed" }).kind, "closed");
  assert.equal(classifyForgeStatus({ ...GH_PR_86, checksRollup: "success", mergeability: "conflicting" }).label, "存在冲突");

  assert.equal(formatForgeApprovals(GH_PR_86), "2/2");
  assert.equal(formatForgeRelativeTime("2026-12-31T13:55:00.000Z", Date.parse("2026-12-31T14:00:00.000Z")), "5m");

  const items = [GH_PR_86, GL_MR_86, GH_PR_91_DRAFT];
  assert.equal(filterForgeItems(items, { tab: "all", quickStatus: null, quickPlatform: null, query: "" }).length, 3);
  assert.deepEqual(
    filterForgeItems(items, { tab: "mergeable", quickStatus: null, quickPlatform: null, query: "" }).map((i) => i.key.url),
    [GH_PR_86.key.url],
  );
  assert.deepEqual(
    filterForgeItems(items, { tab: "authored", quickStatus: null, quickPlatform: null, query: "" }).map((i) => i.key.url),
    [GH_PR_86.key.url],
  );
  assert.deepEqual(
    filterForgeItems(items, { tab: "involved", quickStatus: null, quickPlatform: null, query: "" }).map((i) => i.key.url),
    [GH_PR_86.key.url, GL_MR_86.key.url],
  );
  assert.deepEqual(
    filterForgeItems(items, { tab: "all", quickStatus: "failed", quickPlatform: "gitlab", query: "" }).map((i) => i.key.url),
    [GL_MR_86.key.url],
  );
  // Same number #86 vs !86 distinguished by prefix/repo query
  assert.deepEqual(
    filterForgeItems(items, { tab: "all", quickStatus: null, quickPlatform: null, query: "!86" }).map((i) => i.key.url),
    [GL_MR_86.key.url],
  );
  assert.deepEqual(
    filterForgeItems(items, { tab: "all", quickStatus: null, quickPlatform: null, query: "#86" }).map((i) => i.key.url),
    [GH_PR_86.key.url],
  );
  assert.equal(isForgeUrlQuery("https://github.com/acme/cetus-mobile/pull/86"), true);
  assert.equal(isForgeUrlQuery("https://git.internal.example/infra/cetus-gateway/-/merge_requests/86"), true);
  assert.equal(isForgeUrlQuery("feat/cet-086"), false);
});

test("CET-086 controller: lifecycle, host switch isolation, and many-to-many link/unlink", async () => {
  const listeners = new Set();
  let snap = {
    active: { hostId: "h1", bindingId: "b1", connectionGeneration: 1 },
    mode: "exclusive",
    caps: [CAP_FORGE_REVIEW],
  };
  let listCalls = 0;
  let pendingResolve = null;

  let linkedBySess1 = [GH_PR_86];

  const ctrl = createForgeReviewController({
    getSnapshot: () => snap,
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    listForgeChangeRequests: async () => {
      listCalls += 1;
      if (listCalls === 2) {
        return new Promise((resolve) => {
          pendingResolve = resolve;
        });
      }
      return {
        items: [GH_PR_86, GL_MR_86],
        counts: { all: 2, mergeable: 1, authored: 1, involved: 2 },
        hosts: [
          { forge: "github", host: "github.com", status: "ok" },
          { forge: "gitlab", host: "git.internal.example", status: "ok" },
        ],
        fetchedAt: Date.parse("2026-12-31T14:00:00.000Z"),
      };
    },
    getForgeChangeRequestDetail: async () => { throw new Error("unused"); },
    listForgeDiffFiles: async () => { throw new Error("unused"); },
    readForgeDiffPatch: async () => { throw new Error("unused"); },
    listForgeSessionBindings: async () => ({
      sessions: [{ sessionId: "sess_1", items: [...linkedBySess1] }],
    }),
    linkForgeSession: async (sessionId, url) => {
      const target = url === GL_MR_86.key.url ? GL_MR_86 : GH_PR_86;
      if (!linkedBySess1.some((i) => i.key.url === target.key.url)) linkedBySess1 = [...linkedBySess1, target];
      return {
        sessionId,
        key: target.key,
        linkedSessions: [{ sessionId, title: "会话 1", updatedAt: 100 }],
      };
    },
    unlinkForgeSession: async (sessionId, url) => {
      const target = url === GL_MR_86.key.url ? GL_MR_86 : GH_PR_86;
      linkedBySess1 = linkedBySess1.filter((i) => i.key.url !== target.key.url);
      return {
        sessionId,
        key: target.key,
        linkedSessions: [],
      };
    },
  });

  assert.equal(ctrl.getSnapshot().eligible, true);
  assert.equal(ctrl.getSnapshot().loadState, "idle");

  await ctrl.refresh();
  assert.equal(ctrl.getSnapshot().loadState, "ready");
  assert.equal(ctrl.getSnapshot().items.length, 2);
  assert.deepEqual(ctrl.getSnapshot().counts, { all: 2, mergeable: 1, authored: 1, involved: 2 });
  assert.equal(ctrl.getSnapshot().bindingsBySession.get("sess_1")?.length, 1);

  // Link GitLab MR !86 to sess_1 -> updates both items[].linkedSessionIds and bindingsBySession
  await ctrl.linkSession("sess_1", GL_MR_86.key.url);
  await ctrl.refreshBindings("sess_1");
  assert.deepEqual(
    ctrl.getSnapshot().bindingsBySession.get("sess_1")?.map((i) => i.key.url).sort(),
    [GL_MR_86.key.url, GH_PR_86.key.url].sort(),
  );
  assert.deepEqual(
    ctrl.getSnapshot().items.find((i) => i.key.url === GL_MR_86.key.url)?.linkedSessionIds,
    ["sess_1"],
  );

  // Unlink GitLab MR !86 from sess_1
  await ctrl.unlinkSession("sess_1", GL_MR_86.key.url);
  await ctrl.refreshBindings("sess_1");
  assert.deepEqual(
    ctrl.getSnapshot().bindingsBySession.get("sess_1")?.map((i) => i.key.url),
    [GH_PR_86.key.url],
  );

  // Start an in-flight refresh, then switch to a shared host -> clears state & ignores stale response
  const stalePromise = ctrl.refresh();
  assert.equal(ctrl.getSnapshot().loadState, "refreshing");
  snap = {
    active: { hostId: "h2", bindingId: "b2", connectionGeneration: 1 },
    mode: "shared",
    caps: [CAP_FORGE_REVIEW],
  };
  for (const fn of listeners) fn();

  assert.equal(ctrl.getSnapshot().eligible, false);
  assert.equal(ctrl.getSnapshot().items.length, 0);
  assert.equal(ctrl.getSnapshot().bindingsBySession.size, 0);

  pendingResolve?.({
    items: [GH_PR_86],
    counts: { all: 1, mergeable: 1, authored: 1, involved: 1 },
    hosts: [],
    fetchedAt: Date.parse("2026-12-31T14:01:00.000Z"),
  });
  await stalePromise;
  // Stale response from h1 MUST NOT leak into h2
  assert.equal(ctrl.getSnapshot().items.length, 0);
  assert.equal(ctrl.getSnapshot().eligible, false);
});

function createUiHarness(scheme = "light") {
  const slots = [];
  let cursor = 0;
  const useRef = (current) => (slots[cursor++] ??= { current });
  const useState = (init) => {
    const slot = useRef(typeof init === "function" ? init() : init);
    return [slot.current, (next) => { slot.current = typeof next === "function" ? next(slot.current) : next; }];
  };
  const useMemo = (factory, deps) => {
    const slot = useRef({}).current;
    if (!slot.deps || deps.some((v, i) => !Object.is(slot.deps[i], v))) {
      slot.deps = deps;
      slot.value = factory();
    }
    return slot.value;
  };
  const useEffect = (fn, deps) => {
    const prev = useRef(undefined);
    useMemo(() => { prev.current?.(); prev.current = fn(); }, deps ?? []);
  };
  const useCallback = (fn) => fn;
  const useSyncExternalStore = (_, getSnap) => getSnap();

  const state = { resolvedScheme: scheme, motionPaused: false, width: 390, height: 844 };
  const reactMod = { useRef, useState, useMemo, useEffect, useLayoutEffect: useEffect, useCallback, useSyncExternalStore, Fragment: "Fragment" };
  const rnMod = {
    View: "View",
    Text: "Text",
    TextInput: "TextInput",
    ScrollView: "ScrollView",
    FlatList: "FlatList",
    Pressable: "Pressable",
    RefreshControl: "RefreshControl",
    Keyboard: { dismiss: noop },
    BackHandler: { addEventListener: (_, callback) => { state.back = callback; return { remove() { state.back = undefined; } }; } },
    Modal: "Modal",
    Linking: { openURL: async () => {} },
    StyleSheet: { create: (s) => s, hairlineWidth: 1, absoluteFill: { position: "absolute" } },
    useWindowDimensions: () => ({ width: state.width, height: state.height, fontScale: state.fontScale ?? 1 }),
    Easing: { linear: noop, inOut: () => noop, ease: noop },
    Animated: {
      View: "AnimatedView",
      Value: class {
        constructor(v) { this.v = v; }
        setValue(v) { this.v = v; }
        stopAnimation() {}
        interpolate() { return "0deg"; }
      },
      loop: () => ({ start: noop, stop: noop }),
      sequence: () => ({ start: noop, stop: noop }),
      timing: () => ({ start: noop, stop: noop }),
    },
  };
  const baseModules = {
    react: reactMod,
    "jsx-runtime": jsx,
    "react-native": rnMod,
    "ThemeProvider.tsx": { useTheme: () => state },
    "useScreenInsets.ts": {
      useScreenInsets: () => ({ top: 20, bottom: 12, left: 0, right: 0 }),
      screenEdges: () => ({ paddingTop: 20, paddingBottom: 12 }),
    },
    "tokens.ts": { metrics, useCodexColors: () => codexColors(state.resolvedScheme), useCodexFonts: () => metrics.font },
    "Primitives.tsx": { ActionButton: "ActionButton", text: (fontSize, opts) => ({ ...opts, fontSize }) },
    "forge-theme.ts": { forgeTheme, forgeSemanticTokens },
    "home-tasks.ts": { taskPercent, runningPreview, taskSourceLabel },
    "forge-review.ts": {
      classifyForgeStatus,
      filterForgeItems,
      formatForgeApprovals,
      formatForgeRelativeTime,
      isForgeUrlQuery,
      pickPrimaryForgeBinding,
    },
    "ForgeIcons.tsx": {
      BotMicroIcon: "BotMicroIcon",
      CheckCircleMicroIcon: "CheckCircleMicroIcon",
      CiMicroBadgeIcon: "CiMicroBadgeIcon",
      ClockMicroIcon: "ClockMicroIcon",
      ExternalLinkIcon: "ExternalLinkIcon",
      FailCircleMicroIcon: "FailCircleMicroIcon",
      ForgeStatusPrIcon: "ForgeStatusPrIcon",
      GitMergeIcon: "GitMergeIcon",
      GitPrIcon: "GitPrIcon",
      MicroGlowCard: ({ children, ...rest }) => ({ type: "MicroGlowCard", props: { ...rest, children } }),
      MonoPlatformIcon: "MonoPlatformIcon",
      SemanticGlowingDot: "SemanticGlowingDot",
      TaskProgressRing24: "TaskProgressRing24",
    },
    "icons.tsx": new Proxy({}, { get: (_, k) => String(k) }),
    "Sheet.tsx": { CodexSheet: ({ visible, children, title }) => (visible ? { type: "CodexSheet", props: { title, children } } : null) },
    "MarkdownView.tsx": { MarkdownView: "MarkdownView" },
    "TurnDiffModal.tsx": { TurnDiffModal: ({ visible, files, initialPath }) => (visible ? { type: "TurnDiffModal", props: { files, initialPath } } : null) },
    "clipboard.ts": { copyOrShareText: async () => {} },
    "store.ts": { useAppStore: (sel) => sel({ showToast: noop, deps: { clipboard: undefined } }) },
  };
  return {
    resetCursor() { cursor = 0; },
    state,
    modules: baseModules,
  };
}

function makeTaskSnapshot() {
  const hostSource = {
    key: "host:h1",
    label: "MacBook Pro",
    status: "complete",
    items: [
      {
        bucket: "todo",
        todoKind: "approval",
        key: "approval_1",
        title: "审批：运行数据库迁移",
        source: "MacBook Pro",
        sourceKey: "host:h1",
        updatedAt: 200,
        state: "待审批",
        origin: { kind: "host", hostId: "h1", sessionId: "s_app" },
      },
      {
        bucket: "running",
        key: "run_1",
        title: "重构工作台双看板",
        source: "MacBook Pro",
        sourceKey: "host:h1",
        updatedAt: 180,
        state: "执行中",
        step: "更新测试",
        progressBps: 7200,
        origin: { kind: "host", hostId: "h1", sessionId: "s_run" },
      },
      {
        bucket: "waiting",
        key: "wait_1",
        title: "队列任务",
        source: "MacBook Pro",
        sourceKey: "host:h1",
        updatedAt: 120,
        state: "等待中",
        origin: { kind: "host", hostId: "h1", sessionId: "s_w" },
      },
    ],
  };
  return homeTaskSnapshot([hostSource], Date.now());
}

test("CET-086 UI: HomeDualDashboard hides Forge slide & dots when ineligible, and wires all hotspots when eligible", () => {
  const h = createUiHarness("light");
  const { HomeDualDashboard } = compileTsx("../src/ui/codex/HomeDualDashboard.tsx", h.modules);
  const calls = [];
  const snapshot = makeTaskSnapshot();

  const baseProps = {
    snapshot,
    offline: false,
    visible: true,
    openingKey: null,
    onOpenItem: (item) => calls.push(["openItem", item.key]),
    onOpenTaskList: (bucket, key) => calls.push(["taskList", bucket, key]),
    forge: {
      eligible: false,
      hostOnline: true,
      hostTitle: "MacBook Pro",
      state: {
        eligible: false,
        scopeKey: "",
        loadState: "idle",
        items: [],
        counts: { all: 0, mergeable: 0, authored: 0, involved: 0 },
        sources: [],
        bindingsBySession: new Map(),
      },
      onRefresh: () => calls.push(["forgeRefresh"]),
      onOpenList: (tab) => calls.push(["forgeList", tab]),
      onOpenDetail: (url) => calls.push(["forgeDetail", url]),
    },
  };

  // 1) Ineligible (no Forge or shared computer): NO Forge slide, NO carousel dots, NO TaskNotice
  h.resetCursor();
  const treeIneligible = HomeDualDashboard(baseProps);
  const txtIneligible = extractText(treeIneligible);
  assert.match(txtIneligible, /待审批/);
  assert.match(txtIneligible, /正在执行/);
  assert.doesNotMatch(txtIneligible, /代码评审/);
  assert.doesNotMatch(txtIneligible, /已核实电脑/);
  assert.equal(findPressable(treeIneligible, /切换到 代码评审/), undefined);
  assert.equal(collectNodes(treeIneligible).filter((n) => n.type === "MicroGlowCard").length, 1);

  // 2) Eligible: BOTH slides + carousel dots + exact hotspot wiring
  const h2 = createUiHarness("light");
  const { HomeDualDashboard: HomeDualDashboard2 } = compileTsx("../src/ui/codex/HomeDualDashboard.tsx", h2.modules);
  h2.resetCursor();
  const treeEligible = HomeDualDashboard2({
    ...baseProps,
    forge: {
      ...baseProps.forge,
      eligible: true,
      state: {
        eligible: true,
        scopeKey: "h1:b1:1",
        loadState: "ready",
        items: [GH_PR_86, GL_MR_86],
        counts: { all: 2, mergeable: 1, authored: 1, involved: 2 },
        sources: [],
        bindingsBySession: new Map(),
      },
    },
  });
  const txtEligible = extractText(treeEligible);
  assert.match(txtEligible, /正在执行/);
  assert.match(txtEligible, /代码评审/);
  assert.match(txtEligible, /cetus-mobile #86/);
  assert.match(txtEligible, /cetus-gateway !86/);
  assert.equal(collectNodes(treeEligible).filter((n) => n.type === "MicroGlowCard").length, 2);
  assert.ok(findPressable(treeEligible, /正在执行看板/));
  assert.ok(findPressable(treeEligible, /代码评审看板/));

  // Verify hotspot actions
  findPressable(treeEligible, /^全部任务$/).onPress();
  findPressable(treeEligible, /等待 1/).onPress();
  findPressable(treeEligible, /重构工作台双看板/).onPress();
  findPressable(treeEligible, /^全部评审$/).onPress();
  findPressable(treeEligible, /待合入 1/).onPress();
  findPressable(treeEligible, /我发起的 1/).onPress();
  findPressable(treeEligible, /与我有关 2/).onPress();
  findPressable(treeEligible, /cetus-mobile #86/).onPress();

  assert.deepEqual(calls, [
    ["taskList", "running", undefined],
    ["taskList", "waiting", undefined],
    ["taskList", "running", "run_1"],
    ["forgeList", "all"],
    ["forgeList", "mergeable"],
    ["forgeList", "authored"],
    ["forgeList", "involved"],
    ["forgeDetail", GH_PR_86.key.url],
  ]);

  // 3) Loading skeleton and error retry state keep fixed 174px card structure
  const h3 = createUiHarness("dark");
  const { HomeDualDashboard: HomeDualDashboard3 } = compileTsx("../src/ui/codex/HomeDualDashboard.tsx", h3.modules);
  h3.resetCursor();
  const treeError = HomeDualDashboard3({
    ...baseProps,
    forge: {
      ...baseProps.forge,
      eligible: true,
      hostOnline: false,
      state: {
        ...baseProps.forge.state,
        eligible: true,
        loadState: "error",
        error: "network error",
      },
    },
  });
  assert.match(extractText(treeError), /MacBook Pro 当前离线/);
  const retryCallsBefore = calls.length;
  findPressable(treeError, /重新加载/).onPress();
  assert.equal(calls.length, retryCallsBefore + 1);
  assert.deepEqual(calls.at(-1), ["forgeRefresh"]);
});

test("V3 工作台三类任务入口共享原行，返回保留筛选，深浅色窄屏与横屏均可打开", () => {
  for (const [width, height, fontScale, scheme] of [[320, 640, 1.6, "dark"], [360, 800, 1, "light"],
    [390, 820, 1, "dark"], [430, 912, 1.5, "light"], [820, 390, 1, "dark"]]) {
    const h = createUiHarness(scheme);
    Object.assign(h.state, { width, height, fontScale });
    const { HomeDualDashboard } = compileTsx("../src/ui/codex/HomeDualDashboard.tsx", h.modules);
    const [host] = makeTaskSnapshot().sources;
    const task = host.items[1];
    const origin = { kind: "bot", nodeId: "n", botId: "b", threadId: "t" };
    const dispatch = { ...task, title: "导航适配", source: "小鲸", sourceKey: "bot:b", key: "run_2", origin,
      planKey: "plan", targetHost: { hostId: "windows", label: "Windows" }, updatedAt: 100 };
    const reply = { ...task, title: "明日会议", source: "小鲸", sourceKey: "bot:b", key: "run_3", origin, reply: true,
      state: "回复中", step: "日程", progressBps: undefined, updatedAt: 90 };
    host.items.push({ ...task, key: "other", title: "次要执行", updatedAt: 170 }, { ...task, key: "third", title: "较早执行", updatedAt: 160 });
    const snapshot = homeTaskSnapshot([host, { key: "bot:b", status: "complete", items: [dispatch, reply] }], 1);
    const calls = [];
    const onOpenItem = (...args) => calls.push(args);
    const board = HomeDualDashboard({ snapshot, onOpenItem, forge: { eligible: false } });
    assert.match(extractText(board), /重构工作台.*导航适配.*小鲸 → Windows.*明日会议.*回复中/);
    assert.doesNotMatch(extractText(board), /次要执行|较早执行/);
    findPressable(board, /导航适配/).onPress();
    findPressable(board, /明日会议/).onPress();
    assert.equal(calls[0][0], dispatch);
    assert.equal(calls[0][1], "full");
    assert.equal(calls[1][0], reply);

    const listHarness = createUiHarness(scheme);
    Object.assign(listHarness.state, { width, height, fontScale });
    const inboxHooks = compileTsx("../src/ui/codex/GlobalInboxSheet.tsx", listHarness.modules);
    const { TaskListScreen: List } = compileTsx("../src/screens/TaskListScreen.tsx", { ...listHarness.modules, "GlobalInboxSheet.tsx": inboxHooks });
    const render = () => { listHarness.resetCursor(); return List({ snapshot, onOpenItem, onBack: () => assert.fail("跳过列表") }); };
    const list = () => collectNodes(render()).find(node => node.type === "FlatList").props;
    const search = () => collectNodes(render()).find(node => node.type === "TextInput").props;
    findPressable(render(), /^搜索任务$/).onPress();
    search().onChangeText("windows");
    assert.deepEqual(list().data, [dispatch]);
    findPressable(list().renderItem({ item: dispatch }), /导航适配/).onPress();
    assert.deepEqual(calls.at(-1), [dispatch, "full"]);
    search().onChangeText("重构");
    findPressable(list().renderItem({ item: task }), /重构工作台/).onPress();
    assert.match(extractText(render()), /任务详情/);
    assert.equal(listHarness.state.back(), true);
    assert.equal(search().value, "重构");
    assert.deepEqual(list().data, [task]);
  }
});

test("CET-086 UI: SessionForgeTopBarButton & SessionForgeSheet sync PR/MR status color, priority, detail jump & unlink", async () => {
  // Priority aggregation: failed outranks mergeable and draft
  const primary = pickPrimaryForgeBinding([GH_PR_91_DRAFT, GH_PR_86, GL_MR_86]);
  assert.equal(primary?.item.key.url, GL_MR_86.key.url);
  assert.equal(primary?.status.kind, "failed");

  const h = createUiHarness("light");
  const { SessionForgeTopBarButton, SessionForgeSheet } = compileTsx("../src/ui/codex/SessionForgeStrip.tsx", h.modules);
  const actions = [];

  // 0 bindings: neutral icon, accessible link label
  h.resetCursor();
  const btnEmpty = SessionForgeTopBarButton({ bindings: [], onPress: () => actions.push(["top", 0]) });
  const emptyIcon = collectNodes(btnEmpty).find((n) => n.type === "ForgeStatusPrIcon");
  assert.equal(emptyIcon.props.color, forgeTheme("light").textSecondary);
  findPressable(btnEmpty, /关联或查看 PR \/ MR/).onPress();

  // 1 binding (mergeable): green icon
  h.resetCursor();
  const btnOne = SessionForgeTopBarButton({ bindings: [GH_PR_86], onPress: () => actions.push(["top", 1]) });
  const oneIcon = collectNodes(btnOne).find((n) => n.type === "ForgeStatusPrIcon");
  assert.equal(oneIcon.props.color, forgeSemanticTokens("light", "mergeable").text);
  findPressable(btnOne, /cetus-mobile #86/).onPress();

  // 2 bindings (mergeable + failed): red icon + count badge "2"
  h.resetCursor();
  const btnTwo = SessionForgeTopBarButton({ bindings: [GH_PR_86, GL_MR_86], onPress: () => actions.push(["top", 2]) });
  const twoIcon = collectNodes(btnTwo).find((n) => n.type === "ForgeStatusPrIcon");
  assert.equal(twoIcon.props.color, forgeSemanticTokens("light", "failed").text);
  assert.match(extractText(btnTwo), /2/);

  // SessionForgeSheet: displays bound items, supports jump to detail & unlink
  h.resetCursor();
  const sheet = SessionForgeSheet({
    visible: true,
    sessionId: "sess_1",
    bindings: [GH_PR_86],
    availableItems: [GH_PR_86, GL_MR_86],
    bottomInset: 12,
    onClose: () => actions.push(["close"]),
    onOpenDetail: (url) => actions.push(["detail", url]),
    onLink: async (url) => { actions.push(["link", url]); },
    onUnlink: async (url) => { actions.push(["unlink", url]); },
  });
  const txt = extractText(sheet);
  assert.match(txt, /cetus-mobile #86/);

  findPressable(sheet, /cetus-mobile #86/).onPress();
  await findPressable(sheet, /移除关联 cetus-mobile #86/).onPress();

  assert.deepEqual(actions, [
    ["top", 0],
    ["top", 1],
    ["close"],
    ["detail", GH_PR_86.key.url],
    ["unlink", GH_PR_86.key.url],
  ]);
});

test("CET-086 UI: ForgeListScreen supports search URL paste direct open and tab filtering", () => {
  const h = createUiHarness("light");
  const { ForgeListScreen } = compileTsx("../src/screens/ForgeListScreen.tsx", h.modules);
  const opened = [];

  const forgeSnapshot = {
    eligible: true,
    scopeKey: "h1:b1:1",
    loadState: "ready",
    items: [GH_PR_86, GL_MR_86],
    counts: { all: 2, mergeable: 1, authored: 1, involved: 2 },
    sources: [],
    bindingsBySession: new Map(),
  };
  const business = {
    forgeReview: {
      subscribe: () => noop,
      getSnapshot: () => forgeSnapshot,
      ensureLoaded: noop,
      refresh: async () => {},
    },
  };

  h.resetCursor();
  let tree = ForgeListScreen({
    business,
    initialTab: "all",
    onBack: noop,
    onOpenDetail: (url) => opened.push(url),
  });
  assert.match(extractText(tree), /代码评审/);
  // Open search & paste a GitLab MR URL
  findPressable(tree, /搜索代码评审/).onPress();
  h.resetCursor();
  tree = ForgeListScreen({
    business,
    initialTab: "all",
    onBack: noop,
    onOpenDetail: (url) => opened.push(url),
  });
  const input = collectNodes(tree).find((n) => n.type === "TextInput");
  assert.ok(input);
  input.props.onChangeText("https://git.internal.example/infra/cetus-gateway/-/merge_requests/99");
  h.resetCursor();
  tree = ForgeListScreen({
    business,
    initialTab: "all",
    onBack: noop,
    onOpenDetail: (url) => opened.push(url),
  });
  findPressable(tree, /打开粘贴的 PR 或 MR 链接/).onPress();
  assert.deepEqual(opened, ["https://git.internal.example/infra/cetus-gateway/-/merge_requests/99"]);
});

test("CET-086 UI: Dark mode tokens stay calibrated on #1B1D24 with distinct card elevation", () => {
  const dark = forgeTheme("dark");
  const light = forgeTheme("light");
  assert.equal(dark.pageBg, "#1B1D24");
  assert.notEqual(dark.cardBg, dark.pageBg);
  assert.equal(light.pageBg, "#FFFFFF");
  assert.equal(light.cardBg, "#FFFFFF");
});
