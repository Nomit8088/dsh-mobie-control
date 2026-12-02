import { Image, View } from "react-native";

import { normalizeAvatarPreset, type AssistantAvatarPreset } from "../../theme/appearance-identity.ts";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { AvatarPortrait } from "./AvatarPortrait.tsx";
import { ChatAvatar } from "./ChatAvatar.tsx";
import type { AvatarMotionProps, ChatAvatarSignals } from "./avatar-motion.ts";
import { sessionAvatarRing, type SessionAvatarStatus } from "./session-avatar-status.ts";

/** The surrounding status text or reply name supplies the accessible label. */
export function SessionAvatar({ status, variant = "header", presetOverride, motion }: {
  status: SessionAvatarStatus;
  variant?: "header" | "reply";
  presetOverride?: AssistantAvatarPreset;
  motion?: ChatAvatarSignals;
}) {
  const { resolvedScheme, settings, assistantAvatarUri } = useTheme();
  const reply = variant === "reply";
  const size = reply ? 20 : 28;
  const borderWidth = reply ? 1 : 2;
  const iconSize = size - 2 * borderWidth;
  const ringStatus = reply ? "history" : status;
  const preset = normalizeAvatarPreset(presetOverride ?? settings.assistantAvatarPreset, assistantAvatarUri !== null);

  const renderAvatar = (portraitMotion?: AvatarMotionProps) => (
    <View accessible={false} importantForAccessibility="no-hide-descendants"
      style={{ width: size, height: size, borderRadius: size / 2, borderWidth,
        borderColor: sessionAvatarRing(ringStatus, resolvedScheme),
        borderStyle: ringStatus === "connecting" || ringStatus === "disconnected" ? "dashed" : "solid",
        overflow: "hidden",
        alignItems: "center", justifyContent: "center" }}>
      {preset === "custom" ? (
        <Image source={{ uri: assistantAvatarUri ?? undefined }} resizeMode="cover"
          style={{ width: iconSize, height: iconSize, borderRadius: iconSize / 2 }} />
      ) : (
        <AvatarPortrait preset={preset} size={iconSize} motion={portraitMotion} />
      )}
    </View>
  );
  return !reply && motion && preset !== "custom" ? (
    <ChatAvatar signals={motion}>{renderAvatar}</ChatAvatar>
  ) : renderAvatar();
}
