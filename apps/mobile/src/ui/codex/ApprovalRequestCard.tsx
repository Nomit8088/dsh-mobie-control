import { useState, type ReactNode } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";

import { classifyApprovalRisk, MAX_REJECTION_REASON_CHARS, REJECTION_REASON_PRESETS, type ApprovalRiskLevel } from "../../chat/approval-risk.ts";
import { CardIconTile } from "./FileTypeBadge.tsx";
import { ShieldIcon } from "./icons.tsx";
import { RotatingChevron } from "./Motion.tsx";
import { ActionButton, Badge, Pill, text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export function ApprovalRequestCard({ toolName, displayReason, reason, commandText, diffText, answerable, busy = false, confirming, riskLevel, canRejectWithReason = false, onConfirmChange, onRespond, onRejectWithReason, statusLabel, children }: {
  toolName: string;
  displayReason?: string | undefined;
  reason?: string | undefined;
  commandText?: string | undefined;
  diffText?: string | undefined;
  answerable: boolean;
  busy?: boolean;
  statusLabel?: string | undefined;
  children?: ReactNode;
  confirming: boolean;
  riskLevel?: ApprovalRiskLevel | undefined;
  canRejectWithReason?: boolean | undefined;
  onConfirmChange: (confirming: boolean) => void;
  onRespond: (value: "allowed-once" | "rejected") => void;
  onRejectWithReason?: ((reason: string) => void) | undefined;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [expanded, setExpanded] = useState(false);
  const [rejectingWithReason, setRejectingWithReason] = useState(false);
  const [rejectReason, setRejectReason] = useState("");
  const risk = riskLevel ?? classifyApprovalRisk({ toolName, commandText, diffText, reason, displayReason });
  const showRejectWithReason = Boolean(canRejectWithReason && onRejectWithReason);
  const muted = text(fonts.small, { color: colors.textSecondary, lineHeight: Math.round(fonts.small * 1.45) });
  const command = commandText?.trim();
  const diff = diffText?.trim();
  const extraReason = reason?.trim() && reason.trim() !== displayReason?.trim() ? reason.trim() : undefined;
  const combined = [command, diff].filter(Boolean).join("\n");
  const collapsible = Boolean(command && diff) || combined.length > 160 || combined.split("\n").length > 4;
  const monoBox = {
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.bgRow,
    padding: metrics.space.md,
    gap: metrics.space.xs,
  } as const;
  const monoText = text(fonts.tiny, { color: colors.text, mono: true, lineHeight: Math.round(fonts.tiny * 1.45) });

  return <View style={{ backgroundColor: colors.bgElevated, borderRadius: metrics.radius.card, borderWidth: 1,
    borderColor: colors.borderStrong, padding: metrics.space.md, gap: metrics.space.sm }}>
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: metrics.space.sm }}>
      <CardIconTile size={32} tone="amber">
        <ShieldIcon size={18} color={colors.warn} />
      </CardIconTile>
      <Badge label={statusLabel ?? "待审批"} tone="warn" />
      {answerable && <Badge label={risk === "low" ? "低风险" : "需确认"} tone={risk === "low" ? "online" : "muted"} />}
      <Text style={text(fonts.body, { weight: "600", color: colors.text, flexGrow: 1, flexShrink: 1 })}>{toolName}</Text>
    </View>
    {displayReason?.trim() ? <Text style={muted}>{displayReason.trim()}</Text> : null}
    {extraReason ? <Text style={text(fonts.tiny, { color: colors.textTertiary, lineHeight: Math.round(fonts.tiny * 1.45) })}>{extraReason}</Text> : null}
    {(command || diff) && <View style={{ gap: metrics.space.xs }}>
      {collapsible && <Pressable accessibilityRole="button" accessibilityLabel={expanded ? "收起详情" : "展开完整内容"}
        accessibilityState={{ expanded }} onPress={() => setExpanded((value) => !value)}
        style={({ pressed }) => ({ minHeight: 44, alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: 6, opacity: pressed ? 0.7 : 1 })}>
        <Text style={text(fonts.tiny, { color: colors.textSecondary, weight: "600" })}>
          {expanded ? "收起命令 / 差异" : "展开命令 / 差异"}
        </Text>
        <RotatingChevron expanded={expanded} collapsedDeg={-90} expandedDeg={0} size={10} color={colors.textSecondary} />
      </Pressable>}
      {!collapsible || !expanded ? <View style={monoBox}>
        {command ? <>
          {diff ? <Text style={text(fonts.micro, { color: colors.textTertiary, weight: "600" })}>命令</Text> : null}
          <Text selectable numberOfLines={collapsible ? 4 : undefined} style={monoText}>{command}</Text>
        </> : null}
        {diff ? <>
          {command ? <Text style={text(fonts.micro, { color: colors.textTertiary, weight: "600" })}>变更差异</Text> : null}
          <Text selectable numberOfLines={collapsible ? 4 : undefined} style={monoText}>{diff}</Text>
        </> : null}
      </View> : <ScrollView nestedScrollEnabled style={[monoBox, { maxHeight: 220 }]}>
        <View style={{ gap: metrics.space.sm }}>
          {command ? <View style={{ gap: metrics.space.xs }}>
            {diff ? <Text style={text(fonts.micro, { color: colors.textTertiary, weight: "600" })}>命令</Text> : null}
            <Text selectable style={monoText}>{command}</Text>
          </View> : null}
          {diff ? <View style={{ gap: metrics.space.xs }}>
            {command ? <Text style={text(fonts.micro, { color: colors.textTertiary, weight: "600" })}>变更差异</Text> : null}
            <Text selectable style={monoText}>{diff}</Text>
          </View> : null}
        </View>
      </ScrollView>}
    </View>}
    {answerable ? <View style={{ gap: metrics.space.sm, paddingTop: metrics.space.xs }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm }}>
        {risk === "low" ? (
          <ActionButton label="允许一次" variant="primary" disabled={busy} onPress={() => onRespond("allowed-once")} />
        ) : confirming ? <>
          <ActionButton label="确认允许一次" variant="primary" disabled={busy} onPress={() => onRespond("allowed-once")} />
          <ActionButton label="取消" disabled={busy} onPress={() => onConfirmChange(false)} />
        </> : (
          <ActionButton label="允许一次" disabled={busy} onPress={() => { setRejectingWithReason(false); onConfirmChange(true); }} />
        )}
        <ActionButton label="拒绝" variant="danger" disabled={busy} onPress={() => { setRejectingWithReason(false); onRespond("rejected"); }} />
        {showRejectWithReason && !rejectingWithReason ? (
          <ActionButton label="拒绝并说明" disabled={busy} onPress={() => { onConfirmChange(false); setRejectingWithReason(true); }} />
        ) : null}
      </View>
      {showRejectWithReason && rejectingWithReason ? (
        <View style={{ gap: metrics.space.sm, padding: metrics.space.md, borderRadius: 12, borderWidth: 1,
          borderColor: colors.border, backgroundColor: colors.bgRow }}>
          <Text style={text(fonts.tiny, { color: colors.textSecondary, weight: "600" })}>向 Agent 说明拒绝原因</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.xs }}>
            {REJECTION_REASON_PRESETS.map((preset) => (
              <Pill key={preset} tone={rejectReason.trim() === preset ? "active" : "idle"}
                onPress={busy ? undefined : () => setRejectReason(preset)}>
                <Text style={text(fonts.tiny, { color: colors.text })}>{preset}</Text>
              </Pill>
            ))}
          </View>
          <TextInput
            accessibilityLabel="拒绝原因"
            placeholder="说明拒绝原因或修改建议…"
            placeholderTextColor={colors.textTertiary}
            value={rejectReason}
            onChangeText={setRejectReason}
            editable={!busy}
            multiline
            maxLength={MAX_REJECTION_REASON_CHARS}
            style={{
              minHeight: 72,
              maxHeight: 140,
              textAlignVertical: "top",
              color: colors.text,
              fontSize: fonts.small,
              lineHeight: Math.round(fonts.small * 1.45),
              backgroundColor: colors.bg,
              borderRadius: 10,
              borderWidth: 1,
              borderColor: colors.border,
              padding: metrics.space.sm,
            }}
          />
          <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: metrics.space.sm }}>
            <ActionButton label="取消" size="sm" disabled={busy} onPress={() => setRejectingWithReason(false)} />
            <ActionButton label="拒绝并发送理由" size="sm" variant="danger" disabled={busy || !rejectReason.trim()}
              onPress={() => onRejectWithReason?.(rejectReason.trim())} />
          </View>
        </View>
      ) : null}
    </View> : !statusLabel && <Text style={text(fonts.tiny, { color: colors.textSecondary })}>当前仅可查看，请在电脑端或由会话所有者处理。</Text>}
    {!answerable && statusLabel && rejectingWithReason && !!rejectReason && <Text selectable style={muted}>拒绝说明 · {rejectReason}</Text>}
    {children}
  </View>;
}
