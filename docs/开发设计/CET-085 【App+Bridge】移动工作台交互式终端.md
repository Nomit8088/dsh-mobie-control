# CET-085 · 移动工作台交互式终端

**技术实现方案与验收清单 · 2027-01-02**　本方案用于对齐需求边界、跨端协议、宿主接线、移动端交互与终端外观样式。当前处于**方案与原型审阅阶段**，产品代码、APK 构建与 Android 真机现场验收尚未开始；下文记录的 Phase 0 探针结论仅代表隔离宿主组件验证，不替代真实 `web` profile 与真机联调。

| 入口 | 用途 |
| --- | --- |
| [CET-085 明细](https://app.notion.com/p/445fec54979f811e9bd6ddb2a8085abd) · [原任务卡](https://app.notion.com/p/445fec54979f810989a8e2c8b4efd333) | 需求真源、阶段状态与核心验收标准 |
| [DSH 移动工作台专项](https://app.notion.com/p/43dfec54979f8109af84f4d585974a37) | 所属专项上下文 |
| 交互设计原型 | 仓库根目录 `Cetus-Terminal-Prototype.html`（离线单文件，浏览器直接打开可交互体验全流程与 5 套终端样式） |
| 核对基线 | 本仓库 `master` 本地提交 `ce5a19dd`（`ce5a19dd7f665ab2c999b0c513c2293d78ca9133`）；宿主核对版本 `@deepseek-ai/dsh@0.4.0-rc.1` |

---

## 1. 需求范围与已确认决策

用户希望在离开电脑后，能够在 Cetus Android App 中直接使用已授权电脑上的 DSH 交互式终端，并在同一终端内持续操作、断线可恢复、切机不串台。

### 1.1 已确认产品决策

| 维度 | 已确认方案 | 约束说明 |
| --- | --- | --- |
| 入口位置 | **仅在会话内提供入口**，位于会话右上角点开的工具栏/工具面板内 | 托管工作台放入 [PlatformChatScreen.tsx](../../apps/mobile/src/screens/PlatformChatScreen.tsx) 的 `sheet === "session"` 面板；个人直连放入 [WorkbenchView.tsx](../../apps/mobile/src/personal/WorkbenchView.tsx) 会话顶栏右上角工具入口。不在首页增加电脑级全局终端入口 |
| 权限口径 | **与 DSH 宿主保持一致，且只要该会话已被授权即允许使用终端** | 托管端沿用独占实例所有者 + 会话可见/本机环境核验（不另设 Bridge 开关）；个人直连（CET-078）沿用已授权会话范围，不新增独立的 `terminal.use` 勾选。共享实例、非所有者与 Bot 通道仍严格禁止 |
| 接入通道 | **托管独占工作台（`/mobile/v3`）+ 个人直连（`/personal/workbench/v1`，CET-078）一并纳入** | Bridge 侧共享同一套 `TerminalBridgeService` 核心实现，App 侧共享同一套终端 UI 与状态控制器，仅通过传输适配器隔离 |
| Agent 终端协同 | **一并纳入** | 支持查看会话内 Agent 打开的终端（展示沙箱模式与控制权）、输入时无缝接管控制权（`typed: true`）、以及通过 `terminal/hand-back`（含前台非 shell 程序二次确认）将控制权交还给 Agent |
| 终端外观设置 | **在「外观与显示」页新增「终端样式」设置项** | 提供 5 套配色预设、3 档终端字号与 3 种光标样式及实时预览卡片；仅保存在本机，托管与个人直连共享、实时生效 |

---

## 2. DSH `0.4.0-rc.1` 宿主能力核查与 Phase 0 隔离实证

### 2.1 宿主原装能力梳理

只读核查本机安装版 `@deepseek-ai/dsh@0.4.0-rc.1`：

- `@deepseek-ai/dsh-web-app/cordis.patch.yml` 已默认挂载 `@deepseek-ai/dsh-api-terminal-controller`（Cordis 服务名 `ctx.terminalController`，命名空间 `remote:terminal`）。
- 终端严格按 `sessionId` 归属（默认 `maxTerminals = 8`、`maxAgentTerminals = 4`、`scrollback = 1000`、`maxInputBytes = 64 KiB`、`maxBufferedBytes = 2 MiB`、`maxCols = 500`、`maxRows = 200`）。
- 宿主内嵌 `@xterm/headless` + `@xterm/addon-serialize`：每次 `attach` 首帧下发完整有界屏幕快照 `snapshot`（`sequence`、`screen`、`info`、`writable`），后续按单调序号推 `output`、`state` 与 `ack`。
- **进程保活与回收**：断开 `attach` 仅释放输入控制权，不终止 shell 进程；无任何 `retain` 持有且连续确认空闲 2 小时（`unattendedTimeoutMs = 7_200_000`）才回收，运行中的前台/后台任务受保护。
- **多端并发规则**：最新 `attach` 自动获得 `writable: true`；既有连接降为只读观察（`writable: false`），不中断输出流。
- **两类终端**：
  - 用户终端（`origin: "user"`）：以执行环境系统用户权限启动，不受 Agent 沙箱与审批策略限制；
  - Agent 终端（`origin: "agent"`）：在会话沙箱策略下启动，携带 `sandboxMode`；用户发出 `typed: true` 写入时自动切为 `control: "user"`，可通过 `handBack(confirmed)` 交还给 Agent；Agent 调用 `release()` 后标记 `agentReleased: true`，不可再交还。
- **进程内无跳板接线**：`TerminalController.attach(agent, id, signal)` 依赖 `this.ctx.invocation.uplink<TerminalInput>()`。通过宿主已有的 `ctx.typertGateway`（`@deepseek-ai/dsh-api-gateway`）与 `ctx.connection.createPeer({ principal: { kind: "owner" }, interactions: "none" })`，Bridge 可在**同一 Node.js 进程内**调用 `invoke()` / `stream()`，直接复用 DSH 的 `agentId → Agent` lookup、编解码校验与 `PeerScope` 生命周期级联取消，**无需绕行 loopback WebSocket 与 Cookie 换票，也不依赖任何私有字段**。

### 2.2 Phase 0 隔离探针验证记录（2027-01-02）

在 macOS arm64、`/opt/homebrew/bin/node`（v26.13.1）上，使用临时工作目录加载实装 `@deepseek-ai/dsh@0.4.0-rc.1` 的 `cordis`、`dsh-typert-registry`、`dsh-api-remote-access`、`dsh-client-connection`、`dsh-api-gateway`、`dsh-api-terminal-controller` 与 `dsh-subprocess-local` 执行隔离探针，结果如下：

| 核验项 | 实测结果 |
| --- | --- |
| 服务加载与 Peer 准入 | `ctx.connection.createPeer({ principal: { kind: "owner" }, interactions: "none" })` 通过 `dsh-api-remote-access` 校验，完成全部 `terminal/*` 进程内调用 |
| 环境与 Shell 探测 | `terminal/environment` 返回实际临时目录及默认限额；`terminal/shells` 返回 `zsh(/bin/zsh)`、`bash(/bin/bash)` |
| 创建、输入输出与 Resize | `terminal/create` 成功创建用户终端；`attach#1` 收到 `snapshot(seq=0, writable=true)`，发送 `export CET085_CTX=ALIVE_42; echo MARKER_ONE_$CET085_CTX\r` 与 `resize(100×30)`，收到 2 个 `ack`、输出匹配 `MARKER_ONE_ALIVE_42` 且状态更新为 `100×30` |
| 断线保活与重连恢复 | 中止 `attach#1` 后打开 `attach#2`：首帧 `snapshot(seq=7, 100×30)` 包含 `MARKER_ONE_ALIVE_42`；继续执行 `echo MARKER_TWO_$CET085_CTX` 输出 `MARKER_TWO_ALIVE_42`，证明屏幕快照与 shell 上下文均完整保留 |
| Agent 终端接管与交还 | `openForAgent` 创建 Agent 终端（`origin: "agent", control: "agent"`）；`attach` 发送 `typed: true` 后收到 `state(control="user")`；调用 `terminal/handBack(confirmed=false)` 返回 `returned` |
| Peer 销毁即断流 | 对活跃 `attach` 流调用 `peer.dispose()`，流立即以 `gateway/cancelled` 终止，同时底层 shell 存活 |
| 显式关闭与清理 | `terminal/close` 关闭两个终端后 `terminal/list` 返回空数组，进程以退出码 `0` 正常退出 |

> **未覆盖边界**：上述探针使用 stub `workingDirectory` 与注册的 `agent` lookup，尚未在完整启动的真实 DSH `web` profile（含真实 `sessionController`、真实工作区环境校验和 Android 真机）中验证，将在 Phase 1/2 的隔离宿主集成测试与真机验收中补齐。

---

## 3. 安全与权限边界

遵循 [当前安全与权限模型](../shared/security.md) 与 [兼容规则](../shared/compatibility.md)：

1. **严格通道边界**：
   - **托管工作台（`/mobile/v3`）**：仅 `mode === "exclusive"`（独占实例所有者）且连接已获当前有效授权代次时宣告 `terminal/v1`。共享实例、非所有者、`/mobile/bot-v2` 与 `/bot/v1` 通道既不宣告能力，服务端也在路由入口直接拒绝（`permission/denied`）。
   - **个人直连（`/personal/workbench/v1`，CET-078）**：只要目标 `sessionId` 在当前已验证的 `PersonalScope` 与 `witness` 授权清单内、且未过期、未撤权、未被归档，即允许对该会话使用交互式终端；同时每次调用与流生命周期内持续执行 `peer.recheck()` 与 `domain.recheckSession(...)`。
2. **宿主执行环境核验**：
   - 创建/打开/写入终端前，Bridge 复核会话未归档，并沿用 [workspace-environment.ts](../../packages/dsh-mobile-bridge/src/workspace-environment.ts) 核验本机单目录执行环境有效（远程执行主机或环境失效时拒绝）。
3. **撤权、断线与切机隔离**：
   - Bridge 为每个移动连接维护独立的 `PeerScope`（`interactions: "none"`），并在策略修订变化、撤权、租约到期或连接断开时立即调用 `peer.dispose()` 级联中止全部活跃 `attach` / `retain` / `watch` 流，拒绝后续一切 `terminal/input` 与 `terminal/resize`。
   - **绝不因断线而终止宿主机终端进程**（防止弱网误杀正在编译/部署的长任务）；但**绝不自动重放断线前未收到 `ack` 的按键输入**。
   - App 侧按 `scopeKey` 强隔离终端状态：
     - 托管工作台：`hostId:bindingId:connectionGeneration`
     - 个人直连：`personal:bindingId:grantRev:connectionGeneration`
   - 切换电脑、切换授权绑定、断线或撤权时，立即冻结输入、卸载或重置 WebView 终端上下文、清空本地未确认队列，并丢弃旧 `scopeKey` / 旧 `attachId` 的一切迟到响应与事件帧，确保输入绝不串到其他电脑或会话。
4. **隐私与日志脱敏**：
   - 终端原始输入输出可能包含密码、令牌和命令历史。Bridge 日志、App 诊断、离线缓存、推送通知与操作账本均**严禁持久化或打印终端屏幕内容与原始按键数据**。
   - WebView 采用离线注入 + 严格 CSP（`default-src 'none'`）与单次随机 `nonce` 校验，禁止任何外部网络请求、文件访问与存储持久化。

---

## 4. 共享协议设计（`packages/mobile-protocol`）

新增 `packages/mobile-protocol/src/terminal.ts`，并在 [index.ts](../../packages/mobile-protocol/src/index.ts)、[constants.ts](../../packages/mobile-protocol/src/constants.ts)、[methods.ts](../../packages/mobile-protocol/src/methods.ts) 与 [personal-rpc.ts](../../packages/mobile-protocol/src/personal-rpc.ts) 导出与注册。

### 4.1 能力位与协商

- 新增能力常量：`export const CAP_TERMINAL = "terminal/v1" as const;`
- **托管工作台**：仅当连接为独占所有者 **且** Bridge 在宿主探测到可用的 `terminalController` 与 `typertGateway` 时，在 `hello_ok.caps` 中包含 `terminal/v1`。
- **个人直连**：在 `WORKBENCH_CAPS` / `workbenchCaps(deps)` 中按宿主是否具备 `terminalController` + `typertGateway` 条件追加终端方法名，客户端与服务端取能力交集。
- **向下兼容**：旧版 App 或未启用 `terminalController` 的宿主不协商该能力，会话工具栏不显示终端入口，无报错。

### 4.2 数据模型

```ts
export type TerminalParty = "user" | "agent";
export type TerminalState = "running" | "exited" | "failed";
export type TerminalSandboxMode = "read-only" | "workspace-write" | "danger-full-access";
export type TerminalHandBackOutcome = "returned" | "needs-confirmation" | "unavailable";

export interface TerminalShellInfo {
  readonly path: string;
  readonly name: string;
  readonly args: readonly string[];
}

export interface TerminalEnvironmentInfo {
  readonly cwd: string;
  readonly maxInputBytes: number;
  readonly maxBufferedBytes: number;
  readonly maxCols: number;
  readonly maxRows: number;
  readonly scrollback: number;
}

export interface TerminalSummary {
  readonly id: string;
  readonly title: string;
  readonly shell: TerminalShellInfo;
  readonly cwd: string;
  readonly cols: number;
  readonly rows: number;
  readonly state: TerminalState;
  readonly exitCode: number | null;
  readonly error?: string;
  readonly origin: TerminalParty;
  readonly control: TerminalParty;
  readonly agentReleased?: boolean;
  readonly sandboxMode?: TerminalSandboxMode;
}
```

### 4.3 RPC 方法清单（托管 `/mobile/v3` 与个人直连 `/personal/workbench/v1` 共用）

| 方法名 | 请求参数 | 返回值 | 说明 |
| --- | --- | --- | --- |
| `terminal/list` | `{ sessionId }` | `{ items: TerminalSummary[]; environment?: TerminalEnvironmentInfo }` | 列出该会话当前保留的终端（不唤醒冷会话） |
| `terminal/environment` | `{ sessionId }` | `TerminalEnvironmentInfo` | 读取会话当前工作目录与 PTY 限额 |
| `terminal/shells` | `{ sessionId }` | `{ shells: TerminalShellInfo[] }` | 探测执行环境中可用 Shell 列表（默认项排第一） |
| `terminal/create` | `{ sessionId, terminalId, cols, rows, shellPath? }` | `{ terminal: TerminalSummary }` | 幂等创建用户终端；`terminalId` 由客户端生成（`/^[A-Za-z0-9_-]{1,128}$/`） |
| `terminal/rename` | `{ sessionId, terminalId, title }` | `{}` | 修改终端显示名称（去首尾空白后 1–120 字符） |
| `terminal/close` | `{ sessionId, terminalId }` | `{}` | 显式终止终端进程树并释放会话配额（幂等） |
| `terminal/hand-back` | `{ sessionId, terminalId, confirmed: boolean }` | `{ outcome: TerminalHandBackOutcome }` | 将已接管的 Agent 终端控制权交还给 Agent |
| `terminal/attach` | `{ sessionId, terminalId, retain?: boolean }` | `{ attachId: string; terminal: TerminalSummary; writable: boolean }` | 挂载实时输出与输入流；立即抢占写权，随后经 `evt` 推送初始快照与增量输出 |
| `terminal/detach` | `{ attachId }` | `{}` | 主动断开前端挂载与 `retain` 保活，**不终止宿主机终端进程** |
| `terminal/input` | `{ attachId, sequence, data, typed?: boolean }` | `{ accepted: boolean }` | 向已挂载终端发送有序输入；`sequence` 必须自 `1` 严格连续递增 |
| `terminal/resize` | `{ attachId, sequence, cols, rows }` | `{ accepted: boolean }` | 调整 PTY 尺寸；与 `terminal/input` 共用同一连续递增 `sequence` |

> 个人直连备注：`terminal/create`、`terminal/rename`、`terminal/close`、`terminal/hand-back`、`terminal/attach`、`terminal/detach`、`terminal/input`、`terminal/resize` 均加入 `PERSONAL_METHODS.workbench` 白名单；鉴于高频交互流特点，`terminal/input` / `terminal/resize` / `terminal/attach` / `terminal/detach` 不写入离线持久化 `PersonalOperation` 账本（遵循“绝不持久化终端输入、断线不重放”原则），仅在活动连接生命周期内有效。

### 4.4 服务端推送事件（`evt` 帧）

| 事件名（`event`） | 载荷（`data`） | 说明 |
| --- | --- | --- |
| `terminal/snapshot` | `{ attachId, sequence, screen, chunkIndex, chunkCount, terminal, writable }` | 首帧或分片屏幕快照；当序列化屏幕超过单帧预算（如 256 KiB）时自动分片下发，客户端收齐 `chunkCount` 后一次性写入 xterm |
| `terminal/output` | `{ attachId, sequence, data }` | 经 Bridge 合批后的有序增量 UTF-8 输出 |
| `terminal/state` | `{ attachId, terminal, writable }` | 进程退出、尺寸变化、Agent 接管/交还、或多端抢占导致 `writable` 切换 |
| `terminal/ack` | `{ attachId, sequence, refusal?: "read-only" \| "not-running" }` | 宿主对指定序号输入/resize 的确认或拒绝原因 |
| `terminal/closed` | `{ attachId, reason: "detached" \| "exited" \| "closed" \| "revoked" \| "overflow" \| "error", message? }` | 挂载终止通知；区分“仅流断开可重连（`overflow`/`error`）”与“终端已关/失权（`closed`/`revoked`）” |
| `terminal/roster` | `{ sessionId, items: TerminalSummary[] }` | 可选推送：当打开终端面板时，同步宿主上新增/关闭的终端（例如 Web 端或 Agent 新开了终端） |

### 4.5 帧长、合批与背压保护

- **输出合批（Coalescing）**：Bridge 为每个 `attachId` 维护 16–25 ms 短合批窗口，且单块合并上限控制在 **64 KiB** 以内（远低于 [DEFAULT_LIMITS.maxFrameBytes = 1 MiB](../../packages/mobile-protocol/src/constants.ts#L10)），避免高频编译日志或 `find /` 把 WSS 与 React Native WebView `postMessage` 队列阻塞。
- **大快照分片**：若 `SerializeAddon` 生成的 `screen` 超过 256 KiB，按安全字符边界（不拆 UTF-16 代理对与 ANSI 转义序列）分片发送 `terminal/snapshot`（`chunkIndex / chunkCount`）。
- **输入背压**：上行单条输入 ≤ `min(environment.maxInputBytes, 64 KiB)`，未获 `ack` 字节总额 ≤ `min(environment.maxBufferedBytes, 256 KiB)`；超限时前端立即暂停发送并提示，不撑爆宿主 uplink 窗口。

### 4.6 错误码映射

沿用现有 `BridgeError` 体系并补充必要语义映射：

- `terminal/unavailable` → 终端不存在或已关闭
- `terminal/limit-reached` → 会话终端数量达到上限（默认 8 个），提示关闭闲置标签
- `terminal/control-unavailable` → 当前连接为只读或进程已退出（优先通过 `terminal/ack.refusal` 软反馈，不断开输出流）
- `permission/denied` → 非独占所有者、未授权会话或授权已撤销

---

## 5. Bridge 层设计（`packages/dsh-mobile-bridge`）

### 5.1 文件拆分与接线

| 位置 | 职责 |
| --- | --- |
| `packages/dsh-mobile-bridge/src/terminal.ts`（新增） | `TerminalBridgeService`：懒探测 `terminalController` 与 `typertGateway`；管理每连接 `PeerScope`、活跃 `attachId` 注册表、`AsyncIterable` uplink 泵、输出合批器、大快照分片与 `retain` 保活 |
| `packages/dsh-mobile-bridge/src/bridge.ts` | 实例化 `TerminalBridgeService`；在 `capabilitiesFor(connection)` 中按独占所有者 + `terminal.available` 宣告 `CAP_TERMINAL`；在连接关闭/撤权/策略变更时调用 `terminal.revokeConnection(connection.id)` |
| `packages/dsh-mobile-bridge/src/bridge-rpc-extensions.ts` | 接入 `terminal/*` 全部 RPC 路由，执行独占守卫 + `captureLocalScope(sessionId)` 前后置围栏 |
| `packages/dsh-mobile-bridge/src/personal-workbench.ts` | 扩展 `workbenchCaps(deps)` 与个人直连请求分发，按当前已授权 `grants.has(sessionId)` + `checkSession(...)` + `authorize()` 调用同一 `TerminalBridgeService`；连接断开或撤权时自动清理该连接的全部挂载 |

> **关键约束**：参照 [forge.ts](../../packages/dsh-mobile-bridge/src/forge.ts#L1-L7)，`terminalController` 和 `typertGateway` **绝不**添加到 [index.ts](../../packages/dsh-mobile-bridge/src/index.ts#L34) 的 `export const inject`，确保未挂载终端控制器的精简 profile 仍能正常加载 Bridge。

### 5.2 生命周期与时序

```text
手机 App                         Bridge (TerminalBridgeService)              DSH Host (typertGateway / terminalController)
  |                                            |                                                   |
  |-- terminal/list(sessionId) --------------->| 核验独占/个人授权 + 会话未归档                     |
  |                                            |-- invoke("terminal/list", { sessionId }, peer) -->|
  |<-- { items } ------------------------------|<-- WebTerminalInfo[] -----------------------------|
  |                                            |                                                   |
  |-- terminal/attach(sessionId, termId) ----->| 核验授权 + 本机执行环境 + 创建 attachId & uplink   |
  |                                            |-- stream("terminal/retain", ...) [后台保活] ----->|
  |                                            |-- stream("terminal/attach", uplink, peer) ------->|
  |<-- res { attachId, terminal, writable } ---|<-- snapshot(seq, screen, info, writable) ---------|
  |<-- evt terminal/snapshot (必要时分片) -----|                                                   |
  |                                            |                                                   |
  |-- terminal/input(seq=1, data, typed=true)->| 校验归属/授权/单调序号 -> 推入 uplink ------------>|
  |<-- evt terminal/ack(seq=1) ----------------|<-- ack(seq=1) ------------------------------------|
  |<-- evt terminal/output (16~25ms 合批) -----|<-- output(seq, data) -----------------------------|
  |                                            |                                                   |
  | [情况A: 用户点返回/收起]                    |                                                   |
  |-- terminal/detach(attachId) -------------->| abort attach & retain 流（不调用 close） --------->| (shell 进程继续存活)
  |                                            |                                                   |
  | [情况B: 手机断网 / 撤权 / 切机]             |                                                   |
  |   (连接关闭或策略变化)                      | peer.dispose() 立即中止该连接全部流 -------------->| (shell 进程继续存活，
  |<-- evt terminal/closed(revoked) [若仍可达] |                                                   |  按宿主空闲策略保守回收)
  |                                            |                                                   |
  | [情况C: 用户确认关闭终端]                   |                                                   |
  |-- terminal/close(sessionId, termId) ------>| 复核授权 -> invoke("terminal/close") ------------->| (终止 PTY 进程树)
```

---

## 6. App 层设计（`apps/mobile`）

### 6.1 架构与模块划分

| 位置 | 职责 |
| --- | --- |
| `apps/mobile/src/store/terminal.ts`（新增，纯 TS 无 RN 依赖） | `TerminalControllerStore`：连接作用域隔离（`scopeKey`）、终端列表与多标签状态、活跃 `attachId`、单调输入序号、未确认窗口、Agent 接管/交还状态机、断线与撤权锁定，支持 `node --test` 完整单测 |
| `apps/mobile/src/theme/terminal-themes.ts`（新增） | 5 套终端外观预设（`follow-app` / `oled-dark` / `tokyo-slate` / `warm-light` / `forest-ink`）、3 档字号（`compact` 11.5px / `standard` 13px / `comfortable` 14.5px）、3 种光标样式（`block` / `bar` / `underline`）及对应工具栏/按键条语义色 |
| `apps/mobile/src/theme/ThemeProvider.tsx` & `types.ts` | 扩展本机外观设置持久化字段：`terminalTheme`、`terminalFontSize`、`terminalCursorStyle`，提供读写 setter |
| `apps/mobile/src/screens/SettingsScreen.tsx` | 在「外观与显示」页新增 `终端样式` 分组（实时 4 行终端预览卡 + 配色预设单选 + 字号分段 + 光标样式分段） |
| `apps/mobile/tools/build-terminal.mjs`（新增，参照 `build-preview.mjs`） | 使用 esbuild 将 `@xterm/xterm`、`@xterm/addon-fit`、CSS 与通信桥接脚本离线打包为 `apps/mobile/src/terminal/terminal.generated.ts`，零外网请求、兼容 Android WebView |
| `apps/mobile/src/ui/codex/TerminalModal.tsx`（新增） | 全屏终端交互容器：极简顶栏（返回收起 / 标题与目录 / 右侧最多两个 44dp 按钮：`+` 新建选 Shell 与 `⋯` 终端操作面板）、多终端标签条、单槽边缘状态横幅（Agent 控制态 / 只读接管态 / 断线重连态 / 撤权不可操作态）、WebView 终端画布、双输入模式（直连按键 + 可切换命令行胶囊条）与哑光快捷辅助键栏 |
| `apps/mobile/src/screens/PlatformChatScreen.tsx` | 在右上角 `sheet === "session"` 工具面板插入「终端」入口行；接入 `TerminalModal`（复用当前 `PlatformBusinessStore` 适配器） |
| `apps/mobile/src/personal/WorkbenchView.tsx` & `workbench.ts` | 个人直连会话右上角新增工具/终端入口；接入同一 `TerminalModal`（注入个人直连 transport 适配器） |

### 6.2 终端渲染器与移动端输入设计

1. **离线 `xterm.js` + `WebView`**：
   - 与 DSH 宿主 `@xterm/headless` + `SerializeAddon` 完全同源，天然支持 ANSI 256/TrueColor 色彩、进度条回写（`\r`）、光标定位、备用屏（`vim` / `htop` / `tmux` / `less` / `fzf`）。
   - WebView 配置 `originWhitelist={["*"]}`、`allowFileAccess={false}`、`domStorageEnabled={false}`、严格 CSP（`default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'`），双向通信全部校验本次挂载的随机 `nonce`。
   - **区分用户按键与终端协议应答**：WebView 侧遵循 DSH 官方 Client 策略，仅在键盘、粘贴、IME、快捷按键条或命令行输入条触发后的短窗口内把 `onData` 标记为 `typed: true`；终端自动回复的 DA/DSR/焦点/滚轮序列强制 `typed: false`，防止观看 Agent 终端时误抢占控制权。
2. **双输入模式（解决 Android 中文输入法兼容痛点）**：
   - **直连模式（默认）**：直接聚焦 xterm 接收按键，适合日常命令、Tab 补全、方向键历史翻阅与 TUI 操作。
   - **命令行输入条模式（一键切换）**：在快捷按键条上方展开原生 `TextInput`，支持中文 IME 拼音选词、整段粘贴与光标编辑，点「发送」自动附带 `\r`（支持可选「仅发送不回车」），发送完不丢焦点，特别适合在手机上输入较长命令或含中文参数的命令。
3. **移动端快捷按键条**（始终贴合键盘上方，独立触控区 ≥ 44dp）：
   - 第一行高频按键：`Esc`、`Tab`、`Ctrl`（粘滞开关，激活后下一次按键自动转控制码，如 `Ctrl` + `C` / `D` / `Z` / `L`）、`↑`、`↓`、`←`、`→`、`Ctrl+C`、`Ctrl+D`、粘贴、切换命令行输入条、快捷字号/样式。
4. **明确区分「收起」与「关闭」**：
   - 顶栏左上角「返回」或系统返回键：仅 `detach` 并收起弹窗，**保留电脑上的终端进程与上下文**，并在会话工具面板的「终端」行保留运行计数；再次打开即刻恢复快照。
   - 顶栏或标签内「关闭终端」：弹出二次确认（注明将终止当前 shell 及运行中进程），确认后调用 `terminal/close`。

### 6.3 关键状态横幅与异常处理（严格满足验收标准）

| 状态 | 界面表现 | 输入行为 | 可执行动作 |
| --- | --- | --- | --- |
| Agent 控制中 | 蓝紫轻量条：「Agent 正在控制（沙箱：workspace-write）· 输入任意内容即可接管」 | 允许输入，首次 `typed: true` 触发接管 | 观看实时输出 / 直接输入接管 |
| 本人已接管 Agent 终端 | 琥珀轻量条：「你已接管此 Agent 终端」 | 正常读写 | 右侧「交还给 Agent」按钮（遇 `needs-confirmation` 弹二次确认） |
| 多端抢占只读 | 灰色轻量条：「已在其他窗口控制，当前只读」 | 禁用发送与 resize，保留实时画面 | 右侧「接管输入」按钮（重新 `attach` 拿回 `writable`） |
| 连接已断开 | 琥珀警示条：「连接已断开 · 不可操作，电脑端进程仍保留」 | 立即禁用输入与按键条，清空未确认队列，保留末帧只读屏幕 | 右侧「重新连接」按钮（重连后由宿主发 `snapshot` 刷新） |
| 授权撤销 / 不可用 | 红色警示条：「授权已撤销或会话不可用 · 不可操作」 | 永久锁定输入，不提供重连 | 仅允许返回关闭页面 |
| 进程已退出 | 中性状态条：「进程已退出（退出码 0）」 | 禁用输入，保留末尾滚屏内容供查阅/复制 | 「关闭标签」或「新建终端」 |

### 6.4 外观设置「终端样式」规格

在 [SettingsScreen.tsx](../../apps/mobile/src/screens/SettingsScreen.tsx#L500-L520) 的「外观与显示」中新增 `终端样式` 分组，5 套预设色板如下：

| 预设 ID | 显示名 | 背景色 | 主文字色 | 强调/光标色 | 适用场景 |
| --- | --- | --- | --- | --- | --- |
| `follow-app` | 跟随应用（默认） | 浅 `#F8F9FB` / 深 `#16181F` | 浅 `#171A24` / 深 `#F1F2F7` | 浅 `#405CC5` / 深 `#7B9BFF` | 与 Cetus 浅/深主题浑然一体 |
| `oled-dark` | 极夜黑 | `#08090C` | `#F3F5FA` | `#6ED5AD` | 高对比度、OLED 省电、突出 ANSI 色彩 |
| `tokyo-slate` | 深蓝夜 | `#1A1B26` | `#C0CAF5` | `#7AA2F7` | 夜间长时间查看日志与编译输出 |
| `warm-light` | 暖纸浅 | `#FDF6E3` | `#3B444B` | `#268BD2` | 白天/户外强光高可读性 |
| `forest-ink` | 松影绿 | `#0E1713` | `#CBEBD9` | `#5CD699` | 深松墨底，柔光经典风格 |

---

## 7. 交互原型说明

同步输出离线交互原型 `Cetus-Terminal-Prototype.html`（位于仓库根目录，零外网依赖，直接用浏览器打开即可点击体验）。原型包含以下可交互演练路径：

1. **双通道切换**：顶部演示控制台可切换「托管工作台（`/mobile/v3`）」与「个人直连（CET-078）」，分别验证右上角工具入口。
2. **终端全功能模拟**：打开会话内终端 → 体验真实可敲命令（支持 `help`、`ls`、`pwd`、`git status`、`pnpm test`、`export K=V`、`echo $K`、`clear`、`exit` 等）→ 新建多标签（选 `zsh` / `bash`）→ 测试「收起保留进程」与「关闭终端确认」。
3. **双输入模式与快捷键**：切换「直连模式」与「命令行输入条模式」，试用 `Ctrl` 粘滞键、`Ctrl+C`、`Tab` 补全与方向键历史。
4. **Agent 终端协同**：切到 `Agent Build` 标签 → 观察 Agent 输出与沙箱标牌 → 输入内容自动接管控制权 → 点「交还给 Agent」触发 `needs-confirmation` 二次确认流。
5. **异常与防串机演练**：一键模拟「Web 端抢占只读」「网络断开（不可操作 + 重连恢复）」「撤权锁定」「切换电脑（清空并隔离状态）」。
6. **外观设置实时联动**：在右侧或页面内切入「外观与显示 → 终端样式」，实时切换 5 套配色、3 档字号、3 种光标样式，并即时反映到终端画面。

> 原型仅供产品与交互审阅确认，正式交付物严格按 React Native + 离线打包 `xterm.js` 实现，不把演示页直接嵌入产品。

---

## 8. 分期实施计划与独立验收清单

### 8.1 实施分期

1. **Phase 1：共享协议与 Bridge（含隔离宿主集成测试）**
   - `packages/mobile-protocol`：实现 `terminal.ts`、更新 `constants.ts` / `methods.ts` / `personal-rpc.ts`，补齐编解码、边界与拒绝单测；运行 `pnpm test:protocol`。
   - `packages/dsh-mobile-bridge`：实现 `terminal.ts`、接入 `bridge-rpc-extensions.ts` 与 `personal-workbench.ts`；在隔离 RC1 宿主上完成单元测试与真实 PTY 集成测试（输出合批、大快照分片、重连保活、Agent 接管/交还、多端抢占、撤权瞬断）；运行 `pnpm build:bridge && pnpm typecheck:bridge && pnpm test:bridge`。
2. **Phase 2：App 终端组件、双入口与外观样式**
   - 引入 `@xterm/xterm` 与 `@xterm/addon-fit` 并通过 `tools/build-terminal.mjs` 离线打包，核查根 [pnpm-workspace.yaml](../../pnpm-workspace.yaml) 构建脚本白名单（纯 JS 包无 postinstall）。
   - 实现 `store/terminal.ts`、`theme/terminal-themes.ts`、`TerminalModal.tsx`、外观设置「终端样式」及托管/个人直连双入口。
   - 运行 `pnpm typecheck:app && pnpm test:app && pnpm --filter @dsh-mobile/mobile export:android && pnpm verify`。
3. **Phase 3：文档同步与 Android 真机 + DSH 宿主实联验收**
   - 按 [文档维护约定](../documentation.md) 更新 [protocol.md](../shared/protocol.md)、[security.md](../shared/security.md)、[compatibility.md](../shared/compatibility.md)、[feature-matrix.md](../shared/feature-matrix.md)、[usage.md](../app/usage.md)、[ui-style.md](../app/ui-style.md) 及对应模块 CHANGELOG。
   - 构建签名 APK 安装至 Android 真机，与运行 DSH `0.4.0-rc.1` 的真实电脑联调，逐项核销下表验收清单。

### 8.2 独立验收清单（Check List）

#### 核心功能与上下文（对应原卡标准 1 & 2）
- [ ] 托管工作台独占连接下，会话右上角工具面板显示「终端」入口；共享实例、非所有者及旧宿主/无终端控制器宿主自动隐藏入口且无报错。
- [ ] 个人直连（CET-078）已授权会话右上角显示「终端」入口，点击可正常列出并打开该会话终端。
- [ ] 新建终端支持选择宿主已探测的 Shell（默认选中宿主默认 Shell），启动目录与当前会话工作目录一致。
- [ ] 输入常规命令（如 `ls -la`、`git status`、`pnpm test`）可流畅查看连续 ANSI 彩色输出；运行高频输出命令时界面不卡死、不丢连接。
- [ ] 同一终端内执行 `cd`、`export VAR=123` 后继续输入后续命令，或收起终端页后重新打开，当前目录、环境变量与历史屏幕内容保持一致。
- [ ] 支持同一会话下多终端标签切换（最多 8 个），超出上限时明确提示关闭闲置终端；显式关闭终端需二次确认并真实终止宿主机进程。

#### Agent 终端协同与多端并发
- [ ] 会话内存在 Agent 打开的终端时，列表与标签明确标注 `Agent`、沙箱模式与当前控制权。
- [ ] 仅打开观看 Agent 终端时不会误抢占控制权（终端协议自动应答不触发 `typed: true`）；用户主动输入后立即接管并切换为本人控制。
- [ ] 接管后点「交还给 Agent」：前台为 shell 时直接交还成功；前台为交互程序（如 `cat` / `vim`）时弹出二次确认，确认后交还成功。
- [ ] 电脑端 DSH Web 同时打开同一终端并抢占输入权后，手机端保持实时只读画面并显示「当前只读 · 接管输入」，点按可重新取回写权。

#### 断线、撤权与防串机（对应原卡标准 3 & 4）
- [ ] 切飞行模式/断网后，终端立即提示「连接已断开 · 不可操作」，禁用输入与快捷键，保留末帧只读内容；断线瞬间未确认的输入绝不自动重放；恢复网络重连后拉取最新快照可继续操作原进程。
- [ ] 在 Gateway 或电脑端撤权后，Bridge 立即中止终端流，App 锁定终端并提示不可操作，不再接受任何输入。
- [ ] 在 App 内切换另一台电脑或切换另一会话后，原终端状态完全清理，输入与迟到帧绝不串到其他电脑或会话。

#### 移动端输入与外观样式
- [ ] 「直连模式」与「命令行输入条模式」切换顺畅，中文输入法输入与长命令粘贴无乱码；快捷按键条（`Esc`、`Tab`、`Ctrl` 粘滞、`↑↓←→`、`Ctrl+C`、`Ctrl+D`）在真机软键盘弹出时布局无遮挡。
- [ ] 在「设置 → 外观与显示 → 终端样式」中可实时预览并切换 5 套配色预设、3 档字号与 3 种光标样式；切换字号后宿主 PTY 自动收到新的 `cols × rows` 并正确重排换行。
- [ ] 外观偏好重开 App 后持久保留，且托管工作台与个人直连终端样式一致。
