# DSH 0.2.1-rc.2 实现事实核实（本方案修订依据）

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
  ⇒ **响应丢失后可用同一 `requestId` 重试，不会产生重复消息。**
- `mode === 'steer'` → `agent.steer(message)`；否则 `agent.followup(message)`（队列）（`lib/index.js:949–950`）。
- 忙态/附件失败映射到 `session/agent-busy` / `session/attachment-invalid`（`lib/index.js:958–963`）。
- 结论：`mobile/v1` 的 `send` 应映射为 `sessionController.prompt`，`mode` 由客户端选择（默认 queue；
  「打断并引导」= steer），**不要**再实现一套发送/排队逻辑。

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
- 多 client 时：
  - 任一 client 返回 `{kind:'result'}` → `settleRemoteEvent` → 所有其他 client 收到 `cancel` 帧
    （1115–1154）。
  - client 返回 `{kind:'next'}` → 只移除此 delivery；仅当**没有其他 delivery** 时才结算为 `next`
    （1124）。
  - client 返回 `{kind:'rejected'}` → `cancelRemoteEvent`，listener 被 reject（1123）；
    对 approval 来说最终表现为 `unavailable`（`ApprovalService.decide` 对 rejected promise 归一为
    `unavailable`，`dsh-user-approval/lib/index.js:172–189`）。
- client 断开：只移除 delivery，pending 保留在 Map 中（`removeRemoteEventClient`，1130–1134），
  新 client 可重投；直到 request signal abort、Agent Context 释放（1071–1084）或 Gateway 关闭/进程退出
  （`closeRemoteEvents`，1156–1159）才 cancel。
- **审批审计 ID（`ApprovalRequestId`，在 `approval/asked`）与 Gateway 的 `eventId` 是两套随机身份，
  没有映射**；日志里的审计 ID 不能拿来恢复 `$events/result` 的答复句柄。bridge 必须自己维护
  「手机 pendingId ↔ 当前 gateway eventId/clientId」映射，并在重连/重投时按**持久身份**
  （sessionId + agentId + 工具调用 callId/请求指纹）重新绑定，而不是依赖旧 eventId。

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
  （`types.d.ts:504–532`）；`revision` 在同一个 attached Agent lifecycle 内单调递增，替换后从 1 重新开始
  （`@deepseek-ai/dsh-agent/lib/types/runtime-types.d.ts:106–137`）；`index` 是 attempt 内 **dense 0-based**。
- `end.outcome`：
  - `{kind:'committed', eventType:'assistant/message'|'assistant/attempt', seq}`：先提交了持久事件，再发 end；
  - `{kind:'abandoned'}`：失败/中断/无持久结算，直接丢弃临时行。
- Web 客户端折叠规则（`dsh-api-session-controller/lib/types/client/sessions/assistant-stream.js`）：
  - 打开时用 snapshot 的 `assistantStream` baseline 重建临时块（`replace`）；
  - chunk 的 `index` 必须等于 `nextIndex`，否则 **rebaseline**（重新 follow 拿快照）；
  - revision 变化、start 时残留在途 settlement、end 找不到对应已提交事件 → rebaseline；
  - committed 的持久事件（`assistant/message`/`assistant/attempt`）到达时替换临时行（按 attemptId）；
    successful 的临时行保留到 Step 结束，interrupted/failed/abandoned 立即退休。
  ⇒ 手机端必须自己实现同样状态机；**不能用「按 seq 幂等合并」一句话覆盖 token 流**。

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

### D3. Host 插件如何复用官方「广播抢答」（✅源码可支持，⏳待原型验证）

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
- Host 插件内 loopback owner 客户端方案（D3）；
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
2. **事件模型**：持久事件（seq）+ 临时 assistant 流（attemptId/revision/index）+ 快照 baseline 三者分开；
   首版恢复用 snapshot-first + page + assistant baseline，不承诺 lastSeq 增量。
3. **审批/提问接入**：bridge 不注册第二套 answerer；在插件内起 **loopback 官方 owner 事件客户端**
   （`/connect` v2 + `$events` + `$events/result`），复用 DSH Gateway 的 first-result-wins/cancel 仲裁；
   提问的 `continued` 状态走 `ctx.userQuestions.answer`（bridge 直接调用 Host 服务），`open` 状态走 waterfall。
   该方案标记为「待 P1 原型验证」。
4. **LAN 接入（P1）**：bridge 自己监听 LAN 接口（TLS，自签证书 + QR 指纹固定），设备用配对换来的
   设备凭据（配对码一次性、可吊销），不把官方 owner cookie 给手机；官方接口只在进程内 loopback 使用。
5. **Gateway 状态权威（P3）**：D1 = 持久事实（device/worker/binding/push/audit）；DO = 权威安全状态
   （配对码核销、一次性 WS 票据、鉴权版本、限流计数、socket 路由）；KV 只允许缓存允许短暂旧值的数据。
6. **吊销闭环**：授权版本（binding auth_epoch + device auth_epoch）为权威；吊销 = 提交版本 + 关闭存量 WS +
   拒新连接 + 通知 bridge；bridge uplink 重连先同步授权再接受操作；单 binding 与整机吊销分开。
7. **E2EE**：v1 不声称 E2EE；Gateway 是可信中继、可读内容；P4 才做 Worker 身份固定 + 认证握手 + 密钥确认。
8. **阶段重排**：P0 收窄为协议事实验证；P1 = Host 适配原型（含断线恢复、审批/提问竞争、设备鉴权），
   先在 Node 测试客户端上闭环；P2 = Android App LAN MVP；P3 = Cloudflare Gateway + 多电脑 + 小米推送；
   P4 = 增强/E2EE/托盘/上架。
