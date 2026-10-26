/** Experimental DSH web-login compatibility; no React Native/platform imports.
 * Protocol evidence: installed dsh-deepseek-account-platform/lib/index.js and
 * types/protocol.js, plus dsh-deepseek-account/lib/index.js client headers.
 */
import type { KeyValueStore } from "../contracts/storage.ts";

export const ACCOUNT_SESSION_SETTING = "dsh-mobile/agent/deepseek-account-session";
/** Internal inference consumers must use this fixed origin with getToken(). */
export const ACCOUNT_API_ORIGIN = "https://api.deepseek.com";
const ISSUER = "https://platform.deepseek.com";
const REQUEST_TIMEOUT_MS = 30_000;
const ATTEMPT_TTL_MS = 5 * 60_000;
const MAX_RESPONSE_BYTES = 65_536;
const RANDOM_TOKEN = /^[A-Za-z0-9_-]{43}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type AccountLoginPhase = "preparing" | "opening-browser" | "waiting-browser" | "exchanging" | "saving";
type ErrorCode = "protocol" | "network" | "timeout" | "expired" | "cancelled" | "storage" | "blocked" | "rate-limited" | "service" | "browser";
class AccountError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode) {
    super("account: " + code);
    this.name = "AccountError";
    this.code = code;
  }
}
export interface DeepSeekAccountOptions {
  /** Supply a SecureStore-backed namespace in the composition root. */
  store: KeyValueStore;
  callback: {
    start(state: string): Promise<{ redirectUri: string }>;
    /** Native verifies state and unique code/state parameters before returning the code. */
    waitForCallback(): Promise<string>;
    cancel(): Promise<void>;
  };
  /** Independent cryptographically random 32-byte base64url values (43 chars). */
  randomToken(): Promise<string>;
  sha256Base64url(value: string): Promise<string>;
  deviceId(): Promise<string>;
  openBrowser(url: string): Promise<unknown>;
  appVersion: string;
  osVersion: string;
  fetchImpl?: typeof fetch;
}
export interface DeepSeekAccount {
  signIn(onProgress?: (phase: AccountLoginPhase) => void): Promise<void>;
  cancelSignIn(): Promise<void>;
  signOut(): Promise<void>;
  hasSession(): Promise<boolean>;
  /** Internal model dependency only; never put this value in UI state. */
  getToken(): Promise<string | null>;
  rejectToken(token: string): Promise<void>;
}
interface Session { version: 1; issuer: typeof ISSUER; token: string }
interface Attempt {
  controller: AbortController;
  expiresAt: number;
  timer: ReturnType<typeof setTimeout>;
  headers: Record<string, string>;
  verifier?: string;
  authorizeId?: string;
  cancellation?: Promise<void>;
  committed?: { token: string; revision: number };
  settled: Promise<void>;
  finish(): void;
}
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function tokenValue(value: unknown): value is string {
  return typeof value === "string" && value.length <= 16_384 && /^[\x21-\x7e]+$/.test(value);
}
function textValue(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 4096 && !/[\x00-\x1f\x7f]/.test(value);
}
function parseSession(raw: string | null): Session | null {
  if (raw === null) return null;
  try {
    const value: unknown = JSON.parse(raw);
    return record(value) && value.version === 1 && value.issuer === ISSUER && tokenValue(value.token)
      ? { version: 1, issuer: ISSUER, token: value.token } : null;
  } catch { return null; }
}
function parseUrl(value: unknown): URL {
  try {
    if (!textValue(value)) throw new AccountError("protocol");
    const url = new URL(value);
    if (url.username || url.password || url.hash) throw new AccountError("protocol");
    return url;
  } catch { throw new AccountError("protocol"); }
}
function browserUrl(value: unknown, path: string): string {
  const url = parseUrl(value);
  if (url.origin !== ISSUER || url.pathname !== path) throw new AccountError("protocol");
  return url.href;
}
function redirectUrl(value: unknown): string {
  const url = parseUrl(value);
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port
    || url.pathname !== "/oauth/callback" || url.search) throw new AccountError("protocol");
  return url.href;
}
function utf8Bytes(value: string): number {
  let size = 0;
  for (const char of value) {
    const code = char.codePointAt(0)!;
    size += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return size;
}
/** Race non-cooperative dependencies too; exceptions never include external causes. */
async function abortable<T>(signal: AbortSignal, run: () => Promise<T>): Promise<T> {
  if (signal.aborted) throw signal.reason instanceof AccountError ? signal.reason : new AccountError("cancelled");
  let abort!: () => void;
  const stopped = new Promise<never>((_resolve, reject) => {
    abort = () => reject(signal.reason instanceof AccountError ? signal.reason : new AccountError("cancelled"));
    signal.addEventListener("abort", abort, { once: true });
  });
  try { return await Promise.race([Promise.resolve().then(run), stopped]); }
  finally { signal.removeEventListener("abort", abort); }
}
export function createDeepSeekAccount(options: DeepSeekAccountOptions): DeepSeekAccount {
  const doFetch = options.fetchImpl ?? fetch;
  let active: Attempt | undefined;
  let sessionRevision = 0;
  // Serialize native listener start/stop so an old cleanup cannot close a new listener.
  let callbackTail: Promise<unknown> = Promise.resolve();
  function callbacks<T>(run: () => Promise<T>): Promise<T> {
    const result = callbackTail.then(run);
    callbackTail = result.catch(() => undefined);
    return result;
  }
  // Make read/compare/delete and commit/rollback atomic within this factory.
  let storageTail: Promise<unknown> = Promise.resolve();
  function storage<T>(run: () => Promise<T>): Promise<T> {
    const result = storageTail.then(run).catch((error: unknown) => {
      throw error instanceof AccountError ? error : new AccountError("storage");
    });
    storageTail = result.catch(() => undefined);
    return result;
  }
  function check(attempt: Attempt): void {
    if (Date.now() >= attempt.expiresAt && !attempt.controller.signal.aborted)
      attempt.controller.abort(new AccountError("expired"));
    if (active !== attempt || attempt.controller.signal.aborted)
      throw attempt.controller.signal.reason instanceof AccountError
        ? attempt.controller.signal.reason : new AccountError("cancelled");
  }
  async function step<T>(attempt: Attempt, run: () => Promise<T>): Promise<T> {
    check(attempt);
    const result = await abortable(attempt.controller.signal, run);
    check(attempt);
    return result;
  }
  function clientHeaders(): Record<string, string> {
    if (!textValue(options.appVersion) || !textValue(options.osVersion)) throw new AccountError("protocol");
    return {
      // The production authorization edge rejects Android's default okhttp UA
      // with an HTML 429 before auth_init reaches the account API. Identify our
      // app explicitly; do not impersonate the browser or an official client.
      "user-agent": `Cetus/${options.appVersion} (Android; DeepSeek Harness)`,
      "accept": "application/json",
      "x-client-bundle-id": "",
      // DSH enumerates only web/desktop. This is experimental compatibility.
      "x-client-platform": "web",
      "x-client-version": options.appVersion,
      "x-client-locale": "zh_CN",
      "x-client-timezone-offset": String(-new Date().getTimezoneOffset() * 60),
    };
  }
  async function request(path: string, headers: Record<string, string>, body?: unknown, parent?: AbortSignal): Promise<unknown> {
    const controller = new AbortController();
    const abort = () => controller.abort(parent?.reason ?? new AccountError("cancelled"));
    if (parent?.aborted) abort();
    else parent?.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(() => controller.abort(new AccountError("timeout")), REQUEST_TIMEOUT_MS);
    try {
      return await abortable(controller.signal, async () => {
        const url = ISSUER + path;
        const response = await doFetch(url, {
          method: "POST", headers: { ...headers, ...(body === undefined ? {} : { "content-type": "application/json" }) },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          signal: controller.signal, redirect: "error", credentials: "omit", cache: "no-store",
        });
        if (controller.signal.aborted) throw controller.signal.reason;
        if (!response.ok || response.redirected || (response.url && response.url !== url)) {
          void response.body?.cancel().catch(() => undefined);
          if (response.redirected || (response.url && response.url !== url)) throw new AccountError("protocol");
          const html = response.headers?.get("content-type")?.toLowerCase().includes("text/html");
          if (response.status === 403 || (response.status === 429 && html)) throw new AccountError("blocked");
          if (response.status === 429) throw new AccountError("rate-limited");
          throw new AccountError("service");
        }
        // RN fetch may lack streams. Bound both supported representations.
        let text: string;
        if (response.body?.getReader && typeof TextDecoder !== "undefined") {
          const reader = response.body.getReader();
          const cancelReader = () => { void reader.cancel().catch(() => undefined); };
          controller.signal.addEventListener("abort", cancelReader, { once: true });
          const decoder = new TextDecoder("utf-8", { fatal: true });
          let size = 0;
          text = "";
          try {
            while (true) {
              const next = await reader.read();
              if (next.done) break;
              size += next.value.byteLength;
              if (size > MAX_RESPONSE_BYTES) throw new AccountError("protocol");
              text += decoder.decode(next.value, { stream: true });
            }
            text += decoder.decode();
          } finally {
            controller.signal.removeEventListener("abort", cancelReader);
            cancelReader();
            reader.releaseLock();
          }
        } else {
          text = await response.text();
          if (utf8Bytes(text) > MAX_RESPONSE_BYTES) throw new AccountError("protocol");
        }
        let payload: unknown;
        try { payload = JSON.parse(text); } catch { throw new AccountError("protocol"); }
        if (!record(payload) || payload.code !== 0 || !record(payload.data) || payload.data.biz_code !== 0
          || !Object.prototype.hasOwnProperty.call(payload.data, "biz_data")) throw new AccountError("protocol");
        return payload.data.biz_data;
      });
    } catch (error) {
      throw error instanceof AccountError ? error : new AccountError("network");
    } finally {
      clearTimeout(timer);
      parent?.removeEventListener("abort", abort);
    }
  }
  function remoteCancel(attempt: Attempt): Promise<void> {
    if (!attempt.authorizeId || !attempt.verifier) return Promise.resolve();
    return attempt.cancellation ??= request("/auth-api/v0/dsh/auth_cancel", attempt.headers, {
      authorize_id: attempt.authorizeId, code_verifier: attempt.verifier,
    }).then(() => undefined, () => undefined);
  }
  function closeCallback(): Promise<void> {
    return callbacks(async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(new AccountError("timeout")), REQUEST_TIMEOUT_MS);
      try { await abortable(controller.signal, () => options.callback.cancel()); } catch { /* best effort */ }
      finally { clearTimeout(timer); }
    });
  }
  function stop(): Attempt | undefined {
    const attempt = active;
    active = undefined;
    if (attempt) {
      clearTimeout(attempt.timer);
      attempt.controller.abort(new AccountError("cancelled"));
    }
    return attempt;
  }
  async function cancelSignIn(): Promise<void> {
    const attempt = stop();
    if (attempt) {
      void remoteCancel(attempt);
      await Promise.all([closeCallback(), attempt.settled]);
    }
    // Await any in-flight secure write and its cancellation rollback.
    await storage(() => Promise.resolve());
  }
  async function signIn(onProgress?: (phase: AccountLoginPhase) => void): Promise<void> {
    const progress = (phase: AccountLoginPhase) => { try { onProgress?.(phase); } catch { /* UI observers do not own login. */ } };
    progress("preparing");
    const previous = stop();
    const controller = new AbortController();
    let finish!: () => void;
    const settled = new Promise<void>((resolve) => { finish = resolve; });
    const attempt: Attempt = {
      controller, settled, finish, expiresAt: Date.now() + ATTEMPT_TTL_MS,
      timer: setTimeout(() => controller.abort(new AccountError("expired")), ATTEMPT_TTL_MS), headers: {},
    };
    active = attempt;
    try {
      if (previous) {
        await step(attempt, closeCallback);
        void remoteCancel(previous);
      }
      attempt.headers = clientHeaders();
      const verifier = await step(attempt, options.randomToken);
      const state = await step(attempt, options.randomToken);
      if (!RANDOM_TOKEN.test(verifier) || !RANDOM_TOKEN.test(state) || verifier === state) throw new AccountError("protocol");
      attempt.verifier = verifier;
      const challenge = await step(attempt, () => options.sha256Base64url(verifier));
      if (!RANDOM_TOKEN.test(challenge)) throw new AccountError("protocol");
      const started = await step(attempt, () => callbacks(() =>
        abortable(controller.signal, () => options.callback.start(state))));
      const redirect = redirectUrl(started?.redirectUri);
      const init = await step(attempt, () => request("/auth-api/v0/dsh/auth_init", attempt.headers, {
        code_challenge: challenge, code_challenge_method: "S256", state,
        redirect_uri: redirect, locale: "zh_CN", login_source: "web",
      }, controller.signal));
      if (!record(init) || !textValue(init.authorize_id) || typeof init.expires_in !== "number"
        || !Number.isFinite(init.expires_in) || init.expires_in <= 0) throw new AccountError("protocol");
      attempt.authorizeId = init.authorize_id;
      const authorize = browserUrl(init.authorize_url, "/dsh/authorize");
      attempt.expiresAt = Math.min(attempt.expiresAt, Date.now() + init.expires_in * 1000);
      clearTimeout(attempt.timer);
      check(attempt);
      attempt.timer = setTimeout(() => controller.abort(new AccountError("expired")), attempt.expiresAt - Date.now());
      // Arm before browser launch so a fast native callback is not lost.
      const callback = step(attempt, () => options.callback.waitForCallback());
      void callback.catch(() => undefined);
      progress("opening-browser");
      await step(attempt, async () => {
        try { await options.openBrowser(authorize); }
        catch { throw new AccountError("browser"); }
      });
      progress("waiting-browser");
      const code = await callback;
      progress("exchanging");
      if (!textValue(code)) throw new AccountError("protocol");
      const device = await step(attempt, options.deviceId);
      if (!UUID.test(device)) throw new AccountError("protocol");
      const exchanged = await step(attempt, () => request("/auth-api/v0/dsh/auth_exchange", attempt.headers, {
        code, code_verifier: verifier, redirect_uri: redirect,
        device_id: device, device_model: "android", os_version: options.osVersion,
      }, controller.signal));
      if (!record(exchanged) || !tokenValue(exchanged.token)) throw new AccountError("protocol");
      browserUrl(exchanged.authorized_url, "/dsh/authorized");
      const session: Session = { version: 1, issuer: ISSUER, token: exchanged.token };
      progress("saving");
      await storage(async () => {
        check(attempt);
        await options.store.set(ACCOUNT_SESSION_SETTING, JSON.stringify(session));
        attempt.committed = { token: session.token, revision: ++sessionRevision };
        check(attempt);
      });
      check(attempt);
    } catch (error) {
      // Cancellation can land after set() resolves but before the outer await
      // resumes. Roll back only this commit, never a replacement attempt.
      const committed = attempt.committed;
      if (committed) await storage(async () => {
        if (sessionRevision === committed.revision
          && parseSession(await options.store.get(ACCOUNT_SESSION_SETTING))?.token === committed.token) {
          await options.store.delete(ACCOUNT_SESSION_SETTING);
          sessionRevision += 1;
        }
      });
      if (attempt.authorizeId) void remoteCancel(attempt);
      throw controller.signal.aborted && controller.signal.reason instanceof AccountError
        ? controller.signal.reason : error instanceof AccountError ? error : new AccountError("protocol");
    } finally {
      clearTimeout(attempt.timer);
      if (active === attempt) {
        active = undefined;
        controller.abort(new AccountError("cancelled"));
        await closeCallback();
      }
      attempt.finish();
    }
  }
  async function getToken(): Promise<string | null> {
    return storage(async () => parseSession(await options.store.get(ACCOUNT_SESSION_SETTING))?.token ?? null);
  }
  async function signOut(): Promise<void> {
    const attempt = stop();
    if (attempt) void remoteCancel(attempt);
    const cleanup = attempt ? closeCallback() : Promise.resolve();
    // Local deletion is the commit point; remote failure never restores a token.
    const session = await storage(async () => {
      const current = parseSession(await options.store.get(ACCOUNT_SESSION_SETTING));
      await options.store.delete(ACCOUNT_SESSION_SETTING);
      sessionRevision += 1;
      return current;
    });
    if (session) {
      try {
        void request("/auth-api/v0/users/logout", { ...clientHeaders(), "x-dsh-auth-token": session.token })
          .catch(() => undefined);
      } catch { /* local sign-out remains effective */ }
    }
    await cleanup;
  }
  return {
    signIn, cancelSignIn, signOut, getToken,
    hasSession: async () => (await getToken()) !== null,
    rejectToken: (token) => storage(async () => {
      const current = parseSession(await options.store.get(ACCOUNT_SESSION_SETTING));
      if (current?.token === token) {
        await options.store.delete(ACCOUNT_SESSION_SETTING);
        sessionRevision += 1;
      }
    }),
  };
}
