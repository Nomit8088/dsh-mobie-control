# T5 独立验收报告 — 首页会话组织改造（2026-10-21）

> 文档状态：历史归档（2026-10-27 整理）。正文保留原记录时点的方案、结论与验证范围；其中“当前”“未实施”和待办不代表现状。当前入口见[文档中心](../../README.md)，功能状态见[现状表](../../shared/feature-matrix.md)。

- 验收者：verifier（T5 独立验证者）
- 任务：共享任务 `task-4`（依据 `docs/archive/handoff/2026-10-21-session-organization.md`，**以 §2.2 修订版为准**）
- 验收时间：2026-10-22（Asia/Shanghai）
- 结论：**不通过**。功能与契约绝大部分对齐且全量测试真绿，但发现 **1 个必修功能缺陷（拖拽向下移动失效）** 及 4 项次要问题。

## 0. 验收纪律与可复现性声明

- 生产代码**只读**：本次未对任何 `packages/**`、`apps/**`、`tools/**`、`docs/**`（本报告除外）执行写操作。唯一写入的仓库文件是本报告。
- 独立复现：下列 6 条命令均由我**亲自执行**（非转述实现者/Lead 的说法），原始输出见 §2。
- 独立测试夹具：我自己另写了 3 个对抗性脚本（**存放在仓库外的临时目录**，不污染仓库）：
  - `C:\Users\nomit\AppData\Local\Temp\dsh-verify\adv-bridge.mjs`（35 项桥接对抗检查）
  - `C:\Users\nomit\AppData\Local\Temp\dsh-verify\adv-app.mjs`（26 项 App 数据层 + UI 规则对抗检查）
  - `C:\Users\nomit\AppData\Local\Temp\dsh-verify\repro-drop.mjs`（拖拽方向缺陷复现器）
  - `C:\Users\nomit\AppData\Local\Temp\dsh-verify\probe-counterexamples.mjs`（反例探针）
  这些脚本 import 的是**仓库真实源码**（桥接 `src/*.ts`、`lib/index.js`、App `src/store`、UI 规则模块），不是实现者的测试文件。
- 副作用说明：`node tools/ui-preview/render.mjs` 会重写 `tools/ui-preview/out/**`；该目录被 `.gitignore:29` 忽略（已用 `git check-ignore -v` 核实），且属于任务要求我执行的命令，不构成对受版本控制产物的修改。
- 我未执行任何 git 写操作。

## 1. 结论总表

| # | 验收项 | 结论 | 依据 |
|---|---|---|---|
| 1 | `pnpm typecheck` | 通过 | §2.1，exit 0 |
| 2 | `pnpm test:protocol`（5） | 通过 | §2.2，5/5 pass |
| 3 | `pnpm test:unit`（167） | 通过 | §2.3，167/167 pass |
| 4 | `pnpm test:mobile`（373） | 通过 | §2.4，373/373 pass |
| 5 | `pnpm test:gateway`（5） | 通过 | §2.5，5/5 pass |
| 6 | `render.mjs connect dark` + `verify.mjs`（33） | 通过 | §2.6，33 checks，exit 0 |
| 7 | 协议契约（类型/方法/cap/错误码） | 通过 | §3.1 |
| 8 | `packages/mobile-protocol/lib/**` 与 `src` 一致 | 通过 | §3.2（22/22 文件字节一致） |
| 9 | 桥接实现签名与语义对齐 | 通过 | §3.3，独立 35 项全过 |
| 10 | App 数据层签名与语义对齐 | 通过 | §3.4，独立 26 项（25 过 1 失败） |
| 11 | 顺序设计（**修订版**：无手动顺序 = 上游顺序） | 通过 | §3.5，尤其 A2 明确未投影 registry 顺序 |
| 12 | 归档筛选三态 + 向后兼容 | 通过 | §3.6 |
| 13 | 未归属会话可拖拽 / 不再返回 `session/not-grouped` | 通过 | §3.7 |
| 14 | 运行中归档 → 确认 + `stopActivity:true` → `session/active` | 通过 | §3.8 |
| 15 | 诉求 2/5（删「已连接」行、删卡片 cwd） | 通过 | §3.9 |
| 16 | 截图与 5 点诉求逐条对照 | 通过 | §4 |
| 17 | **拖拽「向下移动」正确落位** | **不通过（必修）** | §5.1 T5-F1 |
| 18 | 筛选切到 hide 时不得再显示归档行 | 次要缺陷 | §5.2 T5-F2 |
| 19 | 搜索状态下会话菜单仍可达 | 次要偏差 | §5.3 T5-F3 |
| 20 | 文档/注释与修订后设计一致 | 次要问题 | §5.4 T5-F4 / §5.5 T5-F5 |

## 2. 真实执行记录（命令 + 原始输出摘要）

### 2.1 `pnpm typecheck`

```text
$ tsc -p tsconfig.base.json --noEmit

[status: completed, exit code: 0]
```

### 2.2 `pnpm test:protocol`

```text
$ node --test packages/mobile-protocol/test/*.test.mjs
✔ base64 round-trips every residual length (2.581ms)
✔ base64 matches Node Buffer for a large binary payload (6.8999ms)
✔ base64Decode rejects malformed input (0.8665ms)
✔ attachment limits and capability are exported consistently (0.4399ms)
✔ attachment error codes are wire-defined and non-retryable (0.2419ms)
ℹ tests 5   ℹ pass 5   ℹ fail 0
[status: completed, exit code: 0]
```

### 2.3 `pnpm test:unit`（桥接）

