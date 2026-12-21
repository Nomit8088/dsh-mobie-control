# Cetus Bot–DSH A2A 闭环设计

> 2026-12-20 · 方案 A，项目内 A2A 人在环闭环。设计基线为当前工作树与 DSH `0.3.0-rc.4` 运行时接口。目标是在不修改 DSH 源码的前提下，让同一个个人 Bot 同时承担日常助手和开发任务协调助手。Timeline 事件游标、原生 ETA 与 `timeline_pull` 不作为本期宿主能力假设。

## 需求功能简述

用户通过一个熟悉的 Bot 处理日常事务，也可以把研发目标交给 Bot。Bot 负责理解目标、确认执行范围、选择已授权的 DSH 主机和会话、持续观察进度、提醒审批或提问，并在完成后汇总可验证证据。DSH 负责代码修改、命令、测试和工作区内的技术执行。用户保留宿主审批、敏感操作确认和最终验收权。

本设计要形成以下闭环。

```text
用户意图 → 稳定任务登记 → 目标确认 → DSH 派发 → Timeline 观察
    → 阻塞或人工介入 → 原坐标查证/恢复 → 交付证据聚合 → 最终结算
```

已确认的产品决定如下。

| 决定 | 设计约束 |
| --- | --- |
| 一个 Bot 同时服务日常和研发 | 日常回合不挂载 DSH 工具，开发意图按本轮授权动态挂载 |
| DSH 仍是工程执行者 | Bot 不执行主机脚本，不替用户回答 DSH 审批和提问 |
| 不修改 DSH 源码 | 通过现有 `dsh-mobile-bridge` Host plugin 读取宿主服务，并扩展项目自己的协议 |
| 进度来自真实宿主事实 | Bridge 复用 `timeline.stateOf(agent.session).view`，Runtime 不用模型总结冒充 Timeline |
| 结果未知必须保守处理 | 原请求、原任务和原会话只读查证，禁止用新请求自动重放写操作 |
| 完成需要证据链 | Timeline done、accepted、回合结束或文件 ready 都不能单独结算整体完成 |

本期范围包含项目内部的 Bot–Bridge–DSH 调度闭环、Timeline 快照、后台观察、人工介入、证据聚合和手机任务中心展示。标准 A2A Agent Card、JSON-RPC、SSE facade 作为后续扩展，不阻塞内部闭环交付。跨厂商 Agent 互操作、自动绕过宿主审批、跨机蜂群调度和修改 DSH 源码不在本期范围。

## 详细设计

### 关键模块的细节设计(表结构说明/数据字典等)

```mermaid
flowchart LR
  U[用户] --> A[Android 私聊与任务中心]
  A <-->|bot/v1| R[Bot Runtime]
  R -->|账号策略、主机授权、短租约| G[Gateway]
  R -->|bot/v1/dsh-dispatch| B[dsh-mobile-bridge]
  B -->|sessionController 与 timeline.stateOf| D[DSH 主会话]
  D --> T[Timeline 快照]
  B -->|summary + digest| R
  R --> O[后台观察器]
  O --> E[证据聚合与终态结算]
  E --> A
  A -->|审批、提问、人工接管| W[DSH 工作台 mobile/v3]
  W --> D
```

| 组件 | 新增或复用职责 | 权威事实 | 明确不承担的职责 |
| --- | --- | --- | --- |
| App | 任务卡、Timeline 摘要、阻塞通知、工作台跳转、用户确认 | 用户输入和确认结果 | 不把本地缓存当成授权或完成证明 |
| Bot Runtime | 任务身份、尝试、观察记录、通知、证据聚合和终态结算 | Bot 侧协调账本与已验证引用 | 不伪造 DSH Timeline，不替代宿主执行 |
| Bridge plugin | Bot 专用 Timeline 只读 RPC，复用宿主 Timeline 投影和 Bot lease | 当前 DSH 会话可读取的 Timeline 快照 | 不开放 Timeline 编辑、任意宿主 RPC 或审批代答 |
| DSH | 代码、命令、测试、原生子代理和宿主工作树 | 宿主会话、Timeline、工具结果和交付事件 | 当前版本不承诺 Timeline revision、事件游标或 ETA |
| Gateway | 账号、Bot、主机、策略、租约、推送准入 | 授权、epoch、policy revision 和交付提醒账本 | 不保存项目正文或替代 DSH 任务状态 |

