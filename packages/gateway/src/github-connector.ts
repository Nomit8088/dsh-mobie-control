const GITHUB = "https://github.com";
const GITHUB_API = "https://api.github.com";
const API_VERSION = "2026-03-10";
const DIRECTORY_PAGE_SIZE = 100;
const MAX_DIRECTORY_PAGES = 30;
const ISSUE_PAGE_SIZE = 30;
const MAX_ISSUE_PAGES = 5;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_TOKEN_RESPONSE_BYTES = 32 * 1024;

export interface GitHubConnectorConfig {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly redirectUri: string;
}

export interface GitHubConnectorOptions {
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
  readonly timeoutMs?: number;
}

export interface GitHubUserTokens {
  readonly accessToken: string;
  readonly expiresAt: number;
  readonly refreshToken: string;
  readonly refreshExpiresAt: number;
}

export interface GitHubUser {
  readonly id: string;
  readonly login: string;
}

export interface GitHubRepository {
  readonly installationId: string;
  readonly id: string;
  readonly fullName: string;
  readonly private: boolean;
}

export interface GitHubRepositoryItem {
  readonly title: string;
  readonly url: string;
  readonly excerpt: string;
}

export type GitHubConnectorErrorCode = "invalid-input" | "invalid-response" | "unauthorized" | "forbidden"
  | "not-found" | "rate-limited" | "unavailable" | "timeout" | "limit-exceeded";

export class GitHubConnectorError extends Error {
  readonly code: GitHubConnectorErrorCode;
  readonly status: number | undefined;

  constructor(code: GitHubConnectorErrorCode, status?: number) {
    super(`GitHub connector: ${code}`);
    this.name = "GitHubConnectorError";
    this.code = code;
    this.status = status;
  }
}

type JsonObject = Record<string, unknown>;
type RequestBudget = { signal: AbortSignal; directoryPages: number };

function object(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function token(value: unknown, prefix: "ghu_" | "ghr_"): value is string {
  return typeof value === "string" && value.startsWith(prefix) && /^[A-Za-z0-9_-]{5,512}$/.test(value);
}

function visibleAscii(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= max && /^[\x21-\x7e]+$/.test(value);
}

function positiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function decimalId(value: unknown): value is string {
  return typeof value === "string" && /^[1-9][0-9]{0,15}$/.test(value) && Number.isSafeInteger(Number(value));
}

function fullName(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}\/[A-Za-z0-9_.-]{1,100}$/.test(value)
    && !/\/\.{1,2}$/.test(value);
}

function parseRepository(value: unknown, installationId: string): GitHubRepository {
  if (!object(value) || !positiveInteger(value.id) || !fullName(value.full_name) || typeof value.private !== "boolean") {
    throw new GitHubConnectorError("invalid-response");
  }
  return { id: String(value.id), fullName: value.full_name, installationId, private: value.private };
}

function plainText(value: string, max: number): string {
  return value.slice(0, 32_768).replace(/<!--[\s\S]*?-->|<[^<>\n]*>/g, " ")
    .replace(/\s+/gu, " ").replace(/[\p{Cc}\p{Cf}]/gu, "").trim().slice(0, max).replace(/\p{Cs}/gu, "");
}

function parseIssue(value: unknown, repository: GitHubRepository, query: string): GitHubRepositoryItem | null {
  if (!object(value) || !positiveInteger(value.number) || typeof value.title !== "string"
    || typeof value.repository_url !== "string" || typeof value.html_url !== "string"
    || (value.pull_request !== undefined && !object(value.pull_request))
    || (value.body_text !== undefined && value.body_text !== null && typeof value.body_text !== "string")) {
    throw new GitHubConnectorError("invalid-response");
  }
  const webPath = value.pull_request === undefined ? "issues" : "pull";
  const url = `${GITHUB}/${repository.fullName}/${webPath}/${value.number}`;
  if (value.repository_url.toLowerCase() !== `${GITHUB_API}/repos/${repository.fullName}`.toLowerCase()
    || value.html_url.toLowerCase() !== url.toLowerCase()) {
    throw new GitHubConnectorError("invalid-response");
  }
  const title = plainText(value.title, 256);
  const body = typeof value.body_text === "string" ? plainText(value.body_text, 32_768) : "";
  if (!title || (!title.toLowerCase().includes(query) && !body.toLowerCase().includes(query))) return null;
  return { title, url, excerpt: body.slice(0, 400).replace(/\p{Cs}/gu, "") };
}

