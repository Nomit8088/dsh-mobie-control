import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, mkdir, readFile, writeFile, chmod, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BOT_CAP_CONNECTOR_ACCESS, BotError } from "@dsh-mobile/protocol";
import { BotSandboxFs } from "../lib/capabilities/sandbox-fs.js";
import { ConnectorAccessService } from "../lib/connector-access.js";
import { BotLedger } from "../lib/ledger.js";
import { BotCliConnections } from "../lib/cli-connections.js";

const makeOpId = () => `op_${randomBytes(16).toString("base64url")}`;
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const account = {
  nodeId: "node", botId: "first", accountId: "alice", loginSessionId: "login",
  registrationId: "registration", deviceId: "device", deviceKeyFingerprint: "fingerprint",
  leaseId: "lease_1", bindingId: "bb_1", leaseExpiresAt: 20_000_000, loginAbsoluteExpiresAt: 20_000_000,
  authEpoch: { account: 1, node: 1, registration: 1, botGrant: 1 },
  scope: { nodeId: "node", botId: "first", accountId: "alice", threadId: "thr_1", botGrantEpoch: 1, permissions: { connectors: true } },
  context: { negotiatedCaps: [BOT_CAP_CONNECTOR_ACCESS], connectorAccess: true },
};
const otherBot = { ...account, botId: "second", scope: { ...account.scope, botId: "second" } };
const otherAccount = { ...account, accountId: "bob", scope: { ...account.scope, accountId: "bob" } };

