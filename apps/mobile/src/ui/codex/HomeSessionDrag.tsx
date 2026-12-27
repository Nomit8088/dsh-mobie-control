import { createContext, useContext, useLayoutEffect, useRef, useState, type ComponentProps } from "react";
import { Animated, AppState, Easing, StyleSheet, View, type FlatListProps } from "react-native";
import type { PlatformBusinessSession } from "../../store/platform-business.ts";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { useHaptics } from "./Motion.tsx";
import { GripIcon } from "./icons.tsx";
import { canMoveSessionBeside, moveSessionInList } from "./session-organization.ts";
import { metrics, useCodexColors } from "./tokens.ts";

type Session = PlatformBusinessSession;
type Frame = { index: number; y: number; height: number };
type Cell = { offset: Animated.Value; frame?: Frame };
type MeasuredRow = { row: Session; frame: Frame };
type Move = NonNullable<ReturnType<typeof moveSessionInList<Session>>>;
type Drag = {
  source: Session;
  start: MeasuredRow;
  pageY: number;
  measured: MeasuredRow[];
  peers: MeasuredRow[];
  target: Session;
  settling: boolean;
  shifted: Map<string, number>;
};
const EMPTY: readonly Session[] = [];

type Options = {
  rows: readonly Session[] | null;
  revision: readonly Session[] | null;
  enabled: boolean;
  canStart: () => boolean;
  onNoTarget: (id: string) => void;
  onDrop: (sessionId: string, beforeSessionId: string | undefined, settled: () => void) => void;
};

export function useHomeSessionDrag(options: Options) {
  const { reduceMotion } = useTheme();
  const haptic = useHaptics();
  const latest = useRef(options);
  latest.current = options;
  const cells = useRef(new Map<string, Cell>()).current;
  const viewport = useRef({ y: 0, height: 0 });
  const gesture = useRef<Drag | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [optimistic, setOptimistic] = useState<{ revision: Options["revision"]; move: Move } | null>(null);
  const rows = (optimistic && optimistic.revision === options.revision ? optimistic.move.rows : options.rows) ?? EMPTY;

  function reset(drag: Drag) {
    if (gesture.current !== drag) return;
    gesture.current = null;
    for (const id of [drag.source.sessionId, ...drag.shifted.keys()]) cells.get(id)?.offset.setValue(0);
    setActiveId(null);
  }
  function cancel() {
    const drag = gesture.current;
    if (drag) reset(drag);
  }
  useLayoutEffect(cancel, [options.revision, options.enabled]);
  useLayoutEffect(() => {
    const subscription = AppState.addEventListener("change", phase => { if (phase !== "active") cancel(); });
    return () => {
      gesture.current = null;
      subscription.remove();
    };
  }, []);

  function start(source: Session, pageY: number) {
    if (gesture.current || !latest.current.enabled || !latest.current.canStart()) return;
    const data = latest.current.rows ?? EMPTY;
    const index = data.indexOf(source);
    const frameAt = (i: number) => {
      const row = data[i];
      const frame = row && cells.get(row.sessionId)?.frame;
      return row && frame?.index === i ? { row, frame } : undefined;
    };
    const origin = frameAt(index);
    if (!origin) return;
    const { y, height } = viewport.current;
    const measured = [origin];
    for (let i = index - 1; i >= 0; i--) {
      const row = frameAt(i);
      if (!row || row.frame.y + row.frame.height <= y) break;
      measured.unshift(row);
    }
    for (let i = index + 1; i < data.length; i++) {
      const row = frameAt(i);
      if (!row || row.frame.y >= y + height) break;
      measured.push(row);
    }
    const peers = measured.filter(row => canMoveSessionBeside(source, row.row));
    if (peers.length < 2) {
      latest.current.onNoTarget(source.sessionId);
      return;
    }
    gesture.current = { source, start: origin, pageY, measured, peers, target: source, settling: false, shifted: new Map() };
    haptic("light");
    setActiveId(source.sessionId);
  }

  function animate(id: string, toValue: number, onDone?: () => void) {
    const offset = cells.get(id)?.offset;
    if (!offset || reduceMotion) {
      offset?.setValue(toValue);
      onDone?.();
      return;
    }
    Animated.timing(offset, { toValue, duration: 150, easing: Easing.out(Easing.cubic), useNativeDriver: true })
      .start(({ finished }) => { if (finished) onDone?.(); });
  }

  function move(pageY: number) {
    const drag = gesture.current;
    if (!drag || drag.settling) return;
    const center = ({ frame }: MeasuredRow) => frame.y + frame.height / 2;
    const origin = center(drag.start);
    const first = drag.peers[0]!;
    const last = drag.peers.at(-1)!;
    const y = Math.max(center(first), Math.min(center(last), origin + pageY - drag.pageY));
    cells.get(drag.source.sessionId)?.offset.setValue(y - origin);
    let target = first.row;
    for (let i = 1; i < drag.peers.length; i++) {
      const next = drag.peers[i]!;
      if (y < (center(drag.peers[i - 1]!) + center(next)) / 2) break;
      target = next.row;
    }
    if (target === drag.target) return;
    haptic("selection");
    drag.target = target;
    const offsets = previewOffsets(drag);
    for (const { row } of drag.measured) {
      const id = row.sessionId;
      if (id === drag.source.sessionId) continue;
      const offset = offsets.get(id) ?? 0;
      if (offset === (drag.shifted.get(id) ?? 0)) continue;
      drag.shifted.set(id, offset);
      animate(id, offset);
    }
  }

  function commit(source: Session, targetId: string, drag?: Drag) {
    const config = latest.current;
    const move = config.enabled && config.canStart() && moveSessionInList(config.rows ?? EMPTY, source, targetId);
    if (drag) reset(drag);
    if (!move) return;
    setOptimistic({ revision: config.revision, move });
    config.onDrop(source.sessionId, move.beforeSessionId, () => setOptimistic(null));
  }

  function release(pageY: number) {
    move(pageY);
    const drag = gesture.current;
    if (!drag || drag.settling) return;
    drag.settling = true;
    animate(drag.source.sessionId, previewOffsets(drag).get(drag.source.sessionId) ?? 0, () => {
      if (gesture.current === drag) commit(drag.source, drag.target.sessionId, drag);
    });
  }

  function step(source: Session, direction: -1 | 1) {
    if (gesture.current) return;
    const peers = latest.current.rows?.filter(row => canMoveSessionBeside(source, row)) ?? [];
    const index = peers.indexOf(source);
    const target = index < 0 ? undefined : peers[index + direction];
    if (target) commit(source, target.sessionId);
  }

  return { rows, cells, activeId, saving: optimistic !== null, start, move, release, cancel, step, isDragging: () => gesture.current !== null,
    onViewport: (height: number) => { viewport.current.height = height; },
    onScroll: (y: number) => { viewport.current.y = y; },
  };
}

