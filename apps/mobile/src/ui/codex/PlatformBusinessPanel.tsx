import { CAP_WORKSPACE_LIST } from "@dsh-mobile/protocol";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Keyboard, Pressable, RefreshControl, ScrollView, Text, TextInput, View } from "react-native";
import { PlatformBusinessRpcError } from "../../protocol/platform-client.ts";
import { visiblePlatformSessions, type PlatformBusinessSession, type PlatformBusinessState, type PlatformBusinessStore } from "../../store/platform-business.ts";
import { ActionButton, Hint, Pill, SectionHeader, text } from "./Primitives.tsx";
import { CodexSheet, SheetRow } from "./Sheet.tsx";
import { ChevronDownIcon, CloseIcon, DotIcon, PlusIcon, RefreshIcon, SearchIcon, SlidersIcon } from "./icons.tsx";
import { metrics, useCodexColors } from "./tokens.ts";

export function PlatformBusinessPanel({ business, visible, renderHeader, onDraftOwnerChange }: {
  business: PlatformBusinessStore;
  visible: boolean;
  renderHeader: (onSearch?: () => void) => ReactNode;
  onDraftOwnerChange: (owner: PlatformBusinessState["active"]) => void;
}) {
  const state = useSyncExternalStore(business.subscribe, business.getSnapshot);
  const colors = useCodexColors();
  const owner = useRef(state.active).current;
  const current = () => owner !== null && business.getSnapshot().active === owner;
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [notice, setNotice] = useState("");
  const [sheet, setSheet] = useState<"workspaces" | "schedules" | "session" | "draft" | null>(null);
  const [draft, setDraft] = useState({ text: "", submitted: false });
  const [search, setSearch] = useState(false);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<{ query: string; ids: string[]; nextCursor?: string } | null>(null);
  const [menuId, setMenuId] = useState<string | null>(null);
  const [rename, setRename] = useState("");
  const searchField = useRef<React.ComponentRef<typeof TextInput>>(null);
  const initialized = useRef(false);

  function run(action: () => Promise<string | void>, fallback = "暂时无法读取会话数据") {
    if (inFlight.current || !current()) return;
    inFlight.current = true;
    setBusy(true);
    setNotice("");
    void action().then(result => {
      if (result && current()) setNotice(result);
    }).catch((error: unknown) => {
      if (current()) setNotice(failureLabel(error, fallback));
    }).finally(() => {
      inFlight.current = false;
      if (current()) setBusy(false);
    });
  }

  async function refresh() {
    setRefreshing(true);
    try {
      await business.loadCapabilities();
      if (current()) await business.listSessions();
      if (current()) await Promise.all([business.refreshPending(), business.subscribeNotifications()]);
    } finally {
      if (current()) setRefreshing(false);
    }
  }

  useEffect(() => {
    if (initialized.current) return;
    initialized.current = true;
    run(refresh);
  }, [business]);

  const { caps } = state;
  const canOpen = caps.includes("session/history") || caps.includes("session/subscribe");
  const canDraft = canOpen && caps.includes("session/list") && caps.includes("session/send");
  const canCreate = state.canCreate && (!caps.includes(CAP_WORKSPACE_LIST) || state.workspaces !== null);
  const sessionById = new Map(state.sessions?.map(row => [row.sessionId, row]));
  const rows = found ? found.ids.flatMap(id => {
    const session = sessionById.get(id);
    return session ? [session] : [];
  }) : visiblePlatformSessions(state);
  const workspace = state.workspaces?.find(row => row.workspaceId === state.workspaceId);
  const selectedRow = menuId === null ? undefined : sessionById.get(menuId);
  const muted = text(metrics.font.small, { color: colors.textSecondary });
  const field = [text(metrics.font.body, { color: colors.text }), {
    backgroundColor: colors.bgRow, borderRadius: metrics.radius.card, paddingHorizontal: metrics.space.md,
  }];

  function searchSessions(append = false) {
    const requested = query.trim();
    const previous = append && found?.query === requested ? found : null;
    if (!requested || (append && !previous?.nextCursor)) return;
    Keyboard.dismiss();
    run(async () => {
      const page = await business.searchSessions(requested, previous?.nextCursor);
      if (current()) setFound({ query: requested, ids: [...new Set([...(previous?.ids ?? []), ...page.items.map(row => row.sessionId)])],
        ...(page.hasMore && page.nextCursor ? { nextCursor: page.nextCursor } : {}) });
    }, "搜索没有完成");
  }

  function selectWorkspace(workspaceId: string | null) {
    run(async () => {
      business.selectWorkspace(workspaceId);
      setFound(null);
      setQuery("");
      setSearch(false);
      setSheet(null);
    });
  }

  function createSession() {
    if (canDraft) {
      business.closeSelection();
      setDraft({ text: "", submitted: false });
      onDraftOwnerChange(owner);
      setSheet("draft");
      return;
    }
    run(async () => {
      const sessionId = await business.createSession();
      if (current()) await business.listSessions();
      if (current() && canOpen && visiblePlatformSessions(business.getSnapshot())?.some(row => row.sessionId === sessionId)) {
        await business.openHistory(sessionId);
      }
      return "会话已创建";
    }, "未能确认创建结果。请先刷新会话，核对是否已经创建。");
  }

  function manage(row: PlatformBusinessSession) {
    Keyboard.dismiss();
    setMenuId(row.sessionId);
    setRename(row.title ?? "");
    setSheet("session");
  }

  const canManage = ["session/rename", "session/archive", "session/unarchive", "session/pin", "session/unpin", "session/reorder"].some(cap => caps.includes(cap));
  const closeSheet = () => {
    if (sheet === "draft") {
      if (busy) return;
      onDraftOwnerChange(null);
    }
    setSheet(null);
  };
  return <>
    {renderHeader(caps.includes("session/search") ? () => {
      if (search) searchField.current?.focus();
      else setSearch(true);
    } : undefined)}
    {search && <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm, padding: metrics.space.lg }}>
      <TextInput ref={searchField} autoFocus accessibilityLabel="搜索会话" placeholder="搜索会话" placeholderTextColor={colors.textTertiary}
        editable={!busy} maxLength={200} returnKeyType="search" value={query} onChangeText={setQuery}
        onSubmitEditing={() => searchSessions()} style={[field, { flex: 1, minHeight: 44 }]} />
      <IconAction label="执行搜索" disabled={busy || !query.trim()} onPress={() => searchSessions()}><SearchIcon color={colors.text} /></IconAction>
      <IconAction label="关闭搜索" disabled={busy} onPress={() => {
        Keyboard.dismiss();
        setSearch(false);
        setQuery("");
        setFound(null);
      }}><CloseIcon color={colors.text} /></IconAction>
    </View>}
    <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm, paddingHorizontal: metrics.space.lg, paddingTop: metrics.space.sm }}>
      {state.workspaces && <Pill accessibilityLabel={`选择工作区，当前${workspace?.title || "全部工作区"}`} onPress={() => { if (!busy) setSheet("workspaces"); }} style={{ flexShrink: 1, minHeight: 44 }}>
        <Text numberOfLines={1} style={[muted, { flexShrink: 1 }]}>{workspace ? workspace.title || workspace.workspaceId : "全部工作区"}</Text>
        <ChevronDownIcon color={colors.textSecondary} />
      </Pill>}
      <View style={{ flex: 1 }} />
      {caps.includes("schedule/read") && <Pill onPress={() => {
        setSheet("schedules");
        run(async () => { await business.loadSchedules(); }, "无法读取定时计划");
      }} accessibilityLabel="查看定时计划" style={{ minHeight: 44 }}><Text style={muted}>定时计划</Text></Pill>}
      <IconAction label="刷新会话" disabled={busy} onPress={() => run(refresh)}><RefreshIcon color={colors.textSecondary} /></IconAction>
    </View>
    {state.accessLost && <Text accessibilityLiveRegion="polite" style={[muted, { color: colors.warn, paddingHorizontal: metrics.space.xl }]}>此会话的访问权限已失效</Text>}
    {(notice || (busy && !refreshing)) && sheet === null ? <Text accessibilityLiveRegion="polite" style={[muted, { paddingHorizontal: metrics.space.xl }]}>{notice || "操作提交中…"}</Text> : null}
    <ScrollView style={{ flex: 1 }} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: metrics.space.xxl }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => run(refresh)} colors={[colors.text]} tintColor={colors.text} />}>
      <SectionHeader title={found ? `搜索结果 · ${rows?.length ?? 0}` : rows ? `会话 · ${rows.length}` : "会话"}
        trailing={canCreate ? <Pill onPress={() => { if (!busy) createSession(); }} accessibilityLabel="新建会话" style={{ minHeight: 44 }}>
          <PlusIcon size={16} color={colors.text} /><Text style={text(metrics.font.small, { color: colors.text, weight: "600" })}>新建</Text>
        </Pill> : undefined} />
      {rows === null ? <Hint style={{ padding: metrics.space.xl }}>{refreshing ? "正在读取会话…" : "暂无可显示的会话"}</Hint> : null}
      {rows?.length === 0 && <Hint style={{ padding: metrics.space.xl }}>{found ? "没有匹配的会话" : "这个工作区还没有可见会话"}</Hint>}
      {rows?.map(row => {
        const title = row.title || row.sessionId;
        const workspaceLabel = state.workspaces?.find(item => item.workspaceId === row.workspaceId)?.title;
        const hasPending = state.pending.some(item => item.sessionId === row.sessionId);
        const note = [workspaceLabel, row.pinned && "置顶", row.archived && "已归档", hasPending && "待处理"].filter(Boolean).join(" · ");
        return <View key={row.sessionId} style={{ flexDirection: "row", alignItems: "center", borderBottomWidth: 1, borderBottomColor: colors.hairline, paddingRight: metrics.space.lg }}>
          <Pressable accessibilityRole="button" accessibilityLabel={note ? `${title}，${note}` : title}
            accessibilityState={{ disabled: busy || !canOpen }} disabled={busy || !canOpen} onLongPress={canManage ? () => manage(row) : undefined}
            onPress={() => {
              Keyboard.dismiss();
              void business.openHistory(row.sessionId).catch((error: unknown) => {
                if (current() && business.getSnapshot().sessionId === null) setNotice(failureLabel(error, "暂时无法打开会话"));
              });
            }} style={({ pressed }) => ({ flex: 1, minHeight: 62, paddingHorizontal: metrics.space.xl, paddingVertical: metrics.space.md,
              flexDirection: "row", alignItems: "center", gap: metrics.space.md, backgroundColor: pressed ? colors.bgRow : "transparent" })}>
            <DotIcon size={7} color={hasPending ? colors.warn : colors.textTertiary} />
            <View style={{ flex: 1, gap: metrics.space.xs }}>
              <Text numberOfLines={2} style={text(metrics.font.body, { color: colors.text, weight: "600" })}>{title}</Text>
              {note ? <Text numberOfLines={1} style={muted}>{note}</Text> : null}
            </View>
          </Pressable>
          {canManage && <IconAction label={`管理会话 ${title}`} disabled={busy} onPress={() => manage(row)}><SlidersIcon color={colors.textSecondary} /></IconAction>}
        </View>;
      })}
      {found?.nextCursor && <ActionButton label="更多搜索结果" disabled={busy || found.query !== query.trim()} onPress={() => searchSessions(true)} style={{ alignSelf: "center", marginTop: metrics.space.lg }} />}
    </ScrollView>
    <CodexSheet visible={visible && sheet === "workspaces"} title="工作区" bottomInset={12} onClose={closeSheet}>
      <SheetRow title="全部工作区" selected={state.workspaceId === null} onPress={() => selectWorkspace(null)} />
      {state.workspaces?.map(row => <SheetRow key={row.workspaceId} title={row.title || row.workspaceId}
        note={`${row.sessionCount} 个可见会话`} selected={state.workspaceId === row.workspaceId} onPress={() => selectWorkspace(row.workspaceId)} />)}
    </CodexSheet>
    <CodexSheet visible={visible && sheet === "draft"} title="新建会话" subtitle={workspace?.title || (state.workspaces ? "未分组" : undefined)} bottomInset={12} onClose={closeSheet} avoidKeyboard>
      <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.md }}>
        <TextInput accessibilityLabel="首条消息" placeholder="输入首条消息" placeholderTextColor={colors.textTertiary}
          multiline maxLength={4000} editable={!busy && !draft.submitted} value={draft.text}
          onChangeText={value => setDraft({ text: value, submitted: false })} style={[field, { minHeight: 104, maxHeight: 220, paddingVertical: metrics.space.md, textAlignVertical: "top" }]} />
        {(busy || notice) && <Text accessibilityLiveRegion="polite" style={muted}>{busy ? "正在创建会话…" : notice}</Text>}
        <ActionButton label="创建并发送" variant="primary" disabled={busy || draft.submitted || !draft.text.trim()} onPress={() => run(async () => {
          Keyboard.dismiss();
          setDraft({ ...draft, submitted: true });
          await business.sendFirstMessage(draft.text);
          if (current()) {
            setSheet(null);
            onDraftOwnerChange(null);
          }
        }, "首条消息未确认。请刷新并核对会话与消息，再决定是否重试。")} />
      </View>
    </CodexSheet>
    <CodexSheet visible={visible && sheet === "session" && selectedRow !== undefined} title="管理会话" subtitle={selectedRow?.title} bottomInset={12} onClose={closeSheet} avoidKeyboard>
      {selectedRow && <>
        {caps.includes("session/rename") && <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.sm, marginBottom: metrics.space.sm }}>
          <TextInput accessibilityLabel="会话标题" placeholder="会话标题" placeholderTextColor={colors.textTertiary} editable={!busy} maxLength={200}
            value={rename} onChangeText={setRename} style={[field, { minHeight: 44 }]} />
          <ActionButton label="重命名" disabled={busy || !rename.trim()} onPress={() => sessionAction(() => business.renameSession(selectedRow.sessionId, rename), "标题已更新")} />
        </View>}
        {selectedRow.archived && caps.includes("session/unarchive") && <SheetRow title="取消归档" onPress={() => sessionAction(() => business.unarchiveSession(selectedRow.sessionId), "已取消归档")} />}
        {!selectedRow.archived && caps.includes("session/archive") && <SheetRow title="归档" onPress={() => sessionAction(() => business.archiveSession(selectedRow.sessionId), "已归档")} />}
        {selectedRow.pinned && caps.includes("session/unpin") && <SheetRow title="取消置顶" onPress={() => sessionAction(() => business.unpinSession(selectedRow.sessionId), "已取消置顶")} />}
        {!selectedRow.pinned && caps.includes("session/pin") && <SheetRow title="置顶" onPress={() => sessionAction(() => business.pinSession(selectedRow.sessionId), "已置顶")} />}
        {found === null && caps.includes("session/reorder") && <SheetRow title="移到列表末尾" onPress={() => sessionAction(() => business.reorderSession(selectedRow.sessionId), "顺序已更新")} />}
      </>}
      {(busy || notice) && <Hint style={{ paddingHorizontal: metrics.space.xl }}>{busy ? "操作提交中…" : notice}</Hint>}
    </CodexSheet>
    <CodexSheet visible={visible && sheet === "schedules"} title="定时计划" bottomInset={12} onClose={closeSheet}>
      <SheetRow title="刷新定时计划" onPress={() => run(async () => { await business.loadSchedules(); }, "无法读取定时计划")} />
      {state.schedules?.length === 0 && <Hint style={{ paddingHorizontal: metrics.space.xl }}>暂无定时计划</Hint>}
      {state.schedules?.map(item => <View key={item.id} style={{ padding: metrics.space.xl, gap: metrics.space.sm, borderBottomWidth: 1, borderBottomColor: colors.hairline }}>
        <Text style={text(metrics.font.body, { color: colors.text, weight: "600" })}>{item.title}</Text>
        <Text style={muted}>{`${item.status} · ${item.scheduledAt}`}</Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm }}>
          {item.status === "active" && caps.includes("schedule/pause") && <ActionButton label="暂停" size="sm" disabled={busy} onPress={() => run(async () => { await business.pauseSchedule(item); return "已暂停"; })} />}
          {item.status === "paused" && caps.includes("schedule/resume") && <ActionButton label="继续" size="sm" disabled={busy} onPress={() => run(async () => { await business.resumeSchedule(item); return "已继续"; })} />}
          {caps.includes("schedule/run") && item.status !== "inactive" && <ActionButton label="运行一次" size="sm" disabled={busy} onPress={() => run(async () => {
            const outcome = await business.runSchedule(item);
            return outcome === "unknown" ? "运行结果未知，请勿重复提交" : "已请求运行一次";
          })} />}
          {caps.includes("schedule/delete") && <ActionButton label="删除" size="sm" variant="danger" disabled={busy} onPress={() => run(async () => { await business.deleteSchedule(item); return "已删除"; })} />}
        </View>
      </View>)}
      {(busy || notice) && <Hint style={{ paddingHorizontal: metrics.space.xl }}>{busy ? "操作提交中…" : notice}</Hint>}
    </CodexSheet>
  </>;

  function sessionAction(action: () => Promise<void>, message: string) {
    run(async () => {
      await action();
      if (current()) setSheet(null);
      return message;
    }, "未能确认会话操作结果");
  }
}

function IconAction({ label, children, onPress, disabled = false }: {
  label: string;
  children: ReactNode;
  onPress: () => void;
  disabled?: boolean;
}) {
  const colors = useCodexColors();
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
    style={({ pressed }) => ({ width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center",
      backgroundColor: pressed ? colors.bgRow : "transparent", opacity: disabled ? 0.45 : 1 })}>
    {children}
  </Pressable>;
}

function failureLabel(error: unknown, fallback: string): string {
  switch (error instanceof PlatformBusinessRpcError ? error.code : null) {
    case "resource/not-found": return "此会话已不可用，可能已失去访问权限";
    case "permission/denied": return "当前账号不再有权执行此操作";
    case "authority/unavailable": return "平台授权服务暂不可用，请稍后重试";
    case "operation/conflict": return "操作发生冲突，请刷新并核对当前状态";
    case "operation/unknown":
    case "transport/request-timeout": return "未能确认操作结果。请先刷新并核对，避免重复提交";
    default: return fallback;
  }
}
