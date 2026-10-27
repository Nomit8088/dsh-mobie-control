# 阶段 2 报告：Android App LAN MVP（Expo / React Native）

> 文档状态：历史归档（2026-10-27 整理）。正文保留原记录时点的方案、结论与验证范围；其中“当前”“未实施”和待办不代表现状。当前入口见[文档中心](../../README.md)，功能状态见[现状表](../../shared/feature-matrix.md)。

- 日期：2026-10-18（Asia/Shanghai）
- 仓库：`D:\dev\agentPrograms\dsh_mobie`（Windows 11 x64 + PowerShell + pnpm 11.7.0 + Node v24.18.0）
- 基线：master 文档提交 `75279a0`，P1 代码/测试提交 `8ee0c3d`；P2 代码/工具提交 `f2a9842`；
  本文档所在 docs 提交见 `git log -1 -- docs/archive/reports/p2-report.md` 与 `docs/archive/changelog.md`
- DSH：`0.2.1-rc.2`（本机全局安装，未修改安装目录）；bridge 以 profile patch 加载 `packages/dsh-mobile-bridge/src/index.ts`
- App 运行时：Expo SDK 58（expo 58.0.14 / react-native 0.88.0 / React 19.3.0，Hermes v1、New Architecture、Android）
- 构建环境：JDK 17（Temurin 便携版）+ Android SDK 37（platform-tools 37.0.1 / platforms android-36+android-37 / build-tools 36.0.0+37.0.0 / emulator 37.2.12）；
  模拟器 AVD `dsh_p2`（Pixel 7 / API 36 / x86_64 / WHPX / headless）；工具链脚本见 `tools/android-env/`
- 真实设备：❌ 本机未连接 Android 真机（无 adb 设备）；所有「Android」证据来自 **模拟器**，真机项明确标注 ⏳

## 0. 结论摘要

**P2 App LAN MVP 已实现并完成可复现验收，但「真机」和真机 Wi-Fi/LAN 场景未验证。**

- ✅ App 代码完成：配对（扫码/手填）、电脑列表与切换、会话列表/新建、聊天/流式/工具卡、发送（queue/steer）/停止、
  历史分页、审批/提问卡、断线重连与 §6.6 恢复、吊销清凭据、深色/字号/简化阴影、无障碍基础、自检页。
- ✅ 协议客户端与 S29 reducer 单测：**155/155**（protocol 53 / chat 65 / store 37），`tsc --noEmit` 0 error。
- ✅ 真实 DSH + 真实 bridge + **App 协议客户端（Node 传输）** 的 host 侧 e2e：**10/10 场景 PASS**
  （smoke、basic、R1、R2、R3、R4、R5、R6、R7、S29），`processErrors=[]`。
- ✅ 真实会话夹具 4 个（含 mid-attempt 重连、截断），reducer 对拍 **10/10 ok**；S29 在真实会话上验证了
  compaction-replace（synthetic）、工具配对、未知事件、截断、跨重连不重不漏、settlement 关联。
- ✅ 3 个技术 spike 有可运行证据：TLS pin+WSS（Node 参考 lab 9/9 + Android 原生模块实测）、Ed25519（真实 Hermes
  CLI 9/9 + Android 原生签名实测）、凭据存储（源码事实 + 模拟器实测）。
- ✅ APK 构建成功（debug，x86_64，61.3 MB）并在 Android 模拟器安装运行；原生 pinned TLS/Ed25519/Keystore 包装、
  配对、握手、会话列表、发送、订阅、reducer、历史分页在模拟器实测通过（详见 §5.3）。
- ⏳ 未验证：**真机**（Doze/后台冻结/卸载清除/Wi-Fi 防火墙/AP 隔离/相机扫码）、release/R8 构建、`expo-camera`
  真实扫码（模拟器无摄像头场景）、压缩（compaction）的真实 capture、tool/result 级截断真实 capture。
- ⚠️ 已知限制：App 的 Android 侧网络证据使用 `adb reverse` 把 bridge loopback 端口映射进模拟器（等价于手机直连
  127.0.0.1）；**不是**真实 Wi-Fi LAN 拓扑。

## 1. 交付范围（实现）

