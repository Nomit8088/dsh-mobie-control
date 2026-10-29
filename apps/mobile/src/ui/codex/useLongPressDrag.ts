/**
 * Shared long-press reorder responder. Spread gripProps onto a plain View:
 * Pressable overwrites the responder handlers needed to arm the hold.
 *
 * Touch-down owns a snapshot of the row and list scope. Small finger movement
 * tolerates a hold; a scroll, extra finger, scope change, or unmount cancels it
 * without opening the row or committing a reorder. A quick stationary tap and
 * TalkBack activate still open the row when dragging is unavailable.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import {
  PanResponder,
  type AccessibilityActionEvent,
  type GestureResponderHandlers,
  type GestureResponderEvent,
  type PanResponderGestureState,
} from "react-native";

export const DRAG_HOLD_MS = 250;
/** Logical RN pixels: tolerate fingertip jitter while distinguishing a scroll. */
export const DRAG_MOVE_THRESHOLD = 12;

/** RN Pressability replaces these keys; a drag grip must be a plain View. */
export const PRESSABLE_RESERVED_KEYS = [
  "onStartShouldSetResponder",
  "onResponderGrant",
  "onResponderMove",
  "onResponderRelease",
  "onResponderTerminate",
  "onResponderTerminationRequest",
] as const;

export interface LongPressDragOptions {
  /** False disables reorder only; a stationary tap remains available. */
  draggable: boolean;
  rowId: string;
  index: number;
  /** Computer/binding/workspace/list generation; changes cancel a held row. */
  scopeKey?: string;
  getRowStep: () => number;
  targetSlotFor: (deltaY: number) => number;
  onTap: () => void;
  onDragStart?: (rowId: string, anchorIndex: number, rowStep: number, pageY?: number) => void;
  onDragMove?: (deltaY: number, targetIndex: number, pageY?: number) => void;
  /** Equal indices mean cancellation/snap-back, never a reorder. */
  onDragEnd?: (targetIndex: number, anchorIndex: number) => void;
}

export interface LongPressDrag {
  gripProps: GestureResponderHandlers & {
    accessibilityRole?: "button";
    accessibilityActions?: ReadonlyArray<{ name: "activate" }>;
    onAccessibilityAction?: (event: AccessibilityActionEvent) => void;
  };
  pressed: boolean;
}

interface Touch {
  options: LongPressDragOptions;
  rowStep: number;
  startY?: number;
  lastPageY?: number;
  deltaY: number;
  dragging: boolean;
}

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
function pageY(event: GestureResponderEvent): number | undefined {
  const value = event.nativeEvent.pageY;
  return finite(value) ? value : undefined;
}
function multipleTouches(event: GestureResponderEvent, gesture?: PanResponderGestureState): boolean {
  return (event.nativeEvent.touches?.length ?? 0) > 1 || (gesture?.numberActiveTouches ?? 0) > 1;
}

