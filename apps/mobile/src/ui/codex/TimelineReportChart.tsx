import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { FlatList, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import type { SessionTimelineValue, TimelineReport } from "@dsh-mobile/protocol";

import { useTheme } from "../../theme/ThemeProvider.tsx";
import { sessionAvatarRing } from "../brand/session-avatar-status.ts";
import { AlertCircleIcon, ChevronRightIcon, FileIcon, ListIcon, TimelineIcon } from "./icons.tsx";
import { ListRow, text } from "./Primitives.tsx";
import { reportLayout, reportOffset, reportPeriod, reportRange, reportTime } from "./TimelineReportLayout.ts";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

interface ReportProps {
  view: SessionTimelineValue;
  onOpen: (id: string) => void;
}

const tones = ["processing", "question", "thinking", "approval", "completed"] as const;
const zoomSteps = [48, 60, 90, 135, 200];

function reportTitle(report: TimelineReport) {
  return report.summary.progress[0] || (report.source === "no-activity" ? "此时段无活动" : "进展报告");
}

function reportAttention({ summary: { userActions, uncertainties } }: TimelineReport) {
  return [userActions.length && `需要你处理 ${userActions.length} 项`, uncertainties.length && `待确认 ${uncertainties.length} 项`]
    .filter(Boolean).join(" · ");
}

export function TimelineReportChart({ view, onOpen }: ReportProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const list = useRef<FlatList<TimelineReport>>(null);
  const [chart, setChart] = useState<boolean>();
  const ordered = useMemo(() => view.reports.slice().sort((a, b) => b.end - a.end || a.level - b.level), [view.reports]);
  const latest = ordered[0];
  if (!latest) return <Text style={text(fonts.small, { color: colors.textSecondary, padding: metrics.space.xl, textAlign: "center" })}>暂无进展报告</Text>;
  return <View style={{ flex: 1 }}>
    {!chart && <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", paddingHorizontal: metrics.space.md }}>
      <Text style={text(fonts.small, { color: colors.textSecondary, flexGrow: 1, paddingHorizontal: 8 })}>{`最新 ${reportTime(latest.end, true)}`}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="查看分层图" style={styles.action} onPress={() => setChart(true)}>
        <TimelineIcon color={colors.replyActionInk} size={16} />
        <Text style={text(fonts.small, { color: colors.replyActionInk, weight: "600" })}>分层图</Text>
      </Pressable>
      <Pressable accessibilityRole="button" style={styles.action} onPress={() => list.current?.scrollToOffset({ offset: 0, animated: false })}>
        <Text style={text(fonts.small, { color: colors.replyActionInk })}>回到最新</Text>
      </Pressable>
    </View>}
    <View style={{ flex: 1 }}>
      <View style={[StyleSheet.absoluteFill, { opacity: chart ? 0 : 1 }]} pointerEvents={chart ? "none" : "auto"}
        accessibilityElementsHidden={!!chart} importantForAccessibility={chart ? "no-hide-descendants" : "auto"}>
        <FlatList ref={list} data={ordered} keyExtractor={item => item.id}
        maintainVisibleContentPosition={{ minIndexForVisible: 0, autoscrollToTopThreshold: 2 }} renderItem={({ item }) => {
          const attention = reportAttention(item);
          const range = `${reportPeriod(view.periodsMs?.[item.level], item.level)} · ${reportRange(item)}`;
          return <ListRow onPress={() => onOpen(item.id)} accessibilityLabel={[range, reportTitle(item), attention].filter(Boolean).join("，")}
            style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.md }}>
            <View style={[styles.file, { backgroundColor: colors.v2Tint }]}><FileIcon color={colors.replyActionInk} size={18} /></View>
            <View style={{ flex: 1, minWidth: 0, gap: 5 }}>
              <Text numberOfLines={2} style={text(fonts.title, { color: colors.text, weight: "600" })}>{reportTitle(item)}</Text>
              <Text style={text(fonts.small, { color: colors.textSecondary })}>{range}</Text>
              {!!attention && <Text style={text(fonts.small, { color: colors.v2Amber })}>{attention}</Text>}
            </View>
            <ChevronRightIcon color={colors.textTertiary} />
          </ListRow>;
        }} />
      </View>
      {chart !== undefined && <View style={[StyleSheet.absoluteFill, { opacity: chart ? 1 : 0 }]} pointerEvents={chart ? "auto" : "none"}
        accessibilityElementsHidden={!chart} importantForAccessibility={chart ? "auto" : "no-hide-descendants"}>
        <ReportLayers view={view} onOpen={onOpen} showList={() => setChart(false)} />
      </View>}
    </View>
  </View>;
}

