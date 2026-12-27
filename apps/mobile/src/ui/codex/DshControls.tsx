/** DSH controls sharing the current GPT grayscale visual language. */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Pressable, ScrollView, Text, TextInput, View, useWindowDimensions, type TextStyle } from "react-native";
import { text } from "./Primitives.tsx";
import { CheckIcon, ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon } from "./icons.tsx";
import { CodexSheet, SheetRow } from "./Sheet.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export type DshControlAction = void | Promise<unknown>;
export interface DshConfigItem {
  key: string;
  label: string;
  accessibilityLabel?: string;
  disabled?: boolean;
  icon?: ReactNode;
  compactLabel?: string;
  onPress: () => void;
}
export interface DshConfigBarProps { items: readonly DshConfigItem[]; compact?: boolean }

/** The primary controls share the available width. */
export function DshConfigBar({ items, compact = false }: DshConfigBarProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const { width } = useWindowDimensions();
  if (compact) return <View style={{ flexDirection: "row", paddingHorizontal: metrics.space.lg, alignItems: "center", minHeight: 36 }}>
    {items.map((item, index) => <Pressable key={item.key} accessibilityRole="button" accessibilityLabel={item.accessibilityLabel ?? item.label} hitSlop={{ top: 4, bottom: 4 }}
      accessibilityState={{ disabled: item.disabled === true }} disabled={item.disabled} onPress={item.onPress}
      style={({ pressed }) => ({ minHeight: 36, minWidth: 44, flex: index === 0 ? 1 : undefined,
        maxWidth: index === 0 ? undefined : "48%", flexDirection: "row", alignItems: "center", gap: 5,
        paddingHorizontal: 6, borderRadius: 12, backgroundColor: pressed ? colors.bgRow : "transparent", opacity: item.disabled ? 0.45 : 1 })}>
      {item.icon}
      <Text numberOfLines={1} style={text(fonts.small, { color: colors.textSecondary, flexShrink: 1 })}>{item.compactLabel ?? item.label}</Text>
      <ChevronDownIcon size={13} color={colors.textTertiary} />
    </Pressable>)}
  </View>;
  const primaryCount = Math.max(1, Math.min(2, items.length));
  const itemMaxWidth = Math.max(86, (width - metrics.space.lg * 2 - metrics.space.sm * (primaryCount - 1)) / primaryCount);
  return <ScrollView horizontal style={{ flexGrow: 0 }} showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled"
    contentContainerStyle={{ paddingHorizontal: metrics.space.lg, gap: metrics.space.sm, alignItems: "center" }}>
    {items.map((item) => <Pressable key={item.key} accessibilityRole="button" accessibilityLabel={item.accessibilityLabel ?? item.label}
      accessibilityState={{ disabled: item.disabled === true }} disabled={item.disabled} onPress={item.onPress}
      style={({ pressed }) => ({ minHeight: 44, maxWidth: itemMaxWidth, flexDirection: "row", alignItems: "center", gap: 4,
        justifyContent: "center", paddingHorizontal: metrics.space.md, paddingVertical: metrics.space.sm,
        borderRadius: metrics.radius.chip, borderWidth: 1, borderColor: colors.border,
        backgroundColor: pressed ? colors.bgRow : colors.bgPillIdle, opacity: item.disabled ? 0.45 : 1 })}>
      <Text numberOfLines={1} style={text(fonts.small, { color: colors.textSecondary, flexShrink: 1 })}>{item.label}</Text>
      <ChevronDownIcon size={13} color={colors.textTertiary} />
    </Pressable>)}
  </ScrollView>;
}

export interface DshSelectionOption { id: string; label: string; description?: string; selected?: boolean; disabled?: boolean; valueLabel?: string; disclosure?: boolean;
  /**
   * Status chips drawn before the value/checkmark, e.g. the workspace picker's
   * 「2 运行中」/「1 待审批」. Kept as a node so this generic sheet stays free of
   * workspace-specific semantics.
   */
  badges?: ReactNode;
  /**
   * Spoken form of {@link badges}. A node cannot be read back, so the caller
   * supplies the same facts as text and the row announces both; without it a
   * screen-reader user would not learn that a workspace is busy.
   */
  badgesLabel?: string }
export interface DshSelectionSheetProps {
  visible: boolean;
  title: string;
  subtitle?: string;
  options: readonly DshSelectionOption[];
  busy?: boolean;
  error?: string | null;
  onSelect: (id: string) => DshControlAction;
  onClose: () => void;
  footer?: ReactNode;
  onBack?: () => void;
  showSearch?: boolean;
}

function ErrorLine({ message }: { message?: string | null }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  if (!message) return null;
  return <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.danger, lineHeight: Math.round(fonts.small * 1.55) })}>{message}</Text>;
}

