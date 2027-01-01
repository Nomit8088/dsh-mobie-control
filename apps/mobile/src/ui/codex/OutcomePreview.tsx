import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Alert, FlatList, Image, Modal, Pressable, ScrollView, Text, TextInput, View, useWindowDimensions, type GestureResponderEvent } from "react-native";
import type { PluginClipboard } from "../../contracts/plugin-interactions.ts";
import { askOutcome, canReviseOutcome, currentOutcome, outcomeLabel, outcomePair, outcomeRows, resolveOutcomeTarget, selectOutcome, type OpenedOutcome, type OutcomeMode,
  type OutcomeRequest, type OutcomeSelection } from "../../chat/dispatch-outcome.ts";
import { encodeBase64, resourceMime } from "../../preview/model.ts";
import { shareOutcome } from "../../preview/share-outcome.ts";
import type { BotStore } from "../../store/bot-store.ts";
import type { PlatformBusinessStore } from "../../store/platform-business.ts";
import { screenEdges, useScreenInsets } from "../hooks/useScreenInsets.ts";
import { useModalOrientation } from "../hooks/useScreenOrientation.ts";
import { BotAvatar } from "./BotAvatar.tsx";
import { DeliverablePreview } from "./DeliverablePreview.tsx";
import { OutcomeDraftContext, OutcomeLink } from "./DispatchOutcome.tsx";
import { FileTypeBadge } from "./FileTypeBadge.tsx";
import { ChevronDownIcon, CloseIcon, CopyIcon, DownloadIcon, ListIcon, MinusIcon, MoreIcon, PlusIcon } from "./icons.tsx";
import { ActionButton, text } from "./Primitives.tsx";
import { CodexSheet, SheetRow } from "./Sheet.tsx";
import { useCodexColors, useCodexFonts } from "./tokens.ts";

const horizontal = { flexDirection: "row", alignItems: "center", gap: 4 } as const;
const icon = { alignItems: "center", justifyContent: "center", minWidth: 44, minHeight: 44 } as const;
const uri = (opened: OpenedOutcome) => `data:${resourceMime(opened.file.name)};base64,${encodeBase64(opened.file.bytes)}`;

function SelectableRows({ data, selected, onSelect }: { data: NonNullable<ReturnType<typeof outcomeRows>>;
  selected?: OutcomeSelection | undefined; onSelect(value: string): void }) {
  const c = useCodexColors(), f = useCodexFonts();
  const [filter, setFilter] = useState("");
  const [wrap, setWrap] = useState(false);
  const visible = useMemo(() => data.table ? data.rows.filter(row => !row.index || row.label.toLowerCase().includes(filter.toLowerCase().trim())) : data.rows,
    [data, filter]);
  const widths = useMemo(() => {
    const values: number[] = [];
    for (const row of data.rows) row.cells.forEach((cell, index) => {
      values[index] = Math.max(values[index] ?? 80, Math.min(260, cell.length * f.small + 20));
    });
    return values;
  }, [data, f.small]);
  const table = <FlatList data={visible} keyExtractor={row => String(row.index)} stickyHeaderIndices={data.table ? [0] : undefined}
    keyboardShouldPersistTaps="handled" renderItem={({ item }) => {
      const value = `${item.index + 1} 行 · ${item.label}`;
      const picked = selected?.text === value.slice(0, 500);
      const added = !data.table && item.label.startsWith("+");
      const removed = !data.table && item.label.startsWith("-");
      const ink = picked ? c.replyActionInk : added ? c.v2Green : removed ? c.danger : c.text;
      return <Pressable accessibilityRole="button" accessibilityLabel={value} accessibilityState={{ selected: picked }}
        onPress={() => onSelect(picked ? "" : value)} style={{ flexDirection: "row", alignItems: "center", minHeight: data.table ? 45 : 36,
          backgroundColor: picked ? c.v2Tint : added ? c.v2Mint : removed ? c.dangerSoft : data.table && !item.index ? c.bgRow : c.bg,
          borderBottomWidth: data.table ? 1 : 0, borderBottomColor: c.hairline }}>
        {!data.table && <Text style={text(f.tiny, { width: 44, color: c.textSecondary, textAlign: "right" })}>{item.index + 1}</Text>}
        {item.cells.map((value, i) => <Text key={i} style={text(data.table ? f.small : f.tiny, { mono: !data.table,
          ...(data.table ? { width: widths[i] } : wrap ? { flex: 1 } : {}), padding: 8, color: ink, weight: data.table && !item.index ? "600" : "400" })}>{value}</Text>)}
      </Pressable>;
    }} />;
  return <View style={{ flex: 1, gap: 6 }}>
    {data.table ? <TextInput accessibilityLabel="搜索表格" value={filter} placeholder="搜索表格" placeholderTextColor={c.textTertiary}
      style={text(f.small, { backgroundColor: c.bgRow, borderRadius: 14, padding: 10, color: c.text })}
      onChangeText={value => { setFilter(value); onSelect(""); }} /> :
      <ActionButton label={wrap ? "单行显示" : "自动换行"} size="sm" onPress={() => setWrap(!wrap)} />}
    {wrap ? table : <ScrollView horizontal style={{ flex: 1, borderWidth: 1, borderRadius: 12, borderColor: c.border }}
      contentContainerStyle={{ flexGrow: 1 }} keyboardShouldPersistTaps="handled">{table}</ScrollView>}
    {data.table && <Text style={text(f.tiny, { color: c.textSecondary })}>{Math.max(0, visible.length - 1)} 行 · 选择一行可继续提问</Text>}
  </View>;
}

