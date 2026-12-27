import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { WORKSPACE_REVIEW_LIMITS, type WorkspaceTreeEntry } from "@dsh-mobile/protocol";
import type { PlatformBusinessStore } from "../../store/platform-business.ts";
import { FileTypeBadge, FolderBadge } from "./FileTypeBadge.tsx";
import { classifyAttachmentIcon } from "./file-icon-kind.ts";
import { ArrowUpIcon, ChevronRightIcon, EyeIcon, FolderIcon, LockIcon, RefreshIcon } from "./icons.tsx";
import { BusyIndicator } from "./Motion.tsx";
import { ActionButton, Card, Hint, text } from "./Primitives.tsx";
import { formatByteSize } from "./session-progress.ts";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export function WorkspaceTreeSheet({
  business,
  sessionId,
  busy,
  onOpenFile,
}: {
  business: Pick<PlatformBusinessStore, "readWorkspaceTree">;
  sessionId: string;
  busy: boolean;
  onOpenFile: (entry: WorkspaceTreeEntry) => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [dirPath, setDirPath] = useState("");
  const [entries, setEntries] = useState<readonly WorkspaceTreeEntry[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | undefined>(undefined);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const loadDirectory = useCallback(
    (targetPath: string, cursor?: string) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const append = cursor !== undefined;
      if (append) setLoadingMore(true);
      else {
        setDirPath(targetPath);
        setLoading(true);
        setLoadingMore(false);
        setEntries([]);
        setHasMore(false);
        setNextCursor(undefined);
        setTruncated(false);
      }
      setError(null);
      void business
        .readWorkspaceTree(sessionId, { path: targetPath, ...(cursor ? { cursor } : {}) }, controller.signal)
        .then((result) => {
          if (controller.signal.aborted) return;
          setDirPath(result.path);
          setEntries((previous) => (append ? [...previous, ...result.entries] : result.entries));
          setHasMore(result.hasMore);
          setNextCursor(result.nextCursor);
          setTruncated(result.truncated === true);
        })
        .catch(() => {
          if (!controller.signal.aborted) setError("暂时无法读取工作区目录，请重试");
        })
        .finally(() => {
          if (!controller.signal.aborted) {
            setLoading(false);
            setLoadingMore(false);
          }
        });
    },
    [business, sessionId],
  );

  useEffect(() => {
    loadDirectory("");
    return () => {
      abortRef.current?.abort();
    };
  }, [loadDirectory]);

  const segments = dirPath === "" ? [] : dirPath.split("/");
  const parentPath = segments.length <= 1 ? "" : segments.slice(0, -1).join("/");

  return (
    <View style={{ gap: metrics.space.sm }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: metrics.space.sm }}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flex: 1 }} contentContainerStyle={{ alignItems: "center", gap: 4 }}>
          <Pressable
            accessibilityRole="button"
            disabled={loading || dirPath === ""}
            onPress={() => loadDirectory("")}
            style={{ flexDirection: "row", alignItems: "center", gap: 6, minHeight: 44, paddingHorizontal: 8, borderRadius: 8, backgroundColor: dirPath === "" ? colors.bgPill : "transparent" }}
          >
            <FolderIcon size={16} />
            <Text style={text(fonts.tiny, { color: colors.text, weight: dirPath === "" ? "600" : "400" })}>工作区</Text>
          </Pressable>
          {segments.map((seg, idx) => {
            const segPath = segments.slice(0, idx + 1).join("/");
            const isCurrent = idx === segments.length - 1;
            return (
              <View key={segPath} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                <ChevronRightIcon size={12} />
                <Pressable
                  accessibilityRole="button"
                  disabled={loading || isCurrent}
                  onPress={() => loadDirectory(segPath)}
                  style={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 8, borderRadius: 8, backgroundColor: isCurrent ? colors.bgPill : "transparent" }}
                >
                  <Text style={text(fonts.tiny, { color: colors.text, weight: isCurrent ? "600" : "400" })}>{seg}</Text>
                </Pressable>
              </View>
            );
          })}
        </ScrollView>
        <Pressable accessibilityRole="button" accessibilityLabel={error ? "重试读取目录" : "刷新目录"}
          accessibilityState={{ disabled: loading || loadingMore }} disabled={loading || loadingMore}
          style={({ pressed }) => ({ width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center",
            backgroundColor: pressed ? colors.bgRow : "transparent", opacity: loading || loadingMore ? 0.45 : 1 })}
          onPress={() => loadDirectory(dirPath)}><RefreshIcon size={19} color={colors.text} /></Pressable>
      </View>

      {truncated && <Hint>该目录条目较多，仅展示前部分内容（已过滤 .git 与符号链接）</Hint>}
      {error && <Text accessibilityLiveRegion="polite" style={text(fonts.tiny, { color: colors.warn })}>{error}</Text>}

      {loading ? (
        <View style={{ paddingVertical: metrics.space.xl, alignItems: "center", gap: metrics.space.sm }}>
          <BusyIndicator size="small" color={colors.text} />
          <Hint accessibilityLiveRegion="polite">正在读取目录…</Hint>
        </View>
      ) : (
        <Card style={{ padding: 0, overflow: "hidden", gap: 0 }}>
          {dirPath !== "" && (
            <Pressable
              accessibilityRole="button"
              onPress={() => loadDirectory(parentPath)}
              style={({ pressed }) => ({
                flexDirection: "row",
                alignItems: "center",
                gap: metrics.space.sm,
                paddingHorizontal: metrics.space.md,
                paddingVertical: metrics.space.md,
                borderBottomWidth: 1,
                borderBottomColor: colors.hairline,
                backgroundColor: pressed ? colors.bgRow : "transparent",
              })}
            >
              <ArrowUpIcon size={16} color={colors.textSecondary} />
              <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>返回上一级</Text>
            </Pressable>
          )}
          {entries.length === 0 ? !error && (
            <View style={{ padding: metrics.space.lg }}>
              <Hint>此目录为空</Hint>
            </View>
          ) : (
            entries.map((entry, idx) => {
              const isDir = entry.kind === "dir";
              const unreadable = !isDir && entry.readable === false;
              const summary = isDir ? "文件夹" : [
                classifyAttachmentIcon({ name: entry.name }).label,
                entry.bytes !== undefined ? formatByteSize(entry.bytes) : undefined,
                unreadable ? `超过只读预览上限（${formatByteSize(WORKSPACE_REVIEW_LIMITS.fileMaxBytes)}）` : "仅预览 UTF-8 文本",
              ].filter(Boolean).join(" · ");
              return (
                <Pressable
                  key={entry.path}
                  accessibilityRole="button"
                  accessibilityLabel={`${entry.name}，${summary}`}
                  accessibilityState={{ disabled: busy || unreadable }}
                  disabled={busy || unreadable}
                  onPress={() => {
                    if (isDir) loadDirectory(entry.path);
                    else onOpenFile(entry);
                  }}
                  style={({ pressed }) => ({
                    flexDirection: "row",
                    alignItems: "center",
                    gap: metrics.space.sm,
                    paddingHorizontal: metrics.space.md,
                    paddingVertical: metrics.space.sm + 2,
                    borderTopWidth: idx === 0 ? 0 : 1,
                    borderTopColor: colors.hairline,
                    backgroundColor: pressed ? colors.bgRow : "transparent",
                    opacity: unreadable ? 0.68 : 1,
                  })}
                >
                  {isDir ? <FolderBadge /> : <FileTypeBadge name={entry.name} size={42} />}
                  <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <Text numberOfLines={1} ellipsizeMode="middle" style={text(fonts.small, { color: colors.text, weight: "600" })}>
                      {entry.name}
                    </Text>
                    <Text style={text(fonts.micro, { color: unreadable ? colors.warn : colors.textSecondary })}>
                      {summary}
                    </Text>
                  </View>
                  {isDir ? <ChevronRightIcon size={15} /> : unreadable ? <LockIcon size={17} /> : <EyeIcon size={17} />}
                </Pressable>
              );
            })
          )}
        </Card>
      )}

      {hasMore && nextCursor && (
        <ActionButton
          label={loadingMore ? "加载更多…" : error ? "重试加载更多" : "加载更多条目"}
          size="sm"
          variant="secondary"
          disabled={loadingMore || loading}
          onPress={() => loadDirectory(dirPath, nextCursor)}
        />
      )}
    </View>
  );
}
