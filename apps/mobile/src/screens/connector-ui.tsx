import { useCallback, useSyncExternalStore, type ReactNode } from "react";
import { Modal, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";

import type { BotStore } from "../store/bot-store.ts";
import type { ConnectionBotTarget } from "./bot-connector-types.ts";
import { ToastHost } from "../ui/components/ToastHost.tsx";
import { ConnectorIcon, type ConnectorIconKind } from "../ui/codex/ConnectorIcon.tsx";
import { ChevronLeftIcon, CloseIcon } from "../ui/codex/icons.tsx";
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
  onBack,
  trailing,
  headerExtension,
  footer,
  refreshing = false,
  onRefresh,
  children,
}: {
  title: string;
  close?: boolean;
  onBack: () => void;
  trailing?: ReactNode;
  headerExtension?: ReactNode;
  footer?: ReactNode;
  refreshing?: boolean;
  onRefresh?: () => void;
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
                borderWidth: 1,
                borderColor: colors.border,
                backgroundColor: pressed ? colors.bgRow : colors.bgElevated,
              })}
            >
              {close ? <CloseIcon size={15} color={colors.text} /> : <ChevronLeftIcon size={17} color={colors.text} />}
            </Pressable>
            <Text
              accessibilityRole="header"
              numberOfLines={1}
              style={text(fonts.header, { color: colors.text, weight: "700", flex: 1 })}
            >
              {title}
            </Text>
            {trailing}
          </View>

          {headerExtension}

          <ScrollView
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
          </ScrollView>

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

export function ConnectorDetailHero({
  icon,
  title,
  subtitle,
  statusLabel,
  statusTone = "idle",
  muted = false,
}: {
  icon: ConnectorIconKind;
  title: string;
  subtitle: string;
  statusLabel?: string;
  statusTone?: ConnectorBadgeTone;
  muted?: boolean;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return (
    <View style={{ alignItems: "center", paddingTop: metrics.space.md, paddingBottom: metrics.space.xs, gap: 10 }}>
      <ConnectorIcon kind={icon} size={68} muted={muted} />
      <View style={{ alignItems: "center", gap: 4 }}>
        <Text style={text(fonts.large, { color: colors.text, weight: "700", textAlign: "center" })}>{title}</Text>
        <Text
          style={text(fonts.small, {
            color: colors.textSecondary,
            textAlign: "center",
            lineHeight: Math.round(fonts.small * 1.45),
            maxWidth: 300,
          })}
        >
          {subtitle}
        </Text>
      </View>
      {statusLabel ? <ConnectorStatusBadge label={statusLabel} tone={statusTone} /> : null}
    </View>
  );
}

export function ConnectorInfoCard({ title, hint, children }: { title?: string; hint?: string; children: ReactNode }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return (
    <View style={{ gap: metrics.space.sm }}>
      {title ? (
        <Text
          accessibilityRole="header"
          style={text(fonts.tiny, { color: colors.textSecondary, weight: "600", marginHorizontal: metrics.space.xs })}
        >
          {title}
        </Text>
      ) : null}
      <View
        style={{
          borderRadius: 18,
          backgroundColor: colors.bgElevated,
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
  value,
  leading,
  divider = false,
  disabled = false,
  onPress,
}: {
  label: string;
  subtitle?: string;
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
          <Text style={text(fonts.small, { color: colors.textSecondary, lineHeight: Math.round(fonts.small * 1.38) })}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      {renderedValue != null ? <View style={{ flexShrink: 0, alignItems: "flex-end" }}>{renderedValue}</View> : null}
    </View>
  );
  if (!onPress) return content;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [pressed ? { backgroundColor: colors.bgRow } : null, disabled ? { opacity: 0.55 } : null]}
    >
      {content}
    </Pressable>
  );
}