/** Search only the actual host catalog; callbacks own every mutation. */
export function DshSelectionSheet({ visible, title, subtitle, options, busy = false, error, onSelect, onClose, footer, onBack, showSearch = true }: DshSelectionSheetProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [query, setQuery] = useState("");
  const [selecting, setSelecting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const lock = useRef(false);
  const blocked = busy || selecting;
  useEffect(() => { setQuery(""); setLocalError(null); }, [visible, title]);
  const filtered = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    return options.filter((option) => `${option.label} ${option.description ?? ""}`.toLocaleLowerCase().includes(needle));
  }, [options, query]);
  async function select(option: DshSelectionOption): Promise<void> {
    if (busy || lock.current || option.disabled) return;
    lock.current = true;
    setSelecting(true);
    setLocalError(null);
    try { await onSelect(option.id); }
    catch (cause) { setLocalError(cause instanceof Error ? cause.message : "选择失败，请重试。"); }
    finally { lock.current = false; setSelecting(false); }
  }
  return <CodexSheet visible={visible} title={title} subtitle={subtitle} bottomInset={12} scroll
    onClose={() => { if (!busy && !lock.current) onClose(); }}>
    <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.sm, paddingBottom: metrics.space.md }}>
      {onBack ? <Pressable accessibilityRole="button" accessibilityLabel="返回模型列表" disabled={blocked}
        onPress={() => { if (!busy && !lock.current) onBack(); }}
        style={({ pressed }) => ({ minHeight: 44, flexDirection: "row", gap: metrics.space.xs, alignItems: "center", opacity: blocked ? 0.45 : 1, backgroundColor: pressed ? colors.bgRow : "transparent" })}>
        <ChevronLeftIcon color={colors.textSecondary} />
        <Text style={text(fonts.body, { color: colors.textSecondary })}>返回模型列表</Text>
      </Pressable> : null}
      {showSearch ? <TextInput accessibilityLabel={`搜索${title}`} placeholder="搜索名称或说明" placeholderTextColor={colors.textTertiary}
        value={query} onChangeText={setQuery} autoCorrect={false} editable={!blocked}
        style={[text(fonts.body, { color: colors.text }), { minHeight: 44, paddingHorizontal: metrics.space.md,
          paddingVertical: metrics.space.md, borderRadius: metrics.radius.chip, backgroundColor: colors.bgRow, borderWidth: 1, borderColor: colors.border }]} /> : null}
      <ErrorLine message={error || localError} />
      {blocked ? <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.textSecondary })}>正在加载…</Text> : null}
    </View>
    {filtered.length === 0 ? blocked || error || localError ? null : <Text style={text(fonts.body, { color: colors.textSecondary, paddingHorizontal: metrics.space.xl, paddingVertical: metrics.space.lg })}>
      {options.length === 0 ? "暂无可选项" : "没有匹配的选项"}
    </Text> : filtered.map((option) => {
      const accessibilityLabel = `${option.label}${option.description ? `，${option.description}` : ""}${option.badgesLabel ? `，${option.badgesLabel}` : ""}${option.valueLabel ? `，思考强度：${option.valueLabel}` : ""}${option.disclosure ? "，选择思考强度" : ""}`;
      const trailing = <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm, maxWidth: "52%" }}>
        {option.badges}
        {option.valueLabel ? <Text style={text(fonts.small, { color: colors.textSecondary, flexShrink: 1 })}>{option.valueLabel}</Text> : null}
        {option.selected ? <CheckIcon size={18} color={colors.replyActionInk} /> : null}
        {option.disclosure ? <ChevronRightIcon size={15} color={colors.textTertiary} /> : null}
      </View>;
      return blocked || option.disabled ? <View key={option.id} accessible accessibilityRole="button" accessibilityLabel={accessibilityLabel}
        accessibilityState={{ disabled: true, selected: option.selected === true }}
        style={{ minHeight: 44, paddingHorizontal: metrics.space.xl, paddingVertical: metrics.space.md + 2,
          borderBottomWidth: 1, borderBottomColor: colors.hairline, flexDirection: "row", alignItems: "center", gap: metrics.space.md,
          opacity: 0.45, backgroundColor: option.selected ? colors.bgRow : "transparent" }}>
        <View style={{ flex: 1, gap: 4 }}>
          <Text style={text(fonts.body, { color: colors.text, weight: option.selected ? "600" : "400" })}>{option.label}</Text>
          {option.description ? <Text style={text(fonts.small, { color: colors.textSecondary, lineHeight: Math.round(fonts.small * 1.55) })}>{option.description}</Text> : null}
        </View>
        {trailing}
      </View> : <SheetRow key={option.id} title={option.label} note={option.description} selected={option.selected}
        accessibilityLabel={accessibilityLabel} onPress={() => void select(option)} trailing={trailing} />;
    })}
    {footer === undefined ? null : <View style={{ paddingHorizontal: metrics.space.xl, paddingTop: metrics.space.lg }}>{footer}</View>}
  </CodexSheet>;
}

