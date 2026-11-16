# mobile/v1 协议参考

> 状态：当前维护的协议参考。运行时类型、校验与签名上下文集中在[共享协议源码](../../packages/mobile-protocol/src/index.ts)，跨端新增接口同时更新本文及消费者测试。
> 本文保留原 P0–P3 编号供源码注释追溯；阶段、原型验证和取舍节只说明历史来源，当前功能/待验收范围见[现状表](feature-matrix.md)。
> 当前部署为 Node.js + SQLite Gateway，设备鉴权使用有状态 session token；旧 JWT / Cloudflare DO 方案见[历史安全草案](../archive/design/security-v1-draft.md)，不作为现实现的端点或时效保证。
> 当前信任边界见[安全与权限](security.md)，DSH 0.2.1-rc.2 带版本依据见[实现事实](implementation-facts.md)。

## 当前接口入口

| 接口族 | 权威类型 / 校验 | 实现和阅读入口 |
| --- | --- | --- |
| 帧、认证与 caps | [frames](../../packages/mobile-protocol/src/frames.ts)、[constants](../../packages/mobile-protocol/src/constants.ts)、[sign](../../packages/mobile-protocol/src/sign.ts) | 本文 §2–§4 |
| 会话、队列、配置、活动与目标 | [methods](../../packages/mobile-protocol/src/methods.ts)、[controls](../../packages/mobile-protocol/src/controls.ts)、[activity](../../packages/mobile-protocol/src/activity.ts)、[goals](../../packages/mobile-protocol/src/goals.ts) | §5–§7；queue/update 使用能力位 session/queue；Goal 读写能力独立 |
| 手机控制 v2 | [device-control](../../packages/mobile-protocol/src/device-control.ts) | [手机控制](../app/device-control.md)、[原生支持边界](../../apps/mobile/modules/dsh-mobile-native/CONTROL-V2.md) |
| Gateway 接入与连接 | [HTTP routes](../../packages/gateway/src/routes.ts)、[connect](../../packages/gateway/src/connect.ts)、[router](../../packages/gateway/src/router.ts) | §2.7、§3.2.4、§8 与[网关指南](../gateway/operations.md) |
| 主会话完成通知 | [notifications](../../packages/mobile-protocol/src/notifications.ts) | §5.15；可选 notification/subscribe，独立于聊天订阅 |
| 已有定时计划管理 | [schedules](../../packages/mobile-protocol/src/schedules.ts) | §5.16；记录/状态 CAS 与投递证据，按实际 Host 服务及扩展开放 |
| 可信插件交互 | [plugin-interactions](../../packages/mobile-protocol/src/plugin-interactions.ts) | §5.17；可信 provider 注册、单次租约及闭合效果，独立于只读工具 metadata |
| APK 更新 | [update](../../packages/mobile-protocol/src/update.ts) | §15 |

## 0. 标记与范围

### 0.1 状态标记（全文统一）

| 标记 | 含义 | 适用范围 |
|---|---|---|
| ✅源码确认 | 在 DSH 0.2.1-rc.2 安装包类型/实现中直接读到（引用 `implementation-facts.md` 节号） | DSH 行为 |
| ✅已运行验证 | 真实 DSH 进程上的探针/桥接实测：`tools/protocol-probe`（P0 范围，§F、`p0-probe-report.md`）与 `tools/bridge-probe`（P1：协议/bridge 行为，`p1-bridge-report.md`） | DSH 行为 + P1 实现 |
| ⏳待验证 | 只有设计推断，必须由 P1 原型或后续探针证明；**不得当成已实现保证** | 手机/ bridge /Gateway 机制 |
| 【协议定义】 | 本文规定的 `mobile/v1` 规则，不依赖任何未核实的 DSH 事实；实现必须遵守 | mobile/v1 |
| 【P2】/【P3】 | 原设计引入该接口的阶段标签，当前状态见现状表 | 历史来源 |

**实现状态声明**：bridge、Android App、Gateway 中继、附件/交付物、会话组织/队列和手机控制 v2 均有当前实现；测试/构建证据与设备/生产验收分别记录。小米推送尚待开发。可选 `e2ee/v1` 已实现，未协商时 Gateway 仍可读明文，详见[现状表](feature-matrix.md)。原 P1/P2 报告仅作为历史验收证据。

### 0.2 最初 P1 的范围（历史背景）

- 传输：局域网直连 WSS（bridge 自有监听器；官方 Web API 不暴露给手机）。
- 方法：会话列表/历史/发送/停止/订阅（含 assistant 流）、pending 交互、设备信息；
  可选（按 caps 开放）：搜索、新建、重命名、fork。
- 安全：设备 Ed25519 身份 + 主机签名的绑定证书 + QR 指纹固定 + 挑战-响应 + authEpoch。
- 不做：终端、设置、插件管理、任意文件浏览、账号体系。帧级 E2EE 是可选能力；未协商时 Gateway 仍是可读内容的中继。

> **P3 追加（2026-10-19）**：`workspace/list` 与 `session/create.workspaceId`（工作区分类与选择，§5.8/§5.9）。
> 只读分类 + 创建时指定归属，不含工作区增删改与归档动作。

### 2026-10-21 协议扩展：会话活动（S19/S20）

只在 App 会话页使用。完整 request/value 类型见 `packages/mobile-protocol/src/activity.ts` 与 `methods.ts`；桥接实现见 `packages/dsh-mobile-bridge/src/activity.ts`。以下均为【协议定义】，接口匹配已安装 DSH 的 `subagents.listDescendants`、`sessionController.follow/page` 和 `jobs.list/get/readAt/kill` 源码与声明。

| 方法 / 同名 capability | 参数 | 语义 |
|---|---|---|
| `session/activity` | `sessionId` | 返回子代理后代目录、精确归属当前会话的 jobs、各能力 support 与 truncated 标记；不含 unowned jobs |
| `session/activity/history` | `sessionId, childSessionId, throughSeq?, beforeSeq?, maxMessages?` | 每次校验子代理后代归属；首读仅取临时 follow opening snapshot 后释放；后续固定 throughSeq 分页；不替换主订阅、不恢复子代理执行 |
| `session/job/output` | `sessionId, jobId, from?, maxBytes?` | `readAt` 非消费读取；from/next 为绝对 UTF-8 字节偏移；lossy 表示保留窗口缺口，truncated 表示仍有下一段；响应按真实序列化字节限幅 |
| `session/job/kill` | `sessionId, jobId, reason?` | 再校验绑定和精确 owner 后请求停止；requested 仅代表请求受理，实际终态需后续列表/输出确认 |

`session/activity` 可在底层服务缺失时返回各 support=false；其余 capability 依服务实际能力公布。无能力的旧 bridge 不影响聊天。子代理 `inactive` 仅表示当前空闲，不代表成功；external/诊断条目无可读本地历史。job 输出不调用消费式 `jobs.read`，不取走模型的一次性结果。所有新方法均遵循既有绑定吊销检查与帧上限。历史 maxMessages 默认 30、上限 100，单次输出原始文本上限 64 KiB（还受帧预算与 chunk 数限制）。

### 0.3 非目标

- 不透传 DSH 官方 Web 信封（`{type:'client-request', rpcId, method, payload}`、`/api/remote.mux` 的
  `open/item/end` 流信封、`$events` 帧）给手机。手机看到的永远是本文定义的 `{t:...}` 帧。
  理由见 §12「协议取舍」。
- 不承诺「按 `lastSeq` 增量恢复」：DSH 官方 `session/follow` **没有 `lastSeq`**（`implementation-facts.md`
  §A5、§C3），bridge 首版也不提供事件 journal。
- 未协商 `e2ee/v1` 时不承诺端到端加密（见 `security.md`）。

### 0.4 方法命名约定（与主设计文档对照）

- 本文与主设计文档 §4.2 的架构级表格**统一使用斜杠形式**；下表保留早期点号速览的历史对照，
  实现与协议包**只使用本文的斜杠形式**：

| 主设计文档速览写法 | 本文规范名 |
|---|---|
| `sessions.list` / `sessions.search` / `sessions.create` / `sessions.rename` / `sessions.fork` | `session/list` / `session/search` / `session/create` / `session/rename` / `session/fork` |
| `session.history` / `session.send` / `session.stop` | `session/history` / `session/send` / `session/stop` |
| `session.follow` | `session/subscribe`（语义 = follow；见 §5.7） |
| `session.projections` / `session.queueUpdate`（旧速览名） | `session/projections`；当前队列写方法为 `session/queue/update`，能力位 `session/queue` |
| `approval.respond` / `question.respond` | `approval/respond` / `question/respond` |
| `pair.claim` / `devices.*` / `push.register`（P3） | HTTP `POST /mobile/v1/pair/claim`（§3.2.2）；`devices.*` 不在 v1 白名单；`push/register` 走 P3 Gateway HTTP |
| （设计文档未列） | `host/info`、`pending/list`、`session/unsubscribe`、`session/subscribeControl`（P2）、`workspace/list`（P3）是本文新增的最小方法 |


---

## 1. DSH 事实约束 → 协议后果

本章把 `implementation-facts.md` 的关键结论翻译成协议规则。实现时如果对某条帧语义有疑问，先回本表。

### 1.1 关键事实速查表

| # | DSH 事实（引用） | 对 mobile/v1 的后果 |
|---|---|---|
| 1 | 业务入口是 `ctx.sessionController`，不是 `ctx.sessions`；后者只是 live SessionStore（§A1、§A2） | 所有会话方法都必须映射到 `sessionController` 的公开方法（表见 §5.1）；不得绕到 `ctx.sessions` 实现业务 |
| 2 | `session/list` 的 wire 参数只有一个保留字段 `_request`；`session/follow` 是 `request`（§A3、§A5） | 手机协议**隐藏**官方 arg 名；bridge 负责「手机 args → 官方 wire args」映射，手机永远传 `{}` / 业务字段 |
| 3 | `prompt` 的 `requestId` 由客户端生成并持久化到 user message；同 `requestId` 重试不产生重复消息（§A4） | `session/send` 必须带客户端 `requestId`；重试规则见 §4.4 |
| 4 | `prompt.mode` 为 `'queue'` 或 `'steer'`：`steer` → `agent.steer`，否则 `agent.followup`（§A4） | 协议保留 `mode` 字段，语义由 DSH 决定；`steer` 不等于取消（取消是 `session/stop`） |
| 5 | `session/follow` 没有 `lastSeq`；返回首帧 `snapshot {header, cursor, records, hasMore, projections, assistantStream?}`，之后 `event`/`assistant-stream`（§A5） | 订阅模型 = snapshot-first；**恢复 = 重连 + 重新 subscribe 拿新 snapshot**（§6.6） |
| 6 | 持久事件 `seq` 严格连续；跳号时官方 follow 直接失败（`lib/index.js:1611–1613`，§A5） | bridge/客户端都不得吞 seq；任何缺口 = 必须重同步（§6.5） |
| 7 | assistant 流是进程内临时状态：`attemptId/revision/index`；baseline 含 `revision/activeAttempt`；`index` dense 0-based；`end.outcome` 为 `committed` / `abandoned`（§C2） | 独立帧类型 `assistant`，与持久 `event` 帧分开；客户端必须实现 rebaseline 状态机（§6.3–§6.5） |
| 8 | 审批/提问有两层：Cordis waterfall 串行 vs Gateway `$events` 广播抢答；只有 owner principal 能答（§B1、§B3） | bridge 不作为「第二个 answerer」，而是作为「一个 owner 事件客户端」参与同一广播（§7、§11 ⏳） |
| 9 | `$events/result` 的 outcome `kind:'rejected'` 表示 **listener 异常**，不是用户拒批；用户拒批是 `{kind:'result', value:'rejected'}`（§B3） | 协议层必须把两者分开（§7.7）；bridge 不得把 `kind:'rejected'` 渲染成「用户拒绝」 |
| 10 | 审批结果词表：`allowed-once`、`rejected`、`cancelled`、`unavailable`；其中 `allowed-once` 是唯一授权（§B2） | 手机可上报的值只有 `allowed-once` / `rejected`；`cancelled`/`unavailable` 只能由 DSH/bridge 产生（§7.3、§7.7） |
| 11 | 新 owner `$events` 连接会收到仍未结算的 live pending 瀑布帧重投；只重投 waterfall，不重放普通 emit（§B4） | pending 必须能在重连后恢复；`pending/list` + 重投帧是恢复通道（§7.6） |
| 12 | 审批审计 ID（`ApprovalRequestId`）与 Gateway `eventId` 是两套身份、无映射；clientId 也会变（§B4） | `pendingId` 必须由 bridge 自己按**持久身份**派生；答复句柄要按重投重新绑定（§7.1） |
| 13 | 提问有 `open`（只能走当前 waterfall）与 `continued`（只能走 `userQuestions.answer`，会 steer 一条用户消息）两条回答路径；重复回答抛 `REPLY_QUEUED`（§B5） | 手机只调一个 `question/respond`；bridge 内部路由；协议暴露 `phase/answerPath` 供 UI 展示（§7.4） |
| 14 | 官方 Web 认证只有 cookie，没有 Authorization/API key/设备证书；官方无 logout/吊销（§D1、§G） | 设备身份与吊销必须自建；手机不复用官方 owner cookie（§3、§8） |
| 15 | `dsh-host-webserver` 允许绑定**具体 LAN IP**，但「把官方 Web API 直接绑 LAN」不是产品方案（§D2、§G6） | P1 用 bridge 自有 TLS 监听器；官方接口只在进程内 loopback 给 bridge 自己用（⏳ §11） |
| 16 | 一次性核销与吊销需要原子持久状态 | 当前 Gateway 用 SQLite 事务保存接入码、绑定、session 与吊销；socket 路由和挑战暂存在内存。原 Cloudflare 比较仅为 §E 历史调研 |

### 1.2 设计原则

1. **语义对齐官方，形状自研**：方法名与字段语义尽量贴官方（`session/list`、`requestId`、`seq`、
   `attemptId/revision/index`），但信封与流多路复用完全自研 `{t:...}`，不追求与官方 wire 互通。
2. **可靠性优先于省流量**：持久事件**不丢 `seq`、不合并、不重排**；单帧过大时只允许「截断内容 + 标记」，
   不允许「忽略某个 seq」。
3. **幂等身份显式化**：发送用客户端 `requestId`；交互操作用 `pendingId`；订阅用 `subId`。
   任何「重试」都必须命中同一身份。
4. **快照优先、增量不做承诺**：首版恢复靠 snapshot + history page + assistant baseline；
   事件真出现缺口时只承诺「消息级重载」，不承诺恢复缺口内的非消息事件（§6.5，透明写清）。
5. **同一帧、两种传输**：LAN 直连与 P3 Gateway 中继上跑的是**同一套 mobile/v1 帧**；
   Gateway 只加路由/鉴权上下文（§2.7），不改业务帧。
6. **安全与功能分离**：协议只定义「能做什么/怎么做」，信任边界与吊销闭环在 `security.md`；
   协议里的 `authEpoch`、`binding/revoked` 是两本文档的接口点。

### 1.3 阶段边界（P1 / P3，先定清楚）

| 能力 | P1（LAN 直连） | P3（Gateway 中继） |
|---|---|---|
| 传输 | bridge 自监听 TLS（自签 + QR 指纹固定）✅ | 手机 → Gateway（**自签 + pin**）；Gateway ↔ bridge 出站 WSS（**自签 + pin + workerCredential**）。**P3a 已落地**（源码 / 进程测试）；真机 4G ⏳ 见 [p3-selfhost-gateway.md](../archive/design/p3-selfhost-gateway.md) |
| 设备身份 | Ed25519 密钥对 + 主机签名绑定证书 | 同一密钥/证书；另由 Gateway 用同一 device 公钥/绑定记录签发 **session token（设备签名续期）** ✅源码确认 |
| 连接鉴权 | 主机直接验设备挑战签名 + 校验 `authEpoch` | Gateway 验 session token + 设备签名后准入；**bridge 仍独立验设备签名 + `authEpoch`**（双端）；gateway-managed 租约 10 min ✅源码确认 |
| 授权权威 | bridge 本地 binding 记录 | bridge 仍是**操作授权权威**；Gateway 镜像 `authEpoch`/吊销用于准入与路由 |
| 一次性码核销 | bridge 进程内串行化 + store 事务内复核（✅ P1 已验证并发 8 路） | Gateway **SQLite 单库事务**原子核销 ✅源码确认（进程测试）；公网爆破面 ⏳ |
| 吊销 | 本地版本 + 立即关 WS | 再加 Gateway 关存量 WS + 拒发 token + bridge 先同步。**操作入口是 loopback admin / CLI**，公网 8443 不提供 `/admin/*` |
| 状态 | ✅ P1 LAN 已运行验证（bridge-probe R1–R6；含并发配对/逐请求吊销） | **P3a 通道已实现**（session / uplink / relay / SQLite）；**推送未做**；**App relay 真机 4G 未验收** ⏳ |

**P1/P3 边界一句话**：P1 的 LAN 路径不依赖 Gateway；P3 只是把同一 mobile/v1 帧搬到一个可信中继上，
并给中继增加「准入（session token）+ 吊销传播」职责，**不把本地授权搬走**。

> P3 的部署形态已改为**自托管 Node.js + SQLite（纯公网 IP，自签 + pin）**，Cloudflare 降为备选；
> 帧与握手语义不受影响。见 [p3-selfhost-gateway.md](../archive/design/p3-selfhost-gateway.md)。

---

## 2. 传输与连接

### 2.1 传输方式

| 场景 | 传输 | TLS | 证书 | 状态 |
|---|---|---|---|---|
| P1 产品路径（LAN） | WSS，bridge 自有监听器 | TLS 1.2+ | 自签证书，手机按 QR 里的 SPKI 指纹固定 | ✅已运行验证（tls-lab pin 正/误 + bridge-probe pinned WSS R1–R6） |
| P3 产品路径（外网） | WSS → Gateway；bridge 出站 WSS → Gateway | TLS 1.2+ | **两端均为自签证书 + SPKI pin**；Gateway↔bridge 另用 worker 凭据 | **P3a 已落地**（进程级）；真机 4G / 推送 ⏳（见 [p3-selfhost-gateway.md](../archive/design/p3-selfhost-gateway.md)） |
| 开发/测试 | `ws://127.0.0.1:<port>` 仅限本机测试客户端 | 无 | 无 | 允许；**不得**用于真机产品 |

规则【协议定义】：

- 产品路径**禁止明文 `ws://`**；手机端不得提供「忽略证书/降级到明文」开关。
- P1 的 TLS 固定目标是证书的 **SPKI SHA-256**（`fp`，QR 提供），不是 CA 链；固定失败即中止连接并且不发送任何设备身份帧。
- P1 bridge 证书建议长有效期（如 10 年）并在证书 SAN 中带上当前 LAN IP；**不依赖**手机做主机名校验，
  因为 LAN IP 会变，身份由「TLS pin + 主机 Ed25519 公钥」双重固定（§3.2）。
- **P2 Android 实现（✅已运行验证，模拟器）**：RN 内置 `fetch`/`WebSocket` 无法为单连接设置自定义 trust store
  （RN 0.88 源码确认；依据见 `docs/archive/reports/p2-spikes.md` §1），因此 App 用自研 Kotlin Expo Module（独立 OkHttp client +
  自定义 `X509TrustManager`）校验证书 leaf 的 SPKI SHA-256；`hostnameVerifier=true` 仅因身份由
  pin + `hostPubKey` 固定（本条明确不依赖主机名校验）。pin 不匹配在 TLS 层中止，**不发送任何设备身份帧**；
  不提供「忽略证书/明文降级」开关。
- 证书轮换 = 重新配对（v1 明确不做平滑轮换；P2 再议）⏳。

### 2.2 端点与监听

- bridge 在**具体 LAN IP** 上监听（例如 `192.168.1.8:3780`），只开放：
  - `wss://<ip>:<port>/mobile/v1`：mobile/v1 主连接；
  - `https://<ip>:<port>/mobile/v1/pair/claim`：P1 配对（§3.2）。
- 依据：官方 `dsh-host-webserver` 拒绝通配地址、允许具体 LAN IP（`implementation-facts.md` §D2），
  但**手机流量不走官方 Web API**：官方接口只在 bridge 进程内以 loopback 使用（§11 ⏳）。
- bridge 必须打印/展示当前监听地址 + 证书指纹，供桌面端生成 QR；**不得**把配对码/设备凭据放进 URL query
  （`implementation-facts.md` §G/§H4：设备 token 不进 URL）。

### 2.3 连接建立顺序与 connection generation

P1（LAN，手机 → bridge）：

```text
手机                                            bridge
 │ ── TLS 握手（校验 QR 固定指纹 fp）──────────────> │
 │ <──────────────── challenge {nonce, hostProof} ─ │
 │ ── hello {deviceId, bindingId, authEpoch, proof} > │
 │ <───────────────────────────── hello_ok {generation} │
 │ ── 之后：req/res、event、assistant、pending 帧 ───> │
```

P3（手机 → Gateway → bridge）：先走 Gateway 的 relay 预置握手（§2.7），成功后仍是同一串
`challenge → hello → hello_ok`，只是方向经过 Gateway 转发。

**connection generation**【协议定义】：

- `challenge` 携带 `hostBootId`（bridge 每次进程启动随机生成）；`hello_ok` 携带 `generation`
  （同一 `hostBootId` 下从 1 单调递增）。
- 手机把 `(hostId, hostBootId, generation)` 只作为诊断/缓存标记；**每次新建 WS 都视为新一代连接**：
  - 丢弃所有 assistant 临时行（§6.3）；
  - 所有旧 `subId` 失效；
  - pending 的**投递句柄**失效，但 `pendingId` 保持（§7.1）；
  - 已持久化的消息缓存（按 `hostId+sessionId+seq`）可保留。
- `hostBootId` 变化（bridge/DSH 重启）⇒ 临时流与 `pendingId` 的派生上下文可能变化：客户端必须以下一次
  `pending/list` 的结果为准，丢弃列表里不再出现的旧 `pendingId`。

### 2.4 帧格式、上限与编码

- 只使用 WebSocket **文本帧**；每帧一个 JSON 对象（UTF-8）。二进制帧不接受。附件以 JSON + 标准 base64
  分片传输（§5.10），不另开 HTTP 路由。
- 顶层必须有字符串字段 `t`（帧类型）。未知 `t` ⇒ `error {code:"protocol/bad-frame"}` 并关闭连接（4xxx）。
- 帧大小上限（`hello_ok.limits.maxFrameBytes` 下发，默认值）：

| 方向 | 上限 | 说明 |
|---|---|---|
| 手机 → bridge | 256 KiB | RPC args、答复足够；超限关闭 `4007` |
| 手机 → bridge（`attachment/chunk`） | 96 KiB 原始字节/片（base64 后约 128 KiB） | 见 §5.10；`hello_ok.limits.attachmentChunkBytes` 以服务端下发为准 |
| bridge → 手机 | 1 MiB | 单条超长工具输出等，按 §6.2 截断并标记 |

- **首屏快照另有独立的交互预算（不占用 `limits`，bridge 侧配置 `snapshotMaxBytes`，默认 192 KiB）**：
  `session/subscribe` 的 `res` 帧按此预算裁剪（§5.8.2）。`maxFrameBytes` 只说明「一帧能多重」，
  而打开会话是交互动作——实测 50 条消息窗口可达 ≈1 MiB（`994836B/264 条`），在公网/中继上会让点开会话
  卡顿数秒。被裁掉的旧记录仍由 `session/history` 取回，且 `session/history` **继续使用帧上限预算**，
  不跟着缩小（翻页是用户显式「加载更多」）。
- 客户端**必须把同一会话的并发 `openSession` 合并成一次 `session/subscribe`**：首屏快照是协议里最贵的
  单帧，重复订阅会把一次打开变成 2–3 次全量传输。

- JSON 约束：对象嵌套深度 ≤ 64；不接受 `NaN/Infinity`；数字只用 IEEE-754 安全整数（时间戳毫秒）。
- 忽略策略：帧内**未知可选字段必须忽略**（为兼容小版本演进）；未知帧类型/未知 RPC 方法不忽略（报错）。

### 2.5 心跳、超时、背压与并发