```text
$ node --test packages/dsh-mobile-bridge/test/*.test.mjs
（167 条用例，含本次新增的 session-organization 组）
✔ without a saved manual order the upstream order is returned untouched (0.266ms)
✔ pinned sessions lead in pin order and leave the remainder untouched (0.1385ms)
✔ archived rows follow the three filter modes and carry the archived flag (0.721ms)
✔ search applies the same filter but never reorders the relevance ranking (0.3533ms)
✔ the organization surface needs all five controller verbs (0.597ms)
✔ reorderSession writes the bridge order and mirrors it into the registry (0.4183ms)
✔ an ungrouped session reorders in the sentinel container with no registry write (0.2411ms)
✔ an illegal archived filter is rejected instead of silently defaulted (0.5202ms)
✔ a host with no workspace registry advertises no organization capability (0.2155ms)
ℹ tests 167  ℹ pass 167  ℹ fail 0
[status: completed, exit code: 0]
```

### 2.4 `pnpm test:mobile`（App）

```text
$ node --test apps/mobile/test/*.test.mjs
✔ archivedFilter defaults to hide and every refresh carries the current mode (25.9263ms)
✔ show mode marks archived rows instead of hiding them, and only mode keeps them marked (8.5158ms)
✔ archiving a running session without stopActivity is refused with the actionable reason (3.9923ms)
✔ an ungrouped session is reorderable: no local workspaceId precondition blocks it (2.5594ms)
✔ drop target is clamped to the group and rounds fractional rows (0.1664ms)
✔ a drop reports the row that follows it, and the last slot means append (0.1467ms)   ← 见 §5.1：该断言固化了错误行为
ℹ tests 373  ℹ pass 373  ℹ fail 0
[status: completed, exit code: 0]
```

### 2.5 `pnpm test:gateway`

```text
$ node --test packages/gateway/test/*.test.mjs
✔ db: initializes tables and manages records (3.5638ms)
✔ gateway server: full flow (HTTP challenge/session/hosts + uplink + connect + relay) (234.8879ms)
✔ gateway server: R8-gw (gateway restart recovery) & R9 (host reconnect without re-pairing) (356.2906ms)
✔ gateway security: admin is loopback+token, uplink needs worker credential, pubkey cannot rotate (128.0074ms)
✔ relay e2e: Mobile ProtocolConnection connects to Bridge via Gateway (relay mode) (545.4219ms)
ℹ tests 5   ℹ pass 5   ℹ fail 0
[status: completed, exit code: 0]
```

### 2.6 UI 预览渲染与校验

```text
$ node tools/ui-preview/render.mjs connected dark
D:\dev\agentPrograms\dsh_mobie\tools\ui-preview\out\preview.html
D:\dev\agentPrograms\dsh_mobie\tools\ui-preview\out\preview-chat.html
D:\dev\agentPrograms\dsh_mobie\tools\ui-preview\out\preview-attachments.html
D:\dev\agentPrograms\dsh_mobie\tools\ui-preview\out\preview-activity.html
Generated fourteen simulated pages: six state/themes, three legacy aliases, and five scenario previews.

$ node tools/ui-preview/verify.mjs     # ← 该脚本由实现者编写，属“实现者的自我主张”，故我另做静态核对（§3.9/§4）
PASS all generated HTML scripts parse
PASS home top is a single chip rail with no connected-computer row
PASS each workspace group header carries a switch control and its path
PASS session cards have a grip handle
PASS session card meta is relative time only, with no project path
PASS archived sessions stay hidden until the filter admits them
PASS archive filter sheet offers the three modes and marks the current one
PASS choosing show archived reveals the archived card with a badge and a header status dot
PASS only-archived keeps the archived card and drops the active ones
PASS grip opens the session action sheet without a copy-session-id row
PASS no browser runtime exceptions
Verified 33 browser/script checks.
----EXIT 0----
```

`tools/ui-preview/out/verification.json` 记录 `{"passed":33,"errors":[]}`。

## 3. 契约一致性与对抗性检查（我自己的夹具）

### 3.1 协议面（`packages/mobile-protocol/src`）

| 契约项 | 位置 | 结论 |
|---|---|---|
| `ArchivedFilter = "hide" \| "show" \| "only"` | `src/methods.ts:48` | 一致（三态） |
| `SessionSummary.archived?` / `.pinned?` | `src/methods.ts:31,37` | 一致（可选） |
| `WorkspaceListValue.pinnedSessionIds?` | `src/methods.ts:344` | 一致（可选 = 宿主无置顶集合） |
| `session/list {archived?}` | `src/methods.ts:205` | 一致 |
| `session/search {query, archived?}` | `src/methods.ts:206` | 一致 |
| `session/archive {sessionId, stopActivity?}` → `{archivedSessionIds}` | `src/methods.ts:225,289` | 一致 |
| `session/unarchive` → `{archivedSessionIds}` | `src/methods.ts:226,290` | 一致 |
| `session/pin` → `{pinnedSessionIds}` | `src/methods.ts:227,292` | 一致 |
| `session/unpin` → `{pinnedSessionIds}` | `src/methods.ts:228,293` | 一致 |
| `session/reorder {sessionId, beforeSessionId?, workspaceId?}` → `{workspaceId, sessionIds}` | `src/methods.ts:235,295` | 一致 |
| 5 个新 cap | `src/constants.ts:67-71` | 一致 |
| 7 个新错误码（含 `session/active`/`session/not-grouped` retryable=false） | `src/errors.ts:53-61` | 一致 |

### 3.2 `lib/` 运行期产物与 `src` 一致性（**关键**）

任务特别提示 `packages/mobile-protocol/lib/**` 是被 git 跟踪的运行期产物、Node 测试实际加载它。我用**不动仓库**的方式验证：把 `tsconfig.build.json` 的输出重定向到临时目录重新编译，再逐文件比对 SHA-256。

```text
$ npx tsc -p packages/mobile-protocol/tsconfig.build.json --outDir %TEMP%\proto-lib-check
----TSC EXIT 0----
LIB-IS-IN-SYNC: all 22 files identical
```

