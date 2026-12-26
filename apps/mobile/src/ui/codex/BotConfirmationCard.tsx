import { CardFocus, ChatReveal } from "./ChatEffects.tsx";
import { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import type { BotConfirmDecision, BotConfirmGrantScope, BotPendingConfirmation } from "@dsh-mobile/protocol";
import { MAX_REJECTION_REASON_CHARS } from "../../chat/approval-risk.ts";
import { BOT_REJECTION_LIMIT } from "../../chat/private-approval.ts";
import { formatBotConfirmation, formatRemainingTtl, getBotConfirmationActions } from "./bot-ui-helpers.ts";
import { CardIconTile } from "./FileTypeBadge.tsx";
import { AlertCircleIcon } from "./icons.tsx";
import { RotatingChevron, useHaptics } from "./Motion.tsx";
import { ActionButton, Badge, Pill, text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

const BOT_REJECTION_PRESETS = [
  "先不执行，仅给我看摘要",
  "调整触发时间或频率",
  "换一个目标来源再试",
] as const;

export interface BotConfirmationCardProps {
  confirmation: BotPendingConfirmation;
  privateChat?: boolean;
  routeChanged?: boolean;
  focusPulse?: number;
  answerable: boolean;
  busy: boolean;
  error?: string;
  onRespond: (decision: BotConfirmDecision) => void;
}

/**
 * Dedicated 6-tuple business confirmation card for remote Bots (D4):
 *  - Natural-language structured key-value summary (replaces raw JSON wall)
 *  - Live remaining TTL countdown based on `confirmation.expiresAt`
 *  - Collapsible raw JSON args for explicit 6-tuple audit
 *  - Mandatory two-step confirmation (never weakens or auto-approves)
 *  - Zero DSH workbench copy leakage
 */
export function BotConfirmationCard({
  confirmation,
  privateChat = false,
  routeChanged,
  focusPulse = 0,
  answerable,
  busy,
  error,
  onRespond,
}: BotConfirmationCardProps) {
  const haptic = useHaptics();
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const previousError = useRef(error);
  useEffect(() => {
    if (error && previousError.current !== error) haptic("error");
    previousError.current = error;
  }, [error, haptic]);
  const [now, setNow] = useState(Date.now);
  const [confirmScope, setConfirmScope] = useState<BotConfirmGrantScope | null>(null);
  const [showRaw, setShowRaw] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [rejectReason, setRejectReason] = useState("");

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);

  const view = useMemo(() => formatBotConfirmation(confirmation), [confirmation]);
  const actions = useMemo(() => getBotConfirmationActions(confirmation), [confirmation]);
  const limit = privateChat ? BOT_REJECTION_LIMIT : MAX_REJECTION_REASON_CHARS;
  const allowTurnGrant = actions.allowTurnGrant && (!privateChat || confirmation.toolName === "bot_computer_exec");
  const ttl = formatRemainingTtl(confirmation.expiresAt, now);
  const canAct = answerable && !ttl.expired && !busy;

  if (routeChanged) return (
    <View style={[styles.card, { backgroundColor: colors.bgElevated, borderColor: colors.warn }]}>
      <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.text })}>
        已改选目标，原预览已失效。请等待新预览。若本轮结束仍未收到，请重新明确委托。
      </Text>
      <ActionButton label="拒绝旧请求" variant="danger" disabled={!canAct} onPress={() => onRespond({ approved: false })} />
      {error ? <Text accessibilityRole="alert" style={text(fonts.tiny, { color: colors.danger })}>{error}</Text> : null}
    </View>
  );

  return (
    <View
      style={[
        styles.card,
        {
          backgroundColor: colors.bgElevated,
          borderColor: ttl.expired ? colors.border : ttl.urgent ? colors.warn : colors.borderStrong,
        },
      ]}
    >
      <View style={styles.header}>
        <CardIconTile size={34} tone="amber">
          <AlertCircleIcon size={16} color={colors.warn} />
        </CardIconTile>
        <Text numberOfLines={2} style={text(fonts.body, { color: colors.text, weight: "600", flex: 1 })}>
          {view.title}
        </Text>
        <Badge label={ttl.label} tone={ttl.expired || ttl.urgent ? "danger" : "warn"} />
      </View>

      {view.summary && view.summary !== view.title ? (
        <Text style={text(fonts.small, { color: colors.textSecondary, lineHeight: Math.round(fonts.small * 1.45) })}>
          {view.summary}
        </Text>
      ) : null}

      {view.rows.length > 0 ? (
        <View style={[styles.kvBox, { backgroundColor: colors.bgRow, borderColor: colors.border }]}>
          {view.rows.map((row, index) => (
            <View key={`${row.label}:${index}`} style={styles.kvRow}>
              <Text style={text(fonts.tiny, { color: colors.textTertiary, flexShrink: 0 })}>{row.label}</Text>
              <Text selectable style={text(fonts.tiny, { color: colors.text, weight: "500", flex: 1, textAlign: "right" })}>
                {row.value}
              </Text>
            </View>
          ))}
        </View>
      ) : null}

      {!privateChat && view.rawJson ? (
        <View style={{ gap: metrics.space.xs }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={showRaw ? "收起原始参数" : "查看原始参数"}
            accessibilityState={{ expanded: showRaw }}
            onPress={() => setShowRaw(value => !value)}
            style={({ pressed }) => [styles.rawToggle, { opacity: pressed ? 0.7 : 1 }]}
          >
            <RotatingChevron expanded={showRaw} collapsedDeg={-90} expandedDeg={0} size={10} color={colors.textTertiary} />
            <Text style={text(fonts.micro, { color: colors.textTertiary, weight: "600" })}>
              {showRaw ? "收起原始参数" : "查看原始参数（6 元组签名核对）"}
            </Text>
          </Pressable>
          {showRaw ? (
            <ScrollView
              nestedScrollEnabled
              style={[styles.rawBox, { backgroundColor: colors.bg, borderColor: colors.border }]}
            >
              <Text selectable style={text(fonts.micro, { color: colors.textSecondary, mono: true, lineHeight: Math.round(fonts.micro * 1.45) })}>
                {view.rawJson}
              </Text>
            </ScrollView>
          ) : null}
        </View>
      ) : null}

      {ttl.expired ? (
        <Text style={text(fonts.tiny, { color: colors.danger })}>
          此确认卡片已超过有效期，如需继续请让 Bot 重新发起请求。
        </Text>
      ) : !answerable ? (
        <Text style={text(fonts.tiny, { color: colors.textSecondary })}>
          当前离线或未连接，重新连接且在有效期内方可确认。
        </Text>
      ) : (
        <View style={{ gap: metrics.space.sm, paddingTop: metrics.space.xs }}>
          <View style={styles.actionsRow}>
            {confirmScope !== null ? (
              <>
                <ActionButton
                  label={
                    busy
                      ? "正在提交…"
                      : confirmScope === "turn"
                        ? (actions.confirmTurnAgainLabel ?? actions.confirmOnceAgainLabel)
                        : actions.confirmOnceAgainLabel
                  }
                  variant="primary"
                  disabled={!canAct || view.approvalDisabled}
                  onPress={() => {
                    const scope = confirmScope;
                    setConfirmScope(null);
                    onRespond(
                      scope === "turn" && allowTurnGrant
                        ? { approved: true, grantScope: "turn" }
                        : { approved: true },
                    );
                  }}
                />
                <ActionButton label="取消" disabled={busy} onPress={() => setConfirmScope(null)} />
              </>
            ) : (
              <>
                <ActionButton
                  label={actions.approveOnceLabel}
                  variant="primary"
                  disabled={!canAct || view.approvalDisabled}
                  onPress={() => {
                    setRejecting(false);
                    haptic("selection");
                    setConfirmScope("once");
                  }}
                />
                {allowTurnGrant && actions.turnGrantLabel ? (
                  <ActionButton
                    label={actions.turnGrantLabel}
                    disabled={!canAct}
                    onPress={() => {
                      setRejecting(false);
                      haptic("selection");
                      setConfirmScope("turn");
                    }}
                  />
                ) : null}
                <ActionButton
                  label={actions.rejectLabel}
                  variant="danger"
                  disabled={!canAct}
                  onPress={() => {
                    setConfirmScope(null);
                    setRejecting(false);
                    onRespond({ approved: false });
                  }}
                />
                {!rejecting && !allowTurnGrant ? (
                  <ActionButton
                    label="说明原因"
                    disabled={!canAct}
                    onPress={() => {
                      setConfirmScope(null);
                      setRejecting(true);
                    }}
                  />
                ) : null}
              </>
            )}
          </View>

          {rejecting ? (
            <View style={[styles.rejectBox, { backgroundColor: colors.bgRow, borderColor: colors.border }]}>
              <Text style={text(fonts.tiny, { color: colors.textSecondary, weight: "600" })}>
                向 Bot 说明拒绝原因或修改建议
              </Text>
              <View style={styles.presetRow}>
                {BOT_REJECTION_PRESETS.map(preset => (
                  <Pill
                    key={preset}
                    tone={rejectReason.trim() === preset ? "active" : "idle"}
                    onPress={busy ? undefined : () => setRejectReason(preset)}
                  >
                    <Text style={text(fonts.tiny, { color: colors.text })}>{preset}</Text>
                  </Pill>
                ))}
              </View>
              <TextInput
                accessibilityLabel="拒绝原因"
                placeholder="输入说明或修改方向…"
                placeholderTextColor={colors.textTertiary}
                value={rejectReason}
                onChangeText={setRejectReason}
                editable={!busy}
                multiline
                maxLength={limit}
                style={text(fonts.small, {
                  color: colors.text,
                  backgroundColor: colors.bg,
                  borderColor: colors.border,
                  borderWidth: 1,
                  borderRadius: 10,
                  minHeight: 70,
                  maxHeight: 130,
                  padding: metrics.space.sm,
                  textAlignVertical: "top",
                })}
              />
              <View style={[styles.actionsRow, { justifyContent: "flex-end" }]}>
                <ActionButton label="取消" size="sm" disabled={busy} onPress={() => setRejecting(false)} />
                <ActionButton
                  label="拒绝并发送"
                  size="sm"
                  variant="danger"
                  disabled={!canAct || !rejectReason.trim() || rejectReason.length > limit}
                  onPress={() => {
                    const reason = rejectReason.trim();
                    if (!reason || reason.length > limit) return;
                    setRejecting(false);
                    onRespond({ approved: false, reason });
                  }}
                />
              </View>
            </View>
          ) : null}
        </View>
      )}

      {busy ? <ChatReveal enter style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
        <ActivityIndicator size="small" color={colors.textSecondary} />
        <Text accessibilityLiveRegion="polite" style={text(fonts.tiny, { color: colors.textSecondary })}>正在提交决定…</Text>
      </ChatReveal> : null}
      {error ? (
        <Text accessibilityRole="alert" style={text(fonts.tiny, { color: colors.danger })}>
          {error}
        </Text>
      ) : null}
      <CardFocus pulse={focusPulse} />
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: metrics.radius.card,
    borderWidth: 1,
    padding: metrics.space.md + 2,
    gap: metrics.space.sm + 2,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.sm,
  },
  kvBox: {
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: metrics.space.md,
    paddingVertical: metrics.space.sm + 2,
    gap: metrics.space.xs + 2,
  },
  kvRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: metrics.space.md,
  },
  rawToggle: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    alignSelf: "flex-start",
  },
  rawBox: {
    maxHeight: 180,
    borderRadius: 10,
    borderWidth: 1,
    padding: metrics.space.sm + 2,
  },
  actionsRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: metrics.space.sm,
  },
  rejectBox: {
    borderRadius: 12,
    borderWidth: 1,
    padding: metrics.space.md,
    gap: metrics.space.sm,
  },
  presetRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: metrics.space.xs,
  },
});
