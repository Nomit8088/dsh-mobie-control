# 阶段 0 报告：协议事实验证（Node 客户端，部分范围）

> 文档状态：历史归档（2026-10-27 整理）。正文保留原记录时点的方案、结论与验证范围；其中“当前”“未实施”和待办不代表现状。当前入口见[文档中心](../../README.md)，功能状态见[现状表](../../shared/feature-matrix.md)。

- 日期：2026-10-18
- DSH 版本：`0.2.1-rc.2`（本机全局安装）——**本报告所有结论以本机 DSH 0.2.1-rc.2 源码/类型定义为准**
- 验证脚本：`tools/protocol-probe/probe.mjs`
- 运行环境：Node.js 24（`v24.18.0`，`fetch` + `ws` 客户端）
- 被测实例：本机临时 `dsh --profile web --port 3999 --no-open`（独立进程，验证完即终止）
- 结论：**阶段 0 协议事实验证（部分范围）**。官方 HTTP/WS 协议中的一小片事实已由 Node 24 客户端实际读取成功；
  但这只覆盖「Node 客户端 + 空闲会话 snapshot」，**不是**对 Android App、桥接架构或产品链路的验收。

> 范围声明：本轮没有验证 Android/Hermes 运行时、运行中回合的 token 流、prompt/cancel、审批/提问回答、
> 断线恢复、多端仲裁、Host 插件与 Gateway 的任何部分。原文中「`mobile/v1` 桥接设计成立」等表述已删除：
> 协议事实成立 ≠ 设计方案成立，后者必须由 P1 原型与 Node 测试客户端验证。

## 1. 三分口径

状态标记沿用 [implementation-facts.md](../../shared/implementation-facts.md)：

- **✅源码确认**：在本机安装包的 `.d.ts` / 编译后 JS 中直接读到，未运行。
- **✅已运行验证**：本机探针实际跑通、有输出。
- **⏳尚待验证**：只有设计推断，必须由 P1 原型或后续探针证明；**不得写成已通过**。

## 2. 运行方式（保留）

```powershell
pnpm install
# 另起一个 DSH web（勿占用正在用的 3080）
dsh --profile web --port 3999 --no-open
# 复制终端打印的 <http://127.0.0.1:3999/?token=...>
node tools/protocol-probe/probe.mjs "<URL>"
```

## 3. ✅源码确认（读本机 0.2.1-rc.2 安装包，未运行）

以下事实与本次探针的解读方式直接相关，证据与行号见 [implementation-facts.md](../../shared/implementation-facts.md)：

| # | 事实 | 依据 |
|---|---|---|
| 1 | **会话业务入口是 `ctx.sessionController`**；`ctx.sessions` 只是内存 live SessionStore（`list()` 只返回 live 会话，无 prompt/follow/page/search 等业务方法） | facts §A1/§A2 |
| 2 | `session/list` 请求键是 `_request`（空对象），响应 `{items}`；列表包含持久化但未激活的会话 | facts §A3 |
| 3 | `session/follow` **没有 `lastSeq`**，打开帧总是完整 `snapshot`（`cursor`/`records`/`hasMore`/`projections`）；后续 `event` 帧 seq 严格连续，跳号直接失败、不自动修补 | facts §A5/§C1/§C3 |
| 4 | `session/page` 用 `throughSeq` + `beforeSeq` 做历史分页，冷读不激活 Agent；`session/control` 每代先 `baseline` 再 `projection`（baseline 只覆盖 live 会话） | facts §A5 |
| 5 | `session/prompt` 带**客户端生成的 `requestId`**，服务端按 `requestId` 查重（响应丢失可用同一 ID 重试，不产生重复消息）；`mode` 区分 `queue` / `steer` | facts §A4 |
| 6 | `assistant-stream` 是**进程内临时流**，不是持久事件：`attemptId` / `revision` / dense 0-based `index` + baseline；`end.outcome` 为 `committed` 或 `abandoned`，客户端必须自建状态机（不能只按 seq 合并） | facts §C2 |
| 7 | 审批/提问经 `$events` waterfall 下发，回答走 `POST /api/$events/result`；多 owner client 为 **first-result-wins，其余收 `cancel`**；普通 emit 不重放，未结算 pending 会在新 owner 连接重投 | facts §B1–§B4 |
| 8 | 提问有 `open`（当前 waterfall 回答）与 `continued`（只能后续 turn 以新消息回答，走 `userQuestions.answer`）两条路径 | facts §B5 |
| 9 | 官方两种 cookie：v1（30 天、跨 `dsh web` 重启、owner 全权限、无设备身份/吊销）、v2（与单条 socket 生命周期绑定）；官方**没有 logout/设备吊销** | facts §D1 |
| 10 | `dsh-host-webserver` 的 `host` 允许**具体 LAN IP**（但 P1 不用官方 Web API 直接承手机流量，改用 bridge 自有监听器） | facts §D2 |

