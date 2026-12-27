import assert from "node:assert/strict";
import test from "node:test";
import { BOT_PERSONAL_AVATAR_COLORS, BOT_PERSONAL_AVATAR_SHAPES } from "@dsh-mobile/protocol";

import { classifyAttachmentIcon, classifyFileIcon, classifyToolKind } from "../src/ui/codex/file-icon-kind.ts";
import { botScrubTranscript, buildBotTranscriptRows } from "../src/ui/codex/bot-transcript.ts";
import {
  activeTurnIndexFromVisibleRows,
  extractTurnAnchors,
  scrubberTickMetrics,
  stripMarkdownForPreview,
} from "../src/ui/codex/turn-scrubber-model.ts";
import {
  AVATAR_PRESETS,
  botAvatarPreset,
  DEFAULT_ASSISTANT_NAME,
  isValidAvatarDataUri,
  MAX_AVATAR_DATA_URI_CHARS,
  normalizeAssistantName,
  normalizeAvatarPreset,
  resolveAssistantDisplayName,
} from "../src/theme/appearance-identity.ts";
import {
  areAllGroupsExpanded,
  buildWorkspaceGroups,
  flattenWorkspaceTree,
} from "../src/ui/codex/home-workspace-tree.ts";

test("classifyFileIcon classifies DSH deliverables and diff paths across POSIX and Windows paths", () => {
  assert.deepEqual(classifyFileIcon("GTA6_兼容层_优化建议_v2_2026-11-26.md"), { kind: "markdown", badge: "MD" });
  assert.deepEqual(classifyFileIcon("tools/ui-preview/out/chat-activity-composer-preview.html"), { kind: "html", badge: "HTML" });
  assert.deepEqual(classifyFileIcon("D:\\Game\\GTA6\\GTA6 launch\\Bench-Sample.ps1"), { kind: "code", badge: "</>" });
  assert.deepEqual(classifyFileIcon("D:/Game/GTA6/Tune-6-ka1qux-records.cmd"), { kind: "code", badge: "</>" });
  assert.deepEqual(classifyFileIcon("apps/mobile/src/ui/codex/ChatRows.tsx"), { kind: "code", badge: "</>" });
  assert.deepEqual(classifyFileIcon("report.xlsx"), { kind: "sheet", badge: "XLSX" });
  assert.deepEqual(classifyFileIcon("manual.PDF"), { kind: "pdf", badge: "PDF" });
  assert.deepEqual(classifyFileIcon("screenshot.webp"), { kind: "image", badge: "IMG" });
  assert.deepEqual(classifyFileIcon("crashes.log"), { kind: "log", badge: "" });
  assert.deepEqual(classifyFileIcon("bundle.tar.gz"), { kind: "archive", badge: "TAR.GZ" });
  assert.deepEqual(classifyFileIcon("Makefile"), { kind: "file", badge: "" });
  assert.deepEqual(classifyFileIcon(".gitignore"), { kind: "file", badge: "" });
  assert.deepEqual(classifyFileIcon("README", "md"), { kind: "markdown", badge: "MD" });
  assert.deepEqual(classifyFileIcon("spec.docx"), { kind: "doc", badge: "DOCX" });
  assert.deepEqual(classifyFileIcon("deck.pptx"), { kind: "ppt", badge: "PPTX" });
  assert.deepEqual(classifyFileIcon("voice.m4a"), { kind: "audio", badge: "AUD" });
  assert.deepEqual(classifyFileIcon("demo.mp4"), { kind: "video", badge: "VID" });
});

