/**
 * In-memory per-key token bucket used for Gateway public endpoints.
 * Default: 5 hits / 60s (docs/archive/design/security-v1-draft.md T3 / E7).
 */
export class RateLimiter {
  private readonly hits = new Map<string, number[]>();
  private readonly max: number;
  private readonly windowMs: number;

  constructor(max: number, windowMs: number) {
    this.max = max;
    this.windowMs = windowMs;
  }

  allow(key: string, now = Date.now()): boolean {
    const fresh = (this.hits.get(key) ?? []).filter((at) => now - at < this.windowMs);
    if (fresh.length >= this.max) {
      this.hits.set(key, fresh);
      return false;
    }
    fresh.push(now);
    this.hits.set(key, fresh);
    return true;
  }

  sweep(now = Date.now()): void {
    for (const [key, arr] of this.hits) {
      const fresh = arr.filter((at) => now - at < this.windowMs);
      if (fresh.length === 0) this.hits.delete(key);
      else this.hits.set(key, fresh);
    }
  }
}

export function clientIp(req: { socket?: { remoteAddress?: string | null } }): string {
  return req.socket?.remoteAddress ?? "unknown";
}
