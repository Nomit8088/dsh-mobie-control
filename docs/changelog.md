# 变更记录（追加式）

> 规则：每个可运行里程碑追加一条，不覆盖历史。日期用 Asia/Shanghai；commit 为代码/文档实际提交。
> 行为变更写「改了什么能力/语义」，不是文件清单；文档同步写清「改了哪个结论、依据是什么」；
> 与既有文档冲突时先按 DSH 源码/实测修正文档，再在此记录，禁止静默偏离。

---
---

---

## 2026-10-19 · 移动端控制界面重构为 ChatGPT / Codex 手机版风格

- 日期：2026-10-19（Asia/Shanghai）
- 范围：`apps/mobile` 前端与视觉；**无 wire 协议变化**，无 bridge/网关变更
- 触发：用户指出「前端和 UI 展示逻辑太丑」，要求按 ChatGPT 手机版（截图）重构，且明确**不做聊天部分**，只做「手机控制」

### 行为与结构变更

- **单一控制首页**：新增 `screens/CodexControlScreen.tsx`，把原「我的电脑 + 会话列表」两页合并为
  截图里的单屏结构——顶栏（菜单 / "Codex" + chevron / 搜索）、横向设备芯片、
  离线「无法连接 · 主机名」列表、在线「待处理 / 会话」feed、底部悬浮输入胶囊。
- **新增控件包** `src/ui/codex/`：`palette.ts`（纯色板，Node 与 RN 共用）、`tokens.ts`（`useCodexColors`）、
  `icons.tsx`（View 现画的线性图标，无字体依赖）、`Primitives.tsx`、`AppBar.tsx`、`Composer.tsx`、`Sheet.tsx`、
  `view-model.ts`（可单测的展示决策）。
- **侧栏与弹层**：菜单抽屉（电脑列表 / 审批中心 / 设置 / 刷新 / 断开）、标题切换、「+」快速操作、
  麦克风快捷控制，全部为纯平底部弹层（24dp 圆角 + grabber + hairline 行）。
- **指令下发**：底部胶囊默认为「问问 Codex」；有文字时变发送箭头，走 `session/steer`；
  未选中会话时自动新建或挂到最近会话后再投递。
- **导航收敛**：`openSession` 在控制页上改为 `replaceTop`，切换会话不再堆栈（Back 不会出现"点了没反应"）。

### 视觉变更

- 弃用新拟物皮肤：`theme/neumorphism.ts` 色板改为中性灰阶，`surfaceStyle()` 改为
  「纯色 + 1px 描边」，不再产生任何阴影；`NeuSheet` / `NeuInput` / `NeuSegmented` / `NeuSwitch`
  同步去掉立体感。`Neu*` 命名保留以兼容既有组件与测试。
- 深色为默认（`app.json` 启动页与 `ThemeProvider` 默认值），浅色主题映射同一套角色色。
- 删除 `screens/HostsScreen.tsx`、`screens/SessionsScreen.tsx`、`screens/ChatScreen.tsx`、
  `ui/neu/NeuBubble.tsx`、`ui/components/ToolCard.tsx`（聊天阅读面不再属于本产品范围）。

### 测试与工具

- 新增 `apps/mobile/test/ui.codex-view-model.test.mjs`（7 例）：芯片状态映射、设备芯片构建、
  会话搜索、空态文案、composer 占位、运行计数、目录缩写。
- `apps/mobile/test/store.app.test.mjs` 增加「切换会话不堆栈」用例（22 例全过）。
- 新增 `tools/ui-preview/render.mjs`：直接用 `palette.ts` 生成 1200x2670 设计稿尺寸的 HTML 预览，
  没有模拟器时也能逐项对照截图；输出目录已 gitignore。
- 同步新增 `docs/mobile-ui-chatgpt-style.md`，并把 `docs/mobile-ui-style.md` 标记为已弃用。


## 2026-10-19 · P3 部署形态改为自托管 Gateway（Node.js + SQLite，纯公网 IP + 自签 pin）

- 日期：2026-10-19（Asia/Shanghai）
- 范围：**docs 与 README**；**无代码变更**，无 wire 语义变化
- 触发：P3 方案讨论定稿——**一次绑定后按在线状态选电脑，不再扫码**；用户提供自有服务器并明确不用域名、不用 Quick Tunnel

### 决策变更（文档层面）

- **P3 Gateway 主方案由 Cloudflare Workers + DO 改为自托管 Node.js + SQLite**；Cloudflare 降为备选。
- **不使用 Quick Tunnel**：临时域名每次重建都变，手机无法稳定找到电脑；要补齐需再加地址登记服务，复杂度更高。
- **不使用域名**：端点固定为 `wss://<gateway-ip>:8443`；TLS 采用**自签证书 + SPKI pin**。
  依据：Let's Encrypt IP 证书自 2026-01 起可用，但**有效期仅 160 小时**，续期运维成本高
  （<https://letsencrypt.org/2026/01/15/6day-and-ip-general-availability>）。
