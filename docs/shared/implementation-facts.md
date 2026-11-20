# DSH 0.2.1-rc.2 实现事实核实

> 文档状态：带版本的参考证据；引用仅适用于记录中的 DSH 包。保留 A–N 编号便于追溯，原 Cloudflare 调研与阶段计划不是当前部署说明。其中 mobile/v1、LAN/Gateway 中继及旧模拟器联网步骤属于历史版本，不是当前 mobile/v2 的部署或兼容指南。当前架构见[架构](architecture.md)，当前功能见[现状表](feature-matrix.md)。

> 目的：把本方案依赖的 DSH 内部事实固定下来，区分「源码确认 / 已运行验证 / 尚待验证」，
> 作为 `native-mobile-remote-design.md`、`protocol.md`、`feature-matrix.md` 与后续实现的共同依据。
>
> - 核实对象：本机全局安装的 DSH **0.2.1-rc.2**，安装路径
>   `C:\Users\nomit\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh\node_modules\@deepseek-ai\`。
> - 核实方式：读取已安装包的类型声明与编译后 JS（源码未随包发布时以 `.d.ts` + `lib/*.js` 为准）；
>   运行验证仅限 `tools/protocol-probe` 已执行过的范围（见 §F）。
> - 状态标记：**✅源码确认** = 在安装包类型/实现中直接读到；**✅已运行验证** = 本机探针实际跑通；
>   **⏳待验证** = 只有设计推断，必须由 P1 原型或后续探针证明。
>
> 若你实际使用的 DSH 版本不同，以当前源码为准；本文所有结论都带包名与行号，便于版本升级后复核。

---

## A. 会话适配入口：`ctx.sessions` vs `ctx.sessionController`

**结论：Host 插件的会话业务入口必须是 `ctx.sessionController`；`ctx.sessions` 只是内存中的 live SessionStore，
不能用来实现「会话列表 / 搜索 / 发消息 / 跟进 / 历史分页」。**

### A1. `ctx.sessions` 是什么（✅源码确认）

`@deepseek-ai/dsh-session/lib/types/index.d.ts`：

- 模块注释写明：事件溯源 Session 服务，**持久化是另一个插件的事**（`session/event` 订阅、`session/flush` 排空），
  SessionStore 本身不实现持久化（第 1–5、372–377 行）。
- `SessionStore` 公开方法只有：`create`（414）、`prepare`（434）、`enter`（457）、`announce`（467）、
  `flush`（483）、`get`（491）、`list`（496）、`fork`（513）、`registerMessageProjection`（391）。
- `list()` 明确返回「All live sessions, in creation order」（492–496 行），**不含未激活的持久化会话**。
- 不存在 `search` / `prompt` / `cancel` / `follow` / `page` / `projections` 等业务方法。
- `create`/`fork` 是 live Session 对象级原语，不负责 Agent 创建、恢复、标题、模型、队列等完整生命周期。

### A2. `ctx.sessionController` 是什么（✅源码确认）

`@deepseek-ai/dsh-api-session-controller/lib/types/index.d.ts`：

- `SessionController` 是「Host Session business API and Remote namespace owner」，注册为 `ctx.sessionController`（15–19、45–46 行）。
- 方法（行号）：
  - `resolveAgent(sessionId)`（72）
  - `inspect(sessionId, signal?)`（79，冷读，不激活 Agent）
  - `list(_request, signal)`（86，注释：读取全部可见 Session，**不会 resume Agent**，读持久化）
  - `search(request, signal)`（95，持久化内容搜索，不 resume）
  - `create(request)`（101，复用空白 Session 或新建）
  - `selectModel`（107）、`modelCatalog`（117）、`initializeDefaultModel`（112）
  - `rename`（156）、`fork`（164）
  - `prompt(request, signal)`（171，显式 resume 后投递）
  - `attachment`（177）、`updateQueue`（183）
  - `cancel(request)`（189，取消当前回合但保留 pending inbox）
  - `page(request, signal)`（196，冷安全的历史分页）
  - `follow(request, signal)`（204，打开快照 + 连续事件流）
  - `projections(request, signal)`（211）、`control(signal)`（218）
  - 桌面文件相关（`openWorkspacePath` 等，123–149）
- `SessionSummary` 字段（`types.d.ts:160–173`）：`agentAvailable`、`running`、`blank`、`updatedAt`、
  `parentSessionId`、`origin`、`cwd`、`projections`。**列表包含持久化但未激活的会话**（`agentAvailable` 区分是否 live）。

### A3. 会话列表/搜索/重命名/fork/模型的事实（✅源码确认）

- `session/list` 的 wire 请求只有一个保留字段 `_request`（空对象），响应 `{items: SessionSummary[]}`
  （`types.d.ts:266–273`）。
- `session/search` 请求 `{query}`，响应 `{items, hasMore}`（`types.d.ts:274–282`）。
- `session/create` 请求 `{workspaceId?, cwd?, sessionId?, agentPreset?}`，响应 `{sessionId, agentPreset?}`
  （`types.d.ts:283–300`）。
- `session/rename` 请求 `{sessionId, title}`，响应 `{title, seq}`（`types.d.ts:309–318`）。
- `session/fork` 请求 `{sessionId, atSeq?, allowMigration?}`，响应 `{sessionId}`（`types.d.ts:319–330`）。
- 模型：`session/selectModel {sessionId, provider, model, reasoningEffort?}`、`modelCatalog`（`types.d.ts:91–148、301–308`）。

### A4. prompt 的真实语义（✅源码确认）

`SessionPromptRequest`（`types.d.ts:331–343`）：

```ts
{ requestId: SessionRequestId, sessionId: SessionId, mode: 'queue' | 'steer',
  content: readonly PromptContentPart[], clientTimeZone?: string }
```

- `requestId` 是**客户端生成、持久化到被接受的 user message** 的身份（`user-rpc` source 的 `rpcId`，`types.d.ts:386–401`）。
- 实现 `prompt()` 先 `resolveAgent(request.sessionId)`（会 resume/激活），再用 `hasPromptRequest(agent, requestId)`
  查重；命中即直接返回 `{accepted:true}`（`lib/index.js:925–927、1128–1137`）。
- **查重与真正入队之间是异步的**：查重后还要做模型能力检查、附件/内容准入（`admitPromptContent`）等异步工作，
  最后才 `agent.steer/followup`（`lib/index.js:927–951`；`lib/types/commands.js:302–329`）。
  因此：**已入队/已持久化的消息**能按 `requestId` 查重；但两个重叠调用可能都先通过查重、随后各自入队，
  不能仅靠 DSH 保证「同一 requestId 只入队一次」。bridge 必须在自身按 `(sessionId, requestId)` 合并在途调用
  （并校验内容一致），重启后的保证范围见 protocol.md §4.4。
- `mode === 'steer'` → `agent.steer(message)`；否则 `agent.followup(message)`（队列）（`lib/index.js:949–950`）。
- 忙态/附件失败映射到 `session/agent-busy` / `session/attachment-invalid`（`lib/index.js:958–963`）。
- 结论：`mobile/v1` 的 `send` 应映射为 `sessionController.prompt`，`mode` 由客户端选择（默认 queue；
  「打断并引导」= steer），**发送/排队逻辑**复用官方，但 **bridge 必须补在途幂等**。

### A5. `session/cancel`、`session/page`、`session/follow`、`session/control`、`session/projections`（✅源码确认）

- `cancel` 请求 `{sessionId}`，响应 `{accepted:true}`；只取消当前回合，不丢 pending inbox（`types.d.ts:365–372`；
  index.d.ts:184–189）。
- `page` 请求 `{address: {kind:'session', sessionId} | {kind:'subagent',...}, throughSeq, beforeSeq?, maxMessages?,
  turnWindow?}`；`throughSeq` 是「从对应 follow 打开帧拿到的 inclusive log cut」，`beforeSeq` 用于向前翻页
  （`types.d.ts:403–412、466–480`）。`page` 不激活 Agent；`throughSeq=-1` 表示空/从头。
  响应是 `SessionPage {records, hasMore}`（`types.d.ts:533–537`），`records` 为 `{type:'event', event}` 条目，
  与 follow 快照的 `records` 同构；bridge 可裁剪单条 `event.data`，但不应改变 seq/type。
- `follow` 请求 `{address, assistantStream?: true, maxMessages?, turnWindow?}` —— **没有 `lastSeq` 字段**
  （`types.d.ts:481–486`）。返回：
  - 首帧 `{type:'snapshot', header, cursor, records, hasMore, projections, assistantStream?}`；
  - 之后 `{type:'event', event}` 持久事件帧（连续 seq）；
  - 可选 `{type:'assistant-stream', frame}` 进程内临时帧。
  （`types.d.ts:538–550`；实现 `lib/index.js:1510–1630`）
- follow 打开时的 `records` 是「message-aligned」的一页（默认 50 条消息），不是全量历史；`hasMore` 表示还能向前
  用 `page` 翻。`cursor` 是打开时最后一个已提交 seq，后续 event 帧从 `cursor+1` 起严格连续。
- 实现遇到事件 seq 跳号会直接失败（`gateway/internal: session event stream skipped seq ...`，
  `lib/index.js:1611–1613`），**不做自动修补**。
- `session/control` 是 Host 全局 live 控制流，每代先 `{type:'baseline', value:{projections}}`，再
  `{type:'projection', sessionId, key, value, seq}`（`types.d.ts:551–568`）；baseline 只覆盖 live 会话。
- `session/projections {sessionId}` 返回 `{kind:'sequenced', asOfSeq, values}` 或
  `{kind:'migration-required', values}` 或 `null`（`types.d.ts:413–423`）。

**⇒ 由 A5 推出：手机端「按 lastSeq 增量恢复」不是官方现成能力，只能由 Host bridge 自建；首版正确做法是
「重开 follow 拿新 snapshot + page 补旧历史 + assistantStream baseline」。「mobile/v1 的 lastSeq 增量」属于
bridge 新增能力，不能写成官方透传。**

---

## B. 审批与提问的真实机制

### B1. 两层机制必须分开（✅源码确认）

1. **Host Cordis waterfall**：`ctx.waterfall` 按监听器注册顺序串行组合，每个监听器收到 `next()`，
   不调用 `next()` 就否决后续链（`@deepseek-ai/cordis/lib/types/events.d.ts:17–25、67–79`）。
   ⇒ 「另注册一个 mobile answerer」只是**链上的另一个串行监听器**，不是和远端 client 并行抢答。
2. **DSH Gateway 远端分发**：`dsh-api-remotes` 把 `approval/request` / `user-questions/request` 注册成
   forwarded waterfall（`@deepseek-ai/dsh-api-remotes/lib/index.js:21–139`）。一个监听器调用
   `queue.push`，由 Gateway 发给**所有 `interactions=answer` 的 owner 远端 client**；多个 client 各自可答，
   **第一个 `{kind:'result'}` 结算，其余收到 `cancel` 帧**。这才是官方的「广播抢答」。
   （`@deepseek-ai/dsh-api-gateway/lib/index.js:1011–1014、1062–1108、1115–1154`）

因此：**不要把「另注册 mobile answerer」当成「和桌面广播抢答」；要做到对称仲裁，bridge 必须作为
一个 owner 远端 client 参与同一 `$events` 分发（见 D3 的内部 owner 客户端方案）。**

### B2. 审批（✅源码确认）

- 能力缝：`dsh-user-approval`（`lib/types/types.d.ts`）。
- waterfall 签名：`'approval/request'(this: Scoped<Agent>, req, next): Promise<ApprovalOutcome>`（72–82 行）；
  返回值返回即认领，`next()` 交给下一个 listener；无人应答 = fail-closed `unavailable`。
- 结果词表：`'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'`（26 行）；
  `allowed-once` 是唯一授权；`cancelled` 表示请求被撤销（signal abort），`unavailable` 表示没有/异常 answerer。
- 请求字段：`agent`、`toolName`、`callId?`、`reason?`、`displayReason?`、`signal?`（55–71 行）。
- 审计：每个 ask 都写一对 log-only 事件 `approval/asked {id, toolName, callId?, reason?}` 与
  `approval/decided {id, outcome}`（37–51 行）；`ApprovalRequestId` 由服务端生成（11–21 行）。
- `request()` 要求 turn 打开；空闲 ask 在 append 前拒绝（index.d.ts:117–135）。
- session policy：`ask`（默认，走 answerer）/ `never`（直接 rejected）（44–54 行）。

### B3. 远端事件线格式与结果（✅源码确认）

`@deepseek-ai/dsh-api-gateway/lib/types/stream-protocol.d.ts`：

- 下行帧：`ready {clientId, host}`（27–32）、`emit {event,args}`（36–40）、
  `waterfall {event,eventId,agentId,request}`（42–48）、`cancel {eventId}`（50–53）。
- 上行结果（`POST /api/$events/result`，body `payload.args`）：
  `{clientId, eventId, outcome}`，其中 outcome 为
  `{kind:'next'}` / `{kind:'result', value?}` / `{kind:'rejected', error}`（61–81）。
  **`kind:'rejected'` 表示 listener 异常（带 error 字段），不是用户拒批**；用户拒批是
  `{kind:'result', value:'rejected'}`。
- 审批的 `value`：`'allowed-once'` 或 `'rejected'`；提问的 `value`：`{answers:[{id, selected, custom?}]}`
  （`dsh-user-questions/lib/types/types.d.ts:48–61、117–147`）。
- 只有 owner principal 能答（gateway `dispatchRpc`：`peer.principal.kind !== 'owner'` →
  `gateway/interactions-forbidden`，`lib/index.js:961–979`）；非 owner 的 `$events` 只收 emit 通知，
  不能收 waterfall（`openRemoteEvents` 里 `answers = principal.kind === 'owner'`，1004–1013）。

### B4. 仲裁、重投与失效（✅源码确认）

- `pendingRemoteEvents` 是 Gateway 进程内 Map（gateway `lib/index.js:758`）。
- 新 owner `$events` 连接建立时，会收到**当前仍未结算的 live pending** 的瀑布帧重投
  （`lib/index.js:1014`）。普通 emit 通知不重放。
- **重投时 `eventId` 不变，`clientId` 会变**：`pending.id` 是 Gateway 为 pending 分配并保存在 Map 里的
  身份（`startRemoteEvent` 1067–1102），新 client 只是新的投递对象（`deliverRemoteEvent` 1110–1113），
  frame 里的 `eventId` 仍是同一个 `pending.id`；`clientId` 属于当前 `$events` 连接代（`openRemoteEvents`
  1002–1013）。所以 bridge 在同一个桥进程生命周期内可以按 `eventId` 复用 pending 映射，但不能假设
  `clientId` 稳定。
- 多 client 时：
  - 任一 client 返回 `{kind:'result'}` → `settleRemoteEvent` → 所有其他 client 收到 `cancel` 帧
    （1115–1154）。
  - client 返回 `{kind:'next'}` → 只移除此 delivery；仅当**没有其他 delivery** 时才结算为 `next`
    （1124）。
  - client 返回 `{kind:'rejected'}` → `cancelRemoteEvent`，listener 被 reject（1123）；
    对 approval 来说最终表现为 `unavailable`（`ApprovalService.decide` 对 rejected promise 归一为
    `unavailable`，`dsh-user-approval/lib/index.js:172–189`）。
- **`cancel` 帧不带原因/结果**：`finishRemoteEvent` 对「正常结算 / `next` 结算 / 异常取消 / signal abort /
  Agent Context 释放 / Gateway 关闭」都只发 `{type:'cancel', eventId}`（1144–1159）。bridge 不能凭
  `cancel` 判断「桌面已答」「用户已拒绝」或最终 outcome；必须另找 durable 证据（如
  `approval/asked`+`approval/decided`、`userQuestions` 投影、会话事件），否则只能报「已关闭、原因未知」。
- **迟到的 `$events/result` 可能被静默忽略，但 RPC 仍返回成功**：`receiveRemoteEventResult` 在
  pending 不存在或该 client 没有 delivery 时直接 return（1115–1117）；`dispatchRpc` 对
  `$events/result` 无条件返回 `{ok:true}`（961–975）。所以 HTTP 成功 ≠ 已结算。
- client 断开：只移除 delivery，pending 保留在 Map 中（`removeRemoteEventClient`，1130–1134），
  新 client 可重投；直到 request signal abort、Agent Context 释放（1071–1084）或 Gateway 关闭/进程退出
  （`closeRemoteEvents`，1156–1159）才 cancel。**DSH 进程重启 = pending 全部丢失**。
- **审批审计 ID（`ApprovalRequestId`，在 `approval/asked`）与 Gateway 的 `eventId` 是两套随机身份，
  没有映射**；日志里的审计 ID 不能拿来恢复 `$events/result` 的答复句柄。
- bridge 应把「一次 pending 发生」作为身份：`mobile pendingId` 由 bridge 分配并映射到
  `eventId`（桥存活期间稳定；重投复用）；`clientId` 只用于当前投递。**不要用
  `sessionId+agentId+callId` 推导 pending 身份**：`callId` 标识工具调用，不保证一次工具调用只产生一次
  审批请求，内容相同也不代表同一次审批（源码没有「一 callId 一审批」约束）。

### B5. 提问的 open / continued 两条回答路径（✅源码确认）

- `user-questions/request` waterfall 返回 `AskUserQuestionAnswer`（`types.d.ts:136–147`）；
  无 answerer 抛 `NO_PROVIDER`。
- 问题项 `AskUserQuestionItem {id, question, detail?, header?, options?: {label, description?}[], multiSelect?, intent?}`；
  答案项 `AskUserQuestionAnswerItem {id, selected: string[], custom?}`，其中 **`selected` 是选项 label 数组**
  （选项本身没有 id）（`types.d.ts:31–61`）。
- 问题状态：`'open'`（工具调用仍可能同步返回答案）与 `'continued'`（只能在之后的 turn 里以新用户消息回答）
  （`types.d.ts:62–69`；projection 定义 `dsh-user-questions/lib/index.js:168–292`）。
- timed 工具（schema 带 `TIMED_WAIT_PARAMETER`）才进投影：
  - `askTimed` 先创建一个带 deadline 的 `TimedQuestionWait`，然后走 waterfall，`wait:{callId,timed:true}`
    （`lib/index.js:613–651`）；
  - 客户端 claim 由 `userQuestions.attachWait(agent, callId, signal)` 流完成；无人 claim 时到点由 Host
    超时，工具返回 `{pending:true, callId}`，投影把该问题标成 `continued`
    （`lib/index.js:294–379、636–650`；projection `applyUserQuestionEvent` 216–237）。
  - Session resume 修复产生 `TOOL_OUTCOME_UNKNOWN` 时也会标 `continued`（同上 219–227）。
- `continued` 的回答路径是 **`userQuestions.answer(agent, callId, answer)`**：它会 steer 一条
  `user-question-reply` 用户消息，不经过旧 waterfall（`lib/index.js:539–588`）；
  重复回答会抛 `REPLY_QUEUED`；答完后投影在 `user/message` 事件上关闭（255–263）。
- `open` 的问题只能通过当前 waterfall 回答；**不能拿旧 waterfall 回复一个已经 `continued` 的问题**。
- 手机端要展示「后台 / 重开后仍可处理」的 pending，应读 `session/follow` 快照或
  `session/projections` 里的 `userQuestions` 投影（active/settled），而不是只依赖实时 waterfall 帧。

---

## C. 持久事件流 vs 临时 token 流

### C1. 持久事件（✅源码确认）

- 持久化 Session 事件是 `SessionWireEvent`，带连续 `seq`、`time`、`data`，surface 事件带 `surfaceOp`/
  `sourceEventSeqs`（`@deepseek-ai/dsh-api-session-controller/lib/types/types.d.ts:424–465`）。
- follow 的 event 帧 = 单个持久事件；`seq` 严格连续；跳号即失败（见 A5）。
- 断点/翻页靠 `session/page` 的 `throughSeq` + `beforeSeq`，不是 lastSeq 增量协议。

### C2. assistant-stream（✅源码确认）

- 是**进程内临时状态**，不是持久事件：`SessionAssistantStreamBaseline` 含 `revision` 与
  `activeAttempt?`；attempt 含 `attemptId`、`startedAfterSeq`、`turn`、`step`、`nextIndex`、`stream[]`
  （`types.d.ts:487–503`）。
- 帧：`start {attemptId, revision, startedAfterSeq, turn, step}` /
  `chunk {attemptId, revision, index, time, chunk}` / `end {attemptId, revision, index, outcome}`
  （`types.d.ts:504–532`）。
- **`revision` 是按帧递增的流序号，不是「流代次」**：
  - 打开快照给出 baseline `revision=R`；之后**每个** assistant 帧（start/chunk/end）的 `revision`
    都必须是上一帧 `+1`（R+1、R+2…）。官方客户端 transport 在 `revision !== expected` 时直接抛
    `session assistant stream skipped revision`（`dsh-api-session-controller/lib/types/client/transport.js:75–107`）。
  - 服务端累加器同样要求 `frame.revision === revision+1`；`start.revision === 1` 且此前 revision 非 0
    表示新的 attached Agent lifecycle，重置为 1（`lib/types/assistant-stream.js:18–30`）。
  - ⇒ **revision 正常递增不是 rebaseline 条件**；revision 跳号/回退才意味着流不一致，需要重新订阅。
- `index`：chunk 是 attempt 内 **dense 0-based**（0,1,2…）；**`end.index` 是「已发出的 chunk 总数」**
  （即下一个期望 index），不是最后一个 chunk 的 index（`@deepseek-ai/dsh-agent/lib/types/runtime-types.d.ts:106–137`；
  官方折叠要求 `end.index === nextIndex`，`client/sessions/assistant-stream.js:127–134`）。
- `end.outcome`：
  - `{kind:'committed', eventType:'assistant/message'|'assistant/attempt', seq}`：先提交了持久事件，再发 end；
  - `{kind:'abandoned'}`：失败/中断/无持久结算，直接丢弃临时行。
- **持久 settlement 事件不带 `attemptId`**，官方折叠按以下条件关联（`client/sessions/assistant-stream.js:157–166`）：
  - `event.type` 是 `assistant/message` 或 `assistant/attempt`；
  - `assistant/message` 必须 `surfaceOp === 'append'`；
  - `event.seq > attempt.startedAfterSeq`；
  - `event.data.turn === attempt.turn` 且 `event.data.step === attempt.step`。
  客户端按 `end.outcome.seq` + `eventType` 在已暂存的 settlement 中查找（`127–153`）。
- **退休时机**（`client/sessions/assistant-stream.js:83–176`）：
  - `assistant/message` 且非 `interrupted`：成功行**保留到 owning Step 的 `step/end` 事件**，届时才 retire；
  - interrupted/failed 的 `assistant/message`、或 `assistant/attempt` 结算：立即退休；
  - `abandoned`：立即丢弃；
  - start 时已有 active/retained attempt 或 pending settlement、chunk/end 的 index 不符、找不到匹配
    settlement → rebaseline（重新订阅拿快照），而不是继续拼接。
- ⇒ 手机端必须实现同等的「持久事件 + 临时代谢 + 快照基线」状态机；**不能用「按 seq 幂等合并」一句话覆盖**。

### C3. 官方 has no lastSeq（✅源码确认）

- `SessionFollowRequest` 没有 `lastSeq`（A5）；`follow` 的打开帧总是完整 snapshot。
- 因此：手机端首版恢复 = 重开 follow（新 snapshot）+ page 补旧页 + 接收 assistant baseline；
  「lastSeq 增量恢复」如果要做，是 bridge 自建 journal 的新增能力（成本：bridge 持久化 ring buffer /
  事件转发日志，且要处理 bridge 重启），不能标成官方能力。

---

## D. 认证 / 传输 / 内部 owner 客户端

### D1. 官方两种 cookie（✅源码确认）

`@deepseek-ai/dsh-client-connection/lib/index.js`：

- v1（`GET /?token=`）：303 + Set-Cookie；30 天、authority 绑定、签名密钥持久化（跨 `dsh web` 重启仍有效）；
  共享 `browserPeer`（owner，默认 `interactions='answer'`，Peer 构造默认值 671 行；browserPeer 714 行）。
  多 WS 不互斥（browserPeer 不在 `peers` map，`admitConnection` 走 no-op release，756–775 行）。
- v2（`GET /connect?token=...&interactions=answer`）：发布一个独立 owner Peer；cookie 绑定该 Peer；
  **与单条 socket 生命周期绑定**：`admitConnection` 首次挂接置 `ownsSocket`，socket 关闭的 release 会
  `peers.delete + peer.dispose()`（756–775 行）；同一 Peer 第二个 socket 409。
- 认证围栏：loopback / 监听器自己的 bind IP / 配置的 `trustedHosts`（`lib/types/index.d.ts:33–42`）；
  `Host`/`Origin` 检查；`Sec-Fetch-Site: cross-site` 拒绝；原生客户端可不发 `Origin`。

### D2. 监听地址（✅源码确认）

- `dsh-host-webserver` 的 `host` 只接受**具体网卡 IP**；通配地址（0.0.0.0、:: 及其映射形式）在加载时拒绝；
  **明确允许非 loopback 的具体 LAN IP**，并「serves the network」（`lib/types/index.d.ts:59–100`）。
- ⇒ 旧文档写「必须 loopback」是错的；但把官方 Web API 直接绑到 LAN（HTTP、owner 全权限、无设备吊销）
  不是产品方案。P1 的手机 LAN 接入应使用 bridge 自己的监听器 + 自己的设备凭据（见主文档 §4.6）。

### D3. Host 插件如何复用官方「广播抢答」（✅源码确认 + ✅已运行验证）

可用的公开能力：

- `ctx.webServer.getOrigin()` 返回本机监听 root URL（`dsh-host-webserver/lib/types/index.d.ts:161–167`）。
- `ctx.connection.authenticatedUrl(baseUrl)` 返回带本进程 launch token 的 URL
  （`dsh-client-connection/lib/types/rpc.d.ts:218–223`；实现 `lib/index.js:440–444`）。
- `/connect?token=...&interactions=answer` 可换取独立 owner API operator cookie（D1）。
- `/api/remote.mux` + `$events` + `$events/result` 的线格式（B3、A5）。
- `ctx.connection.createPeer({principal, interactions})` 可创建 in-process owner Peer
  （`rpc.d.ts:192–200`），但 `$events/result` 的接收端只挂在 Connection RPC 拦截器上，in-process 没有
  公开的答复入口；因此 **推荐的可行路径是 bridge 在插件内起一个 loopback 官方客户端**
  （`/connect` 换 v2 cookie → WS `/api/remote.mux` → `$events`；答复走 HTTP `$events/result`），
  这样它就是和桌面浏览器同级的 owner 事件 client，天然复用 Gateway 的 first-result-wins/cancel 仲裁。
- 该方案的关键前提：插件进程内可以发起 loopback HTTP/WS（Node `fetch`/`ws` 均可用），且 `/connect` 的
  v2 cookie 在 bridge 自己的单条 WS 生命周期内有效；**必须用 P1 原型验证**，包括：
  bridge 断线重连（新 clientId、pending 重投）、桌面先答/手机先答两个方向、DSH 重启后旧句柄失效。
- 备选（不推荐）：bridge 注册自己的 Cordis waterfall listener。它能工作但不对称：监听器串行，
  若在 `api-remotes` 之后注册，只有远端链全部 `next()` 后才会轮到它；若提前注册并调用 `next()` 并行竞速，
  「手机先答」后无法通过公开 API 取消桌面 pending，会留下悬挂卡片。仅作为原型对照。

---

## E. Cloudflare 侧状态语义（外部平台事实，非 DSH 源码）

> 这部分来自 Cloudflare 官方文档的通用语义，实施时以部署时的文档为准。

- **KV 最终一致**：写入对其它位置可见可能延迟（官方标注可达 ~60s 级别的缓存传播）；不支持原子
  read-modify-write / compare-and-delete；并发读改写计数不可靠。
  ⇒ **一次性配对码核销、WS 短票据核销、鉴权版本、限流计数不能放 KV。**
- **Durable Object**：同一对象单线程串行处理，对象内状态可原子读改写；适合配对/票据/鉴权版本/存在性等
  强一致安全状态。WebSocket Hibernation 用 `state.acceptWebSocket(...)`、`webSocketMessage/webSocketClose`
  与 `serializeAttachment` 恢复连接身份；hibernation 后内存变量丢失，身份/路由必须从 attachment 或
  storage 恢复。
- **D1**：SQLite 关系库，适合 device/worker/binding/pushRegId/审计等持久记录；事务能力有限，
  不适合做「一次性核销」的并发锁；与 DO 的分工必须是「D1 = 持久事实，DO = 瞬时安全状态 + socket」，
  不能两处各自决定权限。
- **Cron Triggers**：清理过期配对/离线 presence。
- **Workers Secrets**：小米 AppSecret、admin/enroll token。

---

## F. P0 探针实际验证范围（已运行验证）

`tools/protocol-probe/probe.mjs` 于 2026-10-18 对本机临时 `dsh --profile web --port 3999 --no-open`
（DSH 0.2.1-rc.2）实际跑通：

| # | 已验证 | 结果 |
|---|---|---|
| 1 | `GET /?token=` → 303 + Set-Cookie（不跟随重定向） | ✅ |
| 2 | `POST /api/session/list`，信封/`args` 精确 | ✅ 返回 44 条会话 |
| 3 | WS `/api/remote.mux`，`$events` 首帧 `ready {clientId, host}` | ✅ |
| 4 | `session/follow {request:{address:{kind:'session',sessionId}, assistantStream:true}}` 首帧 snapshot | ✅ `cursor=2086, records=735, hasMore=true, projections=2` |
| 5 | `session/control` 首帧 `baseline` | ✅ `{sessions:0}`（空闲实例） |

**尚未验证（不能标成通过）**：

- Android/Hermes 上的网络与 JSON 行为、Native 模块；
- 运行中回合的 `assistant-stream` 增量（需要触发一次 prompt）；
- `session/prompt` / `cancel` / 审批 waterfall / `$events/result` / 提问回答；
- 断线重连与 assistant rebaseline；多端（桌面+手机）竞争作答；
- ~~Host 插件内 loopback owner 客户端方案（D3）~~ ✅ 已在 P1 原型（bridge-probe、tools/owner-client-lab）真实进程验证；
- Gateway（Cloudflare）任何部分。

---

## G. 评审结论核实（逐条）

| 评审点 | 是否属实 | 核实说明 |
|---|---|---|
| 一、`ctx.sessions` 不是业务入口 | **属实** | A1：SessionStore 只有 live 会话原语；业务入口是 `ctx.sessionController`（A2）。评审列的方法基本齐全；补充：`ctx.sessions` 仍有 `create`/`fork`（live 对象级），只是不能承担 Agent/持久化生命周期。 |
| 二、审批/提问机制不能混为一谈 | **属实** | B1–B5 全部核实：waterfall 串行 vs Gateway 广播；first-result-wins；`kind:'rejected'`=listener 异常；审批 value 词表；pending 重投；审计 ID ≠ eventId；open/continued 两条回答路径。 |
| 三、持久事件与临时 token 流分离 | **属实** | C1–C3：seq 连续且 gap 直接失败；assistant 是 attemptId/revision/index + baseline；follow 无 lastSeq；lastSeq 增量若做属 bridge 新增能力。 |
| 四、KV 不能放权威安全状态 | **属实** | E：KV 最终一致、无原子核销；应放 DO（配对码/票据/鉴权版本/计数），D1 持久事实。 |
| 五、设备吊销闭环缺失 | **属实（设计缺口）** | 旧文档只写「删 binding + 拒发 token + worker 即时拒绝」，没有授权版本、存量 WS 关闭、吊销通知/确认、重连先同步、可验证条件。主文档 §4.7 已补齐。 |
| 六、LAN 直连与 loopback 矛盾 | **属实** | 旧文档 §4.3 又写「只监听 loopback」；而 `host-webserver` 实际允许具体 LAN IP（D2）。P1 改为 bridge 自有监听器 + 设备凭据（主文档 §4.6），官方接口仅用于 bridge 内部 loopback owner client。 |
| 七、E2EE 信任前提不成立 | **属实** | 旧文档 §4.7 的「配对交换公钥 + Gateway 只见密文」缺少身份认证，Gateway 可替换公钥。主文档明确 v1 Gateway 为可信中继、可读内容；E2EE 的 Worker 身份固定/握手/口令认证留到 P4。 |
| 八、P0 结论超出证据 | **属实** | F：只验证了 Node 客户端 cookie/RPC/ready/空闲 snapshot；报告已改写为「源码确认/已运行验证/尚待验证」三分。 |

**评审中需要修正的表述（以本机源码为准）**：

- 「`ctx.sessions` 没有所列的全部业务方法」正确；但 `ctx.sessions` 确实有 `create`/`fork`（只是 live 对象级），
  文档应写成「有 live 原语，不承担业务生命周期」，避免被认为连 create 都没有。
- 「Gateway 会向新 owner 事件连接重投仍未结算的 live pending」正确；补充「仅限 pending waterfall，
  普通 emit 不重放」。
- 「旧连接立即失效」不能只靠短 JWT；需要 DO/授权版本 + 主动关闭 + 重连先同步（主文档 §4.7）。
- 评审说旧文档「要求监听 loopback」——旧文档确实这么写，但同时写了 `--host` 可绑 LAN IP，属于新旧表述
  自相矛盾；修订后统一为「官方 listener 可绑 LAN，但 P1 不用它承手机流量，用 bridge 自有 listener」。

---

## H. 本次修订采纳的关键决策

1. **会话适配**：`mobile/v1` 全部落到 `ctx.sessionController`；`send`=`prompt(mode)`，`stop`=`cancel`，
   `history`=`page`，`follow`=`follow`；列表用 `list`（含冷会话）。
2. **事件模型**：持久事件（seq）+ 临时 assistant 流 + 快照 baseline 三者分开；assistant `revision` 是
   **按帧 +1 的序号**（跳号才是错误），`end.index` 是 chunk 总数，`frame.type` 是官方字段名；持久 settlement
   不带 `attemptId`，用 `surfaceOp/startedAfterSeq/turn/step` 关联，成功行保留到 `step/end`。
   首版恢复用 snapshot-first + page + assistant baseline，不承诺 lastSeq 增量。
3. **审批/提问接入**：bridge 不注册第二套 answerer；在插件内起 **loopback 官方 owner 事件客户端**
   （`/connect` v2 + `$events` + `$events/result`），复用 DSH Gateway 的 first-result-wins/cancel 仲裁；
   提问的 `continued` 状态走 `ctx.userQuestions.answer`（bridge 直接调用 Host 服务），`open` 状态走 waterfall。
   pending 按「每次发生」分配 ID；`cancel` 无原因，`$events/result` ok ≠ settled，`answer()` true = 入队；
   必须有 durable 证据才报 `settled`，否则 `closed-unconfirmed`。✅ P1 已在真实 DSH 插件进程验证（bridge-probe R3/R4/q1-*；tools/owner-client-lab 独立复验）。
4. **LAN 接入（P1）**：bridge 自己监听 LAN 接口（TLS，自签证书 + QR 指纹固定），设备用配对换来的
   设备凭据（配对码一次性、可吊销），不把官方 owner cookie 给手机；官方接口只在进程内 loopback 使用。
5. **Gateway 状态权威（P3）**：安全事实在**所属 DO 的存储事务内单点提交**（授权版本 + 吊销 + 传播 outbox）；
   D1 是单调幂等投影（管理/审计/恢复），旧镜像不得回退版本；KV 只允许缓存允许短暂旧值的数据。
   被 Gateway 管理的 binding 的 LAN 连接使用**授权租约**（到期关闭），不承诺离线 LAN 无限期可用。
6. **吊销闭环**：授权版本（binding auth_epoch + device auth_epoch）为权威；吊销 = 提交版本 + 关闭存量 WS +
   拒新连接 + 通知 bridge；bridge uplink 重连先同步授权再接受操作；单 binding 与整机吊销分开；
   分区时 LAN 受租约约束（或 `offline-lan` 显式降级、不承诺时限）。
7. **E2EE**：v1 不声称 E2EE；Gateway 是可信中继、可读内容；P4 才做 Worker 身份固定 + 认证握手 + 密钥确认。
8. **阶段重排**：P0 收窄为协议事实验证；P1 = Host 适配原型（含断线恢复、审批/提问竞争、设备鉴权），
   先在 Node 测试客户端上闭环；P2 = Android App LAN MVP；P3 = Cloudflare Gateway + 多电脑 + 小米推送；
   P4 = 增强/E2EE/托盘/上架。
9. **assistant 帧规则（第二轮修正）**：`frame.type`（start/chunk/end）；`revision` 每帧 +1（正常递增不是
   rebaseline 条件）；`end.index` = chunk 总数；settlement 关联与退休规则见 C2。
10. **prompt 在途幂等**：DSH 查重与异步入队之间有窗口；bridge 必须按 `(sessionId,requestId)` 合并在途调用并
    校验内容一致；跨 bridge 崩溃不承诺严格 exactly-once。
11. **配对状态机**：`available → claiming(claimId,devicePubKey) → claimed(certificate)`；核销与发证不能拆成
    无中间态的两步；同设备重试接续原 claim。
12. **展示契约**：v1 传原始 durable 事件（结构字段不裁剪，仅长叶子截断），手机 reducer 负责消息 DTO；
    P2 前必须用 compaction/replace/工具结果/超长内容用例对拍。
13. **Cloudflare 单点提交**：DO 事务是安全事实唯一提交点；D1 异步单调投影；LAN 授权租约用于限制分区窗口。
14. **TLS 分支**：LAN 固定主机 SPKI；relay 校 Gateway 的 CA/主机名 + 主机 `hostPubKey` proof，不拿主机
    LAN 证书 `tlsFp` 去校 Gateway。

---

## I. 第二轮复核结论核实（2026-10-18）

> 复核对象：对 `protocol.md`（第一版）的六类问题。结论：**全部属实**；其中第 1、2 类是本机源码可直接
> 证伪的静态规则错误，第 3、4 类是实现契约缺口，第 5、6 类是 P3 设计矛盾/边界错误。

| # | 复核点 | 是否属实 | 源码/事实依据与修正 |
|---|---|---|---|
| 1 | assistant `revision` 规则写反；`end.index`/`frame.type`/settlement 关联错误 | **属实** | 官方客户端 transport 要求每帧 `revision = 上一帧 + 1`，跳号抛 `skipped revision`（`dsh-api-session-controller/lib/types/client/transport.js:75–107`）；服务端累加器同样检查（`lib/types/assistant-stream.js:18–30`）。`end.index` 是 chunk 总数（`@deepseek-ai/dsh-agent/lib/types/runtime-types.d.ts:106–137`；折叠 `client/sessions/assistant-stream.js:127–134`）。持久 settlement 不带 attemptId，用 `surfaceOp/startedAfterSeq/turn/step` 关联（157–166）；成功行保留到 `step/end`（`publish` 167–176）。已修正 protocol §6.3/§6.4、facts §C2、design §4.2/§4.9。 |
| 2 | pending 身份/结算：callId 不唯一、eventId 稳定而 clientId 变、`cancel` 无原因、迟到 result 仍回 ok、continued 只入队 | **属实** | pending Map 的身份是 `pending.id`，重投 frame 的 `eventId` 不变、`clientId` 随新 `$events` 连接代变化（gateway `lib/index.js:1002–1013、1067–1113`）；`finishRemoteEvent` 对所有结算/取消都只发 `{type:'cancel', eventId}`（1144–1159）；`receiveRemoteEventResult` 对不存在/无 delivery 的迟到结果直接 return，`dispatchRpc` 仍回 ok（1115–1124、961–975）；`userQuestions.answer()` 只入队（`dsh-user-questions/lib/index.js:539–588`）。已修正 protocol §7.1/§7.3/§7.4/§7.5、design §4.3.2/§4.9。 |
| 3 | prompt 幂等过强；配对缺少 claiming 中间态 | **属实（设计缺口）** | prompt 先查重、再做异步内容准入、最后入队（`dsh-api-session-controller/lib/index.js:925–951`），两个重叠调用可能都通过查重；需 bridge 在途合并。配对状态机为设计补充（不涉及 DSH 源码）。已修正 protocol §4.4/§3.2.3、security §5.3。 |
| 4 | 原始事件裁剪与展示契约缺失 | **属实（设计缺口）** | snapshot/history 返回原始 `SessionPage.records`（`types.d.ts:533–537`），官方 surface 事件依赖 `surfaceOp/sourceEventSeqs` 做 append/replace；直接裁剪会破坏还原。已明确 v1 = 原始事件 + 手机 reducer（protocol §6.2.1、design §4.3.1）。 |
| 5 | Cloudflare「D1+DO 原子更新」自相矛盾；分区时 LAN 不受吊销影响 | **属实（设计矛盾）** | 旧设计同时写「D1+DO 原子」与「DO 提交、D1 异步镜像」，二者不能同时成立；LAN 与 Gateway 分区时本地无新吊销版本。已改为 DO 单事务唯一提交点 + D1 单调幂等投影 + LAN 授权租约/`offline-lan` 显式降级（design §4.7/§4.8、security §6–§7、protocol §8.4/§8.5）。 |
| 6 | P3 relay TLS 指纹校验会误拒 | **属实** | 旧 protocol §3.3.1 无条件要求 TLS SPKI == 主机绑定 `tlsFp`，但 relay 的手机 TLS 对端是 Gateway。已改为按 transport 分支：LAN 校主机 SPKI；relay 校 Gateway CA/主机名 + 主机 `hostPubKey` proof（protocol §3.3.1、security §4.2）。 |

---

## J. P1 原型新增核实（2026-10-18，Host bridge + bridge-probe）

> 本轮在**真实 `dsh --profile web` 进程**上验证了 Host 插件与内部 owner 客户端，不再只是源码推断。
> 证据：bridge-probe 的真实运行输出（见 [docs/archive/reports/p1-bridge-report.md](../archive/reports/p1-bridge-report.md)）。

| # | 事实 | 状态 | 依据 / 证据 |
|---|---|---|---|
| J1 | Host 插件可直接加载 TypeScript 源文件：Node 24 默认类型剥离，Cordis 通过 profile patch 的绝对路径 entry 加载 `.ts`；只支持可擦除语法（参数属性/enum 会失败） | ✅已运行验证 | 真实 dsh web + `--patch` insert 加载 `packages/dsh-mobile-bridge/src/index.ts`；参数属性首发失败（ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX），改为显式字段赋值后成功 |
| J2 | 插件内 loopback owner 客户端可行：`ctx.webServer.getOrigin()` + `ctx.connection.authenticatedUrl()` → `GET /connect?token=…&interactions=answer`（302 + v2 cookie）→ WS `/api/remote.mux` → `$events` ready；答复走 `POST /api/$events/result` | ✅已运行验证 | bridge-probe 在插件进程内跑通审批/提问下发与答复（R3/R4）；独立 lab 也验证了同一路径（tools/owner-client-lab） |
| J3 | `Agent.id === SessionId`（waterfall 帧的 `agentId` 即会话 id） | ✅源码确认 + ✅运行验证 | `dsh-agent/lib/types/types.d.ts`（`Agent.id: SessionId`）；bridge 把 waterfall `agentId` 直接作为 `sessionId`，pending/list 与 session/subscribe 对得上 |
| J4 | `SessionSummary` 没有 `title` 字段；标题在投影 `projections.values.title`（string \| null） | ✅源码确认 | `dsh-api-session-controller/lib/types/types.d.ts:160–173`；`dsh-session-title/lib/types/types.d.ts:67–81` |
| J5 | 审批请求的 `displayReason` 是对象（en/zh 等），不是 string；提问的 callId 在 `request.wait.callId`，不在 `request.callId` | ✅源码确认 | `dsh-user-approval` 的 `displayReason` 本地化对象；`AskUserQuestionRequestEvent.wait.callId`（`dsh-user-questions/lib/types/types.d.ts:117–135`） |
| J6 | `session/follow` 会激活（promote）冷会话；`snapshot.projections` 是 `{asOfSeq, values}` 而不是空对象 | ✅源码确认 | `SessionFollowFrame`（`types.d.ts:539–550`）；follow 调用 `promote` 后打开 Agent；本轮 bridge 订阅冷会话时观察到 Agent 被激活 |
| J7 | 内部 owner 客户端重连必须重新 `/connect`：旧 v2 cookie 的新 WS upgrade 返回 401；重新换 cookie 得到新 `clientId`，同一 pending 的 `eventId` 重投不变 | ✅已运行验证 | tools/owner-client-lab 的重连用例；bridge owner-client 每次重连都重新 exchange cookie |
| J8 | 会话持久事件流包含 `approval/asked` 与 `approval/decided` 审计对，可用于把 `submitted` 升级为 `settled`（审批结果值就是 `allowed-once`/`rejected` 等） | ✅已运行验证 | lab 与 bridge-probe R3/R4：订阅流中 asked=1、decided=1；bridge pending 据此发 `interaction/closed{reason:"settled",outcome:{value}}` |
| J9 | `cancel` 帧仍无 outcome；收到 `cancel` 后若在短窗口内等到 durable `approval/decided`，可以升级为 settled；否则按 `closed-unconfirmed` 关闭 | ✅已运行验证 | bridge-probe R4 桌面先答：mobile 收到 settled + durable outcome；无证据路径由 pending 的 3s 宽限实现 |
| J10 | DSH 返回的审批 `displayReason` 本地化对象无法直接进 v1 string 字段；bridge 在 P1 省略该字段（不裁剪成 `[object Object]`） | ✅已运行验证 | bridge-probe R3/R4 的 approval/request 帧只带 toolName/callId/reason |
| J11 | timed `ask_user_question` 工具由 `tool-ask-user` 的 `mode:"timed"` 选择；参数名是 `timeout`（秒，1..2147483 或 -1），只有 timed schema 会让 `userQuestions` 投影跟踪该提问；legacy 工具提问不进投影 | ✅源码确认 + ✅已运行验证 | `dsh-tool-ask-user/lib/index.js`（TIMED_WAIT_PARAMETER="timeout"）、`dsh-user-questions/lib/index.js:185–266`；bridge-probe 用临时 preset 覆盖 `mode:timed` 后真实触发 timed 提问 |
| J12 | 提问结算的 durable 证据：`tool/result.message`（toolCallId + content JSON 的 answers/pending）、`user/message` 的 `source.kind="user-question-reply"`、`userQuestions` 投影的 active/settled | ✅源码确认 + ✅已运行验证 | `dsh-session` tool/result 事件类型、`dsh-user-questions` 投影折叠；bridge-probe q1-open（answers→settled）与 q1-continued（pending→continued→reply→settled） |
| J13 | 逐请求吊销检查可行：连接认证时的 authEpoch 与 store 当前 binding/device 状态可在每次 req 前复核；吊销后即使 socket 未断，下一 req 被拒 | ✅已运行验证 | bridge-probe r6（admin revoke `closeConnections:false` 后仍拒绝 → 4001）；单元测试覆盖 revoked/epoch/device |
| J14 | 配对并发：串行化 claim + 事务内预留 bindingId 后，8 路同设备同码并发只产生 1 条 binding 且返回同一证书；双设备并发只有 1 个赢家 | ✅已运行验证 | `packages/dsh-mobile-bridge/test/pairing.test.mjs`（4 用例，含 20 轮双设备 race）；bridge-probe pair-race；reviewer 压测脚本 100×2/100×8 failures=0 |

---

## K. P2 App 平台事实核实（2026-10-18，Android/Hermes/Expo）

> 核实对象：Expo SDK 58（expo 58.0.14 / react-native 0.88.0 / React 19.3.0）、本机 Android SDK 37 + JDK 17、
> 官方 Hermes CLI（0.12.0/HBC96）。完整证据、源码行号与 24 个来源 URL 见 [docs/archive/reports/p2-spikes.md](../archive/reports/p2-spikes.md)；
> 可复现脚本见 [tools/mobile-spikes](../../tools/mobile-spikes/README.md)（pin-lab/static/hermes 三报告本轮重跑 PASS 9/9、18/18、9/9）。

| # | 事实 | 状态 | 依据 / 证据 |
|---|---|---|---|
| K1 | RN 0.88 的 JS `WebSocket` 只接受 `{headers, devToolsId}`，Android 实现用进程级 `OkHttpClientProvider.getOkHttpClient()`；`fetch` 同 provider。JS 无法为单个连接设置自定义 trust store（只有 `@JvmStatic` 原生钩子），因此「RN 内置 fetch/WebSocket + SPKI pin」不可行 | ✅源码确认 | react-native 0.88 源码（`Libraries/WebSocket/WebSocket.js`、`ReactAndroid/.../OkHttpClientProvider.kt`）；P2 选定自研 Kotlin Expo Module（独立 OkHttp client + 自定义 `X509TrustManager` 校 leaf SPKI），已在 Android 模拟器上设备实测（pinned HTTPS claim + pinned WSS + hello_ok，见 p2-report §5.3） |
| K2 | Hermes 无 WebCrypto：`crypto` 全局不存在、`getRandomValues`/`subtle` 不可用；`@noble/ed25519` v3 同步 API + `@noble/hashes` SHA-512 在 **官方 Hermes CLI** 中可运行，RFC 8032 向量与 §3.3.4 签名上下文逐字节与 Node/OpenSSL 一致 | ✅已运行验证（Hermes CLI）+ ✅模拟器设备运行时（APK 内 Hermes v1 实际跑 selftest/reducer） | tools/mobile-spikes/out/hermes-ed25519-report.json；同一 bundle 被 RN 0.88 `hermesc` 编译通过 |
| K3 | **Android Keystore 不支持 Ed25519**（任何 API level，含 33/34/35/36 与 AOSP main）：AOSP `KeyProperties.KeyAlgorithmEnum` 无 ED25519、`KeyFactorySpi` 仅 RSA/EC、Conscrypt 未注册 Ed25519。因此「硬件 Keystore 内 Ed25519 签名」不可实现；P2 方案 = 原生模块生成软件 Ed25519 seed + Keystore AES-256-GCM 包装存储 + BouncyCastle 1.78.1 原生签名（seed 不出原生存储，JS 只发签名上下文/收签名；非硬件级，不得宣称硬件密钥） | ✅源码确认 + ✅已运行验证（BC RFC 8032/上下文向量 + JDK17 独立编译 + 模拟器端到端 ensureIdentity/signText/verifyText） | AOSP 源码引用见 docs/archive/reports/p2-spikes.md §2.4；apps/mobile/modules/dsh-mobile-native/README.md；JCA best-effort 探测失败即降级 |
| K4 | `expo-secure-store` (58.0.2) Android = AES-256-GCM(Keystore key) 加密 SharedPreferences；单值建议 ≤2KB；应用卸载即删除；Android 自动备份需显式 `configureAndroidBackup:true`（P2 已在 app.json 启用，避免「证书能恢复、私钥不能」错位） | ✅源码确认 + ✅模拟器存储/读取路径实测（卸载重装 ⏳） | expo-secure-store 58.0.2 Android 源码；docs/archive/reports/p2-spikes.md §3；app.json plugin 配置 |
| K5 | Expo SDK 58 构建要求：JDK 17、Gradle 9.4.1、AGP 9.2.1、Kotlin 2.2.10、`compileSdk 37`、`targetSdk 36`、`minSdk 24`、build-tools 37.0.0、Hermes v1、New Architecture；local Expo Module 放在 `apps/mobile/modules/<name>`，autolinking 自动发现，改原生后必须重新 `expo prebuild` | ✅源码确认 + ✅已运行验证（本机 debug APK 构建并在 AVD API36 运行） | expo 58.0.14/RN 0.88 模板与本地包源码；本机实际构建产物 `apps/mobile/android/app/build/outputs/apk/debug/` |
| K6 | 模拟器网络口径：bridge 绑定 loopback 时，App（模拟器）用 `adb reverse tcp:<port> tcp:<port>` 把 `wss://127.0.0.1:<port>/mobile/v1` 映射到宿主 bridge，TLS pin/配对/握手全部真实；**真实 Wi-Fi LAN（防火墙/AP 隔离/证书 SAN 用 LAN IP）仍属真机 ⏳** | ✅已运行验证（模拟器，见 p2-report）+ ⏳（真机 LAN） | tools/android-env/run-emulator-acceptance.ps1；p2-report 的「真实 vs 模拟」章节 |
| K7 | Java/Gradle 不继承 `HTTP_PROXY`：Windows 上若依赖本地代理下载 Maven/Gradle 依赖，必须显式传 `-Dhttp.proxyHost/Port -Dhttps.proxyHost/Port`（本仓库 `tools/android-env/build-android.ps1` 自动注入；`sdkmanager` 走 `JAVA_OPTS`）。代理抖动会表现为 `Remote host terminated the handshake`（Kotlin build-tools jar 下载），重试可恢复 | ✅已运行验证（本机构建故障与恢复） | tools/android-env/README.md；build3 日志证据 |

---

## L. Workspace 事实核实（2026-10-19，手机端按工作区分类/选择的前置依据）

> 起因：手机端「新建会话」不带任何归属信息，全部落进桌面端的「未分组」。
> 本节修正旧结论「workspace 枚举接口不在本版本核实范围」——**0.2.1-rc.2 已有完整 Workspace Remote API**。
>
> 核实对象：`@deepseek-ai/dsh-api-workspace-controller`、`@deepseek-ai/dsh-workspace`、
> `@deepseek-ai/dsh-api-session-controller`、`@deepseek-ai/dsh-client-ui-workspace`（0.2.1-rc.2），
> 以及本机 `%USERPROFILE%\.dsh\storages\workspace.json` 的实际状态。

### L1. 会话归属在创建时决定，之后**不能改**（✅源码确认）

- `WorkspaceController` 的 Remote 方法全集只有：`create` / `initializeDefault` / `rename` / `delete` /
  `insertBefore` / `insertSessionBefore` / `archiveSession` / `unarchiveSession` / `pinSession` /
  `unpinSession` / `follow`（`dsh-api-workspace-controller/lib/types/index.d.ts:42–111`）。
- **没有** attach/detach 类 Remote 方法。`ctx.workspaceRegistry` 的实体确有 `attachSession` /
  `detachSession`（`dsh-workspace/lib/index.js:111、148`），但 attach 会校验 session header 的 `cwd`
  经 `realpathNormalize` 后与 workspace path **字符串相等**（`lib/index.js:112–123`：
  `canonical cwd '${path}' differs from workspace path '${record.path}'`）。
  ⇒ **跨目录的「移动到工作区」在官方语义里不存在**。
- `insertSessionBefore` 明确要求 session 已在记账内，否则 `WorkspaceMoveInvalidError` →
  `workspace/move-invalid`（`types/commands.js:92–110`、`dsh-workspace/lib/index.js:130–142`）。
  它只做**组内排序**。
- 官方 Web UI 同样只允许同组拖拽：`sameGroupDrag = drag.accountKey === group.key`
  （`dsh-client-ui-workspace/lib/client.js:3256`）。
- ⇒ **手机端 UI 不得出现「移到其他工作区」**；要换组只能新建会话。

### L2. 只有 `session/create {workspaceId}` 才会记账（✅源码确认）

- `attachSession` 的调用点只有两处：`sessionController.create`（`dsh-api-session-controller/lib/index.js:776`，
  仅当 `request.workspaceId !== void 0`）与 `fork`（`:903`）。
- 用 `cwd` 创建（不传 `workspaceId`）**不会**加入任何 workspace；这类会话在桌面端落进「未分组」
  （`dsh-client-ui-workspace/lib/client.js:3545–3549` 的 `ungroupedMemberIds` = 全部 session 减去各 workspace 记账）。
- ⇒ 这是手机端新会话全部「未分组」的**根因**，也是需求「新会话默认进指定工作区」的唯一正确做法。

### L3. `workspaceId` 与 `cwd` 互斥（✅源码确认）

`SessionCommandController.create`（`dsh-api-session-controller/lib/index.js:755–787`）：

```js
if (request.workspaceId !== void 0 && request.cwd !== void 0)
  throw new RemoteError("gateway/bad-request", "session.create accepts workspaceId or cwd, not both", {});
...
const cwd = workspace?.path ?? request.cwd ?? this.defaultCwd;   // :762
...
if (workspace !== void 0) await workspace.attachSession(sessionId); // :776
```

- `workspaceId` 未知 ⇒ `workspace/not-found`（`:759–760`）。
- attach 失败 ⇒ `session/workspace-attach-failed`，details `{sessionId, workspaceId}`
  （`:777–782`；`types/types.d.ts:208–211`）。**此时会话已创建成功**，只是没归组。

### L4. `defaultCwd` = DSH **进程启动目录**（✅源码确认）

`new SessionCommandController(ctx, this.agents, process.cwd())`（`lib/index.js:2957`）。
⇒ 手机端不传 `workspaceId`/`cwd` 时，会话落在 `dsh` 进程的 cwd，而不是「默认工作区」。

### L5. 「默认工作区」是**首次使用语义**，不能当运行期默认（✅源码确认）

- 目录固定：`<Documents>/deepseek-harness/default-workspace`（`dsh-api-workspace-controller/lib/index.js`
  的 `DEFAULT_WORKSPACE_DIRECTORY`，「default-workspace」这个字面量同时被 UI 用于本地化标题，
  见 `dsh-client-ui-workspace/lib/client.js:1736` 的 `workspaceDisplayTitle`）。
- `workspaceRegistry.initializeDefault()`（`dsh-workspace/lib/index.js:421–437`）的生效条件极窄：
  - `state.defaultWorkspaceId` 已存在 ⇒ 直接返回它（不再创建）；
  - 否则要求 **workspaceIds 为空 且 archivedSessionIds 为空 且 无 live session 且 无任何持久化 session header**，
    否则返回 `undefined`；
  - **删过一次注册就永久禁用自动创建**（`dsh-workspace/lib/types/index.d.ts:148–159`）。
- **触发方是桌面 Web 客户端，不是 Host**：`dsh-client-ui-workspace/lib/client.js:1625–1631`
  （`restoreSelection` 里 `workspaces.items.length === 0 && sessions.ids.length === 0` 才调用）。
- 桌面端「新对话」的落点规则：`workspaceId ?? currentWorkspaceId ?? recentWorkspace`
  （`client.js:1499` 起 `startSession`；`recentWorkspace` 按 workspace 内最新 `updatedAt` 选，`:3270` 附近）。
  ⇒ **桌面永远落在某个 workspace 里**，手机则完全没有这条规则。

### L6. 同步内存投影：bridge 不需要订阅 `workspace/follow`（✅源码确认）

- `ctx.workspaceRegistry.list()` 是**同步**投影，注释明确 "this method performs no persistence reads"
  （`dsh-workspace/lib/types/index.d.ts:166–172`），返回的实体 `sessionIds` getter 已经用
  canonical-cwd header 索引过滤过（`lib/index.js:102–104`、`candidateMatches`）。
- 同步可读的还有 `archivedSessionIds`、`pinnedSessionIds`，以及 `defaultWorkspaceId`
  （`lib/index.js:428` 内部可读；**public `.d.ts` 未导出该 getter**，见 L8）。
- ⇒ bridge 每次 `workspace/list` 直接读 registry 即最新真相，**无需订阅、无需缓存、无需处理增量**。
- `workspace/follow` 的 baseline 形状 `{items:[WorkspaceView], archivedSessionIds, pinnedSessionIds}`
  正好是 v1 想要的契约形状（`lib/types/types.d.ts:143–148`），可作为字段命名依据，但不强制订阅。

### L7. 手机 `session/list` 的口径与桌面**不一致**（✅源码确认 + 本机实测）

`sessionController.list()` 不做任何归档/空白过滤（`lib/index.js:1965–2000`）：live 会话全收，
冷会话仅要求 `header.cwd !== void 0`。桌面端 `sessionVisible()`
（`dsh-client-ui-workspace/lib/client.js:964–973`）则额外隐藏：

- `session.origin === 'subagent'`
- `session.blank && session.id !== current`（只显示当前空白会话）
- `archivedSessionIds` 内的会话（`archivedFilter` 默认 `default`；另有 `show` / `only`）

本机实测（`%USERPROFILE%\.dsh`）：workspace 8 个、记账会话 42 个、`archivedSessionIds` 78 个，
磁盘 session 目录 267 个（其中 182 个来自 `.tmp/*-workspace` 探针目录）。
⇒ 不处理口径，手机「未分组」会一次性塞进 200+ 条噪音。

### L8. 默认工作区 id 没有公开读接口（✅源码确认）

`dsh-workspace/lib/types/index.d.ts` 的 `WorkspaceRegistry` 公开成员里**没有** `defaultWorkspaceId`
（只有 `create` / `initializeDefault` / `get` / `list` / `delete` / `insertBefore` / 归档与 pin 相关）。
域状态里虽有该字段（`lib/types/spec.d.ts`），但需要读 storage domain 才能拿到。
⇒ bridge 若需要「DSH 层面的默认工作区」，只能通过配置项指定，**不能指望运行时读到**。

### L9. 服务可用性：workspace controller 在 web profile 中存在（✅源码确认）

`@deepseek-ai/dsh-web-app` 的 dependencies 含 `dsh-api-workspace-controller`、`dsh-workspace`、
`dsh-client-ui-workspace`。`WorkspaceController` 的 `static inject = ["remoteAccess","typert","workspaceRegistry"]`
（`lib/index.js:840–844`）。
⇒ 在 `--profile web` 下必然可用；其他 profile 可能没有，故 bridge 必须**惰性 `ctx.get()` 而非写进 `inject`**，
并在缺失时只在 `hello_ok.caps` 里省掉能力位。

### L10. 结论对照表

| # | 事实 | 对手机方案的影响 |
|---|---|---|
| L1 | 归属创建时定死，无跨组迁移 API | UI 不做「移动工作区」；换组 = 新建会话 |
| L2 | 只有 `create {workspaceId}` 才记账 | 新会话必须带 `workspaceId` 才能脱离「未分组」 |
| L3 | `workspaceId`/`cwd` 互斥；未知 id / attach 失败有专用错误码 | bridge 自己先拦互斥；映射 `workspace/not-found`、`workspace/attach-failed` |
| L4 | 默认 cwd = 进程 cwd | 不传归组参数 = 未分组，不是「默认工作区」 |
| L5 | 默认工作区是首次使用语义，且由桌面客户端触发 | 手机「默认工作区」必须由 bridge 配置决定，不能复用 `initializeDefault` |
| L6 | registry 是同步内存投影 | `workspace/list` 无需订阅/缓存，实现成本极低 |
| L7 | 官方 list 不过滤归档/空白 | bridge 需按桌面口径派生可见性（本期只做归档隐藏） |
| L8 | 默认工作区 id 无公开读接口 | bridge 配置项是唯一可靠来源 |
| L9 | web profile 必有 workspace controller | 惰性取服务 + caps 协商即可，不破坏现有 inject |

### L11. `DSH_HOME` 可用作隔离（✅源码确认 + ✅已运行验证）

`@deepseek-ai/dsh-home-paths/lib/index.js` 的 `resolveDshHome(configured, env)`：

```
优先级：显式 configured > $DSH_HOME > ~/.dsh
```

- `DSH_HOME_ENV = "DSH_HOME"`；空串/纯空白**视为未设置**（不会退化成 cwd）。
- 同样机制另有 `DSH_AGENTS_HOME`（共享 agent 配置根）。
- workspace 注册表就落在 `$DSH_HOME/storages/workspace.json`。

⇒ **任何会创建会话/工作区的测试都必须设 `DSH_HOME`**，否则会写进用户真实注册表。
`tools/bridge-probe` 已在 2026-10-20 补上该隔离（此前会污染真实 `~/.dsh`），验证结果：
一次完整 r9 运行后真实注册表仍为 8 个工作区，probe 的工作区注册记录落在 `.tmp/bridge-probe/dsh-home/` 内。

### L12. P3 实现验证（2026-10-20，✅已运行验证）

`tools/bridge-probe` 新增场景 `r9`，在真实 `dsh --profile web`（0.2.1-rc.2）上跑通 10/10 断言：

| 断言 | 结果 | 说明 |
|---|---|---|
| `r9/cap-advertised` | ✅ | `host/info.caps` 含 `workspace/list` |
| `r9/list-shape` | ✅ | 返回 `items` + `archivedSessionIds` |
| `r9/default-configured` | ✅ | 返回 bridge 配置的 `defaultWorkspaceId` |
| `r9/default-registered` | ✅ | 默认工作区已在 registry 中 |
| `r9/create-joins-default` | ✅ | 无参 create 落入默认工作区（非未分组） |
| `r9/list-carries-workspace` | ✅ | `session/list` 行带派生 `workspaceId` |
| `r9/mutual-exclusion` | ✅ | `workspaceId`+`cwd` ⇒ `protocol/args-invalid` |
| `r9/unknown-workspace` | ✅ | 未知 id ⇒ `workspace/not-found` |
| `r9/ungrouped-escape` | ✅ | `allowUngrouped` 建出无归属会话 |
| `r9/counts-match` | ✅ | `sessionCount` 与可见会话数一致 |

**过程中发现并修复的两个缺陷**（都属于「文档写对了、实现没做到」）：

1. **默认工作区在启动时未物化**：首版只在 `session/create` 时才 `resolveDefault()`，
   导致新主机首个 `workspace/list` 报不出 `defaultWorkspaceId`（probe 首次运行即 FAIL）。
   修复：bridge 启动时主动解析一次（幂等），失败只 warn、不阻塞启动。
2. **外部作答的结果被丢掉**：`settle()` 硬编码 `external:false`，即使从
   `approval/decided` 推出了结果，手机也会显示「已关闭，结果未知」而不是真实结果。
   修复：`settle()` 接受 `external` 选项；回读路径传 `true`。



## M. Bundle 打包与 Web 配置页事实核实（2026-10-20，DSH 0.2.1-rc.2）

本节全部来自**本机安装的 DSH 源码 + 真实运行验证**（隔离 `DSH_HOME`，未触碰用户 `~/.dsh/profiles/web`）。
每条都标注「✅源码确认 / ✅已运行验证」。这些是「静默失败」——写错了不会报错，只是功能不出现，
因此值得逐条记录。

| # | 事实 | 状态 | 证据 |
|---|---|---|---|
| M1 | `dsh plugin --profile <p> add <path\|spec>` 装完后，`reconcile()` 读新依赖的 `package.json`：有 `dsh.bundle` 就**自动**追加进 `dsh.profile.bundles` 并加载其 patch；没有则只打印 `declares no dsh.bundle — installed as a plain dependency, not a profile layer` 并跳过 | ✅源码确认 + ✅已运行验证 | `dsh-plugin-manager/lib/index.js:322-350`；真实安装后 `bundles` 出现 `@dsh-mobile/bridge`，`--dump-config` 出现 `# == @dsh-mobile/bridge` |
| M2 | `engines.dsh`（或 `@deepseek-ai/dsh*` peers）在**安装阶段**静态校验；不满足则整次安装回滚并 exit 1，提示 `allow-version` 精确版本豁免 | ✅已运行验证 | 伪造 `engines.dsh: ">=9.0.0"` → `installation rejected`，`package.json`/lockfile 回滚 |
| M3 | profile 里 bundle 的 `name` 走**包名**解析（安装锚点优先，其次 profile 目录），不是绝对路径；开发期用绝对路径写 patch 仍可用，但发布形态必须用包名 | ✅源码确认 | `dsh-app-boot/lib/index.js` `resolveBundleDir()`/`packageDirFromAnchor()` |
| M4 | Node 24 的类型剥离**不支持 `node_modules` 下的 `.ts`**（即使经由 junction/symlink 解析到真实路径也拒绝）。插件要能按包名安装，就必须产出 `.js`（+ `.d.ts`） | ✅已运行验证 | 直接 import 与 junction 两种方式均报 `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`；`tsc` 的 `rewriteRelativeImportExtensions` 可把源码里的 `.ts` 说明符改写成 `.js` |
| M5 | **`default` 导出会遮蔽命名导出**：`cordis-plugin-loader` 的 `unwrapExports()` 取 `module.default ?? module`，若写了 `export default { name, inject, apply }`，则 `Config` 永远拿不到 → `dsh-settings` 看不到该 entry 的 namespace → 配置页**静默消失**。官方插件一律纯命名导出 | ✅源码确认 + ✅已运行验证 | `cordis-plugin-loader/lib/index.js:666-672`；本项目实测「有 default → 无配置页 / 去掉 default → 配置页出现」 |
| M6 | `dsh-settings` 的 namespace **就是 Cordis entry 的 `options.id`**，schema 取自 `entry.fiber.runtime.Config`，且只投影 `.volatile()` 字段（`volatileForm()`）；无 volatile 字段则整个 namespace 不出现 | ✅源码确认 | `dsh-settings/lib/index.js` `schema(entry)` / `describe()`（ns: entry.options.id）、`volatileForm()` |
| M7 | schemastery 的 `.volatile()` 字段在**运行时不是值，而是 `{ get() }` 访问器**；直接当数字/字符串用会得到对象（端口 never binds 之类）。官方插件都写 `config.x.get()` | ✅源码确认 + ✅已运行验证 | `dsh-subagent/lib/index.js:3002,3026`；本项目实测 `typeof config.port === "object"` → 端口不监听，改为构造时解包后正常 |
| M8 | Web 配置页注册：`ctx.configForms.whileServed([ns], () => ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({ name:'plugins.bundle.config', key:<包名>, locale }, Component)))`。`whileServed` 是必要的降级守卫：Host 不 serve 该 namespace 时页面不该出现 | ✅源码确认 + ✅已运行验证 | 官方 `dsh-client-ui-settings-subagent/lib/client.js:839`；本项目配置页在 Plugins → bundle 详情内渲染 |
| M9 | `plugins.bundle.config` 的 owner props **不含 `form`**（只有 row/item 详情由页面 `formFor()` 注入）。bundle 级配置页必须自己 `ctx.configForms.get(entryId)` | ✅源码确认 | `dsh-client-ui-plugin-manager/lib/client.js:2964`（`renderSlot(..., { entryKey })` 无 form）vs `:4143/:4180`（row/item 有 form） |
| M10 | 浏览器 bundle 用手写 CJS 包装即可：`window.__ModuleLoader__.load({ id, factory: (require) => { var module={exports:{}}; ...; return module.exports } })`；只能 `require` 白名单模块（react、react/jsx-runtime、react-dom、@deepseek-ai/cordis、zod、@tanstack/react-virtual、dsh-client-store、dsh-client-ui-slots、dsh-client-ui-primitives、dsh-client-ui-dockkit）；`exports.apply/inject` 由 factory 返回 | ✅源码确认 + ✅已运行验证 | `dsh-client-modules/lib/index.js`（lazy CJS、`exports["./client"]` 解析、`/plugins/??<id>/client.js` 组合 URL）；Web boot payload 的 `entries` 出现 `@dsh-mobile/bridge`，`/plugins/??@dsh-mobile/bridge/client.js` 返回 200 且 console 无错误 |
| M11 | 主题 token 名是 `--dsw-alias-*`：`label-primary/secondary/tertiary`、`bg-layer-1/2/3`、`bg-base`、`border-l1/l2`、`button-primary-fill`、`label-primary-inverted`、`state-error-primary`。**不存在** `--dsw-alias-fill-l1/l2`、`state-business-primary`、`text-primary`——写错不会报错，只是回退到 fallback（深色主题下可能变成白底白字） | ✅已运行验证 | 在运行中的 Web 里枚举 514 个自定义属性并逐个取 `getComputedStyle`；本项目首版用了错名导致输入框文字不可见，改真实 token 后修复 |
| M12 | 挂载 `dsh-settings` 的页面才有配置页；profile 必须含 `@deepseek-ai/dsh-base`（`dsh-settings` + `dsh-client-ui-plugin-manager` 都在 base；仅 base 的 profile 缺 `webServer/connection`，bridge 会停在 `pending (waiting for services)`） | ✅已运行验证 | 临时 profile 只加 base + bridge → `pending`；换成 web profile 后正常 |

### M13–M18 · 宿主可见性与 Web 路由（2026-10-22 补充，修「启用插件后不知道去哪扫码」）

| # | 事实 | 状态 | 证据 |
|---|---|---|---|
| M13 | `ctx.logger.info` 在 `dsh web` 里**没有任何可见出口**：cordis 的 `LoggerService` 默认只注册一个"进内存 buffer"的 exporter（`bufferSize: 1e3`），`dsh-app-boot` 的启动 exporter 是 `levels: { default: 2 }`——只收 warn/error。**因此任何"启动日志打印一次"的 info 提示用户都看不到**，必须用 `console.log`（`dsh web:` 自己就是 console.log） | ✅源码确认 + ✅已运行验证 | `cordis/lib/index.js:582-600`（默认 exporter）、`dsh-app-boot/lib/index.js:4512`（`levels: { default: 2 }`）；本项目旧代码的 admin URL 提示从未出现，改 `console.log` 后两行都出现在 stdout |
| M14 | Web 插件共享同一个 origin 时，从 GUI 页面 `fetch('/<prefix>/...')` 会自动带浏览器会话 cookie，无需额外凭据；新增业务页面应挂在 Host 的 `webServer` 上（`kind:'prefix'`），路由冲突会**同步抛错**（`webserver: duplicate prefix route "..."`），便于启动期发现 | ✅源码确认 + ✅已运行验证 | `dsh-host-webserver/lib/index.js:326-334`；headless Edge 内 `fetch('/mobile-bridge/pair')` → 200 |
| M15 | `connection.authorizeIndex(req,res,secure)` **只在 pathname 恰好为 `/` 时**才用 `?token=` 铸造 cookie 并 303 到 `./`；其它路径上它仅**校验**已有 cookie，失败即 401（正文 `dsh web authentication required; reopen the URL printed by dsh web.`）。所以子路径页面拿不到"换 cookie"能力，必须先经 `/` 登录 | ✅源码确认 + ✅已运行验证 | `dsh-client-connection/lib/index.js:458-498`；真实 `dsh web` 上 `/mobile-bridge/pair?token=…` 仍 401，先用 `/` 换 cookie 后 200 |
| M16 | `connection.isAuthenticated(req,secure)` 是只读校验（不写响应、不铸造），适合"先看有没有会话"；cookie 名按 authority（`dsh-auth-<base64url(sha256(authority))>`）区分，属性含 `HttpOnly; SameSite=Strict; Path=/`，`Secure` 只在监听器自身为 TLS 时加 | ✅源码确认 | `dsh-client-connection/lib/index.js:335-352, 546-576` |
| M17 | cordis 的 service 方法是**原型方法**，读 `this.exact/this.prefixes/this.secret` 等私有字段。把 `ctx.webServer.register` 取出来放进 `{ register }` 包装对象再调用会丢 `this` → `Cannot read properties of undefined (reading 'has')`。**必须传 service 对象本身**（或在取用时 `.bind(service)`） | ✅已运行验证 | 本项目实测：包装调用时 `start()` 只记一条 warn、路由静默缺失；改传真实 service 后 `/mobile-bridge/pair` 200 |
| M18 | 一个可选服务（`adminPort` 监听）失败**不得**让整个插件 `start()` 抛出：抛出后同一函数里后续注册（Web 路由、配对码签发）全部跳过，且 info 日志不可见 → 表现为"插件装了但什么都没发生"。正确做法是局部 try/catch + `ctx.logger.error`（error 级**能**出现在启动报告里） | ✅已运行验证 | 隔离环境里 `adminPort` 被残留 probe 占用 → 旧代码整体失败（无 GUI 页、无配对码）；加 try/catch 后 admin 报错但 GUI 路由与配对码正常 |

## N. 附件发送事实核实（2026-10-21，S14/S15 提前实现）
> 起因：手机端「+」要改成拍照/相册/文件并真正发到电脑端。核实对象仍是本机 DSH **0.2.1-rc.2**
> 安装包（`C:\Users\nomit\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh\node_modules\@deepseek-ai\`）
> 与真实 `dsh` + bridge 进程。

| # | 事实 | 状态 | 依据 / 证据 |
|---|---|---|---|
| N1 | `SessionController.prompt` 的 content part 是 `{type:'text'} \| {type:'image',mediaType,data(base64),name?} \| {type:'file',receiptId}`；图片 base64 在 `attachments.admitPromptContent` 准入后持久化 | ✅源码确认 | `dsh-api-session-controller/lib/types/types.d.ts:79–90`；`commands.js:302–350` |
| N2 | `ctx.fileUploads.uploadStream({sessionId, data: AsyncIterable<Uint8Array>, name?})` 返回 `{receiptId, file}`；receipt 属于接收 Agent 的同一 Session，prompt 用 `bindPrompt` 绑定并由 queue/history 观察回收 | ✅源码确认 + ✅已运行验证 | `dsh-client-file-upload/lib/index.js:214–284`；sessionController 的 inject 列表含 `fileUploads`；本仓库 `tools/mobile-e2e` attachments 场景（App 旧独立 bridge 客户端，已于 2026-11-20 随该客户端删除；结论为当时实跑结果）245 KiB 多分片文件 prompt 被接受且 durable `user/message` 带 `{type:'file',attachment}` |
| N3 | 图片默认上限：单图 20 MiB、单条消息图片总量 200 MiB、`maxImageDimension` 8192；WS 入站 256 KiB 时不能把图片塞进 `session/send`，必须分片 | ✅源码确认 + ✅已运行验证 | `dsh-attachment-local/lib/index.js:896–1003`；`dsh-connection` 的 request body 预算；本项目 e2e 96 KiB chunk 上传 70 B PNG，`session/send` 仅带 `{type:'image',attachmentId}` |
| N4 | 模型能力检查发生在 prompt 准入：模型 `inputModalities` 不含 `image` ⇒ `session/attachment-invalid`（`reason: MODEL_DOES_NOT_SUPPORT_IMAGES`） | ✅源码确认 + ✅已运行验证 | `dsh-api-session-controller/lib/types/commands.js:306–316`；本项目 e2e `attach/image-admission` 通过（本机模型接受图片） |
| N5 | 文件在模型侧不是原始字节，而是 `fileHandleText`：给模型一个「已上传、只读路径、按需读取」的文本句柄；文件本身按字节持久化 | ✅源码确认 | `dsh-llm/lib/index.js:606–645`（`projectFilesToText`/`replaceFilesWithHandles`） |
| N6 | 手机端文件选择**不应**直接用 `expo-file-system` 的 `File.pickFileAsync`：`File.name` 是 `Paths.basename(uri)`，SAF 文档会得到 `image:393493` 这类内容 URI 片段（不能当显示名/DSH leaf）。应使用 `expo-document-picker` 的 `getDocumentAsync({multiple:true, copyToCacheDirectory:true})` 取 provider 的 `DISPLAY_NAME`，再用 `File.bytes()` 读缓存拷贝的字节 | ✅源码确认 + ✅模拟器实测（SAF 选中 `dsh-attach-test.png`，File 路径显示 `image:...`，改用 DocumentPicker 后显示真实文件名） | `expo-file-system@58.0.10` `build/File.js` 的 `get name(){return Paths.basename(this.uri)}`；`expo-document-picker@58.0.4`；本仓库 `apps/mobile/src/attachments/picker.ts` |
| N7 | `expo-image-picker` 的 config plugin 可只声明 photos/camera（`microphonePermission:false` 不会加 RECORD_AUDIO）；新增原生依赖必须 `expo prebuild` 后重新构建 APK | ✅已运行验证 | `pnpm --filter @dsh-mobile/mobile exec expo config --type public`；`tools/android-env/build-android.ps1` 的 prebuild + assembleDebug |

**⇒ 实现结论**：`mobile/v1` 新增 `attachment/begin|chunk|commit|abort`（docs/shared/protocol.md §5.10），
bridge 按 device+binding（prompt 再按 session）暂存字节；图片 commit 后保留 base64，文件 commit 时交
`ctx.fileUploads.uploadStream` 并只保留 receiptId；`session/send` 的 content part 只引用
`{type:'image'|'file',attachmentId}`，由 bridge 解析成 DSH 的 content part。手机端用
`expo-image-picker`（拍照/相册）+ `expo-file-system`（文件），图片压缩到 JPEG 长边 2048 后分片上传。
