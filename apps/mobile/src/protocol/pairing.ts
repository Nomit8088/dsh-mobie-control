/**
 * P1 LAN pairing for the App client: QR/manual target parsing, the pinned HTTPS
 * `POST /mobile/v1/pair/claim` call and binding-certificate verification.
 *
 * References: docs/shared/protocol.md §2.1 (pinned TLS only), §3.2.1 (QR payload),
 * §3.2.2 (claim request/response), §3.2.3 (idempotent retries), §3.3.4 (signing
 * contexts), §14.1 (field ordering / display-form pair code) and §14.2 (no
 * manual short-code pairing: hostId + TLS fingerprint are mandatory because
 * claim needs both).
 *
 * The claim proof is signed through `DeviceCrypto.signText` (native Ed25519 on
 * Android) — no WebCrypto dependency, no private key in JS.
 */
import {
  PAIRING_URI_PREFIX,
  PROTOCOL_VERSION,
  normalizePairCode,
  pairClaimContext,
  parsePairingUri,
  type PairingPayload,
  type WireError,
} from "@dsh-mobile/protocol";
import type { DeviceCrypto } from "../contracts/crypto.ts";
import type { HostBinding } from "../contracts/host.ts";
import { TlsPinMismatchError, TransportError, type PinnedTransport, type PinnedHttpResponse } from "../contracts/transport.ts";
import type { PairingApi, PairingOutcome, PairingTarget } from "../contracts/client.ts";
import { PairingError } from "./errors.ts";
import { formatHostFingerprint, isPublicKeyB64url, verifyBindingCertificate } from "./certificate.ts";
import { normalizeGatewayWssUrl } from "./gateway-auth.ts";

/** QR path: everything is present in the QR and validated strictly. */
export interface PairingQrInput {
  uri: string;
  transport: PinnedTransport;
  crypto: DeviceCrypto;
  platform: string;
  appVersion: string;
  logger?: (line: string) => void;
}

export interface ManualPairingInput {
  wsUrl: string;
  pairCode: string;
  hostId?: string;
  hostPubKey?: string;
  tlsFp?: string;
  hostName?: string;
}

/**
 * Manual-fill target. Structurally a `PairingTarget` ({uri}); the extra fields
 * are a convenience for the UI and are also encoded into the URI.
 *
 * Deviation from the frozen C2 UX text: claim cannot be performed without a
 * pinned TLS fingerprint and the hostId (both are inputs of the claim proof /
 * pin), so `manualPairingTarget` accepts them here and `claim` rejects a
 * target that cannot prove the host identity.
 */
export interface ManualPairingTarget extends PairingTarget {
  wsUrl?: string;
  pairCode?: string;
  hostId?: string;
  hostPubKey?: string;
  tlsFp?: string;
}

/** Parsed+validated claim inputs (QR or manual). */
export interface ResolvedPairingTarget {
  source: "qr" | "manual";
  /** wss://<host>:<port>/mobile/v1 (as announced by the bridge). */
  wsUrl: string;
  /** Display form XXXX-XXXX (signing input per §14.1). */
  code: string;
  hostId?: string;
  hostName?: string;
  hostPubKey?: string;
  tlsFp?: string;
  expiresAt?: number;
  /** Optional P3 Gateway WSS URL from QR `gu` (not the pairing wsUrl). */
  gatewayUrl?: string;
  /** Optional P3 Gateway SPKI pin from QR `gp`. */
  gatewayPin?: string;
}

interface ClaimHostJson {
  hostId?: unknown;
  name?: unknown;
  platform?: unknown;
  dshVersion?: unknown;
  bridgeVersion?: unknown;
}

interface ClaimBindingJson {
  bindingId?: unknown;
  role?: unknown;
  authEpoch?: unknown;
}

interface ClaimResponseJson {
  host?: ClaimHostJson;
  binding?: ClaimBindingJson;
  certificate?: unknown;
  endpoints?: { wss?: unknown };
  duplicate?: unknown;
  error?: WireError;
}

const HOST_ID_PATTERN = /^h_[0-9a-f]{32}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

