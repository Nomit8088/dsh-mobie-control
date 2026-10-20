/**
 * Gateway operator secrets: admin token (loopback management) and worker
 * credential (uplink enroll). Same persistence model as the bridge admin token:
 * 32 random bytes, base64url, 0600 file next to the SQLite database.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const ADMIN_TOKEN_FILE = "admin.token";
export const WORKER_CREDENTIAL_FILE = "worker.credential";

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

export function loadOrCreateWorkerCredential(dataDir: string): Promise<SecretFileResult> {
  return loadOrCreateSecret(dataDir, WORKER_CREDENTIAL_FILE);
}
