import { closeSync, createReadStream, fstatSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { clientIp, RateLimiter } from './rate-limit.ts';
import { isArtifactName, MANIFEST_SEGMENT } from './updates.ts';
import { APK_PREFIX } from './platform-release-contract.ts';
import type { StoredBlob } from './platform-release-files.ts';

type ByteRange = { start: number; end: number };

/** Ignore unsupported/malformed ranges. A valid but unsatisfiable range is null. */
function parseRange(value: string, size: number): ByteRange | null | undefined {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value.trim());
  if (!match || (!match[1] && !match[2])) return undefined;
  const length = BigInt(size);
  if (!match[1]) {
    const suffix = BigInt(match[2]);
    return suffix === 0n ? null : { start: Number(suffix >= length ? 0n : length - suffix), end: size - 1 };
  }
  const start = BigInt(match[1]);
  const end = match[2] ? BigInt(match[2]) : length - 1n;
  if (match[2] && end < start) return undefined;
  if (start >= length) return null;
  return { start: Number(start), end: Number(end < length ? end : length - 1n) };
}

const RATE_WINDOW_MS = 60_000;

function sendJson(req: IncomingMessage, res: ServerResponse, status: number, error: string, headers: Record<string, string> = {}): true {
  const bytes = Buffer.from(JSON.stringify({ error }));
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': bytes.length, 'Cache-Control': 'no-store', ...headers });
  res.end(req.method === 'HEAD' ? undefined : bytes);
  return true;
}

type PublicFile = StoredBlob & { fd: number };

export class ReleaseDownloads {
  private readonly limiter = new RateLimiter(30, RATE_WINDOW_MS);
  private readonly resolveFile: (segment: string) => PublicFile | undefined;
  private readonly auditLimited: (peer: string) => void;
  private lastSweep = 0;
  private lastRateAudit = -Infinity;

  constructor(resolveFile: (segment: string) => PublicFile | undefined, auditLimited: (peer: string) => void) {
    this.resolveFile = resolveFile;
    this.auditLimited = auditLimited;
  }

  handle(req: IncomingMessage, res: ServerResponse, pathname: string): boolean {
    if (!pathname.startsWith('/v1/updates/') || (req.method !== 'GET' && req.method !== 'HEAD')) return false;
    if (!pathname.startsWith(APK_PREFIX)) return sendJson(req, res, 404, 'not-published');
    const now = Date.now();
    if (now - this.lastSweep >= RATE_WINDOW_MS) {
      this.limiter.sweep(now);
      this.lastSweep = now;
    }
    const peer = clientIp(req);
    if (!this.limiter.allow(peer, now)) {
      if (now - this.lastRateAudit >= RATE_WINDOW_MS) {
        this.lastRateAudit = now;
        try { this.auditLimited(peer); }
        catch { /* The limiter must remain active if the audit store is unavailable. */ }
      }
      return sendJson(req, res, 429, 'rate-limited', { 'Retry-After': String(RATE_WINDOW_MS / 1000) });
    }
    let segment: string;
    try { segment = decodeURIComponent(pathname.slice(APK_PREFIX.length)); }
    catch { return sendJson(req, res, 400, 'invalid-artifact-name'); }
    if (!segment) return sendJson(req, res, 404, 'not-published');
    const isManifest = segment === MANIFEST_SEGMENT;
    if (!isManifest && !isArtifactName(segment)) return sendJson(req, res, 400, 'invalid-artifact-name');
    let file: PublicFile | undefined;
    try { file = this.resolveFile(segment); }
    catch { return sendJson(req, res, 503, 'updates-unavailable'); }
    if (!file) return sendJson(req, res, 404, 'not-published');
    this.sendFile(req, res, file, isManifest);
    return true;
  }

  private sendFile(req: IncomingMessage, res: ServerResponse, file: PublicFile, isManifest: boolean): void {
    const { fd, sizeBytes: size, sha256 } = file;
    const modified = fstatSync(fd).mtime.toUTCString();
    const etag = `"${sha256}"`;
    const headers: Record<string, string> = {
      'Content-Type': isManifest ? 'application/json; charset=utf-8' : 'application/vnd.android.package-archive',
      'Content-Length': String(size),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Last-Modified': modified,
      'ETag': etag,
    };
    if (!isManifest) headers['Accept-Ranges'] = 'bytes';
    const condition = req.headers['if-range'];
    const range = !isManifest && req.method === 'GET' && typeof req.headers.range === 'string'
      && (condition === undefined || condition === etag || condition === modified) ? parseRange(req.headers.range, size) : undefined;
    if (range === null) {
      closeSync(fd);
      res.writeHead(416, { ...headers, 'Content-Length': '0', 'Content-Range': `bytes */${size}` });
      res.end();
      return;
    }
    if (range) {
      headers['Content-Range'] = `bytes ${range.start}-${range.end}/${size}`;
      headers['Content-Length'] = String(range.end - range.start + 1);
    }
    res.writeHead(range ? 206 : 200, headers);
    if (req.method === 'HEAD' || res.destroyed) {
      closeSync(fd);
      res.end();
      return;
    }
    // Admission opens the immutable inode synchronously. A later withdrawal
    // blocks new requests while a response already using this fd may finish.
    const stream = createReadStream('', { fd, start: range?.start ?? 0, end: range?.end ?? size - 1 });
    const onClose = () => stream.destroy();
    res.once('close', onClose);
    stream.once('close', () => res.off('close', onClose));
    stream.once('error', () => res.destroy());
    stream.pipe(res);
  }
}
