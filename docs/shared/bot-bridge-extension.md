# Bot–Bridge–DSH 能力接入规范

状态：当前维护。本文是新增 DSH 能力暴露给 Bot 时的唯一共享接入规范，依据当前源码、协议和自动化测试维护。历史设计、阶段报告和验收记录保留原文，但必须按其提交或版本边界阅读。

## 1. 适用范围和职责

本文覆盖 `packages/mobile-protocol`、`packages/dsh-mobile-bridge`、`packages/bot-runtime`、`packages/gateway`、`apps/mobile`、Mac Computer Daemon 及相关测试和部署资产。

| 组件 | 责任边界 |
| --- | --- |
| DSH | 宿主工作台、会话、工作区、审批/提问、文件和主机能力。只由 DSH 提供真实执行结果。 |
| Bridge | 线协议适配、能力声明、请求 schema、方法白名单、宿主调用、授权复核、租约围栏、断线和未知结果语义。 |
| Bot Runtime | 模型工具、意图路由、工具装配、确认流程、节点账本、租约申请和结果投影。模型工具描述不能替代服务端授权。 |
| Gateway | 账号、Bot、节点、主机、空间、设备登记、策略、BotGrant、host grant、lease、版本和撤权控制面。 |
| App | 登录、授权入口、确认卡片、状态、错误和降级提示、工作台跳转、交付物展示。 |
| Computer Bridge | 仅处理明确的 Mac 桌面、GUI、浏览器和屏幕操作。不能代替 DSH 工作区、会话、进度或任务状态查询。 |

### 1.1 三条业务通道

- 工作台 App 使用 `wss://<tailnet-host>:<port>/mobile/v3`，由 Bridge 映射 DSH 工作台业务。历史 `/mobile/v2` 已移除，当前实现返回未知路径错误。
- 普通 Bot 调度使用 Bridge 的 `wss://<tailnet-host>:<port>/mobile/bot-v1`。协议能力是 `bot/v1/dsh-dispatch`，Bridge 使用独立的 `bot-dsh-lease`、双向证明和方法白名单。
- 受管任务使用独立的 `/mobile/bot-v2`。它有独立的租约、证明上下文、任务方法和开关，不能把 v1 的写入方法当作 v2 的任务执行方法。当前生产配置默认关闭任务发现和写入，交付物导出另有独立开关。
- 个人 Bot 与 Gateway 的公网会话使用 `/bot/v1`。它不是 Bridge 的 `/mobile/bot-v1`，两者的握手、租约和方法集合不同。

## 2. 能力分类

新增能力必须先归入一个或多个类别，并明确是否只读。

1. 只读查询，包括主机、工作区、会话、环境、任务视图和结果查证。
2. 有副作用操作，包括创建会话、发送、停止、设置、调度和资源写入。
3. 长任务和流式状态，包括订阅、事件、进度、断线恢复和终态。
4. 工作区和会话，包括 `workspace/*`、`session/*`、工作区树和 Git Diff。
5. 协调计划，包括 `coord/*`、任务话题、目标修订和资源认领。
6. 文件和交付物，包括附件、`present` 交付物、任务导出和预览。
7. 受管任务，包括 `/mobile/bot-v2`、命令绑定、查证、拒绝证据和队列。
8. Skill，包括声明式 Skill、受管技能和个人技能库。
9. Computer 和浏览器，包括 Mac 屏幕、GUI、Chrome、下载和人工接管。
10. App 本地能力，包括 Android 文件、设备控制、通知和本地助手。

## 3. 新增能力的标准接入流程

按以下顺序完成，每一步都要有代码或测试位置可追溯。

