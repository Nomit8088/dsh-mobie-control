import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { BOT_CAP_KNOWLEDGE_HUB } from "@dsh-mobile/protocol";
import { createSpaceTransportFixture, SPACE_CAPS, SPACES } from "./p7-transport-fixture.mjs";
import { notionMock } from "./knowledge-notion-mock.mjs";

test("private owner bootstraps without a space, then links one authorized root and writes once from its topic", { timeout: 120_000 }, async t => {
  const notion = notionMock();
  const f = await createSpaceTransportFixture(t, {
    knowledge: "real",
    spacesConfig: { enabled: true, knowledge: { enabled: true, notion: { clientId: "fixture", redirectUri: "https://nodes.example.com/oauth/notion/callback" } } },
    runtimeOptions: { connectorEncryptionKey: randomBytes(32), knowledgeService: { notionUpstream: notion.api } },
  });
  const caps = [...SPACE_CAPS, BOT_CAP_KNOWLEDGE_HUB];
  const { client: old, accepted: p6 } = await f.connect();
  assert.equal(p6.context.knowledgeHub, undefined);
  const threadId = (await old.rpc("bot/thread/create", { title: "研发" })).value.thread.threadId;
  assert.equal((await old.rpc("bot/knowledge/catalog", { threadId })).error?.code, "capability/unavailable");
  await f.resign(state => { state.withSpaces = false; });
  const { client, accepted } = await f.connect(caps);
  assert.equal(accepted.context.knowledgeHub, true);
  const send = async (method, args) => {
    const result = await client.rpc(`bot/knowledge/${method}`, { threadId, ...args });
    assert.equal(result.ok, true, `${method} ${JSON.stringify(result.error)}`);
    return result.value;
  };
  assert.deepEqual(await send("catalog"), { items: [], notionAvailable: true });
  const abandoned = await send("register", { provider: "notion", label: "临时" });
  assert.deepEqual(await send("forget", { libraryId: abandoned.item.libraryId, expectedRevision: 1 }), { removed: true });
  const { item } = await send("register", { provider: "notion", label: "个人笔记" });
  const libraryId = item.libraryId;
  const target = { libraryId, spaceId: SPACES.personal };
  assert.equal((await client.rpc("bot/knowledge/browse", { threadId, ...target })).error?.code, "permission/denied");
  await f.resign(state => { state.withSpaces = true; state.notionId = libraryId; state.personalRevision++; });
  assert.equal((await client.rpc("bot/knowledge/forget", { threadId, libraryId, expectedRevision: 1 })).error?.message, "knowledge/conflict");
  assert.deepEqual(await send("default", { defaultSpaceId: SPACES.personal }), { defaultSpaceId: SPACES.personal });
  const { authUrl } = await send("connection", { ...target, action: "connect" });
  const origin = new URL(f.url.replace(/^ws/, "http")).origin;
  const link = new URL(authUrl);
  const start = await fetch(origin + link.pathname + link.search, { redirect: "manual" });
  assert.equal(start.status, 302);
  const state = new URL(start.headers.get("location")).searchParams.get("state");
  const code = notion.issueCode("demo-confirm");
  const callback = await fetch(`${origin}/oauth/notion/callback?state=${state}&code=${code}`,
    { headers: { cookie: start.headers.get("set-cookie").split(";")[0] } });
  assert.equal(callback.status, 200);
  const { library } = await send("connection", { ...target, action: "view" });
  assert.equal(library.state, "awaiting_roots");
  await send("roots/select", { ...target, rootIds: ["root-a"], expectedRevision: library.revision });
  const browse = await send("browse", target);
  assert.deepEqual(browse.items.map(i => i.ref), ["root-a", "note-a"]);
  await send("settings", { ...target, mode: "bot", suggest: true, autoSync: false, expectedRevision: item.revision });
  const change = { ...target, threadId, ref: "root-a", title: "本次回顾", text: "小结\n原样保存" };
  assert.equal((await client.rpc("bot/knowledge/preview", change)).error?.code, "permission/denied");
  const bind = await f.turn(client, { threadId, spaceTarget: SPACES.personal, text: "记录总结" });
  assert.equal(bind.terminal?.status, "completed", JSON.stringify(bind.res));
  const preview = await send("preview", change);
  assert.equal(preview.text, change.text);
  const receipt = { ...target, previewId: preview.previewId };
  const confirm = { ...receipt, decision: "approve" };
  const result = await send("confirm", confirm);
  assert.equal(result.state, "written");
  assert.deepEqual(await send("receipt", receipt), result);
  assert.deepEqual(await send("confirm", confirm), result);
  assert.equal(notion.calls.create.length, 1);
  assert.equal((await send("query", { ...target, ref: result.pageId })).items[0].content, change.text);
  await f.resign(state => { state.personal = false; });
  assert.equal((await client.rpc("bot/knowledge/receipt", { threadId, ...receipt })).error?.code, "permission/denied");
});
