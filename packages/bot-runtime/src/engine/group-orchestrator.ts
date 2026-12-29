import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  BOT_ERROR_CODES, BOT_GROUP_MAX_CHAIN_REPLIES, BOT_GROUP_MAX_TEXT, BotError, botValueCanonicalJson, isBotPersonaPreset, toBotWireError,
  type BotGroupActiveChain, type BotGroupChainStatus, type BotGroupConfirmArgs, type BotGroupMemoryItem,
  type BotGroupMessage, type BotGroupMessageMetadata, type BotGroupPushFrame, type BotGroupRecord,
  type BotGroupSendArgs, type BotGroupSendResult, type BotGroupSpeaker, type BotPendingConfirmation,
  type BotWireError,
} from "@dsh-mobile/protocol";
import type { BotAuthenticatedSession, BotSessionActor } from "../admission.ts";
import type { BotGroupStore, GroupChainRecord } from "../group-store.ts";
import { estimateTextTokens } from "../memory-guard.ts";
import { buildDeterministicStageSummary } from "./thread-compactor.ts";
import type { BotAccessRequirement, BotEngine, BotSendTurnInput, BotStreamEvent, GroupExecutionContext } from "./types.ts";

export interface GroupExecutionPrivacy {
  readonly personalMemory: boolean;
  readonly personalInstructions: boolean;
  readonly privateConnectors: boolean;
  readonly dshDispatch: boolean;
  readonly computer: boolean;
  readonly browser: boolean;
  readonly privateSkills: boolean;
  readonly quotaAccountId: string;
}

/**
 * Both single-account and multi-account groups default to strict bidirectional context isolation
 * from private chats: personal memory and personal instructions/persona are disabled by default.
 * Shared groups always charge the triggering account and use only the public tool and memory scope.
 */
export function resolveGroupExecutionPrivacy(
  group: Pick<BotGroupRecord, "visibilityMode" | "quotaMode" | "ownerAccountId">,
  triggerAccountId: string,
  speakerBotId: string,
): GroupExecutionPrivacy {
  if (!triggerAccountId || !speakerBotId) throw new BotError("group/member-invalid");
  const personal = group.visibilityMode === "single_account" && group.ownerAccountId === triggerAccountId;
  return {
    personalMemory: false, personalInstructions: false, privateConnectors: personal,
    dshDispatch: personal, computer: personal, browser: personal, privateSkills: personal,
    quotaAccountId: triggerAccountId,
  };
}

export interface GroupRouteBot {
  readonly botId: string;
  readonly name: string;
  readonly persona?: string;
  readonly specialty?: string;
  readonly capabilities?: readonly string[];
}

function terms(text: string): Set<string> {
  const tokens = new Set<string>();
  for (const part of text.normalize("NFKC").toLowerCase().match(/\p{Script=Han}+|[\p{L}\p{N}_-]+/gu) ?? []) {
    if (/^\p{Script=Han}/u.test(part)) {
      const chars = [...part];
      for (let i = 1; i < chars.length; i++) tokens.add(chars[i - 1]! + chars[i]!);
    } else if (part.length > 1 && part !== "bot") tokens.add(part);
  }
  return tokens;
}

export function planGroupSpeakers(input: {
  readonly group: Pick<BotGroupRecord, "routingMode" | "maxChainReplies">;
  readonly bots: readonly GroupRouteBot[];
  readonly mentions?: readonly string[];
  readonly text: string;
  readonly recentContext?: string;
}): readonly string[] {
  const { group, bots, mentions, text } = input;
  const limit = Math.min(BOT_GROUP_MAX_CHAIN_REPLIES, group.maxChainReplies);
  if (mentions?.length) {
    const eligible = new Set(bots.map(bot => bot.botId));
    return [...new Set(mentions)].filter(id => eligible.has(id)).slice(0, limit);
  }
  if (group.routingMode === "mention_only") return [];
  if (group.routingMode === "all") return bots.slice(0, limit).map(bot => bot.botId);

  const direct = terms(text.slice(0, 4000));
  const recent = terms((input.recentContext ?? "").slice(-2500));
  const score = (value: string, weight: number) => [...terms(value)].reduce((sum, token) =>
    sum + (direct.has(token) ? weight : recent.has(token) ? weight / 5 : 0), 0);
  const ranked = bots.map(bot => ({
    botId: bot.botId,
    score: score(bot.name, 5) + score(bot.persona ?? "", 1) + score(bot.specialty ?? "", 2)
      + score((bot.capabilities ?? []).join(" "), 3),
  })).sort((a, b) => b.score - a.score);
  const count = ranked[1] && ranked[1].score >= Math.max(2, ranked[0]!.score * 0.4) ? 2 : 1;
  return ranked.slice(0, Math.min(limit, count)).map(bot => bot.botId);
}

