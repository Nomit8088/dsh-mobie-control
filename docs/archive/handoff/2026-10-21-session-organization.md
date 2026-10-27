# 首页会话组织改造（冻结接口 + 任务拆分）— 2026-10-21

> 文档状态：历史归档（2026-10-27 整理）。正文保留原记录时点的方案、结论与验证范围；其中“当前”“未实施”和待办不代表现状。当前入口见[文档中心](../../README.md)，功能状态见[现状表](../../shared/feature-matrix.md)。

本文件是本次改造的**唯一接口冻结件**。所有实现任务必须按此文件的签名与语义编码；
发现契约有问题时，先改本文件并通知 Lead，不要在各自模块里私自变形。

## 0. 用户诉求（5 点）与已确认决策

| # | 诉求 | 决策 |
|---|---|---|
| 1 | 顶部药丸（全部 / 我的电脑 / 添加电脑）保留；「工作区 · xxx」药丸改成别的 UI | 顶部只留一行药丸；工作区切换做成**会话分组标题栏上的切换器** |
| 2 | 删除「我的电脑 · 已连接」卡片；连接设置去设置页看，或在已选中电脑卡片上再点一次 | 删除该行；设置页已有入口；再次点击已选中的电脑 chip → 打开 `host_settings` |
| 3 | 增加归档会话筛选（参考图二：隐藏已归档 / 全部对话（显示已归档）/ 仅显示已归档） | **全链路**：protocol + bridge + App；默认「隐藏已归档」 |
| 4 | 会话卡片左侧新增排序按钮：长按拖拽排序、点击弹出菜单（重命名/归档/分叉等，参考图四） | **主机侧持久化**排序（走 DSH `insertSessionBefore`）；菜单含置顶/取消置顶、重命名、分叉会话、归档/取消归档 |
| 5 | 会话卡片里的项目地址删掉 | 只删卡片上的 cwd 展示（`filterSessions` 仍可搜工作目录，不改） |

范围外（明确不做）：`复制 Session ID`（RN 0.88 无 Clipboard，不引入新依赖/原生模块）。

## 1. 协议契约（本文件为准；`packages/mobile-protocol` 已落地）

已在 `packages/mobile-protocol/src/{methods,constants,errors}.ts` 实现并通过 `pnpm typecheck` + `pnpm test:protocol`。

### 1.1 新类型

```ts
/** 归档行可见性；缺省 = hide，保持 v1 行为。 */
export type ArchivedFilter = "hide" | "show" | "only";

interface SessionSummary {
  // …既有字段…
  /** 主机归档集合中的会话；仅在筛选模式允许返回归档行时出现。 */
  archived?: boolean;
  /** 在主机置顶集合中；顺序的权威来源是 workspace/list.pinnedSessionIds。 */
  pinned?: boolean;
}

interface WorkspaceListValue {
  items: WorkspaceSummary[];
  archivedSessionIds: string[];        // 语义升级：权威归档集合（不再“只读隐藏”）
  pinnedSessionIds?: string[];         // 新增：置顶集合，最近置顶在前；缺省=宿主没有置顶集合
  defaultWorkspaceId?: string;
}
```

### 1.2 方法

| 方法 | 参数 | 返回 |
|---|---|---|
| `session/list` | `{ archived?: ArchivedFilter }` | `{ items: SessionSummary[] }` |
| `session/search` | `{ query: string; archived?: ArchivedFilter }` | `{ items, hasMore }` |
| `session/archive` | `{ sessionId: string; stopActivity?: boolean }` | `{ archivedSessionIds: string[] }` |
| `session/unarchive` | `{ sessionId: string }` | `{ archivedSessionIds: string[] }` |
| `session/pin` | `{ sessionId: string }` | `{ pinnedSessionIds: string[] }` |
| `session/unpin` | `{ sessionId: string }` | `{ pinnedSessionIds: string[] }` |
| `session/reorder` | `{ sessionId: string; beforeSessionId?: string; workspaceId?: string }` | `{ workspaceId: string; sessionIds: string[] }` |

