// Synthetic node for BotKnowledgeService tests: temporary SQLite and data directory, an in-memory
// dedicated Notion upstream, local bare Git repositories behind trusted HTTPS names, and a loopback
// HTTP server that forwards the OAuth callback to the service exactly as the node listener would.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { BotKnowledgeService, validateKnowledgeConfig } from "../lib/knowledge-service.js";
import { ObsidianVaultError } from "../lib/obsidian-git.js";
import { git, knowledgeGitFixture } from "./knowledge-git-fixture.mjs";
import { notionMock } from "./knowledge-notion-mock.mjs";

const run = promisify(execFile);

export const IDS = Object.freeze({
  platformId: "platform_kb", nodeId: "node_kb", accountId: "acc_kb_owner", otherAccountId: "acc_kb_other", botId: "bot_kb",
  personal: "space_kb_personal", dev: "space_kb_dev", notionLib: "lib_kb_notion", libA: "lib_kb_a", libB: "lib_kb_b",
});

export async function serviceFixture(t, { obsidian = true, extra = {}, pkce = false, botIds } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "cetus-kb-service-")));
  // Release every open SQLite handle before removing the fixture directory on Windows.
  let db;
  let service;
  t.after(async () => {
    await service?.close();
    if (db?.isOpen) db.close();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const dataDir = join(root, "data");
  const dbPath = join(root, "ledger.sqlite");
  const key = randomBytes(32);
  const notion = notionMock();
  const clock = { now: 1_800_000_000_000 };
  const logs = [];
  const protectedUrls = [];
  const commands = [];
  const gitControl = { failure: undefined };

  // Two read-only libraries with same-name notes, each behind its own trusted HTTPS name.
  const repos = {};
  const remotes = new Map();
  if (obsidian) {
    for (const [libraryId, marker] of [[IDS.libA, "ZQXOBSA"], [IDS.libB, "ZQXOBSB"]]) {
      const fixture = await knowledgeGitFixture(t, `# same\n${marker} body`);
      const url = `https://kb-${libraryId.slice(-1)}.example.com/team/${libraryId}.git`;
      repos[libraryId] = { ...fixture, url, marker };
      remotes.set(url, fixture.bare);
    }
  }
  async function gitRunner({ args, cwd, env: childEnv, signal }) {
    const command = args[0];
    commands.push(command);
    assert.ok(!["push", "commit"].includes(command), `node replica ran git ${command}`);
    if (gitControl.failure && ["fetch", "clone"].includes(command)) throw new ObsidianVaultError(gitControl.failure);
    const local = args.map(arg => remotes.get(arg) ?? arg);
    try {
      const { stdout } = await run("git", local, { cwd, signal, encoding: "buffer", env: { ...childEnv, GIT_ALLOW_PROTOCOL: "file" } });
      if (command === "clone") {
        const url = args.find(arg => remotes.has(arg));
        await runGit(local.at(-1), "remote", "set-url", "origin", url);
      }
      return { code: 0, stdout };
    } catch (error) {
      if (typeof error.code !== "number") throw error;
      return { code: error.code, stdout: error.stdout };
    }
  }

  const config = validateKnowledgeConfig({
    enabled: true,
    notion: { clientId: "cetus-synthetic-client", redirectUri: "https://node.example.com/oauth/notion/callback", ...(pkce ? { pkce } : {}) },
    ...(obsidian ? { obsidian: { libraries: Object.entries(repos).map(([libraryId, repo]) => ({
      libraryId, accountIds: [IDS.accountId], ...(botIds ? { botIds } : {}), remoteUrl: repo.url, branch: "main", notesSubdir: "notes",
    })) } } : {}),
  });

  // Signed-policy grants as Gateway would send them (resource revisions strictly increase).
  const grants = {
    revision: 1,
    spaces: {
      [IDS.personal]: { kind: "personal", revision: 1, enabled: true, egress: false, resources: [
        { resourceType: "knowledge-library", resourceId: IDS.notionLib, provider: "notion", actions: ["read", "write", "manage"], revision: 1 },
      ] },
      [IDS.dev]: { kind: "technical", revision: 1, enabled: true, egress: true, resources: obsidian ? [
        { resourceType: "knowledge-library", resourceId: IDS.libA, provider: "obsidian", actions: ["read", "sync"], revision: 1 },
        { resourceType: "knowledge-library", resourceId: IDS.libB, provider: "obsidian", actions: ["read", "sync"], revision: 1 },
      ] : [] },
    },
  };

  db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL;");
  const make = () => new BotKnowledgeService({
    db, key, dataDir, config,
    legacy: { async protectKnowledgeGit(url) { protectedUrls.push(url); } },
    notionUpstream: notion.api,
    network: { resolve: async () => [{ address: "93.184.215.14", family: 4 }] },
    gitRunner, now: () => clock.now,
    log: (event, fields) => logs.push(JSON.stringify([event, fields])),
    ...extra,
  });
  service = make();

  /** Mirrors node-spaces: bindings derive live from the grants and the service's connection records. */
  function derive(accountId = IDS.accountId) {
    const bindings = [];
    const spaces = [];
    for (const [spaceId, space] of Object.entries(grants.spaces)) {
      spaces.push({ spaceId, kind: space.kind, revision: space.revision, enabled: space.enabled, egress: space.egress, resources: space.resources });
      for (const resource of space.resources) {
        const connection = service.connection(accountId, IDS.botId, spaceId, resource.resourceId)
          ?? { connectionId: `pending:${resource.resourceId}`, connectionRevision: 1, connected: false };
        bindings.push({
          platformId: IDS.platformId, nodeId: IDS.nodeId, accountId, botId: IDS.botId, spaceId, libraryId: resource.resourceId,
          provider: resource.provider, connectionId: connection.connectionId, connectionRevision: connection.connectionRevision,
          policyRevision: space.revision, bindingRevision: resource.revision, enabled: space.enabled, connected: connection.connected,
          actions: resource.actions,
        });
      }
    }
    return { platformId: IDS.platformId, nodeId: IDS.nodeId, accountId, botId: IDS.botId, ownerAccountId: IDS.accountId,
      revision: grants.revision, spaces, bindings };
  }

  const actor = { loggedIn: true, accountId: IDS.accountId, sessionId: "login_kb_1" };
  function session(spaceId, threadId = `manage:${spaceId}`) {
    return () => {
      if (!actor.loggedIn) return undefined;
      const policy = derive(actor.accountId);
      const space = policy.spaces.find(entry => entry.spaceId === spaceId);
      if (!space || !space.enabled) return undefined;
      return {
        threadId, sessionId: actor.sessionId, scopeRevision: space.revision, platformId: IDS.platformId, nodeId: IDS.nodeId,
        accountId: actor.accountId, botId: IDS.botId, spaceId, private: true, owner: actor.accountId === IDS.accountId,
        capability: true, connectors: true, bindings: policy.bindings.filter(binding => binding.spaceId === spaceId),
      };
    };
  }
  const route = (spaceId, threadId = `thread_${spaceId}`) => ({ spaceId, knowledge: session(spaceId, threadId) });
  const call = (method, spaceId, args = {}) => service.handle(method, session(spaceId), { threadId: "thread_kb_app", spaceId, ...args });
  const apply = (policies = [derive()]) => service.applyPolicy(policies);

  // Loopback node listener for the OAuth start and callback routes, as node-spaces mounts them.
  const server = createServer(async (request, response) => {
    if (request.method !== "GET") { response.writeHead(405).end(); return; }
    const url = new URL(request.url, "http://127.0.0.1");
    const result = url.pathname === "/oauth/notion/start"
      ? await service.handleOAuthStart(url)
      : await service.handleOAuthCallback(url, request.headers.cookie ? { cookie: request.headers.cookie } : {});
    response.writeHead(result.status, result.headers).end(result.html);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  /** Browser callback; `cookie` is the `name=value` pair the start route set (omit for a cookie-less client). */
  async function callback(query, cookie) {
    const response = await fetch(`${origin}/oauth/notion/callback?${query}`, { headers: cookie ? { cookie } : {} });
    return { status: response.status, html: await response.text(), headers: response.headers };
  }
  /** Owner App `connect`; returns the one-time start token from the node start URL. */
  async function authorize(libraryId = IDS.notionLib) {
    const connected = await call("bot/knowledge/connection", IDS.personal, { libraryId, action: "connect" });
    const url = new URL(connected.authUrl);
    assert.equal(url.origin + url.pathname, "https://node.example.com/oauth/notion/start");
    return url.searchParams.get("state");
  }
  /** Browser opens the start link: returns the flow cookie, the upstream state and the consent URL. */
  async function start(token) {
    const response = await fetch(`${origin}/oauth/notion/start?state=${encodeURIComponent(token)}`, { redirect: "manual" });
    const html = await response.text();
    const location = response.headers.get("location");
    const setCookie = response.headers.get("set-cookie");
    return { status: response.status, html, headers: response.headers, setCookie,
      cookie: setCookie ? setCookie.split(";")[0] : undefined,
      consent: location ? new URL(location) : undefined,
      state: location ? new URL(location).searchParams.get("state") : undefined };
  }
  const view = () => call("bot/knowledge/connection", IDS.personal, { libraryId: IDS.notionLib, action: "view" });
  async function connectNotion(roots = ["root-a"]) {
    const started = await start(await authorize());
    assert.equal(started.status, 302);
    const code = notion.issueCode(`code-${randomBytes(6).toString("hex")}`, started.consent.searchParams.get("code_challenge"));
    const result = await callback(`state=${encodeURIComponent(started.state)}&code=${encodeURIComponent(code)}`, started.cookie);
    assert.equal(result.status, 200);
    assert.equal((await view()).library.state, "awaiting_roots");
    if (roots.length) {
      const view = (await call("bot/knowledge/list", IDS.personal)).items.find(item => item.libraryId === IDS.notionLib);
      await call("bot/knowledge/roots/select", IDS.personal, { libraryId: IDS.notionLib, rootIds: roots, expectedRevision: view.revision });
    }
    return { state: started.state, code };
  }

  async function restart() {
    await service.close();
    db.close();
    db = new DatabaseSync(dbPath);
    service = make();
  }
  return {
    root, dataDir, dbPath, notion, clock, logs, protectedUrls, commands, gitControl, repos, grants, actor,
    get service() { return service; }, get db() { return db; },
    derive, session, route, call, apply, callback, authorize, start, view, connectNotion, restart, runGit,
  };
}

export function runGit(cwd, ...args) {
  return git(cwd, ...args);
}
