import type { ComputerBridgeServer } from "../computer-bridge.ts";
import type { MountAdminComputerToolsOptions } from "./computer.ts";
import type { BotToolMap } from "./registry.ts";
export declare const MAC_BROWSER = "bot_computer_browser";
export declare const MAC_BROWSER_CONFIRM = "bot_computer_browser_confirm";
export type BrowserApprovalDetails = (args: Record<string, unknown>) => {
    title: string;
    summary: string;
    preview: Record<string, unknown>;
    binding: Record<string, unknown>;
} | undefined;
export declare function mountMacBrowser(tools: BotToolMap, options: MountAdminComputerToolsOptions, bridge: ComputerBridgeServer, audit: (tool: string, outcome: string) => void, sanitize: (text: string, limit: number) => string): BrowserApprovalDetails;
