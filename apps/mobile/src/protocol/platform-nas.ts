import {
  base64Decode, base64Encode, NAS_LIMITS, parseNasDirectoryResponse, parseNasListResponse, parseNasReadResponse,
  parseNasTarget, type NasTarget,
} from "@dsh-mobile/protocol";
import { PlatformBusinessRpcError, type PlatformBusinessRpcView } from "./platform-client.ts";

export type PlatformNasStatus = "ready" | "unsupported" | "disconnected";

interface NasPageRequest {
  signal: AbortSignal;
  isCurrent: () => boolean;
}

function parseTarget(target: NasTarget): NasTarget {
  const parsed = parseNasTarget(target);
  if (!parsed) throw new PlatformBusinessRpcError("request/invalid");
  return { resourceId: parsed.resourceId, path: [...parsed.path] };
}

/** The RPC and status guard both belong to a single selected, authenticated business connection. */
export function createPlatformNasClient(rpc: Pick<PlatformBusinessRpcView, "request">, status: () => PlatformNasStatus) {
  function forPage(page: NasPageRequest) {
    const isCurrent = () => !page.signal.aborted && page.isCurrent() && status() === "ready";
    const check = () => {
      const current = status();
      if (current === "disconnected") throw new PlatformBusinessRpcError("authority/unavailable");
      if (current === "unsupported") throw new PlatformBusinessRpcError("protocol/unsupported-capability");
      if (page.signal.aborted || !page.isCurrent()) throw new PlatformBusinessRpcError("transport/request-cancelled");
    };
    const settle = <T>(reply: Promise<T>) => reply.catch(error => { check(); throw error; });
    check();
    return { request: { signal: page.signal, isCurrent }, settle, check };
  }

  return {
    status,
    async list(page: NasPageRequest) {
      const { request, settle, check } = forPage(page);
      const reply = await settle(rpc.request("nas/list", {}, request));
      check();
      const value = parseNasListResponse(reply);
      if (!value) throw new PlatformBusinessRpcError("protocol/bad-frame");
      return value;
    },
    async directory(target: NasTarget, page: NasPageRequest) {
      const { request, settle, check } = forPage(page);
      const reply = await settle(rpc.request("nas/directory", parseTarget(target), request));
      check();
      const value = parseNasDirectoryResponse(reply);
      if (!value) throw new PlatformBusinessRpcError("protocol/bad-frame");
      return value;
    },
    async read(target: NasTarget, page: NasPageRequest, maxBytes = NAS_LIMITS.fileBytes): Promise<Uint8Array> {
      const { request, settle, check } = forPage(page);
      const args = parseTarget(target);
      if (args.path.length === 0 || !Number.isSafeInteger(maxBytes) || maxBytes < 0) {
        throw new PlatformBusinessRpcError("request/invalid");
      }
      let version: string | undefined;
      let output: Uint8Array | undefined;
      let offset = 0;
      do {
        check();
        const length = output ? Math.min(NAS_LIMITS.chunkBytes, output.length - offset) : NAS_LIMITS.chunkBytes;
        const reply = await settle(rpc.request("nas/read", {
          ...args, offset, length, ...(version !== undefined ? { version } : {}),
        }, request));
        check();
        const value = parseNasReadResponse(reply);
        if (!value || value.offset !== offset) throw new PlatformBusinessRpcError("protocol/bad-frame");
        if (output && (value.version !== version || value.size !== output.byteLength)) {
          throw new PlatformBusinessRpcError("file/conflict");
        }
        if (value.size > maxBytes) throw new PlatformBusinessRpcError("file/preview-too-large");
        let bytes: Uint8Array;
        try { bytes = base64Decode(value.bytesBase64); }
        catch { throw new PlatformBusinessRpcError("protocol/bad-frame"); }
        if (bytes.length !== Math.min(length, value.size - offset) || base64Encode(bytes) !== value.bytesBase64) {
          throw new PlatformBusinessRpcError("protocol/bad-frame");
        }
        version = value.version;
        output ??= new Uint8Array(value.size);
        output.set(bytes, offset);
        offset += bytes.length;
      } while (offset < output.length);
      return output;
    },
  };
}

export type PlatformNasClient = ReturnType<typeof createPlatformNasClient>;
