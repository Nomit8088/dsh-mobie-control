import { watch as fsWatch } from 'node:fs';
import { type SkillRequestMap } from '@dsh-mobile/protocol';
import type { SkillConsumerOptions } from '@dsh-mobile/protocol/skill-consumer';
import type { SkillUploadRequest } from './platform-skill-sync.ts';
import type { PlatformPlane } from './platform-plane.ts';
import { type ToolRuntimeLike } from './device-tools.ts';
export type SkillLibraryMethod = 'list' | 'diff' | 'preview' | 'review' | 'rollback' | 'remove' | 'restore' | 'kind' | 'status';
/** Rejects with `code` for a Gateway answer, with `unsupported: true` when Gateway does not run library mode. */
export type SkillLibraryRequest = <M extends SkillLibraryMethod>(method: M, data: SkillRequestMap[M]) => Promise<unknown>;
export interface SkillLibraryChannel extends Pick<SkillConsumerOptions, 'targetId' | 'kind' | 'trust' | 'request' | 'authority' | 'capabilities'> {
    upload: SkillUploadRequest;
    library: SkillLibraryRequest;
    accountId(): string | undefined;
}
export interface SkillLibraryThreshold {
    count: number;
    ratio: number;
}
export interface SkillLibraryConfig {
    privateRoot: string;
    userRoot: string;
    missingThreshold: SkillLibraryThreshold;
}
type Log = (level: 'info' | 'warn', message: string) => void;
/**
 * Library mode settings, or undefined when it is off or incomplete. Pure: an off switch never resolves or reads a path.
 * The user root is never guessed from a DSH home.
 */
export declare function resolveSkillLibraryConfig(config: {
    platformSkillRoot?: string;
    platformSkillEditEnabled?: boolean;
    platformSkillLibrary?: {
        enabled?: boolean;
        userRoot?: string;
        missingThreshold?: Partial<SkillLibraryThreshold>;
    };
}, log: Log): SkillLibraryConfig | undefined;
/** Redacted classification of one folder. Only `ok` folders are ever managed. */
export type SkillLibraryClass = 'ok' | 'link' | 'sensitive' | 'path' | 'too-large' | 'manifest' | 'unreadable';
/**
 * Top-level scalars of a `SKILL.md` YAML frontmatter: plain, quoted and block scalars. Nested values are skipped.
 * Only `name`, `description` and `disable-model-invocation` are used; anything not understood returns undefined.
 */
