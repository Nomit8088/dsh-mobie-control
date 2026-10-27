# 2026-10-18 · P1 Host bridge 原型（LAN 鉴权 + 可靠性 + bridge-probe 验收）

> 文档状态：历史归档（2026-10-27 整理）。正文保留原记录时点的方案、结论与验证范围；其中“当前”“未实施”和待办不代表现状。当前入口见[文档中心](../../README.md)，功能状态见[现状表](../../shared/feature-matrix.md)。

> 后续更新：第二轮独立验收发现的提问结算/并发配对/吊销问题已在 `b3bc278` 修复，见
> [2026-10-18-p1-acceptance-fixes.md](./2026-10-18-p1-acceptance-fixes.md)。本文保留首轮记录与证据。

## 1. 元信息

- 完成时间：2026-10-18 22:27（Asia/Shanghai）
- 代码基线 commit：`13766a4`（feat: P1 bridge + protocol + probe）、`f7625d4`（fix: session-list 裁剪/超限帧显式失败）；
  本文档所在 docs 提交见 `git log -1 -- docs/handoff`。
- git status：提交前只有 docs 修改（README/feature-matrix/security/protocol/facts + 本目录 + changelog + p1 报告）；代码与测试均已在 `13766a4`/`f7625d4`。
- DSH：`0.2.1-rc.2`（本机全局安装 `C:\Users\nomit\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh`）
- Node `v24.18.0`；pnpm `11.7.0`；Windows 11 x64。
- 临时 DSH 端口：dsh web `3999`、bridge `3780`、loopback admin `3781`；**全部已释放**（probe cleanup 复核）。

## 2. 本次目标与完成度（对照 R1–R8 / P1 验收门）

| 项 | 状态 | 证据 |
|---|---|---|
| P1 代码骨架（protocol/bridge/probe） | ✅完成 | `packages/mobile-protocol`、`packages/dsh-mobile-bridge`、`tools/bridge-probe` |
| R1 断网恢复 | ✅PASS（wire 级） | 流式中断网→重连 snapshot：seq 连续、assistant revision/index/end.index 合规、最终消息唯一含 DONE |
| R2 发送丢响应 | ✅PASS | 并发同 requestId 只入队一次；不同内容被拒 |
| R3 后台/进程退出 | ✅PASS（模拟：手机 WS 断开） | pending/list + 重投恢复；durable 证据后 settled |
| R4 审批竞争 | ✅PASS | 桌面先答/手机先答双方向；cancel 不判结果；重复/冲突答复正确 |
| R5 DSH 重启 | ✅PASS | TLS/设备身份持久；hostBootId 换代；旧 pendingId 失效 |
| R6 吊销（LAN） | ✅PASS | 4001 关闭、重连拒绝、其他设备不受影响 |
| R7 多电脑隔离 | 未做 | P2（App 双电脑） |
| R8 Gateway DO 休眠/重连 | 未做 | P3 |
| 真机 Android / App UI | 未做 | P2 |
| Gateway / 小米推送 / E2EE | 未做 | P3/P4 |

验证运行：`2026-10-18T14:25:17Z`–`14:26:12Z` 全场景 7/7 PASS；`14:20:56Z` 首次完整运行 7/7 PASS（见 [p1-bridge-report.md](../reports/p1-bridge-report.md)）。

## 3. 变更清单

- 新增包/入口：`packages/mobile-protocol`（纯 TS 协议真相源）；`packages/dsh-mobile-bridge/src/index.ts`（Cordis 插件入口，Node 24 直接加载 `.ts`）。
- 新增脚本：根 `package.json` → `probe:bridge`；`tools/bridge-probe/README.md` 运行说明。
- 新增依赖：`ws@8.22.0`、`selfsigned@5.5.0`；devDeps `typescript@5.9.3`、`@types/node`、`@types/ws`；`tsconfig.base.json`（noEmit/allowImportingTsExtensions）。
- 插件配置项：`host`、`port`（3780）、`hostName`、`dataDir`（`$DSH_HOME/mobile-bridge`）、`adminHost`/`adminPort`（127.0.0.1:3781）、`pairTtlMs`、`maxMessages`、`dshVersion`。
- 环境变量：读 `DSH_HOME`（数据目录默认根）、`DSH_VERSION`（host 描述兜底）；未新增必需 env。
- 协议字段：mobile/v1 全部帧与错误码、QR payload/绑定证书字段、`pendingId/eventId/clientId` 语义、`interaction/closed.outcome` 单层；详见 protocol.md §14。
- 运行产物（git 忽略）：`.tmp/bridge-probe/`（patch、bridge data、workspace、evidence/result）、`.tmp/labs/`（迁出的 owner-client-lab/tls-lab 参考资料）。