## 4. ✅已运行验证（Node 24 客户端，空闲会话）

| # | 已验证 | 结果 |
|---|---|---|
| 1 | `GET /?token=` → 303 + `Set-Cookie`（不跟随重定向） | ✅ 拿到 v1 cookie（30 天、按 authority 绑定） |
| 2 | `POST /api/session/list`，信封/`args` 精确 | ✅ 返回 44 条会话 |
| 3 | WS `/api/remote.mux`，`$events` 首帧 `ready {clientId, host}` | ✅ 连接就绪 |
| 4 | `session/follow {request:{address:{kind:'session',sessionId}, assistantStream:true}}` 首帧 snapshot | ✅ 空闲会话 `cursor=2086, records=735, hasMore=true, projections=2` |
| 5 | `session/control` 首帧 `baseline` | ✅ `{sessions:0}`（空闲实例，baseline 只列 live 会话） |

补充观察（单次运行，不构成完整矩阵）：Node 客户端未发送 `Origin` 头也通过信任围栏；本次未发送任何
`prompt`，因此 follow 只收到 `snapshot×1`，没有任何 `event` / `assistant-stream` 帧。

## 5. ⏳尚待验证（不能标成通过）

- **Android/Hermes** 上的 `fetch`/WS/JSON 行为、原生模块（含抓 `Set-Cookie` 的 303 处理）；
- 运行中回合的 **assistant-stream 增量**（需要真正触发一次 prompt 并观察 `chunk`/`end`）；
- `session/prompt`（含重试幂等）与 `session/cancel` 的实际语义；
- 审批 waterfall / `POST /api/$events/result` / 提问回答（含 `open` 与 `continued` 两条路径）；
- 断线重连与恢复：重开 follow 拿新 snapshot + `page` 补旧页 + assistant baseline；
- 多端（桌面 + 手机）竞争作答的 first-result-wins / cancel 体验；
- Host 插件内 loopback 官方 owner 事件客户端方案（复用 `$events` 仲裁）；
- bridge 的 LAN TLS 监听 + 设备证书/配对 + 吊销闭环；
- Gateway（Cloudflare Workers / DO / D1 / KV、配对码、WS 票据、小米推送）的任何部分；
- 多电脑切换与 App 侧数据隔离。

## 6. 与 P1 的关系（原结论已修正）

- **P0 探针只作独立验证工具**，不进入 App 产物，也不代表产品接入方式。
- 原文「P1 不需要 Host 插件/Gateway，直接用 v1 cookie 连官方协议」**不成立**：v1 cookie 是 owner 全权限、
  无设备身份、不可吊销，不能作为手机长期凭据；也不应把官方 Web API 直接暴露到 LAN。
- **正式 P1 走 bridge 窄协议 `mobile/v1` + LAN 设备证书**（TLS + 二维码/手填固定自签指纹 +
  Ed25519 设备密钥与主机签名绑定证书 + 挑战-响应，可吊销），官方接口只在 bridge 进程内 loopback 使用
  （用于审批/提问 owner 客户端）。该接入方式本身仍是 ⏳待验证。
- P1 的正式验证工具是 `tools/bridge-probe`（假手机 Node 客户端）。本探针只保留补验用途：
  加 `--prompt` 观察运行中 token 流、加 `--cancel`、验证 `$events/result` 往返；
  这些结论只能作为 P1 原型的输入，不能代替 P1 验收（R1–R5 与 R6 的 LAN 部分，见 feature-matrix §9）。

## 7. 实际输出（原始记录）

```
[probe] token exchange: 303 | authority: 127.0.0.1:3999 | cookie: dsh-auth-…
[probe] session/list ok: 44 sessions
[probe] WS connected: ws://127.0.0.1:3999/api/remote.mux
[probe] $events ready frame: {"clientId":"a155…","host":{"home":"C:\\Users\\nomit"}}
[probe] session/follow snapshot: cursor=2086 records=735 hasMore=true projections=2
[probe] follow stream frames: snapshot×1
[probe] session/control baseline: {"sessions":0}
[probe] probe OK
```

## 8. 时间线与复跑约定

- 2026-10-18：首次运行通过（Node 24 / DSH 0.2.1-rc.2 / 空闲会话），本报告按三分口径重写。
- 后续复跑必须在同一实例上注明：日期、DSH 版本、Node 版本、是否有运行中回合、结论落在哪一档状态；
  只验证过的事实不因设计变化而升级为「已通过」。
- 相关文档：[implementation-facts.md](../../shared/implementation-facts.md)（事实来源）、
  [native-mobile-remote-design.md](../design/native-mobile-remote-design.md)（方案）、
  [protocol.md](../../shared/protocol.md)（`mobile/v1` 规范）。
