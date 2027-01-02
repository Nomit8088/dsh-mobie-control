/**
 * Extension RPC routing (schedules, plugin interactions, notifications,
 * attachments, deliverable files, device tools, pending approvals/questions)
 * extracted from Bridge.handleRequest.
 */
import { type ReqFrame, type ResFrame } from "@dsh-mobile/protocol";
import type { AttachmentScope, AttachmentService } from "./attachments.ts";
import type { DevPreviewService } from "./dev-preview.ts";
import type { DeviceConnectionInfo, DeviceToolChannel } from "./device-tools.ts";
import type { FilePreviewService } from "./file-preview.ts";
import type { FileService } from "./files.ts";
import type { ForgeBridgeService } from "./forge.ts";
import type { TerminalBridgeService } from "./terminal.ts";
import type { NotificationService } from "./notifications.ts";
import type { PendingManager } from "./pending.ts";
import type { PluginActionRegistry } from "./plugin-interactions.ts";
import type { ScheduleService } from "./schedules.ts";
import type { SessionListScope } from "./sessions.ts";
import type { MobileConnection } from "./transport.ts";
export interface ExtensionRpcContext {
    shared: boolean;
    listScope: SessionListScope | undefined;
    objectGuard: (() => void) | undefined;
    captureLocalScope(sessionId: string, authorize: () => void): Promise<{
        check: () => void;
    }>;
    handleNasRequest(connection: MobileConnection, frame: ReqFrame): Promise<ResFrame>;
    interactionGuard(connection: MobileConnection, capability: string): () => void;
    pluginSessionGuard(connection: MobileConnection, sessionId: string, guard: () => void, allowArchived: boolean): () => Promise<void>;
    attachmentScope(): AttachmentScope;
    fileScope(): {
        deviceId: string;
        bindingId: string;
        accountId?: string;
        authorize?: (() => void) | ((sessionId: string) => void);
    };
    previewContext(connection: MobileConnection, capability: string, guard?: () => void): {
        scope: {
            deviceId: string;
            bindingId: string;
        };
        connectionId: string;
        authorize: () => void;
    };
    deviceConnection(connection: MobileConnection): DeviceConnectionInfo;
    schedules: ScheduleService;
    pluginInteractions: PluginActionRegistry;
    notifications: NotificationService | undefined;
    attachments(): AttachmentService;
    files(): FileService;
    filePreviews(): FilePreviewService;
    deviceTools(): DeviceToolChannel;
    pending(): PendingManager;
    devPreview(): DevPreviewService | undefined;
    forge(): ForgeBridgeService | undefined;
    canUseForge(connection: MobileConnection): boolean;
    terminal(): TerminalBridgeService | undefined;
    canUseTerminal(connection: MobileConnection): boolean;
    setResponseFence?(frame: ReqFrame, fence: () => void): void;
}
export declare function dispatchExtensionRpc(ctx: ExtensionRpcContext, connection: MobileConnection, frame: ReqFrame): Promise<ResFrame | undefined>;
