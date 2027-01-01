import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { planReply } from "../src/chat/bot-reply-plan.ts";
import { replyRows } from "../src/chat/bot-reply-view.ts";
import { createPluginClipboard } from "../src/plugins/clipboard.ts";
import { canManageConnector } from "../src/store/bot-connector-guide.ts";
import { scopedDshHosts } from "../src/store/bot-dsh-view.ts";
import { visibleDispatch, visiblePlan } from "../src/chat/bot-task-anchors.ts";
import * as markdown from "../src/ui/codex/markdown.ts";
import * as highlight from "../src/ui/codex/diff-highlight.ts";
import { metrics, scaledCodexFonts, codexColors } from "../src/ui/codex/palette.ts";
import * as mentions from "../src/chat/group-mentions.ts";
import { encodeQuotes, decodeQuotes, hasQuote } from "../src/chat/quote-cards.ts";

// 与 bot-chat-bubbles 一样转译真实 TSX，只替换原生控件、主题和 hook 环境。
const read = path => readFileSync(new URL(`../src/${path}.tsx`, import.meta.url), "utf8");
const screen = read("screens/BotChatScreen");
function section(start, end) {
  const a = screen.indexOf(start), b = screen.indexOf(end, a);
  assert.ok(a >= 0 && b > a, start);
  return screen.slice(a, b);
}
const compile = source => ts.transpileModule(source, { compilerOptions: {
  jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
} }).outputText;
const components = ["MarkdownScroll", "CodeBlock", "ReplyTable", "MarkdownBlock", "ChatBubbles", "BotReplyGroup"].map(name =>
  [name, compile(read(`ui/codex/${name}`))]);
const row = compile(`exports.render = (item) => {
    ${section("const spaceThreadId =", "const showKnowledge =")}
    ${section("const threadSpaceKey =", "const threadSpaceLabel =")}
    ${section("const renderTranscriptItem =", "// Single-slot prioritized edge banner")}
    return renderTranscriptItem({item, index: 0});
  }`);
const jsx = (type, props, key) => ({ type, props, key });
function all(node, type) {
  if (Array.isArray(node)) return node.flatMap(child => all(child, type));
  if (!node?.props) return [];
  return [...(node.type === type ? [node] : []), ...all(node.props.children, type)];
}
const tick = () => new Promise(resolve => setImmediate(resolve));

test("私聊草稿保留引文和正文，拒绝重复、超长、换话题和撤权后的引用", () => {
  const source = compile(`${section("const MAX_BOT_TURN_TEXT", "function ReplySuggestions")}
    ${section("const updateDraft =", "// Native speech-to-draft")}
    ${section("const quoteText =", "const activeScheduleCount =")}
    exports.add = quoteText; exports.edit = editText;`);
  const active = { connectionState: 'connected' };
  const draftRef = { current: { scope: 'A', composer: decodeQuotes('正文') } };
  const warnings = [];
  let drafts = new Map();
  const env = { exports: {}, PRIVATE_CHAT_V2: false, useCallback: f => f, encodeQuotes, hasQuote, draftRef, draftScope: 'A',
    draftRevision: { current: 0 }, sendingDraft: { current: false }, botStore: { getSnapshot: () => ({ active }) },
    showToast: s => warnings.push(s), isConnected: true, offlineReadOnly: false, revoked: false,
    setDrafts: fn => { drafts = fn(drafts); draftRef.current.composer = decodeQuotes(drafts.get('A')); } };
  runInNewContext(source, env);
  env.exports.add('assistant', '片段', true);
  env.exports.edit('追问');
  env.exports.add('assistant', '片段');
  env.exports.add('user', 'x'.repeat(64_000));
  draftRef.current.scope = 'B';
  env.exports.add('user', '过期引用');
  env.exports.edit('过期语音');
  draftRef.current.scope = 'A';
  active.connectionState = 'revoked';
  env.exports.add('user', '撤权');
  assert.equal(warnings.length, 2);
  assert.deepEqual(decodeQuotes(drafts.get('A')), { text: '追问', quotes: [{ kind: 'assistant', text: '片段', truncated: true }] });
});
test("T19 routed private chat never probes account hosts, including missing and empty space grants", async () => {
  const body = compile(`${section("const canManageDsh =", "const taskCenterOpen =")} exports.hosts = dshHosts; exports.sheet = dispatchSheet;`);
  const context = { threadId: "t", registrationId: "r" };
  let state = null, lists = 0, reads = 0;
  const hosts = new Set(["host", "other"]);
  const env = { exports: {}, PRIVATE_CHAT_V2: true, AbortController, useMemo: f => f(), useState: () => [state, value => { state = value; }], useEffect: f => f(),
    noSubscription: () => {}, useSyncExternalStore: (_, read) => read(), revoked: false,
    visibleDispatch, visiblePlan, privateDispatchSnap: { sheet: { preview: { target: { hostId: "host" }, source: { threadId: "t" } } } },
    appForeground: true, active: { context, tasks: { items: [], summaryItems: [] }, messages: [], pendingConfirmations: [], dshAccess: { context, hosts } },
    botStore: { isCurrentDshConnection: () => true, spaces: { sendTarget() {} }, dshConnection: async () => { lists++; } },
    spacesSnapshot: { threadRoutes: {}, turnRoutes: {}, items: [] }, detailsOpen: false, taskCenterRequested: false, botId: "A", nodeId: "N", scopedDshHosts,
    platformAccount: { async listBotSpacePolicies() { reads++; return { ok: true, value: { items: [] } }; } } };
  const render = () => runInNewContext(body, { ...env });
  render();
  assert.equal(env.exports.sheet, env.privateDispatchSnap.sheet);
  assert.equal(lists, 0);
  env.spacesSnapshot.threadRoutes.t = { spaceId: "s" };
  render();
  assert.equal(env.exports.hosts, null);
  assert.equal(env.exports.sheet, undefined);
  env.spacesSnapshot.items.push({ spaceId: "s", revision: 3 });
  render();
  await tick();
  assert.equal(state.hosts.size, 0);
  assert.equal(reads, 1);
  assert.equal(lists, 0);
  env.detailsOpen = true;
  env.spacesSnapshot.threadRoutes = {};
  render();
  assert.equal(lists, 1);
});

