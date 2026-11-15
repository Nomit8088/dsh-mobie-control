/** Real ChatScreen/useAttachmentDraft lifecycle tests; only native leaves and the store provider are stubbed. */
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import ts from "typescript";
import { codexColors } from "../src/ui/codex/palette.ts";
import { createChatDraftStore } from "../src/store/chat-drafts.ts";

const sourceRoot = new URL("../src/", import.meta.url);
const screenUrl = new URL("screens/ChatScreen.tsx", sourceRoot).href;
const attachmentUrl = new URL("ui/codex/useAttachmentDraft.ts", sourceRoot).href;
const composerUrl = new URL("ui/hooks/useComposerPersistence.ts", sourceRoot).href;
const stubUrl = "local-draft-ui-test:native";
const runtimeKey = "__localDraftUiTest";
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL === screenUrl && specifier !== "../ui/codex/useAttachmentDraft.ts" && specifier !== "../attachments/message-images.ts" && specifier !== "../ui/hooks/useComposerPersistence.ts" && specifier !== "../chat/message-quote.ts" && specifier !== "../chat/index.ts" && specifier !== "react/jsx-runtime") {
      return { url: stubUrl, shortCircuit: true };
    }
    if ((context.parentURL === attachmentUrl && ["react", "../../attachments/picker.ts"].includes(specifier)) ||
        (context.parentURL === composerUrl && ["react", "react-native"].includes(specifier))) {
      return { url: stubUrl, shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === stubUrl) return { format: "module", shortCircuit: true, source: `
      const runtime=()=>globalThis.${runtimeKey};
      export const useState=initial=>runtime().useState(initial);
      export const useRef=initial=>runtime().useRef(initial);
      export const useMemo=(factory,deps)=>runtime().useMemo(factory,deps);
      export const useEffect=(effect,deps)=>runtime().useEffect(effect,deps);
      export const useAppStore=selector=>selector(runtime().storeState);
      export const useAppStoreApi=()=>runtime().store;
      export const useCodexColors=()=>runtime().colors;
      export const Alert={alert:(...args)=>runtime().alerts.push(args)};
      export const AppState={currentState:"active",addEventListener:(event,listener)=>{
        const state=runtime(); state.listeners.add(listener); return {remove:()=>state.listeners.delete(listener)};
      }};
      export const Keyboard={dismiss:()=>{}},Linking={openSettings:async()=>{}};
      export const StatusBar={currentHeight:24};
      export const FlatList="FlatList",Pressable="Pressable",Text="Text",TextInput="TextInput",View="View";
      export const AssistantBubble="AssistantBubble",CommandStatusRow="CommandStatusRow",CompactionNotice="CompactionNotice",
        DeliverableCard="DeliverableCard",NoticeBubble="NoticeBubble",StreamingBubble="StreamingBubble",
        ThinkingDetailSheet="ThinkingDetailSheet",ToolCallGroup="ToolCallGroup",ToolCallPill="ToolCallPill",
        ToolDetailSheet="ToolDetailSheet",UserBubble="UserBubble",DshSessionConfig="DshSessionConfig",
        SessionActivityPanel="SessionActivityPanel",SessionGoalPanel="SessionGoalPanel",SessionProgressCard="SessionProgressCard",
        SessionQueuePanel="SessionQueuePanel",AttachmentDock="AttachmentDock",AttachmentTray="AttachmentTray",
        CommandPicker="CommandPicker",CodexComposer="CodexComposer",ChevronLeftIcon="ChevronLeftIcon",MicIcon="MicIcon",CloseIcon="CloseIcon",ActionButton="ActionButton",
        Badge="Badge",SessionContextChip="SessionContextChip",SessionInfoSheet="SessionInfoSheet",CodexSheet="CodexSheet",
        ReplySignature="ReplySignature",WhaleAvatar="WhaleAvatar",PendingCardView="PendingCardView",ToastHost="ToastHost",
        KeyboardViewport="KeyboardViewport",ConversationExportSheet="ConversationExportSheet",PluginInteractionsSheet="PluginInteractionsSheet";
      export const text=(fontSize,options={})=>({fontSize,...options});
      export {metrics,COMPOSER_CLEARANCE,SECTION_CARD_GAP,SECTION_CARD_INSET} from ${JSON.stringify(new URL("ui/codex/palette.ts", sourceRoot).href)};
      export const chatTurnActive=chat=>chat?.turnActive===true;
      export const buildChatRows=()=>[];
      export const useChatReadingPosition=()=>({listKey:"test",listRef:{current:null},expandedRows:new Set(),
        following:true,unread:false,visibleIndex:null,status:"ready",toggleRow:()=>{},goToBottom:()=>{},jumpToRow:()=>{},retryRestore:()=>{},flush:()=>{}});
      export const chatTurnMarks=()=>[],activeChatTurn=()=>null,TurnRail="TurnRail";
      export const buildSessionInfoRows=()=>({});
      export const avatarStateFor=()=>({label:"空闲"});
      export const phaseLabel=phase=>phase.kind;
      export const isPendingRespondable=()=>false;
      export const skillInvocationDraft=(value,name)=>value+" /"+name;
      export const pickFromCamera=options=>runtime().pick("camera",options);
      export const pickFromLibrary=options=>runtime().pick("library",options);
      export const pickFromFiles=options=>runtime().pick("files",options);
    ` };
    if (url === screenUrl || url === attachmentUrl) return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), "utf8"), {
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, verbatimModuleSyntax: true },
    }).outputText };
    return next(url, context);
  },
});
let ChatScreen;
let useAttachmentDraft;
let useComposerPersistence;
try {
  ({ ChatScreen } = await import(screenUrl));
  ({ useAttachmentDraft } = await import(attachmentUrl));
  ({ useComposerPersistence } = await import(composerUrl));
} finally {
  hooks.deregister();
}