- **端口 8443 独立监听**，不改动服务器现有 443/Caddy（`timonstack.cloud`）业务。
- **凭据模型**：原「短期 JWT + refresh 轮换」改为 **session token（默认 12h）+ 设备签名续期**；
  `relay/hello` 字段由 `jwt` 改为 `sessionToken`，其余帧名与语义不变。
- **安全状态权威**：由「DO 单事务 + D1 单调投影」简化为**同一 SQLite 事务**。

### 新增验收门

- **R9 免重扫**：电脑重启、DSH 重启、App 重启、Wi-Fi↔4G 切换、电脑换局域网后，均不需要重新扫码。
- **R6-gw / R7-gw / R8-gw**：网关侧吊销、多电脑隔离、网关重启与 uplink 重连。

### 服务器实测结论（只读采集，未改动服务器）

以 `ubuntu` 账户 SSH 只读检查（未部署、未改配置；密码不入库）：

| 项 | 实测 |
|---|---|
| 系统/内核 | Ubuntu 24.04.4 LTS / 6.8.0-124 x86_64 |
| CPU / 内存 | 4 vCPU / 3.6 GiB（可用约 2.3 GiB） |
| 磁盘 | 59 GB，可用 23 GB |
| 运行时 | Node.js 22.23.1、Docker 29.6.2、Caddy 2.11.4 |
| 端口 | 22 / 80 / 443 已占用（Caddy）；**8443 空闲** |
| 防火墙 | UFW active；放行 22/80/443/18000，**8443 待放行** |
| 现有容器 | xiaozhi-esp32-server、redink-web、redink-worker、mysql |
| 网卡出流量 | 46 天累计 3.73 GB ≈ **2.5 GB/月** |
| 负载 | 0.09 / 0.04 / 0.01 |

**容量评估**：腾讯云轻量**流量包只计出流量**（<https://cloud.tencent.com/document/product/1207/44368>）。
按文本流式 5 KB/s 估算，重度使用（8 小时/天）约 **4.4 GB/月**，加现有基线仍在个位数 GB，相对 500 GB 余量充足；
**5 Mbps 峰值带宽**是真正约束，且与现有语音容器共享，需实测。

### 文档同步

- **新增** `docs/p3-selfhost-gateway.md`：决策表、部署环境实测、组件模型、寻址与身份、连接流程、数据模型、
  presence/重连/幂等、吊销、容量与流量预算、安全、运维、分期、待验证。
- `docs/protocol.md`：§1.3/§2.1/§2.7/§3.3.1/§8.1/§10.6/§12 的传输、凭据、吊销权威表述按新方案修订；
  `relay/hello` 字段名改为 `sessionToken`。
- `docs/security.md`：§1/§2/§4.2/§6.3/§7/§9.3/§9.4/§12/§13 的托管方、存储分工、证书校验表述改为自托管主方案，
  Cloudflare 段落标注为备选。
- `docs/native-mobile-remote-design.md`：§0/§4.1/§4.8/§6/§7.1/§7.3/§8 的部署、分期、风险条目同步；
  新增 R9 与 R8-gw 口径。
- `docs/feature-matrix.md`：C4/C13/E3/E4b/R8 与 P3 里程碑描述同步。
- `README.md`：架构图、认证、Gateway、进度与文档索引同步。

### 兼容 / 迁移

- **无代码与数据迁移**：P3 尚未实现，本次只改设计与文档。
- P1/P2 的 LAN 路径、`mobile/v1` 业务帧、bridge 行为**均不受影响**。
- 服务器侧**尚未做任何变更**（未放行 8443、未部署服务、未生成证书）。

### 未验证（不得写成已实现）

- 蜂窝/公司网络到该服务器的实际 RTT 与丢包；
- 5 Mbps 与现有语音容器共存时的可用带宽；
- 自签 + pin 在 Android 公网场景的握手成功率（P2 仅验证 LAN）；
- SQLite 在长连接高频小写入下的写放大；
- 云厂商安全组是否与 UFW 形成双层限制。

---

## 2026-10-18 · P2 Android App LAN MVP（Expo/RN 客户端 + S29 reducer + 原生 pinned TLS/Ed25519 模块）

- 日期：2026-10-18（收尾至 2026-10-19 凌晨）
- 范围：**apps/mobile（新增 App）+ tools（e2e/fixtures/spikes/android-env）+ docs**；
  `packages/mobile-protocol` 与 `packages/dsh-mobile-bridge` 的 **wire 语义未变**（只复用 P1 协议与 bridge）