/** Validate + normalize the announced socket URL (§2.1: product path forbids plaintext ws://). */
export function validatePairingWsUrl(wsUrl: string): string {
  let url: URL;
  try {
    url = new URL(wsUrl);
  } catch {
    throw new PairingError("pairing/ws-url-invalid", "配对地址不是合法 URL");
  }
  if (url.protocol !== "wss:") {
    throw new PairingError("pairing/insecure-transport", "配对地址必须是 wss://（禁止明文 ws://）");
  }
  if (url.pathname !== "/mobile/v1") {
    throw new PairingError("pairing/ws-url-invalid", "配对地址路径必须是 /mobile/v1");
  }
  if (url.username !== "" || url.password !== "") {
    throw new PairingError("pairing/ws-url-invalid", "配对地址不能包含用户名或密码");
  }
  if (url.search !== "" || url.hash !== "") {
    throw new PairingError("pairing/ws-url-invalid", "配对地址不能包含查询参数或锚点");
  }
  return url.toString();
}

/** Derive the pinned HTTPS claim URL from the WSS URL (§3.2.2: wss -> https, /mobile/v1 -> /mobile/v1/pair/claim). */
export function claimUrlFor(wsUrl: string): string {
  validatePairingWsUrl(wsUrl);
  const url = new URL(wsUrl);
  url.protocol = "https:";
  url.pathname = "/mobile/v1/pair/claim";
  return url.toString();
}

function normalizeDisplayCode(input: string): string {
  const compact = normalizePairCode(input);
  if (compact === null) throw new PairingError("pairing/code-malformed", "配对码格式无效（应为 XXXX-XXXX）");
  return compact.slice(0, 4) + "-" + compact.slice(4);
}

function validateHostId(hostId: string): string {
  if (!HOST_ID_PATTERN.test(hostId)) throw new PairingError("pairing/host-id-invalid", "hostId 格式无效");
  return hostId;
}

/**
 * Parse the strict QR form (`dshmobile://pair/v1?` with all §3.2.1 fields) and
 * perform the local, network-free validations.
 */
export function resolvePairingUri(uri: string): ResolvedPairingTarget {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    throw new PairingError("pairing/uri-invalid", "配对 URI 不是合法 URL");
  }
  if (url.protocol !== "dshmobile:" || url.host !== "pair" || url.pathname !== "/v1") {
    throw new PairingError("pairing/uri-invalid", "配对 URI 必须是 dshmobile://pair/v1");
  }
  if (url.searchParams.get("manual") === "1") return resolveManualUri(url);
  let payload: PairingPayload;
  try {
    payload = parsePairingUri(uri);
  } catch (error) {
    throw new PairingError("pairing/uri-invalid", error instanceof Error ? error.message : "配对 URI 字段不完整");
  }
  const wsUrl = validatePairingWsUrl(payload.u);
  if (payload.exp <= Date.now()) throw new PairingError("pairing/code-expired", "配对码已过期，请在电脑端重新生成");
  if (!isPublicKeyB64url(payload.hk)) throw new PairingError("pairing/host-key-invalid", "主机公钥格式无效");
  if (!isPublicKeyB64url(payload.fp)) throw new PairingError("pairing/tls-fingerprint-invalid", "TLS 指纹格式无效");
  const gateway = resolveGatewayFields(payload.gu, payload.gp);
  return {
    source: "qr",
    wsUrl,
    code: normalizeDisplayCode(payload.c),
    hostId: validateHostId(payload.h),
    ...(isNonEmptyString(payload.hn) ? { hostName: payload.hn } : {}),
    hostPubKey: payload.hk,
    tlsFp: payload.fp,
    expiresAt: payload.exp,
    ...gateway,
  };
}

function resolveGatewayFields(gu: string | undefined, gp: string | undefined): { gatewayUrl?: string; gatewayPin?: string } {
  if (!isNonEmptyString(gu) || !isNonEmptyString(gp)) return {};
  if (!isPublicKeyB64url(gp)) return {};
  try {
    return { gatewayUrl: normalizeGatewayWssUrl(gu), gatewayPin: gp };
  } catch {
    return {};
  }
}

