import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  parseBotKnowledgeConnectionResponse, parseBotKnowledgeListResponse, parseBotKnowledgeQueryResponse,
  parseBotKnowledgeRootsResponse, parseBotKnowledgeSelectRootsResponse, parseBotKnowledgeTemplateConfirmResponse,
  parseBotKnowledgeTemplatePreviewResponse,
} from "@dsh-mobile/protocol";
import { validateKnowledgeConfig } from "../lib/knowledge-service.js";
import { IDS, serviceFixture } from "./knowledge-service-fixture.mjs";

const library = async (f, spaceId = IDS.personal, libraryId = IDS.notionLib) => {
  const list = await f.call("bot/knowledge/list", spaceId);
  assert.ok(parseBotKnowledgeListResponse(list));
  return list.items.find(item => item.libraryId === libraryId);
};
const denied = reason => ({ code: "permission/denied", message: `knowledge/${reason}` });
const scope = { code: "permission/denied", message: "scope/denied" };

async function sqliteBytes(f) {
  f.db.exec("PRAGMA wal_checkpoint(PASSIVE);");
  const parts = [];
  for (const suffix of ["", "-wal", "-shm"]) {
    try { parts.push(await readFile(f.dbPath + suffix)); } catch { /* absent */ }
  }
  return Buffer.concat(parts);
}

test("config is off by default, rejects tokens, non-HTTPS endpoints and unowned Obsidian libraries", () => {
  assert.equal(validateKnowledgeConfig(undefined), undefined);
  assert.deepEqual(validateKnowledgeConfig({}), { enabled: false });
  const notion = { clientId: "client", redirectUri: "https://node.example.com/oauth/notion/callback" };
  const parsed = validateKnowledgeConfig({ enabled: true, notion: { ...notion, pkce: true } }).notion;
  assert.equal(parsed.authorizeUrl, "https://api.notion.com/v1/oauth/authorize");
  assert.equal(parsed.pkce, true);
  const library = { libraryId: "a", accountIds: ["acc_1"], remoteUrl: "https://git.example.com/a.git", branch: "main" };
  assert.deepEqual(validateKnowledgeConfig({ enabled: true, obsidian: { libraries: [{ ...library, botIds: ["bot_1"] }] } })
    .obsidian.libraries[0].botIds, ["bot_1"]);
  for (const bad of [
    { notion: { ...notion, token: "secret" } },
    { notion: { ...notion, clientSecret: "secret" } },
    { notion: { ...notion, pkce: "yes" } },
    { notion: { ...notion, redirectUri: "http://node.example.com/oauth/notion/callback" } },
    { notion: { ...notion, redirectUri: "https://node.example.com/other" } },
    { obsidian: { libraries: [{ ...library, accountIds: undefined }] } },
    { obsidian: { libraries: [{ ...library, accountIds: [] }] } },
    { obsidian: { libraries: [{ ...library, accountIds: ["acc 1"] }] } },
    { obsidian: { libraries: [{ ...library, botIds: [] }] } },
    { obsidian: { libraries: [{ ...library, remoteUrl: "http://git.example.com/a.git" }] } },
    { obsidian: { libraries: [{ ...library, remoteUrl: "https://user:pw@git.example.com/a.git" }] } },
    { obsidian: { libraries: [{ ...library, token: "x" }] } },
    { obsidian: { libraries: [{ ...library, credentialEnv: "lower" }] } },
    { obsidian: { libraries: [{ ...library, branch: "../x" }] } },
  ]) assert.throws(() => validateKnowledgeConfig({ enabled: true, ...bad }), { code: "protocol/args-invalid" }, JSON.stringify(bad));
});