function Comparison({ before, after, solo, mode, change }: {
  before: string | null; after: string | null; solo: string; mode: OutcomeMode; change(mode: OutcomeMode): void;
}) {
  const c = useCodexColors(), f = useCodexFonts();
  const [zoom, setZoom] = useState(1);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [ratio, setRatio] = useState(1);
  const [split, setSplit] = useState(.5);
  const fitHeight = mode === "pair" ? (viewport.height - 30 - f.tiny * 1.5) * ratio * 2 + 8 : (viewport.height - 20) * ratio;
  const w = Math.max(1, Math.min(viewport.width - 20, fitHeight) * zoom);
  const both = !!before && !!after;
  // Use the full image as a fixed touch target. The divider itself moves under the finger.
  const move = (e: GestureResponderEvent) => setSplit(Math.max(0, Math.min(1, e.nativeEvent.locationX / w)));
  const image = (src: string, size: number, label: string) => <Image accessibilityLabel={label} source={{ uri: src }} resizeMode="contain"
    style={{ width: size, height: size / ratio, borderRadius: 8 }} onLoad={e => {
      const { width, height } = e.nativeEvent.source;
      if (width && height && src === solo) setRatio(width / height);
    }} />;
  return <View style={{ flex: 1 }}>
    <View style={[horizontal, { flexWrap: "wrap", justifyContent: "space-between", paddingHorizontal: 6 }]}>
      <View style={horizontal}>
        {([ ["solo", "单图"], ["pair", "并排"], ["slide", "滑动对比"] ] as const).map(([id, label]) =>
          <Pressable accessibilityRole="button" key={id} accessibilityState={{ selected: mode === id }}
            onPress={() => { change(id); setZoom(1); }}
            style={{ minHeight: 36, paddingHorizontal: 6, justifyContent: "center", borderRadius: 12,
              backgroundColor: mode === id ? c.v2Tint : "transparent" }}>
            <Text style={text(f.tiny, { color: mode === id ? c.replyActionInk : c.text })}>{label}</Text>
          </Pressable>)}
      </View>
      <View style={horizontal}>
        <Pressable accessibilityRole="button" accessibilityLabel="缩小" hitSlop={8} onPress={() => setZoom(Math.max(.5, zoom - .25))}><MinusIcon size={16} /></Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="恢复原始比例" style={icon} onPress={() => setZoom(1)}>
          <Text style={text(f.tiny, { color: c.text })}>{zoom * 100}%</Text>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="放大" hitSlop={8} onPress={() => setZoom(Math.min(3, zoom + .25))}><PlusIcon size={16} /></Pressable>
      </View>
    </View>
    <ScrollView style={{ flex: 1, backgroundColor: c.bgRow, borderRadius: 12 }} onLayout={e => setViewport(e.nativeEvent.layout)}>
      <ScrollView horizontal scrollEnabled={mode !== "slide" || zoom > 1}
        contentContainerStyle={{ flexGrow: 1, minHeight: viewport.height, padding: 10, alignItems: "center", justifyContent: "center" }}>
        {both && mode === "pair" ? <View style={[horizontal, { gap: 8 }]}>
          {[before, after].map((src, i) => <View key={i} style={{ gap: 7, alignItems: "center" }}>
            <Text style={text(f.tiny, { color: c.textSecondary })}>{i ? "修改后" : "修改前"}</Text>
            {image(src, Math.max(1, (w - 8) / 2), i ? "修改后" : "修改前")}
          </View>)}
        </View> : both && mode === "slide" ? <View pointerEvents="box-only" accessible accessibilityRole="adjustable"
          onStartShouldSetResponder={e => zoom <= 1 || Math.abs(e.nativeEvent.locationX - w * split) < 24}
          onResponderGrant={move} onResponderMove={move} onResponderRelease={move} onResponderTerminationRequest={() => false}
          accessibilityLabel="拖动对比修改前后效果" accessibilityValue={{ min: 0, max: 100, now: Math.round(split * 100) }}
          accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
          onAccessibilityAction={e => setSplit(Math.max(0, Math.min(1, split + (e.nativeEvent.actionName === "increment" ? .1 : -.1))))}>
          {image(after, w, "修改后")}
          <View style={{ position: "absolute", top: 0, left: 0, width: w * split, overflow: "hidden" }}>{image(before, w, "修改前")}</View>
          <View style={{ position: "absolute", top: 0, bottom: 0, left: w * split, width: 2, backgroundColor: c.bg, justifyContent: "center" }}>
            <Text style={text(18, { color: c.text, backgroundColor: c.bg, borderRadius: 18, width: 36, lineHeight: 36, textAlign: "center", marginLeft: -17 })}>‹ ›</Text>
          </View>
        </View> : image(solo, w, "效果图")}
      </ScrollView>
    </ScrollView>
  </View>;
}

