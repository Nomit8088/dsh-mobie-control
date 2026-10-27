# 2026-10-27 · 繁忙时发送行为 + 消息队列界面（排队 / 移除 / 立即打断并发送）

> 文档状态：历史归档（2026-10-27 整理）。正文保留原记录时点的方案、结论与验证范围；其中“当前”“未实施”和待办不代表现状。当前入口见[文档中心](../../README.md)，功能状态见[现状表](../../shared/feature-matrix.md)。

> 标记：✅源码确认 / ✅已运行验证（Node 单测 + store 集成） / ⏳待验证（真机 + 真实 DSH 宿主）。
> 触发：用户反馈 —— App 不支持「繁忙时的发送行为」（排队 / 立即发送 / steer），会话页的
> 「消息队列界面」也从未实现。

## 1. 结论（先看这里）

队列界面之所以「没实现」，不是因为缺少上游能力，而是因为**手机已经在收的项目数据里就有队列，
但从来没有人解析它**：

- DSH 有权威的 durable inbox 投影，key = `"inbox"`，值 = `{"next-turn": UserMessage[], "next-step": UserMessage[]}`
  （`@deepseek-ai/dsh-agent-loop` `inboxProjectionDefinition`，由 `agent/inbox/spliced` 折叠而成）。
- `session/projections` 返回的 `{kind:"sequenced", asOfSeq, values}` 里 `values` **已经包含 `inbox`**；
  store 每 5 秒轮询一次并通过 `applyProjections()` 存进 `ChatViewState.projections`。
- 只是没有任何代码读 `projections.inbox`。本轮补齐「解析 → store → UI」全链路，并新增可写方法。

本轮交付：

1. 协议新增 `session/queue/update` + 能力位 `session/queue`（含 2 个错误码）。
2. bridge 委派上游 `updateQueue`，把上游拒绝码原样映射（带 `itemId`），能力位按宿主是否真有该方法门控。
3. 手机新增纯解析模块 `apps/mobile/src/chat/queue.ts`（三态、绝不抛、绝不造假）。
4. 会话页新增「待发送队列」横条 + `CodexSheet` 明细，支持移除 / 立即打断并发送。
5. 繁忙发送：默认排队并把已受理的发送立刻显示在队列里，随后由权威投影替换；幽灵行有上限。

## 2. 协议与 bridge 改动（✅已运行验证）

### 2.1 新增方法

| 项 | 值 |
|---|---|
| 方法 | `session/queue/update` |
| args | `{ sessionId: string, itemId: string, action: QueueItemAction }` |
| value | `{ accepted: true }` |
| 能力位 | `session/queue` |
| 错误码 | `session/queue-item-not-found`、`session/steer-unavailable`（均 `retryable: false`，都不在 `FATAL_CODES`） |

`QueueItemAction` 与上游 `QueueAction` 逐字对齐（`dsh-api-session-controller` `types.d.ts`）：

```ts
{ kind: "edit"; content: { type: "text"; text: string }[] } | { kind: "remove" } | { kind: "steer" }
```

`edit` 虽然是本轮 UI 不用的分支，但它是同一个方法与同一份上游校验的一部分，落在 wire 类型里避免
以后加编辑功能变成协议改动。bridge 侧 `parseQueueAction` 做闭集校验：未知 `kind`、空内容、非 text
块、纯空白、超过 32k 字符一律 `protocol/args-invalid`，**不会**把畸形 action 交给宿主。

### 2.2 错误映射

`mapUpstreamError` 新增两个 `KNOWN_SESSION_CODES`，并通过新的 `DETAILED_SESSION_CODES` 保留
上游 `details`（`{itemId}`）。这是本文件唯一"保留 details"的 session 码分支：其它码的 details 是宿主
内部结构，手机只渲染本地化文案；而 `itemId` 决定手机能否精确撤掉那一行乐观条目而不是整队清空。

上游语义（`lib/index.js` `updateQueue`）：

- 会话不在 live agent 时会自己 `resolveAgent`，因此**冷会话也能改队列**；
- 找不到条目 → `session/queue-item-not-found`；
- `steer` 仅对 `next-turn` 且 `agent.status === 'running'` 合法，否则 → `session/steer-unavailable`。

