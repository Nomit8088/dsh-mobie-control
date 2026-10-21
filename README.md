# dsh-mobile

用**原生 Android App** 远程控制跑在自己电脑上的 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness)，
支持多台电脑之间切换、审批推送；不是浏览器方案（区别于 `dsh-pocket`）。

> 本仓库以本机 DSH `0.2.1-rc.2` 的源码核实结论为事实基准，详见
> [docs/implementation-facts.md](docs/implementation-facts.md)。DSH 迭代快，升级后需按该文档的方式复核。

## 架构（方案 C）

```
P1/P2 · 局域网（P1 先用假手机 Node 客户端验证协议与可靠性）
┌─────────────┐   WSS/HTTPS（TLS + 设备证书）   ┌──────────────────────────────┐
│  Android    │ ⇄ ─────────────────────────── ⇄ │ Host 插件 dsh-mobile-bridge  │
│  App        │      bridge LAN 监听器            │  ├ ctx.sessionController     │
└─────────────┘                                  │  ├ $events owner 客户端      │
                                                 │  └ LAN 设备鉴权/配对         │
                                                 └──────────────┬───────────────┘
                                                                │ 同进程
                                                           DSH 进程

P3 · 外网
Android App ⇄(WSS)⇄ 自托管 Gateway（Node.js + SQLite，纯公网 IP，自签 + pin）⇄(outbound WSS)⇄ bridge uplink ⇄ DSH Host 插件
```

- **手机 App**：Expo / React Native（Android 先行），Neumorphism 视觉风格。
- **Host 插件（bridge）**：DSH Web profile 插件；`mobile/v1` 窄协议白名单。
  - 会话业务入口是 **`ctx.sessionController`**（`prompt` / `cancel` / `page` / `follow` / `list` / `search` …）；
    **`ctx.sessions` 只是内存 live SessionStore，不是业务入口**，不能承担会话列表/发消息/历史分页。
  - 审批/提问**不另注册 answerer**，而是在插件内起 loopback 官方 owner 事件客户端，复用官方 `$events`
    waterfall + `$events/result` 的 first-result-wins / cancel 仲裁（✅ P1 已在真实 DSH 上验证，见 [P1 报告](docs/p1-bridge-report.md)）。
- **认证（无账号，设备证书而非官方 cookie）**：
  - P1：**LAN 一次性配对**（TLS + 扫码/手填固定自签证书指纹；设备 Ed25519 密钥 + 主机签名的绑定证书，
    挑战-响应认证，可吊销），**不把官方 owner cookie 给手机**；
  - P3：**自托管 Gateway 的 session token + 设备签名续期 + 设备吊销闭环**（授权版本、关闭存量 WS、重连先同步）；
    首次扫码绑定后按在线状态选电脑，**不需要重新扫码**。
- **Gateway**：Node.js 单进程 + SQLite（设计见 [docs/p3-selfhost-gateway.md](docs/p3-selfhost-gateway.md)）；
  权威安全状态（接入码核销、授权版本、吊销）只在单库事务内提交。
- **推送**：阶段 3 接小米 Mi Push，推送层做成 provider 接口预留其它厂商。
- **多设备**：P2 做设备列表/切换基础与两台电脑的 LAN 数据隔离；阶段 3 做 Gateway 多电脑切换与吊销。

## 文档

- 架构与方案：[docs/native-mobile-remote-design.md](docs/native-mobile-remote-design.md)
- **P3 公网接入（自托管 Gateway、纯 IP、自签 pin）**：[docs/p3-selfhost-gateway.md](docs/p3-selfhost-gateway.md)
- **实现事实基准**：[docs/implementation-facts.md](docs/implementation-facts.md)（DSH 0.2.1-rc.2 源码核实 + 修订决策）
- 协议规范（`mobile/v1`）：[docs/protocol.md](docs/protocol.md)
- 安全模型（凭据/配对/吊销/存储分工）：[docs/security.md](docs/security.md)
- 功能取舍表：[docs/feature-matrix.md](docs/feature-matrix.md)
- 视觉规范（Neumorphism）：[docs/mobile-ui-style.md](docs/mobile-ui-style.md)
- 阶段 0 协议事实验证报告：[docs/p0-probe-report.md](docs/p0-probe-report.md)
- **P1 验收报告**：[docs/p1-bridge-report.md](docs/p1-bridge-report.md)
- **变更记录（追加式）**：[docs/changelog.md](docs/changelog.md)
- **会话交接索引**：[docs/handoff/README.md](docs/handoff/README.md)

