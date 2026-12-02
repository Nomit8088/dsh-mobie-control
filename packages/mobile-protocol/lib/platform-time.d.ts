import { type PlatformResult, type PlatformTimeRequest } from './platform.ts';
import { type TrustKeyset } from './trust-keys.ts';
import { type PlatformTime, type PlatformVerify } from './platform-sign.ts';
export declare const PLATFORM_TIME_PATH: "/api/v1/trust/time";
export declare const PLATFORM_TIME_METHOD: "POST";
export declare const PLATFORM_TIME_MAX_ROUND_TRIP_MS = 10000;
export interface PlatformClockSample {
    bootId: string;
    monotonicMs: number;
    wallClockMs: number;
}
/** Persist high-water and challenge consumption before publishing trust. Anchor is valid only in its boot. */
export interface PlatformTimeAnchor {
    bootId: string;
    monotonicMs: number;
    wallClockMs: number;
    trustedNow: number;
}
export interface PlatformTimeBootstrapContext {
    /** Already trusted out-of-band / pinned HTTPS bootstrap keyset; never sourced from this signed response. */
    keyset: TrustKeyset;
    issuer: string;
    expected: PlatformTimeRequest;
    consumedChallengeIds: readonly string[];
    transport: {
        authenticatedHttps: boolean;
        origin: string;
        redirected: boolean;
    };
    started: PlatformClockSample;
    received: PlatformClockSample;
    lastTrustedNow: number;
    verify: PlatformVerify;
}
/** No trusted clock is required: freshness comes from the exact unpredictable request and bounded local elapsed time. */
export declare function verifyPlatformTimeResponse(value: unknown, context: PlatformTimeBootstrapContext): PlatformResult<{
    anchor: PlatformTimeAnchor;
    time: PlatformTime;
    consumeChallengeId: string;
}>;
/** Missing anchor, reboot, rollback or unproven elapsed => obtain a fresh online challenge response. */
export declare function advancePlatformTime(anchor: PlatformTimeAnchor | null, sample: PlatformClockSample, persistedLastTrustedNow: number): PlatformResult<{
    anchor: PlatformTimeAnchor;
    time: PlatformTime;
}>;
