import { NAS_LIMITS, parseNasTarget, type NasDirectoryResponse, type NasEntry, type NasResource, type NasTarget } from "@dsh-mobile/protocol";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { AppState, BackHandler, View } from "react-native";

import { viewableDeliverableMode } from "../preview/deliverable-view.ts";
import { previewMode, renderByteLimit } from "../preview/model.ts";
import { createTempDownloadSink, deleteTempFile, saveBytesToPhone, saveTempFileToPhone } from "../preview/save-to-phone.ts";
import { PlatformBusinessRpcError } from "../protocol/platform-client.ts";
import type { PlatformNasClient } from "../protocol/platform-nas.ts";
import { useAppStoreApi } from "../store/AppStoreProvider.tsx";
import type { PlatformBusinessStore } from "../store/platform-business.ts";
import type { ScreenRoute } from "../store/store.ts";
import { DeliverablePreviewModal, type PreviewFile } from "../ui/codex/DeliverablePreview.tsx";
import { FileTypeBadge, FolderBadge } from "../ui/codex/FileTypeBadge.tsx";
import { classifyAttachmentIcon } from "../ui/codex/file-icon-kind.ts";
import { DownloadIcon, EyeIcon, RefreshIcon } from "../ui/codex/icons.tsx";
import { BusyIndicator } from "../ui/codex/Motion.tsx";
import { ManagementGroup, ManagementIconButton, ManagementPage, ManagementRow } from "../ui/codex/ManagementPage.tsx";
import { Hint } from "../ui/codex/Primitives.tsx";
import { formatByteSize } from "../ui/codex/session-progress.ts";
import { metrics, useCodexColors } from "../ui/codex/tokens.ts";

type NasRoute = Extract<ScreenRoute, { name: "platform_nas" }>;
type Location = { resource: NasResource; path: string[] } | null;
type Listing = { kind: "loading" } | { kind: "error"; message: string }
  | { kind: "resources"; resources: NasResource[] } | ({ kind: "directory" } & NasDirectoryResponse);
type FileSelection = { target: NasTarget; name: string; size: number; mode: PreviewFile["mode"] };
type FileState = { selection: FileSelection; controller: AbortController; file?: PreviewFile;
  error?: { message: string; retry?: boolean; download?: boolean } };

function failureCode(error: unknown): string {
  return error instanceof PlatformBusinessRpcError ? error.code : "";
}

function nasFailure(error: unknown): string {
  switch (failureCode(error)) {
    case "permission/denied": return "当前账号和电脑没有此 NAS 资源的读取权限。";
    case "resource/not-found": return "此 NAS 资源、目录或文件已不可用。";
    case "authority/unavailable": return "连接或平台授权暂时不可用，请检查电脑连接后重试。";
    case "protocol/unsupported-capability": return "当前连接未提供 NAS 读取能力。";
    case "file/conflict": return "文件已变化，请重新读取。";
    case "file/too-large": return `文件超出 NAS 读取上限（${formatByteSize(NAS_LIMITS.fileBytes)}）。`;
    case "file/preview-too-large": return "文件超出预览大小限制，可以尝试下载原文件。";
    case "request/invalid": return "此路径超出 NAS 支持的范围。";
    case "transport/frame-too-large": return "此 NAS 响应超出连接的大小限制。";
    case "transport/request-timeout": return "NAS 读取超时，请重试。";
    case "protocol/bad-frame": return "电脑返回的 NAS 数据不完整或格式无效。";
    default: return "暂时无法读取 NAS，请重试。";
  }
}

export function PlatformNasScreen({ route, business }: { route: NasRoute; business: PlatformBusinessStore }) {
  const store = useAppStoreApi();
  const { client, computerTitle } = route;
  const status = useSyncExternalStore(business.subscribe, client.status);
  const isPageCurrent = useCallback(() => store.getState().routes.at(-1) === route, [route, store]);
  const exit = useCallback(() => { if (isPageCurrent()) store.getState().back(); }, [isPageCurrent, store]);

  useEffect(() => {
    if (status === "ready") return;
    const back = BackHandler.addEventListener("hardwareBackPress", () => { exit(); return true; });
    return () => back.remove();
  }, [exit, status]);

  if (status === "ready") return <NasBrowser client={client} computerTitle={computerTitle} isPageCurrent={isPageCurrent} onExit={exit} />;
  return <ManagementPage title="NAS 文件" onBack={exit}>
    <Hint accessibilityLiveRegion="polite">{status === "unsupported" ? "当前连接未提供 NAS 读取能力。"
      : "原电脑连接已结束或授权已失效。请返回首页，连接电脑后重新打开 NAS。"}</Hint>
  </ManagementPage>;
}

