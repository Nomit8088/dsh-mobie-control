import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { Duplex } from "node:stream";
import { test } from "node:test";
import { BOT_CAP_CONNECTOR_ACCESS, BotError } from "@dsh-mobile/protocol";
import { ConnectorAccessService } from "../lib/connector-access.js";
import { BotConnectorStatusRegistry } from "../lib/connector-status.js";
import { BotLedger } from "../lib/ledger.js";
import {
  decodeImapUtf7,
  decodeRfc2047,
  encodeImapUtf7,
  extractEmailAddresses,
  extractMimeContent,
} from "../lib/mail-client.js";
import { BotMailConnections, QQ_MAIL_DEFAULT_TARGET } from "../lib/mail-connections.js";
import { createMailConnectorTools } from "../lib/capabilities/mail.js";
import { createBotTurnSourceCollector } from "../lib/engine/turn-sources.js";

const makeOpId = () => `op_${randomBytes(16).toString("base64url")}`;
const account = {
  nodeId: "node",
  botId: "first",
  accountId: "alice",
  loginSessionId: "login",
  registrationId: "registration",
  deviceId: "device",
  deviceKeyFingerprint: "fingerprint",
  leaseId: "lease_1",
  bindingId: "bb_1",
  authEpoch: { account: 1, node: 1, registration: 1, botGrant: 1 },
  leaseExpiresAt: 10_000_000,
  loginAbsoluteExpiresAt: 10_000_000,
  scope: { nodeId: "node", botId: "first", accountId: "alice", threadId: "thr_1", botGrantEpoch: 1, permissions: { search: true, browser: false, schedules: true, connectors: true } },
  context: { negotiatedCaps: [BOT_CAP_CONNECTOR_ACCESS], connectorAccess: true },
};
const otherBot = { ...account, botId: "second", scope: { ...account.scope, botId: "second" } };
const otherAccount = { ...account, accountId: "bob", scope: { ...account.scope, accountId: "bob" } };