- commit：`f2a9842`（代码/工具）；本文档所在 docs 提交见 `git log -1 -- docs/changelog.md`
- 触发：P2 里程碑（Android App LAN MVP，只走 bridge `mobile/v1`；不做 Gateway/推送/账号/E2EE/多用户）
- 基线：P1 已验收提交 `8ee0c3d`/`75279a0`；本机 DSH `0.2.1-rc.2`、Node `v24.18.0`、pnpm `11.7.0`、Windows 11 x64

### 行为变更（P2 新增能力）

- **Android App（Expo SDK 58 / RN 0.88 / Hermes v1 / New Architecture）**：扫码（expo-camera）+ 手填配对、
  电脑列表/切换（凭据/缓存/pending/assistant 按 host 分区）、会话列表/新建（不自动重试）、聊天流式（assistant
  start/chunk/end + 持久事件）、工具卡折叠、发送（queue/steer，同 requestId 重试）/停止、历史分页、审批/提问卡
  （settled/closed-unconfirmed/revoked 区分，不显示假成功）、断线自动重连 + §6.6 恢复、吊销清凭据/停重连、
  深色/字号/简化阴影/无障碍基础（自研轻量导航，无 expo-router）。
- **纯 TS 协议客户端**（`apps/mobile/src/protocol`）：pinned HTTPS claim + 绑定证书验签、challenge/hello
  设备签名、RPC/心跳、订阅 seq 连续性与 assistant revision/index/end.index 校验→rebaseline、pending 分发、
  close-code 决策表、指数退避重连、§6.6 恢复顺序、send requestId 稳定 outbox；Node 传输仅供测试/e2e。
- **S29 聊天 reducer**（`apps/mobile/src/chat`）：snapshot 重建、`surfaceOp` append/replace（compaction 删除
  被替换区间 + notice）、工具 call/result 配对、未知/截断保留、assistant §6.4 状态机（committed 暂存→step/end
  退休、abandoned 丢弃、违规 resync）、history prepend 去重；按真实夹具修正：注入型上下文消息不渲染为用户气泡、
  reasoning-only 不产生空气泡。
- **原生模块 `DshMobileNative`**（Kotlin Expo Module）：OkHttp + 自定义 `X509TrustManager` 的
  **SPKI pinned TLS/WSS**（pin 失败在 TLS 层中止、不发身份帧）；设备 Ed25519（BouncyCastle 1.78.1）在原生签名，
  seed 用 Android Keystore AES-256-GCM 包装，**私钥不出原生安全存储**。
- **设备验收自检**：App 内置 `dshmobile://selftest?cfg=<base64url JSON>`（basic/reconnect/revoke/dual-host/
  pin-negative），结果写屏幕 + logcat `[selftest] SUMMARY`；host 脚本 `tools/android-env/run-emulator-acceptance.ps1`
  自动起真实 dsh+bridge、安装 APK、断言并清理。

### 验证结果（2026-10-18 最终）

- 单测/类型：根 `tsc` 0 error；bridge `pnpm test:unit` 26/26；App `tsc` 0 error、`node --test apps/mobile/test/*.test.mjs` **155/155**。
- host e2e（真实 dsh+bridge + App 协议客户端 Node 传输）：**10/10 PASS**（smoke/basic/R1/R2/R3/R4/R5/R6/R7/S29），`processErrors=[]`。
- S29 真实夹具：4 个（含 mid-attempt 重连、user-message 帧级截断），`verify.mjs` **10/10 ok**；
  `chat.fixtures` 24/24 PASS（真实夹具按 .gitignore 不提交，可本地重抓）。
- **Android 模拟器**（AVD `dsh_p2` API 36 x86_64，真实 APK `dev.dshmobile.app`，真实 bridge）：
  basic 11/0、reconnect 14/0（R1 断流重连、final 不重复）、revoke 7/0（4001/停止重连）、dual-host 16/0（R7）、
  pin-negative `ok=true`（pin 拒绝、bridge 0 binding/未收到 claim）。证据 `.tmp/android-env/acceptance-*/`。
- P1 回归 `pnpm probe:bridge`：**13/13 PASS**（最终复跑；高负载期曾出现 q1-* 偶发 closed-unconfirmed，见 p2-report §6）。

### 文档同步（先按实测改文档）

- 新增 `docs/p2-report.md`（逐项 PASS/FAIL/未做，真实进程/模拟器/mock 分界、风险）与 `docs/p2-spikes.md`
  （TLS pin / Hermes Ed25519 / Keystore / secure-store / SDK58 构建，含 24 个来源与本地证据）。
- `docs/implementation-facts.md` 新增 §K（P2 平台事实：RN TLS 限制、Hermes/Ed25519、**Android Keystore 不支持
  Ed25519**、secure-store、SDK58 构建、模拟器 `adb reverse` 网络口径、Gradle 代理）；K6 已按模拟器实测标记。