## 当前进度

阶段顺序：P0 协议事实验证（已完成、范围有限）→ P1 Host 适配原型 + LAN 设备鉴权 + 可靠性闭环 →
P2 Android App LAN MVP → P3 自托管 Gateway + 多电脑切换 + 小米推送 → P4 增强 / E2EE / 托盘 / 上架。

- [x] 方案设计、实现事实核实、功能取舍表、视觉规范、仓库骨架
- [x] **阶段 0：协议事实验证（部分范围）** —— `tools/protocol-probe` 在 Node 24 + 本机 DSH `0.2.1-rc.2` 跑通
  （v1 cookie → `/api/session/list` 44 条会话 → `/api/remote.mux` `$events` ready →
  `session/follow` 空闲会话 snapshot cursor=2086/records=735 → `session/control` baseline）。
  只覆盖 Node 客户端与空闲会话，**未验证** Android/Hermes、运行中 token 流、prompt/cancel、审批回答、
  断线恢复、多端仲裁、Host 插件与 Gateway——见 [p0 报告](docs/p0-probe-report.md)。
- [x] **阶段 1：Host 适配原型（bridge）+ LAN 设备鉴权 + 可靠性闭环（2026-10-18 原型通过）**
  - `packages/mobile-protocol`（帧/错误码/签名上下文/证书/QR/方法类型）+ `packages/dsh-mobile-bridge`（Host 插件）：
    LAN TLS（SPKI 指纹固定）、Ed25519 配对与绑定证书、challenge/hello、`ctx.sessionController` 适配、
    原始持久事件 + assistant 帧转发、内部 loopback 官方 owner 客户端转发审批/open 提问、LAN 吊销、loopback 管理 API；
  - prompt `requestId` 在途合并 + 60s 已接受幂等表；审批 durable 证据（`approval/asked`+`approval/decided`）结算；
  - **`tools/bridge-probe`（假手机 Node 客户端）在真实 DSH 上 R1–R5 + R6（LAN）全部通过**；详见
    [P1 验收报告](docs/p1-bridge-report.md) 与 [变更记录](docs/changelog.md)。
  - 第二轮独立验收修复：提问 durable 结算/continued 迁移、并发配对原子性、逐请求吊销/pending 撤销全部补齐；
    probe 11 场景 + 19 个单测（`pnpm test:unit`）作为回归基线。
- [x] **阶段 2：Android App LAN MVP（2026-10-18 模拟器验收；真机 ⏳）**
  - `apps/mobile`（Expo SDK 58 / RN 0.88 / Hermes v1 / New Architecture）：扫码（expo-camera）+ 手填配对、
    电脑列表/切换（host 分区）、会话列表/新建、聊天流式/工具卡、发送（queue/steer）/停止、历史分页、
    审批/提问卡、断线重连 + §6.6 恢复、吊销清凭据、深色/字号/简化阴影/无障碍基础；
  - 纯 TS 协议客户端（`src/protocol`）+ S29 聊天 reducer（`src/chat`）+ 原生模块（`modules/dsh-mobile-native`：
    pinned TLS/WSS、Android Keystore AES-GCM 包装的设备 Ed25519 签名，私钥不出原生）；
  - 真实 DSH + 真实 bridge + App 协议客户端 e2e **10/10 PASS**（R1/R2/R3/R4/R5/R6/R7/S29）；
    mobile 单测 **155/155**、`tsc` 0 error；真实会话夹具 4 个对拍 10/10 ok；
  - **Android 模拟器**（API 36）实测：pinned TLS 配对/握手/Ed25519、会话/流式/发送、断线重连、吊销、
    双 host 切换、pin 负向拒绝；**真机（Doze/Wi-Fi/相机/卸载清除）与 release 构建 ⏳**；
  - 详见 [P2 验收报告](docs/p2-report.md)、[P2 spike 证据](docs/p2-spikes.md) 与 [变更记录](docs/changelog.md)。
