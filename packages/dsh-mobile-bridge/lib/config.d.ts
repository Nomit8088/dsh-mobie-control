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
     * local Tailscale IP. Other network addresses are rejected.
     */
    host: z<string, string, "plain">;
    /** TLS listener port for the phone-facing `/mobile/v3` WebSocket. */
    port: z<number, number, "volatile-defined">;
    /** Display name advertised in `challenge`/`hello_ok`. */
    hostName: z<string, string, "volatile">;
    /** Directory holding bridge-state.json and admin.token. */
    dataDir: z<string, string, "plain">;
    /** Admin listener address; loopback by default and never exposed on the LAN. */
    adminHost: z<string, string, "plain">;
    /** Admin listener port for the loopback management surface. */
    adminPort: z<number, number, "volatile-defined">;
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
    /**
     * Register the write-capable device tools (`device_fs_write`). Default false:
     * fail-closed, the read-only tool set is the shipped posture.
     */
    deviceWriteEnabled: z<boolean, boolean, "volatile-defined">;
    /**
     * Trusted platform HTTPS origin (`https://platform.example.com`). This is
     * the *only* source the bridge will bootstrap the platform signing keyset
     * from; the platform business plane (`mobile/v3`) is enabled only when both
     * this and {@link platformId} are set. Not volatile: it binds a trust anchor
     * at start.
     */
    platformOrigin: z<string, string, "plain">;
    /** Platform id the trusted keyset is bound to (audience/issuer check). */
    platformId: z<string, string, "plain">;
    /** Optional MagicDNS name to advertise for the Bot DSH endpoint. */
    botDshTailnetHost: z<string, string, "plain">;
    knowledgeRepositories: z<({
        accountId?: string | null | undefined;
        nodeId?: string | null | undefined;
        hostId?: string | null | undefined;
        grantEpoch?: number | null | undefined;
        botId?: string | null | undefined;
        spaceId?: string | null | undefined;
        libraryId?: string | null | undefined;
        root?: string | null | undefined;
        remoteUrl?: string | null | undefined;
        branch?: string | null | undefined;
        notesSubdir?: string | null | undefined;
        authorizationEnv?: string | null | undefined;
        allowWrite?: boolean | null | undefined;
        allowPull?: boolean | null | undefined;
    } & import("@deepseek-ai/cosmokit").Dict)[], Schemastery.ObjectT<NoInfer<{
        accountId: z<string, string, "plain">;
        nodeId: z<string, string, "plain">;
        hostId: z<string, string, "plain">;
        grantEpoch: z<number, number, "plain">;
        botId: z<string, string, "plain">;
        spaceId: z<string, string, "plain">;
        libraryId: z<string, string, "plain">;
        root: z<string, string, "plain">;
        remoteUrl: z<string, string, "plain">;
        branch: z<string, string, "plain">;
        notesSubdir: z<string, string, "plain">;
        authorizationEnv: z<string, string, "plain">;
        allowWrite: z<boolean, boolean, "plain">;
        allowPull: z<boolean, boolean, "plain">;
    }>>[], "plain">;
    dispatchConfigEnabled: z<boolean, boolean, "volatile-defined">;
    dispatchConfigMandatory: z<boolean, boolean, "volatile-defined">;
    personalBot: z<({
        accountId?: string | null | undefined;
        nodeId?: string | null | undefined;
        hostId?: string | null | undefined;
        grantEpoch?: number | null | undefined;
        botId?: string | null | undefined;
        projectRoot?: string | null | undefined;
        worktreeRoot?: string | null | undefined;
        hostApprovalRequired?: boolean | null | undefined;
    } & import("@deepseek-ai/cosmokit").Dict) | undefined, Schemastery.ObjectT<NoInfer<{
        accountId: z<string, string, "plain">;
        nodeId: z<string, string, "plain">;
        hostId: z<string, string, "plain">;
        grantEpoch: z<number, number, "plain">;
        botId: z<string, string, "plain">;
        projectRoot: z<string, string, "plain">;
        worktreeRoot: z<string, string, "plain">;
        hostApprovalRequired: z<boolean, boolean, "plain">;
    }>> | undefined, "plain">;
    /**
     * Enable the platform control loop (poll → durable commit → ACK) even before
     * the first mobile/v3 connection. Defaults on when an origin is configured.
     */
    platformControlEnabled: z<boolean, boolean, "defined">;
    platformPushEnabled: z<boolean, boolean, "defined">;
    platformEnvironmentFile: z<string, string, "plain">;
    /** Opt in to read-only P8 setup previews from `platformEnvironmentFile`. This build never executes a setup run. */
    platformEnvironmentSetupPreview: z<boolean, boolean, "defined">;
    platformSkillRoot: z<string, string, "plain">;
    /** Opt in to editable copies under `platformSkillRoot/workspace` whose changes are uploaded as candidates. */
    platformSkillEditEnabled: z<boolean, boolean, "defined">;
    /**
     * Personal skill library mode. Off unless `enabled` is true. `userRoot` must be given explicitly; it is never derived
     * from a DSH home. Edit copies are ignored while this mode is on.
     */
    platformSkillLibrary: z<({
        enabled?: boolean | null | undefined;
        userRoot?: string | null | undefined;
        missingThreshold?: ({
            count?: number | null | undefined;
            ratio?: number | null | undefined;
        } & import("@deepseek-ai/cosmokit").Dict) | null | undefined;
    } & import("@deepseek-ai/cosmokit").Dict) | undefined, Schemastery.ObjectT<NoInfer<{
        enabled: z<boolean, boolean, "plain">;
        userRoot: z<string, string, "plain">;
        missingThreshold: z<Schemastery.ObjectS<NoInfer<{
            count: z<number, number, "plain">;
            ratio: z<number, number, "plain">;
        }>>, Schemastery.ObjectT<NoInfer<{
            count: z<number, number, "plain">;
            ratio: z<number, number, "plain">;
        }>>, "plain">;
    }>> | undefined, "plain">;
    platformProviderEnabled: z<boolean, boolean, "defined">;
    platformHistoryRoot: z<string, string, "plain">;
    /** Operator-managed NAS resource IDs and absolute read-only mount directories. */
    platformNasRoots: z<Record<string, string>, {
        [k: string]: string;
    }, "plain">;
    /** Opt in to exposing `/mobile/bot-v2` task discovery (default false; mutually exclusive with ordinary `/mobile/bot-v1`). */
    platformTaskDiscoveryEnabled: z<boolean, boolean, "defined">;
    /** Opt in to enabling Plan 1 managed task execution on `/mobile/bot-v2` via CordisTaskHost (default false; mutually exclusive with ordinary `/mobile/bot-v1`). */
    platformTaskWritesEnabled: z<boolean, boolean, "defined">;
    /** Opt in to read-only declared-deliverable export (`task/export/list`, `task/export/chunk`) on `/mobile/bot-v2` (default false; needs task discovery or writes). */
    platformTaskExportsEnabled: z<boolean, boolean, "defined">;
    /** Enable controlled loopback dev-server preview over Tailnet (exclusive mode only). */
    devPreviewEnabled: z<boolean, boolean, "volatile-defined">;
    /** Optional comma-separated allowed ports or min-max ranges (e.g. "3000-3999,5173"). */
    devPreviewAllowedPorts: z<string, string, "volatile">;
    /** Optional comma-separated extra blocked loopback ports. */
    devPreviewBlockedPorts: z<string, string, "volatile">;
}>>, Schemastery.ObjectT<NoInfer<{
    /**
     * Concrete local address to bind. Left unset the bridge picks the first
     * local Tailscale IP. Other network addresses are rejected.
     */
    host: z<string, string, "plain">;
    /** TLS listener port for the phone-facing `/mobile/v3` WebSocket. */
    port: z<number, number, "volatile-defined">;
    /** Display name advertised in `challenge`/`hello_ok`. */
    hostName: z<string, string, "volatile">;
    /** Directory holding bridge-state.json and admin.token. */
    dataDir: z<string, string, "plain">;
    /** Admin listener address; loopback by default and never exposed on the LAN. */
    adminHost: z<string, string, "plain">;
    /** Admin listener port for the loopback management surface. */
    adminPort: z<number, number, "volatile-defined">;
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
    /**
     * Register the write-capable device tools (`device_fs_write`). Default false:
     * fail-closed, the read-only tool set is the shipped posture.
     */
    deviceWriteEnabled: z<boolean, boolean, "volatile-defined">;
    /**
     * Trusted platform HTTPS origin (`https://platform.example.com`). This is
     * the *only* source the bridge will bootstrap the platform signing keyset
     * from; the platform business plane (`mobile/v3`) is enabled only when both
     * this and {@link platformId} are set. Not volatile: it binds a trust anchor
     * at start.
     */
    platformOrigin: z<string, string, "plain">;
    /** Platform id the trusted keyset is bound to (audience/issuer check). */
    platformId: z<string, string, "plain">;
    /** Optional MagicDNS name to advertise for the Bot DSH endpoint. */
    botDshTailnetHost: z<string, string, "plain">;
    knowledgeRepositories: z<({
        accountId?: string | null | undefined;
        nodeId?: string | null | undefined;
        hostId?: string | null | undefined;
        grantEpoch?: number | null | undefined;
        botId?: string | null | undefined;
        spaceId?: string | null | undefined;
        libraryId?: string | null | undefined;
        root?: string | null | undefined;
        remoteUrl?: string | null | undefined;
        branch?: string | null | undefined;
        notesSubdir?: string | null | undefined;
        authorizationEnv?: string | null | undefined;
        allowWrite?: boolean | null | undefined;
        allowPull?: boolean | null | undefined;
    } & import("@deepseek-ai/cosmokit").Dict)[], Schemastery.ObjectT<NoInfer<{
        accountId: z<string, string, "plain">;
        nodeId: z<string, string, "plain">;
        hostId: z<string, string, "plain">;
        grantEpoch: z<number, number, "plain">;
        botId: z<string, string, "plain">;
        spaceId: z<string, string, "plain">;
        libraryId: z<string, string, "plain">;
        root: z<string, string, "plain">;
        remoteUrl: z<string, string, "plain">;
        branch: z<string, string, "plain">;
        notesSubdir: z<string, string, "plain">;
        authorizationEnv: z<string, string, "plain">;
        allowWrite: z<boolean, boolean, "plain">;
        allowPull: z<boolean, boolean, "plain">;
    }>>[], "plain">;
    dispatchConfigEnabled: z<boolean, boolean, "volatile-defined">;
    dispatchConfigMandatory: z<boolean, boolean, "volatile-defined">;
    personalBot: z<({
        accountId?: string | null | undefined;
        nodeId?: string | null | undefined;
        hostId?: string | null | undefined;
        grantEpoch?: number | null | undefined;
        botId?: string | null | undefined;
        projectRoot?: string | null | undefined;
        worktreeRoot?: string | null | undefined;
        hostApprovalRequired?: boolean | null | undefined;
    } & import("@deepseek-ai/cosmokit").Dict) | undefined, Schemastery.ObjectT<NoInfer<{
        accountId: z<string, string, "plain">;
        nodeId: z<string, string, "plain">;
        hostId: z<string, string, "plain">;
        grantEpoch: z<number, number, "plain">;
        botId: z<string, string, "plain">;
        projectRoot: z<string, string, "plain">;
        worktreeRoot: z<string, string, "plain">;
        hostApprovalRequired: z<boolean, boolean, "plain">;
    }>> | undefined, "plain">;
    /**
     * Enable the platform control loop (poll → durable commit → ACK) even before
     * the first mobile/v3 connection. Defaults on when an origin is configured.
     */
    platformControlEnabled: z<boolean, boolean, "defined">;
    platformPushEnabled: z<boolean, boolean, "defined">;
    platformEnvironmentFile: z<string, string, "plain">;
    /** Opt in to read-only P8 setup previews from `platformEnvironmentFile`. This build never executes a setup run. */
    platformEnvironmentSetupPreview: z<boolean, boolean, "defined">;
    platformSkillRoot: z<string, string, "plain">;
    /** Opt in to editable copies under `platformSkillRoot/workspace` whose changes are uploaded as candidates. */
    platformSkillEditEnabled: z<boolean, boolean, "defined">;
    /**
     * Personal skill library mode. Off unless `enabled` is true. `userRoot` must be given explicitly; it is never derived
     * from a DSH home. Edit copies are ignored while this mode is on.
     */
    platformSkillLibrary: z<({
        enabled?: boolean | null | undefined;
        userRoot?: string | null | undefined;
        missingThreshold?: ({
            count?: number | null | undefined;
            ratio?: number | null | undefined;
        } & import("@deepseek-ai/cosmokit").Dict) | null | undefined;
    } & import("@deepseek-ai/cosmokit").Dict) | undefined, Schemastery.ObjectT<NoInfer<{
        enabled: z<boolean, boolean, "plain">;
        userRoot: z<string, string, "plain">;
        missingThreshold: z<Schemastery.ObjectS<NoInfer<{
            count: z<number, number, "plain">;
            ratio: z<number, number, "plain">;
        }>>, Schemastery.ObjectT<NoInfer<{
            count: z<number, number, "plain">;
            ratio: z<number, number, "plain">;
        }>>, "plain">;
    }>> | undefined, "plain">;
    platformProviderEnabled: z<boolean, boolean, "defined">;
    platformHistoryRoot: z<string, string, "plain">;
    /** Operator-managed NAS resource IDs and absolute read-only mount directories. */
    platformNasRoots: z<Record<string, string>, {
        [k: string]: string;
    }, "plain">;
    /** Opt in to exposing `/mobile/bot-v2` task discovery (default false; mutually exclusive with ordinary `/mobile/bot-v1`). */
    platformTaskDiscoveryEnabled: z<boolean, boolean, "defined">;
    /** Opt in to enabling Plan 1 managed task execution on `/mobile/bot-v2` via CordisTaskHost (default false; mutually exclusive with ordinary `/mobile/bot-v1`). */
    platformTaskWritesEnabled: z<boolean, boolean, "defined">;
    /** Opt in to read-only declared-deliverable export (`task/export/list`, `task/export/chunk`) on `/mobile/bot-v2` (default false; needs task discovery or writes). */
    platformTaskExportsEnabled: z<boolean, boolean, "defined">;
    /** Enable controlled loopback dev-server preview over Tailnet (exclusive mode only). */
    devPreviewEnabled: z<boolean, boolean, "volatile-defined">;
    /** Optional comma-separated allowed ports or min-max ranges (e.g. "3000-3999,5173"). */
    devPreviewAllowedPorts: z<string, string, "volatile">;
    /** Optional comma-separated extra blocked loopback ports. */
    devPreviewBlockedPorts: z<string, string, "volatile">;
}>>, "plain">;
export type BridgeConfigSchema = ReturnType<typeof Config>;
