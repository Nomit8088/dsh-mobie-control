import { useCallback, useState, useSyncExternalStore, type ReactNode } from "react";
import { Modal, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";

import type { BotContextV1 } from "@dsh-mobile/protocol";
import { supportsAccountConnectors } from "../store/bot-connector-access.ts";
import type { BotStore } from "../store/bot-store.ts";
import type { ConnectionBotTarget } from "./bot-connector-types.ts";
import { ToastHost } from "../ui/components/ToastHost.tsx";
import { ConnectorIcon, type ConnectorIconKind } from "../ui/codex/ConnectorIcon.tsx";
import { ChevronLeftIcon, ChevronRightIcon, CloseIcon, MoreIcon, PersonGroupIcon, RefreshIcon } from "../ui/codex/icons.tsx";
import { text } from "../ui/codex/Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { KeyboardViewport } from "../ui/hooks/KeyboardViewport.tsx";
import { screenEdges, useScreenInsets } from "../ui/hooks/useScreenInsets.ts";

export type ConnectorBadgeTone = "connected" | "idle" | "warn" | "muted";

const noSubscription = () => () => {};

/** Browser challenges survive a renewed lease only for the same Bot and authorization epochs. */
export function useConnectorTarget(store: BotStore | null, { nodeId, botId }: ConnectionBotTarget) {
  const getContext = useCallback(() => {
    const active = store?.getSnapshot().active;
    return active?.nodeId === nodeId && active.botId === botId && active.connectionState === "connected"
      ? active.context : null;
  }, [store, botId, nodeId]);
  const context = useSyncExternalStore(store?.subscribe ?? noSubscription, getContext);
  const scope = context ? JSON.stringify([nodeId, botId, context.accountId, context.registrationId,
    context.authEpoch.account, context.authEpoch.node, context.authEpoch.registration, context.authEpoch.botGrant]) : null;
  return { context, scope };
}

export function ConnectorPage({
  title,
  close = false,
  compactHeader = false,
  onBack,
  trailing,
  headerExtension,
  footer,
  refreshing = false,
  onRefresh,
  scroll = true,
  children,
}: {
  title: string;
  close?: boolean;
  compactHeader?: boolean;
  onBack: () => void;
  trailing?: ReactNode;
  headerExtension?: ReactNode;
  footer?: ReactNode;
  refreshing?: boolean;
  onRefresh?: () => void;
  scroll?: boolean;
  children: ReactNode;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const insets = useScreenInsets();

  return (
    <Modal visible animationType="none" statusBarTranslucent navigationBarTranslucent onRequestClose={onBack}>
      <KeyboardViewport>
        <View style={{ flex: 1, backgroundColor: colors.bg, ...screenEdges(insets) }}>
          <View
            style={{
              minHeight: 58,
              flexDirection: "row",
              alignItems: "center",
              paddingHorizontal: metrics.space.lg,
              paddingTop: metrics.space.sm,
              paddingBottom: metrics.space.sm,
              gap: metrics.space.md,
            }}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={close ? "关闭" : "返回"}
              onPress={onBack}
              style={({ pressed }) => ({
                width: 44,
                height: 44,
                borderRadius: 22,
                alignItems: "center",
                justifyContent: "center",
                borderWidth: compactHeader ? 0 : 1,
                borderColor: colors.border,
                backgroundColor: pressed ? colors.bgRow : compactHeader ? "transparent" : colors.bgElevated,
              })}
            >
              {close ? <CloseIcon size={15} color={colors.text} /> : <ChevronLeftIcon size={17} color={colors.text} />}
            </Pressable>
            <Text
              accessibilityRole="header"
              numberOfLines={1}
              style={text(fonts.header, { color: colors.text, weight: "700", flex: 1, textAlign: compactHeader ? "center" : "auto" })}
            >
              {title}
            </Text>
            {trailing ?? (compactHeader && onRefresh ? (
              <Pressable accessibilityRole="button" accessibilityLabel="刷新" disabled={refreshing} onPress={onRefresh}
                style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center", opacity: refreshing ? 0.5 : 1 }}>
                <RefreshIcon size={20} color={colors.text} />
              </Pressable>
            ) : compactHeader ? <View style={{ width: 44 }} /> : null)}
          </View>

          {headerExtension}

          {scroll ? <ScrollView
            style={{ flex: 1 }}
            keyboardShouldPersistTaps="handled"
            refreshControl={
              onRefresh ? (
                <RefreshControl
                  refreshing={refreshing}
                  onRefresh={onRefresh}
                  tintColor={colors.textSecondary}
                />
              ) : undefined
            }
            contentContainerStyle={{
              paddingHorizontal: metrics.space.xl,
              paddingTop: metrics.space.sm,
              paddingBottom: metrics.space.xxl + (footer ? metrics.space.sm : insets.bottom),
              gap: metrics.space.lg,
            }}
          >
            {children}
          </ScrollView> : <View style={{ flex: 1, paddingBottom: insets.bottom }}>{children}</View>}

          {footer ? (
            <View
              style={{
                paddingHorizontal: metrics.space.lg,
                paddingTop: metrics.space.sm,
                paddingBottom: Math.max(metrics.space.md, insets.bottom),
                backgroundColor: colors.bg,
              }}
            >
              {footer}
            </View>
          ) : null}

          <ToastHost bottomOffset={insets.bottom + 72} />
        </View>
      </KeyboardViewport>
    </Modal>
  );
}

export function ConnectorHeaderPill({
  label,
  active = false,
  disabled = false,
  onPress,
  accessibilityLabel,
}: {
  label: string;
  active?: boolean;
  disabled?: boolean;
  onPress?: () => void;
  accessibilityLabel?: string;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const style = {
    minHeight: 44,
    paddingHorizontal: 14,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: active ? colors.accent : colors.border,
    backgroundColor: active ? colors.accent : colors.bgElevated,
    alignItems: "center" as const,
    justifyContent: "center" as const,
    opacity: disabled ? 0.55 : 1,
  };
  const content = (
    <Text style={text(fonts.small, { color: active ? colors.accentInk : colors.text, weight: "600" })}>
      {label}
    </Text>
  );
  if (!onPress) return <View style={style}>{content}</View>;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled, selected: active }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [style, pressed && !active ? { backgroundColor: colors.bgRow } : null]}
    >
      {content}
    </Pressable>
  );
}

