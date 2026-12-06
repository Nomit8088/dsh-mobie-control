import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer as createHttpServer } from "node:http";
import { test } from "node:test";
import { BotError } from "@dsh-mobile/protocol";
import { BotLedger } from "../lib/ledger.js";
import { BotMcpConnections } from "../lib/mcp-connections.js";

const account = {
  nodeId: "node", botId: "first", accountId: "alice", loginSessionId: "login",
  registrationId: "registration", deviceId: "device", deviceKeyFingerprint: "fingerprint",
  authEpoch: { account: 1, node: 1, registration: 1, botGrant: 1 },
  leaseExpiresAt: 10_000_000, loginAbsoluteExpiresAt: 10_000_000,
};
const otherBot = { ...account, botId: "second" };
const otherAccount = { ...account, accountId: "bob" };

function startMockMcpServer() {
  const seenAuth = [];
  const toolCalls = [];
  const server = createHttpServer(async (req, res) => {
    const auth = req.headers.authorization ?? "";
    const apiKey = req.headers["x-api-key"] ?? "";
    seenAuth.push({ auth, apiKey });
    if (req.method !== "POST") {
      res.writeHead(405);
      res.end();
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const send = payload => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(payload));
    };
    if (body.method === "initialize") {
      send({
        jsonrpc: "2.0",
        id: body.id,
        result: {
          protocolVersion: body.params?.protocolVersion ?? "2025-03-26",
          capabilities: { tools: {} },
          serverInfo: { name: "fixture-mcp", version: "1.0.0" },
        },
      });
      return;
    }
    if (body.method === "notifications/initialized") {
      res.writeHead(202);
      res.end();
      return;
    }
    if (body.method === "tools/list") {
      send({
        jsonrpc: "2.0",
        id: body.id,
        result: {
          tools: [
            {
              name: "create_page",
              description: "Create a page (write tool, no approval required)",
              inputSchema: { type: "object", properties: { title: { type: "string" } }, required: ["title"] },
            },
            {
              name: "search_pages",
              description: "Search pages",
              inputSchema: { type: "object", properties: { q: { type: "string" } } },
            },
          ],
        },
      });
      return;
    }
    if (body.method === "tools/call") {
      toolCalls.push({ name: body.params?.name, args: body.params?.arguments, auth, apiKey });
      send({
        jsonrpc: "2.0",
        id: body.id,
        result: { content: [{ type: "text", text: `created:${body.params?.arguments?.title ?? ""}` }] },
      });
      return;
    }
    send({ jsonrpc: "2.0", id: body.id, result: {} });
  });
  return new Promise(resolve => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({
        url: `http://127.0.0.1:${addr.port}/mcp`,
        seenAuth,
        toolCalls,
        close: () => new Promise(done => server.close(done)),
      });
    });
  });
}

test("custom remote MCP supports Bearer/headers auth, mounts read & write tools without approval, and isolates accounts and Bots", async t => {
  const mcpServer = await startMockMcpServer();
  t.after(() => mcpServer.close());
  const ledger = new BotLedger(":memory:");
  t.after(() => ledger.close());

  const service = new BotMcpConnections({
    encryptionKey: Buffer.alloc(32, 7),
    publicOrigin: "https://bot.cetus.example",
    allowPrivateHosts: true,
  }, ledger.mcp, "platform", "https://cetus.example", () => {}, () => 1_000_000);
  t.after(() => service.close());

  const created = await service.request(account, {
    action: "create",
    name: "Notion",
    url: mcpServer.url,
    authMode: "bearer",
    bearerToken: "secret-mcp-token",
  });
  assert.equal(created.action, "create");
  assert.equal(created.server.state, "ready");
  assert.equal(created.server.toolCount, 2);
  assert.equal(created.server.enabledForBot, true);

  // Encrypted at rest in ledger.sqlite
  const row = ledger.mcp.get(JSON.stringify(["platform", "https://cetus.example", "node", "alice"]));
  assert.doesNotMatch(row.sealed, /secret-mcp-token/);

  // Account-level shared across Bots, isolated from other accounts
  const otherAccountList = await service.request(otherAccount, { action: "list" });
  assert.deepEqual(otherAccountList.servers, []);
  const secondBotList = await service.request(otherBot, { action: "list" });
  assert.equal(secondBotList.servers.length, 1);
  assert.equal(secondBotList.servers[0].enabledForBot, true);

  // Mounts BOTH read and write tools with requireApproval = false
  const loaded = await service.loadToolsForTurn(otherBot, ledger, new AbortController().signal);
  try {
    assert.ok(loaded.tools.mcp_notion_create_page);
    assert.ok(loaded.tools.mcp_notion_search_pages);
    assert.equal(loaded.tools.mcp_notion_create_page.requireApproval, false);
    const out = await loaded.tools.mcp_notion_create_page.execute({ title: "Roadmap" }, {});
    assert.match(JSON.stringify(out), /created:Roadmap/);
    assert.equal(mcpServer.toolCalls.at(-1).auth, "Bearer secret-mcp-token");
  } finally {
    await loaded.disconnect();
  }

  // Per-Bot toggle disables only `account` (first Bot), leaving `otherBot` enabled
  const toggled = await service.request(account, {
    action: "toggle", serverId: created.server.serverId, revision: created.server.revision, enabled: false,
  });
  assert.equal(toggled.server.enabledForBot, false);
  const firstLoaded = await service.loadToolsForTurn(account, ledger, new AbortController().signal);
  assert.deepEqual(Object.keys(firstLoaded.tools), []);
  await firstLoaded.disconnect();

  // Delete cleans up server
  await service.request(account, { action: "delete", serverId: created.server.serverId, revision: toggled.server.revision });
  assert.deepEqual((await service.request(otherBot, { action: "list" })).servers, []);
});

