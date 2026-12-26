import type { ElementHandle, Page } from "playwright-core";
import { type MacBrowserAction, type MacBrowserEvidence } from "@dsh-mobile/protocol";
export declare const sensitive: RegExp;
export declare const isIssueList: (raw: string) => boolean;
export declare function plainLink(handle: ElementHandle, source: string, expected: string): Promise<boolean>;
export type IssueReview = Omit<MacBrowserEvidence, "token" | "expiresAt" | "tabId" | "targetHash"> & {
    href: string;
};
export declare function issueReview(raw: string, input: MacBrowserAction, handle: ElementHandle, tag: string, markup: string): Promise<IssueReview | undefined>;
export declare function navigateIssues(page: Page, href: string, current: () => boolean, signal: AbortSignal): Promise<void>;