### 2.3 能力位门控（关键）

```ts
if (cap === CAP_SESSION_QUEUE && typeof this.ctx.sessionController?.updateQueue !== "function") continue;
```

每次生成 caps 时对**当前** controller 现查，不缓存。老宿主没有该方法 → 不下发该位 → 手机隐藏
移除/打断入口，绝不出现死按钮。

**读写分离**：`session/queue` 只门控「改」，不门控「看」。队列视图来自 `inbox` 投影（`session/projections`
能力位），所以老宿主仍能显示**只读**的诚实队列。

## 3. 手机数据通路（projection → parser → store → UI）

```text
session/projections (每 5s 轮询, store.refreshSessionMetrics)
      │  {kind:"sequenced", asOfSeq, values}
      ▼
reducer.applyProjections / applySnapshot
      │  parseInboxProjection(projections.inbox)   ← 新增，每次整体替换而非累积
      ▼
ChatViewState.queue : SessionQueueView            ← 三态判别联合
      │
      ├─► store.pendingQueue (本地乐观行, 按 requestId 键)
      ├─► queue-view-model.queueRows()  → SessionQueueSheet 行
      └─► queueStripSummary()/queueStripCount() → SessionQueueStrip 横条
```

### 3.1 三态，杜绝「看不到」被渲染成「0 条」

`SessionQueueView` 是判别联合，不是一个数组：

```ts
{ status: "unsupported" }                                  // 宿主没有 session/projections
{ status: "unknown"; reason: "absent" | "malformed" }      // 读到了，但没有可用 inbox
{ status: "ready"; items: QueuedMessageView[] }            // 宿主明确上报（items 可为 []）
```

这不是风格问题，是数据可得性问题：`session/projections` 有两条上游来源，
`liveProjections()`（会话 attached）返回完整 snapshot **包含** `inbox`；而冷路径读持久化投影缓存，
`inbox` 是 agent-loop 运行时投影，**不在**冷投影集合里。所以：

- 缺 key **不等于**空队列。只有 `values.inbox` 存在且**两个列表都是数组**时才允许说「队列为空」。
- `{"next-turn": [], "next-step": []}` → `ready` 且 `items: []`，这才是权威的「没排队」。
- 半截数据（只有一个 key、某 key 不是数组）→ `unknown/malformed`，不是空。
- `migration-required` 与未知 envelope kind → `unknown/absent`（缓存 hints 不是实时队列）。
- `null` → `unknown/absent`。

`queueStripCount()` 在非 `ready` 时返回 `undefined` 而不是 `0`，横条因此不渲染数字。
文案层也做了区分，`queueStripSummary()` 的四种非空输出与空态 `queueEmptyExplanation()` 的
四种解释互不重复，测试逐个断言了「未知/不支持」的文案里**不含**「0 / 为空 / 没有排队」。

### 3.2 解析器的两条硬规则

`parseInboxProjection` / `parseSessionQueue` 是纯函数、无 React 依赖、**总函数**（任意输入都不抛，
测试覆盖 `Symbol`、函数、`Map`、`Date`、`NaN`、`10n`、循环引用）：

1. **绝不造假**：只接受 `{id: string, role: "user", content: [{type:"text", text: string}]}`。
   `role` 不是 `user` 的丢弃（不把模型输出当用户排队语）；空 id、空白文本、非 text 块丢弃
   （不替图片编一段描述）；跨两个列表重复的 id 只留一个（保证「移除一行」不含糊）。
2. **绝不抛**：每个字段独立校验，坏条目只丢自己，不连坐整页。

排序固定 `next-step` 在前（下一步边界就会执行，最接近"发出"），`next-turn` 在后。
`rpcId` 只在 `source.kind === "user"` 且非空字符串时取出，用于与本机 `requestId` 精确对账。

### 3.3 「不显示假数据」是怎么保证的

三层，缺一不可：

1. **来源唯一**：`ChatViewState.queue` 只能由 `parseInboxProjection(projections.inbox)` 产生
   （`applyProjections` 与 `applySnapshot` 两处），没有任何代码能往里面 push 条目。
2. **整体替换而非合并**：每次被接受的投影块**替换**整个 queue。宿主一旦 detach（inbox 从 values 消失），
   状态转为 `unknown` 且**行随之清空**，不会把上一轮的旧行留在屏幕上冒充"还在排队"。
