# Bot 任务进度与 DSH Timeline 规范

[Bridge 2.1.0](../releases.md#bridge-原生市场发行) 精确支持 DSH `0.4.0-rc.1`。本文按该版本的宿主源码、共享协议和适配器说明进度来源、权限与新鲜度。本次 Mac 隔离 Web 实例未挂载 Timeline，工作台和 Bot 均不提供该能力。下文的读取规则适用于已挂载相应服务并完成协商的环境。历史验证保留原版本与范围。

本文讨论的是任务进度查询。继续执行、暂停、解除暂停、取消、重试和修改任务仍属于独立的有副作用操作。

## 1. 审计结论

### 1.0 A2A Timeline 读取安全边界

普通 `/mobile/bot-v1` 连接通过 `bot/v1/dsh-timeline-read` 协商 `session/timeline/locate` 与 `session/timeline/summary`。Bridge 要求普通观察通道可用、宿主具备 `timeline.available`、`timeline.stateOf` 和会话解析能力。握手与请求都校验作用域，绑定租约、四项 Bot 授权代次、Bot、空间、话题、主机授权及 `policyRevision`。Bridge 复核当前独占所有者、有效成员资格、节点和逐机授权，并要求 `workspaceRegistry.resolveBySession(sessionId).id` 与请求的 `workspaceId` 相同。缺少注册表或归属不匹配时拒绝，不能凭同名目录补全。见[握手](../../packages/dsh-mobile-bridge/src/bot-dsh-transport.ts)和[请求校验](../../packages/dsh-mobile-bridge/src/bridge.ts)。

定位只列出当前获授权会话内的树 ID。读取摘要前，Runtime 还须核实完全相同的 `taskId`、`attemptId`、`sourceRef` 和含 `treeId` 的 `binding`。默认使用 [BotLedger](../../packages/bot-runtime/src/ledger.ts) 的 `registerTimelineProjection()` 和 `isTimelineProjectionRegistered()`，也可注入更严格的核验器。未登记时返回 `permission/denied`。这些坐标只标识已登记的会话与树投影。

### 1.1 当前已经可以读取的时间线事实

工作台独占所有者在 `mobile/v3` 单独协商 `session/timeline/get`。宿主缺少读取服务时不协商。已协商但该会话未启用 Timeline 时，工作台读取返回 `enabled: false`，Bot 查询返回 `capability/unavailable`。已启用时，Bridge 从 `timeline.stateOf(agent.session).view` 读取当前投影。活动树必须完整，超出预算则返回 `transport/frame-too-large`。讨论、报告及其他树可按预算缩减并标记 `truncated`。工作台协议投影以下字段。

| 信息 | 当前来源 | 当前状态 |
| --- | --- | --- |
| 树和任务层级 | DSH `TimelineView.trees`、`TimelineTree.tasks` | 可读 |
| `group`、leaf、父子关系 | `task.parent`，宿主用有子任务的节点作为 group | 可读，可由客户端推导 |
| 标题和描述 | `tree.title`、`tree.description`、`task.title`、`task.description` | 可读 |
| 任务状态 | `pending`、`active`、`paused`、`blocked`、`done`、`retired` | 可读 |
| 完成数量和总数量 | leaf 的 `task.done` | 可读。group 的进度和状态应由子任务汇总，不能把 group 自身的 `done` 当作独立工作量 |
| 任务权重 | `task.timeShare` | 可读 |
| 备注和结果 | `task.note`、`task.details`、报告 `summary` | 可读 |
| 讨论 | `annotations`，含 reply 和控制请求状态 | 可读 |
| 最近报告 | `reports`，Bridge 按最近记录优先保留 | 可读，可能因帧预算截断 |
| 当前树 | `activeTreeId` | 可读 |
| 宿主错误 | `SessionTimelineValue.error` | 可读 |

事实依据包括 [timeline 协议类型](../../packages/mobile-protocol/src/timeline.ts)、[Bridge 时间线投影](../../packages/dsh-mobile-bridge/src/collaboration.ts)、[Bridge 请求入口](../../packages/dsh-mobile-bridge/src/bridge.ts)、[App 时间线读取](../../apps/mobile/src/store/platform-business.ts) 和 [App 加权计算](../../apps/mobile/src/ui/codex/TimelineModel.ts)。

### 1.2 当前没有通过 Bridge 暴露的字段

工作台的 `projectTree()` 不投影任务 `remaining`、`mode`、任务历史、树的 `lastTaskUpdate` 或完整报告元数据。工作台按收到的树计算加权进度。Bot 摘要由 Bridge 复现 RC1 `measureAll()` 的计算规则，单独返回整数基点。

因此当前 Bridge 没有可靠的以下能力。

- `treeRevision` 或全局 Timeline 修订号
- 宿主明确提供的 ETA 或剩余时间
- 宿主直接签发的 `weightedProgress` 或进度修订号
- `timeline_pull` 的 `next`、`counts`、`hasMore` 和候选任务
- 时间线事件序号、游标、watch 或 `resetRequired`
- 任务负责人、执行端、代码提交、部署和交付成功证明
- Timeline 自身的 `unknownItems` 计数

`timeline_pull` 属于宿主内部的 Agent 工具。Bridge 的读取路径只取 `stateOf()` 投影，不调用或转发该工具。

Web 界面本地显示的粗略剩余时间不能直接复用于 Bot。宿主没有通过 Bridge 返回 ETA、估算时间戳或估算修订号。

### 1.3 当前两套进度模型不能混算

`session/timeline/get` 表示 DSH 会话内的任务树。`bot/v1/coord-view` 表示 Bot Runtime 协调账本中的目标、投递、执行、待处理项和原请求查证。后者的 `goal.revision`、`lastSeq`、`syncedAt` 和 `freshness` 是 Runtime 账本事实，不能被解释成 DSH Timeline 的树修订或代码完成比例。

`coord/observe` 只查已登记的原请求和会话事件。`get_session_summary` 只提供会话摘要。`bot_dsh_environments` 只提供获授权环境和主机可用性。工具调用完成、消息发送成功、会话关闭和连接断开都不能推导整体任务完成。

## 2. 进度事实来源和优先级

Bot 处理进度问题时，按当前话题、授权范围和目标类型选择单一时间线树或单一协调目标。禁止把多个树、多个空间或多个 Bot 的状态合并成一个百分比。

| 优先级 | 数据源 | 可证明的事实 | 不能证明的事实 |
| --- | --- | --- | --- |
| 1 | 工作台 `session/timeline/get` 或 Bot `session/timeline/summary` | 同一会话内已授权的任务树或指定树摘要，各通道按其返回字段回答 | 代码是否提交、部署是否成功、外部服务是否完成 |
| 2 | DSH Timeline 的 `measureAll()` | 树级状态和加权进度的计算规则 | 规则本身不能证明某个会话的当前进度 |
| 3 | `bot/coord/get`、`bot/coord/events`、`bot/coord/watch` | Runtime 账本中的投递、执行、待处理、失败、取消、未知和事件序号 | DSH Timeline 的任务项完成比例 |
| 4 | `coord/observe` | 已登记原请求、会话和可核实的原始事件 | 未登记请求、整体目标完成和交付成功 |
| 5 | `get_session_summary` | 宿主会话摘要和有限运行信息 | 时间线树的权重进度和整体交付 |
| 6 | `bot_dsh_environments`、`bot_dsh_read` | 获授权主机、工作区、会话和可读摘要 | 任务已经完成或代码已经部署 |
| 7 | 原始 DSH 会话事件 | 回合、工具、消息和宿主事件证据 | 任务树语义，除非事件明确绑定到任务记录 |
| 8 | Bot Runtime ledger | Bot 已登记、已派发、已收到和已查证的状态 | DSH 主机内部真实任务进度 |

如果第一来源不可读，Bot 可以回答“当前无法核实时间线”，再说明仍可读取的较低层证据。不能用低优先级来源覆盖高优先级来源，也不能跨树混合。

### 2.1 权威边界

- Timeline 的 `done` 只表示 DSH 任务树记录的工作单位完成。
- `done` 不表示代码已经提交、测试已经通过、部署已经成功或交付物已经被用户接收。
- Runtime 的 `execution: succeeded` 只表示该协调事项的执行记录成功，不替代 DSH Timeline 的整体完成证据。
- `goal.completedAt` 只有在 Runtime 已记录整体完成证据时才可以表达为“协调目标已确认完成”。
- `failed`、`blocked`、`unknown`、`cancelled` 和等待人工确认分别表达，不能互相转换。
- 会话结束只表示一个 DSH 回合或会话不再运行。它不能替代任务树终态。

## 3. 完成比例和任务计数

### 3.1 显示规则

Bot 优先使用宿主明确提供的进度。如果只拿到任务叶子，按 DSH Timeline 的现有权重规则计算。规则必须复用宿主的 canonical `measureAll()` 语义，不能由 Bot 模型自行发明算法。

对单棵树先排除 `retired`，再递归识别叶子与分组。`done` 叶子进度为 1，其余叶子取 `done[0] / done[1]`。同级权重按 `timeShare / 同级最大 timeShare` 归一化，再求加权平均。分组把子级计算结果按自身权重带入上一级。任何未全部完成的分组或树最多记 `0.9999`。Bot 摘要将树级进度乘 10000 后四舍五入。没有有效根节点时省略 `weightedProgress`。

例如，权重为 3 的分组只有一个有效叶子且已完成，另一同级任务权重为 1 且尚未开始。有效叶子完成 1/2，按工作量计 75%，摘要返回 `7500`。改为等权后返回 `5000`，快照摘要也随之变化。见[递归权重回归](../../packages/dsh-mobile-bridge/test/collaboration.test.mjs)。

任务项完成比例和工作量完成比例必须分开写。

- 任务项完成比例是 `done leaf 数 / 有效 leaf 总数`。它适合回答“完成了几项”。
- Bot 摘要的 `completedUnits` 和 `totalUnits` 分别累计有效叶子的已完成单位数和总单位数，单项完成量以总量为上限。一个任务可含多个单位，不能据此推断完成了几项。
- 工作量完成比例是 Timeline 的加权进度。它适合回答“按估计工作量做到哪一步”。
- 两者不同的时候同时展示名称和口径，例如“2/5 个叶子任务完成，按权重约 41%”。
- `done / total` 只有在分子和分母明确表示同一类任务项时才可以换算成百分比。
- 没有可靠总量时不显示百分比。不要用工具调用数、消息数、报告数或完成的父节点数量代替总量。
- `paused`、`blocked` 和 `retired` 不计为完成。`retired` 从有效任务分母排除，但必须在完整报告中保留其状态和原因。
- `unknown` 不是当前 Timeline 任务状态。读取失败、断线、授权过期、缓存过期或序号断档时，摘要整体进入未知或需要刷新，不把任务标成 done。

### 3.2 父任务和树级状态

父任务必须标明“由子任务汇总”。如果宿主直接提供父任务状态，仍要保留该来源说明。当前 DSH Timeline 的 group 由子任务派生，Bridge 投影没有单独的 group 标记，客户端通过 `parent` 关系识别。

树级状态按有效 leaf 的宿主语义计算。

1. 全部有效 leaf 为 `done` 时为 `done`。
2. 存在 `active` 时为 `active`。
3. 没有 active 但存在 `blocked` 时为 `blocked`。
4. 没有 active 或 blocked 但存在 `paused` 时为 `paused`。
5. 其余为 `pending`。

如果传输层同时存在 `offline`、`stale`、`resetRequired` 或授权未知，文本回答要先表达数据新鲜度，再表达树级状态。例如“上次时间线快照显示 41%，当前连接离线，整体结果待核实”。

## 4. ETA 和预计剩余时间

### 4.1 当前结论

当前 Bridge 没有可信 ETA 字段。Bot 不得根据完成百分比、历史速度或模型直觉生成“还需要 20 分钟”这类具体时间。当前可以展示完成比例、active 任务、阻塞原因、暂停项、剩余可见任务数，并明确说“暂时无法可靠估算剩余时间”。

### 4.2 允许展示 ETA 的条件

未来只有在宿主明确提供以下全部信息时，Bot 才能展示 ETA。

- 宿主返回 ETA 或剩余时间数值
- 该数值带有 `observedAt`、来源修订号或等价新鲜度标记
- 当前树仍处于可估算状态
- 没有 `blocked`、`paused`、`unknown`、离线或等待人工审批的未决条件
- 响应能说明计算方式和估算范围

建议使用 `etaSource` 表示 `host`、`host-rough` 或 `unavailable`。`host-rough` 必须显示“宿主粗略估算”，不能用确定语气。

当前宿主 Web UI 的公式估算只能在未来由宿主显式纳入摘要后使用。若宿主只在 UI 内计算，Bridge 和 Bot 继续视为没有 ETA。

## 5. Bot 交互规则

### 5.1 意图分类

进度查询和执行查询必须先分流。

| 用户问题 | 归类 | 处理 |
| --- | --- | --- |
| 现在进展怎么样了 | 只读进度查询 | 读取当前授权目标的时间线或协调摘要 |
| 做到哪一步了 | 只读进度查询 | 返回 active、已完成和下一步事实 |
| 还剩多少 | 只读进度查询 | 返回可见剩余任务数和未完成状态，不自动执行 |
| 预计多久完成 | 只读进度查询 | 只有可信宿主 ETA 才展示，否则说明无法估算 |
| 为什么没有继续 | 只读诊断查询 | 查询 blocked、paused、pending、offline、unknown 和最近讨论 |
| 哪些任务卡住了 | 只读进度查询 | 列出 blocked 任务和记录中的原因，按最小必要原则裁剪讨论 |
| 能不能继续 | 需要澄清 | 如果只是询问可行性，先返回当前状态。如果要求实际继续，进入独立的 resume 协议并确认目标 |
| 继续做 | 有副作用操作 | 不得凭时间线状态自动重投。先核对原任务、原会话、可恢复性和授权，再走独立确认 |
| 刚才完成了什么 | 只读进度查询 | 读取最近任务变更、报告和原始结果。不能用最近一条聊天消息替代 |

查询 DSH 工作区、会话、时间线和任务摘要使用只读 Bridge 查询。不得为这些查询使用 Computer 工具。暂停、继续、取消、停止、重试、修改和重新派发使用独立方法、精确目标、原请求坐标和相应确认。

结果未知时先查时间线、原会话、Runtime ledger 和运行状态。不能直接重试，也不能创建新会话来掩盖旧结果。

### 5.2 回答层级

Bot 先根据问题和用户要求选择回答详细度。没有必要时不原样倾倒整个树。

#### 简短状态摘要

包含当前状态、完成口径、active 项、阻塞或等待项和下一步。示例结构如下。

```text
当前任务按叶子项完成 2/5，按时间线权重约 41%。正在处理“接口回归”，有 1 项因等待人工确认而暂停。下一步是完成回归并重新核对阻塞项。当前没有可靠 ETA。
```

#### 普通进度回答

包含树标题、任务项完成比例和工作量比例、完成项、剩余项、阻塞原因、最近完成结果，以及 ETA 或无法估算的理由。对 `unknown`、`stale` 和 `offline` 放在开头说明。

#### 完整进度报告

按树和任务层级展示标题、父子关系、状态、`done`、总量、权重、备注、最近结果、讨论摘要、阻塞原因、修订或快照标识和更新时间。负责人或执行端只有在授权数据源明确提供时才展示。

## 6. 权限、新鲜度和续读

### 6.1 权限坐标

工作台读取只允许独占实例所有者，要求 `session.read` 及当前连接协商的读取能力。写入另需 `session.create`、宿主编辑与消息入口及本机环境校验。Bot 只读方法执行[独立的握手与绑定检查](#10-a2a-timeline-读取安全边界)。两条路径均检查主会话可见、非空白、未归档，核实解析所得 Agent 的会话 ID，并在异步读取后和响应前复核授权。工作台协作权限不能转授给 Bot。

Bot 协调读取沿用 `accountId`、`botId`、`nodeId`、device、registration、binding、policyRevision、auth epochs 和 thread。跨话题读取只能使用 `coordTopics` 已授权的范围。跨空间或跨话题切换必须重新核权，不能复用旧摘要。

讨论、报告和阻塞原因按最小必要原则返回。不得把其他账号、其他 Bot、其他空间、其他 host 或未授权树的标题、正文、路径、备注和讨论混入回答。

### 6.2 新鲜度和旧快照

当前 `session/timeline/get` 是一次性快照。App 用内存中的读取 generation 防止较旧的响应覆盖较新的读取，但线协议没有 Timeline revision 或事件游标。当前 `bot/coord` 则有 `revision`、`lastSeq`、`syncedAt`、`freshness` 和 `resetRequired`，这些字段只约束 Runtime 协调账本。

在没有 Timeline revision 的情况下，客户端不能把两个快照按时间顺序强行合并。连接断开、宿主重启、树被删除、响应帧截断、能力撤销或宿主返回错误时，应丢弃旧的 Timeline 摘要并标记需要刷新。旧缓存最多作为“上次观察”，不能作为当前事实。

### 6.3 断线和重启

- Bridge 断线时返回未知或需要刷新，不把上次 active 变成 done。
- 宿主重启后，若没有同一 session 和 Timeline 投影的可验证恢复证据，状态为 unknown。
- 树变化或删除后，旧树 ID 不再可查询，不能用同名树替代。
- Bot Runtime 重启后，Runtime ledger 的 `unknown`、`stale` 和原请求查证入口保留。不得用空账本或旧缓存覆盖新状态。
- `resetRequired` 只有在未来加入事件游标后才可以使用。当前不能自行添加这个字段来表示普通刷新。

## 7. 当前接口的职责边界

| 接口 | 权威范围 | 只表示已登记或收到的内容 | 不应推断 |
| --- | --- | --- | --- |
| DSH `session/timeline/get` | 当前工作台会话的 Timeline 树、任务、讨论和报告 | — | 提交、部署和外部交付 |
| Bot `session/timeline/locate`、`session/timeline/summary` | 可见树 ID、指定树的只读摘要 | Runtime 已登记的投影坐标只用于摘要 | 工作台写权限、宿主任务账本、部署和交付 |
| `coord/observe` | Bridge 观察账本中的原请求和会话事件 | 请求是否已登记 | 整体目标完成 |
| `bot/coord/list` | Runtime 对当前授权范围可见的目标列表 | 目标已进入 ledger | DSH 任务完成百分比 |
| `bot/coord/get` | Runtime 目标的 items、delivery、execution、pending、freshness | Runtime 已记录的投递和执行状态 | 宿主代码状态 |
| `bot/coord/events` | Runtime 目标的有序事件 | ledger 事件序列 | Timeline 树修订 |
| `bot/coord/watch` | Runtime 目标变化通知 | 当前连接收到失效提示 | DSH Timeline 变化 |
| `get_session_summary` | DSH 会话摘要 | 会话摘要已读取 | Timeline 的加权进度 |
| `bot_dsh_environments`、`bot_dsh_read` | 已授权环境、主机和会话摘要 | 环境目录状态 | 任务执行结果 |
| 原始 DSH 会话事件 | 回合、工具和消息证据 | 事件已经记录 | 未绑定的任务项完成 |
| Bot Runtime ledger | Bot 侧登记、发送、查证和恢复状态 | Bot 已经知道的事实 | DSH 宿主内部事实 |

## 8. Bot 只读摘要的当前契约

### 8.1 不扩展 `coord-view`

不建议把 DSH Timeline 树、父子关系、权重和报告塞进现有 `bot/v1/coord-view`。`coord-view` 已经有明确的 Runtime 协调账本语义、事件序号和操作 CAS。扩展后会把“协调目标状态”和“宿主任务树状态”混成一个 revision 空间，导致 `done`、`failed`、`blocked` 和 `unknown` 解释冲突。

也不建议使用 `/mobile/bot-v2`。v2 是受管任务的独立入口，拥有不同的租约、证明上下文、任务绑定和生产开关，不能作为普通 DSH Timeline 的回退通道。

### 8.2 定位与摘要字段

`session/timeline/locate` 按会话绑定返回 `sessionId`、至多 128 个不重复的 `treeIds` 和可空的 `activeTreeId`。只有活动树出现在返回集合中，才会标注该 ID。[Runtime](../../packages/bot-runtime/src/dsh-dispatch.ts) 从原派发记录核对账号、节点、Bot、空间、话题和授权代次，仅登记实际返回的活动树。缺少该 ID 时返回 `timeline/not-found`，不能从空值推断任务已结束。

`session/timeline/summary` 按已登记的会话和树定位，找不到目标树时返回 `timeline/not-found`。响应字段由[共享类型与校验器](../../packages/mobile-protocol/src/bot-dsh-timeline.ts)限定。该能力不提供暂停、继续、取消、编辑、评论或派发。

| 字段 | 来源和限制 |
| --- | --- |
| `schemaVersion`、`taskId`、`attemptId`、`sessionId`、`treeId` | 版本 1，绑定原任务、尝试、会话和树 |
| `title`、`status` | 指定树标题和按有效叶子汇总的状态 |
| `completedUnits`、`totalUnits`、`weightedProgress?` | 叶子工作单位合计与可选的递归加权基点，见[计算规则](#31-显示规则) |
| `activeItems`、`pendingItems`、`pausedItems`、`blockedItems` | 按状态归类的有效叶子 ID 数组 |
| `recentResults` | 按叶子顺序取非空 `note`，缺少时取 `details`，保留最后 32 条。不能推断是最后 32 次事件 |
| `observedAt`、`freshness` | Bridge 标记观察时间，直读成功为 `fresh`。协议另允许 `stale`、`unknown`、`revoked` |
| `snapshotDigest?`、`truncated` | 摘要覆盖会话 ID、活动树 ID 及完整目标树投影，含父级权重。它不提供宿主修订顺序。截断时禁止携带摘要和加权基点 |

如果为了固定 schema 需要保留未来字段，应使用明确的可选字段和 capability 版本，不能把 `null` 当成宿主已经计算过的结果。旧 Bridge 或旧 Runtime 遇到该 capability 缺失时，继续使用现有 `bot_dsh_read`、`coord-view` 或工作台 Timeline，各自保持原有边界，并明确提示“时间线摘要不可用”。

### 8.3 watch 和事件推送

首版建议只读直查，不新增 watch。当前宿主没有通过 Bridge 暴露 Timeline 事件序号，直接增加 watch 会制造“已收到变化但不知道该从哪里续读”的假实时能力。

后续若 DSH projection 提供稳定 revision 和事件序号，再增加 `session/timeline/watch` 或复用宿主现有会话订阅，并规定 revision 变化、序号断档、树删除和授权变化时的刷新流程。App 卡片和 Bot 文本回复都从同一份摘要缓存读取，不能各自计算一套进度。

## 9. 测试验收

以下为回归检查项。适配器与授权夹具、真实宿主、Tailnet、安装包和真机分别验收。

### 9.1 计算和回答

- 单 leaf 的 `done`、非零总量和 `done` 状态
- 多 leaf 的项数比例与加权比例不同
- group 由子任务汇总，父任务直接写入被拒绝或不改变语义
- `pending`、`active`、`paused`、`blocked`、`done`、`retired` 的计数和树级状态
- retired 分支不进入有效分母，但完整报告保留其状态
- 缺少可靠总量时不生成百分比
- `done / total` 只在口径明确时显示
- 最近报告和任务 note 的裁剪不泄露其他树或未授权正文

### 9.2 ETA 和未知

- 没有宿主 ETA 字段时，所有回答都明确无法可靠估算
- 宿主提供带时间戳和修订的粗略 ETA 时，显示 `etaSource` 和估算说明
- blocked、paused、offline、unknown、待审批时禁止显示确定 ETA
- 工具调用完成、消息 accepted、会话关闭和 Runtime ledger settled 均不能单独变成整体 done
- DSH 读取失败、Bridge 断线、宿主重启和旧缓存覆盖时保留 unknown

### 9.3 权限和新鲜度

- account、Bot、space、thread、host、workspace、session 任一不匹配都拒绝
- 跨话题和跨空间读取重新核权
- 撤权发生在宿主读取前、读取中和响应前都拒绝或返回未知
- 旧 snapshot 不能覆盖新 revision。当前没有 Timeline revision 时，旧 snapshot 只能标为上次观察
- 帧预算触发 `truncated` 时保留完整活动树要求，不能用截断树计算权重
- `coord-view` 的 `lastSeq` 和 Timeline 的字段不可交叉计算

### 9.4 查询与执行分流

- “现在进展怎么样”“做到哪一步了”“还剩多少”只读，不触发发送、停止、继续或 Computer
- “继续做”不能自动重投，必须核对原请求、可恢复性和确认
- unknown 结果先查原时间线、原会话和 Runtime ledger，不创建新会话
- 暂停、解除暂停、取消和修改必须走独立方法、精确目标和 operation/confirmation

### 9.5 重启和兼容

- Bridge 重启后没有可验证 Timeline 恢复证据时返回 unknown 或 reset required
- Runtime ledger 重启保留原请求查证入口和 unknown 状态
- 旧 App、旧 Runtime、旧 Bridge 和旧 Gateway 缺 capability 时安全降级，不旁路到 Computer 或 `/mobile/bot-v2`
- App 进度卡片与 Bot 文本使用相同摘要 fixture，验证显示一致
- `pnpm docs:check`、`git diff --check`、受影响模块的 protocol/Bridge/App/Runtime 类型检查和单测全部记录结果

### 9.6 本轮审计验证

以下为 DSH `0.3.0-rc.4` 只读核对时期的原始记录。RC1 的实际可用范围见[现状表](feature-matrix.md)。

本轮在当前工作区运行了以下聚焦回归。时间线、coord-view、Bridge observe 和 App 协作测试共 30/30 通过。Bot Runtime 调度、兼容、服务和计划测试共 34/34 通过。`pnpm docs:check` 检查 70 个 Markdown 文件和 2490 个本地链接，0 个错误。`git diff --check` 通过。

```text
node --test packages/mobile-protocol/test/timeline.test.mjs packages/mobile-protocol/test/p4-coord.test.mjs apps/mobile/test/timeline-tasks.test.mjs apps/mobile/test/TimelineReportLayout.test.mjs apps/mobile/test/platform-business.collaboration.test.mjs packages/dsh-mobile-bridge/test/p4-observe.test.mjs
node --test packages/bot-runtime/test/p3-dispatch.test.mjs packages/bot-runtime/test/p5-compat.test.mjs packages/bot-runtime/test/p5-service.test.mjs packages/bot-runtime/test/p6-plan.test.mjs
pnpm docs:check
git diff --check
```

这些测试没有实现新的统一摘要 capability，也没有覆盖真实宿主重启、Tailnet、安装版、Android 真机或 Timeline 服务端 revision。已有测试覆盖了 App 的晚到读取、协作权限、Bot ledger 的 revision/事件续读、Bridge observe 的重启和未知结果。没有运行完整 `pnpm verify`，因为本次只新增规范文档和变更记录。

## 10. 当前实现索引

- [共享时间线类型](../../packages/mobile-protocol/src/timeline.ts)
- [Bridge 时间线适配器](../../packages/dsh-mobile-bridge/src/collaboration.ts)
- [Bridge 时间线请求入口](../../packages/dsh-mobile-bridge/src/bridge.ts)
- [工作台 App 时间线读取](../../apps/mobile/src/store/platform-business.ts)
- [工作台 App 加权进度](../../apps/mobile/src/ui/codex/TimelineModel.ts)
- [Bot 协调协议](../../packages/mobile-protocol/src/bot-coord.ts)
- [Bot 协调账本](../../packages/bot-runtime/src/coord-ledger.ts)
- [Bot 协调服务](../../packages/bot-runtime/src/coord-service.ts)
- [Bot DSH 只读工具](../../packages/bot-runtime/src/capabilities/dsh-dispatch.ts)
- [当前接入规范](bot-bridge-extension.md)
