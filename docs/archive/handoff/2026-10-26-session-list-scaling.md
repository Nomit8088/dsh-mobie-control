# 2026-10-26 · 工作区/会话加载优化：按工作区分页、重连归档同步、冷会话标题恢复

> 文档状态：历史归档（2026-10-27 整理）。正文保留原记录时点的方案、结论与验证范围；其中“当前”“未实施”和待办不代表现状。当前入口见[文档中心](../../README.md)，功能状态见[现状表](../../shared/feature-matrix.md)。

> 标记：✅源码确认 / ✅已运行验证（Node 单测 + 内存协议端联调） / ⏳待验证（真机）。
> 触发：用户反馈两条 ——（1）工作区多的电脑 App 加载慢；（2）很多已归档会话在 App 侧显示为「未命名会话」。

## 1. 结论（先看这里）

排查确认了三个互相独立的问题，本轮全部处理：

1. **每次列表读取都扫描这台电脑的全部会话。** `workspace/list` 为了算数量会完整跑一遍
   `SessionService.list()`，`session/list` 又独立再跑一遍；手机切换工作区只是本地过滤，
   服务端查询范围从未缩小。
2. **重连后归档状态不同步（可直接解释「已归档却还在」）。** 恢复流程已经把正确的列表取回
   客户端，但 store 在「已经有行」时跳过刷新，页面继续用旧行；同时渲染层只信每行的
   `archived` 标记，没有用主机下发的权威归档集合纠正。
3. **大量历史会话没有标题投影缓存。** 本机实测 572 个已归档会话都有历史目录，其中
   **331 个没有投影缓存**；上游列表对这些冷会话只读缓存、不补读历史，于是标题为空，
   手机统一显示为「未命名会话」。

## 2. 证据（✅已运行验证）

### 2.1 本机数据交叉核对（只读）

```text
工作区                   19
已归档会话（均有历史目录） 572
持久化投影缓存            263
已归档但无投影缓存         331   ← 「未命名」的主要来源
缓存内无标题空会话          4   （全部已归档）
```

标题链路：上游冷会话只取 `sessionProjections` 缓存
（`dsh-api-session-controller` `projectionsFor`）→ bridge 只映射 `projections.values.title`
→ 手机 `sessionTitle()` 回退「未命名会话」。

### 2.2 重连残留复现（修复前）

用真实 `AppClient` + store + 内存协议端联调：手机先显示 1 条会话，桌面把它归档，然后断线重连。

```text
初始:   rows=[{s_blank, archived:false}]           known=[]
重连后: rows=[{s_blank, archived:false}]           known=["s_blank"]
        "隐藏已归档" 后仍可见该行  ← 缺陷
```

根因两条叠加：`applyPhase` 的 ready 分支写的是
`if (get().sessions.length === 0) void get().refreshSessions();`（有行就不同步）；
渲染层 `applyArchivedFilter` 只按行标记过滤，权威集合拿到了却没用。

### 2.3 重复全量扫描（修复前）

`bridge.ts` 的 `workspace/list` 调用 `workspaceService.list(await sessions.listVisible())`，
`listVisible()` 再走 `SessionService.list()` → `controller.list({})`；`session/list` 同样再跑一次。
两者之间没有任何共享或合并。

## 3. 改动

### 3.1 协议（`packages/mobile-protocol`）

新增可选能力 `session/list/page`：

```ts
{ archived?, workspaceId?, query?, cursor?, limit? }
  → { items, total, hasMore, nextCursor?, titlesPending? }
```

- `workspaceId` 缺省 = 全局，`__ungrouped__` = 未归属会话；
- `limit` 默认 50、上限 100，响应同时受帧字节预算约束；
- `cursor` 是绑定「工作区 + 归档模式 + query」的不透明续页令牌，60 秒 / 8 个快照，
  组织状态变化即失效，失效返回 `protocol/args-invalid` + `details.restart:true`。
- 文档：`docs/shared/protocol.md` §5.8.5，并修正 §5.8.2 的归档重投影口径为「以权威集合为准」。

### 3.2 桥接（`packages/dsh-mobile-bridge`）

| 文件 | 改动 |
|---|---|
| `src/sessions.ts` | 上游原始列表在途合并 + 1 秒短缓存（带 epoch，失效前的在途结果不能复活）；`listPage()` 稳定快照分页；归档/置顶查找改 `Set`；`workspace/list` 的数量与会话列表共享同一次扫描；`search` 按 id join 完整摘要（上游只返回 `{sessionId,snippet}`）；`summaryEnricher` 接缝只对本页生效 |
| `src/bridge.ts` | 挂载 `TitleSummaryService`（`sessionPersistence` 可选）；组织类变更成功即失效列表缓存并在 `stop()` 中释放 |
| `src/title-summary.ts` | **新增**。冷会话标题恢复：只读 `stat`/`open(id,"read")`，绝不激活 Agent；扫描到日志末尾取最新 `session/title`，无标题才用首条真人文本兜底；并发上限 2、队列有界、200ms 等待预算（超时返回 `pending`）；`session-summaries.json` 原子持久化索引，按 revision + header 指纹校验，失效/释放后旧结果不得回写 |

