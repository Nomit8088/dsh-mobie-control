import { BOT_GOOGLE_SERVICES, isBotGoogleAuthorizationUrl, type BotConnectorPolicy, type BotGoogleService } from "@dsh-mobile/protocol";

const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo";
const GMAIL_MESSAGES = "https://gmail.googleapis.com/gmail/v1/users/me/messages";
const GMAIL_DRAFTS = "https://gmail.googleapis.com/gmail/v1/users/me/drafts";
const CALENDAR_EVENTS = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
const DRIVE_FILES = "https://www.googleapis.com/drive/v3/files";
const DRIVE_UPLOAD_FILES = "https://www.googleapis.com/upload/drive/v3/files";

export const GOOGLE_SCOPE_CALENDAR_READONLY = "https://www.googleapis.com/auth/calendar.events.owned.readonly" as const;
export const GOOGLE_SCOPE_CALENDAR_WRITE = "https://www.googleapis.com/auth/calendar.events.owned" as const;
export const GOOGLE_SCOPE_GMAIL_READONLY = "https://www.googleapis.com/auth/gmail.readonly" as const;
export const GOOGLE_SCOPE_GMAIL_COMPOSE = "https://www.googleapis.com/auth/gmail.compose" as const;
export const GOOGLE_SCOPE_GMAIL_SEND = "https://www.googleapis.com/auth/gmail.send" as const;
export const GOOGLE_SCOPE_DRIVE_READONLY = "https://www.googleapis.com/auth/drive.readonly" as const;
export const GOOGLE_SCOPE_DRIVE_FILE = "https://www.googleapis.com/auth/drive.file" as const;

const CALENDAR_READ_SCOPES = new Set([
  GOOGLE_SCOPE_CALENDAR_READONLY,
  GOOGLE_SCOPE_CALENDAR_WRITE,
  "https://www.googleapis.com/auth/calendar.events.readonly",
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/calendar.readonly",
  "https://www.googleapis.com/auth/calendar",
]);
const CALENDAR_WRITE_SCOPES = new Set([
  GOOGLE_SCOPE_CALENDAR_WRITE,
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/calendar",
]);
const GMAIL_READ_SCOPES = new Set([
  GOOGLE_SCOPE_GMAIL_READONLY,
  "https://www.googleapis.com/auth/gmail.modify",
  "https://mail.google.com/",
]);
const GMAIL_DRAFT_SCOPES = new Set([
  GOOGLE_SCOPE_GMAIL_COMPOSE,
  "https://www.googleapis.com/auth/gmail.modify",
  "https://mail.google.com/",
]);
const GMAIL_SEND_SCOPES = new Set([
  GOOGLE_SCOPE_GMAIL_SEND,
  GOOGLE_SCOPE_GMAIL_COMPOSE,
  "https://www.googleapis.com/auth/gmail.modify",
  "https://mail.google.com/",
]);
const DRIVE_READ_SCOPES = new Set([
  GOOGLE_SCOPE_DRIVE_READONLY,
  GOOGLE_SCOPE_DRIVE_FILE,
  "https://www.googleapis.com/auth/drive",
]);
const DRIVE_WRITE_SCOPES = new Set([
  GOOGLE_SCOPE_DRIVE_FILE,
  "https://www.googleapis.com/auth/drive",
]);

export function googleScopesForPolicy(policy: BotConnectorPolicy): string[] {
  const actions = new Set(policy.actions);
  if (actions.size === 0) return [];
  if (policy.service === "calendar") {
    if (actions.has("create_event") || actions.has("update_event") || actions.has("delete_event")) {
      return [GOOGLE_SCOPE_CALENDAR_WRITE];
    }
    if (actions.has("search") || actions.has("read")) {
      return [GOOGLE_SCOPE_CALENDAR_READONLY];
    }
    return [];
  }
  if (policy.service === "gmail") {
    const out: string[] = [];
    if (actions.has("search") || actions.has("read")) out.push(GOOGLE_SCOPE_GMAIL_READONLY);
    if (actions.has("create_draft")) out.push(GOOGLE_SCOPE_GMAIL_COMPOSE);
    else if (actions.has("send")) out.push(GOOGLE_SCOPE_GMAIL_SEND);
    return out;
  }
  if (policy.service === "drive") {
    const out: string[] = [];
    const wantsRead = actions.has("search") || actions.has("read");
    const wantsWrite = actions.has("create_file");
    if (wantsRead && policy.resource.kind === "account") out.push(GOOGLE_SCOPE_DRIVE_READONLY);
    if (wantsWrite || (wantsRead && policy.resource.kind === "selected")) out.push(GOOGLE_SCOPE_DRIVE_FILE);
    return out;
  }
  return [];
}

export function googleGrantedActionsFromScopes(scopes: readonly string[]): Map<BotGoogleService, Set<string>> {
  const granted = new Set(scopes);
  const calendar = new Set<string>();
  const gmail = new Set<string>();
  const drive = new Set<string>();
  if ([...CALENDAR_READ_SCOPES].some(s => granted.has(s))) {
    calendar.add("search");
    calendar.add("read");
  }
  if ([...CALENDAR_WRITE_SCOPES].some(s => granted.has(s))) {
    calendar.add("create_event");
    calendar.add("update_event");
    calendar.add("delete_event");
  }
  if ([...GMAIL_READ_SCOPES].some(s => granted.has(s))) {
    gmail.add("search");
    gmail.add("read");
  }
  if ([...GMAIL_DRAFT_SCOPES].some(s => granted.has(s))) {
    gmail.add("create_draft");
  }
  if ([...GMAIL_SEND_SCOPES].some(s => granted.has(s))) {
    gmail.add("send");
  }
  if ([...DRIVE_READ_SCOPES].some(s => granted.has(s))) {
    drive.add("search");
    drive.add("read");
  }
  if ([...DRIVE_WRITE_SCOPES].some(s => granted.has(s))) {
    drive.add("create_file");
  }
  return new Map<BotGoogleService, Set<string>>([
    ["calendar", calendar],
    ["gmail", gmail],
    ["drive", drive],
  ]);
}

export function googleScopeShortLabel(scope: string): string {
  const prefix = "https://www.googleapis.com/auth/";
  if (scope.startsWith(prefix)) return scope.slice(prefix.length);
  if (scope === "https://mail.google.com/") return "mail.google.com";
  return scope;
}

export function googleScopeLabels(scopes: readonly string[]): string[] {
  const ignored = new Set(["openid", "email", "profile", "https://www.googleapis.com/auth/userinfo.email", "https://www.googleapis.com/auth/userinfo.profile"]);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of scopes) {
    if (ignored.has(raw)) continue;
    const label = googleScopeShortLabel(raw).trim().slice(0, 128);
    if (label && !seen.has(label)) {
      seen.add(label);
      out.push(label);
    }
  }
  return out;
}

const REQUEST_TIMEOUT_MS = 10_000;
const MAX_RESULTS = 10;
const MAX_JSON_BYTES = 128 * 1024;
const MAX_GMAIL_MESSAGE_BYTES = 256 * 1024;
const MAX_OAUTH_BYTES = 16 * 1024;
const MAX_TEXT_BYTES = 16 * 1024;
const MAX_TITLE_LENGTH = 240;
const MAX_EXCERPT_LENGTH = 1_000;

