import { randomUUID } from "node:crypto";
import {
  BotError, isCompleteBrowserPreview, type BotComputerSettings, type BotPrivateReview,
  type BotPrivateTrustArgs, type BotPrivateTrustResult, type BotReviewStage, type BotReviewTrust, type BotTurnUsage,
  type MacBrowserAction, type MacBrowserEvidence,
} from "@dsh-mobile/protocol";
import { reviewBrowserAction, reviewCandidate, type BrowserReviewOptions } from "../auto-review/index.ts";
import type { BrowserApprovalDetails } from "../capabilities/mac-browser.ts";
import type { ComputerBridgeServer } from "../computer-bridge.ts";
import type { BotLedger } from "../ledger.ts";
import type { BotActorScope } from "../types.ts";

type Options = Pick<BrowserReviewOptions, "normalizeUsage" | "modelCatalog" | "effectiveModel" | "resolveModel" | "userIntent" | "signal"> & {
  stage: BotReviewStage; settings: BotComputerSettings; scope: BotActorScope; turnId: string;
  ledger: BotLedger; bridge: ComputerBridgeServer; now: () => number;
  assertAccess: (model?: string) => void;
};
type Details = NonNullable<ReturnType<BrowserApprovalDetails>>;

function target({ field, value, action }: MacBrowserEvidence) {
  if (field === "page") return "点击翻页（同一项目议题列表的任意页）";
  const label = { state: "议题状态", scope: "查询范围", sort: "排序" }[field];
  return `${action === "click" ? "点击" : "选择"} · ${label} = ${value}`;
}

/** One original turn, one live daemon connection. No authority is reconstructed from card history. */
export class BrowserReviewTurn {
  readonly #generation: number;
  readonly #hostId?: string;
  readonly #seen = new Set<string>();
  readonly #stop = new AbortController();
  #page?: Pick<MacBrowserEvidence, "origin" | "projectHash" | "tabId">;
  #lastConfirmation?: string;
  #offer?: { trust: BotReviewTrust; action: MacBrowserEvidence["action"]; field: MacBrowserEvidence["field"]; value: string };

  constructor(private readonly options: Options) {
    const { bridge } = options;
    this.#generation = bridge.browserGeneration;
    if (bridge.daemonId && /^[A-Za-z0-9._:-]{1,128}$/.test(bridge.daemonId)) this.#hostId = bridge.daemonId;
  }

  invalidate() {
    this.#offer = undefined;
    this.#stop.abort();
  }