- `docs/security.md` §5.1/§11/§17.3：设备签名落地为「原生软件 Ed25519 + Keystore AES-GCM 包装」，
  **明确不得宣称硬件密钥**；备份排除、私钥不出原生。
- `docs/protocol.md` §2.1/§3.1：补 Android 原生 pin 实现与私钥存储口径（wire 无变化）。
- `docs/native-mobile-remote-design.md` §5.1：Expo SDK 55→**58**（RN 0.88/React 19.3）；`docs/mobile-ui-style.md`
  记录 safe-area-context 因 Windows 构建移除的临时方案（⏳ 真机 safe-area）。
- `README.md`/`docs/feature-matrix.md`：P2 进度、命令、R1–R7 状态与链接更新；handoff 索引新增 P2 条目。
- **与桌面 transcript 的已知差异**：mobile/v1 §6.2.1 的 `surfaceOp.replace` 会收起被替换消息并显示 summary notice，
  桌面 Chat 保留 append-origin 历史 + compaction 标记；P2 按协议实现，差异记录于 p2-report §6/§9，未改协议语义。

### 兼容 / 迁移

- **协议兼容**：mobile/v1 wire/错误码/签名上下文/QR 载荷无变化；P1 bridge 与 probe 原样可用（13/13 回归）。
- **依赖**：`apps/mobile` 新增 expo 58.0.14/react-native 0.88.0/react 19.3.0、expo-camera/secure-store/crypto、
  zustand、@noble/ed25519+hashes；移除 `react-native-safe-area-context`（Windows 构建长路径限制，见
  `tools/android-env/README.md`）。根依赖未变。
- **本机构建要求**：JDK 17 + Android SDK 37（compileSdk 37/build-tools 37）+ 短路径副本（`D:\m` 类）+ ninja 1.13.1；
  `tools/android-env/` 提供引导/构建/模拟器/验收脚本，Windows 260 字符限制与 Gradle 代理问题已记录。
- **数据/隐私**：真实会话夹具（multi-MB，含真实会话 payload）不入 git（`.gitignore`），只提交 synthetic 夹具与抓取工具；
  `.tmp/` 证据与日志不入 git；代码/文档不含 token/配对码/私钥。

### 验证命令与结果（复现见 p2-report §7）

```powershell
npx tsc -p tsconfig.base.json --noEmit           # 0 error
pnpm test:unit                                   # 26/26
node --test apps/mobile/test/*.test.mjs          # 155/155
pnpm probe:bridge                                # 13/13 PASS（最终复跑）
node tools/mobile-e2e/run.mjs --port 3998 --bridge-port 3788 --admin-port 3789 `
  --port2 3997 --bridge-port2 3787 --admin-port2 3786 --llm-timeout 420000   # 10/10 PASS
