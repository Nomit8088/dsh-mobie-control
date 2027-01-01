import { randomBytes } from "node:crypto";
import type { Duplex } from "node:stream";
import tls from "node:tls";
import type { BotMailProvider } from "@dsh-mobile/protocol";

export interface MailProviderEndpoints {
  readonly imapHost: string;
  readonly imapPort: number;
  readonly smtpHost: string;
  readonly smtpPort: number;
  readonly allowedDomains?: readonly string[];
}

export const MAIL_PROVIDER_ENDPOINTS: Readonly<Record<BotMailProvider, MailProviderEndpoints>> = {
  qq: {
    imapHost: "imap.qq.com",
    imapPort: 993,
    smtpHost: "smtp.qq.com",
    smtpPort: 465,
    allowedDomains: ["qq.com", "foxmail.com", "vip.qq.com"],
  },
};

export interface MailCredentials {
  readonly provider: BotMailProvider;
  readonly email: string;
  readonly authCode: string;
}

export interface MailFolderInfo {
  readonly name: string;
  readonly rawName: string;
  readonly flags: readonly string[];
}

export interface MailMessageSummary {
  readonly uid: number;
  readonly uidValidity?: number;
  readonly folder: string;
  readonly subject: string;
  readonly from: string;
  readonly to: string;
  readonly date: string;
  readonly unseen: boolean;
  readonly size: number;
}

export interface MailMessageDetail extends MailMessageSummary {
  readonly cc: string;
  readonly messageId: string;
  readonly body: string;
  readonly attachments: readonly string[];
  readonly truncated: boolean;
}

export interface MailSendInput {
  readonly to: string;
  readonly cc?: string;
  readonly bcc?: string;
  readonly subject: string;
  readonly body: string;
  readonly inReplyTo?: string;
}

export type MailClientErrorCode = "auth-failed" | "connect-failed" | "timeout" | "cancelled" | "invalid-input" | "protocol";

export class MailClientError extends Error {
  constructor(readonly code: MailClientErrorCode, message: string) {
    super(message);
    this.name = "MailClientError";
  }
}

export type MailTlsConnector = (options: {
  readonly host: string;
  readonly port: number;
  readonly servername: string;
  readonly signal?: AbortSignal;
}) => Promise<Duplex>;

const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_LINE_BYTES = 128 * 1024;
const MAX_FETCH_BODY_BYTES = 256 * 1024;
const MAX_BODY_CHARS = 16_000;
const MAX_SEARCH_FALLBACK_SCAN = 80;
const MAX_RECIPIENTS = 20;

const EMAIL_ADDR_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/u;

export function defaultMailTlsConnect(options: {
  readonly host: string;
  readonly port: number;
  readonly servername: string;
  readonly signal?: AbortSignal;
}): Promise<Duplex> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new MailClientError("cancelled", "Mail connection cancelled"));
      return;
    }
    const socket = tls.connect({
      host: options.host,
      port: options.port,
      servername: options.servername,
      minVersion: "TLSv1.2",
    });
    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      socket.removeListener("secureConnect", onConnect);
      socket.removeListener("error", onError);
      if (err) {
        socket.destroy();
        reject(err);
      } else {
        resolve(socket);
      }
    };
    const onConnect = () => finish();
    const onError = (err: Error) => finish(new MailClientError("connect-failed", `TLS connection failed: ${err.message}`));
    const onAbort = () => finish(new MailClientError("cancelled", "Mail connection cancelled"));
    const timer = setTimeout(() => finish(new MailClientError("timeout", "Mail connection timed out")), DEFAULT_TIMEOUT_MS);
    options.signal?.addEventListener("abort", onAbort, { once: true });
    socket.once("secureConnect", onConnect);
    socket.once("error", onError);
  });
}

// ---------------------------------------------------------------------------
// Modified UTF-7 (RFC 3501 §5.1.3) for IMAP mailbox names
// ---------------------------------------------------------------------------

export function decodeImapUtf7(input: string): string {
  let out = "";
  for (let i = 0; i < input.length; i++) {
    if (input[i] !== "&") {
      out += input[i];
      continue;
    }
    const end = input.indexOf("-", i + 1);
    if (end === -1) {
      out += input.slice(i);
      break;
    }
    if (end === i + 1) {
      out += "&";
      i = end;
      continue;
    }
    const encoded = input.slice(i + 1, end).replace(/,/gu, "/");
    try {
      const raw = Buffer.from(encoded, "base64");
      for (let j = 0; j + 1 < raw.length; j += 2) {
        out += String.fromCharCode((raw[j]! << 8) | raw[j + 1]!);
      }
    } catch {
      out += input.slice(i, end + 1);
    }
    i = end;
  }
  return out;
}

export function encodeImapUtf7(input: string): string {
  let out = "";
  let nonAscii = "";
  const flush = () => {
    if (!nonAscii) return;
    const buf = Buffer.alloc(nonAscii.length * 2);
    for (let i = 0; i < nonAscii.length; i++) {
      const code = nonAscii.charCodeAt(i);
      buf[i * 2] = (code >> 8) & 0xff;
      buf[i * 2 + 1] = code & 0xff;
    }
    const b64 = buf.toString("base64").replace(/=+$/u, "").replace(/\//gu, ",");
    out += `&${b64}-`;
    nonAscii = "";
  };
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code >= 0x20 && code <= 0x7e) {
      flush();
      out += code === 0x26 ? "&-" : input[i]!;
    } else {
      nonAscii += input[i]!;
    }
  }
  flush();
  return out;
}

// ---------------------------------------------------------------------------
// MIME / RFC 2047 / Charset / Quoted-Printable helpers
// ---------------------------------------------------------------------------

