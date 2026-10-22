import { createReadStream } from "node:fs";
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { GatewayDb } from "./db.ts";
import { RateLimiter, clientIp } from "./rate-limit.ts";

/**
 * Public, read-only update distribution (docs/protocol.md §15).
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
const ARTIFACT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const MANIFEST_SEGMENT = "manifest";
const MAX_ARTIFACT_BYTES = 256 * 1024 * 1024;

export interface UpdateRoutesOptions {
  /** Directory holding `manifest` and the APK artifacts (default `<dataDir>/updates`). */
  updatesDir: string;
  db: GatewayDb;
  limiter?: RateLimiter;
}

export class UpdateRoutes {
  private readonly updatesDir: string;
  private readonly db: GatewayDb;
  private readonly limiter: RateLimiter;

  constructor(options: UpdateRoutesOptions) {
    this.updatesDir = options.updatesDir;
    this.db = options.db;
    this.limiter = options.limiter ?? new RateLimiter(30, 60_000);
  }

  /**
   * Returns true when this handler produced the response.
   * `pathname` must already be the URL path (no query).
   */
  async handle(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<boolean> {
    if (req.method !== "GET" && req.method !== "HEAD") return false;
    const isHead = req.method === "HEAD";
    if (!pathname.startsWith("/v1/updates/")) return false;
    if (this.updatesDir.length === 0) {
      // Publish dir not configured (e.g. a memory-only test gateway). Answered
      // explicitly rather than falling through: a silent 404 from the generic
      // router would look like "this gateway never had the feature".
      this.json(res, 404, { error: "updates-disabled" });
      return true;
    }
    if (!pathname.startsWith("/v1/updates/apk/")) {
      this.json(res, 404, { error: "not-published" });
      return true;
    }
    if (!this.limiter.allow(clientIp(req) + ":updates")) {
      this.db.recordAudit("updates/rate-limit", clientIp(req), pathname, null);
      this.json(res, 429, { error: "rate-limited" });
      return true;
    }

    const rawSegment = pathname.slice("/v1/updates/apk/".length);
    let segment: string;
    try {
      segment = decodeURIComponent(rawSegment);
    } catch {
      // A malformed percent-escape is a bad name, not a server error.
      this.json(res, 400, { error: "invalid-artifact-name" });
      return true;
    }
    if (segment.length === 0 || segment === MANIFEST_SEGMENT) {
      if (segment.length === 0) {
        this.json(res, 404, { error: "not-published" });
        return true;
      }
      await this.sendFile(res, join(this.updatesDir, MANIFEST_SEGMENT), "application/json; charset=utf-8", false, isHead);
      return true;
    }

    if (!ARTIFACT_NAME.test(segment)) {
      // Rejects `..`, `a/b` and anything else containing a separator, before the
      // filesystem is ever consulted. Decoding above is what makes `%2e%2e` hit
      // this same check rather than sneaking a literal `..` past it; a double
      // escape (`%252e`) leaves a literal `%` that the pattern also rejects.
      this.json(res, 400, { error: "invalid-artifact-name" });
      return true;
    }
    await this.sendFile(
      res,
      join(this.updatesDir, segment),
      "application/vnd.android.package-archive",
      true,
      isHead,
    );
    return true;
  }

  private async sendFile(
    res: ServerResponse,
    path: string,
    contentType: string,
    isArtifact: boolean,
    isHead: boolean,
  ): Promise<void> {
    let info;
    try {
      // lstat (not stat): stat follows symlinks, so a link placed in the publish
      // directory would pass an isFile() check while pointing OUTSIDE it — the
      // exact escape this handler must not allow. With lstat, only a real regular
      // file in this directory is ever served.
      info = await lstat(path);
    } catch {
      this.json(res, 404, { error: "not-published" });
      return;
    }
    // A symlink, directory, socket, etc. is never a publishable artifact.
    if (!info.isFile()) {
      this.json(res, 404, { error: "not-published" });
      return;
    }
    if (isArtifact && (info.size <= 0 || info.size > MAX_ARTIFACT_BYTES)) {
      this.json(res, 500, { error: "artifact-size-invalid" });
      return;
    }
    res.writeHead(200, {
      "Content-Type": contentType,
      "Content-Length": String(info.size),
      "Cache-Control": isArtifact ? "public, max-age=86400" : "no-cache",
      // Honest identity for the transfer; the app still re-hashes the body.
      "X-Content-Type-Options": "nosniff",
      "Last-Modified": info.mtime.toUTCString(),
    });
    if (isHead) {
      res.end();
      return;
    }
    const stream = createReadStream(path);
    stream.on("error", () => {
      // Headers are already out; the only honest move is to cut the response so
      // the app's sha256 check fails instead of accepting a truncated file.
      res.destroy();
    });
    stream.pipe(res);
  }

  private json(res: ServerResponse, status: number, data: unknown): void {
    const payload = JSON.stringify(data);
    res.writeHead(status, {
      "Content-Type": "application/json",
      "Content-Length": Buffer.byteLength(payload),
      "Cache-Control": "no-store",
    });
    res.end(payload);
  }
}
