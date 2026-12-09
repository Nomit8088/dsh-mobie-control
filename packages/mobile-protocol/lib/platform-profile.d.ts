import type { PlatformUser } from './platform-entities.ts';
import { type BotPersonalAvatar } from './bot-contracts.ts';
export declare const PLATFORM_APP_PROFILE_PATH = "/api/v1/app/profile";
export declare const PLATFORM_APP_PROFILE_NAME_PATH = "/api/v1/app/profile/display-name";
export declare const PLATFORM_APP_PROFILE_PASSWORD_PATH = "/api/v1/app/profile/password";
export declare const PLATFORM_WEB_PROFILE_PATH = "/api/v1/me/profile";
export declare const PLATFORM_DISPLAY_NAME_MAX_LENGTH = 80;
export declare const PLATFORM_PASSWORD_MIN_BYTES = 8;
export declare const PLATFORM_PASSWORD_MAX_BYTES = 1024;
export type PlatformProfile = Pick<PlatformUser, 'schemaVersion' | 'accountId' | 'username' | 'displayName' | 'role' | 'status' | 'createdAt' | 'updatedAt'> & {
    accountRevision: number;
};
export type PlatformProfileNameRequest = {
    displayName: string;
};
export type PlatformProfilePasswordRequest = {
    currentPassword: string;
    newPassword: string;
};
export declare function isPlatformProfileUsername(value: unknown): value is string;
export declare function isPlatformDisplayName(value: unknown): value is string;
export declare function parsePlatformProfile(value: unknown): PlatformProfile | null;
export declare function parsePlatformProfileNameRequest(value: unknown): PlatformProfileNameRequest | null;
export declare const PLATFORM_APP_PROFILE_AVATAR_PATH = "/api/v1/app/profile/avatar";
export declare const PLATFORM_APP_ACCOUNT_AVATAR_PATH = "/api/v1/app/accounts/avatar";
/** Fits a 160px JPEG data URI and keeps the request below the 64 KiB HTTP body limit. */
export declare const PLATFORM_AVATAR_DATA_URI_MAX_CHARS = 48000;
/** Either one of the built-in Bot portraits or a small uploaded image. */
export type PlatformAvatar = {
    kind: 'preset';
    preset: BotPersonalAvatar;
} | {
    kind: 'image';
    dataUri: string;
};
export type PlatformAvatarRequest = {
    avatar: PlatformAvatar | null;
};
export type PlatformAccountAvatarRequest = {
    accountId: string;
};
export type PlatformAvatarView = {
    schemaVersion: 1;
    accountId: string;
    avatar: PlatformAvatar | null;
    updatedAt: number | null;
};
/** Validates the data URI shape, size and the leading bytes of the declared image type. */
export declare function isPlatformAvatarDataUri(value: unknown): value is string;
export declare function isPlatformAvatar(value: unknown): value is PlatformAvatar;
export declare function parsePlatformAvatarRequest(value: unknown): PlatformAvatarRequest | null;
export declare function parsePlatformAccountAvatarRequest(value: unknown): PlatformAccountAvatarRequest | null;
export declare function parsePlatformAvatarView(value: unknown): PlatformAvatarView | null;
/** Passwords preserve every code point. The byte budget applies to their UTF-8 representation. */
export declare function isPlatformPassword(value: unknown): value is string;
