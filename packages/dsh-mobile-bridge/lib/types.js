/** Shared bridge types and deployment constants. */
export const BRIDGE_VERSION = "2.0.0";
export const PLUGIN_NAME = "dsh-mobile-bridge";
function isVolatileAccessor(value) {
    return value !== null && typeof value === "object" && typeof value.get === "function";
}
/** Read one config field, unwrapping a volatile accessor when present. */
export function readConfigField(value) {
    return isVolatileAccessor(value) ? value.get() : value;
}
/**
 * Snapshot a resolved Cordis Config into a plain {@link BridgeConfig}.
 *
 * The bridge intentionally snapshots: it binds a TLS listener, writes a host
 * identity and reads the window sizes once per start, so a changed value is a
 * restart, not a hot swap. The configuration page says so explicitly.
 */
export function plainBridgeConfig(config) {
    const plain = {};
    for (const [key, value] of Object.entries(config)) {
        const unwrapped = readConfigField(value);
        if (unwrapped !== undefined)
            plain[key] = unwrapped;
    }
    return plain;
}
