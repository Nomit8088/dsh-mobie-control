import type { IncomingMessage, ServerResponse } from "node:http";
import type { URL } from "node:url";
import { type ApkUpdateFailure, type SignedApkUpdateManifest } from "@dsh-mobile/protocol";
import type { GatewayDb } from "./db.ts";
/**
 * The verification key used when the gateway is not given one. This is the SAME
 * key compiled into the app (packages/mobile-protocol/src/update.ts), which is the
 * point: the gateway checks exactly what the phone will check, with no second key
 * to keep in sync. An explicit empty string means "cannot verify" and fails
 * activation closed; a different value means the release key was rotated.
 */
export declare const DEFAULT_UPDATE_PUBLIC_KEY = "Hy8TiL2O76S0Wqv2CKNCNWWSA9WoMhFn1feAUQtRPLk";
export type VerificationOutcome = {
    ok: true;
} | {
    ok: false;
    reason: ApkUpdateFailure | "unavailable";
};
export interface LiveManifest {
    /** SHA-256 of the manifest file's exact bytes (what the phone signs). */
    manifestSha256: string;
    sizeBytes: number;
    mtime: number;
    /** The exact bytes as text, so a caller can compare what it sent with what is live. */
    text: string;
    body: SignedApkUpdateManifest | null;
    /**
     * The live build number, or null when the manifest does not parse. Exposed
     * separately from `body` because it is the single most-used fact about the feed
     * ("what would a phone be offered?") and reading it through a nullable body is
     * exactly where a corrupt manifest would turn into a crash.
     */
    versionCode: number | null;
    versionName: string | null;
    verification: VerificationOutcome;
    /** Artifact named by `fileUrl`, or null when `fileUrl` is not a servable path. */
    artifactName: string | null;
}
export interface UpdatesAdminOptions {
    /** Publish directory; an empty string means the feature is disabled. */
    updatesDir: string;
    db: GatewayDb;
    /**
     * base64url Ed25519 release public key used to verify manifests. `undefined`
     * (not supplied) uses the key the app pins. `null` or `""` reports that
     * verification is unavailable.
     */
    publicKey?: string | null;
}
export declare class UpdatesAdmin {
    private readonly updatesDir;
    private readonly db;
    private readonly publicKeyRaw;
    private readonly fingerprint;
    constructor(options: UpdatesAdminOptions);
    /**
     * Returns true when this handler owns the response. Authentication already
     * happened in the admin handler: these routes never see an unauthenticated call.
     */
    handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean>;
    private dispatch;
    /**
     * Inventory. Three sources of truth are reported side by side, because they can
     * legitimately disagree: what the live manifest says, what the public route can
     * actually serve, and what was activated historically. Disagreement is the
     * interesting signal (see `artifact.present` / `sizeMatches`), so nothing here
     * is repaired or hidden on read.
     */
    private inventory;
    /**
     * One published artifact's exact identity, so a publisher can ask "do you already
     * have these bytes?" before spending minutes re-uploading ~90 MB. Hashing on
     * demand is the whole point: it is the only way to compare content rather than
     * size, and doing it for every artifact on every inventory read would make the
     * common preflight call absurdly expensive.
     */
    private artifactDetail;
    /** The `manifest` file, read without ever re-serializing it. */
    private readLiveManifest;
    /**
     * Answer "would a phone accept this manifest at all?" — i.e. signature, format
     * and time window. The version comparison is NOT part of this question (it
     * depends on the asking phone), so the base is 0.
     */
    private verifyBody;
    /** `fileUrl` -> flat artifact name, or null when it is not a servable path. */
    private artifactNameOf;
    private json;
    private fail;
    /**
     * Reject a request that may still have an unread body. The body is discarded
     * rather than left in the socket buffer: the uploader streams with backpressure,
     * so a server that stops reading while it answers would leave the client blocked
     * on a write that never drains. This is why every rejection that can precede the
     * body is answered immediately and then drained.
     */
    private deny;
}
