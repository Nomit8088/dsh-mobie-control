# 会话交接索引（docs/handoff）

> 每个会话/里程碑一个文件；**新会话第一步：读本索引最新条目，再读 [implementation-facts.md](../implementation-facts.md)**。
> 标记：✅源码确认 / ✅已运行验证 / ⏳待验证。真实进程验证与 mock/模拟必须分开写。

| 日期 | 主题 | 代码 commit | 状态 | 下一步 | 文件 |
|---|---|---|---|---|---|
| 2026-10-18 | P2 Android App LAN MVP（Expo/RN、S29 reducer、原生 pinned TLS/Ed25519、模拟器验收） | `f2a9842`（代码/工具）+ docs 提交 | ✅ 模拟器验收；真机 ⏳ | 真机 R1–R7（Doze/卸载/相机/Wi-Fi）、release/R8；或 P3 | [2026-10-18-p2-lan-mvp.md](./2026-10-18-p2-lan-mvp.md) |
| 2026-10-18 | P1 文档准确性修复（过期标记/过度声称/报告数字）+ 测试补强（26 单测、13 probe 场景、配对压测） | `8ee0c3d`（测试/探针）+ docs 提交 | ✅ 文档有条件通过项已修；实现验收已通过 | P2：Expo/RN App LAN MVP（reducer、真机 R1–R5/R7） | [2026-10-18-p1-doc-accuracy.md](./2026-10-18-p1-doc-accuracy.md) |
| 2026-10-18 | P1 第二轮独立验收修复（提问结算/并发配对/吊销闭环 + probe 断言/单测） | `b3bc278`（代码+测试）+ docs 提交 | ✅ 3 blocking 全修复；probe 11/11、单测 19/19 通过 | P2：Expo/RN App LAN MVP（reducer、真机 R1–R5/R7、App 侧吊销清理） | [2026-10-18-p1-acceptance-fixes.md](./2026-10-18-p1-acceptance-fixes.md) |
| 2026-10-18 | P1 Host bridge 原型 + LAN 鉴权 + bridge-probe 验收（R1–R6 LAN 全 PASS） | `13766a4`（+`f7625d4` fix） | ✅ P1 原型完成；R7/R8 未做 | P2：Expo/RN App LAN MVP（扫码配对、reducer、真机 R1–R5/R7）；P3：Gateway/多电脑/小米推送 | [2026-10-18-p1-bridge-probe.md](./2026-10-18-p1-bridge-probe.md) |
| 2026-10-18 | 设计/协议/事实文档冻结（P0 之前） | `f73f66c`（另有 `05ca390`、`46a1a74`） | ✅ 文档基线（无代码） | 被 P1 里程碑接续 | [../changelog.md](../changelog.md) 历史条目 |

## 约定

- 文件名：`YYYY-MM-DD-p<阶段>-<topic>.md`；内容至少覆盖 10 节（元信息/完成度/变更/决策/源码核实/证据/运行手册/风险/起手步骤/未完成与进程状态）。
- 结束会话前：终止临时 dsh/bridge-probe/wrangler 等进程，确认端口释放，并在此文件写清理结果。
- 交接文档随里程碑一起 commit；若无法提交，至少在最终回复给出路径与摘要。
