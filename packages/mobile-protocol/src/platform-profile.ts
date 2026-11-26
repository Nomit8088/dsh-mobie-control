import { isPlatformAccountId, platformExact, platformInteger } from './platform.ts';
import { platformParseData } from './platform-data.ts';
import type { PlatformUser } from './platform-entities.ts';
import { utf8 } from './util.ts';

export const PLATFORM_APP_PROFILE_PATH = '/api/v1/app/profile';
export const PLATFORM_APP_PROFILE_NAME_PATH = '/api/v1/app/profile/display-name';
export const PLATFORM_APP_PROFILE_PASSWORD_PATH = '/api/v1/app/profile/password';
export const PLATFORM_WEB_PROFILE_PATH = '/api/v1/me/profile';
export const PLATFORM_DISPLAY_NAME_MAX_LENGTH = 80;
export const PLATFORM_PASSWORD_MIN_BYTES = 8;
export const PLATFORM_PASSWORD_MAX_BYTES = 1024;

export type PlatformProfile = Pick<PlatformUser,
  'schemaVersion' | 'accountId' | 'username' | 'displayName' | 'role' | 'status' | 'createdAt' | 'updatedAt'
> & { accountRevision: number };

export type PlatformProfileNameRequest = { displayName: string };
export type PlatformProfilePasswordRequest = { currentPassword: string; newPassword: string };

export function isPlatformProfileUsername(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{2,63}$/.test(value);
}

export function isPlatformDisplayName(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 2 * PLATFORM_DISPLAY_NAME_MAX_LENGTH
    && value.trim() === value && [...value].length <= PLATFORM_DISPLAY_NAME_MAX_LENGTH
    && !/[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u.test(value);
}

export function parsePlatformProfile(value: unknown): PlatformProfile | null {
  const profile = platformParseData<PlatformProfile>(value, record => platformExact(record, {
    schemaVersion: v => v === 1,
    accountId: isPlatformAccountId,
    username: isPlatformProfileUsername,
    displayName: isPlatformDisplayName,
    role: v => v === 'admin' || v === 'user',
    status: v => v === 'active' || v === 'disabled' || v === 'invited',
    createdAt: platformInteger,
    updatedAt: platformInteger,
    accountRevision: v => platformInteger(v) && (v as number) > 0,
  }));
  return profile && profile.updatedAt >= profile.createdAt ? profile : null;
}

export function parsePlatformProfileNameRequest(value: unknown): PlatformProfileNameRequest | null {
  const request = platformParseData<PlatformProfileNameRequest>(value, record => platformExact(record, {
    displayName: v => typeof v === 'string' && !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(v),
  }));
  if (!request) return null;
  const displayName = request.displayName.trim();
  return isPlatformDisplayName(displayName) ? { displayName } : null;
}

/** Passwords preserve every code point. The byte budget applies to their UTF-8 representation. */
export function isPlatformPassword(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > PLATFORM_PASSWORD_MAX_BYTES || /[\ud800-\udfff]/u.test(value)) return false;
  const bytes = utf8(value).length;
  return bytes >= PLATFORM_PASSWORD_MIN_BYTES && bytes <= PLATFORM_PASSWORD_MAX_BYTES;
}