export const GOOGLE_CALENDAR_MAX_SUMMARY = 240;
export const GOOGLE_CALENDAR_MAX_LOCATION = 400;
export const GOOGLE_CALENDAR_MAX_DESCRIPTION = 4_000;
export const GOOGLE_CALENDAR_MAX_ATTENDEES = 20;
export const GOOGLE_GMAIL_MAX_SUBJECT = 240;
export const GOOGLE_GMAIL_MAX_HEADER = 500;
export const GOOGLE_GMAIL_MAX_IN_REPLY_TO = 256;
export const GOOGLE_GMAIL_MAX_BODY_CHARS = 32_768;
export const GOOGLE_DRIVE_MAX_NAME = 200;
export const GOOGLE_DRIVE_MAX_CONTENT_CHARS = 32_768;
export const GOOGLE_DRIVE_CREATE_MIME_TYPES = ["text/plain", "text/markdown", "text/csv", "application/vnd.google-apps.document"] as const;

const EVENT_FIELDS = "id,etag,summary,description,location,start,end,htmlLink,status,updated";
const EVENT_META_FIELDS = "id,etag,summary,description,location,start,end,organizer,attendees,attendeesOmitted,recurringEventId,recurrence,extendedProperties,htmlLink,status,updated";
const FILE_FIELDS = "id,name,description,mimeType,parents,version,modifiedTime,trashed,shared";

export interface GoogleOAuthTokens {
  accessToken: string;
  refreshToken?: string;
  expiresIn: number;
  scopes?: readonly string[];
  services?: readonly BotGoogleService[];
}

export interface GoogleCalendarEventMeta {
  readonly id: string;
  readonly etag: string;
  readonly summary: string;
  readonly description?: string;
  readonly location?: string;
  readonly start: string;
  readonly end: string;
  readonly startTimeZone?: string;
  readonly endTimeZone?: string;
  readonly allDay: boolean;
  readonly organizerEmail?: string;
  readonly attendees: readonly string[];
  readonly recurringEventId?: string;
  readonly hasRecurrence: boolean;
  readonly status?: string;
  readonly updated?: string;
  readonly cetusWriteId?: string;
  readonly url?: string;
}

export interface GoogleDriveFileMeta {
  readonly id: string;
  readonly name: string;
  readonly mimeType?: string;
  readonly parents: readonly string[];
  readonly version?: string;
  readonly modifiedTime?: string;
  readonly trashed: boolean;
  readonly shared: boolean;
}

export interface GoogleItem {
  title: string;
  url?: string;
  excerpt: string;
}

export interface GoogleSearchResult extends GoogleItem {
  id: string;
}

export type GoogleCalendarRange = { timeMin: string; timeMax: string; timeZone: string };

const ERROR_MESSAGES = {
  unauthorized: "Google authorization is invalid or expired.",
  forbidden: "Google denied access to the requested resource.",
  "not-found": "Google resource was not found.",
  "precondition-failed": "Google resource changed before update; re-read and confirm again.",
  "rate-limited": "Google is rate limiting requests.",
  timeout: "Google request timed out.",
  cancelled: "Google request was cancelled.",
  "invalid-input": "Invalid Google connector input.",
  "invalid-response": "Google returned an invalid response.",
  "response-too-large": "Google response exceeded the size limit.",
  upstream: "Google request failed.",
} as const;

export class GoogleApiError extends Error {
  constructor(readonly code: keyof typeof ERROR_MESSAGES) {
    super(ERROR_MESSAGES[code]);
    this.name = "GoogleApiError";
  }
}

type JsonObject = Record<string, unknown>;
type GoogleConfig = { clientId: string; clientSecret: string; redirectUri: string };

function object(value: unknown): JsonObject | undefined {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) return value as JsonObject;
}

function entries(value: unknown): JsonObject[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new GoogleApiError("invalid-response");
  return value.slice(0, MAX_RESULTS).flatMap(item => {
    const entry = object(item);
    return entry ? [entry] : [];
  });
}

function atom(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= max && !/[\s\p{Cc}\p{Cf}\p{Cs}]/u.test(value);
}

function emailAddress(value: unknown): value is string {
  return atom(value, 254) && /^[^@]+@[^@]+$/.test(value);
}

function bearerToken(value: unknown): value is string {
  return atom(value, 8192) && /^[A-Za-z0-9._~+/-]+=*$/.test(value);
}

function itemId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,512}$/.test(value);
}

function displayText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return value.replace(/[\s\p{Cc}\p{Cs}]+/gu, " ").trim().slice(0, max).replace(/\p{Cs}$/u, "").trimEnd();
}

function withParams(path: string, params: Record<string, string>): string {
  const url = new URL(path);
  url.search = new URLSearchParams(params).toString();
  return url.toString();
}

function cancelBody(body: ReadableStream<Uint8Array> | null): void {
  void body?.cancel().catch(() => {});
}

async function boundedText(response: Response, maxBytes: number, prefix = false): Promise<string> {
  if (!prefix && Number(response.headers.get("content-length")) > maxBytes) {
    cancelBody(response.body);
    throw new GoogleApiError("response-too-large");
  }
  const reader = response.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let remaining = maxBytes;
  let text = "";
  let complete = false;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        complete = true;
        return text + decoder.decode();
      }
      if (!prefix && value.byteLength > remaining) throw new GoogleApiError("response-too-large");
      text += decoder.decode(value.subarray(0, remaining), { stream: true });
      remaining -= value.byteLength;
      if (prefix && remaining <= 0) return text;
    }
  } finally {
    if (!complete) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function jsonBody(response: Response, maxBytes: number): Promise<JsonObject> {
  const text = await boundedText(response, maxBytes);
  try {
    const value = object(JSON.parse(text));
    if (value) return value;
  } catch {
    // Parser errors can contain the provider response.
  }
  throw new GoogleApiError("invalid-response");
}

async function withDeadline<T>(parent: AbortSignal | undefined, operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
  if (parent?.aborted) throw new GoogleApiError("cancelled");
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(new GoogleApiError("timeout")), REQUEST_TIMEOUT_MS);
  const abort = () => controller.abort(new GoogleApiError("cancelled"));
  parent?.addEventListener("abort", abort, { once: true });
  let rejectOnAbort: () => void = () => {};
  try {
    const cancelled = new Promise<never>((_resolve, reject) => {
      rejectOnAbort = () => reject(controller.signal.reason);
      controller.signal.addEventListener("abort", rejectOnAbort, { once: true });
    });
    return await Promise.race([cancelled, operation(controller.signal)]);
  } catch (error) {
    if (controller.signal.aborted) throw controller.signal.reason;
    controller.abort(new GoogleApiError("cancelled"));
    throw error instanceof GoogleApiError ? error : new GoogleApiError("upstream");
  } finally {
    clearTimeout(timeout);
    parent?.removeEventListener("abort", abort);
    controller.signal.removeEventListener("abort", rejectOnAbort);
  }
}

