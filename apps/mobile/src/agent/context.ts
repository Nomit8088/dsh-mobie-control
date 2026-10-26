/** Binds supported skills to native entry points and the policy-enforcing local executor. */
import { SkillError, type SkillContext, type SkillFileRoot } from "./skills.ts";
import type { DeviceKernel } from "../device/executor.ts";

interface NativeSkillModule {
  openCalendarDraft?(title: string, beginMs?: number, endMs?: number, note?: string): Promise<boolean>;
  openSmsDraft?(phoneNumber: string, body: string): Promise<boolean>;
  openDeepLink?(url: string): Promise<boolean>;
}

export interface LocalSkillExecutor {
  executeLocal(tool: string, args: Record<string, unknown>, options?: { signal?: AbortSignal; deadlineMs?: number }): Promise<unknown>;
}

function rootRows(value: unknown): SkillFileRoot[] {
  const roots = Array.isArray(value) ? value : typeof value === "object" && value !== null &&
    (value as { ok?: unknown }).ok !== false ? (value as { roots?: unknown }).roots : undefined;
  if (!Array.isArray(roots) || roots.some((row: unknown) => typeof row !== "object" || row === null ||
    typeof (row as SkillFileRoot).path !== "string" || !(row as SkillFileRoot).path.trim() ||
    ((row as SkillFileRoot).displayName !== undefined && typeof (row as SkillFileRoot).displayName !== "string") ||
    ((row as SkillFileRoot).writable !== undefined && typeof (row as SkillFileRoot).writable !== "boolean"))) {
    throw new SkillError("invalid-result", "设备执行器返回了无效的文件夹列表");
  }
  return roots.map((row: SkillFileRoot) => ({ path: row.path,
    ...(row.displayName === undefined ? {} : { displayName: row.displayName }),
    ...(row.writable === undefined ? {} : { writable: row.writable }) }));
}

export function createNativeSkillContext(native: NativeSkillModule, kernel: DeviceKernel, executor?: LocalSkillExecutor): SkillContext {
  const execute = async (tool: string, args: Record<string, unknown>, signal?: AbortSignal) => {
    signal?.throwIfAborted();
    const value = await executor!.executeLocal(tool, args, signal === undefined ? {} : { signal });
    signal?.throwIfAborted();
    return value;
  };
  return {
    ...(typeof kernel.mediaRecent === "function" ? { mediaRecent: (limit: number, days?: number) => kernel.mediaRecent(limit, days) } : {}),
    ...(typeof kernel.calendarUpcoming === "function" ? { calendarUpcoming: (days: number, max: number) => kernel.calendarUpcoming(days, max) } : {}),
    ...(typeof native.openCalendarDraft === "function" ? {
      // Preserve positional undefined arguments; note must never slide into a timestamp slot.
      openCalendarDraft: (title: string, beginMs?: number, endMs?: number, note?: string) => native.openCalendarDraft!(title, beginMs, endMs, note),
    } : {}),
    ...(typeof native.openSmsDraft === "function" ? { openSmsDraft: (phoneNumber: string, body: string) => native.openSmsDraft!(phoneNumber, body) } : {}),
    ...(typeof native.openDeepLink === "function" ? { openDeepLink: (url: string) => native.openDeepLink!(url) } : {}),
    ...(typeof executor?.executeLocal === "function" ? {
      listFileRoots: async (signal?: AbortSignal) => rootRows(await execute("fs.roots", {}, signal)),
      fsList: (root: string, max: number, signal?: AbortSignal) => execute("fs.list", { root, max }, signal),
      fsRead: (path: string, offset: number, maxBytes: number, signal?: AbortSignal) => execute("fs.read", { path, offset, maxBytes }, signal),
      ...(typeof kernel.fsWrite === "function" ? {
        fsWrite: (path: string, dataBase64: string, append: boolean, signal?: AbortSignal) => execute("fs.write", { path, data: dataBase64, append }, signal),
      } : {}),
    } : {}),
    now: () => Date.now(),
  };
}