function dependenciesChanged(previous, deps) {
  return deps === undefined || previous === undefined || previous.deps === undefined
    || deps.length !== previous.deps.length || deps.some((value, index) => !Object.is(value, previous.deps[index]));
}

/** One persistent component fiber: render, then commit changed effects and their previous cleanups. */
function hookRuntime() {
  const runtime = {
    colors: codexColors("dark"), slots: [], cursor: 0, effects: [], dirty: false, mounted: true,
    alerts: [], listeners: new Set(), effectCommits: 0,
    useState(initial) {
      const index = this.cursor++;
      if (!(index in this.slots)) {
        const slot = { value: typeof initial === "function" ? initial() : initial };
        slot.set = value => {
          if (!this.mounted) return;
          const next = typeof value === "function" ? value(slot.value) : value;
          if (!Object.is(next, slot.value)) { slot.value = next; this.dirty = true; }
        };
        this.slots[index] = slot;
      }
      const slot = this.slots[index];
      return [slot.value, slot.set];
    },
    useRef(initial) {
      const index = this.cursor++;
      if (!(index in this.slots)) this.slots[index] = { current: initial };
      return this.slots[index];
    },
    useMemo(factory, deps) {
      const index = this.cursor++;
      if (dependenciesChanged(this.slots[index], deps)) this.slots[index] = { deps: deps?.slice(), value: factory() };
      return this.slots[index].value;
    },
    useEffect(effect, deps) {
      const index = this.cursor++;
      const previous = this.slots[index];
      if (!dependenciesChanged(previous, deps)) return;
      const slot = { deps: deps?.slice(), cleanup: previous?.cleanup };
      this.slots[index] = slot;
      this.effects.push(() => {
        slot.cleanup?.();
        this.effectCommits++;
        slot.cleanup = effect();
      });
    },
  };
  let result;
  let renderComponent;
  function render(component = renderComponent, commitEffects = true) {
    assert.equal(runtime.mounted, true);
    renderComponent = component;
    let passes = 0;
    do {
      assert.ok(passes++ < 25, "actual effects must settle without an infinite render loop");
      runtime.dirty = false;
      runtime.cursor = 0;
      runtime.effects = [];
      globalThis[runtimeKey] = runtime;
      result = component();
      if (!commitEffects) return result;
      for (const commit of runtime.effects) commit();
    } while (runtime.dirty);
    return result;
  }
  async function flush() {
    globalThis[runtimeKey] = runtime;
    await new Promise(resolve => setImmediate(resolve));
    return render();
  }
  function dispose() {
    runtime.mounted = false;
    for (const slot of runtime.slots) if (typeof slot?.cleanup === "function") slot.cleanup();
    assert.equal(runtime.listeners.size, 0, "session AppState listener must be cleaned up on unmount");
    if (globalThis[runtimeKey] === runtime) delete globalThis[runtimeKey];
  }
  return { runtime, render, renderDeferred: component => render(component, false),
    commitDeferred: () => { for (const commit of runtime.effects) commit(); },
    flush, dispose, get result() { return result; } };
}