**结论：`lib/` 22 个文件与 `src/` 的一次全新编译逐字节一致**，不存在「src 改了、lib 未重建」的过期风险。

补充（执行路径事实）：桥接测试 import 的是 `../src/*.ts`（Node 24 类型擦除），协议则通过包名 `@dsh-mobile/protocol` 解析到 `lib/index.js`；因此 §3.2 的字节一致性直接覆盖了所有 Node 测试读到的协议代码。

### 3.3 桥接对抗检查（`adv-bridge.mjs` → 35/35 PASS）

```text
PASS  A1 no pin + no manual order => session/list === upstream order, byte for byte
PASS  A2 registry sessionIds order is NOT projected (the rejected design)
PASS  A3 pinned sessions lead in pinnedSessionIds order; remainder keeps upstream order
PASS  A4 no pin set (undefined) => no pinned flag and no reorder at all
PASS  A5 manual order permutes only its own container, in the slots it holds
PASS  A6 a session created after the drag surfaces first inside its container
PASS  A7 the ungrouped sentinel container carries ungrouped rows' saved order
PASS  B1 hide/show/only + omitted==hide, with correct archived flags
PASS  B2 no archived collection at all => every row visible, nothing marked
PASS  B3 subagent rows never surface in any filter mode
PASS  B4 session/search keeps upstream relevance order and does NOT apply pin/manual order
PASS  C1 workspace/list omits pinnedSessionIds when the registry exposes none
PASS  C2 workspace/list carries an empty pin set through as an empty array (not omitted)
PASS  C3 workspace/list sessionCount counts only the rows the phone received
PASS  C4 organizationAvailable needs the registry AND all five controller verbs
PASS  D1 an ungrouped session reorders into the sentinel container with NO registry write
PASS  D2 an accounted session mirrors into the registry with the right request
PASS  D3 omitting beforeSessionId appends to the container end
PASS  D4 a failing registry mirror is logged and does NOT fail the move
PASS  D5 an explicit workspaceId that disagrees with ownership is rejected
PASS  D6 an anchor in another container is rejected
PASS  D7 a saved order that predates a new row keeps the new row first across a reorder
PASS  D8 the bridge never raises session/not-grouped for an ungrouped reorder
PASS  E1 upstream workspace/session-active => session/active, retryable=false
PASS  E2 unknown session stays session/not-found
PASS  E3 a pin refused for an archived session falls to session/pin-failed
PASS  E4 an existing BridgeError passes through unchanged
PASS  F1 omitted archived reaches the adapter as an omission; explicit modes pass verbatim
PASS  F2 illegal archived values are rejected, never silently defaulted
PASS  F3 reorder membership is the COMPLETE show view, not the caller's filter
PASS  F4 the five organization verbs require a non-empty sessionId before the adapter
PASS  F5 session/archive passes stopActivity only when it is a real boolean
PASS  F6 organization capabilities are withheld unless organizationAvailable
PASS  F7 a host with no workspace registry advertises neither grouping nor organization
PASS  G1 STORE_VERSION stays 1 and manualOrders is optional (pre-feature store loads)

=== adversarial bridge harness: ALL PASS ===
```

要点对应源码：`sessions.ts:229-313`（顺序算法）、`sessions.ts:200`（哨兵）、`workspaces.ts:128-136`（组织能力门控）、`workspaces.ts:284-300`（best-effort 镜像）、`workspaces.ts:511-519`（错误映射）、`bridge.ts:72-78,118-125,811-833,939`（cap 列表、`archived` 解析、reorder 用例、门控）、`store.ts:20,89`（`STORE_VERSION=1`、`manualOrders?`）。

**关于「被否决的 registry 顺序投影」**：A2 专门构造「上游顺序 = updatedAt 倒序」与「registry sessionIds = 创建顺序」不同，断言 `session/list` 结果严格等于 `controller.list()` 顺序且不等于 registry 顺序 —— 修订版设计被正确实现，未回归。

### 3.4 App 数据层对抗检查（`adv-app.mjs` → 25 PASS / 1 FAIL，FAIL 即 §5.1 缺陷）

```text
PASS  A1 archivedFilter defaults to hide and the first refresh omits the field (v1 wire shape)
PASS  A2 setArchivedFilter('show') sends {archived:'show'} and re-projects the rows
PASS  A3 setArchivedFilter('only') sends {archived:'only'} and keeps only archived rows
PASS  A4 going back to hide restores the live rows and omits the field again
PASS  A5 a later plain refreshSessions() still carries the active mode (no silent reset)
PASS  B1 archiving a live session updates the authoritative set and refreshes
PASS  B2 archiving a running session without stopActivity fails with the actionable reason
PASS  B3 archiveSession({stopActivity:true}) is what the running-confirm path sends
PASS  B4 a generic mutation failure toasts, returns false and never retries
PASS  B5 unarchive removes the row from the authoritative set
PASS  B6 pin/unpin replace the cached pin set with the host's order
PASS  B7 an absent pin set stays absent instead of being fabricated
PASS  B8 an UNGROUPED session is reorderable: no local workspaceId precondition
PASS  B9 reorder passes beforeSessionId only when it is present
PASS  B10 a reorder failure toasts and leaves the cached order untouched
PASS  B11 forkSession returns the new id and refreshes; failure returns undefined
PASS  B12 without the organisation caps every action refuses locally and never calls the host
PASS  B13 a host with full caps enables all three flags
PASS  B14 disconnecting downgrades the caps to unknown instead of keeping the last host's
PASS  C1 the sheet offers exactly the three reference modes, in order, with the default labelled short
PASS  C2 the header-dot rule hides only for the default mode
PASS  C3 the filter button exists only when the host reports a workspace collection
PASS  C4 archived rows are demoted only while the list actually shows archived rows
PASS  C5 dragging needs the reorder cap, an empty query, and stays inside one group
PASS  C6a UPWARD drops report the follower at the target slot; no-op and append behave
FAIL  C6b DOWNWARD drops land on the target slot (expected to FAIL: off-by-one defect)
PASS  C7 the drop target is clamped to the group and rounds fractional rows
```