function resolveManualUri(url: URL): ResolvedPairingTarget {
  const params = url.searchParams;
  const version = params.get("v");
  if (version !== PROTOCOL_VERSION) throw new PairingError("pairing/version-unsupported", "配对 URI 协议版本不受支持");
  const wsUrlRaw = params.get("u");
  const codeRaw = params.get("c");
  if (wsUrlRaw === null || wsUrlRaw.length === 0) throw new PairingError("pairing/uri-invalid", "手填配对缺少 wsUrl");
  if (codeRaw === null || codeRaw.length === 0) throw new PairingError("pairing/uri-invalid", "手填配对缺少配对码");
  const wsUrl = validatePairingWsUrl(wsUrlRaw);
  const hostIdRaw = params.get("h");
  const hostPubKeyRaw = params.get("hk");
  const tlsFpRaw = params.get("fp");
  const hostNameRaw = params.get("hn");
  if (hostPubKeyRaw !== null && hostPubKeyRaw.length > 0 && !isPublicKeyB64url(hostPubKeyRaw)) {
    throw new PairingError("pairing/host-key-invalid", "主机公钥格式无效");
  }
  if (tlsFpRaw !== null && tlsFpRaw.length > 0 && !isPublicKeyB64url(tlsFpRaw)) {
    throw new PairingError("pairing/tls-fingerprint-invalid", "TLS 指纹格式无效");
  }
  return {
    source: "manual",
    wsUrl,
    code: normalizeDisplayCode(codeRaw),
    ...(hostIdRaw !== null && hostIdRaw.length > 0 ? { hostId: validateHostId(hostIdRaw) } : {}),
    ...(hostNameRaw !== null && hostNameRaw.length > 0 ? { hostName: hostNameRaw } : {}),
    ...(hostPubKeyRaw !== null && hostPubKeyRaw.length > 0 ? { hostPubKey: hostPubKeyRaw } : {}),
    ...(tlsFpRaw !== null && tlsFpRaw.length > 0 ? { tlsFp: tlsFpRaw } : {}),
  };
}

/**
 * Build a manual-fill target. The returned object is a `PairingTarget` (only
 * `uri` is required by the contract) whose URI carries wsUrl/code and the
 * optional hostId/hostPubKey/tlsFp so that the UI can hand it to `claim`.
 */
export function manualPairingTarget(input: ManualPairingInput): ManualPairingTarget {
  if (input.pairCode.trim().length === 0) throw new PairingError("pairing/code-malformed", "请输入配对码");
  if (input.tlsFp === undefined || input.tlsFp.length === 0) {
    throw new PairingError(
      "pairing/tls-fingerprint-required",
      "手填配对必须提供 TLS 指纹 fp（与扫码等价的信任锚）；请从电脑端复制完整配对信息",
    );
  }
  if (!isPublicKeyB64url(input.tlsFp)) throw new PairingError("pairing/tls-fingerprint-invalid", "TLS 指纹格式无效");
  const wsUrl = validatePairingWsUrl(input.wsUrl);
  const code = normalizeDisplayCode(input.pairCode);
  const params = new URLSearchParams();
  params.set("v", PROTOCOL_VERSION);
  params.set("manual", "1");
  params.set("u", wsUrl);
  params.set("c", code);
  if (input.hostId !== undefined) params.set("h", validateHostId(input.hostId));
  if (input.hostName !== undefined) params.set("hn", input.hostName);
  if (input.hostPubKey !== undefined) {
    if (!isPublicKeyB64url(input.hostPubKey)) throw new PairingError("pairing/host-key-invalid", "主机公钥格式无效");
    params.set("hk", input.hostPubKey);
  }
  params.set("fp", input.tlsFp);
  return {
    uri: PAIRING_URI_PREFIX + params.toString(),
    wsUrl,
    pairCode: code,
    ...(input.hostId === undefined ? {} : { hostId: input.hostId }),
    ...(input.hostPubKey === undefined ? {} : { hostPubKey: input.hostPubKey }),
    tlsFp: input.tlsFp,
  };
}

function userMessageFor(wire: WireError): string {
  switch (wire.code) {
    case "auth/pairing-code-invalid":
      return "配对码无效、已过期或已被使用";
    case "auth/pairing-code-used":
      return "该配对码已被其他设备使用，请在电脑端重新生成";
    case "auth/pairing-rate-limited":
      return "配对尝试过于频繁，请稍后重试";
    case "protocol/version-unsupported":
      return "电脑端协议版本与 App 不兼容";
    case "transport/frame-too-large":
      return "配对请求过大";
    default:
      return wire.message;
  }
}