pwsh -File tools/android-env/run-emulator-acceptance.ps1 -Mode basic -Apk <debug apk>
```

---

## 2026-10-18 · P1 文档准确性修复（验收"有条件通过"项）+ 测试覆盖补强

- 日期：2026-10-18
- 范围：**docs / probe / bridge(test)**（无产品行为变更，除 rate-limit 桶缺陷外）
- commit：`8ee0c3d`（测试/探针/脚本 + pairing 限速桶修复）；本文档所在 docs 提交见 `git log -1 -- docs/changelog.md`。
- 触发：独立验收最终判定「P1 实现通过；文档有条件通过」，列出过期标记、过度声称、报告数字、测试覆盖缺口。

### 行为变更

- **修复配对失败限速桶缺陷**：失败计数按来源 IP 累积，但成功 claim 只清空 deviceId 键 → 5 次失败后同一 IP
  的后续**合法** claim 也会被 `auth/pairing-rate-limited` 拒绝。新增提交的压测脚本（双设备 100 轮）复现后
  修复为成功 claim 清零来源 IP，并加单测锁定（`pairing.test.mjs`）。
- 新增 **7 个单元测试**（共 26）：配对过期 / 限速 / 成功清零；session seq 缺口 → `sub_end resync-required`
  （且缺口事件不转发）；`REPLY_QUEUED` → `interaction/conflict`；cancel→`closed-unconfirmed` 宽限。
- probe 新增两个**正式场景**：`q1-nosub`（无 session 订阅时提问靠投影轮询迁移/结算）、`device-revoke`
  （device 级吊销：记录/帧 authEpoch/4001/重连/其他设备）。probe 共 **13 个场景**。
- 新增仓库内压测脚本 `tools/bridge-probe/stress-pairing-race.mjs`（`pnpm stress:pairing`），替代不可复现的
  `.tmp` 临时脚本；owner-client-lab 去除硬编码 `C:\Users\nomit` fallback。

### 文档同步（对应验收反馈逐条）

- 过期标记：protocol §2.1 P1 TLS 行、§5.3 content 映射、§7.3 answers 映射、§7.4 REPLY_QUEUED、
  implementation-facts §H4 owner 客户端、feature-matrix A6 全部改为 ✅（并指向 P1 报告/测试）。
- 过度声称：protocol §11.1 #6 的「限速/过期单测」与 #8 的「seq 缺口单测」现由真实测试文件支撑；
  security §15 #4/#10 明确测试来源，并把 cancel→closed-unconfirmed 标注为**单测覆盖**（probe 只覆盖 durable settled 方向）；
  §11.1 #3 与 §7.4 的 REPLY_QUEUED 说法统一（单测覆盖，probe 不构造）。
- 报告数字：p1-bridge-report 修正时间戳双 Z；basic 会话数/r1 assistant 帧数改为「随环境变化 + 历史/本轮实际值」，
  不再是旧运行数据；补充 13/13 场景与最终运行窗口。
- changelog 旧条目中的 `.tmp` 压测脚本引用改为仓库内 `pnpm stress:pairing`。

### 兼容 / 迁移

- 无协议字段/配置变更；仅测试、脚本与文档。配对限速修复使合法 claim 不再被历史失败误伤。
- `pnpm test:unit` 用例数从 19 增至 26；probe 场景从 11 增至 13。

### 验证命令与实际结果

```powershell
npx tsc -p tsconfig.base.json --noEmit       # PASS
pnpm test:unit                               # 26/26 PASS
pnpm stress:pairing                          # same-device 100×2 / 100×8 + two-device 100：failures=0
pnpm probe:bridge                            # 13/13 场景 PASS，exit 0（2026-10-18T15:10:17.871Z–15:11:37.988Z）
```

- 证据：`.tmp/bridge-probe/`（token 已脱敏）、[p1-bridge-report.md](./p1-bridge-report.md)、[handoff](./handoff/2026-10-18-p1-doc-accuracy.md)。


---

## 2026-10-18 · P1 验收反馈修复（Blocking 1–3 + probe 断言/文档同步）

- 日期：2026-10-18
- 范围：**protocol / bridge / probe / docs**
- commit：`b3bc278`（代码+测试+验收工具）；本文档所在 docs 提交见 `git log -1 -- docs/changelog.md`。
- 触发：独立验收会话按 design §7.1 / protocol §11 复验 P1，提出 3 个 blocking 与 probe 断言、文档问题。

### 行为变更（修复）

- **提问结算（Blocking 1）**：bridge 现在对 open / continued 提问都做 durable 结算，不再只写 `submitted`：
  - 新增证据源：会话事件 `tool/result`（`pending:true` → open→continued 迁移；`answers` → settled）、`userQuestions` 投影轮询（1.5s，作为无订阅/桌面作答的兜底）、`user/message` 的 `source.kind="user-question-reply"`（continued 回答的持久证据）；
  - `question/respond` 前置路径复核：`phase=continued` 时走 `ctx.userQuestions.answer`，返回 `queued`，待 durable 证据后升级 `settled`；
  - settled/closed 后从 `pending/list` 移除；`interaction/closed{reason:"settled", outcome:{value:{answers:[...]}}}`；
  - timed 提问的 `open→continued` 迁移使用**同一 pendingId** 重新广播 `question/request{phase:"continued", answerPath:"answer"}`；
  - 宽限：open/continued 答复后若 12s/20s 内无 durable 证据则 `closed-unconfirmed`（不伪造 settled）。
- **配对并发原子性（Blocking 2）**：`PairingManager.claim` 串行化（per-manager 队列）+ 两阶段事务：
  - `available→claiming` 在同一 store 事务内写 `claimId/devicePubKey/bindingId`（**预留 bindingId**）；
  - 签名在事务外进行，`claiming→claimed` 再在事务内复核 `state/devicePubKey/bindingId` 并只创建一条 binding；
  - 并发同设备：全部返回同一个 `bindingId`/同一证书（`duplicate:true`）；并发不同设备：仅一个成功，另一个 `auth/pairing-code-used|invalid`；
  - 崩溃恢复：claiming 阶段已有预留 bindingId，重试续签同一 binding。
- **吊销闭环（Blocking 3）**：补齐 protocol §8.5 P1 条件：
  - **逐请求检查**：每个 `req` 分发前校验 binding 存在/未吊销/device 未吊销/`authEpoch` 严格相等（新 `checkConnectionAuthorization`），失败返回 auth 错误并关闭（4001/4003）；审批/提问答复在吊销后返回 `interaction/revoked`；
  - **pending 撤销**：吊销 binding/device 时，已由该设备答复的 pending 全局关闭 `interaction/closed{reason:"revoked"}`；其余 live pending 只向被吊销设备的连接发 `interaction/closed{reason:"revoked"}`，不影响其他设备；
  - **帧字段**：`binding/revoked` 新增必需 `authEpoch`（吊销后的新版本）；
  - **诊断**：loopback admin `POST /admin/revoke` 新增 `closeConnections:false`（仅用于确定性地验证逐请求检查；不跳过吊销，下一请求仍拒绝）。
- **验收工具修正**：probe 新增 q1-open、q1-continued、pair-race、multi-device 场景；R1/R3/R4/R6 断言改为可失败条件（raw 计数、cursor 边界、eventId 映射、精确错误码、settled 必达）；evidence 全量脱敏（token 不再写入日志）；probe 临时实例把 shipped `standard` preset 的 `tool-ask-user` 覆盖为 `mode: timed` 以真实触发 timed 提问；新增 `pnpm test:unit`（19 个用例：并发配对、握手/伪造签名/epoch、提问结算/continued、吊销撤销、逐请求授权）。
- **安全**：不再在启动日志打印配对码/配对 URI（只提示从 loopback admin 读取）；恢复 `tools/owner-client-lab` 与 `tools/tls-lab` 验证工具，修正文档引用。

### 协议字段/错误码/状态机（新增或明确）

- 提问：`question/request.phase` 现在会真实从 `open` 迁移到 `continued`（同一个 pendingId）；`question/respond` 的 `settleState` 区分 `queued`（continued 已入队）与 `settled`（durable）；结算 `outcome.value={answers:[...]}`。
- 错误码：新增使用 `interaction/revoked`（吊销后的答复/已关闭 pending）；逐请求 auth 失败使用 `auth/unknown-binding|auth/binding-revoked|auth/epoch-mismatch`。
- `binding/revoked` 帧增加 `authEpoch:number`（协议 §8.6 既有示例的落地）。
- 管理面：`/admin/debug` 的 pending 项新增 `eventId/callId/phase/answerPath`（loopback 诊断，用于 eventId 映射断言）。
- 文档裁决见 protocol.md §14.8（提问结算证据、continued 迁移、逐请求授权、吊销顺序、admin 诊断开关、probe timed preset）。

### 文档同步（修正/补充）

- `docs/protocol.md`：§0.1/§1.3 的 P1 状态从「待原型」改为 ✅（bridge-probe 已运行验证）；§7.5.1 记录提问 durable 证据已实现；§8.5 记录 P1 逐请求/吊销证据与诊断开关；§11 逐条更新已运行验证项；新增 §14.8。
- `docs/security.md`：§15 安全验收清单按本次真实证据逐项打勾/标注部分；§17 重写 P1 安全状态（并发原子性、提问结算、逐请求吊销、pending 撤销、authEpoch 帧；明确 attachWait/投影恢复/App 侧仍未做）。
- `docs/implementation-facts.md`：D3 改为 ✅已运行验证；新增 §J 事实（timed 工具 preset、提问结算证据、逐请求吊销、并发配对实测）。
- `docs/p1-bridge-report.md`：新增「验收反馈修复」章节，更新结论与未验证列表。
- `docs/native-mobile-remote-design.md`、`README.md`、`docs/feature-matrix.md`：移除过期的「⏳待 P1 原型验证」标记，改指向 P1 验收报告。
- `docs/handoff/README.md` + `docs/handoff/2026-10-18-p1-acceptance-fixes.md`：本次会话交接与复现步骤。
- 修正 `docs/changelog.md` 历史条目中的坏链接（`../protocol.md` → `./protocol.md`）。

### 兼容 / 迁移

- 新增协议字段 `binding/revoked.authEpoch` 与真实 `question.phase=continued` 广播：P1 probe 已适配；未来 App 必须解析 `authEpoch` 并在收到 `interaction/revoked` 时清卡片。
- admin `/revoke` 的 `closeConnections:false` 是 loopback 诊断选项，默认 true；不影响协议与手机。
- 无旧数据迁移；既有 `bridge-state.json` 格式不变（pairing 记录已含 bindingId 字段）。
- 定时提问/continued 仅当 DSH 的 `tool-ask-user` 为 `mode: timed` 时由 projection 跟踪；legacy 工具提问不进投影，若无 session 订阅则只能 `closed-unconfirmed`（⏳ 已知限制，见报告 §7）。

### 验证命令与实际结果

```powershell
pnpm test:unit                              # 19/19 PASS
pnpm stress:pairing                          # tools/bridge-probe/stress-pairing-race.mjs，failures=0
npx tsc -p tsconfig.base.json --noEmit       # 通过
pnpm probe:bridge                           # 11/11 场景 PASS，exit 0
```

- 完整 probe 运行（提交后复跑）：`2026-10-18T14:55:55.769ZZ`–`2026-10-18T14:57:12.394ZZ`，11 个场景全 PASS（basic/r1/r2/r3/r4/q1-open/q1-continued/pair-race/multi-device/r6/r5），端口清理正常；evidence 无 token。
- 证据/报告：`.tmp/bridge-probe/`、[p1-bridge-report.md](./p1-bridge-report.md)、[handoff](./handoff/2026-10-18-p1-acceptance-fixes.md)。



## 2026-10-18 · P1 Host 适配原型 + LAN 设备鉴权 + 可靠性闭环

- 日期：2026-10-18
- 范围：**protocol / bridge / probe / docs**
- commit：`13766a4`（feat: bridge + protocol + bridge-probe）、`f7625d4`（fix: session-list 裁剪/超限帧显式失败）；
  本文档所在提交为同一里程碑的 docs 提交（见 `git log -1 -- docs/changelog.md`）。

### 行为变更（新增能力）

- 新增 `packages/mobile-protocol`：mobile/v1 帧（challenge/hello/hello_ok/ping/pong/req/res/error/bye/event/assistant/sub_end/approval/request/question/request/interaction/closed/binding/revoked）、
  错误码表（auth/protocol/transport/session/stream/interaction/internal）、默认 limits/关闭码/caps；
  Ed25519 身份与 5 类签名上下文、绑定证书（13 字段固定序）、QR payload/URI、设备/主机 id 派生、Crockford 配对码。
- 新增 `packages/dsh-mobile-bridge`（DSH Cordis Host 插件，TypeScript 源码由 Node 24 直接加载）：
  - 持久状态 `bridge-state.json`（version=1）：host 身份密钥、TLS 证书/SPKI 指纹、devices/bindings/pairings、hostBootCount；原子写（tmp+rename，0600 best-effort）。
  - LAN TLS 监听 `wss://<host>:<port>/mobile/v1`（自签 10 年证书，SAN 含 loopback+当前 LAN IP；SPKI 指纹用于 pin）+ `POST /mobile/v1/pair/claim`。
  - 配对：`available → claiming → claimed` 原子状态机，60s 码、同设备重试幂等、claimed 证书持久化、每 IP 5 次/分钟失败限速、跨设备复用拒绝。
  - 认证：challenge（hostBootId/nonce/hostProof/transport=lan）→ hello（nonce+hostId+deviceId+bindingId+authEpoch 的 Ed25519 签名）→ hello_ok（generation/host/binding/limits/caps）；
    同 binding 新连接 supersede 旧连接（4005）；每 host ≤8 连接；应用层 ping/pong、idle 75s、出站 2MiB/2000 帧背压。
  - 会话适配：`host/info`、`session/list|search|create|rename|fork|history|send|stop|subscribe|unsubscribe|projections`；
    持久事件原样转发（仅长叶子截断并置帧级 `truncated:true`）+ assistant start/chunk/end 原样转发；upstream seq 缺口发 `sub_end{resync-required}`。
  - `session/send` 幂等：按 `(sessionId, requestId)` 在途合并 + 内容哈希；60s「已接受」表拒绝同键不同内容（`session/request-id-conflict`），同内容重复返回 `duplicate:true`。
  - 审批/提问：插件内 loopback 官方 owner 客户端（`/connect?interactions=answer` + `/api/remote.mux` `$events` + `POST /api/$events/result`）；
    pending 按「每次发生」分配 `pendingId`，`eventId` 稳定、`clientId` 随连接代变化；
    审批以会话流中 `approval/asked`+`approval/decided` 为 durable 证据，把 `submitted` 升级为 `settled`；`cancel` 帧 3s 宽限后无证据才 `closed-unconfirmed`；
    `kind:'rejected'` 不映射为用户拒批；重复同值幂等、不同值 `interaction/conflict`。
  - 吊销：`POST /admin/revoke {bindingId|deviceId}` 原子置 `revokedAt`+`authEpoch++`；现有 WS 先 `binding/revoked` 再 4001 关闭；重连返回 `auth/binding-revoked`；其他设备不受影响。
  - 管理面：loopback-only `http://127.0.0.1:<adminPort>/admin`（info/pair-new/bindings/revoke/debug/health）；二维码/配对码由桌面端从此读取。
