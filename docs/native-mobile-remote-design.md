# DSH 原生手机远程控制：架构方案与实现路线

> 目标：做一个**真正的原生 App**（当前只做 Android；iOS 暂不排期），远程操控跑在自己电脑上的 DSH（DeepSeek Harness），
> 支持**多台已绑定/已登录设备之间切换**，体验对标 ChatGPT / Grok 手机 App；而不是像
> `dsh-pocket` 那样在手机浏览器里打开 DSH 的 Web UI。
>
> 本文基于本机安装的 DSH `0.2.1-rc.2` 源码/类型定义盘点，以及公开的社区项目事实。
> 文中所有 DSH 内部结论都标注了包名与文件位置，便于复核。

---

## 0. TL;DR

**推荐架构（目标态）＝「原生 App + 窄协议 Host 插件 + 加密 Gateway 中转」三件套：**

```
┌─────────────┐        WSS（外网主路径）        ┌──────────┐   outbound WSS   ┌────────────────────┐
│  手机 App   │ ⇄  Gateway（presence/配对/推送） ⇄ │  Worker  │ ⇄  /mobile 协议 ⇄ │ DSH 进程（Host 插件）│
│ Expo / RN   │   局域网时直连 ws://<worker>      │ 电脑端   │                  │ ctx.sessions 等     │
└─────────────┘                                  └──────────┘                  └────────────────────┘
```

- 传输：Gateway 只做**帧转发**（不理解会话协议），电脑主动外连，不需要公网 IP / 端口映射。
- 协议：自定义窄协议 `mobile/v1`（JSON-RPC + 会话事件流），由 DSH **Host 插件**实现，白名单映射到
  `ctx.sessions` / `ctx.approval` / `ctx.userQuestions` 等内部服务，不把整个 Web API 暴露给手机。
- 认证（无账号）：电脑生成一次性配对码，手机扫码/手填完成绑定；每台电脑一条绑定，设备级凭据
  （短 JWT + refresh）可单独解绑/吊销；账号体系留作远期。
- 多设备：App 内「设备列表 + 在线状态（presence）+ 当前设备切换」，每台设备各有自己的会话列表。
- 推送：审批/提问/回合结束走 Gateway → **小米推送（Mi Push）**（仅覆盖小米系设备，见 §4.6），
  通知点开进 App 审批（通知内直接作答降级为 P3）。
- 断线：会话事件 append-only 带 `seq`，重连后 `snapshot + 增量` 或 `resync(lastSeq)` 补齐。

**关键判断：**

1. 不要改造/透传整个 DSH Web 客户端协议来给手机用——它是为浏览器 UI 设计的（React DOM 插件树、launch token
   换 cookie、按 authority 绑定的登录态），对移动端既重又不安全，且上游一改就碎。
2. 但**协议形态要跟官方对齐**：RPC 信封、会话事件（`seq`、history、follow）几乎可以原样透传，Host 插件只做
   「鉴权 + 白名单 + 适配」，这样未来 DSH 上游演进的迁移成本最低。
3. 「多设备切换」本质是 **App 侧的设备凭据仓库 + Gateway 侧 presence** 两件事，不需要 DSH 核心改动。
4. 社区已有可参考的实现（见 §2.2）：`dsh-pocket` 是浏览器方案（你要避开的路线）；`掌鲸 DSH Pocket`
   是同款三件套的**原生 Expo App** 实现，但其仓库目前**没有 LICENSE**（默认保留所有权利），只适合读架构、
   不适合直接抄代码；`dsh-pocket` 主仓是 GPL-2.0，同样注意许可证。
5. **本机版本的协议层基本齐全，缺的恰好是产品层**：配对/设备身份/撤销、多主机清单、推送、后台保活、
   离线缓存都要自建。⇒ 主要工作量在 Host 插件 + Gateway + App，而不在重写协议。

---

## 1. 目标与边界

### 1.1 要做的事

| 能力 | 说明 |
|---|---|
| 原生 App | Android 原生 App（本轮）；独立 App（非浏览器/PWA/WebView 套壳为终态）；iOS 暂缓 |
| 远程连接 | 手机在 4G/公司网也能连到家里/公司电脑上的 DSH |
| 设备绑定 | 每台电脑=一个绑定设备；扫码/手填一次性配对（无账号）；账号自动绑定留作远期 |
| 多设备切换 | App 内切换当前操控的电脑；显示在线/离线、最后活跃；各设备会话独立 |
| 移动端会话 | 会话列表、流式对话、工具/审批卡片、创建会话、取消/追问、附件 |
| 交互审批 | approval / user-questions 推送 + 在手机上直接同意/拒绝/回答 |
| 安全 | 设备级凭据可吊销、最小 API 面、传输加密、可选端到端加密 |

### 1.2 明确不做（第一版）

- 不做 DSH Web UI 的完整原生复刻（终端、插件市场、设置面板等桌面向功能不搬）。
- 不做「云端跑 DSH」的 SaaS（那是另一条产品线，见 §3 方案 D）。
- 不追求多用户协作/组织权限；先做单人多设备，分享配对是加分项。
- **首版不做账号体系/用户中心**：换机或重装需重新逐台配对（后续可加恢复码/导出，或远期账号）。

### 1.3 非功能要求

- 断线重连 < 2s 恢复增量，不丢消息、不重复渲染。
- 电脑休眠/DSH 重启后，App 能自动重连并提示「设备离线/已恢复」。
- 审批推送端到端延迟 < 5s（正常网络）。
- 凭据只存手机 Keychain/Keystore；Gateway 不存会话内容。

---

## 2. 现状盘点

### 2.1 DSH 已经提供了什么（可复用的地基）

#### Web 客户端协议（浏览器用，但形态可复用）

- **HTTP API 通道**：`/api`（`API_PATH = "/api"`）。请求/响应信封是 JSON：
  `{ type:'client-request', rpcId, method, payload }` /
  `{ type:'server-response', rpcId, result }`，`method` 形如 `"namespace/method"`。
  证据：`@deepseek-ai/dsh-client-connection`（`lib/types/rpc.d.ts`、`lib/index.js:14`）。
- **WebSocket 流通道**：`/api/remote.mux`，一条物理 WS 复用所有逻辑流（含心跳、流控）。
  证据：`@deepseek-ai/dsh-api-gateway`（`lib/client.browser.js:106`、`lib/index.js:133`）。
- **登录/认证**：`dsh --profile web` 启动时打印带一次性 launch token 的 URL（`?token=`），
  浏览器 GET `/` 用 token 换一个 **HttpOnly、SameSite=Strict、默认 30 天、按 authority 签名绑定** 的
  cookie（名 = 前缀 + sha256(authority)）；
  `/connect?token=...&interactions=answer` 可把 token 换成「独立 API operator」cookie（version 2）。
  签名密钥持久化在 credentials provider 中，所以 **v1 cookie 能跨 `dsh web` 重启存活**（launch token 不能；
  v2 也不行，见下）。证据：`@deepseek-ai/dsh-client-connection`
  （`lib/types/connect-protocol.d.ts`、`lib/index.js:276,335,347,440-538,555-558`）。

  > 对接手机时要特别注意（官方 README + 本机代码核实）：
  > 1. HTTP 只在「根路径换 cookie」和 `/connect` 两个入口接受 query token，**不接受 `Authorization: Bearer`**；
  >    全树也没有 API key / 设备证书 / OAuth device flow。
  > 2. 两种 cookie 差别很大：
  >    - **v1（`GET /?token=...`）**：30 天、签名密钥持久化、**跨 `dsh web` 重启仍有效**、共享
  >      `browserPeer`（owner，`interactions=answer`，无单 socket 限制）。⇒ **事实上唯一适合手机长期
  >      登录态的凭据**，MVP 可直接重放它；但它没有设备身份、不可单独吊销、authority 变了就失效。
  >    - **v2（`GET /connect?token=...&interactions=answer`）**：独立 owner Peer，**与单条 socket 生命周期
  >      绑定**（socket 关即删除，重启失效，重复挂接 409）；只有 `interactions=answer` 才能收/答审批。
  >      ⇒ 只适合一次性/短连接，不适合当设备登录态。
  > 3. 官方**没有 logout/吊销接口**，吊销现有凭据只能删 credentials 记录 + 重启进程；
  >    浏览器 cookie 是 owner 身份（全权限），**没有 per-device 概念**。
  > ⇒ 原生 App 的 MVP 可直接重放 v1 cookie；产品化必须在 Host 侧补「设备级凭据 + 配对 + 吊销」插件。
