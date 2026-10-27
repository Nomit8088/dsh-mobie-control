# 阶段 1 报告：Host 适配原型（bridge）+ LAN 设备鉴权 + 可靠性闭环

> 文档状态：历史归档（2026-10-27 整理）。正文保留原记录时点的方案、结论与验证范围；其中“当前”“未实施”和待办不代表现状。当前入口见[文档中心](../../README.md)，功能状态见[现状表](../../shared/feature-matrix.md)。

- 日期：2026-10-18
- DSH：`0.2.1-rc.2`（本机全局安装）
- Node：`v24.18.0`（依赖默认 TypeScript 类型剥离）；pnpm `11.7.0`
- 平台：Windows 11 x64（本机）
- 代码基线：`13766a4`（feat: P1 bridge + probe）、`f7625d4`（fix: session-list 裁剪 / 超限帧显式失败）、
  `b3bc278`（fix: 第二轮独立验收 blocking 1–3 + probe 断言/单元测试）、
  `8ee0c3d`（test: 配对限速/seq 缺口/提问兜底/设备吊销覆盖 + 文档准确性修复配套）
- 验收工具：`tools/bridge-probe/bridge-probe.mjs`（假手机 Node 客户端，自动拉起临时 `dsh --profile web`）
- 结论：**P1 原型在真实 DSH 进程上通过 R1–R5 与 R6 的 LAN 部分**。第二轮独立验收反馈的 3 个 blocking
  （提问未结算/continued 死代码、并发配对非原子、R6 只覆盖 3/8）已修复并重新验收；文档准确性反馈
  （过期标记/过度声称/报告数字）也已修复。最终 **13/13 场景 PASS**（basic、r1–r6、q1-open、q1-continued、
  q1-nosub、pair-race、multi-device、device-revoke），`pnpm test:unit` 26/26 PASS。
  R7（多电脑）与 R8（Gateway DO）不在 P1 范围；P2 的 App 交互/真机场景仍未做。

## 1. 交付范围（实现）

| 组件 | 路径 | 内容 |
|---|---|---|
| 协议包 | `packages/mobile-protocol` | mobile/v1 帧/错误码/常量、方法 args/value 类型、Ed25519 身份与签名上下文、绑定证书、配对 QR、工具函数；纯 TS（web 标准 API），供 bridge 与 probe 共用 |
| Host 插件 | `packages/dsh-mobile-bridge` | Cordis 插件入口；持久 store；LAN TLS（自签 + SPKI 指纹）；配对状态机；challenge/hello 鉴权；WSS transport；`ctx.sessionController` 适配；持久事件/assistant 转发；内部 loopback 官方 owner 客户端；pending 注册表/结算；LAN 吊销；loopback 管理 API |
| 验收客户端 | `tools/bridge-probe` | 假手机客户端（TLS pin、配对、challenge/hello、订阅/发送/停止/历史/pending/答复）+ 桌面等价 owner 客户端（v1 browserPeer）+ 场景编排 + 证据输出 |

关键配置（插件 patch config）：`host`、`port`（默认 3780）、`hostName`、`dataDir`（默认 `$DSH_HOME/mobile-bridge`）、
`adminHost`/`adminPort`（默认 `127.0.0.1:3781`）、`pairTtlMs`、`maxMessages`、`dshVersion`。
管理 API（loopback）：`/admin/info`、`/admin/pair/new`、`/admin/bindings`、`/admin/revoke`、`/admin/debug`、`/admin/health`。

## 2. 验收矩阵（最终完整运行）

运行：`pnpm probe:bridge`；最终运行 `2026-10-18T15:10:17.871Z`–`15:11:37.988Z`；退出码 0；证据 `.tmp/bridge-probe/`。

