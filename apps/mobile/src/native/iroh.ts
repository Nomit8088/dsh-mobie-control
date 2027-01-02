/**
 * Native Expo bridge adapter for `DshMobileNative.iroh*` (Rust `cetus-iroh-android`).
 * Returns `null` on non-native environments (web/unit tests) so callers degrade cleanly.
 */
import type { IrohPathInfo } from "@dsh-mobile/protocol";
import type { IrohNativeConnection, IrohNativeEvent, IrohTransportAdapter } from "../transport/iroh-business.ts";

interface NativeIrohModuleLike {
  irohStart?: (relayUrl: string | null) => Promise<{ endpointId: string; relayUrl?: string | null }>;
  irohConnect?: (
    remoteEndpointId: string,
    alpn: string,
    relayUrl: string | null,
    directAddrs: string[] | null,
  ) => Promise<IrohNativeConnection>;
  irohSendText?: (connId: number, text: string) => Promise<void>;
  irohCloseConnection?: (connId: number, code: number, reason: string) => Promise<void>;
  irohProbePath?: (connId: number) => Promise<IrohPathInfo>;
  irohNetworkChanged?: () => Promise<void>;
  irohEndpointId?: () => string | null;
  addListener?: (eventName: string, listener: (event: Record<string, unknown>) => void) => { remove(): void };
}

export function createNativeIrohAdapter(nativeModule: unknown): IrohTransportAdapter | null {
  const mod = nativeModule as NativeIrohModuleLike | null | undefined;
  if (!mod || typeof mod.irohConnect !== "function" || typeof mod.irohSendText !== "function" || typeof mod.addListener !== "function") {
    return null;
  }
  return {
    async start(relayUrl?: string) {
      if (typeof mod.irohStart !== "function") throw new Error("ERR_IROH_UNAVAILABLE");
      return mod.irohStart(relayUrl ?? null);
    },
    currentEndpointId() {
      return typeof mod.irohEndpointId === "function" ? mod.irohEndpointId() : null;
    },
    networkChanged() {
      return mod.irohNetworkChanged?.();
    },
    async connect(remoteEndpointId, alpn, relayUrl, directAddrs) {
      return mod.irohConnect!(remoteEndpointId, alpn, relayUrl ?? null, directAddrs ? [...directAddrs] : null);
    },
    sendText(connId, text) {
      return mod.irohSendText!(connId, text);
    },
    closeConnection(connId, code, reason) {
      return mod.irohCloseConnection?.(connId, code, reason);
    },
    async probePath(connId) {
      if (typeof mod.irohProbePath !== "function") return { path: "unknown" };
      const raw = await mod.irohProbePath(connId);
      if (raw && (raw.path === "direct" || raw.path === "relay" || raw.path === "unknown")) return raw;
      return { path: "unknown" };
    },
    subscribe(listener) {
      const sub = mod.addListener!("onIrohEvent", (raw) => {
        const type = raw.type;
        const connId = Number(raw.connId);
        if (typeof type !== "string" || !Number.isFinite(connId)) return;
        listener({
          type: type as IrohNativeEvent["type"],
          connId,
          ...(typeof raw.text === "string" && { text: raw.text }),
          ...(raw.path && typeof raw.path === "object" ? { path: raw.path as IrohPathInfo } : {}),
          ...(typeof raw.code === "number" && { code: raw.code }),
          ...(typeof raw.reason === "string" && { reason: raw.reason }),
        });
      });
      return () => sub.remove();
    },
  };
}
