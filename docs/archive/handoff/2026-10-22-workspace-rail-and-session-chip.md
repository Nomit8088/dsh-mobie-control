# 2026-10-22 · UI 细化：工作区横条 + 会话信息环状读数

> 文档状态：历史归档（2026-10-27 整理）。正文保留原记录时点的方案、结论与验证范围；其中“当前”“未实施”和待办不代表现状。当前入口见[文档中心](../../README.md)，功能状态见[现状表](../../shared/feature-matrix.md)。

> 状态标记：✅源码确认 / ✅单测 / ✅浏览器预览校验 / ✅模拟器实测。

## 1. 元信息

- 日期：2026-10-22（Asia/Shanghai）
- 触发：用户两条观感反馈——
  1. 首页工作区筛选的「设为当前 / 当前」按钮太丑，希望做成**顶栏下方的一条横条**，点开弹窗选择工作区——用户明确要求「直接做成图三会话活动那种横条形式」；
  2. 会话右上角的会话信息展示不好看，希望做成参考图那样（环 + `2 轮 130 步 · 226 tok/s` + `21%`）。
- 范围：纯展示层 + 两个纯函数；协议、store 语义、持久化均未改。
- 改动文件：
  - 新增 `apps/mobile/src/ui/codex/WorkspaceRail.tsx`（`WorkspaceStrip`）
  - 改 `SessionGroupHeader.tsx`（去掉切换按钮）、`SessionInfo.tsx`（控件重排 + 环形仪表）
  - 改 `store/workspaces.ts`（新增 `workspaceRailOptions`）、`ui/codex/session-info.ts`（读数口径）
  - 改 `screens/CodexControlScreen.tsx`（接线）
  - 改 `apps/mobile/metro.config.js`（开发环境修复，见 §6）
  - 预览：`tools/ui-preview/render.mjs`、`verify.mjs`
  - 测试：`test/store.workspaces.test.mjs`、`test/ui.session-info.test.mjs`

## 2. 需求 1：工作区横条（点击开弹窗）

### 2.1 之前的问题

分组标题行里同时存在两种长相的控件：

- 当前工作区是 `bgPill` 底的「当前」徽标（点了打开选择弹层）；
- 其他工作区是纯文字的「设为当前」（点了一步切换）。

同一屏有几个工作区就有几个按钮，且两个控件视觉重量不同、语义要靠猜。用户原话「太丑了」。

**中途返工一次**：第一版做成了「一行标题 + 横向可选卡片」，用户看图后明确否掉——
「我是期望红框的位置出现一条横条，点击可以出现图二会话活动那种弹窗，直接就做成图三会话活动那种横条形式」。
所以最终形态不是卡片排，而是**单条横条 + 弹层**。

### 2.2 现在

`WorkspaceStrip`（`CodexControlScreen` 里位于设备胶囊 `CodexChipRail` 之下、会话列表之上）：

```
┌──────────────────────────────────────────────────────────┐
│ ▭  工作区  default-workspace    2 个工作区 · 9 个会话  › │
└──────────────────────────────────────────────────────────┘
```

- 与 `SessionActivityStrip` **同一套样式**：`marginHorizontal: SECTION_CARD_INSET(12)`、
  `marginTop: SECTION_CARD_GAP(6)`、`minHeight 44`、`radius card-4`、`bgSection` 底 + 1px `border`；
  按下时底色转 `bgRow`、描边转 `borderStrong`。结构 = 标记 + 标题 + 当前值 + 摘要 + `›`。
- 点整条 → `DshSelectionSheet`（标题「选择工作区」，含搜索框、每个工作区的路径与会话数、
  当前项打勾、底部「刷新工作区」）。
- 文案在异常态下也有意义：离线「连接后选择」、读取失败「读取失败 · 重试」、
  正在同步「正在同步…」、无工作区能力「电脑默认工作区」。
- 无 `workspace/list` 的旧 bridge：横条照常显示，弹层给出「电脑未提供工作区列表，新会话将使用电脑默认目录」。

### 2.3 必须保留的语义

| 语义 | 为什么 |
|---|---|
| 弹层里空工作区也要可选 | 选中一个空工作区是「在其中创建第一个会话」的唯一入口（handoff 2026-10-19 §4 决策 3） |
| 「未分组」只在有未分组会话或正被选中时出现 | 常驻一行「未分组 · 0」是噪音；但正被选中时必须存在，否则无处显示当前选择 |
| 未分组会话的计数与列表一致 | 计数来自未过滤的 `sessions`，与 `filterSessionsByWorkspace` 同口径 |
| 不提供「移动到工作区」 | 归属在创建时定死，上游无 attach/detach 方法 |

### 2.4 分组标题行

只剩 `[▾/▸] [工作区 · N] [路径]`（路径右对齐、单行截断），纯展开/折叠。

## 3. 需求 2：会话信息控件

### 3.1 之前

