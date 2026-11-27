import { getNativeModule } from "../../modules/dsh-mobile-native/index.ts";
import { detectNativeDevPreviewSupport, type NativeDevPreviewSupport } from "./policy.ts";

export type { NativeDevPreviewSupport };

export interface NativeDevPreviewStartResult {
  localSessionId: string;
  localOrigin: string;
  bootstrapUrl: string;
  port: number;
}

export interface NativeDevPreviewScreenshotResult {
  uri: string;
  width: number;
  height: number;
  byteLength: number;
  mediaType: "image/jpeg";
}

type OptionalDevPreviewModule = {
  devPreviewStart?: (
    targetOrigin: string,
    expectedSpkiB64: string,
    previewId: string,
    previewToken: string,
    initialPath: string,
  ) => Promise<NativeDevPreviewStartResult>;
  devPreviewStop?: (localSessionId: string) => Promise<boolean>;
  devPreviewStopAll?: () => Promise<boolean>;
  captureDevPreviewScreenshot?: () => Promise<NativeDevPreviewScreenshotResult>;
};

function resolveNative(): OptionalDevPreviewModule | null {
  try {
    return getNativeModule() as OptionalDevPreviewModule;
  } catch {
    return null;
  }
}

export function getNativeDevPreviewSupport(nativeOverride?: OptionalDevPreviewModule | null): NativeDevPreviewSupport {
  const native = nativeOverride === undefined ? resolveNative() : nativeOverride;
  return detectNativeDevPreviewSupport(native as Record<string, unknown> | null | undefined);
}

export async function startNativeDevPreview(input: {
  targetOrigin: string;
  expectedSpkiB64: string;
  previewId: string;
  previewToken: string;
  initialPath: string;
}): Promise<NativeDevPreviewStartResult> {
  const native = resolveNative();
  if (typeof native?.devPreviewStart !== "function") {
    throw new Error("当前 App 安装包版本过低，请更新 APK 后使用宿主机网页预览");
  }
  return await native.devPreviewStart(
    input.targetOrigin,
    input.expectedSpkiB64,
    input.previewId,
    input.previewToken,
    input.initialPath,
  );
}

export async function stopNativeDevPreview(localSessionId: string): Promise<void> {
  const native = resolveNative();
  if (typeof native?.devPreviewStop !== "function") return;
  await native.devPreviewStop(localSessionId).catch(() => undefined);
}

export async function stopAllNativeDevPreviews(): Promise<void> {
  const native = resolveNative();
  if (typeof native?.devPreviewStopAll !== "function") return;
  await native.devPreviewStopAll().catch(() => undefined);
}

export async function captureNativeDevPreviewScreenshot(): Promise<NativeDevPreviewScreenshotResult> {
  const native = resolveNative();
  if (typeof native?.captureDevPreviewScreenshot !== "function") {
    throw new Error("当前安装包不支持自动截屏，请使用系统截屏后从相册添加");
  }
  return await native.captureDevPreviewScreenshot();
}