test("T19 actual chat action only navigates to settings and rechecks account and topic at press time", () => {
  const request = { connector: "feishu", context: { cliConnectors: { feishu: true } }, messageId: "m", threadId: "T" };
  const snapshot = { personal: { scope: 7 }, active: { connectorRequest: request, activeThreadId: "T" } };
  const routes = [];
  const env = { exports: {}, appForeground: true, ownerScope: 7, request, guide: { request, label: "为此 Bot 启用" },
    canManageConnector, botStore: { getSnapshot: () => snapshot, spaces: { threadSpace: () => null }, isCurrentCliConnection: () => true },
    Keyboard: { dismiss() {} }, setChatConnector: route => routes.push(route.initialConnectorId) };
  runInNewContext(compile(`${section("const connectionGuide =", "const gatewayPresence =")} exports.action = connectionGuide;`), env);
  const f = fixture();
  Object.assign(f.env, { connectionGuide: env.exports.action, request });
  const action = all(f.render("暂时无法读取"), "Sources")[0].props.guide;
  action.onPress();
  snapshot.active.activeThreadId = "other";
  action.onPress();
  snapshot.active.activeThreadId = "T";
  snapshot.personal.scope = 8;
  action.onPress();
  assert.deepEqual(routes, ["feishu"]);
  assert.doesNotMatch(read("screens/BotGroupChatScreen"), /connectorHints|onManageConnector|AppConnectionsModal/);
});

test("旧私聊实际复制回调等待写入，拒绝不报告成功，缺失不暴露动作", async () => {
  const callbacks = compile(`${section("const handleCopyText =", "const isConnected =")} exports.copy = handleCopyText;`);
  const notices = [];
  function copyWith(pluginClipboard) {
    const exports = {};
    runInNewContext(callbacks, {exports, pluginClipboard, useMemo: f => f(), showToast: (...args) => notices.push(args)});
    return exports.copy;
  }
  assert.equal(copyWith(createPluginClipboard({})), undefined);
  const pending = Promise.withResolvers();
  const copy = copyWith({copy: () => pending.promise});
  const done = copy('代码');
  await tick();
  assert.deepEqual(notices, []);
  pending.reject(new Error('拒绝'));
  await assert.rejects(done, /拒绝/);
  assert.deepEqual(notices, [['复制失败','warn']]);
});

