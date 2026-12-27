import { type DeliverableTarget, type FileListValue, type FileReadValue, type FileStatValue, type SessionRecord } from "@dsh-mobile/protocol";
import type { SessionService } from "./sessions.ts";
/**
 * Structural view of the DSH Host `fs` service. We intentionally do not import
 * `@deepseek-ai/*` packages by name: the bridge must keep loading on DSH
 * versions whose type layout differs, and only the shape used here is required
 * (same discipline as `FileUploadsLike` in attachments.ts). `FsTargetLike` is
 * opaque on purpose — the upstream contract forbids parsing target keys.
 */
export interface FsTargetLike {
    readonly __fsTarget: unique symbol;
}
export interface FsInfoLike {
    version?: unknown;
    type?: string;
    size?: number;
}
export interface FsPathInfoLike {
    version?: unknown;
    type?: string;
    size?: number;
}
export interface FileSystemLike {
    lstat?(path: string, opts?: {
        cwd?: string;
    }, signal?: AbortSignal): Promise<FsPathInfoLike | undefined>;
    resolve(path: string, opts?: {
        cwd?: string;
        signal?: AbortSignal;
    }): Promise<FsTargetLike>;
    processPath(target: FsTargetLike): string;
    contains(parent: FsTargetLike, child: FsTargetLike): boolean;
    stat(target: FsTargetLike, signal?: AbortSignal): Promise<FsInfoLike | undefined>;
    readByteRange(target: FsTargetLike, range: {
        offset: number;
        length: number;
    }, signal?: AbortSignal): Promise<Uint8Array>;
}
/** Identity every file operation is scoped to (protocol §5.11.2). */
export interface FileScope {
    deviceId: string;
    bindingId: string;
    /** Shared recipients can inspect metadata but never fetch bytes from outside this Session's root. */
    requireWorkspace?: boolean;
    authorize?: (sessionId: string) => void;
}
export interface FileLimits {
    chunkBytes: number;
    maxBytes: number;
    previewMaxBytes: number;
    maxInFlight: number;
    listMaxItems: number;
}
export interface FileServiceOptions {
    fs: FileSystemLike;
    sessions: SessionService;
    workspaceRoot?: (sessionId: string) => Promise<string | undefined>;
    limits?: Partial<FileLimits>;
    /** Diagnostics only: coordinates and byte counts, never payload bytes or full paths. */
    log?: (level: "info" | "warn" | "error", message: string) => void;
    /**
     * Canonical (symlink-free) form of a host process path, used for export containment. Defaults to
     * `fs.promises.realpath`, matching the local DSH fs backend whose process paths are host paths.
     */
    realpath?: (path: string) => Promise<string>;
}
/** One declaration resolved once (see {@link FileService.declaredTarget}); `info` is absent when the file no longer stats. */
export interface DeclaredTarget {
    target: FsTargetLike;
    /** Host display (process) path. Host-local only; never sent to a Bot node. */
    path: string;
    workspaceRoot?: string;
    /** Host display path of the resolved workspace root. */
    rootPath?: string;
    inWorkspace?: boolean;
    info?: FsInfoLike;
}
/** Trailing path segment; the host may be Windows, so both separators count. */
export declare function basenameOf(path: string): string;
export declare class FileService {
    readonly available: boolean;
    private readonly fs;
    private readonly sessions;
    private readonly workspaceRootOf;
    private readonly limits;
    private readonly log;
    private readonly realpathFn;
    private readonly windows;
    /** Each queued or running read owns a distinct abort handle, even for the same coordinates. */
    private readonly activeReads;
    constructor(options: FileServiceOptions);
    list(scope: FileScope, args: {
        sessionId: string;
        turnWindow?: number;
        maxItems?: number;
    }): Promise<FileListValue>;
    /**
     * Newest declarations (one per path) resolved against ONE workspace-root lookup, without kind sampling.
     * For callers that classify files themselves (task export). Host failures leave `resolved` undefined;
     * authority failures from `scope.authorize` still throw.
     */
    declaredTargets(scope: FileScope, args: {
        sessionId: string;
        maxItems: number;
    }): Promise<{
        workspaceRoot?: string;
        /** Host display path of the resolved workspace root. */
        rootPath?: string;
        items: Array<{
            seq: number;
            index: number;
            declaredPath: string;
            resolved?: DeclaredTarget;
        }>;
        truncated: boolean;
    }>;
    /**
     * Resolve one persisted declaration once: target, host display path, workspace root, containment and stat.
     * A missing declaration throws `file/not-found`; a missing file returns without `info`.
     */
    declaredTarget(scope: FileScope, args: {
        sessionId: string;
        target: DeliverableTarget;
    }, signal?: AbortSignal): Promise<DeclaredTarget & {
        declaredPath: string;
    }>;
    /** Raw host window for a target obtained from {@link declaredTarget}; callers pin the version themselves. */
    readWindow(target: FsTargetLike, range: {
        offset: number;
        length: number;
    }, signal?: AbortSignal): Promise<Uint8Array>;
    /** Fresh host stat for a target obtained from {@link declaredTarget}. */
    statTarget(target: FsTargetLike, signal?: AbortSignal): Promise<FsInfoLike | undefined>;
    /** Host display path (process path) of a resolved target. */
    processPathOf(target: FsTargetLike): string;
    /** Canonical host path (symlinks resolved); throws when the path does not exist. */
    realpathOf(path: string): Promise<string>;
    private scanDeclarations;
    private rootTargetOf;
    private resolvePath;
    private resolveWithRoot;
    stat(scope: FileScope, args: {
        sessionId: string;
        target: DeliverableTarget;
        expectedVersion?: string;
    }): Promise<FileStatValue>;
    read(scope: FileScope, connectionKey: string, args: {
        sessionId: string;
        target: DeliverableTarget;
        offset?: number;
        length?: number;
        purpose?: "preview" | "download";
        expectedVersion?: string;
    }): Promise<FileReadValue>;
    /** Cooperative, idempotent no-op: aborts only reads still in flight for these coordinates. */
    abort(scope: FileScope, connectionKey: string, args: {
        sessionId: string;
        target: DeliverableTarget;
    }): Record<string, never>;
    /**
     * Run a caller-driven read under the same per-connection window cap and abort tracking as {@link read}:
     * the signal aborts when the connection is released or the session retired.
     */
    withReadSlot<T>(scope: FileScope, connectionKey: string, args: {
        sessionId: string;
        target: DeliverableTarget;
    }, fn: (signal: AbortSignal) => Promise<T>): Promise<T>;
    /** Resolve only a persisted declaration; preview extensions reuse the same authority. */
    locate(scope: FileScope, args: {
        sessionId: string;
        target: DeliverableTarget;
    }, signal?: AbortSignal): Promise<{
        target: FsTargetLike;
        path: string;
        version: string;
        bytes: number;
    }>;
    /** Drop per-connection resource state when a socket goes away. */
    releaseConnection(connectionKey: string): void;
    retireSession(connectionKey: string, sessionId: string): void;
    private declarationAt;
    private resolveDeclared;
    private detectKind;
    private itemFor;
}
/** Exposed for tests: page through records collecting presented declarations. */
export declare function presentedRecordsOf(records: readonly SessionRecord[]): SessionRecord[];
