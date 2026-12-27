/**
 * Bot chat topic autonomy on the App: the composer topic capsule (icon-only for a lone main thread, same
 * narrow-screen collapse as the model capsule), the threads sheet hosting 新话题 / 清空当前上下文, the
 * dismissible 「另开话题」 suggestion under the latest reply, and `threadSuggestion` projection in BotStore.
 * Pure helpers are imported directly; the composer renders through stubbed module hooks
 * (same approach as ui.queue-dock.test.mjs); screen wiring is checked on source.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import ts from "typescript";
import { BOT_CAP_THREAD_SUGGEST, botMainThreadId } from "@dsh-mobile/protocol";
import { codexColors, metrics } from "../src/ui/codex/palette.ts";
import { botThreadCapsuleView, botThreadSuggestionTarget } from "../src/ui/codex/bot-thread-view.ts";
import { BOT_CLIENT_CAPS } from "../src/transport/bot-connection.ts";
import { botPrefKey, botThreadSuggestionKey, createBotHomePrefsStore } from "../src/store/bot-home-prefs.ts";

const readSource = path => readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");
const chatSource = readSource("screens/BotChatScreen.tsx");
const sheetSource = readSource("ui/codex/BotThreadsSheet.tsx");
const storeSource = readSource("store/bot-store.ts");

const composerUrl = new URL("../src/ui/codex/Composer.tsx", import.meta.url).href;
const stubs = {
  react: "export const useState = value => [value, () => {}];",
  "react/jsx-runtime": "export const Fragment = 'Fragment'; export const jsx = (type, props) => ({ type, props }); export const jsxs = jsx;",
  "react-native": "export const View = 'View', Text = 'Text', Pressable = 'Pressable', TextInput = 'TextInput', ActivityIndicator = 'ActivityIndicator';"
    + " export const useWindowDimensions = () => globalThis.__composerDims;",
  "./icons.tsx": "export const ArrowUpIcon = 'ArrowUpIcon', ChatBubbleIcon = 'ChatBubbleIcon', ChevronDownIcon = 'ChevronDownIcon',"
    + " MicIcon = 'MicIcon', PlusIcon = 'PlusIcon', SlidersIcon = 'SlidersIcon', StopIcon = 'StopIcon', CheckIcon='CheckIcon', CloseIcon='CloseIcon', WaveIcon='WaveIcon', QueueIcon='QueueIcon', InterveneIcon='InterveneIcon', DraftIcon='DraftIcon', SparkIcon='SparkIcon';",
  "./ChatEffects.tsx": "export const ChatReveal = 'ChatReveal', ComposerInput = 'TextInput', useComposerHeight = height => height;",
  "./Motion.tsx": "export const useHaptics = () => () => {}, ScalePressable = 'ScalePressable', BusyIndicator = 'BusyIndicator';",
  "./Primitives.tsx": "export const text = (fontSize, style) => ({ fontSize, ...style });",
  "./SessionPermissionPicker.tsx": "export const PermissionPresetIcon = 'PermissionPresetIcon';",
  "./tokens.ts": "export const { metrics, colors } = globalThis.__composerPalette; export const useCodexColors = () => colors, useCodexFonts = () => metrics.font;",
};
globalThis.__composerPalette = { colors: codexColors("light"), metrics };
const prefix = "cetus-composer-thread-test:";
const hooks = registerHooks({
  resolve(specifier, context, next) {
    return context.parentURL === composerUrl && Object.hasOwn(stubs, specifier)
      ? { url: prefix + specifier, shortCircuit: true } : next(specifier, context);
  },
  load(url, context, next) {
    if (url.startsWith(prefix)) return { format: "module", shortCircuit: true, source: stubs[url.slice(prefix.length)] };
    if (url !== composerUrl) return next(url, context);
    return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), "utf8"), {
      compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
    }).outputText };
  },
});
const { CodexComposer } = await import(composerUrl);
hooks.deregister();

const kids = node => [node?.props?.children].flat(Infinity).filter(child => child && typeof child === "object");
const all = node => [node, ...kids(node).flatMap(all)];
const byLabel = (tree, label) => all(tree).find(node => node.props?.accessibilityLabel === label);
const textsOf = node => all(node).filter(n => n.type === "Text").map(n => [n.props.children].flat().join(""));
const noop = () => {};

function renderComposer(width, extra = {}) {
  globalThis.__composerDims = { width, height: 800, fontScale: 1 };
  return CodexComposer({
    value: "", onChange: noop, onSend: noop, sendLabel: "发送", placeholder: "", disabled: false, canSend: false,
    sending: false, bottomInset: 0, ...extra,
  });
}
const thread = (extra = {}) => ({ label: "东京旅行", accessibilityLabel: "话题胶囊", onPress: noop, ...extra });

test("topic capsule shows the title beside the model and collapses like the model capsule", () => {
  const wide = renderComposer(400, { modelControl: { label: "Flash", onPress: noop }, threadControl: thread() });
  const capsule = byLabel(wide, "话题胶囊");
  assert.ok(capsule, "capsule renders with its accessibility label");
  assert.ok(textsOf(capsule).includes("东京旅行"));
  assert.ok(all(capsule).some(node => node.type === "ChatBubbleIcon"));

  const iconOnly = renderComposer(400, { modelControl: { label: "Flash", onPress: noop }, threadControl: thread({ iconOnly: true }) });
  const lone = byLabel(iconOnly, "话题胶囊");
  assert.deepEqual(textsOf(lone), [], "lone main thread shows only the icon");
  assert.ok(all(lone).some(node => node.type === "ChatBubbleIcon"));

  const narrow = renderComposer(170, { modelControl: { label: "Flash", onPress: noop }, threadControl: thread() });
  assert.deepEqual(textsOf(byLabel(narrow, "话题胶囊")), [], "narrow toolbars collapse the title");

  const none = renderComposer(400, { modelControl: { label: "Flash", onPress: noop } });
  assert.equal(all(none).some(node => node.type === "ChatBubbleIcon"), false, "other composers are unchanged");
});

test("capsule view: icon-only for a lone main thread, titled otherwise", () => {
  const main = { threadId: botMainThreadId("b", "a"), title: "默认对话", isMain: true };
  const custom = { threadId: "t:b:a:AbCdEfGh1234", title: "周报", isMain: false };
  const lone = botThreadCapsuleView([main], main.threadId);
  assert.equal(lone.iconOnly, true);
  assert.match(lone.accessibilityLabel, /主话题/);
  assert.equal(botThreadCapsuleView([], null).iconOnly, true, "before the list loads");
  const onMain = botThreadCapsuleView([main, custom], main.threadId);
  assert.deepEqual([onMain.iconOnly, onMain.label], [false, "默认对话"]);
  const onCustom = botThreadCapsuleView([main, custom], custom.threadId);
  assert.deepEqual([onCustom.iconOnly, onCustom.label], [false, "周报"]);
  assert.match(onCustom.accessibilityLabel, /周报.*共 2 个/);
});

test("suggestion shows only under the latest assistant reply and respects hidden and dismissed states", () => {
  const messages = [
    { messageId: "u1", role: "user", text: "帮我规划东京旅行\n[Attachment: a.png (image/png, 1 bytes, id=att_1)]" },
    { messageId: "a1", role: "assistant", text: "好的", threadSuggestion: { title: "东京旅行" } },
  ];
  const target = botThreadSuggestionTarget(messages, { hidden: false, dismissed: new Set() });
  assert.deepEqual(target, { messageId: "a1", title: "东京旅行", label: "另开话题「东京旅行」继续", triggerText: "帮我规划东京旅行" });
  assert.equal(botThreadSuggestionTarget(messages, { hidden: true, dismissed: new Set() }), null);
  assert.equal(botThreadSuggestionTarget(messages, { hidden: false, dismissed: new Set(["a1"]) }), null);
  const later = [...messages, { messageId: "u2", role: "user", text: "继续" }];
  assert.equal(botThreadSuggestionTarget(later, { hidden: false, dismissed: new Set() }), null, "only the latest message");
  const plain = [messages[0], { messageId: "a2", role: "assistant", text: "好的" }];
  assert.equal(botThreadSuggestionTarget(plain, { hidden: false, dismissed: new Set() }), null);
  const attachmentOnly = [{ messageId: "u3", role: "user", text: "[附件 报价.pdf]" }, messages[1]];
  assert.equal(botThreadSuggestionTarget(attachmentOnly, { hidden: false, dismissed: new Set() }).triggerText, "");
});

test("the App offers bot/v1/thread-suggest and projects threadSuggestion from terminal frames and history", () => {
  assert.ok(BOT_CLIENT_CAPS.includes(BOT_CAP_THREAD_SUGGEST));
  assert.match(storeSource, /\.\.\.\(frame\.threadSuggestion \? \{ threadSuggestion: frame\.threadSuggestion \} : \{\}\)/);
  assert.match(storeSource, /item\.role === "assistant" && isBotThreadSuggestion\(item\.threadSuggestion\)/);
});

test("chat page drops the thread bar and wires the capsule, sheet and suggestion", () => {
  for (const removed of ["清空/管理", "+ 新话题", "styles.threadBar", "话题："]) {
    assert.equal(chatSource.includes(removed), false, `${removed} is gone`);
  }
  assert.match(chatSource, /threadControl=\{\s*supportsThreads && !revoked/);
  assert.match(chatSource, /onPress: openThreadsSheet/);
  assert.match(chatSource, /hidden: !supportsThreads \|\| !isConnected \|\| offlineReadOnly \|\| revoked \|\| isStreaming/);
  assert.match(chatSource, /canMutate=\{isConnected && !offlineReadOnly && !revoked && !isStreaming\}/);
  // Tapping creates the suggested thread and only prefills; it never sends.
  const handler = chatSource.slice(chatSource.indexOf("const handleThreadSuggestion"), chatSource.indexOf("const handleThreadSuggestion") + 1200);
  assert.match(handler, /await botStore\.createThread\(target\.title\)/);
  assert.match(handler, /const scope = draftKey\(next\?\.activeThreadId/);
  assert.match(handler, /!drafts\.get\(scope\)\?\.trim\(\)/);
  assert.match(handler, /updateDraft\(target\.triggerText, scope\)/);
  assert.doesNotMatch(handler, /handleSend|sendMessage|sendTurn/);
  assert.match(chatSource, /accessibilityLabel="不用另开话题"/);
  // The sheet hosts one-tap 新话题, the named form, and 清空当前上下文.
  assert.match(sheetSource, /label="新话题"/);
  assert.match(sheetSource, /handleCreate\(undefined\)/);
  assert.match(sheetSource, /命名后新建/);
  assert.match(sheetSource, /"清空当前上下文"/);
});

test("used or dismissed suggestions persist per account and Bot across restarts", async () => {
  const map = new Map();
  const storage = { get: async key => map.get(key) ?? null, set: async (key, value) => { map.set(key, value); }, delete: async key => { map.delete(key); } };
  const scope = { platformOrigin: "https://cetus.example", accountId: "acc_1" };
  const node = "bn_" + "c".repeat(32);
  const bot = botPrefKey(node, "alpha");
  const other = botPrefKey(node, "beta");
  const store = createBotHomePrefsStore(storage, scope);
  await store.load();
  const pending = store.dismissThreadSuggestion(botThreadSuggestionKey(bot, "a1"));
  assert.deepEqual(store.getSnapshot().dismissedThreadSuggestions, [`${bot}:a1`], "hidden before the write lands");
  await pending;
  await store.dismissThreadSuggestion(botThreadSuggestionKey(other, "b1"));
  await store.dismissThreadSuggestion(botThreadSuggestionKey(bot, "a1"));

  const restarted = createBotHomePrefsStore(storage, scope);
  assert.deepEqual((await restarted.load()).dismissedThreadSuggestions, [`${other}:b1`, `${bot}:a1`]);
  const otherAccount = createBotHomePrefsStore(storage, { ...scope, accountId: "acc_2" });
  assert.deepEqual((await otherAccount.load()).dismissedThreadSuggestions, []);

  await restarted.restoreThreadSuggestion(botThreadSuggestionKey(other, "b1"));
  await restarted.dismissThreadSuggestion(botThreadSuggestionKey(other, "b2"));
  await restarted.removeKey(other);
  assert.deepEqual(restarted.getSnapshot().dismissedThreadSuggestions, [`${bot}:a1`], "deleting a Bot drops its entries");
  assert.deepEqual((await createBotHomePrefsStore(storage, scope).load()).dismissedThreadSuggestions, [`${bot}:a1`]);
  await assert.rejects(restarted.dismissThreadSuggestion("bad\nkey"), /Invalid topic suggestion key/);

  // The list lives under its own key, so the main prefs record keeps its old shape (it is never written here).
  assert.ok([...map.keys()].every(key => key.endsWith(".thread-suggestions")));
});

test("bounded storage keeps the newest 200 dismissed suggestions", async () => {
  const map = new Map();
  const storage = { get: async key => map.get(key) ?? null, set: async (key, value) => { map.set(key, value); }, delete: async () => {} };
  const store = createBotHomePrefsStore(storage, { platformOrigin: "https://cetus.example", accountId: "acc_cap" });
  await store.load();
  for (let i = 0; i < 205; i++) await store.dismissThreadSuggestion(`bn_x:alpha:m${i}`);
  const list = store.getSnapshot().dismissedThreadSuggestions;
  assert.equal(list.length, 200);
  assert.equal(list[0], "bn_x:alpha:m204");
  assert.ok(!list.includes("bn_x:alpha:m4"));
});

test("chat page reads and writes suggestion dismissals through the prefs store", () => {
  assert.match(chatSource, /prefs\.dismissedThreadSuggestions/);
  assert.match(chatSource, /prefsStore\?\.dismissThreadSuggestion\(botThreadSuggestionKey\(currentBotKey, messageId\)\)/);
  assert.match(chatSource, /prefsStore\?\.restoreThreadSuggestion\(botThreadSuggestionKey\(currentBotKey, target\.messageId\)\)/);
});