【协议定义】默认值由 `hello_ok.limits` 下发，客户端必须按服务端值执行：

| 项 | 默认 | 行为 |
|---|---|---|
| `pingIntervalMs` | 25000 | 手机每 25s（±20% 抖动）发 `{"t":"ping","at":<本地ms>}`；收到 `pong` 才算链路健康 |
| `pongTimeoutMs` | 10000 | 超时未见 pong ⇒ 手机主动关闭并重连 |
| `idleTimeoutMs` | 75000 | bridge 超过该时长未收到任何手机帧 ⇒ `bye{4008}` 并关闭 |
| `reqTimeoutMs` | 15000 | 普通 RPC 超时；具体方法覆盖见 §5 |
| 并发 in-flight | 16 | 手机每连接最多 16 个未完成 `req`；超出由手机侧排队（bridge 亦可用 `transport/rate-limited` 拒绝） |
| 出站缓冲上限 | 2 MiB 或 2000 帧（先到者） | bridge 超限 ⇒ `bye{4006}` 并关闭；**不得静默丢帧**；手机重连后按 §6.6 重同步 |
| 连接数 | 每 host ≤ 8 条已认证连接；每 binding 1 条活跃连接 | 未完成 hello 的握手另限 8 条，直连与 relay 共用；见 §2.6 |

- 心跳是**应用层 JSON ping**，不依赖 WS ping/pong（RN 的 WebSocket 对底层 ping 控制有限）。
- 手机在后台被系统冻结后，重连时不得假设服务端仍保留旧状态：按新一代连接处理。
- 当前 App 在服务端 `maxInFlight` 之外设本地 `maxQueuedRequests`（默认 64，可设 0）；等待队列超限立即本地拒绝，不新增协商字段。RPC 总时限从调用入口计起，覆盖排队、请求 ID 准备、派发及响应；超时或取消后的等待请求不得迟到派发。详见 §4.2。

### 2.6 多连接与 supersede

- 同一 `bindingId` 允许同时只有 1 条活跃 mobile/v1 连接。新连接通过签名及当前绑定校验并获准进入已认证状态后，bridge 对旧连接发 `bye{4005,"superseded"}` 并关闭，再向新连接发送 `hello_ok`；旧连接上的订阅随之结束。
- 直连 socket 与 Gateway 虚拟连接共用准入预算：最多 8 条已认证连接，另有最多 8 条未完成 hello 的握手。已经通过 hello、等待 E2EE 完成的连接占已认证预算。未认证请求不能凭自报 binding 或 linkId 踢掉旧连接；已认证容量满时仍允许有界握手，成功证明同绑定的重连可替换它，其他新绑定以 `transport/rate-limited` / `4011` 拒绝。关闭立即释放本地预算，迟到 close 事件不重复释放。
- hello 与 E2EE 认证在异步验证完成后复核连接状态和当前绑定授权。重复握手、期间关闭/吊销不能发布迟到 ready 或业务快照；E2EE 失败保持关闭，不降级。
- 不同手机（不同 `deviceId`/`bindingId`）可同时连接同一 host；pending 交互按「广播给所有在线
  `operator` 设备、第一个答复者结算」处理（§7.5）。
- 多电脑（多 host）由 App 侧编排：界面仍有一个当前电脑，通知监督器可为其他启用提醒或后台连接的电脑建立独立连接；协议不承载跨 host 路由。当前电脑复用其主业务连接，同一 host/binding 不能因通知另建竞争连接。

### 2.7 P3：Gateway 中继预置握手（同一 mobile/v1 帧，Gateway 只加路由/鉴权上下文）

P3 的连接分两段，**手机 ↔ bridge 的业务帧与 P1 完全相同**：

1. 手机连 `wss://<gateway>/v1/connect`。
2. Gateway 发 `relay/challenge {nonce, gatewayId, expiresAt}`。
3. 手机发 `relay/hello {sessionToken, hostId, deviceId, bindingId, proof}`；Gateway：
   - 验 session token（哈希比对/过期/`deviceId` 归属）；
   - 用 Gateway 库里的 binding 记录验设备签名（证明持有设备私钥，防 token 被窃后单纯重放）；
   - 查 host 在线（presence）与 binding 未吊销。
4. Gateway → `relay/hello_ok {route:{hostId, linkId}, gateway:{id, version}}`，并向目标 host 的 uplink
   发 `link/open {linkId, bindingId, deviceId, authEpoch, deviceAuthEpoch, role}`。
5. bridge 收到 link 后，**对手机发 `challenge`**（自己的 nonce）→ 手机 `hello`（设备签名）→ `hello_ok`。
   也就是说：**bridge 的本地鉴权不因经过 Gateway 而省略**。
6. 之后双向帧由 Gateway 原样转发（`link/frame` 包壳只承载路由上下文）；bridge 的内部 uplink 控制面
   （`uplink/hello`、`auth/sync`、`link/open|close|revalidate`、`uplink/frame`）手机不可见。

Gateway↔bridge 内部帧（内部协议，不是 mobile/v1 的一部分）：

| 帧 | 方向 | 用途 |
|---|---|---|
| `uplink/hello {}`（worker 凭据在握手头/凭据中） | bridge→GW | 注册 worker 身份、dsh/bridge 版本、caps |
| `uplink/hello_ok {workerId, gateway}` | GW→bridge | uplink 就绪 |
| `auth/sync req/res` | bridge→GW | 重连后**先同步授权快照**（binding 列表、`authEpoch`、`deviceAuthEpoch`、吊销）再接受 relayed 操作 |
| `link/open` / `link/close` / `link/frame {linkId, frame}` | 双向 | 逻辑通道与帧转发 |
| `link/revalidate req/res` | GW→bridge 周期 | P3 存量连接的周期性再授权（§8.5） |

> Gateway 在 v1 仍是**可信中继**。未协商 `e2ee/v1` 时它可读内容；协商后只见外层路由与长度，不解析会话语义（见 `security.md`）。
> 它增加的是「准入 + 路由 + 吊销传播」，不是业务逻辑。

### 2.8 关闭码（bye.code，复用 WS close code）

| code | 含义 | 客户端处理 |
|---|---|---|
| 1000 | 正常关闭（客户端发起 `bye`） | 不重连 |
| 4001 | `revoked`：binding 已吊销 | 进入「需重新配对」，清凭据 |
| 4002 | `version-unsupported` | 提示升级 App/插件，不无限重试 |
| 4003 | `auth-failed`（挑战/签名/证书/epoch 失败） | 见 §3.6；epoch 不匹配则提示重新配对 |
| 4004 | `auth-timeout`（challenge 后未按时 hello） | 重连 |
| 4005 | `superseded`（同 binding 新连接） | 不重连（另一条连接在跑） |
| 4006 | `backpressure` | 重连 + 按 §6.6 重同步（**出站缓冲溢出**：瞬时拥塞，重连有意义） |
| 4007 | `frame-too-large` | 说明客户端 bug；修复前不重试同一帧 |
| 4008 | `idle-timeout` | 前台恢复时重连 |
| 4009 | `host-restart`（bridge/DSH 重启） | 自动重连 + 重同步 |
| 4010 | `relay-auth-sync-required`（P3，bridge 未完成授权同步） | 等待/退避重连 |
| 4011 | `rate-limited` | 指数退避 |
| 4012 | `gateway-link-rejected`（P3，Gateway/bridge 拒绝 link） | 看 `details.reason`：吊销→重新配对；离线→等 host |
| 4013 | `tls-required`（客户端尝试明文/证书 pin 失败后的服务端提示） | 视为配置错误 |

---

## 3. 握手与设备认证

### 3.1 设备与主机身份（Ed25519）

【协议定义】

| 身份 | 生成方 | 存储方 | 派生/格式 |
|---|---|---|---|
| 设备密钥对 `deviceKey` | 手机首次启动生成 | **P2 实现**：原生 Expo Module `DshMobileNative`（Ed25519 软件 seed + Android Keystore AES-256-GCM 包装；私钥不出原生安全存储；Keystore 本身不支持 Ed25519，见 `security.md` §5.1 / `docs/archive/reports/p2-spikes.md` §2.4） | 私钥不出安全存储；公钥 `devicePubKey` = 32B Ed25519 |
| `deviceId` | 手机 | 手机 | `"d_" + lowercaseHex(sha256(devicePubKey))[0:32]` |
| 主机身份密钥 `hostKey` | bridge 首次运行生成 | bridge 安全位置（P1 原型待定 ⏳：优先 DSH credentials provider，其次受保护文件；**永不打印/不入库**） | 主机 Ed25519 私钥；公钥随 QR 给手机 |
| `hostId` | bridge | bridge（持久） | `"h_" + lowercaseHex(sha256(hostPubKey))[0:32]` |
| `bindingId` | bridge 配对时生成 | 双方 | `"b_" + lowercaseHex(random16B)` |

- 手机与 bridge 都**不得**用 `deviceId/hostId` 当秘密：它们是公开标识符。
- `deviceId` 由公钥派生 ⇒ 同一设备密钥换绑定/换电脑时 `deviceId` 不变；换机/重装 Keystore 失效 ⇒ 新 `deviceId`，
  必须重新配对（`security.md` §5.4）。

### 3.2 配对（P1：LAN 扫码，一次性码）

#### 3.2.1 QR 载荷

```jsonc
// dshmobile://pair/v1?...（URL 编码前的字段语义）
{
  "v": "mobile/v1",
  "u": "wss://192.168.1.8:3780/mobile/v1", // bridge 监听地址
  "h": "h_2f...",                          // hostId
  "hn": "书房 PC",                          // 展示名
  "hk": "<base64url hostPubKey 32B>",      // 主机身份公钥（证书信任根）
  "fp": "<base64url sha256(TLS SPKI)>",    // TLS 固定指纹
  "c": "K7Q2-M4XZ",                        // 一次性配对码
  "exp": 1760000060000                      // 过期时间（毫秒）
}
```

- 配对码：Crockford Base32，8 字符（40 bit 熵），**一次性、60 秒有效、限速、原子核销**。
- 二维码只在桌面端本机展示（bridge 插件 UI/终端），不写日志；手填兜底 = 用户输入 `u` + `c`。

#### 3.2.2 配对端点

`POST https://<host>/mobile/v1/pair/claim`（必须走已固定的 TLS 连接）

请求：

```jsonc
{
  "v": "mobile/v1",
  "code": "K7Q2-M4XZ",
  "device": {
    "deviceId": "d_9a...",
    "pubKey": "<base64url 32B>",
    "platform": "android",
    "appVersion": "0.1.0"
  },
  "claimProof": { "alg": "Ed25519", "sig": "<base64url>" },
  "push": { "provider": "xiaomi", "regId": "<P3 才有，P1 省略>" }
}
```

- `claimProof` 的签名内容见 §3.3.4（设备证明自己持有私钥，避免别人拿泄露的码绑定任意公钥）。
- bridge 必须校验 `device.deviceId` 确实由 `device.pubKey` 派生（§3.1），不一致 ⇒ `auth/pairing-code-invalid`。

响应：

```jsonc
{
  "host": { "hostId": "h_...", "name": "书房 PC", "platform": "windows", "dshVersion": "0.2.1-rc.2",
            "bridgeVersion": "0.1.0" },
  "binding": { "bindingId": "b_...", "role": "operator", "authEpoch": 1 },
  "certificate": { "v": "mobile/v1", "kind": "binding-certificate", "hostId": "h_...",
                   "hostName": "书房 PC", "hostPubKey": "<base64url>", "deviceId": "d_...",
                   "devicePubKey": "<base64url>", "bindingId": "b_...", "role": "operator",
                   "authEpoch": 1, "tlsFp": "<base64url sha256(SPKI)>",
                   "issuedAt": 1760000000000, "expiresAt": 1775520000000,
                   "sig": { "alg": "Ed25519", "sig": "<base64url>" } },
  "endpoints": { "wss": "wss://192.168.1.8:3780/mobile/v1" }
}
```

绑定证书规则：

- **由主机身份密钥签名**（`hostKey`），手机用 QR 里的 `hk` 验签；这是「这台电脑 = 这把主机钥匙」的 TOFU 信任锚。
- 字段序列化顺序**固定为**：`v,kind,hostId,hostName,hostPubKey,deviceId,devicePubKey,bindingId,role,authEpoch,tlsFp,issuedAt,expiresAt`
  （无空白 JSON，字符串/整数/布尔），签名内容 = `"DSHMOBILE-CERT-V1\n" + 该 JSON 文本`。
- `role` v1 只有 `"operator"`；`authEpoch` 初始为 1，每次重新配对/权限变更/吊销递增（§8）。
- `tlsFp` 是**LAN 直连**时固定主机监听器证书的 SPKI 指纹；relay 路径下手机 TLS 对端是 Gateway，
  不使用 `tlsFp` 校验 Gateway（见 §3.3.1），主机身份由 `hostPubKey` + `hostProof` 保证。
- `expiresAt` 默认 180 天，可配置；v1 到期 = 重新配对（自动续期 P2+ ⏳）。

#### 3.2.3 配对状态机、原子核销、限速与幂等重试

【协议定义】配对码不是「一次性布尔值」，而是有中间状态的认领记录：

```text
available ──claim(code, devicePubKey)──> claiming(claimId, devicePubKey, t)
claiming  ──签发并持久化证书成功──> claimed(certificate, claimedAt)
claiming  ──同 devicePubKey 重试──> 继续原 claim（同 claimId，幂等；不重复消费）
claiming  ──不同 devicePubKey / 超时──> invalid/expired
claimed   ──同 code+devicePubKey 重试（窗口内）──> 返回同一证书（duplicate:true）
claimed   ──不同 devicePubKey──> auth/pairing-code-used
```

- 状态转换必须在 bridge 的同一存储事务/单线程临界区内完成：`available → claiming` 时**同时**记录
  `claimId`、`devicePubKey`、`codeHash`、开始时间；`claiming → claimed` 时**同时**持久化证书与结果。
  不允许「先消费码，再异步发证书」而没有 claiming 记录——否则发证失败/响应丢失后无法重试。
- ✅ P1 实现（bridge-probe/unit 已验证）：claim 按 manager 串行化；`available→claiming` 在 store 事务内**同时预留
  `bindingId`**；签名在事务外；`claiming→claimed` 事务内复核 `state/devicePubKey/bindingId` 后才创建 binding。
  并发同设备返回同一 bindingId/证书；并发不同设备只允许一个赢家。
- 校验配对码时哈希比较使用常量时间；码在 bridge 内存中单线程处理（P1 无 Gateway）。
- 限速：每来源 IP 每分钟 ≤ 5 次失败尝试，超过则 `auth/pairing-rate-limited`；每码只允许绑定一次
  `devicePubKey`（同码同设备重试不算第二次）。
- **响应丢失的幂等窗口**：`claimed` 记录保留 120 秒；同一 `code + devicePubKey` 在窗口内重试返回
  **同一证书**（`duplicate:true`），不同公钥 ⇒ `auth/pairing-code-used`。
- 码错误/过期/已用统一返回 `auth/pairing-code-invalid`（不区分，防枚举）；`claiming` 超时（例如 30s）
  允许回到 `expired`，不得被其它设备接管。
- bridge 重启后 `claiming/claimed` 记录若未持久化则不可恢复；此时同码重试失败，手机必须重新扫码——
  这是明确的失败语义，不能报成功。

#### 3.2.4 Gateway 配对与 session token

当前 HTTP 路由由 [routes.ts](../../packages/gateway/src/routes.ts) 定义：设备通过一次性接入信息登记后，发起设备签名挑战并取得 session token。实际请求字段、有效期与校验以 routes 和 [App Gateway 客户端](../../apps/mobile/src/protocol/gateway-auth.ts) 为准。session token 在 SQLite 中以哈希保存；当前没有旧草案的 accessJwt / refresh API。

通过 Gateway 连接还需 relay/challenge 与 relay/hello 的设备签名、有效 binding 和在线已同步 uplink。之后仍独立完成 bridge 的 challenge/hello。绑定证书由主机签发，Gateway 不替代主机身份根。

### 3.3 连接挑战-响应

#### 3.3.1 `challenge`（bridge → 手机，连接后的第一帧）

```jsonc
{
  "t": "challenge",
  "v": "mobile/v1",
  "hostId": "h_...",
  "hostName": "书房 PC",
  "hostBootId": "hb_7c1e...",
  "nonce": "<base64url 32B 随机>",
  "issuedAt": 1760000000000,
  "expiresAt": 1760000030000,        // nonce 有效期 30s
  "transport": { "kind": "lan" },    // P3 时 kind:"relay", relay:{gatewayId,linkId}
  "hostProof": { "alg": "Ed25519", "sig": "<base64url>" }
}
```

- `hostProof` 让手机在发送自己身份前确认「TLS 后面的主机钥匙确实是绑定时那把」：
  签名内容 = `"DSHMOBILE-HOST-PROOF-V1\n" + nonce + "\n" + hostId + "\n" + transportKind`。
- 手机收到 `challenge` 后必须先本地校验（不满足则**不发 hello**，直接关闭并提示重新配对）：
  `v` 支持；`hostId` 与绑定记录一致；`hostProof` 用绑定里的 `hostPubKey` 验签通过；
  绑定证书未过期；`transport` 与当前路由一致（LAN/relay）。
  **TLS 校验必须按 transport 分支，不能无条件拿主机 LAN 证书指纹去比**：
  - `transport.kind === "lan"`：手机 TLS 对端是主机自己的监听器，要求证书 **SPKI 指纹 == 绑定 `tlsFp`**；
  - `transport.kind === "relay"`：手机 TLS 对端是 **Gateway**（**自签证书 + gateway pin**，见 `security.md` §4.2 与
    [p3-selfhost-gateway.md](../archive/design/p3-selfhost-gateway.md) §4.1），
    校验 Gateway 证书链/主机名（可选额外固定 Gateway 公钥）；**不得**要求 Gateway 证书的 SPKI 等于
    主机 LAN 证书的 `tlsFp`。主机身份仍由第二层 `hostPubKey` + `hostProof` + 绑定证书保证。
  - `transport.kind` 与当前连接路径不一致、或 relay 下把 `tlsFp` 当 Gateway 指纹使用 → 直接失败。

#### 3.3.2 `hello`（手机 → bridge）

```jsonc
{
  "t": "hello",
  "v": "mobile/v1",
  "nonce": "<echo challenge.nonce>",
  "hostId": "h_...",
  "deviceId": "d_...",
  "bindingId": "b_...",
  "authEpoch": 3,
  "proof": { "alg": "Ed25519", "sig": "<base64url>" },
  "app": { "name": "dsh-mobile", "version": "0.1.0", "platform": "android" },
  "caps": ["session/list", "session/send", "session/subscribe", "approval", "question"]
}
```

- `caps` = 客户端**要求**的能力；bridge 缺任一项 ⇒ `error{protocol/unsupported-capability}` + `4002`。
- `authEpoch` 必须等于 bridge 当前 binding 的 `authEpoch`（严格相等，不是「大于」；见 §8）。
- 设备签名内容 = `"DSHMOBILE-AUTH-V1\n" + nonce + "\n" + hostId + "\n" + deviceId + "\n" + bindingId + "\n" + authEpoch`
  （十进制字符串；`\n` 为换行字节）。签名绑定 nonce ⇒ 防重放；绑定身份字段 ⇒ 防跨 host/binding 重放。

#### 3.3.3 `hello_ok`（bridge → 手机）

```jsonc
{
  "t": "hello_ok",
  "v": "mobile/v1",
  "hostBootId": "hb_7c1e...",
  "generation": 7,
  "host": { "hostId": "h_...", "name": "书房 PC", "platform": "windows",
            "dshVersion": "0.2.1-rc.2", "bridgeVersion": "0.1.0" },
  "binding": { "bindingId": "b_...", "role": "operator", "authEpoch": 3,
               "certificateExpiresAt": 1775520000000,
               "authMode": "lan-local",            // "lan-local"(P1) | "gateway-managed"(P3)
               "authLeaseExpiresAt": 1760000600000 }, // 仅 gateway-managed；到期必须重新 auth/sync
  "caps": ["session/list", "session/search", "session/create", "session/rename", "session/fork",
           "session/history", "session/send", "session/stop", "session/subscribe",
           "session/projections", "session/assistantStream", "pending/list", "approval", "question",
           "host/info"],
  "limits": { "maxFrameBytes": 1048576, "pingIntervalMs": 25000, "pongTimeoutMs": 10000,
              "idleTimeoutMs": 75000, "reqTimeoutMs": 15000, "maxInFlight": 16,
              "pendingRetentionMs": 3600000 },
  "time": 1760000000123
}
```

- `binding.authMode`：
  - `lan-local`（P1 单机）：本地授权为准，无租约；
  - `gateway-managed`（P3）：必须同时检查 `authLeaseExpiresAt`；到期未续租 ⇒ `bye{4010}`，拒绝新 `req`。
- `caps` 是 bridge 实际启用的能力（手机只能使用交集）；`limits` 是服务端限制（客户端不得超限）。

#### 3.3.4 签名上下文总表

| 场景 | 签名者 | 签名内容（UTF-8，`\n` 分隔） |
|---|---|---|
| 配对 claim | 设备 | `DSHMOBILE-PAIR-CLAIM-V1\n{code}\n{hostId}\n{deviceId}` |
| 绑定证书 | 主机 | `DSHMOBILE-CERT-V1\n{证书体固定序 JSON}` |
| challenge 主机证明 | 主机 | `DSHMOBILE-HOST-PROOF-V1\n{nonce}\n{hostId}\n{transportKind}` |
| hello 设备证明 | 设备 | `DSHMOBILE-AUTH-V1\n{nonce}\n{hostId}\n{deviceId}\n{bindingId}\n{authEpoch}` |
| P3 relay 准入 | 设备 | `DSHMOBILE-RELAY-AUTH-V1\n{nonce}\n{gatewayId}\n{hostId}\n{deviceId}\n{bindingId}` |

签名值统一为 Ed25519 raw 64B 的 base64url（无 padding）；公钥为 raw 32B base64url。

### 3.4 authEpoch 与授权版本

【协议定义】两层版本（P3 完整，P1 只用第一层）：

| 版本 | 作用域 | 语义 |
|---|---|---|
| `bindingAuthEpoch` | 一个 `bindingId` | 该设备在本 host 的授权版本；重新配对、角色变更、单 binding 吊销时 +1 |
| `deviceAuthEpoch` | 一个 `deviceId`（P3，Gateway 权威） | 整机吊销/恢复时 +1；bridge 通过 `auth/sync` 镜像 |

规则：

1. 手机 `hello.authEpoch` **必须等于** bridge 当前 binding 的 `bindingAuthEpoch`，否则返回
   `auth/epoch-mismatch`（连接级错误，伴随 `bye{4003}`；见 §3.6）；
   不得用「大于即通过」或客户端自行取大。
2. relay 时 Gateway 校验 session token、device、binding 及吊销状态，并由数据库提供该 binding 的 `authEpoch` 给 link；具体实现见 connect.ts / router.ts。`deviceAuthEpoch` 为原设计概念，当前设备表没有独立该字段。
3. 任何版本不匹配 ⇒ 手机进入「需重新同步授权」状态：先尝试 `pending/list`（LAN 直接连接时）或重新取得
   session token（relay）；仍失败 ⇒ 提示重新配对，**不得**用旧证书/失效 token 反复重连。
4. **当前授权租约**：relay 虚拟连接带 `authLeaseExpiresAt`，定期再授权并逐请求复查；当前 LAN 本地配对连接没有 Gateway 租约。原 gateway-managed LAN/offline-lan 方案不作为已实现保证（§8）。

### 3.5 版本与能力协商

- 协议版本字段 `v = "mobile/v1"`；major 不同 ⇒ `hello_ok` 之前的 `error{protocol/version-unsupported}` + `bye{4002}`。
  没有 minor 协商：小版本演进只通过**新增可选字段**与 `caps` 表达。