export interface GroupSpeakerAccess extends GroupRouteBot {
  readonly actor: BotSessionActor;
  readonly avatar?: string;
}

type TurnTools = Pick<BotSendTurnInput, "google" | "cli" | "mail" | "listUserMcpServers" | "loadUserMcpTools" | "appConnectorActor"
  | "connectorStatuses" | "dshSession" | "skillPermissionContext">;

interface GroupOrchestratorOptions {
  readonly store: BotGroupStore;
  readonly engine: BotEngine;
  readonly now: () => number;
  readonly hotWindowTokens: number;
  readonly hotMaxMessages: number;
  readonly memoryBudgetTokens: number;
  readonly memoryRecallTopK: number;
  readonly assertAnchor: (anchor: BotAuthenticatedSession) => void;
  readonly assertGroupAccess: (viewer: BotAuthenticatedSession, group: BotGroupRecord) => void;
  readonly resolveSpeaker: (anchor: BotAuthenticatedSession, group: BotGroupRecord, botId: string) => GroupSpeakerAccess | null;
  readonly assertSpeaker: (speaker: GroupSpeakerAccess, require?: BotAccessRequirement) => void;
  readonly routingCapabilities: (speaker: GroupSpeakerAccess) => Promise<readonly string[]>;
  readonly turnTools: (speaker: GroupSpeakerAccess, signal: AbortSignal, assertAccess: NonNullable<BotSendTurnInput["assertAccess"]>) => Promise<TurnTools>;
  readonly confirmationVisible: (actor: BotSessionActor, confirmation: BotPendingConfirmation) => boolean;
  readonly broadcast: (group: BotGroupRecord, frame: BotGroupPushFrame) => void;
}

interface SpeakerTurn {
  readonly access: GroupSpeakerAccess;
  readonly speaker: BotGroupSpeaker;
  readonly abort: AbortController;
  readonly confirmations: Map<string, BotPendingConfirmation>;
  text: string;
}

interface LiveChain {
  readonly group: BotGroupRecord;
  readonly record: GroupChainRecord;
  readonly sharedGroupEpoch: number | null;
  readonly original: BotGroupMessage;
  readonly anchor: BotAuthenticatedSession;
  readonly args: BotGroupSendArgs;
  readonly abort: AbortController;
  readonly retiredBotIds: Set<string>;
  readonly candidates: Map<string, GroupSpeakerAccess>;
  readonly queue: string[];
  plannedBotIds: readonly string[];
  seq: number;
  current?: SpeakerTurn;
  cancelled: boolean;
  attempted: number;
  done: Promise<void>;
}

type WithoutGroupCoordinates<T> = T extends { readonly chainId: string }
  ? Omit<T, "groupId" | "chainId" | "seq"> : never;
type ChainPush = WithoutGroupCoordinates<BotGroupPushFrame>;

export class GroupOrchestrator {
  readonly #active = new Map<string, LiveChain>();
  #closed = false;

  constructor(private readonly options: GroupOrchestratorOptions) {}

