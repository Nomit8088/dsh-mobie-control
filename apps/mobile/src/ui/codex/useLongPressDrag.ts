/**
 * Shared long-press-to-drag gesture for the App's reorderable lists.
 *
 * Both the home session list (`SessionRow`) and the paired-computer list
 * (`HostSettingsScreen`) drag with the same contract, so the mechanism lives
 * here once: React Native core `PanResponder` + an `Animated.Value` the owning
 * screen shares between rows. The project deliberately ships no gesture-handler /
 * reanimated dependency, so nothing beyond RN core is used.
 *
 * Gesture contract (identical to the behaviour this was extracted from):
 * - claim the responder at touch-down, so a hold can win before the ScrollView does;
 * - a ≈250 ms hold starts the drag;
 * - real movement before the hold fires cancels it — the user is scrolling;
 * - release reports the slot derived from the **last** displacement;
 * - a terminated gesture (the system took it away) lands the row where it started;
 * - a completed drag swallows the tap that follows it, so releasing over the grip
 *   never opens the row's own action.
 */
import { useEffect, useMemo, useRef } from "react";
import { PanResponder, type GestureResponderHandlers } from "react-native";

/** Long-press delay that starts a reorder, per the UI contract. */
export const DRAG_HOLD_MS = 250;

/** Movement (px) before an un-held grip counts as a scroll rather than a tap. */
export const DRAG_MOVE_THRESHOLD = 4;

export interface LongPressDragOptions {
  /** Whether this row may start a drag at all. False disables dragging only. */
  draggable: boolean;
  /** Identity of the row the gesture belongs to; handed back to `onDragStart`. */
  rowId: string;
  /** Position of this row in the list; the drop maths needs it. */
  index: number;
  /** Current row pitch in pixels, read at gesture time (state is a render too late). */
  getRowStep: () => number;
  /** Drop slot for a pixel displacement, clamped to this list. */
  targetSlotFor: (deltaY: number) => number;
  onDragStart?: (rowId: string, anchorIndex: number, rowStep: number) => void;
  onDragMove?: (deltaY: number, targetIndex: number) => void;
  /** `(targetIndex, anchorIndex)`; an equal pair means "snap back, send nothing". */
  onDragEnd?: (targetIndex: number, anchorIndex: number) => void;
}

export interface LongPressDrag {
  /** Spread onto the drag origin (the grip), exactly like a `View` handler bag. */
  panHandlers: GestureResponderHandlers;
  /**
   * True once after a completed drag. Call it from the row's `onPress`: the tap
   * that RN still delivers at the end of a gesture must not also fire the row's
   * own action, and answering clears the flag.
   */
  didDrag: () => boolean;
}

export function useLongPressDrag(options: LongPressDragOptions): LongPressDrag {
  const { draggable } = options;
  // Latest props for the responder, which is created once: PanResponder cannot be
  // re-read, so a ref keeps it from calling into a stale render.
  const latest = useRef(options);
  latest.current = options;

  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const draggingRef = useRef(false);
  const longPressFired = useRef(false);
  const startY = useRef(0);
  const lastDeltaY = useRef(0);

  useEffect(
    () => () => {
      if (holdTimer.current !== null) clearTimeout(holdTimer.current);
    },
    [],
  );

  function clearHold(): void {
    if (holdTimer.current !== null) {
      clearTimeout(holdTimer.current);
      holdTimer.current = null;
    }
  }

  const responder = useMemo(
    () =>
      PanResponder.create({
        // Claim at touch-down so a 250 ms hold can start a reorder before the
        // ScrollView takes over. A tap never moves, so it still resolves to the
        // Pressable's `onPress`.
        onStartShouldSetPanResponder: () => true,
        onStartShouldSetPanResponderCapture: () => false,
        onMoveShouldSetPanResponder: () => false,
        onPanResponderGrant: (event) => {
          draggingRef.current = false;
          longPressFired.current = false;
          lastDeltaY.current = 0;
          startY.current = event.nativeEvent.pageY;
          clearHold();
          if (!draggable) return;
          holdTimer.current = setTimeout(() => {
            holdTimer.current = null;
            draggingRef.current = true;
            longPressFired.current = true;
            const current = latest.current;
            current.onDragStart?.(current.rowId, current.index, current.getRowStep());
          }, DRAG_HOLD_MS);
        },
        onPanResponderMove: (event, gesture) => {
          if (!draggingRef.current) {
            // Real movement before the hold fires means the user is scrolling.
            if (Math.abs(gesture.dy) > DRAG_MOVE_THRESHOLD || Math.abs(gesture.dx) > DRAG_MOVE_THRESHOLD) {
              clearHold();
            }
            return;
          }
          lastDeltaY.current = event.nativeEvent.pageY - startY.current;
          const current = latest.current;
          current.onDragMove?.(lastDeltaY.current, current.targetSlotFor(lastDeltaY.current));
        },
        onPanResponderRelease: () => {
          clearHold();
          if (!draggingRef.current) return;
          draggingRef.current = false;
          const current = latest.current;
          current.onDragEnd?.(current.targetSlotFor(lastDeltaY.current), current.index);
        },
        onPanResponderTerminate: () => {
          clearHold();
          if (!draggingRef.current) return;
          draggingRef.current = false;
          // The gesture was taken away: land the row where it started.
          const current = latest.current;
          current.onDragEnd?.(current.index, current.index);
        },
      }),
    [draggable],
  );

  function didDrag(): boolean {
    if (!longPressFired.current) return false;
    longPressFired.current = false;
    return true;
  }

  return { panHandlers: responder.panHandlers, didDrag };
}