`SessionContextChip` 是「两行 + 一条 4px 分段轨道」：第一行 `步 N · R tok/s`，
第二行「轨道 + 上下文 P%」。信息都对，但在 44dp 高的顶栏里显得零碎，且分段条只有 32dp 宽，
读不出比例。

### 3.2 现在（对齐参考图）

```
 ◜◝   2 轮 130 步 · 226 tok/s
 ◟◞   21%
```

- 左：18dp 环形仪表 `ContextRing`。40 段短弧沿圆周排布，前 `percent%` 段取 `textSecondary`，
  其余取 `bgPill`；从 12 点顺时针。
- 右：两行 11px 读数——第一行轮/步/速率，第二行百分比（`600` 字重）。
- 整块仍是 44dp 高的单个 `Pressable`，`maxWidth 176`，点击打开 `SessionInfoSheet`。
- 没有 SVG / 图标字体依赖：React Native 侧全是 `View`（与 `icons.tsx` 的既有做法一致）。

### 3.3 口径（`session-info.ts`）

| 字段 | 规则 |
|---|---|
| `headline` | `轮 T 步 S · R tok/s`；**逐段省略**——轮数未知只写步数，步数未知只写轮数，两者都未知写 `步 —`；速率为 `—` 时连 `·` 一起省略 |
| `contextLabel` | `P%`（整数、显示时钳到 100）；占用未知时 `—` |
| 环形填充 | 只在 `contextTokens` 与 `contextLimit` 都存在时按百分比填充；未知时只画空环，**不**假装 0% |
| 弹层 | 不变：占用头部（% + `~已用 / 上限` + 分段条）、启发式组成、全部权威指标、重命名 |

`轮/步/速率/缓存命中/Token` 仍来自 `sessionStats` / `tokenUsage` / `contextPressure` 投影，
`contextBreakdown` 仍是启发式、不参与占用总数。

## 4. 验收

### 4.1 自动化

```powershell
pnpm typecheck:mobile     # 0 error
pnpm test:mobile          # 378/378 pass
node tools/ui-preview/render.mjs connected dark && node tools/ui-preview/verify.mjs   # 38/38 PASS
```

新增单测：

- `workspaceStripOptions`：空工作区必须列出；未分组按「有会话/被选中」出现；无 workspace 能力时为空。
- `buildSessionInfoRows`：`轮 T 步 S · R tok/s`；轮/步/速率逐段省略；未知时 `—`。

### 4.2 模拟器实测（新构建 debug APK，JS 由 Metro 提供）

| 场景 | 结果 | 截图 |
|---|---|---|
| 首页在线（`P1 PROBE HOST`，2 个工作区 / 9 个会话） | 横条显示「工作区 default-workspace · 2 个工作区 · 9 个会话 ›」 | `.tmp/ui-shots/2026-10-22-workspace-strip-device.png` |
| 点横条 | 弹出「选择工作区」：搜索框、`default-workspace`（带路径、打勾）、「未分组」、刷新工作区 | `.tmp/ui-shots/2026-10-22-workspace-picker-device.png` |
| 在弹层里选「未分组」 | 横条变为「未分组」；`会话 · 7`；分组头 `未分组 · 7` | `.tmp/ui-shots/2026-10-22-workspace-switch-device.png` |
| 进会话 | 顶栏右上为「环 + `轮 0 步 0` / `—`」 | `.tmp/ui-shots/2026-10-22-session-chip-device.png` |
| 点环形控件 | 正常打开「会话信息」弹层（占用 / 组成 / 指标 / 重命名） | 同上 |

> 截图按仓库约定放在 `.tmp/ui-shots/`（`.tmp/` 不入 git，重跑验收即可复现）。
> 该会话是空的（0 轮 0 步），所以环是空环、百分比为 `—`——这正是「不猜数」的预期表现。
> 有数据时的填充形态见 `tools/ui-preview/out/preview-chat.png`（21%）。

## 5. 未验证

- 真机（仅模拟器）；浅色主题设备截图未拍（预览里 `preview-chat.html` 双主题同页可看）。
- 环形仪表在超大字号（系统字体缩放）下的表现未单独验证。

## 6. 顺带修掉的开发环境问题

1. **Metro 被 pnpm 残留 junction 打断**：`node_modules/.ignored*`（根目录与 `apps/mobile` 各一套）
   会让 Metro 文件图抛 `TreeFS: Failed to make parent directory entry …` 并退出。
   处理：删掉这些残留 + `metro.config.js` 加 `resolver.blockList`（`/[\\/]node_modules[\\/]\.ignored/`），
   之后 Metro 连续运行、热更新正常。
2. **装错包型会看不到改动**：`apps/mobile/android/app/build/outputs/apk/**/app-debug.apk` 才是不内嵌
   `assets/index.android.bundle`、从 Metro 取 JS 的调试包；内嵌 bundle 的 release 包不会加载新代码。
   已写进 `docs/app/ui-style.md` §5.3 排障表。