3. **乐观行有身份、有寿命、可被证伪**：见下节。

## 4. 繁忙时发送行为

- 生成中（`chat.streaming` 存在）发送 → `session/send mode:"queue"`，store 立刻插入一条
  `pendingQueue` 行（id = `local:<requestId>`，`rpcId` = 本机 `requestId`），横条与明细立即反映，
  不必等 5 秒轮询。
- **空闲时不插入**：空闲发送是「开始一个回合」，没有队列可排，插行就是撒谎 —— 测试断言
  `a send while idle adds no queue row at all`。
- **steer 不插入**：打断是立即执行，不排队 —— 测试断言 `a steer is never recorded as a queued row`。
- 长按发送的「发送模式」弹层（`立即打断并发送`，本轮未改 `Composer.tsx`，仅沿用既有
  `onSendLongPress` / `onMic` 路径）保持可用。
- 对账由 `reconcilePendingQueue()`（纯函数）决定，在每个 reducer 事件里跑：
  - 权威行出现同 `rpcId`（或同 id）→ 乐观行消失，durable 行接管；
  - 权威视图是 `unknown` → **不做结算**（宿主既不能确认也不能否认），乐观行保留到宽限期结束；
  - 超过 15 秒仍未确认 → 丢弃（投影轮询 5 秒，15 秒 = 三次轮询的余量）。
  这样"幽灵行"最长存活 15 秒，且不会被缓存或后续空轮询复活。
- 切换电脑 / 会话释放时 `pendingQueue` / `pendingQueueAt` 一律清空（`requestId` 属于上一台电脑，
  不可能在新宿主被确认）。

## 5. 队列 UI 结构

沿用「会话活动」的既有视觉语汇（`SessionActivity.tsx` 的 `SessionActivityStrip` + `CodexSheet`）：

- `SessionQueueStrip`（`ui/codex/SessionQueue.tsx`）：`colors.bgSection` 内嵌卡片 + 竖条 mark（沿用
  15×15 三根竖线几何与配色）+ 「待发送队列」标签 + 单行摘要 + 右侧数量；生成中额外标「生成中」。
- `SessionQueueSheet`：`CodexSheet` 明细，每行显示「下一步执行 / 下一回合」徽标 + 正文，
  以及「从队列移除」「立即打断并发送」。
  - `canRemove` = 有 `session/queue` 能力 且 无在途操作；
  - `canSteer` = 有 `session/queue` 能力 且 **正在生成** 且 `target === "next-turn"`，
    与宿主可受理条件一致，不在 UI 上摆一个必然被拒的按钮。
- 乐观行渲染为半透明 + 「等待电脑确认」+ 不可操作（宿主还没有它的 id）。
- 空态/不支持/离线/未知四套文案互不相同，不共用一句话。
- 挂载点：`ChatScreen.tsx` 在 `SessionActivityPanel` 之后**新增一行** `<SessionQueuePanel />`
  （`key` 绑定 host+session，避免跨会话泄漏）。未触碰 `handleBack`、返回按钮、
  `sessionReleased` effect 或 `CodexComposer` 的 props。

## 6. 移除 / 打断的交互语义

`removeQueuedMessage` / `steerQueuedMessage` 共用 `mutateQueue`：

- 无 `session/queue` 能力 → 本地拒绝并提示升级，**不发请求**；
- 同一时刻只允许一个在途操作（`queueBusy`），双触不会清两行；
- `local:*` 行（宿主尚未确认）不允许操作；
- 成功后 toast，并**重新读投影**（`refreshSessionMetrics`），不以后端回执代替权威状态；
- `session/queue-item-not-found` → 视为**对账**：不打错误、不重试，刷新队列并提示「这条消息已经不在
  队列里了」；
- `session/steer-unavailable` → 同理（回合已结束），提示「当前回合已结束，这条消息仍在队列中」；
- 其它失败 → 恢复乐观行并把错误写进 `queueError`（明细页展示），同时 toast「不会自动重试」。

`queue/update` 是持久状态变更，客户端**从不自动重试**（`app-client.updateSessionQueue` 直连
`requireCapability` + `rpc`，无重试包装）。