| 场景 | 验收项 | 结果 | 实际证据摘要 |
|---|---|---|---|
| basic | 配对 + pinned TLS + challenge/hello + host/info + session/list | ✅PASS | `session/list` 通过（会话数随本机环境变化；历史运行 84、验收环境 132）；hello_ok 含 generation/hostBootId/caps；配对证书验签通过 |
| r2 | R2 发送丢响应/幂等 | ✅PASS | 并发同 requestId 2/2 接受，其中 1 个 `duplicate:true`；durable user/message 计数=1；同 requestId 不同内容 1 ok + 1 `session/request-id-conflict` |
| r1 | R1 断网恢复 | ✅PASS | 流式中断网（已见 chunk）；重连 snapshot cursor=21 ≥ 断前 20；live seq 连续、snapshot/live 边界正确；assistant revision 每帧 +1、chunk index dense、end.index=chunk 数（帧数随回合内容/时机变化，历史 run phase1=2/phase2=105，最终 run snapshot=22+live=5 事件、assistant/message 唯一）；最终消息含 DONE |
| r3 | R3 后台/进程退出（模拟） | ✅PASS | 手机断开后 pending 仍在；重连 `pending/list`=1 项且 **断言收到重投帧**；答复先 `submitted`，durable `approval/decided` 后 `settled` outcome=allowed-once |
| r4 | R4 审批竞争 | ✅PASS | 桌面先答：手机**必须**收到 durable settled（不接受 closed-unconfirmed 冒充）、outcome=allowed-once；eventId 与 mobile pendingId 的映射用 `/admin/debug` 断言；手机先答：桌面收到 cancel、手机 settled；重复 duplicate+settled、异值 conflict |
| q1-open | 提问 open 结算 | ✅PASS | 真实 timed 提问 → `question/request(phase=open, callId)` → answer → `interaction/closed{reason:"settled", outcome.value.answers}`；`pending/list` 立即清空 |
| q1-continued | 提问 continued | ✅PASS | timed 1s 提问超时 → **同一 pendingId** 迁移 `continued/answer` → `question/respond` 返回 `queued` → `user-question-reply` durable 证据后 settled |
| pair-race | 配对并发 | ✅PASS | 8 路同设备同码并发：8×HTTP 200、同一 bindingId/同一证书、store 仅 1 条 binding；双设备并发：1 winner（loser `auth/pairing-code-used`） |
| q1-nosub | 提问无订阅兜底 | ✅PASS | 不建立 session/subscribe：bridge 用 `userQuestions` 投影轮询完成 open→continued 迁移，并在 reply 后 durable settled、pending/list 清空 |
| multi-device | 多设备 pending | ✅PASS | 两个在线设备收到同一 pending；一方答复后双方 settled；吊销设备收 `interaction/closed{revoked}` 且其他设备仍可答 |
| device-revoke | device 级吊销 | ✅PASS | `binding/revoked{reason:device-revoked,authEpoch}`、4001 关闭、重连 `auth/binding-revoked`、binding 记录 revoked+epoch、其他设备不受影响 |
| r6 | R6 吊销（LAN，§8.5 P1 1–5） | ✅PASS | `binding/revoked{authEpoch}`；逐请求拒绝（诊断开关下 socket 未断仍拒绝）→ 4001；答复 `interaction/revoked`；pending revoked 通知；重连 `auth/binding-revoked`；其他设备不受影响 |
| r5 | R5 DSH 重启 | ✅PASS | TLS/设备身份持久（tlsFp 不变）；hostBootId 换代；旧 pendingId 消失、答复 `interaction/unknown-pending`；重启后 session/list 正常 |

历史运行：`2026-10-18T14:20:56Z`–`14:21:48Z` 首次 7/7 PASS；修复前重复运行暴露过 `session/list` 在 70+ 会话时
超 1 MiB 帧预算 → transport 静默丢帧 → 手机超时，已修复为「SessionSummary 只保留 title 投影」+「超限出站帧
关闭连接重同步」（`f7625d4`）。第二轮独立验收又暴露提问结算/并发配对/吊销 3 个 blocking，已由 `b3bc278` 修复，
最终 11/11 PASS。

## 3. 复现

```powershell
pnpm install
pnpm probe:bridge                    # 全部场景；自动启动/清理临时 dsh
node tools/bridge-probe/bridge-probe.mjs --only r1,r4,r6
node tools/bridge-probe/bridge-probe.mjs --keep   # 调试时保留临时实例
```

