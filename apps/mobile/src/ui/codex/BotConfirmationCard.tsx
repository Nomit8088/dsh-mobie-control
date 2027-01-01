import { CardFocus, ChatReveal } from "./ChatEffects.tsx";
import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { isCompleteComputerExecPreview, type BotConfirmDecision, type BotConfirmGrantScope, type BotPendingConfirmation } from "@dsh-mobile/protocol";
import { MAX_REJECTION_REASON_CHARS } from "../../chat/approval-risk.ts";
import { BOT_REJECTION_LIMIT } from "../../chat/private-approval.ts";
import { formatBotConfirmation, formatRemainingTtl, getBotConfirmationActions } from "./bot-ui-helpers.ts";
import { CardIconTile } from "./FileTypeBadge.tsx";
import { AlertCircleIcon, CheckIcon, ClockIcon, CloseIcon, ShieldIcon } from "./icons.tsx";
import { BusyIndicator, RotatingChevron, useHaptics } from "./Motion.tsx";
import { ActionButton, Badge, Pill, text } from "./Primitives.tsx";
import { CodexSheet } from "./Sheet.tsx";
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
  blocked?: boolean;
  error?: string;
  onRespond: (decision: BotConfirmDecision) => void;
}

/**
 * Dedicated 6-tuple business confirmation card for remote Bots (D4):
 *  - Natural-language structured key-value summary (replaces raw JSON wall)
 *  - Live remaining TTL countdown based on `confirmation.expiresAt`
 *  - Collapsible raw JSON args for explicit 6-tuple audit
 *  - Private confirmations submit one explicit decision against the original tuple.
 *  - Zero DSH workbench copy leakage
 */
