import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { type AppEventDomain, type AppEventKind, type AppEventTarget } from '@dsh-mobile/protocol';
import type { PlatformAuth } from './platform-auth.ts';
import type { PlatformBots } from './platform-bots.ts';
import type { PlatformControl } from './platform-control.ts';
import type { PlatformStore } from './platform-store.ts';
export interface RecordAppEventSignalInput {
    readonly privateApproval?: true;
    readonly accountId: string;
    readonly eventId: string;
    readonly domain: AppEventDomain;
    readonly kind: AppEventKind;
    readonly target: AppEventTarget;
    readonly occurredAt: number;
    readonly expiresAt: number;
    readonly urgent?: boolean;
}
export interface PlatformAppEventsOptions {
    readonly expectedHost: string;
    readonly heartbeatMs?: number;
    readonly idleTimeoutMs?: number;
    readonly authTimeoutMs?: number;
    readonly maxLifetimeMs?: number;
    readonly maxRetainedPerAccount?: number;
    readonly retentionMs?: number;
}
/**
 * Gateway unified lightweight App event stream (`GET /api/v1/app/events`).
 *
 * Security invariants:
 *  - Zero content: stores and emits ONLY desensitized event coordinates.
 *  - Query-free URL + first-frame `event/auth` reusing platform login tokens and
 *    single-use `app-proof` device PoP (zero second credential system).
 *  - Immediate synchronous disconnect on logout, password change, account disable,
 *    or phone registration disable/revoke.
 *  - Live authorization re-check on both replay and live fanout.
 */
export declare class PlatformAppEvents {
    private readonly store;
    private readonly auth;
    private readonly control;
    private readonly bots;
    private readonly proofs;
    private readonly expectedHost;
    private readonly heartbeatMs;
    private readonly idleTimeoutMs;
    private readonly authTimeoutMs;
    private readonly maxLifetimeMs;
    private readonly maxRetainedPerAccount;
    private readonly retentionMs;
    private readonly wss;
    private readonly connections;
    private readonly pendingSockets;
    private maintenanceTimer?;
    private stopped;
    constructor(store: PlatformStore, auth: PlatformAuth, control: PlatformControl, bots: PlatformBots, options: PlatformAppEventsOptions);
    private get;
    private all;
    private run;
    private nextSeq;
    private pruneAccount;
    private latestSeq;
    private minSeq;
    private sendFrame;
    private isConnectionAuthorized;
    private isSignalAuthorized;
    private buildSignalFrame;
    private buildRevokedFrame;
    private scheduleBroadcast;
    /**
     * Persist one desensitized event inside the caller's authority transaction and
     * schedule live delivery ONLY after commit (re-read inside microtask).
     */
    recordSignal(input: RecordAppEventSignalInput, now: number): void;
    recordRevoked(accountId: string, domain: AppEventDomain, eventId: string, targetKey: string, revokedAt: number, expiresAt: number): void;
    recordRevokedByEventId(domain: AppEventDomain, eventId: string, targetKey: string, revokedAt: number, expiresAt: number, fallbackAccountId?: string | null): void;
    /** Mark all shared-group signals for removed/left/dissolved members revoked and notify active streams. */
    revokeGroupMembers(groupId: string, accountIds: readonly string[], now: number): void;
    getAppStreamPresence(accountId: string, registrationId?: string): {
        online: boolean;
        foreground: boolean;
        background: boolean;
    };
    hasOnlineAppStream(accountId: string, registrationId?: string): boolean;
    disconnectAccount(accountId: string): void;
    disconnectLogin(loginSessionId: string): void;
    disconnectRegistration(registrationId: string): void;
    handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void;
    private maintain;
    start(): void;
    close(): void;
}
