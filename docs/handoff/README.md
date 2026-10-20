# 会话交接索引（docs/handoff）

> 每个会话/里程碑一个文件；**新会话第一步：读本索引最新条目，再读 [implementation-facts.md](../implementation-facts.md)**。
> 标记：✅源码确认 / ✅已运行验证 / ⏳待验证。真实进程验证与 mock/模拟必须分开写。

| 日期 | 主题 | 代码 commit | 状态 | 下一步 | 文件 |
|---|---|---|---|---|---|
| 2026-10-20 | **C13 部署产物 + P3 安全加固文档**：`deploy/` systemd/Docker/compose/runbook；admin loopback + bearer、worker credential、限速、审计；纠偏 P3a 已落地、推送/真机 4G 未做 | 未提交（docs + deploy） | ✅ 文档与部署产物；公网实装 / 真机 4G / 推送 ⏳ | 按 runbook 装 8443；真机 4G；Mi Push 仍未做 | [../deploy/README.md](../deploy/README.md) · [2026-10-20-p3-gateway-impl.md](./2026-10-20-p3-gateway-impl.md) |
| 2026-10-20 | **插件打包化 + DSH Web 配置页 + 设备管理页 + admin token**：`dsh plugin add` 自动识别、Plugins 内配置页、`/admin/bindings` 设备管理、token 鉴权 | 未提交（工作区改动） | ✅ 单测 61/61、admin 35/35、真实浏览器 + 重启验证；未提交 ⏳ | 提交拆分；P3 Gateway；真机验收 | [2026-10-20-bundle-and-web-config.md](./2026-10-20-bundle-and-web-config.md) |
| 2026-10-20 | **P3 实现**：工作区分类/筛选/默认工作区 + 审批中心分组 + 外部作答结果回填 | 未提交（工作区改动） | ✅ 真实 DSH r9 10/10；单测 47+195 全绿 | 模拟器/真机 UI 实测 | [2026-10-20-p3-workspace-impl.md](./2026-10-20-p3-workspace-impl.md) |
| 2026-10-19 | 会话按工作区分类/筛选 + 新会话默认工作区：需求冻结 + 协议定稿（无代码） | 未提交（docs 改动） | ✅ 协议与事实定稿；实现 ✅ 已被 2026-10-20 接续 | （已完成） | [2026-10-19-workspace-selection.md](./2026-10-19-workspace-selection.md) |
| 2026-10-19 | 新 UI「是否必须真机才能看」验证 + 黑底隐形文字修复（4 处 `text()` 缺色） | 未提交（工作区改动） | ✅ 模拟器真实渲染验证；真机 ⏳ | 给 `text()` 加默认色或 lint 规则；P3 | [2026-10-19-ui-preview-vs-device.md](./2026-10-19-ui-preview-vs-device.md) |
| 2026-10-18 | P2 Android App LAN MVP（Expo/RN、S29 reducer、原生 pinned TLS/Ed25519、模拟器验收） | `f2a9842`（代码/工具）+ docs 提交 | ✅ 模拟器验收；真机 ⏳ | 真机 R1–R7（Doze/卸载/相机/Wi-Fi）、release/R8；或 P3 | [2026-10-18-p2-lan-mvp.md](./2026-10-18-p2-lan-mvp.md) |
| 2026-10-18 | P1 文档准确性修复（过期标记/过度声称/报告数字）+ 测试补强（26 单测、13 probe 场景、配对压测） | `8ee0c3d`（测试/探针）+ docs 提交 | ✅ 文档有条件通过项已修；实现验收已通过 | P2：Expo/RN App LAN MVP（reducer、真机 R1–R5/R7） | [2026-10-18-p1-doc-accuracy.md](./2026-10-18-p1-doc-accuracy.md) |
| 2026-10-18 | P1 第二轮独立验收修复（提问结算/并发配对/吊销闭环 + probe 断言/单测） | `b3bc278`（代码+测试）+ docs 提交 | ✅ 3 blocking 全修复；probe 11/11、单测 19/19 通过 | P2：Expo/RN App LAN MVP（reducer、真机 R1–R5/R7、App 侧吊销清理） | [2026-10-18-p1-acceptance-fixes.md](./2026-10-18-p1-acceptance-fixes.md) |
| 2026-10-18 | P1 Host bridge 原型 + LAN 鉴权 + bridge-probe 验收（R1–R6 LAN 全 PASS） | `13766a4`（+`f7625d4` fix） | ✅ P1 原型完成；R7/R8 未做 | P2：Expo/RN App LAN MVP（扫码配对、reducer、真机 R1–R5/R7）；P3：Gateway/多电脑/小米推送 | [2026-10-18-p1-bridge-probe.md](./2026-10-18-p1-bridge-probe.md) |
| 2026-10-18 | 设计/协议/事实文档冻结（P0 之前） | `f73f66c`（另有 `05ca390`、`46a1a74`） | ✅ 文档基线（无代码） | 被 P1 里程碑接续 | [../changelog.md](../changelog.md) 历史条目 |

## 约定

- 文件名：`YYYY-MM-DD-p<阶段>-<topic>.md`；内容至少覆盖 10 节（元信息/完成度/变更/决策/源码核实/证据/运行手册/风险/起手步骤/未完成与进程状态）。
- 结束会话前：终止临时 dsh/bridge-probe/wrangler 等进程，确认端口释放，并在此文件写清理结果。
- 交接文档随里程碑一起 commit；若无法提交，至少在最终回复给出路径与摘要。
