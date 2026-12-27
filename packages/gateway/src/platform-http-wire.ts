import { createHash, timingSafeEqual } from 'node:crypto';
import { BOT_REVIEW_SCRIPT } from './platform-console-bot-review.ts';
import { NAS_DIRECTORY_SCRIPT, RESOURCE_DRAWER_SCRIPT } from './platform-console-resource-script.ts';
import { WEBHOOK_SCRIPT } from './platform-console-webhook-script.ts';
import { BOT_POLICY_SCRIPT } from './platform-console-policy-script.ts';
import { RELATIONSHIP_SCRIPT } from './platform-console-relationship-script.ts';
import { CONSOLE_UI_SCRIPT } from './platform-console-ui-script.ts';
import { LIBRARY_SCRIPT, SKILLS_SCRIPT } from './platform-console-skills.ts';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  PLATFORM_MAX_HTTP_BODY_BYTES, isPlatformBase64url, parsePlatformCanonicalWire,
  platformCanonicalJson, platformExact, platformInteger,
} from '@dsh-mobile/protocol';
import { PlatformHttpError, requirePlatform } from './platform-common.ts';
import { CONSOLE_STYLE_SOURCE } from './platform-console-style.ts';

export const hostIdCheck = (v: unknown): v is string => typeof v === 'string' && /^h_[0-9a-f]{32}$/.test(v);
export const deviceIdCheck = (v: unknown): v is string => typeof v === 'string' && /^d_[0-9a-f]{32}$/.test(v);
export const fingerprintCheck = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
export const tokenCheck = (v: unknown): v is string => isPlatformBase64url(v, 32);
export const publicKeyCheck = tokenCheck;
export const textCheck = (v: unknown): v is string => typeof v === 'string';
export const idCheck = (prefix: string) => (v: unknown): v is string => typeof v === 'string' && v.startsWith(prefix) && isPlatformBase64url(v.slice(prefix.length), 16);
export const operationIdCheck = idCheck('op_');
export const registrationCheck = idCheck('reg_');
export const accountCheck = idCheck('acc_');
export const nullable = <T>(check: (v: unknown) => v is T) => (v: unknown): v is T | null => v === null || check(v);
export const positiveCheck = (v: unknown): v is number => platformInteger(v) && (v as number) > 0;
export const integerCheck = (v: unknown): v is number => platformInteger(v);
export const literal = <T extends string>(value: T) => (v: unknown): v is T => v === value;
export const roleCheck = (v: unknown): v is 'admin' | 'user' => v === 'admin' || v === 'user';
export { isPublicPlatformOrigin as originCheck } from '@dsh-mobile/protocol';

export function exact<T>(value: unknown, checks: { [K in keyof T]: (v: unknown) => v is T[K] }): T {
  requirePlatform(platformExact(value, checks));
  return value as T;
}

/**
 * Exact validation for payloads whose shape grew optional trailing fields while the legacy
 * shape must keep working: every required key must be present, optional keys may be absent,
 * and any key outside the two tables is rejected. Validation errors stay `request/invalid`.
 */
export function exactWithOptional<R extends object, O extends object>(
  value: unknown,
  required: { [K in keyof R]: (v: unknown) => v is R[K] },
  optional: { [K in keyof O]: (v: unknown) => v is O[K] },
): R & Partial<O> {
  requirePlatform(value !== null && typeof value === 'object' && !Array.isArray(value));
  const source = value as Record<string, unknown>;
  const requiredChecks = required as unknown as Record<string, (v: unknown) => boolean>;
  const optionalChecks = optional as unknown as Record<string, (v: unknown) => boolean>;
  const requiredKeys = Object.keys(requiredChecks);
  const optionalKeys = Object.keys(optionalChecks);
  requirePlatform(requiredKeys.every(key => Object.hasOwn(source, key))
    && Object.keys(source).every(key => requiredKeys.includes(key) || optionalKeys.includes(key)));
  for (const key of requiredKeys) {
    const check = requiredChecks[key];
    requirePlatform(check !== undefined && check(source[key]));
  }
  for (const key of optionalKeys) {
    if (!Object.hasOwn(source, key)) continue;
    const check = optionalChecks[key];
    requirePlatform(check !== undefined && check(source[key]));
  }
  return value as R & Partial<O>;
}

export function header(req: IncomingMessage, name: string): string | undefined {
  const values = req.headersDistinct[name];
  requirePlatform(values === undefined || values.length === 1);
  return values?.[0];
}

