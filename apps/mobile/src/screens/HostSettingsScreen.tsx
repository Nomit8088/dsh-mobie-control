/** All paired computers, including hidden ones, and their phone-local order. */
import { useEffect, useRef, useState } from "react";
import {
  Animated, Pressable, ScrollView, StatusBar, Switch, Text, View,
  type NativeScrollEvent, type NativeSyntheticEvent, type ScrollViewInstance,
} from "react-native";
import type { ConnectionPhase } from "../contracts/host.ts";
import type { HostRow as HostRowModel } from "../store/store.ts";
import { useAppStore, useAppStoreApi } from "../store/AppStoreProvider.tsx";
import { hostPlatformLabel, phaseLabel } from "../store/logic.ts";
import { ChevronLeftIcon, ChevronRightIcon, DotIcon, GripIcon, LaptopIcon, PlusIcon } from "../ui/codex/icons.tsx";
import { ActionButton, Badge, Card, text } from "../ui/codex/Primitives.tsx";
import { ToastHost } from "../ui/components/ToastHost.tsx";
import {
  DEFAULT_HOST_ROW_STEP, beforeHostIdFromDrop, canReorderHosts,
  dropHostTargetIndexFromCenters, hostRowPitch, hostsHint,
} from "../ui/codex/host-organization.ts";
import { useLongPressDrag } from "../ui/codex/useLongPressDrag.ts";
import { metrics, useCodexColors } from "../ui/codex/tokens.ts";

const TOP_INSET = StatusBar.currentHeight ?? 24;
const LIST_GAP = metrics.space.md;
const GRIP_WIDTH = 44;
const orderedBindings = (rows: readonly HostRowModel[]): string => JSON.stringify(rows.map(({ binding }) => [binding.hostId, binding.bindingId]));
const bindingSet = (rows: readonly HostRowModel[]): string => JSON.stringify(rows.map(({ binding }) => [binding.hostId, binding.bindingId]).sort(([a], [b]) => a!.localeCompare(b!)));
interface HostDrag {
  hostId: string;
  anchorIndex: number;
  targetIndex: number;
  rowStep: number;
  deltaY: number;
  pointerDelta: number;
  pageY?: number;
  startOffset: number;
  scopeKey: string;
  orderedIds: string[];
  heights: number[];
}

