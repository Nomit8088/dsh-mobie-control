import { createHash, randomBytes } from 'node:crypto';
import { BOT_KEYSET_UPGRADE_REQUIRED_CODE } from '@dsh-mobile/protocol';
const errorStatus = {
    'request/invalid': 400, 'request/too-large': 413,
    'permission/denied': 403, 'device/not-approved': 403, 'resource/not-found': 404,
    'revision/conflict': 409, 'operation/conflict': 409, 'instance/mode-blocked': 409,
    'account/last-admin': 409, 'rate/limited': 429, 'authority/unavailable': 503,
    'overlay/already-enrolled': 409, 'overlay/mismatch': 409, 'overlay/unavailable': 503,
    'auth/time-untrusted': 503, 'trust/rollback': 503, 'trust/key-conflict': 503, 'trust/stale': 503,
    'authority/signing-unavailable': 503,
    [BOT_KEYSET_UPGRADE_REQUIRED_CODE]: 503,
    'bot/personal-limit': 409, 'bot/personal-unavailable': 503,
};
export class PlatformHttpError extends Error {
    status;
    code;
    constructor(code, status = errorStatus[code] ?? 401) {
        super(code);
        this.code = code;
        this.status = status;
    }
}
export class LeasePermissionError extends PlatformHttpError {
    reason;
    constructor(reason) {
        super('permission/denied');
        this.reason = reason;
    }
}
export function platformId(prefix) {
    return prefix + randomBytes(16).toString('base64url');
}
export function sha256(value) {
    return createHash('sha256').update(value).digest('hex');
}
export function requirePlatform(condition, code = 'request/invalid') {
    if (!condition)
        throw new PlatformHttpError(code);
}
