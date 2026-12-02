import { StatusBar } from "expo-status-bar";
import { useEffect, useMemo, useState } from "react";
import { BackHandler, FlatList, Keyboard, Text, View } from "react-native";

import { buildChatRows } from "../chat/index.ts";
import { createChatDemo, DEMO_APPROVAL_TOOL, DEMO_FILE_MARKDOWN, DEMO_FILE_NAME, DEMO_PROMPT } from "../chat/demo.ts";
import { transcriptRows, type TranscriptRow } from "../chat/transcript.ts";
import type { ChatToolItem } from "../contracts/chat.ts";
import { useTheme } from "../theme/ThemeProvider.tsx";
import { ApprovalRequestCard } from "../ui/codex/ApprovalRequestCard.tsx";
import { ChatRow } from "../ui/codex/ChatRows.tsx";
import { CodexComposer, ComposerIconButton } from "../ui/codex/Composer.tsx";
import { DeliverablePreviewModal } from "../ui/codex/DeliverablePreview.tsx";
import { ChevronLeftIcon, RefreshIcon } from "../ui/codex/icons.tsx";
import { MarkdownBlock } from "../ui/codex/MarkdownBlock.tsx";
import { text } from "../ui/codex/Primitives.tsx";
import { CodexSheet } from "../ui/codex/Sheet.tsx";
import { ToolCallDetail } from "../ui/codex/ToolCallViews.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { KeyboardViewport } from "../ui/hooks/KeyboardViewport.tsx";
import { screenEdges, useScreenInsets } from "../ui/hooks/useScreenInsets.ts";

const REPLAY_DELAYS = { thinking: 1000, requesting: 1000, reporting: 550 };

type DemoSheet = { kind: "reasoning"; source: string } | { kind: "tool"; item: ChatToolItem } | { kind: "preview" };

export function ChatDemoScreen({ onBack }: { onBack: () => void }) {
  const [visit, setVisit] = useState(0);
  return <ChatDemoVisit key={visit} onBack={onBack} onRestart={() => {
    Keyboard.dismiss();
    setVisit(value => value + 1);
  }} />;
}