关于 A5（§3.2「`refreshSessions()` 必须带当前 `archivedFilter`」）：store 在 hide 时**省略**该字段（`store.ts:1923-1924`）。这不等价于违约 —— 桥接 `archived` 缺省即 hide（§1.2、F1/B1 已证），且省略正是「老客户端/v1 兼容」所要求；A5 断言「模式 after 普通刷新仍然生效」，通过。

### 3.5/3.6/3.7/3.8 汇总

- 顺序：A1–A7、D1–D8 全过；无手动顺序 == 上游顺序（A1/A2）。
- 归档：B1–B4 全过；`hide/show/only` + 省略==hide + `archived` 标记 + subagent 永不返回；search 保持相关度顺序但不投影置顶/手动顺序（B4）。
- 未归属拖拽：桥接 D1/D8（哨兵容器、无 registry 写、不抛 `session/not-grouped`）；App B8（无本地 `workspaceId` 前置拦截）。另：`grep not-grouped packages/dsh-mobile-bridge/src/*.ts` → **0 命中**，确认该错误码在桥接中彻底不再抛出（仅保留协议定义 `errors.ts:61`，与 §2.2.3 一致）。
- 运行中归档：App B3 证明确认路径确切发送 `stopActivity:true`；B2 证明未带该参数时被拒且提示含「会话正在运行」；桥接 E1 证明上游 `workspace/session-active` → `session/active` 且 `retryable=false`（`errors.ts:59` 亦为 false）。

### 3.9 诉求 2/5（源码 + 预览 HTML 双查）

- **诉求 2（删「我的电脑 · 已连接」行）**：
  - `CodexControlScreen.tsx:291` 注释与 `:294-302` `pickScope` 实现「已选中且在线 → `host_settings`」，符合 §4.1。
  - 首页除 `:470` 的单行 `CodexChipRail` 外无工作区栏；`grep DshWorkspaceBar` 全仓仅剩 `DshControlPanel.tsx:12` 的**定义**与文档，**无任何渲染点**（§5.6 备注）。
  - 预览 HTML 独立核对：`control-connected-dark.html` 中 `已连接` 仅 2 处，均为无关文案（L286 模型弹层说明、L694 状态判断），**不存在**「… · 已连接 ›」行。
- **诉求 5（删卡片 cwd）**：`SessionRow.tsx` 无 `cwd`/`shortDir` 命中；meta 仅 `formatRelativeTime`（`SessionRow.tsx:281-283`）。预览侧 `verify.mjs` 的对应检查通过，且我另行确认卡片 meta 只含相对时间。

## 4. 人工可核对产物与「截图 × 5 点诉求」逐条对照

截图（绝对路径，均为我本次执行 `render.mjs` 生成）：

- `D:\dev\agentPrograms\dsh_mobie\tools\ui-preview\out\preview-home.png`
- `D:\dev\agentPrograms\dsh_mobie\tools\ui-preview\out\preview-home-archived.png`

我亲自查看了两张 PNG，结论如下：

| 诉求 | 截图可见证据 | 结论 |
|---|---|---|
| 1 顶部只留一行药丸；工作区切换移到分组标题 | 顶部仅 `全部 / NOMIT / DAISY / +` 单行；分组标题为 `DSH Mobile · 2 … 当前`、`开发工具 · 1 … 设为当前` | 通过 |
| 2 删除「我的电脑 · 已连接」卡片 | 顶部 chips 下方直接是「待处理 · 1」，无该行 | 通过 |
| 3 归档筛选（参考图二） | `会话 · 3` trailing 依次为 `1 运行中` → 归档图标按钮 → `+ 新建`；archived 图显示「筛选会话」弹层三行：`隐藏已归档` / `全部对话（显示已归档）` / `仅显示已归档`，末行带 ✓，标题行按钮带强调色圆点 | 通过 |
| 4 卡片左侧排序按钮 + 菜单 | 每张卡片左侧有 6 点手柄；`preview-home.png` 中卡片带 `已置顶`、`运行中` 徽标 | 通过（静态）；**交互层面的「向下拖拽」不通过，见 §5.1** |
| 5 删除卡片里的项目地址 | 卡片 meta 仅「刚刚」「12 分钟前」，无路径 | 通过 |

无法判定项：截图来自 `verify.mjs` 所在的 HTML 模拟预览（预览页脚自述「非 Android 原生截图」），**不能**作为真机 RN 渲染或真实手势的证明；真机拖拽手感/`PanResponder` 与 `ScrollView` 竞争未验证（见 §6）。

## 5. 发现的问题（未自行修复，按要求上报 Lead）

### 5.1 T5-F1（**必修，功能缺陷**）：向下拖拽少一格，单格向下拖拽完全无效

- 位置：`apps/mobile/src/ui/codex/session-organization.ts:97`
  ```ts
  const insertAt = slot > sourceIndex ? slot - 1 : slot;
  ```
  向下移动（`slot > sourceIndex`）时锚点取的是「目标槽前一位的后继」，而 `dropTargetIndex`（同文件 `:68-72` 及其文档「Index the dragged row should occupy」）给出的 `slot` 就是**拖动行最终应占的槽位**。要落在 `slot`，应在移除拖动行后的数组里取 `without[slot]`，即 `insertAt = slot`（向上分支本已正确）。
