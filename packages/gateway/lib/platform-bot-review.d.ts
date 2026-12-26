import { type BotLocalReviewDetails, type BotLocalReviewReceipt, type BotLocalReviewSettings, type BotNodePolicySnapshot } from '@dsh-mobile/protocol';
import type { PlatformStore } from './platform-store.ts';
/** Called inside the same authority transaction as the node catalog, policy and outbox. */
export declare class PlatformBotReview {
    private readonly store;
    constructor(store: PlatformStore);
    private session;
    registered(nodeId: string, now: number): void;
    catalog(nodeId: string, supported: boolean, desiredRevision: number, challengeAt: number): boolean;
    control(nodeId: string, now: number): void;
    private sample;
    report(nodeId: string, epoch: number, body: unknown, now: number, challengeAt: number): BotLocalReviewReceipt;
    private settings;
    private persist;
    private eligible;
    resetEpoch(nodeId: string, now: number): boolean;
    project(nodeId: string, supported: boolean, now: number): BotLocalReviewSettings | undefined;
    compatible(nodeId: string, snapshot: BotNodePolicySnapshot, epoch: number): boolean;
    details(nodeId: string, epoch: number, now: number, context: Pick<BotLocalReviewDetails, 'nodeEnabled' | 'contact' | 'desiredRevision' | 'appliedRevision'>, applied: BotNodePolicySnapshot | null, pending: boolean): BotLocalReviewDetails;
    update(nodeId: string, actor: string, body: unknown, view: BotLocalReviewDetails, now: number): {
        settings: BotLocalReviewSettings;
        restrictive: boolean;
    } | null;
}