### 模型设计

以下是逻辑模型。实现时复用现有 `coord`、task journal 和 Gateway 账本，字段名可映射到现有存储，不要求新建跨库外键。

| 实体 | 关键字段 | 约束 |
| --- | --- | --- |
| `CoordGoal` | `goalId`、`accountId`、`botId`、`threadId`、`objective`、`revision`、`status` | 一个用户目标可聚合多个 task。`revision` 只属于 Runtime goal |
| `A2ATaskBinding` | `taskId`、`goalId`、`sourceRef`、`hostId`、`workspaceId`、`sessionId`、`treeId`、`bindingRevision` | `taskId` 不可变。目标和宿主坐标必须在同一授权范围内 |
| `A2AAttempt` | `attemptId`、`taskId`、`requestId`、`commandId`、`leaseId`、`startedAt`、`endedAt`、`status` | 每次派发或恢复独立编号。结果未知时保留原 attempt，不能重用其写请求 |
| `TimelineObservation` | `taskId`、`attemptId`、`snapshotDigest`、`observedAt`、`freshness`、`truncated`、`error` | Digest 是项目侧快照标识，不冒充 DSH 原生 revision |
| `HumanInteraction` | `interactionId`、`taskId`、`attemptId`、`kind`、`expectedRevision`、`expiresAt`、`status` | `kind` 为 `approval`、`question`、`target-selection` 或 `conflict`。回答只作用于原任务版本 |
| `EvidenceRecord` | `evidenceId`、`taskId`、`attemptId`、`kind`、`authority`、`sourceRef`、`payloadDigest`、`observedAt` | `kind` 为 delivery、execution、timeline、approval、artifact 或 finalization。证据不可被迟到事件覆盖 |
| `TaskFinalization` | `taskId`、`finalizationEvidenceRef`、`status`、`finalizedAt` | 只有聚合条件满足才写入 `completed`。终态不可逆 |

字段规则如下。

- 标识使用现有 ID 校验规则，长度为 1～96 个字符，禁止模型构造授权坐标。
- Digest 为小写 SHA-256 十六进制字符串。`targetDigest`、`approvalDigest`、`snapshotDigest` 和 `eventDigest` 分开计算。
- 时间使用 UTC Unix 毫秒。缓存和 lease 不能作为离线授权凭据。
- `freshness` 使用 `fresh`、`stale`、`unknown`、`revoked`，不能用旧快照覆盖新状态。

正常示例是一个 `taskId` 绑定到 Mac mini、工作区、会话和 Timeline 树，收到新的 `snapshotDigest` 后追加 timeline evidence。异常示例是 Bridge 断线或响应截断，观察记录保留原坐标并标记 `unknown`，不把上一次 `active` 改成 `done`。

```mermaid
erDiagram
  COORD_GOAL ||--o{ A2A_TASK : contains
  A2A_TASK ||--o{ A2A_ATTEMPT : runs
  A2A_TASK ||--o{ TIMELINE_OBSERVATION : observes
  A2A_TASK ||--o{ HUMAN_INTERACTION : blocks
  A2A_TASK ||--o{ EVIDENCE_RECORD : proves
  A2A_TASK ||--o| TASK_FINALIZATION : settles
  A2A_ATTEMPT }o--|| DSH_TARGET : binds
```

### 流程图/时序图

```mermaid
sequenceDiagram
  participant U as 用户
  participant A as App
  participant R as Bot Runtime
  participant G as Gateway
  participant B as Bridge plugin
  participant D as DSH

  U->>A: 提交开发目标与约束
  A->>R: 原文、thread、Bot 与空间
  R->>R: 创建 goal/task/sourceRef，筛选授权目标
  R-->>A: 派发预览
  U->>A: 确认目标与动作
  R->>G: 申请短租约
  R->>B: session/create 或原会话 session/send
  B->>D: 进入宿主会话
  B-->>R: accepted 与 session 坐标
  R->>B: session/timeline/summary
  B->>D: 读取 timeline.stateOf
  D-->>B: Timeline 投影
  B-->>R: 摘要、snapshotDigest、observedAt
  R-->>A: 阶段、阻塞或报告更新
  alt 需要审批或提问
    R-->>A: input-required 与工作台入口
    U->>A: 在工作台处理
    A->>B: 原 mobile/v3 交互
    B-->>R: 原任务继续可观察
  else 断线或结果未知
    R->>B: 使用原 task/session/request 查证
    B-->>R: verified、unknown 或 stale
  end
  R->>R: 聚合 Timeline、执行、测试与交付证据
  R-->>A: completed 或明确的 failed/unknown/stale
```

