import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { open, lstat, mkdir, readFile, readdir, rename, rm, unlink } from "node:fs/promises";
import { join } from "node:path";
import { UPDATE_MANIFEST_VERSION, UPDATE_SIGNING_PUBLIC_KEY, b64urlDecode, verifyApkUpdate, } from "@dsh-mobile/protocol";
import { isArtifactName, MANIFEST_SEGMENT, MAX_ARTIFACT_BYTES } from "./updates.js";
/**
 * Admin-plane APK update management (docs/shared/protocol.md §15.4).
 *
 * Why this exists: publishing used to mean `scp`-ing two files into the public
 * directory, in the documented order, with nothing checking that they agreed with
 * each other. Every mistake that flow allows is silent for the publisher and only
 * visible to users:
 *   - manifest copied before its APK (or not copied) => every phone 404s;
 *   - manifest `sizeBytes`/`sha256` not matching the shipped APK => every download
 *     is discarded *after* the user pays for the transfer;
 *   - `versionCode` not higher than what is live => the update is invisible to
 *     every phone that already caught up;
 *   - expired or wrongly-signed manifest => every phone refuses to update, and the
 *     publisher only finds out from users.
 * These routes check all four BEFORE the bytes become reachable as "the update",
 * and record what was activated when.
 *
 * Trust model — unchanged, and this must stay true: the gateway is NOT an
 * authority for update authenticity. Authenticity still comes from the offline
 * release key, and the phone still verifies it against a key compiled into the
 * app. The checks here are operational safety, not a trust anchor: they reuse the
 * *same* `verifyApkUpdate` code path and the *same* pinned public key as the
 * phone, so "the gateway accepted it" means "a phone will accept it too". A
 * compromised gateway can still only withhold or replay an update, never forge one.
 *
 * The manifest is stored and served verbatim. Nothing here re-serializes it: the
 * signature covers exact bytes, so re-encoding would break the phone's check.
 *
 * Everything is on the loopback admin plane (Bearer token, 127.0.0.1). The public
 * :8443 plane stays read-only and anonymous — an upload endpoint reachable from
 * the internet would add a denial-of-service surface (silently buffering ~90 MB
 * bodies) for no gain, because the only legitimate writer is the operator.
 */
/** A manifest is a few hundred bytes; anything at this scale is not one. */
const MANIFEST_MAX_BYTES = 64 * 1024;
/** `remove` takes a tiny JSON body only. */
const JSON_BODY_MAX_BYTES = 8 * 1024;
/**
 * Staging name prefix. The leading dot matters twice: the public route's artifact
 * pattern rejects it, so a half-written upload is never servable by name, and the
 * `artifacts[]` listing can report it as not-servable instead of hiding it.
 */
const TMP_PREFIX = ".tmp-";
const RELEASE_LIST_LIMIT = 20;
/** Only paths under this prefix can ever be served by the public update route. */
const ARTIFACT_URL_PREFIX = "/v1/updates/apk/";
/**
 * Fields a `dshmobile/update-apk/v1` manifest may carry. `verifyApkUpdate` only
 * signs/validates the known fields and would happily ignore extras, so a manifest
 * with stray fields would pass gateway validation while being a different document
 * than the format describes. Refusing extras keeps the stored bytes and the
 * understood format identical; adding a field is a protocol change and must be
 * reflected here in the same commit.
 */
const MANIFEST_FIELDS = new Set([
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
    "sig",
]);
/** Sentinel failures for the body readers; never escape this module. */
class BodyTooLarge extends Error {
}
class BodyEmpty extends Error {
}
class BadJson extends Error {
}
/** Stream a file through SHA-256 without holding ~90 MB in memory. */
function hashFile(path) {
    return new Promise((resolve, reject) => {
        const hash = createHash("sha256");
        const stream = createReadStream(path);
        stream.on("error", reject);
        stream.on("data", (chunk) => hash.update(chunk));
        stream.on("end", () => resolve(hash.digest("hex")));
    });
}
/**
 * The verification key used when the gateway is not given one. This is the SAME
 * key compiled into the app (packages/mobile-protocol/src/update.ts), which is the
 * point: the gateway checks exactly what the phone will check, with no second key
 * to keep in sync. An explicit empty string means "cannot verify" and fails
 * activation closed; a different value means the release key was rotated.
 */
