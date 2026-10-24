/**
 * Schemastery declaration of every configuration field the bridge accepts.
 *
 * Two reasons this file exists:
 *
 * 1. `@deepseek-ai/dsh-settings` builds its configuration forms from
 *    `entry.fiber.runtime.Config` (`dsh-settings/lib/index.js`: `schema(entry)`).
 *    A plugin that declares no schema gets no namespace, therefore no Plugins
 *    page — so the Web configuration page shipped in `client/index.js` depends
 *    on this export.
 * 2. Only fields marked `.volatile()` are projected into a form
 *    (`volatileForm(schema)`). Everything else stays config-file-only, which is
 *    deliberate for infrastructure fields (`host`, `adminHost`, `dataDir`).
 *
 * `cordis.patch.yml` carries the defaults for the browser surface; the values
 * here are the *documented* defaults the form shows before a user override.
 * Keep this schema and {@link BridgeConfig} in step: `Config` must accept every
 * key the bridge understands, or a valid patch file stops loading.
 */
import z from "@deepseek-ai/schemastery";
export declare const Config: z<Schemastery.ObjectS<NoInfer<{
    /**
     * Concrete local address to bind. Left unset the bridge picks the first
     * non-internal IPv4. Not volatile: a wrong value takes the host off the LAN.
     */
    host: z<string, string, "plain">;
    /** TLS listener port for the phone-facing `mobile/v1` WebSocket. */
    port: z<number, number, "volatile-defined">;
    /** Display name advertised in `challenge`/`hello_ok` and the pairing QR. */
    hostName: z<string, string, "volatile">;
    /** Directory holding bridge-state.json and admin.token. */
    dataDir: z<string, string, "plain">;
    /** Admin listener address; loopback by default and never exposed on the LAN. */
    adminHost: z<string, string, "plain">;
    /** Admin listener port for the loopback management surface. */
    adminPort: z<number, number, "volatile-defined">;
    /** Pairing code lifetime. */
    pairTtlMs: z<number, number, "plain">;
    /** Message window used for session subscribe and history. */
    maxMessages: z<number, number, "volatile-defined">;
    /**
     * Bridge→mobile frame ceiling (`hello_ok.limits.maxFrameBytes`).
     *
     * Payloads that can grow without bound — the session/subscribe snapshot and
     * session/history pages — are fitted under this budget, so an oversized
     * session degrades into a shorter, pageable window instead of a frame the
     * transport refuses. Raising it only helps if the phone can receive larger
     * frames; lowering it costs window depth, never correctness.
     */
    outboundMaxBytes: z<number, number, "volatile-defined">;
    /**
     * Opening-snapshot budget (`session/subscribe`). Separate from
     * `outboundMaxBytes` because the frame ceiling is a transport fact, while this
     * is the interactive budget that decides how long a tap on a session blocks.
     */
    snapshotMaxBytes: z<number, number, "volatile-defined">;
    /** DSH version reported in host descriptors. */
    dshVersion: z<string, string, "plain">;
    /**
     * Directory whose Workspace new phone sessions join by default. Volatile so
     * it can be pointed at a real checkout from the Web page without editing the
     * profile patch by hand.
     */
    defaultWorkspacePath: z<string, string, "volatile">;
    /** Create `defaultWorkspacePath` when it does not exist. */
    ensureDefaultWorkspace: z<boolean, boolean, "volatile-defined">;
    /** P3 self-hosted Gateway URL (e.g. wss://114.132.184.78:8443). */
    gatewayUrl: z<string, string, "plain">;
    /** P3 self-hosted Gateway SPKI pin (base64url). */
    gatewayPin: z<string, string, "plain">;
    /** Gateway worker credential. */
    gatewayWorkerCredential: z<string, string, "plain">;
    /** One-time host-enroll join code for first Gateway registration. */
    gatewayEnrollCode: z<string, string, "plain">;
    /** Enable outbound Gateway uplink connection. */
    gatewayEnabled: z<boolean, boolean, "defined">;
    /**
     * Register the write-capable device tools (`device_fs_write`). Default false:
     * fail-closed, the read-only tool set is the shipped posture.
     */
    deviceWriteEnabled: z<boolean, boolean, "volatile-defined">;
}>>, Schemastery.ObjectT<NoInfer<{
    /**
     * Concrete local address to bind. Left unset the bridge picks the first
     * non-internal IPv4. Not volatile: a wrong value takes the host off the LAN.
     */
    host: z<string, string, "plain">;
    /** TLS listener port for the phone-facing `mobile/v1` WebSocket. */
    port: z<number, number, "volatile-defined">;
    /** Display name advertised in `challenge`/`hello_ok` and the pairing QR. */
    hostName: z<string, string, "volatile">;
    /** Directory holding bridge-state.json and admin.token. */
    dataDir: z<string, string, "plain">;
    /** Admin listener address; loopback by default and never exposed on the LAN. */
    adminHost: z<string, string, "plain">;
    /** Admin listener port for the loopback management surface. */
    adminPort: z<number, number, "volatile-defined">;
    /** Pairing code lifetime. */
    pairTtlMs: z<number, number, "plain">;
    /** Message window used for session subscribe and history. */
    maxMessages: z<number, number, "volatile-defined">;
    /**
     * Bridge→mobile frame ceiling (`hello_ok.limits.maxFrameBytes`).
     *
     * Payloads that can grow without bound — the session/subscribe snapshot and
     * session/history pages — are fitted under this budget, so an oversized
     * session degrades into a shorter, pageable window instead of a frame the
     * transport refuses. Raising it only helps if the phone can receive larger
     * frames; lowering it costs window depth, never correctness.
     */
    outboundMaxBytes: z<number, number, "volatile-defined">;
    /**
     * Opening-snapshot budget (`session/subscribe`). Separate from
     * `outboundMaxBytes` because the frame ceiling is a transport fact, while this
     * is the interactive budget that decides how long a tap on a session blocks.
     */
    snapshotMaxBytes: z<number, number, "volatile-defined">;
    /** DSH version reported in host descriptors. */
    dshVersion: z<string, string, "plain">;
    /**
     * Directory whose Workspace new phone sessions join by default. Volatile so
     * it can be pointed at a real checkout from the Web page without editing the
     * profile patch by hand.
     */
    defaultWorkspacePath: z<string, string, "volatile">;
    /** Create `defaultWorkspacePath` when it does not exist. */
    ensureDefaultWorkspace: z<boolean, boolean, "volatile-defined">;
    /** P3 self-hosted Gateway URL (e.g. wss://114.132.184.78:8443). */
    gatewayUrl: z<string, string, "plain">;
    /** P3 self-hosted Gateway SPKI pin (base64url). */
    gatewayPin: z<string, string, "plain">;
    /** Gateway worker credential. */
    gatewayWorkerCredential: z<string, string, "plain">;
    /** One-time host-enroll join code for first Gateway registration. */
    gatewayEnrollCode: z<string, string, "plain">;
    /** Enable outbound Gateway uplink connection. */
    gatewayEnabled: z<boolean, boolean, "defined">;
    /**
     * Register the write-capable device tools (`device_fs_write`). Default false:
     * fail-closed, the read-only tool set is the shipped posture.
     */
    deviceWriteEnabled: z<boolean, boolean, "volatile-defined">;
}>>, "plain">;
export type BridgeConfigSchema = ReturnType<typeof Config>;