### 升级方案

#### P0：冻结任务身份和协议

在 `packages/mobile-protocol` 增加 `bot/v1/dsh-timeline-read` capability、Timeline summary 类型、证据类型和错误语义。明确 `taskId`、`attemptId`、`sourceRef` 与 DSH 坐标的关系，保留旧 Bot 客户端的 capability 缺失降级。

#### P1：Bridge 暴露 Bot 专用 Timeline 只读能力

在现有 `dsh-mobile-bridge` 插件中复用 `CollaborationService` 的投影逻辑。新增方法只允许读取，不允许 Timeline 编辑、团队修改、文件读取或审批响应。请求使用 Bot DSH lease，并复核账号、Bot、主机、工作区、会话、任务绑定、grant epoch、policy revision 和连接代次。

Bridge 对完整未截断的 canonical Timeline 计算 `snapshotDigest`。响应中的 `observedAt` 是 Bridge 完成读取的时间，不能解释为宿主事件时间。

#### P2：Runtime 绑定和后台观察

首派成功后登记 `A2ATaskBinding` 和 `A2AAttempt`。观察器只对已绑定的会话和树执行只读查询，保存最新 digest 和新鲜度。快照变化只追加观察事件，不改变原始派发证据。阶段变化、阻塞、人工介入和最终交付触发通知，普通变化更新任务卡。

当前宿主没有通过 Bridge 提供稳定 Timeline 事件序号，因此首版使用定时轮询。项目侧的 `derivedRevision` 只用于缓存和防旧响应覆盖，不能宣称是 DSH 原生 revision。

#### P3：人工介入和证据结算

把审批、提问、目标选择、冲突和接管统一映射为 `HumanInteraction`。Bot 只提示和跳转，用户仍通过工作台完成宿主交互。Runtime 依据原 task、attempt、Timeline、命令回执、测试、提交和交付物证据执行 finalization。

#### P4：生产验收和可选标准 A2A facade

在真实 Tailnet、安装版 DSH、Gateway 迁移、Android 真机和真实宿主上验收。标准 A2A facade 后续在 Bot Runtime 外层增加 Agent Card、`SendMessage`、`GetTask`、`ListTasks`、`CancelTask` 和 `SubscribeToTask`，内部 lease、审批和 evidence 作为扩展字段。

### 伪代码参考

```text
registerTask(input):
  verify current account, bot, space and source message
  resolve one authorized host/workspace/session
  create taskId and attemptId
  persist sourceRef + target binding before dispatch
  require user approval for side effects

observeTask(task):
  verify current grant, lease scope and binding revision
  read session/timeline/summary using the original coordinates
  if response is missing, truncated, revoked or disconnected:
    record unknown/stale evidence
    keep the prior task state unchanged
  else:
    calculate snapshotDigest
    append timeline evidence and update freshness

finalizeTask(task):
  require all effective timeline leaves are done
  require command terminal receipt matches task and attempt
  require no pending interaction, blocked item, unknown result or stale evidence
  require required artifacts and verification evidence are ready
  append immutable finalization evidence
  set completed only after the append succeeds
```

### 接口改动

#### 1. 新增 capability

```text
bot/v1/dsh-timeline-read
```

缺少 capability 时，Bot 继续使用现有 `bot_dsh_read` 和工作台入口，并明确提示 Timeline 摘要不可用。不得自动降级为未授权的宿主 RPC。

#### 2. 新增 Bridge Bot RPC

方法：`session/timeline/summary`

请求示例：

```json
{
  "taskId": "task_01J...",
  "hostId": "h_0123456789abcdef0123456789abcdef",
  "workspaceId": "ws_01J...",
  "sessionId": "s_01J...",
  "treeId": "tree_01J..."
}
```

请求身份来自已认证 Bot lease。客户端提交的坐标只用于定位，Bridge 必须用当前绑定和策略重新核对。方法只读，重试使用同一查询身份，不产生 DSH 写副作用。

响应示例：

