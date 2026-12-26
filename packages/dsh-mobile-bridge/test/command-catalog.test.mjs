import test from "node:test";
import assert from "node:assert/strict";
import { CommandCatalogService } from "../src/command-catalog.ts";

function agent() {
  return { session: { id: "s1" }, status: "idle" };
}

function fixture(overrides = {}) {
  const calls = [];
  const commands = {
    list: () => [
      { name: "compact", description: "Compact the session", definitionId: "compact" },
      { name: "goal", description: "Set a goal", input: { hint: "objective" } },
      { name: "permission", description: "Change permission", definitionId: "@deepseek-ai/dsh-permission-presets" },
      { name: "export", description: "Export", input: { hint: "path", attachments: true } },
      { name: "Bad Name", description: "no" },
      { name: "plan", description: "SECRET\nplan", definitionId: "plan" },
    ],
    find: (_agent, name) => commands.list().find((item) => item.name === name),
    execute: async (target, line, attachments, signal) => {
      calls.push(["execute", target.status, line, attachments.length]);
      assert.ok(signal instanceof AbortSignal);
      if (line === "/goal boom") return { commandId: "c1", result: { kind: "error", text: "rejected" } };
      return { commandId: "c1", result: { kind: "success", text: "done" } };
    },
  };
  const skills = {
    list: async (options) => {
      calls.push(["skills", options.cwd, options.scope.status]);
      return [
        { name: "obsidian-sync", description: "Write notes", invocation: { userInvocable: true, modelInvocable: true }, path: "D:/secret/SKILL.md", content: "SECRET BODY" },
        { name: "goal", description: "Collides", invocation: { userInvocable: true, modelInvocable: false } },
        { name: "hidden-skill", description: "model only", invocation: { userInvocable: false, modelInvocable: true } },
        { name: "Not A Skill", description: "bad", invocation: { userInvocable: true, modelInvocable: true } },
      ];
    },
  };
  const services = {
    commands,
    skills,
    workingDirectory: { ensure: async () => "D:/work" },
    ...overrides,
  };
  const service = new CommandCatalogService(
    { get: (name) => services[name] },
    { resolveAgent: async (id) => id === "s1" ? { agent: agent() } : { error: { code: "session/not-found", message: "secret" } } },
  );
  return { service, calls, services };
}

test("command and skill catalogs stay separate and drop secrets", async () => {
  const { service, calls } = fixture();
  const commands = await service.listCommands({ sessionId: "s1" });
  assert.deepEqual(commands.commands.map((item) => item.name), ["compact", "goal", "export", "plan"]);
  assert.equal(commands.commands.find((item) => item.name === "goal").hint, "objective");
  assert.equal(commands.commands.find((item) => item.name === "export").attachments, true);
  assert.equal(commands.commands.find((item) => item.name === "plan").description, "SECRET plan");
  const skills = await service.listSkills({ sessionId: "s1" });
  assert.deepEqual(skills.skills.map((item) => item.name), ["obsidian-sync", "goal"]);
  assert.equal(skills.skills[1].commandConflict, true);
  assert.equal(skills.skills[1].modelInvocable, false);
  assert.equal(JSON.stringify(skills).includes("SECRET"), false);
  assert.equal(JSON.stringify(skills).includes("SKILL.md"), false);
  assert.equal(calls[0][1], "D:/work");
});

test("execute reconstructs a catalog line and refuses raw or hidden commands", async () => {
  const { service, calls } = fixture();
  const ok = await service.execute({ sessionId: "s1", requestId: "r_01234567", name: "compact" });
  assert.equal(ok.kind, "success");
  assert.deepEqual(calls.at(-1), ["execute", "idle", "/compact", 0]);
  const again = await service.execute({ sessionId: "s1", requestId: "r_01234567", name: "compact" });
  assert.equal(again.duplicate, true);
  assert.equal(calls.filter((call) => call[0] === "execute").length, 1);
  await assert.rejects(
    () => service.execute({ sessionId: "s1", requestId: "r_01234567", name: "goal", args: "other" }),
    (error) => error.code === "command/request-id-conflict",
  );
  const failed = await service.execute({ sessionId: "s1", requestId: "r_abcdef12", name: "goal", args: "boom" });
  assert.equal(failed.kind, "error");
  assert.equal(failed.text, "rejected");
  assert.deepEqual(calls.at(-1), ["execute", "idle", "/goal boom", 0]);
  for (const args of [
    { sessionId: "s1", requestId: "r_perm0001", name: "permission" },
    { sessionId: "s1", requestId: "r_line0001", name: "compact", args: "/other" },
    { sessionId: "s1", requestId: "r_file0001", name: "export", args: "out.md" },
    { sessionId: "s1", requestId: "r_raw00001", line: "/compact" },
  ]) {
    await assert.rejects(() => service.execute(args), (error) => typeof error.code === "string" && error.code.startsWith("command/"));
  }
  assert.equal(calls.filter((call) => call[0] === "execute").length, 2);
});

