import type { PersonalBusiness, PersonalPeer } from '@dsh-mobile/protocol/personal-target';
import type { PersonalNode } from './personal-node.ts';
export declare const PERSONAL_BOT_CAPS: ("bot/turn/send" | "bot/turn/subscribe" | "bot/turn/status" | "bot/history" | "bot/model/options" | "bot/model/set" | "bot/thread/list" | "bot/thread/create" | "personal/operation/get" | "personal/device/unbind" | "personal/routes/get")[];
export declare function personalBotWitness(node: PersonalNode): string;
export declare class PersonalChat {
    private readonly node;
    private readonly history;
    private readonly ledger;
    private readonly streams;
    private readonly shutdown;
    private prepared?;
    private running?;
    static open(node: PersonalNode): Promise<PersonalChat>;
    private constructor();
    close(): Promise<void>;
    /** A committed turn may outlive its transport. Its original grant and local definition must
     * still be live. A new socket can only see the stream after subscribing under that same grant. */
    private grant;
    connect(peer: PersonalPeer): Promise<PersonalBusiness>;
    private status;
    private page;
    private subscribe;
    private run;
}
