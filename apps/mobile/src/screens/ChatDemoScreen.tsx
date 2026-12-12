import { ChatReveal, useLiveEdge } from "../ui/codex/ChatEffects.tsx";
import { ActionButton } from "../ui/codex/Primitives.tsx";
import { useTheme } from "../theme/ThemeProvider.tsx";
import { useEffect, useMemo, useRef, useState } from "react";
import { BackHandler, FlatList, Keyboard, View } from "react-native";

import { buildChatRows } from "../chat/index.ts";
import { createChatDemo, DEMO_APPROVAL_TOOL, DEMO_FILE_MARKDOWN, DEMO_FILE_NAME, DEMO_PROMPT } from "../chat/demo.ts";
import { transcriptRows, type TranscriptRow } from "../chat/transcript.ts";
import type { ChatToolItem } from "../contracts/chat.ts";
import { ApprovalRequestCard } from "../ui/codex/ApprovalRequestCard.tsx";
import { messageRunEdges, transcriptRunRole } from "../chat/message-runs.ts";
import { ChatRow } from "../ui/codex/ChatRows.tsx";
import { CodexComposer, ComposerIconButton } from "../ui/codex/Composer.tsx";
import { DeliverablePreviewModal } from "../ui/codex/DeliverablePreview.tsx";
import { RefreshIcon } from "../ui/codex/icons.tsx";
import { MarkdownBlock } from "../ui/codex/MarkdownBlock.tsx";
import { CodexSheet } from "../ui/codex/Sheet.tsx";
import { ToolCallDetail } from "../ui/codex/ToolCallViews.tsx";
import { metrics, useCodexColors } from "../ui/codex/tokens.ts";
import { KeyboardViewport } from "../ui/hooks/KeyboardViewport.tsx";
import { screenEdges, useScreenInsets } from "../ui/hooks/useScreenInsets.ts";
import { TopBar, TopBarBackButton, TopBarTitle } from "../ui/codex/TopBar.tsx";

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
  const insets = useScreenInsets();
  const [demo] = useState(createChatDemo);
  const [{ chat, phase }, setSnapshot] = useState(demo.getSnapshot);
  const [draft, setDraft] = useState(DEMO_PROMPT);
  const [expandedTools, setExpandedTools] = useState<ReadonlySet<string>>(() => new Set());
  const [confirming, setConfirming] = useState(false);
  const [sheet, setSheet] = useState<DemoSheet | null>(null);
  const rows = useMemo(() => transcriptRows(buildChatRows(chat, [])), [chat]);
  const list = useRef<FlatList<TranscriptRow>>(null);
  const [away, setAway] = useState(false);
  const { reduceMotion } = useTheme();
  const latest = chat.items.at(-1)?.id;
  const edge = useLiveEdge({ scope: "demo", latest, ready: true, streaming: !!chat.streaming }, away, latest ?? "");
  const runRoles = useMemo(() => rows.map(transcriptRunRole), [rows]);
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
    <TopBar>
      <TopBarBackButton label="返回登录" onPress={() => { Keyboard.dismiss(); onBack(); }} />
      <TopBarTitle title="离线演示" subtitle="使用内置样例，所有操作仅在本机模拟" />
      <ComposerIconButton label="重新演示" onPress={onRestart}>
        <RefreshIcon color={colors.textSecondary} />
      </ComposerIconButton>
    </TopBar>
    <KeyboardViewport>
      <FlatList<TranscriptRow> ref={list} onScroll={({ nativeEvent }) => setAway(nativeEvent.contentOffset.y > 112)}
        scrollEventThrottle={64} inverted data={rows} extraData={expandedTools} keyExtractor={row => row.key} style={{ flex: 1 }}
        keyboardShouldPersistTaps="handled" maintainVisibleContentPosition={{ minIndexForVisible: 0, autoscrollToTopThreshold: 36 }}
        contentContainerStyle={{ paddingHorizontal: metrics.space.lg, paddingVertical: metrics.space.sm, gap: metrics.space.md }}
        ListHeaderComponent={phase === "approval" ? <ApprovalRequestCard toolName={DEMO_APPROVAL_TOOL} answerable
          displayReason="生成内置的示例巡检报告需要确认。" commandText={DEMO_FILE_NAME}
          confirming={confirming} onConfirmChange={setConfirming} onRespond={value => {
            demo.respond(value);
            setConfirming(false);
            setSnapshot(demo.getSnapshot());
          }} /> : undefined}
        renderItem={({ item, index }) => <ChatReveal enter={item.kind === "item" && edge.fresh === item.item.id}><ChatRow row={item} expandedTools={expandedTools} onToggleTools={toggleTools}
          runEdges={messageRunEdges(runRoles, index, true)}
          onOpenTool={item => openSheet({ kind: "tool", item })}
          onOpenReasoning={source => openSheet({ kind: "reasoning", source })}
          onOpenDeliverable={(seq, index) => {
            const file = chat.items.find(item => item.kind === "deliverable" && item.seq === seq);
            if (file?.kind === "deliverable" && file.files.some(entry => entry.index === index && entry.name === DEMO_FILE_NAME)) {
              openSheet({ kind: "preview" });
            }
          }} /></ChatReveal>} />
      {away && <ActionButton label={phase === "approval" ? "待审批 ↓" : "回到最新"} style={{ alignSelf: "center" }}
        onPress={() => list.current?.scrollToOffset({ offset: 0, animated: !reduceMotion })} />}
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
