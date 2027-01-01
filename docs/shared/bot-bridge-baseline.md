# Bot–Bridge–DSH 能力基线审计

状态：基于当前工作区源码与维护文档的只读审计。本文只记录现状，不改变协议、权限或默认配置。

审计范围包括 `docs/shared/architecture.md`、`protocol.md`、`compatibility.md`、`security.md`、`docs/bridge/development.md`、`docs/bot/architecture.md`，以及 mobile protocol、Bridge、Bot Runtime 的 Bot/DSH 实现。工作区已有的 `cetus-review/开发进度.md` 修改未触碰。

## 1. 结论摘要

- 普通 Bot DSH 通道是 Bridge 的 `/mobile/bot-v1`，协议 capability 为 `bot/v1/dsh-dispatch`。它承载工作区、会话、待处理快照、会话历史/活动、个人控制、创建/发送/停止和 `coord/observe`。个人 Bot 配置与普通写入互斥。
- 受管任务是独立的 `/mobile/bot-v2`。`task/discover`、`task/pending`、`task/export/*` 等只读能力可以按配置开放，任务写入和输入分片另外受 `platformTaskWritesEnabled` 等开关约束。Bridge 配置明确写着 v2 与普通 v1 互斥，默认关闭。
- `bot/v1/*` 是 Bot Runtime 对 App 的公网 WSS RPC/事件面，不能与 `/mobile/bot-v1` 混称。`bot/v1/coord-*`、`bot/dispatch/*` 由 Runtime 的 `CoordService` 处理，`coord/observe` 是 `/mobile/bot-v1` 内部的 DSH 观察方法。
- DSH 只读工具 `bot_dsh_read` 和 `bot_dsh_environments` 不需要确认。`bot_dsh_dispatch`、`bot_dsh_stop`、个人 DSH 工具必须走确认卡片。无人值守回合不挂载 DSH 工具。
- 电脑控制 `bot/v1/computer` 是独立的 Mac Computer Bridge，不能替代工作区、会话、进度或任务状态读取。Runtime 的工具描述和 `bot_dsh_environments` 都明确了这一边界。
- 撤权和策略变化采用 fail-closed。Bridge 在握手、每次 RPC、宿主读取和写入边界重新授权，Runtime 对在途操作中止并把写操作的超时或断线归为 `dsh/result-unknown`，禁止自动重放。

## 2. 组件与通道边界

| 组件 | 当前职责与证据 |
| --- | --- |
| mobile-protocol | 定义 capability、严格请求/响应校验、签名租约、错误码和帧路径。Bot 入口从 [`bot.ts`](../../packages/mobile-protocol/src/bot.ts) 导出，DSH 契约在 [`bot-dsh.ts`](../../packages/mobile-protocol/src/bot-dsh.ts)，受管任务在 [`task-wire.ts`](../../packages/mobile-protocol/src/task-wire.ts)，协调在 [`bot-coord.ts`](../../packages/mobile-protocol/src/bot-coord.ts)。 |
| Bridge | [`bridge.ts`](../../packages/dsh-mobile-bridge/src/bridge.ts) 适配 `ctx.sessionController`、工作区、pending 和宿主文件。[`bot-dsh-transport.ts`](../../packages/dsh-mobile-bridge/src/bot-dsh-transport.ts) 承担 Tailnet WSS、双向证明、连接预算和租约重检。 |
| Bot Runtime | [`dsh-dispatch.ts`](../../packages/bot-runtime/src/dsh-dispatch.ts) 管理目标、租约、读写方法和未知结果。[`capabilities/dsh-dispatch.ts`](../../packages/bot-runtime/src/capabilities/dsh-dispatch.ts) 暴露模型工具。[`transport.ts`](../../packages/bot-runtime/src/transport.ts) 处理 `bot/v1` RPC 和协调服务。 |
| Gateway | 维护账号、Bot、节点、主机、Bot host grant、策略 revision、lease 和 capability 投影。DSH host grant/lease 入口在 [`platform-bot-dsh.ts`](../../packages/gateway/src/platform-bot-dsh.ts)，Bot 节点策略投影在 [`platform-bots.ts`](../../packages/gateway/src/platform-bots.ts)。 |
| App | 通过 `bot/v1` 连接 Bot Runtime，展示聊天、确认卡片、协调时间线、任务文件和电脑控制状态。DSH 目标与确认校验在 [`bot-dsh-view.ts`](../../apps/mobile/src/store/bot-dsh-view.ts)，协调状态在 [`bot-coord.ts`](../../apps/mobile/src/store/bot-coord.ts)，任务导出在 [`bot-task-files.ts`](../../apps/mobile/src/store/bot-task-files.ts)。 |

