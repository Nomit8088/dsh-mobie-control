/**
 * A measured keyboard viewport for screens with an absolutely positioned footer.
 * Keep the measured outer view untouched: Android adjustResize may already have
 * consumed some/all of the IME inset. Only shrink the inner containing block by
 * the remaining overlap, so its absolute bottom follows the keyboard on both
 * edge-to-edge Android and iOS, without double-counting native window resize.
 */
import { useCallback, useEffect, useRef, useState, type ComponentRef, type ReactNode } from "react";
import { Keyboard, Platform, View, type KeyboardEvent, type KeyboardMetrics } from "react-native";

export function KeyboardViewport({ children }: { children: ReactNode }) {
  const viewport = useRef<ComponentRef<typeof View>>(null);
  const keyboard = useRef<KeyboardMetrics | undefined>(Keyboard.metrics() ?? undefined);
  const measurement = useRef(0);
  const [overlap, setOverlap] = useState(0);

  const measureOverlap = useCallback(() => {
    const revision = ++measurement.current;
    if (keyboard.current === undefined) {
      setOverlap(0);
      return;
    }
    viewport.current?.measureInWindow((x, y, width, height) => {
      const frame = keyboard.current;
      // Ignore measurements superseded by a layout/frame change or unmount.
      if (revision !== measurement.current || frame === undefined) return;
      const intersects = frame.height > 0 && x < frame.screenX + frame.width && x + width > frame.screenX;
      // Window coordinates include the actual header/card offsets; keyboard
      // height alone would over-lift a resized window or a shorter viewport.
      setOverlap(intersects ? Math.min(height, Math.max(0, y + height - frame.screenY)) : 0);
    });
  }, []);

  useEffect(() => {
    const show = (event: KeyboardEvent) => {
      keyboard.current = event.endCoordinates;
      if (Platform.OS === "ios") Keyboard.scheduleLayoutAnimation(event);
      measureOverlap();
    };
    const hide = (event: KeyboardEvent) => {
      keyboard.current = undefined;
      if (Platform.OS === "ios") Keyboard.scheduleLayoutAnimation(event);
      measureOverlap();
    };
    const subscriptions = Platform.OS === "ios"
      ? [
          Keyboard.addListener("keyboardWillShow", show),
          Keyboard.addListener("keyboardWillChangeFrame", show),
          Keyboard.addListener("keyboardWillHide", hide),
        ]
      : [Keyboard.addListener("keyboardDidShow", show), Keyboard.addListener("keyboardDidHide", hide)];
    // A route can mount while an input on the preceding route still owns focus.
    keyboard.current = Keyboard.metrics() ?? undefined;
    measureOverlap();
    return () => {
      ++measurement.current;
      subscriptions.forEach((subscription) => subscription.remove());
    };
  }, [measureOverlap]);

  return (
    <View ref={viewport} collapsable={false} onLayout={measureOverlap} style={{ flex: 1 }}>
      <View style={{ flex: 1, marginBottom: overlap }}>{children}</View>
    </View>
  );
}