export function BotConfirmationCard({
  confirmation,
  privateChat = false,
  routeChanged,
  focusPulse = 0,
  answerable,
  busy,
  blocked = false,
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
  const [check, setCheck] = useState<{ confirmation: BotPendingConfirmation; scope: BotConfirmGrantScope } | null>(null);
  const confirmScope = check && check.confirmation.confirmId === confirmation.confirmId && check.confirmation.argsDigest === confirmation.argsDigest
    && check.confirmation.turnId === confirmation.turnId && check.confirmation.toolCallId === confirmation.toolCallId ? check.scope : null;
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
  const canAct = answerable && !ttl.expired && !busy && !blocked && !(privateChat && error);
  const needsReview = privateChat && !allowTurnGrant && confirmation.toolName !== "bot_browser_download";
  const fields = privateChat && ["bot_mail_write", "bot_google_gmail_write", "bot_google_calendar_write", "bot_google_drive_write"].includes(confirmation.toolName)
    ? Object.entries(confirmation.argsPreview ?? {}).flatMap(([label, value]) => typeof value === "string" && !/token|password|secret|cookie|authorization|api[_-]?key/i.test(label)
      ? [{ label, value }] : []) : view.rows;
  const incomplete = view.approvalDisabled || !fields.length || fields.some(row => /…$|\.\.\.$/.test(row.value))
    || fields !== view.rows && fields.length !== Object.keys(confirmation.argsPreview ?? {}).length
    || privateChat && confirmation.toolName === "bot_computer_exec" && !isCompleteComputerExecPreview(confirmation.argsPreview);
  const StatusIcon = busy ? ClockIcon : error || ttl.expired ? AlertCircleIcon : ShieldIcon;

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
          backgroundColor: colors.bg,
          borderColor: ttl.urgent && !ttl.expired ? colors.warn : colors.border,
        },
      ]}
    >
      <View style={styles.header}>
        <CardIconTile size={40} tone="amber">
          <StatusIcon size={21} color={colors.v2Amber} />
        </CardIconTile>
        <View style={{ flex: 1, gap: 3 }}>
          <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>{view.title}</Text>
          <Text style={text(fonts.tiny, { color: colors.textSecondary })}>
            {busy ? "等待回执" : ttl.expired ? "已过期" : blocked ? "待你确认 · 暂不可操作" : "待你确认"}
          </Text>
        </View>
        <Badge label={ttl.label} tone={ttl.expired || ttl.urgent ? "danger" : "warn"} />
      </View>

      {view.summary && view.summary !== view.title ? (
        <Text style={text(fonts.small, { color: colors.textSecondary, lineHeight: Math.round(fonts.small * 1.45) })}>
          {view.summary}
        </Text>
      ) : null}

      {view.rows.length > 0 ? (
        <View>
          {view.rows.map((row, index) => (
            <View key={`${row.label}:${index}`} style={[styles.kvRow, { borderTopColor: colors.hairline }]}>
              <Text style={text(fonts.small, { color: colors.textSecondary, maxWidth: "40%" })}>{row.label}</Text>
              <Text selectable style={text(fonts.small, { color: colors.text, weight: "500", flex: 1, textAlign: "right" })}>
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

      {privateChat && error ? <Text style={text(fonts.small, { color: colors.warn })}>请先核实原请求，当前无法再次提交。</Text>
      : busy ? <ChatReveal enter style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
        <BusyIndicator size="small" color={colors.textSecondary} />
        <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.textSecondary })}>正在提交决定…</Text>
      </ChatReveal> : ttl.expired ? (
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
            {privateChat ? <>
              <ActionButton label="拒绝" style={{ flex: 1, borderRadius: 24 }} disabled={!canAct}
                onPress={() => { if (canAct) onRespond({ approved: false }); }} />
              {needsReview ? <ActionButton label="核对操作" style={{ flex: 1, borderRadius: 24 }} variant="primary" disabled={!canAct}
                onPress={() => { if (canAct) setCheck({ confirmation, scope: "once" }); }} />
                : <ActionButton label="允许" style={{ flex: 1, borderRadius: 24 }} variant="primary" disabled={!canAct || incomplete}
                    onPress={() => { if (canAct && !incomplete) onRespond({ approved: true }); }} />}
              {allowTurnGrant && actions.turnGrantLabel && <ActionButton label={actions.turnGrantLabel} disabled={!canAct || incomplete}
                onPress={() => { if (canAct && !incomplete) onRespond({ approved: true, grantScope: "turn" }); }} />}
              {needsReview && confirmScope === "once" && <CodexSheet visible title="核对操作" onClose={() => setCheck(null)} bottomInset={0}>
                <View style={{ padding: 16, gap: 12 }}>
                  <Text style={text(fonts.body, { weight: "600", color: colors.text })}>{view.title}</Text>
                  {fields.map(({ label, value }, index) => <View key={index} style={{ borderRadius: 12, padding: 12, gap: 4, backgroundColor: colors.bgRow }}>
                    <Text style={text(fonts.tiny, { color: colors.textSecondary })}>{label}</Text>
                    <Text selectable style={text(fonts.body, { color: colors.text })}>{value}</Text>
                  </View>)}
                  {!!view.summary && <Text style={text(fonts.small, { color: colors.textSecondary })}>{view.summary}</Text>}
                  {incomplete && <Text style={text(fonts.small, { color: colors.warn })}>必要内容不完整，请重新生成可核对的预览。</Text>}
                  <View style={styles.actionsRow}>
                    <ActionButton label="拒绝" disabled={!canAct} style={{ flex: 1 }} onPress={() => { if (canAct) onRespond({ approved: false }); }} />
                    <ActionButton label="允许" disabled={!canAct || incomplete} variant="primary" style={{ flex: 1 }}
                      onPress={() => { if (canAct && !incomplete) onRespond({ approved: true }); }} />
                  </View>
                </View>
              </CodexSheet>}
            </> : confirmScope !== null ? (
              <>
                <ActionButton
                  label={confirmScope === "turn" ? (actions.confirmTurnAgainLabel ?? actions.confirmOnceAgainLabel) : actions.confirmOnceAgainLabel}
                  icon={<CheckIcon size={16} color={colors.invert} />}
                  variant="primary"
                  disabled={!canAct || view.approvalDisabled || (confirmScope === "turn" && !allowTurnGrant)}
                  onPress={() => {
                    if (!canAct || view.approvalDisabled || (confirmScope === "turn" && !allowTurnGrant)) return;
                    const scope = confirmScope;
                    setCheck(null);
                    onRespond(
                      scope === "turn" && allowTurnGrant
                        ? { approved: true, grantScope: "turn" }
                        : { approved: true },
                    );
                  }}
                />
                <ActionButton label="取消" onPress={() => setCheck(null)} />
              </>
            ) : (
              <>
                <ActionButton label={actions.rejectLabel} icon={<CloseIcon size={14} color={colors.text} />}
                  style={{ flexGrow: 1, borderRadius: 24 }} disabled={!canAct} onPress={() => {
                    setCheck(null);
                    setRejecting(false);
                    onRespond({ approved: false });
                  }} />
                <ActionButton
                  label={actions.approveOnceLabel} icon={<CheckIcon size={16} color={colors.invert} />}
                  style={{ flexGrow: 1, borderRadius: 24 }}
                  variant="primary"
                  disabled={!canAct || view.approvalDisabled}
                  onPress={() => {
                    setRejecting(false);
                    haptic("selection");
                    setCheck({ confirmation, scope: "once" });
                  }}
                />
                {allowTurnGrant && actions.turnGrantLabel ? (
                  <ActionButton
                    label={actions.turnGrantLabel}
                    disabled={!canAct || view.approvalDisabled}
                    onPress={() => {
                      setRejecting(false);
                      haptic("selection");
                      setCheck({ confirmation, scope: "turn" });
                    }}
                  />
                ) : null}
                {!rejecting && !allowTurnGrant ? (
                  <ActionButton
                    label="说明原因"
                    disabled={!canAct}
                    onPress={() => {
                      setCheck(null);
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
                    onPress={!canAct ? undefined : () => setRejectReason(preset)}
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
                editable={canAct}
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

      {error && !busy ? (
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
    borderRadius: 18,
    borderWidth: 1,
    padding: metrics.space.md + 2,
    gap: metrics.space.sm + 2,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.sm,
  },
  kvRow: {
    borderTopWidth: 1,
    paddingVertical: 10,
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
