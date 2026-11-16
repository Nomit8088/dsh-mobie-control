/**
 * Durable bridge state: host identity, TLS material, devices, bindings and
 * pairing records. Writes are serialized and atomic (tmp file + rename).
 *
 * Security note (P1): the JSON file contains the host Ed25519 private key. It
 * lives under the bridge data directory with best-effort 0600 permissions on
 * POSIX; on Windows the ACL of the user profile is the effective boundary.
 */
import { mkdir, readFile, rename, writeFile, chmod } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  b64urlDecode,
  b64urlEncode,
  nowMs,
  type SignedBindingCertificate,
  type Ed25519Identity,
  parseAccountOwner,
  type AccountOwner,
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

export interface StoredDevice {
  deviceId: string;
  publicKey: string;
  name?: string;
  platform?: string;
  appVersion?: string;
  createdAt: number;
  revokedAt?: number;
}

export interface StoredBinding {
  bindingId: string;
  deviceId: string;
  hostId: string;
  role: "operator";
  authEpoch: number;
  certificateExpiresAt: number;
  authMode: "host-local";
  /** Assigned by the local instance owner, never by a phone or network identity. */
  accountId: string;
  policyRevision: number;
  createdAt: number;
  revokedAt?: number;
}

export type PairingState = "available" | "claiming" | "claimed" | "expired";

export interface StoredPairing {
  codeHash: string;
  state: PairingState;
  createdAt: number;
  expiresAt: number;
  claimId?: string;
  devicePubKey?: string;
  deviceId?: string;
  bindingId?: string;
  claimedAt?: number;
  certificate?: SignedBindingCertificate;
  /** Owner and policy frozen when this one-time code was issued. */
  accountId: string;
  policyRevision: number;
}

export interface StoreData {
  version: typeof STORE_VERSION;
  host: StoredHost;
  tls: StoredTls;
  /** Absent only in a fresh, closed-to-business instance awaiting local setup. */
  owner?: AccountOwner;
  devices: Record<string, StoredDevice>;
  bindings: Record<string, StoredBinding>;
  pairings: Record<string, StoredPairing>;
  hostBootCount: number;
  /**
   * Bridge-owned manual session order per container (docs/shared/protocol.md §5.8.4),
   * keyed by workspaceId or the `__ungrouped__` sentinel, and holding the
   * complete membership order the user dragged into place.
   *
   * DSH's own list is ordered by `updatedAt` and `WorkspaceView.sessionIds`
   * supplies membership rather than display order, so the phone's drag order has
   * no host-side home and lives here instead. Absent in stores written before
   * this feature; readers treat a missing map as "no manual order anywhere".
   * Authorization generation resets preserve this user-owned data.
   */
  manualOrders?: Record<string, string[]>;
  /**
   * Device tool grants (protocol §5.12.4), keyed by grant id. The bridge is
   * the authorization authority: the phone's `device/capabilities` report is
   * advisory and cross-checked against this table. Absent in stores written
   * before the device channel existed — readers treat it as "no grants".
   */
  deviceGrants?: Record<string, StoredDeviceGrant>;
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
      throw new BridgeError("account/schema-upgrade-required", "back up the old instance and explicitly initialize a new account data directory; existing authorization is not imported");
    }
    if (version !== STORE_VERSION) throw new Error("unsupported bridge store version " + String(version));
    if (parsed.owner !== undefined) parsed.owner = parseAccountOwner(parsed.owner);
    // An uninitialized store may expose local setup only, never existing records.
    if (parsed.owner === undefined && (Object.keys(parsed.devices).length > 0 || Object.keys(parsed.bindings).length > 0 || Object.keys(parsed.pairings).length > 0 || Object.keys(parsed.deviceGrants ?? {}).length > 0)) {
      throw new BridgeError("account/not-initialized", "account ownership is missing from a nonempty authorization store");
    }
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
    devices: {},
    bindings: {},
    pairings: {},
    hostBootCount: 0,
  };
}

export function touchHostBoot(data: StoreData): number {
  data.hostBootCount += 1;
  return data.hostBootCount;
}

export { nowMs };
