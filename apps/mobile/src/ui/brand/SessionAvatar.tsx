import { useEffect, useState, type ReactNode } from "react";
import { Animated, Easing, Image, Text, View } from "react-native";

import whaleMaid from "../../../assets/brand/whale-maid.png";
import {
  assistantMonogram,
  normalizeAvatarPreset,
  type AssistantAvatarPreset,
} from "../../theme/appearance-identity.ts";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { ChatBubbleIcon, CodeBracketsIcon, SparkIcon } from "../codex/icons.tsx";
import { text } from "../codex/Primitives.tsx";
import { useCodexColors } from "../codex/tokens.ts";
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
export function SessionAvatar({
  status,
  variant = "header",
  presetOverride,
  avatarUriOverride,
  nameOverride,
}: {
  status: SessionAvatarStatus;
  variant?: "header" | "reply";
  presetOverride?: AssistantAvatarPreset | undefined;
  avatarUriOverride?: string | null | undefined;
  nameOverride?: string | undefined;
}) {
  const { resolvedScheme, reduceMotion, settings, assistantAvatarUri } = useTheme();
  const colors = useCodexColors();
  const reply = variant === "reply";
  const size = reply ? 20 : 28;
  const borderWidth = reply ? 1 : 2;
  const iconSize = size - 2 * borderWidth;
  const ringStatus = reply ? "history" : status;
  const resolvedUri = avatarUriOverride !== undefined ? avatarUriOverride : assistantAvatarUri;
  const preset = normalizeAvatarPreset(presetOverride ?? settings.assistantAvatarPreset, resolvedUri !== null);
  const name = nameOverride ?? settings.assistantName;
  const glyphSize = Math.max(11, Math.round(iconSize * 0.62));

  let content: ReactNode;
  if (preset === "custom" && resolvedUri !== null) {
    content = (
      <Image
        source={{ uri: resolvedUri }}
        resizeMode="cover"
        style={{ width: iconSize, height: iconSize, borderRadius: iconSize / 2 }}
      />
    );
  } else if (preset === "spark") {
    content = <SparkIcon size={glyphSize} color={colors.text} />;
  } else if (preset === "code") {
    content = <CodeBracketsIcon size={glyphSize} color={colors.text} />;
  } else if (preset === "bubble") {
    content = <ChatBubbleIcon size={glyphSize} color={colors.text} />;
  } else if (preset === "monogram") {
    content = (
      <Text
        allowFontScaling={false}
        style={text(Math.max(10, Math.round(iconSize * 0.56)), {
          color: colors.text,
          weight: "700",
          includeFontPadding: false,
        })}
      >
        {assistantMonogram(name)}
      </Text>
    );
  } else {
    content = <Image source={whaleMaid} resizeMode="contain" style={{ width: iconSize, height: iconSize }} />;
  }

  const avatar = (
    <View accessible={false} importantForAccessibility="no-hide-descendants"
      style={{ width: size, height: size, borderRadius: size / 2, borderWidth,
        borderColor: sessionAvatarRing(ringStatus, resolvedScheme),
        borderStyle: ringStatus === "connecting" || ringStatus === "disconnected" ? "dashed" : "solid",
        backgroundColor: preset === "whale" ? "transparent" : colors.bgElevated,
        overflow: "hidden",
        alignItems: "center", justifyContent: "center" }}>
      {content}
    </View>
  );
  if (!reply && !reduceMotion && (status === "searching" || status === "thinking" || status === "processing")) {
    return <LiveAvatarPulse>{avatar}</LiveAvatarPulse>;
  }
  return avatar;
}