- 新增 `tools/bridge-probe`（假手机验收客户端 + 桌面等价 owner 客户端 + 场景编排 + 证据输出），可一条命令拉起/清理临时 DSH。
- 根 `package.json` 新增脚本 `probe:bridge`；新增依赖 `selfsigned@5.5.0`、`ws@8.22.0` 与 devDeps TypeScript/@types。

### 协议字段/错误码/状态机（新增或明确）

- 协议实现裁决写入 [protocol.md](./protocol.md) §14：QR 的精确 URI 编码（显式 query 参数）、配对签名输入的规范化（UTF-8/LF/base64url、码用 `XXXX-XXXX` 形式）、
  P1 loopback 管理 API、C→S 256 KiB / S→C 1 MiB 的方向性、caps 语义（hello 请求子集 vs hello_ok 启用集）、
  pin 失败不走 4013、吊销帧序列、`hostBootId/generation` 语义、pending durable 证据与 `outcome` 单层形状、`bridge-restarted` 实际不可达、
  `session/send` 60s 已接受幂等表、`session/list` 投影裁剪、follow 激活冷会话等。
- 新增错误码实现（与协议 §4.3 一致）：`auth/pairing-*`、`session/request-id-conflict`、`interaction/*`、`transport/*` 等；
  `interaction/closed.outcome` 统一为 `{value: <DSH outcome 原值>}`。

