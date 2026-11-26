import { createHash } from "node:crypto";
const digest = (parts) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
/**
 * Stable identity of a directory: inode number plus creation time.
 *
 * A copied or restored tree always gets a new inode and a new creation time, so
 * this still detects a swapped history root. Inode + nanosecond creation time
 * cannot be reproduced by another directory, while `st_dev` is a mount fact and
 * is deliberately excluded. `prefix` keeps the per-consumer domain separation
 * (the catalog also hashes the canonical root path).
 */
export function stableDomainId(stat, prefix = []) {
    return digest([...prefix, String(stat.ino), String(stat.birthtimeNs)]);
}
/** Mount-id space scanned when reconciling a record written before this fix. */
const LEGACY_MOUNT_ID_SPAN = 0x10000n;
/**
 * True when `stored` is the legacy identity (which hashed `dev` too) of *this*
 * directory under some mount id. Only the device number may differ: the inode
 * and creation time are part of the hash, so a different directory — or a
 * copied tree — cannot match. Callers that find a match should keep using the
 * stored id, because the platform's signed policy already names it.
 */
export function legacyDomainMatches(stored, stat, prefix = []) {
    const legacy = (dev) => digest([...prefix, String(dev), String(stat.ino), String(stat.birthtimeNs)]);
    if (legacy(stat.dev) === stored)
        return true;
    const base = stat.dev & ~(LEGACY_MOUNT_ID_SPAN - 1n);
    for (let low = 0n; low < LEGACY_MOUNT_ID_SPAN; low++) {
        if (legacy(base | low) === stored)
            return true;
    }
    return false;
}
