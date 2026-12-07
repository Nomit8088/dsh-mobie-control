import {
  getNativeModule,
  type NativePlatformGeneration,
} from "../../modules/dsh-mobile-native/index.ts";
import {
  detectNativeBotComputerSupport,
  type NativeBotComputerSupport,
} from "./policy.ts";

export type { NativeBotComputerSupport };

export interface NativeBotComputerStartResult {
  localSessionId: string;
  localOrigin: string;
  bootstrapUrl: string;
  port: number;
}

export interface NativeBotComputerSnapshotStartResult {
  localSessionId: string;
}

export interface NativeBotComputerSnapshotPollResult {
  status: "connecting" | "ready" | "closed";
  seq: number;
  width?: number;
  height?: number;
  timestampMs?: number;
  unchanged?: boolean;
  jpegBase64?: string;
  closeCode?: number;
  closeReason?: string;
}

type OptionalBotComputerModule = {
  botComputerStreamStart?: (
    tailnetUrl: string,
    expectedSpkiB64: string,
    sessionId: string,
    ticket: string,
    generation: NativePlatformGeneration | null,
    viewerHtml: string | null,
  ) => Promise<NativeBotComputerStartResult>;
  botComputerSnapshotStart?: (
    tailnetUrl: string,
    expectedSpkiB64: string,
    sessionId: string,
    ticket: string,
    generation: NativePlatformGeneration | null,
  ) => Promise<NativeBotComputerSnapshotStartResult>;
  botComputerSnapshotPoll?: (
    localSessionId: string,
    afterSeq: number,
  ) => Promise<NativeBotComputerSnapshotPollResult>;
  botComputerStreamStop?: (localSessionId: string) => Promise<boolean>;
  botComputerStreamStopAll?: () => Promise<boolean>;
};

function resolveNative(): OptionalBotComputerModule | null {
  try {
    return getNativeModule() as OptionalBotComputerModule;
  } catch {
    return null;
  }
}

export function getNativeBotComputerSupport(
  nativeOverride?: OptionalBotComputerModule | null,
): NativeBotComputerSupport {
  const native = nativeOverride === undefined ? resolveNative() : nativeOverride;
  return detectNativeBotComputerSupport(native as Record<string, unknown> | null | undefined);
}

export async function startNativeBotComputerStream(input: {
  tailnetUrl: string;
  expectedSpkiB64: string;
  sessionId: string;
  ticket: string;
  generation?: NativePlatformGeneration | null;
  viewerHtml?: string | null;
}): Promise<NativeBotComputerStartResult> {
  const native = resolveNative();
  if (typeof native?.botComputerStreamStart !== "function") {
    throw new Error("当前 App 安装包版本过低，请更新 APK 后使用电脑屏幕观看与接管功能");
  }
  return await native.botComputerStreamStart(
    input.tailnetUrl,
    input.expectedSpkiB64,
    input.sessionId,
    input.ticket,
    input.generation ?? null,
    input.viewerHtml ?? null,
  );
}

export async function startNativeBotComputerSnapshot(input: {
  tailnetUrl: string;
  expectedSpkiB64: string;
  sessionId: string;
  ticket: string;
  generation?: NativePlatformGeneration | null;
}): Promise<NativeBotComputerSnapshotStartResult | null> {
  const native = resolveNative();
  if (typeof native?.botComputerSnapshotStart !== "function") return null;
  return await native.botComputerSnapshotStart(
    input.tailnetUrl,
    input.expectedSpkiB64,
    input.sessionId,
    input.ticket,
    input.generation ?? null,
  );
}

export async function pollNativeBotComputerSnapshot(
  localSessionId: string,
  afterSeq: number,
): Promise<NativeBotComputerSnapshotPollResult | null> {
  const native = resolveNative();
  if (typeof native?.botComputerSnapshotPoll !== "function") return null;
  return await native.botComputerSnapshotPoll(localSessionId, afterSeq);
}

export async function stopNativeBotComputerStream(localSessionId: string): Promise<void> {
  const native = resolveNative();
  if (typeof native?.botComputerStreamStop !== "function") return;
  await native.botComputerStreamStop(localSessionId).catch(() => undefined);
}

export async function stopAllNativeBotComputerStreams(): Promise<void> {
  const native = resolveNative();
  if (typeof native?.botComputerStreamStopAll !== "function") return;
  await native.botComputerStreamStopAll().catch(() => undefined);
}