```json
{
  "taskId": "task_01J...",
  "sessionId": "s_01J...",
  "treeId": "tree_01J...",
  "status": "active",
  "completedUnits": 2,
  "totalUnits": 5,
  "weightedProgress": 0.42,
  "activeItems": ["task_03"],
  "pendingItems": [],
  "pausedItems": [],
  "blockedItems": ["task_04"],
  "recentResults": ["已完成接口适配"],
  "observedAt": 1797744000000,
  "snapshotDigest": "sha256:...",
  "freshness": "fresh",
  "truncated": false
}
```

`weightedProgress` 必须复用项目已核对的宿主测量规则或明确的适配器。响应截断时不得计算加权进度。

#### 3. Runtime 内部观察接口

观察器使用绑定的 `taskId`、`attemptId`、`sessionId` 和 `treeId` 读取摘要。它不作为模型工具直接暴露。通知只传 opaque task 坐标、变化类别和工作台入口，正文与敏感路径仍由授权读取接口提供。

#### 4. 错误语义

| 错误 | 行为 |
| --- | --- |
| `capability/unavailable` | 保留任务和工作台入口，不伪造进度 |
| `permission/denied` | 立即停止观察和通知投递，清理失效缓存 |
| `dsh/target-changed` | 使绑定和待确认卡失效，要求重新选择目标 |
| `dsh/host-offline` | 标记离线或 stale，允许按原坐标稍后查证 |
| `dsh/result-unknown` | 保留原 attempt，禁止自动重发 |
| `timeline/truncated` | 保留上次观察并标记 unknown，不计算整体进度 |
| `timeline/not-found` | 不用同名树替代，转人工核查 |

### 其他

安全边界沿用现有三轨权限模型。Timeline 只读 capability 不扩大 DSH 写权限，Bot lease 不作为用户审批凭据，观察器不代替用户回答宿主问题。撤权、策略修订、host epoch、grant epoch 或 session binding 变化时，观察器立即停止后续读取。

一致性采用保守策略。Timeline 快照和 Runtime coord ledger 保持两个事实域。`coord.revision`、`lastSeq` 和 `freshness` 只表示 Runtime 账本，不能解释为 DSH Timeline revision。没有宿主事件游标时，观察器允许漏掉中间快照，但不能把旧快照当作当前事实。

性能建议首版每个活动任务最多一个观察请求并发，轮询间隔按状态分级，`active` 任务优先，`paused`、`blocked` 和 `unknown` 只等待人工或显式恢复。后台观察不触发模型请求，通知按关键阶段、阻塞、人工介入、异常和最终交付分级。

## 验收check_list

- [ ] 同名会话、重试、跨主机和迟到响应不会串联不同 `taskId` 或 `attemptId`。
- [ ] 缺少 capability、lease 过期、grant epoch 变化或策略撤权时，Timeline 读取失败关闭。
- [ ] Bot 只能读取已绑定会话和树，不能通过 Timeline capability 修改树、回答审批或读取其他会话。
- [ ] 完整 Timeline 快照能返回任务层级、状态、报告、摘要和 `snapshotDigest`。
- [ ] 截断、断线、宿主重启、树删除和授权变化不会把旧快照推断为当前完成。
- [ ] 后台观察器重启后可以按原任务坐标恢复，未知写结果不自动重发。
- [ ] 审批、提问、目标选择和冲突都能生成 `input-required`，并跳转到原工作台入口。
- [ ] `accepted`、回合结束、会话关闭、Timeline done 和 Runtime execution succeeded 均不能单独写入 completed。
- [ ] finalization 只在 Timeline、执行、验证和交付证据满足条件后写入，且终态不可逆。
- [ ] 撤权、离线、结果未知、失败、取消和用户未接收分别展示。
- [ ] 旧 App、旧 Runtime 或旧 Bridge 缺少 capability 时安全降级到现有工作台和协调视图。
- [ ] 真实 Tailnet、安装版 DSH、Android 真机和生产受管写入分别有独立验收记录。

## 影响范围

涉及 `packages/mobile-protocol`、`packages/dsh-mobile-bridge`、`packages/bot-runtime`、`packages/gateway`、`apps/mobile`、`deploy/bot-runtime` 和共享文档。个人 Bot 普通聊天、现有 `/mobile/v3` 工作台、现有 DSH v1 派发和受管任务 v2 保持兼容。

