import type { IncomingMessage, ServerResponse } from 'node:http';
export declare const hostIdCheck: (v: unknown) => v is string;
export declare const deviceIdCheck: (v: unknown) => v is string;
export declare const fingerprintCheck: (v: unknown) => v is string;
export declare const tokenCheck: (v: unknown) => v is string;
export declare const publicKeyCheck: (v: unknown) => v is string;
export declare const textCheck: (v: unknown) => v is string;
export declare const idCheck: (prefix: string) => (v: unknown) => v is string;
export declare const operationIdCheck: (v: unknown) => v is string;
export declare const registrationCheck: (v: unknown) => v is string;
export declare const accountCheck: (v: unknown) => v is string;
export declare const nullable: <T>(check: (v: unknown) => v is T) => (v: unknown) => v is T | null;
export declare const positiveCheck: (v: unknown) => v is number;
export declare const integerCheck: (v: unknown) => v is number;
export declare const literal: <T extends string>(value: T) => (v: unknown) => v is T;
export declare const roleCheck: (v: unknown) => v is "admin" | "user";
export { isPublicPlatformOrigin as originCheck } from '@dsh-mobile/protocol';
export declare function exact<T>(value: unknown, checks: {
    [K in keyof T]: (v: unknown) => v is T[K];
}): T;
/**
 * Exact validation for payloads whose shape grew optional trailing fields while the legacy
 * shape must keep working: every required key must be present, optional keys may be absent,
 * and any key outside the two tables is rejected. Validation errors stay `request/invalid`.
 */
export declare function exactWithOptional<R extends object, O extends object>(value: unknown, required: {
    [K in keyof R]: (v: unknown) => v is R[K];
}, optional: {
    [K in keyof O]: (v: unknown) => v is O[K];
}): R & Partial<O>;
export declare function header(req: IncomingMessage, name: string): string | undefined;
export declare function readBytes(req: IncomingMessage, contentType: RegExp): Promise<Buffer>;
export declare function emptyBody(req: IncomingMessage): void;
export declare function parseCanonical(bytes: Uint8Array): unknown;
export declare function jsonBody(req: IncomingMessage): Promise<unknown>;
export declare function formBody(req: IncomingMessage): Promise<Record<string, string>>;
export declare function encodedHeader(req: IncomingMessage, name: string, limit?: number): unknown;
export declare function cookie(req: IncomingMessage, name: string): string | null;
export declare function checkCsrf(expected: string | null, supplied: unknown): void;
export declare function safeHeaders(res: ServerResponse): void;
export declare function jsonResponse(res: ServerResponse, status: number, body: unknown): void;
export declare function htmlResponse(res: ServerResponse, status: number, body: string): void;
