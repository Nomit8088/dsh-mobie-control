/** Opt-in Cordis row replacing the stock JSONL row over its original root. */
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { deriveHostId } from "@dsh-mobile/protocol";
import z from "@deepseek-ai/schemastery";
import { ProviderWriterRegistry } from "./platform-writer-registry.ts";
import { supportedCordis, supportedDsh } from "./host-version.ts";

export const name = "mobile-platform-provider";
export const Config = z.object({ runtimeRoot: z.string().required(), root: z.string().required() });
// The host and its JSONL backend must match the audited release before identity issuance.
const dshPackage = "@deepseek-ai/dsh";
const cordisPackage = "@deepseek-ai/cordis";
const backendPackage = "@deepseek-ai/dsh-session-persistence-jsonl";
export const serviceName = "mobilePlatformProviderIdentity";
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
// Captured once per module evaluation. A different bridge copy cannot consume registrations.
const providerSha256 = hash(readFileSync(new URL(import.meta.url)));
const bridgeVersion: string = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

type Lookup = (name: string) => unknown;
interface ListedSession {
  header: { id: string; cwd?: string };
  location?: { kind?: string; path?: string };
  formatStatus?: string;
}
interface Backend {
  identity: symbol;
  persistenceId?: string;
  stat(id: string): Promise<ListedSession | undefined>;
  list(): Promise<readonly ListedSession[]>;
  capabilities(): { delete: boolean };
  reserveDeletion(id: string): Promise<unknown>;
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
export type ProviderReader = {
  get: Lookup;
  reflect?: PluginContext["reflect"];
  registry?: { values(): Iterable<{ name?: string; callback: unknown }> };
};
export function implementationOwner(impl: ServiceImpl | undefined): Fiber | undefined {
  return impl?.ctx?.fiber;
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
function installedManifest(path: string, expected: string): { name: string; version: string } {
  const manifest = JSON.parse(readFileSync(path, "utf8"));
  if (manifest.name !== expected || typeof manifest.version !== "string") throw new Error("provider: unsupported installed artifact");
  return manifest as { name: string; version: string };
}
function original(value: unknown): unknown {
  return value && typeof value === 'object' ? Reflect.get(value, Symbol.for('cordis.original')) ?? value : value;
}
/** RC1 can issue a distinct trace proxy for every Context lookup. */
export function currentSessionController(reader: ProviderReader, controller: object): boolean {
  const impl = reader.reflect?._getImpl('sessionController', true);
  return !!impl && impl.value === original(controller) && impl.value === original(reader.get('sessionController'));
}
function diagnostic(error: unknown): string {
  if (error instanceof Error && /^provider: [A-Za-z0-9 -]{1,96}$/.test(error.message)) return error.message;
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return typeof code === 'string' && /^E[A-Z_]{1,32}$/.test(code) ? code : 'verification failed';
}
interface Mount {
  root: ReturnType<typeof physical>; generation: string; backend: Backend;
  registry: ProviderWriterRegistry;
  backendVersion: string; backendSha256: string;
  current(reader: ProviderReader): boolean;
}
const registrations = new WeakMap<object, Mount>();

async function verifyInstalledRuntime(ctx: ProviderReader, configuredRoot: string) {
  const runtimeRoot = realpathSync.native(configuredRoot);
  const artifact = (...parts: string[]) => {
    const path = realpathSync.native(join(runtimeRoot, ...parts));
    const rel = relative(runtimeRoot, path);
    if (isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep)) throw new Error('provider: artifact outside installation');
    return path;
  };
  const anchor = (ctx.get("profileContext") as { installAnchor?: unknown } | undefined)?.installAnchor;
  if (typeof anchor !== "string" || !isAbsolute(anchor)
    || realpathSync.native(anchor) !== artifact("package.json")) {
    throw new Error("provider: install anchor mismatch");
  }
  const dsh = installedManifest(artifact("package.json"), dshPackage);
  if (dsh.version !== supportedDsh) throw new Error('provider: unsupported dsh version');
  const cordis = installedManifest(artifact("node_modules", cordisPackage, "package.json"), cordisPackage);
  if (cordis.version !== supportedCordis) throw new Error('provider: unsupported Cordis version');
  const cordisEntry = artifact("node_modules", cordisPackage, "lib/index.js");
  const { Context } = await import(pathToFileURL(cordisEntry).href);
  if (!(ctx instanceof Context)) throw new Error("provider: Cordis runtime mismatch");
  if (typeof ctx.reflect?._getImpl !== "function") throw new Error("provider: unsupported Cordis artifact");
  const backendManifest = installedManifest(artifact("node_modules", backendPackage, "package.json"), backendPackage);
  if (backendManifest.version !== supportedDsh) throw new Error('provider: unsupported JSONL version');
  const entry = artifact("node_modules", backendPackage, "lib/index.js");
  // Discovered at load, not pinned: the digest only has to stay stable across the
  // import below and is recorded in the provider identity for evidence.
  const backendSha256 = hash(readFileSync(entry));
  const jsonl = await import(pathToFileURL(entry).href);
  if (typeof jsonl.apply !== 'function' || typeof jsonl.JsonlSessionPersistence !== 'function' || hash(readFileSync(entry)) !== backendSha256) {
    throw new Error('provider: invalid or changed JSONL artifact');
  }
  return { backendManifest, jsonl, backendSha256 };
}

type Runtime = Awaited<ReturnType<typeof verifyInstalledRuntime>>;

function verifyStockBackend(ctx: ProviderReader, runtime: Runtime, existing: ServiceImpl, root: ReturnType<typeof physical>) {
  if (ctx.reflect?._getImpl("sessionPersistence", true) !== existing) {
    throw new Error("provider: existing persistence implementation not strictly visible");
  }
  const backend = existing.value;
  if (backend?.name !== "sessionPersistence" || !(backend instanceof runtime.jsonl.JsonlSessionPersistence)
    || typeof backend.list !== "function" || !backend.capabilities().delete || typeof backend.reserveDeletion !== "function") {
    throw new Error("provider: existing persistence backend mismatch");
  }
  if (typeof backend.root !== "string") throw new Error("provider: existing persistence root unavailable");
  const existingRoot = physical(backend.root);
  if (existingRoot.path !== root.path || existingRoot.key !== root.key) {
    throw new Error("provider: existing persistence root mismatch");
  }
  const owner = implementationOwner(existing);
  if (owner?.runtime?.name !== "session-persistence-jsonl-service"
    || owner.parent?.fiber?.runtime?.name !== "session-persistence-jsonl") {
    throw new Error("provider: existing persistence fiber owner mismatch");
  }
  return backend;
}

/** Inspect only an already mounted stock service. Never call provider apply(), mount storage or issue platform credentials. */
export async function inspectNativeHistory(reader: ProviderReader, rootPath: string, anchor: string) {
  const root = physical(rootPath);
  const existing = reader.reflect?._getImpl("sessionPersistence", true);
  const owner = implementationOwner(existing);
  if (!existing || !owner || owner.uid == null || owner.parent?.fiber?.uid == null) throw new Error("provider: no native persistence");
  const backend = existing.value;
  const identity = backend.identity;
  const runtime = await verifyInstalledRuntime(reader, dirname(anchor));
  const recheck = () => {
    // An enabled or mounting platform row can exist before its token, or fail without ever publishing one.
    if (!reader.registry) throw new Error("provider: unavailable plugin registry");
    for (const row of reader.registry.values()) {
      if (row.callback === apply || row.name === name) throw new Error("provider: platform provider registered");
    }
    if (verifyStockBackend(reader, runtime, existing, root) !== backend || original(reader.get("sessionPersistence")) !== original(backend)
      || implementationOwner(existing) !== owner || owner.uid == null || owner.parent?.fiber?.uid == null
      || owner.parent.fiber.parent?.fiber?.runtime?.name === name || typeof identity !== "symbol" || identity !== backend.identity
      || root.path !== rootPath || backend.root !== rootPath || backend.persistenceId !== JSON.stringify(["jsonl", rootPath])
      || typeof backend.stat !== "function") throw new Error("provider: native persistence changed");
  };
  recheck();
  return { recheck, list: () => backend.list(), stat: (id: string) => backend.stat(id) };
}

export async function apply(ctx: PluginContext, config: { runtimeRoot: string; root: string }): Promise<() => void> {
  const root = physical(config.root);
  if (!isAbsolute(config.runtimeRoot)) throw new Error("provider: absolute runtimeRoot required");

  const warn = (message: string) => {
    try { ctx.logger?.warn(message); } catch { /* logging must not break host startup */ }
  };

  // Decide who owns storage *after* all asynchronous imports. On cold Web boot the two rows start concurrently.
  const current = () => ctx.reflect?._getImpl?.("sessionPersistence", true) ?? ctx.reflect?._getImpl?.("sessionPersistence", false);
  let verified: Runtime;
  try { verified = await verifyInstalledRuntime(ctx, config.runtimeRoot); }
  catch (error) {
    if (!current()) throw error;
    warn(`mobile-platform-provider: keeping existing sessionPersistence without platform provider identity (${diagnostic(error)})`);
    return () => {};
  }
  const mountBackend = async (runtime: Runtime): Promise<{ identity: boolean; cleanup: () => Promise<void> }> => {
    const { jsonl } = runtime;
    if (ctx.reflect._getImpl("sessionPersistence", false) || physical(root.path).key !== root.key) {
      throw new Error("provider: storage changed during mount");
    }

    const child = ctx.plugin({ name: jsonl.name, Config: jsonl.Config, apply: jsonl.apply }, { root: root.path });
    try {
      await child.await();
    } catch (error) {
      await child.dispose();
      throw error;
    }

    const impl = ctx.reflect?._getImpl?.("sessionPersistence", true);
    if (!impl || child.uid === null || implementationOwner(impl)?.parent?.fiber?.uid !== child.uid
      || !(impl.value instanceof jsonl.JsonlSessionPersistence) || impl.value.root !== root.path
      || !impl.value.capabilities().delete || typeof impl.value.reserveDeletion !== "function") {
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

  const existing = current();
  if (existing) {
    // Coexistence mode: stock session-persistence-jsonl is already mounted.
    // Verify it is the genuine installed JSONL backend over the exact physical
    // root before issuing an identity; on any mismatch fail closed WITHOUT
    // throwing or disrupting DSH's active sessionPersistence.
    try {
      const runtime = verified;
      const backend = verifyStockBackend(ctx, runtime, existing, root);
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
          if (disposed || ctx.reflect._getImpl("sessionPersistence", false)) return;
          const replacement = await verifyInstalledRuntime(ctx, config.runtimeRoot);
          if (disposed || current()) return;
          const mounted = await mountBackend(replacement);
          if (mounted.identity) takeoverCleanup = mounted.cleanup;
          warn(mounted.identity
            ? "mobile-platform-provider: stock persistence removed at runtime; took over with own JSONL backend"
            : "mobile-platform-provider: stock persistence removed at runtime; own JSONL backend is live without provider identity");
        })().catch((error: unknown) => {
          warn(`mobile-platform-provider: takeover after stock persistence removal failed (${diagnostic(error)})`);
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
      warn(`mobile-platform-provider: keeping existing sessionPersistence without platform provider identity (${diagnostic(error)})`);
      return () => {};
    }
  }

  const mounted = await mountBackend(verified);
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
    return rows;
  } });
}