test("同轮多章节只画一次署名、业务卡及完整复制，时间由日期分隔行显示，流式长按保留公开正文", async () => {
  const f = fixture();
  const source = {text:'## 标题\n正文。\n\n'.repeat(100),scope:'s',turnId:'t',sourceRevision:1};
  const rows = replyRows({kind:'message',key:'m'},planReply(source));
  assert.ok(rows.length > 1);
  const tree = rows.map(r=>f.render(source.text,{sources:[{}]},'message',r.section));
  for (const type of ['Avatar','Sources','Action']) assert.equal(all(tree,type).length,1);
  assert.equal(all(tree,'Time').length,0);
  all(tree,'Action')[0].props.onPress();
  await tick();
  assert.deepEqual(f.copied, [source.text]);
  const live = fixture();
  function paint(text) {
    live.env.active.streaming = { text, turnId:'t', tools:[], reasoning:'不展示' };
    const plan = planReply({...source,text},undefined,'append');
    return live.render('',{},'streaming',replyRows({kind:'streaming',key:'s'},plan)[0].section);
  }
  const menu = all(paint('首批'), 'ParagraphActions')[0].props;
  assert.equal(all(paint('首批与追加'), 'Action').length, 0);
  menu.onCopy(menu.text);
  await tick();
  assert.deepEqual(live.copied,['首批']);
});
test("真实预览回调丢弃被替换、关闭及换话题后的结果，保存取消与撤权不分享", async () => {
  const active = { context: {threadId: "T"}, connectionState: "connected" };
  const requests = [], shared = [], notices = [], saves = [];
  let cleanup, allowed = true;
  const env = { exports: {}, useCallback: f => f, useLayoutEffect: f => { cleanup = f(); },
    mounted: { current: true }, previewRequest: { current: null }, active, spaceThreadId: "T", threadSpaceKey: "S",
    accountGeneration: 1, platformAccount: { currentGeneration: () => 1 }, isConnected:true, offlineReadOnly:false,
    botStore: {getSnapshot: () => ({active}), isCurrentDeliverableConnection: () => allowed,
      readDeliverable: (id, signal) => new Promise(resolve => requests.push({id, signal, resolve}))},
    resolveDeliverablePreview: file => ({textPreview: {name:file.fileName,text:file.fileName}}), AbortController,
    saveBytesToPhone: async (...args) => { saves.push(args); return false; }, Share: {share: async v => shared.push(v)},
    previewState: {}, savingDeliverable:false, setSavingDeliverable() {}, setDeliverablesSheetOpen() {}, setAttachmentPreview() {},
    setPreviewState: state => { env.previewState = state; }, setPreviewNotice: n => notices.push(n) };
  runInNewContext(compile(`${section("const closeDeliverable =", "// P4-D task deliverable snapshots")}
    exports.actions = [handleOpenDeliverable, closeDeliverable, handleSaveDeliverable, handleShareDeliverable];`), env);
  const [open, close, save, share] = env.exports.actions;
  const first = open({deliverableId:'a'}), next = open({deliverableId:'b'});
  assert.equal(requests[0].signal.aborted,true);
  requests[1].resolve({fileName:'b'}); await next;
  requests[0].resolve({fileName:'a'}); await first;
  assert.equal(env.previewState.loaded.fileName,'b');
  save(); await tick(); assert.equal(saves.length,1); assert.ok(!notices.some(Boolean));
  share(); allowed = false; share(); save();
  assert.equal(shared.length,1); assert.equal(saves.length,1);
  allowed = true;
  const last = open({deliverableId:'c'}); close(); requests[2].resolve({fileName:'c'}); await last;
  assert.equal(env.previewState.visible,false);
  const other = open({deliverableId:'d'}); active.activeThreadId='U'; cleanup();
  requests[3].resolve({fileName:'d'}); await other;
  assert.equal(requests[3].signal.aborted,true);
  assert.equal(env.previewState.loaded,null);
});
test("任务快照关闭、撤权或切任务后，确认框与目录选择器都不能继续保存", async () => {
  const slots = [], notices = [], pickers = [];
  let cursor, confirm, allowed = true;
  const file = { name: "demo.txt", mime: "text/plain", taskId: "task_1", bytes: new Uint8Array([42]), isCurrent: () => allowed };
  const store = { readTaskFile: async () => ({ ok: true, value: file }) };
  const env = {
    exports: {}, TASK_FILE_SAVE_WARNING: "独立副本", Alert: { alert: (_, text, actions) => {
      assert.match(text, /独立副本/);
      confirm = actions[1].onPress;
    } },
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = initial;
      return [slots[i], next => { slots[i] = next; }];
    },
    useRef: initial => slots[cursor++] ??= { current: initial },
    useCallback: (fn, deps) => deps.length ? fn : (slots[cursor++] ??= fn),
    useLayoutEffect(fn, deps) {
      const i = cursor++, old = slots[i];
      if (!old || deps.some((dep, n) => dep !== old.deps[n])) {
        old?.cleanup?.();
        slots[i] = { deps, cleanup: fn() };
      }
    },
    resolveDeliverablePreview: () => ({}),
    saveBytesToPhone: (_, bytes, mime, guard) => new Promise(resolve => pickers.push(() => {
      const current = guard();
      resolve(current);
      return current;
    })),
  };
  runInNewContext(compile(`${section("function useTaskFilePreview(", "function deriveBotStatus(")}
    exports.useTaskFilePreview = useTaskFilePreview;`), env);
  function render(taskId = file.taskId) {
    cursor = 0;
    return env.exports.useTaskFilePreview(store, taskId, text => notices.push(text));
  }
  await render().read("fs_1", "preview");
  const open = render();
  assert.equal(open.preview.loaded, file);
  open.confirm();
  open.close();
  confirm();
  assert.equal(pickers.length, 0);
  await render().read("fs_1", "preview");
  render().confirm();
  confirm();
  allowed = false;
  assert.equal(pickers.shift()(), false, "picker checks grant synchronously, even before React repaints");
  assert.equal(render().preview, null);
  allowed = true;
  const pending = render().read("fs_1", "save");
  await tick();
  render("task_2");
  assert.equal(pickers.shift()(), false);
  await pending;
  assert.deepEqual(notices, []);
  const ok = render().read("fs_1", "save");
  await tick();
  assert.equal(pickers.shift()(), true);
  await ok;
  assert.match(notices[0], /已保存/);
});

