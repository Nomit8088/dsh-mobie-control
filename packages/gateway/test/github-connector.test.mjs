import { strict as assert } from "node:assert";
import { test } from "node:test";
import { GitHubConnector, GitHubConnectorError } from "../src/github-connector.ts";

const config = { clientId: "Iv1.example", clientSecret: "example-secret", redirectUri: "https://cetus.example/connectors/github/callback" };
const accessToken = "ghu_example_user_token";
const refreshToken = "ghr_example_refresh_token";
const repo = { id: "42", installationId: "17", fullName: "Cetus/widgets", private: true };
const repository = { id: 42, full_name: "Cetus/widgets", private: true };
const now = 1_800_000_000_000;

function mock(routes, options = {}) {
  const calls = [];
  const provider = new GitHubConnector(config, { now: () => now, ...options, fetch: async (url, init) => {
    const index = calls.push({ url, init }) - 1;
    assert.equal(init.redirect, "error");
    assert.equal(init.cache, "no-store");
    assert.ok(init.signal instanceof AbortSignal);
    const route = routes[index];
    assert.ok(route, `Unexpected fetch for ${url.pathname}`);
    return typeof route === "function" ? route(url, init) : Response.json(route);
  } });
  return { provider, calls };
}

function tokenResponse(override = {}) {
  return { access_token: accessToken, refresh_token: refreshToken, expires_in: 28_800,
    refresh_token_expires_in: 15_897_600, token_type: "bearer", ...override };
}

function repositoryPage(repositories = [repository]) {
  return { total_count: repositories.length, repositories };
}

function issue(number, props = {}) {
  return { number, title: "Fix login bug", body_text: "<b>Check</b> the login flow.\nPlease confirm.",
    repository_url: "https://api.github.com/repos/Cetus/widgets", html_url: `https://github.com/Cetus/widgets/issues/${number}`, ...props };
}

function hasCode(code) {
  return (error) => error instanceof GitHubConnectorError && error.code === code;
}

test("requests expiring GitHub App user auth with S256 and exchanges credentials in form bodies", async () => {
  const next = tokenResponse({ access_token: "ghu_after_refresh", refresh_token: "ghr_after_refresh" });
  const { provider, calls } = mock([tokenResponse(), next]);
  const state = "selenium-safe-test-state";
  const codeChallenge = "a".repeat(43);
  const url = provider.authorizeUrl({ state, codeChallenge });
  assert.equal(url.origin + url.pathname, "https://github.com/login/oauth/authorize");
  assert.deepEqual(Object.fromEntries(url.searchParams), { client_id: config.clientId, redirect_uri: config.redirectUri,
    state, code_challenge: codeChallenge, code_challenge_method: "S256", scope: "offline_access" });
  assert.throws(() => provider.authorizeUrl({ state, codeChallenge: "invalid" }), hasCode("invalid-input"));
  assert.throws(() => new GitHubConnector({ ...config, redirectUri: `${config.redirectUri}?other=1` }), hasCode("invalid-input"));
  const codeVerifier = "v".repeat(64);
  assert.deepEqual(await provider.exchangeCode({ code: "oauth-code", codeVerifier }), {
    accessToken, expiresAt: now + 28_800_000, refreshToken, refreshExpiresAt: now + 15_897_600_000,
  });
  assert.deepEqual(await provider.refreshToken(refreshToken), {
    accessToken: next.access_token, expiresAt: now + 28_800_000, refreshToken: next.refresh_token,
    refreshExpiresAt: now + 15_897_600_000,
  });
  for (const { url, init } of calls) {
    assert.equal(url.href, "https://github.com/login/oauth/access_token");
    assert.equal(init.method, "POST");
    assert.equal(new Headers(init.headers).get("authorization"), null);
  }
  assert.deepEqual(Object.fromEntries(calls[0].init.body), { client_id: config.clientId, client_secret: config.clientSecret,
    code: "oauth-code", code_verifier: codeVerifier, redirect_uri: config.redirectUri });
  assert.deepEqual(Object.fromEntries(calls[1].init.body), { client_id: config.clientId, client_secret: config.clientSecret,
    grant_type: "refresh_token", refresh_token: refreshToken });
});

test("does not accept non-expiring, wrong issuer-type or failed token exchanges", async () => {
  const { provider, calls } = mock([
    { access_token: accessToken, token_type: "bearer" }, tokenResponse({ access_token: "ghp_pat" }),
    { error: "bad_refresh_token", error_description: "provider-body-not-for-logs" }, tokenResponse(),
  ]);
  const args = { code: "code", codeVerifier: "v".repeat(43) };
  await assert.rejects(provider.exchangeCode(args), hasCode("invalid-response"));
  await assert.rejects(provider.exchangeCode(args), hasCode("invalid-response"));
  await assert.rejects(provider.refreshToken(refreshToken), error => hasCode("unauthorized")(error) && !error.message.includes("provider-body"));
  await assert.rejects(provider.refreshToken(refreshToken), hasCode("invalid-response"));
  await assert.rejects(provider.getUser("ghs_installation_token"), hasCode("invalid-input"));
  assert.equal(calls.length, 4);
});

