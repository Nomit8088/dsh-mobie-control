import { isPlatformBase64url, parsePlatformSigned } from "./platform.js";
import { utf8 } from "./util.js";
export const CAP_NAS = 'nas/read/v1';
export const PLATFORM_NAS_REPORT_PATH = '/api/v1/bridge/nas/report';
export const PLATFORM_NAS_AUTHORIZE_PATH = '/api/v1/bridge/nas/authorize';
export const NAS_LIMITS = { resources: 32, entries: 200, pathBytes: 2048, depth: 16, chunkBytes: 65_536, fileBytes: 20 * 1024 * 1024 };
function object(value, required, optional = []) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        return null;
    const row = value;
    return required.every(key => Object.hasOwn(row, key)) && Object.keys(row).every(key => required.includes(key) || optional.includes(key)) ? row : null;
}
const integer = (value, max) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max;
export const isNasResourceId = (value) => typeof value === 'string' && value.startsWith('nas_') && isPlatformBase64url(value.slice(4), 16);
export const isNasDisplayName = (value) => typeof value === 'string'
    && value.length > 0 && value.length <= 128 && value === value.trim() && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value);
export const isNasPathSegment = (value) => typeof value === 'string'
    && value.length > 0 && value.length <= 255 && value !== '.' && value !== '..'
    && !/[\\/:*?"<>|\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(value) && !/[. ]$/.test(value)
    && !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(value);
function isPath(value) {
    return Array.isArray(value) && value.length <= NAS_LIMITS.depth && value.every(isNasPathSegment)
        && utf8(value.join('/')).length <= NAS_LIMITS.pathBytes;
}
const isVersion = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export function parseNasTarget(value) {
    const row = object(value, ['resourceId', 'path']);
    return row && isNasResourceId(row.resourceId) && isPath(row.path) ? { resourceId: row.resourceId, path: row.path } : null;
}
export function parseNasReadRequest(value) {
    const row = object(value, ['resourceId', 'path', 'offset', 'length'], ['version']);
    if (!row || !isNasResourceId(row.resourceId) || !isPath(row.path) || !row.path.length
        || !integer(row.offset, NAS_LIMITS.fileBytes) || !integer(row.length, NAS_LIMITS.chunkBytes) || row.length < 1
        || (row.version === undefined ? row.offset !== 0 : !isVersion(row.version)))
        return null;
    return { resourceId: row.resourceId, path: row.path, offset: row.offset, length: row.length,
        ...(isVersion(row.version) ? { version: row.version } : {}) };
}
export function parseNasReport(value) {
    const row = object(value, ['resources']);
    if (!row || !Array.isArray(row.resources) || row.resources.length > NAS_LIMITS.resources)
        return null;
    const resources = [];
    const ids = new Set();
    for (const item of row.resources) {
        const entry = object(item, ['resourceId', 'readable']);
        if (!entry || !isNasResourceId(entry.resourceId) || typeof entry.readable !== 'boolean' || ids.has(entry.resourceId))
            return null;
        ids.add(entry.resourceId);
        resources.push({ resourceId: entry.resourceId, readable: entry.readable });
    }
    return { resources };
}
export function parseNasAuthorization(value) {
    const row = object(value, ['lease', 'resourceId']);
    if (!row || (row.resourceId !== null && !isNasResourceId(row.resourceId)))
        return null;
    const lease = parsePlatformSigned(row.lease);
    return lease?.purpose === 'business-lease' ? { lease, resourceId: row.resourceId } : null;
}
export function parseNasListResponse(value) {
    const row = object(value, ['resources']);
    if (!row || !Array.isArray(row.resources) || row.resources.length > NAS_LIMITS.resources)
        return null;
    const resources = [];
    const ids = new Set();
    for (const item of row.resources) {
        const entry = object(item, ['resourceId', 'displayName']);
        if (!entry || !isNasResourceId(entry.resourceId) || !isNasDisplayName(entry.displayName) || ids.has(entry.resourceId))
            return null;
        ids.add(entry.resourceId);
        resources.push({ resourceId: entry.resourceId, displayName: entry.displayName });
    }
    return { resources };
}
export function parseNasDirectoryResponse(value) {
    const row = object(value, ['entries', 'truncated']);
    if (!row || !Array.isArray(row.entries) || row.entries.length > NAS_LIMITS.entries || typeof row.truncated !== 'boolean')
        return null;
    const entries = [];
    const names = new Set();
    for (const item of row.entries) {
        const entry = object(item, ['name', 'kind', 'size']);
        if (!entry || !isNasPathSegment(entry.name) || names.has(entry.name))
            return null;
        if (entry.kind === 'directory' && entry.size === null)
            entries.push({ name: entry.name, kind: entry.kind, size: null });
        else if (entry.kind === 'file' && integer(entry.size, Number.MAX_SAFE_INTEGER))
            entries.push({ name: entry.name, kind: entry.kind, size: entry.size });
        else
            return null;
        names.add(entry.name);
    }
    return { entries, truncated: row.truncated };
}
export function parseNasReadResponse(value) {
    const row = object(value, ['bytesBase64', 'offset', 'size', 'version']);
    if (!row || !integer(row.size, NAS_LIMITS.fileBytes) || !integer(row.offset, row.size) || !isVersion(row.version)
        || typeof row.bytesBase64 !== 'string' || row.bytesBase64.length > 4 * Math.ceil(NAS_LIMITS.chunkBytes / 3)
        || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(row.bytesBase64))
        return null;
    const bytes = row.bytesBase64.length * 3 / 4 - (row.bytesBase64.endsWith('==') ? 2 : row.bytesBase64.endsWith('=') ? 1 : 0);
    return bytes <= NAS_LIMITS.chunkBytes && bytes <= row.size - row.offset && (bytes > 0 || row.offset === row.size)
        ? { bytesBase64: row.bytesBase64, offset: row.offset, size: row.size, version: row.version } : null;
}
