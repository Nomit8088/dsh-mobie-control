import { type PhoneRegistration, type PlatformAppVersionReport, type PlatformInstance, type UpgradeObservation } from '@dsh-mobile/protocol';
import type { PlatformControl } from './platform-control.ts';
import type { PlatformStore } from './platform-store.ts';
declare const PRODUCTS: readonly ["app", "bridge", "bot-runtime", "gateway", "dsh"];
export type PlatformVersionProduct = typeof PRODUCTS[number];
export interface PlatformVersionInventoryQuery {
    product?: PlatformVersionProduct;
    hostId?: string;
    nodeId?: string;
    accountId?: string;
    registrationId?: string;
    deviceId?: string;
    limit?: number;
    cursor?: string;
}
export interface PlatformVersionInventoryItem {
    product: PlatformVersionProduct;
    hostId: string | null;
    nodeId: string | null;
    authorized: boolean | null;
    observedAt: number | null;
    observation: UpgradeObservation | null;
    accountId: string | null;
    registrationId: string | null;
    deviceId: string | null;
    version: string | null;
    versionCode: number | null;
    lastReportedAt: number | null;
    lastSeenAt: number | null;
    hostContact: 'online' | 'offline' | 'unobserved' | null;
    status: 'reported' | 'offline' | 'never';
}
interface AppReportIdentity {
    accountId: string;
    deviceId: string;
    keyFingerprint: string;
}
/** Bridge hooks run inside proven registration/control transactions. App writes use the verified principal. */
export declare class PlatformVersionInventory {
    private readonly store;
    private readonly gatewayStartedAt;
    private readonly presence;
    constructor(store: PlatformStore, presence: Pick<PlatformControl, 'hostContact'>);
    recordHostRegistration(host: PlatformInstance, now: number): void;
    resetObservation(targetId: string, epoch: number, now: number): void;
    recordObservation(product: 'bridge' | 'bot-runtime', targetId: string, value: unknown, now: number, challengeAt?: number): void;
    recordHostContact(hostId: string, now: number): void;
    bindPhoneRegistration(phone: PhoneRegistration): void;
    recordApp(identity: AppReportIdentity, report: PlatformAppVersionReport, now: number): number;
    list(query?: PlatformVersionInventoryQuery): {
        items: PlatformVersionInventoryItem[];
        nextCursor: string | null;
    };
}
export {};
