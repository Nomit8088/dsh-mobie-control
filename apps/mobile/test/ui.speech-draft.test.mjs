/** Real ChatScreen with system leaves stubbed; recognition uses the production speech runtime. */
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { codexColors } from "../src/ui/codex/palette.ts";
import { createSpeechInput } from "../src/speech/runtime.ts";

const screenUrl = new URL("../src/screens/ChatScreen.tsx", import.meta.url).href;
const stubUrl = "speech-ui-test:native", key = "__speechUiTest";
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL === screenUrl && specifier !== "../chat/index.ts" && specifier !== "react/jsx-runtime") return { url: stubUrl, shortCircuit: true };
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === stubUrl) return { format: "module", shortCircuit: true, source: `
      const runtime=()=>globalThis.${key};
      export const useState=value=>runtime().useState(value),useRef=value=>runtime().useRef(value),useMemo=(fn,deps)=>runtime().useMemo(fn,deps),useEffect=(fn,deps)=>runtime().useEffect(fn,deps);
      export const useAppStore=select=>select(runtime().state),useAppStoreApi=()=>runtime().store,useCodexColors=()=>runtime().colors;
      export const Alert={alert(){}},Keyboard={dismiss(){}},Linking={async openSettings(){runtime().settingsOpened++}},StatusBar={currentHeight:24};
      export const AppState={currentState:"active",addEventListener:(_,fn)=>{const r=runtime();r.appListeners.add(fn);return {remove:()=>r.appListeners.delete(fn)}}};
      export const FlatList="FlatList",Pressable="Pressable",Text="Text",TextInput="TextInput",View="View";
      export const AssistantBubble="AssistantBubble",CommandStatusRow="CommandStatusRow",CompactionNotice="CompactionNotice",DeliverableCard="DeliverableCard",NoticeBubble="NoticeBubble",StreamingBubble="StreamingBubble",ThinkingDetailSheet="ThinkingDetailSheet",ToolCallGroup="ToolCallGroup",ToolCallPill="ToolCallPill",ToolDetailSheet="ToolDetailSheet",UserBubble="UserBubble",DshSessionConfig="DshSessionConfig",SessionActivityPanel="SessionActivityPanel",SessionGoalPanel="SessionGoalPanel",SessionProgressCard="SessionProgressCard",SessionQueuePanel="SessionQueuePanel",AttachmentDock="AttachmentDock",AttachmentTray="AttachmentTray",CommandPicker="CommandPicker",CodexComposer="CodexComposer",ChevronLeftIcon="ChevronLeftIcon",MicIcon="MicIcon",CloseIcon="CloseIcon",ActionButton="ActionButton",Badge="Badge",SessionContextChip="SessionContextChip",SessionInfoSheet="SessionInfoSheet",CodexSheet="CodexSheet",ReplySignature="ReplySignature",WhaleAvatar="WhaleAvatar",PendingCardView="PendingCardView",ToastHost="ToastHost",KeyboardViewport="KeyboardViewport",ConversationExportSheet="ConversationExportSheet",PluginInteractionsSheet="PluginInteractionsSheet";
      export const text=(fontSize,options={})=>({fontSize,...options});
      export {metrics,COMPOSER_CLEARANCE,SECTION_CARD_GAP,SECTION_CARD_INSET} from ${JSON.stringify(new URL("../src/ui/codex/palette.ts", import.meta.url).href)};
      export const useAttachmentDraft=()=>runtime().draft;
      export const useComposerPersistence=()=>({ready:true,attachmentWarning:false,update:(text,attachments)=>runtime().saved.push({text,attachments}),beforeSend:async()=>{},capture:()=>undefined});
      export const useChatReadingPosition=()=>({listKey:"test",listRef:{current:null},expandedRows:new Set(),following:true,unread:false,visibleIndex:null,status:"ready",toggleRow(){},goToBottom(){},jumpToRow(){},retryRestore(){},flush(){}});
      export const chatTurnMarks=()=>[],activeChatTurn=()=>null,TurnRail="TurnRail";
      export const buildSessionInfoRows=()=>({}),avatarStateFor=()=>({label:"空闲"}),isPendingRespondable=()=>false,phaseLabel=phase=>phase.kind;
      export const MessageImageReader=class {},skillInvocationDraft=(value,name)=>value+" /"+name,appendMessageQuote=(value)=>value;
    ` };
    if (url === screenUrl) return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), "utf8"), {
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, verbatimModuleSyntax: true },
    }).outputText };
    return next(url, context);
  },
});
let ChatScreen;
try { ({ ChatScreen } = await import(screenUrl)); } finally { hooks.deregister(); }
const changed = (old, deps) => !deps || !old?.deps || deps.length !== old.deps.length || deps.some((value, index) => !Object.is(value, old.deps[index]));
function nodes(tree) { return Array.isArray(tree) ? tree.flatMap(nodes) : tree && typeof tree === "object" ? [tree, ...nodes(tree.props?.children), ...nodes(tree.props?.accessory)] : []; }
function deferred() { let resolve; const promise = new Promise(yes => { resolve = yes; }); return { promise, resolve }; }
function fixture(bridgePatch = {}) {
  const r = { slots: [], cursor: 0, dirty: false, effects: [], mounted: true, colors: codexColors("dark"),
    appListeners: new Set(), storeListeners: new Set(), nativeListeners: new Set(), saved: [], sends: [], cancels: [], starts: [], stops: [], permissions: 0, settingsOpened: 0,
    useState(value) { const index = this.cursor++; this.slots[index] ??= { value: typeof value === "function" ? value() : value }; const slot = this.slots[index]; return [slot.value, next => {
      if (!this.mounted) return; const value = typeof next === "function" ? next(slot.value) : next; if (!Object.is(slot.value, value)) { slot.value = value; this.dirty = true; }
    }]; },
    useRef(value) { const index = this.cursor++; return this.slots[index] ??= { current: value }; },
    useMemo(factory, deps) { const index = this.cursor++; if (changed(this.slots[index], deps)) this.slots[index] = { deps, value: factory() }; return this.slots[index].value; },
    useEffect(effect, deps) { const index = this.cursor++, old = this.slots[index]; if (!changed(old, deps)) return; const slot = this.slots[index] = { deps, cleanup: old?.cleanup }; this.effects.push(() => { slot.cleanup?.(); slot.cleanup = effect(); }); },
  };
  const speech = createSpeechInput({
    async capabilities() { return { available: true }; }, async requestPermission() { r.permissions++; return "granted"; },
    async start(id) { r.starts.push(id); }, async stop(id) { r.stops.push(id); }, async cancel(id) { r.cancels.push(id); },
    subscribe(listener) { r.nativeListeners.add(listener); return () => r.nativeListeners.delete(listener); }, ...bridgePatch,
  });
  r.draft = { attachments: [], effectiveAttachments: [], busy: false, open: false, restore() {}, close() {}, clear() {}, toggle() {}, pick() {}, remove() {} };
  r.state = {
    deps: { speech, client: { capabilities: [] } }, phase: { kind: "ready", generation: 1, hostBootId: "boot-a" }, activeSessionId: "session-a", activeSessionTitle: "test",
    currentHostId: "host-a", localDraft: null, routes: [{ name: "chat", sessionId: "session-a" }],
    hosts: [{ binding: { hostId: "host-a", bindingId: "binding-a" } }, { binding: { hostId: "host-b", bindingId: "binding-b" } }],
    chat: null, pending: {}, sending: false, stopping: false, creatingSession: false, loadingHistory: false,
    attachmentCapability: false, attachmentLimits: { maxCount: 6, maxBytes: 1024, maxImageBytes: 1024, maxFileBytes: 1024 }, attachmentUploads: {}, fileCapability: false,
    workspaces: null, sessions: [], sessionSettings: null, controlCatalog: null, sendError: undefined,
    leaveChat() {}, navigate() {}, loadOlderHistory: async () => {}, sendChatMessage: async (...args) => { r.sends.push(args); return false; },
    stopCurrentSession: async () => {}, respondApproval: async () => {}, respondQuestion: async () => {}, showToast() {}, renameSession: async () => true,
    loadSessionPalette: async () => ({}), executeSessionCommand: async () => ({}), refreshSessionMetrics: async () => {}, refreshSessionSettings: async () => {}, abandonUncertainDraft: async () => {},
  };
  r.store = { getState: () => r.state, subscribe(listener) { r.storeListeners.add(listener); return () => r.storeListeners.delete(listener); } };
  let tree;
  const f = {
    r,
    render(patch = {}) { Object.assign(r.state, patch); for (const listener of [...r.storeListeners]) listener(); let passes = 0;
      do { assert.ok(passes++ < 25, "effects must settle"); r.dirty = false; r.cursor = 0; r.effects = []; globalThis[key] = r; tree = ChatScreen(); for (const effect of r.effects) effect(); } while (r.dirty); return tree; },
    get composer() { return nodes(tree).find(node => node.type === "CodexComposer").props; },
    button(label) { const button = nodes(tree).find(node => node.props?.accessibilityLabel === label); assert.ok(button, `missing button ${label}`); return button.props; },
    async start() { this.button("语音输入").onPress(); this.render(); this.button("开始语音输入").onPress(); await this.flush(); },
    event(kind, extra = {}, requestId = r.starts.at(-1)) { for (const listener of [...r.nativeListeners]) listener({ kind, requestId, ...extra }); },
    async flush() { await new Promise(resolve => setImmediate(resolve)); this.render(); },
    app(value) { for (const listener of [...r.appListeners]) listener(value); },
    dispose() { r.mounted = false; for (const slot of r.slots) slot?.cleanup?.(); assert.equal(r.appListeners.size, 0); assert.equal(r.storeListeners.size, 0); assert.equal(r.nativeListeners.size, 0); if (globalThis[key] === r) delete globalThis[key]; },
    get tree() { return tree; },
  };
  f.render(); return f;
}

