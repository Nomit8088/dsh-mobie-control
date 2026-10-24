/**
 * Shared long-press-to-drag gesture for the App's reorderable lists.
 *
 * Both the home session list (`SessionRow`) and the paired-computer list
 * (`HostSettingsScreen`) drag with the same contract, so the mechanism lives
 * here once: React Native core `PanResponder` + an `Animated.Value` the owning
 * screen shares between rows. The project deliberately ships no gesture-handler /
 * reanimated dependency, so nothing beyond RN core is used.
 *
 * ⚠ The grip must be a plain `View`, **never** a `Pressable`.
 *
 * `Pressable` renders `<View {...restPropsWithDefaults} {...eventHandlers} />`,
 * and `eventHandlers` comes from `Pressability.getEventHandlers()`, which
 * *unconditionally* spreads `onStartShouldSetResponder`, `onResponderGrant`,
 * `onResponderMove`, `onResponderRelease` and `onResponderTerminate`. Those are
 * exactly the keys `PanResponder.panHandlers` uses, so `{...panHandlers}` on a
 * `Pressable` is discarded key by key by the later spread: the hold timer is
 * never armed and the row simply opens. Spreading into a `View` passes the same
 * handlers through untouched. {@link PRESSABLE_RESERVED_KEYS} records the
 * collision so a test can keep it from coming back.
 *
 * Gesture contract:
 * - claim the responder at touch-down, so a hold can win before the ScrollView does;
 * - a ≈250 ms hold starts the drag;
 * - real movement before the hold fires cancels it — the user is scrolling;
 * - while a drag is in flight the gesture refuses to be taken away, so the
 *   ScrollView cannot steal it mid-drag;
 * - release reports the slot derived from the **last** displacement;
 * - a terminated gesture (the system took it away) lands the row where it started;
 * - a press that never became a drag opens the row's own action, so the grip
 *   still taps exactly like the `Pressable` it replaced.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import {
  PanResponder,
  type AccessibilityActionEvent,
  type GestureResponderHandlers,
} from "react-native";

/** Long-press delay that starts a reorder, per the UI contract. */
export const DRAG_HOLD_MS = 250;

/** Movement (px) before an un-held grip counts as a scroll rather than a tap. */
export const DRAG_MOVE_THRESHOLD = 4;

/**
 * The responder props a `Pressable` re-implements internally, overwriting
 * whatever the caller spread into the same slot.
 *
 * This is the intersection of the two RN sources, and it is asserted against
 * them by `test/ui.grip-gesture.test.mjs` rather than trusted:
 * - `PanResponder.panHandlers` (Libraries/Interaction/PanResponder.js) supplies
 *   12 responder props;
 * - `Pressability._createEventHandlers()` (Libraries/Pressability/Pressability.js)
 *   unconditionally spreads its own `responderEventHandlers`;
 * - `Pressable` renders `<View {...restPropsWithDefaults} {...eventHandlers} />`,
 *   so the later spread wins and those 6 keys never reach the drag.
 *
 * A drag surface must therefore be a plain `View`.
 */
export const PRESSABLE_RESERVED_KEYS = [
  "onStartShouldSetResponder",
  "onResponderGrant",
  "onResponderMove",
  "onResponderRelease",
  "onResponderTerminate",
  "onResponderTerminationRequest",
] as const;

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
  /**
   * A press that never became a drag. This is the grip's tap: it opens the row's
   * own action (the session menu, the computer detail page) and fires even when
   * `draggable` is false, so a disabled drag never costs the tap.
   */
  onTap: () => void;
  onDragStart?: (rowId: string, anchorIndex: number, rowStep: number) => void;
  onDragMove?: (deltaY: number, targetIndex: number) => void;
  /** `(targetIndex, anchorIndex)`; an equal pair means "snap back, send nothing". */
  onDragEnd?: (targetIndex: number, anchorIndex: number) => void;
}

export interface LongPressDrag {
  /**
   * Spread onto the grip `View`. Besides the responder bag this carries the
   * accessibility activation, because a bare `View` gets no "activate" action
   * without it — that is what keeps the grip a real button for TalkBack.
   */
  gripProps: GestureResponderHandlers & {
    accessibilityRole?: "button";
    accessibilityActions?: ReadonlyArray<{ name: "activate" }>;
    onAccessibilityAction?: (event: AccessibilityActionEvent) => void;
  };
  /** True while a touch is down on this grip, for the pressed visual. */
  pressed: boolean;
}

export function useLongPressDrag(options: LongPressDragOptions): LongPressDrag {
  const { draggable } = options;
  // Latest props for the responder, which is created once: PanResponder cannot be
  // re-read, so a ref keeps it from calling into a stale render.
  const latest = useRef(options);
  latest.current = options;

  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const draggingRef = useRef(false);
  const startY = useRef(0);
  const lastDeltaY = useRef(0);
  const [pressed, setPressed] = useState(false);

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
        // ScrollView takes over.
        onStartShouldSetPanResponder: () => true,
        onStartShouldSetPanResponderCapture: () => false,
        onMoveShouldSetPanResponder: () => false,
        onPanResponderGrant: (event) => {
          draggingRef.current = false;
          lastDeltaY.current = 0;
          startY.current = event.nativeEvent.pageY;
          setPressed(true);
          clearHold();
          if (!draggable) return;
          holdTimer.current = setTimeout(() => {
            holdTimer.current = null;
            draggingRef.current = true;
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
        // Mid-drag the gesture is ours: yielding here would let the ScrollView
        // steal it and leave the floating row stranded. Idle, we still hand it
        // over so a drag starting on the grip can scroll the list.
        onPanResponderTerminationRequest: () => !draggingRef.current,
        onPanResponderRelease: () => {
          clearHold();
          setPressed(false);
          const current = latest.current;
          if (!draggingRef.current) {
            current.onTap();
            return;
          }
          draggingRef.current = false;
          current.onDragEnd?.(current.targetSlotFor(lastDeltaY.current), current.index);
        },
        onPanResponderTerminate: () => {
          clearHold();
          setPressed(false);
          const current = latest.current;
          if (!draggingRef.current) {
            // The list took an idle press away to scroll: never a tap.
            return;
          }
          draggingRef.current = false;
          // The gesture was taken away: land the row where it started.
          current.onDragEnd?.(current.index, current.index);
        },
      }),
    [draggable],
  );

  const gripProps = useMemo(
    () => ({
      ...responder.panHandlers,
      accessibilityRole: "button" as const,
      accessibilityActions: [{ name: "activate" } as const],
      onAccessibilityAction: (event: AccessibilityActionEvent) => {
        if (event.nativeEvent.actionName === "activate") latest.current.onTap();
      },
    }),
    [responder],
  );

  return { gripProps, pressed };
}
