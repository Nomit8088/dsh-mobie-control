import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BotError } from "@dsh-mobile/protocol";
import { BotSandboxFs } from "../lib/capabilities/sandbox-fs.js";
import { BotLedger } from "../lib/ledger.js";
import { BotOfficeCliConnections } from "../lib/office-cli-connections.js";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const account = {
  nodeId: "node", botId: "first", accountId: "alice", loginSessionId: "login",
  registrationId: "registration", deviceId: "device", deviceKeyFingerprint: "fingerprint",
  authEpoch: { account: 1, node: 1, registration: 1, botGrant: 1 },
};
const otherBot = { ...account, botId: "second" };

const script = `
const fs = require("node:fs");
const args = process.argv.slice(2);
const dir = process.env.LARKSUITE_CLI_CONFIG_DIR || process.env.WECOM_CLI_CONFIG_DIR;
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const png = Buffer.from(${JSON.stringify(PNG)}, "base64");
if (args[0] === "auth" && args[1] === "login" && args.includes("--no-wait")) {
  if (!process.env.LARKSUITE_CLI_APP_ID || !process.env.LARKSUITE_CLI_APP_SECRET) process.exit(2);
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
    if (fs.existsSync(dir + "/approved")) process.exit(0);
    sleep(20);
  }
  process.exit(1);
}
if (args[0] === "auth" && args[1] === "status") {
  process.stdout.write(JSON.stringify({ identities: { user: { userName: "Ada", tokenStatus: "valid" } } }));
  process.exit(0);
}
if (args[0] === "auth" && args[1] === "logout") process.exit(0);
if (args[0] === "auth" && args[1] === "init") {
  fs.writeFileSync(args[args.indexOf("--output-qrcode") + 1], png);
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (fs.existsSync(dir + "/scanned")) process.exit(0);
    sleep(20);
  }
  process.exit(1);
}
if (args[0] === "calendar") {
  if (args[1] !== "+agenda" || args[args.indexOf("--as") + 1] !== "user") process.exit(2);
  process.stdout.write(JSON.stringify({ events: [{ summary: "站会" }] }));
  process.exit(0);
}
if (args[0] === "drive") {
  const query = args[args.indexOf("--query") + 1];
  fs.writeFileSync(dir + "/last-query.txt", query);
  process.stdout.write(JSON.stringify({ results: [{ title: query, url: "https://example.feishu.cn/docx/doxcn123", summary_highlighted: "<h>预算</h>" }] }));
  process.exit(0);
}
if (args[0] === "doc" && args[1] === "search") {
  const body = JSON.parse(args[args.indexOf("--json") + 1]);
  if (!Array.isArray(body.keywords) || body.keywords.length !== 1 || body.limit !== 10) process.exit(2);
  process.stdout.write(JSON.stringify({ items: [{ title: body.keywords[0], url: "https://doc.weixin.qq.com/doc/abc" }] }));
  process.exit(0);
}
process.exit(2);
`;

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "cetus-office-cli-"));
  const dataDir = join(root, "data");
  await mkdir(dataDir);
  const program = join(root, "cli.js");
  const bin = join(root, "cli");
  await writeFile(program, script);
  await writeFile(bin, `#!/bin/bash\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(program)} "$@"\n`);
  await chmod(bin, 0o755);
  const ledger = new BotLedger(":memory:");
  const sandbox = new BotSandboxFs(dataDir);
  let now = 1_000_000;
  const service = new BotOfficeCliConnections({
    feishu: { bin, appId: "cli_fixture", appSecret: "fixture-secret" },
    wecom: { bin },
  }, ledger.officeCli, sandbox, () => {}, () => now);
  t.after(() => { service.close(); ledger.close(); });
  return { service, dataDir, elapsed: ms => { now += ms; } };
}

function dir(dataDir, connector, botId = account.botId) {
  return join(dataDir, "bots", botId, "users", account.accountId, "cli-auth", connector);
}

