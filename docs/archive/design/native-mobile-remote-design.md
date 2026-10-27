# DSH 原生手机远程控制：架构方案与实现路线

> 文档状态：历史归档（2026-10-27 整理）。正文保留原记录时点的方案、结论与验证范围；其中“当前”“未实施”和待办不代表现状。当前入口见[文档中心](../../README.md)，功能状态见[现状表](../../shared/feature-matrix.md)。

> 目标：做一个**真正的原生 App**（当前只做 Android；iOS 暂不排期），远程操控跑在自己电脑上的 DSH（DeepSeek Harness），
> 支持**多台已绑定/已登录设备之间切换**，体验对标 ChatGPT / Grok 手机 App；而不是像
> `dsh-pocket` 那样在手机浏览器里打开 DSH 的 Web UI。
>
> 本文基于本机安装的 DSH `0.2.1-rc.2` 的类型声明与编译产物逐条核实（见
> [implementation-facts.md](../../shared/implementation-facts.md)，含包名与行号）。**实现时以该版本源码为准**；
> 版本不同先按 facts 文档复核，再改映射。
>
> P3 公网接入（自托管 Gateway、纯 IP、自签 pin）见 [p3-selfhost-gateway.md](./p3-selfhost-gateway.md)。
> 协议级细节（帧格式、认证、流状态、错误码、吊销）见 [protocol.md](../../shared/protocol.md)；
> 安全模型与信任边界见 [security.md](./security-v1-draft.md)。

---

## 0. TL;DR

**推荐架构（目标态）＝「原生 App + 窄协议 Host 插件 + Gateway 中转」三件套：**

```
┌─────────────┐   WSS（外网主路径，P3）   ┌──────────┐  outbound WSS  ┌─────────────────────┐
│  手机 App   │ ⇄ Gateway（presence/配对）⇄ │ 电脑端    │ ⇄ mobile/v1 ⇄ │ DSH 进程            │
│ Expo / RN   │  局域网直连（P1/P2，TLS）   │ Worker   │               │ Host 插件 bridge     │
└─────────────┘        ↓                   └──────────┘               │ ctx.sessionController│
        └────────────── 直连 bridge 的 LAN 监听器 ──────────────────────→│ ctx.userQuestions    │
                                                                        │ 官方 $events（内部） │
                                                                        └─────────────────────┘
```

- **传输**：Gateway 只做**帧转发 + 配对/presence/推送**，不解析会话内容；电脑主动外连，不需要公网 IP。
  局域网场景手机直连电脑端 bridge 的 TLS 监听器，同一套 `mobile/v1` 帧。
- **协议**：`mobile/v1`（JSON 帧 + 请求/响应 + 会话事件流），由 DSH **Host 插件**实现；
  业务方法白名单映射到 **`ctx.sessionController`**（不是 `ctx.sessions`），交互复用 DSH 官方
  `$events` 的 owner client 分发，不把整个 Web API 暴露给手机。
- **认证（无账号）**：电脑生成一次性配对码，手机扫码/手填建立绑定；设备持有 **Ed25519 设备密钥 +
  主机签名的绑定证书**，每台电脑一条 binding，可逐条/整机吊销；账号体系留作远期。
- **多设备**：App 内「电脑列表 + 在线状态（presence）+ 当前电脑切换」，每台电脑各有自己的会话列表。
- **推送**：需要人决策的事件（审批/提问）经 Gateway → **小米推送（Mi Push）**，点通知进 App 处理；
  首版不做通知内直接作答。
- **可靠性与鉴权前移**：断线恢复、请求幂等、审批/提问多端竞争、设备吊销从「后置」提前到 **P1 原型**
  与 **P2 App** 的核心闭环；首版恢复采用 **snapshot-first + 历史分页 + assistant baseline**，
  不承诺官方不存在的 `lastSeq` 增量。

**关键判断：**

1. 不要把 DSH Web 客户端协议整体透传给手机：它是浏览器 UI 协议（owner 全权限、按 authority 绑定的 cookie、
   投影/UI 事件很重），对手机既过大又不可吊销。
2. **但业务语义必须对齐官方**：`sessionController` 的 list/prompt/follow/page/cancel 与 `$events` 的
   审批/提问就是稳定缝；Host 插件只做「鉴权 + 白名单 + 事件适配 + 内部 owner 客户端」。
3. 「多设备切换」是两层：**手机 → 电脑 → 会话**（切换层）与 **电脑 → 已配对手机**（权限/吊销层），
   不要混成一个平面。
4. 本机版本缺的是产品层（配对/设备身份/吊销、多主机、推送、后台、缓存），协议层基本齐全；
   ⇒ 主要工作在 Host 插件 + Gateway + App。
5. **P0 只证明协议事实**：Node 客户端能换 cookie、发 RPC、建立 `$events`、打开空闲会话 snapshot；
   它没有证明 Android/Hermes、真实 token 流、审批/提问、断线恢复、多端竞争（见 §7.1 与 p0 报告）。

---

## 1. 目标与边界

### 1.1 要做的事

| 能力 | 说明 |
|---|---|
| 原生 App | Android 原生 App（本轮）；独立 App（非浏览器/PWA/WebView 套壳为终态）；iOS 暂缓 |
| 远程连接 | 手机在 4G/公司网也能连到家里/公司电脑上的 DSH（P3）；局域网直连（P1/P2） |
| 设备绑定 | 每台电脑=一个绑定设备；扫码/手填一次性配对（无账号） |
| 多设备切换 | App 内切换当前操控的电脑；显示在线/离线、最后活跃；各设备会话独立 |
| 移动端会话 | 会话列表、流式对话、工具/审批卡片、创建会话、取消/追问、附件（附件 P4） |
| 交互审批 | approval / user-questions 推送 + 在手机上同意/拒绝/回答 |
| 安全 | 设备级凭据可吊销、最小 API 面、传输加密、可审计；E2EE 明确后置 |

### 1.2 明确不做（第一版）

- 不做 DSH Web UI 的完整原生复刻（终端、插件市场、设置面板等桌面向功能不搬）。
- 不做「云端跑 DSH」的 SaaS。
- 不追求多用户协作/组织权限；先做单人多设备。
- **首版不做账号体系/用户中心**：换机或重装需重新逐台配对（远期恢复码/账号另议）。
- **v1 不做端到端加密**：Gateway 是可信中继，能看到会话内容；「不存内容」是保留策略，不是密码学保证。

### 1.3 非功能与验收基线

- 断网/切网/后台恢复后不丢最终消息、不重复渲染；临时流与最终消息能正确结算。
- 电脑休眠/DSH 重启后，App 能自动重连并解释「设备离线 / 交互已失效」。
- 审批推送端到端延迟目标 < 5s（正常网络，P3）。
- 凭据只存手机 Keystore；Gateway 不持久化会话内容。
- 所有「可靠性/鉴权」验收以**可复现的测试记录**为准，不以代码写完为准（见 §7.2）。

---

## 2. 现状盘点

### 2.1 DSH 已经提供了什么（本机 0.2.1-rc.2 核实）

> 详细行号与签名见 [implementation-facts.md](../../shared/implementation-facts.md) §A–§D。这里只列影响架构的事实。

#### 会话业务入口

- **`ctx.sessionController`**（`@deepseek-ai/dsh-api-session-controller`）是真正的业务 API：
  `list`（读持久化列表，不 resume Agent）、`search`、`create`、`rename`、`fork`、`prompt`、`cancel`、
  `page`、`follow`、`projections`、`control`、`selectModel`/`modelCatalog`、`attachment`、`updateQueue` 等。
- **`ctx.sessions`**（`@deepseek-ai/dsh-session`）只是进程内 live SessionStore：`create/prepare/enter/announce/
  flush/get/list/fork`；`list()` 只返回 live 会话，**不实现持久化**、没有搜索/发消息/跟进/历史分页。
  ⇒ Host 插件不得在 `ctx.sessions` 上重造 Agent 生命周期。

#### 持久会话事件

- 会话日志是 append-only 事件，`seq` 连续；`session/follow` 打开时给**快照**（`header/cursor/records/
  hasMore/projections/assistantStream?`），之后只发 `cursor+1` 起的连续事件；跳号直接失败，不自动修补。
- 历史分页是 `session/page {throughSeq, beforeSeq?, maxMessages?, turnWindow?}`；`throughSeq` 来自 follow
  打开帧的 `cursor`。
- **`session/follow` 没有 `lastSeq` 参数**；官方没有「按 lastSeq 增量补发」的现成能力。
- `session/control` 每代先发一次全局 `baseline`（只含 live 会话 projections），再发 `projection` 增量。

#### 临时 token 流（assistant-stream）

- 与持久事件**分开**：`assistant-stream` 帧带 `attemptId`、`revision`、`index`（chunk 是 dense 0-based，
  `end.index` 是 chunk 总数）；回合结算时 `end {outcome:{kind:'committed', eventType, seq} | {kind:'abandoned'}}`；
  持久结算事件是 `assistant/message` / `assistant/attempt`。
