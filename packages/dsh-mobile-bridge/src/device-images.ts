import { createHash } from "node:crypto";
import { BridgeError, DEVICE_CONTROL_LIMITS, validateDeviceControlArtifactRead, validateDeviceControlImage, type DeviceControlImage, type DeviceControlArtifactReadValue } from "@dsh-mobile/protocol";
import type { HostAgent } from "./device-task-owners.ts";

export interface SavedDeviceImage {
  attachmentId: string; mediaType: string; bytes: number; width: number; height: number;
  originalDimensions?: { width: number; height: number };
}
export interface DeviceImageStore {
  imageLimits: { maxImageBytes: number; maxMessageImageBytes: number; maxImagePixels: number; maxImageDimension: number; mediaTypes: readonly string[] };
  saveImage(input: { data: Uint8Array; mediaType: string; name?: string }): Promise<SavedDeviceImage>;
}
export interface ModelInfoResolver {
  resolveModelInfo(provider: string, model: string, signal: AbortSignal): Promise<{ inputModalities?: readonly string[] }>;
}
/** Check the exact current route, using the same request-header precedence as the Host image tool. */
export async function assertDeviceImageRoute(agent: HostAgent, llm: ModelInfoResolver | undefined, signal: AbortSignal): Promise<void> {
  const routed = agent.session.requestHeader?.()?.config;
  const provider = routed?.provider ?? agent.options?.provider;
  const model = routed?.model ?? agent.options?.model;
  if (!llm || !provider || !model) throw new BridgeError("device/model-unsupported", "The actual model route could not be resolved");
  const info = await llm.resolveModelInfo(provider, model, signal);
  if (!info.inputModalities?.includes("image")) throw new BridgeError("device/model-unsupported", "The actual model route does not declare image input");
}

/** Assemble only complete, hash-checked images; partial buffers never reach attachments or a model. */
export async function receiveDeviceImage(
  input: DeviceControlImage,
  store: DeviceImageStore,
  read: (offset: number, maxBytes: number) => Promise<DeviceControlArtifactReadValue>,
  assertCurrent: () => void,
): Promise<{ attachment: SavedDeviceImage; imageToScreen: DeviceControlImage["imageToScreen"] }> {
  const image = validateDeviceControlImage(input);
  const limits = store.imageLimits;
  const maxBytes = Math.min(DEVICE_CONTROL_LIMITS.artifactMaxBytes, limits.maxImageBytes, limits.maxMessageImageBytes);
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0 || image.bytes > maxBytes ||
      image.width * image.height > Math.min(DEVICE_CONTROL_LIMITS.imageMaxPixels, limits.maxImagePixels) ||
      image.width > limits.maxImageDimension || image.height > limits.maxImageDimension || !limits.mediaTypes.includes(image.mediaType)) {
    throw new BridgeError("device/too-large", "The screenshot exceeds the deployment image budget");
  }
  const data = Buffer.alloc(image.bytes);
  try {
    for (let offset = 0; offset < image.bytes;) {
      assertCurrent();
      const requested = Math.min(DEVICE_CONTROL_LIMITS.artifactChunkBytes, image.bytes - offset);
      const chunk = validateDeviceControlArtifactRead(await read(offset, requested));
      assertCurrent();
      if (chunk.artifactId !== image.artifactId || chunk.offset !== offset || chunk.bytes !== image.bytes || chunk.sha256 !== image.sha256 || chunk.length > requested || chunk.length === 0) {
        throw new BridgeError("device/conflict", "Screenshot chunk identity or offset changed");
      }
      Buffer.from(chunk.data, "base64").copy(data, offset);
      offset += chunk.length;
    }
    if (createHash("sha256").update(data).digest("hex") !== image.sha256) throw new BridgeError("device/conflict", "Screenshot checksum does not match");
    assertCurrent();
    const attachment = await store.saveImage({ data, mediaType: image.mediaType, name: "phone-observation" });
    assertCurrent();
    if (!(attachment.width > 0 && attachment.height > 0) ||
        (attachment.originalDimensions !== undefined && (attachment.originalDimensions.width !== image.width || attachment.originalDimensions.height !== image.height)) ||
        (attachment.originalDimensions === undefined && (attachment.width !== image.width || attachment.height !== image.height))) {
      throw new BridgeError("device/capture-unavailable", "Screenshot normalization changed its orientation or unverified geometry");
    }
    return { attachment, imageToScreen: {
      scaleX: image.imageToScreen.scaleX * image.width / attachment.width,
      scaleY: image.imageToScreen.scaleY * image.height / attachment.height,
      offsetX: image.imageToScreen.offsetX,
      offsetY: image.imageToScreen.offsetY,
    } };
  } finally { data.fill(0); }
}
