# 2026-10-22 · 公网卡顿/断连 + 首页「隐藏已归档」失效（性能与体验修复）

> 文档状态：历史归档（2026-10-27 整理）。正文保留原记录时点的方案、结论与验证范围；其中“当前”“未实施”和待办不代表现状。当前入口见[文档中心](../../README.md)，功能状态见[现状表](../../shared/feature-matrix.md)。

> 标记：✅源码确认 / ✅已运行验证（真实进程日志 + 真实注册表数据） / ⏳待验证。
> 触发：用户两条反馈 ——（1）手机 App 公网连接时网络卡顿严重、经常断连，点开会话要卡一两秒；
> （2）首页归档筛选选了「隐藏已归档」，界面上仍以「未命名会话」形式显示已归档会话。

## 1. 结论（先看这里）

两条反馈**各有独立的确定性缺陷**，都不是「网络玄学」：

1. **卡顿/断连**：每次点开会话都要传 **≈1 MiB 首屏快照**，且**同一会话在 1–3 秒内被重复订阅 2–3 次**。
   证据直接来自本机运行中的 bridge 日志（§2.1）。已改为首屏预算 **192 KiB**（-81%）+ 在途合并 +
   两端套接字 `TCP_NODELAY`/`keepAlive`。
2. **归档筛选失效**：`refreshSessions()` 在「已有刷新在途」时**直接 return**，把「切换筛选模式」那次
   刷新吞掉，列表继续描述上一个模式；叠加「刷新失败保留旧行」，已归档行就滞留在视图里。
   而用户看到的「未命名会话」**全部是 `blank=true` 且已在归档集合内的会话** —— 同一个泄漏的两种表现。
   已修：不再丢弃刷新 + 渲染层按 host 下发的 `archived` 标记重投影。

## 2. 证据（✅已运行验证）

### 2.1 bridge 日志：首屏 ≈1 MiB + 重复订阅

`GET /admin/debug`（loopback + bearer）在 2026-10-22 06:0x（UTC）的实际输出：

```
06:00:52 warn session snapshot window trimmed to 247/264 records (994836B, budget 996147B)
06:00:54 warn session snapshot window trimmed to 247/264 records (994836B, budget 996147B)
06:02:47 warn session snapshot window trimmed to 253/264 records (980109B, budget 996147B)
06:03:07 warn session snapshot window trimmed to 253/264 records (980109B, budget 996147B)
06:05:12 warn session snapshot window trimmed to 253/264 records (980109B, budget 996147B)
06:05:16 warn session snapshot window trimmed to 253/264 records (980109B, budget 996147B)
06:08:17 warn session snapshot window trimmed to 250/262 records (969542B, budget 996147B)
06:08:18 warn session snapshot window trimmed to 250/262 records (969542B, budget 996147B)
06:08:20 warn session snapshot window trimmed to 250/262 records (969542B, budget 996147B)
```

- 预算 = `outboundMaxBytes(1 MiB) × 0.95`；即**每次 open 都顶到上限**才被裁剪；
- 相隔 2–3 秒的重复条目 = 同一会话被重复 `session/subscribe`；
- 同段日志还有多次 `phone disconnected … code=1006`（06:03:39 / 06:06:25 / 06:10:00 / 06:15:17），
  与「经常断连」吻合；relay 链路为 `transport=relay`。

### 2.2 注册表实测：无标题行 == blank == 已归档

`~/.dsh/storages/workspace.json`：`workspaceIds` 19、记账会话 557、`archivedSessionIds` **553**。
`~/.dsh/storages/session_projcache.json`：263 条会话投影。交叉核对：

| 组合 | 条数 |
|---|---|
| `blank=true` 且无标题 | **4** |
| `blank=true` 且有标题 | 0 |
| `blank=false` 且无标题 | **0** |
| `blank=false` 且有标题 | 259 |

且这 4 条 blank 会话**全部已在 `archivedSessionIds` 内**。⇒ 界面上的「未命名会话」不是
「标题丢失」的普通会话，而是**本该被 `hide` 挡住的 blank+archived 行**。

## 3. 根因

### 3.1 归档筛选（两条叠加）

**(a) 刷新被丢弃**（`apps/mobile/src/store/store.ts`）：

