import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Modal, Pressable, ScrollView, Share, Text, View, useWindowDimensions } from "react-native";
import { screenEdges, useScreenInsets } from "../hooks/useScreenInsets.ts";
import { useMarkdownScroll } from "./MarkdownScroll.tsx";
import { text } from "./Primitives.tsx";
import type { MarkdownInline, MarkdownNode } from "./markdown.ts";
import { metrics, type CodexColors } from "./tokens.ts";

const pageSize = 50;
const privatePadding = 7;
function label(cell: MarkdownInline[]): string {
  return cell.map(item => "content" in item ? item.content : label(item.children)).join("");
}

function columns(available: number, em: number, names: string[], values: string[], samples: number[]) {
  const padding = privatePadding;
  const preferred = names.map(name => /名称|描述|说明|路径|\b(name|description|path)\b/i.test(name));
  const compact = names.map((name, i) => !preferred[i] && (/^[+-]?[\d,.]+%?$/.test(values[i]!) || /序号|状态|^#$/i.test(name)));
  const desired = names.map((_, i) => Math.ceil(Math.max(samples[i]!, samples[i + names.length]!)));
  const widths = desired.map((width, i) => Math.ceil(Math.max(em, Math.min(width, em * (compact[i] ? 2 : 4)))));
  let spare = available - widths.reduce((sum, w) => sum + w + 2 * padding, 0);
  function distribute(weights: number[], fill = false) {
    let total = weights.reduce((a, b) => a + b, 0);
    let budget = fill ? spare : Math.min(spare, total);
    for (const [i, weight] of weights.entries()) {
      if (!weight || budget <= 0) continue;
      const add = Math.round(weight * budget / total);
      widths[i]! += add;
      total -= weight;
      budget -= add;
      spare -= add;
    }
  }
  // 最小宽度之外先补名称列缺口，再按比例满足其余列，剩余空间不摊给短数字。
  const deficits = desired.map((w, i) => Math.max(0, w - widths[i]!));
  distribute(deficits.map((gap, i) => preferred[i] ? gap : 0));
  distribute(deficits.map((gap, i) => preferred[i] ? 0 : gap));
  const grow = preferred.some(Boolean) ? preferred : compact.map(short => !short);
  distribute(grow.some(Boolean) ? grow.map(Number) : names.map(() => 1), true);
  return widths.map(w => w + 2 * padding);
}

interface TableProps {
  node: Extract<MarkdownNode, { type: "table" }>;
  colors: CodexColors;
  size: number;
  selectable: boolean;
  adaptive: boolean;
  onCopy?: ((value: string) => void | Promise<unknown>) | undefined;
  renderCell: (cell: MarkdownInline[], size?: number) => ReactNode;
}

export function ReplyTable({ node, colors, size, selectable, renderCell, adaptive, onCopy }: TableProps) {
  const window = useWindowDimensions();
  const [width, setWidth] = useState(0);
  const [limit, setLimit] = useState(pageSize);
  const [expanded, setExpanded] = useState(false);
  const [height, setHeight] = useState(0);
  const maxHeight = Math.max(144, Math.min(320, Math.floor(window.height * 0.4)));
  const clipped = height > maxHeight;
  const scroll = useMarkdownScroll(clipped);
  const available = Math.max(0, width - (adaptive ? 0 : 2));
  const padding = adaptive ? privatePadding : metrics.space.md;
  const first = node.partialRow && node.rows.length === 1 ? undefined : node.rows[0];
  const names = node.header.map(label);
  const key = JSON.stringify([available, window.width, window.fontScale, size, node.header, first]);
  // 解析器可在追加时重建节点。只按首个完整样本和几何信息失效，旧布局回调不覆盖新值。
  const batch = useMemo(() => ({ measured: new Map<number, number>(), active: true }), [key]);
  useEffect(() => {
    batch.active = true;
    return () => { batch.active = false; };
  }, [batch]);
  const [lock, setLock] = useState<{ batch: typeof batch; widths: number[] }>();
  const locked = lock?.batch === batch;
  const em = size * window.fontScale;
  const widths = !adaptive ? names.map(() => 168) : locked ? lock.widths : names.map(() => Math.max(2 * em + 2 * padding, Math.floor(available / names.length)));
  const gridWidth = widths.reduce((sum, w) => sum + w, 0);
  const horizontal = gridWidth > available;
  const toolbar = !adaptive || clipped || horizontal || node.rows.length > pageSize;
  const cellStyle = (header: boolean, column: number, font = size) => text(font, { color: colors.text, weight: header ? "600" : "400",
    lineHeight: Math.round(font * (adaptive ? 1.75 : 1.5)), textAlign: node.alignments[column] ?? "left" });
  const rows = [node.header, ...node.rows.slice(0, limit)];
  const grid = (scale = 1, full = false) => <View style={{ width: gridWidth * scale, flexShrink: 0 }} onLayout={full ? undefined : event => {
    const { width, height } = event.nativeEvent.layout;
    scroll.content(width, height);
    setHeight(height);
  }}>{rows.map((row, r) => (
    <View key={r} style={{ flexDirection: "row", backgroundColor: r ? adaptive ? colors.bg : colors.bgElevated : colors.bgRow }}>
      {row.map((cell, c) => <View key={c} style={{ width: widths[c]! * scale, minWidth: 0,
        paddingHorizontal: padding * scale, paddingVertical: (adaptive ? privatePadding : metrics.space.sm) * scale,
        ...(adaptive ? { borderBottomWidth: 1, borderColor: colors.hairline } : { borderTopWidth: r ? 1 : 0, borderColor: colors.border }) }}>
        <Text selectable={selectable} accessibilityRole={r ? undefined : "header"}
          onPress={r || toolbar || full ? undefined : () => setExpanded(true)}
          accessibilityHint={r || toolbar || full ? undefined : "全屏查看表格"}
          accessibilityLabel={r ? `第${r}行，${names[c] || `第${c + 1}列`}，${label(cell)}` : names[c]}
          style={cellStyle(!r, c, size * scale)}>{renderCell(cell, size * scale)}</Text>
      </View>)}
    </View>
  ))}</View>;
  const more = Math.min(pageSize, node.rows.length - limit);
  const body = horizontal ? <ScrollView ref={scroll.horizontal} horizontal style={{ flexShrink: 0 }} nestedScrollEnabled={!clipped} scrollEnabled={!clipped}>{grid()}</ScrollView> : grid();
  const next = more > 0 && <Pressable accessibilityRole="button" onPress={() => setLimit(count => count + pageSize)}
    style={{ minHeight: 48, flexShrink: 1, alignItems: "center", justifyContent: "center" }}>
    <Text style={text(size, { color: colors.accent })}>展开后 {more} 行（共 {node.rows.length} 行）</Text>
  </Pressable>;
  return <View onLayout={event => setWidth(Math.floor(event.nativeEvent.layout.width))}
    style={{ alignSelf: "stretch", minWidth: 0, borderWidth: adaptive ? 0 : 1, borderColor: colors.border, borderRadius: adaptive ? 0 : metrics.radius.card / 2, overflow: "hidden" }}>
    {adaptive && available > 0 && first && !locked && <View key={key} pointerEvents="none" importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden style={{ position: "absolute", width: "100%", height: 1, opacity: 0 }}>
      {/* 横向内容区不限制文字宽度，测量与可见单元格共用字重、行内样式和系统缩放。 */}
      <ScrollView horizontal scrollEnabled={false} contentContainerStyle={{ alignItems: "flex-start" }}>
        {[...node.header, ...first].map((cell, i, samples) => <Text key={i} style={cellStyle(i < names.length, i % names.length)}
          onLayout={event => {
            if (!batch.active || batch.measured.has(i)) return;
            batch.measured.set(i, event.nativeEvent.layout.width);
            if (batch.measured.size === samples.length) {
              const measured = samples.map((_, j) => batch.measured.get(j)!);
              setLock({ batch, widths: columns(available, em, names, first.map(label), measured) });
            }
          }}>{cell.length ? renderCell(cell) : " "}</Text>)}
      </ScrollView>
    </View>}
    {toolbar && <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: metrics.space.sm }}>
      {next || <Text style={text(size, { color: colors.textSecondary })}>表格 · {node.rows.length} 行</Text>}
      <Pressable accessibilityRole="button" accessibilityLabel="全屏查看表格" onPress={() => setExpanded(true)}
        style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}>
        <View style={{ width: 16, height: 16, flexWrap: "wrap", gap: 4 }}>
          {[0, 1, 2, 3].map(i => <View key={i} style={{ width: 6, height: 6, borderColor: colors.textSecondary,
            borderTopWidth: i % 2 ? 0 : 2, borderBottomWidth: i % 2 ? 2 : 0, borderLeftWidth: i < 2 ? 2 : 0, borderRightWidth: i < 2 ? 0 : 2 }} />)}
        </View>
      </Pressable>
    </View>}
    <View {...(clipped || horizontal ? scroll.handlers : {})} collapsable={false} onLayout={({ nativeEvent: { layout } }) => scroll.viewport(layout.width, layout.height)}>
      {clipped ? <ScrollView ref={scroll.vertical} scrollEnabled={false} style={{ height: maxHeight }}>{body}</ScrollView> : body}
    </View>
    {expanded && <TablePreview grid={grid} next={next} colors={colors} raw={node.rawContent} onCopy={onCopy}
      width={gridWidth} close={() => setExpanded(false)} />}
  </View>;
}

