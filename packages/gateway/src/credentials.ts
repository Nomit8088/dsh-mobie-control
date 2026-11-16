/** Loopback admin token: 32 random bytes, base64url, 0600 next to SQLite. */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmod, lstat, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

export const ADMIN_TOKEN_FILE = "admin.token";

export function generateSecret(): string {
  return randomBytes(32).toString("base64url");
}

function isValidSecret(value: string): boolean {
  return /^[A-Za-z0-9_-]{16,256}$/.test(value);
}

export function timingSafeEqualString(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  if (a.length !== b.length) {
    timingSafeEqual(a, a);
    return false;
  }
  return timingSafeEqual(a, b);
}

export interface SecretFileResult {
  value: string;
  path: string;
  created: boolean;
}

async function loadOrCreateSecret(dataDir: string, fileName: string): Promise<SecretFileResult> {
  await mkdir(dataDir, { recursive: true });
  const path = join(dataDir, fileName);
  try {
    const raw = await readFile(path, "utf8");
    const value = raw.trim();
    if (isValidSecret(value)) return { value, path, created: false };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") throw error;
  }
  const value = generateSecret();
  const tempPath = path + ".tmp";
  await writeFile(tempPath, value + "\n", { encoding: "utf8", mode: 0o600 });
  await rename(tempPath, path);
  try {
    await chmod(path, 0o600);
  } catch {
    // Best effort on Windows.
  }
  return { value, path, created: true };
}

export function loadOrCreateAdminToken(dataDir: string): Promise<SecretFileResult> {
  return loadOrCreateSecret(dataDir, ADMIN_TOKEN_FILE);
}

/** Remove only retired credential entries directly under the configured data root.
 * lstat + unlink never follows a symlink or recursively removes a directory.
 */
export async function removeLegacyWorkerCredential(dataDir: string): Promise<void> {
  if (dataDir === ":memory:") return;
  const root = resolve(dataDir);
  for (const name of ["worker.credential", "worker.credential.tmp"]) {
    const path = join(root, name);
    try {
      const info = await lstat(path);
      if (!info.isFile() && !info.isSymbolicLink()) {
        throw new Error(`legacy-worker-credential-not-file: ${path}`);
      }
      await unlink(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}