test("OAuth over loopback HTTP: start link, cookie-bound callback, same-session adoption; token never stored or returned in clear", async t => {
  const f = await serviceFixture(t, { obsidian: false });
  await f.apply();
  const responses = [];
  const record = value => { responses.push(JSON.stringify(value)); return value; };
  assert.equal((await library(f)).state, "unconnected");

  // connect returns only the node start link; the upstream state is created when the browser opens it.
  const connected = record(await f.call("bot/knowledge/connection", IDS.personal, { libraryId: IDS.notionLib, action: "connect" }));
  assert.ok(parseBotKnowledgeConnectionResponse(connected));
  const token = new URL(connected.authUrl).searchParams.get("state");
  const started = await f.start(token);
  assert.equal(started.status, 302);
  assert.equal(started.consent.origin + started.consent.pathname, "https://api.notion.com/v1/oauth/authorize");
  assert.equal(started.consent.searchParams.get("redirect_uri"), "https://node.example.com/oauth/notion/callback");
  assert.notEqual(started.state, token);
  assert.equal(started.consent.searchParams.get("code_challenge"), null);
  assert.match(started.setCookie, /^cetus_notion_oauth=[\w-]{43}; Max-Age=\d+; Path=\/oauth\/notion; HttpOnly; Secure; SameSite=Lax$/);
  assert.equal(started.headers.get("cache-control"), "no-store");
  assert.ok(!started.html.includes(token) && !started.html.includes(started.state));
  const code = f.notion.issueCode("code-synthetic-1");
  const result = await f.callback(`state=${started.state}&code=${code}`, started.cookie);
  assert.equal(result.status, 200);
  assert.match(result.html, /返回 Cetus App 完成连接/);
  for (const secret of [token, started.state, code, started.cookie, "secret_synthetic"]) assert.ok(!result.html.includes(secret));
  assert.match(result.headers.get("set-cookie"), /Max-Age=0/);
  assert.equal(f.notion.calls.exchange, 1);
  // Parked, not yet the connection: list does not adopt it, the initiating session's view does.
  assert.equal((await library(f)).state, "unconnected");
  const adopted = record(await f.view());
  assert.equal(adopted.library.state, "awaiting_roots");
  assert.equal(adopted.library.reason, "select-roots");

  // Replays: the used start link and the used upstream state.
  assert.equal((await f.start(token)).status, 400);
  assert.equal((await f.callback(`state=${started.state}&code=${f.notion.issueCode("code-replay")}`, started.cookie)).status, 400);
  assert.equal(f.notion.calls.exchange, 1);

  // Declined at the upstream: nothing parked.
  const declined = await f.start(await f.authorize());
  const refused = await f.callback(`state=${declined.state}&error=access_denied`, declined.cookie);
  assert.equal(refused.status, 400);
  assert.ok(!refused.html.includes("access_denied"));

  // Malformed requests.
  const fresh = await f.authorize();
  for (const query of ["", `state=${fresh}&state=${fresh}`, `state=${fresh}&extra=1`, "state=short"]) {
    assert.equal((await f.service.handleOAuthStart(new URL(`http://127.0.0.1/oauth/notion/start?${query}`))).status, 400, query);
  }
  for (const query of ["code=x", `state=${fresh}&code=x&error=y`, "state=short&code=x"]) assert.equal((await f.callback(query)).status, 400, query);
  assert.equal((await f.service.handleOAuthCallback(new URL("http://127.0.0.1/oauth/other"))).status, 404);

  // A changed grant between start and callback is rejected without exchanging the code.
  const regrant = await f.start(fresh);
  f.grants.spaces[IDS.personal].resources[0] = { ...f.grants.spaces[IDS.personal].resources[0], revision: 2 };
  await f.apply();
  assert.equal((await f.callback(`state=${regrant.state}&code=${f.notion.issueCode("code-regrant")}`, regrant.cookie)).status, 409);
  assert.equal(f.notion.calls.exchange, 1);

  // Token: absent from SQLite bytes (main, WAL, SHM), RPC responses and logs. Codes, states and cookies are not logged.
  const [secret] = f.notion.state.tokens;
  const bytes = await sqliteBytes(f);
  assert.equal(bytes.includes(Buffer.from(secret)), false);
  for (const value of [token, started.state, started.cookie.split("=")[1]]) assert.equal(bytes.includes(Buffer.from(value)), false);
  assert.ok(responses.every(text => !text.includes(secret)));
  const logs = f.logs.join("\n");
  for (const value of [secret, code, token, started.state, started.cookie.split("=")[1], declined.state]) {
    assert.equal(logs.includes(value), false, value);
  }
  assert.ok(f.logs.length > 0);
});