const image = (localId = "image-a") => ({ localId, kind: "image", name: `${localId}.jpg`, mediaType: "image/jpeg", uri: `file:///${localId}.jpg`, byteLength: 4 });
const limits = { maxCount: 6, maxBytes: 1024 * 1024, maxImageBytes: 1024 * 1024, maxFileBytes: 1024 * 1024 };
const draftState = (patch = {}) => ({ id: "draft-a", hostId: "host-a", bindingId: "binding-a", workspaceId: "workspace-a", status: "editing", text: "", attachments: [], ...patch });
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function nodes(tree) {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (tree === null || typeof tree !== "object") return [];
  return [tree, ...nodes(tree.props?.children)];
}
function node(tree, type) {
  const found = nodes(tree).find(item => item.type === type);
  assert.ok(found, `missing ${type}`);
  return found;
}
function fixture(patch = {}) {
  const harness = hookRuntime();
  const { runtime } = harness;
  const calls = { leaves: 0, sends: [], toasts: [], abandons: 0, metrics: 0, settings: 0, picks: [] };
  let send = async () => false;
  let picker = async () => ({ attachments: [image()] });
  runtime.pick = (source, options) => { calls.picks.push({ source, options }); return picker(source, options); };
  runtime.storeState = {
    deps: { client: { capabilities: [] } },
    phase: { kind: "ready" }, activeSessionId: null, activeSessionTitle: undefined,
    currentHostId: "host-a", localDraft: draftState(), routes: [{ name: "draft", draftId: "draft-a" }],
    hosts: [{ binding: { hostId: "host-a", bindingId: "binding-a" } }, { binding: { hostId: "host-b", bindingId: "binding-b" } }],
    chat: null, pending: {}, sending: false, stopping: false, creatingSession: false, loadingHistory: false,
    attachmentCapability: true, attachmentLimits: limits, attachmentUploads: {}, fileCapability: false,
    workspaces: { items: [{ workspaceId: "workspace-a", title: "Current workspace" }] }, sessions: [],
    sessionSettings: null, controlCatalog: null, sendError: undefined,
    leaveChat: () => { calls.leaves++; }, navigate: () => {}, loadOlderHistory: async () => {},
    sendChatMessage: async (...args) => { calls.sends.push(args); return send(...args); },
    stopCurrentSession: async () => {}, respondApproval: async () => {}, respondQuestion: async () => {},
    showToast: (...args) => calls.toasts.push(args), renameSession: async () => true,
    loadSessionPalette: async () => ({}), executeSessionCommand: async () => ({}),
    refreshSessionMetrics: async () => { calls.metrics++; }, refreshSessionSettings: async () => { calls.settings++; },
    abandonUncertainDraft: async () => { calls.abandons++; },
    ...patch,
  };
  runtime.store = { getState: () => runtime.storeState };
  function render(next = {}) { Object.assign(runtime.storeState, next); return harness.render(ChatScreen); }
  return {
    ...harness, calls, render, state: runtime.storeState,
    setSend: next => { send = next; }, setPicker: next => { picker = next; },
    get tree() { return harness.result; },
    get composer() { return node(harness.result, "CodexComposer").props; },
    get attachments() { return node(harness.result, "CodexComposer").props.attachmentTray.props.attachments; },
    pick: source => node(harness.result, "CodexComposer").props.attachmentPanel.props.onPick(source),
  };
}

function expectContents(f, text, attachments) {
  assert.equal(f.composer.value, text);
  assert.deepEqual(f.attachments, attachments);
  assert.equal(f.composer.hasAttachments, attachments.length > 0);
}

test("draft with activeSessionId=null survives mount and unchanged effects; released chat still leaves", t => {
  const f = fixture(); t.after(f.dispose);
  f.render();
  assert.equal(f.calls.leaves, 0, "a valid local draft must not trigger automatic leaveChat");
  assert.equal(f.calls.metrics, 0, "draft must not poll a nonexistent host session");
  assert.equal(f.calls.settings, 0);
  assert.equal(f.runtime.listeners.size, 0);
  const commits = f.runtime.effectCommits;
  f.render();
  assert.equal(f.runtime.effectCommits, commits, "identical dependencies must not rerun effects");
  assert.equal(f.calls.leaves, 0);
  f.render({ localDraft: null, routes: [{ name: "chat", sessionId: "released" }] });
  assert.equal(f.calls.leaves, 1, "negative control: changed release dependencies really execute the effect");
  f.render();
  assert.equal(f.calls.leaves, 1);
});

