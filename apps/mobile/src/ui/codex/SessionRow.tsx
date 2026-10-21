/**
 * Draggable session row for the home screen
 * (docs/handoff/2026-10-21-session-organization.md §4.3, §4.4).
 *
 * The card keeps its v1 anatomy — title, badges, relative time, chevron — and
 * adds a six-dot grip on the left. The grip is the *only* drag origin: a tap
 * opens the session action sheet, a ≈250 ms hold starts reordering. Dragging uses
 * React Native's core `PanResponder` + `Animated`; the project deliberately ships
 * no gesture-handler / reanimated dependency.
 *
 * The card meta line is relative time only — the working directory was removed
 * (诉求 5) but stays searchable through `filterSessions`.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Animated, PanResponder, Pressable, Text, View, type StyleProp, type ViewStyle } from "react-native";

import type { SessionSummary } from "@dsh-mobile/protocol";

import { formatRelativeTime, sessionTitle } from "../../store/logic.ts";
import { ChevronRightIcon, GripIcon } from "./icons.tsx";
import { Badge, ListRow, text } from "./Primitives.tsx";
import { isArchivedSession, dropTargetIndex } from "./session-organization.ts";
import { metrics, useCodexColors } from "./tokens.ts";

/**
 * Row pitch used until a row reports its layout. Only the reorder preview and
 * the "how many rows did I cross" maths depend on it; the real value arrives
 * with `onLayout`.
 */
export const DEFAULT_SESSION_ROW_STEP = 76;

/** Long-press delay that starts a reorder, per the UI contract. */
export const SESSION_DRAG_HOLD_MS = 250;

/** Movement (px) before an un-held grip counts as a scroll rather than a tap. */
const DRAG_MOVE_THRESHOLD = 4;

/** One in-flight reorder. */
export interface SessionDragSession {
  /** Session being dragged; one drag is active at a time. */
  sessionId: string;
  /** Index the row started at, inside its own workspace group. */
  anchorIndex: number;
  /** Index the row would land on if released now, clamped to the group. */
  targetIndex: number;
  /** Row pitch of the dragged row, used to convert pixels into row slots. */
  rowStep: number;
  /** Vertical displacement of the floating row, in pixels. */
  deltaY: number;
}

