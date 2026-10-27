/**
 * FilePreviewScreen (protocol §5.11, S16): one agent-declared deliverable,
 * addressed ONLY by `{sessionId, seq, index}` coordinates. The host resolves
 * the path; this screen never builds one.
 *
 * Flow: `file/stat` → out-of-workspace confirmation (threat-model gate, plan
 * §4) → windowed `file/read` into the LRU cache → render by content kind
 * (text via the fence-splitting markdown degradation; binary download-only
 * with an optional system `ACTION_VIEW` handoff). Cancellation is cooperative:
 * local AbortSignal plus `file/read/abort` for windows still in flight.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Alert, ScrollView, Text, View } from "react-native";
import { DEFAULT_LIMITS } from "@dsh-mobile/protocol";
import { Directory, File, Paths } from "expo-file-system";
import type { FileStatValue } from "@dsh-mobile/protocol";

import { useAppStore } from "../store/AppStoreProvider.tsx";
import { clampText, describeError, errorCodeOf } from "../store/logic.ts";
import { cacheFileName, cacheKeyMaterial } from "../preview/cache.ts";
import {
  needsWorkspaceConfirmation,
  workspaceConfirmationHint,
  workspaceConfirmationTitle,
  workspaceRiskOf,
  type WorkspaceRisk,
} from "../preview/gate.ts";
import { purposeForKind, type DeliverableFileApi } from "../preview/reader.ts";
import { parseMarkdownBlocks } from "../ui/codex/markdown.ts";
import { ActionButton, text } from "../ui/codex/Primitives.tsx";
import { metrics, useCodexColors } from "../ui/codex/tokens.ts";

/** Single-<Text> character ceiling; a multi-megabyte string would OOM Hermes. */
const MAX_RENDER_CHARS = 40_000;

type ScreenPhase =
  | { kind: "loading" }
  | { kind: "confirm-outside"; meta: FileStatValue; risk: WorkspaceRisk }
  | { kind: "downloading"; meta: FileStatValue; received: number }
  | { kind: "text"; meta: FileStatValue; content: string; cached: boolean }
  | { kind: "binary"; meta: FileStatValue; cached: boolean }
  | { kind: "error"; message: string; retryable: boolean };

function statErrorText(error: unknown): { message: string; retryable: boolean } {
  switch (errorCodeOf(error)) {
    case "file/not-found":
      return { message: "找不到该交付物：声明可能已被归档压缩，或文件已被移动/删除", retryable: false };
    case "file/too-large":
      return { message: "文件超过可下载上限（64 MiB），无法预览或下载", retryable: false };
    case "file/unavailable":
      return { message: "这台电脑的 bridge 未启用文件读取能力", retryable: false };
    case "auth/binding-revoked":
      return { message: "授权已吊销，无法读取该文件", retryable: false };
    case "transport/error":
      return { message: "连接中断：" + describeError(error), retryable: true };
    default:
      return { message: describeError(error), retryable: true };
  }
}