本方案不修改 DSH 源码。Bridge 作为现有 DSH Host plugin 使用可选的 `timeline` 服务，缺失时返回能力不可用。当前运行版本为 DSH `0.3.0-rc.4`，升级 DSH 时必须重新核对该可选服务和 Timeline 投影契约。

权限和许可沿用仓库现有协议、平台签名、Bot lease、固定所有者和逐次确认规则。Gateway 不保存项目正文、源码或第三方密钥。

## 工作项拆分

| 阶段 | 工作项 | 预估 |
| --- | --- | ---: |
| P0 | 冻结 capability、summary、binding、evidence 和错误契约，补协议测试 | 1 天 |
| P1 | Bridge 复用 Timeline 投影并实现 Bot 专用只读 RPC、授权复核和 digest | 1 天 |
| P1 | Bot Runtime 接入 Timeline read、任务绑定和快照落账 | 1 天 |
| P2 | 后台观察器、重启恢复、变化分类和零正文通知 | 1 天 |
| P2 | App 任务卡、阶段、阻塞、freshness 和工作台跳转 | 1 天 |
| P3 | HumanInteraction 绑定、证据记录和 finalization 聚合 | 1 天 |
| P3 | Bridge、Runtime、App、Gateway 回环测试和撤权/未知结果回归 | 1 天 |
| P4 | 真实 Tailnet、安装版 DSH、Android 真机和生产开关验收 | 另行排期 |
| 后续 | 标准 A2A Agent Card 与 JSON-RPC facade | 另行排期 |

## 主要功能场景&自测场景check_list(复杂功能必须)

- [ ] 用户在日常话题中聊天时，模型看不到 DSH 工具和主机摘要，已有后台任务仍按授权观察。
- [ ] 用户明确要求修复项目时，Bot 先核对主机、工作区和会话，再展示确认卡片，确认后只派发一次。
- [ ] 首派返回 accepted 后，观察器读取 Timeline 并在任务卡显示真实树状态和阶段摘要。
- [ ] Timeline 从 active 变成 blocked 时，任务进入阻塞展示并通知用户，不能显示 completed。
- [ ] DSH 产生审批或提问时，Bot 生成 `input-required`，用户跳转工作台处理，Bot 不代答。
- [ ] Bridge 断线或响应截断时，任务保留原坐标并显示 stale/unknown，恢复后重新读取同一树。
- [ ] 写回执丢失时，Runtime 只能查原 request，不能创建第二个会话或重发消息。
- [ ] 任务完成但缺少测试、交付物或人工验收证据时，保持 verifying 或 review-required。
- [ ] 所有有效 leaf 完成且证据齐全时，生成不可变 finalization evidence 并显示 completed。
- [ ] 撤权后停止读取、通知和后续派发，迟到 Timeline 结果不会写回当前任务。
- [ ] 多个 Bot、空间或账号读取同一 host 时，不能看到未授权的任务树、报告、路径或讨论。
- [ ] 旧客户端不支持新 capability 时，仍能使用现有 Bot DSH 派发和工作台入口。

## 接口文档

本设计新增的接口如下，正式实现时同步更新 [共享协议](../shared/protocol.md)、[Bot–Bridge–DSH 接入规范](../shared/bot-bridge-extension.md)、[Timeline 规范](../shared/timeline-progress.md) 和[功能现状表](../shared/feature-matrix.md)。

| 接口 | 调用方 | 类型 | 说明 |
| --- | --- | --- | --- |
| `bot/v1/dsh-timeline-read` | Bot Runtime ↔ Bridge | capability | 只读 Timeline 摘要能力 |
| `session/timeline/summary` | Bot Runtime → Bridge | RPC | 按绑定任务读取当前 Timeline 快照 |
| `bot/coord/timeline` | App/Runtime | 内部读模型 | 返回任务绑定、最新摘要、新鲜度和观察错误，不混合 Timeline 与 Runtime revision |
| `bot/coord/finalize` | Runtime 内部 | CAS 写操作 | 聚合证据并写入不可变 finalization，不能由模型直接调用 |
| `bot/coord/watch` | App/Runtime | 现有能力扩展 | 只通知协调账本发生变化，收到后仍需读取 Timeline summary |

所有写操作使用 `operationId` 和 expected revision。读操作返回的 `snapshotDigest` 只证明观察到的快照内容。发生权限、目标、revision 或能力变化时，客户端刷新权威状态，不自动重放副作用操作。

