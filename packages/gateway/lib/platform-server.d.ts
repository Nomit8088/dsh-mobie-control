import { PlatformAuth } from './platform-auth.ts';
import { PlatformControl } from './platform-control.ts';
import type { PlatformControlTestCapability } from './platform-control-test-capability.ts';
import { PlatformSigning } from './platform-signing.ts';
import { PlatformStore, type PlatformStoreOptions } from './platform-store.ts';
export declare function platformServices(store: PlatformStore, fixture?: PlatformControlTestCapability, signing?: PlatformSigning): {
    control: PlatformControl;
    auth: PlatformAuth;
};
export declare function startPlatform(options: PlatformStoreOptions & {
    signingKey: Buffer | string;
    port: number;
    fixture?: PlatformControlTestCapability;
}): Promise<{
    port: number;
    close(): Promise<void>;
}>;