test("real ChatScreen discloses system network use and final result persists only a draft until explicit send", async t => {
  const f = fixture(); t.after(() => f.dispose());
  assert.equal(nodes(f.tree).some(node => typeof node.props?.children === "string" && node.props.children.includes("可能联网处理音频")), false, "idle composer stays compact");
  f.button("语音输入").onPress(); f.render();
  assert.ok(nodes(f.tree).some(node => typeof node.props?.children === "string" && node.props.children.includes("可能联网处理音频")));
  assert.equal(f.r.permissions, 0, "opening the panel discloses network use before requesting permission");
  f.composer.onChange("原草稿"); f.render(); await f.start(); const id = f.r.starts[0];
  f.event("listening"); f.render(); f.button("结束录音并识别").onPress(); await f.flush(); assert.deepEqual(f.r.stops, [id]);
  f.event("result", { text: "  识别文字  " }); f.render();
  assert.equal(f.composer.value, "原草稿 识别文字"); assert.deepEqual(f.r.saved.at(-1), { text: "原草稿 识别文字", attachments: false }); assert.deepEqual(f.r.sends, []);
  f.composer.onSend(); await f.flush(); assert.equal(f.r.sends.length, 1); assert.equal(f.r.sends[0][0], "原草稿 识别文字");
});

