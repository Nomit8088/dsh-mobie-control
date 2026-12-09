import { createHash, randomBytes } from 'node:crypto';
import type { PlatformErrorCode } from '@dsh-mobile/protocol';

export type GatewayHttpErrorCode = PlatformErrorCode | 'bot/personal-limit' | 'bot/personal-unavailable'
  | 'group/invite-invalid' | 'group/owner-must-dissolve' | 'group/limit-exceeded';

const errorStatus: Partial<Record<GatewayHttpErrorCode, number>> = {
  'request/invalid': 400, 'request/too-large': 413,
  'permission/denied': 403, 'device/not-approved': 403, 'resource/not-found': 404,
  'revision/conflict': 409, 'operation/conflict': 409, 'instance/mode-blocked': 409,
  'account/last-admin': 409, 'rate/limited': 429, 'authority/unavailable': 503,
  'overlay/already-enrolled': 409, 'overlay/mismatch': 409, 'overlay/unavailable': 503,
  'auth/time-untrusted': 503, 'trust/rollback': 503, 'trust/key-conflict': 503, 'trust/stale': 503,
  'authority/signing-unavailable': 503,
  'bot/personal-limit': 409, 'bot/personal-unavailable': 503,
  'group/invite-invalid': 400, 'group/owner-must-dissolve': 409, 'group/limit-exceeded': 409,
};

export class PlatformHttpError extends Error {
  readonly status: number;
  readonly code: GatewayHttpErrorCode;
  constructor(code: GatewayHttpErrorCode, status = errorStatus[code] ?? 401) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

export type LeasePermissionReason = 'missing-member' | 'missing-phone-grant';

export class LeasePermissionError extends PlatformHttpError {
  readonly reason: LeasePermissionReason;
  constructor(reason: LeasePermissionReason) {
    super('permission/denied');
    this.reason = reason;
  }
}

export function platformId(prefix: string): string {
  return prefix + randomBytes(16).toString('base64url');
}

export function sha256(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex');
}

export function requirePlatform(condition: unknown, code: GatewayHttpErrorCode = 'request/invalid'): asserts condition {
  if (!condition) throw new PlatformHttpError(code);
}