- `archived` 缺省 `"hide"`：老客户端不传 = 归档行不可见（与 v1 行为一致）。
- `session/search` 的 `archived` 同样缺省 `hide`；但搜索结果**保持上游相关度顺序**，不做置顶/顺序投影。
- `session/reorder` 的 `beforeSessionId` 缺省 = 移动到该工作区末尾；`workspaceId` 由桥接从归属推导，
  显式传入时只做一致性校验（不一致必须报错，不能静默取其一）。
- 全部 5 个新方法都依赖主机的 Workspace registry，capability 见 §2.3。

### 1.3 新 capability（已加入 `BRIDGE_CAPABILITIES`）

`session/archive`、`session/unarchive`、`session/pin`、`session/unpin`、`session/reorder`。

### 1.4 新错误码（已加入 `ERROR_DEFINITIONS`）

`session/archive-failed`、`session/unarchive-failed`、`session/pin-failed`、`session/unpin-failed`、
`session/reorder-failed`、`session/active`（会话运行中，需先停止）、`session/not-grouped`（未归属工作区，无顺序可调）。

## 2. 桥接契约（`packages/dsh-mobile-bridge`）

### 2.1 registry / controller 形状扩展

`WorkspaceRegistryLike` 增加 `readonly pinnedSessionIds?: readonly string[]`。
`WorkspaceControllerLike` 增加可选方法：`archiveSession`、`unarchiveSession`、`pinSession`、`unpinSession`、`insertSessionBefore`
（DSH 实际 API 见 `@deepseek-ai/dsh-api-workspace-controller` 的 `lib/types/index.d.ts:69-99`）。

### 2.2 可见性 + 顺序投影（2026-10-21 修订，依据 DSH 源码+实测）

对 DSH 安装包的核查结论（决定本方案）：

- registry 的 `sessionIds` 基线是**创建时间倒序**（`attachSession` prepend；bootstrap 按 `createdAt` 倒序），
  且 DSH 自带 README 明确说它是 membership 而非 display order；
- DSH 桌面默认 `orderBy: "updated"`（updatedAt 倒序），置顶只是分区前置；「手动排序」用的是**浏览器本地存储**；
- `insertSessionBefore` 只改 registry 数组，DSH 桌面默认模式下看不到；省略 `beforeSessionId` = 追加末尾；
  未登记会话会抛 `workspace/move-invalid`。

因此**不按 registry 顺序投影**（否则手机列表会从“最近更新在前”退化为“按创建时间”，属明显回归）。

`SessionService.list(args)` / `search(args)`：

1. **可见性**（现有规则保留）：`origin === "subagent"` 永不返回；归档行按 `archived` 模式决定：
   - `hide`：归档行不返回；
   - `show`：归档行返回且 `archived: true`；
   - `only`：只返回归档行，`archived: true`。
2. `session/list` 顺序：
   1. 置顶会话优先，按 `pinnedSessionIds` 顺序（最近置顶在前）；
   2. 其余保持**上游顺序**（`controller.list()` 给的顺序，不重排）；
   3. 仅当桥接自己保存过该容器的手动顺序时，容器内改用该顺序：
      `effective(key) = [...不在 saved(key) 的成员（保持上游相对顺序）, ...saved(key) 中仍存在的成员]`
      —— 即“新会话在最前，其余按用户拖动后的顺序”。
   没有手动顺序的宿主行为与今天完全一致（无回归）。
3. **桥接自持的手动顺序**（主机侧持久化落点，存 `bridge-state.json`）：
   - `StoreData` 增加可选 `manualOrders?: Record<string, string[]>`（缺省按空处理，`STORE_VERSION` 不变）。
   - 容器 key：accounted 会话用 workspaceId；未归属会话用哨兵 `"__ungrouped__"`。
   - `session/reorder` 写入 `manualOrders[key]`（经 `BridgeStore.mutate` 原子写），
     并对 accounted 会话**best-effort** 调 `controller.insertSessionBefore(...)` 同步 DSH registry；
     该次写入失败只记日志、不影响请求成功。
   - 返回 `{ workspaceId: <容器key>, sessionIds: <新的完整顺序> }`；`workspaceId` 字段因此允许是哨兵。
   - **未归属会话同样可排序**（`session/not-grouped` 保留定义但不再使用）。
   - 文档必须写明：DSH 桌面默认按更新时间排序，**不显示** registry 的该顺序（手机端与桥接状态一致，
     不与桌面显示顺序一致——当前 DSH 无跨端可达的手动顺序通道）。
