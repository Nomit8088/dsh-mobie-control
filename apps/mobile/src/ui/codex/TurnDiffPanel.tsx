import { useEffect, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import type { TurnDiffPatch, TurnDiffSummary } from "@dsh-mobile/protocol";
import type { PlatformBusinessStore } from "../../store/platform-business.ts";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { diffLanguageForPath, SYNTAX_COLORS, tokenizeCodeLine } from "./diff-highlight.ts";
import { FileTypeBadge } from "./FileTypeBadge.tsx";
import { RotatingChevron } from "./Motion.tsx";
import { text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

const DEFAULT_VISIBLE_FILES = 5;

type Props = {
  business: Pick<PlatformBusinessStore, "readTurnDiffSummary" | "readTurnDiffPatch">;
  sessionId: string;
  eventSeq: number;
  onOpenFullScreen?: ((summary: TurnDiffSummary, fileIndex: number) => void) | undefined;
};

function Counts({ added, deleted }: { added: number; deleted: number }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return <View style={{ flexDirection: "row", gap: 6 }}>
    <Text style={text(fonts.micro, { color: colors.online, mono: true })}>+{added}</Text>
    <Text style={text(fonts.micro, { color: colors.danger, mono: true })}>−{deleted}</Text>
  </View>;
}

function Patch({ path, patch, onOpenFullScreen }: {
  path: string;
  patch: TurnDiffPatch | null | undefined;
  onOpenFullScreen?: (() => void) | undefined;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const { resolvedScheme } = useTheme();
  const syntaxPalette = SYNTAX_COLORS[resolvedScheme];
  const language = diffLanguageForPath(path);
  const message = patch === undefined ? "正在读取文件差异…" : patch === null ? "此文件差异暂不可用" :
    patch.kind === "binary" ? "二进制文件" : patch.kind === "oversized" || patch.kind === "too-large" ? "文件差异过大，无法显示" :
    patch.kind === "text" && patch.hunks.length === 0 ? "没有文本行变更" : null;
  const mono = text(fonts.micro, { mono: true, color: colors.text });
  return <View style={{ marginHorizontal: metrics.space.sm, marginBottom: metrics.space.sm, borderWidth: 1,
    borderColor: colors.border, borderRadius: 7, overflow: "hidden" }}>
    <View style={{ flexDirection: "row", alignItems: "center", backgroundColor: colors.bgRow, paddingHorizontal: 8, paddingVertical: 6, gap: 8 }}>
      <Text selectable style={[mono, { color: colors.textSecondary, flex: 1 }]}>{path}</Text>
      {onOpenFullScreen && <Pressable accessibilityRole="button" accessibilityLabel={`全屏查看 ${path}`}
        onPress={onOpenFullScreen} style={({ pressed }) => ({ paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6,
          backgroundColor: pressed ? colors.bgPill : colors.bgPillIdle, borderWidth: 1, borderColor: colors.border })}>
        <Text style={text(fonts.micro, { color: colors.text, weight: "600" })}>全屏</Text>
      </Pressable>}
    </View>
    {message && <Text style={text(fonts.micro, { color: colors.textSecondary, padding: 8 })}>{message}</Text>}
    {patch?.kind === "text" && patch.hunks.length > 0 && <>
      {patch.coarse && <Text style={text(fonts.micro, { color: colors.textSecondary, padding: 8 })}>以整文件替换形式显示</Text>}
      <ScrollView nestedScrollEnabled style={{ maxHeight: 230 }} accessibilityLabel="文件差异">
        <ScrollView horizontal nestedScrollEnabled contentContainerStyle={{ flexGrow: 1 }}>
          <View style={{ flexGrow: 1, backgroundColor: colors.bg }}>
            {patch.hunks.map((hunk, hunkIndex) => {
              let oldLine = hunk.oldStart;
              let newLine = hunk.newStart;
              return <View key={hunkIndex}>
                <Text selectable style={[mono, { backgroundColor: colors.bgRow, color: colors.textSecondary, paddingHorizontal: 8 }]}>
                  {`@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`}
                </Text>
                {hunk.lines.map((line, index) => {
                  const added = line.startsWith("+");
                  const removed = line.startsWith("-");
                  const prefix = added ? "+" : removed ? "-" : line.startsWith(" ") ? " " : "";
                  const content = prefix ? line.slice(1) : line;
                  const oldLabel = added ? "" : String(oldLine++);
                  const newLabel = removed ? "" : String(newLine++);
                  const label = `${oldLabel.padStart(4)} ${newLabel.padStart(4)}  `;
                  const segments = tokenizeCodeLine(content, language);
                  return <Text key={index} selectable style={[mono, { paddingHorizontal: 8 },
                    added ? { color: colors.online, backgroundColor: colors.onlineSoft } :
                      removed ? { color: colors.danger, backgroundColor: colors.dangerSoft } : undefined]}>
                    <Text style={{ color: colors.textSecondary }}>{label}</Text>
                    <Text style={{ color: added ? colors.online : removed ? colors.danger : colors.textSecondary }}>{prefix}</Text>
                    {segments.map((seg, segIndex) => (
                      <Text key={segIndex} style={{
                        color: seg.kind === "plain"
                          ? (added ? colors.online : removed ? colors.danger : syntaxPalette.plain)
                          : syntaxPalette[seg.kind],
                      }}>{seg.text}</Text>
                    ))}
                  </Text>;
                })}
              </View>;
            })}
          </View>
        </ScrollView>
      </ScrollView>
    </>}
  </View>;
}

export function TurnDiffPanel(props: Props) {
  return <TurnDiffContent key={JSON.stringify([props.sessionId, props.eventSeq])} {...props} />;
}

function TurnDiffContent({ business, sessionId, eventSeq, onOpenFullScreen }: Props) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [summary, setSummary] = useState<TurnDiffSummary | null>(null);
  const [allFiles, setAllFiles] = useState(false);
  const [openIndex, setOpenIndex] = useState<number | null>(null);
  const [loadedPatch, setLoadedPatch] = useState<{ index: number; patch: TurnDiffPatch | null }>();

  useEffect(() => {
    const abort = new AbortController();
    void business.readTurnDiffSummary(sessionId, eventSeq, abort.signal).then((value) => {
      if (!abort.signal.aborted) setSummary(value);
    }).catch(() => {});
    return () => abort.abort();
  }, [business, eventSeq, sessionId]);

  useEffect(() => {
    if (openIndex === null) return;
    const abort = new AbortController();
    const settle = (patch: TurnDiffPatch | null) => {
      if (!abort.signal.aborted) setLoadedPatch({ index: openIndex, patch });
    };
    void business.readTurnDiffPatch(sessionId, eventSeq, openIndex, abort.signal).then(settle).catch(() => settle(null));
    return () => abort.abort();
  }, [business, eventSeq, openIndex, sessionId]);

  if (!summary || summary.total === 0 || summary.files.length === 0) return null;
  const hiddenCount = summary.files.length - DEFAULT_VISIBLE_FILES;
  const availableFiles = allFiles ? summary.files : summary.files.slice(0, DEFAULT_VISIBLE_FILES);
  const singleFile = summary.total === 1 ? summary.files[0] : undefined;
  const singleSlash = singleFile ? singleFile.path.lastIndexOf("/") : -1;
  const singleFileName = singleFile ? singleFile.path.slice(singleSlash + 1) : "";
  const headerTitle = summary.total === 1 && singleFileName ? `已编辑 ${singleFileName}` : `已编辑 ${summary.total} 个文件`;
  const setOpenFile = (index: number | null) => {
    setLoadedPatch(undefined);
    setOpenIndex(index);
  };
  return <View style={{ marginVertical: metrics.space.xs, borderWidth: 1, borderColor: colors.border,
    borderRadius: metrics.radius.card, backgroundColor: colors.bgElevated, overflow: "hidden" }}>
    <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: metrics.space.md,
      paddingVertical: metrics.space.md, gap: metrics.space.md, borderBottomWidth: 1, borderBottomColor: colors.hairline }}>
      <FileTypeBadge name={singleFile ? singleFile.path : "changes.ts"} kind={summary.total === 1 ? undefined : "code"} size={40} />
      <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
        <Text accessibilityRole="header" numberOfLines={1} style={text(fonts.body, { color: colors.text, weight: "600" })}>{headerTitle}</Text>
        <Counts added={summary.added} deleted={summary.deleted} />
      </View>
      {onOpenFullScreen && <Pressable accessibilityRole="button" accessibilityLabel="全屏审查本轮文件差异"
        onPress={() => onOpenFullScreen(summary, openIndex ?? summary.files[0]?.index ?? 0)}
        style={({ pressed }) => ({ minHeight: 34, paddingHorizontal: metrics.space.sm + 2, borderRadius: metrics.radius.chip,
          borderWidth: 1, borderColor: colors.border, backgroundColor: pressed ? colors.bgRow : colors.bgPillIdle,
          alignItems: "center", justifyContent: "center" })}>
        <Text style={text(fonts.tiny, { color: colors.text, weight: "600" })}>全屏审查</Text>
      </Pressable>}
    </View>
    {availableFiles.map((file, position) => {
      const open = openIndex === file.index;
      const slash = file.path.lastIndexOf("/");
      const name = file.path.slice(slash + 1);
      return <View key={file.index} style={{ borderTopWidth: position === 0 ? 0 : 1, borderTopColor: colors.hairline }}>
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }}
          accessibilityLabel={`${file.path}，新增 ${file.added} 行，删除 ${file.deleted} 行`}
          onPress={() => setOpenFile(open ? null : file.index)} style={({ pressed }) => ({ minHeight: 44, flexDirection: "row",
            alignItems: "center", gap: metrics.space.sm, paddingHorizontal: metrics.space.md,
            backgroundColor: pressed ? colors.bgPill : "transparent" })}>
          <RotatingChevron expanded={open} collapsedDeg={-90} expandedDeg={0} size={10} color={colors.textSecondary} />
          <View style={{ flex: 1, flexDirection: "row", alignItems: "baseline", gap: 6 }}>
            <Text numberOfLines={1} style={text(fonts.small, { color: colors.text, weight: "600", flexShrink: 1 })}>{name}</Text>
            {slash >= 0 && <Text numberOfLines={1} ellipsizeMode="middle" style={text(fonts.micro, { color: colors.textTertiary, flexShrink: 1 })}>
              {file.path.slice(0, slash)}
            </Text>}
          </View>
          <Counts added={file.added} deleted={file.deleted} />
        </Pressable>
        {open && <Patch path={file.path} patch={loadedPatch?.index === file.index ? loadedPatch.patch : undefined}
          onOpenFullScreen={onOpenFullScreen ? () => onOpenFullScreen(summary, file.index) : undefined} />}
      </View>;
    })}
    {hiddenCount > 0 && <Pressable accessibilityRole="button" accessibilityState={{ expanded: allFiles }} onPress={() => {
      if (allFiles && summary.files.slice(DEFAULT_VISIBLE_FILES).some(({ index }) => index === openIndex)) setOpenFile(null);
      setAllFiles(!allFiles);
    }} style={({ pressed }) => ({ minHeight: 44, alignItems: "center", justifyContent: "center", borderTopWidth: 1,
      borderTopColor: colors.border, backgroundColor: pressed ? colors.bgPill : "transparent" })}>
      <Text style={text(fonts.small, { color: colors.accent, weight: "600" })}>{allFiles ? "收起其余文件" : `展开其余 ${hiddenCount} 个文件`}</Text>
    </Pressable>}
    {summary.limited && <Text style={text(fonts.micro, { color: colors.textTertiary, padding: metrics.space.md })}>部分文件未显示</Text>}
  </View>;
}
