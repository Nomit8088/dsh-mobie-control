/**
 * HostSettingsScreen: list and management of all paired computers.
 *
 * Keeps the settings surface scalable: users can see all their computers at a glance,
 * tap into any computer for details & diagnostics, or add a new pairing.
 *
 * The list is also the **only** place where the computer order is edited (需求 1):
 * each row carries a six-dot grip that starts a long-press drag, and the drop is
 * persisted through `reorderHost`. The home screen's chip rail and the drawer list
 * both derive from `state.hosts`, so they follow without any extra wiring.
 */
import { useCallback, useRef, useState } from "react";
import {
  Animated,
  Pressable,
  ScrollView,
  StatusBar,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewInstance,
} from "react-native";

import type { ConnectionPhase } from "../contracts/host.ts";
import type { HostRow as HostRowModel } from "../store/store.ts";
import { useAppStore } from "../store/AppStoreProvider.tsx";
import { hostPlatformLabel, phaseLabel } from "../store/logic.ts";
import { ChevronLeftIcon, ChevronRightIcon, DotIcon, GripIcon, LaptopIcon, PlusIcon } from "../ui/codex/icons.tsx";
import { ActionButton, Badge, Card, text } from "../ui/codex/Primitives.tsx";
import {
  DEFAULT_HOST_ROW_STEP,
  beforeHostIdFromDrop,
  canReorderHosts,
  dropHostTargetIndexFromCenters,
  hostRowPitch,
  hostsHint,
} from "../ui/codex/host-organization.ts";
import { useLongPressDrag } from "../ui/codex/useLongPressDrag.ts";
import { metrics, useCodexColors } from "../ui/codex/tokens.ts";

const TOP_INSET = StatusBar.currentHeight ?? 24;

/**
 * Inter-card spacing of the list below. The content container uses
 * `gap: metrics.space.md`, so a row's **pitch** — the distance to the next row's
 * centre, the room a shifted row must open, and the autoscroll step — is its
 * height plus this gap. Every pixel↔slot conversion reads it through
 * `hostRowPitch()`.
 */
const LIST_GAP = metrics.space.md;

/**
 * Width of the drag grip. 44 matches the platform minimum touch target and the
 * session list's grip, so the same gesture lives in the same place on both.
 */
const GRIP_WIDTH = 44;

/** One in-flight reorder of the computer list. */
interface HostDrag {
  /** Computer being dragged; one drag is active at a time. */
  hostId: string;
  /** Index the row started at. */
  anchorIndex: number;
  /** Index the row would land on if released now, clamped to the list. */
  targetIndex: number;
  /** Row pitch of the dragged row, used to convert pixels into row slots. */
  rowStep: number;
  /** Vertical displacement of the floating row, in pixels. */
  deltaY: number;
}