- **传入传输可注入**：官方客户端把 `fetch` / `WebSocket` / `streamBaseUrl` 做成可注入参数
  （`@deepseek-ai/dsh-client-connection/lib/client.node.js`、`dsh-api-gateway/lib/client.node.js`），
  `./stream-protocol` 明确面向「原生 Desktop」；协议本身不依赖 DOM/Node。⇒ 手机端可以写一个**很薄的
  传输层**（WS + POST），不必重写业务协议。
- **Peer / 访问控制**：每个连接被准入为一个 Peer；`dsh-api-remote-access` 实现了**方法级**访问控制
  （role / binding / condition / 每个 Peer 的 access snapshot，`remoteAccess/follow` 推
  baseline/upsert/remove 帧）。证据：`@deepseek-ai/dsh-api-remote-access/lib/types/types.d.ts`。
  ⚠️ **但本版本实际只有 `owner` 一种 principal**：`PrincipalMap` 只声明了 `owner`
  （`dsh-typert-protocol/lib/types/types.d.ts:363-370`），全树没有任何业务包注册非 owner policy
  （grep `registerPolicy` 只命中定义本身）。⇒ 当前浏览器/API/手机连接**全是 owner 全权限**；
  「手机 = 受限 peer」不是现成能力，需要在 Host 插件/核心**新增 principal kind + policy**（机制现成但未启用）。
- **监听地址**：`dsh web` 默认只听 loopback；`--host` 只接受**具体网卡 IP**（拒绝 `0.0.0.0`/`::`）；
  `--trusted-host` 放行非 loopback 的 Host/Origin（否则 `/api` 的浏览器信任围栏会拒绝）；
  `--public-url` 只影响打印/展示，不授予信任；支持 `--tls-cert/--tls-key`（无 ACME，公网需自备证书）。
  细节：信任围栏要求 `Host` ∈ {loopback, bind IP, trustedHosts}，`Sec-Fetch-Site: cross-site` 直接拒，
  `Origin` 若存在必须与 Host 同 authority——**原生客户端可以干脆不发 `Origin`**（官方允许）。
  证据：`@deepseek-ai/dsh-web-app/lib/startup.js`、`@deepseek-ai/dsh-host-webserver/lib/types/index.d.ts:60-88`、
  `@deepseek-ai/dsh-client-connection/README.md` 与 `lib/index.js` 信任检查。
- **WS 帧协议**：`/api/remote.mux` 上一条 WS 多路复用逻辑流。客户端帧
  `{type:'open', streamId, endpoint, payload}` / `{type:'item', streamId, value?}` /
  `{type:'end', streamId}` / `{type:'cancel', streamId}`；Host 帧
  `{type:'item'|'error'|'end', streamId, ...}`。
  证据：`@deepseek-ai/dsh-api-gateway/lib/types/stream-protocol.d.ts:1-172`。
- **人机交互走事件流**：Host 事件通过内部 `$events` 流下发（`ready` / `emit` / `waterfall` / `cancel` 帧），
  审批与提问在浏览器里是 **waterfall 帧**，回答通过 unary RPC `$events/result` 送回。
  ⇒ **纯 HTTP/短连接无法应答审批**，必须有活跃 WS；这决定了手机端审批实现（推送点开 → 建短 WS → 回答）。
- **官方 LAN 设备配对（本机确认不存在）**：社区 README 提到的 `/api/pair/issue`、`/api/pair/accept`、
  `dsh_pair` 设备 cookie，在**本机 `0.2.1-rc.2` 全树检索均无命中**；同时也没有 QR/配对码/设备注册/
  push token 的任何实现。⇒ 设备身份必须自建（§4.4）。**MVP 唯一捷径**：把 `dsh web` 打印的
  `?token=` URL 做成二维码，App `GET /?token=...` **不跟随 303** 并抓 `Set-Cookie`（v1，30 天），
  缺点是进程重启后 token 换新（但旧 cookie 仍有效）、authority 变了就失效、不能逐设备吊销。
- **会话数据模型**：会话事件是持久化的 `SessionWireEvent`，带连续 `seq`；有 history 分页、
  `loadThrough(seq)`、follow 帧、`higher-seq-wins` 的投影合并。⇒ 手机端做「快照 + 增量 + resync」是顺理成章的。
  证据：`@deepseek-ai/dsh-api-session-controller/lib/types/client/*`（`session.d.ts:115-140`、
  `session-wire-event.d.ts`、`projection-store.d.ts`）。
- **交互缝**：`dsh-user-approval` 是「approval/request waterfall + answerers，默认 fail-closed」；
  `dsh-user-questions` 是「agent 运行时向人提问」的抽象缝。⇒ Host 插件可以注册一个
  「手机 answerer」：把审批转发到手机、等手机回答（带超时/回落桌面端）。
- **客户端 UI**：Web UI 是 Cordis 客户端插件树 + **React DOM**（`dsh-client-ui-*`、`react-dom`、
  `@tanstack/react-virtual`），平台标记 `platform: "web"`。⇒ **React DOM 组件不能直接复用到 React Native**，
  原生 App 必须重写 UI（协议/类型可共享，UI 不能）。

#### 其他现成通道

- **ACP**：`@deepseek-ai/dsh-acp` 暴露 Agent Client Protocol（供 Zed 等编辑器），但 `dsh-acp-app`
  是 **stdio JSON-RPC**，面向本机进程集成，不适合手机远程交互。
- **SDK**：`@deepseek-ai/dsh-sdk-protocol` 是 newline-delimited JSON-RPC **stdio** 传输（SDK 运行时），
  同样更适合本机/服务端嵌入，而不是给手机当网络协议。
- **插件系统**：一切皆 Cordis 插件，可 `dsh plugin --profile web add <pkg> -w` 安装；插件能注册 HTTP 路由、
  RPC 通道、监听事件、访问 `ctx.sessions`/`ctx.approval` 等服务。⇒ **Host 侧改造的首选形态就是插件**，
  不需要 fork DSH 核心。

#### 今天「手机远程访问 DSH」的原始玩法

```
dsh web --host 192.168.x.x --trusted-host 192.168.x.x:3080   # 局域网
# 或 cloudflared / tailscale 隧道暴露 127.0.0.1:3080
# 手机浏览器打开带 ?token= 的 URL → 浏览器 cookie 登录 → 移动端 CSS/布局适配
```

`dsh-pocket` 就是把这个过程产品化：插件在 3081 起反向代理（Host/Origin 改写 loopback、HTTP+WS 透传、
gzip/brotli、密码/二维码、cloudflared 公网隧道），再注入一份 `dsh-web-mobile` 的移动端布局。
本质仍是 **浏览器打开 Web UI**。

### 2.2 社区先例（重要，能少走很多路）