4. `session/search` 不重排（保持上游相关度顺序），只做可见性与 `archived`/`pinned` 标记。

### 2.3 capability 门控

`capabilities()` 中，§1.3 的 5 个 cap 只在
`workspaces.organizationAvailable === true` 时广告；`organizationAvailable` 定义为
“registry 存在 && controller 的 5 个组织方法与 `insertSessionBefore` 都是 function”。
`workspace/list` 的 `pinnedSessionIds` 只在能读到 registry 置顶集合时输出。

### 2.4 方法实现

- `WorkspaceService` 增加 `archiveSession/unarchiveSession/pinSession/unpinSession/reorderSession`：
  参数校验沿用现有 `validateText` / `requireWorkspace` 风格；`sessionId` 非空校验。
- 上游错误映射（实测口径）：沿用 `mapUpstreamError` 策略，并补：
  - 归档运行中会话：上游 `workspace/session-active` → `session/active`（App 提示“先停止”）；
  - 置顶已归档会话：上游 `gateway/bad-request` → `session/pin-failed`（提示需先取消归档）；
  - `sessionId` 未知 → `session/not-found`；各方法自身失败落到对应 `session/*-failed`。
  - `stopActivity` 只有 `=== true` 有效（上游如此），`false` 与省略等价，桥接原样透传。
  - 归档响应 `archivedSessionIds` 是**追加顺序**（不是最近优先）；置顶响应才是最近置顶在前。
- `bridge.ts` 的 rpc switch 增加 5 个 case；`session/list`、`session/search` 解析可选 `archived`
  （非法值 → `protocol/args-invalid`，不要静默当成缺省）。

### 2.5 兼容

没有 registry 的宿主（`workspace/list` 不广告）：5 个新 cap 不广告，`session/list` 仍按老行为返回全部非归档行。

## 3. App 数据层契约（`apps/mobile`）

### 3.1 `contracts/client.ts`

```ts
// MobileConnection
listSessions(options?: { archived?: ArchivedFilter }): Promise<SessionSummary[]>;

// AppClient（刷新与变更）
refreshSessions(options?: { archived?: ArchivedFilter }): Promise<SessionSummary[]>;
archiveSession(sessionId: string, options?: { stopActivity?: boolean }): Promise<string[]>;   // archivedSessionIds
unarchiveSession(sessionId: string): Promise<string[]>;                                        // archivedSessionIds
pinSession(sessionId: string): Promise<string[]>;                                              // pinnedSessionIds
unpinSession(sessionId: string): Promise<string[]>;                                            // pinnedSessionIds
reorderSession(sessionId: string, beforeSessionId?: string): Promise<{ workspaceId: string; sessionIds: string[] }>;
forkSession(sessionId: string): Promise<{ sessionId: string }>;
```

非幂等语义与协议 §4.4 一致：这些方法都**不自动重试**，失败向上抛 `WireError`。

### 3.2 store 状态与动作（冻结）

```ts
// state
archivedFilter: ArchivedFilter;   // 默认 "hide"
archiveCapability: boolean;       // caps 含 session/archive
pinCapability: boolean;           // caps 含 session/pin
reorderCapability: boolean;       // caps 含 session/reorder
// 归档/置顶集合的权威来源：state.workspaces?.archivedSessionIds / .pinnedSessionIds
// （变更成功后 store 原地更新这两个字段，并 refreshSessions）

// actions
setArchivedFilter(mode: ArchivedFilter): Promise<void>;      // 写入 state 后按新模式刷新会话
archiveSession(sessionId: string, options?: { stopActivity?: boolean }): Promise<boolean>;
unarchiveSession(sessionId: string): Promise<boolean>;
pinSession(sessionId: string): Promise<boolean>;
unpinSession(sessionId: string): Promise<boolean>;
reorderSession(sessionId: string, beforeSessionId?: string): Promise<boolean>;
forkSession(sessionId: string): Promise<string | undefined>; // 成功返回新 sessionId
```

