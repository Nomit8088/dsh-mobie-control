import { type FilePreviewArgs, type FileResourceArgs, type FileWindowArgs, type FilePreviewReadValue, type FilePreviewStatValue, type FileResourceStatValue } from "@dsh-mobile/protocol";
import { FileService, type FileScope, type FileSystemLike } from "./files.ts";
/** Structural optional service: never import a DSH runtime package into the bridge. */
export interface OfficeConverterLike {
    generation: string;
    convert(request: {
        extension: "doc" | "docx" | "ppt" | "pptx" | "xls" | "xlsx";
        priority: "foreground";
        source: {
            key: string;
            version: string;
            bytes: number;
            read(signal: AbortSignal, maxBytes: number): Promise<{
                bytes: Uint8Array;
                version: string;
            }>;
        };
    }, signal?: AbortSignal): Promise<{
        pdf: Uint8Array;
        missingFonts: string[];
        generation: string;
    }>;
}
interface PreviewContext {
    connectionId: string;
    scope: FileScope;
    authorize(): void;
}
interface Pending {
    connectionId: string;
    root: string;
    type: "pdf" | "resource";
    controller: AbortController;
}
/** Decode once and reject encoded separators/traversal rather than trusting platform URL normalization. */
export declare function resourcePathOf(input: string): string;
/** Connection-bound derived bytes; source declaration and binding are rechecked on every request and before publication. */
export declare class FilePreviewService {
    private readonly cache;
    private disposed;
    private readonly pending;
    private readonly conversions;
    private readonly now;
    private readonly files;
    private readonly fs;
    private readonly resolveKit;
    constructor(files: FileService, fs: FileSystemLike, converter?: OfficeConverterLike | (() => OfficeConverterLike | undefined), now?: () => number);
    get generation(): string | undefined;
    get pdfAvailable(): boolean;
    private start;
    private source;
    private prune;
    private pdf;
    previewStat(ctx: PreviewContext, args: FilePreviewArgs): Promise<FilePreviewStatValue>;
    previewRead(ctx: PreviewContext, args: FilePreviewArgs & FileWindowArgs): Promise<FilePreviewReadValue>;
    private resource;
    resourceStat(ctx: PreviewContext, args: FileResourceArgs): Promise<FileResourceStatValue>;
    resourceRead(ctx: PreviewContext, args: FileResourceArgs & FileWindowArgs): Promise<FilePreviewReadValue>;
    abort(ctx: PreviewContext, args: {
        sessionId: string;
        target: {
            seq: number;
            index: number;
        };
    }, type: Pending["type"]): Record<string, never>;
    releaseConnection(connectionId: string): void;
    retireSession(connectionId: string, sessionId: string): void;
    dispose(): void;
}
export {};