| 组件 | 路径 | 内容 |
|---|---|---|
| App 协议客户端（纯 TS） | `apps/mobile/src/protocol/` | 配对 claim（pinned HTTPS + 绑定证书验签）、challenge/hello 握手、RPC/心跳、订阅（seq 连续、assistant revision/index/end.index 校验）、pending 分发、关闭码决策、自动重连（指数退避+抖动）、§6.6 恢复顺序、send requestId 稳定 outbox；Node 传输 `src/transport/node.ts` 仅测试/e2e 用 |
| S29 聊天 reducer（纯 TS） | `apps/mobile/src/chat/` | 原始 durable 事件 → 消息 DTO：snapshot 重建、surfaceOp append/replace（compaction）、工具配对、未知/截断、assistant 临时流 §6.4 状态机（committed 暂存/step/end 退休/abandoned 丢弃/违规 resync）、history prepend 去重；注入型上下文与 reasoning-only 空气泡过滤 |
| 原生模块（Kotlin Expo Module） | `apps/mobile/modules/dsh-mobile-native/` | `DshMobileNative`：pinned TLS（OkHttp + X509TrustManager 校 SPKI）、pinned WSS（事件回 JS）、设备 Ed25519（BC 1.78.1）+ Android Keystore AES-256-GCM 包装 seed（私钥不出原生）、deviceId 派生、randomBytes |
| App UI | `apps/mobile/App.tsx`、`src/screens/`、`src/ui/`、`src/theme/`、`src/store/` | Hosts/Sessions/Chat/Pair/PendingCenter/Settings 六屏 + Neumorphism 组件；深色/字号/简化阴影；连接横幅；审批/提问卡；自研轻量导航（无 expo-router） |
| 集成装配 | `apps/mobile/src/bootstrap.ts`、`src/selftest.ts` | 依赖容器（native transport/crypto + secure-store + 协议客户端 + reducer 工厂 + 事件 fan-out）；**深链自检协议** `dshmobile://selftest?cfg=<base64url JSON>`，模拟器验收用 |
| 协议包复用 | `packages/mobile-protocol` | wire 类型/签名上下文/QR 编解码/证书；**P2 无协议语义变更**（只加 App 侧实现） |
| e2e / 夹具 | `tools/mobile-e2e/`、`tools/reducer-fixtures/` | 真实 dsh+bridge+AppClient 的 10 个场景 + 2 个 opt-in 捕获场景；4 个真实会话夹具 + 对拍工具 |
| spike 证据 | `docs/archive/reports/p2-spikes.md`、`tools/mobile-spikes/` | TLS pin / Hermes Ed25519 / Keystore / secure-store / SDK58 构建 / local module 的源码与运行证据 |
| 构建/验收脚本 | `tools/android-env/` | SDK/JDK/AVD 引导、build、emulator、模拟器验收 driver（真实 dsh + 深链自检 + logcat 断言） |
| 文档 | `docs/` | 本报告、`p2-spikes.md`、changelog、handoff、facts §K、protocol/security/README/feature-matrix 同步 |

## 2. 验收矩阵（P2 范围）

图例：✅ 通过（证据见括号）｜⏳ 未验证/未做（不得写成已通过）｜模拟器 = Android 模拟器真机运行时；host-e2e = 真实 DSH+bridge + App 协议客户端（Node 传输），**不是** Android。

### 2.1 P2 功能项