export async function readBytes(req: IncomingMessage, contentType: RegExp): Promise<Buffer> {
  requirePlatform(contentType.test(header(req, 'content-type') ?? ''));
  requirePlatform(header(req, 'content-encoding') === undefined);
  const length = header(req, 'content-length');
  const transfer = header(req, 'transfer-encoding');
  requirePlatform(transfer === undefined || transfer.toLowerCase() === 'chunked');
  if (length !== undefined) {
    requirePlatform(/^\d+$/.test(length));
    requirePlatform(Number(length) <= PLATFORM_MAX_HTTP_BODY_BYTES, 'request/too-large');
  }
  const chunks: Buffer[] = [];
  let bytes = 0;
  // Do not automatically destroy the socket when rejecting an oversized chunked body.
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    bytes += buffer.byteLength;
    requirePlatform(bytes <= PLATFORM_MAX_HTTP_BODY_BYTES, 'request/too-large');
    chunks.push(buffer);
  }
  return Buffer.concat(chunks, bytes);
}

export function emptyBody(req: IncomingMessage): void {
  requirePlatform(header(req, 'transfer-encoding') === undefined && header(req, 'content-encoding') === undefined
    && [undefined, '0'].includes(header(req, 'content-length')));
}

export function parseCanonical(bytes: Uint8Array): unknown {
  const parsed = parsePlatformCanonicalWire(bytes);
  requirePlatform(parsed.ok, parsed.ok ? 'request/invalid' : parsed.error);
  return parsed.value;
}

export async function jsonBody(req: IncomingMessage): Promise<unknown> {
  return parseCanonical(await readBytes(req, /^application\/json(?:;\s*charset=utf-8)?$/i));
}

export async function formBody(req: IncomingMessage): Promise<Record<string, string>> {
  const bytes = await readBytes(req, /^application\/x-www-form-urlencoded$/i);
  try {
    const source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    const result: Record<string, string> = Object.create(null) as Record<string, string>;
    for (const entry of source.split('&')) {
      const index = entry.indexOf('=');
      requirePlatform(index > 0);
      const key = decodeURIComponent(entry.slice(0, index).replaceAll('+', ' '));
      const value = decodeURIComponent(entry.slice(index + 1).replaceAll('+', ' '));
      requirePlatform(/^[A-Za-z][A-Za-z0-9]*$/.test(key) && !Object.hasOwn(result, key));
      result[key] = value;
    }
    return result;
  } catch { throw new PlatformHttpError('request/invalid'); }
}

export function encodedHeader(req: IncomingMessage, name: string, limit = 8192): unknown {
  const data = header(req, name);
  requirePlatform(data && data.length <= limit && /^[A-Za-z0-9_-]+$/.test(data));
  const bytes = Buffer.from(data, 'base64url');
  requirePlatform(bytes.toString('base64url') === data);
  return parseCanonical(bytes);
}

export function cookie(req: IncomingMessage, name: string): string | null {
  const fields = (header(req, 'cookie') ?? '').split(';').map(part => part.trim());
  const values = fields.filter(f => f.startsWith(name + '=')).map(f => f.slice(name.length + 1));
  requirePlatform(values.length <= 1);
  return tokenCheck(values[0]) ? values[0] : null;
}

export function checkCsrf(expected: string | null, supplied: unknown): void {
  requirePlatform(expected && tokenCheck(supplied) && timingSafeEqual(Buffer.from(expected), Buffer.from(supplied)), 'permission/denied');
}

const defaultPolicy = "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

const consoleScripts = [CONSOLE_UI_SCRIPT, RESOURCE_DRAWER_SCRIPT, NAS_DIRECTORY_SCRIPT, RELATIONSHIP_SCRIPT,
  SKILLS_SCRIPT, LIBRARY_SCRIPT, BOT_REVIEW_SCRIPT, WEBHOOK_SCRIPT, BOT_POLICY_SCRIPT].map(script => ({
  markup: `<script>${script}</script>`, source: `'sha256-${createHash('sha256').update(script).digest('base64')}'`,
}));

export function safeHeaders(res: ServerResponse): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', defaultPolicy);
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
}

export function jsonResponse(res: ServerResponse, status: number, body: unknown): void {
  const wire = platformCanonicalJson(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(wire);
}

export function htmlResponse(res: ServerResponse, status: number, body: string): void {
  // A same-origin form POST needs its real Origin. Chromium can send Origin: null
  // when the document's referrer policy is no-referrer.
  if (!res.hasHeader('Content-Security-Policy') || res.getHeader('Content-Security-Policy') === defaultPolicy) {
    const scripts = consoleScripts.filter(({ markup }) => body.includes(markup)).map(({ source }) => source);
    const scriptPolicy = scripts.length ? `; script-src ${scripts.join(' ')}` : '';
    res.setHeader('Content-Security-Policy', `${defaultPolicy}; img-src 'self'; connect-src 'self'; style-src ${CONSOLE_STYLE_SOURCE}${scriptPolicy}`);
  }
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Referrer-Policy': 'same-origin',
  });
  res.end(body);
}