test("editing and edit-then-restore before React rerenders cancel in-flight permission and cannot overwrite", async t => {
  const permission = deferred(), f = fixture({ requestPermission: () => permission.promise }); t.after(() => f.dispose());
  f.composer.onChange("原文"); f.render(); await f.start();
  f.composer.onChange("编辑"); f.composer.onChange("原文"); permission.resolve("granted"); await f.flush();
  assert.deepEqual(f.r.starts, []); assert.equal(f.composer.value, "原文");
});

const mutations = {
  host: state => ({ currentHostId: "host-b" }),
  binding: state => ({ hosts: [{ binding: { hostId: "host-a", bindingId: "replaced" } }] }),
  session: state => ({ activeSessionId: "session-b", routes: [{ name: "chat", sessionId: "session-b" }] }),
  generation: state => ({ phase: { ...state.phase, generation: 2 } }),
  boot: state => ({ phase: { ...state.phase, hostBootId: "boot-b" } }),
  reconnect: state => ({ phase: { kind: "recovering" } }),
  route: state => ({ routes: [...state.routes, { name: "hosts" }] }),
  draft: state => ({ localDraft: { id: "draft-b", hostId: "host-a", bindingId: "binding-a", workspaceId: "workspace", text: "新草稿", attachments: [], status: "editing" }, routes: [{ name: "draft", draftId: "draft-b" }] }),
};
for (const [name, mutation] of Object.entries(mutations)) test(`live ${name} switch cancels before rendering and rejects a late result`, async t => {
  const f = fixture(); t.after(() => f.dispose()); f.composer.onChange("旧草稿"); f.render(); await f.start(); const id = f.r.starts[0];
  Object.assign(f.r.state, mutation(f.r.state)); for (const listener of [...f.r.storeListeners]) listener();
  f.event("result", { text: "不能写入" }, id); f.render();
  assert.ok(f.r.cancels.includes(id)); assert.equal(f.r.saved.some(entry => entry.text.includes("不能写入")), false); assert.deepEqual(f.r.sends, []);
});

