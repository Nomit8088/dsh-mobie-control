import { PLATFORM_ERROR_CODES, isPlatformBase64url, parseControlOperation, parseHostPolicySnapshot, parseLoginRevocation, parsePhoneInstanceGrant, parsePhoneRegistration, parsePlatformInstance, platformCanonicalJson, platformExact, platformInteger, } from '@dsh-mobile/protocol';
import { PlatformHttpError, requirePlatform, sha256 } from "./platform-common.js";
export class ControlSyncPendingError extends PlatformHttpError {
    constructor() { super('revision/conflict'); }
}
export const sessionInventoryLifetimeMs = 60_000;
export const controlAckWaitMs = 60_000;
export const phoneAliasMaxLength = 128;
export const hostAliasMaxLength = 128;
export const hostIdCheck = (value) => typeof value === 'string' && /^h_[0-9a-f]{32}$/.test(value);
export const prefixedId = (value, prefix) => typeof value === 'string' && value.startsWith(prefix) && isPlatformBase64url(value.slice(prefix.length), 16);
export const digestCheck = (value) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
export function normalizeDisplayAlias(value, maxLength) {
    requirePlatform(typeof value === 'string' && value.length <= maxLength && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value));
    return value.trim() || null;
}
export const increment = (value) => {
    requirePlatform(platformInteger(value + 1), 'authority/unavailable');
    return value + 1;
};
/** Digest the result fields against the original host delivery, before authenticating the ACK body. */
export function controlAckResultDigest(hostId, delivery, result) {
    requirePlatform(result.operationId === delivery.operationId && result.controlCursor === delivery.cursor, 'revision/conflict');
    return sha256(platformCanonicalJson({ hostId, desiredRevision: delivery.desiredRevision, ...result }));
}
export function createControlOperation(actor, input, now) {
    requirePlatform(platformExact(input, {
        operationId: id => prefixedId(id, 'op_'),
        type: value => typeof value === 'string',
        expectedRevision: platformInteger,
        payload: () => true,
    }));
    const { operationId, type, expectedRevision, payload } = input;
    const operation = parseControlOperation({
        operationId, type, expectedRevision, payload, schemaVersion: 1,
        requestedBy: actor, status: 'submitted', requestedAt: now, updatedAt: now, desiredRevision: expectedRevision + 1,
        resultRevision: null, controlCursor: 0, payloadHash: '0'.repeat(64), lastReconciledAt: null, error: null,
    });
    requirePlatform(operation);
    const payloadHash = sha256(platformCanonicalJson({ type: operation.type, payload: operation.payload, expectedRevision }));
    return { ...operation, payloadHash };
}
export function verifyAckShape(ack) {
    requirePlatform(platformExact(ack, {
        operationId: id => prefixedId(id, 'op_'),
        status: status => ['applied', 'blocked', 'failed', 'unknown'].some(s => s === status),
        resultRevision: revision => revision === null || platformInteger(revision),
        controlCursor: platformInteger,
        resultDigest: digestCheck,
        error: error => error === null || PLATFORM_ERROR_CODES.some(code => code === error),
    }));
    requirePlatform((ack.status === 'applied') === (ack.resultRevision !== null)
        && (ack.status === 'blocked' || ack.status === 'failed') === (ack.error !== null));
}
export function parseStoredHost(entity) {
    const host = parsePlatformInstance(JSON.parse(entity));
    requirePlatform(host, 'authority/unavailable');
    return host;
}
export function parseStoredPhone(entity) {
    const phone = parsePhoneRegistration(JSON.parse(entity));
    requirePlatform(phone, 'authority/unavailable');
    return phone;
}
export function parseStoredOperation(body) {
    const operation = parseControlOperation(JSON.parse(body));
    requirePlatform(operation, 'authority/unavailable');
    return operation;
}
export function parseStoredSnapshot(body) {
    const snapshot = parseHostPolicySnapshot(JSON.parse(body));
    requirePlatform(snapshot, 'authority/unavailable');
    return snapshot;
}
export function parseStoredGrant(entity) {
    const grant = parsePhoneInstanceGrant(JSON.parse(entity));
    requirePlatform(grant, 'authority/unavailable');
    return grant;
}
export function parseStoredRevocation(body) {
    const revocation = parseLoginRevocation(JSON.parse(body));
    requirePlatform(revocation, 'authority/unavailable');
    return revocation;
}
export function sqliteGet(store, sql, ...parameters) {
    return store.db.prepare(sql).get(...parameters);
}
export function sqliteAll(store, sql, ...parameters) {
    return store.db.prepare(sql).all(...parameters);
}
export function sqliteRun(store, sql, ...parameters) {
    store.db.prepare(sql).run(...parameters);
}
