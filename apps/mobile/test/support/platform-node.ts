/**
 * Node implementation of `PlatformApiTransport` (isolated tests / harness).
 *
 * This is the test double for the transport policy. It performs the pure, portable parts of the
 * contract — single-origin targeting, no redirect following, header isolation, generation
 * fencing, timeout/cancel and body-size limits — over `node:http(s)`.
 *
 * The security-critical pieces that CANNOT run in Node (real system-CA validation, hostname/SNI
 * preservation, MagicDNS resolution inside the embedded Tailnet, network-switch cancellation and
 * cold-start replay) live in the Android `PlatformApiTransport.kt` / `PlatformTransportPolicy.kt`
 * and are covered only by device verification (A-04). The Node transport documents that boundary
 * instead of pretending to enforce TLS trust.
 */
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import type { ClientRequest, IncomingMessage } from "node:http";
import {
  buildPlatformHeaders,
  assertPlatformApiRequest,
  createPlatformGeneration,
  isRedirectStatus,
  platformGenerationMatches,
  resolvePlatformOrigin,
  PlatformTransportError,
  PLATFORM_DEFAULT_TIMEOUT_MS,
  PLATFORM_MAX_BODY_BYTES,
  type PlatformApiRequest,
  type PlatformApiResponse,
  type PlatformApiTransport,
  type PlatformTransportGeneration,
} from "../../src/contracts/platform-transport.ts";

export interface NodePlatformTransportOptions {
  /** The single configured Serve origin. Must be https (or loopback http in tests). */
  readonly origin: string;
  /** Test-only: allow `http://127.0.0.1:<port>` / `http://localhost:<port>`. */
  readonly allowLoopback?: boolean;
  /**
   * Test-only dial seam. The logical origin (used for the request path, header isolation and the
   * `*.ts.net` wire checks such as `PlatformTimeRequest.origin`) stays the configured Serve FQDN,
   * while the actual socket connects to `host:port`. This lets isolated tests exercise the real
   * trust/time/lease verification flow against a loopback `node:http` gateway WITHOUT weakening the
   * production origin contract or injecting a synthetic clock. Never wired in production.
   */
  readonly dial?: { readonly host: string; readonly port: number; readonly protocol?: "http:" | "https:" };
}

export class NodePlatformTransport implements PlatformApiTransport {
  readonly kind = "node" as const;
  readonly origin: string;
  readonly authenticatedHttps = true as const;
  private generation: PlatformTransportGeneration;
  private readonly dial: { host: string; port: number; protocol: "http:" | "https:" } | null;

  constructor(options: NodePlatformTransportOptions) {
    const resolved = resolvePlatformOrigin(options.origin, options.allowLoopback ?? false);
    this.origin = resolved.origin;
    this.generation = createPlatformGeneration("node-boot-0");
    this.dial =
      options.dial === undefined
        ? null
        : {
            host: options.dial.host,
            port: options.dial.port,
            protocol: options.dial.protocol ?? "http:",
          };
  }

  setGeneration(generation: PlatformTransportGeneration): void {
    this.generation = generation;
  }

  currentGeneration(): PlatformTransportGeneration {
    return this.generation;
  }

  async request(request: PlatformApiRequest): Promise<PlatformApiResponse> {
    const generation = request.generation;
    if (!platformGenerationMatches(generation, this.generation)) {
      throw new PlatformTransportError("generation-stale", "platform request generation is no longer current");
    }
    assertPlatformApiRequest(request, this.origin);

    const base = new URL(this.origin);
    base.pathname = request.path;
    const headers = buildPlatformHeaders(request);
    const timeoutMs = request.timeoutMs ?? PLATFORM_DEFAULT_TIMEOUT_MS;
    const protocol = this.dial?.protocol ?? base.protocol;
    const hostname = this.dial?.host ?? base.hostname;
    const port = this.dial !== null ? String(this.dial.port) : base.port;
    const isHttps = protocol === "https:";

    return await new Promise<PlatformApiResponse>((resolve, reject) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;

      const cleanup = (): void => {
        if (timer !== undefined) clearTimeout(timer);
        if (request.signal !== undefined) request.signal.removeEventListener("abort", onAbort);
      };
      const fail = (error: PlatformTransportError): void => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      };
      const succeed = (response: PlatformApiResponse): void => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(response);
      };
      const onAbort = (): void => {
        fail(new PlatformTransportError("cancelled", "platform request cancelled"));
        req.destroy();
      };

      if (request.signal !== undefined) {
        if (request.signal.aborted) {
          fail(new PlatformTransportError("cancelled", "platform request cancelled"));
          return;
        }
        request.signal.addEventListener("abort", onAbort, { once: true });
      }

      const req: ClientRequest = (isHttps ? httpsRequest : httpRequest)({
        protocol,
        hostname,
        port,
        path: `${base.pathname}${base.search}`,
        method: request.method,
        headers,
      });

      timer = setTimeout(() => {
        fail(new PlatformTransportError("timeout", "platform request timed out"));
        req.destroy();
      }, timeoutMs);

      req.on("error", (error: unknown) => {
        if (error instanceof PlatformTransportError) fail(error);
        else fail(new PlatformTransportError("network", "platform request failed at the transport layer"));
      });

      req.on("response", (res: IncomingMessage) => {
        // Fence #1: a late response from a superseded generation is dropped before its body is read.
        if (!platformGenerationMatches(generation, this.generation)) {
          res.destroy();
          fail(new PlatformTransportError("generation-stale", "platform response generation is stale"));
          return;
        }
        // Any 3xx is a configuration error: never followed, never read, never leaks credentials.
        if (isRedirectStatus(res.statusCode ?? 0)) {
          res.destroy();
          fail(new PlatformTransportError("redirect", "platform endpoint must not redirect"));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > PLATFORM_MAX_BODY_BYTES) {
            res.destroy();
            fail(new PlatformTransportError("response-too-large", "platform response exceeded the maximum size"));
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => {
          succeed({
            origin: this.origin,
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8"),
            generation,
            headers: Object.fromEntries(Object.entries(res.headers).filter((entry): entry is [string, string] => typeof entry[1] === "string")),
          });
        });
        res.on("error", () => fail(new PlatformTransportError("network", "platform response stream failed")));
      });

      if (request.body !== undefined) req.write(request.body);
      req.end();
    });
  }
}

export function createNodePlatformTransport(options: NodePlatformTransportOptions): NodePlatformTransport {
  return new NodePlatformTransport(options);
}