for (const action of ["cancel", "attachments", "background", "send", "back", "unmount"]) test(`${action} retires recognition and rejects queued native results`, async t => {
  const f = fixture(); let disposed = false; t.after(() => { if (!disposed) f.dispose(); });
  f.composer.onChange("保留输入"); f.render(); await f.start(); const id = f.r.starts[0];
  if (action === "cancel") f.button("取消语音输入").onPress();
  if (action === "attachments") f.composer.onPlus();
  if (action === "background") f.app("background");
  if (action === "send") await f.composer.onSend();
  if (action === "back") f.button("返回会话列表").onPress();
  if (action === "unmount") { f.dispose(); disposed = true; }
  f.event("result", { text: "迟到文本" }, id);
  if (!disposed) { f.render(); assert.equal(f.composer.value, "保留输入"); }
  assert.ok(f.r.cancels.includes(id)); assert.equal(f.r.saved.some(entry => entry.text.includes("迟到文本")), false);
});

test("local first-message draft accepts dictation without creating or sending a session", async t => {
  const f = fixture(); t.after(() => f.dispose());
  f.render({ activeSessionId: null, localDraft: { id: "draft-a", hostId: "host-a", bindingId: "binding-a", workspaceId: "workspace", text: "首条草稿", attachments: [], status: "editing" }, routes: [{ name: "draft", draftId: "draft-a" }] });
  await f.start(); assert.equal(f.r.starts.length, 1); f.event("result", { text: "语音补充" }); f.render();
  assert.equal(f.composer.value, "首条草稿 语音补充"); assert.deepEqual(f.r.saved.at(-1), { text: "首条草稿 语音补充", attachments: false });
  assert.equal(f.r.state.activeSessionId, null); assert.deepEqual(f.r.sends, []);
});

test("closing the voice panel cancels pending permission and never starts from a late grant", async t => {
  const permission = deferred(), f = fixture({ requestPermission: () => permission.promise }); t.after(() => f.dispose());
  await f.start(); f.button("取消语音输入").onPress(); f.render(); permission.resolve("granted"); await f.flush();
  assert.deepEqual(f.r.starts, []);
  assert.equal(f.button("语音输入").accessibilityState.expanded, false);
});

test("blocked microphone permission offers settings without starting or sending", async t => {
  const f = fixture({ async requestPermission() { return "blocked"; } }); t.after(() => f.dispose());
  await f.start(); f.button("打开麦克风权限设置").onPress(); await f.flush();
  assert.equal(f.r.settingsOpened, 1); assert.deepEqual(f.r.starts, []); assert.deepEqual(f.r.sends, []);
});

test("session menu keeps export and plugin actions reachable and closes before opening their sheets", async t => {
  const f = fixture(); t.after(() => f.dispose());
  const props = type => nodes(f.tree).find(node => node.type === type).props;
  f.render({ chat: { items: [], hasMore: false } });
  props("SessionContextChip").onPress(); f.render(); assert.equal(props("SessionInfoSheet").visible, true);
  assert.equal(props("SessionInfoSheet").onPlugins, undefined);
  props("SessionInfoSheet").onExport(); f.render();
  assert.equal(props("SessionInfoSheet").visible, false); assert.equal(props("ConversationExportSheet").input, f.r.state.chat);
  f.r.state.deps.client.capabilities = ["plugin/interactions/v1"]; f.render();
  props("SessionContextChip").onPress(); f.render(); props("SessionInfoSheet").onPlugins(); f.render();
  assert.equal(props("SessionInfoSheet").visible, false); assert.equal(typeof props("PluginInteractionsSheet").readOwner, "function");
});

test("unavailable service leaves local draft manual editing usable", async t => {
  const f = fixture({ async capabilities() { return { available: false }; } }); t.after(() => f.dispose());
  f.render({ activeSessionId: null, localDraft: { id: "draft-a", hostId: "host-a", bindingId: "binding-a", workspaceId: "workspace", text: "首条草稿", attachments: [], status: "editing" }, routes: [{ name: "draft", draftId: "draft-a" }] });
  await f.start(); assert.equal(f.r.starts.length, 0); assert.equal(f.r.permissions, 0);
  f.composer.onChange("仍可输入"); f.render(); assert.equal(f.composer.value, "仍可输入");
  assert.ok(nodes(f.tree).some(node => typeof node.props?.children === "string" && node.props.children.includes("系统语音识别不可用")));
});
