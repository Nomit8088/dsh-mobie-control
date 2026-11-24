import { type SessionReferenceCandidatesResult } from "@dsh-mobile/protocol";
import type { SessionControllerLike } from "./sessions.ts";
export declare class SessionReferenceService {
    private readonly controller;
    private readonly getService;
    constructor(controller: Pick<SessionControllerLike, "resolveAgent">, getService: (name: string) => unknown);
    private sources;
    get available(): boolean;
    list(raw: Record<string, unknown>, signal: AbortSignal, authorize: () => void): Promise<SessionReferenceCandidatesResult>;
}