function fixture(dev = true, scale = 1, scheme = "light") {
  const plans = [], parsed = [], copied = [], notices = [], links = [], shared = [];
  const slots = [];
  let cursor = 0;
  function useMemo(factory, deps) {
    const i = cursor++;
    if (!slots[i] || deps.some((v, j) => slots[i].deps[j] !== v)) slots[i] = { deps, value: factory() };
    return slots[i].value;
  }
  const react = { memo: f => f, useMemo, useCallback: f => f, useEffect() {}, useRef: current => ({ current }),
    useState(value) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = value;
      return [slots[i], next => { slots[i] = next; }];
    } };
  const native = { Text: "Text", View: "View", Pressable: "Pressable", ScrollView: "ScrollView", useWindowDimensions: () => ({fontScale:1,width:390,height:844}),
    Share: { share: async data => shared.push(data.message) }, Linking: { openURL: async url => links.push(url) } };
  const tokens = { metrics, useCodexColors: () => codexColors(scheme), useCodexFontScale: () => scale,
    useCodexFonts: () => scaledCodexFonts(scale) };
  const text = (fontSize, style) => ({ fontSize, ...style });
  const modules = { react, "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" }, "react-native": native,
    "./tokens.ts": tokens, "./Primitives.tsx": { text }, "./ChatRows.tsx": { MessageTime: "Time", BubbleAction: "Action" },
    "./ParagraphActions.tsx": { ParagraphActions: "ParagraphActions" },
    "./icons.tsx": { MoreIcon: "MoreIcon", CopyIcon: "CopyIcon" }, "./diff-highlight.ts": highlight,
    "./MessageAttachments.tsx": { MessageAttachmentGroup: "MessageAttachmentGroup" },
    "./ChatEffects.tsx": { ChatReveal: "Reveal" }, "../../chat/group-mentions.ts": mentions,
    "./markdown.ts": { ...markdown, parseMarkdown(value) { parsed.push(value); return markdown.parseMarkdown(value); } },
    "../../chat/bot-reply-plan.ts": { planReply(input) { plans.push(input); return planReply(input); } } };
  const env = { __DEV__: false, PRIVATE_CHAT_V2: dev, DISPATCH_CONFIG: false, dispatchConfigEnabled: false, privateDispatchSnap: null, require: id => modules[id], setTimeout: () => 1, ...native, text, metrics, useMemo,
    PrivateSteps: "Steps", privateCards: [], location: { focus: {}, bind() {} }, windowWidth: 390, replyTurnId: () => undefined,
    taskAnchors: { byMessageId: new Map(), turnByMessageId: new Map() }, inlineComputer: false, dispatchScope: {}, threadCapsule: { label: "主话题" },
    setSelectionOpen() {}, setApprovalSheetOpen() {},
    active: { context: { accountId: "A", threadId: "T" }, connectionState: "connected", activeThreadId: "T" },
    nodeId: "N", botId: "B", session: { accountId: "A" }, platformAccount: { currentGeneration: () => 1 },
    botStore: { spaces: { messageRoute: () => null } }, spacesSnapshot: { threadRoutes: {} }, showKnowledge: false,
    avatar: "cat", accessory: "cap", title: "小鲸", bubbleAvatar: "avatar", ChatReveal: "Reveal", BotAvatar: "Avatar",
    messageRunEdges: () => ({ first: true, last: true }), botRunRoles: [], edge: {}, turnFocus: {}, recoveryMessageId: null,
    actionsEnabled: false, threadSuggestion: null, computerRecordByMessageId: new Map(), dshAuthorized: false, dshHosts: new Set(), offlineReadOnly: false, isConnected: true,
    request: null, connectionGuide: undefined, quoteText: undefined, ParagraphActions: "ParagraphActions",
    botAttachmentThumbnailReader: undefined, canPreviewSentAttachment: undefined, handleOpenSentAttachment: undefined,
    BotReplySources: "Sources", BotMemoryCapsule: "Memory", supportsMemory: true, revoked: false, handleCopyText() {},
    pluginClipboard: { copy: async value => { copied.push(value); } }, showToast: (...args) => notices.push(args),
    fonts: tokens.useCodexFonts(), colors: tokens.useCodexColors(), BotToolCallGroup: "Tools", streamingHasComputerActivity: false,
    appForeground: true, botStatus: { thinking: false }, visibleConfirmations: [], BusyIndicator: "ActivityIndicator",
    PulseView: "Pulse", styles: {}, BotConfirmationCard: "Confirmation", focusPulse: 0 };
  for (const [name, source] of components) {
    const exports = {};
    runInNewContext(source, { ...env, exports });
    modules[`./${name}.tsx`] = exports;
    Object.assign(env, exports);
  }
  env.exports = {};
  runInNewContext(row, env);
  function render(content, extra = {}, kind = "message", section) {
    cursor = 0;
    const msg = { messageId: "m", role: "assistant", text: content, createdAt: 123, ...extra };
    env.locatedMessages = new Map([[msg.messageId, msg]]);
    const result = env.exports.render({ kind, key: "row", messageId: msg.messageId, confirmId: "c", section });
    return result.type === env.BotReplyGroup ? result.type(result.props) : result;
  }
  return { env, render, plans, parsed, copied, notices, links, shared,
    blocks: tree => all(tree, env.MarkdownBlock).map(block => block.type(block.props)) };
}

