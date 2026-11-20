/**
 * App-wide zustand store (vanilla store + React hook in AppStoreProvider).
 *
 * The App is a gateway-managed client: platform login and phone enrollment are
 * enforced by `App.tsx`, and business state (instances, sessions, approvals,
 * files) lives in the platform business store. This store therefore only owns
 * the shell: navigation, the desktop-update slice, toasts and the foreground
 * lifecycle. There is no host-local pairing/socket world any more.
 *
 * Deliberately imports no React Native modules so the shell logic can run in
 * `node --test`.
 */
import { createStore, type StoreApi } from "zustand/vanilla";
import {
  UPDATE_SIGNING_PUBLIC_KEY,
  b64urlEncode,
  verifyApkUpdate,
  type SignedApkUpdateManifest,
} from "@dsh-mobile/protocol";
import type { AppDependencies } from "./deps.ts";
import { clampText, describeError, errorCodeOf, redactSensitive } from "./logic.ts";
import { normalizeUpdateSource, readUpdateSource, UPDATE_SOURCE_KEY, type UpdateSource } from "../update/source.ts";
import {
  decideUpdate,
  describeDownloadFailure,
  describeUpdateRefusal,
  artifactFileName,
  artifactUrl,
  decodeBase64Url,
  downloadMatchesManifest,
  type UpdateStatus,
} from "../update/logic.ts";
import type { AppBuildInfo, ApkDownloadInput, ApkDownloadState, DownloadedApk } from "../contracts/update.ts";

/**
 * Managed-only navigation. Every route below is reachable after the platform
 * gate; the home screen itself lists the platform-authorized instances.
 */
export type ScreenRoute =
  | { name: "home" }
  | { name: "settings" }
  | { name: "device_control" }
  /** On-device assistant (需求③, D3): offline skills + optional cloud loop. */
  | { name: "local_assistant" };

export interface ToastState {
  id: number;
  text: string;
  tone: "info" | "success" | "warn" | "error";
}

export interface AppState {
  /** True once the shell finished its asynchronous boot (success or failure). */
  ready: boolean;
  bootError?: string;
  routes: ScreenRoute[];
  updateStatus: UpdateStatus;
  updateSource: UpdateSource | null;
  appBuild?: AppBuildInfo;
  updateSupported: boolean;
  appVersion?: string;
  platform?: string;
  toast?: ToastState;
  appForeground: boolean;
  deps: AppDependencies;
}

export interface AppActions {
  init(): Promise<void>;
  dispose(): void;
  navigate(route: ScreenRoute): void;
  back(): void;
  showToast(text: string, tone?: ToastState["tone"], options?: { toastKey?: string }): void;
  dismissToast(): void;
  setUpdateSource(input: UpdateSource): Promise<boolean>;
  checkForUpdate(): Promise<UpdateStatus>;
  downloadAndInstallUpdate(options?: { redownload?: boolean }): Promise<UpdateStatus>;
  installDownloadedUpdate(): Promise<UpdateStatus>;
  setForeground(foreground: boolean): void;
}

export type AppStore = AppState & AppActions;

/** Store handle exposed to the provider (zustand vanilla API). */
export type AppStoreApi = StoreApi<AppStore>;

const INITIAL_STATE: Omit<AppState, "deps"> = {
  ready: false,
  routes: [{ name: "home" }],
  updateStatus: { kind: "idle" },
  updateSource: null,
  updateSupported: false,
  appForeground: true,
};

let toastCounter = 0;

