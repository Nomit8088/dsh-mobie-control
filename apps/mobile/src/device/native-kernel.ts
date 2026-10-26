/**
 * Native-module adapter for the D1 read-only device kernel
 * (protocol §5.12). RN-only by design: the orchestration in executor.ts stays
 * unit-testable. Every native failure maps to a DeviceExecutorError whose code
 * follows the device/* namespace so the bridge and the model see stable codes.
 */
import { DeviceExecutorError, type DeviceKernel, type DeviceToolState } from "./executor.ts";

interface NativeDeviceModule {
  devicePermissionStates(): Promise<Array<{ id: string; v: number; state: string; granted?: string[] }>>;
  ensureDevicePermission(permission: string): Promise<boolean>;
  deviceFsList(root: string, max: number): Promise<Array<{ name: string; path?: string; kind: string; bytes?: number }>>;
  deviceFsRead(path: string, offset: number, maxBytes: number): Promise<{ data: string; bytes: number; eof: boolean }>;
  deviceFsWrite?(path: string, dataBase64: string, append: boolean): Promise<{ bytes: number }>;
  deviceMediaRecent(limit: number, days?: number): Promise<Array<Record<string, unknown>>>;
  deviceCalendarUpcoming(days: number, max: number): Promise<Array<Record<string, unknown>>>;
}

const VALID_STATES = new Set(["granted", "partial", "denied", "unavailable", "unsupported"]);

/** Default freshness window for the allowed-roots view. */
export const DEFAULT_ROOTS_TTL_MS = 2_000;

export interface NativeDeviceKernelOptions {
  /**
   * How long a roots snapshot may be reused. `0` disables caching entirely
   * (read-through on every call) — the test hook for "a SAF folder added
   * during the session becomes visible on the next call".
   */
  rootsTtlMs?: number;
  /** Clock injection for TTL tests. */
  now?: () => number;
}

/**
 * Native-module adapter for the D1 read-only device kernel.
 *
 * Roots are NOT cached for the process lifetime: the user can add or revoke a
 * SAF folder mid-session, so the containment view is re-read once the TTL
 * expires (and always before `fs.*`, which run on the wire-triggered path).
 */
export function createNativeDeviceKernel(native: NativeDeviceModule, options: NativeDeviceKernelOptions = {}): DeviceKernel {
  const rootsTtlMs = options.rootsTtlMs ?? DEFAULT_ROOTS_TTL_MS;
  const now = options.now ?? (() => Date.now());
  /** Last roots read; `null` means "nothing read yet", not "no roots". */
  let roots: string[] | null = null;
  let rootsAt = 0;
  let refreshing: Promise<void> | null = null;

  const refreshRoots = async (force = false): Promise<void> => {
    if (!force && roots !== null && rootsTtlMs > 0 && now() - rootsAt < rootsTtlMs) return;
    if (refreshing !== null) { await refreshing; if (!force) return; }
    refreshing = (async () => {
      try {
        const states = await native.devicePermissionStates();
        roots = [...new Set(states.filter((tool) => ["fs.list", "fs.read", "fs.write"].includes(tool.id) &&
          (tool.state === "granted" || tool.state === "partial")).flatMap((tool) => tool.granted ?? []))];
        rootsAt = now();
      } finally {
        refreshing = null;
      }
    })();
    return refreshing;
  };

  return {
    // Synchronous "best known" view for callers that cannot await; the
    // executor refreshes through `refreshFsRoots` before it enforces scope.
    fsRoots: () => roots ?? [],
    refreshFsRoots: () => refreshRoots(true),
    async fsList(root, max) {
      await refreshRoots(true);
      try {
        return (await native.deviceFsList(root, max)).map((entry) => ({
          ...(entry.path === undefined ? {} : { path: entry.path }),
          name: entry.name,
          kind: entry.kind === "directory" ? ("directory" as const) : ("file" as const),
          ...(entry.bytes === undefined ? {} : { bytes: entry.bytes }),
        }));
      } catch (error) {
        throw nativeError(error);
      }
    },
    async fsRead(path, offset, maxBytes) {
      await refreshRoots(true);
      try {
        return await native.deviceFsRead(path, offset, maxBytes);
      } catch (error) {
        throw nativeError(error);
      }
    },
    ...(native.deviceFsWrite === undefined
      ? {}
      : {
          async fsWrite(path: string, dataBase64: string, append: boolean) {
            await refreshRoots(true);
            try {
              return await native.deviceFsWrite!(path, dataBase64, append);
            } catch (error) {
              throw nativeError(error);
            }
          },
        }),
    async mediaRecent(limit, days) {
      try {
        const states = await native.devicePermissionStates();
        const state = states.find((tool) => tool.id === "media.search")?.state;
        if (state !== "granted" && state !== "partial") {
          throw new DeviceExecutorError("device/permission-denied", "相册读取权限未授予");
        }
        return await native.deviceMediaRecent(limit, ...(days === undefined ? [] : [days]));
      } catch (error) {
        throw nativeError(error);
      }
    },
    async calendarUpcoming(days, max) {
      try {
        return await native.deviceCalendarUpcoming(days, max);
      } catch (error) {
        throw nativeError(error);
      }
    },
    async toolStates(): Promise<DeviceToolState[]> {
      await refreshRoots(true);
      const states = await native.devicePermissionStates();
      return states
        .filter((tool) => VALID_STATES.has(tool.state))
        .map((tool) => ({
          id: tool.id,
          v: tool.v,
          state: tool.state as DeviceToolState["state"],
          ...(tool.granted === undefined ? {} : { granted: tool.granted }),
        }));
    },
  };
}

function nativeError(error: unknown): unknown {
  if (error instanceof DeviceExecutorError) return error;
  // expo module failures carry a `code` ("ERR_…"); SecurityException-shaped
  // messages map to the permission code the protocol promises.
  const message = error instanceof Error ? error.message : String(error);
  if (/permission|SecurityException|not granted/i.test(message)) {
    return new DeviceExecutorError("device/permission-denied", message);
  }
  return new DeviceExecutorError("internal/upstream-error", message);
}