| 项 | 状态 | 证据 |
|---|---|---|
| C3 扫码配对（QR：host/port/hostId/hostPubKey/SPKI/pairCode）+ 手填兜底 | ✅ 协议/逻辑 + 模拟器配对实测；⏳ 真机相机扫码 | `pairing.test.mjs`（13 用例：过期/指纹不符/签名不符/手填约束）；模拟器 `pair.claim PASS`（pinned TLS claim + 绑定证书验签，§5.3）；相机扫码 UI 已实现（expo-camera）但模拟器无真实扫码场景 |
| C5/C6 电脑列表/切换、凭据/缓存/流状态按 host 隔离 | ✅ host-e2e R7 + 模拟器 dual-host；⏳ 真机双电脑 | e2e `r7 PASS`（同设备 key 配两 host、switchHost A→B→A、pending/assistant 路由隔离）；模拟器 `dual-host` 场景见 §5.3 |
| S1 会话列表 | ✅ | e2e basic（真实 `session/list`）；模拟器 `session.list PASS`（239 条真实会话） |
| S2 历史分页 | ✅ | 单测 + e2e r1（snapshot/history）；模拟器 `history.paging PASS` |
| S3 实时流式（assistant start/chunk/end + 持久事件） | ✅ | e2e r1（revision 每帧+1、chunk dense、end.index、committed 替换）；真实夹具 mid-attempt 重连（652 chunk dense、文本 parity）；模拟器 assistant 帧校验见 §5.3 |
| S4 发消息（queue/steer） | ✅ | e2e r2；模拟器 `send.accepted PASS`；store 单测（queue vs steer、同 requestId 重试） |
| S5 停止 | ✅ | 单测 + e2e（r1/stop 相关断言）；UI 等 `interaction/closed`，不乐观删卡 |
| S6 新建会话（失败不自动重试） | ✅ | 模拟器 `session.create PASS`；store 单测覆盖失败显式提示/手动重试；协议 §4.4 不自动重试 |
| S7 工具调用卡片基础折叠 | ✅ | reducer 工具配对（真实夹具 s29 1/1、error 状态）；UI ToolCard 默认折叠 |
| S29 reducer/展示契约 | ✅ | 155 单测 + 真实夹具 4 个对拍（10/10 ok）；覆盖 compaction-replace、工具配对、未知、截断、重订阅不重复、mid-attempt baseline；与桌面差异见 §9 |
| A1 审批卡（allowed-once / rejected） | ✅ 协议/UI + 模拟器流程（pending 通道）；⏳ 真机审批竞争 | bridge P1 已验证真实审批；App 模拟器自检覆盖 pending/list、answer 方法；UI 卡片按 `settled/closed-unconfirmed` 区分，不显示假成功 |
| A5 提问卡（open/continued、自定义答案） | ✅ 协议/UI；⏳ 真机 | 同上；App 端按 question/request 的 phase/answerPath 展示，答案 selected label + custom |
| N3 前台/后台自动重连 + §6.6 恢复 | ✅ host-e2e R1 + 模拟器 `reconnect` 场景 | Client 单测 + e2e r1；模拟器 §5.3 |
| G4 深色/字号/无障碍/简化阴影 | ✅ 代码 + tsc/单测；⏳ 视觉走查（真机） | theme 单测；模拟器截图见 §5.3 |
| R1 断网恢复 | ✅ host-e2e + 模拟器 | e2e r1 PASS；真实夹具 r1 + r1-mid-attempt 文本 parity/无重复；模拟器 reconnect 场景 §5.3 |
| R2 发送丢响应 | ✅ | e2e r2 PASS（并发同 requestId 只入队一次、不同内容拒绝） |
| R3 后台/进程退出 | ✅ host-e2e + 模拟器重启/重开 App（后续场景复用同一 deviceId） | e2e r3 PASS；`pending/list` 对账 + 失效解释由 store/UI 单测覆盖 |
| R4 审批竞争 | ✅ host-e2e | e2e r4 PASS（桌面先答 durable settled / 手机先答桌面 cancel / 重复幂等 / 异值 conflict） |
| R5 DSH 重启 | ✅ host-e2e + 模拟器（多次 dsh 重启后 hostBootId 换代仍能配对/连接） | e2e r5 PASS；模拟器 acceptance 每次重启 dsh 后仍 `pair/hello PASS`（hostBootId 不同，generation 递增） |
| R6 吊销（LAN，App 侧清凭据/停重连） | ✅ host-e2e + 模拟器 revoke 场景 | e2e r6 PASS（4001/binding-revoked/pending revoked）；模拟器 revoke 场景 §5.3 |
| R7 LAN 双电脑隔离 | ✅ host-e2e + 模拟器 dual-host | e2e r7 PASS；模拟器 dual-host §5.3；**真机真 Wi-Fi 拓扑 ⏳** |
| 安全：pin 错误拒绝、私钥安全存储、日志无敏感信息、吊销后无操作窗口 | ✅ 逻辑/单测/模拟器正/负向 | Node tls-lab pin 负向（零请求/零升级/零帧）；App：pin 由 native TrustManager 强制（模拟器正向实测）；负向 pin 见 §5.3；日志不含 token/配对码/私钥 |