function NasBrowser({ client, computerTitle, isPageCurrent, onExit }: {
  client: PlatformNasClient; computerTitle: string; isPageCurrent: () => boolean; onExit: () => void;
}) {
  const colors = useCodexColors();
  const [view, setView] = useState<{ location: Location }>({ location: null });
  const currentView = useRef(view);
  const { location } = view;
  const [listing, setListing] = useState<Listing>({ kind: "loading" });
  const [fileState, setFileState] = useState<FileState | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const listRequest = useRef<AbortController | null>(null);
  const fileRequest = useRef<AbortController | null>(null);
  const savingRequest = useRef<AbortController | null>(null);

  const tempUriRef = useRef<string | undefined>(undefined);

  const releaseTempFile = useCallback(() => {
    deleteTempFile(tempUriRef.current);
    tempUriRef.current = undefined;
  }, []);

  const closeFile = useCallback(() => {
    fileRequest.current?.abort();
    fileRequest.current = null;
    savingRequest.current = null;
    releaseTempFile();
    setFileState(null);
    setSaving(false);
    setNotice("");
  }, [releaseTempFile]);
  const browse = useCallback((next: Location) => {
    closeFile();
    listRequest.current?.abort();
    const nextView = { location: next };
    currentView.current = nextView;
    setView(nextView);
    setListing({ kind: "loading" });
  }, [closeFile]);
  const viewIsCurrent = useCallback(() => currentView.current === view && isPageCurrent() && client.status() === "ready",
    [client, isPageCurrent, view]);

  useLayoutEffect(() => () => {
    // Layout cleanup invalidates even a save whose Android directory picker is still open.
    listRequest.current?.abort();
    fileRequest.current?.abort();
    releaseTempFile();
  }, [releaseTempFile]);

  useEffect(() => {
    let suspended = AppState.currentState !== "active";
    const app = AppState.addEventListener("change", next => {
      if (next !== "active") {
        // The Android directory picker can temporarily cover the activity during a local save.
        if (!savingRequest.current && !suspended) { suspended = true; browse(null); }
      } else if (suspended) {
        suspended = false;
        browse(null);
      }
    });
    return () => app.remove();
  }, [browse]);

  useEffect(() => {
    if (!viewIsCurrent() || AppState.currentState !== "active") return;
    const controller = new AbortController();
    listRequest.current = controller;
    const isCurrent = () => listRequest.current === controller && !controller.signal.aborted && viewIsCurrent()
      && AppState.currentState === "active";
    const page = { signal: controller.signal, isCurrent };
    const load = async (): Promise<Listing> => location
      ? { kind: "directory", ...await client.directory({ resourceId: location.resource.resourceId, path: location.path }, page) }
      : { kind: "resources", ...await client.list(page) };
    void load().then(
      result => { if (isCurrent()) setListing(result); },
      error => { if (isCurrent()) setListing({ kind: "error", message: nasFailure(error) }); },
    );
    return () => controller.abort();
  }, [client, location, viewIsCurrent]);

  const back = useCallback(() => {
    if (!viewIsCurrent()) return;
    if (location?.path.length) browse({ ...location, path: location.path.slice(0, -1) });
    else if (location) browse(null);
    else onExit();
  }, [browse, location, onExit, viewIsCurrent]);
  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => { back(); return true; });
    return () => subscription.remove();
  }, [back]);

  function openLocation(next: Location) {
    if (viewIsCurrent() && AppState.currentState === "active") browse(next);
  }

  function openFile(selection: FileSelection) {
    if (!viewIsCurrent() || AppState.currentState !== "active") return;
    closeFile();
    const limit = selection.mode === "download" ? NAS_LIMITS.fileBytes : Math.min(NAS_LIMITS.fileBytes, renderByteLimit(previewMode(selection.name)));
    const controller = new AbortController();
    fileRequest.current = controller;
    const isCurrent = () => fileRequest.current === controller && !controller.signal.aborted && viewIsCurrent()
      && AppState.currentState === "active";
    setFileState({ selection, controller });
    const page = { signal: controller.signal, isCurrent };
    const fetchFile = selection.mode === "download"
      ? client.readToSink(selection.target, page, limit, createTempDownloadSink(selection.name)).then((outcome): PreviewFile => {
        if (!isCurrent()) {
          deleteTempFile(outcome.uri);
        } else {
          tempUriRef.current = outcome.uri;
        }
        return { name: selection.name, mode: selection.mode, bytes: new Uint8Array(0), tempFileUri: outcome.uri, byteLength: outcome.byteLength };
      })
      : client.read(selection.target, page, limit).then((bytes): PreviewFile => ({
        name: selection.name, mode: selection.mode, bytes,
      }));
    void fetchFile.then(file => {
      if (isCurrent()) setFileState({ selection, controller, file });
    }, error => {
      if (!isCurrent()) return;
      const code = failureCode(error);
      const message = nasFailure(error);
      if (code === "permission/denied") setListing({ kind: "error", message });
      setFileState({ selection, controller, error: { message, retry: code !== "permission/denied" && code !== "file/preview-too-large",
        download: code === "file/preview-too-large" } });
    });
  }

  function saveFile(file: PreviewFile, request: AbortController) {
    if (savingRequest.current || AppState.currentState !== "active") return;
    const current = () => fileRequest.current === request && !request.signal.aborted && viewIsCurrent();
    if (!current()) return;
    savingRequest.current = request;
    setSaving(true);
    setNotice("");
    const mimeType = file.mode === "pdf" ? "application/pdf" : "application/octet-stream";
    const savePromise = file.tempFileUri
      ? saveTempFileToPhone(file.name, file.tempFileUri, mimeType, current)
      : saveBytesToPhone(file.name, file.bytes, mimeType, current);
    void savePromise
      .then(saved => { if (saved && current()) setNotice("已保存到选择的文件夹"); },
        () => { if (current()) setNotice("未保存文件"); })
      .finally(() => {
        if (savingRequest.current !== request) return;
        savingRequest.current = null;
        if (current()) setSaving(false);
      });
  }

  function entryRow(entry: NasEntry, current: NonNullable<Location>) {
    const path = [...current.path, entry.name];
    const target = parseNasTarget({ resourceId: current.resource.resourceId, path });
    if (entry.kind === "directory") return <ManagementRow key={entry.name} label={entry.name} leading={<FolderBadge />}
      subtitle={target ? "文件夹" : "文件夹 · 路径超出读取限制"} {...(target && { onPress: () => openLocation({ ...current, path }) })} />;
    const size = entry.size;
    const kind = previewMode(entry.name);
    const mode = kind === "pdf" ? "pdf" : viewableDeliverableMode(entry.name) ?? "download";
    const action = mode === "download" || (size !== null && size > renderByteLimit(kind)) ? "download" : mode;
    const withinLimit = size !== null && size <= NAS_LIMITS.fileBytes;
    const summary = !target ? "路径超出读取限制" : size === null ? "大小未知，无法读取" : !withinLimit ? `超过 NAS 读取上限 ${formatByteSize(NAS_LIMITS.fileBytes)}`
      : mode === "download" ? "仅下载" : action === "download" ? `超过预览上限 ${formatByteSize(renderByteLimit(kind))}，仅下载` : "预览";
    const subtitle = [classifyAttachmentIcon({ name: entry.name }).label, size === null ? null : formatByteSize(size), summary].filter(Boolean).join(" · ");
    return <ManagementRow key={entry.name} label={entry.name} leading={<FileTypeBadge name={entry.name} size={42} />}
      subtitle={subtitle} accessibilityLabel={`${entry.name}，${subtitle}`} chevron={false}
      value={target && withinLimit ? (action === "download" ? <DownloadIcon size={17} /> : <EyeIcon size={17} />) : null}
      {...(target && withinLimit && { onPress: () => openFile({ target, name: entry.name, size, mode: action }) })} />;
  }

  const file = fileState?.file;
  const error = fileState?.error;
  return <>
    <ManagementPage title="NAS 文件" onBack={back} trailing={
      <ManagementIconButton label="刷新 NAS" disabled={listing.kind === "loading"} onPress={() => openLocation(location)}><RefreshIcon /></ManagementIconButton>
    }>
      <Hint>{location ? `${computerTitle} / ${[location.resource.displayName, ...location.path].join(" / ")}` : `${computerTitle} · 只读`}</Hint>
      {listing.kind === "loading" && <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
        <BusyIndicator size="small" color={colors.textSecondary} />
        <Hint accessibilityLiveRegion="polite">正在读取 NAS…</Hint>
      </View>}
      {listing.kind === "error" && <Hint accessibilityLiveRegion="polite">{listing.message}</Hint>}
      {listing.kind === "resources" && (listing.resources.length > 0 ? <ManagementGroup>
        {listing.resources.map(resource => <ManagementRow key={resource.resourceId} label={resource.displayName} leading={<FolderBadge />}
          onPress={() => openLocation({ resource, path: [] })} />)}
      </ManagementGroup> : <Hint>当前账号和电脑没有共同获准读取的 NAS 资源。</Hint>)}
      {location && listing.kind === "directory" && <>
        {listing.truncated && <Hint accessibilityLiveRegion="polite">目录结果超出显示限制，最多显示 {NAS_LIMITS.entries} 项。</Hint>}
        {listing.entries.length > 0 ? <ManagementGroup>{listing.entries.map(entry => entryRow(entry, location))}</ManagementGroup>
          : <Hint>此目录没有可显示的文件。</Hint>}
      </>}
    </ManagementPage>
    {fileState && <DeliverablePreviewModal visible title={fileState.selection.name}
      subtitle={file ? `${file.mode === "download" ? "下载文件" : "只读预览"} · ${formatByteSize(file.byteLength ?? file.bytes.byteLength)}` : formatByteSize(fileState.selection.size)}
      file={file} error={error} loading={!file && !error} busy={saving} notice={notice}
      onClose={() => { if (fileRequest.current === fileState.controller) closeFile(); }}
      onRetry={() => { if (fileRequest.current === fileState.controller) openFile(fileState.selection); }}
      onDownloadOriginal={error?.download ? () => {
        if (fileRequest.current === fileState.controller) openFile({ ...fileState.selection, mode: "download" });
      } : undefined}
      onSave={file ? { label: "保存到手机", onPress: () => saveFile(file, fileState.controller) } : undefined} />}
  </>;
}