- 重连快照可带 `assistantStream` baseline（`revision` + `activeAttempt{attemptId, nextIndex, stream}`）。
  **`revision` 是按帧递增的流序号**：baseline 之后每帧必须 +1；跳号/回退才是不一致。chunk index 缺号、
  `end.index` 不等于 chunk 总数、或 settlement 关联失败时，官方 Web 客户端才 **rebaseline**（重新拉快照）。
- 持久 settlement 事件不带 `attemptId`：官方客户端用 `surfaceOp:append` + `seq > startedAfterSeq` +
  `turn/step` 匹配；成功消息的临时行保留到 `step/end` 才退休，interrupted/failed/abandoned 立即退休。
- ⇒ 手机端不能用一个「按 seq 幂等合并」覆盖全部流，必须实现「持久事件 / 临时流 / 快照」三态机。

#### 人机交互（审批与提问）

- 审批 `approval/request`、提问 `user-questions/request` 都是 Cordis **waterfall**（串行监听器，`next()` 才继续）。
- 远端分发由 `dsh-api-remotes` 转成 `$events` 的 `waterfall` 帧，发给所有 `interactions=answer` 的 **owner**
  client；**第一个 `{kind:'result'}` 结算，其余 client 收到 `cancel` 帧**。
  - 审批同意：`{kind:'result', value:'allowed-once'}`；拒批：`{kind:'result', value:'rejected'}`；
  - 提问回答：`{kind:'result', value:{answers:[{id, selected, custom?}]}}`；
  - 传输层 `{kind:'rejected', error}` 表示 listener 异常，**不是用户拒批**；
  - `cancelled` / `unavailable` 是 Host 侧结果，不是手机能直接发送的 wire 值。
- **新 owner `$events` 连接会收到仍未结算的 live pending 重投**（普通 emit 事件不重放）。
- pending 只是 Gateway 进程内状态：client 断开不取消（可重投）；request signal abort、Agent Context 释放、
  DSH 重启会失效。
- 审批审计事件 `approval/asked/decided` 的 `ApprovalRequestId` 与 Gateway `eventId` 是两套身份，**不能拿
  审计 ID 直接答复**；bridge 必须维护自己的 pendingId ↔ (clientId,eventId) 映射。
- 提问有两条路径：`open` 走当前 waterfall；`continued` 只能 `userQuestions.answer(agent, callId, answers)`
  （steer 一条 `user-question-reply` 用户消息），不能回复旧 waterfall。timed 问题靠 `attachWait` 认领，
  无人认领到点变 `continued`。
- 投影 `userQuestions`（follow 快照 / `session/projections`）给出 active/settled，**后台/重开后仍可恢复待答问题**。

#### 认证与传输

- `dsh web` 打印带一次性 launch token 的 URL；浏览器换 **v1 cookie**（30 天、authority 绑定、共享
  `browserPeer`、owner 全权限）；`/connect?token=...&interactions=answer` 换 **v2 API operator** cookie
  （独立 owner Peer，**与单条 socket 生命周期绑定**，socket 关即失效）。
- 不接受 `Authorization: Bearer`，没有 logout/吊销/设备身份；**官方没有配对/设备注册/推送 token 实现**。
- 官方 Web server 可以绑定**具体的 LAN IP**（拒绝 0.0.0.0/::），但暴露的是 owner 全权限 Web API；
  手机产品化不能直接用它（见 §4.6）。
- 信任围栏：loopback / 监听器 bind IP / `trustedHosts`；`Sec-Fetch-Site: cross-site` 拒绝；
  原生客户端可以不带 `Origin`。
- Host 插件可拿到 `ctx.webServer.getOrigin()`、`ctx.connection.authenticatedUrl(baseUrl)`、
  `ctx.connection.createPeer(...)`；这为「bridge 在进程内起一个 loopback 官方 owner 客户端」提供了入口
  （✅ P1 已运行验证：插件内 loopback owner 客户端跑通审批/提问，见 [p1-bridge-report.md](../reports/p1-bridge-report.md)）。

#### 客户端 UI

- Web UI 是 Cordis 客户端插件树 + React DOM；React DOM 组件不能直接复用到 React Native。
- 协议层不依赖 DOM；官方有 Node 客户端，但依赖 cordis/schemastery，**不能直接跑在 Hermes**，
  App 侧需自写薄客户端（`packages/mobile-protocol`）。

### 2.2 社区先例（重要，能少走很多路）