### 文档同步（修正/补充了什么、依据）

- `docs/protocol.md` 新增 §14（实现裁决与补充）：解决 §3.2.1 URI/签名规范化、§2.2 管理入口、§2.4/§3.3.2 caps 与帧上限、
  §3.6 pin 失败、§7.5 durable 证据/取消宽限/bridge-restarted、§5 列表裁剪等未定项；依据 = 本机 DSH 源码 + bridge-probe 实测。
- `docs/implementation-facts.md` 新增 §J：`Agent.id===SessionId`、SessionSummary 无 title（投影 title）、approval displayReason 为对象、
  question callId 在 `wait.callId`、follow 激活冷会话、插件内 owner 客户端与重连/重投实测、持久审计事件可作结算证据（均标 ✅）。
- `docs/security.md` 新增 §17：P1 已运行验证的安全性质 + 实现选择与残余限制（密钥落盘、admin 无鉴权、审计缺失、测试污染）。
- `docs/feature-matrix.md` §9 增加 P1 实现状态（R1–R6 LAN 全部 ✅已运行验证，R7/R8 未做）。
- `README.md` 增加 P1 验收/变更/交接链接、P1 进度与 `pnpm probe:bridge` 快速验证。
- `docs/p0-probe-report.md` 未改（其范围声明仍然有效；P0 结论不因 P1 通过而升级）。