- 所有变更动作：成功 → 更新集合字段 + `refreshSessions()`；失败 → `showToast` 并返回 `false`
  （`session/active` 的提示文案必须说明“会话正在运行”）。
- `refreshSessions()` 必须带当前 `archivedFilter`（否则筛选模式在刷新后失效）。
- `fake-client.ts`（测试替身）与 `fakes.ts` 必须同步支持新方法，供 UI/Store 单测使用。

## 4. UI 契约（`apps/mobile/src/screens`、`src/ui/codex`）

配色/字体/圆角一律走 `useCodexColors()` + `metrics` + `text()`；不得写死颜色。
所有可点元素必须有 `accessibilityRole` + 中文 `accessibilityLabel`，命中区 ≥44×44。

### 4.1 顶部（诉求 1、2）

- `CodexChipRail` 保持不变（全部 / 我的电脑 / 添加电脑）。
- 删除 `DshWorkspaceBar` 在首页顶部的渲染。
- 删除「● 我的电脑 · 已连接 ›」整行（`CodexControlScreen.tsx:314-327`）。
- `pickScope`：点击**已选中且在线**的电脑 chip → `navigate({ name: "host_settings" })`；
  未在线时仍执行 `connectCurrentHost()`；切到别的电脑行为不变。
  a11y 文案要体现“再次点击查看连接设置”。设置页入口已存在（`SettingsScreen.tsx:67`），无需新增。

### 4.2 工作区切换器（诉求 1）

会话列表按工作区分组时（`grouped === true`），每个工作区分组标题行变为：
`[▾/▸] [title · count] [path 截断 flex] [切换控制]`

- 该组就是当前工作区 → `Badge label="当前" tone="idle"`；**点击它打开工作区选择弹层**
  （保证空工作区也能被选中，原顶部 pill 的弹层能力不能丢）。
- 其他组 → 文字按钮「设为当前」，点击直接 `selectWorkspace(group.key)`；
  `UNGROUPED_KEY` 组同理（点击后为“未分组”）。
- 未分组/无工作区能力的宿主不显示该控制。

### 4.3 归档筛选（诉求 3）

- 位置：`会话 · N` 小节标题行的 trailing 区，位于「运行中」徽标与「+ 新建」左侧。
- 形态：图标按钮（新图标，参考 `icons.tsx` 现有 24×24 stroke 风格），
  当前模式 ≠ `hide` 时显示一个 4px 强调色圆点作为状态提示。
- 点击 → `CodexSheet`，标题「筛选会话」，三行 `SheetRow`（选中项带 ✓，参考图二）：
  `隐藏已归档` / `全部对话（显示已归档）` / `仅显示已归档` → `setArchivedFilter(...)`。
- 会话行在 `show` 模式下：归档行标题降级为 `colors.textTertiary` 并加 `Badge label="已归档" tone="muted"`。
- 宿主没有归档集合（无 `workspace/list`）时隐藏该按钮。

### 4.4 会话卡片（诉求 4、5）

`SessionRow` 抽到独立文件 `apps/mobile/src/ui/codex/SessionRow.tsx`。

- **左侧手柄**：6 点 grip 图标，44×44 命中区。
  - 点击 → `SessionActionSheet`（`CodexSheet`），行序：
    1. `置顶会话` / `取消置顶`（仅 `pinCapability`）
    2. `重命名`
    3. `分叉会话`
    4. `归档会话` / `取消归档`（仅 `archiveCapability`）
    不显示「复制 Session ID」。
  - 长按（≈250ms）→ 进入拖拽排序（仅当 `reorderCapability === true` 且当前没有搜索关键字）。
    不要求会话有 `workspaceId`：未分组行同样可拖（桥接用 `"__ungrouped__"` 容器保存顺序）。