## 4. 关键决策与理由（本次新增；已冻结方向不重开）

- **P1 管理入口 = loopback-only admin HTTP**（info/pair-new/bindings/revoke/debug）：协议原先缺少配对码展示/吊销入口；桌面端（P2 UI）从本机读取。
- **QR 编码** = `dshmobile://pair/v1?` + 显式 query 参数（v,u,h,hn,hk,fp,c,exp）；P1 **不支持手填短码**（缺 hostId/hk/fp 无法认证）。
- **签名规范化**：nonce=base64url 文本；上下文 UTF-8 + LF；配对码签名用 `XXXX-XXXX`；证书固定字段序 JSON（protocol.md §14.1）。
- **持久化**：host 身份/TLS/binding/pairing 都落 `bridge-state.json`（原子写）；so bridge 重启后同设备配对重试可接续。
- **审批结算只认 durable 证据**（`approval/asked`+`approval/decided`）；`cancel` 3s 宽限后无证据才 `closed-unconfirmed`，不伪造结果。
- **session/send 幂等**：在途合并 + 60s 已接受表；这是 bridge 自建补强，跨 bridge 崩溃不承诺 exactly-once。
- **session/list 投影裁剪**到 `{kind,asOfSeq,values:{title}}`：70+ 会话会超过 1 MiB 帧预算；协议允许裁剪。
- **超限出站帧显式失败**（关闭连接重同步），不再静默丢帧。
- **测试工具用默认 DSH profile**（未做隔离）：换取真实凭据/模型，代价是产生测试会话（⏳ 后续隔离 `DSH_HOME`）。

## 5. DSH 源码核实（新发现/纠正）

已写入 [implementation-facts.md](../../shared/implementation-facts.md) §J：
- ✅ Host 插件可直接加载 TS（Node 24 类型剥离；参数属性/enum 不支持）。
- ✅ 插件内 loopback owner 客户端可用（`ctx.webServer.getOrigin` + `ctx.connection.authenticatedUrl` + `/connect` + `$events` + `$events/result`）。
- ✅ `Agent.id === SessionId`；`SessionSummary` 无 title（投影 title）；`displayReason` 是本地化对象；question callId 在 `wait.callId`；follow 激活冷会话。
- ✅ 持久事件流含 `approval/asked`/`approval/decided`，可作为审批结算 durable 证据；`cancel` 无原因/结果。
- ✅ owner 客户端重连必须重新 `/connect`（旧 v2 cookie WS 401）；重投 `eventId` 不变、`clientId` 变。
- 文档同步：protocol.md §14、security.md §17、feature-matrix §9、README 进度/链接；changelog 记录「改了什么/依据」。

## 6. 证据（真实进程 vs 模拟分开）

**真实进程验证（✅）**：
- `pnpm probe:bridge`：假手机 Node 客户端 ⇄ 真实 `dsh --profile web` + bridge 插件；真实 LLM 回合、真实沙箱升级审批、真实 `$events` 仲裁、真实 DSH 重启。
- 最终运行：basic/r1/r2/r3/r4/r5/r6 全 PASS；`result.json.cleanup` 全 true（dsh kill、3999/3780/3781 释放）。
- 两次完整运行通过（`14:20:56Z`、`14:25:17Z`）；中间重复运行发现并修复 session-list 超帧预算问题（`f7625d4`）。

**模拟/替代（如实标注）**：
- 手机 = Node 假手机客户端，不是 Android/Hermes；「桌面端」= 第二个官方 owner 客户端（v1 browserPeer），不是真实浏览器 UI；
  R3 的「后台退出」= WS 断开，不是 Android 进程冻结/Doze。
- 无 mock 承载核心链路；未声称 App UI/reducer 已验证。

可复现命令与输出摘要见 [p1-bridge-report.md](../reports/p1-bridge-report.md)，原始证据 `.tmp/bridge-probe/{progress.log,evidence.log,result.json}`。

## 7. 运行手册（完整命令）

