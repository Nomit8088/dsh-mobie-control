/**
 * Native-module adapter for the D1 read-only device kernel
 * (protocol §5.12). RN-only by design: the orchestration in executor.ts stays
 * unit-testable. Every native failure maps to a DeviceExecutorError whose code
 * follows the device/* namespace so the bridge and the model see stable codes.
 */
import type { DeviceKernel, DeviceToolState } from "./executor.ts";

interface NativeDeviceModule {
  devicePermissionStates(): Promise<Array<{ id: string; v: number; state: string; granted?: string[] }>>;
  ensureDevicePermission(permission: string): Promise<boolean>;
  deviceFsList(root: string, max: number): Promise<Array<{ name: string; kind: string; bytes?: number }>>;
  deviceFsRead(path: string, offset: number, maxBytes: number): Promise<{ data: string; bytes: number; eof: boolean }>;
  deviceFsWrite?(path: string, dataBase64: string, append: boolean): Promise<{ bytes: number }>;
  deviceMediaRecent(limit: number, days?: number): Promise<Array<Record<string, unknown>>>;
  deviceCalendarUpcoming(days: number, max: number): Promise<Array<Record<string, unknown>>>;
}

const VALID_STATES = new Set(["granted", "partial", "denied", "unavailable", "unsupported"]);

export function createNativeDeviceKernel(native: NativeDeviceModule): DeviceKernel {
  let roots: string[] | null = null;
  const fsRoots = (): string[] => {
    // The app-owned root is stable for a process lifetime; the native side
    // reports it with the fs tool states.
    if (roots === null) return [];
    return roots;
  };
  const refreshRoots = async (): Promise<void> => {
    if (roots !== null) return;
    const states = await native.devicePermissionStates();
    const read = states.find((tool) => tool.id === "fs.read");
    roots = read?.granted ?? [];
  };
  void refreshRoots();
  return {
    fsRoots: () => fsRoots(),
    async fsList(root, max) {
      await refreshRoots();
      try {
        return (await native.deviceFsList(root, max)).map((entry) => ({
          name: entry.name,
          kind: entry.kind === "directory" ? ("directory" as const) : ("file" as const),
          ...(entry.bytes === undefined ? {} : { bytes: entry.bytes }),
        }));
      } catch (error) {
        throw nativeError(error);
      }
    },
    async fsRead(path, offset, maxBytes) {
      await refreshRoots();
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
        if (states.find((tool) => tool.id === "media.search")?.state !== "granted") {
          throw new DeviceExecutorErrorCode("device/permission-denied", "相册读取权限未授予");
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
      await refreshRoots();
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

class DeviceExecutorErrorCode extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "DeviceExecutorErrorCode";
  }
}

function nativeError(error: unknown): unknown {
  if (error instanceof DeviceExecutorErrorCode) return error;
  // expo module failures carry a `code` ("ERR_…"); SecurityException-shaped
  // messages map to the permission code the protocol promises.
  const message = error instanceof Error ? error.message : String(error);
  if (/permission|SecurityException|not granted/i.test(message)) {
    return new DeviceExecutorErrorCode("device/permission-denied", message);
  }
  return new DeviceExecutorErrorCode("internal/upstream-error", message);
}
