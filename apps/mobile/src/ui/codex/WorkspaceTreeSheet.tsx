import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, Text, View } from "react-native";
import type { WorkspaceTreeEntry } from "@dsh-mobile/protocol";
import type { PlatformBusinessStore } from "../../store/platform-business.ts";
import { FileTypeBadge } from "./FileTypeBadge.tsx";
import { ChevronRightIcon } from "./icons.tsx";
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
        setLoading(true);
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
            style={{ paddingVertical: 6, paddingHorizontal: 8, borderRadius: 8, backgroundColor: dirPath === "" ? colors.bgPill : "transparent" }}
          >
            <Text style={text(fonts.tiny, { color: colors.text, weight: dirPath === "" ? "600" : "400" })}>工作区</Text>
          </Pressable>
          {segments.map((seg, idx) => {
            const segPath = segments.slice(0, idx + 1).join("/");
            const isCurrent = idx === segments.length - 1;
            return (
              <View key={segPath} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                <Text style={text(fonts.tiny, { color: colors.textTertiary })}>/</Text>
                <Pressable
                  accessibilityRole="button"
                  disabled={loading || isCurrent}
                  onPress={() => loadDirectory(segPath)}
                  style={{ paddingVertical: 6, paddingHorizontal: 8, borderRadius: 8, backgroundColor: isCurrent ? colors.bgPill : "transparent" }}
                >
                  <Text style={text(fonts.tiny, { color: colors.text, weight: isCurrent ? "600" : "400" })}>{seg}</Text>
                </Pressable>
              </View>
            );
          })}
        </ScrollView>
        <ActionButton
          label="刷新"
          size="sm"
          disabled={loading || loadingMore}
          onPress={() => loadDirectory(dirPath)}
        />
      </View>

      {truncated && <Hint>该目录条目较多，仅展示前部分内容（已过滤 .git 与符号链接）</Hint>}
      {error && <Text style={text(fonts.tiny, { color: colors.warn })}>{error}</Text>}

      {loading ? (
        <View style={{ paddingVertical: metrics.space.xl, alignItems: "center", gap: metrics.space.sm }}>
          <ActivityIndicator size="small" color={colors.text} />
          <Hint>正在读取目录…</Hint>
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
              <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>..（返回上一级）</Text>
            </Pressable>
          )}
          {entries.length === 0 ? (
            <View style={{ padding: metrics.space.lg }}>
              <Hint>此目录为空</Hint>
            </View>
          ) : (
            entries.map((entry, idx) => {
              const isDir = entry.kind === "dir";
              const unreadable = !isDir && entry.readable === false;
              return (
                <Pressable
                  key={entry.path}
                  accessibilityRole="button"
                  disabled={busy}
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
                  {isDir ? (
                    <View
                      style={{
                        width: 28,
                        height: 28,
                        borderRadius: 6,
                        backgroundColor: colors.bgPill,
                        alignItems: "center",
                        justifyContent: "center",
                      }}
                    >
                      <Text style={text(fonts.tiny, { color: colors.textSecondary, weight: "600" })}>DIR</Text>
                    </View>
                  ) : (
                    <FileTypeBadge name={entry.name} size={28} />
                  )}
                  <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <Text numberOfLines={1} style={text(fonts.small, { color: colors.text, weight: isDir ? "600" : "400" })}>
                      {isDir ? `${entry.name}/` : entry.name}
                    </Text>
                    {!isDir && (
                      <Text style={text(fonts.micro, { color: unreadable ? colors.warn : colors.textSecondary })}>
                        {[
                          entry.bytes !== undefined ? formatByteSize(entry.bytes) : undefined,
                          unreadable ? "超过只读预览上限（256 KiB）" : undefined,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </Text>
                    )}
                  </View>
                  {isDir && <ChevronRightIcon color={colors.textSecondary} />}
                </Pressable>
              );
            })
          )}
        </Card>
      )}

      {hasMore && nextCursor && (
        <ActionButton
          label={loadingMore ? "加载更多…" : "加载更多条目"}
          size="sm"
          variant="secondary"
          disabled={loadingMore || loading}
          onPress={() => loadDirectory(dirPath, nextCursor)}
        />
      )}
    </View>
  );
}