function normalizeCharset(raw?: string): string {
  const cleaned = (raw ?? "utf-8").trim().replace(/^["']|["']$/gu, "").toLowerCase();
  if (cleaned === "gb2312" || cleaned === "gbk" || cleaned === "gb_2312-80" || cleaned === "x-gbk" || cleaned === "cp936") {
    return "gb18030";
  }
  if (cleaned === "utf8" || cleaned === "us-ascii" || cleaned === "ascii") return "utf-8";
  if (cleaned === "latin1" || cleaned === "iso_8859-1") return "iso-8859-1";
  return cleaned || "utf-8";
}

function decodeBytes(bytes: Uint8Array, charset?: string): string {
  const label = normalizeCharset(charset);
  try {
    return new TextDecoder(label, { fatal: false }).decode(bytes);
  } catch {
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  }
}

function decodeQuotedPrintableBytes(input: string, underscoreAsSpace = false): Uint8Array {
  const cleaned = underscoreAsSpace ? input.replace(/_/gu, " ") : input.replace(/=\r?\n/gu, "");
  const out: number[] = [];
  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i]!;
    if (ch === "=" && i + 2 < cleaned.length && /^[0-9A-Fa-f]{2}$/u.test(cleaned.slice(i + 1, i + 3))) {
      out.push(Number.parseInt(cleaned.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      const code = cleaned.charCodeAt(i);
      out.push(code & 0xff);
    }
  }
  return Uint8Array.from(out);
}

export function decodeRfc2047(value: string): string {
  const collapsed = value.replace(/\?=\s+=\?/gu, "?==?");
  return collapsed.replace(/=\?([^?\s]+)\?([BQ])\?([^?]*)\?=/giu, (full, charset: string, encoding: string, payload: string) => {
    try {
      const bytes = encoding.toUpperCase() === "B"
        ? Buffer.from(payload, "base64")
        : decodeQuotedPrintableBytes(payload, true);
      return decodeBytes(bytes, charset);
    } catch {
      return full;
    }
  });
}

function encodeRfc2047(value: string): string {
  const clean = value.replace(/[\r\n\0]+/gu, " ").trim();
  if (/^[\x20-\x7e]*$/u.test(clean)) return clean;
  return `=?UTF-8?B?${Buffer.from(clean, "utf8").toString("base64")}?=`;
}

function cleanSingleLine(value: string, maxLen = 240): string {
  return value.replace(/[\s\p{Cc}\p{Cs}]+/gu, " ").trim().slice(0, maxLen).replace(/\p{Cs}$/u, "").trimEnd();
}

function parseHeaders(rawHeaderText: string): Map<string, string> {
  const map = new Map<string, string>();
  const unfolded = rawHeaderText.replace(/\r?\n[ \t]+/gu, " ");
  for (const line of unfolded.split(/\r?\n/u)) {
    const idx = line.indexOf(":");
    if (idx <= 0) continue;
    const name = line.slice(0, idx).trim().toLowerCase();
    const val = line.slice(idx + 1).trim();
    if (!map.has(name)) map.set(name, val);
  }
  return map;
}

function headerParam(headerVal: string | undefined, paramName: string): string | undefined {
  if (!headerVal) return undefined;
  const re = new RegExp(`(?:^|;)\\s*${paramName}\\s*=\\s*(?:"([^"]*)"|([^;\\s]+))`, "iu");
  const match = re.exec(headerVal);
  return match?.[1] ?? match?.[2];
}

function stripHtml(html: string): string {
  return html
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/giu, " ")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/giu, " ")
    .replace(/<br\s*\/?>/giu, "\n")
    .replace(/<\/(?:p|div|li|tr|h[1-6]|blockquote)>/giu, "\n")
    .replace(/<[^>]+>/gu, " ")
    .replace(/&nbsp;/giu, " ")
    .replace(/&lt;/giu, "<")
    .replace(/&gt;/giu, ">")
    .replace(/&quot;/giu, '"')
    .replace(/&#39;/giu, "'")
    .replace(/&amp;/giu, "&")
    .replace(/&#(\d+);/gu, (_m, n: string) => {
      const code = Number.parseInt(n, 10);
      return Number.isFinite(code) && code > 0 && code < 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replace(/[ \t]{2,}/gu, " ")
    .replace(/[ \t]+\n/gu, "\n")
    .replace(/\n[ \t]+/gu, "\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

function decodePartBody(rawBody: Buffer, encoding: string | undefined, charset: string | undefined): string {
  const enc = (encoding ?? "7bit").trim().toLowerCase();
  if (enc === "base64") {
    const cleaned = rawBody.toString("latin1").replace(/\s+/gu, "");
    return decodeBytes(Buffer.from(cleaned, "base64"), charset);
  }
  if (enc === "quoted-printable") {
    return decodeBytes(decodeQuotedPrintableBytes(rawBody.toString("latin1")), charset);
  }
  return decodeBytes(rawBody, charset);
}

function splitHeaderAndBody(raw: Buffer): { headers: Map<string, string>; body: Buffer } {
  let sep = raw.indexOf("\r\n\r\n");
  let sepLen = 4;
  const lfSep = raw.indexOf("\n\n");
  if (lfSep !== -1 && (sep === -1 || lfSep < sep)) {
    sep = lfSep;
    sepLen = 2;
  }
  if (sep === -1) {
    return { headers: parseHeaders(raw.toString("latin1")), body: Buffer.alloc(0) };
  }
  return {
    headers: parseHeaders(raw.subarray(0, sep).toString("latin1")),
    body: raw.subarray(sep + sepLen),
  };
}

export function extractMimeContent(raw: Buffer, requireComplete = false): {
  headers: Map<string, string>;
  text: string;
  attachments: string[];
} {
  const attachments: string[] = [];
  let plainText = "";
  let htmlText = "";

  function walk(partBuf: Buffer, depth: number) {
    if (requireComplete && depth > 6) throw new MailClientError('protocol', 'Incomplete MIME body');
    if (depth > 6) return;
    const { headers, body } = splitHeaderAndBody(partBuf);
    const contentType = headers.get("content-type") ?? "text/plain; charset=utf-8";
    const mimeType = contentType.split(";", 1)[0]!.trim().toLowerCase();
    const disposition = headers.get("content-disposition") ?? "";
    const filename = headerParam(disposition, "filename") ?? headerParam(contentType, "name");

    if (filename || /^\s*attachment\b/iu.test(disposition)) {
      if (filename && attachments.length < 20) {
        const decoded = cleanSingleLine(decodeRfc2047(filename), 120);
        if (decoded) attachments.push(decoded);
      }
      return;
    }

    if (mimeType.startsWith("multipart/")) {
      const boundary = headerParam(contentType, "boundary");
      if (requireComplete && !boundary) throw new MailClientError('protocol', 'Missing MIME boundary');
      if (!boundary) return;
      const delim = Buffer.from(`--${boundary}`, "latin1");
      let offset = body.indexOf(delim);
      let count = 0;
      while (offset !== -1 && count < 32) {
        count++;
        const afterDelim = offset + delim.length;
        if (body[afterDelim] === 0x2d && body[afterDelim + 1] === 0x2d) break; // -- closing boundary
        let partStart = afterDelim;
        if (body[partStart] === 0x0d && body[partStart + 1] === 0x0a) partStart += 2;
        else if (body[partStart] === 0x0a) partStart += 1;
        const nextOffset = body.indexOf(delim, partStart);
        const partEnd = nextOffset === -1 ? body.length : nextOffset;
        let trimmedEnd = partEnd;
        if (trimmedEnd >= 2 && body[trimmedEnd - 2] === 0x0d && body[trimmedEnd - 1] === 0x0a) trimmedEnd -= 2;
        else if (trimmedEnd >= 1 && body[trimmedEnd - 1] === 0x0a) trimmedEnd -= 1;
        if (trimmedEnd > partStart) {
          walk(body.subarray(partStart, trimmedEnd), depth + 1);
        }
        offset = nextOffset;
      }
      if (requireComplete && (offset < 0 || !body.subarray(offset + delim.length, offset + delim.length + 2).equals(Buffer.from('--')))) {
        throw new MailClientError('protocol', 'Incomplete MIME body');
      }
      return;
    }

    const charset = headerParam(contentType, "charset");
    const transferEncoding = headers.get("content-transfer-encoding");
    if (requireComplete && (mimeType === 'text/plain' && plainText || mimeType === 'text/html' && htmlText)) {
      throw new MailClientError('protocol', 'Ambiguous MIME body');
    }
    if (mimeType === "text/plain" && !plainText) {
      plainText = decodePartBody(body, transferEncoding, charset).trim();
    } else if (mimeType === "text/html" && !htmlText) {
      htmlText = stripHtml(decodePartBody(body, transferEncoding, charset));
    }
  }

  const top = splitHeaderAndBody(raw);
  walk(raw, 0);
  return {
    headers: top.headers,
    text: plainText || htmlText,
    attachments,
  };
}

// ---------------------------------------------------------------------------
// Buffered Socket Reader (byte-accurate for IMAP literals & SMTP lines)
// ---------------------------------------------------------------------------

class BufferedSocket {
  #buf: Buffer = Buffer.alloc(0);
  #closed = false;
  #error: Error | null = null;
  #waiter: (() => void) | null = null;

  constructor(private readonly socket: Duplex, private readonly signal?: AbortSignal) {
    socket.on("data", (chunk: Buffer | string) => {
      const next = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
      this.#buf = this.#buf.length === 0 ? next : Buffer.concat([this.#buf, next]);
      this.#notify();
    });
    socket.on("end", () => {
      this.#closed = true;
      this.#notify();
    });
    socket.on("close", () => {
      this.#closed = true;
      this.#notify();
    });
    socket.on("error", (err: Error) => {
      this.#error = err;
      this.#closed = true;
      this.#notify();
    });
  }

  #notify() {
    const w = this.#waiter;
    this.#waiter = null;
    w?.();
  }

  #waitMore(deadlineMs: number): Promise<void> {
    if (this.#error) return Promise.reject(new MailClientError("connect-failed", this.#error.message));
    if (this.#closed) return Promise.reject(new MailClientError("connect-failed", "Connection closed unexpectedly"));
    if (this.signal?.aborted) return Promise.reject(new MailClientError("cancelled", "Mail operation cancelled"));
    const remaining = deadlineMs - Date.now();
    if (remaining <= 0) return Promise.reject(new MailClientError("timeout", "Mail operation timed out"));

    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        this.signal?.removeEventListener("abort", onAbort);
        if (this.#waiter === onData) this.#waiter = null;
      };
      const onData = () => {
        cleanup();
        if (this.#error) reject(new MailClientError("connect-failed", this.#error.message));
        else resolve();
      };
      const onAbort = () => {
        cleanup();
        reject(new MailClientError("cancelled", "Mail operation cancelled"));
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new MailClientError("timeout", "Mail operation timed out"));
      }, remaining);
      this.#waiter = onData;
      this.signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  async readLine(deadlineMs: number): Promise<string> {
    while (true) {
      const idx = this.#buf.indexOf("\n");
      if (idx !== -1) {
        const lineEnd = idx > 0 && this.#buf[idx - 1] === 0x0d ? idx - 1 : idx;
        const line = this.#buf.subarray(0, lineEnd).toString("latin1");
        this.#buf = this.#buf.subarray(idx + 1);
        return line;
      }
      if (this.#buf.length > MAX_LINE_BYTES) {
        throw new MailClientError("protocol", "Mail server response line too large");
      }
      await this.#waitMore(deadlineMs);
    }
  }

  async readExact(byteLength: number, deadlineMs: number): Promise<Buffer> {
    if (byteLength < 0 || byteLength > 2 * 1024 * 1024) {
      throw new MailClientError("protocol", "Mail literal exceeds size limit");
    }
    while (this.#buf.length < byteLength) {
      await this.#waitMore(deadlineMs);
    }
    const out = Buffer.from(this.#buf.subarray(0, byteLength));
    this.#buf = this.#buf.subarray(byteLength);
    return out;
  }

  async write(data: string | Buffer): Promise<void> {
    if (this.signal?.aborted) throw new MailClientError("cancelled", "Mail operation cancelled");
    if (this.#closed || this.#error) {
      throw new MailClientError("connect-failed", this.#error?.message ?? "Socket is closed");
    }
    await new Promise<void>((resolve, reject) => {
      this.socket.write(data, err => {
        if (err) reject(new MailClientError("connect-failed", err.message));
        else resolve();
      });
    });
  }

  destroy(): void {
    this.socket.destroy();
  }
}

// ---------------------------------------------------------------------------
// IMAP4rev1 Session
// ---------------------------------------------------------------------------

interface ImapLineRecord {
  readonly line: string;
  readonly literals: readonly Buffer[];
}

interface ImapCommandResponse {
  readonly status: "OK" | "NO" | "BAD";
  readonly text: string;
  readonly untagged: readonly ImapLineRecord[];
}

function imapQuote(value: string): string {
  if (/[\r\n\0]/u.test(value)) {
    throw new MailClientError("invalid-input", "Invalid control characters in IMAP value");
  }
  return `"${value.replace(/\\/gu, "\\\\").replace(/"/gu, '\\"')}"`;
}

class ImapSession {
  #tagSeq = 0;

  constructor(private readonly io: BufferedSocket) {}

  async readGreeting(deadlineMs: number): Promise<void> {
    const line = await this.io.readLine(deadlineMs);
    if (!line.startsWith("* OK") && !line.startsWith("* PREAUTH")) {
      throw new MailClientError("connect-failed", "Unexpected IMAP server greeting");
    }
  }

  async #readLogicalLine(deadlineMs: number): Promise<ImapLineRecord> {
    let combined = await this.io.readLine(deadlineMs);
    const literals: Buffer[] = [];
    while (true) {
      const litMatch = /\{(\d+)\}$/u.exec(combined);
      if (!litMatch) break;
      const len = Number.parseInt(litMatch[1]!, 10);
      const literal = await this.io.readExact(len, deadlineMs);
      literals.push(literal);
      const tail = await this.io.readLine(deadlineMs);
      combined = `${combined}\n${tail}`;
    }
    return { line: combined, literals };
  }

  async command(cmd: string, deadlineMs: number): Promise<ImapCommandResponse> {
    const tag = `C${++this.#tagSeq}`;
    await this.io.write(`${tag} ${cmd}\r\n`);
    const untagged: ImapLineRecord[] = [];
    while (true) {
      const rec = await this.#readLogicalLine(deadlineMs);
      if (rec.line.startsWith(`${tag} `)) {
        const rest = rec.line.slice(tag.length + 1);
        const sp = rest.indexOf(" ");
        const statusRaw = (sp === -1 ? rest : rest.slice(0, sp)).toUpperCase();
        const text = sp === -1 ? "" : rest.slice(sp + 1);
        const status = statusRaw === "OK" ? "OK" : statusRaw === "NO" ? "NO" : "BAD";
        return { status, text, untagged };
      }
      untagged.push(rec);
    }
  }

  async commandWithLiteral(prefix: string, literal: Buffer, suffix: string, deadlineMs: number): Promise<ImapCommandResponse> {
    const tag = `C${++this.#tagSeq}`;
    await this.io.write(`${tag} ${prefix} {${literal.length}}\r\n`);
    const untagged: ImapLineRecord[] = [];
    while (true) {
      const rec = await this.#readLogicalLine(deadlineMs);
      if (rec.line.startsWith("+")) {
        await this.io.write(literal);
        await this.io.write(`${suffix}\r\n`);
        break;
      }
      if (rec.line.startsWith(`${tag} `)) {
        const rest = rec.line.slice(tag.length + 1);
        const sp = rest.indexOf(" ");
        const statusRaw = (sp === -1 ? rest : rest.slice(0, sp)).toUpperCase();
        const text = sp === -1 ? "" : rest.slice(sp + 1);
        const status = statusRaw === "OK" ? "OK" : statusRaw === "NO" ? "NO" : "BAD";
        return { status, text, untagged };
      }
      untagged.push(rec);
    }
    while (true) {
      const rec = await this.#readLogicalLine(deadlineMs);
      if (rec.line.startsWith(`${tag} `)) {
        const rest = rec.line.slice(tag.length + 1);
        const sp = rest.indexOf(" ");
        const statusRaw = (sp === -1 ? rest : rest.slice(0, sp)).toUpperCase();
        const text = sp === -1 ? "" : rest.slice(sp + 1);
        const status = statusRaw === "OK" ? "OK" : statusRaw === "NO" ? "NO" : "BAD";
        return { status, text, untagged };
      }
      untagged.push(rec);
    }
  }

  async login(email: string, authCode: string, deadlineMs: number): Promise<void> {
    const res = await this.command(`LOGIN ${imapQuote(email)} ${imapQuote(authCode)}`, deadlineMs);
    if (res.status !== "OK") {
      throw new MailClientError(
        "auth-failed",
        "QQ 邮箱账号或授权码验证失败，请确认已在 QQ 邮箱设置中开启 IMAP/SMTP 服务并填写 16 位授权码。",
      );
    }
    // RFC 2971 ID command (optional, politely ignored if server declines).
    try {
      await this.command('ID ("name" "Cetus" "version" "1.0")', deadlineMs);
    } catch { /* ignore */ }
  }

  async logout(deadlineMs: number): Promise<void> {
    try {
      await this.command("LOGOUT", Math.min(deadlineMs, Date.now() + 2000));
    } catch { /* best-effort */ }
  }
}

function parseListResponse(untagged: readonly ImapLineRecord[]): MailFolderInfo[] {
  const folders: MailFolderInfo[] = [];
  for (const rec of untagged) {
    const m = /^\*\s+LIST\s+\(([^)]*)\)\s+(?:"(?:\\.|[^"])*"|NIL)\s+(?:"((?:\\.|[^"])*)"|([^\s]+))$/iu.exec(rec.line);
    if (!m) continue;
    const flags = m[1]!.trim() ? m[1]!.trim().split(/\s+/u) : [];
    const rawName = m[2] !== undefined ? m[2].replace(/\\(["\\])/gu, "$1") : m[3]!;
    folders.push({
      name: decodeImapUtf7(rawName),
      rawName,
      flags,
    });
  }
  return folders;
}

function parseSearchUids(untagged: readonly ImapLineRecord[], strict = false): number[] {
  const uids: number[] = [];
  let seen = false;
  for (const rec of untagged) {
    const m = /^\*\s+SEARCH(?:\s+(.*))?$/iu.exec(rec.line);
    if (m) seen = true;
    if (!m?.[1]) continue;
    for (const part of m[1].trim().split(/\s+/u)) {
      const n = Number.parseInt(part, 10);
      if (strict && (!/^[1-9]\d*$/u.test(part) || n > 0xffffffff)) throw new MailClientError('protocol', 'Invalid search result');
      if (Number.isSafeInteger(n) && n > 0) uids.push(n);
    }
  }
  if (strict && !seen) throw new MailClientError('protocol', 'Missing search result');
  return uids;
}

function folderVersion(records: readonly ImapLineRecord[]) {
  const match = records.map(u => /\[UIDVALIDITY\s+(\d+)\]/iu.exec(u.line)).find(Boolean);
  return match ? Number.parseInt(match[1]!, 10) : undefined;
}

function parseFetchHeaderRecord(rec: ImapLineRecord, folder: string): MailMessageSummary | null {
  if (!/^\*\s+\d+\s+FETCH\s+\(/iu.test(rec.line)) return null;
  const uidMatch = /\bUID\s+(\d+)\b/iu.exec(rec.line);
  if (!uidMatch) return null;
  const uid = Number.parseInt(uidMatch[1]!, 10);
  const flagsMatch = /\bFLAGS\s+\(([^)]*)\)/iu.exec(rec.line);
  const flags = flagsMatch?.[1] ?? "";
  const unseen = !/\\Seen\b/iu.test(flags);
  const sizeMatch = /\bRFC822\.SIZE\s+(\d+)\b/iu.exec(rec.line);
  const size = sizeMatch ? Number.parseInt(sizeMatch[1]!, 10) : 0;
  const dateMatch = /\bINTERNALDATE\s+"([^"]*)"/iu.exec(rec.line);
  const headerBuf = rec.literals[0] ?? Buffer.alloc(0);
  const headers = parseHeaders(headerBuf.toString("latin1"));

  return {
    uid,
    folder,
    subject: cleanSingleLine(decodeRfc2047(headers.get("subject") ?? ""), 200) || "(无主题)",
    from: cleanSingleLine(decodeRfc2047(headers.get("from") ?? ""), 160),
    to: cleanSingleLine(decodeRfc2047(headers.get("to") ?? ""), 160),
    date: cleanSingleLine(headers.get("date") ?? dateMatch?.[1] ?? "", 80),
    unseen,
    size,
  };
}

// ---------------------------------------------------------------------------
// SMTP over TLS Session
// ---------------------------------------------------------------------------

class SmtpSession {
  constructor(private readonly io: BufferedSocket) {}

  async #readReply(deadlineMs: number): Promise<{ code: number; lines: string[] }> {
    const lines: string[] = [];
    while (true) {
      const line = await this.io.readLine(deadlineMs);
      const match = /^(\d{3})([ -])(.*)$/u.exec(line);
      if (!match) throw new MailClientError("protocol", "Invalid SMTP response");
      lines.push(match[3]!);
      if (match[2] === " ") {
        return { code: Number.parseInt(match[1]!, 10), lines };
      }
    }
  }

  async readGreeting(deadlineMs: number): Promise<void> {
    const reply = await this.#readReply(deadlineMs);
    if (reply.code !== 220) throw new MailClientError("connect-failed", `SMTP greeting failed (${reply.code})`);
  }

  async command(cmd: string, expectedCodes: readonly number[], deadlineMs: number, authStep = false): Promise<{ code: number; lines: string[] }> {
    await this.io.write(`${cmd}\r\n`);
    const reply = await this.#readReply(deadlineMs);
    if (!expectedCodes.includes(reply.code)) {
      if (authStep && (reply.code === 535 || reply.code === 530 || reply.code === 534 || reply.code === 503)) {
        throw new MailClientError("auth-failed", "SMTP authentication rejected by mail server");
      }
      throw new MailClientError("protocol", `SMTP command failed (${reply.code})`);
    }
    return reply;
  }

  async sendData(rfc5322Message: string, deadlineMs: number): Promise<void> {
    await this.command("DATA", [354], deadlineMs);
    const normalized = rfc5322Message.replace(/\r?\n/gu, "\r\n");
    const stuffed = normalized.replace(/(^|\r\n)\./gu, "$1..");
    await this.io.write(`${stuffed}\r\n.\r\n`);
    const reply = await this.#readReply(deadlineMs);
    if (reply.code !== 250) {
      throw new MailClientError("protocol", `SMTP rejected message (${reply.code})`);
    }
  }
}

export function extractEmailAddresses(raw: string): string[] {
  const parts = raw.split(/[,;]+/u).map(item => item.trim()).filter(Boolean);
  const out: string[] = [];
  for (const part of parts) {
    if (/[\r\n\0]/u.test(part)) throw new MailClientError("invalid-input", "Invalid characters in recipient address");
    const angle = /<([^<>]+)>/u.exec(part);
    const addr = (angle ? angle[1]! : part).trim();
    if (!EMAIL_ADDR_RE.test(addr)) {
      throw new MailClientError("invalid-input", `Invalid email address: ${addr.slice(0, 64)}`);
    }
    out.push(addr);
  }
  return out;
}

function buildRfc5322Message(fromEmail: string, input: MailSendInput, now = Date.now()): string {
  const subject = encodeRfc2047(input.subject);
  const toList = extractEmailAddresses(input.to);
  const ccList = input.cc ? extractEmailAddresses(input.cc) : [];
  if (toList.length === 0) throw new MailClientError("invalid-input", "At least one recipient is required");
  const msgIdDomain = fromEmail.split("@")[1] ?? "qq.com";
  const msgId = `<${randomBytes(12).toString("hex")}.${now}@${msgIdDomain}>`;
  const bodyB64 = Buffer.from(input.body, "utf8").toString("base64").replace(/.{1,76}/gu, "$&\r\n").trimEnd();
  const headers = [
    `From: <${fromEmail}>`,
    `To: ${toList.map(a => `<${a}>`).join(", ")}`,
    ...(ccList.length ? [`Cc: ${ccList.map(a => `<${a}>`).join(", ")}`] : []),
    `Subject: ${subject}`,
    `Date: ${new Date(now).toUTCString()}`,
    `Message-ID: ${msgId}`,
    ...(input.inReplyTo && /^[^\r\n\0]{1,256}$/u.test(input.inReplyTo)
      ? [`In-Reply-To: ${input.inReplyTo}`, `References: ${input.inReplyTo}`]
      : []),
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
  ];
  return `${headers.join("\r\n")}\r\n\r\n${bodyB64}`;
}

// ---------------------------------------------------------------------------
// High-Level Mail Client
// ---------------------------------------------------------------------------

export class BotMailClient {
  readonly #connect: MailTlsConnector;
  readonly #timeoutMs: number;

  constructor(options?: { readonly connect?: MailTlsConnector; readonly timeoutMs?: number }) {
    this.#connect = options?.connect ?? defaultMailTlsConnect;
    this.#timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  async #withImap<T>(
    creds: MailCredentials,
    signal: AbortSignal | undefined,
    fn: (imap: ImapSession, deadlineMs: number) => Promise<T>,
  ): Promise<T> {
    const ep = MAIL_PROVIDER_ENDPOINTS[creds.provider];
    const deadlineMs = Date.now() + this.#timeoutMs;
    const socket = await this.#connect({
      host: ep.imapHost,
      port: ep.imapPort,
      servername: ep.imapHost,
      signal,
    });
    const io = new BufferedSocket(socket, signal);
    const imap = new ImapSession(io);
    try {
      await imap.readGreeting(deadlineMs);
      await imap.login(creds.email, creds.authCode, deadlineMs);
      const result = await fn(imap, deadlineMs);
      await imap.logout(deadlineMs);
      return result;
    } finally {
      io.destroy();
    }
  }

  async #resolveRawFolder(imap: ImapSession, folder: string | undefined, deadlineMs: number, exact = false): Promise<{ rawName: string; displayName: string }> {
    const requested = (folder ?? "INBOX").trim();
    if (!requested || /^inbox$/iu.test(requested)) return { rawName: "INBOX", displayName: "INBOX" };
    if (/[\r\n\0]/u.test(requested) || requested.length > 128) {
      throw new MailClientError("invalid-input", "Invalid mailbox folder name");
    }
    if (exact) return { rawName: encodeImapUtf7(requested), displayName: requested };
    const listRes = await imap.command('LIST "" "*"', deadlineMs);
    if (listRes.status === "OK") {
      const folders = parseListResponse(listRes.untagged);
      const lower = requested.toLowerCase();
      const matched = folders.find(f => f.name.toLowerCase() === lower || f.rawName.toLowerCase() === lower);
      if (matched) return { rawName: matched.rawName, displayName: matched.name };
    }
    return { rawName: encodeImapUtf7(requested), displayName: requested };
  }

  async verifyCredentials(creds: MailCredentials, signal?: AbortSignal): Promise<void> {
    await this.#withImap(creds, signal, async () => {});
  }

  async listFolders(creds: MailCredentials, signal?: AbortSignal): Promise<readonly MailFolderInfo[]> {
    return this.#withImap(creds, signal, async (imap, deadlineMs) => {
      const res = await imap.command('LIST "" "*"', deadlineMs);
      if (res.status !== "OK") throw new MailClientError("protocol", "Failed to list mailbox folders");
      return parseListResponse(res.untagged);
    });
  }

  async listMessages(
    creds: MailCredentials,
    params: { readonly folder?: string; readonly unreadOnly?: boolean; readonly limit?: number },
    signal?: AbortSignal,
  ): Promise<readonly MailMessageSummary[]> {
    const limit = Math.min(Math.max(1, params.limit ?? 10), 20);
    return this.#withImap(creds, signal, async (imap, deadlineMs) => {
      const folder = await this.#resolveRawFolder(imap, params.folder, deadlineMs);
      const sel = await imap.command(`EXAMINE ${imapQuote(folder.rawName)}`, deadlineMs);
      if (sel.status !== "OK") throw new MailClientError("protocol", `Unable to open folder ${folder.displayName}`);
      const searchRes = await imap.command(params.unreadOnly ? "UID SEARCH UNSEEN" : "UID SEARCH ALL", deadlineMs);
      if (searchRes.status !== "OK") return [];
      const uids = parseSearchUids(searchRes.untagged).sort((a, b) => b - a).slice(0, limit);
      if (uids.length === 0) return [];
      return this.#fetchSummaries(imap, uids, folder.displayName, deadlineMs);
    });
  }

  async searchMessages(
    creds: MailCredentials,
    params: { readonly query: string; readonly folder?: string; readonly limit?: number; verifyComplete?: () => void },
    signal?: AbortSignal,
  ): Promise<readonly MailMessageSummary[]> {
    const query = params.query.trim();
    if (!query || /[\r\n\0]/u.test(query) || query.length > 200) {
      throw new MailClientError("invalid-input", "Invalid mail search query");
    }
    const limit = Math.min(Math.max(1, params.limit ?? 10), 20);
    return this.#withImap(creds, signal, async (imap, deadlineMs) => {
      const strict = !!params.verifyComplete;
      const folder = await this.#resolveRawFolder(imap, params.folder, deadlineMs, strict);
      params.verifyComplete?.();
      const sel = await imap.command(`EXAMINE ${imapQuote(folder.rawName)}`, deadlineMs);
      if (sel.status !== "OK") throw new MailClientError("protocol", `Unable to open folder ${folder.displayName}`);

      params.verifyComplete?.();
      let matchedUids: number[] = [];
      const isAscii = /^[\x20-\x7e]+$/u.test(query);
      if (isAscii) {
        const q = imapQuote(query);
        let searchRes = await imap.command(`UID SEARCH OR OR SUBJECT ${q} FROM ${q} TEXT ${q}`, deadlineMs);
        if (!strict && searchRes.status !== "OK") {
          searchRes = await imap.command(`UID SEARCH TEXT ${q}`, deadlineMs);
        }
        if (strict && searchRes.status !== 'OK') throw new MailClientError('protocol', 'Search unavailable');
        if (searchRes.status === "OK") {
          matchedUids = parseSearchUids(searchRes.untagged, strict);
        }
      } else {
        // Try UTF-8 literal search first; Chinese IMAP servers often fall back to header scan.
        const qBuf = Buffer.from(query, "utf8");
        const searchRes = await imap.commandWithLiteral("UID SEARCH CHARSET UTF-8 SUBJECT", qBuf, "", deadlineMs);
        if (strict && searchRes.status !== 'OK') throw new MailClientError('protocol', 'Search unavailable');
        if (searchRes.status === "OK") {
          matchedUids = parseSearchUids(searchRes.untagged, strict);
        }
      }

      // A partial header scan or a vanished UID must never make a search look unique.
      if (strict) {
        if (!matchedUids.length) return [];
        const uidValidity = folderVersion(sel.untagged);
        if (!uidValidity || matchedUids.length > limit) throw new MailClientError('protocol', 'Incomplete search result');
        params.verifyComplete?.();
        const messages = await this.#fetchSummaries(imap, matchedUids, folder.displayName, deadlineMs);
        if (messages.length !== matchedUids.length) throw new MailClientError('protocol', 'Missing search result');
        return messages.map(message => ({ ...message, uidValidity }));
      }

      if (matchedUids.length > 0) {
        const top = matchedUids.sort((a, b) => b - a).slice(0, limit);
        return this.#fetchSummaries(imap, top, folder.displayName, deadlineMs);
      }

      // Reliable fallback for non-ASCII / QQ Mail quirks: scan recent headers locally.
      const allRes = await imap.command("UID SEARCH ALL", deadlineMs);
      if (allRes.status !== "OK") return [];
      const recentUids = parseSearchUids(allRes.untagged).sort((a, b) => b - a).slice(0, MAX_SEARCH_FALLBACK_SCAN);
      if (recentUids.length === 0) return [];
      const summaries = await this.#fetchSummaries(imap, recentUids, folder.displayName, deadlineMs);
      const needle = query.toLowerCase();
      return summaries
        .filter(item => `${item.subject} ${item.from} ${item.to}`.toLowerCase().includes(needle))
        .slice(0, limit);
    });
  }

  async #fetchSummaries(
    imap: ImapSession,
    uids: readonly number[],
    displayFolder: string,
    deadlineMs: number,
  ): Promise<MailMessageSummary[]> {
    const seq = uids.join(",");
    const fetchRes = await imap.command(
      `UID FETCH ${seq} (UID FLAGS INTERNALDATE RFC822.SIZE BODY.PEEK[HEADER.FIELDS (FROM TO CC SUBJECT DATE MESSAGE-ID)])`,
      deadlineMs,
    );
    if (fetchRes.status !== "OK") return [];
    const byUid = new Map<number, MailMessageSummary>();
    for (const rec of fetchRes.untagged) {
      const parsed = parseFetchHeaderRecord(rec, displayFolder);
      if (parsed) byUid.set(parsed.uid, parsed);
    }
    return uids.map(uid => byUid.get(uid)).filter((item): item is MailMessageSummary => item !== undefined);
  }

  async readMessage(
    creds: MailCredentials,
    params: { readonly uid: number; readonly folder?: string; expectedUidValidity?: number; verifyComplete?: () => void },
    signal?: AbortSignal,
  ): Promise<MailMessageDetail> {
    if (!Number.isSafeInteger(params.uid) || params.uid <= 0) {
      throw new MailClientError("invalid-input", "Invalid email UID");
    }
    return this.#withImap(creds, signal, async (imap, deadlineMs) => {
      const folder = await this.#resolveRawFolder(imap, params.folder, deadlineMs, !!params.verifyComplete);
      params.verifyComplete?.();
      const sel = await imap.command(`EXAMINE ${imapQuote(folder.rawName)}`, deadlineMs);
      if (sel.status !== "OK") throw new MailClientError("protocol", `Unable to open folder ${folder.displayName}`);
      const uidValidity = folderVersion(sel.untagged);
      if (params.verifyComplete && (!uidValidity || params.expectedUidValidity !== undefined && params.expectedUidValidity !== uidValidity)) {
        throw new MailClientError('protocol', 'Mailbox version unavailable or changed');
      }
      params.verifyComplete?.();
      const fetchRes = await imap.command(
        `UID FETCH ${params.uid} (UID FLAGS INTERNALDATE RFC822.SIZE BODY.PEEK[]<0.${MAX_FETCH_BODY_BYTES}>)`,
        deadlineMs,
      );
      if (fetchRes.status !== "OK") throw new MailClientError("protocol", "Failed to read email");
      const rec = fetchRes.untagged.find(item => /^\*\s+\d+\s+FETCH\s+\(/iu.test(item.line));
      if (!rec) throw new MailClientError("protocol", "Email not found");

      const flagsMatch = /\bFLAGS\s+\(([^)]*)\)/iu.exec(rec.line);
      const unseen = !/\\Seen\b/iu.test(flagsMatch?.[1] ?? "");
      const sizeMatch = /\bRFC822\.SIZE\s+(\d+)\b/iu.exec(rec.line);
      const size = sizeMatch ? Number.parseInt(sizeMatch[1]!, 10) : 0;
      const dateMatch = /\bINTERNALDATE\s+"([^"]*)"/iu.exec(rec.line);
      const rawBody = rec.literals[0] ?? Buffer.alloc(0);
      if (params.verifyComplete && (Number(/\bUID\s+(\d+)\b/iu.exec(rec.line)?.[1]) !== params.uid || size !== rawBody.length)) {
        throw new MailClientError('protocol', 'Incomplete or mismatched email');
      }
      const parsed = extractMimeContent(rawBody, !!params.verifyComplete);
      const truncated = parsed.text.length > MAX_BODY_CHARS || size > MAX_FETCH_BODY_BYTES;
      const body = parsed.text.slice(0, MAX_BODY_CHARS);

      return {
        uid: params.uid,
        ...(uidValidity !== undefined ? { uidValidity } : {}),
        folder: folder.displayName,
        subject: cleanSingleLine(decodeRfc2047(parsed.headers.get("subject") ?? ""), 200) || "(无主题)",
        from: cleanSingleLine(decodeRfc2047(parsed.headers.get("from") ?? ""), 160),
        to: cleanSingleLine(decodeRfc2047(parsed.headers.get("to") ?? ""), 160),
        cc: cleanSingleLine(decodeRfc2047(parsed.headers.get("cc") ?? ""), 160),
        date: cleanSingleLine(parsed.headers.get("date") ?? dateMatch?.[1] ?? "", 80),
        messageId: cleanSingleLine(parsed.headers.get("message-id") ?? "", 200),
        unseen,
        size,
        body,
        attachments: parsed.attachments,
        truncated,
      };
    });
  }

  async sendMessage(
    creds: MailCredentials,
    input: MailSendInput,
    signal?: AbortSignal,
    beforeOutbound?: () => void,
  ): Promise<{ readonly accepted: number }> {
    const toList = extractEmailAddresses(input.to);
    const ccList = input.cc ? extractEmailAddresses(input.cc) : [];
    const bccList = input.bcc ? extractEmailAddresses(input.bcc) : [];
    const allRecipients = [...new Set([...toList, ...ccList, ...bccList])];
    if (allRecipients.length === 0 || allRecipients.length > MAX_RECIPIENTS) {
      throw new MailClientError("invalid-input", `Recipients must be between 1 and ${MAX_RECIPIENTS}`);
    }
    const rfc5322 = buildRfc5322Message(creds.email, input);
    const ep = MAIL_PROVIDER_ENDPOINTS[creds.provider];
    const deadlineMs = Date.now() + this.#timeoutMs;
    const socket = await this.#connect({
      host: ep.smtpHost,
      port: ep.smtpPort,
      servername: ep.smtpHost,
      signal,
    });
    const io = new BufferedSocket(socket, signal);
    const smtp = new SmtpSession(io);
    try {
      await smtp.readGreeting(deadlineMs);
      await smtp.command("EHLO cetus.local", [250], deadlineMs);
      await smtp.command("AUTH LOGIN", [334], deadlineMs, true);
      await smtp.command(Buffer.from(creds.email, "utf8").toString("base64"), [334], deadlineMs, true);
      await smtp.command(Buffer.from(creds.authCode, "utf8").toString("base64"), [235], deadlineMs, true);
      await smtp.command(`MAIL FROM:<${creds.email}>`, [250], deadlineMs);
      for (const rcpt of allRecipients) {
        await smtp.command(`RCPT TO:<${rcpt}>`, [250, 251], deadlineMs);
      }
      beforeOutbound?.();
      await smtp.sendData(rfc5322, deadlineMs);
      try {
        await smtp.command("QUIT", [221], Math.min(deadlineMs, Date.now() + 2000));
      } catch { /* best-effort */ }
      return { accepted: allRecipients.length };
    } finally {
      io.destroy();
    }
  }

  async createDraft(
    creds: MailCredentials,
    input: MailSendInput,
    signal?: AbortSignal,
    beforeOutbound?: () => void,
  ): Promise<{ readonly folder: string }> {
    const rfc5322 = buildRfc5322Message(creds.email, input);
    const rawBuf = Buffer.from(rfc5322.replace(/\r?\n/gu, "\r\n"), "utf8");
    return this.#withImap(creds, signal, async (imap, deadlineMs) => {
      const listRes = await imap.command('LIST "" "*"', deadlineMs);
      const folders = listRes.status === "OK" ? parseListResponse(listRes.untagged) : [];
      const drafts = folders.find(f =>
        f.flags.some(flag => flag.toLowerCase() === "\\drafts")
        || f.name === "草稿箱"
        || f.rawName.toLowerCase() === "drafts");
      const rawFolder = drafts?.rawName ?? "Drafts";
      const displayFolder = drafts?.name ?? "Drafts";
      beforeOutbound?.();
      const res = await imap.commandWithLiteral(`APPEND ${imapQuote(rawFolder)} (\\Draft \\Seen)`, rawBuf, "", deadlineMs);
      if (res.status !== "OK") throw new MailClientError("protocol", "Failed to save draft email");
      return { folder: displayFolder };
    });
  }

  async setSeenFlag(
    creds: MailCredentials,
    params: { readonly uid: number; readonly folder?: string; readonly seen: boolean; readonly expectedUidValidity?: number },
    signal?: AbortSignal,
    beforeOutbound?: () => void,
  ): Promise<void> {
    if (!Number.isSafeInteger(params.uid) || params.uid <= 0) {
      throw new MailClientError("invalid-input", "Invalid email UID");
    }
    await this.#withImap(creds, signal, async (imap, deadlineMs) => {
      const folder = await this.#resolveRawFolder(imap, params.folder, deadlineMs);
      const sel = await imap.command(`SELECT ${imapQuote(folder.rawName)}`, deadlineMs);
      if (sel.status !== "OK") throw new MailClientError("protocol", `Unable to open folder ${folder.displayName}`);
      if (params.expectedUidValidity !== undefined) {
        const uidValMatch = sel.untagged
          .map(u => /\[UIDVALIDITY\s+(\d+)\]/iu.exec(u.line))
          .find(Boolean);
        const actual = uidValMatch ? Number.parseInt(uidValMatch[1]!, 10) : undefined;
        if (actual !== params.expectedUidValidity) {
          throw new MailClientError("protocol", "邮箱文件夹 UIDVALIDITY 已变化，已中止修改以避免误操作其他邮件");
        }
      }
      const op = params.seen ? "+FLAGS.SILENT" : "-FLAGS.SILENT";
      beforeOutbound?.();
      const res = await imap.command(`UID STORE ${params.uid} ${op} (\\Seen)`, deadlineMs);
      if (res.status !== "OK") throw new MailClientError("protocol", "Failed to update email read status");
    });
  }

  async deleteMessage(
    creds: MailCredentials,
    params: { readonly uid: number; readonly folder?: string },
    signal?: AbortSignal,
  ): Promise<void> {
    if (!Number.isSafeInteger(params.uid) || params.uid <= 0) {
      throw new MailClientError("invalid-input", "Invalid email UID");
    }
    await this.#withImap(creds, signal, async (imap, deadlineMs) => {
      const folder = await this.#resolveRawFolder(imap, params.folder, deadlineMs);
      const sel = await imap.command(`SELECT ${imapQuote(folder.rawName)}`, deadlineMs);
      if (sel.status !== "OK") throw new MailClientError("protocol", `Unable to open folder ${folder.displayName}`);
      const storeRes = await imap.command(`UID STORE ${params.uid} +FLAGS.SILENT (\\Deleted)`, deadlineMs);
      if (storeRes.status !== "OK") throw new MailClientError("protocol", "Failed to mark email for deletion");
      await imap.command("EXPUNGE", deadlineMs);
    });
  }
}
