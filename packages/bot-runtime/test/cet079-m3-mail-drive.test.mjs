import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { BOT_CAP_CONNECTOR_ACCESS, BOT_CAP_GOOGLE_CONNECTION } from "@dsh-mobile/protocol";
import { BotLedger } from "../lib/ledger.js";
import { ConnectorAccessService } from "../lib/connector-access.js";
import { BotGoogleConnections, GOOGLE_DEFAULT_TARGET } from "../lib/google-connections.js";
import { BotMailConnections, QQ_MAIL_DEFAULT_TARGET } from "../lib/mail-connections.js";
import {
  GOOGLE_SCOPE_DRIVE_FILE,
  GOOGLE_SCOPE_DRIVE_READONLY,
  GOOGLE_SCOPE_GMAIL_COMPOSE,
  GOOGLE_SCOPE_GMAIL_SEND,
} from "../lib/google-api.js";
import {
  createGoogleDriveWriteTool,
  createGoogleGmailWriteTool,
} from "../lib/capabilities/google-writes.js";
import { createMailConnectorTools, createMailWriteTool } from "../lib/capabilities/mail.js";
import { reconcileConnectorWrite } from "../lib/private-connectors.js";

const makeOpId = () => `op_${randomBytes(16).toString("base64url")}`;

function makeSession(botId = "bot_a", accountId = "acc_alice", nodeId = "bn_node1") {
  return {
    nodeId, botId, accountId,
    registrationId: "reg_1", deviceId: "d_1", loginSessionId: "ls_1",
    deviceKeyFingerprint: "fp_1", bindingId: "bb_1", leaseId: "lease_1",
    authEpoch: { account: 1, node: 1, registration: 1, botGrant: 1 },
    leaseExpiresAt: 1_700_100_000_000,
    loginAbsoluteExpiresAt: 1_700_100_000_000,
    scope: {
      nodeId, botId, accountId, threadId: "thr_main", botGrantEpoch: 1,
      allowedModels: ["gpt-5"], capabilityPacks: [],
      permissions: { search: true, browser: false, schedules: true, connectors: true, computer: false },
      quotas: { maxDailyTurns: 100, maxDailyTokens: 100000, maxDailySearches: 100, maxSchedules: 10 },
    },
    context: {
      connectorAccess: true, googleConnection: true,
      negotiatedCaps: [BOT_CAP_CONNECTOR_ACCESS, BOT_CAP_GOOGLE_CONNECTION],
    },
  };
}