test("only compact gets the longer host cancellation deadline", async (t) => {
  const { service } = fixture();
  const timeout = t.mock.method(AbortSignal, "timeout", () => new AbortController().signal);
  await service.execute({ sessionId: "s1", requestId: "r_compact", name: "compact" });
  await service.execute({ sessionId: "s1", requestId: "r_context", name: "goal" });
  assert.deepEqual(timeout.mock.calls.map((call) => call.arguments[0]), [120_000, 15_000]);
});

test("a draft lists skills from a workspace directory and does not invent command conflicts", async () => {
  const calls = [];
  const service = new CommandCatalogService({
    get: (name) => name === "skills" ? {
      list: async (options) => {
        calls.push(options);
        return [
          { name: "obsidian-sync", description: "Write notes", invocation: { userInvocable: true, modelInvocable: true } },
          { name: "goal", description: "Collides", invocation: { userInvocable: true, modelInvocable: false } },
        ];
      },
    } : undefined,
  }, {});
  const skills = await service.listSkills({ cwd: "D:/work" });
  assert.equal(calls[0].cwd, "D:/work");
  assert.equal(calls[0].scope, undefined);
  assert.deepEqual(skills.skills.map((item) => item.name), ["obsidian-sync", "goal"]);
  assert.equal(skills.skills[1].commandConflict, undefined);
});

test("a draft acquires and disposes the default or selected agent preset scope when listing skills", async () => {
  const calls = [];
  const disposed = [];
  const presetScope = { kind: "preset-scope" };
  let failList = false;
  const service = new CommandCatalogService({
    get: (name) => {
      if (name === "agentPresets") {
        return {
          acquireScope: async (id) => {
            calls.push(["acquireScope", id]);
            if (id === "missing") throw new Error("not found");
            return {
              key: { ...presetScope, id: id ?? "default" },
              [Symbol.asyncDispose]: async () => { disposed.push(id ?? "default"); },
            };
          },
        };
      }
      if (name === "skills") {
        return {
          list: async (options) => {
            calls.push(["skills", options.cwd, options.scope?.id]);
            if (failList) throw new Error("boom");
            return [{ name: "cetus-project", description: "Manage project", invocation: { userInvocable: true, modelInvocable: true } }];
          },
        };
      }
      return undefined;
    },
  }, {});

  const defaultResult = await service.listSkills({ cwd: "D:/work" });
  assert.deepEqual(defaultResult.skills.map((item) => item.name), ["cetus-project"]);
  assert.deepEqual(calls.slice(0, 2), [["acquireScope", undefined], ["skills", "D:/work", "default"]]);
  assert.deepEqual(disposed, ["default"]);

  await service.listSkills({ cwd: "D:/work", preset: "custom" });
  assert.deepEqual(calls.slice(2, 4), [["acquireScope", "custom"], ["skills", "D:/work", "custom"]]);
  assert.deepEqual(disposed, ["default", "custom"]);

  await assert.rejects(() => service.listSkills({ cwd: "D:/work", preset: "missing" }), (error) => error.code === "agent-preset/not-found");

  failList = true;
  await assert.rejects(() => service.listSkills({ cwd: "D:/work", preset: "custom" }), (error) => error.code === "skill/unavailable");
  assert.deepEqual(disposed, ["default", "custom", "custom"]);
});

test("missing services and unknown sessions fail closed", async () => {
  const bare = new CommandCatalogService({ get() { throw new Error("missing"); } }, { resolveAgent: async () => ({ agent: agent() }) });
  assert.equal(bare.commandsAvailable, false);
  assert.equal(bare.skillsAvailable, false);
  await assert.rejects(() => bare.listCommands({ sessionId: "s1" }), (error) => error.code === "command/unavailable");
  await assert.rejects(() => bare.listSkills({ sessionId: "s1" }), (error) => error.code === "skill/unavailable");
  const { service } = fixture();
  await assert.rejects(() => service.listCommands({ sessionId: "missing" }), (error) => error.code === "session/not-found");
});
