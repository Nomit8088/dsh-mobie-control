import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { AppState, Image, Pressable, ScrollView, Text, View, useWindowDimensions } from "react-native";
import { encodeBase64, resourceMime } from "../../preview/model.ts";
import type { DispatchPlan, DispatchWireTask } from "@dsh-mobile/protocol";
import { canReviseOutcome, currentOutcome, outcomeEntries, outcomeHistory, outcomeLabel, outcomePair, outcomeRevision, restoreOutcomeHistory, type OutcomeFile, type OutcomeRequest,
  type OutcomeVersion } from "../../chat/dispatch-outcome.ts";
import type { PrivateDrafts } from "../../chat/private-draft.ts";
import { useAppStoreApi } from "../../store/AppStoreProvider.tsx";
import type { PrivateDispatchController } from "../../store/private-dispatch.ts";
import { useScreenInsets } from "../hooks/useScreenInsets.ts";
import { ChevronRightIcon, ClockIcon, SuccessIcon } from "./icons.tsx";
import { FileTypeBadge } from "./FileTypeBadge.tsx";
import { ActionButton, text } from "./Primitives.tsx";
import { CodexSheet, SheetRow } from "./Sheet.tsx";
import { useCodexColors, useCodexFonts } from "./tokens.ts";

export type OutcomeDraft = (entry: OutcomeFile, version: OutcomeVersion) => boolean;
export const OutcomeDraftContext = createContext<MutableRefObject<OutcomeDraft | null> | null>(null);

// Bind only the currently mounted composer. A preview cannot write to another topic's draft.
export function useOutcomeDraft(drafts: PrivateDrafts, scope: string | null) {
  const ref = useContext(OutcomeDraftContext);
  const store = useAppStoreApi();
  useLayoutEffect(() => {
    if (!ref || !scope) return;
    const fill: OutcomeDraft = (entry, version) => {
      const { botStore, platformBusiness } = store.getState().deps;
      if (!botStore || !platformBusiness || !drafts.live(scope) || drafts.current().sending || drafts.current().workAsk || drafts.current().quotes.some(q => q.outcome)
        || !canReviseOutcome(botStore.privateDispatch, entry)) return false;
      const result = drafts.quote(scope, { kind: "assistant", messageId: `outcome:${version.key}`,
        outcome: outcomeRevision(botStore.privateDispatch, entry, version, source => platformBusiness.verifyFileVersion(source)),
        text: `${outcomeLabel(entry, version)} · 原任务 ${entry.task.attemptId}` });
      if (result !== "added") return false;
      if (!drafts.current().text) drafts.edit(scope, "继续修改，");
      return true;
    };
    ref.current = fill;
    return () => { if (ref.current === fill) ref.current = null; };
  }, [drafts, ref, scope, store]);
}

export function OutcomeLink({ entry, onPress, version }: { entry: OutcomeFile; onPress(): void; version?: Pick<OutcomeVersion, "key"> | undefined }) {
  const c = useCodexColors(), f = useCodexFonts();
  return <Pressable accessibilityRole="button" accessibilityLabel={`查看 ${entry.name}，${entry.task.hostName}`} onPress={onPress}
    style={{ minHeight: 50, paddingVertical: 10, borderBottomColor: c.hairline, borderBottomWidth: 1,
      flexDirection: "row", gap: 8, alignItems: "center" }}>
    <FileTypeBadge name={entry.name} size={36} />
    <Text numberOfLines={2} style={text(f.small, { color: c.text, flex: 1 })}>{entry.name}</Text>
    <Text numberOfLines={1} style={text(f.tiny, { color: c.textSecondary, maxWidth: "36%" })}>
      {version ? `版本 ${version.key.slice(0, 8)}` : entry.task.hostName}
    </Text>
    <ChevronRightIcon size={14} color={c.textSecondary} />
  </Pressable>;
}