### 2.2 P1 基线回归（本阶段实测）

| 检查 | 结果 |
|---|---|
| `npx tsc -p tsconfig.base.json --noEmit` | ✅ 0 error |
| `pnpm test:unit`（bridge 单测） | ✅ 26/26 |
| `pnpm probe:bridge`（13 场景，真实 dsh） | ✅ 最终复跑 **13/13 PASS**（2026-10-18T16:29Z，exit 0，端口全部释放）；首次全量运行在机器高负载（SDK 下载/模拟器/Gradle 并行）下曾 11/13（q1-continued/q1-nosub 偶发 `closed-unconfirmed`），隔离重跑与最终复跑均 PASS——见 §6 |
| host-e2e（App 客户端，真实 dsh+bridge） | ✅ 10/10 PASS（runId `2026-10-18T15-51-52-753Z`），`processErrors=[]` |
| mobile 单测 + tsc | ✅ 155/155、tsc 0 |

## 3. 真实进程 / 模拟器 / mock 分界（不得混写）

- **真实进程（✅）**：`dsh --profile web` 真实启动、真实 LLM 回合、真实 `ctx.sessionController`/`$events`/审批；
  bridge 真实 LAN TLS 监听；P2 e2e 用**真实 App 协议客户端代码**（`apps/mobile/src/protocol`）。
- **Android 模拟器（✅）**：`dsh_p2` AVD（API 36, x86_64, WHPX，headless）上安装真实 debug APK，运行真实
  React Native/Hermes/Android Keystore/BouncyCastle/OkHttp 原生模块；bridge 由 host 进程真实提供，模拟器经
  `adb reverse` 访问 `127.0.0.1:<bridgePort>`。
- **模拟/替代（如实）**：
  - host 侧 e2e 的「手机」= Node 传输 + AppClient 代码路径（**不是 Android**）；「桌面端」= 第二个官方 owner 客户端；
  - 模拟器 = Android 真机运行时行为，但**不是真机**：Doze/后台冻结/卸载清除/真实 Wi-Fi/相机扫码未验证；
  - bridge loopback + `adb reverse` 替代真实 LAN IP/防火墙/AP 隔离；
  - compaction 与 tool/result 截断只有 synthetic 夹具（真实 capture 边界见 §6）。
- **mock**：仅单元测试使用 fake bridge/peer 与 synthetic 夹具；核心链路没有以 mock 承载。

## 4. 关键技术裁决（详见 `docs/archive/reports/p2-spikes.md`）

1. **TLS pin+WSS**：RN 0.88 的 JS `fetch`/`WebSocket` 无法自定义 trust store（源码确认），因此自研 Kotlin
   Expo Module：独立 OkHttp client + 自定义 `X509TrustManager` 校验 leaf SPKI SHA-256（两参 `checkServerTrusted`，未使用 Extended 三参回调；OkHttp 不要求 Extended，校验证书链失败即 abort，安全性等价）；pin 不匹配在
   TLS 层 abort（不发送任何设备身份帧）；`hostnameVerifier=true` 仅因 protocol §2.1 明确由 pin+hostPubKey 固定身份。
2. **Ed25519**：Hermes 无 WebCrypto；设备签名与身份由原生模块完成（BouncyCastle 1.78.1，RFC 8032）；
   **Android Keystore 任何 API level 都不支持 Ed25519**（AOSP 源码确认）→ 软件 seed + Keystore AES-256-GCM
   包装，JS 永不接触私钥；`@noble/ed25519` 用于可脱离原生的验签路径（真实 Hermes CLI 向量通过）。
3. **凭据存储**：`expo-secure-store`（AES-256-GCM Keystore 加密 SharedPreferences）存绑定证书/host 列表；
   开启 `configureAndroidBackup:true` 备份排除；设备私钥独立走原生 Keystore 包装。
