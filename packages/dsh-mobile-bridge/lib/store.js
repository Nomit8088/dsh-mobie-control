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
export const STORE_VERSION = 1;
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
        try {
            const raw = await readFile(this.filePath, "utf8");
            const parsed = JSON.parse(raw);
            if (parsed.version !== STORE_VERSION)
                throw new Error("unsupported bridge store version " + String(parsed.version));
            this.data = parsed;
            return parsed;
        }
        catch (error) {
            const code = error.code;
            if (code !== "ENOENT")
                throw error;
            throw new Error("bridge store does not exist; initialize it first");
        }
    }
    /** Create a fresh store file when absent. */
    async initialize(data) {
        await mkdir(this.dataDir, { recursive: true });
        this.data = data;
        await this.flush();
    }
    get current() {
        if (this.data === undefined)
            throw new Error("bridge store not loaded");
        return this.data;
    }
    /** Serialize one read-modify-write mutation and flush atomically. */
    async mutate(mutator) {
        const run = this.chain.then(async () => {
            const data = this.current;
            const result = mutator(data);
            await this.flush();
            return result;
        });
        this.chain = run.then(() => undefined, () => undefined);
        return run;
    }
    async flush() {
        const data = this.current;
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