const script = `
const fs = require("node:fs");
const args = process.argv.slice(2);
const mode = process.env.GH_CONFIG_DIR ? "github" : process.env.LARKSUITE_CLI_CONFIG_DIR ? "feishu" : "wecom";
const dir = process.env.GH_CONFIG_DIR || process.env.LARKSUITE_CLI_CONFIG_DIR || process.env.WECOM_CLI_CONFIG_DIR;
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const png = Buffer.from(${JSON.stringify(PNG)}, "base64");

if (mode === "github") {
  if (args[0] === "auth" && args[1] === "login" && args.includes("--web")) {
    process.stderr.write("! First copy your one-time code: AB12-CD34\\nOpen this URL to continue in your web browser: https://github.com/login/device\\n");
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      if (fs.existsSync(dir + "/approved")) {
        fs.writeFileSync(dir + "/hosts.yml", "github.com:\\n  oauth_token: gho_fixture_secret_token\\n");
        process.exit(0);
      }
      sleep(20);
    }
    process.exit(1);
  }
  if (args[0] === "auth" && args[1] === "login" && args.includes("--with-token")) {
    const token = fs.readFileSync(0, "utf8").trim();
    if (!token.startsWith("ghp_")) process.exit(1);
    fs.writeFileSync(dir + "/hosts.yml", "github.com:\\n  oauth_token: " + token + "\\n");
    process.exit(0);
  }
  if (args[0] === "auth" && args[1] === "logout") process.exit(0);
  if (args[0] === "api" && args[1] === "user") {
    process.stdout.write("octocat\\n");
    process.exit(0);
  }
  if (args[0] === "issue" && args[1] === "create") {
    process.stdout.write("https://github.com/octocat/demo/issues/42\\nleaked=gho_should_be_redacted_123456\\n");
    process.exit(0);
  }
  if (args[0] === "pr" && args[1] === "list") {
    process.stdout.write(JSON.stringify([{ number: 7, title: "Fix auth", url: "https://github.com/octocat/demo/pull/7" }]));
    process.exit(0);
  }
  process.exit(2);
}

if (mode === "feishu") {
  if (args[0] === "config" && args[1] === "init" && args.includes("--new")) {
    process.stdout.write("打开以下链接配置应用:\\n\\n  https://open.feishu.cn/page/cli?user_code=INIT-1234\\n\\n等待配置应用...\\n");
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      if (fs.existsSync(dir + "/init-done")) {
        fs.writeFileSync(dir + "/config.json", JSON.stringify({ currentApp: "default" }));
        process.exit(0);
      }
      sleep(20);
    }
    process.exit(1);
  }
  if (args[0] === "auth" && args[1] === "login" && args.includes("--no-wait")) {
    const hasEnvApp = Boolean(process.env.LARKSUITE_CLI_APP_ID && process.env.LARKSUITE_CLI_APP_SECRET);
    const hasFileApp = fs.existsSync(dir + "/config.json");
    if (!hasEnvApp && !hasFileApp) process.exit(2);
    process.stdout.write(JSON.stringify({
      verification_url: "https://accounts.feishu.cn/oauth/v2/authorize?user_code=ABCD",
      device_code: "device-code-fixture",
      expires_in: 600,
    }));
    process.exit(0);
  }
  if (args[0] === "auth" && args[1] === "qrcode") {
    fs.writeFileSync(args[args.indexOf("--output") + 1], png);
    process.exit(0);
  }
  if (args.includes("--device-code")) {
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      if (fs.existsSync(dir + "/approved")) {
        // Real lark-cli stores the token, then exits 3 ("ExitAuth") when the user
        // authorized but not every requested scope was granted.
        if (fs.existsSync(dir + "/partial-scope")) {
          process.stdout.write(JSON.stringify({ event: "authorization_complete", user_name: "Ada" }) + "\\n");
          process.exit(3);
        }
        process.exit(0);
      }
      sleep(20);
    }
    process.exit(1);
  }
  if (args[0] === "auth" && args[1] === "status") {
    if (fs.existsSync(dir + "/approved")) {
      process.stdout.write(JSON.stringify({ identities: { user: { userName: "Ada" } } }));
    } else {
      process.stdout.write(JSON.stringify({ identities: { user: { status: "not_logged_in" } } }));
    }
    process.exit(0);
  }
  if (args[0] === "auth" && args[1] === "logout") process.exit(0);
  if (args[0] === "calendar" || args[0] === "drive") {
    process.stdout.write(JSON.stringify({ ok: true, args, url: "https://example.feishu.cn/docx/doxcn123" }));
    process.exit(0);
  }
  process.exit(2);
}

if (mode === "wecom") {
  if (args[0] === "auth" && args[1] === "init") {
    const outPath = args[args.indexOf("--output-qrcode") + 1];
    // Real wecom-cli refuses writing QR codes inside WECOM_CLI_CONFIG_DIR (PermissionError 893006)
    if (outPath.startsWith(dir + "/")) process.exit(3);
    // Real wecom-cli also creates the PNG empty first and writes it ~100ms later. The connector
    // must poll through that partial-write window instead of failing on the empty file.
    fs.writeFileSync(outPath, "");
    sleep(120);
    fs.writeFileSync(outPath, png);
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      if (fs.existsSync(dir + "/scanned")) process.exit(0);
      sleep(20);
    }
    process.exit(1);
  }
  if (args[0] === "doc") {
    process.stdout.write(JSON.stringify({ items: [{ title: "周报", url: "https://doc.weixin.qq.com/doc/abc" }] }));
    process.exit(0);
  }
  process.exit(2);
}
process.exit(2);
`;

async function fixture(t, overrides = () => ({})) {
  const root = await mkdtemp(join(tmpdir(), "cetus-cli-conn-"));
  const dataDir = join(root, "data");
  await mkdir(dataDir);
  const program = join(root, "cli.js");
  const bin = join(root, "cli");
  await writeFile(program, script);
  await writeFile(bin, `#!/bin/bash\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(program)} "$@"\n`);
  await chmod(bin, 0o755);
  const ledger = new BotLedger(":memory:");
  ledger.connectorAccess.setEncryptionKey(Buffer.alloc(32, 4));
  const sandbox = new BotSandboxFs(dataDir);
  let now = 1_000_000;
  const access = new ConnectorAccessService({
    store: ledger.connectorAccess, platformId: "platform", platformOrigin: "https://cetus.example", now: () => now,
    assertSessionAccess: s => s.scope.permissions,
    isBotEligible: (_acc, botId) => botId === "first" || botId === "second",
    listEligibleBots: () => [{ botId: "first", displayName: "First" }, { botId: "second", displayName: "Second" }],
  });
  const service = new BotCliConnections({
    github: { bin },
    feishu: { bin, appId: "cli_fixture", appSecret: "fixture-secret" },
    wecom: { bin },
    ...overrides(bin),
  }, ledger.cli, sandbox, "platform", "https://cetus.example", () => {}, () => now, access);
  t.after(() => { service.close(); ledger.close(); });
  async function stageAuth(connector, policy) {
    const list = await access.rpc(account, { schemaVersion: 1, action: "list", view: "apps" });
    const rev = list.items.find(i => i.target.app === connector)?.revision ?? 1;
    const prev = await access.rpc(account, {
      schemaVersion: 1, action: "preview", target: { app: connector, instance: "default" }, expectedRevision: rev,
      change: { kind: "service", policy },
    });
    const opId = makeOpId();
    await access.rpc(account, { schemaVersion: 1, action: "apply", previewId: prev.previewId, expectedRevision: prev.revision, operationId: opId });
    return opId;
  }
  async function stagingDirFor(connector, attemptId) {
    return join(dataDir, "accounts", account.accountId, "cli-staging", `${connector}-${attemptId}`);
  }
  return { service, access, dataDir, stageAuth, stagingDirFor, elapsed: ms => { now += ms; } };
}