- `caps` 是字符串数组（能力位），服务端在 `hello_ok.caps` 给出启用集合；手机只使用双方都有的能力。
  v1 能力位命名与方法名一致（斜杠），功能位用短名：`session/list`、`session/search`、`session/create`、
  `session/rename`、`session/fork`、`session/history`、`session/send`、`session/stop`、`session/subscribe`、
  `session/projections`、`session/assistantStream`、`pending/list`、`approval`、`question`、`host/info`；
  【P3】另有条件位 `workspace/list` 与会话组织五位 `session/archive`、`session/unarchive`、`session/pin`、
  `session/unpin`、`session/reorder`（见下）；预留：`session/subscribeControl`【P2】、`relay`/`push`【P3】。
- **计划与可信插件交互可选位**：`schedule/read`、`schedule/history`、`schedule/update`、`schedule/delete`、`schedule/pause`、`schedule/resume`、`schedule/run`（§5.16），以及 `plugin/interactions/v1`（§5.17）。App 仅接受 challenge 提供、hello 请求、hello_ok 接受的交集；单独出现在 hello_ok 的能力不能升级权限，缺失时本地拒绝方法。
- **`workspace/list` 是可选能力位**（§5.8）：bridge 只有在该 Host 上确实存在 `workspaceController` 时
  （web profile，§L9）才下发。手机在 caps 缺失时**必须退回平铺列表**，不得报错、不得禁用新建——
  此时 `session/create` 只接受 `cwd`，`workspaceId` 会被 bridge 以 `workspace/unavailable` 拒绝。
- **会话组织能力位（补，2026-10-21）**：`session/archive`、`session/unarchive`、`session/pin`、
  `session/unpin`、`session/reorder` 五个位**同进同出**。bridge 只在「存在 workspace registry」
  且「controller 同时具备 `archiveSession`、`unarchiveSession`、`pinSession`、`unpinSession`、
  `insertSessionBefore` 五个方法」时下发；缺任意一个 ⇒ 五位全部不下发（对照 §5.8.4）。
  手机必须按位隐藏归档/置顶/拖拽入口，**不得**调用未广告的方法。
  该门控只影响写动作：只要 registry 存在，`workspace/list` 与 `session/create.workspaceId` 照常可用。
- `session/create` 带 `workspaceId` 的可用性**不单独设位**：由 `workspace/list` 位隐含
  （能列就能建；二者共用同一个 `workspaceController`）。新增 `workspace/default-unavailable` /
  `workspace/attach-failed` 等错误码对旧手机是可忽略的新 code（走 `internal/` 兜底展示）。
- bridge 必须做 DSH 版本探测（`implementation-facts.md` §H8/§G）：不支持的 core 版本返回
  `internal/unsupported-dsh-version`，而不是让方法神秘失败。

### 3.6 鉴权失败处理

| 错误码 | 触发 | 手机行为 |
|---|---|---|
| `auth/challenge-expired` | 超过 30s 才 hello | 断开重连（新 challenge） |
| `auth/bad-proof` | 签名/字段验证失败 | 不重试（可能是密钥损坏）；提示重新配对 |
| `auth/unknown-binding` | bridge 无该 binding | 清除本地绑定，提示重新配对 |
| `auth/binding-revoked` | binding 已吊销 | 清除凭据 |
| `auth/epoch-mismatch` | `authEpoch` 不等 | 尝试一次授权同步（P3）/提示重新配对（P1） |
| `auth/certificate-expired` | 绑定证书过期 | 提示重新配对 |
| `auth/role-forbidden` | 方法超出 role | 不重试，隐藏入口 |
| `auth/tls-pin-mismatch` | 手机侧校验失败（客户端不连） | 绝不降级；提示网络被劫持或主机重装 |
| `auth/pairing-*` | 配对阶段 | 见 §3.2.3 |

---

## 4. 帧、错误与幂等

### 4.1 帧总表

| 帧 `t` | 方向 | 阶段 | 说明 |
|---|---|---|---|
| `challenge` | S→C | 握手 | §3.3.1 |
| `hello` | C→S | 握手 | §3.3.2 |
| `hello_ok` | S→C | 握手 | §3.3.3 |
| `ping` / `pong` | C→S / S→C | 全阶段 | §2.5 |
| `req` / `res` | 双向 | ready | §4.2 |
| `error` | S→C | 任意 | 致命错误，随后 `bye`（RPC 级错误用 `res.ok=false`） |
| `bye` | 双向 | 关闭 | §2.8 |
| `notification/event` | S→C | 显式通知订阅 | 主会话实时回合终态，按独立 cursor 去重；旧客户端不被动接收（§5.15） |
| `event` | S→C | 订阅 | 持久事件（§6.2） |
| `assistant` | S→C | 订阅 | 临时 assistant 帧（§6.3） |
| `sub_end` | S→C | 订阅 | 订阅结束及原因（§6.5） |
| `approval/request` | S→C | ready | 待审批（§7.2） |
| `question/request` | S→C | ready | 待回答（§7.2） |
| `interaction/closed` | S→C | ready | pending 结算/撤销（§7.5） |
| `binding/revoked` | S→C | ready | 吊销通知（§8.6） |
| `projection` | S→C | 订阅 | 仅 `session/subscribeControl`【P2】 |
| `relay/challenge` / `relay/hello` / `relay/hello_ok` | 双向 | P3 预置 | §2.7 |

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
- 方法级超时由 `hello_ok.limits.reqTimeoutMs` 决定；`session/send`、`session/subscribe`、`session/create`
  允许 bridge 使用更长超时（建议 ≤ 60s），但必须在 `caps`/`limits` 之外通过文档约定，客户端按 60s 兜底。
- 当前 App 的 `ProtocolConnection.rpc(method, args, timeoutMs?, { signal? })` 支持本地取消；既有三参数调用保持兼容。取消不向电脑发送撤销帧，不回滚已经派发的副作用。`transport/queue-full` 与 `transport/aborted` 是客户端本地失败，不触发连接重连；超时继续使用 `transport/timeout`。
- 本地 RPC 错误的 `details.dispatchState` 为 `not_started`（尚未调用 socket.send）或 `unknown`（已进入派发，效果仍需对账），`details.stage` 标明 admission / queued / preparing / dispatching / awaiting-response。请求派发前先作保守标记，send 抛错也不声称远端必然未执行。排队满、取消、超时、连接关闭均清理本地槽位与监听；派发后的超时/取消不得当作安全重放证明，仍按 §4.4 的方法幂等规则处理。

### 4.3 错误码表

