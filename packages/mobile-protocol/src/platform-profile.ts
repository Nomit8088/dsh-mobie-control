import { isPlatformAccountId, platformExact, platformInteger } from './platform.ts';
import { platformParseData } from './platform-data.ts';
import type { PlatformUser } from './platform-entities.ts';
import { isBotPersonalAvatar, type BotPersonalAvatar } from './bot-contracts.ts';
import { base64Decode, utf8 } from './util.ts';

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

// ----- account avatar --------------------------------------------------------
// A separate resource keeps the strictly parsed profile shape unchanged for older Apps.

export const PLATFORM_APP_PROFILE_AVATAR_PATH = '/api/v1/app/profile/avatar';
export const PLATFORM_APP_ACCOUNT_AVATAR_PATH = '/api/v1/app/accounts/avatar';
/** Fits a 160px JPEG data URI and keeps the request below the 64 KiB HTTP body limit. */
export const PLATFORM_AVATAR_DATA_URI_MAX_CHARS = 48_000;

const AVATAR_DATA_URI = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/;
const AVATAR_MAGIC: Record<string, (bytes: Uint8Array) => boolean> = {
  jpeg: b => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  png: b => [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((byte, index) => b[index] === byte),
  webp: b => String.fromCharCode(...b.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...b.subarray(8, 12)) === 'WEBP',
};

/** Either one of the built-in Bot portraits or a small uploaded image. */
export type PlatformAvatar =
  | { kind: 'preset'; preset: BotPersonalAvatar }
  | { kind: 'image'; dataUri: string };
export type PlatformAvatarRequest = { avatar: PlatformAvatar | null };
export type PlatformAccountAvatarRequest = { accountId: string };
export type PlatformAvatarView = {
  schemaVersion: 1; accountId: string; avatar: PlatformAvatar | null; updatedAt: number | null;
};

/** Validates the data URI shape, size and the leading bytes of the declared image type. */
export function isPlatformAvatarDataUri(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > PLATFORM_AVATAR_DATA_URI_MAX_CHARS) return false;
  const match = AVATAR_DATA_URI.exec(value);
  if (!match) return false;
  try {
    const bytes = base64Decode(match[2]!);
    return bytes.length >= 12 && AVATAR_MAGIC[match[1]!]!(bytes);
  } catch { return false; }
}

export function isPlatformAvatar(value: unknown): value is PlatformAvatar {
  return platformExact(value, { kind: v => v === 'preset', preset: isBotPersonalAvatar })
    || platformExact(value, { kind: v => v === 'image', dataUri: isPlatformAvatarDataUri });
}

export function parsePlatformAvatarRequest(value: unknown): PlatformAvatarRequest | null {
  return platformParseData<PlatformAvatarRequest>(value, record => platformExact(record, {
    avatar: v => v === null || isPlatformAvatar(v),
  }));
}

export function parsePlatformAccountAvatarRequest(value: unknown): PlatformAccountAvatarRequest | null {
  return platformParseData<PlatformAccountAvatarRequest>(value, record => platformExact(record, { accountId: isPlatformAccountId }));
}

export function parsePlatformAvatarView(value: unknown): PlatformAvatarView | null {
  const view = platformParseData<PlatformAvatarView>(value, record => platformExact(record, {
    schemaVersion: v => v === 1,
    accountId: isPlatformAccountId,
    avatar: v => v === null || isPlatformAvatar(v),
    updatedAt: v => v === null || platformInteger(v),
  }));
  return view && (view.avatar === null) === (view.updatedAt === null) ? view : null;
}

/** Passwords preserve every code point. The byte budget applies to their UTF-8 representation. */
export function isPlatformPassword(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > PLATFORM_PASSWORD_MAX_BYTES || /[\ud800-\udfff]/u.test(value)) return false;
  const bytes = utf8(value).length;
  return bytes >= PLATFORM_PASSWORD_MIN_BYTES && bytes <= PLATFORM_PASSWORD_MAX_BYTES;
}