test("OAuth binding: forwarded links, missing or wrong cookies, other sessions, logout and expiry never connect", async t => {
  const f = await serviceFixture(t, { obsidian: false });
  await f.apply();
  const connectedRows = () => f.db.prepare("SELECT COUNT(*) AS n FROM knowledge_connections WHERE sealed IS NOT NULL").get().n;
  const pending = () => f.db.prepare("SELECT COUNT(*) AS n FROM knowledge_oauth_flows WHERE stage = 'pending'").get().n;
  const code = label => f.notion.issueCode(`code-${label}`);

  // 1. Attacker forwards an already used start link: refused, no cookie.
  const used = await f.authorize();
  const owner = await f.start(used);
  const forwarded = await f.start(used);
  assert.equal(forwarded.status, 400);
  assert.equal(forwarded.setCookie, null);
  // 2. Attacker forwards the consent URL (state) of a started flow to a browser without the cookie.
  assert.equal((await f.callback(`state=${owner.state}&code=${code("no-cookie")}`)).status, 400);
  // The flow is burnt: the owner's own browser can no longer complete it either.
  assert.equal((await f.callback(`state=${owner.state}&code=${code("owner-late")}`, owner.cookie)).status, 400);
  // 3. Wrong cookie (another flow's cookie).
  const a = await f.start(await f.authorize());
  const b = await f.start(await f.authorize());
  assert.equal((await f.callback(`state=${a.state}&code=${code("superseded")}`, a.cookie)).status, 400, "superseded by a newer connect");
  const c = await f.start(await f.authorize());
  assert.equal((await f.callback(`state=${c.state}&code=${code("wrong-cookie")}`, b.cookie)).status, 400);
  assert.equal(f.notion.calls.exchange, 0, "no code was exchanged for any rejected callback");

  // 4. Forwarded unused start link completed elsewhere, then adopted by another session: discarded.
  const d = await f.start(await f.authorize());
  assert.equal((await f.callback(`state=${d.state}&code=${code("cross-session")}`, d.cookie)).status, 200);
  assert.equal(pending(), 1);
  f.actor.sessionId = "login_kb_other_device";
  assert.equal((await f.view()).library.state, "unconnected");
  assert.equal(pending(), 0);
  f.actor.sessionId = "login_kb_1";
  assert.equal((await f.view()).library.state, "unconnected");

  // 5. Logout after starting: the next login is a new session and cannot adopt it.
  const e = await f.start(await f.authorize());
  f.actor.loggedIn = false;
  assert.equal((await f.callback(`state=${e.state}&code=${code("after-logout")}`, e.cookie)).status, 200);
  await assert.rejects(f.view(), scope);
  f.actor.loggedIn = true;
  f.actor.sessionId = "login_kb_2";
  assert.equal((await f.view()).library.state, "unconnected");

  // 6. Expiry: of the start link, of a started flow and of a parked token.
  const g = await f.authorize();
  f.clock.now += 11 * 60_000;
  assert.equal((await f.start(g)).status, 400);
  const h = await f.start(await f.authorize());
  f.clock.now += 11 * 60_000;
  assert.equal((await f.callback(`state=${h.state}&code=${code("late-callback")}`, h.cookie)).status, 400);
  const k = await f.start(await f.authorize());
  assert.equal((await f.callback(`state=${k.state}&code=${code("late-adopt")}`, k.cookie)).status, 200);
  f.clock.now += 11 * 60_000;
  assert.equal((await f.view()).library.state, "unconnected");

  // 7. A grant change while parked.
  const m = await f.start(await f.authorize());
  assert.equal((await f.callback(`state=${m.state}&code=${code("regrant")}`, m.cookie)).status, 200);
  f.grants.spaces[IDS.personal].resources[0] = { ...f.grants.spaces[IDS.personal].resources[0], revision: 2 };
  await f.apply();
  assert.equal((await f.view()).library.state, "unconnected");

  assert.equal(connectedRows(), 0, "no flow above became a connection");
  assert.equal(pending(), 0);
  // The normal flow still works for the current session.
  await f.connectNotion(["root-a"]);
  assert.equal((await library(f)).state, "ready");
});

