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
// Compatibility families, not pinned artifacts. The provider adapts to whatever
// dsh / cordis / JSONL backend is actually installed within the supported major
// line (the same <0.3.0 range the bridge declares in engines.dsh). Exact patch,
// prerelease and artifact digests are discovered at load time and recorded in the
// provider identity instead of being hard-coded here.
const dshPackage = "@deepseek-ai/dsh";
const cordisPackage = "@deepseek-ai/cordis";
const backendPackage = "@deepseek-ai/dsh-session-persistence-jsonl";
const supportedCordisMajor = 4;
export const serviceName = "mobilePlatformProviderIdentity";
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
// Captured once per module evaluation. A different bridge copy cannot consume registrations.
const providerSha256 = hash(readFileSync(new URL(import.meta.url)));
const bridgeVersion: string = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

type Lookup = (name: string) => unknown;
interface ListedSession {
  header: { id: string; cwd?: string };
  location?: { kind?: string; path?: string };
}
interface Backend {
  identity: symbol;
  list(): Promise<readonly ListedSession[]>;
  // Older supported DSH backends list sessions without `location`; `locate`
  // computes the same absolute artifact path the newer list already reports.
  locate?(header: ListedSession["header"]): { path?: string } | undefined;
  name?: string;
  root?: string;
}
interface Fiber {
  uid: number | null;
  await(): Promise<void>;
  runtime?: { name?: string };
  parent?: { fiber?: Fiber };
  dispose(): Promise<void>;
}
interface ServiceImpl {
  value: Backend;
  // Cordis 4.0.x records the owning fiber directly; 4.1.x records the providing
  // context. Accept both so the supported DSH family binds on either artifact.
  fiber?: Fiber;
  ctx?: { fiber: Fiber };
}
interface PluginContext {
  get: Lookup;
  provide(name: string, value: object): unknown;
  plugin(plugin: object, config: object): Fiber;
  logger?: { warn(message: string): void };
  // Version-specific Cordis implementation record: distinguish the actual owner
  // from a service reporting the same name or SessionPersistence.identity.
  reflect: { _getImpl(name: string, strict: boolean): ServiceImpl | undefined };
  // Cordis emits this when a service binding is refreshed; `value` is undefined
  // once the implementation is removed. Used to take over if a coexisting stock
  // persistence backend is unmounted at runtime.
  on?(event: "internal/service", listener: (name: string, value: unknown) => void): (() => void) | undefined;
}
export type ProviderReader = { get: Lookup; reflect?: PluginContext["reflect"] };
export function implementationOwner(impl: ServiceImpl | undefined): Fiber | undefined {
  return impl?.ctx?.fiber ?? impl?.fiber;
}
/** Normalize listed sessions to the location-bearing shape catalogs verify. */
export function withSessionLocations(
  rows: readonly ListedSession[],
  locate: Backend["locate"],
): readonly ListedSession[] {
  if (typeof locate !== "function") return rows;
  return rows.map(row => {
    if (row.location?.path) return row;
    try {
      const path = locate(row.header)?.path;
      return path ? { ...row, location: { kind: "jsonl", path } } : row;
    } catch {
      // A header without a resolvable artifact path stays unmatched (fail closed).
      return row;
    }
  });
}
function physical(root: string) {
  if (!isAbsolute(root)) throw new Error("provider: absolute history root required");
  const path = realpathSync.native(root);
  const st = statSync(path, { bigint: true });
  if (!st.isDirectory() || !st.ino) throw new Error("provider: unavailable physical directory identity");
  // `st_dev` is a mount id (macOS reassigns it across reboots); inode + creation
  // time keep the identity stable across mounts while still catching a swap.
  return { path, key: `${st.ino}:${st.birthtimeNs}` };
}
function installedManifest(root: string, expected: string): { name: string; version: string } {
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  if (manifest.name !== expected || typeof manifest.version !== "string") throw new Error("provider: unsupported installed artifact");
  return manifest as { name: string; version: string };
}
const supportedDsh = (v: string) => { const m = /^(\d+)\.(\d+)\.(\d+)/.exec(v); return !!m && m[1] === "0" && m[2] === "2" && Number(m[3]) >= 1; };
const majorOf = (v: string) => { const m = /^(\d+)\./.exec(v); return m ? Number(m[1]) : Number.NaN; };
function original(value: unknown): unknown {
  return value && typeof value === 'object' ? Reflect.get(value, Symbol.for('cordis.original')) ?? value : value;
}
interface Mount {
  root: ReturnType<typeof physical>; generation: string; backend: Backend;
  registry: ProviderWriterRegistry;
  backendVersion: string; backendSha256: string;
  current(reader: ProviderReader): boolean;
}
const registrations = new WeakMap<object, Mount>();

