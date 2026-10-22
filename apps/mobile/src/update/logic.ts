/**
 * Pure update decision logic (docs/protocol.md §15).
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
  | { kind: "downloading"; receivedBytes?: number; totalBytes: number }
  | { kind: "ready-to-install"; versionName: string }
  | { kind: "failed"; message: string };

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
        ? `正在下载更新包…（${(status.totalBytes / 1024 / 1024).toFixed(0)} MB）`
        : "正在下载更新包…";
    case "ready-to-install":
      return `已下载 ${status.versionName}，请在系统弹窗中确认安装`;
    case "failed":
      return status.message;
    default:
      return "";
  }
}

/** Label for the row's action button, or null when no action is possible. */
export function updateActionLabel(status: UpdateStatus): string | null {
  switch (status.kind) {
    case "available":
      return "下载并安装";
    case "checking":
    case "downloading":
      return null;
    case "failed":
    case "up-to-date":
    case "idle":
    case "ready-to-install":
      return "检查更新";
    default:
      return null;
  }
}

/** True while a check/download is in flight (button disabled). */
export function updateBusy(status: UpdateStatus): boolean {
  return status.kind === "checking" || status.kind === "downloading";
}

/** What the action button should do, if anything. */
export function updateActionKind(status: UpdateStatus): "check" | "install" | "none" {
  if (updateBusy(status) || status.kind === "ready-to-install") return "none";
  return status.kind === "available" ? "install" : "check";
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