export function HostSettingsScreen() {
  const colors = useCodexColors();
  const store = useAppStoreApi();
  const back = useAppStore(state => state.back);
  const navigate = useAppStore(state => state.navigate);
  const hosts = useAppStore(state => state.hosts);
  const currentHostId = useAppStore(state => state.currentHostId);
  const phase = useAppStore(state => state.phase);
  const reorderHost = useAppStore(state => state.reorderHost);
  const setHostVisibility = useAppStore(state => state.setHostVisibility);
  const startPairingFlow = useAppStore(state => state.startPairingFlow);
  const showToast = useAppStore(state => state.showToast);
  const heights = useRef(new Map<string, number>());
  const dragY = useRef(new Animated.Value(0)).current;
  const [drag, setDrag] = useState<HostDrag | null>(null);
  const active = useRef<HostDrag | null>(null);
  const [pendingOrder, setPendingOrder] = useState<string[] | null>(null);
  const saving = useRef<object | null>(null);
  const visibilityWrites = useRef(new Set<string>());
  const [visibilityBusy, setVisibilityBusy] = useState<string[]>([]);
  const mounted = useRef(false);
  const scrollOffset = useRef(0);
  const scrollView = useRef<ScrollViewInstance | null>(null);
  const viewport = useRef({ top: 0, height: 0, contentHeight: 0 });
  const autoScroll = useRef<ReturnType<typeof setInterval> | null>(null);
  const scopeKey = orderedBindings(hosts);
  const pairs = bindingSet(hosts);
  const currentScope = (): string => orderedBindings(store.getState().hosts);

  function clearDrag(paint = true): void {
    if (autoScroll.current !== null) clearInterval(autoScroll.current);
    autoScroll.current = null;
    active.current = null;
    dragY.setValue(0);
    if (paint && mounted.current) setDrag(null);
  }
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; saving.current = null; clearDrag(false); };
  }, []);
  useEffect(() => {
    if (active.current !== null && active.current.scopeKey !== scopeKey) clearDrag();
  }, [scopeKey]);
  useEffect(() => {
    // A replacement pairing is a new identity, even if it reuses a hostId.
    saving.current = null;
    setPendingOrder(null);
  }, [pairs]);

  const displayed = pendingOrder === null ? hosts : [...hosts].sort((left, right) => pendingOrder.indexOf(left.binding.hostId) - pendingOrder.indexOf(right.binding.hostId));
  const draggable = canReorderHosts(hosts.length) && pendingOrder === null;
  function paint(held: HostDrag): void {
    held.deltaY = held.pointerDelta + scrollOffset.current - held.startOffset;
    held.targetIndex = dropHostTargetIndexFromCenters(held.heights, LIST_GAP, held.anchorIndex, held.deltaY);
    dragY.setValue(held.deltaY);
    setDrag({ ...held });
  }
  function targetFor(deltaY: number): number {
    const held = active.current;
    return held === null ? 0 : dropHostTargetIndexFromCenters(held.heights, LIST_GAP, held.anchorIndex, deltaY + scrollOffset.current - held.startOffset);
  }
  function startDrag(hostId: string, anchorIndex: number, _step: number, pageY?: number): void {
    if (!draggable || saving.current !== null || currentScope() !== scopeKey || hosts[anchorIndex]?.binding.hostId !== hostId) return;
    const measured = hosts.map(row => heights.current.get(`${row.binding.hostId}:${row.binding.bindingId}`) ?? DEFAULT_HOST_ROW_STEP);
    const held: HostDrag = { hostId, anchorIndex, targetIndex: anchorIndex,
      rowStep: hostRowPitch(measured[anchorIndex], LIST_GAP), deltaY: 0, pointerDelta: 0, pageY,
      startOffset: scrollOffset.current, scopeKey, orderedIds: hosts.map(row => row.binding.hostId), heights: measured };
    active.current = held;
    paint(held);
    scrollView.current?.measureInWindow((_x, top, _width, height) => {
      if (active.current === held) viewport.current = { ...viewport.current, top, height };
    });
    autoScroll.current = setInterval(() => {
      if (active.current !== held || currentScope() !== held.scopeKey) { clearDrag(); return; }
      const { top, height, contentHeight } = viewport.current;
      if (held.pageY === undefined || height <= 0) return;
      const bottom = top + height;
      const distance = held.pageY < top + 56 ? held.pageY - top - 56 : held.pageY > bottom - 56 ? held.pageY - bottom + 56 : 0;
      if (distance === 0) return;
      const step = Math.sign(distance) * Math.min(18, Math.max(4, Math.abs(distance) / 4));
      const next = Math.max(0, Math.min(Math.max(0, contentHeight - height), scrollOffset.current + step));
      if (next === scrollOffset.current) return;
      scrollOffset.current = next;
      scrollView.current?.scrollTo({ y: next, animated: false });
      paint(held);
    }, 32);
  }
  function moveDrag(deltaY: number, _target: number, pageY?: number): void {
    const held = active.current;
    if (held === null) return;
    if (currentScope() !== held.scopeKey) { clearDrag(); return; }
    held.pointerDelta = deltaY;
    held.pageY = pageY;
    paint(held);
  }
  async function saveOrder(held: HostDrag): Promise<void> {
    const token = {};
    saving.current = token;
    const ordered = [...held.orderedIds];
    ordered.splice(held.anchorIndex, 1);
    ordered.splice(held.targetIndex, 0, held.hostId);
    setPendingOrder(ordered);
    try {
      const ok = await reorderHost(held.hostId, beforeHostIdFromDrop(held.orderedIds, held.hostId, held.targetIndex));
      if (mounted.current && saving.current === token && bindingSet(store.getState().hosts) === pairs && !ok) {
        showToast("电脑顺序未保存，已恢复原顺序，请重试", "error");
      }
    } catch {
      if (mounted.current && saving.current === token && bindingSet(store.getState().hosts) === pairs) showToast("电脑顺序保存失败，请重试", "error");
    } finally {
      if (saving.current === token) {
        saving.current = null;
        if (mounted.current) setPendingOrder(null);
      }
    }
  }
  function endDrag(targetIndex: number, anchorIndex: number): void {
    const held = active.current;
    clearDrag();
    if (held === null || targetIndex === anchorIndex || currentScope() !== held.scopeKey || held.targetIndex === held.anchorIndex) return;
    void saveOrder(held);
  }
  async function changeVisibility(row: HostRowModel, visible: boolean): Promise<void> {
    const { hostId, bindingId } = row.binding;
    const key = `${hostId}:${bindingId}`;
    if (visibilityWrites.current.has(key) || store.getState().hosts.find(item => item.binding.hostId === hostId)?.binding.bindingId !== bindingId) return;
    visibilityWrites.current.add(key);
    setVisibilityBusy([...visibilityWrites.current]);
    try { await setHostVisibility(hostId, visible); }
    catch { if (mounted.current && store.getState().hosts.find(item => item.binding.hostId === hostId)?.binding.bindingId === bindingId) showToast("显示设置未保存，请重试", "error"); }
    finally {
      visibilityWrites.current.delete(key);
      if (mounted.current) setVisibilityBusy([...visibilityWrites.current]);
    }
  }
  function onScroll(event: NativeSyntheticEvent<NativeScrollEvent>): void {
    scrollOffset.current = event.nativeEvent.contentOffset.y;
    viewport.current.height = event.nativeEvent.layoutMeasurement.height;
    viewport.current.contentHeight = event.nativeEvent.contentSize.height;
    if (active.current !== null) paint(active.current);
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: TOP_INSET }}>
      <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: metrics.space.lg, paddingVertical: metrics.space.md, borderBottomWidth: 1, borderBottomColor: colors.hairline, gap: metrics.space.md }}>
        <Pressable accessibilityRole="button" accessibilityLabel="返回" onPress={back} hitSlop={10} style={{ padding: metrics.space.xs }}><ChevronLeftIcon size={18} color={colors.text} /></Pressable>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={text(metrics.font.header, { weight: "600", color: colors.text })}>电脑管理</Text>
          <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>{pendingOrder !== null ? "正在保存顺序…" : hostsHint(hosts.length)}</Text>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel="添加新电脑" onPress={() => startPairingFlow("scan")} hitSlop={8} style={{ padding: metrics.space.xs }}><PlusIcon size={18} color={colors.text} /></Pressable>
      </View>
      <ScrollView ref={scrollView} style={{ flex: 1 }} scrollEnabled={drag === null} onScroll={onScroll} scrollEventThrottle={16}
        onLayout={event => { viewport.current.height = event.nativeEvent.layout.height; }}
        onContentSizeChange={(_width, height) => { viewport.current.contentHeight = height; }}
        contentContainerStyle={{ padding: metrics.space.lg, gap: LIST_GAP }}>
        <Text style={text(metrics.font.small, { color: colors.textSecondary })}>显示开关只影响首页电脑栏和侧边栏，不会删除配对或断开当前连接。点击电脑查看详情；长按左侧手柄调整顺序。</Text>
        {hosts.length === 0 ? (
          <Card style={{ alignItems: "center", gap: metrics.space.md, paddingVertical: metrics.space.xxl }}>
            <LaptopIcon size={36} color={colors.textTertiary} />
            <Text style={text(metrics.font.header, { weight: "600", color: colors.text })}>尚未配对任何电脑</Text>
            <Text style={text(metrics.font.small, { color: colors.textTertiary, textAlign: "center" })}>在电脑上打开 DSH Mobile bridge，扫描配对二维码即可添加。</Text>
            <ActionButton label="扫码添加电脑" variant="primary" onPress={() => startPairingFlow("scan")} />
          </Card>
        ) : displayed.map((row, index) => (
          <HostOrderRow key={`${row.binding.hostId}:${row.binding.bindingId}`} row={row} index={index} currentHostId={currentHostId} phase={phase}
            draggable={draggable} scopeKey={scopeKey} drag={drag} dragY={dragY}
            visibilityBusy={visibilityBusy.includes(`${row.binding.hostId}:${row.binding.bindingId}`)}
            rowHeight={() => heights.current.get(`${row.binding.hostId}:${row.binding.bindingId}`) ?? DEFAULT_HOST_ROW_STEP}
            resolveTarget={targetFor}
            onOpen={() => navigate({ name: "host_detail", hostId: row.binding.hostId })}
            onVisibility={visible => void changeVisibility(row, visible)}
            onRowFrame={height => { heights.current.set(`${row.binding.hostId}:${row.binding.bindingId}`, height); }}
            onDragStart={startDrag} onDragMove={moveDrag} onDragEnd={endDrag} />
        ))}
        {hosts.length > 0 ? <ActionButton label="+ 添加新电脑" variant="secondary" onPress={() => startPairingFlow("scan")} /> : null}
      </ScrollView>
      <ToastHost />
    </View>
  );
}

