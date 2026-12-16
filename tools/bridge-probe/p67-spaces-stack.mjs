/**
 * P6 × P7 cross-product stack (E08/E09/E10): an isolated REAL Gateway (`startPlatform`, temp SQLite, loopback),
 * a REAL Bot node (`createBotRuntimeServer` with `BotPlatformSync`, `spaces.enabled`, `spaces.knowledge`) and
 * REAL App code (`PlatformAccountClient` against the Gateway, `BotStore` over loopback `/bot/v1`).
 *
 * Synthetic identities, temporary directories, loopback ports, an in-memory dedicated Notion upstream and a local
 * bare Git repository behind a synthetic HTTPS name. No external network, accounts, credentials or main checkout.
 *
 * The App reaches the Gateway through a loopback proxy that preserves the configured `Host` (as the production
 * reverse proxy must); the Node App transport itself dials loopback without rewriting `Host`.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer, request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import {
  DEFAULT_BOT_ACCOUNT_PERMISSIONS,
  DEFAULT_BOT_ACCOUNT_QUOTAS,
  b64urlEncode,
  botCanonicalJson,
} from "../../packages/mobile-protocol/lib/index.js";
import { BotAppHandshakeClient, createBotRuntimeServer, generateBotEd25519KeyPair, nodeSha256Hex } from "../../packages/bot-runtime/lib/index.js";
import { platformId as newPlatformId } from "../../packages/gateway/lib/platform-common.js";
import { startPlatform } from "../../packages/gateway/lib/platform-server.js";
import { PlatformSigning } from "../../packages/gateway/lib/platform-signing.js";
import { PlatformStore } from "../../packages/gateway/lib/platform-store.js";
import { PlatformAuth } from "../../packages/gateway/lib/platform-auth.js";
import { notionMock } from "../../packages/bot-runtime/test/knowledge-notion-mock.mjs";
import { connectWs } from "../../packages/bot-runtime/test/p456-transport-fixture.mjs";
import { createPlatformAccountClient } from "../../apps/mobile/src/agent/platform-account.ts";
import { BotCache } from "../../apps/mobile/src/store/bot-cache.ts";
import { BotStore } from "../../apps/mobile/src/store/bot-store.ts";
import { createNodePublicWssTransport } from "../../apps/mobile/src/transport/public-wss-node.ts";
import { createNodeDeviceCrypto } from "../../apps/mobile/test/support/node.ts";
import { createNodePlatformTransport } from "../../apps/mobile/test/support/platform-node.ts";

const run = promisify(execFile);

export const ORIGIN = "https://gateway-p67.fixture.example.com";
const HOST = new URL(ORIGIN).host;
export const MODEL = "fixture/p67";
export const NOTION_LIB = "lib_p67_notion";
export const OBS_LIB = "lib_p67_obsidian";
export const OBS_REMOTE = "https://kb-p67.example.com/team/dev-kb.git";
export const PUBLIC_ENDPOINT = "wss://bots-p67.fixture.example.com/bot/v1";
export const PASSWORD = "p67 synthetic password 123";

/** Unique markers planted per space. Upper-case ASCII so FTS and LIKE both see one token. */
export const MARK = Object.freeze({
  chatP: "ZQP67CHATP", chatD: "ZQP67CHATD",
  memP: "ZQP67MEMP", memD: "ZQP67MEMD",
  notion: "ZQP67NOTION", obsidian: "ZQP67OBSID",
  moved: "ZQP67MOVED", inflight: "ZQP67INFLIGHT", legacy: "ZQP67LEGACY",
});

const GIT_ENV = {
  PATH: process.env.PATH, LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_ALLOW_PROTOCOL: "file",
  GIT_AUTHOR_NAME: "Fixture", GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture", GIT_COMMITTER_EMAIL: "fixture@example.invalid",
};

/** Fixture-side git (seeding the bare repository, inspecting refs). Never used by the node. */
export async function fixtureGit(cwd, ...args) {
  return (await run("git", ["-c", "maintenance.auto=false", "-c", "gc.auto=0", ...args], { cwd, env: GIT_ENV })).stdout.trim();
}

