import { createReadStream } from "node:fs";
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { GatewayDb } from "./db.ts";
import { RateLimiter, clientIp } from "./rate-limit.ts";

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
export const ARTIFACT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
export const MANIFEST_SEGMENT = "manifest";
export const MAX_ARTIFACT_BYTES = 256 * 1024 * 1024;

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
export function isArtifactName(name: string): boolean {
  return name !== MANIFEST_SEGMENT && ARTIFACT_NAME.test(name);
}

type ByteRange = { start: number; end: number };

/** Unsupported/malformed ranges are ignored; null means valid but unsatisfiable. */
function parseRange(value: string, size: number): ByteRange | null | undefined {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value.trim());
  if (!match || (!match[1] && !match[2])) return undefined;
  // Header integers need not fit a JS number. Compare before converting/clamping.
  const length = BigInt(size);
  if (!match[1]) {
    const suffix = BigInt(match[2]);
    if (suffix === 0n || length === 0n) return null;
    return { start: Number(suffix >= length ? 0n : length - suffix), end: size - 1 };
  }
  const start = BigInt(match[1]);
  const end = match[2] ? BigInt(match[2]) : length - 1n;
  if (match[2] && end < start) return undefined;
  if (start >= length) return null;
  return { start: Number(start), end: Number(end < length ? end : length - 1n) };
}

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
      await this.sendFile(req, res, join(this.updatesDir, MANIFEST_SEGMENT), "application/json; charset=utf-8", false, isHead);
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
      req,
      res,
      join(this.updatesDir, segment),
      "application/vnd.android.package-archive",
      true,
      isHead,
    );
    return true;
  }

  private async sendFile(
    req: IncomingMessage,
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
    const lastModified = info.mtime.toUTCString();
    const headers: Record<string, string> = {
      "Content-Type": contentType,
      "Content-Length": String(info.size),
      "Cache-Control": isArtifact ? "public, max-age=86400" : "no-cache",
      // Honest identity for the transfer; the app still re-hashes the body.
      "X-Content-Type-Options": "nosniff",
      "Last-Modified": lastModified,
    };
    if (isArtifact) headers["Accept-Ranges"] = "bytes";
    let range: ByteRange | null | undefined;
    // Range applies only to GET APKs. A manifest must stay byte-for-byte complete,
    // and HEAD describes the complete representation even when Range is present.
    // No ETag is emitted: If-Range supports the exact Last-Modified value we emit;
    // an unrecognized/mismatched date or an entity tag requests the full representation.
    if (isArtifact && !isHead && typeof req.headers.range === "string"
      && (req.headers["if-range"] === undefined || req.headers["if-range"] === lastModified)) {
      range = parseRange(req.headers.range, info.size);
    }
    if (range === null) {
      res.writeHead(416, {
        ...headers,
        "Content-Length": "0",
        "Content-Range": `bytes */${info.size}`,
        "Cache-Control": "no-store",
      });
      res.end();
      return;
    }
    if (range) {
      headers["Content-Range"] = `bytes ${range.start}-${range.end}/${info.size}`;
      headers["Content-Length"] = String(range.end - range.start + 1);
      // Do not let a cache accidentally reuse a partial body as the full APK.
      headers["Cache-Control"] = "no-store";
    }
    res.writeHead(range ? 206 : 200, headers);
    if (isHead) {
      res.end();
      return;
    }
    if (res.destroyed) return;
    const stream = createReadStream(path, range ?? undefined);
    const onClose = () => stream.destroy();
    res.once("close", onClose);
    stream.once("close", () => res.off("close", onClose));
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
