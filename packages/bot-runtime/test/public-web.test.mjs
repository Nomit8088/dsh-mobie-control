import assert from "node:assert/strict";
import { createServer, request as httpRequest } from "node:http";
import { once } from "node:events";
import { test } from "node:test";
import { assembleBotTools, BotLedger } from "../lib/index.js";
import { createDeepSeekSearchBackend } from "../lib/capabilities/deepseek-search.js";
import { createPublicUrlReader } from "../lib/capabilities/public-url.js";

const PUBLIC_V4 = "1.1.1.1";
const PUBLIC_V6 = "2606:4700:4700::1111";
const publicAddress = [{ address: PUBLIC_V4, family: 4 }];

async function makeFixture(t, handleRequest) {
  const server = createServer(handleRequest);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
  });
  const port = server.address().port;
  const requests = [];
  return {
    requests,
    request(options, callback) {
      requests.push(options);
      // Intercept the socket destination after observing the real adapter's host, port and TLS options.
      return httpRequest({
        hostname: "127.0.0.1", port, path: options.path, method: options.method,
        headers: options.headers, agent: false, signal: options.signal,
      }, callback);
    },
  };
}

function read(reader, url, signal = new AbortController().signal) {
  return reader({ url, signal });
}

function sendJson(res, value) {
  res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(value));
}

test("DeepSeek Search sends only the query to the pinned official endpoint", async t => {
  const received = [];
  const fixture = await makeFixture(t, async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    received.push(body);
    if (body.query === "redirect") {
      res.writeHead(302, { location: "https://other.example.com/" });
      res.end();
    } else if (body.query === "failure") {
      res.writeHead(429, { "content-type": "application/json" });
      res.end(req.headers.authorization);
    } else if (body.query === "large") {
      sendJson(res, { results: [{ title: "X".repeat(513 * 1024), url: "https://example.com/", snippet: "x" }] });
    } else {
      sendJson(res, { results: [
        { title: "File", url: "file:///private.md", snippet: "hidden" },
        { title: "Private", url: "https://team.internal/", snippet: "hidden" },
        { title: "A &amp; B", url: "https://www.example.com/p?page=1#ref", snippet: "short", summary: "Found &#x1f4d6;" },
        { title: "Missing excerpt", url: "https://docs.example.com/", snippet: "" },
        { title: "Outside limit", url: "https://another.example.com/", snippet: "later" },
      ] });
    }
  });
  const resolvedHosts = [];
  const key = "fixture-key-not-for-errors";
  const backend = createDeepSeekSearchBackend({ apiKey: key, request: fixture.request, resolve: async hostname => {
    resolvedHosts.push(hostname);
    return publicAddress;
  } });
  const search = query => backend({ query, maxResults: 2, signal: new AbortController().signal });
  assert.deepEqual(await search("docs + 示例"), [
    { title: "A & B", url: "https://www.example.com/p?page=1", snippet: "Found 📖" },
    { title: "Missing excerpt", url: "https://docs.example.com/", snippet: "" },
  ]);
  const request = fixture.requests[0];
  assert.equal(request.method, "POST");
  assert.equal(request.hostname, PUBLIC_V4);
  assert.equal(request.port, 443);
  assert.equal(request.servername, "api.deepseek.com");
  assert.equal(request.rejectUnauthorized, true);
  assert.equal(request.headers.host, "api.deepseek.com");
  assert.equal(request.headers.authorization, `Bearer ${key}`);
  assert.equal(request.path, "/v1/tools/search");
  assert.deepEqual(received[0], { query: "docs + 示例", count: 2, need_content: false });
  assert.equal(JSON.stringify(received).includes(key), false);
  for (const query of ["redirect", "failure", "large"]) {
    await assert.rejects(search(query), error => error.code === "search/failed" && !String(error.message).includes(key));
  }
  assert.deepEqual(resolvedHosts, Array(4).fill("api.deepseek.com"));
  assert.equal(fixture.requests.length, 4);
});

