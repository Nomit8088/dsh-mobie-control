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
import { parsePlatformNasRoots } from "./platform-nas.js";
export const Config = z.object({
    /**
     * Concrete local address to bind. Left unset the bridge picks the first
     * local Tailscale IP. Other network addresses are rejected.
     */
    host: z.string(),
    /** TLS listener port for the phone-facing `/mobile/v3` WebSocket. */
    port: z
        .number()
        .step(1)
        .min(1)
        .max(65535)
        .default(3780)
        .description("手机连接的端口（TLS/WSS）。修改后需要重启 DSH 才会生效。")
        .volatile(),
    /** Display name advertised in `challenge`/`hello_ok`. */
    hostName: z
        .string()
        .description("电脑在手机上显示的名称。留空则使用「DSH Host」。")
        .volatile(),
    /** Directory holding bridge-state.json and admin.token. */
    dataDir: z.string(),
    /** Admin listener address; loopback by default and never exposed on the LAN. */
    adminHost: z.string(),
    /** Admin listener port for the loopback management surface. */
    adminPort: z
        .number()
        .step(1)
        .min(1)
        .max(65535)
        .default(3781)
        .description("本机管理页面端口（仅 127.0.0.1）。修改后需要重启 DSH 才会生效。")
        .volatile(),
    /** Message window used for session subscribe and history. */
    maxMessages: z
        .number()
        .step(1)
        .min(1)
        .max(1000)
        .default(50)
        .description("聊天历史一次拉取的消息条数。")
        .volatile(),
    /**
     * Bridge→mobile frame ceiling (`hello_ok.limits.maxFrameBytes`).
     *
     * Payloads that can grow without bound — the session/subscribe snapshot and
     * session/history pages — are fitted under this budget, so an oversized
     * session degrades into a shorter, pageable window instead of a frame the
     * transport refuses. Raising it only helps if the phone can receive larger
     * frames; lowering it costs window depth, never correctness.
     */
    outboundMaxBytes: z
        .number()
        .step(1)
        .min(1024)
        .max(64 * 1024 * 1024)
        .default(1024 * 1024)
        .description("单条外发帧的字节上限（默认 1 MiB）。会话快照与历史分页会按此预算自动收缩窗口。")
        .volatile(),
    /**
     * Opening-snapshot budget (`session/subscribe`). Separate from
     * `outboundMaxBytes` because the frame ceiling is a transport fact, while this
     * is the interactive budget that decides how long a tap on a session blocks.
     */
    snapshotMaxBytes: z
        .number()
        .step(1)
        .min(16 * 1024)
        .max(64 * 1024 * 1024)
        .default(192 * 1024)
        .description("打开会话时首屏快照的字节预算（默认 192 KiB）。公网/蜂窝下过大的首屏会让点开会话卡顿数秒；被裁掉的历史仍可在会话内向上翻页加载。")
        .volatile(),
    /** DSH version reported in host descriptors. */
    dshVersion: z.string(),
    /**
     * Directory whose Workspace new phone sessions join by default. Volatile so
     * it can be pointed at a real checkout from the Web page without editing the
     * profile patch by hand.
     */
    defaultWorkspacePath: z
        .string()
        .description("手机新建会话默认加入的 Workspace 目录（留空则不分组）。")
        .volatile(),
    /** Create `defaultWorkspacePath` when it does not exist. */
    ensureDefaultWorkspace: z
        .boolean()
        .default(false)
        .description("上面的目录不存在时自动创建；关闭时报错而不是静默降级。")
        .volatile(),
    /**
     * Register the write-capable device tools (`device_fs_write`). Default false:
     * fail-closed, the read-only tool set is the shipped posture.
     */
    deviceWriteEnabled: z
        .boolean()
        .default(false)
        .description("允许向手机写入文件（device_fs_write）注册到 DSH 工具运行时；关闭时只有只读工具可用。")
        .volatile(),
    /**
     * Trusted platform HTTPS origin (`https://platform.example.com`). This is
     * the *only* source the bridge will bootstrap the platform signing keyset
     * from; the platform business plane (`mobile/v3`) is enabled only when both
     * this and {@link platformId} are set. Not volatile: it binds a trust anchor
     * at start.
     */
    platformOrigin: z.string(),
    /** Platform id the trusted keyset is bound to (audience/issuer check). */
    platformId: z.string(),
    /** Optional MagicDNS name to advertise for the Bot DSH endpoint. */
    botDshTailnetHost: z.string(),
    knowledgeRepositories: z.array(z.object({
        accountId: z.string(), nodeId: z.string(), hostId: z.string(), grantEpoch: z.number(), botId: z.string(),
        spaceId: z.string(), libraryId: z.string(), root: z.string(), remoteUrl: z.string(), branch: z.string(),
        notesSubdir: z.string(), authorizationEnv: z.string(), allowWrite: z.boolean(), allowPull: z.boolean(),
    })),
    dispatchConfigEnabled: z.boolean().default(true)
        .description("允许已授权的 Bot 在派发前核对模型与思考强度。修改后重启 DSH 生效。")
        .volatile(),
    dispatchConfigMandatory: z.boolean().default(false)
        .description("强制使用配对租约，拒绝旧版派发。修改后重启 DSH 生效。")
        .volatile(),
    personalBot: z.union([
        z.object({
            accountId: z.string(), nodeId: z.string(), hostId: z.string(), grantEpoch: z.number(), botId: z.string(),
            projectRoot: z.string(), worktreeRoot: z.string(), hostApprovalRequired: z.boolean(),
        }),
        z.const(undefined),
    ]),
    /**
     * Enable the platform control loop (poll → durable commit → ACK) even before
     * the first mobile/v3 connection. Defaults on when an origin is configured.
     */
    platformControlEnabled: z.boolean().default(true),
    platformPushEnabled: z.boolean().default(false),
    platformEnvironmentFile: z.string(),
    /** Opt in to read-only P8 setup previews from `platformEnvironmentFile`. This build never executes a setup run. */
    platformEnvironmentSetupPreview: z.boolean().default(false),
    platformSkillRoot: z.string(),
    /** Opt in to editable copies under `platformSkillRoot/workspace` whose changes are uploaded as candidates. */
    platformSkillEditEnabled: z.boolean().default(false),
    /**
     * Personal skill library mode. Off unless `enabled` is true. `userRoot` must be given explicitly; it is never derived
     * from a DSH home. Edit copies are ignored while this mode is on.
     */
    // A union with `undefined` keeps an absent field absent, so profiles without it resolve exactly as before.
    platformSkillLibrary: z.union([
        z.object({
            enabled: z.boolean(),
            userRoot: z.string(),
            missingThreshold: z.object({ count: z.number(), ratio: z.number() }),
        }),
        z.const(undefined),
    ]),
    platformProviderEnabled: z.boolean().default(false),
    platformHistoryRoot: z.string(),
    /** Operator-managed NAS resource IDs and absolute read-only mount directories. */
    platformNasRoots: z.transform(z.any(), (value) => Object.fromEntries(parsePlatformNasRoots(value))),
    /** Opt in to exposing `/mobile/bot-v2` task discovery (default false; mutually exclusive with ordinary `/mobile/bot-v1`). */
    platformTaskDiscoveryEnabled: z.boolean().default(false),
    /** Opt in to enabling Plan 1 managed task execution on `/mobile/bot-v2` via CordisTaskHost (default false; mutually exclusive with ordinary `/mobile/bot-v1`). */
    platformTaskWritesEnabled: z.boolean().default(false),
    /** Opt in to read-only declared-deliverable export (`task/export/list`, `task/export/chunk`) on `/mobile/bot-v2` (default false; needs task discovery or writes). */
    platformTaskExportsEnabled: z.boolean().default(false),
    /** Enable controlled loopback dev-server preview over Tailnet (exclusive mode only). */
    devPreviewEnabled: z
        .boolean()
        .default(true)
        .description("允许手机在独占模式下安全预览宿主机本地开发服务（仅限允许端口的回环地址）。")
        .volatile(),
    /** Optional comma-separated allowed ports or min-max ranges (e.g. "3000-3999,5173"). */
    devPreviewAllowedPorts: z
        .string()
        .description("允许预览的宿主机本地端口范围（留空使用默认开发端口段，不可绕过安全黑名单）。")
        .volatile(),
    /** Optional comma-separated extra blocked loopback ports. */
    devPreviewBlockedPorts: z
        .string()
        .description("额外禁止预览的宿主机本地端口（逗号分隔）。")
        .volatile(),
});
