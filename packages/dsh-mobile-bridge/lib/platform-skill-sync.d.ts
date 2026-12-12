import { watch as fsWatch } from 'node:fs';
import { type SkillRequestMap } from '@dsh-mobile/protocol';
import type { ManagedSkill } from '@dsh-mobile/protocol/skill-consumer';
type Method = 'begin' | 'upload' | 'candidate' | 'status';
export type SkillUploadRequest = <M extends Method>(method: M, data: SkillRequestMap[M]) => Promise<unknown>;
/** Redacted per-skill state. Never contains a path, file name or content. */
export type WorkspaceStatus = 'clean' | 'dirty' | 'uploading' | 'pending' | 'conflict' | 'published' | 'denied' | 'invalid' | 'detached' | 'unknown';
export interface WorkspaceView {
    slug: string;
    skillId: string;
    releaseId: string;
    status: WorkspaceStatus;
    reason?: string;
    candidateId?: string;
}
export interface SkillSyncOptions {
    root: string;
    /** Live, authorized installs of this host. */
    active(): readonly ManagedSkill[];
    /** False while the host has no current owner authority. No request is made then. */
    authorized(): boolean;
    request: SkillUploadRequest;
    log(level: 'info' | 'warn', message: string): void;
    quietMs?: number;
    scanMs?: number;
    maxDelayMs?: number;
    now?(): number;
    watch?: typeof fsWatch;
}
export declare class HostSkillSync {
    private state?;
    private base?;
    private watcher?;
    private timer?;
    private firstEvent?;
    private flight?;
    private writing;
    private stopped;
    private readonly untracked;
    private paused?;
    private readonly options;
    private readonly quiet;
    constructor(options: SkillSyncOptions);
    private now;
    /** Redacted view for diagnostics. */
    status(): {
        paused?: string;
        workspaces: WorkspaceView[];
    };
    /** Single flight. Safe to call from timers, watch events and after every install pass. */
    sync(): Promise<void>;
    stop(): void;
    private path;
    /**
     * The configured root must still be the same directory. A missing volume, a replaced mount or a lost state file
     * pauses everything: no seed, no scan result and no request. Pausing never implies deletion.
     */
    private checkRoot;
    private pause;
    private write;
    private save;
    private ensureWatch;
    /** Coalesce bursts: one scan after a quiet period, but no later than `maxDelayMs` after the first event. */
    private changed;
    private schedule;
    private run;
    /** Write the verified installed release as a fresh copy, then publish it with one rename. */
    private materialize;
    private describe;
    private seed;
    /** Current tree of a copy, or a redacted reason. `missing` only when the root itself was just verified. */
    private read;
    /** A different install arrived for this name: move the base without ever discarding local edits. */
    private rebase;
    /** Replace an unedited copy. The old copy is moved aside and re-verified first, so a concurrent edit is never lost. */
    private replace;
    /** The copy was deleted while the root stayed intact: recreate it from the installed version. Gateway is not told. */
    private restore;
    private scan;
    private discard;
    /**
     * One request with reconciliation. A transport failure queries the original operation; a confirmed receipt is
     * used as the result. Anything else keeps the same operation for the next pass. No new operation ID is created
     * for content whose upload result is still unknown.
     */
    private call;
    private send;
}
export {};
