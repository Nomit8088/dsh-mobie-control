/**
 * P7 chat surfaces: the composer space chip, the space picker sheet, the cross-space transfer composer and the
 * transfer confirmation card. Rendered only when the connection negotiated spaces; all logic is in
 * `BotStore.spaces` / `BotStore.knowledge`.
 */
import { useEffect, useState, useSyncExternalStore } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import type { BotStore, BotChatMessage } from "../../store/bot-store.ts";
import { composerSpaceChip, spaceDisplayName, spacePickerOptions, transferCardView, transferSourceMessages } from "./bot-space-view.ts";
import { ActionButton, Card, Hint, text } from "./Primitives.tsx";
import { CodexSheet, SheetRow } from "./Sheet.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export function BotSpaceComposerChip({ store, threadId, disabled, onPress }: {
  store: BotStore; threadId: string | null; disabled?: boolean; onPress: () => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const spaces = useSyncExternalStore(store.spaces.subscribe, store.spaces.getSnapshot);
  const chip = composerSpaceChip(spaces, threadId);
  if (!chip.visible) return null;
  const ink = chip.tone === "warn" ? colors.warn : chip.tone === "online" ? colors.online : chip.tone === "muted" ? colors.textTertiary : colors.textSecondary;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={chip.accessibilityLabel} disabled={disabled} onPress={onPress}
      style={({ pressed }) => ({ alignSelf: "flex-start", minHeight: 32, justifyContent: "center", paddingHorizontal: metrics.space.md,
        borderRadius: metrics.radius.chip, borderWidth: 1, borderColor: colors.border,
        backgroundColor: pressed ? colors.bgRow : colors.bgElevated, opacity: disabled ? 0.55 : 1 })}>
      <Text numberOfLines={1} style={text(fonts.micro, { color: ink, weight: "600" })}>{chip.label}</Text>
    </Pressable>
  );
}

export function BotSpacePickerSheet({ visible, store, threadId, bottomInset, onClose, onManage, onTransfer }: {
  visible: boolean; store: BotStore; threadId: string | null; bottomInset: number; onClose: () => void;
  onManage: () => void; onTransfer?: (() => void) | undefined;
}) {
  const spaces = useSyncExternalStore(store.spaces.subscribe, store.spaces.getSnapshot);
  useEffect(() => { if (visible && !spaces.loaded && !spaces.loading) void store.spaces.list(); }, [spaces.loaded, spaces.loading, store, visible]);
  if (!threadId) return null;
  const bindable = store.spaces.bindable(threadId);
  const options = spacePickerOptions(spaces, threadId, bindable);
  const hasChoice = spaces.selection?.threadId === threadId;
  return (
    <CodexSheet visible={visible} title="选择空间" subtitle={bindable ? "新话题：发送第一条消息后归入所选空间" : "仅对下一条消息生效，不改变本话题空间"}
      bottomInset={bottomInset} onClose={onClose}>
      {options.map(option => (
        <SheetRow key={option.spaceId} title={option.title} note={option.note} selected={option.selected}
          onPress={() => { store.spaces.choose(option.spaceId); onClose(); }} />
      ))}
      {hasChoice ? <SheetRow title="不指定" note="按本话题原空间发送" onPress={() => { store.spaces.choose(null); onClose(); }} /> : null}
      {onTransfer ? <SheetRow title="转移内容到其他空间…" note="预览确切文本后由你确认" onPress={() => { onClose(); onTransfer(); }} /> : null}
      <SheetRow title="管理空间、记忆与知识库" onPress={() => { onClose(); onManage(); }} />
    </CodexSheet>
  );
}

