import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));

function resolveAddonPath() {
  const triple = `${process.platform}-${process.arch}`;
  const candidates = [
    join(here, "native", `cetus_iroh.${triple}.node`),
    join(here, "native", "cetus_iroh.node"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(
    `Missing native cetus-iroh N-API binary for ${triple}. Checked:\n${candidates.join("\n")}\nRun: pnpm --filter @dsh-mobile/iroh build:napi`
  );
}

let cachedAddon = null;
function loadAddon() {
  if (!cachedAddon) cachedAddon = require(resolveAddonPath());
  return cachedAddon;
}

export function isIrohNativeAvailable() {
  try {
    resolveAddonPath();
    return true;
  } catch {
    return false;
  }
}

export class IrohNode {
  #native;

  constructor(nativeNode) {
    this.#native = nativeNode;
  }

  /**
   * Start an iroh Endpoint.
   * @param {import("./index.d.ts").IrohNodeConfig} config
   * @param {(event: import("./index.d.ts").IrohEvent) => void} onEvent
   */
  static async start(config, onEvent) {
    const addon = loadAddon();
    const nativeNode = await addon.NativeIrohNode.start(
      JSON.stringify(config),
      (rawJson) => {
        if (typeof rawJson !== "string") return;
        try {
          onEvent(JSON.parse(rawJson));
        } catch {
          // Ignore malformed event payloads
        }
      }
    );
    return new IrohNode(nativeNode);
  }

  get endpointId() {
    return this.#native.endpointId();
  }

  localAddrs() {
    return this.#native.localAddrs();
  }

  async waitOnline(timeoutMs = 5000) {
    await this.#native.waitOnline(timeoutMs);
  }

  async connect(remoteEndpointId, alpn, options = {}) {
    const raw = await this.#native.connect(
      remoteEndpointId,
      alpn,
      options.relayUrl ?? null,
      options.directAddrs ?? null
    );
    return JSON.parse(raw);
  }

  sendText(connId, text) {
    this.#native.sendText(connId, text);
  }

  sendBinary(connId, data) {
    this.#native.sendBinary(connId, Buffer.isBuffer(data) ? data : Buffer.from(data));
  }

  closeConnection(connId, code = 0, reason = "") {
    this.#native.closeConnection(connId, code, reason);
  }

  probePath(connId) {
    return JSON.parse(this.#native.probePath(connId));
  }

  async networkChanged() {
    await this.#native.networkChanged();
  }

  async shutdown() {
    await this.#native.shutdown();
  }
}