export function ConnectorStatusBadge({ label, tone }: { label: string; tone: ConnectorBadgeTone }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const bg = tone === "connected"
    ? colors.onlineSoft
    : tone === "warn"
      ? colors.dangerSoft
      : colors.bgRow;
  const ink = tone === "connected"
    ? colors.online
    : tone === "warn"
      ? colors.warn
      : tone === "muted"
        ? colors.textTertiary
        : colors.textSecondary;

  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingHorizontal: 12,
        paddingVertical: 5,
        borderRadius: 999,
        backgroundColor: bg,
      }}
    >
      {tone === "connected" ? (
        <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: colors.online }} />
      ) : null}
      <Text style={text(fonts.tiny, { color: ink, weight: "600" })}>{label}</Text>
    </View>
  );
}

export function ConnectorSharingNotice({ context }: { context: BotContextV1 }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const shared = supportsAccountConnectors(context);
  const ink = shared ? colors.replyActionInk : colors.v2Amber;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.md, backgroundColor: shared ? colors.v2Tint : colors.v2Sand,
      padding: metrics.space.md, borderRadius: 16 }}>
      <PersonGroupIcon size={22} color={ink} />
      <View style={{ flex: 1, gap: 3 }}>
        <Text style={text(fonts.body, { color: ink, weight: "600" })}>{shared ? "账号下所有 Bot 共享" : "请升级节点以启用账号共享"}</Text>
        <Text style={text(fonts.small, { color: colors.textSecondary })}>{shared
          ? "同一节点上的现有和新建 Bot 自动沿用账号权限。升级后共享范围可能扩大，请核对已开放的服务。"
          : "当前节点仍按原有授权范围执行。升级前请核对账号的服务权限。"}</Text>
      </View>
    </View>
  );
}

