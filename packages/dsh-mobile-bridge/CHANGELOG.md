# Bridge 变更记录

本模块独立使用 `bridge/v<version>` 命名 tag。当前 [package.json](package.json) 与 [运行时版本常量](src/types.ts) 为 **2.2.2**。源码归档、离线签发、市场开放及主机安装分别核实。

## Unreleased

## 2.2.2 · 2027-01-02

- 为 `cetus-iroh-core` 出站 QUIC `connect()` 与控制流打开增加默认 10s 超时保护（可通过 `connectTimeoutSecs` 配置），防止不可达对端长期阻塞。
- 为 `IrohMobileTransport` 补充 `incoming`、`v4/accepted`、`v4/rejected` 与 `closed` 诊断日志，便于现场排查握手失败原因。

## 2.2.1 · 2027-01-02

- 修复 `ForgeBridgeService.resolveForge()` 在 DSH `0.4.0-rc.1` 上读取未声明 `inject` 的子服务 `forge:viewer` 抛出异常并导致 `iroh v4` 握手阶段 `dsh web` 崩溃的问题；为 `resolveForge` / `resolveForgeSession` / `resolveSessionsStore` / `resolveSessionProjections` 补充 `try/catch` 降级保护。
- 为 `IrohMobileTransport` 握手与帧处理补充异常捕获，避免单连接错误穿透 N-API 回调终止宿主进程。

## 2.2.0 · 2027-01-02

本版仅支持 DSH `0.4.0-rc.1`，新增 `cetus/mobile/v4` iroh QUIC P2P 传输层、`terminal/v1` 交互式终端与 `forge/review/v1` 代码评审适配，并保留 `mobile/v3` 兼容。

- CET-092 新增 `IrohMobileTransport` 与 `cetus/mobile/v4`（1-RTT RFC 5705 信道绑定握手、内嵌 `hostInfo`、并发 `v4/bootstrap`、带内 `v4/renew` 无感续租、300s 空闲超时与 15s QUIC 保活）；宿主机免 Tailscale 也可启动 iroh 监听。支持在独立打包插件内解析随包附带的 `cetus-iroh` 原生 N-API 插件（`../cetus-iroh` 优先，回退 `../../cetus-iroh`）。

- CET-085 新增可选能力位 `terminal/v1` 及 11 项 `terminal/*` 交互式终端 RPC（`terminal/list`、`terminal/environment`、`terminal/shells`、`terminal/create`、`terminal/rename`、`terminal/close`、`terminal/hand-back`、`terminal/attach`、`terminal/detach`、`terminal/input`、`terminal/resize`）与 5 类推送帧（`terminal/snapshot`、`terminal/output`、`terminal/state`、`terminal/ack`、`terminal/closed`），同时支持托管 `/mobile/v3`（独占实例所有者）与个人直连 `/personal/workbench/v1`（任意已授权会话）。运行时懒探测 DSH `0.4.0-rc.1` 的 `terminalController`、`typertGateway` 与 `connection`（不写入 `inject`），按连接维护独立 owner `PeerScope`、大屏分片、20ms/64 KiB 输出合并、严格单调序号与策略变更即时撤权；`detach` 与断连永不终止宿主机 PTY。已重建 `lib/`；真实运行中 DSH 宿主与 Android 真机联调待验。

