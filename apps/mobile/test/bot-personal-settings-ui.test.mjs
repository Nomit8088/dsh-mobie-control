/**
 * Personal Bot settings split (persona/instructions vs memory), menu summaries that never show
 * unread defaults, the first-chat persona onboarding gate, and routine thread labels.
 * Pure helpers are imported directly; TSX components render through stubbed module hooks
 * (same approach as ui.queue-dock.test.mjs); screen wiring is checked on source.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import ts from "typescript";
import { parseBotPersonalSettingsSetArgs } from "@dsh-mobile/protocol";
import { codexColors, metrics } from "../src/ui/codex/palette.ts";
import {
  instructionsSavePayload,
  memoryMenuNote,
  memorySavePayload,
  PERSONA_ONBOARDING_OPTIONS,
  personaMenuNote,
  scheduleThreadLabel,
  scheduleThreadNames,
  shouldLabelScheduleThreads,
  shouldShowPersonaOnboarding,
} from "../src/ui/codex/personal-settings-view.ts";

const readSource = path => readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");
const settingsSource = readSource("screens/PersonalBotSettings.tsx");
const chatSource = readSource("screens/BotChatScreen.tsx");

const summary = (status, extra = {}) => ({
  status, personaPreset: "default", memoryEnabled: true, inheritAccountMemory: true, ...extra,
});

test("persona menu subtitle never shows an unread preset name", () => {
  assert.equal(personaMenuNote(true, summary("loading")), "读取中…");
  assert.equal(personaMenuNote(true, summary("failed")), "自定义说明最多 8,000 字");
  for (const status of ["loading", "failed"]) {
    assert.doesNotMatch(personaMenuNote(true, summary(status)), /默认自然/);
  }
  assert.equal(personaMenuNote(true, summary("ready")), "默认自然 · 自定义说明最多 8,000 字");
  assert.equal(personaMenuNote(true, summary("ready", { personaPreset: "expert" })), "严谨专家 · 自定义说明最多 8,000 字");
  assert.equal(personaMenuNote(false, summary("loading")), "可选 · 指导 Bot 如何回复");

  // The menu row is fed by the read summary, not by the hard-coded initial saved preset.
  assert.match(settingsSource, /note=\{personaMenuNote\(agentProfileAvailable, settingsSummary\)\}/);
  assert.doesNotMatch(settingsSource, /formatPersonaPresetLabel\(savedPersonaPreset\)/);
  assert.match(settingsSource, /useState<PersonalSettingsSummaryStatus>\("loading"\)/);
});

test("summary read runs on any page with its own controller and never steals settingsAbort", () => {
  const start = settingsSource.indexOf("// Menu summary:");
  const end = settingsSource.indexOf("// Editor read for");
  assert.ok(start > 0 && end > start);
  const summaryEffect = settingsSource.slice(settingsSource.indexOf("useEffect(", start), end);
  assert.match(summaryEffect, /if \(!visible \|\| !instructionsAvailable \|\| !agentProfileAvailable\) return;/);
  assert.doesNotMatch(summaryEffect, /\bpage\b/);
  assert.doesNotMatch(summaryEffect, /settingsAbort/);
  assert.match(summaryEffect, /settings\.revision < latestSettingsRevision\.current/);
  // The editor read keeps owning settingsAbort for both editing pages; saving reads it.
  const editor = settingsSource.slice(end, settingsSource.indexOf("async function updateComputerSettings"));
  assert.match(editor, /settingsAbort\.current = controller;/);
  assert.match(editor, /page !== "instructions" && page !== "memorySettings"/);
  assert.match(editor, /if \(instructionsAttempt === 0\)/);
  assert.match(settingsSource, /const controller = settingsAbort\.current;/);
});

test("memory menu subtitle reflects read switch states", () => {
  assert.equal(memoryMenuNote(summary("loading")), "读取中…");
  assert.equal(memoryMenuNote(summary("failed")), "自动记忆与账号记忆继承");
  assert.equal(memoryMenuNote(summary("ready")), "自动记忆已开启 · 继承账号记忆");
  assert.equal(
    memoryMenuNote(summary("ready", { memoryEnabled: false, inheritAccountMemory: false })),
    "自动记忆已关闭 · 不继承账号记忆",
  );
});

test("memory switches live on their own memorySettings page next to the L1/L2 rows", () => {
  const instructionsStart = settingsSource.indexOf('{page === "instructions" ? (');
  const memoryStart = settingsSource.indexOf('{page === "memorySettings" ? (');
  const computerStart = settingsSource.indexOf('{page === "computer" && computerSettingsOption ? (');
  assert.ok(instructionsStart > 0 && memoryStart > instructionsStart && computerStart > memoryStart);
  const instructionsPage = settingsSource.slice(instructionsStart, memoryStart);
  const memoryPage = settingsSource.slice(memoryStart, computerStart);
  for (const label of ['accessibilityLabel="自动记忆"', 'accessibilityLabel="继承我的账号记忆（L1）"']) {
    assert.doesNotMatch(instructionsPage, new RegExp(label.replace(/[()（）]/g, "\\$&")));
    assert.ok(memoryPage.includes(label), `${label} on memory page`);
  }
  assert.match(instructionsPage, /<PersonaPresetRadioList value=\{personaPreset\}/);
  assert.match(instructionsPage, /saveSettings\("instructions"\)/);
  assert.match(memoryPage, /saveSettings\("memory"\)/);

  const l2 = settingsSource.indexOf('title="本 Bot 记忆（L2）"');
  const memoryRow = settingsSource.indexOf('title="记忆设置"');
  const skillsRow = settingsSource.indexOf('title="我的 Skills"');
  assert.ok(l2 > 0 && memoryRow > l2 && skillsRow > memoryRow, "memory settings row sits right after L1/L2");
  assert.match(
    settingsSource,
    /item\.state === "ready" && instructionsAvailable && agentProfileAvailable \? \(\s*<SheetRow title="记忆设置" note=\{memoryMenuNote\(settingsSummary\)\}/,
  );
});

test("each page submits only its own fields and never rewrites disabledSkillIds", () => {
  const persona = instructionsSavePayload({
    expectedRevision: 3, instructions: "先给结论", personaPreset: "concise", agentProfileAvailable: true,
  });
  assert.deepEqual(persona, { expectedRevision: 3, instructions: "先给结论", personaPreset: "concise" });
  const legacy = instructionsSavePayload({
    expectedRevision: 3, instructions: "先给结论", personaPreset: "concise", agentProfileAvailable: false,
  });
  assert.deepEqual(legacy, { expectedRevision: 3, instructions: "先给结论" });
  const memory = memorySavePayload({ expectedRevision: 4, memoryEnabled: false, inheritAccountMemory: true });
  assert.deepEqual(memory, { expectedRevision: 4, memoryEnabled: false, inheritAccountMemory: true });
  for (const payload of [persona, legacy, memory]) {
    assert.deepEqual(parseBotPersonalSettingsSetArgs(payload), payload, "accepted by the protocol parser");
    assert.equal(Object.hasOwn(payload, "disabledSkillIds"), false);
  }
  assert.doesNotMatch(settingsSource.replace(/\/\/.*$/gm, ""), /disabledSkillIds/, "only mentioned in comments");
  assert.match(settingsSource, /instructionsSavePayload\(\{ expectedRevision: instructionsRevision, instructions, personaPreset, agentProfileAvailable \}\)/);
  assert.match(settingsSource, /memorySavePayload\(\{ expectedRevision: instructionsRevision, memoryEnabled, inheritAccountMemory \}\)/);
});

const eligible = {
  canManagePersonal: true,
  personalState: "ready",
  connected: true,
  offlineReadOnly: false,
  personalSettingsCap: true,
  agentProfileCap: true,
  emptyTranscript: true,
  loadedPreset: "default",
};

test("first-chat persona row shows only for an eligible owner after reading the default preset", () => {
  assert.equal(shouldShowPersonaOnboarding(eligible), true);
  const blockers = {
    canManagePersonal: false,
    personalState: "failed",
    connected: false,
    offlineReadOnly: true,
    personalSettingsCap: false,
    agentProfileCap: false,
    emptyTranscript: false,
  };
  for (const [key, value] of Object.entries(blockers)) {
    assert.equal(shouldShowPersonaOnboarding({ ...eligible, [key]: value }), false, key);
  }
  assert.equal(shouldShowPersonaOnboarding({ ...eligible, loadedPreset: null }), false, "not before the read");
  assert.equal(shouldShowPersonaOnboarding({ ...eligible, loadedPreset: "expert" }), false, "preset already chosen");
  assert.deepEqual(PERSONA_ONBOARDING_OPTIONS.map(option => option.value), ["companion", "assistant", "expert", "concise"]);
});

test("chat screen gates the persona row on caps, ownership, and a per-connection read", () => {
  assert.match(chatSource, /personalSettingsCap: caps\.includes\(BOT_CAP_PERSONAL_SETTINGS\)/);
  assert.match(chatSource, /agentProfileCap: supportsAgentProfile/);
  assert.match(chatSource, /personalState: personalItem\?\.state/);
  assert.match(chatSource, /loadedPreset: personaKnown \? personaState\.preset : null/);
  assert.match(chatSource, /\{showPersonaOnboarding \? \(\s*<PersonaOnboardingRow/);
  assert.match(chatSource, /personaPreset: preset \}\)/);
  assert.match(chatSource, /onSettingsLoaded=\{settings =>/);
});

test("routine thread labels use titles, mark the current thread, and hide raw IDs", () => {
  const names = scheduleThreadNames([
    { threadId: "main:b:a", title: "", isMain: true },
    { threadId: "thread:b:a:1", title: "周报", isMain: false },
  ]);
  assert.equal(names.get("main:b:a"), "主话题");
  assert.deepEqual(scheduleThreadLabel("main:b:a", names, "main:b:a"), { label: "当前话题 · 主话题", current: true });
  assert.deepEqual(scheduleThreadLabel("thread:b:a:1", names, "main:b:a"), { label: "话题：周报", current: false });
  assert.deepEqual(scheduleThreadLabel("thread:b:a:gone", names, "main:b:a"), { label: "其他话题", current: false });
  assert.deepEqual(scheduleThreadLabel("thread:b:a:gone", new Map(), "thread:b:a:gone"), { label: "当前话题", current: true });

  assert.equal(shouldLabelScheduleThreads(false, [{ threadId: "x" }], names, "main:b:a"), false);
  assert.equal(shouldLabelScheduleThreads(true, [], names, "main:b:a"), true);
  assert.equal(shouldLabelScheduleThreads(true, [{ threadId: "m" }], new Map([["m", "主话题"]]), "m"), false);
  assert.equal(shouldLabelScheduleThreads(true, [{ threadId: "o" }], new Map([["m", "主话题"]]), "m"), true);

  assert.match(chatSource, /threadNames=\{scheduleThreadTitles\}/);
  assert.match(chatSource, /currentThreadId=\{active\?\.activeThreadId \?\? active\?\.context\?\.threadId \?\? null\}/);
});

// ----- Component renders through stubbed module hooks ------------------------------------

const sheetUrl = new URL("../src/ui/codex/BotSchedulesSheet.tsx", import.meta.url).href;
const radioUrl = new URL("../src/ui/codex/PersonaPresetRadioList.tsx", import.meta.url).href;
const rendered = new Set([sheetUrl, radioUrl]);
const stubs = {
  react: "export const useState = value => globalThis.__settingsUi.useState(value);",
  "react/jsx-runtime": "export const Fragment = 'Fragment'; export const jsx = (type, props) => ({ type, props }); export const jsxs = jsx;",
  "react-native": `export const View = "View", Text = "Text", Pressable = "Pressable", TextInput = "TextInput",
    ScrollView = "ScrollView", ActivityIndicator = "ActivityIndicator";
    export const StyleSheet = { create: styles => styles, hairlineWidth: 1 };`,
  "./Motion.tsx": 'export const RotatingChevron = "RotatingChevron";',
  "./Primitives.tsx": `export const text = (fontSize, style) => ({ fontSize, ...style });
    export const ActionButton = "ActionButton", Badge = "Badge", Card = "Card", Hint = "Hint", Pill = "Pill";`,
  "./Sheet.tsx": 'export const CodexSheet = "CodexSheet";',
  "./tokens.ts": "export const { metrics, colors } = globalThis.__settingsPalette; export const useCodexColors = () => colors, useCodexFonts = () => metrics.font;",
};
globalThis.__settingsPalette = { colors: codexColors("light"), metrics };
globalThis.__settingsUi = { useState: value => [value, () => {}] };
const prefix = "cetus-settings-ui-test:";
const hooks = registerHooks({
  resolve(specifier, context, next) {
    return rendered.has(context.parentURL) && Object.hasOwn(stubs, specifier)
      ? { url: prefix + specifier, shortCircuit: true } : next(specifier, context);
  },
  load(url, context, next) {
    if (url.startsWith(prefix)) return { format: "module", shortCircuit: true, source: stubs[url.slice(prefix.length)] };
    if (!rendered.has(url)) return next(url, context);
    return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), "utf8"), {
      compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, verbatimModuleSyntax: true },
    }).outputText };
  },
});
const { BotSchedulesSheet, BOT_SCHEDULE_UNATTENDED_HINT } = await import(sheetUrl);
const { PersonaPresetRadioList } = await import(radioUrl);
hooks.deregister();

const kids = node => [node?.props?.children].flat(Infinity).filter(child => child && typeof child === "object");
const all = node => [node, ...kids(node).flatMap(all)];
const strings = node => all(node).flatMap(item => [item?.props?.children].flat(Infinity).filter(child => typeof child === "string"));

const schedule = (scheduleId, threadId, extra = {}) => ({
  scheduleId, botId: "b", threadId, prompt: `prompt ${scheduleId}`, cron: "0 9 * * *", timezone: "Asia/Shanghai",
  status: "active", createdAt: 1, updatedAt: 1, ...extra,
});
const noop = async () => {};
const sheetProps = (extra = {}) => ({
  visible: true, bottomInset: 0, loading: false, error: null, canMutate: true,
  onClose() {}, onRefresh() {}, onCreate: noop, onPause: noop, onResume: noop, onDelete: noop, onToast() {},
  schedules: [schedule("s1", "main:b:a"), schedule("s2", "thread:b:a:1"), schedule("s3", "thread:b:a:archived")],
  ...extra,
});

test("routine sheet shows each routine's thread name and the unattended read-only hint", () => {
  const names = new Map([["main:b:a", "主话题"], ["thread:b:a:1", "周报"]]);
  const tree = BotSchedulesSheet(sheetProps({ supportsThreads: true, threadNames: names, currentThreadId: "main:b:a" }));
  const texts = strings(tree);
  assert.ok(texts.includes("当前话题 · 主话题"));
  assert.ok(texts.includes("话题：周报"));
  assert.ok(texts.includes("其他话题"));
  assert.ok(!texts.some(value => value.includes("thread:b:a")), "raw thread IDs never render");
  assert.ok(texts.includes(BOT_SCHEDULE_UNATTENDED_HINT));
  assert.equal(BOT_SCHEDULE_UNATTENDED_HINT, "定时例程在后台运行，只能读取信息，不会发送邮件、写入外部服务或操作电脑。");

  const single = strings(BotSchedulesSheet(sheetProps({ schedules: [schedule("s1", "main:b:a")] })));
  assert.ok(!single.some(value => value.includes("话题")), "nodes without threads keep the old card");
});

test("new routine form says results go to the current thread", () => {
  globalThis.__settingsUi = { useState: value => [value === false ? true : value, () => {}] };
  try {
    const tree = BotSchedulesSheet(sheetProps({ supportsThreads: true, threadNames: new Map(), currentThreadId: "main:b:a" }));
    assert.ok(strings(tree).includes(`结果会发到当前话题。${BOT_SCHEDULE_UNATTENDED_HINT}`));
  } finally {
    globalThis.__settingsUi = { useState: value => [value, () => {}] };
  }
});

test("persona radio list is single-line and only the selected option shows its description", () => {
  const tree = PersonaPresetRadioList({ value: "assistant", disabled: false, onChange() {} });
  const radios = all(tree).filter(node => node.props?.accessibilityRole === "radio");
  assert.equal(radios.length, 6);
  const selected = radios.filter(node => node.props.accessibilityState.selected);
  assert.deepEqual(selected.map(node => node.props.accessibilityLabel), ["高效助理"]);
  const texts = strings(tree);
  assert.ok(texts.includes("先给结论与下一步行动清单，聚焦推进事项与落地执行。"));
  assert.ok(!texts.includes("温和、直接、有条理，像可靠的个人助理一样交流。"), "unselected descriptions stay hidden");
  for (const radio of radios) assert.ok(radio.props.style({ pressed: false }).minHeight >= 44);
});
