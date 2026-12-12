import type { GestureResponderEvent } from "react-native";

// A short-lived geometry hint only. Never keep file contents or a reference to the source view.
type Bounds = { x: number; y: number; width: number; height: number };
let origin: (Bounds & { until: number }) | undefined;

export function measurePreviewSource(event: GestureResponderEvent) {
  const hint = { x: event.nativeEvent.pageX, y: event.nativeEvent.pageY, width: 0, height: 0, until: Date.now() + 1000 };
  origin = hint;
  if (typeof event.currentTarget === "number") return;
  event.currentTarget.measureInWindow((x, y, width, height) => {
    if (origin === hint && width > 0 && height > 0) Object.assign(hint, { x, y, width, height });
  });
}

export function takePreviewSource(): Bounds | undefined {
  const hint = origin;
  origin = undefined;
  return hint && hint.until >= Date.now() ? hint : undefined;
}
