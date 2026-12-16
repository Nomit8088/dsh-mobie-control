import { verifyEnvironmentConfig, type EnvironmentPlan, type EnvironmentProbe } from '@dsh-mobile/protocol';
import { type PlatformHttpTransport, type PlatformProofKey } from './platform-http.ts';
type Authority = Parameters<typeof verifyEnvironmentConfig>[1];
export interface EnvironmentChannel {
    transport: PlatformHttpTransport;
    signer: PlatformProofKey;
    authority(): Authority | undefined;
}
/** One serial sweep per host. Checks never run on a stale policy or an unverified page. */
export declare function syncEnvironments(channel: EnvironmentChannel, probe: (plan: EnvironmentPlan) => Promise<EnvironmentProbe>, retryReport?: boolean): Promise<void>;
export declare function startEnvironmentSync(channel: EnvironmentChannel, file: string, pathFor: (id: string) => string | undefined): (() => Promise<void>) & {
    refresh: (probe: (plan: EnvironmentPlan) => Promise<EnvironmentProbe>) => Promise<void>;
};
export {};
