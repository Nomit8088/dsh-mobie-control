import { type PendingItem, type PersonalRpc } from '@dsh-mobile/protocol';
import type { PersonalPeer } from '@dsh-mobile/protocol/personal-target';
import type { Bridge } from './bridge.ts';
type Deps = ReturnType<Bridge['personalDependencies']>;
type Peer = Pick<PersonalPeer, 'bindingId' | 'grantRev' | 'connectionId' | 'emit'>;
type Kind = PendingItem['kind'];
type Decision = PersonalRpc<'approval/respond' | 'question/respond'>;
export type PendingGrant = {
    kinds: Kind[];
    proof: {
        environment: string;
        permission: string;
    };
};
export declare const PENDING_METHODS: readonly ["pending/list", "approval/respond", "question/respond"];
export declare function pendingCaps(deps: Deps): string[];
export declare function personalPending(deps: Deps, peer: Peer, caps: Set<string>, grant: (id: string) => PendingGrant | undefined, subscriptions: (id: string) => string[]): {
    list: () => {
        revision: number;
        items: ({
            interactionKey: string;
            commandText?: string;
            diffText?: string;
            kind: "approval";
            pendingId: string;
            sessionId: string;
            agentId: string;
            toolName: string;
            callId?: string;
            reason?: string;
            displayReason?: string;
            createdAt: number;
            expiresAt?: number;
            answerable: boolean;
            workspaceId?: string;
        } | {
            interactionKey: string;
            questions: {
                options?: {
                    description?: string | undefined;
                    label: string;
                }[] | undefined;
                multiSelect?: boolean | undefined;
                header?: string | undefined;
                id: string;
                question: string;
            }[];
            kind: "question";
            pendingId: string;
            sessionId: string;
            agentId: string;
            callId: string;
            phase: "open" | "continued";
            answerPath: "waterfall" | "answer";
            createdAt: number;
            expiresAt?: number;
            answerable: boolean;
            workspaceId?: string;
        })[];
    };
    check: (req: Decision) => {
        readonly kind: "approval" | "question";
        readonly source: {
            auditId: string;
            callId: string;
            callHash: string;
        } | {
            continued: boolean;
            callId: string;
            callHash: string;
        };
        readonly token: object;
    };
    respond: (req: Decision) => Promise<{
        submitted: boolean;
        settleState: string;
    }>;
    reconcile: (operationId: string, sessionId: string, method: Decision["method"], confirm: (digest: string) => void) => Promise<void>;
    close(): void;
} | undefined;
export {};
