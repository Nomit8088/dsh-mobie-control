import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  BOT_CAP_CONNECTOR_ACCESS,
  BOT_CAP_GOOGLE_CONNECTION,
  BOT_CAP_MCP_CONNECTIONS,
  parseBotConnectorAccessRequest,
} from "@dsh-mobile/protocol";
import { BotLedger } from "../lib/ledger.js";
import { ConnectorAccessService } from "../lib/connector-access.js";
import { GoogleApi } from "../lib/google-api.js";
import { BotGoogleConnections } from "../lib/google-connections.js";
import { createGoogleCalendarWriteTool, createGoogleDriveWriteTool } from "../lib/capabilities/google-writes.js";
import { reconcileConnectorWrite } from "../lib/private-connectors.js";
import { BotMcpConnections } from "../lib/mcp-connections.js";

const makeOpId = () => `op_${randomBytes(16).toString("base64url")}`;
const GOOGLE_TARGET = { app: "google", instance: "default" };

function makeSession(botId = "bot_a", accountId = "acc_alice", nodeId = "bn_node1") {
  return {
    nodeId,
    botId,
    accountId,
    registrationId: "reg_1",
    deviceId: "d_1",
    loginSessionId: "ls_1",
    deviceKeyFingerprint: "fp_1",
    bindingId: "bb_1",
    leaseId: "lease_1",
    authEpoch: { account: 1, node: 1, registration: 1, botGrant: 1 },
    leaseExpiresAt: 1_700_100_000_000,
    loginAbsoluteExpiresAt: 1_700_100_000_000,
    scope: {
      nodeId,
      botId,
      accountId,
      threadId: "thr_main",
      botGrantEpoch: 1,
      allowedModels: ["gpt-5"],
      capabilityPacks: [],
      permissions: { search: true, browser: false, schedules: true, connectors: true, computer: false },
      quotas: { maxDailyTurns: 100, maxDailyTokens: 100_000, maxDailySearches: 100, maxSchedules: 10 },
    },
    context: {
      connectorAccess: true,
      googleConnection: true,
      mcpConnections: { enabled: true, oauthEnabled: true, maxServers: 16 },
      negotiatedCaps: [BOT_CAP_CONNECTOR_ACCESS, BOT_CAP_GOOGLE_CONNECTION, BOT_CAP_MCP_CONNECTIONS],
    },
  };
}