function ReportLayers({ view, onOpen, showList }: ReportProps & { showList: () => void }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const { resolvedScheme } = useTheme();
  const { fontScale } = useWindowDimensions();
  const tiny = fonts.tiny * fontScale, micro = fonts.micro * fontScale;
  const minHeight = Math.max(56, Math.ceil(tiny * 1.6 + micro * 1.6 + 16));
  const chartPadding = Math.max(18, Math.ceil(micro * 1.5));
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const [zoom, setZoom] = useState(1);
  const [focus, setFocus] = useState<number | null>(null);
  const [offset, setOffset] = useState(0);
  const [viewport, setViewport] = useState(800);
  const [width, setWidth] = useState(360);
  const { reports, periodsMs } = view;
  const layout = useMemo(() => reportLayout({ reports, periodsMs }, zoomSteps[zoom]! * minHeight / 48, minHeight), [reports, periodsMs, zoom, minHeight]);
  const { columns, ticks, height } = layout;
  const previous = useRef(layout);

  // Preserve the visible time when changing scale or receiving newer reports.
  useLayoutEffect(() => {
    const old = previous.current;
    previous.current = layout;
    if (old === layout || !offset) return;
    const y = Math.min(reportOffset(old.ticks, ticks, offset), Math.max(0, height + 2 * chartPadding - viewport));
    if (Math.abs(y - offset) >= 0.5) {
      setOffset(y);
      scroll.current?.scrollTo({ y, animated: false });
    }
  }, [layout, offset, ticks, height, viewport, chartPadding]);

  const muted = text(fonts.tiny, { color: colors.textSecondary });
  const ruler = Math.ceil(micro * 4.4);
  const minWidth = Math.max(48, Math.ceil(tiny * 3.5));
  const selected = focus !== null && columns[focus] ? focus : null;
  const focusWidth = selected === null ? 0 : Math.ceil(tiny * 5);
  const columnStyle = (level: number) => selected === level ? { flex: 4, minWidth: minWidth + focusWidth } : { flex: 1, minWidth };
  const ink = (level: number) => level === 0 ? colors.replyActionInk : sessionAvatarRing(tones[level] ?? "processing", resolvedScheme);
  const top = Math.max(0, offset - viewport);
  const bottom = offset + viewport * 2;
  const narrow = (width - ruler) / columns.length < tiny * 5;
  let lastLabel = -Infinity;
  const shownTicks = ticks.filter(t => {
    if (t.top < top || t.top > bottom || t.top - lastLabel < micro * 3) return false;
    lastLabel = t.top;
    return true;
  });

  return <View style={{ flex: 1, paddingHorizontal: metrics.space.sm }} onLayout={e => setWidth(e.nativeEvent.layout.width)}>
    <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap" }}>
      <Pressable accessibilityRole="button" accessibilityLabel="查看报告列表" style={styles.action} onPress={showList}>
        <ListIcon color={colors.replyActionInk} size={16} />
        <Text style={text(fonts.small, { color: colors.replyActionInk, weight: "600" })}>列表</Text>
      </Pressable>
      <Pressable accessibilityRole="button" onPress={() => scroll.current?.scrollTo({ y: 0, animated: false })}
        style={[styles.action, { marginLeft: "auto" }]}>
        <Text style={text(fonts.small, { color: colors.replyActionInk })}>回到最新</Text>
      </Pressable>
      {[-1, 1].map(step => {
        const disabled = zoomSteps[zoom + step] === undefined;
        return <Pressable key={step} accessibilityRole="button" accessibilityLabel={step < 0 ? "缩小时间轴" : "放大时间轴"}
          disabled={disabled} accessibilityState={{ disabled }} onPress={() => setZoom(zoom + step)}
          style={{ width: 44, minHeight: 44, alignItems: "center", justifyContent: "center", opacity: disabled ? 0.35 : 1 }}>
          <Text style={text(fonts.large, { color: colors.text })}>{step < 0 ? "−" : "＋"}</Text>
        </Pressable>;
      })}
    </View>
    <ScrollView horizontal nestedScrollEnabled contentContainerStyle={{ minWidth: ruler + minWidth * columns.length + focusWidth, flexGrow: 1, flexDirection: "column" }}>
      <View style={{ flexDirection: "row", alignItems: "center", borderBottomWidth: 1, borderBottomColor: colors.border }}>
        <Text style={[muted, { width: ruler }]}>时间</Text>
        {columns.map(({ level, title }) => {
          const compact = selected !== null ? selected !== level : narrow;
          const label = compact ? title.replace("分钟", "m").replace("小时", "h").replace("第", "") : title;
          return <Pressable key={level} accessibilityRole="button" accessibilityLabel={title}
            accessibilityState={{ selected: selected === level }} accessibilityHint={selected === level ? "恢复等宽" : "聚焦此列"}
            onPress={() => setFocus(selected === level ? null : level)} style={[columnStyle(level), { minHeight: 44,
              justifyContent: "center", alignItems: "center", borderBottomWidth: 2, borderBottomColor: selected === level ? ink(level) : "transparent" }]}>
            <Text style={text(fonts.tiny, { color: ink(level), weight: "600" })}>{label}</Text>
          </Pressable>;
        })}
      </View>
      <ScrollView ref={scroll} nestedScrollEnabled style={{ flex: 1 }} contentContainerStyle={{ paddingVertical: chartPadding }}
        scrollEventThrottle={64} onScroll={e => setOffset(Math.max(0, e.nativeEvent.contentOffset.y))}
        onLayout={e => { if (e.nativeEvent.layout.height > 0) setViewport(e.nativeEvent.layout.height); }}>
        <View style={{ height, flexDirection: "row", paddingLeft: ruler }}>
          {shownTicks.map(t => <View key={t.at} pointerEvents="none" style={{ position: "absolute", top: t.top, left: 0, right: 0,
            borderTopColor: colors.hairline, borderTopWidth: 1 }}>
            <Text style={text(fonts.micro, { position: "absolute", top: -micro * 1.4, color: colors.textSecondary,
              width: ruler, textAlign: "center", backgroundColor: colors.bg })}>{reportTime(t.at, true).replace(" ", "\n")}</Text>
          </View>)}
          {columns.map(({ level, blocks, title }) => {
            const blockInk = ink(level);
            return <View key={level} style={columnStyle(level)}>
              {blocks.filter(b => b.top < bottom && b.top + b.height > top).map(b => {
                const { report } = b;
                const label = reportTitle(report);
                const attention = reportAttention(report);
                const count = report.summary.userActions.length + report.summary.uncertainties.length;
                const inset = Math.max(0, Math.min(offset - b.top - chartPadding, b.height - Math.max(60, minHeight)));
                const lines = Math.max(1, Math.min(selected === level ? 8 : 3, Math.floor((b.height - inset - 14 - (attention ? micro * 1.6 : 0)) / (tiny * 1.45))));
                return <Pressable key={report.id} accessibilityRole="button" accessibilityLabel={[title, reportRange(report), attention, label].filter(Boolean).join("，")}
                  onPress={() => onOpen(report.id)} style={({ pressed }) => ({ position: "absolute", top: b.top + 2, left: 2, right: 2,
                    height: Math.max(1, b.height - 4), backgroundColor: `${blockInk}${pressed ? "33" : "14"}`, borderLeftWidth: 3,
                    borderLeftColor: `${blockInk}99`, paddingHorizontal: 4, borderRadius: 6, overflow: "hidden" })}>
                  <View style={{ marginTop: 5 + inset }}>
                    {!!attention && <View style={{ alignSelf: "flex-start", flexDirection: "row", gap: 2, alignItems: "center",
                      backgroundColor: colors.v2Sand, borderRadius: 5, paddingHorizontal: 2 }}>
                      <AlertCircleIcon size={12} color={colors.v2Amber} />
                      <Text numberOfLines={1} style={text(fonts.micro, { color: colors.v2Amber, fontVariant: ["tabular-nums"], weight: "600" })}>
                        {selected === level || (!narrow && selected === null) ? `待办 ${count}` : String(count)}
                      </Text>
                    </View>}
                    <Text numberOfLines={lines} style={text(fonts.tiny, { color: blockInk, weight: "600" })}>{label}</Text>
                  </View>
                  {b.height - inset > 100 && (selected === null || selected === level) &&
                    <Text style={text(fonts.micro, { color: blockInk, marginTop: 4 })}>{`${reportTime(report.start)} – ${reportTime(report.end)}`}</Text>}
                </Pressable>;
              })}
            </View>;
          })}
        </View>
      </ScrollView>
    </ScrollView>
    <Text style={[muted, { textAlign: "center", paddingVertical: 6 }]}>
      {selected === null ? "点列头放大该列" : "再点选中列头恢复等宽"} · 点色块查看报告{ticks.some(t => t.compressed) ? " · 长时段已压缩" : ""}
    </Text>
  </View>;
}

