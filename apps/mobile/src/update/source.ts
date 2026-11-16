import type { KeyValueStore } from "../contracts/storage.ts";

/** APK delivery is independent of computer pairing and the embedded network. */
export interface UpdateSource { origin: string; spki: string }
export const UPDATE_SOURCE_KEY = "update/source/v1";

export function normalizeUpdateSource(value: unknown): UpdateSource {
  if (value === null || typeof value !== "object") throw new Error("请填写应用更新源和证书指纹");
  const { origin, spki } = value as Partial<UpdateSource>;
  if (typeof origin !== "string" || typeof spki !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(spki.trim())) throw new Error("更新源证书指纹应为 43 位 base64url");
  const url = new URL(origin.trim());
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || url.pathname !== "/") throw new Error("应用更新源必须是无路径的 https:// 地址");
  return { origin: url.origin, spki: spki.trim() };
}
export async function readUpdateSource(store: KeyValueStore): Promise<UpdateSource | null> {
  const raw = await store.get(UPDATE_SOURCE_KEY);
  if (raw === null) return null;
  try { return normalizeUpdateSource(JSON.parse(raw)); } catch { return null; }
}
