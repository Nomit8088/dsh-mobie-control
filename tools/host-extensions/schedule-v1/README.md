# DSH 调度管理扩展 v1

本目录为实际 DSH `0.2.1-rc.2` 的 `@deepseek-ai/dsh-schedule` 提供可重放、版本与 SHA-256 锁定的维护补丁。它修改现有 `ScheduleService`、同一个 schedule storage domain、原有定时器及 Typert 远程描述；不另建 scheduler。上游安装包没有分发原始 TypeScript，因此使用可读扩展源码加严格锚点的产物变换，拒绝猜测其他版本。

## 文件与维护

- [runtime.mjs](runtime.mjs)：暂停/恢复、完整记录与状态 CAS、手动投递的持久去重。
- [remote.mjs](remote.mjs)：在原有生成 schema 上扩展真实 host/client Typert 描述和严格解析器。
- [contract.d.ts](contract.d.ts)：公开 contract 与持久账本类型。
- [patch.mjs](patch.mjs)：固定输入哈希、源码变换、声明与发现元数据同步。
- [install.mjs](install.mjs)：只读检查、受控应用、幂等重入和外来修改拒绝。
- [schedule-host.test.mjs](schedule-host.test.mjs)：复制真实安装包后，用真实 Cordis、DomainFacility、JsonStorageBackend 验证行为。

升级上游时必须重新读取实际模块与生成元数据，在新版本独立扩展目录更新哈希、锚点、类型和测试。不能只改版本号绕过校验。npm 重装可能覆盖补丁；bridge 必须按真实 `capabilities()` 发现能力。

## 对 bridge 的版本化 contract

`capabilities()` 同步返回 `{ version: 1, pause: true, resume: true, run: true }`。v1 同时承诺 `update/delete` 支持下述完整 CAS。原有 `catalog/history/list/update/delete` 均保留，新增 `pause/resume/run` 均为真实 Typert remote endpoints，`catalog` 支持 `paused`。

控制请求包含 `{ sessionId, id, expected, expectedStatus }`，其中 `expected` 必须是完整、纯 `ScheduleRecord`，不混入 catalog 的 `sessionId/status/lastDelivery`；`expectedStatus` 为 `active | paused | inactive`。在宿主原有串行事务队列中比较完整记录和状态，匹配后修改。缺失、跨 session 和冲突均明确返回错误，不能当作成功。

| 方法 | 请求与结果 |
| --- | --- |
| `pause/resume` | 完整控制请求；返回 `{ id, changed, record, status }` 或错误 |
| `update` | 原有编辑字段及完整 `expected`，v1 调用方额外传 `expectedStatus`；返回原有结果 |
| `delete` | 原有绑定及完整 `expected/expectedStatus`；可返回 `schedule_conflict` |
| `run` | 控制请求加 `requestId`；返回 `accepted/unknown` 或明确错误 |

为兼容原生旧客户端，宿主 `update.expectedStatus`、`delete.expected/expectedStatus` 在 schema 中仍可省略；手机 bridge 应始终发送完整 CAS，且未确认 v1 时不得声称支持 CAS 删除。这里只做记录值与状态 CAS，不提供额外单调 revision，发生 ABA 后相同值仍视为匹配。

`inactive` 仍代表已结束，不能恢复或立即运行。`paused` 保留原 id、规则、目标时间和全部历史，不会被原定时器扫描；其 `scheduledAt` 是保留目标，不应显示为正在等待触发的 next fire。暂停期间允许改标题、提示和计划，仍保持暂停。恢复重新启用原目标：未来目标正常等待；过期的一次任务补投一次并结束，周期任务遵循上游 latest-only 合并，不补发每个遗漏间隔。归档会清除 active 和 paused 项，防止归档后恢复。