test("home seed restores body and attachments; unchanged seed never overwrites local edits", t => {
  const seeded = image("home-image");
  const f = fixture({ localDraft: draftState({ text: "从首页带入的正文", attachments: [seeded] }) }); t.after(f.dispose);
  f.render();
  expectContents(f, "从首页带入的正文", [seeded]);
  f.composer.onChange("聊天页继续编辑的正文");
  f.composer.attachmentTray.props.onRemove(seeded.localId);
  f.render();
  expectContents(f, "聊天页继续编辑的正文", []);
  f.render({ sending: true });
  f.render({ sending: false });
  expectContents(f, "聊天页继续编辑的正文", []);
});

test("draft to real chat keeps the same component body and picked attachments while send is pending", async t => {
  const f = fixture(); t.after(f.dispose);
  f.render();
  f.composer.onChange("first message still visible");
  f.render(); f.pick("library"); await f.flush();
  expectContents(f, "first message still visible", [image()]);
  const gate = deferred(); f.setSend(() => gate.promise);
  f.composer.onSend();
  f.render({ sending: true, localDraft: { ...f.state.localDraft, sessionId: "created-session", status: "created" },
    activeSessionId: "created-session", routes: [{ name: "chat", sessionId: "created-session" }] });
  expectContents(f, "first message still visible", [image()]);
  assert.equal(f.calls.leaves, 0);
  assert.equal(f.calls.metrics, 1);
  assert.equal(f.runtime.listeners.size, 1);
  gate.resolve(false); await f.flush();
  expectContents(f, "first message still visible", [image()]);
});

test("failed first send retains the updated store seed and uploaded attachment for retry and remount", async t => {
  const attached = image("retry-image");
  const committed = { ...attached, attachmentId: "uploaded-on-host" };
  const f = fixture({ localDraft: draftState({ text: "homepage seed", attachments: [attached] }) }); t.after(f.dispose);
  f.render(); f.composer.onChange("edited first message"); f.render();
  f.setSend(async (text, mode, attachments) => {
    assert.equal(mode, "queue"); assert.deepEqual(attachments, [attached]);
    f.state.localDraft = { ...f.state.localDraft, text, attachments: [committed], sessionId: "created-session", status: "created" };
    f.state.activeSessionId = "created-session";
    f.state.routes = [{ name: "chat", sessionId: "created-session" }];
    return false;
  });
  f.composer.onSend(); await f.flush();
  expectContents(f, "edited first message", [committed]);
  assert.equal(f.composer.canSend, true);
  assert.equal(f.calls.sends.length, 1);
  assert.ok(f.calls.toasts.some(([message]) => message.includes("尚未发送")));
  const remount = fixture({ localDraft: f.state.localDraft, activeSessionId: "created-session", routes: f.state.routes });
  t.after(remount.dispose); remount.render();
  expectContents(remount, "edited first message", [committed]);
});

test("successful first send clears body and attachments after actual scope effects commit", async t => {
  const f = fixture({ localDraft: draftState({ text: "send me", attachments: [image()] }) }); t.after(f.dispose);
  f.render();
  f.setSend(async () => {
    Object.assign(f.state, { localDraft: null, activeSessionId: "real-session", routes: [{ name: "chat", sessionId: "real-session" }] });
    return true;
  });
  f.composer.onSend(); await f.flush();
  expectContents(f, "", []);
  assert.equal(f.composer.canSend, false);
  f.render(); expectContents(f, "", []);
});