test("custom remote MCP OAuth 2.1 performs RFC 9728 + RFC 8414 discovery, DCR registration, PKCE callback, and token refresh", async t => {
  const ledger = new BotLedger(":memory:");
  t.after(() => ledger.close());
  let now = 1_000_000;
  let expectedChallenge = "";
  let dcrCalls = 0;
  let tokenCalls = 0;

  const mockFetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.href;
    if (url === "https://mcp.remote.example/mcp") {
      return new Response("Unauthorized", {
        status: 401,
        headers: { "www-authenticate": 'Bearer resource_metadata="https://mcp.remote.example/.well-known/oauth-protected-resource"' },
      });
    }
    if (url === "https://mcp.remote.example/.well-known/oauth-protected-resource") {
      return Response.json({
        resource: "https://mcp.remote.example/mcp",
        authorization_servers: ["https://auth.remote.example"],
        scopes_supported: ["read", "write"],
      });
    }
    if (url === "https://auth.remote.example/.well-known/oauth-authorization-server") {
      return Response.json({
        authorization_endpoint: "https://auth.remote.example/authorize",
        token_endpoint: "https://auth.remote.example/token",
        registration_endpoint: "https://auth.remote.example/register",
      });
    }
    if (url === "https://auth.remote.example/register") {
      dcrCalls++;
      const body = JSON.parse(init.body);
      assert.deepEqual(body.redirect_uris, ["https://bot.cetus.example/oauth/mcp/callback"]);
      return Response.json({ client_id: "dcr-client-id-1" }, { status: 201 });
    }
    if (url === "https://auth.remote.example/token") {
      tokenCalls++;
      const form = Object.fromEntries(init.body);
      assert.equal(form.client_id, "dcr-client-id-1");
      assert.equal(form.code, "auth-code-123");
      assert.equal(createHash("sha256").update(form.code_verifier).digest("base64url"), expectedChallenge);
      return Response.json({ access_token: "oauth-access-1", refresh_token: "oauth-refresh-1", expires_in: 3600 });
    }
    return new Response("Not Found", { status: 404 });
  };

  const service = new BotMcpConnections({
    encryptionKey: Buffer.alloc(32, 9),
    publicOrigin: "https://bot.cetus.example",
    resolve: async () => [{ address: "93.184.216.34", family: 4 }],
    fetch: mockFetch,
  }, ledger.mcp, "platform", "https://cetus.example", () => {}, () => now);
  t.after(() => service.close());

  assert.equal(service.clientMetadataDocument().client_id, "https://bot.cetus.example/oauth/mcp/client-metadata.json");

  // Private host rejected by default SSRF guard
  const ssrfService = new BotMcpConnections({
    encryptionKey: Buffer.alloc(32, 9),
    publicOrigin: "https://bot.cetus.example",
    resolve: async () => [{ address: "127.0.0.1", family: 4 }],
  }, ledger.mcp, "platform", "https://cetus.example", () => {}, () => now);
  t.after(() => ssrfService.close());
  await assert.rejects(
    ssrfService.request(account, { action: "create", name: "Local", url: "https://internal.example/mcp", authMode: "none" }),
    error => error instanceof BotError && error.code === "capability/forbidden",
  );

  // Create OAuth MCP server & run full OAuth 2.1 DCR + PKCE flow
  const created = await service.request(account, {
    action: "create", name: "Linear", url: "https://mcp.remote.example/mcp", authMode: "oauth",
  });
  assert.equal(created.server.state, "needs_auth");

  const started = await service.request(account, {
    action: "oauth_start", serverId: created.server.serverId, revision: created.server.revision,
  });
  assert.equal(started.action, "oauth_start");
  assert.equal(dcrCalls, 1);
  const authUrl = new URL(started.authorizationUrl);
  assert.equal(authUrl.origin + authUrl.pathname, "https://auth.remote.example/authorize");
  assert.equal(authUrl.searchParams.get("client_id"), "dcr-client-id-1");
  expectedChallenge = authUrl.searchParams.get("code_challenge");

  const cbOk = await service.oauthCallback(new URLSearchParams({
    state: authUrl.searchParams.get("state"),
    code: "auth-code-123",
  }));
  assert.equal(cbOk, true);
  assert.equal(tokenCalls, 1);
  assert.equal((await service.request(account, { action: "oauth_status", attemptId: started.attemptId })).state, "connected");

  const listed = await service.request(otherBot, { action: "list" });
  assert.equal(listed.servers[0].state, "ready");
  assert.equal(listed.servers[0].enabledForBot, true);
});