test("正式构建可独立回退旧气泡及 source，开启后用户、流式和审批独立", () => {
  const old = fixture(false);
  const bubble = all(old.render("旧消息"), old.env.ChatBubbleRow)[0];
  const frame = bubble.type(bubble.props);
  assert.equal(frame.type, old.env.PeerBubbleFrame);
  const [body] = old.blocks(frame);
  assert.equal(all(body, "Text")[0].props.style.fontSize, metrics.font.body);
  assert.deepEqual(old.parsed, ["旧消息"]);
  assert.equal(old.plans.length, 0);
  const f = fixture();
  assert.equal(all(f.render("用户", { role: "user" }), f.env.ChatBubbleRow).length, 1);
  f.env.active.streaming = { text: "增量", tools: [], turnId: "t", reasoning: "不可公开" };
  const { parts } = planReply({scope:"S",turnId:"t",text:"增量",sourceRevision:1});
  const stream = f.render("", {}, "streaming", {parts,first:true,last:true});
  assert.equal(all(stream,"Steps").length,1);
  assert.equal(all(stream,"Tools").length,0);
  assert.equal(all(stream,"Time").length,0);
  assert.doesNotMatch(JSON.stringify(stream),/不可公开/);
  f.blocks(stream);
  assert.deepEqual(f.parsed, []);
  old.env.active.streaming = f.env.active.streaming;
  const legacy = old.render("", {}, "streaming");
  assert.equal(legacy.type, old.env.PeerBubbleFrame);
  assert.doesNotMatch(JSON.stringify(legacy), /不可公开/);
  f.env.visibleConfirmations = [{ confirmation: { confirmId: "c" } }];
  f.env.isConnected = false;
  assert.equal(all(f.render("", {}, "confirmation"), "Confirmation")[0].props.answerable, false);
  assert.equal(f.plans.length, 0);
});

const table = "|序号|名称|\r\n|---|---|\r\n|1|a\\|b|";
const mixed = `好🐋。\r\n\r\n再看。\r\n\r\n## 清单\r\n${table}\r\n\r\n\x60\x60\x60js\r\nfoo()\r\n\x60\x60\x60\r\n\r\n补充。`;
test("V3 长文整轮宽排、标题表格代码独立，节点无需再次解析", () => {
  const f = fixture();
  const tree = f.render(mixed);
  const parts = all(tree, "View").filter(p => p.props.children?.type === "ParagraphActions");
  assert.deepEqual(all(tree, "View").filter(v => v.key).map(v => v.key), planReply(f.plans[0]).parts.map(p => p.key));
  assert.deepEqual(parts.map(p => p.props.style.alignSelf), Array(6).fill("stretch"));
  assert.deepEqual(parts.map(p => !!p.props.style.backgroundColor), Array(6).fill(false));
  assert.deepEqual(all(tree, "Avatar").map(a => [a.props.size, a.props.accessory]), [[28, "cap"]]);
  assert.equal(all(tree, "Time").length, 0);
  const blocks = f.blocks(tree);
  const [sheet] = all(blocks, f.env.ReplyTable);
  assert.ok(JSON.stringify(sheet.props.node.rows).includes("a|b"));
  assert.equal(all(blocks, f.env.CodeBlock)[0].props.code, "foo()");
  assert.deepEqual(f.parsed, []);
});

test("V3 短答长按，44 字或携带来源转宽并只出现一份操作", () => {
  const f = fixture();
  for (const [content, extra, wide] of [["鲸".repeat(43), {}, false], ["鲸".repeat(44), {}, true], ["有五项", {sources:[{}]}, true]]) {
    const tree = f.render(content, extra);
    const wrapper = all(tree, "View").find(p => p.props.children?.type === "ParagraphActions");
    assert.equal(!!wrapper.props.style.backgroundColor, !wide);
    assert.equal(all(tree, 'Avatar').length, 1);
    assert.equal(all(tree, 'Action').length, wide ? 1 : 0);
    assert.equal(typeof all(tree, 'ParagraphActions')[0].props.onMenu, "function");
  }
});