```ts
async refreshSessions() {
  const scope = controlScope();
  if (scope === null || get().sessionsLoading) return;   // ← 罪魁
  const request = ++sessionsRequest;
  ...
}
```

`setArchivedFilter(mode)` 先 `set({ archivedFilter })`，再 `refreshSessions()`。若此刻已有刷新在飞
（`sessionsLoading === true`），这次刷新**静默 return**，`session/list` 从未带新模式发出 ⇒ 列表继续
是上一个模式的结果。用户看到的正是「我选了隐藏已归档，但它没生效」。

**(b) 失败保留旧行**：store 有意不在瞬时网络错误时清空列表（正确行为，避免白屏），
于是 (a) 发生后旧行会一直留着，直到某次成功刷新。

### 3.2 卡顿/断连

- **首屏过大**：`snapshotBudgetBytes` 只受 `outboundMaxBytes`（1 MiB）约束。DSH 的 `maxMessages: 50`
  按**消息条数**取窗口，而一条 assistant 消息会拖上整轮 `turn/step/tool/request-header` 事件，
  真实会话 50 条消息 ≈ 1 MiB（§2.1 实测 247/264 条 = 994 836 B）。公网/中继上这一帧要
  「构建 → 序列化 → 中继 → 解析」全走完才能渲染。
- **重复订阅**：store 的 `subscribeSession()` 与重连/resync 路径可在同一 tick 内各发一次
  `session/subscribe`，每次都是一整个快照。
- **Nagle**：mobile/v1 是小 JSON 帧的请求/响应 + 流式协议，`TCP_NODELAY` 未显式开启时小帧会被
  压到上一个段被 ACK 之后，在蜂窝/中继上表现为「每次点击慢一拍」。

## 4. 改动

| 文件 | 改动 |
|---|---|
| `apps/mobile/src/store/store.ts` | `refreshSessions()` 去掉 `sessionsLoading` 早退；只按 `sessionsRequest` 取最新响应 |
| `apps/mobile/src/ui/codex/session-organization.ts` | 新增纯函数 `applyArchivedFilter(sessions, mode)` |
| `apps/mobile/src/screens/CodexControlScreen.tsx` | 列表管线插入 `applyArchivedFilter` 兜底 |
| `apps/mobile/src/protocol/app-client.ts` | `openSession()` 在途合并（`openingSessions`），teardown/reset 时清空 |
| `packages/mobile-protocol/src/constants.ts` | 新增 `DEFAULT_SNAPSHOT_MAX_BYTES = 192 * 1024` |
| `packages/dsh-mobile-bridge/src/sessions.ts` | 拆出 `frameBudgetBytes` / `snapshotBudgetBytes`；`page()` 用帧预算 |
| `packages/dsh-mobile-bridge/src/config.ts` / `types.ts` / `bridge.ts` | 新增 `snapshotMaxBytes`（`.volatile()`，可在配置页改） |
| `packages/dsh-mobile-bridge/src/transport.ts` | `/mobile/v1` upgrade 处 `setNoDelay(true)` + `setKeepAlive(true, 30s)` |
| `packages/gateway/src/server.ts` | `/v1/uplink`、`/v1/connect` upgrade 处同样设置 |

## 5. 量化效果（✅已运行验证）

用 §2.1 的真实形态复现（264 条记录 ≈ 995 KB）：

```
OLD (0.95 MiB) -> 993600 bytes, 262 records, hasMore: true
NEW (192 KiB)  -> 193592 bytes,  51 records, hasMore: true
reduction: 81%
contiguous tail ends at cursor: true
```

真实注册表跑 `SessionService.list()`（上游 564 行，含 3 条 blank+archived 与 1 条 subagent）：

```
hide  ->  99 | archived leaked: 0 | subagent leaked: 0 | blank leaked: 0
show  -> 563 | archived marked: 464
only  -> 464 | all marked archived: true
hide+show+only consistent: true
```

渲染层兜底（模拟「切到 hide 时刷新失败」留下的旧行）：4 行 → 2 行，`archived still visible: 0`。

## 6. 验证命令与实际结果

