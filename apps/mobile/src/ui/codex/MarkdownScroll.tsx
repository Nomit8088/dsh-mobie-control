import { useRef } from "react";
import type { GestureResponderEvent, ScrollView } from "react-native";

const clamp = (n: number, max: number) => Math.max(0, Math.min(max, n));

/** An inverted Android list can consume nested scroll deltas with the opposite sign.
 * Own the entire drag (including at either boundary) only for a vertically clipped block.
 * Short blocks keep native horizontal scrolling and allow the chat to scroll vertically. */
export function useMarkdownScroll(clipped: boolean, zoom?: (factor: number) => void, doubleTap?: () => void) {
  const vertical = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const horizontal = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const state = useRef({ x: 0, y: 0, width: 0, height: 0, contentWidth: 0, contentHeight: 0,
    lastX: 0, lastY: 0, distance: 0, moved: false, tap: 0 });
  const s = state.current;
  const constrain = () => {
    s.x = clamp(s.x, s.contentWidth - s.width);
    s.y = clamp(s.y, s.contentHeight - s.height);
  };
  const begin = (e: GestureResponderEvent) => {
    const [a, b] = e.nativeEvent.touches;
    if (!a) return;
    s.lastX = a.pageX;
    s.lastY = a.pageY;
    s.distance = b ? Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY) : 0;
    s.moved = !!b;
  };
  const isolate = (event: GestureResponderEvent) => event.stopPropagation();
  return {
    vertical, horizontal,
    viewport: (width: number, height: number) => { s.width = width; s.height = height; constrain(); },
    content: (width: number, height: number) => { s.contentWidth = width; s.contentHeight = height; constrain(); },
    handlers: {
      onTouchStart: isolate, onTouchMove: isolate, onTouchEnd: isolate, onTouchCancel: isolate,
      onStartShouldSetResponder: () => clipped,
      onResponderGrant: () => true,
      onResponderTerminationRequest: () => false,
      onResponderStart: begin,
      onResponderMove: (e: GestureResponderEvent) => {
        const [a, b] = e.nativeEvent.touches;
        if (!a) return;
        if (b) {
          const distance = Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY);
          if (s.distance && zoom && distance > 0) zoom(distance / s.distance);
          s.distance = distance;
          s.moved = true;
          return;
        }
        if (s.distance) { begin(e); s.moved = true; return; }
        const dx = s.lastX - a.pageX, dy = s.lastY - a.pageY;
        if (!s.moved && Math.hypot(dx, dy) < 4) return;
        s.moved = true;
        s.lastX = a.pageX;
        s.lastY = a.pageY;
        s.x += dx;
        s.y += dy;
        constrain();
        horizontal.current?.scrollTo({ x: s.x, animated: false });
        vertical.current?.scrollTo({ y: s.y, animated: false });
      },
      onResponderRelease: () => {
        const now = Date.now();
        if (!s.moved && now - s.tap < 300) { doubleTap?.(); s.tap = 0; }
        else s.tap = s.moved ? 0 : now;
      },
    },
  };
}