test("同一历史行跳过无关帧，等长修订、身份、话题、空间和重连均失效", () => {
  const { env, render, plans } = fixture();
  render("甲", { reasoning: "内部", turnId: "未知" });
  env.active.streaming = { lastSeq: 2 };
  render("甲");
  assert.equal(plans.length, 1);
  assert.deepEqual(Object.keys(plans[0]).sort(), ["messageId", "scope", "sourceRevision", "text"]);
  render("乙");
  assert.notEqual(plans[0].sourceRevision, plans[1].sourceRevision);
  env.active.activeThreadId = "U";
  render("乙");
  env.spacesSnapshot.threadRoutes.U = { spaceId: "S" };
  render("乙");
  env.session.accountId = "B";
  render("乙");
  assert.equal(new Set(plans.map(p => p.scope)).size, 4);
  env.active.context = { ...env.active.context };
  render("乙");
  render("乙", { messageId: "m2" });
  assert.equal(plans.length, 7);
  assert.equal(plans.at(-1).messageId, "m2");
});

test("卡片单独保留、门禁不放宽、无正文仍有截断提示", () => {
  const f = fixture();
  const cards = { sources: [{}], memoryEvents: [{}], dshDispatches: [{ hostName: "受限" }] };
  f.env.offlineReadOnly = true;
  const tree = f.render("  ", cards);
  assert.equal(all(tree, "Pressable").length, 0);
  assert.equal(all(tree, f.env.MarkdownBlock).length, 0);
  assert.equal(all(tree, "Sources")[0].props.linksEnabled, false);
  assert.equal(all(tree, "Memory")[0].props.canMutate, false);
  assert.match(all(f.render("", { truncated: true }), "Text").at(-1).props.children, /已截断.*仅复制已加载部分/);
});

test("恢复、电脑预览、获准回执、来源、记忆和交付按原序，离线收窄操作", () => {
  const { env, render } = fixture();
  const calls = [];
  Object.assign(env, { recoveryMessageId: "m", recoveryNotice: jsx("Recovery", {}), canShowComputerEntry: true,
    BotComputerPreviewCard: "Computer", openComputerModal() {}, liveThumb: null, thumbSyncing: false, platformOverlay: null,
    LaptopIcon: "Laptop", Hint: "Hint", ChevronRightIcon: "Arrow", FileTypeBadge: "File", formatByteSize: String,
    measurePreviewSource() {}, Keyboard: { dismiss() {} }, handleOpenDeliverable: d => calls.push(d), onOpenDshReceipt: r => calls.push(r) });
  env.computerRecordByMessageId.set("m", { live: true, turnId: "t" });
  const file = { deliverableId: "file", fileName: "a.ts", bytes: 1 };
  const receipt = { sessionId: "test", hostId: "host-1", hostName: "示例" };
  const cards = { deliverables: [file], sources: [{}], memoryEvents: [{}], dshDispatches: [receipt] };
  env.isConnected = false;
  env.offlineReadOnly = true;
  const locked = render("", cards);
  assert.equal(all(locked, "Computer")[0].props.onPress, undefined);
  assert.deepEqual(all(locked, "Pressable").map(p => p.props.disabled), [true]);
  env.isConnected = env.dshAuthorized = true;
  env.offlineReadOnly = false;
  assert.equal(all(render("", cards), "Pressable").length, 1);
  env.dshHosts.add(receipt.hostId);
  const tree = render("", cards);
  const stack = all(tree, "Recovery")[0];
  assert.equal(stack, env.recoveryNotice);
  const container = all(tree, "View").find(v => v.props.style?.paddingLeft === 0);
  assert.deepEqual(Array.from(container.props.children.flat().filter(Boolean), c => c.type),
    ["Recovery", "View", "Pressable", "Sources", "Memory", "View"]);
  assert.equal(all(tree, "Computer")[0].props.onPress, env.openComputerModal);
  for (const button of all(tree, "Pressable")) button.props.onPress();
  assert.deepEqual(calls, [receipt, file]);
});

