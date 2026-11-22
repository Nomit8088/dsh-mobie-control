import { useEffect, useState, type ReactNode } from "react";
import { Animated, Easing, Image, View } from "react-native";

import whaleMaid from "../../../assets/brand/whale-maid.png";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { sessionAvatarRing, type SessionAvatarStatus } from "./session-avatar-status.ts";

function LiveAvatarPulse({ children }: { children: ReactNode }) {
  const [progress] = useState(() => new Animated.Value(0));
  useEffect(() => {
    const animation = Animated.loop(Animated.timing(progress, {
      toValue: 1, duration: 2700, easing: Easing.linear, useNativeDriver: true, isInteraction: false,
    }));
    animation.start();
    return () => animation.stop();
  }, [progress]);
  const scale = progress.interpolate({ inputRange: [0, 0.25, 0.5, 0.75, 1], outputRange: [1, 1.012, 1.04, 1.012, 1] });
  return <Animated.View style={{ transform: [{ scale }] }}>{children}</Animated.View>;
}

/** The surrounding status text or reply name supplies the accessible label. */
export function SessionAvatar({ status, variant = "header" }: { status: SessionAvatarStatus; variant?: "header" | "reply" }) {
  const { resolvedScheme, reduceMotion } = useTheme();
  const reply = variant === "reply";
  const size = reply ? 20 : 28;
  const borderWidth = reply ? 1 : 2;
  const iconSize = size - 2 * borderWidth;
  const ringStatus = reply ? "history" : status;
  const avatar = (
    <View accessible={false} importantForAccessibility="no-hide-descendants"
      style={{ width: size, height: size, borderRadius: size / 2, borderWidth,
        borderColor: sessionAvatarRing(ringStatus, resolvedScheme),
        borderStyle: ringStatus === "connecting" || ringStatus === "disconnected" ? "dashed" : "solid",
        alignItems: "center", justifyContent: "center" }}>
      <Image source={whaleMaid} resizeMode="contain" style={{ width: iconSize, height: iconSize }} />
    </View>
  );
  if (!reply && !reduceMotion && (status === "searching" || status === "thinking" || status === "processing")) {
    return <LiveAvatarPulse>{avatar}</LiveAvatarPulse>;
  }
  return avatar;
}
