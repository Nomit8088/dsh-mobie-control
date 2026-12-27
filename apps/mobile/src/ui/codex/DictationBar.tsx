import { View } from "react-native";
import type { SpeechError, SpeechPhase, SpeechSession } from "../../contracts/speech.ts";
import { CheckIcon, MicIcon, WaveIcon } from "./icons.tsx";
import { ActionButton, Hint } from "./Primitives.tsx";
import { metrics, useCodexColors } from "./tokens.ts";

export function dictationErrorMessage(error: SpeechError) {
  if (error === "permission_denied" || error === "permission_blocked") return "未获得录音权限，请检查麦克风权限";
  if (error === "too_long") return "听写结果过长，原草稿已保留";
  if (error === "no_match") return "没有听清，请再试一次";
  return "语音输入未完成，请重试";
}

export function DictationBar({ phase, session }: { phase: SpeechPhase; session: SpeechSession }) {
  const colors = useCodexColors();
  if (phase === "idle") return null;
  const Icon = phase === "transcribing" ? WaveIcon : MicIcon;
  return <View style={{ minHeight: 52, borderRadius: 18, backgroundColor: colors.v2Soft, paddingHorizontal: metrics.space.sm,
    flexDirection: "row", flexWrap: "wrap", gap: metrics.space.xs, alignItems: "center", marginBottom: metrics.space.xs }}>
    <Icon size={21} color={colors.replyActionInk} />
    <Hint accessibilityLiveRegion="polite" style={{ flex: 1, minWidth: 80 }}>
      {phase === "listening" ? "正在听写…" : phase === "transcribing" ? "正在转文字…" : "正在启动听写…"}
    </Hint>
    <ActionButton label="取消听写" size="sm" style={{ minHeight: 44 }} variant="secondary" onPress={() => session.cancel()} />
    {phase === "listening" && <ActionButton label="完成" size="sm" accessibilityLabel="结束听写并识别" icon={<CheckIcon size={16} color={colors.invert} />} variant="primary"
      style={{ minHeight: 44 }} onPress={() => void session.stop()} />}
  </View>;
}