test("PKCE S256: challenge at start, verifier at exchange, verifier never leaves the node", async t => {
  const f = await serviceFixture(t, { obsidian: false, pkce: true });
  await f.apply();
  const started = await f.start(await f.authorize());
  const challenge = started.consent.searchParams.get("code_challenge");
  assert.match(challenge, /^[\w-]{43}$/);
  assert.equal(started.consent.searchParams.get("code_challenge_method"), "S256");
  const code = f.notion.issueCode("code-pkce", challenge);
  assert.equal((await f.callback(`state=${started.state}&code=${code}`, started.cookie)).status, 200);
  const [verifier] = f.notion.calls.verifiers;
  assert.match(verifier, /^[\w-]{43}$/);
  assert.equal((await sqliteBytes(f)).includes(Buffer.from(verifier)), false);
  assert.equal((await f.view()).library.state, "awaiting_roots");
});

test("roots: only shared pages are offered; selection is revision-checked; outside pages are denied without titles", async t => {
  const f = await serviceFixture(t, { obsidian: false });
  await f.apply();
  await f.connectNotion([]);
  const roots = await f.call("bot/knowledge/roots", IDS.personal, { libraryId: IDS.notionLib });
  assert.ok(parseBotKnowledgeRootsResponse(roots));
  assert.deepEqual(roots.items.map(item => item.rootId).sort(), ["root-a", "root-b", "side"]);
  assert.ok(!JSON.stringify(roots).includes("HIDDEN"));
  const view = await library(f);
  await assert.rejects(f.call("bot/knowledge/roots/select", IDS.personal,
    { libraryId: IDS.notionLib, rootIds: ["root-a"], expectedRevision: view.revision + 1 }), denied("conflict"));
  await assert.rejects(f.call("bot/knowledge/roots/select", IDS.personal,
    { libraryId: IDS.notionLib, rootIds: ["hidden"], expectedRevision: view.revision }), denied("denied"));
  assert.equal((await library(f)).state, "awaiting_roots");
  // No reads before a root is selected.
  await assert.rejects(f.call("bot/knowledge/query", IDS.personal, { libraryId: IDS.notionLib, query: "Note" }), denied("select-roots"));
  assert.deepEqual(f.service.tools(f.route(IDS.personal), { unattended: false }), {});

  const selected = await f.call("bot/knowledge/roots/select", IDS.personal,
    { libraryId: IDS.notionLib, rootIds: ["root-a"], expectedRevision: view.revision });
  assert.ok(parseBotKnowledgeSelectRootsResponse(selected));
  assert.equal(selected.library.state, "ready");
  assert.deepEqual(selected.library.roots, [{ rootId: "root-a", title: "Personal A" }]);

  const found = await f.call("bot/knowledge/query", IDS.personal, { libraryId: IDS.notionLib, query: "note" });
  assert.ok(parseBotKnowledgeQueryResponse(found));
  assert.deepEqual(found.items, [{ ref: "note-a", title: "Note" }]);
  const page = await f.call("bot/knowledge/query", IDS.personal, { libraryId: IDS.notionLib, ref: "note-a" });
  assert.match(page.items[0].content, /ZQXNOTIONA/);
  // Same-name page under another shared root, a shared non-root page and an unshared page.
  for (const ref of ["note-b", "side", "hidden"]) {
    const error = await f.call("bot/knowledge/query", IDS.personal, { libraryId: IDS.notionLib, ref }).catch(e => e);
    assert.equal(error.message, "knowledge/denied");
    assert.ok(!JSON.stringify({ ...error, message: error.message }).match(/SIDE-TITLE|HIDDEN|ZQXNOTIONB/));
  }

  // Tools: only query/ref parameters; results carry libraryId and freshness.
  const tools = f.service.tools(f.route(IDS.personal), { unattended: true });
  assert.deepEqual(Object.keys(tools).sort(), ["bot_knowledge_read", "bot_knowledge_search"]);
  assert.deepEqual(Object.keys(tools.bot_knowledge_search.inputSchema.shape), ["query"]);
  assert.deepEqual(Object.keys(tools.bot_knowledge_read.inputSchema.shape), ["ref"]);
  const search = await tools.bot_knowledge_search.execute({ query: "Note" }, {});
  assert.deepEqual(search.results, [{ libraryId: IDS.notionLib, provider: "notion", freshness: "fresh",
    items: [{ ref: `${IDS.notionLib}/note-a`, title: "Note" }] }]);
  const read = await tools.bot_knowledge_read.execute({ ref: `${IDS.notionLib}/note-a` }, {});
  assert.equal(read.libraryId, IDS.notionLib);
  assert.equal(read.freshness, "fresh");
  assert.match(read.content, /ZQXNOTIONA/);
  assert.equal((await tools.bot_knowledge_read.execute({ ref: `${IDS.notionLib}/note-b` }, {})).error, "knowledge/denied");
  assert.match((await tools.bot_knowledge_read.execute({ ref: `other_lib/note-a` }, {})).error, /ref returned/);

  // The page moves out of the authorized tree: reads and writes under it are refused.
  f.notion.items.get("note-a").parentId = "hidden";
  await assert.rejects(f.call("bot/knowledge/query", IDS.personal, { libraryId: IDS.notionLib, ref: "note-a" }), denied("denied"));
  await assert.rejects(f.call("bot/knowledge/template/preview", IDS.personal,
    { libraryId: IDS.notionLib, parentId: "note-a", template: "inbox" }), denied("denied"));
  assert.equal(f.notion.calls.create.length, 0);

  // A new root selection invalidates tools built before it.
  f.notion.items.get("note-a").parentId = "root-a";
  const current = await library(f);
  await f.call("bot/knowledge/roots/select", IDS.personal, { libraryId: IDS.notionLib, rootIds: ["root-b"], expectedRevision: current.revision });
  await assert.rejects(tools.bot_knowledge_search.execute({ query: "Note" }, {}), /scope\/denied/);
});

