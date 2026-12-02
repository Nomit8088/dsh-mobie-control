import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Modal, Pressable, ScrollView, Text, View } from "react-native";
import type { TurnDiffFile, TurnDiffPatch, TurnDiffSummary } from "@dsh-mobile/protocol";
import type { DiffLineSelection, DiffQuotedLine } from "../../chat/diff-quote.ts";
import type { PlatformBusinessStore } from "../../store/platform-business.ts";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { screenEdges, useScreenInsets } from "../hooks/useScreenInsets.ts";
import { useModalOrientation } from "../hooks/useScreenOrientation.ts";
import { diffLanguageForPath, SYNTAX_COLORS, tokenizeCodeLine } from "./diff-highlight.ts";
import { FileTypeBadge } from "./FileTypeBadge.tsx";
import { CloseIcon } from "./icons.tsx";
import { ActionButton, text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

interface LineSelectionState {
  hunkIndex: number;
  anchor: number;
  focus: number;
}

interface ParsedHunkRow {
  prefix: "+" | "-" | " ";
  oldLine?: number | undefined;
  newLine?: number | undefined;
  content: string;
}

function buildHunkRows(hunk: { oldStart: number; newStart: number; lines: readonly string[] }): ParsedHunkRow[] {
  let oldLine = hunk.oldStart;
  let newLine = hunk.newStart;
  return hunk.lines.map((raw) => {
    const prefix: "+" | "-" | " " = raw.startsWith("+") ? "+" : raw.startsWith("-") ? "-" : " ";
    const content = raw.startsWith("+") || raw.startsWith("-") || raw.startsWith(" ") ? raw.slice(1) : raw;
    if (prefix === "+") {
      return { prefix, newLine: newLine++, content };
    }
    if (prefix === "-") {
      return { prefix, oldLine: oldLine++, content };
    }
    return { prefix, oldLine: oldLine++, newLine: newLine++, content };
  });
}

export function TurnDiffModal({
  visible,
  business,
  sessionId,
  eventSeq,
  summary,
  initialIndex,
  headerSubtitle,
  loadPatch,
  onClose,
  onQuoteDiff,
}: {
  visible: boolean;
  business: Pick<PlatformBusinessStore, "readTurnDiffPatch">;
  sessionId: string;
  eventSeq: number;
  summary: TurnDiffSummary;
  initialIndex: number;
  headerSubtitle?: string | undefined;
  loadPatch?: ((file: TurnDiffFile, signal: AbortSignal) => Promise<TurnDiffPatch | null>) | undefined;
  onClose: () => void;
  onQuoteDiff?: ((selection: DiffLineSelection) => void) | undefined;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const insets = useScreenInsets();
  const { resolvedScheme } = useTheme();
  const orientation = useModalOrientation(visible);

  const fallbackIndex = summary.files[0]?.index ?? 0;
  const [activeIndex, setActiveIndex] = useState<number>(initialIndex);
  const [patchCache, setPatchCache] = useState<Record<number, TurnDiffPatch | null>>({});
  const [wrapLines, setWrapLines] = useState(false);
  const [selection, setSelection] = useState<LineSelectionState | null>(null);

  useEffect(() => {
    if (!visible) return;
    setActiveIndex(summary.files.some((f) => f.index === initialIndex) ? initialIndex : fallbackIndex);
    setPatchCache({});
    setSelection(null);
  }, [eventSeq, fallbackIndex, initialIndex, sessionId, summary, visible]);

  const activeFile = summary.files.find((f) => f.index === activeIndex) ?? summary.files[0];
  const fileIndex = activeFile?.index ?? activeIndex;
  const hasCached = Object.prototype.hasOwnProperty.call(patchCache, fileIndex);
  const patch = hasCached ? patchCache[fileIndex] : undefined;

  useEffect(() => {
    if (!visible || !activeFile || hasCached) return;
    const abort = new AbortController();
    const settle = (value: TurnDiffPatch | null) => {
      if (!abort.signal.aborted) {
        setPatchCache((previous) => ({ ...previous, [fileIndex]: value }));
      }
    };
    const fetchPatch = loadPatch
      ? loadPatch(activeFile, abort.signal)
      : business.readTurnDiffPatch(sessionId, eventSeq, fileIndex, abort.signal);
    void fetchPatch.then(settle).catch(() => settle(null));
    return () => abort.abort();
  }, [activeFile, business, eventSeq, fileIndex, hasCached, loadPatch, sessionId, visible]);

  const language = activeFile ? diffLanguageForPath(activeFile.path) : null;
  const syntaxPalette = SYNTAX_COLORS[resolvedScheme];
  const mono = text(fonts.tiny, { mono: true, color: colors.text, lineHeight: Math.round(fonts.tiny * 1.48) });

  const hunksWithRows = useMemo(() => {
    if (patch?.kind !== "text") return [];
    return patch.hunks.map((hunk) => ({
      header: `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`,
      rows: buildHunkRows(hunk),
    }));
  }, [patch]);

  const selectedDiff = useMemo<DiffLineSelection | null>(() => {
    if (!selection || !activeFile || patch?.kind !== "text") return null;
    const hunk = hunksWithRows[selection.hunkIndex];
    if (!hunk) return null;
    const lo = Math.min(selection.anchor, selection.focus);
    const hi = Math.max(selection.anchor, selection.focus);
    const lines: DiffQuotedLine[] = hunk.rows.slice(lo, hi + 1);
    return lines.length > 0 ? { path: activeFile.path, lines } : null;
  }, [activeFile, hunksWithRows, patch?.kind, selection]);

  const selectFile = (index: number) => {
    setActiveIndex(index);
    setSelection(null);
  };

  const toggleLine = (hunkIndex: number, lineIndex: number) => {
    if (!onQuoteDiff) return;
    setSelection((previous) => {
      if (!previous || previous.hunkIndex !== hunkIndex) {
        return { hunkIndex, anchor: lineIndex, focus: lineIndex };
      }
      if (previous.anchor === lineIndex && previous.focus === lineIndex) {
        return null;
      }
      return { hunkIndex, anchor: previous.anchor, focus: lineIndex };
    });
  };

  const fileSlash = activeFile ? activeFile.path.lastIndexOf("/") : -1;
  const fileName = activeFile ? activeFile.path.slice(fileSlash + 1) : "文件差异";
  const selectionStart = selection ? Math.min(selection.anchor, selection.focus) : -1;
  const selectionEnd = selection ? Math.max(selection.anchor, selection.focus) : -1;

  const renderCodeContent = () => (
    <View style={{ flexGrow: 1, backgroundColor: colors.bg }}>
      {hunksWithRows.map((hunk, hunkIndex) => (
        <View key={hunkIndex}>
          <Text
            selectable
            style={[mono, { backgroundColor: colors.bgRow, color: colors.textSecondary, paddingHorizontal: 10, paddingVertical: 4 }]}
          >
            {hunk.header}
          </Text>
          {hunk.rows.map((row, lineIndex) => {
            const added = row.prefix === "+";
            const removed = row.prefix === "-";
            const isSelected = selection?.hunkIndex === hunkIndex && lineIndex >= selectionStart && lineIndex <= selectionEnd;
            const oldLabel = row.oldLine === undefined ? "" : String(row.oldLine);
            const newLabel = row.newLine === undefined ? "" : String(row.newLine);
            const gutter = `${oldLabel.padStart(4)} ${newLabel.padStart(4)} ${row.prefix}`;
            const segments = tokenizeCodeLine(row.content, language);
            const rowBg = isSelected
              ? colors.accentSoft
              : added
                ? colors.onlineSoft
                : removed
                  ? colors.dangerSoft
                  : "transparent";

            const lineInner = (
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "flex-start",
                  backgroundColor: rowBg,
                  borderLeftWidth: isSelected ? 3 : 0,
                  borderLeftColor: isSelected ? colors.accent : "transparent",
                  paddingHorizontal: 8,
                  paddingVertical: 1,
                }}
              >
                <Text
                  style={[
                    mono,
                    {
                      color: added ? colors.online : removed ? colors.danger : colors.textTertiary,
                      marginRight: 8,
                    },
                  ]}
                >
                  {gutter}
                </Text>
                <Text
                  selectable={!onQuoteDiff}
                  style={[
                    mono,
                    wrapLines ? { flex: 1, flexShrink: 1 } : undefined,
                  ]}
                >
                  {segments.length === 0 ? " " : segments.map((seg, segIndex) => (
                    <Text
                      key={segIndex}
                      style={{
                        color: seg.kind === "plain"
                          ? (added ? colors.online : removed ? colors.danger : syntaxPalette.plain)
                          : syntaxPalette[seg.kind],
                      }}
                    >
                      {seg.text}
                    </Text>
                  ))}
                </Text>
              </View>
            );

            if (!onQuoteDiff) return <View key={lineIndex}>{lineInner}</View>;
            return (
              <Pressable
                key={lineIndex}
                accessibilityRole="button"
                accessibilityState={{ selected: isSelected }}
                accessibilityLabel={`第 ${row.newLine ?? row.oldLine ?? lineIndex + 1} 行，${added ? "新增" : removed ? "删除" : "上下文"}`}
                onPress={() => toggleLine(hunkIndex, lineIndex)}
                style={({ pressed }) => ({ opacity: pressed ? 0.72 : 1 })}
              >
                {lineInner}
              </Pressable>
            );
          })}
        </View>
      ))}
    </View>
  );

  return (
    <Modal visible={visible} animationType="slide" statusBarTranslucent onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: colors.bg, ...screenEdges(insets) }}>
        <View
          style={{
            minHeight: 56,
            flexDirection: "row",
            alignItems: "center",
            paddingHorizontal: metrics.space.sm,
            paddingVertical: metrics.space.xs,
            gap: metrics.space.xs,
            backgroundColor: colors.bgHeader,
            borderBottomWidth: 1,
            borderBottomColor: colors.border,
          }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="关闭全屏差异"
            onPress={onClose}
            style={({ pressed }) => ({
              width: 44,
              height: 44,
              borderRadius: 22,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: pressed ? colors.bgRow : "transparent",
            })}
          >
            <CloseIcon size={16} color={colors.text} />
          </Pressable>
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text accessibilityRole="header" numberOfLines={1} style={text(fonts.header, { color: colors.text, weight: "600" })}>
              {fileName}
            </Text>
            {activeFile ? (
              <Text numberOfLines={1} ellipsizeMode="middle" style={text(fonts.micro, { color: colors.textSecondary })}>
                {[headerSubtitle, `${activeFile.path} · +${activeFile.added} −${activeFile.deleted}`].filter(Boolean).join(" · ")}
              </Text>
            ) : null}
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={wrapLines ? "切换为不换行" : "切换为自动换行"}
            onPress={() => setWrapLines((v) => !v)}
            style={({ pressed }) => ({
              minHeight: 36,
              paddingHorizontal: metrics.space.sm + 2,
              borderRadius: metrics.radius.chip,
              borderWidth: 1,
              borderColor: wrapLines ? colors.borderStrong : colors.border,
              backgroundColor: pressed ? colors.bgRow : wrapLines ? colors.bgPill : colors.bgPillIdle,
              alignItems: "center",
              justifyContent: "center",
            })}
          >
            <Text style={text(fonts.tiny, { color: colors.text, weight: "600" })}>
              {wrapLines ? "不换行" : "换行"}
            </Text>
          </Pressable>
          {orientation.supported ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={orientation.isLandscape ? "切换为竖屏" : "切换为横屏"}
              onPress={orientation.toggleLandscape}
              style={({ pressed }) => ({
                minHeight: 36,
                paddingHorizontal: metrics.space.sm + 2,
                borderRadius: metrics.radius.chip,
                borderWidth: 1,
                borderColor: colors.border,
                backgroundColor: pressed ? colors.bgRow : colors.bgPillIdle,
                alignItems: "center",
                justifyContent: "center",
              })}
            >
              <Text style={text(fonts.tiny, { color: colors.text, weight: "600" })}>
                {orientation.isLandscape ? "竖屏" : "横屏"}
              </Text>
            </Pressable>
          ) : null}
        </View>

        {summary.files.length > 1 ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={{ flexGrow: 0, borderBottomWidth: 1, borderBottomColor: colors.hairline, backgroundColor: colors.bgElevated }}
            contentContainerStyle={{ paddingHorizontal: metrics.space.md, paddingVertical: metrics.space.sm, gap: metrics.space.sm }}
          >
            {summary.files.map((file) => {
              const selected = file.index === fileIndex;
              const base = file.path.slice(file.path.lastIndexOf("/") + 1);
              return (
                <Pressable
                  key={file.index}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  onPress={() => selectFile(file.index)}
                  style={({ pressed }) => ({
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
                    paddingHorizontal: metrics.space.md,
                    paddingVertical: 6,
                    borderRadius: metrics.radius.chip,
                    borderWidth: 1,
                    borderColor: selected ? colors.borderStrong : colors.border,
                    backgroundColor: selected ? colors.bgPill : pressed ? colors.bgRow : colors.bgPillIdle,
                  })}
                >
                  <FileTypeBadge name={file.path} size={18} />
                  <Text style={text(fonts.tiny, { color: colors.text, weight: selected ? "600" : "400" })}>{base}</Text>
                  <Text style={text(fonts.micro, { color: colors.online, mono: true })}>{`+${file.added}`}</Text>
                  <Text style={text(fonts.micro, { color: colors.danger, mono: true })}>{`−${file.deleted}`}</Text>
                </Pressable>
              );
            })}
          </ScrollView>
        ) : null}

        {onQuoteDiff ? (
          <View style={{ paddingHorizontal: metrics.space.md, paddingVertical: 6, backgroundColor: colors.bgRow, borderBottomWidth: 1, borderBottomColor: colors.hairline }}>
            <Text style={text(fonts.micro, { color: colors.textSecondary })}>
              点击代码行可单选，再次点击同块内另一行可连续框选并引用到输入框
            </Text>
          </View>
        ) : null}

        <View style={{ flex: 1 }}>
          {patch === undefined ? (
            <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: metrics.space.sm }}>
              <ActivityIndicator size="small" color={colors.text} />
              <Text style={text(fonts.small, { color: colors.textSecondary })}>正在读取文件差异…</Text>
            </View>
          ) : patch === null ? (
            <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: metrics.space.xl }}>
              <Text style={text(fonts.small, { color: colors.textSecondary })}>此文件差异暂不可用</Text>
            </View>
          ) : patch.kind === "binary" ? (
            <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: metrics.space.xl }}>
              <Text style={text(fonts.small, { color: colors.textSecondary })}>二进制文件</Text>
            </View>
          ) : patch.kind === "oversized" || patch.kind === "too-large" ? (
            <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: metrics.space.xl }}>
              <Text style={text(fonts.small, { color: colors.textSecondary })}>文件差异过大，无法显示</Text>
            </View>
          ) : patch.kind !== "text" || patch.hunks.length === 0 ? (
            <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: metrics.space.xl }}>
              <Text style={text(fonts.small, { color: colors.textSecondary })}>没有文本行变更</Text>
            </View>
          ) : (
            <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: metrics.space.xl }}>
              {patch.coarse ? (
                <Text style={text(fonts.micro, { color: colors.textSecondary, padding: metrics.space.md })}>
                  以整文件替换形式显示
                </Text>
              ) : null}
              {wrapLines ? (
                renderCodeContent()
              ) : (
                <ScrollView horizontal contentContainerStyle={{ flexGrow: 1 }}>
                  {renderCodeContent()}
                </ScrollView>
              )}
            </ScrollView>
          )}
        </View>

        {selectedDiff && onQuoteDiff ? (
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: metrics.space.sm,
              paddingHorizontal: metrics.space.lg,
              paddingTop: metrics.space.sm,
              paddingBottom: insets.bottom + metrics.space.sm,
              borderTopWidth: 1,
              borderTopColor: colors.border,
              backgroundColor: colors.bgHeader,
            }}
          >
            <Text style={text(fonts.small, { color: colors.text, weight: "600", flex: 1 })}>
              {`已选 ${selectedDiff.lines.length} 行`}
            </Text>
            <ActionButton label="清除" size="sm" onPress={() => setSelection(null)} />
            <ActionButton label="引用到输入框" size="sm" variant="primary" onPress={() => onQuoteDiff(selectedDiff)} />
          </View>
        ) : (
          <View style={{ height: insets.bottom }} />
        )}
      </View>
    </Modal>
  );
}
