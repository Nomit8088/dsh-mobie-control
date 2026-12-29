import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ActivityIndicator, Animated, Easing, Pressable, View, type ActivityIndicatorProps, type PressableProps, type StyleProp, type ViewStyle } from "react-native";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { getNativeModule } from "../../../modules/dsh-mobile-native/index.ts";
import { ChevronDownIcon, ClockIcon, SyncIcon } from "./icons.tsx";

export const motion = { press: 90, fast: 120, release: 140, normal: 180, page: 240, expressive: 320 } as const;

/** Keep the same footprint when the system or app has disabled movement. */
export function BusyIndicator({ size = "small", color, style, animating = true, sync = false, ...rest }: ActivityIndicatorProps & { sync?: boolean }) {
  const { motionPaused } = useTheme();
  const edge = typeof size === "number" ? size : size === "large" ? 36 : 20;
  if (motionPaused || !animating || sync) {
    const ink = typeof color === "string" ? color : undefined;
    return <View style={[{ width: edge, height: edge, alignItems: "center", justifyContent: "center" }, style]}
      accessibilityRole="progressbar" accessibilityState={{ busy: animating }} {...rest}>
      {animating && (sync ? <SyncMark size={edge} color={ink} still={motionPaused} /> : <ClockIcon size={edge} color={ink} />)}
    </View>;
  }
  return <ActivityIndicator size={size} color={color} style={style} accessibilityRole="progressbar"
    accessibilityState={{ busy: true }} {...rest} />;
}

function SyncMark({ size, color, still }: { size: number; color?: string; still: boolean }) {
  const turn = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (still) return;
    turn.setValue(0);
    const loop = Animated.loop(Animated.timing(turn, {
      toValue: 1, duration: 1400, easing: Easing.linear, useNativeDriver: true, isInteraction: false,
    }));
    loop.start();
    return () => loop.stop();
  }, [still, turn]);
  const mark = <SyncIcon size={size} color={color} />;
  if (still) return mark;
  const rotate = turn.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] });
  return <Animated.View style={{ transform: [{ rotate }] }}>{mark}</Animated.View>;
}

export function useHaptics() {
  const { settings, settingsLoaded } = useTheme();
  const enabled = settingsLoaded && settings.haptics;
  return useCallback((kind: "selection" | "light" | "success" | "error") => {
    if (!enabled) return;
    try {
      void getNativeModule().performHaptic?.(kind).catch(() => undefined);
    } catch { /* Offline previews may have no native module. */ }
  }, [enabled]);
}

export function RotatingChevron({
  expanded,
  collapsedDeg = -90,
  expandedDeg = 0,
  size = 12,
  color,
}: {
  expanded: boolean;
  collapsedDeg?: number;
  expandedDeg?: number;
  size?: number;
  color?: string | undefined;
}) {
  const { reduceMotion } = useTheme();
  const progress = useRef(new Animated.Value(expanded ? 1 : 0)).current;

  useEffect(() => {
    const target = expanded ? 1 : 0;
    if (reduceMotion) {
      progress.setValue(target);
      return;
    }
    const anim = Animated.timing(progress, {
      toValue: target,
      duration: motion.normal,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
      isInteraction: false,
    });
    anim.start();
    return () => anim.stop();
  }, [expanded, progress, reduceMotion]);

  const rotate = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [`${collapsedDeg}deg`, `${expandedDeg}deg`],
  });

  return (
    <Animated.View style={{ transform: [{ rotate }] }}>
      <ChevronDownIcon size={size} color={color} />
    </Animated.View>
  );
}

export function ScalePressable({
  pressedScale = 0.97,
  disabled,
  onPressIn,
  onPressOut,
  style,
  containerStyle,
  children,
  ...rest
}: Omit<PressableProps, "style" | "children"> & {
  pressedScale?: number;
  style?: PressableProps["style"];
  containerStyle?: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  const { reduceMotion } = useTheme();
  const scale = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    if (disabled || reduceMotion) scale.setValue(1);
    return () => scale.stopAnimation();
  }, [disabled, reduceMotion, scale]);
  const animateTo = (toValue: number, duration: number) => {
    if (reduceMotion || disabled) {
      scale.setValue(1);
      return;
    }
    Animated.timing(scale, {
      toValue,
      duration,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
      isInteraction: false,
    }).start();
  };

  return (
    <Animated.View style={[containerStyle, { transform: [{ scale }] }]}>
      <Pressable
        disabled={disabled}
        onPressIn={(event) => {
          animateTo(pressedScale, motion.press);
          onPressIn?.(event);
        }}
        onPressOut={(event) => {
          animateTo(1, motion.release);
          onPressOut?.(event);
        }}
        style={style}
        {...rest}
      >
        {children}
      </Pressable>
    </Animated.View>
  );
}

/**
 * Hairline indeterminate progress track, e.g. under a chat title bar while the
 * connection is being restored. With reduced motion it stays a static tinted line.
 */
export function IndeterminateBar({ active = true, color, trackColor, height = 2 }: {
  active?: boolean;
  color: string;
  trackColor?: string | undefined;
  height?: number;
}) {
  const { motionPaused } = useTheme();
  const [width, setWidth] = useState(0);
  const progress = useRef(new Animated.Value(0)).current;
  const animate = active && !motionPaused && width > 0;

  useEffect(() => {
    if (!animate) {
      progress.setValue(0);
      return;
    }
    progress.setValue(0);
    const loop = Animated.loop(Animated.timing(progress, {
      toValue: 1,
      duration: 1300,
      easing: Easing.inOut(Easing.cubic),
      useNativeDriver: true,
      isInteraction: false,
    }));
    loop.start();
    return () => loop.stop();
  }, [animate, progress]);

  if (!active) return null;
  const segment = Math.max(48, Math.round(width * 0.32));
  const translateX = progress.interpolate({ inputRange: [0, 1], outputRange: [-segment, width] });
  return <View importantForAccessibility="no-hide-descendants" onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
    style={{ height, overflow: "hidden", backgroundColor: trackColor ?? "transparent" }}>
    {motionPaused ? <View style={{ flex: 1, backgroundColor: color, opacity: 0.45 }} />
      : <Animated.View style={{ width: segment, height, borderRadius: height / 2, backgroundColor: color, transform: [{ translateX }] }} />}
  </View>;
}

export function PulseView({
  active = true,
  minOpacity = 0.35,
  duration = 900,
  iterations = -1,
  style,
  children,
}: {
  active?: boolean;
  minOpacity?: number;
  duration?: number;
  iterations?: number;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  const { motionPaused } = useTheme();
  const opacity = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    if (!active || motionPaused) {
      opacity.setValue(1);
      return;
    }
    opacity.setValue(1);
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, {
          toValue: minOpacity,
          duration,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
          isInteraction: false,
        }),
        Animated.timing(opacity, {
          toValue: 1,
          duration,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
          isInteraction: false,
        }),
      ]),
      { iterations },
    );
    loop.start();
    return () => loop.stop();
  }, [active, duration, iterations, minOpacity, motionPaused, opacity]);

  return <Animated.View style={[style, { opacity }]}>{children}</Animated.View>;
}