test("templates: preview first, cancel writes nothing, approve writes once, unknown is never offered again", async t => {
  const f = await serviceFixture(t, { obsidian: false });
  await f.apply();
  await f.connectNotion(["root-a"]);
  const args = { libraryId: IDS.notionLib, parentId: "root-a", template: "inbox" };
  const first = await f.call("bot/knowledge/template/preview", IDS.personal, args);
  assert.ok(parseBotKnowledgeTemplatePreviewResponse(first));
  assert.equal(first.parentId, "root-a");
  const cancel = await f.call("bot/knowledge/template/confirm", IDS.personal, { libraryId: IDS.notionLib, previewId: first.previewId, decision: "cancel" });
  assert.deepEqual(cancel, { state: "cancelled" });
  await assert.rejects(f.call("bot/knowledge/template/confirm", IDS.personal,
    { libraryId: IDS.notionLib, previewId: first.previewId, decision: "approve" }), denied("preview"));
  assert.equal(f.notion.calls.create.length, 0);

  const second = await f.call("bot/knowledge/template/preview", IDS.personal, { ...args, template: "plans" });
  const approve = { libraryId: IDS.notionLib, previewId: second.previewId, decision: "approve" };
  const [written, raced] = await Promise.allSettled([
    f.call("bot/knowledge/template/confirm", IDS.personal, approve),
    f.call("bot/knowledge/template/confirm", IDS.personal, approve),
  ]);
  assert.ok(parseBotKnowledgeTemplateConfirmResponse(written.value));
  assert.equal(written.value.state, "written");
  assert.equal(raced.status, "rejected");
  await assert.rejects(f.call("bot/knowledge/template/confirm", IDS.personal, approve), denied("preview"));
  assert.deepEqual(f.notion.calls.create, [{ parentId: "root-a", title: second.title, text: second.text }]);

  // Lost reply after the upstream committed: `unknown`, and the same confirmation is not offered again.
  const third = await f.call("bot/knowledge/template/preview", IDS.personal, { ...args, template: "ideas" });
  const create = f.notion.api.create;
  f.notion.api.create = async (...input) => { await create(...input); throw new Error("socket hang up"); };
  const lost = { libraryId: IDS.notionLib, previewId: third.previewId, decision: "approve" };
  assert.deepEqual(await f.call("bot/knowledge/template/confirm", IDS.personal, lost), { state: "unknown" });
  await assert.rejects(f.call("bot/knowledge/template/confirm", IDS.personal, lost), denied("preview"));
  assert.equal(f.notion.calls.create.length, 2);

  // A preview does not survive a connection change.
  f.notion.api.create = create;
  const fourth = await f.call("bot/knowledge/template/preview", IDS.personal, { ...args, template: "learning" });
  const view = await library(f);
  await f.call("bot/knowledge/roots/select", IDS.personal, { libraryId: IDS.notionLib, rootIds: ["root-a"], expectedRevision: view.revision });
  await assert.rejects(f.call("bot/knowledge/template/confirm", IDS.personal,
    { libraryId: IDS.notionLib, previewId: fourth.previewId, decision: "approve" }), denied("preview"));
  assert.equal(f.notion.calls.create.length, 2);
});

