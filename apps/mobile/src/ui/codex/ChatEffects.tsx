import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Animated, Easing, Text, TextInput, View, type ViewStyle } from "react-native";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { incomingMessage, type LiveEdge } from "./chat-feedback.ts";
import { motion } from "./Motion.tsx";
import { text } from "./Primitives.tsx";
import { useCodexColors, useCodexFonts } from "./tokens.ts";

export function useLiveEdge(edge: LiveEdge, away: boolean, revision: string) {
  const previous = useRef(edge);
  const read = useRef(revision);
  const fresh = incomingMessage(previous.current, edge);
  const unread = away && previous.current.scope === edge.scope && read.current !== revision;
  useLayoutEffect(() => {
    if (!away || previous.current.scope !== edge.scope) read.current = revision;
    previous.current = edge;
  });
  return { fresh: away ? undefined : fresh, unread };
}

/** Mount animations are latched once. Streaming text only animates at the
 * waiting → text transition, never on subsequent Markdown updates. */
export function ChatReveal({ children, enter = false, signal, style }: {
  children: ReactNode; enter?: boolean; signal?: string | boolean | number; style?: ViewStyle;
}) {
  const [animated] = useState(enter || signal !== undefined);
  if (!animated) return style ? <View style={style}>{children}</View> : <>{children}</>;
  return <AnimatedReveal enter={enter} signal={signal} style={style}>{children}</AnimatedReveal>;
}

function AnimatedReveal({ children, enter, signal, style }: {
  children: ReactNode; enter: boolean; signal: string | boolean | number | undefined; style: ViewStyle | undefined;
}) {
  const { reduceMotion } = useTheme();
  const [progress] = useState(() => new Animated.Value(enter && !reduceMotion ? 0 : 1));
  const previous = useRef(signal);
  useLayoutEffect(() => {
    const changed = previous.current !== signal;
    previous.current = signal;
    if (reduceMotion) { progress.setValue(1); return; }
    if (!changed && !enter) return;
    if (changed) progress.setValue(0.35);
    const reveal = Animated.timing(progress, { toValue: 1, duration: motion.normal, easing: Easing.out(Easing.cubic),
      useNativeDriver: true, isInteraction: false });
    reveal.start();
    return () => reveal.stop();
  }, [progress, reduceMotion, signal]);
  return <Animated.View style={[style, { opacity: progress, transform: [
    { translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [7, 0] }) },
    { scale: progress.interpolate({ inputRange: [0, 1], outputRange: [0.985, 1] }) },
  ] }]}>{children}</Animated.View>;
}

/** An overlay never changes card layout or remounts an in-progress decision. */
export function CardFocus({ pulse }: { pulse: number }) {
  const colors = useCodexColors();
  const { reduceMotion } = useTheme();
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!pulse) return;
    setVisible(true);
    const timer = setTimeout(() => setVisible(false), 1400);
    return () => clearTimeout(timer);
  }, [pulse]);
  return visible ? <View pointerEvents="none" style={{ position: "absolute", inset: 0 }}>
    <ChatReveal enter={!reduceMotion} style={{ flex: 1, borderColor: colors.warn, borderWidth: 2, borderRadius: 16 }}>{null}</ChatReveal>
  </View> : null;
}

export function ResultLine({ label }: { label: string }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return <ChatReveal enter><Text accessibilityLiveRegion="polite" style={text(fonts.tiny, {
    color: colors.textSecondary, backgroundColor: colors.bgRow, padding: 10, borderRadius: 12,
  })}>{label}</Text></ChatReveal>;
}

export const ComposerInput = Animated.createAnimatedComponent(TextInput);

/** Only animate the measured input, never the IME viewport or transcript. */
export function useComposerHeight(height: number, expanded: boolean) {
  const { reduceMotion } = useTheme();
  const [value] = useState(() => new Animated.Value(height));
  useLayoutEffect(() => {
    if (reduceMotion || expanded) { value.setValue(height); return; }
    const resize = Animated.timing(value, { toValue: height, duration: motion.fast, easing: Easing.out(Easing.cubic),
      useNativeDriver: false, isInteraction: false });
    resize.start();
    return () => resize.stop();
  }, [expanded, height, reduceMotion, value]);
  return reduceMotion ? height : value;
}