for (const change of ["draft", "host", "session"]) {
  test(`${change} switch isolates body/attachments and closes the previous dock in the same component`, async t => {
    const f = fixture(); t.after(f.dispose);
    f.render(); f.composer.onChange("old scope text"); f.render(); f.pick("files"); await f.flush();
    f.composer.onPlus(); f.render();
    assert.equal(f.composer.plusExpanded, true);
    const replacement = image("replacement");
    const patch = change === "session"
      ? { localDraft: null, activeSessionId: "other-session", routes: [{ name: "chat", sessionId: "other-session" }] }
      : { localDraft: draftState({ id: change === "host" ? "draft-a" : "draft-b", hostId: change === "host" ? "host-b" : "host-a", text: "replacement seed", attachments: [replacement] }),
          routes: [{ name: "draft", draftId: change === "host" ? "draft-a" : "draft-b" }], ...(change === "host" ? { currentHostId: "host-b" } : {}) };
    f.render(patch);
    expectContents(f, change === "session" ? "" : "replacement seed", change === "session" ? [] : [replacement]);
    assert.equal(f.composer.plusExpanded, false);
  });
}

test("binding replacement clears unsubmitted content from a live chat even under the same host/session", async t => {
  const f = fixture({ localDraft: null, activeSessionId: "same-session", routes: [{ name: "chat", sessionId: "same-session" }] });
  t.after(f.dispose); f.render();
  f.composer.onChange("old binding text"); f.render(); f.pick("files"); await f.flush();
  expectContents(f, "old binding text", [image()]);
  f.render({ hosts: [{ binding: { hostId: "host-a", bindingId: "new-binding" } }] });
  expectContents(f, "", []);
});

test("uncertain creation blocks ordinary send and requires an explicit native Alert confirmation", t => {
  const f = fixture({ localDraft: draftState({ status: "uncertain", text: "retain uncertain text", attachments: [image()] }), sendError: "创建结果未知" });
  t.after(f.dispose); f.render();
  expectContents(f, "retain uncertain text", [image()]);
  assert.equal(f.composer.canSend, false, "ordinary composer must expose no enabled send action");
  const abandon = nodes(f.tree).find(item => item.type === "ActionButton" && item.props.label === "另开新会话");
  assert.ok(abandon);
  abandon.props.onPress();
  assert.equal(f.calls.abandons, 0, "opening the Alert cannot abandon a draft");
  assert.equal(f.runtime.alerts.length, 1);
  const [title, message, buttons] = f.runtime.alerts[0];
  assert.equal(title, "另开新会话"); assert.match(message, /结果未知/); assert.match(message, /空白会话/);
  assert.ok(buttons.some(button => button.style === "cancel"));
  const confirm = buttons.find(button => button.text === "继续新建"); assert.equal(typeof confirm?.onPress, "function");
  assert.equal(f.calls.sends.length, 0);
  confirm.onPress();
  assert.equal(f.calls.abandons, 1);
});

test("stale uncertain Alert confirmation cannot abandon or overwrite a newer draft", t => {
  const f = fixture({ localDraft: draftState({ status: "uncertain", text: "old unknown" }), sendError: "创建结果未知" }); t.after(f.dispose);
  f.render();
  nodes(f.tree).find(item => item.type === "ActionButton" && item.props.label === "另开新会话").props.onPress();
  const confirm = f.runtime.alerts[0][2].find(button => button.text === "继续新建");
  const next = draftState({ id: "newer-draft", text: "keep newer draft", attachments: [image("newer-image")] });
  f.render({ localDraft: next, routes: [{ name: "draft", draftId: next.id }], sendError: undefined });
  confirm.onPress(); f.render();
  assert.equal(f.calls.abandons, 0);
  assert.equal(f.state.localDraft, next);
  expectContents(f, "keep newer draft", next.attachments);
});

for (const change of ["host", "draft"]) {
  test(`late successful send after ${change} switch cannot clear the new composer`, async t => {
    const f = fixture({ localDraft: draftState({ text: "old send", attachments: [image("old-image")] }) }); t.after(f.dispose);
    const gate = deferred(); f.setSend(() => gate.promise);
    f.render(); f.composer.onSend();
    const next = draftState({ id: "next-draft", hostId: change === "host" ? "host-b" : "host-a", text: "new scope must survive", attachments: [image("new-image")] });
    f.render({ localDraft: next, currentHostId: next.hostId, routes: [{ name: "draft", draftId: next.id }] });
    expectContents(f, next.text, next.attachments);
    gate.resolve(true); await f.flush();
    expectContents(f, next.text, next.attachments);
    assert.equal(f.calls.toasts.some(([, tone]) => tone === "success"), false, "old scope completion must not show a success toast in the new scope");
  });
}

