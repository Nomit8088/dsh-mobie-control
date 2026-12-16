// P7 synthetic two-space fixture: one account, one Bot, a personal space and a development space.
// Every planted marker is unique so a hit proves the source and a miss in the other space is meaningful.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BotLedger, BotSpaceRouter } from "../lib/index.js";

export const MARK = Object.freeze({
  personalBody: "ZQXPBODY7",
  devBody: "ZQXDBODY7",
  personalTitle: "ZQXPTITLE7",
  devTitle: "ZQXDTITLE7",
  personalSummary: "ZQXPSUM7",
  devSummary: "ZQXDSUM7",
  personalMemory: "ZQXPMEM7",
  devMemory: "ZQXDMEM7",
  legacyMemory: "ZQXLEGMEM7",
  legacyBody: "ZQXLEGBODY7",
  // Two-character CJK words exercise the LIKE short-word fallback (FTS trigram cannot index them).
  personalShort: "哑铃",
  devShort: "灰度",
});

export const IDS = Object.freeze({
  platformId: "platform_p7",
  nodeId: "node_p7",
  accountId: "acc_p7owner",
  otherAccountId: "acc_p7other",
  botId: "bot_p7",
  personal: "space_p7_personal",
  dev: "space_p7_dev",
});

export function createPolicy(overrides = {}) {
  return {
    platformId: IDS.platformId,
    nodeId: IDS.nodeId,
    accountId: IDS.accountId,
    botId: IDS.botId,
    ownerAccountId: IDS.accountId,
    revision: 1,
    spaces: [
      { spaceId: IDS.personal, kind: "personal", revision: 1, enabled: true, egress: false },
      { spaceId: IDS.dev, kind: "technical", revision: 1, enabled: true, egress: true },
    ],
    bindings: [],
    ...overrides,
  };
}

/** Mutable live actor: tests change `state` to simulate logout, account switch or a topic switch. */
export function createActor(threadId, overrides = {}) {
  const state = {
    platformId: IDS.platformId, nodeId: IDS.nodeId, accountId: IDS.accountId, botId: IDS.botId,
    threadId, sessionId: "session_p7", private: true, capability: true, connectors: true, loggedIn: true, ...overrides,
  };
  const current = () => {
    if (!state.loggedIn) return undefined;
    const { loggedIn: _ignored, ...actor } = state;
    return actor;
  };
  return { state, current };
}

export function createTwoSpaceFixture() {
  const dir = mkdtempSync(join(tmpdir(), "p7-fixture-"));
  const ledger = new BotLedger(join(dir, "ledger.sqlite"));
  const policy = createPolicy();
  const policyState = { value: policy };
  const router = new BotSpaceRouter({ store: ledger.spaces, threads: ledger.threads, policy: () => policyState.value });
  const { botId, accountId } = IDS;
  const personalThread = ledger.threads.createThread(botId, accountId, `个人 ${MARK.personalTitle}`);
  const devThread = ledger.threads.createThread(botId, accountId, `研发 ${MARK.devTitle}`);
  const personalActor = createActor(personalThread.threadId);
  const devActor = createActor(devThread.threadId);
  router.bindThread(personalActor.current, IDS.personal);
  router.bindThread(devActor.current, IDS.dev);
  return {
    dir,
    ledger,
    router,
    policyState,
    personalThread,
    devThread,
    personalActor,
    devActor,
    view: (spaceId, includeGlobal = true) => ({ accountId, botId, spaceId, includeGlobal }),
    close() {
      ledger.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
