# Bot–Bridge–DSH A2A P0 基线与契约差异

状态：P0 只读基线，基于当前工作树源码、测试和维护文档。本文不代表第一期功能已经实现，也不修改 DSH 源码。

审计时间：2026-12-20（Asia/Shanghai）

## 1. 已核对的事实

| 范围 | 当前事实 | 证据 |
| --- | --- | --- |
| Bot Bridge 通道 | 普通 Bot 使用 `/mobile/bot-v1`，现有 capability 是 `bot/v1/dsh-dispatch`。 | `packages/mobile-protocol/src/bot-dsh.ts` |
| 现有观察 | Bridge 已有 `coord/observe`，按 `sessionId + requestId` 返回单条观察记录。它是原请求查证账本，不是 DSH Timeline。 | `bot-dsh.ts`、`packages/dsh-mobile-bridge/src/bridge.ts`、`packages/bot-runtime/src/coord-service.ts` |
| Timeline 来源 | 工作台 `session/timeline/get` 由 `CollaborationService` 调用宿主 `timeline.stateOf(agent.session).view`。 | `packages/dsh-mobile-bridge/src/collaboration.ts` |
| Timeline 投影 | 当前摘要含树、任务、讨论和报告，保留完整活动树，超预算时标记 `truncated`。 | `packages/mobile-protocol/src/timeline.ts`、`collaboration.ts` |
| Runtime 协调 | `coord_goal`、`coord_item`、`coord_event` 已有稳定 Runtime goal/item/revision/seq，且保存原 request、sourceRef、host/session binding 和观察记录。 | `packages/bot-runtime/src/coord-ledger.ts` |
| 后台观察 | `CoordService.tick()` 每秒检查普通 DSH item，并通过原 `requestId/sessionId/hostId` 调用 `dsh.observe`。当前没有 Timeline summary 观察器。 | `packages/bot-runtime/src/coord-service.ts` |
| Gateway | Gateway 已投影账号、Bot、host grant、grant epoch、policy revision 和 bot-dsh lease。 | `packages/gateway/src/platform-bot-dsh.ts`、`platform-control.ts` |
| App | App 已有 `coord-view` 任务状态和工作台 Timeline 读取，但两者仍是两个事实域。 | `apps/mobile/src/store/bot-coord.ts`、`platform-business.ts` |

## 2. 契约差异

| 需求契约 | 当前状态 | 差异与实现依赖 |
| --- | --- | --- |
| `bot/v1/dsh-timeline-read` | 未发现该 capability 常量、协商字段或 Bridge Bot RPC。 | P1 先在 `mobile-protocol` 定义严格 schema、旧端降级和错误码。 |
| `session/timeline/summary` | 未加入 `BOT_DSH_METHODS`，Bridge Bot handler 未暴露该方法。 | P2 复用 `CollaborationService` 的读取投影，但必须为 Bot lease 增加独立只读入口和绑定复核。 |
| `taskId` | Runtime `goalId/itemId` 与受管任务 `taskId` 已存在，普通 DSH coord item 没有稳定 A2A `taskId` 字段。 | P1 冻结新字段映射，禁止把 `goalId`、受管 `taskId` 或 DSH sessionId 互相冒充。 |
| `attemptId` | 当前普通派发使用 `requestId`、`runId` 和 coord event revision，未形成独立 attempt 坐标。 | P1 定义 attempt 生命周期。P3 持久化首派、恢复和未知结果的独立 attempt。 |
| `sourceRef` | `CoordSource.sourceRef` 已存在，普通派发默认由 source message 或 request 派生。 | P1 固定格式、摘要和不可重绑定规则。 |
| DSH binding | `CoordBinding` 已有 host、grant、account/node/bot epoch、switch revision、workspace/session 部分字段。 | P1 补齐 workspace/tree/session 绑定版本和 lease 语义，P2 在 Bridge 复核。 |
| Timeline summary | `SessionTimelineValue` 已有树、任务、报告、`truncated` 和 `error`。 | 需要独立 `TimelineSummary`，不能把 Runtime `revision/lastSeq` 当 Timeline revision。 |
| `snapshotDigest` | 当前完整 `SessionTimelineValue` 没有 digest。 | P1 定义 digest 字段，P2 仅对完整 canonical 快照计算，截断时不得计算整体进度证明。 |
| 新鲜度 | Runtime item 有 `current/stale/offline`，工作台 Timeline 没有统一 freshness。 | P1 冻结 `fresh/stale/unknown/revoked`，P3 保存观察时间和变化检测。 |
| 人工介入 | DSH pending 已有原工作台能力，coord item 只有 `pending: approval/question`。 | P1 定义 `HumanInteraction`，P3 只生成提示和入口，不代答。 |
| evidence/finalization | Coord event 有 `evidenceRef` 和 `final` 防线，但没有独立 EvidenceRecord/TaskFinalization 模型。 | P1 冻结类型，P3 聚合 Timeline、执行、测试、审批和交付证据后才完成。 |
| 未知结果 | 现有写入和 coord observe 已禁止自动重放。 | 新 Timeline 读能力必须保持只读。P3 恢复只能查原 task/attempt/session/request。 |
| Gateway 投影 | 有 DSH dispatch lease 和撤权机制。 | P5 只扩展 capability 与 read lease 投影，task writes/files/queue 保持关闭。 |
| App 任务中心 | 已有 coord/task 视图和工作台跳转。 | P4 接入新的 Timeline summary、freshness、阻塞、input-required 和未验证项。 |

