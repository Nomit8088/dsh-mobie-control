# 2026-10-26 · 工作区活动：跨工作区显示「运行中 / 待审批」

> 文档状态：历史归档（2026-10-27 整理）。正文保留原记录时点的方案、结论与验证范围；其中“当前”“未实施”和待办不代表现状。当前入口见[文档中心](../../README.md)，功能状态见[现状表](../../shared/feature-matrix.md)。

> 状态标记：✅源码确认 / ✅单测 / ✅真实进程 e2e / ⏳真机未验收。

## 1. 需求与现象

用户反馈（附三张截图）：

1. 首页只有**当前活跃工作区**的会话行会显示「运行中」；
2. 切到别的工作区后，看不到任何「运行中」的会话；
3. 期望「选择工作区」弹窗里每个工作区都能显示 **运行中 / 待审批 / 失败** 的会话数；
4. 期望在其他工作区时也能看到这些数字；UI 要符合项目风格。

## 2. 根因（✅源码确认）

这不是 UI 遗漏，而是**数据从未跨工作区下发**：

- 会话列表自 2026-10-26 起**按工作区分页**（`session/list/page`，协议 §5.8.5），
  手机内存里的 `sessions` 只描述**当前工作区**的第一页；
  `SessionSummary.running` 因此永远回答不了「另一个工作区里有没有在跑」。
- `workspace/list` 当时只有 `sessionCount`，没有任何活动字段。

所以任何「在手机上遍历所有工作区行数」的做法都只能读到当前页，必然把其他工作区显示成空闲。

## 3. 「失败」为什么不在这轮做

DSH 的 `session/list` 只提供 `running`；失败只存在于每条会话日志的 `turn/end` 事件
（`TurnEndReasonMap.error`）。按工作区统计失败必须逐条读日志尾部：

- 本机实测约 1000 条会话，一次全量扫描约 **2.8 秒**（见
  [2026-10-26-session-list-scaling.md](./2026-10-26-session-list-scaling.md) §1）；
- 工作区弹窗每次打开都会触发，代价直接变成「弹窗变卡」。

经与用户确认，**本轮只做「运行中 + 待审批」**，不引入这个延迟。若将来要做，正确方向是让
bridge 维护一个有界的 turn 结果缓存（`session/event` 已全局可见），而不是按需扫日志。

## 4. 改动

### 4.1 协议（`packages/mobile-protocol`）

`WorkspaceSummary` 新增可选 `runningCount?: number`（§5.8.1）。

- **可选**是刻意的：老 bridge 缺省该字段时，手机必须**不显示**运行数，而不是显示 0。
- 空闲工作区返回 `0`——宿主看得到每个工作区，这是事实，不是猜测。

### 4.2 桥接（`packages/dsh-mobile-bridge`）

`src/workspaces.ts` 的 `list()`：在产出 `sessionCount` 的**同一次循环**里累计
`running === true` 的行数。不新增上游读取、不新增缓存。

`lib/` 已重建（`pnpm --filter @dsh-mobile/bridge build`）——不重建则运行中的 DSH 仍发旧结构。

### 4.3 手机（`apps/mobile`）

| 文件 | 改动 |
|---|---|
| `src/store/workspaces.ts` | **新增** `workspaceActivity()`：运行数取宿主 `runningCount`，待审批数由手机自算（`pending/list` + 推送帧，每张卡都带 `workspaceId`，本来跨工作区且精确）。整机运行总数**只在每个工作区都可计数时**才给出，否则为 `undefined`——部分和会读成更小的真值，用户无从察觉。已加载页只作为**当前工作区**的下界兜底（分页下 0 行不能证明空闲）。`hostCount()` 把畸形值（`"3"`、负数、小数）当作缺省，避免脏数据进徽标。 |
| `src/ui/codex/view-model.ts` | 新增 `workspaceActivityBadges()` / `workspaceActivityLabel()`：0 不画徽标；`running` 未知时不画运行徽标。 |
| `src/ui/codex/WorkspaceRail.tsx` | `WorkspaceStrip` 增加整机活动徽标；新增共用 `WorkspaceActivityBadges`（三个界面同一个组件）。 |
| `src/ui/codex/DshControls.tsx` | `DshSelectionOption` 支持 `badges`（节点）+ `badgesLabel`（读屏文本，节点读不回来）。 |
| `src/ui/codex/Primitives.tsx` | `Badge` 增加 `warn` 色（琥珀）：待审批在全局都是琥珀色（`待处理` 分区标题即 `colors.warn`），不能因为画成徽标就变红。 |
| `src/ui/codex/DshControlPanel.tsx` | 撰写栏的工作区选择器共用同一份计算与徽标组件。 |
| `src/screens/CodexControlScreen.tsx` | 接线：横条用 `activity.total`，弹窗逐行用 `activity.byKey`。 |
| `src/store/fake-client.ts` | `refreshWorkspaces()` 复刻宿主的 `runningCount` 推导，避免测试替身与真实宿主漂移。 |

