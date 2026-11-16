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
import { b64urlDecode, b64urlEncode, nowMs, } from "@dsh-mobile/protocol";
export const STORE_VERSION = 2;
export class BridgeStore {
    dataDir;
    filePath;
    data;
    chain = Promise.resolve();
    constructor(options) {
        this.dataDir = options.dataDir;
        this.filePath = join(options.dataDir, "bridge-state.json");
    }
    async load() {
        if (this.data !== undefined)
            return this.data;
        let raw;
        try {
            raw = await readFile(this.filePath, "utf8");
        }
        catch (error) {
            if (error.code !== "ENOENT")
                throw error;
            throw new Error("bridge store does not exist; initialize it first");
        }
        const parsed = JSON.parse(raw);
        const version = parsed.version;
        if (version !== 1 && version !== STORE_VERSION)
            throw new Error("unsupported bridge store version " + String(version));
        if (version === 1) {
            // The v1 signatures and authorization records are intentionally invalid
            // in v2. Preserve host/TLS identity and user-owned ordering only.
            const reset = {
                version: STORE_VERSION, host: parsed.host, tls: parsed.tls,
                hostBootCount: parsed.hostBootCount, manualOrders: parsed.manualOrders,
                devices: {}, bindings: {}, pairings: {}, deviceGrants: {},
            };
            await this.writeData(reset);
            this.data = reset;
            return reset;
        }
        this.data = parsed;
        return parsed;
    }
    /** Create a fresh store file when absent. */
    async initialize(data) {
        await mkdir(this.dataDir, { recursive: true });
        await this.writeData(data);
        this.data = data;
    }
    get current() {
        if (this.data === undefined)
            throw new Error("bridge store not loaded");
        return this.data;
    }
    /** Serialize one read-modify-write mutation and flush atomically. */
    async mutate(mutator) {
        const run = this.chain.then(async () => {
            const data = structuredClone(this.current);
            const result = mutator(data);
            await this.writeData(data);
            this.data = data;
            return result;
        });
        this.chain = run.then(() => undefined, () => undefined);
        return run;
    }
    async flush() {
        await this.writeData(this.current);
    }
    async writeData(data) {
        const text = JSON.stringify(data, null, 2) + "\n";
        const tempPath = this.filePath + ".tmp";
        await mkdir(dirname(this.filePath), { recursive: true });
        await writeFile(tempPath, text, "utf8");
        await rename(tempPath, this.filePath);
        try {
            await chmod(this.filePath, 0o600);
        }
        catch {
            // Best effort on platforms without POSIX modes.
        }
    }
}
export function identityFromStored(host) {
    return { publicKey: b64urlDecode(host.publicKey), privateKey: b64urlDecode(host.privateKey) };
}
export function storedIdentity(publicKey, privateKey) {
    return { publicKey: b64urlEncode(publicKey), privateKey: b64urlEncode(privateKey) };
}
export function newStoreData(input) {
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
export function touchHostBoot(data) {
    data.hostBootCount += 1;
    return data.hostBootCount;
}
export { nowMs };