function mapHttpError(status: number, json: unknown): PairingError {
  if (isRecord(json)) {
    const error = json.error;
    if (isRecord(error) && typeof error.code === "string") {
      const wire: WireError = {
        code: error.code,
        message: typeof error.message === "string" ? error.message : error.code,
        retryable: error.retryable === true,
        ...(isRecord(error.details) ? { details: error.details as Record<string, unknown> } : {}),
        ...(typeof error.traceId === "string" ? { traceId: error.traceId } : {}),
      };
      return new PairingError(wire.code, userMessageFor(wire), {
        retryable: wire.retryable,
        wire,
        httpStatus: status,
      });
    }
  }
  if (status === 404) {
    return new PairingError("pairing/not-found", "电脑端没有配对接口（bridge 未启动或地址错误）", { httpStatus: status });
  }
  if (status === 429) {
    return new PairingError("auth/pairing-rate-limited", "配对尝试过于频繁，请稍后重试", { retryable: true, httpStatus: status });
  }
  if (status >= 500) {
    return new PairingError("pairing/unavailable", "电脑端暂时不可用，请稍后重试", { retryable: true, httpStatus: status });
  }
  return new PairingError("pairing/bad-response", "配对响应无效（HTTP " + status + "）", { httpStatus: status });
}

function mapTransportFailure(error: unknown): PairingError {
  if (error instanceof TlsPinMismatchError) {
    return new PairingError("auth/tls-pin-mismatch", "TLS 证书指纹不匹配：可能连接到了错误的电脑或被劫持", {
      retryable: false,
    });
  }
  if (error instanceof TransportError) {
    return new PairingError("pairing/network", "无法连接电脑：" + error.message, { retryable: error.retryable });
  }
  if (error instanceof PairingError) return error;
  return new PairingError("pairing/network", "无法连接电脑：" + (error instanceof Error ? error.message : String(error)), {
    retryable: true,
  });
}

interface HostIdentity {
  deviceId: string;
  publicKeyB64url: string;
}

function parseClaimResponse(json: unknown, resolved: ResolvedPairingTarget): {
  response: ClaimResponseJson;
  host: { hostId: string; name: string; platform: string; dshVersion?: string; bridgeVersion?: string };
  binding: { bindingId: string; role: "operator"; authEpoch: number };
  certificate: import("@dsh-mobile/protocol").SignedBindingCertificate;
} {
  if (!isRecord(json)) throw new PairingError("pairing/bad-response", "配对响应不是 JSON 对象");
  const response = json as ClaimResponseJson;
  if (response.error !== undefined) throw mapHttpError(200, json);
  const host = response.host;
  const binding = response.binding;
  if (!isRecord(host) || !isRecord(binding)) throw new PairingError("pairing/bad-response", "配对响应缺少 host/binding");
  if (!isNonEmptyString(host.hostId) || !isNonEmptyString(host.name)) throw new PairingError("pairing/bad-response", "配对响应 host 字段无效");
  if (!isNonEmptyString(host.platform)) throw new PairingError("pairing/bad-response", "配对响应 host.platform 无效");
  if (resolved.hostId !== undefined && host.hostId !== resolved.hostId) {
    throw new PairingError("pairing/host-id-mismatch", "配对响应 hostId 与二维码不一致（可能连接到了错误的电脑）");
  }
  if (!isNonEmptyString(binding.bindingId) || binding.role !== "operator" || !isSafeInteger(binding.authEpoch) || binding.authEpoch <= 0) {
    throw new PairingError("pairing/bad-response", "配对响应 binding 字段无效");
  }
  const certificate = response.certificate;
  if (!isRecord(certificate)) throw new PairingError("pairing/bad-response", "配对响应缺少绑定证书");
  if (response.endpoints !== undefined) {
    if (!isRecord(response.endpoints)) throw new PairingError("pairing/bad-response", "配对响应 endpoints 无效");
    const announced = response.endpoints.wss;
    if (announced !== undefined && announced !== resolved.wsUrl) {
      throw new PairingError("pairing/endpoint-mismatch", "电脑端声明的连接地址与配对地址不一致");
    }
  }
  return {
    response,
    host: {
      hostId: host.hostId,
      name: host.name,
      platform: host.platform,
      ...(isNonEmptyString(host.dshVersion) ? { dshVersion: host.dshVersion } : {}),
      ...(isNonEmptyString(host.bridgeVersion) ? { bridgeVersion: host.bridgeVersion } : {}),
    },
    binding: { bindingId: binding.bindingId, role: "operator", authEpoch: binding.authEpoch },
    certificate: certificate as unknown as import("@dsh-mobile/protocol").SignedBindingCertificate,
  };
}

