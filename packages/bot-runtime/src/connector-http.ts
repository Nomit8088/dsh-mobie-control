import { lookup } from "node:dns/promises";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP } from "node:net";
import { BotError } from "@dsh-mobile/protocol";
import { isPublicDnsHostname, isPublicUnicastIp } from "./capabilities/egress-proxy.ts";
import type { IntranetHostRule } from "./config.ts";

export type HttpConnector = "gitlab" | "cteam";
export type ConnectorDestinationKind = HttpConnector | "obsidian";
export type ConnectorDnsLookup = (host: string) => Promise<readonly { address: string; family: number }[]>;
export type ConnectorHttpDial = (url: URL, options: Parameters<typeof httpsRequest>[1], onResponse: (response: IncomingMessage) => void) => ReturnType<typeof httpsRequest>;

export interface ConnectorNetworkOptions {
  readonly allowlist: readonly IntranetHostRule[];
  readonly excludedHosts?: readonly string[];
  readonly resolve?: ConnectorDnsLookup;
  readonly dial?: ConnectorHttpDial;
}

export interface ConnectorDestination {
  readonly url: URL;
  readonly port: number;
  readonly pinnedIp: string;
  readonly family: 4 | 6;
  readonly intranet: boolean;
}

export interface ConnectorHttpInput {
  readonly onPage?: (headers: Readonly<Record<string, string | string[] | undefined>>) => void;
  readonly method?: "GET" | "POST" | "PUT";
  readonly segments: readonly string[];
  readonly query?: Readonly<Record<string, string | number | boolean>>;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: unknown;
}

const privateIPv4 = new BlockList();
privateIPv4.addSubnet("10.0.0.0", 8);
privateIPv4.addSubnet("172.16.0.0", 12);
privateIPv4.addSubnet("192.168.0.0", 16);
const privateIPv6 = new BlockList();
privateIPv6.addSubnet("fc00::", 7, "ipv6");
const reservedPrivateIPv6 = new BlockList();
reservedPrivateIPv6.addSubnet("fd7a:115c:a1e0::", 48, "ipv6");
const hostLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const maxResponseBytes = 1024 * 1024;
const allowedHeaders = new Set(["private-token", "x-devops-access-token"]);

function blocked(): BotError {
  return new BotError("connector/target-blocked");
}

export function normalizeConnectorHost(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const lower = value.toLowerCase();
  const labels = lower.split(".");
  if (lower.length > 253 || labels.length < 2 || !labels.every(label => hostLabel.test(label)) || isIP(lower)) return null;
  if (/\.(?:localhost|arpa|ts\.net)$/u.test(lower) || lower === "ts.net") return null;
  return lower;
}

export function parseConnectorBaseUrl(raw: string, kind: ConnectorDestinationKind): URL {
  if (typeof raw !== "string" || raw.length > 2048 || !/^https?:\/\/[^/@?#]+(?:\/[^?#]*)?$/u.test(raw)
      || /[\s\p{Cc}\p{Cf}\p{Cs}\\]/u.test(raw)) throw blocked();
  const pathStart = raw.indexOf("/", raw.indexOf("://") + 3);
  const path = pathStart === -1 ? "" : raw.slice(pathStart);
  if (/%(?:2f|5c|25|00)/iu.test(path) || path.split("/").some(part => /^(?:\.|%2e){1,2}$/iu.test(part))) {
    throw blocked();
  }
  try {
    const url = new URL(raw);
    if (!normalizeConnectorHost(url.hostname) || url.username || url.password || url.port === "0"
        || (kind === "obsidian" && url.protocol !== "https:")) throw blocked();
    if (kind === "obsidian" && !url.pathname.slice(1).replace(/\/+$/u, "")) throw blocked();
    return url;
  } catch {
    throw blocked();
  }
}

function isApprovedPrivate(address: string, family: 4 | 6) {
  if (family === 4) return privateIPv4.check(address);
  return privateIPv6.check(address, "ipv6") && !reservedPrivateIPv6.check(address, "ipv6");
}

function destinationRoute(url: URL, kind: ConnectorDestinationKind, options: ConnectorNetworkOptions) {
  const port = url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
  // Vault Git uses the GitLab allowlist class, and always requires TLS.
  const connector = kind === "obsidian" ? "gitlab" : kind;
  const rule = options.allowlist.find(item => item.host === url.hostname && item.allowedConnectors.includes(connector)
    && (item.ports ?? (item.allowHttp ? [80, 443] : [443])).includes(port));
  return { port, rule };
}

export function usesIntranetConnectorRoute(raw: string, kind: ConnectorDestinationKind, options: ConnectorNetworkOptions): boolean {
  return Boolean(destinationRoute(parseConnectorBaseUrl(raw, kind), kind, options).rule);
}

async function resolveBeforeAbort<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  let onAbort: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([pending, cancelled]);
  } finally {
    signal.removeEventListener("abort", onAbort!);
  }
}

