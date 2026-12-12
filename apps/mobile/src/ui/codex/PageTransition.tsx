import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { Animated, AppState, Easing } from "react-native";
import { getNativeModule } from "../../../modules/dsh-mobile-native/index.ts";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { motion } from "./Motion.tsx";
import { useCodexColors } from "./tokens.ts";

/** Animate the incoming surface only. Never retain a previous account's screen for an exit. */
export function PageTransition({ page, depth, children }: { page: string; depth: number; children: ReactNode }) {
  const { reduceMotion } = useTheme();
  const colors = useCodexColors();
  const previous = useRef({ page, depth });
  const offset = useRef(new Animated.Value(0)).current;
  const preview = depth > 0 && !reduceMotion;
  useEffect(() => {
    if (!preview) return;
    const update = (enabled: boolean) => {
      try { void getNativeModule().setBackPreview?.(enabled).catch(() => undefined); }
      catch { /* No Activity in a browser preview. */ }
    };
    update(AppState.currentState === "active");
    const subscription = AppState.addEventListener("change", state => update(state === "active"));
    return () => { subscription.remove(); update(false); };
  }, [preview]);
  useLayoutEffect(() => {
    const prior = previous.current;
    previous.current = { page, depth };
    if (reduceMotion || page === prior.page) { offset.setValue(0); return; }
    const returning = depth < prior.depth;
    offset.setValue(returning ? -18 : 32);
    const animation = Animated.timing(offset, { toValue: 0, duration: returning ? motion.normal : motion.page,
      easing: Easing.out(Easing.cubic), useNativeDriver: true, isInteraction: false });
    animation.start();
    return () => animation.stop();
  }, [page, depth, reduceMotion, offset]);
  return <Animated.View style={{ flex: 1, backgroundColor: colors.bg, transform: [{ translateX: offset }],
    opacity: offset.interpolate({ inputRange: [-18, 0, 32], outputRange: [0.76, 1, 0.58] }) }}>
    {children}
  </Animated.View>;
}
