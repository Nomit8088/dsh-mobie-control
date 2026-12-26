import type { ElementHandle, Page } from "playwright-core";
import { type MacBrowserAction } from "@dsh-mobile/protocol";
import { type IssueReview } from "./browser-review.ts";
import type { KeyboardActionParams, MouseActionParams } from "./types.ts";
export interface Tab {
    id: string;
    thread?: string;
    page: Page;
    refs: Map<string, {
        handle: ElementHandle;
        digest?: string;
    }>;
    revision: number;
    pending?: {
        hash: string;
        until: number;
        token?: string;
    };
}
export declare function invalidate(tab: Tab): void;
export declare function describe(handle: ElementHandle, inspectControl?: boolean): Promise<{
    markup: string | undefined;
    tag: string;
    role: string | null;
    type: string | null;
    name: string;
    href: string;
    download: boolean;
    form: boolean;
    sensitive: boolean;
}>;
export declare const controlDigest: (markup?: string) => string | undefined;
export declare function snapshot(tab: Tab, nextId: () => string, signal: AbortSignal): Promise<{
    text: string;
    elements: {
        tag: string;
        role: string | null;
        type: string | null;
        name: string;
        href: string;
        download: boolean;
        form: boolean;
        sensitive: boolean;
        ref: string;
    }[];
}>;
export declare function approvalReason(input: MacBrowserAction, element: Awaited<ReturnType<typeof describe>> | undefined, autoDownload: boolean): "Upload a local file to this page" | "Save a file in the Bot downloads folder" | "Click may submit data or change website state" | "Key may activate a control" | "Selection may change website state" | "Enter data into a sensitive or unrecognized field" | undefined;
export declare function authorize(tab: Tab, input: MacBrowserAction, reason: string | undefined, target: unknown, issue?: IssueReview): {
    approvalRequired: boolean;
    reason: string | undefined;
    evidence: import("@dsh-mobile/protocol").MacBrowserEvidence;
} | {
    approvalRequired: boolean;
    reason: string | undefined;
    evidence?: undefined;
} | undefined;
export declare const pageKeys: Set<string>;
export declare function point(page: Page, x?: number, y?: number): readonly [number, number];
export declare function sendMouse(page: Page, input: MouseActionParams): Promise<void>;
export declare function sendKeyboard(page: Page, input: KeyboardActionParams): Promise<void>;
