import { Directory, File, FileMode, Paths } from "expo-file-system";
import type { DownloadTempSink } from "../preview/reader.ts";

const SAF_COPY_CHUNK_BYTES = 1_048_576;

function sanitizeSaveName(rawName: string): string {
  const name = rawName.replace(/[\\/]/g, "_").replace(/[\u0000-\u001f\u007f]/g, "_").slice(0, 180);
  if (!name.trim() || name === "." || name === "..") throw new Error("Invalid file name");
  return name;
}

export async function saveBytesToPhone(rawName: string, bytes: Uint8Array, mimeType: string, guard: () => boolean): Promise<boolean> {
  const directory = await Directory.pickDirectoryAsync();
  if (!guard()) return false;
  const file = directory.createFile(sanitizeSaveName(rawName), mimeType);
  try { file.write(bytes); }
  catch (error) { if (file.exists) file.delete(); throw error; }
  return true;
}

/** Stream chunks into an isolated cache file to keep large downloads off JS heap. */
export function createTempDownloadSink(rawName: string): DownloadTempSink {
  const safeName = sanitizeSaveName(rawName);
  const uniqueName = `cetus-dl-${Date.now()}-${Math.random().toString(36).slice(2, 10)}-${safeName}`;
  const file = new File(Paths.cache, uniqueName);
  let handle: ReturnType<File["open"]> | undefined = openWriteFile(file);
  let byteLength = 0;
  let closed = false;

  const closeHandle = () => {
    if (!handle) return;
    try { handle.close(); } catch { /* best-effort handle release */ }
    handle = undefined;
  };

  return {
    write(chunk: Uint8Array) {
      if (closed || !handle) throw new Error("download sink already closed");
      if (chunk.length === 0) return;
      handle.writeBytesSync(chunk);
      byteLength += chunk.length;
    },
    reset() {
      if (closed) return;
      closeHandle();
      byteLength = 0;
      handle = openWriteFile(file);
    },
    finish() {
      if (closed) return { uri: file.uri, byteLength };
      closed = true;
      closeHandle();
      return { uri: file.uri, byteLength };
    },
    cleanup() {
      closed = true;
      closeHandle();
      try { if (file.exists) file.delete(); } catch { /* best-effort cache cleanup */ }
    },
  };
}

function openWriteFile(file: File) {
  file.create({ overwrite: true });
  return file.open(FileMode.WriteOnly);
}

/** Copy a temp cache file into a user-picked SAF destination in bounded chunks. */
export async function saveTempFileToPhone(
  rawName: string,
  tempUri: string,
  mimeType: string,
  guard: () => boolean,
): Promise<boolean> {
  const directory = await Directory.pickDirectoryAsync();
  if (!guard()) return false;
  const destination = directory.createFile(sanitizeSaveName(rawName), mimeType);
  const source = new File(tempUri);
  const srcHandle = source.open(FileMode.ReadOnly);
  const dstHandle = destination.open(FileMode.WriteOnly);
  try {
    for (;;) {
      const chunk = await srcHandle.readBytes(SAF_COPY_CHUNK_BYTES);
      if (chunk.length === 0) break;
      await dstHandle.writeBytes(chunk);
    }
    return true;
  } catch (error) {
    try { dstHandle.close(); } catch { /* ignore */ }
    if (destination.exists) destination.delete();
    throw error;
  } finally {
    try { srcHandle.close(); } catch { /* ignore */ }
    try { dstHandle.close(); } catch { /* ignore */ }
  }
}

export function deleteTempFile(tempUri: string | undefined): void {
  if (!tempUri) return;
  try {
    const file = new File(tempUri);
    if (file.exists) file.delete();
  } catch {
    /* best-effort cache cleanup */
  }
}