for (const [label, fail] of [["401", { status: 401 }], ["403 on the revision probe", { status: 403, only: "revision" }]]) {
  test(`upstream revocation (${label}) closes reads, search and tools, clears the token, leaves other paths alone`, async t => {
    const f = await serviceFixture(t);
    await f.apply();
    await f.connectNotion(["root-a"]);
    await f.call("bot/knowledge/sync", IDS.dev, { libraryId: IDS.libA });
    const tools = f.service.tools(f.route(IDS.personal), { unattended: false });
    assert.ok(tools.bot_knowledge_search);
    f.notion.state.fail = fail;
    await assert.rejects(f.call("bot/knowledge/query", IDS.personal, { libraryId: IDS.notionLib, query: "Note" }), denied("denied"));
    f.notion.state.fail = undefined;
    const view = await library(f);
    assert.equal(view.state, "revoked");
    assert.deepEqual(view.actions, ["manage"]);
    assert.equal(f.db.prepare("SELECT sealed FROM knowledge_connections WHERE library_id = ?").get(IDS.notionLib).sealed, null);
    // Even with the upstream healthy again nothing is readable until the owner reconnects. The grant
    // itself is intact, so the App gets the provider reason rather than a space-wide scope denial.
    await assert.rejects(f.call("bot/knowledge/query", IDS.personal, { libraryId: IDS.notionLib, query: "Note" }), denied("denied"));
    await assert.rejects(f.call("bot/knowledge/query", IDS.personal, { libraryId: IDS.notionLib, ref: "note-a" }), denied("denied"));
    await assert.rejects(tools.bot_knowledge_search.execute({ query: "Note" }, {}), /scope\/denied/);
    await assert.rejects(tools.bot_knowledge_read.execute({ ref: `${IDS.notionLib}/note-a` }, {}), /scope\/denied/);
    assert.deepEqual(f.service.tools(f.route(IDS.personal), { unattended: false }), {});
    assert.equal(f.service.transferRoots({ platformId: IDS.platformId, nodeId: IDS.nodeId, accountId: IDS.accountId,
      botId: IDS.botId, spaceId: IDS.personal, libraryId: IDS.notionLib }), undefined);
    // Unrelated: the development space keeps its tools and the list call still works.
    const dev = f.service.tools(f.route(IDS.dev), { unattended: false });
    assert.match(JSON.stringify(await dev.bot_knowledge_search.execute({ query: "ZQXOBSA" }, {})), /ZQXOBSA/);
    assert.ok(parseBotKnowledgeListResponse(await f.call("bot/knowledge/list", IDS.personal)));
    // Reconnecting starts over with root selection.
    await f.connectNotion([]);
    assert.equal((await library(f)).state, "awaiting_roots");
  });
}

