var __rewriteRelativeImportExtension = (this && this.__rewriteRelativeImportExtension) || function (path, preserveJsx) {
    if (typeof path === "string" && /^\.\.?\//.test(path)) {
        return path.replace(/\.(tsx)$|((?:\.d)?)((?:\.[^./]+?)?)\.([cm]?)ts$/i, function (m, tsx, d, ext, cm) {
            return tsx ? preserveJsx ? ".jsx" : ".js" : d && (!ext || !cm) ? m : (d + ext + "." + cm.toLowerCase() + "js");
        });
    }
    return path;
};
/** Opt-in Cordis row replacing the stock JSONL row over its original root. */
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { deriveHostId } from "@dsh-mobile/protocol";
import z from "@deepseek-ai/schemastery";
import { ProviderWriterRegistry } from "./platform-writer-registry.js";
import { supportedDsh } from "./host-version.js";
export const name = "mobile-platform-provider";
export const Config = z.object({ runtimeRoot: z.string().required(), root: z.string().required() });
// The host and its JSONL backend must match the audited release before identity issuance.
const dshPackage = "@deepseek-ai/dsh";
const cordisPackage = "@deepseek-ai/cordis";
const backendPackage = "@deepseek-ai/dsh-session-persistence-jsonl";
const supportedCordisMajor = 4;
export const serviceName = "mobilePlatformProviderIdentity";
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
// Captured once per module evaluation. A different bridge copy cannot consume registrations.
const providerSha256 = hash(readFileSync(new URL(import.meta.url)));
const bridgeVersion = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
export function implementationOwner(impl) {
    return impl?.ctx?.fiber ?? impl?.fiber;
}
/** Normalize listed sessions to the location-bearing shape catalogs verify. */
export function withSessionLocations(rows, locate) {
    if (typeof locate !== "function")
        return rows;
    return rows.map(row => {
        if (row.location?.path)
            return row;
        try {
            const path = locate(row.header)?.path;
            return path ? { ...row, location: { kind: "jsonl", path } } : row;
        }
        catch {
            // A header without a resolvable artifact path stays unmatched (fail closed).
            return row;
        }
    });
}
function physical(root) {
    if (!isAbsolute(root))
        throw new Error("provider: absolute history root required");
    const path = realpathSync.native(root);
    const st = statSync(path, { bigint: true });
    if (!st.isDirectory() || !st.ino)
        throw new Error("provider: unavailable physical directory identity");
    // `st_dev` is a mount id (macOS reassigns it across reboots); inode + creation
    // time keep the identity stable across mounts while still catching a swap.
    return { path, key: `${st.ino}:${st.birthtimeNs}` };
}
function installedManifest(root, expected) {
    const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    if (manifest.name !== expected || typeof manifest.version !== "string")
        throw new Error("provider: unsupported installed artifact");
    return manifest;
}
const majorOf = (v) => { const m = /^(\d+)\./.exec(v); return m ? Number(m[1]) : Number.NaN; };
function original(value) {
    return value && typeof value === 'object' ? Reflect.get(value, Symbol.for('cordis.original')) ?? value : value;
}
const registrations = new WeakMap();
export async function apply(ctx, config) {
    const root = physical(config.root);
    if (!isAbsolute(config.runtimeRoot))
        throw new Error("provider: absolute runtimeRoot required");
    const warn = (message) => {
        try {
            ctx.logger?.warn(message);
        }
        catch { /* logging must not break host startup */ }
    };
    const verifyInstalledRuntime = async () => {
        const dsh = installedManifest(config.runtimeRoot, dshPackage);
        if (dsh.version !== supportedDsh)
            throw new Error(`provider: unsupported dsh line ${dsh.version}`);
        const cordisRoot = join(config.runtimeRoot, "node_modules", cordisPackage);
        const cordis = installedManifest(cordisRoot, cordisPackage);
        if (majorOf(cordis.version) !== supportedCordisMajor)
            throw new Error(`provider: unsupported Cordis major ${cordis.version}`);
        const cordisEntry = join(cordisRoot, "lib/index.js");
        const { Context } = await import(__rewriteRelativeImportExtension(pathToFileURL(cordisEntry).href));
        if (!(ctx instanceof Context))
            throw new Error("provider: Cordis runtime mismatch");
        if (typeof ctx.reflect?._getImpl !== "function")
            throw new Error("provider: unsupported Cordis artifact");
        const pkg = join(config.runtimeRoot, "node_modules", backendPackage);
        const backendManifest = installedManifest(pkg, backendPackage);
        if (backendManifest.version !== supportedDsh)
            throw new Error(`provider: unsupported JSONL version ${backendManifest.version}`);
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
    const mountBackend = async () => {
        let runtime;
        let runtimeError;
        try {
            runtime = await verifyInstalledRuntime();
        }
        catch (error) {
            runtimeError = error;
        }
        let entry;
        if (runtime) {
            entry = runtime.entry;
        }
        else {
            try {
                entry = realpathSync.native(join(config.runtimeRoot, "node_modules", backendPackage, "lib/index.js"));
            }
            catch {
                throw runtimeError;
            }
        }
        // A content-keyed URL prevents reuse of a stock module cached before our hash check.
        const url = pathToFileURL(entry);
        if (runtime)
            url.searchParams.set("cetus", runtime.backendSha256);
        const jsonl = await import(__rewriteRelativeImportExtension(url.href));
        if (typeof jsonl.apply !== "function")
            throw new Error("provider: unsupported JSONL artifact");
        if (runtime && hash(readFileSync(entry)) !== runtime.backendSha256) {
            runtimeError = new Error("provider: JSONL artifact changed during load");
        }
        const child = ctx.plugin({ name: jsonl.name, Config: jsonl.Config, apply: jsonl.apply }, { root: root.path });
        try {
            await child.await();
        }
        catch (error) {
            await child.dispose();
            throw error;
        }
        // Once child.await() succeeds, DSH's sessionPersistence is live. If provider
        // verification failed, NEVER dispose child (which would break DSH workspace &
        // session lists); simply withhold mobilePlatformProviderIdentity.
        if (runtimeError || !runtime) {
            warn(`mobile-platform-provider: keeping sessionPersistence active without platform provider identity (${runtimeError instanceof Error ? runtimeError.message : String(runtimeError)})`);
            return { identity: false, cleanup: async () => { } };
        }
        const impl = ctx.reflect?._getImpl?.("sessionPersistence", true);
        if (!impl || child.uid === null || implementationOwner(impl)?.parent?.fiber?.uid !== child.uid) {
            warn("mobile-platform-provider: keeping sessionPersistence active without platform provider identity (provider: JSONL registration owner mismatch)");
            return { identity: false, cleanup: async () => { } };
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
            if (strictImpl !== existing)
                throw new Error("provider: existing persistence implementation not strictly visible");
            // rc.4 uses the service key as its name. Check the installed class as well as the owning fiber.
            const { JsonlSessionPersistence } = await import(__rewriteRelativeImportExtension(pathToFileURL(runtime.entry).href));
            if (backend?.name !== "sessionPersistence" || !(backend instanceof JsonlSessionPersistence)
                || typeof backend.list !== "function" || hash(readFileSync(runtime.entry)) !== runtime.backendSha256) {
                throw new Error("provider: existing persistence backend mismatch");
            }
            if (typeof backend.root !== "string")
                throw new Error("provider: existing persistence root unavailable");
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
            const releaseIdentity = ctx.provide(serviceName, token);
            // A configuration patch that both enables this row and disables
            // `session-persistence-jsonl` is applied by Cordis concurrently. That can
            // make us enter coexistence against a stock backend that is being unmounted
            // in the same tick; if it disappears while we are active, take ownership so
            // DSH never loses `sessionPersistence` (which would strand workspace,
            // session-controller and the bridge in `pending`).
            let disposed = false;
            let takeover;
            let takeoverCleanup;
            const offService = ctx.on?.("internal/service", (name, value) => {
                if (disposed || takeover !== undefined || name !== "sessionPersistence" || value !== undefined)
                    return;
                takeover = (async () => {
                    try {
                        await releaseIdentity?.();
                    }
                    catch { /* the identity provision may already be released */ }
                    registrations.delete(token);
                    const drained = registry.stop();
                    await drained;
                    const mounted = await mountBackend();
                    if (mounted.identity)
                        takeoverCleanup = mounted.cleanup;
                    warn(mounted.identity
                        ? "mobile-platform-provider: stock persistence removed at runtime; took over with own JSONL backend"
                        : "mobile-platform-provider: stock persistence removed at runtime; own JSONL backend is live without provider identity");
                })().catch((error) => {
                    warn(`mobile-platform-provider: takeover after stock persistence removal failed (${error instanceof Error ? error.message : String(error)})`);
                });
            });
            return async () => {
                disposed = true;
                try {
                    offService?.();
                }
                catch { /* already disposed by the fiber */ }
                if (takeover)
                    await takeover;
                if (takeoverCleanup)
                    await takeoverCleanup();
                const drained = registry.stop();
                registrations.delete(token);
                await drained;
            };
        }
        catch (error) {
            warn(`mobile-platform-provider: keeping existing sessionPersistence without platform provider identity (${error instanceof Error ? error.message : String(error)})`);
            return () => { };
        }
    }
    const mounted = await mountBackend();
    return mounted.cleanup;
}
/** Bind only the in-process registration minted by our mounted plugin. */
export async function bindPlatformProvider(options) {
    const { reader, hostId, bootId } = options;
    if (!bootId || await deriveHostId(options.publicKey) !== hostId)
        throw new Error("provider: host identity mismatch");
    const token = reader.get(serviceName);
    const mount = registrations.get(token);
    if (!mount)
        throw new Error("provider: live registration missing");
    const expected = Object.freeze({ hostId, bootId, canonicalRoot: mount.root.path, physicalDomain: mount.root.key,
        providerGeneration: mount.generation, bridgeVersion, providerSha256, backendVersion: mount.backendVersion, backendSha256: mount.backendSha256 });
    let closed = false;
    const identity = () => {
        try {
            if (!closed && registrations.get(token) === mount && reader.get(serviceName) === token && mount.current(reader)
                && original(reader.get("sessionPersistence")) === original(mount.backend)) {
                const root = physical(options.root);
                if (root.key === expected.physicalDomain && root.path === expected.canonicalRoot)
                    return expected;
            }
        }
        catch { /* loss during teardown also permanently invalidates this lease */ }
        closed = true;
        return undefined;
    };
    if (!identity())
        throw new Error("provider: live domain or service mismatch");
    return Object.freeze({ identity, unattributedChange: () => mount.registry.observeUnattributedChange(), close: () => { closed = true; }, async list() {
            if (!identity())
                throw new Error("provider: stale identity");
            const rows = await mount.backend.list();
            if (!identity())
                throw new Error("provider: changed during list");
            return withSessionLocations(rows, mount.backend.locate?.bind(mount.backend));
        } });
}