export function FilePreviewScreen({ sessionId, seq, index, title }: { sessionId: string; seq: number; index: number; title?: string }) {
  const colors = useCodexColors();
  const deps = useAppStore((state) => state.deps);
  const currentHostId = useAppStore((state) => state.currentHostId);
  const back = useAppStore((state) => state.back);
  const [phase, setPhase] = useState<ScreenPhase>({ kind: "loading" });
  const abortRef = useRef<AbortController | null>(null);

  const client = deps.client;
  const preview = deps.deliverablePreview;
  const fileName = phase.kind === "loading" ? title : phase.kind === "error" ? title : phase.meta.name;
  const canFetch = client.fileStat !== undefined && client.fileRead !== undefined && preview !== undefined;

  /** stat → (out-of-workspace gate) → download → render. */
  const load = useCallback(
    async (options?: { skipCache?: boolean }) => {
      const cacheStore = preview?.cache;
      const cacheKey = preview?.cacheKey;
      if (client.fileStat === undefined || client.fileRead === undefined || cacheStore === undefined || cacheKey === undefined) {
        setPhase({ kind: "error", message: "此构建缺少预览支持（缓存或主机 API 不可用）", retryable: false });
        return;
      }
      const api: DeliverableFileApi = {
        stat: (args) => client.fileStat!(args),
        read: (args) => client.fileRead!(args),
      };
      const cache = cacheStore;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setPhase({ kind: "loading" });
      try {
        const meta = await api.stat({ sessionId, target: { seq, index } });
        const proceed = async (): Promise<void> => {
          const key = await cacheKey(cacheKeyMaterial(currentHostId ?? "host", sessionId, seq, index, meta.version));
          const cached = options?.skipCache === true ? null : await cache.lookup(key);
          if (cached !== null) {
            if (meta.kind === "text") {
              const content = await cache.readText(key, cached.ext);
              setPhase({ kind: "text", meta, content, cached: true });
            } else {
              setPhase({ kind: "binary", meta, cached: true });
            }
            return;
          }
          setPhase({ kind: "downloading", meta, received: 0 });
          const entry = await cache.fetch(key, { sessionId, seq, index }, meta, api, {
            chunkBytes: DEFAULT_LIMITS.fileReadChunkBytes,
            ...(controller.signal === undefined ? {} : { signal: controller.signal }),
            onProgress: (received) => {
              setPhase((current) => (current.kind === "downloading" ? { ...current, received } : current));
            },
          });
          if (controller.signal.aborted) return;
          if (meta.kind === "text") {
            const content = await cache.readText(key, entry.ext);
            setPhase({ kind: "text", meta, content, cached: false });
          } else {
            setPhase({ kind: "binary", meta, cached: false });
          }
        };
        // Threat-model gate (plan §4): a declaration outside the session
        // workspace — or one whose location the host could NOT vouch for — may
        // be sensitive; show the FULL host path before any byte leaves the
        // machine, not just the basename the card displayed. Fail-closed:
        // `inWorkspace` is optional, so only an explicit `true` skips this.
        if (needsWorkspaceConfirmation(meta)) {
          const risk = workspaceRiskOf(meta);
          setPhase({ kind: "confirm-outside", meta, risk });
          Alert.alert(workspaceConfirmationTitle(risk), meta.path, [
            { text: "取消", style: "cancel", onPress: () => back() },
            { text: "仍然下载", style: "destructive", onPress: () => void proceed() },
          ]);
          return;
        }
        await proceed();
      } catch (error) {
        const code = errorCodeOf(error);
        if (code === "transport/error") {
          setPhase({ kind: "error", message: "连接中断，请重试", retryable: true });
          return;
        }
        const info = statErrorText(error);
        setPhase({ kind: "error", message: info.message, retryable: info.retryable });
      }
    },
    [canFetch, client, preview, sessionId, seq, index, currentHostId, back],
  );

  useEffect(() => {
    void load();
    return () => {
      abortRef.current?.abort();
      void client.fileReadAbort?.({ sessionId, target: { seq, index } }).catch(() => undefined);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, seq, index]);

  const cancelDownload = (): void => {
    abortRef.current?.abort();
    void client.fileReadAbort?.({ sessionId, target: { seq, index } }).catch(() => undefined);
    back();
  };

  const openWithSystem = async (): Promise<void> => {
    if (preview === undefined || phase.kind !== "binary") return;
    try {
      const key = await preview.cacheKey(cacheKeyMaterial(currentHostId ?? "host", sessionId, seq, index, phase.meta.version));
      const dir = new Directory(Paths.cache, "deliverables");
      const file = new File(dir, cacheFileName(key, extOf(phase.meta.name)));
      if (!file.exists) throw new Error("缓存文件不存在");
      const can = await File.canPreview(file);
      if (!can) {
        Alert.alert("无法预览", "本机没有能打开该类型文件的应用；文件已保存在应用缓存中。");
        return;
      }
      await File.preview(file, { title: phase.meta.name });
    } catch (error) {
      Alert.alert("打开失败", describeError(error));
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: 56, paddingHorizontal: metrics.space.lg, gap: metrics.space.md }}>
      <Text numberOfLines={1} style={text(metrics.font.header, { weight: "600", color: colors.text })}>
        {fileName ?? "交付物"}
      </Text>
      {phase.kind === "loading" ? <Text style={text(metrics.font.small, { color: colors.textTertiary })}>正在读取文件信息…</Text> : null}
      {phase.kind === "confirm-outside" ? (
        <View style={{ gap: metrics.space.xs }}>
          <Text style={text(metrics.font.small, { color: colors.warn })}>{workspaceConfirmationHint(phase.risk)}</Text>
          <Text selectable style={text(metrics.font.micro, { color: colors.textTertiary, mono: true })}>
            {phase.meta.path}
          </Text>
        </View>
      ) : null}
      {phase.kind === "downloading" ? (
        <View style={{ gap: metrics.space.sm }}>
          <Text accessibilityRole="progressbar" style={text(metrics.font.small, { color: colors.textSecondary })}>
            正在下载 {String(phase.received)} / {phase.meta.bytes === undefined ? "?" : String(phase.meta.bytes)} 字节
          </Text>
          <ActionButton label="取消" variant="secondary" onPress={cancelDownload} />
        </View>
      ) : null}
      {phase.kind === "text" ? (
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ gap: metrics.space.sm, paddingBottom: metrics.space.xl }}>
          {renderTextBlocks(phase.content, colors)}
          {phase.cached ? (
            <Text style={text(metrics.font.micro, { color: colors.textTertiary })}>已缓存 · 离线可看</Text>
          ) : null}
        </ScrollView>
      ) : null}
      {phase.kind === "binary" ? (
        <View style={{ gap: metrics.space.md }}>
          <Text style={text(metrics.font.small, { color: colors.textSecondary })}>
            {phase.meta.kind === "binary" ? "二进制文件，已下载到本机缓存。" : "文件已下载到本机缓存。"}
          </Text>
          <ActionButton label="用系统应用打开" variant="primary" onPress={() => void openWithSystem()} />
        </View>
      ) : null}
      {phase.kind === "error" ? (
        <View style={{ gap: metrics.space.md }}>
          <Text style={text(metrics.font.small, { color: colors.warn })}>{phase.message}</Text>
          {phase.retryable ? <ActionButton label="重试" variant="primary" onPress={() => void load({ skipCache: true })} /> : null}
          <ActionButton label="返回" variant="secondary" onPress={back} />
        </View>
      ) : null}
    </View>
  );
}

function extOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? "" : name.slice(dot + 1).toLowerCase();
}
/**
 * Markdown degradation (first slice): fence-split into text/code blocks; the
 * prose is rendered flat — headings/bold/lists render literally until a real
 * renderer lands (docs/archive/research/file-preview-phone.md §4.1).
 */
function renderTextBlocks(content: string, colors: ReturnType<typeof useCodexColors>): ReactNode[] {
  const blocks = parseMarkdownBlocks(clampText(content, MAX_RENDER_CHARS));
  return blocks.map((block, position) => {
    if (block.type === "code") {
      return (
        <View
          key={`code:${String(position)}`}
          style={{
            borderRadius: 8,
            backgroundColor: colors.bgRow,
            borderWidth: 1,
            borderColor: colors.border,
            padding: metrics.space.md,
          }}
        >
          {block.language === undefined ? null : (
            <Text style={text(metrics.font.micro, { color: colors.textTertiary, marginBottom: 4 })}>{block.language}</Text>
          )}
          <Text selectable style={text(metrics.font.small, { color: colors.text, mono: true })}>
            {block.content}
          </Text>
        </View>
      );
    }
    return (
      <Text
        key={`text:${String(position)}`}
        selectable
        style={text(metrics.font.body, { color: colors.text, lineHeight: Math.round(metrics.font.body * 1.5) })}
      >
        {block.content}
      </Text>
    );
  });
}
