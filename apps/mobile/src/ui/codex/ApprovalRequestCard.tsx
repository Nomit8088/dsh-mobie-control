import { Text, View } from "react-native";

import { ActionButton, text } from "./Primitives.tsx";
import { metrics, useCodexColors } from "./tokens.ts";

export function ApprovalRequestCard({ toolName, displayReason, commandText, answerable, busy = false, confirming, onConfirmChange, onRespond }: {
  toolName: string;
  displayReason?: string | undefined;
  commandText?: string | undefined;
  answerable: boolean;
  busy?: boolean;
  confirming: boolean;
  onConfirmChange: (confirming: boolean) => void;
  onRespond: (value: "allowed-once" | "rejected") => void;
}) {
  const colors = useCodexColors();
  const muted = text(metrics.font.small, { color: colors.textSecondary });
  return <View style={{ backgroundColor: colors.bgElevated, borderRadius: metrics.radius.card, borderWidth: 1,
    borderColor: colors.border, padding: metrics.space.md, gap: metrics.space.sm }}>
    <Text style={text(metrics.font.body, { weight: "600", color: colors.text })}>{`待审批 · ${toolName}`}</Text>
    {answerable && <>
      {displayReason && <Text style={muted}>{displayReason}</Text>}
      {commandText && <Text selectable style={muted}>{commandText}</Text>}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm }}>
        {confirming ? <>
          <ActionButton label="确认允许一次" variant="primary" disabled={busy} onPress={() => onRespond("allowed-once")} />
          <ActionButton label="取消" onPress={() => onConfirmChange(false)} />
        </> : <ActionButton label="允许一次" disabled={busy} onPress={() => onConfirmChange(true)} />}
        <ActionButton label="拒绝" disabled={busy} onPress={() => onRespond("rejected")} />
      </View>
    </>}
  </View>;
}