export function createAppStore(deps: AppDependencies): StoreApi<AppStore> {
  let disposed = false;
  let updateOperation = false;
  let updateRevision = 0;
  let updateUnsubscribe: (() => void) | null = null;
  let expectedDownload: ApkDownloadInput | null = null;
  let downloadedUpdate: { apk: DownloadedApk; versionName: string } | null = null;
  let downloadingVersionName = "";
  let lastUpdateEventSequence = -1;

  const api = createStore<AppStore>((set, get) => {
    function applyUpdateDownload(snapshot: ApkDownloadState): void {
      if (disposed || get().updateStatus.kind === "checking" || (updateOperation && expectedDownload === null)) return;
      if (snapshot.eventSequence !== undefined && snapshot.eventSequence <= lastUpdateEventSequence) return;
      if (expectedDownload !== null && (
        new URL(snapshot.url).href !== new URL(expectedDownload.url).href || snapshot.expectedSpkiB64 !== expectedDownload.expectedSpkiB64
        || snapshot.expectedSha256 !== expectedDownload.expectedSha256 || snapshot.expectedSizeBytes !== expectedDownload.expectedSizeBytes
      )) return;
      updateRevision += 1;
      if (snapshot.eventSequence !== undefined) lastUpdateEventSequence = snapshot.eventSequence;
      if (snapshot.status === "ready") {
        if (typeof snapshot.path !== "string" || !snapshot.path || snapshot.sha256 !== snapshot.expectedSha256
          || snapshot.sizeBytes !== snapshot.expectedSizeBytes) return;
        downloadedUpdate = {
          apk: { path: snapshot.path, sha256: snapshot.sha256, sizeBytes: snapshot.sizeBytes },
          versionName: snapshot.versionName ?? downloadingVersionName,
        };
        const previous = get().updateStatus;
        // A resume/snapshot read must not erase an install-permission message.
        if (previous.kind !== "ready-to-install") {
          set({ updateStatus: { kind: "ready-to-install", versionName: downloadedUpdate.versionName } });
        }
      } else if (snapshot.status === "failed") {
        downloadedUpdate = null;
        set({ updateStatus: { kind: "failed", message: describeDownloadFailure(snapshot.errorCode), retry: "download" } });
      } else if (snapshot.status === "verifying") {
        set({ updateStatus: { kind: "verifying", totalBytes: snapshot.totalBytes } });
      } else {
        set({ updateStatus: {
          kind: "downloading", receivedBytes: snapshot.receivedBytes, totalBytes: snapshot.totalBytes,
          bytesPerSecond: snapshot.bytesPerSecond,
        } });
      }
    }

    async function restoreUpdateDownload(): Promise<void> {
      if (deps.update?.getDownloadState === undefined) return;
      const revision = updateRevision;
      try {
        const snapshot = await deps.update.getDownloadState();
        if (!disposed && revision === updateRevision && snapshot !== null) applyUpdateDownload(snapshot);
      } catch (error) {
        console.log("[update] could not restore download: " + describeError(error));
      }
    }

    /** Fetch + verify the manifest with the key compiled into this build. */
    async function fetchVerifiedManifest(
      source: UpdateSource,
      build: AppBuildInfo,
    ): Promise<{ ok: true; manifest: SignedApkUpdateManifest } | { ok: false; message: string } | "up-to-date"> {
      const bridge = deps.update;
      const verify = deps.verifyUpdateSignature;
      if (bridge === undefined || verify === undefined) return { ok: false, message: "此版本不支持在线更新" };
      const response = await bridge.requestManifest(artifactUrl(source.origin, "/v1/updates/apk/manifest"), source.spki);
      if (response.status === 404) {
        // Nothing published yet is a normal state, not an error.
        return "up-to-date";
      }
      if (response.status !== 200 || response.json === undefined) {
        return { ok: false, message: `检查更新失败（HTTP ${String(response.status)}）` };
      }
      const manifest = response.json as SignedApkUpdateManifest;
      // Verify BEFORE reading any field from the manifest. The public key is the
      // one compiled into this build, never one supplied by the server.
      const verification = await verifyApkUpdate(
        decodeBase64Url(UPDATE_SIGNING_PUBLIC_KEY),
        manifest,
        { currentVersionCode: build.versionCode },
        (publicKeyRaw, message, signature) =>
          verify(b64urlEncode(publicKeyRaw), new TextDecoder().decode(message), b64urlEncode(signature)),
      );
      if (!verification.ok) return { ok: false, message: describeUpdateRefusal(verification.reason) };
      return { ok: true, manifest };
    }

    return {
      ...INITIAL_STATE,
      deps,

      async init() {
        if (updateUnsubscribe === null && deps.update?.subscribeDownloadState !== undefined) {
          updateUnsubscribe = deps.update.subscribeDownloadState(applyUpdateDownload);
        }
        set({
          bootError: undefined,
          ...(deps.appVersion === undefined ? {} : { appVersion: deps.appVersion }),
          ...(deps.platform === undefined ? {} : { platform: deps.platform }),
          // Nullable-module probe: calling it here also proves the update bridge is
          // wired in this build, so the settings row can hide rather than fail.
          updateSupported: deps.update !== undefined && deps.verifyUpdateSignature !== undefined,
        });
        // Read the installed build identity once; it cannot change while running.
        if (deps.update !== undefined) {
          try {
            const build = await deps.update.getBuildInfo();
            if (!disposed) set({ appBuild: build });
          } catch (error) {
            console.log("[update] could not read build info: " + describeError(error));
          }
        }
        set({ updateSource: await readUpdateSource(deps.settingsStore) });
        await restoreUpdateDownload();
        if (!disposed) set({ ready: true, bootError: undefined });
      },

      dispose() {
        disposed = true;
        updateUnsubscribe?.();
        updateUnsubscribe = null;
      },

      navigate(route) {
        const routes = get().routes;
        const top = routes[routes.length - 1];
        if (top?.name === route.name) return;
        set({ routes: [...routes, route] });
      },

      back() {
        const routes = get().routes;
        if (routes.length <= 1) return;
        set({ routes: routes.slice(0, -1) });
      },

      showToast(text, tone = "info", _options) {
        const id = ++toastCounter;
        set({ toast: { id, text: clampText(redactSensitive(text), 240), tone } });
        console.log(`[toast] ${tone}: ${clampText(redactSensitive(text), 120)}`);
      },

      dismissToast() {
        if (get().toast !== undefined) set({ toast: undefined });
      },

      async setUpdateSource(input) {
        if (updateOperation || ["checking", "downloading", "verifying"].includes(get().updateStatus.kind)) return false;
        try {
          const source = normalizeUpdateSource(input);
          await deps.settingsStore.set(UPDATE_SOURCE_KEY, JSON.stringify(source));
          if (!disposed) set({ updateSource: source });
          get().showToast("已保存应用更新源", "success");
          return true;
        } catch (error) {
          get().showToast(describeError(error), "error");
          return false;
        }
      },

      async checkForUpdate() {
        const current = get().updateStatus;
        if (disposed || updateOperation || current.kind === "checking" || current.kind === "downloading"
          || current.kind === "verifying" || current.kind === "ready-to-install") return current;
        updateRevision += 1;
        const bridge = deps.update;
        const verify = deps.verifyUpdateSignature;
        if (bridge === undefined || verify === undefined) {
          const status: UpdateStatus = { kind: "failed", message: "此版本不支持在线更新" };
          set({ updateStatus: status });
          return status;
        }
        const source = get().updateSource;
        if (!source) {
          const status: UpdateStatus = { kind: "failed", message: "请先配置应用更新源和证书指纹" };
          set({ updateStatus: status });
          return status;
        }
        set({ updateStatus: { kind: "checking" } });
        try {
          const build = get().appBuild ?? (await bridge.getBuildInfo());
          if (!disposed) set({ appBuild: build });
          const fetched = await fetchVerifiedManifest(source, build);
          if (fetched === "up-to-date") {
            const status: UpdateStatus = { kind: "up-to-date", versionName: build.versionName };
            if (!disposed) set({ updateStatus: status });
            return status;
          }
          if (!fetched.ok) {
            const status: UpdateStatus = { kind: "failed", message: fetched.message };
            if (!disposed) set({ updateStatus: status });
            return status;
          }
          const verified = decideUpdate({ ok: true }, fetched.manifest, build);
          if (!disposed) set({ updateStatus: verified });
          return verified;
        } catch (error) {
          const status: UpdateStatus = { kind: "failed", message: `检查更新失败：${describeError(error)}` };
          if (!disposed) set({ updateStatus: status });
          return status;
        }
      },

      async downloadAndInstallUpdate(options) {
        const current = get().updateStatus;
        if (disposed || updateOperation || current.kind === "checking" || current.kind === "downloading"
          || current.kind === "verifying" || (current.kind === "ready-to-install" && current.installing === true)) {
          return current;
        }
        if (downloadedUpdate !== null && !options?.redownload) return get().installDownloadedUpdate();
        const bridge = deps.update;
        if (bridge === undefined) {
          const status: UpdateStatus = { kind: "failed", message: "此版本不支持在线更新" };
          set({ updateStatus: status });
          return status;
        }
        const source = get().updateSource;
        if (!source) {
          const status: UpdateStatus = downloadedUpdate !== null
            ? { kind: "ready-to-install", versionName: downloadedUpdate.versionName, message: "未配置应用更新源，仍可安装已下载版本" }
            : { kind: "failed", message: "请先配置应用更新源和证书指纹", retry: "download" };
          set({ updateStatus: status });
          return status;
        }
        updateOperation = true;
        updateRevision += 1;
        expectedDownload = null;
        set({ updateStatus: { kind: "downloading", receivedBytes: 0, totalBytes: 0 } });
        try {
          const build = get().appBuild ?? (await bridge.getBuildInfo());
          if (!disposed) set({ appBuild: build });
          // Fetch and VERIFY the manifest in the same breath as downloading it:
          // the digest we check the bytes against must come from a manifest that
          // was authenticated now, not from a status object left in state.
          const fetched = await fetchVerifiedManifest(source, build);
          if (fetched === "up-to-date") {
            const status: UpdateStatus = { kind: "up-to-date", versionName: build.versionName };
            if (!disposed) set({ updateStatus: status });
            return status;
          }
          if (!fetched.ok) {
            const status: UpdateStatus = downloadedUpdate !== null
              ? { kind: "ready-to-install", versionName: downloadedUpdate.versionName, message: `无法获取新安装包，仍可安装已下载版本：${fetched.message}` }
              : { kind: "failed", message: fetched.message };
            if (!disposed) set({ updateStatus: status });
            return status;
          }
          const manifest = fetched.manifest;
          if (disposed) return get().updateStatus;
          downloadingVersionName = manifest.versionName;
          if (options?.redownload) {
            await bridge.clearDownloads();
            lastUpdateEventSequence = -1;
            downloadedUpdate = null;
          }
          expectedDownload = {
            url: artifactUrl(source.origin, manifest.fileUrl),
            expectedSpkiB64: source.spki,
            expectedSha256: manifest.sha256,
            expectedSizeBytes: manifest.sizeBytes,
            fileName: artifactFileName(manifest.fileUrl),
          };
          set({ updateStatus: { kind: "downloading", receivedBytes: 0, totalBytes: manifest.sizeBytes } });
          const download = await bridge.downloadApk(expectedDownload);
          if (!downloadMatchesManifest(download, manifest)) {
            downloadedUpdate = null;
            // Defence in depth: the native layer already checked, but a regression
            // there must not become an installed file.
            throw new Error("下载文件与更新信息不一致");
          }
          downloadedUpdate = { apk: download, versionName: manifest.versionName };
          const ready: UpdateStatus = { kind: "ready-to-install", versionName: manifest.versionName };
          if (!disposed) set({ updateStatus: ready });
          // Background completion is announced by Android; launch UI only while active.
          updateOperation = false;
          if (!disposed && get().appForeground) return await get().installDownloadedUpdate();
          return ready;
        } catch (error) {
          const currentFailure = get().updateStatus;
          const code = errorCodeOf(error);
          const failureMessage = currentFailure.kind === "failed" ? currentFailure.message
            : code?.startsWith("ERR_") === true ? describeDownloadFailure(code) : `下载安装包失败：${describeError(error)}`;
          const status: UpdateStatus = downloadedUpdate !== null
            ? { kind: "ready-to-install", versionName: downloadedUpdate.versionName, message: `重新下载失败，仍可安装已下载版本：${describeError(error)}` }
            : { kind: "failed", message: failureMessage, retry: "download" };
          if (!disposed) set({ updateStatus: status });
          return status;
        } finally {
          updateOperation = false;
          downloadingVersionName = "";
        }
      },

      async installDownloadedUpdate() {
        const current = get().updateStatus;
        if (disposed || updateOperation || (current.kind === "ready-to-install" && current.installing === true)) return current;
        const cached = downloadedUpdate;
        if (cached === null || deps.update === undefined) {
          const status: UpdateStatus = { kind: "failed", message: "安装包不可用，请重新下载", retry: "download" };
          set({ updateStatus: status });
          return status;
        }
        set({ updateStatus: { kind: "ready-to-install", versionName: cached.versionName, installing: true } });
        try {
          await deps.update.installApk(cached.apk.path);
          const ready: UpdateStatus = { kind: "ready-to-install", versionName: cached.versionName };
          if (!disposed) set({ updateStatus: ready });
          return ready;
        } catch (error) {
          const code = errorCodeOf(error);
          if (downloadedUpdate === null || code === "ERR_UPDATE_BAD_PATH" || code === "ERR_UPDATE_DIGEST_MISMATCH" || code === "ERR_UPDATE_SIZE_MISMATCH") {
            downloadedUpdate = null;
            const failed: UpdateStatus = { kind: "failed", message: "安装包已失效，请重新下载", retry: "download" };
            if (!disposed) set({ updateStatus: failed });
            return failed;
          }
          const permission = code === "ERR_UPDATE_INSTALL_PERMISSION";
          const ready: UpdateStatus = {
            kind: "ready-to-install", versionName: cached.versionName,
            message: permission ? "请允许安装此来源的应用，然后返回点击「立即安装」"
              : `未能打开安装器，可再次安装或重新下载：${describeError(error)}`,
          };
          if (!disposed) set({ updateStatus: ready });
          return ready;
        }
      },

      setForeground(foreground) {
        if (disposed) return;
        set({ appForeground: foreground });
        deps.diagnostics?.record({ category: "lifecycle", code: foreground ? "start" : "stop" });
        if (foreground) void restoreUpdateDownload();
      },
    };
  });
  return api;
}
