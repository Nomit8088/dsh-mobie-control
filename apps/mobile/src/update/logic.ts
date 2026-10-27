/**
 * Pure update decision logic (docs/shared/protocol.md §15).
 *
 * Everything here is free of React Native / native imports so `node --test` can
 * exercise it directly — the same convention as `store/logic.ts`. The trust
 * decision itself lives in `@dsh-mobile/protocol`'s `verifyApkUpdate`; this module
 * turns "verified manifest + build info" into a UI state and guards the download
 * inputs.
 */
import type { SignedApkUpdateManifest } from "@dsh-mobile/protocol";
import type { AppBuildInfo, DownloadedApk } from "../contracts/update.ts";

/** base64url → bytes without `atob` (Hermes lacks it), matching the protocol codec. */
export function decodeBase64Url(text: string): Uint8Array {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const trimmed = text.endsWith("=") ? text.replace(/=+$/, "") : text;
  if (trimmed.length % 4 === 1) throw new Error("invalid base64url length");
  const out = new Uint8Array(Math.floor((trimmed.length * 3) / 4));
  let buffer = 0;
  let bits = 0;
  let index = 0;
  for (let offset = 0; offset < trimmed.length; offset += 1) {
    const value = alphabet.indexOf(trimmed.charAt(offset));
    if (value < 0) throw new Error("invalid base64url character");
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[index] = (buffer >> bits) & 0xff;
      index += 1;
    }
  }
  return out.slice(0, index);
}

/** What the UI shows for the update area. */
export type UpdateStatus =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "up-to-date"; versionName: string }
  | { kind: "available"; versionCode: number; versionName: string; notes: string }
  | { kind: "downloading"; receivedBytes?: number; totalBytes: number; bytesPerSecond?: number }
  | { kind: "verifying"; totalBytes: number }
  | { kind: "ready-to-install"; versionName: string; installing?: boolean; message?: string }
  | { kind: "failed"; message: string; retry?: "download" };

/** Native diagnostics stay native; the settings row explains what the user can do. */
export function describeDownloadFailure(code?: string): string {
  switch (code) {
    case "ERR_UPDATE_CACHE_MISSING":
    case "ERR_UPDATE_BAD_PATH": return "安装包缓存已失效，请重新下载";
    case "ERR_UPDATE_DIGEST_MISMATCH":
    case "ERR_UPDATE_SIZE_MISMATCH":
    case "ERR_UPDATE_RANGE": return "安装包校验失败，请重新下载";
    case "ERR_TLS_PIN_MISMATCH": return "更新服务器身份验证失败，已停止下载";
    case "ERR_UPDATE_SERVICE": return "无法启动后台下载，请返回应用重试";
    case "ERR_UPDATE_TIMEOUT":
    case "ERR_UPDATE_INTERRUPTED": return "后台下载已停止，点击继续下载";
    case "ERR_UPDATE_NETWORK": return "网络中断，已保留下载进度，点击继续下载";
    case "ERR_UPDATE_HTTP": return "更新服务器暂时无法下载，请重试";
    default: return "下载未完成，请重试";
  }
}

/** Human-readable copy for a verification refusal (never leaks raw internals). */
export function describeUpdateRefusal(reason: string | undefined): string {
  switch (reason) {
    case "signature":
      return "更新包签名校验失败，已拒绝安装（可能被篡改或来自非官方渠道）";
    case "expired":
      return "更新信息已过期，请稍后再试";
    case "not-yet-valid":
      return "设备时间异常，更新信息尚未生效";
    case "not-newer":
      return "当前已是最新版本";
    case "malformed":
      return "更新信息格式无效，已拒绝";
    default:
      return "更新校验失败";
  }
}

/**
 * Decide what to offer for a verified manifest.
 *
 * `verifyApkUpdate` has already enforced the signature, the time window and
 * "strictly newer"; this maps that outcome plus the build info into UI state and
 * is where the "already newest" copy is produced (rather than treating an older
 * feed as an error the user must see as a failure).
 */
export function decideUpdate(
  verification: { ok: boolean; reason?: string },
  manifest: Pick<SignedApkUpdateManifest, "versionCode" | "versionName" | "notes"> | null,
  build: AppBuildInfo,
): UpdateStatus {
  if (verification.ok && manifest !== null) {
    return {
      kind: "available",
      versionCode: manifest.versionCode,
      versionName: manifest.versionName,
      notes: manifest.notes,
    };
  }
  if (verification.reason === "not-newer") {
    return { kind: "up-to-date", versionName: build.versionName };
  }
  if (verification.ok && manifest === null) {
    return { kind: "failed", message: "更新信息为空" };
  }
  return { kind: "failed", message: describeUpdateRefusal(verification.reason) };
}

