import { useEffect, useRef, useState } from "react";
import { Alert, Pressable, Text, TextInput, View } from "react-native";
import {
  BOT_KNOWLEDGE_CONTENT_MAX, BOT_KNOWLEDGE_TITLE_MAX, isKnowledgeWritePath, isKnowledgeWriteText,
  type BotKnowledgeConfirmResponse, type BotKnowledgeStatusResponse,
} from "@dsh-mobile/protocol";
import type { BotKnowledgeSnapshot, KnowledgeReference } from "../store/bot-knowledge.ts";
import type { BotChatMessage, BotStore } from "../store/bot-store.ts";
import { ActionButton, Card, Hint, text } from "../ui/codex/Primitives.tsx";
import { CodexSheet, SheetRow } from "../ui/codex/Sheet.tsx";
import { CloseIcon, FolderIcon, SparkIcon } from "../ui/codex/icons.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";

export type ChatNote = Pick<KnowledgeReference, "spaceId" | "libraryId" | "ref">;
type ChatProps = { store: BotStore; knowledge: BotKnowledgeSnapshot; open: (note?: ChatNote) => void };
export type KnowledgeReview = { messageId: string; libraryId: string };

const outcome: Record<BotKnowledgeConfirmResponse["state"], string> = {
  cancelled: "已取消保存", written: "已写入", pushed: "已推送，Bot 索引尚未核实", indexed: "已推送，Bot 已更新索引",
  conflict: "版本冲突，请同步后重新预览", unknown: "保存结果未知，请查证原回执", pending: "正在处理，请稍后查证",
  failed: "保存失败，请检查目标状态",
};

export function KnowledgeChatBar({ store, knowledge, open, notify }: ChatProps & { notify: (value: string) => void }) {
  const colors = useCodexColors(), fonts = useCodexFonts();
  const note = knowledge.reference;
  const pending = store.knowledge.pendingReceipt();
  const label = note ? note.title || note.ref : "引用知识库";
  return <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm, paddingHorizontal: metrics.space.lg }}>
    <Pressable accessibilityRole="button" accessibilityLabel={label}
      style={{ flexShrink: 1, flexDirection: "row", alignItems: "center", gap: metrics.space.sm, minHeight: 40 }}
      onPress={() => open(note ?? undefined)}>
      <FolderIcon size={17} color={colors.textSecondary} />
      <Text numberOfLines={1} style={text(fonts.small, { color: colors.textSecondary, flexShrink: 1 })}>{label}</Text>
    </Pressable>
    {note && <Pressable accessibilityRole="button" accessibilityLabel="移除笔记引用" hitSlop={8}
      style={{ padding: metrics.space.sm }} onPress={() => store.knowledge.clearReference()}><CloseIcon /></Pressable>}
    {pending && <ActionButton label="核实保存结果" size="sm" disabled={!!knowledge.busy} onPress={() => {
      void store.knowledge.receipt(pending.previewId).then(result => {
        const current = store.knowledge.getSnapshot();
        if (current.connKey !== knowledge.connKey || current.threadId !== knowledge.threadId) return;
        if (current.pending?.previewId === pending.previewId && current.pending.checked) {
          Alert.alert("保存结果仍未知", "请先在目标库中核实内容。清除提醒后可手动发起新的保存，重复保存可能导致内容重复。", [
            { text: "保留提醒", style: "cancel" },
            { text: "我已核实，清除提醒", onPress: () => { void store.knowledge.acknowledgeReceipt(pending.previewId); } },
          ]);
        } else notify(result.ok ? outcome[result.value.state] : result.message);
      });
    }} />}
  </View>;
}