export async function resolveConnectorDestination(
  raw: string,
  kind: ConnectorDestinationKind,
  intranetAllowed: boolean,
  options: ConnectorNetworkOptions,
  signal: AbortSignal,
): Promise<ConnectorDestination> {
  signal.throwIfAborted();
  const url = parseConnectorBaseUrl(raw, kind);
  if (options.excludedHosts?.includes(url.hostname)) throw blocked();
  const { port, rule } = destinationRoute(url, kind, options);
  if (rule) {
    if (!intranetAllowed || (url.protocol === "http:" && !rule.allowHttp)) throw blocked();
  } else if (url.protocol !== "https:" || port !== 443 || !isPublicDnsHostname(url.hostname)) {
    throw blocked();
  }

  const resolve = options.resolve ?? (host => lookup(host, { all: true, verbatim: true }));
  const answers = await resolveBeforeAbort(resolve(url.hostname), signal).catch(() => {
    signal.throwIfAborted();
    throw blocked();
  });
  signal.throwIfAborted();
  if (!answers.length || answers.length > 64) throw blocked();
  for (const { address, family } of answers) {
    if ((family !== 4 && family !== 6) || isIP(address) !== family || address.includes("%")
        || (!isPublicUnicastIp(address) && !(rule && isApprovedPrivate(address, family)))) throw blocked();
  }
  const pinned = answers[0]!;
  return { url, port, pinnedIp: pinned.address, family: pinned.family as 4 | 6, intranet: Boolean(rule) };
}

function requestUrl(base: URL, input: ConnectorHttpInput): URL {
  const url = new URL(base);
  if (input.segments.length === 0 || input.segments.length > 24 || input.segments.some(segment =>
    !segment || segment.length > 2048 || segment === "." || segment === ".." || /[\p{Cc}\p{Cs}\\]/u.test(segment))) {
    throw new BotError("protocol/args-invalid", "invalid connector API path");
  }
  url.pathname = `${base.pathname.replace(/\/+$/u, "")}/${input.segments.map(segment => encodeURIComponent(segment)).join("/")}`;
  for (const [key, value] of Object.entries(input.query ?? {})) url.searchParams.set(key, String(value));
  if (url.href.length > 8192) throw new BotError("protocol/args-invalid", "connector request URL is too long");
  return url;
}

export async function requestConnectorJson(options: {
  readonly baseUrl: string;
  readonly kind: HttpConnector;
  readonly access: () => { readonly intranetAllowed: boolean };
  readonly network: ConnectorNetworkOptions;
  readonly input: ConnectorHttpInput;
  readonly signal: AbortSignal;
  /** Consume a durable, single-use write permit only after DNS and the final access check. */
  readonly beforeDial?: () => void;
}): Promise<unknown> {
  const { baseUrl, kind, access, network, input } = options;
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(12_000)]);
  let response: IncomingMessage | undefined;
  try {
    const target = await resolveConnectorDestination(baseUrl, kind, access().intranetAllowed, network, signal);
    const url = requestUrl(target.url, input);
    const headers: Record<string, string> = { accept: "application/json", connection: "close" };
    for (const [key, value] of Object.entries(input.headers)) {
      if (!allowedHeaders.has(key.toLowerCase()) || !/^[\x21-\x7e]{1,2048}$/u.test(value)) {
        throw new BotError("protocol/args-invalid", "invalid connector authentication header");
      }
      headers[key] = value;
    }
    const method = input.method ?? "GET";
    const body = input.body === undefined ? undefined : JSON.stringify(input.body);
    if (body !== undefined) {
      if (method === "GET" || Buffer.byteLength(body) > 64 * 1024) throw new BotError("protocol/args-invalid");
      headers["Content-Type"] = "application/json";
      headers["Content-Length"] = String(Buffer.byteLength(body));
    }
    if (!access().intranetAllowed && target.intranet) throw blocked();
    signal.throwIfAborted();
    options.beforeDial?.();
    const dial = network.dial ?? (url.protocol === "https:" ? httpsRequest : httpRequest);
    response = await new Promise<IncomingMessage>((resolve, reject) => {
      const req = dial(url, {
        method, headers, signal, agent: false, family: target.family,
        ...(url.protocol === "https:" ? { servername: url.hostname, rejectUnauthorized: true } : {}),
        lookup: (_host, _options, callback) => callback(null, target.pinnedIp, target.family),
      }, resolve);
      req.once("error", reject);
      req.end(body);
    });
    if (!access().intranetAllowed && target.intranet) throw blocked();
    const status = response.statusCode ?? 0;
    if (status >= 300 && status < 400) throw blocked();
    if (status === 401 || status === 403) throw new BotError("connector/auth-failed");
    if (status < 200 || status >= 300) throw new BotError("connector/connect-failed");
    if (Number(response.headers["content-length"]) > maxResponseBytes) throw new BotError("connector/connect-failed");
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of response) {
      signal.throwIfAborted();
      if (!access().intranetAllowed && target.intranet) throw blocked();
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += bytes.length;
      if (size > maxResponseBytes) throw new BotError("connector/connect-failed");
      chunks.push(bytes);
    }
    if (!access().intranetAllowed && target.intranet) throw blocked();
    signal.throwIfAborted();
    if (input.onPage && status === 200) {
      const headers = response.headers;
      input.onPage({ 'x-total': headers['x-total'], 'x-total-pages': headers['x-total-pages'],
        'x-page': headers['x-page'], 'x-next-page': headers['x-next-page'], 'x-per-page': headers['x-per-page'] });
    }
    return size === 0 ? null : JSON.parse(Buffer.concat(chunks, size).toString("utf8"));
  } catch (error) {
    if (error instanceof BotError) throw error;
    if (options.signal.aborted) throw new BotError("turn/cancelled");
    throw new BotError("connector/connect-failed");
  } finally {
    response?.destroy();
  }
}
