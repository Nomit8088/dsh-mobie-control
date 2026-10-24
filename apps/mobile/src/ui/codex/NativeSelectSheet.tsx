/**
 * DSH-style single-choice sheet: a dark rounded panel whose rows carry a
 * circular outlined glyph, a large title, an optional note, and a trailing check
 * on the current value (see the DSH desktop permission popover).
 *
 * Distinct from {@link DshSelectionSheet} in DshControls.tsx on purpose: that
 * sheet owns search, back navigation and disclosure sub-flows for the workspace,
 * model and agent-preset pickers, and other screens depend on its behaviour.
 * This one is the plain "pick one of a few" surface.
 */
import type { ReactNode } from "react";
import { Pressable, Text, View } from "react-native";

import { text } from "./Primitives.tsx";
import { CodexSheet } from "./Sheet.tsx";
import { metrics, useCodexColors } from "./tokens.ts";

export interface NativeSelectRow {
  /** Stable key and value handed back to `onSelect`. */
  id: string;
  /** Primary label, already localized by the caller. */
  label: string;
  /** Secondary line explaining the choice. */
  description?: string;
  /** Leading glyph, rendered inside a circular outlined badge. */
  icon?: ReactNode;
  /** Short trailing tag (for example the experimental `EXP` marker). */
  badge?: string;
  selected?: boolean;
  disabled?: boolean;
}

export interface NativeSelectSheetProps {
  visible: boolean;
  title: string;
  subtitle?: string;
  rows: readonly NativeSelectRow[];
  /** Disables every row and the close affordance while a write is in flight. */
  busy?: boolean;
  error?: string | null;
  onSelect: (id: string) => void;
  onClose: () => void;
  /** Empty-state copy shown when `rows` is empty. */
  emptyLabel?: string;
  footer?: ReactNode;
}

/** Minimum accessible touch target, per the platform guidance this app follows. */
const ROW_MIN_HEIGHT = 60;

function OptionRow({ row, busy, onPress }: { row: NativeSelectRow; busy: boolean; onPress: () => void }) {
  const colors = useCodexColors();
  const disabled = busy || row.disabled === true;
  const selected = row.selected === true;
  // The visible text alone is ambiguous out of context, so spell the state out.
  const accessibilityLabel = `${row.label}${row.description === undefined ? "" : `，${row.description}`}${
    row.badge === undefined ? "" : `，${row.badge}`
  }${selected ? "，当前选中" : ""}`;
  const content = (
    <>
      {row.icon === undefined ? null : (
        <View
          style={{
            width: 38,
            height: 38,
            borderRadius: 19,
            borderWidth: 1,
            borderColor: selected ? colors.borderStrong : colors.border,
            backgroundColor: selected ? colors.bgPill : "transparent",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          {row.icon}
        </View>
      )}
      <View style={{ flex: 1, gap: 4 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm, flexWrap: "wrap" }}>
          <Text
            style={text(metrics.font.title, {
              color: colors.text,
              weight: selected ? "600" : "400",
              flexShrink: 1,
            })}
          >
            {row.label}
          </Text>
          {row.badge === undefined ? null : (
            <Text style={text(9, { color: colors.textTertiary, weight: "700", letterSpacing: 0.6 })}>{row.badge}</Text>
          )}
        </View>
        {row.description === undefined ? null : (
          <Text style={text(metrics.font.tiny, { color: colors.textSecondary, lineHeight: 19 })}>{row.description}</Text>
        )}
      </View>
      {selected ? (
        <Text style={text(metrics.font.title, { color: colors.text })}>✓</Text>
      ) : null}
    </>
  );
  const base = {
    minHeight: ROW_MIN_HEIGHT,
    paddingHorizontal: metrics.space.xl,
    paddingVertical: metrics.space.md,
    flexDirection: "row" as const,
    alignItems: "center" as const,
    gap: metrics.space.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.hairline,
  };
  if (disabled) {
    return (
      <View accessible accessibilityRole="button" accessibilityState={{ disabled: true, selected }} accessibilityLabel={accessibilityLabel} style={[base, { opacity: 0.45 }]}>
        {content}
      </View>
    );
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected, disabled: false }}
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      style={({ pressed }) => [base, pressed ? { backgroundColor: colors.bgRow } : null]}
    >
      {content}
    </Pressable>
  );
}

export function NativeSelectSheet({
  visible,
  title,
  subtitle,
  rows,
  busy = false,
  error,
  onSelect,
  onClose,
  emptyLabel = "暂无可选项",
  footer,
}: NativeSelectSheetProps) {
  const colors = useCodexColors();
  return (
    <CodexSheet visible={visible} title={title} subtitle={subtitle} bottomInset={metrics.space.xl}
      onClose={() => {
        if (!busy) onClose();
      }}>
      {error ? (
        <Text accessibilityRole="alert" accessibilityLiveRegion="polite"
          style={[text(metrics.font.small, { color: colors.danger, lineHeight: 21 }), { paddingHorizontal: metrics.space.xl, paddingBottom: metrics.space.md }]}>
          {error}
        </Text>
      ) : null}
      {rows.length === 0 ? (
        <Text style={[text(metrics.font.body, { color: colors.textSecondary }), { paddingHorizontal: metrics.space.xl, paddingVertical: metrics.space.lg }]}>
          {emptyLabel}
        </Text>
      ) : (
        rows.map((row) => (
          <OptionRow key={row.id} row={row} busy={busy} onPress={() => onSelect(row.id)} />
        ))
      )}
      {busy ? (
        <Text accessibilityLiveRegion="polite" style={[text(metrics.font.small, { color: colors.textSecondary }), { paddingHorizontal: metrics.space.xl, paddingTop: metrics.space.md }]}>
          正在应用…
        </Text>
      ) : null}
      {footer === undefined ? null : (
        <View style={{ paddingHorizontal: metrics.space.xl, paddingTop: metrics.space.lg }}>{footer}</View>
      )}
    </CodexSheet>
  );
}