```powershell
# 0) 依赖（一次性）
pnpm install

# 1) 一键验收：probe 自己启动/清理临时 dsh（推荐）
pnpm probe:bridge
#    定向：node tools/bridge-probe/bridge-probe.mjs --only r1,r4,r6
#    保留现场：node tools/bridge-probe/bridge-probe.mjs --keep

# 2) 手工启动（调试 bridge 本身）
#    在仓库根写 .tmp/debug.patch.yml：
#    - insert:
#        - id: dsh-mobile-bridge
#          name: "D:/dev/agentPrograms/dsh_mobie/packages/dsh-mobile-bridge/src/index.ts"
#          config: { host: "127.0.0.1", port: 3780, adminHost: "127.0.0.1", adminPort: 3781,
#                    hostName: "P1 Test Host", dataDir: "D:/dev/agentPrograms/dsh_mobie/.tmp/bridge-data", dshVersion: "0.2.1-rc.2" }
dsh --profile web --patch <repo>\.tmp\debug.patch.yml --port 3999 --no-open
Invoke-RestMethod http://127.0.0.1:3781/admin/info
Invoke-RestMethod http://127.0.0.1:3781/admin/pair/new
Invoke-RestMethod http://127.0.0.1:3781/admin/debug   # owner 客户端/pending/日志环

# 3) 清理（probe 会自动做；手工启动时）
Get-NetTCPConnection -State Listen -LocalPort 3999,3780,3781 | Select-Object -ExpandProperty OwningProcess -Unique |
  ForEach-Object { Stop-Process -Id $_ -Force }
```

常见错误：
- `dsh: ... patch: entry "dsh-proxy-monitor" not found`：用户全局 profile patch 的既有 warning，与本插件无关，可忽略。
- `ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX`：Node 类型剥离不支持参数属性/enum；改用显式字段/常量对象。
- `plugin failed to import`：检查 patch 中的绝对路径、import 必须带 `.ts` 扩展名、依赖能否从仓库根解析。
- `EADDRINUSE` 3999/3780/3781：先杀残留 dsh/node 进程；probe 结束会检查端口释放。
- 手机连不上/握手报错：先看 `/admin/debug` 的 owner 状态与日志环；确认 TLS pin 未变（重生成证书=重新配对）。

## 8. 已知问题 / 风险 / 待验证（统一 ⏳）

- ⏳ R7/R8、Gateway、小米推送、E2EE、Android App 全部未做（P2/P3/P4）。
- ⏳ App 侧 reducer/UI 正确性未验证；P1 只到 wire 级。S29 展示契约用例待 P2。
- ⏳ `question/respond` 的 continued 路径未纳入 probe；timed `attachWait` 未实现；pending 从 `userQuestions` 投影恢复未实现。
- ⏳ 主机/TLS 私钥仅 `bridge-state.json` 0600（Windows ACL 未强化），未接 DSH credentials provider / OS keystore。
- ⏳ admin API loopback 无额外鉴权；单用户桌面假设。
- ⏳ 无持久审计日志；只有内存日志环。
- ⏳ 大事件截断/弱网/高并发/多设备未压测；未做真机 Wi-Fi 防火墙/AP 隔离验证。
- ⏳ probe 使用默认 DSH profile，会新增测试会话（`DSH_HOME` 未隔离）——本次运行约新增 7 个 `session-*`。
- ⏳ protocol.md 中 `bridge-restarted` 实际不可达；`displayReason` 对象/`question.callId` 等已在 §14 说明，但 App 端规范仍需 P2 固化。
- ⏳ DSH 版本范围未收紧（仅验证 0.2.1-rc.2）；升级需重跑 probe。

## 9. 下一位接手的最小起手步骤

```powershell
cd D:\dev\agentPrograms\dsh_mobie
git log --oneline -5
pnpm install; npx tsc -p tsconfig.base.json --noEmit
pnpm probe:bridge        # 先确认基线仍全 PASS（约 55s）
```

先读：[docs/archive/handoff/README.md](./README.md)（本文件）→ [docs/shared/implementation-facts.md](../../shared/implementation-facts.md)（§A–§J）→
[docs/shared/protocol.md](../../shared/protocol.md)（§14 实现裁决）→ [docs/archive/reports/p1-bridge-report.md](../reports/p1-bridge-report.md) →
[packages/dsh-mobile-bridge/src/index.ts](../../../packages/dsh-mobile-bridge/src/index.ts) 与 `bridge.ts`。
下一步：P2 App（Expo/RN）LAN MVP；或先补 P1 遗留 ⏳（continued 提问、attachWait、投影恢复、审计、密钥存储、隔离测试 home）。

## 10. 未完成 / 未提交 / 后台进程状态

- 未完成：R7/R8、App、Gateway、推送；见 §8。
- 未提交：本次会话的 docs 改动单独提交（本文件所在 commit）；代码已提交 `13766a4`/`f7625d4`。无其它未提交代码。
- 后台进程：probe 已 kill 临时 dsh 及子进程；3999/3780/3781 无监听；无 wrangler/probe 残留。
- 临时目录（git 忽略）：`.tmp/bridge-probe/`、`.tmp/bridge-data/`（早期手工冒烟数据）、`.tmp/labs/`（owner-client-lab/tls-lab 参考）、`.tmp/spec/`（协议提取笔记）。
