/**
 * P3 Gateway HTTP auth: challenge → signed session → host presence.
 *
 * Session tokens are returned to the caller and must not be persisted or
 * logged. TLS is pinned with the Gateway SPKI the same way LAN pairing is.
 */
import { gatewayAuthContext } from "@dsh-mobile/protocol";
import type { DeviceCrypto } from "../contracts/crypto.ts";
import { TlsPinMismatchError, TransportError, type PinnedHttpResponse, type PinnedRequestOptions, type PinnedTransport } from "../contracts/transport.ts";
import { ClientProtocolError } from "./errors.ts";

export interface GatewaySession {
  sessionToken: string;
  expiresAt: number;
  gatewayId: string;
}

export interface GatewayHostItem {
  hostId: string;
  name?: string;
  online: boolean;
  lastSeenAt?: number;
  bindingId?: string;
  authEpoch?: number;
}

export interface GatewayAuthDeps {
  transport: PinnedTransport;
  crypto: DeviceCrypto;
  platform: string;
  appName?: string;
  request?: (url: string, expectedSpkiB64: string, options?: PinnedRequestOptions) => Promise<PinnedHttpResponse>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Canonical `wss://host:port` (no path/query). Gateway URL is never a pairing `/mobile/v1` URL. */
export function normalizeGatewayWssUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ClientProtocolError("gateway/url-invalid", "网关地址不是合法 URL", { retryable: false });
  }
  if (url.protocol !== "wss:") {
    throw new ClientProtocolError("gateway/insecure-transport", "网关地址必须是 wss://", { retryable: false });
  }
  if (url.username !== "" || url.password !== "") {
    throw new ClientProtocolError("gateway/url-invalid", "网关地址不能包含用户名或密码", { retryable: false });
  }
  return url.protocol + "//" + url.host;
}

/** Convert a Gateway WSS URL to the pinned HTTPS origin (`wss://` → `https://`). */
export function gatewayHttpsOrigin(gatewayWssUrl: string): string {
  const normalized = normalizeGatewayWssUrl(gatewayWssUrl);
  const url = new URL(normalized);
  url.protocol = "https:";
  return url.origin;
}

function requestOf(deps: GatewayAuthDeps) {
  return deps.request ?? ((url: string, pin: string, options?: PinnedRequestOptions) => deps.transport.request(url, pin, options));
}

function mapGatewayFailure(error: unknown): ClientProtocolError {
  if (error instanceof ClientProtocolError) return error;
  if (error instanceof TlsPinMismatchError) {
    return new ClientProtocolError("auth/tls-pin-mismatch", "网关 TLS 证书指纹不匹配", { retryable: false });
  }
  if (error instanceof TransportError) {
    return new ClientProtocolError("transport/error", "无法连接网关：" + error.message, { retryable: error.retryable });
  }
  return new ClientProtocolError("transport/error", "无法连接网关：" + errorText(error), { retryable: true });
}

function parseJsonObject(response: PinnedHttpResponse, label: string): Record<string, unknown> {
  if (isRecord(response.json)) return response.json;
  throw new ClientProtocolError("gateway/bad-response", label + " 响应不是 JSON 对象", { retryable: true });
}

