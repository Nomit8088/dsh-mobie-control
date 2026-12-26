import type { MacBrowserAction } from "@dsh-mobile/protocol";
import { type BinaryVideoFrame, type KeyboardActionParams, type MouseActionParams } from "./types.ts";
interface Owner {
    accountId: string;
    botId: string;
    threadId?: string;
}
interface Options {
    rootDir: string;
    width: number;
    height: number;
}
/** Only the persistent headless context owns browser input. Never attach to a user's GUI browser. */
export declare class BrowserManager {
    private readonly options;
    private readonly sessions;
    private readonly queues;
    private seq;
    private ref;
    constructor(options: Options);
    invalidateApprovals(): void;
    private launch;
    private remove;
    private dispose;
    private touch;
    private scheduled;
    close(owner?: {
        accountId: string;
        botId?: string;
    }): Promise<void>;
    private status;
    private newTab;
    run(owner: Owner, input: MacBrowserAction, signal?: AbortSignal): Promise<Record<string, unknown>>;
    private capture;
    frame(owner: Owner): Promise<BinaryVideoFrame>;
    private input;
    mouse(owner: Owner, params: MouseActionParams, signal?: AbortSignal): Promise<void>;
    keyboard(owner: Owner, params: KeyboardActionParams, signal?: AbortSignal): Promise<void>;
}
export {};