- [x] **阶段 2 增补：插件打包化 + 两个配置/管理页面（2026-10-20）**
  - `@dsh-mobile/bridge` 现在是**可安装的 DSH bundle**：`engines.dsh` + `dsh.bundle.patch` + `cordis.patch.yml`
    + `lib/`（`tsc` 产物）。`dsh plugin --profile web add <包>` 会**自动**加入 `dsh.profile.bundles` 并生效，
    版本不兼容则在安装阶段就被拒绝；`packages/mobile-protocol` 同步加了构建产物与包名依赖
    （Node 24 不允许剥离 `node_modules` 下的 `.ts`，这是硬前提）；
  - **DSH Web 配置页**：侧边栏「插件」→ 点开 `@dsh-mobile/bridge` → 直接编辑端口/显示名/历史条数/
    默认 Workspace 等（写入当前 profile，重启 DSH 生效）。浏览器半边是 `client/index.js`（手写
    `__ModuleLoader__.load` 格式，无打包器依赖）；Host 侧用 schemastery `Config` + `.volatile()` 暴露可编辑字段；
  - **设备管理页**：loopback `http://127.0.0.1:<adminPort>/admin/bindings?format=html&token=…`
    —— 设备列表、解绑 binding、整机吊销 + 二次确认（勾选 + 输入设备名）；JSON 接口保持兼容；
  - **admin token**：`/admin/*` 全部要求 `Bearer` 或 `?token=`（`timingSafeEqual`，loopback 检查在前），
    token 存 `<dataDir>/admin.token`；probe/e2e/页面均已适配；破坏性操作另有服务端 `confirm` 兜底；
  - 事实基准（5 个「静默失败」的坑）见 [implementation-facts.md §M](docs/implementation-facts.md)。
- [x] **阶段 2 增补：GUI 内扫码入口 + 启动可见提示（2026-10-22）**
  - 修掉一个真实可用性缺陷：**启用插件后没有任何进入扫码的入口**。配对/设备页原先只挂在 loopback
    admin 端口上，靠一个要手抄的 `admin.token` 进；配置页里那行地址是**纯文本**且 token 位置是假占位符，
    而 DSH 的 `ctx.logger.info` 在默认 `dsh web` 里**没有任何可见出口**（cordis 只缓冲、
    app-boot 只把 warn/error 收进启动报告），于是那行"启动日志打印一次"的提示从来没显示过；
  - **新增 `/mobile-bridge/*` 路由**（`src/web-pages.ts`）：配对页与设备页注册到 **DSH Web 自己的 origin**，
    鉴权走 DSH 浏览器会话 cookie（`connection.isAuthenticated` / `authorizeIndex`），页面里**不渲染任何凭据**；
    `/mobile-bridge` → 302 到 `/mobile-bridge/pair`；`?format=json` 与 `/admin/*` 同形；
  - **配置页顶部新增「➜ 打开扫码配对页」真实链接**（同源相对路径，可穿透代理前缀），
    loopback 地址降级为文字兜底并补上 token 文件位置；
  - **启动时用 `console.log` 打印两个入口**（与 `dsh web:` 同一可见通道）：admin 地址 + GUI 扫码页地址；
  - 顺带修两个会让入口整体消失的故障：`adminPort` 被占用时 `start()` 不再整体失败（GUI 入口因此幸存），
    以及把 cordis service 的 `register`/`authorizeIndex` 换成包装对象调用会因 `this` 丢失而静默失败；
  - 验证：mobile-protocol/bridge 单测 **186/186**、`tsc` 0 error；既有 admin API 检查 **35/35**；
    隔离 `DSH_HOME` 里真实 `dsh plugin add` + 真实 `dsh web`：启动输出两行入口、`/mobile-bridge/pair`
    返回 200 且真实生成二维码（headless Edge 实测 220×220 canvas + 一次性码）、
    `/mobile-bridge/bindings` 200、GUI 内同源 fetch 200、无凭据泄漏、无 cookie 时 401；
    细节见 [changelog](docs/changelog.md) 与 [protocol §14.2.1](docs/protocol.md)。
