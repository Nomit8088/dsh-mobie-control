import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parseBotManagedSkillListResponse } from "@dsh-mobile/protocol";
import { BotLedger, BotManagedSkills, BotSkillManager, projectBotSkill } from "../lib/index.js";

const id = n => `skill_${String(n).padStart(32, "0")}`;
const space = { accountId: "acc_A", botId: "bot_A", spaceId: `space_${"1".repeat(32)}`, resources: ["notes.read"] };
const target = { targetKind: "node", targetId: "node-A", accountId: space.accountId, botId: space.botId, spaceId: space.spaceId };
const files = ["SKILL.md", "manifest.yaml"].map(path => ({ path, digest: "a".repeat(64), bytes: 10 }));
function fixture(n, slug, patch = {}) {
  return {
    delivery: { target, skillId: id(n), grantEpoch: 1, policyRevision: 2 },
    ownerKind: "shared", directory: "/private/never-expose", body: `Instructions ${n} {{VAULT_ROOT}}`,
    manifest: { schema: 1, slug, name: slug, description: "Safe", modelInvocable: true, version: "v1", platforms: ["linux", "darwin", "windows"],
      executors: ["bot"], requiredConnectors: [], resources: [], requiresSkills: [], files, ...patch },
  };
}

function setup(t, items) {
  const dir = mkdtempSync(join(tmpdir(), "managed-bot-"));
  const live = { session: true, allowed: true, epoch: 1, connector: true };
  const admission = {
    nodeId: target.targetId,
    managedSkillSpace: (account, bot) => account === space.accountId && bot === space.botId ? space : undefined,
    checkAccountBotAccess: () => ({ allowed: live.allowed, policy: { policyRevision: 2, grants: [{ ...space, status: "enabled", grantEpoch: live.epoch }] } }),
  };
  const ctx = { accountId: space.accountId, botId: space.botId, managedSkillSpaceId: space.spaceId, permissions: { connectors: true },
    managedAccess: () => live.session, managedConnector: () => live.connector, isConnectorAuthorized: () => live.connector };
  let ledger;
  function open() {
    ledger?.close();
    ledger = new BotLedger(join(dir, "ledger.sqlite"));
    const managed = new BotManagedSkills(admission, ledger.skills, () => items);
    const skills = new BotSkillManager({ store: ledger.skills, managed });
    return { skills, managed, ledger };
  }
  t.after(() => { ledger.close(); rmSync(dir, { recursive: true, force: true }); });
  return { ...open(), open, ctx, live };
}

test("managed projection accepts only the signed declarative entry and rejects unsafe content", () => {
  const item = fixture(1, "safe");
  assert.equal(projectBotSkill(item), item.body);
  for (const body of ["See /Users/test/key", "C:\\secret", "<script>alert(1)</script>", "```bash\n#!/bin/sh\n```", "---\nrequiredConnectors: [gitlab]\n---\nMore", "---\nslug: other\n---\nMore"]) {
    assert.throws(() => projectBotSkill({ ...item, body }));
  }
  for (const patch of [{ modelInvocable: false }, { executors: ["dsh"] }, { files: [...files, { path: "scripts/run.sh" }] }]) {
    assert.throws(() => projectBotSkill(fixture(1, "safe", patch)));
  }
});

test("management and direct reads share scope, live dependencies, resource and connector checks", t => {
  const dep = fixture(2, "dep", { requiredConnectors: ["gitlab"], resources: ["notes.read"] });
  const items = [fixture(1, "root", { requiresSkills: [id(2)] }), dep, fixture(3, "blocked", { resources: ["notes.write"] }),
    fixture(4, "user-only", { modelInvocable: false }), fixture(5, "cycle", { requiresSkills: [id(5)] })];
  const { ctx, skills, managed, live } = setup(t, items);
  const catalog = () => skills.getPromptCatalog(ctx, []).map(s => s.slug);
  const read = key => skills.readForTool(ctx, [], key);
  const deny = () => {
    assert.deepEqual(catalog(), []);
    for (const key of ["root", id(1), "dep", id(2), "blocked", "user-only", "cycle"]) assert.throws(() => read(key));
  };
  assert.deepEqual(catalog(), ["root", "dep"]);
  assert.equal(read(id(1)).content, "Instructions 1 vault:/");
  const list = managed.list(ctx);
  assert.ok(parseBotManagedSkillListResponse({ skills: list }));
  assert.deepEqual(list[0].requiredConnectors, ["gitlab"]);
  assert.equal(list.find(s => s.slug === "blocked").unavailableReason, "resource");
  assert.equal(list.find(s => s.slug === "cycle").unavailableReason, "dependency");
  assert.ok(!JSON.stringify(list).match(/private|Instructions|user-only/));
  live.connector = false;
  deny();
  live.connector = true;
  for (const key of ["spaceId", "accountId", "botId", "targetId"]) {
    dep.delivery.target = { ...target, [key]: "other" };
    deny();
  }
  dep.delivery.target = target;
  live.epoch++;
  deny();
  live.epoch--;
  live.allowed = false;
  deny();
  live.session = false;
  assert.throws(() => read(id(1)));
  assert.throws(() => managed.list(ctx));
  assert.throws(() => managed.list({ ...ctx, managedSkillSpaceId: "other" }));
});

test("stable choice survives restart and disabled entries cannot fall back to a same-slug skill", t => {
  const items = [fixture(1, "same"), { ...fixture(2, "same"), ownerKind: "personal" }, fixture(3, "dependent", { requiresSkills: [id(1)] })];
  const { ctx, skills, managed, open } = setup(t, items);
  skills.upsertPrivateSkill(ctx, [], { slug: "same", content: "Legacy" });
  const old = { ...ctx, managedSkillSpaceId: undefined };
  assert.equal(skills.readForTool(old, [], "same").content, "Legacy");
  assert.match(skills.readForTool(ctx, [], "same").content, /Instructions 2/);
  assert.throws(() => skills.readForTool(ctx, [], id(1)));
  const change = { spaceId: space.spaceId, skillId: id(1), enabled: true, expectedRevision: 0 };
  assert.throws(() => managed.set(ctx, { ...change, spaceId: "other" }));
  assert.equal(managed.set(ctx, change).revision, 1);
  assert.throws(() => managed.set(ctx, change), { code: "skill/conflict" });
  assert.match(skills.readForTool(ctx, [], "same").content, /Instructions 1/);
  assert.ok(skills.readForTool(ctx, [], "dependent"));
  managed.set(ctx, { ...change, expectedRevision: 1, enabled: false });
  const reopened = open();
  assert.deepEqual(reopened.skills.getPromptCatalog(ctx, []), []);
  for (const key of ["same", id(1), id(2), "dependent"]) assert.throws(() => reopened.skills.readForTool(ctx, [], key));
  assert.equal(reopened.skills.getSkill(old, [], "same").content, "Legacy");
  assert.equal(reopened.managed.list(ctx)[0].revision, 2);
  reopened.ledger.purgeUserRecords(ctx.botId, ctx.accountId);
  assert.equal(reopened.managed.list(ctx)[0].revision, 0);
});
