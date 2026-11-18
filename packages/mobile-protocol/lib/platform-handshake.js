import { isPlatformBase64url, parseAccountContextV2, parsePlatformSigned, platformExact } from "./platform.js";
import { PLATFORM_REQUIRED_CAPABILITIES } from "./platform-decisions.js";
import { platformDataSnapshot } from "./platform-data.js";
export const PLATFORM_BUSINESS_PROTOCOL = 'mobile/v3';
export const PLATFORM_BUSINESS_PATH = '/mobile/v3';
export const PLATFORM_HANDSHAKE_TIMEOUT_MS = 60_000;
const exact = (value, names) => platformExact(value, Object.fromEntries(names.map(name => [name, () => true]))) ? value : null;
/** Shape validation only. A valid offer is untrusted until lease, host policy and proof verification. */
export function parsePlatformBusinessHandshake(value) {
    try {
        return parseHandshakeSnapshot(platformDataSnapshot(value));
    }
    catch {
        return null;
    }
}
function parseHandshakeSnapshot(value) {
    if (!value || typeof value !== 'object')
        return null;
    const descriptor = Object.getOwnPropertyDescriptor(value, 't');
    if (!descriptor || !Object.hasOwn(descriptor, 'value'))
        return null;
    switch (descriptor.value) {
        case 'platform/offer': {
            const x = exact(value, ['t', 'authorizationSchemaVersion', 'capabilities', 'bindingId', 'connectionNonce', 'lease']);
            if (!x || x.authorizationSchemaVersion !== 1 || !(typeof x.bindingId === 'string' && /^b_[0-9a-f]{32}$/.test(x.bindingId)) || !isPlatformBase64url(x.connectionNonce, 32))
                return null;
            // Inspect array descriptors before copying, without invoking accessors or sparse element hooks.
            if (!Array.isArray(x.capabilities) || Object.getPrototypeOf(x.capabilities) !== Array.prototype || x.capabilities.length > 128 || Reflect.ownKeys(x.capabilities).length !== x.capabilities.length + 1)
                return null;
            const capabilities = [];
            for (let i = 0; i < x.capabilities.length; i++) {
                const d = Object.getOwnPropertyDescriptor(x.capabilities, String(i));
                if (!d || !Object.hasOwn(d, 'value') || !d.enumerable || typeof d.value !== 'string' || !/^[a-z][a-z0-9/-]{0,127}$/.test(d.value))
                    return null;
                capabilities.push(d.value);
            }
            if (new Set(capabilities).size !== capabilities.length || !PLATFORM_REQUIRED_CAPABILITIES.every(c => capabilities.includes(c)))
                return null;
            const lease = parsePlatformSigned(x.lease);
            return lease?.purpose === 'business-lease' ? { t: 'platform/offer', authorizationSchemaVersion: 1, capabilities, bindingId: x.bindingId, connectionNonce: x.connectionNonce, lease } : null;
        }
        case 'platform/challenge':
        case 'platform/hello': {
            const x = exact(value, ['t', 'proof']);
            if (!x)
                return null;
            const proof = parsePlatformSigned(x.proof);
            if (!proof || (proof.purpose !== 'host-proof' && proof.purpose !== 'app-proof') || proof.payload.challenge.purpose !== 'business-handshake')
                return null;
            if (x.t === 'platform/challenge' && proof.purpose === 'host-proof' && proof.audience.kind === 'device')
                return { t: 'platform/challenge', proof };
            if (x.t === 'platform/hello' && proof.purpose === 'app-proof' && proof.audience.kind === 'host')
                return { t: 'platform/hello', proof };
            return null;
        }
        case 'platform/accepted': {
            const x = exact(value, ['t', 'context']);
            if (!x)
                return null;
            const context = parseAccountContextV2(x.context);
            return context ? { t: 'platform/accepted', context } : null;
        }
        case 'platform/rejected': {
            const x = exact(value, ['t', 'code']);
            if (!x || !['protocol/incompatible', 'auth/invalid', 'auth/expired', 'permission/denied', 'authority/unavailable'].includes(x.code))
                return null;
            return { t: 'platform/rejected', code: x.code };
        }
        default: return null;
    }
}
