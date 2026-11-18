/** Opt-in Cordis row replacing the stock JSONL row over its original root. */
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { deriveHostId } from "@dsh-mobile/protocol";
import z from "@deepseek-ai/schemastery";
import { ProviderWriterRegistry } from "./platform-writer-registry.ts";

export const name = "mobile-platform-provider";
export const Config = z.object({ runtimeRoot: z.string().required(), root: z.string().required() });
const version = "0.2.2-rc.1";
const backendPackage = "@deepseek-ai/dsh-session-persistence-jsonl";
const backendSha256 = "69efef5f84dddf947032bc1425067878fa610416c8885acde2ded9b01230c9b7";
const serviceName = "mobilePlatformProviderIdentity";
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
// Captured once per module evaluation. A different bridge copy cannot consume registrations.
const providerSha256 = hash(readFileSync(new URL(import.meta.url)));
const bridgeVersion: string = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

type Lookup = (name: string) => unknown;
interface Backend { identity: symbol; list(): Promise<readonly { header: { id: string } }[]> }
interface Fiber { uid: number | null; await(): Promise<void>; parent: { fiber: Fiber }; dispose(): Promise<void> }
interface PluginContext {
  get: Lookup;
  provide(name: string, value: object): unknown;
  plugin(plugin: object, config: object): Fiber;
  // Version-specific Cordis implementation record: distinguish the actual owner
  // from a service reporting the same name or SessionPersistence.identity.
  reflect: { _getImpl(name: string, strict: boolean): { value: Backend; ctx: { fiber: Fiber } } | undefined };
}
export type ProviderReader = { get: Lookup; reflect?: PluginContext["reflect"] };
function physical(root: string) {
  if (!isAbsolute(root)) throw new Error("provider: absolute history root required");
  const path = realpathSync.native(root);
  const st = statSync(path, { bigint: true });
  if (!st.isDirectory() || !st.ino) throw new Error("provider: unavailable physical directory identity");
  return { path, key: `${st.dev}:${st.ino}` };
}
function assertManifest(root: string, expected: string, expectedVersion = version) {
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  if (manifest.name !== expected || manifest.version !== expectedVersion) throw new Error("provider: unsupported installed artifact");
}
function original(value: unknown): unknown {
  return value && typeof value === 'object' ? Reflect.get(value, Symbol.for('cordis.original')) ?? value : value;
}
interface Mount {
  root: ReturnType<typeof physical>; generation: string; backend: Backend;
  registry: ProviderWriterRegistry;
  current(reader: ProviderReader): boolean;
}
const registrations = new WeakMap<object, Mount>();

export async function apply(ctx: PluginContext, config: { runtimeRoot: string; root: string }): Promise<() => void> {
  const root = physical(config.root);
  if (!isAbsolute(config.runtimeRoot)) throw new Error("provider: absolute runtimeRoot required");
  assertManifest(config.runtimeRoot, "@deepseek-ai/dsh");
  const cordisRoot = join(config.runtimeRoot, "node_modules/@deepseek-ai/cordis");
  assertManifest(cordisRoot, "@deepseek-ai/cordis", "4.1.0");
  const cordisEntry = join(cordisRoot, "lib/index.js");
  if (hash(readFileSync(cordisEntry)) !== "627409afa06a265f7253200d3bc4648e88805c39fd3768568eb9b9518a31fe8f") {
    throw new Error("provider: unsupported Cordis artifact");
  }
  const { Context } = await import(pathToFileURL(cordisEntry).href);
  if (!(ctx instanceof Context)) throw new Error("provider: Cordis runtime mismatch");
  const pkg = join(config.runtimeRoot, "node_modules", backendPackage);
  assertManifest(pkg, backendPackage);
  const entry = realpathSync.native(join(pkg, "lib/index.js"));
  if (hash(readFileSync(entry)) !== backendSha256) throw new Error("provider: JSONL artifact digest mismatch");
  if (ctx.reflect._getImpl("sessionPersistence", false)) throw new Error("provider: existing persistence registration");
  // A content-keyed URL prevents reuse of a stock module cached before our hash check.
  const url = pathToFileURL(entry);
  url.searchParams.set("cetus", backendSha256);
  const jsonl = await import(url.href);
  if (hash(readFileSync(entry)) !== backendSha256) throw new Error("provider: JSONL artifact changed during load");
  const child = ctx.plugin({ name: jsonl.name, Config: jsonl.Config, apply: jsonl.apply }, { root: root.path });
  try {
    await child.await();
    const impl = ctx.reflect._getImpl("sessionPersistence", true);
    if (!impl || child.uid === null || impl.ctx.fiber.parent.fiber.uid !== child.uid) throw new Error("provider: JSONL registration owner mismatch");
    const backend = impl.value;
    const token = Object.freeze({});
    const registry = new ProviderWriterRegistry();
    registrations.set(token, {
      root, generation: randomUUID(), backend, registry,
      current: reader => reader.reflect?._getImpl("sessionPersistence", true) === impl && !registry.status().unattributed && !registry.status().stopped && ctx.reflect._getImpl("sessionPersistence", true) === impl && impl.value === backend,
    });
    ctx.provide(serviceName, token);
    return async () => {
      const drained = registry.stop();
      registrations.delete(token);
      await drained;
    };
  } catch (error) {
    await child.dispose();
    throw error;
  }
}

export interface ProviderIdentity {
  readonly hostId: string; readonly bootId: string; readonly canonicalRoot: string; readonly physicalDomain: string;
  readonly providerGeneration: string; readonly bridgeVersion: string; readonly providerSha256: string;
  readonly backendVersion: string; readonly backendSha256: string;
}
export interface PlatformVerifiedProvider {
  /** A fresh identity observation; undefined permanently after loss. */
  identity(): Readonly<ProviderIdentity> | undefined;
  list(): ReturnType<Backend["list"]>;
  unattributedChange(): void;
  close(): void;
}
/** Bind only the in-process registration minted by our mounted, pinned plugin. */
export async function bindPlatformProvider(options: {
  reader: ProviderReader; root: string; hostId: string; publicKey: Uint8Array; bootId: string;
}): Promise<PlatformVerifiedProvider> {
  const { reader, hostId, bootId } = options;
  if (!bootId || await deriveHostId(options.publicKey) !== hostId) throw new Error("provider: host identity mismatch");
  const token = reader.get(serviceName) as object;
  const mount = registrations.get(token);
  if (!mount) throw new Error("provider: live registration missing");
  const expected = Object.freeze({ hostId, bootId, canonicalRoot: mount.root.path, physicalDomain: mount.root.key,
    providerGeneration: mount.generation, bridgeVersion, providerSha256, backendVersion: version, backendSha256 });
  let closed = false;
  const identity = () => {
    try {
      if (!closed && registrations.get(token) === mount && reader.get(serviceName) === token && mount.current(reader)
        && original(reader.get("sessionPersistence")) === original(mount.backend)) {
        const root = physical(options.root);
        if (root.key === expected.physicalDomain && root.path === expected.canonicalRoot) return expected;
      }
    } catch { /* loss during teardown also permanently invalidates this lease */ }
    closed = true;
    return undefined;
  };
  if (!identity()) throw new Error("provider: live domain or service mismatch");
  return Object.freeze({ identity, unattributedChange: () => mount.registry.observeUnattributedChange(), close: () => { closed = true; }, async list() {
    if (!identity()) throw new Error("provider: stale identity");
    const rows = await mount.backend.list();
    if (!identity()) throw new Error("provider: changed during list");
    return rows;
  } });
}