**auth/**

| code | 含义 | retryable |
|---|---|---|
| `auth/challenge-expired` | nonce 过期 | 是（重连） |
| `auth/bad-proof` | 签名/字段不符 | 否 |
| `auth/unknown-binding` | 绑定不存在 | 否 |
| `auth/binding-revoked` | 绑定已吊销 | 否 |
| `auth/epoch-mismatch` | 授权版本不匹配 | 否（需重新同步/配对） |
| `auth/certificate-expired` | 证书过期 | 否 |
| `auth/role-forbidden` | 无该权限 | 否 |
| `auth/pairing-code-invalid` | 码错误/过期/已用 | 否（可用新码重试） |
| `auth/pairing-code-used` | 码已被其他公钥使用 | 否 |
| `auth/pairing-rate-limited` | 配对限速 | 是（退避） |
| `gateway/session-invalid` / `gateway/session-expired` | 当前有状态 session 无效 / 到期 | 否；重新执行设备挑战认证 |
| `auth/refresh-invalid`【P3】 | refresh 无效 | 否（重新配对/登录） |
| `auth/device-revoked`【P3】 | 整机吊销 | 否 |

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
| `session/agent-busy` | Agent 忙态拒收 | 否（由用户决定） | `implementation-facts.md` §A4（官方映射） |
| `session/request-id-conflict` | 同 `requestId` 的在途请求内容不一致 | 否 | bridge 在途幂等表（§4.4） |
| `session/attachment-unavailable` | 宿主无历史图片方法或连接资源已释放 | 否 | §5.10.5，保留占位 |
| `session/attachment-too-large` | 持久图片超过字节、尺寸或像素限制 | 否 | §5.10.5 |
| `session/attachment-busy` | 历史图片读取已达并发上限 | 是 | 稍后读取同一窗口 |
| `session/attachment-read-failed` | 宿主读取失败 | 是 | 不泄露路径或内部诊断 |
| `session/attachment-invalid` | 附件被 DSH 拒绝（模型不支持图片、图片解码/尺寸非法等） | 否 | §A4、§5.10 |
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
| `session/projection-unsupported` | 投影不可用/迁移中 | 否 | §A5（`migration-required`） |

**workspace/【P3】**

| code | 含义 | retryable | 说明 |
|---|---|---|---|
| `workspace/not-found` | `workspaceId` 在电脑上不存在（可能在桌面被删） | 否 | 手机刷新 `workspace/list` 后让用户重选（§5.9.3） |
| `workspace/default-unavailable` | 配置的默认工作区目录不存在且不允许自动创建 | 否 | `details.path`；Host 配置问题（§5.9.2） |
| `workspace/attach-failed` | 会话已创建但归组失败 | 否 | `details.{sessionId,workspaceId}`；会话仍存在，落「未分组」（§5.9.3） |
| `workspace/unavailable` | 该电脑没有 workspace controller | 否 | 非 web profile；正常应靠 caps 协商避免（§L9） |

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

**gateway/【P3】**

| code | 含义 | retryable |
|---|---|---|
| `gateway/host-offline` | 目标电脑不在线 | 是（稍后） |
| `gateway/route-failed` | 路由失败 | 是 |
| `gateway/worker-unauthorized` | worker 凭据无效 | 否 |
| `gateway/link-rejected` | bridge/Gateway 拒绝 link（吊销/不同步） | 否（看 details） |
| `gateway/auth-sync-required` | bridge 未完成授权同步 | 是（退避） |
| `gateway/rate-limited` | 网关限速 | 是 |
| `gateway/upstream-unavailable` | 中继链路不可用 | 是 |

**internal/**

| code | 含义 | retryable |
|---|---|---|
| `internal/bridge-error` | bridge 内部错误 | 视情况 |
| `internal/upstream-error` | DSH 调用失败且未归类 | 是 |
| `internal/upstream-timeout` | DSH 调用超时 | 是（须同身份重试） |
| `internal/unsupported-dsh-version` | DSH 版本不兼容 | 否 |
| `internal/not-implemented` | 能力未实现 | 否 |

### 4.4 幂等与重试矩阵

【协议定义】手机必须遵守；bridge 必须按「同一身份」去重或拒绝（不能只靠超时猜测）。

| 方法/操作 | 重试 | 身份键 | 规则 |
|---|---|---|---|
| `session/send` | ✅ 自动 | `requestId`（客户端生成，永久稳定） | 超时/断线后用**同一 `requestId` + 同一内容**重试；bridge 必须按 `(sessionId, requestId)` **合并在途调用**（见下） |
| `attachment/begin` | ✅ 自动 | `uploadId`（客户端生成） | 幂等：同 `uploadId` 重新 `begin` 返回已收字节与 `nextIndex`；参数不一致 ⇒ `attachment/conflict` |
| `attachment/chunk` | ✅ 自动 | `uploadId` + `index` | 从 `begin/前一片` 返回的 `nextIndex` 继续；同 index + 同内容的重发幂等；跳号/内容变化 ⇒ `attachment/invalid-chunk` |
| `attachment/commit` | ✅ 自动 | `uploadId` | 重复 commit 返回同一 `attachmentId`；TTL 内有效 |
| `attachment/abort` | ✅ 自动 | `uploadId` | 幂等；未知 id 返回成功（无副作用） |
| `session/list`、`session/search`、`session/history`、`session/projections`、`pending/list`、`host/info`、`workspace/list` | ✅ 自动 | 无 | 只读，安全（`workspace/list` 每次现读内存投影，§L6） |
| `schedule/catalog`、`schedule/get`、`schedule/history` | 可重新读取 | session/id；历史 before 游标 | 只读、重核连接后解码；不保证跨翻页完整快照（§5.16） |
| `schedule/update`、`schedule/delete`、`schedule/pause`、`schedule/resume`、`schedule/run` | ❌ 不自动 | 完整记录/状态 CAS；run 另含 requestId | unknown 先对账，不以新 ID 重投；同 run ID 去重不表示客户端应自动重放（§5.16） |
| `plugin/interactions/invoke` | ❌ 不自动 | 连接/会话租约 + actionId + requestId + values | 单次消费，unknown 无效果；相同请求复用窗口与取消边界见 §5.17 |
| `session/create` | ❌ 不自动 | 无（v1） | 非幂等；超时先核实结果，不能用列表差集认领（空白行可能隐藏）；当前 mobile/v1 不传复用 ID，每次调用会新建；带 `workspaceId` 时同样不自动重试（§5.9、§11d） |
| `session/fork` | ❌ 不自动 | 无（v1） | 同上；超时后对账 |
| `session/rename` | ❌ 不自动 | 无（v1） | 超时后 `session/list` 对账 |
| `session/stop` | ❌ 不自动 | 无 | 重复 cancel 可能误伤随后新开的回合；由用户手动重试 |
| `session/archive`、`session/unarchive`、`session/pin`、`session/unpin`、`session/reorder` | ❌ 不自动 | 无 | 会话组织写动作（§5.8.2/§5.8.4）；超时后先 `session/list`（+`workspace/list`）对账再决定。`unarchive`/`unpin` 在上游虽幂等，客户端仍**不得自动重放**（用户可能已改变意图） |
| `session/subscribe` | ✅ 自动（重连后） | `sessionId` | 每次订阅都是新快照；旧 `subId` 失效 |
| `session/unsubscribe` | ✅ 自动 | `subId` | 幂等 |
| `approval/respond` | ✅ 条件重试 | `pendingId` + `value` | 同值重复 ⇒ `ok:true, value:{submitted:true, settleState, duplicate:true, outcome?}`；不同值 ⇒ `interaction/conflict`（见 §7.3/§7.5 的结算确认规则） |
| `question/respond` | ✅ 条件重试 | `pendingId` + `answers` | 同上；`continued` 的 `answer()` 成功只表示**已入队**，见 §7.4 |
| `pair/claim` | ✅ 条件重试 | `code` + `devicePubKey` | 状态机 `available→claiming→claimed`；同设备重试接续原 claim（§3.2.3） |

**`session/send` 的在途幂等（bridge 责任）**【协议定义】：

- 官方 `prompt` 的 `hasPromptRequest` 查重发生在**异步准入之前**（§A4）：已入队/已持久化的消息能查到，
  但两个重叠调用可能都先通过查重。因此 bridge 必须：
  1. 以 `(sessionId, requestId)` 为键维护 in-flight 表：第一个请求进入时登记并转发；后续同键请求
     **附着到同一个结果**，不重复调用 DSH；
  2. 比较同键请求的内容哈希，不一致 ⇒ `session/request-id-conflict`（不得静默取其一）；
  3. DSH 返回后按结果清除 in-flight 记录；若 DSH 返回 `accepted:true`，后续重试走官方查重路径；
  4. bridge 重启会丢失 in-flight 表：若首个请求尚在 DSH 的异步准入中，重启后重试可能产生重复消息。
     客户端在 bridge 重启后应先 `session/list` / `session/subscribe` 对账 `rpcId`，再决定是否重发；
     **v1 不承诺跨 bridge 崩溃的严格 exactly-once**，只承诺「正常重试不重复 + 已持久化消息可查重」。

> 说明：`session/create/fork/rename` 的「不自动重试」是 v1 的**安全默认**。后续可在 bridge 侧为它们加
> 客户端 token 去重（bridge 自建能力，非 DSH 官方语义）【P2】⏳；届时必须同时更新本节。

### 4.5 顺序保证

- 同一 WS 上的帧顺序即发送顺序；同一订阅的 `event` 按 `seq` 升序、连续。
- `res` 与推送帧之间无「因果顺序」保证（例如 subscribe 的 `res` 之后才开始推送，见 §6.1），
  客户端不得假设「看到 event 一定已看到对应 res」以外的更强顺序；一切按 `subId`/`id` 关联。
- 手机对同一订阅的帧处理必须串行（避免 assistant/event 交错导致 UI 状态错乱）。

---

## 5. 会话方法（映射到 `ctx.sessionController`）

### 5.1 方法总表（v1 白名单 = 手机可用的全部 DSH 能力）

| mobile/v1 方法 | args | value | 官方映射（`implementation-facts.md`） |
|---|---|---|---|
| `notification/subscribe` | `{cursor?:{hostBootId,seq}}` | `{cursor,events,reset}` | 可选同名能力；订阅主会话实时回合终态，恢复事件仅静默对账（§5.15） |
| `notification/unsubscribe` | `{}` | `{}` | 取消当前连接的通知订阅，不影响聊天订阅 |
| `host/info` | `{}` | `{host, caps, limits, authEpoch}` | bridge 本地元信息（不涉及 `modelCatalog`；v1 不做模型选择） |
| `workspace/list`【P3】 | `{}` | `{items:[WorkspaceView], archivedSessionIds, pinnedSessionIds?, defaultWorkspaceId?}` | `ctx.workspaceRegistry.list()` 同步投影（§L6）；**非流式**，每次现读 |
| `session/list/page` | `{archived?,workspaceId?,query?,cursor?,limit?}` | `{items,hasMore,total,nextCursor?,titlesPending?}` | 条件能力位同名；按工作区过滤、稳定快照分页，默认 50 条，上限 100 条（§5.8.5） |
| `session/list` | `{archived?}` | `{items:[SessionSummary]}` | `sessionController.list({})`；wire arg 为 `_request`（§A3）；bridge 附派生的 `workspaceId`、按 §5.8.2 过滤、按 §5.8.4 投影顺序 |
| `session/search` | `{query, archived?}` | `{items, hasMore}` | `sessionController.search({query})`（§A3，响应形状已确认）；**非 P1 必需能力**，cap 位按后续阶段开放；保持上游相关度顺序，不投影顺序 |
| `session/create` | `{workspaceId?, cwd?, agentPreset?, allowUngrouped?}` | `{sessionId, agentPreset?, workspaceId?}` | `sessionController.create`；当前桥接不传 `sessionId`，不启用宿主的显式空白复用；`workspaceId` 与 `cwd` **互斥**（§L3、§5.9） |
| `session/rename` | `{sessionId, title}` | `{title, seq}` | `sessionController.rename`（§A3） |
| `session/fork` | `{sessionId, atSeq?, allowMigration?}` | `{sessionId}` | `sessionController.fork`（§A3） |
| `session/archive`【条件】 | `{sessionId, stopActivity?}` | `{archivedSessionIds}` | `workspaceController.archiveSession`（§5.8.2）；`stopActivity` 只有 `=== true` 有效 |
| `session/unarchive`【条件】 | `{sessionId}` | `{archivedSessionIds}` | `workspaceController.unarchiveSession`（§5.8.2）；上游幂等 |
| `session/pin`【条件】 | `{sessionId}` | `{pinnedSessionIds}` | `workspaceController.pinSession`（§5.8.4）；集合顺序 = 最近置顶在前 |
| `session/unpin`【条件】 | `{sessionId}` | `{pinnedSessionIds}` | `workspaceController.unpinSession`（§5.8.4）；上游幂等 |
| `session/reorder`【条件】 | `{sessionId, beforeSessionId?, workspaceId?}` | `{workspaceId, sessionIds}` | bridge 自持手动顺序（§5.8.4）；accounted 会话额外 best-effort 同步 `insertSessionBefore` |
| `session/history` | `{sessionId, throughSeq, beforeSeq?, maxMessages?, turnWindow?}` | `{records, hasMore}` ✅ | `sessionController.page`（§A5；官方 `SessionPage` = `{records, hasMore}`，`records` 与订阅快照同构） |
| `session/attachment` | `{sessionId, attachmentId, offset?, length?}` | `{attachmentId, mediaType, bytes, width, height, offset, length, data, eof}` | 可选持久图片读取，宿主先证明会话引用；§5.10.5 |
| `session/send` | `{sessionId, requestId, mode, content, clientTimeZone?}` | `{accepted:true, duplicate?}` | `sessionController.prompt`（§A4） |
| `session/stop` | `{sessionId}` | `{accepted:true}` | `sessionController.cancel`（§A5） |
| `session/subscribe` | `{sessionId, assistantStream?, maxMessages?, turnWindow?}` | `{subId, snapshot}` | `sessionController.follow`（§A5） |
| `session/unsubscribe` | `{subId}` | `{}` | bridge 本地关闭上游 follow |
| `session/projections` | `{sessionId}` | `{kind:'sequenced',asOfSeq,values}` / `{kind:'migration-required',values}` / `null` | `sessionController.projections`（§A5） |
| `session/subscribeControl`【P2】 | `{}` | `{subId, baseline:{projections}}` | `sessionController.control`（§A5） |
| `attachment/begin` | `{uploadId, sessionId, kind, name?, mediaType?, byteLength}` | `{uploadId, received, nextIndex, chunkBytes, expiresAt}` | bridge 本地暂存（§5.10）；文件在 `commit` 时交 DSH `fileUploads` |
| `attachment/chunk` | `{uploadId, index, data}` | `{received, nextIndex}` | bridge 严格按序拼接 base64 字节（§5.10） |
| `attachment/commit` | `{uploadId}` | `UploadedAttachment` | 图片保留 base64 待 prompt；文件落 DSH receipt（§5.10） |
| `attachment/abort` | `{uploadId}` | `{}` | 丢弃暂存，幂等 |
| `pending/list` | `{}` | `{revision, items:[Pending]}` | bridge 注册表 + `userQuestions` 投影（§B5、§7.6） |
| `approval/respond` | `{pendingId, value}` | `{settled:true, duplicate?, outcome}` | `$events/result`（经 loopback owner 客户端 ⏳ §D3） |
| `question/respond` | `{pendingId, answers}` | `{settled:true, duplicate?, outcome}` | `open`: waterfall；`continued`: `ctx.userQuestions.answer`（§B5） |

- 可选白名单还包括八个 `schedule/*` 方法（§5.16）及 `plugin/interactions/list`、`invoke`、`cancel`（完整前缀均为 `plugin/interactions/`，§5.17），各自受协商能力门控；不是任意宿主 RPC 转发。
- 方法名分隔符是 `/`；命名空间只用于分组，bridge 按完整字符串匹配白名单。
- **v1 不暴露**：terminal、settings、pluginManager、任意文件浏览、模型选择。附件只开放 §5.10 的
  「用户选择的图片/文件上传 + prompt 引用」，**不是**任意路径浏览或读写；不要让协议新增 path 参数。
- **v1 暴露 WorkSpace（P3）**：`workspace/list`、`session/create.workspaceId`，以及 §5.8.4 的五个组织方法
  （归档/取消归档/置顶/取消置顶/组内排序，条件能力位，见 §3.5）。v1 仍**不暴露**工作区
  create/rename/delete、`workspace/follow`（registry 是同步投影，见 §L6）与 `directoryPicker/*`
  （目录选择属桌面能力）。
- `SessionSummary` 只下发手机需要的字段（bridge 裁剪）：`sessionId`、`title`、`running`、`blank`、
  `updatedAt`、`parentSessionId`、`origin`、`cwd`（可脱敏为 basename）、`agentAvailable`、`projections`（裁剪后）、
  `workspaceId`（**bridge 派生**，见 §5.8）、`archived`（归档行，仅在筛选模式允许返回归档行时出现）、
  `pinned`（在置顶集合中；顺序以 `workspace/list.pinnedSessionIds` 为准，该标记只标行）。
  官方字段全集见 §A2（`types.d.ts:160–173`）。

### 5.2 参数陷阱与 bridge 责任

- 官方 wire 的 arg 名不统一：`session/list` 用 `_request`、`session/follow` 用 `request`（§A3/§A5）。
  手机协议**不暴露**这些名字；bridge 负责组装官方 arg，手机侧只用业务字段。
- bridge 必须做参数白名单校验（拒绝未知/多余字段或忽略未知可选字段）并映射为 `protocol/args-invalid`；
  不允许把手机 args 原样透传给 DSH 的严格 wire 校验（会因 arg 名/多键失败）。
- `session/create` 的 `workspaceId` 与 `cwd` 互斥：bridge 必须在本地先拦（`protocol/args-invalid`），
  不要把两个都传给 DSH 换取 `gateway/bad-request`（§L3）。
- 所有方法必须在 `hello` 之后调用；否则 `protocol/not-authenticated`。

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
  bridge 原样传给 `prompt.requestId`（它会持久化到被接受的 user message，§A4）。
- `mode`：`queue` ⇒ 官方 `agent.followup`（排队）；`steer` ⇒ 官方 `agent.steer`（打断并引导）。
  **`steer` 不是取消**；要停止当前回合用 `session/stop`。UI 必须把这两个动作分开。
- `content`：至少一个非空白文本 part 或一个附件 part，顺序即用户选择顺序；文本 part 原样映射，
  `image`/`file` part 的 `attachmentId` 必须先由同一个设备/绑定/会话在 §5.10 上传并 commit。
  bridge 把 `image` 解析成 DSH `PromptContentPart {type:'image',mediaType,data(base64),name?}`，
  把 `file` 解析成 `{type:'file',receiptId}`（receipt 由 DSH `fileUploads` 在 commit 时签发）。
  DSH 的模型能力检查失败会映射为 `session/attachment-invalid`（`MODEL_DOES_NOT_SUPPORT_IMAGES` 等）。
- 忙态/非法附件由官方映射为 `session/agent-busy` / `session/attachment-invalid`（§A4），bridge 原样转成错误码。
- `clientTimeZone` 可选；bridge 透传，用于 DSH 的时间上下文。

### 5.4 `session/stop`（= DSH `cancel`）

- 只取消**当前回合**，**不丢 pending inbox**（§A5）：停止后 pending 卡片不保证立刻消失；
  客户端应等待 `interaction/closed` 帧，而不是本地乐观删除。
- 取消中/取消完成可能与审批 waterfal 的 `signal abort` 相互作用：相关 pending 最终会以
  `interaction/closed {reason:"cancelled"|"unavailable"|"turn-ended"}` 到达（§7.5）。
- 重复 `session/stop` 不自动重试（§4.4）。

### 5.5 `session/history`（= DSH `page`）与分页

```jsonc
{
  "t": "req", "id": "c_20", "method": "session/history",
  "args": { "sessionId": "s_...", "throughSeq": 2086, "beforeSeq": 1950, "maxMessages": 50 }
}
```

- `throughSeq` 必须是**这次 follow 打开帧里的 `cursor`**（官方定义：对应 follow 打开帧的 inclusive log cut），
  或已知的已提交 seq；`throughSeq = -1` 表示空/从头（§A5）。
- 向前翻页用 `beforeSeq`；`page` **不激活 Agent**（冷读，§A2/§A5）。
- 响应形状 ✅：官方 `SessionPage` 为 `{records, hasMore}`（`dsh-api-session-controller/lib/types/types.d.ts:534–537`），
  `records` 是 `{type:'event', event}` 条目，与 subscribe snapshot 的 `records` 同构（便于 UI 合并）。
  bridge 只需按手机协议裁剪单条 `event.data`，不改变 `seq`/`type` 语义；`search` 的响应形状同理见 §A3。

### 5.6 `session/projections`

- 返回官方三种形态之一（§A5）：`{kind:'sequenced', asOfSeq, values}`、`{kind:'migration-required', values}`、`null`。
- `values` 对手机是**不透明对象**；v1 手机不依赖投影内部结构（pending 走 `pending/list`，见 §7.6）。
  bridge 可以裁剪掉体积大的无关投影，但必须保持 `kind/asOfSeq` 语义。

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
- `snapshot.cursor` = 快照时最后一个已提交 seq；后续 `event.seq` 从 `cursor+1` 严格连续。
- `hasMore=true` 表示还能用 `session/history(beforeSeq=...)` 向前翻（与官方 follow `hasMore` 同义）。
- `assistantStream` 是**临时流 baseline**（§C2），不是持久事件；客户端用它重建正在流式的临时行。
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
4. 若连一条都放不下，返回空 `records` + `hasMore:true`，而不是一份会把连接打死的大帧。

`session/history` 同样受限：翻页从 `beforeSeq` 往前，保留**紧邻该边界的最新连续后缀**，
裁掉更旧的记录并置 `hasMore:true`。手机以下一页的 `beforeSeq = 本页最小 seq` 继续向前补齐；
若保留最旧前缀而丢掉新端，丢掉的记录会落在下一页边界之后，造成永久缺口。

传输上限取 `outboundMaxBytes`（默认 1 MiB），并在 `hello_ok.limits.maxFrameBytes` 中下发；
协商 `e2ee/v1` 时，上限作用于最终 `seal` 帧，包含 16 字节认证标签、无填充 base64url 和
JSON 外壳。bridge 使用共享协议的反预算函数预留最大计数器外壳，再留出 5% 的业务响应封装余量；
1 MiB 对应 786383 字节的加密前上限，快照与历史的帧预算再乘 0.95，首屏另受 `snapshotMaxBytes` 约束。
同一 SessionService 对未启用 E2EE 的连接也使用该保守预算，可能返回较小窗口，翻页契约保持一致。
传输层在加密前检查大小、连接状态和背压，避免对未发送的载荷消耗加密计数器；超限时仍可正确解密
`transport/frame-too-large` 错误，而不是因计数器跳号误报 `protocol/bad-frame`。

### 5.8 工作区分类与筛选（P3）

> **实现状态（2026-10-20）**：✅ 已实现并于真实 DSH 验证（`tools/bridge-probe` 场景 `r9`，10/10 断言通过）。
>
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
  工作区变化后手机重调本方法即可（不需要订阅、不需要增量）。依据 §L6。
- `items` 顺序 = 注册表权威顺序（`workspaceIds`），手机不得重排。
- `path` 是 canonical 绝对路径（已 `fs.realpath`）。手机**只用于副标题展示**（可 `shortDir`），
  不得用它反推或拼接文件路径。
- `sessionCount` 是**过滤后**的计数，口径 = `session/list` 的**默认模式**（`archived` 缺省 `hide`，§5.8.2）：
  已排除归档行、subagent 与明确 `blank === true` 的条目。本方法**不带 `archived` 参数**，所以筛选模式为 `show`/`only` 时，
  手机看到的行数会多于 `sessionCount`；**分组标题的计数必须由手机按当前筛选结果自行统计**，
  不要拿 `sessionCount` 去对齐 `show`/`only` 的行数。未分组的数量**不在本响应内**
  （同样由手机统计 `workspaceId === undefined`）。
- `runningCount` 是该 workspace 内**此刻有 Agent 在运行**的会话数，口径与 `sessionCount` 完全一致
  （同一次扫描、同一过滤，`running === true` 的行）。它存在的唯一理由是：手机只加载**当前工作区**的
  会话页（§5.8.5），`SessionSummary.running` 因此永远无法回答「另一个工作区里有没有在跑」——
  首页工作区横条与选择弹窗的「N 运行中」只能来自这里。空闲工作区返回 `0`（宿主看得到，就是事实），
  老 bridge **缺省该字段**，手机此时必须**不显示运行数**，不得当成 0。
  注意：本字段只覆盖**运行中**。审批/提问的按工作区计数由手机用 `pending/list` + 推送帧自算
  （每张卡都带 `workspaceId`，§7.6），不需要新增方法。
- `archivedSessionIds` 是**权威归档集合**（不再是「只读隐藏名单」）：三个筛选模式与
  `SessionSummary.archived` 都以它为准；手机在归档/取消归档成功后用返回值原地更新它（§5.8.2）。
  该数组是追加顺序，**不代表任何显示顺序**。
- `pinnedSessionIds` 是**权威置顶集合，也是置顶块的显示顺序**（最近置顶在前，§5.8.4）。
  **缺省 = 该宿主没有置顶集合**，手机必须隐藏所有置顶入口，不得当成空集合处理。
- `defaultWorkspaceId` 是 **bridge 配置**的默认工作区（§5.9.2），不是 DSH 的首次使用默认工作区
  （后者无公开读接口，见 §L8）。bridge 未配置时该字段缺省。
- 能力缺失（非 web profile 无 workspace controller，§L9）⇒ 该能力位不出现在 `hello_ok.caps` 中；
  手机在 caps 缺失时必须**退回平铺列表**，不得报错。

#### 5.8.2 可见性口径与归档写动作（`session/list` / `session/search` / `session/archive`）

可见性对齐桌面 `sessionVisible()`：`origin === 'subagent'` **永不下发**；归档行由请求里的 `archived`
参数决定（**缺省 `hide`**，与 v1 行为一致）：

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
- 过滤发生在 bridge，**不改 DSH 返回的 `seq`/事件结构**；`SessionSummary` 只是少一行，字段不裁剪。
- 若某 workspace 过滤后 `sessionCount === 0`，`workspace/list` 仍返回该 workspace（与桌面一致：
  空工作区仍显示为分组），由手机决定是否折叠。
- 宿主没有 registry（无 `workspace/list`）时 bridge 读不到归档集合，**不把任何会话当作归档行**：
  `session/list` 返回全部非 subagent、且不为明确空白的行；此时手机也看不到归档筛选入口。
- **手机侧必须把筛选模式放进每一次 `session/list` 请求**，且**不得因为「已有刷新在途」而丢弃一次带新模式
  的刷新**：否则列表会继续描述上一个模式（`archived` 是请求参数，不是本地开关）。这是 2026-10-22 修复的
  真实缺陷，回归用例见 `apps/mobile/test/store.organization.test.mjs`。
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

#### 5.8.3 手机侧分类与筛选（展示约定，非线格式约束）

- 分组顺序 = `workspace/list.items` 顺序，「未分组」固定排最后。
- 新版手机以单个当前工作区驱动列表和新建会话；支持 §5.8.5 能力时将工作区 ID 放入分页请求，
  搜索和归档模式也属于请求作用域。旧宿主仍返回全量摘要，由手机本地筛选。
- 新建会话的默认目标 = 手机上次选择 > `defaultWorkspaceId` > 注册表首个工作区 > 未分组。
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

能力位 `session/list/page` 是可选扩展；旧手机继续使用 `session/list`，新手机在旧宿主上回退到全量读取。

```jsonc
{ "t": "req", "id": "c_page", "method": "session/list/page",
  "args": { "workspaceId": "60bf536e-…", "archived": "hide", "limit": 50 } }
{ "t": "res", "id": "c_page", "ok": true,
  "value": { "items": [], "total": 120, "hasMore": true, "nextCursor": "opaque-token" } }
```

- `workspaceId` 缺省表示全局；`__ungrouped__` 表示未归属会话。`archived` 缺省 `hide`。
- `query` 是对已索引标题、会话 ID、工作目录的字面量、不区分大小写检索，不限定在手机已加载的第一页。
  尚未恢复的历史标题不会成为可搜索标题；摘要恢复后重新搜索可命中。
- `limit` 默认为 50，只接受 1–100 的整数。响应还受帧字节预算约束，实际条数可以少于 limit。
- `total` 是本次查询作用域的全部匹配数量；`hasMore` 为 true 时 `nextCursor` 必须存在。
  手机显式加载更多，按 sessionId 去重追加；工作区选择器不得用当前页条数推导其他工作区为零。
- `cursor` 是 bridge 持有的稳定快照续页令牌，绑定工作区、归档模式和 query，最多保留 60 秒、8 个快照。
  组织状态改变、令牌过期或作用域不匹配时拒绝续页，手机重新加载第一页；不得复用旧页泄露已归档行。
- bridge 将同一时段的上游列表读取合并，并短暂缓存原始摘要；`workspace/list` 的数量统计共享该结果。
  本机会话变更后使缓存失效；归档、置顶和归属仍每次读取最新注册表，失效前的在途结果不得复活。
- 历史标题恢复仅对当前页缺标题项进行，不激活 Agent。后台只读历史生成独立、可失效的持久化摘要；
  读取较慢时返回 `titlesPending: true`，手机在当前作用域有限次重取已加载页，不阻塞首屏或丢弃已追加行。
  已有上游标题始终优先；空会话没有可用文本时保持未命名。

### 5.9 `session/create` 与默认工作区（P3）

> **实现状态（2026-10-20）**：✅ 已实现并于真实 DSH 验证（`r9/create-joins-default`、
> `r9/mutual-exclusion`、`r9/unknown-workspace`、`r9/ungrouped-escape`、`r9/counts-match`）。
>
> **实现补充（bridge 行为，协议未强制）**：bridge 启动时会**主动解析一次**配置的默认工作区
> （调 `workspaceController.create({path})`，天然幂等）。原因：`workspace/list` 是纯读，
> 若从不在启动时物化，新装主机上首个 `workspace/list` 会报不出 `defaultWorkspaceId`，
> 手机的首次「新建」就得先触发一次隐式创建。解析失败只记 warn（不阻塞 bridge 启动），
> 真正 `session/create` 时仍按 §5.9.2 显式失败。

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

- `workspaceId` 与 `cwd` **互斥**（§L3）；同时出现 ⇒ `protocol/args-invalid`，bridge 本地拦截。
- `value.workspaceId` 是**实际生效**的归属：不带 `workspaceId` 创建时该字段缺省（= 未分组）。
  手机用它来立刻把新会话放进正确分组，不必等下一次 `session/list`。
- 不传任何归属参数 ⇒ 沿用现状（DSH `defaultCwd` = 进程 cwd，§L4），会话落「未分组」。
  **这是显式降级路径，不是默认路径**（默认路径见 §5.9.2）。
- 与既有约束一致：`session/create` **无幂等键，不自动重试**（§4.4）。宿主可通过显式 `sessionId` 复用指定空白会话，但 mobile/v1 当前不开放该参数；不传 ID 时宿主生成新会话。App 的延迟创建及失败恢复约定见 §11d。

#### 5.9.2 默认工作区的解析顺序（bridge 责任）

```text
1. 手机本次显式传 workspaceId            → 用它
2. 手机显式要求不归组（allowUngrouped）   → 不传归属参数
3. bridge 配置的 defaultWorkspacePath 能解析出 workspace → 用它
4. 以上都不满足                          → 不传归属参数（落未分组）
```

- 第 3 步的实现：bridge 启动（或首次需要时惰性）用配置的 `defaultWorkspacePath` 调
  `workspaceController.create({path})`。该调用**天生幂等**（同 canonical path 复用既有 workspace），
  因此每次解析都调也不会产生重复工作区。
- `ensureDefaultWorkspace` 配置为 `true` 时允许 bridge `mkdir -p` 后再注册；
  为 `false`（默认）时若目录不存在，bridge 记录 warn 并**让本次 create 失败**，
  返回 `workspace/default-unavailable`（`details.path`）。**不得静默降级到未分组**——
  静默会把「配置写错」伪装成「功能正常」。
- 手机想显式降级时传 `{ "allowUngrouped": true }`，bridge 跳过第 3 步。
- 错误码定义见 §4.3「workspace/」分组（此处不重复列表，避免两处漂移）。

### 5.10 附件上传与 prompt 引用（S14/S15）

> 目标：手机拍照/相册/文件选择后，把字节真正送到电脑端 DSH，并作为 `prompt` 的 content part。
> 约束：WS 入站帧 256 KiB、Dsh `prompt` 接受图片 base64 / 文件 receipt；因此**字节走分片、prompt 只引用
> `attachmentId`**，避免把大 base64 直接塞进 `session/send`。

#### 5.10.1 能力与限制

- `hello_ok.caps` 含 `"attachment"` 才可用。手机在没有该能力时不得展示/启用附件入口。
- 限制由 `hello_ok.limits` 下发，客户端必须按服务端值执行：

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

该方法与上传 `attachment` 能力独立；只有宿主实际提供 `ctx.sessionController.attachment` 时 bridge 才公布 `session/attachment`，客户端也须协商该位。缺能力时保留消息图片占位与文字内容，不调用上传接口或推测磁盘路径。

- 请求：`session/attachment {sessionId, attachmentId, offset?, length?}`。`attachmentId` 必须为历史消息中的 `sha256:<64位小写hex>` 持久图片引用；拒绝上传 `att_` 句柄、路径及额外字段。`offset` 默认 0，`length` 默认且上限 48 KiB。
- 响应：`{attachmentId, mediaType, bytes, width, height, offset, length, data, eof}`。`data` 为当前窗口的标准带 padding base64，`length` 为解码字节数，`bytes` 为整图字节数。响应可因出站 `maxFrameBytes` 缩短窗口；客户端按 `offset + length` 前进，严格校验边界与 `eof === (offset + length === bytes)`，拒绝无进展和元数据变化。
- 原图上限 8 MiB，像素上限 `16 * 1024 * 1024`，单边不超过 16384；只接受 PNG/JPEG/WebP/GIF。共享常量与校验集中在 [session-attachment](../../packages/mobile-protocol/src/session-attachment.ts)。图片超限明确失败，不截断整图或伪装完成。
- DSH 的实际 `attachment({sessionId,attachmentId})` 返回完整 `{attachment:ImageAttachmentRef,data}`，先核对该会话日志引用，再读取持久对象。当前 `dsh-attachment-local` 的 ID 是规范化存储图像字节的 SHA-256，bridge 核对字节数、canonical base64、尺寸和摘要后释放窗口；客户端完成重组后同样可核对摘要。接口不触发 prompt、Agent 恢复或任意路径读取。
- 宿主目前返回完整 base64，窗口化降低的是手机 wire 帧，不是宿主接口内部的单次读取内存。bridge 全局同时最多 2 个在途操作；短时缓存按连接、设备、绑定、连接代次、会话和图片 ID 隔离，最多 4 条/16 MiB/60 秒。缓存入口由宿主证明会话引用；窗口命中不重复读取整份日志，但仍逐次复核绑定、operator、证书、epoch、租约、连接状态与 generation。断连、停止清缓存，迟到宿主结果不得发布或重新缓存；不把连接内缓存当作跨会话授权。
- 错误：`session/attachment-invalid`（会话未引用、格式/完整性不符），`session/not-found`，`session/attachment-unavailable`（无宿主方法/已释放），`session/attachment-too-large`（大小/像素超限），`session/attachment-busy`（并发限额），`session/attachment-read-failed`（宿主读取失败）。只读窗口可显式重试，未确认结果不能显示为图片加载完成。

---

### 5.11 交付物文件读取（S16，主机→手机字节通道）

DSH 的 `present` 工具会把「最终交付文件」以 `deliverables/presented` 持久事件声明给会话
（payload `{turn, callId, files:[{path, description?}]}`，无 size/mediaType；`path` 为主机解析后的
绝对路径）。本节定义手机按需取这些文件字节的通道。事件经既有订阅原样转发（§6.2），手机把它渲染为
交付物卡片；原文件通过声明坐标读取。可选派生 PDF 与关联资源扩展见 §5.11.6，资源只允许根文件目录内的受限相对路径。

#### 5.11.1 能力与限额

- 能力位：`hello_ok.caps` 含 **`"file"`** 才可用。bridge 在 Host 未组合 `fs` 服务时**不**广告该位。
- 限额（`hello_ok.limits`，服务端可收窄）：

| limit | 默认 | 说明 |
|---|---|---|
| `fileReadChunkBytes` | 256 KiB（原始字节） | 单个 `file/read` 窗口上限；base64 后 ≈341 KiB，落在 1 MiB 出站帧上限内。中继路径无更小上限（Gateway WS payload 亦为 1 MiB） |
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
  消费者只做相等性判断。`inWorkspace` **非 `true`** 时（`false` 或字段缺失）手机必须先经用户
  确认才可下载（见 5.11.4）。注意 `file/list` 的 item 里该字段是必填布尔，`file/stat` 里是可选的。
- `file/read {sessionId, target:{seq,index}, offset?, length?, purpose?, expectedVersion?}` →
  `{path, offset, data(base64), length, version?, bytes?, eof, kind}`
  —— 规则：`length` 超限**拒绝不缩短**（`file/too-large`）；`purpose:"preview"` 遇 `kind:"binary"`
  拒绝（`file/binary-unsupported`）；`expectedVersion` 不符 ⇒ `file/conflict`（不是 not-found）；
  `kind` 由主机对首 4 KiB 的 NUL 采样判定，**不用扩展名**。
- `file/read/abort {sessionId, target}` → `{}` —— 幂等 no-op：仅对同连接仍在途的窗口发起协作取消。

#### 5.11.3 授权模型（声明即能力 + 坐标寻址）

一个文件对某会话可读，**当且仅当**该会话持久事件日志存在一条 `deliverables/presented` 声明指向它。
手机**永远只发坐标** `{sessionId, seq, index}`，路径 100% 由主机从自己的事件日志解析——路径注入在此
形式上不存在。这与官方 Web 客户端的坐标寻址一致。**不复用 `attachment/*`**（那是方向相反的上传
状态机，含 20 MiB/条与 64 MiB 全局暂存预算、30 分钟 TTL）。逐请求授权闸门（§8.3）在方法分发之前
执行，`file/*` 自动继承吊销/epoch/lease 检查。

#### 5.11.4 威胁模型与安全规则

`present` 接受主机上任意可读文件（含工作区外，如 `/tmp`、Downloads）——「模型可单方面扩大可取文件
集合」是既有 DSH 语义；但本通道把字节**跨设备传出**（比 Web 的本机打开高一级暴露），故：

1. `file/stat` 返回 `inWorkspace`；手机**只有在 `inWorkspace === true` 时才可直接下载**。其余情况
   ——`false` **或字段缺失**——都必须在首次下载前弹显式确认，展示**完整主机路径**（非 basename、
   非模型描述）。"未知"绝不能被当成"在工作区内"（fail-closed）。
2. 审计只记坐标、offset、字节数、结果与 out-of-workspace 标志；**永不记录内容**。
3. 超限一律拒绝而非截断；文本渲染上限由手机自理（防 OOM）。

`inWorkspace` 是**可选**字段：主机在解析不出会话工作区（会话已归档、主机未组合工作区控制器等）
或包含判定抛错时**省略**它，而不是猜一个 `true`。

**已知限制（有意为之）**：吊销与 epoch 变化只拦截**新请求**（§8.3 闸门在方法分发前执行）；已经
开始的 `file/read` 窗口循环不会被中断，其余窗口会读完。协议因此**不定义** `file/revoked`
（无发射点），客户端不应期待在读取中途收到该码。

#### 5.11.5 错误码

`file/not-found`（坐标无对应声明或文件已消失；坐标形式下越权与不存在**故意不可区分**）、
`file/too-large`、`file/not-regular-file`、`file/binary-unsupported`、
`file/conflict`（retryable）、`file/unavailable`。均不加入 `FATAL_CODES`：
文件读失败是方法级错误，不关闭连接。

上述旧 `file` 四方法**只有坐标寻址**，故这些方法不存在"路径在声明之外"这一失败形态；
在途读的吊销反馈也未实现（§5.11.4 末），因此协议里既没有 `file/outside-workspace`，也没有
`file/revoked`——写进契约却没有发射点的码会让客户端为不可能发生的情况写分支。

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

`file/preview` 仅在可选宿主 `officeToPdf.convert` 和转换 generation 可用时公布，当前格式为 PDF，输入支持 DOC/DOCX/PPT/PPTX（宿主也支持 XLS/XLSX；App 表格不走转换）。源文件先做真实读授权，转换前后核对源路径/版本/大小及引擎代次。PDF 结果最多 64 MiB；bridge 连接/绑定/设备/坐标隔离的缓存全局最多 64 MiB、8 项、TTL 5 分钟，最多 2 个转换，32 个在途扩展操作。App PDF 渲染上限为 32 MiB。`version` 为派生 PDF 身份，`sourceVersion` 为原文件身份，二者不可混用；断连、取消、过期后旧 PDF token 不重建，需重调 `stat`。

两组方法在源文件读准入、各窗口及派生内容发布前复查 operator、绑定、设备、证书、epoch、租约和源版本；连接关闭/服务释放取消任务和清缓存。取消后即使宿主转换忽略信号也不回填。`file/resource/abort` 取消同连接同根的所有资源请求，`file/preview/abort` 取消转换并清该根 PDF 缓存。

新增方法级错误：`file/resource-forbidden`（路径/类型/包含关系拒绝）、`file/preview-failed`（转换失败）、`file/preview-busy`（预算占用）、`file/cancelled`（已取消）；超限和冲突复用 `file/too-large` / `file/conflict`。不加入连接致命错误。App 所有查看器离线运行，HTML 交互框架隔离且渲染阶段不暴露原生消息桥；用户行为和设备验收边界见[App 使用](../app/usage.md#附件与交付物)。

### 5.12 设备工具通道（D1 历史接口与当前 v2）

> §5.12.1–§5.12.6 保留早期 D1/D2 通道的字段与来源，不能从旧 `device` 能力位推定 v2 支持。当前手机控制使用双方显式协商的 `device-control/v2`、来源策略与手机侧资源/任务授权；类型和校验见 [device-control.ts](../../packages/mobile-protocol/src/device-control.ts)，使用及迁移边界见[手机控制](../app/device-control.md)。

当前 v2 的 UI 动作继续复用既有 `effect` 与 `verification: passed|failed|not_checked`，不新增方法或能力位。动作结果可在受限 `result` 内附 `verificationDetails`（`kind`、固定 `reason`、`waitedMs`、`stable`、可选 `changed`）及无图 `observation`。完整 `result` 仍受共享 `maxOperationBytes` 限制，动作后原生观察另设累计 UTF-8 预算。新观察必须由手机权威登记到同一来源/任务/代次/应用，成功登记才返回 `observeRequired:false`；没有新观察或旧 APK 不支持时继续显式观察。静稳/画面变化不等于业务成功，未核验的已派发操作不自动重放。核验策略与设备验收集中在[手机控制指南](../app/device-control.md)。

方向与 §5.11 相反：DSH 侧经 bridge 注册 `device_*` 工具，执行体在手机上。
**首个 bridge→手机的 `req` 方向**（协议此前所有 req 都是手机→bridge）。

#### 5.12.1 能力位与上报

- 能力位：`hello_ok.caps` 含 **`"device"`**；bridge 未组合 `tools` 服务时不广告。
- 手机每次连接成功后**必须**上报 `device/capabilities`（req，手机→bridge）：
  `{tools:[{id, v, granted?, state}]}`，`state ∈ granted|partial|denied|unavailable|unsupported`。
  报告按连接代作废——重连后 bridge 在收到新报告前拒绝一切派发（`device/not-ready`）。
- **自报不算授权**：bridge 以 `StoredDeviceGrant`（持久于 bridge store，含 `authEpoch`——
  epoch 前进即作废）为真相；有效工具集 = 手机报告 ∩ bridge 授权 ∩ 逐请求鉴权。
- 授权入口（D1 唯一）：`device/grant {toolId, scope, expiresAt?}` / `device/revoke {toolId?, scope?}`
  （req，手机→bridge，由手机设置页的「设备工具授权」卡片发起）。桌面侧授予（`grantedBy:"desktop"`）预留给管理界面。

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
- 吊销：派发前 bridge 重跑 `checkConnectionAuthorization`（§8.3 同一实现）——吊销后的 binding 不可经本通道触达。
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

当前队列写方法为 `session/queue/update {sessionId, itemId, action}`，能力位 `session/queue` 仅在宿主暴露 `updateQueue` 时公布。`itemId` 是宿主队列 UserMessage 的真实 MessageId，手机本地乐观行不得当作已确认 itemId。

- `action: {kind:"remove"}` 移除仍在等待的项目。
- `action: {kind:"steer"}` 只适用于仍运行回合的 next-turn 项；宿主确认是否可打断。
- `action: {kind:"edit", content:[{type:"text",text}]}` 在协议中定义且只接受文本；当前 App UI 只提供 remove/steer。
- 成功返回 `{accepted:true}`，随后重读权威 projection；`session/queue-item-not-found` 表示刷新收敛，`session/steer-unavailable` 表示当前不再可打断。其他写操作失败不自动重放。

类型见 [methods.ts](../../packages/mobile-protocol/src/methods.ts)，实现与验证历史见[队列交接](../archive/handoff/2026-10-27-send-while-busy-queue.md)。

---

### 5.14 会话目标管理

可选接口与类型见 [goals.ts](../../packages/mobile-protocol/src/goals.ts)。此接口对接宿主本地 `ctx.goals`，通过 `sessionController.resolveAgent` 定位精确会话 Agent，不伪造用户消息或调用取消回合。

| 方法 / 同名 capability | 参数 | 返回 |
| --- | --- | --- |
| `session/goal/get` | `{sessionId}` | `{goal: GoalView \| null}` |
| `session/goal/update` | `{sessionId, ref:{id,revision}, action}` | `{goal: GoalView \| null, cleared?:{id,revision}}` |

`GoalView` 包含 `id`、`revision`、`objective`、`phase`、`maxGoalRounds`、`roundsStarted`、`createdAt`、`updatedAt`、`activation`，受阻时有 `blockedReason:{code,message}`。持久 `goal` 投影保持宿主真实形状 `{goal:GoalSnapshot,roundsStarted,createdAt,updatedAt}`；`activation` 只来自直接服务读取，取 `armed` 或 `disarmed`，不能由持久 `phase` 推断。服务不可用、读取失败与无目标（`null`）分别表达。

写入 action 为 `{kind:"edit",objective?,maxGoalRounds?}` 或 `{kind:"pause"|"resume"|"clear"}`。编辑至少提供一项；objective 为非空文本，移动通道上限 32000 字符，轮数上限为正安全整数，可低于已开始轮数。编辑保留原阶段和 activation；恢复仅在 active/paused/blocked 且预算有余时由宿主受理。暂停及清除不取消当前回合，clear 返回下一 revision 的 tombstone 并保留会话记录。此扩展不提供 create/complete/block。

读写能力分别按本地服务方法公布，缺少能力时客户端只读。更新要求有效 operator 绑定，并传递界面打开时的目标引用做 CAS；`goal/stale-revision`、`goal/not-found` 与 `goal/invalid-transition` 后刷新权威状态、不自动重放。其他目标错误 `goal/invalid-params`、`goal/unavailable`、`goal/operation-failed` 同样不自动重试。跨主机、连接和会话的在途结果不得影响新范围。

### 5.15 主会话回合结束通知

类型与校验见 [notifications.ts](../../packages/mobile-protocol/src/notifications.ts)，bridge 实现见[通知服务](../../packages/dsh-mobile-bridge/src/notifications.ts)。`notification/subscribe` 为可选能力：客户端确认能力后显式订阅，服务端仅向已协商并订阅的有效连接发新帧。旧 App 不被动接收未知帧；旧 bridge 缺少能力时新 App 关闭完成提醒，既有审批/提问通道不受影响。Gateway 透明转发，不保存会话通知语义。

`notification/subscribe` 接受空对象或上次游标，`notification/unsubscribe` 接受空对象并返回空对象；新连接需重新订阅。游标是 `{hostBootId:string,seq:非负安全整数}`，独立于聊天事件的 `seq`，按电脑/绑定保存。正常订阅与后续实时帧示例：

```json
{"t":"req","id":"n1","method":"notification/subscribe","args":{"cursor":{"hostBootId":"hb_demo","seq":28}}}
{"t":"res","id":"n1","ok":true,"value":{"cursor":{"hostBootId":"hb_demo","seq":28},"events":[],"reset":false}}
{"t":"notification/event","event":{"id":"hb_demo:29","cursor":{"hostBootId":"hb_demo","seq":29},"kind":"session/turn-ended","sessionId":"s_demo","turn":4,"seq":150,"at":1793192400000,"outcome":"succeeded","reason":"completed"}}
```

事件字段：`id` 为宿主启动代次内稳定身份，`cursor` 为通知流位置；`sessionId`、`turn`、`seq`、`at` 分别是源会话、回合、持久源事件序号及毫秒时间戳；`workspaceId` 可选；`reason` 保留宿主原因字符串。`outcome` 为 `succeeded | failed | error | cancelled | interrupted | unknown`，未知原因不冒充成功。

bridge 只处理宿主实时提交的主会话 `turn/end`，排除子代理、恢复种子以及修复/分叉产生的合成结束；无须扫描历史、订阅每个会话或激活 Agent。`completed` 映射成功，`blocked/max-tokens` 映射失败，`error` 映射错误，用户 `aborted` 映射取消，其他中止映射 interrupted；其他原因保持 unknown。回合结束不等于自动继续目标完成，普通工具失败后仍继续运行不产生回合终止通知。

事件环只保留当前 bridge 进程内最近至多 256 项，不是持久通知历史。正常重连返回游标后的 `events` 供静默恢复，不重新弹出历史完成提醒；首次订阅、启动代次变更或游标已超出事件环（含高于当前序号）时返回 `{cursor:当前游标,events:[],reset:true}`。例如传入旧 `hostBootId` 时应更新基线，不能据空 events 宣称离线期间没有任务完成。负数或非法 cursor 返回 `protocol/args-invalid`，非法事件帧返回 `protocol/bad-frame`。

系统通知投递、可见会话抑制、通知按钮及手机待授权使用 App 运行时策略，审批/回答仍调用原有仲裁接口，手机授权仍进入 ControlService。首期只有 App 进程存活期连接，没有超级岛、厂商推送或进程结束后的送达承诺；用户说明见[App 使用](../app/usage.md)。

### 5.16 已有定时计划管理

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

原始 DSH `0.2.1-rc.2` 仅按实际方法提供 catalog/history/启用计划编辑，完整记录 CAS 由宿主执行，bridge 不传它不识别的 expectedStatus。pause/resume/run 及带记录和状态 CAS 的 delete 仅在[仓库 Host 扩展 v1](../../tools/host-extensions/schedule-v1/README.md)的 capabilities 与方法均存在时公布；旧 delete 不用于模拟 CAS。扩展仅支持锁定版本/哈希，目前只应用受控副本，运行中宿主未安装，不宣称整个 engines 范围兼容。

### 5.17 可信插件交互

类型与限额见 [plugin-interactions.ts](../../packages/mobile-protocol/src/plugin-interactions.ts)，服务见[注册表](../../packages/dsh-mobile-bridge/src/plugin-interactions.ts)。可选 `plugin/interactions/v1` 只在 bridge 成功提供 `mobileInteractions` 时公布；可信进程内 provider 通过 `register(callerCtx,definition)` 注册原会话卡片及 handler，随其 Cordis 生命周期退役。这是 bridge 新增服务，不是原始 DSH 的通用 native-action 接口；工具结果的 dsh-mobile/view 或 dsh-go/view 仍只读，不能授予动作权。

| 方法 | args | value |
| --- | --- | --- |
| `plugin/interactions/list` | `{sessionId}` | `{views:[{viewId,token,expiresAt,pluginId,title,text?,actions}]}` |
| `plugin/interactions/invoke` | `{sessionId,viewId,token,actionId,requestId,values?}` | `{status:"completed"|"unknown",effects}` |
| `plugin/interactions/cancel` | `{sessionId,viewId,token}` | `{cancelled:true}` |

actions 含 actionId、label 和可选 fields；fields 是 text、select、multiselect、confirm，支持 required，必填确认须为 true。values 只允许已声明字段与选项，值为 string/string[]/boolean。所有三个接口都要求有效 operator、协商能力及精确会话；bridge 在签发和调用前后复核绑定、证书、authEpoch、连接/授权租约、实际 Agent 和可见非归档会话，不接受工具 metadata 指定的执行路径。

租约绑定设备、实际连接、原会话及 provider；有效 60 秒、单次消费，调用前登记 receipt。相同 requestId 和参数只附着原结果，不同 requestId 返回 consumed、不同参数返回 conflict；进程内 receipt 保留窗口为过期后 120 秒，不承诺重启后幂等。handler 最多等待 3 秒，异常或超时按 unknown 且 effects 必须为空；取消/断连/过期/provider 注销发出 AbortSignal，不能回滚已发生副作用或强制终止任意插件代码，不自动重试。

effects 闭合为 `{type:"insert"|"copy"|"toast",text}` 或 `{type:"refresh"}`，至多 4 个；不接受 URL、命令、JavaScript 或自动发送。App 在原始点击起 3 秒内且仍在同电脑/绑定/连接/聊天与前台才应用效果，刷新/RPC 不续这个期限；insert 还需同 draftRevision。关闭面板尽力取消未用租约，后台/切换退役原作用域，迟到结果丢弃。copy 由新 APK 原生方法复核原期限、前台及 Activity 焦点；旧 APK 缺方法明确不可用。

每次最多 16 张卡、每卡 8 actions、每 action 8 fields、每选择 16 options；单字段文本 1000 字符、values 总量 4096 字节、单卡 16 KiB。返回 insert/copy/toast 分别最多 2000/8000/160 字符；拒绝未知结构。错误使用 `plugin/invalid-params`、`unavailable`、`limit`、`view-expired`、`view-consumed`、`request-conflict`、`handler-failed`。App 界面及原生复制需相应新版本，当前无本阶段截图或设备实测结论。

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
- **v1 传原始 durable 事件，不传已经渲染好的聊天 DTO**。bridge 不得因为「UI 无关」而过滤某个 seq；
  对不认识的类型也照常下发（保留 `type/seq/time/data`，可截断长叶子，见下），由手机 reducer 决定忽略。
- **不得裁剪结构性字段**：`event.type`、`seq`、`time`、`surfaceOp`、`sourceEventSeqs`、`data` 中驱动
  消息归属/替换/工具配对的字段必须原样保留。仅允许对**叶子字符串/大数组**做截断，并在 `event` **帧上**
  （不是原始 event 对象内）置 `"truncated": true` 与可选 `originalBytes`；`seq`/`type` 不变。
  完整内容获取见 §6.2.1。
- `surfaceOp`/`sourceEventSeqs` 等字段按官方语义原样保留（§C1）；手机 reducer 必须实现
  append/replace 语义，不能把每条事件当成一条独立可渲染消息。
- 客户端遇到 `seq != lastSeq+1` ⇒ 按 §6.5 进入重同步，**不得**自行填补/猜测。

#### 6.2.1 展示契约（P2 前定稿）【协议定义】

P1 bridge 只做「原始事件转发 + 长叶子截断」，**不做聊天消息 DTO 化**；手机负责 reducer。要求：

1. **Reducer 输入**：`snapshot.records` 与后续 `event` 帧的原始 `event`（含 `type/seq/time/data/surfaceOp/
   sourceEventSeqs`）；sorts 按 `seq` 单调查询。
2. **必须覆盖**：`user/message`、`assistant/message`、`tool/call`、`tool/result`、`turn/start`、`turn/end`、
   `step/start`、`step/end`、`assistant/attempt`、compaction/replace（`surfaceOp.replace` 删除被替换区间）、
   未知类型（保留占位/忽略但不破坏 seq）。
3. **替换语义**：`surfaceOp:{op:'replace', startSeq, endSeq}` 必须删除区间内的旧节点再加入新节点；
   reducer 不能用「seq 唯一」简单去重；被删除节点上的 UI 状态要清理。
4. **工具配对**：`tool/call` 与 `tool/result` 按 `callId` 配对；结果到达前显示 pending 状态。
5. **长内容**：`event.truncated:true` 时，reducer 保留结构并显示「内容过长/已截断」；完整内容获取
   （`session/eventFull` 或分片）属于 P2+，未实现前不得展示为完整内容。
6. **P2 验收用例**：compaction 前后、replace 区间、工具结果、超长 assistant 文本、未知事件、
   断线重订阅后 reducer 重建，均不得出现重复消息或把模型上下文当聊天消息。

### 6.3 assistant 临时流帧（`assistant`）

```jsonc
// snapshot.assistantStream.revision = 3 是基线；以下每帧 revision = 上一帧 + 1
{"t":"assistant","subId":"s1_...","sessionId":"s_...","frame":{"type":"start","attemptId":"a_...","revision":4,"startedAfterSeq":2080,"turn":12,"step":2}}
{"t":"assistant","subId":"s1_...","sessionId":"s_...","frame":{"type":"chunk","attemptId":"a_...","revision":5,"index":0,"time":1760000001300,"chunk":{ /* DSH chunk 载荷，原样转发 ⏳ */ }}}
{"t":"assistant","subId":"s1_...","sessionId":"s_...","frame":{"type":"chunk","attemptId":"a_...","revision":6,"index":1,"time":1760000001400,"chunk":{ /* ... */ }}}
{"t":"assistant","subId":"s1_...","sessionId":"s_...","frame":{"type":"end","attemptId":"a_...","revision":7,"index":2,"outcome":{"kind":"committed","eventType":"assistant/message","seq":2090}}}
{"t":"assistant","subId":"s1_...","sessionId":"s_...","frame":{"type":"end","attemptId":"a_02","revision":8,"index":0,"outcome":{"kind":"abandoned"}}}
```

规则（与官方 Web 客户端折叠规则对齐，§C2）：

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
   `assistant/attempt` 结算/abandoned 立即退休（§C2）。
6. `chunk` 的内部结构属于 DSH 内容格式，**v1 原样转发**；其 delta 渲染(文本/推理/工具调用)的精确字段
   需要 P1 原型对照 ⏳（`implementation-facts.md` §F：运行中回合的 assistant 增量尚未运行验证）。

### 6.4 回合结束：committed 替换 / abandoned 丢弃

【协议定义】客户端本地状态机（与官方 `ClientAssistantStream` 对齐，§C2）：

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

**透明限制**：官方没有「按 seq 补事件缺口」的 API（§A5/§C3）。因此 v1 的缺口恢复是
**会话消息级**的：重新 subscribe 拿 snapshot（message-aligned 一页）+ history 向前补齐。
缺口期间的非消息事件（例如已在 UI 上出现过的临时工具进度）不会被重放；客户端应把它们标记为
「已失效/不可恢复」而不是伪造。若未来需要真正的 lastSeq 增量，必须由 bridge 自建 journal（P2+ ⏳），
并承担 bridge 持久化/重启语义，不能标成官方能力。

### 6.6 无 `lastSeq` 的恢复流程（首版唯一正确路径）

手机从后台恢复/断网重连后，按以下顺序执行（**不发送 lastSeq**，协议里也没有该字段）：

1. 建立新 WS → `challenge/hello/hello_ok`（新一代 `generation`）。
2. **先拉 pending**：`pending/list`（§7.6），确保审批/提问卡片先就位。
3. 对当前打开的会话 `session/subscribe` → 用新 snapshot 的 `records/cursor/projections/assistantStream`
   全量替换本地该会话的临时视图。
4. 用本地已缓存的最后一条消息定位：若 snapshot `records` 未覆盖更早消息且用户在上滑，
   调 `session/history {throughSeq: snapshot.cursor, beforeSeq: 最早本地消息 seq}` 逐页补齐。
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
  - **同一桥进程生命周期内**：Gateway live pending 重投时 `eventId` 保持不变、`clientId` 变化
    （§B4），bridge 按 `eventId` 找回原 `pendingId`，只更新 `clientId`/投递句柄，不产生新卡片。
  - **不要用 `sessionId+agentId+callId` 推导 pendingId**：`callId` 是工具调用身份，源码不保证一次工具调用
    只产生一次审批请求，内容相同也不代表同一次审批；用 callId 合并会把两次审批合成一次。
- 稳定范围：手机重连、bridge 的 `$events` 客户端重连（Gateway 未重启）⇒ `pendingId` 稳定；
  bridge 进程重启 ⇒ 注册表丢失：若 DSH Gateway 仍在，重投帧可被重新识别（eventId 相同），bridge 可分配
  **新 pendingId** 并通过 `pending/list` 对账；若 DSH 进程重启 ⇒ pending 丢失，旧卡片以
  `host-restarted` 失效。**不承诺跨 bridge/DSH 重启的 pendingId 稳定。**
- 审批没有 durable pending：DSH 重启后不能从会话日志恢复「待审批卡片」；提问可从 `userQuestions`
  投影恢复 active 项（`continued`），但恢复出的是新的 pendingId。
- 手机把 `pendingId` 当不透明字符串；旧 id 答复 → `interaction/unknown-pending`（视为已关闭）。
- bridge 的 pending/list 与答复路径必须使用同一注册表，不能一条路径按 callId 合并、另一条按 eventId 查找。

### 7.2 帧

`approval/request`（broadcast 到所有在线 operator 设备）：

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

- 字段直接对应 DSH `approval/request` 请求字段（§B2：`agent/toolName/callId?/reason?/displayReason?/signal?`）；
  `signal` 不转发（传输层概念）。`pendingId/createdAt/expiresAt/answerable` 是 bridge 补充字段；
  官方不提供时限信息时 `expiresAt` 省略，客户端不得自行推断截止时间。
- 风险/命令全文等富上下文不在官方帧里：v1 只能展示 `toolName/reason/displayReason`；
  P2 可由 bridge 从会话事件补齐（§S8）⏳。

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

- `questions` 形状由 mobile/v1 定义；选项字段与 DSH `AskUserQuestionOption` 对齐为 `{label, description?}`，
  **没有选项 id**；`answers[].selected` 使用选项 **label**（与官方 `AskUserQuestionAnswerItem.selected` 的
  「selected option labels」语义一致）。问题级字段（`id/question/detail/header/options/multiSelect/intent`）
  的完整映射仍需 P1 原型逐字段核对 ⏳（`implementation-facts.md` §B5 只确认了答案值形状与 open/continued 状态机）。
  `pendingId/phase/answerPath/answerable/createdAt/expiresAt` 是 bridge 根据 DSH 请求/投影补充的字段。
- `phase:"open"` 时 `answerPath:"waterfall"`：只能通过当前 live waterfall 回答；
  `phase:"continued"` 时 `answerPath:"answer"`：bridge 走 `ctx.userQuestions.answer(agent, callId, answer)`（§B5）。
- `answerable:false` 时必须带 `unavailableReason`（`unavailable` / `expired` / `turn-ended` / `revoked`）。
- `allowCustom` 是 bridge 补充字段（DSH 的 `AskUserQuestionItem` 没有该字段）；v1 是否允许自由文本由 App 决定，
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

- 审批值白名单**只有** `allowed-once` / `rejected`（§B2：`allowed-once` 是唯一授权；本版本没有 allow-always）。
  `cancelled`/`unavailable` 是 DSH 侧产生的结局，不是手机可上报的值。
- `answers[].id` 必须匹配 `question/request` 里的问题 id；`selected` 是选项 **label** 数组
  （与官方 `AskUserQuestionAnswerItem.selected` 语义一致；`multiSelect:false` 时长度 ≤1）；
  `custom` 可选。与官方 `{answers:[{id, selected, custom?}]}` 的字段/类型映射已由 P1 实测（q1-open/q1-continued 的 durable answers 回读）。✅已运行验证。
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
- 重复到达（同 `pendingId`、同值）：
  - 若已确认结算 ⇒ `ok:true, value:{submitted:true, settleState:"settled", duplicate:true, outcome:{...}}`；
  - 若仍在途/未确认 ⇒ `ok:true, value:{submitted:true, settleState:"submitted", duplicate:true}`，
    不重复转发；
  - 同 `pendingId`、不同值 ⇒ `interaction/conflict`（`details.existingOutcome` 仅在已知时带回）。
- **`$events/result` 返回 ok、或 `userQuestions.answer()` 返回 true，都不能被写成最终结算记录**：
  - Gateway 对迟到/重复 `$events/result` 可能静默忽略但仍回 `{ok:true}`（§B4）；
  - `answer()` 只是把回复入队，最终以 `user/message`/投影关闭为证据（§B5）。
- bridge 的结算记录状态至少区分：`submitted`（已转发）、`confirmed`（有 durable 证据）、
  `closed-unconfirmed`（收到 cancel 但无证据）、`failed`（转发失败）。

### 7.4 `open` 与 `continued` 两条回答路径

| phase | 官方路径 | bridge 实现 | 手机可见行为 |
|---|---|---|---|
| `open` | 当前 `user-questions/request` waterfall 的返回 | 通过 loopback owner 客户端回 `$events/result`（⏳ §D3） | `answerPath:"waterfall"`；仅当 pending 仍 live 时可答 |
| `continued` | `ctx.userQuestions.answer(agent, callId, answer)`，会 steer 一条 `user-question-reply` 用户消息，不经过旧 waterfall（§B5） | bridge 直接调用 Host 服务 | `answerPath:"answer"`；可在之后的新回合中回答；答完后投影在 `user/message` 事件上关闭 |

- 手机**永远只调 `question/respond`**；bridge 必须拒绝用错路径（内部映射为 `interaction/answer-path-mismatch`，
  手机正常情况下看不到该错误码）。
- 重复回答 `continued`：官方会抛 `REPLY_QUEUED`（§B5）。bridge 映射规则：
  - bridge 注册表里已有该 `pendingId` 的答复记录且来自同一设备 ⇒ **幂等成功** `settleState:"queued"`（若已确认则
    `"settled"`），不重复调用；
  - 无本地记录但官方拒绝（可能被桌面/其它客户端回答）⇒ `interaction/unavailable` 或
    `interaction/conflict`。`REPLY_QUEUED` 的映射已实现并由 `pending.test.mjs` 单测覆盖（→ `interaction/conflict`）；
    probe 主路径只覆盖正常回答，不构造 REPLY_QUEUED。✅映射已实现（单测）
- **`open → continued` 是同一 pending 的阶段转换，不是「关闭后重开」**：
  - 当 timed 问题超时/无人 claim、投影把该 call 标成 `continued`（§B5）时，bridge 若仍能关联原
    `pendingId`，应广播 `question/request {phase:"continued", answerPath:"answer"}`（携带同一 `pendingId`），
    并保持卡片可操作；**不发送 `interaction/closed`**。
  - 只有在 bridge 无法证明「同一问题」时（例如 bridge 重启后从投影重建），才把旧卡片以
    `bridge-restarted`/`host-restarted` 关闭，并为投影里的 active 问题分配**新的** `pendingId` 广播。
  - 转换期间到达的手机答复：bridge 以**当前可验证状态**路由（live waterfall → `$events/result`；
    投影已是 `continued` → `userQuestions.answer`）；两者都不能确认时返回
    `interaction/answer-path-mismatch`，不得静默丢弃。
- **timed 提问**（问题 schema 带 `TIMED_WAIT_PARAMETER`，§B5）：bridge 在把卡片推给至少一台在线手机时，
  可调用 `ctx.userQuestions.attachWait(agent, callId, signal)` 认领前台等待；手机全部断开/卡片关闭时释放，
  让 Host 继续计时。该行为属 P1 原型验证项 ⏳（`implementation-facts.md` §B5 只确认了机制存在，未验证 bridge 用法）。
- 手机展示「后台/重开后仍可处理」的 pending 时，以 `pending/list` + `question/request` 帧为准，
  **不要**只依赖实时 waterfall 帧（§B5 结论）。

### 7.5 结算、撤销与多端仲裁规则

- **仲裁来源**：复用 DSH `$events` 广播抢答语义——一个 pending 只结算一次，其余投递收到 `cancel`（§B1/§B4）。
  bridge 的 loopback owner 客户端（⏳ §D3/§11）是参与该仲裁的一个 owner 客户端；手机本身不直接连 `$events`。
- **广播范围**：bridge 把所有 pending 广播给本 host 上所有在线 `operator` 设备；第一个成功到达 bridge 的
  `approval/respond` / `question/respond` 触发一次 `$events/result`（`open`）或一次
  `userQuestions.answer`（`continued`）。**提交后不立即广播 settled**，而是：
  1. 记录 `submitted`（包含提交设备、值、时间、官方调用结果）；
  2. 等待 durable 证据或已知失败（§7.5.1）；
  3. 有证据才广播 `interaction/closed {reason:"settled", outcome, outcomeSource:"durable"}`；
     无证据但收到官方 `cancel` → `closed-unconfirmed`；官方调用报错 → `failed`。
- **桌面/浏览器先答**：bridge 的 owner 客户端只会收到官方 `cancel` 帧（无原因/结果，§B4）。
  bridge **不能**据此判定「桌面已答」或结果；只能：
  - 若此前是手机提交的，先等 durable 证据（可能稍后到）；
  - 无证据 ⇒ `interaction/closed {reason:"closed-unconfirmed", external:true}`；
  - 若能从 durable 事件/投影确认结果 ⇒ `reason:"settled"` 并带 outcome。
- **外部作答的结算增强（2026-10-20 已实现）**：收到 `cancel` 后的宽限期内，bridge 会
  1. 对提问：读 `userQuestions` 投影（原逻辑）；
  2. 对审批：**回读该会话的 `session/history` 尾部**，按 audit id 找
     `approval/decided {id, outcome}`（§7.5.1）。
  查到即广播 `settled` + `outcome` + `outcomeSource:"durable"` + `external:true`。
  > 为什么需要回读：桌面作答时 bridge 若没在订阅该会话，`approval/decided` 事件从未经过
  > bridge，只能事后从日志补。`session/history` 是冷读、不激活 Agent（§A5），可安全用于关闭路径。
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
| `settled` | bridge 已拿到 durable 证据（会话事件/投影）或自身可验证结算；必须带 `outcome` 与 `outcomeSource` | 显示结果（allowed-once / rejected / answers / cancelled），标记已处理 || `closed-unconfirmed` | 收到官方 `cancel` 帧或连接关闭，但没有可验证 outcome（无法区分正常结算/撤销/异常） | 「已关闭，结果未知/可能已在其他端处理」；不显示成功或拒绝 |
| `failed` | bridge 转发/官方调用失败，且没有 durable outcome（如 `$events/result` 报错、`answer()` 返回 false） | 「提交失败，可刷新后重试」；不显示成功 |
| `cancelled` | bridge 明确知道请求被撤销（如 turn cancel 事件且无 outcome 证据） | 「已取消」 |
| `turn-ended` | 所属回合结束、pending 不再可答（bridge 依据事件/投影判定） | 「回合已结束」 |
| `host-restarted` | DSH 进程重启导致 pending 丢失（官方 pending 是 Gateway 进程内 Map，§B4） | 「电脑端已重启，请刷新」 |
| `bridge-restarted` | bridge 插件重启、pending 映射丢失（Gateway 可能仍存活） | 「连接组件已重启，请刷新」 |
| `revoked` | 授权/绑定被吊销（§8） | 「授权已失效」 |
| `expired` | DSH 侧到期或 bridge 保留期到期 | 「已过期」 |

#### 7.5.1 结算确认规则（避免「假成功」）【协议定义】

- **审批**：durable 证据是同一会话的 `approval/asked` + `approval/decided {id, outcome}` 事件对。
  bridge 需要保留最近 pending 的 `(sessionId, agentId, toolName, callId, requestSeq/时间窗口)` 作为匹配线索；
  无法可靠匹配时 **不得**报 `settled`，只能 `closed-unconfirmed`（匹配策略是 P1 原型验证项 ⏳）。
- **open 提问**：durable 证据是工具结果中的答案批次、或 `userQuestions` 投影的 settled 项；
  bridge 能读到投影/事件则确认，否则 `closed-unconfirmed`。
  ✅ P1 已实现并验证：`tool/result` 的 answers/投影 settled 触发 `settled{outcome.value:{answers}}`；
  timed 提问在 tool result pending 时迁移为 `continued`（同一 pendingId），继续走 `userQuestions.answer`，
  由 `user-question-reply` 的 `user/message` 或投影 settled 结算（probe q1-open/q1-continued）。
- **continued 提问**：`answer()` 返回 true 只表示**已入队**（§B5）；durable 证据是
  `user-question-reply` 的 `user/message` 事件被记录、或投影把该问题从 active 移入 settled。
  在证据到达前只能报 `settleState:"queued"`；超时未确认 ⇒ `closed-unconfirmed`，不报成功。
- **HTTP/调用成功 ≠ 结算**：`$events/result` 的 ok 只是「Gateway 收到帧」；迟到/重复帧会被静默忽略
  仍回 ok（§B4）。`userQuestions.answer()` 的 true 只是「入队」，不是最终消息（§B5）。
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
  - bridge 注册表中的 live pending（来自 `$events` waterfall；新 owner 连接建立时官方会重投仍未结算的 pending，§B4）；
  - `userQuestions` 投影里的 active 问题（`continued` 状态来源，§B5；快照/`session/projections` 可读）。
  - **审批 pending 只能来自 live 注册表/重投**：`approval/asked`/`approval/decided` 是 log-only 且没有与
    `eventId` 的映射，不能作为答复句柄，也不能在 DSH 重启后重建待审批卡片；但它们可以作为**结算确认的
    durable 证据**（§7.5.1），用于把 `submitted` 升级为 `settled`。
- **恢复顺序必须固定**（与 §6.6 一致）：`hello_ok` → 接收 bridge 立即重投的 pending 帧（若有）→ `pending/list`
  → 当前会话 `session/subscribe` → 列表 `session/list`。手机以 `pendingId` 去重，列表结果与重投帧合并取最新。
- 手机离线期间被结算的 pending 不会出现在 `pending/list`；本地旧卡片按 revision 对账后移除（只保留只读历史）。
- 推送 deep link 只携带 `pendingId` / `sessionId`；点开 App 后**先** `pending/list` 再定位，
  不得用通知里的旧状态直接渲染（可能已结算/已撤销）。

### 7.7 `kind:'rejected'` 与业务拒批的区别（实现红线）

| 场景 | DSH 层事实（§B） | mobile/v1 必须的表现 |
|---|---|---|
| 用户在手机上点「拒绝」 | bridge 上行 `{kind:'result', value:'rejected'}`（§B3） | `approval/respond {value:"rejected"}` 先回 `settleState:"submitted"`；有 durable `approval/decided` 证据后才 `settled + outcome.value:"rejected"`，否则 `closed-unconfirmed` |
| 用户点「允许一次」 | `{kind:'result', value:'allowed-once'}`（§B2/§B3） | 同上；`allowed-once`（唯一授权值） |
| bridge 的 owner 客户端 listener 抛异常 / 投递失败 | 上行 `{kind:'rejected', error}`；对审批最终归一为 `unavailable`（§B2/§B4） | **不得**渲染成「用户拒绝」；先 `submitted`，最终按 durable `approval/decided` 报 `settled{outcome:"unavailable"}`，无证据则 `closed-unconfirmed` |
| 无 answerer / bridge 重启丢句柄 | `unavailable`（§B2） | `bridge-restarted` / `host-restarted` 或 `closed-unconfirmed`；不得伪造成用户拒绝 |
| 请求被撤销（signal abort） | `cancelled`（§B2） | 有 durable `approval/decided{cancelled}` 证据 ⇒ `settled{outcome:"cancelled"}`；否则 `closed-unconfirmed` |

- bridge 红线：不允许把 `kind:'rejected'` 映射为 `value:'rejected'` 或 `allowed-once`；日志中两类分开记录。
- 手机红线：只有 `reason:"settled"` 且 `outcome.value:"rejected"` 才是「用户拒绝」；`closed-unconfirmed`、
  `cancelled`、`unavailable` 都不得展示为「拒绝」。
- 审批 `value` 白名单之外的值由 bridge 拒绝（`protocol/args-invalid`），不得透传。

### 7.8 保留与清理

- bridge 注册表按 §7.1 的「发生身份」（pendingId ↔ eventId/注册状态）索引；已关闭 pending 的
  状态/outcome/duplicate 记录保留 ≥ 1h（可配置，`pendingRetentionMs`）。
- bridge 重启：live pending 只能靠官方 `$events` 重投（Gateway 进程未重启时，§B4）或投影重建；
  重投可被重新识别但会分配新 `pendingId`，旧 id 作废；手机按 `pending/list` 对账
  （旧 id 答复 → `interaction/unknown-pending`）。DSH 进程重启则 pending 丢失，发 `host-restarted`。
- 手机本地：收到 `interaction/closed` 后保留卡片 24h 仅作查看，标记不可操作；
  `pending/list` 中不存在的旧 `pendingId` 立即从「待处理」列表移除。
- 任何「保留期到期」都只意味着**答复不可再执行**，绝不意味着 pending 可以重新打开。

## 8. 吊销与失效

本节说明当前实现。旧 JWT、deviceAuthEpoch、gateway-managed LAN 租约及 offline-lan 方案仅保留于[历史草案](../archive/design/security-v1-draft.md)。

### 8.1 记录与授权版本

bridge 本地 JSON 保存 host/device/binding/配对状态，binding 使用 authEpoch；Gateway SQLite 保存 host/device/binding/session/接入码/审计。整机吊销标记 device 并使关联绑定和 session 失效，实际原子更新见 [GatewayDb](../../packages/gateway/src/db.ts)。socket 路由在内存，HTTP 认证 nonce 有独立有效期。

### 8.2 吊销操作

- bridge 本地吊销：更新设备/绑定持久记录，关闭对应连接，取消或收口该设备 pending 句柄。
- Gateway 管理 HTTP 吊销：先落库，再经 router 关闭目标设备/绑定的在线 link 和手机 socket，并同步相关 host。
- Gateway CLI revoke：直接更新数据库。运行中的路由没有同进程回调；在线立即断链用管理 HTTP 接口，参见[运维](../gateway/operations.md)。
- 主机身份丢失/重建：旧证书对应的信任关系不再成立，重新配对。

### 8.3 生效路径与逐请求检查

LAN hello 校验设备、绑定、签名、authEpoch 和证书期限；relay 先由 Gateway 校验 session token、设备签名、绑定/吊销状态及已同步 uplink，再由 bridge 独立鉴权。

bridge 每个 req 前复核绑定/设备存在、未吊销及 authEpoch；relay 连接另外检查授权租约。Gateway 重新校验在线 link，bridge 处理 link/revalidate 和授权同步；不匹配或超时收口该链路。短 token 有效期不替代存量链路吊销。

当前 LAN 本地绑定没有 Gateway 租约。不能把原设计的“电脑断公网后所有 LAN 操作最多继续十分钟”写成现实现的全局吊销承诺。

### 8.4 断连与同步失败

uplink 断开后 relay 不可用；重连需重新完成 auth/sync 才作为在线主机。正常 Gateway 重启复用有效身份和凭据；连接仍会断开并恢复。手机遇到 host-offline 保留绑定并按策略重试，明确吊销则停止该绑定自动重连。

### 8.5 验收条件

分别验证持久吊销记录、旧身份重新准入、存量连接关闭、逐请求阻断、pending 收口、设备 session 失效、主机同步与重连。LAN、relay、CLI 落库和管理 HTTP 的覆盖范围分别记录；测试配置中的租约/复查间隔不能直接当作任意部署的时效上限。

### 8.6 手机侧行为

明确 binding-revoked/4001：禁用该绑定并提示重新配对；epoch mismatch：执行适用的同步/重新配对路径；版本不支持：提示升级；网络/host-offline：保留有效凭据并重连恢复。缓存只作展示，不参与授权判断。

---

## 9. 状态机总览（文字/ASCII）

### 9.1 连接

```text
idle ──dial(TLS/pin)──> tls_ok ──challenge(校验 hostProof/v/绑定)──> challenged
  │                        │(校验失败)                                  │
  │                        └──────────────> blocked(re-pair)           │
  │                                                                     ▼
  │                                                    hello(设备签名) → authenticating
  │                                                                     │
  │         ┌── error/bye(4001/4002/4003) → failed(按码决定：blocked / 升级 / 退避)
  │         │                                                           │
  │         └──────────────────────────── hello_ok → ready ────────────┘
  │
