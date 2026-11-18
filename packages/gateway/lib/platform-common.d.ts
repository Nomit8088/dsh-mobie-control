import { type PlatformErrorCode } from '@dsh-mobile/protocol';
export declare class PlatformHttpError extends Error {
    readonly status: number;
    readonly code: PlatformErrorCode;
    constructor(code: PlatformErrorCode, status?: number);
}
export type LeasePermissionReason = 'missing-member' | 'missing-phone-grant';
export declare class LeasePermissionError extends PlatformHttpError {
    readonly reason: LeasePermissionReason;
    constructor(reason: LeasePermissionReason);
}
export declare function platformId(prefix: string): string;
export declare function sha256(value: string | Uint8Array): string;
export declare function requirePlatform(condition: unknown, code?: PlatformErrorCode): asserts condition;
