/**
 * Real CodexControlScreen -> real SessionRow -> real useLongPressDrag tests.
 * Native rendering/animation are observable leaves; every real component owns
 * persistent hook slots and committed effect cleanups. This verifies JS wiring,
 * not Android touch arbitration, pixels, or a physical-device acceptance run.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { codexColors } from "../src/ui/codex/palette.ts";

const sourceRoot = new URL("../src/", import.meta.url);
const screenUrl = new URL("screens/CodexControlScreen.tsx", sourceRoot).href;
const rowUrl = new URL("ui/codex/SessionRow.tsx", sourceRoot).href;
const gestureUrl = new URL("ui/codex/useLongPressDrag.ts", sourceRoot).href;
const stubUrl = "session-drag-test:native";
const jsxUrl = "session-drag-test:jsx";
const runtimeKey = "__sessionDragUiTest";
const realImports = new Set([
  "../store/logic.ts", "../../store/logic.ts", "../store/workspaces.ts", "../ui/codex/view-model.ts",
  "../ui/codex/session-organization.ts", "./session-organization.ts", "../version.ts",
  "../ui/codex/SessionRow.tsx", "./useLongPressDrag.ts",
]);
registerHooks({
  resolve(specifier, context, next) {
    if ([screenUrl, rowUrl, gestureUrl].includes(context.parentURL)) {
      if (specifier === "react/jsx-runtime") return { url: jsxUrl, shortCircuit: true };
      if (!realImports.has(specifier)) return { url: stubUrl, shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === screenUrl || url === rowUrl) return { format: "module", shortCircuit: true,
      source: ts.transpileModule(readFileSync(new URL(url), "utf8"), {
        fileName: new URL(url).pathname,
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX },
      }).outputText };
    if (url === jsxUrl) return { format: "module", shortCircuit: true, source: `
      export const jsx=(type,props,key)=>({type,props:props??{},key}); export const jsxs=jsx; export const Fragment="Fragment";
    ` };
    if (url === stubUrl) return { format: "module", shortCircuit: true, source: `
      const runtime=()=>globalThis.${runtimeKey};
      export const useRef=value=>runtime().useRef(value),useState=value=>runtime().useState(value),
        useMemo=(factory,deps)=>runtime().useMemo(factory,deps),useEffect=(effect,deps)=>runtime().useEffect(effect,deps);
      export const useAppStore=selector=>selector(runtime().storeState),useAppStoreApi=()=>runtime().store;
      export const useCodexColors=()=>runtime().colors,useNow=()=>1761600000000;
      export const Animated={Value:class{constructor(value){this.value=value}setValue(value){this.value=value}stopAnimation(done){done?.(this.value)}},
        View:"Animated.View",timing:(value,options)=>({start:done=>{value.setValue(options.toValue);done?.({finished:true})},stop:()=>{}})};
      export const PanResponder={create:config=>{runtime().responders++;return{panHandlers:{
        onStartShouldSetResponder:config.onStartShouldSetPanResponder,
        onResponderGrant:config.onPanResponderGrant,onResponderStart:config.onPanResponderStart,
        onResponderMove:config.onPanResponderMove,onResponderRelease:config.onPanResponderRelease,
        onResponderTerminate:config.onPanResponderTerminate,onResponderTerminationRequest:config.onPanResponderTerminationRequest}}}};
      export const Keyboard={dismiss:()=>{}},StatusBar={currentHeight:24};
      export const ActivityIndicator="ActivityIndicator",Pressable="Pressable",RefreshControl="RefreshControl",ScrollView="ScrollView",Text="Text",View="View";
      export const KeyboardViewport="KeyboardViewport",BrandLockup="BrandLockup",PendingCardView="PendingCardView",ToastHost="ToastHost",
        CodexAppBar="CodexAppBar",CodexChipRail="CodexChipRail",CodexSearchBar="CodexSearchBar",AttachmentDock="AttachmentDock",
        AttachmentTray="AttachmentTray",DshSessionConfig="DshSessionConfig",DshSelectionSheet="DshSelectionSheet",CodexComposer="CodexComposer",
        ActionButton="ActionButton",Badge="Badge",Card="Card",Hint="Hint",SectionHeader="SectionHeader",ListRow="ListRow",
        CodexSheet="CodexSheet",Drawer="Drawer",DrawerSectionLabel="DrawerSectionLabel",SheetRow="SheetRow",SessionGroupHeader="SessionGroupHeader",
        WorkspaceActivityBadges="WorkspaceActivityBadges",WorkspaceStrip="WorkspaceStrip",ArchivedFilterSheet="ArchivedFilterSheet",
        ArchiveRunningConfirmSheet="ArchiveRunningConfirmSheet",RenameSessionSheet="RenameSessionSheet",SessionActionSheet="SessionActionSheet";
      export const ArchiveIcon="ArchiveIcon",ChevronRightIcon="ChevronRightIcon",GearIcon="GearIcon",InfoIcon="InfoIcon",LaptopIcon="LaptopIcon",
        MailIcon="MailIcon",PlusIcon="PlusIcon",PowerIcon="PowerIcon",RefreshIcon="RefreshIcon",StopIcon="StopIcon",GripIcon="GripIcon";
      export const text=(fontSize,options={})=>({fontSize,...options});
      export {metrics,COMPOSER_CLEARANCE} from ${JSON.stringify(new URL("ui/codex/palette.ts", sourceRoot).href)};
      export const avatarStateFor=()=>({kind:"idle"}),groupWorkspaceOptions=()=>[];
      export const useAttachmentDraft=()=>runtime().attachmentDraft;
      export const sendNewThreadCommand=async()=>"sent";
    ` };
    return next(url, context);
  },
});
const { CodexControlScreen } = await import(screenUrl);
const { SessionRow } = await import(rowUrl);
const { DRAG_HOLD_MS } = await import(gestureUrl);
const sameDeps = (a, b) => a !== undefined && b !== undefined && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
const row = (sessionId, workspaceId = "w1", extra = {}) => ({ sessionId, workspaceId, title: sessionId, updatedAt: 1761500000000, ...extra });
const workspace = workspaceId => ({ workspaceId, title: workspaceId, path: `D:/${workspaceId}`, sessionCount: 4, runningCount: 0 });
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const event = (pageY, touches = 1) => ({ nativeEvent: { pageY, touches: Array.from({ length: touches }, () => ({ pageY })) } });
const gesture = (dy = 0, touches = 1) => ({ dy, dx: 0, numberActiveTouches: touches, y0: 300, moveY: 300 + dy });
function findAll(tree, predicate, out = []) {
  if (Array.isArray(tree)) { for (const child of tree) findAll(child, predicate, out); return out; }
  if (tree === null || tree === undefined || typeof tree !== "object") return out;
  if (predicate(tree)) out.push(tree);
  findAll(tree.props?.children, predicate, out);
  return out;
}
function flattenedStyle(style) {
  return Array.isArray(style) ? Object.assign({}, ...style.map(flattenedStyle)) : style ?? {};
}

function fixture(t, patch = {}) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const components = new Map(), effects = [], measured = new Set(), listeners = new Set();
  let instance, dirty = false, destroyed = false;
  const calls = { reorders: [], loads: 0, scrolls: [], toasts: [] };
  const asyncNoop = async () => true;
  const runtime = {
    colors: codexColors("dark"), responders: 0, rows: new Map(), tree: null,
    attachmentDraft: { attachments: [], effectiveAttachments: [], busy: false, open: false, clear() {}, close() {}, toggle() {}, remove() {}, async pick() {} },
    storeState: {
      deps: {},
      hosts: [{ binding: { hostId: "computer", bindingId: "binding-1", hostName: "Computer", platform: "windows" }, online: true, revoked: false }],
      currentHostId: "computer", phase: { kind: "ready", generation: 1, hostBootId: "boot" }, activeSessionId: null,
      sessions: [row("a"), row("b"), row("c"), row("d")], sessionsTotal: 4, sessionsHasMore: false, sessionsLoading: false,
      sessionsLoadingMore: false, workspacesLoading: false, workspaces: { items: [workspace("w1"), workspace("w2")], pinnedSessionIds: [], archivedSessionIds: [] },
      workspaceFilter: ["w1"], createWorkspaceId: "w1", archivedFilter: "hide", archiveCapability: true, pinCapability: true,
      reorderCapability: true, pending: {}, pendingLoading: false, creatingSession: false, sending: false, attachmentCapability: false,
      attachmentLimits: { maxCount: 4 }, attachmentUploads: {},
      selectHost: asyncNoop, refreshSessions: asyncNoop, searchSessions: asyncNoop, refreshPending: asyncNoop, refreshHosts: asyncNoop,
      refreshWorkspaces: asyncNoop, connectCurrentHost: asyncNoop, createSession: asyncNoop, openSession: asyncNoop, sendChatMessage: asyncNoop,
      respondApproval: asyncNoop, respondQuestion: asyncNoop, startPairingFlow() {}, navigate() {}, disconnect: asyncNoop,
      stopCurrentSession: asyncNoop, renameSession: asyncNoop, selectWorkspace() {}, setArchivedFilter: asyncNoop,
      archiveSession: asyncNoop, unarchiveSession: asyncNoop, pinSession: asyncNoop, unpinSession: asyncNoop, forkSession: asyncNoop,
      showToast: (...args) => calls.toasts.push(args),
      reorderSession: async (...args) => { calls.reorders.push(args); return true; },
      loadMoreSessions: async () => { calls.loads++; },
      ...patch,
    },
    store: {
      getState: () => runtime.storeState,
      setState: value => runtime.setState(value),
      subscribe: callback => { listeners.add(callback); return () => listeners.delete(callback); },
    },
    scrollRef: { scrollTo: options => calls.scrolls.push(options), measureInWindow: done => done(0, 100, 400, 600),
      measure: done => done(0, 0, 400, 600, 0, 100), setNativeProps() {} },
    enter(key, render) {
      const previous = instance;
      let state = components.get(key);
      if (!state) { state = { slots: [], cursor: 0, alive: true }; components.set(key, state); }
      state.cursor = 0; instance = state;
      const result = render(); instance = previous; return result;
    },
    useRef(initial) {
      const index = instance.cursor++;
      if (!(index in instance.slots)) instance.slots[index] = { current: initial };
      return instance.slots[index];
    },
    useState(initial) {
      const target = instance, index = target.cursor++;
      if (!(index in target.slots)) target.slots[index] = { value: typeof initial === "function" ? initial() : initial };
      return [target.slots[index].value, next => {
        assert.equal(target.alive, true, "state must not update an unmounted component");
        const value = typeof next === "function" ? next(target.slots[index].value) : next;
        if (!Object.is(value, target.slots[index].value)) { target.slots[index].value = value; dirty = true; }
      }];
    },
    useMemo(factory, deps) {
      const index = instance.cursor++;
      if (!(index in instance.slots) || !sameDeps(instance.slots[index].deps, deps)) instance.slots[index] = { value: factory(), deps };
      return instance.slots[index].value;
    },
    useEffect(effect, deps) {
      const target = instance, index = target.cursor++;
      if (!(index in target.slots) || !sameDeps(target.slots[index].deps, deps)) {
        const previous = target.slots[index];
        target.slots[index] = { deps, cleanup: previous?.cleanup };
        effects.push(() => { target.slots[index].cleanup?.(); target.slots[index].cleanup = effect(); });
      }
    },
    expand(node) {
      if (Array.isArray(node)) return node.map(child => runtime.expand(child));
      if (node === null || node === undefined || typeof node !== "object") return node;
      if (node.type === SessionRow) {
        const id = node.props.session.sessionId;
        const tree = runtime.enter(`row:${id}`, () => runtime.expand(SessionRow(node.props)));
        runtime.rows.set(id, { props: node.props, tree });
        return tree;
      }
      const result = { ...node, props: { ...node.props, children: runtime.expand(node.props?.children) } };
      if (result.type === "ScrollView" && result.props.ref) result.props.ref.current = runtime.scrollRef;
      return result;
    },
    render() {
      globalThis[runtimeKey] = runtime; dirty = false; runtime.rows.clear();
      runtime.tree = runtime.enter("screen", () => runtime.expand(CodexControlScreen()));
      for (const [key, component] of components) {
        if (key.startsWith("row:") && !runtime.rows.has(key.slice(4)) && component.alive) {
          component.alive = false;
          for (const slot of component.slots) slot?.cleanup?.();
          components.delete(key);
        }
      }
      while (effects.length) effects.shift()();
      for (const [id, value] of runtime.rows) {
        if (!measured.has(id)) {
          measured.add(id);
          value.tree.props?.onLayout?.({ nativeEvent: { layout: { x: 0, y: value.props.index * 100, width: 400, height: 100 } } });
        }
      }
      if (!measured.has("viewport")) {
        measured.add("viewport");
        runtime.scroll.props.onLayout?.({ nativeEvent: { layout: { x: 0, y: 100, width: 400, height: 600 } } });
        runtime.scroll.props.onContentSizeChange?.(400, 1600);
      }
    },
    flush() { let attempts = 0; do { runtime.render(); assert.ok(++attempts < 30, "effects should settle"); } while (dirty && !destroyed); },
    setState(patch) {
      const previous = runtime.storeState;
      runtime.storeState = { ...previous, ...(typeof patch === "function" ? patch(previous) : patch) };
      dirty = true; for (const listener of listeners) listener(runtime.storeState, previous);
    },
    get scroll() { return findAll(runtime.tree, node => node.type === "ScrollView")[0]; },
    grip(id) {
      const row = runtime.rows.get(id);
      assert.ok(row, `real SessionRow ${id} is mounted`);
      return findAll(row.tree, node => node.type === "View" && typeof node.props.onResponderGrant === "function")[0];
    },
    grant(id, y = 300) { runtime.grip(id).props.onResponderGrant(event(y), gesture()); runtime.flush(); },
    move(id, y, start = 300) { runtime.grip(id).props.onResponderMove(event(y), gesture(y - start)); runtime.flush(); },
    release(id, y = 300, start = 300) { runtime.grip(id).props.onResponderRelease(event(y, 0), gesture(y - start, 0)); runtime.flush(); },
    advance(ms = DRAG_HOLD_MS) { t.mock.timers.tick(ms); runtime.flush(); },
    async settle() { for (let index = 0; index < 12; index++) { await Promise.resolve(); if (!destroyed) runtime.flush(); } },
    dispose() {
      if (destroyed) return;
      destroyed = true;
      // Child effects are torn down while the parent still exists, as a removed
      // native grip may tell the owner to cancel its drag before parent disposal.
      for (const [key, target] of [...components].reverse()) {
        target.alive = false; for (const slot of target.slots) slot?.cleanup?.();
      }
      listeners.clear();
    },
  };
  runtime.flush(); t.after(() => runtime.dispose());
  return { runtime, calls };
}

function shift(runtime, id) {
  const value = flattenedStyle(runtime.rows.get(id).tree.props.style).transform?.find(item => "translateY" in item)?.translateY;
  return typeof value === "number" ? value : value?.value ?? 0;
}

// Native host rendering is stubbed, but all gesture and owner callbacks below
// come from the actual screen, actual SessionRow, and actual gesture hook.
test("real screen renders independent SessionRow grips on native Views and a short tap opens only that session's menu", t => {
  const { runtime, calls } = fixture(t);
  assert.equal(runtime.rows.size, 4);
  assert.equal(runtime.responders, 4);
  const grip = runtime.grip("b");
  assert.equal(grip.type, "View");
  assert.match(grip.props.accessibilityLabel, /b/);
  runtime.grant("b"); runtime.release("b");
  const sheet = findAll(runtime.tree, node => node.type === "SessionActionSheet")[0];
  assert.equal(sheet.props.visible, true);
  assert.equal(sheet.props.session.sessionId, "b");
  assert.deepEqual(calls.reorders, []);
  runtime.advance();
  assert.deepEqual(calls.reorders, []);
});

test("hold and move disable scrolling, float the touched row, shift its neighbour, and commit one correct before id", async t => {
  const { runtime, calls } = fixture(t);
  const responderCount = runtime.responders;
  runtime.grant("a"); runtime.advance();
  assert.equal(runtime.scroll.props.scrollEnabled, false);
  runtime.move("a", 420);
  assert.equal(shift(runtime, "a"), 120);
  assert.equal(shift(runtime, "b"), -100);
  assert.equal(shift(runtime, "c"), 0);
  assert.equal(runtime.responders, responderCount, "rerenders must not replace the live responders");
  runtime.release("a", 420); await runtime.settle();
  assert.deepEqual(calls.reorders, [["a", "c"]]);
  assert.equal(runtime.scroll.props.scrollEnabled, true);
  assert.equal(shift(runtime, "a"), 0);
  assert.equal(findAll(runtime.tree, node => node.type === "SessionActionSheet")[0].props.visible, false);
});

test("drag preview and final drop stay inside the original workspace and exclude pinned neighbours", async t => {
  const { runtime, calls } = fixture(t, {
    sessions: [row("pinned", "w1", { pinned: true }), row("a"), row("b"), row("c"), row("other", "w2")],
    sessionsTotal: 5, workspaceFilter: [], workspaces: { items: [workspace("w1"), workspace("w2")], pinnedSessionIds: ["pinned"], archivedSessionIds: [] },
  });
  runtime.grant("a"); runtime.advance(); runtime.move("a", 420);
  assert.equal(shift(runtime, "pinned"), 0);
  assert.equal(shift(runtime, "other"), 0);
  assert.equal(shift(runtime, "b"), -100);
  runtime.release("a", 420); await runtime.settle();
  assert.deepEqual(calls.reorders, [["a", "c"]]);
});

for (const change of ["binding", "workspace", "order"]) {
  test(`${change} scope change during a held reorder cancels it without submitting into the replacement scope`, async t => {
    const { runtime, calls } = fixture(t);
    runtime.grant("a"); runtime.advance(); runtime.move("a", 420);
    const oldGrip = runtime.grip("a").props;
    if (change === "binding") runtime.setState({ hosts: runtime.storeState.hosts.map(item => ({ ...item, binding: { ...item.binding, bindingId: "binding-new" } })) });
    else if (change === "workspace") runtime.setState({ workspaceFilter: ["w2"], createWorkspaceId: "w2" });
    else runtime.setState({ sessions: [row("b"), row("a"), row("c"), row("d")] });
    runtime.flush();
    oldGrip.onResponderRelease(event(520, 0), gesture(220, 0)); runtime.flush(); await runtime.settle();
    assert.deepEqual(calls.reorders, []);
    assert.equal(runtime.scroll.props.scrollEnabled, true);
  });
}

test("release uses the final coordinate even when the last native move was an earlier slot", async t => {
  const { runtime, calls } = fixture(t);
  runtime.grant("a"); runtime.advance(); runtime.move("a", 420);
  runtime.release("a", 505); await runtime.settle();
  assert.deepEqual(calls.reorders, [["a", "d"]]);
});

test("dropping at the loaded page tail waits for the next follower rather than moving to the whole-container end", async t => {
  const more = deferred();
  const { runtime, calls } = fixture(t, { sessions: [row("a"), row("b")], sessionsHasMore: true, sessionsTotal: 4 });
  runtime.storeState.loadMoreSessions = async () => {
    calls.loads++; runtime.setState({ sessionsLoadingMore: true });
    await more.promise;
    runtime.setState({ sessions: [row("a"), row("b"), row("c"), row("d")], sessionsLoadingMore: false, sessionsHasMore: false });
  };
  runtime.flush(); runtime.grant("a"); runtime.advance(); runtime.move("a", 420); runtime.release("a", 420);
  await runtime.settle();
  assert.equal(calls.loads, 1);
  assert.deepEqual(calls.reorders, [], "no unknown append is allowed before the follower is loaded");
  more.resolve(); await runtime.settle();
  assert.deepEqual(calls.reorders, [["a", "c"]]);
});

test("wrapped titles use measured row centres and displace neighbours by the dragged row's height", async t => {
  const { runtime, calls } = fixture(t);
  for (const [id, height] of [["a", 80], ["b", 160], ["c", 120]]) {
    runtime.rows.get(id).tree.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 400, height } } });
  }
  runtime.flush(); runtime.grant("a"); runtime.advance(); runtime.move("a", 450);
  assert.equal(runtime.rows.get("a").props.drag.targetIndex, 1, "150px crosses one measured centre boundary, not two uniform 80px slots");
  assert.equal(shift(runtime, "b"), -80);
  assert.equal(shift(runtime, "c"), 0);
  runtime.release("a", 450); await runtime.settle();
  assert.deepEqual(calls.reorders, [["a", "c"]]);
});

test("edge scrolling follows a held finger, adds scroll offset to the final slot, and stops on release", async t => {
  const ids = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"];
  const { runtime, calls } = fixture(t, { sessions: ids.map(id => row(id)), sessionsTotal: ids.length });
  runtime.grant("a"); runtime.advance(); runtime.move("a", 600);
  const beforeScroll = runtime.rows.get("a").props.drag.targetIndex;
  const beforeDelta = shift(runtime, "a");
  runtime.advance(160);
  const held = runtime.rows.get("a").props.drag;
  assert.ok(calls.scrolls.length >= 1, "a held pointer near the visible bottom must pull the scroll view");
  assert.ok(held.targetIndex > beforeScroll, "scroll offset must advance the target even without another move event");
  assert.ok(shift(runtime, "a") > beforeDelta, "the floating row follows pointer delta plus the viewport's scroll offset");
  assert.equal(shift(runtime, "a") - beforeDelta, calls.scrolls.at(-1).y);
  const expectedFollower = ids.filter(id => id !== "a")[held.targetIndex];
  runtime.release("a", 600); await runtime.settle();
  assert.deepEqual(calls.reorders, [["a", expectedFollower]]);
  const scrollCount = calls.scrolls.length;
  runtime.advance(160);
  assert.equal(calls.scrolls.length, scrollCount, "release must dispose the auto-scroll interval");
});

for (const failure of ["no progress", "transport failure"]) {
  test(`page-tail ${failure} cancels saving instead of sending undefined as a container-end append`, async t => {
    const { runtime, calls } = fixture(t, { sessions: [row("a"), row("b")], sessionsHasMore: true, sessionsTotal: 4 });
    runtime.storeState.loadMoreSessions = async () => {
      calls.loads++;
      if (failure === "transport failure") throw new Error("page request failed");
    };
    runtime.flush(); runtime.grant("a"); runtime.advance(); runtime.move("a", 420); runtime.release("a", 420);
    await runtime.settle();
    assert.equal(calls.loads, 1);
    assert.deepEqual(calls.reorders, []);
    assert.ok(calls.toasts.some(([message]) => /未能加载|page request failed/.test(message)));
    assert.equal(runtime.rows.get("a").props.draggable, true);
    for (const id of runtime.rows.keys()) assert.equal(shift(runtime, id), 0);
  });
}

test("unmount while edge-scrolling clears native intervals and cannot submit a detached reorder", t => {
  const { runtime, calls } = fixture(t);
  runtime.grant("a"); runtime.advance(); runtime.move("a", 600); runtime.advance(64);
  assert.ok(calls.scrolls.length > 0);
  const count = calls.scrolls.length, oldGrip = runtime.grip("a").props;
  runtime.dispose(); t.mock.timers.tick(320);
  oldGrip.onResponderRelease(event(600, 0), gesture(300, 0));
  assert.equal(calls.scrolls.length, count);
  assert.deepEqual(calls.reorders, []);
});

test("a 140px wrapped source makes its 80px neighbour yield the full source height", async t => {
  const { runtime, calls } = fixture(t);
  for (const [id, height] of [["a", 140], ["b", 80], ["c", 100]]) {
    runtime.rows.get(id).tree.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 400, height } } });
  }
  runtime.flush(); runtime.grant("a"); runtime.advance(); runtime.move("a", 400);
  assert.equal(runtime.rows.get("a").props.drag.targetIndex, 1);
  assert.equal(shift(runtime, "b"), -140, "the 80px neighbour yields the dragged 140px source's footprint");
  assert.equal(shift(runtime, "c"), 0);
  runtime.release("a", 400); await runtime.settle();
  assert.deepEqual(calls.reorders, [["a", "c"]]);
});

test("page fetch resolving after the source list order changed never submits a stale reorder", async t => {
  const more = deferred();
  const { runtime, calls } = fixture(t, { sessions: [row("a"), row("b")], sessionsHasMore: true, sessionsTotal: 4 });
  runtime.storeState.loadMoreSessions = async () => {
    calls.loads++; runtime.setState({ sessionsLoadingMore: true });
    await more.promise;
    runtime.setState({ sessions: [row("b"), row("a"), row("c"), row("d")], sessionsLoadingMore: false, sessionsHasMore: false });
  };
  runtime.flush(); runtime.grant("a"); runtime.advance(); runtime.move("a", 420); runtime.release("a", 420);
  await runtime.settle();
  assert.equal(calls.loads, 1);
  runtime.setState({ sessions: [row("b"), row("a")] }); runtime.flush();
  more.resolve(); await runtime.settle();
  assert.deepEqual(calls.reorders, []);
  assert.ok(calls.toasts.some(([message]) => /变化|重新拖动|顺序/.test(message)));
});

test("missing reorder capability keeps the grip menu usable and enabling it activates the same persistent responder", async t => {
  const { runtime, calls } = fixture(t, { reorderCapability: false });
  const count = runtime.responders;
  assert.equal(runtime.rows.get("a").props.draggable, false);
  assert.match(runtime.grip("a").props.accessibilityHint, /不支持|不能|不可/);
  runtime.grant("a"); runtime.release("a");
  assert.equal(findAll(runtime.tree, node => node.type === "SessionActionSheet")[0].props.session.sessionId, "a");
  findAll(runtime.tree, node => node.type === "SessionActionSheet")[0].props.onClose(); runtime.flush();
  runtime.setState({ reorderCapability: true }); runtime.flush();
  assert.equal(runtime.responders, count);
  runtime.grant("a"); runtime.advance(); runtime.move("a", 420); runtime.release("a", 420); await runtime.settle();
  assert.deepEqual(calls.reorders, [["a", "c"]]);
});

test("search disables long-press reorder while keeping the same grip's short-tap menu usable", t => {
  const { runtime, calls } = fixture(t);
  findAll(runtime.tree, node => node.type === "CodexAppBar")[0].props.onSearch(); runtime.flush();
  findAll(runtime.tree, node => node.type === "CodexSearchBar")[0].props.onChange("a"); runtime.flush();
  assert.equal(runtime.rows.get("a").props.draggable, false);
  assert.match(runtime.grip("a").props.accessibilityHint, /搜索/);
  runtime.grant("a"); runtime.advance(); runtime.move("a", 420); runtime.release("a", 420);
  assert.equal(runtime.scroll.props.scrollEnabled, true);
  assert.deepEqual(calls.reorders, []);
  runtime.grant("a"); runtime.release("a");
  const sheet = findAll(runtime.tree, node => node.type === "SessionActionSheet")[0];
  assert.equal(sheet.props.visible, true);
  assert.equal(sheet.props.session.sessionId, "a");
});

test("pending save blocks a second reorder and a rejected save rolls every preview back", async t => {
  const save = deferred();
  const { runtime, calls } = fixture(t);
  runtime.storeState.reorderSession = async (...args) => { calls.reorders.push(args); return save.promise; };
  runtime.flush(); runtime.grant("a"); runtime.advance(); runtime.move("a", 420); runtime.release("a", 420);
  await runtime.settle();
  assert.deepEqual(calls.reorders, [["a", "c"]]);
  assert.ok([...runtime.rows.values()].every(value => value.props.draggable === false));
  runtime.grant("b"); runtime.advance(); runtime.release("b", 520); await runtime.settle();
  assert.equal(calls.reorders.length, 1);
  save.resolve(false); await runtime.settle();
  assert.deepEqual([...runtime.rows.keys()], ["a", "b", "c", "d"]);
  for (const id of runtime.rows.keys()) assert.equal(shift(runtime, id), 0);
  assert.equal(runtime.scroll.props.scrollEnabled, true);
  assert.equal(runtime.rows.get("a").props.draggable, true);
});

// The same real home-screen harness verifies computer selection and visibility.
const computer = (hostId, extra = {}) => ({ binding: { hostId, bindingId: `binding-${hostId}`, hostName: hostId, platform: "windows", ...extra }, online: true, revoked: false });
const homeRail = runtime => findAll(runtime.tree, node => node.type === "CodexChipRail")[0];
const drawerComputers = runtime => findAll(runtime.tree, node => node.type === "SheetRow" && node.props.title !== "电脑管理" && node.props.icon?.type === "LaptopIcon");

test("home rail and drawer share saved order, omit hidden computers, and keep status changes from reordering", t => {
  const { runtime } = fixture(t, { hosts: [computer("c"), computer("a", { hidden: true }), computer("b")], currentHostId: "c" });
  assert.deepEqual(homeRail(runtime).props.chips.map(chip => chip.id), ["c", "b"]);
  assert.deepEqual(drawerComputers(runtime).map(node => node.props.title), ["c", "b"]);
  runtime.setState({ hosts: [computer("b"), computer("a", { hidden: true }), computer("c")] }); runtime.flush();
  assert.deepEqual(homeRail(runtime).props.chips.map(chip => chip.id), ["b", "c"]);
  assert.deepEqual(drawerComputers(runtime).map(node => node.props.title), ["b", "c"]);
  runtime.setState({ hosts: runtime.storeState.hosts.map(host => ({ ...host, online: false })), phase: { kind: "offline" } }); runtime.flush();
  assert.deepEqual(homeRail(runtime).props.chips.map(chip => chip.id), ["b", "c"]);
});

test("a visible revoked computer stays in both shortcut lists when every other computer is hidden", t => {
  const revoked = { ...computer("revoked"), revoked: true };
  const { runtime } = fixture(t, { hosts: [computer("hidden", { hidden: true }), revoked], currentHostId: null, phase: { kind: "offline" } });
  assert.deepEqual(homeRail(runtime).props.chips.map(({ id, state }) => [id, state]), [["revoked", "revoked"]]);
  assert.deepEqual(drawerComputers(runtime).map(node => node.props.title), ["revoked"]);
  assert.equal(drawerComputers(runtime)[0].props.note, "授权已吊销");
  assert.equal(findAll(runtime.tree, node => node.type === "SheetRow" && node.props.title === "电脑管理").length, 1);
});

test("home and drawer current-online computer presses never navigate to details or settings", async t => {
  const navigations = [], selections = [], connects = [];
  const { runtime } = fixture(t, {
    navigate: route => navigations.push(route), selectHost: async id => selections.push(id), connectCurrentHost: async () => connects.push(true),
  });
  findAll(runtime.tree, node => node.type === "CodexComposer")[0].props.onChange("keep my task"); runtime.flush();
  homeRail(runtime).props.onSelect(homeRail(runtime).props.chips[0]);
  drawerComputers(runtime)[0].props.onPress(); await runtime.settle();
  assert.equal(findAll(runtime.tree, node => node.type === "CodexComposer")[0].props.value, "keep my task");
  assert.deepEqual(navigations, []); assert.deepEqual(selections, []); assert.deepEqual(connects, []);
});

test("computer chips still switch computers and reconnect the offline current one", async t => {
  const selections = [], connects = [], navigations = [];
  const { runtime } = fixture(t, { hosts: [computer("computer"), computer("other")],
    navigate: route => navigations.push(route), selectHost: async id => selections.push(id), connectCurrentHost: async () => connects.push(true),
  });
  homeRail(runtime).props.onSelect(homeRail(runtime).props.chips[1]); await runtime.settle();
  assert.deepEqual(selections, ["other"]);
  runtime.setState({ phase: { kind: "offline" } }); runtime.flush();
  homeRail(runtime).props.onSelect(homeRail(runtime).props.chips[0]); await runtime.settle();
  assert.equal(connects.length, 1); assert.deepEqual(navigations, []);
  for (const phase of [{ kind: "connecting", attempt: 1 }, { kind: "handshaking" }]) {
    runtime.setState({ phase }); runtime.flush();
    homeRail(runtime).props.onSelect(homeRail(runtime).props.chips[0]); await runtime.settle();
  }
  assert.equal(connects.length, 1, "an active dial must not be duplicated");
});

test("all hidden computers retain the active session feed and explicit current context with management access", t => {
  const navigations = [];
  const { runtime } = fixture(t, { hosts: [computer("computer", { hidden: true })], navigate: route => navigations.push(route) });
  assert.deepEqual(homeRail(runtime).props.chips, []); assert.deepEqual(drawerComputers(runtime), []);
  assert.equal(runtime.rows.size, 4, "hiding shortcuts must not remove the connected computer's feed");
  const texts = findAll(runtime.tree, node => node.type === "Text").flatMap(node => node.props.children).join("");
  assert.match(texts, /尚未选择显示的电脑/); assert.match(texts, /当前电脑：computer/);
  findAll(runtime.tree, node => node.type === "ActionButton" && node.props.label === "管理电脑")[0].props.onPress();
  findAll(runtime.tree, node => node.type === "SheetRow" && node.props.title === "电脑管理")[0].props.onPress();
  assert.deepEqual(navigations, [{ name: "host_settings" }, { name: "host_settings" }]);
});

test("platform home opens account settings and leaves standalone pairing in management", t => {
  const destinations = [];
  const { runtime } = fixture(t, { deps: { platformAccount: {} }, hosts: [], currentHostId: null,
    phase: { kind: "offline" }, navigate: route => destinations.push(route) });
  assert.equal(homeRail(runtime).props.onAdd, undefined);
  assert.equal(findAll(runtime.tree, node => node.props.title === "扫码配对新电脑").length, 0);
  findAll(runtime.tree, node => node.props.label === "查看平台账号与实例")[0].props.onPress();
  findAll(runtime.tree, node => node.props.title === "独立电脑管理")[0].props.onPress();
  assert.deepEqual(destinations, [{ name: "settings" }, { name: "host_settings" }]);
});

test("restoring a hidden computer returns it to the saved slot and management remains available with no pairings", t => {
  const { runtime } = fixture(t, { hosts: [computer("c"), computer("a", { hidden: true }), computer("b")] });
  runtime.setState({ hosts: [computer("c"), computer("a", { hidden: false }), computer("b")] }); runtime.flush();
  assert.deepEqual(homeRail(runtime).props.chips.map(chip => chip.id), ["c", "a", "b"]);
  assert.deepEqual(drawerComputers(runtime).map(node => node.props.title), ["c", "a", "b"]);
  runtime.setState({ hosts: [], currentHostId: null, phase: { kind: "offline" } }); runtime.flush();
  assert.equal(findAll(runtime.tree, node => node.type === "SheetRow" && node.props.title === "电脑管理").length, 1);
});