1. **能力归类**。说明数据来源、是否只读、是否有副作用、是否长任务、是否需要宿主或设备。
2. **定义 capability**。在 `packages/mobile-protocol/src` 定义唯一能力名，并说明默认关闭、协商上下文和缺失行为。
3. **定义严格 schema**。请求、响应、事件、错误和未知字段策略使用共享解析器。默认拒绝未知字段，只有明确标记为可扩展的对象才可忽略未知字段。
4. **定义方法白名单**。在对应通道列出完整方法名、方向、参数、响应和不可开放的方法。不能把任意宿主 RPC 转发给 Bot。
5. **定义版本和兼容策略**。记录 `schemaVersion`、协议 major、旧 App、旧 Runtime、旧 Bridge 和旧 Gateway 的组合行为。
6. **定义错误码**。区分参数错误、越权、能力缺失、主机离线、租约过期、超时、结果未知和内部错误，并标记是否可重试。
7. **定义授权坐标**。至少列出 `accountId`、`nodeId`、`botId`、`spaceId`、`threadId`、`hostId`、`workspaceId`、`sessionId`、`grantEpoch`、`policyRevision`、`bindingRevision` 和 `lease` 中实际使用的字段。
8. **实现 Bridge handler**。在进入 DSH 前校验 schema、白名单、主体、租约、策略、连接代次和目标归属。结果返回前再次复核授权。
9. **实现 Bot Runtime 工具和路由**。只把允许的能力装配到交互回合。为写操作使用独立工具和 `requireApproval`，为只读能力使用边界明确的 read 工具。
10. **接入 Gateway 策略或 lease**。新增能力只有在 Gateway 策略、账号权限、Bot 开关、主机授权和租约全部满足时才可用。
11. **接入 App 展示和确认**。App 同时检查能力位和 accepted context，不把能力名回显当作能力已接通。确认卡片必须绑定原参数摘要和授权修订。
12. **增加安全回归**。至少覆盖撤权、重启、断线、重复请求、参数冲突、旧端降级、未知结果和能力缺失。
13. **更新维护文档**。同步共享协议、模块指南、功能现状、CHANGELOG、部署说明和测试入口。历史报告不改写结论，只补适用版本说明。

## 4. 协议和命名规范

### 4.1 Capability、method 和路径

- capability 使用稳定的版本化命名，例如 `bot/v1/dsh-dispatch`、`bot/v1/tasks-view`、`coord/observe-v1`。
- method 使用小写命名空间和 `/` 分隔，例如 `session/list`、`coord/observe`、`task/export/chunk`。方法白名单按完整字符串匹配。
- capability 表示可协商的功能集合。method 表示该能力内的单个操作。拥有 capability 不等于拥有每个 method，仍须经过方法白名单和授权检查。
- `/mobile/v3` 是工作台业务通道。`/mobile/bot-v1` 是 Bot 调度 Bridge 通道。`/mobile/bot-v2` 是受管任务通道。`/bot/v1` 是公网 Bot Runtime 通道。四者不能互相回退来绕过权限。
- `schemaVersion` 表示该对象的 schema 版本。线协议 major 变化必须按兼容性变更处理。新增可选字段须有旧端行为和测试，未知必需字段或签名上下文变化必须拒绝。

### 4.2 预算、分页和身份

- 共享协议以最终 UTF-8 JSON 字节计算帧大小。Bridge 默认出站单帧 1 MiB，App 入站 256 KiB。Bot 调度独立限制 8 条待握手、8 条就绪连接和 32 个在途请求。受管任务入口按任务协议使用 256 KiB 入站和分片预算。
- 列表接口必须声明默认页大小、上限、游标绑定的授权范围和快照。游标不能跨账号、Bot、空间、主机、条件或策略修订复用。
- `requestId` 标识客户端请求，必须在同一逻辑操作的重试中复用。`operationId` 用于需要跨服务或共享模式 CAS 的业务操作。`revision` 用于状态 CAS。`lease` 用于短期执行准入。四者不能互换。
- 结果未知表示服务端无法证明是否发生副作用。未知结果只能使用原身份、原请求和原查证方法核对，不得换新 ID 自动重放。

## 5. 权限和安全规范

每个扩展的设计和测试至少回答以下问题。

- 主体是哪个 `accountId`、`nodeId`、`botId`、`spaceId`、`threadId`、`hostId`、`workspaceId` 和 `sessionId`。
- 连接或对象使用哪个 `grantEpoch`、`policyRevision`、`bindingRevision`、登录/登记代次和 `lease`。
- Gateway 是否签发能力，Bridge 是否在当前策略中接受，Runtime 是否装配工具，App 是否显示入口。
- 是否需要用户确认，确认绑定哪些参数摘要、目标、修订和有效期，是否允许无人值守。
- 撤权、切换账号、重启、断线、租约过期、策略刷新失败和授权正在刷新时的行为。
- 结果未知时使用什么原操作查证，何时禁止重试，如何保留去重和审计证据。