默认端口：dsh web `3999`、bridge `3780`、admin `3781`（`--port/--bridge-port/--admin-port` 可改）。
证据：`.tmp/bridge-probe/progress.log`、`evidence.log`（关键帧，token 脱敏）、`result.json`（矩阵+清理结果）。

手工最小验证：

```powershell
# 1) 写 patch 并启动临时 dsh（bridge 监听 127.0.0.1:3780，管理口 3781）
dsh --profile web --patch <bridge.patch.yml> --port 3999 --no-open
# 2) 看 bridge 管理信息 / 签发配对码
Invoke-RestMethod http://127.0.0.1:3781/admin/info
Invoke-RestMethod http://127.0.0.1:3781/admin/pair/new
# 3) 跑 probe；或手工用 QR payload 配对后连 wss://127.0.0.1:3780/mobile/v1
```

## 4. 真实进程 vs 模拟（如实标注）

- 真实进程：`dsh --profile web` 真实启动；真实 LLM 回合；真实沙箱升级审批（`sandbox_permissions: danger-full-access`）；
  真实 `ctx.sessionController`、`$events` Gateway、DSH 进程重启、WS 关闭/重连、TLS 握手。
- 模拟：手机端 = `tools/bridge-probe` Node 客户端（不是 Android App）；「桌面端」= 第二个官方 owner 客户端
  （v1 browserPeer，与桌面浏览器同类，但不是真实浏览器 UI）；R3 的「后台退出」= 手机 WS 断开，不是 Android Doze/进程冻结。
- 未使用 mock 承载核心链路；未声称任何 Android/RN 行为已验证。

## 5. 关键实现裁决（详见 protocol.md §14）

- QR = `dshmobile://pair/v1?` + 显式 query 参数；签名上下文按 UTF-8 文本/LF/base64url 规范化；配对码签名用 `XXXX-XXXX` 形式。
- P1 管理入口 = loopback admin HTTP；不支持手填码配对（缺 hostId/hk/fp）。
- 审批结算只用 durable 证据（`approval/asked`+`approval/decided`）；`cancel` 后 3s 宽限，无证据=`closed-unconfirmed`；
  `interaction/closed.outcome` 统一 `{value: <原值>}`。
- `session/send` 在途合并 + 60s 已接受幂等表；同键不同内容拒绝。
- 持久事件原样转发（只截断长叶子并标 `truncated`）；upstream seq 缺口 → `sub_end resync-required`。

## 6. 实现中发现并修复的问题（P1 原型）

1. Node 默认类型剥离不支持 TS 参数属性 → bridge 构造器改为显式字段赋值。
2. TLS SPKI 指纹初版漏了 SHA-256（直接 base64 DER）→ 修正为 `base64url(sha256(SPKI DER))`，与 tls-lab 独立验证一致。
3. 70+ 会话的 `session/list` 超过 1 MiB → 静默丢帧；修复见上（`f7625d4`）。
4. owner 客户端重连竞态（首连失败同时触发外部重试与内部重连）→ 单飞 connect + 每次重连重新换 v2 cookie。
5. 审批 durable outcome 多层嵌套 → `{value:{value:{value:...}}}`；统一为单层。
6. 桌面先答时立即 `closed-unconfirmed` 会错过 durable 证据 → 增加 3s 宽限；probe R4 验证可 settled。
7. 文档准确性复审发现：配对失败计数按 IP 累积但成功 claim 未清空该 IP 桶 → 5 次失败后可能误伤后续合法 claim（`stress-pairing-race.mjs` 双设备 100 轮复现）；修复为成功 claim 清零来源 IP 并补单测。
8. 过期标记/过度声称/报告旧数据按验收反馈逐条修正；新增 `q1-nosub`、`device-revoke` 正式场景与配对压测脚本。

## 6.5 第二轮独立验收反馈修复（blocking 1–3）

