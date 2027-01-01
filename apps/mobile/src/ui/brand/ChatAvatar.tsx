import { useEffect, useRef, useState, type ReactNode } from "react";
import { Pressable } from "react-native";

import { useHaptics } from "../codex/Motion.tsx";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { chatAvatarAction, requestAvatarMotion, type AvatarMotionProps, type AvatarMotionRequest, type ChatAvatarSignals } from "./avatar-motion.ts";

export function ChatAvatar({ signals, children, onOpenSettings, openOnTap }: {
  signals: ChatAvatarSignals;
  children: (motion: AvatarMotionProps) => ReactNode;
  onOpenSettings?: (() => void) | undefined;
  openOnTap?: boolean;
}) {
  const haptic = useHaptics();
  const { reduceMotion } = useTheme();
  const [request, setRequest] = useState<AvatarMotionRequest>();
  const previous = useRef<ChatAvatarSignals | undefined>(undefined);

  useEffect(() => {
    const before = previous.current;
    previous.current = { ...signals, completedTurnId: signals.completedTurnId ?? before?.completedTurnId };
    if (reduceMotion) {
      setRequest(undefined);
      return;
    }
    const action = before ? chatAvatarAction(before, signals) : "greet";
    if (action) setRequest(requestAvatarMotion(action));
  }, [reduceMotion, signals]);

  return (
    <Pressable accessibilityRole="button" accessibilityLabel={openOnTap && onOpenSettings ? "Bot 设置" : reduceMotion && onOpenSettings ? "Bot 头像" : "让助手头像点头问好"}
      accessibilityHint={onOpenSettings && !openOnTap ? "长按打开 Bot 设置" : undefined}
      accessibilityActions={onOpenSettings ? [{ name: "longpress", label: "打开 Bot 设置" }] : undefined}
      onAccessibilityAction={event => { if (event.nativeEvent.actionName === "longpress") onOpenSettings?.(); }}
      accessible={!reduceMotion || !!onOpenSettings} disabled={reduceMotion && !onOpenSettings} hitSlop={8}
      onLongPress={onOpenSettings} delayLongPress={320}
      onPress={openOnTap && onOpenSettings ? onOpenSettings : reduceMotion ? undefined : () => { haptic("light"); setRequest(requestAvatarMotion("greet")); }}>
      {children({ idle: signals.idle && !signals.composing, request })}
    </Pressable>
  );
}
