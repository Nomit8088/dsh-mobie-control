/**
 * Durable bridge state: host identity, TLS material, manual session order,
 * and device grants. Writes are serialized and atomic (tmp file + rename).
 */
import { mkdir, readFile, rename, writeFile, chmod } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  b64urlDecode,
  b64urlEncode,
  nowMs,
  type Ed25519Identity,
  BridgeError,
} from "@dsh-mobile/protocol";
import type { TlsMaterial } from "./types.ts";

export const STORE_VERSION = 3;

export interface StoredHost {
  hostId: string;
  hostName: string;
  publicKey: string;
  privateKey: string;
  createdAt: number;
}

export type StoredTls = TlsMaterial;

export interface StoreData {
  version: typeof STORE_VERSION;
  host: StoredHost;
  tls: StoredTls;
  hostBootCount: number;
  /**
   * Bridge-owned manual session order per container (docs/shared/protocol.md §5.8.4),
   * keyed by workspaceId or the `__ungrouped__` sentinel.
   */
  manualOrders?: Record<string, string[]>;
  /** Device tool grants (protocol §5.12.4), keyed by grant id. */
  deviceGrants?: Record<string, StoredDeviceGrant>;
  /** Legacy fields tolerated when reading existing host bridge-state.json files. */
  owner?: unknown;
  devices?: Record<string, unknown>;
  bindings?: Record<string, unknown>;
  pairings?: Record<string, unknown>;
}

/** One user-issued device scope authorization (bridge-side truth). */
export interface StoredDeviceGrant {
  grantId: string;
  bindingId: string;
  deviceId: string;
  /** Tool class, e.g. `fs.read`, `media.search`, `calendar.read`. */
  toolId: string;
  /** Scope expression, e.g. `fs.read:/DCIM`. */
  scope: string;
  grantedAt: number;
  /** Absent = until revoked. */
  expiresAt?: number;
  grantedBy: "phone" | "desktop";
  /** Grant is void once the binding's epoch moves past this value. */
  authEpoch: number;
}

export interface StoreOptions {
  dataDir: string;
}

export class BridgeStore {
  readonly dataDir: string;
  readonly filePath: string;
  private data: StoreData | undefined;
  private chain: Promise<void> = Promise.resolve();

  constructor(options: StoreOptions) {
    this.dataDir = options.dataDir;
    this.filePath = join(options.dataDir, "bridge-state.json");
  }

  async load(): Promise<StoreData> {
    if (this.data !== undefined) return this.data;
    let raw: string;
    try {
      raw = await readFile(this.filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      throw new Error("bridge store does not exist; initialize it first");
    }
    const parsed = JSON.parse(raw) as StoreData;
    const version: number = parsed.version;
    if (version === 1 || version === 2) {
      throw new BridgeError("account/schema-upgrade-required", "back up the old instance and explicitly initialize a new account data directory");
    }
    if (version !== STORE_VERSION) throw new Error("unsupported bridge store version " + String(version));
    this.data = parsed;
    return parsed;
  }

  /** Create a fresh store file when absent. */
  async initialize(data: StoreData): Promise<void> {
    await mkdir(this.dataDir, { recursive: true });
    await this.writeData(data);
    this.data = data;
  }

  get current(): StoreData {
    if (this.data === undefined) throw new Error("bridge store not loaded");
    return this.data;
  }

  /** Serialize one read-modify-write mutation and flush atomically. */
  async mutate<T>(mutator: (data: StoreData) => T): Promise<T> {
    const run = this.chain.then(async () => {
      const data = structuredClone(this.current);
      const result = mutator(data);
      await this.writeData(data);
      this.data = data;
      return result;
    });
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async flush(): Promise<void> {
    await this.writeData(this.current);
  }

  private async writeData(data: StoreData): Promise<void> {
    const text = JSON.stringify(data, null, 2) + "\n";
    const tempPath = this.filePath + ".tmp";
    await mkdir(dirname(this.filePath), { recursive: true });
    await writeFile(tempPath, text, "utf8");
    await rename(tempPath, this.filePath);
    try {
      await chmod(this.filePath, 0o600);
    } catch {
      // Best effort on platforms without POSIX modes.
    }
  }
}

export function identityFromStored(host: StoredHost): Ed25519Identity {
  return { publicKey: b64urlDecode(host.publicKey), privateKey: b64urlDecode(host.privateKey) };
}

export function storedIdentity(publicKey: Uint8Array, privateKey: Uint8Array): { publicKey: string; privateKey: string } {
  return { publicKey: b64urlEncode(publicKey), privateKey: b64urlEncode(privateKey) };
}

export function newStoreData(input: {
  host: StoredHost;
  tls: StoredTls;
}): StoreData {
  return {
    version: STORE_VERSION,
    host: input.host,
    tls: input.tls,
    hostBootCount: 0,
  };
}

export function touchHostBoot(data: StoreData): number {
  data.hostBootCount += 1;
  return data.hostBootCount;
}

export { nowMs };