- 端到端复现（`repro-drop.mjs`，真实 UI 规则 + 真实 `WorkspaceService.reorderSession` + 真实 `projectSessionOrder`）：

  ```text
  gesture                    targetIndex  beforeSessionId  result  expected  verdict
  drag A (idx 0) down 1      1            B                ABCD    BACD      MISMATCH
  drag A (idx 0) down 2      2            C                BACD    BCAD      MISMATCH
  drag A (idx 0) down 3      3            undefined        BCDA    BCDA      OK
  drag B (idx 1) down 1      2            C                ABCD    ACBD      MISMATCH
  drag B (idx 1) down 2      3            undefined        ACDB    ACDB      OK
  drag C (idx 2) down 1      3            undefined        ABDC    ABDC      OK
  drag D (idx 3) up 1        2            C                ABDC    ABDC      OK
  drag D (idx 3) up 3        0            A                DABC    DABC      OK
  drag C (idx 2) up 2        0            A                CABD    CABD      OK
  drag B (idx 1) up 1        0            A                BACD    BACD      OK
  ```

  **可复现步骤**：在首页同一工作区分组内，长按某卡片手柄向下拖动一行后松手 → 刷新后该行回到原位（`ABCD → ABCD`），即任务清单中「拖拽后刷新顺序回跳」的反例；向下拖两格则只下移一格。所有**向上**拖拽与「拖到末尾」均正确。
- 为什么全量测试仍绿：`apps/mobile/test/ui.session-organization.test.mjs:80` 把错误行为写成了断言 ——
  ```ts
  // Dropping the row onto its own current successor swaps the pair, so the
  // follower is that successor's own follower.
  assert.equal(dropBeforeSessionId(ordered, "a", 1), "b");
  ```
  注释描述的是正确结果（后继 `b` 的后继 = `c`，插入到 `c` 之前才形成交换），断言却写成 `"b"`，与注释自相矛盾；`:61` 的 `dropBeforeSessionId(ordered,"b",2) === "c"` 同样固化了该 off-by-one。故测试通过**不能**证明该功能正确。
- 影响：诉求 4 的核心交互「长按拖拽排序」向下方向失效，约占一半拖拽意图。

### 5.2 T5-F2（次要）：切到「隐藏已归档」时若刷新失败，归档行会以**正常样式**继续显示

- 复现（`probe-counterexamples.mjs` P1，真实 store + 可控替身，在 `setArchivedFilter("hide")` 前让 `refreshSessions` 抛错）：

  ```text
  P1 filter=hide  rows=s_live,s_archived
  P1 archived row still rendered while filter=hide? YES (counterexample)
  P1 row demoted/badged? false
  P1 sessionsError set? true
  ```

- 机理：`store.ts:1933-1937` 先 `set({archivedFilter: mode})` 再 await 刷新；`store.ts:1926-1927` 刷新失败只写 `sessionsError`、保留旧 `sessions`，于是上次 `show` 模式取回的归档行留在列表里。又因 `isArchivedRow()` 只在 `show` 模式为真（`session-organization.ts:138-140`），该行**不带**「已归档」徽标、不降级 —— 正是任务要求构造的「UI 显示了归档行但筛选是 hide」。
- 补充：`sessionsError` 虽被设置，但首页并未消费它（`grep sessionsError apps/mobile/src/screens` 无命中；`store.ts:2619` 的 `selectUnreadableSessionsError` 无调用点），因此用户看不到加载失败的提示。
- 影响面：需恰好在该次切换时刷新失败；下一次成功刷新即自愈。严重度低，但状态与筛选语义不一致且无可见提示。

### 5.3 T5-F3（次要，UX 偏差）：搜索状态下左侧手柄消失，会话菜单整条入口不可达

- `CodexControlScreen.tsx:249-251` 将 `reorderable = canReorderGroup({reorderCapability, searching})`，`:438` 传给 `SessionRow`；`SessionRow.tsx:255` 为 `{reorderable ? grip : null}` —— 手柄**同时是**唯一的菜单入口（`onMenu` 仅在此绑定，见 `:437`）。
- 结果：输入搜索关键字时，置顶/重命名/分叉/归档入口同时消失（`canReorderGroup` 在 `searching` 时返回 false）。而 §4.4 只要求**拖拽**在有关键字时禁用（「长按（≈250ms）→ 进入拖拽排序（仅当 `reorderCapability === true` 且当前没有搜索关键字）」），未要求隐藏手柄/菜单。
- 附带健壮性备注：菜单可达性被绑定在 `reorderCapability` 上；真实桥接五位 cap 同进同出（`bridge.ts:939`）所以当前不可达，但若将来出现「只广告 pin/archive 而不广告 reorder」的宿主，菜单会连同 cap 一起消失。

### 5.4 T5-F4（次要，注释与修订版设计冲突）

- `apps/mobile/src/store/store.ts:2012-2014` 注释称列表顺序来自「the bridge's registry projection (protocol §2.2)」。这正是被 §2.2 修订版**否决**的方案（桥接实际是「上游顺序 + 仅对保存过手动顺序的容器就地置换」，见 `sessions.ts:270-313`）。代码行为正确（仅重新拉取列表），但该注释会误导后续维护者重新引入 registry 投影。

### 5.5 T5-F5（次要，测试替身与真实线格式不一致）

- `apps/mobile/src/store/fake-client.ts:486` 在 `show`/`only` 模式对**非归档行**也会写入 `archived: false`；真实桥接只在归档行写 `archived: true`、其余省略（我的 A2/B1 断言分别为 `undefined`）。
- 影响：无。所有消费点均用 `=== true` 判断（`session-organization.ts:139`、`SessionSheets.tsx:102`），已用 `Boolean(...) === false` 断言确认不产生误判。仅属替身保真度问题。

### 5.6 观察项（非缺陷）

