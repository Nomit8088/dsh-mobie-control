import { b64urlDecode } from "./util.js";
import { PLATFORM_CLOCK_TOLERANCE_MS, parsePlatformSigned, parsePlatformTimeRequest, platformInteger } from "./platform.js";
import { authorizeTrustKey, parseTrustKeyset } from "./trust-keys.js";
import { platformCanonicalJson, platformSigningBytes } from "./platform-sign.js";
export const PLATFORM_TIME_PATH = '/api/v1/trust/time';
export const PLATFORM_TIME_METHOD = 'POST';
export const PLATFORM_TIME_MAX_ROUND_TRIP_MS = 10_000;
const sampleValid = (s) => typeof s.bootId === 'string' && s.bootId.length > 0
    && platformInteger(s.monotonicMs) && platformInteger(s.wallClockMs);
/** No trusted clock is required: freshness comes from the exact unpredictable request and bounded local elapsed time. */
export function verifyPlatformTimeResponse(value, context) {
    try {
        const signed = parsePlatformSigned(value), request = parsePlatformTimeRequest(context.expected), keys = parseTrustKeyset(context.keyset);
        if (!signed || !request || !keys || !platformInteger(context.lastTrustedNow) || !sampleValid(context.started) || !sampleValid(context.received))
            return { ok: false, error: 'request/invalid' };
        if (signed.purpose !== 'platform-time')
            return { ok: false, error: 'auth/purpose' };
        if (signed.issuer !== context.issuer || keys.issuer !== context.issuer)
            return { ok: false, error: 'auth/issuer' };
        if (!context.transport.authenticatedHttps || context.transport.redirected || context.transport.origin !== request.origin
            || platformCanonicalJson(request) !== platformCanonicalJson(signed.payload.request)
            || platformCanonicalJson(signed.audience) !== platformCanonicalJson(request.audience))
            return { ok: false, error: 'auth/invalid' };
        if (context.consumedChallengeIds.includes(request.challengeId))
            return { ok: false, error: 'auth/replay' };
        const elapsed = context.received.monotonicMs - context.started.monotonicMs;
        if (context.started.bootId !== context.received.bootId || elapsed < 0 || elapsed > PLATFORM_TIME_MAX_ROUND_TRIP_MS
            || context.started.wallClockMs - context.received.wallClockMs > PLATFORM_CLOCK_TOLERANCE_MS)
            return { ok: false, error: 'auth/time-untrusted' };
        const p = signed.payload, now = Math.max(p.serverTime + elapsed, context.received.wallClockMs);
        // Conservative round-trip upper bound: fail closed a little early, never extend an authorization.
        if (!Number.isSafeInteger(now) || p.serverTime < context.lastTrustedNow || now >= p.expiresAt)
            return { ok: false, error: 'auth/time-untrusted' };
        // The key rule is evaluated at the candidate trusted instant derived from this very response.
        const authorized = authorizeTrustKey(keys, signed.kid, 'platform-time', p, { trusted: true, now, lastTrustedNow: context.lastTrustedNow });
        if (!authorized.ok)
            return { ok: false, error: authorized.error === 'auth/expired' ? 'auth/time-untrusted' : authorized.error };
        const key = authorized.key;
        if (!context.verify(b64urlDecode(key.publicKey), platformSigningBytes(signed), b64urlDecode(signed.signature)))
            return { ok: false, error: 'auth/invalid' };
        const anchor = { bootId: context.received.bootId, monotonicMs: context.received.monotonicMs, wallClockMs: context.received.wallClockMs, trustedNow: now };
        return { ok: true, value: { anchor, time: { trusted: true, now, lastTrustedNow: now }, consumeChallengeId: request.challengeId } };
    }
    catch {
        return { ok: false, error: 'auth/invalid' };
    }
}
/** Missing anchor, reboot, rollback or unproven elapsed => obtain a fresh online challenge response. */
export function advancePlatformTime(anchor, sample, persistedLastTrustedNow) {
    if (!anchor || !sampleValid(sample) || !platformInteger(persistedLastTrustedNow) || !platformInteger(anchor.trustedNow)
        || !platformInteger(anchor.monotonicMs) || !platformInteger(anchor.wallClockMs) || anchor.trustedNow !== persistedLastTrustedNow
        || anchor.bootId !== sample.bootId || sample.monotonicMs < anchor.monotonicMs
        || anchor.wallClockMs - sample.wallClockMs > PLATFORM_CLOCK_TOLERANCE_MS)
        return { ok: false, error: 'auth/time-untrusted' };
    // Subtract clocks first: adding a large monotonic value to UTC can round before subtraction.
    const elapsed = sample.monotonicMs - anchor.monotonicMs;
    const projected = anchor.trustedNow + elapsed;
    if (!platformInteger(elapsed) || !platformInteger(projected))
        return { ok: false, error: 'auth/time-untrusted' };
    const now = Math.max(projected, sample.wallClockMs);
    if (!platformInteger(now) || now < persistedLastTrustedNow)
        return { ok: false, error: 'auth/time-untrusted' };
    return { ok: true, value: { anchor: { ...sample, trustedNow: now, wallClockMs: Math.max(sample.wallClockMs, anchor.wallClockMs) },
            time: { trusted: true, now, lastTrustedNow: persistedLastTrustedNow } } };
}
