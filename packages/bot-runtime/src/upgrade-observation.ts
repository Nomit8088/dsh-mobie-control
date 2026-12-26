import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import {
  BOT_CAP_BROWSER, BOT_CAP_COMPUTER, BOT_CAP_CORE, BOT_CAP_DSH_DISPATCH, BOT_CAP_GOOGLE_CONNECTION,
  BOT_CAP_MULTI_USER_GROUPS, BOT_CAP_SCHEDULES, BOT_CAP_SEARCH, BOT_CAP_SPACES, BOT_PROTOCOL_VERSION,
  CAP_UPGRADE_OBSERVATION, UPGRADE_CAPABILITIES, type BotNodeCapabilitiesReport, type UpgradeBusyReason, type UpgradeObservation,
} from "@dsh-mobile/protocol";
import type { RunningBotRuntime } from "./index.ts";
import { hasObsidianGitWorker } from "./obsidian-git.ts";

/** Fingerprint the running JS build, never a configured image tag or a desired release digest. */
export function buildReference(directory: string): string | null {
  try {
    const files: string[] = [];
    for (const entry of readdirSync(directory, { recursive: true, withFileTypes: true })) {
      if (entry.isSymbolicLink()) return null;
      if (entry.isFile() && entry.name.endsWith(".js")) {
        files.push(relative(directory, join(entry.parentPath, entry.name)).split(sep).join("/"));
      }
    }
    if (!files.includes("index.js") || !files.includes("upgrade-observation.js")) return null;
    const hash = createHash("sha256");
    for (const name of files.sort()) {
      const bytes = readFileSync(join(directory, name));
      hash.update(`${name}\0${bytes.length}\0`).update(bytes);
    }
    return `sha256:${hash.digest("hex")}`;
  } catch { return null; }
}

type Runtime = Pick<RunningBotRuntime, "engine" | "server" | "ledger" | "browser" | "computerBridge">;

export function createUpgradeObserver(runtime: Runtime, caps: BotNodeCapabilitiesReport, control?: {
  backgroundBusy(): boolean;
  checkKnowledgeSchema(): void;
}) {
  const actualReference = import.meta.filename.endsWith(".js") ? buildReference(import.meta.dirname) : null;
  const capabilities = [BOT_CAP_CORE, ...(caps.schedules ? [BOT_CAP_SCHEDULES] : []),
    ...(caps.webSearch || caps.webRead ? [BOT_CAP_SEARCH] : []), ...(caps.browser ? [BOT_CAP_BROWSER] : []),
    ...(caps.computer ? [BOT_CAP_COMPUTER] : []), ...(caps.dshDispatch ? [BOT_CAP_DSH_DISPATCH] : []),
    ...(caps.googleConnector ? [BOT_CAP_GOOGLE_CONNECTION] : []), ...(caps.spaces ? [BOT_CAP_SPACES] : []),
    ...(caps.multiUserGroups ? [BOT_CAP_MULTI_USER_GROUPS] : [])];
  return (): UpgradeObservation => {
    const { engine, server, ledger, browser, computerBridge } = runtime;
    const busyReasons: UpgradeBusyReason[] = [];
    let health: UpgradeObservation["health"] = engine.started && server.listening ? "healthy" : "unhealthy";
    let uncertain = false;
    let databaseVersion: number | null = null;
    try {
      if (engine.hasActiveTurn || server.hasActiveChat) busyReasons.push("chat");
      if (engine.hasActiveSchedule) busyReasons.push("schedule");
      if (hasObsidianGitWorker()) busyReasons.push("obsidian-git");
      if (browser?.activeContextCount) busyReasons.push("browser");
      if (computerBridge?.hasComputerActivity) busyReasons.push("computer");
      const work = ledger.upgradeActivity();
      if (work.task || server.hasActiveWork || control?.backgroundBusy()) busyReasons.push("task");
      if (work.plan) busyReasons.push("plan");
      uncertain = work.uncertain;
      if (control && health === "healthy") {
        // Generation 1 is the common readable storage contract, not a per-file SQLite user_version.
        ledger.checkUpgradeSchema();
        engine.checkUpgradeSchema();
        control.checkKnowledgeSchema();
        databaseVersion = 1;
      }
    } catch {
      uncertain = true;
      if (health === "healthy") health = "degraded";
    }
    return { capability: CAP_UPGRADE_OBSERVATION, actualReference, health,
      busy: busyReasons.length ? true : uncertain ? null : false, busyReasons,
      upgradeCapabilities: databaseVersion && actualReference ? UPGRADE_CAPABILITIES["bot-runtime"] : [],
      protocol: BOT_PROTOCOL_VERSION, capabilities, databaseVersion };
  };
}