export function KnowledgeReply({ store, knowledge, message, latest, open, onSave }: ChatProps & {
  message: BotChatMessage; latest: boolean; onSave: (review: KnowledgeReview) => void;
}) {
  const [ignored, setIgnored] = useState(false);
  const colors = useCodexColors(), fonts = useCodexFonts();
  const route = store.knowledgeMessageRoute(message);
  if (!route || message.role !== "assistant") return null;
  const targets = store.knowledge.writable(route.spaceId);
  const cited = knowledge.sentReference?.requestId === route.requestId && knowledge.sentReference.spaceId === route.spaceId
    ? knowledge.sentReference : null;
  const target = cited ? targets.find(item => item.libraryId === cited.libraryId) : targets.find(item => item.suggest) ?? targets[0];
  const manual = target ?? targets[0];
  const change = knowledge.change?.messageId === message.messageId ? knowledge.change : null;
  const receipt = change?.receipt;
  const saved = receipt && (receipt.state === "indexed" || receipt.state === "written" || receipt.state === "pushed");
  const canRead = receipt?.state === "indexed" || !!receipt?.pageId;
  const save = (libraryId: string) => onSave({ messageId: message.messageId, libraryId });
  return <>
    {cited && <Pressable accessibilityRole="button" onPress={() => open(cited)} style={{ paddingVertical: metrics.space.sm }}>
      <Hint>已引用《{cited.title || cited.ref}》</Hint>
    </Pressable>}
    {receipt && receipt.state !== "cancelled" && <Card style={{ gap: metrics.space.sm }}>
      <Hint accessibilityLiveRegion="polite">{outcome[receipt.state]}{receipt.commit ? ` · ${receipt.commit.slice(0, 10)}` : ""}</Hint>
      {canRead && <ActionButton label="查看已保存的笔记" size="sm" onPress={() => open({ spaceId: route.spaceId,
        libraryId: change.preview.libraryId, ref: receipt.pageId ?? change.preview.ref })} />}
    </Card>}
    {!saved && !store.knowledge.pendingReceipt() && (latest && target?.suggest && !ignored && !receipt ? (
      <Card style={{ gap: metrics.space.sm, backgroundColor: colors.v2Soft }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
          <SparkIcon color={colors.replyActionInk} /><Hint style={{ color: colors.replyActionInk }}>{target.provider === "notion" ? "建议新建子页" : cited ? "建议更新笔记" : "建议保存笔记"}</Hint>
        </View>
        <Text numberOfLines={2} style={text(fonts.title, { weight: "600", color: colors.text })}>{cited?.title || target.label}</Text>
        <Hint>{cited ? `${target.label} · ${cited.ref}` : "可编辑本条回复，核对后再保存。"}</Hint>
        <View style={{ flexDirection: "row", gap: metrics.space.sm }}>
          <ActionButton label="忽略" style={{ flex: 1 }} onPress={() => setIgnored(true)} />
          <ActionButton label="预览变更" variant="primary" style={{ flex: 1 }} onPress={() => save(target.libraryId)} />
        </View>
      </Card>
    ) : manual && <ActionButton size="sm" label={receipt?.state === "conflict" ? "重新预览" : "保存到知识库"}
      style={{ alignSelf: "flex-start" }} onPress={() => save(manual.libraryId)} />)}
  </>;
}

const hostState = { current: "已同步", behind: "版本不同", dirty: "有本地改动", conflict: "版本冲突", offline: "离线", unknown: "状态未知" };

/** The edit form and the immutable server preview are separate steps. Only the second has an approve button. */
export function KnowledgeSaveSheet({ store, knowledge, message, review, onClose, bottomInset }: Omit<ChatProps, "open"> & {
  message: BotChatMessage; review: KnowledgeReview; onClose: () => void; bottomInset: number;
}) {
  const route = store.knowledgeMessageRoute(message);
  const spaceId = route?.spaceId ?? "";
  const colors = useCodexColors(), fonts = useCodexFonts();
  const [libraryId, setLibraryId] = useState(review.libraryId);
  const targets = store.knowledge.writable(spaceId);
  const target = targets.find(item => item.libraryId === libraryId);
  const notion = target?.provider === "notion";
  const roots = store.knowledge.library(spaceId, libraryId)?.roots ?? [];
  const cited = knowledge.sentReference;
  const note = cited && cited.requestId === route?.requestId && cited.spaceId === spaceId && cited.libraryId === libraryId ? cited : null;
  const [title, setTitle] = useState(note?.title || Array.from(message.text.trim().split(/[\r\n]/u)[0] ?? "").slice(0, 60).join(""));
  const [ref, setRef] = useState(note && (!notion || roots.some(root => root.rootId === note.ref)) ? note.ref : "");
  const [body, setBody] = useState(message.text);
  const [error, setError] = useState("");
  const [hosts, setHosts] = useState<BotKnowledgeStatusResponse["hosts"]>();
  const [hostId, setHostId] = useState<string>();
  const [previewId, setPreviewId] = useState<string>();
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const current = () => mounted.current && route && store.knowledgeMessageRoute(message) === route
    && knowledge.connKey === store.knowledge.getSnapshot().connKey;
  const preview = knowledge.change?.messageId === message.messageId && knowledge.change.preview.previewId === previewId
    ? knowledge.change.preview : null;
  const dsh = target?.mode === "dsh";
  useEffect(() => {
    if (!dsh) return;
    let live = true;
    setHosts(undefined);
    void store.knowledge.status(spaceId, libraryId).then(result => {
      if (!live) return;
      setHosts(result.ok ? result.value.hosts : []);
      if (!result.ok) setError(result.message);
    });
    return () => { live = false; };
  }, [dsh, store, libraryId, spaceId]);
  if (!route) return null;
  const host = hosts?.find(item => item.hostId === hostId && item.state === "current");
  const root = roots.find(item => item.rootId === ref);
  const busy = !!knowledge.busy;
  const pathOk = isKnowledgeWritePath(ref) && /\.md$/iu.test(ref) && (!target?.notesSubdir || ref.startsWith(`${target.notesSubdir}/`));
  const content = notion ? body : `\n\n${body}\n`;
  const noteTitle = notion ? title.trim() : (ref.split("/").at(-1) ?? "").replace(/\.md$/iu, "");
  const ready = !!target && noteTitle && body.trim() && isKnowledgeWriteText(content) && (notion ? !!root : pathOk) && (!dsh || !!host);
  const input = text(fonts.body, { color: colors.text, borderWidth: 1, borderColor: colors.border, borderRadius: metrics.radius.card, padding: metrics.space.md });
  const prepare = async () => {
    if (!ready || busy || !current()) return;
    setError("");
    const result = await store.knowledge.preview(message.messageId, spaceId, libraryId,
      { ref, title: noteTitle, text: content, ...(dsh && hostId && { hostId }) });
    if (!current()) return;
    if (result.ok) setPreviewId(result.value.previewId);
    else setError(result.message);
  };
  const decide = async (decision: "approve" | "cancel") => {
    if (busy || !current()) return;
    if (preview) {
      const result = await store.knowledge.confirm(preview.previewId, decision, { confirmed: decision === "approve" });
      if (!current()) return;
      if (!result.ok && decision === "approve" && !store.knowledge.pendingReceipt()) {
        setPreviewId(undefined);
        setError(result.message);
        return;
      }
    }
    onClose();
  };
  return <CodexSheet visible title={preview ? "预览变更" : "保存到知识库"} bottomInset={bottomInset} avoidKeyboard onClose={() => void decide("cancel")}>
    <View style={{ padding: metrics.space.lg, gap: metrics.space.md }}>
      {preview ? <>
        <Text style={text(fonts.title, { weight: "600", color: colors.text })}>{target?.label} · {preview.title}</Text>
        <Hint>{notion ? `Notion · 在「${root?.title || preview.ref}」下新建子页面` : `Obsidian · ${target?.branch ?? ""} · ${preview.ref}`}</Hint>
        <Hint>目标库 · {preview.libraryId}{notion ? ` · 根页 ${preview.ref}` : ""}</Hint>
        <Hint>执行端 · {preview.hostId ? `${host?.label ?? "DSH"} (${preview.hostId})` : "Bot 节点"}</Hint>
        <Hint>基准版本 · {preview.baseVersion}</Hint>
        <Card><Text selectable style={text(fonts.body, { color: colors.text })}>{preview.text}</Text></Card>
        <Hint>{notion ? "仅新建子页，原页面保持不变。" : "仅向上述文件追加这些内容。路径不存在时新建文件，版本变化后需重新确认。"}</Hint>
        <ActionButton variant="primary" label={notion ? "确认创建" : "确认并同步"} disabled={busy || !target || (dsh && !host)} onPress={() => void decide("approve")} />
      </> : <>
        {targets.map(item => <SheetRow key={item.libraryId} title={item.label} note={`${item.provider} · ${item.libraryId}`}
          selected={libraryId === item.libraryId} disabled={busy} onPress={() => {
            if (libraryId === item.libraryId) return;
            setLibraryId(item.libraryId); setRef(""); setHostId(undefined); setHosts(undefined); setError("");
          }} />)}
        {notion ? <>
          <Hint>在所选根页面下新建子页</Hint>
          {roots.map(item => <SheetRow key={item.rootId} title={item.title || "无标题"} note={item.rootId} selected={ref === item.rootId}
            disabled={busy} onPress={() => setRef(item.rootId)} />)}
        </> : <>
          <Hint>笔记路径 · 已有笔记将追加内容，新路径会创建文件</Hint>
          <TextInput accessibilityLabel="笔记路径" placeholder={`${target?.notesSubdir ? `${target.notesSubdir}/` : ""}笔记.md`}
            placeholderTextColor={colors.textTertiary} autoCapitalize="none" autoCorrect={false} value={ref} editable={!busy} onChangeText={setRef} style={input} />
          {!!ref && !pathOk && <Hint>请填写{target?.notesSubdir ? ` ${target.notesSubdir}/ 下` : ""}有效的 Markdown 文件路径。</Hint>}
        </>}
        {dsh && <>
          <Hint>{!hosts ? "正在核对授权电脑…" : hosts.length ? "选择一台已同步的电脑执行写入" : "暂无可用电脑，请检查授权和同步状态。"}</Hint>
          {hosts?.map(item => <SheetRow key={item.hostId} title={item.label} note={`${hostState[item.state]} · ${item.hostId}`}
            disabled={busy || item.state !== "current"} selected={hostId === item.hostId} onPress={() => setHostId(item.hostId)} />)}
        </>}
        {notion && <TextInput accessibilityLabel="子页面标题" placeholder="子页面标题" placeholderTextColor={colors.textTertiary} value={title} editable={!busy}
          maxLength={BOT_KNOWLEDGE_TITLE_MAX} onChangeText={setTitle} style={input} />}
        <TextInput accessibilityLabel="待保存正文" value={body} editable={!busy} onChangeText={setBody} multiline
          maxLength={BOT_KNOWLEDGE_CONTENT_MAX - (notion ? 0 : 3)} style={[input, { minHeight: 100, maxHeight: 240, textAlignVertical: "top" }]} />
        {!!body && !isKnowledgeWriteText(content) && <Hint>正文过长或包含不支持的字符，请调整后重试。</Hint>}
        <ActionButton variant="primary" label={busy ? "正在处理…" : "生成预览"} disabled={busy || !ready} onPress={() => void prepare()} />
      </>}
      {error && <Hint accessibilityLiveRegion="polite" style={{ color: colors.danger }}>{error}</Hint>}
      <ActionButton label="取消" disabled={busy} onPress={() => void decide("cancel")} />
    </View>
  </CodexSheet>;
}
