import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Pressable, ScrollView, Text, View, useWindowDimensions } from "react-native";
import { text } from "./Primitives.tsx";
import type { MarkdownInline, MarkdownNode } from "./markdown.ts";
import { metrics, type CodexColors } from "./tokens.ts";

const pageSize = 50;
const padding = metrics.space.md;
function label(cell: MarkdownInline[]): string {
  return cell.map(item => "content" in item ? item.content : label(item.children)).join("");
}

function columns(available: number, em: number, names: string[], values: string[], samples: number[]) {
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

export function ReplyTable({ node, colors, size, selectable, renderCell }: {
  node: Extract<MarkdownNode, { type: "table" }>;
  colors: CodexColors;
  size: number;
  selectable: boolean;
  renderCell: (cell: MarkdownInline[]) => ReactNode;
}) {
  const window = useWindowDimensions();
  const [width, setWidth] = useState(0);
  const [limit, setLimit] = useState(pageSize);
  const available = Math.max(0, width - 2);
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
  const widths = locked ? lock.widths : names.map(() => Math.max(2 * em + 2 * padding, Math.floor(available / names.length)));
  const horizontal = widths.reduce((sum, w) => sum + w, 0) > available;
  const cellStyle = (header: boolean, column: number) => text(size, { color: colors.text, weight: header ? "600" : "400",
    lineHeight: Math.round(size * 1.5), textAlign: node.alignments[column] ?? "left" });
  const rows = [node.header, ...node.rows.slice(0, limit)];
  const grid = <View>{rows.map((row, r) => (
    <View key={r} style={{ flexDirection: "row", backgroundColor: r ? colors.bgElevated : colors.bgRow }}>
      {row.map((cell, c) => <View key={c} style={{ width: widths[c], minWidth: 0,
        paddingHorizontal: padding, paddingVertical: metrics.space.sm, borderTopWidth: r ? 1 : 0, borderColor: colors.border }}>
        <Text selectable={selectable} accessibilityRole={r ? undefined : "header"}
          accessibilityLabel={r ? `第${r}行，${names[c] || `第${c + 1}列`}，${label(cell)}` : names[c]}
          style={cellStyle(!r, c)}>{renderCell(cell)}</Text>
      </View>)}
    </View>
  ))}</View>;
  const more = Math.min(pageSize, node.rows.length - limit);
  return <View onLayout={event => setWidth(Math.floor(event.nativeEvent.layout.width))}
    style={{ alignSelf: "stretch", minWidth: 0, borderWidth: 1, borderColor: colors.border, borderRadius: metrics.radius.card / 2, overflow: "hidden" }}>
    {available > 0 && first && !locked && <View key={key} pointerEvents="none" importantForAccessibility="no-hide-descendants"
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
    {horizontal ? <ScrollView horizontal nestedScrollEnabled>{grid}</ScrollView> : grid}
    {more > 0 && <Pressable accessibilityRole="button" onPress={() => setLimit(count => count + pageSize)}
      style={{ minHeight: 48, alignItems: "center", justifyContent: "center" }}>
      <Text style={text(size, { color: colors.accent })}>展开后 {more} 行（共 {node.rows.length} 行）</Text>
    </Pressable>}
  </View>;
}
