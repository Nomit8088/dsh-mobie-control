# Gateway 变更记录

模块 tag 使用 `gateway/v<version>`。版本源见 [package.json](package.json)。

## Unreleased

- CET-077 统一工作台独立租约与合并建连请求的签发及记账，保留旧响应格式。统一节点策略与目录能力投影，节点上报时保留既有模型分配。

- CET-076 将 Bridge 草稿、离线验签和[升级中心](../../docs/gateway/operations.md#升级中心和离线登记)的宿主目标限定为 DSH `0.4.0-rc.1`。旧目标退出候选，原签名可查，已发布记录可撤回。恢复时拒绝切换到旧目标或未签名的包，已切换的操作仅补结算。已用隔离库验证旧记录、在途恢复及管理台提示，未部署。
- CET-046 按节点的 `knowledgeHub` 报告开放 Obsidian 管理和写入授权。降级时签名只保留旧节点可识别的读与同步动作。网关不保存仓库地址、访问令牌或笔记。
- CET-028 更新[网页管理台](../../docs/gateway/operations.md#管理设备与账号)的访客入口、个人空间和管理页面。增加快捷查找、窄屏抽屉、表格分页、深浅色及大字号。按账号、主机和节点定位详情，保留键盘路径与原有深链。
- 通知通道核对电脑范围与三类事件，修复只改名扩大范围、纯 Bot 或群聊配置无法保存的问题。补充换钥审批、账号停用、历史 Bot 绑定、拓扑与 NAS 影响核对，区分控制、派发和独立审核修订。
- 新增只读控制投递与[研发环境回执](../../docs/shared/platform.md#个人研发环境)查询。区分技能写入和刷新结果、分发冻结、单节点人工结案以及撤销后的签发能力。保留 Bridge 本机确认和 Gateway 只读升级状态。[兼容说明](../../docs/shared/compatibility.md#网页管理台兼容性)

- CET-075 在「Bot 与节点」提供[独立本地审核](../../docs/gateway/operations.md#独立本地审核)的模型选择、启停、授权和状态诊断。新增独立报告、签名策略与回执核对。旧节点按原契约同步，默认关闭。
- 新增默认关闭的 [Bot 可选 Tailnet 入口](../../docs/gateway/operations.md#bot-可选-tailnet-入口)。`CETUS_BOT_TAILNET_ROUTES` 按已审核节点及密钥配置带 SPKI 指纹的 WSS 地址。仅向已入网且显式请求的获授权手机返回候选路径，保留原公网绑定、旧版响应和数据库版本。已验证本地协议与回环连接，真实 Tailnet 和设备待验。
- 升级中心新增 [Bridge 本机确认指引](../../docs/gateway/operations.md#bridge-本机确认升级)，区分版本登记、最近联系和运行观测时间。候选版本比较仅供核对，Git 来源、实际安装及业务恢复仍需在目标主机验证。
- 修复代理声称未执行却携带实际版本、镜像、构建或健康证据时错误解除升级锁的问题。有效签名的矛盾回报进入 `unknown` 并留存冲突证据，须人工核查结案后才能重新预检。
- 增加管理员升级中心、Bot Runtime 版本库存和独立持钥观测。App 沿用原 Feed，Bridge 保持只读观测，Gateway 仅展示运行版本与信任状态。
- 支持[单节点升级](../../docs/gateway/operations.md#bot-单节点升级)的代理审批与撤销、预检和密码确认、`bot-upgrade-intent` 签发、拉取后取消确认、阶段审计和双端证据结算。超时或证据冲突锁定目标，管理员核查后凭新观测、证据摘要和密码结案。真实节点升级与回滚待验。
- 发布目录兼容 v24/v25，新增 Bot Runtime 和 Bridge/Bot 离线清单准入。App 发布后释放无引用暂存，默认保留 live 与最近两版历史 APK，新增受审计的整份草稿废弃。
- 从未发布的失败候选废弃后释放版本和 APK 文件名，回收无引用的已物化 APK，保留原操作凭证。Bridge 空能力清单支持省略字段或显式空数组，验签仍使用原文。
- 新增控制面三表定期裁剪、只读预演和停服压缩，回收投递明细后保留原操作及审计。参见[维护指南](../../docs/gateway/operations.md#控制面历史维护)。

- CET-058 / CET-059 支持个人技能库模式主机健康心跳与管理台展示：新增增量表 `platform_skill_library_health`（不升 `user_version`）、`POST /api/v1/bridge/resources/skills/library/health`（服务端时间戳落库，关闭模式时与未知路径一致），在库模式开启且携带 `x-cetus-skill-library` 时于 `app`/`admin` `list` 按当前 `platform_fixed_claims` 返回脱敏 `hostsHealth` 并结合实时 `deliveryBinding` 投影失效主机的 `revoked: true` 状态；管理台 `/console/skills` 库模式精简视图顶部新增只读「各电脑同步健康度」面板（对齐全部 25 个 `nextAction` 文案、覆盖冲突/心跳超时状态及 `permission/denied` 清理，无内嵌文本合并器）。已重建 `lib/`；未部署。

- 管理员可在账号「Bot 权限」查看和修改每台已授权电脑的[派发策略](../../docs/gateway/operations.md#派发前配置与旧版兼容)，查看主机确认状态。默认支持新版派发配置并兼容旧派发。管理 API 和表单校验授权及策略版本，变更写入审计。

- CET-055 新增 `platform_bot_dsh_config_policies` 加性表（不升库版本）与 `POST /api/v1/bot-nodes/dsh-config-leases` 配对签发接口：同一授权快照签发绑定 `pairedLeaseId`/`pairedLeaseDigest`/`route`/`botId`/`policyRevision` 的 `bot-dsh-lease` 与 `bot-dsh-config-lease`；在 DB 记录或已应用授权任一为 `mandatory: true` 时拒绝裸租约，防止策略回滚 ACK 前绕过。

- CET-054、CET-056 为独立待办增加[事件流能力协商](../../docs/shared/platform.md#独立审批事件)。鉴权、在线推送、重放及撤销按订阅端能力隔离，不向旧推送通道发送此类待办。

- 多端消息通知与实时送达（CET-19 / CET-20）：
  - 新增 `GET /api/v1/app/events` 统一轻量事件流（`app-events/v1`，禁 URL query 令牌、首帧 `event/auth`、`afterSeq` 游标补拉、500 条 / 15 分钟窗口、撤权即时 `4403` 断流）与 Bot 群聊推送端点（`/api/v1/bot-nodes/group-push/events`、`/api/v1/app/bot-group-push/{preferences,status}`、`bge_/bgd_/bgs_` 及群 `resolve` 坐标）。
  - 扩展账号级 Webhook 通知桥支持 Bot 独立筛选（`includeBots` / `botKinds`）与个人群/多人协作群（`includeGroups` / `groupKinds`）：`platform_push_webhooks` 加性新增 4 个可空列（旧库 `NULL` 沿用兼容规则，`toView` 省略未显式设置字段），加性建表 `platform_bot_group_webhook_deliveries`；全部 6 通道严守零正文脱敏（个人群固定「个人群聊」、协作群排除发送者并逐一复核 `active` 成员资格、退群/解散/撤销即时作废）；共用每通道 20 次/分钟预算，`whenOfflineOnly` 叠加 `appEvents.hasOnlineAppStream`。

- Bot DSH lease 增加当前 Gateway `policyRevision`。Timeline scope digest 可据此在 Bridge 与 Runtime 重新核对策略修订，旧 lease 在策略修订变化后 fail-closed。

- 新增独立 `CETUS_APP_RELEASE_KEY_FILE` 与 App 自动发布 API。会话可使用 `pnpm release:app` 完成 APK 暂存、清单上传、校验和发布，密钥不能操作撤回、Bridge、Gateway 或其他管理台功能。发布响应丢失时按同一 `operationId` 查询，只有 `reconciled` 才报告成功。

- 补充 [Bot–Bridge–DSH 接入规范](../../docs/shared/bot-bridge-extension.md)，记录 Gateway 对账号、Bot、主机授权、策略修订和 lease 的接入边界。

- 现有 Bot 通知接口按当前登记和订阅修订支持阶段、关注、结果三类提醒，保留旧偏好。发布与点击解析均核对授权。

## 0.2.0 · 2026-12-18

- Bot 与节点页用清单展示能力和权限，用进度条展示 Token 和 Bot 配额。签名页集中展示健康状态和两域密钥。两页在窄屏按记录纵向排列。

- 管理台按账号或节点分页查看 Bot，取消最近 512 条的展示限制，分栏核对权限、模型和用量。签名页标明全站影响，提前轮换与紧急撤销默认收起，撤销时需主动选择密钥。

- 个人技能库按电脑别名或名称列出安装记录，标明版本是否一致和无记录的电脑，并随种类选择解释执行位置。

- 增加初始化占用及最后联系展示、已签名原机封存证据和本人结清。旧回执与缺日志取消不能释放占用。[初始化协议](../../docs/shared/protocol.md#环境初始化)

- 支持按主机证明协商的只读控制 WebSocket，保留 HTTPS 长轮询和独立 ACK。新增[管理员控制通道指标](../../docs/gateway/operations.md#控制通道诊断)，反向代理仅为专用路径放行升级。

- 修复 P8 初始化报告重放：同 operationId 的 `report` 重放仍返回同一回执，但 `control` 按当前投递、绑定代次、审批时效、取消与配置重新判定，不再沿用历史 `continue` 值。[协议](../../docs/shared/protocol.md#环境初始化)

- 主机登记与任务租约随共享协议接受可选只读方法 `task/pending`、`task/export/list`、`task/export/chunk`。Gateway 不读取正文；旧版 Gateway 以 HTTP 400 拒绝时 Bridge 去掉这些方法重新登记。

- 新增 P8 环境初始化：本人管理台生成具名配方计划，主机只读预览后逐项确认风险并限时批准，按主机签名下发 `host-environment-setup`，保存步骤回执并支持取消。在 v24/v25 平台库加性创建 `platform_environment_setup_runs`，不改变库版本。当前 Bridge 仅支持预览，报告 `executor: disabled` 时管理台不能批准执行。[协议](../../docs/shared/protocol.md#环境初始化)

- 新增 P6、P7 空间资源策略：`POST /api/v1/app/bot-spaces/list|policy`（registered App）与 `POST /api/v1/resources/spaces/policy`（Web 会话），仅本人个人 Bot 可配置，管理员只能收窄；仅对上报 `spaces: true` 的节点在签名策略附加 `spaces` 段。附加表加性创建，库版本不变。[运维](../../docs/gateway/operations.md#空间资源策略)

- 新增独立任务目录和短租约签名。满足固定所有者与策略生效条件后首次显式登记受管端点会升级到平台 v25，并永久拒签该主机的旧 Bot 租约。

- 环境模板保存和重试复核所有关联主机授权。联络中断或 Gateway 重启后，每个实例需重新探测，管理台同时按联络和观测期限失效。
- 新增本人研发环境管理台、按主机签名配置、检测回执和授权摘要。平台库 v24，见证 v2，回退需要升级前成对备份。

- 个人技能库模式下，凭据键后面是变量、调用、环境变量引用或占位符时不再拒收，带 `.example`、`.sample`、`.template` 的示例文件可使用受限名称；字面值、私钥和已知令牌前缀照旧拒收。

- 技能描述上限放宽到 1024 个字符。

- 技能包格式接受顶层 `README.md` 与 `agents/`、`assets/` 目录。个人技能库模式下接受内容里的本机路径，执行端含 `bot` 的技能仍按严格规则拒绝。

- 新增个人技能库模式，环境变量 `CETUS_SKILL_LIBRARY=1` 开启，默认关闭，关闭时路由、响应和审核规则不变。开启后本人个人技能自动发布到本人所有符合主机授权条件的电脑，主机策略回执和计划时补齐新电脑；内容与当前版相同的上传直接视为已同步。主机经 `library` 通道代表所有者查看、预览、处理冲突、回退、下架和恢复；新增改种类 `kind` 与节点只读 `inventory`；回显 `x-cetus-skill-library`。管理台切换为精简技能库视图。数据库保持 v23。用临时 SQLite、HTTPS 与 Chromium 验证。

- 端侧换盘或状态丢失后可补装。游标 0 的计划会把当前已实装的分发重新下发给原目标，原目标可重新下载同一版本并再次回报。已卸载、已下架、失败和结果未知的分发不重发。schema 与线格式不变。[回退前检查](../../docs/gateway/operations.md#回退前检查)补充 v23 只读核对和成对恢复步骤，并在隔离环境中演练 v23 → v22 回退。

- 平台库升到 v23，见证保持 2。新增技能[生命周期操作](../../docs/shared/protocol.md#生命周期操作)：复制为个人副本并跟踪上游、回退到历史版本、本机卸载、全局下架和恢复，均经预览确认并留下删除修订。冲突候选可在三方核对后确认发布。移除通过签名的 `remove` 分发下发，旧回报、旧回执和缓存许可不能复活已卸载或已下架项。管理台增加对应入口。主机上传已有技能时可不带编辑修订，仍按基线判定冲突。用临时 SQLite、HTTPS 与 Chromium 验证。[回退前检查](../../docs/gateway/operations.md#回退前检查)

- 分发的授权绑定改为只含账号、端点、授权代次与密钥，例行策略续期不再使已安装技能失效。按 P1-D 旧绑定写入的分发需重新配置目标。按分发 ID 复查也接受失败或结果未知的分发，用于保留上一版，下载仍只开放待发项。受控包校验移至共享协议包，供 Bridge 与 Bot Runtime 复用。[兼容](../../docs/shared/compatibility.md)

- 新增[技能中心](../../docs/gateway/operations.md#技能中心)。管理员可按权比较候选、预览确认发布或拒绝、配置授权和目标、核对实装与原操作回执。主机和节点可按分发 ID 复核许可。沿用平台库 v22 和见证 v2。用临时 SQLite、HTTPS 与 Chromium 验证管理流程，未操作生产服务。

- 接通 [Skill 审核与签名分发](../../docs/shared/protocol.md#审核与签名分发)。手机与管理台可按权查询、预览、审核、配置。主机和节点按独立游标拉取定向许可、分块读取已发布制品并回报，支持重启后按原操作对账。沿用平台库 v22、见证 v2。已用合成包和临时 HTTPS 验证，未接管宿主目录。

- 平台库经 v21 的 Skill 元数据、授权与回执升级到 v22 分块日志，见证保持 2。接通[受控包与 HTTPS 上传](../../docs/shared/protocol.md#skill-资源契约)，支持重开续传、按摘要存储、待审或冲突候选。[回退前检查](../../docs/gateway/operations.md#回退前检查)

- 验证与运维文档更新。Bot 逐机授权测试在删除临时目录前关闭平台服务，避免 Windows 下 SQLite 文件占用。校正[回退检查](../../docs/gateway/operations.md#回退前检查)中的平台库与见证版本。本次未变更数据库或授权接口。

- 个人 Bot 和账号头像接口接受奶龙、Gemini、Grok 与呆猫预设。同步个人 Bot 时请使用对应的 App 和 Bot Runtime。[升级兼容](../../docs/shared/compatibility.md#宿主能力与可选扩展)

- SQLite schema 20 新增 `platform_account_avatars`。App 设备证明接口 `POST /api/v1/app/profile/avatar` 设置或清除自己的头像（预设 Bot 形象之一，或最多 48,000 字符的 JPEG/PNG/WebP data URI，核对开头字节），`POST /api/v1/app/accounts/avatar` 读取本人或同一有效协作群成员的头像，其他情况统一返回 `404 resource/not-found`。资料接口形状不变。[账号头像](../../docs/shared/platform.md#账号头像)

## 0.1.0 · 2026-12-09

- SQLite schema 19 无损新增多人群、成员、Bot 和邀请表。启用 `multiUserGroups` 的账号可用设备证明建群、邀请、加入及取得群专用租约。权限变化与群退役排入限制性签名策略。管理台支持脱敏群清单与解散。[控制面](../../docs/shared/platform.md#多人协作群控制面)

- Phase 3 Bot 调度 DSH 主机（SQLite schema 18，自 17 无损新增 `platform_bot_dsh_endpoints` 与 `platform_bot_host_grants`）。账号权限新增 `dshDispatch`，只对上报 `capabilities.dshDispatch` 的节点签发。新增 App 设备证明接口 `GET /api/v1/app/bot-dsh/hosts`、`POST /api/v1/app/bot-dsh/grants`（CAS）和节点证明接口 `POST /api/v1/bot-nodes/dsh-leases`，签发最长 25 秒的 `bot-dsh-lease`。授权只能由主机的 `exclusive` 固定 owner 本人开启，管理员可在账号详情撤销，但不能代为开启。权限、所有权或节点变化时自动撤销并推进代次。签名策略只在存在授权时附带 `botHostGrants` / `dshHosts`。`dsh` 域旧 leaf 钥缺少新 purpose 时，规划器自动补签带该 purpose 的新 leaf 钥。[平台协议](../../docs/shared/platform.md#bot--dsh-逐机调度授权)

- Phase 2 在 SQLite schema 17 上扩展 Bot 账号权限与节点报告。账号详情与管理 API 增加 `enterpriseConnectors`、`intranetConnectors`，节点报告与「Bot 与节点」支持 GitLab、CTeam 和 Obsidian 能力。签名策略仅向已上报 Phase 2 能力字段的节点下发已开启的新权限。连接凭据和操作由 Bot 节点处理。[平台接口](../../docs/shared/platform.md#应用连接器与节点边界)
- 新增 Admin 专属 Mac mini 电脑控制权限门控（`permissions.computer?: boolean`，无破坏性 Schema 迁移，兼容 Schema 17）：`POST /api/v1/admin/bot-accounts/<accountId>` 与账号详情「Bot 权限」表单仅在目标账号为 `admin` 且节点上报 `capabilities.computer === true` 时显示并允许开启「电脑控制（仅 Admin）」，非管理员账号一律拒绝（`403 permission/denied`）；未开启时在 `BotNodePolicySnapshot` 序列化中省略该字段。[Mac 电脑控制设计](../../docs/bot/mac-computer.md)
- 彻底剥离 Gateway 侧 GitHub App 连接器逻辑（SQLite schema 升级至 17，迁移自动删除 `platform_connections`、`platform_connection_attempts` 与 `platform_connection_grants` 表）：移除 `/api/v1/app/connections`、`/api/v1/connectors/github/callback`、`/api/v1/bot-nodes/connections/search` 及 `CETUS_GITHUB_APP_*` / `CETUS_CONNECTOR_ENCRYPTION_KEY_FILE` 配置；保留账号级 `accountPolicy.permissions.connectors` 总开关，所有应用连接器（GitHub `gh` CLI、Google、飞书、企业微信）与自定义远程 MCP 统一迁至 Bot 节点侧运行。[连接器边界](../../docs/gateway/operations.md#应用连接器架构说明) · [Bot 连接器架构](../../docs/bot/architecture.md#11-连接应用)
- 重构 Gateway Bot 治理为账号级权限、模型池分配与 UTC 配额管理（SQLite schema 升级至 16）：
  - 移除静态官方 Bot 目录、模板表（`platform_bot_personal_nodes` / `platform_bot_personal_accounts`）与 `bot.grant.set`，全部远程 Bot 均由用户自建。
  - 新增 `platform_bot_node_catalogs`、`platform_bot_account_policies`、`platform_bot_account_usage` 表及 `POST /api/v1/bot-nodes/usage`、`GET/POST /api/v1/admin/bot-accounts/<accountId>`；节点经 `POST /api/v1/bot-nodes/report` 上报物理能力与可用模型池（支持 Magpie `/v1/models` 自动发现与静态元数据合并），经 `/usage` 上报按 UTC 00:00 重置的脱敏账号日用量。
  - 重构 `/console/bots` 与账号详情「Bot 权限」表单：支持按账号分配托管节点、启停开关、自建开关与名额（1–32）、功能权限（`search`/`browser`/`schedules`/`connectors`）、节点模型池勾选与默认模型、每日 Token/回合/搜索/浏览器/定时任务配额，展示今日 UTC 用量进度，并支持停用与重新启用单只用户 Bot；GitHub 连接器改为按 `permissions.connectors` 判定。[管理台说明](../../docs/gateway/operations.md#个人-bot-管理) · [平台接口](../../docs/shared/platform.md#独立-bot-控制面与-botv1)

- 重构 Gateway Web 控制台交互与授权工作流（保持既有安全边界、SQLite Schema 与线协议零破坏）：
  - **工作台首页与清晰导航**：管理员根入口 `/` 默认进入「运行概览」工作台，新增 3 步快速上手指南与可操作待办中心（支持一键批准/拒绝待审手机、电脑和 Bot 节点，或直达未绑定电脑向导）；侧栏收敛为「工作台 / 用户与终端 / 电脑与 AI 资产 / 系统运维 / 个人空间」，原「设备」页专注「手机登记」（去重电脑列表），新增独立「NAS 共享目录」（`/console/nas`），并将「拓扑关系」（`/console/relationships`）明确定位为辅助可视化视图且补齐不可连线原因说明。
  - **统一设备状态机与防误触**：将「审核 × 访问状态」双下拉框收敛为单轨状态与一键按钮（批准接入 / 拒绝 / 暂停访问 / 恢复使用），把不可逆的「永久吊销」及「签发密码重置码 / 重新签发激活码」统一收进二次确认折叠区。
  - **5-Tab 账号权限中心与原地操作回执**：重构账号详情页，移除常驻半屏重命名大卡片与冗余顶栏按钮，提供「资料与安全 / 手机登记 / DSH 电脑 / Bot 权限 / NAS 与资源」5 个交互标签页；凭据签发与控制操作通过白名单 `returnTo` 留在当前页展示回执，CSP 放行同源 `connect-src 'self'` 以支持前端自动轮询 `/api/v1/admin/operations/<opId>` 并在电脑确认生效后自动刷新。
  - **DSH 4 步接入向导、连通性自检与 Bot 多账号抽屉**：DSH 电脑首次接入提供 4 步向导（批准 → 固定所有者整域认领 → 自动轮询策略并衔接所有者成员资格 → 就地放行手机），内置连通性自检清单并在非共享生产实例隐藏无关共享区块；官方 Bot 目录点击「管理授权」就地打开多账号授权抽屉（`/console/bots/<nodeId>/<botId>`）。
  - **全局可读性提升**：前端自动将 `<time>` 格式化为浏览器本地时间与相对时间（悬停保留精确 UTC）；审计日志解析账号/电脑/手机/NAS 名称与中文动作名并提供下拉快捷筛选及关键词过滤；版本发布草稿表单按产品动态显隐字段并提供结构化制品输入与中文错误提示。[管理设备与账号](../../docs/gateway/operations.md#管理设备与账号)
- 修复 `platform-start` 拒绝四项 HTTP 超时参数的问题。CLI 和部署入口共用选项定义和校验，部署新增 `CETUS_PLATFORM_HEADERS_TIMEOUT_MS`，四项超时默认值保持原值。[配置说明](../../docs/gateway/operations.md#平台-http-超时)
- 平台 APK 下载采用逐客户端与逐监听入口两级限流。同机 Caddy 从连接对端生成匿名下载配额键，独立 HTTPS 分发监听按自己的传输对端计数。定制反代需同步更新 APK 路由配置。[部署说明](../../deploy/README.md#公网-https-与平台配置)
- DSH 和 Bot 的账号级 Webhook 共享通道发送预算、重试与熔断状态。因额度不足延迟的投递保留剩余发送次数。两类事件各自复核授权并记录投递结果。[推送运维](../../docs/gateway/operations.md#独立推送)
- 移除旧 APK 发布账本的激活与停用写方法，保留旧库迁移、历史查询和旧写路由的 `410` 回执。[旧快照](../../docs/gateway/operations.md#apk-分发与旧快照)
- 移除不再签发的 `bot/keyset-upgrade-required` 错误码（协议常量 `BOT_KEYSET_UPGRADE_REQUIRED_CODE` 一并删除）。它只用于 schema 15 之前独立 Bot keyset 尚未激活的情况。
- 修复 schema 15 迁移后 Bot 节点和 DSH 实例在旧策略到期前无法使用：迁移清空签名缓存后，节点和实例手里的策略仍由旧密钥签名，新信任下无法验证，Bot 报 `authority/unavailable`（fresh signed node policy unavailable）。现在控制轮询发现当前策略在签名缓存中缺失时，立即按新 leaf 钥重签一版，不再等到旧策略到期。
- （历史变更，已由上方 schema 17 迁出 Gateway）应用连接曾短暂在 Gateway 接入 GitHub App 用户授权；现已彻底剥离至 Bot 节点 `gh` CLI。[连接器架构](../../docs/gateway/operations.md#应用连接器架构说明)

- 平台签名信任重做（SQLite schema 15，原库就地迁移）：`--signing-key-file` 改为 root，只签 keyset 文档与 root 轮换声明；`dsh`、`bot` 两域 leaf 钥由规划器自动生成、提前 24 小时预发布、14 天签名期、3 天重叠切换并自动退役，私钥以 root 派生密钥加密落库；keyset 文档每小时重签、72 小时新鲜期，签发不再要求文档覆盖对象全寿命，消除每份 7 天 keyset 最后 24 小时停发电脑租约（`503 authority/unavailable`）的问题。`GET /api/v1/trust/keys` 改为返回 root 签名的 `{keyset, rootChain}`，移除 `/api/v1/trust/bot-keys`、`platform-publish-keyset`、`platform-bot-init-keyset`、`platform-bot-publish-keyset` 与 `bot/keyset-upgrade-required`；新增 `platform-trust-status`、`platform-trust-rotate`、`platform-trust-revoke`、`platform-trust-root-rotate`。签名不可用返回 `503 authority/signing-unavailable`（带 `reason` 与 `Retry-After`）。新增管理员页面“签名与信任”（`/console/trust`，含重签、运行规划器、提前轮换和需重新输入密码的紧急撤销）、运行概览横幅、无需登录的 `GET /healthz/trust` 与仅发给管理员 Webhook 的 `system/trust` 提醒。迁移保留账号、实例、登记和 `platformId`，删除旧 keyset 表并清空签名对象缓存。[签名信任运维](../../docs/gateway/operations.md#签名信任运维) · [平台协议](../../docs/shared/platform.md#签名信任与密钥轮换)
- Gateway Web 控制台 UI/UX 全面升级并新增 `/console/bots`（「Bot 与节点」）资产目录页：视觉体系收敛为与 Cetus App 同源的中性灰阶骨架 + Cetus 青主强调色，原生支持 `prefers-color-scheme: dark` 深浅色自动适配与顶栏手动切换；侧栏按「控制中心 / 资产目录 / 分发与追溯」3 组收敛，移动端（`≤ 768px`）切换为固定顶栏 + 原生 `<dialog>` 侧边抽屉与 `44px` 触控热区；新增 `/console/bots` 统一查看 Bot 容器节点状态、官方 Bot 目录及个人 Bot 自建配额总览，支持节点一键批准接入与二次确认停用；账号关系页新增账号快捷筛选、Bot 视图个人 Bot 配额状态条；运行概览去大 Hero 并补齐待审核 Bot 节点统计；一次性激活码/重置码支持一键复制反馈，Webhook 通道卡片补齐网格样式与删除二次确认，版本发布草稿表单与个人中心登录会话默认折叠，全程保持纯 SSR + 严格 CSP 哈希约束。
- 个人 Bot 自建（M4.5，SQLite schema 升级至 13，兼容 v11/v12 无损迁移）：新增账号级自建资格与节点模板分配、个人 Bot 归属/状态/操作账本表，以及 `GET /api/v1/app/bots/personal`、`POST /api/v1/app/bots/personal/operations`、`POST /api/v1/bot-nodes/personal/sync`。创建使用幂等 `operationId`，节点回执后才建立所有者 `BotGrant` 并进入 `ready`；个人 Bot 只对所有者可见，关系画布不可再分发。管理台账号详情新增「个人 Bot」区，可设置名额与模板、关闭自建资格、停用单只 Bot。节点全量目录仍只含静态 Bot，个人目录由 ACK 写入；每节点 256 只上限与账号日用量池共同执行。[平台接口](../../docs/shared/platform.md#独立-bot-控制面与-botv1) · [管理台](../../docs/gateway/operations.md#个人-bot-管理)
- 独立 Bot 运行时控制面与零正文推送（M3，SQLite schema 升级至 12，兼容 v11 无损迁移）：新增独立 Bot 节点、Bot 定义目录、账号级 `BotGrant`、策略/操作账本、控制 outbox 与 Bot 推送投递表；新增独立密钥集端点 `GET /api/v1/trust/bot-keys` 及 `platform-bot-init-keyset` / `platform-bot-publish-keyset` 平滑启用与轮换 CLI（存量库未激活 Bot keyset 时返回 `503 bot/keyset-upgrade-required`，不影响既有 DSH 业务）；新增节点接口 `/api/v1/bot-nodes/{register,report,control,control-acks,push/recipients,push/events}` 与 App 接口 `GET /api/v1/app/bots`、`POST /api/v1/bot-connect`（复用 `lease-request` PoP 签发 `BotBinding + BotLease + presence`）及 `/api/v1/app/bot-push/{status,preferences,resolve}`；管理台关系画布接入 Bot 节点审核、Bot 目录查看与账号 Bot 授权连线；FCM 与 Webhook 复用现有通道与 SSRF 防护并严格隔离 `bpe_`/`bpd_`/`bps_` 标识，全程零正文泄露。[独立 Bot 控制面](../../docs/shared/platform.md#独立-bot-控制面与-botv1) · [Bot 架构](../../docs/bot/architecture.md)
- 新增批量建连预检接口 `POST /api/v1/business-connect`（沿用 `lease-request` 持钥证明与原有成员/手机授权/策略/租约账本校验，未放宽任何安全检查），单次请求原子返回 `{ schemaVersion: 1, binding, lease, presence }` 并压缩 App 冷启动与重连 RTT；拒绝对齐 `/api/v1/business-leases` 的结构化 `reason`（防未知宿主枚举）。[平台接口](../../docs/shared/platform.md#http-与持钥证明)
- 新增非 FCM 离线提醒通道（轻量 Webhook 通知桥），SQLite schema 升级至 11（兼容 1–10 迁移）：支持飞书、企业微信、钉钉、Bark、Gotify 与通用 Webhook，提供账号级配置、电脑/事件筛选、在线抑制、冷却与「试发测试提醒」；沿用 `push/v1` 事件去重、短期授权证据、会话 ACL 与撤销围栏，严格只发送脱敏提醒；内置 SSRF/DNS 重绑定防护（强制公网 HTTPS、禁私网/回环/Tailscale IP、禁 3xx、限响应体积与超时）、URL/密钥脱敏、指数退避重试与 5 次失败自动熔断；新增 Web 后台 `/me/webhooks` 与 `/api/v1/me/webhooks*`、App 持钥接口 `/api/v1/app/push/webhooks*` 及 `X-Platform-Push-Version: 2` 多 provider 能力协商（旧客户端向后兼容）。可通过 `CETUS_WEBHOOK_PUSH_DISABLED=1` 全局关闭。[独立推送运维](../../docs/gateway/operations.md#独立推送)
- 拆分 `platform-control.ts`（抽出 `platform-control-helpers.ts`、`platform-control-policy.ts`），保持既有导出与行为不变；清理发行版测试夹具中的 `mobile/v2` 引用（保留拒绝验证）。
- 重做账号关系画布与实例权限侧栏，明确设备审核、成员资格、手机授权和 Bridge 同步状态。重复提交相同审核决定不会再推进修订。 [管理设备与账号](../../docs/gateway/operations.md#管理设备与账号)
- 按签名密钥和信任清单期限生成实例策略。旧版已排队、仍有效且从未签名或发出的策略按原操作和修订重新界定期限，恢复 Bridge 投递。 [实例业务启用条件](../../docs/gateway/operations.md#实例业务启用条件)

- 新增账号关系画布、按接收方筛选的拖拽托盘和就地审核回执。个人中心和 App API 支持本人改名及改密。 [管理指南](../../docs/gateway/operations.md#管理设备与账号)
- SQLite schema 10 为 NAS 共享目录记录独立账号授权及多实例读取路径。托管 Bridge 按当前实例、设备租约和新鲜读取上报核对每次访问。 [NAS 共享目录](../../docs/gateway/operations.md#nas-共享目录)

- App 电脑列表可选择同时获取当前账号内的电脑在线状态，复用 Bridge 签名联系记录和 60 秒在线窗口。旧 App 继续收到原列表数组。[平台接口](../../docs/shared/platform.md#http-与持钥证明)

- Gateway 容器镜像提供 OpenJDK 17。App 发布通过只读卷加载 Android SDK Build Tools 36.0.0 的 `apksigner.jar`，部署手册记录了版本要求、配置和验证步骤。[容器 APK 签名准入](../../deploy/README.md#容器-apk-签名准入)

- 可选 FCM 独立推送支持设备持钥通道登记、逐电脑偏好、宿主签名收件证据、有界 SQLite 投递账本和点击目标核对。默认关闭，由配置启用。

- Gateway 可通过 `CETUS_APK_UPLOAD_KEY_FILE` 启用独立 Bearer 上传。`pnpm release:upload` 从本地 APK 提取版本和构建号，Gateway 校验摘要后自动创建或复用 App 草稿并暂存文件。按草稿 ID 上传的旧接口继续可用。[配置与调用](../../docs/gateway/operations.md#用密钥上传-apk)

- App 的 overlay 挑战可携带自身 `registrationId`。此前 `/api/v1/overlay/enroll` 与 `/api/v1/overlay/nodes` 沿用 `app-register` 用途却按其它 `app-register` 接口要求 `registrationId` 为空，真机在身份上下文里带上登记 id 时挑战一律返回 400 `request/invalid`，登记永远到不了 `enroll`，`platform_overlay_nodes` 与 `platform_overlay_outbox` 保持空表、手机侧无限重试。现在两条 overlay 路径在无宿主（`hostId` 为空）时允许该字段；账号、设备、批准与启用状态仍由处理函数复核。见[手机 overlay 登记与撤销](../../docs/gateway/operations.md#手机-overlay-登记与撤销)。

- 管理台使用 App 原版鲸鱼娘 SVG，更新导航、概览、表格和详情布局。设备、账号和实例列表支持搜索与重命名入口。平台 SQLite schema 8 持久化手机登记的显示名称及修改审计。见[管理设备与账号](../../docs/gateway/operations.md#管理设备与账号)。

- 手机 overlay 归属核实改为 hostname + `tag:phone`，不再依赖云端自定义姿态属性 `custom:cetusEnrollment`。该属性需要付费 Tailscale 套餐，Free tailnet 在创建带 `nodeAttributes` 的 key 时返回 403 `feature not available on current billing plan`，使登记一律落到 `overlay/unavailable`。Gateway 仍按登记 id 派生唯一 hostname `cetus-phone-<suffix>` 并以仅含 `tag:phone` 的预授权 key 签发，收到上报时核对非外部设备、唯一 `tag:phone` 标签与 hostname 一致。OAuth client 不再需要 `devices:posture_attributes` 权限。见[手机 overlay 登记与撤销](../../docs/gateway/operations.md#手机-overlay-登记与撤销)。

- 平台 HTTP 超时拆分为独立可配的 headers/request/upload/download 四个预算（`CETUS_PLATFORM_REQUEST_TIMEOUT_MS`、`CETUS_PLATFORM_UPLOAD_TIMEOUT_MS`、`CETUS_PLATFORM_DOWNLOAD_TIMEOUT_MS`）。上传与下载各自独立默认 600000ms（10 分钟），其余控制面整请求接收默认 35000ms，解决大 APK 上传在 35 秒内传不完而超时的问题。见[部署手册](../../deploy/README.md)。

- 平台 schema 7 持久化手机 overlay 签发与撤销任务，按云端签发属性核实节点归属。管理台展示登记与清理状态；停用账号或手机后立即拒绝新授权，云端删除失败可跨重启重试。见[手机 overlay 登记与撤销](../../docs/gateway/operations.md#手机-overlay-登记与撤销)。
- 管理台与平台 API 共用公网 HTTPS origin。systemd 和 Compose 使用统一平台入口及 Caddy 反代，Cloud OAuth 按审核登记代发手机 key 并跟踪节点撤销。

- 平台 CLI 与账号控制面使用统一公网 HTTPS 域名规则。同机反代保留 `Host`，平台上游监听 IPv4 loopback，Web CSRF 校验完整 origin。

- 管理导航使用「DSH 实例」。管理员可按实例设置显示名称，方便区分多台电脑或同一电脑上的多套 DSH。
- 管理台采用中文侧栏导航，实例详情按概况、成员与手机、扩展接入及操作记录分组。管理员可针对具体资源逐账号授权、撤销并查看原操作的宿主确认，账号详情支持反查。平台数据库 schema 5 保存资源登记身份及授权历史。见[管理实例与扩展接入](../../docs/gateway/operations.md#管理实例与扩展接入)。

- 阶段 E 增加 Web 概览、审核与授权详情、逐宿主控制结果、审计和个人中心。逐登录撤销支持原交付 ID、签名 ACK 结果摘要和逐主机历史。手机审批和撤销保持实际 actor 与受影响账号可查。控制和库存共用主机的 60 秒签名联系窗口，安装版本及最后报告时间独立显示。
- 增加三产品版本目录、App 签名清单与 APK 上传、不可变目标和只读分发。App 校验要求实际二进制 `android:versionCode`、Android SDK 包签名验证与预期证书。发布根绑定更新公钥。发布与撤回使用 feed CAS、SQLite 操作账本及 live 摘要恢复，暂时不可读保留原 ID。停用旧 Bearer 发布写入。账号手机和主机版本库存以签名身份登记，平台数据库升级到 schema 4。见[管理台发布与撤回](../../docs/gateway/operations.md#管理台发布与撤回)。

- 阶段 D 增加共享名单在线核验及短期签名回执、限时未归属元数据和管理员首次分配 CAS。Gateway 核对当前实例、账号、登录和手机资格。会话 ACL、历史、正文与文件均由 Bridge 管理。共享和双向转换的生产准入仍受 A05 约束。见[共享会话契约](../../docs/shared/platform.md#共享会话与原操作)。

### 阶段 C 固定 owner 首次独享（工作区交付，隔离实现）

- 新增整域认领：管理员通过 `POST /api/v1/admin/control-operations` 的顶层 JSON `fixed-owner.claim` 显式确认 `all-existing-history-and-future-desktop-business`；认领绑定 hostId、domainId、owner 与 operationId，已有 applied 模式、重复认领、第二域或换主均拒绝。固定域快照携带 `fixedOwnerDomainId`，Bridge 只在该值与本机认领一致时提交模式。
- 固定域注册支持可选 `fixedOwnerDomainId` 与 `endpoint`（wss、Tailnet、精确 `/mobile/v3`、标准 base64 32 字节 pin），其余注册键仍精确；仅 endpoint 无 domain 拒绝。
- 有整域认领的 host 在 `GET /api/v1/bridge/control` 额外得到 `fixedOwnerCheckpoint`（domainId/ownerId/policyRevision/controlCursor）与 `phoneBindings`（当前已应用策略中 owner 的 enabled 手机授权，按 registrationId 排序）。
- 新增 `POST /api/v1/business-bindings`：在管理员整域认领、host 处于 exclusive、已应用策略匹配且尚在有效期内时，由中心派生 `PlatformBusinessBinding`（`bindingId` 用共享协议 7 元组 SHA-256 前 32 位）。证明 purpose 暂复用 `lease-request`，待 protocol 增加独立 purpose 后切换。
- 平台 SQLite schema 升 `user_version=2`，新增 `platform_fixed_hosts` 与 `platform_fixed_claims`；v1 打开即事务迁移，v2 缺表、application_id 不符与未来版本拒绝。未做跨进程迁移竞态测试。
- 新增平台固定域测试 6 项与 HTTP 认领正反例；gateway 全量回归覆盖既有分发、控制、存储与更新路径。真实 bridge/设备端到端与生产部署未执行，C20 仍待验。

### 阶段 C 独立复核整改（C-02/C-10）

- 模式投递携带中心已签名的完整 `host-policy` 提案快照；宿主 ACK 确认的就是该冻结提案，中心持久化后才以确认结果应答。由于同一 `${hostId}:${policyRevision}` 不能以不同字节重签，取消了原 B-01 在 ACK 时重建合并快照的做法：与在途模式操作交叉的限制性控制改以各自更高的 `policyRevision` 投递，残留窗口内中心继续按实时登录撤销/成员/手机授权表拒绝新租约。见[策略、租约与控制同步](../../docs/shared/platform.md#策略租约与控制同步)。
- `POST /api/v1/business-leases` 的成员与手机授权拒绝附带结构化 `reason`（`missing-member` / `missing-phone-grant`），未知宿主与缺成员返回相同原因以防枚举，其他路径与错误响应不扩张字段。

### 阶段 B Gateway 平台控制面（已通过 2026-11-18 整改复核，保留首次不通过历史）

- 修复在途模式 ACK 因后续注销或停用推进期望修订而阻塞逐主机 outbox 的问题。已确认策略仍受当前停用与撤销约束。管理控制 API 统一拒绝多余和只读的顶层字段。

- 新增独立平台 SQLite schema、读写前版本检查、事务审计与回退见证。显式 `platform-*` CLI 提供初始化、启动、首管引导、恢复、只读检查与签名 keyset 发布。见证数据库必须保留在授权数据库的恢复域之外。
- 新增本机首管和恢复、一次性激活/重置、Argon2id 口令、持久限流、受最后管理员约束的最小 Web 管理入口，以及绑定设备持钥证明的 App 登录与刷新服务端。
- 新增实例和手机登记审核、中心成员/手机授权状态、签名时间与 keyset、租约和逐登录撤销事务，以及控制账本、outbox、轮询与 ACK 对账。初始模式、模式转换及依赖授权在正式能力启用前保持阻断。签发与持久 ACK 的正向中心测试使用隔离主机夹具。
- Gateway 测试覆盖 SQLite 未来 schema 拒绝、并发首管、回退见证和提交故障、Web 权限、App 持钥及刷新轮换、中心撤销和 ACK。真实 Android/Serve 及完整宿主 authority 仍分别受 A-04/A-05 约束。

### Gateway 缩减为 APK 分发服务

- 公开服务仅保留 `/health`、签名 APK 清单和 GET/HEAD/单段 Range 下载；移除手机认证、主机登记、绑定/吊销、uplink/connect 中继及所有 WebSocket upgrade，旧路径返回 404。
- 本机管理面保留现有 Bearer、updates 流式上传、签名/哈希校验、激活/停用/删除、发布账本及分发审计；health/status 改为分发状态，不再报告 relay 连接数。
- 分发模式 CLI 保留 `start`、`status`、`audit`；删除旧凭据与登记/吊销命令、relay 配置/类型/导出及 WebSocket 依赖。
- SQLite 启动迁移在事务内删除旧 hosts/devices/bindings/device_sessions/join_codes 表及身份审计/元数据，保留 Gateway ID、更新审计与 `update_releases` 的清单原始字节；失败回滚且重开幂等。
- 启动仅清理数据根目录的 `worker.credential` 和同名 `.tmp`，不递归、不跟随符号链接；复用现有 `admin.token`、TLS 证书/私钥和 updates 文件。
- 保留更新上传/激活/Range/签名回归，新增临时旧库迁移、事务回滚、凭据清理边界、TLS/admin 身份复用及旧 HTTP/WSS/CLI 拒绝测试；未执行生产迁移或部署。

### 仓库治理

- 建立独立发布/版本检查入口，保留与包版本一致的 `GATEWAY_VERSION`。
- 按当前源码重建 lib，包含先前未同步的 relay 帧预算和背压产物；没有新增对应业务逻辑。
- 当前运维说明明确凭据正常重启复用，以及 CLI 落库与管理 HTTP 在线断链的差异。

### 初始分发能力基线

- 自托管 Node.js + SQLite APK 分发服务，公开 HTTPS 和独立本机管理监听器。
- admin Bearer 与 TLS 身份持久化，公开更新接口独立限速。
- 签名 APK 公开只读分发、单段 Range 下载，以及本机管理面的流式上传、哈希/清单检查、原子激活和发布账本。
- 分发状态、发布审计及旧中继数据库的事务迁移。
- 建立模块 README、运维文档和独立变更记录。

当前实现见[源码地图](../../docs/gateway/README.md)及[运维指南](../../docs/gateway/operations.md)。
