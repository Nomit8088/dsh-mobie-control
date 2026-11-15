/** Session-declared documents: version-pinned bytes, native controls, isolated offline renderers. */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Pressable, ScrollView, Text, View } from "react-native";
import { WebView } from "react-native-webview";
import { randomUUID } from "expo-crypto";
import { Directory, File, Paths } from "expo-file-system";
import { DEFAULT_LIMITS, type FileStatValue } from "@dsh-mobile/protocol";

import { useTheme } from "../theme/ThemeProvider.tsx";
import { useAppStore } from "../store/AppStoreProvider.tsx";
import { clampText, describeError } from "../store/logic.ts";
import { cacheFileName, cacheKeyMaterial, type DeliverableCacheEntry } from "../preview/cache.ts";
import { needsWorkspaceConfirmation, workspaceConfirmationTitle, workspaceRiskOf } from "../preview/gate.ts";
import { readPreviewBytes } from "../preview/derived-reader.ts";
import { canShowSource, encodeBase64, previewMode, renderByteLimit, resourceMime, shouldStartPreviewNavigation, type PreviewMode } from "../preview/model.ts";
import { buildViewerDocument, parseViewerResourceMessage, viewerNeedsResourceDiscovery, type ViewerInput } from "../preview/viewer/document.ts";
import { ActionButton, text } from "../ui/codex/Primitives.tsx";
import { ChevronLeftIcon, FileIcon, RefreshIcon } from "../ui/codex/icons.tsx";
import { metrics, useCodexColors } from "../ui/codex/tokens.ts";

const MAX_SOURCE_CHARS = 40_000;
type Resources = NonNullable<ViewerInput["resources"]>;
type LoadedDocument = { meta: FileStatValue; entry: DeliverableCacheEntry; key: string; mode: PreviewMode; content?: string; base64?: string; notice?: string };
type Phase = { kind: "loading"; message: string } | { kind: "error"; message: string } | { kind: "ready"; document: LoadedDocument };