## 3. 当前能力清单

### 3.1 Bot–Bridge DSH 通道与工作区/会话

| 能力名称 | 方法 / RPC | 协议 | Bridge | Runtime 工具或路由 | Gateway / 授权 | App | 默认关闭 | 确认 / 无人值守 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 普通 Bot–Bridge 通道 | `wss://…/mobile/bot-v1`，`workspace/list`、`session/list`、`session/list/page`、`session/search`、`session/history`、`session/activity`、`session/settings/get`、`pending/snapshot` | `BOT_DSH_PATH`、`BOT_CAP_DSH_DISPATCH`、`BOT_DSH_METHODS`，定义于 [`bot-dsh.ts:10-23`](../../packages/mobile-protocol/src/bot-dsh.ts#L10-L23) | [`handleBotDshRequest`](../../packages/dsh-mobile-bridge/src/bridge.ts#L1580-L1757)。工作区和会话均通过宿主服务读取，响应前调用 `scope.authorize()` | `BotDshDispatch.read()` 和 [`bot_dsh_read`](../../packages/bot-runtime/src/capabilities/dsh-dispatch.ts#L14-L23)。工具选择器明确要求工作区、会话、进度查询优先使用该工具 | Gateway 账号权限 `permissions.dshDispatch`、Bot host grant、`grantEpoch`、策略有效期和节点绑定。Runtime 只接受当前会话 `botId/accountId/nodeId` 相符的 grant | Bot 会话连接和 DSH 目标选择，状态辅助在 [`bot-dsh-view.ts`](../../apps/mobile/src/store/bot-dsh-view.ts#L30-L55) | DSH 调度由节点和账号显式启用。未协商 capability、无 grant 或 host 离线时不可用 | 读取免确认。仅交互回合挂载。无人值守不挂载 DSH 工具 |
| 创建/发送/停止 DSH 会话 | `session/create`、`session/send`、`session/stop` | 同上，写方法集合为 `WRITE_METHODS`，见 [`dsh-dispatch.ts:23`](../../packages/bot-runtime/src/dsh-dispatch.ts#L23) | [`bridge.ts:1696-1752`](../../packages/dsh-mobile-bridge/src/bridge.ts#L1696-L1752)。发送仅接受 queued plain text。个人模式会拒绝普通 create/send/stop | `bot_dsh_dispatch`、`bot_dsh_stop`，`requireApproval: true`，见 [`capabilities/dsh-dispatch.ts:234-241`](../../packages/bot-runtime/src/capabilities/dsh-dispatch.ts#L234-L241)。Runtime 的 `checkTurn()` 在执行前后复核权限、空间、grant revision | Gateway 的 `dshDispatch` 账号权限、逐机 host grant、空间资源 action `dispatch` 和 lease。Gateway 不替代 Runtime/Bridge 的最终复核 | App 解析确认预览并在 `bot-coord.ts` 提交 `bot/dispatch/decide` | `dshDispatch`、host grant、Bot 开关均默认不授予 | 每次写入必须确认。无人值守禁止，调度工具不会进入 scheduler run |
| 个人 Bot DSH 控制 | `personal/control`，discover、工作区/会话控制由个人协议解析 | `BOT_CAP_PERSONAL` 与 [`personal` 契约](../../packages/mobile-protocol/src/personal.ts) | [`bridge.ts:1594-1631`](../../packages/dsh-mobile-bridge/src/bridge.ts#L1594-L1631)。要求 `personalBot`、host approval、独占实例、`workspace-write/read-only + approval=ask` | Runtime 的 `bot_dsh_personal` 是写工具，App 将其作为确认目标 | Gateway 个人 Bot 绑定、账号/node/host/grantEpoch 和 host approval。安全文档要求个人模式保持预设和审批约束 | App 个人 Bot 会话与确认卡片 | 配置缺失时关闭 | 写操作确认。无人值守不允许个人 DSH 写入 |
| `coord/observe` | Bridge RPC `coord/observe`，请求带 `requestId`；观察能力头 `x-cetus-observe`，能力值 `coord/observe-v1` | [`bot-dsh.ts:17-18`](../../packages/mobile-protocol/src/bot-dsh.ts#L17-L18)，观察记录校验在 `dispatch-observation` | [`bridge.ts:1724-1729`](../../packages/dsh-mobile-bridge/src/bridge.ts#L1724-L1729)。仅有 `scope.observeScope` 且非 personalBot 才允许，读取独立观察账本 | Runtime 在派发后通过 `BotDshDispatch.observe` 查证原请求、会话和事件快照 | 与原 Bot DSH lease、host grant、session 绑定复核。观察权限不扩大写权限 | App 通过 DSH 回执和原会话读取结果，不把观察结果当成新的授权 | 仅普通 DSH 派发路径按条件开启，个人模式关闭 | 观察免确认。仅用于查证原操作，无人值守不主动发起写操作 |

### 3.2 `bot/v1` 协调、受管任务、文件与环境

| 能力名称 | 方法 / RPC | 协议 | Bridge | Runtime 工具或路由 | Gateway / 授权 | App | 默认关闭 | 确认 / 无人值守 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `bot/v1/coord-*` 任务协调 | `bot/dispatch/pending`、`bot/dispatch/decide`、`bot/coord/list/get/events/watch/topic/plan/hold/cancel`，对应 `bot/v1/pending-dispatch`、`coord-view`、`coord-topics`、可选 `coord-plan` | [`bot-coord.ts:7-21`](../../packages/mobile-protocol/src/bot-coord.ts#L7-L21)，严格参数和结果解析 | 不走 Bridge DSH RPC。协调在 Bot Runtime ledger/`CoordService` 中，Runtime transport 负责方法白名单和可见性 | [`transport.ts:474-477`](../../packages/bot-runtime/src/transport.ts#L474-L477) 创建 `CoordService`。`bot/dispatch/decide` 只接受 App 的确认绑定 | 账号、Bot、节点、thread、`policyRevision`、`bindingRevision`、lease 和 `dshDispatch` 权限必须匹配。跨话题需要 `coordTopics`，计划写入还需 `coordPlan` | [`bot-coord.ts`](../../apps/mobile/src/store/bot-coord.ts) 维护在线、pending、goal、事件、确认和 revision；跨话题列表在 [`bot-coord-topics.ts`](../../apps/mobile/src/store/bot-coord-topics.ts) | 均按能力协商。`coordView`、`taskPush` 默认随派发启用，`coordTopics`、`coordPlan`、`pendingDispatch` 默认关闭 | 读取免确认。`bot/dispatch/decide`、hold、cancel 属于用户决策或副作用，必须原确认/操作 ID。无人值守不挂协调写工具 |
| 受管任务发现、状态和待处理项 | `/mobile/bot-v2` 的 `task/discover`、`task/pending`，Bot RPC `bot/task/list/get/events/status` 等 | [`task-wire.ts:11-20`](../../packages/mobile-protocol/src/task-wire.ts#L11-L20)，`bot/v1/tasks`、`tasks-view`、`task-interactions` 等 capability | v2 由 [`bot-dsh-transport.ts`](../../packages/dsh-mobile-bridge/src/bot-dsh-transport.ts) 以 task lease 建立。Bridge 任务请求由 `handleTaskRequest` 处理，读方法使用独立只读绑定窗口 | Runtime `dsh-task-client.ts`、`transport.ts` 的 task 路由、`bot-tasks` store。读状态不创建 DSH 会话 | Gateway task directory/lease、账号/Bot/space/host/task 作用域、grant epoch 和 policy revision | [`bot-tasks.ts`](../../apps/mobile/src/store/bot-tasks.ts) 展示任务、状态、待回答与待审批 | `platformTaskDiscoveryEnabled` 默认 `false`。未配置 v2 监听时普通 v1 不回退成任务写通道 | 读取免确认。无人值守可按已授权只读任务状态设计运行，但当前 DSH 执行工具不挂载 scheduler |
| 受管任务写入与输入分片 | `task/bind`、`task/context/put`、`task/submit`、`task/status`、`task/input/chunk`；Bot RPC `bot/task/send/status` | `bot/v1/tasks-execute`、`BOT_TASK_INPUT_METHODS`，任务动作 `discuss/inspect/test/writeCode/publishMR` | `platformTaskWritesEnabled` 默认关闭。Bridge 对 command、manifest、payload、scope、lease、grantEpoch、policyRevision 逐项核对，任务上下文有容量/TTL/撤权释放 | Runtime `createDshTaskCall`、`dsh-task-client`、`transport.ts` task execute 路由。写入必须来自受管任务入口，不是 `bot_dsh_dispatch` | Gateway task actions、Bot/space/host grant、lease 和 policy。生产 Bridge 写配置只触发发现告警，不能代替隔离执行器 | App 任务首派、续发、确认和状态页。生产写入仍以现状表为隔离验收范围 | `platformTaskWritesEnabled`、`tasks-execute`、任务 action 均默认关闭或需显式开启 | 首派/续发按任务协议和 App 确认流程。无人值守不挂载执行工具，不自动重试命令 |
| 任务交付物导出 | `task/export/list`、`task/export/chunk`，App 侧 `bot/task/file/list/exports/snapshot/read` | `BOT_TASK_READ_METHODS` 和导出上限见 [`task-wire.ts:19-48`](../../packages/mobile-protocol/src/task-wire.ts#L19-L48) | Bridge `task/export.ts` 与 `handleTaskRequest`。只读绑定可在最后提交后保留读取窗口，读取前后复核授权、realpath、源版本、敏感目录、文件类型和大小 | Runtime `dsh-task-call.ts` 的 `createDshTaskExportReader`、`task-files.ts`，不拨号 DSH 工作区浏览 | Gateway task view、host/task binding 和撤权代次。导出不授予工作区浏览或写入 | [`bot-task-files.ts`](../../apps/mobile/src/store/bot-task-files.ts) 分片读取、SHA-256 校验和离线缓存 | `platformTaskExportsEnabled` 默认 `false`，需 task discovery 或 writes 之一 | 由用户显式打开任务交付物详情触发，非确认型写操作。无人值守只允许既有只读授权，不能生成新导出 |
| `bot_dsh_environments` 环境摘要 | `listEnvironments`，Gateway project versions/missing/readiness 读取 | 复用 `bot/v1/dsh-dispatch`、`bot/v1/managed-skills`，严格参数 `hostId/projectId/cursor/limit` | 不接触电脑或 DSH session。由 Gateway/平台同步数据提供 | [`capabilities/environments.ts:15-25`](../../packages/bot-runtime/src/capabilities/environments.ts#L15-L25)，`requireApproval: false` | 需要 managed skill space、`dshDispatch`、两项 capability、账号权限和单 Bot/space 资源范围 | App 通过 Bot 工具结果显示环境候选和缺项 | 仅在 capability 协商、空间和权限全满足时挂载，默认无工具 | 免确认。无人值守不挂载，且 readiness 不扩大执行权限 |

### 3.3 Skill、Computer 和 App 本地能力

| 能力名称 | 方法 / RPC | 协议 | Bridge | Runtime 工具或路由 | Gateway / 授权 | App | 默认关闭 | 确认 / 无人值守 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Skill 目录、托管 Skill 与 DSH 分发投影 | `bot/skill/list/get/upsert/delete`、`bot/skill/managed/list/set`，能力 `bot/v1/managed-skills`、可选 `bot/v1/managed-skills-dispatch` | [`bot-managed-skills.ts:6-11`](../../packages/mobile-protocol/src/bot-managed-skills.ts#L6-L11)、`bot-skills.ts`、`skill-resources.ts` | Skill 同步/资源交付由 Gateway 与节点侧同步完成，Bridge 只把宿主已安装能力作为策略交集的一部分，不把 dispatch 行当作可运行工具 | Runtime Skill tools、managed skill projection。协议明确 dispatch 行 `enabled:false`，只表示缺项，不挂调度工具 | Gateway skill review、release、target bot/space/host、connector/resource 依赖、policy revision 和撤权 | App 的 Skill 管理和缺项提示；Bot 会话只看到当前协商能力 | 普通 Skill 取决于 Bot/space 策略。`managed-skills-dispatch` 明确默认关闭且不执行 | Skill 写入/发布按 Gateway 逐项确认。dispatch 投影不能无人值守执行 |
| Mac Computer Bridge / 浏览器 | `bot/computer/status`、`stream/open/close`、`control`、浏览器 action RPC；能力 `bot/v1/computer`，屏幕流 `/computer/v1/stream` | [`bot-computer.ts:5-27`](../../packages/mobile-protocol/src/bot-computer.ts#L5-L27)，严格 action、SPKI、控制模式和 `approved` 字段 | 不经 DSH `/mobile/bot-v1`。Mac daemon/Computer Bridge 维护副屏、接管、急停和浏览器，Runtime 通过反向桥接 | Runtime `computer-bridge.ts`、`capabilities/computer.ts`。工具提示明确工作区/任务查询必须走 `bot_dsh_read`，不能用 computer 工具替代 | Gateway 仅 Admin 账号、Bot/host computer permission、node capability 和策略。`allowTurnGrant`、active owner、human takeover、estop 参与复核 | App 展示屏幕流、人工接管/交还、急停和浏览器确认 | capability、节点能力、Admin 权限和 Bot 开关均需显式开启 | GUI/命令/下载等副作用按 computer policy 和确认卡片处理。无人值守仅限策略明确允许的安全动作，普通 DSH scheduler 不挂载 |
| App 本地手机能力 | `device/capabilities`、`device/tool/*`、`device/control/*`，由 ControlService 和 Android 原生执行层实现 | device capability/tool/result/progress 帧及 App 本地权限契约 | Bridge 负责设备通道和来源绑定，不能把手机配对身份当成资源授权 | Bot Runtime 不将其作为 DSH 工具，也不通过 Computer Bridge 代替本地执行 | Gateway 账号/设备登记和平台授权，具体 Android 资源权限由 App ControlService/原生层复核 | [`apps/mobile/src/device/control-service.ts`](../../apps/mobile/src/device/control-service.ts) 及 bootstrap 接线 | 资源权限和工具状态按设备策略默认关闭或未授权 | 每次资源操作按 App 本地授权和来源确认。无人值守只允许明确登记的安全任务，撤权立即停止推进 |

## 4. 撤权、重启、断线与未知结果语义

下表适用于上面的能力，括号中的“证据”是当前实现中已看到的具体行为。

| 能力 | 撤权 | 重启 | 断线 / 主机离线 | 未知结果与重试 |
| --- | --- | --- | --- | --- |
| `/mobile/bot-v1` 读 | Bridge `scope.authorize()` 在每个请求和响应前复核，连接可被 policy change fence 关闭。Runtime grant 消失则 `permission/denied` 或 `capability/unavailable` | 重新握手、重新签名、重新取得 lease 和 capability，不恢复旧写意图。只读可重新查询当前快照 | `dsh/host-offline` 或 capability unavailable。不得用 Computer 工具替代工作区读取 | 只读查询可由用户发起新读取。若请求已进入写边界，不以读到空结果推断未执行 |
| DSH 写入与停止 | Runtime `enforcePolicy()` abort 在途操作，Bridge 写前后复核租约。撤权后拒绝继续写 | `session/create` 可能已创建但标题未知时返回 `operation/unknown` 并保留 `sessionId` 查证坐标 | 写入超时/连接关闭映射 `dsh/result-unknown`，保持原目标和 ledger 证据 | 禁止自动重放。应回到原 DSH session、原 requestId 或 `coord/observe` 查证。代码明确提示“不要创建另一个 session 或 resend” |
| `coord-*` | Runtime 重新检查 thread、policy、binding、lease 和可见性，撤权后不推送 metadata，App detach watch | ledger 保留必要去重和状态，重启后按账本恢复/标记未知，不从空快照推断完成 | `watch` 断开后 App 重新读 `list/get/events`，跨话题需重新协商 | `bot/dispatch/decide` 冲突、过期或缺记录只读回，不重提交。App 注释明确“Conflict or missing receipt: only read back, never resubmit” |
| 受管任务写入 | Bridge 任务 host 每步核对 `grantEpoch`、`policyRevision`、scope 和 lease，撤权立即中止上下文/写入 | Bridge 重启后任务上下文缓冲不恢复，需重新上传。历史命令无独立证据保持阻断 | 执行方法超时/Abort 统一为 `dsh/result-unknown`，文件读取超时为 `dsh/host-offline` | 任务查询原 command/status，禁止自动重发。旧版本缺 `commandHead`、progress digest 或绑定证明时保持未知 |
| 任务导出 | 读取前后核对账号、任务、绑定、墓碑、窗口和文件资格，撤权返回 `permission/denied` | 导出缓存按源版本和坐标重新校验，不能把旧缓存当授权 | 只读导出断线可重新建立只读 lease，源版本变化返回 `file/conflict` | 可在同一源版本重新读取。`file/conflict`、`file/not-found`、`file/too-large` 不能自动换源 |
| 环境摘要与 Skill | 由 Gateway policy/space/connector/resource 交集决定，失权隐藏或返回 permission denied | 重新同步策略和签名版本，旧 projection 不扩大权限 | Gateway 不可用时保留不可用状态，不回退历史缓存执行 | readiness、Skill 缺项和旧 capability 只作为提示，不能推断可执行或自动安装 |
| Computer Bridge | `permission`、host busy、takeover/estop 和 account/Bot grant 重新复核。急停使控制状态进入 `estop` | stream/session 需要重新建立，人工接管状态不能当作新 Bot 授权 | 屏幕流断开显示 unavailable，不能把最后一帧当当前状态 | GUI/命令结果按 Computer RPC 的结果和 audit 查证。下载/上传/执行类未知时不得重放 |
| App 本地能力 | ControlService 和原生执行层按来源、任务 generation、权限实时复核，撤权停止派发 | SQLite 记录副作用派发和结算，重启先查账本，未知保留现场 | 断线不重放消息或审批，恢复时读取原任务/操作状态 | 只有原 operation/requestId 查证后才能继续，未知不自动补发 |

## 5. 测试与文档证据索引

| 范围 | 当前测试位置 | 覆盖证据 |
| --- | --- | --- |
| mobile-protocol | [`bot-dsh.test.mjs`](../../packages/mobile-protocol/test/bot-dsh.test.mjs)、[`bot-tasks.test.mjs`](../../packages/mobile-protocol/test/bot-tasks.test.mjs)、[`bot-computer.test.mjs`](../../packages/mobile-protocol/test/bot-computer.test.mjs)、[`bot.test.mjs`](../../packages/mobile-protocol/test/bot.test.mjs) | capability、严格 schema、lease/签名、任务方法、Computer RPC、旧端上下文兼容 |
| Bridge 普通 DSH | [`bot-dsh.test.mjs`](../../packages/dsh-mobile-bridge/test/bot-dsh.test.mjs) | 双 Ed25519 证明、live persisted grant、grant epoch、策略变化、握手拒绝 |
| Bridge 任务与导出 | [`task-commit.test.mjs`](../../packages/dsh-mobile-bridge/test/task-commit.test.mjs)、[`p4d-task-export.test.mjs`](../../packages/dsh-mobile-bridge/test/p4d-task-export.test.mjs)、[`task-send-rpc.test.mjs`](../../packages/bot-runtime/test/task-send-rpc.test.mjs) | 撤权/再授权、重复/冲突、上下文容量、导出资格、默认关闭和 unknown |
| Bot Runtime DSH | [`p2-dsh-engine.test.mjs`](../../packages/bot-runtime/test/p2-dsh-engine.test.mjs)、[`dsh-transport.test.mjs`](../../packages/bot-runtime/test/dsh-transport.test.mjs)、[`dsh-dispatch-tasks.test.mjs`](../../packages/bot-runtime/test/dsh-dispatch-tasks.test.mjs) | 工具选择、只读/写分离、目标限制、传输、任务调用和撤权 |
| Bot Runtime 协调 | [`p5-compat.test.mjs`](../../packages/bot-runtime/test/p5-compat.test.mjs)、[`p5-service.test.mjs`](../../packages/bot-runtime/test/p5-service.test.mjs) | coord capability、旧端降级、watch/reset、确认和跨话题可见性 |
| App | [`bot-dsh-view.ts`](../../apps/mobile/src/store/bot-dsh-view.ts)、[`bot-coord.ts`](../../apps/mobile/src/store/bot-coord.ts)、[`bot-task-files.ts`](../../apps/mobile/src/store/bot-task-files.ts) 及 App 测试目录 | 目标裁剪、确认预览、watch detach、任务分片和源版本校验。真机授权/生产 Tailnet 联调仍需独立验收 |
| 共享维护文档 | [`architecture.md`](architecture.md)、[`protocol.md`](protocol.md)、[`compatibility.md`](compatibility.md)、[`security.md`](security.md)、[`bridge/development.md`](../bridge/development.md)、[`bot/architecture.md`](../bot/architecture.md) | 组件职责、通道分界、默认关闭、降级、撤权和 Computer 边界 |

## 6. 未确定项与审计限制

1. 本次只读审计没有启动真实 DSH、Gateway、Tailnet、Android 真机或 Mac daemon，因此“代码存在”不等于生产部署已验收。`README.md` 的现状表也把真实 Tailnet、真机授权页和部分连接器验收列为待验收。
2. Gateway 的 `botHostGrants`、账号权限和 lease 是最终授权来源，但本报告未复演管理台修改策略到 Bridge 控制循环的完整时序。代码和测试证明了重检与 fail-closed，生产时延和跨进程故障恢复仍需部署验收。
3. `bot/v1/coord-*` 的状态存储在 Bot Runtime ledger，`coord/observe` 的观察账本在 Bridge，两者都有 `operationId/requestId` 证据，但没有在本报告中做跨库崩溃注入测试。未知结果必须按原记录查证的规则已在代码和安全文档中明确。
4. App 本地能力的具体 Android 原生权限由 `ControlService` 和平台实现决定，Bot–Bridge–DSH 协议不授予这些权限。本报告只记录接入边界，没有把本地能力误列为 DSH capability。
5. 规范副本还要求全面扫描 CHANGELOG、历史报告并直接修正文档冲突。本委托限定只新增本基线文件，因此未修改其他文档，也没有声称已完成全仓冲突修复。

## 7. 建议的新增能力接入检查点

新增 DSH 能力至少应在本表对应位置补齐以下证据后再开放 capability。

- 在 mobile-protocol 定义 capability、严格 request/response schema、错误码、schemaVersion、分页/帧上限和方法白名单。
- 在 Bridge 实现 handler，明确 `accountId/nodeId/botId/spaceId/threadId/hostId/workspaceId/sessionId` 的绑定，以及 `grantEpoch/policyRevision/bindingRevision/lease` 的复核点。
- 在 Bot Runtime 决定进入 `bot_dsh_read`、独立工具或禁止暴露，给所有副作用工具配置 `requireApproval`，并从 scheduler/unattended 工具装配中排除不适合的能力。
- 在 Gateway 接入账号、Bot、host/space resource、lease 和撤权传播，在 App 接入状态、确认卡片、断线重连和降级提示。
- 增加正常、越权、撤权、重启、断线、重复请求、参数冲突、旧端缺 capability、结果未知和源版本变化测试。
- 更新对应当前维护文档、CHANGELOG 和功能现状表，并运行 `pnpm docs:check` 与 `git diff --check`。
