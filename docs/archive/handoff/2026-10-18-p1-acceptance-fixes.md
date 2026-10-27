# 2026-10-18 · P1 第二轮独立验收修复（提问结算 / 并发配对 / 吊销闭环）

> 文档状态：历史归档（2026-10-27 整理）。正文保留原记录时点的方案、结论与验证范围；其中“当前”“未实施”和待办不代表现状。当前入口见[文档中心](../../README.md)，功能状态见[现状表](../../shared/feature-matrix.md)。

## 1. 元信息

- 完成时间：2026-10-18 22:58（Asia/Shanghai）
- 代码/测试 commit：`b3bc278`（fix: close acceptance blockers + probe/tests）；本文档所在 docs 提交见 `git log -1 -- docs/handoff`。
- git status：提交前只有 docs 修改；代码/测试已提交 `b3bc278`。
- DSH：`0.2.1-rc.2`；Node `v24.18.0`；pnpm `11.7.0`；Windows 11 x64。
- 临时端口：dsh `3999`、bridge `3780`、admin `3781`；全部已释放（probe cleanup 复核）。

## 2. 本次目标与完成度（对照独立验收 blocking）

| 反馈项 | 状态 | 证据 |
|---|---|---|
| Blocking 1：提问无结算、continued 死代码 | ✅修复 | q1-open（open 答→settled、pending/list 清空）、q1-continued（1s timed→continued 同 pendingId→answer→durable settled） |
| Blocking 2：并发配对非原子、多条 binding | ✅修复 | pair-race（8 路同设备=1 binding/同证书；双设备单赢家）、pairing 单测 20 轮 race、reviewer 压测 100×2/100×8 failures=0 |
| Blocking 3：R6 只做 3/8 | ✅修复 P1 1–5 | r6：authEpoch 帧、逐请求拒绝（诊断开关下仍拒）、4001、pending revoked/interaction/revoked、重连拒绝、其他设备不受影响 |
| probe 恒真断言/漏断言 | ✅修复 | R1 raw 计数+cursor 边界、R3 重投 assert、R4 eventId 映射+settled 必达、R6 精确错误码；新增 q1/pair-race/multi-device |
| evidence token 泄露 | ✅修复 | evidence() 全量脱敏；复核 evidence.log 无 token= 原始值 |
| 文档过期标记/坏链接 | ✅修复 | README/feature-matrix/protocol/design/facts/security/report/changelog/handoff 同步 |
| R7/R8、App、Gateway | 未做 | P2/P3 |
| timed attachWait / 重启用投影恢复 pending | 未做（明确声明） | 见 §8；不声称支持 |

重新验收基线：`pnpm test:unit` 19/19 PASS；`pnpm probe:bridge` 11/11 场景 PASS（2026-10-18T14:55:55.769ZZ–2026-10-18T14:57:12.394ZZ，exit 0）。

## 3. 变更清单

- 协议/桥接：提问 durable 结算（tool/result、userQuestions 投影轮询、user-question-reply）；open→continued 同 pendingId 迁移；interaction/closed.outcome.value={answers}。
- 配对：PairingManager.claim 串行化 + claiming 事务内预留 bindingId + finalize 事务内复核；同设备并发返回同一证书。
- 吊销：新增 checkConnectionAuthorization（bridge 每 req 前置）；binding/revoked.authEpoch；pending revoked 通知与 interaction/revoked；admin revoke 诊断选项 closeConnections:false。
- Probe：新增场景 q1-open、q1-continued、pair-race、multi-device；R1/R3/R4/R6 断言强化；evidence 脱敏；临时实例 timed preset 覆盖；README 更新。
- 测试：新增 packages/dsh-mobile-bridge/test/{pairing,hello,auth,pending}.test.mjs，root 脚本 test:unit。
- 工具：恢复 tools/owner-client-lab/、tools/tls-lab/（验证工具，非产品代码）。
- 安全：bridge 启动不再打印配对码/URI；恢复文档引用。
- 配置项/环境变量：无新增产品配置；probe 使用 --only 与临时 profile patch（不改用户 profile）。

## 4. 关键决策与理由（本次新增）

- 提问结算必须多源取证：tool/result 事件（有订阅时最快）+ userQuestions 投影轮询（无订阅/桌面作答兜底）+ user-question-reply（continued 回答证据）；拿不到就 closed-unconfirmed，不伪造 settled。
- timed 提问才被 DSH 投影跟踪；P1 用测试夹具把临时实例 preset 覆盖为 tool-ask-user.mode=timed 以真实验证 continued；产品默认 legacy 不声称 continued。
- pending 是 host 级广播：吊销单设备时，只有该设备已答复的 pending 全局关闭 revoked，其余 pending 只向该设备发失效通知，其他设备仍可答（避免误伤）。
- 逐请求授权是纵深防御：WS 关闭是主动动作，若关闭未达/竞态，下一 req 仍必须被拒；为此 admin revoke 提供 closeConnections:false 仅诊断/测试。
- binding/revoked.authEpoch 为协议 §8.6 示例的落地，客户端必须解析（P2 App 处理）。

