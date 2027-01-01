import {
  base64Decode,
  base64Encode,
  DEFAULT_LIMITS,
  fromUtf8,
  type DeliverableTarget,
  type FileResourceStatValue,
} from "@dsh-mobile/protocol";
import { readPreviewBytes } from "../../preview/derived-reader.ts";
import { deliverablePreviewAction, resourceRelativePath, viewableDeliverableMode } from "../../preview/deliverable-view.ts";
import { encodeBase64, previewMode, renderByteLimit, resourceMime } from "../../preview/model.ts";
import { downloadDeliverable, downloadDeliverableToSink } from "../../preview/reader.ts";
import { normalizeResourcePath, VIEWER_LIMITS, type ViewerResource } from "../../preview/viewer/model.ts";
import { businessRecord, PlatformBusinessRpcError } from "../../protocol/platform-client.ts";
import {
  badFrame,
  denied,
  lostSession,
  type ActiveSessionState,
  type PlatformBusinessOptions,
  type PlatformBusinessState,
} from "./types.ts";

export interface DeliverableSelectionGuard {
  readonly request: { readonly sessionId: string; readonly isCurrent: () => boolean };
  check(): void;
  settle<T>(result: Promise<T>, sessionScopedNotFound?: boolean): Promise<T>;
}

export interface DeliverableHostContext {
  readonly options: Pick<PlatformBusinessOptions, "createDownloadSink" | "deleteDownloadFile">;
  readonly requireSessionRead: () => ActiveSessionState;
  readonly getActive: () => ActiveSessionState | null;
  readonly getState: () => PlatformBusinessState;
  readonly publish: (next: PlatformBusinessState) => void;
  readonly selection: (active: ActiveSessionState, sessionId: string) => DeliverableSelectionGuard;
  readonly retireSession: (active: ActiveSessionState, sessionId: string) => void;
  readonly setCurrentFile: (controller: AbortController | null) => void;
  readonly getCurrentFile: () => AbortController | null;
  readonly setResourceAbort: (controller: AbortController | null) => void;
  readonly getResourceAbort: () => AbortController | null;
  readonly closeFile: () => void;
}

function buildFileRequest(host: DeliverableHostContext, target: DeliverableTarget, current?: () => boolean) {
  if (current && !current()) throw denied();
  const active = host.requireSessionRead();
  const { sessionId } = host.getState();
  if (sessionId === null) throw lostSession();
  if (!host.getState().caps.includes("file")) throw new PlatformBusinessRpcError("protocol/unsupported-capability");
  const { seq, index } = target;
  if (!Number.isSafeInteger(seq) || seq < 0 || !Number.isSafeInteger(index) || index < 0) {
    throw new PlatformBusinessRpcError("request/invalid");
  }
  const guard = host.selection(active, sessionId);
  host.closeFile();
  const controller = new AbortController();
  host.setCurrentFile(controller);
  const isCurrent = () => !controller.signal.aborted && host.getCurrentFile() === controller && guard.request.isCurrent() && (current?.() ?? true);
  const check = () => { guard.check(); if (!isCurrent()) throw lostSession(); };
  const args = { sessionId, target: { seq, index } };
  const request = { sessionId, isCurrent };
  const settle = async <T>(result: Promise<T>): Promise<T> => {
    let value: T;
    try {
      value = await result;
    } catch (error) {
      if (isCurrent() && error instanceof PlatformBusinessRpcError && error.code === "resource/not-found") {
        host.retireSession(active, sessionId);
      }
      throw error;
    }
    check();
    return value;
  };
  const stat = async () => {
    const value = await settle(active.rpc.request("file/stat", args, request));
    if (!value || businessRecord(value)?.absent === true) throw new PlatformBusinessRpcError("file/not-found");
    // An exclusive host has one owner, so files outside the session workspace are readable. Shared hosts keep the boundary.
    if (value.inWorkspace !== true && active.context.mode !== "exclusive") throw new PlatformBusinessRpcError("file/workspace-unverified");
    if (typeof value.name !== "string" || !value.name || !["text", "binary", "unknown"].includes(value.kind)) throw badFrame();
    if (typeof value.version !== "string" || !value.version) throw new PlatformBusinessRpcError("file/unavailable");
    if (value.bytes !== undefined && (!Number.isSafeInteger(value.bytes) || value.bytes < 0)) throw badFrame();
    if (value.bytes !== undefined && value.bytes > DEFAULT_LIMITS.fileMaxBytes) throw new PlatformBusinessRpcError("file/too-large");
    return { ...value, version: value.version };
  };
  return { active, args, check, request, settle, stat, signal: controller.signal };
}