4. **依赖/构建**：Expo SDK 58（设计文档原写 SDK 55，已同步）；自研轻量导航（不用 expo-router，减少原生依赖）；
   移除 `react-native-safe-area-context`（Windows 260 字符路径限制下其 C++ codegen 不可构建；临时用
   `StatusBar.currentHeight`/固定 bottom inset，⏳ P2+ 恢复）。构建需在**短路径副本**（`D:\m`）+ 更新 ninja 1.13.1
   才能绕过 Windows 路径限制；`tools/android-env/` 记录完整方法。
5. **S29 展示契约**：严格按 protocol.md §6.2.1（`surfaceOp.replace` 删除被替换区间 + 插入摘要 notice）；与桌面
   Chat「保留 append-origin 历史 + compaction 标记」存在产品差异，见 §9；注入型上下文消息（agent-instructions/
   runtime-context/skill-catalog/time-context）不渲染为用户气泡（真实夹具暴露后修正）。
6. **模拟器网络**：bridge 绑 loopback，模拟器经 `adb reverse tcp:<port>` 访问；等价于手机直连，但**不是**真 LAN 拓扑。
7. **可脚本化设备验收**：App 内置 `dshmobile://selftest?cfg=<base64url(JSON)>` 深链自检（basic/reconnect/revoke/
   dual-host），结果同时写屏幕、logcat（`[selftest]`）与 `SUMMARY` 行，host 脚本断言。

## 5. 证据（命令与输出摘要）

### 5.1 代码/单测（host）

```powershell
pnpm install
npx tsc -p tsconfig.base.json --noEmit          # 0 error
pnpm test:unit                                  # 26/26 bridge
pnpm --filter @dsh-mobile/mobile exec tsc --noEmit   # 0 error
node --test apps/mobile/test/*.test.mjs         # 155/155（protocol 53 / chat 65 / store 37）
node tools/reducer-fixtures/verify.mjs tools/reducer-fixtures/samples tools/reducer-fixtures/real
                                                # 10/10 ok, failed=[]（6 synthetic + 4 real）
```

### 5.2 host 侧真实 dsh+bridge e2e（App 协议客户端，Node 传输）

```powershell
node tools/mobile-e2e/run.mjs --port 3998 --bridge-port 3788 --admin-port 3789 `
  --port2 3997 --bridge-port2 3787 --admin-port2 3786 --llm-timeout 420000
