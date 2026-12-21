# Bot–Bridge–DSH A2A 实现与调度台账

状态：过程纠偏记录。本文不把 root 直改结果包装成 worker 交付，也不把本地回环包装成真实环境验收。

## 调度事实

用户原始要求是使用 Orca worker 和独立 worktree，要求每个 worker 声明父任务、依赖、文件范围、验收命令和完成条件，完成后由中控复核 diff、测试、协议同步和越界情况。

当前环境没有 `orca-ide`、`orca`、`orca-dev`，也没有 `ORCA_CLI_COMMAND` 或 `ORCA_DEV_REPO_ROOT`。用户随后明确 Orca 已卸载。因此本轮没有实际创建 Orca worker、独立 worktree、worker 分支或 worker 汇报。

P1–P6 的代码修改是 root 会话直接完成的。它们的本地测试结果可以作为实现证据，不能作为满足原始 worker 调度流程的证据。

## 实现状态

| 阶段 | 当前事实 | 本地证据 | worker 状态 |
| --- | --- | --- | --- |
| P0 | 完成只读基线、契约差异和依赖图 | `bot-bridge-a2a-p0-baseline.md`、docs check | 未派发 |
| P1 | Protocol 源码和测试已修改 | protocol build、typecheck、聚焦测试 | root 直改 |
| P2 | Bridge Timeline summary 只读路径已修改，增加 capability、scope digest 和 workspace/projection fail-closed 门禁 | Bridge build、typecheck、tests | root 直改 |
| P3 | Runtime observer、watch 和 finalization gate 已修改 | Runtime build、typecheck、observer tests | root 直改 |
| P4 | App Timeline card 和任务中心 helper 已修改 | App typecheck、聚焦测试、Android JS export | root 直改 |
| P5 | Gateway capability projection helper 已修改 | Gateway build、typecheck、聚焦测试 | root 直改 |
| P6 | 合成 loopback 已添加 | `a2a-loopback.test.mjs`、部分 `pnpm verify` | root 直改，未完成全绿 |
| P7 | 真实验收清单已添加，真实环境未执行 | `a2a-real-acceptance.md` | blocked |
| P8 | 未安排 | 第一阶段范围外 | pending |

## 已知验证限制

- `pnpm docs:check` 和 `git diff --check` 已通过。
- 协议、Bridge、Runtime、App 和 Gateway 的局部构建/类型检查及聚焦测试已通过。
- Android JS export 已通过。它不代表签名 APK 或真机通过。
- `pnpm verify` 的 Gateway Chromium 用例受 Playwright headless shell 缺失影响，APK signing 用例受 `apksigner` 缺失影响。完整命令不能记为全绿。
- 真实 Tailnet、安装版 DSH、Mac、Windows、Gateway 部署、签名 APK 和 Android 真机没有证据。

## 评审缺口修复状态

评审指出的代码缺口已按当前架构收紧，并通过聚焦回归。仍缺少真实部署中的 Runtime projection authority：

- Timeline capability 现在有独立的 `bot/v1/dsh-timeline-read` offer/accepted 字段和 HTTP capability header，旧端缺失时保持降级。
- Bridge summary 入口在 handler 层强制当前连接协商 Timeline capability，校验连接 scope digest、lease policyRevision、account/node/host/grantEpoch，并要求 workspace registry 确认 session owner。`botId`、`spaceId`、`threadId`、`policyRevision`、`bindingRevision` 只有在可信 `timelineBindingVerifier` 注入时放行，缺少 authority 时 fail-closed。
- Runtime Timeline observer 只接受 `session/timeline/summary` sourceRef 和已登记 projection 坐标，跨 task/attempt/session/tree 或未登记坐标拒绝。Timeline summary 叶节点计算排除 `retired`，并按 DSH `measureAll()` 的 sibling `timeShare` 归一化规则计算 weighted progress，聚焦测试覆盖 retired leaf 和不等权叶节点。
- finalization 内部解析并验证 evidence，要求当前 task/attempt、唯一 evidenceId、时间边界、finalization authority/sourceRef 和 delivery/execution/artifact/timeline evidence，不再只信调用方布尔值。

这些修复仍然是 root 直改结果，没有 Orca worker 或独立 worktree 交付证据。当前本机在线成功记录应作为单样本证据保留，不能覆盖上述通用授权门禁缺口。

## 交付口径

当前可以交付的是一组 root 直改的本地实现、局部测试证据、合成回环和真实验收清单。当前不能交付“按 Orca worker 调度并经中控合并完成的 P1–P6”，也不能交付“P7 真实环境验收通过”。

## 2026-12-20 验收复核

本次按用户要求不使用 Orca。协议、Bridge、Runtime、App 和 Gateway 的 A2A 新增聚焦测试均已执行，文档、部署和发布检查也已执行。完整 `pnpm verify` 仍因缺少 Playwright Chromium headless shell 在 Gateway 浏览器用例处停止，不能记为全绿。

代码复核发现的 capability、binding fail-closed 和 projection 关联缺口已修复并通过聚焦回归。当前仍不能把 P1–P6 提升为完整闭环验收通过，因为真实宿主、真实 lease 重跑、可信 Runtime projection authority、人在环审批/提问和设备验收证据仍不完整。

如果要满足原始流程，需要恢复 worker 编排能力，或由用户明确授权改用 root 直改流程，并重新建立每个阶段的 owner、独立工作区、worker 报告和中控复核证据。