- `DshWorkspaceBar` 仍定义于 `apps/mobile/src/ui/codex/DshControlPanel.tsx:12`，但已无渲染点。契约只要求「删除其在首页顶部的渲染」，故不算违约，仅留一处死导出。
- 反例「置顶入口在宿主无置顶集合时仍出现」**未构成缺陷**（`probe-counterexamples.mjs` P2）：`pinCapability` 依 §3.2 由 cap 决定（不依赖 `pinnedSessionIds` 是否存在），此时 `workspace/list` 确实不含 `pinnedSessionIds`、行上也无 `pinned` 标记（未凭空捏造空集合），菜单文案正确回退为「置顶会话」。符合 §1.1/§2.3 语义。
- 反例「手柄菜单出现空操作」**不可复现**（P3）：`重命名`/`分叉会话` 为无条件行且都有真实处理函数，`置顶`/`归档` 行由 cap 门控；不存在无处理器的行。

## 6. 我无法判定 / 未覆盖的部分

1. **真机手势与渲染**：本机无 Android 设备/模拟器，未运行 `pnpm e2e:mobile`（需真机/模拟器）。`PanResponder` 250ms 长按与 `ScrollView` 的手感、拖拽期间 `scrollEnabled={dragSession === null}` 的实际效果、44×44 命中区的真机可点性，均**未验证**（仅静态核对 `SessionRow.tsx:150-202, 219-226` 与 `CodexControlScreen.tsx:478`）。
2. **截图性质**：`preview-home*.png` 由 HTML 模拟预览生成（页脚自述非原生截图），可证明布局/文案/状态，不能证明真机 RN 渲染一致。
3. **DSH 上游行为**：§2.2 关于「DSH 桌面默认 `orderBy:"updated"`、`insertSessionBefore` 在默认排序下不可见、registry `sessionIds` 是 membership」的结论，我按冻结件与 `docs/shared/protocol.md:1080-1090` 采信，**未**重新核查本机 DSH 安装包源码。
4. **`insertSessionBefore` 的 registry 顺序对桌面是否有副作用**：桥接对 accounted 会话做 best-effort 写入（`workspaces.ts:284-300`）。是否符合用户「不要干扰桌面」的预期，需产品判断，非本次契约可判定项。

## 7. 给 Lead 的建议（我不自行修改）

1. **必修 T5-F1**：把 `session-organization.ts:97` 的 `insertAt` 改为 `slot`（向下分支不再减一），并同步修正 `apps/mobile/test/ui.session-organization.test.mjs:61,80` 两处断言与其注释，补一条「向下拖一格后顺序实际改变」的用例；修复后请重跑 `pnpm test:mobile` 与 `repro-drop.mjs` 的等价场景。
2. T5-F2：`setArchivedFilter` 刷新失败时不要保留与新筛选不一致的旧行（例如失败即回退 `archivedFilter`，或在 hide 模式本地剔除已知归档行），并把 `sessionsError` 真正呈现出来。
3. T5-F3：手柄/菜单的可见性应与「是否可拖拽」解耦（搜索时仍显示手柄，仅禁用长按拖拽）。
4. T5-F4/F5：修正过期注释；让 `fake-client` 与桥接线格式一致（非归档行省略 `archived`）。

---

# 复验（第 2 轮）— 2026-10-22

- 复验者：verifier（T5）；任务：共享任务 `task-7`（T8 复验）。
- 范围：第 1 轮 5 个 F 项（F1/F2/F3 由 task-5、F4/F5 由 task-6 修复）+ 全量回归。
- 结论：**通过**。F1/F2/F3/F4/F5 全部确认修复，桥接语义无回归；仅新增 1 项次要观察（非阻断）。

## R0. 复验时的仓库 revision 与环境事实（并发会话）

```text
HEAD = 5d2d49e fix(mobile): stop chat back navigation from getting stuck on an empty chat page
git status --porcelain 条目数 = 103
```

**并发会话**（GUI 扫码入口，非本次改造）在复验期间改动的文件，我**未读取为判据、也未改动**：
`packages/dsh-mobile-bridge/client/index.js`、`packages/dsh-mobile-bridge/test/client-bundle.test.mjs`（M）、
`packages/dsh-mobile-bridge/test/web-pages.test.mjs`（??）、`docs/archive/handoff/README.md`（M）、
`docs/archive/handoff/2026-10-22-gui-pairing-entry.md`（??）。

本轮判据文件的 SHA-256 前 16 位（复验开始时取值，用于确认我评的是同一份内容）：

| 文件 | SHA-256 前缀 |
|---|---|
| `apps/mobile/src/ui/codex/session-organization.ts` | `0DCA09BBACD6689F` |
| `tools/ui-preview/render.mjs` | `6BA139D67C78946D` |
| `tools/ui-preview/verify.mjs` | `681978F8BB034AF9` |
| `apps/mobile/src/store/store.ts` | `E89226CB9E0FEBB5` |
| `apps/mobile/src/store/fake-client.ts` | `F1023F5905D5190A` |
| `apps/mobile/src/screens/CodexControlScreen.tsx` | `D17540E8E2C4F246` |
| `apps/mobile/src/ui/codex/SessionRow.tsx` | `69CE0768070EB562` |

复验期间未再遇到「刚读到的文件又变了」；上述判据文件与并发会话的文件集合无交集。

## R1. 回归命令（我亲自执行）

| 命令 | 第 1 轮 | 第 2 轮 | 结论 |
|---|---|---|---|
| `pnpm typecheck` | exit 0 | `tsc -p tsconfig.base.json --noEmit` → exit 0 | 通过 |
| `pnpm test:protocol` | 5 | `ℹ tests 5 / pass 5 / fail 0` | 通过 |
| `pnpm test:unit` | 167 | `ℹ tests 186 / pass 186 / fail 0` | 通过（增量属并发会话，见 R2） |
| `pnpm test:mobile` | 373 | `ℹ tests 379 / pass 379 / fail 0` | 通过（+6 为本改造新增） |
| `pnpm test:gateway` | 5 | `ℹ tests 5 / pass 5 / fail 0` | 通过 |
| `render.mjs connected dark` + `verify.mjs` | 33 checks | `Verified 36 browser/script checks` → exit 0 | 通过（+3 为 F1/F3 新检查） |

