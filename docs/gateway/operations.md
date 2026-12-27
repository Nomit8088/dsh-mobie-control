# Gateway 开发与运维

## 知识库授权

[节点权限投影](../../packages/gateway/src/platform-bot-policy.ts)根据节点上报决定哪些可选字段可写入签名策略。字段缺失与显式 `false` 有不同含义。节点重新上报时只刷新登记的能力包，模型分配随账号策略调整。排查目录差异时分别查看账号设置、登记快照与节点已应用的策略修订。恢复账号总开关后仍需核验节点连接和单 Bot 的实际授权。

核对个人 Bot 归属、账号 `connectors` 权限、节点最新 `spaces` 与 `knowledgeHub` 报告、空间资源和实际签名修订。仅登记目录不会使笔记可读。缺少新能力时不能新增 Obsidian 管理和写入，仍可撤回原授权。检查内网权限时，需同时核实节点目的地白名单。电脑协作还需已生效的主机授权、同空间 `dispatch` 资源和 [Bridge 仓库配置](../bridge/development.md#知识库主机副本)。

运行 `node --test packages/gateway/test/platform-spaces.test.mjs` 验证旧节点限制、个人授权及降级。排查时只核对标识、动作和修订，切勿上传 Git 令牌、OAuth 链接或笔记正文。详见[业务协议](../shared/protocol.md#多库管理和私聊保存)。

排查[独立审批提醒](../shared/platform.md#独立审批事件)时依次检查节点试用名单、原卡有效期和连接器权限、订阅端能力回显、当前登记及事件流鉴权。用同一事件号核对实时、重放、撤销及 Bot 连接。旧设备收不到独立待办属预期。勿向旧推送或 Webhook 手动补发，勿以通知回执推断业务已执行。测试可用 `pnpm test:gateway`，外部反代和 Android 后台服务另验。

排查 Bot 任务提醒时依次核对节点协商、网关能力、当前登记代次、订阅修订、手机权限和通知渠道。阶段提醒走静默渠道，关注和结果遵从系统设置。队列接收仅证明网关受理。点击时重新核验登录、授权和有效期。缺失能力时仅查话题记录，勿重放业务请求。见[平台契约](../shared/platform.md)。

本文维护当前 Gateway 源码对应的构建、运行与恢复流程。公网 HTTPS 反代、服务账号和容器配置见[部署手册](../../deploy/README.md)。

[受管任务](../shared/protocol.md#受管任务协议)默认未登记。平台 v24 在已审批主机完成独占固定域认领、启用所有者成员并确认已应用策略后，首次完整上报任务端点才升级 v25，见证库仍为 v2。提前上报需待策略生效后重新登记。撤回端点保留禁用旧租约的主机记录。恢复时检查平台版本和 `platform_bot_task_hosts` 一致，使用支持 v25 的版本，禁止手改版本号或删表降级。新增签名用途由信任规划器发布新叶子密钥。

受管登记只说明端点和策略状态。核查固定所有者、手机登记、账号到节点与主机的授权代次以及主机已应用修订。平台租约不能证明命令已受理、原回合已停或资源已释放。平台与见证恢复后仍须按原身份核对节点和宿主记录，禁止通过回退授权代次恢复写入。参见[节点停写恢复点](../../deploy/bot-runtime/README.md#节点停写恢复点)。

## 控制通道诊断

管理员在同源 Web 登录后可读取 `GET /api/v1/admin/control-health`。`streams` 和 `polling` 是当前连接和轮询数，`streamOpens`、`streamReplies`、`httpReplies`、`httpTakeovers` 是进程启动以来的累计值。`lastReplyMs` 包含等待策略变更的时间。指标不含账号或主机标识。`/healthz/trust` 只反映签名信任状态。

升级仅开放[主机控制路径](../shared/platform.md#bridge-持久控制连接)。每主机最多一条流、每分钟最多 120 次读取，最多 128 条流，35 秒未读取或连接满 15 分钟关闭。故障排查时先核对反向代理路径和子协议，再对照 Bridge 的检查点年龄和回退次数。恢复 HTTP 不要求重置绑定或数据库。

## 构建与运行

使用 Node.js 24 和仓库锁定的 pnpm，从仓库根目录运行。本机 macOS 的工具链入口见[本机 macOS 工具链](../shared/local-toolchain.md)。

```powershell
pnpm install --frozen-lockfile
pnpm build:gateway
pnpm typecheck:gateway
pnpm test:gateway
```

构建会先编译共享 protocol，随后生成 Gateway 的 `lib/`。部署需要两者的编译产物、运行依赖和包解析关系，运行时使用绝对数据路径。`platform-start` 启动账号控制面及发布目录，`start` 提供旧分发快照的只读服务。[CLI 源码](../../packages/gateway/src/cli.ts)

## 公网平台控制面

Gateway 用独立的 `platform.sqlite` 保存账号、手机登记、实例授权、控制操作、版本和发布记录。平台只在 `127.0.0.1` 提供 HTTP 上游，校验连接对端与请求 `Host`。在同机反代终止公网 CA 签发的 HTTPS。Web 写请求核对配置的精确 origin 和 CSRF，身份以当前会话或签名为准。业务 WSS 由 Bridge 在 Tailnet 接收。[平台监听](../../packages/gateway/src/platform-server.ts) · [平台控制协议](../shared/platform.md)

从仓库根目录为测试环境构建后，以专用数据目录、独立见证、规范 HTTPS origin 及测试用 Ed25519 PEM 初始化。反代按部署手册配置。

```powershell
$authority = '.tmp/platform-authority'
$witness = '.tmp/platform-witness/witness.sqlite'
$origin = 'https://platform.example.com'
$key = '.tmp/platform-keys/signer.pem'

node packages/gateway/lib/cli.js platform-init --data-dir $authority --witness $witness --origin $origin --signing-key-file $key
node packages/gateway/lib/cli.js platform-bootstrap --data-dir $authority --witness $witness --origin $origin --username lab-admin --display-name 'Lab Admin'
node packages/gateway/lib/cli.js platform-start --data-dir $authority --witness $witness --origin $origin --signing-key-file $key --port 18444
```

`platform-bootstrap` 和 `platform-recover` 的一次性激活或恢复凭据从受控本机终端接收，按用途交付，避免写入守护进程日志。`--signing-key-file` 是平台签名信任的 root 钥，日常无需任何 keyset 操作，见下文[签名信任运维](#签名信任运维)。APK 离线发布私钥单独保管。

```powershell
node packages/gateway/lib/cli.js platform-status --data-dir $authority
node packages/gateway/lib/cli.js platform-audit --data-dir $authority --limit 50
node packages/gateway/lib/cli.js platform-recover --data-dir $authority --witness $witness --origin $origin --username lab-admin
node packages/gateway/lib/cli.js platform-trust-status --data-dir $authority --witness $witness --origin $origin --signing-key-file $key
```

`platform-status` 和 `platform-audit` 只读检查主库，拒绝未知 schema 和未 checkpoint 的 WAL。`platform-audit` 默认查询 50 条，可设为 1–500 条。写命令要求见证文件位于 authority 目录之外，实际备份也必须把见证排除在授权库的恢复域之外。检查高水位、issuer 或 origin 失败时，保持授权写入和签发关闭。[平台 CLI](../../packages/gateway/src/platform-cli.ts) · [数据库与见证](../../packages/gateway/src/platform-store.ts)

### 平台 HTTP 超时

直接运行 `platform-start` 时，通过下表中的 CLI 参数配置。使用 systemd 或 Compose 时，在服务环境文件中设置对应的变量，由部署入口读取。配置值为正整数毫秒，省略时使用表中默认值。启动日志中的 `timeouts` 显示解析后的实际配置。[CLI 选项定义](../../packages/gateway/src/platform-cli.ts) · [部署配置](../../deploy/README.md#公网-https-与平台配置)

| 预算 | `platform-start` 参数 | 部署环境变量 | 默认值（ms） |
| --- | --- | --- | ---: |
| 请求头接收 | `--headers-timeout-ms` | `CETUS_PLATFORM_HEADERS_TIMEOUT_MS` | 10000 |
| 普通请求接收 | `--request-timeout-ms` | `CETUS_PLATFORM_REQUEST_TIMEOUT_MS` | 35000 |
| APK 上传 | `--upload-timeout-ms` | `CETUS_PLATFORM_UPLOAD_TIMEOUT_MS` | 600000 |
| APK 下载 | `--download-timeout-ms` | `CETUS_PLATFORM_DOWNLOAD_TIMEOUT_MS` | 600000 |

## 签名信任运维

运维提供的 Ed25519 PEM（`--signing-key-file`）是 **root**：只签 keyset 文档和 root 轮换声明，不签任何业务对象。Gateway 为 `dsh` 与 `bot` 两域自动生成 leaf 钥，私钥以 root 派生的 AES-256-GCM 密钥加密后存入 `trust_keys`，数据库备份单独泄露不会暴露私钥。规划器每 10 分钟运行一次（启动时也运行），提前 24 小时预发布后继钥、与旧钥重叠 3 天切换、过期后退役，并每小时重签 keyset 文档（72 小时新鲜期）。日常不需要人工续期、轮换或发布。规则与常量见[平台协议](../shared/platform.md#签名信任与密钥轮换)。[信任权威](../../packages/gateway/src/trust-authority.ts)

- **root 钥保管**：root 文件放在 authority 数据目录与常规备份之外，权限 `0600`，另做两份离线备份。root 丢失后 leaf 私钥无法解密，只能重建平台信任。
- **状态与告警**：管理台“签名与信任”页（`/console/trust`，仅管理员）显示状态、离影响业务的时间、root 指纹、文档版本、两域 leaf 钥窗口和规划器结果；不显示私钥材料。`GET /healthz/trust` 无需登录，只返回 `{status, timeToImpactMs, reason}`，红色时为 503，供外部监控轮询。规划器失败立即黄色，离影响业务不足 48 小时黄色、不足 24 小时红色；每次状态变化写审计 `trust.health`，并向启用的**管理员**账号 Webhook 推送 `system/trust` 脱敏提醒。
- **管理台操作**适用于全站。在「签名密钥」核对签名域、截止时间、平台身份与 Root 指纹。到「全站签名维护」运行规划器、重签或提前轮换（仍预发布 24 小时）。紧急撤销须选择密钥并输入原因、管理员密码和 kid 前 12 位。该 kid 签发的租约失效，受影响的手机需重新绑定。撤销后分别检查撤销记录、规划器最近结果、密钥集有效期和同域可用签发钥。规划失败、缺报或仅另一域有钥时，替代签发能力仍待核实。还要核对各端收到的新文档。
- **CLI**（写命令都需要 `--origin`、`--witness` 与 `--signing-key-file`）：`platform-trust-status` 运行一次规划器并输出状态；`platform-trust-rotate --domain dsh|bot`；`platform-trust-revoke --kid <kid> --reason <text>`；`platform-trust-root-rotate --new-signing-key-file <PEM>`。root 轮换前先停止服务，由旧 root 签署指向新 root 的声明并以新 root 重新加密 leaf 私钥，之后用新 PEM 启动；消费者沿轮换链自动更新，`platformId` 不变。
- **从 schema 14 升级**：首次以新版本打开数据库会迁移到 schema 15，删除旧 `platform_trust`、`platform_keysets`、`platform_bot_trust`、`platform_bot_keysets` 并清空签名对象缓存；账号、实例、手机登记和策略保留，`platformId` 不变，原签名 PEM 成为 root。升级后的 Bridge、App 与 bot-runtime 会丢弃旧格式信任并从同 origin 重新固定 root，无需重新配对；旧版本消费者无法解析新文档，必须同时升级。消费者手里由旧密钥签名的实例策略和 Bot 节点策略会在下一次控制轮询时被重签替换（见[策略重签](../shared/platform.md#签名信任与密钥轮换)）。生产于 2026-12-03 由 schema 13 迁移：先用在线备份的库副本运行 `platform-trust-status` 验证迁移结果，再停服、打包备份 authority 与见证目录，切换镜像后核对 `/healthz/trust` 为绿。
- **root 离线副本**：生产 root 的离线副本在本机外置盘 `android-toolchain/keys/platform-root/`，核对方法见[本机工具链](../shared/local-toolchain.md#平台-root-密钥离线副本)。

## 手机 overlay 登记与撤销

按部署手册配置目标 tailnet 与限定 `tag:phone` 的 OAuth client。管理员批准已启用的登记后，App 凭账号访问令牌和设备签名请求 `/api/v1/overlay/enroll`，领取有效期五分钟的一次性预授权 key，加入为持久节点。Gateway 按登记派生 `cetus-phone-<suffix>` hostname，签发 key 时只赋予 `tag:phone`。收到 `/api/v1/overlay/nodes` 上报后，通过 Cloud API 核对目标网络中的设备 ID、非外部设备、唯一 `tag:phone` 标签和登记 hostname，归属判断依赖该 OAuth client 与 tailnet 管理员的可信管理。两个接口沿用 `app-register` 签名用途，允许挑战带自身 `registrationId`，宿主字段为空。处理函数还会复核账号、设备指纹及登记状态。[平台 API](../../packages/gateway/src/platform-api.ts) · [Cloud 客户端](../../packages/gateway/src/platform-overlay-cloud.ts)

| 状态 | 管理台检查 |
| --- | --- |
| `pending` | 等待加入或核实归属。签发响应丢失时，可在本轮 key 过期且进入 `pending` 满 330 秒后重试。 |
| `enrolled` | Cloud 已确认归属。核对手机详情的 hostname 和节点。 |
| `revoke_pending` | 登记停用、撤销或账号停用已阻止新授权。云端清理完成前，已有网络路径可能继续可用。Gateway 先撤销 key，再核实并删除节点。未上报的节点按 hostname 查找。失败后重试可跨重启，服务每 15 秒处理到期任务。检查连通性、OAuth 权限和设备标签。 |
| `revoked` | 云端清理已完成。 |

撤销任务与权限变更在同一事务持久化。用审计中的 key ID 或设备 ID 排查，避免收集 auth key、OAuth secret 和访问令牌。[登记与撤销实现](../../packages/gateway/src/platform-overlay.ts)

## 管理设备与账号

访客从 `/login` 登录。激活码在 `/activate` 使用，重置码和已启用管理员的本机恢复码在 `/reset` 使用。首次管理员仍从本机初始化。普通用户访问 `/` 进入个人中心，管理员进入「运行概览」。从底部身份卡返回本人资料。个人空间直接列出通知通道、我的版本和研发环境。退出只结束当前浏览器登录。登录会话页置顶当前浏览器，另列至多 100 条其他登录，分开标出访问到期、最终到期和撤销。

管理员侧栏分为工作台、用户与终端、服务与资源、系统运维、个人空间。窄屏从左上角打开菜单。按 `/` 查找有权访问的入口。用左右方向键移动分栏焦点，按 Enter 切换，按 Esc 关闭对话框。表格在窄容器内按项重排。时间按浏览器时区显示，点击可展开的时间可对照精确 UTC。禁用脚本时使用原链接及表单，动态读写页面需要按页内提示启用脚本。

从概览的三步指南选择账号，按待办核对手机、电脑和 Bot 节点。若同账号、同设备出现不同指纹，进入「手机登记」(`/console/devices`) 向本人核对原登记与新指纹，再批准新登记。旧登记的逐机授权不会转移。在「拓扑关系」(`/console/relationships`) 切换实例、资源、Bot 访问，点击或拖动候选到接收方，核对受影响的对象并确认。图中配置、节点回执、手机入网和实际可连接性分别核实。

- **账号和凭据**。在账号目录按用户名或 ID 查找，核对角色和范围。创建或重签的凭据只在首次响应显示，请私下交给本人。重复请求不再显示原码。停用尚未激活的账号会作废激活码，现有管理台无法恢复或重签这类停用账号。若只需换码，请在停用前重新签发。已设密的账号可重新启用，需要本人重新登录。更改角色将撤销该账号的所有登录，须保留一名有效管理员。
- **5-Tab 账号权限中心**：打开 `/console/users/<accountId>` 后，顶部以紧凑身份卡展示账号信息与可折叠重命名入口，下方分「资料与安全」「手机登记」「DSH 电脑」「Bot 权限」「NAS 与资源」5 个标签页，一页查看并直接管理该账号名下的全部资产与权限。修改角色、状态或签发密码重置码/激活码均留在当前账号页反馈，不再跳转离开；技术性修订号与元数据收进折叠区。
- **原操作回执**。从受支持的页面提交时按允许的返回路径回到原对象。等待 Bridge 的操作会读取[投递回执](../shared/platform.md#网页管理台回执)。主操作已受理时仍需逐台查投递。缺少历史、部分失败、结果未知或轮询中断时，保留操作 ID 并查「操作与审计」。编辑中不会强制刷新。出现修订冲突先重读原对象再判断是否继续。
- **人类可读审计日志**：`/console/audit` 自动把账号、电脑、手机和 NAS ID 解析为显示名称及中文事件说明，支持下拉快捷选择对象与当前列表关键词过滤，同时保留完整原始 ID 与摘要供取证对账。
- 手机别名按登记保存。清空后显示设备编号末八位。保存产生 `registration.alias.set` 审计，审核与授权沿用原登记。
- 电脑别名按实例保存。清空后显示 Bridge 最近上报的名称。同一台电脑上的多套 DSH 可分别命名。
- 管理员与普通用户均可在个人中心 `/me` 查看用户名、账号 ID、角色、状态和创建时间，并修改自己的显示名称及密码。登录沿用原用户名。改名保留现有登录，改密后所有网页登录和 App 登录都需重新认证。通过「操作与审计」追踪变更。
- 管理员账号可直接处理设备审核，已经记录的相同决定不会再次推进设备修订。管理员使用实例业务仍需账号成员资格与手机授权。

### 个人 Bot 管理

Gateway 从旧版本升级到 schema 16 时会在事务中创建账号级 Bot 策略、节点能力/模型池与 UTC 日用量表（`platform_bot_node_catalogs`、`platform_bot_account_policies`、`platform_bot_account_usage`），移除静态官方 Bot 与模板表并保留既有账号、电脑、手机与信任键。升级前按常规备份 SQLite 与见证文件。

「Bot 与节点」（`/console/bots`）分栏展示节点与模型、账号与配额、用户 Bot 和跨账号群聊。展开节点能力和模型池可核对 Magpie 自动发现与静态配置计数。在「账号与配额」搜索用户名，核对今日 UTC 用量，从名额或「查看 Bot」进入该账号范围。再按节点 ID 定位同名节点。用户 Bot 每页 25 条，关键词只匹配本页。按页面提示返回原范围，在同一登录的标签页恢复支持保存的筛选和页码。进入账号详情的「Bot 权限」页签（`/console/users/<accountId>#tab-bots`）或调用 JSON 管理 API（`GET/POST /api/v1/admin/bot-accounts/<accountId>`）可配置单账号策略。

- **托管节点与自建名额**。选择已批准且启用的节点，设置 Bot 总开关、新建资格和数量上限（1–32）。账号一旦有个人 Bot 历史就绑定原节点，已删除和创建失败的记录也会锁定绑定。即使已用名额为零，仍不能更换。请保留历史，切勿为换节点删除 Bot。
- **功能权限（账号级）**：基础对话与附件（`core`）随账号启用自动开放；宿主 Shell 与脚本执行永久禁止。管理员按账号分别勾选 `search`（联网搜索与网页读取）、`browser`（受控只读浏览器）、`schedules`（定时任务与审批）、`connectors`（Bot 节点侧应用连接器与自定义远程 MCP 总开关），生效时与节点物理能力取交集。CTeam 须另勾选 `enterpriseConnectors`，使用节点白名单出站路由须另勾选 `intranetConnectors`。
- **可用模型分配**：从所选节点已上报的模型池中勾选分配给该账号的 `allowedModels` 并指定 `defaultModel`（或留空自动取首个已分配模型）。模型密钥与默认提示词始终留在 `bot-runtime` 本地，不上传 Gateway。
- **每日配额与今日 UTC 用量**：按账号配置每日最大 Token 量、最大回合数、最大搜索次数、最大浏览器页数、单回合浏览器分钟上限、活跃定时任务数上限与定时任务最小间隔；配额每日 UTC 00:00 自动重置并由账号下全部 Bot 共享。页面与总览实时展示节点上报的脱敏今日 UTC 计数。
- **单只 Bot 生命周期处置**：表格按 Bot 列出所属节点、创建时间、状态（「正在准备」「可使用」「创建失败」「已停用」「正在删除」「已删除」）、最近操作 ID 与处置入口。管理员可「停用此 Bot」立即收回访问权并挂起在途任务，也可对已停用 Bot 点「重新启用」恢复访问；「禁止新建」只阻止创建新 Bot，现有 Bot 继续可用。
- 排查创建卡在「正在准备」时，先核对节点在线状态与账号策略是否启用，再查看 `platform_bot_personal_operations` 的 `status`、`ack_hash` 与审计事件 `bot.personal.*`、`bot.account.policy.set`。旧操作与新修订冲突时，节点 ACK 会记录 `revision-conflict`，不要手工改库。

### 独立本地审核

在「Bot 与节点」打开目标节点的「本地审核」。[组件安装](../../deploy/bot-runtime/README.md#独立本地审核模型)、这里的开关、节点执行级别和[用户选择](../app/usage.md#在私聊中处理连续审批)分别控制。默认关闭。执行级别只读，`shadow` 仍须本人确认。管理台没有宿主进程控制权限。

1. 核对节点、引擎、版本与最近探测。点击「测试连通性」等待一次更新的节点报告，最多 30 秒。超时或样本过期显示未知。需升级、离线、未安装、准备中、配置错误、不可用时先处理对应原因。无需推理即可探测。
2. 选择已就绪的模型和本节点有电脑权限的有效管理员，核对重新开启对现有智能偏好的影响再保存。对比审核修订、应用回执及控制同步，待同步期间不能据保存结果判断已经生效。用量为本进程累计，模型耗时和转人工原因可在[节点审计](../bot/architecture.md)按确认号核查。
3. 关闭保留模型和名单，不释放宿主内存。撤权会清除相应的节点智能偏好，移除最后一个账号会同时关闭。离线时仍可关闭或缩减授权。节点代次变化重置名单及选择，丢失能力时关闭功能。故障恢复后只处理新请求。
4. `409 revision/conflict` 或回执丢失先重读，`403 permission/denied` 检查角色和电脑权限，`400 request/invalid` 核对候选与请求，`503 bot/personal-unavailable` 等待新探测。详见[接口](../shared/platform.md#独立本地审核)和[升级与回退](../shared/compatibility.md#独立本地审核的升级与回退)。

v24/v25 增量创建 `platform_bot_review_settings`、`platform_bot_review_observations`、`platform_bot_review_sessions` 和 `platform_bot_review_keys`。沿用整库备份与独立恢复见证，复开核对四表、外键、策略与待投递。变更审计为 `bot.node.review.set`。不要用旧样本判定恢复后的可用性。

### Bot 可选 Tailnet 入口

默认沿用节点登记的单一地址。已使用工作台内嵌 Tailscale 的手机，可优先通过 Tailnet 连接同一台公网 Bot 节点。纯 Bot 账号只需公网入口。开启前先更新 Gateway 和 App，保留已审核节点的 `public-wss` 注册、原域名和原有授权。无需迁移数据库或修改 Bot Runtime 握手。

1. 在 Bot 主机上准备单独的 WSS 入口，只监听其 Tailnet 地址。用稳定的 TLS 密钥和对应证书，只将 `/bot/v1` 的 WebSocket 升级转发到同一 Bot Runtime 的回环业务端口（默认 `127.0.0.1:8788`）。可参考[节点反代的路径匹配](../../deploy/bot-runtime/Caddyfile.bot.example)。限制 Tailnet ACL，禁止转发管理、电脑控制和升级端口。原有 `tailscale serve --tcp 8788` 转发的上游是明文 WebSocket，直接当作 WSS 地址会导致 TLS 失败。
2. 通过管理员 `GET /api/v1/admin/bot-nodes` 核对节点的 `nodeId` 与 `keyFingerprint`，后者填入 `nodeKeyFingerprint`。在节点主机上从入口的可信叶证书计算 `tlsSpkiSha256B64`，使用带填充的标准 Base64。两个指纹用途不同，轮换任一密钥时都需同步配置。执行下列命令时请替换为已核验的证书路径。

   ```powershell
   node --input-type=module -e 'import { readFileSync } from "node:fs"; import { X509Certificate, createHash } from "node:crypto"; const cert = new X509Certificate(readFileSync(process.argv[1])); console.log(createHash("sha256").update(cert.publicKey.export({format:"der", type:"spki"})).digest("base64"))' ./bot-tailnet.pem
   ```

3. 给执行 `platform-start` 的 Gateway 进程设置环境变量 `CETUS_BOT_TAILNET_ROUTES`，值为 JSON 数组，每个节点最多一项。下例各字段均为示例值。使用仓库的 systemd 或 Compose 部署时，在服务环境文件中用单引号包住整行 JSON，保留内部双引号。地址必须是规范的 Tailnet IP 或当前网络可解析的 `.ts.net` 名称，路径固定为 `/bot/v1`，默认端口 443 省略。格式无效或同一节点重复配置会阻止启动。更改配置后重启 Gateway。

   ```json
   [{"nodeId":"bn_0123456789abcdef0123456789abcdef","nodeKeyFingerprint":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef","socketUrl":"wss://bot.example.ts.net:8443/bot/v1","tlsSpkiSha256B64":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="}]
   ```

手机仅在当前登记已就绪时随私聊或群聊连接请求发送 `x-cetus-bot-tailnet: 1`。Gateway 在校验原授权、手机 `enrolled` 状态和节点密钥后，随 HTTPS 响应附加 `tailnetRoute`。旧客户端、旧 Gateway、未入网的手机和无配置的节点继续走原地址。节点指纹与配置不一致时返回 `trust/key-conflict`。App 复核租约签名，通过原生传输核验入口 SPKI，再按[原有握手协议](../shared/platform.md#独立-bot-控制面与-botv1)与节点双向验签。

在 WebSocket 打开前，明确的网络故障或 1.5 秒未连通会关闭候选连接，再尝试原公网地址一次。证书不符、HTTP 升级拒绝、协议错误或准入失败时停止本次连接。遇到明确的 HTTP 503 时，App 可以稍后重新申请租约。打开后不切换路径或重放写入。可分别测试正常连接、屏蔽候选端口及错误证书，核对走向与失败处理。Tailnet 仍可能使用 DERP。回退部署时清空该变量并重启 Gateway，后续连接恢复单一路径。

### 空间资源策略

P6、P7 空间策略由 [PlatformBotSpaces](../../packages/gateway/src/platform-bot-spaces.ts) 管理，协议见[空间与知识库协议](../shared/protocol.md#bot-空间与知识库协议p6p7)。附加表 `platform_bot_space_accounts`、`platform_bot_spaces`、`platform_bot_space_resources` 以 `CREATE TABLE IF NOT EXISTS` 创建，在 v24/v25 上不单独升版。表中只有归属、资源关联、动作、启用与外发标记和修订，不存标题、正文、索引、令牌或仓库地址。撤回的资源保留为墓碑，再授予时修订继续递增。

- **写入。** App 用已批准手机的 registered 请求 `bot-spaces/list|policy`，Web 会话用 `POST /api/v1/resources/spaces/policy`（校验 Origin 与 CSRF）。只能为本人的个人 Bot 配置；管理员只能在 Web 入口收窄（`enabled=false`、去掉资源或动作、关闭外发）。知识库与连接器资源要求账号 `connectors` 权限，`cteam` 另需 `enterpriseConnectors`；`dsh-host` 须是该账号在该节点当前可见的主机。`expectedRevision` 比较并交换，冲突返回 409 `revision/conflict`，无变化不递增。每账号最多 64 个空间、段大小 64 KiB，成功写入每分钟 60 次。
- **下发。** 仅当节点能力上报 `spaces: true` 且账号策略启用时，签名策略条目附加 `spaces` 段；Bot 停用或删除、权限收回、主机失效时对应项不再下发，并自动递增修订。节点不再上报 spaces 时，Gateway 不签带该键的旧快照。
- **回退。** 停止下发只需节点不上报 spaces 或本人停用空间。附加表可保留；旧版 Gateway 不读取它们。

## 应用连接器架构说明

Gateway schema 17 已彻底移除平台侧 GitHub App 连接器与相关路由/表（`platform_connections`、`platform_connection_attempts`、`platform_connection_grants`，升级时自动清理旧表），不再需要 `CETUS_GITHUB_APP_*` 或 `CETUS_CONNECTOR_ENCRYPTION_KEY_FILE` 环境变量。Gateway 管理账号级连接器权限并展示节点上报的 GitLab、CTeam、Obsidian 能力。连接器与远程 MCP 的凭据和执行由 Bot 节点负责。[权限和能力上报](../shared/platform.md#应用连接器与节点边界) · [Bot 节点连接器配置](../../deploy/bot-runtime/README.md#节点侧应用连接器与自定义远程-mcp)

Gateway schema 18 新增 Bot 调度 DSH 主机所需的 `platform_bot_dsh_endpoints` 与 `platform_bot_host_grants` 两张表，从 17 升级时不改动既有数据，升级前照常备份 SQLite 与见证文件。账号详情「Bot 权限」可开启 `dshDispatch`（仅在节点上报该能力时生效），并列出该账号已开启的逐机授权。管理员只能撤销授权，开启须由主机固定 owner 本人在 App 中操作。每条授权记录最后操作者 `actor_id`：owner 本人、执行撤销的管理员，或权限、所有权、节点变化引发的自动撤销 `local:bot-dsh-authority`。[授权规则](../shared/platform.md#bot--dsh-逐机调度授权)

### 派发前配置与旧版兼容

管理员打开「账号详情 → Bot 权限 → DSH 工作台授权」，在已授权电脑行查看派发策略。网关默认支持新版配对租约，同时兼容旧派发。一般试用保留「兼容旧派发」即可。强制策略独立于电脑授权，不能替用户授权电脑或开启 Bot 派发权限。受管任务主机不适用此策略。

1. 核对所属节点和电脑 ID，确认 Bot 节点与电脑 Bridge 均支持配对租约，已开启派发配置，并用测试账号完成一次新版派发。
2. 需要阻止旧派发时，点「强制派发前配置」。网关立即停止签发旧租约。刷新页面，等「已提交，待主机确认」变为「主机已确认生效」后再验证新版配对租约。若长时间未确认，检查电脑连接及控制通道回执。
3. 回退时点「恢复兼容旧派发」。主机确认回退策略前仍拒绝旧租约。若 Bridge 本地另有强制限制，还需单独核对电脑配置。网关显示的生效状态仅代表主机确认了对应授权与策略版本。

同源管理员 API 为 `GET/POST /api/v1/admin/bot-accounts/<accountId>/dsh-config-policies`。GET 返回 `grants`，每行含 `nodeId`、`hostId`、`name`、授权 `revision` 和 `configPolicy`。后者为 `null` 时不可调整，否则含 `mandatory`、策略 `revision` 和 `acknowledged`。默认策略版本为 0。POST 使用管理员 Web 会话、同源 `Origin` 与 `X-CSRF-Token`，JSON 传 `nodeId`、`hostId`、布尔值 `mandatory`、策略版本 `expectedRevision` 和授权版本 `expectedGrantRevision`。成功返回目标策略及版本，重新 GET 核实主机确认状态。遇到 HTTP 409 时刷新并核对两项版本，避免沿用撤销前的表单。变更审计事件为 `bot.dsh.config-policy.set`。

## 管理实例与扩展接入

从「DSH 电脑」（`/console/instances`）打开目标实例，同名时按 `hostId` 和公钥指纹核对。四步向导依次核实登记、选择归属账号并确认整域知情同意、等待 Bridge 回执并启用成员、逐台放行已核准手机。仅在原标签页保留同一登录、同号认领、同一电脑及所有者的记录且得到对应回执时自动衔接成员操作。关闭存储、切换账号或丢失记录后，请核对当前状态再手动继续。共享和首次分配取决于实例支持。核对连通性自检后，在 App 用该账号登录，等手机 overlay 就绪后点「刷新实例」，再点「连接实例」。

「扩展接入」按具体资源登记逐账号授权或撤销，账号详情的「NAS 与资源」标签页可反查并直接维护实例与资源。

原有接入资源由电脑端接入程序登记，账号可独立获得资源授权。离线保留授权，电脑明确移除登记后授权结束，同名资源重新登记需要重新授权。按原操作 ID 查看 Bridge 确认结果。资源授权操作以实际登记内容为准。[管理台实现](../../packages/gateway/src/platform-console-control.ts) · [平台控制账本](../../packages/gateway/src/platform-control.ts)

### NAS 共享目录

1. 在「NAS 共享目录」（`/console/nas`）登记目录，复制生成的 `nas_` 资源 ID，从「读取路径」添加可读取该目录的电脑。
2. 在每台选定实例上，把同一个共享目录只读挂载到本机，再将该资源 ID 和挂载的绝对目录加入 Bridge 的 [`platformNasRoots`](../bridge/development.md#nas-共享只读挂载)。各实例可以使用各自的本机路径。收到签名可读上报后，页面实时标记该实例可读。
3. 从「账号授权」、账号详情的「NAS 与资源」或拓扑关系授予或撤销读取权限。自检要在**同一台电脑**匹配有效挂载、成员与已入网且获授权的手机。移除路径前核对受影响的所有账号和其他可读路径。撤销账号授权影响该账号在全部电脑上的访问。两种操作都保留本机挂载，可按 NAS ID 查询审计。
4. App 连接有访问资格的实例，在侧栏打开「NAS 文件」。目录和文件通过当前连接的 Bridge 读取。缺少账号授权、该实例的有效可读证据或当前业务准入时，App 不会取得该资源的数据。

相同 NAS 目录使用一个资源 ID。原有按实例上报的资源及授权继续由原入口维护。实际挂载、Bridge 和目标手机联调见[当前验收范围](../shared/feature-matrix.md)。[NAS 管理台](../../packages/gateway/src/platform-console-nas.ts)

## 实例业务启用条件

- **首次固定所有者独享**。在 Bridge 配置同一平台 origin、平台 ID，并显式启用 `platformProviderEnabled` 和 `platformHistoryRoot`，加载与真实历史目录匹配的 `@dsh-mobile/bridge/platform-provider`。Bridge 核验已加载的持久层与启动代次，登记物理域和带 SPKI pin 的 Tailnet `/mobile/v3` 地址。Gateway 仅在实例尚无生效模式、待处理模式、策略或成员时接受首次认领，要求实例和目标账号有效并明确授权整个物理域的既有历史和未来桌面会话。先按原 ID 确认 Bridge ACK 与生效策略，再为该所有者配置成员和手机授权。运行时还要求有效的本机物理域认领、代次与新鲜签名 checkpoint。管理员身份只授予管理操作，业务访问依赖成员、手机及实例授权。[Bridge 装配](../../packages/dsh-mobile-bridge/src/bridge.ts) · [固定域控制](../../packages/gateway/src/platform-control.ts) · [Bridge 准入](../../packages/dsh-mobile-bridge/src/platform-plane.ts)
- **共享、模式转换与首次分配**。正向路径需要绑定 `hostId` 和宿主公钥的测试夹具及显式注入的同根协调适配器。普通 `platform-start` 无共享夹具开关。测试环境仅在共享实例批准、启用、策略与修订有效、库存报告在 60 秒内时允许管理员用最新 `unassigned` 项的 ACL 修订和实例期望修订提交 `session.owner.assign`。实例修订变化、策略过期、报告到期或服务重启后等候新报告。`unknown` 由 Bridge 按原业务操作 ID 核验，首次分配结果以 Bridge 本机 CAS 和原操作 ID 的 ACK 为准。会话访问仍受实例与会话 ACL 约束。[中心固定域测试](../../packages/gateway/test/platform-fixed-domain.test.mjs) · [中心 HTTP 测试](../../packages/gateway/test/platform-http.test.mjs) · [宿主协调入口](../../packages/dsh-mobile-bridge/src/platform-session-service.ts)

管理台和支持在线状态的 App 共用 Bridge 签名联系记录，在线窗口为 60 秒。平台重启后等待 Bridge 重新联系，相应状态暂为未知。排查「Gateway 显示在线但手机连不上」时，分别核对 Bridge 的控制轮询和手机到 Bridge 的 Tailnet/WSS 链路。Bridge 观察到更高的待处理限制修订时会持久化准入围栏，再重试较早的 ACK。核对停用或注销时，用原 ID 查看中心控制结果，并检查 Bridge 已应用的限制修订和准入围栏。

实例策略结束时间受当前签名密钥和平台信任清单的有效期约束。升级后，旧版已经入队、仍有效且尚未签名或发出的策略，可以在首次投递时缩短有效期，并沿用原操作 ID 和修订。已签名、已发出的策略按原字节处理。App 租约的完整签发窗口及撤销保留期仍需由信任清单覆盖。续发信任清单前预留客户端更新时间，核对 Bridge 已接受新清单，再提交需要新期限的控制操作。[Bridge 控制实现](../../packages/dsh-mobile-bridge/src/platform-control.ts)

## 多人协作群管理

Gateway 由 schema 18 升级至 19 时，仅添加多人群控制面表及索引。升级前按本指南备份平台 SQLite 和外置见证，生产切换前先在库副本验证迁移。继续沿用现有平台 ID、用户、登记和签名密钥。先核对 Bot 节点目录已上报多人群能力，再在账号详情的「Bot 权限」启用「多人协作群」。没有个人 Bot 自建资格的账号也可以授予多人群权限。收回权限会移出成员，群主失去准入会触发群退役。

群主在 App 管理邀请和成员。管理员通过管理台群清单核对群 ID、节点和规模，按当前修订解散群。管理操作要求管理员会话、精确 Origin 和 CSRF。Gateway 审计用群、邀请及操作坐标记录变更，无需访问聊天正文或邀请码明文。节点失联时核对 `sharedGroupsExpiresAt`，正常节点持续轮询；恢复后同步新修订才恢复多人群访问。生产升级前在库副本验证 18→19，切换后用两台已审核手机验证连接、退权和历史封禁。[平台接口与签名投影](../shared/platform.md#多人协作群控制面)

## 独立推送

`platform-start` 可从 `CETUS_FCM_SERVICE_ACCOUNT_FILE` 读取 FCM HTTP v1 服务账号。文件由目标运行账号读取并保存在服务端密钥目录。FCM 默认关闭，部署时先在测试环境核对对应 Firebase Android 应用、Bridge 的启用配置和 App 的通道登记。[FCM provider](../../packages/gateway/src/platform-push-provider.ts) · [Android 构建](../app/development.md#可选-fcm-构建)

非 FCM 离线提醒通道（Webhook 通知桥）默认启用，可在无 GMS / 未配置 FCM 环境下独立工作，运维可通过 `CETUS_WEBHOOK_PUSH_DISABLED=1` 全局关闭。支持飞书、企业微信、钉钉、Bark、Gotify 和通用 Webhook 通道；普通用户与管理员可在个人中心 `/me/webhooks` 或 App「设置 → 通知与后台 → Webhook 离线提醒」按账号自助配置（单账号最多 8 个）、按电脑与事件类型筛选、独立开启 Bot 提醒（`includeBots`/`botKinds`）与群聊提醒（`includeGroups`/`groupKinds`）、开关「仅离线发送」及试发测试提醒。Webhook 强制公网 HTTPS、禁用 3xx 重定向并校验 DNS 解析后的公网 IP；响应、页面和审计仅显示脱敏 URL 与受控错误码。连续失败 5 次自动触发熔断（5–60 分钟退避），试发测试或保存修改后恢复。[Webhook 实现](../../packages/gateway/src/platform-webhook.ts) · [SSRF 传输层](../../packages/gateway/src/platform-webhook-net.ts)

DSH、个人 Bot 与 Bot 群聊（个人群及多人协作群）的账号级 Webhook 投递共用每通道每分钟 20 次的发送预算，以及重试和熔断状态。额度不足时投递留在队列中，保留剩余发送次数。三类事件在派发前分别复核当前授权（协作群额外核对 `active` 成员资格、`member_epoch` 与群未解散，且排除发送者），并在各自的 SQLite 账本（含加性建表的 `platform_bot_group_webhook_deliveries`）中记录结果。「仅离线发送」同时参考在线标记与统一轻量事件流 `appEvents.hasOnlineAppStream`。宿主授权证据到期后等宿主刷新。FCM 遇到永久无效 token 时结束相应通道，待 App 轮换。保留同一 authority 数据目录以便重启对账。记录的 provider 受理表示远端接口接收请求，实际展示须单独验证。运维时用投递状态和受控测试账号排查，避免收集 token、Webhook 密钥或会话内容。[平台协议](../shared/platform.md#独立推送)

在网页「通知通道」编辑时，先核对全部电脑或指定电脑列表，再分别选择 DSH、Bot、群聊事件。可只开 Bot 或群聊。旧通道可能沿用缺省规则，新增时 Bot 与群聊默认关闭。只改名称会保留已选电脑和其他设置。失效的旧选择要明确处置。点击「核对变更」，逐项确认范围变化和向新目标重用密钥。目标和密钥不会从服务器回填，禁用脚本时按提示重输新值。并发更改、登录切换或服务重启后请重新读取。响应丢失先查通道和最近记录，尤其不要重复试发。全局关闭时仍可查询和删除。

## APK 分发与旧快照

| 入口 | 默认监听与用途 |
| --- | --- |
| `platform-start` | 托管 App 从平台公网 HTTPS origin 读取 `GET/HEAD /v1/updates/apk/manifest` 与 `GET/HEAD /v1/updates/apk/<artifact>`，无需配置独立地址或提交登录凭据。APK GET 支持单段 Range。既有分发客户端可继续使用可选的独立 HTTPS 监听。 |
| `start` 公开监听 | `0.0.0.0:8443`，保留旧快照。提供 `GET /health` 和 `GET/HEAD /v1/updates/apk/*`，其他 HTTP 和 WebSocket upgrade 返回 404。`/health` 报告分发状态。 |
| `start` 管理监听 | `127.0.0.1:8444`，`/admin/*` 使用 `Authorization: Bearer <admin.token>`。保留 `GET /admin/status`、`GET /admin/audit`、`GET /admin/updates` 和 `GET /admin/updates/artifact?name=<name>`。旧 `stage`、`activate`、`deactivate`、`remove` 写请求经认证后返回 410。 |

当前发布目录对清单和 APK 的 `GET/HEAD` 合计限流。每个客户端每分钟最多 30 次，每个监听入口另有每分钟 600 次的聚合预算。平台 HTTPS 反代入口从同机代理获取下载限流用的客户端 IP。专用头缺失或格式无效时，同一反代连接共享其传输对端配额。可选独立 HTTPS 监听按传输对端计数，使用独立预算。触发限流会返回 `429` 和 `Retry-After: 60`，审计记录入口、限流级别及传输对端。[反代配置](../../deploy/README.md#公网-https-与平台配置)

从仓库根目录运行旧分发 CLI。`--port` 仅设置公开端口，管理监听保持在 loopback。用绝对路径选定现有发布数据根。`start` 会在启动输出中显示管理 token，限制日志的读取范围。

```powershell
$distribution = 'D:/cetus/distribution'
node packages/gateway/lib/cli.js start --host 127.0.0.1 --port 8443 --data-dir $distribution
node packages/gateway/lib/cli.js status --data-dir $distribution
node packages/gateway/lib/cli.js audit --limit 50 --data-dir $distribution
```

[旧分发监听](../../packages/gateway/src/server.ts) · [旧发布管理接口](../../packages/gateway/src/update-admin.ts) · [当前下载实现](../../packages/gateway/src/platform-release-public.ts)

## 管理台发布与撤回

1. App 发布先完成 Android 包签名，再用离线发布工具基于实际 APK 签署更新清单。APK 可通过[本地上传命令](#用密钥上传-apk)自动暂存，也可由管理员在 `/console/releases` 创建草稿后上传。管理员在详情页上传原始签名清单。APK 和清单分别限 256 MiB 和 64 KiB。Gateway 在启用 APK 准入时校验更新签名、实际字节摘要、二进制清单 `android:versionCode`、APK 包签名和唯一的预期签名证书。App 独立验签，Android 负责安装。[离线发布工具](../../tools/release/publish.mjs) · [APK 更新协议](../shared/protocol.md#apk-更新分发)
2. 从「版本管理 → 发布目录」选中已校验的草稿并发布。App、Bridge、Bot Runtime 和 Gateway 各有独立目录指针。App 新发布的 `versionCode` 须高于该目录已发布的最高值。其余产品登记制品引用并提供已测试组合和手动升级说明。从 `/console/versions` 核对端侧版本上报和最近联系时间。[发布管理台](../../packages/gateway/src/platform-release-web.ts)
3. 记录原操作 ID，从实际渠道核对发布或撤回。撤回当前发布会清空该产品 feed，撤回历史记录则保留当前指向。两者都保留审计记录。清空 App feed 后，清单和 APK 新请求返回 404，已打开的下载可继续完成。已安装客户端保留本地版本。[发布账本](../../packages/gateway/src/platform-release.ts) · [当前下载实现](../../packages/gateway/src/platform-release-public.ts)
4. 响应丢失时按原 ID 查「发布回执」。未冻结的在途操作由原操作者核对目标、记录和分发修订。中心核对实际 live 摘要，命中目标则补结算，命中前值且证据齐备则续行。存储暂不可读时下载返回 503。摘要与目标、前值均不符时冻结该 feed。持久未知或已冻结时只读核查，保留文件、账本及审计，停止草稿变更、重发和续行。网页不提供解冻。[发布恢复](../../packages/gateway/src/platform-release.ts)

### 升级中心和离线登记

管理员访问 `/console/upgrades` 或使用同一 Web 会话读取 `GET /api/v1/admin/upgrades`。App 统计按已登记手机的版本报告归类，Feed 对账只说明平台发布状态。Bridge 仅展示目标为 DSH `0.4.0-rc.1` 的当前发布，Bot Runtime 取本产品的当前发布。发布不会自动下发升级，只有 Bot Runtime 支持管理员另行发起单节点操作。Gateway 仅显示当前版本与 `/healthz/trust` 同源的信任状态，原有 Gateway 发布记录只登记元数据。[管理台实现](../../packages/gateway/src/platform-upgrades.ts)

1. 在隔离发布机按[离线清单指南](../releases.md#bridge-与-bot-runtime-离线清单)签发并验签。以 `CETUS_RELEASE_PUBLIC_KEY` 提供离线发布公钥的原始字节所编码的 base64url 文本。生产设置 `CETUS_BOT_REPOSITORIES=ghcr.io/nomit8088/cetus-bot`。目录支持逗号分隔的完整仓库名，未配置时拒绝准入。宿主机代理仅允许上述私有仓库。Gateway 启动创建发布目录时读取环境值，无需 Registry 凭据。
2. 在 `/console/releases` 建立对应版本草稿，按原顺序填写协议和能力。Bridge 的 `engines.dsh` 与清单 `compatibility.dsh` 必须同时为 `0.4.0-rc.1`，范围、正式版和其他预发布版本均会被拒绝。能力栏留空兼容省略 `capabilities` 或显式 `[]` 的 Bridge 清单，签署后不可互改。Bot 填最低数据库版本。每个目标在详情页粘贴完整签名 JSON，再校验、发布。Gateway 不获取包或镜像。签名过期的候选不可用，未发布的可废弃草稿后重新登记。
3. 首次切换前停写并一致备份数据库、见证与发布根。新版在根锁下事务替换发布和 Feed 两张表的产品约束，制品表增加可空 `manifest`，不改变平台 v24/v25。旧程序不理解第四产品，不能直接混跑或换回。保持数据库路径、issuer 和根绑定，恢复前按[回退前检查](#回退前检查)核对高水位。演练命令为 `node --test packages/gateway/test/platform-release.test.mjs packages/gateway/test/platform-maintenance.test.mjs`，测试自行创建隔离数据库和测试密钥。

**切换前先核清旧 Bridge 发布。** 暂停旧包投递，在发布目录、发布回执和目标主机分别核对当前指针、操作 ID 与在途安装。旧记录的原始清单与签名字节留存备查。旧目标即使与主机上报版本相同，也不会进入升级候选。按下表处理，不要改签旧包或授予版本豁免。

| 核查结果 | 操作 |
| --- | --- |
| 旧目标仍是草稿 | 核对在途操作和冻结状态后废弃草稿。按[市场发行规范](../releases.md#bridge-原生市场发行)另备兼容包。 |
| 旧发布在途，实际分发摘要仍等于前值 | 按原 ID 核查回执。恢复时若目标不兼容或缺少有效签名，操作记为 `failed`，错误为 `release/offline-manifest-invalid`，不会切换指针。 |
| 实际分发摘要已等于当次目标 | 仅补结算。旧发布仍可查证和撤回。若它仍是当前发布，撤回会清空 Bridge 指针，另行核查市场索引和已安装实例。 |
| 摘要不明、分发源冻结或操作为 `unknown` | 按[发布恢复规则](#管理台发布与撤回)保留证据，暂停重发与切换。 |

### Bridge 本机确认升级

在 `/console/upgrades` 展开「本机升级核对清单」。Gateway 只展示候选与登记反馈，不向 Bridge 下发升级操作。离线签名覆盖发布清单，包文件名、升级说明和相同版本号都不能证明 Git 市场来源或实际安装。安装树摘要与压缩包摘要也不能直接比较。

1. 记下主机 ID、版本和版本登记时间。候选须已校验、验签有效且高于登记版本。分发源冻结、兼容性未通过、主机离线或失权时暂停。主机未报告可识别的 DSH 版本时，兼容性为未知。按[宿主预检说明](../../tools/bridge-probe/README.md#rc1-安装与环境预检)核实目标安装和 profile，再核实健康状态、维护窗口和所有在途任务。页面的「空闲」只反映已接入的活动。
2. 对照可信发布记录，在目标主机 DSH 插件市场核对 `github.com/Nomit8088/dsh-mobie-control`、完整 40 位发布提交、目录 `bridge`、包名 `@dsh-mobile/bridge`、目标版本及 DSH 兼容版本。旧 `link:`、`file:` 安装先按[迁移说明](../bridge/development.md#原生市场安装与升级)处理。全部核实后由用户在本机确认升级。未启用热重载（HMR）时需重启该 DSH 实例。
3. 刷新状态，核实同一主机在操作后重新登记了目标版本。管理员接口的 `bridge.instances[].lastReportedAt` 是版本登记时间，`lastSeenAt` 是最近联系时间，`observedAt` 是运行观测时间。联系更新不会刷新登记版本。「登记版本与候选一致」只说明版本号相符。等待新的健康观测，再用已授权手机核验业务。中断或结果不明时先在本机核查，不要盲目重试。

### Bot 单节点升级

1. 先按[宿主机升级代理](../../deploy/bot-runtime/README.md#宿主机升级代理)把本地 `build` 节点人工迁移到支持排空且固定 digest 的基线镜像，保留原项目、卷与部署覆盖。确认节点已审核并启用。宿主机代理用独立密钥主动登记。在「宿主机升级代理」对照可信宿主机启动输出，逐项核对节点 ID、代理 ID 和完整公钥指纹，输入管理员密码「批准绑定」。每节点只允许一个获批代理，绑定当前节点授权代次。代次变化或换钥后先核查原操作，再撤销旧绑定、用新身份重新登记审批。撤销也要密码，无法停止已送达宿主机的动作。
2. 待代理在线、节点健康且明确空闲，核对两方版本和 JS 摘要、当前及目标 OCI 引用。当前发布须有唯一、验签有效、版本更高且 digest 不同的镜像，清单目标匹配代理 `releaseTarget`。在「单节点预检」检查阻断原因。成功将生成 `uop_…`，进入 `awaiting-confirmation` 并锁定节点。记下操作 ID，由原管理员在 10 分钟内核对目标、修订、授权代次和摘要后输入密码确认。证据变化时取消旧预检，排除原因后重新预检。
3. 在「升级记录」展开事件时间线，刷新查看原操作。确认后 `queued` 等待代理拉取，意图最长有效 15 分钟，受清单到期时间限制。预检或未投递的排队操作可直接取消，已投递的排队操作先进入 `cancel-requested`，须代理证明没有开始执行才能记 `cancelled`。`accepted` 起禁止取消。响应丢失时查原 ID，切勿重复发起。
4. 依次核对 `draining`、带恢复点的 `running`、`verifying` 和最终回执。`reconciled` 要求代理与切换后重新注册的健康节点证据一致。`rolled-back` 还要求恢复点和原版本、原镜像、原构建均已核验。`failed` 时先核实旧实例仍能服务，排除忙碌等原因后再操作。撤回目录不会还原容器或数据卷。[账本实现](../../packages/gateway/src/platform-upgrade-ledger.ts) · [接口与签名](../shared/protocol.md#bot-节点升级协议)

### unknown 人工核查与结案

已投递的意图过期、授权失效、执行或等待取消确认期间连续 10 分钟没有新回报、结算证据冲突等情况可转 `unknown`。Gateway 启动和周期检查都保留未知操作的目标锁。**停止重试，先核实旧操作已停止执行。**

1. 打开「核查并人工结案」，记录操作 ID、节点、代理、最后阶段、错误码、恢复点及原始和目标引用。通过可信运维通道核对代理本地账本与进程、仍在运行的 Docker 命令、Compose 项目与覆盖文件。隔离后续调度，确认旧操作不会继续切换。网络断开或撤销绑定本身不能证明已经停止。
2. 上机核查实际容器、镜像 ID 与 `RepoDigests`、卷的唯一写者、启动门状态、节点版本与 JS 摘要、`/healthz`、恢复点和业务写入。若已放量或不能排除新写入，保留现场及当前数据，禁止自动覆盖 SQLite。按[恢复点手册](../../deploy/bot-runtime/README.md#节点停写恢复点)人工处置，确认预期实例正常运行。现场仍不明时保持锁定。
3. 保存脱敏核查记录，包含时间、现场证据、处理经过及最终结果。对归档文件的实际字节计算 SHA-256，取 64 位小写十六进制作为 `evidenceDigest`。刷新操作详情，等待已授权节点在转为 `unknown` 后重新上报有效观测。将现场核实的版本填入 `observedVersion`，节点 **JS 构建摘要** `sha256:<64 位小写十六进制>` 填入 `observedReference`，完整 OCI 引用保留在核查记录中。无新报告或两者不符时先排查，不能用期望值代填。
4. 填写非空、最多 512 字符的单行 `note` 和证据摘要，勿填凭据。输入管理员密码提交「人工结案」。按原 ID 复查 `resolved`、结案人、观测值、摘要与审计事件后再考虑新的预检。结案只释放互斥锁并记录人工判断，不执行恢复、不补记升级成功。

### APK 保留与草稿清理

`CETUS_APK_HISTORY_LIMIT` 默认为 `2`，允许十进制整数 `0` 至 `1000`。当前 live 另算，历史按 `published_at` 降序、同毫秒按 `version_code` 降序和发布 ID 排序，撤回也计入。没有 live 时只保留最近 N 个历史版本。相同摘要在所有受保护引用消失后才释放。调大窗口不能恢复已删除的字节。归档标记在 `platform_release_apk_archives`，仍保留签名清单、准入、版本元数据、审计和操作。意外丢失、篡改或 live 分叉须调查，不能手工补归档标记。

草稿和在途操作保留所需暂存文件。未校验 App 草稿可单独移除上传项，废弃整个草稿需要当前修订号。已发布、已撤回、在途和结果未知的目标不可废弃。只有从未发布且已明确废弃的候选才释放版本和 APK 文件名。重新登记时使用新的发布 ID 和操作 ID，App 发布仍须超过已发布的 `versionCode` 高水位。

目录迁移会把旧 `platform_release_discarded` 记录转为 `discarded` 状态，并为版本和 APK 文件名建立条件唯一索引。原操作 ID 仍用于查询或重放原结果。废弃后立即回收无受保护引用的已物化 APK，保留已物化的签名清单、准入和审计。清理失败会在下次独占打开并恢复目录时重试，切勿手动清空暂存目录。[保留规则](../../packages/gateway/src/platform-release-retention.ts) · [本机废弃](#本机废弃发布草稿)

### 会话自动发布 App

为避免每次 App 构建后登录管理台，可在 Gateway 环境文件中配置独立的 `CETUS_APP_RELEASE_KEY_FILE`。该密钥必须是单个无填充 base64url 编码的 32 字节值，并且不能与 `CETUS_APK_UPLOAD_KEY_FILE` 相同。它只允许 App APK 暂存、清单上传、App 发布和本次发布操作的状态查询，不能撤回版本、发布 Bridge/Gateway 或访问管理台。

本地会话在已经完成 APK 构建、签名和版本检查后运行：

```sh
pnpm release:app --origin https://platform.example.com \
  --apk apps/mobile/android/app/build/outputs/apk/release/app-release.apk \
  --secrets /path/to/release-secrets
```

`CETUS_APP_RELEASE_KEY` 可直接提供发布密钥，也可用 `CETUS_APP_RELEASE_KEY_FILE` 指向本机权限受控的文件。命令复用 `publish.mjs` 生成并自验清单，然后使用同一个 App 发布密钥暂存 APK、上传清单和发布。Gateway 仍执行 APK `versionCode` 递增、清单签名、APK 摘要、二进制版本、Android 证书准入、有效期和 feed CAS。所有重试都复用同一个由 release ID 与 APK 摘要确定的 `operationId`。

命令只在 Gateway 返回 `phase: "reconciled"` 时报告成功。网络响应丢失时按同一个 operation ID 查询，遇到 `unknown`、版本冲突、签名错误、摘要不一致或 feed 冻结会停止，不创建新的发布操作。发布密钥轮换需要替换文件并重启 Gateway，旧密钥不会自动继续有效。

### 用密钥上传 APK

在 `platform-start` 的运行环境设置 `CETUS_APK_UPLOAD_KEY_FILE` 指向服务账号可读的密钥文件。文件仅存放一个 32 字节随机值的无填充 base64url 编码（43 个字符），可用 `node -p "require('node:crypto').randomBytes(32).toString('base64url')"` 生成。生产可放在部署密钥目录中，文件权限设为 `0600` 或等效 ACL。Gateway 在启动时读取文件，轮换后重启服务。省略该环境变量时上传端点关闭。

在已配置 Android SDK 和 Release 签名的 Windows 环境中，从仓库根目录构建并上传。`&&` 仅在构建成功后执行上传。已有签名 APK 时可单独运行 `pnpm release:upload`。CLI 从 APK 读取版本和构建号，计算 SHA-256，通过平台 HTTPS origin 上传原始字节。Gateway 在字节校验通过后自动创建或复用 App 草稿。

```powershell
$env:DSH_REQUIRE_RELEASE_SIGNING = '1'
pnpm build:app && pnpm release:upload --origin https://platform.example.com --apk apps/mobile/android/app/build/outputs/apk/release/app-release.apk
```

CI 从密钥库注入 `CETUS_APK_UPLOAD_KEY`。Windows 本机也可复用当前用户通过 `ConvertFrom-SecureString` 加密的凭据，默认读取 `%LOCALAPPDATA%\Cetus\Credentials\CETUS_APK_UPLOAD_KEY.dpapi`，可用 `--key-file` 覆盖。找不到 Android SDK 的 `aapt2` 时用 `--aapt <可执行文件路径>` 指定。命令核对 Gateway 回执中的版本、构建号、SHA-256 和字节数，再输出草稿 ID。

同一 APK 可安全重试。版本相同但构建号、文件不同，或版本已发布或撤回时，服务返回 `409`。管理员可在未校验的草稿中移除旧 APK 后重传。暂存后的清单上传、校验、发布仍按[管理台流程](#管理台发布与撤回)执行。草稿和 APK 暂存审计使用 `service:apk-upload-key`。旧 CI 可以继续使用按草稿 ID 上传的接口。[上传协议](../shared/protocol.md#4-平台发布管理)

## 发布写者与下载接管

1. 备份原库、TLS 和经批准的只读快照，从实际下载入口记录 origin、SPKI、清单原文摘要、APK SHA-256 和 HEAD/Range 结果。停掉旧写进程、定时任务与直接文件投递，核对容器卷、脚本、SSH/scp 和恢复工具权限。在新发布根只保留一个写者，用旧 token 请求旧写入口核对拒绝及字节摘要。
2. 在独立根 `<data-dir>/release-catalog` 通过管理台上传和校验经批准的制品。延续旧通道时核对旧库最高 `versionCode`。仍有效且可重新验证的原 APK 和精确清单可作为首个 live，也可选递增版本。旧库与发布根独立保留。旧草稿按当前 APK 证书配置重验。发布或在途记录缺 APK 签名准入证据时保持新 App feed 隔离，留存原操作与文件现场。
3. 独立 HTTPS 下载使用 `platform-start --distribution-port <PORT> --distribution-host <ADDRESS> --distribution-cert-file <PEM> --distribution-key-file <PEM>`，地址默认 `127.0.0.1`。如接管已安装 App 的源，维持原 HTTPS 地址和 SPKI，或先完成 App 信任交接。Gateway 使用现有 App 更新公钥，测试可用 `--update-public-key`。发布根绑定公钥指纹，重启保持相同信任。批量分发时核对本节的客户端配额和监听入口聚合预算。[平台 CLI](../../packages/gateway/src/platform-cli.ts) · [当前下载实现](../../packages/gateway/src/platform-release-public.ts)
4. APK 包签名准入需同时设置 `--apk-java-path <绝对路径>`、`--apk-apksigner-jar <绝对路径>`、`--apk-certificate-sha256 <64 位十六进制摘要>`。从批准的同包名安装基线核对证书。使用已验证的 SDK Build Tools 36.0.0 验签器，容器配置及输出兼容性见[容器 APK 签名准入](../../deploy/README.md#容器-apk-签名准入)。当前要求唯一的预期签名证书，使用 v3.1 签名或带 v3 证书轮换谱系的 APK 会被拒绝。更新公钥或 APK 证书发生变更时核对客户端验签与 Android 覆盖安装信任。[APK 签名验证](../../packages/gateway/src/platform-apk-signature.ts)
5. 用实际 App 配置从接管后的地址复查 TLS/SPKI、清单签名、APK SHA-256 和 Range。摘除旧监听后用同一地址核对撤回的两个新请求均为 404，并用原操作 ID 核对已生效的结果。地址、字节、见证或唯一写者无法核实时保留现场并暂停切换。

## 数据与不兼容迁移

| 旧分发数据 | 保留内容 |
| --- | --- |
| `gateway.sqlite` 与 SQLite 同伴文件 | `gateway_id`、更新账本中的精确清单、更新审计、分发迁移标记 |
| `gateway.cert` / `gateway.key` | 现有证书与私钥，用于维持 SPKI |
| `admin.token` | 本机管理 Bearer，重启复用有效凭据 |
| `updates/` | 已发布 APK、精确签名清单和暂存文件 |

首次用新程序写入旧库时，SQLite 事务删除 `device_sessions`、`bindings`、`join_codes`、`devices`、`hosts`、旧中继审计和额外的 `gateway_meta` 项，并记录 `distribution_schema=1`。启动只移除数据根的 `worker.credential` 和 `worker.credential.tmp` 普通文件。旧业务身份与授权随旧表退出服务，平台账号与设备须重新登记。部署前备份一致 SQLite、TLS、凭据与制品。遇非空 WAL 时在备份后受控 checkpoint，避免对只读检查的现场直接做写入。[旧库迁移](../../packages/gateway/src/db.ts) · [凭据维护](../../packages/gateway/src/credentials.ts) · [SQLite 只读检查](../../packages/gateway/src/sqlite-inspect.ts)

### 平台备份与整机迁移

以[部署环境定义](../../deploy/.env.example)为准备份 `platform.sqlite`，使用停服的一致副本或 SQLite 在线备份，并保证 `release-catalog/` 与数据库来自同一一致状态。单独保管平台 Ed25519 私钥、OAuth 凭据、环境文件与 TLS 资产。见证数据库置于独立恢复域，恢复旧授权库时仍使用当代见证高水位。专用账号目录设为 0700，密钥和凭据设为 0600 或等效 ACL。

同一平台迁机时保持 origin、issuer、root 签名 PEM、数据库和独立见证一致。停止旧服务，核对一致快照与 SHA-256 后启动新服务，加载同域 TLS，以 `/login` 和平台 API 检查状态，抽查手机登记、overlay 节点和版本。避免迁移窗口同时运行两套写实例。已核实的持久手机节点仍属原 tailnet，能按库内设备 ID 及登记证据继续清理。更换控制面 origin 需要新平台信任、独立 authority 与见证，并重新登记手机和电脑。[数据库与见证](../../packages/gateway/src/platform-store.ts) · [部署手册](../../deploy/README.md)

### 技能中心

管理员在「服务与资源 → 技能中心」（`/console/skills`）查看当前账号可见的技能。标准模式分为技能目录、候选审核、目标实装、版本与下架、副本与上游。个人技能库分为个人技能库、各电脑同步健康度、冲突与待发布、电脑实装、历史与恢复。管理员身份只额外赋予内置技能维护权。维护者可见授权清单和分发目标，其他可见账号只看到本人的目标与实装记录。[管理台](../../packages/gateway/src/platform-console-skills.ts)沿用同源登录、CSRF 和 [Skill 资源契约](../shared/protocol.md#skill-资源契约)。

1. 按归属筛选，核对稳定 ID、当前发布版、候选及基线。已有发布版时可直接比较。首发通过预览查看新增文件。差异依据清单中的文件摘要，列出路径和增删改，另列脚本、资源、执行端、模型入口、平台、连接器和依赖变化。页面不运行脚本。基线冲突的候选可比较、预览拒绝，或用「预览三方核对发布」查看基线、当前版和候选各自的变化后确认发布。自动发布不处理冲突。
2. 选择「预览发布」「预览拒绝」或展开「授权、目标与发布策略」。配置时填入准确账号 ID、角色和复制权限，主机或节点用目标 ID，节点另需本人 Bot ID 和空间 ID。检查配置前后值及变更摘要，再确认。移除目标会停止该目标继续取得许可，已有目录不会由此自动清理。修订冲突、过期或权限变化时刷新并重新预览。
3. 分开核查编辑修订、期望分发修订与最近成功实装修订。延后和结果未知均不能当作成功。旧回报没有确切分发证据时，历史实装修订显示未知。失败只展示允许的错误码，其他错误统一显示 `install-failed`。授权失效先核对目标身份、账号与策略有效期，冲突时检查版本和依赖。端侧[按分发 ID 复核](../../packages/gateway/src/platform-skill-delivery.ts)不会推进常规游标。失权或已被替换的分发不能借复核获得许可。失败或结果未知的分发仍可复核，用于保留上一可用版本，但不能重新下载。端侧换盘或状态丢失后从游标 0 拉取，当前已实装的分发会重新下发给原目标，只补装一次，实装记录不变。已卸载、已下架的项不会因此重装。
4. 例行策略续期只改变策略修订和有效期，不会让分发失效。账号、端点、授权代次或密钥变化时，原分发显示为 `revoked`，需重新配置目标。按 P1-D 旧绑定写入的分发也显示为 `revoked`，升级后需在本页重新确认目标。
5. 在「版本与下架」打开「历史与恢复」可预览回退到历史版本。回退只改当前指向，以更高分发修订重新下发，安装记录显示「回退」，与安装失败后保留上一版不同。「预览全局下架」列出所有受影响目标，确认后各目标收到移除分发，候选和配置入口隐藏。已下架项显示删除修订，可「预览恢复上架」。在「目标实装」中，「预览本机卸载」只对本账号目标显示。本机卸载后新发布不会再安装到该目标。要解除限制，在「历史与恢复」找到对应记录并点「预览恢复本机安装」。
6. 在「技能目录」中，本账号可见且允许复制的他人技能显示「创建个人副本」。确认来源版本后生成独立 ID 的个人项，不自动安装。在「副本与上游」查看上游状态和本地修改，上游有新版本时可比较、预览忽略本次更新或采用上游。上游撤权后只显示不可访问，不能继续比较。
7. 写入已获回执而刷新失败时保留写入结果，只重新读清单。写入超时或响应丢失后，在原登录会话、原标签页点击「查询原操作」。核对成功后再继续，预览回执不代表已批准。未知时保留操作 ID 并核对审计与当前修订，避免再次提交。撤权后原回执也受当前权限检查。

**个人技能库模式**适合单人使用。以环境变量 `CETUS_SKILL_LIBRARY=1`（也接受 `true`、`yes`）启动 Gateway，默认关闭。此开关不改 `user_version`（增量表 `platform_skill_library_health` 随开库加性创建）。关闭时路由、响应和审核规则不变，关闭后已发布的版本、目标和记录都保留。开启后，本人的个人技能自动发布到本人所有符合主机授权条件的电脑，新电脑在策略回执后补装。主机可经 `library` 通道代表所有者操作并上报脱敏 `library/health` 心跳，约定见[共享协议](../shared/protocol.md#个人技能库模式)。

在「各电脑同步健康度」分栏查看库模式、接管、授权、工具和审批钩子、暂停原因、`nextAction` 及心跳时间。此处只读，不含本机路径、令牌或正文。个人库模式隐藏归属筛选、授权、逐台目标、发布模式、个人副本、上游跟踪和审核拒绝。可按分栏查看种类、版本、电脑实装、冲突、历史回退、下架和恢复。修改种类和冲突处理都先预览后确认，冲突可选「发布本机版」或「保留 Gateway 版」。Bot 和空间仍按 ID 填写。

技能卡片按当前账号关联的电脑展示，优先显示别名，重名时可用 ID 末六位区分。点击名称打开电脑详情，展开「技能与电脑 ID」可查看完整标识。只有电脑回报安装成功且发布 ID 与 Gateway 当前版一致，才显示「与当前版一致」。「无安装记录」表示该电脑没有对应记录，可检查电脑授权和策略回执。修改电脑别名或成员关系后重新加载页面。

只需跨电脑同步时保留「仅电脑」。选「Bot 直接执行」时，指定 Bot 可在节点运行允许模型调用且不含脚本的技能，电脑仍可使用。选「Bot 发起、电脑执行」时，指定 Bot 发起任务，电脑上的 DSH 负责执行。

### Skill 上传存储

[审核与分发](../shared/protocol.md#审核与签名分发)不增加服务端口或迁移版本。发布和下载按摘要重新读取、验长、复核整包及清单和文件树，并在事务提交前核对文件身份。对象丢失、损坏、链接异常时停止相应操作，从配套备份在隔离副本核对，禁止按客户端路径补件。每块读取都会复验整包，应监测磁盘 I/O、证明限流及签名密钥有效期。发布证据的签名密钥过期、撤销或退出受信集合后停止分发，不能手改历史签名。恢复服务前先查原操作回执，`unknown` 需人工核对，禁止批量重推。

平台库同级的 `<数据库文件名>.skills/` 为服务私有目录，使用支持硬链接的同一文件系统。禁止挂到静态下载根。`staging/<uploadId>/` 只用服务端分配的 ID 和字节偏移，`sha256/` 按整包摘要保存已验证的不可覆盖对象。停机备份、恢复时同时保留该目录、平台库及独立见证。文件落盘后通过硬链接原子创建，已有文件须重新验长验摘要。未被候选引用的对象不提供访问，暂不自动回收，运维需监控磁盘余量。

每账号最多 8 个有效上传，每次 30 分钟、最多 1,024 块。包限 8 MiB，文件总计 5 MiB，单文件 1 MiB，清单源 32 KiB，规范清单为请求预留 1 KiB。最多 256 文件，路径最多 240 个 UTF-8 字节和 8 层。重开后按原操作查回执。同偏移重送同块可以补写已预留但缺失的文件，或复核已落盘但未推进的偏移。过期后重新开始。开始上传和提交候选时分批清理已完成或过期的暂存及分块日志，清理失败保留记录待后续重试。不得手工改偏移或覆盖摘要对象。[实现](../../packages/gateway/src/platform-skill-files.ts)

### 回退前检查

1. 隔离远端业务准入和发布写流量，必要时隔离受影响的下载监听。备份 DSH 工程、会话、平台库、见证与发布根，保留原操作和文件现场。
2. 在停机副本核查 `PRAGMA user_version`、主机已应用修订、控制游标、撤销高水位、见证和签名 issuer。普通平台 schema 为 24，已完成受管任务登记的平台为 25，独立见证 schema 为 2。启动时可迁移通过结构和见证校验的平台库 1–23。v21 新增 [Skill 元数据表](../../packages/gateway/src/platform-skill-schema.ts)，v22 增加分块日志及过期索引，v23 增加删除修订表、下架与忽略上游字段，并重建安装表以允许 `removed`。缺少对应版本要求的表或列会拒绝打开。升级前成对备份平台库与见证，先在隔离副本验证。v24 新增[五张环境表](../../packages/gateway/src/platform-environment-schema.ts)，旧程序不能打开 v24。[初始化表](../../packages/gateway/src/platform-environment-setup-schema.ts) `platform_environment_setup_runs` 在打开 v24 或 v25 库时加性创建，并补齐缺失的列。[空间策略表](#空间资源策略)也随开库创建。两者不单独升版，关闭 Bridge 预览不会阻止 Gateway 开库变更。回退前先取消或等待各 run 结束，停用 Bridge 的初始化预览，并与平台库同批备份。回退至 v23 时先停止环境轮询并核对升级后的配置、授权及撤销变化，恢复升级前同批平台数据、技能文件与见证。备份之后的环境配置和观测不会保留，须重新核对授权。禁止手改版本号。回退到 P1-E 程序前须恢复升级前成对备份的 v22 库与见证，并先核对其后产生的卸载、下架、回退和恢复记录，按需在恢复后的库上重新操作，避免已卸载或已下架项重新下发。回退程序必须支持当前 schema 并通过见证校验；校验失败或高水位不明时保持远程关闭，按需重建信任并重新登记、授权。[平台存储](../../packages/gateway/src/platform-store.ts)

   在停机副本上分别打开平台库和同批见证库，只读核对版本。P1-H 与 P2 的隔离联验已覆盖 v24 → v23。旧程序拒开 v24，仅恢复平台库会触发 `trust/rollback`，同批恢复平台库、技能文件和见证后可以重开。演练中，升级后被禁用的技能在恢复旧备份后又可下载，重施禁用才恢复拒绝。因此必须先隔离入口，逐项重施备份后的撤权、禁用和下架，验证拒绝结果后再放流。该演练未覆盖 v25 和新增空间、初始化数据，部署前须按实际版本另验。下方另列 v24 → v22 演练。

   ```sql
   PRAGMA user_version;  -- 普通平台库 24，受管任务登记后 25，恢复 P1-H 后 23，恢复 P1-E 后 22，见证库始终为 2
   -- 以下三条 SELECT 仅在 v23 及以上平台库执行
   SELECT skill_id, mode, scope FROM platform_skill_removals WHERE restored_at IS NULL ORDER BY revision;
   SELECT count(*) FROM platform_skills WHERE retired_revision IS NOT NULL;
   SELECT action, count(*) FROM platform_skill_deliveries WHERE action IN ('rollback','remove') GROUP BY action;
   ```

   前三项列出 v22 无法表达的本机卸载、下架和回退与移除分发。恢复 v22 备份后，P1-E 程序没有移除分发：本机卸载改为从目标中去掉该主机，下架改为清空目标。已执行移除的端侧保留墓碑，恢复后的 Gateway 不会让它们重新出现，但其他主机仍按 v22 状态运行。见证必须与平台库同批恢复，只恢复平台库时 v22 程序以 `trust/rollback` 拒绝启动。[回退演练](../../tools/bridge-probe/p1g-acceptance.test.mjs)已在隔离环境中覆盖以下过程：P1-E 程序发布 → 成对备份 → 当前程序就地升级到 v24 并执行本机卸载 → 只读核对 → P1-E 程序拒绝打开 v24 → 只恢复平台库被拒 → 成对恢复后由 P1-E 程序重新配置目标并发布新版本。
3. 按原操作 ID 对账未知控制或发布结果，核对确切 ACK、本机围栏、会话 ACL 及实际 live 摘要。恢复旧分发监听时仅使用经批准、摘要明确且在有效期内的快照，避开已撤回版本。无法证明时维持暂停，或按当前流程发布更高 `versionCode` 的修复版本。恢复后重复匿名下载和权限检查。

## 本人研发环境

从个人中心进入 `/me/environments`。在模板页填写逻辑项目、版本族、平台和附加检查。4.5.x 样本勾选 Poetry，5.3.x 勾选 uv，按项目选择私有依赖、测试配置和测试库。主机页选择本人已获批独占主机，登记架构、本机根引用、工作树根引用和并发上限，写入上限不得超过总并发。此处不执行排队或加锁。

项目页绑定模板、主机、注册工作区 ID、仓库摘要、根引用和运行方式。多候选时核对版本与工作区，切换默认项前取消原默认。将实例 ID 用于[端侧映射](../bridge/development.md#环境检测)。主机和项目页可查看来源、时间、环境修订、各动作缺项和处理建议。换盘或换源时先重新确认实际身份，禁止直接更新指纹绕过检查。历史检测仅供参考。联络中断或 Gateway 重启后，等待各实例重新探测再刷新核对。共享模板涉及失权主机时整次保存被拒绝，核对授权或为仍有权限的实例另建模板。[协议与状态](../shared/protocol.md#环境检测)

保存或初始化冲突时先重读。无能力回显的网关错误、断线或回执丢失时，保留原操作 ID，从原登录、原对象「查询原操作」。核对动作、主机、实例、运行号和最新状态。只有页面允许且原请求仍可用时才按原参数重试。切到其他实例不会带过去待重试的写入。历史可加载更早记录或按完整运行号查询。[回执字段](../shared/platform.md#个人研发环境)

**初始化。** 项目卡片的「初始化」按钮只列出该实例可用的配方和范围。填写目标相对路径生成计划后，等待主机预览，核对来源、版本、资源、磁盘、人工项、不适用项、回退边界和阻断风险，逐项确认需确认风险，选择 10、30 或 60 分钟有效期再批准。主机只能预览、预览超过十分钟、主机曾离线或 Gateway 重启后需要重新预览。修改模板、主机或实例会作废未开始的 run，须重新生成计划。已开始的 run 可申请取消，待主机回执后才完成。当前 Bridge 生产接线只预览。离线或时间未知时保留占用，审批过期也不解锁。本人须在原主机重新联网后刷新，核对主机、实例、运行号和修订，在[本机核实入口](../bridge/development.md#环境初始化)检查并封存。刷新后仅在证据有效时显示结清按钮，确认后允许重新预览。管理员无代办权。封存后不得继续或回退旧执行，证据失效或回执丢失时重新核实，主机丢失时保持阻断。[协议与状态](../shared/protocol.md#环境初始化)

**回执容量。** `platform_environment_operations` 目前持续保留原操作回执。按每实例每分钟一条成功报告，全年约 52.56 万条。使用相同表和主键结构的 5 万条合成 SQLite 样本平均约 548 字节，估算每实例每年约 275 MiB，另计 WAL 和备份。集成前评估存储预算。建议长期保留配置保存回执，单独评估报告回执 30 天的对账窗口、时间索引和分批回收。该策略尚未启用，禁止直接清表。未来回收后仍须通过当前计划、修订及序号拒绝旧报告。

## 控制面历史维护

平台每 10 分钟按表各扫描至多 128 条历史，并尝试 `PRAGMA incremental_vacuum(128)`。未启用增量回收的 SQLite 库会复用空页，文件大小可能不变。每台主机默认保留最近 50 条 ACK 和 30 天内的全部 ACK，两个集合取并集。`CETUS_CONTROL_KEEP_ACKS` 和 `CETUS_CONTROL_KEEP_DAYS` 接受正整数，命令行的 `--keep-acks` 和 `--keep-days` 只覆盖本次运行。

未确认、`unknown`、游标未消费、当前及更高修订、撤销关联、缺少可信时间或无法解析的记录均保留。旧策略仅在同一主机和修订没有剩余投递时删除。仅回收对应策略和投递均已清除、已过期且验签通过的 `host-policy` 信封。主机状态、原操作、平台审计和见证高水位不参与裁剪。历史操作可按原 ID 查状态，投递详情只显示仍保留的回执，缺失时请核对 `control.ack` 审计事件。[裁剪实现](../../packages/gateway/src/platform-maintenance.ts) · [副本回归](../../packages/gateway/test/platform-maintenance.test.mjs)

从仓库根目录构建 Gateway，按[平台备份与整机迁移](#平台备份与整机迁移)准备独立、同代、已关闭的主库与见证副本。以下示例仅指向演练副本，origin 须与原库一致。先校准系统时钟，确认两库使用默认回滚日志模式，维护命令会拒绝 WAL 模式，避免只读检查创建伴随文件。预演只读打开两库，`removed` 是三张表各自预计移除的行数。若 schema、issuer、origin 或两库代次不匹配，先停止并调查，禁止手改见证。

```powershell
$copy = '.tmp/control-drill/authority'
$copyWitness = '.tmp/control-drill/witness/witness.sqlite'
$origin = 'https://platform.example.com'
$params = @('--data-dir', $copy, '--witness', $copyWitness, '--origin', $origin, '--target', 'control', '--keep-acks', '50', '--keep-days', '30')
node packages/gateway/lib/cli.js platform-maintain @params --dry-run
```

核对预计行数后可用 `--execute` 在单个事务中裁剪。需要缩小文件时，先停止平台及其他写者，保留完整备份，确保数据库所在卷的可用空间至少为主库大小的两倍。以下命令同时执行裁剪和停服压缩。新版平台监听期间持有 `platform.sqlite.service.sqlite` 锁，禁止手动删除锁文件。旧版进程仍须另行确认已停止。

```powershell
node packages/gateway/lib/cli.js platform-maintain @params --execute --offline --vacuum
node packages/gateway/lib/cli.js platform-maintain @params --dry-run
node packages/gateway/lib/cli.js platform-status --data-dir $copy
```

对比 `before` 与 `after` 的各表行数、总页数、空闲页数及文件字节数。确认 `integrity` 为 `ok`、`foreignKeyErrors` 为 0、审计行数不变、第二次预演无新增候选。`VACUUM` 在裁剪提交后执行，若压缩失败，先复查库状态和剩余空间再重试。副本重启后抽查原操作、轮询、ACK 对账及授权，再安排正式维护窗口。若结果不符，保持入口关闭，按[回退前检查](#回退前检查)处理，勿单独回滚见证。

### 本机废弃发布草稿

停止持有发布目录的写者，备份平台数据和发布目录。以平台专用本机账号执行，使用[公网平台控制面](#公网平台控制面)中的 `$authority`、`$witness`、`$origin`，从管理台核对草稿 ID 和当前修订后替换示例值。若已固定自定义更新公钥，传入相同的 `--update-public-key`。

```powershell
node packages/gateway/lib/cli.js platform-discard-draft --data-dir $authority --witness $witness --origin $origin --release-id 'release_00000000-0000-4000-8000-000000000000' --expected-revision 1 --execute
```

此命令使用常规发布写事务，会推进授权库和见证代次。仅允许废弃修订匹配且没有在途操作的未发布草稿，成功后回收无引用的暂存文件并以 `local:operator` 记录 `release/draft-discarded`。修订冲突时重新核对草稿，禁止直接删除文件或改表。