function tokenResult(payload: JsonObject): GoogleOAuthTokens {
  const { access_token, refresh_token, expires_in, token_type, scope } = payload;
  if (!bearerToken(access_token) || (refresh_token !== undefined && !atom(refresh_token, 8192)) ||
      typeof expires_in !== "number" || !Number.isSafeInteger(expires_in) || expires_in <= 0 ||
      expires_in > Number.MAX_SAFE_INTEGER / 1000 ||
      (token_type !== undefined && (typeof token_type !== "string" || token_type.toLowerCase() !== "bearer")) ||
      (scope !== undefined && (typeof scope !== "string" || scope.length > 8192))) {
    throw new GoogleApiError("invalid-response");
  }
  const tokens: GoogleOAuthTokens = { accessToken: access_token, expiresIn: expires_in };
  if (refresh_token !== undefined) tokens.refreshToken = refresh_token;
  if (scope !== undefined) {
    const scopes = [...new Set(scope.split(/\s+/u).filter(Boolean))];
    tokens.scopes = scopes;
    const actionsMap = googleGrantedActionsFromScopes(scopes);
    tokens.services = BOT_GOOGLE_SERVICES.filter(service => (actionsMap.get(service)?.size ?? 0) > 0);
  }
  return tokens;
}

function mimeHeader(part: JsonObject, name: string): string {
  if (!Array.isArray(part.headers)) return "";
  const header = part.headers.find((value: unknown) => {
    const entry = object(value);
    return typeof entry?.name === "string" && entry.name.toLowerCase() === name;
  });
  const value = object(header)?.value;
  return typeof value === "string" ? value : "";
}

function gmailPlainText(value: unknown, depth = 0, requireBody = false): string {
  const part = object(value);
  if (requireBody && (!part || depth > 6)) throw new GoogleApiError('invalid-response');
  if (!part || depth > 6 || part.filename || /^\s*attachment\b/i.test(mimeHeader(part, "content-disposition"))) return "";
  if (part.mimeType === "text/plain") {
    const body = object(part.body);
    const data = body?.data;
    if (typeof data !== "string" || !/^[A-Za-z0-9_-]+={0,2}$/.test(data)) {
      if (requireBody) throw new GoogleApiError('invalid-response');
      return '';
    }
    if (requireBody) {
      const bytes = Buffer.from(data, 'base64url');
      const text = bytes.toString('utf8');
      if (bytes.toString('base64url') !== data.replace(/=+$/, '') || text.includes('\uFFFD')
          || body?.size !== undefined && body.size !== bytes.length || text.length > MAX_EXCERPT_LENGTH) {
        throw new GoogleApiError('invalid-response');
      }
      return text;
    }
    return Buffer.from(data.slice(0, Math.ceil(MAX_TEXT_BYTES / 3) * 4), "base64url").toString("utf8", 0, MAX_TEXT_BYTES);
  }
  if (typeof part.mimeType === "string" && part.mimeType.startsWith("multipart/") && Array.isArray(part.parts)) {
    if (requireBody && part.parts.length > 24) throw new GoogleApiError('invalid-response');
    let body = '';
    for (const child of part.parts.slice(0, 24)) {
      const text = gmailPlainText(child, depth + 1, requireBody);
      if (!text.trim()) continue;
      if (!requireBody) return text;
      if (body) throw new GoogleApiError('invalid-response');
      body = text;
    }
    return body;
  }
  return "";
}

function gmailItem(id: string, message: JsonObject, plain = ""): GoogleItem {
  const payload = object(message.payload);
  return {
    title: displayText(payload && mimeHeader(payload, "subject"), MAX_TITLE_LENGTH) || "Gmail message",
    url: `https://mail.google.com/mail/u/0/#all/${id}`,
    excerpt: displayText(plain || message.snippet, MAX_EXCERPT_LENGTH) || displayText(payload && mimeHeader(payload, "from"), MAX_EXCERPT_LENGTH),
  };
}

function calendarLink(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 1024) return;
  try {
    const url = new URL(value);
    if (url.origin !== "https://www.google.com" && url.origin !== "https://calendar.google.com") return;
    if (url.pathname !== "/calendar/event" || url.username || url.password) return;
    const id = url.searchParams.get("eid");
    if (id && /^[A-Za-z0-9_=-]+$/.test(id)) return withParams(`${url.origin}/calendar/event`, { eid: id });
  } catch {
    return;
  }
}

function calendarItem(event: JsonObject): GoogleItem {
  const start = object(event.start);
  const date = displayText(start?.dateTime ?? start?.date, 64);
  const description = displayText(event.description, MAX_EXCERPT_LENGTH);
  const url = calendarLink(event.htmlLink);
  return {
    title: displayText(event.summary, MAX_TITLE_LENGTH) || "Calendar event",
    ...(url ? { url } : {}),
    excerpt: [date, description].filter(Boolean).join(" — ").slice(0, MAX_EXCERPT_LENGTH),
  };
}

function driveItem(id: string, file: JsonObject, content?: string): GoogleItem {
  return {
    title: displayText(file.name, MAX_TITLE_LENGTH) || "Drive file",
    url: `https://drive.google.com/open?id=${id}`,
    excerpt: displayText(content, MAX_EXCERPT_LENGTH) || displayText(file.description, MAX_EXCERPT_LENGTH),
  };
}

function requireExactSingleLine(value: string, max: number, allowEmpty = false): string {
  if (typeof value !== "string" || /[\r\n\0\p{Cc}\p{Cf}\p{Cs}]/u.test(value)) {
    throw new GoogleApiError("invalid-input");
  }
  const trimmed = value.trim();
  if ((!allowEmpty && !trimmed) || trimmed.length > max) {
    throw new GoogleApiError("invalid-input");
  }
  return trimmed;
}

function requireExactText(value: string, max: number): string {
  if (typeof value !== "string" || value.includes("\0") || value.length > max) {
    throw new GoogleApiError("invalid-input");
  }
  return value;
}

function encodeMimeSubject(subject: string): string {
  const clean = requireExactSingleLine(subject, GOOGLE_GMAIL_MAX_SUBJECT);
  return /^[\x20-\x7e]*$/u.test(clean) ? clean : `=?UTF-8?B?${Buffer.from(clean, "utf8").toString("base64")}?=`;
}