export async function loadDeliverableFiles(host: DeliverableHostContext): Promise<void> {
  const active = host.requireSessionRead();
  const { sessionId } = host.getState();
  if (sessionId === null) throw lostSession();
  if (!host.getState().caps.includes("file")) throw new PlatformBusinessRpcError("protocol/unsupported-capability");
  const guard = host.selection(active, sessionId);
  const result = await guard.settle(active.rpc.request("file/list", { sessionId, maxItems: 30 }, guard.request), true);
  guard.check();
  if (result?.sessionId !== sessionId || typeof result.truncated !== "boolean" || !Array.isArray(result.items)
    || !result.items.every((item) => item && typeof item.name === "string"
      && Number.isSafeInteger(item.seq) && item.seq >= 0 && Number.isSafeInteger(item.index) && item.index >= 0)) throw badFrame();
  host.publish({ ...host.getState(), files: result.items, filesTruncated: result.truncated });
}

/** Recheck the original presentation without replacing the current preview (e.g. the other half of a comparison). */
export async function verifyDeliverableVersion(host: DeliverableHostContext, source: {
  hostId: string; sessionId: string; seq: number; index: number; name: string; version: string;
}): Promise<void> {
  const active = host.requireSessionRead();
  const { hostId, sessionId, seq, index, name, version } = source;
  const state = host.getState();
  if (state.active?.hostId !== hostId || state.sessionId !== sessionId || !state.caps.includes("file") || !version ||
      !Number.isSafeInteger(seq) || seq < 0 || !Number.isSafeInteger(index) || index < 0) throw denied();
  const guard = host.selection(active, sessionId);
  const stat = await guard.settle(active.rpc.request("file/stat", { sessionId, target: { seq, index } }, guard.request), true);
  guard.check();
  if (!stat || businessRecord(stat)?.absent === true || (stat.inWorkspace !== true && active.context.mode !== "exclusive")) throw denied();
  if (stat.version !== version || stat.name !== name) throw new PlatformBusinessRpcError("file/conflict");
}

export async function previewDeliverableText(host: DeliverableHostContext, target: DeliverableTarget): Promise<void> {
  const { active, args, check, stat: getStat, request, settle } = buildFileRequest(host, target);
  const stat = await getStat();
  if (stat.kind !== "text") throw new PlatformBusinessRpcError("file/preview-unsupported");
  if (stat.previewable !== true) throw new PlatformBusinessRpcError("file/preview-too-large");
  // A bounded, in-memory preview. Never persist host bytes or expose resource URLs to this panel.
  const length = 8192;
  const read = await settle(active.rpc.request("file/read", {
    ...args, offset: 0, length, purpose: "preview", expectedVersion: stat.version,
  }, request));
  if (read?.kind !== "text" || read.offset !== 0 || !Number.isSafeInteger(read.length) || read.length < 0 || read.length > length
    || typeof read.data !== "string" || read.data.length > Math.ceil(length / 3) * 4) throw badFrame();
  if (read.version !== stat.version) throw new PlatformBusinessRpcError("file/conflict");
  const bytes = base64Decode(read.data);
  if (bytes.length !== read.length || base64Encode(bytes) !== read.data) throw badFrame();
  check();
  host.publish({ ...host.getState(), preview: { name: stat.name, text: fromUtf8(bytes) + (read.eof ? "" : "\n…") } });
}

