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
import { signBytes, verifyBytes } from "./sign.js";
import { b64urlDecode, b64urlEncode, concatBytes, utf8 } from "./util.js";
/** Frozen manifest format tag (distinct from `mobile/v1`, which it rides alongside). */
export const UPDATE_MANIFEST_VERSION = "dshmobile/update-apk/v1";
/** Fixed signing order — adding a field here is a protocol change. */
export const APK_UPDATE_FIELD_ORDER = [
    "v",
    "kind",
    "versionCode",
    "versionName",
    "fileUrl",
    "sha256",
    "sizeBytes",
    "issuedAt",
    "expiresAt",
    "notes",
];
/** Fixed-order, whitespace-free JSON of the manifest body (the signature input). */
export function serializeApkUpdateBody(body) {
    const ordered = {};
    for (const field of APK_UPDATE_FIELD_ORDER)
        ordered[field] = body[field];
    return JSON.stringify(ordered);
}
/** DSHMOBILE-APK-UPDATE-V1\n{canonical body json} */
export function apkUpdateContext(body) {
    return concatBytes(utf8("DSHMOBILE-APK-UPDATE-V1\n"), utf8(serializeApkUpdateBody(body)));
}
export async function signApkUpdate(identity, body) {
    const signature = await signBytes(identity.privateKey, apkUpdateContext(body));
    return { ...body, sig: { alg: "Ed25519", sig: b64urlEncode(signature) } };
}
/**
 * Verify a candidate APK manifest against the pinned release key, the app's own
 * build number, and the time window. Signature is checked FIRST; nothing else is
 * trusted until it passes. Returns a structured reason so the app can say WHY it
 * refused a tampered/expired/stale feed instead of silently ignoring it.
 */
export async function verifyApkUpdate(releasePubKeyRaw, manifest, expectations, verify = verifyBytes) {
    if (manifest == null ||
        typeof manifest !== "object" ||
        manifest.v !== UPDATE_MANIFEST_VERSION ||
        manifest.kind !== "apk-update") {
        return { ok: false, reason: "malformed" };
    }
    for (const field of ["versionCode", "sizeBytes", "issuedAt", "expiresAt"]) {
        const value = manifest[field];
        if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
            return { ok: false, reason: "malformed" };
    }
    if (typeof manifest.versionName !== "string" || typeof manifest.notes !== "string")
        return { ok: false, reason: "malformed" };
    if (typeof manifest.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(manifest.sha256))
        return { ok: false, reason: "malformed" };
    // Absolute URLs (and protocol-relative `//host`) are refused: only the pinned
    // gateway origin may serve the artifact, so it must be a path.
    if (typeof manifest.fileUrl !== "string" || !manifest.fileUrl.startsWith("/") || manifest.fileUrl.startsWith("//")) {
        return { ok: false, reason: "malformed" };
    }
    if (manifest.sig?.alg !== "Ed25519" || typeof manifest.sig.sig !== "string")
        return { ok: false, reason: "malformed" };
    let signature;
    try {
        signature = b64urlDecode(manifest.sig.sig);
    }
    catch {
        return { ok: false, reason: "malformed" };
    }
    const verified = await verify(releasePubKeyRaw, apkUpdateContext(manifest), signature);
    if (!verified)
        return { ok: false, reason: "signature" };
    const now = expectations.now ?? Date.now();
    if (manifest.expiresAt <= manifest.issuedAt)
        return { ok: false, reason: "malformed" };
    // Clock-skew grace mirrors cert.ts (the phone clock may trail the server).
    if (now < manifest.issuedAt - 5 * 60 * 1000)
        return { ok: false, reason: "not-yet-valid" };
    if (now >= manifest.expiresAt)
        return { ok: false, reason: "expired" };
    if (manifest.versionCode <= expectations.currentVersionCode)
        return { ok: false, reason: "not-newer" };
    return { ok: true };
}
/**
 * The offline release public key (base64url) the app pins. Generated once by
 * `tools/release` and stored OUTSIDE the repo; its private half never touches any
 * server. Rotating it means shipping a new APK through the manual channel.
 */
export const UPDATE_SIGNING_PUBLIC_KEY = "Hy8TiL2O76S0Wqv2CKNCNWWSA9WoMhFn1feAUQtRPLk";