## R2. 测试增量归因（不把并发会话的产出算到本次改造）

```text
$ node --test <packages/dsh-mobile-bridge/test/*.test.mjs 去掉 web-pages.test.mjs 与 client-bundle.test.mjs>
excluded: web-pages.test.mjs (other session), client-bundle.test.mjs (other session)
files: 14
ℹ tests 158 / pass 158 / fail 0
```

即：`pnpm test:unit` 的 186 条中有 **28 条来自并发会话的两个文件**（`web-pages.test.mjs` 全新，其自身 17 条 `test(`；
`client-bundle.test.mjs` 被其修改）。因此 167→186 的增量**不属于**本次会话组织改造。
本次改造自身的测试增量在 App：373→379（`+6`），以及 `ui.session-organization.test.mjs` 中重写的 F1 断言。
（更细的拆解无法给出：本改造的桥接测试文件 `session-organization.test.mjs` 是未跟踪新文件，没有可比基线。）

## R3. F1（拖拽四向）— **通过**

**源码**：`apps/mobile/src/ui/codex/session-organization.ts:110` 已是无方向分支的 `const insertAt = slot;`；
语义在 `:60-67`（`dropTargetIndex`）与 `:78-96`（`dropBeforeSessionId`）统一定稿为
「`targetIndex` = 移动后的最终下标」，并明确「移除后插入到 `without[slot]` 即落在最终 `slot`」。
第 1 轮我指出的旧注释（"`targetIndex - 1` for a downward move" 一类措辞）已不存在。

**独立穷举矩阵**（我自写 `repro-drop2.mjs`，n=4 与 n=5 的**全部** (source,target) 组合共 41 对；
期望值 = 物理直觉「把该行移动到最终下标 target」）：

```text
exhaustive (source,target) matrix: 41 pairs (n=4 and n=5)
  App rule + bridge replay mismatches : 0
  bridge replay structural mismatches : 0
  shipped preview moveSession mismatch: 0

=== EXHAUSTIVE DROP MATRIX: ALL PASS ===
```

- 该矩阵的三条腿分别是：① App 规则 `dropTargetIndex + dropBeforeSessionId`；② **真实桥接**
  `WorkspaceService.reorderSession` + `projectSessionOrder`（即真机链路）；③ **已交付预览**中的
  `moveSession` —— 我把 `out/control-connected-dark.html` 所载的 `moveSession` 函数文本提取出来实例化后穷举，
  即测的是预览真正运行的实现（并发会话第 2 个隐藏 bug「`applyReorder` 赋值给错变量」也随之被覆盖：
  `render.mjs:559-575` 现在写的是 `s.sessions = rewritten;` 并返回 `已移动到…之前`）。

**第 1 轮同一复现器**（`repro-drop.mjs`）重跑，四向全部 `OK`：

```text
drag A (idx 0) down 1     1   C          BACD   BACD   OK
drag A (idx 0) down 2     2   D          BCAD   BCAD   OK
drag A (idx 0) down 3     3   undefined  BCDA   BCDA   OK
drag B (idx 1) down 1     2   D          ACBD   ACBD   OK
drag D (idx 3) up 1       2   C          ABDC   ABDC   OK
drag C (idx 2) up 2       0   A          CABD   CABD   OK
（其余 4 条同样 OK；第 1 轮为 5 条 MISMATCH）
```

**语义是否与实现者一致（任务要求明确回答）**：**一致，无分歧**。以 `[a,b,c,d]` 为例：

| 手势 | 我的期望（最终完整数组） | 实现者新断言 | 是否一致 |
|---|---|---|---|
| a 向下 1 格 | `["b","a","c","d"]` = BACD | `test/ui.session-organization.test.mjs:106` 同值 | 一致 |
| a 向下 2 格 | `["b","c","a","d"]` = BCAD | `:117` 同值 | 一致 |
| b 向下 2 格 | `["a","c","d","b"]` | `:119` 同值 | 一致 |
| d 向上 1 格 | `["a","b","d","c"]` | `:124` 同值 | 一致 |
| a 拖到末尾 | `["b","c","d","a"]` | `:133` 同值 | 一致 |

**测试不再固化错误值**：新助手 `assertLandsAt`（`:53-67`）用 `applyDrop`（`:37-43`，严格按协议 insertBefore 语义重放）
断言**完整数组**且校验 `moved.indexOf(dragged) === slot`；并在 `:148/:154` 做**全下标 ±1 单步穷举**、`:164` 做
(下标 × 目标) 全组合。第 1 轮出问题的 `:80` 位置现在是 `:182` 的 `assertLandsAt(ordered,"a",1) === ["b","a","c"]`（正确的交换结果）。

**预览侧**：`verify.mjs` 新增 `PASS holding the grip and dragging down one row moves it one slot (T5-F1)`，
用真实 PointerEvent 长按并断言 `data-order`（`render.mjs:430` 输出该属性）；总计 36 checks 全过。

## R4. F3（搜索态手柄与菜单）— **通过**