export const DEFAULT_UPDATE_PUBLIC_KEY = UPDATE_SIGNING_PUBLIC_KEY;
export class UpdatesAdmin {
    updatesDir;
    db;
    maxArtifactBytes;
    publicKeyRaw;
    fingerprint;
    /** Serializes mutations; see `exclusive()`. */
    chain = Promise.resolve();
    constructor(options) {
        this.updatesDir = options.updatesDir;
        this.db = options.db;
        this.maxArtifactBytes = options.maxArtifactBytes ?? MAX_ARTIFACT_BYTES;
        const encoded = options.publicKey === undefined ? DEFAULT_UPDATE_PUBLIC_KEY : options.publicKey;
        let raw = null;
        try {
            const decoded = b64urlDecode(encoded ?? "");
            // A wrong length means the key cannot be an Ed25519 public key; treat it as
            // unavailable rather than letting every verification fail with "signature",
            // which would look like a bad release instead of a bad configuration.
            if (decoded.byteLength === 32)
                raw = decoded;
        }
        catch {
            raw = null;
        }
        this.publicKeyRaw = raw;
        this.fingerprint = raw ? createHash("sha256").update(raw).digest("hex") : null;
    }
    /**
     * Returns true when this handler owns the response. Authentication already
     * happened in the admin handler: these routes never see an unauthenticated call.
     */
    async handle(req, res, url) {
        const pathname = url.pathname;
        if (pathname !== "/admin/updates" && !pathname.startsWith("/admin/updates/"))
            return false;
        if (this.updatesDir.length === 0) {
            // Answered explicitly, like the public route: a silent 404 would look like
            // "this gateway never had upload support" instead of "it is switched off".
            this.deny(req, res, 409, "updates-disabled", "no update publish directory is configured on this gateway");
            return true;
        }
        try {
            await this.dispatch(req, res, url, pathname);
        }
        catch (error) {
            // Failures here are local filesystem/SQLite problems. Answer 500 without
            // propagating: the admin handler's own catch would try to send a second
            // response if headers are already out.
            if (!res.headersSent) {
                this.fail(res, 500, "internal-error", error.message);
            }
            else {
                res.destroy();
            }
        }
        return true;
    }
    async dispatch(req, res, url, pathname) {
        const method = req.method?.toUpperCase();
        const action = pathname === "/admin/updates" || pathname === "/admin/updates/"
            ? ""
            : pathname.slice("/admin/updates/".length);
        if (action === "") {
            if (method !== "GET" && method !== "HEAD") {
                this.deny(req, res, 405, "method-not-allowed", "GET /admin/updates");
                return;
            }
            await this.inventory(res);
            return;
        }
        // Read-only, but hashing a published artifact costs a full read of the file, so
        // it is a separate on-demand lookup instead of a field on every inventory call.
        if (action === "artifact") {
            if (method !== "GET") {
                this.deny(req, res, 405, "method-not-allowed", "GET /admin/updates/artifact?name=<artifact>");
                return;
            }
            await this.artifactDetail(req, res, url);
            return;
        }
        if (method !== "POST") {
            this.deny(req, res, 405, "method-not-allowed", "POST /admin/updates/" + action);
            return;
        }
        switch (action) {
            case "stage":
                await this.stage(req, res, url);
                return;
            case "activate":
                await this.activate(req, res, url);
                return;
            case "deactivate":
                await this.deactivate(req, res);
                return;
            case "remove":
                await this.remove(req, res);
                return;
            default:
                this.deny(req, res, 404, "not-found", "unknown updates endpoint");
        }
    }
    // --- Routes ---
    /**
     * Inventory. Three sources of truth are reported side by side, because they can
     * legitimately disagree: what the live manifest says, what the public route can
     * actually serve, and what was activated historically. Disagreement is the
     * interesting signal (see `artifact.present` / `sizeMatches`), so nothing here
     * is repaired or hidden on read.
     */
    async inventory(res) {
        const live = await this.readLiveManifest();
        const names = await readdir(this.updatesDir).catch(() => []);
        const artifacts = [];
        for (const name of names) {
            if (name === MANIFEST_SEGMENT)
                continue;
            const info = await lstat(join(this.updatesDir, name)).catch(() => null);
            // Only regular files: a symlink or directory here is not an artifact the
            // public route would ever serve, and reporting one as a file would be a lie.
            if (!info?.isFile())
                continue;
            artifacts.push({
                name,
                sizeBytes: info.size,
                mtime: info.mtime.getTime(),
                servable: isArtifactName(name),
                isLive: name === live?.artifactName,
            });
        }
        artifacts.sort((a, b) => a.name.localeCompare(b.name));
        const liveEntry = live?.artifactName ? artifacts.find((entry) => entry.name === live.artifactName) : undefined;
        const claimedSize = live?.body?.sizeBytes;
        this.json(res, 200, {
            updatesDir: this.updatesDir,
            enabled: true,
            policy: {
                publicKeyFingerprint: this.fingerprint,
                verification: this.publicKeyRaw ? "enabled" : "unavailable",
            },
            live: live === null
                ? null
                : {
                    manifestSha256: live.manifestSha256,
                    // Verbatim, so "is what is live exactly what I sent?" is answerable
                    // without re-reading the file over the filesystem.
                    manifest: live.text,
                    sizeBytes: live.sizeBytes,
                    mtime: live.mtime,
                    body: live.body,
                    versionCode: live.versionCode,
                    versionName: live.versionName,
                    verification: live.verification,
                    artifact: live.artifactName === null
                        ? null
                        : {
                            name: live.artifactName,
                            present: liveEntry !== undefined,
                            sizeBytes: liveEntry?.sizeBytes ?? null,
                            // "matches" is about the signed claim vs the bytes on disk, so it
                            // can only be answered when the manifest parsed AND the file is here.
                            sizeMatches: liveEntry !== undefined
                                && typeof claimedSize === "number"
                                && liveEntry.sizeBytes === claimedSize,
                        },
                },
            artifacts,
            releases: this.db.listUpdateReleases(RELEASE_LIST_LIMIT).map((row) => ({
                id: row.id,
                versionCode: row.versionCode,
                versionName: row.versionName,
                artifact: row.artifact,
                sha256: row.sha256,
                sizeBytes: row.sizeBytes,
                manifestSha256: row.manifestSha256,
                fileUrl: row.fileUrl,
                expiresAt: row.expiresAt,
                activatedAt: row.activatedAt,
                deactivatedAt: row.deactivatedAt,
                actor: row.actor,
                // The exact bytes, so a withdrawn release can be re-activated by feeding
                // them back — the only remedy that exists once a build has been shipped.
                manifest: row.manifestText,
            })),
        });
    }
    /**
     * One published artifact's exact identity, so a publisher can ask "do you already
     * have these bytes?" before spending minutes re-uploading ~90 MB. Hashing on
     * demand is the whole point: it is the only way to compare content rather than
     * size, and doing it for every artifact on every inventory read would make the
     * common preflight call absurdly expensive.
     */
    async artifactDetail(req, res, url) {
        const name = url.searchParams.get("name") ?? "";
        if (!isArtifactName(name)) {
            this.deny(req, res, 400, "invalid-artifact-name", "name must be a single flat artifact name");
            return;
        }
        const path = join(this.updatesDir, name);
        const info = await lstat(path).catch(() => null);
        if (!info?.isFile()) {
            this.deny(req, res, 404, "artifact-not-found", `'${name}' is not published`);
            return;
        }
        const live = await this.readLiveManifest();
        this.json(res, 200, {
            name,
            sizeBytes: info.size,
            mtime: info.mtime.getTime(),
            sha256: await hashFile(path),
            isLive: live?.artifactName === name,
        });
    }
    /**
     * Upload an APK artifact. The body is the raw APK; it is streamed to a hidden
     * temp name and only renamed into place once it is complete and hashed.
     */
    async stage(req, res, url) {
        const name = url.searchParams.get("artifact") ?? "";
        if (!isArtifactName(name)) {
            this.deny(req, res, 400, "invalid-artifact-name", "artifact must be a single flat name matching [A-Za-z0-9][A-Za-z0-9._-]{0,127} and must not be 'manifest'");
            return;
        }
        const overwrite = url.searchParams.get("overwrite") === "1";
        const declared = Number(req.headers["content-length"]);
        if (Number.isFinite(declared)) {
            if (declared > this.maxArtifactBytes) {
                this.deny(req, res, 413, "artifact-too-large", `body is ${declared} bytes; the limit is ${this.maxArtifactBytes}`);
                return;
            }
            if (declared === 0) {
                this.deny(req, res, 400, "empty-body", "an APK body is required");
                return;
            }
            // A declared size that already disagrees with what is published cannot be
            // made to agree by uploading: refuse now instead of transferring ~90 MB
            // only to reject it at commit time.
            const existing = await lstat(join(this.updatesDir, name)).catch(() => null);
            if (existing?.isFile() && existing.size !== declared && !overwrite) {
                this.deny(req, res, 409, "artifact-exists", `'${name}' is already published with a different size (${existing.size} bytes); pass overwrite=1 to replace it`);
                return;
            }
        }
        await mkdir(this.updatesDir, { recursive: true });
        const tmp = join(this.updatesDir, TMP_PREFIX + randomBytes(8).toString("hex"));
        let handle = null;
        let bytes = 0;
        const hash = createHash("sha256");
        try {
            handle = await open(tmp, "wx", 0o644);
            for await (const chunk of req) {
                const buffer = chunk;
                bytes += buffer.length;
                if (bytes > this.maxArtifactBytes)
                    throw new BodyTooLarge();
                hash.update(buffer);
                await handle.write(buffer);
            }
            if (bytes === 0)
                throw new BodyEmpty();
            // Durability before visibility: the rename below is what publishes the file,
            // so the bytes must be on disk first or a crash could publish an empty one.
            await handle.sync();
        }
        catch (error) {
            if (handle) {
                try {
                    await handle.close();
                }
                catch {
                    // The stream may have errored the descriptor away already.
                }
            }
            await rm(tmp, { force: true }).catch(() => { });
            if (error instanceof BodyTooLarge) {
                this.deny(req, res, 413, "artifact-too-large", `body exceeded ${this.maxArtifactBytes} bytes`);
            }
            else if (error instanceof BodyEmpty) {
                this.deny(req, res, 400, "empty-body", "an APK body is required");
            }
            else if (req.destroyed || res.writableEnded) {
                // The client vanished mid-upload. There is nothing to publish and nobody
                // left to answer, so this is not an error worth inventing a response for.
            }
            else {
                // Anything else is a local I/O failure (e.g. a full disk). Rethrow so it is
                // reported as 500 internal-error instead of blaming the uploader's body.
                throw error;
            }
            return;
        }
        if (handle) {
            try {
                await handle.close();
            }
            catch {
                // Already closed.
            }
        }
        const sha256 = hash.digest("hex");
        // Commit under the lock: two concurrent uploads of the same name must not both
        // observe "absent" and then race their renames.
        const outcome = await this.exclusive(async () => {
            const existing = await lstat(join(this.updatesDir, name)).catch(() => null);
            if (existing?.isFile()) {
                const identical = existing.size === bytes && (await hashFile(join(this.updatesDir, name))) === sha256;
                if (identical) {
                    // Re-running the same publish is normal (a retried script, a resumed
                    // operator). Same bytes under the same name is a no-op, not a conflict.
                    await rm(tmp, { force: true }).catch(() => { });
                    return { kind: "present" };
                }
                if (!overwrite) {
                    await rm(tmp, { force: true }).catch(() => { });
                    return { kind: "conflict", detail: `'${name}' is already published with different bytes (${existing.size} bytes)` };
                }
            }
            else if (existing) {
                // A directory or symlink squats the name. Never clobber it: the public
                // route would not serve it anyway, and replacing it silently would hide
                // an operator's mistake.
                await rm(tmp, { force: true }).catch(() => { });
                return { kind: "conflict", detail: `'${name}' exists but is not a regular file` };
            }
            await rename(tmp, join(this.updatesDir, name));
            return { kind: "stored" };
        });
        if (outcome.kind === "conflict") {
            this.deny(req, res, 409, "artifact-exists", outcome.detail + "; pass overwrite=1 to replace it");
            return;
        }
        const alreadyPresent = outcome.kind === "present";
        this.db.recordAudit("update-staged", "admin", name, `${bytes} bytes sha256=${sha256}${alreadyPresent ? " (already present)" : ""}`);
        this.json(res, 200, { artifact: name, sha256, sizeBytes: bytes, alreadyPresent });
    }
    /**
     * Make a manifest live. The body must be the exact bytes the phone will be
     * served, because activation publishes them verbatim.
     *
     * Check order is deliberate: structure (400) -> artifact presence and agreement
     * with the signed claims (409) -> authenticity/freshness/version (409). The last
     * step is the phone's own verifier, so the gateway cannot invent a policy the
     * phone does not share.
     */
    async activate(req, res, url) {
        const allowDowngrade = url.searchParams.get("allowDowngrade") === "1";
        const declared = Number(req.headers["content-length"]);
        if (Number.isFinite(declared) && declared > MANIFEST_MAX_BYTES) {
            this.deny(req, res, 400, "manifest-too-large", `manifest body is ${declared} bytes; the limit is ${MANIFEST_MAX_BYTES}`);
            return;
        }
        let body;
        try {
            body = await this.readBody(req, MANIFEST_MAX_BYTES);
        }
        catch (error) {
            if (error instanceof BodyTooLarge) {
                this.deny(req, res, 400, "manifest-too-large", `manifest body exceeded ${MANIFEST_MAX_BYTES} bytes`);
            }
            else if (error instanceof BodyEmpty) {
                this.deny(req, res, 400, "empty-body", "a manifest body is required");
            }
            else if (req.destroyed || res.writableEnded) {
                // Client gone: nothing to answer.
            }
            else {
                throw error;
            }
            return;
        }
        let parsed;
        try {
            const value = JSON.parse(body.toString("utf8"));
            if (value === null || typeof value !== "object" || Array.isArray(value))
                throw new BadJson();
            parsed = value;
        }
        catch {
            this.deny(req, res, 400, "manifest-invalid", "body is not a JSON object");
            return;
        }
        const unexpected = Object.keys(parsed).filter((key) => !MANIFEST_FIELDS.has(key));
        if (unexpected.length > 0) {
            this.deny(req, res, 400, "manifest-invalid", `unexpected field(s): ${unexpected.join(", ")}`);
            return;
        }
        // The format discriminator is checked here rather than left to the verifier:
        // "this is not a dshmobile/update-apk/v1 manifest" is the same class of problem
        // as an unknown field, and answering it with 400 keeps a wrong document from
        // being reported with a verification reason that sounds like a bad signature.
        if (parsed.v !== UPDATE_MANIFEST_VERSION || parsed.kind !== "apk-update") {
            this.deny(req, res, 400, "manifest-invalid", `v must be ${UPDATE_MANIFEST_VERSION} and kind must be apk-update`);
            return;
        }
        const artifactName = this.artifactNameOf(parsed.fileUrl);
        if (artifactName === null) {
            this.deny(req, res, 400, "manifest-invalid", "fileUrl must name a single flat artifact under " + ARTIFACT_URL_PREFIX + " (no separators, no escapes)");
            return;
        }
        // Same shapes verifyApkUpdate requires, checked here so a malformed manifest
        // is reported as malformed instead of as a confusing artifact mismatch.
        if (typeof parsed.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(parsed.sha256)) {
            this.deny(req, res, 400, "manifest-invalid", "sha256 must be 64 lowercase hex characters");
            return;
        }
        if (!Number.isSafeInteger(parsed.sizeBytes) || parsed.sizeBytes <= 0) {
            this.deny(req, res, 400, "manifest-invalid", "sizeBytes must be a positive integer");
            return;
        }
        if (!Number.isSafeInteger(parsed.versionCode) || parsed.versionCode < 0) {
            this.deny(req, res, 400, "manifest-invalid", "versionCode must be a non-negative integer");
            return;
        }
        // The artifact must really be here and really be the signed one. This is the
        // check `scp` could never make: a manifest naming bytes that are not published
        // (or not the bytes it claims) is refused instead of shipped to users.
        const artifactPath = join(this.updatesDir, artifactName);
        const info = await lstat(artifactPath).catch(() => null);
        if (!info?.isFile()) {
            this.deny(req, res, 409, "artifact-missing", `'${artifactName}' is not published in ${this.updatesDir}`);
            return;
        }
        if (info.size !== parsed.sizeBytes) {
            this.deny(req, res, 409, "artifact-mismatch", `sizeBytes is ${String(parsed.sizeBytes)} but '${artifactName}' is ${info.size} bytes`);
            return;
        }
        if ((await hashFile(artifactPath)) !== parsed.sha256) {
            this.deny(req, res, 409, "artifact-mismatch", `sha256 does not match the published bytes of '${artifactName}'`);
            return;
        }
        const publicKey = this.publicKeyRaw;
        if (publicKey === null) {
            this.deny(req, res, 409, "verification-unavailable", "this gateway has no usable update public key, so it cannot check the manifest; configure updatePublicKey");
            return;
        }
        await this.exclusive(async () => {
            const base = await this.liveVersionCode();
            const manifest = parsed;
            // `allowDowngrade` maps to a version base of 0, which disables the phone's
            // not-newer rule inside the verifier. The strictness is then re-applied by
            // the version comparison below, where the operator's intent is explicit.
            const check = await verifyApkUpdate(publicKey, manifest, {
                currentVersionCode: allowDowngrade ? 0 : (base ?? 0),
                now: Date.now(),
            });
            if (!check.ok) {
                const reason = check.reason ?? "malformed";
                const hint = reason === "not-newer" && !allowDowngrade
                    ? ` (live versionCode is ${base ?? 0}; allowDowngrade=1 offers a lower build to phones that are behind — phones already beyond it are unaffected, Android never downgrades)`
                    : "";
                this.deny(req, res, 409, reason, `the phone's own verifier rejected this manifest: ${reason}${hint}`);
                return;
            }
            const versionCode = parsed.versionCode;
            const versionName = String(parsed.versionName);
            const sizeBytes = parsed.sizeBytes;
            const sha256 = parsed.sha256;
            const fileUrl = parsed.fileUrl;
            const expiresAt = parsed.expiresAt;
            const manifestSha256 = createHash("sha256").update(body).digest("hex");
            await mkdir(this.updatesDir, { recursive: true });
            await this.writeAtomic(join(this.updatesDir, MANIFEST_SEGMENT), body);
            const id = this.db.recordUpdateRelease({
                versionCode,
                versionName,
                artifact: artifactName,
                sha256,
                sizeBytes,
                manifestSha256,
                manifestText: body.toString("utf8"),
                fileUrl,
                expiresAt,
            });
            this.db.recordAudit("update-activated", "admin", artifactName, `versionCode ${versionCode} versionName ${versionName} manifestSha256=${manifestSha256} release=${id}`);
            this.json(res, 200, {
                ok: true,
                versionCode,
                versionName,
                previousVersionCode: base,
                artifact: artifactName,
                sha256,
                sizeBytes,
                manifestSha256,
                fileUrl,
                expiresAt,
            });
        });
    }
    /**
     * Withdraw the live manifest. This is the only remedy that exists for a bad
     * build: Android will not install a lower versionCode, and a phone's rule is
     * strictly-greater, so "rolling back" to an older manifest makes the feed a
     * no-op for everyone rather than a downgrade. Withdrawing at least stops new
     * downloads.
     */
    async deactivate(req, res) {
        await this.exclusive(async () => {
            const path = join(this.updatesDir, MANIFEST_SEGMENT);
            const info = await lstat(path).catch(() => null);
            if (!info?.isFile()) {
                this.json(res, 200, { ok: true, removed: false, previousVersionCode: null });
                return;
            }
            // Read the version BEFORE removing the file that carries it.
            const previous = await this.liveVersionCode();
            await unlink(path);
            this.db.markLatestUpdateReleaseDeactivated();
            this.db.recordAudit("update-deactivated", "admin", String(previous ?? ""), null);
            this.json(res, 200, { ok: true, removed: true, previousVersionCode: previous });
        });
    }
    /** Delete a published artifact that no live manifest refers to. */
    async remove(req, res) {
        let payload;
        try {
            payload = await this.readJsonBody(req);
        }
        catch (error) {
            if (error instanceof BodyTooLarge) {
                this.deny(req, res, 400, "body-too-large", `body exceeded ${JSON_BODY_MAX_BYTES} bytes`);
            }
            else if (error instanceof BodyEmpty) {
                // Same code as the other body-taking routes: "you sent nothing" is one
                // condition, not one per endpoint.
                this.deny(req, res, 400, "empty-body", 'a JSON body like {"artifact":"name.apk"} is required');
            }
            else if (error instanceof BadJson) {
                this.deny(req, res, 400, "invalid-arguments", 'body must be a JSON object like {"artifact":"name.apk"}');
            }
            else if (req.destroyed || res.writableEnded) {
                // Client gone: nothing to answer.
            }
            else {
                throw error;
            }
            return;
        }
        const name = payload.artifact;
        if (typeof name !== "string" || !isArtifactName(name)) {
            this.deny(req, res, 400, "invalid-artifact-name", "artifact must be a single flat name and must not be 'manifest'");
            return;
        }
        await this.exclusive(async () => {
            const live = await this.readLiveManifest();
            if (live?.artifactName === name) {
                // Deleting it would break every download the live manifest advertises.
                this.deny(req, res, 409, "artifact-live", `'${name}' is referenced by the live manifest; deactivate first`);
                return;
            }
            const path = join(this.updatesDir, name);
            const info = await lstat(path).catch(() => null);
            if (!info?.isFile()) {
                this.deny(req, res, 404, "artifact-not-found", `'${name}' is not published`);
                return;
            }
            await unlink(path);
            this.db.recordAudit("update-removed", "admin", name, `${info.size} bytes`);
            this.json(res, 200, { ok: true, artifact: name, sizeBytes: info.size });
        });
    }
    // --- Internals ---
    /**
     * Serialize mutations. The gateway is a single process, so an in-process promise
     * chain is a complete lock; there is deliberately no cross-process lock because
     * the only other writer is an operator replacing files out of band, which no lock
     * could see anyway (documented as a limitation).
     */
    exclusive(fn) {
        const run = this.chain.then(() => fn(), () => fn());
        this.chain = run.then(() => undefined, () => undefined);
        return run;
    }
    /** The `manifest` file, read without ever re-serializing it. */
    async readLiveManifest() {
        const path = join(this.updatesDir, MANIFEST_SEGMENT);
        const info = await lstat(path).catch(() => null);
        if (!info?.isFile())
            return null;
        const bytes = await readFile(path);
        const text = bytes.toString("utf8");
        let body = null;
        try {
            const value = JSON.parse(text);
            if (value !== null && typeof value === "object" && !Array.isArray(value)) {
                body = value;
            }
        }
        catch {
            // Left null: the caller reports "malformed" rather than pretending it parsed.
        }
        const verification = body === null
            ? { ok: false, reason: "malformed" }
            : await this.verifyBody(body);
        return {
            manifestSha256: createHash("sha256").update(bytes).digest("hex"),
            sizeBytes: bytes.byteLength,
            mtime: info.mtime.getTime(),
            text,
            body,
            versionCode: typeof body?.versionCode === "number" ? body.versionCode : null,
            versionName: typeof body?.versionName === "string" ? body.versionName : null,
            verification,
            artifactName: body === null ? null : this.artifactNameOf(body.fileUrl),
        };
    }
    /**
     * Answer "would a phone accept this manifest at all?" — i.e. signature, format
     * and time window. The version comparison is NOT part of this question (it
     * depends on the asking phone), so the base is 0.
     */
    async verifyBody(body) {
        const publicKey = this.publicKeyRaw;
        if (publicKey === null)
            return { ok: false, reason: "unavailable" };
        const result = await verifyApkUpdate(publicKey, body, { currentVersionCode: 0, now: Date.now() });
        return result.ok ? { ok: true } : { ok: false, reason: result.reason ?? "malformed" };
    }
    async liveVersionCode() {
        const live = await this.readLiveManifest();
        const value = live?.body?.versionCode;
        return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
    }
    /** `fileUrl` -> flat artifact name, or null when it is not a servable path. */
    artifactNameOf(fileUrl) {
        if (typeof fileUrl !== "string" || !fileUrl.startsWith(ARTIFACT_URL_PREFIX))
            return null;
        const segment = fileUrl.slice(ARTIFACT_URL_PREFIX.length);
        return isArtifactName(segment) ? segment : null;
    }
    async readBody(req, max) {
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
            const buffer = chunk;
            size += buffer.length;
            if (size > max)
                throw new BodyTooLarge();
            chunks.push(buffer);
        }
        if (size === 0)
            throw new BodyEmpty();
        return Buffer.concat(chunks);
    }
    async readJsonBody(req) {
        const value = JSON.parse((await this.readBody(req, JSON_BODY_MAX_BYTES)).toString("utf8"));
        if (value === null || typeof value !== "object" || Array.isArray(value))
            throw new BadJson();
        return value;
    }
    /** Write-then-rename, so readers only ever see a complete file. */
    async writeAtomic(path, data) {
        const tmp = join(this.updatesDir, TMP_PREFIX + randomBytes(8).toString("hex"));
        const handle = await open(tmp, "wx", 0o644);
        try {
            await handle.write(data);
            await handle.sync();
        }
        finally {
            await handle.close();
        }
        try {
            await rename(tmp, path);
        }
        catch (error) {
            await rm(tmp, { force: true }).catch(() => { });
            throw error;
        }
    }
    json(res, status, data) {
        if (res.headersSent)
            return;
        const payload = JSON.stringify(data);
        res.writeHead(status, {
            "Content-Type": "application/json",
            "Content-Length": Buffer.byteLength(payload),
            "Cache-Control": "no-store",
        });
        res.end(payload);
    }
    fail(res, status, error, message) {
        this.json(res, status, { error, message: message ?? error });
    }
    /**
     * Reject a request that may still have an unread body. The body is discarded
     * rather than left in the socket buffer: the uploader streams with backpressure,
     * so a server that stops reading while it answers would leave the client blocked
     * on a write that never drains. This is why every rejection that can precede the
     * body is answered immediately and then drained.
     */
    deny(req, res, status, error, message) {
        this.db.recordAudit("update-rejected", "admin", error, message ?? null);
        this.fail(res, status, error, message);
        req.resume();
    }
}
