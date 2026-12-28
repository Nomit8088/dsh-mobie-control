import { type BotHistoryItem, type BotTurnUsage } from '@dsh-mobile/protocol';
import { type MessageRef, type PersonalTurn } from '../personal-ledger.ts';
import type { PersonalNode } from '../personal-node.ts';
export type Prompt = Array<{
    role: 'user';
    content: string;
} | {
    role: 'assistant';
    content: string;
}>;
export declare const inputCost: (prompt: Prompt) => number;
interface Call {
    node: PersonalNode;
    turn: PersonalTurn;
    prompt: Prompt;
    signal: AbortSignal;
    check(): void;
    dispatch(): void;
    delta(text: string): void;
}
export declare function streamPersonalText({ node, turn, prompt, signal, check, dispatch, delta }: Call): Promise<{
    status: "unknown" | "completed" | "failed" | "incomplete";
    text: string;
    usage: BotTurnUsage | undefined;
}>;
/** Initialize only Mastra's message store. The Agent has no Memory instance or background workers. */
export declare function openPersonalHistory(node: PersonalNode): Promise<{
    close: () => Promise<void>;
    read(threadId: string, refs: MessageRef[]): Promise<BotHistoryItem[]>;
    save(turn: PersonalTurn, input: string, text: string, started: number, check: () => void): Promise<[BotHistoryItem, BotHistoryItem]>;
}>;
export {};