test("actual attachment hook ignores pending native picker after clear and preserves a newer picker busy state", async t => {
  const h = hookRuntime(); t.after(h.dispose);
  const oldPick = deferred(), newPick = deferred(); const errors = [];
  let picks = 0;
  h.runtime.pick = () => (++picks === 1 ? oldPick.promise : newPick.promise);
  const options = { capability: true, limits, maxCount: 6, uploads: {}, onError: message => errors.push(message) };
  h.render(() => useAttachmentDraft(options));
  const oldPromise = h.result.pick("files"); h.render(); assert.equal(h.result.busy, true);
  h.result.clear(); h.render(); assert.equal(h.result.busy, false);
  const currentPromise = h.result.pick("library"); h.render(); assert.equal(h.result.busy, true);
  oldPick.resolve({ attachments: [image("stale")], error: "stale picker error" });
  await oldPromise; h.render();
  assert.deepEqual(h.result.attachments, []);
  assert.equal(h.result.busy, true, "obsolete pick finally must not release the current picker's busy state");
  assert.deepEqual(errors, []);
  newPick.resolve({ attachments: [image("current")] }); await currentPromise; h.render();
  assert.deepEqual(h.result.attachments, [image("current")]); assert.equal(h.result.busy, false);
});

test("actual screen scope restore rejects a late picker from the preceding draft", async t => {
  const f = fixture(); t.after(f.dispose);
  const gate = deferred(); f.setPicker(() => gate.promise);
  f.render(); f.pick("camera"); f.render(); assert.equal(f.composer.attachmentsBusy, true);
  const next = draftState({ id: "draft-after-picker", text: "new text", attachments: [image("new-seed")] });
  f.render({ localDraft: next, routes: [{ name: "draft", draftId: next.id }] });
  gate.resolve({ attachments: [image("old-native-result")] }); await f.flush();
  expectContents(f, next.text, next.attachments);
  assert.equal(f.composer.attachmentsBusy, false);
});

test("composer ignores old-scope hydration after a new render before passive cleanup", async t => {
  const h = hookRuntime(); t.after(h.dispose);
  const old = deferred(), fresh = deferred(), restored = [];
  const store = { load: scope => scope.sessionId === 'old' ? old.promise : fresh.promise };
  let sessionId = 'old';
  const component = () => useComposerPersistence({ store, scope: { hostId: 'h', bindingId: 'b', kind: 'session', sessionId },
    restore: value => restored.push({ sessionId, value }), error() {} });
  h.render(component);
  sessionId = 'new'; h.renderDeferred(component);
  old.resolve({ text: 'private old scope', hasAttachments: true, createBlocked: false });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(restored, []);
  h.commitDeferred();
  fresh.resolve({ text: 'new scope', hasAttachments: false, createBlocked: false });
  await h.flush(); assert.deepEqual(restored, [{ sessionId: 'new', value: 'new scope' }]);
});

test("real session composer restores text and persists edits without attachment URIs across remount", async t => {
  const values = new Map(); const kv = { get: async k => values.get(k) ?? null, set: async (k,v) => { values.set(k,v); }, remove: async k => values.delete(k) };
  const chatDrafts = createChatDraftStore(kv);
  const scope = { hostId: 'host-a', bindingId: 'binding-a', kind: 'session', sessionId: 'session-a' };
  await chatDrafts.saveContent(scope, 'restored text', true);
  const patch = { deps: { client: { capabilities: [] }, chatDrafts }, localDraft: null, activeSessionId: 'session-a', routes: [{ name: 'chat', sessionId: 'session-a' }] };
  const f = fixture(patch); f.render(); await f.flush();
  assert.equal(f.composer.value, 'restored text');
  assert.deepEqual(f.attachments, []);
  f.composer.onChange('edited offline text'); f.render(); f.dispose();
  await new Promise(resolve => setImmediate(resolve));
  const next = fixture(patch); t.after(next.dispose); next.render(); await next.flush();
  assert.equal(next.composer.value, 'edited offline text');
  assert.equal((await chatDrafts.load(scope)).hasAttachments, true, 'typing retains the reselect reminder');
  assert.doesNotMatch(values.get('drafts'), /file:|uri|attachmentId/);
});