  beforeAction(input: MacBrowserAction) {
    if (this.#page && ((input.tabId && input.tabId !== this.#page.tabId)
      || ["open", "new_tab", "switch_tab", "close_tab", "back", "forward", "reload"].includes(input.action))) this.invalidate();
  }

  private current(model?: string) {
    const { ledger, scope, settings, bridge, signal, assertAccess } = this.options;
    const { botId, accountId } = scope;
    if (!this.#hostId || signal.aborted || this.#stop.signal.aborted || !bridge.browserReady
      || this.#hostId !== bridge.daemonId || this.#generation !== bridge.browserGeneration
      || (bridge.controlMode !== "idle" && bridge.controlMode !== "bot_active")) return false;
    try {
      assertAccess(model);
      const grant = ledger.getGrantStatus(botId, accountId);
      const live = ledger.getBotComputerSettings(botId, accountId);
      return live.enabled && settings.revision === live.revision && grant?.status === "enabled" && grant.grantEpoch === scope.botGrantEpoch;
    } catch { return false; }
  }

  trust(args: BotPrivateTrustArgs): BotPrivateTrustResult {
    const { turnId, stage, ledger, scope, now } = this.options;
    const result: BotPrivateTrustResult = { schemaVersion: 1, turnId };
    const offer = this.#offer;
    const card = offer && this.#lastConfirmation && ledger.privateRecords.card(scope, this.#lastConfirmation);
    if (!offer || !card || stage !== "enforce" || !this.current() || offer.trust.expiresAt <= now()
      || (card.decision === "pending" && card.expiresAt <= now())
      || (card.decision !== "pending" && (!offer.trust.active || card.decision !== "approved"
        || !["waiting", "running", "succeeded"].includes(card.execution)))) {
      if (offer?.trust.active) this.invalidate();
      else this.#offer = undefined;
      if (args.action === "get") return result;
      throw new BotError("private/stale");
    }
    if (args.action !== "get") {
      if (args.scopeId !== offer.trust.scopeId) throw new BotError("private/stale");
      if (args.action === "grant" && (card.decision !== "pending" || offer.trust.active)) throw new BotError("private/stale");
      if (args.action === "revoke") this.invalidate();
      const { nodeId, botId, accountId } = scope;
      ledger.appendAudit({ event: "capability.computer.browser_trust", nodeId, botId, accountId,
        subject: card.confirmId, outcome: args.action, at: now() });
      ledger.privateRecords.trustChanged(turnId, now());
      if (args.action === "grant") offer.trust = { ...offer.trust, active: true };
    }
    return this.#offer ? { ...result, trust: this.#offer.trust } : result;
  }

  async evaluate(details: Details, confirmId: string, forceManual: boolean): Promise<{
    review: BotPrivateReview; usage?: BotTurnUsage;
  }> {
    const { stage, settings, ledger, scope, userIntent, signal, now, modelCatalog, effectiveModel, resolveModel, normalizeUsage } = this.options;
    const { pending, preview } = details;
    const { input: action, evidence } = pending;
    const preference = settings.autoReview;
    const hostId = this.#hostId;
    const base: BotPrivateReview = { stage, source: "human", reason: "manual", mode: preference?.mode ?? "manual",
      ...(hostId && { hostId }), ...(evidence && { targetHash: evidence.targetHash }) };
    const manual = (reason: BotPrivateReview["reason"]) => {
      this.invalidate();
      return { review: { ...base, reason } };
    };
    if (!hostId || !this.current() || pending.generation !== this.#generation) return manual("revoked");
    if (this.#lastConfirmation && ledger.privateRecords.card(scope, this.#lastConfirmation)?.execution !== "succeeded") return manual("stale");
    if (!evidence) return manual("insufficient_evidence");
    const { origin, project, projectHash, tabId, kind, targetHash, token, expiresAt } = evidence;
    if (forceManual || !isCompleteBrowserPreview(preview) || `https://${pending.host}` !== origin) return manual("ineligible");
    if (this.#seen.has(token) || expiresAt <= now() || expiresAt > now() + 300_000) return manual("stale");
    this.#seen.add(token);
    const candidate = reviewCandidate(userIntent, evidence, action);
    if (typeof candidate === "string") return manual(candidate);
    const page = this.#page ??= { origin, projectHash, tabId };
    if (origin !== page.origin || projectHash !== page.projectHash || tabId !== page.tabId) return manual("out_of_scope");
    const binding = { hostId, origin, project, projectHash, tabId, kind, targetHash };
    const prior = this.#offer;
    this.#lastConfirmation = confirmId;
    if (prior?.trust.active) {
      // The daemon revalidates each exact targetHash. Only page numbers may vary inside a pagination grant.
      const { trust, field, value } = prior;
      if (prior.action !== evidence.action || field !== evidence.field || (field !== "page" && value !== evidence.value)
        || trust.kind !== kind || trust.expiresAt <= now()) return manual("out_of_scope");
      pending.autoCheck = () => this.#offer === prior && this.#lastConfirmation === confirmId && trust.expiresAt > now() && this.current();
      return { review: { ...binding, stage, mode: "trust", source: "trust", reason: "low_risk", scopeId: trust.scopeId } };
    }
    if (preference?.mode !== "smart") {
      if (stage !== "enforce") return { review: { ...base, ...binding } };
      const scopeId = randomUUID();
      this.#offer = { action: evidence.action, field: evidence.field, value: evidence.value,
        trust: { ...binding, scopeId, target: target(evidence), active: false, expiresAt } };
      return { review: { ...base, ...binding, scopeId } };
    }
    const result = await reviewBrowserAction({ action, evidence, preference, userIntent, modelCatalog, effectiveModel,
      allowedModels: scope.allowedModels, shadow: stage !== "enforce", forceManual,
      normalizeUsage, resolveModel, signal: AbortSignal.any([signal, this.#stop.signal]),
      assertAccess: id => { if (!this.current(id)) throw new BotError("permission/denied"); } });
    const { reviewModelId, suggestion, elapsedMs, usage } = result;
    const reason = !this.current(reviewModelId) ? "revoked" : expiresAt <= now() ? "stale" : result.reason;
    const allow = stage === "enforce" && reason === "low_risk" && !!reviewModelId && result.decision === "allow";
    if (allow) pending.autoCheck = () => this.#lastConfirmation === confirmId && expiresAt > now() && this.current(reviewModelId);
    return { review: { ...base, ...binding, reason, suggestion, elapsedMs, source: allow ? "ai" : "human",
      ...(reviewModelId && { reviewModelId }) }, usage };
  }
}