# 10/10 PASS, exit 0, runId 2026-10-18T15-51-52-753Z, processErrors=[]
# 场景：smoke basic r2 r1 r3 r4 r5 r6 r7 s29
```

真实夹具（`tools/reducer-fixtures/real/`，无 token/私钥/cookie）：

| 夹具 | bytes | 覆盖 |
|---|---|---|
| `r1-reconnect-mid-stream.json` | 3,711,218 | 断线重连（重连时 attempt 已结算） |
| `r1-mid-attempt-reconnect.json` | 3,960,296 | **mid-attempt 重连**：snapshot2 revision=2/activeAttempt nextIndex=1；652 chunk dense；baseline+live 文本 1096==durable 1096、occurrence=1 |
| `s29-tool-long-text.json` | 4,260,581 | 工具调用 + 长文本（chunk 词汇/流式 vs durable parity） |
| `user-message-truncated.json` | 1,970,369 | frame-level truncated（131,084=128KiB+12） |

### 5.3 Android 模拟器实测（真实 APK + 真实 bridge）

> 命令：`tools/android-env/run-emulator-acceptance.ps1 -Mode <mode> -Apk <debug apk>`
> 证据目录：`.tmp/android-env/acceptance-<mode>/`（`acceptance.log`、`logcat.txt`、`selftest-rows.txt`、`result.json`、`final-screen.png`）

**设备/环境**：AVD `dsh_p2`（Pixel 7 / API 36 / x86_64 / google_apis / `sdk_gphone64_x86_64`，
fingerprint `google/sdk_gphone64_x86_64/emu64xa:16/BE2A.250530.026.F3/13894323:userdebug/dev-keys`）；
APK `dev.dshmobile.app`（debug, x86_64, 61.3 MB, sha256 `D0BF1A10…789988`，minSdk 24 / target 36 / compile 37）。
每次运行前 `pm clear`（干净设备身份 + 空 host 列表）+ 全新 bridge 数据目录；host 脚本用 `adb reverse` 映射 bridge 端口。

| 模式 | 自检 SUMMARY | 关键设备侧证据（logcat `[selftest]`） |
|---|---|---|
| basic | `pass=11 fail=0 skip=0` | `pair.claim PASS`（pinned HTTPS claim + 绑定证书验签）→ `handshake.hello_ok PASS generation=1 hostBootId=hb_… caps=15 tls-pinned` → `tls.pin PASS peer SPKI matched the pinned value` → `session.list PASS 246 sessions` → `session.create PASS` → `session.open PASS cursor=2 records=3` → `send.accepted` → `assistant.stream PASS frames=54 types=start,chunk…,end` → `assistant.revision PASS 每帧+1=true end=true` → `reducer.no_duplicate PASS assistant marker count=1` → `history.paging PASS` |
| reconnect（R1） | `pass=14 fail=0 skip=0` | `assistant.first_frame PASS` → 主动断开 socket（`dropping the socket mid-stream`）→ `resync required: reconnected` → `reconnect.ready PASS` → `reconnect.snapshot PASS cursor=21 records=22` → `r1.final_message PASS count=1` → `r1.no_duplicate PASS assistant marker count=1` → `assistant.state_rebuilt PASS streaming=none` → `history.paging PASS`（**模拟器运行时 R1 通过**） |
| revoke（R6 App 侧） | `pass=7 fail=0 skip=1` | `phase=revoked`；bridge 侧 `binding/revoked` → `server bye: code=4001 reason=revoked` → 客户端 teardown 并停止自动重连（skip 仅为「等待电脑端吊销」的提示行） |
| dual-host（R7） | `pass=16 fail=0 skip=0` | host2 `pair.claim PASS`（hostId/binding/fp 与 host1 均不同）→ `r7.switch_to_host2 PASS phase=ready` → `r7.host2_list PASS` → `r7.pending_isolated PASS revision=0 items=0` → `dual_host.create2 PASS` → `r7.switch_back PASS phase=ready` → `r7.reopen_host1 PASS host1 items=2 cursor=26` → `history.paging PASS`（两 bridge 共享同一 DSH_HOME，故不断言 session 列表互斥） |
| pin-negative（安全红线） | 预期失败：`ok=true`（`pinRejected=true, bindingCount=0, claimReachedBridge=false`） | 配对 URI 的 `fp` 最后一位翻转 → App 报 `TLS 证书指纹不匹配：可能连接到了错误的电脑或被劫持`（TLS 层中止）；bridge 侧 **0 binding、未收到 claim**，即**未发送任何设备身份帧** |

其他设备证据：
- 5 轮独立 bridge 进程（不同 hostBootId/证书）重复 basic/revoke/dual-host/reconnect/pin-negative，原生 pinned TLS/WSS/Ed25519 均 PASS（可重复性）。
- App 正常启动 UI 渲染实测（截图 `.tmp/android-env/shots/ui-home.png`、各模式 `final-screen.png`）：Neumorphism 组件、中文文案、
  「我的电脑」空态/设置页均正常；模拟器 system launcher 在 headless+软件渲染下偶发 “Pixel Launcher isn't responding”
  ANR 对话框（**与 App 无关，App 无 FATAL EXCEPTION**），不影响验收结论。
- 卸载→新 deviceId→重配对、Doze/后台冻结、真实 Wi-Fi、相机扫码、release/R8 未在本轮执行（⏳，见 §6）。
- 已知一个良性日志：revoke bye 后 ~7ms 出现 `websocket send queue is full or the socket is closed`
  （服务端已 4001、客户端仍在 close 事件前发送一帧），不影响状态机与结论；已在 native README 记录。

### 5.4 技术 spike 证据

```powershell
node tools/mobile-spikes/tls/pin-lab.mjs        # PASS 9/9（错误 pin：0 HTTP/0 upgrade/0 帧）
node tools/mobile-spikes/static/check-rn-and-build-facts.mjs  # PASS 18/18（RN/Expo 源码事实）
node tools/mobile-spikes/hermes/run-hermes-spike.mjs          # PASS 9/9（真实 Hermes CLI + RFC8032/§3.3.4 向量）
# 报告：tools/mobile-spikes/out/{pin-lab-report,static-evidence-report,hermes-ed25519-report}.json
```

## 6. 未验证 / 已知风险（⏳）

- **真机**（Android 真机未连接）：Doze/后台冻结与恢复、卸载后 Keystore seed 销毁→重新配对、真实 Wi-Fi LAN
  （防火墙/AP 隔离/证书 SAN 用 LAN IP）、相机真实扫码、ROM 差异、release/R8 混淆构建。
- **P1 基线 flake（已在最终复跑消除）**：`probe:bridge` 的 q1-continued/q1-nosub 在机器高负载（SDK 下载/模拟器/
  Gradle 并行）下偶发 `closed-unconfirmed`（真实 LLM 回合变慢触发 bridge 固定宽限窗口）；隔离重跑与最终复跑（13/13 PASS）
  均通过。P2 未改 bridge；该 flake 属环境时序，已在 `tools/mobile-e2e/README.md` 与本节如实记录。
- **S29 真实覆盖边界**：compaction 与 tool/result 级截断无法从 mobile/v1 真实触发（synthetic 覆盖 reducer 路径；
  user-message 帧级截断已真实覆盖）。如需真实版本需 e2e 临时启用 minimal preset/terminal 或桌面端造会话。
- **与桌面 transcript 差异**：compaction 后手机按 §6.2.1 收起被替换消息并显示 summary notice；桌面保留历史+标记。
- **safe-area**：因 Windows 构建移除 `react-native-safe-area-context`，顶部用 `StatusBar.currentHeight`、底部固定
  inset；真机刘海/手势导航适配 ⏳。
- **bridge 侧未变**：P1 已声明的限制仍然有效（timed attachWait、legacy 投影、bridge 重启恢复 pending、审计、
  admin 鉴权、host/TLS 私钥文件存储等）；P2 未扩展 bridge 协议语义。
- **模拟器网络**：`adb reverse` 等价 loopback，非真实 LAN；R7 的「两台电脑」在模拟器上是同机两组 bridge 端口。
- **性能**：未做长会话/高频 token/大列表压力测试；Hermes v1 设备运行时由模拟器覆盖（CLI 证据另见 spike）。

## 7. 复现与运行手册

```powershell
# 1) 依赖 + 基线
pnpm install
npx tsc -p tsconfig.base.json --noEmit
pnpm test:unit                       # 26/26
node --test apps/mobile/test/*.test.mjs   # 155/155
pnpm probe:bridge                    # P1 回归（13 场景；高负载下 q1-* 可能 flake，见 §6/§7）

# 2) host 侧 P2 e2e（App 客户端，真实 dsh+bridge）
node tools/mobile-e2e/run.mjs --port 3998 --bridge-port 3788 --admin-port 3789 `
  --port2 3997 --bridge-port2 3787 --admin-port2 3786 --llm-timeout 420000

# 3) Android 构建（首次需安装 SDK/JDK/AVD）
pwsh -File tools/android-env/setup-android-sdk.ps1
pwsh -File tools/android-env/build-android.ps1        # 见 §9 的 Windows 短路径说明
pwsh -File tools/android-env/start-emulator.ps1

# 4) 模拟器验收（真实 bridge + 深链自检）
pwsh -File tools/android-env/run-emulator-acceptance.ps1 -Mode basic `
  -Apk '<short-path>\apps\mobile\android\app\build\outputs\apk\debug\app-debug.apk'
# 之后 -Mode reconnect / revoke / dual-host
```

最终复跑记录（收尾，2026-10-18/19）：

| 检查 | 命令 | 结果 |
|---|---|---|
| 根类型检查 | `npx tsc -p tsconfig.base.json --noEmit` | ✅ 0 error |
| bridge 单测 | `pnpm test:unit` | ✅ 26/26 |
| P1 回归 | `pnpm probe:bridge` | ✅ **13/13 PASS**（exit 0；端口 3999/3780/3781 已释放） |
| App 类型检查 | `pnpm --filter @dsh-mobile/mobile exec tsc --noEmit` | ✅ 0 error |
| App 单测 | `node --test apps/mobile/test/*.test.mjs` | ✅ 155/155 |
| 夹具对拍 | `node tools/reducer-fixtures/verify.mjs tools/reducer-fixtures/samples tools/reducer-fixtures/real` | ✅ 10/10 ok（4 real 夹具在本地 `.tmp`/工作区，按 .gitignore 不提交） |
| host e2e | `node tools/mobile-e2e/run.mjs …` | ✅ 10/10 PASS，`processErrors=[]` |
| 模拟器验收 | `run-emulator-acceptance.ps1 -Mode basic/reconnect/revoke/dual-host/pin-negative` | ✅ 全部 PASS（见 §5.3） |

## 8. 清理与后台进程

收尾时复核（2026-10-19 00:35 Asia/Shanghai）：

- 模拟器：`qemu-system-x86_64-headless` / `emulator` 已停止；adb 设备表无残留。
- Metro（debug APK 用）：`expo start` 已停止，`8081` 无监听。
- 真实 dsh/bridge/admin：`3999/3780/3781` 与 e2e/验收备用端口（`3998/3788/3789/3997/3787/3786`）**全部 released**
  （probe 与 acceptance 的 cleanup 断言 + 收尾 `Get-NetTCPConnection` 复核均无监听）。
- Gradle daemon 已 stop；临时短路径构建副本 `D:\m` 已删除（APK 证据保存在 `.tmp/android-env/app-debug.apk`，
  `.tmp/` 与真实夹具不入 git）；无 subst 盘映射残留；无 wrangler/probe 残留。
- 未终止用户自己正在运行的 DSH Web（127.0.0.1:3080，非本任务进程）。
- 证据保留在 .tmp/（git-ignored）：`android-env/`（构建/模拟器/验收日志与截图、APK）、`mobile-e2e/`、`bridge-probe/`
  （P1 回归）、`reducer-fixtures/real/`（真实会话夹具，~14MB）。

## 9. 与文档的差异与同步

| 文档 | 变更 | 依据 |
|---|---|---|
| `docs/archive/design/native-mobile-remote-design.md` §5.1 | Expo SDK 55→**58**（RN 0.88 / React 19.3） | 实现采用当前稳定版；SDK 55 为设计时目标 |
| `docs/shared/implementation-facts.md` §K | 新增 P2 平台事实（RN TLS 限制、Hermes/Ed25519、Keystore 不支持 Ed25519、secure-store、SDK58 构建、模拟器网络、Gradle 代理） | `docs/archive/reports/p2-spikes.md` 与本地构建/模拟器实测 |
| `docs/archive/design/security-v1-draft.md` §5.1/§11/§17.3 | 设备签名落地为「原生软件 Ed25519 + Keystore AES-GCM 包装」；**不得宣称硬件密钥**；备份排除 | spike 源码证据 + 模拟器实测 |
| `docs/shared/protocol.md` §2.1/§3.1 | 补充 Android 原生 pin 实现与私钥存储实现口径；wire 无变化 | 同上 |
| `docs/archive/design/mobile-ui-style.md` §6 | safe-area-context 暂移除（Windows 构建），临时 inset 方案 | 构建实测（见 §4.4） |
| `README.md` / `docs/archive/design/feature-matrix.md` | P2 进度与链接更新 | 本报告 |
| S29 compaction 差异 | 见 §6；协议文字未改（按 §6.2.1 实现） | 产品决策：保持协议一致，差异记录 |

## 10. 变更清单（摘要）

- 新增 `apps/mobile/**`（Expo App、协议客户端、reducer、原生模块、bootstrap/selftest、UI/主题/store）；
- 新增 `tools/mobile-e2e/**`、`tools/reducer-fixtures/**`、`tools/mobile-spikes/**`、`tools/android-env/**`；
- 新增 `docs/archive/reports/p2-spikes.md`、本报告、handoff 条目；`docs/shared/implementation-facts.md` §K；protocol/security/design/README/feature-matrix 同步；
- 依赖变更：`apps/mobile` 新增 expo 58.0.14/react-native 0.88.0/react 19.3.0、expo-camera/secure-store/crypto、zustand、
  @noble/ed25519+hashes；**移除** react-native-safe-area-context（Windows 构建）；根依赖未变（ws/selfsigned）。