export function OutcomePreview({ store, business, request, opened, clipboard, current, onClose, onSave }: {
  store: BotStore; business: PlatformBusinessStore; request: OutcomeRequest; opened: OpenedOutcome;
  clipboard?: PluginClipboard | undefined; current(): boolean; onClose(): void; onSave(): void;
}) {
  const c = useCodexColors(), f = useCodexFonts(), insets = useScreenInsets();
  const { width, height } = useWindowDimensions();
  const compact = height < 500;
  const orientation = useModalOrientation(true);
  const draft = useContext(OutcomeDraftContext);
  const [sheet, setSheet] = useState<"files" | "ask" | "more" | null>(null);
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [selection, setSelection] = useState<OutcomeSelection>();
  const pending = useRef<AbortController | null>(null);
  const { file, source, entry } = opened;
  const rows = useMemo(() => outcomeRows(file), [file]);
  const { entries } = request;
  const [mode, setMode] = useState<OutcomeMode>(request.companion ? request.mode : "solo");
  const companion = mode === "solo" ? undefined : request.companion;
  const active = store.getSnapshot().active;
  const bot = active?.displayName || "Bot";
  const live = () => current() && business.getSnapshot().fileBytes === file && currentOutcome(store.privateDispatch, entry) &&
    (!companion || companion.current() && currentOutcome(store.privateDispatch, companion.entry));
  const pair = outcomePair(entries, entry);
  const solo = useMemo(() => pair && file.mode === "image" ? uri(opened) : null, [file, opened, !!pair]);
  const other = useMemo(() => request.companion && request.companion.file.mode === "image" ? uri(request.companion) : null, [request]);
  const first = pair?.[0] === entry;
  const before = first ? solo : other, after = first ? other : solo;
  useLayoutEffect(() => () => { pending.current?.abort(); }, []);
  const attempted = useRef(false);
  useEffect(() => {
    if (!pair || request.companion || !live() || attempted.current || request.mode === "solo") return;
    attempted.current = true;
    request.open(pair[first ? 1 : 0], request.mode, opened);
  }, [request, opened]);

  const closeSheet = () => { setSheet(null); setNotice(""); };
  const verify = async (version: OpenedOutcome["source"]) => {
    try {
      const item = version === source ? entry : companion?.source === version ? companion.entry : undefined;
      if (!item) throw new Error("文件版本已变化");
      const target = await resolveOutcomeTarget(store.privateDispatch, item, version, live);
      if (!target.current()) throw new Error("任务已变化");
      await business.verifyFileVersion(version);
    }
    catch (error) {
      if (live() && pending.current && !pending.current.signal.aborted) {
        pending.current.abort();
        request.invalidate();
        onClose();
        Alert.alert("无法核实文件版本或访问权限", "请返回原任务重新打开文件。");
      }
      throw error;
    }
  };
  const action = async (run: (signal: AbortSignal) => Promise<void>) => {
    if (pending.current || !live()) return;
    const operation = pending.current = new AbortController();
    setBusy(true);
    setNotice("");
    try {
      await verify(source);
      if (!operation.signal.aborted && live()) await run(operation.signal);
    } catch (error) {
      if (!operation.signal.aborted && live()) setNotice(error instanceof Error ? error.message : "无法核实原文件");
    } finally {
      pending.current = null;
      if (!operation.signal.aborted) setBusy(false);
    }
  };
  const save = () => { if (!pending.current && live()) onSave(); };
  const revise = () => void action(async () => {
    if (!draft?.current?.(entry, source)) throw new Error("请先核对原话题和草稿");
    request.dismiss(); onClose();
  });
  const submit = (value: string) => void action(async signal => {
    const item = { ...opened, current: live };
    const files = selection || !companion ? [item] : first ? [item, companion] : [companion, item];
    await askOutcome(store, files, value, selection, verify, signal);
    if (!signal.aborted && current()) { request.dismiss(); onClose(); }
  });
  const pill = { ...icon, borderWidth: 1, borderColor: c.border, borderRadius: 18, paddingHorizontal: 10 };
  const button = { ...icon, flex: 1, flexDirection: "row", borderRadius: 22, gap: 6 } as const;
  const message = notice && <Text accessibilityLiveRegion="polite" style={text(f.small, { color: c.textSecondary, paddingHorizontal: 12 })}>{notice}</Text>;
  return <Modal visible statusBarTranslucent onRequestClose={onClose}>
    <View style={{ flex: 1, backgroundColor: c.bg, ...screenEdges(insets), paddingBottom: insets.bottom }}>
      <View style={[horizontal, { minHeight: compact ? 46 : 56, paddingHorizontal: 8, borderBottomWidth: 1, borderBottomColor: c.border }]}>
        <Pressable accessibilityRole="button" accessibilityLabel="关闭预览" onPress={onClose} style={icon}><CloseIcon size={19} color={c.text} /></Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel={`切换文件，${file.name}`} onPress={() => setSheet("files")} style={{ flex: 1, minWidth: 0 }}>
          <View style={horizontal}><Text numberOfLines={1} style={text(width <= 360 ? f.body : f.header, { flexShrink: 1, color: c.text, weight: "600" })}>{file.name}</Text><ChevronDownIcon size={14} /></View>
          <Text numberOfLines={1} style={text(f.micro, { color: c.textSecondary })}>{entry.task.hostName} · 版本 {source.key.slice(0, 8)}</Text>
        </Pressable>
        {orientation.supported && <Pressable accessibilityRole="button" onPress={orientation.toggleLandscape} style={pill}>
          <Text style={text(f.small, { color: c.text, weight: "600" })}>{orientation.isLandscape ? "竖屏" : "横屏"}</Text>
        </Pressable>}
        <Pressable accessibilityRole="button" accessibilityLabel="保存原文件到手机" disabled={busy} onPress={save} style={[pill, { backgroundColor: c.bgPill, borderColor: c.borderStrong }]}>
          <DownloadIcon size={20} color={c.text} />
        </Pressable>
      </View>
      <View style={{ flex: 1, marginHorizontal: 12, marginVertical: compact ? 2 : 8 }}>
        {solo && pair ? <Comparison before={before} after={after} solo={solo} mode={mode} change={next => {
          if (busy || !live()) return;
          if (next !== "solo" && !request.companion) request.open(pair[first ? 1 : 0], next, opened);
          else setMode(next);
        }} /> : rows ? <SelectableRows data={rows} selected={selection} onSelect={value => {
          if (live()) setSelection(selectOutcome(source, value));
        }} /> : <DeliverablePreview file={file} fill
          onSelect={value => {
            if (!live()) return;
            const next = selectOutcome(source, value);
            if (next) { setSelection(next); setSheet("ask"); }
            else setNotice("未能读取选段，请重新选择");
          }}
          loadResources={business.getSnapshot().caps.includes("file/resource") ? async paths => live() ? business.readPreviewResources(paths) : {} : undefined} />}
      </View>
      {selection && <View style={[horizontal, { backgroundColor: c.v2Tint, paddingLeft: 12 }]}>
        <Text numberOfLines={1} style={text(f.tiny, { color: c.replyActionInk, flex: 1 })}>选段　{selection.text}</Text>
        <Pressable style={icon} accessibilityLabel="取消选段" accessibilityRole="button" onPress={() => setSelection(undefined)}><CloseIcon size={15} /></Pressable>
      </View>}
      {!sheet && message}
      <View style={{ borderTopColor: c.hairline, borderTopWidth: 1 }}>
        <ScrollView horizontal contentContainerStyle={{ flexGrow: 1, paddingTop: compact ? 3 : 6, justifyContent: "center", gap: 4, paddingHorizontal: 6 }}>
          {entries.map(item => <Pressable key={`${item.task.attemptId}:${item.ref}`} accessibilityRole="button" accessibilityLabel={item.name}
            accessibilityState={{ selected: item === entry }} disabled={busy} onPress={() => { if (live() && item !== entry) request.open(item); }}
            style={{ width: compact ? 104 : Math.min(84, Math.max(52, (width - 32) / entries.length)), minHeight: 44, padding: 6,
              flexDirection: compact ? "row" : "column", justifyContent: "center", alignItems: "center", gap: 4, borderRadius: 12,
              backgroundColor: item === entry ? c.v2Tint : "transparent" }}>
            {pair?.includes(item) && (item === entry ? solo : other) ? <Image source={{ uri: (item === entry ? solo : other)! }}
              style={{ width: compact ? 24 : 34, height: compact ? 22 : 30, borderRadius: 7 }} /> : <FileTypeBadge name={item.name} size={compact ? 22 : 30} />}
            <Text numberOfLines={1} style={text(f.micro, { color: item === entry ? c.replyActionInk : c.text, flexShrink: 1 })}>
              {pair?.[0] === item ? "修改前" : pair?.[1] === item ? "修改后" : item.name.replace(/\.[^.]+$/u, "")}
            </Text>
          </Pressable>)}
        </ScrollView>
      </View>
      <View style={[horizontal, { paddingHorizontal: width <= 360 ? 8 : 14, paddingVertical: compact ? 4 : 10, gap: 8 }]}>
        <Pressable accessibilityRole="button" disabled={busy} onPress={() => setSheet("ask")} style={[button, { backgroundColor: c.v2Action }]}>
          <BotAvatar name={bot} size={24} />
          <Text numberOfLines={1} style={text(f.small, { color: c.v2ActionInk, weight: "600", flexShrink: 1 })}>{selection ? "选段提问" : `问${bot}`}</Text>
        </Pressable>
        <Pressable accessibilityRole="button" disabled={busy} onPress={() => void action(async () => shareOutcome(file, live))} style={[button, { backgroundColor: c.bgPill }]}>
          <Text style={text(f.small, { color: c.text, weight: "600" })}>分享</Text>
        </Pressable>
        <Pressable accessibilityLabel="更多操作" accessibilityRole="button" disabled={busy} style={icon} onPress={() => setSheet("more")}><MoreIcon /></Pressable>
      </View>
      {sheet && <CodexSheet visible avoidKeyboard={sheet === "ask"} bottomInset={insets.bottom} onClose={closeSheet}
        title={sheet === "ask" ? `问${bot}` : sheet === "more" ? "更多操作" : entry.task.title}>
        <View style={{ padding: 16, gap: 8 }}>
          {sheet === "files" ? <>
            {entries.map(item => <OutcomeLink key={`${item.task.attemptId}:${item.ref}`} entry={item} version={request.versions.get(item)} onPress={() => {
              closeSheet(); if (live() && !busy && item !== entry) request.open(item);
            }} />)}
          </> : sheet === "more" ? <>
            {selection && clipboard && <SheetRow icon={<CopyIcon />} title="复制选段" disabled={busy} onPress={() => void action(async () => {
              if (selection.key === source.key) await clipboard.copy(selection.text, Date.now() + 2500);
              closeSheet();
            })} />}
            <SheetRow icon={<DownloadIcon />} title="保存原文件到手机" disabled={busy} onPress={save} />
            {!request.historical && canReviseOutcome(store.privateDispatch, entry) && <SheetRow title="继续修改" disabled={busy} onPress={revise} />}
            <SheetRow title="查看原任务" onPress={() => { if (live()) { request.task(); onClose(); } }} />
          </> : <>
            <Text selectable style={text(f.small, { color: c.text, backgroundColor: c.bgRow, padding: 14, borderRadius: 16 })}>
              {outcomeLabel(entry, source)}{selection ? ` · 选段\n${selection.text}` : companion ? `\n${outcomeLabel(companion.entry, companion.source)}` : ""}
            </Text>
            <Text style={text(f.tiny, { color: c.textSecondary })}>{selection ? "仅引用选中的内容" : `发送后，${bot}将核对该版本的可读内容。`}</Text>
            {(selection ? ["解释一下这部分", "这部分需要改进吗？"] : companion ? ["对比两版效果", "还有哪些布局问题？"] : ["总结这份文件", "列出需要关注的问题"]).map(label =>
              <SheetRow key={label} title={label} disabled={busy} onPress={() => submit(label)} />)}
            <View style={horizontal}>
              <TextInput accessibilityLabel={`向${bot}提问`} placeholder="关于这份文件提问…" placeholderTextColor={c.textTertiary} value={question} onChangeText={setQuestion}
                editable={!busy} returnKeyType="send" onSubmitEditing={() => { if (question.trim()) submit(question); }}
                style={text(f.body, { color: c.text, backgroundColor: c.bgRow, borderRadius: 14, padding: 10, flex: 1 })} />
              <ActionButton label="发送" variant="primary" disabled={busy || !question.trim()} onPress={() => submit(question)} />
            </View>
          </>}
          {sheet !== "ask" && <SheetRow icon={<ListIcon />} title="查看全部成果" onPress={() => { if (live()) { request.list(); onClose(); } }} />}
          {message}
        </View>
      </CodexSheet>}
    </View>
  </Modal>;
}
