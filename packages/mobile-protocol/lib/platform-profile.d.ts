import type { PlatformUser } from './platform-entities.ts';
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
/** Passwords preserve every code point. The byte budget applies to their UTF-8 representation. */
export declare function isPlatformPassword(value: unknown): value is string;