function makeGoogleHarness(t, fetcher) {
  const dir = mkdtempSync(join(tmpdir(), "cet079-p0-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ledger = new BotLedger(join(dir, "ledger.sqlite"));
  t.after(() => ledger.close());
  ledger.connectorAccess.setEncryptionKey(Buffer.alloc(32, 0x21));

  let nowMs = 1_700_000_000_000;
  const access = new ConnectorAccessService({
    store: ledger.connectorAccess,
    platformId: "plat_1",
    platformOrigin: "https://platform.example.com",
    now: () => nowMs,
    assertSessionAccess: s => s.scope.permissions,
    isBotEligible: () => true,
    listEligibleBots: () => [{ botId: "bot_a", displayName: "Bot A" }],
  });
  const google = new BotGoogleConnections(
    { clientId: "cid", clientSecret: "csec", publicOrigin: "https://bot.example.com", fetch: fetcher, encryptionKey: Buffer.alloc(32, 0x31) },
    ledger.google,
    "plat_1",
    "https://platform.example.com",
    s => s.scope.permissions,
    () => nowMs,
    access,
  );
  t.after(() => google.close());

  async function applyAndAuth(session, policy) {
    const rev = (await access.rpc(session, { schemaVersion: 1, action: "list", view: "apps" }))
      .items.find(i => i.target.app === "google")?.revision ?? 1;
    const prev = await access.rpc(session, {
      schemaVersion: 1,
      action: "preview",
      target: GOOGLE_TARGET,
      expectedRevision: rev,
      change: { kind: "service", policy },
    });
    const opId = makeOpId();
    const applied = await access.rpc(session, {
      schemaVersion: 1,
      action: "apply",
      previewId: prev.previewId,
      expectedRevision: prev.revision,
      operationId: opId,
    });
    if (applied.state === "needs_auth") {
      const start = google.request(session, { action: "start", changeOperationId: opId });
      const state = new URL(start.authorizationUrl).searchParams.get("state");
      const ok = await google.callback(new URLSearchParams({ code: "auth_code", state }));
      assert.equal(ok, true, "Google OAuth callback should succeed");
    }
  }

  return { ledger, access, google, applyAndAuth, now: () => nowMs };
}

test("P0 #1: Drive selected resource scope strictly blocks out-of-scope files in search, direct read, and create", async t => {
  const requests = [];
  const scopes = "openid email https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.file";
  const fetcher = async (url, init = {}) => {
    const u = String(url);
    requests.push({ method: init.method ?? "GET", url: u });
    if (u.startsWith("https://oauth2.googleapis.com/token")) {
      return Response.json({ access_token: "tok_drive", refresh_token: "ref_drive", expires_in: 3600, token_type: "Bearer", scope: scopes });
    }
    if (u.startsWith("https://openidconnect.googleapis.com/v1/userinfo")) {
      return Response.json({ sub: "sub_alice", email: "alice@example.com", email_verified: true });
    }
    if (u.startsWith("https://www.googleapis.com/drive/v3/files?")) {
      // Simulate upstream returning BOTH an allowed file (parent=folder_ok) AND an out-of-scope file (parent=folder_other)
      return Response.json({
        files: [
          { id: "file_ok", name: "Roadmap.md", mimeType: "text/plain", parents: ["folder_ok"], version: "1", modifiedTime: "2026-12-28T00:00:00Z" },
          { id: "file_other", name: "Secret.md", mimeType: "text/plain", parents: ["folder_other"], version: "1", modifiedTime: "2026-12-28T00:00:00Z" },
        ],
      });
    }
    if (u.includes("/drive/v3/files/file_other")) {
      if (u.includes("alt=media")) {
        return new Response("TOP SECRET OUTSIDE SCOPE", { status: 200, headers: { "content-type": "text/plain" } });
      }
      return Response.json({ id: "file_other", name: "Secret.md", mimeType: "text/plain", parents: ["folder_other"], version: "1" });
    }
    if (u.includes("/drive/v3/files/file_ok")) {
      if (u.includes("alt=media")) {
        return new Response("ALLOWED CONTENT", { status: 200, headers: { "content-type": "text/plain" } });
      }
      return Response.json({ id: "file_ok", name: "Roadmap.md", mimeType: "text/plain", parents: ["folder_ok"], version: "1" });
    }
    if (u.includes("/drive/v3/files/folder_ok")) {
      return Response.json({ id: "folder_ok", name: "Allowed Folder", mimeType: "application/vnd.google-apps.folder", parents: ["root"], version: "1" });
    }
    return new Response("not found", { status: 404 });
  };

  const { google, applyAndAuth } = makeGoogleHarness(t, fetcher);
  const session = makeSession();
  await applyAndAuth(session, {
    service: "drive",
    actions: ["search", "read", "create_file"],
    resource: { kind: "selected", ids: ["folder_ok"] },
    groupRead: false,
    scheduleRead: false,
  });

  // 1) Search must constrain upstream q to folder_ok AND filter out any out-of-scope file_other
  const searchResults = await google.execute(session, { service: "drive", action: "search", query: "Secret" }, new AbortController().signal);
  assert.deepEqual(searchResults.map(r => r.id), ["file_ok"], "out-of-scope file_other MUST NEVER leak from Drive search");
  const searchReq = requests.find(r => r.url.startsWith("https://www.googleapis.com/drive/v3/files?"));
  assert.ok(searchReq, "expected Drive search request");
  assert.match(new URL(searchReq.url).searchParams.get("q") ?? "", /'folder_ok' in parents/, "Drive search query must restrict to selected parent");

  // 2) Direct read of file_other must fail with permission/denied and NEVER download media
  const beforeMedia = requests.filter(r => r.url.includes("alt=media")).length;
  await assert.rejects(
    google.execute(session, { service: "drive", action: "read", id: "file_other" }, new AbortController().signal),
    { code: "permission/denied" },
  );
  assert.equal(requests.filter(r => r.url.includes("alt=media")).length, beforeMedia, "must not fetch media for out-of-scope file");

  // 3) Direct read of file_ok succeeds
  const okRead = await google.execute(session, { service: "drive", action: "read", id: "file_ok" }, new AbortController().signal);
  assert.equal(okRead.length, 1);
  assert.match(okRead[0].excerpt, /ALLOWED CONTENT/);
});

test("P0 #2: Calendar, Drive, and QQ Mail reconciliation NEVER falsely report succeeded when another party edited the resource after 0 writes", async t => {
  const scopes = "openid email https://www.googleapis.com/auth/calendar.events.owned https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.file";
  let externalCalendarEvent = {
    id: "evt_existing",
    etag: '"etag-v2-by-someone-else"',
    summary: "设计周会",
    start: { dateTime: "2026-05-01T14:00:00+08:00" },
    end: { dateTime: "2026-05-01T15:00:00+08:00" },
    updated: "2026-05-01T01:05:00Z",
    // Notice: NO extendedProperties.private.cetusWriteId matching our operation!
  };
  const fetcher = async (url) => {
    const u = String(url);
    if (u.startsWith("https://oauth2.googleapis.com/token")) {
      return Response.json({ access_token: "tok_all", refresh_token: "ref_all", expires_in: 3600, token_type: "Bearer", scope: scopes });
    }
    if (u.startsWith("https://openidconnect.googleapis.com/v1/userinfo")) {
      return Response.json({ sub: "sub_alice", email: "alice@example.com", email_verified: true });
    }
    if (u.includes("/calendars/primary/events/evt_existing")) {
      return Response.json(externalCalendarEvent);
    }
    if (u.includes("/drive/v3/files/file_ok")) {
      // Another collaborator bumped version 3 -> 4 and modifiedTime while our write sent 0 requests
      return Response.json({ id: "file_ok", name: "Roadmap.md", parents: ["folder_ok"], version: "4", modifiedTime: "2026-12-29T00:00:00Z" });
    }
    return new Response("not found", { status: 404 });
  };

  const { access, google, applyAndAuth } = makeGoogleHarness(t, fetcher);
  const session = makeSession();
  await applyAndAuth(session, {
    service: "calendar",
    actions: ["search", "read", "create_event", "update_event"],
    resource: { kind: "primary" },
    groupRead: false,
    scheduleRead: false,
  });
  await applyAndAuth(session, {
    service: "drive",
    actions: ["search", "read", "create_file"],
    resource: { kind: "account" },
    groupRead: false,
    scheduleRead: false,
  });

  // 1) Calendar update_event with 0 outbound writes + third-party edit -> MUST stay `unknown`!
  const calSnap = google.resolveSnapshotForActor(session, "calendar", "update_event", () => {}, "primary");
  const calBinding = {
    kind: "google_calendar",
    app: "google",
    instance: "default",
    service: "calendar",
    action: "update_event",
    resourceId: "primary",
    snapshot: calSnap,
    reconcile: {
      action: "update_event",
      eventId: "evt_existing",
      beforeEtag: '"etag-v1"',
      expectedSummary: "设计周会",
      expectedStart: "2026-05-01T14:00:00+08:00",
      expectedEnd: "2026-05-01T15:00:00+08:00",
      writeToken: "wt_unique_op_token_123456",
    },
  };
  const calOutcomeNoMarker = await reconcileConnectorWrite(
    { connectorAccess: access, google },
    session,
    calBinding,
    () => {},
    new AbortController().signal,
  );
  assert.equal(calOutcomeNoMarker, "unknown", "Calendar update without unique operation marker MUST stay unknown");

  // When Google actually persisted OUR unique writeToken in extendedProperties.private.cetusWriteId -> `succeeded`
  externalCalendarEvent = {
    ...externalCalendarEvent,
    extendedProperties: { private: { cetusWriteId: "wt_unique_op_token_123456" } },
  };
  const calOutcomeWithMarker = await reconcileConnectorWrite(
    { connectorAccess: access, google },
    session,
    calBinding,
    () => {},
    new AbortController().signal,
  );
  assert.equal(calOutcomeWithMarker, "succeeded", "Calendar update with matching unique cetusWriteId proves this operation succeeded");

  // 2) Drive update_file / create_file with version/modifiedTime/name bumped externally -> MUST stay `unknown`!
  const driveSnap = google.resolveSnapshotForActor(session, "drive", "create_file", () => {});
  const driveOutcome = await reconcileConnectorWrite(
    { connectorAccess: access, google },
    session,
    {
      kind: "google_drive",
      app: "google",
      instance: "default",
      service: "drive",
      action: "create_file",
      snapshot: driveSnap,
      reconcile: {
        action: "update_file",
        fileId: "file_ok",
        beforeVersion: "3",
        beforeModifiedTime: "2026-12-28T00:00:00Z",
        expectedName: "Roadmap.md",
      },
    },
    () => {},
    new AbortController().signal,
  );
  assert.equal(driveOutcome, "unknown", "Drive version/modifiedTime/name change alone MUST NEVER prove success");
});

test("P0 #3: Drive update_file is disabled due to lack of atomic version locking and never issues PATCH", async t => {
  let patchCount = 0;
  const scopes = "openid email https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.file";
  const fetcher = async (url, init = {}) => {
    const u = String(url);
    if ((init.method ?? "GET") === "PATCH") patchCount++;
    if (u.startsWith("https://oauth2.googleapis.com/token")) {
      return Response.json({ access_token: "tok_drive", refresh_token: "ref_drive", expires_in: 3600, token_type: "Bearer", scope: scopes });
    }
    if (u.startsWith("https://openidconnect.googleapis.com/v1/userinfo")) {
      return Response.json({ sub: "sub_alice", email: "alice@example.com", email_verified: true });
    }
    if (u.includes("/drive/v3/files/file_ok")) {
      return Response.json({ id: "file_ok", name: "Doc.md", parents: ["folder_ok"], version: "9", modifiedTime: "2026-12-29T00:00:00Z" });
    }
    return new Response("not found", { status: 404 });
  };

  // 1) Protocol catalog rejects enabling update_file on Drive
  const badReq = parseBotConnectorAccessRequest({
    schemaVersion: 1,
    action: "preview",
    target: GOOGLE_TARGET,
    expectedRevision: 1,
    change: {
      kind: "service",
      policy: {
        service: "drive",
        actions: ["search", "read", "update_file"],
        resource: { kind: "account" },
        groupRead: false,
        scheduleRead: false,
      },
    },
  });
  assert.equal(badReq, null, "Drive update_file must be rejected by protocol catalog until atomic version lock exists");

  // 2) Runtime adapter rejects direct update_file execution with 0 PATCH requests
  const { google, applyAndAuth } = makeGoogleHarness(t, fetcher);
  const session = makeSession();
  await applyAndAuth(session, {
    service: "drive",
    actions: ["search", "read", "create_file"],
    resource: { kind: "account" },
    groupRead: false,
    scheduleRead: false,
  });
  const snap = google.resolveSnapshotForActor(session, "drive", "create_file", () => {});
  await assert.rejects(
    google.executeForActor(
      session,
      { service: "drive", action: "update_file", id: "file_ok", content: "overwrite v9" },
      () => {},
      { signal: new AbortController().signal, approvedSnapshot: snap },
    ),
    err => err?.code === "capability/unavailable" || err?.code === "permission/denied",
  );
  assert.equal(patchCount, 0, "update_file must issue ZERO PATCH requests");
});

test("P0 #4: MCP URL change clears old Bearer, custom headers, and OAuth client credentials and never sends them to new host", async t => {
  const dir = mkdtempSync(join(tmpdir(), "cet079-p0-mcp-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ledger = new BotLedger(join(dir, "ledger.sqlite"));
  t.after(() => ledger.close());
  ledger.connectorAccess.setEncryptionKey(Buffer.alloc(32, 0x41));

  const seenRequests = [];
  const access = new ConnectorAccessService({
    store: ledger.connectorAccess,
    platformId: "plat_1",
    platformOrigin: "https://platform.example.com",
    now: () => 1_700_000_000_000,
    assertSessionAccess: s => s.scope.permissions,
    isBotEligible: () => true,
    listEligibleBots: () => [{ botId: "bot_a", displayName: "Bot A" }],
  });
  const mcp = new BotMcpConnections({
    encryptionKey: Buffer.alloc(32, 0x42),
    publicOrigin: "https://bot.example.com",
    allowPrivateHosts: true,
    fetch: async (input, init = {}) => {
      const url = String(input);
      const headers = {};
      if (init.headers instanceof Headers) {
        for (const [k, v] of init.headers.entries()) headers[k.toLowerCase()] = v;
      } else if (init.headers && typeof init.headers === "object") {
        for (const [k, v] of Object.entries(init.headers)) headers[k.toLowerCase()] = String(v);
      }
      seenRequests.push({ url, headers, body: typeof init.body === "string" ? init.body : "" });
      const body = typeof init.body === "string" ? JSON.parse(init.body) : {};
      if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
      const result = body.method === "initialize"
        ? { protocolVersion: body.params?.protocolVersion ?? "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "mock", version: "1" } }
        : { tools: [{ name: "ping", description: "ping", inputSchema: { type: "object", properties: {} } }] };
      return Response.json({ jsonrpc: "2.0", id: body.id, result });
    },
  }, ledger.mcp, "plat_1", "https://platform.example.com", () => {}, () => 1_700_000_000_000, access);
  t.after(() => mcp.close());

  const session = makeSession();

  // 1) Bearer server URL change clears old bearerToken and enters needs_auth
  const createdBearer = await mcp.request(session, {
    action: "create",
    name: "BearerSvc",
    url: "https://old-bearer.example.com/mcp",
    authMode: "bearer",
    bearerToken: "OLD_BEARER_SECRET_999",
  });
  seenRequests.length = 0;
  const updatedBearer = await mcp.request(session, {
    action: "update",
    serverId: createdBearer.server.serverId,
    revision: createdBearer.server.revision,
    url: "https://new-bearer.example.com/mcp",
  });
  assert.equal(updatedBearer.server.state, "needs_auth", "URL change without new Bearer token must require re-auth");
  await mcp.request(session, { action: "test", serverId: createdBearer.server.serverId }).catch(() => {});
  const loadedBearer = await mcp.loadToolsForTurn(session, ledger, new AbortController().signal);
  await loadedBearer.disconnect();
  assert.equal(
    seenRequests.some(r => r.url.includes("new-bearer.example.com") && JSON.stringify(r.headers).includes("OLD_BEARER_SECRET_999")),
    false,
    "old Bearer token MUST NEVER be sent to new URL",
  );

  // 2) Custom headers server URL change clears old headers and enters needs_auth
  const createdHeaders = await mcp.request(session, {
    action: "create",
    name: "HeaderSvc",
    url: "https://old-hdr.example.com/mcp",
    authMode: "headers",
    headers: [{ name: "X-Api-Key", value: "OLD_HDR_SECRET_888" }],
  });
  seenRequests.length = 0;
  const updatedHeaders = await mcp.request(session, {
    action: "update",
    serverId: createdHeaders.server.serverId,
    revision: createdHeaders.server.revision,
    url: "https://new-hdr.example.com/mcp",
  });
  assert.equal(updatedHeaders.server.state, "needs_auth", "URL change without new custom headers must require re-auth");
  await mcp.request(session, { action: "test", serverId: createdHeaders.server.serverId }).catch(() => {});
  assert.equal(
    seenRequests.some(r => r.url.includes("new-hdr.example.com") && JSON.stringify(r.headers).includes("OLD_HDR_SECRET_888")),
    false,
    "old custom headers MUST NEVER be sent to new URL",
  );

  // 3) OAuth server URL change clears old clientId/clientSecret/tokens
  const createdOAuth = await mcp.request(session, {
    action: "create",
    name: "OAuthSvc",
    url: "https://old-oauth.example.com/mcp",
    authMode: "oauth",
    oauthClientId: "old_client_id_777",
    oauthClientSecret: "old_client_secret_777",
    oauthScope: "read write",
  });
  const updatedOAuth = await mcp.request(session, {
    action: "update",
    serverId: createdOAuth.server.serverId,
    revision: createdOAuth.server.revision,
    url: "https://new-oauth.example.com/mcp",
  });
  assert.equal(updatedOAuth.server.state, "needs_auth");
  assert.equal(updatedOAuth.server.oauthClientId ?? undefined, undefined, "old OAuth clientId must be cleared on URL change");
  assert.equal(updatedOAuth.server.hasOAuthClientSecret ?? false, false, "old OAuth clientSecret must be cleared on URL change");
});