test("projects stable user IDs and pages user-scoped repos, skipping suspended installations", async () => {
  const firstPage = Array.from({ length: 100 }, (_, index) => ({ id: 42 + index, full_name: `Cetus/repo-${index}`, private: false }));
  const { provider, calls } = mock([
    { id: 1234, login: "Cetus_User", email: "not-exported@example.test" },
    { total_count: 2, installations: [{ id: 17, client_id: config.clientId, suspended_at: null }, { id: 18, suspended_at: "2026-01-01T00:00:00Z" }] },
    () => Response.json({ total_count: 101, repositories: firstPage }, { headers: { link: '<https://other.example/root>; rel="next"' } }),
    { total_count: 101, repositories: [{ id: 142, full_name: "Cetus/last", private: true }] },
  ]);
  assert.deepEqual(await provider.getUser(accessToken), { id: "1234", login: "Cetus_User" });
  const repositories = await provider.listRepositories(accessToken);
  assert.equal(repositories.length, 101);
  assert.deepEqual(repositories.at(-1), { id: "142", fullName: "Cetus/last", private: true, installationId: "17" });
  assert.deepEqual(calls.map(({ url }) => url.pathname + url.search), ["/user", "/user/installations?per_page=100&page=1",
    "/user/installations/17/repositories?per_page=100&page=1", "/user/installations/17/repositories?per_page=100&page=2"]);
  for (const { url, init } of calls) {
    assert.equal(url.origin, "https://api.github.com");
    assert.equal(new Headers(init.headers).get("authorization"), `Bearer ${accessToken}`);
    assert.equal(init.method, "GET");
  }
});

test("rejects invalid directory rows, IDs and client mismatch", async () => {
  const { provider } = mock([
    { id: Number.MAX_SAFE_INTEGER + 1, login: "Cetus" },
    { total_count: 1, installations: [{ id: 17, client_id: "unrelated-app" }] },
    { total_count: 1, installations: [{ id: 17 }] }, repositoryPage([{ ...repository, full_name: "Owner/.." }]),
    { total_count: 2, installations: [{ id: 17 }] },
  ]);
  await assert.rejects(provider.getUser(accessToken), hasCode("invalid-response"));
  await assert.rejects(provider.listRepositories(accessToken), hasCode("invalid-response"));
  await assert.rejects(provider.listRepositories(accessToken), hasCode("invalid-response"));
  await assert.rejects(provider.listRepositories(accessToken), hasCode("invalid-response"));
});

test("reads only verified stable-id repo issues and PRs, matching qualifier-looking input literally", async () => {
  const pull = issue(2, { pull_request: {}, html_url: "https://github.com/Cetus/widgets/pull/2",
    body_text: "<b>Fix</b> repo:outside/widgets literally\n<!--hidden--> check the flow." });
  const { provider, calls } = mock([repositoryPage(), [issue(1), pull], repositoryPage()]);
  const items = await provider.listRepositoryItems(accessToken, repo, " REPO:outside/widgets ", 10);
  assert.deepEqual(items, [{ title: "Fix login bug", url: "https://github.com/Cetus/widgets/pull/2",
    excerpt: "Fix repo:outside/widgets literally check the flow." }]);
  assert.deepEqual(calls.map(({ url }) => url.pathname), ["/user/installations/17/repositories", "/repositories/42/issues", "/user/installations/17/repositories"]);
  assert.equal(calls[1].url.searchParams.get("state"), "all");
  assert.equal(calls[1].url.href.includes("outside"), false);
  assert.equal(new Headers(calls[1].init.headers).get("accept"), "application/vnd.github.text+json");
});

test("fails closed for revoked access, ID/name mismatch, and off-repository issue results", async () => {
  const { provider, calls } = mock([repositoryPage([{ ...repository, id: 43 }]), repositoryPage(),
    [issue(1, { html_url: "https://other.example/issue/1" })], repositoryPage(), [issue(1)], repositoryPage([])]);
  await assert.rejects(provider.listRepositoryItems(accessToken, repo, "login", 10), hasCode("forbidden"));
  assert.equal(calls.length, 1);
  await assert.rejects(provider.listRepositoryItems(accessToken, repo, "login", 10), hasCode("invalid-response"));
  await assert.rejects(provider.listRepositoryItems(accessToken, repo, "login", 10), hasCode("forbidden"));
  await assert.rejects(provider.listRepositoryItems(accessToken, { ...repo, id: "42/token" }, "login", 10), hasCode("invalid-input"));
  assert.equal(calls.length, 6);
});

test("bounds responses, rejects redirects and cancels stalled response bodies", async () => {
  let cancelled = false;
  const { provider, calls } = mock([
    () => new Response("", { status: 302, headers: { location: "https://other.example" } }),
    () => new Response("", { headers: { "content-length": "10000000", "content-type": "application/json" } }),
    () => new Response(new ReadableStream({ start(controller) {
      controller.enqueue(new Uint8Array(4 * 1024 * 1024 + 1));
      controller.close();
    } }), { headers: { "content-type": "application/json" } }),
    () => new Response(new ReadableStream({ cancel() { cancelled = true; } }), { headers: { "content-type": "application/json" } }),
    () => new Response("", { status: 403, headers: { "x-ratelimit-remaining": "0" } }),
    () => { throw new Error("must-not-appear"); },
  ], { timeoutMs: 50 });
  await assert.rejects(provider.getUser(accessToken), hasCode("invalid-response"));
  await assert.rejects(provider.getUser(accessToken), hasCode("limit-exceeded"));
  await assert.rejects(provider.getUser(accessToken), hasCode("limit-exceeded"));
  await assert.rejects(provider.getUser(accessToken), hasCode("timeout"));
  assert.ok(calls[3].init.signal.aborted && cancelled);
  await assert.rejects(provider.getUser(accessToken), error => hasCode("rate-limited")(error) && error.status === 403);
  await assert.rejects(provider.getUser(accessToken), error => hasCode("unavailable")(error) && !error.message.includes("must-not-appear"));
});
