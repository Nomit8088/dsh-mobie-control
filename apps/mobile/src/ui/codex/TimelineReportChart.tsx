import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import type { SessionTimelineValue, TimelineReport } from "@dsh-mobile/protocol";

import { useTheme } from "../../theme/ThemeProvider.tsx";
import { sessionAvatarRing } from "../brand/session-avatar-status.ts";
import { ChevronRightIcon } from "./icons.tsx";
import { ListRow, text } from "./Primitives.tsx";
import { reportLayout, reportOffset, reportPeriod, reportRange, reportTime } from "./TimelineReportLayout.ts";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

interface ReportProps {
  view: SessionTimelineValue;
  onOpen: (id: string) => void;
}

const tones = ["processing", "question", "thinking", "approval", "completed"] as const;
const zoomSteps = [48, 60, 90, 135, 200];
const chartPadding = 18;

function reportTitle(report: TimelineReport) {
  return report.summary.progress[0] || (report.source === "no-activity" ? "此时段无活动" : "进展报告");
}

export function TimelineReportChart({ view, onOpen }: ReportProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const { resolvedScheme } = useTheme();
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const [zoom, setZoom] = useState(1);
  const [focus, setFocus] = useState<number | null>(null);
  const [offset, setOffset] = useState(0);
  const [viewport, setViewport] = useState(800);
  const [width, setWidth] = useState(360);
  const { reports, periodsMs } = view;
  const layout = useMemo(() => reportLayout({ reports, periodsMs }, zoomSteps[zoom]!), [reports, periodsMs, zoom]);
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
  }, [layout, offset, ticks, height, viewport]);

  const muted = text(fonts.tiny, { color: colors.textSecondary });
  const latest = ticks[0];
  if (!latest) return <Text style={[muted, { padding: metrics.space.xl, textAlign: "center" }]}>暂无进展报告</Text>;
  const ruler = Math.ceil(fonts.micro * 4.4);
  const selected = focus !== null && columns[focus] ? focus : null;
  const columnStyle = (level: number) => ({ flex: selected === level ? 4 : 1, minWidth: 44 });
  const ink = (level: number) => sessionAvatarRing(tones[level] ?? "processing", resolvedScheme);
  const top = Math.max(0, offset - viewport);
  const bottom = offset + viewport * 2;
  const narrow = (width - ruler) / columns.length < fonts.tiny * 5;
  let lastLabel = -Infinity;
  const shownTicks = ticks.filter(t => {
    if (t.top < top || t.top > bottom || t.top - lastLabel < fonts.micro * 3) return false;
    lastLabel = t.top;
    return true;
  });

  return <View style={{ flex: 1, paddingHorizontal: metrics.space.sm }} onLayout={e => setWidth(e.nativeEvent.layout.width)}>
    <View style={{ flexDirection: "row", alignItems: "center" }}>
      <Text style={[muted, { flex: 1 }]}>{`最新 ${reportTime(latest.at, true)}`}</Text>
      <Pressable accessibilityRole="button" onPress={() => scroll.current?.scrollTo({ y: 0, animated: false })}
        style={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 8 }}>
        <Text style={text(fonts.small, { color: colors.mentionInk })}>回到最新</Text>
      </Pressable>
      {[-1, 1].map(step => {
        const disabled = zoomSteps[zoom + step] === undefined;
        return <Pressable key={step} accessibilityRole="button" accessibilityLabel={step < 0 ? "缩小时间轴" : "放大时间轴"}
          disabled={disabled} accessibilityState={{ disabled }} onPress={() => setZoom(zoom + step)}
          style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center", opacity: disabled ? 0.35 : 1 }}>
          <Text style={text(fonts.large, { color: colors.text })}>{step < 0 ? "−" : "＋"}</Text>
        </Pressable>;
      })}
    </View>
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
    <ScrollView ref={scroll} style={{ flex: 1 }} contentContainerStyle={{ paddingVertical: chartPadding }}
      scrollEventThrottle={64} onScroll={e => setOffset(Math.max(0, e.nativeEvent.contentOffset.y))}
      onLayout={e => { if (e.nativeEvent.layout.height > 0) setViewport(e.nativeEvent.layout.height); }}>
      <View style={{ height, flexDirection: "row", paddingLeft: ruler }}>
        {shownTicks.map(t => <View key={t.at} pointerEvents="none" style={{ position: "absolute", top: t.top, left: 0, right: 0,
          borderTopColor: colors.hairline, borderTopWidth: 1 }}>
          <Text style={text(fonts.micro, { position: "absolute", top: -fonts.micro * 1.4, color: colors.textSecondary,
            width: ruler, textAlign: "center", backgroundColor: colors.bg })}>{reportTime(t.at, true).replace(" ", "\n")}</Text>
        </View>)}
        {columns.map(({ level, blocks, title }) => {
          const blockInk = ink(level);
          return <View key={level} style={columnStyle(level)}>
            {blocks.filter(b => b.top < bottom && b.top + b.height > top).map(b => {
              const { report } = b;
              const label = reportTitle(report);
              const inset = Math.max(0, Math.min(offset - b.top - 16, b.height - 60));
              const lines = Math.max(1, Math.min(selected === level ? 8 : 3, Math.floor((b.height - inset - 14) / (fonts.tiny * 1.45))));
              return <Pressable key={report.id} accessibilityRole="button" accessibilityLabel={`${title}，${reportRange(report)}，${label}`}
                onPress={() => onOpen(report.id)} style={({ pressed }) => ({ position: "absolute", top: b.top + 2, left: 2, right: 2,
                  height: Math.max(1, b.height - 4), backgroundColor: `${blockInk}${pressed ? "33" : "14"}`, borderLeftWidth: 3,
                  borderLeftColor: `${blockInk}99`, paddingHorizontal: 4, borderRadius: 6, overflow: "hidden" })}>
                <Text numberOfLines={lines} style={text(fonts.tiny, { marginTop: 5 + inset, color: blockInk, weight: "600" })}>{label}</Text>
                {b.height - inset > 100 && (selected === null || selected === level) &&
                  <Text style={text(fonts.micro, { color: blockInk, marginTop: 4 })}>{`${reportTime(report.start)} – ${reportTime(report.end)}`}</Text>}
              </Pressable>;
            })}
          </View>;
        })}
      </View>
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
  const groups = [["本时段进展", report.summary.progress], ["待确认事项", report.summary.uncertainties], ["需要你处理", report.summary.userActions]] as const;
  return <View style={{ gap: metrics.space.lg }}>
    <Text style={muted}>{reportPeriod(view.periodsMs?.[report.level], report.level)} · {reportRange(report)}</Text>
    {report.source === "no-activity" && <Text style={muted}>此时段无活动</Text>}
    {groups.map(([title, lines]) => lines.length > 0 && <View key={title} style={{ gap: metrics.space.sm }}>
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
          </View>
          <ChevronRightIcon />
        </ListRow>;
      })}
    </View>}
  </View>;
}