async function claimResolved(
  resolved: ResolvedPairingTarget,
  options: { transport: PinnedTransport; crypto: DeviceCrypto; platform: string; appVersion: string; logger?: (line: string) => void },
): Promise<PairingOutcome> {
  const hostId = resolved.hostId;
  if (hostId === undefined) {
    throw new PairingError("pairing/host-id-required", "手填配对需要 hostId（与扫码等价的完整配对信息）");
  }
  const tlsFp = resolved.tlsFp;
  if (tlsFp === undefined) {
    throw new PairingError("pairing/tls-fingerprint-required", "配对需要 TLS 指纹 fp，禁止无固定证书的连接");
  }
  let identity: HostIdentity;
  try {
    const device = await options.crypto.ensureIdentity();
    identity = { deviceId: device.deviceId, publicKeyB64url: device.publicKeyB64url };
  } catch (error) {
    throw new PairingError("pairing/device-identity", "无法读取设备密钥：" + (error instanceof Error ? error.message : String(error)));
  }
  if (!isNonEmptyString(identity.deviceId) || !isPublicKeyB64url(identity.publicKeyB64url)) {
    throw new PairingError("pairing/device-identity", "设备身份无效");
  }
  const claimProof = await options.crypto.signText(pairClaimContext(resolved.code, hostId, identity.deviceId));
  const claimUrl = claimUrlFor(resolved.wsUrl);
  const body = JSON.stringify({
    v: PROTOCOL_VERSION,
    code: resolved.code,
    device: {
      deviceId: identity.deviceId,
      pubKey: identity.publicKeyB64url,
      platform: options.platform,
      appVersion: options.appVersion,
    },
    claimProof: { alg: "Ed25519", sig: claimProof },
  });
  let response: PinnedHttpResponse;
  try {
    response = await options.transport.request(claimUrl, tlsFp, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body,
    });
  } catch (error) {
    throw mapTransportFailure(error);
  }
  if (response.status !== 200) {
    throw mapHttpError(response.status, response.json);
  }
  const parsed = parseClaimResponse(response.json, resolved);

  // Trust anchor: QR host key when present; otherwise TOFU guaranteed by the
  // pinned TLS certificate (the pin is the transport root of trust).
  const anchor = resolved.hostPubKey ?? parsed.certificate.hostPubKey;
  if (!isNonEmptyString(anchor) || !isPublicKeyB64url(anchor)) {
    throw new PairingError("pairing/host-key-invalid", "绑定证书中的主机公钥无效");
  }
  if (resolved.hostPubKey === undefined) {
    options.logger?.("pairing: manual target has no hostPubKey; trusting pinned TLS certificate (TOFU)");
  }
  const verification = await verifyBindingCertificate(options.crypto, anchor, parsed.certificate, {
    hostId,
    deviceId: identity.deviceId,
    devicePubKey: identity.publicKeyB64url,
    tlsFp,
  });
  if (!verification.ok) {
    throw new PairingError(
      "pairing/certificate-invalid",
      "绑定证书校验失败（" + (verification.reason ?? "unknown") + "），请重新生成配对码",
    );
  }
  const certificate = parsed.certificate;
  const inconsistent = (): never => {
    throw new PairingError("pairing/certificate-invalid", "绑定证书与配对环境不一致，请重新生成配对码");
  };
  if (certificate.bindingId !== parsed.binding.bindingId) inconsistent();
  if (certificate.authEpoch !== parsed.binding.authEpoch) inconsistent();
  if (certificate.role !== parsed.binding.role) inconsistent();
  if (certificate.hostId !== parsed.host.hostId) inconsistent();
  if (parsed.host.name.length > 0 && certificate.hostName !== parsed.host.name) inconsistent();
  if (certificate.deviceId !== identity.deviceId) inconsistent();
  if (certificate.devicePubKey !== identity.publicKeyB64url) inconsistent();
  if (certificate.tlsFp !== tlsFp) inconsistent();

  const now = Date.now();
  const host: HostBinding = {
    hostId: parsed.host.hostId,
    hostName: parsed.host.name.length > 0 ? parsed.host.name : (resolved.hostName ?? "DSH Host"),
    platform: parsed.host.platform,
    ...(parsed.host.dshVersion === undefined ? {} : { dshVersion: parsed.host.dshVersion }),
    ...(parsed.host.bridgeVersion === undefined ? {} : { bridgeVersion: parsed.host.bridgeVersion }),
    wsUrl: resolved.wsUrl,
    tlsFp,
    hostPubKey: anchor,
    bindingId: parsed.binding.bindingId,
    role: "operator",
    authEpoch: parsed.binding.authEpoch,
    certificate,
    addedAt: now,
    lastSeenAt: now,
    lastUsedAt: now,
    ...(resolved.gatewayUrl === undefined ? {} : { gatewayUrl: resolved.gatewayUrl }),
    ...(resolved.gatewayPin === undefined ? {} : { gatewayPin: resolved.gatewayPin }),
  };
  return {
    host,
    ...(response.tls === undefined ? {} : { tls: response.tls }),
    ...(parsed.response.duplicate === true ? { duplicate: true } : {}),
    hostFingerprint: formatHostFingerprint(anchor),
  };
}

