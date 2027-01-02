import { type BotRpcArgsMap } from './bot-frames.ts';
import { type PersonalKind } from './personal-access.ts';
import { type PersonalErrorCode } from './personal-handshake.ts';
import type { MethodArgsMap } from './methods.ts';
declare const workbench: readonly ["session/list/page", "session/subscribe", "session/unsubscribe", "session/history", "session/send", "session/create", "pending/list", "approval/respond", "question/respond", "file/list", "file/stat", "file/read", "file/read/abort", "terminal/list", "terminal/environment", "terminal/shells", "terminal/create", "terminal/rename", "terminal/close", "terminal/hand-back", "terminal/attach", "terminal/detach", "terminal/input", "terminal/resize"];
declare const bot: readonly ["bot/thread/list", "bot/thread/create", "bot/history", "bot/turn/send", "bot/turn/subscribe", "bot/turn/status", "bot/model/options", "bot/model/set"];
export declare const PERSONAL_METHODS: {
    readonly workbench: readonly ["personal/operation/get", "personal/device/unbind", "personal/routes/get", "session/list/page", "session/subscribe", "session/unsubscribe", "session/history", "session/send", "session/create", "pending/list", "approval/respond", "question/respond", "file/list", "file/stat", "file/read", "file/read/abort", "terminal/list", "terminal/environment", "terminal/shells", "terminal/create", "terminal/rename", "terminal/close", "terminal/hand-back", "terminal/attach", "terminal/detach", "terminal/input", "terminal/resize"];
    readonly bot: readonly ["personal/operation/get", "personal/device/unbind", "personal/routes/get", "bot/thread/list", "bot/thread/create", "bot/history", "bot/turn/send", "bot/turn/subscribe", "bot/turn/status", "bot/model/options", "bot/model/set"];
};
export declare const PERSONAL_WRITES: readonly ["session/send", "session/create", "approval/respond", "question/respond", "bot/thread/create", "bot/turn/send", "bot/model/set", "personal/device/unbind"];
export declare const PERSONAL_STATUSES: readonly ["not_dispatched", "intent", "dispatching", "accepted", "running", "completed", "failed", "cancelled", "incomplete", "unknown"];
export type PersonalStatus = typeof PERSONAL_STATUSES[number];
export type PersonalWrite = typeof PERSONAL_WRITES[number];
export type PersonalOperation = {
    operationId: string;
    status: 'unknown';
} | {
    operationId: string;
    method: PersonalWrite;
    status: PersonalStatus;
    resourceId?: string;
    resultId?: string;
};
type PendingEvidence = {
    sessionId: string;
    interactionKey: string;
};
type PersonalArgs = Pick<BotRpcArgsMap, typeof bot[number]> & Pick<MethodArgsMap, Exclude<typeof workbench[number], 'session/list/page' | 'session/create' | 'approval/respond' | 'question/respond' | 'session/send'>> & {
    'session/list/page': {
        limit: number;
        cursor?: string;
    };
    'session/create': {
        workspaceId: string;
    };
    'session/send': {
        sessionId: string;
        requestId: string;
        mode: 'queue';
        content: [{
            type: 'text';
            text: string;
        }];
    };
    'approval/respond': MethodArgsMap['approval/respond'] & PendingEvidence;
    'question/respond': MethodArgsMap['question/respond'] & PendingEvidence;
    'personal/operation/get': {
        operationId: string;
    };
    'personal/routes/get': Record<string, never>;
    'personal/device/unbind': {
        expectedRev: number;
    };
};
export type PersonalMethod = keyof PersonalArgs;
export type PersonalRpc<M extends PersonalMethod = PersonalMethod> = M extends PersonalMethod ? {
    t: 'req';
    id: string;
    method: M;
    args: PersonalArgs[M];
} & (M extends PersonalWrite ? {
    operationId: string;
} : {
    operationId?: never;
}) : never;
export type PersonalResponse = {
    t: 'res';
    id: string;
} & ({
    ok: true;
    value: unknown;
} | {
    ok: false;
    error: {
        code: PersonalErrorCode;
    };
});
export declare const isPersonalOperationId: (v: unknown) => v is string;
export declare const isPersonalWrite: (v: unknown) => v is PersonalWrite;
/** The caller still intersects this allowlist with negotiated methods, current grant and resource ownership. */
export declare function parsePersonalRpc(value: unknown, kind: PersonalKind): PersonalRpc | null;
export declare function parsePersonalOperation(value: unknown): PersonalOperation | null;
/** Response values use method-specific business codecs, e.g. maps keyed by opaque session IDs. */
export declare function parsePersonalResponse(v: unknown): PersonalResponse | null;
export {};