function createMockMailServers() {
  let validAuthCode = "abcd1234efgh5678";
  const sentMessages = [];
  const drafts = [];
  const storedFlags = [];
  let expunged = 0;
  let onList = () => {};
  let connections = 0;

  const encodedSubject101 = `=?UTF-8?B?${Buffer.from("2026 发票报销单", "utf8").toString("base64")}?=`;
  const encodedFrom101 = `=?UTF-8?B?${Buffer.from("张三", "utf8").toString("base64")}?= <zhangsan@example.com>`;

  const sampleRaw101 = [
    `From: ${encodedFrom101}`,
    "To: 123456@qq.com",
    `Subject: ${encodedSubject101}`,
    "Date: Sun, 06 Dec 2026 09:00:00 +0800",
    "Message-ID: <msg-101@example.com>",
    'Content-Type: multipart/mixed; boundary="BOUND1"',
    "",
    "--BOUND1",
    'Content-Type: text/plain; charset="utf-8"',
    "Content-Transfer-Encoding: base64",
    "",
    Buffer.from("您好，这是本月发票明细，请查收。", "utf8").toString("base64"),
    "--BOUND1",
    'Content-Type: application/pdf; name="invoice.pdf"',
    'Content-Disposition: attachment; filename="invoice.pdf"',
    "Content-Transfer-Encoding: base64",
    "",
    "JVBERi0xLjQK",
    "--BOUND1--",
  ].join("\r\n");

  const sampleHeader101 = [
    `From: ${encodedFrom101}`,
    "To: 123456@qq.com",
    `Subject: ${encodedSubject101}`,
    "Date: Sun, 06 Dec 2026 09:00:00 +0800",
    "Message-ID: <msg-101@example.com>",
    "",
  ].join("\r\n");

  const sampleHeader102 = [
    "From: GitHub <noreply@github.com>",
    "To: 123456@qq.com",
    "Subject: [cetus] Release v1.0 ready",
    "Date: Sun, 06 Dec 2026 10:30:00 +0800",
    "Message-ID: <msg-102@github.com>",
    "",
  ].join("\r\n");

  function makeImapSocket() {
    let buf = Buffer.alloc(0);
    let pendingLiteral = null;
    const stream = new Duplex({
      read() {},
      write(chunk, _enc, cb) {
        buf = Buffer.concat([buf, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);
        processImap();
        cb();
      },
    });
    const send = text => stream.push(Buffer.from(text, "latin1"));
    const sendBuf = b => stream.push(b);

    function processImap() {
      while (true) {
        if (pendingLiteral) {
          if (buf.length < pendingLiteral.len + 2) return;
          const lit = buf.subarray(0, pendingLiteral.len);
          buf = buf.subarray(pendingLiteral.len + 2);
          const { tag, kind } = pendingLiteral;
          pendingLiteral = null;
          if (kind === "search") {
            // Simulate QQ Mail rejecting UTF-8 SEARCH so fallback header scan runs!
            send(`${tag} NO Unsupported charset\r\n`);
          } else if (kind === "append") {
            drafts.push(lit.toString("utf8"));
            send(`${tag} OK APPEND completed\r\n`);
          }
          continue;
        }
        const idx = buf.indexOf("\r\n");
        if (idx === -1) return;
        const line = buf.subarray(0, idx).toString("latin1");
        buf = buf.subarray(idx + 2);
        const sp = line.indexOf(" ");
        const tag = line.slice(0, sp);
        const rest = line.slice(sp + 1);

        if (rest.startsWith("LOGIN ")) {
          const ok = rest.includes(`"${validAuthCode}"`);
          send(ok ? `${tag} OK LOGIN completed\r\n` : `${tag} NO Invalid credentials\r\n`);
        } else if (rest.startsWith("ID ")) {
          send(`${tag} OK ID completed\r\n`);
        } else if (rest.startsWith("LIST ")) {
          onList();
          send('* LIST (\\HasNoChildren) "/" "INBOX"\r\n');
          send('* LIST (\\Sent) "/" "&XfJT0ZAB-"\r\n');
          send('* LIST (\\Drafts) "/" "&g0l6P3ux-"\r\n');
          send(`${tag} OK LIST completed\r\n`);
        } else if (rest.startsWith("EXAMINE ") || rest.startsWith("SELECT ")) {
          send(`${tag} OK SELECT completed\r\n`);
        } else if (rest === "UID SEARCH ALL") {
          send("* SEARCH 101 102\r\n");
          send(`${tag} OK SEARCH completed\r\n`);
        } else if (rest === "UID SEARCH UNSEEN") {
          send("* SEARCH 102\r\n");
          send(`${tag} OK SEARCH completed\r\n`);
        } else if (rest.startsWith("UID SEARCH CHARSET UTF-8")) {
          const m = /\{(\d+)\}$/u.exec(rest);
          pendingLiteral = { tag, kind: "search", len: Number(m[1]) };
          send("+ go ahead\r\n");
        } else if (rest.startsWith("UID SEARCH ")) {
          send(rest.includes("Release") ? "* SEARCH 102\r\n" : "* SEARCH\r\n");
          send(`${tag} OK SEARCH completed\r\n`);
        } else if (rest.startsWith("UID FETCH ") && rest.includes("HEADER.FIELDS")) {
          if (rest.includes("102")) {
            const h = Buffer.from(sampleHeader102, "latin1");
            send(`* 2 FETCH (UID 102 FLAGS () INTERNALDATE "06-Dec-2026 10:30:00 +0800" RFC822.SIZE 512 BODY[HEADER.FIELDS (FROM TO CC SUBJECT DATE MESSAGE-ID)] {${h.length}}\r\n`);
            sendBuf(h);
            send(")\r\n");
          }
          if (rest.includes("101")) {
            const h = Buffer.from(sampleHeader101, "latin1");
            send(`* 1 FETCH (UID 101 FLAGS (\\Seen) INTERNALDATE "06-Dec-2026 09:00:00 +0800" RFC822.SIZE 1024 BODY[HEADER.FIELDS (FROM TO CC SUBJECT DATE MESSAGE-ID)] {${h.length}}\r\n`);
            sendBuf(h);
            send(")\r\n");
          }
          send(`${tag} OK FETCH completed\r\n`);
        } else if (rest.startsWith("UID FETCH 101 ")) {
          const raw = Buffer.from(sampleRaw101, "latin1");
          send(`* 1 FETCH (UID 101 FLAGS (\\Seen) INTERNALDATE "06-Dec-2026 09:00:00 +0800" RFC822.SIZE ${raw.length} BODY[]<0> {${raw.length}}\r\n`);
          sendBuf(raw);
          send(")\r\n");
          send(`${tag} OK FETCH completed\r\n`);
        } else if (rest.startsWith("APPEND ")) {
          const m = /\{(\d+)\}$/u.exec(rest);
          pendingLiteral = { tag, kind: "append", len: Number(m[1]) };
          send("+ ready for literal\r\n");
        } else if (rest.startsWith("UID STORE ")) {
          storedFlags.push(rest);
          send(`${tag} OK STORE completed\r\n`);
        } else if (rest === "EXPUNGE") {
          expunged++;
          send(`${tag} OK EXPUNGE completed\r\n`);
        } else if (rest === "LOGOUT") {
          send("* BYE\r\n");
          send(`${tag} OK LOGOUT\r\n`);
        } else {
          send(`${tag} BAD Unknown command\r\n`);
        }
      }
    }

    setImmediate(() => send("* OK [CAPABILITY IMAP4rev1 ID] Mock QQ IMAP ready\r\n"));
    return stream;
  }

  function makeSmtpSocket() {
    let textBuf = "";
    let state = "cmd";
    let current = { from: "", rcpts: [], data: "" };
    const stream = new Duplex({
      read() {},
      write(chunk, _enc, cb) {
        textBuf += chunk.toString("utf8");
        processSmtp();
        cb();
      },
    });
    const send = text => stream.push(Buffer.from(text, "utf8"));

    function processSmtp() {
      while (true) {
        if (state === "data") {
          const endIdx = textBuf.indexOf("\r\n.\r\n");
          if (endIdx === -1) return;
          current.data = textBuf.slice(0, endIdx);
          textBuf = textBuf.slice(endIdx + 5);
          sentMessages.push({ ...current });
          current = { from: "", rcpts: [], data: "" };
          state = "cmd";
          send("250 OK queued\r\n");
          continue;
        }
        const idx = textBuf.indexOf("\r\n");
        if (idx === -1) return;
        const line = textBuf.slice(0, idx);
        textBuf = textBuf.slice(idx + 2);

        if (state === "auth_user") {
          state = "auth_pass";
          send("334 UGFzc3dvcmQ6\r\n");
        } else if (state === "auth_pass") {
          state = "cmd";
          const pass = Buffer.from(line, "base64").toString("utf8");
          send(pass === validAuthCode ? "235 Authentication successful\r\n" : "535 Error: authentication failed\r\n");
        } else if (line.startsWith("EHLO ")) {
          send("250-smtp.qq.com\r\n250 AUTH LOGIN PLAIN\r\n");
        } else if (line === "AUTH LOGIN") {
          state = "auth_user";
          send("334 VXNlcm5hbWU6\r\n");
        } else if (line.startsWith("MAIL FROM:")) {
          current.from = line.slice(10);
          send("250 OK\r\n");
        } else if (line.startsWith("RCPT TO:")) {
          current.rcpts.push(line.slice(8));
          send("250 OK\r\n");
        } else if (line === "DATA") {
          state = "data";
          send("354 End data with <CR><LF>.<CR><LF>\r\n");
        } else if (line === "QUIT") {
          send("221 Bye\r\n");
        } else {
          send("500 Unrecognized\r\n");
        }
      }
    }

    setImmediate(() => send("220 smtp.qq.com Mock ESMTP\r\n"));
    return stream;
  }

  return {
    setValidAuthCode: code => { validAuthCode = code; },
    sentMessages,
    drafts,
    storedFlags,
    getExpunged: () => expunged,
    getConnections: () => connections,
    onList: handler => { onList = handler; },
    connect: async ({ host, port }) => {
      connections++;
      if (host === "imap.qq.com" && port === 993) return makeImapSocket();
      if (host === "smtp.qq.com" && port === 465) return makeSmtpSocket();
      throw new Error(`Unexpected endpoint ${host}:${port}`);
    },
  };
}

test("IMAP UTF-7, RFC 2047, MIME extraction and recipient validation handle Chinese QQ Mail formats", () => {
  assert.equal(decodeImapUtf7("&XfJT0ZAB-"), "已发送");
  assert.equal(decodeImapUtf7("&g0l6P3ux-"), "草稿箱");
  assert.equal(encodeImapUtf7("已发送"), "&XfJT0ZAB-");
  assert.equal(encodeImapUtf7("A&B"), "A&-B");
  assert.equal(decodeImapUtf7("A&-B"), "A&B");
  assert.equal(decodeRfc2047(`=?UTF-8?B?${Buffer.from("2026 发票报销单", "utf8").toString("base64")}?=`), "2026 发票报销单");

  const htmlOnly = Buffer.from(
    'From: test@qq.com\r\nContent-Type: text/html; charset="utf-8"\r\n\r\n<style>p{color:red}</style><p>你好&nbsp;<b>QQ邮箱</b></p>',
    "utf8",
  );
  assert.equal(extractMimeContent(htmlOnly).text, "你好 QQ邮箱");
  assert.deepEqual(extractEmailAddresses("Alice <a@qq.com>, b@foxmail.com"), ["a@qq.com", "b@foxmail.com"]);
  assert.throws(() => extractEmailAddresses("evil@qq.com\r\nBCC: x@y.com"));
});

test("BotMailConnections encrypts QQ Mail credentials, verifies IMAP/SMTP, isolates accounts, and runs bot_mail tools", async t => {
  const mock = createMockMailServers();
  const ledger = new BotLedger(":memory:");
  ledger.connectorAccess.setEncryptionKey(Buffer.alloc(32, 6));
  t.after(() => ledger.close());

  const access = new ConnectorAccessService({
    store: ledger.connectorAccess, platformId: "platform", platformOrigin: "https://cetus.example", now: () => 1_000_000,
    assertSessionAccess: s => s.scope.permissions,
    isBotEligible: (_acc, botId) => botId === "first" || botId === "second",
    listEligibleBots: () => [{ botId: "first", displayName: "First" }, { botId: "second", displayName: "Second" }],
  });
  const service = new BotMailConnections({
    encryptionKey: Buffer.alloc(32, 5),
    connect: mock.connect,
  }, ledger.mail, "platform", "https://cetus.example", () => {}, () => 1_000_000, access);

  async function stageConnect(email = "123456@qq.com", actions = ["list_folders", "list", "search", "read", "create_draft", "mark_read", "mark_unread", "send"]) {
    const list = await access.rpc(account, { schemaVersion: 1, action: "list", view: "apps" });
    const rev = list.items.find(i => i.target.app === "qq")?.revision ?? 1;
    const prev = await access.rpc(account, {
      schemaVersion: 1, action: "preview", target: QQ_MAIL_DEFAULT_TARGET, expectedRevision: rev,
      change: { kind: "service", policy: { service: "mail", actions, resource: { kind: "account" }, groupRead: false, scheduleRead: true }, email },
    });
    const opId = makeOpId();
    await access.rpc(account, {
      schemaVersion: 1, action: "apply", previewId: prev.previewId, expectedRevision: prev.revision, operationId: opId,
    });
    return opId;
  }

  assert.deepEqual(service.advertised(), { providers: ["qq"] });

  // Reject non-QQ domains
  await assert.rejects(
    service.request(account, { action: "connect", provider: "qq", email: "user@gmail.com", authCode: "abcd1234efgh5678", changeOperationId: await stageConnect("user@gmail.com") }),
    err => err instanceof BotError && err.code === "protocol/args-invalid",
  );

  // Reject invalid auth code without storing
  await assert.rejects(
    service.request(account, { action: "connect", provider: "qq", email: "123456@qq.com", authCode: "wrongcode1234567", changeOperationId: await stageConnect("123456@qq.com") }),
    err => err instanceof BotError && err.code === "mail/auth-failed",
  );
  assert.equal((await service.request(account, { action: "view", provider: "qq" })).connection, null);

  // Valid connect succeeds and shares across Bots for the same account while isolating other accounts
  const connected = await service.request(account, {
    action: "connect",
    provider: "qq",
    email: "123456@QQ.COM",
    authCode: "abcd1234efgh5678",
    changeOperationId: await stageConnect("123456@qq.com"),
  });
  assert.equal(connected.connection.email, "123456@qq.com");
  assert.equal(connected.connection.state, "connected");
  assert.equal(service.isAvailable(otherBot, "qq"), true);
  assert.equal(service.isAvailable(otherAccount, "qq"), false);
  assert.equal((await service.request(otherAccount, { action: "view", provider: "qq" })).connection, null);

  // List folders, list unread, ASCII search, Chinese fallback search, read multipart + attachments
  const folders = await service.execute(otherBot, { action: "list_folders", provider: "qq" });
  assert.deepEqual(folders.folders.map(f => f.name), ["INBOX", "已发送", "草稿箱"]);

  const unread = await service.execute(otherBot, { action: "list", provider: "qq", unreadOnly: true });
  assert.equal(unread.messages.length, 1);
  assert.equal(unread.messages[0].uid, 102);

  const cnSearch = await service.execute(otherBot, { action: "search", provider: "qq", query: "发票" });
  assert.equal(cnSearch.messages.length, 1);
  assert.equal(cnSearch.messages[0].uid, 101);
  assert.equal(cnSearch.messages[0].subject, "2026 发票报销单");

  const detail = await service.execute(otherBot, { action: "read", provider: "qq", uid: 101 });
  assert.match(detail.message.body, /本月发票明细/);
  assert.deepEqual(detail.message.attachments, ["invoice.pdf"]);

  // Writes require a verified single-use approval snapshot; delete stays disabled!
  const snapSend = service.resolveSnapshotForActor(otherBot, "qq", "send", () => {});
  const sent = await service.executeForActor(otherBot, {
    action: "send",
    provider: "qq",
    to: "friend@foxmail.com",
    cc: "team@qq.com",
    subject: "测试主题",
    body: "你好\n.单独一行点号",
  }, () => {}, { approvedSnapshot: snapSend });
  assert.equal(sent.accepted, 2);
  assert.equal(mock.sentMessages.length, 1);
  assert.deepEqual(mock.sentMessages[0].rcpts, ["<friend@foxmail.com>", "<team@qq.com>"]);

  const snapDraft = service.resolveSnapshotForActor(otherBot, "qq", "create_draft", () => {});
  const draft = await service.executeForActor(otherBot, {
    action: "create_draft",
    provider: "qq",
    to: "boss@qq.com",
    subject: "周报草稿",
    body: "本周完成连接器优化。",
  }, () => {}, { approvedSnapshot: snapDraft });
  assert.equal(draft.folder, "草稿箱");
  assert.equal(mock.drafts.length, 1);

  const snapMark = service.resolveSnapshotForActor(otherBot, "qq", "mark_read", () => {});
  await service.executeForActor(otherBot, { action: "mark_read", provider: "qq", uid: 102 }, () => {}, { approvedSnapshot: snapMark });
  await assert.rejects(
    service.executeForActor(otherBot, { action: "delete", provider: "qq", uid: 102 }, () => {}, { approvedSnapshot: snapMark }),
    { code: "capability/unavailable" },
  );
  assert.equal(mock.storedFlags.length, 1);
  assert.equal(mock.getExpunged(), 0);

  // Tool & turn-sources projection
  const tools = createMailConnectorTools({
    scope: {
      nodeId: "node",
      botId: "second",
      accountId: "alice",
      agentId: "bot:second",
      threadId: "main:second:alice",
      resourceId: "second:alice",
      capabilityPacks: ["core"],
      permissions: { search: true, browser: false, schedules: true, connectors: true },
      allowedModels: ["m1"],
      quotas: {
        maxDailyTokens: 1000, maxDailyTurns: 10, maxDailySearches: 10,
        maxDailyBrowserPages: 10, maxBrowserMinutesPerTurn: 5, maxActiveSchedules: 5, minScheduleIntervalSec: 1800,
      },
    },
    ledger,
    mail: {
      providers: ["qq"],
      isAvailable: p => service.isAvailable(otherBot, p),
      execute: (req, sig) => service.execute(otherBot, req, sig),
    },
    signal: new AbortController().signal,
    now: () => 1_000_000,
  });
  const toolOut = await tools.bot_mail.execute({ action: "list", limit: 5 });
  assert.equal(toolOut.status, "ok");
  assert.equal(toolOut.items.length, 2);
  const collector = createBotTurnSourceCollector();
  collector.addToolResult("bot_mail", toolOut);
  assert.equal(collector.snapshot().sources[0].kind, "mail");

  // Revoked auth code flips stored state to reauthorize
  mock.setValidAuthCode("rotated999999999");
  await assert.rejects(
    service.request(account, { action: "test", provider: "qq" }),
    err => err instanceof BotError && err.code === "mail/auth-failed",
  );
  const afterFail = await service.request(account, { action: "view", provider: "qq" });
  assert.equal(afterFail.connection.state, "reauthorize");

  // Unavailable tool emits mail connectorHint
  const unavailOut = await tools.bot_mail.execute({ action: "list" });
  assert.equal(unavailOut.status, "unavailable");
  const hintCollector = createBotTurnSourceCollector();
  hintCollector.addToolResult("bot_mail", unavailOut);
  assert.deepEqual(hintCollector.snapshot().connectorHints, ["mail"]);

  // Disconnect through bot/connector/access with revision CAS check
  const curList = await access.rpc(account, { schemaVersion: 1, action: "list", view: "apps" });
  const curRev = curList.items.find(i => i.target.app === "qq").revision;
  await assert.rejects(
    access.rpc(account, { schemaVersion: 1, action: "preview", target: QQ_MAIL_DEFAULT_TARGET, expectedRevision: curRev + 99, change: { kind: "disconnect" } }),
    { code: "connector/conflict" },
  );
  const discPrev = await access.rpc(account, { schemaVersion: 1, action: "preview", target: QQ_MAIL_DEFAULT_TARGET, expectedRevision: curRev, change: { kind: "disconnect" } });
  await access.rpc(account, { schemaVersion: 1, action: "apply", previewId: discPrev.previewId, expectedRevision: discPrev.revision, operationId: makeOpId() });
  assert.equal((await service.request(account, { action: "view", provider: "qq" })).connection, null);
});

test("QQ Mail account actors honor live policy, current connection revision and a read-only tool schema", async t => {
  const mock = createMockMailServers();
  const ledger = new BotLedger(":memory:");
  ledger.connectorAccess.setEncryptionKey(Buffer.alloc(32, 6));
  t.after(() => ledger.close());
  const access = new ConnectorAccessService({
    store: ledger.connectorAccess, platformId: "platform", platformOrigin: "https://cetus.example", now: () => 1_000_000,
    assertSessionAccess: s => s.scope.permissions,
    isBotEligible: (_acc, botId) => botId === "first" || botId === "second",
    listEligibleBots: () => [{ botId: "first", displayName: "First" }, { botId: "second", displayName: "Second" }],
  });
  const service = new BotMailConnections({ encryptionKey: Buffer.alloc(32, 5), connect: mock.connect },
    ledger.mail, "platform", "https://cetus.example", () => {}, () => 1_000_000, access);
  const prev = await access.rpc(account, {
    schemaVersion: 1, action: "preview", target: QQ_MAIL_DEFAULT_TARGET, expectedRevision: 1,
    change: { kind: "service", policy: { service: "mail", actions: ["list_folders", "list", "search", "read"], resource: { kind: "account" }, groupRead: false, scheduleRead: true }, email: "123456@qq.com" },
  });
  const opId = makeOpId();
  await access.rpc(account, { schemaVersion: 1, action: "apply", previewId: prev.previewId, expectedRevision: prev.revision, operationId: opId });
  await service.request(account, {
    action: "connect", provider: "qq", email: "123456@qq.com", authCode: "abcd1234efgh5678", changeOperationId: opId,
  });
  const actor = { nodeId: "node", botId: "second", accountId: "alice", authEpoch: { account: 1, node: 1, botGrant: 1 } };
  let allowed = true;
  const assertAccess = () => {
    if (!allowed) throw new BotError("permission/denied");
  };
  const readOnlyOnly = true;
  const signal = new AbortController().signal;
  const execute = (request, signal) => service.executeForActor(actor, request, assertAccess, { signal, readOnlyOnly, scene: "schedule" });
  const available = provider => service.isAvailableForActor(actor, provider, assertAccess, "schedule");
  const { bot_mail: tool } = createMailConnectorTools({
    scope: actor, ledger, mail: { providers: ["qq"], isAvailable: available, execute },
    signal, now: () => 1_000_000, readOnlyOnly,
  });

  assert.equal(available("qq"), true);
  const statuses = new BotConnectorStatusRegistry({ mail: service });
  const status = async session => (await statuses.collect({ session, livePermissions: session.scope.permissions }))[0].status;
  assert.equal(await status(otherBot), "connected");
  const unbound = new BotMailConnections({ encryptionKey: Buffer.alloc(32, 5), connect: mock.connect },
    ledger.mail, "platform", "https://cetus.example", () => {}, () => 1_000_000);
  assert.equal(unbound.isAvailable(otherBot, "qq"), false);
  await assert.rejects(unbound.execute(otherBot, { action: "list_folders", provider: "qq" }, signal), { code: "capability/unavailable" });
  assert.equal(service.isAvailableForActor({ ...actor, accountId: "bob" }, "qq", assertAccess, "schedule"), false);
  assert.equal(service.isAvailableForActor({ ...actor, authEpoch: { ...actor.authEpoch, account: 2 } }, "qq", assertAccess, "schedule"), false);
  assert.equal(tool.inputSchema.safeParse({ action: "list" }).success, true);
  assert.equal(tool.inputSchema.safeParse({ action: "list", to: "user@qq.com" }).success, false);
  const initialConnects = mock.getConnections();
  for (const action of ["send", "create_draft", "mark_read", "mark_unread", "delete"]) {
    assert.equal(tool.inputSchema.safeParse({ action }).success, false);
    const invalidToolCall = await tool.execute({ action });
    assert.notEqual(invalidToolCall.status, "ok");
    await assert.rejects(execute({ action, provider: "qq" }, signal), { code: "permission/denied" });
  }
  assert.equal(mock.getConnections(), initialConnects);
  assert.equal((await tool.execute({ action: "list_folders" })).status, "ok");
  assert.match((await tool.execute({ action: "read", uid: 101 })).detail.body, /本月发票明细/);

  const folders = { action: "list_folders", provider: "qq" };
  mock.onList(() => { allowed = false; });
  await assert.rejects(execute(folders, signal), { code: "permission/denied" });
  assert.throws(() => available("qq"), { code: "permission/denied" });

  allowed = true;
  let revoke;
  mock.onList(() => {
    revoke = (async () => {
      const preview = await access.rpc(account, {
        schemaVersion: 1, action: "preview", target: QQ_MAIL_DEFAULT_TARGET, expectedRevision: 2,
        change: { kind: "service", policy: { service: "mail", actions: [], resource: { kind: "account" }, groupRead: false, scheduleRead: false } },
      });
      await access.rpc(account, { schemaVersion: 1, action: "apply", previewId: preview.previewId, expectedRevision: preview.revision, operationId: makeOpId() });
    })();
  });
  await assert.rejects(execute(folders, signal), { code: "capability/unavailable" });
  await revoke;
  assert.equal(await status(account), "restricted");
  assert.equal(await status(otherBot), "restricted");
  const restored = await access.rpc(otherBot, {
    schemaVersion: 1, action: "preview", target: QQ_MAIL_DEFAULT_TARGET, expectedRevision: 3,
    change: { kind: "service", policy: prev.after.policy },
  });
  await access.rpc(otherBot, { schemaVersion: 1, action: "apply", previewId: restored.previewId, expectedRevision: restored.revision, operationId: makeOpId() });
  assert.equal(available("qq"), true);
  let disconnect;
  mock.onList(() => {
    disconnect = (async () => {
      const list = await access.rpc(account, { schemaVersion: 1, action: "list", view: "apps" });
      const rev = list.items.find(i => i.target.app === "qq").revision;
      const p = await access.rpc(account, { schemaVersion: 1, action: "preview", target: QQ_MAIL_DEFAULT_TARGET, expectedRevision: rev, change: { kind: "disconnect" } });
      await access.rpc(account, { schemaVersion: 1, action: "apply", previewId: p.previewId, expectedRevision: p.revision, operationId: makeOpId() });
    })();
  });
  await assert.rejects(execute(folders, signal), { code: "capability/unavailable" });
  await disconnect;
  assert.equal(available("qq"), false);
});
