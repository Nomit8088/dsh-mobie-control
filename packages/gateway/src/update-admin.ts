import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { URL } from "node:url";
import {
  UPDATE_SIGNING_PUBLIC_KEY,
  b64urlDecode,
  verifyApkUpdate,
  type ApkUpdateFailure,
  type SignedApkUpdateManifest,
} from "@dsh-mobile/protocol";
import type { GatewayDb } from "./db.ts";
import { isArtifactName, MANIFEST_SEGMENT } from "./updates.ts";

const RELEASE_LIST_LIMIT = 20;
/** Only paths under this prefix can ever be served by the public update route. */
const ARTIFACT_URL_PREFIX = "/v1/updates/apk/";

/** Stream a file through SHA-256 without holding ~90 MB in memory. */
function hashFile(path: string): Promise<string> {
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

export type VerificationOutcome = { ok: true } | { ok: false; reason: ApkUpdateFailure | "unavailable" };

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

export class UpdatesAdmin {
  private readonly updatesDir: string;
  private readonly db: GatewayDb;
  private readonly publicKeyRaw: Uint8Array | null;
  private readonly fingerprint: string | null;

  constructor(options: UpdatesAdminOptions) {
    this.updatesDir = options.updatesDir;
    this.db = options.db;

    const encoded = options.publicKey === undefined ? DEFAULT_UPDATE_PUBLIC_KEY : options.publicKey;
    let raw: Uint8Array | null = null;
    try {
      const decoded = b64urlDecode(encoded ?? "");
      // A wrong length means the key cannot be an Ed25519 public key; treat it as
      // unavailable rather than letting every verification fail with "signature",
      // which would look like a bad release instead of a bad configuration.
      if (decoded.byteLength === 32) raw = decoded;
    } catch {
      raw = null;
    }
    this.publicKeyRaw = raw;
    this.fingerprint = raw ? createHash("sha256").update(raw).digest("hex") : null;
  }

  /**
   * Returns true when this handler owns the response. Authentication already
   * happened in the admin handler: these routes never see an unauthenticated call.
   */
  async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    const pathname = url.pathname;
    if (pathname !== "/admin/updates" && !pathname.startsWith("/admin/updates/")) return false;
    if (/^\/admin\/updates\/(stage|activate|deactivate|remove)\/?$/.test(pathname)) {
      if (!req.complete) res.setHeader("Connection", "close");
      this.deny(req, res, 410, "update-writes-retired", "Use the signed-in platform release console at /console/releases.");
      return true;
    }
    if (this.updatesDir.length === 0) {
      // Answered explicitly, like the public route: a silent 404 would look like
      // "this gateway never had upload support" instead of "it is switched off".
      this.deny(req, res, 409, "updates-disabled", "no update publish directory is configured on this gateway");
      return true;
    }
    try {
      await this.dispatch(req, res, url, pathname);
    } catch (error) {
      // Failures here are local filesystem/SQLite problems. Answer 500 without
      // propagating: the admin handler's own catch would try to send a second
      // response if headers are already out.
      if (!res.headersSent) {
        this.fail(res, 500, "internal-error", (error as Error).message);
      } else {
        res.destroy();
      }
    }
    return true;
  }

  private async dispatch(req: IncomingMessage, res: ServerResponse, url: URL, pathname: string): Promise<void> {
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
    this.deny(req, res, 404, "not-found", "unknown updates endpoint");
  }

  // --- Routes ---

  /**
   * Inventory. Three sources of truth are reported side by side, because they can
   * legitimately disagree: what the live manifest says, what the public route can
   * actually serve, and what was activated historically. Disagreement is the
   * interesting signal (see `artifact.present` / `sizeMatches`), so nothing here
   * is repaired or hidden on read.
   */
  private async inventory(res: ServerResponse): Promise<void> {
    const live = await this.readLiveManifest();

    const names = await readdir(this.updatesDir).catch(() => [] as string[]);
    const artifacts: Array<{ name: string; sizeBytes: number; mtime: number; servable: boolean; isLive: boolean }> = [];
    for (const name of names) {
      if (name === MANIFEST_SEGMENT) continue;
      const info = await lstat(join(this.updatesDir, name)).catch(() => null);
      // Only regular files: a symlink or directory here is not an artifact the
      // public route would ever serve, and reporting one as a file would be a lie.
      if (!info?.isFile()) continue;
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
        // Retained verbatim for historical comparison during cutover.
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
  private async artifactDetail(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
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

  /** The `manifest` file, read without ever re-serializing it. */
  private async readLiveManifest(): Promise<LiveManifest | null> {
    const path = join(this.updatesDir, MANIFEST_SEGMENT);
    const info = await lstat(path).catch(() => null);
    if (!info?.isFile()) return null;
    const bytes = await readFile(path);
    const text = bytes.toString("utf8");
    let body: SignedApkUpdateManifest | null = null;
    try {
      const value: unknown = JSON.parse(text);
      if (value !== null && typeof value === "object" && !Array.isArray(value)) {
        body = value as SignedApkUpdateManifest;
      }
    } catch {
      // Left null: the caller reports "malformed" rather than pretending it parsed.
    }
    const verification: VerificationOutcome = body === null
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
  private async verifyBody(body: SignedApkUpdateManifest): Promise<VerificationOutcome> {
    const publicKey = this.publicKeyRaw;
    if (publicKey === null) return { ok: false, reason: "unavailable" };
    const result = await verifyApkUpdate(publicKey, body, { currentVersionCode: 0, now: Date.now() });
    return result.ok ? { ok: true } : { ok: false, reason: result.reason ?? "malformed" };
  }

  /** `fileUrl` -> flat artifact name, or null when it is not a servable path. */
  private artifactNameOf(fileUrl: unknown): string | null {
    if (typeof fileUrl !== "string" || !fileUrl.startsWith(ARTIFACT_URL_PREFIX)) return null;
    const segment = fileUrl.slice(ARTIFACT_URL_PREFIX.length);
    return isArtifactName(segment) ? segment : null;
  }

  private json(res: ServerResponse, status: number, data: unknown): void {
    if (res.headersSent) return;
    const payload = JSON.stringify(data);
    res.writeHead(status, {
      "Content-Type": "application/json",
      "Content-Length": Buffer.byteLength(payload),
      "Cache-Control": "no-store",
    });
    res.end(payload);
  }

  private fail(res: ServerResponse, status: number, error: string, message?: string): void {
    this.json(res, status, { error, message: message ?? error });
  }

  /**
   * Reject a request that may still have an unread body. The body is discarded
   * rather than left in the socket buffer: the uploader streams with backpressure,
   * so a server that stops reading while it answers would leave the client blocked
   * on a write that never drains. This is why every rejection that can precede the
   * body is answered immediately and then drained.
   */
  private deny(req: IncomingMessage, res: ServerResponse, status: number, error: string, message?: string): void {
    this.db.recordAudit("update-rejected", "admin", error, message ?? null);
    this.fail(res, status, error, message);
    req.resume();
  }
}
