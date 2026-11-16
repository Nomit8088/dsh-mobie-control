/**
 * Online update manifests (docs/shared/protocol.md §15).
 *
 * An update channel is a REMOTE CODE EXECUTION channel: whatever the app
 * downloads here ends up running on the phone. So this is not "fetch a JSON and
 * trust it" — it reuses the exact signing convention of the binding certificate
 * (cert.ts): a fixed-order, whitespace-free canonical JSON body, a frozen
 * newline-separated context, an Ed25519 signature, and a verify step that checks
 * the signature BEFORE any field is trusted.
 *
 * The signature is made by an OFFLINE release key whose public half is compiled
 * into the app (UPDATE_SIGNING_PUBLIC_KEY). That key is deliberately distinct
 * from the per-host pairing identity: rotating or revoking a laptop's key must
 * not revoke the ability to update the app, and a compromised gateway cannot sign
 * an update because it never holds this private key.
 *
 * Scope (2026-10-22): this is the APK layer only — a signed pointer to a new
 * native build the user installs. JS hot-updates (expo-updates) are a separate,
 * later decision (see docs/handoff), so there is deliberately NO js channel here:
 * a second channel would mean an unexercised branch inside the trust path.
 *
 * Verification takes an injected `verify` so the same pure logic runs under Node
 * (WebCrypto, used by the release tool + unit tests) and under React Native
 * (the native Ed25519 module — Hermes has no crypto.subtle). This mirrors how
 * connection.ts verifies host proofs through `DeviceCrypto.verifyText`.
 */
import { type Ed25519Identity } from "./sign.ts";
/**
 * The byte-level verify step, injectable so the SAME trust logic runs under Node
 * (WebCrypto `verifyBytes`, used by the release tool and unit tests) and under
 * React Native (the native Ed25519 module — Hermes has no crypto.subtle).
 */
export type VerifyBytesFn = (publicKeyRaw: Uint8Array, message: Uint8Array, signature: Uint8Array) => Promise<boolean>;
/** Frozen manifest format tag (distinct from `mobile/v2`, which it rides alongside). */
export declare const UPDATE_MANIFEST_VERSION: "dshmobile/update-apk/v1";
export interface ApkUpdateManifestBody {
    v: typeof UPDATE_MANIFEST_VERSION;
    kind: "apk-update";
    /**
     * Android `versionCode` of the NEW APK. The app installs it only when this is
     * STRICTLY greater than its own — `versionCode`, not the display string, is the
     * single source of truth for the update decision.
     */
    versionCode: number;
    /** Human-readable version (semver-ish), shown in the UI only; never used to decide. */
    versionName: string;
    /**
     * Artifact path relative to the gateway origin, e.g. `/v1/updates/apk/dsh-7.apk`.
     * MUST be a path, never an absolute URL: the only host the app has SPKI-pinned is
     * the gateway, so an absolute URL could point at a host it never validated.
     */
    fileUrl: string;
    /** Lowercase hex SHA-256 of the APK bytes. The app re-hashes the download and compares. */
    sha256: string;
    sizeBytes: number;
    issuedAt: number;
    expiresAt: number;
    /** Release notes; may be empty but always present so the signed form is unambiguous. */
    notes: string;
}
export interface SignedApkUpdateManifest extends ApkUpdateManifestBody {
    sig: {
        alg: "Ed25519";
        sig: string;
    };
}
/** Fixed signing order — adding a field here is a protocol change. */
export declare const APK_UPDATE_FIELD_ORDER: readonly ["v", "kind", "versionCode", "versionName", "fileUrl", "sha256", "sizeBytes", "issuedAt", "expiresAt", "notes"];
/** Fixed-order, whitespace-free JSON of the manifest body (the signature input). */
export declare function serializeApkUpdateBody(body: ApkUpdateManifestBody): string;
/** DSHMOBILE-APK-UPDATE-V1\n{canonical body json} */
export declare function apkUpdateContext(body: ApkUpdateManifestBody): Uint8Array;
export declare function signApkUpdate(identity: Ed25519Identity, body: ApkUpdateManifestBody): Promise<SignedApkUpdateManifest>;
export type ApkUpdateFailure = "malformed" | "signature" | "expired" | "not-yet-valid" | "not-newer";
export interface ApkUpdateExpectations {
    /** The app's OWN native `versionCode`. A manifest must be strictly greater. */
    currentVersionCode: number;
    now?: number;
}
export interface ApkUpdateVerification {
    ok: boolean;
    reason?: ApkUpdateFailure;
}
/**
 * Verify a candidate APK manifest against the pinned release key, the app's own
 * build number, and the time window. Signature is checked FIRST; nothing else is
 * trusted until it passes. Returns a structured reason so the app can say WHY it
 * refused a tampered/expired/stale feed instead of silently ignoring it.
 */
export declare function verifyApkUpdate(releasePubKeyRaw: Uint8Array, manifest: SignedApkUpdateManifest, expectations: ApkUpdateExpectations, verify?: VerifyBytesFn): Promise<ApkUpdateVerification>;
/**
 * The offline release public key (base64url) the app pins. Generated once by
 * `tools/release` and stored OUTSIDE the repo; its private half never touches any
 * server. Rotating it means shipping a new APK through the manual channel.
 */
export declare const UPDATE_SIGNING_PUBLIC_KEY = "Hy8TiL2O76S0Wqv2CKNCNWWSA9WoMhFn1feAUQtRPLk";
