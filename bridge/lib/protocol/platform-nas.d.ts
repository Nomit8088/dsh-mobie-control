import { type PlatformSigned } from './platform.ts';
export declare const CAP_NAS: "nas/read/v1";
export declare const PLATFORM_NAS_REPORT_PATH: "/api/v1/bridge/nas/report";
export declare const PLATFORM_NAS_AUTHORIZE_PATH: "/api/v1/bridge/nas/authorize";
export declare const NAS_LIMITS: {
    readonly resources: 32;
    readonly entries: 200;
    readonly pathBytes: 2048;
    readonly depth: 16;
    readonly chunkBytes: 65536;
    readonly fileBytes: number;
};
export interface NasResource {
    resourceId: string;
    displayName: string;
}
export interface NasListResponse {
    resources: NasResource[];
}
export interface NasTarget {
    resourceId: string;
    path: string[];
}
export interface NasReadRequest extends NasTarget {
    offset: number;
    length: number;
    version?: string;
}
export interface NasEntry {
    name: string;
    kind: 'file' | 'directory';
    size: number | null;
}
export interface NasDirectoryResponse {
    entries: NasEntry[];
    truncated: boolean;
}
export interface NasReadResponse {
    bytesBase64: string;
    offset: number;
    size: number;
    version: string;
}
export interface NasReport {
    resources: {
        resourceId: string;
        readable: boolean;
    }[];
}
export interface NasAuthorization {
    lease: PlatformSigned<'business-lease'>;
    resourceId: string | null;
}
export declare const isNasResourceId: (value: unknown) => value is string;
export declare const isNasDisplayName: (value: unknown) => value is string;
export declare const isNasPathSegment: (value: unknown) => value is string;
export declare function parseNasTarget(value: unknown): NasTarget | null;
export declare function parseNasReadRequest(value: unknown): NasReadRequest | null;
export declare function parseNasReport(value: unknown): NasReport | null;
export declare function parseNasAuthorization(value: unknown): NasAuthorization | null;
export declare function parseNasListResponse(value: unknown): NasListResponse | null;
export declare function parseNasDirectoryResponse(value: unknown): NasDirectoryResponse | null;
export declare function parseNasReadResponse(value: unknown): NasReadResponse | null;
