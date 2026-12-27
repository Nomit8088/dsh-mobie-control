import type { PlatformControl } from './platform-control.ts';
import type { PlatformStore } from './platform-store.ts';
export declare const resourceIdCheck: (v: unknown) => v is string;
type Availability = 'online' | 'offline' | 'removed';
type AckStatus = 'applied' | 'failed' | 'unknown';
export interface ResourceIntent {
    operationId: string;
    hostId: string;
    resourceId: string;
    accountId: string;
    granted: boolean;
    expectedRevision: number;
}
export interface ResourceAck {
    operationId: string;
    resourceId: string;
    accountId: string;
    granted: boolean;
    revision: number;
    status: AckStatus;
}
export interface ResourceOperation extends ResourceIntent {
    revision: number;
    actorAccountId: string;
    requestedAt: number;
    state: 'pending' | 'removed' | AckStatus;
    ack: ResourceAck | null;
    ackAt: number | null;
}
export interface ResourceView {
    hostId: string;
    hostApproved: boolean;
    resourceId: string;
    displayName: string;
    resourceType: string;
    status: Availability;
    revision: number;
    lastReportedAt: number;
    grants: {
        accountId: string;
        desired: boolean;
        applied: boolean;
        pendingOperationId: string | null;
        pendingState: 'pending' | 'unknown' | null;
    }[];
}
type Filter = {
    hostId?: string;
    accountId?: string;
};
export declare class PlatformResources {
    private readonly store;
    private readonly control;
    constructor(store: PlatformStore, control: PlatformControl);
    private administrator;
    private approvedHost;
    private row;
    emptyReportTime(actor: string, hostId: string): number | null;
    report(hostId: string, body: unknown): {
        reportedAt: number;
    } | {
        resourceId: string;
        reportRevision: number;
    };
    list(actor: string, filter?: Filter): ResourceView[];
    setGrant(actor: string, body: ResourceIntent): ResourceOperation;
    operation(actor: string, operationId: string): ResourceOperation | null;
    operations(actor: string, filter?: Filter): ResourceOperation[];
    poll(hostId: string): {
        operations: {
            revision: number;
            operationId: string;
            hostId: string;
            resourceId: string;
            accountId: string;
            granted: boolean;
            expectedRevision: number;
        }[];
    };
    ack(hostId: string, body: unknown): ResourceOperation;
}
export {};