export function FilePreviewScreen({ sessionId, seq, index, title }: { sessionId: string; seq: number; index: number; title?: string }) {
  const colors = useCodexColors();
  const { tokens } = useTheme();
  const deps = useAppStore((s) => s.deps);
  const hostId = useAppStore((s) => s.currentHostId);
  const connection = useAppStore((s) => s.phase);
  const back = useAppStore((s) => s.back);
  const client = deps.client;
  const preview = deps.deliverablePreview;
  const ownerRef = useRef({ hostId: client.currentHost?.hostId ?? hostId, bindingId: client.currentHost?.bindingId });
  const [phase, setPhase] = useState<Phase>({ kind: "loading", message: "正在读取文件信息…" });
  const [source, setSource] = useState(false);
  const [interactive, setInteractive] = useState(false);
  const [resources, setResources] = useState<Resources | undefined>();
  const [resourceError, setResourceError] = useState<string>();
  const [nonce, setNonce] = useState(randomUUID);
  const [viewerRevision, setViewerRevision] = useState(0);
  const controllerRef = useRef<AbortController | null>(null);
  const scopeRef = useRef<(() => boolean) | null>(null);
  const requestedRef = useRef(false);
  const resourceEpoch = useRef(0);
  const resourceController = useRef<AbortController | null>(null);
  const identity = connection.kind === "ready" ? `${hostId}:${connection.hostBootId}:${connection.generation}` : `${hostId}:offline`;
  const target = useMemo(() => ({ sessionId, target: { seq, index } }), [sessionId, seq, index]);

  const abortHostReads = useCallback(() => {
    if (!scopeRef.current?.()) return;
    void client.fileReadAbort?.(target).catch(() => undefined);
    if (client.capabilities?.includes("file/resource")) void client.fileResourceAbort?.(target).catch(() => undefined);
    if (client.capabilities?.includes("file/preview")) void client.filePreviewAbort?.({ ...target, format: "pdf" }).catch(() => undefined);
  }, [client, target]);

  const load = useCallback(async (skipCache = false) => {
    abortHostReads();
    controllerRef.current?.abort();
    resourceController.current?.abort(); resourceEpoch.current += 1;
    const controller = new AbortController();
    controllerRef.current = controller;
    const originHost = client.currentHost;
    const originPhase = client.phase;
    const current = () => !controller.signal.aborted && client.currentHost?.hostId === originHost?.hostId && client.currentHost?.bindingId === originHost?.bindingId && client.phase === originPhase;
    scopeRef.current = current;
    setSource(false); setInteractive(false); setResources(undefined); setResourceError(undefined); setNonce(randomUUID()); requestedRef.current = false;
    setPhase({ kind: "loading", message: "正在读取文件信息…" });
    const check = () => { if (!current()) throw new Error("连接已变化，请重新打开文件"); };
    try {
      if (!preview || !client.fileStat || !client.fileRead || !client.capabilities?.includes("file") || client.phase.kind !== "ready") throw new Error("电脑尚未连接或未提供文件读取能力");
      if (originHost?.hostId !== ownerRef.current.hostId || originHost?.bindingId !== ownerRef.current.bindingId) throw new Error("此文件属于另一台电脑或配对，请返回原会话重新打开");
      const meta = await client.fileStat(target); check();
      if ((meta.bytes ?? 0) > DEFAULT_LIMITS.fileMaxBytes) throw new Error("文件超过 64 MiB，无法下载");
      if (needsWorkspaceConfirmation(meta)) {
        const confirmed = await new Promise<boolean>((resolve) => Alert.alert(workspaceConfirmationTitle(workspaceRiskOf(meta)), meta.path, [
          { text: "取消", style: "cancel", onPress: () => resolve(false) },
          { text: "继续预览", onPress: () => resolve(true) },
        ], { cancelable: true, onDismiss: () => resolve(false) }));
        check(); if (!confirmed) { back(); return; }
      }
      const bindingScope = `${originHost?.hostId ?? hostId}:${originHost?.bindingId ?? "binding"}`;
      const key = await preview.cacheKey(cacheKeyMaterial(bindingScope, sessionId, seq, index, meta.version)); check();
      setPhase({ kind: "loading", message: "正在下载文件…" });
      const entry = await preview.cache.fetch(key, { sessionId, seq, index }, meta, {
        stat: async (args) => { check(); return client.fileStat!(args); },
        read: async (args) => { check(); const value = await client.fileRead!(args); check(); return value; },
      }, { chunkBytes: DEFAULT_LIMITS.fileReadChunkBytes, signal: controller.signal, skipCache,
        onProgress: (received) => { if (current()) setPhase({ kind: "loading", message: `正在下载 ${received} / ${meta.bytes ?? "?"} 字节` }); },
      }); check();
      if (!entry.verified) throw new Error("文件未下载完整，请重新载入");
      let mode = previewMode(meta.name, meta.kind);
      let content: string | undefined;
      let base64: string | undefined;
      let notice: string | undefined;
      if (mode === "office") {
        if (!client.capabilities?.includes("file/preview") || !client.filePreviewStat || !client.filePreviewRead) {
          mode = "download"; notice = "此电脑未提供 Office 转换，可用系统应用打开。";
        } else {
          try {
            setPhase({ kind: "loading", message: "正在转换 Office 文档…" });
            const args = { ...target, format: "pdf" as const, expectedSourceVersion: meta.version };
            const rendered = await client.filePreviewStat(args); check();
            const bytes = await readPreviewBytes(async (offset, length) => {
              check(); return client.filePreviewRead!({ ...args, expectedVersion: rendered.version, offset, length });
            }, { ...rendered, maxBytes: 32 * 1024 * 1024, chunkBytes: DEFAULT_LIMITS.fileReadChunkBytes, signal: controller.signal }); check();
            base64 = encodeBase64(bytes); mode = "pdf";
            if (rendered.missingFonts.length) notice = `缺少字体，排版可能不同：${rendered.missingFonts.join("、")}`;
          } catch (error) {
            check(); mode = "download"; notice = `Office 预览失败：${describeError(error)}。可用系统应用打开原文件。`;
          }
        }
      } else if (mode !== "download" && entry.bytes > renderByteLimit(mode)) {
        mode = "download"; notice = "文件超过此查看器的渲染上限，可用系统应用打开。";
      } else if (mode !== "download") {
        if (["text", "code", "markdown", "html"].includes(mode)) content = await preview.cache.readText(key, entry.ext);
        else {
          base64 = encodeBase64(await preview.cache.readBytes(key, entry.ext));
          if (["svg", "csv", "tsv"].includes(entry.ext) && meta.kind === "text") content = await preview.cache.readText(key, entry.ext);
        }
        check();
      }
      setPhase({ kind: "ready", document: { meta, entry, key, mode, content, base64, notice } });
    } catch (error) { if (current()) setPhase({ kind: "error", message: describeError(error) }); }
  }, [client, preview, hostId, target, sessionId, seq, index, back, abortHostReads]);

  useEffect(() => {
    void load();
    return () => { abortHostReads(); controllerRef.current?.abort(); resourceController.current?.abort(); resourceEpoch.current += 1; };
  }, [load, identity, abortHostReads]);

  const doc = phase.kind === "ready" ? phase.document : undefined;
  const viewerInput = useMemo<ViewerInput | undefined>(() => {
    if (!doc || source || doc.mode === "text" || doc.mode === "download" || doc.mode === "office") return undefined;
    return { mode: doc.mode, name: doc.meta.name, content: doc.base64 === undefined ? doc.content : undefined, base64: doc.base64, interactive, resources, nonce, dark: tokens.scheme === "dark" };
  }, [doc, source, interactive, resources, nonce, tokens.scheme]);
  const discovery = viewerInput !== undefined && viewerNeedsResourceDiscovery(viewerInput);
  const viewer = useMemo(() => {
    try { return { html: viewerInput ? buildViewerDocument(viewerInput) : undefined, error: undefined }; }
    catch (error) { return { html: undefined, error: describeError(error) }; }
  }, [viewerInput]);
  const html = viewer.html;

  const collectResources = useCallback(async (raw: string) => {
    if (!discovery || requestedRef.current || !doc || !scopeRef.current?.()) return;
    const message = parseViewerResourceMessage(raw, nonce);
    if (message === null) return;
    if (message.type === "error") { setResourceError(message.message); return; }
    const paths = message.paths;
    requestedRef.current = true;
    const activeScope = scopeRef.current;
    const epoch = resourceEpoch.current;
    const current = () => activeScope() && epoch === resourceEpoch.current;
    const controller = new AbortController();
    resourceController.current?.abort(); resourceController.current = controller;
    try {
      if (paths.length && (!client.capabilities?.includes("file/resource") || !client.fileResourceStat || !client.fileResourceRead)) throw new Error("此电脑不支持关联资源读取。可查看源码或使用静态预览。");
      const result: Resources = Object.create(null);
      let total = doc.entry.bytes;
      for (const relativePath of paths) {
        if (!current()) return;
        const args = { ...target, relativePath: relativePath.split("/").map(encodeURIComponent).join("/"), expectedSourceVersion: doc.meta.version };
        const meta = await client.fileResourceStat!(args);
        if (!current()) return;
        total += meta.bytes;
        if (total > 32 * 1024 * 1024) throw new Error("页面及关联资源超过 32 MiB");
        const bytes = await readPreviewBytes(async (offset, length) => {
          if (!current()) throw new Error("文件预览已结束");
          return client.fileResourceRead!({ ...args, expectedVersion: meta.version, offset, length });
        }, { ...meta, maxBytes: 4 * 1024 * 1024, chunkBytes: DEFAULT_LIMITS.fileReadChunkBytes, signal: controller.signal });
        if (!current()) return;
        result[relativePath] = { base64: encodeBase64(bytes), mime: resourceMime(relativePath) };
      }
      if (current()) { setResources(result); setViewerRevision((v) => v + 1); }
    } catch (error) { if (current()) setResourceError(describeError(error)); }
  }, [discovery, doc, client, nonce, target]);

  const openWithSystem = async () => {
    if (!doc || !scopeRef.current?.()) return;
    try {
      const file = new File(new Directory(Paths.cache, "deliverables"), cacheFileName(doc.key, doc.entry.ext));
      if (!file.exists) throw new Error("缓存已被清理，请重新载入");
      if (!await File.canPreview(file)) throw new Error("手机没有能打开此类型文件的应用");
      if (scopeRef.current?.()) await File.preview(file, { title: doc.meta.name });
    } catch (error) { Alert.alert("打开失败", describeError(error)); }
  };
  const changeView = (kind: "source" | "interactive") => {
    resourceController.current?.abort(); resourceEpoch.current += 1;
    if (scopeRef.current?.() && client.capabilities?.includes("file/resource")) void client.fileResourceAbort?.(target).catch(() => undefined);
    if (kind === "source") setSource((v) => !v);
    else setInteractive((v) => !v);
    setResources(undefined); setResourceError(undefined); setNonce(randomUUID()); requestedRef.current = false; setViewerRevision((v) => v + 1);
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: 52, gap: metrics.space.sm }}>
      <View style={{ paddingLeft: metrics.space.xs, paddingRight: metrics.space.sm, gap: metrics.space.xs }}>
        <View style={{ flexDirection: "row", alignItems: "center", minHeight: 44 }}>
          <Pressable accessibilityRole="button" accessibilityLabel="返回" onPress={back}
            style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}>
            <ChevronLeftIcon size={18} color={colors.text} />
          </Pressable>
          <Text numberOfLines={1} style={text(metrics.font.body, { weight: "600", color: colors.text, flex: 1 })}>{doc?.meta.name ?? title ?? "交付物"}</Text>
          {doc ? <Pressable accessibilityRole="button" accessibilityLabel="重新载入" onPress={() => void load(true)}
            style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}>
            <RefreshIcon size={16} color={colors.textSecondary} />
          </Pressable> : null}
          {doc && canShowSource(doc.meta.name, doc.meta.kind) && doc.mode !== "download" ? <Pressable accessibilityRole="button" accessibilityLabel={source ? "预览" : "源码"} onPress={() => changeView("source")}
            style={{ minWidth: 44, height: 44, paddingHorizontal: 8, alignItems: "center", justifyContent: "center" }}>
            <Text style={text(metrics.font.small, { color: source ? colors.text : colors.textSecondary, weight: "600" })}>{source ? "预览" : "源码"}</Text>
          </Pressable> : null}
          {doc?.mode === "html" && !source ? <Pressable accessibilityRole="button" accessibilityLabel={interactive ? "静态预览" : "交互预览"} onPress={() => changeView("interactive")}
            style={{ minWidth: 44, height: 44, paddingHorizontal: 8, alignItems: "center", justifyContent: "center" }}>
            <Text style={text(metrics.font.small, { color: colors.textSecondary, weight: "600" })}>{interactive ? "静态" : "交互"}</Text>
          </Pressable> : null}
          {doc ? <Pressable accessibilityRole="button" accessibilityLabel="系统应用打开" onPress={() => void openWithSystem()}
            style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}>
            <FileIcon size={16} color={colors.textSecondary} />
          </Pressable> : null}
        </View>
        {doc?.notice ? <Text style={text(metrics.font.small, { color: colors.warn })}>{doc.notice}</Text> : null}
      </View>
      {phase.kind === "loading" ? <Text style={text(metrics.font.small, { color: colors.textSecondary, marginHorizontal: metrics.space.lg })}>{phase.message}</Text> : null}
      {phase.kind === "error" ? <View style={{ padding: metrics.space.lg, gap: metrics.space.md }}><Text style={text(metrics.font.small, { color: colors.warn })}>{phase.message}</Text><ActionButton label="重试" onPress={() => void load(true)} /></View> : null}
      {resourceError || viewer.error ? <View style={{ padding: metrics.space.lg }}><Text style={text(metrics.font.small, { color: colors.warn })}>{resourceError ?? viewer.error}</Text></View> : html ? (
        <WebView key={`${nonce}:${viewerRevision}:${discovery ? "discover" : "render"}`}
          source={{ html, baseUrl: "https://preview.invalid/" }} style={{ flex: 1, backgroundColor: colors.bg }}
          originWhitelist={["*"]}
          javaScriptEnabled domStorageEnabled={false} allowFileAccess={false} allowFileAccessFromFileURLs={false} allowUniversalAccessFromFileURLs={false}
          sharedCookiesEnabled={false} thirdPartyCookiesEnabled={false} mixedContentMode="never" setSupportMultipleWindows={false}
          {...(discovery ? { onMessage: (event: { nativeEvent: { data: string } }): void => { void collectResources(event.nativeEvent.data); } } : {})}
          onShouldStartLoadWithRequest={shouldStartPreviewNavigation}
        />
      ) : doc && (source || doc.mode === "text") ? (
        <ScrollView contentContainerStyle={{ padding: metrics.space.lg }}><Text selectable style={text(metrics.font.small, { color: colors.text, mono: true, lineHeight: 21 })}>{clampText(doc.content ?? "", MAX_SOURCE_CHARS)}</Text>{(doc.content?.length ?? 0) > MAX_SOURCE_CHARS ? <Text style={text(metrics.font.small, { color: colors.warn })}>仅显示前 40,000 字符；完整内容可用系统应用打开。</Text> : null}</ScrollView>
      ) : doc?.mode === "download" ? <Text style={text(metrics.font.small, { color: colors.textSecondary, margin: metrics.space.lg })}>{doc.notice ?? "此类型暂不支持内嵌预览，文件已下载。"}</Text> : null}
    </View>
  );
}
