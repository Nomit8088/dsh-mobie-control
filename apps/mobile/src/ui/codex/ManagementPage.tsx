import { Children, createContext, isValidElement, useContext, type ComponentRef, type ReactNode, type Ref } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions, type ScrollViewProps } from "react-native";

import { screenEdges, useScreenInsets } from "../hooks/useScreenInsets.ts";
import { resolveLayoutFrame } from "../hooks/layout-frame.ts";
import { ToastHost } from "../components/ToastHost.tsx";
import { CodexSwitch } from "./Controls.tsx";
import { ChevronDownIcon, ChevronRightIcon } from "./icons.tsx";
import { Card, text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts, useCodexFontScale } from "./tokens.ts";
import { TopBar, TopBarBackButton, TopBarTitle } from "./TopBar.tsx";

const PAGE_INSET = metrics.space.lg;
const ROW_INSET = metrics.space.md;
const PlainList = createContext<{ inset: number; narrow: boolean; twoColumns: boolean; rowWidth: number } | null>(null);

export function ManagementPage({ title, onBack, close = false, trailing, footer, children, scrollRef, scrollProps, columns = true, scroll = true, plain = false }: {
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
  /** Inset rows on the page canvas, without card borders or a second layer of padding. */
  plain?: boolean;
}) {
  const colors = useCodexColors();
  const insets = useScreenInsets();
  const { width, height } = useWindowDimensions();
  const available = width - insets.left - insets.right;
  const narrow = available <= 355;
  const inset = plain && !narrow ? metrics.space.xl : PAGE_INSET;
  const twoColumns = columns && scroll && resolveLayoutFrame(width, height).twoColumns;
  const rowWidth = twoColumns ? (available - 2 * inset - metrics.space.lg) / 2 : available - 2 * inset;
  const body = twoColumns ? columnize(children) : children;
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, ...screenEdges(insets) }}>
      <TopBar>
        <TopBarBackButton close={close} onPress={onBack} />
        <TopBarTitle title={title} titleLines={2} />
        {trailing}
      </TopBar>
      {scroll ? <ScrollView ref={scrollRef} keyboardShouldPersistTaps="handled" {...scrollProps} style={{ flex: 1 }}
        contentContainerStyle={{ padding: inset, paddingBottom: metrics.space.xxl + (footer ? 0 : insets.bottom), gap: metrics.space.lg }}>
        {plain ? <PlainList.Provider value={{ inset, narrow, twoColumns, rowWidth }}>{body}</PlainList.Provider> : body}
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

export function ManagementGroup({ title, hint, children, divider }: { title?: string; hint?: string; children: ReactNode; divider?: boolean }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const list = useContext(PlainList);
  const Container = list ? View : Card;
  const caption = text(list ? fonts.small : fonts.tiny, { color: colors.textSecondary, marginHorizontal: list ? 0 : metrics.space.xs });
  return (
    <View style={{ gap: metrics.space.sm }}>
      {divider && list && !list.twoColumns ? <View style={{ height: 7, backgroundColor: colors.v2Soft,
        marginBottom: metrics.space.sm, marginHorizontal: -list.inset }} /> : null}
      {title ? <Text accessibilityRole="header" style={[caption, { fontWeight: "600" }]}>{title}</Text> : null}
      <Container style={{ padding: 0, gap: 0, overflow: "hidden" }}>
        {Children.toArray(children).map((child, index) => (
          <View key={isValidElement(child) ? child.key : index}
            style={index ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.hairline } : undefined}>
            {child}
          </View>
        ))}
      </Container>
      {hint ? <Text style={caption}>{hint}</Text> : null}
    </View>
  );
}

