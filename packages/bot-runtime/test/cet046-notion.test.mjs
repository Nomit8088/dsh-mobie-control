import assert from "node:assert/strict";
import test from "node:test";
import { KnowledgeNotion } from "../lib/knowledge-notion.js";
import { createNotionUpstream } from "../lib/notion-api.js";
import { IDS, serviceFixture } from "./knowledge-service-fixture.mjs";

const origin = "https://node.example.com";
const config = {
  authorizeUrl: "https://api.notion.com/v1/oauth/authorize", clientId: "cetus-synthetic-client",
  redirectUri: `${origin}/oauth/notion/callback`, pkce: false,
};
const uuid = n => `a0000000-1234-4567-8abc-${String(n).padStart(12, "0")}`;
const [root, note, outside, blockId, nested, created, bot, workspace] = Array.from({ length: 8 }, (_, i) => uuid(i));
const parent = page_id => ({ type: "page_id", page_id });
const text = content => [{ type: "text", text: { content }, plain_text: "DO NOT EXPAND", href: "https://example.invalid" }];
const stamp = { last_edited_time: "2026-02-01T10:00:00Z", in_trash: false };
const page = (id, title, parentId) => ({
  ...stamp, object: "page", id, parent: parentId ? parent(parentId) : { type: "workspace", workspace: true },
  properties: { title: { type: "title", title: text(title) } },
});
const block = (id, location, type, data, has_children = false) => ({
  ...stamp, object: "block", id, parent: location, type, [type]: data, has_children,
});
const list = (results, next_cursor = null) => ({ object: "list", results, next_cursor, has_more: next_cursor !== null });
const deny = status => Response.json({ message: "SENSITIVE" }, { status });
const noOp = () => {};

function fixture() {
  const pages = new Map([[root, page(root, "Root")], [note, page(note, "Note", root)], [outside, page(outside, "PRIVATE")]]);
  const blocks = new Map([[root, [block(note, parent(root), "child_page", { title: "Note" }, true)]],
    [note, [block(blockId, parent(note), "toggle", { rich_text: text("One") }, true)]],
    [blockId, [block(nested, { type: "block_id", block_id: blockId }, "paragraph", { rich_text: text("Two") })]]]);
  const calls = [];
  const state = { expire: false, refreshes: 0, hook: undefined };
  const api = createNotionUpstream(config, "notion-secret", origin, async (url, options) => {
    const { pathname, searchParams } = new URL(url);
    const path = pathname.slice(3);
    const request = { ...options, url, path, searchParams, body: options.body && JSON.parse(options.body) };
    calls.push(request);
    const override = await state.hook?.(request);
    if (override) return override;
    if (path === "/oauth/token") {
      const refresh = request.body.grant_type === "refresh_token";
      if (refresh) state.refreshes++;
      return Response.json({ token_type: "bearer", bot_id: bot, workspace_id: workspace,
        access_token: refresh ? "access-new" : "access-old", refresh_token: refresh ? "refresh-new" : "refresh-old" });
    }
    if (state.expire && options.headers.Authorization === "Bearer access-old") return deny(401);
    if (path === "/users/me") return Response.json({ object: "user", id: bot, type: "bot", bot: { workspace_id: workspace } });
    if (path === "/search") return Response.json(list([pages.get(root)], "next-1"));
    if (path === "/pages") {
      pages.set(created, page(created, request.body.properties.title.title[0].text.content, root));
      blocks.set(created, [block(uuid(10), parent(created), "paragraph", request.body.children[0].paragraph)]);
      return Response.json(pages.get(created));
    }
    const id = path.split("/")[2];
    if (path === `/pages/${id}` && pages.has(id)) return Response.json(pages.get(id));
    if (path === `/blocks/${id}/children`) return Response.json(list(blocks.get(id) ?? []));
    if (path === `/blocks/${id}`) return Response.json([...blocks.values()].flat().find(item => item.id === id));
    return deny(404);
  });
  const client = new KnowledgeNotion({ upstream: api, manage: noOp, read: noOp, write: noOp });
  async function connect(roots = [root]) {
    await client.completeAuthorization(client.beginAuthorization(), "one-time-code");
    if (roots.length) await client.selectRoots(roots);
  }
  return { api, state, pages, blocks, calls, client, connect, creates: () => calls.filter(call => call.path === "/pages") };
}