function TablePreview({ grid, next, colors, raw, onCopy, width, close }: {
  grid: (scale: number, full: boolean) => ReactNode;
  next: ReactNode;
  colors: CodexColors;
  raw: string | undefined;
  onCopy: TableProps["onCopy"];
  width: number;
  close: () => void;
}) {
  const insets = useScreenInsets();
  const [viewport, setViewport] = useState(0);
  const [manual, setManual] = useState<number>();
  const [notice, setNotice] = useState("");
  const fit = Math.max(0.4, Math.min(1, viewport ? viewport / width : 1));
  const scale = manual ?? fit;
  const zoom = (factor: number) => setManual(previous => Math.max(0.4, Math.min(3, (previous ?? fit) * factor)));
  const scroll = useMarkdownScroll(true, zoom, () => setManual(manual === undefined ? 1 : undefined));
  const copy = async () => {
    if (!raw) return;
    setNotice("");
    try {
      if (onCopy) await onCopy(raw);
      else await Share.share({ message: raw });
    } catch { setNotice(onCopy ? "复制失败" : "分享失败"); }
  };
  const button = (title: string, press: () => void, label = title) => <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={press}
    style={{ minHeight: 44, minWidth: 44, alignItems: "center", justifyContent: "center", paddingHorizontal: 8 }}>
    <Text style={text(metrics.font.body, { color: colors.mentionInk })}>{title}</Text>
  </Pressable>;
  return <Modal visible statusBarTranslucent onRequestClose={close}>
    <View style={{ flex: 1, ...screenEdges(insets), paddingBottom: insets.bottom, backgroundColor: colors.bg }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        {button("返回", close)}
        <Text accessibilityLiveRegion="polite" style={text(metrics.font.body, { color: colors.text, weight: "600" })}>{notice || "表格预览"}</Text>
        {raw && button(onCopy ? "复制" : "分享", copy, onCopy ? "复制原始 Markdown 表格" : "分享原始 Markdown 表格")}
      </View>
      <View {...scroll.handlers} collapsable={false} style={{ flex: 1 }} onLayout={({ nativeEvent: { layout } }) => {
        scroll.viewport(layout.width, layout.height);
        setViewport(layout.width);
      }}>
        <ScrollView ref={scroll.vertical} scrollEnabled={false} style={{ flex: 1 }}>
          <ScrollView ref={scroll.horizontal} horizontal style={{ flexShrink: 0 }} scrollEnabled={false} onContentSizeChange={scroll.content}>
            {grid(scale, true)}
          </ScrollView>
        </ScrollView>
      </View>
      {next}
      <View style={{ flexDirection: "row", justifyContent: "center", flexWrap: "wrap" }}>
        {button("−", () => zoom(1 / 1.2), "缩小表格")}
        {button(`${Math.round(scale * 100)}%`, () => setManual(1), "恢复原始大小")}
        {button("＋", () => zoom(1.2), "放大表格")}
        {button("适应宽度", () => setManual(undefined))}
      </View>
    </View>
  </Modal>;
}