test("disconnect and policy revocation clear token, roots and pending previews", async t => {
  const f = await serviceFixture(t, { obsidian: false });
  await f.apply();
  await f.connectNotion(["root-a"]);
  const preview = await f.call("bot/knowledge/template/preview", IDS.personal, { libraryId: IDS.notionLib, parentId: "root-a", template: "inbox" });
  const off = await f.call("bot/knowledge/connection", IDS.personal, { libraryId: IDS.notionLib, action: "disconnect" });
  assert.equal(off.library.state, "unconnected");
  await assert.rejects(f.call("bot/knowledge/template/confirm", IDS.personal,
    { libraryId: IDS.notionLib, previewId: preview.previewId, decision: "approve" }), denied("disconnected"));
  assert.equal(f.notion.calls.create.length, 0);
  await f.connectNotion(["root-a"]);
  assert.equal((await library(f)).state, "ready");
  // The signed policy drops the library: the stored credential goes with it.
  f.grants.spaces[IDS.personal].resources = [];
  f.grants.spaces[IDS.personal].revision++;
  await f.apply();
  assert.equal(f.db.prepare("SELECT sealed FROM knowledge_connections WHERE library_id = ?").get(IDS.notionLib).sealed, null);
  await assert.rejects(f.call("bot/knowledge/query", IDS.personal, { libraryId: IDS.notionLib, query: "x" }), scope);
  // Non-owners never manage or read a personal Notion library.
  f.grants.spaces[IDS.personal].resources = [{ resourceType: "knowledge-library", resourceId: IDS.notionLib, provider: "notion",
    actions: ["read", "write", "manage"], revision: 3 }];
  await f.apply();
  f.actor.accountId = IDS.otherAccountId;
  await assert.rejects(f.call("bot/knowledge/connection", IDS.personal, { libraryId: IDS.notionLib, action: "connect" }), scope);
});

