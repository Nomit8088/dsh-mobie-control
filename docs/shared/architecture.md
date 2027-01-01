# 当前系统架构

## 个人接入的独立边界

[CET-078](feature-matrix.md#cet-078-个人直连)在开发树中增加两条自愿启用的路径。手机直接连接电脑内的 Bridge 或单独启动的 Bot Runtime。目标自己签发短期邀请、持有设备授权和写入回执。电脑走宿主原生控制器和 JSONL，独立 Bot 使用自己的节点目录。两者都不签发平台租约。正常托管入口、Gateway 和历史产品中的 `personalBot` 电脑派发保持原义。

App 在装配网络前只读识别安装包预设、原登录来源和活动身份。每次仅激活一个环境。切换时持久记录意图，停止旧连接和通知，再启用目标。共享的[协议及目标端实现](protocol.md#个人直连-v1)区分纯数据校验和 Node 专用的存储、监听。个人监听不转发 Web 界面、管理面或任意 HTTP 请求。首配只用局域网，已有系统 VPN 需另选接口并在原认证连接内取得签名端点。

[私聊快捷操作](../bot/architecture.md#私聊快捷操作)由 Bot Runtime 根据原题消息、操作记录和连接器权限生成。App 通过 `/bot/v1` 单独读取并提交动作坐标。查询结果回到原题，保存复用逐卡人工审批。此路径无需 Gateway 转发聊天内容，也不进入 Bridge 或个人电脑队列。

普通派发、个人队列和受管命令向节点提供各自的原请求证据。[协调账本](../../packages/bot-runtime/src/coord-ledger.ts)分开记录投递、运行、待办和新鲜度。App 按话题补读，Gateway 只传不透明提醒。详见[协议](protocol.md#原话题异步跟进)。

P6 在同一协调账本中追加独立事项图、依赖修订和资源认领。计划读取是只读投影。节点在提交前做环路、同源冲突、作用域和目标修订校验，同一资源串行，无法确认隔离时保持阻断。取消只冻结未发事项，重启清除进程级认领并保留未知结果与原请求查证入口。

[长期任务话题](../bot/architecture.md#任务话题)在同一账本中按目标关联。手机只合并当前有权查看的入口，跨话题读取沿用原事项和事件。工作台会话、队列和审批仍各自管理写权限。

受管任务将命令决定、会话运行状态、物理资源占用与附件关联分开存储。节点按原命令查证，Bridge 按原运行和工作区证据释放占用。独立适配器的合成能力不参与生产协商。参见[受管任务协议](protocol.md#受管任务协议)。

状态：当前维护。适用于当前 App、Bridge、Gateway 及共享协议。

App 通过 HTTPS 获取绑定和业务租约，再由 Tailscale 直连 Bridge。Bridge 单独通过[持久控制连接](platform.md#bridge-持久控制连接)或 HTTPS 长轮询读取策略、撤权和授权检查点。手机到达电脑但电脑需要恢复授权时，Bridge 返回带重试提示的 503。平台服务进程存活、电脑最近联系和手机业务就绪是三个独立的诊断信号。

## 升级中心与单节点执行

App 的 `platform_release_operations` 记录全站更新源，安装仍由 Android 处理。Bridge 提供版本与忙闲观测，Gateway 仅展示自身版本与信任状态。Bot Runtime 的目录发布和实例切换各有独立记录。

[Bridge 市场发行](../releases.md#bridge-原生市场发行)由工作区编译独立插件，发布者离线核对 Git 提交、压缩包和市场索引。DSH 插件管理器在本机确认后安装。Gateway 只比较版本和观测时间，不托管插件、不下发安装指令。

1. Gateway 保存清单与引用。[实例账本](../../packages/gateway/src/platform-upgrade-ledger-schema.ts)在 `platform_upgrade_agents` 维护代理绑定，`platform_upgrade_operations` 按产品和目标限制一个未结案操作，`platform_upgrade_events` 追加阶段与证据摘要。管理员确认后 Gateway 签发短期意图。
2. [宿主机代理](../../deploy/bot-runtime/upgrade-agent.mjs)主动经 HTTPS 拉取，独立核验在线意图和离线清单。代理在容器外保存信任、时间和操作进度，重启后先处理未决操作，禁止重放切换。Gateway 不主动连接宿主机。
3. [节点排空](../bot/architecture.md#排空与隔离启动)后由代理停掉旧容器，核验恢复点，从私有仓库拉取固定镜像，仅覆盖 Compose 的 `bot-runtime.image` 并重建单写者。隔离首启通过后才接流。Gateway 对照代理回报与节点独立注册和观测，证据不一致时保留目标锁，等待[人工核查](../gateway/operations.md#unknown-人工核查与结案)。

## 受管任务链路

节点逐条核对同一所有者的上下文，按任务验证命令顺序摘要、索引与日志。本人可单独读取节点记录或核对当前命令的宿主状态。手机锁表不自动驱逐任何既有记录。锁表写入先标记进行中，再回读数据和摘要，失败时停止派发。展示缓存不作为解锁凭据。

Android 经 Gateway HTTPS 管理本人身份、设备和逐机授权。任务原文和操作经 `/bot/v1` 到 Bot 节点，节点核实消息、记录命令，凭独立短租约经 Tailnet `/mobile/bot-v2` 访问 Bridge。平台不转发任务正文。本人经 `/mobile/v3` 查看原会话、回答提问和审批。普通 Bot `/mobile/bot-v1` 与受管入口在同一实例互斥，不能作为失败后的备用写通道。

生产受管链路止于发现。[隔离用例](../../tools/bridge-probe/m1-task-e2e.test.mjs)另行注入宿主与资源证据。参见[命令约束](protocol.md#受管任务协议)及[验收前提](feature-matrix.md#受管任务现场验收)。

## 模块职责

| 模块 | 职责 | 源码入口 |
| --- | --- | --- |
| Bridge | 平台登记与 `/mobile/v3` 业务准入、Tailnet 业务连接、DSH 会话适配、pending 仲裁与宿主文件读取 | [插件](../../packages/dsh-mobile-bridge/src/index.ts) · [Bridge](../../packages/dsh-mobile-bridge/src/bridge.ts) |
| Bot Runtime | 独立个人代理运行时（V1 代码基线，规划为第四产品 `bot/vX.Y.Z`）：`/bot/v1` 双向 Ed25519 准入、`ledger.sqlite` 真源、Mastra 引擎、只读隔离浏览器与沙箱 FS；支持 Magpie `/v1/models` 模型池自动发现上报、provider 暴露过滤、Gateway 账号级权限/模型/UTC 配额执行、脱敏日用量上报、全员用户自建 Bot 及可选 Admin 专属 Mac 电脑控制反向桥接 | [Bot Runtime](../../packages/bot-runtime/src/index.ts) · [Bot 架构](../bot/architecture.md) |
| Mac Computer Daemon | 运行于 macOS 宿主机的独立原生守护进程与稳定签名 `CetusComputerHelper.app`：维护双虚拟屏（主屏供用户、副屏供 Bot）、本机配置画像、审批制命令执行、Playwright 后台专属 Chrome、受窗口归属限制的副屏视觉操控、HID 自动礼让、敏感应用黑名单与 Tailnet P2P TLS+SPKI 实时画面流 | [Mac Daemon](../../packages/mac-computer-daemon/src/index.ts) · [Mac 电脑控制设计](../bot/mac-computer.md) |
| App | 平台登录、两层手机接入、双形态首页（顶部 Bots + 按权显隐工作台）、`/mobile/v3` 与 `/bot/v1` 会话、隔离缓存、交付物、本地助手和 Android 权限 | [App](../../apps/mobile/App.tsx) · [依赖组装](../../apps/mobile/src/bootstrap.ts) |
| Gateway | 公网账户、审核、DSH + Bot 双轨策略、overlay、零正文推送与管理台，另有 APK 签名校验、发布及分发 | [平台](../../packages/gateway/src/platform-server.ts) · [分发](../../packages/gateway/src/server.ts) |
| 内部共享协议 | 握手、JSON 帧、类型、签名、能力及更新清单。Bot 契约按 WebSocket 帧、节点控制、App 目录、个人 Bot 和推送组织 | [导出](../../packages/mobile-protocol/src/index.ts) · [Bot 协议入口](../../packages/mobile-protocol/src/bot.ts) |

当前正式发布的三个产品通过 pnpm workspace 复用 protocol，分别管理版本与发布；`packages/bot-runtime` 已完成 M0–M4 V1 代码基线、M4.5 个人 Bot 自建与自动化验证，真机与部署验收后接入独立发布工具。线协议与 capability 用于运行时协商。[兼容规则](compatibility.md) · [发布规范](../releases.md)

## 网络路径

```text
平台  浏览器 / App 系统网络 / Bridge / Bot Runtime → 公网 HTTPS 反代 → loopback Gateway
工作台 App 内嵌 Tailscale → pinned WSS (/mobile/v3) → Bridge → ctx.sessionController
Bot   App 系统网络 PublicWssTransport → 独立公网域名 WSS (/bot/v1) → Bot Runtime → MastraEngine
电脑控制 App 内嵌 Tailscale (BotComputerLocalProxy) → pinned WSS (100.x:18790) → Mac Computer Daemon ⇄ 宿主机回环 ws://127.0.0.1:8789 → Bot Runtime
Google 浏览器 → Bot 域名 HTTPS 回调 → Bot Runtime → Google OAuth / API
更新  App → 同一 Gateway 公网 HTTPS → 当前发布的 APK
```

平台审核通过手机登记后，App 即完成第一层准入进入首页。仅当账号拥有获授权 DSH 实例（或本机存在工作台缓存/作用域）时，才按需激活第二层 Tailscale Overlay 并直连 `/mobile/v3`；纯 Bot 用户全程免 Tailscale 入网，直接经独立公网域名的系统 CA WSS（`PublicWssTransport`）与 Gateway 签发的 `BotBinding + BotLease` 完成双向 Ed25519 握手接入 `/bot/v1`。远端 Bot 彻底与 `dsh-mobile-bridge` 和手机 `ControlService` 隔离。见[平台协议](platform.md)、[业务与更新协议](protocol.md)及[Bot 架构](../bot/architecture.md)。

## 会话与手机端

托管普通私聊默认协商[只读调度](../bot/architecture.md#只读调度与离线基线)。App 在发送前选择工作来源，跨 Bot 使用目标自己的租约和结构化工作查询。节点在原主模型回合内分别核对连接器和电脑权限，只查已授权的日历、邮件或项目时无需电脑授权。Gateway 不转发业务正文。项目范围附着在该节点本账号的加密实例记录上。

[Bridge 2.1.0](../releases.md#bridge-原生市场发行) 只支持 DSH `0.4.0-rc.1`。[插件入口](../../packages/dsh-mobile-bridge/src/index.ts)按启动器的安装锚点核对宿主。[平台 provider](../../packages/dsh-mobile-bridge/src/platform-provider.ts)另核对同一安装中的 Cordis `4.3.0`、JSONL `0.4.0-rc.1` 和实际会话目录。能打开 Web 页面、平台授权有效和某项业务能力可用须分别确认。见[平台准入](platform.md#生产准入与验收)。

- [会话适配器](../../packages/dsh-mobile-bridge/src/sessions.ts)通过 `ctx.sessionController` 发送和取消。`events` 按会话地址和固定截点分页，`follow` 先返回快照，再跟进持久事件与临时 assistant 流。App 的[聊天 reducer](../../apps/mobile/src/chat/reducer.ts)在断线后以新订阅恢复。协商 `session/subscribe-resume/v1` 后，只有新快照前缀与手机保留记录的摘要一致时才省去对应记录。
- [工作区](../../packages/dsh-mobile-bridge/src/workspaces.ts)按 `workspaceId` 和宿主注册表组织会话。展示路径来自默认环境，发送、工作区审阅和交付物读取另核对[实际执行环境](security.md#工作台会话协作授权)。手机搜索在 Bridge 内消费宿主结果流，只下发当前主体可见的会话摘要。
- [内部 owner 客户端](../../packages/dsh-mobile-bridge/src/owner-client.ts)在宿主回环地址用同源 Web 入口换取 Cookie，订阅 `$events` 参与审批与提问仲裁。pending 服务区分受理与持久结算。可选[通知服务](../../packages/dsh-mobile-bridge/src/notifications.ts)发送当前主会话事件，App 只在有效平台作用域内处理通知和后台动作。
- [协作适配器](../../packages/dsh-mobile-bridge/src/collaboration.ts)按已挂载服务分别判定 Team、子代理直发和 [Timeline](timeline-progress.md) 能力。RC1 工作台关闭 `schedule/*`。独立 Bot 的个人定时任务沿用节点策略。
- [App store](../../apps/mobile/src/store/store.ts)和[托管业务 store](../../apps/mobile/src/store/platform-business.ts)维护前台状态、授权实例和会话资料。作用域按账号、实例、登记及绑定隔离。原生和传输依赖在 bootstrap 接线。
- [ControlService](../../apps/mobile/src/device/control-service.ts)管理手机权限、来源、任务和代次，Android 执行层独立复核，SQLite 记录副作用派发及结算。托管 App 当前的手机操作入口在本地助手。见[手机控制](../app/device-control.md)。

## 文件和更新

NAS 读取走当前 `mobile/v3` 业务连接。Gateway 保存共享目录、账号授权与各实例的读取证据，Bridge 核对当前授权后从本地只读挂载读取，向 App 返回目录和文件字节。[NAS 平台协议](platform.md#nas-共享目录)

手机通过 `attachment/*` 分块上传。[Bridge](../../packages/dsh-mobile-bridge/src/attachments.ts) 暂存图片，在发送时生成图片内容，普通文件在提交时取得宿主回执。[历史图片](../../packages/dsh-mobile-bridge/src/session-attachment.ts)另由 Bridge 核实会话中的持久引用。宿主 `present` 交付物按会话事件坐标读取，[Office 预览](../../packages/dsh-mobile-bridge/src/file-preview.ts)通过 `officeKit.convert` 从已授权的源文件生成 PDF。Mac 隔离 Web 实例已验证真实转换，其他实例仍按已加载服务协商。App 分片缓存、离线预览并允许用户保存。

手机本地文件另走 Android 授权的工作目录和 SAF。更新清单离线签名，App 独立校验清单与 APK 字节后交 Android 安装。[安全模型](security.md#文件凭据与结果) · [网关运维](../gateway/operations.md)

## 工具归属

| 目录 | 用途 |
| --- | --- |
| `tools/bridge-probe`、`tools/protocol-probe`、`tools/owner-client-lab`、`tools/host-extensions` | Bridge 与宿主验证 |
| `tools/android-env`、`tools/ui-preview`、`tools/brand-assets`、`tools/mobile-spikes` | Android 开发和验证 |
| `tools/mobile-e2e`、`tools/reducer-fixtures`、`tools/tls-lab` | 跨模块验证 |
| `deploy/` | 网关部署资产 |
| `tools/docs`、`tools/release` | 仓库检查、独立版本和 APK 清单签署 |

开发联调使用独立端口和数据目录。实际环境的验证范围见[现状表](feature-matrix.md)。

## 研发环境职责

Gateway 维护[本人配置、授权和观测](platform.md#个人研发环境)。Bridge 用[本机映射](../bridge/development.md#环境检测)和宿主的只读工作区注册表核对实际资源。Bot Runtime 仅投影[已授权摘要](../bot/architecture.md#环境摘要)。App、现有技能分发与任务执行链路不依赖此能力。