`session/list`（旧全量接口）保持完全兼容且**不**触发标题恢复。

### 3.3 移动端（`apps/mobile`）

| 文件 | 改动 |
|---|---|
| `src/store/store.ts` | 列表按「当前工作区 + 归档模式 + 搜索词」分页加载；`loadMoreSessions()` 追加并去重；`searchSessions()` 走主机检索；重连 ready 后**先工作区、再按当前作用域重读列表**；`refreshWorkspaces` 拿到权威归档集合后立即重投影已加载行；新增跨作用域 `sessionIndex` 保留标题；重命名会作废在途列表读取，避免旧标题覆盖新标题 |
| `src/protocol/app-client.ts` | 列表读取按（epoch, generation, scope）在途合并；有 `session/list/page` 的宿主在恢复阶段不再拉全量列表 |
| `src/protocol/connection.ts` / `contracts/client.ts` | `listSessionPage` 与响应形状校验 |
| `src/ui/codex/session-organization.ts` | 新增 `applyArchivedSet()`：以权威归档集合重投影，未归档行不带 `archived` 键（与桥接一致） |
| `src/ui/codex/view-model.ts` | `filterSessions` 增加 sessionId 命中；新增 `sessionCountLabel`（「已显示 N / 总数」） |
| `src/store/workspaces.ts` | 新增 `workspaceRailOptions()`：工作区计数改用主机 `sessionCount`，不再由当前分页行数推算 |
| `src/screens/CodexControlScreen.tsx` | 搜索 300ms 防抖后走主机；列表底部「加载更多」；标题计数用总数 |

## 4. 量化效果

- **单次切换工作区**：从「重新拉取全部会话」变为「拉取该工作区第一页（≤50 条）」。
- **`workspace/list`**：不再额外触发一遍完整会话扫描，与列表共享同一次读取。
- **归档/置顶判定**：`includes()` 线性查找改为 `Set`，最坏 O(N×A) 降到 O(N)。
- **冷会话标题**：仅对当前页缺标题项后台恢复并持久化，后续读取只做一次 `stat`。

## 5. 验证

```powershell
npx tsc -p tsconfig.base.json --noEmit        # 0 error（bridge/protocol/gateway）
pnpm --filter @dsh-mobile/mobile typecheck    # 0 error（App）
node --test --test-isolation=none packages/dsh-mobile-bridge/test/*.test.mjs   # 284/284
node --test --test-isolation=none packages/mobile-protocol/test/*.test.mjs     # 29/29
node --test --test-isolation=none packages/gateway/test/*.test.mjs            # 70/70
```

移动端全量套件：**仅 2 项失败**，且都是本任务开始前就存在的既存问题，已用
`git stash` 单独隔离验证（暂存本轮 `ChatMessageViews.tsx` 改动后仍同样失败）：

| 用例 | 状态 |
|---|---|
| `ui.chat-collapse-content.test.mjs`（`react-native` 命名导出） | 既存失败，非本轮 |
| `compact checkpoints retain clean summary...`（`sourceSeq` 差异） | 既存失败，非本轮 |

本轮新增/更新的回归用例：**113/113 通过**（`store.session-scope`、`store.organization`、
`store.workspace-integration`、`store.workspaces`、`ui.session-organization`、
`protocol.organization`、`protocol.app-client`）；桥接侧相关 **74/74**。

重连归档残留已用真实客户端联调反向验证：修复前残留、修复后列表被正确移除。

## 6. 风险与未完成

- **行为变化**：会话列表现在只显示当前工作区（搜索除外，搜索跨工作区）。这是需求方向，
  但老用户会感知到「列表变短了」，需要在发布说明中写明。
- **首屏深度**：默认只请求 50 条，更早的会话要「加载更多」。`limit` 由手机侧常量控制。
- **冷标题恢复是后台任务**：`titlesPending` 期间标题可能仍显示「未命名」，客户端需要有限次重取
  （当前实现随分页/搜索刷新自然重取，未做独立轮询定时器）。
- **未做真机验证**：以上均为 Node 单测 + 内存协议端联调；Android 真机（工作区多时的实际首屏耗时、
  弱网下分页手感）尚未回归。
- **构建产物**：本轮只重建了 `packages/mobile-protocol/lib`；`packages/dsh-mobile-bridge/lib`
  **未**重建，实际运行需要 `pnpm --filter @dsh-mobile/bridge build` 并重启 DSH web 进程。

## 7. 起手步骤（下一次会话）

1. 读本文件 §1、§3、§6，再读 [2026-10-22-perf-and-archive-filter.md](./2026-10-22-perf-and-archive-filter.md)（其归档根因**已过时**）；
2. 若要继续压首屏：先按 §6 重建 bridge 并重启，采集 `/admin/debug` 中新的分页与标题恢复日志；
3. 若要处理真机：按 §6 做一次「多工作区电脑 → 冷启动 → 切换工作区」的真机计时。
