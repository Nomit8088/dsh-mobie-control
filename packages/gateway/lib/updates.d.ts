import type { IncomingMessage, ServerResponse } from "node:http";
import type { GatewayDb } from "./db.ts";
import { RateLimiter } from "./rate-limit.ts";
/**
 * Public, read-only update distribution (docs/shared/protocol.md §15).
 *
 * Two endpoints, both anonymous by design: whether a new build exists is not a
 * secret, and a phone must be able to check before it has any session.
 *
 *   GET /v1/updates/apk/manifest  -> the signed manifest, byte-for-byte
 *   GET /v1/updates/apk/<file>    -> the APK
 *
 * Security posture — the gateway is NOT trusted for update authenticity:
 *  - Authenticity comes from the offline release key; the app verifies the
 *    signature against a public key compiled into it. A compromised gateway can
 *    only withhold or replay updates, never forge one.
 *  - Integrity of the bytes comes from the manifest's sha256, re-hashed by the
 *    app over the actual download.
 *  - So this handler must simply be honest about bytes: serve the file the
 *    publisher wrote, nothing more. That is why the manifest is streamed from
 *    disk instead of being re-serialized (re-stringifying JSON would change the
 *    exact bytes the signature was made over) and why file names are validated
 *    to a single flat path segment — no separators, so traversal is structurally
 *    impossible rather than filtered.
 */
/** Flat artifact name: no separator, no dot-only segments, bounded length. */
export declare const ARTIFACT_NAME: RegExp;
export declare const MANIFEST_SEGMENT = "manifest";
export declare const MAX_ARTIFACT_BYTES: number;
/**
 * True when `name` is a publishable flat artifact name. Shared with the admin
 * upload path (update-admin.ts) so a file the uploader accepts is always a file
 * this route can serve — two independent regexes would eventually disagree, and
 * the failure mode would be "uploaded but permanently 404".
 *
 * Note the leading-dot exclusion is load-bearing beyond traversal: the uploader
 * writes into a hidden `.tmp-*` staging name first, so a partially written file
 * is never reachable by name even mid-upload.
 */
export declare function isArtifactName(name: string): boolean;
export interface UpdateRoutesOptions {
    /** Directory holding `manifest` and the APK artifacts (default `<dataDir>/updates`). */
    updatesDir: string;
    db: GatewayDb;
    limiter?: RateLimiter;
}
export declare class UpdateRoutes {
    private readonly updatesDir;
    private readonly db;
    private readonly limiter;
    constructor(options: UpdateRoutesOptions);
    /**
     * Returns true when this handler produced the response.
     * `pathname` must already be the URL path (no query).
     */
    handle(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<boolean>;
    private sendFile;
    private json;
}
