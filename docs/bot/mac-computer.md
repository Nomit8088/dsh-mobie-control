# Mac mini Admin 专属 Bot 电脑控制（Computer Use + 远程观看与接管）架构设计

状态：M1–M4 基线于 2026-12-07 完成部署与真机验收。下文的专属 Chrome 与原生窗口保护属于后续升级，部署与真机验收单独记录。适用于获准的唯一管理员及其启用电脑控制的 Bot。

## 专属 Chrome

[受限列表导航](../../packages/mac-computer-daemon/src/browser-review.ts)仅识别 `https://gitlab.com/<命名空间>/<项目>/-/issues`。从现场按钮、按钮式链接或原生选择框推导确定目标，一次仅变更相邻页码、状态、排序或查询范围中的一项。审批凭证有效期五分钟，绑定原页面、标签、修订、元素与动作。新节点收到有效凭证后，人工批准和自动批准都走受限导航。执行前复核目标，只对核准地址发起主文档 GET，拒绝重定向和意外响应。不会点击原控件或提交表单，页面仍可运行正常渲染脚本。旧节点不回传凭证时仍走原人工操作路径。参见[浏览器审批与任务信任](../shared/protocol.md#浏览器审批与任务信任)。

交互网页优先走 [Bot 浏览器工具](../../packages/bot-runtime/src/capabilities/mac-browser.ts)和 [Mac 浏览器管理器](../../packages/mac-computer-daemon/src/browser-manager.ts)。普通公开资料仍可用节点的只读浏览器。后台实例采用本机正式版 Google Chrome、Playwright 持久化上下文和独立页面流，不打开可见窗口，不连接已有 Chrome，也不向外暴露调试端口。手机在「电脑屏幕」内切换页面和副屏，具体见[操作说明](../app/usage.md#mac-mini-电脑控制与实时屏幕仅-admin)。

- **部署**。在 Mac 安装 `/Applications/Google Chrome.app`。从仓库根目录运行 `pnpm install --frozen-lockfile`、`pnpm --filter @dsh-mobile/protocol build`、`pnpm --filter @dsh-mobile/bot-runtime build` 和 `pnpm --filter @dsh-mobile/mac-computer-daemon build`。更新运行环境的 `playwright-core` 与 `@dsh-mobile/protocol` 依赖及 `lib`，同步用原有稳定签名构建并更新 Helper，核对 TCC 和实际加载版本。单独替换 TypeScript 文件不会改变运行中的服务。能力协商见[协议参考](../shared/protocol.md#mac-专属浏览器扩展)。
- **存储**。`<dataDir>/browsers/<账号和 Bot 的组合哈希>/` 内分别保存 `profile`、`uploads`、`downloads` 和设置。复用的是同一 Bot 的站点数据。不同话题各自管理标签，手机可查看本 Bot 全部标签。闲置关闭或重启会结束当前页面，重新访问时站点可能要求再次登录。清除浏览器数据只处理该实例的配置目录。
- **动作与审批**。页面快照给出元素引用，可执行导航、填写、滚动、切换标签、截图和文件传输。普通导航和可识别的低风险交互直接执行。可能提交的点击、坐标点击、敏感输入、上传等需单次确认。审批与页面、操作参数及目标绑定，页面变化或超时后重新获取快照。控件语义只能辅助判断，登录账号应仅有任务所需权限。无法自动处理的登录或系统交互须由用户接管，不回退到个人 Chrome。
- **网络与文件**。仅支持公共域名 HTTP(S) 默认端口。每个实例使用独立的认证回环代理，禁止私网、回环及本地文件访问。下载工具接收直接文件 URL，限制扩展名、响应类型及大小（默认自动下载，单件上限 32 MiB，每 Bot 总计 512 MiB、最多 1000 件），不覆盖同名文件。仅从该 Bot 上传区选取允许类型的普通文件。站点脚本生成的 Blob、需要 POST 的导出及重定向链接不一定可下载。
- **原生应用**。Helper 仅尝试新建[已适配的系统应用](../../packages/mac-computer-daemon/swift/NativePolicy.swift)。进程、单个窗口及区域需经核验，已有未登记实例、无法确认归属的窗口和直接打开 URL 均拒绝。原生输入只投递至登记的副屏目标进程。登记仅在当前 Helper 进程有效，所有获准 Bot 仍共用同一原生副屏。启动弹窗、多个文档和不接受后台事件的应用可能无法使用。
- **上线验收**。先用测试账号在主屏持续输入并保留个人标签，同时让 Bot 打开网页、填写和滚动，检查焦点、剪贴板、光标、标签及窗口位置。再从手机切源、接管登录、交还、重启验证登录状态，检查其他话题的标签隔离。最后核实取消、锁屏、撤权和急停。测试不能使用个人浏览器配置目录。

- **日期**：2026-12-07
- **适用范围**：新增宿主机原生包 `packages/mac-computer-daemon`（含极薄 Swift `CetusComputerHelper.app`），以及 `packages/mobile-protocol`、`packages/bot-runtime`、`packages/gateway`、`apps/mobile`（含 Android 原生 Tailnet 流桥接）的最小增量；`packages/dsh-mobile-bridge`、`deploy/Caddyfile` 与 `tx_server` 公网反代**保持零改动**。
- **目标宿主机基线**：Apple M4 Mac mini，macOS `26.6.2`（Darwin `25.6.0`，`arm64`，24 GB RAM），`bot-runtime` 运行在 Colima Linux `vz` 容器内（见[本机 macOS 工具链](../shared/local-toolchain.md)）。
- **关联文档**：[独立 Bot 架构设计](architecture.md) · [系统架构](../shared/architecture.md) · [安全与权限模型](../shared/security.md) · [公网平台与 mobile/v3](../shared/platform.md) · [兼容与依赖](../shared/compatibility.md) · [本机 macOS 工具链](../shared/local-toolchain.md)

---

## 0. 设计摘要（TL;DR）

1. **宿主机与多租户容器严格解耦**：现有 `packages/bot-runtime` 继续留在锁定权限的 Colima Linux 容器内（UID `10001`、`read_only: true`、`cap_drop: [ALL]`，永久禁本地 Shell），**零破坏**其他普通用户的多租户隔离边界；宿主机操控由独立运行在 macOS 宿主上的原生进程 `packages/mac-computer-daemon` + 极薄稳定签名 `CetusComputerHelper.app` 承担。
2. **双通道拓扑（不经公网传画面、不改 `tx_server` Caddy）**：
   - **控制信令（容器 ↔ 宿主机）**：经 M0 实测，Colima `vz` 容器主动连宿主机不通，而宿主机访问容器回环端口瞬通；因此 `bot-runtime` 新增**仅限宿主机回环的内部端口**（如 `127.0.0.1:8789`，不经 `tailscale serve` 暴露），由宿主机 `mac-computer-daemon` 带 256-bit 共享密钥**主动建立反向 WebSocket**；
   - **实时画面与人工接管（手机 ↔ 宿主机）**：不经 `tx_server` 公网中转。App 通过 `/bot/v1` 向 `bot-runtime` 换取 30 秒一次性流票据后，经内嵌 Tailscale（`cetus-tailnet-go`）**P2P 直连**宿主机绑定在 Tailscale 网卡（如 `100.102.47.126:<streamPort>`）的 TLS + SPKI Pin 端点，复用 [DevPreviewLocalProxy.kt](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/DevPreviewLocalProxy.kt) 模式将原始二进制帧零损耗透传至 Android WebView Canvas。
3. **三层 Admin 独占硬锁**：Gateway 仅允许 `role === "admin"` 的账号开启 `computer` 权限；`bot-runtime` 本地配置额外硬绑定唯一 `ownerAccountId`；宿主机 daemon 独立校验密钥、敏感应用黑名单与退权信号。非 admin 账号在 UI、协议、工具集与网络层均 100% 不可见、不可达。
4. **分层防冲突**。原生副屏与主屏共享登录会话，窗口归属核验和按进程投递降低冲突。专属 Chrome 独立运行，画面直接从页面获取。
5. **不锁屏常驻假设与视觉闭环防爆**：按已拍板的 **Layer 2 模式 A**，无屏 Mac mini 保持防休眠不锁屏（外围由 FileVault + Tailscale ACL + SPKI Pin + Gateway Ed25519 + Admin 硬锁守门；一旦锁屏，Layer 1 感知与审批制命令继续可用，Layer 2 GUI 明确返回 `computer/screen-locked`）。`MastraEngine` 采用与 [attachment-content.ts](../../packages/bot-runtime/src/engine/attachment-content.ts) 同构的 `inputProcessors` 机制，仅将最近 2–3 帧截图注入实时模型请求并按像素公式修正 `prepareStep` Token 预算，避免 `mastra.sqlite` 膨胀与配额误杀。

---

## 1. 产品目标与关键架构决策（ADR-C1 至 ADR-C7）

| 编号 | 决策主题 | 最终拍板结论 |
| --- | --- | --- |
| **ADR-C1** | 执行形态与容器解耦 | 保留 `bot-runtime` 在 Colima 非 root 只读容器内；宿主机能力独立为 `packages/mac-computer-daemon`（Node 24 控制层 + 极薄 Swift `CetusComputerHelper.app`），绝不将宿主家目录或 `docker.sock` 挂入 `bot-runtime` |
| **ADR-C2** | 反向控制通道 + Tailnet P2P 画面流 | 宿主机 daemon 主动反向连接 `bot-runtime` 独立回环端口 `127.0.0.1:8789`（不经 `tailscale serve`）；实时画面与人工接管走手机内嵌 Tailscale 直连宿主机 `utun` Tailscale IPv4 + 自签 TLS SPKI Pin + 30s 一次性票据，零 `tx_server` 流量与零公网桌面端口 |
| **ADR-C3** | 三层 Admin 独占硬锁 | ① Gateway 仅允许 `role === "admin"` 账号授予 `permissions.computer`；② `bot-runtime` 本地 `bots.json` 硬锁 `computer.ownerAccountId`；③ 宿主机 daemon 仅接受带独立密钥的本地桥接调用与有效票据的 Tailnet 连接，并内置敏感应用黑名单 |
| **ADR-C4** | 双虚拟屏与页面流 | 无物理显示器时创建主屏与副屏，原生 GUI 在副屏核验窗口，专属 Chrome 使用独立页面流。 |
| **ADR-C5** | 无屏不锁屏常驻模式（Layer 2 模式 A） | Layer 1（配置感知 + 审批制 `bot_computer_exec`）锁屏期仍可用；Layer 2（GUI Computer Use + 远程观看接管）运行在常驻解锁会话中，锁屏时 fail-closed 返回 `computer/screen-locked`，绝不尝试绕过 macOS 锁屏或 TCC |
| **ADR-C6** | 视觉闭环防爆与步数预算 | 截屏原图不持久化到 `mastra.sqlite` 工具结果 JSON；回合内内存暂存最新 2–3 帧，由 `inputProcessors.processLLMRequest` 动态注入；修正 `prepareStep` 图片像素估算公式；开启 `computer` 工具的回合将 `maxSteps` 默认提升至 `30` 并要求所选模型具备 `image` 输入模态 |
| **ADR-C7** | Android 端流传输与交互接管 | 复用 `DevPreviewLocalProxy` 模式新建 `BotComputerLocalProxy`（`127.0.0.1:<ephemeralPort>` + 256-bit Bootstrap Nonce + `HttpOnly` Cookie + 原始二进制 WS 透传至 WebView Canvas），避免帧数据经 RN JS 桥导致 GC 卡顿；支持横屏、默认只读观看、一键接管（挂起 Bot 防抢鼠）、触控板/直点双模式、双指缩放、虚拟快捷键栏与红色急停释键 |

---

## 2. M0 原型实测记录与已固化约束（2026-12-07）

在正式设计落稿前，已在本机 Apple M4 Mac mini（macOS `26.6.2 / Build 25G83`、24 GB RAM、Colima `vz` 运行中 `cetus-bot-runtime`、Tailscale `100.102.47.126`）完成 M0 全链路门禁原型验证（样机与证据位于会话临时目录，未污染仓库）：

### 2.1 实测门禁矩阵

| 验证项 | 实测结果 | 证据摘要 |
| --- | --- | --- |
| 宿主配置与锁屏/HID 空闲检测 | **通过** | 读取 `macOS 26.6.2`、10 核、24.0 GB、`/Applications` 列表与前台应用；`CGSessionCopyCurrentDictionary` 返回 `screenIsLocked: false / loginDone: true`；`CGEventSource.secondsSinceLastEventType(.hidSystemState, ...)` 无需 TCC 即返回精确秒数 |
| `CGVirtualDisplay` 双虚拟屏 | **通过** | 创建主屏 `1920×1080 @ (0, 0)` + Bot 副屏 `1280×800`；实拍副屏截图为纯净桌面，主屏的 Antigravity / 系统设置 / UU 远程窗口零泄漏 |
| LaunchServices 独立 TCC 授权 | **通过** | 签名样机 `CetusComputerHelper.app`（`dev.cetus.computer-helper`）经 `open -n -W` 启动，用户授予「录屏与系统录音」「辅助功能」后，`screenCapture / accessibility / postEvent` 全部返回 `true` |
| `ScreenCaptureKit` 副屏单帧截屏 | **通过** | `1280×800` 抓帧耗时 **`47.8 ms`**，JPEG (Q65) 编码 **`5.4 ms`**，体积 `201 KB`（带复杂风景壁纸；切换纯色壁纸或 Q55 可进一步降至 `~60–90 KB`） |
| `SCStream` 10 FPS 连续推流 | **通过** | Apple M4 GPU JPEG 编码平均 **`12.7 ms/帧`**；`ScreenCaptureKit` 在 WindowServer 层原生跳过静止无变化帧（2 秒测试仅产出 8 帧变化帧） |
| `CGEvent` 点击、光标归位与 `AXUIElement` | **通过** | `buttonClicked: true`（`clickCount: 1`）、`cursorRestored: true`、`AXUIElement` 成功读回窗口标题 |
| Colima ↔ 宿主机与 Tailscale 网卡绑定 | **通过（修正拓扑）** | 容器内访问 `host.docker.internal (192.168.5.2)` 及 `100.102.47.126` 均超时；宿主机访问容器 `127.0.0.1:8788/healthz` 瞬通（`200 OK`）；宿主机直接绑定 `utun4 (100.102.47.126)` 监听瞬通且不暴露局域网 `en1` |

### 2.2 由 M0 实测直接固化的 4 条硬性实现要求

1. **无物理屏时必须创建双虚拟屏并显式固定副屏原点**：无物理显示器时，仅创建 1 块 `1280×800` 虚拟屏会顶掉 macOS 原有的 `1920×1080` 无头帧缓冲，导致远程桌面分辨率突变；且 macOS 默认会把第 2 块屏摆在负坐标 `x = -1280`。M1 必须通过 `CGConfigureDisplayOrigin` 将 Bot 副屏显式固定在 `(mainWidth, 0)`，对外统一使用相对副屏逻辑坐标 `0..1280 × 0..800`，投递事件前统一叠加副屏原点，并在拉起目标 App 时经 `AXUIElement` 将窗口移入副屏。
2. **Helper 必须使用本机 Keychain 稳定自签代码签名证书**：`codesign --sign -`（ad-hoc 签名）的 CDHash 随二进制重编译变化，会导致 macOS 重置 TCC 权限；且 macOS 26 首次/周期性会弹出 `ScreenCaptureKit` 系统确认框（“绕过系统无痕浏览窗口选择器”）。正式方案要求：① 用本机持久自签代码签名证书签署 `CetusComputerHelper.app`（`LSUIElement=true`、固定 `dev.cetus.computer-helper`）；② Swift Helper 只做极薄原生桥接，业务全部留在 Node 24 守护进程中减少重编；③ Daemon 健康检查实时上报权限态与系统授权引导提示。
3. **中文输入**。当前 Helper 将短文本与长文本一律通过 Unicode 投递到已登记进程，兼容旧请求中的 `clipboard` 字段。网页输入直接使用 Playwright。
4. **宿主机主动反向连容器独立回环端口**：不在容器内尝试反连宿主机 `host.docker.internal`，也不在宿主机监听 `0.0.0.0`；由宿主机 daemon 主动连接 `bot-runtime` 的本地回环专属端口 `127.0.0.1:8789`。

---

## 3. 总体拓扑与双通道数据流

```text
                       ┌──────────────────────────────────────┐
                       │         Android App (Admin)          │
                       │  BotChatScreen + BotComputerModal    │
                       └──┬───────────────────────────────┬───┘
                          │                               │
         ① /bot/v1 WSS    │                               │ ② Tailnet P2P 直连
         (现有公网或内网)  │                               │    cetus-tailnet-go SOCKS5
         聊天/审批/票据/   │                               │    + SPKI Pin + 30s 票据
         接管状态信令      │                               │    + BotComputerLocalProxy
                          ▼                               │    (原始二进制 JPEG + 键鼠)
   ┌──────────────────────────────────────────┐           │
   │ Colima Linux 容器：@dsh-mobile/bot-runtime│           │
   │  • 127.0.0.1:8788 (tailscale serve→Caddy)│           │
   │  • 127.0.0.1:8789 (仅宿主机回环, 不外露)   │           │
   │  • MastraEngine (滑动帧窗 + 审批 + 退权)   │           │
   │  • ComputerBridge (校验唯一 admin 硬锁)   │           │
   └──────────────────────▲───────────────────┘           │
                          │                               │
       ③ 宿主机主动反向 WS │ ws://127.0.0.1:8789           │
          (256-bit 密钥)  │ /internal/computer/v1         │
                          │                               ▼
   ┌──────────────────────┴───────────────────────────────┴───┐
   │ Mac mini 宿主机原生进程：packages/mac-computer-daemon      │
   │  • 控制客户端（响应工具调用、签发/吊销流票据、同步退权）     │
   │  • Tailnet 流服务端（仅绑 100.102.47.126:<streamPort>）   │
   │  • 控制权状态机（bot / watch / human_takeover / estop）   │
   │  • HID 空闲检测 + 敏感应用黑名单 + 审批命令执行器 + 审计    │
   │  • 本机配置画像采集器（芯片/内存/磁盘/外置盘/应用/窗口）    │
   └──────────────────────────────┬───────────────────────────┘
                                  │ 本地 Unix Socket / NDJSON
                                  ▼
   ┌──────────────────────────────────────────────────────────┐
   │ CetusComputerHelper.app (LSUIElement, 稳定代码签名)        │
   │  • CGVirtualDisplay：主屏 1920×1080 + Bot 副屏 1280×800   │
   │  • ScreenCaptureKit：仅抓 Bot 副屏单帧 & SCStream JPEG 流  │
   │  • CoreGraphics CGEvent：相对副屏坐标映射、中英文输入、释键 │
   │  • AXUIElement：窗口列表、移入副屏、敏感控件/密码框检测     │
   └──────────────────────────────────────────────────────────┘
```

### 3.1 典型交互生命周期

[守护进程](../../packages/mac-computer-daemon/src/reverse-bridge.ts)通过回环连接在握手及心跳时报告未消费票据与活动流的会话 ID。[节点](../../packages/bot-runtime/src/computer-bridge.ts)据此核对升级忙闲状态。票据过期只影响首次连接，已在观看的流保持有效。签票期间暂缓对账，未确认撤销的流继续计忙。旧守护进程缺少快照时，须取得明确的关闭回执。设备或 Bot 授权变化只撤销对应主体的旧代次，整账号停用仍撤销该账号全部会话。

1. **Bot 自主执行（对话态）**：
   - Admin 在 `BotChatScreen` 发消息（例如：“查看我 Mac mini 磁盘余量并打开浏览器查一下某某页面，到登录页叫我”）。
   - `MastraEngine` 校验账号为已授权 `admin`、所选模型支持 `image`、且宿主机 daemon 在线后，在系统提示词注入精简的 `MacHostProfile` 摘要，并挂载 `bot_computer_*` 工具。
   - **Layer 1 命令**：若需执行本机 Shell，工具通过 `requireApproval: true` 下发强绑定 `confirmId + argsDigest` 确认卡片；用户点「批准」后在宿主机无 shell `execFile`/受控白名单或显式审查参数下执行并返回脱敏输出。
   - **Layer 2 视觉操控**：模型调用 `bot_computer_observe` 获取副屏最新帧与窗口列表 → 结合视觉坐标调用 `bot_computer_mouse` / `bot_computer_keyboard` / `bot_computer_app` → 每次动作自动触发防冲突 HID 空闲检查并补拍一帧供下一步推理。
     - **基础控件点击与结果区分（CET-16）**：`ActionTools` 对直接 UI 点击指令（如「点击确定」）、带引号控件标签以及带显式桌面词（屏幕/桌面/副屏/窗口/弹窗等）的「电脑」指令保留 `bot_computer_*` GUI 工具（继续严格排除 DSH 查询、否定、咨询及引用数据），同作用域内保留短期跟进提示；`MastraEngine` 在挂载任意 `bot_computer_*` 工具时均注入 `COMPUTER_VISION_GUIDANCE`（不再依赖 `bot_computer_exec` 是否挂载）。Helper 对已校验副屏归属窗口中的 `1x1` 占位无头帧缓冲做退化识别、按 `CGDisplayCopyDisplayMode` 上报真实 `scale` 并支持按比例映射；鼠标事件通过 `NSEvent.mouseEvent` 构造以同时填齐 `windowNumber`（field 51）与窗口内相对坐标（避免 `CGEvent(mouseEventSource:...)` 丢弃窗口号或落到左上角），单次左键命中启用的标准可按压 AX 控件时优先走单次 `AXPress`（仅在 `actionUnsupported`/`attributeUnsupported`/`illegalArgument` 时回退 `post_to_pid`，超时或 `cannotComplete` 不重试防双击）。`reverse-bridge` 对比操作前后 JPEG 帧哈希，工具回执明确区分 `delivery_failed`（投递失败）、`delivered_no_change`（投递成功但控件/画面无变化）与 `delivered_changed`（投递成功且检测到变化），并显式透出 `postActionCaptureError` 而非静默吞错。
2. **手机实时观看（Watch-only，默认）**：
   - Admin 点击聊天页顶栏「电脑屏幕」状态胶囊 → App 经 `/bot/v1` 调用 `bot/computer/stream/open`。
   - `bot-runtime` 核验当前连接仍满足 admin 授权与策略有效，通知宿主机 daemon 签发 30 秒单次票据（绑定 `accountId / deviceId / registrationId / authEpoch / sessionId`），连同宿主机 Tailnet 地址与 `tlsSpkiSha256B64` 返回 App。
   - App 按需拉起内嵌 Tailscale（如尚未就绪），通过原生 `BotComputerLocalProxy` 建立 SPKI 钉死直连，WebView Canvas 以 2–4 FPS 渲染副屏画面（静帧自动跳过），此时**手机触控仅支持本地缩放/平移，不向 Mac 发送任何键鼠事件**。
3. **人工接管与交还（Human Takeover）**：
   - 当 Bot 遇到登录/2FA/验证码（或用户主动介入）时，用户点击「接管电脑」：
     - App 经 `/bot/v1` 发 `bot/computer/control`（`action: "takeover"`）→ `bot-runtime` 与宿主机同步切入 `human_takeover` 态，立即锁定 Bot 键鼠注入并挂起在途工具循环（复用 `awaiting_confirmation` / 挂起机制，不丢上下文）；
     - 画面帧率自动提至 8–12 FPS，解锁手机端触控板/直点与虚拟快捷键输入；用户直接把密码/2FA 敲入副屏桌面（**明文密码全程不进入聊天记录和模型上下文**）。
   - 操作完毕点击「交还 Bot」：释放 `human_takeover` 锁，自动补拍当前副屏最新帧回喂 `MastraEngine`，模型从最新界面继续执行。
4. **紧急急停（E-Stop）**：
   - 手机端远程画面顶栏常驻红色「停止」钮：同时触发 `bot/turn/cancel` 与宿主机 `estop`——立即中止回合、杀掉在途 `bot_computer_exec` 子进程、向 macOS 补发全修饰键松开事件（`Cmd / Ctrl / Alt / Shift` KeyUp，防止卡键）并回退只读态。

---

## 4. 三层安全边界、权限治理与防冲突机制

### 4.1 三层 Admin 独占硬锁

| 防线层级 | 落实位置 | 强制不变量 |
| --- | --- | --- |
| **第 1 层：Gateway 控制面** | `packages/gateway/src/platform-bots.ts`、`platform-console-bots.ts` | `BotAccountPermissions` 新增可选布尔字段 `computer?: boolean`；管理台与 `POST /api/v1/admin/bot-accounts/<accountId>` **硬校验目标账号 `role === "admin"`**，对普通账号一律拒绝开启 `computer: true`。未开启时序列化省略该字段，保证与既有节点和 Schema v16 零破坏兼容 |
| **第 2 层：`bot-runtime` 本地硬锁** | `packages/bot-runtime/src/config.ts`、`admission.ts`、`capabilities/registry.ts` | `bots.json` 新增本地必填段 `computer: { enabled, ownerAccountId, internalListenPort, authTokenFile, streamTailnetHost, streamPort, streamSpkiSha256B64 }`。`ownerAccountId` 与连接 `session.accountId` 逐字全等校验；**不满足双条件（Gateway `permissions.computer === true` 且 `accountId === ownerAccountId`）时，绝不协商 `bot/v1/computer`、绝不挂载工具、绝不签发流票据** |
| **第 3 层：宿主机 Daemon 隔离** | `packages/mac-computer-daemon` | 反向控制连接强校验 256-bit 密钥；Tailnet 流端点仅绑 `utun` Tailscale IPv4，强校验 30s 单次消费票据与 `authEpoch`；收到 `bot-runtime` 退权通知或反向控制断线超宽限期（如 15s）时，立即断开所有活跃流连接、释放修饰键并中止在途命令 |

> **关键安全不变量**：`packages/bot-runtime/src/capabilities/registry.ts` 中针对本地进程的 `assertNoForbiddenTools` 与多租户禁 Shell 规则**保持不变**。`bot_computer_*` 仅作为独立命名空间的高特权远端代理工具，绕过路径被严格收敛到单一受审计挂载点（必须同时通过 `scope.permissions.computer` + `ownerAccountId` 校验），普通用户与未授权节点完全不可触发。

### 4.2 宿主机敏感应用黑名单与命令审批分级

1. **GUI 敏感应用黑名单（默认内置，可在宿主机配置扩展）**：
   - 默认拦截名单：`com.apple.keychainaccess`（钥匙串访问）、`com.apple.systempreferences` / `com.apple.Settings` 的隐私与安全面板、`com.1password.*`、`com.bitwarden.*`、`com.agilebits.*`、`com.apple.Passwords`。
   - 当副屏内检测到黑名单应用处于前台或可见窗口时：拒绝 Bot 自动截屏回喂模型并拒绝 Bot 键鼠注入（返回 `computer/blocked-app`，提示用户在手机人工接管处理）。
2. **审批制本机命令（`bot_computer_exec`）安全护栏**：
   - **默认所有 `bot_computer_exec` 调用均设置 `requireApproval: true`**，经现有 `confirmId + argsDigest`（TTL 5 分钟、单次消费）在手机端显式展示完整命令、工作目录与超时后再由 admin 批准执行；
   - **永远禁止无人值守定时任务（`unattended = true`）装配 `bot_computer_*` 写/执行工具**（延续 [architecture.md §5.2](architecture.md#52-mastra-多租户数据模型与双库一致边界adr-3) 约束，避免定时任务挂起或无人值守误操作宿主机）；
   - **宿主机硬拒绝红线（即便审批也不放行，直接 fail-closed）**：`sudo` / `su` / `osascript ... with administrator privileges` 提权、修改系统 TCC / 防火墙 / SSH 授权文件、直接读取 `~/.ssh/*`、`/Volumes/EXT-1TB/android-toolchain/keys/*`、`bot.env` 及节点私钥目录；
   - **输出脱敏与预算**：单次命令默认超时 30s（上限 120s），stdout/stderr 合并上限 32 KiB，复用现有令牌脱敏器遮罩常见密钥模式，执行记录写入宿主机本地审计日志（仅记时间、工作目录、命令摘要、退出码与耗时）。

### 4.3 防冲突与无屏不锁屏运维边界

- **分层冲突控制**：
  - **浏览器**通过 Playwright 直接操作页面，不移动桌面窗口。普通宿主机命令仍受各自的权限策略约束。
  - **礼让层（原生 GUI `CGEvent`）**：每次 Bot 执行 `mouse / keyboard` 前，Helper 检查 `CGEventSource.secondsSinceLastEventType(.hidSystemState, ...)`：
    - 若近 **3 秒** 内存在非本进程触发的物理/UU 远程鼠键活动，Daemon 自动进入 `yielding_to_host_user` 状态（最多等待 15 秒重试，超时向模型返回 `computer/host-busy` 并通知手机端「主人正在操作 Mac，Bot 已自动礼让」）；
     - 每次原生输入复核登记的窗口，按进程投递，长文本也不写系统剪贴板。
- **常驻不锁屏运维前提（Layer 2 模式 A）**：
  - Mac mini 建议保持开启 **FileVault 磁盘加密**（防物理盗取重启），系统能源设置禁用整机休眠（`pmset -a sleep 0 displaysleep 0` 或运行期由 Daemon 托管 `caffeinate -di`），并关闭空闲自动锁屏；
  - Daemon 每次收到 Layer 2 请求均实时核查 `CGSessionCopyCurrentDictionary().CGSSessionScreenIsLocked`：若意外锁屏，直接返回结构化错误 `computer/screen-locked` 并在 App 提示，绝不静默黑屏空点。

---

## 5. 宿主机守护进程与 `CetusComputerHelper.app` 设计

### 5.1 包结构规划（`packages/mac-computer-daemon/`）

```text
packages/mac-computer-daemon/
├── package.json                       # @dsh-mobile/mac-computer-daemon (private, Node >= 22, macOS arm64)
├── tsconfig.json
├── tsconfig.build.json
├── swift/
│   ├── CGVirtualDisplayBridge.h       # CoreGraphics 虚拟屏 ObjC 桥接声明
│   ├── Info.plist                     # CFBundleIdentifier=dev.cetus.computer-helper, LSUIElement=true
│   ├── main.swift                     # 常驻原生 Helper（Unix Socket NDJSON + 二进制帧输出）
│   └── build-helper.sh                # 编译 + 使用本机 Keychain 固定自签证书 codesign
├── src/
│   ├── index.ts                       # 守护入口、优雅停机、launchd 托管支持
│   ├── config.ts                      # 校验本机配置（Tailscale IP、SPKI 证书路径、密钥文件、黑名单）
│   ├── tls.ts                         # 生成/加载持久自签 TLS 证书并输出 SPKI SHA-256 指纹
│   ├── helper-client.ts               # 管理 CetusComputerHelper.app 生命周期与 Unix Socket 通信
│   ├── host-profile.ts                # 采集 MacHostProfile（芯片/内存/磁盘/外置盘/应用/显示器/权限）
│   ├── control-state.ts               # 互斥状态机（idle/bot_active/human_takeover/yielding/estop）
│   ├── exec-runner.ts                 # 审批后本机命令执行（超时、黑名单路径/命令拦截、输出脱敏）
│   ├── reverse-bridge.ts              # 反向 WS 连接 ws://127.0.0.1:8789/internal/computer/v1
│   ├── stream-server.ts               # 仅绑 Tailscale IP 的 TLS+SPKI 画面流/键鼠接管 WS 服务
│   └── audit.ts                       # 本地脱敏结构化审计日志
└── test/
    ├── control-state.test.mjs         # 接管互斥锁、急停、HID 礼让、票据过期与单次消费
    ├── exec-policy.test.mjs           # 提权/密钥路径硬拦截、超时与脱敏
    └── stream-auth.test.mjs           # 票据绑定、authEpoch 撤销即时断流与帧大小边界
```

### 5.2 极薄 Swift Helper（`CetusComputerHelper.app`）职责与签名约定

- **为什么必须做成独立 `.app`**：通过 LaunchServices 启动（或 `launchd` LaunchAgent 托管）保证独立的 macOS TCC 审计主体，不依赖终端/父进程权限。
- **稳定签名方案**：`swift/build-helper.sh` 优先使用本机登录钥匙串中的自建代码签名证书（例如 `Cetus Local Helper Signing`，首次由运维脚本创建并设为代码签名信任），使 `codesign -dvv` 绑定证书身份而非易变的 ad-hoc CDHash，避免迭代重编导致 TCC 失效。
- **双虚拟屏与坐标约定**：
  - 启动时检测物理显示器：若无物理显示器，创建 `Display A (1920×1080, main)` + `Display B (1280×800, 1x, 经 CGConfigureDisplayOrigin 固定至 (1920, 0))`；若已接物理显示器，仅在主屏右侧 `(mainW, 0)` 创建 `Display B (1280×800, 1x)`；
  - 对外一切坐标均为 **`0..1280 × 0..800` 相对副屏坐标**；越界坐标在 Helper 层直接拒绝（绝不误点到用户主屏！）；
   - `open_app` / `focus_app` 仅允许核验过的原生实例。拒绝按应用名称选择已有的个人窗口。
- **自适应 JPEG 推流**：
  - `SCStream` 仅绑定 `Display B`（`1280×800`, `showsCursor: true`），利用 Apple M4 GPU `CIContext` 编码 JPEG（观看模式默认 `4 FPS, Q55–60`；接管模式自动提至 `10 FPS, Q65`）；
  - 利用 `ScreenCaptureKit` 原生静帧跳过 + 帧哈希去重，静止时零发送、操作时带宽约 `1–3 Mbps`（Tailnet P2P 轻松承载）。

### 5.3 本机配置画像结构（`MacHostProfile`）

```ts
export interface MacHostProfile {
  readonly collectedAt: number;
  readonly osVersion: string;              // 如 "macOS 26.6.2 (25G83)"
  readonly chip: string;                   // 如 "Apple M4"
  readonly cpuCores: number;
  readonly memoryGb: number;
  readonly memoryFreeGb: number;
  readonly disks: readonly {
    readonly mountPoint: string;           // 仅公开 "/" 与已挂载外置卷名，不含敏感路径
    readonly totalGb: number;
    readonly freeGb: number;
  }[];
  readonly display: {
    readonly width: number;                // 1280
    readonly height: number;               // 800
    readonly scale: number;                // 1
    readonly virtualReady: boolean;
    readonly screenLocked: boolean;
  };
  readonly tcc: {
    readonly screenCapture: boolean;
    readonly accessibility: boolean;
    readonly postEvent: boolean;
  };
  readonly frontmostApp: string | null;    // 黑名单应用脱敏为 "<protected>"
  readonly botDisplayWindows: readonly {
    readonly app: string;
    readonly title: string;                // 最长 120 字符，黑名单应用省略
  }[];
  readonly installedApps: readonly string[]; // /Applications 摘要（最多 80 项）
  readonly availableClis: readonly string[]; // 白名单探测：git/node/pnpm/python3/brew/docker/tailscale 等
}
```

---

## 6. 跨端协议、`bot-runtime` 与 `Gateway` 接线规范

### 6.1 共享协议增量（`packages/mobile-protocol/src/bot-computer.ts`）

沿用 `bot-google.ts` / `bot-cli-connectors.ts` / `bot-mcp.ts` / `bot-mail.ts` 的模块化模式新增 `bot-computer.ts` 并由 [bot.ts](../../packages/mobile-protocol/src/bot.ts) 统一导出：

1. **能力协商与握手上下文**：
   - 新增能力常量：`BOT_CAP_COMPUTER = "bot/v1/computer"`；
   - 仅当 App `bot/offer.caps` 包含 `bot/v1/computer`、当前账号为唯一 admin 且获授 `permissions.computer`、节点本地已启用 `computer` 时，`BotContextV1` 才携带可选字段 `computer?: BotComputerContext`（对旧端与普通用户零字节变化）：
     ```ts
     export interface BotComputerContext {
       readonly enabled: true;
       readonly botEnabled?: boolean;             // 单 Bot 级开关，缺省按 true 解释
       readonly execPolicy?: "smart" | "auto_safe" | "always_ask"; // 默认 "smart"
       readonly daemonOnline: boolean;
       readonly displayReady: boolean;
       readonly screenLocked: boolean;
       readonly tccReady: boolean;
       readonly execEnabled: boolean;
       readonly controlMode: "idle" | "bot_active" | "human_takeover" | "yielding";
       readonly display: { readonly width: number; readonly height: number };
       readonly activeOwnerBotId?: string;        // 当前占用副屏 GUI 锁的 Bot
       readonly activeOwnerBotName?: string;
     }
     ```
2. **新增 `/bot/v1` RPC 方法与服务端推帧**：
   - `bot/computer/status`：查询最新 `BotComputerContext`（含 `botEnabled`、`execPolicy`、`activeOwnerBotId/Name`）与精简 `MacHostProfile`；
   - `bot/computer/settings/get` / `bot/computer/settings/set`：读取或修改单 Bot 级 Mac 电脑控制开关（`enabled`）与命令授权模式（`execPolicy`），受 `BOT_CAP_COMPUTER` + 管理员权限 + `ownerAccountId` 三重守卫；关闭 `enabled` 时立即吊销该 Bot 的活跃流并在后续回合不挂载任何 `bot_computer_*` 工具、拒绝 `stream/open` 与 `control`；
   - `bot/computer/stream/open`：签发一次性 30s 流票据，返回 `{ sessionId, ticket, expiresAt, tailnetUrl, tlsSpkiSha256B64, display, controlMode }`；
   - `bot/computer/stream/close`：主动关闭并吊销当前流会话；
   - `bot/computer/control`：`{ action: "takeover" | "release" | "estop" }`，驱动控制权状态机（`release` 触发自动补拍恢复挂起的 Bot 回合，`estop` 同时取消回合与释键）；
   - `bot/confirm/request` / `bot/confirm/respond` 向后兼容扩展：`BotPendingConfirmation` 新增可选 `allowTurnGrant?: boolean`（仅当 `bot_computer_exec` 为 L2 常规变更且策略允许时为 `true`，L3 及其他工具绝不下发）；`BotConfirmDecision`（`approved: true` 分支）新增可选 `grantScope?: "once" | "turn"`；
   - 推帧 `bot/computer/state`：宿主机在线态、锁屏态、控制权模式（`bot_active / human_takeover / yielding / estop`）及当前副屏占用 Bot（可选 `activeOwnerBotId` / `activeOwnerBotName`）变化时实时通知 `BotChatScreen` 胶囊与 `BotComputerModal`。
3. **新增结构化错误码**（同步纳入 App `contracts/platform-diagnostics.ts` 白名单）：
   - `computer/unavailable`（宿主机 daemon 未连接或未启用）
   - `computer/permission-missing`（缺少 macOS 录屏或辅助功能 TCC 授权）
   - `computer/screen-locked`（Mac mini 处于锁屏状态，Layer 2 不可用）
   - `computer/host-busy`（本机用户活跃，GUI 礼让超时）
   - `computer/busy-by-other-bot`（另一只 Bot 正在占用 Mac 副屏 GUI 互斥锁且排队超时，可重试）
   - `computer/blocked-app`（命中敏感应用黑名单）
   - `computer/takeover-active`（用户接管中，暂不允许 Bot 注入键鼠）
   - `computer/model-no-vision`（当前模型不支持图片输入，拒绝启动视觉 GUI 循环）
4. **Tailnet 二进制流帧协议（`wss://100.x.x.x:<streamPort>/computer/v1/stream`）**：
   - 建连首帧（文本 JSON）：`{ t: "auth", sessionId, ticket }` → 服务端校验成功回复 `{ t: "ready", width, height, mode, fps }`；
   - 下行视频帧（**二进制帧**）：`[1B type=0x01][4B seq uint32BE][8B timestampMs float64BE][2B w uint16BE][2B h uint16BE][JPEG bytes]`（零 Base64 膨胀）；
   - 上行人工接管输入（文本 JSON，仅 `human_takeover` 态受理，否则静默丢弃）：`{ t: "mouse", action, x, y, button?, deltaY? }`、`{ t: "key", action, key?, modifiers?, text? }`、`{ t: "mode", fps? }`、`{ t: "ping", ts }`。

### 6.2 `bot-runtime` 引擎与工具集接线

1. **内部反向通道监听**：
   - `BotRuntimeConfig` 新增可选 `computer` 配置块（`enabled`、`ownerAccountId`、`internalListenHost = "127.0.0.1"`、`internalListenPort = 8789`、`authTokenFile`、`maxSteps = 30`、`maxImageHistorySteps = 3`）；
   - 独立 HTTP/WS Server 仅绑定 `127.0.0.1:8789`，不挂载 `/bot/v1` 或任何公网回调路由；[deploy/bot-runtime/docker-compose.yml](../../deploy/bot-runtime/docker-compose.yml) 或本机编排仅将该端口映射至宿主机 `127.0.0.1:8789`，**严禁加入 `tailscale serve`**。
2. **Computer 工具集**（仅在 `accountId === ownerAccountId && permissions.computer && !unattended` 时挂载）：
   - `bot_computer_profile`（`requireApproval: false`）：获取本机配置画像与副屏窗口清单；
   - `bot_computer_observe`（`requireApproval: false`）：捕获最新副屏截图 + 前台/窗口摘要，图片写入回合内存缓冲（不入库）；
   - `bot_computer_mouse`（`requireApproval: false`）：相对副屏 `0..1280 × 0..800` 的 `click / double_click / right_click / move / drag / scroll`，动作后延迟 350ms 自动补拍一帧入缓冲；
   - `bot_computer_keyboard`（`requireApproval: false`）：中英文文本输入与快捷键组合，动作后自动补拍；
   - `bot_computer_app`（`requireApproval: false`）：打开/聚焦指定应用并尝试移入副屏、或 `wait(ms)`；
   - `bot_computer_exec`（`requireApproval: true`）：在宿主机执行需审批的命令（走 `beforeApproval` 前置拦截提权与高危密钥路径，不生成确认卡片直接 fail-closed）。
3. **`MastraEngine` 视觉闭环关键改造**（针对 [mastra-engine.ts](../../packages/bot-runtime/src/engine/mastra-engine.ts#L1230-L1259) 已核查的限制）：
   - **回合内帧缓冲 + `inputProcessors` 滑动窗口**：新增 `turnComputerFrames` Map，每个回合仅保留最近 `N` 帧（默认 `2` 帧，最多 `3` 帧）；工具返回体只含轻量文本元数据 `{ ok, frameSeq, width, height, activeApp, summary }`（`mastra.sqlite` 零二进制膨胀）；每次模型步调用前由 `processLLMRequest` 把最新帧以 `{ type: "file", mediaType: "image/jpeg", data }` 注入，旧帧自动剔除；
   - **修正 `prepareStep` Token 预算计算**：排除二进制帧字节误入 `JSON.stringify / 3`，改按真实像素公式 `1_024 + ceil(w/16) * ceil(h/16)` 叠加（`1280×800` 约 `5,024` 估算预算，最终由模型实际 `usage` 结算）；
   - **模型模态与步数门控**：当回合挂载了 GUI 工具但当前所选模型 `supportsImages(effectiveModel) === false` 时，仅暴露 Layer 1 文本工具（`bot_computer_profile` / `bot_computer_exec`）并在上下文明确提示模型当前不支持视觉 GUI，避免死循环；支持视觉的回合自动采用 `computer.maxSteps`（默认 `30`）；
   - **接管挂起协同**：收到 `bot/computer/control(takeover)` 时，若回合正在运行，在下一次工具调用前进入挂起等待（复用现有 waiter 机制），直至收到 `release` 后自动调用宿主机补拍最新帧继续执行，或收到 `estop`/`cancel`/退权立即 Abort。

### 6.3 `Gateway` 最小增量（无破坏性 Schema 迁移）

- `packages/gateway/src/platform-bots.ts`：
  - `BotNodeCapabilitiesReport` 接纳可选 `computer?: boolean`；
  - `updateAccountBotPolicy` 校验：仅当 `user.role === "admin"` 时允许写入 `permissions.computer = true`，否则返回 `403 permission/denied`；
  - 签发 `BotNodePolicySnapshot` 时，对 `computer !== true` 的账号省略该字段，保持向后兼容。
- `packages/gateway/src/platform-console-bots.ts`：
  - 账号详情「Bot 权限」页仅在目标账号为 `admin` 且托管节点上报 `capabilities.computer === true` 时显示「电脑控制（仅 Admin）」复选框。

---

## 7. Android App 实时观看与人工接管设计（`apps/mobile`）

### 7.1 原生 Tailnet 流桥接（复用 `DevPreviewLocalProxy` 模式）

- 新增 `apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/BotComputerLocalProxy.kt`（并补齐对应 JVM 策略单测）：
  - 与 [DevPreviewLocalProxy.kt](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/DevPreviewLocalProxy.kt) 保持同等安全不变量：仅绑 `127.0.0.1:<ephemeralPort>`、校验 `Host` 头、单次消费 256-bit Bootstrap Nonce 换 `HttpOnly; SameSite=Strict` Cookie、受 `PlatformGenerationGate` 代次围栏保护；
  - 本地代理直接托管静态单页 HTML/JS 查看器（编译内置，零外网依赖、禁外域导航），并将 `/stream` WebSocket 升级请求经 `PinnedClientCache`（Tailscale SOCKS5 + SPKI Pinning）全双工原始透传至宿主机 `wss://<tailnet-host>:<streamPort>/computer/v1/stream`，在原生层自动完成首帧 `{ t: "auth", sessionId, ticket }` 鉴权（票据永不暴露给 WebView JS）；
  - 登出、换号、退权、Modal 关闭或切后台超时时，原生层立即销毁所有本地与上游 Socket。
- **按需 Tailnet 激活**：仅当 admin 在 `BotChatScreen` 点击「电脑屏幕」时，检查 `PlatformOverlay` 是否已就绪；未就绪时在 Modal 内展示轻量连接进度并按需拉起内嵌 Tailscale，**完全不影响非 admin 纯 Bot 用户免 Tailscale 的既有体验**。

### 7.2 界面与移动端触控体验

1. **`BotChatScreen` 入口**（[BotChatScreen.tsx](../../apps/mobile/src/screens/BotChatScreen.tsx)）：
   - 仅当握手上下文 `context.computer?.enabled === true` 时在顶栏显示「电脑屏幕」状态胶囊：
     - `daemonOnline === false`：灰态提示「Mac 未连接」；
     - `bot_active`：脉冲高亮「正在操作 Mac」，点击秒开观看；
     - `human_takeover`：琥珀色提示「接管中」；
     - `screenLocked === true`：提示「Mac 已锁屏（仅命令可用）」。
2. **全屏 `BotComputerModal`**（借鉴 [DevPreviewModal.tsx](../../apps/mobile/src/ui/codex/DevPreviewModal.tsx)）：
   - 默认支持**横屏**（`useModalOrientation(true)`）以最大化展示 `1280×800` 桌面；
   - **顶部精简工具栏**：关闭、状态指示（只读观看 / 接管中 / Bot 暂停 / 本机使用中）、「**接管电脑 / 交还 Bot**」主按钮、红色「**急停**」按钮；
   - **底部可折叠触控辅助栏（仅接管态显示）**：
     - 交互模式切换：**触控板模式（推荐，单指相对移动光标 + 轻点左键 + 双指轻点右键 + 双指滑动滚轮）** ↔ **直点模式（指哪点哪）**；
     - 双指捏合局部缩放与平移（解决手机小屏点细小按钮的痛点）；
     - 常用快捷键条：`Esc`、`Tab`、`Enter`、`⌫`、`⌘C`、`⌘V`、`⌘Space`、唤起系统中文软键盘输入条（支持整句输入后一键发给 Mac，避免手机虚拟键盘逐键延迟）；
   - **底部轻量化状态浮条**：观看态可折叠展示当前 Bot 最新一条工具进度/文字摘要，有待确认卡片（如 `bot_computer_exec`）时可直接弹出批准/拒绝，无需反复关闭屏幕弹窗。

---

## 8. 分阶段实施计划与验收门禁（M1 → M4）

| 阶段 | 范围与核心交付 | 自动化测试与验收门禁 |
| --- | --- | --- |
| **M1 · 宿主机守护进程与稳定 Helper** | 新建 `packages/mac-computer-daemon`：固定自签证书构建 `CetusComputerHelper.app`（双虚拟屏原点固定 `(1920, 0)`、副屏抓帧 & `SCStream` JPEG、`CGEvent` 坐标映射、Unicode + 剪贴板双模中文输入、`AXUIElement` 窗口移屏与黑名单）；落地 Node 控制状态机、`exec-runner`、`host-profile`、Tailnet TLS+SPKI 流服务与反向 WS 客户端 | `mac-computer-daemon` 单测全绿（状态机/急停/黑名单/命令拦截/票据单次消费）；在本机 Mac mini 完成一次永久 TCC 授权后，实测向真实浏览器/文本编辑器投放副屏、点击、输入中英文、10 FPS 流畅推流与本地 `utun4` SPKI 校验 |
| **M2 · 协议、Gateway 与 `bot-runtime` 接线** | `packages/mobile-protocol` 新增 `bot-computer.ts`；`packages/gateway` 增加仅 admin 可开的 `computer` 权限与管理台 UI；`packages/bot-runtime` 增加回环 `127.0.0.1:8789` 反向桥、`ownerAccountId` 硬锁、`bot_computer_*` 工具、`MastraEngine` 帧滑动窗口与 `prepareStep` 估算修复、退权联动断流 | `pnpm verify` 全绿；新增集成测试覆盖：① 非 admin 账号 100% 拒绝授予与调用；② 审批制 `bot_computer_exec` 前置拦截提权与密钥路径；③ 连续 10 步截图不爆配额、不落库 base64；④ 退权/停用后活跃回合与流会话在有界 SLA 内同步断开 |
| **M3 · Android App 观看与接管闭环** | 原生 `BotComputerLocalProxy.kt` + JVM 策略单测；内置 Canvas/Pointer WebView 查看器；`BotStore` 接入 `bot/computer/*`；`BotChatScreen` 状态胶囊与横屏 `BotComputerModal`（观看/接管/交还/急停、触控板与直点、缩放、虚拟快捷键与文本输入条） | `pnpm typecheck:app`、`pnpm test:app`、Android Kotlin JVM 单测、`pnpm --filter @dsh-mobile/mobile export:android` 及 Gradle Kotlin 编译全绿；覆盖非 admin 隐藏入口、锁屏/缺权提示与断线清理代理 |
| **M4 · 真机端到端验收与文档合入** | 打包签名 Release APK 上真机；本机 `docker-compose` 放行回环 `127.0.0.1:8789` 并用 `launchd` 托管 `mac-computer-daemon`；完成真实端到端场景验收 | 真机实测 5 大场景：① 查询 Mac mini 软硬件与磁盘配置；② 审批执行本机命令；③ Bot 在副屏打开网页并视觉点击操作，主屏 UU 远程零遮挡、本机操作自动礼让；④ 手机横屏经 Tailnet P2P 观看并人工接管完成登录再交还续跑；⑤ 急停与退权秒断。验收后按[文档维护约定](../documentation.md)同步现状表与 CHANGELOG |

### 8.1 M1–M4 实测部署与验收记录（2026-12-07）

| 项目 | 实际配置与验证结果 |
| --- | --- |
| 容器桥接端口适配 | `packages/bot-runtime` 在 `BotComputerConfig` 新增默认 `false` 的 `allowContainerBind?: boolean`（仅 `true` 时允许 `internalListenHost: "0.0.0.0"`，任意非回环公网/LAN/Tailnet IP 及 `::` 仍拒绝）与 `authTokenEnv?: string`（`entrypoint.mjs` 解析后立即清除环境变量）；`ComputerBridgeServer` 升级校验拒绝携带 `X-Forwarded-For` / `Forwarded` 头的请求（返回 `403`） |
| Mac mini 宿主机守护进程 | 因 macOS `launchd` 执行外置盘二进制会被 Removable Volume TCC 阻断，通过 `pnpm deploy --prod` 将守护进程与稳定签名 `CetusComputerHelper.app`（`Authority=Cetus Local Helper Signing`，`codesign --verify --deep --strict` 通过）独立部署于内盘 `~/.cetus-computer-daemon/runtime/`，由 `~/Library/LaunchAgents/dev.cetus.mac-computer-daemon.plist`（`/opt/homebrew/bin/node`）常驻托管，`preventSleep: true`；256-bit `auth.token` 与 `bridge.env` 均存内盘（`0600`），零密钥落外置盘；双虚拟屏 `1920×1080` + `1280×800 @ (1920, 0)` 与 Tailnet 流监听 `100.102.47.126:18790`（SPKI `qjP3y5pQNZWL5OV1bkl4GW8ziKNxtdGsMUw_KfNR15M`）就绪 |
| 本机 `cetus-bot-runtime` 容器 | 部署前完成双库一致性备份（`ledger.sqlite` + `mastra.sqlite` `integrityCheck: ok`）；容器映射 `127.0.0.1:8788-8789->8788-8789/tcp`，`tailscale serve status` 核实仍**仅暴露 `8788`**；`bots.json` 硬锁唯一 admin `ownerAccountId` 并为 Magpie 视觉模型声明 `inputModalities: ["text", "image"]`；守护进程已反向连入 `ws://127.0.0.1:8789/internal/computer/v1` 并完成 `hello` 上报 |
| 生产 Gateway（`tx_server`）M2 升级 | 备份 `platform.sqlite` 与 `cetus-witness` 并打回滚标签 `dsh-gateway-platform:before-m2-computer`，升级上线后 `GET /healthz/trust` 为 `green`；已为唯一 admin 账号开启「电脑控制（仅 Admin）」权限并同步至 `cetus-bot-runtime`（`policyRevision: 8`） |
| Android Release APK `0.7.6`（`versionCode 32`） | `cetus_network_security_config.xml` 核实全局 `cleartextTrafficPermitted="false"`、仅放行 `127.0.0.1`；`cetus-0.7.6-vc32-release.apk`（`111,131,797` 字节，SHA-256 `c7fae54eeb2fbdd8d2bd2eadab24f898524503e6fdae14410cec87a9053de5c5`）已离线签发清单并发布至 Gateway（`release_4a504729-372a-41b8-9de2-2e9fb081ee81`，操作 ID `rop_8lkvvbk7FtUxuYbc`），匿名清单与 `HEAD` 校验通过 |
| 真机端到端实测证据 | 真机更新至 `0.7.6` 后完成实机验收：`ledger.sqlite` 记录 `computer.bridge.connected`（1）、`computer.stream.opened`（29）、`computer.stream.closed`（27）、`computer.control.takeover`（1）；宿主机 `audit.jsonl` 记录真实设备 Tailnet P2P SPKI 鉴权建流、审批后本机命令执行（`exec.completed`, `exitCode: 0`）与人工接管（`control.takeover`）；全库扫描 `mastra.sqlite` 42 张表确认 `jpegBase64` / 原始 JPEG 落库数为 **0** |

### 8.2 M4.1 交互体验、分层命令授权与多 Bot 管控优化

在保持非管理员三层硬隔离、L0 硬禁红线与无人值守定时任务零挂载不变的前提下，M4.1 补齐以下 5 项运行时与移动端能力：

1. **工具执行步骤脱敏短摘要与折叠展示**：`MastraEngine` 在 `tool-call` / `tool-result` / `tool-error` 发出 `bot/tool/progress` 时为 `bot_computer_*` 生成脱敏单行短摘要（`<= 120` 字符，严禁泄露 env/token/密钥）；移动端 `BotStore` 在阶段更新时保留已有摘要，新增 `BotToolCallGroup`（对标 DSH `ToolCallGroup` 样式），单步精简展示、`>= 2` 步默认折叠为单行汇总条并在新回合自动重置折叠。
2. **`bot_computer_exec` 四级风险分级与本回合免再问**：服务端纯函数 `classifyComputerExecRisk` 将命令分为 **L0（`blocked` 硬禁红线，永不绕过）**、**L1（`readonly` 严格白名单只读，禁止重定向/命令替换/含非 L1 链/受保护路径）**、**L2（`standard` 常规本地命令）** 与 **L3（`high_risk` 删除/权限变更/系统配置/脚本自动化/外联网络）**；每 Bot 支持 `smart`（默认：L1 自动放行、L2 支持「本回合内免再问」且严格绑定单回合生命周期、L3 始终确认）、`auto_safe`（L1+L2 自动放行、L3 始终确认）与 `always_ask`（全弹窗），自动放行动作均写入审计（`auto_approved:readonly` / `auto_approved:turn_grant` / `auto_approved:bot_policy`）。
3. **Bot 列表页最新消息预览**：纯客户端（`BotCache` + `BotStore`）提取最新一条 `user | assistant` 消息的纯文本首行摘要并剔除 Markdown 语法，实时同步至 Bots 列表副标题与右侧时间（完全不经 Gateway，严守零聊天明文边界）。
4. **单 Bot 级 Mac 电脑控制开关与授权策略**：`ledger.sqlite` 新增 `bot_computer_settings(bot_id, account_id)` 持久化表，管理员可在单只 Bot 的设置页独立开关「允许此 Bot 控制我的 Mac」及切换 `execPolicy`；关闭时立即断开该 Bot 的 Mac 流、不挂载工具并隐藏顶栏屏幕入口与内嵌预览卡片。
5. **跨 Bot Mac GUI 互斥锁**：宿主机 `ControlStateMachine.beginBotAction` 对 GUI 操作（`observe / mouse / keyboard / app`）实施单 owner 互斥 + FIFO 排队（默认 15s 超时返回 `computer/busy-by-other-bot`，不阻塞 `profile` 与 `exec`，同 Bot 可重入，支持 `AbortSignal` / `takeover` / `estop` / 断线即刻中止），并通过 `activeOwnerBotId` / `activeOwnerBotName` 在手机端优雅提示另一只 Bot 的占用状态。

---

## 9. 明确非目标与二期演进方向

### 9.1 V1 MVP 非目标
- 不向非 admin 普通用户开放宿主机 `computer` 能力；
- 不改动 `packages/dsh-mobile-bridge` 与现有 DSH 工作台协议；
- 不通过 `tx_server` 公网中转桌面视频流，不修改 `deploy/Caddyfile`；
- 不支持绕过 macOS 锁屏界面或绕过系统 TCC 权限弹窗；
- 不在无人值守定时任务中执行本机命令或 GUI 写操作。

### 9.2 二期可选演进
1. **高帧率硬件编码流**：基于 Apple M4 VideoToolbox H.264 硬编 + Android WebView WebCodecs（或 WebRTC），在相同 Tailnet 带宽下将流畅度提升至 30–60 FPS。
2. **可选 `Virtualization.framework` 独立 VM 后端**：在统一 `ComputerBackend` 接口下扩展独立 Linux/macOS VM 后端，供未来需要多用户云桌面或 100% 绝对双光标并发的场景复用。