| 反馈 | 根因 | 修复 | 证据 |
|---|---|---|---|
| 提问无结算、continued 死代码 | pending 只处理 approval 事件；question 只写 submitted/queued | 新增 tool/result answers、userQuestions 投影轮询、user-question-reply 三类 durable 证据；timed 提问 tool result pending 时同 pendingId 迁移 continued；settled 后 pending/list 移除；无证据宽限后 closed-unconfirmed | q1-open、q1-continued、pending 单测 |
| 并发配对产生多条 binding | claim 读状态/签名/finalize 之间有异步窗口，事务内不复核 | per-manager 串行化；claiming 事务内预留 bindingId；finalize 事务内复核状态/公钥/bindingId；同设备并发返回同一证书、不同设备单赢家 | pair-race、pairing 单测（20 轮 race）、reviewer 压测脚本 100×2/100×8 failures=0 |
| R6 只做 3/8 | 无逐请求检查；吊销不撤销 pending；帧缺 authEpoch | 每 req 前置 binding/device/epoch 检查并关闭；pending revoked 通知与 interaction/revoked；binding/revoked 增加 authEpoch；admin revoke 增加 closeConnections:false 诊断开关用于确定性验证 | r6（§8.5 P1 1–5 + evidence table）、auth 单测 |

另修复：probe 断言恒真项（R1 raw 计数与 cursor 边界、R3 重投断言、R4 eventId 映射+settled 必达、R6 精确错误码）、
evidence token 泄露、bridge 启动日志打印配对码；新增 `pnpm test:unit` 19 个用例与 probe 4 个新场景。

## 7. 未验证 / 已知风险（⏳，不得当成已通过）

- R7 多电脑隔离（P2）、R8 Gateway DO 休眠/重连（P3）；Gateway/推送/E2EE/Android 全部未做。
- App 侧 reducer/UI 正确性未验证（P1 只验证 wire 级转发与规则）；S29 展示契约用例待 P2。
- timed 提问的 `ctx.userQuestions.attachWait` 前台认领未实现（P1 不声称支持；open→continued 依赖 DSH 自身超时）。
- legacy（非 timed）工具提问不进入 `userQuestions` 投影；bridge 若无该会话订阅事件，只能 `closed-unconfirmed`（⏳ 已知限制）。
- bridge 重启后从 `userQuestions` 投影恢复 pending 未实现；审批 pending 无法跨 DSH 重启恢复（符合协议，App 需对账）。
- 审计日志（持久、脱敏）未实现；只有 admin 内存日志环。
- 主机私钥/TLS 私钥存放于 `$DSH_HOME/mobile-bridge/bridge-state.json`（0600 best-effort），未接 credentials provider；Windows ACL 未强化。
- 管理 API loopback 无额外鉴权；单用户桌面假设。
- 真机 LAN（Wi-Fi 防火墙/AP 隔离）、Android/Hermes、后台冻结/Doze 未验证。
- 未测试大事件（>1 MiB 单事件）截断策略的端到端效果；未做弱网/高并发压测（多设备并发仅 2 设备场景）。
- 审批 durable 证据仍按 `sessionId + toolName/callId` 匹配（非精确 eventId）；同一会话两个同工具审批**并发**时匹配存在残余风险（当前 R4 只有一个 pending），建议后续补「双审批并发」用例。
- 伪造 hostProof/错误 hostId 的手机侧拒绝未单独注入（probe 用真实 hostProof 验证）；security §15 #2 记 ◐。
- probe 使用默认 DSH profile（会创建测试会话，污染用户会话列表）；未做独立 `DSH_HOME` 隔离。
- `bridge-probe` 首次 TLS pin 失败路径未在 probe 内构造（tls-lab 已单独验证 pin 不匹配时不会完成 WS 握手）。
- probe 的 timed 提问依赖临时实例 preset 覆盖（`tool-ask-user.mode:"timed"`），仅测试夹具；产品默认 legacy 提问下
  continued 迁移不适用（结算仍依赖 tool/result 事件或投影）。

## 8. 关联文档

- 协议裁决：[docs/shared/protocol.md](../../shared/protocol.md) §14
- 安全状态：[docs/archive/design/security-v1-draft.md](../design/security-v1-draft.md) §17
- 事实补充：[docs/shared/implementation-facts.md](../../shared/implementation-facts.md) §J
- 变更记录：[docs/archive/changelog.md](../changelog.md)
- 交接：[docs/archive/handoff/README.md](../handoff/README.md)
- 工具：[tools/bridge-probe/README.md](../../../tools/bridge-probe/README.md)