export function HostSettingsScreen() {
  const colors = useCodexColors();

  const back = useAppStore((state) => state.back);
  const navigate = useAppStore((state) => state.navigate);
  const hosts = useAppStore((state) => state.hosts);
  const currentHostId = useAppStore((state) => state.currentHostId);
  const phase = useAppStore((state) => state.phase);
  const reorderHost = useAppStore((state) => state.reorderHost);
  const startPairingFlow = useAppStore((state) => state.startPairingFlow);

  /**
   * Host rows wrap to two lines, so their pitch is not constant: every slot
   * computation reads the heights the rows measured themselves.
   *
   * A ref, not state: the numbers are only ever consulted inside a gesture and at
   * drag start, and the shift each row renders comes from the drag's captured
   * pitch, so a re-measure has nothing to re-render.
   */
  const heightsRef = useRef<Record<string, number>>({});
  const dragY = useRef(new Animated.Value(0)).current;
  const [drag, setDrag] = useState<HostDrag | null>(null);
  const scrollOffset = useRef(0);
  const scrollView = useRef<ScrollViewInstance | null>(null);

  const draggable = canReorderHosts(hosts.length);

  /** Measured card heights in list order, falling back to the documented pitch. */
  const measureHeights = useCallback(
    () => hosts.map((row) => heightsRef.current[row.binding.hostId] ?? DEFAULT_HOST_ROW_STEP),
    [hosts],
  );

  function recordHeight(hostId: string, height: number): void {
    heightsRef.current[hostId] = height;
  }

  function handleDragStart(hostId: string, anchorIndex: number, rowStep: number): void {
    dragY.setValue(0);
    setDrag({ hostId, anchorIndex, targetIndex: anchorIndex, rowStep, deltaY: 0 });
  }

  function handleDragMove(hostId: string, deltaY: number, targetIndex: number): void {
    dragY.setValue(deltaY);
    setDrag((previous) => (previous === null ? previous : { ...previous, deltaY, targetIndex }));
    // Near either edge of the viewport, pull the list along so a row can be
    // dropped outside the currently visible window. The step is a full row pitch,
    // so the trigger and the nudge scale with the row being dragged.
    const step = Math.max(1, hostRowPitch(heightsRef.current[hostId], LIST_GAP));
    if (deltaY < -step * 2) scrollView.current?.scrollTo({ y: Math.max(0, scrollOffset.current - step / 2), animated: false });
    else if (deltaY > step * 2) scrollView.current?.scrollTo({ y: scrollOffset.current + step / 2, animated: false });
  }

  function handleDragEnd(hostId: string, targetIndex: number, anchorIndex: number): void {
    setDrag(null);
    dragY.setValue(0);
    // Landing back on its own slot sends nothing.
    if (targetIndex === anchorIndex) return;
    const ordered = hosts.map((row) => row.binding.hostId);
    void reorderHost(hostId, beforeHostIdFromDrop(ordered, hostId, targetIndex));
  }

  function onScroll(event: NativeSyntheticEvent<NativeScrollEvent>): void {
    scrollOffset.current = event.nativeEvent.contentOffset.y;
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: TOP_INSET }}>
      {/* Top Header */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          paddingHorizontal: metrics.space.lg,
          paddingVertical: metrics.space.md,
          borderBottomWidth: 1,
          borderBottomColor: colors.hairline,
          gap: metrics.space.md,
        }}
      >
        <Pressable accessibilityRole="button" accessibilityLabel="返回设置" onPress={back} hitSlop={10} style={{ padding: metrics.space.xs }}>
          <ChevronLeftIcon size={18} color={colors.text} />
        </Pressable>
        <View style={{ flex: 1, gap: 1 }}>
          <Text style={text(metrics.font.header, { weight: "600", color: colors.text })}>
            已配对电脑
          </Text>
          <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>
            {hostsHint(hosts.length)}
          </Text>
        </View>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="添加新电脑"
          onPress={() => startPairingFlow("scan")}
          hitSlop={8}
          style={{ padding: metrics.space.xs }}
        >
          <PlusIcon size={18} color={colors.text} />
        </Pressable>
      </View>

      <ScrollView
        ref={scrollView}
        style={{ flex: 1 }}
        // A reorder owns the gesture: the list must not scroll under the finger.
        scrollEnabled={drag === null}
        onScroll={onScroll}
        scrollEventThrottle={16}
        contentContainerStyle={{ padding: metrics.space.lg, gap: metrics.space.md }}
      >
        {hosts.length === 0 ? (
          <Card style={{ alignItems: "center", gap: metrics.space.md, paddingVertical: metrics.space.xxl }}>
            <LaptopIcon size={36} color={colors.textTertiary} />
            <Text style={text(metrics.font.header, { weight: "600", color: colors.text })}>
              尚未配对任何电脑
            </Text>
            <Text style={text(metrics.font.small, { color: colors.textTertiary, textAlign: "center" })}>
              在电脑上运行 DSH 并在插件管理中打开 DSH Mobile bridge，扫描二维码即可添加。
            </Text>
            <ActionButton label="扫码添加电脑" variant="primary" onPress={() => startPairingFlow("scan")} />
          </Card>
        ) : (
          hosts.map((row, index) => (
            <HostOrderRow
              key={row.binding.hostId}
              row={row}
              index={index}
              currentHostId={currentHostId}
              phase={phase}
              draggable={draggable}
              drag={drag}
              dragY={dragY}
              gap={LIST_GAP}
              measureHeights={measureHeights}
              onOpen={() => navigate({ name: "host_detail", hostId: row.binding.hostId })}
              onRowFrame={recordHeight}
              onDragStart={handleDragStart}
              onDragMove={handleDragMove}
              onDragEnd={handleDragEnd}
            />
          ))
        )}

        {hosts.length > 0 ? (
          <View style={{ paddingTop: metrics.space.sm }}>
            <ActionButton
              label="+ 添加新电脑"
              variant="secondary"
              onPress={() => startPairingFlow("scan")}
            />
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
}

/**
 * One paired computer: a grip that reorders, and a body that opens the detail
 * page. A tap on either goes to the detail page — the grip adds no second menu,
 * so the only new affordance dragging introduces is the long press.
 */
function HostOrderRow({
  row,
  index,
  currentHostId,
  phase,
  draggable,
  drag,
  dragY,
  gap,
  measureHeights,
  onOpen,
  onRowFrame,
  onDragStart,
  onDragMove,
  onDragEnd,
}: {
  row: HostRowModel;
  index: number;
  currentHostId: string | null;
  phase: ConnectionPhase;
  draggable: boolean;
  drag: HostDrag | null;
  dragY: Animated.Value;
  gap: number;
  measureHeights: () => number[];
  onOpen: () => void;
  onRowFrame: (hostId: string, height: number) => void;
  onDragStart: (hostId: string, anchorIndex: number, rowStep: number) => void;
  onDragMove: (hostId: string, deltaY: number, targetIndex: number) => void;
  onDragEnd: (hostId: string, targetIndex: number, anchorIndex: number) => void;
}) {
  const colors = useCodexColors();
  const hostId = row.binding.hostId;
  const dragging = drag !== null && drag.hostId === hostId;

  const isCurrent = hostId === currentHostId;
  const isReady = isCurrent ? phase.kind === "ready" : row.online;

  // "Rows make way": removing the dragged card frees its own pitch (its height
  // plus the gap that followed it), so every row between the anchor and the drop
  // slot shifts by that — never by its own height. On a uniform list the two
  // coincide, which is why the session list gets away with one `rowStep`; `drag`
  // already carries the dragged row's pitch.
  const shift = (() => {
    if (drag === null || dragging) return 0;
    if (drag.targetIndex > drag.anchorIndex) {
      return index > drag.anchorIndex && index <= drag.targetIndex ? -drag.rowStep : 0;
    }
    if (drag.targetIndex < drag.anchorIndex) {
      return index >= drag.targetIndex && index < drag.anchorIndex ? drag.rowStep : 0;
    }
    return 0;
  })();

  /**
   * Drop slot for a pixel displacement. Rows are not uniform and the list has a
   * gap, so the gesture is read as "which row centres did this row's centre
   * cross" over measured pitches, then clamped to the list — the variable-height
   * counterpart of the session list's `round(deltaY / rowStep)`.
   */
  function targetSlotFor(deltaY: number): number {
    return dropHostTargetIndexFromCenters(measureHeights(), gap, index, deltaY);
  }

  const { gripProps, pressed: gripPressed } = useLongPressDrag({
    draggable,
    rowId: hostId,
    index,
    // Read through the parent's measurements so the pitch matches the one the
    // drop maths and the other rows' shifts use.
    getRowStep: () => hostRowPitch(measureHeights()[index], gap),
    targetSlotFor,
    // A tap on the grip means the same thing as a tap on the row.
    onTap: onOpen,
    onDragStart,
    onDragMove: (deltaY, targetIndex) => onDragMove(hostId, deltaY, targetIndex),
    onDragEnd: (targetIndex, anchorIndex) => onDragEnd(hostId, targetIndex, anchorIndex),
  });

  /**
   * The grip is a plain `View`, deliberately not a `Pressable`: `Pressable`
   * overwrites the responder props `useLongPressDrag` hands it (see
   * PRESSABLE_RESERVED_KEYS), which would silently kill the drag. The tap and the
   * accessibility activation come from `gripProps` instead.
   */
  const grip = (
    <View
      {...gripProps}
      accessibilityLabel={`调整电脑顺序：${row.binding.hostName}`}
      accessibilityHint={
        draggable ? "长按并拖动可调整这台电脑的顺序，首页的电脑栏会同步；轻点查看详情" : "再配对一台电脑后即可长按拖动排序；点击查看电脑详情"
      }
      style={{
        width: GRIP_WIDTH,
        minHeight: GRIP_WIDTH,
        alignSelf: "stretch",
        alignItems: "center",
        justifyContent: "center",
        opacity: gripPressed && !dragging ? 0.6 : 1,
      }}
    >
      <GripIcon size={16} color={dragging ? colors.textSecondary : colors.textTertiary} />
    </View>
  );

  return (
    <Animated.View
      onLayout={(event) => {
        // The parent owns the measurements: every row reads the same numbers.
        onRowFrame(hostId, event.nativeEvent.layout.height);
      }}
      style={[
        {
          transform: [{ translateY: dragging ? dragY : shift }],
          zIndex: dragging ? 12 : 0,
          opacity: dragging ? 0.96 : 1,
        },
        dragging
          ? { elevation: 8, shadowColor: "#000000", shadowOpacity: 0.35, shadowRadius: 8, shadowOffset: { width: 0, height: 4 } }
          : null,
      ]}
    >
      <View
        style={{
          flexDirection: "row",
          alignItems: "stretch",
          padding: metrics.space.lg,
          paddingLeft: metrics.space.md,
          borderRadius: 14,
          backgroundColor: colors.bgRow,
          borderWidth: 1,
          borderColor: isCurrent ? colors.borderStrong : colors.border,
          gap: metrics.space.sm,
        }}
      >
        {/* The grip is the drag origin; a tap behaves like a tap on the row. */}
        {grip}

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`查看电脑 ${row.binding.hostName} 详情`}
          accessibilityHint="点击打开这台电脑的详情与诊断"
          onPress={onOpen}
          style={({ pressed }) => [
            { flex: 1, flexDirection: "row", alignItems: "center", gap: metrics.space.md },
            pressed ? { opacity: 0.75 } : null,
          ]}
        >
          <View
            style={{
              width: 38,
              height: 38,
              borderRadius: 19,
              backgroundColor: colors.bgElevated,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <LaptopIcon size={18} color={isReady ? colors.online : colors.textSecondary} />
          </View>

          <View style={{ flex: 1, gap: 3 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Text style={text(metrics.font.body, { weight: "600", color: colors.text })} numberOfLines={1}>
                {row.binding.hostName}
              </Text>
              {isCurrent ? <Badge label="当前控制" tone={isReady ? "running" : "idle"} /> : null}
            </View>

            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <DotIcon size={5} color={row.revoked ? colors.danger : isReady ? colors.online : colors.textTertiary} />
              <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>
                {row.revoked ? "已吊销" : isCurrent ? phaseLabel(phase) : row.online ? "在线" : "离线"} · {hostPlatformLabel(row.binding.platform)}
              </Text>
            </View>
          </View>

          <ChevronRightIcon size={14} color={colors.textTertiary} />
        </Pressable>
      </View>
    </Animated.View>
  );
}