test("长按和读屏按 UTF-16 复制，整组保留首尾空行，代码只取内容并等待实际结果", async () => {
  const f = fixture();
  const content = `\r\n${mixed}\r\n`;
  const render = () => f.render(content, { truncated: true });
  const quoted = [];
  f.env.quoteText = (...args) => quoted.push(args);
  const tree = render();
  const paragraph = all(tree, "ParagraphActions")[1].props;
  paragraph.onCopy(paragraph.text);
  paragraph.onQuote("再看");
  assert.deepEqual(quoted, [["assistant", "再看", true, "m", content.indexOf("再看")]]);
  const footer = all(tree, "Action").find(a => a.props.kind === "copy").props;
  for (const actionName of ["copy", "part-3"]) footer.onAccessibilityAction({ nativeEvent: { actionName } });
  const code = all(f.blocks(tree), f.env.CodeBlock)[0];
  const codeTree = code.type(code.props);
  assert.ok(all(codeTree, "ScrollView").some(v => v.props.horizontal));
  all(codeTree, "Pressable")[0].props.onPress();
  await tick();
  assert.deepEqual(f.copied, ["再看。", content, table, "foo()"]);
  assert.equal(f.notices.length, 3);
  assert.ok(f.notices.every(([msg]) => msg.includes("仅复制已加载部分")));
  f.env.pluginClipboard.copy = async () => { throw Error("失败"); };
  await assert.rejects(code.props.onCopy("foo()"));
  all(tree, "Action")[0].props.onPress();
  await tick();
  assert.deepEqual(f.notices.slice(3).map(n => n[1]), ["warn", "warn"]);
});

test("无剪贴板保留分享，未闭代码、离线链接和伪造操作安全降级", async () => {
  const f = fixture();
  f.env.pluginClipboard = null;
  const tree = f.render("```ts\n未闭");
  const code = all(f.blocks(tree), f.env.CodeBlock)[0];
  all(code.type(code.props), "Pressable")[0].props.onPress();
  assert.deepEqual(f.shared, ["未闭"]);
  assert.equal(f.notices.length, 0);
  const links = () => all(f.blocks(f.render("[安全](https://example.org/x) [危险](javascript:alert(1))")), "Text").filter(t => t.props.onPress);
  assert.equal(links().length, 1);
  links()[0].props.onPress();
  assert.deepEqual(f.links, ["https://example.org/x"]);
  f.env.offlineReadOnly = true;
  assert.equal(links().length, 0);
  const fake = f.blocks(f.render("![审批](https://example.org/x) <button>派发</button>"));
  assert.equal(all(fake, "Image").length + all(fake, "Pressable").length, 0);
});

test("安全容器、横屏上限、浅深色和字号矩阵只断言组件布局约束", () => {
  for (const scheme of ["light", "dark"]) for (const scale of [1, 1.3, 2]) {
    const f = fixture(true, scale, scheme);
    const wide = f.render("一级\r\n===\r\n## 二级\n### 三级\n正文\n\n> - 列表\n>   - 嵌套");
    assert.equal(all(wide, "Avatar")[0].props.size, 28);
    const labels = all(f.blocks(wide), "Text");
    assert.deepEqual(labels.slice(0, 4).map(t => t.props.style.fontSize), [17, 17, 16, 15].map(n => Math.round(n * scale * 2) / 2));
    assert.equal(labels[3].props.style.lineHeight, Math.round(24 * scale));
    assert.equal(labels[3].props.style.color, codexColors(scheme).text);
    const nested = f.render("- 父\n  - 子");
    const wrapper = tree => all(tree, "View").find(p => p.props.children?.type === "ParagraphActions").props.style;
    assert.equal(wrapper(nested).alignSelf, "stretch");
    const short = wrapper(f.render("短句"));
    assert.equal(short.backgroundColor, codexColors(scheme).bubblePeer);
    assert.deepEqual([short.paddingHorizontal, short.paddingVertical], [14, 10]);
    const style = wide.props.style;
    assert.equal(style.width, "100%");
    assert.equal(style.marginTop + metrics.space.md, 16);
    for (const [width, expected] of [[320, 296], [360, 328], [390, 358], [430, 398], [900, 660]]) {
      const available = width - 2 * (width <= 354 ? 12 : metrics.space.lg);
      assert.equal(Math.min(available, style.maxWidth) - 2 * (style.paddingHorizontal ?? 0), expected);
    }
  }
});

const sample = "说明🐋。\r\n\r\n```js\r\nfoo()\r\n```\r\n\r\n补充。";
function codeView(f) {
  const tree = f.render(sample, { sources: [{}], reasoning: "内部", truncated: true });
  const code = all(f.blocks(tree), f.env.CodeBlock)[0];
  const button = all(code.type(code.props), "Pressable")[0].props;
  return { tree, button, label: button.accessibilityLabel, caption: all(button.children, "Text")[0].props.children };
}