export async function issueGatewaySession(deps: GatewayAuthDeps, gatewayUrl: string, gatewayPin: string): Promise<GatewaySession> {
  const origin = gatewayHttpsOrigin(gatewayUrl);
  const request = requestOf(deps);
  let identity;
  try {
    identity = await deps.crypto.ensureIdentity();
  } catch (error) {
    throw new ClientProtocolError("auth/device-key-unavailable", "无法读取设备密钥：" + errorText(error), { retryable: false });
  }
  if (!isNonEmptyString(identity.deviceId) || !isNonEmptyString(identity.publicKeyB64url)) {
    throw new ClientProtocolError("auth/device-key-unavailable", "设备身份无效", { retryable: false });
  }

  let challengeRes: PinnedHttpResponse;
  try {
    challengeRes = await request(origin + "/v1/auth/challenge?deviceId=" + encodeURIComponent(identity.deviceId), gatewayPin, {
      method: "GET",
      headers: { accept: "application/json" },
    });
  } catch (error) {
    throw mapGatewayFailure(error);
  }
  if (challengeRes.status !== 200) {
    throw new ClientProtocolError("gateway/auth-failed", "网关 challenge 失败（HTTP " + String(challengeRes.status) + "）", {
      retryable: challengeRes.status >= 500 || challengeRes.status === 429,
    });
  }
  const challenge = parseJsonObject(challengeRes, "challenge");
  if (!isNonEmptyString(challenge.nonce) || !isNonEmptyString(challenge.gatewayId)) {
    throw new ClientProtocolError("gateway/bad-response", "网关 challenge 缺少 nonce/gatewayId", { retryable: true });
  }
  const sig = await deps.crypto.signText(gatewayAuthContext(challenge.nonce, identity.deviceId, challenge.gatewayId));
  let sessionRes: PinnedHttpResponse;
  try {
    sessionRes = await request(origin + "/v1/auth/session", gatewayPin, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        deviceId: identity.deviceId,
        nonce: challenge.nonce,
        sig,
        devicePubKey: identity.publicKeyB64url,
        name: deps.appName ?? "dsh-mobile",
        platform: deps.platform,
      }),
    });
  } catch (error) {
    throw mapGatewayFailure(error);
  }
  if (sessionRes.status !== 200) {
    throw new ClientProtocolError("gateway/auth-failed", "网关会话签发失败（HTTP " + String(sessionRes.status) + "）", {
      retryable: sessionRes.status >= 500 || sessionRes.status === 429,
    });
  }
  const session = parseJsonObject(sessionRes, "session");
  if (!isNonEmptyString(session.sessionToken) || !isSafeInteger(session.expiresAt) || !isNonEmptyString(session.gatewayId)) {
    throw new ClientProtocolError("gateway/bad-response", "网关会话响应缺少 sessionToken/expiresAt/gatewayId", { retryable: true });
  }
  return { sessionToken: session.sessionToken, expiresAt: session.expiresAt, gatewayId: session.gatewayId };
}

export async function listGatewayHosts(
  deps: GatewayAuthDeps,
  gatewayUrl: string,
  gatewayPin: string,
  sessionToken: string,
): Promise<GatewayHostItem[]> {
  const origin = gatewayHttpsOrigin(gatewayUrl);
  const request = requestOf(deps);
  let response: PinnedHttpResponse;
  try {
    response = await request(origin + "/v1/hosts", gatewayPin, {
      method: "GET",
      headers: { accept: "application/json", authorization: "Bearer " + sessionToken },
    });
  } catch (error) {
    throw mapGatewayFailure(error);
  }
  if (response.status === 401) {
    throw new ClientProtocolError("gateway/unauthorized", "网关会话已失效", { retryable: true });
  }
  if (response.status !== 200) {
    throw new ClientProtocolError("gateway/bad-response", "网关主机列表失败（HTTP " + String(response.status) + "）", {
      retryable: response.status >= 500 || response.status === 429,
    });
  }
  const body = parseJsonObject(response, "hosts");
  const items = body.items;
  if (!Array.isArray(items)) return [];
  const hosts: GatewayHostItem[] = [];
  for (const item of items) {
    if (!isRecord(item) || !isNonEmptyString(item.hostId)) continue;
    hosts.push({
      hostId: item.hostId,
      online: item.online === true,
      ...(isNonEmptyString(item.name) ? { name: item.name } : {}),
      ...(isSafeInteger(item.lastSeenAt) ? { lastSeenAt: item.lastSeenAt } : {}),
      ...(isNonEmptyString(item.bindingId) ? { bindingId: item.bindingId } : {}),
      ...(isSafeInteger(item.authEpoch) ? { authEpoch: item.authEpoch } : {}),
    });
  }
  return hosts;
}
