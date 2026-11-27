import { useEffect, useRef, type ReactNode } from "react";
import { Animated, Easing, Pressable, type PressableProps, type StyleProp, type ViewStyle } from "react-native";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { ChevronDownIcon } from "./icons.tsx";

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
      duration: 180,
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
          animateTo(pressedScale, 90);
          onPressIn?.(event);
        }}
        onPressOut={(event) => {
          animateTo(1, 140);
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

export function PulseView({
  active = true,
  minOpacity = 0.35,
  duration = 900,
  style,
  children,
}: {
  active?: boolean;
  minOpacity?: number;
  duration?: number;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  const { reduceMotion } = useTheme();
  const opacity = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    if (!active || reduceMotion) {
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
    );
    loop.start();
    return () => loop.stop();
  }, [active, duration, minOpacity, opacity, reduceMotion]);

  return <Animated.View style={[style, { opacity }]}>{children}</Animated.View>;
}