for (const shape of ["全缺", "仅复制", "仅所有者", "null"]) {
  test(`${shape}时只在点击分享代码后分享代码正文，隐藏组和段复制`, async () => {
    const f = fixture();
    const calls = [];
    const native = {};
    if (shape === "仅复制") native.copyPluginText = async () => calls.push("复制");
    if (shape === "仅所有者") native.setPluginCopyOwner = () => calls.push("所有者");
    f.env.pluginClipboard = shape === "null" ? null : createPluginClipboard(native);
    if (f.env.pluginClipboard) assert.equal(f.env.pluginClipboard.available, false);
    f.env.offlineReadOnly = true;
    const { tree, button, label, caption } = codeView(f);
    const presses = all(tree, "Pressable");
    assert.ok(all(tree, "ParagraphActions").every(p => !p.props.onCopy));
    assert.ok(presses.every(p => p.props.onAccessibilityAction === undefined));
    assert.equal(all(tree, "Time").length, 0);
    assert.equal(all(tree, "Sources")[0].props.linksEnabled, false);
    assert.deepEqual([calls.length, f.shared.length], [0, 0]);
    button.onPress();
    await tick();
    const actions = presses.flatMap(p => p.props.accessibilityActions ?? []).map(a => a.label);
    presses[0].props.onLongPress?.();
    const buttons = all(codeView(f).tree, "Pressable").filter(p => p.props.accessibilityRole === "button");
    assert.deepEqual(buttons.map(button => button.props.accessibilityLabel), ["回复更多操作"]);
    assert.deepEqual({ label, caption, calls, shared: f.shared, notices: f.notices, actions,
      longPress: presses.some(p => !!p.props.onLongPress), buttons: all(tree, "Action").length },
    { label: "分享代码", caption: "分享代码", calls: [], shared: ["foo()"], notices: [], actions: [], longPress: false, buttons: 0 });
  });
}

test("模拟系统分享取消或拒绝均无成功反馈、重试或未处理异常", async () => {
  for (const cancel of [true, false]) {
    const f = fixture();
    f.env.pluginClipboard = createPluginClipboard({});
    f.env.Share.share = async data => {
      f.shared.push({ ...data });
      if (cancel) return { action: "dismissedAction" };
      throw Error("分享不可用");
    };
    const { button, label } = codeView(f);
    assert.equal(label, "分享代码");
    button.onPress();
    await tick();
    assert.deepEqual(f.shared, [{ message: "foo()" }]);
    assert.equal(codeView(f).label, "分享代码");
    assert.deepEqual(f.notices, []);
  }
});

test("完整适配器等待成功，写入拒绝、过期、撤权或所有者失效只失败一次", async () => {
  for (const outcome of ["成功", "拒绝", "过期", "撤权", "所有者失效"]) {
    const f = fixture();
    const owners = [], writes = [];
    const pending = Promise.withResolvers();
    f.env.pluginClipboard = createPluginClipboard({
      setPluginCopyOwner: token => owners.push(token),
      async copyPluginText(value, deadline, token) {
        writes.push({ value, deadline, token });
        await pending.promise;
        if (token !== owners.at(-1)) throw Error("所有者失效");
      },
    });
    assert.equal(f.env.pluginClipboard.available, true);
    const { button, label, tree } = codeView(f);
    assert.equal(label, "复制代码");
    assert.ok(all(tree, "Action").some(p => p.props.accessibilityActions?.length));
    assert.deepEqual([owners.length, writes.length], [0, 0]);
    const start = Date.now();
    button.onPress();
    assert.equal(writes[0].value, "foo()");
    assert.equal(writes[0].token, owners[0]);
    assert.ok(writes[0].deadline >= start + 3000 && writes[0].deadline <= Date.now() + 3000);
    await tick();
    assert.equal(codeView(f).label, "复制代码");
    if (outcome === "所有者失效") f.env.pluginClipboard.retire();
    if (outcome === "成功" || outcome === "所有者失效") pending.resolve();
    else pending.reject(Error(outcome));
    await tick();
    const after = codeView(f);
    assert.equal(after.label, outcome === "成功" ? "已复制代码" : "复制代码");
    assert.equal(after.caption, outcome === "成功" ? "已复制" : "复制");
    assert.deepEqual(f.notices, outcome === "成功" ? [] : [["复制失败", "warn"]]);
    assert.deepEqual(owners, outcome === "所有者失效" ? [writes[0].token, ""] : [writes[0].token]);
    assert.deepEqual([writes.length, f.shared.length], [1, 0]);
  }
});

test("成功后再次点击被拒绝会清除旧反馈，不转入分享", async () => {
  const f = fixture();
  let count = 0;
  f.env.pluginClipboard = createPluginClipboard({ setPluginCopyOwner() {}, async copyPluginText() {
    if (++count === 2) throw Error("写入被拒绝");
  } });
  await codeView(f).button.onPress();
  const success = codeView(f);
  assert.equal(success.label, "已复制代码");
  await success.button.onPress();
  assert.equal(codeView(f).label, "复制代码");
  assert.equal(count, 2);
  assert.deepEqual(f.notices, [["复制失败", "warn"]]);
  assert.deepEqual(f.shared, []);
});