## 5. DSH 源码核实（新增/纠正）

- ✅ tool-ask-user 的 timed 工具由配置 mode=timed 选择，参数 TIMED_WAIT_PARAMETER=timeout（秒）；legacy 默认不进投影。来源：dsh-tool-ask-user/lib/index.js、dsh-user-questions/lib/index.js:92–266。
- ✅ userQuestions 投影结构 {active:[{callId,questions,state}], settled:[{callId,answers}]}；timed tool result pending:true 使 active state -> continued；answers 或 user-question-reply 使其 settled。
- ✅ tool/result 事件 data.message.toolCallId/content/isError；content 为 text block，JSON 为 {answers} 或 {pending:true,...}。
- ✅ Agent.id === SessionId（沿用 §J3）；审批审计 approval/asked+approval/decided 仍在会话事件流。
- 已更新 docs/shared/implementation-facts.md §J11–J14 与 D3 状态。

## 6. 证据（真实进程 vs 模拟）

**真实进程（✅）**：node --test 19/19；reviewer 配对压测脚本 0 failures；pnpm probe:bridge 11/11（真实 dsh web、真实 LLM 回合、真实审批、真实 DSH 重启）。
**模拟/替代（如实）**：手机=Node probe，不是 Android；桌面=第二个官方 owner 客户端；R3 后台退出=WS 断开；timed preset 仅测试夹具。
证据路径：.tmp/bridge-probe/{progress.log,evidence.log,result.json}（token 已脱敏）、reviewer 压测脚本输出、docs/archive/reports/p1-bridge-report.md。

## 7. 运行手册

```powershell
pnpm install
pnpm test:unit          # 19 个单元/契约用例，无需 DSH
pnpm probe:bridge       # 11 场景，自动拉起/清理临时 dsh（约 75s）
npx tsc -p tsconfig.base.json --noEmit
# 定向：node tools/bridge-probe/bridge-probe.mjs --only q1-open,q1-continued,pair-race,multi-device,r6
```

常见问题：
- probe 需要能读到安装的 DSH dsh-web-app/presets/standard.patch.yml（用于 timed 覆盖）；DSH 升级后若该文件布局变化，probe 会明确报错而不是静默降级。
- 端口 3999/3780/3781 被占：先杀残留 node/dsh；probe 结束会确认释放。
- dsh: ... patch: entry "dsh-proxy-monitor" not found 是用户全局 profile 的既有 warning，与本插件无关。

## 8. 已知问题 / 风险 / 待验证（⏳）

- ⏳ timed 提问的 attachWait 未实现；bridge 不认领前台等待（依赖 DSH 自身超时）。
- ⏳ legacy（非 timed）提问不进入投影；无会话订阅事件时只能 closed-unconfirmed。
- ⏳ bridge 重启后从投影恢复 pending 未实现；旧卡按 pending/list 对账。
- ⏳ 主机/TLS 私钥仍存 bridge-state.json（0600 best-effort），未接 credentials provider；admin API 无额外鉴权。
- ⏳ 无持久审计；probe 使用默认 DSH profile（会新增测试会话）；未做 Android/弱网/大事件压测。
- ⏳ 伪造 hostProof 的手机侧拒绝未单独注入（probe 用真实 proof 验签；security §15 #2 记 ◐）。
- ⏳ App 侧吊销清理/reducer 展示契约属 P2；R7/R8、Gateway、推送未做。

## 9. 下一位接手的最小起手步骤

```powershell
cd D:\dev\agentPrograms\dsh_mobie
git log --oneline -6
pnpm test:unit; npx tsc -p tsconfig.base.json --noEmit; pnpm probe:bridge
```

先读：docs/archive/handoff/README.md → docs/shared/implementation-facts.md §J → docs/shared/protocol.md §8.5/§11/§14.8 → docs/archive/reports/p1-bridge-report.md →
packages/dsh-mobile-bridge/src/pending.ts / pairing.ts / bridge.ts。

## 10. 未完成 / 未提交 / 后台进程状态

- 未完成：见 §8（attachWait、投影恢复、持久审计、App/Gateway）。
- 未提交：docs 改动随本文件所在提交；代码/测试已提交 b3bc278。无其它未提交代码。
- 后台进程：probe 已 kill 临时 dsh 及子进程；3999/3780/3781 无监听；无 wrangler/probe 残留。