test("skill insertion and quote follow composer persistence and successful send consumes the complete text", async t => {
  const values = new Map();
  const kv = { get: async k => values.get(k) ?? null, set: async (k,v) => { values.set(k,v); }, remove: async k => values.delete(k) };
  const chatDrafts = createChatDraftStore(kv);
  const scope = { hostId: 'host-a', bindingId: 'binding-a', kind: 'session', sessionId: 'session-a' };
  await chatDrafts.saveContent(scope, 'starting draft', false);
  const f = fixture({ deps: { client: { capabilities: [] }, chatDrafts }, localDraft: null, activeSessionId: 'session-a', routes: [{ name: 'chat', sessionId: 'session-a' }],
    chat: { items: [], hasMore: false } }); t.after(f.dispose);
  f.render(); await f.flush();
  node(f.tree, 'CommandPicker').props.onInsertSkill('test-skill'); f.render();
  assert.equal(f.composer.value, 'starting draft /test-skill');
  for (const listener of f.runtime.listeners) listener('background');
  await f.flush(); assert.equal((await chatDrafts.load(scope)).text, 'starting draft /test-skill');
  const source = { kind: 'assistant', id: 'quote-source', seq: 5, time: 1, text: 'quoted body\nsecond paragraph' };
  const row = node(f.tree, 'FlatList').props.renderItem({ item: { kind: 'item', item: source } });
  row.props.onQuote(source); f.render();
  assert.match(f.composer.value, /starting draft \/test-skill/);
  assert.match(f.composer.value, /> quoted body\n> second paragraph/);
  assert.equal(f.calls.sends.length, 0);
  node(f.tree, 'SessionContextChip').props.onPress(); f.render();
  node(f.tree, 'SessionInfoSheet').props.onExport(); f.render();
  assert.equal(node(f.tree, 'ConversationExportSheet').props.input, f.state.chat);
  f.setSend(async () => true); f.composer.onSend(); await f.flush();
  assert.equal(f.calls.sends.length, 1);
  assert.match(f.calls.sends[0][0], /> quoted body/);
  assert.equal((await chatDrafts.load(scope)).text, '');
  assert.equal(f.composer.value, '');
});

test("send preparation locks edits and attachment actions before rendering and rejects duplicate taps", async t => {
  const gate = deferred();
  const chatDrafts = { load: async () => ({ text: '', hasAttachments: false, createBlocked: false }), saveContent: () => gate.promise, clear: async () => {} };
  const f = fixture({ deps: { client: { capabilities: [] }, chatDrafts }, localDraft: null, activeSessionId: 'session-a', routes: [{ name: 'chat', sessionId: 'session-a' }] }); t.after(f.dispose);
  f.render(); await f.flush(); f.composer.onChange('captured text'); f.setPicker(async () => ({ attachments: [image('captured')] }));
  f.pick('files'); await f.flush();
  const before = f.composer;
  f.setSend(async () => true); before.onSend(); before.onSend();
  before.onChange('late edit'); before.attachmentTray.props.onRemove('captured');
  before.attachmentPanel.props.onPick('library');
  await f.flush();
  expectContents(f, 'captured text', [image('captured')]);
  assert.equal(f.composer.disabled, true); assert.equal(f.composer.sending, true);
  assert.equal(f.calls.picks.length, 1); assert.equal(f.calls.sends.length, 0);
  gate.resolve(); await f.flush();
  assert.equal(f.calls.sends.length, 1);
  assert.equal(f.calls.sends[0][0], 'captured text'); assert.deepEqual(f.calls.sends[0][2], [image('captured')]);
  expectContents(f, '', []); assert.equal(f.composer.disabled, false);
});

test("failed draft save releases send preparation and retains the current input for retry", async t => {
  const gate = deferred();
  const chatDrafts = { load: async () => ({ text: '', hasAttachments: false, createBlocked: false }), saveContent: () => gate.promise };
  const f = fixture({ deps: { client: { capabilities: [] }, chatDrafts }, localDraft: null, activeSessionId: 'session-a', routes: [{ name: 'chat', sessionId: 'session-a' }] }); t.after(f.dispose);
  f.render(); await f.flush(); f.composer.onChange('retry me'); f.render();
  f.composer.onSend(); await f.flush(); assert.equal(f.composer.disabled, true);
  gate.reject(new Error('storage unavailable')); await f.flush();
  assert.equal(f.calls.sends.length, 0); assert.equal(f.composer.disabled, false); assert.equal(f.composer.value, 'retry me');
  f.composer.onChange('editable again'); f.render(); assert.equal(f.composer.value, 'editable again');
});