test("public reader validates and pins every redirect and extracts static content", async t => {
  const fixture = await makeFixture(t, (req, res) => {
    if (req.url.startsWith("/start")) {
      res.writeHead(302, { location: "https://two.example.com/draft" });
      res.end();
    } else if (req.url === "/draft") {
      res.writeHead(307, { location: "./article?lang=zh#notes" });
      res.end();
    } else {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><head><title>A &amp; B</title><style>HIDDEN CSS</style></head><body>
        <!-- HIDDEN COMMENT --><script>HIDDEN SCRIPT</script><template>HIDDEN TEMPLATE</template>
        <h1>Heading</h1><p data-test=">">Hello, <strong>网友</strong> &amp; welcome.</p>
        <img src="https://assets.example.com/image.jpg"></body>`);
    }
  });
  const resolvedHosts = [];
  const reader = createPublicUrlReader({ request: fixture.request, resolve: async hostname => {
    resolvedHosts.push(hostname);
    return resolvedHosts.length === 2 ? [{ address: PUBLIC_V6, family: 6 }] : publicAddress;
  } });
  assert.deepEqual(await read(reader, "http://one.example.com/start?page=2#client"), {
    title: "A & B", url: "https://two.example.com/article?lang=zh", text: "Heading Hello, 网友 & welcome.", truncated: false,
  });
  assert.deepEqual(resolvedHosts, ["one.example.com", "two.example.com", "two.example.com"]);
  assert.deepEqual(fixture.requests.map(({ hostname, servername, port, path, headers }) =>
    [hostname, servername, port, path, headers.host]), [
    [PUBLIC_V4, undefined, 80, "/start?page=2", "one.example.com"],
    [PUBLIC_V6, "two.example.com", 443, "/draft", "two.example.com"],
    [PUBLIC_V4, "two.example.com", 443, "/article?lang=zh", "two.example.com"],
  ]);
  for (const request of fixture.requests) {
    assert.equal(request.method, "GET");
    for (const header of ["cookie", "authorization", "proxy-authorization", "x-subscription-token"]) {
      assert.equal(request.headers[header], undefined);
    }
  }
});

test("public reader blocks unsafe URLs and DNS results before opening the destination", async t => {
  const fixture = await makeFixture(t, (req, res) => {
    const endpoint = req.url === "/downgrade" ? "http://www.example.com/" : "https://mixed.example.com/";
    res.writeHead(302, { location: endpoint });
    res.end();
  });
  const resolvedHosts = [];
  const reader = createPublicUrlReader({
    request: fixture.request, blockedDomains: ["blocked.example.com"], excludedOrigins: ["wss://bot.example.com/bot/v1"],
    resolve: async hostname => {
      resolvedHosts.push(hostname);
      if (hostname === "mixed.example.com") return [...publicAddress, { address: "127.0.0.1", family: 4 }];
      if (hostname === "private-dns.example.com") return [{ address: "fd7a:115c:a1e0::1", family: 6 }];
      return publicAddress;
    },
  });
  for (const value of [
    "file:///private.md", "http://localhost/", "https://100.64.0.1/", "http://[::1]/", "https://node.ts.net/",
    "https://www.example.com:80/", "https://www.example.com:8080/", "https://user:password@www.example.com/",
    "https://www.example.com/?%61ccess_token=SENSITIVE", "https://bot.example.com/", "https://blocked.example.com/",
  ]) {
    await assert.rejects(read(reader, value), error => ["capability/forbidden", "protocol/args-invalid"].includes(error.code) &&
      !error.message.includes("SENSITIVE"));
  }
  assert.deepEqual(resolvedHosts, []);
  assert.deepEqual(fixture.requests, []);
  for (const value of ["https://private-dns.example.com/", "https://www.example.com/redirect", "https://www.example.com/downgrade"]) {
    await assert.rejects(read(reader, value), { code: "capability/forbidden" });
  }
  assert.deepEqual(resolvedHosts, ["private-dns.example.com", "www.example.com", "mixed.example.com", "www.example.com"]);
  assert.deepEqual(fixture.requests.map(request => request.path), ["/redirect", "/downgrade"]);
  let finishDns;
  const controller = new AbortController();
  const delayedReader = createPublicUrlReader({ request: fixture.request, resolve: () => new Promise(resolve => { finishDns = resolve; }) });
  const pending = read(delayedReader, "https://www.example.com/", controller.signal);
  controller.abort();
  await assert.rejects(pending, { code: "turn/cancelled" });
  finishDns(publicAddress);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fixture.requests.length, 2);
});

test("public reader caps streams and redirects and refuses non-text responses", async t => {
  const fixture = await makeFixture(t, (req, res) => {
    if (req.url === "/large") {
      res.writeHead(200, { "content-type": "text/plain" });
      res.write("字".repeat(100_000));
      res.end("END");
    } else if (req.url === "/redirect") {
      res.writeHead(301, { location: "/redirect" });
      res.end();
    } else if (req.url === "/download") {
      res.writeHead(200, { "content-type": "text/plain", "content-disposition": "attachment" });
      res.end("File");
    } else {
      res.writeHead(200, { "content-type": "application/pdf" });
      res.end("PDF");
    }
  });
  const reader = createPublicUrlReader({ request: fixture.request, resolve: async () => publicAddress });
  const page = await read(reader, "https://www.example.com/large");
  assert.equal(page.title, "www.example.com");
  assert.equal(page.truncated, true);
  assert.ok(Buffer.byteLength(page.text) <= 256 * 1024);
  assert.ok(!page.text.includes("END") && !page.text.includes("�"));
  for (const path of ["/image", "/download", "/redirect"]) {
    await assert.rejects(read(reader, `https://www.example.com${path}`), { code: "search/failed" });
  }
  assert.equal(fixture.requests.filter(request => request.path === "/redirect").length, 4);
});

test("registry exposes both public tools independently and shares a redacted audit and search budget", async t => {
  const ledger = new BotLedger(":memory:");
  t.after(() => ledger.close());
  const scope = {
    nodeId: "node_a",
    botId: "bot_a",
    accountId: "acc_a",
    permissions: { search: true, browser: false, schedules: false, connectors: false },
    capabilityPacks: ["search"],
    quotas: { maxDailySearches: 3 },
  };
  const backend = async () => [{ title: "Page", url: "https://www.example.com/", snippet: "字\"\\📚".repeat(100) }];
  const fetchReader = async ({ url }) => ({ title: "Page", url, text: "字\"\\📚".repeat(100), truncated: false });
  const assemble = (search, capabilityPacks = scope.capabilityPacks) =>
    assembleBotTools({
      scope: {
        ...scope,
        capabilityPacks,
        permissions: { ...scope.permissions, search: capabilityPacks.includes("search") },
      },
      ledger,
      search,
    });
  assert.deepEqual(Object.keys(assemble({ fetchReader })), ["bot_read_public_url"]);
  assert.deepEqual(Object.keys(assemble({ backend })), ["bot_web_search"]);
  assert.deepEqual(Object.keys(assemble({ backend, fetchReader }, ["core"])), []);
  const tools = assemble({ backend, fetchReader, maxResultBytes: 256 });
  const results = await tools.bot_web_search.execute({ query: "private audit check" }, {});
  assert.equal(results.truncated, true);
  assert.ok(results.bytes <= 256);
  const url = "https://www.example.com/?q=private-audit-check";
  const page = await tools.bot_read_public_url.execute({ url }, {});
  assert.equal(page.url, url);
  assert.equal(page.truncated, true);
  assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 256);
  const timeoutTools = assemble({ timeoutMs: 1, fetchReader: () => new Promise(() => {}) });
  assert.deepEqual(await timeoutTools.bot_read_public_url.execute({ url }, {}), {
    error: true, code: "search/timeout", message: "The public web request timed out",
  });
  assert.deepEqual(await tools.bot_web_search.execute({ query: "over quota" }, {}), {
    error: true, code: "search/quota-exceeded", message: "The daily search and public URL reading limit has been reached",
  });
  const audit = ledger.listAudit(10);
  assert.deepEqual(new Set(audit.map(row => row.outcome)), new Set(["allowed", "timeout", "quota_exceeded"]));
  assert.ok(!JSON.stringify(audit).includes("private"));
});
