import type { BotDispatchReceiptMilestone } from "@dsh-mobile/protocol";
export declare const dispatchReceiptText: Readonly<Record<BotDispatchReceiptMilestone, string>>;
export declare function isDispatchMilestone(value: string): value is BotDispatchReceiptMilestone;
export declare function projectDispatchReceiptText(role: string, id: string | undefined, text: string): string;