`run` 支持 active 和 paused，保留规则、状态和原 next target。执行前将 `requestId`、完整 expected 的规范化表示及状态写入原 task 的 `runRequests` 账本，初始 outcome 为 `unknown`；随后才创建 `source.kind = schedule` 的真实提醒消息、调用原会话 `followup`、等待 `sessions.flush()`。确认持久 inbox 后，在同一 task 写入一条原生 delivery history 及 accepted 账本结果：

```ts
{ id, requestId, outcome: 'accepted', messageId, deliveredAt }
{ id, requestId, outcome: 'unknown' }
```

`accepted` 表示 durable inbox 接受，不表示模型开始、成功或完成。手动 history 的 `scheduledAt` 是手动投递时刻，原计划的 target 保持不变。history 仍使用宿主既有保留策略和分页。

同一 `requestId` 的相同请求返回原结果，不再次投递；不同 expected/status 返回 `request_conflict`。flush 失败、取消、进程在 reservation 后中断或最终 history 写入失败，都保留 `unknown` 且不得自动重放；unknown 无 messageId/deliveredAt。此选择提供至多一次尝试，不保证每个请求最终送达。unknown 可能已进入 inbox，但没有确定的 history acknowledgment，不得伪报失败后自动另起 requestId。每个 schedule 最多保留 1000 个手动请求，包含 accepted 和 unknown，不淘汰去重记录；达到上限返回 `run_limit_reached`。删除 schedule 时按原语义连同历史和账本删除。

## 检查与安装

从仓库根运行；以下第一条仅校验版本、源哈希与可重放输出，不写目标：

```bash
node tools/host-extensions/schedule-v1/install.mjs --host-root C:/path/to/dsh --check
node tools/host-extensions/schedule-v1/install.mjs --host-root D:/controlled-copy/host --apply
```

`--apply` 只应在已确认的目标执行。本任务仅应用 `.tmp` 副本，未修改当前全局安装、未重启宿主。未来实际部署需由主任务协调维护窗口、停止宿主并备份现有数据后执行明确目标的 apply，再重启原宿主；不能用另起服务代替当前 GUI。目录内安装器不会自动停启任何服务。

安装器预检全部受控文件，首次保留 `.dsh-mobile-schedule-v1-upstream` 原始副本；逐文件校验并以临时文件加 rename 写入。重复应用已完成版本返回 `already-applied`；中断时可用原始副本重建相同输出后再次运行。它不是跨文件原子发布，实际部署期间必须保持宿主停止。出现未知版本、原始哈希不匹配或外来修改会在写入前拒绝；应核对上游变化，不覆盖修改。

paused/runRequests 属于原 domain 的新增持久字段。旧宿主 schema 不能安全读取扩展后数据，因此不能只恢复旧代码做回滚。无内置卸载或自动数据降级；如需回退，使用同一维护窗口内成套恢复的代码与数据快照，并评估恢复快照对已投递消息和手动去重的影响，不能仅丢弃账本后重试 unknown。

## 真实模块验证

需要原始版本的可读安装，环境变量指定源宿主；测试只读源并在独立 `.tmp/schedule-extension-*` 副本应用：

```bash
DSH_SCHEDULE_TEST_HOST=C:/Users/nomit/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh node --test tools/host-extensions/schedule-v1/schedule-host.test.mjs
```

测试使用真实宿主 ScheduleService、实际 domain schema、实际磁盘 JSON 原子存储和真实 host/client 远程解析器。仅会话 inbox 使用写盘夹具，不调用模型和真实会话；没有启动新 server。覆盖幂等安装、错误版本及外来修改拒绝、元数据与严格 codec、公开 package exports 和生成 remote 声明的真实 TypeScript 消费者编译、暂停与记录/状态冲突、暂停编辑/删除、并发手动请求去重、unknown 重启去重、reservation/final commit 失败、原 timer 排除 paused、恢复 overdue latest-only、归档暂停任务清理。副本及测试数据结束后自动清理。真实宿主重新加载、bridge 传输端到端、APK 和设备验证由主任务另行报告。