function previewOffsets(drag: Drag) {
  const offsets = new Map<string, number>();
  const original = drag.measured.map(({ row }) => row);
  const moved = moveSessionInList(original, drag.source, drag.target.sessionId);
  if (!moved) return offsets;
  const frames = new Map(drag.measured.map(({ row, frame }) => [row.sessionId, frame]));
  let y = drag.measured[0]!.frame.y;
  for (const { sessionId } of moved.rows) {
    const frame = frames.get(sessionId)!;
    offsets.set(sessionId, y - frame.y);
    y += frame.height;
  }
  return offsets;
}

export const HomeSessionDragContext = createContext<ReturnType<typeof useHomeSessionDrag> | null>(null);

type CellProps = ComponentProps<NonNullable<FlatListProps<Session>["CellRendererComponent"]>>;
export function HomeSessionCell({ item, index, onLayout, style, onFocusCapture, children }: CellProps) {
  const drag = useContext(HomeSessionDragContext);
  const colors = useCodexColors();
  const cell = useRef<Cell | null>(null);
  cell.current ??= { offset: new Animated.Value(0) };
  const currentCell = cell.current;
  const cells = drag?.cells;
  const id = item.sessionId;
  useLayoutEffect(() => {
    cells?.set(id, currentCell);
    return () => { if (cells?.get(id) === currentCell) cells.delete(id); };
  }, [cells, id, currentCell]);
  const raised = drag?.activeId === id;
  return <Animated.View onFocusCapture={onFocusCapture} style={[style, { transform: [{ translateY: currentCell.offset }] },
    raised && [styles.raised, { shadowColor: colors.overlay, backgroundColor: colors.bgElevated }]]}
    onLayout={event => {
      const { y, height } = event.nativeEvent.layout;
      currentCell.frame = { index, y, height };
      onLayout?.(event);
    }}>
    {children}
    {raised && <View pointerEvents="none" style={{ position: "absolute", left: 8, right: 8, bottom: 0, height: 2, backgroundColor: colors.replyActionInk }} />}
  </Animated.View>;
}

export function HomeSessionGrip({ row, label, disabled, canMoveUp, canMoveDown }: {
  row: Session;
  label: string;
  disabled: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
}) {
  const drag = useContext(HomeSessionDragContext);
  const colors = useCodexColors();
  const active = drag?.activeId === row.sessionId;
  return <View accessible accessibilityRole="adjustable" accessibilityLabel={`拖拽排序，${label}`} accessibilityState={{ disabled }}
    accessibilityHint="可在同组内调整顺序，长按会话也可上移或下移"
    accessibilityActions={[...(canMoveUp ? [{ name: "decrement", label: "向上移动" }] : []),
      ...(canMoveDown ? [{ name: "increment", label: "向下移动" }] : [])]}
    onAccessibilityAction={event => {
      if (disabled) return;
      if (event.nativeEvent.actionName === "decrement" && canMoveUp) drag?.step(row, -1);
      if (event.nativeEvent.actionName === "increment" && canMoveDown) drag?.step(row, 1);
    }}
    onStartShouldSetResponder={() => !disabled}
    onResponderGrant={event => drag?.start(row, event.nativeEvent.pageY)}
    onResponderMove={event => drag?.move(event.nativeEvent.pageY)}
    onResponderRelease={event => drag?.release(event.nativeEvent.pageY)}
    onResponderTerminationRequest={() => !drag?.activeId}
    onResponderTerminate={() => drag?.cancel()}
    style={[styles.grip, { opacity: disabled ? 0.45 : 1 }]}>
    <GripIcon size={15} color={active ? colors.replyActionInk : colors.textTertiary} />
  </View>;
}

const styles = StyleSheet.create({
  grip: { width: 44, minHeight: 56, alignItems: "center", justifyContent: "center" },
  raised: { zIndex: 2, elevation: 8, backgroundColor: "transparent", borderRadius: metrics.radius.card, shadowOpacity: 0.24, shadowRadius: 12, shadowOffset: { width: 0, height: 6 } },
});