function ChatDemoVisit({ onBack, onRestart }: { onBack: () => void; onRestart: () => void }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const insets = useScreenInsets();
  const { resolvedScheme } = useTheme();
  const [demo] = useState(createChatDemo);
  const [{ chat, phase }, setSnapshot] = useState(demo.getSnapshot);
  const [draft, setDraft] = useState(DEMO_PROMPT);
  const [expandedTools, setExpandedTools] = useState<ReadonlySet<string>>(() => new Set());
  const [confirming, setConfirming] = useState(false);
  const [sheet, setSheet] = useState<DemoSheet | null>(null);
  const rows = useMemo(() => transcriptRows(buildChatRows(chat, [])), [chat]);
  const previewFile = useMemo(() => sheet?.kind === "preview"
    ? { name: DEMO_FILE_NAME, mode: "markdown" as const, bytes: new TextEncoder().encode(DEMO_FILE_MARKDOWN) }
    : null, [sheet]);

  useEffect(() => {
    if (phase === "idle" || phase === "approval") return;
    const timer = setTimeout(() => {
      demo.advance();
      setSnapshot(demo.getSnapshot());
    }, REPLAY_DELAYS[phase]);
    return () => clearTimeout(timer);
  }, [demo, phase]);

  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      if (Keyboard.isVisible()) Keyboard.dismiss();
      else onBack();
      return true;
    });
    return () => subscription.remove();
  }, [onBack]);

  function send() {
    if (!demo.send(draft)) return;
    Keyboard.dismiss();
    setDraft("");
    setSnapshot(demo.getSnapshot());
  }

  function toggleTools(items: readonly ChatToolItem[]) {
    setExpandedTools(current => {
      const next = new Set(current);
      const expanded = items.some(item => current.has(item.id));
      for (const item of items) {
        if (expanded) next.delete(item.id);
        else next.add(item.id);
      }
      return next;
    });
  }

  function openSheet(next: DemoSheet) {
    Keyboard.dismiss();
    setSheet(next);
  }

  const waiting = phase !== "idle";
  return <View style={{ flex: 1, backgroundColor: colors.bg, ...screenEdges(insets) }}>
    <StatusBar style={resolvedScheme === "dark" ? "light" : "dark"} />
    <View style={{ paddingHorizontal: metrics.space.sm, paddingVertical: metrics.space.xs, flexDirection: "row", alignItems: "center",
      gap: metrics.space.sm, backgroundColor: colors.bgHeader, borderBottomWidth: 1, borderBottomColor: colors.border }}>
      <ComposerIconButton label="返回登录" onPress={() => { Keyboard.dismiss(); onBack(); }}>
        <ChevronLeftIcon size={18} color={colors.text} />
      </ComposerIconButton>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text accessibilityRole="header" style={text(fonts.header, { color: colors.text, weight: "600" })}>离线演示</Text>
        <Text style={text(fonts.tiny, { color: colors.textSecondary })}>使用内置样例，所有操作仅在本机模拟</Text>
      </View>
      <ComposerIconButton label="重新演示" onPress={onRestart}>
        <RefreshIcon color={colors.textSecondary} />
      </ComposerIconButton>
    </View>
    <KeyboardViewport>
      <FlatList<TranscriptRow> inverted data={rows} extraData={expandedTools} keyExtractor={row => row.key} style={{ flex: 1 }}
        keyboardShouldPersistTaps="handled" maintainVisibleContentPosition={{ minIndexForVisible: 0, autoscrollToTopThreshold: 36 }}
        contentContainerStyle={{ paddingHorizontal: metrics.space.lg, paddingVertical: metrics.space.sm, gap: metrics.space.md }}
        ListHeaderComponent={phase === "approval" ? <ApprovalRequestCard toolName={DEMO_APPROVAL_TOOL} answerable
          displayReason="生成内置的示例巡检报告需要确认。" commandText={DEMO_FILE_NAME}
          confirming={confirming} onConfirmChange={setConfirming} onRespond={value => {
            demo.respond(value);
            setConfirming(false);
            setSnapshot(demo.getSnapshot());
          }} /> : undefined}
        renderItem={({ item }) => <ChatRow row={item} expandedTools={expandedTools} onToggleTools={toggleTools}
          onOpenTool={item => openSheet({ kind: "tool", item })}
          onOpenReasoning={source => openSheet({ kind: "reasoning", source })}
          onOpenDeliverable={(seq, index) => {
            const file = chat.items.find(item => item.kind === "deliverable" && item.seq === seq);
            if (file?.kind === "deliverable" && file.files.some(entry => entry.index === index && entry.name === DEMO_FILE_NAME)) {
              openSheet({ kind: "preview" });
            }
          }} />} />
      <CodexComposer value={draft} onChange={setDraft} onSend={send} inputLabel="演示消息" sendLabel="发送演示消息"
        voiceLabel="" voiceBusy={false} voiceDisabled={true} placeholder={phase === "approval" ? "等待演示审批…" : "输入演示消息…"}
        disabled={waiting} canSend={draft.trim().length > 0} sending={false} bottomInset={insets.bottom} />
    </KeyboardViewport>
    {(sheet?.kind === "reasoning" || sheet?.kind === "tool") && <CodexSheet visible onClose={() => setSheet(null)} bottomInset={insets.bottom}
      title={sheet.kind === "reasoning" ? "思考过程" : "工具详情"}>
      <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.sm }}>
        {sheet.kind === "reasoning" && <MarkdownBlock source={chat.streaming?.reasoningText ?? sheet.source} />}
        {sheet.kind === "tool" && <ToolCallDetail item={sheet.item} />}
      </View>
    </CodexSheet>}
    {sheet?.kind === "preview" && previewFile !== null && (
      <DeliverablePreviewModal visible title={DEMO_FILE_NAME} subtitle="Markdown · 示例文件" file={previewFile} onClose={() => setSheet(null)} />
    )}
  </View>;
}