### 兼容 / 迁移

- 新增协议与插件，无旧数据/旧配置迁移；`bridge-state.json` 首次启动自动生成。
- 运行要求：Node ≥ 22.18（验证 24.18.0，依赖默认类型剥离；TS 只用可擦除语法）；DSH `0.2.1-rc.2`；Windows/Linux/macOS 的 Node 均可（已验证 Windows）。
- 重新生成 TLS 证书 = 旧手机 pin 失效，必须重新配对；换 LAN IP 不影响 pin 校验（SAN 不用于身份）。
- 测试副作用：bridge-probe 使用默认 DSH profile，会创建测试会话；后续版本用隔离 `DSH_HOME` 修正。

### 验证命令与实际结果

```powershell
npx tsc -p tsconfig.base.json --noEmit     # 通过（无输出）
pnpm probe:bridge                          # 退出码 0；7/7 场景 PASS
node tools/bridge-probe/bridge-probe.mjs --only basic,r6,r5  # 定向回归 PASS
```

- 最终完整运行：`2026-10-18T14:25:17Z`–`14:26:12Z`，basic/r1/r2/r3/r4/r5/r6 全 PASS；dsh/桥/管理端口清理确认（result.json cleanup 全 true）。
- 首次完整运行 `14:20:56Z`–`14:21:48Z` 亦 7/7 PASS；中间重复运行发现 session-list 超帧预算问题并修复（见 `f7625d4`）。
- 详细证据、逐场景实际输出与未验证项：[docs/p1-bridge-report.md](./p1-bridge-report.md)、[handoff](./handoff/2026-10-18-p1-bridge-probe.md)。

---

## 2026-10-18 · 文档基线（历史补记，commit `f73f66c`）

- 范围：docs/protocol、docs/security、docs/implementation-facts、docs/native-mobile-remote-design、docs/feature-matrix、docs/p0-probe-report、README
- 行为变更：无代码；冻结 mobile/v1 规范、安全模型、DSH 0.2.1-rc.2 事实基准、P0 三分口径（source-verified / run-verified / pending）。
- 文档同步：按 DSH 源码修正 assistant revision/end.index/settlement、pending 身份/结算、prompt 幂等窗口、配对 claiming 中间态、CF DO/D1 权威划分、relay TLS 分支等。
- 兼容/迁移：无。验证：`git show f73f66c`；P0 探针结果为当时唯一运行证据。