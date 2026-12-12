import { useLayoutEffect, useRef, useState } from "react";
import { Animated, Easing } from "react-native";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { motion, useHaptics } from "./Motion.tsx";

/** Keep the disabled popover mounted for its exit, even if the parent already cleared the selection. */
export function usePopover<T>(value: T | null) {
  const { reduceMotion } = useTheme();
  const haptic = useHaptics();
  const visible = value !== null;
  const [last, setLast] = useState(value);
  const opacity = useRef(new Animated.Value(0)).current;
  const opened = useRef(false);
  useLayoutEffect(() => { if (value !== null) setLast(value); }, [value]);
  useLayoutEffect(() => {
    if (visible && !opened.current) haptic("light");
    const wasVisible = opened.current;
    opened.current = visible;
    if (reduceMotion || (!visible && !wasVisible)) {
      opacity.setValue(visible ? 1 : 0);
      if (!visible) setLast(null);
      return;
    }
    const animation = Animated.timing(opacity, {
      toValue: visible ? 1 : 0, duration: visible ? motion.normal : motion.fast,
      easing: visible ? Easing.out(Easing.cubic) : Easing.in(Easing.cubic), useNativeDriver: true,
    });
    animation.start(({ finished }) => { if (finished && !visible) setLast(null); });
    return () => animation.stop();
  }, [visible, reduceMotion, haptic, opacity]);
  const scale = opacity.interpolate({ inputRange: [0, 1], outputRange: [0.94, 1] });
  return { target: value ?? (reduceMotion ? null : last), opacity, scale };
}
