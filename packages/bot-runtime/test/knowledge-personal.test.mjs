import assert from "node:assert/strict";
import test from "node:test";
import { personalKnowledge } from "../lib/knowledge-personal.js";
import { fixture } from "./knowledge-scope-fixture.mjs";

test("restricted personal tools exclude MCP and cannot cross roots, sessions or revisions", async () => {
  const { current, session, binding } = fixture("notion");
  let writes = 0;
  const api = {
    async exchange() { return { token: "synthetic", expiresAt: Date.now() + 60000 }; },
    async revision() { return "r1"; },
    async inspect(token, id) {
      return { id, parentId: null, kind: "page", readable: true, writable: true, truncated: false, value: id };
    },
    async children() { return { ids: [], nextCursor: null, truncated: false }; },
    async create() { writes++; return { id: "unexpected" }; },
  };
  session.owner = false;
  assert.throws(() => personalKnowledge(current, "a", api), /scope\/denied/);
  session.owner = true;
  const { connection, tools } = personalKnowledge(current, "a", api);
  assert.deepEqual(tools(), {});
  await connection.completeAuthorization(connection.beginAuthorization(), "mock");
  assert.deepEqual(tools(), {});
  await connection.selectRoots(["r1"]);
  const first = tools();
  assert.deepEqual(Object.keys(first).sort(), ["knowledge_read", "knowledge_search"]);
  assert.equal((await first.knowledge_read("r1")).title, "r1");
  await connection.selectRoots(["r2"]);
  await assert.rejects(first.knowledge_read("r2"));
  const second = tools();
  const preview = await connection.previewTemplate("r2", "title", "body");
  binding.policyRevision++;
  assert.deepEqual(tools(), {});
  await assert.rejects(second.knowledge_search("r2"), /scope\/denied/);
  await assert.rejects(connection.confirmTemplate(preview.previewId), /scope\/denied/);
  assert.equal(writes, 0);
});