export function TimelineReportDetail({ view, report, onOpen }: ReportProps & { report: TimelineReport }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const heading = text(fonts.title, { color: colors.text, weight: "600" });
  const muted = text(fonts.small, { color: colors.textSecondary });
  const byId = new Map(view.reports.map(item => [item.id, item]));
  const children = report.children.map(id => byId.get(id)).filter((child): child is TimelineReport => !!child && child.level < report.level);
  const groups = [["本时段进展", report.summary.progress], ["需要你处理", report.summary.userActions], ["待确认事项", report.summary.uncertainties]] as const;
  return <View style={{ gap: metrics.space.lg }}>
    <Text style={muted}>{reportPeriod(view.periodsMs?.[report.level], report.level)} · {reportRange(report)}</Text>
    {!!reportAttention(report) && <Text style={text(fonts.small, { color: colors.v2Amber, weight: "600" })}>{reportAttention(report)}</Text>}
    {report.source === "no-activity" && <Text style={muted}>此时段无活动</Text>}
    {groups.map(([title, lines]) => lines.length > 0 && <View key={title} style={[{ gap: metrics.space.sm },
      title === "需要你处理" && { backgroundColor: colors.v2Sand, padding: metrics.space.md, borderRadius: metrics.radius.card }]}>
      <Text accessibilityRole="header" style={heading}>{title}</Text>
      {lines.map((line, index) => <Text key={index} selectable style={text(fonts.body, { color: colors.text,
        lineHeight: Math.round(fonts.body * 1.55) })}>{line}</Text>)}
    </View>)}
    {report.children.length > 0 && <View>
      <Text accessibilityRole="header" style={heading}>包含时段 · {report.children.length}</Text>
      {children.length < report.children.length && <Text style={muted}>有 {report.children.length - children.length} 份报告未加载</Text>}
      {children.map(child => {
        return <ListRow key={child.id} onPress={() => onOpen(child.id)} style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 0 }}>
          <View style={{ flex: 1, gap: 4 }}>
            <Text style={muted}>{reportRange(child)}</Text>
            <Text numberOfLines={2} style={text(fonts.body, { color: colors.text })}>{reportTitle(child)}</Text>
            {!!reportAttention(child) && <Text style={text(fonts.small, { color: colors.v2Amber })}>{reportAttention(child)}</Text>}
          </View>
          <ChevronRightIcon />
        </ListRow>;
      })}
    </View>}
  </View>;
}

const styles = StyleSheet.create({
  action: { minWidth: 44, minHeight: 44, flexDirection: "row", gap: 5, alignItems: "center", justifyContent: "center", paddingHorizontal: 8 },
  file: { width: 36, height: 36, alignItems: "center", justifyContent: "center", borderRadius: 12 },
});
