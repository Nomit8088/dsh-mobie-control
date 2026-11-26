import { createHash } from "node:crypto";

/**
 * The stat fields that identify one physical directory.
 *
 * `dev` is kept because old records still embed it, but it is NOT part of the
 * stable identity: on macOS `st_dev` is a mount identifier that is reassigned
 * across reboots and whenever the set of mounted volumes changes. Two boots of
 * the same machine can therefore report a different `dev` for the same
 * directory, which must not look like a different physical domain.
 */
export interface PhysicalDirectoryStat {
  dev: bigint;
  ino: bigint;
  birthtimeNs: bigint;
}

const digest = (parts: readonly string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

/**
 * Stable identity of a directory: inode number plus creation time.
 *
 * A copied or restored tree always gets a new inode and a new creation time, so
 * this still detects a swapped history root. Inode + nanosecond creation time
 * cannot be reproduced by another directory, while `st_dev` is a mount fact and
 * is deliberately excluded. `prefix` keeps the per-consumer domain separation
 * (the catalog also hashes the canonical root path).
 */
export function stableDomainId(stat: PhysicalDirectoryStat, prefix: readonly string[] = []): string {
  return digest([...prefix, String(stat.ino), String(stat.birthtimeNs)]);
}

/** Mount-id space scanned when reconciling a record written before this fix. */
const LEGACY_MOUNT_ID_SPAN = 0x1_0000n;

/**
 * True when `stored` is the legacy identity (which hashed `dev` too) of *this*
 * directory under some mount id. Only the device number may differ: the inode
 * and creation time are part of the hash, so a different directory — or a
 * copied tree — cannot match. Callers that find a match should keep using the
 * stored id, because the platform's signed policy already names it.
 */
export function legacyDomainMatches(
  stored: string,
  stat: PhysicalDirectoryStat,
  prefix: readonly string[] = [],
): boolean {
  const legacy = (dev: bigint) => digest([...prefix, String(dev), String(stat.ino), String(stat.birthtimeNs)]);
  if (legacy(stat.dev) === stored) return true;
  const base = stat.dev & ~(LEGACY_MOUNT_ID_SPAN - 1n);
  for (let low = 0n; low < LEGACY_MOUNT_ID_SPAN; low++) {
    if (legacy(base | low) === stored) return true;
  }
  return false;
}
