/** Bounded, version-pinned reads for derived PDF and document dependencies. */
import { decodeBase64, abortError } from "./reader.ts";

export interface PreviewByteWindow {
  offset: number;
  data: string;
  length: number;
  bytes: number;
  eof: boolean;
  version: string;
  sourceVersion: string;
}

export async function readPreviewBytes(
  read: (offset: number, length: number) => Promise<PreviewByteWindow>,
  options: { bytes: number; maxBytes: number; version: string; sourceVersion: string; chunkBytes: number; signal: AbortSignal; onProgress?: (received: number) => void },
): Promise<Uint8Array> {
  if (!Number.isSafeInteger(options.bytes) || options.bytes < 0 || options.bytes > options.maxBytes) throw new Error("预览文件超过大小限制");
  const output = new Uint8Array(options.bytes);
  let offset = 0;
  for (;;) {
    if (options.signal.aborted) throw abortError();
    const window = await read(offset, Math.min(options.chunkBytes, Math.max(1, options.bytes - offset)));
    if (options.signal.aborted) throw abortError();
    const bytes = decodeBase64(window.data);
    if (window.version !== options.version || window.sourceVersion !== options.sourceVersion) throw new Error("文件已变化，请重新载入");
    if (window.offset !== offset || window.length !== bytes.length || window.bytes !== output.length || bytes.length > options.chunkBytes || offset + bytes.length > output.length) throw new Error("预览数据不完整");
    output.set(bytes, offset);
    offset += bytes.length;
    options.onProgress?.(offset);
    if (window.eof) {
      if (offset !== output.length) throw new Error("预览数据不完整");
      return output;
    }
    if (bytes.length === 0 || offset === output.length) throw new Error("预览数据未完整结束");
  }
}
