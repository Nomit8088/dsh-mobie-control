import { Children, isValidElement, type ComponentRef, type ReactNode, type Ref } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions, type ScrollViewProps } from "react-native";

import { screenEdges, useScreenInsets } from "../hooks/useScreenInsets.ts";
import { useLayoutFrame } from "../hooks/useLayoutFrame.ts";
import { ToastHost } from "../components/ToastHost.tsx";
import { ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, CloseIcon } from "./icons.tsx";
import { Card, text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts, useCodexFontScale } from "./tokens.ts";

const PAGE_INSET = metrics.space.lg;
const ROW_INSET = metrics.space.md;

export function ManagementPage({ title, onBack, close = false, trailing, footer, children, scrollRef, scrollProps, columns = true, scroll = true }: {
  title: string;
  onBack: () => void;
  close?: boolean;
  trailing?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
  scrollRef?: Ref<ComponentRef<typeof ScrollView>>;
  scrollProps?: Omit<ScrollViewProps, "children" | "style" | "contentContainerStyle">;
  /** Landscape splits sibling groups into two columns. Create-bot passes false and lays itself out. */
  columns?: boolean;
  /** False lets the caller fill the page, used by the landscape create-bot split. */
  scroll?: boolean;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const insets = useScreenInsets();
  const frame = useLayoutFrame();
  const body = columns && scroll && frame.twoColumns ? columnize(children) : children;
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, ...screenEdges(insets) }}>
      <View style={{ minHeight: 55, flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: metrics.space.sm,
        paddingVertical: 3, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.hairline }}>
        <ManagementIconButton label={close ? "关闭" : "返回"} onPress={onBack}>
          {close ? <CloseIcon size={16} color={colors.text} /> : <ChevronLeftIcon size={18} color={colors.text} />}
        </ManagementIconButton>
        <Text accessibilityRole="header" style={text(fonts.header, { color: colors.text, weight: "600", flex: 1 })}>{title}</Text>
        {trailing}
      </View>
      {scroll ? <ScrollView ref={scrollRef} keyboardShouldPersistTaps="handled" {...scrollProps} style={{ flex: 1 }}
        contentContainerStyle={{ padding: PAGE_INSET, paddingBottom: metrics.space.xxl + (footer ? 0 : insets.bottom), gap: metrics.space.lg }}>
        {body}
      </ScrollView> : <View style={{ flex: 1, minHeight: 0 }}>{children}</View>}
      {footer ? <View style={{ paddingHorizontal: PAGE_INSET, paddingTop: metrics.space.sm,
        paddingBottom: Math.max(metrics.space.sm, insets.bottom) }}>{footer}</View> : null}
      <ToastHost bottomOffset={insets.bottom + 72} />
    </View>
  );
}

function columnize(children: ReactNode): ReactNode {
  const items = Children.toArray(children);
  const heroes = items.filter((child) => isValidElement(child) && child.type === ManagementHero);
  const rest = items.filter((child) => !(isValidElement(child) && child.type === ManagementHero));
  if (rest.length < 2) return children;
  const mid = Math.ceil(rest.length / 2);
  const column = (columnChildren: ReactNode[]) => <View style={{ flex: 1, minWidth: 0, gap: metrics.space.lg }}>{columnChildren}</View>;
  return <>
    {heroes}
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: metrics.space.lg }}>
      {column(rest.slice(0, mid))}
      {column(rest.slice(mid))}
    </View>
  </>;
}

export function ManagementGroup({ title, hint, children }: { title?: string; hint?: string; children: ReactNode }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return (
    <View style={{ gap: metrics.space.sm }}>
      {title ? <Text accessibilityRole="header" style={text(fonts.tiny, { color: colors.textSecondary, weight: "600", marginHorizontal: metrics.space.xs })}>{title}</Text> : null}
      <Card style={{ padding: 0, gap: 0, overflow: "hidden" }}>
        {Children.toArray(children).map((child, index) => (
          <View key={isValidElement(child) ? child.key : index}
            style={index ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.hairline } : undefined}>
            {child}
          </View>
        ))}
      </Card>
      {hint ? <Text style={text(fonts.tiny, { color: colors.textSecondary, marginHorizontal: metrics.space.xs })}>{hint}</Text> : null}
    </View>
  );
}