test("transfer writer sends exactly the preview under the bound root, checks first and never falls back", async t => {
  const f = await serviceFixture(t);
  await f.apply();
  await f.connectNotion(["root-a"]);
  const target = { platformId: IDS.platformId, nodeId: IDS.nodeId, accountId: IDS.accountId, botId: IDS.botId,
    spaceId: IDS.personal, libraryId: IDS.notionLib };
  assert.deepEqual(f.service.transferRoots(target), ["root-a"]);
  assert.equal(f.service.transferRoots({ ...target, libraryId: IDS.libA }), undefined);
  assert.equal(f.service.transferRoots({ ...target, accountId: IDS.otherAccountId }), undefined);
  const writer = f.service.transferWriter();
  const draft = Object.freeze({ transferId: "xfr_1", toSpaceId: IDS.personal, libraryId: IDS.notionLib, rootRef: "root-a",
    title: "排查方法", text: "先看日志\n再看指标" });
  const order = [];
  const create = f.notion.api.create;
  f.notion.api.create = async (...input) => { order.push("create"); return create(...input); };
  const written = await writer(draft, () => order.push("check"));
  assert.deepEqual(order, ["check", "create"]);
  assert.deepEqual(f.notion.calls.create, [{ parentId: "root-a", title: draft.title, text: draft.text }]);
  assert.equal(written.pageId, "created-1");

  // A changed target, another library, an Obsidian library or a failed check: nothing is created.
  let checks = 0;
  const check = () => { checks++; };
  for (const changed of [{ rootRef: "root-b" }, { rootRef: "note-a" }, { libraryId: IDS.libA }, { libraryId: "lib_missing" },
    { toSpaceId: IDS.dev }]) {
    await assert.rejects(writer({ ...draft, ...changed }, check));
  }
  assert.equal(checks, 0);
  await assert.rejects(writer(draft, () => { throw new Error("transfer changed"); }), /transfer changed/);
  // The root moved out of the upstream share after selection.
  f.notion.shared.delete("root-a");
  await assert.rejects(writer(draft, check), /denied/);
  assert.equal(checks, 0);
  assert.equal(f.notion.calls.create.length, 1);
});

test("unconnected or root-less Notion answers knowledge/<reason>; real authorization failures stay scope/denied", async t => {
  const f = await serviceFixture(t, { obsidian: false });
  await f.apply();
  const lib = { libraryId: IDS.notionLib };
  const calls = {
    query: () => f.call("bot/knowledge/query", IDS.personal, { ...lib, query: "Note" }),
    ref: () => f.call("bot/knowledge/query", IDS.personal, { ...lib, ref: "note-a" }),
    preview: () => f.call("bot/knowledge/template/preview", IDS.personal, { ...lib, parentId: "root-a", template: "inbox" }),
    confirm: () => f.call("bot/knowledge/template/confirm", IDS.personal, { ...lib, previewId: "preview-x", decision: "approve" }),
    roots: () => f.call("bot/knowledge/roots", IDS.personal, lib),
    select: () => f.call("bot/knowledge/roots/select", IDS.personal, { ...lib, rootIds: ["root-a"], expectedRevision: 1 }),
  };
  for (const [name, call] of Object.entries(calls)) await assert.rejects(call(), denied("disconnected"), name);
  // Disconnected after an earlier connection behaves the same.
  await f.connectNotion([]);
  for (const name of ["query", "ref", "preview"]) await assert.rejects(calls[name](), denied("select-roots"), name);
  assert.ok((await calls.roots()).items.length > 0);
  await f.call("bot/knowledge/connection", IDS.personal, { ...lib, action: "disconnect" });
  for (const [name, call] of Object.entries(calls)) await assert.rejects(call(), denied("disconnected"), name);
  assert.equal(f.notion.calls.upstream > 0, true);
  const before = f.notion.calls.upstream;
  for (const call of Object.values(calls)) await call().catch(() => {});
  assert.equal(f.notion.calls.upstream, before, "no upstream call for an unconnected library");

  // Real authorization failures are unchanged: missing action, non-owner, logged out, unknown library.
  f.grants.spaces[IDS.personal].resources[0] = { ...f.grants.spaces[IDS.personal].resources[0], actions: ["manage"], revision: 2 };
  await f.apply();
  await assert.rejects(calls.query(), scope);
  await assert.rejects(calls.preview(), scope);
  f.actor.accountId = IDS.otherAccountId;
  await assert.rejects(calls.roots(), scope);
  f.actor.accountId = IDS.accountId;
  f.actor.loggedIn = false;
  await assert.rejects(calls.query(), scope);
  f.actor.loggedIn = true;
  await assert.rejects(f.call("bot/knowledge/query", IDS.personal, { libraryId: "lib_unknown", query: "x" }), scope);
});