- CET-066 在[普通派发只读观察](../../docs/bridge/development.md#普通派发只读观察)中核对原请求、运行与任务树的关联。当前轮没有成功写入该树的证据时，不为这笔委托证明进度或清单达成。保留已有会话级只读接口。

- CET-086 新增可选能力位 `forge/review/v1` 及 7 项 `forge/*` 只读评审与会话关联 RPC（`forge/list`、`forge/detail`、`forge/diff/files`、`forge/diff/patch`、`forge/session/bindings`、`forge/session/link`、`forge/session/unlink`）。运行时懒探测 DSH `0.4.0-rc.1` 内置 `ctx.forge` 与 `ctx.forgeSession`（不写入 `inject`），严格限定独占实例所有者（共享或非所有者返回 `permission/denied`），按规范 URL 与 `(forge, host, repository, number)` 隔离跨平台多主机同号请求，单文件 Diff 遵守帧字节预算，多对多会话绑定复用 `forgeSession.track`/`dismiss` 与冷投影。已重建 `lib/`；真实 DSH Forge 仓库联调待验。

- CET-080 增加可选[本人待办与原件核验](../../docs/bridge/development.md#原件与本人待办核验)，按原轮核实未决卡、文本创建与完整读回。独占本人可对明确授权的原交付物按用途核验。

- CET-080 增加[原号清单观察](../../docs/shared/protocol.md#工作查证只读契约)。只在双重签名范围、原工作区和原运行均可复核时返回清单通过数。旧端沿用原号状态查询。
- CET-031 增加可协商的独占会话 Timeline 只读摘要，逐会话核权，省略无法证明的进度。
- CET-084 增加工作区管理检查、归档预览和 SQLite 原操作回执。更换注册表或管理提供者后停止使用旧预览，重启查证同时核对原回执、归档集和置顶集。写入取决于宿主的原子复核与持久查证能力。标准 RC1 不开放新增写入，不调用原生整区归档。
- 修复工作台新建会话显式开启或关闭 Agent Team 时，首条消息因 `session/not-found` 无法发送的问题。独占实例所有者可在首轮开始前读写经本机环境和身份核验的空白主会话 Team 设置。时间线、子代理发信和会话列表仍排除空白会话。
- CET-078 增加[本机个人工作台](../../docs/bridge/development.md#个人工作台的隔离验证)。可在未配置 Tailnet 的独占实例选择局域网、短时扫码和逐设备授权。增加持钥重连、受限新建、文字收发、分权待办与交付文件、原操作查证和可选系统 VPN 重连。未开放电脑代手机入网，未发行。
- CET-078 修复审批或提问先受理、稍后结算时手机重连仍一直显示待核实的问题。按原操作查证时核验原调用和参数、提交者及落盘结果，证据不足保留待核实，不重发决定。

- CET-077 统一受管任务模式判断、派发依赖与审批参数解析，保留独占和共享的不同结算方式。部署预检复用运行时的历史目录扫描规则，识别 POSIX 发布中断的合法临时文件。

## 2.1.0 · 2026-12-27

本版仅支持 DSH `0.4.0-rc.1`，保留 `mobile/v3` 和 Bot 契约。请先确认宿主与历史存储版本，在备份后按[市场升级步骤](../../docs/bridge/development.md#原生市场安装与升级)切换，旧版宿主请保留原安装。

- CET-076 将插件、运行时、历史提供方、市场与预检统一到 **DSH `0.4.0-rc.1`**、Cordis `4.3.0` 和同版 JSONL。保留原生历史服务并验证实例、物理目录和代次。旧 `2.0.0` 发行包仍只适用于原宿主。迁移前请核对[接入指南](../../docs/bridge/development.md)和[实装范围](../../docs/shared/implementation-facts.md#rc1-实装与原生能力对照)。
- 历史、图片引用、子代理和任务证据改用固定截点的 `events`。受限检索在宿主查询前传入授权范围，续页和交付时复核权限。工作区按 ID 归属，发消息、派发、分叉、文件和审查操作核对实际执行环境。共享文件原文、预览及依赖资源须在授权根内。累计 Git 差异拒绝不能安全只读检查的仓库配置。
- 区分批量停止与确认删除，保留防重放和结算证据。修正待办竞答、继续态提问、队列未知状态和前台作业过滤。按实装服务提供模型目录与 Office 预览，隐藏不能逐项授权的工作台定时入口。管理令牌不再出现在启动链接中。Bot 受管写入保持关闭，旧任务身份和环境修订的处理见[任务架构](../../docs/bot/architecture.md)。
- 新增默认关闭的[知识库主机副本](../../docs/bridge/development.md#知识库主机副本)。独占主机可为指定账号、Bot、空间和 Git 库提供状态核验，分别开启快进拉取与单笔 Markdown 写入。须直连、协商 `knowledge/host-v1` 并持有配对租约。确认后复核基线，回读远端提交后才报告已推送，断线可查证原操作。
- 工作台重开会话时可[复用首屏持久记录](../../docs/bridge/development.md#首屏记录复用)。Bridge 重新核权、订阅并返回当前投影和助手流基线。记录前缀摘要一致时仅下发新增部分，旧端和未命中时仍返回完整首屏。

## 2.0.0 · 2026-12-26

本版要求 DSH `0.3.0-rc.4`，沿用 `mobile/v3`。安装或更新须在本机确认，首次从开发链接迁移前请阅读[本机操作与恢复说明](../../docs/bridge/development.md#原生市场安装与升级)。

- 支持[原生市场发行与本机确认更新](../../docs/bridge/development.md#原生市场安装与升级)。独立发行目录内置私有协议，离线核对签名清单、固定 Git 提交、索引和包字节。开发环境仍可用工作区链接。Gateway 不获得执行权限。

- 新增[升级中心只读观测](../../docs/bridge/development.md#升级中心只读观测)。Bridge 每 30 秒独立签名上报加载时安装树摘要、能力、健康与忙闲原因。旧 Gateway 可继续使用原登记和控制流程，缺少忙闲证据时保留未知，不声明排空或升级能力。

- CET-058 / CET-059 增强个人技能库模式诊断与同步流程：
  - 新增结构化配置诊断 `resolveSkillLibraryConfigDetailed` 与 `disabledSkillLibraryStatus`；`adminDebug().managedSkillLibrary` 在未启用、配置非法、缺少 `platformPlane` 或 `platformControlEnabled: false` 时仍输出脱敏状态（含 `configState`、`configIssue`、`toolRegistered`、`toolIssue`、`approvalHookRegistered`、`nextAction`、`skillsCount`、`excluded`、`lastSync`）。
  - 新增只读路由 `POST /api/cetus/skill-library`（[skill-library-panel.ts](src/skill-library-panel.ts)）与 DSH Web 插件页「个人技能库健康状态」只读面板（[client/index.js](client/index.js)），提示 `cetus_skill_sync` 仅在 DSH 会话内可用；并经 `library/health` 定期上报脱敏心跳（旧 Gateway 不支持或离线时静默忽略）。
  - `cetus_skill_sync`（及配套 [SKILL.md](skills/cetus-skill-sync/SKILL.md)）新增 `retry`、`exclude`、`include`、`upload-conflict` 与 `preview(operation: "import", sourcePath)`：`sync` 返回 `outcome` 与逐 slug `items`（含 `quietRemainingMs`，未接管前报 `pending-takeover`）；`takeover` 支持 `include`/`exclude` 子集与树摘要锁定；`import` 兼容接管前后（接管前备份写入 `<platformSkillRoot>/import-backups/`）并拒绝软链目标与父子目录重叠；`replace`/`retire` 备份失败自动回滚并支持单文件/软链记录，覆盖不同版本时以 `holdTree` 锁定 `imported-different-version`；`resolve(merged)` / `resolve(gateway)` / `import` / 子集 `takeover` 在 `confirm` 复核本地指纹与远端冲突版本防漂移（`preview-stale`）；`resolve(gateway)` 先完成本地备份替换（含无 `rec.conflict` 时直接回落 `rec.base`）再拒绝远端冲突候选并回显 `landed` 与 `candidate`；`resolve(local)` 缺候选时返回 `canUpload: true` 引导 `upload-conflict`（固定省略 `baseReleaseId` 以免自动发布，离线/排除拦截并续传同树在途上传）；`diff` 对无基线冲突补齐 `mode: "pairwise"` 两两对比（不可读标 `localUnreadable: true`）。已重建 `lib/`；真实 DSH 宿主与双机实联待验收。

- CET-066 在 `/mobile/bot-v1`（复用 `dispatch/inspect` 租约与 `x-cetus-dispatch-watch: dispatch/watch-v1` 协商头，零 Gateway 租约变更）新增受限只读 `dispatch/watch` / `dispatch/unwatch` 与零正文 `dispatch/changed` 提示推送：复用既有 `ctx.on("session/event")`（`step/start`、`assistant/message`、`turn/end`，严格要求 `session.header.id === sessionId` 并过滤恢复种子/`forked`/子代理）与 `PendingManager.onSessionPendingChange`（`needs_user` / `pending_resolved`，后者仅在真实终结或存在剩余挂起时触发并经 `try/catch` 隔离）；`dispatch/inspect` 的可选 `pendingInteraction` 仅对协商 `dispatch/watch-v1` 的客户端输出，避免破坏旧节点严格解码，`socket.send` 异常返回 `false` 自动清理观察者。新增回归测试 `packages/dsh-mobile-bridge/test/dispatch-watch.test.mjs`。已重建 `lib/`；待重启 DSH 与真机验收。

- 修复 `dispatch/inspect`（`verifyChoiceMatchesHeader` / `headerToChoice`）与 `catalogRevision` 对含 `/` 自定义/聚合模型 ID（如 `magpie-responses` + `codex/gpt-6.3-astra`）沿用 `idToken` 导致 `actual` 为空、`reasonCode: "header_without_attempt"` 与 `verification: "unknown"` 的缺陷，统一改用 `modelIdToken` 并补充回归测试；重建 `lib/` 后需重启 DSH 生效。

- Bot DSH 租约不再因无关的策略修订被整段拒绝。授权代次、所有者和节点指纹仍必须一致；拒绝时记录不含密钥的原因。

- 修复 CET-062 新建会话草稿 `skill/list` 缺失文件系统技能与共享模式误拦：`CommandCatalogService.listSkills` 在草稿模式参照宿主 `SessionSkillCatalog` 通过 `agentPresets.acquireScope(preset)` 借用默认或指定预设作用域（并在 `finally` 释放租约），使随预设挂载的 `dsh-skill-filesystem` 技能（如 `~/.dsh/skills`）在创建会话前即可发现；`skillListRequest` 支持可选 `preset`（与 `sessionId` 互斥，校验边界），共享模式对 `{ draft: true }` 豁免 `sessionId` 会话栅栏。已重建 `lib/`；真实 DSH 宿主与 Android 真机待验收。

- CET-055 在插件配置页增加派发前模型核对与强制新版派发两个独立开关。`dispatchConfigEnabled` 默认开启，`dispatchConfigMandatory` 默认关闭，保留已有授权与平台强制策略。升级响应在宣告 `dispatch/config-v1` 时附带路由提示，供节点申请匹配的租约。保存后重启 DSH 生效。
- 经 `x-cetus-dispatch-config` 协商并核验配对 `bot-dsh-config-lease`（完整 offer digest、路由匹配与强制策略防绕过）；新增 `dispatch-config.sqlite`（`synchronous=FULL`）与 `dispatch/{catalog,open,send,inspect}` 实现非激活只读预览、局部 `agent.model.select` 改选（不改全局默认/他会话）、单次 `prompt(mode: "queue")`、连续 `request/header → step/start → assistant/attempt|message` 证据校验与 `deliverables/presented` 精确坐标；`dispatch/inspect` 透传 `turnOutcome`（`completed`/`failed`/`cancelled`/`interrupted`/`unknown`）区分轮次终态与参数核实。第三轮在 `PersonalHost.observe()` 与 `Bridge` 接入按 `personalConfigOwnerKey` 严格隔离的 `lookupPersonalIntent` 只读兜底（保留旧 `personal_intents` 兼容），使个人队列以 `sendRequestId` 核实配置派发的真实完成/失败/取消事件。第四轮修复 `eventSelectionMarker()` 将未改配的同值 `request/header` 误计为漂移的问题，继续对真实变更、`A → B → A`（含 `model/selection` 与外部 `request/header`）及畸形头保持失败关闭。真实宿主 `0.3.0-rc.4` 与双机 Tailnet 实联待阶段四验收。

- 细化协作与 Agent Team 切换错误处理及能力协商一致性（CET-14）：权限/独占/所有者不符与缺少 `session.create` 改返回 `permission/denied`（附 `details.reason`），握手未协商与运行中服务不可用分别标出 `not-negotiated` / `service-unavailable`；`host/info` 对协作能力改为「握手已协商 ∩ 当前仍可用」避免暴露不可调用开关；`session/team/update` 异常时安全透传稳定上游错误码、尝试回读 `isEnabled` 并区分「状态已变更但持久化失败」（`state-applied-with-error`）与宿主拒绝，写入脱敏诊断日志；非布尔回读返回 `invalid-readback`。真实 DSH 宿主联调待验收。

- 收紧 `session/timeline/summary`。未协商 `bot/v1/dsh-timeline-read`、scope digest、lease `policyRevision`、workspace owner 或可信 binding verifier 时均拒绝。Timeline capability 继续独立于 observe，旧客户端保持原只读降级。
- 生产 Bridge 装配现在直接复核当前 PlatformPlane 的有效 policy、Bot host grant、workspace owner 和可信时间。Bot、space、thread 由已认证 Timeline connection digest 绑定，测试 verifier 仍可覆盖生产判定。

- 修复 Bot DSH Timeline summary 的 binding 适配。`taskId` 和 `attemptId` 按协议从请求顶层读取，workspace binding 在可用的 `workspaceRegistry` 中按 session owner 复核，snapshot digest 改用归一化的公开 Timeline 投影。已在本机真实 Bot–Bridge–DSH 链路验证 summary 返回和 lease 到期断线。

- 新增[Bot 任务进度与 DSH Timeline 规范](../../docs/shared/timeline-progress.md)，核对当前 Timeline 字段、`coord-view` 边界、完成比例、ETA、权限和新鲜度，并规划独立只读摘要 capability。本文只记录规范方向，未宣称宿主 ETA、Timeline revision 或 watch 已接入。

- 补充 [Bot–Bridge–DSH 接入规范](../../docs/shared/bot-bridge-extension.md)，明确 `/mobile/v3`、`/mobile/bot-v1`、`/mobile/bot-v2` 的职责边界、方法白名单、授权复核和未知结果语义。

- 新增[工作台会话协作](../../docs/shared/protocol.md#工作台会话协作)可选接口，独占实例所有者可读写时间线与 Agent Team，向名册内可接续子代理发送文本。按方法协商并复核主会话及父链归属，区分讨论保存、通知结果和任务状态。真实宿主与 Android 联调待验收。

- 普通 Bot 直连协商后按原请求查验排队、运行和本轮结束。缺少稳定快照时保留原回执。

- 修复 DSH 将模型目录移至 `modelController.catalog()` 后手机无法选择模型和推理强度的问题，保留旧宿主兼容性。

- 控制请求独立复用连接，快速恢复轮询并合并手机唤醒。增加[持久控制流与诊断](../../docs/bridge/development.md#控制连接恢复)，网络失败时回退到 HTTPS。技能同步合并新目录查询并减少失联复扫。

- 个人消息已领取但尚未记录时保留原请求并等待，识别归还与 `max-tokens` 终态。按授权会话历史核对原生图片引用。Web 队列读取超时后清除旧视图并继续轮询。

- 同步宿主与历史域检查，修正原生 JSONL 共存时的服务名校验，并核对实际导出的后端类。真实 SDK 探针改用原生工具注册表。
- 个人工作区复查物理目录、嵌套路径、活动会话与后台作业。缺少会话工作目录时拒绝相对交付物路径，避免读取进程所在目录的同名文件。

- 适配 DSH `0.3.0-rc.4` 的 Web 入口认证事件。按实际预设核对审批策略，并保留两次观察之间的异常结束证据，防止电脑后来正常完成的回合覆盖先前的停止。

- 普通 Bot 通道新增个人授权，按独占所有者、节点、主机、授权代次与指定 Bot 核验。启用后禁用旧通道直接写入，保留 DSH 本人审批。支持发现已登记的默认工作区、在配置根下注册或创建项目、从本地提交新建分支及 Worktree、创建独立会话与停止当前回合。
- 个人队列投递前核验原生队列、待办和工作目录冲突，创建与发送先登记请求。只有原请求的输入、回合结束和持久化均核实后才返回完成凭据。

- 直接加载 Bridge 时从宿主 `profileContext.installAnchor` 核对 CLI 清单，配置项不能覆盖实际版本。移除会改写整个宿主 `fs.realpathSync` 的旧补丁，保留各路径边界的原生解析。
- 活跃会话必须收到 `sessions.flush()` 明确返回 `true` 才能继续确认，缺少监听器或无返回值时保留未决命令，禁止重复投递。

- 将宿主目标锁定为 DSH `0.3.0-rc.4`，Node.js 要求 `^24.22.3 || >=26.13.1`。原历史域 provider 仅在宿主和 JSONL 后端均满足精确版本及原有归属检查时签发身份。旧宿主需保留原插件，受管任务生产写入、条件停止和附件输入继续关闭。

- 提交前核对重复请求，持久校验宿主事件前缀。隔离进程占用增加挂起认领与边界失守冻结。

- 记录首次观察身份，核实原回合入队、取出、录入及终态。撤权复核队列和冷恢复读写句柄，拒绝含混归属。

- 隔离测试可在资源申请时登记进程树，独立复核代次、观察挑战和后代状态。旧快照、未知状态及超时保留占用。未接入生产监督器。

- Bot 独立通道支持可选的绑定拒绝握手和签名校验。仅隔离测试装配启用，旧通道不发布创建前决定。

- 撤权时保留含额外内容块、重复记录或队列位置不符的输入，避免误删。新增内部只读文件记录核对，未开放附件输入或执行能力。

- 历史任务撤权也保护本人接续回合，新增可恢复的停止诊断、执行隔离检查、创建前绑定决策与附件关联存储。生产执行及附件输入继续关闭。

- 生产写配置降为发现。隔离适配器核对目录别名、占用与原运行终止证据，停止未送达时保留占用。新增独立附件暂存与关联回执，未开放生产输入。[互斥规则](../../docs/bridge/development.md#主机资源互斥)

- 增加本人本机核实、持久封存和可选单步登录代理。回退将本次创建的资源移入同卷隔离区，保留外部修改。生产执行仍关闭。[初始化协议](../../docs/shared/protocol.md#环境初始化)

- 修复 P8 初始化回执：`continue|cancel|stop` 必须显式给出，缺失不再当作 `continue`；树摘要纳入 inode、ctime 与内容 sha256，等长同 mtime 改写或文件/目录替换判 `external-change` 并保留待核实。[环境初始化](../../docs/bridge/development.md#环境初始化)

- 修复 P8 初始化回执跨进程锁：每 run 代次文件（`<runId>.lock`、`<runId>.lock.<n>`）以 O_EXCL/link 创建选出唯一所有者，不再重命名或删除失效锁；真实子进程验证互斥、SIGKILL 接管、PID 复用 fail-closed 与迟到释放。新增 `SetupOccupancy` 的 P5 `TaskResourceClaims` 适配器（同一账本、中断收养、`peek` 与 `acquire` 同源）及 Mac/Windows 差异回归（卷身份逐步复核、克隆 lockfile 完整性、`unbounded` 摘要）；生产仍只预览。
- 新增能力 `pending/interaction-key`：审批与提问帧及待办项携带每次出现唯一的 `interactionKey`，`interaction/closed` 可带 `sessionId`。`/mobile/bot-v2` 增加只读 `task/pending`，写开关关闭时也可用，仅对已绑定本任务的会话返回零正文提示（不含选项、命令或 diff），绑定无法核实时拒绝。

- 新增默认关闭的 `platformTaskExportsEnabled`。开启后 `/mobile/bot-v2` 提供只读任务交付物导出 `task/export/list` / `task/export/chunk`，按会话声明判定资格，只返回文件名，分片固定源版本并在末片附带整文件 SHA-256。旧 Gateway 以 HTTP 400 拒绝登记时一并去掉全部可选只读方法后重试。

- `task/pending` 与 `task/export/*` 改用只读绑定检查，最后一次绑定或提交到期后 30 天内可读，不再在路由到期约 5 分钟后被拒。目标已不存在时返回 `dsh/target-changed`，撤权仍为 `permission/denied`。导出按 realpath 校验工作区包含关系，拒绝敏感目录，导出时已不合格返回 `file/not-found`，并缓存末片摘要。
- 新增主机资源占用模块，`CordisTaskHost` 可选 `resourceClaims` 在提交前取得整组独占资源，明确拒绝时不调用 `prompt`，返回绑定原命令的[未执行证明](../../docs/shared/protocol.md#主机资源拒绝回执p5)。崩溃后保留占用并对账，须证明原运行已停止或从未启动才可释放。申请要求工作树干净，释放时保留未提交改动。默认不配置，生产接线未开启。

- 新增默认关闭的 `platformEnvironmentSetupPreview`：从环境映射的 `setup` 段只读预览 P8 初始化计划，核对签名、配方重推导、根身份、目标目录、工具与解释器摘要和工作区注册，零写入、不启动进程。执行器、本机回执、恢复、回退和受限工具箱仅在测试中以假工具注入，本构建不执行初始化。[环境初始化](../../docs/bridge/development.md#环境初始化)

- 修复 POSIX 上 DSH 首次发布压缩会话日志后进程中断导致整个物理目录不可用的问题。仅对[已核实的同目录双链接](../../docs/bridge/development.md#会话首次写入中断)按单份日志计数，保留原文件和其他别名检查。

- 新增按方案一实现的 Bridge 内置受管任务宿主适配器 [CordisTaskHost](src/task-cordis-host.ts) 及默认关闭的配置开关 `platformTaskDiscoveryEnabled` / `platformTaskWritesEnabled`（DSH 源码零改动，直接基于现用 `0.2.2-rc.4` 公开 Cordis API 实现真实持久化、U1/P0-05 原生崩溃收尾与按根隔离、U2 35 秒单调执行租约止损、逐根撤权与 1 秒重试、目录发现与原生会话续接，保持与 `/mobile/bot-v1` 互斥并开放单人全量原生能力）。

- 隔离宿主校验撤权和提交的实际写入结果，独立保存提交坐标摘要。只读查证保留已核实的回合进度，旧记录缺少摘要时阻断。

- 新增隔离宿主提交接口。临时库内的绑定和消息受理与撤权使用同一写事务边界，支持按原请求只读核对。未登记受管写入端点。

- 增加仅供注入目录的 v2 发现入口和隔离测试。默认不登记任务端点，未接入宿主执行。

- 环境探测识别主版本通配分支，核对多处版本证据，丢弃检测期间版本文件发生变化的样本。
- 新增默认关闭的 `platformEnvironmentFile` 映射，按本机签名计划只读核实卷、工作区、仓库、解释器与工具，回报脱敏观测。

- 个人技能库扫描按同一规则识别凭据引用与示例文件名。

- 个人技能库按 1024 个字符的技能描述上限扫描。

- 个人技能库模式放宽包规则：可纳管顶层 `README.md` 与 `agents/`、`assets/` 目录，内容里的本机路径只在状态中提示 `local-path`；`.gitignore`、`*.pyc`、`__pycache__/`、`.pytest_cache/` 留在本机不上传，落地新版本时原样保留。凭据规则不变。

- 新增默认关闭的个人技能库模式 `platformSkillLibrary`（`enabled`、绝对路径 `userRoot`、可选 `missingThreshold`）。开启后不注册受管提供者、忽略 `platformSkillEditEnabled`，只读扫描用户根的一级技能目录并按 `ok`、`link`、`sensitive`、`path`、`too-large`、`manifest`、`unreadable` 分类。经同步工具 `cetus_skill_sync` 审批接管后，先把真实根整树备份到私有目录并复核摘要，再导入合格技能；验签后的版本原子落地到用户根，有本地修改时不覆盖并标为冲突；本地修改与新目录以生成的 `manifest.yaml` 和 `p.<时间>.<摘要>` 版本上传；单个目录被删标为删除待确认，批量缺失、根不可达或被替换、私有状态丢失时全部暂停；Gateway 不可达只推迟，计划 403 停止同步，只有验签通过的移除才删除目录。库模式下主机技能通道不因 `botHostGrants` 关闭，请求带 `x-cetus-skill-library` 头，`library/*` 只在 Gateway 回显该头时可用。写操作先预览再由 DSH 审批卡确认，预览令牌由 Bridge 本地签发且只能用一次。冲突时选择保留 Gateway 版，会同时在 Gateway 拒绝本机的冲突候选，该候选仍可读取。挑战阶段就被旧 Gateway 按未知路径拒绝时，同样显示「Gateway 不支持」。附带技能 [cetus-skill-sync](skills/cetus-skill-sync/SKILL.md)，`/admin/debug` 在库模式下增加脱敏的 `managedSkillLibrary`。

- 共享消费端随 protocol 更新：受控根换成空目录或状态丢失后补装一次当前版本；Gateway 拒绝计划时立即停止提供受管技能；由 P1-G 之前版本写入的状态首次加载时重核一次，原地升级的 P1-E 实例借此补完此前跳过的移除。E01 安装版演练发现，DSH 用户根中的同名条目会遮蔽受管条目。[受管技能同步](../../docs/bridge/development.md#受管技能同步)

- 新增默认关闭的 `platformSkillEditEnabled`。开启后只在受控根的 `workspace/` 维护可编辑副本，监听合并保存，启动与周期扫描补漏，把修改以主机身份上传为候选，响应丢失按原操作对账。回装的版本、安装和回报不会再次上传，受控根缺失或被替换时暂停。受管技能支持回退、移除后立即注销、写入墓碑并在空闲时清理旧版本目录。Bridge 不再创建缺失的 `platformSkillRoot`。[受管技能同步](../../docs/bridge/development.md#受管技能同步)

- 新增默认关闭的[受管技能同步](../../docs/bridge/development.md#受管技能同步)。独占实例通过 `host-control` 证明拉取定向计划，在独立目录安装并通过 DSH 动态提供者重新发现。忙闲未知或缺少宿主能力时延后，失权后拒绝新的受管读取。保留原有本机技能入口。下载、验签、断点、恢复与精确回报使用与 Bot Runtime 共享的消费端，重启后只补报已完成的安装。

- 补充[多端调度隔离探针](../../tools/bridge-probe/README.md#多端调度基线)及旧通道回归。验证宿主 Skill 目录、工具守卫、消息受理与重复请求，固定 v1 对额外任务字段、受管方法和审批方法的拒绝行为。未启用受管任务通道。

- Phase 3 新增 Bot 代理准入路径 `/mobile/bot-v1`，复用现有 TLS/SPKI 端点，使用独立的连接预算。握手为 `platform/bot-offer → bot-challenge → bot-hello → bot-accepted`，校验 Gateway 签名的 `bot-dsh-lease`、持久化 `exclusive` 策略与 owner、`botHostGrant` 代次以及双向 Ed25519 证明。策略变化、代次推进、模式切换、策略过期或租约到期时断开连接。方法硬白名单只开放只读观测与 `session/create|send|stop`，审批、提问、权限、文件、Diff、开发预览和手机控制均不开放。新增可选配置 `botDshTailnetHost`，登记时附带 `botDshEndpoint`，遇到旧 Gateway 时去掉该字段重新登记。`/mobile/v3` 与固定 owner 探针保持不变。[Bot 调度协议](../../docs/shared/protocol.md#bot-dsh-调度协议)

- 固定所有者的 SQLite 写事务允许短暂等待本机读取锁，避免正常并发读取使水位提交立即失败。双库原子提交和水位校验继续生效。[固定所有者验证](../../docs/bridge/development.md#构建与检查)
- 清理 `/mobile/v3` 请求派发中遗留的独立模式分支和固定角色判断。平台主体、连接授权、能力和发布前复核继续由当前托管路径执行。同步配置页和本机 JSON 诊断说明。
- 修复在 DSH `0.2.1-rc.2`（Cordis 4.0.5）上 `dsh web` 启动失败的问题：Cordis 4.0.x 的服务实现记录直接暴露 `fiber`，4.1.x 暴露 `ctx.fiber`，`mobile-platform-provider` 现同时接受两种形态，仍要求归属为本插件挂载的 JSONL 子 fiber，失配继续 fail-closed。旧宿主 `list()` 不返回 `location` 时按后端 `locate()` 补齐绝对产物路径，使历史目录 catalog 可在同一根上核对；无法解析的行保持未匹配并阻断。
- 平台信任改用 root 签名的统一 keyset（`trust-state` schema 2）：首次接触为配置的 `platformId` 固定 root，之后按 root 签名应用新文档，不再要求本地旧文档未过期，离线超过文档有效期后联网自动恢复；只有 root 签名改写既有 kid 或 root 链分叉才停止授权，外部签名、旧版本与损坏响应只拒绝并重试。租约验证遵循 leaf 钥窗口与显式撤销，遇到未知 kid 时限流重拉文档。旧 schema 1 信任文件自动丢弃并重新引导，保留可信时间高水位，无需重新配对。需要配套 Gateway schema 15。[平台协议](../../docs/shared/platform.md#签名信任与密钥轮换)
- 新增可选宿主机本地开发服务预览能力 `dev-preview/v1`（`dev-preview/ports`、`dev-preview/open`、`dev-preview/renew`、`dev-preview/close`），仅限独占模式连接公布：在现有 Tailnet SPKI-pinned HTTPS/WSS 端点下通过 `/mobile/v3/dev-preview/<previewId>/*` 与 `X-Cetus-Preview-Token` 常量时间鉴权受控代理宿主机 loopback（`127.0.0.1`/`::1`）HTTP 与 WebSocket HMR 流量；实施不可绕过的硬端口禁止列表（`< 1024`、Bridge TLS/admin、DSH `webServer`、Gateway 及数据库/基础设施端口）、显式允许端口范围、请求/响应体积与并发/超时预算、跨端口/外域重定向拦截，以及连接代次复核与断连/撤销即时销毁。[开发预览协议](../../docs/shared/protocol.md#520-宿主机本地开发服务预览可选-dev-previewv1)
- 新增可选工作区只读审查能力 `workspace/git-diff`（`workspace/git-diff/summary`、`workspace/git-diff/patch`）与 `workspace/tree`（`workspace/tree`、`workspace/file/read`），仅限独占模式连接公布（不加入共享模式白名单）：通过无 shell 拼接的 `execFile("git", [...])` 读取工作区累计已暂存/未暂存/未跟踪差异，并支持按目录分页惰性列举工作区文件树与受限文本读取；严格限定在会话 `cwd` 内，经逐段 `lstat`、`realpath` containment 与 `O_NOFOLLOW`/`fstat` 防符号链接逃逸，过滤 `.git` 并显式拒绝二进制与超限（256 KiB）文件。[工作区审查协议](../../docs/shared/protocol.md#519-工作区累计-git-diff-与只读文件树)
- 推送上报器 `BridgePushReporter` 与 `PlatformPlane` 升级支持 `X-Platform-Push-Version: 2` 多 provider 发现（无 FCM 时可直接使用 Gateway Webhook 通道），同步核验账号级候选的策略、会话 ACL 与手机在线状态（`accountAuthorizations`），并在待处理关闭或权限变更时触发复查与撤销。
- 移除已废弃的 `mobile/v2` 独立认证、本机配对/管理网页及证书签发逻辑（`auth.ts`、`account-authority.ts`、`admin-html.ts`、`admin-shared.ts`、`web-pages.ts`）；Tailnet WebSocket 仅接受 `/mobile/v3`，loopback 管理服务保留带 `admin.token` 鉴权的 JSON 诊断接口（`/admin/health`、`/admin/info`、`/admin/debug`）与旧 `bridge-state.json` 读取兼容性；业务服务端部分定时器增加 `.unref()` 避免测试/退出阻塞。
- 拆分 `bridge.ts`（抽出 `bridge-rpc-helpers.ts`、`bridge-rpc-extensions.ts`）与 `sessions.ts`（抽出 `sessions-organization.ts`、`sessions-budget.ts`），保持既有导出与协议行为不变。
- 可选 `nas/read/v1` 将本机配置的 NAS 只读共享暴露给符合账号授权和当前实例准入的 App。宿主上报根目录可读性，按请求复核平台权限并读受限文件分片。 [配置与兼容范围](../../docs/bridge/development.md#nas-共享只读挂载)

- 修复物理域身份包含 `st_dev` 导致 macOS 重启或挂载变化后固定 owner 记录与目录清单失配、平台面启动失败且 `/mobile/v3` 返回 503 的问题。域身份改用 inode + 创建时间；旧记录在挂载号区间内核对同一 inode/创建时间后沿用原固定域 ID，避免网关已签策略失效，无法核对的记录仍 fail-closed。

- `/compact` 使用独立的执行时限，允许生成长会话摘要。
- 固定所有者实例按宿主服务协商输入引用候选。独占实例及已有的独立 operator 绑定可通过原生工作区变更事件读取回合文件差异，受工作区和响应大小限制。

- 新增可协商的实时审批和提问提醒。只发送能识别为新产生、仍可处理且当前可见的事项。
- 新增可选平台独立推送。宿主按最新会话权限和手机业务连接状态提供短期收件证据，结算待处理项时撤销投递。

- 修复交付列表从第 0 条事件读取的问题。扫描从宿主观测到的末尾开始，按最新声明去重，并标记尚未扫描完的范围。原始坐标仍可用于读取历史声明。

- 托管会话恢复模型和思考强度查询与更新、命令执行及技能目录。共享会话由 owner 修改模型或执行目录命令，并按原 `operationId` 持久核对结果。模型更新返回宿主投影确认值。附件上传沿用 `attachment` 能力，分片和提交继续核对原连接授权。

- 平台历史目录扫描放行 DSH `0.2.2`（POSIX）在会话目录旁保留的普通 `session.lock` 租约文件，不参与日志计数与指纹；只有该文件而无日志仍按 `no-artifact` 拦截，别名/链接按 `aliased-artifact` 拦截。修复该文件导致 `domain-catalog/blocked/unsupported-artifact` 与 `provider-missing`、`/mobile/v3` 503。

- `mobile-platform-provider` 共存模式下若原 `session-persistence-jsonl` 在运行中被卸载（如同一 patch 并发停用），provider 监听 `sessionPersistence` 服务移除事件并自动挂载同包 JSONL 后端接管，避免 `sessionPersistence` 空洞导致 `workspace`、`session-controller`、`mobile-bridge` 卡在 `pending`。新增真实 Cordis 运行时的热卸载接管回归，并修正 macOS `/var`→`/private/var` 路径断言。

- 新增部署工具 `tools/bridge-platform-preflight.mjs`（origin/issuer、runtimeRoot、历史目录扫描、旧平台认领体检）与 `tools/bridge-v3-deploy.mjs`（v2/陈旧拷贝守卫 + 构建 + 冷启动 + `/admin/debug` 验收）。

- （历史版本记录）移除 Bridge 扫码配对页、配对码签发（包括启动时签发）及 `/mobile/v2/pair/claim`。当时的迁移描述曾写独立 `/mobile/v2` 保留已有有效绑定。当前 Bridge 已移除该业务路径，只接受 `/mobile/v3`，新旧端兼容边界以[统一接入规范](../../docs/shared/bot-bridge-extension.md)和[兼容规则](../../docs/shared/compatibility.md)为准。

- 平台控制支持公网 HTTPS origin，业务 binding 继续校验 Tailnet endpoint；保留主机身份并重启可上报新的 Tailnet 地址。

- `platformOrigin` 接受单一公网 HTTPS 域名。电脑换 Tailscale 地址后，保留 `dataDir`、省略 `host` 并重启 DSH，可沿用实例身份上报新业务地址。

- 平台 JSONL provider 产物适配改为动态：不再硬钉 `0.2.2-rc.1` 的 dsh/后端版本与 cordis、后端入口 sha256，改为兼容家族（dsh `0.2.x` 且 `patch>=1`，即 `engines.dsh` 的 `>=0.2.1-rc.2 <0.3.0`；Cordis 4.x 主线）加装载时计算后端摘要与结构校验（`Context` instanceof、`reflect._getImpl`、父子 fiber 归属、物理域 inode、boot fence、写者登记），`ProviderIdentity` 记录实际安装版本/摘要。已升级宿主（如 `0.2.2-rc.4`）可绑定 provider，跨界版本仍 fail-closed。见[原历史域 provider](../../docs/bridge/development.md#原历史域-provider)。

- 平台控制启动在中心不可用后重试经主机钥授权的注册。中心用注册记录 Bridge、DSH 版本及系统信息，用后续认证联系更新主机新鲜度。兼容声明与实际运行组合分别核验。

- 阶段 D 在隔离环境实现共享会话 ACL、私有创建和 fork、在线回执 CAS、首次归属与显式模式转换。按当前账号和会话授权筛选列表、历史、待处理项和文件，并在异步返回与副作用提交前复查。撤销精确到账号与会话。原操作结果缺少可靠宿主证据时保持 unknown。生产共享和双向转换仍依赖 A05 的原根全写者证据。见[共享会话契约](../../docs/shared/platform.md#共享会话与原操作)。

- 增加默认关闭的同包 JSONL provider 身份核对、原历史 catalog 与本地观察水位，并在 `platformProviderEnabled=true` 时按 `platformHistoryRoot` 装配生产身份（`hostId`、canonical 根、物理域、已加载产物与启动代次；默认关闭，替换测试注入路径）。新增首次固定 owner 实例级独享：原根 marker 与相邻 anchor 双证据认领、authority 代次 floor、固定域 authority 门（provider 身份、认领、fresh checkpoint、当前策略与游标同时成立才提交模式、解析业务绑定或允许准入）、transport 启动后补报 `/mobile/v3` endpoint、poll checkpoint 与手机绑定严格校验。协作写者可撤销登记并排空，原根的跨进程写者仍阻断生产模式。加固 authority 在异常退出、目录 flush 失败、未来 schema 与备份恢复时的判定。见[原历史域 provider](../../docs/bridge/development.md#原历史域-provider)。

- 按阶段 C 独立复核完成 bridge 侧 C-01/C-02/C-03/C-04/C-05 整改：v3 已接受连接改为逐请求重验完整授权（binding/吊销、证书截止、租约与登录绝对期限、当前策略），握手线协议双向严格 canonical 并在 hello 时重新解析当前 binding；`applied` ACK 前先以一次本机 authority 提交（fsync）持久化完整 mode/owner/策略，ACK 丢失按原 `operationId` 对账；关停顺序统一为 stop admission → drain → flush/close；验签成功后先持久化每钥签名寿命高水位，keyset 轮换只接受连续版本；无已验证宿主 provider 时生产模式提交与 v3 业务保持关闭。见[公网平台契约](../../docs/shared/platform.md)。

- 增加平台信任、本机控制状态、按原操作查询和 `mobile/v3` 独享准入的隔离实现。生产初始模式提交和业务准入等待实际宿主持久能力。见[公网平台契约](../../docs/shared/platform.md)。

- 本机管理 API 支持查询实例 owner 状态和确认 `hostId` 后初始化 owner。本机授权库 schema 3 保留绑定中的账号和策略版本。独立 `mobile/v2` hello 必须接受 `account/context/v1`，`hello_ok` 下发只读账号上下文。断连会中止该连接上尚未登记完成的会话跟随。
- Bridge 的业务入口仅监听具体的本机 Tailscale IP。找不到该地址或配置为 LAN、公共或通配地址时启动失败。
- 删除 Gateway uplink、绑定授权同步、relay 虚拟连接、业务诊断与配置，以及自定义 E2EE 和 Gateway 租约分支；保留 pinned TLS、Ed25519 证明、本地绑定 epoch/吊销与设备权限控制。
- 早期 v1 原位清空授权的行为已停止。当前 schema 3 拒绝 v1/v2，不改写旧文件，也不把旧设备、绑定或配对导入新账号。
- Tailnet 连接仍限制为最多 8 条已认证连接及 8 条待认证握手；满额仅允许有界验证后的同绑定重连替换，保留异步验签/断连/吊销竞态与帧预算回归。未执行真实 Mac/Android/Tailscale 网络验收。

- `skill/list` 在新建草稿时可以不带 `sessionId`，改为 `draft: true` 和可选 `workspaceId`。只按工作区目录列出可手动调用的技能，此时还没有会话，不判断同名命令冲突。已有会话的调用方式不变。

- `session/settings/update` 的 permission-only 补丁允许运行中执行，沿用 DSH 官方 `/permission` 命令修改实时沙箱/审批策略并读回。模型、Agent 预设及混合补丁仍要求空闲；operator、会话归属、能力、选项校验保持有效，需新版 App 开放入口。

## 0.2.0 · 2026-11-05

本节归档此前累计源码变更及第三阶段功能；宿主实际加载、Host 扩展安装与设备链路验收分别核对。

- 新增八个可选 `schedule/*` RPC，适配原宿主 schedule 服务的目录/详情、投递历史、完整规则编辑、暂停/恢复、立即运行及删除；写操作要求 operator 和完整记录/状态 CAS，历史及 accepted 仅证明 durable inbox 接收。运行复用原计划与会话，unknown 不重投，不用新 Session 或第二个 scheduler 模拟。
- 真正暂停/恢复、立即运行及 CAS 删除要求[仓库 Host 扩展 v1](../../tools/host-extensions/schedule-v1/README.md)，仅锁定 DSH `0.2.1-rc.2` 版本/源哈希，目前只应用受控副本、运行中宿主未安装。旧宿主按实际方法保留读/历史/active 计划的完整记录 CAS 编辑，不广告无原子 CAS 的旧删除；缺能力不影响旧聊天。
- 新增可选 `plugin/interactions/v1` 与 `ctx.provide("mobileInteractions", service)`，供可信 provider 随自身 Cordis 生命周期注册会话卡片和 handler；与只读工具 metadata 分离，闭合表单及效果，不执行 URL、命令或下发 JavaScript。租约按连接/设备/会话绑定，有效 60 秒且单次消费，handler 最多等待 3 秒；取消、断连或卸载退役结果，unknown 无效果且不自动重试，无法回滚 provider 已产生的副作用。

- 支持新版 App 发起的单任务暂停代次，以原 owner/连接、递增事件序号及 status 对账收敛；暂停期间清除旧内容、图片变换和未投递通知，阻止旧响应/旧 callId/异步图片读取跨代释放，不因结算唤醒模型。仅消费可信一次性续接凭据后恢复通知并要求新观察，无新增模型暂停/恢复工具；真实宿主与设备链路待验收。

- 修复 E2EE 历史页按明文字节预算、加密后超限而断连的问题：快照与历史预留认证标签、base64url 和 `seal` 外壳开销；传输在加密前检查大小、连接状态与背压，避免未发送帧消耗计数器，让真实超限错误可被解密，不再误报 `protocol/bad-frame`。
- 修复超限历史页保留最旧前缀导致继续向前翻页永久漏记录的问题；改为保留紧邻 `beforeSeq` 的最新连续后缀，并通过 `hasMore` 继续补齐更旧记录。增加真实鉴权/加密的大小边界、可解密错误、明文兼容及连续分页回归。

- 新增可选 `e2ee/v1`。双方都在 challenge/hello 中声明时，hello 之后的业务帧使用临时 X25519 与 ChaCha20-Poly1305 封装；任一方缺失保持明文，握手失败关闭连接而不降级。Gateway 仍转发外层帧。没有会话中重协商，也不把外层路由元数据称为不可见。
- 新增可选 `session/attachment`，由宿主证明会话日志引用后按持久 SHA-256 图片 ID 返回有界 base64 窗口；拒绝上传句柄与路径。限制整图字节、像素、单边尺寸、并发与出站帧，并按连接/绑定/代次/会话隔离短时缓存；每个窗口复核授权，断连与停止清理、迟到结果不发布。缺宿主方法不声明能力，旧客户端继续兼容；未安装部署或替代实际设备验收。

- 会话列表、搜索、分页和工作区计数统一隐藏宿主明确标记 `blank: true` 的历史空白会话；状态未知或无标题的非空会话仍保留，不扫描全量冷日志补判，也不删除/归档数据。
- 创建后的空会话仍可使用返回 ID 直接订阅；已订阅的首个 `turn/start` 失效列表缓存，使开始对话的会话恢复可见。分页标题恢复不改变可见性与总数。

- 新增可选 `file/resource`，从 present 坐标定位 HTML/Markdown 根文件，仅读取同目录和子目录的指定脚本/样式/图片；拒绝目录逃逸、编码绕过和符号链接越界，分片固定源文件与资源版本。
- 新增可选 `file/preview`，适配宿主 `officeToPdf.convert`，返回 PDF 元数据和有界字节窗口；转换缓存按连接、绑定、源版本及引擎代次隔离，支持取消、断连清理、TTL、并发和内存预算，缺转换服务不广告能力。
- 新接口在源文件读授权、转换发布和各窗口返回前复核绑定、operator、证书、epoch 与租约；不对手机开放任意路径接口。旧 `file` 方法语义保持兼容，新增协议和 bridge 编译产物同步重建。

- 新增可选 `notification/subscribe` / `notification/unsubscribe` 及 `notification/event`，观察宿主实时主会话 `turn/end`；排除子代理、恢复种子和合成修复/分叉结束，不扫描会话历史、不激活 Agent。
- 以进程内有界事件环和独立 `hostBootId + seq` 游标支持重连静默对账，首次订阅、重启及游标失效返回 reset；仅向显式订阅且协商能力的有效连接发送新帧，旧客户端保持原有聊天、审批和提问行为。
- 回合结果区分成功、失败、错误、取消、中断和未知；回合结束不表示自动继续目标完成，用户停止单独表达。LAN 与 Gateway 中继复用相同鉴权和通知语义，实际安装宿主及手机通知实达另行验收。

- 新增独立能力 `session/goal/get` 与 `session/goal/update`，对接宿主本地 `goals` 服务的读取、编辑、暂停、恢复和清除；根据实际服务方法公布能力，无能力时维持旧客户端兼容。
- 目标写入要求 operator 绑定及目标 ID/revision，完整参数校验在调用前完成；冲突、预算/阶段拒绝、目标不存在与服务不可用分别返回非自动重试错误。清除保留历史并返回下一 revision 的 tombstone，不调用停止或发送。

### 0.2.0 发布时的能力基线

- Cordis bundle 安装、DSH Web 配置与同源扫码/设备管理页，插件释放时清理连接与计时器。
- LAN TLS、设备证书、一次性配对、挑战认证、绑定吊销和本机管理接口。
- 会话/工作区组织、按工作区分页、标题恢复、首屏快照预算与共享扫描缓存。
- 会话事件和流式消息、幂等发送、忙态队列更新、审批/提问仲裁、子代理及后台任务活动。
- 附件分片上传、宿主文件预览读取、会话配置及命令/技能目录。
- Gateway uplink、授权同步与复查、手机控制 v2 的来源/任务/续接和图片接线。
- 建立模块 README、开发文档及独立变更记录。

当前实现见[插件开发指南](../../docs/bridge/development.md)和[现状与验收](../../docs/shared/feature-matrix.md)。