## 5. 语义（必须保持）

| 语义 | 为什么 |
|---|---|
| 待审批计数**每行都精确** | 卡片带 `workspaceId`，不依赖当前页；与「审批与提问中心」同一份数据，不会各说一套 |
| 运行数**未知时不画**，不显示 0 | 老 bridge 没有这个字段；显示 0 是编造事实 |
| 整机总数在任一工作区不可计数时**整体缺省** | 「2 运行中」但另外三个工作区未知，是用户无法察觉的谎 |
| 0 不画徽标 | 弹窗的职责是回答「活儿在哪」，不是重复三次「这里没有」 |
| 「未分组」只在它是当前作用域时出现 | 与 `workspaceStripOptions` 一致；否则它的数字描述的是列表没在显示的行 |

## 6. 验收

```powershell
pnpm typecheck                                   # 0 error（bridge/protocol/gateway）
pnpm --filter @dsh-mobile/mobile typecheck       # 0 error
node --test --test-isolation=none packages/dsh-mobile-bridge/test/*.test.mjs   # 304/304
node --test --test-isolation=none apps/mobile/test/*.test.mjs                  # 890/892
```

移动端 2 项失败是**本轮之前就存在**的既存问题，与本轮无关（本轮未改这两个文件）：

| 用例 | 原因 |
|---|---|
| `ui.chat-collapse-content.test.mjs` | `react-native` 在 Node 下无 `Animated` 命名导出 |
| `compact checkpoints retain clean summary...` | `sourceSeq` 期望值差异 |

**真实进程 e2e**（真实 `dsh --profile web` + 真实 bridge + App 真实协议客户端）：

```powershell
node tools/mobile-e2e/run.mjs --only workspace-activity `
  --port 3997 --bridge-port 3790 --admin-port 3791 `
  --port2 3996 --bridge-port2 3792 --admin-port2 3793
```

结果 **PASS**（8 个工作区）：

| 步骤 | 断言 |
|---|---|
| `running-count-integer` | 每行都带非负整数 `runningCount` |
| `new-session-not-running` | 新建的空闲会话不会抬高任何工作区的运行数（不误报） |
| `within-session-count` | `runningCount ≤ sessionCount` |
| `counts-consistent` | 不出现「工作区会话数少于列表实际可见行数」 |

> 该场景**不启动真实 LLM 回合**：否则断言会依赖 provider 延迟，而本场景要钉住的是计数口径。
> 真实运行中的回合由 r 系列场景覆盖。

## 7. 未验证 / 风险

- **真机未验收**：模拟器/真机上的徽标排版（长工作区名 + 两个徽标 + 会话数）未实测；
  横条在窄屏上可能挤压工作区名。建议真机回归「工作区多 + 有运行中 + 有待审批」三种组合。
- **徽标宽度**：横条现在最多带 2 个徽标 + 会话数，工作区名 `flex:1` 会被压缩；
  超长名字会截断（`numberOfLines={1}`），这是既有行为，但组合更早触发。
- **运行数是快照**：与 `sessionCount` 同源，`workspace/list` 现读现算，没有推送。
  会话跑完不会自动刷新横条——用户下拉刷新或重新打开弹窗时才更新。
  若要实时，正确做法是让 bridge 在 `session/list` 变化时推一帧，属于后续工作。
- **失败计数未实现**，理由见 §3。

## 8. 起手步骤（下一次会话）

1. 读本文 §3、§5、§7；
2. 真机回归 §7 第一条；
3. 若要补「失败」：先给 bridge 加**有界**的 turn 结果缓存（监听 `session/event` 的
   `turn/end`，只保留最近 N 条会话的结果），再扩 `WorkspaceSummary`，不要在 `workspace/list`
   里扫日志。