## 7. 验证结果（✅已运行验证）

### 7.1 测试（全部为重建 `lib/` 之后跑的）

| 套件 | 基线（Lead 提供） | 本轮结果 | 判定 |
|---|---|---|---|
| `node --test packages/mobile-protocol/test/*.test.mjs` | 29 / 28 pass / 1 fail | **32 / 31 pass / 1 fail** | +3 全过；失败仍是既存那条 |
| `node --test packages/dsh-mobile-bridge/test/*.test.mjs` | 304 / 304 pass / 0 fail | **312 / 312 pass / 0 fail** | +8 全过，0 失败 |
| `node --test apps/mobile/test/*.test.mjs` | 851 / 845 pass / 6 fail | **924 / 918 pass / 6 fail** | +73 全过；仍是同一组 6 个既存失败 |

既存失败未被触动（与本轮无关）：`agent.loop`、`agent.models`、`agent`、`assistant.conversation`、
`ui.chat-collapse-content`、`ui.chat-collapse`（`sourceSeq` 断言）。protocol 的唯一既存失败是
`every file/* and device/* code is wire-defined and never fatal`（另一 agent 的 device 改动导致
`device/*` 码从 14 变 29，与本轮无关；我的 `session/*` 码不在该断言范围内）。

新增测试文件：

- `packages/mobile-protocol/test/queue.test.mjs` — 3 条：能力位在广告词表内、两个错误码已定义且
  非 fatal/非 retryable、队列码集合固定。
- `packages/dsh-mobile-bridge/test/session-queue.test.mjs` — 8 条：错误映射（含 details 保留）、
  service 委派、无 `updateQueue` 时 `protocol/unknown-method`、12 种畸形 action 全部本地拒绝、
  能力位三态（有/无/无 controller）。
- `apps/mobile/test/chat.queue.test.mjs` — 20 条：三态、脏数据、重复 id、非 text 块、多块拼接、
  rpcId 提取、总函数性、envelope 解包、对账（确认/宽限期/未知视图）、compose 去重、文案区分。
- `apps/mobile/test/ui.session-queue.test.mjs` — 18 条：view-model 门控（读/写/忙/在途）、
  三态计数、store 集成（投影→队列、空/缺 key、remove/steer 参数、能力拒绝、stale 对账、
  并发保护、切宿主清理、繁忙发送乐观行及对账、空闲/steer 不插行、宽限期丢弃、投影不可用时的保留）。

总计新增 **49** 条测试。

### 7.2 类型检查

- `cd apps/mobile && npx tsc --noEmit` → **8** 个错误，与基线**同一组**（`device/control-service.ts(455,22)`、
  `protocol/app-client.ts` 6 个、`screens/AppNavigator.tsx(104,13)`）。
  `app-client.ts` 行号由 1415 变为 1428，是本轮在该文件前面的 import 区新增 13 行所致，**错误数与内容未变**。
- 根 `npx tsc -p tsconfig.base.json --noEmit` → **1** 个错误，同基线
  （`packages/dsh-mobile-bridge/src/device-control.ts(352,28)`）。
- 结论：**新增 0 个类型错误**。

### 7.3 lib/ 重建一致性

- `pnpm --filter @dsh-mobile/protocol build` → 通过（0 错误）。
- `pnpm --filter @dsh-mobile/bridge build` → 仅剩既存 `device-control.ts(352,28)`；该文件属另一
  agent 的未完成改动，`noEmitOnError: true` 会阻止 emit，故本次用
  `npx tsc -p tsconfig.build.json --noEmitOnError false` 完成 emit（错误内容/数量不变）。
- 已逐项核对产物包含本轮符号：`lib/sessions.js` 有 `DETAILED_SESSION_CODES` 与 `async updateQueue`；
  `lib/bridge.js` 有 `parseQueueAction`、`session/queue/update` 分支与
  `cap === CAP_SESSION_QUEUE && typeof ...updateQueue !== "function"`；
  `lib/constants.js` 有 `CAP_SESSION_QUEUE`，`lib/methods.d.ts` 有 `QueueItemAction` / 方法映射，
  `lib/errors.js` 有两个新码。

## 8. 遗留风险 / 需要真机 + 真实宿主确认

