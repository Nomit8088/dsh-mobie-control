/**
 * expo-file-system adapter for the deliverable cache. This is the ONLY module
 * in the preview pipeline that may import RN/Expo SDKs — the orchestration in
 * cache.ts/reader.ts stays importable from `node --test`.
 *
 * Layout under `Paths.cache/deliverables/`:
 *   <key>.part        in-flight download (append-only, always discarded/renamed)
 *   <key>.<ext>       promoted entry (extension kept so ACTION_VIEW resolves)
 *   index.json        LRU index (never contains file contents)
 */
import { digestStringAsync, CryptoDigestAlgorithm, CryptoEncoding } from "expo-crypto";
import { Directory, File, Paths } from "expo-file-system";
import type { DeliverableCacheEntry, DeliverableCacheOps } from "./cache.ts";
import { cacheFileName, promoteCachedPart } from "./cache.ts";
import { encodeBase64 } from "./model.ts";

const DIGEST_OPTIONS = { encoding: CryptoEncoding.HEX } as const;

/** Cache key: SHA-256 of the NUL-joined identity parts (host+coords+version). */
export async function deliverableCacheKey(material: string): Promise<string> {
  const digest = (await digestStringAsync(CryptoDigestAlgorithm.SHA256, material, DIGEST_OPTIONS)) as string;
  return digest.slice(0, 40);
}

/** `directoryName` isolates independent caches (e.g. `task-files` for P4-D Bot task snapshots). */
export function createExpoCacheOps(directoryName = "deliverables"): DeliverableCacheOps {
  const dir = new Directory(Paths.cache, directoryName);
  if (!dir.exists) dir.create({ idempotent: true });
  const partFile = (key: string) => new File(dir, key + ".part");
  const entryFile = (key: string, ext: string) => new File(dir, cacheFileName(key, ext));
  const indexFile = new File(dir, "index.json");

  return {
    async appendPart(key, chunk) {
      // Android's typed-array write can return before every byte reaches disk.
      // Base64 uses the byte-array writer, which writes the whole chunk.
      await partFile(key).write(encodeBase64(chunk), { append: true, encoding: "base64" });
    },
    async discardPart(key) {
      const file = partFile(key);
      if (file.exists) file.delete();
    },
    async promote(key, ext) {
      const target = entryFile(key, ext);
      const part = partFile(key);
      return await promoteCachedPart(part, target);
    },
    async readText(key, ext) {
      return await entryFile(key, ext).text();
    },
    async readBytes(key, ext) {
      return await entryFile(key, ext).bytes();
    },
    async removeEntry(key, ext) {
      const file = entryFile(key, ext);
      if (file.exists) file.delete();
      const part = partFile(key);
      if (part.exists) part.delete();
    },
    async clearAll() {
      // Drop the whole directory: the only way to also remove orphaned `.part`
      // files whose entry never reached the index. Recreated immediately so the
      // rest of the app keeps a valid seam.
      if (dir.exists) dir.delete();
      dir.create({ idempotent: true });
    },
    async readIndex(): Promise<DeliverableCacheEntry[]> {
      if (!indexFile.exists) return [];
      try {
        const parsed: unknown = JSON.parse(await indexFile.text());
        if (!Array.isArray(parsed)) return [];
        return parsed.filter((entry): entry is DeliverableCacheEntry => {
          if (typeof entry !== "object" || entry === null) return false;
          const candidate = entry as Partial<DeliverableCacheEntry>;
          return typeof candidate.key === "string" && typeof candidate.bytes === "number";
        });
      } catch {
        return [];
      }
    },
    async writeIndex(entries) {
      await indexFile.write(JSON.stringify(entries));
    },
    now() {
      return Date.now();
    },
  };
}
