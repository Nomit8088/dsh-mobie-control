import {
  base64Decode, base64Encode, NAS_LIMITS, parseNasDirectoryResponse, parseNasListResponse, parseNasReadResponse,
  parseNasTarget, type NasTarget,
} from "@dsh-mobile/protocol";
import type { DownloadTempSink } from "../preview/reader.ts";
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

  async function streamRead(
    target: NasTarget,
    page: NasPageRequest,
    maxBytes: number,
    onStart: (totalBytes: number) => void,
    onChunk: (bytes: Uint8Array, offset: number) => void | Promise<void>,
  ): Promise<void> {
    const { request, settle, check } = forPage(page);
    const args = parseTarget(target);
    if (args.path.length === 0 || !Number.isSafeInteger(maxBytes) || maxBytes < 0) {
      throw new PlatformBusinessRpcError("request/invalid");
    }
    let version: string | undefined;
    let totalSize: number | undefined;
    let offset = 0;
    do {
      check();
      const length = totalSize !== undefined ? Math.min(NAS_LIMITS.chunkBytes, totalSize - offset) : NAS_LIMITS.chunkBytes;
      const reply = await settle(rpc.request("nas/read", {
        ...args, offset, length, ...(version !== undefined ? { version } : {}),
      }, request));
      check();
      const value = parseNasReadResponse(reply);
      if (!value || value.offset !== offset) throw new PlatformBusinessRpcError("protocol/bad-frame");
      if (totalSize !== undefined && (value.version !== version || value.size !== totalSize)) {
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
      if (totalSize === undefined) {
        totalSize = value.size;
        onStart(totalSize);
      }
      await onChunk(bytes, offset);
      offset += bytes.length;
    } while (offset < totalSize);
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
      let output: Uint8Array | undefined;
      await streamRead(target, page, maxBytes, (size) => {
        output = new Uint8Array(size);
      }, (bytes, offset) => {
        output!.set(bytes, offset);
      });
      return output ?? new Uint8Array(0);
    },
    async readToSink(
      target: NasTarget,
      page: NasPageRequest,
      maxBytes: number,
      sink: DownloadTempSink,
    ): Promise<{ uri: string; byteLength: number }> {
      try {
        await streamRead(target, page, maxBytes, () => {}, async (bytes) => {
          await sink.write(bytes);
        });
        return sink.finish();
      } catch (error) {
        sink.cleanup();
        throw error;
      }
    },
  };
}

export type PlatformNasClient = ReturnType<typeof createPlatformNasClient>;