| 项目 | 形态 | 与目标的关系 | 许可/状态 |
|---|---|---|---|
| [shaobeichen/dsh-pocket](https://github.com/shaobeichen/dsh-pocket) | DSH 插件：反向代理 + 二维码 + cloudflared + 移动端 Web 布局 | 就是你说的「浏览器方案」，**反面参照** | GPL-2.0，~1.9k stars，活跃 |
| [monster-echo/deepseek-harness-pocket（掌鲸）](https://github.com/monster-echo/deepseek-harness-pocket) | 电脑端 Worker(Tauri 托盘) + **Expo/RN 原生 App** + 加密 Gateway 中转；`packages/bridge-protocol` 自定义 `mobile/v1` 协议；账号登录自动绑定 + 扫码配对；presence/推送 | **与本文推荐架构几乎同构**，适合当参考实现/竞品 | 仓库**无 LICENSE**（默认保留所有权利），1 star，2026-09 后无更新 |
| [ds-hu/dsh-pocket-oauth](https://github.com/ds-hu/dsh-pocket-oauth) | 单端口 3081 + Gitee OAuth + 自建隧道（固定域名） | 浏览器方案 + OAuth 变体 | 开源，规模小 |
| [thinkmoon/dsh-remote-ui-gateway](https://github.com/thinkmoon/dsh-remote-ui-gateway) | 独立 8642 网关：登录页/Bearer、HMAC cookie、Host/Origin 原样转发、运行时追加 trustedHosts、用 launch token 换 owner cookie、WS 字节管道 | **网关/隧道层的工程细节参考**（浏览器向） | 开源 |
| [dsh-web-ui（dsh-remote-web-ui）](https://github.com/zhu1090093659/dsh-web-ui) | 二维码限时配对、已授权设备列表（在线/离线/逐设备吊销）、Cloudflare Worker 固定域名中继 | **设备列表与配对 UX 参考**；也暴露了官方无 `api/gate` 钩子导致吊销不生效的坑 | 开源 |
| [BotonJ/dsh-remote-link](https://github.com/BotonJ/dsh-remote-link) | 配对挑战（HMAC proof）+ 设备 cookie + 恢复码 + WS 心跳注入 + 审批离线推送（Bark/ntfy） | **配对/保活/离线推送的踩坑参考** | 开源 |
| `dsh-web-mobile`（mexiaosqwq） | 移动端 Web 布局适配 | 浏览器方案的 UI 部分 | MIT |
| dshbase 插件市场 | `dsh-pocket` 等插件索引 | 分发渠道参考 | — |

其他同层插件（均为浏览器/反代向）：`Leon0555/dsh-lan-access`、`kinderao/dsh-pocket-relay`、
`@grainytech/dsh-remote`、`dsh-remote-cpolar`、`dsh-bridge`。APK 分叉
[Mrsirlila/dsh-pocket-reportModify-and-add](https://github.com/Mrsirlila/dsh-pocket-reportModify-and-add)
是「WebView 壳 + 插件补丁」，证明「原生入口」需求真实存在，但仍是单主机。

**结论：**
- 「原生 App + 中转 + 电脑端 Worker」不是空想，已有人落地；可以直接参考其分层/协议/里程碑，
  但**代码许可要自己处理**（GPL 的不能闭源抄；无 LICENSE 的不能直接用）。
- 真正差异化的部分：**多设备切换的产品化**、**审批推送体验**、**与官方 DSH 的兼容性/安全模型**。

---

## 3. 架构选型

### 方案 A：WebView/Capacitor 套壳（不推荐作为终态）

用原生壳嵌 DSH Web UI（可复用 `dsh-pocket` 的隧道/认证），壳里再叠推送/扫码。
**优点**：最快得到一个可安装的验证 App，功能全对等。
**缺点**：本质仍是浏览器；移动端 UI 是「桌面 UI 缩小版」；后台/推送/通知动作受限；
与你要的「真正 App」不符。**只建议作为内部验证隧道/推送的临时形态。**

### 方案 B：原生 App 直连官方协议（隧道透传 `/api` + `/api/remote.mux`）

用 cloudflared/Tailscale/自建隧道把 `dsh web` 暴露成稳定 HTTPS 域名，App 用原生 HTTP/WS 客户端直接
实现 DSH 官方协议；不改 DSH 核心。
**优点**：改动最小、功能天然全对等、上游协议演进时跟随成本低。
**缺点**：
- 官方认证没有 `Authorization` 头，只能走 launch token→cookie 引导；cookie 是 **owner 全权限**、
  与 authority 绑定、**没有逐设备吊销、没有 logout**——分享/丢手机后只能删凭据重启进程；
- `/connect` 换到的 API 凭据与单条 socket 生命周期绑定，不适合长期手机连接；
- 暴露面是整个 Web API（含终端/设置/插件管理），对手机来说过大；
- 每条连接都是 owner peer，`dsh-api-remote-access` 的「非 owner 受限 peer」用不上；
- 会话 UI 仍要全部原生重写，协议却更重（投影、历史窗口、UI 专用事件）。
适合**个人极简 MVP**（Phase 0 验证），不适合作为产品架构。

### 方案 C：原生 App + 窄协议 Host 插件 + Gateway 中转（**推荐**）

```
App ⇄(WSS)⇄ Gateway ⇄(outbound WSS)⇄ Worker ⇄(in-process)⇄ DSH Host 插件 ⇄ ctx.sessions / ctx.approval / ...
```
- Host 插件在 DSH 进程内运行（Web profile 插件），只暴露 `mobile/v1` 白名单方法；
- Gateway 是「可替换的哑中转」：帧转发 + presence + 配对 + 推送，不解析会话内容；
- Worker = 插件内的 uplink 连接器（可先只做 `dsh web` 插件；后续再做 Tauri 托盘/自启）；
- App 用 Expo/RN 写原生 UI，只依赖协议包。
**优点**：安全面可控、设备级凭据、移动端协议轻、推送/多设备天然可做、与 DSH 核心解耦（升级风险小）。
**缺点**：需要写 DSH 适配层（白名单/事件映射/投影裁剪），工作量最大（Host 插件 + Gateway + App 三块）。
**这是本文推荐路线。**

### 方案 D：云端 DSH + 账号体系（ChatGPT 式终局）

把 DSH 跑在云主机/沙箱里，App 只是账号下的「工作区切换器」。适合团队/商业化，但需要云资源、
计费、隔离、合规；个人自用场景没必要。

### 选型建议

```
阶段 0   方案 B 最小验证：隧道/局域网暴露 + 抓 v1 cookie + 直连官方协议，验证会话/流式/审批
阶段 1   方案 C 直连版：Host 插件 + 局域网直连 + App 会话列表/聊天/发消息/审批（无 Gateway）
阶段 2   方案 C 完整版：Gateway + 配对 + presence + 小米推送 + 多设备切换 + 设备吊销
阶段 3   增强：E2E 加密、附件/搜索/fork、Worker 托盘桌面端、上架；账号体系/多账号留远期
```

---

## 4. 推荐架构详解（方案 C）

### 4.1 组件与职责

| 组件 | 职责 | 技术建议 |
|---|---|---|
| **Host 插件** `dsh-mobile-bridge` | 在 DSH 进程内实现 `mobile/v1`：鉴权、白名单方法、会话事件订阅、审批/提问 answerer、配对码生成、presence 上报 | TS，Cordis 插件；`@deepseek-ai/dsh-*` 包作为 peerDeps |
| **Worker**（可内嵌插件） | 主动连 Gateway 的 uplink；本机直连 WS 监听（可选 127.0.0.1:3780）；enrollment 注册；开机自启/守护/托盘 | 先：插件内 uplink + `dsh web` 启动即在线；后：Tauri 2 托盘 App + `dshc` CLI |
| **Gateway** | 自托管单用户：worker enrollment 鉴权、设备配对码交换、presence、帧转发、小米推送、限流；**无账号体系** | **首选 Cloudflare Workers + Durable Objects + D1/KV**（无服务器、WebSocket 中转/presence/配对/推送；本地用 `wrangler dev`）；备选 Node(Fastify)+Postgres+cloudflared 隧道（自有 VPS） |
| **手机 App** | 原生 UI、设备列表/切换、会话聊天、审批/提问、推送接收、安全存储 | Expo（RN）+ TS；见 §5 |
| **协议包** `@your/mobile-protocol` | 全系统唯一协议真相源（纯 TS 类型 + codec + 版本协商） | 不依赖 Node/DOM，app/插件/gateway/e2e 共用 |

### 4.2 协议设计（mobile/v1）

**原则**：信封对齐官方形态，降低未来迁移成本；只暴露手机需要的方法；事件原样透传。

```jsonc
// 建立连接（App → Worker）
{"t":"hello","v":"mobile/v1","app":{"name":"dsh-mobile","ver":"1.2.0","platform":"android"},
 "deviceId":"<uuid>","deviceToken":"<配对换来的 access token>","pairing":"<可选：首次配对码>",
 "resume":{"sessionId":"...","lastSeq":1234}}

// Worker → App
{"t":"hello_ok","v":"mobile/v1","worker":{"id":"<workerId>","name":"我的 MacBook","dshVer":"0.2.1-rc.2"},
 "caps":{"sessions":true,"approvals":true,"questions":true,"files":true},
 "device":{"id":"<deviceId>","bindings":["<workerId>"]}}

// RPC（与官方形似：{ns/method, args}）
{"t":"rpc","id":"c_1","method":"sessions/list","args":{}}
{"t":"rpc_result","id":"c_1","ok":true,"value":{"sessions":[...]}}
{"t":"rpc_result","id":"c_1","ok":false,"error":{"code":"...","message":"...","details":{}}}

// 会话事件流（SessionWireEvent 原样透传；客户端按 seq 幂等合并）
{"t":"event","sessionId":"s_1","seq":1235,"event":{...}}
{"t":"events","sessionId":"s_1","from":1235,"to":1236,"events":[{...},{...}]}

// 人机交互（也可走事件+快照，推荐事件驱动）
{"t":"approval_request","requestId":"a_1","sessionId":"s_1","tool":"bash","preview":"...","expiresInMs":600000}
{"t":"question_request","requestId":"q_1","sessionId":"s_1","questions":[...]}

// 生命周期/心跳
{"t":"ping"} / {"t":"pong"} 或 WS ping/pong
{"t":"presence","online":true,"lastSeen":...}   // Worker→Gateway 用
```

**方法白名单（第一阶段）**

| namespace | 方法 | 说明 |
|---|---|---|
| `system` | `hello` / `capabilities` | 版本协商、能力发现 |
| `sessions` | `list` / `create` / `fork` / `rename` / `archive` | 复用 `ctx.sessions.*` |
| `session` | `open` / `history` / `loadThrough` / `subscribe` / `unsubscribe` | 快照 + 增量 |
| `session` | `send` / `cancel` / `steer` | 发消息、取消、打断/引导（对应 DSH 的 input 机制） |
| `approval` | `respond` | `allowed-once` / `rejected`（`cancelled`/`unavailable` 由 Host 侧产生；本版本没有 allow-always） |
| `questions` | `respond` | 回答 |
| `workspace` | `list` | 新建会话时选目录 |
| `files` | `upload` / `download`（可选） | 附件；走独立 HTTP 路由更合适 |
| `notify` | `registerPush` | `{provider:'xiaomi', regId}` 注册到 Gateway（也可走配对时的 HTTP） |

**不做**：终端、设置、插件管理、文件系统任意浏览（第一版）。需要时按「方法级 role」逐步开放
（正好复用 `dsh-api-remote-access` 的 role/binding/condition 思路）。

**与官方协议（0.2.1-rc.2）的精确对应（实现必读）**

- unary：`POST /api/<ns>/<method>`，`Content-Type: application/json`；body
  `{type:'client-request', rpcId, method, payload}`，`payload` 只能有 `args` 一个字段；
  返回 `{type:'server-response', rpcId, result:{ok,value}|{ok:false,error}}`。`rpcId` 原样回显；
  含二进制的结果会变成 `multipart/form-data`（`metadata` 是信封 JSON，`bytes-N` 是二进制部件）。
- **arg 键名陷阱**：DSH 按编译后的 wire 形参名精确校验、多键/缺键都拒绝，所以透传时 JSON 要原样——
  例如 `session/list` 的键是 `_request`，而 `session/follow` 是 `request`。
- WS：`wss://<host>/api/remote.mux`；先发
  `{type:'open', streamId, endpoint:'$events', payload:{args:{}}}`，收到
  `item.value={type:'ready', clientId, host}` 才算连接就绪；随后 `$events` 下发 emit / waterfall / cancel。
- 会话：`session/follow {request:{address:{kind:'session', sessionId}, assistantStream:true}}`，
  首帧 `{type:'snapshot', header, cursor, records, hasMore, projections}`，之后 `event` /
  `assistant-stream`（token 级增量：text-delta / reasoning-delta / tool-call-delta / block-end / usage / finish）。
- 断点：`session/page {request:{throughSeq: cursor, beforeSeq?}}`；`session/control` 每代先 `baseline`
  再 `projection` 增量；`job/follow` 按字节偏移 `from` 续读（带 `lossy` 标记）；terminal 重连拿 `snapshot.screen`。
- 审批/提问：waterfall 帧必须回 `POST /api/$events/result`，body `payload.args = {clientId, eventId, outcome}`；
  审批 outcome 为 `allowed-once | rejected`；提问结果为 `{answers:[{id, selected, custom?}]}`。
- **每代重置**：每次重连都会发 `connection/reset`，基于 wire 的缓存必须重拉；`$events` 跨代丢失**不补发**，
  只能靠 follow/page/control 重建。服务端每 2s Ping；单流上行缓冲默认 256 KiB；鉴权/信任失败是 401/403 纯文本。

**断线恢复**
- 每个 session 有连续 `seq`；App 持久化 `lastSeq`。
- 重连 `hello.resume` → Worker 对比 journal：连续则 `events` 补增量；不连续则发 `snapshot`（当前投影 + tail seq）。
- 会话列表本身也带版本/水位，列表变更用 `list_changed` 增量帧。
- Worker 端对每个 device 维护「上次确认水位」，避免重复推送。

**版本协商**：`mobile/vN`，major 不匹配直接拒绝并提示升级（App/插件各带 min/max）。

### 4.3 Host 插件内的 DSH 适配点

| DSH 能力 | 插件用法 | 注意 |
|---|---|---|
| 会话列表/创建/分叉 | `ctx.sessions`（list/create/fork/refresh/search） | 只暴露必要字段；投影裁剪 |
| 会话打开/历史/事件 | Client 侧 `SessionBinding` / history paging / follow 帧；Host 侧对应服务/事件 | 事件原样透传；`seq` 单调 |
| 发消息/取消 | `ctx.sessions` / Agent 输入 API（与 Web 客户端同一路径） | 需处理 agent 忙/队列/权限 |
| 审批 | `dsh-user-approval` 的 `approval/request` waterfall：注册「mobile answerer」 | 与桌面 Web UI answerer 共存：**广播抢答语义**——所有 `interactions=answer` 的 peer 都会收到同一 waterfall，第一个 result 结算、其余收到 cancel，`next()` 交给下一个 listener。多设备必须定「仲裁规则」（如桌面在线则桌面优先 / 通知认领），否则两台手机可能同时应答。注意官方把审批作为 `$events` waterfall 帧下发、经 `$events/result` 回答，bridge 采用同一「请求-应答」语义最稳 |
| 提问 | `ctx.userQuestions` 同样注册 answerer | 同审批 |
| 事件源 | 监听 Host 事件 → 转 `event` 帧 | 过滤 UI 专用事件，减小流量 |
| 文件 | 用 `ctx.connection.fetch.register` 或独立 HTTP 路由 | 大文件走流式，别塞 WS |
| 推送 | 把「待审批/待回答/回合结束」上报 Gateway（或由 Gateway 从事件流里识别） | 内容最小化，只带 ID/摘要 |

**工程注意**
- 插件要兼容 DSH 版本差异：用 `@deepseek-ai/dsh-*` 的 peer 范围 + 运行时 capability 探测；DSH 迭代快，做好
  `mobile/v1` 的向后兼容和降级。
- 插件与 `dsh web` 同进程，**不能阻塞 Host 线程**：转发/加解密放异步队列；WS 写入要有背压。
- 只监听 loopback（或由 Gateway 出站），防止本机其他进程/局域网误连。

### 4.4 认证、配对与设备管理（无账号）

**前提：首版不做账号体系。** 电脑与手机通过**一次性配对**建立绑定；Gateway 只做「自托管单用户」的
worker / 设备管理，不需要用户注册或登录。

**绑定模型**

```
gateway（自托管，单 owner）
 ├─ admin/enroll token：所有者初始化 Gateway、注册自己的 worker（防止公网 Gateway 被陌生人注册）
 ├─ worker（电脑）── worker_credential（enrollment 换取）
 └─ device（手机）── device_credential（配对换取，短 JWT + refresh）
      └─ binding：device ↔ worker（每台电脑一条，可逐条吊销）
```

- 手机首次启动生成**设备身份密钥对**（P-256/Ed25519，私钥进 Android Keystore；App 层用
  expo-secure-store 保护）；Gateway 存公钥。
- 每台电脑的 worker 首次注册用一次性 **enrollment token**（`dsh mobile enroll` 或插件设置页生成），
  避免公网 Gateway 被他人注册 worker。
- 手机没有"账号"，只有**已配对电脑列表**；换手机/重装 = 需要重新逐台配对（或后续做恢复码/导出，C10）。

**配对流程（扫码主路径，手填兜底）**

1. 电脑端：插件执行 `dsh mobile pair`（或 Web 设置页「添加手机」）→ 生成一次性配对码：
   `dshmobile://pair?gw=<gateway-url>&w=<workerId>&c=<code>`（60s 有效、一次性、限速；QR 展示）。
2. 手机扫码（或手填 code）→ App `POST <gateway>/pair/claim`
   `{code, devicePubKey, platform, push:{provider:'xiaomi', regId}}`。
3. Gateway 校验 code 未过期/未用过 → 转发 claim 到该 worker 的在线 uplink → worker 本地比对 code 并确认
   （worker 生成 code 时已持有其哈希）→ 返回 worker 元信息（name / platform / dshVersion）。
4. Gateway 记录 `binding(device, worker)`，签发 device credential（access 5–15 分钟 + refresh 7–30 天）
   返回 App；App 存入安全存储，之后连接复用。
5. 再加手机/再加电脑：各做一次配对（每台电脑一条 binding）。分享给别人 = 把某台电脑再配对给对方手机，
   对方设备单独一条 binding，可随时在电脑端/手机端解绑。

**MVP 捷径（P0/P1，不改 DSH、不启 Gateway）**

- 直接用 `dsh web` 打印的 `?token=` URL：手机扫码/手填 → `GET /?token=...` 不跟随 303 抓 v1 cookie
  （30 天），之后直连 `/api` + `/api/remote.mux`。局限：authority 变了失效、进程重启 token 换新
  （旧 cookie 仍有效）、不可逐设备吊销——只用于协议验证和局域网自用（P1）。

**凭据 / 吊销 / 恢复**

```
device ── device_credential（access JWT 5–15min + refresh 7–30d，refresh 轮换、可吊销）
worker ── worker_credential（enrollment 换取，长期、可轮换）
binding (device, worker, role, createdAt, revokedAt)
pairing_code（一次性、限时 60s、限次、限速）
```

- 解绑：Gateway 删 binding + 拒发该 device 的 access；worker 维护 revoked deviceId 即时丢弃订阅。
- 所有 RPC 带 `deviceId`，Worker 侧按绑定关系再校验一层（Gateway 已验票）。
- **吊销必须真生效**：不要复用官方 30 天 owner cookie 当设备凭据（社区方案已踩过"解绑后仍有效到过期"）；
  access 短、refresh 可吊销、worker 侧即时拒绝。
- 官方配对不存在（本机 `0.2.1-rc.2` 全树检索不到 `/api/pair/issue`、`dsh_pair`、QR/设备注册/push token
  实现），不要依赖。**不要把设备 id/token 放 URL query**（日志泄露），WS 用一次性短票据。

**安全默认值**
- 手机端默认 role = `operator`：sessions/approval/questions + 只读 workspace；无终端/设置/插件管理
  （本版本 DSH 只有 owner principal，所以由 Host 插件自己强制白名单，见 §4.3）。
- 危险操作（删除文件、装依赖、执行任意命令）的审批：通知里显示摘要；可选「需要生物识别」。
- 电脑本地仍保留完整控制权：桌面 Web UI 可随时踢掉手机设备。

### 4.5 多设备切换（核心体验）

> 先把两层模型分清：**`手机 → 主机(Worker) → 会话`** 是「切换层」；**`主机 → 已配对手机设备`**
> 是「权限/吊销层」。切换发生在主机层（当前操控哪台电脑），吊销发生在设备层（哪台手机还能连），
> 不要混成一个平面——这是 Home Assistant / Tailscale / OpenClaw 的共同做法，也是社区方案最常混的地方。
>
> 本机协议层还有两个约束：① DSH 不提供任何 host 清单/切换，线上唯一 Host 事实只有 `home`
> （没有 hostId/name/version），所以「设备名/图标/在线状态」必须来自我们自己的 Gateway/Worker 注册表；
> ② 官方 Client runtime 只允许**一个 generation source**，多主机连接必须由 App 自己编排
> （每主机一套 cookie + mux + 缓存，或同一时刻只连一台）。
>
> 无账号的取舍：换手机/重装需要重新逐台配对；不支持"换手机自动同步绑定/会话"。缓解：P3 的恢复码/绑定导出，
> 或远期再上可选账号（C11）。

**数据模型（App 侧）**

```ts
type WorkerBinding = {
  id: string;                 // hostKey（Gateway/worker 稳定 ID）
  name: string;               // 用户可改：书房 Mac / 公司 PC
  platform: 'macos'|'windows'|'linux';
  dshVersion?: string;
  route: { kind: 'gateway'; gatewayUrl: string } | { kind: 'direct'; url: string };
  credentialRef: string;       // Keychain/Keystore 引用，不落明文
  online: boolean; lastSeenAt?: number;
  lastActiveSessionId?: string;
  unreadCount: number;
};
```

**UX（参考 Home Assistant 多服务器 / Tailscale 设备列表）**

- 主页顶部：当前设备名 + 在线点；点击弹「设备列表」底部弹层：名称、平台图标、在线/离线、
  最后活跃、未读数、`管理设备`。
- 切换 = 断开旧 worker WS → 建立新 worker WS → 恢复每设备本地缓存的会话列表与 `lastSeq`。
- 「全部设备」聚合视图（可选）：跨 worker 的最近会话/待审批；点条目自动切到对应设备。
- 设备离线时：显示最后同步内容（只读）+「重试连接」；若 Gateway 支持，可发静默推送唤醒 worker 重连。
- 新设备发现：新电脑逐台扫码/手填配对后加入列表（**无账号自动同步**）；分享场景 = 让对方手机与目标电脑配对。
- 凭据与缓存隔离：每设备独立 token/数据库分区，切换不串数据。

**Gateway 侧**
- Worker 上线 `worker-upsert {workerId, name, platform, dshVersion, caps}`，断开标记离线（presence TTL）。
- `GET /api/v1/devices/:deviceId/workers`：返回该设备**已配对**的 worker 列表（含在线状态、lastSeen）。
- 手机在配对/启动时上报推送标识（`push:{provider:'xiaomi', regId}`），Gateway 按 device→worker binding 路由推送。
- 转发时按 `workerId` 找在线 uplink；不在线返回 `503 worker_offline`，同时推送到手机（可选）。

### 4.6 推送与后台

移动端不能长期保持后台 WS。可靠方案是 **服务端推送**；**已定首版接小米推送（Mi Push）**。

```
Host 插件「需要人决策」事件（approval/question/turn_end）
  → Gateway → 小米推送服务端 API（按 regId）→ 手机通知栏
点通知 → 打开 App → 通过 Gateway 拉取 pending 交互 → 在 App 内处理
```

- **推送通道决策：小米 Mi Push**（仅覆盖小米/Redmi/POCO 等带 Mi Push 服务的设备；其他 Android 收不到）。
  推送层做成 provider 接口（`push/xiaomi`），未来可加 FCM/华为/聚合，避免绑死。
- 接入成本：App 侧需要**原生模块**（Expo config plugin + dev build/EAS；Expo Go 不含 Mi SDK），在小米
  开放平台注册包名+签名，拿 AppID/AppKey/AppSecret；Gateway 用 AppSecret 调小米服务端 API 发送。
- 设备侧流程：Mi Push SDK 注册拿 `regId` → 配对时上报 Gateway → Gateway 存到 device 记录（regId 变化要更新）；
  worker 产生事件时 Gateway 按 device→worker binding 找到 regId 推送。
- **通知只推「需要人决策」**（审批/提问，可选回合结束）；进度流水不推。消息体最小化：
  `{type:'approval', workerId, requestId, sessionTitle, toolSummary}`（不含代码/密钥）。
- **通知动作**：首版「点开进 App 审批」；「通知内直接同意/拒绝」在 Mi Push 通知消息上支持有限，
  降级为 P3（若要做，考虑 pass-through 消息 + 前台服务，另议）。**不要依赖后台直接完成 RPC**，
  失败即 fail-closed 等用户打开 App。
- 频控：小米推送有配额/频次限制；Gateway 做去重 + 冷却（同一 pending 只推一次）+ 合并；离线消息设合理 TTL。
- **人在电脑前就静默**：Worker 检测桌面 Web 客户端是否在线/活跃，在线时抑制推送（同 Claude Remote Control
  的 `CLAUDE_CLIENT_PRESENCE_FILE` 思路）。
- **其他通道预留**：推送层做成 provider 接口，首版只实现 `push/xiaomi`；预留华为/OPPO/vivo/荣耀/魅族/FCM
  的 provider 实现位（接口：`register(device, regId)` / `send(device, payload)`），后续按需接入，不必改主流程。
- Android 注意 Doze/电池优化/自启限制；国产 ROM 引导用户加白名单；不要用 WorkManager 轮询当实时方案。
- 电脑休眠时 worker 不可达：Gateway 记录离线，推送带「设备离线」提示；电脑唤醒后 worker 自动重连，
  App 刷新 pending。

### 4.7 安全与隐私

- **传输**：App↔Gateway、Worker↔Gateway 全 WSS/TLS；最低 TLS1.2；证书校验 + 可选公钥固定。
- **端到端加密（Phase 3）**：配对时交换设备/Worker 公钥（X25519），后续 `mobile/v1` 帧用
  AES-GCM 信封加密；Gateway 只转发密文（presence/推送要用的元数据保持明文）。这样「中转不存内容」
  从承诺变成可验证事实。
- **最小权限**：方法白名单 + 按方法 role；默认不暴露 terminal/settings/plugin-manager。
- **防重放/防劫持**：每条 RPC 带 deviceId + 单调 nonce；Gateway 时间窗校验；配对码一次性限时；配对限速。
- **审计**：Worker 侧记录「哪台设备在何时调用了什么方法」；桌面端可查看/踢出。
- **吊销**：解绑设备 → Gateway 拒票 + Worker 丢弃该 device 的订阅；换机/丢手机可一键全撤。
- **合规**：Google Play/国内应用商店审核时说明「远程控制用户自己的电脑、代码执行发生在用户主机上」；
  若做云端中继，隐私政策要明确不存会话内容（E2E 时更简单）。

### 4.8 部署：Cloudflare 优先

**决策：Gateway 首选部署到 Cloudflare**（用户可申请 CF，配置后提供）。本地开发不依赖 CF 账号：
`wrangler dev`（Miniflare）可在本机跑 Workers + Durable Objects + D1 + KV。

| 角色 | Cloudflare 组件 | 说明 |
|---|---|---|
| Worker 入口 | Cloudflare Workers | 暴露 `https://gw.<your-domain>/`，处理 HTTP 配对/管理接口与 WebSocket upgrade |
| 每 worker/device 的实时连接 | **Durable Objects** | 一个 DO 实例持有该 worker 的 uplink WS + 已连接设备的 WS，做帧转发与 presence；用 WebSocket Hibernation 降低计费 |
| 绑定/设备/worker 元数据 | **D1**（SQLite） | device、worker、binding、吊销、push regId |
| 配对码/短期票据 | **KV**（TTL） | 一次性配对码、WS 短票据、限流计数 |
| 推送凭据 | **Workers Secrets** | 小米 AppID/AppKey/AppSecret，绝不下发客户端 |
| 定时 | Cron Triggers | 清理过期配对码、离线 presence |

**部署需要的配置（后续你提供）**：Cloudflare 账号 + API Token（Workers/D1/KV 权限）、域名或
`*.workers.dev` 子域、Worker 路由（如 `gw.example.com`）、小米开放平台 AppID/AppKey/AppSecret。

**注意事项**
- DO 有套餐/配额限制（请求数、时长、存储）；WebSocket Hibernation API 可显著降低长连接成本。
- Worker 单次请求有 CPU/时长限制：配对/管理接口都很轻；帧转发走 WebSocket 事件，不受普通请求时长约束。
- 出站 `fetch` 到小米推送 API 需确认 Worker 可用（HTTPS 出站默认允许）。
- 地区/网络：Cloudflare 节点到国内手机的延迟可接受；若不可用，退路是 **Node Gateway + Cloudflare Tunnel**
  （cloudflared 把本机 Gateway 暴露成固定域名），代码层把存储/传输做成可替换适配器。
- 安全：Worker 只接受带 device JWT / worker credential 的连接；admin/enroll 用 Secrets；配对码一次性+限时。

---

## 5. 手机 App 设计（Expo / React Native 推荐）

### 5.1 框架选型

> 本地核实：DSH Web 前端是 React 18.2 + Vite 6 + **自研 slot/渲染器**（无路由库、无第三方 UI 库），
> 客户端插件 bundle 由 Host 编译并懒加载；组件**不能直接 import 复用**，但 WebView 可整页复用。
> 协议层（unary POST + 单 WS mux）**不依赖浏览器**，官方有 node 客户端，`./stream-protocol` 明确供
> 原生 Desktop 用；但 node 版依赖 schemastery/cordis，**不能直接跑在 Hermes（RN）里**，需自写薄客户端。

| 维度 | Expo/RN（推荐） | Flutter | SwiftUI+Kotlin |
|---|---|---|---|
| 与协议包（TS）共享类型 | ✅ 同语言 | ⚠️ 需 codegen | ⚠️ 需 codegen |
| 开发速度/双端一致 | ✅ 高 | ✅ 高 | ❌ 两套 |
| 推送/后台/安全存储生态 | ✅ 成熟（expo-notifications/secure-store） | ✅ 成熟 | ✅ 最好但最贵 |
| 上架/EAS 构建 | ✅ EAS Build/Update | ✅ | ❌ |
| 长期性能/原生能力 | ✅ 足够 | ✅ 好 | ✅ 最好 |

**推荐 Expo（SDK 55，RN 0.83 / React 19.2）**：团队若熟 React/TS，这是 ROI 最高的选择。
**本轮只做 Android**：Windows 上可直接跑 Expo dev build + Android 模拟器/真机调试；iOS 暂不排期
（将来再做时走 EAS 云构建即可，不影响现有协议/后端设计）。
Capacitor/WebView 套壳只建议做短期可行性验证 + 「边缘页面兜底」（复杂表格/终端），不要当终态。

### 5.2 页面与导航（首版）

1. **设备页（首页）**：当前设备卡片 + 设备切换器 + 在线状态 + 「添加电脑」（扫码/手填配对；无账号）
2. **会话列表**：按设备分区；搜索；新建会话（选 workspace/目录）
3. **会话详情**：流式 Markdown、代码高亮、工具调用卡片（可折叠）、待办/goal 进度、审批/提问内联卡片、
   输入框（文本/语音/附件）、停止/继续
4. **审批中心**：pending approvals/questions 列表（跨会话）
5. **设置**：已配对电脑管理（解绑）、通知、连接诊断（Gateway/直连切换）、主题、字号

导航：`expo-router`；状态：`zustand` 或 `jotai`；列表：`FlashList`；存储：`expo-secure-store`
（凭据）+ `expo-sqlite`/MMKV（会话缓存）。

### 5.3 关键技术点

- **WS 客户端**：指数退避重连（可直接照抄 DSH 官方恢复参数：抖动 50–100%、500ms→10s 上限、
  online/offline 事件重置退避）+ 心跳（30s ping）+ 前台/后台生命周期（AppState）切换时主动重连/补增量；
  网络切换（Wi-Fi↔蜂窝）用 `expo-network` 事件触发。
- **流式渲染**：事件到达 → 按 seq 幂等合并 → 局部更新消息气泡；避免整列表重渲染（FlashList + memo）。
- **Markdown/代码**：移动端建议「轻量 Markdown + 按需代码高亮」（如 `react-native-markdown-display` +
  自绘代码块），超长代码/表格可跳「全屏查看」；不建议在 WebView 里渲染主要聊天。
- **附件**：拍照/相册/文件 → 分片上传到 Gateway/Worker 的 HTTP 路由；大文件断点续传。
- **安全存储**：deviceKey、refresh token、per-worker 凭据全部 `expo-secure-store`（Android Keystore）。
  Android 的 Keystore 密钥随卸载销毁——首次启动要做「凭据自检」，失效时引导重新配对。
  （iOS 暂不涉及；将来加 iOS 时注意 Keychain 卸载后可能残留的差异。）
- **推送（小米）**：需要原生模块封装 Mi Push SDK（Expo config plugin；**Expo Go 不支持**，要用 dev build/EAS），
  注册得 `regId` 上报 Gateway；`expo-notifications` 只用于本地通知（前台提醒、通知渠道/权限）。
  通知点开 → deep link 到 pending 审批/会话。
- **配对抓 cookie 的坑**：RN 的 `fetch` 默认跟随重定向、拿不到中间 303 的 `Set-Cookie`。
  要么用原生 HTTP 模块（URLSession/OkHttp / 自写 Expo module）手动禁跟随，要么让 Host 插件提供
  「配对接口直接返回 JSON + 设备 token」（推荐后者，产品化也正好需要设备凭据）。
- **离线缓存**：每设备独立会话缓存；打开先显示缓存，再补增量。
- **诊断**：连接质量、RTT、当前 route（gateway/direct）、Gateway 版本/worker 版本，便于排障。

### 5.4 最小可用闭环（MVP 验收）

- 手机扫码/配对后看到绑定的电脑在线；
- 打开电脑上的会话列表，进入任一对话，实时收到流式输出；
- 新建会话并发一句话；
- 电脑端出现审批时手机收到推送，点击后同意/拒绝，agent 继续；
- 断网 30s 后恢复，不丢消息；
- 切换另一台已配对电脑，数据互不串。

### 5.5 视觉风格：Neumorphism（新拟物）

参考用户的风格包 `D:\dev\source\neumorphism-style-pack`（tokens/CSS/SKILL），移动端适配细则见
[mobile-ui-style.md](./mobile-ui-style.md)。要点：浅灰同色系背景 `#e0e5ec`、双重柔和阴影（左上亮/右下暗）、
大圆角（12–24）、无边框、按下从外凸变内凹、强调色 `#6d5dfc`；禁用纯白/纯黑背景、直角、粗边框、标准
`shadow-md` 等、以及任何 translate 位移。聊天/设备/审批卡都用「凸起卡片」，输入框/代码块/选中态用下沉；
对比度与性能在低端 Android 上要专门验证。

---

```
dsh-mobile/                      # 本仓库（monorepo, pnpm workspace）
├─ packages/
│  ├─ mobile-protocol/          # 纯 TS：类型、codec、版本协商、错误码（唯一协议真相源）
│  ├─ dsh-mobile-bridge/        # DSH Host 插件 + Worker uplink + 配对码/enrollment（peerDeps: @deepseek-ai/dsh-*）
│  ├─ mobile-push-xiaomi/       # Expo config plugin + Android 原生模块（Mi Push SDK 封装）
│  └─ e2e/                      # 假手机 ⇄ Gateway ⇄ Worker ⇄ 真实 dsh 冒烟
├─ apps/
│  ├─ gateway/                  # Node/TS：worker enrollment、设备配对/presence、帧转发、
│  │                            #   推送 provider（小米）、限流（PG）
│  └─ mobile/                   # Expo/RN App（独立 npm 管理，只依赖 mobile-protocol + push module）
├─ desktop/                     # （P3 可选）Tauri 2 托盘：托管 dsh、开机自启、控制台、配对
└─ docs/
   ├─ native-mobile-remote-design.md   # 本文
   ├─ feature-matrix.md         # 功能取舍表
   ├─ protocol.md               # mobile/v1 详细规范
   └─ security.md
## 6. 仓库结构与技术栈建议

```
dsh-mobile/                       # 本仓库（monorepo, pnpm workspace）
├─ packages/
│  ├─ mobile-protocol/           # 纯 TS：类型、codec、版本协商、错误码（唯一协议真相源）
│  ├─ dsh-mobile-bridge/         # DSH Host 插件 + Worker uplink + 配对码/enrollment
│  ├─ mobile-push-xiaomi/        # Expo config plugin + Android 原生模块（Mi Push SDK）
│  └─ e2e/                       # 假手机 ⇄ Gateway ⇄ Worker ⇄ 真 DSH 冒烟
├─ apps/
│  ├─ gateway/                   # Cloudflare Worker + Durable Object + D1/KV（本地 wrangler dev）
│  │                             #   配对/presence/帧转发/小米推送 provider/限流
│  └─ mobile/                    # Expo/RN App（只依赖 mobile-protocol + push module）
├─ tools/
│  └─ protocol-probe/            # P0 验证：v1 cookie + /api + /api/remote.mux
├─ desktop/                      # （可选）Tauri 2 托盘：托管 dsh、开机自启、控制台、配对
└─ docs/
   ├─ native-mobile-remote-design.md
   ├─ feature-matrix.md
   ├─ mobile-ui-style.md
   ├─ protocol.md
   └─ security.md
```

- 依赖：Node 22+、pnpm；Gateway 用 **Cloudflare Workers（wrangler）+ Durable Objects + D1/KV**；
  本地开发用 `wrangler dev`（Miniflare），不需要 CF 账号。
- 备选 Gateway 运行时：Node + Postgres（Docker / cloudflared 隧道）——存储与传输做成适配器即可切换。
- App 用 Expo SDK；日常 UI 预览可用 Expo Go；**Mi Push 必须 dev build/EAS**（原生模块）。
- DSH 插件发布：`dsh plugin --profile web add @your/dsh-mobile-bridge -w`（或本地 link 开发）。
- 开发联调：本机 `dsh web` + `tools/protocol-probe` → Host 插件直连 → `wrangler dev` Gateway → 真机 App。

---

## 7. 路线图（Android 先行，按顺序推进）

> 功能级取舍（每项价值/成本/依赖/风险 + P0–P4 建议档位）见单独的决策表：
> [feature-matrix.md](./feature-matrix.md)。下面只给阶段，不重复功能清单。

| 阶段 | 内容 | 完成标志 |
|---|---|---|
| **阶段 0 · 协议验证** | 局域网暴露 DSH；抓 v1 cookie；直连 `/api` + `/api/remote.mux`，验证 `$events` ready / `session/list` / `session/follow` | `tools/protocol-probe` 跑通并输出真实会话/事件摘要 |
| **阶段 1 · 局域网 MVP** | `mobile-protocol` + Host 插件（hello/会话列表/打开/流式/发消息/停止/新建）+ Expo App 聊天页（直连）+ device-binding 数据模型 | Android 真机/模拟器完成「配对 → 看会话 → 收流式 → 发消息 → 审批」 |
| **阶段 2 · 1.0（外网/多设备/推送）** | Cloudflare Gateway（worker enrollment、配对、presence、帧转发）、设备凭据与吊销、多设备切换、**小米推送** + 审批/提问推送 | 4G 可用；两台电脑切换；审批推送闭环；丢手机可吊销 |
| **阶段 3 · 打磨** | 附件、断线恢复、搜索/fork、模型切换、通知动作、E2E 加密、电脑端托盘/自启、上架 | 可发布内测 APK / 上架 |
| **阶段 4 · 远期** | 云端账号体系、多账号、共享设备、iOS、计费 | 按需 |

**执行方式：按上面顺序逐步推进（每步可独立验证）。已定：Android 先行、方案 C、小米推送、无账号、多电脑切换、Cloudflare 部署。**

---

## 8. 风险与决策清单

| 风险 | 影响 | 缓解 |
|---|---|---|
| DSH 上游协议/内部 API 变化快 | 插件适配反复 | 只依赖稳定缝（sessions/approval/questions）；`mobile/v1` 隔离；版本探测+降级；锁定 DSH 版本区间 |
| **官方认证无设备级吊销、无 logout** | 丢手机/分享后无法即时踢人 | 自建设备凭据（短 JWT+refresh）+ Worker 侧即时拒绝；不复用官方 30 天 cookie 作为设备凭据 |
| **本版本只有 owner principal** | 手机连接 = 全权 owner，能调 terminal/settings/credentials/pluginManager | Host 插件自己维护设备→白名单映射并在插件侧强制；不要直接把 `/api` 暴露给手机。若需要 DSH 层强制受限，需上游新增 principal kind + policy（或 fork） |
| **推送必须有公网发送方** | 无 Gateway 就没有可靠通知 | P1 先无推送（App 内提醒/前台刷新）；P2 上 Gateway + 小米推送 |
| `dsh-pocket`(GPL-2.0) / 掌鲸(无 LICENSE) 代码许可 | 法务/合规 | 只参考架构，不复制代码；或联系作者授权；自己实现 |
| Android 后台限制（Doze/国产 ROM 自启/省电） | 推送/实时性受影 | 服务端推送 + 前台 resume；引导加白名单；不承诺后台实时流 |
| **小米推送只覆盖小米系设备** | 非小米/Redmi/POCO 手机收不到通知 | 推送层做成 provider 接口；目标用户以小米系为主则接受；后续可加 FCM/华为等通道 |
| **Mi Push 需原生模块 + 开发者账号** | Expo Go 不可用、接入繁琐 | 用 dev build/EAS；提前注册包名+签名、申请 AppID/AppKey/AppSecret；封装成独立 Expo module |
| **无账号：换机需重新配对** | 换手机/重装要逐台扫码，无跨设备绑定同步 | 接受（首版单人）；P3 恢复码/绑定导出；远期可加账号 |
| **自托管/公网 Gateway** | 陌生人注册 worker/爆破配对码 | worker 用一次性 enrollment token；配对码一次性+限时+限速；管理接口只对 admin token |
| **Cloudflare 套餐/配额/地区** | DO 计费、D1 写限额、国内访问质量 | 本地 `wrangler dev` 开发；部署后监控配额；退路 Node Gateway + Cloudflare Tunnel（适配器可切换） |
| Android 商店对「远程控制/执行代码」类应用审查 | 上架风险 | 明确定位「远程操作自己的电脑」；隐私政策；避免误导性描述 |
| 中转服务成本/滥用 | 费用与安全 | 自托管起步；限流/配额；E2E 减少内容风险 |
| 认证设计缺陷 | 数据泄露（DSH 能执行代码！） | 设备级凭据 + 最小权限 + 审批二次确认 + 吊销；默认关闭终端类方法 |
| 多设备数据串扰 | 隐私/正确性 | per-worker 凭据与缓存分区；切换时清状态 |
| 用户 UI 期望过高（完整 DSH） | 范围膨胀 | 首版明确「聊天+审批+会话管理」，桌面功能逐步补 |

**关键决策状态：**
- ✅ 已定：架构走**方案 C**（窄协议 Host 插件 + Gateway）；**Android 先行、iOS 暂不做**；
  **推送以小米 Mi Push 为主、预留其它厂商 provider**；**无账号**（扫码/手填一次性配对）；
  **多设备 = 多台电脑**；**Gateway 部署到 Cloudflare（Workers/DO/D1/KV）**；**按顺序逐步推进、不做人日评估**。
- ⏳ 待你提供/确认：
  1. **功能取舍**：按 feature-matrix 的 ID 勾选（P1/P2/P3 范围）。
  2. **Cloudflare 配置**：账号 + API Token（Workers/D1/KV）+ 域名/`workers.dev` 子域；或先用 `wrangler dev` 本地跑。
  3. **小米开放平台配置**：包名/签名、AppID/AppKey/AppSecret。
  4. **视觉风格**：已按 neumorphism 风格包适配（见 [mobile-ui-style.md](./mobile-ui-style.md)），可先看效果再调。

---

## 9. 参考资料

- 功能取舍决策表：[feature-matrix.md](./feature-matrix.md)（P0–P4 档位、每项成本/依赖/风险）
- 视觉风格适配：[mobile-ui-style.md](./mobile-ui-style.md)（Neumorphism / 新拟物，源自
  `D:\dev\source\neumorphism-style-pack`）
- Cloudflare 部署参考：Workers <https://developers.cloudflare.com/workers/>、
  Durable Objects <https://developers.cloudflare.com/durable-objects/>、
  D1 <https://developers.cloudflare.com/d1/>、KV <https://developers.cloudflare.com/kv/>
- 本机 DSH 包（证据来源）：
  `@deepseek-ai/dsh-client-connection`、`dsh-api-gateway`、`dsh-api-remote-access`、
  `dsh-api-session-controller`、`dsh-user-approval`、`dsh-user-questions`、
  `dsh-web-app`、`dsh-host-webserver`、`dsh-typert-protocol`、`dsh-sdk-protocol`、`dsh-acp-app`
  （安装路径：`C:\Users\nomit\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh\node_modules\@deepseek-ai\`）。
- DeepSeek Harness: <https://github.com/deepseek-ai/deepseek-harness>
  - 在反向代理后发布 Web UI: <https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/public-deployments.zh.md>
  - Web UI 使用指南: <https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/index.zh.md>
  - 安全说明: <https://github.com/deepseek-ai/deepseek-harness/blob/master/SAFETY.zh.md>
  - ACP 说明: <https://github.com/deepseek-ai/DeepSeek-Harness/blob/master/packages/acp/acp/README.zh.md>
- 小米推送开放平台（Mi Push 控制台/文档；需注册应用包名+签名）: <https://dev.mi.com/platform/push>
- dsh-pocket（浏览器方案）: <https://github.com/shaobeichen/dsh-pocket>
- 掌鲸 DSH Pocket（原生三件套，无 LICENSE）: <https://github.com/monster-echo/deepseek-harness-pocket>
  - 架构文档: <https://github.com/monster-echo/deepseek-harness-pocket/blob/main/docs/ARCHITECTURE.md>
- dsh-pocket-oauth（单端口 + OAuth + 自建隧道）: <https://github.com/ds-hu/dsh-pocket-oauth>
- dsh-pocket 中文插件页: <https://dshbase.com/zh/plugins/dsh-pocket/>
- dsh-remote-ui-gateway（网关/代理细节）: <https://github.com/thinkmoon/dsh-remote-ui-gateway>
- dsh-remote-web-ui（设备配对/设备列表/固定域名中继）: <https://github.com/zhu1090093659/dsh-web-ui>
- dsh-remote-link（配对挑战/恢复码/离线推送/保活）: <https://github.com/BotonJ/dsh-remote-link>

同类产品架构参考：

- Claude Code Remote Control（outbound HTTPS + 云端路由 + 审批推送 + Trusted Devices）:
  <https://code.claude.com/docs/en/remote-control>
- OpenAI Codex 手机端（secure relay + SSH config host 发现）:
  <https://openai.com/index/work-with-codex-from-anywhere/>（抓取受限，可看转述
  <https://sdtimes.com/ai/openai-announces-codex-for-mobile-devices/>）
- GitHub Copilot 移动端 Live Notifications:
  <https://github.blog/changelog/2026-02-26-github-mobile-track-coding-agent-progress-in-real-time-with-live-notifications/>
- Home Assistant Companion 多服务器（多凭据 + 手势切换）:
  <https://www.home-assistant.io/blog/2021/12/18/ios-multi-server/>
- OpenClaw（设备身份、connect.challenge nonce 签名、device token、配对审批）:
  <https://docs.openclaw.kr/concepts/architecture>
- Tailscale（设备列表/共享/ACL 的 UX 参照）:
  <https://tailscale.com/docs/features/sharing>

> 注：DSH 处于快速迭代期（本机为 `0.2.1-rc.2`），接入前请以你实际使用的版本重新核对包名与内部服务签名。
