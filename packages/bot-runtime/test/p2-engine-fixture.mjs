import { DEFAULT_BOT_ACCOUNT_QUOTAS } from "@dsh-mobile/protocol";
import { BotSpaceRouter, MastraEngine, validateBotRuntimeConfig } from "../lib/index.js";
import { IDS, createActor, createPolicy, createTwoSpaceFixture } from "./p7-fixture.mjs";
import { closeEngineFixture } from "./engine-fixture-cleanup.mjs";

const NODE = "bn_0123456789abcdef0123456789abcdef";
const MODEL = "mock/p7-engine";
const usage = { inputTokens: 5, outputTokens: 5, totalTokens: 10 };

/** Scripted model: a queued plan of tool calls per turn, then a fixed reply. Records every request. */
export function scriptedModel() {
  const model = {
    calls: [],
    label: "",
    plan: [],
    specificationVersion: "v2", provider: "p7-test", modelId: MODEL, supportedUrls: {},
    async doGenerate() {
      return { content: [{ type: "text", text: "ok" }], finishReason: "stop", usage, warnings: [] };
    },
    async doStream(options) {
      const afterTool = options.prompt.at(-1)?.role === "tool";
      model.calls.push({ label: model.label, prompt: options.prompt, afterTool, maxOutputTokens: options.maxOutputTokens, definitions: structuredClone(options.tools), tools: options.tools?.map(tool => tool.name) ?? [] });
      const step = model.steps?.shift() ?? (afterTool ? [] : model.plan.splice(0));
      const planned = typeof step === 'function' ? step(options.tools, toolOutputs(options.prompt)) : step;
      const chunks = planned.length
        ? planned.map(([toolName, args], index) => ({
          type: "tool-call", toolCallId: `call_${model.calls.length}_${index}`, toolName, input: JSON.stringify(args), providerExecuted: false,
        }))
        : [{ type: "text-start", id: "r" }, { type: "text-delta", id: "r", delta: model.reply ?? "好的，已处理。" }, { type: "text-end", id: "r" }];
      return {
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: "stream-start", warnings: [] });
            for (const chunk of chunks) {
              if (chunk.type === "tool-call") model.onToolCall?.(chunk);
              controller.enqueue(chunk);
            }
            controller.enqueue({ type: "finish", finishReason: planned.length ? "tool-calls" : "stop", usage });
            controller.close();
          },
        }),
      };
    },
  };
  return model;
}

export function toolOutputs(prompt) {
  return prompt.filter(message => message.role === "tool").flatMap(message => message.content)
    .filter(part => part.type === "tool-result").map(part => part.output?.value ?? part.output);
}

export async function setup(t, { spaces = true, memory, p2, readToolTrial, engineOptions, turnOptions, scopeOptions, adapter = "chat", modelId = MODEL, accountId = IDS.accountId } = {}) {
  const f = createTwoSpaceFixture();
  // Policy and actors on the engine's node so the default schedule actor matches too.
  f.policyState.value = createPolicy({ nodeId: NODE });
  const config = validateBotRuntimeConfig({
    nodeId: NODE, platformId: IDS.platformId, platformOrigin: "https://platform.example.com", dataDir: f.dir,
    systemPrompt: "P7 test node", models: [{ id: modelId }],
    ...(readToolTrial !== undefined && { readToolTrial }),
    ...(adapter === null ? {} : { providers: { mock: { providerId: "mock", ...(adapter && { api: adapter }) } } }),
    memory: { autoExtract: true, hotWindowTokens: 256, hotMaxMessages: 8, ...memory },
  });
  const { ledger } = f;
  const now = Date.now();
  ledger.beginPersonalOperation({
    schemaVersion: 1, platformId: IDS.platformId, nodeId: NODE, botId: IDS.botId, ownerAccountId: accountId,
    operationId: "op_p7_engine", revision: 1, issuedAt: now, expiresAt: now + 60_000,
    change: { type: "upsert", displayName: "P7 Bot", avatar: null },
  }, "op_p7_engine");
  ledger.finishPersonalOperation({
    operationId: "op_p7_engine", botId: IDS.botId, revision: 1, status: "applied", error: null,
    descriptor: { botId: IDS.botId, displayName: "P7 Bot", description: "", avatar: null, status: "enabled",
      definitionRevision: 1, allowedModels: [], capabilityPacks: ["core"] },
  });
  ledger.setGrantStatus(IDS.botId, accountId, "enabled", 1);
  ledger.setPersonalSettingsProfile(IDS.botId, accountId, {
    expectedRevision: ledger.getPersonalSettingsProfile(IDS.botId, accountId).revision,
    memoryEnabled: true, inheritAccountMemory: true,
  });
  const actors = new Map([
    [f.personalThread.threadId, createActor(f.personalThread.threadId, { nodeId: NODE })],
    [f.devThread.threadId, createActor(f.devThread.threadId, { nodeId: NODE })],
  ]);
  const actorFor = threadId => {
    if (!actors.has(threadId)) actors.set(threadId, createActor(threadId, { nodeId: NODE }));
    return actors.get(threadId);
  };
  const model = scriptedModel();
  const engine = new MastraEngine({
    config, ledger, p2, ...engineOptions, modelResolver: () => model, schedulerTickIntervalMs: 50,
    ...(spaces ? { spaces: { router: f.router, actor: (_scope, threadId) => actorFor(threadId).current } } : {}),
  });
  t.after(() => closeEngineFixture(engine, ledger, f.dir));
  await engine.start();
  const scope = threadId => ({
    nodeId: NODE, botId: IDS.botId, accountId, threadId, botGrantEpoch: 1, personalDefinitionRevision: 1,
    allowedModels: [modelId], defaultModel: modelId, quotas: DEFAULT_BOT_ACCOUNT_QUOTAS, capabilityPacks: ["core"],
    permissions: { search: false, browser: false, schedules: true, connectors: false }, ...scopeOptions,
  });
  let seq = 0;
  async function turn(threadId, text, { label = threadId, plan = [], steps, onApproval, spaceTarget, groupContext, signal } = {}) {
    model.steps = steps?.slice();
    model.label = label;
    model.plan = plan;
    const start = model.calls.length;
    const turnId = `turn_p7_${++seq}`;
    const events = [];
    const confirmations = [];
    for await (const event of engine.sendTurnStream({
      scope: scope(threadId), ...(groupContext ? {} : { threadId }), turnId, requestId: `req_${turnId}`, text,
      signal: signal ?? new AbortController().signal, ...turnOptions,
      ...(spaceTarget ? { spaceTarget } : {}),
      ...(groupContext ? { groupContext, assertAccess: () => {} } : {}),
    })) {
      events.push(event);
      if (event.type === "confirm_request") {
        // Approve every card, so a refusal can only come from the space check behind it.
        const { confirmId, toolCallId, argsDigest } = event.confirmation;
        confirmations.push(event.confirmation);
        if (await onApproval?.(event, engine)) continue;
        await engine.respondConfirmation({ scope: scope(threadId), confirmId, turnId, toolCallId, argsDigest, decision: { approved: true } });
      }
    }
    return { events, terminal: events.at(-1), calls: model.calls.slice(start), confirmations };
  }
  const settle = async () => {
    for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setTimeout(resolve, 30));
  };
  return { f, engine, model, scope, turn, actorFor, settle };
}
