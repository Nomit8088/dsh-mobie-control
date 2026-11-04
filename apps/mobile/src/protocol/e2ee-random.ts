/**
 * Entropy for the phone's X25519 handshake key.
 *
 * Node and browsers already expose `crypto.getRandomValues`, so they keep using
 * noble. Hermes does not, and noble then throws before `e2ee/hello` can be sent.
 * The phone fills a 32-byte seed with expo-crypto and passes it in explicitly.
 */
export interface E2eeRandomSource {
  getRandomValues(bytes: Uint8Array): Uint8Array;
}

export async function e2eeEphemeralSeed(options?: {
  hasWebCrypto?: boolean;
  load?: () => Promise<E2eeRandomSource>;
}): Promise<Uint8Array | undefined> {
  const hasWebCrypto = options?.hasWebCrypto ?? (typeof globalThis.crypto?.getRandomValues === "function");
  if (hasWebCrypto) return undefined;
  const load = options?.load ?? (() => import("expo-crypto"));
  const source = await load();
  const seed = new Uint8Array(32);
  const filled = source.getRandomValues(seed);
  const bytes = filled instanceof Uint8Array && filled.length === 32 ? filled : seed;
  if (bytes.length !== 32 || bytes.every((part) => part === 0)) throw new Error("e2ee random source failed");
  return bytes;
}