- **拖拽**：不使用新依赖（项目没有 gesture-handler/reanimated），用 RN 核心 `PanResponder` + `Animated`；
  拖拽期间 `ScrollView` 必须 `scrollEnabled={false}`；拖拽行浮起（`elevation` + 背景），其余行让位；
  释放时以 `beforeSessionId`（目标位置下一行，末尾传 undefined）调用 `reorderSession`。
  拖拽范围限同一工作区分组内。
- **重命名**：沿用 ChatScreen 的重命名弹层风格（TextInput + 取消/确认），提交 `renameSession`。
- **归档**：`session.running === true` 时先弹确认（文案说明会停止运行中的回合与后台任务），
  确认后 `archiveSession(id, { stopActivity: true })`；否则直接 `archiveSession(id)`。
  归档行显示「取消归档」→ `unarchiveSession(id)`。
- **分叉**：`forkSession(id)` 成功后刷新列表并 toast；失败 toast 错误文案。
- **诉求 5**：卡片 meta 只保留相对时间，删除 `shortDir(session.cwd)`。

### 4.5 预览与文档

- `tools/ui-preview/render.mjs` 是独立 HTML 重绘，必须同步本次首页布局，
  并跑 `node tools/ui-preview/verify.mjs` 通过。
- 更新 `docs/app/ui-style.md`、`docs/archive/design/mobile-dsh-controls.md` 中与首页布局相关的描述。

## 5. 写作用域（互斥；不要越界写）

> **构建产物提醒**：`packages/mobile-protocol/lib/**` 是**被 git 跟踪的运行期产物**，Node 测试走 `lib/`。
> 任何 `packages/mobile-protocol/src/**` 的改动都必须跟一次
> `pnpm --filter @dsh-mobile/protocol build`，否则 bridge/App 测试会读到过期类型与常量。
> 本次已由 Lead 在改完 §1 后重建并核对。

| 任务 | 归谁 | 写作用域 |
|---|---|---|
| T1 协议 | Lead（已完成） | `packages/mobile-protocol/**` |
| T2 桥接 | bridge-dev | `packages/dsh-mobile-bridge/**`、`docs/shared/protocol.md` |
| T3 App 数据层 | app-data-dev | `apps/mobile/src/contracts/**`、`apps/mobile/src/protocol/**`、`apps/mobile/src/store/**`、`apps/mobile/test/{store.*,protocol.*}.test.mjs` |
| T4 App UI | app-ui-dev | `apps/mobile/src/screens/**`、`apps/mobile/src/ui/**`、`apps/mobile/test/ui.*.test.mjs`、`tools/ui-preview/**`、`docs/app/ui-style.md`、`docs/archive/design/mobile-dsh-controls.md` |
| T5 独立验收 | verifier | 只读 + `docs/archive/handoff/2026-10-21-verification.md` |

**注意**：工作区里已有一批未提交的既有改动（`ChatScreen.tsx`、`Composer.tsx`、`SessionActivity.tsx`、
`palette.ts`、`tokens.ts`、`SessionInfo.tsx`、`docs/archive/changelog.md`、`docs/mobile-*.md`、`tools/ui-preview/*`）。
那是上一项工作的在途成果，**必须保留**，只能做增量修改，禁止回退。

## 6. 验收

- `pnpm typecheck`、`pnpm test:unit`、`pnpm test:protocol`、`pnpm test:mobile`、`pnpm test:gateway` 全绿。
- 桥接单测覆盖：三种归档筛选、置顶优先 + registry 顺序投影、未归属会话报 `session/not-grouped`、
  运行中归档报 `session/active`、capability 门控。
- App 单测覆盖：`setArchivedFilter` 传参、变更动作成功/失败路径、`forkSession`、拖拽顺序推导纯函数。
- `node tools/ui-preview/render.mjs connected dark` + `verify.mjs` 通过，并产出截图供人工核对。