export async function readDeliverableFile(
  host: DeliverableHostContext,
  target: DeliverableTarget,
  requestedMode: "download" | "pdf" | "view" | "preview" = "preview",
  options?: { current(): boolean; checkSource(value: { name: string; sourceVersion: string; target: DeliverableTarget }): void },
): Promise<void> {
  const { active, args, check, request, settle, stat: getStat, signal } = buildFileRequest(host, target, options?.current);
  const stat = await getStat();
  if (stat.bytes === undefined) throw new PlatformBusinessRpcError("file/unavailable");
  options?.checkSource({ name: stat.name, sourceVersion: stat.version, target: args.target });
  const kind = previewMode(stat.name, stat.kind);
  const mode = requestedMode === "preview" ? deliverablePreviewAction(stat.name, stat.kind, host.getState().caps) : requestedMode;
  const storedMode = mode === "view" ? viewableDeliverableMode(stat.name, stat.kind) : mode;
  const derived = mode === "pdf" && kind === "office";
  if (storedMode === null || (mode === "pdf" && kind !== "pdf" && (!derived || !host.getState().caps.includes("file/preview")))) {
    throw new PlatformBusinessRpcError("file/preview-unsupported");
  }
  if (mode !== "download" && !derived && stat.bytes > renderByteLimit(kind)) {
    throw new PlatformBusinessRpcError("file/preview-too-large");
  }
  const pdfArgs = { ...args, format: "pdf" as const, expectedSourceVersion: stat.version };
  const abort = () => {
    if (host.getActive() !== active || !active.isCurrent() || active.retiredSessions.has(args.sessionId)) return;
    const operation = derived ? active.rpc.request("file/preview/abort", { ...args, format: "pdf" })
      : active.rpc.request("file/read/abort", args);
    void operation.catch(() => {});
  };
  signal.addEventListener("abort", abort, { once: true });
  try {
    let bytes: Uint8Array;
    let tempFileUri: string | undefined;
    let byteLength: number | undefined;
    let missingFonts: string[] | undefined;
    if (derived) {
      const rendered = await settle(active.rpc.request("file/preview/stat", pdfArgs, request));
      if (!rendered || typeof rendered.sourceVersion !== "string" || typeof rendered.version !== "string" || !rendered.version
        || !Number.isSafeInteger(rendered.bytes) || rendered.bytes < 0 || !Array.isArray(rendered.missingFonts)
        || !rendered.missingFonts.every((font) => typeof font === "string")) throw badFrame();
      if (rendered.sourceVersion !== stat.version) throw new PlatformBusinessRpcError("file/conflict");
      const maxBytes = renderByteLimit("pdf");
      if (rendered.bytes > maxBytes) throw new PlatformBusinessRpcError("file/preview-too-large");
      bytes = await readPreviewBytes(async (offset, length) => {
        const value = await settle(active.rpc.request("file/preview/read", { ...pdfArgs, expectedVersion: rendered.version, offset, length }, request));
        if (!value) throw badFrame();
        if (value.sourceVersion !== stat.version || value.version !== rendered.version) throw new PlatformBusinessRpcError("file/conflict");
        return value;
      }, { ...rendered, maxBytes, chunkBytes: DEFAULT_LIMITS.fileReadChunkBytes, signal });
      missingFonts = rendered.missingFonts;
    } else {
      const fileApi = {
        stat: async () => stat,
        read: async (window: { sessionId: string; target: DeliverableTarget; offset?: number; length?: number; purpose: "preview" | "download"; expectedVersion?: string }) => {
          const value = await settle(active.rpc.request("file/read", window, request));
          if (!value) throw badFrame();
          if (value.version !== stat.version) throw new PlatformBusinessRpcError("file/conflict");
          if (value.bytes !== stat.bytes || value.kind !== stat.kind || (value.offset + value.length === stat.bytes && !value.eof)) throw badFrame();
          return value;
        },
      };
      const downloadOpts = {
        purpose: "download" as const, expectedVersion: stat.version, chunkBytes: DEFAULT_LIMITS.fileReadChunkBytes, signal,
      };
      const sink = mode === "download" ? host.options.createDownloadSink?.(stat.name) : undefined;
      if (sink) {
        const outcome = await downloadDeliverableToSink(fileApi, { sessionId: args.sessionId, ...args.target }, {
          ...downloadOpts,
          onProgress: () => { check(); },
        }, sink);
        if (outcome.received !== stat.bytes) {
          host.options.deleteDownloadFile?.(outcome.uri);
          throw badFrame();
        }
        bytes = new Uint8Array(0);
        tempFileUri = outcome.uri;
        byteLength = outcome.byteLength;
      } else {
        bytes = new Uint8Array(stat.bytes);
        const result = await downloadDeliverable(fileApi, { sessionId: args.sessionId, ...args.target }, downloadOpts,
          async (chunk, offset) => { check(); bytes.set(chunk, offset); });
        if (result.received !== stat.bytes) throw badFrame();
      }
    }
    try {
      check();
    } catch (error) {
      host.options.deleteDownloadFile?.(tempFileUri);
      throw error;
    }
    host.publish({
      ...host.getState(),
      fileBytes: {
        name: stat.name, mode: storedMode, bytes, ...(missingFonts === undefined ? {} : { missingFonts }),
        ...(tempFileUri === undefined ? {} : { tempFileUri, byteLength }),
        ...(derived ? { derived: true } : {}),
        ...(mode === "download" && !options ? {} : { sourceVersion: stat.version, target: args.target }),
      },
    });
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

export async function readDeliverablePreviewResources(
  host: DeliverableHostContext,
  paths: readonly string[],
): Promise<Record<string, ViewerResource>> {
  const active = host.requireSessionRead();
  const state = host.getState();
  const file = state.fileBytes;
  const sessionId = state.sessionId;
  if (!file?.target || !file.sourceVersion || sessionId === null || (file.mode !== "markdown" && file.mode !== "html")) throw denied();
  if (!state.caps.includes("file/resource") || paths.length > VIEWER_LIMITS.resources) throw denied();
  const unique: string[] = [];
  for (const path of paths) {
    if (normalizeResourcePath(path) !== path) throw denied();
    if (!unique.includes(path)) unique.push(path);
  }
  if (unique.length === 0) return {};
  const guard = host.selection(active, sessionId);
  host.getResourceAbort()?.abort();
  const controller = new AbortController();
  host.setResourceAbort(controller);
  const signal = controller.signal;
  const root = { sessionId, target: file.target };
  const abort = () => {
    if (host.getActive() !== active || !active.isCurrent() || active.retiredSessions.has(sessionId)) return;
    void active.rpc.request("file/resource/abort", root).catch(() => {});
  };
  signal.addEventListener("abort", abort, { once: true });
  try {
    const resources: Record<string, ViewerResource> = {};
    let total = file.bytes.byteLength;
    for (const path of unique) {
      const request = {
        sessionId,
        isCurrent: () => !signal.aborted && host.getResourceAbort() === controller && guard.request.isCurrent() && host.getState().fileBytes === file,
      };
      const check = () => { guard.check(); if (!request.isCurrent()) throw lostSession(); };
      const relativePath = resourceRelativePath(path);
      const stat: FileResourceStatValue = await active.rpc.request("file/resource/stat", { ...root, relativePath, expectedSourceVersion: file.sourceVersion }, request);
      check();
      if (!stat || stat.sourceVersion !== file.sourceVersion || typeof stat.version !== "string" || stat.version.length === 0
        || !Number.isSafeInteger(stat.bytes) || stat.bytes < 0 || stat.bytes > VIEWER_LIMITS.resourceBytes) throw badFrame();
      if (total + stat.bytes > VIEWER_LIMITS.totalBytes) throw denied();
      const bytes = await readPreviewBytes(async (offset, length) => {
        check();
        const value = await active.rpc.request("file/resource/read", {
          ...root, relativePath, expectedSourceVersion: file.sourceVersion, expectedVersion: stat.version, offset, length,
        }, request);
        check();
        return value;
      }, {
        bytes: stat.bytes, maxBytes: VIEWER_LIMITS.resourceBytes, version: stat.version, sourceVersion: file.sourceVersion,
        chunkBytes: DEFAULT_LIMITS.fileReadChunkBytes, signal,
      });
      check();
      total += bytes.byteLength;
      const mime = resourceMime(path);
      if (mime === "application/octet-stream") throw denied();
      resources[path] = { base64: encodeBase64(bytes), mime };
    }
    guard.check();
    if (host.getState().fileBytes !== file) throw lostSession();
    return resources;
  } finally {
    signal.removeEventListener("abort", abort);
    if (host.getResourceAbort() === controller) host.setResourceAbort(null);
  }
}
