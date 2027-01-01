import { type BotDshDispatchReceipt } from '@dsh-mobile/protocol';
import { z } from 'zod';
import type { BotSessionActor } from './admission.ts';
import { type BotDshDispatch } from './dsh-dispatch.ts';
export declare const executionTargetSchema: z.ZodObject<{
    project: z.ZodOptional<z.ZodString>;
    intent: z.ZodString;
    preferContinuation: z.ZodOptional<z.ZodBoolean>;
}, z.core.$strict>;
type Context = {
    service: BotDshDispatch;
    actor: BotSessionActor;
    signal: AbortSignal;
    threadId: string;
    turnId: string;
    text: string;
    hosts: ReadonlySet<string>;
    personal: boolean;
    recent?: BotDshDispatchReceipt;
    checkTurn?: () => void;
};
export type ExecutionOption = {
    targetRef: string;
    hostId: string;
    hostName: string;
    workspaceId: string;
    workspaceName: string;
    sessionId?: string;
    sessionName?: string;
    version?: string;
    epoch?: string;
};
export type ExecutionTargetResult = {
    candidates: {
        targetRef: string;
        host: string;
        project: string;
        version?: string;
        session?: string;
        online: boolean;
        continuation: boolean;
        reason: string;
    }[];
    complete: boolean;
    requiresClarification: boolean;
};
type Destination = Omit<ExecutionOption, 'targetRef'>;
export interface DispatchCatalog {
    revision: string;
    index: number;
    project?: string;
    recent?: BotDshDispatchReceipt;
    hosts: string[];
    expiresAt: number;
}
/** Created once for the authenticated turn. References never enter a shared or durable lookup table. */
export declare class ExecutionTargets {
    #private;
    readonly expiresAt: number;
    readonly planItem?: number;
    constructor(context: Context, planItem?: number);
    private scope;
    assertCurrent(): void;
    options(): {
        targetRef: string;
        hostId: string;
        hostName: string;
        workspaceId: string;
        workspaceName: string;
        sessionId?: string;
        sessionName?: string;
        version?: string;
        epoch?: string;
    }[];
    /** A model may point into the current request, never supply new routing instructions. */
    forPlan(intents: readonly string[]): ExecutionTargets[];
    resolve(raw: unknown): Promise<ExecutionTargetResult>;
    private discover;
    verify(targetRef: string, selected?: boolean): Promise<ExecutionOption>;
    verifyLegacy(args: {
        hostId: string;
        workspaceId?: string;
        sessionId?: string;
    }): Promise<ExecutionOption>;
    matchLegacy(args: {
        hostId: string;
        workspaceId?: string;
        sessionId?: string;
    }): Promise<ExecutionOption | undefined>;
    dispatchCatalog(targetRef: string): DispatchCatalog | undefined;
    /** A live reference is scoped to a single turn. Reproduce the original scan and exact selection instead. */
    recheckDispatch(catalog: DispatchCatalog, selected: boolean): Promise<Destination>;
    private linked;
    workspaceSnapshot(hostId: string, request?: {
        name: string;
        mode: string;
        workspaceId?: string;
    }): Promise<{
        revision: string;
        workspaces: {
            workspaceId: string;
            title: string;
        }[];
    }>;
    private scan;
}
export {};