ready ──ping/pong 正常──> ready
ready ──应用后台/网络切换──> draining（主动 bye/close）──> idle（重连）
ready ──bye(4005 superseded)──> closed（本机不再连）
ready ──bye(4006/4008/4009)──> backoff ──> idle
```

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
  └─ 新 WS → challenge → hello → hello_ok (generation+1)
       ├─ pending/list
       ├─ 当前会话 session/subscribe → snapshot 替换本地视图
       ├─ 列表页 session/list
       └─ 用户上滑时才 session/history 向前翻页
  （丢弃旧 assistant 临时行与旧 subId；保留按 seq 的消息缓存）
```

---

## 10. 帧示例（JSONC）

### 10.1 P1 一次完整连接（LAN）

```jsonc
// bridge → 手机
{"t":"challenge","v":"mobile/v1","hostId":"h_3f9a...","hostName":"书房 PC","hostBootId":"hb_71c0...",
 "nonce":"Yk9...","issuedAt":1760000000000,"expiresAt":1760000030000,
 "transport":{"kind":"lan"},
 "hostProof":{"alg":"Ed25519","sig":"MEUCIQ..."}}

// 手机 → bridge
{"t":"hello","v":"mobile/v1","nonce":"Yk9...","hostId":"h_3f9a...","deviceId":"d_8a1b...",
 "bindingId":"b_5d2c...","authEpoch":3,
 "proof":{"alg":"Ed25519","sig":"MEQCIF..."},
 "app":{"name":"dsh-mobile","version":"0.1.0","platform":"android"},
 "caps":["session/list","session/send","session/subscribe","attachment","approval","question","pending/list"]}

// bridge → 手机
{"t":"hello_ok","v":"mobile/v1","hostBootId":"hb_71c0...","generation":7,
 "host":{"hostId":"h_3f9a...","name":"书房 PC","platform":"windows","dshVersion":"0.2.1-rc.2","bridgeVersion":"0.1.0"},
 "binding":{"bindingId":"b_5d2c...","role":"operator","authEpoch":3,"certificateExpiresAt":1775520000000},
 "caps":["session/list","session/send","session/subscribe","session/assistantStream",
         "attachment","approval","question","pending/list","host/info"],
 "limits":{"maxFrameBytes":1048576,"pingIntervalMs":25000,"pongTimeoutMs":10000,
           "idleTimeoutMs":75000,"reqTimeoutMs":15000,"maxInFlight":16,"pendingRetentionMs":3600000,
           "attachmentMaxBytes":20971520,"attachmentChunkBytes":98304,
           "attachmentMaxCount":6,"attachmentTtlMs":1800000},
 "time":1760000000123}

// 心跳
{"t":"ping","at":1760000020000}
{"t":"pong","at":1760000020000,"serverTime":1760000020034}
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

// 重试同一答复（网络抖动后手机自动重发）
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

### 10.6 P3 relay 预置（摘要）

```jsonc
// Gateway → 手机
{"t":"relay/challenge","v":"mobile/v1","gatewayId":"gw_01","nonce":"...","expiresAt":1760000030000}
// 手机 → Gateway
{"t":"relay/hello","v":"mobile/v1","sessionToken":"<token>","hostId":"h_3f9a...","deviceId":"d_8a1b...",
 "bindingId":"b_5d2c...","proof":{"alg":"Ed25519","sig":"..."}}