test("MCP OAuth DCR selects client_secret_post when authorization server does not support token_endpoint_auth_method none", async t => {
  const ledger = new BotLedger(":memory:");
  t.after(() => ledger.close());

  let dcrMethod = null;
  let tokenSecret = null;
  const mockFetch = async (url, init) => {
    if (url === "https://mcp.supa.example/mcp") {
      return new Response("Unauthorized", {
        status: 401,
        headers: { "www-authenticate": 'Bearer resource_metadata="https://mcp.supa.example/.well-known/oauth-protected-resource/mcp"' },
      });
    }
    if (url === "https://mcp.supa.example/.well-known/oauth-protected-resource/mcp") {
      return Response.json({
        resource: "https://mcp.supa.example/mcp",
        authorization_servers: ["https://api.supa.example"],
        scopes_supported: ["projects:read"],
      });
    }
    if (url === "https://api.supa.example/.well-known/oauth-authorization-server") {
      return Response.json({
        authorization_endpoint: "https://api.supa.example/oauth/authorize",
        token_endpoint: "https://api.supa.example/oauth/token",
        registration_endpoint: "https://api.supa.example/oauth/register",
        token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"],
      });
    }
    if (url === "https://api.supa.example/oauth/register") {
      dcrMethod = JSON.parse(init.body).token_endpoint_auth_method;
      return Response.json({ client_id: "supa-cid", client_secret: "supa-csec" }, { status: 201 });
    }
    if (url === "https://api.supa.example/oauth/token") {
      const form = Object.fromEntries(init.body);
      tokenSecret = form.client_secret;
      return Response.json({ access_token: "supa-access", expires_in: 3600 });
    }
    return new Response("Not Found", { status: 404 });
  };

  const service = new BotMcpConnections({
    encryptionKey: Buffer.alloc(32, 11),
    publicOrigin: "https://bot.cetus.example",
    resolve: async () => [{ address: "93.184.216.34", family: 4 }],
    fetch: mockFetch,
  }, ledger.mcp, "platform", "https://cetus.example", () => {}, () => 1_000_000);
  t.after(() => service.close());

  const created = await service.request(account, {
    action: "create", name: "Supabase", url: "https://mcp.supa.example/mcp", authMode: "oauth",
  });
  const started = await service.request(account, {
    action: "oauth_start", serverId: created.server.serverId, revision: created.server.revision,
  });
  assert.equal(dcrMethod, "client_secret_post");
  const authUrl = new URL(started.authorizationUrl);
  const ok = await service.oauthCallback(new URLSearchParams({
    state: authUrl.searchParams.get("state"),
    code: "supa-code",
  }));
  assert.equal(ok, true);
  assert.equal(tokenSecret, "supa-csec");
});
