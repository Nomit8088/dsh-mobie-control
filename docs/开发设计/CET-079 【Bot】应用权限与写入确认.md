# CET-079 【Bot】应用权限与写入确认

> 2026-12-29 需求修订。托管应用连接统一按账号共享，移除单只 Bot 的应用级和服务级开关。下文涉及单独关闭、恢复、成员反查及例外持久化的内容仅为原设计，已由[现行权限契约](../shared/protocol.md#cet-079-统一应用权限与授权变更)和[升级说明](../../deploy/bot-runtime/README.md#节点侧应用连接器与自定义远程-mcp)取代。账号下既有和新建 Bot 均沿用同一服务权限，写入仍须按动作确认。

2026-12-28 · 产品行为及日历原型已确认。设计基线为 [master 54552208](https://github.com/Nomit8088/dsh-mobie-control/tree/54552208fe60b1c15ec21374ea5f6651ce2e0f01)。下文保留设计时的接口建议、估算和验收清单。2026-12-29 已完成实现和本地自动化验证，实际契约见[共享协议](../shared/protocol.md#cet-079-统一应用权限与授权变更)，现场待验项见[功能现状](../shared/feature-matrix.md#cet-079-应用权限与写入确认)。

## 需求功能简述

用户从日程助手 A 连接 Google Calendar，选择「仅查看主日历」。研发助手 B 和以后新建的旅行助手 C 立即跟随。三只 Bot 均不能读取 Gmail、访问 Drive 或修改日程。用户单独关闭 B，再将主日历改为「修改前询问」，只有 A、C 能提出修改，每次都要本人确认。删除仍然关闭。

**本次确认取代[原卡](https://app.notion.com/p/443fec54979f81bfa87fd13ce6f05bb9)及[明细](https://app.notion.com/p/443fec54979f8168b472e1ddd43c7bcf)中的三项早期约定。** 同账号、同托管节点下有使用资格的现有及新建 Bot 默认共享已选服务。全局入口无需挑选 Bot。开发期各端同步升级，取消旧数据迁移、重选向导和多版本共存工作。新版运行期间的撤权、重连、进程重启和在途操作仍须安全。

首批涉及 Google 三服务、QQ 邮箱、GitHub、飞书、企业微信和用户远程 MCP。先验证主日历从连接到写入查证的完整流程。GitLab、CTeam、Obsidian 与 Notion 用于复用和隔离回归。保持现有知识库、电脑派发、公共搜索与托管外的权限边界。关联[产品成熟度提升专项](https://app.notion.com/p/443fec54979f81aa8cb1f062787c1975)。

## 详细设计

#### 关键模块的细节设计(表结构说明/数据字典等)

**1. 用户从哪里操作**

| 入口 | 主操作和反馈 | 异常与取消 |
| --- | --- | --- |
| 私聊引导 | 在原消息下显示应用、账号或待登录、资源、仅查看、所有现有和未来 Bot、已保留的例外。点击「连接 Google 日历」只申请日历。已连接时复用现有凭据 | 若仅本 Bot 被关闭，进入「恢复此 Bot」，禁止重新登录绕过。取消回到原话题，保留草稿，不自动执行原写入 |
| 全局「连接应用」 | 先标明账号和节点。沿用活动或首个可用 Bot 通道。按服务展示上游已连接、Cetus 已开放、可用 Bot 数和单独关闭名单。应用详情可反查各 Bot | 无合格通道时提示节点不可用，不能改投其他节点。读取失败显示待核实，不显示已断开 |
| Bot 设置 | 按当前 Bot 查看服务和实际范围。只有「跟随账号」和「单独关闭」。账号级调整另行跳转，标明影响所有 Bot | 重新启用前展示当前账号范围，尤其是关闭期间新增的动作。已关闭项不因扩权自动恢复 |
| 服务详情 | 主日历提供「不允许、仅查看、修改前询问」。后者开放创建和修改。删除单列，默认关。个人群聊和定时简报各有只读开关，默认关 | 降为仅查看时同步关闭删除，停用服务时清空动作和场景。重开从仅查看开始，保留 Bot 例外 |
| 变更预览 | 按变化项显示前后范围、第三方新增请求、实际资源、跟随与例外、受影响审批及已知任务。首次简单连接卡直接承担预览，避免两张同义确认卡 | 页面、身份、目标或修订变化即废弃旧预览。动态自然语言任务无法精确统计时显示「可能受影响」，不承诺精确数 |
| 操作卡 | 目标、改动前后、影响、风险和完整详情可核对。按钮用「确认修改一次」「确认发送」「确认删除」和「拒绝」。决定和执行结果分列 | 详情不完整、过期、失权或已在另一设备决定后禁用同意。未知仅给「核实原操作」。已失权仅留脱敏状态，隐藏详情 |

沿用[连接应用](../../apps/mobile/src/screens/AppConnectionsScreen.tsx)、[现有视觉规范](../app/ui-style.md)、[审批显示逻辑](../../apps/mobile/src/chat/private-approval.ts)。首次连接、共享与例外、扩大权限、写入确认、撤权失效、丢回执六条原型路径均须可达。底部主操作固定，最小触控区 44 dp。时区、收件人及风险文字允许换行。原型中的重置、模拟故障和角色切换仅供评审。

**2. 谁决定可以执行什么**

| 层次 | 责任和已有入口 | 本次改动 |
| --- | --- | --- |
| Gateway | [账号权限投影](../../packages/gateway/src/platform-bot-policy.ts)、[空间策略](../../packages/gateway/src/platform-bot-spaces.ts)决定账号、Bot 使用资格及资源上限 | 首期沿用 `connectors`、企业和内网开关、现有 Bot 代次与空间类别。无新增凭据表、连接器管理路由、逐 Bot 下发清单或第二份业务授权 |
| 协议 | [Bot 方法注册和精确解码](../../packages/mobile-protocol/src/bot-frames.ts)、[字段检查](../../packages/mobile-protocol/src/bot-fields.ts)、[私聊契约](../../packages/mobile-protocol/src/bot-private.ts) | 增加一个授权管理方法、失效事件和对应能力。审批沿用原卡和原决定号 |
| Runtime | [准入](../../packages/bot-runtime/src/admission.ts)、[连接服务分发](../../packages/bot-runtime/src/transport.ts)、[账本](../../packages/bot-runtime/src/ledger.ts) | 维护唯一服务策略和例外。按真实主体生成两个查询视图。复核第三方证据、资源、场景、动作与执行许可。统一登记、失效和回执 |
| App | [BotStore](../../apps/mobile/src/store/bot-store.ts) 已有前后核权、回执和代次隔离 | 复用校验，增加账号级预览、两个视图和失效响应。只保存操作坐标，不保存第三方凭据、完整审批正文或可复用写许可 |
| 个人直连 | [个人 RPC 白名单](../../packages/mobile-protocol/src/personal-rpc.ts)、[独立 Bot 文本引擎](../../packages/bot-runtime/src/engine/personal-text.ts) | 两条路径都不协商新能力，不初始化托管凭据。工作台会话仍按宿主原授权运行。以后可复用动作表和预览展示，身份与数据保持分离 |

以上保留 [CET-077 已完成的校验与调度治理](../shared/feature-matrix.md#cet-077-跨模块治理)。只在当前[工具装配](../../packages/bot-runtime/src/engine/connector-tools.ts)、[动作筛选](../../packages/bot-runtime/src/engine/action-tools.ts)、[执行包装](../../packages/bot-runtime/src/engine/turn-capabilities.ts)和各家实际出站入口共用同一判定。自然语言意图只筛选候选工具。静态回退、动态发现、快捷操作、Skills、模型构造参数和缓存命中均不得放宽权限。

**3. 共享和隔离边界**

1. 服务策略归属于平台、来源、节点、Cetus 账号及具体连接。首连仅开放用户点选的服务和资源。不生成 A、B、C 三份许可。没有服务策略时拒绝。存在有效策略且没有单独关闭项时，符合当前账号授权的 Bot 自动跟随。其他账号即便共享同一 Bot，也只能使用自己的连接。
2. 单 Bot 关闭按稳定 Bot ID 记录，不能只匹配当前 `botGrant` 代次。Bot 授权代次仍用于拒绝旧请求。改名不变，同名新 ID 按新建处理，相同 ID 恢复使用时继续遵守关闭项。关闭应用对某只 Bot 的访问要覆盖随后增加的服务。单服务恢复不能跨过整应用关闭项。
3. 账号页显示该账号的服务上限。Bot 页显示单独限制和当前可用性。具体话题再取[签名空间限制](../../packages/bot-runtime/src/engine/space-tools.ts)交集。协商空间后的未分配交互话题继续禁用私有连接器，无空间能力的普通私聊仍核账号及服务。空间绑定 Google 大类不自动开放邮箱和云盘。保留知识库空间禁通用 MCP 的限制。
4. [本人单账号群](../../packages/bot-runtime/src/engine/group-orchestrator.ts)须开启对应服务的个人群开关，逐个核对实际发言 Bot，只读。多账号群继续仅用原公共工具。严禁用群主通道代替发言 Bot，不能借接力、摘要或引用把 A 的工具结果交给已关闭的 B。群聊开关不改变多账号群和知识库边界。
5. [定时执行主体](../../packages/bot-runtime/src/app-connector-access.ts)每次触发重新检查任务归属、账号、Bot、配额、空间、连接与服务开关。已绑定空间再取交集。无空间的调度也必须显式允许简报。当前允许的 Google、QQ 只开放获准读动作。CLI、用户 MCP、所有应用写入、审批入口始终不装配。保留其他既有只读来源。禁止借审批或切换工具恢复写入。失权来源停止获取，简报明确标出缺项，不能把读取失败解释为日程为空。依赖全部失效时提示需处理，保留任务配置。

**4. 按适配器落实能力**

将 `bot_google_workspace` 限为只读，写动作拆到单次审批工具。邮箱、CLI、MCP 的混合入口也要在执行前分开读写，原入口不再直接执行写操作。空间内仍按现有规则要求 CLI 和 MCP 同时具备空间 `read` 和 `write` 才能挂载。挂载后逐动作取服务策略交集，空间允许写入也不能跳过审批。

每个适配器在代码中声明有限动作、对应第三方证据、可限定的资源、读写类别、允许场景、预览和查证方式。只给已实现并验证的动作显示开关。资源限制在检索、分页、直接按 ID 读取、写前读取、写入和结果返回都生效。无法证明目标在范围内时拒绝，不先拉取全量再交给模型过滤。

| 应用 | 最小申请与资源 | Cetus 动作与限制 | 审批或结果重点 |
| --- | --- | --- | --- |
| [Calendar](../../packages/bot-runtime/src/google-api.ts) | 仅 `primary`。身份 `openid email`，读优先 `calendar.events.owned.readonly`，写 `calendar.events.owned`。不静默改为全部日历 | `search/read`、`create_event/update_event`、独立 `delete_event`。其他日历和无法确定范围的重复事件不提交 | 见下文首批闭环。上游管理范围包含删除，Cetus 删除仍默认关 |
| Gmail | `gmail.readonly`、`gmail.send`、`gmail.compose` 按需申请。仅当前邮箱 | `search/read`、`create_draft`、`send` 分别控制。允许只发不读。申请草稿所带发送范围不自动解锁发信 | 发件账号、收件人、抄送、密送、主题、完整正文与回复目标。按消息或草稿 ID 核实。无读取资格不为查证增加读权 |
| Drive | 现有全盘读取须明示 `drive.readonly`。应用创建或用户已选择的文件才可用 `drive.file`，无选择器时不承诺任意文件可用 | `search/read`、`create_file/update_file`。绑定允许的文件或父目录，禁止仅靠名称或路径前缀。范围和目标版本不可核实时不开更新 | 展示位置、文件名、覆盖差异及分享影响。用文件 ID、版本与内容证据核对 |
| [QQ 邮箱](../../packages/bot-runtime/src/mail-connections.ts) | 一账号一邮箱槽。授权码可能包含收发，IMAP 通过不能证明 SMTP 可用 | 读用 `EXAMINE` 和 `BODY.PEEK`。分开草稿、已读状态、发信、删除。绑定文件夹、UIDVALIDITY 和 UID。禁止用目录级 `EXPUNGE` 承诺单封删除，缺精确能力禁用 | 发信明确展示收件人及正文。SMTP 接受仅说明已接受，响应丢失保留未知。状态修改要核原邮件身份 |
| [GitHub](../../packages/bot-runtime/src/cli-connections.ts) | 设备码或 PAT，列出已核实的仓库和账号。说明当前 `gh --insecure-storage` 落盘方式，隔离目录不得进入模型、备份明文导出或日志 | 先固定仓库、Issue、PR 的 `list/view` 模板，再逐项开放可准确解析的创建、评论或发布。原始 `api`、任意工作流和通配参数不能作为通用写入口 | 展示仓库、对象、分支、受众及正文。可用对象 ID 再查。换账号或工具版本后复核模板 |
| 飞书 | 按日历、文档、消息申请实际支持的 scope。绑定租户、应用和执行身份 | 先支持日程、云盘搜索、消息搜索。发消息或发布另行审批，禁止由模型切换执行身份。部分授权只显示已核实能力 | 确认实际会话、文档、接收方及外发内容。按消息或文档 ID 查证 |
| 企业微信 | 扫码后核企业和机器人身份，无法取得 scope 时明确标注未知 | 文档搜索先行，写动作必须能固定目标、参数和影响。禁用无法核实发送范围的命令 | 展示企业、群或接收人及内容。无可靠回执时待核实 |
| [远程 MCP](../../packages/bot-runtime/src/mcp-connections.ts) | 每个服务独立，保留 OAuth、Bearer、请求头和无认证。移除未选范围时拼接全部 `scopesSupported` 的行为 | 服务 ID、规范 URL、本地审核的工具名与参数形状、规则版本共同匹配。发现目录和远端提示不能授权。写需保留精确原指令匹配并增加人工确认。无可信资源限制或读写混用则不挂载 | 说明实际目标与影响。无可靠预览禁写，缺服务端凭证保留未知。服务端或规则改变使旧工具和旧卡失效 |

Google 需要保留返回的原始范围及其动作映射。首连、追加授权、刷新三条路径均按实际证据计算。只读令牌不能暴露写工具，仅发送令牌不能读信。增加服务时只申请本次所需增量，保留先前已同意范围需在预览中展示。若授权方要求重新申请并集，只能包含用户仍保留的服务及本次变更。旧刷新令牌不得与未核实的新权限拼接。上游额外授予的范围只作展示。刷新没有返回范围时仅沿用可证明同一授权链的旧证据，首次缺证据或主体不匹配不激活。无法细分的授权码或 CLI 先说明限制，再由本地固定动作收窄，能力未知不等于全部可用。

**上游参考**　[日历范围](https://developers.google.cn/workspace/calendar/api/auth?hl=zh-cn)、[日历资源版本](https://developers.google.cn/workspace/calendar/api/guides/version-resources?hl=zh-cn)、[Gmail](https://developers.google.cn/workspace/gmail/api/auth/scopes?hl=zh-cn)、[Drive](https://developers.google.cn/workspace/drive/api/guides/api-specific-auth?hl=zh-cn)、[GitHub CLI](https://cli.github.com/manual/gh_auth_login)、[飞书 CLI](https://github.com/larksuite/cli/blob/v1.0.100/README.zh.md)、[企业微信 CLI](https://github.com/WecomTeam/wecom-cli/blob/main/docs/cli-reference.md)。各厂商的最终同意页、租户能力、镜像实际 CLI 版本和错误语义须在授权测试环境逐项核实。

**对照连接器**　[GitLab 写操作](../../packages/bot-runtime/src/capabilities/app-connections.ts)复用读写分离和单次审批，只有满足条件的[私聊议题评论](../../packages/bot-runtime/src/private-gitlab.ts)具备现成的独立查证链路。CTeam 继续只读并要求企业权限。旧 Obsidian 保留既有连接级策略，本次不扩大其自动写入范围，手动同步可能推送提交，不能列为纯读模板。[专属知识库](../../packages/bot-runtime/src/knowledge-service.ts)保留 Bot、库、空间、根页面及管理权限制，复用 [Notion 模板确认](../../packages/bot-runtime/src/knowledge-notion.ts)的目标版本复核。Notion MCP 只按远程 MCP 规则处理。首批外的连接器不自动改成账号级共享，也不新开放写操作。

#### 模型设计

**存储选择。** 在 Runtime 现有 SQLite 账本中增加服务策略、例外及授权操作回执。继续使用 [Google](../../packages/bot-runtime/src/google-store.ts)、[邮箱](../../packages/bot-runtime/src/mail-store.ts)、[CLI](../../packages/bot-runtime/src/cli-store.ts)、[MCP](../../packages/bot-runtime/src/mcp-store.ts)各自的凭据存储。授权管理和外部业务写入分别使用不同的操作记录，避免把「同意获取写权限」误用作「批准这次写入」。不增加权限服务或独立数据库。

```mermaid
erDiagram
    CONNECTION ||--o{ CONNECTOR_SERVICE : "服务策略"
    CONNECTION ||--o{ CONNECTOR_EXCEPTION : "单独关闭"
    CONNECTION ||--o{ CONNECTOR_CHANGE : "授权操作"
    PRIVATE_OPERATION ||--o{ PRIVATE_CARD : "审批"
    PRIVATE_CARD ||--o{ PRIVATE_DECISION : "决定记录"
    CONNECTOR_SERVICE |o..o{ PRIVATE_CARD : "绑定授权快照"
    CONNECTION {
        TEXT slotKey PK "连接槽"
        TEXT generation "连接身份"
        INTEGER revision "设置修订"
    }
    CONNECTOR_SERVICE {
        TEXT slotKey PK
        TEXT service PK
        INTEGER rev "服务修订"
        TEXT sealed "策略密文"
    }
    CONNECTOR_EXCEPTION {
        TEXT slotKey PK
        TEXT service PK
        TEXT botId PK
        INTEGER rev "例外修订"
        INTEGER blocked "是否关闭"
    }
    CONNECTOR_CHANGE {
        TEXT ownerKey PK
        TEXT operationId PK
        TEXT slotKey FK
        TEXT digest "请求摘要"
        TEXT state "结果"
    }
    PRIVATE_OPERATION {
        TEXT turn_id PK
        TEXT operation_id UK
    }
    PRIVATE_CARD {
        TEXT confirm_id PK
        TEXT turn_id FK
        TEXT tool_call_id
        TEXT body
    }
    PRIVATE_DECISION {
        TEXT bot_id PK
        TEXT account_id PK
        TEXT op PK
        TEXT confirm_id FK
    }
```

图中 `CONNECTION` 是原有连接记录的逻辑视图。私聊卡按快照关联，不给历史卡增加会随断开级联删除的外键。下表为拟新增数据字典。未注明可空的字段必填。字符串上限按 Unicode 码点计，密文和帧另按字节限额。所有修订均为正安全整数，只递增，时间均为 UTC 毫秒。

| 记录 | 键与字段 | 约束和生命周期 |
| --- | --- | --- |
| 原连接记录扩展 | `ownerKey` 为平台 ID、规范 origin、节点 ID、账号 ID 的规范元组摘要。`slotKey` 为 ownerKey、应用和稳定实例的元组摘要，均为 64 位小写十六进制。`generation` 随机 16 字节转 32 位十六进制。每槽持久化 `settingsRevision`，对外为 `revision`，未建槽视为 1。与原凭据表从 0 起算的物理修订分开，断开后仍保留设置修订 | Google 三服务同槽，QQ 按 provider，三个 CLI 分槽，MCP 按 serverId。第三方主体、租户、授权范围及核实来源存原密文或受保护的元数据。连接重建换代，普通刷新不换代。主体及凭据永不由模型指定 |
| `connector_service` | 主键 `(slotKey,service)`。`service` 为 1～64 位登记名，`rev` 初值 1，`sealed` 为加密策略，单项解密后不超过 32 KiB。附 `updatedAt` | 策略含 `generation`、允许动作集合、资源选择、`groupRead` 和 `scheduleRead`。无记录、空动作、解密失败、代次不符全部拒绝。停用保存空策略并增修订。第三方实授收窄时同步缩减受影响的服务 |
| `connector_exception` | 主键 `(slotKey,service,botId)`，`service` 另允许 `*` 表整应用。`botId` 沿用 `isBotId`，1～64 位。`blocked` 为 0 或 1，`rev` 初值 1，`updatedAt`。索引 `(slotKey,botId)` | 缺行视为跟随，执行快照中例外版本用 0。首次关闭写 1，恢复写 0 并增修订，不删行。整应用关闭优先于单服务。扩权、Bot 代次改变、同槽重新连接均保留。账号永久清除走原清理流程 |
| `connector_change` | 主键 `(ownerKey,operationId)`。`operationId` 沿用 `op_` 加 16 字节 Base64URL。`slotKey`、`digest` 为 64 位十六进制，`state` 为接口中的状态，`revision` 成功后写入否则可空，`updatedAt`。索引 `(ownerKey,updatedAt)` | 只记规范变更摘要及结果，不记授权码或原始凭据。与策略同事务提交。建议保留终态 30 天，未结算项不自动重放，过期后仅重读现状。清理后已消费预览仍不可用 |
| 内存预览和第三方挑战 | `previewId` 及可选 `attemptId` 各为不透明随机标识。绑定账号、节点、登录、登记、通道 Bot 和代次，含原修订、差异、冻结草案、过期时间、一次性状态 | 最长取 5 分钟和原授权有效期的较小者，受现有尝试上限约束。重启或失效取消，已登记结果仍可按原号查。OAuth 的一次性 state、PKCE、回调主体校验沿用原实现 |
| [私聊审批账本](../../packages/bot-runtime/src/private-ledger.ts)扩展 | 沿用 `private_operations`、`private_cards`、`private_decisions`、`private_reconciliation`。卡内部增加 `connectorBinding` 密封字段，含冻结请求、授权快照、目标版本和可选查证坐标。`receipt` 仅有证据后写入 | 仍以 `confirmId` 唯一、`(turnId,toolCallId)` 唯一。决定号和外部对象 ID 分开。按原话题清理规则保留必要最小查证记录，完成后删除不再需要的正文。凭据永不进入审批记录 |

**记录示例与边界**（缩写省略主体键及密文包裹）。

| 数据 | 有效例 | 拒绝或失效例 |
| --- | --- | --- |
| 连接 | `google / generation=00112233445566778899aabbccddeeff / revision=7` | 同邮箱不同 Google `sub` 不替换原连接，不复用原卡 |
| 服务 | `calendar / rev=3 / primary / [search,read] / groupRead=false / scheduleRead=false` | `calendar` 携带 `send` 或任意日历 ID 拒绝。停用时不能保留简报开关 |
| 例外 | `calendar / bot_B / blocked=1 / rev=2` | `bot_B` 恢复后为 `blocked=0 / rev=3`，版本 1 的旧卡仍失效 |
| 变更 | `op_AAAAAAAAAAAAAAAAAAAAAA / applied / revision=8` | 同号请求改为断开，摘要不匹配，返回冲突 |
| 挑战 | 原设备持 `previewId` 发起日历只读登录 | 换号、旧设备回调、原修订已变或重复兑换均不落新策略 |
| 审批 | `confirmId=cal_01 / approved / running / primary / event=e1234` | 另一调用替换为删除，或目标 ETag 变化，未提交即终止 |

**修订分工。** 设置页用连接级 `revision` 做乐观并发控制，任何授权变更都推进该值，同值保存不推进。单 Bot 变更只推进该例外版本，单服务变更只推进对应服务版本。执行和历史复用绑定 `ownerKey、slotKey、generation、service、serviceRev、Bot ID、应用及服务例外版本、账号/节点/Bot 授权代次、空间修订、场景、适配器规则版本`，再叠加原会话有效性。全局设置修订不进入其他 Bot 的执行许可。原凭据表的物理修订仍用于防并发写，不能因无关设置或等价刷新误杀其他 Bot 的有效操作。任意一项撤销后再恢复，旧快照也无法重新匹配。

#### 流程图/时序图

```mermaid
sequenceDiagram
    actor User as 本人
    participant App as 手机
    participant Node as Bot Runtime
    participant DB as 节点账本
    participant P as 服务商
    User->>App: 选择主日历和权限
    App->>Node: preview，带当前修订
    Node-->>App: 范围差异、共享对象、例外和上游需求
    User->>App: 确认此次授权范围
    App->>Node: apply，带预览号和操作号
    opt 需要上游授权
        Node-->>App: needs_auth，返回设置操作号和有效期
        App->>Node: bot/google/connection start，带 changeOperationId
        Node-->>App: 返回 attemptId、授权地址和有效期
        App->>P: 系统浏览器或设备授权
        P->>Node: 回调或登录结果
        Node->>Node: 复核主体、实授范围和预览修订
    end
    Node->>DB: 原子提交凭据引用、服务策略及回执
    Node-->>App: 返回或按原号读取结果，通知相关设备刷新
    User->>App: 将设计周会改到下午两点
    App->>Node: 原话题发送
    Node->>P: 读取原事件和版本
    Node->>DB: 冻结目标、参数、授权快照，登记待确认卡
    Node-->>App: 展示时间变更与影响
    User->>App: 仅允许这一次
    App->>Node: private/decide，带原卡坐标和决定号
    Node->>Node: 复核权限、目标、版本和有效期
    Node->>DB: 条件更新 waiting 到 running，仅一方成功
    Node->>P: 一次条件写入
    alt 收到可信结果
        Node->>DB: 保存证据及终态
    else 可能已提交
        Node->>DB: 记录 unknown，只允许核实原操作
    end
    Node->>Node: 复核当前权限和原接收者
    Node-->>App: 返回可见状态，失权时不回传受保护内容
```

**连接与扩权。** 上游范围足够时本地提交，不重复登录。需要登录时冻结最小申请集，所有第三方操作在事务外进行。回调只使用服务器持有的草案，重新核对原登录、设备、节点、尝试、主体和修订后才激活。用户取消、拒绝、超时或上游只批准部分所需范围时，不以扩大后的状态替换原策略。若旧权限已被上游缩减，立即限制实际可用范围并告知原因。新建 CLI 登录在临时隔离目录完成，以账本中生效的目录代次作为切换依据。失败清理暂存，禁止未确认登录覆盖活动目录。

**主日历写入。** 在[当前 API 适配器](../../packages/bot-runtime/src/google-api.ts)增加针对审批的最小目标读取。绑定 `primary`、事件 ID、ETag、标题、原始与新起止、时区或全天日期、组织者、参会人、重复实例、通知方式和变更字段。创建时提前生成符合 Google 要求的稳定事件 ID。邀请、通知和删除影响不清时禁止提交。变更、删除前重读并用 `If-Match`，收到 412 结束原操作，重新展示差异。只支持可明确定位的单次日程或已明确的单个实例，不隐式操作整个系列。审批展示和最终出站请求使用同一份规范化数据，禁止确认后再截断、补收件人或切换对象。

**单次许可和结果。** 新写工具沿用 `mode=live` 和[私聊审批](../../packages/bot-runtime/src/engine/private-approvals.ts)。不为所有连接器新增脱离原回合的待办执行器。未协商完整私聊审批或无法形成完整详情时，仅装配已获准的读取工具。新增动作都必须在工具、私聊卡展示、可见性、决定、[引擎恢复](../../packages/bot-runtime/src/engine/mastra-engine.ts)和执行消费处分流。普通 `bot/confirm/respond`、群审批、Auto Review、`grantScope=turn` 均不得批准这类卡。

| 触发 | 决定 / 执行 | 处理 |
| --- | --- | --- |
| 建卡 | `pending / not_started` | 按原调用 ID 和规范参数连同授权快照计算 `argsDigest`（64 位小写十六进制），完整详情可查后才允许确认 |
| 拒绝、取消、到期、撤权 | `declined`、`cancelled`、`expired` 或 `revoked` / `not_executed` | 关闭确认记录及关联等待，零业务写入 |
| 本人允许一次 | `approved / waiting` | 在原事务消费决定，双端竞争只认获胜决定。第二设备须独立通过登记、登录、原话题和卡片可见性校验 |
| 准备期间权限或目标已变 | `approved / not_executed` | 不能把「已允许」展示成「已执行」。原许可作废 |
| 即将出站 | `approved / running` | 在最后一次异步检查后，同步核权并原子取得发送资格，紧接着调用适配器。失败不发送。已取得资格的操作按可能已提交处理 |
| 有证据的结果 | `approved / succeeded` 或 `failed` | 核对原请求及回执。明确未产生副作用的拒绝可判失败。CLI 进程退出码、空响应、卡片消失或模型文字不能单独证明成功 |
| 超时、断网、重启、证据落盘失败 | `approved / unknown` | 禁止自动再次提交或模型自动改用另一工具重做。有原号及证据才允许纯读取查证，查不清就保留待核实 |

现有引擎在通用 `execute` 包装层提前调用 `liveExecution(..., running)`。首批连接器必须把这一步移到适配器最终出站边界，禁止外层和工具体各登记一次。`approvedAppWrites` 继续检查工具、调用与摘要，持久状态决定唯一发送权。普通工具进度不得覆盖卡片终态。Google 的 401 刷新后重试只留给读取。禁止写入的自动重试、请求重定向、工具降级重发和网络重连补发。SMTP 等多步协议以第一条可能产生副作用的命令为边界。

读取卡片时只用原授权和原证据查证。创建可按固定 ID、主体和内容核对。修改需核原目标和本次可信变更证据，仅结果相似不够。删除拿到成功回执才能直接确认，事后 404 不能单独证明是本次删除。扩展现有 `receipt` 以容纳加密的预分配查证坐标和实际回执，区分二者。重启时 `pending` 失效，能证明尚未取得发送资格的 `waiting` 记未执行，`running` 转未知。只有证据完整时将 `unknown` 转成功。用户主动再次发起须单独展示未决风险并重新确认，禁止由系统自动生成替代写入。

#### 升级方案

开发期同步更新 App、Runtime 与共享协议，Gateway 沿用当前账号和空间契约。新建测试连接验证，**无历史推断、无迁移向导、无旧版双写、无长期混用矩阵**。遇到无新策略的旧凭据不得从「已连接」推断可用，显示需重新连接。开发环境若要清除旧数据须另行授权，禁止自动清库。能力缺失或策略不可验证时关闭相关连接器入口，普通聊天保持可用。

放行前核对同一候选构建、依赖、现有密钥来源、存储可读性及升级排空。出现越权、重复提交或未知误报成功立即停用受影响动作并查证原号。退回开发构建时隔离含新凭据和例外数据的目录，禁止让会自动共享的旧程序直接打开。保留新版有效授权与撤销记录。对所有存储同时回滚不承诺本地可识别，本次不建设外部恢复见证服务。

#### 伪代码参考

```text
resolve(actor, slot, service, action, resource, scene):
    核验实时主体、账号权限、Bot 使用资格、节点能力和适用空间
    读取连接身份、服务策略、整应用例外、单服务例外
    缺策略、代次不符、任一关闭、资源不匹配或动作未开放 → 拒绝
    按适配器核对第三方实授凭据和本地动作白名单
    个人群或定时 → 要求对应开关、场景允许且动作只读
    多账号群、个人直连、未知场景 → 拒绝
    返回允许的能力、依赖版本及是否需本人逐次确认

execute(frozen):
    校验原授权快照和目标，按需刷新凭据，刷新后复核
    写入 → 核对一次性审批及冻结参数，原子取得唯一发送权
    调用受控适配器，先保存可证明的最小回执
    再次核对主体、权限、依赖版本与接收者，匹配才交付内容
```

#### 接口改动

新增 `bot/connector/access` 管理授权及 `bot/connector/changed` 通知刷新。Google、邮箱、CLI、MCP 各自保留认证流程，发起认证时绑定同一笔设置变更。业务写入沿用私聊卡、决定和查证接口。具体请求、返回值及错误处理见[接口文档](#接口文档)。

#### 其他

**撤权的生效点。** 节点提交权限事务后所有新调用按新范围裁决。先持久关闭，再取消对应挑战、工具、审批、流和定时读取，通知设备刷新。关闭单 Bot 不清账号凭据。停用一项服务不移除其他服务。整连接断开清凭据并换代，保留独立关闭项。CLI 目录或临时凭据清理失败时保持不可用并排队清理。节点本地断开和服务商撤销分别说明。Gateway 策略变化按节点收到的新鲜签名策略和原有效期处理，平台总开关重开不得还原已撤销的服务、例外或许可。

**缓存与历史。** 在[工具历史](../../packages/bot-runtime/src/engine/context-budget.ts)、[上下文访问](../../packages/bot-runtime/src/engine/context-access.ts)、来源、技能和定时投递中纳入持久授权版本。仅记录实际依赖。对无法证明授权仍匹配的工具摘要、引用、记忆、热窗口和定时历史禁用召回，防止撤权后用旧回复替代查询。定时结果发布前重新核对完整依赖。App 将服务视图、审批详情和结果预览绑定到原连接与版本，失权、换号、离页、后台或事件断档时关闭敏感面板并重新拉取。未核实时不从[本地文字缓存](../../apps/mobile/src/store/bot-cache.ts)恢复敏感预览。撤权不追溯抹除本人已收到的历史消息或自行导出的副本，也无法撤回已送达上游的写入。

**审计与性能。** 列表只读本地策略，按账号批量计算，禁止逐 Bot 请求上游。对授权、拒绝、失效、最后发送、未知和查证结果记录操作号、匿名主体、服务、动作、修订、时间与原因码。日志、推送和审计不含令牌、完整 URL 参数、邮件地址、正文、审批详情和 CLI 原始输出。按服务统计未授权调用、重复发送、未知积压、回执核实和清理失败。时间或策略不可信时不签发写许可。

## 验收check_list

以下均需以候选构建的实际请求、账本和第三方结果为证据。既有 55 项模拟回归和离线原型仅证明基线与交互可演示。

- [ ] **A1 连接一次。** 从私聊和设置都能只连接主日历，无逐 Bot 授权步骤。A、B、后来新建的 C 都能读，同账号另一节点和另一账号不可读。
- [ ] **A2 范围准确。** 用户能区分第三方范围、账号开放服务、单 Bot 例外和当前话题限制。默认只有所选服务的读取，所有未选服务业务调用为零。
- [ ] **A3 双向管理。** 两个视图使用同一状态。关闭 B、扩权、恢复 B、关闭服务、断开整个应用的影响与预览逐项一致。未受影响的 Bot 和服务仍可使用。
- [ ] **A4 单次写入。** 未确认、拒绝、过期、换目标和提交前失权时外部写入为零。一次同意只能提交一次。敏感动作独立开启，参数与审批展示一致。
- [ ] **A5 结果可信。** 双端竞争、重启或回执丢失不重发。仅凭原操作证据结算。未知误报成功为零。失权后业务内容回传及跨范围召回为零。
- [ ] **A6 场景隔离。** 个人群、定时读取均需各自开关，写入为零。多账号群和两条个人直连路径无新增权限。已有空间和知识库限制仍有效。
- [ ] **A7 适配器放行。** 每个首批连接器按实际开放动作完成模拟与授权环境验证。不能证明范围、影响或拒绝行为的动作保持不可用。记录验证账号类型、候选构建、运行产物、上游实际授予范围和未覆盖项，不记录密钥或正文。

## 影响范围

| 范围 | 需要联动的改造与回归 |
| --- | --- |
| App | 连接列表、Google/CLI/邮箱/MCP 详情、私聊引导及卡片、当前 Bot 设置、定时入口、失权提示、应用状态和缓存。复用 [App 连接测试](../../apps/mobile/test/ui.app-connections.test.mjs)，替换「Google 一次请求三服务」断言，保留打开设置只读的断言 |
| Runtime | 连接服务、动作定义、OAuth、CLI 隔离目录、[私聊可见性](../../packages/bot-runtime/src/private-service.ts)、[审批和回执](../../packages/bot-runtime/src/engine/private-approvals.ts)、群聊、调度、投递、历史和来源。私聊可见性须显式识别新增工具，不能落入默认允许分支 |
| Protocol | 新方法、能力和上下文、事件、各连接器变更入参、客户端和服务端严格解析、错误映射。实施时重建受影响的跟踪产物 |
| Gateway、Bridge 和个人模式 | 保持现有路由和签名策略，验证上限、撤权、空间、租约及模式隔离。首期不要求改 Gateway 数据库、Bridge 业务实现或 Android 原生接口 |
| 运维、权限和许可证 | 沿用节点密钥与网络白名单。复核服务商 OAuth 同意页、应用审核、租户限制和令牌存储。无新增软件许可证或收费权限。第三方审核时间另计 |
| 文档 | 实施时同步[业务协议](../shared/protocol.md)、[平台规范](../shared/platform.md)、[安全边界](../shared/security.md)、[兼容要求](../shared/compatibility.md)、[Bot 架构](../bot/architecture.md)、[App 使用](../app/usage.md)、[节点配置](../../deploy/bot-runtime/README.md)、[现状表](../shared/feature-matrix.md)和受影响模块变更记录。本设计不改变现行版本说明 |

## 工作项拆分

以下按 8 小时为 1 人日估算。每行是可单独验收的工作项，含本项局部测试。总量按一个节点、现有入口和表内已列动作估计，不含等待第三方审核、设备调配、部署及新增服务研发。首个验证通过后，按实际复用情况重估后续批次。

| 编号 | 工作项及完成判据 | 小时 |
| --- | --- | ---: |
| M1.1 | 固化共享、例外、范围和拒绝样本，建立模拟上游调用计数 | 4 |
| M1.2 | 授权 RPC、能力和严格校验，覆盖错误输入 | 8 |
| M1.3 | 账本服务策略、例外和变更回执，验证重启及修订冲突 | 8 |
| M1.4 | 统一判定、反查与失效事件，跨账号、节点隔离 | 8 |
| M1.5 | 主日历最小 OAuth、身份核对、刷新和取消 | 8 |
| M1.6 | 私聊只读装配与执行复核，覆盖静态回退和发现 | 6 |
| M1.7 | App 入口、最小授权和第三方差异展示 | 8 |
| M1.8 | 双向列表、例外、停用和断开，复验 A/B/C | 8 |
| M2.1 | 日历写工具拆分、预览、风险详情和条件更新 | 8 |
| M2.2 | 单次决定、卡片可见性和其他确认入口拦截 | 8 |
| M2.3 | 出站前原子登记、重启和回执落盘失败处理 | 8 |
| M2.4 | 修改、创建、删除结果查证及未知状态 | 8 |
| M2.5 | App 逐笔审批、双设备竞争和查证交互 | 8 |
| M2.6 | 群聊、空间、定时、历史及投递复核 | 8 |
| M2.7 | 日历隔离回归、两台设备及授权测试账号验证 | 8 |
| M3.1 | Gmail 独立读取、草稿、发信范围及审批查证 | 8 |
| M3.2 | Drive 文件资源约束、写入和回执 | 8 |
| M3.3 | QQ 只读、发信、邮箱状态及删除影响限制 | 8 |
| M3.4 | App 邮件、云盘详情及跨服务回归 | 8 |
| M4.1 | CLI 共用登录隔离、动作模板及 GitHub 仓库约束 | 8 |
| M4.2 | 飞书租户、服务和部分授权验证 | 8 |
| M4.3 | 企业微信身份、受控操作及审批 | 8 |
| M4.4 | MCP 按需 scope、服务与审核规则绑定 | 8 |
| M4.5 | MCP 写卡、规则失效、未知结果与服务删除 | 8 |
| M4.6 | App 三类 CLI 和 MCP 入口、风险提示与例外管理 | 8 |
| M5.1 | GitLab、CTeam、Obsidian、Notion 及个人直连隔离回归 | 6 |
| M5.2 | 授权环境复验邮件、文件和服务撤权 | 8 |
| M5.3 | 授权环境复验 CLI、MCP 和故障处理 | 8 |
| M5.4 | 整仓验证、指南同步和证据整理 | 6 |

**分期门槛。** M1 为 58 小时，M2 为 56 小时。主日历闭环累计 114 小时，约 14.25 人日，A1～A6 和 G01～G16 通过后再推广。M3 为 32 小时，M4 为 48 小时，M5 为 28 小时。合计 **222 小时，约 27.75 人日**。这是研发投入初估，不代表日历工期或发行承诺。

## 主要功能场景&自测场景check_list(复杂功能必须)

测试每例独立初始化。两个托管账号、两个节点、A/B 两只 Bot，完成首连后新增 C。同一 Google 测试主体提供主日历和另一日历。记录模拟端接受的读写请求、审批和回执，区分 OAuth、管理探测和业务调用。G01～G16 为主日历推广前必验，X 组按对应适配阶段补齐。

**主日历与共享规则**

M2 阶段的 A3、G05 用模拟的 Gmail 和 QQ 连接检查服务隔离，M3 接入后用实际适配器复验。

- [ ] **G01**　私聊或设置只选主日历，分别完成、取消、拒绝 OAuth。同意页仅含必要身份与日历读范围。成功后 A/B 可读，取消和拒绝不产生新访问。
- [ ] **G02**　新建 C，切换同名 Bot、另一账号和节点。C 无须重新登录即可读，其他账号和节点不能读原连接，显示名不参与判定。
- [ ] **G03**　只读令牌请求增删改、读其他日历、Gmail 和 Drive。UI、模型动作、绕过 UI 的适配器调用均拒绝。模拟上游对应请求数为零。
- [ ] **G04**　关闭 B，升为可修改，重连、重启、Bot 代次更新。A/C 仍可读且修改需询问。B 始终关闭，显式恢复后才跟随，原卡仍失效。
- [ ] **G05**　整应用关闭 B 后增加服务，单独恢复某服务。整应用例外优先，不能自动恢复 B。关闭主日历不影响已独立开放的 Gmail，断开 Google 不影响 QQ。
- [ ] **G06**　同时打开两台手机改权、发起 OAuth 后另一台撤权、重复回调。只有原修订有效的变更落库，另一端须重读，旧回调不激活。同号同内容仅一条回执，异内容冲突。
- [ ] **G07**　单纯刷新令牌、上游缩权、返回更宽范围或替换主体。等价刷新不重置例外。缩权立即限制，宽范围不扩大本地，换主体不继承权限。
- [ ] **G08**　提交单次新建和时间修改，核对时区、跨日、全天、受邀人、通知及重复实例。预览和实际请求一致。无法区分整个系列与单次时禁止提交。修改前目标变更或 412 不重试。
- [ ] **G09**　删除默认关闭，单独开启后拒绝、过期、篡改参数、通过另一入口同意。关闭时无可执行卡，拒绝或失效写入为零。原卡只可批准精确对象一次。
- [ ] **G10**　双手机同意、同意与拒绝竞争、重复点按、同意后撤权再执行。唯一胜方，最多一次业务调用。撤权早于取得发送资格时零提交。另一端显示实际决定。
- [ ] **G11**　出站登记前、登记后、上游接受后、保存回执前和返回途中分别断网或杀进程。区分未执行、未知和证据齐全。重启仅按原号查，写入次数不增加。只有事件相似或 404 时仍未知。
- [ ] **G12**　读取、审批详情、写后回传、结果推送期间撤权，随后又恢复。旧数据不再交付。待确认卡作废，已发送请求保留最小证据，不能由新授权恢复旧许可。
- [ ] **G13**　私聊、本人群、多账号群、临时空间、未分配话题来回切换。本人群默认关闭且开启后只读，已关闭的发言 Bot 无访问。多账号群无私人连接，空间拒绝不降级到普通私聊。
- [ ] **G14**　定时开关关闭、开启、运行中撤销、恢复任务、旧话题唤醒。未明确开放不读，开启只读，撤权后停止关联结果投递。禁止从历史摘要或模型上下文复现旧数据。
- [ ] **G15**　静态、动态、发现、快捷操作、Skills、上下文压缩与冷启动。同一授权得到一致动作范围。旧工具句柄、原消息快捷操作、转发或引用均不获得额外权限。
- [ ] **G16**　切换个人工作台、独立 Bot、托管模式并尝试连接器 RPC。个人路径不协商、不挂载、不接受调用，托管凭据不进入个人目录。返回托管须重核原主体。

**其他连接器与客户端回归**

- [ ] **X01**　Gmail 仅发送、仅草稿和只读三种授权。三者互不暗授。收件人、密送或正文变化须新确认，发后断网不能自动再发。
- [ ] **X02**　Drive 同名文件、共享目录变化、文件移出允许范围。按真实 ID 和资源关系裁决，越界或无法验证时不读不写。更新目标变化停止。
- [ ] **X03**　QQ 读取未读邮件、SMTP 超时、文件夹中存在其他标删邮件。读取不改已读，SMTP 不重复发信，无法精确删除时零删除请求。
- [ ] **X04**　GitHub 跨仓库、飞书部分授权、企业微信换主体、CLI 报错或命令模板失配。各自只允许验证过的动作和资源。非零退出、`error/unavailable` 不显示成功。后台登录失败不覆盖活动账号。
- [ ] **X05**　MCP 未填 scope、发现陌生工具、同名服务器、变更绑定、执行中删除服务器。不申请全部发现范围。未审动作不挂载，旧版本工具或审批失效。其他服务不受影响。
- [ ] **X06**　既有 GitLab 逐实例审批、CTeam 企业权限、旧 Vault、空间知识库和 Notion MCP 对照。不复用越权凭据、不放宽资源、不把审批变成免审。知识库根页变化后旧预览失效。
- [ ] **X07**　320 dp、常规屏、大字体、读屏、强杀恢复和切换账号。关键影响与确认按钮可见可读，失效操作不可点击，敏感内容不出现在锁屏或另一账号。

实施时优先扩展 [Google 连接回归](../../packages/bot-runtime/test/google-connections.test.mjs)、[Google API 回归](../../packages/bot-runtime/test/google-api.test.mjs)、[协议回归](../../packages/mobile-protocol/test/bot-app-connections.test.mjs)、[空间工具回归](../../packages/bot-runtime/test/p2-connectors.test.mjs)、[MCP 回归](../../packages/bot-runtime/test/p2-mcp.test.mjs)与[审批回归](../../packages/bot-runtime/test/phase2-connector-approval.test.mjs)。从仓库根执行 `pnpm verify`，分别记录条件跳过、隔离测试、真实服务商、签名包和真机证据。Android 生成工程构建号和本机 `uqr` 依赖须在实施前复核。不得用原型截图替代上游验收。

## 接口文档

### 1. 通道与身份

沿用已认证 `/bot/v1` WebSocket RPC。拟新增 `bot/v1/connector-access` 及 `bot/accepted.context.connectorAccess: true`，双向协商并核对具体应用原能力标记。仅允许本人已登记设备的有效托管 Bot 私聊连接发起管理请求。模型、群会话、定时主体和个人直连不能发起。账号、平台、节点和登录信息取自服务端会话。反查和例外操作的目标 Bot 必须再经 `checkAccountBotAccess` 核对本账号和本节点，禁止用请求字段修改主体。写工具还要求 `bot/v1/private-records`、`bot/v1/private-approval` 和显式上下文有效。

### 2. 新增 `bot/connector/access`

下文只列 `args` 和成功 `value`。所有请求和响应必含 `schemaVersion: 1` 和相同的 `action`，精确匹配各分支。ID 不允许空白或控制符。沿用 256 KiB 帧上限，未知字段、访问器、重复项、越界数字和未登记动作直接拒绝。列表按稳定键排序，默认 20 项、最多 50 项，并按帧大小提前分页。游标为最多 128 字符的不透明值，绑定原主体、筛选和快照，变化后重新取第一页。

| 类型 | 定义 |
| --- | --- |
| `Target` | `{app,instance}`。`app` 为 `google / qq / github / feishu / wecom / mcp`。固定槽 `instance="default"`，MCP 用现有 `mcp_` 服务 ID。新增 MCP 由服务端先分配未启用 ID |
| `Policy` | `{service,actions,resource,groupRead,scheduleRead}`。动作数组去重、最多 32 个登记值，每个 1～64 字符。`resource` 为 `{kind:"primary"}`、`{kind:"account"}` 或 `{kind:"selected",ids:[...]}`。选择集 1～100 个服务端认可的 ID，每个最多 256 字符。按适配器限定合法组合，不能以 `account` 替代 `primary`。无动作表示停用，两个开关必须为假 |
| `Change` | 单次仅一种。`{kind:"service",policy:Policy}`、`{kind:"exception",service,botId,blocked}` 或 `{kind:"disconnect"}`。`*` 仅限整应用例外。恢复例外要明确 `blocked=false`。仅 QQ 首连和重验的服务预览请求额外必填 `change.email`，按 `isBotMailAddress` 校验。完整地址只在本次预览内存中绑定，响应的 `before/after` 省略邮箱，App 根据本次输入展示 |
| `AccessRow` | `{target,service,connection,revision,upstream,policy,following,excluded,accountLabel?,instanceLabel?}`。两个标签为脱敏账号和实例名，各最多 128 字符。连接状态 `disconnected / connected / reauthorize`。`upstream={state:"verified"或"partial"或"unknown",labels:string[]}`，最多 32 条脱敏说明。两个计数为当前符合目录资格的跟随和例外数量。按 Bot 查询时另带 `botId,blocked,blockedBy?,effectiveActions,reason`。`reason` 为 `ok / disabled / blocked / unavailable / reauthorize / restricted`。`blocked` 为真时必带 `blockedBy`，值为 `app / service / both`，否则省略。成员视图沿用该规则 |
| 快照和影响范围 | `snapshotRevision` 为节点生成的 64 位小写十六进制摘要，覆盖当前目录、权限和筛选涉及的各槽修订，仅用于判断分页快照是否一致。`following,excluded,pendingCards,knownSchedules` 均为非负安全整数。`morePossible,requiresAuth,blocked,groupRead,scheduleRead` 均为布尔值。读动作不受支持时拒绝开启群聊或定时读取，CLI、MCP 禁用定时 |
| 修订及 ID | `revision`、`expectedRevision` 为正安全整数，未连接初始视图为 1。`previewId` 用 16 个随机字节的无填充 Base64URL。`operationId` 沿用 `isBotPrivateOperationId`。`botId` 用现有校验。`requestId` 仅作传输关联 |

| action | 除公共字段外的请求 | 除公共字段外的响应与语义 |
| --- | --- | --- |
| `list` | `view:"apps"`，或 `view:"bot",botId`，或 `view:"members",target,service`。可带 `cursor,limit` | `snapshotRevision,items,nextCursor?`。前两种返回 `AccessRow[]`，成员视图返回 `{botId,displayName,blocked,blockedBy?,effectiveActions,reason}[]`。只返回当前主体可见行。成员视图和 Bot 视图从同一判定生成 |
| `preview` | `target,expectedRevision,change` | `previewId,expiresAt,revision,before,after,affected,upstreamAdded,requiresAuth`。`before/after` 为对应变更的原值和目标值，同 `Change` 结构，断开时改为 `{connected:boolean}`。`affected={following,excluded,pendingCards,knownSchedules,morePossible}`。`upstreamAdded` 是脱敏范围列表。无副作用，不触发第三方写入 |
| `apply` | `previewId,expectedRevision,operationId` | `operationId,state`。`applied` 带 `revision`，`needs_auth` 带 `expiresAt`，`pending` 表示已受理。校验原预览及修订后只消费一次。`needs_auth` 时原策略继续生效，认证完成才落新策略 |
| `status` | `operationId` | `operationId,state`，状态为 `needs_auth / pending / applied / cancelled / expired / failed / unknown`。前两类认证相关操作可带 `expiresAt`，成功带 `revision`，失败可带 `code`。未知只重读现状，禁止补发。此处查的是设置操作 |
| `cancel` | `operationId` | `operationId,state`，同 `status`。只取消未完成的认证及关联预览。如已提交则回原结果，不能撤销已提交变更。未提交预览离页直接废弃 |

管理请求均须校验会话签发时和当前的 `connectors` 权限及应用限制。单 Bot 关闭只限制业务使用，不阻止本人管理。App 在提交前生成设置操作号，按原账号、节点和操作类型持久保存查询坐标，禁止混用私聊决定号。换账号立即隔离，重连后核权再查。

同一主体和操作号先查回执。相同预览与原修订返回已登记结果，不能重新兑换或启动第二次认证。不同内容使用同一操作号返回 `connector/conflict`。并发变更在提交事务内再次核对修订。`needs_auth` 或 `pending` 在节点重启后须先读持久结果，未完成的临时认证标记过期，不能按原号自动重发。设置被另一设备更新时，旧设备丢弃低修订响应。

**示例一 · 预览主日历扩权。** 此时 B 已单独关闭，A、C 跟随。以下 ID、时间与标签均为示意。

```json
{
  "schemaVersion": 1, "action": "preview", "target": {"app":"google","instance":"default"},
  "expectedRevision": 7,
  "change": {"kind":"service","policy":{"service":"calendar","resource":{"kind":"primary"},
    "actions":["search","read","create_event","update_event"],"groupRead":false,"scheduleRead":false}}
}
```

```json
{
  "schemaVersion":1,"action":"preview","previewId":"AAAAAAAAAAAAAAAAAAAAAA","revision":7,"expiresAt":1798449600000,
  "before":{"kind":"service","policy":{"service":"calendar","resource":{"kind":"primary"},"actions":["search","read"],"groupRead":false,"scheduleRead":false}},
  "after":{"kind":"service","policy":{"service":"calendar","resource":{"kind":"primary"},"actions":["search","read","create_event","update_event"],"groupRead":false,"scheduleRead":false}},
  "affected":{"following":2,"excluded":1,"pendingCards":0,"knownSchedules":0,"morePossible":false},
  "upstreamAdded":["calendar.events.owned"],"requiresAuth":true
}
```

**示例二 · 本人确认，随后查原号。** 同意的是所有跟随者的日历范围，尚未批准任何一笔日程变更。

```json
[
  {"schemaVersion":1,"action":"apply","previewId":"AAAAAAAAAAAAAAAAAAAAAA","expectedRevision":7,"operationId":"op_AAAAAAAAAAAAAAAAAAAAAA"},
  {"schemaVersion":1,"action":"apply","operationId":"op_AAAAAAAAAAAAAAAAAAAAAA","state":"needs_auth","expiresAt":1798449600000},
  {"schemaVersion":1,"action":"status","operationId":"op_AAAAAAAAAAAAAAAAAAAAAA"},
  {"schemaVersion":1,"action":"status","operationId":"op_AAAAAAAAAAAAAAAAAAAAAA","state":"applied","revision":8}
]
```

数组按顺序展示两对独立请求与结果，中间完成下述 Google 认证。线上均为单对象。改成 `expectedRevision:6` 或在预览加入 `accountId` 分别返回冲突和参数错误。

**示例三 · 只关闭 B。**

```json
{"schemaVersion":1,"action":"preview","target":{"app":"google","instance":"default"},"expectedRevision":8,"change":{"kind":"exception","service":"calendar","botId":"bot_B","blocked":true}}
```

若 B 已关闭，前后均为关闭，界面提示「已单独关闭」，不推进修订。若换成未获本账号授权的 Bot，拒绝且不返回目标名称。成员列表请求示例为 `{"schemaVersion":1,"action":"list","view":"members","target":{"app":"google","instance":"default"},"service":"calendar"}`，关闭项返回 `{"botId":"bot_B","displayName":"研发助手","blocked":true,"blockedBy":"service","effectiveActions":[],"reason":"blocked"}`。

### 3. 既有连接方法的变更

保留第三方握手和加密实现。新增 `changeOperationId` 的值为 `apply` 返回的 `needs_auth` 操作号，服务端校验调用类型、目标、发起会话、预览和时效。一笔操作最多有一个活动认证尝试。授权结果以 `access.status` 为准。以下专用方法仅处理认证、测试和状态，禁止独立改写有效服务策略。

| 方法 | 变更后的认证请求与响应 | 必须移除的旧写入口 |
| --- | --- | --- |
| [bot/google/connection](../../packages/mobile-protocol/src/bot-google.ts) | `start {changeOperationId}` 取代 `start {services}`，由冻结策略推导范围。回 `{action:"start",attemptId,authorizationUrl,expiresAt}`。原 `status/cancel` 带 `attemptId`。`GET /oauth/google/callback` 路径不变 | `grant`、`disconnect` 改走授权预览和提交。不能再直接以服务列表扩大范围 |
| [bot/mail/connection](../../packages/mobile-protocol/src/bot-mail.ts) | `connect {provider:"qq",email,authCode,changeOperationId}`，沿用原连接视图响应。预览中明确邮箱，实际验证地址须一致 | `disconnect` 走统一提交。`test` 仅验证凭据，不复活失效授权 |
| [bot/cli/connection](../../packages/mobile-protocol/src/bot-cli-connectors.ts) | `start {connector,changeOperationId}` 或 `token {connector:"github",token,changeOperationId}`。沿用设备码、扫码挑战及 `status/cancel` 或连接视图 | `toggle`、`disconnect` 走统一提交。登录成功禁止清空例外 |
| [bot/mcp/connection](../../packages/mobile-protocol/src/bot-mcp.ts) | `create` 接受既有配置，返回已创建但未开放的服务 ID。`update` 修改地址、身份或工具依据时先停用原授权，换代并重新预览。`oauth_start {serverId,revision,changeOperationId}` 沿用原挑战和回调。静态凭据已验证时直接本地提交 | `toggle/delete` 走统一例外及断开。预览时说明 MCP 断开会删除服务。新建同名服务不复用旧 ID、审核绑定或旧卡 |

MCP 的 `create/update` 仅登记配置，沿用原返回结构。涉及地址、凭据或身份的变更须原子失效旧授权和待办，禁止携带旧凭据测试新地址。新配置先按网络策略校验，随后由本人确认范围，再用绑定此次变更的新凭据验证。验证成功并登记回执后才能装配工具。

表中 `start {...}` 表示在同一对象中带 `action:"start"` 等对应字段。未列出的读操作及认证返回形状沿用原专用契约。原视图中的 `services`、`grantedServices`、`enabledForBot` 改从同一策略投影，不作为最终动作证据。未绑定有效变更的认证请求、旧动作、未协商能力的设置写入均拒绝。未修改 GitLab、CTeam、Obsidian、知识库和 Gateway 的线协议。

### 4. 通知、审批与查证

- **新增 `bot/connector/changed` 事件**。仅向同账号同节点、已协商且当前有资格的设备发送 `{"t":"bot/connector/changed","schemaVersion":1,"target":{"app":"google","instance":"default"},"revision":8}`。仅提示缓存失效，不含正文和凭据。旧事件忽略，跳号、重连或回前台重新取列表。推送不承担授权裁决。
- **复用 `bot/private/records`、`bot/private/card`**。按当前话题、原卡坐标及可选 `spaceId/contextId` 查询，卡片返回 `{schemaVersion:1,card,details,complete}`。仅在原依赖仍有效时允许该卡的适配器只读核实回执。无证据保持未知，失权时清敏感详情并禁用决定。`bot/private/changed` 沿用原格式。
- **复用 `bot/private/decide`**。`schemaVersion,threadId,confirmId,turnId,toolCallId,argsDigest,operationId,expectedRevision,decision` 按[既有严格契约](../../packages/mobile-protocol/src/bot-private.ts)提交，带空间的卡同时核原空间。只允许 `{approved:true,grantScope:"once"}` 或 `{approved:false,reason?}`。结果 `{schemaVersion:1,operationId,card}`。完整详情、原授权和有效期均由节点再验。决定响应不代表外部操作成功。
- **复用 `bot/private/lookup`**。丢失决定回执时以 `{"schemaVersion":1,"threadId":"topic01","namespace":"decide","operationId":"op_AAAAAAAAAAAAAAAAAAAAAQ"}` 查原号。返回 `{"schemaVersion":1,"state":"recorded","ref":{"kind":"card","confirmId":"cal_01"}}` 后读取原卡。`pending/unknown` 保持待查。禁止 `bot/private/retryRead` 重做写入。`bot/confirm/respond` 对新连接器卡拒绝，其他工具沿用现有契约。

### 5. 错误和恢复

| 反馈 | 客户端行为 |
| --- | --- |
| `protocol/args-invalid`、`connector/limit-exceeded` | 修正参数或缩小范围，不降级旧请求 |
| `auth/expired`、`authority/unavailable`、`capability/unavailable` | 停止操作并刷新身份或能力。可恢复普通连接，不能重放变更或业务写入 |
| `permission/denied`、`connector/target-blocked` | 关闭相关敏感面板，清无权缓存，不自动换账号、节点或资源 |
| `connector/not-connected`、`connector/auth-failed` | 显示需要重新连接或验证。保持已有关闭项，重连不恢复旧卡 |
| `connector/conflict`、`private/stale`、`private/conflict` | 重读现状或原卡。目标或内容变更须重新预览，用户明确决定后才可提交新操作 |
| `confirm/expired`、`confirm/closed`、`confirm/mismatch`、`confirm/already-consumed` | 禁止继续使用原卡，按原号刷新实际状态，不能另建副本重发 |
| `transport/rate-limited`、`connector/connect-failed`、传输中断 | 只读请求可按原策略重试。可能已提交的写入统一按 `unknown` 查证，禁止由通用可重试标记驱动重发 |