function httpError(response: Response): GitHubConnectorError {
  const { status, headers } = response;
  if (status === 429 || (status === 403 && (headers.get("x-ratelimit-remaining") === "0" || headers.has("retry-after")))) {
    return new GitHubConnectorError("rate-limited", status);
  }
  if (status === 401) return new GitHubConnectorError("unauthorized", status);
  if (status === 403) return new GitHubConnectorError("forbidden", status);
  if (status === 404) return new GitHubConnectorError("not-found", status);
  return new GitHubConnectorError("unavailable", status);
}

function cancelBody(response: Response): void {
  void response.body?.cancel().catch(() => undefined);
}

async function readJson(response: Response, maxBytes: number, signal: AbortSignal): Promise<unknown> {
  const size = response.headers.get("content-length");
  const media = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (size !== null && (!/^\d+$/.test(size) || Number(size) > maxBytes)) {
    cancelBody(response);
    throw new GitHubConnectorError("limit-exceeded");
  }
  if (!response.body || !media || (media !== "application/json" && !media.endsWith("+json"))) {
    cancelBody(response);
    throw new GitHubConnectorError("invalid-response");
  }
  const reader = response.body.getReader();
  const cancelReader = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener("abort", cancelReader, { once: true });
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) throw new GitHubConnectorError("limit-exceeded");
      text += decoder.decode(value, { stream: true });
    }
    if (signal.aborted) throw new GitHubConnectorError("timeout");
    return JSON.parse(text + decoder.decode()) as unknown;
  } catch (error) {
    cancelReader();
    if (error instanceof GitHubConnectorError) throw error;
    throw new GitHubConnectorError("invalid-response");
  } finally {
    signal.removeEventListener("abort", cancelReader);
    reader.releaseLock();
  }
}

export class GitHubConnector {
  readonly #config: GitHubConnectorConfig;
  readonly #fetch: typeof fetch;
  readonly #now: () => number;
  readonly #timeoutMs: number;

