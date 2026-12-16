/**
 * P8 setup occupancy → P5 host resource claims adapter. P5's TaskResourceClaims stays the only host-wide
 * ledger: the adapter turns a setup claim into one exclusive TaskResourceRequest with `ownerRunId` set to
 * the setup run id, so a setup run and a managed development task see each other in the same ledger.
 * No second lock, table or ledger is created.
 */
import { realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, relative, sep } from 'node:path';
function contains(parent, child) {
    const suffix = relative(parent.normalize().toLowerCase(), child.normalize().toLowerCase());
    return !isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith(`..${sep}`);
}
/** Canonical path when it exists (same value space as TaskResourceClaims.canonical), raw otherwise. */
function canonicalPath(path) {
    try {
        return realpathSync.native(path);
    }
    catch {
        return path;
    }
}
function identityChain(path) {
    try {
        const out = [];
        let cursor = canonicalPath(path);
        for (;;) {
            const stat = statSync(cursor, { bigint: true });
            if (!stat.ino)
                return null;
            out.push(`${stat.dev}:${stat.ino}`);
            const parent = dirname(cursor);
            if (parent === cursor)
                break;
            cursor = parent;
        }
        return out;
    }
    catch {
        return null;
    }
}
/** Same structural overlap the P5 ledger uses for claim conflicts: path containment (including mount
 *  aliases through the dev:ino ancestor chain), port equality and same-kind logical id equality.
 *  The ledger's acquire remains the authoritative check. */
export function setupTaskResourceOverlap(a, b) {
    if ('path' in a && 'path' in b) {
        const left = canonicalPath(a.path), right = canonicalPath(b.path);
        if (left.toLowerCase() === right.toLowerCase() || contains(left, right) || contains(right, left))
            return true;
        const l = identityChain(left), r = identityChain(right);
        return !!l && !!r && (l.includes(r[0]) || r.includes(l[0]));
    }
    if ('port' in a && 'port' in b)
        return a.port === b.port;
    if ('id' in a && 'id' in b)
        return a.kind === b.kind && a.id.toLowerCase() === b.id.toLowerCase();
    return false;
}
function resourceKey(r) {
    if ('path' in r)
        return JSON.stringify([r.kind, canonicalPath(r.path).toLowerCase()]);
    if ('port' in r)
        return JSON.stringify([r.kind, r.port]);
    return JSON.stringify([r.kind, r.id.toLowerCase()]);
}
/** The TaskResource set for a claim: explicit host identities first, then a dependency alias per opaque key.
 *  `null` when the set has no directory identity (TaskResourceClaims.normalize would reject it → unknown). */
function claimResources(resources, shared = []) {
    const out = new Map();
    for (const r of resources) {
        const task = r.task ?? { kind: 'dependency', id: r.key };
        out.set(resourceKey(task), task);
    }
    for (const r of shared)
        out.set(resourceKey(r), r);
    const list = [...out.values()];
    return list.some(r => r.kind === 'directory') ? list : null;
}
function sameResourceSet(a, b) {
    if (a.length !== b.length)
        return false;
    const keys = new Set(a.map(resourceKey));
    return new Set(b.map(resourceKey)).size === keys.size && b.every(r => keys.has(resourceKey(r)));
}
export function createTaskResourceClaimsOccupancy(options) {
    const { ledger } = options;
    return {
        async acquire(claim) {
            const owner = claim.owner ?? options.owner;
            if (!owner)
                return { state: 'unknown' };
            let shared = [];
            try {
                const extra = options.sharedResources?.(claim);
                if (extra === null)
                    return { state: 'unknown' };
                shared = [...(extra ?? []), ...(claim.shared ?? [])];
            }
            catch {
                return { state: 'unknown' };
            }
            const resources = claimResources(claim.resources, shared);
            if (!resources)
                return { state: 'unknown' };
            try {
                // A claim left by an interrupted attempt of this same run is adopted, never granted twice: its
                // ownerRunId is the run id. Without this a crash would leave the ledger row and block the run forever.
                const held = ledger.active().find(c => c.ownerRunId === claim.runId);
                let handle;
                if (held) {
                    if (held.owner !== owner || !sameResourceSet(held.resources, resources))
                        return { state: 'unknown' };
                    handle = held;
                }
                else {
                    const result = ledger.acquire({ owner, taskId: claim.runId, ownerRunId: claim.runId, resources });
                    if (result.state !== 'acquired')
                        return result.state === 'waiting' ? { state: 'busy' } : { state: 'unknown' };
                    handle = result.claim;
                }
                const claimHandle = handle;
                let released = false;
                return {
                    state: 'acquired',
                    release: async () => {
                        if (released)
                            return;
                        const out = ledger.release(claimHandle);
                        if (out.state !== 'released')
                            throw new Error(`setup occupancy release: ${out.state}`);
                        released = true;
                    },
                };
            }
            catch {
                return { state: 'unknown' };
            }
        },
        async peek(resources, context) {
            try {
                const extra = options.sharedResources?.({ runId: context?.runId ?? '', resources });
                if (extra === null)
                    return 'unknown';
                const tasks = claimResources(resources, extra ?? []);
                if (!tasks)
                    return 'unknown';
                for (const active of ledger.active()) {
                    // An interrupted run can still own a previous mapping. Only acquire may adopt its exact claim.
                    if (context?.runId && active.ownerRunId === context.runId)
                        return 'busy';
                    for (const a of tasks)
                        for (const b of active.resources)
                            if (setupTaskResourceOverlap(a, b))
                                return 'busy';
                }
                return 'free';
            }
            catch {
                return 'unknown';
            }
        },
    };
}
