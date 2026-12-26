import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { BotError, isCompleteBrowserPreview, } from "@dsh-mobile/protocol";
import { reviewBrowserAction, reviewCandidate } from "../auto-review/index.js";
function target({ field, value, action }) {
    if (field === "page")
        return "点击翻页（同一项目议题列表的任意页）";
    const label = { state: "议题状态", scope: "查询范围", sort: "排序" }[field];
    return `${action === "click" ? "点击" : "选择"} · ${label} = ${value}`;
}
/** One original turn, one live daemon connection. No authority is reconstructed from card history. */
export class BrowserReviewTurn {
    options;
    #generation;
    #hostId;
    #seen = new Set();
    #stop = new AbortController();
    #page;
    #lastConfirmation;
    #offer;
    constructor(options) {
        this.options = options;
        const { bridge } = options;
        this.#generation = bridge.browserGeneration;
        if (bridge.daemonId && /^[A-Za-z0-9._:-]{1,128}$/.test(bridge.daemonId))
            this.#hostId = bridge.daemonId;
    }
    invalidate() {
        this.#offer = undefined;
        this.#stop.abort();
    }
    beforeAction(input) {
        if (this.#page && ((input.tabId && input.tabId !== this.#page.tabId)
            || ["open", "new_tab", "switch_tab", "close_tab", "back", "forward", "reload"].includes(input.action)))
            this.invalidate();
    }
    current(reviewer) {
        const { ledger, scope, settings, bridge, signal, assertAccess } = this.options;
        const { botId, accountId } = scope;
        if (!this.#hostId || signal.aborted || this.#stop.signal.aborted || !bridge.browserReady
            || this.#hostId !== bridge.daemonId || this.#generation !== bridge.browserGeneration
            || (bridge.controlMode !== "idle" && bridge.controlMode !== "bot_active"))
            return false;
        try {
            if (typeof reviewer === "object" && (this.options.routing !== true || !reviewer.valid()))
                return false;
            assertAccess(typeof reviewer === "string" ? reviewer : undefined);
            const grant = ledger.getGrantStatus(botId, accountId);
            const live = ledger.getBotComputerSettings(botId, accountId);
            return live.enabled && settings.revision === live.revision && isDeepStrictEqual(settings.autoReview, live.autoReview)
                && grant?.status === "enabled" && grant.grantEpoch === scope.botGrantEpoch;
        }
        catch {
            return false;
        }
    }
    trust(args) {
        const { turnId, stage, ledger, scope, now } = this.options;
        const result = { schemaVersion: 1, turnId };
        const offer = this.#offer;
        const card = offer && this.#lastConfirmation && ledger.privateRecords.card(scope, this.#lastConfirmation);
        if (!offer || !card || stage !== "enforce" || !this.current() || offer.trust.expiresAt <= now()
            || (card.decision === "pending" && card.expiresAt <= now())
            || (card.decision !== "pending" && (!offer.trust.active || card.decision !== "approved"
                || !["waiting", "running", "succeeded"].includes(card.execution)))) {
            if (offer?.trust.active)
                this.invalidate();
            else
                this.#offer = undefined;
            if (args.action === "get")
                return result;
            throw new BotError("private/stale");
        }
        if (args.action !== "get") {
            if (args.scopeId !== offer.trust.scopeId)
                throw new BotError("private/stale");
            if (args.action === "grant" && (card.decision !== "pending" || offer.trust.active))
                throw new BotError("private/stale");
            if (args.action === "revoke")
                this.invalidate();
            const { nodeId, botId, accountId } = scope;
            ledger.appendAudit({ event: "capability.computer.browser_trust", nodeId, botId, accountId,
                subject: card.confirmId, outcome: args.action, at: now() });
            ledger.privateRecords.trustChanged(turnId, now());
            if (args.action === "grant")
                offer.trust = { ...offer.trust, active: true };
        }
        return this.#offer ? { ...result, trust: this.#offer.trust } : result;
    }
    async evaluate(details, confirmId, forceManual) {
        const { stage, settings, ledger, scope, userIntent, signal, now, modelCatalog, effectiveModel, resolveModel, normalizeUsage, routing, bindLocal } = this.options;
        const { pending, preview } = details;
        const { input: action, evidence } = pending;
        const preference = settings.autoReview;
        const hostId = this.#hostId;
        const base = { stage, source: "human", reason: "manual", mode: preference?.mode ?? "manual",
            ...(preference?.route && { route: preference.route }),
            ...(hostId && { hostId }), ...(evidence && { targetHash: evidence.targetHash }) };
        const manual = (reason) => {
            this.invalidate();
            return { review: { ...base, reason } };
        };
        if (!hostId || !this.current() || pending.generation !== this.#generation)
            return manual("revoked");
        if (this.#lastConfirmation && ledger.privateRecords.card(scope, this.#lastConfirmation)?.execution !== "succeeded")
            return manual("stale");
        if (!evidence)
            return manual("insufficient_evidence");
        const { origin, project, projectHash, tabId, kind, targetHash, token, expiresAt } = evidence;
        if (forceManual || !isCompleteBrowserPreview(preview) || `https://${pending.host}` !== origin)
            return manual("ineligible");
        if (this.#seen.has(token) || expiresAt <= now() || expiresAt > now() + 300_000)
            return manual("stale");
        this.#seen.add(token);
        const candidate = reviewCandidate(userIntent, evidence, action);
        if (typeof candidate === "string")
            return manual(candidate);
        const page = this.#page ??= { origin, projectHash, tabId };
        if (origin !== page.origin || projectHash !== page.projectHash || tabId !== page.tabId)
            return manual("out_of_scope");
        const binding = { hostId, origin, project, projectHash, tabId, kind, targetHash };
        const prior = this.#offer;
        this.#lastConfirmation = confirmId;
        const unchanged = () => this.#lastConfirmation === confirmId && expiresAt > now() && pending.generation === this.#generation
            && `https://${pending.host}` === origin && isCompleteBrowserPreview(preview)
            && isDeepStrictEqual(candidate, reviewCandidate(userIntent, pending.evidence, pending.input));
        if (prior?.trust.active) {
            // The daemon revalidates each exact targetHash. Only page numbers may vary inside a pagination grant.
            const { trust, field, value } = prior;
            if (prior.action !== evidence.action || field !== evidence.field || (field !== "page" && value !== evidence.value)
                || trust.kind !== kind || trust.expiresAt <= now())
                return manual("out_of_scope");
            pending.autoCheck = () => this.#offer === prior && trust.expiresAt > now() && unchanged() && this.current();
            return { review: { ...binding, stage, mode: "trust", source: "trust", reason: "low_risk", scopeId: trust.scopeId } };
        }
        if (preference?.mode !== "smart") {
            if (stage !== "enforce")
                return { review: { ...base, ...binding } };
            const scopeId = randomUUID();
            this.#offer = { action: evidence.action, field: evidence.field, value: evidence.value,
                trust: { ...binding, scopeId, target: target(evidence), active: false, expiresAt } };
            return { review: { ...base, ...binding, scopeId } };
        }
        // Keep the original handle for dispatch. A replacement, even with the same key, cannot revive a decision.
        let reviewer;
        const result = await reviewBrowserAction({ action, evidence, preference, userIntent, modelCatalog, effectiveModel, routing, bindLocal,
            allowedModels: scope.allowedModels, shadow: stage !== "enforce", forceManual,
            normalizeUsage, resolveModel, signal: AbortSignal.any([signal, this.#stop.signal]),
            assertAccess: target => {
                reviewer = target;
                if (!this.current(typeof target === "string" ? target : undefined))
                    throw new BotError("permission/denied");
            } });
        const { reviewModelId, suggestion, elapsedMs, usage } = result;
        // A timeout or service failure can itself take the model offline. Preserve that cause on the card.
        const failed = result.reason === "timeout" || result.reason === "unavailable";
        const reason = !this.current(failed ? undefined : reviewer) ? "revoked" : !unchanged() ? "stale" : result.reason;
        const allow = stage === "enforce" && reason === "low_risk" && !!reviewModelId && result.decision === "allow";
        if (allow)
            pending.autoCheck = () => unchanged() && this.current(reviewer);
        // A turn may be cancelled before card creation. Record actual attempts separately from the atomic decision.
        if (reviewModelId) {
            const { nodeId, botId, accountId } = scope;
            const audit = { nodeId, botId, accountId, subject: confirmId, at: now() };
            const route = preference.route ?? (preference.reviewModelId ? "selected" : "current");
            const local = typeof reviewer === "object" ? reviewer : undefined;
            if (local)
                ledger.appendAudit({ ...audit, event: "capability.computer.browser_review_model",
                    outcome: `${reviewModelId}@${local.version}` });
            const tokens = usage ? `${usage.inputTokens}+${usage.outputTokens}=${usage.totalTokens}` : "unknown";
            ledger.appendAudit({ ...audit, event: "capability.computer.browser_review_usage",
                outcome: `${route}:r${local?.revision ?? scope.accountPolicyRevision ?? "unknown"}:${reason}:${elapsedMs}ms:tokens=${tokens}` });
        }
        return { review: { ...base, ...binding, reason, suggestion, elapsedMs, source: allow ? "ai" : "human",
                ...(reviewModelId && { reviewModelId }) }, usage };
    }
}