export interface SessionMetricsBarProps {
  turns?: number | null;
  steps?: number | null;
  tokensPerSecond?: number | null;
  cacheHitPercent?: number | null;
  contextTokens?: number | null;
  contextLimit?: number | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  cachedTokens?: number | null;
  cost?: number | string | null;
  workspaceLabel?: string | null;
  presetLabel?: string | null;
  presetDescription?: string | null;
}
function formatNumber(value: number | null | undefined, fractionDigits = 2): string {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value.toLocaleString(undefined, { maximumFractionDigits: fractionDigits }) : "—";
}
function formatCount(value: number | null | undefined): string { return formatNumber(value, 0); }

/** The session's own Agent preset is read-only context, never a composer control. */
export function SessionMetricsBar({ turns, steps, tokensPerSecond, cacheHitPercent, contextTokens, contextLimit,
  inputTokens, outputTokens, cachedTokens, cost, workspaceLabel, presetLabel, presetDescription }: SessionMetricsBarProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [expanded, setExpanded] = useState(false);
  const cache = typeof cacheHitPercent === "number" && cacheHitPercent <= 100 && cacheHitPercent >= 0 && Number.isFinite(cacheHitPercent)
    ? cacheHitPercent < 100 && cacheHitPercent.toFixed(2) === "100.00" ? "<100%" : `${formatNumber(cacheHitPercent)}%` : "—";
  const costLabel = typeof cost === "string" ? cost.trim() || "—" : formatNumber(cost, 6);
  const rows: Array<[string, string]> = [
    ["Agent 预设", presetLabel?.trim() || "未提供"], ["工作区", workspaceLabel?.trim() || "—"],
    ["轮数", formatCount(turns)], ["步数", formatCount(steps)],
    ["生成速度", `${formatNumber(tokensPerSecond)} tok/s`], ["缓存命中率", cache],
    ["上下文 Token（估计）", formatCount(contextTokens)], ["上下文上限", formatCount(contextLimit)],
    ["输入 Token", formatCount(inputTokens)], ["输出 Token", formatCount(outputTokens)], ["缓存 Token", formatCount(cachedTokens)],
    ...(cost === null || cost === undefined ? [] : [["费用", costLabel] as [string, string]]),
  ];
  const summary = `轮 ${formatCount(turns)} · 步 ${formatCount(steps)} · ${formatNumber(tokensPerSecond)} tok/s · 缓存 ${cache} · 上下文 ${formatCount(contextTokens)}/${formatCount(contextLimit)}`;
  const statStyle: TextStyle = text(fonts.tiny, { color: colors.textSecondary, lineHeight: Math.round(fonts.tiny * 1.6) });
  return <View style={{ borderTopWidth: 1, borderTopColor: colors.hairline }}>
    <Pressable accessibilityRole="button" accessibilityLabel={`上下文与会话信息，Agent 预设 ${presetLabel ?? "未提供"}，${summary}，点击${expanded ? "收起" : "展开"}详情`}
      accessibilityState={{ expanded }} onPress={() => setExpanded((value) => !value)}
      style={({ pressed }) => ({ minHeight: 44, paddingHorizontal: metrics.space.lg, paddingVertical: metrics.space.sm,
        justifyContent: "center", backgroundColor: pressed ? colors.bgRow : "transparent" })}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: metrics.space.sm, marginBottom: 2 }}>
        <Text numberOfLines={1} style={text(fonts.small, { color: colors.textSecondary, flex: 1 })}>Agent · {presetLabel?.trim() || "未提供"}</Text>
        <Text style={statStyle}>{expanded ? "▴" : "▾"}</Text>
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: metrics.space.sm }}>
        <Text style={statStyle}>轮 {formatCount(turns)} · 步 {formatCount(steps)}</Text>
        <Text style={statStyle}>{formatNumber(tokensPerSecond)} tok/s</Text>
        <Text style={statStyle}>缓存 {cache}</Text>
        <Text style={statStyle}>上下文 ≈{formatCount(contextTokens)}/{formatCount(contextLimit)}</Text>
      </View>
    </Pressable>
    {expanded ? <View style={{ paddingHorizontal: metrics.space.lg, paddingBottom: metrics.space.md, gap: metrics.space.sm }}>
      {rows.map(([label, value]) => <View key={label} style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", gap: metrics.space.sm }}>
        <Text style={text(fonts.small, { color: colors.textSecondary })}>{label}</Text>
        <Text selectable style={text(fonts.small, { color: colors.text, flexShrink: 1 })}>{value}</Text>
      </View>)}
      {presetDescription ? <Text style={text(fonts.small, { color: colors.textSecondary, lineHeight: Math.round(fonts.small * 1.55) })}>{presetDescription}</Text> : null}
      <Text style={text(fonts.tiny, { color: colors.textTertiary, lineHeight: Math.round(fonts.tiny * 1.55) })}>新会话的默认 Agent 预设可在设置中选择。</Text>
      <Text style={text(fonts.tiny, { color: colors.textTertiary, lineHeight: Math.round(fonts.tiny * 1.55) })}>— 表示电脑未提供该指标。速率为生成 Token / 解码时间；缓存命中只计算输入侧。上下文为下一次请求的估计占用，不是累计费用。</Text>
    </View> : null}
  </View>;
}