- [x] **阶段 2 增补：附件发送（拍照 / 相册 / 文件）（2026-10-21）**
  - 输入区左侧 `+` 改为 DeepSeek 手机版式附件面板：展开/收起、三张卡片、选中预览/移除/进度；
    会话页「发送模式（Steer）」改为长按发送；
  - `mobile/v1` 新增 `attachment/begin|chunk|commit|abort`（分片，不把大 base64 塞进 `session/send`），
    bridge 图片转 DSH image base64、文件经 Host `fileUploads.uploadStream` 换 receipt；协议与事实见
    [protocol.md §5.10](docs/protocol.md) 与 [implementation-facts.md §N](docs/implementation-facts.md)；
  - 手机端 `expo-image-picker`（拍照/相册）+ `expo-document-picker`（文件，真实显示名）+
    `expo-file-system`（读字节）+ `expo-image-manipulator`（JPEG 2048 压缩）；
    `sendChatMessage(..., attachments?)` 先上传再发送，失败保留已提交 id 可重试；
  - 真实进程 e2e：`tools/mobile-e2e` 的 `attachments` 场景 PASS（245 KiB 文件 3 分片、续传/幂等/作用域、
    durable `user/message` 文件引用、图片 prompt 准入）；protocol 5/5、bridge 133/133、mobile 315/315（当前全量）；
    gateway 5/5；Android debug/release 构建均通过（release 88 MB 级，内嵌 JS）；真机相机/相册/SAF 权限与 S16 字节预览仍 ⏳。
- [ ] **阶段 3：自托管 Gateway + 多电脑切换 + 小米推送** —— 外网中转、host 接入码/配对/presence、
  device session token+吊销闭环、多电脑切换、Mi Push 审批提醒、网关重启/重连（R6 Gateway/R8-gw）
- [ ] **阶段 4：增强** —— 搜索/fork、模型切换、通知动作、E2EE、电脑托盘/自启、上架
  （附件 S14/S15 已于 2026-10-21 提前落地；S16 字节预览/下载仍属 P4）

## 快速验证（阶段 0）

需要本机安装 DSH（`npm i -g @deepseek-ai/dsh`）与 Node.js 24。

```powershell
pnpm install
# 另开一个 dsh web（不要占用正在用的 3080），并拿到带 token 的 URL：
dsh --profile web --port 3999 --no-open
# 终端会打印: dsh web: http://127.0.0.1:3999/?token=...
node tools/protocol-probe/probe.mjs "http://127.0.0.1:3999/?token=..."
```

> 探针**只验证 Node 客户端的协议事实**：v1 cookie 交换 → `POST /api/session/list` →
> `/api/remote.mux` 的 `$events` ready → `session/follow` 快照 → `session/control` baseline。
> 它不是 App 产物、不是产品接入方式，也不证明 Android 端或桥接方案可行；
> 正式接入走 bridge `mobile/v1` + LAN 设备证书（P1）/ Gateway（P3）。

### 快速验证（阶段 1 · P1 原型）

```powershell
pnpm install
# bridge-probe 自行启动临时 dsh（3999）+ bridge 插件（3780）+ loopback 管理口（3781）
# 跑完会自动 kill 并确认端口释放：
pnpm probe:bridge
pnpm test:unit          # 26 个单元/契约用例（无需 DSH）
pnpm stress:pairing     # 配对并发压测（100×2/100×8 + 双设备 100 轮）
```