export function SessionRow({
  session,
  now,
  active,
  onPress,
  onMenu,
  draggable = false,
  drag = null,
  onDragStart,
  onDragMove,
  onDragEnd,
  onRowFrame,
  index = 0,
  rowCount = 1,
  isPinned = false,
  dragY,
  style,
}: {
  session: SessionSummary;
  now: number;
  active: boolean;
  onPress: () => void;
  /** Opens the session action sheet from the grip. Tapping the grip always works. */
  onMenu?: () => void;
  /**
   * Whether long-press dragging is available for this row. False while a search
   * query is active, or when the host does not advertise `session/reorder`.
   *
   * The grip is rendered either way — it is the session menu's only entry point,
   * so this disables the drag and never the menu (T5-F3).
   */
  draggable?: boolean;
  /** The active drag, whichever row owns it. */
  drag?: SessionDragSession | null;
  onDragStart?: (sessionId: string, anchorIndex: number, rowStep: number) => void;
  onDragMove?: (deltaY: number, targetIndex: number) => void;
  onDragEnd?: (targetIndex: number, anchorIndex: number) => void;
  /** Reports the row's rendered pitch so the screen can turn pixels into slots. */
  onRowFrame?: (sessionId: string, frame: { height: number }) => void;
  /** Position of this row inside its group; the reorder maths needs it. */
  index?: number;
  /** Number of rows in this group, i.e. the drop range. */
  rowCount?: number;
  isPinned?: boolean;
  /** Shared animated value that follows the finger during a drag. */
  dragY?: Animated.Value;
  style?: StyleProp<ViewStyle>;
}) {
  const colors = useCodexColors();
  const dragging = drag !== null && drag.sessionId === session.sessionId;
  // Read from the row itself, never from the active filter mode: a stale row left
  // behind by a failed filter switch must still show as archived (T5-F2).
  const archived = isArchivedSession(session);
  const [height, setHeight] = useState(DEFAULT_SESSION_ROW_STEP);
  // Latest props for the responder, which is created once: PanResponder cannot
  // be re-read, so refs keep it from calling into a stale render.
  const latest = useRef({
    onDragStart,
    onDragMove,
    onDragEnd,
    index,
    sessionId: session.sessionId,
    targetSlotFor: (deltaY: number) => deltaY,
  });
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const draggingRef = useRef(false);
  const longPressFired = useRef(false);
  const startY = useRef(0);
  /** Latest measured pitch, read by the responder (state is a render too late). */
  const stepRef = useRef(DEFAULT_SESSION_ROW_STEP);
  const lastDeltaY = useRef(0);

  useEffect(
    () => () => {
      if (holdTimer.current !== null) clearTimeout(holdTimer.current);
    },
    [],
  );

  // "Rows make way": rows between the dragged row and the drop slot shift by one
  // pitch, in the direction that opens the gap the floating row will land in.
  const shift = (() => {
    if (drag === null || dragging) return 0;
    if (drag.targetIndex > drag.anchorIndex) {
      return index > drag.anchorIndex && index <= drag.targetIndex ? -height : 0;
    }
    if (drag.targetIndex < drag.anchorIndex) {
      return index >= drag.targetIndex && index < drag.anchorIndex ? height : 0;
    }
    return 0;
  })();

  /** Drop slot for a pixel displacement, clamped to this group (handoff §4.4). */
  function targetSlotFor(deltaY: number): number {
    return dropTargetIndex(index, Math.round(deltaY / Math.max(1, stepRef.current)), rowCount);
  }
  latest.current = { onDragStart, onDragMove, onDragEnd, index, sessionId: session.sessionId, targetSlotFor };

  const responder = useMemo(
    () =>
      PanResponder.create({
        // Claim at touch-down so a 250 ms hold can start a reorder before the
        // ScrollView takes over. A tap never moves, so it still resolves to the
        // Pressable's `onPress` and opens the menu.
        onStartShouldSetPanResponder: () => true,
        onStartShouldSetPanResponderCapture: () => false,
        onMoveShouldSetPanResponder: () => false,
        onPanResponderGrant: (event) => {
          draggingRef.current = false;
          longPressFired.current = false;
          lastDeltaY.current = 0;
          startY.current = event.nativeEvent.pageY;
          if (holdTimer.current !== null) clearTimeout(holdTimer.current);
          if (!draggable) return;
          holdTimer.current = setTimeout(() => {
            holdTimer.current = null;
            draggingRef.current = true;
            longPressFired.current = true;
            latest.current.onDragStart?.(latest.current.sessionId, latest.current.index, stepRef.current);
          }, SESSION_DRAG_HOLD_MS);
        },
        onPanResponderMove: (event, gesture) => {
          if (!draggingRef.current) {
            // Real movement before the hold fires means the user is scrolling.
            if (Math.abs(gesture.dy) > DRAG_MOVE_THRESHOLD || Math.abs(gesture.dx) > DRAG_MOVE_THRESHOLD) {
              if (holdTimer.current !== null) {
                clearTimeout(holdTimer.current);
                holdTimer.current = null;
              }
            }
            return;
          }
          lastDeltaY.current = event.nativeEvent.pageY - startY.current;
          latest.current.onDragMove?.(lastDeltaY.current, latest.current.targetSlotFor(lastDeltaY.current));
        },
        onPanResponderRelease: () => {
          if (holdTimer.current !== null) {
            clearTimeout(holdTimer.current);
            holdTimer.current = null;
          }
          if (!draggingRef.current) return;
          draggingRef.current = false;
          latest.current.onDragEnd?.(latest.current.targetSlotFor(lastDeltaY.current), latest.current.index);
        },
        onPanResponderTerminate: () => {
          if (holdTimer.current !== null) {
            clearTimeout(holdTimer.current);
            holdTimer.current = null;
          }
          if (!draggingRef.current) return;
          draggingRef.current = false;
          // The gesture was taken away: land the row where it started.
          latest.current.onDragEnd?.(latest.current.index, latest.current.index);
        },
      }),
    [draggable],
  );

  /**
   * The grip is rendered for every row: it is the *only* way to reach the session
   * menu, so hiding it while searching would strand pin/rename/fork/archive
   * (T5-F3). Only the long-press drag is conditional, and the hint says which.
   */
  const grip = (
    <Pressable
      {...responder.panHandlers}
      accessibilityRole="button"
      accessibilityLabel={`会话操作：${sessionTitle(session)}`}
      accessibilityHint={draggable ? "点击打开会话菜单，长按并拖动可调整顺序" : "点击打开会话菜单；搜索或宿主不支持时不能拖动排序"}
      hitSlop={6}
      onPress={() => {
        // A completed reorder must not also open the menu.
        if (longPressFired.current) {
          longPressFired.current = false;
          return;
        }
        onMenu?.();
      }}
      style={({ pressed }) => ({
        width: 44,
        minHeight: 44,
        alignSelf: "stretch",
        alignItems: "center",
        justifyContent: "center",
        opacity: pressed && !dragging ? 0.6 : 1,
      })}
    >
      <GripIcon size={16} color={dragging ? colors.textSecondary : colors.textTertiary} />
    </Pressable>
  );

  return (
    <Animated.View
      onLayout={(event) => {
        const next = event.nativeEvent.layout;
        stepRef.current = next.height;
        setHeight(next.height);
        onRowFrame?.(session.sessionId, { height: next.height });
      }}
      style={[
        {
          transform: [{ translateY: dragging && dragY !== undefined ? dragY : shift }],
          zIndex: dragging ? 12 : 0,
          opacity: dragging ? 0.96 : 1,
          backgroundColor: dragging || active ? colors.bgRow : "transparent",
          borderRadius: dragging ? metrics.radius.card : 0,
        },
        dragging
          ? { elevation: 8, shadowColor: "#000000", shadowOpacity: 0.35, shadowRadius: 8, shadowOffset: { width: 0, height: 4 } }
          : null,
        style,
      ]}
    >
      <View style={{ flexDirection: "row", alignItems: "center" }}>
        {grip}
        <View style={{ flex: 1 }}>
          <ListRow
            accessibilityLabel={`打开会话 ${sessionTitle(session)}`}
            onPress={onPress}
            divider={!dragging}
            style={{ paddingLeft: metrics.space.xs }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.md }}>
              <View style={{ flex: 1, gap: 8 }}>
                <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: metrics.space.sm }}>
                  <Text
                    style={text(metrics.font.title, {
                      weight: "600",
                      color: archived ? colors.textTertiary : colors.text,
                      flexShrink: 1,
                    })}
                    numberOfLines={2}
                  >
                    {sessionTitle(session)}
                  </Text>
                  {session.running === true ? <Badge label="运行中" tone="running" /> : null}
                  {active ? <Badge label="当前" tone="idle" /> : null}
                  {archived ? <Badge label="已归档" tone="muted" /> : null}
                </View>
                <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
                  <Text style={text(metrics.font.small, { color: colors.textTertiary })} numberOfLines={1}>
                    {formatRelativeTime(now, session.updatedAt)}
                  </Text>
                  {isPinned ? <Badge label="已置顶" tone="muted" /> : null}
                </View>
              </View>
              <ChevronRightIcon size={13} />
            </View>
          </ListRow>
        </View>
      </View>
    </Animated.View>
  );
}
