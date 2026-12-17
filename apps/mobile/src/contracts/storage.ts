/**
 * Persistent storage contract. Android uses expo-secure-store (Keystore-backed
 * encryption) for host bindings + certificates; tests use an in-memory store.
 * Never store the device private key here when the native signer is used — the
 * key lives in the Android Keystore and never leaves it.
 */

export interface KeyValueStore {
  commitDispatchLocks?(oldRaw: string | null, oldGuard: string | null, raw: string, digest: string): Promise<void>;
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
  /** List keys with a prefix (used for per-host partitions). */
  keys(prefix?: string): Promise<string[]>;
}