export function useLongPressDrag(options: LongPressDragOptions): LongPressDrag {
  const latest = useRef(options);
  latest.current = options;
  const mounted = useRef(false);
  const touch = useRef<Touch | null>(null);
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [pressed, setPressed] = useState(false);

  function clearHold(): void {
    if (holdTimer.current !== null) clearTimeout(holdTimer.current);
    holdTimer.current = null;
  }
  function current(held: Touch): boolean {
    const value = latest.current;
    return mounted.current && touch.current === held && value.rowId === held.options.rowId &&
      value.index === held.options.index && value.scopeKey === held.options.scopeKey &&
      (!held.options.draggable || value.draggable);
  }
  function cancel(): void {
    clearHold();
    const held = touch.current;
    // Clear ownership before callbacks, which may re-render or unmount the row.
    touch.current = null;
    if (mounted.current) setPressed(false);
    if (held?.dragging) held.options.onDragEnd?.(held.options.index, held.options.index);
  }
  function updatePosition(held: Touch, event: GestureResponderEvent, gesture?: PanResponderGestureState): void {
    const position = pageY(event);
    if (position !== undefined) {
      held.lastPageY = position;
      if (held.startY !== undefined) held.deltaY = position - held.startY;
      else if (finite(gesture?.dy)) held.deltaY = gesture.dy;
    } else if (finite(gesture?.dy)) held.deltaY = gesture.dy;
  }
  function movedBeforeHold(held: Touch, gesture?: PanResponderGestureState): boolean {
    return Math.abs(held.deltaY) > DRAG_MOVE_THRESHOLD ||
      (finite(gesture?.dy) && Math.abs(gesture.dy) > DRAG_MOVE_THRESHOLD) ||
      (finite(gesture?.dx) && Math.abs(gesture.dx) > DRAG_MOVE_THRESHOLD);
  }

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      cancel();
    };
  }, []);
  useEffect(() => {
    const held = touch.current;
    if (held !== null && !current(held)) cancel();
  }, [options.rowId, options.index, options.scopeKey, options.draggable]);

  // Keep the native responder for the entire mounted grip. New touches read
  // latest props; an existing touch always uses its own frozen callbacks/math.
  const responder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onStartShouldSetPanResponderCapture: () => false,
    onMoveShouldSetPanResponder: () => false,
    onPanResponderGrant: (event, gesture) => {
      cancel();
      if (!mounted.current || multipleTouches(event, gesture)) return;
      const snapshot = { ...latest.current };
      const position = pageY(event) ?? (finite(gesture?.y0) ? gesture.y0 : finite(gesture?.moveY) ? gesture.moveY : undefined);
      const measured = snapshot.getRowStep();
      const held: Touch = { options: snapshot, rowStep: finite(measured) && measured > 0 ? measured : 1,
        startY: position, lastPageY: position, deltaY: 0, dragging: false };
      touch.current = held;
      setPressed(true);
      if (!snapshot.draggable) return;
      holdTimer.current = setTimeout(() => {
        holdTimer.current = null;
        if (!current(held)) { cancel(); return; }
        held.dragging = true;
        snapshot.onDragStart?.(snapshot.rowId, snapshot.index, held.rowStep, held.lastPageY);
      }, DRAG_HOLD_MS);
    },
    // RN emits start when another finger joins an already-owned responder.
    onPanResponderStart: (event, gesture) => {
      if (multipleTouches(event, gesture)) cancel();
    },
    onPanResponderMove: (event, gesture) => {
      const held = touch.current;
      if (held === null) return;
      if (!current(held) || multipleTouches(event, gesture)) { cancel(); return; }
      updatePosition(held, event, gesture);
      if (!held.dragging) {
        if (movedBeforeHold(held, gesture)) cancel();
        return;
      }
      held.options.onDragMove?.(held.deltaY, held.options.targetSlotFor(held.deltaY), held.lastPageY);
    },
    onPanResponderTerminationRequest: () => {
      const held = touch.current;
      if (held !== null && !current(held)) cancel();
      return touch.current?.dragging !== true;
    },
    onPanResponderRelease: (event, gesture) => {
      const held = touch.current;
      if (held === null) return;
      if (!current(held) || multipleTouches(event, gesture)) { cancel(); return; }
      updatePosition(held, event, gesture);
      clearHold();
      touch.current = null;
      setPressed(false);
      if (!held.dragging) {
        if (!movedBeforeHold(held, gesture)) held.options.onTap();
        return;
      }
      // Release can be newer than the last move event (coalesced native moves).
      // Publish it for edge-scroll accounting before resolving the final slot.
      held.options.onDragMove?.(held.deltaY, held.options.targetSlotFor(held.deltaY), held.lastPageY);
      held.options.onDragEnd?.(held.options.targetSlotFor(held.deltaY), held.options.index);
    },
    onPanResponderTerminate: cancel,
  }), []);

  const gripProps = useMemo(() => ({
    ...responder.panHandlers,
    accessibilityRole: "button" as const,
    accessibilityActions: [{ name: "activate" } as const],
    onAccessibilityAction: (event: AccessibilityActionEvent) => {
      if (mounted.current && event.nativeEvent.actionName === "activate") latest.current.onTap();
    },
  }), [responder]);

  return { gripProps, pressed };
}
