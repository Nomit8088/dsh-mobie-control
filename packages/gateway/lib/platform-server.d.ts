import { type ServerOptions as HttpsOptions } from 'node:https';
import type { OverlayCloud } from './platform-overlay-cloud.ts';
import type { ApkSignatureConfig } from './platform-apk-signature.ts';
import { PlatformAuth } from './platform-auth.ts';
import { PlatformControl } from './platform-control.ts';
import type { PlatformControlTestCapability } from './platform-control-test-capability.ts';
import { PlatformSigning } from './platform-signing.ts';
import { PlatformStore, type PlatformStoreOptions } from './platform-store.ts';
export declare function platformServices(store: PlatformStore, fixture?: PlatformControlTestCapability, signing?: PlatformSigning): {
    control: PlatformControl;
    auth: PlatformAuth;
};
export interface PlatformDistributionOptions {
    root: string;
    updatePublicKey?: string;
    apkSignature?: ApkSignatureConfig;
    https?: {
        tls: Pick<HttpsOptions, 'cert' | 'key'>;
        port: number;
        host: string;
    };
}
export declare function startPlatform(options: PlatformStoreOptions & {
    signingKey: Buffer | string;
    port: number;
    overlayCloud?: OverlayCloud;
    fixture?: PlatformControlTestCapability;
    distribution?: PlatformDistributionOptions;
}): Promise<{
    port: number;
    distributionPort?: number;
    close(): Promise<void>;
}>;
