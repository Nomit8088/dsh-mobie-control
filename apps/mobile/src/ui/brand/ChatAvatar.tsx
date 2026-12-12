import { useEffect, useRef, useState, type ReactNode } from "react";
import { Pressable } from "react-native";

import { useHaptics } from "../codex/Motion.tsx";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { chatAvatarAction, requestAvatarMotion, type AvatarMotionProps, type AvatarMotionRequest, type ChatAvatarSignals } from "./avatar-motion.ts";

export function ChatAvatar({ signals, children }: {
  signals: ChatAvatarSignals;
  children: (motion: AvatarMotionProps) => ReactNode;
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
    <Pressable accessibilityRole="button" accessibilityLabel="让助手头像点头问好" accessible={!reduceMotion}
      disabled={reduceMotion} hitSlop={8} onPress={() => { haptic("light"); setRequest(requestAvatarMotion("greet")); }}>
      {children({ idle: signals.idle && !signals.composing, request })}
    </Pressable>
  );
}
