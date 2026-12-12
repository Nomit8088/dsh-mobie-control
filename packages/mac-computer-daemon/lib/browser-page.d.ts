import type { ElementHandle, Page } from "playwright-core";
import type { MacBrowserAction } from "@dsh-mobile/protocol";
import type { KeyboardActionParams, MouseActionParams } from "./types.ts";
export interface Tab {
    id: string;
    thread?: string;
    page: Page;
    refs: Map<string, ElementHandle>;
    revision: number;
    pending?: {
        hash: string;
        until: number;
    };
}
export declare function invalidate(tab: Tab): void;
export declare function describe(handle: ElementHandle): Promise<{
    tag: string;
    role: string | null;
    type: string | null;
    name: string;
    href: string;
    download: boolean;
    form: boolean;
    sensitive: boolean;
}>;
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
export declare function authorize(tab: Tab, input: MacBrowserAction, reason: string | undefined, target: unknown): {
    approvalRequired: boolean;
    reason: string | undefined;
} | undefined;
export declare const pageKeys: Set<string>;
export declare function point(page: Page, x?: number, y?: number): readonly [number, number];
export declare function sendMouse(page: Page, input: MouseActionParams): Promise<void>;
export declare function sendKeyboard(page: Page, input: KeyboardActionParams): Promise<void>;