> `bridge-probe` 是**假手机 Node 客户端**：Ed25519 配对、固定 SPKI 的 WSS、mobile/v1 帧、真实会话/审批/重启/吊销。
> 输出矩阵为 R1–R6（LAN 部分），证据在 `.tmp/bridge-probe/`；报告见 [docs/p1-bridge-report.md](docs/p1-bridge-report.md)。

### 快速验证（阶段 2 · Android App LAN MVP）

```powershell
# App 单测（协议客户端 / S29 reducer / store；无 DSH 依赖）
pnpm --filter @dsh-mobile/mobile exec tsc --noEmit
node --test apps/mobile/test/*.test.mjs        # 155/155

# host 侧 e2e：真实 dsh+bridge + App 协议客户端（Node 传输；自动清理端口）
node tools/mobile-e2e/run.mjs --port 3998 --bridge-port 3788 --admin-port 3789 `
  --port2 3997 --bridge-port2 3787 --admin-port2 3786 --llm-timeout 420000

# Android 构建 + 模拟器验收（需要 Android SDK/JDK17/AVD；见 tools/android-env/README.md）
pwsh -File tools/android-env/setup-android-sdk.ps1
pwsh -File tools/android-env/build-android.ps1
pwsh -File tools/android-env/start-emulator.ps1
pwsh -File tools/android-env/run-emulator-acceptance.ps1 -Mode basic -Apk <debug apk>
```

> P2 的 Android 证据来自**模拟器**（headless AVD + 真实 bridge + 真实 APK）；真机项见
> [P2 报告](docs/p2-report.md) §6。模拟器通过 `adb reverse` 把 bridge loopback 端口映射进 guest，
> **不是**真实 Wi-Fi LAN 拓扑。

## 目录

```
packages/   mobile-protocol（+ lib/ 构建产物）/ dsh-mobile-bridge（Host 插件 + client/ 浏览器半边）/
            mobile-push-xiaomi（P3）/ e2e（P2 起）
apps/       gateway（Node.js + SQLite 自托管 Gateway，P3）/ mobile（Expo App）
tools/      protocol-probe（P0 验证）/ bridge-probe（P1 假手机测试客户端 + admin API 检查）/
            mobile-e2e（P2 真实 dsh+bridge+AppClient 场景）/ reducer-fixtures（S29 夹具）/
            mobile-spikes（TLS/Ed25519/存储 spike）/ android-env（SDK/JDK/AVD/构建/模拟器验收）
docs/       方案 / 事实 / 协议 / 安全 / 功能 / 视觉 / P0-P2 报告 / spike / handoff
```

### 安装与配置（供参考）

```powershell
# 装进某个 profile：自动进 dsh.profile.bundles，重启后生效
dsh plugin --profile web add @dsh-mobile/bridge     # 发布后
dsh plugin --profile web add <本仓库>/packages/dsh-mobile-bridge   # 本地链接

# 装完重启 DSH，然后任选一种入口扫码：
#   1) DSH Web 里：侧边栏「插件」→ @dsh-mobile/bridge → 顶部「➜ 打开扫码配对页」
#   2) 直接开：http://127.0.0.1:<dsh 端口>/mobile-bridge/pair
#      （走 DSH 浏览器会话鉴权，不需要额外 token；浏览器没登录过时会被弹回首页登录）
#   3) 无 GUI 的 headless profile：用启动日志里的 loopback 地址
#      [mobile-bridge] mobile-bridge admin (loopback only): http://127.0.0.1:3781/admin/bindings?format=html&token=…
```

> 说明：DSH 正在快速迭代（本机验证版本 `0.2.1-rc.2`）。插件只依赖稳定缝，协议走 `mobile/v1` 隔离；
> 与官方 Web 协议的精确对应关系见 [protocol.md](docs/protocol.md)。