export function ManagementRow({ label, subtitle, leading, value, checked, onPress, disabled = false, tone = "default",
  chevron = !!onPress && checked === undefined, expanded, accessibilityLabel }: {
  label: string;
  subtitle?: string;
  leading?: ReactNode;
  value?: ReactNode;
  /** The entire row is one switch for both touch and TalkBack. */
  checked?: boolean;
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
  const list = useContext(PlainList);
  const columns = resolveLayoutFrame(window.width, window.height).twoColumns ? 2 : 1;
  const available = list?.rowWidth ?? window.width / columns - 2 * (PAGE_INSET + ROW_INSET);
  const stackValue = checked === undefined && available / (window.fontScale * fontScale) < 250;
  const renderedValue = checked !== undefined && onPress ? (
    <View pointerEvents="none" importantForAccessibility="no-hide-descendants">
      <CodexSwitch value={checked} disabled={disabled} accessibilityLabel={label} onValueChange={onPress} />
    </View>
  ) : typeof value === "string" || typeof value === "number" ? (
    <Text style={text(fonts.small, { color: colors.textSecondary, textAlign: stackValue ? "left" : "right" })}>{value}</Text>
  ) : value;
  const content = <>
    {leading != null ? <View style={{ flexShrink: 0 }} importantForAccessibility="no-hide-descendants">{leading}</View> : null}
    <View style={{ flex: 1, minWidth: 0, gap: list ? metrics.space.xs : 2 }}>
      <Text style={text(list && !list.narrow ? fonts.title : fonts.body, {
        color: tone === "danger" ? colors.danger : colors.text, weight: list ? "400" : "600" })}>{label}</Text>
      {subtitle ? <Text style={text(fonts.small, { color: colors.textSecondary })}>{subtitle}</Text> : null}
      {stackValue && renderedValue != null ? <View style={{ alignItems: "flex-start" }}>{renderedValue}</View> : null}
    </View>
    {!stackValue && renderedValue != null ? <View style={{ maxWidth: "53%", flexShrink: 1, alignItems: "flex-end" }}>{renderedValue}</View> : null}
    {chevron && expanded !== undefined ? <ChevronDownIcon size={14} color={colors.textTertiary} style={expanded ? { transform: [{ rotate: "180deg" }] } : undefined} />
      : chevron ? <ChevronRightIcon size={14} color={colors.textTertiary} /> : null}
  </>;
  const row = { flexDirection: "row", alignItems: "center", minHeight: list ? 53 : 52, gap: metrics.space.md,
    paddingHorizontal: list ? 0 : ROW_INSET, paddingVertical: list ? 10 : 9 } as const;
  if (!onPress) return <View style={row}>{content}</View>;
  return (
    <Pressable accessibilityRole={checked === undefined ? "button" : "switch"}
      accessibilityLabel={accessibilityLabel ?? (checked !== undefined ? label : undefined)} accessibilityHint={checked !== undefined ? subtitle : undefined}
      accessibilityState={{ disabled, expanded, checked }} onPress={onPress} disabled={disabled}
      style={({ pressed }) => [row, pressed ? { backgroundColor: colors.bgRow } : null, disabled && checked === undefined ? { opacity: 0.55 } : null]}>
      {content}
    </Pressable>
  );
}

export function ManagementHero({ title, subtitle, leading }: { title: string; subtitle?: string; leading: ReactNode }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const list = useContext(PlainList);
  const Container = list ? View : Card;
  return (
    <Container style={{ flexDirection: "row", alignItems: "center", gap: list ? 14 : metrics.space.md, padding: list ? 0 : metrics.space.md,
      ...(list && { paddingBottom: metrics.space.md }) }}>
      <View style={{ flexShrink: 0 }} importantForAccessibility="no-hide-descendants">{leading}</View>
      <View style={{ flex: 1, minWidth: 0, gap: metrics.space.xs }}>
        <Text accessibilityRole="header" style={text(list && !list.narrow ? fonts.large : fonts.header, { color: colors.text, weight: "600" })}>{title}</Text>
        {subtitle ? <Text style={text(fonts.small, { color: colors.textSecondary })}>{subtitle}</Text> : null}
      </View>
    </Container>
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

export function ManagementTile({ children, size = 44 }: { children: ReactNode; size?: number }) {
  const colors = useCodexColors();
  return (
    <View style={{ width: size, height: size, alignItems: "center", justifyContent: "center", borderRadius: Math.round(size * 0.3),
      backgroundColor: colors.v2Tint }}>
      {children}
    </View>
  );
}
