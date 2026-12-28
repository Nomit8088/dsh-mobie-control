import { type AssistantInnerFrame, type RawSessionEvent, type SessionRecord, type SessionSnapshot } from '@dsh-mobile/protocol';
import type { Bridge } from './bridge.ts';
type Deps = ReturnType<Bridge['personalDependencies']>;
type Session = {
    id: string;
    header: {
        id: string;
        origin?: string;
    };
};
type Sessions = {
    get(id: string): Session | undefined;
    flush(session: Session): Promise<boolean>;
};
export declare function deny(): never;
export declare function hostSessions({ ctx }: Deps): Sessions;
export declare function checkLiveWrite(deps: Deps, id: string, expected: {
    environment: string;
    permission: string;
}): Session;
export declare function workspaceProof(deps: Deps, id: string): {
    environment: string;
    permission: string;
};
/** A cold policy must come from the recorded overrides, without activating the Agent. */
export declare function captureWrite(deps: Deps, id: string): Promise<{
    proof: {
        environment: string;
        permission: string;
    };
    check: () => void;
}>;
/** Keep the durable sequence dense while withholding internal context, tool input, files and host coordinates. */
export declare function projectEvent({ type, seq, time, data, surfaceOp }: RawSessionEvent): RawSessionEvent;
export declare function projectRecord(record: SessionRecord): SessionRecord;
export declare function projectAssistant(frame: AssistantInnerFrame): AssistantInnerFrame;
export declare function projectSnapshot(id: string, opening: SessionSnapshot, pendingOnHost?: boolean): SessionSnapshot;
export {};