```powershell
# 类型检查按仓库惯例跑两条：根 `pnpm typecheck` 的 include 只有 packages/*/src + tools/*，
# 不含 apps/mobile —— 本文件的 App 侧改动（store.ts / session-organization.ts /
# CodexControlScreen.tsx）根本不在它检查的文件里。当时只跑了第一条，声明是不完整的，
# 已在 2026-10-22 的冷启动条目里补验：两条现均 0 error。
pnpm typecheck                                        # exit 0（bridge/protocol/gateway）
pnpm typecheck:mobile                                 # exit 0（App，含 noUncheckedIndexedAccess）
node --test packages/dsh-mobile-bridge/test/*.test.mjs  # 190/190
node --test apps/mobile/test/*.test.mjs                 # 383/383
node --test packages/mobile-protocol/test/*.test.mjs    # 5/5
node --test packages/gateway/test/*.test.mjs            # 5/5
```

> ⚠️ 记录方式教训：`pnpm typecheck` 通过 ≠ App 代码通过类型检查。
> 改 `apps/mobile/**` 必须额外跑 `pnpm typecheck:mobile`，
> 或用 `--listFiles` 确认目标文件在检查列表内。

**回归用例都做了反向验证**（把修复临时改回旧实现，确认用例变红，再恢复）：

| 用例 | 旧代码 | 修复后 |
|---|---|---|
| `store.organization`「a refresh is not dropped…」 | ✖ 1 fail | ✔ |
| `protocol.app-client`「concurrent openSession…share ONE」 | ✖ 1 fail | ✔ |
| `protocol.app-client`「a failed open is not cached」 | ✖（合并被关时同时红） | ✔ |
| `snapshot-budget` `snapshotMaxBytes` ×3 | 新功能，无旧实现 | ✔ |
| `ui.session-organization` `applyArchivedFilter` ×2 | 新功能，无旧实现 | ✔ |

## 7. 运行手册（让改动生效）

1. `pnpm --filter @dsh-mobile/protocol build` → `pnpm --filter @dsh-mobile/bridge build`；
2. **重启 DSH web 进程**（profile 无 HMR，否则仍跑旧 `lib/`）；
3. 看 `GET /admin/debug`（loopback + `Authorization: Bearer <admin.token>`）确认新日志里
   `session snapshot window trimmed to N/M records (…)` 的字节数已降到 ~192 KiB 量级；
4. 想在公网更深的历史：插件配置页调 `snapshotMaxBytes`（默认 192 KiB），重启生效。

## 8. 风险与未完成

- **首屏变浅**：同一屏能直接看到的更早消息变少，需要向上翻页（`session/history` 未改预算）。
  这是刻意的取舍；`snapshotMaxBytes` 可调回。
- **断连的网络侧根因未消除**：运营商/NAT 空闲回收不在本次范围。本次只降低单次传输量、去掉重复传输、
  给两端套接字加 keepAlive。手机蜂窝复现仍按
  [2026-10-22-public-relay-diagnosis.md](./2026-10-22-public-relay-diagnosis.md) §6 执行。
- **真机 ⏳**：以上均为 Node/服务端实测 + 单测；Android 真机（蜂窝下点开会话耗时、弱网断连频率）
  尚未回归。
- **工作区有并发改动**：本次会话期间 `apps/mobile/src/ui/codex/AppBar.tsx`、`ChatMessageViews.tsx`
  及 `CodexControlScreen.tsx` 的部分 UI（认证中动画/气泡布局）由另一路写入，非本任务产物；
  本任务只对 `CodexControlScreen.tsx` 增加了 `applyArchivedFilter` 接入。提交时请按主题拆分。

## 9. 起手步骤（下一次会话）

1. 读本文件 §1 与 §6，再读 [implementation-facts.md](../../shared/implementation-facts.md)；
2. 若要继续压卡顿：先按 §7 重启并采集新的 `trimmed` 日志字节数，再决定是否进一步降
   `maxMessages`（消息条数）而不只是字节预算；
3. 若要处理断连：按 handoff §6 做一次蜂窝复现，重点看 `transport=` 与 `code=1006` 的时间间隔。

## 10. 未完成与进程状态

- 本轮**未**创建/终止任何长期进程；只读访问了运行中的 bridge `/admin/info`、`/admin/debug`
  与本机 `~/.dsh/storages/*`。
- 未提交（工作区改动）；未改动服务器上的 Gateway 部署产物（`packages/gateway/src/server.ts`
  的 `setNoDelay` 需重新部署后生效）。