export async function waitFor(predicate, label, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    try {
      last = await predicate();
      if (last) return last;
    } catch (error) {
      last = error;
    }
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}; last=${last instanceof Error ? last.message : JSON.stringify(last)}`);
}

function memoryStore() {
  const map = new Map();
  return {
    map,
    async get(key) { return map.has(key) ? map.get(key) : null; },
    async set(key, value) { map.set(key, value); },
    async delete(key) { map.delete(key); },
  };
}

function httpJson(port, method, path, body, headers = {}) {
  const payload = body === undefined ? undefined : botCanonicalJson(body);
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      host: "127.0.0.1", port, method, path,
      headers: {
        Host: HOST,
        ...(payload === undefined ? {} : { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(payload) }),
        ...headers,
      },
    }, res => {
      const chunks = [];
      res.on("data", chunk => chunks.push(chunk));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch { json = null; }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on("error", reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

/** Loopback reverse proxy that preserves the configured Host, and counts App calls per path. */
async function hostProxy(targetPort) {
  const counts = new Map();
  const server = createServer((req, res) => {
    const path = (req.url ?? "").split("?")[0];
    counts.set(path, (counts.get(path) ?? 0) + 1);
    const upstream = httpRequest({ host: "127.0.0.1", port: targetPort, method: req.method, path: req.url, headers: { ...req.headers, host: HOST } }, up => {
      res.writeHead(up.statusCode ?? 502, up.headers);
      up.pipe(res);
    });
    upstream.on("error", () => res.destroy());
    req.pipe(upstream);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  return { port: server.address().port, counts, close: () => new Promise(resolve => server.close(resolve)) };
}

/** Scripted model: planned tool calls for the next turn, an optional gate, a configurable reply. Records every request. */
export function scriptedModel() {
  const usage = { inputTokens: 5, outputTokens: 5, totalTokens: 10 };
  const model = {
    calls: [], plan: [], gate: null, reply: "好的。", entered: null, honorAbort: true, gateReleases: [],
    specificationVersion: "v2", provider: "p67", modelId: MODEL, supportedUrls: {},
    async doGenerate(options) {
      model.calls.push({ kind: "generate", prompt: options.prompt, tools: [] });
      return { content: [{ type: "text", text: "ok" }], finishReason: "stop", usage, warnings: [] };
    },
    async doStream(options) {
      const afterTool = options.prompt.at(-1)?.role === "tool";
      model.calls.push({ kind: "stream", prompt: options.prompt, afterTool, tools: options.tools?.map(tool => tool.name) ?? [] });
      const planned = afterTool ? [] : model.plan.splice(0);
      const gate = afterTool ? null : model.gate;
      const index = model.calls.length;
      const chunks = planned.length
        ? planned.map(([toolName, args], i) => ({ type: "tool-call", toolCallId: `call_${index}_${i}`, toolName, input: JSON.stringify(args), providerExecuted: false }))
        : [{ type: "text-start", id: "r" }, { type: "text-delta", id: "r", delta: model.reply }, { type: "text-end", id: "r" }];
      return {
        stream: new ReadableStream({
          async start(controller) {
            controller.enqueue({ type: "stream-start", warnings: [] });
            if (gate) {
              model.entered?.();
              await gate;
              model.gateReleases.push({ aborted: options.abortSignal?.aborted === true, reason: String(options.abortSignal?.reason ?? "") });
              // A real provider stops on abort; `honorAbort: false` models one that keeps streaming.
              if (model.honorAbort && options.abortSignal?.aborted) {
                controller.error(options.abortSignal.reason ?? new Error("aborted"));
                return;
              }
            }
            for (const chunk of chunks) controller.enqueue(chunk);
            controller.enqueue({ type: "finish", finishReason: planned.length ? "tool-calls" : "stop", usage });
            controller.close();
          },
        }),
      };
    },
  };
  return model;
}

/** Text of model requests, with tool-call inputs blanked (they echo the model's own arguments). */
export function visible(calls) {
  return JSON.stringify(calls.map(call => call.prompt.map(message => Array.isArray(message.content)
    ? { ...message, content: message.content.map(part => part.type === "tool-call" ? { ...part, input: "" } : part) }
    : message)));
}

/** Like {@link visible}, but also drops echoed `query` arguments inside tool results: only real content remains. */
export function visibleContent(calls) {
  return JSON.stringify(JSON.parse(visible(calls)), (key, v) => (key === "query" || key === "input" ? undefined : v));
}

/** Tool results of the request after a tool step, keyed by tool-call index (`call_<n>_<i>` → i). */
export function toolResults(calls) {
  const after = calls.find(call => call.kind === "stream" && call.afterTool);
  const out = {};
  for (const message of after?.prompt ?? []) {
    if (message.role !== "tool") continue;
    for (const part of message.content) {
      if (part.type !== "tool-result") continue;
      const i = Number(/_(\d+)$/.exec(part.toolCallId)?.[1]);
      out[i] = { toolName: part.toolName, output: part.output?.value ?? part.output };
    }
  }
  return out;
}

/** Tool output text without echoed query arguments: a zero-hit result cannot contain the marker by echo. */
export function hitText(value) {
  return JSON.stringify(value, (key, v) => (key === "query" || key === "input" ? undefined : v));
}

function devicePair() {
  const pair = generateKeyPairSync("ed25519");
  const raw = pair.publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  const pkcs8 = pair.privateKey.export({ format: "der", type: "pkcs8" });
  return {
    crypto: createNodeDeviceCrypto({ identity: { publicKey: new Uint8Array(raw), privateKeyPkcs8: new Uint8Array(pkcs8) } }),
    keyPair: { publicKeyB64Url: b64urlEncode(raw), fingerprint: nodeSha256Hex(raw), privateKey: pair.privateKey, publicKey: pair.publicKey },
  };
}

/** Byte search of every SQLite file (main, WAL, SHM) under `dir`: proves a marker was never persisted. */
export function sqliteBytesContain(dir, marker) {
  const needle = Buffer.from(marker, "utf8");
  const files = [];
  const walk = path => {
    for (const name of readdirSync(path)) {
      const full = join(path, name);
      const st = statSync(full);
      if (st.isDirectory()) walk(full);
      else if (/\.sqlite(-wal|-shm)?$/.test(name)) files.push(full);
    }
  };
  walk(dir);
  return files.filter(file => readFileSync(file).includes(needle));
}

/** Live rows (not WAL history) of every table in the node's SQLite files whose text columns contain `marker`. */
export function sqliteRowsContaining(dir, marker) {
  const hits = [];
  for (const name of readdirSync(dir).filter(file => file.endsWith(".sqlite"))) {
    const db = new DatabaseSync(join(dir, name), { readOnly: true });
    try {
      for (const { name: table } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()) {
        const columns = db.prepare(`PRAGMA table_info("${table.replaceAll('"', '""')}")`).all().map(c => c.name);
        for (const column of columns) {
          let n = 0;
          try {
            n = db.prepare(`SELECT COUNT(*) AS n FROM "${table.replaceAll('"', '""')}" WHERE CAST("${column.replaceAll('"', '""')}" AS TEXT) LIKE ?`).get(`%${marker}%`).n;
          } catch { /* virtual or shadow tables */ }
          if (n > 0) hits.push(`${name}:${table}.${column}=${n}`);
        }
      }
    } finally {
      db.close();
    }
  }
  return hits;
}