/**
 * File name derived from the manifest path, for the cache file.
 *
 * The path is `/v1/updates/apk/<flat-name>`; we take only the last segment and
 * re-validate it, so a manifest that somehow carries a separator (it cannot pass
 * verification, but defence in depth) cannot choose a path for the native writer.
 */
export function artifactFileName(fileUrl: string): string {
  const prefix = "/v1/updates/apk/";
  // Refuse an unexpected shape outright instead of taking "the last segment":
  // silently reinterpreting `/a/b.apk` as `b.apk` would mean the app and the
  // gateway disagree about which file was named.
  if (!fileUrl.startsWith(prefix)) throw new Error("更新包路径无效");
  const segment = fileUrl.slice(prefix.length);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(segment)) {
    throw new Error("更新包文件名无效");
  }
  return segment;
}

/** Absolute URL for the artifact, resolved against the pinned gateway origin. */
export function artifactUrl(gatewayWssUrl: string, fileUrl: string): string {
  // Reuse the gateway's own host/pin: the app has no other pinned origin, so the
  // APK must come from the same place the manifest did.
  const origin = gatewayHttpsOrigin(gatewayWssUrl);
  return origin + fileUrl;
}

/** wss://host:port → https://host:port (mirrors the protocol package helper). */
export function gatewayHttpsOrigin(gatewayWssUrl: string): string {
  const match = /^wss:\/\/([^/?#]+)/i.exec(gatewayWssUrl.trim());
  if (!match) throw new Error("网关地址无效");
  return "https://" + match[1];
}

/** One-line status copy for the settings row. */
export function describeUpdateStatus(status: UpdateStatus): string {
  switch (status.kind) {
    case "idle":
      return "检查是否有新版本";
    case "checking":
      return "正在检查…";
    case "up-to-date":
      return `已是最新版本（${status.versionName}）`;
    case "available":
      return `发现新版本 ${status.versionName}`;
    case "downloading":
      return status.totalBytes > 0
        ? `正在下载 · ${Math.floor(updateProgress(status) * 100)}%`
        : "正在准备下载…";
    case "verifying":
      return "下载完成，正在校验安装包…";
    case "ready-to-install":
      return status.installing ? "正在打开系统安装器…"
        : status.message ?? `已下载${status.versionName ? ` ${status.versionName}` : "安装包"}，可随时点击安装`;
    case "failed":
      return status.message;
    default:
      return "";
  }
}

/** Label and action remain available after the system installer is dismissed. */
export function updateActionLabel(status: UpdateStatus): string | null {
  if (updateBusy(status)) return null;
  switch (status.kind) {
    case "available": return "下载并安装";
    case "ready-to-install": return "立即安装";
    case "failed": return status.retry === "download" ? "继续下载" : "重试";
    default: return "检查更新";
  }
}

export function updateBusy(status: UpdateStatus): boolean {
  return status.kind === "checking" || status.kind === "downloading" || status.kind === "verifying"
    || (status.kind === "ready-to-install" && status.installing === true);
}

export function updateActionKind(status: UpdateStatus): "check" | "download" | "install" | "none" {
  if (updateBusy(status)) return "none";
  if (status.kind === "ready-to-install") return "install";
  return status.kind === "available" || (status.kind === "failed" && status.retry === "download") ? "download" : "check";
}

/** Clamped for layout and accessibility even if a native event is malformed. */
export function updateProgress(status: { receivedBytes?: number; totalBytes: number }): number {
  if (!Number.isFinite(status.totalBytes) || status.totalBytes <= 0) return 0;
  const received = status.receivedBytes ?? 0;
  return Number.isFinite(received) ? Math.max(0, Math.min(1, received / status.totalBytes)) : 0;
}

export function formatUpdateBytes(bytes: number): string {
  const safe = Number.isFinite(bytes) ? Math.max(0, bytes) : 0;
  return safe >= 1024 * 1024 ? `${(safe / 1024 / 1024).toFixed(1)} MB` : `${(safe / 1024).toFixed(0)} KB`;
}

/**
 * A downloaded APK must match the manifest it came from. The native layer already
 * enforces this; re-checking the returned facts here means a native regression (or
 * a swapped file) cannot silently reach the installer.
 */
export function downloadMatchesManifest(
  download: Pick<DownloadedApk, "sha256" | "sizeBytes">,
  manifest: Pick<SignedApkUpdateManifest, "sha256" | "sizeBytes">,
): boolean {
  return download.sha256 === manifest.sha256 && download.sizeBytes === manifest.sizeBytes;
}
