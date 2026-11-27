import { createPrivateKey, sign, type KeyObject } from 'node:crypto';
import { closeSync, openSync, readSync } from 'node:fs';
import type { PushDeviceProviderName, PushProviderData } from '@dsh-mobile/protocol';

export type PushProviderResult = { status: 'accepted' | 'invalid-token' | 'failed' }
  | { status: 'retry'; retryAfterMs?: number };
export interface PushProviderMessage { token: string; data: PushProviderData; ttlMs: number }
export interface PushSender {
  send(message: PushProviderMessage, signal: AbortSignal): Promise<PushProviderResult>;
}
export interface PushProvider {
  readonly name: PushDeviceProviderName;
  /** Acquire any remote credentials before the worker's final authorization check. */
  prepare(signal: AbortSignal): Promise<PushSender>;
}

const tokenUrl = 'https://oauth2.googleapis.com/token';
const scope = 'https://www.googleapis.com/auth/firebase.messaging';
const maxJsonBytes = 16 * 1024;
const object = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;

async function smallJson(response: Response): Promise<Record<string, unknown> | null> {
  if (!response.body) return null;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > maxJsonBytes) return null;
      chunks.push(value);
    }
    return object(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))));
  } catch { return null; }
  finally { void reader.cancel().catch(() => undefined); }
}

function retryAfter(response: Response): number | undefined {
  const value = response.headers.get('retry-after');
  if (!value) return undefined;
  const ms = /^\d{1,10}$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return Number.isFinite(ms) ? Math.max(0, Math.trunc(ms)) : undefined;
}

function credentialFile(path: string): unknown {
  const fd = openSync(path, 'r');
  try {
    const bytes = Buffer.alloc(maxJsonBytes + 1);
    let length = 0;
    while (length < bytes.length) {
      const read = readSync(fd, bytes, length, bytes.length - length, null);
      if (read === 0) break;
      length += read;
    }
    if (length > maxJsonBytes) throw new Error('credential size');
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length)));
  } finally { closeSync(fd); }
}

/** Fixed Google endpoints, service-account authentication and data-only Android notifications. */
export class FcmPushProvider implements PushProvider {
  readonly name = 'fcm';
  private readonly projectId: string;
  private readonly email: string;
  private readonly key: KeyObject;
  private readonly request: typeof fetch;
  private access: { token: string; usableUntil: number } | null = null;

  constructor(credentials: unknown, request: typeof fetch = fetch) {
    this.request = request;
    const raw = object(credentials);
    if (raw?.type !== 'service_account' || typeof raw.project_id !== 'string'
      || !/^[a-z][a-z0-9-]{4,62}[a-z0-9]$/.test(raw.project_id)
      || typeof raw.client_email !== 'string' || !/^[a-z0-9._-]{1,128}@[a-z0-9.-]{1,128}\.gserviceaccount\.com$/.test(raw.client_email)
      || typeof raw.private_key !== 'string' || raw.private_key.length > 8192
      || (raw.token_uri !== undefined && raw.token_uri !== tokenUrl)) throw new TypeError('invalid FCM service-account credentials');
    this.projectId = raw.project_id;
    this.email = raw.client_email;
    try { this.key = createPrivateKey(raw.private_key); }
    catch { throw new TypeError('invalid FCM service-account key'); }
    if (this.key.asymmetricKeyType !== 'rsa' || (this.key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) {
      throw new TypeError('FCM service-account key must be RSA with at least 2048 bits');
    }
  }

  private async token(signal: AbortSignal): Promise<string> {
    const cached = this.access;
    if (cached && cached.usableUntil > performance.now()) return cached.token;
    const issued = Math.floor(Date.now() / 1000);
    const base64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const payload = `${base64({ alg: 'RS256', typ: 'JWT' })}.${base64({ iss: this.email, scope, aud: tokenUrl, iat: issued, exp: issued + 3600 })}`;
    const assertion = `${payload}.${sign('RSA-SHA256', Buffer.from(payload), this.key).toString('base64url')}`;
    const start = performance.now();
    const response = await this.request(tokenUrl, { method: 'POST', redirect: 'error', signal,
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }) });
    const body = await smallJson(response);
    if (!response.ok || !body || body.token_type !== 'Bearer' || typeof body.access_token !== 'string'
      || !/^[A-Za-z0-9._~-]{1,4096}$/.test(body.access_token) || typeof body.expires_in !== 'number'
      || !Number.isSafeInteger(body.expires_in) || body.expires_in < 1 || body.expires_in > 3600) {
      throw new Error('FCM credential exchange failed');
    }
    this.access = { token: body.access_token, usableUntil: start + (body.expires_in - 60) * 1000 };
    return body.access_token;
  }

  async prepare(signal: AbortSignal): Promise<PushSender> {
    const access = await this.token(signal);
    return { send: (message, sendSignal) => this.send(access, message, sendSignal) };
  }

  private async send(access: string, { token, data, ttlMs }: PushProviderMessage, signal: AbortSignal): Promise<PushProviderResult> {
    const response = await this.request(`https://fcm.googleapis.com/v1/projects/${this.projectId}/messages:send`, {
      method: 'POST', redirect: 'error', signal, headers: { authorization: `Bearer ${access}`, 'content-type': 'application/json' },
      body: JSON.stringify({ message: { token, data, android: { ttl: `${Math.floor(ttlMs / 1000)}s`, priority: 'HIGH' } } }),
    });
    const body = await smallJson(response);
    if (response.ok) {
      const name = body?.name;
      return typeof name === 'string' && name.length <= 512 && name.startsWith(`projects/${this.projectId}/messages/`)
        ? { status: 'accepted' } : { status: 'retry' };
    }
    const details = object(body?.error)?.details;
    if (response.status === 404 && Array.isArray(details) && details.some(item => {
      const detail = object(item);
      return detail?.['@type'] === 'type.googleapis.com/google.firebase.fcm.v1.FcmError' && detail.errorCode === 'UNREGISTERED';
    })) return { status: 'invalid-token' };
    if (response.status === 401 && this.access?.token === access) this.access = null;
    if (response.status === 401 || response.status === 408 || response.status === 429 || response.status >= 500) {
      const minimum = response.status === 429 ? 60_000 : 0;
      return { status: 'retry', retryAfterMs: Math.max(minimum, retryAfter(response) ?? 0) };
    }
    return { status: 'failed' };
  }
}

export function pushProviderFromEnv(env = process.env): PushProvider | undefined {
  const path = env.CETUS_FCM_SERVICE_ACCOUNT_FILE;
  if (path === undefined) return undefined;
  try { return new FcmPushProvider(credentialFile(path)); }
  catch { throw new Error('CETUS_FCM_SERVICE_ACCOUNT_FILE is not a valid FCM service-account file'); }
}