export async function createSpacesStack() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cetus-p67-spaces-")));
  const cleanups = [];
  const counters = { git: {}, gitTotal: 0, notionCreates: () => notion.calls.create.length };

  // Any failure while assembling the stack releases what was already started (listeners, temp dirs).
  try {
    // ----- Obsidian: local bare repository behind a synthetic HTTPS name ------------------------------------------
    const bare = join(root, "obsidian", "dev-kb.git");
    const seed = join(root, "obsidian", "seed");
    await mkdir(join(seed, "notes"), { recursive: true });
    await fixtureGit(root, "init", "--bare", "--initial-branch=main", bare);
    await fixtureGit(root, "init", "--initial-branch=main", seed);
    await writeFile(join(seed, "outside.md"), "outside of notesSubdir");
    async function advanceRemote(text) {
      await writeFile(join(seed, "notes", "release.md"), text);
      await fixtureGit(seed, "add", ".");
      await fixtureGit(seed, "commit", "-m", "Synthetic notes");
      await fixtureGit(seed, "push", bare, "main");
      return fixtureGit(bare, "rev-parse", "HEAD");
    }
    await advanceRemote(`# 发布手册\n${MARK.obsidian} 灰度步骤：先切 10% 流量。\n`);
    const gitGate = { command: null, wait: null, entered: null };
    async function gitRunner({ args, cwd, env, signal }) {
      const command = args[0];
      counters.git[command] = (counters.git[command] ?? 0) + 1;
      counters.gitTotal++;
      if (command === "push" || command === "commit") throw new Error(`node replica ran git ${command}`);
      if (gitGate.command === command && gitGate.wait) {
        gitGate.entered?.();
        await gitGate.wait;
      }
      const local = args.map(arg => (arg === OBS_REMOTE ? bare : arg));
      try {
        const { stdout } = await run("git", local, { cwd, signal, encoding: "buffer", env: { ...env, GIT_ALLOW_PROTOCOL: "file" } });
        if (command === "clone") await fixtureGit(local.at(-1), "remote", "set-url", "origin", OBS_REMOTE);
        return { code: 0, stdout };
      } catch (error) {
        if (typeof error.code !== "number") throw error;
        return { code: error.code, stdout: error.stdout };
      }
    }

    // ----- Notion: dedicated in-memory upstream with an optional per-operation gate --------------------------------
    const notion = notionMock();
    notion.add("note-p67", "root-a", "page", "P67 Plan");
    notion.add("note-p67-1", "note-p67", "text", `${MARK.notion} 个人周计划正文`);
    const notionGate = { operation: null, wait: null, entered: null };
    for (const name of ["inspect", "children", "revision"]) {
      const original = notion.api[name];
      notion.api[name] = async (...args) => {
        if (notionGate.operation === name && notionGate.wait) {
          notionGate.entered?.();
          await notionGate.wait;
        }
        return original(...args);
      };
    }

    // ----- Gateway -------------------------------------------------------------------------------------------------
    const dbPath = join(root, "gateway", "platform.sqlite");
    const witnessPath = join(root, "witness", "platform.sqlite");
    const signingKey = generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" });
    let platformId;
    let bootstrapToken;
    {
      const store = new PlatformStore({ dbPath, witnessPath, origin: ORIGIN, initialize: true });
      platformId = store.issuer;
      new PlatformSigning(store, signingKey).initialize();
      bootstrapToken = new PlatformAuth(store).bootstrap("admin", "Administrator").token;
      store.close();
    }
    const gateway = await startPlatform({ dbPath, witnessPath, origin: ORIGIN, port: 0, signingKey });
    cleanups.push(() => gateway.close());
    const gwPort = gateway.port;
    const proxy = await hostProxy(gwPort);
    cleanups.push(() => proxy.close());

    async function activate(token) {
      const pre = await httpJson(gwPort, "GET", "/api/v1/auth/web-csrf");
      const result = await httpJson(gwPort, "POST", "/api/v1/auth/activate", { token, password: PASSWORD }, {
        Origin: ORIGIN, Cookie: pre.headers["set-cookie"][0].split(";")[0], "X-CSRF-Token": pre.json.csrf,
      });
      assert.equal(result.status, 200, result.text);
    }
    await activate(bootstrapToken);
    const admin = await (async () => {
      const pre = await httpJson(gwPort, "GET", "/api/v1/auth/web-csrf");
      const login = await httpJson(gwPort, "POST", "/api/v1/auth/login", { clientType: "web", username: "admin", password: PASSWORD },
        { Origin: ORIGIN, Cookie: pre.headers["set-cookie"][0].split(";")[0], "X-CSRF-Token": pre.json.csrf });
      assert.equal(login.status, 200, login.text);
      const cookie = login.headers["set-cookie"][0].split(";")[0];
      const csrf = await httpJson(gwPort, "GET", "/api/v1/auth/web-csrf", undefined, { Cookie: cookie });
      return { headers: { Origin: ORIGIN, Cookie: cookie, "X-CSRF-Token": csrf.json.csrf } };
    })();
    const adminCall = (method, path, body) => httpJson(gwPort, method, path, body, admin.headers);
    const accounts = {};
    for (const username of ["alice", "bob"]) {
      const invite = await adminCall("POST", "/api/v1/admin/users", { operationId: newPlatformId("op_"), username, displayName: username, role: "user" });
      assert.equal(invite.status, 201, invite.text);
      await activate(invite.json.token);
      accounts[username] = invite.json.account.accountId;
    }

    // ----- Bot node ---------------------------------------------------------------------------------------------------
    const model = scriptedModel();
    const nodeId = `bn_${"6".repeat(32)}`;
    const dataDir = join(root, "node");
    const runtime = createBotRuntimeServer({
      config: {
        nodeId, platformId, platformOrigin: ORIGIN, dataDir, listenHost: "127.0.0.1", listenPort: 0,
        publicEndpoint: PUBLIC_ENDPOINT, systemPrompt: "P67 cross-space test node", models: [{ id: MODEL, inputModalities: ["text"] }],
        memory: { autoExtract: false },
        spaces: {
          enabled: true,
          knowledge: {
            enabled: true,
            notion: { clientId: "cetus-p67-synthetic-client", redirectUri: "https://bots-p67.fixture.example.com/oauth/notion/callback" },
            obsidian: { libraries: [{ libraryId: OBS_LIB, accountIds: [accounts.alice], remoteUrl: OBS_REMOTE, branch: "main", notesSubdir: "notes" }] },
          },
        },
      },
      nodeKeyPair: generateBotEd25519KeyPair(),
      modelResolver: () => model,
      connectorEncryptionKey: randomBytes(32),
      knowledgeService: {
        notionUpstream: notion.api,
        gitRunner,
        network: { resolve: async () => [{ address: "93.184.215.14", family: 4 }] },
      },
      platformSync: { enabled: true, gatewayLoopbackUrl: `http://127.0.0.1:${gwPort}`, pollWaitMs: 200, initialRetryMs: 50, maxRetryMs: 200 },
    });
    const listening = await runtime.start();
    cleanups.unshift(() => runtime.stop());
    const wsUrl = listening.url;
    const nodeOrigin = new URL(wsUrl.replace(/^ws/, "http")).origin;

    const nodeRecord = async () => (await adminCall("GET", "/api/v1/admin/bot-nodes")).json.find(node => node.nodeId === nodeId);
    await waitFor(async () => (await nodeRecord())?.approval === "pending", "node enrolment");
    const approved = await adminCall("POST", "/api/v1/admin/bot-operations", {
      type: "bot.node.approval.set", operationId: newPlatformId("op_"), nodeId, approved: true, expectedRevision: 0,
    });
    assert.equal(approved.status, 202, approved.text);
    const nodeCaps = await waitFor(async () => {
      const record = await nodeRecord();
      return record?.capabilities?.spaces === true ? record.capabilities : null;
    }, "node reports spaces:true");
    for (const accountId of Object.values(accounts)) {
      const set = await adminCall("POST", `/api/v1/admin/bot-accounts/${accountId}`, {
        nodeId, status: "enabled", canCreate: true, limit: 2, expectedRevision: 0,
        permissions: { ...DEFAULT_BOT_ACCOUNT_PERMISSIONS, connectors: true }, allowedModels: [MODEL], defaultModel: MODEL,
        quotas: DEFAULT_BOT_ACCOUNT_QUOTAS,
      });
      assert.equal(set.status, 200, set.text);
    }
    const accountPolicy = accountId => runtime.admission.getSignedPolicyEnvelope()?.payload.accountPolicies.find(a => a.accountId === accountId);
    await waitFor(() => Object.values(accounts).every(id => accountPolicy(id)?.status === "enabled"), "account policies on node");

    // ----- App devices ------------------------------------------------------------------------------------------------
    const devices = [];
    /** One App install: real PlatformAccountClient (login, register, approval by admin) and a real BotStore. */
    async function device(label, username) {
      const { crypto, keyPair } = devicePair();
      const transport = createNodePlatformTransport({ origin: ORIGIN, dial: { host: "127.0.0.1", port: proxy.port } });
      const account = createPlatformAccountClient({ transport, crypto, store: memoryStore(), platformId, bootId: `boot_p67_${label}` });
      assert.equal((await account.init()).ok, true);
      const login = await account.login({ username, password: PASSWORD });
      assert.equal(login.ok, true, JSON.stringify(login));
      const registration = await account.registerPhone();
      assert.equal(registration.ok, true, JSON.stringify(registration));
      const registrationId = registration.value.registrationId;
      const approval = await adminCall("POST", "/api/v1/admin/control-operations", {
        operationId: newPlatformId("op_"), type: "registration.approval.set", expectedRevision: 0, payload: { registrationId, approved: true },
      });
      assert.equal(approval.status, 200, approval.text);
      // Same derivation as PlatformOverlay: the approved registration and its live epoch from the Gateway listing.
      const phones = await account.listRegistrations();
      const phone = phones.ok ? phones.value.find(p => p.registrationId === registrationId && p.approval === "approved") : undefined;
      assert.ok(phone, JSON.stringify(phones));
      const cache = new BotCache(memoryStore(), () => Date.now());
      await cache.init(account.getAuthorizedSession());
      const store = new BotStore({
        account, crypto, cache, heartbeatIntervalMs: 60_000,
        publicTransport: createNodePublicWssTransport({ resolveTestUrl: () => wsUrl }),
      });
      store.syncSession();
      store.confirmRegistration({ registrationId, epoch: phone.registrationEpoch });
      const entry = { label, username, accountId: accounts[username], account, crypto, keyPair, registrationId, store, cache };
      devices.push(entry);
      return entry;
    }

    /** Raw `/bot/v1` client on a Gateway-issued lease of `dev` (real protocol frames, explicit caps). */
    const rawClients = [];
    async function rawClient(dev, botId, caps) {
      const issued = await dev.account.connectBot({ nodeId, botId, registrationId: dev.registrationId });
      assert.equal(issued.ok, true, JSON.stringify(issued));
      const client = connectWs(wsUrl);
      rawClients.push(client);
      await client.waitOpen();
      const accepted = await client.handshake(new BotAppHandshakeClient({
        binding: issued.value.binding, lease: issued.value.lease, deviceKeyPair: dev.keyPair,
        time: () => ({ now: Date.now(), lastTrustedNow: 0, trusted: true }),
      }), caps);
      return { client, accepted };
    }

    function ledgerRows(sql, ...params) {
      const db = new DatabaseSync(join(dataDir, "ledger.sqlite"), { readOnly: true });
      try { return db.prepare(sql).all(...params); } finally { db.close(); }
    }
    function knowledgeRows(sql, ...params) {
      const db = new DatabaseSync(join(dataDir, "knowledge.sqlite"), { readOnly: true });
      try { return db.prepare(sql).all(...params); } finally { db.close(); }
    }

    async function close() {
      for (const dev of devices) {
        try { dev.store.setForeground(false); dev.store.closeBot(); } catch { /* best effort */ }
      }
      for (const client of rawClients) client.close();
      notionGate.wait = null;
      gitGate.wait = null;
      model.gate = null;
      for (const cleanup of cleanups) {
        try { await cleanup(); } catch { /* best effort */ }
      }
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }

    return {
      root, dataDir, platformId, nodeId, accounts, gateway, gwPort, proxy, runtime, wsUrl, nodeOrigin, nodeCaps, model, notion,
      notionGate, gitGate, counters, bare, seed, advanceRemote, adminCall, accountPolicy, device, rawClient, ledgerRows, knowledgeRows, close,
      async bareRefs() { return fixtureGit(bare, "for-each-ref", "--format=%(refname) %(objectname)"); },
    };

  } catch (error) {
    for (const cleanup of cleanups) {
      try { await cleanup(); } catch { /* best effort */ }
    }
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    throw error;
  }
}
