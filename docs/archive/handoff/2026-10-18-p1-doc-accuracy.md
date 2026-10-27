# 2026-10-18 · P1 文档准确性修复 + 测试覆盖补强（验收“有条件通过”项）

> 文档状态：历史归档（2026-10-27 整理）。正文保留原记录时点的方案、结论与验证范围；其中“当前”“未实施”和待办不代表现状。当前入口见[文档中心](../../README.md)，功能状态见[现状表](../../shared/feature-matrix.md)。

## 1. 元信息

- 完成时间：2026-10-18 23:20（Asia/Shanghai）
- commit：`8ee0c3d`（测试/探针/压测脚本 + 配对限速桶修复）；本文档所在 docs 提交见 `git log -1 -- docs/handoff`。
- git status：提交前仅 docs 修改；代码/测试已提交 `8ee0c3d`。
- DSH `0.2.1-rc.2`；Node `v24.18.0`；pnpm `11.7.0`；Windows 11 x64。
- 临时端口：dsh `3999`、bridge `3780`、admin `3781`；已释放。

## 2. 本次目标与完成度（验收反馈逐条）

| 反馈 | 状态 | 处理 |
|---|---|---|
| protocol §2.1 P1 TLS / §5.3 content / §7.3 answers / §7.4 REPLY_QUEUED 过期标记 | ✅修复 | 全部改为 ✅（指向 P1 报告/单测；REPLY_QUEUED 明确“单测覆盖，probe 不构造”） |
| facts §H4 owner 客户端“待 P1 原型验证” | ✅修复 | 改为 ✅已运行验证（bridge-probe + owner-client-lab） |
| feature-matrix A6 ⏳P1 原型验证 | ✅修复 | 改为 ✅ P1 已运行验证 |
| protocol §11.1 #6 “限速/过期单测”无对应测试 | ✅补测试 | 新增 pairing 过期/限速/成功清零单测；另加仓库内压测脚本 |
| protocol §11.1 #8 “seq 缺口单测”无对应测试 | ✅补测试 | 新增 sessions.test.mjs（gap→sub_end resync-required，gap 不转发） |
| security §15 #4 / #10 过度声称 | ✅对齐 | #4 引用真实单测+压测；#10 明确 cancel→closed-unconfirmed 为单测覆盖，probe 只覆盖 durable settled 方向 |
| 报告时间戳双 Z / 旧运行数据（84 条、phase2=105） | ✅修复 | 改为最终运行窗口与「随环境变化」表述；basic/r1 行注明历史/本轮实际值 |
| changelog 引用 .tmp 压测脚本不可复现 | ✅修复 | 新增 `tools/bridge-probe/stress-pairing-race.mjs` + `pnpm stress:pairing`，旧条目改为引用它 |
| owner-client-lab 硬编码 C:\Users\nomit | ✅修复 | 删除硬编码 fallback，保留 APPDATA/--dsh-bin |
| 正式场景缺 q1-nosub / device-revoke | ✅补齐 | probe 新增两个场景，共 13 个 |
| 双审批并发（同 session 两个同工具审批）残余风险 | ⏳未覆盖 | 报告/handoff 如实标注，建议后续补用例 |

最终基线：`pnpm test:unit` 26/26；`pnpm stress:pairing` failures=0；`pnpm probe:bridge` 13/13 PASS（2026-10-18T15:10:17.871Z–15:11:37.988Z）。

## 3. 变更清单

- `packages/dsh-mobile-bridge/src/pairing.ts`：成功 claim 清零来源 IP 失败桶（修复误伤合法 claim）。
- `packages/dsh-mobile-bridge/src/pending.ts`：新增 `cancelGraceMs` 测试钩子（默认 3000ms，行为不变）。
- 测试：新增 `sessions.test.mjs`；`pairing.test.mjs` +5（过期/限速/成功清零/并发等）；`pending.test.mjs` +2（REPLY_QUEUED、cancel→closed-unconfirmed）；共 26。
- probe：新增 `q1-nosub`、`device-revoke`；README 更新（13 场景、stress/unit 命令）。
- 新脚本：`tools/bridge-probe/stress-pairing-race.mjs`；root `pnpm stress:pairing`。
- `tools/owner-client-lab/owner-client-lab.mjs`：删除硬编码用户路径 fallback。
- 文档：protocol/security/facts/feature-matrix/report/changelog/README/handoff 同步。

## 4. 关键决策与理由

- 对“过度声称”选择**补真实测试**而非降级：限速/过期、seq 缺口、REPLY_QUEUED、cancel 宽限都可低成本单测；这样文档的 ✅ 与仓库内容一致。
- q1-nosub/device-revoke 进正式 probe 场景，防止后续回退；压测脚本入仓库，替代 gitignore 的 .tmp 脚本。
- 压测发现的是实现缺陷（成功 claim 未清空 IP 失败桶），不是测试问题；修复后文档 §11.1 #6 的 ✅ 才真正成立。

## 5. DSH 源码核实

本轮无新增 DSH 源码事实；沿用 §J（timed 工具/投影/audit 事件/Agent.id）。测试新增的是 bridge 自身行为契约。

## 6. 证据（真实进程 vs 模拟）

**真实进程/真实模块（✅）**：`node --test` 26/26；`pnpm stress:pairing` failures=0；`pnpm probe:bridge` 13/13（真实 dsh web/LLM/审批/重启）。
**模拟/替代**：手机=Node probe；桌面=第二个官方 owner 客户端；R3 后台退出=WS 断开；timed preset 仅测试夹具。
证据：`.tmp/bridge-probe/{progress.log,evidence.log,result.json}`（token 脱敏）、`.tmp/pairing-stress-data` 运行后自动清理、报告/本文件。

## 7. 运行手册

```powershell
pnpm install
npx tsc -p tsconfig.base.json --noEmit
pnpm test:unit           # 26
pnpm stress:pairing      # 100x2 / 100x8 / two-device 100
pnpm probe:bridge        # 13 场景，自动拉起/清理临时 dsh
# 定向：node tools/bridge-probe/bridge-probe.mjs --only q1-nosub,device-revoke
```

## 8. 已知问题 / 风险 / 待验证（⏳）

- ⏳ 同 session 两个同工具审批**并发**时，durable 匹配按 sessionId+toolName/callId，仍有残余风险；建议补「双审批并发」用例。
- ⏳ timed attachWait 未实现；legacy 无订阅提问只能 closed-unconfirmed；bridge 重启后投影恢复 pending 未实现。
- ⏳ 主机/TLS 私钥存储、admin 鉴权、持久审计未变；App 侧吊销清理/reducer 属 P2；R7/R8/Gateway 未做。

## 9. 下一位接手的最小起手步骤

```powershell
cd D:\dev\agentPrograms\dsh_mobie
git log --oneline -5
pnpm test:unit; pnpm stress:pairing; pnpm probe:bridge
```

先读：docs/archive/handoff/README.md → docs/shared/protocol.md §11.1/§14.8 → docs/archive/reports/p1-bridge-report.md → packages/dsh-mobile-bridge/test/。
下一步：P2 App LAN MVP（Expo/RN、reducer、扫码配对、真机 R1–R5/R7）；或补双审批并发用例。

## 10. 未完成 / 未提交 / 后台进程状态

- 未完成：见 §8。
- 未提交：docs 随本文件所在提交；代码/测试已提交 8ee0c3d。
- 后台进程：probe 已清理临时 dsh；3999/3780/3781 无监听；无残留 probe/wrangler。