  get hasActiveChain(): boolean { return this.#active.size > 0; }

  start(anchor: BotAuthenticatedSession, group: BotGroupRecord, args: BotGroupSendArgs, senderName: string): BotGroupSendResult {
    if (this.#closed) throw new BotError("authority/unavailable");
    this.options.assertAnchor(anchor);
    this.options.assertGroupAccess(anchor, group);
    const { store } = this.options;
    const shared = group.visibilityMode === "multi_account";
    const sharedGroupEpoch = shared ? store.getSharedGroupEpoch(group.groupId) : null;
    if (shared && (sharedGroupEpoch === null || args.attachments?.length)) throw new BotError("group/forbidden");
    const chatOnly = shared && !args.mentions?.length && (group.routingMode === "mention_only"
      || !store.listMembers(group.groupId).some(member => member.memberKind === "bot"));
    const requestFingerprint = createHash("sha256").update(botValueCanonicalJson({
      text: args.text, mentions: args.mentions ?? [], attachments: args.attachments ?? [],
    })).digest("hex");
    const originalText = args.text.trim() ? args.text : "[附件]";
    const receipt = store.beginChain({
      groupId: group.groupId, chainId: `chain_${randomUUID()}`, requestId: args.requestId,
      requestFingerprint, expectedRevision: group.revision, chatOnly,
      message: { senderKind: "account", senderId: anchor.accountId, senderName, text: originalText,
        ...(args.mentions?.length ? { mentions: args.mentions } : {}) },
      now: this.options.now(),
    });
    if (receipt.kind === "conflict") throw new BotError("group/conflict");
    if (receipt.kind === "busy") throw new BotError("group/busy");
    const result: BotGroupSendResult = {
      chainId: receipt.record.chainId, status: receipt.record.status === "active" ? "running" : receipt.record.status,
      duplicate: receipt.kind !== "created", ...(receipt.message ? { message: receipt.message } : {}),
    };
    if (receipt.kind !== "created") return result;
    if (chatOnly) {
      this.options.broadcast(group, { t: "bot/group/message/created", groupId: group.groupId, message: receipt.message });
      return result;
    }

    const live: LiveChain = {
      group, record: receipt.record, sharedGroupEpoch, original: receipt.message, anchor, args, candidates: new Map(),
      abort: new AbortController(), retiredBotIds: new Set(), queue: [], plannedBotIds: [],
      seq: 0, attempted: 0, cancelled: false, done: Promise.resolve(),
    };
    this.#active.set(group.groupId, live);
    live.done = Promise.resolve().then(() => this.run(live)).catch(() => {
      // A storage failure leaves the durable intent active for startup reconciliation.
    });
    return result;
  }

  snapshot(groupId: string, viewer: BotAuthenticatedSession): BotGroupActiveChain | null {
    const live = this.#active.get(groupId);
    const group = live && this.options.store.getGroup(groupId);
    if (!live || !group) return null;
    this.options.assertGroupAccess(viewer, group);
    if (!this.matchesSharedChain(live, group)) return null;
    const turn = live.current;
    return {
      chainId: live.record.chainId, requestId: live.args.requestId, seq: live.seq,
      ...(live.sharedGroupEpoch === null ? {} : { triggerAccountId: live.record.triggerAccountId }),
      plannedBotIds: live.plannedBotIds, queuedBotIds: live.queue.filter(id => !live.retiredBotIds.has(id)), startedAt: live.record.createdAt,
      ...(turn && !live.abort.signal.aborted && !turn.abort.signal.aborted ? { activeTurn: {
        ...turn.speaker, text: turn.text,
        confirmations: [...turn.confirmations.values()].filter(confirmation =>
          confirmation.expiresAt > this.options.now() && this.options.confirmationVisible(turn.access.actor, confirmation)
            && this.options.confirmationVisible(viewer, confirmation)),
      } } : {}),
    };
  }

  isRunning(groupId: string): boolean {
    const live = this.#active.get(groupId);
    return !!live && this.matchesSharedChain(live, live.group);
  }

  cancel(groupId: string, chainId: string, callerAccountId?: string): boolean {
    const live = this.#active.get(groupId);
    if (!live || live.record.chainId !== chainId || live.abort.signal.aborted) return false;
    if (live.sharedGroupEpoch !== null) {
      const group = this.options.store.getGroup(groupId);
      if (!group || !this.matchesSharedChain(live, group) ||
          (callerAccountId !== live.record.triggerAccountId && callerAccountId !== group.ownerAccountId)) return false;
    }
    this.cancelChain(live);
    return true;
  }

  private cancelChain(live: LiveChain): void {
    live.cancelled = true;
    live.queue.length = 0;
    live.abort.abort(new BotError("turn/cancelled"));
  }

  async respondConfirmation(group: BotGroupRecord, viewer: BotAuthenticatedSession, args: BotGroupConfirmArgs): Promise<void> {
    this.options.assertGroupAccess(viewer, group);
    if (group.visibilityMode === "multi_account") throw new BotError("confirm/not-found");
    const live = this.#active.get(group.groupId);
    const turn = live?.current;
    if (!live || live.record.chainId !== args.chainId || !turn || turn.speaker.turnId !== args.turnId
      || turn.speaker.speakerBotId !== args.speakerBotId) throw new BotError("confirm/not-found");
    this.checkTurn(live, turn);
    const card = turn.confirmations.get(args.confirmId);
    if (!card || !this.options.confirmationVisible(turn.access.actor, card)
      || !this.options.confirmationVisible(viewer, card)) throw new BotError("confirm/not-found");
    if (card.turnId !== args.turnId || card.toolCallId !== args.toolCallId || card.argsDigest !== args.argsDigest) {
      throw new BotError("confirm/mismatch");
    }
    await this.options.engine.respondConfirmation({
      scope: turn.access.actor.scope, confirmId: args.confirmId, turnId: args.turnId,
      toolCallId: args.toolCallId, argsDigest: args.argsDigest, decision: args.decision,
    });
  }

  enforcePolicy(groupId?: string): void {
    const chains = groupId ? [this.#active.get(groupId)] : this.#active.values();
    for (const live of chains) {
      if (!live || live.abort.signal.aborted) continue;
      try {
        this.checkChain(live);
      } catch (error) {
        live.abort.abort(error);
        continue;
      }
      for (const access of live.candidates.values()) {
        if (live.retiredBotIds.has(access.botId)) continue;
        try {
          this.checkMember(live, access);
        } catch (error) {
          live.retiredBotIds.add(access.botId);
          if (live.current?.access === access) live.current.abort.abort(error);
        }
      }
    }
  }

  invalidateAccountTools(accountIds: ReadonlySet<string>): void {
    for (const live of this.#active.values()) {
      if (live.sharedGroupEpoch === null && accountIds.has(live.anchor.accountId)) live.abort.abort(new BotError("permission/denied"));
    }
  }

  retireBot(botId: string, accountId: string): void {
    for (const live of this.#active.values()) {
      const speakerOwner = live.sharedGroupEpoch === null ? live.anchor.accountId : live.group.ownerAccountId;
      if (speakerOwner !== accountId) continue;
      const error = new BotError("group/member-invalid");
      if (live.anchor.botId === botId && live.args.attachments?.length) live.abort.abort(error);
      live.retiredBotIds.add(botId);
      if (live.current?.access.botId === botId) live.current.abort.abort(error);
    }
  }

  async close(): Promise<void> {
    this.#closed = true;
    const active = [...this.#active.values()];
    for (const live of active) {
      if (!live.abort.signal.aborted) this.cancelChain(live);
    }
    await Promise.allSettled(active.map(live => live.done));
  }

  private emit(live: LiveChain, frame: ChainPush): void {
    if (!this.matchesSharedChain(live, live.group)) return;
    this.options.broadcast(live.group, { ...frame, groupId: live.group.groupId, chainId: live.record.chainId, seq: ++live.seq });
  }

  private checkChain(live: LiveChain): BotGroupRecord {
    live.abort.signal.throwIfAborted();
    return this.checkChainAccess(live);
  }

  private checkChainAccess(live: LiveChain): BotGroupRecord {
    try {
      this.options.assertAnchor(live.anchor);
    } catch (error) {
      // The peer policy checks carry the same login and phone epochs. If only the anchor's
      // Bot lost access, continue eligible speakers, except when the turn uses its attachments.
      const hasAuthorizedPeer = live.group.visibilityMode === "single_account" && !live.args.attachments?.length
        && [...live.candidates.values()].some(access => {
          try { this.checkMember(live, access); return true; } catch { return false; }
        });
      if (!hasAuthorizedPeer) throw error;
    }
    const group = this.options.store.getGroup(live.group.groupId);
    if (!group || group.status !== "active" || group.visibilityMode !== live.group.visibilityMode ||
        !this.matchesSharedChain(live, group)) throw new BotError("group/forbidden");
    this.options.assertGroupAccess(live.anchor, group);
    return group;
  }

  private matchesSharedChain(live: LiveChain, group: BotGroupRecord): boolean {
    return live.sharedGroupEpoch === null || this.options.store.getSharedGroupEpoch(group.groupId) === live.sharedGroupEpoch;
  }

  private checkMember(live: LiveChain, access: GroupSpeakerAccess, require?: BotAccessRequirement): void {
    if (live.retiredBotIds.has(access.botId) || !this.options.store.listMembers(live.group.groupId).some(m =>
      m.memberKind === "bot" && m.memberId === access.botId)) throw new BotError("group/member-invalid");
    if (live.sharedGroupEpoch !== null && (access.actor.accountId !== live.record.triggerAccountId ||
        access.actor.scope.accountId !== live.record.triggerAccountId || access.actor.scope.botId !== access.botId)) {
      throw new BotError("group/member-invalid");
    }
    this.options.assertSpeaker(access, require);
  }

  private checkTurn(live: LiveChain, turn: SpeakerTurn, require?: BotAccessRequirement): void {
    turn.abort.signal.throwIfAborted();
    this.checkChain(live);
    this.checkMember(live, turn.access, require);
  }

  private async run(live: LiveChain): Promise<void> {
    const { group, args } = live;
    let completed = 0;
    let failures = 0;
    let terminalError: BotWireError | undefined;
    let hint: "mention_required" | undefined;
    try {
      const current = this.checkChain(live);
      for (const member of this.options.store.listMembers(group.groupId)) {
        if (member.memberKind !== "bot") continue;
        const access = this.options.resolveSpeaker(live.anchor, current, member.memberId);
        if (access) live.candidates.set(access.botId, access);
      }
      const candidates = [...live.candidates.values()];
      const useAuto = group.routingMode === "auto" && !args.mentions?.length;
      const allowPrivateRouting = live.sharedGroupEpoch === null && group.ownerAccountId === live.anchor.accountId;
      const routingTimer = new AbortController();
      let botProfiles: readonly GroupRouteBot[] = allowPrivateRouting ? candidates
        : candidates.map(({ botId, name, persona }) => ({ botId, name, persona }));
      if (useAuto && allowPrivateRouting) {
        try {
          botProfiles = await Promise.race([
            Promise.all(candidates.map(async bot => ({ ...bot,
              capabilities: await this.options.routingCapabilities(bot).catch(() => bot.capabilities ?? []) }))),
            delay(1_000, candidates, { signal: AbortSignal.any([live.abort.signal, routingTimer.signal]), ref: false }),
          ]);
        } finally {
          routingTimer.abort();
        }
      }
      this.checkChain(live);
      const recent = useAuto ? this.options.store.listMessages(group.groupId, { order: "recent", limit: 8 }).items : [];
      const planned = planGroupSpeakers({ group, bots: botProfiles, mentions: args.mentions, text: args.text,
        recentContext: recent.filter(m => m.seq < live.original.seq).map(m => m.text.slice(-600)).join("\n") });
      live.plannedBotIds = planned;
      live.queue.push(...planned);
      this.emit(live, { t: "bot/group/chain/started", requestId: args.requestId,
        plannedBotIds: planned, message: live.original, startedAt: live.record.createdAt });
      if (planned.length === 0) {
        if (group.routingMode === "mention_only") hint = "mention_required";
        else {
          failures++;
          terminalError = new BotError("group/member-invalid").toWire();
        }
      }
      while (live.queue.length > 0) {
        const currentGroup = this.checkChain(live);
        if (live.attempted >= Math.min(group.maxChainReplies, currentGroup.maxChainReplies, BOT_GROUP_MAX_CHAIN_REPLIES)) break;
        const access = live.candidates.get(live.queue.shift()!)!;
        try {
          this.checkMember(live, access);
          live.attempted++;
          const outcome = await this.runSpeaker(live, currentGroup, access, useAuto);
          if (outcome === undefined) completed++;
          else { failures++; terminalError = outcome; }
        } catch (error) {
          failures++;
          terminalError = groupWireError(error);
        }
      }
    } catch (error) {
      failures++;
      terminalError = groupWireError(error);
    } finally {
      const status: BotGroupChainStatus = live.cancelled ? "cancelled"
        : failures > 0 || live.abort.signal.aborted ? completed > 0 ? "partial" : "failed" : "completed";
      const finishedAt = this.options.now();
      try {
        const settled = this.options.store.finishChain(group.groupId, live.record.chainId, status, {
          now: finishedAt, ...(terminalError ? { errorCode: terminalError.code, errorMessage: terminalError.message } : {}),
        });
        if (settled) this.emit(live, { t: "bot/group/chain/terminal", status, finishedAt,
          ...(hint ? { reason: hint } : {}), ...(terminalError ? { error: terminalError } : {}) });
      } finally {
        if (this.#active.get(group.groupId) === live) this.#active.delete(group.groupId);
      }
    }
  }

  private async runSpeaker(live: LiveChain, group: BotGroupRecord, access: GroupSpeakerAccess, allowHandoff: boolean): Promise<BotWireError | undefined> {
    const turnId = `turn_${randomUUID()}`;
    const speaker: BotGroupSpeaker = { turnId, speakerBotId: access.botId, botName: access.name,
      ...(access.avatar ? { botAvatar: access.avatar } : {}) };
    const turn: SpeakerTurn = { access, speaker, abort: new AbortController(), confirmations: new Map(), text: "" };
    live.current = turn;
    const signal = AbortSignal.any([live.abort.signal, turn.abort.signal]);
    const assertAccess = (require?: BotAccessRequirement) => this.checkTurn(live, turn, require);
    const privacy = resolveGroupExecutionPrivacy(group, live.anchor.accountId, access.botId);
    const shared = group.visibilityMode === "multi_account";
    const sharedModel = shared ? access.actor.context.selectedModel ?? access.actor.scope.defaultModel : undefined;
    const { store } = this.options;
    let handoffBotId: string | undefined;
    let terminal: Extract<BotStreamEvent, { type: "terminal" }> | undefined;
    let outcomeError: BotWireError | undefined;
    let started = false;
    try {
      const context = this.prepareGroupContext(live);
      const handoffIds = allowHandoff ? [...live.candidates.keys()].filter(id => id !== access.botId
        && !live.queue.includes(id) && !live.retiredBotIds.has(id)) : [];
      const groupContext: GroupExecutionContext = {
        groupId: group.groupId, triggerAccountId: live.anchor.accountId, ownerAccountId: group.ownerAccountId,
        visibilityMode: group.visibilityMode, quotaMode: group.quotaMode, title: group.title,
        speakerBotId: access.botId, speakerName: access.name, privacy, ...context,
        ...(shared && isBotPersonaPreset(access.persona) ? { sharedPersona: access.persona } : {}),
        members: [...live.candidates.values()].filter(bot => !live.retiredBotIds.has(bot.botId)).map(bot => ({
          botId: bot.botId, name: bot.name, ...(privacy.personalInstructions && bot.specialty ? { specialty: bot.specialty } : {}),
        })),
        ...(live.args.attachments?.length ? { attachmentScope: { botId: live.anchor.botId, accountId: live.anchor.accountId } } : {}),
        ...(handoffIds.length && live.attempted + live.queue.length < group.maxChainReplies ? { handoff: {
          allowedBotIds: handoffIds,
          request: (botId: string) => {
            assertAccess();
            if (handoffBotId || !handoffIds.includes(botId) || live.retiredBotIds.has(botId)) return false;
            const target = live.candidates.get(botId)!;
            try { this.checkMember(live, target); } catch { return false; }
            handoffBotId = botId;
            return true;
          },
        } } : {}),
      };
      const tools = privacy.privateConnectors ? await this.options.turnTools(access, signal, assertAccess) : {};
      let toolFree = true;
      assertAccess();
      for await (const event of this.options.engine.sendTurnStream({
        ...tools, scope: access.actor.scope, groupContext, signal, assertAccess, turnId, requestId: `group/${turnId}`,
        text: live.args.text, ...(sharedModel ? { modelOverride: sharedModel } : {}),
        ...(live.args.attachments?.length ? { attachments: live.args.attachments } : {}),
      })) {
        if (event.turnId !== turnId) throw new BotError("turn/failed");
        if (live.cancelled) {
          // Drain the engine so a verified host receipt can survive explicit cancellation.
          if (event.type === "terminal") terminal = event;
          continue;
        }
        assertAccess();
        switch (event.type) {
          case "started":
            started = true;
            this.emit(live, { t: "bot/group/turn/started", ...speaker, model: event.model,
              queuedBotIds: live.queue.filter(id => !live.retiredBotIds.has(id)), startedAt: event.startedAt });
            break;
          case "delta": {
            if (event.kind !== "text") break;
            const delta = event.delta.slice(0, BOT_GROUP_MAX_TEXT - turn.text.length);
            if (!delta) break;
            turn.text += delta;
            this.emit(live, { t: "bot/group/turn/delta", ...speaker, delta, at: event.at });
            break;
          }
          case "tool_progress":
            if (event.toolName !== "bot_group_handoff") toolFree = false;
            this.emit(live, { t: "bot/group/tool/progress", ...speaker, toolCallId: event.toolCallId, toolName: event.toolName,
              phase: event.phase, ...(!shared && event.summary ? { summary: event.summary.slice(0, 2048) } : {}), at: event.at });
            break;
          case "confirm_request":
            toolFree = false;
            if (shared) throw new BotError("capability/forbidden");
            turn.confirmations.set(event.confirmation.confirmId, event.confirmation);
            this.emit(live, { t: "bot/group/confirm/request", ...speaker, confirmation: event.confirmation });
            break;
          case "confirm_closed":
            if (shared) break;
            turn.confirmations.delete(event.confirmId);
            this.emit(live, { t: "bot/group/confirm/closed", ...speaker, confirmId: event.confirmId });
            break;
          case "terminal":
            terminal = event;
            break;
        }
      }
      if (live.cancelled) {
        this.checkChainAccess(live);
        this.checkMember(live, access);
        const finishedAt = this.options.now();
        const receipts = privacy.dshDispatch ? terminal?.dshDispatches : undefined;
        const message = receipts?.length ? store.appendMessage({ groupId: group.groupId, senderKind: "bot",
          senderId: access.botId, senderName: access.name, ...(access.avatar ? { senderAvatar: access.avatar } : {}),
          chainId: live.record.chainId, turnId, replyToMessageId: live.original.messageId, text: "", createdAt: finishedAt,
          metadata: { dshDispatches: receipts } }) : undefined;
        if (started) this.emit(live, { t: "bot/group/turn/terminal", ...speaker, status: "cancelled", finishedAt,
          queuedBotIds: [], ...(message ? { message } : {}) });
        return;
      }
      if (!terminal) throw new BotError("turn/failed");
      if (terminal.status !== "completed") outcomeError = terminal.error ? groupWireError(terminal.error.code) : new BotError("turn/failed").toWire();
      const sources = shared ? terminal.sources?.filter(source => source.kind === "web") : terminal.sources;
      const connectorHints = shared ? undefined : terminal.connectorHints;
      const dshDispatches = shared ? undefined : terminal.dshDispatches;
      const memoryEvents = shared ? undefined : terminal.memoryEvents;
      const metadata: BotGroupMessageMetadata = {
        ...(sources?.length ? { sources } : {}), ...(connectorHints?.length ? { connectorHints } : {}),
        ...(dshDispatches?.length ? { dshDispatches } : {}), ...(memoryEvents?.length ? { memoryEvents } : {}),
      };
      const text = (terminal.text ?? turn.text).slice(0, BOT_GROUP_MAX_TEXT).replace(/[\uD800-\uDBFF]$/u, "");
      assertAccess();
      const message = terminal.status === "completed" || dshDispatches?.length
        ? store.appendMessage({ groupId: group.groupId, senderKind: "bot", senderId: access.botId, senderName: access.name,
          ...(access.avatar ? { senderAvatar: access.avatar } : {}), chainId: live.record.chainId, turnId,
          replyToMessageId: live.original.messageId, text, createdAt: terminal.finishedAt, toolFree,
          ...(Object.keys(metadata).length ? { metadata } : {}) }) : undefined;
      if (terminal.status === "completed" && handoffBotId && !live.queue.includes(handoffBotId)
        && live.attempted + live.queue.length < Math.min(live.group.maxChainReplies, this.checkChain(live).maxChainReplies)) {
        live.queue.push(handoffBotId);
      }
      this.emit(live, { t: "bot/group/turn/terminal", ...speaker, status: terminal.status, finishedAt: terminal.finishedAt,
        queuedBotIds: live.queue.filter(id => !live.retiredBotIds.has(id)),
        ...(message ? { message } : {}), ...(outcomeError ? { error: outcomeError } : {}) });
    } catch (error) {
      outcomeError = groupWireError(error);
      if (started) this.emit(live, { t: "bot/group/turn/terminal", ...speaker,
        status: signal.aborted ? "cancelled" : "failed", error: outcomeError, finishedAt: this.options.now(),
        queuedBotIds: live.queue.filter(id => !live.retiredBotIds.has(id)) });
    } finally {
      live.current = undefined;
    }
    return outcomeError;
  }

  private prepareGroupContext(live: LiveChain): Pick<GroupExecutionContext, "messages" | "memories" | "summary"> {
    const { group: { groupId }, record: { chainId }, original: { seq: userSeq }, args: { text: query } } = live;
    const { store, hotWindowTokens, hotMaxMessages, memoryBudgetTokens, memoryRecallTopK } = this.options;
    const previous = store.getSummary(groupId);
    let throughSeq = previous?.throughSeq ?? 0;
    let summary = previous?.text;
    const hot: { message: BotGroupMessage; cost: number }[] = [];
    let total = 0;
    let afterSeq = throughSeq;
    let hasMore = true;
    while (hasMore) {
      const page = store.listMessages(groupId, { order: "forward", afterSeq, limit: 64 });
      hasMore = page.hasMore;
      for (const message of page.items) {
        afterSeq = message.seq;
        // A human post interleaved with this chain becomes context for the next chain.
        if (message.seq === userSeq || (live.sharedGroupEpoch !== null && message.seq > userSeq && message.chainId !== chainId)) continue;
        const { metadata: _metadata, ...messageText } = message;
        const cost = estimateTextTokens(message.text) + estimateTextTokens(message.senderName) + 12;
        hot.push({ message: messageText, cost });
        total += cost;
        if (hot.length < 2 || (total <= hotWindowTokens && hot.length <= hotMaxMessages)) continue;
        const dropCount = Math.floor(hot.length / 2);
        const older = hot.splice(0, dropCount);
        for (const entry of older) total -= entry.cost;
        // The active prompt belongs to the current model input. Leave the durable summary
        // cursor before it so a later chain can compact that complete exchange.
        const settled = older.filter(entry => entry.message.seq < userSeq);
        if (settled.length) {
          summary = buildDeterministicStageSummary(summary, settled.map(({ message: row }) => ({
            id: row.messageId, role: row.senderKind === "bot" ? "assistant" : row.senderKind === "account" ? "user" : "system",
            text: `${row.senderName}: ${row.text}`, createdAt: row.createdAt,
          })));
          throughSeq = settled.at(-1)!.message.seq;
        }
      }
    }
    if (summary && throughSeq > (previous?.throughSeq ?? 0)) store.putSummary({ groupId, throughSeq, text: summary, now: this.options.now() });
    const memories: BotGroupMemoryItem[] = [];
    const seen = new Set<string>();
    let remaining = memoryBudgetTokens;
    const pinned = store.listMemories({ groupId, pinnedOnly: true, limit: 50 }).items;
    const recalled = query.trim() && memoryRecallTopK ? store.searchMemories({ groupId, query: query.slice(0, 256), limit: memoryRecallTopK }) : [];
    for (const item of [...pinned, ...recalled]) {
      const cost = estimateTextTokens(item.content) + 16;
      if (seen.has(item.memoryId) || cost > remaining) continue;
      remaining -= cost;
      seen.add(item.memoryId);
      memories.push(item);
    }
    return { messages: hot.map(({ message }) => message), memories, ...(summary ? { summary } : {}) };
  }
}

function groupWireError(error: unknown): BotWireError {
  if (typeof error === "string") {
    const code = BOT_ERROR_CODES.find(known => known === error) ?? "turn/failed";
    return new BotError(code).toWire();
  }
  const wire = toBotWireError(error, "turn/failed");
  return new BotError(wire.code).toWire();
}