  constructor(config: GitHubConnectorConfig, options: GitHubConnectorOptions = {}) {
    const timeoutMs = options.timeoutMs ?? 12_000;
    let callback: URL;
    try {
      callback = new URL(config.redirectUri);
    } catch {
      throw new GitHubConnectorError("invalid-input");
    }
    if (!visibleAscii(config.clientId, 128) || !visibleAscii(config.clientSecret, 256)
      || callback.protocol !== "https:" || callback.username || callback.password || /[?#]/.test(callback.href)
      || !positiveInteger(timeoutMs) || timeoutMs > 30_000) {
      throw new GitHubConnectorError("invalid-input");
    }
    this.#config = { clientId: config.clientId, clientSecret: config.clientSecret, redirectUri: callback.href };
    this.#fetch = options.fetch ?? fetch;
    this.#now = options.now ?? Date.now;
    this.#timeoutMs = timeoutMs;
  }

  authorizeUrl(input: { state: string; codeChallenge: string }): URL {
    if (!/^[A-Za-z0-9._~-]{16,256}$/.test(input.state) || !/^[A-Za-z0-9_-]{43}$/.test(input.codeChallenge)) {
      throw new GitHubConnectorError("invalid-input");
    }
    const url = new URL("/login/oauth/authorize", GITHUB);
    url.search = new URLSearchParams({
      client_id: this.#config.clientId, redirect_uri: this.#config.redirectUri,
      state: input.state, code_challenge: input.codeChallenge, code_challenge_method: "S256", scope: "offline_access",
    }).toString();
    return url;
  }

  async exchangeCode(input: { code: string; codeVerifier: string }): Promise<GitHubUserTokens> {
    if (!visibleAscii(input.code, 512) || !/^[A-Za-z0-9._~-]{43,128}$/.test(input.codeVerifier)) {
      throw new GitHubConnectorError("invalid-input");
    }
    return this.#requestTokens({ code: input.code, code_verifier: input.codeVerifier, redirect_uri: this.#config.redirectUri });
  }

  /** GitHub consumes the refresh token on success. The caller must serialize and persist the new pair atomically. */
  async refreshToken(refreshToken: string): Promise<GitHubUserTokens> {
    if (!token(refreshToken, "ghr_")) throw new GitHubConnectorError("invalid-input");
    const next = await this.#requestTokens({ grant_type: "refresh_token", refresh_token: refreshToken });
    if (next.refreshToken === refreshToken) throw new GitHubConnectorError("invalid-response");
    return next;
  }

  async #requestTokens(parameters: Record<string, string>): Promise<GitHubUserTokens> {
    // Measure before the request, so expiry stays conservative if the response is slow.
    const started = this.#now();
    return this.#withBudget(async ({ signal }) => {
      const value = await this.#requestJson(new URL("/login/oauth/access_token", GITHUB), {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ client_id: this.#config.clientId, client_secret: this.#config.clientSecret, ...parameters }),
      }, signal, MAX_TOKEN_RESPONSE_BYTES);
      if (!object(value)) throw new GitHubConnectorError("invalid-response");
      if (value.error === "bad_refresh_token" || value.error === "bad_verification_code" || value.error === "access_denied") {
        throw new GitHubConnectorError("unauthorized");
      }
      if (value.error !== undefined || !token(value.access_token, "ghu_") || !token(value.refresh_token, "ghr_")
        || value.token_type !== "bearer" || !positiveInteger(value.expires_in) || value.expires_in > 28_800
        || !positiveInteger(value.refresh_token_expires_in) || value.refresh_token_expires_in > 15_897_600
        || value.refresh_token_expires_in <= value.expires_in) {
        throw new GitHubConnectorError("invalid-response");
      }
      return {
        accessToken: value.access_token, expiresAt: started + value.expires_in * 1000,
        refreshToken: value.refresh_token, refreshExpiresAt: started + value.refresh_token_expires_in * 1000,
      };
    });
  }

  async getUser(accessToken: string): Promise<GitHubUser> {
    this.#checkAccessToken(accessToken);
    return this.#withBudget(async ({ signal }) => {
      const user = await this.#api("/user", accessToken, signal);
      if (!object(user) || !positiveInteger(user.id) || typeof user.login !== "string"
        || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(user.login)) {
        throw new GitHubConnectorError("invalid-response");
      }
      return { id: String(user.id), login: user.login };
    });
  }

  async listRepositories(accessToken: string): Promise<readonly GitHubRepository[]> {
    this.#checkAccessToken(accessToken);
    return this.#withBudget(async budget => {
      const installations = new Set<string>();
      for await (const installation of this.#directory("/user/installations", "installations", accessToken, budget)) {
        if (!object(installation) || !positiveInteger(installation.id)
          || (installation.client_id !== undefined && installation.client_id !== this.#config.clientId)
          || (installation.suspended_at !== undefined && installation.suspended_at !== null && typeof installation.suspended_at !== "string")) {
          throw new GitHubConnectorError("invalid-response");
        }
        if (installation.suspended_at == null) installations.add(String(installation.id));
      }
      // Both user endpoints are already scoped to the issuing GitHub App and authenticated user.
      const repositories = new Map<string, GitHubRepository>();
      for (const installationId of installations) {
        for await (const repository of this.#repositoriesInInstallation(installationId, accessToken, budget)) {
          const seen = repositories.get(repository.id);
          if (seen && (seen.installationId !== repository.installationId || seen.fullName !== repository.fullName
            || seen.private !== repository.private)) {
            throw new GitHubConnectorError("invalid-response");
          }
          repositories.set(repository.id, repository);
        }
      }
      return [...repositories.values()];
    });
  }

  /** Literal matching over at most 150 recently updated Issues and PRs in the authorized repository. */
  async listRepositoryItems(accessToken: string, repository: GitHubRepository, query: string, limit: number): Promise<readonly GitHubRepositoryItem[]> {
    this.#checkAccessToken(accessToken);
    if (!decimalId(repository.installationId) || !decimalId(repository.id) || !fullName(repository.fullName)
      || typeof repository.private !== "boolean" || !positiveInteger(limit) || limit > 25
      || typeof query !== "string" || query.length > 256) {
      throw new GitHubConnectorError("invalid-input");
    }
    const needle = query.trim().replace(/\s+/gu, " ").toLowerCase();
    if (!needle || /[\p{Cc}\p{Cf}]/u.test(needle)) throw new GitHubConnectorError("invalid-input");
    return this.#withBudget(async budget => {
      await this.#checkRepository(repository, accessToken, budget);
      const results = new Map<string, GitHubRepositoryItem>();
      for (let page = 1; page <= MAX_ISSUE_PAGES && results.size < limit; page++) {
        const params = new URLSearchParams({ state: "all", sort: "updated", direction: "desc", per_page: String(ISSUE_PAGE_SIZE), page: String(page) });
        // The numeric repository route remains bound to the same repository through a rename or transfer.
        const issues = await this.#api(`/repositories/${repository.id}/issues?${params}`, accessToken, budget.signal,
          "application/vnd.github.text+json");
        if (!Array.isArray(issues) || issues.length > ISSUE_PAGE_SIZE) throw new GitHubConnectorError("invalid-response");
        for (const issue of issues) {
          const item = parseIssue(issue, repository, needle);
          if (item && results.size < limit) results.set(item.url, item);
        }
        if (issues.length < ISSUE_PAGE_SIZE) break;
      }
      // Public repositories may remain readable after removal from an installation.
      await this.#checkRepository(repository, accessToken, budget);
      return [...results.values()];
    });
  }

  async #checkRepository(repository: GitHubRepository, accessToken: string, budget: RequestBudget): Promise<void> {
    for await (const current of this.#repositoriesInInstallation(repository.installationId, accessToken, budget)) {
      if (current.id !== repository.id) continue;
      if (current.fullName.toLowerCase() === repository.fullName.toLowerCase() && current.private === repository.private) return;
      break;
    }
    throw new GitHubConnectorError("forbidden");
  }

  async *#repositoriesInInstallation(installationId: string, accessToken: string, budget: RequestBudget): AsyncGenerator<GitHubRepository> {
    for await (const row of this.#directory(`/user/installations/${installationId}/repositories`, "repositories", accessToken, budget)) {
      yield parseRepository(row, installationId);
    }
  }

  async *#directory(path: string, key: "installations" | "repositories", accessToken: string, budget: RequestBudget): AsyncGenerator<unknown> {
    for (let page = 1; ; page++) {
      if (--budget.directoryPages < 0) throw new GitHubConnectorError("limit-exceeded");
      // Pagination uses locally formed numbered pages. Server-supplied Link URLs are never followed.
      const value = await this.#api(`${path}?per_page=${DIRECTORY_PAGE_SIZE}&page=${page}`, accessToken, budget.signal);
      if (!object(value)) throw new GitHubConnectorError("invalid-response");
      const rows = value[key];
      const total = value.total_count;
      if (!Array.isArray(rows) || rows.length > DIRECTORY_PAGE_SIZE || (total !== 0 && !positiveInteger(total))) {
        throw new GitHubConnectorError("invalid-response");
      }
      const offset = (page - 1) * DIRECTORY_PAGE_SIZE;
      if (offset + rows.length > total || (offset + rows.length < total && rows.length < DIRECTORY_PAGE_SIZE)) {
        throw new GitHubConnectorError("invalid-response");
      }
      yield* rows;
      if (offset + rows.length === total) return;
    }
  }

  #checkAccessToken(accessToken: string): void {
    if (!token(accessToken, "ghu_")) throw new GitHubConnectorError("invalid-input");
  }

  #api(path: string, accessToken: string, signal: AbortSignal, accept = "application/vnd.github+json"): Promise<unknown> {
    return this.#requestJson(new URL(path, GITHUB_API), {
      method: "GET",
      headers: { Accept: accept, Authorization: `Bearer ${accessToken}`, "X-GitHub-Api-Version": API_VERSION, "User-Agent": "Cetus-Gateway" },
    }, signal, MAX_RESPONSE_BYTES);
  }

  async #requestJson(url: URL, init: RequestInit, signal: AbortSignal, maxBytes: number): Promise<unknown> {
    if (signal.aborted) throw new GitHubConnectorError("timeout");
    let response: Response;
    try {
      response = await this.#fetch(url, { ...init, signal, redirect: "error", cache: "no-store" });
    } catch {
      throw new GitHubConnectorError(signal.aborted ? "timeout" : "unavailable");
    }
    if (signal.aborted || response.redirected || (response.url && response.url !== url.href)
      || (response.status >= 300 && response.status < 400)) {
      cancelBody(response);
      throw new GitHubConnectorError(signal.aborted ? "timeout" : "invalid-response");
    }
    if (!response.ok) {
      cancelBody(response);
      throw httpError(response);
    }
    return readJson(response, maxBytes, signal);
  }

  async #withBudget<T>(operation: (budget: RequestBudget) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new GitHubConnectorError("timeout"));
        controller.abort();
      }, this.#timeoutMs);
    });
    try {
      return await Promise.race([operation({ signal: controller.signal, directoryPages: MAX_DIRECTORY_PAGES }), deadline]);
    } finally {
      clearTimeout(timer);
    }
  }
}