export function BotSpaceTransferSheet({ visible, store, messages, bottomInset, onClose, onToast }: {
  visible: boolean; store: BotStore; messages: readonly BotChatMessage[]; bottomInset: number; onClose: () => void;
  onToast: (message: string, tone?: "info" | "success" | "warn" | "error") => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const spaces = useSyncExternalStore(store.spaces.subscribe, store.spaces.getSnapshot);
  const knowledge = useSyncExternalStore(store.knowledge.subscribe, store.knowledge.getSnapshot);
  const [messageId, setMessageId] = useState<string | null>(null);
  const [excerpt, setExcerpt] = useState("");
  const [toSpaceId, setToSpaceId] = useState<string | null>(null);
  const [libraryId, setLibraryId] = useState<string | null>(null);
  const [rootRef, setRootRef] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (visible && toSpaceId && knowledge.supported) void store.knowledge.list(toSpaceId); }, [knowledge.supported, store, toSpaceId, visible]);
  const sources = transferSourceMessages(messages);
  const libraries = toSpaceId ? store.knowledge.libraries(toSpaceId)?.items.filter(item => item.provider === "notion" && (item.roots?.length ?? 0) > 0) ?? [] : [];
  const roots = libraries.find(item => item.libraryId === libraryId)?.roots ?? [];
  const source = sources.find(message => message.messageId === messageId);
  const ready = Boolean(source && toSpaceId && libraryId && rootRef && !busy);
  const submit = () => {
    if (!source || !toSpaceId || !libraryId || !rootRef) return;
    const fragment = excerpt.trim();
    if (fragment && !source.text.includes(fragment)) {
      onToast("片段必须是原消息中的一段原文。", "warn");
      return;
    }
    setBusy(true);
    void store.spaces.prepareTransfer({
      sourceRefs: [fragment ? { messageId: source.messageId, excerpt: fragment } : { messageId: source.messageId }],
      toSpaceId,
      targetRef: { libraryId, rootRef },
      ...(title.trim() ? { title: title.trim() } : {}),
    }).then(res => {
      setBusy(false);
      if (res.ok) onClose();
      else onToast(res.message, "error");
    });
  };
  const input = text(fonts.body, { color: colors.text, borderWidth: 1, borderColor: colors.border, borderRadius: metrics.radius.card, padding: metrics.space.sm });
  return (
    <CodexSheet visible={visible} title="转移到其他空间" subtitle="只发送你确认的确切文本" bottomInset={bottomInset} avoidKeyboard onClose={onClose}>
      <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.sm }}>
        <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>来源消息</Text>
        {sources.length === 0 ? <Hint>本话题还没有可转移的消息。</Hint> : null}
        {sources.map(message => (
          <Pressable key={message.messageId} accessibilityRole="radio" accessibilityState={{ selected: message.messageId === messageId }}
            onPress={() => setMessageId(message.messageId)}
            style={{ padding: metrics.space.sm, borderRadius: metrics.radius.card, borderWidth: 1,
              borderColor: message.messageId === messageId ? colors.text : colors.border }}>
            <Text numberOfLines={2} style={text(fonts.small, { color: colors.text })}>{message.text}</Text>
          </Pressable>
        ))}
        <TextInput accessibilityLabel="只转移其中的片段（可选）" placeholder="只转移其中的片段（可选，需为原文）" placeholderTextColor={colors.textTertiary}
          value={excerpt} onChangeText={setExcerpt} multiline maxLength={4096} style={input} />
        <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>目标空间</Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.xs }}>
          {spaces.items.map(item => (
            <ActionButton key={item.spaceId} size="sm" label={spaceDisplayName(item)} variant={item.spaceId === toSpaceId ? "primary" : "secondary"}
              onPress={() => { setToSpaceId(item.spaceId); setLibraryId(null); setRootRef(null); }} />
          ))}
        </View>
        {toSpaceId ? (
          libraries.length === 0 ? <Hint>目标空间没有已选根页的 Notion 知识库。</Hint> : (
            <>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.xs }}>
                {libraries.map(item => (
                  <ActionButton key={item.libraryId} size="sm" label={item.libraryId} variant={item.libraryId === libraryId ? "primary" : "secondary"}
                    onPress={() => { setLibraryId(item.libraryId); setRootRef(null); }} />
                ))}
              </View>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.xs }}>
                {roots.map(root => (
                  <ActionButton key={root.rootId} size="sm" label={root.title || root.rootId} variant={root.rootId === rootRef ? "primary" : "secondary"}
                    onPress={() => setRootRef(root.rootId)} />
                ))}
              </View>
            </>
          )
        ) : null}
        <TextInput accessibilityLabel="页面标题（可选）" placeholder="页面标题（可选）" placeholderTextColor={colors.textTertiary}
          value={title} onChangeText={setTitle} maxLength={120} style={input} />
        <ActionButton label={busy ? "正在生成预览…" : "生成预览"} variant="primary" disabled={!ready} onPress={submit} />
      </View>
    </CodexSheet>
  );
}

export function BotSpaceTransferCard({ store, onPrepareAgain, onToast }: {
  store: BotStore; onPrepareAgain: () => void; onToast: (message: string, tone?: "info" | "success" | "warn" | "error") => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const spaces = useSyncExternalStore(store.spaces.subscribe, store.spaces.getSnapshot);
  const [now, setNow] = useState(() => Date.now());
  const card = spaces.transfer;
  useEffect(() => {
    if (!card || card.state !== "pending") return;
    const delay = Math.max(0, card.expiresAt - Date.now()) + 50;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(delay, 60_000));
    return () => clearTimeout(timer);
  }, [card, now]);
  if (!card) return null;
  const view = transferCardView(card, spaces.items, now);
  const decide = (decision: "approve" | "reject" | "cancel") => {
    void store.spaces.confirmTransfer(card.transferId, decision, decision === "approve" ? { confirmed: true } : undefined).then(res => {
      if (!res.ok) onToast(res.message, "warn");
    });
  };
  return (
    <Card style={{ gap: metrics.space.xs, borderColor: colors.warn }}>
      <Text accessibilityRole="header" style={text(fonts.small, { color: colors.text, weight: "700" })}>{view.title}</Text>
      <Text style={text(fonts.micro, { color: colors.textSecondary })}>{view.route}</Text>
      <Text style={text(fonts.micro, { color: colors.textSecondary })}>{view.target}</Text>
      <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>{view.heading}</Text>
      <Text selectable style={text(fonts.small, { color: colors.text })}>{view.text}</Text>
      <Text style={text(fonts.micro, { color: colors.textTertiary })}>{`${view.size} · ${view.expires}`}</Text>
      {view.status ? <Text accessibilityLiveRegion="polite" style={text(fonts.micro, { color: colors.warn })}>{view.status}</Text> : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.xs }}>
        {view.canDecide ? <>
          <ActionButton size="sm" variant="primary" label="确认转移" onPress={() => decide("approve")} />
          <ActionButton size="sm" label="拒绝" onPress={() => decide("reject")} />
          <ActionButton size="sm" label="取消" onPress={() => decide("cancel")} />
        </> : null}
        {view.canPrepareAgain ? <ActionButton size="sm" label="重新生成预览" onPress={() => { store.spaces.clearTransfer(); onPrepareAgain(); }} /> : null}
        {!view.canDecide && !card.busy ? <ActionButton size="sm" label="关闭" onPress={() => store.spaces.clearTransfer()} /> : null}
      </View>
    </Card>
  );
}
