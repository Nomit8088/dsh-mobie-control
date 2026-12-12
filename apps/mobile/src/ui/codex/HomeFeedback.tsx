import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Animated, Easing, LayoutAnimation, Text, View } from "react-native";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { AvatarPortrait } from "../brand/AvatarPortrait.tsx";
import { motion, useHaptics } from "./Motion.tsx";
import { text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

/** Only schedule a layout transition for an explicit local change, never for background refreshes. */
export function useHomeFold() {
  const { reduceMotion } = useTheme();
  const haptic = useHaptics();
  return () => {
    haptic("selection");
    if (!reduceMotion) LayoutAnimation.configureNext({
      duration: motion.normal,
      create: { type: "easeOut", property: "opacity" },
      update: { type: "easeInEaseOut" },
      delete: { type: "easeIn", property: "opacity" },
    });
  };
}

export function HomeSurface({ bots, visible, children }: { bots: boolean; visible: boolean; children: ReactNode }) {
  const { reduceMotion } = useTheme();
  const previous = useRef(bots);
  const progress = useRef(new Animated.Value(1)).current;
  useLayoutEffect(() => {
    const switched = previous.current !== bots;
    previous.current = bots;
    if (!switched || !visible || reduceMotion) {
      progress.setValue(1);
      return;
    }
    progress.setValue(0);
    const animation = Animated.timing(progress, {
      toValue: 1, duration: motion.page, easing: Easing.out(Easing.cubic), useNativeDriver: true, isInteraction: false,
    });
    animation.start();
    return () => animation.stop();
  }, [bots, progress, reduceMotion, visible]);
  return <Animated.View style={{ flex: 1, opacity: progress.interpolate({ inputRange: [0, 1], outputRange: [0.45, 1] }),
    transform: [{ translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [bots ? 14 : -14, 0] }) }] }}>
    {children}
  </Animated.View>;
}

export function HomeLoading({ label }: { label: string }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const delay = setTimeout(() => setShown(true), 200);
    return () => clearTimeout(delay);
  }, []);
  if (!shown) return null;
  return <View accessible accessibilityLabel={label} accessibilityState={{ busy: true }} accessibilityLiveRegion="polite"
    style={{ padding: metrics.space.xl, gap: metrics.space.lg }}>
    <Text style={text(fonts.small, { color: colors.textSecondary })}>{label}</Text>
    {[0.62, 0.48, 0.72].map(width => <View key={width} style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.md }}>
      <View style={{ width: 38, height: 38, borderRadius: 14, backgroundColor: colors.bgRow }} />
      <View style={{ flex: 1, gap: 8 }}>
        <View style={{ height: 13, width: `${width * 100}%`, borderRadius: 7, backgroundColor: colors.bgRow }} />
        <View style={{ height: 9, width: "32%", borderRadius: 5, backgroundColor: colors.bgRow }} />
      </View>
    </View>)}
  </View>;
}

export function HomeEmpty({ title, children }: { title: string; children?: ReactNode }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return <View style={{ alignItems: "center", padding: metrics.space.xl, gap: metrics.space.sm }}>
    <AvatarPortrait preset="whale" size={68} />
    <Text accessibilityRole="header" style={text(fonts.title, { color: colors.text, weight: "600", textAlign: "center" })}>{title}</Text>
    {children}
  </View>;
}
