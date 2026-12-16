// P6+P7 over the real `/bot/v1` protocol with the node's own BotKnowledgeService: a read-only Obsidian
// library (local bare repository behind a trusted HTTPS name) bound to the dev space, an in-memory
// dedicated Notion upstream for the personal space. Synthetic identities, loopback and temp dirs only.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { promisify } from "node:util";
import { git, knowledgeGitFixture } from "./knowledge-git-fixture.mjs";
import { notionMock } from "./knowledge-notion-mock.mjs";
import { LIBS, MARK, SPACES, createSpaceTransportFixture, toolOutputs, visible } from "./p7-transport-fixture.mjs";

const run = promisify(execFile);
const NOTE_MARK = "ZQXWOBSNOTE7";
const REMOTE = "https://kb-dev.example.com/team/kb.git";

async function realKnowledgeFixture(t) {
  const repo = await knowledgeGitFixture(t, `# 发布手册\n${NOTE_MARK} 灰度步骤`);
  const commands = [];
  async function gitRunner({ args, cwd, env, signal }) {
    commands.push(args[0]);
    assert.ok(!["push", "commit"].includes(args[0]), `node replica ran git ${args[0]}`);
    const local = args.map(arg => (arg === REMOTE ? repo.bare : arg));
    try {
      const { stdout } = await run("git", local, { cwd, signal, encoding: "buffer", env: { ...env, GIT_ALLOW_PROTOCOL: "file" } });
      if (args[0] === "clone") await git(local.at(-1), "remote", "set-url", "origin", REMOTE);
      return { code: 0, stdout };
    } catch (error) {
      if (typeof error.code !== "number") throw error;
      return { code: error.code, stdout: error.stdout };
    }
  }
  const f = await createSpaceTransportFixture(t, {
    knowledge: "real",
    spacesConfig: ({ accountId, botId }) => ({
      enabled: true,
      knowledge: {
        enabled: true,
        notion: { clientId: "cetus-synthetic-client", redirectUri: "https://node.example.com/oauth/notion/callback" },
        obsidian: { libraries: [{ libraryId: LIBS.obsidian, remoteUrl: REMOTE, branch: "main", notesSubdir: "notes",
          accountIds: [accountId], botIds: [botId] }] },
      },
    }),
    runtimeOptions: {
      connectorEncryptionKey: randomBytes(32),
      knowledgeService: {
        notionUpstream: notionMock().api,
        gitRunner,
        network: { resolve: async () => [{ address: "93.184.215.14", family: 4 }] },
      },
    },
  });
  return { f, commands };
}

test("real knowledge service: the dev topic reads its Obsidian library, the personal topic never sees it, revoke denies", { timeout: 120_000 }, async t => {
  const { f, commands } = await realKnowledgeFixture(t);
  const { client, accepted } = await f.connect();
  assert.equal(accepted.context.knowledge, true);
  const personal = (await client.rpc("bot/thread/create", { title: "个人" })).value.thread.threadId;
  const dev = (await client.rpc("bot/thread/create", { title: "研发" })).value.thread.threadId;
  assert.equal((await f.turn(client, { threadId: personal, text: `个人 ${MARK.personal}`, spaceTarget: SPACES.personal })).terminal.status, "completed");
  assert.equal((await f.turn(client, { threadId: dev, text: `研发 ${MARK.dev}`, spaceTarget: SPACES.dev })).terminal.status, "completed");

  // Owner management over the wire: the dev library is listed and synced only through the dev space.
  const list = await client.rpc("bot/knowledge/list", { threadId: dev, spaceId: SPACES.dev });
  assert.equal(list.ok, true, JSON.stringify(list.error));
  assert.deepEqual(list.value.items.map(item => item.libraryId), [LIBS.obsidian]);
  const sync = await client.rpc("bot/knowledge/sync", { threadId: dev, spaceId: SPACES.dev, libraryId: LIBS.obsidian });
  assert.equal(sync.ok, true, JSON.stringify(sync.error));
  assert.equal(sync.value.status, "updated");
  const crossed = await client.rpc("bot/knowledge/query", { threadId: dev, spaceId: SPACES.personal, libraryId: LIBS.obsidian, query: NOTE_MARK });
  assert.equal(crossed.error?.code, "permission/denied");
  const personalList = await client.rpc("bot/knowledge/list", { threadId: dev, spaceId: SPACES.personal });
  assert.deepEqual(personalList.value.items.map(item => item.libraryId), [LIBS.notion]);

  // Routed turns: the dev model request receives the note through the knowledge tool; the personal one has no such tool or text.
  const d = await f.turn(client, { threadId: dev, text: "查发布手册" }, { plan: [["bot_knowledge_search", { query: NOTE_MARK }]] });
  assert.equal(d.terminal.status, "completed", JSON.stringify(d.terminal.error));
  const afterTool = d.calls.find(call => call.kind === "stream" && call.afterTool);
  assert.ok(JSON.stringify(toolOutputs([afterTool])).includes(NOTE_MARK));
  const p = await f.turn(client, { threadId: personal, text: "今天的计划" });
  assert.equal(p.terminal.status, "completed", JSON.stringify(p.terminal.error));
  assert.equal(p.calls.some(call => call.tools.includes("bot_knowledge_search")), false);
  assert.equal(visible(p.calls).includes(NOTE_MARK), false);
  assert.equal(visible(p.calls).includes(MARK.dev), false);
  // The unrouted main topic gets no knowledge tools either.
  const main = await f.turn(client, { text: "普通聊天" });
  assert.equal(main.calls.some(call => call.tools.some(name => name.startsWith("bot_knowledge_"))), false);

  // The node listener serves the Notion callback through the service (an unknown state is refused, never 404).
  const origin = new URL(f.url.replace(/^ws/, "http")).origin;
  const callback = await fetch(`${origin}/oauth/notion/callback?state=unknown&code=forged`);
  assert.notEqual(callback.status, 404);
  assert.ok(callback.status >= 400);
  assert.match(callback.headers.get("content-type") ?? "", /text\/html/);
  assert.equal(callback.headers.get("cache-control"), "no-store");

  // Revoke the dev space: management and model access fail closed.
  await f.resign(state => { state.dev = false; });
  const after = await client.rpc("bot/knowledge/query", { threadId: dev, spaceId: SPACES.dev, libraryId: LIBS.obsidian, query: NOTE_MARK });
  assert.equal(after.error?.code, "permission/denied");
  const again = await f.turn(client, { threadId: dev, text: "再查" });
  assert.equal(again.res.error?.code, "permission/denied");
  assert.equal(commands.includes("push"), false);
  assert.equal(commands.includes("commit"), false);
});
