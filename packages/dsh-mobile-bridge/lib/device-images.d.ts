import { type DeviceControlImage, type DeviceControlArtifactReadValue } from "@dsh-mobile/protocol";
import type { HostAgent } from "./device-task-owners.ts";
export interface SavedDeviceImage {
    attachmentId: string;
    mediaType: string;
    bytes: number;
    width: number;
    height: number;
    originalDimensions?: {
        width: number;
        height: number;
    };
}
export interface DeviceImageStore {
    imageLimits: {
        maxImageBytes: number;
        maxMessageImageBytes: number;
        maxImagePixels: number;
        maxImageDimension: number;
        mediaTypes: readonly string[];
    };
    saveImage(input: {
        data: Uint8Array;
        mediaType: string;
        name?: string;
    }): Promise<SavedDeviceImage>;
}
export interface ModelInfoResolver {
    resolveModelInfo(provider: string, model: string, signal: AbortSignal): Promise<{
        inputModalities?: readonly string[];
    }>;
}
/** Check the exact current route, using the same request-header precedence as the Host image tool. */
export declare function assertDeviceImageRoute(agent: HostAgent, llm: ModelInfoResolver | undefined, signal: AbortSignal): Promise<void>;
/** Assemble only complete, hash-checked images; partial buffers never reach attachments or a model. */
export declare function receiveDeviceImage(input: DeviceControlImage, store: DeviceImageStore, read: (offset: number, maxBytes: number) => Promise<DeviceControlArtifactReadValue>, assertCurrent: () => void): Promise<{
    attachment: SavedDeviceImage;
    imageToScreen: DeviceControlImage["imageToScreen"];
}>;
