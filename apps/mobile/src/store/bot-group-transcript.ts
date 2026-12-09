import type { BotGroupActiveChain, BotGroupMessage, BotGroupPushFrame } from "@dsh-mobile/protocol";

export type GroupChainFrame = Exclude<BotGroupPushFrame, { t: "bot/group/changed" }>;

export interface GroupTranscript {
  readonly messages: readonly BotGroupMessage[];
  readonly chain: BotGroupActiveChain | null;
  readonly cursor: { readonly chainId: string; readonly seq: number } | null;
}

export function mergeGroupMessages(previous: readonly BotGroupMessage[], incoming: readonly BotGroupMessage[]): readonly BotGroupMessage[] {
  const messages = new Map(previous.map(message => [message.seq, message]));
  for (const message of incoming) messages.set(message.seq, message);
  return [...messages.values()].sort((a, b) => a.seq - b.seq);
}

export function applyGroupFrame(state: GroupTranscript, frame: GroupChainFrame): GroupTranscript {
  if (frame.t === "bot/group/message/created") {
    return { ...state, messages: mergeGroupMessages(state.messages, [frame.message]) };
  }
  if (state.cursor?.chainId === frame.chainId && frame.seq <= state.cursor.seq) return state;
  const cursor = { chainId: frame.chainId, seq: frame.seq };
  if (frame.t === "bot/group/chain/started") {
    return {
      cursor, messages: mergeGroupMessages(state.messages, [frame.message]),
      chain: { ...cursor, requestId: frame.requestId, triggerAccountId: frame.message.senderId, plannedBotIds: frame.plannedBotIds, queuedBotIds: frame.plannedBotIds, startedAt: frame.startedAt },
    };
  }
  const chain = state.chain;
  if (chain?.chainId !== frame.chainId) return state;
  if (frame.t === "bot/group/chain/terminal") return { ...state, cursor, chain: null };
  if (frame.t === "bot/group/turn/started") {
    const { speakerBotId, botName, botAvatar, turnId, queuedBotIds } = frame;
    return {
      ...state, cursor, chain: {
        ...chain, seq: frame.seq, queuedBotIds,
        activeTurn: { speakerBotId, botName, ...(botAvatar ? { botAvatar } : {}), turnId, text: "", confirmations: [] },
      },
    };
  }
  const turn = chain.activeTurn;
  if (!turn || frame.turnId !== turn.turnId || frame.speakerBotId !== turn.speakerBotId) return state;
  if (frame.t === "bot/group/turn/terminal") {
    const { activeTurn: _finished, ...remaining } = chain;
    return {
      cursor, chain: { ...remaining, seq: frame.seq, queuedBotIds: frame.queuedBotIds ?? chain.queuedBotIds },
      messages: frame.message ? mergeGroupMessages(state.messages, [frame.message]) : state.messages,
    };
  }
  const activeTurn = { ...turn };
  if (frame.t === "bot/group/turn/delta") activeTurn.text += frame.delta;
  if (frame.t === "bot/group/confirm/request") {
    const confirmation = frame.confirmation;
    activeTurn.confirmations = [...turn.confirmations.filter(item => item.confirmId !== confirmation.confirmId), confirmation];
  }
  if (frame.t === "bot/group/confirm/closed") activeTurn.confirmations = turn.confirmations.filter(item => item.confirmId !== frame.confirmId);
  return { ...state, cursor, chain: { ...chain, seq: frame.seq, activeTurn } };
}