async function until(service, attemptId, session = account) {
  for (let i = 0; i < 40; i++) {
    const result = await service.request(session, { action: "status", attemptId });
    if (result.state !== "pending") return result;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error("authorization stayed pending");
}

test("Feishu and WeCom logins stay inside one Bot directory and only granted reads run", async t => {
  const fx = await fixture(t);
  const started = await fx.service.request(account, { action: "start", connector: "feishu", services: ["calendar", "docs"] });
  assert.equal(started.challenge.kind, "url");
  assert.equal(started.challenge.url, "https://accounts.feishu.cn/oauth/v2/authorize?user_code=ABCD");
  assert.equal(started.challenge.qrPngBase64, PNG);
  assert.equal(JSON.stringify(started).includes("device-code-fixture"), false);
  assert.equal(JSON.stringify(started).includes("fixture-secret"), false);
  assert.equal((await fx.service.request(otherBot, { action: "status", attemptId: started.attemptId })).state, "expired");
  await writeFile(join(dir(fx.dataDir, "feishu"), "approved"), "1");
  assert.equal((await until(fx.service, started.attemptId)).state, "connected");
  const view = (await fx.service.request(account, { action: "view", connector: "feishu" })).connection;
  assert.equal(view.label, "Ada");
  assert.deepEqual(view.grantedServices, []);
  assert.equal((await fx.service.request(otherBot, { action: "view", connector: "feishu" })).connection, null);
  const granted = await fx.service.request(account, { action: "grant", connector: "feishu", revision: view.revision, services: ["calendar"] });
  assert.deepEqual(granted.connection.grantedServices, ["calendar"]);
  const agenda = await fx.service.execute(account, { connector: "feishu", service: "calendar" }, new AbortController().signal);
  assert.equal(agenda[0].title, "站会");
  await assert.rejects(fx.service.execute(account, { connector: "feishu", service: "docs", query: "预算" }, new AbortController().signal),
    error => error instanceof BotError && error.code === "capability/unavailable");
  await fx.service.request(account, { action: "grant", connector: "feishu", revision: granted.connection.revision, services: ["calendar", "docs"] });
  const docs = await fx.service.execute(account, { connector: "feishu", service: "docs", query: "预算\";rm" }, new AbortController().signal);
  assert.equal(docs[0].title, "预算\";rm");
  assert.equal(docs[0].excerpt, "预算");
  assert.equal(await readFile(join(dir(fx.dataDir, "feishu"), "last-query.txt"), "utf8"), "预算\";rm");
  await assert.rejects(fx.service.execute(account, { connector: "feishu", service: "docs", query: "x".repeat(31) }, new AbortController().signal),
    error => error instanceof BotError && error.code === "protocol/args-invalid");

  const wecom = await fx.service.request(account, { action: "start", connector: "wecom", services: ["doc"] });
  assert.equal(wecom.challenge.kind, "qr");
  assert.equal(wecom.challenge.qrPngBase64, PNG);
  await writeFile(join(dir(fx.dataDir, "wecom"), "scanned"), "1");
  assert.equal((await until(fx.service, wecom.attemptId)).state, "connected");
  const wecomView = (await fx.service.request(account, { action: "view", connector: "wecom" })).connection;
  await fx.service.request(account, { action: "grant", connector: "wecom", revision: wecomView.revision, services: ["doc"] });
  const found = await fx.service.execute(account, { connector: "wecom", service: "doc", query: "周报" }, new AbortController().signal);
  assert.equal(found[0].url, "https://doc.weixin.qq.com/doc/abc");
  await fx.service.request(account, { action: "disconnect", connector: "wecom", revision: wecomView.revision + 1 });
  await assert.rejects(fx.service.execute(account, { connector: "wecom", service: "doc", query: "周报" }, new AbortController().signal),
    error => error instanceof BotError && error.code === "capability/unavailable");
  await assert.rejects(readFile(dir(fx.dataDir, "wecom")), error => error.code === "ENOENT");
});
