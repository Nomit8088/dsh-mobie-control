import { type ServerOptions as HttpsOptions } from 'node:https';
import { type BotTailnetRoute } from '@dsh-mobile/protocol';
import type { OverlayCloud } from './platform-overlay-cloud.ts';
import { PlatformBots } from './platform-bots.ts';
import type { PushProvider } from './platform-push-provider.ts';
import { type PlatformWebhookOptions } from './platform-webhook.ts';
import type { ApkSignatureConfig } from './platform-apk-signature.ts';
import { PlatformAuth } from './platform-auth.ts';
import { PlatformControl } from './platform-control.ts';
import type { PlatformControlTestCapability } from './platform-control-test-capability.ts';
import { PlatformSigning } from './platform-signing.ts';
import { PlatformStore, type PlatformStoreOptions } from './platform-store.ts';
/** Planner cadence; each run is idempotent and cheap. */
export declare const TRUST_PLANNER_INTERVAL_MS: number;
export interface PlatformLifecycleHooks {
    onLoginRevoked?: (loginSessionId: string) => void;
    onAccountChanged?: (accountId: string) => void;
    onPhoneRevoked?: (registrationId: string) => void;
}
export declare function platformServices(store: PlatformStore, fixture?: PlatformControlTestCapability, signing?: PlatformSigning, hooks?: PlatformLifecycleHooks): {
    control: PlatformControl;
    auth: PlatformAuth;
    bots: PlatformBots;
};
export interface PlatformDistributionOptions {
    root: string;
    updatePublicKey?: string;
    releasePublicKey?: string;
    botRepositories?: readonly string[];
    apkSignature?: ApkSignatureConfig;
    apkUploadKey?: string;
    appReleaseKey?: string;
    https?: {
        tls: Pick<HttpsOptions, 'cert' | 'key'>;
        port: number;
        host: string;
    };
}
export declare const DEFAULT_PLATFORM_TIMEOUTS: {
    readonly headersMs: 10000;
    readonly requestMs: 35000;
    readonly uploadMs: 600000;
    readonly downloadMs: 600000;
};
export interface PlatformTimeoutOptions {
    headersMs?: number;
    requestMs?: number;
    uploadMs?: number;
    downloadMs?: number;
}
type ResolvedPlatformTimeouts = {
    headersMs: number;
    requestMs: number;
    uploadMs: number;
    downloadMs: number;
};
export declare function parseBotTailnetRoutes(value?: string): ReadonlyMap<string, BotTailnetRoute>;
export declare function startPlatform(options: PlatformStoreOptions & {
    signingKey: Buffer | string;
    port: number;
    overlayCloud?: OverlayCloud;
    fixture?: PlatformControlTestCapability;
    distribution?: PlatformDistributionOptions;
    botTailnetRoutes?: string;
    timeouts?: PlatformTimeoutOptions;
    pushProvider?: PushProvider | readonly PushProvider[] | null;
    webhookPush?: PlatformWebhookOptions;
    /** Personal skill library mode. Default off. */
    skillLibrary?: boolean;
    /** Tests only: override the planner cadence (0 disables the timer). */
    trustPlannerIntervalMs?: number;
}): Promise<{
    port: number;
    distributionPort?: number;
    timeouts: ResolvedPlatformTimeouts;
    close(): Promise<void>;
}>;
export {};
