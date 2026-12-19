import { cloneElement, useEffect, useRef, useState, type ReactElement } from "react";
import { Pressable, Text, View, type GestureResponderEvent } from "react-native";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { chatZoomPercent } from "../../theme/types.ts";
import { useHaptics } from "./Motion.tsx";
import { text } from "./Primitives.tsx";
import { ChatFontScale, useCodexColors, useCodexFonts } from "./tokens.ts";

function distance({ nativeEvent: { touches } }: GestureResponderEvent) {
  const [a, b] = touches;
  return a && b && touches.length === 2 ? Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY) : 0;
}

interface ChatZoomProps {
  children: ReactElement<{ scrollEnabled?: boolean }>;
  onPinchingChange?: (active: boolean) => void;
}

/** Wrap the transcript FlatList or ScrollView directly so a pinch can pause native scrolling. */
export function ChatZoom({ children, onPinchingChange }: ChatZoomProps) {
  const { settings, setChatZoom } = useTheme();
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const haptic = useHaptics();
  const [preview, setPreview] = useState<number>();
  const [visible, setVisible] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const first = useRef<number | undefined>(undefined);
  const pinch = useRef<{ span: number; start: number; value: number; notify?: ChatZoomProps["onPinchingChange"] } | null>(null);
  const percent = preview ?? settings.chatZoom;
  useEffect(() => () => {
    clearTimeout(timer.current);
    pinch.current?.notify?.(false);
  }, []);

  function hideLater() {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setVisible(false), 2200);
  }
  function finish() {
    first.current = undefined;
    const current = pinch.current;
    if (!current) return;
    pinch.current = null;
    current.notify?.(false);
    if (current.value !== current.start) setChatZoom(current.value);
    setPreview(undefined);
    hideLater();
  }
  function start(event: GestureResponderEvent) {
    const { touches } = event.nativeEvent;
    if (touches.length === 1) {
      first.current = touches[0]!.identifier;
      return;
    }
    // Both touches must bubble from the transcript, excluding isolated viewers.
    if (touches.length !== 2) return finish();
    if (pinch.current || !touches.some(t => t.identifier === first.current)) return;
    const span = distance(event);
    if (span < 12) return;
    clearTimeout(timer.current);
    pinch.current = { span, start: percent, value: percent, notify: onPinchingChange };
    onPinchingChange?.(true);
    setPreview(percent);
    setVisible(true);
  }
  function move(event: GestureResponderEvent) {
    const current = pinch.current;
    if (!current) return;
    const span = distance(event);
    if (!span) return;
    const next = chatZoomPercent(current.start * span / current.span);
    if (next === current.value) return;
    if (next === 100) haptic("selection");
    current.value = next;
    setPreview(next);
  }

  return <View style={{ flex: 1 }} onTouchStart={start} onTouchMove={move} onTouchEnd={finish} onTouchCancel={finish}
    onMoveShouldSetResponderCapture={() => !!pinch.current} onResponderGrant={() => true}
    onResponderTerminationRequest={() => !pinch.current} onResponderTerminate={finish}>
    <ChatFontScale.Provider value={percent / 100}>
      {preview === undefined ? children : cloneElement(children, { scrollEnabled: false })}
    </ChatFontScale.Provider>
    {visible && <View pointerEvents="box-none" style={{ position: "absolute", top: "40%", alignSelf: "center" }}>
      <Pressable disabled={preview !== undefined} accessibilityRole="button" accessibilityLabel={`聊天字号 ${percent}%，点击恢复默认字号`}
        onPress={() => { setChatZoom(100); haptic("selection"); hideLater(); }}
        style={{ minHeight: 44, paddingHorizontal: 18, borderRadius: 22, justifyContent: "center", backgroundColor: colors.text }}>
        <Text style={text(fonts.body, { color: colors.invert, weight: "600" })}>Aa　{percent}%</Text>
      </Pressable>
    </View>}
  </View>;
}