test("public OAuth confines secrets to the official host, verifies candidates and never follows a redirect", async () => {
  for (const changes of [{ pkce: true }, { authorizeUrl: "https://other.example/authorize" }, { redirectUri: "https://other.example/oauth/notion/callback" }]) {
    assert.throws(() => createNotionUpstream({ ...config, ...changes }, "notion-secret", origin), /Invalid Notion/);
  }
  const f = fixture();
  await f.connect([]);
  assert.deepEqual(await f.client.candidates(), { items: [{ id: root, title: "Root" }], nextCursor: "next-1" });
  assert.deepEqual(f.calls[0].body, { code: "one-time-code", grant_type: "authorization_code", redirect_uri: config.redirectUri });
  assert.equal(f.calls[0].headers.Authorization, `Basic ${Buffer.from(`${config.clientId}:notion-secret`).toString("base64")}`);
  assert.deepEqual(f.calls.find(call => call.path === "/search").body.filter, { property: "object", value: "page" });
  for (const call of f.calls) {
    assert.match(call.url, /^https:\/\/api.notion.com\/v1\//);
    assert.equal(call.redirect, "error");
    assert.equal(call.headers["Notion-Version"], "2026-03-11");
    if (call.path !== "/oauth/token") assert.equal(call.headers.Authorization, "Bearer access-old");
  }
  f.pages.get(root).in_trash = true;
  assert.deepEqual((await f.client.candidates()).items, []);
  await assert.rejects(f.client.selectRoots([root]), /denied/);
  await assert.rejects(f.client.selectRoots(["../users/me"]), /denied/);
  f.state.hook = () => new Response("SENSITIVE invalid json");
  await assert.rejects(f.client.candidates(), { message: "notion/unavailable" });
  f.state.hook = () => new Response("x".repeat(2 * 1024 * 1024 + 1));
  await assert.rejects(f.client.candidates(), { message: "notion/unavailable" });
});

test("real page and block shapes: subtree titles, nested parents, pagination, no unrestricted title search", async () => {
  const f = fixture();
  await f.connect();
  f.pages.get(note).parent = { type: "block_id", block_id: uuid(11) };
  f.blocks.set(root, [block(uuid(11), parent(root), "toggle", { rich_text: text("Toggle") }, true)]);
  f.blocks.set(uuid(11), [block(note, f.pages.get(note).parent, "child_page", { title: "Note" }, true)]);
  f.state.hook = req => {
    if (req.path === `/blocks/${note}/children` && !req.searchParams.has("start_cursor")) return Response.json(list([], "foo/bar+"));
  };
  assert.deepEqual(await f.client.browse(), { items: [{ id: root, title: "Root" }, { id: note, title: "Note" }] });
  assert.deepEqual(await f.client.search("note"), [{ id: note, title: "Note" }]);
  assert.deepEqual(await f.client.readPage(note), { id: note, title: "Note", text: "One\nTwo" });
  assert.ok(f.calls.some(req => req.searchParams.get("start_cursor") === "foo/bar+"));
  assert.equal(f.calls.some(req => req.path === "/search" || req.path.includes(outside)), false);
  f.pages.get(note).parent = parent(outside);
  await assert.rejects(f.client.browse(), /denied/);
  await assert.rejects(f.client.readPage(note), /denied/);
});

test("browse resumes from an authorized page only and fails if its cursor disappeared", async () => {
  const f = fixture();
  await f.connect();
  for (let i = 0; i < 20; i++) {
    const id = uuid(100 + i);
    f.pages.set(id, page(id, "Note", root));
    f.blocks.get(root).push(block(id, parent(root), "child_page", { title: "Note" }));
  }
  const first = await f.client.browse();
  assert.equal(first.items.length, 20);
  assert.ok(first.nextCursor);
  const last = await f.client.browse(first.nextCursor);
  assert.deepEqual(last.items.map(item => item.id), [uuid(118), uuid(119)]);
  assert.equal(last.nextCursor, undefined);
  await assert.rejects(f.client.browse(outside), /conflict/);
});

test("reject unsafe blocks and inconsistent or incomplete child listings without returning data", async () => {
  const f = fixture();
  await f.connect();
  for (const type of ["synced_block", "child_database", "link_to_page", "file", "image", "unsupported", "paragraph"]) {
    f.blocks.set(note, [block(blockId, parent(note), type, { rich_text: [{ type: "mention", plain_text: "PRIVATE" }] }, true)]);
    await assert.rejects(f.client.readPage(note), { message: "notion/unsupported" });
  }
  f.blocks.set(note, [block(blockId, parent(outside), "paragraph", { rich_text: text("PRIVATE") })]);
  await assert.rejects(f.client.readPage(note), { message: "notion/denied" });
  let n = 0;
  f.state.hook = req => req.path === `/blocks/${note}/children` ? Response.json(list([
    block(blockId, parent(note), "paragraph", { rich_text: text(String(n++)) }),
  ])) : undefined;
  await assert.rejects(f.client.readPage(note), /conflict/);
  f.state.hook = req => req.path.endsWith("/children") ? Response.json({ ...list([]), has_more: true }) : undefined;
  await assert.rejects(f.client.readPage(note), /unavailable/);
  f.state.hook = () => deny(429);
  await assert.rejects(f.client.readPage(note), { message: "notion/rate-limited" });
});

test("explicit root and approval only, recheck changed root and exact Unicode content of the new child", async () => {
  const f = fixture();
  await f.connect();
  await assert.rejects(f.client.previewTemplate(note, "Title", "Body"), /select-target/);
  const cancel = await f.client.previewTemplate(root, "Title", "Body");
  f.client.cancelTemplate(cancel.previewId);
  await assert.rejects(f.client.confirmTemplate(cancel.previewId), /preview/);
  const changed = await f.client.previewTemplate(root, "Title", "Body");
  f.pages.get(root).last_edited_time = "2026-02-01T11:00:00Z";
  await assert.rejects(f.client.confirmTemplate(changed.previewId), /conflict/);
  const body = "a".repeat(1999) + "🐋\n" + "汉字".repeat(1100);
  const draft = await f.client.previewTemplate(root, "Title", body);
  assert.equal(f.creates().length, 0);
  assert.deepEqual(await f.client.confirmTemplate(draft.previewId), { id: created, title: "Title" });
  await assert.rejects(f.client.confirmTemplate(draft.previewId), /preview/);
  assert.equal(f.creates().length, 1);
  const request = f.creates()[0];
  assert.equal(request.method, "POST");
  assert.deepEqual(request.body.parent, parent(root));
  const parts = request.body.children[0].paragraph.rich_text;
  assert.ok(parts.every(part => part.text.content.length <= 2000 && !/\p{Cs}/u.test(part.text.content)));
  assert.equal(parts.map(part => part.text.content).join(""), body);
});

test("a failed create or unverifiable receipt is consumed once and never retried, even on 401", async () => {
  for (const status of [401, 503, "wrong-parent", "lost"]) {
    const f = fixture();
    await f.connect();
    const draft = await f.client.previewTemplate(root, "Title", "Body");
    f.state.hook = req => {
      if (req.path !== "/pages") return;
      if (status === "wrong-parent") return Response.json(page(created, "Title", outside));
      if (status === "lost") throw new Error("SENSITIVE");
      return deny(status);
    };
    await assert.rejects(f.client.confirmTemplate(draft.previewId), { message: "notion/unknown" });
    await assert.rejects(f.client.confirmTemplate(draft.previewId), /preview|disconnected/);
    assert.equal(f.creates().length, 1);
    assert.equal(f.state.refreshes, 0);
  }
});

test("one refresh for concurrent reads, identity mismatch revokes and a disconnected request cannot rotate", async () => {
  const f = fixture();
  await f.connect();
  f.state.expire = true;
  await Promise.all([f.client.browse(), f.client.readPage(note)]);
  assert.equal(f.state.refreshes, 1);
  assert.deepEqual(f.calls.filter(r => r.path === "/oauth/token")[1].body, { grant_type: "refresh_token", refresh_token: "refresh-old" });
  f.state.hook = req => req.path === "/oauth/token" ? Response.json({ token_type: "bearer", bot_id: bot,
    workspace_id: outside, access_token: "wrong", refresh_token: "wrong-refresh" }) : deny(401);
  await assert.rejects(f.client.browse(), /denied/);
  assert.equal(f.client.ready, false);
  const other = fixture();
  const restore = { ...await other.api.exchange("test"), roots: [root] };
  let rotations = 0;
  const client = new KnowledgeNotion({ upstream: other.api, restore, manage: noOp, read: noOp, write: noOp,
    rotateToken: () => rotations++ });
  other.state.expire = true;
  other.state.hook = req => { if (req.path === "/oauth/token") client.disconnect(); };
  await assert.rejects(client.browse(), /disconnected/);
  assert.equal(rotations, 0);
});

test("dedicated service seals refreshed grants and preserves selected roots after a node restart", async t => {
  const f = fixture();
  const node = await serviceFixture(t, { obsidian: false, extra: { notionUpstream: f.api } });
  await node.apply();
  await node.connectNotion([root]);
  const stored = () => node.db.prepare("SELECT revision, sealed FROM knowledge_connections WHERE library_id = ?").get(IDS.notionLib);
  const before = stored();
  f.state.expire = true;
  const read = () => node.call("bot/knowledge/query", IDS.personal, { libraryId: IDS.notionLib, ref: note });
  const first = await read();
  assert.equal(first.items[0].content, "One\nTwo");
  const after = stored();
  assert.notEqual(before.sealed, after.sealed);
  assert.equal(before.revision, after.revision);
  assert.doesNotMatch(JSON.stringify([after, first, node.logs]), /access-old|access-new|refresh-old|refresh-new|notion-secret/);
  await node.restart();
  await node.apply();
  assert.deepEqual(await read(), first);
  assert.equal(f.state.refreshes, 1);
  f.state.hook = req => req.path === "/oauth/token" ? Response.json({ error: "invalid_grant" }, { status: 400 }) : deny(401);
  await assert.rejects(read(), { message: "knowledge/denied" });
  assert.equal(stored().sealed, null);
  assert.equal((await node.view()).library.state, "revoked");
});