export async function apply(ctx: PluginContext, config: { runtimeRoot: string; root: string }): Promise<() => void> {
  const root = physical(config.root);
  if (!isAbsolute(config.runtimeRoot)) throw new Error("provider: absolute runtimeRoot required");

  const warn = (message: string) => {
    try { ctx.logger?.warn(message); } catch { /* logging must not break host startup */ }
  };

  const verifyInstalledRuntime = async () => {
    const dsh = installedManifest(config.runtimeRoot, dshPackage);
    if (!supportedDsh(dsh.version)) throw new Error(`provider: unsupported dsh line ${dsh.version}`);
    const cordisRoot = join(config.runtimeRoot, "node_modules", cordisPackage);
    const cordis = installedManifest(cordisRoot, cordisPackage);
    if (majorOf(cordis.version) !== supportedCordisMajor) throw new Error(`provider: unsupported Cordis major ${cordis.version}`);
    const cordisEntry = join(cordisRoot, "lib/index.js");
    const { Context } = await import(pathToFileURL(cordisEntry).href);
    if (!(ctx instanceof Context)) throw new Error("provider: Cordis runtime mismatch");
    if (typeof ctx.reflect?._getImpl !== "function") throw new Error("provider: unsupported Cordis artifact");
    const pkg = join(config.runtimeRoot, "node_modules", backendPackage);
    const backendManifest = installedManifest(pkg, backendPackage);
    const entry = realpathSync.native(join(pkg, "lib/index.js"));
    // Discovered at load, not pinned: the digest only has to stay stable across the
    // import below and is recorded in the provider identity for evidence.
    const backendSha256 = hash(readFileSync(entry));
    return { backendManifest, entry, backendSha256 };
  };

  // Mount our own copy of the installed JSONL backend over the history root and
  // expose the platform provider identity. Returns whether the identity was
  // issued; even when it was not (runtime verification failed), the child keeps
  // `sessionPersistence` live so DSH workspaces and session lists do not break.
  const mountBackend = async (): Promise<{ identity: boolean; cleanup: () => Promise<void> }> => {
    let runtime: { backendManifest: { name: string; version: string }; entry: string; backendSha256: string } | undefined;
    let runtimeError: unknown;
    try {
      runtime = await verifyInstalledRuntime();
    } catch (error) {
      runtimeError = error;
    }

    let entry: string;
    if (runtime) {
      entry = runtime.entry;
    } else {
      try {
        entry = realpathSync.native(join(config.runtimeRoot, "node_modules", backendPackage, "lib/index.js"));
      } catch {
        throw runtimeError;
      }
    }

    // A content-keyed URL prevents reuse of a stock module cached before our hash check.
    const url = pathToFileURL(entry);
    if (runtime) url.searchParams.set("cetus", runtime.backendSha256);
    const jsonl = await import(url.href);
    if (typeof (jsonl as { apply?: unknown }).apply !== "function") throw new Error("provider: unsupported JSONL artifact");
    if (runtime && hash(readFileSync(entry)) !== runtime.backendSha256) {
      runtimeError = new Error("provider: JSONL artifact changed during load");
    }

    const child = ctx.plugin({ name: jsonl.name, Config: jsonl.Config, apply: jsonl.apply }, { root: root.path });
    try {
      await child.await();
    } catch (error) {
      await child.dispose();
      throw error;
    }

    // Once child.await() succeeds, DSH's sessionPersistence is live. If provider
    // verification failed, NEVER dispose child (which would break DSH workspace &
    // session lists); simply withhold mobilePlatformProviderIdentity.
    if (runtimeError || !runtime) {
      warn(`mobile-platform-provider: keeping sessionPersistence active without platform provider identity (${runtimeError instanceof Error ? runtimeError.message : String(runtimeError)})`);
      return { identity: false, cleanup: async () => {} };
    }
    const impl = ctx.reflect?._getImpl?.("sessionPersistence", true);
    if (!impl || child.uid === null || implementationOwner(impl)?.parent?.fiber?.uid !== child.uid) {
      warn("mobile-platform-provider: keeping sessionPersistence active without platform provider identity (provider: JSONL registration owner mismatch)");
      return { identity: false, cleanup: async () => {} };
    }

    const backend = impl.value;
    const token = Object.freeze({});
    const registry = new ProviderWriterRegistry();
    registrations.set(token, {
      root, generation: randomUUID(), backend, registry,
      backendVersion: runtime.backendManifest.version, backendSha256: runtime.backendSha256,
      current: reader => reader.reflect?._getImpl("sessionPersistence", true) === impl && !registry.status().unattributed && !registry.status().stopped && ctx.reflect._getImpl("sessionPersistence", true) === impl && impl.value === backend,
    });
    ctx.provide(serviceName, token);
    return {
      identity: true,
      cleanup: async () => {
        const drained = registry.stop();
        registrations.delete(token);
        await drained;
      },
    };
  };

  const existing = ctx.reflect?._getImpl?.("sessionPersistence", true) ?? ctx.reflect?._getImpl?.("sessionPersistence", false);
  if (existing) {
    // Coexistence mode: stock session-persistence-jsonl is already mounted.
    // Verify it is the genuine installed JSONL backend over the exact physical
    // root before issuing an identity; on any mismatch fail closed WITHOUT
    // throwing or disrupting DSH's active sessionPersistence.
    try {
      const runtime = await verifyInstalledRuntime();
      const backend = existing.value;
      const strictImpl = ctx.reflect._getImpl("sessionPersistence", true);
      if (strictImpl !== existing) throw new Error("provider: existing persistence implementation not strictly visible");
      if (backend?.name !== "session-persistence-jsonl" || backend?.constructor?.name !== "JsonlSessionPersistence" || typeof backend?.list !== "function") {
        throw new Error("provider: existing persistence backend mismatch");
      }
      if (typeof backend.root !== "string") throw new Error("provider: existing persistence root unavailable");
      const existingRoot = physical(backend.root);
      if (existingRoot.path !== root.path || existingRoot.key !== root.key) {
        throw new Error("provider: existing persistence root mismatch");
      }
      const existingOwner = implementationOwner(existing);
      if (existingOwner?.runtime?.name !== "session-persistence-jsonl-service"
        || existingOwner.parent?.fiber?.runtime?.name !== "session-persistence-jsonl") {
        throw new Error("provider: existing persistence fiber owner mismatch");
      }
      const token = Object.freeze({});
      const registry = new ProviderWriterRegistry();
      registrations.set(token, {
        root, generation: randomUUID(), backend, registry,
        backendVersion: runtime.backendManifest.version, backendSha256: runtime.backendSha256,
        current: reader => reader.reflect?._getImpl("sessionPersistence", true) === existing && !registry.status().unattributed && !registry.status().stopped && ctx.reflect._getImpl("sessionPersistence", true) === existing && existing.value === backend,
      });
      const releaseIdentity = ctx.provide(serviceName, token) as (() => Promise<void>) | undefined;
      // A configuration patch that both enables this row and disables
      // `session-persistence-jsonl` is applied by Cordis concurrently. That can
      // make us enter coexistence against a stock backend that is being unmounted
      // in the same tick; if it disappears while we are active, take ownership so
      // DSH never loses `sessionPersistence` (which would strand workspace,
      // session-controller and the bridge in `pending`).
      let disposed = false;
      let takeover: Promise<void> | undefined;
      let takeoverCleanup: (() => Promise<void>) | undefined;
      const offService = ctx.on?.("internal/service", (name, value) => {
        if (disposed || takeover !== undefined || name !== "sessionPersistence" || value !== undefined) return;
        takeover = (async () => {
          try {
            await releaseIdentity?.();
          } catch { /* the identity provision may already be released */ }
          registrations.delete(token);
          const drained = registry.stop();
          await drained;
          const mounted = await mountBackend();
          if (mounted.identity) takeoverCleanup = mounted.cleanup;
          warn(mounted.identity
            ? "mobile-platform-provider: stock persistence removed at runtime; took over with own JSONL backend"
            : "mobile-platform-provider: stock persistence removed at runtime; own JSONL backend is live without provider identity");
        })().catch((error: unknown) => {
          warn(`mobile-platform-provider: takeover after stock persistence removal failed (${error instanceof Error ? error.message : String(error)})`);
        });
      });
      return async () => {
        disposed = true;
        try { offService?.(); } catch { /* already disposed by the fiber */ }
        if (takeover) await takeover;
        if (takeoverCleanup) await takeoverCleanup();
        const drained = registry.stop();
        registrations.delete(token);
        await drained;
      };
    } catch (error) {
      warn(`mobile-platform-provider: keeping existing sessionPersistence without platform provider identity (${error instanceof Error ? error.message : String(error)})`);
      return () => {};
    }
  }

  const mounted = await mountBackend();
  return mounted.cleanup;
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
/** Bind only the in-process registration minted by our mounted plugin. */
export async function bindPlatformProvider(options: {
  reader: ProviderReader; root: string; hostId: string; publicKey: Uint8Array; bootId: string;
}): Promise<PlatformVerifiedProvider> {
  const { reader, hostId, bootId } = options;
  if (!bootId || await deriveHostId(options.publicKey) !== hostId) throw new Error("provider: host identity mismatch");
  const token = reader.get(serviceName) as object;
  const mount = registrations.get(token);
  if (!mount) throw new Error("provider: live registration missing");
  const expected = Object.freeze({ hostId, bootId, canonicalRoot: mount.root.path, physicalDomain: mount.root.key,
    providerGeneration: mount.generation, bridgeVersion, providerSha256, backendVersion: mount.backendVersion, backendSha256: mount.backendSha256 });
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
    return withSessionLocations(rows, mount.backend.locate?.bind(mount.backend));
  } });
}