function buildRawEmail(input: {
  readonly to: string;
  readonly subject: string;
  readonly body: string;
  readonly cc?: string;
  readonly bcc?: string;
  readonly inReplyTo?: string;
}): string {
  const to = requireExactSingleLine(input.to, GOOGLE_GMAIL_MAX_HEADER);
  const cc = input.cc !== undefined && input.cc !== "" ? requireExactSingleLine(input.cc, GOOGLE_GMAIL_MAX_HEADER) : undefined;
  const bcc = input.bcc !== undefined && input.bcc !== "" ? requireExactSingleLine(input.bcc, GOOGLE_GMAIL_MAX_HEADER) : undefined;
  const inReplyTo = input.inReplyTo !== undefined && input.inReplyTo !== "" ? requireExactSingleLine(input.inReplyTo, GOOGLE_GMAIL_MAX_IN_REPLY_TO) : undefined;
  const exactBody = requireExactText(input.body, GOOGLE_GMAIL_MAX_BODY_CHARS);
  if (!exactBody) throw new GoogleApiError("invalid-input");
  const headers = [
    `To: ${to}`,
    ...(cc ? [`Cc: ${cc}`] : []),
    ...(bcc ? [`Bcc: ${bcc}`] : []),
    ...(inReplyTo ? [`In-Reply-To: ${inReplyTo}`] : []),
    `Subject: ${encodeMimeSubject(input.subject)}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
  ];
  const bodyB64 = Buffer.from(exactBody, "utf8").toString("base64");
  const message = `${headers.join("\r\n")}\r\n\r\n${bodyB64}`;
  return Buffer.from(message, "utf8").toString("base64url");
}

function calendarTime(value: string): { date: string } | { dateTime: string } {
  const trimmed = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/u.test(trimmed)) return { date: trimmed };
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u.test(trimmed)) {
    return { dateTime: trimmed };
  }
  throw new GoogleApiError("invalid-input");
}

/** Calendar stores a zone on each supplied dateTime, never on the event or an all-day date. */
export function canApplyCalendarTimeZone(input: { timeZone?: string; start?: string; end?: string }): boolean {
  if (input.timeZone === undefined) return true;
  const bounds = [input.start, input.end].filter(value => value !== undefined);
  if (!bounds.length || bounds.some(value => !value.includes("T")) || !atom(input.timeZone, 64)) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: input.timeZone });
    return true;
  } catch {
    return false;
  }
}

export class GoogleApi {
  readonly #config: GoogleConfig;
  readonly #fetch: typeof fetch;

  constructor(config: GoogleConfig, fetcher: typeof fetch = fetch) {
    const { clientId, clientSecret, redirectUri } = config;
    if (!atom(clientId, 512) || !atom(clientSecret, 8192) || !atom(redirectUri, 1024)) {
      throw new GoogleApiError("invalid-input");
    }
    this.#config = { clientId, clientSecret, redirectUri };
    this.#fetch = fetcher;
  }

  authorizationUrl(state: string, challenge: string, scopes: readonly string[], loginHint?: string): string {
    const allowedScopes = new Set<string>([
      "openid",
      "email",
      GOOGLE_SCOPE_CALENDAR_READONLY,
      GOOGLE_SCOPE_CALENDAR_WRITE,
      GOOGLE_SCOPE_GMAIL_READONLY,
      GOOGLE_SCOPE_GMAIL_COMPOSE,
      GOOGLE_SCOPE_GMAIL_SEND,
      GOOGLE_SCOPE_DRIVE_READONLY,
      GOOGLE_SCOPE_DRIVE_FILE,
    ]);
    if (!atom(state, 512) || !atom(challenge, 128) || !Array.isArray(scopes) || !scopes.length
        || scopes.length > 16 || !scopes.every(s => typeof s === "string" && allowedScopes.has(s))
        || (loginHint !== undefined && !atom(loginHint, 254))) throw new GoogleApiError("invalid-input");
    const url = withParams(GOOGLE_AUTH_URL, {
      client_id: this.#config.clientId,
      redirect_uri: this.#config.redirectUri,
      response_type: "code",
      scope: ["openid", "email", ...new Set(scopes.filter(s => s !== "openid" && s !== "email"))].join(" "),
      state,
      code_challenge: challenge,
      code_challenge_method: "S256",
      access_type: "offline",
      prompt: "consent",
      ...(loginHint ? { login_hint: loginHint } : {}),
    });
    if (!isBotGoogleAuthorizationUrl(url)) throw new GoogleApiError("invalid-input");
    return url;
  }

  exchange(code: string, verifier: string, signal?: AbortSignal): Promise<GoogleOAuthTokens> {
    return withDeadline(signal, async deadline => {
      if (!atom(code, 4096) || !atom(verifier, 128)) throw new GoogleApiError("invalid-input");
      return this.#tokenRequest({ grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: this.#config.redirectUri }, deadline);
    });
  }

  refresh(refreshToken: string, signal?: AbortSignal): Promise<GoogleOAuthTokens> {
    return withDeadline(signal, async deadline => {
      if (!atom(refreshToken, 8192)) throw new GoogleApiError("invalid-input");
      return this.#tokenRequest({ grant_type: "refresh_token", refresh_token: refreshToken }, deadline);
    });
  }

  identity(accessToken: string, signal?: AbortSignal): Promise<{ subject: string; email: string }> {
    return withDeadline(signal, async deadline => {
      const response = await this.#get(GOOGLE_USERINFO_URL, accessToken, deadline);
      const { sub, email, email_verified } = await jsonBody(response, MAX_OAUTH_BYTES);
      if (!atom(sub, 255) || !emailAddress(email) || typeof email_verified !== "boolean") throw new GoogleApiError("invalid-response");
      if (!email_verified) throw new GoogleApiError("forbidden");
      return { subject: sub, email };
    });
  }

  search(
    accessToken: string,
    service: BotGoogleService,
    query: string,
    signal?: AbortSignal,
    options?: { readonly driveAllowedIds?: readonly string[]; range?: GoogleCalendarRange; requireComplete?: boolean; checkAccess?: () => void },
  ): Promise<GoogleSearchResult[]> {
    return withDeadline(signal, async deadline => {
      if (typeof query !== "string" || query.length > 400 || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(query)) throw new GoogleApiError("invalid-input");
      const phrase = query.trim();
      switch (service) {
        case "gmail": return this.#searchGmail(accessToken, phrase, deadline, options?.requireComplete, options?.checkAccess);
        case "calendar": return this.#searchCalendar(accessToken, phrase, deadline, options?.range, options?.requireComplete);
        case "drive": return this.#searchDrive(accessToken, phrase, deadline, options?.driveAllowedIds);
        default: throw new GoogleApiError("invalid-input");
      }
    });
  }

  read(
    accessToken: string,
    service: BotGoogleService,
    id: string,
    signal?: AbortSignal,
    options?: { readonly driveAllowedIds?: readonly string[]; requireBody?: boolean },
  ): Promise<GoogleItem | null> {
    return withDeadline(signal, async deadline => {
      if (!itemId(id)) throw new GoogleApiError("invalid-input");
      switch (service) {
        case "gmail": {
          let message: JsonObject | null;
          try {
            message = await this.#gmailMessage(accessToken, id, deadline, true);
          } catch (error) {
            if (options?.requireBody || !(error instanceof GoogleApiError) || error.code !== "response-too-large") throw error;
            message = await this.#gmailMessage(accessToken, id, deadline);
          }
          if (!message) return null;
          const plain = gmailPlainText(message.payload, 0, options?.requireBody);
          if (options?.requireBody && !plain.trim()) throw new GoogleApiError('invalid-response');
          const item = gmailItem(id, message, plain);
          return options?.requireBody ? { ...item, excerpt: plain } : item;
        }
        case "calendar": {
          const url = withParams(`${CALENDAR_EVENTS}/${id}`, { fields: EVENT_FIELDS });
          const response = await this.#get(url, accessToken, deadline, { missing: true });
          if (!response) return null;
          const event = await jsonBody(response, MAX_JSON_BYTES);
          if (event.id !== id) throw new GoogleApiError("invalid-response");
          return event.status === "cancelled" ? null : calendarItem(event);
        }
        case "drive": return this.#readDrive(accessToken, id, deadline, options?.driveAllowedIds);
        default: throw new GoogleApiError("invalid-input");
      }
    });
  }

  sendMail(accessToken: string, input: {
    readonly to: string;
    readonly subject: string;
    readonly body: string;
    readonly cc?: string;
    readonly bcc?: string;
    readonly threadId?: string;
    readonly inReplyTo?: string;
  }, signal?: AbortSignal): Promise<GoogleSearchResult> {
    return withDeadline(signal, async deadline => {
      const raw = buildRawEmail(input);
      const body: JsonObject = { raw };
      if (input.threadId) {
        if (!itemId(input.threadId)) throw new GoogleApiError("invalid-input");
        body.threadId = input.threadId;
      }
      const response = await this.#sendJson("POST", `${GMAIL_MESSAGES}/send`, accessToken, body, deadline);
      const created = await jsonBody(response, MAX_JSON_BYTES);
      if (!itemId(created.id)) throw new GoogleApiError("invalid-response");
      return {
        id: created.id,
        title: displayText(input.subject, MAX_TITLE_LENGTH) || "Sent Gmail message",
        url: `https://mail.google.com/mail/u/0/#all/${created.id}`,
        excerpt: `Sent to ${displayText(input.to, 200)}`,
      };
    });
  }

  createDraft(accessToken: string, input: {
    readonly to: string;
    readonly subject: string;
    readonly body: string;
    readonly cc?: string;
    readonly bcc?: string;
    readonly threadId?: string;
  }, signal?: AbortSignal): Promise<GoogleSearchResult> {
    return withDeadline(signal, async deadline => {
      const raw = buildRawEmail(input);
      const message: JsonObject = { raw };
      if (input.threadId) {
        if (!itemId(input.threadId)) throw new GoogleApiError("invalid-input");
        message.threadId = input.threadId;
      }
      const response = await this.#sendJson("POST", GMAIL_DRAFTS, accessToken, { message }, deadline);
      const created = await jsonBody(response, MAX_JSON_BYTES);
      if (!itemId(created.id)) throw new GoogleApiError("invalid-response");
      const msg = object(created.message);
      const msgId = msg && itemId(msg.id) ? msg.id : undefined;
      return {
        id: created.id,
        title: displayText(input.subject, MAX_TITLE_LENGTH) || "Gmail draft",
        url: msgId ? `https://mail.google.com/mail/u/0/#all/${msgId}` : undefined,
        excerpt: `Draft created for ${displayText(input.to, 200)}`,
      };
    });
  }

  readCalendarEventMeta(accessToken: string, id: string, signal?: AbortSignal): Promise<GoogleCalendarEventMeta | null> {
    return withDeadline(signal, async deadline => {
      if (!itemId(id)) throw new GoogleApiError("invalid-input");
      const url = withParams(`${CALENDAR_EVENTS}/${id}`, { fields: EVENT_META_FIELDS });
      const response = await this.#get(url, accessToken, deadline, { missing: true });
      if (!response) return null;
      const event = await jsonBody(response, MAX_JSON_BYTES);
      if (event.id !== id) throw new GoogleApiError("invalid-response");
      if (event.status === "cancelled") return null;
      const startObj = object(event.start);
      const endObj = object(event.end);
      const allDay = typeof startObj?.date === "string";
      const start = displayText(startObj?.dateTime ?? startObj?.date, 64);
      const end = displayText(endObj?.dateTime ?? endObj?.date, 64);
      const organizer = object(event.organizer);
      // This response backs both approval and reconciliation. Never compare a partial guest list
      // or a shortened, whitespace-normalized display value with the approved data.
      if (event.attendeesOmitted === true || (event.attendees !== undefined && !Array.isArray(event.attendees))) {
        throw new GoogleApiError("invalid-response");
      }
      const attendees = (event.attendees ?? []).map(item => {
        const email = object(item)?.email;
        if (!emailAddress(email)) throw new GoogleApiError("invalid-response");
        return email;
      });
      const etag = typeof event.etag === "string" && event.etag.trim() ? event.etag.trim().slice(0, 256) : "";
      const extPriv = object(object(event.extendedProperties)?.private);
      const cetusWriteId = typeof extPriv?.cetusWriteId === "string" && extPriv.cetusWriteId.trim()
        ? extPriv.cetusWriteId.trim().slice(0, 128)
        : undefined;
      return {
        id,
        etag,
        summary: typeof event.summary === "string" ? event.summary : "",
        ...(typeof event.description === "string" ? { description: event.description } : {}),
        ...(typeof event.location === "string" ? { location: event.location } : {}),
        start,
        end,
        ...(typeof startObj?.timeZone === "string" ? { startTimeZone: startObj.timeZone } : {}),
        ...(typeof endObj?.timeZone === "string" ? { endTimeZone: endObj.timeZone } : {}),
        allDay,
        ...(typeof organizer?.email === "string" ? { organizerEmail: displayText(organizer.email, 254) } : {}),
        attendees,
        ...(typeof event.recurringEventId === "string" ? { recurringEventId: displayText(event.recurringEventId, 512) } : {}),
        hasRecurrence: Array.isArray(event.recurrence) && event.recurrence.length > 0,
        ...(typeof event.status === "string" ? { status: displayText(event.status, 64) } : {}),
        ...(typeof event.updated === "string" ? { updated: displayText(event.updated, 64) } : {}),
        ...(cetusWriteId ? { cetusWriteId } : {}),
        ...(calendarLink(event.htmlLink) ? { url: calendarLink(event.htmlLink) } : {}),
      };
    });
  }

  readDriveFileMeta(accessToken: string, id: string, signal?: AbortSignal): Promise<GoogleDriveFileMeta | null> {
    return withDeadline(signal, async deadline => {
      if (!itemId(id)) throw new GoogleApiError("invalid-input");
      const url = withParams(`${DRIVE_FILES}/${id}`, { fields: FILE_FIELDS, supportsAllDrives: "true" });
      const response = await this.#get(url, accessToken, deadline, { missing: true });
      if (!response) return null;
      const file = await jsonBody(response, MAX_JSON_BYTES);
      if (file.id !== id) throw new GoogleApiError("invalid-response");
      const parents = Array.isArray(file.parents) ? file.parents.filter(itemId) : [];
      return {
        id,
        name: displayText(file.name, MAX_TITLE_LENGTH) || "Drive file",
        ...(typeof file.mimeType === "string" ? { mimeType: displayText(file.mimeType, 128) } : {}),
        parents,
        ...(typeof file.version === "string" || typeof file.version === "number" ? { version: String(file.version) } : {}),
        ...(typeof file.modifiedTime === "string" ? { modifiedTime: displayText(file.modifiedTime, 64) } : {}),
        trashed: file.trashed === true,
        shared: file.shared === true,
      };
    });
  }

  createCalendarEvent(accessToken: string, input: {
    readonly id?: string;
    readonly summary: string;
    readonly start: string;
    readonly end: string;
    readonly timeZone?: string;
    readonly description?: string;
    readonly location?: string;
    readonly attendees?: readonly string[];
    readonly sendUpdates?: "all" | "externalOnly" | "none";
  }, signal?: AbortSignal): Promise<GoogleSearchResult & { readonly etag?: string; readonly updated?: string }> {
    return withDeadline(signal, async deadline => {
      const summary = requireExactSingleLine(input.summary, GOOGLE_CALENDAR_MAX_SUMMARY);
      if (input.id !== undefined && !/^[a-v0-9]{5,1024}$/.test(input.id)) throw new GoogleApiError("invalid-input");
      if (!canApplyCalendarTimeZone(input)) throw new GoogleApiError("invalid-input");
      const startObj = calendarTime(input.start);
      const endObj = calendarTime(input.end);
      const description = input.description !== undefined ? requireExactText(input.description, GOOGLE_CALENDAR_MAX_DESCRIPTION) : undefined;
      const location = input.location !== undefined ? requireExactSingleLine(input.location, GOOGLE_CALENDAR_MAX_LOCATION, true) : undefined;
      let attendeesPayload: Array<{ email: string }> | undefined;
      if (input.attendees !== undefined) {
        if (input.attendees.length > GOOGLE_CALENDAR_MAX_ATTENDEES) throw new GoogleApiError("invalid-input");
        attendeesPayload = input.attendees.map(raw => {
          const clean = raw.trim().toLowerCase();
          if (!emailAddress(clean)) throw new GoogleApiError("invalid-input");
          return { email: clean };
        });
      }
      const payload: JsonObject = {
        ...(input.id ? { id: input.id } : {}),
        summary,
        start: "dateTime" in startObj && input.timeZone ? { ...startObj, timeZone: input.timeZone } : startObj,
        end: "dateTime" in endObj && input.timeZone ? { ...endObj, timeZone: input.timeZone } : endObj,
        ...(description !== undefined ? { description } : {}),
        ...(location !== undefined ? { location } : {}),
        ...(attendeesPayload && attendeesPayload.length > 0 ? { attendees: attendeesPayload } : {}),
      };
      const url = withParams(CALENDAR_EVENTS, {
        fields: EVENT_FIELDS,
        ...(input.sendUpdates ? { sendUpdates: input.sendUpdates } : {}),
      });
      const response = await this.#sendJson("POST", url, accessToken, payload, deadline);
      const event = await jsonBody(response, MAX_JSON_BYTES);
      if (!itemId(event.id) || (input.id !== undefined && event.id !== input.id)) {
        throw new GoogleApiError("invalid-response");
      }
      return {
        id: event.id,
        ...(typeof event.etag === "string" ? { etag: event.etag } : {}),
        ...(typeof event.updated === "string" ? { updated: event.updated } : {}),
        ...calendarItem(event),
      };
    });
  }

  updateCalendarEvent(accessToken: string, input: {
    readonly id: string;
    readonly ifMatch?: string;
    readonly writeToken?: string;
    readonly summary?: string;
    readonly start?: string;
    readonly end?: string;
    readonly timeZone?: string;
    readonly description?: string;
    readonly location?: string;
    readonly attendees?: readonly string[];
    readonly sendUpdates?: "all" | "externalOnly" | "none";
  }, signal?: AbortSignal): Promise<GoogleSearchResult & { readonly etag?: string; readonly updated?: string }> {
    return withDeadline(signal, async deadline => {
      if (!itemId(input.id)) throw new GoogleApiError("invalid-input");
      if (!canApplyCalendarTimeZone(input)) throw new GoogleApiError("invalid-input");
      const summary = input.summary !== undefined ? requireExactSingleLine(input.summary, GOOGLE_CALENDAR_MAX_SUMMARY) : undefined;
      const startObj = input.start !== undefined ? calendarTime(input.start) : undefined;
      const endObj = input.end !== undefined ? calendarTime(input.end) : undefined;
      const description = input.description !== undefined ? requireExactText(input.description, GOOGLE_CALENDAR_MAX_DESCRIPTION) : undefined;
      const location = input.location !== undefined ? requireExactSingleLine(input.location, GOOGLE_CALENDAR_MAX_LOCATION, true) : undefined;
      let attendeesPayload: Array<{ email: string }> | undefined;
      if (input.attendees !== undefined) {
        if (input.attendees.length > GOOGLE_CALENDAR_MAX_ATTENDEES) throw new GoogleApiError("invalid-input");
        attendeesPayload = input.attendees.map(raw => {
          const clean = raw.trim().toLowerCase();
          if (!emailAddress(clean)) throw new GoogleApiError("invalid-input");
          return { email: clean };
        });
      }
      const payload: JsonObject = {
        ...(summary !== undefined ? { summary } : {}),
        ...(startObj ? { start: "dateTime" in startObj && input.timeZone ? { ...startObj, timeZone: input.timeZone } : startObj } : {}),
        ...(endObj ? { end: "dateTime" in endObj && input.timeZone ? { ...endObj, timeZone: input.timeZone } : endObj } : {}),
        ...(description !== undefined ? { description } : {}),
        ...(location !== undefined ? { location } : {}),
        ...(attendeesPayload !== undefined ? { attendees: attendeesPayload } : {}),
        ...(input.writeToken ? { extendedProperties: { private: { cetusWriteId: input.writeToken.slice(0, 128) } } } : {}),
      };
      const url = withParams(`${CALENDAR_EVENTS}/${input.id}`, {
        fields: EVENT_FIELDS,
        ...(input.sendUpdates ? { sendUpdates: input.sendUpdates } : {}),
      });
      const response = await this.#sendJson("PATCH", url, accessToken, payload, deadline, input.ifMatch ? { "if-match": input.ifMatch } : undefined);
      const event = await jsonBody(response, MAX_JSON_BYTES);
      if (event.id !== input.id) {
        throw new GoogleApiError("invalid-response");
      }
      return {
        id: event.id,
        ...(typeof event.etag === "string" ? { etag: event.etag } : {}),
        ...(typeof event.updated === "string" ? { updated: event.updated } : {}),
        ...calendarItem(event),
      };
    });
  }

  deleteCalendarEvent(
    accessToken: string,
    id: string,
    signal?: AbortSignal,
    options?: { readonly ifMatch?: string; readonly sendUpdates?: "all" | "externalOnly" | "none" },
  ): Promise<GoogleSearchResult> {
    return withDeadline(signal, async deadline => {
      if (!itemId(id)) throw new GoogleApiError("invalid-input");
      if (!bearerToken(accessToken)) throw new GoogleApiError("invalid-input");
      const url = options?.sendUpdates
        ? withParams(`${CALENDAR_EVENTS}/${id}`, { sendUpdates: options.sendUpdates })
        : `${CALENDAR_EVENTS}/${id}`;
      const response = await this.#request(url, {
        method: "DELETE",
        headers: {
          authorization: `Bearer ${accessToken}`,
          ...(options?.ifMatch ? { "if-match": options.ifMatch } : {}),
        },
      }, deadline);
      this.#checkResponse(response);
      cancelBody(response.body);
      if (response.status !== 204 && response.status !== 200) throw new GoogleApiError("invalid-response");
      return { id, title: "Deleted calendar event", excerpt: `Deleted event ${id}` };
    });
  }

  createDriveFile(accessToken: string, input: {
    readonly name: string;
    readonly content: string;
    readonly mimeType?: string;
    readonly parentId?: string;
  }, signal?: AbortSignal): Promise<GoogleSearchResult> {
    return withDeadline(signal, async deadline => {
      if (!bearerToken(accessToken)) throw new GoogleApiError("invalid-input");
      const name = requireExactSingleLine(input.name, GOOGLE_DRIVE_MAX_NAME);
      const content = requireExactText(input.content, GOOGLE_DRIVE_MAX_CONTENT_CHARS);
      if (input.parentId !== undefined && !itemId(input.parentId)) throw new GoogleApiError("invalid-input");
      const targetMime = input.mimeType ?? "text/plain";
      if (!GOOGLE_DRIVE_CREATE_MIME_TYPES.some(type => type === targetMime)) throw new GoogleApiError("invalid-input");
      const mediaMime = targetMime === "application/vnd.google-apps.document" ? "text/plain" : targetMime;
      const boundary = `cetus_drive_${Date.now().toString(36)}`;
      const metadata = JSON.stringify({
        name,
        mimeType: targetMime,
        ...(input.parentId ? { parents: [input.parentId] } : {}),
      });
      const body = [
        `--${boundary}`,
        "Content-Type: application/json; charset=UTF-8",
        "",
        metadata,
        `--${boundary}`,
        `Content-Type: ${mediaMime}; charset=UTF-8`,
        "",
        content,
        `--${boundary}--`,
      ].join("\r\n");
      const url = withParams(DRIVE_UPLOAD_FILES, { uploadType: "multipart", fields: FILE_FIELDS, supportsAllDrives: "true" });
      const response = await this.#request(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${accessToken}`,
          accept: "application/json",
          "content-type": `multipart/related; boundary=${boundary}`,
        },
        body,
      }, deadline);
      this.#checkResponse(response);
      const file = await jsonBody(response, MAX_JSON_BYTES);
      if (!itemId(file.id)) throw new GoogleApiError("invalid-response");
      return { id: file.id, ...driveItem(file.id, file, content.slice(0, MAX_EXCERPT_LENGTH)) };
    });
  }

  updateDriveFile(accessToken: string, input: {
    readonly id: string;
    readonly content: string;
    readonly mimeType?: string;
  }, signal?: AbortSignal): Promise<GoogleSearchResult> {
    return withDeadline(signal, async deadline => {
      if (!itemId(input.id) || !bearerToken(accessToken)) throw new GoogleApiError("invalid-input");
      const mediaMime = input.mimeType === "text/markdown" || input.mimeType === "text/csv" ? input.mimeType : "text/plain";
      const url = withParams(`${DRIVE_UPLOAD_FILES}/${input.id}`, { uploadType: "media", fields: FILE_FIELDS, supportsAllDrives: "true" });
      const response = await this.#request(url, {
        method: "PATCH",
        headers: {
          authorization: `Bearer ${accessToken}`,
          accept: "application/json",
          "content-type": `${mediaMime}; charset=UTF-8`,
        },
        body: input.content.slice(0, MAX_TEXT_BYTES * 2),
      }, deadline);
      this.#checkResponse(response);
      const file = await jsonBody(response, MAX_JSON_BYTES);
      return { id: input.id, ...driveItem(input.id, file, input.content.slice(0, MAX_EXCERPT_LENGTH)) };
    });
  }

  async #sendJson(
    method: "POST" | "PATCH",
    url: string,
    token: string,
    payload: JsonObject,
    signal: AbortSignal,
    extraHeaders?: Record<string, string>,
  ): Promise<Response> {
    if (!bearerToken(token)) throw new GoogleApiError("invalid-input");
    const response = await this.#request(url, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/json",
        "content-type": "application/json; charset=UTF-8",
        ...extraHeaders,
      },
      body: JSON.stringify(payload),
    }, signal);
    this.#checkResponse(response);
    return response;
  }

  async #tokenRequest(params: Record<string, string>, signal: AbortSignal): Promise<GoogleOAuthTokens> {
    const response = await this.#request(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: this.#config.clientId, client_secret: this.#config.clientSecret, ...params }),
    }, signal);
    if (!response.redirected && response.status === 400) {
      // OAuth's structured error code is useful. Its description may contain secrets.
      const error = await jsonBody(response, MAX_OAUTH_BYTES).catch(() => undefined);
      if (error?.error === "invalid_grant") throw new GoogleApiError("unauthorized");
    }
    this.#checkResponse(response);
    return tokenResult(await jsonBody(response, MAX_OAUTH_BYTES));
  }

  #checkResponse(response: Response): void {
    if (!response.redirected && response.ok) return;
    if (!response.bodyUsed) cancelBody(response.body);
    if (!response.redirected) {
      if (response.status === 401) throw new GoogleApiError("unauthorized");
      if (response.status === 403) throw new GoogleApiError("forbidden");
      if (response.status === 404 || response.status === 410) throw new GoogleApiError("not-found");
      if (response.status === 412) throw new GoogleApiError("precondition-failed");
      if (response.status === 429) throw new GoogleApiError("rate-limited");
    }
    throw new GoogleApiError("upstream");
  }

  async #request(url: string, init: RequestInit, signal: AbortSignal): Promise<Response> {
    signal.throwIfAborted();
    const response = await this.#fetch(url, { ...init, signal, redirect: "error" });
    if (signal.aborted) {
      cancelBody(response.body);
      signal.throwIfAborted();
    }
    return response;
  }

  async #get(url: string, token: string, signal: AbortSignal): Promise<Response>;
  async #get(url: string, token: string, signal: AbortSignal, options: { missing: true; accept?: string; range?: string }): Promise<Response | null>;
  async #get(url: string, token: string, signal: AbortSignal, options?: { missing: true; accept?: string; range?: string }): Promise<Response | null> {
    if (!bearerToken(token)) throw new GoogleApiError("invalid-input");
    const headers: Record<string, string> = { authorization: `Bearer ${token}`, accept: options?.accept ?? "application/json" };
    if (options?.range) headers.range = options.range;
    const response = await this.#request(url, { method: "GET", headers }, signal);
    if (!response.redirected && options?.missing && (response.status === 404 || response.status === 410)) {
      cancelBody(response.body);
      return null;
    }
    this.#checkResponse(response);
    return response;
  }

  async #gmailMessage(token: string, id: string, signal: AbortSignal, full = false): Promise<JsonObject | null> {
    const url = new URL(`${GMAIL_MESSAGES}/${id}`);
    url.searchParams.set("format", full ? "full" : "metadata");
    url.searchParams.set("fields", full ? "id,snippet,payload" : "id,snippet,payload(headers)");
    if (!full) {
      url.searchParams.append("metadataHeaders", "Subject");
      url.searchParams.append("metadataHeaders", "From");
    }
    const response = await this.#get(url.toString(), token, signal, { missing: true });
    if (!response) return null;
    const message = await jsonBody(response, full ? MAX_GMAIL_MESSAGE_BYTES : MAX_JSON_BYTES);
    if (message.id !== id) throw new GoogleApiError("invalid-response");
    return message;
  }

  async #searchGmail(token: string, query: string, signal: AbortSignal, requireComplete = false, checkAccess?: () => void): Promise<GoogleSearchResult[]> {
    const fields = requireComplete ? 'messages(id),nextPageToken,resultSizeEstimate' : 'messages(id)';
    const url = withParams(GMAIL_MESSAGES, { q: query, maxResults: String(MAX_RESULTS), fields });
    const payload = await jsonBody(await this.#get(url, token, signal), MAX_JSON_BYTES);
    const ids = new Set(entries(payload.messages).map(item => item.id).filter(itemId));
    if (requireComplete) {
      if (payload.nextPageToken !== undefined || (Array.isArray(payload.messages)
        ? ids.size !== payload.messages.length : payload.resultSizeEstimate !== 0)) throw new GoogleApiError('invalid-response');
      const results: GoogleSearchResult[] = [];
      for (const id of ids) {
        signal.throwIfAborted();
        checkAccess?.();
        const message = await this.#gmailMessage(token, id, signal);
        if (!message) throw new GoogleApiError('invalid-response');
        results.push({ id, ...gmailItem(id, message) });
      }
      return results;
    }
    const results = await Promise.all([...ids].map(async id => {
      const message = await this.#gmailMessage(token, id, signal);
      return message ? { id, ...gmailItem(id, message) } : null;
    }));
    return results.filter(result => result !== null);
  }

  async #searchCalendar(token: string, query: string, signal: AbortSignal, range?: GoogleCalendarRange, requireComplete = false): Promise<GoogleSearchResult[]> {
    const url = withParams(CALENDAR_EVENTS, {
      singleEvents: "true",
      showDeleted: "false",
      maxResults: String(MAX_RESULTS),
      fields: `items(${EVENT_FIELDS})${requireComplete ? ',nextPageToken' : ''}`,
      ...(query ? { q: query } : {}),
      ...(range ? { timeMin: range.timeMin, timeMax: range.timeMax, timeZone: range.timeZone, orderBy: 'startTime' }
        : !query ? { timeMin: new Date().toISOString(), orderBy: "startTime" } : {}),
    });
    const payload = await jsonBody(await this.#get(url, token, signal), MAX_JSON_BYTES);
    const events = entries(payload.items);
    if (requireComplete && (payload.nextPageToken !== undefined || !Array.isArray(payload.items)
        || events.length !== payload.items.length || events.some(event => !itemId(event.id)))) throw new GoogleApiError('invalid-response');
    return events.flatMap(event => itemId(event.id) && event.status !== "cancelled"
      ? [{ id: event.id, ...calendarItem(event) }]
      : []);
  }

  async #searchDrive(
    token: string,
    query: string,
    signal: AbortSignal,
    allowedIds?: readonly string[],
  ): Promise<GoogleSearchResult[]> {
    const allowedSet = allowedIds !== undefined ? new Set(allowedIds.filter(itemId)) : null;
    if (allowedIds !== undefined && (!allowedSet || allowedSet.size === 0 || allowedSet.size !== allowedIds.length)) {
      throw new GoogleApiError("forbidden");
    }
    const term = query.replaceAll("\\", "\\\\").replaceAll("'", "\\'");
    const clauses = ["trashed = false"];
    if (allowedSet) {
      const parentClause = [...allowedSet]
        .map(id => `'${id.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}' in parents`)
        .join(" or ");
      clauses.push(`(${parentClause})`);
    }
    if (query) {
      clauses.push(`(name contains '${term}' or fullText contains '${term}')`);
    }
    const url = withParams(DRIVE_FILES, {
      q: clauses.join(" and "),
      pageSize: String(MAX_RESULTS),
      fields: `files(${FILE_FIELDS})`,
      orderBy: "modifiedTime desc",
      supportsAllDrives: "true",
      includeItemsFromAllDrives: "true",
    });
    const payload = await jsonBody(await this.#get(url, token, signal), MAX_JSON_BYTES);
    const out: GoogleSearchResult[] = [];
    const seen = new Set<string>();
    for (const file of entries(payload.files)) {
      if (!itemId(file.id) || file.trashed === true) continue;
      if (allowedSet) {
        const parents = Array.isArray(file.parents) ? file.parents.filter(itemId) : [];
        if (!allowedSet.has(file.id) && !parents.some(p => allowedSet.has(p))) continue;
      }
      if (seen.has(file.id)) continue;
      seen.add(file.id);
      out.push({ id: file.id, ...driveItem(file.id, file) });
    }
    // If specific file IDs (not just folders) were selected, include matching directly-selected files.
    if (allowedSet && out.length < MAX_RESULTS) {
      const lowerQuery = query.toLowerCase();
      for (const directId of allowedSet) {
        if (seen.has(directId) || out.length >= MAX_RESULTS) continue;
        const meta = await this.readDriveFileMeta(token, directId, signal).catch(() => null);
        if (!meta || meta.trashed || meta.mimeType === "application/vnd.google-apps.folder") continue;
        if (lowerQuery && !meta.name.toLowerCase().includes(lowerQuery)) continue;
        seen.add(meta.id);
        out.push({
          id: meta.id,
          title: meta.name,
          url: `https://drive.google.com/open?id=${meta.id}`,
          excerpt: "",
        });
      }
    }
    return out;
  }

  async #readDrive(
    token: string,
    id: string,
    signal: AbortSignal,
    allowedIds?: readonly string[],
  ): Promise<GoogleItem | null> {
    const allowedSet = allowedIds !== undefined ? new Set(allowedIds.filter(itemId)) : null;
    if (allowedIds !== undefined && (!allowedSet || allowedSet.size === 0 || allowedSet.size !== allowedIds.length)) {
      throw new GoogleApiError("forbidden");
    }
    const path = `${DRIVE_FILES}/${id}`;
    const url = withParams(path, { fields: `${FILE_FIELDS},trashed,size,capabilities(canDownload)`, supportsAllDrives: "true" });
    const response = await this.#get(url, token, signal, { missing: true });
    if (!response) return null;
    const file = await jsonBody(response, MAX_JSON_BYTES);
    if (file.id !== id) throw new GoogleApiError("invalid-response");
    if (file.trashed === true) return null;
    if (allowedSet) {
      const parents = Array.isArray(file.parents) ? file.parents.filter(itemId) : [];
      if (!allowedSet.has(id) && !parents.some(p => allowedSet.has(p))) {
        throw new GoogleApiError("forbidden");
      }
    }
    if (object(file.capabilities)?.canDownload === false || file.size === "0") return driveItem(id, file);
    const mime = file.mimeType;
    let media: Response | null;
    let accepted: string;
    if (mime === "application/vnd.google-apps.document" || mime === "application/vnd.google-apps.spreadsheet") {
      accepted = mime === "application/vnd.google-apps.document" ? "text/plain" : "text/csv";
      media = await this.#get(withParams(`${path}/export`, { mimeType: accepted }), token, signal, { missing: true, accept: accepted });
    } else if (mime === "text/plain" || mime === "text/markdown" || mime === "text/csv") {
      accepted = mime;
      media = await this.#get(withParams(path, { alt: "media", supportsAllDrives: "true" }), token, signal, {
        missing: true,
        accept: accepted,
        range: `bytes=0-${MAX_TEXT_BYTES - 1}`,
      });
    } else {
      return driveItem(id, file);
    }
    if (!media) return null;
    const contentType = media.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    if (contentType !== accepted && contentType !== "text/plain" && contentType !== "application/octet-stream") {
      cancelBody(media.body);
      throw new GoogleApiError("invalid-response");
    }
    return driveItem(id, file, await boundedText(media, MAX_TEXT_BYTES, true));
  }
}