## 3. 依赖图

```text
P0 基线与契约冻结
  └─> P1 mobile-protocol
        ├─> P2 Bridge Timeline read RPC
        ├─> P3 Runtime binding/watch/evidence/finalization
        ├─> P4 App task center
        └─> P5 Gateway capability/lease projection
              └─> P6 Bridge + Runtime + Gateway + App loopback integration
                    └─> P7 real Tailnet / installed DSH / signed APK / Android device

P8 standard A2A facade remains optional after P6 stability.
```

## 4. 明确的禁止项检查

- 未发现需要修改 DSH 源码的必要性。实现应继续通过现有 `dsh-mobile-bridge` Host plugin。
- 当前代码和文档已区分 `coord` Runtime revision/lastSeq 与 DSH Timeline 投影。新协议不得合并这两个 revision 空间。
- 当前没有把 Timeline `done`、accepted、turn end、session close 或 execution succeeded 单独作为整体完成的依据。
- 当前未知写结果沿原 request/session 查证，未发现自动重发路径。新增观察器不得改变这一点。
- 宿主审批和提问仍由 `/mobile/v3` 工作台处理，Bot 通道不能代答。
- 当前工作区已有用户修改，P0 审计未清理、回滚或覆盖这些修改。

## 5. P0 结论与门禁

P0 契约方向可以冻结，但第一期协议 capability、Timeline summary、task/attempt binding、snapshotDigest、HumanInteraction、EvidenceRecord 和 TaskFinalization 尚未实现。Bridge、Runtime、App 和 Gateway worker 的实现依赖均未满足，因此不能把设计文档或现有 `coord-view` 结果报告为 A2A 闭环完成。

进入 P1 的门禁是

1. 使用独立 worktree 的 worker 修改范围已登记，且协议文件由单一 owner 负责。
2. `mobile-protocol` 完成 schema、错误码、旧端降级和 protocol tests。
3. 中控复核 `git diff`、`git diff --check`、协议 build/typecheck/tests 后，才派发 Bridge、Runtime、App 和 Gateway。

## 6. 调度环境限制

本轮尝试按用户要求加载 Orca worker，但当前环境没有 `orca-ide`、`orca` 或 `ORCA_CLI_COMMAND`，命令返回 `command not found`。在 Orca 恢复前不使用普通子代理替代 Orca，也不把 P1–P6 标记为已派发。
