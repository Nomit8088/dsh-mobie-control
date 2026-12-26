import { type MacBrowserAction, type MacBrowserEvidence } from "@dsh-mobile/protocol";
import type { ComputerBridgeServer } from "../computer-bridge.ts";
import type { MountAdminComputerToolsOptions } from "./computer.ts";
import type { BotToolMap } from "./registry.ts";
export declare const MAC_BROWSER = "bot_computer_browser";
export declare const MAC_BROWSER_CONFIRM = "bot_computer_browser_confirm";
export declare function browserOutcome(record: Record<string, unknown>): "unknown" | "failed" | "succeeded" | "not_executed";
interface PendingAction {
    readonly requestId: string;
    readonly input: MacBrowserAction;
    readonly reason: string;
    readonly host?: string;
    readonly label?: string;
    readonly evidence?: MacBrowserEvidence;
    readonly generation: number;
    autoCheck?: () => boolean;
    dispatched?: boolean;
}
export type BrowserApprovalDetails = (args: Record<string, unknown>) => {
    title: string;
    summary: string;
    preview: Record<string, unknown>;
    binding: Record<string, unknown>;
    pending: PendingAction;
} | undefined;
export declare function mountMacBrowser(tools: BotToolMap, options: MountAdminComputerToolsOptions, bridge: ComputerBridgeServer, audit: (tool: string, outcome: string) => void, sanitize: (text: string, limit: number) => string): BrowserApprovalDetails;
export {};