- `apps/mobile/src/ui/codex/SessionRow.tsx:266`：`{grip}` **无条件渲染**（已无 `reorderable ? grip : null`）。
- `:165`：`if (!draggable) return;` —— `draggable` 只拦截长按计时器，点击始终走 `onPress → onMenu`（`:222-229`）。
- `:220`：a11y hint 分两态（可拖：`点击打开会话菜单，长按并拖动可调整顺序`；不可拖：`点击打开会话菜单；搜索或宿主不支持时不能拖动排序`）。
- `CodexControlScreen.tsx:438`：`onMenu={() => setMenuSessionId(session.sessionId)}` 无条件传入；`:439` `draggable={reorderable}`。
- `session-organization.ts:128-133`：`canReorderGroup` 注释明确「只 gate 拖拽，手柄恒显」。
- 预览断言：`PASS searching keeps the session grip visible with its menu label (T5-F3)`、
  `PASS the session menu is still reachable while searching (T5-F3)`。
- 我的探针：`P3 long-press drag offered (no search)? true` / `while searching? false（drag only）`；
  `P4 PASS SessionRow renders the grip unconditionally`、`P4 PASS draggable only guards the hold timer`。

## R5. F2（归档样式 + 失败可见）— **通过**

- 判定改为只看行自身标志：`session-organization.ts:163-165` `isArchivedSession(session) => session.archived === true`；
  `SessionRow.tsx:104` `const archived = isArchivedSession(session);`（不再依赖当前筛选模式）。
- 首页失败提示：`CodexControlScreen.tsx:555-583` 渲染 `accessibilityRole="alert"` + `accessibilityLiveRegion="polite"`
  的行内横幅（`:574` 输出 `{sessionsError}`），右侧 `重试 / 重试中…`（`:577`，`accessibilityLabel="重新加载会话列表"`）
  → `:581 onPress={() => void refreshSessions()}`。
- 我的探针复现同一失败态（切 hide 时刷新抛错）：

  ```text
  P1 filter=hide  rows=s_live,s_archived
  P1 archived row still rendered while filter=hide? YES (counterexample)
  P1 row still demoted/badged from its own flag? true      ← 第 1 轮为 false
  P1 sessionsError set? true
  P4 PASS  home reads sessionsError from the store
  P4 PASS  home renders it as an alert region
  P4 PASS  home offers a retry that calls refreshSessions()
  ```

  即：残留的归档行现在**仍按归档样式呈现**（降级 + 「已归档」徽标），且失败有可见提示与重试入口 ——
  这正是 task-7 对 F2 的验收口径，故判通过。残留性质：该行仍会列在列表里直到重试成功（`sessionsError` 只做提示），
  属已声明的设计取舍，不再构成「归档行伪装成普通会话」。

## R6. F4 / F5 — **通过**

- **F4**：`store.ts:2014-2019` 注释已改写为修订设计（「`sessionIds` 是桥接自持的 `manualOrders`；基线**不是** registry 数组顺序；
  DSH 桌面按 `updatedAt` 倒序、从不显示该数组顺序，投影它会退化为『最早活动在前』」）。
  全仓 `apps/mobile/src` grep `registry projection|registry order` 仅剩 `store/workspaces.ts:44`，
  指的是**工作区分组顺序**（`workspace/list.items`，§5.8.1 要求不得重排），与 session/list 顺序无关 → 无残留误导。
- **F5**：`fake-client.ts:489` 改为 `...(archived === "hide" || !archivedRow ? {} : { archived: true as const })`，
  非归档行**省略**该字段，与真实桥接一致（注释亦说明 §1.1）。我的 `adv-app.mjs A2` 已恢复严格断言
  `liveRow.archived === undefined` 并通过。

## R7. 对抗夹具回归（同一套自写夹具，第 2 轮）

```text
adv-bridge.mjs : 35/35 ALL PASS   （含 A2「registry 顺序未被投影」、B1-B3 归档三态、D1-D8 reorder、E1-E4 错误映射、F1-F7 RPC/cap）
adv-app.mjs    : 27/27 ALL PASS   （含 C6b 向下拖拽回归守卫；A2 恢复 `archived === undefined` 严格断言）
repro-drop.mjs : 10/10 OK
repro-drop2.mjs: 41/41 穷举组合 ALL PASS（App + 真实桥接 + 已交付预览 moveSession）
probe-counterexamples.mjs: P1-P4 共 7 项静态/动态断言全 PASS
```

## R8. 第 2 轮新增的次要观察（非阻断，不修）

**T5-R2-1（次要）**：`sessionsError` 被复用，新的首页横幅会显示「不是列表加载失败」的错误。
`store.ts:2124` 在 **`session/create` 失败**时也写 `sessionsError = createSessionErrorText(error)`，
而横幅的唯一按钮是 `refreshSessions()`（重载列表），并**不会**重试创建。
影响：创建失败时用户看到一条创建错误 + 一个只重载列表的「重试」；下一次创建开始（`store.ts:2073`）或刷新成功（`:1915`）时自动清除。
按钮 a11y 文案「重新加载会话列表」描述准确，故误操作风险低。若要收口，建议横幅只消费列表刷新类错误（或按来源切换按钮动作）。

## R9. 复验结论清单

| 项 | 结论 |
|---|---|
| F1 拖拽四向 / 语义与落点一致 / 测试不再固化错误值 | **通过** |
| F3 搜索态手柄可见、菜单可达、仅拖拽禁用 | **通过** |
| F2 归档样式按行标志判定 + 失败可见提示与重试 | **通过** |
| F4 store 注释与修订设计一致（无 registry projection 措辞） | **通过** |
| F5 fake-client 不再伪造 `archived: false` | **通过** |
| 全量回归（typecheck/protocol/unit/mobile/gateway/render+verify） | **通过**（unit/mobile 增量已归因） |
| 新增问题 | 仅 T5-R2-1（次要，非阻断） |
| 未判定（与第 1 轮相同，未变） | 真机手势与 RN 渲染；截图为 HTML 模拟预览；DSH 上游 `orderBy`/`insertSessionBefore` 结论未复核安装包 |

第 1 轮判定为「不通过」的唯一必修项 **T5-F1 已修复并经穷举矩阵独立确认**；本次改造可判**通过**。