| 项目 | 形态 | 与目标的关系 | 许可/状态 |
|---|---|---|---|
| [shaobeichen/dsh-pocket](https://github.com/shaobeichen/dsh-pocket) | DSH 插件：反向代理 + 二维码 + cloudflared + 移动端 Web 布局 | 就是「浏览器方案」，**反面参照** | GPL-2.0，活跃 |
| [monster-echo/deepseek-harness-pocket（掌鲸）](https://github.com/monster-echo/deepseek-harness-pocket) | 电脑端 Worker(Tauri 托盘) + **Expo/RN 原生 App** + 加密 Gateway 中转；`mobile/v1` 协议 | **同构参考**；但仓库无 LICENSE，只可读架构 | 无 LICENSE，低维护 |
| [ds-hu/dsh-pocket-oauth](https://github.com/ds-hu/dsh-pocket-oauth) | 单端口 + OAuth + 自建隧道 | 浏览器方案变体 | 开源 |
| [thinkmoon/dsh-remote-ui-gateway](https://github.com/thinkmoon/dsh-remote-ui-gateway) | 独立网关：cookie/HMAC/WS 字节管道 | 网关工程细节参考（浏览器向） | 开源 |
| [zhu1090093659/dsh-web-ui](https://github.com/zhu1090093659/dsh-web-ui) | 二维码限时配对、设备列表、CF Worker 中继 | 配对/设备列表 UX 参考；也暴露官方无吊销钩子的坑 | 开源 |
| [BotonJ/dsh-remote-link](https://github.com/BotonJ/dsh-remote-link) | 配对挑战（HMAC proof）+ 设备 cookie + 恢复码 + 离线推送 | 配对/保活/推送踩坑参考 | 开源 |

**结论**：分层/协议/里程碑可参考已有实现；代码许可要自己处理。真正的差异化是**多设备切换的产品化、
审批推送体验、与官方 DSH 的安全模型**。

---

## 3. 架构选型

### 方案 A：WebView/Capacitor 套壳（不推荐作为终态）

复用 DSH Web UI + 隧道，叠推送/扫码。**优点**：最快验证；**缺点**：仍是浏览器，UI/后台/通知受限。
只建议作为临时验证。

### 方案 B：原生 App 直连官方协议（隧道透传 `/api` + `/api/remote.mux`）

App 用原生 HTTP/WS 实现官方协议，不改 DSH。**优点**：改动最小、功能全对等。**缺点**：owner 全权限、
无设备吊销/logout、v2 凭据与单 socket 绑定、暴露整个 Web API（终端/设置/插件管理）、协议重。
适合**个人极简验证**，不适合产品架构。

### 方案 C：原生 App + 窄协议 Host 插件 + Gateway 中转（**推荐**）

```
App ⇄(WSS)⇄ Gateway ⇄(outbound WSS)⇄ Worker ⇄(in-process)⇄ DSH Host 插件 ⇄ ctx.sessionController / ctx.userQuestions
                    局域网时：App ⇄(TLS)⇄ Host 插件 LAN 监听器
```

- Host 插件在 DSH 进程内运行（Web profile 插件），只暴露 `mobile/v1` 白名单；
- Gateway 是「可替换的哑中转」：帧转发 + presence + 配对 + 推送；
- Worker = 插件内的 uplink 连接器（首期内嵌；托盘/独立守护进程后置）；
- App 用 Expo/RN，只依赖协议包。
  **优点**：安全面可控、设备级凭据、协议轻、推送/多设备可做、与 DSH 核心解耦；
  **缺点**：Host/Gateway/App 三块都要写。**这是本文推荐路线。**

### 方案 D：云端 DSH + 账号体系（ChatGPT 式终局）

适合团队/商业化，需要云资源/计费/隔离/合规；个人自用不必。

### 分期（与 §7 一致）

```
P0  协议事实验证（已完成，范围有限，见 p0 报告）
P1  Host 适配原型：bridge 插件 + LAN 设备鉴权 + 断线恢复/幂等/审批提问竞争（Node 测试客户端闭环）
P2  Android App LAN MVP：真人可用的聊天 + 审批 + 配对/切换基础
P3  自托管 Gateway：4G、多电脑切换、小米推送、吊销闭环、网关重启恢复
P4  增强：搜索/fork、E2EE、托盘/自启、上架（附件 S14/S15 已于 2026-10-21 提前实现）
```

---

## 4. 推荐架构详解（方案 C）

### 4.1 组件与职责

| 组件 | 职责 | 技术建议 |
|---|---|---|
| **Host 插件** `packages/dsh-mobile-bridge` | `mobile/v1` 服务端：LAN TLS 监听、配对/设备注册、会话适配（`ctx.sessionController`）、事件流、审批/提问转发、内部 loopback 官方 owner 客户端、设备吊销 | TS + Cordis；peerDeps `@deepseek-ai/dsh-*` |
| **Worker / uplink**（首期内嵌插件） | 主动连 Gateway；本机 enroll；presence 上报；开机自启/托盘后置 | 先插件内；后 Tauri 2 / `dshc` |
| **Gateway** | 单用户自托管：worker enrollment、配对、presence、帧转发、推送、限流；**无账号** | **Node.js 单进程 + SQLite（主方案，纯公网 IP + 自签 pin）**；备选 Cloudflare Workers + DO + D1 |
| **手机 App** `apps/mobile` | 原生 UI、电脑列表/切换、会话聊天、审批/提问、推送、安全存储 | Expo/RN + TS；见 §5 |
| **协议包** `packages/mobile-protocol` | 全系统唯一协议真相源（类型、codec、版本协商、错误码） | 纯 TS，不依赖 Node/DOM |

### 4.2 `mobile/v1` 总览与真实接口映射

> 完整帧定义、状态机、错误码见 [protocol.md](../../shared/protocol.md)。这里只固定架构级语义。

**原则**：信封/流模型对齐官方语义，但只暴露手机需要的方法；不把 `session/follow` 的原始投影/UI 事件
整包透传，由 bridge 做裁剪与聚合。LAN 与 Gateway 使用**同一套 `mobile/v1` 帧**，Gateway 只附加路由/鉴权上下文。

**最小方法映射（P1/P2）**

> 规范名统一用斜杠形式（与 DSH RPC 命名一致）；完整帧/错误码/状态机见 [protocol.md](../../shared/protocol.md)。

| mobile/v1 | DSH 真实接口 | 语义/注意 |
|---|---|---|
| `host/info` | bridge 元信息 | 版本/能力/limits/authEpoch |
| `session/list` | `sessionController.list({}, signal)` | 含持久化未激活会话；返回 `agentAvailable/running/blank/updatedAt/...`；bridge 附派生 `workspaceId` 并按可见性口径过滤 |
| `workspace/list`【P3】 | `ctx.workspaceRegistry.list()`（同步内存投影） | 工作区分类/筛选的数据源；**非流式**；依据 `implementation-facts.md` §L6 |
| `session/search` | `sessionController.search({query}, signal)` | P4；不 resume Agent |
| `session/create` | `sessionController.create(request)` | `{workspaceId? \| cwd?, sessionId?, agentPreset?}`；`workspaceId`/`cwd` **互斥**；**不自动重试**（无幂等键）；归属创建后不可变更（§L1/L3） |
| `session/rename` | `sessionController.rename(request)` | 不自动重试 |
| `session/fork` | `sessionController.fork(request)` | 不自动重试 |
| `session/history` | `sessionController.page({address, throughSeq, beforeSeq?, maxMessages?, turnWindow?})` | `throughSeq` 来自订阅打开帧 |
| `session/subscribe` | `sessionController.follow({address, assistantStream:true, maxMessages?, turnWindow?}, signal)` | 首帧 snapshot；之后 `event`/`assistant`；无 lastSeq |
| `session/send` | `sessionController.prompt({requestId, sessionId, mode, content, clientTimeZone?})` | **`requestId` 必填且幂等**；`mode:'queue'|'steer'` |
| `session/stop` | `sessionController.cancel({sessionId})` | 只取消当前回合 |
| `session/queueUpdate` | `sessionController.updateQueue(...)` | P4（edit/remove/steer） |
| `session/projections` | `sessionController.projections({sessionId})` | 精确投影（含 `userQuestions`） |
| `pending/list` | bridge 注册表 + `userQuestions` 投影 | 后台/重开后恢复待处理交互 |
| `approval/respond` | **内部 owner 客户端的 `$events/result`** | `value` 只允许 `'allowed-once' \| 'rejected'` |
| `question/respond` | `open`：内部 `$events/result`；`continued`：`ctx.userQuestions.answer(agent, callId, answers)` | 不能拿旧 waterfall 回复 continued |
| `pair/*` / `devices/*` | bridge 自有配对/设备管理 | P1 LAN；P3 由 Gateway 辅助 |
| `push/register` | Gateway HTTP（P3） | 小米 regId |

**不做**：终端、设置、插件管理、任意文件系统浏览（第一版）。后续如开放，按方法级 role 白名单逐步放。

**状态模型（必须分开）**

| 类别 | 标识 | 生命周期 | 恢复方式 |
|---|---|---|---|
| 持久会话事件 | `seq`（连续） | 持久化、跨进程 | 重开 follow 拿 snapshot + `page` 补历史 |
| 临时 assistant 流 | `attemptId` + `revision`（按帧 +1）+ `index` | 进程内；dispose/abandon 即失效 | 快照 `assistantStream` baseline 重建；index 缺口/revision 跳号 → 重新 subscribe |
| pending 交互 | bridge `pendingId`（每次「发生」一个；内部映射 `eventId`，`clientId` 随连接代变） | 进程内 Gateway pending；手机断开仍可重投 | 重连后从 pending 快照/重投帧恢复；DSH 重启后失效并解释 |
| 列表/投影 | `asOfSeq`/`seq` | 持久化投影 | 重新 list/projections；不叠加旧缓存做权限判断 |

**断线恢复（首版，不做 lastSeq）**

1. 手机重连并完成认证后，先拉 `pending` 快照与会话列表；
2. 对每个打开的会话重新 `subscribe`：收到新 `snapshot`（`cursor/records/hasMore/projections/assistantStream`）；
3. 若本地已有旧消息：**以新快照为准替换窗口**，用 `history` 向前补旧页；不按旧 `lastSeq` 拼增量；
4. assistant 流按 baseline 重建；后续 chunk 的 `index` 不连续、或 revision 跳号/回退 → 重新订阅；
5. 收到 `end.committed{eventType,seq}` 后，等匹配的持久事件到达再替换临时行（成功行保留到 step/end）；`abandoned` 立即丢弃；
6. 手机后台/进程退出再打开也走同一流程；pending 以 bridge/投影为准，旧落盘卡片若无对应 pending 则标失效。

### 4.3 Host 插件与 DSH 适配

#### 4.3.1 会话适配

- 一律使用 `ctx.sessionController`；不碰 `ctx.sessions` 的业务生命周期。
- 列表合并 `list()` 的持久化行；不额外缓存做权限判断。
- `follow` 每个 `(device, session)` 订阅一条 Host 流；bridge 负责：
  - 事件**不得跳 seq**，也不得裁剪结构性字段（`type/seq/time/surfaceOp/sourceEventSeqs` 及驱动消息归属的
    `data`）；不认识的类型也原样下发（仅长叶子可截断并标记），由手机 reducer 处理；
    **v1 不做聊天消息 DTO 化**，展示契约与 reducer 用例见 protocol.md §6.2.1（P2 前必须验收）；
  - 转发 `assistant-stream` 帧（临时流，不进持久 seq）；
  - 背压：每设备队列设字节上限；可丢弃临时 assistant 帧（客户端可重基），**绝不丢持久事件**；
    溢出则断开该订阅让客户端重同步。
- `send` 必须带客户端 `requestId`；**bridge 按 `(sessionId, requestId)` 合并在途调用并校验内容一致**，
  不能把「官方查重」当作并发幂等保证（官方查重与异步入队之间有窗口）；bridge 崩溃后的重复窗口要
  如实记录（protocol.md §4.4）。
- 审批卡片需要的命令全文/diff：审批帧本身只有 `toolName/reason/displayReason`；bridge 从该会话最近的
  `tool/call` 事件参数补齐（bridge 新增的 enrichment，不是官方帧字段）。

#### 4.3.2 审批/提问接入（关键决策）

**不要注册第二个 answerer。** 理由：waterfall 是串行监听器；在 `api-remotes` 之后注册，只有远端链全部
`next()` 才轮到它；提前注册并 `next()` 并行竞速时，手机先答无法通过公开 API 取消桌面 pending，
会留下悬挂卡片（详见 [implementation-facts.md](../../shared/implementation-facts.md) §B1/D3）。

**采用：bridge 在插件内起一个 loopback 官方 owner 事件客户端（✅ P1 已在真实 DSH 上验证）**

1. 用 `ctx.webServer.getOrigin()` 取本机 root URL，用 `ctx.connection.authenticatedUrl()` 取 launch token URL；
2. `GET /connect?token=...&interactions=answer` 换 v2 API operator cookie（独立 owner Peer，socket-lifetime）；
3. 连接 `ws://…/api/remote.mux`，打开 `$events` 流（收到 `ready{clientId,host}`）；
4. 收到 `waterfall` 帧（审批/提问）→ 转成手机 `approval`/`question` 卡片；**每次「发生」分配一个
   `mobile pendingId`**，注册表 `pendingId ↔ {eventId, clientId, event, request, agentId, settleState}`；
   `eventId` 在 pending 存续期内稳定，`clientId` 随 `$events` 连接代变化（重投时按 eventId 复用 pendingId）；
   不要用 `callId` 合并不同审批（一次工具调用可能产生多次审批请求）。
5. 手机答复 → `POST /api/$events/result`，body `payload.args={clientId,eventId,outcome}`；
   - 审批：`{kind:'result', value:'allowed-once'|'rejected'}`；
   - open 提问：`{kind:'result', value:{answers}}`；
   - 绝不用 `{kind:'rejected'}` 表达用户拒批（那是 listener 异常）。
   返回 ok 只记为 `submitted`，**不是结算确认**（Gateway 可能静默忽略迟到/重复帧）。
6. 收到同一 pending 的 `cancel` 帧（无原因/无结果）→ 标记 `closed-unconfirmed` 并让手机卡片失效；
   再尝试从 durable 证据（`approval/decided`、`userQuestions` 投影、`user-question-reply`）确认结果，
   有证据才升级为 `settled`。不能把 `cancel` 当作「桌面已答」。
7. `continued` 提问：不经过 `$events`，bridge 用 `sessionController.resolveAgent(sessionId)` 拿 live Agent，
   调 `ctx.userQuestions.answer(agent, callId, answers)`（⏳验证 live root 条件）；成功只记为 `queued`，
   待 `user/message`/投影 settled 才 `settled`。
8. timed 提问：bridge 在把卡片推给至少一台在线手机时，调用 `ctx.userQuestions.attachWait(agent, callId, signal)`
   认领前台等待；手机全部断开/卡片关闭时释放，让 Host 继续计时（⏳验证）。`open→continued` 用同一
   pendingId 更新 `phase/answerPath`，不关闭再重开；无法证明同一问题时才关闭旧卡片并新建。

这样桌面浏览器与 bridge 是**同级 owner client**：谁先答谁结算，另一方收到 `cancel`，天然对称仲裁；
但「结算结果」仍要按 §4.9 的确认规则取证，不能把提交或 cancel 当成结果。

**降级**：若 P1 原型证明内部客户端不可行（例如 `/connect` 生命周期或同进程 loopback 有意外限制），
退回「bridge 注册 Cordis waterfall listener」，并明确降级语义（桌面优先/手机仅无人值守场景），
同时把该限制写入验收与风险；不得假装具备对称仲裁。

**失效与恢复**：

- pending 身份按「发生」分配，不依赖 `sessionId+agentId+callId` 推导（callId 不保证一次调用一次审批）；
  `eventId` 只在同一桥进程生命周期内用于重投匹配，`clientId` 每连接代更新；
- DSH 重启 / pending 丢失：bridge 以新 `ready` 判定换代，旧卡片标记 `host-restarted` 失效；
  审批无法从日志恢复，提问可从 `userQuestions` 投影恢复（分配新 pendingId）；
- 手机重复答复：同值重复按当前状态返回 `{submitted:true, settleState:'submitted'|'settled', duplicate:true, outcome?}`，
  不同值返回 `interaction/conflict`；不二次执行；
- 结算确认必须有 durable 证据（审批审计对、提问投影/回信消息），拿不到就报 `closed-unconfirmed`，
  不报「假成功」；
- 审批审计：bridge 可下发 `approval/asked/decided` 事件用于历史/确认，**不用审计 ID 做答复句柄**。

#### 4.3.3 其他适配点

| DSH 能力 | 插件用法 | 注意 |
|---|---|---|
| 会话列表/创建/分叉 | `sessionController.list/create/fork` | 只暴露必要字段；不缓存做权限 |
| 打开/历史/事件 | `sessionController.follow/page` | 持久 seq 原样，UI 事件裁剪 |
| 发消息/取消 | `sessionController.prompt/cancel` | `requestId` 幂等；忙态映射错误码 |
| 审批/提问 | 内部 owner client + `$events/result`；continued 用 `userQuestions.answer` | 见 §4.3.2 |
| 列表更新 | `sessionController.control(signal)` | baseline + projection 增量 |
| 文件/附件 | P4 再定（独立 HTTP 路由，别塞 WS） | 大文件流式 |
| 推送 | bridge 识别 pending/turn_end → Gateway | 内容最小化，只带 ID/摘要 |

**工程注意**

- 插件与 `dsh web` 同进程，**不能阻塞 Host**：转发/加密/落盘放异步队列；WS 写入有背压。
- 插件兼容 DSH 版本差异：peer 范围 + 运行时 capability 探测；`mobile/v1` 隔离；锁定已验证版本区间。
- 内部 loopback 客户端要处理 DSH 重启/端口变化；重连后重建 pending 映射。

### 4.4 认证、配对、设备与吊销（无账号）

**两层信任**：电脑（bridge）是绑定的本地权威；P3 的 Gateway 是「受信的转发与镜像」，负责在线路由、
推送与吊销的快速生效。**不存在云端账号。**

#### P1：局域网配对（正式 App 的设备凭据）

```
设备：启动生成 Ed25519 密钥对（私钥 Android Keystore）；持久化 deviceId + 主机记录
电脑：bridge 生成一次性配对码（60s、一次性、限次、状态机 available→claiming→claimed），二维码含：
      {wsUrl, hostId, hostName, hostPubKey, certFingerprint(SHA-256 SPKI), pairCode, proto:'mobile/v1'}
手机：TLS 连接（校验证书指纹）→ pair/claim {devicePubKey, name, platform}
电脑：claiming 阶段固定 claimId/devicePubKey → 签发并持久化绑定证书 → claimed
      → 返回 {bindingCert, hostPubKey, hostName}（同设备重试接续原 claim，不重复消费）
之后：连接挑战-响应（challenge 用 hostPubKey 证明主机身份；设备对 nonce + bindingId 签名）
```

- **不把官方 v1 owner cookie 给手机**：它无设备身份、不可单独吊销、authority 变化即失效。
- TLS 自签证书在电脑生成并持久化；**二维码携带证书指纹与主机身份公钥**做固定；证书轮换需重新配对（提示用户）。
- 手填短码只用于配对认领，**不提供身份认证**；二维码才能同时固定主机身份。
- 配对核销/发证失败必须有显式中间态（claiming），不能出现「码已消费、证书没发出」的死锁。
- 设备角色默认 `operator`：会话元数据、审批、提问；无终端/设置/插件管理/任意文件浏览
  （由 bridge 强制白名单，因为 DSH 0.2.1-rc.2 只有 owner principal，没有业务级受限 principal）。
  workspace 枚举接口**已于 2026-10-19 核实存在**（`implementation-facts.md` §L）：P3 开放只读的
  `workspace/list` 与 `session/create.workspaceId`（分类/筛选/默认工作区），不开放工作区增删改与归档动作。

#### P3：Gateway 下的设备凭据

- 同一设备密钥与绑定记录；Gateway 在配对/注册时验证设备公钥并写入 D1，签发**短期会话 JWT（5–15min）
  + refresh（7–30d，轮换）**。
- **短 JWT 不能替代存量连接处理**：吊销必须同时关闭存量 WS、拒绝下一次 RPC、并让 refresh 失效；
  详见 §4.7 与 [security.md](./security-v1-draft.md)。
- 配对仍由电脑确认（或电脑已登录时一键确认）；Gateway 只负责把 claim 转给 worker 并记录结果。

#### 授权版本与吊销闭环（P1 本地 / P3 镜像）

数据（P3：D1 持久记录 + DO 权威安全状态/镜像）：

```
device(device_id, pubkey, created_at, revoked_at, auth_epoch)
worker(worker_id, name, platform, dsh_version, enrolled_at, revoked_at)
binding(device_id, worker_id, role, created_at, revoked_at, auth_epoch)
push_registration(device_id, provider, reg_id, updated_at)
```

**吊销单条 binding vs 吊销整台手机要分开**：

- 单 binding：`binding.revoked_at` 置位 + `binding.auth_epoch++`；关闭该设备到该 worker 的 WS；
  该 binding 的 refresh 失效；其他电脑的绑定不受影响。
- 整机：`device.revoked_at` 置位 + 全局 `auth_epoch++`；关闭该设备所有 binding 的 WS、失效所有 refresh、
  删除 push regId、bridge 丢弃该设备全部订阅。

**吊销生效必须满足（可验证条件）**：

1. **权威记录提交成功**：P1 = bridge 设备库的一次原子写入（binding 版本/吊销/claim 结果）；
   P3 = **所属 DO 的一次存储事务**（`authEpoch` + `revokedAt` + 吊销传播 outbox 同事务）；D1 只是
   单调幂等投影（旧镜像不得回退版本）。不能宣称「D1 + DO 原子更新」。
2. 所有已建立的、属于该 binding/device 的 WS 被服务端主动关闭（close code + reason `auth/revoked`）；
3. 之后任何 RPC/重连都以 `auth/revoked|auth/epoch-mismatch` 拒绝；
4. P3：worker uplink 收到吊销通知并回 ACK（或下次 uplink 重连**先同步授权再接受操作**）；
5. 手机端清除该绑定的凭据/缓存并展示「已被电脑吊销」。

**生效时间界限与异常**：

- 已连接设备：立即（关闭 WS + 拒绝下一帧）；P3 若 worker 离线，Gateway 先阻断该 binding 的新连接与
  转发，worker 上线后先同步吊销再恢复服务。
- 正在执行的请求：不承诺回滚；吊销后 bridge 拒绝后续请求。审批/提问 pending 全部失效并通知手机。
- **电脑离线时的吊销（分区反例）**：P3 Gateway 先标记 binding revoked（阻断 Gateway 路径）；若电脑
  保持 LAN 但断公网，本地 bridge 收不到新版本。默认策略是 **gateway-managed 的 LAN 授权租约**
  （默认 10 分钟、60s 续租）：租约内 LAN 可操作，租约到期无法续租即关闭 LAN 连接并拒绝新 `req`，
  从而把全局吊销生效时间限制在一个租约内。用户可显式选择 `offline-lan` 降级模式，保留离线 LAN 可用性，
  但必须显示「网关离线，吊销待同步」，**不承诺**固定时间界限。
- 同步失败/断连：relay 直接 fail-closed；LAN 在 gateway-managed 模式受租约约束（不是无限可用）；
  不信任来自手机的「新绑定」，设备切换/新增绑定必须在线同步。

### 4.5 多设备切换（核心体验）

> 两层模型：**手机 → 电脑(worker) → 会话**（切换层）；**电脑 → 已配对手机**（权限/吊销层）。
> 切换发生在电脑层，吊销发生在设备层，不要混成平面。

**App 数据模型**

```ts
type WorkerBinding = {
  id: string;                         // hostKey（Gateway/worker 稳定 ID）
  name: string;
  platform: 'macos'|'windows'|'linux';
  dshVersion?: string;
  route: { kind: 'lan'; host: string; port: number; certFingerprint: string }
       | { kind: 'gateway'; gatewayUrl: string };
  credentialRef: string;              // Keystore 引用，不落明文
  authEpoch: number;
  online: boolean; lastSeenAt?: number;
  lastActiveSessionId?: string;
  unreadCount: number;
};
```

**UX**

- 首页顶部：当前电脑名 + 在线点；点开「电脑列表」：名称、平台、在线/离线、最后活跃、未读、管理设备。
- 切换 = 断开旧绑定连接 → 建立新绑定连接 → 恢复该电脑本地缓存的会话列表；不同电脑的缓存/凭据/流状态隔离。
- 「全部电脑」聚合（可选）：跨 worker 的最近会话/待审批；点条目自动切到对应电脑（P3）。
- 设备离线：显示最后同步内容（只读）+ 重试；P3 可发静默推送唤醒 worker。
- 新电脑逐台扫码配对（无账号自动同步）；分享 = 让对方手机与目标电脑配对，单独 binding，可随时吊销。
- 凭据/缓存隔离：每绑定独立分区；切换时清掉旧 assistant 流与 pending 映射，避免串台。

**Gateway 侧（P3）**

- Worker 上线 `worker-upsert {workerId,name,platform,dshVersion,caps}`，断开标记离线（presence TTL）。
- `GET /api/v1/devices/:deviceId/workers`：返回已配对电脑 + 在线状态/lastSeen。
- 手机上报推送标识（`push:{provider:'xiaomi', regId}`），Gateway 按 device→worker binding 路由推送。
- 转发按 `workerId` 找在线 uplink；离线返回 `gateway/worker-offline`，并可按配置推送提醒。

### 4.6 推送与后台

移动端不能长期保持后台 WS；可靠方案是**服务端推送**。已定首版接**小米 Mi Push**。

```
Host 插件「需要人决策」事件（approval/question）
  → Gateway → 小米推送服务端 API（按 regId）→ 手机通知栏
点通知 → 打开 App → 经 bridge/Gateway 拉取 pending → 在 App 内处理
```

- **推送通道**：小米 Mi Push（仅覆盖小米/Redmi/POCO 等带 Mi Push 服务的设备）。推送层做成 provider 接口
  （`push/xiaomi`），为华为/OPPO/vivo/荣耀/魅族/FCM 预留实现位，不改主流程。
- **接入成本**：Mi Push 需要原生模块（Expo config plugin + dev build/EAS；Expo Go 不含 SDK），
  在小米开放平台注册包名+签名，拿 AppID/AppKey/AppSecret；Gateway 用 AppSecret 调服务端 API。
- **设备侧**：Mi SDK 注册得 `regId` → P3 配对/启动时上报 Gateway → 存 device 记录（变化要更新）；
  worker 产生 pending 时 Gateway 按 binding 找 regId 推送。
- **只推「需要人决策」**（审批/提问，可选回合结束）；进度流水不推。消息体最小化：
  `{type:'approval'|'question', workerId, pendingId, sessionTitle, toolSummary}`（不含代码/密钥）。
- **通知只提醒**：首版点开进 App 处理；不做通知内直接同意/拒绝（后台 RPC 不可靠，失败必须 fail-closed）。
- **频控**：Gateway/DO 做去重 + 冷却（同一 pending 只推一次）+ 合并；离线消息合理 TTL；遵守小米配额。
- **桌面在线静默**：当前 DSH 没有「桌面客户端 presence」公开 API；bridge 只能知道自己的连接，不能可靠判断
  桌面 Web UI 是否在线。A7 需要桌面侧 UI 插件上报活跃（后置 P4），首版不承诺。
- Android 注意 Doze/电池优化/自启限制；国产 ROM 引导白名单；不要用 WorkManager 轮询当实时方案。
- 电脑休眠/离线：Gateway 记录离线，推送带「设备离线」提示；电脑唤醒后 worker 重连，App 刷新 pending。

### 4.7 安全与隐私（信任边界）

详细威胁模型见 [security.md](./security-v1-draft.md)。必须写死的结论：

- **v1 不做 E2EE**：Gateway 是**可信中继**，理论上可以看到并修改经过它的明文。两段 TLS 只保护
  「手机↔Gateway」「Gateway↔电脑」两跳，不能阻止 Gateway 替换双方公钥。
  ⇒ 不得宣称「帧已加密 = 端到端」「Gateway 无法读取」；「Gateway 不持久化内容」只是保留策略。
- **P1（LAN 直连）**：TLS 1.2+，自签证书 + 二维码 SPKI 指纹固定；设备认证用绑定证书 + 挑战签名；
  不暴露官方 Web API。
- **P3（Gateway）**：WSS/TLS；手机 TLS 对端是 Gateway，**固定 Gateway 自签证书 SPKI（gateway pin）**
  （不能拿主机 LAN 证书指纹去校）；主机身份仍由 `hostPubKey` + `hostProof` 保证；设备用 session token +
  设备签名续期；worker uplink 用接入码换取的 worker 凭据；Gateway 只按 binding 转发，不解析业务；
  管理接口只监听 loopback。
- **最小权限**：bridge 方法白名单；默认不暴露 terminal/settings/plugin-manager；角色在 bridge 侧强制。
- **防重放**：每连接 nonce + 请求 id；P3 会话 generation/authEpoch；配对码一次性+限时+限速+原子核销。
- **审计**：bridge 记录「哪台设备何时调用了什么方法/审批」；桌面端可查看/踢出；Gateway 记录连接/吊销审计。
- **E2EE（P4 才做）**：若未来要求 Gateway 不可读，必须：二维码包含 **Gateway 身份公钥/指纹**，
  设备固定该指纹；设计认证握手（如 Noise IK / 签名临时 ECDH）与密钥确认；Gateway 无法替换公钥；
  端点做会话代次/nonce 重放检测。手填短码不足以认证双方身份。
- **合规**：应用商店说明「远程控制用户自己的电脑、代码执行发生在用户主机上」；隐私政策明确中转保留策略。

### 4.8 部署：自托管 Node.js + SQLite（主方案）／Cloudflare（备选）

**决策（2026-10-19 修订）：P3 Gateway 首选自托管 Node.js + SQLite（纯公网 IP，自签 + pin）。**
**Cloudflare Workers + DO 降为备选**，**不使用 Quick Tunnel**。完整设计见
[p3-selfhost-gateway.md](./p3-selfhost-gateway.md)。以下 Cloudflare 段落保留为备选方案参考。
**状态权威必须纠正**：KV 是最终一致存储，不能承担一次性核销/鉴权版本/限流计数。

| 角色 | Cloudflare 组件（**备选方案**） | 说明 |
|---|---|---|
| Worker 入口 | Cloudflare Workers | `https://gw.<domain>/`，HTTP 配对/管理 + WS upgrade |
| 每 worker 实时连接 | **Durable Object**（每 worker 一个） | 持有该 worker 的 uplink WS + 已连接设备 WS，做帧转发/presence；**用 WebSocket Hibernation** |
| 设备→worker 注册表/整机吊销 | **Durable Object**（Registry） | device↔workers 映射、整机 authEpoch、吊销广播；避免遍历 D1 |
| 权威安全状态 | **Durable Object storage** | 配对码签发/过期/尝试次数/**原子核销**；一次性 WS 票据核销；强一致限流计数 |
| 持久事实 | **D1** | device/worker/binding/pushRegId/审计（管理查询/恢复）；不单独裁决权限 |
| 缓存 | **KV（可选）** | 只放允许短暂旧值的公开元数据；**绝不放配对码/票据/鉴权版本** |
| 推送凭据 | **服务器环境变量** | 小米 AppID/AppKey/AppSecret（不入库、不下发客户端） |
| 定时 | **Cron Triggers** | 清理过期配对码/离线 presence |

**DO 与 D1 的职责边界**

- **唯一安全权威**：每个安全事实（配对 claim、票据核销、binding/device 的 `authEpoch`+吊销+传播 outbox）
  只在**所属 DO 的存储事务内一次提交**；事务同时写版本、吊销与待传播记录。D1 是**异步、幂等、单调**的
  持久投影（管理查询/审计/恢复），不能作为第二个权限裁决点；D1 旧值不得回退 DO 版本，否则 DO 拒绝。
- DO 内状态：`pairing/{codeHash}`（available/claiming/claimed + TTL/attempts）、`ticket/{hash}`（一次性）、
  `auth/{deviceId or bindingId}`（epoch/revoked/lease）、rate counters、连接表。
- **Hibernation 恢复**：用 `state.acceptWebSocket(...)` 接受入站 WS（电脑主动连 Gateway，对 DO 是入站，可休眠）；
  每个 socket 的 `serializeAttachment({role:'worker'|'device', workerId, deviceId, bindingId, authEpoch,
  connectionId, leaseExpiresAt})`；唤醒后从 attachment + `state.getWebSockets(tag)` 恢复角色/路由/身份，
  **不依赖内存变量**；presence 用 alarm 维护；关闭时广播 `cancel`/失效 pending。
- **整机吊销权威在 RegistryDO**：递增 `deviceAuthEpoch`、记录吊销/outbox；WorkerDO 只有确认应用了
  `epoch >= Registry 权威值` 才能继续转发该设备。广播失败时旧 WorkerDO 不能通过「互相比版本」证明自己
  拿到了最新授权；因此 relay 由 Gateway 拒绝，gateway-managed LAN 由授权租约到期关闭。
- **LAN 授权租约**：gateway-managed 的 binding 在 LAN 上也受 `authLeaseExpiresAt` 约束（由最近成功
  `auth/sync` 计算，默认 10 分钟、60s 续租）；电脑断公网 + Gateway 整机吊销时，租约到期即关闭 LAN 连接，
  避免「局域网永久可用」。`offline-lan` 显式降级模式不承诺该时限，UI 标「待同步」。

**部署所需配置（主方案，已定）**：服务器 `114.132.184.78`（Ubuntu 24.04，UFW 需放行 8443）、自签证书与 gateway pin、
小米 AppID/AppKey/AppSecret。Cloudflare 备选方案另需 CF 账号 + API Token + 域名。

**注意**：主方案的约束是服务器 5 Mbps 峰值带宽与 500 GB/月出流量（文本场景实测余量充足，见
[p3-selfhost-gateway.md](./p3-selfhost-gateway.md) §10）以及 IP 可能变更；Cloudflare 备选的约束是 DO 配额与 Worker 限额。

### 4.9 可靠性模型（断线 / 幂等 / 多端竞争）

**失败矩阵**

| 场景 | 行为 | 客户端动作 |
|---|---|---|
| 手机网络断 | bridge/Gateway 保留订阅；WS 关闭 | 重连→重新认证→重新 subscribe 快照；本地旧流作废 |
| WS 帧丢失/seq 跳号 | bridge 不会补发；客户端发现缺口 | 丢弃本地窗口，重新 subscribe；必要时 page 补旧 |
| assistant index 缺口 / revision 跳号或回退 | 临时流不一致（正常 revision 应每帧 +1） | 重新 subscribe 拿 baseline；不拼接旧 chunk |
| 回合结束但未收到持久 settlement | 临时行悬挂 | 短超时后重新 subscribe；以持久事件为准 |
| prompt 响应丢失 | 无法判断是否已接受 | 用**同一 requestId + 同内容**重试；bridge 合并在途调用；DSH 只保证已入队消息查重（protocol §4.4） |
| create/rename/fork 响应丢失 | 无幂等键，可能已执行 | **不自动重试**；提示用户刷新/确认（fork 可查 parent） |
| 审批/提问答复响应丢失 | 可能已提交/入队，未必结算 | 重发同一 pendingId + 同答案；按 `submitted/queued/settled/closed-unconfirmed` 返回，不二次执行 |
| 桌面先答（手机只看到 cancel） | Gateway `cancel` 无原因/结果 | 标记 `closed-unconfirmed`；有 durable 证据才升级 `settled`；**不能显示「桌面已允许/拒绝」** |
| 手机先答 | 同上反向 | bridge 先记 `submitted`；桌面卡片由 Gateway `cancel` 失效；手机最终结果仍以 durable 证据为准 |
| DSH 重启 | pending 全丢；follow 换代 | bridge 标记旧卡片 `host-restarted`；App 解释并刷新 |
| bridge 重启（DSH 未重启） | pending 可能被 Gateway 重投；映射丢失 | 分配新 pendingId，`pending/list` 对账；旧卡 `bridge-restarted` |
| 配对响应丢失 | 可能已核销、证书未送达 | 同设备同码重试接续 claiming/claimed，返回同一证书或明确失败 |
| 电脑休眠/离线（P3） | uplink/WS 断 | relay 不可用；gateway-managed LAN 受租约约束，到期关闭；`offline-lan` 标「待同步」 |
| 设备被吊销 | WS 关闭/拒绝 | App 清凭据/缓存，提示重新配对 |
| 事件展示 | bridge 只转发原始事件（结构不裁剪） | 手机 reducer 处理 append/replace、工具配对、未知类型、超长截断（P2 验收） |

**待答问题恢复**：手机重开后，先拉 `session/projections` 的 `userQuestions`（active）与 bridge `pending/list`；
`continued` 的问题可直接回答（走 `userQuestions.answer`），`open` 的问题只有在 bridge 仍有 pending 时才能答，
否则标「已失效/可能已被处理」。**不允许用旧 waterfall 回答已 continued 的问题。**

---

## 5. 手机 App 设计（Expo / React Native）

### 5.1 框架选型

> DSH Web 前端是 React DOM + 自研 slot/渲染器，组件不能直接复用；官方协议不依赖 DOM，但 Node 客户端
> 依赖 cordis/schemastery，不能跑在 Hermes。App 侧只依赖纯 TS 协议包。

| 维度 | Expo/RN（推荐） | Flutter | 原生双端 |
|---|---|---|---|
| 与 TS 协议包共享类型 | ✅ | ⚠️ codegen | ⚠️ codegen |
| 开发速度/双端一致 | ✅ | ✅ | ❌ |
| 推送/后台/安全存储 | ✅（dev build） | ✅ | ✅ |
| 长期性能 | ✅ 足够 | ✅ | ✅ |

**推荐 Expo（P2 实现采用 SDK 58，RN 0.88 / React 19.3 / Hermes v1 / New Architecture；设计时目标为 SDK 55）**；
本轮只做 Android；iOS 暂不排期。P2 未用 expo-router（自研轻量导航）；因 Windows 260 字符构建路径限制，
`react-native-safe-area-context` 暂移除（顶部 `StatusBar.currentHeight` + 底部固定 inset，⏳ 真机恢复）。
Capacitor/WebView 只建议临时验证 + 边缘页面兜底，不做终态。

### 5.2 页面与导航（首版）

1. **电脑页（首页）**：当前电脑卡片 + 切换器 + 在线状态 + 「添加电脑」（扫码/手填配对）
2. **会话列表**：按电脑分区；再按**工作区分组**（P3，可多选筛选，未分组兜底）；搜索（P4）；
   新建会话（P3 默认进 bridge 配置的工作区，下拉箭头可另选）
3. **会话详情**：流式 Markdown、代码高亮、工具卡片（折叠）、待办/goal、审批/提问内联卡片、
   输入框（文本/语音/附件）、停止/继续
4. **审批中心**：跨会话 pending（审批 + 待答问题，区分 open/continued）
5. **设置**：已配对电脑管理（解绑）、通知、连接诊断（LAN/Gateway）、主题、字号

导航 `expo-router`；状态 `zustand`/`jotai`；列表 `FlashList`；凭据 `expo-secure-store`；
缓存 `expo-sqlite`/MMKV。

### 5.3 关键技术点

- **WS 客户端**：指数退避（抖动 50–100%、500ms→10s 上限、online 事件重置）+ 心跳（30s）+ AppState
  前后台切换重连 + 网络切换（`expo-network`）触发重连。
- **渲染**：持久事件按 seq 应用；assistant 临时帧单独状态；结算事件到达后替换临时行；不要整列表重渲染。
- **Markdown/代码**：轻量 Markdown + 按需高亮；超长代码/表格全屏查看；不建议 WebView 主聊天。
- **附件**（P4）：拍照/相册/文件 → 独立 HTTP 路由；大文件断点续传。
- **安全存储**：设备私钥/绑定证书/refresh token 全部 Keystore；Android Keystore 密钥随卸载销毁，
  首次启动做凭据自检，失效引导重新配对。
- **推送（小米）**：原生模块封装 Mi SDK（Expo config plugin；Expo Go 不支持）；注册 regId 上报 Gateway；
  `expo-notifications` 只用于本地通知/渠道/权限；点通知 deep link 到 pending。
- **配对**：P1 扫码得到 host/port/证书指纹/pairCode，用原生 HTTP/WS 完成 TLS 固定 + 挑战签名；
  **不要用 RN fetch 抓官方 303 cookie**（旧方案已废弃）。
- **离线缓存**：每电脑独立；打开先显示缓存，再走「重连→subscribe 快照」替换。
- **诊断**：连接质量、RTT、当前 route（LAN/Gateway）、桥/Gateway 版本，便于排障。

### 5.4 MVP 验收

见 §7.2 的 8 条；P2 完成时至少 R1–R5、R7（LAN 两台电脑）在真机通过，R6 在 LAN 路径通过；
R8 与 R6 的 Gateway 语义在 P3 验证。

### 5.5 视觉风格：Neumorphism（新拟物）

参考风格包 `D:\dev\source\neumorphism-style-pack`，移动端适配见 [mobile-ui-style.md](./mobile-ui-style.md)。
要点：浅灰同色系 `#e0e5ec`、双柔阴影（左上亮/右下暗）、大圆角（12–24）、无边框、按下内凹、强调色
`#6d5dfc`；禁用纯白/纯黑、直角、粗边框；低端 Android 要提供「简化阴影」开关并验证对比度/性能。

---

## 6. 仓库结构

```
dsh-mobile/                       # monorepo（pnpm workspace）
├─ packages/
│  ├─ mobile-protocol/            # 纯 TS：类型、codec、版本协商、错误码（唯一协议真相源）
│  ├─ dsh-mobile-bridge/          # DSH Host 插件：LAN 服务/配对/设备库/sessionController 适配/
│  │                              #   内部 owner 客户端/审批提问转发/uplink（P3）
│  ├─ mobile-push-xiaomi/         # Expo config plugin + Android 原生模块（Mi Push SDK 封装，P3）
│  └─ e2e/                        # 假手机 ⇄ Gateway ⇄ Worker ⇄ 真 DSH 冒烟（P2 起）
├─ apps/
│  ├─ gateway/                    # Node.js + SQLite 自托管 Gateway（P3；设计见 p3-selfhost-gateway.md）
│  └─ mobile/                     # Expo/RN App（只依赖 mobile-protocol + push module）
├─ tools/
│  ├─ protocol-probe/             # P0 验证：Node 客户端直连官方协议（已完成，范围有限）
│  └─ bridge-probe/               # P1 验证：假手机客户端 ⇄ bridge（Node，含断线/恢复/审批竞争）
├─ desktop/                       # （P4）Tauri 2 托盘：托管 dsh、自启、控制台、配对
└─ docs/
   ├─ native-mobile-remote-design.md   # 本文
   ├─ implementation-facts.md          # DSH 源码核实事实（实现必读）
   ├─ protocol.md                      # mobile/v1 最小规范
   ├─ security.md                      # 安全模型/信任边界/吊销
   ├─ feature-matrix.md                # 功能取舍表
   ├─ mobile-ui-style.md               # Neumorphism 适配
   └─ p0-probe-report.md               # 阶段 0 验证报告
```

- 依赖：Node 22+、pnpm；Gateway 用 Node.js 单进程 + SQLite（纯公网 IP + 自签 pin）。
- 备选 Gateway：Node + Postgres（Docker/cloudflared），存储与传输适配器可切换。
- App 用 Expo SDK；Mi Push 需 dev build/EAS。
- 插件发布：`dsh plugin --profile web add @your/dsh-mobile-bridge -w`（或本地 link）。
- 联调：本机 `dsh web` + `tools/bridge-probe` → bridge LAN → 真机 App → `wrangler dev` Gateway。

---

## 7. 分期、依赖与完成标志

> 功能取舍（每项价值/成本/依赖/风险 + P0–P4）见 [feature-matrix.md](./feature-matrix.md)。
> **完成 = 有可复现证据（测试记录/演示），不是代码写完。**

### 7.1 阶段与完成标志

| 阶段 | 范围 | 完成标志（验收门） | 依赖 |
|---|---|---|---|
| **P0 · 协议事实验证** | Node 探针：v1 cookie、`/api` RPC、`$events` ready、空闲会话 follow snapshot、control baseline | 报告如实列出 ✅源码确认/✅已运行验证/⏳未验证；**不**宣称手机/审批/恢复已通过 | 本机 DSH |
| **P1 · Host 适配原型** | `mobile-protocol` 类型；`dsh-mobile-bridge`（LAN TLS 监听、配对/设备证书、sessionController 适配、事件流、内部 owner 客户端转发审批/提问、设备吊销）；按 protocol 修正后的 assistant/pending 规则实现（revision/end.index/settlement、pending 发生身份、submitted/settled/closed-unconfirmed、bridge 在途幂等）；`tools/bridge-probe`（假手机） | 在真实 DSH 上跑通：发消息→收持久事件+assistant token→中途断网重连不丢/不重；assistant 每帧 revision+1/end.index/settlement 正确；approval/question 可答且结算状态不假成功；桌面+手机竞争双向取消；DSH 重启后旧卡片失效；吊销后旧 WS/旧凭据被拒（§7.2 的 R1–R5、R6-LAN） | DSH 0.2.1-rc.2；无需 CF/小米 |
| **P2 · Android App LAN MVP** | Expo App：配对扫码、设备列表/LAN 两台电脑切换基础、会话列表/聊天/流式渲染/审批提问卡、断线恢复、凭据存储 | 真机完成「配对→列表→流式→发送→停止→审批/提问→断网恢复」；LAN 下两台电脑切换数据不串；视觉走查 | P1；Android 构建环境 |
| **P3 · 自托管 Gateway** | Node.js + SQLite：host 接入码/设备 session/配对/presence/帧转发/推送 provider；跨网络多电脑切换；吊销闭环；进程重启恢复 | 4G 可用；**一次绑定后免重扫（R9）**；两台电脑（含外网）切换；丢手机可吊销（存量 WS 关闭）；网关重启后身份/路由恢复（R8-gw） | 自有服务器（已有）；小米配置 |
| **P4 · 增强** | 附件、搜索/fork、模型切换、通知动作、E2EE、托盘/自启、上架 | 按功能表逐项验收 | P2/P3 |

### 7.2 验收清单（必须全部覆盖）

1. **R1 断网恢复**：输出过程中断网再恢复，临时文本与最终消息不重复、不丢最终内容；
   revision 按帧 +1、end.index 正确、settlement 关联与 step/end 退休规则正确。
2. **R2 发送丢响应**：phone 发消息后响应丢失，重试有明确请求身份与去重规则（`requestId`）；
   并发同 requestId 只入队一次，内容不一致被拒绝；bridge 崩溃后的重复窗口有对账步骤。
3. **R3 后台/进程退出**：手机后台或进程退出后收到通知，重新打开仍能处理**仍有效**的 pending；失效的能解释原因。
4. **R4 审批竞争**：桌面先完成审批 → 手机旧卡片及时失效；**不能因 cancel 帧报「桌面已允许/拒绝」**；
   有 durable 证据才显示 settled，否则 closed-unconfirmed；重复回答不会二次执行（双向同理）。
5. **R5 DSH 重启**：旧交互句柄正确失效，界面能解释当前状态（`host-restarted`/`bridge-restarted`），不出现假按钮。
6. **R6 吊销生效**：已连接手机被吊销后，旧 WS 与旧凭据无法继续操作；单 binding 与整机吊销行为符合定义；
   P3 gateway-managed LAN 在授权租约到期后关闭（或 offline-lan 明确标待同步）。
7. **R7 多电脑隔离**：两台电脑切换时，凭据、缓存、流式状态、pending 不串。
8. **R8 Gateway 重启/重连**：Gateway 进程重启、uplink 重连后身份与路由正确恢复；pending 重投/取消不丢；
   DO 单点提交、D1 单调投影、relay TLS 分支符合安全模型。

### 7.3 明确待验证（不得写成已实现）

- bridge 内 **loopback 官方 owner 客户端**（`/connect` v2 + `$events` + `$events/result`）的完整可行性，
  包括 bridge 自身 WS 重连后的 pending 重投、`eventId` 稳定/`clientId` 换代处理；
- **assistant 流真实字段与状态机**：`frame.type`、每帧 `revision+1`、`end.index=chunk 总数`、
  无 `attemptId` 的 settlement 关联（`surfaceOp/startedAfterSeq/turn/step`）、成功行保留到 `step/end`；
- **在途 prompt 幂等**：官方查重与异步入队之间的并发窗口；bridge 合并/内容校验/崩溃后重复范围；
- **pending 结算确认**：`cancel` 无原因、迟到 `$events/result` 被忽略仍回 ok、`continued answer()` 只入队；
  durable 证据（`approval/decided`、`userQuestions` 投影、`user-question-reply`）能否可靠匹配；
- 配对状态机 `available→claiming→claimed`、核销后发证失败/响应丢失的同设备重试；
- 事件展示契约：手机 reducer 对 compaction/replace、工具配对、未知类型、超长截断的对拍（P2 前）；
- `userQuestions.answer` 对 `resolveAgent` 返回的 Agent 是否满足 live-root 条件；`attachWait` 认领 timed 问题；
- Android/Hermes 的 WS/JSON/后台行为；TLS 自签 + 指纹固定在 Android 的实现（原生模块）；
- P3：DO 单点持久提交/D1 单调投影、LAN 授权租约到期关闭、relay TLS 分支（Gateway CA + 主机 proof，
  不用主机 `tlsFp` 校 Gateway）、DO hibernation 细节与配额；
- Mi Push 服务端 API 的配额/回执/去重行为；
- 官方协议在 DSH 小版本间是否变化（每次升级先跑 facts 复核 + P0/P1 回归）。

---

## 8. 风险与决策清单

| 风险 | 影响 | 缓解 |
|---|---|---|
| DSH 上游协议/内部 API 变化 | 插件适配反复 | 只依赖稳定缝（sessionController/`$events`）；`mobile/v1` 隔离；版本探测+锁定已验证区间；升级先跑回归 |
| 官方无设备身份/吊销 | 丢手机无法即时踢人 | 自建绑定证书/短 JWT+refresh；授权版本 + 关闭存量 WS；不复用官方 cookie |
| 本版本只有 owner principal | 手机不能靠 DSH 层限权 | bridge 强制方法白名单；不把 `/api` 暴露给手机；远期才考虑上游 principal |
| **bridge 内部 owner 客户端不可行** | 审批无法与桌面对称仲裁 | P1 原型先验证；降级为 waterfall listener 并明确「桌面优先/手机仅无人值守」，不接受悬挂卡片 |
| **LAN 直连的 TLS/指纹实现复杂** | 证书生成/固定/轮换 | 用成熟库自签 + QR 指纹；证书轮换强制重配对；P1 先局域网友好 |
| **吊销与离线同步的窗口** | 电脑断公网 + Gateway 整机吊销时 LAN 仍可能操作 | 默认 gateway-managed LAN 授权租约（到期关闭）；relay fail-closed；`offline-lan` 显式降级并标「待同步」；写入验收 |
| **assistant 流规则写错** | 正常输出不断重订阅/丢 token/重复消息 | 每帧 `revision+1`、`end.index=chunk 总数`、settlement 用 `surfaceOp/startedAfterSeq/turn/step` 关联；P1 原型先验证 |
| **pending 假成功/错误合并** | 手机显示「已批准」但实际未结算；两次审批被合成一次 | 每次发生一个 pendingId；`cancel` 不判原因；`settled` 必须有 durable 证据，否则 `closed-unconfirmed` |
| **配对核销后发证失败** | 手机永久卡在「码已用」 | `available→claiming→claimed` 状态机；同设备重试接续原 claim |
| **聊天展示直接裁剪事件** | compaction/replace 后重复消息或还原错误 | v1 传原始事件 + 结构字段不裁剪；手机 reducer；P2 前对拍 compaction/replace/工具结果 |
| **P3 TLS 指纹分支错误** | relay 连接被主机 LAN `tlsFp` 误拒 | relay 校 **gateway pin** + 主机 `hostPubKey` proof；LAN 才校 `tlsFp` |
| **安全状态双写** | 两个存储各自裁决、旧值恢复旧权限 | 自托管：SQLite 单库单事务唯一提交点；Cloudflare 备选：DO 事务 + D1 单调投影 |
| **v1 无 E2EE、Gateway 可读** | 隐私/信任 | 明确书面说明；不宣称密码学保证；P4 再做 Gateway 身份固定 + 认证握手 |
| 推送只覆盖小米系 | 非小米设备无通知 | provider 接口 + 后续厂商/FCM；首版接受 |
| Mi Push 需原生模块/资质 | Expo Go 不可用 | dev build/EAS；提前注册包名+签名 |
| 无账号换机需重新配对 | 换机麻烦 | 接受；P4 恢复码/导出；远期账号 |
| 服务器带宽/流量/IP | 5 Mbps 峰值与 500GB 出流量、IP 可能变更 | 已实测：文本场景余量充足（[p3-selfhost-gateway.md](./p3-selfhost-gateway.md) §10）；IP 变更需手动更新端点 |
| Android 后台/商店审核 | 推送不可靠/上架风险 | 服务端推送 + 前台恢复；明确定位「远程操作自己的电脑」 |
| 多设备数据串扰 | 隐私/正确性 | per-binding 凭据/缓存/流状态隔离；切换清理 |
| 用户期望「完整 DSH」 | 范围膨胀 | 首版只做聊天+审批+会话管理；桌面功能按功能表逐步补 |

**关键决策状态**：

- ✅ 已定：**方案 C**（窄协议 Host 插件 + Gateway）；**Android 先行、iOS 暂缓**；**小米 Mi Push 为主、
  预留其它厂商**；**无账号**（扫码/手填一次性配对）；**多设备 = 多台电脑**；
  **P3 Gateway 部署自托管 Node.js + SQLite（纯公网 IP，自签 + pin）**；**按 P0→P4 顺序推进、不做人日估算**；
  **可靠性/鉴权前移**；**P1 先做 Host 适配原型，再展开完整 App 与 Gateway**。
- ⏳ 待你提供/确认：
  1. 功能取舍（feature-matrix 的 P1/P2/P3 ID 勾选）；
  2. ~~Cloudflare 配置~~ → 已定：使用现有服务器 `114.132.184.78`（Ubuntu 24.04，8443 端口）；
  3. 小米开放平台配置（包名/签名、AppID/AppKey/AppSecret）；
  4. 视觉风格走查（[mobile-ui-style.md](./mobile-ui-style.md)）。

---

## 9. 参考资料

- DSH 源码核实事实（本方案依据）：[implementation-facts.md](../../shared/implementation-facts.md)
- mobile/v1 协议规范：[protocol.md](../../shared/protocol.md)
- 安全模型：[security.md](./security-v1-draft.md)
- 功能取舍：[feature-matrix.md](./feature-matrix.md)
- 视觉风格：[mobile-ui-style.md](./mobile-ui-style.md)（Neumorphism，源自 style pack）
- P0 报告：[p0-probe-report.md](../reports/p0-probe-report.md)
- P3 自托管 Gateway 设计（主方案）：[p3-selfhost-gateway.md](./p3-selfhost-gateway.md)
- Cloudflare 备选：Workers <https://developers.cloudflare.com/workers/>、
  Durable Objects <https://developers.cloudflare.com/durable-objects/>、
  D1 <https://developers.cloudflare.com/d1/>
- 本机 DSH 包（证据来源）：`@deepseek-ai/dsh-client-connection`、`dsh-api-gateway`、`dsh-api-remotes`、
  `dsh-api-remote-access`、`dsh-api-session-controller`、`dsh-session`、`dsh-user-approval`、
  `dsh-user-questions`、`dsh-host-webserver`、`dsh-typert-protocol`。
- DeepSeek Harness: <https://github.com/deepseek-ai/deepseek-harness>
- 小米推送开放平台：<https://dev.mi.com/platform/push>
- 社区参考：dsh-pocket <https://github.com/shaobeichen/dsh-pocket>；
  掌鲸 <https://github.com/monster-echo/deepseek-harness-pocket>（无 LICENSE）；
  dsh-remote-ui-gateway <https://github.com/thinkmoon/dsh-remote-ui-gateway>；
  dsh-web-ui <https://github.com/zhu1090093659/dsh-web-ui>；
  dsh-remote-link <https://github.com/BotonJ/dsh-remote-link>。
- 同类产品：Claude Code Remote Control <https://code.claude.com/docs/en/remote-control>；
  Home Assistant 多服务器 <https://www.home-assistant.io/blog/2021/12/18/ios-multi-server/>；
  Tailscale 设备/共享 <https://tailscale.com/docs/features/sharing>。

> 注：DSH 迭代很快（本机 `0.2.1-rc.2`）。升级 DSH 后先按 [implementation-facts.md](../../shared/implementation-facts.md)
> 重新核对签名/行为，再跑 P0/P1 回归，最后更新协议版本。
