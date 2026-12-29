import {
  isWorkspaceDisplayName,
  type WorkspaceArchivePreview, type WorkspaceArchiveReceipt, type WorkspaceManagementValue,
} from "@dsh-mobile/protocol";
import { useEffect, useRef, useState, type ReactElement } from "react";
import { AppState, FlatList, Keyboard, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import type { PlatformBusinessState, PlatformBusinessStore } from "../../store/platform-business.ts";
import type { RecentPlatformHost } from "../../store/platform-recent.ts";
import { archiveReady, matchesRegistry, workspaceErrorMessage, type WorkspaceOperation } from "../../store/workspace-management.ts";
import { AlertCircleIcon, ArchiveIcon, CheckIcon, ChevronDownIcon, ChevronRightIcon, FolderIcon, GripIcon,
  LaptopIcon, ListIcon, MoreIcon, PencilIcon, SearchIcon, SortIcon, TrashIcon } from "./icons.tsx";
import { useHaptics } from "./Motion.tsx";
import { Hint, text } from "./Primitives.tsx";
import { dropBeforeSessionId, sessionDropTarget } from "./session-organization.ts";
import { CodexSheet } from "./Sheet.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";
import { workspaceChoices, type WorkspaceChoice, type WorkspaceFilter } from "./workspace-picker.ts";

type Page = { kind: "select" } | { kind: "manage"; order?: WorkspaceManagementValue }
  | { kind: "detail" | "rename" | "remove"; info: WorkspaceManagementValue }
  | { kind: "archive"; info: WorkspaceManagementValue; plan: WorkspaceArchivePreview; pinned?: number }
  | { kind: "receipt"; receipt: WorkspaceArchiveReceipt; title?: string };

const titles = { select: "工作区", manage: "管理工作区", detail: "工作区操作", rename: "重命名",
  remove: "移除工作区", archive: "归档预览", receipt: "归档结果" };
const reasons = { access: "权限或归属已变化", active: "仍有活动", pending: "待审批或回答", unknown: "状态待核实",
  worktree: "工作树风险", pinned: "保留置顶", changed: "范围已变化", receipt_missing: "缺少回执", failed: "执行失败", revoked: "授权已撤销" };
const results = { archived: "已归档", skipped: "保护并跳过", failed: "归档失败", unknown: "结果待核实", remaining: "未开始" };
const actions = { rename: "改名", remove: "移除", reorder: "排序", archive: "归档" };
const states = { completed: "已完成", partial: "部分完成", needs_check: "结果待核实", running: "执行中", accepted: "已受理" };

function denied(error: unknown) {
  return error !== null && typeof error === "object" && "code" in error && error.code === "permission/denied";
}

function keepConfirmedResult(error: unknown) {
  if (denied(error)) throw error;
  return null;
}

export function WorkspaceManagementSheet({ visible, business, state, computerTitle, recentHosts, onSelectRecent, onPickComputer,
  onSelect, onClose, bottomInset, onRefreshTasks }: {
  visible: boolean;
  business: PlatformBusinessStore;
  state: PlatformBusinessState;
  computerTitle?: string;
  recentHosts?: readonly RecentPlatformHost[];
  onSelectRecent?: (hostId: string, workspaceId: string) => void;
  onPickComputer?: () => void;
  onSelect: (workspaceId: string | null) => void;
  onClose: () => void;
  bottomInset: number;
  onRefreshTasks?: () => void;
}) {
  const manager = business.workspaceManagement;
  const owner = state.active;
  const hostId = owner?.hostId ?? "";
  const computer = computerTitle || state.hostLabel || hostId;
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const rows = state.workspaces ?? [];
  const [page, setPage] = useState<Page>({ kind: "select" });
  const [allowed, setAllowed] = useState(false);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<WorkspaceFilter>("全部");
  const [name, setName] = useState("");
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState<WorkspaceOperation | null>(null);
  const [busy, setBusy] = useState(false);
  const [foreground, setForeground] = useState(AppState.currentState === "active");
  const generation = useRef(0);
  const locked = useRef(false);
  const enabled = visible && state.mode === "exclusive" && !state.accessLost && !!owner && manager?.isEnabled();
  const visiblePage = useRef<Page | null>(page);
  visiblePage.current = visible && foreground && (enabled || page.kind === "select") ? page : null;
  const canManage = enabled && allowed;
  const selecting = page.kind === "select" || !canManage;
  const info = !selecting && "info" in page ? page.info : undefined;
  const order = page.kind === "manage" ? page.order : undefined;
  const stale = info && !matchesRegistry(info, rows);

  useEffect(() => {
    if (!visible) return;
    setForeground(AppState.currentState === "active");
    const subscription = AppState.addEventListener("change", phase => {
      if (phase !== "active") { ++generation.current; visiblePage.current = null; }
      setForeground(phase === "active");
    });
    return () => subscription.remove();
  }, [visible]);

  useEffect(() => {
    const ticket = ++generation.current;
    setAllowed(false);
    setBusy(false);
    locked.current = false;
    setPage({ kind: "select" });
    setName("");
    setNotice("");
    setPending(null);
    if (!visible) { setQuery(""); setFilter("全部"); }
    if (enabled && foreground) {
      void manager.canManage().then(ok => {
        if (ticket === generation.current && business.getSnapshot().active === owner) {
          setAllowed(ok);
          if (!ok) setNotice("当前授权仅支持选择工作区。");
        }
      }).catch(() => {
        if (ticket === generation.current) setNotice("暂时无法核实管理权限，仍可选择工作区。");
      });
    }
    return () => { ++generation.current; visiblePage.current = null; };
  }, [business, enabled, foreground, manager, owner, state.policyRevision, visible]);

  useEffect(() => {
    if (!stale || busy) return;
    visiblePage.current = null;
    setPage({ kind: "manage" });
    setNotice("工作区已变化，请按新列表重新选择。");
  }, [stale, busy]);

  const expiry = page.kind === "archive" ? page.plan.expiresAt : undefined;
  useEffect(() => {
    if (!expiry) return;
    const timeout = setTimeout(() => setNotice("预览已过期，请重新预览。"), Math.max(0, expiry - manager.now()));
    return () => clearTimeout(timeout);
  }, [expiry, manager]);

  if (!visible || !foreground || !owner) return null;

  function close() {
    ++generation.current;
    visiblePage.current = null;
    Keyboard.dismiss();
    onClose();
  }

  function back() {
    Keyboard.dismiss();
    ++generation.current;
    visiblePage.current = null;
    const inFlight = locked.current;
    locked.current = false;
    setBusy(false);
    setNotice("");
    if (inFlight || page.kind === "manage" || page.kind === "receipt") setPage({ kind: "select" });
    else if (!info || page.kind === "detail" || stale) setPage({ kind: "manage", order: info });
    else setPage({ kind: "detail", info });
  }

  async function run(action: (current: () => boolean) => Promise<void>, writing = false) {
    if (locked.current || !canManage || visiblePage.current !== page || (pending && writing)) return;
    const ticket = ++generation.current;
    const current = () => {
      const snapshot = business.getSnapshot();
      return generation.current === ticket && AppState.currentState === "active" && snapshot.active === owner
        && snapshot.policyRevision === state.policyRevision && !snapshot.accessLost && manager.isEnabled();
    };
    if (!current()) return;
    locked.current = true;
    setBusy(true);
    setNotice("");
    Keyboard.dismiss();
    try {
      await action(current);
    } catch (error) {
      if (!current()) return;
      setNotice(workspaceErrorMessage(error));
      if (denied(error)) {
        setAllowed(false);
        setPage({ kind: "select" });
        setPending(null);
        return;
      }
      if (!writing && (info || page.kind === "receipt" && !pending) && error && typeof error === "object"
        && "code" in error && error.code === "revision/conflict") {
        setPage({ kind: "manage" });
      }
      if (writing) {
        // A lost reply never authorizes another submission of this operation.
        setPage({ kind: "manage" });
        try {
          const unresolved = await manager.recover();
          if (current()) setPending(unresolved);
        } catch {
          if (current()) { setPage({ kind: "select" }); setNotice("未能核实本机操作记录，请重新进入管理查询。"); }
        }
      }
    } finally {
      if (generation.current === ticket) {
        locked.current = false;
        setBusy(false);
      }
    }
  }

  async function manage() {
    await run(async current => {
      const unresolved = await manager.recover();
      if (!current()) return;
      setPending(unresolved);
      setFilter("全部");
      setQuery("");
      setPage({ kind: "manage" });
      if (unresolved) return;
      const first = business.getSnapshot().workspaces?.[0];
      if (!first) return;
      const order = await manager.get(first.workspaceId);
      if (current()) setPage({ kind: "manage", order });
    });
  }

  async function selectAction(workspaceId: string, destination?: number) {
    if (pending || (page.kind !== "manage" && page.kind !== "detail")) return;
    await run(async current => {
      const target = info ?? await manager.get(workspaceId);
      if (!current()) return;
      if (!matchesRegistry(target, rows) || !matchesRegistry(target, business.getSnapshot().workspaces ?? [])
        || (destination !== undefined && target.orderRevision !== (info ?? order)?.orderRevision)) {
        await business.listSessions(true);
        if (current()) { setPage({ kind: "manage", order: target }); setNotice("工作区已变化，请按新列表重新选择。"); }
        return;
      }
      if (destination === undefined) { setPage({ kind: "detail", info: target }); return; }
      if (!target.actions.reorder || destination < 0 || destination >= rows.length || target.workspaceIds[destination] === workspaceId) return;
      const before = dropBeforeSessionId(target.workspaceIds, workspaceId, destination);
      await manager.reorder(target, before, current);
      if (current()) {
        setPage({ kind: "manage" });
        setNotice("顺序已更新");
        const next = await manager.get(workspaceId).catch(keepConfirmedResult);
        if (current() && next) setPage({ kind: "manage", order: next });
        else if (current()) setNotice("顺序已更新，请重新核对管理权限。");
      }
    }, destination !== undefined);
  }

  function renameOrRemove() {
    if (!info || pending || stale || !matchesRegistry(info, business.getSnapshot().workspaces ?? [])) return;
    const rename = page.kind === "rename";
    if (rename ? !info.actions.rename || !isWorkspaceDisplayName(name) || name === info.title
      : page.kind !== "remove" || !info.actions.remove || !info.removeImpact.complete || info.removeImpact.blockedBy.length) return;
    void run(async current => {
      if (rename) await manager.rename(info, name, current);
      else await manager.remove(info, current);
      if (current()) {
        setPage({ kind: "select" });
        setNotice(rename ? "显示名称已更新" : "已从电脑移除登记，目录和会话历史已保留");
        onRefreshTasks?.();
      }
    }, true);
  }

  const receipt = page.kind === "receipt" ? page.receipt : undefined;
  const retryable = receipt?.state === "partial" && !pending && !receipt.counts.unknown
    && (receipt.counts.failed > 0 || receipt.counts.remaining > 0);

  function preview(includePinned: boolean) {
    if (pending || stale || (!info?.actions.preview && !retryable)) return;
    void run(async current => {
      let target = info;
      if (receipt && retryable) {
        // A failed batch grants no authority to repeat the old selection or include pins.
        const active = await manager.recover();
        if (!current()) return;
        if (active) { setPending(active); setPage({ kind: "manage" }); return; }
        target = await manager.get(receipt.workspaceId);
        if (!current()) return;
        if (target.workspaceId !== receipt.workspaceId || !matchesRegistry(target, business.getSnapshot().workspaces ?? [])) {
          setPage({ kind: "manage" }); setNotice("工作区已变化，请按新列表重新选择。"); return;
        }
        if (!target.actions.preview) { setNotice("当前电脑未提供归档预览。"); return; }
      }
      if (!target) return;
      // Invalidate the old ticket immediately, including when the new read fails.
      setPage({ kind: "detail", info: target });
      const plan = await manager.preview(target.workspaceId, receipt ? false : includePinned);
      if (!current()) return;
      // A preview including pins no longer counts them as skipped. Only reuse the same reviewed scope.
      const pinned = !plan.includePinned ? plan.skippedByReason.pinned : page.kind === "archive"
        && page.plan.workspaceId === plan.workspaceId && page.plan.revision === plan.revision
        && page.plan.unarchived === plan.unarchived ? page.pinned : undefined;
      setPage({ kind: "archive", info: target, plan, pinned });
    });
  }

  async function showReceipt(receipt: WorkspaceArchiveReceipt, current: () => boolean) {
    if (!current()) return;
    setPage({ kind: "receipt", receipt, title: info?.title ?? (page.kind === "receipt" ? page.title : undefined) });
    onRefreshTasks?.();
    if (receipt.state === "completed" || receipt.state === "partial") { setPending(null); return; }
    if (pending?.operationId === receipt.operationId) return;
    const unresolved = await manager.recover().catch(keepConfirmedResult);
    if (!current()) return;
    if (unresolved?.operationId === receipt.operationId) setPending(unresolved);
    else setNotice("暂时无法读取本机记录，请重新进入管理核对原操作。");
  }

  function archive() {
    if (!info || page.kind !== "archive" || stale || pending || !matchesRegistry(info, business.getSnapshot().workspaces ?? [])) return;
    if (!archiveReady(info, page.plan, manager.now())) { setNotice("预览失效，请重新核对。"); return; }
    void run(async current => showReceipt(await manager.archive(page.plan, current), current), true);
  }

  function check() {
    if (!pending) return;
    void run(async current => {
      const response = await manager.status(pending, current);
      if (!current()) return;
      if ("counts" in response) return showReceipt(response, current);
      if (response.state === "completed" || response.state === "failed") {
        setPending(null);
        setPage({ kind: "select" });
        setNotice(`${actions[response.action]}${response.state === "completed" ? "已完成" : "失败，请重新核对工作区"}`);
        onRefreshTasks?.();
      } else setNotice(response.state === "running" ? "原操作仍在执行" : "原操作结果待核实，请勿重复提交。");
    });
  }

  const managing = !selecting && page.kind === "manage" && !pending;
  const sortable = managing && rows.length > 1 && order?.actions.reorder && matchesRegistry(order, rows);
  const choices = selecting || managing ? workspaceChoices(hostId, computer, rows, recentHosts ?? [], selecting ? filter : "全部", selecting ? query : "") : [];
  function canNavigate() {
    const snapshot = business.getSnapshot();
    return visiblePage.current === page && !busy && !locked.current && snapshot.active === owner
      && snapshot.policyRevision === state.policyRevision && AppState.currentState === "active"
      && (selecting || (!snapshot.accessLost && manager.isEnabled()));
  }
  function change(item: WorkspaceChoice) {
    if (!canNavigate()) return;
    if (!selecting) return void selectAction(item.workspaceId);
    if (item.hostId === hostId) {
      if (business.getSnapshot().workspaces?.some(row => row.workspaceId === item.workspaceId)) onSelect(item.workspaceId);
      return;
    }
    close();
    onSelectRecent?.(item.hostId, item.workspaceId);
  }
  const field = [styles.field, text(fonts.body, { color: colors.text })];
  const message = (busy || notice) && <Hint accessibilityLiveRegion="polite" style={styles.message}>{busy ? "正在核对工作区…" : notice}</Hint>;
  const permission = info?.removeImpact;
  const workspaceId = info?.workspaceId ?? receipt?.workspaceId ?? pending?.workspaceId;
  const row = rows.find(item => item.workspaceId === workspaceId);
  const workspaceName = info?.title ?? (page.kind === "receipt" ? page.title : undefined) ?? row?.title;
  const position = info ? info.workspaceIds.indexOf(info.workspaceId) : -1;
  const title = selecting ? titles.select : pending?.action === "archive" ? titles.receipt : titles[page.kind];
  const navLabel = managing ? "完成" : selecting && canManage ? "管理" : undefined;
  const host = <Text style={text(fonts.body, { color: colors.text, weight: "600", flexShrink: 1 })}>{computer}</Text>;

  return <CodexSheet visible fullScreen title={title} bottomInset={bottomInset} onClose={close}
    onBack={selecting ? close : back} avoidKeyboard scroll={false}
    headerAction={navLabel && <Pressable accessibilityRole="button" accessibilityLabel={navLabel} disabled={busy}
      style={({ pressed }) => [styles.nav, pressed && { backgroundColor: colors.v2Soft }]} onPress={managing ? back : manage}>
      <Text style={text(fonts.body, { color: colors.replyActionInk, weight: "600" })}>{navLabel}</Text>
    </Pressable>}>
    {selecting || managing ? <WorkspaceList key={selecting ? "select" : "manage"} rows={choices} onChoose={change} disabled={busy}
      selectedId={selecting ? state.workspaceId : null} hostId={hostId} managing={managing} recent={selecting && filter === "最近"}
      move={sortable ? selectAction : undefined}
      header={<>{message}{selecting ? <>
        <View style={[styles.search, { backgroundColor: colors.bgRow }]}>
          <SearchIcon size={19} color={colors.textSecondary} />
          <TextInput accessibilityLabel="搜索工作区或电脑" placeholder="搜索工作区" placeholderTextColor={colors.textSecondary}
            maxLength={256} value={query} onChangeText={setQuery} style={[field, { flex: 1 }]} />
        </View>
        <View style={[styles.row, styles.tools, { borderBottomColor: colors.hairline }]}>
          {onPickComputer ? <Pressable accessibilityRole="button" accessibilityLabel={`选择电脑，${computer}`} style={styles.computer}
            onPress={() => { if (canNavigate()) { close(); onPickComputer(); } }}>
            {host}<ChevronDownIcon size={15} color={colors.text} />
          </Pressable> : host}
          <View style={styles.tabs}>{(["全部", "最近", "进行中"] as const).map(value =>
            <Pressable key={value} accessibilityRole="tab" accessibilityLabel={value} accessibilityState={{ selected: filter === value }}
              style={styles.nav} onPress={() => setFilter(value)}>
              <Text style={text(fonts.small, { color: filter === value ? colors.replyActionInk : colors.textSecondary,
                weight: filter === value ? "600" : "400" })}>{value}</Text>
              {filter === value && <View style={[styles.underline, { backgroundColor: colors.replyActionInk }]} />}
            </Pressable>)}</View>
        </View>
        {filter === "进行中" && rows.some(row => row.runningCount === undefined) && <Hint style={styles.message}>部分工作区的运行状态尚未核实。</Hint>}
        {filter === "最近" && <Hint style={styles.message}>最近使用 · 本机记录，切换电脑后会重新核对工作区。</Hint>}
        {!enabled && <Hint style={styles.message}>当前连接仅支持浏览和切换工作区。</Hint>}
        {filter === "全部" && !query.trim() && <Choice title="全部工作区" note={`${rows.length} 个工作区`} all selected={state.workspaceId === null}
          disabled={busy} onPress={() => { if (canNavigate()) onSelect(null); }} />}
      </> : <>
        <View style={styles.intro}><LaptopIcon size={17} />{host}<Hint>{`· ${rows.length} 个工作区`}</Hint></View>
        <Hint style={styles.description}>{sortable ? "拖动左侧把手排序，顺序同步到这台电脑。" : "点工作区核对当前可用操作。"}</Hint>
      </>}</>} />
      : <ScrollView key={page.kind === "receipt" ? page.receipt.items[0]?.sessionId ?? "receipt" : page.kind}
          keyboardShouldPersistTaps="handled" contentContainerStyle={styles.panel}>
        {message}
        {stale ? <Hint>工作区已变化，请返回列表重新选择。</Hint> : <>
          <View style={styles.intro}><LaptopIcon /><Text selectable style={text(fonts.small, { color: colors.textSecondary, flexShrink: 1 })}>
            {`${computer} · ${workspaceId}`}</Text></View>
          {!!workspaceName && <Text selectable accessibilityRole="header"
            style={text(fonts.large, { color: colors.text, weight: "700", marginVertical: 8 })}>{workspaceName}</Text>}
          {page.kind === "detail" && info && <>
            {row && <Hint style={styles.description}>{`${row.sessionCount} 个可见会话 · 排在第 ${position + 1} 位`}</Hint>}
            <MenuRow icon={<FolderIcon size={20} color={colors.text} />} title="进入工作区" disabled={busy} onPress={() => {
              if (canNavigate() && matchesRegistry(info, business.getSnapshot().workspaces ?? [])) onSelect(info.workspaceId);
            }} />
            {info.actions.rename && <MenuRow icon={<PencilIcon size={20} color={colors.text} />} title="重命名" disabled={busy}
              onPress={() => { if (canNavigate()) { setName(info.title); setPage({ kind: "rename", info }); } }} />}
            {info.actions.reorder && <>
              {position > 0 && <MenuRow icon={<ChevronDownIcon size={20} color={colors.text} style={{ transform: [{ rotate: "180deg" }] }} />}
                title="上移" disabled={busy} onPress={() => void selectAction(info.workspaceId, position - 1)} />}
              {position > 1 && <MenuRow icon={<SortIcon size={20} color={colors.text} />} title="移至顶部" disabled={busy}
                onPress={() => void selectAction(info.workspaceId, 0)} />}
              {position < rows.length - 1 && <MenuRow icon={<ChevronDownIcon size={20} color={colors.text} />} title="下移" disabled={busy}
                onPress={() => void selectAction(info.workspaceId, position + 1)} />}
            </>}
            {info.actions.preview && <MenuRow icon={<ArchiveIcon size={20} color={colors.text} />} title="归档可归档会话" disabled={busy} onPress={() => preview(false)} />}
            {info.actions.remove && <MenuRow icon={<TrashIcon size={20} />} danger title="从此电脑移除工作区" disabled={busy}
              onPress={() => { if (canNavigate()) setPage({ kind: "remove", info }); }} />}
            {permission && !info.actions.remove && <Hint>{!permission.complete ? "无法完整确认影响，已阻止移除。" : permission.blockedBy.length
              ? `无法移除 · ${permission.blockedBy.map(reason => reasons[reason]).join("、")}` : "当前电脑未提供安全移除能力。"}</Hint>}
            {!info.actions.rename && !info.actions.reorder && <Hint>当前电脑未提供受保护的改名和排序。</Hint>}
          </>}
          {page.kind === "rename" && <>
            <Hint style={styles.message}>工作区名称</Hint>
            <TextInput accessibilityLabel="工作区名称" style={[field, { backgroundColor: colors.bgRow }]} value={name} onChangeText={setName}
              editable={!busy} maxLength={256} autoFocus />
            <Hint style={styles.description}>仅更改显示名称，不移动电脑上的目录。</Hint>
            {!isWorkspaceDisplayName(name) && <Hint>请输入 1 到 256 个字符，不能包含控制字符或首尾空白。</Hint>}
            <FullButton label="保存" disabled={busy || !isWorkspaceDisplayName(name) || name === info?.title} onPress={renameOrRemove} />
          </>}
          {page.kind === "remove" && permission && <>
            <Text style={text(fonts.body, { color: colors.text, lineHeight: Math.round(fonts.body * 1.55) })}>
              {`将从 ${computer} 移除工作区登记和默认环境，涉及 ${permission.total} 个会话，其中 ${permission.unarchived} 个未归档。项目目录和会话历史会保留，原会话将失去此分组。`}
            </Text>
            <Hint style={styles.description}>重新登记同一目录不会自动复组。依赖此工作区的授权可能失效。</Hint>
            <FullButton label="确认移除登记" tone="danger" disabled={busy || !permission.complete || !!permission.blockedBy.length} onPress={renameOrRemove} />
            <FullButton label="取消" tone="secondary" onPress={back} />
          </>}
          {page.kind === "archive" && <ArchivePreview info={page.info} plan={page.plan} pinned={page.pinned} now={manager.now()}
            busy={busy} preview={preview} archive={archive} back={back} />}
          {receipt && <>
            {(Object.keys(results) as (keyof typeof results)[]).map(result => <CountRow key={result} label={results[result]}
              count={receipt.counts[result]} highlight={result === "archived"} />)}
            <Hint style={styles.message}>{`${states[receipt.state]} · 预览时 ${receipt.unarchivedAtPreview} 个未归档`}</Hint>
          </>}
          {pending && <>
            <View style={[styles.warning, { backgroundColor: colors.v2Sand }]}>
              <AlertCircleIcon color={colors.v2Amber} />
              <Text style={text(fonts.small, { color: colors.v2Amber, flex: 1 })}>
                {`${actions[pending.action]}结果待核实。只查询原操作，不重复${actions[pending.action]}。`}
              </Text>
            </View>
            <FullButton label="核对原操作" disabled={busy} onPress={check} />
          </>}
          {retryable && <FullButton label="重新预览未归档会话" tone="secondary" disabled={busy} onPress={() => preview(false)} />}
          {(receipt || pending) && <FullButton label="返回" tone={retryable || pending ? "secondary" : "primary"} onPress={back} />}
          {receipt?.items.map(item => <Hint key={item.sessionId} style={styles.message}>
            {`${item.sessionId} · ${results[item.result]}${item.reason ? ` · ${reasons[item.reason]}` : ""}`}</Hint>)}
          {page.kind === "receipt" && page.receipt.nextCursor && <FullButton label="下一页明细" tone="secondary" disabled={busy}
            onPress={() => void run(async current => {
              const next = await manager.archivePage(page.receipt);
              if (current()) setPage({ ...page, receipt: next });
            })} />}
        </>}
      </ScrollView>}
  </CodexSheet>;
}

function MenuRow({ icon, title, disabled, danger, onPress }: {
  icon: ReactElement; title: string; disabled: boolean; danger?: boolean; onPress: () => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return <Pressable accessibilityRole="button" accessibilityLabel={title} disabled={disabled} onPress={onPress}
    style={({ pressed }) => [styles.row, styles.menu, { borderBottomColor: colors.hairline }, pressed && { backgroundColor: colors.bgRow }]}>
    {icon}
    <Text style={text(fonts.body, { color: danger ? colors.danger : colors.text, weight: "600", flex: 1 })}>{title}</Text>
    <ChevronRightIcon size={16} color={colors.textSecondary} />
  </Pressable>;
}

function FullButton({ label, tone = "primary", disabled = false, onPress }: {
  label: string; tone?: "primary" | "secondary" | "danger"; disabled?: boolean; onPress: () => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const backgroundColor = tone === "primary" ? colors.v2Action : tone === "danger" ? colors.dangerSoft : colors.bgRow;
  const ink = tone === "primary" ? colors.v2ActionInk : tone === "danger" ? colors.danger : colors.text;
  return <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} accessibilityState={{ disabled }} onPress={onPress}
    style={({ pressed }) => [styles.fullButton, { backgroundColor, opacity: disabled ? 0.5 : pressed ? 0.75 : 1 }]}>
    <Text style={text(fonts.body, { color: ink, textAlign: "center", weight: "600" })}>{label}</Text>
  </Pressable>;
}

function CountRow({ label, count, highlight }: { label: string; count: number; highlight?: boolean }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const ink = highlight ? colors.v2Green : colors.text;
  return <View accessible accessibilityLabel={`${label} ${count}`} style={[styles.row, styles.count, { borderBottomColor: colors.hairline }]}>
    <Text style={text(fonts.body, { color: ink, weight: highlight ? "600" : "400", flex: 1 })}>{label}</Text>
    <Text style={text(highlight ? fonts.header : fonts.body, { color: ink, weight: "600", fontVariant: ["tabular-nums"] })}>{count}</Text>
  </View>;
}

function ArchivePreview({ info, plan, pinned, now, busy, preview, archive, back }: {
  info: WorkspaceManagementValue; plan: WorkspaceArchivePreview; pinned?: number; now: number; busy: boolean;
  preview: (pinned: boolean) => void; archive: () => void; back: () => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const ready = archiveReady(info, plan, now);
  const skipped = plan.skippedByReason;
  const pinLabel = pinned ? `包含 ${pinned} 个置顶会话` : "包含置顶会话";
  return <>
    <Hint style={styles.description}>{plan.complete ? `已核对所有分页，共 ${plan.unarchived} 个未归档会话。`
      : `未能核实全部会话或保护条件，目前查到 ${plan.unarchived} 个未归档会话。`}</Hint>
    <CountRow label={plan.complete ? "本次可归档" : "已检查范围内的候选会话"} count={plan.eligible} highlight={plan.complete} />
    {(plan.complete || skipped.active !== undefined) && <CountRow label="进行中，跳过" count={skipped.active ?? 0} />}
    {(plan.complete || skipped.pending !== undefined) && <CountRow label="有审批或提问，跳过" count={skipped.pending ?? 0} />}
    {(plan.complete || skipped.worktree !== undefined) && <CountRow label="可能回收工作树，跳过" count={skipped.worktree ?? 0} />}
    {!!skipped.unknown && <CountRow label="历史状态未知，跳过" count={skipped.unknown} />}
    {!!skipped.access && <CountRow label="权限或归属变化，跳过" count={skipped.access} />}
    {(!!pinned || plan.includePinned) && <Pressable accessibilityRole="checkbox" accessibilityLabel={pinLabel}
      accessibilityState={{ checked: plan.includePinned, disabled: busy }} disabled={busy} onPress={() => preview(!plan.includePinned)}
      style={[styles.row, styles.count, { borderBottomColor: colors.hairline }]}>
      <Text style={text(fonts.body, { color: colors.text, flex: 1 })}>{pinLabel}</Text>
      <View style={[styles.checkbox, { borderColor: plan.includePinned ? colors.v2Action : colors.textSecondary },
        plan.includePinned && { backgroundColor: colors.v2Action }]}>{plan.includePinned && <CheckIcon color={colors.v2ActionInk} />}</View>
    </Pressable>}
    <Hint style={styles.description}>{`保留会话历史，不主动停止任务。${plan.includePinned
      ? "纳入的会话会取消置顶，恢复后不会自动重新置顶。" : "已置顶的会话默认保留。"}`}</Hint>
    {ready ? <FullButton label={`归档 ${plan.eligible} 个会话`} disabled={busy} onPress={archive} /> : <>
      <Hint>{!plan.complete ? "预览不完整，无法提交。" : !plan.eligible ? "没有可安全归档的会话。"
        : !info.actions.archive || !plan.previewId ? "当前电脑仅支持预览，无法安全执行归档。" : "预览已失效。"}</Hint>
      <FullButton label="重新预览" disabled={busy} onPress={() => preview(plan.includePinned)} />
    </>}
    <FullButton label="取消" tone="secondary" onPress={back} />
  </>;
}

function Choice({ title, note, label, all, selected, disabled, managing, onPress }: {
  title: string; note: string; label?: string; all?: boolean; selected: boolean; disabled: boolean; managing?: boolean; onPress: () => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const Icon = all ? ListIcon : FolderIcon;
  return <Pressable accessibilityRole="button" accessibilityLabel={label ?? `${title}，${note}`} accessibilityState={{ selected, disabled }}
    disabled={disabled} onPress={onPress} style={({ pressed }) => [styles.choice, all ? [styles.row, { borderBottomColor: colors.hairline }]
      : { flex: 1 }, pressed && { backgroundColor: colors.bgRow }]}>
    {!managing && <Icon size={20} color={selected ? colors.replyActionInk : colors.textSecondary} />}
    <View style={{ flex: 1, gap: 3 }}>
      <Text style={text(fonts.body, { color: selected ? colors.replyActionInk : colors.text, weight: "600" })}>{title}</Text>
      <Text style={text(fonts.small, { color: colors.textSecondary })}>{note}</Text>
    </View>
    {selected ? <CheckIcon size={20} color={colors.replyActionInk} /> : managing && <MoreIcon color={colors.textSecondary} />}
  </Pressable>;
}

function WorkspaceList({ rows, header, onChoose, disabled, selectedId, hostId, managing, recent, move }: {
  rows: WorkspaceChoice[];
  header: ReactElement;
  onChoose: (row: WorkspaceChoice) => void;
  disabled: boolean;
  selectedId: string | null;
  hostId: string;
  managing: boolean;
  recent: boolean;
  move?: (workspaceId: string, destination: number) => void;
}) {
  const colors = useCodexColors();
  const haptic = useHaptics();
  const heights = useRef(new Map<string, number>()).current;
  const list = useRef<FlatList<WorkspaceChoice>>(null);
  const viewport = useRef({ offset: 0, height: 0, total: 0 });
  const drag = useRef<{ from: number; start: number; order: string[]; heights: number[];
    top?: number; pageY: number; frame?: number } | null>(null);
  const [target, setTarget] = useState<number | null>(null);
  const sortable = !!move && !disabled && rows.length > 1;
  function stop() {
    if (drag.current?.frame !== undefined) cancelAnimationFrame(drag.current.frame);
    drag.current = null;
  }
  function cancel() { stop(); setTarget(null); }
  useEffect(() => {
    if (!sortable) cancel();
    return stop;
  }, [sortable]);

  function update(pageY: number, release: boolean) {
    const source = drag.current;
    if (!source || !sortable || rows.length !== source.order.length || rows.some((item, i) => item.workspaceId !== source.order[i])) return cancel();
    source.pageY = pageY;
    const view = viewport.current;
    const destination = sessionDropTarget(source.heights, source.from, pageY + view.offset - source.start);
    if (release) {
      cancel();
      if (destination !== source.from) move?.(source.order[source.from]!, destination);
      return;
    }
    setTarget(destination);
    // Keep the grip active when a long registry extends beyond the visible rows.
    if (source.frame !== undefined || source.top === undefined || view.height < 90) return;
    const y = pageY - source.top;
    const delta = y < 44 ? -5 : y > view.height - 44 ? 5 : 0;
    const offset = Math.max(0, Math.min(view.total - view.height, view.offset + delta));
    if (!delta || offset === view.offset) return;
    source.frame = requestAnimationFrame(() => {
      if (source !== drag.current) return;
      source.frame = undefined;
      view.offset = offset;
      list.current?.scrollToOffset({ offset, animated: false });
      update(source.pageY, false);
    });
  }

  return <FlatList<WorkspaceChoice> ref={list} data={rows} contentContainerStyle={styles.panel} keyboardShouldPersistTaps="handled" scrollEnabled={target === null}
    removeClippedSubviews={false} onContentSizeChange={(_, height) => { viewport.current.total = height; }}
    onScroll={event => { viewport.current.offset = event.nativeEvent.contentOffset.y; }} scrollEventThrottle={16}
    ListHeaderComponent={header} ListEmptyComponent={<Hint style={styles.message}>{managing ? "这台电脑暂无工作区。" : "没有符合条件的工作区。"}</Hint>}
    keyExtractor={item => JSON.stringify([item.hostId, item.workspaceId])}
    renderItem={({ item, index }) => {
      const selected = item.hostId === hostId && selectedId === item.workspaceId;
      const title = item.title.trim() || item.workspaceId;
      const summary = [`${item.sessionCount} 个会话`, item.runningCount ? `${item.runningCount} 个任务未结束` : undefined].filter(Boolean).join(" · ");
      const label = `${title}，${item.computer}${item.duplicate ? ` · ${item.workspaceId}` : ""} · ${summary}`;
      return <View onLayout={event => heights.set(item.workspaceId, event.nativeEvent.layout.height)}
        style={[styles.row, { borderBottomColor: colors.hairline, backgroundColor: target === index ? colors.v2Tint : "transparent" }]}>
        {sortable && <View accessible accessibilityRole="adjustable" accessibilityLabel={`拖动排序，${label}`}
          accessibilityHint="点按工作区也可使用移动按钮"
          accessibilityActions={[...(index ? [{ name: "decrement", label: "向上移动" }] : []),
            ...(index < rows.length - 1 ? [{ name: "increment", label: "向下移动" }] : [])]}
          onAccessibilityAction={event => {
            if (event.nativeEvent.actionName === "decrement" && index) move(item.workspaceId, index - 1);
            if (event.nativeEvent.actionName === "increment" && index < rows.length - 1) move(item.workspaceId, index + 1);
          }}
          onStartShouldSetResponder={() => true}
          onResponderGrant={event => {
            const { pageY } = event.nativeEvent;
            drag.current = { from: index, pageY, start: pageY + viewport.current.offset, order: rows.map(row => row.workspaceId),
              heights: rows.map(row => heights.get(row.workspaceId) ?? 70) };
            const source = drag.current;
            list.current?.getNativeScrollRef()?.measureInWindow((_, top, _width, height) => {
              if (source === drag.current) { source.top = top; viewport.current.height = height; }
            });
            haptic("light"); setTarget(index);
          }}
          onResponderMove={event => update(event.nativeEvent.pageY, false)} onResponderRelease={event => update(event.nativeEvent.pageY, true)}
          onResponderTerminate={cancel} onResponderTerminationRequest={() => !drag.current} style={styles.grip}>
          <GripIcon size={21} color={drag.current?.from === index ? colors.replyActionInk : colors.textSecondary} />
        </View>}
        <Choice title={item.duplicate ? `${title} · ${item.workspaceId}` : title} note={recent ? `${item.computer} · ${summary}` : summary}
          label={`${managing ? "管理，" : ""}${label}`} selected={selected} managing={managing}
          disabled={disabled || target !== null} onPress={() => onChoose(item)} />
        {target === index && target !== drag.current?.from && <View pointerEvents="none" style={{ position: "absolute", left: 12, right: 12,
          height: 3, backgroundColor: colors.replyActionInk, ...(index > (drag.current?.from ?? index) ? { bottom: 0 } : { top: 0 }) }} />}
      </View>;
    }} />;
}

const styles = StyleSheet.create({
  panel: { paddingHorizontal: metrics.space.xl, paddingTop: 10, paddingBottom: 32 },
  message: { paddingVertical: metrics.space.sm },
  description: { marginTop: 10, marginBottom: metrics.space.lg },
  intro: { flexDirection: "row", alignItems: "center", gap: 7, marginTop: 6 },
  search: { flexDirection: "row", alignItems: "center", paddingLeft: metrics.space.md, borderRadius: 15 },
  field: { minHeight: 44, paddingHorizontal: metrics.space.md, borderRadius: metrics.radius.card },
  nav: { minWidth: 44, minHeight: 44, borderRadius: 10, justifyContent: "center", alignItems: "center", paddingHorizontal: 6 },
  tools: { minHeight: 54, flexWrap: "wrap", columnGap: 10, justifyContent: "space-between" },
  tabs: { flexDirection: "row", flexWrap: "wrap", gap: 3 },
  computer: { flexDirection: "row", alignItems: "center", minHeight: 44, gap: 4, maxWidth: "100%" },
  underline: { position: "absolute", width: 20, height: 3, bottom: 0, borderRadius: 2 },
  menu: { minHeight: 56, paddingVertical: 11, gap: 13 },
  count: { minHeight: 48, paddingVertical: 6, gap: 14 },
  fullButton: { minHeight: 48, marginTop: 10, padding: 10, borderRadius: 14, alignItems: "center", justifyContent: "center" },
  warning: { flexDirection: "row", alignItems: "center", gap: 10, padding: 14, marginVertical: 12, borderRadius: 14 },
  checkbox: { width: 21, height: 21, borderRadius: 3, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  row: { borderBottomWidth: StyleSheet.hairlineWidth, flexDirection: "row", alignItems: "center" },
  choice: { flexDirection: "row", alignItems: "center", minHeight: 70, paddingVertical: 11, gap: 13 },
  grip: { width: 44, alignSelf: "stretch", alignItems: "center", justifyContent: "center", marginLeft: -10, marginRight: 3 },
});