// Gateway → 手机（随后转发 bridge 的 challenge）
{"t":"relay/hello_ok","route":{"hostId":"h_3f9a...","linkId":"lk_01"},"gateway":{"id":"gw_01","version":"0.1.0"}}
```

### 10.7 吊销

```jsonc
{"t":"binding/revoked","bindingId":"b_5d2c...","authEpoch":4,"reason":"user-unbound","at":1760000200000}
{"t":"bye","code":4001,"reason":"revoked"}

// 重新连接被拒（bridge → 手机）
{"t":"error","code":"auth/binding-revoked","message":"binding revoked","fatal":true}
{"t":"bye","code":4001,"reason":"revoked"}
```

---

## 11. P1 原型验证清单（历史记录）

> 本节的待验证标记保留原 P1 记录时点；当前待办与设备验收范围见[现状表](feature-matrix.md)。

| # | 待验证项 | 为什么必须验 | 验收标准 |
|---|---|---|---|
| 1 | bridge 进程内 **loopback 官方 owner 事件客户端**（`/connect` v2 cookie → WS `/api/remote.mux` → `$events`；答复走 HTTP `$events/result`，`implementation-facts.md` §D3） | 这是审批/提问复用官方 first-result-wins/cancel 仲裁的前提；没有公开 in-process 答复入口 | Node 测试客户端上：收到 waterfall、成功 `$events/result`、桌面先答/手机先答两方向都收敛 |
| 2 | 审批/提问答复完整链路（`kind:'rejected'` vs `unavailable`、`$events/result` 迟到/重复被忽略但仍回 ok、`cancel` 无原因、`continued` 入队≠最终） | §B3/§B4 只确认了帧与仲裁语义，实际返回/确认证据未验证 | 用例覆盖：正常答、重复答、桌面先答、迟到 result、bridge 重连后 pending 重投、DSH 重启后旧句柄失效；区分 `settled` 与 `closed-unconfirmed` |
| 3 | 提问 `continued` 的 `userQuestions.answer` 调用与 `REPLY_QUEUED` 映射；`open → continued` 的状态迁移 | §B5 的投影/迁移细节未运行验证 | 用例覆盖：open 正常答、超时转 continued、continued 后回答、重复回答 |
| 4 | **assistant 增量**在运行中回合的转发（start/chunk/end、committed/abandoned、revision/index 规则） | `implementation-facts.md` §F 明确未验证；chunk 内部字段未核实 | Node 客户端跑真实 prompt：dense index 成立、revision 行为符合 §6.3、committed 替换正确 |
| 5 | **LAN TLS 自签 + SPKI 指纹固定**（Node/RN 客户端校验、证书生成/轮换） | P1 安全闭环的前提，且 design 文档已定为 P1 方向 | 真机/模拟器：pin 正确连上、pin 错误拒绝、无明文降级 |
| 6 | 配对码原子核销/限速/幂等窗口、claim 丢失后重试 | §3.2 是安全关键路径 | 并发 claim、过期、重放、丢失重试用例全过 |
| 7 | bridge ↔ 设备鉴权在**多设备/多手机**下的行为（广播 pending、first-wins、关闭帧语义） | DSH 只保证 owner 广播；多方仲裁由 bridge 实现 | 两台手机 + 桌面同时在线：只有一次结算；未能确认结果的一方收到 `closed-unconfirmed`（有证据才 `settled`） |
| 8 | 断线重连 + seq 缺口 + assistant rebaseline 的端到端恢复（§6.5/§6.6） | 核心可靠性承诺 | 断网 30s、切前后台、bridge 重启三种场景均按 §6.6 流程恢复 |
| 9 | Android/Hermes 上的 WS/JSON 行为、Native 模块、后台切换 | §F 未验证 | Android 真机通过上述场景 |
| 10 | P3 全部（Gateway 接入码核销/session token/relay link/周期再授权/吊销时间界限） | 自托管方案见 [p3-selfhost-gateway.md](../archive/design/p3-selfhost-gateway.md)；**P3a 通道已落地，推送与真机 4G 未做** | 按 §8.5 验收表通过 |
| 11 | 小米推送（P3）通知只带最小元数据、点开进 App 拉 pending | 已定首版接小米推送；通知内容安全边界须验证 | 通知不含代码/密钥；无通知直接作答（P3 降级） |
| 12 | 会话 `create/fork/rename` 超时后的对账策略（列表/搜索是否足以判定结果） | 协议规定「不自动重试」，需要可操作的恢复步骤 | 用注入延迟/丢响应验证对账步骤可行 |
| 13 | **assistant 帧字段与序号规则**：`type`（非 `kind`）、每帧 `revision+1`、`end.index=chunk 总数`、snapshot baseline 续接 | 规则写反会导致正常流不断重订阅或丢 token | 真实回合抓帧：逐帧校验 revision 连续、end.index 正确；模拟跳号触发重订阅 |
| 14 | **settlement 关联**：无 `attemptId` 的持久事件如何用 `surfaceOp/startedAfterSeq/turn/step` 匹配；成功行保留到 `step/end` | 关联错会重复消息或提前退休 | 真实回合 + interrupted 用例；核对 `assistant/message`/`assistant/attempt` |
| 15 | **在途 prompt 幂等**：并发同 `(sessionId,requestId)` 只入队一次；不同内容返回冲突；bridge 崩溃后的重复窗口 | DSH 查重与入队之间有异步窗口（§A4） | 并发重试压测 + 强制 kill bridge 后重试，记录是否重复及对账步骤 |
| 16 | **配对状态机**：`available→claiming→claimed`；核销后发证失败/响应丢失同设备重试接续 | 否则手机可能被永久卡在「码已用」 | 注入发证失败/超时/重启，重试拿到同一证书或明确失败 |
| 17 | **事件展示契约**：原始事件 reducer 覆盖 compaction/replace、工具配对、超长截断、未知事件 | 直接裁剪会破坏还原或重复显示 | P2 前用真实会话做 reducer 对拍（与桌面渲染比对消息序列） |
| 18 | **P3 安全边界**：单库事务提交；LAN 授权租约到期关闭；relay TLS 分支（**gateway pin** + 主机 proof，不拿主机 `tlsFp` 校 Gateway） | 否则原子性/分区/指纹校验在实现时冲突 | 事务故障注入 + 断网分区 + relay 真机连接 |

---

### 11.1 P1 实现状态（2026-10-18 bridge-probe 更新）

| # | 状态 | 证据/说明 |
|---|---|---|
| 1 | ✅已运行验证 | 插件内 loopback owner 客户端：`$events` ready、approval 答复、桌面/手机双向仲裁（R3/R4/r6；独立 lab 亦验证） |
| 2 | ✅已运行验证 | 审批与提问答复全链路；`cancel` 不判结果；重复/迟到 result；DSH 重启旧句柄失效（R3/R4/R5/q1-*） |
| 3 | ✅已运行验证（attachWait 除外） | timed 提问 open→continued 迁移、`userQuestions.answer`（q1-continued/q1-nosub）；`REPLY_QUEUED`→`interaction/conflict` 由 `pending.test.mjs` 单测；timed 前台 `attachWait` 认领未实现，不声称支持 |
| 4 | ✅已运行验证 | R1：assistant revision/index/end.index、committed/abandoned 规则；真实回合抓帧 |
| 5 | ✅已运行验证 | tls-lab（pin 正确/错误、无握手）+ bridge-probe（pinned WSS 全链路） |
| 6 | ✅已运行验证 | 并发 claim（unit 8 路 + probe pair-race）、同设备幂等同证书、不同设备单赢家；限速/过期/成功清零由 `pairing.test.mjs` 单测，另 `tools/bridge-probe/stress-pairing-race.mjs`（100×2/100×8 + 双设备 100 轮）压测 |
| 7 | ✅已运行验证 | multi-device 场景：广播两设备、一方答复双方 settled；吊销设备收 revoked、其他设备可答 |
| 8 | ✅已运行验证 | R1 断网重连 snapshot/seq/assistant baseline；R5 DSH 重启；seq 缺口→`sub_end resync-required` 由 `sessions.test.mjs` 单测（gap 不转发、连续事件正常转发） |
| 9 | ⏳未验证 | Android/Hermes |
| 10 | ✅源码确认 / 进程测试；⏳真机 4G | P3a 通道已落地（接入码 / session / relay / 吊销）；推送仍未做 |
| 11 | ⏳未实现 | P3 推送（Mi Push / A2 / A8 / N2 / N4） |
| 12 | ⏳未验证 | create/fork/rename 丢响应对账 |
| 13 | ✅已运行验证 | R1 真实 assistant 帧 |
| 14 | ✅已运行验证 | R1/R4：持久 settlement 关联由手机 reducer 负责（P2 仍需对拍） |
| 15 | ✅已运行验证（跨 bridge 崩溃窗口除外） | R2 并发同 requestId / 不同内容冲突；bridge 崩溃窗口未做故障注入，仍如实保留 ⏳ |
| 16 | ✅已运行验证 | 配对状态机单测 + probe 并发/幂等；发证失败注入未做，但 claiming+bindingId 预留可恢复 |
| 17 | ⏳未验证 | P2 reducer 展示契约 |
| 18 | ✅源码确认（relay TLS / gateway pin / 单库事务）；⏳真机分区 | P3a 安全边界已按设计落地；真机 4G 与故障注入未做 |

## 12. 协议取舍记录（含 P1/P3 边界）

1. **自研 `{t:...}` 帧，不透传官方信封**：官方 Web 信封（`{type:'client-request', rpcId, method, payload}`、
   mux `open/item/end`、`$events` 的 `waterfall/cancel`）面向浏览器 UI，且 `$events` 的 `clientId` 随
   owner 连接变化、`eventId` 在 pending 存续期内稳定但与审批审计 ID 无映射（§B4）。手机协议若透传，
   会让「重连/pending 稳定身份/错误语义」全部依赖上游临时 ID。**保留官方语义字段**（方法名、`seq`、
   `attemptId/revision/index`、审批值词表）以便映射。
2. **订阅模型 = 快照内嵌在 `res.value`，推送带 `subId`**：减少一次「open 帧 + item 帧」多路复用层；
   快照与订阅原子建立，避免「先订阅后补快照」的竞态。
3. **事件不裁剪、不合并**：v1 传原始 durable 事件，宁可流量大，也不破坏 `seq` 连续性与
   `surfaceOp/sourceEventSeqs` 结构；只允许长叶子截断 + 标记。**消息 DTO 化/reducer 在手机**（§6.2.1），
   避免 bridge 与官方 surface 语义双实现漂移。
4. **无 lastSeq**：官方 follow 没有该字段（§A5/§C3），bridge 首版也不自建 journal；恢复=重连+新快照+history。
   缺口恢复只承诺消息级；这是**透明的限制**，写进 §6.5，避免实现时误以为能补事件。
5. **pending 独立于事件流**：`pending/list` + 每次「发生」一个 `pendingId` + 重投帧，不依赖 seq 流是否完整；
   同一桥进程内用 `eventId` 复用映射，不用 `callId` 合并不同审批。这是手机后台恢复时最关键的可靠性来源。
6. **审批/提问答复抽象成一个方法，但结算分阶段**：手机只调 `approval/respond` / `question/respond`；
   bridge 内部区分 `$events/result`（open）与 `userQuestions.answer`（continued）（§B5）。
   手机可见 `submitted/queued/settled/closed-unconfirmed`，**不允许**把 HTTP 成功或官方 `cancel` 帧写成最终结算；
   `reason:"settled"` 必须有 durable 证据（§7.5.1）。
7. **P1/P3 复用同一帧与同一握手**：P3 只增加 Gateway 预置（`relay/*`）与内部 uplink 控制面；
   业务帧一字不改。代价是 P3 需要在 bridge 侧保留「本地鉴权 + Gateway 断言」双检查——接受，因为吊销闭环需要双端。
8. **P3 的 session token 不是授权权威**：token 只负责 Gateway 准入与路由；bridge 仍是本地操作授权权威（方法白名单/
   role/`authEpoch`）。因此 token 过期/伪造不会让 bridge 放行新操作；反过来 Gateway 吊销后 bridge 必须同步并拒绝（§8）。
9. **绑定证书由主机签名，不由 Gateway 签名**：信任根是 QR 里的主机公钥（TOFU），P3 不变。
   Gateway 只签 session token；这样即使 Gateway 被攻陷，攻击者也不能凭空给新设备签发「主机认可的绑定」。
10. **同 binding 单连接（supersede）**：v1 不做同设备多窗口/多连接；手机 App 单连接，简化 pending 广播与
    订阅一致性。多设备广播仍保留（多台手机互不 supersede）。
11. **不暴露 workspace 写入面/模型/terminal**：v1 方法表即全部能力；`host/info` 之外不额外发明 DSH
    未核实接口。**修正（2026-10-19）**：旧文写「workspace 枚举接口未核实」已过时——0.2.1-rc.2 有完整
    Workspace Remote API（`implementation-facts.md` §L）。**修正（2026-10-21，会话组织）**：归档/取消归档/
    置顶/取消置顶/组内排序**已开放**（§5.8.2、§5.8.4，条件能力位见 §3.5），但仍是「会话组织」而非
    「工作区管理」——工作区 create/rename/delete 与 `directoryPicker/*` 继续不开放，会话跨工作区迁移
    在官方语义中不存在（见 11b）。**修正（2026-10-21）**：附件也不再是「不暴露」——只开放 §5.10 的
    「用户选择图片/文件上传 + prompt 引用」，仍不开放任意路径浏览/读写。
11a. **为什么不订阅 `workspace/follow`**：`ctx.workspaceRegistry.list()` 是同步内存投影、不做持久化读
    （§L6），`workspace/list` 现读即最新；订阅流会引入 baseline/增量/重连三套状态，却只换来「省一次
    RPC」。代价写清：手机在电脑端增删工作区后，必须**重新拉取**才能看到（刷新/重连时自然发生）。
11b. **会话归属不可变更 → UI 不做迁移**：官方没有跨工作区 attach 的 Remote 方法，`insertSessionBefore`
    只做组内排序（§L1）。因此协议层不设「移动会话」方法，手机 UI 也不得暗示可迁移；
    换组只能新建会话。这条**不是实现遗漏，是上游语义**。
    **补充（2026-10-21）**：`insertSessionBefore` 改的是 registry 的 **membership 数组**，而桌面默认按
    `updatedAt` 排序、其手动排序状态在浏览器本地，因此该数组**不是手机可见顺序**。手机拖拽顺序由
    bridge 自持（`bridge-state.json` 的 `manualOrders`，§5.8.4），对 registry 的写入只是 **best-effort
    镜像**（失败只记日志）。**不得**在手机侧把 registry 数组当作显示顺序。
11c. **默认工作区由 bridge 配置决定，不复用 `initializeDefault`**：DSH 的默认工作区是「首次使用 + 空库」
    语义且删过一次就永久禁用（§L5），且其 id 无公开读接口（§L8）。手机的运行期默认只能来自配置
    （§5.9.2）。配置错误时**显式失败**（`workspace/default-unavailable`），不静默降级到未分组。
11d. **空白会话与本地草稿（2026-10-29 修订）**：bridge 统一隐藏明确 `blank === true` 的条目；未知状态和无标题的非空会话保守保留。旧版手机仍可使用创建返回的 ID 直接打开空会话，新版手机先打开本地草稿、首次发送才创建。此修订替代原“不隐藏 blank”的展示约定，不删除或归档宿主数据。分页标题恢复只补标题，不改变本页/总数的空白判定，也不为过滤扫描全量冷日志。
    创建接口仍为非幂等：成功取得 ID 后，设置、订阅或发送失败均继续使用该 ID。创建响应丢失时不得根据标题或列表差集猜测会话身份，也不得普通重试创建；本地标记结果未知，并仅在用户明确确认另开新会话后解除阻止。
12. **错误码分层 + `retryable`**：客户端重试策略不靠字符串猜测；`internal/upstream-*` 与 HTTP 5xx 式错误
    必须带 `retryable` 并与幂等身份配合（§4.4）。
13. **推送不进 WS 帧**：P3 的推送注册/发送走 Gateway HTTP/服务端，协议只约定「通知 deep link 目标是
    `pendingId`/`sessionId`」，且通知体最小化（`security.md` §12）。避免把长连接当推送通道。
14. **assistant `revision` 是按帧递增序号，不是流代次**：官方客户端 transport 要求每帧 `revision=上一帧+1`，
    跳号即错误；正常递增不触发重订阅。`end.index` 是 chunk 总数，`frame.type` 是官方字段名（§6.3）。
15. **展示 DTO 在手机侧**：bridge 不实现聊天消息投影，只转发原始事件 + 长叶子截断；手机 reducer 必须覆盖
    compaction/replace、工具配对、未知事件与超长内容（§6.2.1，P2 前验收）。
16. **配对是显式状态机**：`available→claiming(claimId,devicePubKey)→claimed(certificate)`；核销与发证
    不能拆成两个无中间态的步骤，同设备重试必须接续原 claim（§3.2.3）。
17. **P3 安全状态单点提交 + LAN 授权租约**：权威安全事实在**单个存储事务**内一次提交（授权版本 + 吊销）。
    自托管方案即 SQLite 单库事务（[p3-selfhost-gateway.md](../archive/design/p3-selfhost-gateway.md) §9）；Cloudflare 备选方案为 DO 事务
    + D1 单调投影（旧镜像不能回退版本）。被 Gateway 管理的 binding 的 LAN 连接带 `authLeaseExpiresAt`，
    断网租约到期即关闭；不承诺离线 LAN 无限期可操作（§8.3/§8.5）。
18. **TLS 固定按 transport 分支**：LAN 固定主机 SPKI；relay 固定 **Gateway 自签证书 SPKI（gateway pin）** 并校验主机
    `hostPubKey` proof，**不拿主机 LAN 证书 `tlsFp` 去校 Gateway**（§3.3.1）。

---

## 13. 参考

- DSH 实现事实（本文所有 ✅ DSH 断言的来源）：[implementation-facts.md](./implementation-facts.md)
  - §A 会话入口与方法；§B 审批/提问；§C 持久事件 vs assistant 流；§D 认证/传输/loopback owner 客户端；
    §E Cloudflare 状态语义；§F P0 已运行验证范围；§G 评审核实；§H 修订决策
- P0 已运行验证记录：[p0-probe-report.md](../archive/reports/p0-probe-report.md)
- 安全模型：[security.md](../archive/design/security-v1-draft.md)
- 原总体设计（已归档，阶段背景）：[native-mobile-remote-design.md](../archive/design/native-mobile-remote-design.md)
- 功能取舍：[feature-matrix.md](../archive/design/feature-matrix.md)
- 视觉规范（与协议无关，App 渲染参考）：[mobile-ui-style.md](../archive/design/mobile-ui-style.md)

---

## 14. P1 原型实现裁决与补充（2026-10-18）

> 本节记录 P1 原型（`packages/mobile-protocol` + `packages/dsh-mobile-bridge` + `tools/bridge-probe`）
> 在真实 DSH `0.2.1-rc.2` 上落地时，对前文未定/歧义处的**实现裁决**。凡与前面条款冲突，以本节为准；
> 后续 App/Gateway 实现必须按本节生成/校验，不要各自发明。证据见 [p1-bridge-report.md](../archive/reports/p1-bridge-report.md)。

### 14.1 配对载荷与签名规范化（补 §3.2.1/§3.3.4）

- **QR URI 编码**：`dshmobile://pair/v1?` + `URLSearchParams`，参数按 `v,u,h,hn,hk,fp,c,exp` 顺序；
  值做标准 URL 编码（`/` → `%2F`，空格 → `+`）。手填/裸字段形式不属于 P1 支持范围。
- **配对码签名输入**使用 QR/展示形式（`XXXX-XXXX`，含连字符）；哈希/比较时先规范化（大写、去分隔符）。
- **nonce / 签名编码**：nonce 是 32B 随机数的 base64url（无 padding）**文本**；签名输入为 UTF-8 文本
  （`DSHMOBILE-*` 前缀 + LF + 字段，字段值就是 wire 上的文本/十进制数字），签名输出 Ed25519 raw 64B 的
  base64url（无 padding）。不额外加入长度前缀/二进制 nonce。
- **绑定证书签名输入**：§3.2.2 的固定字段序 JSON（无空白、无额外字段）+ `DSHMOBILE-CERT-V1\n` 前缀；
  `hostPubKey`/`devicePubKey` 用 base64url 文本。
- **配对码/claim 记录持久化**：P1 bridge 把 `available/claiming/claimed` 记录写入 `bridge-state.json`，
  因此 bridge 重启后同设备同码重试仍可接续（比 §3.2.3「未持久化则不可恢复」更强）；claimed 证书与结果同事务落盘。

### 14.2 P1 管理入口（补 §2.2/§3.2.1 的缺失）

- bridge 在 **loopback** 起管理 HTTP：`http://127.0.0.1:<adminPort>/admin`（默认 3781，只接受 127.0.0.1/::1）：
  - `GET /admin/info`：host 描述、hostPubKey、tlsFp、wsUrl、caps、pending 状态；
  - `GET|POST /admin/pair/new`：签发配对码，返回 `{code, expiresAt, pairingUri, qr}`；
  - `GET /admin/bindings`：`{hostId, items[]}`；`?format=html` 返回设备管理页（见下）；
  - `POST /admin/revoke {bindingId|deviceId}`；
  - `GET /admin/debug`（诊断/日志环）与 `GET /admin/health`。
- **鉴权（P2 补强）**：所有 `/admin/*` 路由都要求 admin token，**loopback 检查在 token 之前**
  （非 loopback 直接 403，不比较 token）：
  - 凭据来源二选一：`Authorization: Bearer <token>`（JSON 客户端首选）或 `?token=<token>`
    （HTML 页面必须走 query，因为浏览器地址栏无法加 header）；
  - 失败：JSON 请求返回 `401 {"error":"unauthorized"}`；`Accept: text/html` 请求返回 401 提示页；
  - token 存 `<bridge dataDir>/admin.token`：32 字节随机数 base64url（43 字符，末尾换行），首次启动生成、
    之后复用（重启不轮换），POSIX 0600（Windows 依赖用户目录 ACL，best-effort）；
  - 比较用 `crypto.timingSafeEqual`，等长检查在前（不等长直接拒绝，不抛异常）；
  - 启动日志打印一次带 token 的本地 URL（`/admin/bindings?format=html&token=…`）；
  - 轮换：停机删除该文件，下次启动重新生成（没有"在线轮换"端点）。
- **HTML 页面**（同一套 Neumorphism 设计变量，见 `src/admin-html.ts` 的 `ADMIN_CSS`）：
  - `GET /admin/pair/new?format=html&token=…`：配对二维码页（P1/P2 验收界面），右上角导航到设备列表；
  - `GET /admin/bindings?format=html&token=…`：设备管理页——列出 binding（设备名/截断 deviceId/平台/角色/
    配对时间/证书到期/authEpoch/状态徽章），active 项提供「解绑此绑定」（binding 级）与「吊销此设备」
    （device 级，danger 色）两个入口，空态引导去配对页；
  - **二次确认**：点击破坏性按钮弹出确认层，必须**同时**勾选确认框并**输入设备名**（无 deviceName 时输入
    deviceId）才启用提交；`Esc` / 点遮罩取消。
- **服务端可选确认**：`POST /admin/revoke` 可带 `confirm: <deviceName|deviceId>`；带该字段时 bridge 校验其必须
  等于目标 binding 的 `deviceName` 或 `deviceId`，否则 400 且不执行吊销。**不带该字段时行为不变**
  （probe/e2e 等脚本调用保持兼容）。页面总是带 `confirm`，因此浏览器路径有服务端兜底。
- **页面数据形状**：`/admin/bindings` 的 `items[]` 字段为
  `{bindingId, deviceId, deviceName|null, platform|null, role, authEpoch, createdAt, certificateExpiresAt, revokedAt|null}`。
  **不含 lastSeen/IP 区域**——bridge 目前不采集该数据，页面如实标注「未记录」而不虚构字段。
- 管理面**不是** mobile/v1，不在 LAN 监听；桌面端（P2+ 的 Host UI/CLI）从 loopback 读取二维码/吊销。
- P1 **不支持手填短码配对**：claim 需要 hostId/hostPubKey/tlsFp，这些只能由 QR 提供；手填留给后续阶段。

#### 14.2.1 DSH Web 内的页面（`/mobile-bridge/*`，2026-10-22 补）

上面那套 HTML 页面同时注册在 **DSH Web 服务器自己的 origin** 上，让 GUI 里有可点击的入口：

| 路由 | 作用 |
|---|---|
| `GET /mobile-bridge` | 302 到 `/mobile-bridge/pair`（供配置页/外部链接直接指向） |
| `GET\|POST /mobile-bridge/pair`、`/mobile-bridge/pair/new` | 配对二维码页；`?format=json` 返回同 `/admin/pair/new` 的 JSON，`?ip=` 覆写广播地址 |
| `GET /mobile-bridge/bindings` | 设备管理页；`?format=json` 返回同 `/admin/bindings` 的 JSON |
| `POST /mobile-bridge/revoke` | 同 `/admin/revoke`，含 `confirm` 服务端兜底 |
| `GET /mobile-bridge/info` | 同 `/admin/info` |

- **鉴权不同**：走 DSH 浏览器会话（`connection.isAuthenticated` / `authorizeIndex`），**不用 admin token**，
  页面里也不渲染任何凭据。理由：两者信任级相同（都是"本机这个用户"），但 cookie 不需要用户手抄。
- **子路径不能换 cookie**：DSH 的 `authorizeIndex` 只在 pathname 恰好为 `/` 时才用 `?token=` 铸造 cookie；
  因此在 `/mobile-bridge/*` 上它只能**校验**已有会话。未持 cookie 的浏览器导航会被 303 到 `/?next=<目标>`，
  非 HTML 请求返回 401（与 DSH 自己的 401 文案一致）。
- **loopback 监听器保留不变**：headless/ACP profile 没有 Web 路由注册表时，`/admin/*` 仍是唯一入口；
  两者共用 `src/admin-shared.ts` 的投影与 `confirm` 校验，渲染器共用 `src/admin-html.ts`。
- **注册失败不致命**：`register` 抛错（前缀被占用）或 admin 端口被占用时，bridge 只记录并继续，
  不会让 `start()` 整体失败——这是 2026-10-22 修掉的一个真实故障：
  旧代码里一个被占用的 `adminPort` 会让整个 bridge 停在启动阶段，GUI 入口与配对码一起消失。

### 14.3 帧上限与 caps（补 §2.4/§3.3.2/§3.5）

- C→S 帧仍限制 256 KiB，超限按 `transport/frame-too-large` + `bye 4007` 处理；`hello_ok.limits.maxFrameBytes`
  只描述 **S→C** 上限（1 MiB）。客户端必须自行约束上行；bridge 不接受超过 256 KiB 的入站帧。
  `attachment/chunk` 的原始字节上限由 `attachmentChunkBytes`（默认 96 KiB）另行列明，确保 base64+envelope
  仍在 256 KiB 内。
- `hello.caps` 是客户端**要求**的能力集合；其中任何一项 bridge 未启用 ⇒ `protocol/unsupported-capability` + `bye 4002`。
- `hello_ok.caps` 是 bridge **启用**集合；客户端只使用双方交集（不额外下发交集字段）。
- S→C 超出 1 MiB 的帧不得静默丢弃：bridge 关闭连接（`4007 frame-too-large`），客户端重订阅。
  **产生方必须先按 §5.7.1 把载荷压进预算**：快照/分页降级窗口，单条事件收紧叶子。用 4006 表达
  「帧太大」是错的——4006 被定义为可重试，会让手机把同一份超限载荷反复重放成本死循环。
  session/list 的投影被裁剪到 `{kind,asOfSeq,values:{title?}}`（§5.1 允许裁剪），避免 70+ 会话列表超限；
  订阅持久事件按 §6.2 只截断长叶子并置帧级 `truncated`。

### 14.4 握手与吊销补充（补 §3.3/§3.6/§8）

- `hello` 校验顺序固定：`v` → nonce 匹配/未过期 → `hostId` → proof.alg → binding 存在 → deviceId 匹配 →
  未吊销 → 证书未过期 → `authEpoch` 严格相等 → caps 子集 → 设备签名。失败按 §3.6 错误码映射关闭码。
- **pin 失败在客户端 TLS 层**：服务端没有可用 WS 连接，因此 `4013 tls-required` 在 P1 不会被 bridge 发出；
  客户端本地报 `auth/tls-pin-mismatch` 并按安全错误处理（不降级）。4013 仅保留给未来可观测的明文/TLS 场景。
- 吊销生效（P1）：bridge `POST /admin/revoke` 在同一 store 写入中置 `revokedAt` 并 `authEpoch++`；
  主动关闭该 binding/device 的现有 WS（先发 `binding/revoked`，再 `bye 4001`）；重连 `hello` 返回
  `auth/binding-revoked` 并关闭；其他设备不受影响。已提交的审批/提问以 `interaction/closed{reason:'revoked'}` 关闭。
- `hostBootId` 每次 bridge 进程启动随机生成；`generation` 在同一进程内只在 `hello_ok` 时单调递增，
  **每次新 WS 都是新 generation**（即使 hostBootId 不变）。

### 14.5 Pending 与 durable 证据（补 §7）

- `approval/request` 的 `displayReason` 在 DSH 是本地化对象（en/zh…），v1 字段是 string；P1 bridge 只在它是
  string 时下发，否则省略（不透传 `[object Object]`）。
- `question/request.callId` 取自 DSH 请求的 `wait.callId`；open 且非 timed 的提问可能没有 callId，P1 用空串展示，
  `phase:"continued"` 的提问一定有真实 callId（否则返回 `interaction/answer-path-mismatch`）。
- waterfall 的 `agentId` 就是 `sessionId`（`Agent.id === SessionId`），v1 帧仍分两个字段以便未来演进。
- **结算证据**：P1 订阅流中可读到 `approval/asked` + `approval/decided` 审计对；bridge 以 `sessionId + toolName/callId`
  匹配后把 `submitted` 升级为 `settled`，`outcome` 为 `approval/decided` 的 outcome 原值（`allowed-once`/`rejected`/…）。
- 收到 Gateway `cancel` 帧不得立即判结果：P1 保留 3s 宽限等 durable 证据；无证据则 `closed-unconfirmed`（external:true）。
- `interaction/closed.outcome` 统一为 `{value: <原始 outcome>}`（例如 `{value:"allowed-once"}`，不要多层嵌套）。
- `bridge-restarted` 在「bridge 重启后」实际不可达（旧注册表随进程消失，新注册表没有旧 pending 的句柄）；
  该 reason 保留给未来的持久化 pending 实现。当前 App 对旧卡片的解释依据 `host-restarted`/`pending/list` 对账。

### 14.6 会话/订阅补充（补 §5/§6）

- `SessionSummary` 的 `title` 由 `projections.values.title` 合成；bridge 裁剪 projections 后仍下发 `title` 字段。
- `session/subscribe` 对冷会话会激活 Agent（官方 follow 的行为）；bridge 不额外阻止，客户端应知道订阅有副作用。
- 上游 `cursor+1` 之外出现 seq 缺口/跳号时 bridge 发 `sub_end {reason:'resync-required'}` 并结束该订阅，
  不补发、不猜测；客户端重新 subscribe。assistant revision/index 的 rebaseline 责任在客户端（bridge 只转发）。
- `session/send` 幂等：bridge 维护（a）in-flight 表（同键请求共享结果 + 内容哈希）与（b）60s「已接受」表
  （同键不同内容 ⇒ `session/request-id-conflict`；同内容重复 ⇒ `accepted:true, duplicate:true`，不再调用 DSH）。
  这是 bridge 对官方「按 requestId 查重」窗口的补强，跨 bridge 崩溃仍不承诺 exactly-once（§4.4 不变）。

### 14.7 兼容与迁移

- v1 是新增协议，无旧数据迁移；bridge 状态文件 `bridge-state.json`（version=1）首次启动生成。
- 依赖：Node >= 22.18（本机验证 24.18.0，依赖默认类型剥离）；DSH 0.2.1-rc.2（`peer` 范围待 P2 收紧）；
  pnpm 11；TLS 证书/主机密钥持久化在 bridge dataDir（默认 `$DSH_HOME/mobile-bridge`）。
- 重新生成 TLS 证书会使旧手机 pin 失效 = 必须重新配对；换 LAN IP 不影响 pin（身份由 SPKI+hostPubKey 固定）。


### 14.8 提问结算、continued 迁移、逐请求吊销与并发配对（2026-10-18 验收反馈修复）

> 本节是 P1 原型第二轮（独立验收反馈）后的实现裁决；证据见 [p1-bridge-report.md](../archive/reports/p1-bridge-report.md)
> 「验收反馈修复」章节与 `tools/bridge-probe` 的 q1-open / q1-continued / pair-race / multi-device / r6 场景。

**提问（question）结算**

- `question/respond` 的 `submitted/queued` 仍只是「已接收/已入队」；`interaction/closed{reason:"settled"}`
  只在以下 durable 证据之一出现后发送：
  1. 会话事件 `tool/result`：`message.toolCallId` 匹配 `callId`，内容 JSON 含 `answers` 批次；
  2. `userQuestions` 投影 `settled` 项（bridge 每 1.5s 轮询一次作为兜底，覆盖手机未订阅会话/桌面作答）；
  3. `user/message` 且 `source.kind="user-question-reply"`（continued 回答的持久记录）携带的 `answers`。
- `settled` 的 `outcome.value` 统一为 `{answers:[{id,selected,custom?}]}`。
- `pending/list` 只列 live pending；settled/closed 的项立即移除。
- timed 提问：`tool/result` 返回 `pending:true` 时，bridge 把同一 `pendingId` 从 `open/waterfall` 迁移为
  `continued/answer` 并重新广播 `question/request`；随后 `question/respond` 走
  `ctx.userQuestions.answer(agent, callId, {answers})`，返回 `settleState:"queued"`，待 durable 证据后 settled。
- 宽限：open 答复后 12s、continued 答复后 20s 仍无证据 ⇒ `closed-unconfirmed`（不伪造 settled）。
- **P1 明确不实现**：timed 提问的 `ctx.userQuestions.attachWait` 前台认领；bridge 重启后从 `userQuestions`
  投影恢复 pending（旧卡片按 `pending/list` 消失 + host-restarted 语义处理）。legacy（非 timed）工具提问
  不进入 DSH 投影；若 bridge 没有任何该会话订阅事件，只能 `closed-unconfirmed`。

**逐请求授权（protocol §8.3 / §8.5 #4）**

- 每个 `req` 在方法分发前检查：binding 存在、binding 未吊销、device 未吊销、`authEpoch` 与连接认证时严格相等。
- 失败：普通方法返回对应 auth 错误（`auth/unknown-binding|binding-revoked|epoch-mismatch`）并关闭连接
  （吊销 → 4001，其余 → 4003）；`approval/respond`/`question/respond` 在吊销时返回 `interaction/revoked`。

**吊销（pending 与帧）**

- `binding/revoked` 必须携带吊销后的 `authEpoch`（number）。
- 已由被吊销 binding/device 答复（submitted）的 pending：全局关闭 `interaction/closed{reason:"revoked"}`，
  之后同 pending 的答复返回 `interaction/revoked`。
- 未答复的 live pending：只向被吊销设备的连接发送 `interaction/closed{reason:"revoked"}`（作为失效通知），
  **不**全局关闭；其他设备仍可答复并 settled。
- `POST /admin/revoke` 的 `closeConnections:false` 是 loopback 诊断/测试开关（默认 true）；它不跳过吊销，
  只保留 socket 以验证「下一请求被拒」。不得在桌面产品流程中使用。

**并发配对（protocol §3.2.3 的落地）**

- 同一 bridge 进程内 claim 串行化；`bindingId` 在 claiming 事务内预留；claimed 重试/并发重试返回同一证书
  （`duplicate:true`）；不同公钥抢同一码只允许一个成功。
- probe 的 timed 行为来自临时实例的 preset 覆盖（`tool-ask-user.mode:"timed"`），仅测试夹具使用，
  不改变产品默认 preset；legacy/timed 两种工具在本协议下都允许，区别只在 continued 是否可被投影跟踪。

---

## 15. App 在线更新（APK，2026-10-22）

> 范围：本轮只做 **APK 层**。JS 热更（expo-updates）是独立决策，未实现，因此**没有** js 通道 ——
> 不在信任路径里留未演练的分支。

### 15.1 信任模型（先看这一节）

更新通道是**远程代码执行通道**，所以：**网关不参与"更新是否可信"的判定**。

| 环节 | 谁保证 | 机制 |
|---|---|---|
| 清单真实性 | 离线发布密钥 | Ed25519 签名；公钥 `UPDATE_SIGNING_PUBLIC_KEY` **编译进 App**，不经网络下发 |
| 清单新鲜度 | App | `issuedAt`/`expiresAt`（含 5 分钟时钟宽容，与 §3.2.2 证书一致） |
| 版本比较 | App | 严格比较 `versionCode`（不是版本名字符串） |
| 安装包完整性 | App + 原生 | 清单里的 `sha256` 与 `sizeBytes`；原生边下边算，不符即丢弃 |
| 分发可用性 | Gateway | 只负责把字节发出去；可拒绝/重放，但**无法伪造** |

推论（安全性质，必须保持）：
- 网关被攻破 ⇒ 攻击者可让用户**收不到**更新或**反复收到同一份已签名更新**，但不能下发任意 APK；
- 清单私钥只存在于发布机（仓库外），**服务器上没有任何私钥**；
- `fileUrl` 必须是**路径**（`/v1/...`）。绝对 URL / `//host` 一律判 `malformed`：App 只 pin 了网关这一个
  源，允许绝对 URL 等于允许把安装包指向未经 pin 校验的主机。

### 15.2 清单格式（`dshmobile/update-apk/v1`）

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

### 15.3 Gateway 路由（匿名、只读）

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
- 默认发布目录 `<dataDir>/updates`；可用 `updatesDir` 覆盖（传 `""` 关闭）。
- 本条路由**只读**。同一目录的写入路径是 loopback 管理面（§15.4），公开面永远不会接受写入。

### 15.4 Gateway 管理面：上传 / 校验 / 激活（loopback admin，2026-10-24）

发布曾经等于「在发布机上签名，然后 `scp` 两个文件进发布目录，顺序还不能错」。那条路径上**没有任何一处校验两者是否自洽**，于是每一类错误都是「发布者无感、用户可见」：清单先到（或漏传）⇒ 所有手机 404；清单里的 `sha256`/`sizeBytes` 与实际 APK 不符 ⇒ 用户下完几十 MB 才被丢弃；`versionCode` 没递增 ⇒ 更新对已升级的手机永远不可见；清单过期或签名不对 ⇒ 所有手机拒绝更新。本节把这些检查搬到服务器上，在字节**成为「当前更新」之前**完成，并留下激活记录。

**位置与鉴权**：全部端点只在 **loopback 管理面** `http://127.0.0.1:<adminPort>`（默认 8444）提供，强制 `Authorization: Bearer <adminToken>`（`<dataDir>/admin.token`，与其它 `/admin/*` 同一套）。公网 `:8443` **不提供** `/admin/*`。跨机发布用人工隧道：

```bash
ssh -L 8444:127.0.0.1:8444 <user>@<gateway> -N
node tools/release/upload.mjs --admin-url http://127.0.0.1:8444 --apk <release.apk> --manifest dist/updates/manifest
```

不把写入口放到公网的理由很直接：那会新增一个「任何人都能让你缓冲 90 MB 请求体」的面，而唯一合法的写者本来就是持有 admin token 的操作者。

#### 15.4.1 端点

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/admin/updates` | 库存：当前 live、目录内产物、激活账本 |
| GET | `/admin/updates/artifact?name=<name>` | 单个产物的 `sizeBytes`/`mtime`/**`sha256`**（按需完整哈希） |
| POST | `/admin/updates/stage?artifact=<name>[&overwrite=1]` | body = **APK 原始字节**，流式写入后原子落盘 |
| POST | `/admin/updates/activate[?allowDowngrade=1]` | body = **清单原始字节**，校验通过后原子成为 live |
| POST | `/admin/updates/deactivate` | 撤回 live 清单（幂等） |
| POST | `/admin/updates/remove` | JSON `{"artifact":"x.apk"}`，删除**未被 live 引用**的产物 |

`GET /admin/updates` 的响应：

```jsonc
{
  "updatesDir": "/opt/dsh-gateway/data/updates",
  "enabled": true,
  "policy": { "publicKeyFingerprint": "<sha256 hex>", "verification": "enabled" }, // 或 "unavailable"
  "live": null, // 或下方对象
  "artifacts": [
    { "name": "dsh-mobile-4.apk", "sizeBytes": 93602003, "mtime": 1761, "servable": true, "isLive": true }
  ],
  "releases": [
    { "id": 7, "versionCode": 4, "versionName": "0.4.0", "artifact": "dsh-mobile-4.apk",
      "sha256": "<64hex>", "sizeBytes": 93602003, "manifestSha256": "<64hex>",
      "fileUrl": "/v1/updates/apk/dsh-mobile-4.apk", "expiresAt": 1761,
      "activatedAt": 1761, "deactivatedAt": null, "actor": "admin",
      "manifest": "<清单原文>" }
  ]
}
```

`live` 非 null 时：

```jsonc
{
  "manifestSha256": "<64hex>",      // 清单文件字节的 sha256
  "manifest": "<清单原文>",          // 逐字节，便于与「我传上去的那份」直接比对
  "sizeBytes": 547, "mtime": 1761,  // 清单文件的
  "body": { /* 解析后的清单，含 sig；不是 JSON 对象时为 null */ },
  "versionCode": 4, "versionName": "0.4.0",  // 解析不出时为 null
  "verification": { "ok": true },   // 或 {"ok":false,"reason":"malformed|signature|expired|not-yet-valid|not-newer|unavailable"}
  "artifact": { "name": "dsh-mobile-4.apk", "present": true, "sizeBytes": 93602003, "sizeMatches": true }
}
```

- `live.verification` 回答的是「手机能不能接受这份清单」（签名、格式、时间窗），与「比我这台手机新吗」无关，因此它按 `versionCode: 0` 校验。
- `live.artifact` 只比对**大小**：`present`/`sizeMatches` 是廉价的 `lstat` 结果。内容一致性由 `activate` 在激活时验证过；需要当下确认字节时用 `GET /admin/updates/artifact?name=`。
- `artifacts[]` **故意不含 `sha256`**：那要求每次读取并哈希所有产物（每个 ~90 MB）。
- `releases[]` 是**账本**（本 API 做过什么），不是事实来源——live 是什么由磁盘上的 `manifest` 决定。`deactivatedAt` 的语义是「这一行从什么时候起不再 live」，所以**有 live 时恰好一行 `deactivatedAt === null`**（被新版本取代的旧行同样会被关闭）。手工放进目录的清单不会出现在账本里。

#### 15.4.2 `POST /admin/updates/stage`

- `artifact` 必须是**单段**文件名（同 §15.3 的 `[A-Za-z0-9][A-Za-z0-9._-]{0,127}`，且不得为 `manifest`）；上限 256 MiB（与公开路由一致，避免「上传收下、下载拒发」）。
- 写入过程：隐藏临时名 `.tmp-<random>` → `fsync` → 原子 `rename`。半成品**永远不会**被公开路由服务到（名字规则不允许前导点，这也正是临时名带点的第二个理由）。
- 同名同 `sha256` ⇒ `200 {alreadyPresent:true}`：重复执行同一次发布是正常操作，不是冲突。同名不同内容 ⇒ `409 artifact-exists`，除非带 `overwrite=1`。
- 声明了 `Content-Length` 且与已发布文件大小不符时**先拒绝、不读 body**，避免为一个注定失败的请求白传 90 MB。
- 被拒绝的请求会把未读的 body 丢弃（drain）：上传方是按背压写的，服务端若「停止读取同时回答」会让客户端卡在一个永不排空的写操作上。

#### 15.4.3 `POST /admin/updates/activate`

校验顺序（决定了你拿到哪个错误码）：

1. **结构** → `400 manifest-invalid`：body ≤ 64 KiB 且是 JSON 对象、无未知字段（多了字段说明这不是本格式描述的文档）、`v`/`kind` 判别符正确、`fileUrl` 形如 `/v1/updates/apk/<单段名>`、`sha256` 为 64 位小写 hex、`sizeBytes` 为正整数、`versionCode` 为非负整数。
2. **产物一致性** → `409 artifact-missing`（该名字不在发布目录）、`409 artifact-mismatch`（`sizeBytes` 或 `sha256` 与磁盘上的字节不符）。
3. **真实性与新鲜度** → `409`，用与 App **同一份** `verifyApkUpdate` 与**同一把** pin 公钥校验，失败时**原样透出手机端的理由**：`signature` / `expired` / `not-yet-valid` / `malformed` / `not-newer`；公钥不可用时 `verification-unavailable`（fail-closed）。

通过后：把**收到的原始字节**原子写入 `<updatesDir>/manifest`（绝不重新序列化——签名覆盖精确字节），追加一行账本与审计，返回
`{ok, versionCode, versionName, previousVersionCode, artifact, sha256, sizeBytes, manifestSha256, fileUrl, expiresAt}`。

**版本策略**：默认要求 `versionCode` **严格大于**当前 live 的 `versionCode`。这正好等价于手机端的判据，因此「网关接受了」就意味着「每台会看到它的手机都会行动」。`allowDowngrade=1` 放开为 `<=`，只有两种正当用途：给落后的手机提供上一个可用版本；或在清单过期后**用同样的 `versionCode` 重新签发更长的窗口**（续期）。

`versionCode` 必须是**非负**整数：结构上接受 `0`，但 `0` 永远无法被激活——没有任何手机比它更旧，校验必然返回 `not-newer`（带 `allowDowngrade=1` 也一样，因为它只把校验基数降为 0，而判据是严格大于）。

**不能靠「发一份更低的清单」回滚**：Android 不允许低 `versionCode` 覆盖安装，App 也判 `not-newer`，所以对已经装上更高版本的手机**没有任何回退手段**；把 live 换成更低的清单只会让它对所有人变成空操作。唯一的补救是 **`deactivate` 撤回**，或发一个 `versionCode` 更高的新构建。

#### 15.4.4 撤回与删除

- `POST /admin/updates/deactivate`：删除 `<updatesDir>/manifest`，公开路由随即 404 `not-published`；幂等（没有 live 时 `removed:false`）。撤回后，任何**有效且未过期**的清单都可以重新激活——包括把账本里保存的原文放回去，这是「发错版本但已经有人下载」之后唯一的补救。
- `POST /admin/updates/remove`：删除产物；被 live 清单引用的产物拒绝删除（`409 artifact-live`），必须先 `deactivate`（否则等于让所有下载 404）。

#### 15.4.5 错误码

| 码 | HTTP | 出现在 |
|---|---|---|
| `updates-disabled` | 409 | 全部（未配置 `updatesDir`） |
| `invalid-artifact-name` | 400 | stage / artifact / remove |
| `empty-body` | 400 | stage / activate / remove（零字节 body） |
| `artifact-too-large` | 413 | stage |
| `artifact-exists` | 409 | stage |
| `manifest-too-large` | 400 | activate |
| `manifest-invalid` | 400 | activate（结构 / 判别符 / 未知字段） |
| `artifact-missing` | 409 | activate |
| `artifact-mismatch` | 409 | activate |
| `signature` `expired` `not-yet-valid` `not-newer` `malformed` | 409 | activate（手机端判据原样透出） |
| `verification-unavailable` | 409 | activate |
| `artifact-not-found` | 404 | artifact / remove |
| `artifact-live` | 409 | remove |
| `invalid-arguments` `body-too-large` | 400 | remove |
| `method-not-allowed` | 405 | 方法不匹配 |
| `not-found` | 404 | `/admin/updates/<未知子路径>` |
| `internal-error` | 500 | 本地文件系统 / SQLite 故障 |

错误体统一为 `{"error":"<code>","message":"..."}`。

（HTTP **解析层**的畸形请求不在此表：那由 Node 的 HTTP 服务器直接以不带 body 的裸 `400` 应答并断开连接，与本节 API 无关。）

#### 15.4.6 配置与信任边界

- `updatesDir`：默认 `<dataDir>/updates`；传 `""` 同时关闭公开路由与管理面。
- `updatePublicKey`：默认就是 **App 里 pin 的那把** release 公钥（同一份源码常量），所以网关与手机对真伪的判定不会漂移；只有轮换密钥时才需要覆盖。显式传 `""`（JS 调用方也可以传 `null`）表示「本网关无法校验」⇒ `activate` 一律 `409 verification-unavailable`（**fail-closed**，绝不静默接受未校验的清单；stage 仍可用）。只有**完全不传**该配置才会回落到 pin 公钥——注意这与 `??` 的直觉相反：显式的「没有密钥」**不会**被当成「用默认密钥」。
- **§15.1 的信任模型没有改变**：网关依然**不是**更新真伪的权威，服务器上**没有任何私钥**。本节的校验是**纵深防御与操作安全**（把发布错误挡在用户前面），不是信任锚：即使网关被完全控制，攻击者也只能「让你收不到更新」或「反复给你同一份已签名更新」，无法伪造。
- 审计：`update-staged` / `update-activated` / `update-deactivated` / `update-removed`，拒绝路径为 `update-rejected`（`subject` 是错误码）；用 `GET /admin/audit` 或 CLI `audit` 查看。

#### 15.4.7 已知限制（当作事实，不要当成待办）

- **上传不支持断点续传**：中断就重传整个文件（服务端只写隐藏临时文件并在失败时删除；同内容重传幂等，不会破坏已发布产物）。
- 发布目录**仍然公开可读**（按精确名字）：已 stage 但未 activate 的 APK 也能被猜到名字的人下载——与 `scp` 时代相同；它不会被任何手机安装，因为没有签名清单指向它。
- 管理面只覆盖「经本 API 的写入」：用 `scp` 或手工替换文件依旧**绕过全部校验**。磁盘始终是事实来源，账本只是记录。
- `deactivate` 后公开路由是 404（`not-published`），App 侧显示「已是最新」——撤回**不会**通知已经装上坏版本的手机。

### 15.5 发布流程（`tools/release/publish.mjs`）

```powershell
node tools/release/publish.mjs --apk <release.apk> --secrets <密钥目录> --version-name 0.2.0 --notes "..."
```

- `versionCode` **从 APK 里读**（`aapt2 dump badging`），并拒绝与 `--version-code` 不一致的输入：
  清单与 APK 不一致会让每台手机反复提示更新（清单更高）或永远看不到更新（清单更低）。
- 写盘后**用公钥自验**才报告成功（"自验通过"≠"手机上一定通过"，但能挡掉绝大多数错误）。
- 上传顺序：**先 APK，后 manifest**（反向会让所有手机下载 404）。manifest 每次请求现读，无需重启网关。
- **推荐上传方式**是 §15.4 的管理面（`node tools/release/upload.mjs --apk <apk> --manifest dist/updates/manifest`）：
  它由服务端替你完成「APK 先落盘、清单后激活」的正确顺序，并在激活前校验签名/时间窗/产物一致性/版本递增。
  手工 `scp` 仍然可用，但它**绕过全部校验**，因此顺序、`sha256`、`versionCode` 都得自己保证。

### 15.6 App 侧

- `contracts/update.ts`（接口）+ `update/logic.ts`（纯决策）+ store
  `checkForUpdate()` / `downloadAndInstallUpdate()` / `installDownloadedUpdate()` + 设置页更新卡片。
- `UpdateDownloadService` 以 Android foreground `dataSync` 服务在独立线程执行下载，不占用 Expo 原生调用队列；
  下载不依赖电脑 WebSocket 连接。通知展示进度和完成状态，点击返回应用；后台完成不会主动打开安装器。
- 使用独立的 pinned OkHttp 客户端，关闭重定向，64 KiB 流式写入按 SHA-256 命名的缓存文件。
  普通网络错误最多尝试 4 次，以 1/2/4 秒退避续传；失败保留 `.part`，下一次点击继续下载会重新验证清单后续传。
  服务端不支持 Range、返回完整 200 时安全重头写入；错误 Range、大小或最终 SHA-256 不符则清理损坏文件。
- 任务快照原子持久化，原生事件约每 350 ms 上报已下载字节、总大小、速度和下载/校验阶段；
  应用恢复前台、JS runtime 重建后读取快照。页面显示百分比、MB、速度、平滑进度条与轻量呼吸动效，
  遵循系统减少动态效果和应用简化渲染设置。
- 校验通过的 APK 保留在缓存中，关闭安装弹窗后仍显示「立即安装」「重新下载」。再次安装不要求网关在线，
  原生每次重新验证文件大小和 SHA-256；文件丢失或损坏时恢复下载入口。只有显式重新下载才主动清理缓存。
- 权限和 FileProvider 在原生模块 manifest 中声明并随 prebuild 合并：`FOREGROUND_SERVICE`、
  `FOREGROUND_SERVICE_DATA_SYNC`、`WAKE_LOCK`、`POST_NOTIFICATIONS`、`REQUEST_INSTALL_PACKAGES`。
  Android 13+ 在用户发起下载时申请通知权限，拒绝仍可下载；安装来源未授权时打开系统设置，返回后点击安装。
  FileProvider 只暴露缓存的 `updates/` 子目录。
- 系统强行停止应用不会被服务绕过；下次打开应用可恢复保存的任务/分片。完成通知依赖系统通知权限。
- 更新入口可关闭：构建里没有原生模块时 `updateSupported=false`，设置页隐藏该行。

### 15.7 签名与迁移（重要）

- release 签名走 `apps/mobile/keystore.properties`（**已 .gitignore**，指向仓库外的 keystore）。
  **必须固定同一个 key**：Android 只允许同签名的 APK 覆盖安装。
- 历史上 release 构建一直用 `debug.keystore`。切换到正式 key 后，**老安装包必须卸载重装一次**
  （卸载会清掉 Keystore 包装的设备身份 ⇒ 需重新配对）；此后原地升级永久可行。
- 丢失 keystore ⇒ 今后只能卸载重装（等同换 key）。口令与私钥均在仓库外备份。