function HostOrderRow({ row, index, currentHostId, phase, draggable, scopeKey, drag, dragY, visibilityBusy, rowHeight,
  resolveTarget, onOpen, onVisibility, onRowFrame, onDragStart, onDragMove, onDragEnd }: {
  row: HostRowModel; index: number; currentHostId: string | null; phase: ConnectionPhase; draggable: boolean; scopeKey: string;
  drag: HostDrag | null; dragY: Animated.Value; visibilityBusy: boolean; rowHeight: () => number; resolveTarget: (deltaY: number) => number;
  onOpen: () => void; onVisibility: (visible: boolean) => void; onRowFrame: (height: number) => void;
  onDragStart: (hostId: string, index: number, rowStep: number, pageY?: number) => void;
  onDragMove: (deltaY: number, target: number, pageY?: number) => void; onDragEnd: (target: number, index: number) => void;
}) {
  const colors = useCodexColors();
  const hostId = row.binding.hostId;
  const dragging = drag?.hostId === hostId;
  const isCurrent = hostId === currentHostId;
  const ready = !row.revoked && (isCurrent ? phase.kind === "ready" : row.online);
  const shift = drag === null || dragging ? 0 : drag.targetIndex > drag.anchorIndex
    ? index > drag.anchorIndex && index <= drag.targetIndex ? -drag.rowStep : 0
    : index >= drag.targetIndex && index < drag.anchorIndex ? drag.rowStep : 0;
  const { gripProps, pressed } = useLongPressDrag({ draggable, scopeKey, rowId: hostId, index,
    getRowStep: () => hostRowPitch(rowHeight(), LIST_GAP), targetSlotFor: resolveTarget,
    onTap: onOpen, onDragStart, onDragMove, onDragEnd });
  return (
    <Animated.View onLayout={event => onRowFrame(event.nativeEvent.layout.height)} style={[
      { transform: [{ translateY: dragging ? dragY : shift }], zIndex: dragging ? 12 : 0, opacity: dragging ? 0.96 : 1 },
      dragging ? { elevation: 8, shadowColor: "#000000", shadowOpacity: 0.35, shadowRadius: 8, shadowOffset: { width: 0, height: 4 } } : null,
    ]}>
      <View style={{ flexDirection: "row", alignItems: "stretch", padding: metrics.space.lg, paddingLeft: metrics.space.md,
        borderRadius: 14, backgroundColor: colors.bgRow, borderWidth: 1, borderColor: isCurrent ? colors.borderStrong : colors.border, gap: metrics.space.sm }}>
        <View
          {...gripProps}
          accessibilityLabel={`调整电脑顺序：${row.binding.hostName}`}
          accessibilityHint={draggable ? "长按并拖动排序，轻点查看详情" : "当前不能拖动排序，轻点查看详情"}
          style={{ width: GRIP_WIDTH, minHeight: GRIP_WIDTH, alignSelf: "stretch", alignItems: "center", justifyContent: "center", opacity: pressed && !dragging ? 0.6 : 1 }}>
          <GripIcon size={16} color={dragging ? colors.textSecondary : colors.textTertiary} />
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel={`查看电脑 ${row.binding.hostName} 详情`} accessibilityHint="打开这台电脑的详情与诊断" onPress={onOpen}
          style={({ pressed }) => ({ flex: 1, flexDirection: "row", alignItems: "center", gap: metrics.space.md, opacity: pressed ? 0.75 : 1 })}>
          <LaptopIcon size={20} color={ready ? colors.online : colors.textSecondary} />
          <View style={{ flex: 1, gap: 4 }}>
            <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
              <Text style={text(metrics.font.body, { weight: "600", color: colors.text })} numberOfLines={2}>{row.binding.hostName}</Text>
              {isCurrent ? <Badge label="当前控制" tone={ready ? "running" : "idle"} /> : null}
              {row.binding.hidden === true ? <Badge label="已隐藏" tone="muted" /> : null}
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <DotIcon size={5} color={row.revoked ? colors.danger : ready ? colors.online : colors.textTertiary} />
              <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>{row.revoked ? "已吊销" : isCurrent ? phaseLabel(phase) : row.online ? "在线" : "未连接"} · {hostPlatformLabel(row.binding.platform)}</Text>
            </View>
          </View>
          <ChevronRightIcon size={14} color={colors.textTertiary} />
        </Pressable>
        <View style={{ alignItems: "center", justifyContent: "center", gap: 3 }}>
          <Switch accessibilityLabel={`在首页显示电脑 ${row.binding.hostName}`} accessibilityHint="只改变本手机的电脑列表显示，不会进入详情或断开连接"
            value={row.binding.hidden !== true} disabled={visibilityBusy} onValueChange={onVisibility} />
          <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>{visibilityBusy ? "保存中…" : "首页显示"}</Text>
        </View>
      </View>
    </Animated.View>
  );
}
