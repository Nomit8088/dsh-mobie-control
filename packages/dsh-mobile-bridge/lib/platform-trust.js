/**
 * Bridge platform trust store.
 *
 * Responsibilities, all "stop new authorization on any anomaly" biased:
 *   - pin the platform ROOT on first contact, only from the explicitly configured
 *     HTTPS public platform origin and only for the configured platformId;
 *   - apply newer root-signed trust bundles (`applyTrustBundle`). A document that
 *     expired while the bridge was offline never blocks recovery: the next bundle
 *     is verified by the root, not by the old document;
 *   - persist the trust state and a trusted-time anchor across boot;
 *   - reject a future schema version before any write. A corrupt body halts;
 *     only a root-signed key rewrite / chain fork (`trust/key-conflict`) halts at
 *     runtime. Stale documents, bad responses and rollbacks are rejected and
 *     retried, never halted.
 *
 * Schema 1 (single-key keysets) is migrated by dropping the old trust and
 * re-pinning the root on the next refresh; the time high-water is kept.
 */
import { readFileSync } from "node:fs";
import { isPublicPlatformOrigin, applyTrustBundle, bootstrapTrust, parseTrustState, trustEffectiveKeyset, } from "@dsh-mobile/protocol";
import { durableWriteFile } from "./platform-authority.js";
export const TRUST_SCHEMA_VERSION = 2;
const LEGACY_TRUST_SCHEMA_VERSION = 1;
export class TrustSchemaError extends Error {
    constructor(message) {
        super(message);
        this.name = "TrustSchemaError";
    }
}
export class TrustHaltedError extends Error {
    constructor(message) {
        super(message);
        this.name = "TrustHaltedError";
    }
}
export function isTrustedServeOrigin(origin) {
    return isPublicPlatformOrigin(origin);
}
export class PlatformTrustStore {
    filePath;
    origin;
    platformId;
    durability;
    now;
    data;
    loaded = false;
    constructor(options) {
        if (!isTrustedServeOrigin(options.origin)) {
            throw new TrustSchemaError("trust: first key requires an explicit canonical public HTTPS DNS origin");
        }
        this.filePath = options.filePath;
        this.origin = options.origin;
        this.platformId = options.platformId;
        this.now = options.now ?? Date.now;
        this.durability = { fileFsync: true, atomicRename: true, dirFsync: false };
        this.data = this.empty();
    }
    empty() {
        return {
            schemaVersion: TRUST_SCHEMA_VERSION,
            origin: this.origin,
            platformId: this.platformId,
            trust: null,
            timeAnchor: null,
            lastTrustedNow: 0,
            halted: null,
        };
    }
    /**
     * Load persisted trust. A future schema is refused before any write; a
     * corrupt body halts (it is never treated as a fresh bootstrap).
     */
    load() {
        let text;
        try {
            text = readFileSync(this.filePath, "utf8");
        }
        catch (error) {
            if (error.code === "ENOENT") {
                this.data = this.empty();
                this.loaded = true;
                return;
            }
            throw error;
        }
        let parsed;
        try {
            parsed = JSON.parse(text);
        }
        catch {
            this.data = { ...this.empty(), halted: "trust: corrupt store" };
            this.loaded = true;
            throw new TrustHaltedError("trust: corrupt store");
        }
        const candidate = parsed;
        if (typeof candidate?.schemaVersion !== "number") {
            this.data = { ...this.empty(), halted: "trust: missing schemaVersion" };
            this.loaded = true;
            throw new TrustSchemaError("trust: missing schemaVersion");
        }
        if (candidate.schemaVersion > TRUST_SCHEMA_VERSION) {
            this.data = { ...this.empty(), halted: `trust: future schema ${candidate.schemaVersion}` };
            this.loaded = true;
            throw new TrustSchemaError(`trust: unsupported future schema ${candidate.schemaVersion}`);
        }
        if (candidate.schemaVersion === LEGACY_TRUST_SCHEMA_VERSION && candidate.origin === this.origin
            && candidate.platformId === this.platformId) {
            // Single-key keyset trust is not carried over (and its halts were caused by keyset expiry).
            // Keep only the monotonic time floor; the root is re-pinned from the configured origin.
            const lastTrustedNow = typeof candidate.lastTrustedNow === "number" && Number.isSafeInteger(candidate.lastTrustedNow)
                ? candidate.lastTrustedNow : 0;
            this.loaded = true;
            this.commit({ ...this.empty(), lastTrustedNow });
            return;
        }
        if (candidate.schemaVersion !== TRUST_SCHEMA_VERSION) {
            throw new TrustSchemaError(`trust: unsupported schema ${candidate.schemaVersion}`);
        }
        if (candidate.origin !== this.origin) {
            this.data = { ...this.empty(), halted: "trust: persisted origin does not match configured origin" };
            this.loaded = true;
            throw new TrustHaltedError("trust: persisted origin does not match configured origin");
        }
        // Config identity pin: the persisted platform identity must equal the
        // configured one. A mismatch means the file belongs to another platform (or a
        // rollback swapped it) — refuse and stay halted, never silently accept.
        if (candidate.platformId !== this.platformId) {
            this.data = { ...this.empty(), halted: "trust: persisted platformId does not match configured platform" };
            this.loaded = true;
            throw new TrustHaltedError("trust: persisted platformId does not match configured platformId");
        }
        // Corrupt trust body must halt, not silently re-bootstrap.
        if (candidate.trust != null && parseTrustState(candidate.trust) === null) {
            this.data = { ...candidate, halted: "trust: corrupt trust state" };
            this.loaded = true;
            throw new TrustHaltedError("trust: corrupt trust state");
        }
        // The persisted keyset's issuer must also pin to the configured platform —
        // otherwise a cross-platform key swap would be accepted on restart.
        const persistedTrust = candidate.trust != null ? parseTrustState(candidate.trust) : null;
        if (persistedTrust !== null && persistedTrust.issuer !== this.platformId) {
            this.data = { ...candidate, halted: "trust: persisted keyset issuer does not match configured platformId" };
            this.loaded = true;
            throw new TrustHaltedError("trust: persisted keyset issuer does not match configured platformId");
        }
        this.data = candidate;
        this.loaded = true;
    }
    get state() {
        if (!this.loaded)
            throw new Error("trust: not loaded");
        return this.data;
    }
    /** Effective keyset for object verification (document + permanently revoked kids). */
    get keyset() {
        const trust = this.current().trust;
        return trust ? trustEffectiveKeyset(trust) : null;
    }
    isHalted() {
        return this.data.halted !== null;
    }
    current() {
        return this.data;
    }
    commit(next) {
        this.durability = durableWriteFile(this.filePath, JSON.stringify(next));
        this.data = next;
        return next;
    }
    /** Halt new authorization permanently and persist the reason. */
    halt(reason) {
        if (this.data.halted === reason)
            return;
        this.commit({ ...this.data, halted: reason });
    }
    assertUsable() {
        if (this.data.halted !== null)
            throw new TrustHaltedError(`trust: halted (${this.data.halted})`);
    }
    /**
     * First contact. `bundle` is the body of `GET /api/v1/trust/keys` fetched from the
     * configured origin; the genesis root is pinned from it for the configured platformId.
     */
    bootstrap(bundle, verify) {
        this.assertUsable();
        if (this.data.trust !== null)
            return { ok: false, error: "trust/key-conflict" };
        const result = bootstrapTrust(bundle, { issuer: this.platformId, verify });
        if (!result.ok)
            return result;
        this.commit({ ...this.data, trust: result.value });
        return { ok: true, value: result.value };
    }
    /**
     * Apply a fetched bundle. Older/identical documents are a no-op. Only a
     * root-signed rewrite of an existing key or a root-chain fork halts.
     */
    updateKeyset(bundle, context) {
        this.assertUsable();
        const current = this.data.trust;
        if (current === null)
            return { ok: false, error: "trust/key-conflict" };
        const result = applyTrustBundle(current, bundle, { verify: context.verify });
        if (!result.ok) {
            if (result.error === "trust/key-conflict")
                this.halt(`keyset-rotation:${result.error}`);
            return result;
        }
        if (result.changed)
            this.commit({ ...this.data, trust: result.value });
        return result;
    }
    /** Persist the trusted-time anchor (survives bridge restart). */
    recordTrustedTime(anchor, lastTrustedNow) {
        this.commit({ ...this.data, timeAnchor: anchor, lastTrustedNow: Math.max(this.data.lastTrustedNow, lastTrustedNow) });
    }
}