服务端必须在握手、进入 handler、执行前、异步结果返回前和推送前复核授权。模型不能通过工具描述、提示词、隐藏参数或 Computer 工具获得额外权限。Bridge 与 Runtime 失去可信策略或可信时间时 fail-closed，停止新写操作和需要授权的定时触发。

## 6. Bot Runtime 工具规范

### 6.1 DSH 能力

- `bot_dsh_read` 在授权范围内免确认读取主机、工作区、会话和有限摘要。按[工具定义](../../packages/bot-runtime/src/capabilities/dsh-dispatch.ts)还可读取 Timeline 摘要、模型目录或执行派发预检。预检不授予写入权限。
- `bot_dsh_environments` 只返回已授权环境摘要，不申请 DSH 租约，不连接电脑，不回落到旧派发通道。群聊和无人值守任务不装配它。
- `bot_dsh_dispatch` 负责 `create_and_send` 和 `send_to_session`，必须 `requireApproval`。确认前连接目标并生成预览，执行前再次核对目标和授权。结果未知时只查原请求，不得重放。单轮成功和文件声明的含义见[工作查证的证据边界](../bot/architecture.md#工作查证的证据边界)。
- `coord/observe` 只读已登记的普通请求。附带[同轮清单](protocol.md#工作查证只读契约)需单独发现扩展并同时验证两个签名范围。另行协商[原轮明细](protocol.md#本人待办和原入口)后可核本人待办或文本创建与读回。文件核验使用独立配置派发租约，原号观察不授予文件或写权限。
- `bot_dsh_stop` 必须 `requireApproval`。它只能请求停止执行时指定会话的当前回合，不能锁定预览时的运行。按次停止应回工作台核对。受理不证明已停止，也不能释放外部资源。
- `bot_dsh_personal` 是个人工作区队列的独立工具，仍需本人原文、目标核对和确认。它不能作为普通调度工具的静默回退。
- `bot_resolve_execution_target` 只用于已协商的目标选择。模型提供的标签不能扩大授权，改选会使旧确认失效。

普通 DSH 工作区、会话、进度和任务查询必须走 `bot_dsh_read` 或对应的结构化任务工具。Computer 工具只能用于明确的 Mac 桌面或 GUI 请求，不能代替这些查询。无人值守定时任务不挂载 DSH 写工具、Computer 工具、审批型工具或受管写入工具。

### 6.2 路由和降级

[知识库主机副本](../bridge/development.md#知识库主机副本)单独使用 `knowledge/host-v1`，要求直连、配对配置租约、完整请求摘要和主机本地登记。状态、预备、确认、查证与快进只使用[固定动作](../../packages/mobile-protocol/src/knowledge-host.ts)。不向模型开放仓库命令或电脑绝对路径，缺能力时不自动换电脑。

Runtime 先识别意图，再根据当前策略、Bot 开关、主机授权、能力协商和目标证据装配工具。能力不存在时隐藏入口或返回结构化不可用，不改走另一个通道。主机离线时必须告知用户可用的其他授权主机，等待用户选择和确认，禁止静默切换。

## 7. 兼容和降级规范

| 情况 | 必须行为 |
| --- | --- |
| 旧 App | 只使用已协商的字段和方法，隐藏缺失能力，不发送未知扩展请求。 |
| 旧 Bot Runtime | Bridge 保持普通通道，不能把新能力注入旧方法。 |
| 旧 Bridge | Runtime 看到缺少能力或方法时停止相关请求，不能通过 Computer 或旧写通道旁路。 |
| capability 缺失 | 只读入口显示不可用或隐藏。写操作拒绝，不猜测已执行。 |
| 方法不支持 | 返回明确的 `protocol/unknown-method` 或能力缺失错误，不换通道重试。 |
| 主机离线 | 返回 `dsh/host-offline` 或对应可重试错误，保留原请求查证入口。 |
| Gateway 不可用 | 不延长旧授权，不签发新租约。超过策略新鲜度后停止受理。 |
| lease 过期 | 拒绝新请求并关闭受影响连接，重新获取租约后才可继续。 |
| 授权正在刷新 | 工作台可返回 503 和重试提示，Bot 写操作保持阻断。 |
| 结果未知 | 只查原请求、原会话和原命令，不自动重放，不以列表差集推断结果。 |
| 部分能力可用 | 只开放已通过能力位、context、策略和方法白名单交集的部分。 |

`/mobile/v2` 的文字只允许出现在历史兼容说明或明确的拒绝测试中。当前维护文档不得把它写成可用业务通道。

## 8. 测试和验收矩阵

| 组件 | 最小要求 |
| --- | --- |
| mobile-protocol | schema 正常路径、未知字段、非法字段、版本拒绝、方法集合、签名 transcript、分页/帧预算和错误码。 |
| Bridge | handshake、白名单、越权、撤权、策略刷新、租约到期、重启、断线、重复请求、参数冲突、结果未知和旧 Gateway 降级。覆盖 `/mobile/v3`、`/mobile/bot-v1`、`/mobile/bot-v2` 的互斥边界。 |
| Bot Runtime | 工具装配、意图路由、`requireApproval`、目标变更、主机离线、撤权中止、未知不重放、无人值守不挂载 DSH/Computer、任务查证和队列 CAS。 |
| Gateway | Bot/host grant、账号和 Bot 权限、lease 签发、epoch 推进、撤权传播、策略过期、旧请求拒绝和审计。 |
| App | 能力位与 context 双检查、确认卡片、状态/错误/降级、断线恢复、缓存退役、工作台跳转和不显示越权入口。 |
| tools/bridge-probe | 固定 owner、TLS/SPKI、方法拒绝、撤权断流、版本组合和真实产物边界。 |
| 文档与发布 | `pnpm docs:check`、链接和标题锚点、CHANGELOG、功能现状、`git diff --check` 和受影响产品发布元数据。 |

每类测试至少有正常、越权、撤权、重启、断线、重复请求、参数冲突和旧端降级用例。真实 Tailnet、签名 APK、安装、生产部署和真实模型属于独立验收，不能用本地回环测试替代。

## 9. 新增 DSH 功能接入模板

复制以下清单到对应设计或变更记录，并填写真实路径和命令。

```text
- [ ] 能力名称：
- [ ] capability：
- [ ] 通道和方法：
- [ ] 请求 schema：
- [ ] 响应、事件和终态：
- [ ] 错误码与 retryable：
- [ ] accountId/nodeId/botId/spaceId/threadId/hostId/workspaceId/sessionId：
- [ ] grantEpoch/policyRevision/bindingRevision/lease：
- [ ] 默认开关与能力协商：
- [ ] 是否需要用户确认，确认摘要和 TTL：
- [ ] 是否允许无人值守：
- [ ] 幂等键、CAS 修订和结果未知查证：
- [ ] 撤权、重启、断线和 lease 过期行为：
- [ ] 旧 App、旧 Runtime、旧 Bridge、旧 Gateway 降级：
- [ ] Bridge 文件：
- [ ] Runtime 工具和路由文件：
- [ ] Gateway 策略或 lease 文件：
- [ ] App 展示和确认文件：
- [ ] 测试文件：
- [ ] 文档和 CHANGELOG：
- [ ] 验收命令及结果：
```

## 10. 当前实现索引

- 协议入口：[bot.ts](../../packages/mobile-protocol/src/bot.ts)、[bot-dsh.ts](../../packages/mobile-protocol/src/bot-dsh.ts)、[task-wire.ts](../../packages/mobile-protocol/src/task-wire.ts)。
- Bridge 入口：[bridge.ts](../../packages/dsh-mobile-bridge/src/bridge.ts)、[bot-dsh-transport.ts](../../packages/dsh-mobile-bridge/src/bot-dsh-transport.ts)。
- Runtime 入口：[dsh-dispatch.ts](../../packages/bot-runtime/src/dsh-dispatch.ts)、[dsh-dispatch capability](../../packages/bot-runtime/src/capabilities/dsh-dispatch.ts)、[action-tools.ts](../../packages/bot-runtime/src/engine/action-tools.ts)、[mastra-engine.ts](../../packages/bot-runtime/src/engine/mastra-engine.ts)。
- 现状与兼容：[系统架构](architecture.md)、[业务协议](protocol.md)、[兼容规则](compatibility.md)、[安全模型](security.md)、[功能现状](feature-matrix.md)。
- 任务进度查询必须遵循[Bot 任务进度与 DSH Timeline 规范](timeline-progress.md)。`coord-view` 的 Runtime 协调状态不能替代 DSH Timeline 的任务树，ETA、修订和 watch 只能在宿主提供真实来源后加入协议。