test("classifyAttachmentIcon falls back from extension to MIME type and explicit kind", () => {
  assert.deepEqual(classifyAttachmentIcon({ name: "report.pdf" }), { kind: "pdf", badge: "PDF", label: "PDF" });
  assert.deepEqual(classifyAttachmentIcon({ name: "crashes.log" }), { kind: "log", badge: "LOG", label: "日志" });
  assert.deepEqual(classifyAttachmentIcon({ name: "notes.txt" }), { kind: "log", badge: "TXT", label: "文本" });
  assert.deepEqual(classifyAttachmentIcon({ name: "blob", mimeType: "image/webp" }), { kind: "image", badge: "IMG", label: "图片" });
  assert.deepEqual(classifyAttachmentIcon({ name: "download", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }), { kind: "doc", badge: "DOCX", label: "文档" });
  assert.deepEqual(classifyAttachmentIcon({ name: "slides", mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation" }), { kind: "ppt", badge: "PPTX", label: "演示文稿" });
  assert.deepEqual(classifyAttachmentIcon({ name: "sheet", mimeType: "text/csv; charset=utf-8" }), { kind: "sheet", badge: "CSV", label: "表格" });
  assert.deepEqual(classifyAttachmentIcon({ name: "payload", mimeType: "application/json" }), { kind: "code", badge: "</>", label: "代码" });
  assert.deepEqual(classifyAttachmentIcon({ name: "clip", mimeType: "audio/mpeg" }), { kind: "audio", badge: "AUD", label: "音频" });
  assert.deepEqual(classifyAttachmentIcon({ name: "screen", mimeType: "video/mp4" }), { kind: "video", badge: "VID", label: "视频" });
  assert.deepEqual(classifyAttachmentIcon({ name: "bundle", mimeType: "application/zip" }), { kind: "archive", badge: "ZIP", label: "压缩包" });
  assert.deepEqual(classifyAttachmentIcon({ name: "mystery", kind: "image" }), { kind: "image", badge: "IMG", label: "图片" });
  assert.deepEqual(classifyAttachmentIcon({ name: "mystery", kind: "file" }), { kind: "file", badge: "", label: "文件" });
});

test("classifyToolKind groups tool names by semantic category", () => {
  assert.equal(classifyToolKind("bash"), "terminal");
  assert.equal(classifyToolKind("run_command"), "terminal");
  assert.equal(classifyToolKind("ripgrep_search"), "search");
  assert.equal(classifyToolKind("glob"), "search");
  assert.equal(classifyToolKind("web_fetch"), "web");
  assert.equal(classifyToolKind("invoke_subagent"), "agent");
  assert.equal(classifyToolKind("read_file"), "file");
  assert.equal(classifyToolKind("apply_patch"), "file");
  assert.equal(classifyToolKind("present"), "file");
  assert.equal(classifyToolKind("custom_plugin_op"), "tool");
  assert.equal(classifyToolKind(undefined), "tool");
});

test("stripMarkdownForPreview flattens links, formatting, and code blocks cleanly", () => {
  const input = [
    "### 1. 结论",
    "请看 [更新后的交互预览](tools/ui-preview/out/preview.html) 和 **核心修改**：",
    "- 第一步 `pnpm test:app`",
    "```ts",
    "const x = 1;",
    "```",
  ].join("\n");
  const stripped = stripMarkdownForPreview(input);
  assert.equal(stripped, "1. 结论 请看 更新后的交互预览 和 核心修改： 第一步 pnpm test:app const x = 1;");
});

test("extractTurnAnchors builds chronological anchors from inverted TranscriptRow[]", () => {
  // Inverted order: index 0 is newest, last index is oldest.
  const rows = [
    { kind: "streaming", key: "streaming", text: "正在**分析**最新输出", reasoningText: "" },
    { kind: "item", key: "u3", item: { kind: "user", id: "u3", seq: 6, time: 3000, text: "第三轮问题" } },
    { kind: "item", key: "a2", item: { kind: "assistant", id: "a2", seq: 5, time: 2100, text: "这是第二轮的[答复](https://example.com)" } },
    { kind: "item", key: "u2", item: { kind: "user", id: "u2", seq: 4, time: 2000, text: "", attachments: [{ kind: "image", name: "crash.png" }] } },
    { kind: "item", key: "a1", item: { kind: "assistant", id: "a1", seq: 3, time: 1100, text: "第一轮回复正文" } },
    { kind: "tool-group", key: "tg1", items: [] },
    { kind: "item", key: "u1", item: { kind: "user", id: "u1", seq: 1, time: 1000, text: "第一轮提问" } },
    { kind: "date", key: "d1", label: "2026年11月26日" },
  ];

  const anchors = extractTurnAnchors(rows);
  assert.equal(anchors.length, 3);
  assert.deepEqual(
    anchors.map((a) => ({
      turnNumber: a.turnNumber,
      rowKey: a.rowKey,
      rowIndex: a.rowIndex,
      userText: a.userText,
      assistantPreview: a.assistantPreview,
      time: a.time,
    })),
    [
      { turnNumber: 1, rowKey: "u1", rowIndex: 6, userText: "第一轮提问", assistantPreview: "第一轮回复正文", time: 1000 },
      { turnNumber: 2, rowKey: "u2", rowIndex: 3, userText: "[附件] crash.png", assistantPreview: "这是第二轮的答复", time: 2000 },
      { turnNumber: 3, rowKey: "u3", rowIndex: 1, userText: "第三轮问题", assistantPreview: "正在分析最新输出", time: 3000 },
    ],
  );
  assert.deepEqual(extractTurnAnchors([]), []);
});

test("bot transcript opens on the newest row and scrubber anchors stay chronological", () => {
  const messages = [
    { messageId: "u1", role: "user", text: "第一轮提问", createdAt: 1000 },
    { messageId: "a1", role: "assistant", text: "第一轮的**答复**", createdAt: 1100 },
    { messageId: "u2", role: "user", text: "第二轮提问", createdAt: 2000 },
    { messageId: "a2", role: "assistant", text: "第二轮答复", createdAt: 2100 },
    { messageId: "u3", role: "user", text: "", createdAt: 3000 },
  ];
  const rows = buildBotTranscriptRows({
    messageIds: messages.map(message => message.messageId),
    confirmationIds: ["confirm-b", "confirm-a"],
    streaming: true,
    reconnecting: false,
    showRecovery: false,
    showTailHistory: false,
  });
  assert.equal(rows[0]?.key, "confirm:confirm-a");
  assert.equal(rows.at(-1)?.key, "u1");
  assert.ok(rows.findIndex(row => row.key === "u3") < rows.findIndex(row => row.key === "u1"));

  const anchors = extractTurnAnchors(botScrubTranscript(rows, messages, "正在**补充**"));
  assert.deepEqual(anchors.map(anchor => ({
    turnNumber: anchor.turnNumber,
    rowKey: anchor.rowKey,
    userText: anchor.userText,
    assistantPreview: anchor.assistantPreview,
  })), [
    { turnNumber: 1, rowKey: "u1", userText: "第一轮提问", assistantPreview: "第一轮的答复" },
    { turnNumber: 2, rowKey: "u2", userText: "第二轮提问", assistantPreview: "第二轮答复" },
    { turnNumber: 3, rowKey: "u3", userText: "[附件]", assistantPreview: "正在补充" },
  ]);
  assert.equal(anchors[2]?.rowIndex, rows.findIndex(row => row.key === "u3"));
});

test("activeTurnIndexFromVisibleRows resolves visible and long-reply owning turns", () => {
  const anchors = [
    { turnNumber: 1, rowKey: "u1", rowIndex: 10, userText: "1", assistantPreview: "", time: 1 },
    { turnNumber: 2, rowKey: "u2", rowIndex: 6, userText: "2", assistantPreview: "", time: 2 },
    { turnNumber: 3, rowKey: "u3", rowIndex: 2, userText: "3", assistantPreview: "", time: 3 },
  ];
  assert.equal(activeTurnIndexFromVisibleRows([], [0]), -1);
  assert.equal(activeTurnIndexFromVisibleRows(anchors, []), 2);
  // Visible anchor directly in view (prefer earliest visible turn at top of viewport)
  assert.equal(activeTurnIndexFromVisibleRows(anchors, [7, 6, 5, 2]), 1);
  // Long assistant reply filling viewport (rows 4, 3 belong to turn 2 at rowIndex 6)
  assert.equal(activeTurnIndexFromVisibleRows(anchors, [4, 3]), 1);
  // Latest rows at bottom (row 1, 0 belong to turn 3 at rowIndex 2)
  assert.equal(activeTurnIndexFromVisibleRows(anchors, [1, 0]), 2);
  // Scrolled past oldest turn header (row 12) clamps to oldest turn 0
  assert.equal(activeTurnIndexFromVisibleRows(anchors, [12, 11]), 0);
});

test("scrubberTickMetrics produces smooth fish-eye tick geometry around activeIndex", () => {
  assert.deepEqual(scrubberTickMetrics(4, 4), { width: 18, opacity: 1, active: true });
  assert.deepEqual(scrubberTickMetrics(3, 4), { width: 12, opacity: 0.65, active: false });
  assert.deepEqual(scrubberTickMetrics(6, 4), { width: 8, opacity: 0.42, active: false });
  assert.deepEqual(scrubberTickMetrics(0, 4), { width: 5, opacity: 0.25, active: false });
});

test("appearance identity helpers sanitize assistant names and avatar data URIs", () => {
  assert.equal(normalizeAssistantName(null), "");
  assert.equal(normalizeAssistantName("   "), "");
  assert.equal(normalizeAssistantName("  Cetus\u0007   Helper \n Pro  "), "Cetus Helper Pro");
  assert.equal([...normalizeAssistantName("鲸".repeat(40))].length, 32);

  assert.equal(resolveAssistantDisplayName(""), DEFAULT_ASSISTANT_NAME);
  assert.equal(resolveAssistantDisplayName("  小鲸助手 "), "小鲸助手");

  assert.equal(isValidAvatarDataUri("data:image/jpeg;base64,AAAA=="), true);
  assert.equal(isValidAvatarDataUri("data:image/png;base64,iVBORw0KGgo="), true);
  assert.equal(isValidAvatarDataUri("data:image/webp;base64,UklGRg=="), true);
  assert.equal(isValidAvatarDataUri("https://example.com/avatar.png"), false);
  assert.equal(isValidAvatarDataUri("file:///data/user/0/avatar.jpg"), false);
  assert.equal(isValidAvatarDataUri("data:image/svg+xml;base64,PHN2Zz4="), false);
  assert.equal(isValidAvatarDataUri("data:image/jpeg;base64," + "A".repeat(MAX_AVATAR_DATA_URI_CHARS)), false);
});

test("Bot avatars and assistant settings resolve the same presets and support saved identities", () => {
  assert.deepEqual(AVATAR_PRESETS.map(preset => [preset.id, preset.avatar]), [
    ["whale", "whale:blue"],
    ["gpt", "wave:teal"],
    ["claude", "star:amber"],
    ["qwen", "spark:blue"],
    ["glm", "leaf:slate"],
    ["kimi", "moon:violet"],
    ["bun", "bun:rose"],
    ["relay", "relay:teal"],
    ["penguin", "penguin:slate"],
    ["nailoong", "nailoong:amber"],
    ["gemini", "gemini:violet"],
    ["grok", "grok:rose"],
    ["kit-t", "kit-t:teal"],
  ]);
  for (const shape of BOT_PERSONAL_AVATAR_SHAPES) {
    const preset = AVATAR_PRESETS.find(item => item.avatar.startsWith(`${shape}:`));
    assert.ok(preset);
    assert.equal(normalizeAvatarPreset(preset.id, false), preset.id);
    for (const color of BOT_PERSONAL_AVATAR_COLORS) {
      assert.equal(botAvatarPreset(`${shape}:${color}`), preset.id);
    }
  }
  assert.equal(botAvatarPreset(null), null);
  assert.equal(botAvatarPreset("wave:gold"), null);
  for (const legacy of ["spark", "code", "bubble", "monogram", "unknown"]) {
    assert.equal(normalizeAvatarPreset(legacy, true), "whale");
  }
  assert.equal(normalizeAvatarPreset("custom", false), "whale");
  assert.equal(normalizeAvatarPreset("custom", true), "custom");
});

test("buildWorkspaceGroups and flattenWorkspaceTree organize pinned, workspace, and unassigned hierarchy", () => {
  const workspaces = [
    { workspaceId: "ws-default", title: "default-workspace", sessionCount: 2 },
    { workspaceId: "ws-empty", title: "empty-workspace", sessionCount: 0 },
    { workspaceId: "ws-mobile", title: "dsh-mobile", sessionCount: 2 },
  ];
  const sessions = [
    { sessionId: "s-pin", title: "置顶排查", workspaceId: "ws-mobile", pinned: true, updatedAt: "2026-11-27T01:00:00Z" },
    { sessionId: "s-run", title: "重建树状列表", workspaceId: "ws-mobile", running: true, updatedAt: "2026-11-27T02:00:00Z" },
    { sessionId: "s-1", title: "GTA6 调度", workspaceId: "ws-default", updatedAt: "2026-11-27T01:30:00Z" },
    { sessionId: "s-2", title: "D 盘清理", workspaceId: "ws-default", updatedAt: "2026-11-27T01:10:00Z" },
    { sessionId: "s-extra", title: "未知工作区会话", workspaceId: "ws-extra", updatedAt: "2026-11-27T00:50:00Z" },
    { sessionId: "s-none", title: "游离会话", updatedAt: "2026-11-27T00:40:00Z" },
  ];
  const pendingSessionIds = new Set(["s-2"]);

  const groups = buildWorkspaceGroups({ sessions, workspaces, pendingSessionIds });
  assert.deepEqual(
    groups.map(g => ({ id: g.id, kind: g.kind, workspaceId: g.workspaceId, count: g.sessionCount, pending: g.pendingCount, running: g.runningCount })),
    [
      { id: "__pinned__", kind: "pinned", workspaceId: null, count: 1, pending: 0, running: 0 },
      { id: "ws:ws-default", kind: "workspace", workspaceId: "ws-default", count: 2, pending: 1, running: 0 },
      { id: "ws:ws-mobile", kind: "workspace", workspaceId: "ws-mobile", count: 1, pending: 0, running: 1 },
      { id: "ws:ws-extra", kind: "workspace", workspaceId: "ws-extra", count: 1, pending: 0, running: 0 },
      { id: "__unassigned__", kind: "unassigned", workspaceId: null, count: 1, pending: 0, running: 0 },
    ],
  );

  // Default expand: pinned + live (pending/running) groups expanded; passive groups collapsed when total > 3
  const defaultFlat = flattenWorkspaceTree(groups);
  assert.deepEqual(
    defaultFlat.map(item => item.kind === "group" ? `G:${item.group.id}:${item.expanded}` : `S:${item.session.sessionId}:${item.isFirst}:${item.isLast}`),
    [
      "G:__pinned__:true",
      "S:s-pin:true:true",
      "G:ws:ws-default:true",
      "S:s-1:true:false",
      "S:s-2:false:true",
      "G:ws:ws-mobile:true",
      "S:s-run:true:true",
      "G:ws:ws-extra:false",
      "G:__unassigned__:false",
    ],
  );
  assert.equal(areAllGroupsExpanded(groups), false);

  // Explicit overrides + expand all / collapse all behavior
  const allOpen = { "__pinned__": true, "ws:ws-default": true, "ws:ws-mobile": true, "ws:ws-extra": true, "__unassigned__": true };
  assert.equal(areAllGroupsExpanded(groups, allOpen), true);
  assert.equal(flattenWorkspaceTree(groups, { ...allOpen, "ws:ws-default": false }).some(item => item.kind === "session" && item.session.sessionId === "s-1"), false);

  // Cached collapse-by-default keeps pinned + active expanded and leaves passive workspace groups collapsed
  const cachedFlat = flattenWorkspaceTree(groups, {}, { collapseWorkspacesByDefault: true });
  assert.equal(cachedFlat.find(item => item.kind === "group" && item.group.id === "ws:ws-extra")?.expanded, false);
  assert.equal(cachedFlat.find(item => item.kind === "group" && item.group.id === "__pinned__")?.expanded, true);
});
