import type { ManagedSkill } from '@dsh-mobile/protocol/skill-consumer';
import type { PlatformPlane } from './platform-plane.ts';
import { type SkillSyncOptions } from './platform-skill-sync.ts';
import type { BridgeContext } from './bridge.ts';
/** All live agents in this DSH process must be idle, including queued prompts. */
export declare function hostIdle(ctx: Pick<BridgeContext, 'get'>): boolean | undefined;
/** Never write a DSH search root. Only the registry which owns this provider may confirm discovery. */
export declare class HostSkillProvider {
    private readonly active;
    private probe?;
    private registry?;
    private disposeProvider?;
    private control?;
    private stopped;
    private readonly ctx;
    private readonly allowed;
    constructor(ctx: Pick<BridgeContext, 'get'>, allowed: (skill: ManagedSkill) => boolean);
    private current;
    private bind;
    idle(): Promise<boolean | undefined>;
    discover(skill: ManagedSkill): Promise<boolean>;
    /** A removal stops exposing this exact skill at once. A same-name local entry is never touched. */
    retire(skill: ManagedSkill): void;
    restore(previous: ManagedSkill | undefined, attempted: ManagedSkill): Promise<void>;
    invalidate(): void;
    stop(): void;
}
/** Single flight independent of control polling. Shutdown revokes access before waiting for I/O. */
export interface HostSkillsOptions {
    /** Opt in to the editable copies and candidate uploads. Off keeps P1-E behavior. */
    edit?: boolean;
    log?: SkillSyncOptions['log'];
    /** Test timing only. */
    sync?: Pick<SkillSyncOptions, 'quietMs' | 'maxDelayMs' | 'now' | 'watch'>;
    scanMs?: number;
}
export declare function startHostSkills(ctx: Pick<BridgeContext, 'get'>, plane: Pick<PlatformPlane, 'skillChannel'>, root: string, warn: () => void, settings?: HostSkillsOptions): ((() => Promise<void>) & {
    sync: () => Promise<void>;
    active: () => readonly ManagedSkill[];
    phase: (deliveryId: string) => string | undefined;
    edits: () => {
        paused?: string;
        workspaces: import("./platform-skill-sync.ts").WorkspaceView[];
    } | undefined;
    /** Run only the edit scan, as a watch event or the periodic timer would. */
    scan: () => Promise<void> | undefined;
}) | undefined;