test("real ChatScreen waits for durable composer save and does not dispatch after switching scope", async t => {
  const gate = deferred(); const chatDrafts = { load: async () => ({ text: '', hasAttachments: false, createBlocked: false }), saveContent: () => gate.promise };
  const f = fixture({ deps: { client: { capabilities: [] }, chatDrafts }, localDraft: null, activeSessionId: 'session-a', routes: [{ name: 'chat', sessionId: 'session-a' }] }); t.after(f.dispose);
  f.render(); await f.flush(); f.composer.onChange('do not send to another session'); f.render();
  f.composer.onSend(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.calls.sends.length, 0);
  f.render({ activeSessionId: 'session-b', routes: [{ name: 'chat', sessionId: 'session-b' }] });
  gate.resolve(); await f.flush(); assert.equal(f.calls.sends.length, 0);
});

function sentImageProps(f) {
  const row = node(f.tree, "FlatList").props.renderItem({ item: { kind: "item", item: { kind: "user", id: "message", seq: 1, time: 1, text: "photo", attachments: [] } } });
  return node(row.type(row.props), "UserBubble").props;
}
function imageClient() {
  const attachmentId = "sha256:" + createHash("sha256").update(Uint8Array.of(1)).digest("hex");
  const phase = { kind: "ready", generation: 1, hostBootId: "boot" };
  const calls = [];
  const client = {
    phase, capabilities: ["session/attachment"], currentHost: { hostId: "host-a", bindingId: "binding-a" },
    sessionAttachment: async args => { calls.push(args); return { attachmentId, mediaType: "image/png", bytes: 1, width: 1, height: 1, offset: 0, length: 1, data: "AQ==", eof: true }; },
  };
  return { phase, calls, client, attachment: { kind: "image", attachmentId, name: "photo.png" } };
}

test("real ChatScreen passes a stable scoped image reader to sent user bubbles and gates old hosts", async t => {
  const h = imageClient();
  const f = fixture({ phase: h.phase, deps: { client: h.client }, localDraft: null, activeSessionId: "session-a", routes: [{ name: "chat", sessionId: "session-a" }] }); t.after(f.dispose);
  f.render();
  const first = sentImageProps(f);
  assert.equal(await first.loadImage(h.attachment), "data:image/png;base64,AQ==");
  assert.equal(h.calls[0].sessionId, "session-a");
  f.render({ sending: true });
  const second = sentImageProps(f);
  assert.equal(first.loadImage, second.loadImage);
  assert.equal(first.attachmentScope, second.attachmentScope);
  await second.loadImage(h.attachment); assert.equal(h.calls.length, 1);
  const offline = { kind: "offline" }; h.client.phase = offline;
  f.render({ phase: offline }); assert.equal(sentImageProps(f).loadImage, undefined);
  await assert.rejects(first.loadImage(h.attachment), /已变化/);
  h.client.capabilities = []; h.client.phase = h.phase;
  f.render({ phase: h.phase }); assert.equal(sentImageProps(f).loadImage, undefined);
});

for (const change of ["binding", "session", "generation", "unmount"]) test(`real ChatScreen rejects late image bytes after ${change} changes`, async t => {
  const h = imageClient(), held = deferred();
  const read = h.client.sessionAttachment; h.client.sessionAttachment = async args => { const value = await read(args); await held.promise; return value; };
  const f = fixture({ phase: h.phase, deps: { client: h.client }, localDraft: null, activeSessionId: "session-a", routes: [{ name: "chat", sessionId: "session-a" }] });
  let disposed = false; t.after(() => { if (!disposed) f.dispose(); });
  f.render(); const old = sentImageProps(f);
  const pending = old.loadImage(h.attachment); const rejected = assert.rejects(pending, /已变化/);
  await Promise.resolve();
  if (change === "binding") f.state.hosts = [{ binding: { hostId: "host-a", bindingId: "replacement" } }];
  if (change === "session") f.state.activeSessionId = "session-b";
  if (change === "generation") h.client.phase = { ...h.phase, generation: 2 };
  if (change === "unmount") { f.dispose(); disposed = true; }
  held.resolve(); await rejected;
  assert.equal(h.calls.length, 1);
});