export function DispatchOutcome({ tasks, controller, onTask, onChat, plan }: {
  tasks: readonly DispatchWireTask[]; controller: PrivateDispatchController; onTask(): void; plan?: DispatchPlan | undefined;
  onChat?: (() => void) | undefined;
}) {
  const colors = useCodexColors(), fonts = useCodexFonts(), insets = useScreenInsets();
  const { width } = useWindowDimensions();
  const [list, setList] = useState(false);
  const [history, setHistory] = useState(false);
  const [, redraw] = useState(0);
  const active = useRef(false);
  const opening = useRef(0);
  const draft = useContext(OutcomeDraftContext);
  // Parent rows can rebuild the group array on each streaming update. Keep proof only for the same immutable tasks.
  const collection = useRef<{ tasks: readonly DispatchWireTask[]; plan: DispatchPlan | undefined; entries: OutcomeFile[];
    versions: Map<OutcomeFile, OutcomeVersion>; checked: Set<OutcomeFile>; thumbs: Map<OutcomeFile, string> } | null>(null);
  if (!collection.current || plan?.revision !== collection.current.plan?.revision || collection.current.tasks.length !== tasks.length ||
      tasks.some((task, i) => task !== collection.current!.tasks[i])) {
    collection.current = { tasks, plan, entries: outcomeEntries(tasks, plan), versions: new Map(), checked: new Set(), thumbs: new Map() };
  }
  const group = collection.current;
  const { entries, versions, checked, thumbs } = group;
  const pair = useMemo(() => outcomePair(entries), [entries]);
  useLayoutEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  useLayoutEffect(() => {
    if (!thumbs.size && !checked.size) return;
    const sub = AppState.addEventListener("change", state => {
      if (state === "active") return;
      thumbs.clear(); checked.clear(); redraw(n => n + 1);
    });
    return () => sub.remove();
  }, [group, thumbs.size, checked.size]);
  const current = () => active.current && group === collection.current && entries.every(entry => currentOutcome(controller, entry));
  useEffect(() => {
    if (!entries[0] || !current()) return;
    let live = true;
    void restoreOutcomeHistory(controller, entries[0].task).then(changed => {
      if (live && current() && (changed || list)) redraw(n => n + 1);
    }).catch(() => {});
    return () => { live = false; };
  }, [group, list, controller]);
  if (!entries.length) return null;
  const title = tasks[0]!.title || tasks[0]!.workspaceName;
  const primary = entries.find(entry => /\.(?:html?|pdf|md)$/iu.test(entry.name)) ?? entries[0]!;
  const previous = list ? outcomeHistory(controller, primary.task) : [];
  const verified = entries.every(entry => checked.has(entry));
  const dismiss = () => { opening.current++; setHistory(false); setList(false); };
  const task = () => { if (current()) { dismiss(); onTask(); } };
  const open = (entry: OutcomeFile, mode: OutcomeRequest["mode"] = "solo", companion?: OutcomeRequest["companion"], revise = false) => {
    const prior = previous.find(row => row.entry === entry);
    if (!current() || !currentOutcome(controller, entry) || (!entries.includes(entry) && !prior) || (companion && !companion.current())) return;
    const ticket = ++opening.current;
    const request: OutcomeRequest = { entries: prior ? [entry] : entries, entry, historical: !!prior, revise,
      accept: () => ticket === opening.current && current(), cancel: () => { opening.current++; },
      versions: prior ? new Map([[entry, prior.source]]) : versions, mode, ...(companion && { companion }),
      remember: ({ entry: file, source, file: data }) => {
        if (!current() || !entries.includes(file)) return;
        versions.set(file, source); checked.add(file);
        if (pair?.includes(file) && data.mode === "image" && data.bytes.length <= 2 * 1024 * 1024) {
          thumbs.set(file, `data:${resourceMime(file.name)};base64,${encodeBase64(data.bytes)}`);
        }
        redraw(n => n + 1);
      },
      invalidate: () => {
        if (!active.current) return;
        checked.delete(entry); thumbs.delete(entry);
        if (companion) { checked.delete(companion.entry); thumbs.delete(companion.entry); }
        redraw(n => n + 1);
      },
      list: () => setList(true), task, open, dismiss: () => { dismiss(); onChat?.(); } };
    void controller.openFile(entry.task.dispatchId, entry.task.attemptId, entry.ref, current, request);
  };
  const flag = verified ? colors.v2Green : colors.v2Amber;
  const Icon = verified ? SuccessIcon : ClockIcon;
  const shots = pair && <View style={{ gap: 10, flexDirection: "row", marginTop: 10, marginBottom: 2 }}>
    {pair.map((entry, index) => <Pressable key={entry.ref} accessibilityRole="button" onPress={() => open(entry)}
      style={{ flex: 1, minWidth: 0, backgroundColor: colors.bgRow, borderRadius: 12, borderWidth: 1,
        borderColor: colors.hairline, overflow: "hidden", alignItems: "center" }}>
      <View style={{ width: "100%", aspectRatio: list ? 1.25 : 1.7, alignItems: "center", justifyContent: "center" }}>
        {thumbs.has(entry) ? <Image source={{ uri: thumbs.get(entry)! }} style={{ width: "100%", height: "100%" }} /> :
          <FileTypeBadge name={entry.name} size={36} />}
      </View>
      <Text numberOfLines={1} style={text(fonts.tiny, { color: colors.text, paddingVertical: 6 })}>{index ? "修改后" : "修改前"}</Text>
    </Pressable>)}
  </View>;
  const row = (entry: OutcomeFile) => <OutcomeLink key={`${entry.task.attemptId}:${entry.ref}`} entry={entry}
    version={versions.get(entry)} onPress={() => open(entry)} />;
  return <View style={{ marginTop: 8, backgroundColor: colors.bg, borderRadius: 16, padding: width <= 360 ? 12 : 14,
    borderWidth: 1, borderColor: colors.border }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
      <Text numberOfLines={2} style={text(fonts.body, { color: colors.text, weight: "600", flex: 1 })}>{title}</Text>
      <Icon size={16} color={flag} />
      <Text style={text(fonts.small, { color: flag })}>{verified ? "已核实文件" : "交付文件待核实"}</Text>
    </View>
    <Text style={text(fonts.small, { color: colors.textSecondary, paddingTop: 4 })}>{entries.length} 个文件 · {tasks.map(t => t.hostName).filter((h,i,a) => a.indexOf(h) === i).join("、")}</Text>
    {shots}
    {!pair?.includes(primary) && row(primary)}
    <Pressable accessibilityRole="button" onPress={() => setList(true)} style={{ minHeight: 44, paddingTop: 12,
      flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
      <Text style={text(fonts.small, { color: colors.replyActionInk, weight: "600" })}>查看全部成果</Text>
      <ChevronRightIcon size={15} color={colors.replyActionInk} />
    </Pressable>
    {list && <CodexSheet fullScreen visible onClose={dismiss} bottomInset={insets.bottom} title={title} scroll={false}
      headerAction={<ActionButton size="sm" label="原任务" onPress={task} />}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, gap: 8 }}>
        {pair && <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>效果预览</Text>
          <ActionButton label="对比" size="sm" onPress={() => open(pair[0], "slide")} />
        </View>}
        {shots}
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>交付文件</Text>
          {previous.length > 0 && <ActionButton label="历史版本" size="sm" onPress={() => setHistory(true)} />}
        </View>
        {entries.map(row)}
      </ScrollView>
      <View style={{ padding: 10, gap: 8, flexDirection: "row" }}>
        <View style={{ flex: 1 }}><ActionButton label="执行计划" onPress={task} /></View>
        {draft && canReviseOutcome(controller, primary) && <View style={{ flex: 1 }}><ActionButton label="继续修改" variant="primary"
          onPress={() => open(primary, "solo", undefined, true)} /></View>}
      </View>
      {history && <CodexSheet visible title="历史版本" bottomInset={insets.bottom} onClose={() => setHistory(false)}>
        {previous.map(({ entry, source }) => <SheetRow key={source.key} title={`核对并打开 ${outcomeLabel(entry, source)}`}
          onPress={() => { setHistory(false); open(entry); }} />)}
      </CodexSheet>}
    </CodexSheet>}
  </View>;
}