export declare function skillFrontmatter(text: string): Record<string, string> | undefined;
/** `p.<UTC yyyymmddHHMMss>.<tree digest prefix>`, at most 32 characters. */
export declare function libraryVersion(now: number, tree: string): string;
/** Per-slug status. Never contains a path or content. */
export type SkillLibraryStatus = 'candidate' | 'unmanaged' | 'importing' | 'adopt-pending' | 'synced' | 'dirty' | 'uploading' | 'published' | 'pending' | 'conflict' | 'missing' | 'delete-pending' | 'retired' | 'denied' | 'invalid' | 'unknown' | 'waiting-gateway';
export interface HostSkillLibraryOptions {
    privateRoot: string;
    userRoot: string;
    channel: SkillLibraryChannel;
    log: Log;
    missingThreshold?: SkillLibraryThreshold;
    quietMs?: number;
    maxDelayMs?: number;
    now?(): number;
    watch?: typeof fsWatch;
}
interface PreviewRecord {
    kind: 'takeover' | 'retire' | 'restore' | 'rollback' | 'kind' | 'resolve' | 'confirm-delete';
    slug?: string;
    skillId?: string;
    summary: Record<string, unknown>;
    en: string;
    zh: string;
    expiresAt: number;
    consumed?: boolean;
    gateway?: {
        method: 'remove' | 'restore' | 'rollback' | 'kind' | 'review';
        data: Record<string, unknown>;
    };
    choice?: 'gateway' | 'local' | 'merged';
    mergeBase?: string;
    importable?: string[];
}
type Tool = {
    ok: true;
    [key: string]: unknown;
} | {
    ok: false;
    error: string;
    [key: string]: unknown;
};
export declare class HostSkillLibrary {
    private readonly options;
    private readonly quiet;
    private readonly threshold;
    private state?;
    /** First resolution of the user root in this process, before takeover. */
    private identity?;
    private real?;
    private paused?;
    private revoked;
    private gateway;
    private scanned;
    private fresh;
    private waiting;
    private consumer?;
    private flight?;
    private queue;
    private watcher?;
    private timer?;
    private firstEvent?;
    private writing;
    private stopped;
    private readonly previews;
    private readonly landed;
    constructor(options: HostSkillLibraryOptions);
    private now;
    /** Run `task` after every earlier pass or tool write. State is never changed by two tasks at once. */
    private serial;
    /** Single flight: root check, consumer pass after takeover, then the local scan. */
    sync(): Promise<void>;
    stop(): void;
    /** Redacted status for diagnostics and the sync tool. */
    status(): {
        skills: {
            slug: string;
            status: SkillLibraryStatus;
            reason?: string;
            skillId?: string;
            modelInvocable?: boolean;
            notice?: "local-path";
        }[];
        revoked?: boolean | undefined;
        paused?: string | undefined;
        enabled: boolean;
        takenOver: boolean;
        gateway: "unknown" | "unsupported" | "supported" | "offline";
    };
    private libraryPath;
    private pause;
    /** Resolve the real user root and confirm it is still the same directory and the private state is intact. */
    private checkRoot;
    private ready;
    private ensureWatch;
    private changed;
    private schedule;
    private run;
    private pull;
    private save;
    /** Read-only classification of every one-level folder with a `SKILL.md`. */
    private scanRoot;
    /**
     * One folder gone is the owner's delete request. Several in one scan look like a lost volume or a misbehaving sync
     * tool: everything pauses until they are back. The ratio rule needs at least two folders, so a small library can
     * still delete one skill.
     */
    private massCheck;
    private reconcile;
    private track;
    /** Persist the bundle and every operation ID before the first request, then send. */
    private snapshot;
    private discard;
    /** One upload request with `status` reconciliation, as for the edit copies. */
    private call;
    private send;
    private library;
    private list;
    /** New eligible folders: adopt a same-name Gateway skill or upload as a new skill. */
    private importNew;
    private releaseFiles;
    private localTree;
    private stageDir;
    private writeTree;
    /** Copy a folder into a new backup below the private root. Returns false when nothing could be copied. */
    private backupFolder;
    /**
     * Atomically replace `<root>/<slug>` with `files`. The current folder is moved aside first and re-checked against
     * `expected`; a concurrent edit is moved back and the landing fails. `backup` keeps a copy of the old folder.
     */
    private replace;
    private record;
    /** Discovery hook: land a verified release into the user root, unless that would overwrite local edits. */
    private land;
    /** The consumer could not confirm a landing it asked for. Remove only a folder this pass created unchanged. */
    private unland;
    /** Verified removal permit: delete the folder; keep a backup first when it has local edits. */
    private retire;
    /** Classification without side effects, for `scan`. */
    scan(): Promise<Tool>;
    private issue;
    /** A Bridge-issued, unexpired and unconsumed preview, for the approval card. */
    peekPreview(token: unknown): Pick<PreviewRecord, 'en' | 'zh' | 'summary'> | undefined;
    takeoverPreview(): Promise<Tool>;
    /** Preview a write. Gateway operations carry Gateway's own preview; local ones are summarized here. */
    preview(args: {
        operation?: unknown;
        slug?: unknown;
        choice?: unknown;
        releaseId?: unknown;
        executors?: unknown;
        bots?: unknown;
    }): Promise<Tool>;
    private failure;
    /** Execute one approved preview. The token is consumed before anything is sent. */
    confirm(token: string): Promise<Tool>;
    /** Back up the whole real root, verify the copy, persist the takeover, then import eligible skills. */
    private takeover;
    /** Three-way changes of a conflict and read-only copies of both sides below the private root. */
    diff(slug: unknown): Promise<Tool>;
    /** Re-land the installed version of a folder deleted locally. No Gateway request. */
    restoreLocal(slug: unknown): Promise<Tool>;
}
export declare const SKILL_SYNC_TOOL = "cetus_skill_sync";
type PreExecute = (exec: unknown, next: () => unknown) => unknown;
type Library = Pick<HostSkillLibrary, 'status'> & Partial<Pick<HostSkillLibrary, 'scan' | 'diff' | 'sync' | 'takeoverPreview' | 'preview' | 'confirm' | 'restoreLocal' | 'peekPreview'>>;
/**
 * `cetus_skill_sync`, registered only in library mode. Reads and the immediate sync run directly. Every write is a
 * `preview` that returns a Bridge-local token, then a `confirm` that DSH's approval card must allow: this plugin's
 * `tools/pre-execute` listener answers `ask` with the stored summary, and the tool body accepts only a call that passed
 * that listener. DSH rejects an ask when the session policy is `never` or no approval answerer exists.
 */
export declare class SkillSyncTool {
    private readonly approvals;
    private readonly disposers;
    private readonly library;
    constructor(options: {
        library: Library;
        tools: ToolRuntimeLike;
        on?: (event: string, handler: PreExecute) => unknown;
    });
    dispose(): void;
    private gate;
    private execute;
}
export interface HostLibraryOptions {
    tools?: ToolRuntimeLike;
    on?: (event: string, handler: PreExecute) => unknown;
    log: Log;
    scanMs?: number;
}
/** Library mode: no provider, no edit copies. Returns a stop function with redacted status. */
export declare function startHostLibrary(plane: Pick<PlatformPlane, 'skillChannel'>, config: SkillLibraryConfig, settings: HostLibraryOptions): (() => Promise<void>) & {
    sync: () => Promise<void>;
    library: () => {
        skills: {
            slug: string;
            status: SkillLibraryStatus;
            reason?: string;
            skillId?: string;
            modelInvocable?: boolean;
            notice?: "local-path";
        }[];
        revoked?: boolean | undefined;
        paused?: string | undefined;
        enabled: boolean;
        takenOver: boolean;
        gateway: "unknown" | "unsupported" | "supported" | "offline";
    };
};
export {};
