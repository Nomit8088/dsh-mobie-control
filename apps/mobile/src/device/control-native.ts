/** Narrow adapter to the Android native authority; old APKs fail closed for v2. */
import { ControlError, decodeBase64 } from "./control-service.ts";
import type { NativeControlAdapter, NativeControlContext, NativeControlOutcome } from "./control-types.ts";
import type { DeviceKernel } from "./executor.ts";
import type { DshMobileNativeApi } from "../../modules/dsh-mobile-native/index.ts";
export type NativeControlModule = Partial<Pick<DshMobileNativeApi,
  "deviceControlInstallContext" | "deviceControlRevokeTask" | "deviceControlInvalidateTask" |
  "deviceControlCheckContext" | "deviceControlExecute" | "deviceControlReadArtifact">>;
const contextValue = (context: NativeControlContext): NativeControlContext => ({ ...context });
function unavailable(name: string): never { throw new ControlError("device/version-unsupported", "当前手机安装包不支持原生控制闸门：" + name); }
function nativeError(error: unknown): never {
  if (error instanceof ControlError) throw error;
  const value = error as { code?: unknown; message?: unknown };
  const message = typeof value?.message === "string" ? value.message : "Android control failed";
  const match = message.match(/device\/[a-z-]+/);
  throw new ControlError(typeof value?.code === "string" && value.code.startsWith("device/") ? value.code : match?.[0] ?? "device/native-error", message);
}
export function createNativeControlAdapter(native: NativeControlModule, options: { platformKernel?: DeviceKernel } = {}): NativeControlAdapter {
  const check = async (context: NativeControlContext): Promise<void> => {
    if (!native.deviceControlCheckContext) unavailable("checkContext");
    try { await native.deviceControlCheckContext(contextValue(context)); } catch (error) { nativeError(error); }
  };
  return {
    async installContext(context) {
      if (!native.deviceControlInstallContext) unavailable("installContext");
      try { await native.deviceControlInstallContext(contextValue(context)); } catch (error) { nativeError(error); }
    },
    async revokeTask(taskId) {
      if (!native.deviceControlRevokeTask) unavailable("revokeTask");
      try { await native.deviceControlRevokeTask(taskId); } catch (error) { nativeError(error); }
    },
    async invalidateTask(taskId) {
      if (!native.deviceControlInvalidateTask) unavailable("invalidateTask");
      try { await native.deviceControlInvalidateTask(taskId); } catch (error) { nativeError(error); }
    },
    checkContext: check,
    async execute(input): Promise<NativeControlOutcome> {
      await check(input.context);
      // These structured capabilities remain independent of accessibility and screen leases.
      if (input.operation === "media.recent" || input.operation === "calendar.upcoming") {
        const resource = input.context.resources.find((r) => r.resourceId === input.input.resourceId);
        const kind = input.operation === "media.recent" ? "media" : "calendar";
        if (!resource || resource.kind !== kind || !resource.actions.includes("read")) throw new ControlError("device/permission-revoked", "structured resource is not authorized");
        const kernel = options.platformKernel; if (!kernel) unavailable("structured capability");
        const limit = typeof input.input.limit === "number" ? Math.max(1, Math.min(100, input.input.limit)) : 20;
        const days = typeof input.input.days === "number" ? Math.max(1, Math.min(kind === "calendar" ? 31 : 366, input.input.days)) : undefined;
        try {
          const result = kind === "media" ? { items: await kernel.mediaRecent(limit, days) } : { events: await kernel.calendarUpcoming(days ?? 7, limit) };
          await check(input.context); return { effect: "executed", verification: "not_checked", result };
        } catch (error) { nativeError(error); }
      }
      if (!native.deviceControlExecute) unavailable("execute");
      try {
        const args = { ...input.input };
        if (input.operation === "ui.observe") { args.includeImage = args.image !== false; args.maxNodes = args.nodes === false ? 0 : 200; delete args.image; delete args.nodes; }
        if (input.operation === "file.list" || input.operation === "file.search") { args.max = args.limit ?? 50; delete args.limit; }
        if (args.mediaType !== undefined) { args.mimeType = args.mediaType; delete args.mediaType; }
        const result = await native.deviceControlExecute({ ...input, context: contextValue(input.context), input: args });
        if (!["not_started", "executed", "unknown"].includes(String(result.effect))) throw new ControlError("device/result-unknown", "native result has no confirmed effect");
        // Preserve verified metadata even when release is revoked; never release content on a stale context.
        try { await check(input.context); }
        catch { return { effect: result.effect, verification: result.verification ?? "not_checked", error: { code: "device/permission-revoked", message: "内容释放前权限已失效", retryable: false } }; }
        return result;
      } catch (error) { nativeError(error); }
    },
    async readArtifact(context, artifactId, offset, maxBytes) {
      if (!native.deviceControlReadArtifact) unavailable("readArtifact");
      try {
        await check(context); const raw = await native.deviceControlReadArtifact(contextValue(context), artifactId, offset, maxBytes); await check(context);
        const data = typeof raw.data === "string" ? raw.data : ""; const length = decodeBase64(data, maxBytes).length;
        const total = typeof raw.totalBytes === "number" ? raw.totalBytes : raw.bytes;
        if (raw.offset !== offset || typeof total !== "number" || offset + length > total || raw.eof !== (offset + length === total) || typeof raw.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(raw.sha256)) throw new ControlError("device/conflict", "native image chunk metadata inconsistent");
        return { artifactId, offset, data, length, bytes: length, totalBytes: total, mediaType: raw.mediaType ?? "image/jpeg", sha256: raw.sha256, eof: raw.eof };
      } catch (error) { nativeError(error); }
    },
  };
}
