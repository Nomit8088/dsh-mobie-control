# Bridge 业务与 APK 更新协议

## 首页任务摘要

托管首页沿用当前账号、手机登记、租约、可见会话及话题的读取权限。电脑优先使用 `session/list/page`，未协商才使用 `session/list`，再核对 `pending/list`。不得因权限拒绝改用范围更宽的旧请求。待办键包含电脑绑定、会话、种类和请求号，可用时再核对 `interactionKey`。未查到待办不能证明已结算。回合成功只记录该轮，审批受理、取消、中断和未知都不能证明任务完成。

## 工作台代码评审（Forge v1）

CET-086 一期在托管 `/mobile/v3` 新增可选能力位 `forge/review/v1`（见[协议定义](../../packages/mobile-protocol/src/forge.ts)）。仅在独占实例所有者连接且宿主已加载内置 Forge 服务（`ctx.forge` 与 `ctx.forgeSession`）时宣告；共享实例或未启用 `forge-bundle` 的宿主不宣告该能力。

所有请求与响应均以规范 URL 与 `{ forge, host, repository, number, url }` 作为稳定主键（跨平台、多主机、跨仓库的同号请求如 GitHub `#86` 与自建 GitLab `!86` 严格隔离）。一期提供只读评审查询与多对多已有 DSH 会话关联：

| 方法 | 参数与约束 | 响应与边界 |
| --- | --- | --- |
| `forge/list` | 可选 `filter`（`all` / `mergeable` / `authored` / `involved`）、`refresh`、`limit` | 汇总各源的变更请求摘要、四类计数、源状态与 `linkedSessionIds` |
| `forge/detail` | 规范 `url`、可选 `refresh` | 详情概要、状态检查列表、评审人、动态时间线与关联会话列表 |
| `forge/diff/files` | 规范 `url`、可选 `headSha` | 文件变更索引与增删行数，供 App 复用全屏高亮审阅 |
| `forge/diff/patch` | 规范 `url`、`path`、可选 `headSha` | 单文件补丁；超出单帧字节预算或二进制文件返回 `too-large` / `binary` |
| `forge/session/bindings` | 可选 `sessionId` | 基于当前所有者可见会话的 `forgeChangeRequests` 投影与实时服务返回双向绑定 |
| `forge/session/link` / `forge/session/unlink` | `sessionId`、规范 `url` | 复用宿主 `ctx.forgeSession.track` / `dismiss` 绑定或解绑已有会话，并落盘同步 |

## 工作台交互式终端（terminal/v1）

CET-085 在托管 `/mobile/v3` 新增可选能力位 `terminal/v1`（见[协议定义](../../packages/mobile-protocol/src/terminal.ts)），并在个人直连 `/personal/workbench/v1` 按方法名同步开放。托管模式仅在独占实例所有者连接且宿主已挂载 `@deepseek-ai/dsh-api-terminal-controller`（`ctx.terminalController`、`ctx.typertGateway` 与 `ctx.connection`）时宣告；共享实例、非所有者及 Bot 通道均不开放。个人直连模式中，任何已在 `PersonalScope` 获权访问的会话均允许使用终端。

| 方法 | 参数与约束 | 响应与语义 |
| --- | --- | --- |
| `terminal/list` / `terminal/environment` / `terminal/shells` | `{ sessionId }` | 列举会话终端摘要（含 `origin`、`control`、`sandboxMode`）、宿主终端环境上限与可用 Shell |
| `terminal/create` | `{ sessionId, terminalId, cols, rows, shellPath? }` | 在会话工作目录创建持久 PTY，返回 `TerminalSummary` |
| `terminal/rename` / `terminal/close` | `{ sessionId, terminalId, title? }` | 改名或显式终止宿主机 PTY（仅 `terminal/close` 会结束进程） |
| `terminal/hand-back` | `{ sessionId, terminalId, confirmed }` | 归还用户已接管的 Agent 终端，返回 `returned` / `needs-confirmation` / `unavailable` |
| `terminal/attach` / `terminal/detach` | `{ sessionId, terminalId, retain? }` / `{ attachId }` | 附着或断开实时流；附着后通过服务器推送 `terminal/snapshot`（大分片）、`terminal/output`（合并帧）、`terminal/state`、`terminal/ack` 与 `terminal/closed`。`detach` 与断连永不终止宿主机 PTY |
| `terminal/input` / `terminal/resize` | `{ attachId, sequence, data, typed? }` / `{ attachId, sequence, cols, rows }` | 严格递增 `sequence`；终端协议自动回复必须传 `typed: false` 以避免误接管 Agent 终端；断线或失权后严禁离线排队与自动重放 |

共享连接协商 `session/access/v1` 或 `session/operation/get` 后，可在重读原会话待办时用 `{operationId}` 查询已登记的审批和提问。要求操作号、会话和交互相符，返回 `committed`、`error` 为空且无消息发送等其他操作的字段值，才确认该笔结算。冲突、无记录、无权或证据不全均不能重发。独占连接不使用这一共享方法。

独占连接另行协商 `session/timeline/overview/get`，同时要求 `session/timeline/get`。请求 `sessionIds` 为 1 至 20 个不同的已获权会话 ID。响应 `items` 只含原集合内可核实的 `sessionId`、`treeId`、`step`、`status`、`progressBps`、`completed` 和 `total`。同级按 `timeShare` 加权并排除退出的项，未完成最多 9999 基点。缺项不推算进度，点详情才按原会话和树复查。参见[进度协议](../../packages/mobile-protocol/src/timeline.ts)和[进度规范](timeline-progress.md)。

Bot 在 `/bot/v1` 分别建立各自的授权读取，按能力使用私聊记录、`bot/dispatch/pending`、`bot/task/list` 及协调话题。跨话题结果不能代表所有 Bot。当前没有账号级一致快照，显示已加载的唯一项及覆盖情况。临时来源不新增代答、代派发或下载方法，原卡重新核验确认标识、工具调用与参数绑定。Gateway 不接收任务正文。

## 工作区管理和归档回执

在托管 `/mobile/v3` 按方法名逐项协商。需要当前独占管理权限、`workspace/list`、`control/catalog` 及相应读写资格。新 App 不把旧 `workspace/rename`、`workspace/remove` 或会话排序当作受保护写入。请求和结果见[严格契约](../../packages/mobile-protocol/src/workspace-management.ts)。

| 方法 | 参数与核对点 |
| --- | --- |
| `workspace/management/get` | 按 `workspaceId` 取显示名、完整顺序、目标和顺序修订、动作开关、移除影响与阻断原因 |
| `workspace/reorder` | 操作号、目标、`orderRevision` 和可选 `beforeWorkspaceId`，省略锚点移至末尾，返回同机完整顺序 |
| `workspace/rename/checked`、`workspace/remove/checked` | 操作号、目标及 `revision`。改名另收首尾无空白、无控制字符的 1 至 256 个 UTF-16 代码单元。注销不接受路径或删除选项 |
| `workspace/operation/status` | 只按原目标和 `operationId` 查登记变更，区分完成、失败、运行中和未知 |
| `workspace/archive/preview` | 按工作区和 `includePinned` 取全区未归档数、候选数及互斥保护原因。`revision` 与管理页使用同一工作区修订。仅完整且可提交时签发短期 `previewId`，单独绑定置顶选项。修订或未归档数与管理页不一致时重新核对 |
| `workspace/archive/commit` | 原工作区、预览号、修订、置顶选项及操作号。禁止提交成员数组或强停标志 |
| `workspace/archive/status` | 原目标与操作号，支持 `cursor` 和 `limit`。默认 20、最多 50 条，帧预算可进一步收缩。空记录保持待核实 |

`archived + skipped + failed + unknown + remaining` 必须等于预览未归档数。`skipped` 至少包含预览时的全部保护项，只有所有候选均成功才能返回 `completed`。明细只代表本页。主体、授权代次、底层管理服务或请求内容变化会使旧票据失效。相同操作号和相同意图只返回原状态，异参复用拒绝。逐项登记后在宿主写入边界复验，运行期间只缩小集合。重启不续写。见[保护条件和账本](../bridge/development.md#首页进度和工作区管理)。

## 个人直连 v1

适用于 CET-078 开发树。定义见[二维码与授权](../../packages/mobile-protocol/src/personal-access.ts)、[握手](../../packages/mobile-protocol/src/personal-handshake.ts)、[业务白名单](../../packages/mobile-protocol/src/personal-rpc.ts)和[签名路径](../../packages/mobile-protocol/src/personal-routes.ts)。Node 侧的[目标](../../packages/mobile-protocol/src/personal-target.ts)、[监听](../../packages/mobile-protocol/src/personal-network.ts)与[账本](../../packages/mobile-protocol/src/personal-store.ts)从独立子路径加载。托管 `/mobile/v3`、`/bot/v1` 和平台更新验签保持原契约。

| 阶段 | 两端必须核对的内容 |
| --- | --- |
| 首配 | `cetus-pair:v1:` 后接规范 JSON 的 UTF-8 无填充 base64url。全码最多 2 KiB，120 秒有效。目标类型为 `workbench` 或 `bot`。仅接受数字私网 IPv4、明确端口与 `/personal/pair/v1`。二维码含秘密，只在签发时显示 |
| 双方确认 | `pair/open → pair/challenge → pair/confirm → pair/accepted`。同一时间一份邀请、一名申请者。目标先签名，双方核对六位短码和授权摘要，手机签入决定。双方任一方可先确认，提交前复查本机所有者及资源见证。取消、超时或重启作废 |
| 业务重连 | `/personal/workbench/v1` 或 `/personal/bot/v1`，依次 `connect/open → connect/challenge → connect/prove → connect/accepted`。每次使用新挑战和连接号。签名包含目标身份、设备公钥、所请求及协商的方法、授权修订和当前路径。终帧覆盖此前双方证明与实际上下文。新连接取代同绑定旧连接 |
| 永久撤权 | 目标持久提交撤权后，可在原连接或收到下次 `connect/open` 时发 `connect/rejected`，带 `code=auth/binding-revoked` 和 `revokedProof`。Ed25519 输入为 `cetus/personal/v1/revoked` 加 LF 和六字段规范 JSON，字段为 `bindingId,kind,phoneNonce,pin,signKey,targetId`。随机挑战取本连接实际发出的 `connect/open`。单独的关闭码、未登记设备和改权不能提供永久撤权证明。主动解绑只发送一次对应 RPC 回执，然后关闭连接 |
| 签名与路由 | Ed25519 输入为 `cetus/personal/v1/<flow>/<role>` 加 LF 和规范 JSON，角色为 `target`、`device`、`accepted`。`personal/routes/get` 另用 `routes` 域，覆盖目标类型和身份、签名公钥、SPKI 摘要、绑定号、授权修订、连接号及路径修订。每行只有路径 ID、类型、地址和端口。系统 VPN 另允许数字 `100.64.0.0/10`。不通过此方法换钥或接收任意拨号地址 |
| 工作台 | 授权内分页、历史、订阅与取消订阅。`session/send` 仅 `queue` 和一个文本块。`session/create` 只收工作区 ID。`pending/list`、审批、提问与交付文件分别检查能力和资源。文件按会话及 `seq/index` 声明坐标分片，带版本和读取目的 |
| 独立 Bot | 限本人话题列表、新建、历史、回合发送、订阅、状态、模型选项与切换。复用严格 Bot 参数解析。没有电脑、群、附件、连接器、记忆、计划或手机控制方法 |

请求为 `t=req`、`id`、`method`、`args`。写操作另有外层 32 位小写十六进制 `operationId`，文字发送的 `requestId` 必须与之相同。调用前在对应设备和授权代次下登记意图及摘要。相同操作号和内容只读原结果，不同内容返回 `operation/conflict`。断线后使用 `personal/operation/get` 查原号。`not_dispatched` 要求确定未投递，`accepted` 只证明受理，`running` 尚未结束。创建会话只有结果和物理见证同时落盘才可 `completed`。待办需与原决定精确相符的持久证据。`unknown`、`incomplete`、`cancelled`、`failed` 分别保留。解绑使用 `personal/device/unbind` 和当前 `expectedRev`，回执遗失时只能提示目标端撤销未确认。

审批和提问可能先收到 `submitted` 或 `queued`，稍后才产生宿主结果。仅 `personal/operation/get` 可在查询原回执时把这两类已受理操作从 `accepted` 补记为 `completed`。Bridge 复核原手机绑定和授权修订、操作号、待办、原 Agent 与会话、调用编号、工具参数、问题批次和决定。会话落盘前后必须存在同一原调用及唯一匹配结果，写入双库前再次核对授权与原请求摘要。查询不会重新答复。重复发送原写帧只读现有状态，无法推进结算。`session/send` 的 `accepted` 保持消息入队语义。

个人交付文件的 `file/read` 必须返回请求偏移对应的完整窗口，长度为请求长度与剩余字节数中的较小值，且 `eof` 必须和总长一致。每片核对 `expectedVersion`。切换、断网、意外短读和源版本变化时停止，不跨连接续拼。保存到公共目录之前和写出结束后均按原声明坐标调用 `file/stat`。不向电脑发送手机目录或写入路径。

独立 Bot 的 `bot/turn/send` 不接受模型覆盖。与原连接核对的模型不一致时，节点在回合预检返回 `turn/model-not-allowed`。手机按原话题与请求号调用 `bot/turn/status`，只按明确证据显示未投递。模型目录与选模仍需 `bot.model`。本次修复不改变托管 `/bot/v1` 或个人请求字段。

独立 Bot 每个在内存中的回合最多保留最近 256 帧。`bot/turn/subscribe` 返回 `gap=true` 时回读历史。若 `active=true` 且 `replayed=0`，后续同连接、同话题、同回合和同请求号且序号超过 `lastSeq` 的终帧仅触发原号查证。丢弃残段，不能直接采纳该终帧的正文或完成状态。`active=false` 同样不能证明成功。切换话题或断开后不保留旧订阅的查证触发条件。

## 私聊委托扩展

保留 `/bot/v1` 帧版本。以下扩展均要求客户端实际提议、节点协商和对应的 `context` 标志同时成立。旧节点仅回显陌生能力时继续握手，不启用对应方法。群聊和共享群锚点不继承这些私聊权限。

| 能力及节点标志 | 入口与约束 |
| --- | --- |
| `bot/v1/private-revise` · `privateRevise` | 依赖私聊审批。`bot/private/revise` 按原卡、工具调用、参数摘要、操作号和预期修订修改允许编辑的字段。只接受同来源下一版的完整预览。改稿与决定分别提交。 |
| `bot/v1/dispatch-plan` · `dispatchPlan` | 依赖派发配置和当前 Bot 的电脑派发授权。`bot/dispatch/plans` 分页读取待派发和等待项，`bot/dispatch/plan` 按原回合或预览号读取同一计划。单项普通预览可对应空计划。`bot/dispatch/revise` 可修订普通指令。 |
| `bot/v1/chat-follow` · `chatFollow` | `bot/coord/follow` 按当前 Bot 和话题返回偏好及修订，变更核对原修订。控制聊天附加汇报，手机任务通知另按现有订阅能力协商。 |

[派发计划](../../packages/mobile-protocol/src/bot-dispatch-config.ts)最多 16 项，依赖只能引用同一计划内的前序预览。`bot/dispatch/control` 的 `authorize` 携带所选项的原预览、确认号、预期修订、绑定摘要与执行配置。`withdraw` 撤回尚未消耗的授权，`cancel` 取消未提交项，`pause` 和 `resume` 控制后续派发。操作号用于防重及查询原回执。旧计划不自动改绑新登录。

`delivery=accepted` 与 `result=pending` 表示已受理。会话忙或存在其他交互不足以判断当前轮。仅在检查到对应运行与实际调用后投影执行状态。`planMember` 标记组内回执，授权不全时不重排成独立成果。协商 `dispatchPlan` 后，独立委托和计划成员均可返回 `goalVerified`，要求本轮完成、调用吻合、证据仍有效及[同一请求的任务树证据](../../packages/mobile-protocol/src/bot-dsh-timeline.ts)。加权进度以万分比传递，已完成步骤数单列。文件坐标另行核实，成功回执不授予读取权限。

## 私聊记录与审批

`/bot/v1` 保持现有协议版本。[契约与边界校验](../../packages/mobile-protocol/src/bot-private.ts)要求 `schemaVersion: 1`。`bot/v1/private-records` 依赖线程协商、`threadsSummary` 和 `privateRecords: true`。`bot/v1/private-approval` 还需要前者与 `privateApproval: true`。按当前连接实际发出的 offer、accepted、节点 `privateChat.accountIds` 限制和权限交集判断。群聊、共享群锚点、任务话题及未协商端不使用这些方法。

| 方法或帧 | 行为 |
| --- | --- |
| `bot/private/records` | 原话题分页。`all` 返回可见步骤和已授权卡片，`pending` 单独读取待处理卡，需审批能力。默认 20、上限 50 项，页预算 224 KiB。游标绑定连接、范围、过滤和修订。过时后丢弃已拼页，从头有限重读。 |
| `bot/private/card` | 读取原卡和必要详情，`complete` 为假时不能同意。 |
| `bot/private/decide` | 提交唯一操作号、原话题与卡号、回合、工具调用、参数摘要、预期修订和人工决定。批准不代表执行成功。已允许的现场卡以 `grantScope` 区分一次与本回合，后者仅限原本支持本回合授权的命令。 |
| `bot/private/lookup` | `decide` 命名空间按原操作号查引用。[快捷操作](#私聊快捷操作)用 `action` 和原点击请求号。未知不能推定未执行。 |
| `bot/private/retryRead` | 仅允许服务端仍持有句柄的只读查询。新请求绑定原操作、步骤及修订，不接受任意工具参数。 |
| `bot/private/changed` | 只通知哪条记录变化。接收端重新授权读取。独立待办的事件号与[平台事件流](platform.md#独立审批事件)一致，请求带有效期，撤销不带。 |

`bot/v1/private-legacy-live` 依赖 `bot/v1/private-approval`。只有协商此能力的接收端才可收到 `legacyLive: true`。由节点根据发起回合是否采用旧现场确认标注，适用于握手、续订和实时确认。启用逐卡审批的 App 仅凭此证据识别旧现场项。新卡缺页、查证失败、无权读取或标记缺失均不可转用旧响应。未协商的接收端保持原帧结构。

发送和只读重查继续使用 `bot/turn/status` 核对原话题和请求号，停止按原回合及话题校验。旧端沿用原现场协议，独立审批不可由旧决定方法代办。浏览器预览的可核验条件见[共用校验](../../packages/mobile-protocol/src/bot-private.ts)。

### 按需技术详情

新版托管普通私聊默认单独协商 `bot/v1/tool-trace`。[共享校验](../../packages/mobile-protocol/src/bot-tool-trace.ts)核对原连接实际提议和接受的 `bot/v1/threads`、`bot/v1/private-records`、`bot/v1/tool-trace`，以及接受上下文中的本人话题、`threadsSummary`、`privateRecords: true` 和 `toolTrace: true`。只有能力名回显时不启用。详情不增加推送、订阅、发送参数、历史或终帧字段。

本人点开原回复菜单后才发 `bot/private/toolTrace`，参数仅有 `schemaVersion: 1`、原普通私聊 `threadId`（最长 256 字符）与 `turnId`（沿用私聊的 1～128 字符标识）。返回以下两种形状。

- `schemaVersion: 1, state: "available"` 带 `modelRequests`、`discoveries`、`businessCalls`、`elapsedMs`、`events` 和布尔 `truncated`。可得时附 `inputTokens`、`outputTokens`、`cachedInputTokens`。次数、用量和毫秒数为非负安全整数。缺失的用量省略。
- `schemaVersion: 1, state: "unavailable"` 无其他字段。没有可见记录、未结束、错题、过期或已清理均相同。未协商返回 `capability/unavailable`。连接失权按原认证流程拒绝。

事件含递增正整数 `seq`、正整数 `step`、本地白名单 `label` 和 `kind`。装卸为 `add`、`remove`。实际业务调用为 `read`、`write`，必带 `status`，取 `ok`、`failed`、`cancelled` 或 `unknown`。有耗时才带 `elapsedMs`。按调用顺序最多返回 64 项，截断不改合计，不分页。权限与留存见[安全边界](security.md#私聊技术详情)。

### 浏览器审批与任务信任

`bot/v1/auto-review` 依赖私聊审批、电脑能力和已接受的 `context.autoReview`。`shadow` 仅建议，`enforce` 允许在用户授权范围内执行。未协商时，节点移除响应中的 `autoReview` 和卡片 `review`，拒绝写入新偏好或访问任务信任。Gateway 不代为审批。

- `bot/computer/settings/get` 与 `set` 复用原设置修订。写入 `autoReview` 时必带 `expectedRevision`，`mode` 为 `manual` 或 `smart`。省略整个对象保留原值，`execPolicy` 单独控制本机命令。收到 `personal/settings-conflict` 时重读原账号和 Bot 的设置，由用户决定是否重提。
- `bot/v1/review-routing` 还须有 `context.reviewRouting: true` 和已协商的自动审批。仅双方支持时返回只读 `localReviewState`，值为 `ready`、`disabled`、`unauthorized`、`unavailable` 或 `unknown`。手机看不到审核服务、专用目录和授权名单。[节点授权与健康报告](platform.md#独立本地审核)
- 新连接写智能偏好时明确给出 `route`。`node` 跟随节点默认，`current` 复用本轮工作模型，两者均不带 ID。`selected` 必须带已获授权的普通 `reviewModelId`，新选择与工作模型相同时拒绝，之后工作模型切到相同 ID 时转人工。存量无方式的 `smart` 保留原语义，有 ID 按指定模型，没有则跟随工作模型。审核失败不改选。
- [混合版本](compatibility.md#独立本地审核的升级与回退)中，旧连接的 `current` 和 `selected` 按原形状返回。隐藏 `node` 偏好并对旧发起端转人工，拒绝旧智能写入覆盖该值，允许改为逐次确认。涉及 `node` 的卡片对旧端移除整个 `review`，保留决定和执行。其他卡片移除新增方式字段。
- `bot/private/trust` 使用原话题、`schemaVersion: 1`、`turnId` 和 `action`。`get` 读取现场范围，`grant` 和 `revoke` 必带原 `scopeId`。返回的 `trust` 缺失时没有可用范围。授信不代答当前卡，不使用命令的 `grantScope`。失联后先读原回合，不能重发授权。
- [审批契约](../../packages/mobile-protocol/src/bot-auto-review.ts)区分卡片 `review`、`decision` 与 `execution`。模型的 `suggestion` 仅为建议。`source` 记录决定归属，现场凭证和元素引用不进入审核模型。守护进程在待审结果附带 `evidence`，仅节点执行时可传回 `approvalToken`。旧守护进程没有证据时走原确认流程。

## 私聊快捷操作

`bot/v1/reply-actions` 依赖[私聊记录](#私聊记录与审批)。连接双方须协商 `bot/v1/threads`、`bot/v1/private-records` 和 `bot/v1/reply-actions`，接受上下文须有 `threadsSummary`、`privateRecords: true` 和 `replyActions: true`。保存与审批定位另验 `bot/v1/private-approval`。`bot/v1/thread-suggest` 独立协商。动作不写入历史或终帧。

请求 `args` 和成功响应 `value` 均带 `schemaVersion: 1`。下表省略共同请求字段 `threadId` 及按原题传递的 `spaceId`、`contextId`。原始请求号、点击请求号、操作号和 RPC 帧号分别使用。

| 方法 | 其余请求字段 | 成功结果 |
| --- | --- | --- |
| `bot/action/list` | 连接内递增的 `displayGeneration`，可选 `sourceMessageId` | `setRevision`、`serverTime`、`items`。没有匹配时返回空列表。 |
| `bot/action/invoke` | `requestId`、`actionId`、`sourceMessageId`、`setRevision` | `requestId`、`operationId` 和按 `kind` 区分的结果。`read` 返回 `turnId`，`approval` 返回 `confirmId`，`navigate` 返回 `target` 与 `ref`。`dispatch` 保留给受控测试。 |
| `bot/private/lookup` | `namespace: "action"`、原 `requestId` | `state` 为 `pending`、`unknown` 或 `recorded`。有记录时 `ref.kind` 为 `action`，`ref.value` 为含版本号的原调用结果。只查证，不重新执行。 |

读取仅在原请求、话题与回合号均匹配实际回合时返回 `recorded`。已预留但尚未核实准入时，查证返回 `pending`，同号重放返回 `private/result-unknown`。已确认未启动的 `turn/quota-exceeded`、`turn/busy` 和 `turn/request-id-conflict` 会在原号查证和同参重放时返回原错误码。清题确认成功后，App 按原主体和话题清除先前的动作待查记录。

`recorded/read` 证明已登记读取。恢复时，只有当前主体在原话题查到请求号与回合号均匹配的 `bot/turn/status`，且状态为 `not_dispatched`，App 才按未派发结束该条待查并提示未执行。缺少回合号、引用不符、查证权限异常、`pending` 或 `unknown` 均继续保留，禁止重发。`bot/private/changed` 的 `action` 撤下通知按当前话题和 `setRevision` 匹配，过期通知不能撤下新集合。

[严格解析器](../../packages/mobile-protocol/src/bot-private.ts)要求 `displayGeneration` 为正整数。每项含唯一 `actionId`、`kind`、`source`、`setRevision`、`expiresAt` 及与 `kind` 一致的 `labelKey`、`iconKey`。单组最多三项，修订与集合相同，截止时间晚于 `serverTime` 且最多相差 300,000 毫秒。各项来源须一致，含原题、`requestId`、`turnId`、`sourceMessageId`、`sourceKind` 和 `sourceRevision`。仅接受 `assistant` 或 `operation`，禁止用 `turn:`、`user:` 临时标识代替来源。

当前[节点](../bot/architecture.md#私聊快捷操作)对 `query`、`brief`、`plan` 返回 `read`，对 `save` 返回 `approval`，对 `locateApproval`、`locateTask`、`refreshTask` 返回 `navigate`。协议保留的其他种类不代表节点具备执行能力。原 `bot/private/retryRead` 仍需自身的只读重试绑定。

先校验整组结构，再剔除未知动作种类。陌生字段、图标键不匹配、混用来源或未知调用结果均拒绝。`bot/private/changed` 的 `kind: "action"` 只提示重读，不能交付执行参数。任何一项认领后整组失效。同号同参只查回原结果。`private/stale` 要求重取，`private/conflict` 表示同号异参，`private/result-unknown` 只允许查证原请求。

## Bot DSH Timeline 只读能力（P1）

共享协议已定义可选 capability `bot/v1/dsh-timeline-read` 和 Bot Bridge 只读方法 `session/timeline/summary`。请求必须同时携带稳定的 `taskId`、独立的 `attemptId`、`sourceRef` 和完整 DSH binding。Bridge 只在当前连接完成该 capability 的 offer/accepted 协商、scope digest 与 lease/auth epoch/policy 一致、workspace registry 能确认 session owner，并且 Runtime/Bridge 提供可信 projection 登记时放行。缺少任一权威来源都 fail-closed。

`weightedProgress` 使用 0 到 10000 的整数基点表示，避免浮点数在严格 wire snapshot 中产生歧义。`truncated` 摘要不得携带 `weightedProgress` 或 `snapshotDigest`。`snapshotDigest` 只标识项目侧 canonical 快照，不表示 DSH Timeline revision。`coord` 的 `revision`、`lastSeq` 和 `freshness` 不能替代它。

该能力只读，不开放 Timeline 编辑、暂停、继续、审批回答、提问回答或任意宿主 RPC。旧 Bridge 或旧 Runtime 缺少 capability 时，继续使用现有 `bot_dsh_read` 和工作台入口，并明确提示 Timeline 摘要不可用。第一期的 `taskId`、`attemptId`、`sourceRef` 只代表 Runtime 已登记的 session/tree projection 坐标，不宣称它们是独立 DSH ledger 任务。未登记坐标、跨 task/attempt/session/tree 拼接和错误 sourceRef 均拒绝。结果未知时只能按原 task、attempt、session 和 request 坐标查证，不得自动重发写操作。

## 工作查证只读契约

`bot/v1/gitlab-project-read` 是工作查证与 GitLab 连接的可选扩展。须有双方能力、有效工作上下文和本人连接授权。[原连接 RPC](../../packages/mobile-protocol/src/bot-app-connections.ts) 的 `get_project_scope` 带 `instanceId`，`set_project_scope` 再带 `revision` 及 `scope`。范围为正安全整数 `projectId`、完整 `path` 和可选单一 `bugLabel`，显式 `null` 撤销。响应含动作、实例、修订和范围。旧请求和响应格式不变。节点仅向已协商的同账号、同节点私聊推送 `bot/gitlab/project-changed`，仅含帧类型，通知撤下临时结果。此扩展不传令牌或原文。

只读服务的发现、加载、释放、在途查询票据和收取均在节点的主模型循环内处理。`read:` 前缀的助手消息仅在发起连接本轮终帧携带临时答复，历史、缓存、其他订阅和重放只给重查提示。跨题 `bot/work/view` 继续独立传递。

CET-080 在 `/bot/v1` 使用[可选契约及校验](../../packages/mobile-protocol/src/bot-work.ts)。[手机私聊](../app/development.md#原话题与跨话题跟进)默认提供临时接收器并提议工作查证。节点按[模型和来源权限](../../deploy/bot-runtime/README.md#托管私聊的只读调度)决定接受范围。仅有服务授权时可以接受 `workLookup: true`，无需 `dshDispatch` 或 `coordView`，不授予 `bot/v1/work-entry`。查询电脑工作还需实际协商派发和协调视图，并逐机核权。没有新增写方法或 HTTP 接口。

普通 `/mobile/bot-v1` 查原号时可另行协商 `x-cetus-work-observe: coord/work-observe-v1`。手机不参与这层协商。原观察及 Timeline 两个签名范围须在同一连接生效。`coord/observe` 除原 `sessionId`、`requestId` 外，可带 `work`，精确字段为 `workspaceId`、`spaceId`、`botId`、`threadId`、`botGrantEpoch`、`switchRevision`。仅原 `turn_end` 可带 `checklist`，要求 `truncated:false`，`passed` 等于正整数 `total`。不返回树内容、审批或文件。旧请求沿用[严格旧格式](../../packages/mobile-protocol/src/bot-dsh.ts)，拒绝混入扩展字段。缺协商只查原状态，明确拒绝后不扩大重试。

双方同时提出和接受 `bot/v1/threads`、`bot/v1/work-lookup`，且 accepted 含合法 `threadsSummary` 和 `workLookup: true`，才能使用。`acceptsBotWork` 核对本次实际 offer 和已验证上下文。`visible` 另需下节的跨话题协商与逐源权限。`checkBotWorkAccess` 比对发起和当前登录、节点、账号、Bot、设备登记、绑定、租约、策略、连接、原题、空间、代次及授权，区分离线、到期、缺权和能力不足。调用方提供经核验的连接快照，不能使用模型或 RPC 自报身份。

| 入口 | 允许的输入和输出 |
| --- | --- |
| `bot_work_read` | Runtime 内部只读工具契约。`need` 为 `status`、`blocker`、`errors`、`changes`、`pending`、`artifact`、`content`、`readiness` 或 `recap`。可带 `scope`（默认 `current`，或 `visible`）、`hint`（256 字）、本轮 `targetRef`、`period`、`cursor`。主模型结果由 `parseBotWorkReadResult` 校验，无原卡入口。仅手机可见时只给 `{outcome:"shown_in_app"}` 并结束补查 |
| `bot/work/lookup` | 手机传 `schemaVersion:1`、本人私聊 `threadId`、`requestId`、IANA `timeZone` 和 `query`。条件同上，禁止 `targetRef`。可附 `viewRef` 和从 1 开始的 `ordinal`。`parseBotWorkLookupResult` 只接受首份视图或 `{schemaVersion:1,requestId,outcome:"needs_context"}`。同号异参拒绝，同参仍须核权 |
| `bot/turn/send` | 可选 `workContext` 含时区和可选原序引用及序号，要求明确原题且无 `spaceTarget`。仅有服务时，本题普通纯文本可随原消息带时区。电脑快查明确要求上下文、还没有展示或提交时，才用新回合号交接原文一次。断线不补发，回合结果不明沿原号查证 |
| `bot/work/view` | 与快查首份视图共用版本、原题、原请求号、`seq`、`phase` 及可见结果。快查从响应开始，普通回合从已受理的原号开始，序号从 1 递增。`partial` 和 `final` 带 `viewRef`，整份替换。结束仍可只覆盖部分来源。结束后只收无数据的 `clear`。独立于 `BotPushFrame`，不订阅、不重放 |

`period.basis` 取 `assigned`、`activity` 或 `finished`。`day` 取 `today`、`yesterday` 或实际存在的 `YYYY-MM-DD`，与成对的明确 `fromDay`、`untilDay` 互斥，区间左闭右开且非空。时区最长 64 字符，原题最长 256 字符，排除群和任务话题。请求号沿用 1～128 字符标识。未知字段和无效参数返回 `protocol/args-invalid`。缺协商为 `capability/unavailable`，连接失权为 `permission/denied`。

可见结果只含 `found`、`choose` 或 `unavailable`，覆盖为 `complete`、`partial` 或 `unknown`。集合与消歧分开。`found` 单页最多 20 项、32 KiB，部分页可带最长 256 字符的 `nextCursor`，只有完整且可靠去重才能给总数。空列表须完整且 `count:0`。`choose` 提供至少两个标签可区分的选项或单独的澄清提示。无权、无记录、已删除而无法核实时统一用 `unavailable`，不含对象信息。

同一请求从部分视图到终帧沿用 `viewRef`，只更新已发布位置或在末尾追加。终帧之后只允许清除。设备用新请求号和原条件携带 `nextCursor` 续页，重验原连接和来源快照。模型不能使用设备游标。W3 在同一连接记录最多 512 个快查号和参数摘要，满额返回 `turn/busy`。只有仍可核验的最近一次完整首答可沿原号取回。清除后同号同参返回 `turn/result-unknown`，改参或拿快查号发送普通回合返回 `turn/request-id-conflict`。清除和切题均不释放防重记录。

原文生成的设备列表续页只传 `need: recap` 和 `cursor`，由节点恢复原查询、筛选、时区和参考时间。游标单次使用，条件或快照变化后须主动重新查询。已实读的文件结果不支持同号取回。

每项含短引用 `ref`、`observedAt`（Unix 毫秒）和 1～16 个证据引用。可附 80 字内的 `label`、运行 `run`、目标 `goal`、文件 `artifact` 及带证据的 `facts`（每条 512 字内）。`entryRef` 仅供 App 重验原卡。目标、原序和证据引用最长 128 字符，互不替代。线格式通过后仍须由来源绑定对象、版本、原请求、尝试、运行和事实，见[证据边界](../bot/architecture.md#工作查证的证据边界)及[隔离要求](security.md#工作查证的临时结果)。

手机快查同时携带原 `viewRef` 和有效 `ordinal`，且省略 `scope`、没有游标时，节点按该连接已展示的原位置核对范围。原跨题位置仍需当前跨题授权，仅返回设备视图。显式 `current`、工具读取和无原位置的查询不继承跨题范围。协调来源可在设备专属 `entryRef` 中给出原目标号。App 用 `bot/coord/topic` 再核对目标和原题，不能凭短引用授权。

### 本人待办和原入口

`bot/v1/work-entry` 依赖工作查证，手机和节点都须实际协商。`bot/work/entry` 仅收 `schemaVersion:1`、当前 `threadId`、`viewRef` 与 `we_` 加 UUID v4 的 `entryRef`。返回同版 `entry`。普通卡给原题、确认号和修订，配置卡给原题、预览号、来源号和两者修订，计划给原题、目标、事项和修订，工作台只给主机、会话与 `interactionKey`。每次都从原连接临时视图重新核对，方法不接收决定、答案或新参数。详情见[严格校验](../../packages/mobile-protocol/src/work-pending.ts)。

无法精确停止指定运行时，`session` 只给原主机与会话，不含操作号。仅在同题直接委托唯一匹配、原运行仍可核对时显示。点击再次按原号核实，打开工作台，不调用停止方法。

节点与 Bridge 另用 `x-cetus-work-detail: work/detail-v1` 协商。双签名原号观察可在 `work` 加 `detail:true`。仅 `running` 可含最多 20 个不重复的本人待办，只有类型、关联键、修订、创建和到期时间。仅 `turn_end` 可含限于文本创建和读回的 `settlement`，与 `checklist` 互斥。未提供待办字段表示证据不足。旧观察响应拒绝额外字段。

配置派发通过只允许 `dispatch/inspect` 的普通路由租约读取[原件核验](../../packages/mobile-protocol/src/work-original-files.ts)。单独的 `files` 参数绑定派发、尝试、原发送、会话、运行、修订、指令摘要和用途。回包复述绑定，提供按原顺序的声明、大小、版本和内容摘要，以及该用途允许的核验结果。禁止自选路径、通用文件读取和正文回传。

## 任务话题与跨话题只读查询

个人 Bot 双方在 `bot/v1/threads`、`bot/v1/dsh-dispatch` 和 `bot/v1/coord-view` 之上协商 `bot/v1/coord-topics`。必须同时有 accepted 上下文的 `threadsSummary`、`dshDispatch: true`、`coordView: true` 和 `coordTopics: true`。仅回显能力名时不发送扩展请求。账号、Bot、节点和许可空间由服务端确定。

| 请求 | 读取范围与结果 |
| --- | --- |
| `bot/coord/topic {threadId,goalId}` | 只查已授权目标。返回 `{goalId,originThreadId,revision}`，有关联时同时给出 `topicThreadId` 和 `archived`。无关联回发起处，无权与不存在同样拒绝。 |
| `bot/coord/list {threadId,across:true,...}` | 沿用原筛选、分页和响应格式。可按 `topicThreadId` 精确定位，或同时提供 `since`、`until` 限制目标登记时间（UTC 毫秒，含起点不含终点）。无 `across` 时保持原范围。 |
| `bot/thread/list` | 合并可见的任务摘要，沿用 `includeArchived`。任务 ID 使用自定义话题格式，后缀为 `ct_` 和 32 位小写十六进制。 |
| `bot/thread/update`、`bot/thread/delete` | 任务话题只管理置顶、归档、恢复与删除。普通历史、正文发送、清空和派发不可使用任务话题 ID。 |

用获准的 `originThreadId` 和 `goalId` 读取原 `get`、`events`，继续按原授权复核。读取不移动 `watch` 或领取待办。仅在协商任务话题并观察时，`bot/coord/changed` 用双零修订和序号通知补读。`goalId` 为 `topics` 表示跨话题缓存失效，须重新核权，为 `topics_changed` 表示其他话题有可见更新。这两种通知均不携带目标标识或正文。普通推送仍回原入口。

## 原话题异步跟进

[工作跟进](../bot/architecture.md#工作跟进与恢复)复用原话题的协调视图、有效订阅和任务推送，另需[工作查证](#工作查证只读契约)的实际提议和接受标记。提醒偏好、撤回代次和认领状态只留节点。没有新增帧或审批方法，原订阅断开后靠原号核实。仅 `bot/coord/changed` 或推送提示无法证明完成或失败。

私聊双方在话题和 DSH 派发能力之上协商 `bot/v1/coord-view`。`bot/v1/pending-dispatch` 和 `bot/v1/task-push` 分别协商，均依赖视图。只有 accepted 确认后才发送对应帧。[严格契约](../../packages/mobile-protocol/src/bot-coord.ts)拒绝额外字段。

| 方法 | 行为 |
| --- | --- |
| `bot/dispatch/pending`、`bot/dispatch/decide` | 按原话题列出未决预览。决定绑定原回合、工具调用、确认号、参数摘要和修订，期限内同 `operationId` 同参复用首结果，异参冲突。认领后读视图核对投递。 |
| `bot/coord/list`、`bot/coord/get` | 仅返回当前可读的目标及事项。列表默认 20、上限 50，游标绑定授权范围、条件和快照。单页上限 224 KiB。 |
| `bot/coord/events`、`bot/coord/watch`、`bot/coord/changed` | 按目标和 `afterSeq` 续读，断档按 `resetRequired` 重新读快照。watch 切换当前话题，changed 只通知失效。 |

清空或删除成功后，其他已协商并观察该话题的授权连接收到原格式 `bot/coord/changed`。`revision` 与 `lastSeq` 同为 0 时，`goalId` 携带话题 ID 的 UTF-8 SHA-256 小写十六进制摘要，只供核对当前观察范围。匹配时先清除旧视图再补读，不用此值查询目标。旧端仍可按普通失效通知重读。

普通直连先发现 `x-cetus-observe`，再将 `coord/observe-v1` 和范围摘要绑定到签名握手。`coord/observe` 只查已登记的原请求和会话，返回最新单条快照。历史回执不补登记。个人队列沿用原项和实际请求，受管命令沿用原任务与命令回执。三路均不得按会话号推断整体成功。

## 个人工作台队列

[协议定义](../../packages/mobile-protocol/src/personal.ts)在普通私聊协商 `bot/v1/personal` 和 DSH 调度能力，并要求 `context.personal` 明确为真。`bot/personal` 的目标由主机和会话共同确定。`list` 读实时状态，`enqueue` 带独立意图号和原文。`edit`、`remove`、`pause`、`resume`、`clear`、`stop` 带预期修订号。最多 128 条，每条最多 16000 个 UTF-16 代码单元，整体还受帧上限约束。文本相同的新意图可以分别入队。

普通 `/mobile/bot-v1` 上的 `personal/control` 支持发现个人授权和默认工作区、管理工作区、开空会话、观察、发送及停止。节点以 `observe` 交换视图与 Web 操作，按原请求和修订号处理后回传确认。`accepted` 只表示已受理。会话状态、原请求正常或异常结束证据、原生待发项分别判断。未知结果禁止自动重放。`/mobile/bot-v2` 的受管任务协议独立。

个人停止命令只在在线时执行。节点重新观察运行状态、游标、位置、中断记录和原生待发项，有在途队首时另核对原请求。返回过期、结果未知或状态变化时先刷新会话。宿主的 `cancel` 作用于调用时的当前运行，无法原子指定历史回合。断线后不补发停止命令。

`/mobile/v3` 升级遇到授权检查点过期时返回 HTTP 503、`Retry-After: 5` 和 `X-Cetus-Error: authority/refreshing`。其他准入未就绪仍返回 `authority/unavailable`。仅固定指纹通道的升级响应提供重试提示。Bridge 与 Gateway 另行协商[持久控制连接](platform.md#bridge-持久控制连接)，手机握手和会话帧保持兼容。

状态：当前维护。本文定义 Host/Bridge 共用业务方法、帧格式、[Bot 应用连接器扩展](#bot-应用连接器协议)与 APK 更新分发。当前 `mobile/v3` 握手、策略、会话 ACL 及原操作契约见[公网平台协议](platform.md)（已彻底移除废弃的 `mobile/v2` 独立链路）。

## 1. 范围与责任

托管 App 经内嵌 Tailscale 使用 `/mobile/v3` 连接 Bridge，由平台签发授权，Bridge 按当前策略执行（不再提供 `/mobile/v2` 或本机扫码配对/管理页面；本机 admin 仅保留 loopback JSON 诊断接口）。Gateway 提供 APK 分发和公网控制面。

会话业务适配 `ctx.sessionController`；持久事件、assistant 流、审批提问与可选能力见 §4–§7。独立 Bot 的[回合状态与断线恢复](../bot/architecture.md#63-会话帧断线恢复确认卡片与附件契约p0-6)、[Bot 聊天能力协商](../bot/architecture.md#64-botv1-聊天能力协商)、[连接应用](../bot/architecture.md#11-连接应用)及[通用 Personal Agent 底座（记忆、多话题、人格编排与只读 Skills）](../bot/architecture.md#12-通用-personal-agent-底座phase-1记忆多话题人格编排与只读-skills)见 Bot 架构文档。本文的 DSH owner `$events` 仲裁是宿主内部服务，与 APK 分发 Gateway 无关。适用的宿主版本与 API 见[会话控制与事件](implementation-facts.md#会话控制与事件)、[审批、提问和 owner 会话](implementation-facts.md#审批提问和-owner-会话)及[工作区](implementation-facts.md#工作区)。

源码依据：[常量](../../packages/mobile-protocol/src/constants.ts)、[帧](../../packages/mobile-protocol/src/frames.ts)、[签名](../../packages/mobile-protocol/src/sign.ts)、[端点校验](../../packages/mobile-protocol/src/tailnet.ts)。

Bot 连接器沿用各自的动作与能力标记。[共用字段校验](../../packages/mobile-protocol/src/bot-fields.ts)要求 `action` 是对象自身可枚举的数据字段，`revision` 是正安全整数。授权尝试的 `expired`、`cancelled` 等终态和连接本身的 `reauthorize` 分别处理。新增动作须在对应解析器列全允许的字段，并回归[跨连接器契约](../../packages/mobile-protocol/test/bot-app-connections.test.mjs)。

### Mac 专属浏览器扩展

`bot/v1/computer` 的既有上下文和开流结果不变。Daemon 的反向桥 `hello.browserReady` 告知 Runtime 是否支持 `computer/browser`。Runtime 绑定账号、Bot 和话题，发送[受限操作](../../packages/mobile-protocol/src/bot-computer.ts)，取消和超时时按原请求 ID 发 `rpc_cancel`。浏览器审批仅能由 Runtime 写入 `approved`，手机管理操作与模型可调用的动作分开校验。

开流时 Runtime 将 `botId` 绑定至一次性票据。通过鉴权后，支持独立浏览器的 P2P `ready` 追加 `browserReady: true`。初始源为 `desktop`，客户端发送 `{t:"source",source:"browser"}` 或 `desktop`，收到同名确认后清除旧画面。二进制 JPEG 帧格式不变。页面输入必须有 `source:"browser"`，旧桌面输入可省略来源。浏览器控制用 `{t:"browser",input:{action:…}}`，回复 `status` 或 `error`。只读可查询 `status`，标签、导航、设置、重启与清理要求已接管。服务端仅使用票据身份，忽略消息中自报的账号及 Bot。

## 2. 传输与生命周期

### 2.1 业务传输路径

```text
托管 App → 内嵌 Tailscale → pinned /mobile/v3 WSS → Bridge → DSH
托管 App → Gateway 公网 HTTPS → 当前发布的 Android APK
```

`TransportKind = "tailnet"` 仅接受 `wss://<tailnet-host>:<port>/mobile/v3`。合法 host 是规范的 `100.64.0.0/10` IPv4、`fd7a:115c:a1e0:` Tailscale IPv6 或有效 `.ts.net` 名称；拒绝公共/LAN/loopback 地址、userinfo、query、fragment 及错误路径。`.ts.net` 实际拨号还必须能从当前节点网络图解析。节点暂停、退出或未就绪时停止业务拨号，不退回系统 socket、旧地址或公网中继。Tailscale 的 UDP/DERP 路径不由 `tailnet` 字段证明，缺测量显示未知。

### 2.2 端点

- `wss://<tailnet-host>:3780/mobile/v3` 为托管客户端提供业务 WebSocket；`/mobile/v2` 等未知路径返回 404。
- Bridge 的本机管理面默认监听 `127.0.0.1:3781`，仅提供带 admin token 鉴权的 JSON 接口 `/admin/health`、`/admin/info`、`/admin/debug`（不含 `/mobile/v2` HTML 页面或绑定吊销入口）。

### 2.3 帧编码

每条 WebSocket 消息为一个 UTF-8 JSON 对象，以 `t` 判别；连接先完成 `platform/offer → platform/challenge → platform/hello → platform/accepted`。只有进入 ready 后才能调用业务 RPC。TLS pin 和主机、设备签名均为必需。

### 2.4 预算

| 预算 | 默认值 |
| --- | --- |
| bridge → 客户端单帧 | 默认 1 MiB，Bridge 可通过 `outboundMaxBytes` 配置 |
| 客户端 → bridge 单帧 | 256 KiB |
| 在途 RPC | 16 |
| 打开会话快照 | 192 KiB，旧历史按页读取 |
| 附件 | 单件 20 MiB、原始分片 96 KiB、最多 6 件、TTL 30 分钟 |

### 2.5 心跳与恢复

默认 ping 间隔 25 秒、pong 等待 10 秒、idle 75 秒、RPC 15 秒。Android 在前台唤醒或联网恢复时可提前检查已有连接，连续两次各最多等待 5 秒，匹配的 pong 或有效 RPC 回执均可证明链路响应。关闭后台保活时，离开前台可补一次 ping，随后停止计时。断线后重新认证，再恢复列表、待处理事项和当前会话的新订阅。旧订阅身份作废。超时、取消或断线不证明已派发业务未执行，unknown 不自动重放。

### 2.6 多连接与 supersede

每 host 最多 8 条已认证连接，另有最多 8 条待认证握手；每 binding 同时只有一条活跃连接。只有通过签名及当前绑定校验的同 binding 重连才能以 `4005 superseded` 替换旧连接；不同手机独立 binding 并发。满额时其他新 binding 返回 `transport/rate-limited` / `4011`，关闭立即释放预算。异步验签或请求完成后必须复核原连接、代次及授权，迟到结果不能进入新连接。

### 2.7 分发服务边界

APK 分发服务公开提供 `GET /health` 和 `GET/HEAD /v1/updates/apk/*`；所有 WebSocket upgrade 返回 404，旧认证/主机/relay/uplink 路由不再存在。APK 更新格式见[更新分发](#apk-更新分发)，业务协议 major 升级不改变其签名上下文。

### 2.8 关闭码

| code | 原因 |
| --- | --- |
| 1000 | 正常结束 |
| 4001 | revoked |
| 4002 | version/capability unsupported 或 `protocol/bad-frame` |
| 4003 | auth failed |
| 4004 | 认证挑战超时（`auth/challenge-expired`） |
| 4005 | superseded |
| 4006 | backpressure / resync required |
| 4007 | frame too large |
| 4008 | idle timeout |
| 4009 | host shutdown |
| 4011 | rate limited |
| 4013 | TLS required（pin 失败通常在客户端 TLS 层，尚无 WS） |

旧 4010/4012 及其 relay 租约语义已删除。

## 3. 平台绑定与认证

### 3.1 身份与绑定

设备与主机使用 Ed25519。`deviceId` 和 `hostId` 分别以 `d_` 与 `h_` 为前缀，后接对应原始公钥的 SHA-256 十六进制摘要前 32 位。设备身份、Tailnet 节点身份和平台登录身份分别校验。App 获取平台签发的业务绑定后，复核平台、实例、设备、宿主钥和 TLS SPKI，并重算 `bindingId`。见[平台接入与握手](platform.md#mobilev3-握手与固定-owner)。

### 3.2 迁移旧绑定

当前 Bridge 仅接受 `/mobile/v3`。原 `mobile/v2` 客户端须更新并经平台登记，即使旧证书仍在有效期内。读取 schema 1/2 的本机状态时返回 `account/schema-upgrade-required`。数据目录和升级步骤见[迁移与旧状态存储](../bridge/development.md#迁移与旧状态存储)与[兼容规则](compatibility.md)。独立连接的帧和签名格式可查阅 Git 提交 `e4e75d0` 中的本文。

### 3.3 连接挑战与响应

App 随 `platform/offer` 提交业务租约。随后双方核对 `platform/challenge` 的宿主证明和 `platform/hello` 的设备证明。Bridge 重新校验准入并接受后，返回 `platform/accepted` 与 `AccountContextV2`。Bridge 每次启动生成 `hostBootId`，每次在同一进程接受新连接时递增本地连接代次。字段、签名上下文和失败响应见[公网平台协议](platform.md#mobilev3-握手与固定-owner)。

### 3.4 授权复核

请求派发和异步发布时，Bridge 复核当前 binding、证书、租约、登录期限、策略和连接代次。共享会话额外核对会话 ACL。见[策略、租约与控制同步](platform.md#策略租约与控制同步)与[共享会话与原操作](platform.md#共享会话与原操作)。

### 3.5 版本与能力协商

握手要求 `account/context/v2`、`platform/lease/v1` 和 `session/access/v1`。App 在 ready 后读取 `host/info.caps`，按连接模式与宿主实际开放的可选能力启用功能。能力缺失时按对应方法约定降级。计划、文件扩展、目标、通知和 `device-control/v2` 沿用各自的能力名称。

---
## 4. 帧、错误与幂等

### 4.1 帧总表

| 帧 `t` | 方向 | 阶段 | 说明 |
|---|---|---|---|
| `platform/offer` / `platform/challenge` | C→S / S→C | 握手 | 平台租约、宿主证明（§3.3） |
| `platform/hello` | C→S | 握手 | 设备证明（§3.3） |
| `platform/accepted` / `platform/rejected` | S→C | 握手 | 接受并进入 ready，或拒绝连接（§3.3） |
| `ping` / `pong` | C→S / S→C | ready | §2.5 |
| `req` / `res` | 双向 | ready | §4.2 |
| `error` | S→C | 任意 | 致命错误，随后 `bye`（RPC 级错误用 `res.ok=false`） |
| `bye` | 双向 | 关闭 | §2.8 |
| `notification/event` | S→C | 显式通知订阅 | 主会话实时回合终态，按独立 cursor 去重；旧客户端不被动接收（§5.15） |
| `notification/pending` | S→C | 同名可选能力 | 可核实的实时待处理提醒与结算撤销（§5.15） |
| `event` | S→C | 订阅 | 持久事件（§6.2） |
| `assistant` | S→C | 订阅 | 临时 assistant 帧（§6.3） |
| `sub_end` | S→C | 订阅 | 订阅结束及原因（§6.5） |
| `approval/request` | S→C | ready | 待审批（§7.2） |
| `question/request` | S→C | ready | 待回答（§7.2） |
| `interaction/closed` | S→C | ready | pending 结算/撤销（§7.5） |
| `session/access/revoked` | S→C | ready | 共享会话访问撤销（§8.1） |

### 4.2 RPC 帧

```jsonc
{"t":"req","id":"c_01H...","method":"session/send","args":{"sessionId":"s_...","requestId":"r_01H...","mode":"queue","content":[{"type":"text","text":"帮我跑一下测试"}]}}
{"t":"res","id":"c_01H...","ok":true,"value":{"accepted":true}}
{"t":"res","id":"c_02H...","ok":false,"error":{"code":"session/agent-busy","message":"agent is busy","retryable":false,"details":{"sessionId":"s_..."},"traceId":"tr_..."}}
```

- `id`：客户端生成，连接内唯一，1–64 字符 `[A-Za-z0-9._-]`；服务端原样回显。
- 一个 `res` 对且只对一个 `req`；顺序无所谓，按 `id` 匹配。
- 方法走白名单（§5.1、§7.3）；未知方法 ⇒ `protocol/unknown-method`。
- `error` 对象：`code`（必填）、`message`（人类可读，不可直接展示给最终用户而不本地化）、
  `retryable`（必填 bool）、`details`（可选对象，结构化上下文）、`traceId`（可选，bridge 日志关联）。
- 托管 App 的业务 RPC 默认等待 15 秒。`/compact` 的 App 等待时限为 135 秒，Bridge 执行时限为 120 秒。
- 托管 App 的 `PlatformBusinessRpc.request` 支持以 `AbortSignal` 取消本地等待。达到并发上限、取消和超时分别返回 `transport/queue-full`、`transport/request-cancelled` 和 `transport/request-timeout`。取消或超时清理本地请求和监听。已进入派发的请求仍按 §4.4 核对，取消本地等待不会回滚宿主效果。

### 4.3 错误码表

**auth/**

| code | 含义 | retryable |
|---|---|---|
| `auth/challenge-expired` | nonce 过期 | 是（重连） |
| `auth/bad-proof` | 签名/字段不符 | 否 |
| `auth/unknown-binding` | 绑定不存在 | 否 |
| `auth/binding-revoked` | 绑定已吊销 | 否 |
| `auth/epoch-mismatch` | 授权版本不匹配 | 否 |
| `auth/certificate-expired` | 证书过期 | 否 |
| `auth/role-forbidden` | 无该权限 | 否 |

**protocol/**

| code | 含义 | retryable |
|---|---|---|
| `protocol/version-unsupported` | major 不兼容 | 否 |
| `protocol/bad-frame` | JSON/帧结构非法 | 否 |
| `protocol/unknown-method` | 方法不在白名单 | 否 |
| `protocol/args-invalid` | 参数校验失败 | 否 |
| `protocol/unsupported-capability` | 缺必需能力 | 否 |
| `protocol/not-authenticated` | ready 前发业务帧 | 否 |

**transport/**

| code | 含义 | retryable |
|---|---|---|
| `transport/frame-too-large` | 超帧上限（**含出站单帧超 `maxFrameBytes`**） | 否（重连只会重放同一份载荷，见 §5.7.1） |
| `transport/rate-limited` | 请求速率超限 | 是（退避） |
| `transport/backpressure` | 出站缓冲溢出（伴随 4006） | 是（重连+重同步） |
| `transport/idle-timeout` | 空闲超时 | 是 |
| `transport/internal` | 传输层内部错误 | 是 |

**session/**

| code | 含义 | retryable | 依据 |
|---|---|---|---|
| `session/not-found` | 会话不存在 | 否 | |
| `session/agent-busy` | Agent 忙态拒收 | 否（由用户决定） | [会话控制与事件](implementation-facts.md#会话控制与事件) |
| `session/request-id-conflict` | 同 `requestId` 的在途请求内容不一致 | 否 | bridge 在途幂等表（§4.4） |
| `session/attachment-unavailable` | 宿主无历史图片方法或连接资源已释放 | 否 | §5.10.5，保留占位 |
| `session/attachment-too-large` | 持久图片超过字节、尺寸或像素限制 | 否 | §5.10.5 |
| `session/attachment-busy` | 历史图片读取已达并发上限 | 是 | 稍后读取同一窗口 |
| `session/attachment-read-failed` | 宿主读取失败 | 是 | 不泄露路径或内部诊断 |
| `session/attachment-invalid` | 附件被 DSH 拒绝（模型不支持图片、图片解码/尺寸非法等） | 否 | §5.10 |
| `attachment/not-found` | 上传标识不存在、不属于本设备/会话，或已被清理 | 否 | 重新选择并上传 |
| `attachment/expired` | 上传/提交的附件超过 TTL | 否 | 重新选择并上传 |
| `attachment/too-large` | 单附件或暂存总量超限（见 §5.10） | 否 | 手机在选图时先限大小 |
| `attachment/conflict` | 同一 `uploadId` 已被不同参数/其它会话占用 | 否 | 生成新的 `uploadId` |
| `attachment/invalid-chunk` | 分片序号不连续或 base64 非法 | 否 | 从 `nextIndex` 续传，不要乱序重发 |
| `attachment/unavailable` | 电脑未组合附件服务（`fileUploads`/附件能力不可用） | 否 | 按 caps 协商避免 |
| `session/create-failed` | 新建失败 | 否 | |
| `session/fork-failed` | fork 失败（`atSeq` 非法等） | 否 | |
| `session/rename-failed` | 重命名失败 | 否 | |
| `session/stop-failed` | 取消失败 | 否 | |
| `session/archive-failed` | 归档失败（除「运行中」「未知会话」外的上游失败） | 否 | §5.8.2 |
| `session/unarchive-failed` | 取消归档失败 | 否 | §5.8.2 |
| `session/pin-failed` | 置顶失败 | 否 | §5.8.4；**置顶已归档会话**上游报 `gateway/bad-request`，也落到本码（文案需说明「需先取消归档」） |
| `session/unpin-failed` | 取消置顶失败 | 否 | §5.8.4 |
| `session/reorder-failed` | 组内排序失败 | 否 | §5.8.4 |
| `session/active` | 会话仍在运行（回合/子代理/后台任务/活跃计划），拒绝归档 | 否（`stopActivity:true`，或先停止再归档） | `details.{sessionId,activity}`；上游 `workspace/session-active` 的翻译（§5.8.2） |
| `session/not-grouped` | 会话不属于任何工作区，无可排序容器 | 否 | **保留定义但不再返回**：2026-10-21 起未归属会话用 `__ungrouped__` 容器同样可排序（§5.8.4） |
| `session/history-unavailable` | 历史分页不可用 | 是 | |
| `session/projection-unsupported` | 投影不可用/迁移中 | 否 | `migration-required` |

**workspace/**

| code | 含义 | retryable | 说明 |
|---|---|---|---|
| `workspace/not-found` | `workspaceId` 在电脑上不存在（可能在桌面被删） | 否 | 手机刷新 `workspace/list` 后让用户重选（§5.9.3） |
| `workspace/default-unavailable` | 配置的默认工作区无法唯一、安全地解析或创建 | 否 | 检查目录、登记冲突与默认环境（§5.9.2） |
| `workspace/attach-failed` | 会话已创建但归组失败 | 否 | `details.{sessionId,workspaceId}`；会话仍存在，落「未分组」（§5.9.3） |
| `workspace/unavailable` | 该电脑没有 workspace controller | 否 | 非 web profile；正常应靠 caps 协商避免 |

**stream/**

| code | 含义 | retryable |
|---|---|---|
| `stream/unknown-subscription` | `subId` 不存在 | 否 |
| `stream/gap` | 上游 seq 缺口（以 `sub_end {reason:"resync-required"}` 表达） | 是（重同步） |
| `stream/rebaseline-required` | assistant 需要重基线（客户端判定，不上行） | 是 |

**interaction/**

| code | 含义 | retryable | 说明 |
|---|---|---|---|
| `interaction/unknown-pending` | pendingId 未知/已过保留期 | 否 | 视为已关闭 |
| `interaction/conflict` | 同一 pending 已以**不同值**结算 | 否 | `details.existingOutcome` |
| `interaction/unavailable` | 无 answerer / 请求失效 | 否 | 对应 DSH `unavailable` |
| `interaction/expired` | 超过时限 | 否 | |
| `interaction/turn-ended` | 所属回合已结束 | 否 | |
| `interaction/revoked` | 所属授权已吊销 | 否 | |
| `interaction/answer-path-mismatch` | 用错回答路径 | 否 | 仅内部映射，客户端不应看到（§7.4） |

**gateway/（已删除）**

当前协议的 `ERROR_CODES` 不再包含 `gateway/*`：业务不经过 Gateway，也不存在中继、worker 凭据或授权同步。历史版本曾返回 `gateway/host-offline`、`gateway/route-failed`、`gateway/worker-unauthorized`、`gateway/link-rejected`、`gateway/auth-sync-required`、`gateway/rate-limited`、`gateway/upstream-unavailable`；这些只作为历史记录保留，客户端不得依赖，bridge 也不会返回。`gateway/bad-request` 仍然是上游 DSH 自身的错误码字符串，映射到 `session/*-failed` 等本地错误，与本表中已删除的中继错误无关。

**internal/**

| code | 含义 | retryable |
|---|---|---|
| `internal/bridge-error` | bridge 内部错误 | 视情况 |
| `internal/upstream-error` | DSH 调用失败且未归类 | 是 |
| `internal/upstream-timeout` | DSH 调用超时 | 是（须同身份重试） |
| `internal/unsupported-dsh-version` | DSH 版本不兼容 | 否 |
| `internal/not-implemented` | 能力未实现 | 否 |

### 4.4 幂等与重试矩阵

下表说明通用重试规则。共享会话写入使用原 `operationId` 并按[平台原操作契约](platform.md#共享会话与原操作)对账。

【协议定义】手机必须遵守；bridge 必须按「同一身份」去重或拒绝（不能只靠超时猜测）。

| 方法/操作 | 重试 | 身份键 | 规则 |
|---|---|---|---|
| `session/send` | 按原身份核对 | 独享 `requestId`，共享另用 `operationId` | 独享的同一发送保持原 `requestId` 和内容，Bridge 按 `(sessionId, requestId)` 合并在途调用。共享结果未知时按原操作查询。 |
| `attachment/begin` | ✅ 自动 | `uploadId`（客户端生成） | 幂等：同 `uploadId` 重新 `begin` 返回已收字节与 `nextIndex`；参数不一致 ⇒ `attachment/conflict` |
| `attachment/chunk` | ✅ 自动 | `uploadId` + `index` | 从 `begin/前一片` 返回的 `nextIndex` 继续；同 index + 同内容的重发幂等；跳号/内容变化 ⇒ `attachment/invalid-chunk` |
| `attachment/commit` | ✅ 自动 | `uploadId` | 重复 commit 返回同一 `attachmentId`；TTL 内有效 |
| `attachment/abort` | ✅ 自动 | `uploadId` | 幂等；未知 id 返回成功（无副作用） |
| `session/list`、`session/history`、`session/projections`、`pending/list`、`host/info`、`workspace/list` | ✅ 自动 | 无 | 只读，安全（`workspace/list` 每次现读内存投影） |
| `session/search` | 可重新查询 | 原连接、查询和归档条件 | 分页失效后从第一页重新搜索，旧游标不能跨连接或授权范围复用。见[会话搜索](#会话搜索与续查) |
| `schedule/catalog`、`schedule/get`、`schedule/history` | 可重新读取 | session/id；历史 before 游标 | 只读、重核连接后解码；不保证跨翻页完整快照（§5.16） |
| `schedule/update`、`schedule/delete`、`schedule/pause`、`schedule/resume`、`schedule/run` | ❌ 不自动 | 完整记录/状态 CAS；run 另含 requestId | unknown 先对账，不以新 ID 重投；同 run ID 去重不表示客户端应自动重放（§5.16） |
| `plugin/interactions/invoke` | ❌ 不自动 | 连接/会话租约 + actionId + requestId + values | 单次消费，unknown 无效果；相同请求复用窗口与取消边界见 §5.17 |
| `session/create` | ❌ 不自动 | 共享使用 `operationId` | 独享调用创建新会话，超时先核实结果。列表可能隐藏空白会话，不能以列表差集认领（§5.9）。 |
| `session/fork` | ❌ 不自动 | 共享使用 `operationId` | 结果未知时先对账。 |
| `session/rename` | ❌ 不自动 | 无 | 超时后 `session/list` 对账 |
| `session/stop` | ❌ 不自动 | 无 | 重复 cancel 可能误伤随后新开的回合；由用户手动重试 |
| `session/archive`、`session/unarchive`、`session/pin`、`session/unpin`、`session/reorder` | ❌ 不自动 | 无 | 会话组织写动作（§5.8.2/§5.8.4）；超时后先 `session/list`（+`workspace/list`）对账再决定。`unarchive`/`unpin` 在上游虽幂等，客户端仍**不得自动重放**（用户可能已改变意图） |
| `session/subscribe` | ✅ 自动（重连后） | `sessionId` | 每次订阅都是新快照；旧 `subId` 失效 |
| `session/unsubscribe` | ✅ 自动 | `subId` | 幂等 |
| `approval/respond` | 按原操作核实 | `pendingId` + `value` | 同值合并在途调用，异值冲突。结果未知时不重放（§7.3、§7.5） |
| `question/respond` | 按原操作核实 | `pendingId` + `answers` | 同上。`continued` 的 `answer()` 成功只表示已入队（§7.4） |

**`session/send` 的宿主请求去重（bridge 责任）**【协议定义】：

- 官方 `prompt` 的 `hasPromptRequest` 查重发生在**异步准入之前**：已入队/已持久化的消息能查到，
  但两个重叠调用可能都先通过查重。因此 bridge 必须：
  1. 以 `(sessionId, requestId)` 为键维护 in-flight 表：第一个请求进入时登记并转发；后续同键请求
     **附着到同一个结果**，不重复调用 DSH；
  2. 比较同键请求的内容哈希，不一致 ⇒ `session/request-id-conflict`（不得静默取其一）；
  3. DSH 返回后清除在途记录，并短时缓存已受理请求的指纹；宿主还可按自己的 `requestId` 查重；
  4. bridge 重启会丢失 in-flight 表：若首个请求尚在 DSH 的异步准入中，重启后重试可能产生重复消息。
     客户端在 bridge 重启后应先 `session/list` / `session/subscribe` 核对实际会话和消息后再决定是否重发；
     **当前协议不承诺跨 bridge 崩溃的严格 exactly-once**，只承诺「正常重试不重复 + 已持久化消息可查重」。

### 4.5 顺序保证

- 同一 WS 上的帧顺序即发送顺序；同一订阅的 `event` 按 `seq` 升序、连续。
- `res` 与推送帧之间无「因果顺序」保证（例如 subscribe 的 `res` 之后才开始推送，见 §6.1），
  客户端不得假设「看到 event 一定已看到对应 res」以外的更强顺序；一切按 `subId`/`id` 关联。
- 手机对同一订阅的帧处理必须串行（避免 assistant/event 交错导致 UI 状态错乱）。

---

## 5. 会话方法（映射到 `ctx.sessionController`）

本节描述 DSH `0.4.0-rc.1` 与当前 Bridge 的映射。手机继续使用 `mobile/v3`，只调用本连接已协商且当前可用的方法。宿主版本和运行依赖见[兼容规则](compatibility.md#工作台宿主版本与升级)。共享会话的会话标识、原操作号及授权修订按[平台约定](platform.md#共享会话与原操作)另行核对。

### 5.1 方法总表（按实际能力协商的业务白名单）

| 方法 | args | value | Bridge 与宿主映射 |
|---|---|---|---|
| `notification/subscribe` | `{cursor?:{hostBootId,seq}}` | `{cursor,events,reset}` | 可选同名能力；订阅主会话实时回合终态，恢复事件仅静默对账（§5.15） |
| `notification/unsubscribe` | `{}` | `{}` | 取消当前连接的通知订阅，不影响聊天订阅 |
| `host/info` | `{}` | `{host, caps, limits, authEpoch}` | bridge 本地元信息；模型目录由可选 `control/catalog` 提供 |
| `workspace/list` | `{}` | `{items:[WorkspaceView], archivedSessionIds, pinnedSessionIds?, defaultWorkspaceId?}` | `ctx.workspaceRegistry.list()` 同步投影；**非流式**，每次现读 |
| `session/list/page` | `{archived?,workspaceId?,query?,cursor?,limit?}` | `{items,hasMore,total,nextCursor?,titlesPending?}` | 条件能力位同名；按工作区过滤、稳定快照分页，默认 50 条，上限 100 条（§5.8.5） |
| `session/list` | `{archived?}` | `{items:[SessionSummary]}` | `sessionController.list({})`，按注册表归属补 `workspaceId`，按 §5.8.2 过滤、按 §5.8.4 排序 |
| `session/search` | `{query, archived?, cursor?}` | `{items, hasMore, nextCursor?}` | 完整访问用 `sessionController.searchStream`，受限访问用 `sessionSearch.stream`。[会话搜索与续查](#会话搜索与续查) |
| `session/create` | `{workspaceId?, cwd?, agentPreset?, allowUngrouped?}` | `{sessionId, agentPreset?, workspaceId?}` | `sessionController.create`；当前桥接不传 `sessionId`，不启用宿主的显式空白复用；`workspaceId` 与 `cwd` **互斥**（§5.9） |
| `session/rename` | `{sessionId, title}` | `{title, seq}` | `sessionController.rename` |
| `session/fork` | `{sessionId, atSeq?, allowMigration?}` | `{sessionId}` | `sessionController.fork` |
| `session/archive`【条件】 | `{sessionId, stopActivity?}` | `{archivedSessionIds}` | `workspaceController.archiveSession`（§5.8.2）；`stopActivity` 只有 `=== true` 有效 |
| `session/unarchive`【条件】 | `{sessionId}` | `{archivedSessionIds}` | `workspaceController.unarchiveSession`（§5.8.2）；上游幂等 |
| `session/pin`【条件】 | `{sessionId}` | `{pinnedSessionIds}` | `workspaceController.pinSession`（§5.8.4）；集合顺序 = 最近置顶在前 |
| `session/unpin`【条件】 | `{sessionId}` | `{pinnedSessionIds}` | `workspaceController.unpinSession`（§5.8.4）；上游幂等 |
| `session/reorder`【条件】 | `{sessionId, beforeSessionId?, workspaceId?}` | `{workspaceId, sessionIds}` | bridge 自持手动顺序（§5.8.4）；accounted 会话额外 best-effort 同步 `insertSessionBefore` |
| `session/history` | `{sessionId, throughSeq, beforeSeq?, maxMessages?}` | `{records, hasMore}` | `sessionController.events`，手机按订阅截点向前翻页（§5.5） |
| `session/attachment` | `{sessionId, attachmentId, offset?, length?}` | `{attachmentId, mediaType, bytes, width, height, offset, length, data, eof}` | 可选持久图片读取，Bridge 先查目标会话的图片引用（§5.10.5） |
| `session/send` | `{sessionId, requestId, mode, content, clientTimeZone?}` | `{accepted:true, duplicate?}` | `sessionController.prompt` |
| `session/stop` | `{sessionId}` | `{accepted:true}` | `sessionController.cancel` |
| `session/subscribe` | `{sessionId, assistantStream?, maxMessages?, resume?}` | `{subId, snapshot, resumedDigest?}` | `sessionController.follow`，可选[首屏记录复用](#572-首屏记录复用) |
| `session/unsubscribe` | `{subId}` | `{}` | bridge 本地关闭上游 follow |
| `session/projections` | `{sessionId}` | `{kind:'sequenced',asOfSeq,values}` / `{kind:'migration-required',values}` / `null` | `sessionController.projections` |
| `session/queue/update` | `{sessionId,itemId,action}` | `{accepted:true}` | `sessionController.updateQueue`（§5.13） |
| `attachment/begin` | `{uploadId, sessionId, kind, name?, mediaType?, byteLength}` | `{uploadId, received, nextIndex, chunkBytes, expiresAt}` | bridge 本地暂存（§5.10）；文件在 `commit` 时交 DSH `fileUploads` |
| `attachment/chunk` | `{uploadId, index, data}` | `{received, nextIndex}` | bridge 严格按序拼接 base64 字节（§5.10） |
| `attachment/commit` | `{uploadId}` | `UploadedAttachment` | 图片保留 base64 待 prompt；文件落 DSH receipt（§5.10） |
| `attachment/abort` | `{uploadId}` | `{}` | 丢弃暂存，幂等 |
| `pending/list` | `{}` | `{revision, items:[Pending]}` | bridge 注册表 + `userQuestions` 投影（§7.6） |
| `approval/respond` | `{pendingId, value}` | `{submitted:true, settleState, duplicate?, outcome?}` | `$events/result`（经 loopback owner 客户端） |
| `question/respond` | `{pendingId, answers}` | `{submitted:true, settleState, duplicate?, outcome?}` | `open`: waterfall；`continued`: `ctx.userQuestions.answer` |

- 可选白名单还包括八个 `schedule/*` 方法（§5.16）及 `plugin/interactions/list`、`invoke`、`cancel`（完整前缀均为 `plugin/interactions/`，§5.17），各自受协商能力门控；不是任意宿主 RPC 转发。
- 方法名分隔符是 `/`；命名空间只用于分组，bridge 按完整字符串匹配白名单。
- 工作区创建、重命名及移除、模型/预设/权限设置、命令与技能目录均通过下表的受限接口按实际 capability 开放。只返回必要目录和选择值，不返回 provider 凭据或完整预设内容。
- 不提供任意 terminal、全局 settings/pluginManager、目录选择器或任意磁盘路径浏览。附件上传、声明交付物读取及受限手机文件权限各有独立授权边界，不能借工作区 path 参数获得通用文件读写权。

| 可选方法 | args | value / 行为 |
| --- | --- | --- |
| `workspace/create` | `{path}` | `{workspaceId}`；创建/登记宿主工作区，按宿主管理能力开放 |
| `workspace/rename` | `{workspaceId,title}` | `{workspaceId}` |
| `workspace/remove` | `{workspaceId}` | `{workspaceId}`；工作区管理，不授予任意目录删除 |
| `control/catalog` | `{}` | `ControlCatalog`：无凭据模型/预设/权限选项及 canSelect/canManage 标志 |
| `session/settings/get` | `{sessionId}` | `SessionControlSettings`：会话 ID、可选 model/preset/permission、blank/running |
| `session/timeline/get` | `{sessionId}` | [会话协作](#工作台会话协作)的 `SessionTimelineValue`，包含任务树、讨论和分层报告 |
| `session/timeline/update` | `{sessionId,operationId,...TimelineAction}` | 更新后的 `SessionTimelineValue`，可带智能体通知结果 |
| `session/team/get` | `{sessionId}` | `{sessionId,enabled}`，当前根会话的 Agent Team 模式 |
| `session/team/update` | `{sessionId,operationId,enabled}` | `{sessionId,enabled}`，写入后读回的实际值 |
| `session/activity` | `{sessionId}` | `SessionActivityValue`，按归属过滤子代理和后台作业 |
| `session/activity/history` | `{sessionId,childSessionId,throughSeq?,beforeSeq?,maxMessages?}` | `SessionActivityHistoryValue`，含固定 `cursor`、`records`、`hasMore` 和 `truncated` |
| `session/activity/send` | `{sessionId,operationId,childSessionId,text}` | `{sessionId,childSessionId,messageId}`，子代理收件箱回执 |
| `session/job/output` | `{sessionId,jobId,from?,maxBytes?}` | `SessionJobOutputValue`，只读当前会话可见作业的输出 |
| `session/job/kill` | `{sessionId,jobId,reason?}` | `SessionJobKillValue`，与读取输出分别协商 |
| `session/settings/update` | `{sessionId,model?,preset?,permission?,operationId?}` | 读回更新后的 `SessionControlSettings`；共享 `mobile/v3` 需要 `operationId` |
| `command/list` | `{sessionId}` | `{commands,truncated?}`；当前 Agent 可执行命令目录 |
| `command/execute` | `{sessionId,requestId,name,args?,operationId?}` | `CommandExecuteValue`。共享 `mobile/v3` 需要 `operationId`，结果未知时用原 ID 核对。`compact` 使用独立执行时限 |
| `session/references/list` | `{sessionId,query,quoted}` | 可用状态与宿主文件、目录或会话引用候选。只在固定所有者连接及宿主引用服务可用时协商 |
| `session/turn-diff/summary` | `{sessionId,seq}` | `TurnDiffSummary` 或 `null`。协商 `session/turn-diff` 后按 `workspace/changes` 原始序号读取工作区相对路径、计数及文件索引 |
| `session/turn-diff/patch` | `{sessionId,seq,index}` | `TurnDiffPatch` 或 `null`。通过同一事件及文件索引读取宿主差异，可能返回二进制或超限状态 |
| `workspace/git-diff/summary` | `{sessionId}` | `WorkspaceGitDiffSummary`。协商 `workspace/git-diff` 后读取当前会话工作区累计 Git 变更摘要（已暂存/未暂存/未跟踪）；限独占连接（§5.19） |
| `workspace/git-diff/patch` | `{sessionId,path}` | `WorkspaceGitDiffPatch`。按工作区相对路径读取单文件累计 unified diff，二进制或超限显式返回对应状态（§5.19） |
| `workspace/tree` | `{sessionId,path?,cursor?,limit?}` | `WorkspaceTreeResult`。协商 `workspace/tree` 后按目录分页惰性列举工作区只读文件树，自动过滤 `.git` 与符号链接越界；限独占连接（§5.19） |
| `workspace/file/read` | `{sessionId,path}` | `WorkspaceFileReadResult`。读取工作区内受限大小的纯文本文件供只读预览；拒绝 `.git`、符号链接逃逸、二进制与超限文件（§5.19） |
| `dev-preview/ports` | `{sessionId}` | `DevPreviewPortsValue`。协商 `dev-preview/v1` 后探测宿主机 loopback 允许范围内的候选开发端口及允许端口段；限独占连接（§5.20） |
| `dev-preview/open` | `{sessionId,port,path?}` | `DevPreviewOpenValue`。签发短生命周期、单端口绑定的预览会话与令牌（`previewId` + `token`），经现有 Tailnet HTTPS/WSS 端点代理（§5.20） |
| `dev-preview/renew` | `{previewId}` | `DevPreviewRenewValue`。同一连接与代次续期活跃预览会话（§5.20） |
| `dev-preview/close` | `{previewId}` | `{closed}`。销毁预览会话并断开所有转发 HTTP/WS 套接字（§5.20） |
| `skill/list` | `{sessionId}` 或 `{draft:true,workspaceId?,preset?}` | `{skills,truncated?}`；草稿路径按默认或指定预设借用作用域发现文件系统技能（独占与共享模式均开放），无 Agent 时不提供命令冲突判断 |

`ModelSelection = {provider,model,reasoningEffort?}`。模型、预设或含它们的混合补丁要求空闲，仅 permission 的更新可在运行中经宿主官方 `/permission` 修改并读回。RC1 的 `selectModel` 另在后台尝试保存新会话的宿主默认模型与思考强度，Bridge 依据会话投影读回当前会话的选择值。当前会话切换成功不能证明默认值已保存。托管共享会话仅允许当前会话所有者更改设置及执行已列出的宿主命令，写入记录原 `operationId` 并接受结算核验。独享沿用固定 owner 授权。完整类型见[方法映射](../../packages/mobile-protocol/src/methods.ts)和[配置类型](../../packages/mobile-protocol/src/controls.ts)。

手机附件能力位为 `attachment`，以上传方法 `attachment/begin`、`attachment/chunk`、`attachment/commit` 和 `attachment/abort` 提供传输。`skill/list` 的技能通过用户草稿首行 `/名称` 随 `session/send` 交给宿主识别。
- `SessionSummary` 只下发手机需要的字段（bridge 裁剪）：`sessionId`、`title`、`running`、`blank`、
  `updatedAt`、`parentSessionId`、`origin`、`cwd`（可脱敏为 basename）、`agentAvailable`、`projections`（裁剪后）、
  `workspaceId`（**bridge 派生**，见 §5.8）、`archived`（归档行，仅在筛选模式允许返回归档行时出现）、
  `pinned`（在置顶集合中；顺序以 `workspace/list.pinnedSessionIds` 为准，该标记只标行）。

### 5.2 参数陷阱与 bridge 责任

- Bridge 为 `events` 和 `follow` 组装宿主 `address`。手机只传业务字段。`session/history` 和 `session/subscribe` 使用正安全整数 `maxMessages`。共享类型保留的数字 `turnWindow` 无法同时指定 RC1 的 `minMessages` 与 `minTurns`，这两个接口收到它时返回 `protocol/args-invalid`。`file/list.turnWindow` 仍是独立的交付物筛选条件。
- bridge 必须做参数白名单校验（拒绝未知/多余字段或忽略未知可选字段）并映射为 `protocol/args-invalid`；
  不允许把手机 args 原样透传给 DSH 的严格 wire 校验（会因 arg 名/多键失败）。
- `session/create` 的 `workspaceId` 与 `cwd` 互斥：bridge 必须在本地先拦（`protocol/args-invalid`），
  不要把两个都传给 DSH 换取 `gateway/bad-request`。
- 只有收到 `platform/accepted` 并进入 ready 后才能调用业务方法。

### 5.3 `session/send`（= DSH `prompt`）

```jsonc
{
  "t": "req", "id": "c_10", "method": "session/send",
  "args": {
    "sessionId": "s_...",
    "requestId": "r_01J9Z8X3K2Q4",
    "mode": "queue",          // "queue"（默认）| "steer"
    "content": [
      { "type": "text", "text": "这两张截图里哪张是报错？" },
      { "type": "image", "attachmentId": "att_..." },   // 先经 §5.10 上传并 commit
      { "type": "file", "attachmentId": "att_..." }
    ],
    "clientTimeZone": "Asia/Shanghai"
  }
}
```

- `requestId`：客户端生成，8–128 字符 URL-safe（建议 UUIDv7/ULID 风格），**同一逻辑发送永远复用同一个**；
  bridge 原样传给 `prompt.requestId`（它会持久化到被接受的 user message）。
- `mode`：`queue` ⇒ 官方 `agent.followup`（排队）；`steer` ⇒ 官方 `agent.steer`（打断并引导）。
  **`steer` 不是取消**；要停止当前回合用 `session/stop`。UI 必须把这两个动作分开。
- `content`：至少一个非空白文本 part 或一个附件 part，顺序即用户选择顺序；文本 part 原样映射，
  `image`/`file` part 的 `attachmentId` 必须先由同一个设备/绑定/会话在 §5.10 上传并 commit。
  bridge 把 `image` 解析成 DSH `PromptContentPart {type:'image',mediaType,data(base64),name?}`，
  把 `file` 解析成 `{type:'file',receiptId}`（receipt 由 DSH `fileUploads` 在 commit 时签发）。
  DSH 的模型能力检查失败会映射为 `session/attachment-invalid`（`MODEL_DOES_NOT_SUPPORT_IMAGES` 等）。
- 忙态/非法附件由官方映射为 `session/agent-busy` / `session/attachment-invalid`，bridge 原样转成错误码。
- `clientTimeZone` 可选；bridge 透传，用于 DSH 的时间上下文。

### 5.4 `session/stop`（= DSH `cancel`）

- 只取消**当前回合**，**不丢 pending inbox**：停止后 pending 卡片不保证立刻消失；
  客户端应等待 `interaction/closed` 帧，而不是本地乐观删除。
- 取消中/取消完成可能与审批 waterfall 的 `signal abort` 相互作用：相关 pending 最终会以
  `interaction/closed {reason:"cancelled"|"unavailable"|"turn-ended"}` 到达（§7.5）。
- 重复 `session/stop` 不自动重试（§4.4）。
- RC1 的工作区生命周期事件另行处理。`workspace/session-stop` 中止相关在途读取并释放临时句柄，仍保留会话归属和订阅。只有 `workspace/session-deleted` 明确列出的会话才退役订阅、目录缓存、相关待办和通知。部分删除或删除失败时不能按原请求名单推断结果。

### 5.5 `session/history` 与事件分页

```jsonc
{
  "t": "req", "id": "c_20", "method": "session/history",
  "args": { "sessionId": "s_...", "throughSeq": 2086, "beforeSeq": 1950, "maxMessages": 50 }
}
```

- 手机请求必须带 `throughSeq`。翻页固定使用这次 `follow` 打开帧的 `cursor`，包含该序号。`0` 覆盖第 0 条事件。仅在工作台首次读取最新历史且省略 `beforeSeq` 时，`Number.MAX_SAFE_INTEGER` 表示让 Bridge 省略发给宿主的 `throughSeq`。Bridge 内部读取最新页也可直接省略。其他入口的真实坐标或已固定截点保持原值。
- [历史适配](../../packages/dsh-mobile-bridge/src/sessions.ts)调用 `sessionController.events` 冷读，不激活 Agent。宿主返回 `{cursor,records,hasMore}`。Bridge 校验截点、连续性及翻页进度后按帧预算裁剪。工作台仍只收到 `{records,hasMore}`，每条记录形如 `{type:'event',event}`，与订阅快照同构。
- `beforeSeq` 是排他上界，不能大于 `cursor + 1`。向前翻页时使用当前窗口最早一条**事件**的序号，不能按消息数推算。交付物扫描、历史图片核验等内部多页读取从首个响应取得 `cursor`，后续页沿用该截点。受管任务核实须独立读取连续的原始事件前缀，不能使用手机裁剪后的窗口。

### 5.6 `session/projections`

- 返回官方三种形态之一：`{kind:'sequenced', asOfSeq, values}`、`{kind:'migration-required', values}`、`null`。
- [App](../../apps/mobile/src/chat/reducer.ts) 按已知字段读取 `values` 中的队列、统计和目标等投影。只有 `sequenced` 或订阅快照中的 `asOfSeq` 可作为会话截点。空会话允许 `-1`，较旧的队列投影不能回滚已应用的实时变更。`migration-required` 不提供可用的事件截点。审批和提问仍按 `pending/list` 核对（§7.6）。

### 5.7 会话订阅（= DSH `follow`）

```jsonc
{
  "t": "req", "id": "c_30", "method": "session/subscribe",
  "args": { "sessionId": "s_...", "assistantStream": true, "maxMessages": 50 }
}
```

响应（`res.value`）内嵌 snapshot：

```jsonc
{
  "t": "res", "id": "c_30", "ok": true,
  "value": {
    "subId": "s1_...",
    "snapshot": {
      "header": { /* 不透明：bridge 从官方 snapshot.header 裁剪 */ },
      "cursor": 2086,
      "records": [ /* 与 session/history 同构，message-aligned，默认 50 条 */ ],
      "hasMore": true,
      "projections": { /* 不透明 */ },
      "assistantStream": {
        "revision": 3,
        "activeAttempt": {
          "attemptId": "a_...", "startedAfterSeq": 2080,
          "turn": 12, "step": 2, "nextIndex": 4, "stream": [ /* 已缓冲 chunk */ ]
        }
      }
    }
  }
}
```

规则【协议定义】：

- bridge 必须先写 `res`（含 snapshot），再按 `cursor+1` 起推送该 `subId` 的 `event`/`assistant` 帧；
  两者之间到达的上游帧必须缓冲并在 `res` 之后按序补发。
- `snapshot.cursor` 是快照时最后一个已提交事件的序号。仅在 `records: []` 且 `hasMore: false` 时允许 `cursor: -1`，对应第一个事件之前的空会话。后续 `event.seq` 从 `cursor + 1` 严格连续，空会话的首条为 `0`。事件本身不能使用负序号。首屏复用时先还原记录再校验。
- App 保留空截点，避免把首个事件当作重复。投影截点见 §5.6，通知流另用独立的非负游标。
- `hasMore=true` 表示还能用 `session/history(beforeSeq=...)` 向前翻（与官方 follow `hasMore` 同义）。
- `assistantStream` 是**临时流 baseline**，不是持久事件；客户端用它重建正在流式的临时行。
- 同一 `(connection, sessionId)` 建议只保持一个活跃订阅；bridge 不保证多个订阅的去重。
- `session/unsubscribe` 终止订阅，bridge 关闭上游 follow；`sub_end` 也会因服务端原因结束订阅。

#### 5.7.1 快照与分页的字节预算【协议定义】

`res` 帧不得超 `maxFrameBytes`（§2.4，默认 1 MiB）。**超限帧无法投递**：bridge 必须按
`transport/frame-too-large` 关闭连接（不可重连修复，见 §2.8），但关闭连接会连带毁掉整条链路，
所以产生方（`session/subscribe`、`session/history`、单条 `event` 帧）有义务把载荷压进预算。

关键前提：DSH 的 `maxMessages` 计的是**消息**，一条 assistant 消息会连带其回合内的
`turn/start`、`step/*`、`tool/call`、`tool/result`、`request/header` 等一串 durable 事件。
因此「50 条消息」实际可达数千事件、数 MB，不能当作 50 个事件的预算。

降级顺序（内容保真优先于窗口深度）：

1. **截断长叶子**（§6.2）。所有记录保留，`seq` 不变；被裁剪的记录在**记录层**置
   `truncated:true` 与可选 `originalBytes`，不得写进 `event` 内部。
2. **整体丢弃最旧记录**并置 `hasMore:true`。`snapshot.cursor` **不得变动**，保留窗口仍须
   `seq` 严格连续且尾部止于 `cursor`；被丢掉的区间由手机用 `session/history` 向前补齐。
3. 若最新一条记录单独仍超限，才对其叶子做硬裁剪。
4. 若连一条都放不下，首屏返回空 `records` 和 `hasMore:true`，保留非负截点。此时 `beforeSeq` 从 `cursor + 1` 开始，不能当成空会话。

`session/history` 同样受限：翻页从 `beforeSeq` 往前，保留**紧邻该边界的最新连续后缀**，
裁掉更旧的记录并置 `hasMore:true`。手机以下一页的 `beforeSeq = 本页最小 seq` 继续向前补齐；
若保留最旧前缀而丢掉新端，丢掉的记录会落在下一页边界之后，造成永久缺口。

传输上限取 `outboundMaxBytes`（默认 1 MiB），作用于最终 JSON 帧。SessionService 的业务响应预算预留 5% 外壳余量，快照另受 snapshotMaxBytes 约束。
当前不含 seal/base64/AEAD 反预算；旧 E2EE 数值只属于历史实现。传输发送前检查最终字节、连接状态和背压，超限按 transport/frame-too-large 处理。

#### 5.7.2 首屏记录复用

当前连接的 `host/info.caps` 包含 `session/subscribe-resume/v1` 时，App 可在订阅请求中附带 `resume: {count, digest}`。`count` 是同一授权范围、同一会话上次首屏中完整的持久记录条数，须为正安全整数。一次请求的 40 条消息可能对应更多条记录。离线文字预览、已翻页的历史和助手临时行均不能作为复用依据。

两端使用[同一输入](../../packages/mobile-protocol/src/session-resume.ts)，对 `JSON.stringify(["session/subscribe-resume/v1", sessionId, records])` 的 UTF-8 字节计算 SHA-256，编码为 64 位小写十六进制。保持原始 JSON 顺序和字段，包括 `truncated`、`originalBytes` 和事件附加信息。对象键顺序变化也会使摘要失配。

1. Bridge 按当前连接与会话权限重新打开 `follow`，先按 §5.7.1 裁剪首屏，再核对前 `count` 条记录的摘要。缺少能力、没有有效提示、窗口移动或内容不同均返回原格式的完整首屏。游标相同不足以复用。失权时按原规则拒绝请求。
2. 匹配且增量响应符合预算时，`snapshot.records` 仅传剩余记录，全部匹配时传空数组。`resumedDigest` 标识裁剪后整组记录的摘要。`subId`、`cursor`、`header`、`hasMore`、`projections` 和 `assistantStream` 均以本次订阅为准。
3. [App](../../apps/mobile/src/protocol/session-resume.ts) 仅在收到 `resumedDigest` 时按原顺序把已提议的记录放在响应记录之前，核对完整摘要后再应用快照。未提议复用或核对失败时拒绝该增量并释放订阅。没有 `resumedDigest` 时直接使用新快照。

### 5.8 工作区分类与筛选

> **扩展（2026-10-21）**：归档三态筛选（`archived`）、归档/取消归档、置顶/取消置顶、组内排序
> （§5.8.2、§5.8.4）。顺序基线仍是**上游顺序**；桥接自持的手动顺序存在 bridge 状态文件，对 DSH
> registry 的写入只是 best-effort 镜像——原因见 §5.8.4 开头的核实结论。

#### 5.8.1 `workspace/list`

```jsonc
{ "t": "req", "id": "c_05", "method": "workspace/list", "args": {} }
```

```jsonc
{
  "t": "res", "id": "c_05", "ok": true,
  "value": {
    "items": [
      { "workspaceId": "60bf536e-…", "title": "dsh_mobie",
        "path": "D:\\dev\\agentPrograms\\dsh_mobie",
        "sessionCount": 10, "runningCount": 2,
        "createdAt": "2026-10-18T11:35:24.613Z",
        "updatedAt": "2026-10-19T14:57:39.153Z" }
    ],
    "archivedSessionIds": ["session-…"],
    "pinnedSessionIds": ["session-…"],
    "defaultWorkspaceId": "60bf536e-…"
  }
}
```

规则【协议定义】：

- 数据源是 `ctx.workspaceRegistry.list()` 的**同步内存投影**，每次调用现读，**不是流**；
  工作区变化后手机重调本方法即可（不需要订阅、不需要增量）。
- `items` 顺序 = 注册表权威顺序（`workspaceIds`），手机不得重排。
- [工作区服务](../../packages/dsh-mobile-bridge/src/workspaces.ts)按 `workspaceRegistry.resolveBySession(sessionId)` 的工作区 ID 归组。`path` 取自 `environments.mainDirectory(defaultEnvironmentId)`，仅用于展示。重名、主目录相同或改名都不能改变会话归属。不得用展示路径拼接文件名或推断执行权限。
- 受限连接只统计当前可读会话，归档和置顶集合也按权限过滤。没有可见会话的工作区可以保留名称和零计数，但 `path` 为空且不公布其默认工作区标记。
- `sessionCount` 是**过滤后**的计数，口径 = `session/list` 的**默认模式**（`archived` 缺省 `hide`，§5.8.2）：
  已排除归档行、subagent 与明确 `blank === true` 的条目。本方法**不带 `archived` 参数**，所以筛选模式为 `show`/`only` 时，
  手机看到的行数会多于 `sessionCount`；**分组标题的计数必须由手机按当前筛选结果自行统计**，
  不要拿 `sessionCount` 去对齐 `show`/`only` 的行数。未分组的数量**不在本响应内**
  （同样由手机统计 `workspaceId === undefined`）。
- `runningCount` 采用与 `sessionCount` 相同的可见范围，只统计 `running === true` 的行。空闲工作区返回 `0`。字段缺失表示数量未知。
  注意：本字段只覆盖**运行中**。审批/提问的按工作区计数由手机用 `pending/list` + 推送帧自算
  （每张卡都带 `workspaceId`，§7.6），不需要新增方法。
- `archivedSessionIds` 是**权威归档集合**（不再是「只读隐藏名单」）：三个筛选模式与
  `SessionSummary.archived` 都以它为准；手机在归档/取消归档成功后用返回值原地更新它（§5.8.2）。
  该数组是追加顺序，**不代表任何显示顺序**。
- `pinnedSessionIds` 是**权威置顶集合，也是置顶块的显示顺序**（最近置顶在前，§5.8.4）。
  **缺省 = 该宿主没有置顶集合**，手机必须隐藏所有置顶入口，不得当成空集合处理。
- `defaultWorkspaceId` 是 **bridge 配置**的默认工作区（§5.9.2），不是 DSH 的首次使用默认工作区
  （后者无公开读接口）。bridge 未配置时该字段缺省。
- 能力缺失（非 web profile 无 workspace controller）⇒ 该能力位不出现在 `host/info.caps` 中；
  手机在 caps 缺失时必须**退回平铺列表**，不得报错。

#### 5.8.2 可见性口径与归档写动作（`session/list` / `session/search` / `session/archive`）

可见性对齐桌面 `sessionVisible()`：`origin === 'subagent'` **永不下发**；归档行由请求里的 `archived`
参数决定（**缺省 `hide`**，与既有行为一致）：

| `archived` | 语义（UI 文案） | 归档行 | 非归档行 |
|---|---|---|---|
| `"hide"`（缺省） | 隐藏已归档 | ❌ 不返回 | ✅ 返回 |
| `"show"` | 全部对话（显示已归档） | ✅ 返回且 `archived: true` | ✅ 返回 |
| `"only"` | 仅显示已归档 | ✅ 返回且 `archived: true` | ❌ 不返回 |

- `session/list` 与 `session/search` 必须使用**同一口径**。非法取值（不在三值内）⇒ `protocol/args-invalid`，
  **不得静默当成缺省**——那会把「显式要求看归档」变成「看不到」。
- `SessionSummary.archived` 只出现在允许返回归档行的模式下（`hide` 模式不返回归档行，也就不带该标记）；
  `SessionSummary.pinned` 由置顶集合计算，与筛选模式无关（§5.8.4）。
- `blank === true` 的条目不进入列表、搜索或分页结果；`false` 或缺失状态仍保留，不能按“没有标题”判为空白。该过滤先于分页快照、游标及 `total` 计算，工作区计数使用同一口径。
- 创建结果返回的 `sessionId` 仍可直接订阅，不依赖先在列表中找到；首个 `turn/start` 到达后会话恢复可见并失效列表缓存。App 的新建入口先打开本地草稿，首次发送才创建宿主会话，因此草稿不依赖列表保留空白行。
- Bridge 仅返回获授权的会话摘要。父会话不可读时省略 `parentSessionId`。筛选不改变事件序号。
- 若某 workspace 过滤后 `sessionCount === 0`，`workspace/list` 仍返回该 workspace（与桌面一致：
  空工作区仍显示为分组），由手机决定是否折叠。
- 宿主没有 registry（无 `workspace/list`）时 bridge 读不到归档集合，**不把任何会话当作归档行**：
  `session/list` 返回全部非 subagent、且不为明确空白的行；此时手机也看不到归档筛选入口。
- 手机以当前归档条件读取列表和搜索，默认 `hide` 可省略。切换模式后重新读取，不使用旧模式下的在途列表结果。见[归档和搜索回归](../../apps/mobile/test/platform-business.organize.test.mjs)。
- **手机在渲染层重新应用归档可见性**：有最新 `workspace/list.archivedSessionIds` 时以该权威集合为准，
  同步修正旧行的 `archived` 标记；集合缺失时才回退到行标记。空集合也具有权威性，能表达取消归档。
  这同时覆盖刷新失败保留旧行，以及重连后工作区集合已更新但会话行仍旧的情况。

归档写动作（条件能力位，见 §3.5）：

```jsonc
{ "t": "req", "id": "c_30", "method": "session/archive",
  "args": { "sessionId": "s_…", "stopActivity": true } }        // stopActivity 可选
{ "t": "res", "id": "c_30", "ok": true, "value": { "archivedSessionIds": ["s_…", "…"] } }
```

- `session/archive` / `session/unarchive` 都返回**变更后的完整归档集合**（权威），手机原地替换本地集合。
  注意该数组是**追加顺序，不是「最近归档在前」**，不得当排序依据。
- 会话仍在运行（回合 / 子代理 / 后台任务 / 活跃计划）且**未**传 `stopActivity: true` 时，上游以
  `workspace/session-active` 拒绝；bridge 翻译为 `session/active`（`details` 保留 `{sessionId, activity}`），
  手机据此提示「会话正在运行，需先停止」。传 `stopActivity: true` 时上游先写归档再请求停止，不再拒绝。
  **只有 `=== true` 有效**：`false` 与省略等价，bridge 原样透传。
- 未知 `sessionId` ⇒ `session/not-found`；其余失败 ⇒ `session/archive-failed` / `session/unarchive-failed`。
- 取消归档是上游幂等操作（对未归档、甚至已删除的 id 也解析成功），不是错误。
- 归档与置顶互斥：归档会在同一次上游写入中丢弃该会话的置顶（§5.8.4）。

##### 会话搜索与续查

`session/search` 沿用单次请求与响应。首查传 `query` 和可选的 `archived`，响应为 `{items,hasMore,nextCursor?}`。有后续页时，客户端保持查询和归档条件不变，将 `nextCursor` 原样作为下一次的 `cursor`。App 的输入上限为 200 个 UTF-16 代码单元，Bridge 校验去除首尾空白后的查询非空、不含 NUL 且长度不超过 500。

1. [搜索适配](../../packages/dsh-mobile-bridge/src/session-search.ts)以当前可见列表建立会话 ID 到摘要的映射。独占或完整访问调用 `sessionController.searchStream`，`hide`、`show`、`only` 分别映射到 `exclude`、`include`、`only`。
2. 受限连接先求会话权限、归档条件与可见列表的交集，再将排序后的 `includeSessionIds` 交给 `sessionSearch.stream`。交集为空直接返回 `{items:[],hasMore:false}`。服务缺失或关闭时不协商受限搜索，禁止改查全库。
3. Bridge 按顺序合并 `matches` 并去重，要求唯一且完整的 `done` 终帧。只返回可见摘要，保留相关度顺序，原始命中正文、思考片段和工具参数均不下发。明确不可用返回 `capability/unavailable`，缺终帧、不完整、重复终帧或声明有下一页却无进展返回 `internal/upstream-error`，超时返回 `internal/upstream-timeout`。这些情况均不能发布部分结果或伪造空页。
4. 服务端令牌绑定接收主体、连接、授权修订、查询、归档条件与可见 ID 集，保存已见 ID 和帧预算内未发完的命中。每个接收范围最多保留 32 个搜索令牌，每个令牌有效期 60 秒。宿主 `seen`、`continuation` 只负责推进检索。Bridge 续查和回传前复核权限，游标过期或范围不匹配时返回 `protocol/args-invalid` 和 `details.restart: true`，需重新首查。App 丢弃含本连接已撤权会话的迟到页。

#### 5.8.3 手机侧分类与筛选（展示约定，非线格式约束）

- 分组顺序 = `workspace/list.items` 顺序，「未分组」固定排最后。
- 当前工作台读取 `session/list` 后按所选工作区筛选。顶栏用 `session/search` 搜索当前电脑可见会话，保留归档条件。§5.8.5 的列表分页另有独立作用域。
- 从具体工作区新建会话时沿用该工作区。从「全部工作区」进入且有可选项时，先选定工作区再创建。Bridge 按 §5.9.2 解析请求。
- 归档筛选（§5.8.2）与工作区选择独立；默认 `hide`，每次列表读取都携带当前模式。
- 重连 ready 后必须重新协调当前作用域的会话与工作区。不得因为 store 已有行而跳过同步，
  也不得把客户端内部恢复的全局默认列表覆盖到另一个工作区或归档模式。

#### 5.8.4 置顶、组内排序与顺序投影（`session/pin` / `session/unpin` / `session/reorder`）

> **为什么顺序存在 bridge，而不是 DSH registry（2026-10-21 核实）**：
> `WorkspaceView.sessionIds` 的语义是 **membership，不是显示顺序**（DSH README 原文如此）；
> DSH 桌面列表默认按 `updatedAt` 倒序（`orderBy:"updated"`），其「手动排序」模式用的是
> **浏览器本地存储**，不是 registry 数组；`insertSessionBefore` 只改 registry 数组，在桌面默认排序下
> **看不到**。因此把 `sessionIds` 当显示顺序投影，会让手机列表从「最近更新在前」变成「最早创建在前」
> ——明显回归。
>
> 结论：**`session/list` 的基线顺序 = 上游顺序**（`sessionController.list()` 返回什么就是什么），
> bridge 只在**自己保存过手动顺序**的容器内应用它；没有手动顺序的宿主行为与今天完全一致。

**顺序投影规则【协议定义】**（只作用于 `session/list`）：

1. **置顶会话在最前**，按 `pinnedSessionIds` 的顺序（最近置顶在前）；
2. 其余会话**保持上游顺序**——bridge 不得按 registry 顺序、创建时间或任何自有启发式重排；
3. 仅当 bridge 保存过某容器的手动顺序时，才在该容器**已经占据的位置槽内**按手动顺序排列，
   不移动其它容器的行。

**手动顺序的持久化（bridge 内部实现，线格式不暴露）**：保存在 bridge 状态文件
（`bridge-state.json` 的 `manualOrders`：容器 key → 完整成员顺序）。某容器的有效顺序为：

```text
effective(key) = [ ...不在 saved(key) 中的成员（保持上游相对顺序）, ...saved(key) 中仍存在的成员 ]
```

即**新会话排在该容器最前**，其余按用户拖动后的顺序；已消失的 id 被丢弃。宿主从未拖动过 ⇒ 完全不重排。

**`session/search` 不做顺序投影**，保持上游相关度顺序（§5.8.2）。

**`session/reorder`**：

```jsonc
{ "t": "req", "id": "c_31", "method": "session/reorder",
  "args": { "sessionId": "s_…", "beforeSessionId": "s_…" } }   // beforeSessionId 缺省 = 移到该容器末尾
{ "t": "res", "id": "c_31", "ok": true,
  "value": { "workspaceId": "60bf536e-…", "sessionIds": ["s_…", "…"] } }
```

- **容器** = 会话的 `workspaceId`；**未归属**会话用哨兵容器 `"__ungrouped__"`。
  `value.workspaceId` 允许且只允许取「真实 workspaceId」或该哨兵。
  `args.workspaceId` 可选，bridge 只做**一致性校验**：与推导出的容器不一致 ⇒ `protocol/args-invalid`，
  **不静默取其一**（手机通常回显它上次拿到的容器 key，含哨兵）。
- **未归属会话同样可排序**（容器是哨兵），因此 bridge **不再返回 `session/not-grouped`**；
  该错误码保留定义（§4.3）但本版不会被发出。
- `value.sessionIds` 是**该容器移动后的完整顺序**（权威），手机可直接用它渲染该分组。
- 容器成员来自当前会话列表（`show` 口径，即含归档行、不含 subagent），因此**与手机当前筛选无关**：
  无论在哪个归档筛选下拖动，写回的手动顺序都是一致的完整成员顺序。
- 对 accounted 会话，bridge 额外 **best-effort** 调用 `workspaceController.insertSessionBefore`
  同步 registry 数组；**失败只记日志，不让请求失败**——手机可见顺序不依赖它，桌面默认排序也不显示它。
  未归属会话没有 workspace 可写，因此不做这次调用。
- 参数校验：`sessionId` 非空；`beforeSessionId` 必须与 `sessionId` 同容器，否则 `protocol/args-invalid`；
  其余失败 ⇒ `session/reorder-failed`。
- `session/reorder` **无幂等键，不自动重试**（§4.4）。

**`session/pin` / `session/unpin`**：

```jsonc
{ "t": "req", "id": "c_32", "method": "session/pin", "args": { "sessionId": "s_…" } }
{ "t": "res", "id": "c_32", "ok": true, "value": { "pinnedSessionIds": ["s_…", "…"] } }
```

- 返回值是**变更后的完整置顶集合，最近置顶在前**——它同时就是置顶块的显示顺序（与归档集合相反）。
- 取消置顶是上游幂等操作。未知 `sessionId` ⇒ `session/not-found`。
- **置顶已归档的会话会被上游拒绝**（`WorkspaceArchivedSessionPinError` → 上游报通用
  `gateway/bad-request`）：bridge 映射为 `session/pin-failed`，手机应提示「需先取消归档」。
  这是本版「置顶失败」唯一可操作场景，其余失败也是同一 code。
- 宿主不广告 `session/pin`（§3.5）时，手机必须隐藏置顶/取消置顶入口，**不显示**这两种行。

#### 5.8.5 按工作区分页（2026-10-26）

能力位 `session/list/page` 是可选扩展。Bot 调度仍按列表摘要筛选，和[会话搜索](#会话搜索与续查)分别管理游标。

```jsonc
{ "t": "req", "id": "c_page", "method": "session/list/page",
  "args": { "workspaceId": "60bf536e-…", "archived": "hide", "limit": 50 } }
{ "t": "res", "id": "c_page", "ok": true,
  "value": { "items": [], "total": 120, "hasMore": true, "nextCursor": "opaque-token" } }
```

- `workspaceId` 缺省表示全局；`__ungrouped__` 表示未归属会话。`archived` 缺省 `hide`。
- `query` 是对已索引标题、会话 ID、工作目录的字面量、不区分大小写检索，不限定在手机已加载的第一页。
  尚未恢复的历史标题不会成为可搜索标题；摘要恢复后重新搜索可命中。
- `limit` 使用正整数，默认为 50，最多取 100。响应还受帧字节预算约束，实际条数可以少于 limit。
- `total` 是本次查询作用域的全部匹配数量；`hasMore` 为 true 时 `nextCursor` 必须存在。
  手机显式加载更多，按 sessionId 去重追加；工作区选择器不得用当前页条数推导其他工作区为零。
- `cursor` 是 Bridge 持有的稳定快照续页令牌，绑定接收主体、授权修订、工作区、归档模式和 query。每个接收范围最多保留 32 个快照，有效期 60 秒。
  组织状态改变、令牌过期或作用域不匹配时拒绝续页，手机重新加载第一页；不得复用旧页泄露已归档行。
- bridge 将同一时段的上游列表读取合并，并短暂缓存原始摘要；`workspace/list` 的数量统计共享该结果。
  本机会话变更后使缓存失效；归档、置顶和归属仍每次读取最新注册表，失效前的在途结果不得复活。
- 历史标题恢复仅对当前页缺标题项进行，不激活 Agent。后台只读历史生成独立、可失效的持久化摘要；
  读取较慢时返回 `titlesPending: true`，手机在当前作用域有限次重取已加载页，不阻塞首屏或丢弃已追加行。
  已有上游标题始终优先；空会话没有可用文本时保持未命名。

### 5.9 `session/create` 与默认工作区

Bridge 启动时尝试解析配置的默认工作区。`workspace/list` 只读，按当次注册表返回可确认的 `defaultWorkspaceId`。启动解析失败会记录告警，实际创建时重新核对。

#### 5.9.1 请求与响应

```jsonc
{ "t": "req", "id": "c_06", "method": "session/create",
  "args": { "workspaceId": "60bf536e-…" } }        // 或 { "cwd": "D:\\…" }，不可同时
```

```jsonc
{ "t": "res", "id": "c_06", "ok": true,
  "value": { "sessionId": "s_…", "workspaceId": "60bf536e-…" } }
```

规则【协议定义】：

- `workspaceId` 与 `cwd` **互斥**；同时出现 ⇒ `protocol/args-invalid`，bridge 本地拦截。
- 工作台仅传 `cwd` 时保持未分组，不能用同路径工作区补上归属。未传这两个字段时按 §5.9.2 解析。响应中的 `workspaceId` 可省略，共享创建仅回传 `sessionId`，刷新列表后按注册表核对归属。
- 新建到具体工作区前须确认目标默认环境只有一个可信的本机目录。创建后再次核对归属与实际环境。宿主可能已建会话但结果无法确认时按 `operation/unknown` 处理，不能改选同路径工作区重新创建。
- 独享 `session/create` 由宿主生成会话 ID，结果未知时保留草稿并核对。共享创建携带原 `operationId`，按原操作查回结果。两种模式均不自动重试（§4.4）。

#### 5.9.2 默认工作区的解析顺序（bridge 责任）

```text
1. 显式指定 workspaceId     → 采用该工作区
2. 显式指定 cwd             → 使用该目录，保持未分组
3. allowUngrouped 为 true   → 跳过默认工作区，保持未分组
4. 服务可用且配置了默认工作区 → 按 defaultWorkspacePath 解析并复核
5. 其余情况                 → 保持未分组，仍需通过会话环境核验
```

- 第 4 步按默认环境的主目录匹配注册表。唯一匹配时复核本机单目录与物理身份，无匹配时才尝试 `workspaceController.create({path})` 并核对登记结果。多项匹配、路径替换、目标环境不符或目录不可用时返回 `workspace/default-unavailable`，不自动改选或降级。仅当 `ensureDefaultWorkspace` 为 `true` 时允许补建缺失目录。
- 旧登记接口保留 `workspace/create`、`workspace/rename`、`workspace/remove`。同路径登记有歧义时拒绝创建。移除登记不删除目录或会话历史。新手机管理走[条件写与归档回执](#工作区管理和归档回执)。
- 错误码定义见 §4.3「workspace/」分组（此处不重复列表，避免两处漂移）。

### 5.10 附件上传与 prompt 引用（S14/S15）

> 目标：手机拍照/相册/文件选择后，把字节真正送到电脑端 DSH，并作为 `prompt` 的 content part。
> 约束：WS 入站帧 256 KiB、Dsh `prompt` 接受图片 base64 / 文件 receipt；因此**字节走分片、prompt 只引用
> `attachmentId`**，避免把大 base64 直接塞进 `session/send`。

#### 5.10.1 能力与限制

- `host/info.caps` 含 `"attachment"` 才可用。手机在没有该能力时不得展示/启用附件入口。
- 默认附件限额如下。分片大小和过期时间以 `attachment/begin` 回执为准。

| limit | 默认 | 含义 |
|---|---|---|
| `attachmentMaxBytes` | 20 MiB | 单个附件的原始字节上限 |
| `attachmentChunkBytes` | 96 KiB | 每个 `attachment/chunk` 的**原始字节**上限；base64 后约 128 KiB |
| `attachmentMaxCount` | 6 | 一条 prompt 的附件数量上限 |
| `attachmentTtlMs` | 30 分钟 | 暂存/提交后的附件有效期；过期后必须重新上传 |

- 图片 `mediaType` 只接受 `image/png`、`image/jpeg`、`image/webp`、`image/gif`；手机端建议先压缩成 JPEG
  （长边 ≤ 2048）再上传。单个文件按原字节保存，不做内容转换。
- `uploadId`、`attachmentId` 都是 URL-safe 标识；`uploadId` 由手机生成（8–128 字符），
  `attachmentId` 由 bridge 生成（`att_...`）。

#### 5.10.2 上传状态机

```text
begin(uploadId, sessionId, kind, name?, mediaType?, byteLength)
  → received / nextIndex / chunkBytes / expiresAt
chunk(uploadId, index=nextIndex, data=base64(bytes[offset..offset+chunkBytes]))
  → received / nextIndex
...（重复直到 received == byteLength）
commit(uploadId) → UploadedAttachment { attachmentId, kind, name, mediaType?, byteLength, expiresAt }
```

- `begin` 幂等：断线重连后用**同一个 `uploadId` + 同样的参数**再次 `begin`，从 `nextIndex` 续传；
  参数不一致（kind/session/byteLength/mediaType 等）⇒ `attachment/conflict`。
- `chunk.index` 必须等于服务端返回的 `nextIndex`；同一 index + 同一 `data` 的重发幂等返回当前进度，
  跳号/内容变化 ⇒ `attachment/invalid-chunk`。
- `data` 是**标准 base64（带 `=` padding）**，不是 base64url；decode 后不得超过 `chunkBytes`。
- `commit` 幂等：重复 commit 返回同一 `attachmentId`；`abort` 幂等丢弃暂存。
- 暂存只在**同一个 authenticated device + binding + session** 内可见；跨连接/跨会话引用一律失败。
- 建议上限（bridge 实现可更严格）：24 个并发上传、总暂存量 64 MiB；超限 `attachment/too-large`。

#### 5.10.3 上传请求示例

```jsonc
// 1) 开始
{"t":"req","id":"c_30","method":"attachment/begin","args":{
  "uploadId":"u_01J9Z8X3K2Q4","sessionId":"s_01","kind":"image",
  "name":"IMG_0001.jpg","mediaType":"image/jpeg","byteLength":184320}}
{"t":"res","id":"c_30","ok":true,"value":{
  "uploadId":"u_01J9Z8X3K2Q4","received":0,"nextIndex":0,"chunkBytes":98304,"expiresAt":1760001800000}}

// 2) 分片（第 0 片）
{"t":"req","id":"c_31","method":"attachment/chunk","args":{
  "uploadId":"u_01J9Z8X3K2Q4","index":0,"data":"/9j/4AAQSkZJRgABAQ…"}}
{"t":"res","id":"c_31","ok":true,"value":{"received":98304,"nextIndex":1}}
// ...重复直到 received == byteLength

// 3) 提交
{"t":"req","id":"c_39","method":"attachment/commit","args":{"uploadId":"u_01J9Z8X3K2Q4"}}
{"t":"res","id":"c_39","ok":true,"value":{
  "attachmentId":"att_7Kp2…","kind":"image","name":"IMG_0001.jpg",
  "mediaType":"image/jpeg","byteLength":184320,"expiresAt":1760003600000}}
```

然后发送（附件 part 只引用 id，不重复字节）：

```jsonc
{"t":"req","id":"c_40","method":"session/send","args":{
  "sessionId":"s_01","requestId":"r_01J9Z8X4","mode":"queue",
  "content":[{"type":"text","text":"看看这张截图"},
             {"type":"image","attachmentId":"att_7Kp2…"}]}}
```

#### 5.10.4 bridge → DSH 映射（bridge 责任）

- 图片：commit 时暂存原始字节（或规范化 base64）；`session/send` 时解析为
  `{type:'image',mediaType,data:base64, name?}`，由 DSH `attachments.admitPromptContent` 校验/持久化。
- 文件：commit 时调用 DSH Host `fileUploads.uploadStream({sessionId, data:AsyncIterable<Uint8Array>, name})`，
  保存返回的 `receiptId`；`session/send` 时解析为 `{type:'file',receiptId}`。receipt 在同一 Session 内有效，
  被 prompt 接受后由 DSH 的 queue/history 观察机制回收；未接受时 TTL 到期丢弃。
- 内容哈希（§4.4 的 requestId 幂等）不得包含大 base64：用 `attachmentId + kind + name + byteLength`
  计算稳定摘要即可；同一 requestId 重发必须得到相同摘要。
- 附件用尽或 abort 后从暂存删除；bridge 重启会丢失暂存 ⇒ 手机必须重新上传（`attachment/not-found`）。
- 安全：不得把附件写入可被其它设备读取的共享目录；日志只记录 `uploadId/attachmentId` 与字节数，
  不打印 base64、文件名以外的路径或内容。

#### 5.10.5 历史消息图片读取（可选 `session/attachment`）

该方法与上传 `attachment` 能力独立。宿主同时提供 `sessionController.events` 和 `attachment` 时，Bridge 才公布 `session/attachment`，客户端也须协商该位。缺能力时保留消息图片占位与文字内容，不调用上传接口或推测磁盘路径。

- 请求：`session/attachment {sessionId, attachmentId, offset?, length?}`。`attachmentId` 必须为历史消息中的 `sha256:<64位小写hex>` 持久图片引用；拒绝上传 `att_` 句柄、路径及额外字段。`offset` 默认 0，`length` 默认且上限 48 KiB。
- 响应：`{attachmentId, mediaType, bytes, width, height, offset, length, data, eof}`。`data` 为当前窗口的标准带 padding base64，`length` 为解码字节数，`bytes` 为整图字节数。响应可因出站 `maxFrameBytes` 缩短窗口；客户端按 `offset + length` 前进，严格校验边界与 `eof === (offset + length === bytes)`，拒绝无进展和元数据变化。
- 原图上限 8 MiB，像素上限 `16 * 1024 * 1024`，单边不超过 16384；只接受 PNG/JPEG/WebP/GIF。共享常量与校验集中在 [session-attachment](../../packages/mobile-protocol/src/session-attachment.ts)。图片超限明确失败，不截断整图或伪装完成。
- RC1 原生 `attachment` 只按引用读取图片，不检查会话是否存在或是否引用该图。[Bridge](../../packages/dsh-mobile-bridge/src/session-attachment.ts)先固定 `events` 截点，在获授权会话的 `user/message` 图片内容中找到匹配引用，再调用 `attachment({sessionId,attachment})`。仅知道摘要不足以取图。Bridge 核对返回的图片标识、尺寸、长度、规范 base64 和字节摘要后才缓存整图并发送分片。
- 宿主返回完整 base64，分片只降低手机传输帧的大小。Bridge 全局同时最多 2 个在途操作。短时缓存按连接、设备、绑定、连接代次、会话和图片 ID 隔离，最多 4 条、16 MiB、60 秒。命中缓存时仍逐次复核绑定、证书、授权代次、租约与连接状态。断连或停止时清缓存，迟到的宿主结果不得发布或重新缓存。
- 错误：`session/attachment-invalid`（会话未引用、格式/完整性不符），`session/not-found`，`session/attachment-unavailable`（无宿主方法/已释放），`session/attachment-too-large`（大小/像素超限），`session/attachment-busy`（并发限额），`session/attachment-read-failed`（宿主读取失败）。只读窗口可显式重试，未确认结果不能显示为图片加载完成。

---

### 5.11 交付物文件读取（S16，主机→手机字节通道）

DSH 的 `present` 工具会把「最终交付文件」以 `deliverables/presented` 持久事件声明给会话
（payload `{turn, callId, files:[{path, description?}]}`，无 size/mediaType；`path` 为主机解析后的
绝对路径）。本节定义手机按需取这些文件字节的通道。事件经既有订阅原样转发（§6.2），手机把它渲染为
交付物卡片；原文件通过声明坐标读取。可选派生 PDF 与关联资源扩展见 §5.11.6，资源只允许根文件目录内的受限相对路径。

#### 5.11.1 能力与限额

- 能力位：`host/info.caps` 含 **`"file"`** 才可用。bridge 在 Host 未组合 `fs` 服务时**不**广告该位。
- 默认限额如下，响应仍受 Bridge 实际帧预算约束。

| limit | 默认 | 说明 |
|---|---|---|
| `fileReadChunkBytes` | 256 KiB（原始字节） | 单个 `file/read` 窗口上限；base64 后 ≈341 KiB，落在 1 MiB 出站帧上限内 |
| `fileMaxBytes` | 64 MiB | 单文件总大小上限，**超限拒绝而非截断** |
| `filePreviewMaxBytes` | 8 MiB | 「可预览」判定阈值；超过仅下载 |
| `fileReadMaxInFlight` | 4 | 每连接并发窗口数（`maxInFlight` 无传输层强制点，此处自管） |
| `fileListMaxItems` | 64 | `file/list` 单次返回上限 |

#### 5.11.2 方法

四个方法全部**只读、幂等、无状态**——主机不保存任何下载会话；断线后手机凭 `(target, nextOffset)` 重发。

- `file/list {sessionId, turnWindow?, maxItems?}` → `{sessionId, workspaceRoot?, items:[…], truncated}`
  ——「本会话声明过哪些交付物」的权威投影。item 含坐标 `{seq, turn, callId, index}`、`name`、
  `description?`、`bytes?`、`kind`、`previewable`、`inWorkspace`、`absent?`。
- `file/stat {sessionId, target:{seq,index}, expectedVersion?}` → `{path, name, bytes?, version?,
  modified?, previewable, kind, inWorkspace?, eof?}` —— `version` 不透明（`FsInfo.version`），
  消费者只做相等性判断。`inWorkspace` 在 `file/list` 的条目里是必填布尔，在 `file/stat` 中可选。共享与独享的读取规则见 §5.11.4。
- `file/read {sessionId, target:{seq,index}, offset?, length?, purpose?, expectedVersion?}` →
  `{path, offset, data(base64), length, version?, bytes?, eof, kind}`
  —— 规则：`length` 超限**拒绝不缩短**（`file/too-large`）；`purpose:"preview"` 遇 `kind:"binary"`
  拒绝（`file/binary-unsupported`）；`expectedVersion` 不符 ⇒ `file/conflict`（不是 not-found）；
  `kind` 由主机对首 4 KiB 的 NUL 采样判定，**不用扩展名**。
- `file/read/abort {sessionId, target}` → `{}` —— 幂等 no-op：仅对同连接仍在途的窗口发起协作取消。

#### 5.11.3 交付物授权与坐标寻址

手机只发 `sessionId` 和 `target:{seq,index}`。Bridge 从该会话原始 `deliverables/presented` 取声明路径，检查当前连接、授权、租约及[本机目录边界](#工作区归属与执行环境)。列表扫描固定首次读取的截点，按 `turnWindow` 筛掉更早回合。直接读取仍按声明坐标核验，不要求目标出现在裁剪后的目录中。`attachment/*` 上传句柄不能替代交付物坐标。

#### 5.11.4 威胁模型与安全规则

`present` 可以声明电脑上工作区外的文件。传输文件内容还要核对连接的授权方式与当前会话的[执行环境](#工作区归属与执行环境)。

1. 共享电脑上，[App](../../apps/mobile/src/store/platform-business/files.ts) 先读 `file/stat`。只有 `inWorkspace === true` 才可继续。值为 `false` 或缺失时，App 以本地错误 `file/workspace-unverified` 终止操作。
2. [Bridge](../../packages/dsh-mobile-bridge/src/files.ts) 独立核实共享会话的本机单一根目录和文件包含关系。`file/read`、`file/preview` 转换和读取、`file/resource` 关联资源访问都要求原文件的 `inWorkspace === true`。即使客户端跳过 `file/stat` 直接请求，工作区外或无法确认归属的文件也必须返回 `permission/denied`。关联资源还须满足 §5.11.6 的目录和类型限制。
3. 独享电脑的所有者可预览和下载工作区外的已声明文件，无需额外确认。仍须核对会话环境、声明坐标和访问权限。
4. 审计只记坐标、偏移、字节数、结果与工作区外标志，不记录内容。超过限额时拒绝读取，文本渲染上限由手机控制。

`file/read` 每个窗口在派发前、异步读取期间及发布前复核原连接授权（§8.3）。退出连接或撤销共享会话访问会退役相关读取。客户端按连接或会话的授权错误处理，协议没有专用的 `file/revoked`。

#### 5.11.5 错误码

`file/not-found`（坐标无对应声明或文件已消失）、
`file/too-large`、`file/not-regular-file`、`file/binary-unsupported`、
`file/conflict`（retryable）、`file/unavailable`。均不加入 `FATAL_CODES`：
文件读失败是方法级错误，不关闭连接。

共享会话的工作区检查失败时，Bridge 使用既有 `permission/denied`。`file/workspace-unverified` 是 App 在发起内容请求前给出的本地错误。撤权按 §8 处理。

---

#### 5.11.6 可选富预览扩展

原 `file` 四方法和 `kind` 语义保持兼容；查看器按扩展名选择，不把二进制下载标记当成无法渲染。新增能力分别协商，未协商的新方法以 `protocol/unsupported-capability` 拒绝；不会向旧客户端推送新帧。

| 能力 | 方法与参数 | 返回 |
| --- | --- | --- |
| `file/preview` | `file/preview/stat {sessionId,target,format:"pdf",expectedSourceVersion?,expectedVersion?}` | `{name,bytes,version,sourceVersion,missingFonts:string[]}` |
| `file/preview` | `file/preview/read` 同上并加 `offset?,length?` | `{data(base64),length,offset,bytes,eof,version,sourceVersion}` |
| `file/preview` | `file/preview/abort {sessionId,target,format:"pdf"}` | `{}` |
| `file/resource` | `file/resource/stat {sessionId,target,relativePath,expectedSourceVersion?,expectedVersion?}` | `{name,bytes,version,sourceVersion}` |
| `file/resource` | `file/resource/read` 同上并加 `offset?,length?` | 与 `file/preview/read` 相同 |
| `file/resource` | `file/resource/abort {sessionId,target}` | `{}` |

`target` 始终为 `{seq,index}`。扩展要求源文件和资源具有稳定版本及大小；旧宿主无法提供时返回 `file/unavailable`，原 `file` 下载仍可用。App 首先完成原文件工作区确认，`stat/read` 传原文件 `expectedSourceVersion`，并把扩展 `stat` 返回的 `version` 固定到后续每个窗口；分片偏移从 0 开始，最大 256 KiB。短读、源变化或版本不符不展示部分结果。

`file/resource` 仅接受 HTML/HTM/MD/Markdown 根文件。`relativePath` 逐段 URL 编码一次，不含查询参数或片段；解码后必须为同目录及子目录相对路径，拒绝 `..`、绝对路径、协议、反斜线、NUL/控制字符、冒号、残留百分号、问号和井号，并通过宿主 `resolve` 后的 `contains` 检查符号链接。根 HTML 可读 `.js`/`.css` 和支持图片；Markdown 仅图片（PNG/JPEG/GIF/WebP/BMP/ICO/SVG）。资源每个最多 4 MiB，App 清单最多 64 个、源文件和依赖合计最多 32 MiB。HTML 只收集直接引用的经典脚本和样式，不递归解析模块导入、CSS URL/import 或动态请求；脚本无运行时主机文件读取接口。

`file/preview` 仅在宿主 `officeKit.convert` 和转换代次可用时公布，当前格式为 PDF，输入支持 DOC/DOCX/PPT/PPTX。宿主也支持 XLS/XLSX，App 表格不走转换。源文件先做真实读授权，转换前后核对源路径、版本、大小及引擎代次。PDF 结果最多 64 MiB。Bridge 按连接、绑定、设备和坐标隔离缓存，全局最多 64 MiB、8 项，TTL 为 5 分钟，最多 2 个转换、32 个在途扩展操作。App PDF 渲染上限为 32 MiB。`version` 为派生 PDF 身份，`sourceVersion` 为原文件身份，二者不可混用。断连、取消、过期后旧 PDF token 不重建，需重调 `stat`。

两组方法在源文件读准入、各窗口及派生内容发布前复查绑定、设备、证书、epoch、租约和源版本；连接关闭/服务释放取消任务和清缓存。取消后即使宿主转换忽略信号也不回填。`file/resource/abort` 取消同连接同根的所有资源请求，`file/preview/abort` 取消转换并清该根 PDF 缓存。

新增方法级错误：`file/resource-forbidden`（路径/类型/包含关系拒绝）、`file/preview-failed`（转换失败）、`file/preview-busy`（预算占用）、`file/cancelled`（已取消）；超限和冲突复用 `file/too-large` / `file/conflict`。不加入连接致命错误。App 所有查看器离线运行，HTML 交互框架隔离且渲染阶段不暴露原生消息桥；用户行为边界见[App 使用](../app/usage.md)。

### 5.12 设备工具通道

> §5.12.1–§5.12.6 记录兼容客户端的 `device` 通道。Bridge 另支持显式协商的 `device-control/v2`，按来源策略及手机侧资源和任务授权执行。当前托管 App 仅登记本机助手来源。类型和校验见 [device-control.ts](../../packages/mobile-protocol/src/device-control.ts)，手机操作见[手机控制](../app/device-control.md)。

当前 v2 的 UI 动作继续复用既有 `effect` 与 `verification: passed|failed|not_checked`，不新增方法或能力位。动作结果可在受限 `result` 内附 `verificationDetails`（`kind`、固定 `reason`、`waitedMs`、`stable`、可选 `changed`）及无图 `observation`。完整 `result` 仍受共享 `maxOperationBytes` 限制，动作后原生观察另设累计 UTF-8 预算。新观察必须由手机权威登记到同一来源/任务/代次/应用，成功登记才返回 `observeRequired:false`；没有新观察或旧 APK 不支持时继续显式观察。静稳/画面变化不等于业务成功，未核验的已派发操作不自动重放。核验策略与设备验收集中在[手机控制指南](../app/device-control.md)。

方向与 §5.11 相反：DSH 侧经 bridge 注册 `device_*` 工具，执行体在手机上。
**首个 bridge→手机的 `req` 方向**（协议此前所有 req 都是手机→bridge）。

#### 5.12.1 能力位与上报

- 能力位：`host/info.caps` 含 **`"device"`**；bridge 未组合 `tools` 服务时不广告。
- 手机每次连接成功后**必须**上报 `device/capabilities`（req，手机→bridge）：
  `{tools:[{id, v, granted?, state}]}`，`state ∈ granted|partial|denied|unavailable|unsupported`。
  报告按连接代作废——重连后 bridge 在收到新报告前拒绝一切派发（`device/not-ready`）。
- **自报不算授权**：bridge 以 `StoredDeviceGrant`（持久于 bridge store，含 `authEpoch`——
  epoch 前进即作废）为真相；有效工具集 = 手机报告 ∩ bridge 授权 ∩ 逐请求鉴权。
- 授权入口（D1 唯一）：`device/grant {toolId, scope, expiresAt?}` / `device/revoke {toolId?, scope?}`
  （req，兼容客户端→Bridge）。

#### 5.12.2 scope 语法（读写分离）

`<tool-class>.<verb>:<target>`，如 `fs.read:/DCIM`、`media.search:*`、`calendar.read:*`。
**`fs.read` 不蕴含 `fs.write`**（反之亦然）。写工具属 D2 且**默认不注册**：只有主机配置
`deviceWriteEnabled: true` 时 `device_fs_write` 才出现在 DSH 工具表（fail-closed，见 §5.12.5）。
覆盖判定：精确相等、`*` 全量、或按分隔符的路径前缀（`/DCIM` 覆盖 `/DCIM/Camera/x.jpg`，
**不**覆盖 `/DCIM-evil`）。

#### 5.12.3 帧与方法

| 名称 | 方向 | 形状 |
|---|---|---|
| `device/capabilities`（req） | 手机→bridge | §5.12.1；返回 `{accepted, effectiveTools}` |
| `device/tools/list`（req） | 手机→bridge | 返回 `{grants:[StoredDeviceGrant]}` |
| `device/grant` / `device/revoke`（req） | 手机→bridge | §5.12.1 |
| `device/tool/call`（**req，反向**） | bridge→手机 | `{callId:"dc_*", tool, scope?, args, deadlineMs}`；手机回 `{t:"res", id, ok, value:{accepted:true,callId}}`（受理）或错误（快速拒绝）；最终结果以 `device/tool/result` 为准 |
| `device/tool/cancel`（req，反向） | bridge→手机 | 尽力取消；手机仍必须回一条结果（`device/cancelled`）；幂等 |
| `device/tool/result`（push） | 手机→bridge | `{callId, ok, value?|error?, durationMs?}`——**每 callId 恰好一条** |
| `device/tool/progress`（push） | 手机→bridge | 可选进度 `{callId, seq, phase?, done?, total?}`；丢号不失败 |

载荷预算**按原始字节计**，两端共用同一常量 `DEVICE_TOOL_RESULT_MAX_BYTES`（180 KiB，定义在
`packages/mobile-protocol/src/constants.ts`）：`device/tool/result` 的 `value` ≤180 KiB raw，
`device_fs_write.data` 解码后亦 ≤180 KiB raw。180 KiB raw 经 base64 膨胀到 245,760 字节，
仍低于 256 KiB 入站上限，留约 16 KiB 信封余量。两个方向都必须在**构造帧之前**拒绝超限
（`device/too-large`），**不得截断**：截断会被当成"完整结果"，而超限帧会触发致命的
`transport/frame-too-large` 直接关连接。

#### 5.12.4 派发语义

- `callId` 由 bridge **每次派发新生成**（`dc_*`），故"同 callId 不同参数"在 bridge 侧不可达；
  `device/conflict` 由**手机**在同一连接内收到重复 callId 时发出。已 settle 的 callId 再收到
  result 帧按幂等忽略（bridge 只保留最近若干条结果用于诊断，不构成跨重连的重放承诺）。
- 超时：`deadlineMs`（默认 30s，上限 120s）内无结果 ⇒ bridge 发 cancel 并判 `device/timeout`；此后迟到的结果记审计但丢弃。
- 断线：手机连接断开 ⇒ 该连接全部在途调用立即 `device/offline`；不承诺跨重连恢复。
- 吊销：派发前 Bridge 复核当前连接的准入（§8.3）。
- DSH 工具执行必须观察 `exec.signal`：模型取消 ⇒ `device/tool/cancel` + `device/cancelled`。

#### 5.12.5 工具集（写工具默认关）

| DSH 工具名 | tool id | scope | 说明 |
|---|---|---|---|
| `device_fs_list` | `fs.list` | `fs.read:<root>` | 列目录（D1 仅应用自有目录，SAF 根 D2 引入） |
| `device_fs_read` | `fs.read` | `fs.read:<prefix>` | 窗口读文件（默认 64 KiB，单次 ≤180 KiB 原始字节） |
| `device_media_recent` | `media.search` | `media.search:*` | MediaStore 最近照片/视频元数据（`READ_MEDIA_*`） |
| `device_calendar_upcoming` | `calendar.read` | `calendar.read:*` | 日程只读（`READ_CALENDAR`） |
| `device_fs_write` | `fs.write` | `fs.write:<prefix>` | **仅当 `deviceWriteEnabled: true` 时注册**；失败关闭，见下 |

`device_fs_write` 是唯一写工具，出现时受三重闸门：①DSH `tools/pre-execute` 的 `{kind:'ask'}`
审批（每调用一次）；②手机侧 L2 策略引擎（rw grant + WriteTicket）；③**每一次**写都弹手机本机
确认对话框（展示完整路径与字节数，票据只解决策略层授权，**不**免除人工确认）。手机侧执行器
**再次校验**路径必须落在内核允许根内（bridge 的 scope 只是建议），写路径同样如此；权限缺失映射
`device/permission-denied`。审计纪律同 §5.3：只记 id/字节数/decision，永不记内容。

#### 5.12.6 错误码

`device/not-ready`(可重试)、`device/unknown-tool`、`device/scope-not-granted`、
`device/permission-denied`、`device/special-access-required`、`device/timeout`(可重试)、
`device/cancelled`、`device/conflict`、`device/offline`(可重试)、`device/too-large`、
`device/not-foreground`(可重试)、`device/user-rejected`、`device/revoked`、`device/unavailable`。
均不加入 `FATAL_CODES`。

### 5.13 运行中发送与队列更新

`session/send` 的 `mode: "queue" | "steer"` 由宿主处理。App 在发送待确认时显示乐观行，最终以 `inbox` projection 为准；缺少 projection 表示未知，空 projection 才表示队列为空。

follow 流只转发 `event` 与 `assistant` 帧，不推送 projection 变更。托管 App 以快照或 `session/projections` 的 `inbox`（及其 `asOfSeq`）为基线，按 DSH `inboxProjectionDefinition` 的规则把之后的 `agent/inbox/spliced` 实时事件折叠进队列：排队发送、插入当前回合（next-turn 移到 next-step）、步骤或回合边界的认领以及移除，各自对应一次 splice。快照记录已包含在基线中，不再重复折叠；`asOfSeq` 早于已折叠位置的读取不覆盖队列。splice 无法应用或缺少基线时，队列标为未知并重读 `session/projections`。

App 在完整原始列表上应用 splice，再仅将 `role=user` 且 `source.kind=user` 的普通输入计入可操作队列。`source.rpcId` 可缺省，仅用于关联请求。内部通知、提问回执、来源缺失或未知的条目不提供队列操作。聊天记录仍可展示用户对提问的回答。

当前队列写方法为 `session/queue/update {sessionId, itemId, action}`，能力位 `session/queue` 依赖宿主 `updateQueue`。共享调用还需原 `operationId`。`itemId` 是宿主队列 UserMessage 的真实 MessageId，手机本地乐观行不得当作已确认 itemId。App 发出请求前复核目标仍在当前可操作队列中，编辑只接受纯文本项。

`prompt`、`cancel` 和 `updateQueue` 只有收到宿主明确的 `accepted: true` 才回报受理。已派发但缺少有效回执时保留 `operation/unknown`，断连后查原操作和队列状态，不重新执行。受理不能证明对应回合已经开始或结束。

- `action: {kind:"remove"}` 移除仍在等待的项目。
- `action: {kind:"steer"}` 只适用于仍运行回合的 next-turn 项；宿主确认是否可打断。
- `action: {kind:"edit", content:[{type:"text",text}]}` 在协议中定义且只接受文本；当前托管 App 为可确认的纯文本项目提供编辑，并支持移出和插入当前回合。
- 成功返回 `{accepted:true}`。未在 follow 时随后重读权威 projection；follow 中由实时 splice 更新队列。`session/queue-item-not-found` 表示该项已被认领或移除，`session/steer-unavailable` 表示该项已在 next-step 或回合已结束；两者都说明本地行已过期，App 无论是否在 follow 都会重读 projection 收敛。其他写操作失败不自动重放。

类型见 [methods.ts](../../packages/mobile-protocol/src/methods.ts)。

---

### 5.14 会话目标管理

可选接口与类型见 [goals.ts](../../packages/mobile-protocol/src/goals.ts)。此接口对接宿主本地 `ctx.goals`，通过 `sessionController.resolveAgent` 定位精确会话 Agent，不伪造用户消息或调用取消回合。

| 方法 / 同名 capability | 参数 | 返回 |
| --- | --- | --- |
| `session/goal/get` | `{sessionId}` | `{goal: GoalView \| null}` |
| `session/goal/update` | `{sessionId, ref:{id,revision}, action}` | `{goal: GoalView \| null, cleared?:{id,revision}}` |

`GoalView` 包含 `id`、`revision`、`objective`、`phase`、`maxGoalRounds`、`roundsStarted`、`createdAt`、`updatedAt`、`activation`，受阻时有 `blockedReason:{code,message}`。持久 `goal` 投影保持宿主真实形状 `{goal:GoalSnapshot,roundsStarted,createdAt,updatedAt}`；`activation` 只来自直接服务读取，取 `armed` 或 `disarmed`，不能由持久 `phase` 推断。服务不可用、读取失败与无目标（`null`）分别表达。

写入 action 为 `{kind:"edit",objective?,maxGoalRounds?}` 或 `{kind:"pause"|"resume"|"clear"}`。编辑至少提供一项；objective 为非空文本，移动通道上限 32000 字符，轮数上限为正安全整数，可低于已开始轮数。编辑保留原阶段和 activation；恢复仅在 active/paused/blocked 且预算有余时由宿主受理。暂停及清除不取消当前回合，clear 返回下一 revision 的 tombstone 并保留会话记录。此扩展不提供 create/complete/block。

读写能力分别按本地服务方法公布，缺少能力时客户端只读。更新要求当前平台授权，并传递界面打开时的目标引用做 CAS；`goal/stale-revision`、`goal/not-found` 与 `goal/invalid-transition` 后刷新权威状态、不自动重放。其他目标错误 `goal/invalid-params`、`goal/unavailable`、`goal/operation-failed` 同样不自动重试。跨主机、连接和会话的在途结果不得影响新范围。

### 工作台会话协作

方法总表中的 `session/timeline/*`、`session/team/*` 和 `session/activity/send` 分别协商同名 capability，限当前独占实例所有者的工作台连接。`sessionId` 指向可见、未归档的主会话。写入使用 UUID v4 `operationId`。字段和校验见[协议定义](../../packages/mobile-protocol/src/timeline.ts)，与 `session/goal/*` 分开。

仅 `session/team/get` 与 `session/team/update` 允许凭已创建的 ID 访问宿主目录中 `blank: true` 的本机普通根会话。Bridge 仍校验归档、来源、环境和活跃根对象。App 显式选择开启或关闭时先读取，状态不符才写入并回读，确认目标状态后才上传和发送。跟随电脑默认跳过 Team 请求。空白会话仍不在手机列表中展示。

已协商 `session/timeline/get` 但当前会话未启用时间线时，返回 `enabled: false`、空树列表、空讨论和空报告，拒绝时间线写入。Bridge 在进程内按账号与操作 ID 合并在途写入并短期保留回执。同一操作 ID 更换方法或参数会返回 `session/request-id-conflict`。重复读取 Team 和时间线结果时重新获取当前状态。

[会话活动](../../packages/dsh-mobile-bridge/src/activity.ts)按当前会话核对归属。子代理历史每页重读名册，沿父链检查权限，按 `subagent` 地址调用 `events`，只返回子代理描述事件之后的记录。缺少名册、投影或事件读取能力时不开放子代理历史。直发另需可接续的目标和可验证的父链环境。后台作业只列出 `owner` 属于该会话且未标记 `attached: true` 的项目，读取输出和停止时再次核对归属。能读取输出不代表能停止作业。

- 时间线快照用 `activeTreeId` 标识当前树。`done` 记录已完成步数与总步数，`timeShare` 用于同级加权。`periodsMs` 可省略。报告的 `start`、`end` 是毫秒时间戳，`level` 为层级，`children` 只引用实际子报告 ID。`source: no-activity` 与未收到报告分开表达。`truncated` 表示部分记录未返回，不能据此判定历史记录不存在。
- `annotate` 接受任务树、任务或报告 `target` 及 `text`。`control` 只接受任务树或任务，另传 `intent`（`pause` 或 `resume`）。两者正文上限 4000 个 UTF-16 代码单元。`priority` 传 `tree`、`task` 和 `priority`（P0 至 P3 或 `null` 清除显式设置）。
- 讨论保存、智能体通知与控制生效分别判断。`notification: unknown` 可能出现在已保存讨论的成功响应中。`control.delivery: accepted` 表示送达，实际效果核对 `control.outcome` 和任务状态。暂停不调用回合停止。
- 子代理消息仅接受非空文本，最多 16000 个 UTF-16 代码单元。收件箱回执不代表子代理已经处理消息。遇到 `operation/unknown` 或断线丢失回执时，按原会话刷新核对，禁止自动重放。`operationId` 不保证跨进程永久去重。
- `team/mode` 在实时流与历史中都只推进事件序号，不显示聊天行。该事件可以早于持久化，开关是否生效由会话详情回读确认，写入失败或结果未确认的提示保留。

### 5.15 主会话回合结束通知

类型与校验见 [notifications.ts](../../packages/mobile-protocol/src/notifications.ts)，bridge 实现见[通知服务](../../packages/dsh-mobile-bridge/src/notifications.ts)。`notification/subscribe` 为可选能力：客户端确认能力后显式订阅，服务端仅向已协商并订阅的有效连接发新帧。缺少能力的连接不接收回合结束通知，审批和提问仍走各自通道。Bridge 直接向客户端推送。托管连接另按当前会话 ACL 过滤。

`notification/subscribe` 接受空对象或上次游标，`notification/unsubscribe` 接受空对象并返回空对象；新连接需重新订阅。游标是 `{hostBootId:string,seq:非负安全整数}`，独立于聊天事件的 `seq`，按电脑/绑定保存。正常订阅与后续实时帧示例：

```json
{"t":"req","id":"n1","method":"notification/subscribe","args":{"cursor":{"hostBootId":"hb_demo","seq":28}}}
{"t":"res","id":"n1","ok":true,"value":{"cursor":{"hostBootId":"hb_demo","seq":28},"events":[],"reset":false}}
{"t":"notification/event","event":{"id":"hb_demo:29","cursor":{"hostBootId":"hb_demo","seq":29},"kind":"session/turn-ended","sessionId":"s_demo","turn":4,"seq":150,"at":1793192400000,"outcome":"succeeded","reason":"completed"}}
```

事件字段：`id` 为宿主启动代次内稳定身份，`cursor` 为通知流位置；`sessionId`、`turn`、`seq`、`at` 分别是源会话、回合、持久源事件序号及毫秒时间戳；`workspaceId` 可选；`reason` 保留宿主原因字符串。`outcome` 为 `succeeded | failed | error | cancelled | interrupted | unknown`，未知原因不冒充成功。

bridge 只处理宿主实时提交的主会话 `turn/end`，排除子代理、恢复种子以及修复/分叉产生的合成结束；无须扫描历史、订阅每个会话或激活 Agent。`completed` 映射成功，`blocked/max-tokens` 映射失败，`error` 映射错误，用户 `aborted` 映射取消，其他中止映射 interrupted；其他原因保持 unknown。回合结束不等于自动继续目标完成，普通工具失败后仍继续运行不产生回合终止通知。

事件环只保留当前 bridge 进程内最近至多 256 项，不是持久通知历史。正常重连返回游标后的 `events` 供静默恢复，不重新弹出历史完成提醒；首次订阅、启动代次变更或游标已超出事件环（含高于当前序号）时返回 `{cursor:当前游标,events:[],reset:true}`。例如传入旧 `hostBootId` 时应更新基线，不能据空 events 宣称离线期间没有任务完成。负数或非法 cursor 返回 `protocol/args-invalid`，非法事件帧返回 `protocol/bad-frame`。

托管 App 在当前连接和授权范围内处理实时通知，按同一范围保存游标，并静默对账恢复事件。系统通知可打开 App 外壳，平台通知动作列表为空。审批和提问在会话内提交，手机授权由 ControlService 管理。送达依赖活跃业务连接和 Android 通知权限。[App 开发](../app/development.md#平台登录手机接入与托管连接)

支持 `notification/pending` 的托管 Bridge 仅向当前获授权的连接推送 `{t:"notification/pending",event:{id,kind,state,sessionId,pendingId,at,expiresAt}}`。`kind` 为 `approval` 或 `question`，`state` 为 `opened` 或 `closed`，同一事项的开启与结算使用同一 `id`。宿主恢复的待办只进入权威列表。App 对 `opened` 重读 `pending/list` 并核对当前授权和期限，对 `closed` 取消对应通知。共享会话另核对访问修订。

回合通知可同时带 `pushEventId`，用于与独立推送按同一稳定事件 ID 去重。独立推送平台接口见[平台协议](platform.md#独立推送)。

### 5.16 已有定时计划管理

**RC1 工作台不协商任何 `schedule/*` 能力。** 宿主按整台电脑列出计划，仅凭任务 ID 无法证明投递所属会话及下述完整记录和状态的比较条件。Bridge 不转发全局目录或模拟写入。App 隐藏工作台「定时计划」，独立 Bot 的个人定时任务不受影响。

以下保留既有线协议及旧实现语义，供历史回执核对。

类型/严格请求解析与白名单响应解码见 [schedules.ts](../../packages/mobile-protocol/src/schedules.ts)，适配见 [ScheduleService](../../packages/dsh-mobile-bridge/src/schedules.ts)。这些是可选 RPC，不新建计划、会话或第二个 scheduler。`schedule/read` 同时门控 catalog/get，其余方法分别使用同名 capability；实际协商缺失时不派发。

| 方法 | args | value |
| --- | --- | --- |
| `schedule/catalog` | `{}` | `{schedules: ScheduleCatalogEntry[]}` |
| `schedule/get` | `{sessionId,id}` | `{schedule: ScheduleCatalogEntry}` |
| `schedule/history` | `{sessionId,id,limit?,before?}` | `{id,records,earlierRecordsUnavailable,earlierRecordsPruned,retention,nextBefore?}` |
| `schedule/update` | 完整 CAS + `title?,prompt?,change?`，至少一项 | `{schedule: ScheduleCatalogEntry}` |
| `schedule/delete` | 完整 CAS | `{id,deleted:true}` |
| `schedule/pause` / `schedule/resume` | 完整 CAS | `{id,changed,record,status}` |
| `schedule/run` | 完整 CAS + `requestId` | `{id,requestId,outcome:"accepted",messageId,deliveredAt}` 或 `{id,requestId,outcome:"unknown"}` |

`ScheduleRecord` 为 `{id,title,prompt,scheduledAt,kind,...规则字段}`：kind 为 `after`（afterSeconds）、`at`、`every`（everySeconds）、`daily`（time/timeZone）、`weekly`（另含 weekdays）、`cron`（expression/timeZone）。目录条目在完整记录上增加 sessionId、`status: active | paused | inactive` 及可选 lastDelivery；inactive 是已结束，不等于 paused。paused 的 scheduledAt 是保留目标，不表示正在等待触发。

完整 CAS 为 `{sessionId,id,expected:ScheduleRecord,expectedStatus}`。expected 必须保留整个原规则、标题、提示及 scheduledAt，使用 `scheduleRecordOf` 去除 sessionId/status/lastDelivery；expected.id 必须匹配 id。宿主在同一串行事务中比较记录值与状态，不提供额外单调 revision，ABA 后值相同仍可匹配。冲突刷新权威详情、保留草稿，不自动覆盖或重试。未知请求键拒绝；读取结果只投影已知公开字段，不转发宿主内部元数据。

`change` 只允许以下一种规则：`{kind:"at",at: RFC3339含偏移 | {date,time,time_zone}}`、`{kind:"every",every_seconds}`、`{kind:"daily",daily:{time,time_zone}}`、`{kind:"weekly",weekly:{time,time_zone,weekdays}}`、`{kind:"cron",cron:{expression,time_zone}}`。after 仅为既有记录类型，修改单次时间用 at。间隔至少 60 秒；星期采用 ISO 周一 1 至周日 7；Cron 为五字段 Vixie，日期与星期均受限时取 OR。保存的周期规则使用 UTC/IANA timeZone，不随手机当前时区覆盖；输入使用 time_zone。夏令时由宿主解释：重叠选较早一次，单次不存在时间拒绝、周期不存在时间跳过。只改标题/提示或等价规则不重设目标，变更时间规则可重新锚定。

历史默认一次 20 条、limit 1–100，before/nextBefore 是排他的 messageId 游标。每条记录含 scheduledAt、deliveredAt、messageId 及可选 prompt；retention 为宿主实际天数/条数策略，earlierRecordsUnavailable 与 earlierRecordsPruned 分别表达不可用和被清理。lastDelivery、history 与 run accepted 都只证明 durable inbox 接收，不证明模型开始或业务完成。

暂停保留 id、规则、目标及历史，只排除后续定时扫描，不撤回排队消息。暂停时可编辑，仍保持 paused；恢复未来目标继续等待，过期单次补投一次后结束，周期按上游 latest-only 合并，不逐次补发遗漏。立即运行允许 active/paused，将提示投递到原会话并记录原生 history，不改变计划状态/原目标；手动 history 的 scheduledAt 是本次手动时刻。inactive 不能恢复或运行。删除连同历史与手动去重账本移除，已排队消息保留。

Host 扩展先把 requestId 及完整 expected/status 持久写入原 task 的 runRequests（初始 unknown），然后才尝试 followup/flush；确认持久 inbox 和 history 后返回 accepted。相同 requestId/完整参数返回原结果且不再派发，不同参数返回 `schedule/request-conflict`；每计划至多 1000 条且不淘汰，超限为 `schedule/run-limit-reached`。中断、flush 或最终写入失败保留 unknown，无 messageId/deliveredAt，不保证送达；客户端不得自动改用新 requestId 重投。所有计划写入在超时/断线/unknown 后均先查实际计划、会话和历史，不自动重放。

移动通道预算：title 最多 120 字符、prompt 最多 64 KiB UTF-8、目录最多 1000 项、目录/历史值最多 512 KiB JSON UTF-8，另受实际帧上限约束。超限返回 `schedule/limit-exceeded`，不截断规则或 CAS。错误另有 `schedule/invalid-params`、`unavailable`、`unsupported`、`not-found`、`conflict`、`ended`、`cursor-not-found`、`forbidden`、`operation-failed`、`result-unknown`；拒绝与副作用未知分开，宿主原始异常文本不透传。

历史基线 DSH `0.2.1-rc.2` 曾按实际方法提供目录、历史与启用计划编辑。暂停、恢复、立即运行和带记录与状态比较的删除依赖[当时的 Host 扩展](../../tools/host-extensions/schedule-v1/README.md)。该扩展受旧版本及源码哈希约束，不适用于 RC1。

### 5.17 可信插件交互

类型与限额见 [plugin-interactions.ts](../../packages/mobile-protocol/src/plugin-interactions.ts)，服务见[注册表](../../packages/dsh-mobile-bridge/src/plugin-interactions.ts)。可选 `plugin/interactions/v1` 只在 bridge 成功提供 `mobileInteractions` 时公布；可信进程内 provider 通过 `register(callerCtx,definition)` 注册原会话卡片及 handler，随其 Cordis 生命周期退役。这是 bridge 新增服务，不是原始 DSH 的通用 native-action 接口；工具结果的 dsh-mobile/view 或 dsh-go/view 仍只读，不能授予动作权。

| 方法 | args | value |
| --- | --- | --- |
| `plugin/interactions/list` | `{sessionId}` | `{views:[{viewId,token,expiresAt,pluginId,title,text?,actions}]}` |
| `plugin/interactions/invoke` | `{sessionId,viewId,token,actionId,requestId,values?}` | `{status:"completed"|"unknown",effects}` |
| `plugin/interactions/cancel` | `{sessionId,viewId,token}` | `{cancelled:true}` |

actions 含 actionId、label 和可选 fields；fields 是 text、select、multiselect、confirm，支持 required，必填确认须为 true。values 只允许已声明字段与选项，值为 string/string[]/boolean。三个接口均要求当前平台授权、协商能力及精确会话；bridge 在签发和调用前后复核绑定、证书、authEpoch、连接/授权租约、实际 Agent 和可见非归档会话，不接受工具 metadata 指定的执行路径。

租约绑定设备、实际连接、原会话及 provider；有效 60 秒、单次消费，调用前登记 receipt。相同 requestId 和参数只附着原结果，不同 requestId 返回 consumed、不同参数返回 conflict；进程内 receipt 保留窗口为过期后 120 秒，不承诺重启后幂等。handler 最多等待 3 秒，异常或超时按 unknown 且 effects 必须为空；取消/断连/过期/provider 注销发出 AbortSignal，不能回滚已发生副作用或强制终止任意插件代码，不自动重试。

effects 闭合为 `{type:"insert"|"copy"|"toast",text}` 或 `{type:"refresh"}`，至多 4 个；不接受 URL、命令、JavaScript 或自动发送。App 在原始点击起 3 秒内且仍在同电脑/绑定/连接/聊天与前台才应用效果，刷新/RPC 不续这个期限；insert 还需同 draftRevision。关闭面板尽力取消未用租约，后台/切换退役原作用域，迟到结果丢弃。copy 由新 APK 原生方法复核原期限、前台及 Activity 焦点；旧 APK 缺方法明确不可用。

每次最多 16 张卡、每卡 8 actions、每 action 8 fields、每选择 16 options；单字段文本 1000 字符、values 总量 4096 字节、单卡 16 KiB。返回 insert/copy/toast 分别最多 2000/8000/160 字符；拒绝未知结构。错误使用 `plugin/invalid-params`、`unavailable`、`limit`、`view-expired`、`view-consumed`、`request-conflict`、`handler-failed`。App 界面及原生复制需相应新版本，当前无本阶段截图或设备实测结论。

### 5.18 NAS 共享目录只读访问

`nas/read/v1` 由配置了 NAS 根目录的托管 Bridge 在 `host/info` 公布。方法只接受当前已认证的 `mobile/v3`，通过现有连接向选定实例请求目录及非持久文件数据。[平台授权](platform.md#nas-共享目录)

| 方法 | 请求 | 结果 |
| --- | --- | --- |
| `nas/list` | `{}` | `{resources:[{resourceId,displayName}]}` |
| `nas/directory` | `{resourceId,path}` | `{entries:[{name,kind,size}],truncated}`，`kind` 为 `file` 或 `directory`，目录的 `size` 为 `null` |
| `nas/read` | `{resourceId,path,offset,length,version?}` | `{bytesBase64,offset,size,version}` |

`path` 是相对目录分段数组，空数组表示共享目录根。拒绝绝对路径、`..` 和链接，文件只能从本地配置的共享目录根下读取。首个窗口从偏移量 0 开始，后续窗口携相同文件版本，版本变化需要重新打开。目录最多 200 项，单文件最多 20 MiB，每个原始窗口最多 64 KiB。大小、安全检查和线格式见[共享类型](../../packages/mobile-protocol/src/platform-nas.ts)。

### 工作区归属与执行环境

[环境核验](../../packages/dsh-mobile-bridge/src/workspace-environment.ts)将注册表归属与当前会话实际使用的目录分开检查。新会话从目标工作区的默认环境起步。已有会话还须核对同一事件截点上的工作目录、执行主机和环境状态，并与注册表、本机物理目录、沙箱允许的根目录和可用执行主机一致。共享路径、目录名称、目录缓存和手机传来的路径都不能独立授权。

发送、修改队列或会话设置、执行命令、允许审批、回答提问、协作写入、工作区审查与交付物读取等操作要求可验证的本机单目录环境。多目录、远程主机、额外可写根、环境证据缺失或读取期间目录被替换时，拒绝相关操作或停止交付结果。创建或写入已派发时按原操作查证。单独拒绝审批仍需原事项及当前答复权。

### 5.19 工作区累计 Git Diff 与只读文件树

可选能力位 `workspace/git-diff` 与 `workspace/tree` 仅在独占连接按需公布，所有请求均以当前 `sessionId` 核验出的[本机单目录](#工作区归属与执行环境)为边界，并复核连接与会话授权。

| 方法 | 请求 | 结果 |
| --- | --- | --- |
| `workspace/git-diff/summary` | `{sessionId}` | `{isGitRepo,branch?,files:[{index,path,added,deleted,status,staged?,unstaged?,untracked?}],total,added,deleted,limited}` |
| `workspace/git-diff/patch` | `{sessionId,path}` | `{kind:'text',coarse,before,after,hunks}` / `{kind:'binary'}` / `{kind:'too-large',bytes}` / `{kind:'unavailable'}` |
| `workspace/tree` | `{sessionId,path?,cursor?,limit?}` | `{path,entries:[{name,path,kind:'dir'\|'file',size?}],hasMore,nextCursor?}` |
| `workspace/file/read` | `{sessionId,path}` | `{path,name,bytes,content}` |

Bridge 仅通过无 shell 拼接的 `execFile("git", [...])`（带 `--` 分隔符与超时预算）采集工作区累计改动；路径解析拒绝绝对路径、`..`、NUL、`.git` 目录及任意符号链接逃逸（逐段 `lstat` + `realpath` containment + `O_NOFOLLOW`/`fstat`）。单次 `git diff` 最多列举 200 文件、单文件 diff 复用 `TURN_DIFF_LIMITS`；文件树单页上限 200 项；只读文件读取上限 256 KiB，遇到二进制或超大文件显式返回错误而不静默截断。共享类型与校验见[工作区审查契约](../../packages/mobile-protocol/src/workspace-review.ts)。

### 5.20 宿主机本地开发服务预览（可选 `dev-preview/v1`）

可选能力位 `dev-preview/v1` 仅在独占模式 `mobile/v3` 连接公布（不加入共享模式白名单）。控制面经 `/mobile/v3` 发起端口探测与短生命周期会话签发；数据面直接复用 Bridge 现有的 Tailnet 自签名 SPKI-pinned HTTPS/WSS 监听器上的 `/mobile/v3/dev-preview/<previewId>/*` 路由，通过请求头 `X-Cetus-Preview-Token` 做常量时间鉴权（令牌不进入网页可见 URL），支持 HTTP 静态/API 请求与同源 WebSocket HMR 升级。

| 方法 | 请求 | 结果 |
| --- | --- | --- |
| `dev-preview/ports` | `{sessionId}` | `{candidates:[{port,host,status?,server?}],allowedRanges:[{min,max}]}` |
| `dev-preview/open` | `{sessionId,port,path?}` | `{previewId,token,port,initialPath,expiresAt,renewAfterMs}` |
| `dev-preview/renew` | `{previewId}` | `{previewId,expiresAt,renewAfterMs}` |
| `dev-preview/close` | `{previewId}` | `{closed}` |

预算与安全边界：上游固定连接宿主机 loopback（`127.0.0.1` / `::1`）且端口必须落在允许范围并避开不可绕过硬禁止列表（特权端口 `< 1024`、Bridge 自身与 admin 端口、DSH 宿主端口、Gateway 上游及常见本机数据库/基础设施端口）；请求体上限 `4 MiB`、响应体流式上限 `16 MiB`、单会话并发 HTTP ≤ `16` / WS ≤ `4`、单连接活跃会话 ≤ `2`（全局 ≤ `4`）、TTL `10 分钟`（空闲 `5 分钟`）；禁止自动跟随重定向并拦截跨端口或外域 `3xx Location`。共享契约见[开发预览协议](../../packages/mobile-protocol/src/dev-preview.ts)。

## 6. 订阅、持久事件与 assistant 流

### 6.1 订阅生命周期

```text
client                    bridge                         DSH Host
  │ req session/subscribe → │ follow(request) ───────────→ │
  │ ← res {subId, snapshot} │ ← snapshot ──────────────── │
  │ ← event(seq=cursor+1…)  │ ← event … ───────────────── │
  │ ← assistant(frame)      │ ← assistant-stream … ────── │
  │                         │                            │
  │ req session/unsubscribe │ follow close ─────────────→ │
```

### 6.2 持久事件帧（`event`）

```jsonc
{
  "t": "event",
  "subId": "s1_...",
  "sessionId": "s_...",
  "seq": 2087,
  "event": {
    "type": "user/message",
    "seq": 2087,
    "time": 1760000001234,
    "data": { /* 事件数据，结构随事件类型变化 */ },
    "surfaceOp": "append",
    "sourceEventSeqs": [2085]
  }
}
```

规则：

- `event.seq` 从 `snapshot.cursor+1` 起**严格连续、不丢、不合并、不重排**。
- **当前协议传原始 durable 事件，不传已经渲染好的聊天 DTO**。bridge 不得因为「UI 无关」而过滤某个 seq；
  对不认识的类型也照常下发（保留 `type/seq/time/data`，可截断长叶子，见下），由手机 reducer 决定忽略。
- **不得裁剪结构性字段**：`event.type`、`seq`、`time`、`surfaceOp`、`sourceEventSeqs`、`data` 中驱动
  消息归属/替换/工具配对的字段必须原样保留。仅允许对**叶子字符串/大数组**做截断，并在 `event` **帧上**
  （不是原始 event 对象内）置 `"truncated": true` 与可选 `originalBytes`；`seq`/`type` 不变。
  完整内容获取见 §6.2.1。
- `surfaceOp`/`sourceEventSeqs` 等字段按官方语义原样保留；手机 reducer 必须实现
  append/replace 语义，不能把每条事件当成一条独立可渲染消息。
- 客户端遇到 `seq != lastSeq+1` ⇒ 按 §6.5 进入重同步，**不得**自行填补/猜测。

#### 6.2.1 展示契约

Bridge 转发持久事件并按预算裁剪，客户端 reducer 负责生成聊天视图。

1. **Reducer 输入**：`snapshot.records` 与后续 `event` 帧的原始 `event`（含 `type/seq/time/data/surfaceOp/
   sourceEventSeqs`）；sorts 按 `seq` 单调查询。
2. **必须覆盖**：`user/message`、`assistant/message`、`tool/call`、`tool/result`、`turn/start`、`turn/end`、
   `step/start`、`step/end`、`assistant/attempt`、compaction/replace（`surfaceOp.replace` 删除被替换区间）、
   未知类型（保留占位/忽略但不破坏 seq）。
3. **替换语义**：`surfaceOp:{op:'replace', startSeq, endSeq}` 必须删除区间内的旧节点再加入新节点；
   reducer 不能用「seq 唯一」简单去重；被删除节点上的 UI 状态要清理。
4. **工具配对**：`tool/call` 与 `tool/result` 按 `callId` 配对；结果到达前显示 pending 状态。
5. **长内容**：`event.truncated:true` 时，reducer 保留结构并显示「内容过长/已截断」，并注明预览只含部分内容。
6. **验证场景**：compaction 前后、replace 区间、工具结果、超长 assistant 文本、未知事件、
   断线重订阅后 reducer 重建，均不得出现重复消息或把模型上下文当聊天消息。

### 6.3 assistant 临时流帧（`assistant`）

```jsonc
// snapshot.assistantStream.revision = 3 是基线；以下每帧 revision = 上一帧 + 1
{"t":"assistant","subId":"s1_...","sessionId":"s_...","frame":{"type":"start","attemptId":"a_...","revision":4,"startedAfterSeq":2080,"turn":12,"step":2}}
{"t":"assistant","subId":"s1_...","sessionId":"s_...","frame":{"type":"chunk","attemptId":"a_...","revision":5,"index":0,"time":1760000001300,"chunk":{ /* DSH chunk 载荷，原样转发 */ }}}
{"t":"assistant","subId":"s1_...","sessionId":"s_...","frame":{"type":"chunk","attemptId":"a_...","revision":6,"index":1,"time":1760000001400,"chunk":{ /* ... */ }}}
{"t":"assistant","subId":"s1_...","sessionId":"s_...","frame":{"type":"end","attemptId":"a_...","revision":7,"index":2,"outcome":{"kind":"committed","eventType":"assistant/message","seq":2090}}}
{"t":"assistant","subId":"s1_...","sessionId":"s_...","frame":{"type":"end","attemptId":"a_02","revision":8,"index":0,"outcome":{"kind":"abandoned"}}}
```

规则（与官方 Web 客户端折叠规则对齐）：

1. `frame.type` 是 `start | chunk | end`（官方 wire 字段名就是 `type`；本协议不重命名为 `kind`）。
2. **`revision` 是按帧递增的流序号**：快照 baseline 为 `R`，之后每帧必须 `R+1, R+2, …`；不是「流代次」，
   正常递增**不触发** rebaseline。跳号/回退才是错误，应重新订阅拿新快照（§6.5）。
   若收到 `type:"start"` 且 `revision === 1` 同时此前 revision 非 0，视为 attached Agent lifecycle 替换：
   丢弃旧临时行、以该 start 重建（必要时重新订阅）。
3. `index`：chunk 是 attempt 内 **dense 0-based**（0,1,2…）；**`end.index` 是已发出的 chunk 总数**
   （下一个期望 index），不是最后一个 chunk 的下标；示例中 2 个 chunk ⇒ `end.index = 2`。
4. `end.outcome.kind` 只有两种：
   - `committed`：先提交了持久事件（`eventType` 为 `assistant/message` 或 `assistant/attempt`，带 `seq`），
     然后才发 `end`；持久事件与临时行的关联规则见 §6.4（**不是**按持久事件的 `attemptId`）。
   - `abandoned`：失败/中断/无持久结算；**立即丢弃该临时行**，不要等待持久事件。
5. 成功（committed 且非 interrupted）的临时行保留到该 Step 的 `step/end` 事件；interrupted/failed/
   `assistant/attempt` 结算/abandoned 立即退休。
6. `chunk` 的内部结构属于 DSH 内容格式，**当前协议原样转发**；客户端按[聊天 reducer](../../apps/mobile/src/chat/index.ts)折叠文本、推理和工具调用增量。

### 6.4 回合结束：committed 替换 / abandoned 丢弃

【协议定义】客户端本地状态机（与官方 `ClientAssistantStream` 对齐）：

| 事件 | 动作 |
|---|---|
| `assistant end {outcome:{kind:"committed", eventType, seq}}` | **按 `eventType + seq` 暂存/pending**，等待对应持久事件；此阶段不直接退休临时行 |
| 持久事件 `assistant/message` / `assistant/attempt` 到达 | 先按官方关联条件匹配：`type` 正确；`assistant/message` 的 `surfaceOp === "append"`；`seq > attempt.startedAfterSeq`；`data.turn`/`data.step` 与 attempt 一致。匹配成功后再处理结算 |
| `assistant/message` 且非 interrupted | 用持久消息替换临时行；**成功临时行保留到同一 turn/step 的 `step/end` 事件到达**再 retire（不是收到持久消息就立即退休） |
| interrupted/failed 的 `assistant/message`、或 `assistant/attempt` 结算 | 替换/退休临时行，立即完成结算 |
| `assistant end {outcome:{kind:"abandoned"}}` | 立即丢弃临时行（含已渲染 chunk）；不创建持久消息 |
| 持久事件先于 `end` 到达 | 按上述条件暂存 settlement；`end` 到达时用 `outcome.seq + eventType` 校验并释放 |
| 关联条件不满足 / 同一 attempt 重复结算 / `end` 后仍收到 chunk | 协议错误：丢弃临时状态并要求 rebaseline（§6.5），不得把临时行当消息提交 |

- **持久 settlement 事件不带 `attemptId`**：必须用 `startedAfterSeq + turn + step`（以及 `assistant/message`
  的 `surfaceOp:"append"`）关联，不能等一个不存在的字段。
- 若 `start` 到达时仍有 active/retained attempt 或 pending settlement（未结算），必须 rebaseline，
  不能并行开新 attempt。
- 重连后**不允许**用缓存的临时行"续写"：新一代连接必须从 snapshot 的 `assistantStream` baseline 重建。
- 若 `end.committed` 的 `seq` 在后续事件中缺席（例如恰好丢流），按 §6.5 重同步，而不是把临时行当消息提交。

### 6.5 缺口、重基线与重同步状态机

```text
                    ┌───────────────────── assistant 流 ─────────────────────┐
                    │  start → chunks(dense index) ──┬─ end(committed) → 替换
                    │                               └─ end(abandoned) → 丢弃
                    │        │ index 缺口 / revision 跳号或回退 / 未知 attempt
                    │        ▼
                    │   rebaseline-required
                    └──────────────┬───────────────
                                   │ 重新 subscribe（新 subId）拿 snapshot.assistantStream
                                   ▼
                                重建临时行

持久事件流：
  streaming ── seq 跳号 / sub_end{reason:"resync-required"} / 4006 / 4009 ──> resync-required
      resync-required: 关闭旧 sub → session/subscribe 新 snapshot
                        → 若本地最后消息 seq <= 新 cursor：消息不丢（无需补）
                        → 若需要更早历史：session/history(beforeSeq) 逐页补
                        → 缺口内的“非消息事件”（如临时进度/工具增量）不承诺恢复（见下）
```

**透明限制**：官方没有「按 seq 补事件缺口」的 API。因此当前协议的缺口恢复是
**会话消息级**的：重新 subscribe 拿 snapshot（message-aligned 一页）+ history 向前补齐。
缺口期间的非消息事件（例如已在 UI 上出现过的临时工具进度）不会被重放；客户端应把它们标记为
「已失效/不可恢复」而不是伪造。

### 6.6 无 `lastSeq` 的恢复流程

手机从后台恢复/断网重连后，按以下顺序执行（**不发送 lastSeq**，协议里也没有该字段）：

1. 建立新 WS，完成 `mobile/v3` 平台握手（新一代 `generation`）。
2. **先拉 pending**：`pending/list`（§7.6），确保审批/提问卡片先就位。
3. 对当前打开的会话 `session/subscribe` → 用新 snapshot 的 `records/cursor/projections/assistantStream`
   全量替换本地该会话的临时视图。
4. 有更早历史时，固定使用 `throughSeq: snapshot.cursor`，从当前窗口最早事件序号向前补至阅读位置。窗口被完全裁剪且 `hasMore: true` 时从 `beforeSeq: snapshot.cursor + 1` 开始。空会话不请求更早历史，不把离线文字当成待复用的首屏记录。
5. 如另有「设备页/会话列表」需要刷新，调 `session/list`。
6. 处理顺序：pending → 当前会话 snapshot → 列表；避免 UI 先闪旧数据再跳变。

---

## 7. Pending 交互（审批与提问）

### 7.1 pendingId：按「发生」分配的身份与重绑定

【协议定义】`pendingId` 标识**一次 pending 发生**（一次审批请求 / 一次提问请求），不是工具调用身份，
也不是 Gateway 的临时 ID：

- 每次从 bridge 的 owner 事件客户端收到一个**新的** `waterfall` 帧（或从 `userQuestions` 投影发现一个
  可答的 `continued` 问题），bridge 分配一个新的 `pendingId`（随机/单调计数均可；不透明）。
- bridge 维护注册表：`pendingId → {kind, eventId?, clientId?, sessionId, agentId, callId?, request,
  phase, createdAt, settleState, ...}`。
  - **同一桥进程生命周期内**：Gateway live pending 重投时 `eventId` 保持不变、`clientId` 变化，bridge 按 `eventId` 找回原 `pendingId`，只更新 `clientId`/投递句柄，不产生新卡片。
  - **不要用 `sessionId+agentId+callId` 推导 pendingId**：`callId` 是工具调用身份，源码不保证一次工具调用
    只产生一次审批请求，内容相同也不代表同一次审批；用 callId 合并会把两次审批合成一次。
- 稳定范围：手机重连、bridge 的 `$events` 客户端重连（Gateway 未重启）⇒ `pendingId` 稳定；
  bridge 进程重启 ⇒ 注册表丢失：若 DSH Gateway 仍在，重投帧可被重新识别（eventId 相同），bridge 可分配
  **新 pendingId** 并通过 `pending/list` 对账；若 DSH 进程重启 ⇒ pending 丢失，旧卡片以
  `host-restarted` 失效。**不承诺跨 bridge/DSH 重启的 pendingId 稳定。**
- 审批没有 durable pending：DSH 重启后不能从会话日志恢复「待审批卡片」；提问可从 `userQuestions`
  投影恢复 active 项（`continued`），但恢复出的是新的 pendingId。
- 手机把 `pendingId` 当不透明字符串。过期或不可见的目标可能返回 `interaction/unknown-pending`、`resource/not-found` 或 `session/not-found`，按当前权限重读，不改投其他卡片。
- bridge 的 pending/list 与答复路径必须使用同一注册表，不能一条路径按 callId 合并、另一条按 eventId 查找。

### 7.2 帧

`approval/request`（发送给符合当前授权的在线连接）：

```jsonc
{
  "t": "approval/request",
  "pendingId": "p_...",
  "sessionId": "s_...",
  "agentId": "ag_...",
  "toolName": "bash",
  "callId": "call_...",
  "reason": "需要执行：npm test",
  "displayReason": "运行测试",
  "createdAt": 1760000002000,
  "expiresAt": 1760000600000,   // bridge 可选展示时限；DSH 无此信息时省略
  "answerable": true
}
```

- 字段直接对应 DSH `approval/request` 请求字段（`agent/toolName/callId?/reason?/displayReason?/signal?`）；
  `signal` 不转发（传输层概念）。`pendingId/createdAt/expiresAt/answerable` 是 bridge 补充字段；
  官方不提供时限信息时 `expiresAt` 省略，客户端不得自行推断截止时间。
- Bridge 在取得同一会话的工具调用上下文时，可补充 `commandText` 或 `diffText`。

`question/request`：

```jsonc
{
  "t": "question/request",
  "pendingId": "p_...",
  "sessionId": "s_...",
  "agentId": "ag_...",
  "callId": "call_...",
  "phase": "open",                 // "open" | "continued"
  "answerPath": "waterfall",       // "waterfall" | "answer"（bridge 决定，客户端只展示）
  "questions": [
    {
      "id": "q1",
      "header": "选择测试范围",
      "question": "要跑哪一组测试？",
      "options": [ { "label": "单元测试" }, { "label": "端到端", "description": "包含真机/服务" } ],
      "multiSelect": false,
      "allowCustom": true
    }
  ],
  "createdAt": 1760000002000,
  "expiresAt": 1760000600000,
  "answerable": true
}
```

- `questions` 使用上例中的业务字段；选项字段与 DSH `AskUserQuestionOption` 对齐为 `{label, description?}`，
  **没有选项 id**；`answers[].selected` 使用选项 **label**（与官方 `AskUserQuestionAnswerItem.selected` 的
  「selected option labels」语义一致）。
  `pendingId/phase/answerPath/answerable/createdAt/expiresAt` 是 bridge 根据 DSH 请求/投影补充的字段。
- `phase:"open"` 时 `answerPath:"waterfall"`：只能通过当前 live waterfall 回答；
  `phase:"continued"` 时 `answerPath:"answer"`：bridge 走 `ctx.userQuestions.answer(agent, callId, answer)`。
- `answerable:false` 表示当前不可答。`unavailableReason` 为可选字段，Bridge 当前省略。
- `allowCustom` 是 bridge 补充字段（DSH 的 `AskUserQuestionItem` 没有该字段）；App 是否允许自由文本由 App 决定，
  bridge 不做额外语义。

`interaction/closed`（broadcast）：

```jsonc
{
  "t": "interaction/closed",
  "pendingId": "p_...",
  "kind": "approval",
  // settled：已有 durable 证据确认 outcome；closed-unconfirmed：关闭但结果未知（如仅收到 cancel 帧）
  "reason": "settled",             // settled | closed-unconfirmed | cancelled | turn-ended | revoked | expired | host-restarted | bridge-restarted
  "outcome": { "value": "allowed-once" },   // 仅 settled 时必有；其它 reason 可省略
  "outcomeSource": "durable",      // settled 时：durable（会话事件/projection）| bridge（仅 bridge 能证明）
  "byDeviceId": "d_...",           // 确认可由手机归属时提供；外部关闭时省略
  "external": false,
  "at": 1760000005000
}
```

- **`reason:"settled"` 只能在 bridge 拿到 durable 证据（或可验证的 bridge 自身结算）后发送**；
  仅收到 Gateway `cancel` 帧时，必须发 `closed-unconfirmed`，不能写 `settled`，也不能在 UI 说「桌面已答」。
- `reason:"closed-unconfirmed"` 的 UI 文案：「已在其他端处理或已关闭，结果未知」；不显示成功/拒绝。
- 手机不能凭 `cancel` 帧、`$events/result` HTTP 成功、或 `question/respond` 的 HTTP 成功推断最终结果。

### 7.3 答复方法

`approval/respond`：

```jsonc
{ "t":"req", "id":"c_40", "method":"approval/respond",
  "args": { "pendingId": "p_...", "value": "allowed-once" } }   // 只允许 "allowed-once" | "rejected"
```

`question/respond`：

```jsonc
{ "t":"req", "id":"c_41", "method":"question/respond",
  "args": { "pendingId": "p_...",
            "answers": [ { "id": "q1", "selected": ["单元测试"], "custom": "只跑 src/ 下的" } ] } }
```

- 审批值白名单**只有** `allowed-once` / `rejected`，其中 `allowed-once` 仅授权当前调用。
  `cancelled`/`unavailable` 是 DSH 侧产生的结局，不是手机可上报的值。
- `answers[].id` 必须匹配 `question/request` 里的问题 id；`selected` 是选项 **label** 数组
  （与官方 `AskUserQuestionAnswerItem.selected` 语义一致；`multiSelect:false` 时长度 ≤1）；
  `custom` 可选，Bridge 按 `{answers:[{id,selected,custom?}]}` 提交给宿主。
- 成功响应（**表示「已提交」，不等于已结算**）：

```jsonc
{ "t":"res","id":"c_40","ok":true,
  "value": { "submitted": true, "settleState": "submitted", "duplicate": false } }
```

- `settleState` 词表：
  - `submitted`：approval/open 提问已收到并转发（`$events/result` 返回 ok），最终结果以随后的
    `interaction/closed` 为准；
  - `queued`：`continued` 提问的回复已进入 agent inbox（`answer()` 返回 true），尚未成为最终回答；
  - `settled`：bridge 已能确认最终 outcome（只有此时才带 `outcome`）。
- App 随答复带上 `sessionId`、`pendingId` 和原 `operationId`。共享模式必须核对原操作，只有能关联到该操作的持久证据才可确认结算。允许审批或回答提问前还须核实[执行环境](#工作区归属与执行环境)。
- 重复到达（同 `pendingId`、同值）：
  - 若已确认结算 ⇒ `ok:true, value:{submitted:true, settleState:"settled", duplicate:true, outcome:{...}}`；
  - 相同的在途答复等待同一次调用。已确认受理时只复用原 `submitted` 或 `queued` 回执。调用后失联、回执无法校验或结算不能关联原操作时返回 `operation/unknown`，不能重新转发。
  - 同 `pendingId`、不同值 ⇒ `interaction/conflict`（`details.existingOutcome` 仅在已知时带回）。
- **`$events/result` 返回 ok、或 `userQuestions.answer()` 返回 true，都不能被写成最终结算记录**：
  - Gateway 对迟到/重复 `$events/result` 可能静默忽略但仍回 `{ok:true}`；
  - `answer()` 只是把回复入队，最终以 `user/message`/投影关闭为证据。
- bridge 的结算记录状态至少区分：`submitted`（已转发）、`confirmed`（有 durable 证据）、
  `closed-unconfirmed`（收到 cancel 但无证据）、`failed`（转发失败）。

### 7.4 `open` 与 `continued` 两条回答路径

| phase | 官方路径 | bridge 实现 | 手机可见行为 |
|---|---|---|---|
| `open` | 当前 `user-questions/request` waterfall 的返回 | 通过 loopback owner 客户端回 `$events/result` | `answerPath:"waterfall"`；仅当 pending 仍 live 时可答 |
| `continued` | `ctx.userQuestions.answer(agent, callId, answer)`，会 steer 一条 `user-question-reply` 用户消息，不经过旧 waterfall | bridge 直接调用 Host 服务 | `answerPath:"answer"`；可在之后的新回合中回答；答完后投影在 `user/message` 事件上关闭 |

- 手机**永远只调 `question/respond`**；bridge 必须拒绝用错路径（内部映射为 `interaction/answer-path-mismatch`，
  手机正常情况下看不到该错误码）。
- 重复回答 `continued`：官方会抛 `REPLY_QUEUED`。bridge 映射规则：
  - bridge 注册表里已有该 `pendingId` 的答复记录且来自同一设备 ⇒ **幂等成功** `settleState:"queued"`（若已确认则
    `"settled"`），不重复调用；
  - 无本地记录但官方拒绝（可能被桌面/其它客户端回答）⇒ `interaction/unavailable` 或
    `interaction/conflict`。Bridge 将 `REPLY_QUEUED` 映射为 `interaction/conflict`。
- **`open → continued` 是同一 pending 的阶段转换，不是「关闭后重开」**：
  - 当 timed 问题超时/无人 claim、投影把该 call 标成 `continued` 时，bridge 若仍能关联原
    `pendingId`，应广播 `question/request {phase:"continued", answerPath:"answer"}`（携带同一 `pendingId`），
    并保持卡片可操作；**不发送 `interaction/closed`**。
  - 只有在 bridge 无法证明「同一问题」时（例如 bridge 重启后从投影重建），才把旧卡片以
    `bridge-restarted`/`host-restarted` 关闭，并为投影里的 active 问题分配**新的** `pendingId` 广播。
  - 转换期间到达的手机答复：bridge 以**当前可验证状态**路由（live waterfall → `$events/result`；
    投影已是 `continued` → `userQuestions.answer`）；两者都不能确认时返回
    `interaction/answer-path-mismatch`，不得静默丢弃。
- 手机展示「后台/重开后仍可处理」的 pending 时，以 `pending/list` + `question/request` 帧为准，
  **不要**只依赖实时 waterfall 帧。

### 7.5 结算、撤销与多端仲裁规则

- **仲裁来源**：复用 DSH `$events` 广播抢答语义——一个 pending 只结算一次，其余投递收到 `cancel`。
  bridge 的 loopback owner 客户端是参与该仲裁的一个 owner 客户端；手机本身不直接连 `$events`。
- **广播范围**：托管连接按当前会话访问权过滤。共享答复还需当前答复授权和原操作身份。[平台会话授权](platform.md#共享会话与原操作)
- 第一个成功到达 bridge 的
  `approval/respond` / `question/respond` 触发一次 `$events/result`（`open`）或一次
  `userQuestions.answer`（`continued`）。**提交后不立即广播 settled**，而是：
  1. 记录 `submitted`（包含提交设备、值、时间、官方调用结果）；
  2. 等待 durable 证据或已知失败（§7.5.1）；
  3. 有证据才广播 `interaction/closed {reason:"settled", outcome, outcomeSource:"durable"}`；
     无证据但收到官方 `cancel` 时为 `closed-unconfirmed`。只有明确拒绝才按失败处理，调用结果不明时按原操作核实。
- **桌面/浏览器先答**：bridge 的 owner 客户端只会收到官方 `cancel` 帧（无原因/结果）。
  bridge **不能**据此判定「桌面已答」或结果；只能：
  - 若此前是手机提交的，先等 durable 证据（可能稍后到）；
  - 无证据 ⇒ `interaction/closed {reason:"closed-unconfirmed", external:true}`；
  - 若能从 durable 事件/投影确认结果 ⇒ `reason:"settled"` 并带 outcome。
- **外部作答的结算增强（2026-10-20 已实现）**：收到 `cancel` 后的宽限期内，bridge 会
  1. 对提问：读 `userQuestions` 投影（原逻辑）；
  2. 对审批，冷读同会话 `events` 尾部，排除裁剪记录，核对唯一的 `approval/asked` 与 `approval/decided {id, outcome}` 事件对（§7.5.1）。
  查到即广播 `settled` + `outcome` + `outcomeSource:"durable"` + `external:true`。
  > 为什么需要回读：桌面作答时 bridge 若没在订阅该会话，`approval/decided` 事件从未经过
  > bridge，只能事后从日志补。`session/history` 是冷读、不激活 Agent，可安全用于关闭路径。
  >
  > bridge 另外在收到任何 pending 的 waterfall 时**主动 follow 该会话**（`watchInternal`，
  > 上限 16 个会话、TTL 10 分钟），让「手机在线期间的桌面作答」多数能直接走事件路径而非回读。
  >
  > 仍无证据时保持 `closed-unconfirmed`，**不得**猜测结果为 allowed/rejected。
- **`external:true` 的语义**：该 pending 不是本机（这台手机）作答的。手机据此显示
  「已在其他端处理」并**可以展示恢复出的 outcome**（此前只能显示「结果未知」）。
- **关闭原因词表**（`interaction/closed.reason`，固定集合）：

| reason | 产生条件 | 手机 UI |
|---|---|---|
| `settled` | Bridge 已取得可核实的持久结算证据，带 `outcome` 与 `outcomeSource` | 显示实际结果并标记已处理 |
| `closed-unconfirmed` | 收到 `cancel` 或等待证据超时，仍无可核验结果 | 已关闭，结果未知，不显示成功或拒绝 |
| `failed` | 宿主明确拒绝本次提交，未取得持久结算结果 | 显示提交失败，刷新后核对 |
| `cancelled` | bridge 明确知道请求被撤销（如 turn cancel 事件且无 outcome 证据） | 「已取消」 |
| `turn-ended` | 所属回合结束、pending 不再可答（bridge 依据事件/投影判定） | 「回合已结束」 |
| `host-restarted` | DSH 进程重启导致 pending 丢失（官方 pending 是 Gateway 进程内 Map） | 「电脑端已重启，请刷新」 |
| `bridge-restarted` | bridge 插件重启、pending 映射丢失（Gateway 可能仍存活） | 「连接组件已重启，请刷新」 |
| `revoked` | 授权/绑定被吊销（§8） | 「授权已失效」 |
| `expired` | DSH 侧到期或 bridge 保留期到期 | 「已过期」 |

#### 7.5.1 结算确认规则（避免「假成功」）【协议定义】

- **审批**：durable 证据是同一会话的 `approval/asked` + `approval/decided {id, outcome}` 事件对。
  托管连接须核对工具调用 ID、审计 ID 与唯一待办。不能凭相同工具名、时间接近或相同答复推断结算。
- **open 提问**：durable 证据是工具结果中的答案批次、或 `userQuestions` 投影的 settled 项；
  bridge 能读到投影/事件则确认，否则 `closed-unconfirmed`。
  `tool/result` 的 answers/投影 settled 触发 `settled{outcome.value:{answers}}`；
  timed 提问在 tool result pending 时迁移为 `continued`（同一 pendingId），继续走 `userQuestions.answer`，
  由 `user-question-reply` 的 `user/message` 或投影 settled 结算。
- **continued 提问**：`answer()` 返回 true 只表示**已入队**；durable 证据是
  `user-question-reply` 的 `user/message` 事件被记录、或投影把该问题从 active 移入 settled。
  在证据到达前只能报 `settleState:"queued"`；超时未确认 ⇒ `closed-unconfirmed`，不报成功。
- **HTTP/调用成功 ≠ 结算**：`$events/result` 的 ok 只是「Gateway 收到帧」；迟到/重复帧会被静默忽略
  仍回 ok。`userQuestions.answer()` 的 true 只是「入队」，不是最终消息。
- **结算记录保留**：bridge 对每个已关闭 pending 保留 `{pendingId → 状态/outcome/duplicate}` 至少
  `pendingRetentionMs`（默认 1h），用于重复答复的幂等判定（§7.3）；保留期**不是**「可以重新执行」的窗口。
- **pending 生命周期不能只靠 TTL**：bridge 必须优先根据 DSH 状态关闭 pending（官方 `cancel` 帧、投影关闭、
  回合结束事件），TTL 只是兜底清理。

### 7.6 `pending/list` 与后台恢复

```jsonc
{"t":"res","id":"c_50","ok":true,
 "value":{"revision":42,"items":[
   {"kind":"approval","pendingId":"p_...","sessionId":"s_01","agentId":"ag_01","toolName":"bash",
    "callId":"call_9","reason":"需要执行：pnpm test","createdAt":1760000002000,
    "expiresAt":1760000600000,"answerable":true},
   {"kind":"question","pendingId":"p_...","sessionId":"s_01","agentId":"ag_01","callId":"call_12",
    "phase":"continued","answerPath":"answer","questions":[ /* 同 §7.2 */ ],
    "createdAt":1760000002000,"answerable":true}
 ]}}
```

- `revision`：bridge 每次 pending 集合变化 +1；手机只接受更大 revision，避免乱序旧列表覆盖新状态。
- 数据来源（按事实，不臆造）：
  - bridge 注册表中的 live pending（来自 `$events` waterfall；新 owner 连接建立时官方会重投仍未结算的 pending）；
  - `userQuestions` 投影里的 active 问题（`continued` 状态来源；快照/`session/projections` 可读）。
  - **审批 pending 只能来自 live 注册表/重投**：`approval/asked`/`approval/decided` 是 log-only 且没有与
    `eventId` 的映射，不能作为答复句柄，也不能在 DSH 重启后重建待审批卡片；但它们可以作为**结算确认的
    durable 证据**（§7.5.1），用于把 `submitted` 升级为 `settled`。
- **恢复顺序必须固定**（与 §6.6 一致）：`platform/accepted` → 接收 Bridge 在握手后推送的 pending 快照帧（若有）→ `pending/list`
  → 当前会话 `session/subscribe` → 列表 `session/list`。手机以 `pendingId` 去重，列表结果与重投帧合并取最新。
- 手机离线期间被结算的 pending 不会出现在 `pending/list`；本地旧卡片按 revision 对账后移除（只保留只读历史）。
- 托管 App 在会话内刷新待处理项，通知打开 App 外壳。

### 7.7 `kind:'rejected'` 与业务拒批的区别（实现红线）

| 场景 | DSH 层事实 | 手机业务表现 |
|---|---|---|
| 用户在手机上点「拒绝」 | bridge 上行 `{kind:'result', value:'rejected'}` | `approval/respond {value:"rejected"}` 先回 `settleState:"submitted"`；有 durable `approval/decided` 证据后才 `settled + outcome.value:"rejected"`，否则 `closed-unconfirmed` |
| 用户点「允许一次」 | `{kind:'result', value:'allowed-once'}` | 同上；`allowed-once`（唯一授权值） |
| bridge 的 owner 客户端 listener 抛异常 / 投递失败 | 上行 `{kind:'rejected', error}`；对审批最终归一为 `unavailable` | **不得**渲染成「用户拒绝」；先 `submitted`，最终按 durable `approval/decided` 报 `settled{outcome:"unavailable"}`，无证据则 `closed-unconfirmed` |
| 无 answerer / bridge 重启丢句柄 | `unavailable` | `bridge-restarted` / `host-restarted` 或 `closed-unconfirmed`；不得伪造成用户拒绝 |
| 请求被撤销（signal abort） | `cancelled` | 有 durable `approval/decided{cancelled}` 证据 ⇒ `settled{outcome:"cancelled"}`；否则 `closed-unconfirmed` |

- bridge 红线：不允许把 `kind:'rejected'` 映射为 `value:'rejected'` 或 `allowed-once`；日志中两类分开记录。
- 手机红线：只有 `reason:"settled"` 且 `outcome.value:"rejected"` 才是「用户拒绝」；`closed-unconfirmed`、
  `cancelled`、`unavailable` 都不得展示为「拒绝」。
- 审批 `value` 白名单之外的值由 bridge 拒绝（`protocol/args-invalid`），不得透传。

### 7.8 保留与清理

- bridge 注册表按 §7.1 的「发生身份」（pendingId ↔ eventId/注册状态）索引；已关闭 pending 的
  状态/outcome/duplicate 记录保留 ≥ 1h（可配置，`pendingRetentionMs`）。
- Bridge 重启后手机按 `pending/list` 对账。宿主重投的事项会分配新 `pendingId`，旧标识不可继续使用。DSH 进程重启会丢失内存中的待办。
- 手机本地：收到 `interaction/closed` 后保留卡片 24h 仅作查看，标记不可操作；
  `pending/list` 中不存在的旧 `pendingId` 立即从「待处理」列表移除。
- 任何「保留期到期」都只意味着**答复不可再执行**，绝不意味着 pending 可以重新打开。

## 8. 吊销与失效

### 8.1 平台授权与会话撤销

Gateway 签发当前实例策略并下发控制操作。Bridge 按已生效的授权复核连接，在请求或发布时发现 binding 已吊销可关闭连接（`4001`）。共享会话撤销时，`session/access/revoked` 按会话退役原订阅、通知、待处理项和文件。见[策略、租约与控制同步](platform.md#策略租约与控制同步)与[共享会话与原操作](platform.md#共享会话与原操作)。

### 8.2 恢复边界

暂时离线后使用当前仍有效的平台授权重新握手。授权失效时按平台流程恢复准入。旧独立绑定的迁移见 §3.2。

### 8.3 逐请求与异步授权闸门

已认证连接在每次方法分发前重新核对平台准入和原连接状态。异步返回、内容发布及手机控制派发前再次核对。已派发的外部副作用不能由吊销回滚，结果未知时查询原请求。

### 8.4 验收

核对旧 schema 拒绝且源状态得以保留、无平台准入的连接或请求被拒绝、当前撤销阻断请求及迟到结果、相关订阅和待处理项退役，以及另一台已获准手机的连接可继续运行。代码回归与目标宿主、真机及迁移数据验收分别记录。

---
## 9. 状态机总览（文字/ASCII）

### 9.1 连接

```text
Tailnet WSS（TLS/SPKI）→ platform/offer → platform/challenge → platform/hello
  成功 → platform/accepted → ready（业务 RPC 与心跳）
  平台握手被拒 → platform/rejected → closed
```

握手字段及准入契约见[公网平台协议](platform.md#mobilev3-握手与固定-owner)。

### 9.2 订阅

```text
none ──req session/subscribe──> subscribing ──res{snapshot}──> streaming
streaming ──event(seq 连续)──> streaming
streaming ──seq 跳号 / sub_end{resync-required} / 4006──> resync_required
resync_required ──新 subscribe（新 subId）──> subscribing
streaming ──req unsubscribe / sub_end{closed}──> closed
streaming ──bye/断线──> lost（重连后重新 subscribe）
```

### 9.3 assistant 临时流

```text
none ──start(r)──> active(r) ──chunk(index=dense)──> active(r)
active(r) ──end{committed(seq)}──> waiting_settlement
waiting_settlement ──匹配的持久 settlement 到达──> published(临时行仍保留)
published ──同一 turn/step 的 step/end 到达──> transient_retired
active(r) ──end{abandoned}──> dropped
active(r) ──index 缺口 / revision 跳号或回退 / 未知 attempt──> rebaseline_required
rebaseline_required ──重新 subscribe（snapshot.assistantStream baseline）──> rebuilt
rebuilt ──正常帧──> active(最新 revision)
```

### 9.4 pending

```text
(none) ──approval|question request──> open ──respond──> submitted
submitted ──durable 证据到达──> closed{settled, outcome}
submitted ──官方 cancel / 连接关闭（无证据）──> closed{closed-unconfirmed}
submitted ──转发失败──> closed{failed}
open ──interaction/closed{cancelled|turn-ended|revoked|expired|host-restarted|bridge-restarted}──> closed
open ──另一设备先答（仅 cancel 帧）──> closed{closed-unconfirmed}（有 durable 证据时才 settled）
open ──投影确认转为 continued──> continued（同一 pendingId，无需关闭/重开）
continued ──answer() 入队──> queued ──durable 证据（user/message/projection settled）──> closed{settled}
settling ──重复答复(同值)──> 幂等成功响应（submitted/settled 按当前状态，不改变 closed）
settling ──重复答复(异值)──> interaction/conflict
open ──断线/后台──> (保留于 bridge 注册表；重连后 pending/list + 重投帧恢复为 open)
```

### 9.5 手机恢复序列（文字时序）

```text
[前台恢复/网络恢复]
  └─ 新 WS → 完成 mobile/v3 握手 (generation+1)
       ├─ pending/list
       ├─ 当前会话 session/subscribe → snapshot 替换本地视图
       ├─ 列表页 session/list
       └─ 用户上滑时才 session/history 向前翻页
  （丢弃旧 assistant 临时行与旧 subId；保留按 seq 的消息缓存）
```

---

## 10. 帧示例（JSONC）

### 10.1 托管连接心跳

握手消息和字段见[公网平台协议](platform.md#mobilev3-握手与固定-owner)。进入 ready 后，Bridge 原样回显 `ping.at`。

```jsonc
{"t":"ping","at":1760000020000}
{"t":"pong","at":1760000020000}
```

### 10.2 发送 + 订阅 + 流式 + committed 替换

```jsonc
{"t":"req","id":"c_01","method":"session/send",
 "args":{"sessionId":"s_01","requestId":"r_01J9Z8X3","mode":"queue",
         "content":[{"type":"text","text":"总结一下当前分支的改动"}],"clientTimeZone":"Asia/Shanghai"}}
{"t":"res","id":"c_01","ok":true,"value":{"accepted":true}}

{"t":"req","id":"c_02","method":"session/subscribe",
 "args":{"sessionId":"s_01","assistantStream":true,"maxMessages":50}}
{"t":"res","id":"c_02","ok":true,
 "value":{"subId":"s1_ab","snapshot":{"header":{},"cursor":2086,"records":[],
   "hasMore":true,"projections":{},"assistantStream":{"revision":2}}}}

{"t":"event","subId":"s1_ab","sessionId":"s_01","seq":2087,
 "event":{"type":"user/message","seq":2087,"time":1760000005000,"data":{}}}

{"t":"assistant","subId":"s1_ab","sessionId":"s_01",
 "frame":{"type":"start","attemptId":"a_01","revision":3,"startedAfterSeq":2087,"turn":12,"step":1}}
{"t":"assistant","subId":"s1_ab","sessionId":"s_01",
 "frame":{"type":"chunk","attemptId":"a_01","revision":4,"index":0,"time":1760000005600,"chunk":{"type":"text-delta","text":"当前分支"}}}
{"t":"assistant","subId":"s1_ab","sessionId":"s_01",
 "frame":{"type":"chunk","attemptId":"a_01","revision":5,"index":1,"time":1760000005700,"chunk":{"type":"text-delta","text":"主要有三处改动……"}}}
{"t":"event","subId":"s1_ab","sessionId":"s_01","seq":2088,
 "event":{"type":"assistant/message","seq":2088,"time":1760000005800,"data":{}}}
{"t":"assistant","subId":"s1_ab","sessionId":"s_01",
 "frame":{"type":"end","attemptId":"a_01","revision":6,"index":2,
          "outcome":{"kind":"committed","eventType":"assistant/message","seq":2088}}}
// 关联：event.type = assistant/message、surfaceOp = append、seq=2088 > startedAfterSeq=2087、
// data.turn=12/step=1 与 start 一致；成功消息替换临时行，但临时行保留到 step/end 再退休：
{"t":"event","subId":"s1_ab","sessionId":"s_01","seq":2089,
 "event":{"type":"step/end","seq":2089,"time":1760000005900,"data":{"turn":12,"step":1}}}
// 收到 seq=2089 的 step/end 后，才 retire attempt a_01 的临时行。
```

### 10.3 pending：请求 → 答复 → 重复答复 → 冲突

```jsonc
{"t":"approval/request","pendingId":"p_7f3a...","sessionId":"s_01","agentId":"ag_01",
 "toolName":"bash","callId":"call_9","reason":"需要执行：pnpm test",
 "createdAt":1760000002000,"expiresAt":1760000600000,"answerable":true}

{"t":"req","id":"c_10","method":"approval/respond",
 "args":{"pendingId":"p_7f3a...","value":"allowed-once"}}
{"t":"res","id":"c_10","ok":true,
 "value":{"submitted":true,"settleState":"submitted","duplicate":false}}

// 之后 bridge 拿到 durable 证据（approval/decided），才广播 settled：
{"t":"interaction/closed","pendingId":"p_7f3a...","kind":"approval","reason":"settled",
 "outcome":{"value":"allowed-once"},"outcomeSource":"durable","byDeviceId":"d_8a1b...","at":1760000003000}

// 用户明确重试同一答复（先对账，不自动重放未知提交）
{"t":"req","id":"c_11","method":"approval/respond",
 "args":{"pendingId":"p_7f3a...","value":"allowed-once"}}
{"t":"res","id":"c_11","ok":true,
 "value":{"submitted":true,"settleState":"settled","duplicate":true,"outcome":{"value":"allowed-once"}}}

// 冲突：想改成 rejected
{"t":"req","id":"c_12","method":"approval/respond",
 "args":{"pendingId":"p_7f3a...","value":"rejected"}}
{"t":"res","id":"c_12","ok":false,
 "error":{"code":"interaction/conflict","message":"already settled with a different value",
          "retryable":false,"details":{"existingOutcome":{"value":"allowed-once"}}}}
```

> 若 bridge 只收到 Gateway `cancel` 帧、拿不到 durable 证据，则只能发
> `interaction/closed {reason:"closed-unconfirmed"}`，不发 `settled`——不能把「桌面可能答了」写成结果。

### 10.4 提问：continued 路径

```jsonc
{"t":"question/request","pendingId":"p_91b2...","sessionId":"s_01","agentId":"ag_01",
 "callId":"call_12","phase":"continued","answerPath":"answer",
 "questions":[{"id":"q1","question":"要继续用哪个模型？",
   "options":[{"label":"默认"},{"label":"快速"}]}],
 "answerable":true}

{"t":"req","id":"c_20","method":"question/respond",
 "args":{"pendingId":"p_91b2...","answers":[{"id":"q1","selected":["快速"]}]}}
{"t":"res","id":"c_20","ok":true,
 "value":{"submitted":true,"settleState":"queued","duplicate":false}}
// answer() 返回 true 只表示已入队；之后收到 user-question-reply 的 user/message 或投影 settled，
// 才广播：
{"t":"interaction/closed","pendingId":"p_91b2...","kind":"question","reason":"settled",
 "outcome":{"answers":[{"id":"q1","selected":["快速"]}]},"outcomeSource":"durable","at":1760000200000}
```

### 10.5 缺口 → 重同步

```jsonc
{"t":"event","subId":"s1_ab","sessionId":"s_01","seq":2091,"event":{"type":"todo/write","seq":2091,"time":1760000010000,"data":{}}}
// 期望 2089/2090，客户端检测到 gap
{"t":"sub_end","subId":"s1_ab","reason":"resync-required",
 "error":{"code":"stream/gap","message":"upstream event stream skipped seq","retryable":true}}

// 客户端重订阅
{"t":"req","id":"c_30","method":"session/subscribe",
 "args":{"sessionId":"s_01","assistantStream":true,"maxMessages":50}}
{"t":"res","id":"c_30","ok":true,
 "value":{"subId":"s1_cd","snapshot":{"cursor":2091,"records":[],"hasMore":true,"projections":{},
   "assistantStream":{"revision":1}}}}
```

### 10.7 共享会话撤销

```jsonc
{"t":"session/access/revoked","sessionId":"s_01"}
```

---

## Bot 模型选项协议

已认证的 `/bot/v1` 连接同时获得 `bot/v1/model-options` 和 `bot/accepted.context.modelOptions: true` 后，App 可以调用 `bot/model/options`。参数为 `{}`。设备、账号、Bot 和模型授权沿用连接准入与当前签名策略复核。旧节点可能回显未知能力名，客户端同时检查握手标记。

| 响应字段 | 含义 |
| --- | --- |
| `modelCatalog` | 当前连接获准使用的完整模型 ID 列表。 |
| `selectedModel` | Bot 和账号已保存的模型偏好。`null` 表示采用账号默认模型。 |
| `modelEfforts`、`selectedReasoningEffort` | 可选档位映射及已保存且仍有效的档位。`null` 表示采用模型默认档位。未协商 `bot/v1/reasoning` 时返回空映射和 `null`。 |
| `imageModels`、`attachmentMimeTypes` | 当前支持图片输入的模型与节点接受的附件类型。 |

App 使用现有 `bot/model/set` 写入选择。节点用当前模型目录校验档位。已被移除的已保存档位在下一回合按模型默认值执行。图片能力以及下一回合使用的思考档位在 Bot 节点解析。[协议类型与校验](../../packages/mobile-protocol/src/bot-frames.ts) · [模型目录与热更新](../../deploy/bot-runtime/README.md#模型目录与热更新)

## Bot 话题建议协议

可选能力 `bot/v1/thread-suggest` 依赖 `bot/v1/threads`：App 同时提供两者时节点才协商它，握手上下文不增加字段。协商后，节点可在 `status: "completed"` 的 `bot/turn/terminal` 上附带 `threadSuggestion: { title }`，并在对应助手 `bot/history` 项上返回同一字段。`title` 按 `isBotThreadTitle` 校验（去空白后 1–120 个字符，无控制字符），对象不允许其他键。旧 App 的帧校验拒绝未知键，因此节点只向协商了该能力的连接发送此字段，其余连接收到不含该字段的原帧。旧节点可能回显未知能力名，但不会发送该字段，App 只在字段存在时显示建议。

该字段只是建议，节点不会因此新建话题。App 在用户点按后调用现有 `bot/thread/create`（带建议标题），再切换话题并预填输入框。触发条件与守卫见 [Bot 架构 §12.3](../bot/architecture.md#123-单-bot-多话题threads与上下文重置)。[契约与校验](../../packages/mobile-protocol/src/bot-threads.ts) · [帧校验](../../packages/mobile-protocol/src/bot-frames.ts)

## Bot 应用连接器协议

### CET-079 统一应用权限与授权变更

适用于 CET-079 开发树（开发期各端同步升级）。`/bot/v1` 新增可选能力 `bot/v1/connector-access` 与握手字段 `BotContextV1.connectorAccess?: true`。[契约与严格解析器](../../packages/mobile-protocol/src/bot-connector-access.ts) · [帧校验](../../packages/mobile-protocol/src/bot-frames.ts)

账号共享另协商 `bot/v1/account-connectors`，需要基础权限能力和 `accountConnectors: true`。旧节点可能仅回显请求中的能力名，App 缺少显式标记时提示升级。共享仅改变应用连接和服务授权，操作归属、私聊审批、空间和调度授权仍独立核验。

| 方法 / 帧 | 方向 | 语义与边界 |
| --- | --- | --- |
| `bot/connector/access` (`list`) | App → 节点 | `view: "apps"` 分页列出账号服务策略与第三方实际授权摘要。旧端 `bot` 和 `members` 视图仅保留兼容读取，单 Bot 关闭标志恒为假。 |
| `bot/connector/access` (`preview`) | App → 节点 | `service` 与 `disconnect` 绑定 `expectedRevision`，返回一次性 `previewId`、差异、影响与 `requiresAuth`。`excluded` 固定为 0。修订冲突返回 `connector/conflict`，旧 `exception` 请求返回 `capability/unavailable`。 |
| `bot/connector/access` (`apply`) | App → 节点 | 消费一次性 `previewId`，绑定 `operationId` 与 `expectedRevision`。纯本地变更直接提交。需登录时返回 `needs_auth`，由认证入口携带 `changeOperationId` 继续。静态 MCP 的首次验证和重新验证由节点在确认后执行，期间为 `pending`，验证成功才提交策略。重复提交同号只读取原结果。 |
| `bot/connector/access` (`status` / `cancel`) | App → 节点 | 按 `operationId` 核对原结果或取消未完成的权限变更。未收到过该号时，查询返回 `unknown`，明确取消则记录 `cancelled`，拒绝迟到的同号提交。取消不撤销已生效结果。 |
| `bot/connector/changed` | 节点 → App | 账号授权策略、连接或上游实际范围变化后推送目标和修订。App 按单调修订刷新连接器视图与私聊待办，不自动重放待审批写入。 |

- **认证入口绑定**：`bot/google/connection`（`start`）、`bot/mail/connection`（`connect`）、`bot/cli/connection`（`start` / `token`）与 `bot/mcp/connection`（`oauth_start`）均强制绑定 `changeOperationId`，不再提供绕过统一权限层的旧版 `grant`、`toggle`、`disconnect` 或 `delete` 动作。静态/非 OAuth 远程 MCP（`bearer` / `headers` / `none`）新建仅登记配置，不自动授予 `read` 权限（`enabledForBot=false`），须经 `bot/connector/access` 预览确认后才对 Bot 生效；App 发起任何 `bot/connector/access` 预览/提交一律使用 `connector_access` 修订号，并在 `apply` 前按 `(accountId, nodeId, target)` 持久化未决 `operationId`（持久化失败直接阻止出站；未决期间阻断重复 `apply`；仅按匹配 `operationId` 清理，遇网络异常或进程重启仅核实原操作）。
- **服务目录与受限动作**：Google Drive 仅开放 `search` / `read` / `create_file`（因 Drive API v3 缺少原子 `If-Match` 版本锁，`update_file` 保持禁用）；QQ 邮箱 `delete` 与企业微信写入动作继续保持禁用。Google 日历/Gmail/Drive 写入在审批前按统一长度与参会人上限严格校验（日历标题 ≤240、地点 ≤400、说明 ≤4000、参会人 ≤20；Gmail 主题 ≤240、正文 ≤32768；Drive 文件名 ≤200、正文 ≤32768），禁止审批后静默截断或遗漏字段（含参会人替换与清空 `[]`）。`preview` 必返回变更前后快照、`affected.pendingCards`（由私聊账本实时统计）及第三方授权差异，客户端均须经用户查看后显式确认再调用 `apply`。
- **旧权限迁移**。整应用和单服务的个人 Bot 关闭记录在节点升级后失效。节点保留账号连接和服务策略，推进受影响的设置修订。旧审批快照不能继续出站。详见[升级前检查](../../deploy/bot-runtime/README.md#节点侧应用连接器与自定义远程-mcp)。
- **工具目录**。`bot/v1/mcp-tool-directory` 依赖 `bot/v1/mcp-connections`。`toolCount` 表示服务发现的有效名称总数，`toolNames` 在协商扩展后最多 1024 个，未协商最多 64 个。节点按帧预算截取名称，旧缓存可在测试连接后补齐。工具名只作展示，执行时另查节点规则、动作授权与审批。[目录契约](../../packages/mobile-protocol/src/bot-mcp.ts)
- **审批内容**。日历时区只作用于本次提供的具体起止时间，全天日期或未提供时间的修改不能携带时区。地点与说明清空在详情中单独标明。Drive 创建仅接受纯文本、Markdown、CSV 与 Google 文档，省略类型时预览和出站都用 `text/plain`。
- **写入回执**。连接器写入复用 `bot/v1/private-approval` 私聊审批卡，强制 `allowTurnGrant: false`，拒绝通过 `bot/confirm/respond` 绕过。GitHub 按仓库及 Issue/PR 类型核对创建链接，评论还核对目标编号和评论锚点。飞书按动作分别核对消息或日程 ID。空响应、截断回执、目标不匹配和网络中断保持 `unknown`，明确失败记 `failed`。
- **只读查证**。通过 `bot/private/card` 核对原操作。日历创建核对预分配 ID，更新核对本次 `extendedProperties.private.cetusWriteId` 与 ETag 变化。逐端核对已批准的时区和时间，同时核对完整参会人集合（包括空集合）和相关字段。缺乏唯一证据的 Drive、QQ 邮箱及删除后的 404 保持 `unknown`。撤权后不再查证，绝不自动重发。

### Phase 2 应用连接器扩展

Phase 2 在 `/bot/v1` 增加三个可选能力。App 同时检查 `negotiatedCaps` 和 `bot/accepted.context` 中对应的 `true` 字段才调用管理 RPC。节点仅在双方协商成功且配置和账号权限满足时发送这些字段。缺失字段按不可用处理，旧 App 继续收到原上下文形状。

| 可选能力 | `BotContextV1` 字段 | 管理 RPC | `action` |
| --- | --- | --- | --- |
| `bot/v1/gitlab-connection` | `gitlabConnection?: true` | `bot/gitlab/connection` | `list`、`view`、`test`、`connect`、`disconnect` |
| `bot/v1/cteam-connection` | `cteamConnection?: true` | `bot/cteam/connection` | `view`、`test`、`connect`、`disconnect` |
| `bot/v1/obsidian-connection` | `obsidianConnection?: true` | `bot/obsidian/connection` | `view`、`test`、`connect`、`disconnect`、`sync`、`update_policy` |

- GitLab `connect` 接受 `baseUrl`、`accessToken` 和可选 `alias`。`view`、`test`、`disconnect` 用 `instanceId` 寻址，`list` 返回 `connections[]`。GitLab 视图附带 `instanceId`、`baseUrl` 与可空 `alias`。
- CTeam `connect` 接受 `accessToken` 与 `userId`，视图附带 `userId`。节点拥有 `baseUrl` 及接口映射。
- Obsidian `connect` 接受 `remoteUrl`、`accessToken`、`branch` 及可选 `notesSubdir`、`skillsSubdir`、`writePolicy`。视图返回仓库地址、分支、两个可空目录及写入策略 `always_ask | auto_notes`。`sync` 另返回 `status: synced | unchanged | conflict`，`update_policy` 接受 `writePolicy`。
- 旧 `toggle` 请求返回 `capability/unavailable`。`disconnect` 和 Obsidian `update_policy` 仍提交 `revision`。除 GitLab `list` 外，响应携带原操作 `action` 和可空 `connection`。各视图都有 `revision`、反映账号连接可用性的兼容字段 `botEnabled` 和 `state: connected | reauthorize`。令牌只在发起连接时提交，视图中无凭据。修订冲突返回 `connector/conflict`，客户端应重新读取视图。目标阻断、认证失败、连接失败或缺失、实例数上限与 Vault 路径、容量、同步失败分别使用对应 `connector/*` 或 `obsidian/*` 错误码。

[请求与响应解析器](../../packages/mobile-protocol/src/bot-app-connections.ts) · [握手与错误码](../../packages/mobile-protocol/src/bot-contracts.ts) · [帧校验](../../packages/mobile-protocol/src/bot-frames.ts) · [平台权限和能力上报](platform.md#应用连接器与节点边界)

## Bot DSH 调度协议

新增或扩展 Bot–Bridge–DSH 能力时，先遵循[统一接入规范](bot-bridge-extension.md)。本文继续记录当前线协议的具体字段和方法。

Phase 3 让 Bot 节点作为调度层连接获授权主机上的 Bridge，由 DSH 执行开发任务。授权与签名策略见[平台协议](platform.md#bot--dsh-逐机调度授权)。

### Bridge `/mobile/bot-v1`

Bot 连接使用独立路径 `wss://<tailnet-host>:<port>/mobile/bot-v1`，复用 Bridge 现有 TLS 端点与 SPKI，但单独计算连接预算：最多 8 条待握手连接、8 条已就绪连接和 32 个在途请求。`/mobile/v3` 的握手、`LocalBinding`、`business-lease`、方法和预算均保持不变。

```text
Bot → platform/bot-offer   {schemaVersion:1, lease: PlatformSigned<"bot-dsh-lease">, connectionNonce}
Bridge → platform/bot-challenge {schemaVersion:1, nonce, hostProof}
Bot → platform/bot-hello   {schemaVersion:1, botNodeProof}
Bridge → platform/bot-accepted {schemaVersion:1} | platform/bot-rejected {schemaVersion:1, code}
```

- 握手帧使用规范 JSON。`offerDigest` 是 offer 规范 JSON 的 SHA-256，两端都用 `botDshProofSigningBytes(role, offerDigest, nonce)` 签名，`hostProof` 和 `botNodeProof` 的 `role` 分别为 `host-proof`、`bot-node-proof`。Bot 用租约中的 `hostPublicKey` 验证主机证明，Bridge 用策略授权中的 `nodePublicKey` 验证节点证明。
- Bridge 在接受连接时校验以下全部条件：租约签名、受众与有效期；本地持久化策略有效且 `mode === "exclusive"`、`lease.accountId === exclusiveOwnerAccountId`，管理员没有旁路；策略中存在 `accountId / nodeId / nodeKeyFingerprint / grantEpoch / authEpoch` 全部一致的 `botHostGrant`；固定 owner provider 证据仍然有效。
- 拒绝码为 `PlatformErrorCode` 或 `protocol/bad-frame`。已建立的连接在策略变化、`authEpoch` 或 `botHostGrantEpoch` 推进、模式切换、策略过期或租约到期时关闭，关闭码为 `4001`。空闲连接每秒复核一次。
- 就绪后请求使用 `{t:"req", id, method, args}`。响应格式与 `/mobile/v3` 相同，是普通 JSON 文本，客户端用 `JSON.parse` 读取。

Bridge 按连接类型硬编码方法白名单（`BOT_DSH_METHODS`），白名单外的方法一律拒绝，与宿主能力无关：

| 类别 | 方法 | 限制 |
| --- | --- | --- |
| 只读观测 | `workspace/list`、`session/list`、`session/list/page`、`session/search`、`session/history`、`session/activity`、`session/settings/get`、`pending/snapshot` | `session/history` 可省略 `throughSeq` 以读取最新消息。`pending/snapshot` 只返回 `{items:[{sessionId, kind}]}`，不含审批或提问内容。 |
| 调度控制 | `session/create`、`session/send`、`session/stop` | `create` 必须指定且只能指定一个已登记的 `workspaceId` 或 `cwd`，可选 `title`。此通道只允许将 `cwd` 唯一解析成已登记的本机单目录工作区。会话已创建但标题未确认时返回 `operation/unknown`，并在详情中附带 `sessionId`。`send` 只接受 `mode:"queue"` 的纯文本，不支持附件或文件引用。`stop` 只接受 `{sessionId}`，请求停止调用时该会话的当前回合。`accepted: true` 仅表示受理，不能绑定预览时的运行号或证明已终止。 |

永久禁止的方法包括 `dev-preview/*`、`device/*`、`session/access/*`、`session/settings/update`、`approval/respond`、`question/respond`、`workspace/create|rename|remove`、`file/*`、`workspace/file/read`、`workspace/tree`、`workspace/git-diff/*`、`session/turn-diff/*` 和 `session/job/kill`。宿主机权限审批只能由用户在工作台确认。每次写入前、异步结果返回后，Bridge 都重新检查授权。[Bot 准入](../../packages/dsh-mobile-bridge/src/bot-dsh-transport.ts) · [白名单测试](../../packages/dsh-mobile-bridge/test/bot-dsh.test.mjs)

### `/bot/v1/dsh-dispatch`

可选能力 `bot/v1/dsh-dispatch` 只在节点启用调度、账号 `permissions.dshDispatch === true` 时协商。此时上下文带 `dshDispatch: true`。

- `bot/dsh/connection`：`{action:"list"}` 或 `{action:"toggle", botEnabled}`，返回 `{botEnabled, hosts:[{hostId, displayName, displayAlias, online}]}`。`hosts` 只包含当前已授权的主机，`online` 为短时并发探测结果。单个 Bot 默认不开启调度。
- 模型工具：`bot_dsh_read`（`list_hosts`、`list_workspaces`、`list_sessions`、`get_session_summary`，免确认）；`bot_dsh_dispatch`（`create_and_send` / `send_to_session`）和 `bot_dsh_stop` 必须经确认卡片。工具只在交互回合挂载，无人值守定时任务不挂载任何 DSH 工具。
- 确认卡片的 `argsPreview` 为 `{action, hostId, hostName, workspaceName, sessionId?, sessionName?, instruction?}`，`argsDigest` 同时绑定工具参数和执行前核实的 `{hostId, grantEpoch, switchRevision, workspaceId, sessionId}`。卡片不提供回合级授权。执行前，节点重新核对权限、授权代次、单 Bot 开关、主机在线状态和目标工作区或会话，任何一项变化都返回 `dsh/target-changed`，不向 DSH 派发任务。
- 派发成功后，`bot/turn/terminal` 和历史项可附带 `dshDispatches?: [{hostId, hostName, sessionId, workspaceName}]`，每回合最多 8 条。节点只向仍有授权的连接发送这些回执。
- 新增错误码：`dsh/unavailable`（可重试）、`dsh/host-offline`（可重试）、`dsh/target-changed`，以及 `dsh/result-unknown`（写操作结果未知，用户需在原主机和会话核对，不得自动重放）。

[契约](../../packages/mobile-protocol/src/bot-dsh.ts) · [节点调度](../../packages/bot-runtime/src/dsh-dispatch.ts) · [模型工具](../../packages/bot-runtime/src/capabilities/dsh-dispatch.ts)

### 私聊目标选择

`/bot/v1` 的可选能力 `bot/v1/route-options` 须与 `bot/v1/dsh-dispatch` 一起协商，并且握手上下文同时有 `routeOptions: true` 和 `dshDispatch: true`。仅限当前连接发起的活动私聊委托。节点复用 `bot/tool/progress`，`toolName` 为 `bot_resolve_execution_target`，`phase` 为 `progress`，`toolCallId` 对应本轮意图。收到信号后再读，普通聊天不轮询。详见[类型与解析](../../packages/mobile-protocol/src/bot-route.ts)。

| 方法 | 入参 | 返回与边界 |
| --- | --- | --- |
| `bot/route/current` | `threadId, sourceMessageId` | 本人原消息对应的 `intentId, revision, expiresAt`，无匹配返回 `{}`。不创建意图 |
| `bot/route/list` | `threadId, intentId, cursor?, limit?` | `revision, expiresAt, options, complete, nextCursor?`。默认 20，最多 50，整页最多 224 KiB。`complete` 表示目录证据完整，展示是否还有下一页看 `nextCursor` |
| `bot/route/select` | `threadId, intentId, optionId, operationId, expectedRevision` | `intentId, revision, selectionRef, expiresAt`。同意图同操作同参复用结果，异参冲突或旧修订返回 `dsh/target-changed`。选择不批准、不创建、不发送 |

选项只有不透明 `optionId`、`hostLabel`、`workspaceLabel`、可选 `sessionLabel`、`mode`（`new` 或 `continue`）和 `available`。标签最多 512 个 UTF-16 单元。引用、游标和选择只在原作用域有效，改选后丢弃旧游标和旧确认。手机不发送裸主机、会话 ID 或授权字段。明选个人目标时 `bot_dsh_personal` 的原确认预览使用 `action: enqueue`，标明本人原文。未协商不下发该预览。原四字段回执不变。

### 受管任务协议

长任务详情保留最近 200 条命令。手机与节点协商 `bot/v1/task-anchors` 且节点明确返回 `taskAnchors: true` 时，原主话题的 `bot/task/get` 才可额外返回 `commandAnchors`。双方仍需任务查看与执行权限。`bind` 是原会话绑定，`first` 是首条消息，`total` 是命令总数。绑定完成后版本加一，后续消息沿用该绑定版本。总数为 201 时首条消息与窗口第一项必须完全一致。其余情况拒绝重复命令或请求、矛盾会话与版本。只可按已核实的原身份查证，不能据此重投、解锁其他消息或推定窗口外中间消息的结果。

`bot/task/command/get` 用 `threadId`、`taskId`、`commandId`、`requestId` 读取节点保存的一条原命令，响应为 `{taskId, command}`。要求原主话题已协商上述锚点、`bot/v1/task-command-read` 和显式 `taskCommandRead: true`，本人授权、原主机在线状态与当前任务证据均有效。客户端逐项匹配三项身份。此方法不调用宿主状态查询，不更新回执。`bot/task/status` 仍只核对当前命令，可持久化核对结果。两条路径都禁止重建、重投和重新入队。

`bot/v1/tasks` 仅用于个人 Bot 私聊。节点要求本人空间、话题和 DSH 调度能力，客户端同时检查 `tasks: true`。请求必须携带本人 `threadId`，写请求另带 `operationId`。共享群和个人群均拒绝。显式执行与只读对账入口 `bot/task/send` 与 `bot/task/status` 另受独立可选能力位 `bot/v1/tasks-execute`（对应 `bot/accepted.context.tasksExecute: true`）与节点写开关 `dshDispatch.taskWrites`（默认关闭）双重门禁保护；模型工具、群聊与无人值守定时任务不可调用。方法和字段见[请求契约](../../packages/mobile-protocol/src/bot-tasks.ts)。

执行和队列要求本人受管技能空间、未绑定业务空间的私聊主话题。节点与宿主分别记录绑定和消息命令。绑定成功只确定目标会话。回包丢失、取消请求无结论、回执矛盾或缺少持久记录时保持 `unknown`，只用原 `taskId`、`commandId`、`requestId` 查证，复核主体、授权代次、目标、载荷摘要、回合与来源序号。受理、排队和运行均未完成。`completed` 才表明该命令完成。`failed`、`cancelled` 分别表示失败和取消，均不能推断未产生副作用。

只有核验通过的[消息拒绝证据](#主机资源拒绝回执p5)才区分资源占用 `busy` 和无法核实 `unverified`，允许本人重新核对原任务。绑定创建前拒绝的 [task.bindRefusal/v1](../../packages/mobile-protocol/src/task-journal.ts) 要求该次连接已认证且双方版本一致。宿主必须在创建前持久决定 `busy` 或 `unverified`。一旦决定进入创建，即使重开后没有会话或响应，也禁止补签拒绝。节点按本地原三项标识、作用域、授权代次、目标及载荷摘要和决策序号查证，证据冲突或缺失保持未知。生产传输未协商此能力，旧端不重发。绑定失败不能套用消息拒绝规则。

App 与节点协商 `bot/v1/task-bind-refusal` 后，获授权的主话题可在绑定命令视图和发送、查证回执中收到 `bindRefusal`，仅含 `refusal` 和正整数 `sourceSeq`（宿主决定序号）。外层 `phase` 保持 `unknown`，不得同时带会话、回合、外层序号或消息拒绝。未协商时省略字段。查证仅使用原 `taskId`、`commandId`、`requestId`，不触发发送。

#### 受管附件输入

[节点引用](../../packages/bot-runtime/src/task-file-refs.ts)与[主机暂存](../../packages/dsh-mobile-bridge/src/task-input-staging.ts)均为独立适配器。线上不声明该能力，不接收 `fileReferenceIds` 或 `task/input/chunk`。已有交付物快照和正文分片不授予附件输入权限。

1. 预览确认后签发固定版本引用，`issued` 仅表示签发。发送前复核授权和目标输入能力，按原三项标识关联消息命令，再按序暂存分片。每片前后复核权限，完整字节通过 SHA-256 校验才为 `verified`。
2. 宿主在消息受理后另行关联同一命令及有序引用，`consumed` 只记录这种关联。分片完成、消息受理、附件进入原始输入及 DSH 实际读取须分别取证，后两项尚无生产证明。
3. 主机默认最多 8 组、合计预留 64 MiB，从首片计时 120 秒。清理失败继续占用配额。过期清理成功释放字节和名额，保留已关联回执。独占重开清理孤立分片，不凭残留字节推断受理或重新发送。
4. 独立存储在投递前按原三项标识和有序引用预留 `pending`，确认关联后记录 `associated`，清理状态另存。默认未决和归档容量参数分别为 1024、4096 条附件记录。容量不足拒绝新请求，保留已有查证。跨重开查询要求完整的主体、工作区、会话、绑定和授权代次，缺失时不得据此重发。

#### 目标发现与命令执行

- `bot/task/resolve` 接受消息标识和可选的主机、项目、版本族、工作区、会话及已有任务标识。节点逐页查询，目录不完整时失败。分页游标绑定身份、原文和候选快照，结果可为 `ready`、`ambiguous`、`offline`、`unavailable`。默认关闭节点写开关时，发现结果不含可执行动作；显式开启 `dshDispatch.taskWrites` 且主机签名目录声明全部写方法时，仅保留双方交集动作（默认按 D8 放开全 5 项，可通过 `dshDispatch.taskActions` 收窄）。
- `bot/task/context/build`、`read`、`revise` 以来源标识定位原文，读取时逐页复核权限和摘要。首尾空白、换行和 Unicode 保持原样。历史缺失、变更、敏感内容或来源归属不符时阻断。正式接线只接受可核对摘要的本人纯文本。问题选项、清单、显式否定动作及纠正关系仅在结构化来源夹具中验证。
- `bot/task/prepare`、`confirm`、`message`、`detach` 维护节点本地状态。确认绑定预览、目标、版本、原文摘要与动作。续发只能缩小动作，变更或撤空需要复核。确认不触发电脑执行。
- 按原问题或清单的消息标识逐项核对待答对象。答复必须关联该对象及其有效选项或条目标识。答完一题、刷新清单、补充代码、明确收窄权限或纠正原话都不解除其他待答对象的约束。无明确归属的答复需要澄清。
- `deniedActions` 只收窄权限。仍有待答项时，可信持久来源可将独立限制标为 `nonAnswer: "restriction"`，与来源修订、原文摘要一起校验。该标记仅在内部合成来源验证，客户端不能通过任务 RPC 指定。未关联且无法证明是独立限制的混合消息返回 `protocol/args-invalid`，不转发原文。有效任务追加时，先核实本人来源、作用域、原文版本和任务关联，再独立保存明确拒绝的动作。选项或清单标识缺失、无效、重复、引用已答对象时拒绝答复，原待答状态不变。重开、补答及同任务重新准备均保留限制。用户可另行明确引用原问题和选项，其他待答项保留。
- 同一主体在 `bot/task/message` 中首次核实限制后，节点将该来源与原任务关联。即使答复被拒、未进入上下文，其他任务也不能直接追加该消息以改变授权或转发正文。原任务重试仍核对来源版本和摘要，纠错须用新的有效消息。本人可在授权范围内为另一任务明确选取可引用的历史内容，重新准备并确认目标、原文摘要、限制和动作。准备本身不授权，确认不转移原限制的归属。缺失原问题或纠正对象的引用仍然拒绝。
- 准备、确认和追加都按实际命令的规范编码校验待发送原文及目标、范围和授权字段。完整载荷上限 1 MiB，连接器修订键须符合平台成员名规则。超限或非法成员返回 `protocol/args-invalid`，不推进上下文。此前已独立核实并保存的权限收窄继续生效。新建会话预留最长合法会话标识。
- 仅有对应命令的持久 `accepted`、`queued`、`running` 或 `completed` 回执才能推进已受理的原文条数。没有发送过的原文按原顺序累计。回执未知时只能查询原命令，不允许追加、改写或释放占用绕过对账。旧版按编辑次数生成的增量起点不能作为受理证据，须重新核实。
- `queued` 和 `running` 表明原文已提交，但原回合尚未结束。此时追加、替换上下文、重新准备、解除或接管返回 `dsh/target-changed`，保留原命令查询入口。本人在授权有效期内按原命令只读核对，终态满足同一请求、会话和序号递增要求（已进入回合的 `completed`、`failed` 另须匹配已知回合号；未进入回合的 `cancelled` 可省略 `turnId`）后才可继续。单纯 `accepted` 仍允许增量续发。节点不自动查询或重投。
- 节点内部查证要求原 `taskId`、`commandId` 和 `requestId` 一致。按当前授权和可信来源重建原载荷，核对已存在的意图。查到 `bound` 后仅保存原回执并返回，采用绑定和提交首条消息须另行显式发送。缺证或回执落后时本次查证返回 `unknown`，保留原有进度。
- 节点仅允许在 Node.js 主线程提交受管命令和查询宿主状态，Worker 调用在登记命令前返回 `dsh/target-changed`。未终结的原命令开始只读查询后，节点暂时拒绝同一命令的重叠查询和会替换查询入口的操作（`dsh/target-changed`）。收到并保存匹配回执后按实际状态恢复。中断、缺证或回执校验失败时，即使本地原先是 `accepted`，也须在有效授权内主动查证原命令。确认完成后可显式追加新消息。失败、普通取消与投递前拒绝的后续操作分别受下文约束。
- 原任务重新准备时从历史准备记录和操作回执找回各版上下文。复核完整有序前缀的来源、修订、原文摘要、选择、纠正和限制。预览保留全部历史，发送只取已核实受理范围之后的原文。失败或取消的回合仍保留已提交事实，不能当作未发送重投。无新增原文、删改历史或旧预览进度不符时阻断。重复调用原命令仍只查状态。
- 节点向 Gateway 的 `POST /api/v1/bot-nodes/task-directory` 和 `POST /api/v1/bot-nodes/task-leases` 请求分别使用节点和主机受众的独立签名。期限不超过 25 秒，绑定目标、授权代次、策略版本和证书指纹。租约另绑定范围摘要和方法。`discover` 限目录，`task` 必须指定任务。Gateway 不接收消息正文。
- `/mobile/bot-v2` 使用独立双向证明，与普通 `/mobile/bot-v1` 在同一 Bridge 实例上保持互斥。Bridge 仅在显式配置 `platformTaskDiscoveryEnabled` / `platformTaskWritesEnabled`（均默认关闭）或构造注入时登记 `/mobile/bot-v2`。生产配置至多提供发现，不能协商受管写入。以下写操作和正文分片约束适用于隔离注入。写入参数只能是 `{scope, command, payload}` 或 `{scope, command, manifest}`；只读查证 `task/status` 另接受仅含摘要的 `{scope, command}`。主体须与租约摘要一致，载荷中的 `scope` 须与该主体相同，命令的账号、节点、Bot、空间、主机和任务须与租约一致。任一条件不符时，在进入宿主前返回 `permission/denied`。节点直连通道的单帧上限为 256 KiB。规范载荷超过 192 KiB 时，[createDshTaskCall](../../packages/bot-runtime/src/dsh-task-call.ts) 在写操作前按 48 KiB 逐片调用 `task/context/put`（参数为 `{scope, command, manifest, part}`），每片使用单独的租约和连接，全部成功后才以清单提交；大载荷与独立 `bot/task/status`（[createDshTaskLookup](../../packages/bot-runtime/src/dsh-task-call.ts)）直接发送摘要 `{scope, command}`，不重传分片也不占用缓冲配额。清单须与命令的任务和载荷摘要一致。Bridge 按主体摘要、任务和命令分别缓冲，期限基于可信时间投影到单调时钟（不使用本机墙钟），每次上传延至当次租约剩余时间且从创建起最长 120 秒，到期由独立定时器自动回收；策略变更、撤权或关闭时立即清除失效缓冲。缓冲只能读一次，任何不一致都会丢弃整个缓冲。分片大小与片数上限（48 KiB、22 片）由 [task-journal](../../packages/mobile-protocol/src/task-journal.ts) 统一导出，节点、Bridge 和宿主缓冲使用同一组常量；超过 1 MiB 规范编码上限的载荷在确认前即被拒绝。Bridge 因容量拒绝分片时返回 `transport/rate-limited`，与撤权的 `permission/denied` 区分。这次拒绝发生在缓冲和执行之前，所以节点会对被拒的分片分别等待 1、3、6 秒后重传，最多 3 次；这是任务链路中节点侧唯一的自动重发，写入、绑定和查证都不重发。仍被拒绝时，节点调用层报告同名错误，`TaskCommands` 按 `dsh/result-unknown` 记录该命令，不自动重投。宿主崩溃恢复对已开始回合追加原生 `tool/result` + `step/end` + `turn/end { reason: { kind: 'interrupted' } }` 映射为 `failed`（带原回合号和收尾序号；真实 DSH 异常终态如 `error`/`blocked`/`max-tokens` 亦结算为 `failed`，`aborted` 结算为 `cancelled`）；对只入队未开回合输入追加原生 `agent/inbox/spliced { outcome: 'canceled' }` 映射为不带 `turnId` 但带递增 `sourceSeq` 的 `cancelled` 终态（排队中 `queued` 不提前赋 `turnId`）。
- 只要任务的任一消息命令为 `failed` 或无拒绝证明的 `cancelled`，节点就拒绝向原会话追加和同任务重新准备（返回 `dsh/target-changed`），但允许 `bot/task/detach` 解除绑定。已撤权、已过期或尚未写入 JSONL 日志的根重启后不写收尾；Bridge 对其 `task/status` 返回 `permission/denied`，节点把这类查证失败记为 `dsh/result-unknown`，不推进本地进度。Bridge 区分确定撤权与暂时围栏：已提交且在有效窗口内的策略不再含该授权时写入撤权墓碑；待生效限制、信任暂停、权威未加载或可信时间缺失属于暂时围栏，Bridge 不主动停止任何会话，也不写墓碑：新的请求被授权检查拒绝，执行租约不再续期，租约到期后限制新操作。自动撤权和恢复均不取消整个会话，包括缺少资源占用保护的历史根，`stop-undelivered` 仅为停止未送达的诊断。重开后须另查原运行与后代终止证据。节点 `dshDispatch.taskWrites` 默认关闭；开启后协商 `bot/v1/tasks-execute`，要求签名目录同时声明 `task/bind`、`task/submit`、`task/status` 与 `task/context/put`，并支持可选 `dshDispatch.taskActions`（默认按单人使用决策放开全 5 项动作）。`bot/task/send` 与 `bot/task/status` 复用 `TaskCommands` 并登记到 `BotDshDispatch.trackTaskOperation`，策略变更或撤权时立即中止在途 TLS 调用并保留待查证锁；重复命令只查状态，证据不足保留 `unknown`，不自动重试或改走旧协议。
- [隔离宿主提交接口](../bridge/development.md)只模拟创建和受理。准备后在共享写事务内复核机器上的授权代次并写入原请求证据。状态读取要求单独的 `task/status` 权限。有可信进度时保留原 `turnId` 和 `sourceSeq`。首次调用在途时独立查证不解除首次调用的上下文保护。

[签名契约](../../packages/mobile-protocol/src/task-wire.ts) · [节点状态](../../packages/bot-runtime/src/task-service.ts) · [宿主边界](../../packages/dsh-mobile-bridge/src/task-host.ts) · [Bridge Cordis 适配器](../../packages/dsh-mobile-bridge/src/task-cordis-host.ts)

#### 主机资源拒绝回执（P5）

受管 `message` 命令在调用宿主 `prompt` 前被明确拒绝时，Bridge 可通过原提交响应或 `task/status` 返回带证明的 `cancelled`。没有新增命令阶段或重发方法。

- [宿主回执](../../packages/mobile-protocol/src/task-journal.ts)必须带原 `requestId`、`sessionId`、正整数 `sourceSeq`、`refusal` 和 `refusalDigest`，不得带 `turnId`。此处 `sourceSeq` 来自持久拒绝记录，独立于 DSH 回合与节点事件序号。`busy` 表示资源被占用，`unverified` 表示资源核验未通过。两者都要求宿主能证明这条命令未投递。
- `refusalDigest` 为 `taskHash(['task-refusal/v1', command, receipt])`，其中 `command` 是完整原命令，`receipt` 只含上述回执字段及 `phase: 'cancelled'`，不含摘要本身。节点在已认证的主机通道核对原命令、请求、会话、摘要及既有进度，再持久化。已受理或已有回合证据的命令不能改判为拒绝。
- App 协商 `bot/v1/task-refusal` 后，[命令视图与状态回执](../../packages/mobile-protocol/src/bot-tasks.ts)（`BotTaskCommandView`、`BotTaskStatusReceipt`）可带 `refusal`，不传 `refusalDigest`。普通 `cancelled` 可能来自入队后取消，即使没有 `turnId` 也不能据此显示未执行。超时、缺证或回包冲突时保留最后可信进度，结果待核实，只查原命令。见[旧端降级](compatibility.md#受管任务的可选扩展与回退)。
- 确认未执行的原文不计入已受理前缀。若仍需执行，保留原 `taskId`，重新调用 `bot/task/resolve`，再以完整有序原文对应的来源标识调用 `bot/task/context/build`。依次 `bot/task/prepare`、由本人 `bot/task/confirm`、显式 `bot/task/send`。新命令仅提交尚未受理的原文，原命令不重发。旧上下文的剩余暂存项只能撤回。

#### 任务视图、待办关联与交付物快照（P4）

以下能力均为只读或本人显式操作，各自独立协商。App 必须同时看到能力位和 `bot/accepted.context` 中的标记才发请求；旧节点只回显能力名时按缺能力处理，不发相应 RPC。查看、刷新和重连都不会触发 `bot/task/send`、`bot/task/status` 或任何派发。[类型与解析器](../../packages/mobile-protocol/src/bot-tasks.ts)

| 能力位 / 标记 | 方法 | 说明 |
| --- | --- | --- |
| `bot/v1/tasks-view` / `tasksView` | `bot/task/list`（`hostId?`、`state?`、`cursor?`、`limit` 1–50）、`bot/task/get`（`taskId`）、`bot/task/events`（`taskId`、`afterSeq?`、`limit?`）、带 `taskId` 的 `bot/task/context/read` | 列表与详情返回 `BotTaskView`、命令阶段、待办提示和文件卡。单页受 224 KiB 视图预算约束。不依赖 `taskWrites` |
| `bot/v1/task-interactions` / `taskInteractions` | 无新方法；`bot/task/get.pendingHints` 与事件 `pending_opened`、`pending_closed` | 节点经 `/mobile/bot-v2` 的只读 `task/pending` 取零正文提示（`interactionKey`、类型、状态、期限），不含选项、命令或 diff。需要 `tasksView` |
| `bot/v1/task-files` / `taskFiles` | `bot/task/file/list`、`exports`、`snapshot`、`read`、`change` | 节点保存已声明交付物的不可变快照，见下文。需要 `tasksView` 与节点 `dshDispatch.taskFiles` |
| `bot/v1/task-queue` / `taskQueue` | `bot/task/queue/list`、`stage`、`edit`、`withdraw`、`review`、`submit`；事件 `queue_item_updated` | 节点暂存后续消息，见[节点暂存](#节点暂存p5)。需要 `tasksView` 与节点 `dshDispatch.taskQueue`；`submit` 另需 `tasksExecute` |

**状态语义互相独立。** 任务业务状态（`state`）、命令阶段（`phase`：`unknown`、`bound`、`accepted`、`queued`、`running`、`completed`、`failed`、`cancelled`）、连接状态、任务事件序号 `seq`、宿主来源序号 `sourceSeq` 与节点队列序号各自表达，不互相推导。`bound` 只说明已有会话绑定，`accepted` 只说明宿主已受理命令，结果未知显示为待核实（`needsVerification`、`verificationReason`）。`running`、`completed`、`failed` 回执必须带 `turnId` 和 `sourceSeq`，`cancelled` 必须带 `sourceSeq`，`bound` 不得带两者。目标电脑离线时节点对未结任务置 `canExecute: false`、`canReconcileStatus: false`，原因 `host_offline`，不覆盖更高优先级的原因。节点暂存项的状态另行表达，不改写任务业务状态。

**事件分页。** `seq` 由节点按任务单调分配，跨任务修订不回退，修订变化不要求重置。`afterSeq=0` 返回保留窗口；`nextSeq` 是下次请求的游标；`hasMore` 表示还有后续页；客户端请求的 `afterSeq` 已被裁剪出保留窗口时返回 `resetRequired: true`，客户端丢弃本地事件后从 0 重取。节点内部写入方可用 `appendDedupedEvent(scope, taskId, sourceKey, draft)` 按来源键幂等追加，返回 `{appended, seq}`，已裁剪的来源不会复活。

**待办唯一结算。** Bridge 能力 `pending/interaction-key` 为每次审批或提问发出 `interactionKey`，`interaction/closed` 可带 `sessionId`。App 以 `pendingInteractionNotificationKey(hostId, sessionId, interactionKey)` 合并工作台推送与 Bot 提示的通知。答复只走本人 `/mobile/v3`，以宿主 `interaction/closed` 结算为准；`submitted` 或卡片消失不算已结算。Bot 不代答也不转发答复。旧 Gateway 以 HTTP 400 拒绝含 `task/pending` 的登记时，Bridge 去掉全部可选只读方法后重试。

**交付物快照。** 坐标只来自会话已持久的 `deliverables/presented` 声明，不接受路径参数，不浏览目录。Bridge `task/export/list` 的参数精确为 `{scope, taskId, sessionId, bindingRevision}`，返回 `{taskId, sessionId, items, truncated}`。每项含 `source:{seq,index}`、`sourceVersion?`、文件名、字节数、`mime?`、`eligible` 与 `reason?`。资格依次判定 `absent`、`unknown_workspace`、`out_of_workspace`、`type_denied`（扩展名白名单外或 `.env`、私钥、证书等敏感名）、`too_large`（16 MiB），只返回文件名。`task/export/chunk` 另加 `source`、`sourceVersion`、`offset`、`length`（不超过 128 KiB），返回 base64 分片与 `eof`；末片附整文件 SHA-256。每片重新判定资格并固定源版本，版本变化返回 `file/conflict`。两者沿用 `task/pending` 的单能力租约、本人与任务绑定校验，不需要写开关，由 Bridge `platformTaskExportsEnabled`（默认关闭）开启。[导出契约](../../packages/mobile-protocol/src/task-wire.ts) · [Bridge 导出](../../packages/dsh-mobile-bridge/src/task-export.ts)

节点 `bot/task/file/exports` 把导出项换成不透明 `exportId`（`fx_` 前缀），App 看不到坐标。`bot/task/file/snapshot` 仅由本人显式调用：节点核对任务绑定和授权，在同一事务内预占配额，暂存复制，每片前后重新授权，最后核对总长与摘要并原子发布。快照状态为 `pending`、`copying`、`ready`、`conflict`、`failed`、`expired`、`revoked`，只有 `ready` 带 `digest` 且可读。复制超过约 20 秒时先返回 `copying`，后台继续并受授权围栏约束。同一源版本幂等，新版本生成新 `snapshotId`，旧快照保留。`bot/task/file/read` 参数为 `snapshotId`、`digest`、`offset`、`length`（不超过 128 KiB），每次复核授权，不需要原机在线。`bot/task/file/change` 支持 `pin`、`unpin`、`delete`。Bridge 只读方法在任务会话已解绑、归档或超过 30 天读取窗口时返回 `dsh/target-changed`（非撤权，节点和 App 不清除任务），授权失败才返回 `permission/denied`，授权暂不可确认返回 `authority/unavailable`。节点错误码：越权或不存在 `file/not-found`（不含文件名），未就绪 `file/not-ready`，摘要或版本不符 `file/conflict`，超限 `file/too-large`、`file/quota-exceeded`，类型不允许 `file/type-denied`，范围错误 `deliverable/invalid-range`。[节点快照存储](../../packages/bot-runtime/src/task-files.ts)

#### 节点暂存（P5）

节点开启 `dshDispatch.taskQueue` 后协商 `bot/v1/task-queue`，`bot/accepted.context.taskQueue: true` 要求同时具备 `tasksView`、`tasks`、本人空间和 DSH 调度。方法均为本人私聊任务 RPC，带本人 `threadId`，写请求带 `operationId`。[类型与解析器](../../packages/mobile-protocol/src/bot-tasks.ts) · [节点实现](../bot/architecture.md#节点离线队列)

| 方法 | 参数 | 返回 |
| --- | --- | --- |
| `bot/task/queue/list` | `taskId` | `{taskId, items, syncedAt}`，按 `ordinal` 升序的当前项，最多 100 |
| `bot/task/queue/stage` | `operationId`、`taskId`、`expectedRevision`（任务修订）、`messageId`、`expiresAt` | `{item, syncedAt}` |
| `bot/task/queue/edit` | `operationId`、`taskId`、`itemId`、`expectedRevision`（`queueRevision`）、`messageId` | `{item, syncedAt}` |
| `bot/task/queue/withdraw` | `operationId`、`taskId`、`itemId`、`expectedRevision` | `{item, syncedAt}` |
| `bot/task/queue/review` | `taskId`、`itemId` | `{item, syncedAt}`；只读查询前序原命令，不发送 |
| `bot/task/queue/submit` | `operationId`、`taskId`、`itemId`、`expectedRevision` | `{item, receipt?, syncedAt}`。缺 `receipt` 时按 `commandId` 核对原命令，不能推断未执行或重新提交 |

`BotTaskQueueItemView` 只含标识：`taskId`、`itemId`、`ordinal`、`queueRevision`、`state`、`reason?`、`messageId`、`taskRevision`、`contextRevision`、`expiresAt`、`recordedAt`、`commandId?`、`original?`，不含原文、路径或授权快照。`state` 为 `staged`、`withdrawn`、`expired`、`claimed`、`submitted`。`reason` 只随 `staged` 和 `claimed` 出现：`await-host`（等待复联复核）、`confirm`（可由本人确认提交）、`earlier-item`、`host-busy`、`context-changed`、`verify-original`（需先核实原命令，附 `original` 回执）、`stop-undelivered`、`revoked`（任务已不可执行，只能撤回）。`commandId` 仅随 `submitted` 出现，宿主进度经任务命令视图中同一命令的 `phase`、`turnId`、`sourceSeq` 表达。

事件 `queue_item_updated` 同时带 `itemId`、`ordinal`、`queueRevision`、`queueState`，其他事件不得带这些字段。未协商 `bot/v1/task-queue` 的会话收不到这些事件，`nextSeq` 仍越过被省略的序号，`bot/task/get` 形状不变。查看、刷新、重连和 `review` 不创建命令；只有本人显式 `submit` 且原因为 `confirm` 时节点才领取并追加上下文，再按 `bot/task/send` 的语义提交一次。暂存不接受正式提问答复、审批回复或其他任务已用的消息，被拒返回 `permission/denied` 或 `protocol/args-invalid`。提交一项后，同任务原上下文上的剩余暂存项会显示 `context-changed`，只能撤回，不能沿用原确认。

## P6 跨端独立事项协调扩展

节点可选协商 `bot/v1/coord-plan`，要求已协商 `bot/v1/coord-view`、`dshDispatch` 和私聊上下文。旧节点只回显能力名或未返回 `context.coordPlan` 时，App 不请求扩展，原话题跟进和 P5 只读投影保持可用。扩展不读取草稿、附件、订阅或跨话题正文，也不会因为模型或跨话题读取自动发起委托。

`bot/coord/plan {threadId, goalId}` 返回当前授权目标的独立事项图。每项只有原协调行的最小状态、`dependsOn`、可选 `resourceKey`、`ready` 和阻断原因。节点在提交前拒绝重复项、越权引用和环路，且以服务端派生的账号、Bot、节点和空间作用域存储。依赖未成功、授权撤回、目标离线、同树资源已领取或目标被冻结时，事项保持阻断。计划读取不领取资源、不创建会话、不改变当前话题。

`bot/coord/cancel {threadId, goalId, itemId, operationId, expectedRevision}` 只冻结尚未受理的事项。已受理、结果未知或已完成的事项返回 `already-finished` 或 `unknown`，必须沿原请求查证。相同 `operationId` 与参数在有效期内复用首结果，异参返回冲突。逐项取消不删除事件、回执或资源证据。计划冻结后未发事项不再就绪，已发事项继续按原停止和查证流程处理。

资源认领是节点内事务闸门。同一 `scope + resourceKey` 串行，独立工作树或可证明互斥的资源可以并行，但同时认领数受节点 `dshDispatch.coordMaxConcurrent` 限制，默认 2、上限 8。未提供资源键时按目标主机形成保守认领键。重启清除进程级认领并把在途结果保持未知，不能凭缓存重发。部分结果保留逐项证据，汇总只在所有叶子成功且主目标验收条件满足时标为完成，展示可见项的收到数与失败数，不把单个回执推断为整体成功。

## Bot 空间与知识库协议（P6、P7）

[空间类型与解析器](../../packages/mobile-protocol/src/bot-spaces.ts)和[知识库类型](../../packages/mobile-protocol/src/bot-knowledge.ts)定义可选能力。个人 Bot 私聊协商 `bot/v1/spaces` 需要节点启用 `spaces.enabled`，且账号签名策略带 `spaces` 段或符合下文 `bot/v1/knowledge-hub` 的首次登记条件。成功时 `bot/accepted.context` 带 `spaces: true`。`bot/v1/knowledge` 另需节点 `spaces.knowledge.enabled` 与账号 `connectors` 权限，`context` 带 `knowledge: true`。两组方法都在 `BOT_RPC_METHODS` 中，参数精确解析、拒绝未知字段。未协商时返回 `capability/unavailable`，App 隐藏相应入口，不发送这些方法或 `spaceTarget`。越权统一为 `permission/denied`（消息 `scope/denied…`），格式错误为 `protocol/args-invalid`，不新增错误码。

所有请求带 `threadId`（非 `group:`）。节点按该话题重新构造实时主体，核对话题属于本账号本 Bot；主话题 `main:…` 不能绑定空间。目前所有空间都只给 Bot 所有者在私聊中使用。

| 方法 | 参数 → 返回 | 边界 |
| --- | --- | --- |
| `bot/space/list` | `threadId → items` | 只列当前主体可用的空间及本人别名 |
| `bot/space/configure` | `threadId, spaceId, label, expectedRevision → spaceId, revision` | 只改本人别名，不改策略上限 |
| `bot/space/resolve` | `threadId, messageId, explicitTarget? → mode, spaceId?, contextId?, choices?` | `mode` 为 `primary`、`temporary`、`choose`、`unassigned` 或 `legacy`。空的未绑定话题带显式目标时绑定为主空间，其他情况生成临时上下文 |
| `bot/space/transfer/prepare` | `threadId, sourceRefs[{messageId, excerpt?}], toSpaceId, targetRef{libraryId, rootRef}, title? → transferId, preview, digest, expiresAt` | 源空间禁止外发时不生成预览；预览为规范化并脱敏后的确切文本 |
| `bot/space/transfer/confirm` | `threadId, transferId, digest, decision → state, approvedRef?` | `approve` 时节点在同一请求内写入一次，返回 `written` 或 `unknown`；未配置写入器时返回 `approved` 与单次引用 |
| `bot/space/memory/classify` | `threadId, batchId, memoryIds[], targetLevel, spaceId?, explicitSourceId? → revision, changed` | 仅本人；整批原子，`batchId` 同参幂等；`global` 须带 `explicitSourceId` |
| `bot/space/memory/list` | `threadId, level, spaceId?, limit?, offset? → items, total` | `level` 为 `global`、`space` 或 `unclassified`（旧 L1/L2，只给本人展示） |
| `bot/space/memory/undo`、`delete` | `threadId, batchId → revision, changed`；`threadId, level, spaceId?, memoryId → deleted` | 撤回已改动的批次时拒绝 |

`bot/turn/send` 增加可选 `spaceTarget`（App 中本人选择的空间，须带 `threadId`）。空的未绑定话题绑定为主空间，其他与主空间不同的目标在临时上下文中执行，消息键为 `user:<turnId>`。协商了 spaces 的会话收到的 `bot/turn/started` 带 `space{mode, spaceId, contextId}`，其他订阅者收到的帧去掉该字段。未协商的会话访问已绑定话题或临时上下文时，`bot/history`、`bot/turn/send`、`bot/turn/subscribe` 回放、`bot/thread/update|clear|delete` 和 `bot/schedule/*` 写操作均拒绝，`bot/thread/list` 与 `bot/schedule/list` 不列出它们。

知识库方法都要求本人私聊。访问内容时，`spaceId` 只能选签名策略已允许的空间，`libraryId` 必须是该空间的知识库资源。

| 方法 | 参数 → 返回 | 边界 |
| --- | --- | --- |
| `bot/knowledge/list` | `threadId, spaceId → items[BotKnowledgeLibraryView]` | 状态为 `unconnected`、`awaiting_roots`、`ready`、`stale`、`conflict`、`revoked`、`error` |
| `bot/knowledge/connection` | `…, libraryId, action → library, authUrl?` | Notion `connect` 返回节点 `/oauth/notion/start` 的一次性地址；`view` 由同一会话确认回调暂存的授权 |
| `bot/knowledge/roots`、`roots/select` | `cursor? → items, nextCursor?`；`rootIds[], expectedRevision → library` | 只列上游实际授权的页面，选择前逐页重验 |
| `bot/knowledge/query`、`sync` | `query` 或 `ref → items, freshness, lastSyncedAt?`；`→ status, library` | Git 只做初次克隆与快进，离线且授权有效时返回 `stale` |
| `bot/knowledge/template/preview`、`confirm` | `parentId, template → previewId, parentId, title, text`；`previewId, decision → state, pageId?` | 取消零写入；`unknown` 不再提供同一确认 |

授权有效但库未连接或未选根页时返回 `permission/denied` 且消息为 `knowledge/disconnected`、`knowledge/select-roots` 等原因，App 只提示原因、不清除空间缓存；真正失权仍为 `scope/denied`。节点 HTTP 监听另提供 `GET /oauth/notion/start`（设置 `HttpOnly; Secure; SameSite=Lax` 的短期 Cookie 后跳转上游，可选 PKCE S256）与 `GET /oauth/notion/callback`（核对一次性 state 与 Cookie，换取的令牌加密暂存，回调页不回显敏感值）。

**签名策略段。** `BotAccountPolicyEntry.spaces = {revision, items[]}`，每项为 `botId, spaceId, kind, revision, enabled, egress, resources[]`。资源类型为 `knowledge-library`、`dsh-host`（须在同一条目 `dshHosts` 中）和 `connector`（`google`、`mail`、`cli`、`mcp`、`gitlab`、`cteam`，动作含 `read`，可选 `write`）。Notion 允许 `read/write/manage`，Obsidian 默认 `read/sync`，上报 `knowledgeHub: true` 的节点另支持 `manage/write`。Git 管理需读，写入需读和管理，实际确认还要同步权限。空间与资源修订在任何变化及撤回后再授予时递增。Gateway 只对上报 `BotNodeCapabilitiesReport.spaces: true` 的节点下发该段，不含标题、正文、索引、令牌或仓库地址。

#### 多库管理和私聊保存

`bot/v1/knowledge-hub` 要求同时协商空间和知识库，且 `context.knowledgeHub` 为真。仅个人 Bot 所有者的普通私聊可用。开启空间及知识库并具备连接器权限时，允许在签名策略首次出现空间前协商以登记目录。下表均以 `bot/knowledge/` 为前缀，带 `threadId`，除目录操作外还需 `spaceId` 和 `libraryId`。完整类型与限制见[解析器](../../packages/mobile-protocol/src/bot-knowledge.ts)。

| 方法 | 输入与结果 | 约束 |
| --- | --- | --- |
| `catalog`、`register` | 目录、默认空间、Notion 可用性，或按提供方登记并返回单项 | 目录不返回 Git 地址或令牌。登记不授予空间权限。 |
| `forget`、`default` | 库标识与预期修订，或默认空间标识及 `null` 清除 | 只移除尚无生效绑定的自建库。只允许选择已授权空间。 |
| `settings` | `expectedRevision, mode, autoSync, suggest` → 新修订 | `read`、`bot`、`dsh` 按库校验。Notion 无 DSH 写入或 Git 同步。预配 Git 库无 Bot 写入。 |
| `browse` | `prefix?, cursor?` → 目录或页、下一游标、新鲜度 | Git 只列一层。Notion 分页列出授权范围内的页面。 |
| `status`、`pull` | 各副本版本与最近事件，或指定 `hostId, baseVersion` 快进 | 有同步权时节点只读查询 Git 分支。没有本次远端证据或各端结果不同，省略 `remoteCommit`。`behind` 表示版本不同，快进前验证祖先关系。未知、冲突和离线不算同步。 |
| `preview` | `ref, title, text, hostId?` → 原文、位置、执行端、基线、到期时间和 `previewId` | 仅当前话题的主空间。预览五分钟有效，不能用于其他登录、话题、空间、库或电脑。 |
| `confirm`、`receipt` | `previewId` 与决定，或仅按原号查证 | 先登记后执行，重复确认返回原记录。`pending`、`unknown` 不可重放。`written` 表示已核对新页，`pushed` 表示远端已更新，`indexed` 表示 Bot 副本也已验证该提交。另有 `failed`、`conflict` 和 `cancelled`。 |

Git 的 `connection.disconnect` 需管理权限，只能清除本人的自建连接。取消某个空间的绑定仍走空间策略。电脑端另需[独立的配对授权和仓库登记](../bridge/development.md#知识库主机副本)，不回退到通用命令。模型和无人值守回合只有检索、阅读工具。

**App → Gateway。** registered App 请求 `POST /api/v1/app/bot-spaces/list`（`nodeId, botId → policyRevision, items`）与 `POST /api/v1/app/bot-spaces/policy`（`nodeId, botId, spaceId, kind, enabled, egress, resources[无 revision], expectedRevision → spaceId, revision, policyRevision`），Web 会话入口为 `POST /api/v1/resources/spaces/policy`。规则见 [Gateway 运维](../gateway/operations.md#空间资源策略)。

节点语义见 [Bot 架构](../bot/architecture.md#p7-空间路由与记忆隔离)。

## Bot 群聊协议

Phase 4a 在现有已认证的 `/bot/v1` 上提供可选能力 `bot/v1/groups`。客户端需在 `negotiatedCaps` 中看到该能力，并核对 `bot/accepted.context.groups` 中的 `enabled: true`、`maxGroupsPerAccount`、`maxBotsPerGroup` 和 `maxChainReplies`。当前上限分别为 32、8 和 5。群仅对同节点的所有者账号可见。客户端选择已获授权的同账号个人 Bot 连接节点，消息中的身份字段由服务端设置。[能力与消息契约](../../packages/mobile-protocol/src/bot-groups.ts) · [节点准入](../../packages/bot-runtime/src/admission.ts)

| RPC | 参数与结果 |
| --- | --- |
| `bot/group/list`、`bot/group/get` | `list` 以 `{}` 查询当前账号在该节点的群，返回 `{items}`。`get` 传 `groupId`，返回群记录、Bot 成员、最新消息预览、运行状态和可空的活动链快照。 |
| `bot/group/create`、`bot/group/update` | 创建传 `title`、有序 `botIds`，可选 `routingMode` 和 `maxChainReplies`。标题最多 80 字符，成员为 2–8 只不同的同账号、同节点 Bot。路由值为 `auto`、`mention_only`、`all`。链上限为 1–5，默认 3。更新传 `groupId`、`expectedRevision` 和需要修改的字段。两者返回群详情。 |
| `bot/group/clear`、`bot/group/delete` | 传 `groupId`，分别返回 `{cleared: true}`、`{deleted: true}`。清空消息与摘要须等当前链结算，并保留群记忆及请求去重记录。删除级联清理依附该群的数据。 |
| `bot/group/history` | 传 `groupId`、可选 `order`、不透明 `cursor` 与 `limit`（1–100，默认 30）。省略 `order` 从最早向后分页，`order: "recent"` 从最新页向更早分页。每页内部按持久消息 `seq` 升序。`{groupId, items, nextCursor, hasMore}` 受帧字节预算约束。游标绑定原群及原方向，后续请求原样回传。 |
| `bot/group/turn/send` | 传 `groupId`、持久 `requestId`、`text`（最多 32,000 字符）和可选 `mentions`、`attachments`（最多 6 个引用）、`senderName`（见下文）。返回 `chainId`、`status`、`duplicate`，以及仍存在的原始 `message`。同一 `requestId` 须原样重复，节点按正文、`@` 序列和附件引用的指纹识别冲突。另一个请求在活动链期间返回 `group/busy`。 |
| `bot/group/turn/cancel`、`bot/group/turn/subscribe` | `cancel` 传 `groupId` 和 `chainId`，返回 `{cancelled}`。`subscribe` 传 `groupId` 和可选 `subscribe`，返回 `{activeChain}`，内含当前发言、文本、待确认卡片和队列，以及链内 `seq`。关闭订阅用 `subscribe: false`。 |
| `bot/group/confirm/respond` | 传 `groupId`、`chainId`、`speakerBotId`、`turnId`、`confirmId`、`toolCallId`、`argsDigest` 和 `decision`。节点按当前发言 Bot 核对并结算该卡片，受理返回 `{accepted: true}`。工具有独立的执行结果。 |
| `bot/group/memory/list`、`search`、`upsert`、`delete`、`clear` | 沿用对应个人记忆方法的字段，用 `groupId` 定位作用域。列表返回 `items`、`total`、`limit`，搜索返回 `items`，新增或编辑返回 `item`、`created`。清空返回 `deletedCount`，默认保留锁定条目。 |

- 订阅后接收 `bot/group/chain/started`、`bot/group/turn/started`、`bot/group/turn/delta`、`bot/group/tool/progress`、`bot/group/confirm/request`、`bot/group/confirm/closed`、`bot/group/turn/terminal` 和 `bot/group/chain/terminal`。这些帧携带 `groupId`、`chainId` 和链内 `seq`，发言相关帧另带 `speakerBotId`、`turnId` 和 Bot 展示信息。`turn/started` 与 `turn/terminal` 可同步剩余待发言 Bot，终态队列包含本回合接受的交接。`bot/group/changed` 通过 `groupId` 通知 `configuration`、`cleared` 或 `deleted` 变化，可触发刷新群列表或详情。
- 发言链的 `status` 为 `running` 或终态 `completed`、`cancelled`、`partial`、`failed`。`mention_only` 下无有效 `@` 时保留用户消息，链终态可附 `reason: "mention_required"`。断线后用历史和活动链快照恢复，必要时用原发送请求核对状态。历史中的 `seq` 是群内持久消息序号，推送中的 `seq` 是这一条链的事件序号。
- `BotGroupMessage` 含明确发送者、正文、时间、可选链与回合坐标、引用和 `mentions`，`metadata` 可带来源、连接器提示、DSH 调度回执或记忆事件。DSH 回执按当前查看者的逐机授权过滤。群错误码包括 `group/not-found`、`group/forbidden`、`group/member-invalid`、`group/limit-exceeded`、`group/busy`（可重试）和 `group/conflict`（修订或请求冲突）。[协议类型与解析器](../../packages/mobile-protocol/src/bot-groups.ts) · [传输与分页](../../packages/bot-runtime/src/transport.ts)

### 多人协作群数据面

可选能力 `bot/v1/group-sender-name` 只用于个人群。App 在个人 Bot 连接上与 `bot/v1/groups` 一起提供它，节点协商后在握手上下文加 `groupSenderName: true`。旧节点可能回显未知能力名，所以 App 同时检查能力和这个标记，两者都有时才在 `bot/group/turn/send` 附带 `senderName`。`senderName` 是账号显示名称：去掉首尾空白后不变，1–80 个 Unicode 码点，不含控制字符。节点把它写进用户消息的 `senderName`，群里的 Bot 也用这个名字称呼用户。未提供时沿用默认的 `群主`。多人群的成员名字来自 Gateway 签名策略，带 `senderName` 的多人群发送返回 `group/forbidden`。只有协商了该能力的连接才会收到这个上下文标记，旧 App 收到原形状。[能力与参数](../../packages/mobile-protocol/src/bot-groups.ts) · [节点实现](../../packages/bot-runtime/src/transport.ts)

多人群需要协商 `bot/v1/groups` 与 `bot/v1/multi-user-groups`，并核对 `context.multiUserGroups === true`。连接继续用 `/bot/v1` 的双向持钥证明。Gateway 签发的 `BotBinding` 和 `bot-lease` 都带 `groupScope: {groupId, groupEpoch, memberEpoch}` 和保留 `botId: "shared-group"`。两者的作用域必须一致，并参与 `dsh-mobile/bot-group-binding/v1` 绑定 ID 的计算。常规个人绑定仍用原签名输入。[平台签发](platform.md#多人协作群控制面) · [签名契约](../../packages/mobile-protocol/src/bot-contracts.ts)

- 群连接只能访问当前群。`bot/group/list` 仅返回该群，创建、改名、成员管理和解散经 Gateway 完成。`bot/group/update` 在群连接上仅允许群主更新 `routingMode` 和 `maxChainReplies`，使用运行时修订。清空聊天仅限群主。余下成员可发言、读取共享历史和增删改非锁定共享记忆。群主可取消任意链，普通成员只能取消自己发起的链。共享活动链快照附 `triggerAccountId`，`chain/started.message.senderId` 是发起账号。
- 默认「仅 @」下没有点名时，`turn/send` 仍返回已保存消息和结算状态，同时向在线群连接发送 `bot/group/message/created {groupId,message}`。这条消息不启动模型链。点名、自动和全员模式的模型链沿用各阶段的群推帧。发送请求按群和触发账号独立去重，正文由同一时间线的持久 `seq` 排序，作者名由签名成员投影确定。
- 退权后，节点拒绝群 RPC，并以 `bot/group/changed` 的 `change: "deleted"` 退役受影响的在线手机数据。临时失联或授权过期也会切断连接。App 重新通过 Gateway 核实仍有群访问权限后才可恢复历史。共用错误包括 `group/forbidden`、`group/not-found` 与 `turn/model-not-allowed`，邀请错误由 Gateway 返回。[群推帧](../../packages/mobile-protocol/src/bot-groups.ts) · [运行时扇出](../../packages/bot-runtime/src/transport.ts)

### 群聊推送、统一事件流与 Webhook 扩展

- **群聊推送与实时帧去重（CET-19）**：`BOT_GROUP_PUSH_KINDS` 定义 `bot/group-message`、`bot/group-mention` 与 `bot/group-confirm-request`；标识前缀固定为 `bge_`、`bgd_`、`bgs_`（与 DSH `pe_/pd_/ps_` 及普通 Bot `bpe_/bpd_/bps_` 三轨隔离）。`POST /api/v1/app/bot-push/resolve` 支持解析 `bgd_` 并返回群目标坐标（`targetKind: "group"`），单人/协作群的 `bot/group/confirm/request`、`bot/group/chain/terminal`、`bot/group/message/created` 以及个人 Bot / DSH 实时帧均可附带可选 `pushEventId` 用于 605 秒跨通道原子去重。[Bot 与群推送契约](../../packages/mobile-protocol/src/bot-push.ts) · [DSH 通知](../../packages/mobile-protocol/src/notifications.ts)
- **统一轻量事件流（`app-events/v1`，CET-20）**：`GET /api/v1/app/events` 使用闭合协议 `cetus.app-events.v1`，URL 严格无 query 令牌。客户端首帧发送 `event/auth`（携带当前登录令牌、一次性 `app-proof`、可选 `afterSeq` 与 `clientState`），服务端返回 `event/ready` 与单调序号事件帧，仅承载不透明 `eventId`、`domain`（`dsh`/`bot`/`bot-group`）、`kind`、时间戳与脱敏目标坐标，绝不含正文、群标题或名称；心跳 30 秒，超时 75 秒，单账号保留最近 500 条 / 15 分钟。[事件流契约](../../packages/mobile-protocol/src/platform-events.ts)
- **Webhook Bot 与群聊可选扩展**：`WebhookView` 与 `WebhookSaveRequest` 新增可选 `includeBots`、`botKinds`（`BOT_WEBHOOK_KINDS`：`bot/turn-ended`、`bot/confirm-request`、`bot/schedule-fired`）、`includeGroups`、`groupKinds`（`BOT_GROUP_WEBHOOK_KINDS`）。严格 `platformExact` 解析保持缺省兼容：新字段全部缺省或未开启时仍要求 `kinds.length >= 1`；开启 `includeBots` 或 `includeGroups` 时允许纯 Bot / 纯群聊订阅（`kinds: []`）。[Webhook 契约](../../packages/mobile-protocol/src/push-webhook.ts)

## Skill 资源契约

[资源类型与校验](../../packages/mobile-protocol/src/skill-resources.ts)定义可选 `resources/v1`、按调用端区分的操作允许表、精确请求字段、操作回执和状态。仅有双方协商通过才能使用。当前开放上传、审核、签名分发以及复制、回退、移除、恢复和上游跟踪，节点无上传或维护入口。清单用有序相对路径数组，依赖按 `skillId` 解析。调用方须先按目标和授权选择活动版本，再检查执行端、平台、入口、连接器与资源。用户专用别名仅限 DSH 用户显式调用。

[签名验证](../../packages/mobile-protocol/src/skill-sign.ts)将 `skill-release` 发布证据与 `host-skill-delivery`、`bot-skill-delivery` 限时许可隔离。前两者使用 dsh 域，节点许可使用 bot 域。验签核对 issuer、密钥用途与可信时间，许可还核对目标、范围、授权代次和策略修订。清单、传输包、实装树和变更分别计算摘要。[平台状态](platform.md#skill-元数据)

### 审核与签名分发

精确路径为 `POST /api/v1/{端}/resources/skills/{操作}`。沿用下节的协商头，每次请求重新认证。

| 端 | 已开放操作 | 认证 |
| --- | --- | --- |
| `app`、`admin` | `list`、`diff`、`begin`、`upload`、`candidate`、`preview`、`review`、`configure`、`fork`、`rollback`、`remove`、`restore`、`track`、`status` | 手机登录与登记证明，或管理员网页会话、同源与 CSRF |
| `bridge` | `begin`、`upload`、`candidate`、`plan`、`download`、`report`、`status` | `host-control`，绑定固定主机 |
| `bot-nodes` | `plan`、`download`、`report`、`status` | `bot-node-control`，在 `/api/v1/bot-nodes/challenges` 申请，绑定节点密钥、路径与正文 |

1. `list` 支持 `ownerKind`、`limit`（默认 20，最大 50）和绑定主体与过滤条件的 `cursor`。按 slug、个人优先、稳定 ID 排序，返回 `items,nextCursor?`。维护者可见各项最近 50 个待审或冲突候选，建议者仅见本人候选。各项另带可选 `currentVersion`、`targets` 和 `installs`，维护者额外看到 `grants`，其他账号只看到本人目标。`installs` 每项含目标、期望版本与分发修订、`state`，以及可选的最近成功实装版本、修订、`observedDigest` 和脱敏错误码。`state` 在回报状态之外另有 `revoked`（授权不再成立）和 `conflict`（授权未变但该分发已不可用）。`diff(skillId,fromId,toId)` 限同项可见版本或候选，返回文件增改删、前后清单元数据及执行范围变化。
2. [审核](../../packages/gateway/src/platform-skill-review.ts)的 `preview` 提交 `operationId,expectedRevision,action,change`。发布和拒绝传 `candidateId`，配置传 `skillId,grants,targets,publishMode`。核对返回的 `diff`、目标、依赖和配置差异，再以新操作号、原修订、`confirmationId,changeDigest` 调用 `review`（附 `candidateId,action`）或 `configure`（附完整配置）。预览有效五分钟，确认单次消费。事实变化须重新预览，操作响应丢失先查 `status`。
3. [分发](../../packages/gateway/src/platform-skill-delivery.ts)的 `plan(targetId,sinceRevision,limit?)` 默认和最大均为 20。`0` 表示端侧没有本地实装证据（新根、换盘或状态丢失），拉取全部待发或延后项，另外重新下发当前仍授权的 `applied` 安装和回退。已移除、失败或结果未知的分发不重发。`resetRequired` 为真时本页已是全量首页，丢弃旧游标，按 `hasMore,nextRevision` 续取。`signedChanges` 与 `releases` 按序配对。核对双方签名及相同的 Skill、版本 ID、大小和三项摘要。目标许可最长 60 秒且不超过策略有效期，过期重新拉全量获取许可。可选 `inspectDeliveryId` 只为该分发重签当前许可并附 `inspection {ownerKind,state}`，不推进游标。已实装、失败或结果未知的分发也可复查，用于证明当前授权。下载接受待发、延后和当前 `applied` 项，后者只供原目标重取同一版本，失败与结果未知仍不可下载。分发的授权绑定只包含账号、端点、授权代次与密钥等稳定字段，例行策略续期不再使分发失效，每次许可仍签入当前策略修订和有效期。
4. `download(deliveryId,releaseId,offset,length)` 按原始字节从零开始，偏移须小于包长，长度 1～32,768。返回无填充 base64url `bytes`，末块可短读且 `eof=true`。恢复时从已校验的下一偏移继续，整包复核后才能使用。
5. `report` 提交 `operationId,deliveryId,desiredRevision,releaseId,state`。`applied` 须带匹配的 `observedDigest`，`failed` 只接受枚举错误，`deferred` 可继续拉取，`unknown` 停发。原许可仍有效时可用新操作号补报确切成功或失败。当前 `applied` 分发接受原目标的新回报，用于重取后的再次确认或报告重装失败；已被替换的分发仍返回 403。`status` 回执成功表示已记录该次回报，安装结果以回报内容为准。移除分发只接受不带 `releaseId` 的 `removed` 或 `failed`。

### 生命周期操作

[生命周期服务](../../packages/gateway/src/platform-skill-lifecycle.ts)的写操作都带 `operationId` 和当前编辑修订，复用上面的对账与 `status`。除 `fork` 外，先调用 `preview(action,change)` 取得 `confirmationId` 与 `diff`，再以新操作号、原修订和 `confirmationId` 提交。服务端复算变更摘要，事实变化返回 `revision/conflict`，确认过期或已消费返回 `permission/denied`。

| 操作 | `change` 与提交字段 → 结果 | 权限与效果 |
| --- | --- | --- |
| `fork` | `skillId,releaseId` → `skillId,baseReleaseId,revision` | 上游可见且允许复制、本人拥有或管理员复制内置项。新个人技能复用同一制品生成首个发布，没有目标。同名个人项已存在时冲突 |
| `rollback` | `skillId,releaseId` → `revision` | 维护者。目标须为同一技能的其他历史发布，重新核对依赖与授权后以 `rollback` 和更高修订下发 |
| `remove` | `skillId,mode=local,targetId` 或 `skillId,mode=retire` → `revision,state=uninstalled/retired` | 本机卸载限目标所属账号，作用于该端点上本人的所有范围。下架须维护权，作用于所有安装位 |
| `restore` | 同 `remove` → `revision,state=restored` | 恢复同一模式的生效记录。本机恢复重新安装当前发布，下架期间拒绝 |
| `track` | `skillId,upstreamReleaseId,decision=ignore/adopt` → `revision,state=ignored/adopted,releaseId?` | 副本维护者，`upstreamReleaseId` 须为上游当前发布。未修改的副本 `adopt` 时快进并返回新的 `releaseId` |

`diff.threeWay` 给出 `baseId?,theirsId,oursId` 及基线到双方的文件变化，用于冲突候选的发布预览和上游跟踪。冲突候选可以预览发布，但须按三方差异确认。副本的 `diff` 可在上游仍可见时比较其基线与上游当前发布。列表的 `upstream.state` 为 `current`、`available`、`ignored` 或不含 ID 的 `unavailable`，`modified` 表示副本当前树不同于基线。`removals` 返回调用者可见的删除修订与恢复修订，`installs[].action` 区分安装、回退与移除，`state=removed` 表示端侧已确认移除。

### 端侧安装

[共享消费端](../../packages/mobile-protocol/src/skill-consumer.ts)由 Bridge 与 Bot Runtime 共用，Node 专用，经 `@dsh-mobile/protocol/skill-consumer` 子路径导入，不进入 App 包。端侧只提供传输、本地授权、环境检查及宿主忙闲与重新发现。

1. 每个许可都在本地按当前 issuer、密钥集、可信时间、精确目标、授权代次和策略修订验签，发布证据须匹配同一 Skill、版本、大小与三项摘要。不属于本端的信封直接忽略。本地信任或时钟问题保留游标稍后重试，签名本身无效则回报 `failed/signature-invalid`。
2. 下载写入受控根下的同卷 `staging`，按偏移写入，重复块幂等，断点从已有字节继续。整包摘要不符时清空重下一次，再不符回报 `digest-mismatch`。[包实现](../../packages/mobile-protocol/src/skill-bundle.ts)重新校验后，只把清单声明的文件写入新目录，不执行包内内容，再改名为 `releases/<deliveryId>`，并从磁盘重新打包核对实装树、清单和整包摘要。
3. 激活前依次检查同名占用、按 `skillId` 的依赖闭包、执行端与平台、端侧环境、内容规则和宿主空闲，再向 Gateway 复查该分发。任何一项不能确认都保留当前版本并回报 `deferred`。本地状态文件以原子改名提交，记录 `downloading`、`downloaded`、`verified`、`waiting`、`switching`、`applied`（已切换待确认）、`done`、`failed`、`unknown` 和 `revoked`。中断在 `switching` 的记录重启后回到 `verified`，不会重新下载。`state.json` 另记写入者格式 `consumer`。缺少该字段的状态由 P1-E 或 P1-F 写入，P1-E 消费端可能已越过它跳过的移除分发，因此加载时游标归零重核一次，已知分发只续许可。
4. 重新发现抛错时恢复上一版并回报 `unknown`，之后不自动重试。成功回报带 `observedDigest`，操作号和参数持久保存，响应丢失时先查 `status`，查不到再按原样补报，不重新安装。
5. 已激活版本只在内存中的租约有效期内可用。租约来自同一 Skill 和目标的最新许可，本地策略变化后立即失效，每轮同步再用 `inspectDeliveryId` 续期。重启后须先取得新许可才重新提供。被拒绝的许可立即撤销租约。`plan` 返回 403 表示整个端点失权，所有租约立即作废。挑战被拒（如端点停用时的 `auth/invalid`）与网络中断无法区分，已发租约最多保留到其 60 秒有效期。
6. 移除许可不作为租约，验签后立即停止提供该 Skill。处理时调用宿主的注销钩子，删除活动指针，在 `state.json` 的 `removed` 中写入 `目标|skillId` 的墓碑，再回报 `removed`。修订不高于墓碑的分发不再激活。阶段增加 `removing` 和 `removed`。`rollback` 与安装同样验签、暂存、切换和回报。
7. 清理只删除不在活动指针中、已被更新的成功版本或移除取代的 `releases/<deliveryId>` 与对应 `staging` 文件。撤权和结果未知的目录保留。宿主提供 `quiet` 时仅在其确认空闲后删除。Bridge 以 `createRoot: false` 要求受控根已存在。

### 本机编辑与上传

开启 `platformSkillEditEnabled` 后，[Bridge 编辑区](../../packages/dsh-mobile-bridge/src/platform-skill-sync.ts)为每个已激活的主机技能在 `workspace/<slug>/` 写一份已验证版本的副本，只监听和扫描该目录。文件事件合并为一次扫描，同一摘要须相隔静默期出现两次才上传。启动、每轮同步及事件丢失后的周期扫描按摘要补漏。副本等于当前实装树为干净，等于最近一次上传为已提交，均不再上传。Bridge 自己写入的副本、安装和回报都不会产生候选。

上传以当前实装版本为 `baseReleaseId`，先把传输包和全部操作号写入受控根，再依次调用 `begin`、`upload` 和 `candidate`，`begin` 对已有技能发送 `expectedRevision: 0`。响应丢失时查询原操作，未确认的结果标记为 `unknown`，下一轮只重发同一操作号，不为同一快照创建新操作。`permission/denied` 等拒绝保留本地修改，同一内容不再重试。新版本到达时，干净副本跟随更新，本地已改的副本保留原基线并标为冲突，已上传的待审候选按 Gateway 的规则转为冲突。删除副本目录且受控根完好时，从当前实装版本重建。受控根缺失、被替换或状态丢失时暂停，不发出任何请求。状态只包含 slug、ID、状态与原因类别，经 Bridge `/admin/debug` 的 `managedSkillEdits` 查看。

### 受控包与上传

[HTTPS 路由](../../packages/gateway/src/platform-api.ts)的上传操作使用 `POST /api/v1/{bridge|app|admin}/resources/skills/{begin|upload|candidate|status}`。挑战申请和业务请求带 `x-cetus-resources: resources/v1`，服务端回显。Bridge、App 分别按 `host-control`、`app-register` 申请一次性挑战，绑定精确路径、正文摘要和登记身份。每次重发重新取证。管理台使用管理员会话、同源 Origin 和 CSRF。沿用平台规范 JSON 和 65,536 字节正文限制。

1. `begin` 提交 `operationId,expectedRevision,totalBytes,bundleDigest`。已有项带 `skillId` 和当前编辑修订，新建带 `newSkill` 和修订 0。主机仅可声明本人个人项和自身目标。首次导入目标随候选保留，发布预览展示该范围，审核通过才写入期望。返回 `uploadId,revision,maxChunkBytes,expiresAt`。
2. `upload` 提交 `operationId,uploadId,offset,chunk,chunkDigest`。偏移按原始传输包字节计，每块最多 32 KiB，无填充 base64url 最多 43,691 字节，剩余空间容纳字段与信封。分块摘要取解码字节。返回 `nextOffset,revision`。相同偏移、长度及摘要可重传，不能跳块。
3. `candidate` 提交 `operationId,uploadId,expectedRevision,manifest,manifestDigest`，修订沿用 `begin` 返回值，更新另带 `baseReleaseId`。Gateway 重新计算文件事实和依赖闭包，返回 `skillId,candidateId,revision,state`。基线匹配默认进入 `pending`，过时进入 `conflict`。符合已确认的自动策略时返回 `published`、`releaseId` 和新修订。
4. `status` 带原写方法 `method` 与 `operationId`，成功回执含规范请求摘要 `parameterDigest` 和原结果。操作处理中、取消、失败和未知分开表达。相同主体同方法的操作号不得改参。响应丢失先查原操作，未知结果不自动重试。

[包实现](../../packages/mobile-protocol/src/skill-bundle.ts)要求根目录有非空 `SKILL.md` 和 `manifest.yaml`，可另有顶层 `README.md`，其余文件仅在 `references/`、`templates/`、`scripts/`、`agents/`、`assets/` 下（后两个目录和 `README.md` 自 P1-H 起接受，旧消费端会拒收含它们的包）。清单源是去掉 `files` 的 v1 元数据，接受 JSON 对象或扁平 YAML 标量和行内列表。文件保留 UTF-8 原始字节，换行变化会改变摘要。相对路径使用 NFC、正斜线，按 UTF-16 码元升序排列。打包失败附带原因类别 `link`、`sensitive`、`too-large`、`path`、`manifest`、`content` 或 `unreadable`，不含路径。编辑区打包可忽略 `.DS_Store` 等系统和编辑器元数据。`files` 每项为 `path,bytes,digest`。传输包是规范 JSON 对象，`contents` 为同序无填充 base64url 字符串数组，`manifest` 为含 `files` 的完整清单。文件和包分别对原始字节取 SHA-256，清单和实装树分别对规范 JSON 的 `manifest` 和 `manifest.files` 取 SHA-256，均用小写十六进制。详见[存储与限额](../gateway/operations.md#skill-上传存储)。

### 个人技能库模式

只有一个人使用时，Gateway 与 Bridge 分别开启库模式（Gateway `CETUS_SKILL_LIBRARY=1`，Bridge [`platformSkillLibrary`](../bridge/development.md#个人技能库模式)），默认都关闭。关闭时下列路径、字段和行为都不存在，旧端收到的请求和响应与 P1-G 一致。[类型与校验](../../packages/mobile-protocol/src/skill-resources.ts) · [Gateway 测试](../../packages/gateway/test/platform-skill-library.test.mjs) · [Bridge 测试](../../packages/dsh-mobile-bridge/test/platform-skill-library.test.mjs)

- **协商**：客户端在技能请求上带 `x-cetus-skill-library: resources/library/v1`。该头不在签名范围内，旧 Gateway 忽略它。Gateway 开启库模式时，`library` 通道总回显该头；`app`、`admin`、`bridge` 通道只在请求带头时回显。拿不到响应头的客户端（当前 Android 传输）看 `list` 响应正文的可选 `library: true`，该字段也只在请求带头且库模式开启时出现。
- **`library` 通道**：路径 `POST /api/v1/bridge/resources/skills/library/{list|diff|preview|review|rollback|remove|restore|kind|status|health}`，认证与 `bridge` 通道相同（`host-control` 挑战绑定路径和正文摘要）。Gateway 把主机身份映射为该主机固定所有者，要求独占、所有者成员启用、策略已应用，只能操作所有者的个人技能。`preview` 只接受 `publish`、`reject`、`rollback`、`remove`、`restore`、`kind`，`remove`、`restore` 只接受 `mode: "retire"`。`health` 为脱敏诊断心跳（仅接收配置状态/原因枚举、平台控制开关、接管状态、`gateway` 状态、授权与暂停码、工具与审批钩子注册状态、`nextAction` 及 `skillsCount`，不含路径、令牌或正文），由 Gateway 以服务端可信时间写入 `reportedAt` 并增量落表 `platform_skill_library_health`（不升 `user_version`）；`app`/`admin` 的 `list` 在库模式开启且请求携带 `x-cetus-skill-library` 时按当前 `platform_fixed_claims` 归属返回可选 `hostsHealth`（`library` 通道不返回，撤权或转授的主机自动隐藏）。`configure`、`fork`、`track`、本机卸载和上传、拉取不在该通道。库模式关闭时这些路径及其挑战申请与未知路径的响应完全相同。
- **自动发布与目标**：库模式下所有者的个人技能视为自动发布，主机上传与首次导入一样处理。基线等于当前版本或首次导入、且依赖可解析即发布。去掉 `version` 后清单与文件树都与当前版本相同的候选返回 `state: "published"` 和当前 `releaseId`，不新建版本，也不把其他候选转为冲突。目标是所有者名下所有满足主机授权条件的电脑，主机策略回执成功和 `plan` 时补齐新电脑，已下架和本机卸载过的除外。
- **`kind`**（`app`、`admin`、`library`）：先 `preview(action: "kind", change: {skillId, executors, bots})`，再提交 `{operationId, expectedRevision, skillId, executors, bots, changeDigest, confirmationId}`，结果 `{revision, releaseId?}`。`bots` 是 node 型目标。库模式要求 `executors` 含 `dsh`。执行端变化时 Gateway 从当前制品解包，改写 `manifest.yaml` 的执行端和版本（`k.<UTC 时间>.<树摘要前 8 位>`），重新打包并签名发布；加 `bot` 要求没有 `scripts/` 且允许模型调用。只改 `bots` 不发新版本。只含 `dsh` 的技能的 node 目标只记录「允许 Bot 发起」，不生成分发。
- **`inventory`**（`bot-nodes`）：`{targetId}` → `{items: [{skillId, accountId, slug, name, description, version, requiredConnectors, bots: [{botId, spaceId}], hosts: [{hostId, installed}]}]}`，最多 200 项。只含以本节点为目标、执行端只有 `dsh` 的个人技能，按节点目标当前授权过滤。`installed` 表示该电脑最新分发不是移除，且已回报成功或仍装有旧版。旧 Gateway 返回 404，节点记为未知。
- **Bot 状态行**：节点与 App 协商 `bot/v1/managed-skills-dispatch`（须同时有 `bot/v1/managed-skills`）后，受管技能列表追加 `mode: "dispatch"` 行，带 `missing`（`connector`、`dsh-host`、`not-installed`、`unknown`）、`missingConnectors` 和 `hosts: [{hostId, name, installed}]`。这类行固定 `enabled: false`，`available` 只表示没有缺项，写入返回 `permission/denied`，不进入提示词目录，也不挂调度工具。未协商的连接收不到这类行。[帧校验](../../packages/mobile-protocol/src/bot-managed-skills.ts)
- **描述长度**：技能清单、列表、`inventory` 和 `newSkill` 的描述最多 1024 个字符（`SKILL_MAX_DESCRIPTION`），与 DSH 一致。Bot 帧和提示词目录仍限 320 个字符，节点用 `botSkillDescriptionPreview` 截取前 320 个字符。
- **包规则放宽**：库模式下 Gateway 和库模式 Bridge 接受文件内容里的本机路径（`SkillBundleRules.localPaths`），凭据键（`token`、`secret`、`password`、`api_key`、`authorization`）后面跟的是引用而不是值时也接受（`SkillBundleRules.credentialReferences`）：变量名、成员访问或调用、环境变量引用、`<…>`、`${…}`、`{{…}}`、`{NAME}`、全大写常量名，以及 `your`、`example`、`fake`、`test` 等开头的占位字符串。带 `.example`、`.sample`、`.template` 的文件名可以使用受限名称。字面值、私钥头、URL 内联密码和已知令牌前缀仍然拒收，元数据和路径名仍按严格规则检查。执行端含 `bot` 的技能仍要求严格规则：带本机路径的上传和改种类都会被拒绝。Bot 节点和非库模式 Bridge 始终严格校验。
- **打包**：用户根里的技能没有 `manifest.yaml`。Bridge 用 [`readSkillDirectory`](../../packages/mobile-protocol/src/skill-bundle.ts) 按同样的包规则读取目录，用 `skillManifestText` 生成清单（版本 `p.<UTC 时间>.<树摘要前 8 位>`），再用 `packSkillFiles` 打包。落地时去掉 `manifest.yaml`。包格式、清单字段、签名用途和 `plan/download/report` 不变。

## APK 更新分发

托管 Android App 从同一 Gateway 匿名读取当前发布的签名清单和 APK。现有托管包使用构建时配置的 `EXPO_PUBLIC_PLATFORM_ORIGIN`。通用包使用启动时核实的托管来源，不能通过扫码改变更新源。发布目录每次公开一个 App 制品，发布时要求递增 `versionCode`。当前没有公开版本，或有效清单的构建号小于等于设备已安装构建号时，无可用更新。

个人方式默认不调用此协议。用户可[手动打开固定发行页](../app/usage.md#个人方式手动更新-app)，此操作不接受目标提供的 URL，也不会让应用自动信任或安装页面上的制品。

### 1 信任模型

Gateway 校验制品并决定对外发布的版本。App 和 Android 独立验证更新和覆盖安装。

| 环节 | 谁保证 | 机制 |
|---|---|---|
| 清单真实性 | 离线发布密钥 | Ed25519 签名；公钥 `UPDATE_SIGNING_PUBLIC_KEY` **编译进 App**，不经网络下发 |
| 清单新鲜度 | App | `issuedAt`/`expiresAt`（含 5 分钟时钟宽容） |
| 版本比较 | App | 严格比较 `versionCode`（不是版本名字符串） |
| 安装包完整性 | App + 原生 | 清单里的 `sha256` 与 `sizeBytes`；原生边下边算，不符即丢弃 |
| HTTPS 传输 | App + 原生 | 校验 Gateway 的系统 CA 和主机名，拒绝重定向 |
| 覆盖安装 | Android | 由系统安装器校验 APK 签名及与现有安装的匹配关系 |

离线签名私钥仅由发布者保管，不上传 Gateway。Gateway 提供发布的签名清单和 APK，App 只接受被编译进应用的公钥签署的有效清单以及匹配的 APK 字节。`fileUrl` 必须是同一 Gateway 上 `/v1/updates/apk/<file>` 下的单段路径，且不能是保留的 `manifest`；绝对 URL、`//host`、查询和片段均被拒绝。

### 2 清单格式（`dshmobile/update-apk/v1`）

字段顺序即签名顺序（canonical，无空白）。签名输入 = `"DSHMOBILE-APK-UPDATE-V1\n" + canonicalJson`。

```jsonc
{
  "v": "dshmobile/update-apk/v1",
  "kind": "apk-update",
  "versionCode": 2,                  // Android versionCode，唯一的"是否更新"依据
  "versionName": "0.2.0",            // 仅展示
  "fileUrl": "/v1/updates/apk/dsh-mobile-2.apk",
  "sha256": "<64 位小写 hex>",
  "sizeBytes": 93218930,
  "issuedAt": 1761117000000,
  "expiresAt": 1763710000000,
  "notes": "发布说明",
  "sig": { "alg": "Ed25519", "sig": "<base64url>" }
}
```

校验结果码（`verifyApkUpdate`）：`malformed` / `signature` / `expired` / `not-yet-valid` / `not-newer`。
**签名先校验**，通过前不读任何字段。`not-newer` 在 UI 上显示为「已是最新」，**不是错误**。

### 3 Gateway 路由（匿名、只读）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET/HEAD | `/v1/updates/apk/manifest` | 清单**字节直出**（重新序列化会改变被签名的字节） |
| GET/HEAD | `/v1/updates/apk/<file>` | APK；`Content-Type: application/vnd.android.package-archive` |

- 文件名限制为**单段** `[A-Za-z0-9][A-Za-z0-9._-]{0,127}`：不含 `/`、`\`、`..` ⇒ 目录穿越在结构上不可能；
  百分号解码后再校验（`%2e%2e` 同样被拒）；`lstat` 拒绝符号链接（`stat` 会跟随软链读到目录外）。
- APK 的 GET 支持单段 `Range: bytes=start-end` / `bytes=start-` / `bytes=-suffix`，返回 `206`、
  `Content-Range` 和对应 `Content-Length`；有效但越界的范围返回 `416` 与 `bytes */size`。
  206/416 不缓存；HEAD 与 manifest 忽略 Range。`If-Range` 仅接受与服务端发出的 Last-Modified 完全匹配的值，
  否则返回完整 200；客户端断开后关闭文件流。
- 独立限速桶（默认 30 次请求/分/IP，不限制传输字节速度），拒绝写入审计。
- 未配置发布目录时返回 `{"error":"updates-disabled"}`，**不会**回落到进程 CWD。
- `platform-start` 经平台公网 HTTPS origin 从 `<data-dir>/release-catalog` 提供当前发布的清单及其 APK，匿名请求不带平台 Cookie、Bearer 或设备凭据。默认 `start` 保留旧分发目录 `<dataDir>/updates` 的只读服务，`platform-start` 的可选独立 HTTPS 监听器继续服务既有分发客户端。

### Bridge 与 Bot Runtime 运行观测

支持 `upgrade/v1/observation` 的实例独立上报[运行观测](../../packages/mobile-protocol/src/platform-version.ts)。Bridge 向 `POST /api/v1/bridge/observation` 提交 `host-control` 持钥证明，Bot Runtime 向 `POST /api/v1/bot-nodes/observation` 提交 `bot-node-control` 持钥证明。沿用各自的一次性挑战、规范 JSON 和签名流程，绑定请求路径、方法、正文摘要与已批准且启用的主机或节点密钥。身份从证明取得，正文禁止附加 `hostId`、`nodeId`、时间戳等字段。成功返回 HTTP 200 和 `{ "reportedAt": 1797834000000 }`，时间为 Gateway 接收时的 Unix 毫秒数。

| 必填字段 | 取值与含义 |
| --- | --- |
| `capability` | 固定为 `upgrade/v1/observation`。旧端可省略整次请求。 |
| `protocol`、`capabilities` | 实际业务协议和去重能力数组，最多 128 项。每个标识以字母或数字开头，其余可含字母、数字、点、下划线、冒号、斜线及短横线，最长 128 字符。业务能力不得带 `upgrade/` 前缀。 |
| `databaseVersion` | Bot 可确认的数据库版本正整数，未知或 Bridge 填 `null`。 |
| `actualReference` | 实例自报的运行包或构建摘要，格式为 `sha256:` 后接 64 位小写十六进制，未知填 `null`。持钥证明仅确认上报来源和报文完整性，不能据此认定制品通过离线验签或镜像来源可信。 |
| `health` | `healthy`、`degraded`、`unhealthy` 或 `unknown`。 |
| `busy`、`busyReasons` | `true` 时必须提供非空且不重复的原因数组。已确认空闲填 `false`，无法判断填 `null`，两者均带空数组。Bridge 原因为 `mobile-v3`、`bot-v1`、`bot-v2`、`approval`、`question`、`agent`、`environment-lock`、`resource-claim`。Bot 原因为 `chat`、`schedule`、`obsidian-git`、`browser`、`computer`、`task`、`plan`。 |
| `upgradeCapabilities` | 独立的去重能力数组。Bot 启用本地升级控制、核实存储兼容版本且取得运行构建摘要时上报 `upgrade/v1/drain` 和 `upgrade/v1/bot-host-agent`，否则为 `[]`。Bridge 仍填 `[]`。能力声明本身不授予执行权限。 |

[版本库存](../../packages/gateway/src/platform-version.ts)按实例保留最新样本和授权代次。版本来自各自的注册请求，Bot 复用 `platform_bot_nodes.runtime_version`。版本登记、最后联系和观测时间分别记录，旧数据无法确认登记时间时留空。实例重新注册会清除旧样本，早于重新注册或最近一次观测的挑战不能写回旧状态。授权代次不匹配、未获批准、停用、离线、缺少上报或样本已满 60 秒时，动态观测返回 `null`。控制轮询只更新联系状态。旧 Gateway 不识别观测路径时，发送端继续注册、轮询、确认和处理业务。

### Bot 节点升级协议

[管理员接口](../../packages/gateway/src/platform-web.ts)以 `/api/v1/admin/upgrades` 为基址，限管理员 Web 会话。POST 发送规范 JSON、精确 `Origin` 和 `X-CSRF-Token`。下表列出全部请求字段，含 `password` 时复核当前管理员密码。`targetProduct` 固定为 `bot-runtime`。

| 请求 | 字段或结果 |
| --- | --- |
| `GET` 基址、`GET /agents`、`GET /{operationId}` | 分别读取聚合状态、代理清单、操作及其 `events` 和当前 `node`。 |
| `POST /agents/approve`、`POST /agents/revoke` | `agentId`、`nodeId`、`fingerprint`、`password`。指纹是代理原始公钥的 SHA-256 小写十六进制。 |
| `POST /preflight` | `targetProduct`、`targetId`、`releaseId`。写入 10 分钟的待确认记录，返回 `operationId`、`confirmationDigest` 和检查结果。 |
| `POST` 基址 | 原预检三字段及 `operationId`、`confirmationDigest`、`password`。限原发起人。摘要绑定账号、目标和当前运行事实、执行器及公钥指纹、授权代次、目标修订、预检期限、签名候选及目录修订。确认、投递和接受时重查。 |
| `POST /{operationId}/cancel` | 空对象 `{}`。已投递且仍排队时等待代理回报 `cancelled` 和 `executionStarted: false`，已接受则拒绝。 |
| `POST /{operationId}/resolve` | 仅 `unknown`。`observedVersion`、`observedReference` 须匹配转入未知之后收到的有效节点观测（`observedAt > updatedAt`），后者是 JS 摘要。另传 `note`、`evidenceDigest`、`password`，见[人工核查](../gateway/operations.md#unknown-人工核查与结案)。 |

[代理接口](../../packages/gateway/src/platform-upgrade-agent.ts)以 `/api/v1/upgrade-agents` 为基址。每次先 `POST /challenges` 提交 `executorId`、`targetId`、`path`、`bodyDigest`、`publicKey`、`pull`。只有注册附 32 字节公钥，只有拉取附 `{currentVersion,currentReference,buildReference}`，其他情况对应字段填 `null`。正文摘要取规范 JSON 的 SHA-256 小写十六进制，GET 对空字节串计算。挑战另绑定 `schemaVersion: 1`、平台 ID、origin、方法、用途、挑战 ID、随机数与起止毫秒时间，最多 60 秒。代理核对挑战后签名，`X-Upgrade-Agent-Proof` 携带规范 `{challenge,signature}` 的无填充 base64url。公钥和签名也用无填充 base64url。挑战一次消费，不能混入 Cookie、Authorization 或节点证明。

| 请求 | 证明用途与内容 |
| --- | --- |
| `POST /register` | `upgrade-agent-register`，正文为 `executorId`、`targetId`、`publicKey`。登记后待管理台审批。 |
| `GET /intents` | `upgrade-agent-control`，无正文。返回 `{intent,manifest,cancel}`，只投递一次意图与清单，或仅返回取消对象，空闲时均为 `null`。 |
| `POST /operations/{operationId}/accept` | `upgrade-agent-control`，提交 `operationId`、`executorId`、`targetId`、`releaseId`、`expectedAuthEpoch`、`targetVersion`、`targetReference`、`targetSha256`。收到 `accepted` 才可排空。 |
| `POST /operations/{operationId}/report` | `upgrade-agent-report`，在接受字段上附阶段、递增 `seq`、`reportedAt`、执行标记、实际版本、OCI 引用、JS 摘要、健康、恢复点、回滚证据、结果摘要和错误码。具体必填与可空组合见[共享校验器](../../packages/mobile-protocol/src/bot-upgrade.ts)。 |

Ed25519 签名输入均为 UTF-8 域名、一个 LF 和 `platformCanonicalJson` 正文。代理证明域 `DSHMOBILE-UPGRADE-AGENT-PROOF-V1` 签完整挑战。平台 `bot` 域 leaf 用 `DSHMOBILE-BOT-UPGRADE-INTENT-V1` 签 `{schemaVersion:1,purpose:"bot-upgrade-intent",issuer,kid,payload}` 后附 `signature`。载荷包含接受字段、拉取的三项运行事实、`targetProduct`、`issuedAt` 和 `expiresAt`。意图最长 15 分钟。代理先核对 root 签名的 keyset、可信时间、用途、绑定与运行事实，再独立验证[离线清单](../releases.md#bridge-与-bot-runtime-离线清单)、仓库、目标平台及兼容性。

`currentReference`、`targetReference` 和代理回报 `actualReference` 是完整 OCI 引用，`buildReference` 对应节点观测 `actualReference`。成功和回滚的 `resultDigest` 取自身字段置 `null` 后整份规范回报的 SHA-256。重发须换挑战，最近相同序号且内容一致的回报可读取原回执。结算要求进入 `running` 后有新的节点注册、健康观测和匹配的版本与摘要，回滚还须 `rollbackEvidence: "verified"`。冲突与超时按[升级账本](../../packages/gateway/src/platform-upgrade-ledger.ts)处置。

`draining`、`cancelled` 与 `failed` 都声明尚未执行切换。必须显式填写 `executionStarted: false`、`health: "unknown"`，且 `actualVersion`、`actualReference`、`buildReference`、`rollbackReference`、`rollbackEvidence`、`resultDigest` 全为 `null`。`failed` 只允许 `upgrade/busy` 或 `upgrade/busy-or-changed`，另外两种的 `errorCode` 必须为 `null`。已投递取消只有在 `cancel-requested` 收到代理签名的 `cancelled` 后才能结案，该签名声明代理已丢弃意图、不会再执行。排空期间因忙碌或现场变化而终止才能按未切换的 `failed` 结案，已进入 `running` 后再声称未执行会锁定目标。

字段缺失、格式错误或无法归属原操作的请求被拒绝。对签名、操作绑定、阶段、序号及时间均有效的回报，若上述未执行声明与所附证据矛盾，即使只填了一项实际版本或健康状态，也会记录原回报摘要及冲突字段并转入 `unknown`（`upgrade/evidence-mismatch`）。换序号补报、重启或恢复在线都不会释放目标锁。管理员须上机核查、核对新观测、提交证据摘要并复核密码，完成 `resolved` 后才能重新预检。

### 4 平台发布管理

Bridge 和 Bot Runtime 使用独立的 `dshmobile/release-manifest/v1`。签名输入由专属域、换行与规范 JSON 正文组成，严格字段、来源、签名和时间窗口见[共享校验器](../../packages/mobile-protocol/src/release-manifest.ts)和[离线工具](../releases.md#bridge-与-bot-runtime-离线清单)。管理台 `GET /api/v1/admin/upgrades` 只读聚合库存、兼容性、App Feed 与真实信任状态，不创建实例操作。发布与撤回仍只修改目录指针，Gateway 没有自身升级接口。

`bridge.instances[].lastReportedAt` 为版本库存的登记时间（Unix 毫秒，可空），与联系时间 `lastSeenAt`、观测时间 `observedAt` 分列。旧响应中可缺失。它不表示用户点击时间、安装来源或升级结果。原生市场发行仍使用 `target: "npm"` 和受限的 GitHub Release 压缩包引用，Git 规格只出现在本机插件分发流程。

`platform-start` 的 `/console/releases` 使用管理员 Web 会话、精确 Origin 与 CSRF。管理员上传 APK 和离线签名清单原文，服务验证格式、大小、摘要、有效期、签名及递增 `versionCode`。Bridge 和 Gateway 登记受控的版本化制品或镜像 digest；DSH 只做安装版本库存。旧 `/admin/updates` 和单件摘要支持已发布历史库存查询，旧 token 写操作返回 410；旧发布域的变更记录保留为历史证据。

可选的 `POST /api/v1/releases/app/apk` 接收原始 APK 字节，使用 `Content-Type: application/vnd.android.package-archive`，并提交 `Content-Length`（1 至 256 MiB 对应字节数）、`X-Cetus-Version`（`X.Y.Z`）、`X-Cetus-Version-Code`（1 至 2100000000 的十进制整数）和 `X-Cetus-Apk-Sha256`（64 个小写十六进制字符）。Gateway 校验接收字节的 SHA-256 后，在同一账本事务中创建或复用该 App 版本的草稿并登记 APK。新建草稿的协议兼容字段使用当前 `mobile/v3`。成功返回 HTTP 200，JSON 包含 `stored: true`、`releaseId`、`version`、`versionCode`、`sha256` 和 `sizeBytes`。同一 APK 重试返回同一草稿；同版本的构建号或文件冲突，以及草稿已进入发布操作、发布或撤回，返回 409。旧的 `CETUS_APK_UPLOAD_KEY_FILE` 只允许该 APK 暂存端点。

配置独立 `CETUS_APP_RELEASE_KEY_FILE` 后，自动发布端点使用另一个 32 字节 Bearer key。该密钥可暂存 App APK，并可调用 `POST /api/v1/releases/items/<releaseId>/manifest` 以 `application/octet-stream` 上传不超过 64 KiB 的已签名清单、调用 `POST /api/v1/releases/app/publish` 并提交 `{ "releaseId": "...", "operationId": "op_..." }` 执行清单校验和 App 发布，以及调用 `GET /api/v1/releases/app/operations/<operationId>` 查询原操作。该密钥不能撤回版本、修改草稿字段或操作其他产品。发布操作沿用原 release/feed CAS 和未知结果规则。草稿、APK 和清单暂存后由会话的 `pnpm release:app` 命令按固定顺序完成这些调用。

旧 `POST /api/v1/releases/items/<releaseId>/apk` 继续向已有 App 草稿上传 APK，成功回执为 `200 {"stored":true}`。两条路径均使用 `Authorization: Bearer <key>`，密钥缺失或错误返回 `401 auth/invalid`，端点停用时返回 `404 resource/not-found`。[部署和调用](../gateway/operations.md#用密钥上传-apk)

发布或撤回以 release 修订和独立 feed 修订做 CAS，原 ID 绑定操作者和参数。中心先持久化操作意图与制品引用，再同步并原子切换 live，最后结算 SQLite 与审计。启动或按原 ID 重试时核对 live 摘要。目标已对外可见但最终提交异常时保留未知；目标匹配则补结算，原始值匹配且证据齐备则续行，其他值冻结该 feed。操作步骤见[网关运维](../gateway/operations.md#管理台发布与撤回)。

### 5 发布流程（`tools/release/app-release.mjs`）

```powershell
pnpm release:app --origin https://platform.example.com --apk <release.apk> --secrets <密钥目录> --notes "..."
```

- `versionCode` **从 APK 里读**（`aapt2 dump badging`），并拒绝与 `--version-code` 不一致的输入：
  清单与 APK 不一致会让每台手机反复提示更新（清单更高）或永远看不到更新（清单更低）。
- 写盘后**用公钥自验**才报告成功（"自验通过"≠"手机上一定通过"，但能挡掉绝大多数错误）。
- 命令会通过独立 App 发布密钥上传原 APK 与原 `manifest`，等待校验后发布。只有返回 `phase: "reconciled"` 才报告成功。App 直接从 live 分发入口获取清单。撤回使相应的新 GET 返回 404，已经开始的传输可能完成，已安装版本由 Android 保留。`publish.mjs` 仍可单独用于只生成离线清单和人工管理台流程。

### 6 App 侧

- `contracts/update.ts`（接口）+ `update/logic.ts`（纯决策）+ store
  `checkForUpdate()` / `downloadAndInstallUpdate()` / `installDownloadedUpdate()` + 设置页更新卡片。
- `UpdateDownloadService` 以 Android foreground `dataSync` 服务在独立线程执行下载，不占用 Expo 原生调用队列；
  下载不依赖电脑 WebSocket 连接。通知展示进度和完成状态，点击返回应用；后台完成不会主动打开安装器。
- 清单和 APK 使用独立于账号会话的原生 HTTPS 客户端，复用平台的系统 CA、主机名校验及无重定向策略。点按下载会重新获取并验证清单，再流式写入按 SHA-256 命名的缓存文件。
  普通网络错误最多尝试 4 次，以 1/2/4 秒退避续传；失败保留 `.part`，下一次点击继续下载会重新验证清单后续传。
  服务端不支持 Range、返回完整 200 时安全重头写入；错误 Range、大小或最终 SHA-256 不符则清理损坏文件。
- 任务快照原子持久化，恢复时核对 Gateway origin。原生事件约每 350 ms 上报已下载字节、总大小、速度和下载/校验阶段；
  应用恢复前台、JS runtime 重建后读取快照。页面显示百分比、MB、速度、平滑进度条与轻量呼吸动效，
  遵循系统减少动态效果和应用简化渲染设置。
- 校验通过的 APK 保留在缓存中，关闭安装弹窗后仍显示「立即安装」「重新下载」。再次安装不要求网关在线，
  原生每次重新验证文件大小和 SHA-256；文件丢失或损坏时恢复下载入口。只有显式重新下载才主动清理缓存。
- 权限和 FileProvider 在原生模块 manifest 中声明并随 prebuild 合并：`FOREGROUND_SERVICE`、
  `FOREGROUND_SERVICE_DATA_SYNC`、`WAKE_LOCK`、`POST_NOTIFICATIONS`、`REQUEST_INSTALL_PACKAGES`。
  Android 13+ 在用户发起下载时申请通知权限，拒绝仍可下载；安装来源未授权时打开系统设置，返回后点击安装。
  FileProvider 只暴露缓存的 `updates/` 子目录。
- 系统强行停止应用不会被服务绕过；下次打开应用可恢复保存的任务/分片。完成通知依赖系统通知权限。
- 只有成功配置平台 Gateway 的 Android 原生构建才显示设置页更新入口。

### 7 签名与迁移（重要）

- release 签名走 `apps/mobile/keystore.properties`（**已 .gitignore**，指向仓库外的 keystore）。
  **必须固定同一个 key**：Android 只允许同签名的 APK 覆盖安装。
- 历史上 release 构建一直用 `debug.keystore`。切换到正式 key 后，**老安装包必须卸载重装一次**
  （卸载会清除 Keystore 包装的设备身份，需经 Gateway 重新登记）。此后可用同签名 APK 原地升级。
- 丢失 keystore ⇒ 今后只能卸载重装（等同换 key）。口令与私钥均在仓库外备份。

## 环境检测

[共享类型和严格校验](../../packages/mobile-protocol/src/environments.ts)使用独立请求头 `x-cetus-environments: environments/v1`。下表均为 POST，需服务端回显。主机、节点的挑战也须携带并核对回显，证明绑定精确路径及规范 JSON 摘要。

| 通道 | 路径 | 内容 |
| --- | --- | --- |
| 本人 Web | `/api/v1/me/resources/environments/save` | `kind=template/host/instance`、`value`、`expectedRevision` 和 `operationId`。新建修订为 0，成功返回 ID 与修订 |
| 本人 Web | `/api/v1/me/resources/environments/list` | 可按主机与项目筛选，返回候选主机、模板、主机、实例及本人检测详情 |
| 主机证明 | `/api/v1/bridge/resources/environments/plan` | 每页至多一个 `host-environment-config`，签名绑定平台、账号、主机、主机及成员代次、应用策略、配置摘要、环境修订、探测序号和时间窗。相同修订仍刷新观测 |
| 主机证明 | `/api/v1/bridge/resources/environments/report` | 实例 ID、环境预期修订、配置摘要、序号、操作号与具名事实，回执含修订和序号 |
| 节点证明 | `/api/v1/bot-nodes/resources/environments/list` | 绑定本人账号、个人 Bot、空间、目标主机及授权代次。仅返回项目、版本族、按动作结论及缺项名 |

列表默认 20 条，最多 50 条。用 `nextCursor` 原样续页，作用域变化时重新读取。写入按主体、方法、操作号核对，请求体变化返回 `operation/conflict`，旧修订或旧序号返回 `revision/conflict`。客户端遇到不确定结果沿用原请求和操作号，重新取得证明。计划最长五分钟，受策略到期时间限制。缺少证据为 `unknown`，明确缺项为 `blocked`，全部满足为 `ready`，可分析但后续动作未齐时整体为 `partial`。`test` 表示测试条件，`deliver` 还要求完整项目测试证据。

## 环境初始化

P8 [共享类型、配方目录和严格校验](../../packages/mobile-protocol/src/environment-setup.ts)使用独立请求头 `x-cetus-environment-setup: environment-setup/v1`，与[环境检测](#环境检测)分开协商。下表均为 POST，403、409 等拒绝也回显该头，挑战须携带并核对回显。缺头或未知路径按不可用处理，端侧保持只读。

| 通道 | 路径 | 内容 |
| --- | --- | --- |
| 本人 Web | `/api/v1/me/resources/environments/setup/prepare` | `instanceId,expectedRevision,recipeId,scope,target{relativePath},operationId`，返回 `runId,state,recipeDigest,recipe`。只写 Gateway，不触达主机 |
| 本人 Web | `/api/v1/me/resources/environments/setup/apply` | `runId,recipeDigest,previewDigest,acknowledgements,ttlMs,operationId`，返回审批 `SetupApproval` |
| 本人 Web | `/api/v1/me/resources/environments/setup/status` | 按 `runId` 或 `instanceId` 分页，返回计划、主机预览、审批、步骤回执和派生授权状态 |
| 本人 Web | `/api/v1/me/resources/environments/setup/cancel` | `runId,operationId`。未下发执行时直接取消，否则请求主机回退 |
| 本人 Web | `/api/v1/me/resources/environments/setup/resume` | `runId,operationId`。仅 `waiting-login`、`waiting-manual` 可用，本人在本机完成登录或注册后递增继续计数 |
| 主机证明 | `/api/v1/bridge/resources/environments/setup/plan` | 每页至多一个 `host-environment-setup` 下发，`phase=preview/execute/cancel` |
| 主机证明 | `/api/v1/bridge/resources/environments/setup/report` | 预览返回 `runId,state`；执行和取消上报完整回执快照，返回 `runId,journalSeq,control` |

**配方。** `SETUP_RECIPES` 为闭合目录：`uv-python311-darwin`、`uv-python311-win32`、`poetry-python36-darwin-rosetta`、`poetry-python36-win32`。`buildSetupRecipe(config, request)` 由已保存的模板、主机、实例和请求确定性生成七步计划：预检、工具、仓库、独立运行环境、依赖、工作区注册、自检。每步列出来源、资源（根引用加相对路径与访问方式）、磁盘影响、前提、人工项和回退方式，另给出不适用项、风险和回退边界。目标相对路径限 1～4 段普通名称，拒绝绝对路径、盘符、`..`、`.git`、`.cetus-setup` 和 Windows 保留名。平台、架构、运行方式或包管理器与配置不符时不生成计划。计划和请求不含脚本、命令、URL、凭据或本机绝对路径。

**下发与重推导。** 签名绑定平台、账号、主机、主机及成员代次、当前策略修订、配置摘要、环境修订、请求、配方摘要、下发序号和至多五分钟的时间窗。Bridge 按本机目录重新推导计划，任一字段不同即拒绝。`recipeDigest` 覆盖请求、计划、配置摘要与环境修订，来源、版本、目录映射或授权变化都会作废原预览和审批。

**预览与审批。** 主机预览只读，返回七步状态 `present/absent/blocked/manual/unknown/not-applicable`、风险、磁盘结论、执行能力和加盐的本机事实摘要，`previewDigest` 不含观测时间。阻断风险、未知步骤、磁盘不足或主机只能预览时不可批准。预览十分钟内且主机联络未中断时可批准，须逐项确认计划与预览中标为需确认的风险，不能附加其他风险码。审批绑定账号、主机、主机及成员代次、环境修订、配置、配方和预览摘要、确认项与 1～60 分钟有效期，不绑定例行续期的策略修订。同一操作号重放返回原审批，同一 run 不能产生第二个审批。

**回执与控制。** 执行回执为七步完整快照，`journalSeq` 单调。相同序号相同内容按原回执返回，不同内容为 `operation/conflict`，旧序号为 `revision/conflict`。`control=continue` 才能开始下一步，`cancel` 要求回退并结束，`stop` 表示授权变化、审批过期或配置变化，停在步骤边界不再写入。审批过期或主机重新绑定后仍可取消并下发 `cancel`，该阶段只回收本 run 创建的资源，签入当前代次而不要求与审批相同。执行下发可带 `resume` 计数，主机在等待登录或手动操作时不自行重试，只在计数增加后重做等待中的步骤。配置变化后不再下发执行，只能取消。`failed`、`rolled-back`、`succeeded`、`cancelled`、`revoked` 等为终态。

**离线核实。** `status` 增加 `contact`、`lastContactAt`、`offlineMs`、`occupied`、`sealed`、`revision` 和可选 `evidence`。签名投递携带 `journalRequired: true` 时禁止缺日志重建。原主机重联后先重新对账。主机以 `host-control` 证明向 `/api/v1/bridge/resources/environments/setup/evidence` 提交 `operationId, runId, hostId, instanceId, revision, evidenceId, recipeDigest, approvalId, journalSeq, lockGeneration, sealedAt, conclusion`，只接受 `stopped-verified`。证据有效期 120 秒。旧投递、继续、取消及回执在封存后失效。本人以同源 Web 会话与 CSRF 向 `/api/v1/me/resources/environments/setup/attest` 提交新操作号、运行号、主机、实例、最新修订、证据号和 `confirmed: true`。核对成功转 `abandoned`，不清理本机资源。两个操作均绑定当前身份并按操作号幂等，重联、配置变化或过期后须重新核实。登录授权只在主机内存中，线协议仍仅通过 `resume` 表达本人继续。

## CET-055 派发前模型与思考强度（`bot/v1/dispatch-config` & `dispatch/config-v1`）

节点按原目标电脑的当前授权生成派发回执。不可见时 `files` 为空，`canOpenWorkbench` 为 `false` 且省略 `workbenchRef`，目标和模型字段只返回受限占位值。授权变化可以不改变任务修订号。普通待办改选后仍核原待办授权。`bot/private/resolve` 打开工作台须使用回执中的 `workbenchRef`。导航或打开工作台时，随引用传入的 `dispatchId` 和 `attemptId` 必须指向同一次执行，即使两项属于同一计划也不能混用。文件定位还需同时提供两个编号和文件引用，重试时再次核权。具体边界见[安全模型](security.md#cet-055-派发前配置安全与隔离边界)。

`succeeded` 只说明该轮执行成功。Runtime 从本次匹配的实际调用记录生成 `evidenceRef`，运行号变化后清除旧证据。`files` 中的名称和引用表示本次声明，不能证明文件内容、版本、可读性或整项交付。空数组也可能是缺少清单、状态过期或失权。节点提示中的 `fileList` 和原授权校验信息均为内部数据，不扩展线协议。旧端无回执元数据时，[受控历史正文](../bot/architecture.md#工作查证的证据边界)仍按原里程碑展示。

两段独立协商、默认启用并可分别关闭，契约见 [bot-dispatch-config.ts](../../packages/mobile-protocol/src/bot-dispatch-config.ts)：

1. **App ↔ Runtime**：`BOT_CAP_DISPATCH_CONFIG = "bot/v1/dispatch-config"`。精确分派 `bot/dispatch/{origin,options,prepare,preview,models,revise,confirm,dismiss,inspect,calls,personal/inspect}` 与 `bot/private/resolve`（位于 `bot/private/*` 与 `bot/coord/*` 前缀匹配之前）；`bot/private/lookup` 扩展 `origin`、`prepare`、`revise`、`confirm`、`dismiss` 命名空间；`bot/private/records` 仅在协商后附带严格校验的 `tasks[]`；`bot/private/changed` 新增 `kind: "task"`。
2. **Runtime ↔ Gateway ↔ Bridge**：`BOT_DSH_CONFIG = "dispatch/config-v1"`，握手响应头 `x-cetus-dispatch-config`，同时带 `x-cetus-dispatch-route`（`ordinary` 或 `personal`）作为路由提示，节点仍需按签名租约和 Bridge 校验申请对应路由的配对租约。中继连接不转发升级头，保持 fail-closed。Gateway 在同一授权快照下经 `POST /api/v1/bot-nodes/dsh-config-leases` 签发配对的 `bot-dsh-lease` 与 `bot-dsh-config-lease`（域 `dsh`，`pairedLeaseId`、`pairedLeaseDigest`、`route`、`botId`、`policyRevision` 强绑定）。Bridge 路由白名单分列 `ordinary` 与 `personal`，提供 `dispatch/{catalog,open,send,inspect}`。强制策略启用时，列工作区、会话、待审批及个人队列只读观察也走同路由配对租约；旧版写入口被拒绝。
3. **错误码与披露文案**：新增 `dispatch/config-mismatch` 与 `dispatch/config-unavailable`；面板固定提示 `BOT_DISPATCH_DISCLOSURE = "该电脑会话后续也沿用此配置，不改变电脑默认值和小鲸的对话模型"`。
4. **状态边界**：`ordinary` 预览不含 `humanSource`/`executeBy`；`personal` 必须同时携带 `humanSource` 与 `executeBy` 且 `origin(recheck)` 不重复建会话或入队；`bot/dispatch/personal/inspect` 纯只读且返回正整数 `queueRevision`。`dispatch/inspect` 可选携带 `turnOutcome: "completed" | "failed" | "cancelled" | "interrupted" | "unknown"`，避免将失败/取消/中断误判为成功；`succeeded` 严格要求 `turnOutcome === "completed" && delivery === "accepted" && verification === "matched" && runId && evidenceRef`。`bot/dispatch/options` 与 `bot/dispatch/prepare`（`kind: "select"`）通过 `cursor` / `nextCursor` 支持全量主机、工作区和会话分页；`bot/private/actions` 在启用时为已核验纯文本用户消息签发 `kind: "dispatch"`。