1. **⏳ 未在真机 + 真实 DSH 上跑过。** 本轮全部验证是 Node 单测与 store 集成；`inbox` 投影的真实
   折叠行为、以及 agent detach 后 `inbox` 从 `values` 消失的时机，都来自源码阅读，未在活宿主上观测。
2. **⏳ 投影可得性窗口。** 按源码，`inbox` 只在会话 attached 时出现。若某些宿主在回合结束后仍保留
   attached（或反之更早 detach），`unknown` 出现的频率会与预期不同。UI 已按"未知不是空"处理，
   不会撒谎，但「队列条时隐时现」可能需要真机调优（例如改成 detach 后保留最后一次已知值的短时展示）。
3. **⏳ 15 秒宽限期是推断值**，依据是投影 5s 轮询。真实网络下若投影连续失败三次，用户自己的发送
   会短暂消失。可考虑改为"直到收到一次成功投影为止"而不是纯时间窗。
4. **`edit` 动作只有 wire + bridge + 测试，没有 UI。** 本轮未做编辑队列文本；不影响移除/打断。
5. **steer 的可受理窗口很短。** 宿主要求 `agent.status === 'running'` 且条目在 `next-turn`；用户在
   明细页看到按钮到点下去之间回合可能已结束。已按 `session/steer-unavailable` 走对账路径（刷新 +
   友好提示），不会报错。
6. **并发多端**：另一台设备可能同时改同一队列。`itemId` 是全局唯一 id，对账按 id/rpcId 精确匹配，
   不会误删他人的行；但两端 UI 仍以各自 5s 轮询为准，最坏有 5s 视觉延迟。
7. **未跑 e2e / 真机 UI 截图。** `SessionQueueSheet` 的实际排版（长文本换行、超长队列滚动）未在
   模拟器上目视确认。

## 9. 涉及文件

新增：

- `packages/mobile-protocol/test/queue.test.mjs`
- `packages/dsh-mobile-bridge/test/session-queue.test.mjs`
- `apps/mobile/src/chat/queue.ts`
- `apps/mobile/src/ui/codex/SessionQueue.tsx`
- `apps/mobile/src/ui/codex/SessionQueuePanel.tsx`
- `apps/mobile/src/ui/codex/queue-view-model.ts`
- `apps/mobile/test/chat.queue.test.mjs`
- `apps/mobile/test/ui.session-queue.test.mjs`

修改：

- `packages/mobile-protocol/src/methods.ts`（`QueueItemAction`、`SessionQueueUpdateValue`、方法映射）
- `packages/mobile-protocol/src/constants.ts`（能力位 `session/queue` + `CAP_SESSION_QUEUE`）
- `packages/mobile-protocol/src/errors.ts`（两个错误码）
- `packages/dsh-mobile-bridge/src/sessions.ts`（`updateQueue?` 可选成员、错误映射、`updateQueue` 实现）
- `packages/dsh-mobile-bridge/src/bridge.ts`（`parseQueueAction`、方法注册、能力门控）
- `apps/mobile/src/contracts/chat.ts`（`ChatViewState.queue`）
- `apps/mobile/src/contracts/client.ts`（`updateSessionQueue?`）
- `apps/mobile/src/protocol/app-client.ts`（能力门控 RPC 封装）
- `apps/mobile/src/chat/reducer.ts`（`applyProjections`/`applySnapshot` 派生 `queue`）
- `apps/mobile/src/store/store.ts`（**仅新增** queue 状态/动作与对账；未触碰导航函数）
- `apps/mobile/src/store/fake-client.ts`（`setSessionQueue` / `setFailSessionQueue` / `updateSessionQueue`）
- `apps/mobile/src/screens/ChatScreen.tsx`（**仅新增** `<SessionQueuePanel />` 一行及其 import）
- `packages/mobile-protocol/lib/**`、`packages/dsh-mobile-bridge/lib/**`（重建产物）

未触碰（按分工约束）：`Composer.tsx`、`AppNavigator.tsx`、`Sheet.tsx`、`palette.ts`、`tokens.ts`；
`store.ts` 的 `navigate`/`back`/`leaveChat`/`resetTo`/`replaceTop`/`openSession` 栈处理一律未改
（已用 `git diff` 逐行确认）。