function accountDir(dataDir, connector, accountId = account.accountId) {
  return join(dataDir, "accounts", accountId, "cli-auth", connector);
}

async function until(service, attemptId, session = account) {
  for (let i = 0; i < 60; i++) {
    const result = await service.request(session, { action: "status", attemptId });
    if (result.state !== "pending") return result;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error("authorization stayed pending");
}

test("GitHub gh CLI device flow & PAT login share account auth across Bots, allow read/write commands, and block auth/file escapes", async t => {
  const fx = await fixture(t);
  assert.deepEqual(fx.service.advertised(), { github: true, feishu: true, wecom: true });

  // Device flow login in isolated staging directory
  const ghPolicy = { service: "github", actions: ["list", "view", "create_issue"], resource: { kind: "account" }, groupRead: false, scheduleRead: false };
  const started = await fx.service.request(account, { action: "start", connector: "github", changeOperationId: await fx.stageAuth("github", ghPolicy) });
  assert.equal(started.challenge.kind, "device_code");
  assert.equal(started.challenge.userCode, "AB12-CD34");
  assert.equal(started.challenge.verificationUrl, "https://github.com/login/device");
  await writeFile(join(await fx.stagingDirFor("github", started.attemptId), "approved"), "1");
  assert.equal((await until(fx.service, started.attemptId)).state, "connected");

  // Auto-enabled across ALL Bots of the same account, isolated from other accounts
  const firstView = (await fx.service.request(account, { action: "view", connector: "github" })).connection;
  assert.equal(firstView.label, "octocat");
  assert.equal(firstView.enabledForBot, true);
  const secondView = (await fx.service.request(otherBot, { action: "view", connector: "github" })).connection;
  assert.equal(secondView.label, "octocat");
  assert.equal(secondView.enabledForBot, true);
  assert.equal((await fx.service.request(otherAccount, { action: "view", connector: "github" })).connection, null);

  // Read works directly; write requires approvedSnapshot with token redaction and URL extraction
  const snapIssue = fx.service.resolveSnapshotForSession(otherBot, "github", "github", "create_issue", "octocat/demo");
  const created = await fx.service.execute(otherBot, "github", ["issue", "create", "--repo", "octocat/demo", "--title", "Bug"], new AbortController().signal, { approvedSnapshot: snapIssue });
  assert.equal(created.exitCode, 0);
  assert.deepEqual(created.urls, ["https://github.com/octocat/demo/issues/42"]);
  assert.equal(created.stdout.includes("gho_should_be_redacted"), false);
  assert.match(created.stdout, /\[REDACTED\]/);

  // Security boundaries block credential export and local file exfiltration
  for (const bad of [
    ["auth", "token"],
    ["config", "list"],
    ["extension", "install", "foo/bar"],
    ["repo", "clone", "octocat/demo"],
    ["issue", "create", "--body-file", "/etc/passwd"],
    ["api", "repos/a/b/issues", "-F", "body=@/etc/passwd"],
  ]) {
    await assert.rejects(
      fx.service.execute(account, "github", bad, new AbortController().signal),
      error => error instanceof BotError && error.code === "capability/forbidden",
      `expected forbidden for ${JSON.stringify(bad)}`,
    );
  }

  // An old device cannot cut off another Bot or invalidate shared authorization.
  const listGh = await fx.access.rpc(account, { schemaVersion: 1, action: "list", view: "apps" });
  const ghRev = listGh.items.find(i => i.target.app === "github").revision;
  await assert.rejects(fx.access.rpc(account, {
    schemaVersion: 1, action: "preview", target: { app: "github", instance: "default" }, expectedRevision: ghRev,
    change: { kind: "exception", service: "*", botId: account.botId, blocked: true },
  }), { code: "capability/unavailable" });
  assert.equal((await fx.service.execute(account, "github", ["pr", "list"], new AbortController().signal)).exitCode, 0);
  const stillWorks = await fx.service.execute(otherBot, "github", ["pr", "list"], new AbortController().signal);
  assert.equal(stillWorks.exitCode, 0);
  const version = fx.service.turnVersion(otherBot, "github");
  await fx.stageAuth("github", { ...ghPolicy, actions: ["list", "view"] });
  assert.notDeepEqual(fx.service.turnVersion(otherBot, "github"), version);
  assert.equal(fx.access.matchesSnapshot(otherBot, snapIssue, "create_issue", "octocat/demo"), false);

  // Disconnect deletes account auth directory via unified bot/connector/access
  const pDisc = await fx.access.rpc(account, {
    schemaVersion: 1, action: "preview", target: { app: "github", instance: "default" }, expectedRevision: ghRev + 1,
    change: { kind: "disconnect" },
  });
  await fx.access.rpc(account, {
    schemaVersion: 1, action: "apply", previewId: pDisc.previewId, expectedRevision: pDisc.revision, operationId: makeOpId(),
  });
  await assert.rejects(readFile(accountDir(fx.dataDir, "github")), error => error.code === "ENOENT");

  // A new account login enables both Bots again without reviving the previous approval.
  const pat = await fx.service.request(account, {
    action: "token", connector: "github", token: "ghp_1234567890abcdef",
    changeOperationId: await fx.stageAuth("github", ghPolicy),
  });
  assert.equal(pat.connection.label, "octocat");
  assert.equal(pat.connection.enabledForBot, true);
  assert.equal(fx.access.matchesSnapshot(otherBot, snapIssue, "create_issue", "octocat/demo"), false);
  const patOther = (await fx.service.request(otherBot, { action: "view", connector: "github" })).connection;
  assert.equal(patOther.enabledForBot, true);
});

test("Feishu and WeCom share account login across Bots, auto-enable on connect, and enforce read/write templates", async t => {
  const fx = await fixture(t);

  const fsPolicy = { service: "calendar", actions: ["search", "read", "create_event"], resource: { kind: "primary" }, groupRead: false, scheduleRead: false };
  const feishu = await fx.service.request(account, { action: "start", connector: "feishu", changeOperationId: await fx.stageAuth("feishu", fsPolicy) });
  assert.equal(feishu.challenge.kind, "url");
  assert.equal(feishu.challenge.qrPngBase64, PNG);
  await writeFile(join(await fx.stagingDirFor("feishu", feishu.attemptId), "approved"), "1");
  assert.equal((await until(fx.service, feishu.attemptId)).state, "connected");
  const fView = (await fx.service.request(otherBot, { action: "view", connector: "feishu" })).connection;
  assert.equal(fView.label, "Ada");
  assert.equal(fView.enabledForBot, true);
  const fSnap = fx.service.resolveSnapshotForSession(otherBot, "feishu", "calendar", "create_event");
  const fRes = await fx.service.execute(otherBot, "feishu", ["calendar", "+create", "--as", "user", "--summary", "Standup"], new AbortController().signal, { approvedSnapshot: fSnap });
  assert.equal(fRes.exitCode, 0);
  assert.deepEqual(fRes.urls, ["https://example.feishu.cn/docx/doxcn123"]);
  await assert.rejects(fx.service.execute(otherBot, "feishu", ["auth", "status"], new AbortController().signal), { code: "capability/forbidden" });

  const wcPolicy = { service: "doc", actions: ["search", "read"], resource: { kind: "account" }, groupRead: false, scheduleRead: false };
  const wecom = await fx.service.request(account, { action: "start", connector: "wecom", changeOperationId: await fx.stageAuth("wecom", wcPolicy) });
  assert.equal(wecom.challenge.kind, "qr");
  await writeFile(join(await fx.stagingDirFor("wecom", wecom.attemptId), "scanned"), "1");
  assert.equal((await until(fx.service, wecom.attemptId)).state, "connected");
  const wRes = await fx.service.execute(otherBot, "wecom", ["doc", "search", "--json", "{\"keywords\":[\"周报\"]}"], new AbortController().signal);
  assert.equal(wRes.exitCode, 0);
  assert.deepEqual(wRes.urls, ["https://doc.weixin.qq.com/doc/abc"]);
});

test("Feishu supports zero-config per-user app init followed by user OAuth login", async t => {
  const fx = await fixture(t, bin => ({ feishu: { bin } }));
  assert.equal(fx.service.advertised()?.feishu, true);
  const fsPolicy = { service: "calendar", actions: ["search", "read"], resource: { kind: "primary" }, groupRead: false, scheduleRead: false };

  // Step 1: no node appId/secret and no config.json -> runs `config init --new`
  const initAttempt = await fx.service.request(account, { action: "start", connector: "feishu", changeOperationId: await fx.stageAuth("feishu", fsPolicy) });
  assert.equal(initAttempt.challenge.kind, "url");
  assert.equal(initAttempt.challenge.url, "https://open.feishu.cn/page/cli?user_code=INIT-1234");
  assert.equal(initAttempt.challenge.qrPngBase64, PNG);
  await writeFile(join(await fx.stagingDirFor("feishu", initAttempt.attemptId), "init-done"), "1");
  assert.equal((await until(fx.service, initAttempt.attemptId)).state, "connected");

  // App is initialized but user login still required -> reauthorize state, execution blocked
  const afterInit = (await fx.service.request(account, { action: "view", connector: "feishu" })).connection;
  assert.equal(afterInit.state, "reauthorize");
  assert.equal(afterInit.enabledForBot, false);
  await assert.rejects(
    fx.service.execute(account, "feishu", ["calendar", "+agenda"], new AbortController().signal),
    { code: "capability/unavailable" },
  );

  // Step 2: config.json now exists -> runs `auth login --no-wait --json`
  const loginAttempt = await fx.service.request(account, { action: "start", connector: "feishu", changeOperationId: await fx.stageAuth("feishu", fsPolicy) });
  assert.equal(loginAttempt.challenge.kind, "url");
  assert.equal(loginAttempt.challenge.url, "https://accounts.feishu.cn/oauth/v2/authorize?user_code=ABCD");
  await writeFile(join(await fx.stagingDirFor("feishu", loginAttempt.attemptId), "approved"), "1");
  assert.equal((await until(fx.service, loginAttempt.attemptId)).state, "connected");

  const finalView = (await fx.service.request(otherBot, { action: "view", connector: "feishu" })).connection;
  assert.equal(finalView.state, "connected");
  assert.equal(finalView.label, "Ada");
  assert.equal(finalView.enabledForBot, true);
});

test("Feishu login is treated as connected when lark-cli stores the token but exits non-zero on partial scope grant", async t => {
  const fx = await fixture(t);
  const fsPolicy = { service: "calendar", actions: ["search", "read"], resource: { kind: "primary" }, groupRead: false, scheduleRead: false };
  const started = await fx.service.request(account, { action: "start", connector: "feishu", changeOperationId: await fx.stageAuth("feishu", fsPolicy) });
  assert.equal(started.challenge.kind, "url");

  const dir = await fx.stagingDirFor("feishu", started.attemptId);
  await writeFile(join(dir, "approved"), "1");
  await writeFile(join(dir, "partial-scope"), "1");

  assert.equal((await until(fx.service, started.attemptId)).state, "connected");
  const view = (await fx.service.request(account, { action: "view", connector: "feishu" })).connection;
  assert.equal(view.state, "connected");
  assert.equal(view.label, "Ada");
  assert.equal(view.enabledForBot, true);
});