export function ConnectorDetailHero({
  icon,
  title,
  subtitle,
  statusLabel,
  statusTone = "idle",
  muted = false,
  details,
  sharingContext,
}: {
  icon: ConnectorIconKind;
  title: string;
  subtitle?: string;
  statusLabel?: string;
  statusTone?: ConnectorBadgeTone;
  muted?: boolean;
  details?: ReactNode;
  sharingContext?: BotContextV1;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [expanded, setExpanded] = useState(false);
  return (
    <>
      <View style={{ flexDirection: "row", alignItems: "center", paddingVertical: metrics.space.sm, gap: metrics.space.md }}>
        <ConnectorIcon kind={icon} size={62} muted={muted} />
        <View style={{ flex: 1, alignItems: "flex-start", gap: 4 }}>
          <Text style={text(fonts.large, { color: colors.text, weight: "700" })}>{title}</Text>
          {subtitle ? <Text style={text(fonts.small, { color: colors.textSecondary })}>{subtitle}</Text> : null}
          {statusLabel ? <ConnectorStatusBadge label={statusLabel} tone={statusTone} /> : null}
        </View>
        {details ? (
          <Pressable accessibilityRole="button" accessibilityLabel="连接详情" accessibilityState={{ expanded }}
            onPress={() => setExpanded(value => !value)}
            style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}>
            <MoreIcon color={colors.text} />
          </Pressable>
        ) : null}
      </View>
      {expanded ? details : null}
      {sharingContext ? <ConnectorSharingNotice context={sharingContext} /> : null}
    </>
  );
}

export function ConnectorInfoCard({ title, trailing, hint, children }: { title?: string; trailing?: ReactNode; hint?: string; children: ReactNode }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return (
    <View style={{ gap: metrics.space.sm }}>
      {title ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm, marginHorizontal: metrics.space.xs }}>
          <Text accessibilityRole="header" style={text(fonts.body, { color: colors.text, weight: "600", flex: 1 })}>{title}</Text>
          {trailing}
        </View>
      ) : null}
      <View
        style={{
          borderRadius: 18,
          backgroundColor: colors.bg,
          borderWidth: 1,
          borderColor: colors.border,
          overflow: "hidden",
        }}
      >
        {children}
      </View>
      {hint ? (
        <Text style={text(fonts.tiny, { color: colors.textSecondary, marginHorizontal: metrics.space.xs, lineHeight: Math.round(fonts.tiny * 1.45) })}>
          {hint}
        </Text>
      ) : null}
    </View>
  );
}

export function ConnectorCardRow({
  label,
  subtitle,
  monoSubtitle,
  value,
  leading,
  divider = false,
  disabled = false,
  onPress,
}: {
  label: string;
  subtitle?: string;
  monoSubtitle?: boolean;
  value?: ReactNode;
  leading?: ReactNode;
  divider?: boolean;
  disabled?: boolean;
  onPress?: () => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const renderedValue = typeof value === "string" || typeof value === "number" ? (
    <Text style={text(fonts.small, { color: colors.textSecondary, weight: "500" })}>{value}</Text>
  ) : value;
  const content = (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        minHeight: 54,
        paddingHorizontal: metrics.space.lg,
        paddingVertical: 11,
        gap: metrics.space.md,
        borderTopWidth: divider ? StyleSheet.hairlineWidth : 0,
        borderTopColor: colors.hairline,
      }}
    >
      {leading ? <View style={{ flexShrink: 0 }}>{leading}</View> : null}
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>{label}</Text>
        {subtitle ? (
          <Text style={text(fonts.small, { color: colors.textSecondary, mono: monoSubtitle, lineHeight: Math.round(fonts.small * 1.38) })}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      {renderedValue != null ? <View style={{ maxWidth: "55%", alignItems: "flex-end" }}>{renderedValue}</View> : null}
      {onPress ? <ChevronRightIcon size={14} color={colors.textTertiary} /> : null}
    </View>
  );
  if (!onPress) return content;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={subtitle}
      accessibilityValue={typeof value === "string" ? { text: value } : undefined}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [pressed ? { backgroundColor: colors.bgRow } : null, disabled ? { opacity: 0.55 } : null]}
    >
      {content}
    </Pressable>
  );
}
