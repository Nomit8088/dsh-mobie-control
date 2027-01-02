var __rewriteRelativeImportExtension = (this && this.__rewriteRelativeImportExtension) || function (path, preserveJsx) {
    if (typeof path === "string" && /^\.\.?\//.test(path)) {
        return path.replace(/\.(tsx)$|((?:\.d)?)((?:\.[^./]+?)?)\.([cm]?)ts$/i, function (m, tsx, d, ext, cm) {
            return tsx ? preserveJsx ? ".jsx" : ".js" : d && (!ext || !cm) ? m : (d + ext + "." + cm.toLowerCase() + "js");
        });
    }
    return path;
};
/**
 * Bot Runtime -> DSH Bridge iroh QUIC dialer (`cetus/bot-dsh/v1`).
 *
 * Implements the exact `DshSocket` / `DshDialer` contract over `cetus-iroh`
 * so Bot Runtime can dispatch to DSH hosts over iroh QUIC P2P + domestic Relay
 * without Tailscale or `dsh-tailnet-relay.mjs`.
 */
import { addAbortListener } from "node:events";
import { existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { IROH_ALPN_BOT_DSH_V1, IROH_IDLE_TIMEOUT_MS, IROH_KEEPALIVE_INTERVAL_MS, isIrohEndpointId, } from "@dsh-mobile/protocol";
export class IrohDshDialerPool {
    opts;
    node = null;
    listeners = new Map();
    constructor(opts = {}) {
        this.opts = opts;
    }
    async ensureStarted() {
        if (this.node)
            return this.node;
        const startFn = this.opts.startNode ?? (async (cfg, onEv) => {
            const candidates = [
                new URL("../cetus-iroh/index.mjs", import.meta.url),
                new URL("../../cetus-iroh/index.mjs", import.meta.url),
            ];
            const chosen = candidates.find((u) => existsSync(fileURLToPath(u)));
            const specifier = chosen ? pathToFileURL(fileURLToPath(chosen)).href : "../../cetus-iroh/index.mjs";
            const mod = (await import(__rewriteRelativeImportExtension(specifier)));
            return mod.IrohNode.start(cfg, onEv);
        });
        this.node = await startFn({
            ...(this.opts.stateDir && { stateDir: this.opts.stateDir }),
            ...(this.opts.relayUrl && { relayUrl: this.opts.relayUrl }),
            alpns: [],
            keepaliveSecs: Math.round(IROH_KEEPALIVE_INTERVAL_MS / 1000),
            idleTimeoutSecs: Math.round(IROH_IDLE_TIMEOUT_MS / 1000),
        }, (ev) => {
            const sub = this.listeners.get(ev.connId);
            if (!sub)
                return;
            if (ev.type === "text" && typeof ev.text === "string")
                sub.onText(ev.text);
            else if (ev.type === "closed")
                sub.onClose(ev.reason ?? "closed");
        });
        return this.node;
    }
    async dial(target, signal) {
        if (!isIrohEndpointId(target.endpointId)) {
            throw new Error("Invalid iroh EndpointId for DSH dispatch");
        }
        signal.throwIfAborted();
        const node = await this.ensureStarted();
        const conn = await node.connect(target.endpointId, IROH_ALPN_BOT_DSH_V1, {
            ...(target.relayUrl ? { relayUrl: target.relayUrl } : this.opts.relayUrl ? { relayUrl: this.opts.relayUrl } : {}),
            ...(target.directAddrs ? { directAddrs: [...target.directAddrs] } : {}),
        });
        const queue = [];
        let closed = false;
        let closeError = null;
        let waiter = null;
        const finishClose = (reason) => {
            if (closed)
                return;
            closed = true;
            closeError = new Error(`iroh DSH socket closed: ${reason}`);
            this.listeners.delete(conn.connId);
            if (waiter) {
                const w = waiter;
                waiter = null;
                w.reject(closeError);
            }
        };
        this.listeners.set(conn.connId, {
            onText(text) {
                if (waiter) {
                    const w = waiter;
                    waiter = null;
                    w.resolve(text);
                }
                else {
                    queue.push(text);
                }
            },
            onClose: finishClose,
        });
        const abortSub = addAbortListener(signal, () => {
            node.closeConnection(conn.connId, 1000, "aborted");
            finishClose("aborted");
        });
        return {
            observeAdvertised: true,
            workObserveAdvertised: true,
            workDetailAdvertised: true,
            timelineAdvertised: true,
            configAdvertised: true,
            knowledgeAdvertised: true,
            dispatchWatchAdvertised: true,
            send(text) {
                if (closed)
                    throw closeError ?? new Error("iroh DSH socket closed");
                node.sendText(conn.connId, text);
            },
            next(readSignal) {
                if (queue.length > 0)
                    return Promise.resolve(queue.shift());
                if (closed)
                    return Promise.reject(closeError ?? new Error("iroh DSH socket closed"));
                if (readSignal.aborted)
                    return Promise.reject(readSignal.reason ?? new Error("aborted"));
                return new Promise((resolve, reject) => {
                    const readSub = addAbortListener(readSignal, () => {
                        if (waiter?.resolve === resolve)
                            waiter = null;
                        node.closeConnection(conn.connId, 1000, "read_aborted");
                        finishClose("read_aborted");
                        reject(readSignal.reason instanceof Error ? readSignal.reason : new Error("read aborted"));
                    });
                    waiter = {
                        resolve(text) {
                            readSub[Symbol.dispose]();
                            resolve(text);
                        },
                        reject(err) {
                            readSub[Symbol.dispose]();
                            reject(err);
                        },
                    };
                });
            },
            close() {
                abortSub[Symbol.dispose]();
                node.closeConnection(conn.connId, 1000, "closed");
                finishClose("closed");
            },
        };
    }
    async shutdown() {
        const node = this.node;
        this.node = null;
        this.listeners.clear();
        if (node)
            await node.shutdown();
    }
}
