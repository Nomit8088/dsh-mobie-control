import { type PersonalIdentity } from '@dsh-mobile/protocol';
import type { ProviderReader } from './platform-provider.ts';
type Profile = {
    home: string;
    dir: string;
    name: string;
    installAnchor: string;
    runtimeVersion?: string;
};
type Status = 'unused' | 'ready' | 'released';
export declare function personalHistoryDigest({ home, name, dir }: Profile): string;
/** Read-only until explicit owner enable. Reserve only after the personal service has the exclusive store lock. */
export declare function personalReservation(profile: Profile, dataDir: string, domain: string): {
    recheck: () => void;
    reserve(identity: PersonalIdentity): void;
};
/** Even half a release is a permanent stop for the personal writer, including offline administration. */
export declare function isPersonalRetired(ctx: ProviderReader, dataDir: string): boolean;
export declare function personalTransitionStatus(ctx: ProviderReader, dataDir: string): Promise<Status | 'blocked'>;
/** Platform configuration alone never releases a personal installation. No recovery, claim, listener or history access. */
export declare function assertPersonalReleased(ctx: ProviderReader, dataDir: string): Promise<void>;
export declare function releasePersonalDomain(ctx: ProviderReader, dataDir: string, check: () => void): Promise<void>;
export declare function withManagedAdmission<T>(ctx: ProviderReader, dataDir: string, initialize: () => Promise<T>): Promise<T>;
export {};