export function ManagementRow({ label, subtitle, leading, value, onPress, disabled = false, tone = "default", chevron = !!onPress, expanded, accessibilityLabel }: {
  label: string;
  subtitle?: string;
  leading?: ReactNode;
  value?: ReactNode;
  onPress?: () => void;
  disabled?: boolean;
  tone?: "default" | "danger";
  chevron?: boolean;
  expanded?: boolean;
  accessibilityLabel?: string;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const fontScale = useCodexFontScale();
  const window = useWindowDimensions();
  const frame = useLayoutFrame();
  const columns = frame.twoColumns ? 2 : 1;
  const stackValue = (window.width / columns - 2 * (PAGE_INSET + ROW_INSET)) / (window.fontScale * fontScale) < 250;
  const Chevron = expanded ? ChevronDownIcon : ChevronRightIcon;
  const renderedValue = typeof value === "string" || typeof value === "number" ? (
    <Text style={text(fonts.small, { color: colors.textSecondary, textAlign: stackValue ? "left" : "right" })}>{value}</Text>
  ) : value;
  const content = <>
    {leading != null ? <View style={{ flexShrink: 0 }} importantForAccessibility="no-hide-descendants">{leading}</View> : null}
    <View style={{ flex: 1, gap: 2 }}>
      <Text style={text(fonts.body, { color: tone === "danger" ? colors.danger : colors.text, weight: "600" })}>{label}</Text>
      {subtitle ? <Text style={text(fonts.small, { color: colors.textSecondary })}>{subtitle}</Text> : null}
      {stackValue && renderedValue != null ? <View style={{ alignItems: "flex-start" }}>{renderedValue}</View> : null}
    </View>
    {!stackValue && renderedValue != null ? <View style={{ maxWidth: "53%", flexShrink: 1, alignItems: "flex-end" }}>{renderedValue}</View> : null}
    {chevron ? <Chevron size={14} color={colors.textTertiary} /> : null}
  </>;
  const row = { flexDirection: "row", alignItems: "center", minHeight: 52, gap: metrics.space.md, paddingHorizontal: ROW_INSET, paddingVertical: 9 } as const;
  if (!onPress) return <View style={row}>{content}</View>;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel} accessibilityState={{ disabled, expanded }} onPress={onPress} disabled={disabled}
      style={({ pressed }) => [row, pressed ? { backgroundColor: colors.bgRow } : null, disabled ? { opacity: 0.55 } : null]}>
      {content}
    </Pressable>
  );
}

export function ManagementHero({ title, subtitle, leading }: { title: string; subtitle?: string; leading: ReactNode }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return (
    <Card style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.md, padding: metrics.space.md }}>
      <View style={{ flexShrink: 0 }} importantForAccessibility="no-hide-descendants">{leading}</View>
      <View style={{ flex: 1, gap: 3 }}>
        <Text style={text(fonts.header, { color: colors.text, weight: "600" })}>{title}</Text>
        {subtitle ? <Text style={text(fonts.small, { color: colors.textSecondary })}>{subtitle}</Text> : null}
      </View>
    </Card>
  );
}

export function ManagementIconButton({ label, onPress, disabled = false, children }: {
  label: string; onPress: () => void; disabled?: boolean; children: ReactNode;
}) {
  const colors = useCodexColors();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} onPress={onPress} disabled={disabled}
      style={({ pressed }) => ({ width: 44, height: 44, flexShrink: 0, borderRadius: 22, alignItems: "center", justifyContent: "center",
        backgroundColor: pressed ? colors.bgRow : "transparent", opacity: disabled ? 0.55 : 1 })}>
      {children}
    </Pressable>
  );
}

export function ManagementTile({ children, size = 40 }: { children: ReactNode; size?: number }) {
  const colors = useCodexColors();
  return (
    <View style={{ width: size, height: size, alignItems: "center", justifyContent: "center", borderRadius: Math.round(size * 0.3),
      borderWidth: 1, borderColor: colors.border, backgroundColor: colors.bgPill }}>
      {children}
    </View>
  );
}