/**
 * Run the pairing claim over a pinned transport (docs/shared/protocol.md §3.2).
 * The App-facing entry point used by `bootstrap.ts`.
 */
export async function pairWithQr(input: PairingQrInput): Promise<PairingOutcome> {
  return claimResolved(resolvePairingUri(input.uri), {
    transport: input.transport,
    crypto: input.crypto,
    platform: input.platform,
    appVersion: input.appVersion,
    ...(input.logger === undefined ? {} : { logger: input.logger }),
  });
}

/** e2e alias: claim a pairing URI produced by the bridge admin API. */
export function pairOverTransport(input: {
  pairingUri: string;
  transport: PinnedTransport;
  crypto: DeviceCrypto;
  platform: string;
  appVersion: string;
  logger?: (line: string) => void;
}): Promise<PairingOutcome> {
  return pairWithQr({
    uri: input.pairingUri,
    transport: input.transport,
    crypto: input.crypto,
    platform: input.platform,
    appVersion: input.appVersion,
    ...(input.logger === undefined ? {} : { logger: input.logger }),
  });
}

/** Transport/crypto/platform dependencies bound once by bootstrap.ts. */
export interface PairingDependencies {
  transport: PinnedTransport;
  crypto: DeviceCrypto;
  platform: string;
  appVersion: string;
}

/**
 * PairingApi implementation (contracts/client.ts). `parse` is the strict QR
 * parser; manual targets are built with `manualTarget` and passed to `claim`.
 *
 * The contract's `claim(target)` is single-argument: pass the platform
 * transport/crypto here (bootstrap) so UI screens never touch native modules.
 * Without dependencies `claim` rejects with `pairing/not-configured`.
 */
export function createPairingApi(dependencies?: PairingDependencies): PairingApi {
  return {
    parse(uri: string): PairingPayload {
      const resolved = resolvePairingUri(uri);
      if (resolved.source !== "qr") {
        throw new PairingError("pairing/uri-invalid", "手填配对目标不是完整二维码载荷");
      }
      return parsePairingUri(uri);
    },
    manualTarget(input: { wsUrl: string; pairCode: string; hostId?: string; hostPubKey?: string; tlsFp?: string }): PairingTarget {
      return manualPairingTarget(input);
    },
    claim(target: PairingTarget): Promise<PairingOutcome> {
      if (dependencies === undefined) {
        return Promise.reject(
          new PairingError(
            "pairing/not-configured",
            "配对 API 未绑定 transport/crypto；请先 createPairingApi({transport,crypto,platform,appVersion})",
          ),
        );
      }
      return pairWithQr({
        uri: target.uri,
        transport: dependencies.transport,
        crypto: dependencies.crypto,
        platform: dependencies.platform,
        appVersion: dependencies.appVersion,
      });
    },
  };
}