test("X01/X02: Gmail supports send-only without read & compose without send; Drive enforces selected resource scope and version reconcile", async t => {
  const dir = mkdtempSync(join(tmpdir(), "cet079-m3-g-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let clock = 1_700_000_000_000;
  const now = () => clock;
  const ledger = new BotLedger(join(dir, "bot.sqlite"));
  ledger.connectorAccess.setEncryptionKey(randomBytes(32));
  t.after(() => ledger.close());

  const session = makeSession();
  let nextScope = `openid email ${GOOGLE_SCOPE_GMAIL_SEND}`;
  let gmailReadCalls = 0;
  let gmailSendCalls = 0;
  let driveUpdateCalls = 0;

  const driveFiles = new Map([
    ["file_in", { id: "file_in", name: "spec.md", mimeType: "text/plain", parents: ["folder_ok"], version: "3", modifiedTime: "2026-05-01T10:00:00Z" }],
    ["file_out", { id: "file_out", name: "secret.md", mimeType: "text/plain", parents: ["folder_other"], version: "1", modifiedTime: "2026-05-01T09:00:00Z" }],
  ]);

  const mockFetch = async (url, init = {}) => {
    const u = String(url);
    const method = (init.method ?? "GET").toUpperCase();
    if (u.startsWith("https://oauth2.googleapis.com/token")) {
      return new Response(JSON.stringify({
        access_token: "ya29.m3", refresh_token: "1//m3", expires_in: 3600, token_type: "Bearer", scope: nextScope,
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (u.startsWith("https://openidconnect.googleapis.com/v1/userinfo")) {
      return new Response(JSON.stringify({ sub: "sub_alice", email: "alice@example.com", email_verified: true }), { status: 200 });
    }
    if (u.startsWith("https://gmail.googleapis.com/gmail/v1/users/me/messages/send") && method === "POST") {
      gmailSendCalls++;
      return new Response(JSON.stringify({ id: "msg_sent_1", threadId: "thr_g_1" }), { status: 200 });
    }
    if (u.startsWith("https://gmail.googleapis.com/")) {
      gmailReadCalls++;
      return new Response(JSON.stringify({ messages: [] }), { status: 200 });
    }
    if (u.startsWith("https://www.googleapis.com/drive/v3/files/")) {
      const id = decodeURIComponent(new URL(u).pathname.split("/").pop());
      const f = driveFiles.get(id);
      if (!f) return new Response("{}", { status: 404 });
      return new Response(JSON.stringify(f), { status: 200 });
    }
    if (u.startsWith("https://www.googleapis.com/upload/drive/v3/files/") && method === "PATCH") {
      driveUpdateCalls++;
      const id = decodeURIComponent(new URL(u).pathname.split("/").pop());
      const f = driveFiles.get(id);
      const updated = { ...f, version: "4", modifiedTime: "2026-05-01T11:00:00Z" };
      driveFiles.set(id, updated);
      return new Response(JSON.stringify(updated), { status: 200 });
    }
    throw new Error(`Unexpected fetch ${method} ${u}`);
  };

  const access = new ConnectorAccessService({
    store: ledger.connectorAccess, platformId: "p1", platformOrigin: "https://cetus.example", now,
    assertSessionAccess: s => s.scope.permissions,
    isBotEligible: () => true,
    listEligibleBots: () => [{ botId: "bot_a", displayName: "Bot A" }],
  });
  const google = new BotGoogleConnections(
    { clientId: "cid.apps.googleusercontent.com", clientSecret: "sec", publicOrigin: "https://node.example", encryptionKey: randomBytes(32), fetch: mockFetch },
    ledger.google, "p1", "https://cetus.example", () => {}, now, access,
  );

  async function apply(policy, grantedScope) {
    nextScope = grantedScope;
    const listed = await access.rpc(session, { schemaVersion: 1, action: "list", view: "apps" });
    const rev = listed.items.find(i => i.target.app === "google" && i.service === policy.service)?.revision ?? 1;
    const prev = await access.rpc(session, {
      schemaVersion: 1, action: "preview", target: GOOGLE_DEFAULT_TARGET, expectedRevision: rev,
      change: { kind: "service", policy },
    });
    const opId = makeOpId();
    const res = await access.rpc(session, {
      schemaVersion: 1, action: "apply", previewId: prev.previewId, expectedRevision: prev.revision, operationId: opId,
    });
    if (res.state === "needs_auth") {
      const st = google.request(session, { action: "start", changeOperationId: opId });
      const ok = await google.callback(new URLSearchParams({ code: "c1", state: new URL(st.authorizationUrl).searchParams.get("state") }));
      assert.equal(ok, true);
    }
  }

  // X01a: Gmail send-only (NO gmail.readonly!)
  await apply(
    { service: "gmail", actions: ["send"], resource: { kind: "account" }, groupRead: false, scheduleRead: false },
    `openid email ${GOOGLE_SCOPE_GMAIL_SEND}`,
  );
  assert.deepEqual(google.availableActionsForActor(session, "gmail", () => {}, "private"), ["send"]);
  // Read/search MUST fail with 0 Gmail read calls!
  await assert.rejects(
    google.executeForActor(session, { service: "gmail", action: "search", query: "invoice" }, () => {}, { scene: "private", readOnlyOnly: true }),
    { code: "capability/unavailable" },
  );
  assert.equal(gmailReadCalls, 0);

  const signal = new AbortController().signal;
  const gmailWrite = createGoogleGmailWriteTool({
    scope: session.scope, ledger, signal, now,
    gmailWrite: {
      allowedActions: ["send"],
      resolveSnapshot: action => google.resolveSnapshotForActor(session, "gmail", action, () => {}, undefined, "private"),
      executeWrite: (req, opts) => google.executeForActor(session, req, () => {}, {
        signal: opts.signal, scene: "private", approvedSnapshot: opts.approvedSnapshot, beforeOutbound: opts.beforeOutbound,
      }),
    },
  });
  // create_draft not allowed under send-only!
  await assert.rejects(
    gmailWrite.prepareConnectorApproval({ action: "create_draft", to: "b@example.com", subject: "Hi", body: "Text" }, "c_draft"),
    /不完整|不允许/,
  );
  // send allowed with preview + claimOutbound
  let claimed = 0;
  const sendArgs = { action: "send", to: "b@example.com", subject: "周报", body: "本周进度正常" };
  const prep = await gmailWrite.prepareConnectorApproval(sendArgs, "c_send");
  assert.equal(prep.preview["正文全文"], "本周进度正常");
  const sent = await gmailWrite.execute(sendArgs, { agent: { toolCallId: "c_send" }, claimOutbound: () => { claimed++; } });
  assert.equal(sent.ok, true);
  assert.equal(claimed, 1);
  assert.equal(gmailSendCalls, 1);

  // Reconcile under send-only MUST NOT escalate read scope!
  const recGmail = await reconcileConnectorWrite({ connectorAccess: access, google }, session, prep.connectorBinding, () => {}, signal);
  assert.equal(recGmail, "unknown");
  assert.equal(gmailReadCalls, 0);

  // X01b: Gmail compose-only does NOT unlock send!
  await apply(
    { service: "gmail", actions: ["create_draft"], resource: { kind: "account" }, groupRead: false, scheduleRead: false },
    `openid email ${GOOGLE_SCOPE_GMAIL_COMPOSE}`,
  );
  assert.deepEqual(google.availableActionsForActor(session, "gmail", () => {}, "private"), ["create_draft"]);

  // X02: Drive selected resource scope blocks out-of-scope file & reconciles in-scope update!
  await apply(
    { service: "drive", actions: ["search", "read", "update_file"], resource: { kind: "selected", ids: ["folder_ok"] }, groupRead: false, scheduleRead: false },
    `openid email ${GOOGLE_SCOPE_GMAIL_COMPOSE} ${GOOGLE_SCOPE_DRIVE_READONLY} ${GOOGLE_SCOPE_DRIVE_FILE}`,
  );
  const driveWrite = createGoogleDriveWriteTool({
    scope: session.scope, ledger, signal, now,
    driveWrite: {
      allowedActions: ["update_file"],
      resolveSnapshot: (action, resourceId, candidateIds) => google.resolveSnapshotForActor(session, "drive", action, () => {}, resourceId, "private", undefined, candidateIds),
      inspectFile: (fileId, sig) => google.inspectDriveFile(session, fileId, () => {}, { signal: sig }),
      executeWrite: (req, opts) => google.executeForActor(session, req, () => {}, {
        signal: opts.signal, scene: "private", resourceId: opts.resourceId, approvedSnapshot: opts.approvedSnapshot, beforeOutbound: opts.beforeOutbound,
      }),
    },
  });
  // Out-of-scope file MUST be rejected before approval!
  await assert.rejects(
    driveWrite.prepareConnectorApproval({ action: "update_file", fileId: "file_out", content: "hack" }, "c_d_out"),
    { code: "permission/denied" },
  );
  assert.equal(driveUpdateCalls, 0);

  // In-scope file allowed, updates once, and pure-read reconcile sees version 3 -> 4!
  const updArgs = { action: "update_file", fileId: "file_in", content: "updated spec" };
  const dPrep = await driveWrite.prepareConnectorApproval(updArgs, "c_d_in");
  assert.equal(dPrep.preview["原版本"], "3");
  let dClaimed = 0;
  const dRes = await driveWrite.execute(updArgs, { agent: { toolCallId: "c_d_in" }, claimOutbound: () => { dClaimed++; } });
  assert.equal(dRes.ok, true);
  assert.equal(dClaimed, 1);
  assert.equal(driveUpdateCalls, 1);
  const recDrive = await reconcileConnectorWrite({ connectorAccess: access, google }, session, dPrep.connectorBinding, () => {}, signal);
  assert.equal(recDrive, "succeeded");
});

test("X03: QQ Mail bot_mail is strictly read-only, bot_mail_write disables delete and binds folder+UIDVALIDITY+UID", async t => {
  const dir = mkdtempSync(join(tmpdir(), "cet079-m3-qq-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const now = () => 1_700_000_000_000;
  const ledger = new BotLedger(join(dir, "bot.sqlite"));
  ledger.connectorAccess.setEncryptionKey(randomBytes(32));
  t.after(() => ledger.close());
  const session = makeSession();
  const signal = new AbortController().signal;

  // bot_mail strictly rejects write actions via read-only inputSchema (0 upstream calls)!
  let mailExecCalls = 0;
  const readTools = createMailConnectorTools({
    scope: session.scope, ledger, signal, now,
    mail: {
      providers: ["qq"],
      isAvailable: () => true,
      execute: async () => { mailExecCalls++; return { action: "list_folders", folders: [] }; },
    },
  });
  assert.ok(readTools.bot_mail);
  const blockedSend = await readTools.bot_mail.execute({ action: "send", to: "a@b.com", subject: "s", body: "b" });
  assert.equal(blockedSend?.error, true, "bot_mail inputSchema must reject send");
  assert.equal(mailExecCalls, 0);

  // bot_mail_write disables delete, binds UIDVALIDITY=991 on mark_read, and verifies reconciliation!
  const fakeSnap = {
    slotRevision: 1, generation: "gen_1", service: "mail",
    policyRev: 1, exceptionRev: 0, appExceptionRev: 0,
    accountEpoch: 1, nodeEpoch: 1, botGrantEpoch: 1,
    effectiveActions: ["read", "mark_read", "send"],
    resource: { kind: "account" },
  };
  let seen = false;
  let capturedReq = null;
  let claimed = 0;
  const writeTool = createMailWriteTool({
    scope: session.scope, ledger, signal, now,
    mailWrite: {
      provider: "qq",
      allowedActions: ["mark_read", "send"],
      resolveSnapshot: () => fakeSnap,
      inspectMessage: async (uid, folder) => ({
        uid, uidValidity: 991, folder: folder ?? "INBOX",
        subject: "账单通知", from: "bank@example.com", to: "123@qq.com", cc: "",
        date: "2026-05-01", messageId: "<m1>", unseen: !seen, size: 120, body: "hello", attachments: [], truncated: false,
      }),
      executeWrite: async (req, opts) => {
        capturedReq = req;
        opts.beforeOutbound();
        if (req.action === "mark_read") seen = true;
        return { action: "mark_read", uid: req.uid, ok: true };
      },
    },
  });
  // delete is NEVER in schema!
  await assert.rejects(
    writeTool.prepareConnectorApproval({ action: "delete", uid: 42 }, "c_del"),
    /单封删除已禁用|不完整/,
  );
  // mark_read binds UIDVALIDITY=991
  const prep = await writeTool.prepareConnectorApproval({ action: "mark_read", uid: 42, folder: "INBOX" }, "c_mr");
  assert.equal(prep.binding.uidValidity, 991);
  assert.equal(prep.preview.UIDVALIDITY, 991);
  const res = await writeTool.execute({ action: "mark_read", uid: 42, folder: "INBOX" }, {
    agent: { toolCallId: "c_mr" },
    claimOutbound: () => { claimed++; },
  });
  assert.equal(res.ok, true);
  assert.equal(claimed, 1);
  assert.equal(capturedReq.expectedUidValidity, 991);
});
