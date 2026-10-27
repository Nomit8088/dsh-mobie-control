/**
 * Admin bearer token for the loopback admin API (docs/archive/design/security-v1-draft.md §17.2).
 *
 * Stored next to the bridge state at `<dataDir>/admin.token`:
 *   - 32 random bytes, base64url without padding (43 chars), one trailing "\n";
 *   - created on first start, then reused across restarts so an open browser tab
 *     and the CLI/probe clients keep working;
 *   - written atomically (tmp + rename) with POSIX 0600. On Windows `chmod` is a
 *     no-op, so the effective boundary is the user-profile ACL — same best-effort
 *     model as bridge-state.json (store.ts).
 *
 * Rotation: delete the file while the bridge is stopped; the next start mints a
 * new token. There is deliberately no admin endpoint that rotates it, because a
 * token that can be rotated over the network is a token that can be locked out.
 */
import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const ADMIN_TOKEN_FILE = "admin.token";

/** 32 bytes of CSPRNG output, base64url without padding (43 characters). */
export function generateAdminToken(): string {
  return randomBytes(32).toString("base64url");
}

function isValidToken(value: string): boolean {
  // base64url alphabet only; 43 chars is the canonical 32-byte length, but accept
  // any sane length so a hand-provisioned token keeps working.
  return /^[A-Za-z0-9_-]{16,256}$/.test(value);
}

export interface AdminTokenResult {
  token: string;
  path: string;
  /** True when this call minted a fresh token (first start or corrupt file). */
  created: boolean;
}

/**
 * Read `<dataDir>/admin.token`, creating it when absent or unusable.
 * A corrupt/blank file is replaced rather than trusted.
 */
export async function loadOrCreateAdminToken(dataDir: string): Promise<AdminTokenResult> {
  await mkdir(dataDir, { recursive: true });
  const path = join(dataDir, ADMIN_TOKEN_FILE);
  try {
    const raw = await readFile(path, "utf8");
    const token = raw.trim();
    if (isValidToken(token)) return { token, path, created: false };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") throw error;
  }
  const token = generateAdminToken();
  const tempPath = path + ".tmp";
  await writeFile(tempPath, token + "\n", { encoding: "utf8", mode: 0o600 });
  await rename(tempPath, path);
  try {
    await chmod(path, 0o600);
  } catch {
    // Best effort on platforms without POSIX modes (Windows: user-profile ACL).
  }
  return { token, path, created: true };
}
