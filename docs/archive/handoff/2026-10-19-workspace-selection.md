# 2026-10-19 · 会话按工作区分类/筛选 + 新会话默认工作区（需求冻结 + 协议定稿）

> 文档状态：历史归档（2026-10-27 整理）。正文保留原记录时点的方案、结论与验证范围；其中“当前”“未实施”和待办不代表现状。当前入口见[文档中心](../../README.md)，功能状态见[现状表](../../shared/feature-matrix.md)。

> 状态标记：✅源码确认 / ✅已运行验证 / ⏳待验证。
> 本轮**只改文档与协议**，无代码变更；实现排 P3。

## 1. 元信息

- 日期：2026-10-19（Asia/Shanghai）
- 触发：用户提出两条需求——(1) 手机查看会话支持按工作区分类与筛选（归档功能先不做）；
  (2) 为 dsh_mobie 建独立工作区，新会话默认使用它，并支持工作区选择。
- 本轮结论：**协议与事实定稿，实现留 P3**。用户对四个关键决策点已逐项拍板（见 §4）。
- 代码改动：无
- 文档改动：
  - `docs/shared/implementation-facts.md`：新增 **§L Workspace 事实核实**（L1–L10）
  - `docs/shared/protocol.md`：新增 **§5.8 工作区分类与筛选**、**§5.9 session/create 与默认工作区**；
    补 `workspace/list` 方法行、`session/create.workspaceId`、`workspace/*` 错误码四项、
    caps 说明、幂等表、§0.2 范围、§0.4 命名对照、§12 取舍 11/11a/11b/11c/11d
  - `docs/archive/design/feature-matrix.md`：改写 S6，新增 **S6b**（默认工作区配置）、**S30**（分类+筛选）
  - `docs/archive/design/native-mobile-remote-design.md`：方法映射表补 `workspace/list`、修正「workspace 枚举未核实」两处
  - `docs/archive/changelog.md`：追加本条对应记录

## 2. 完成度

| 项 | 状态 |
|---|---|
| DSH workspace API 源码核实（含默认工作区、归属不可变、口径差异） | ✅ 源码确认 |
| 本机工作区实际状态核实（8 工作区 / 42 记账 / 78 归档 / 267 session） | ✅ 实测 |
| 四个需求决策点拍板 | ✅ 用户确认 |
| protocol.md 协议定稿（线格式 + 错误码 + caps + 回退） | ✅ |
| bridge 实现（WorkspaceService、defaultWorkspace、可见性过滤） | ⏳ P3 |
| App 实现（分组 SectionList、筛选 sheet、新建下拉） | ⏳ P3 |
| 真实 DSH e2e 验收 | ⏳ P3 |

## 3. 关键核实结论（详见 implementation-facts.md §L）

1. **归属创建时定死，之后不能改**（§L1）。`WorkspaceController` 无 attach/detach Remote 方法；
   `attachSession` 要求 session header 的 canonical `cwd` 与 workspace path **字符串相等**；
   `insertSessionBefore` 只做组内排序。官方 Web UI 也只允许同组拖拽。
   ⇒ 手机 UI **不得出现「移动到工作区」**。
2. **只有 `create {workspaceId}` 才记账**（§L2）。`attachSession` 只在 create/fork 两处被调用。
   这是手机所有新会话掉进「未分组」的根因。
3. **`workspaceId` 与 `cwd` 互斥**（§L3），同时传报 `gateway/bad-request`；bridge 应本地先拦。
4. **默认 cwd = `process.cwd()`**（§L4），不是默认工作区。
5. **DSH 的「默认工作区」是首次使用语义**（§L5）：仅空库时由**桌面 Web 客户端**触发
   （`client.js:1631`），且删过一次就永久禁用。**不能复用为手机的运行期默认**。
6. **registry 是同步内存投影**（§L6）：`workspaceRegistry.list()` 不做持久化读。
   ⇒ bridge 无需订阅 `workspace/follow`，`workspace/list` 现读即最新。
7. **手机 list 口径 ≠ 桌面**（§L7）：官方 `list()` 不过滤归档/空白；桌面隐藏 subagent、非当前 blank、
   已归档。本机归档 78 条、磁盘 267 个 session（182 个来自探针目录）——不处理即噪音。
8. **默认工作区 id 无公开读接口**（§L8）⇒ 只能来自 bridge 配置。
9. **web profile 必有 workspace controller**（§L9）⇒ 惰性 `ctx.get()` + caps 协商，不改 `inject`。

## 4. 用户已拍板的决策

| # | 决策点 | 选择 |
|---|---|---|
| 1 | 「dsh_mobie 独立工作区」的含义 | **新建专用手机工作区目录**（不复用项目工作区，避免手机/桌面会话混在一起） |
| 2 | 列表口径 | **只读隐藏已归档**（不做归档动作；不隐藏 blank，避免「刚建就消失」） |
| 3 | 新建交互 | **一键用默认工作区；下拉箭头才展开选择器**（选择器显示各工作区会话数、当前默认打勾、记忆上次选择） |
| 4 | 本轮范围 | **先定协议 + 文档，实现放 P3** |

## 5. 协议定稿要点

### 5.1 新增方法 `workspace/list`（只读、非流）

```jsonc
{ "t": "req", "id": "c_05", "method": "workspace/list", "args": {} }
→ { items: [{workspaceId, title, path, sessionCount, createdAt, updatedAt}],
    archivedSessionIds: [...], defaultWorkspaceId?: "..." }
```

- 数据源 = `ctx.workspaceRegistry.list()` 同步投影；每次现读，不订阅、不缓存。
- `sessionCount` 与 `session/list` 同口径（过滤后计数）。
- `defaultWorkspaceId` 是 **bridge 配置**，不是 DSH 的首次使用默认。
- 能力缺失时不进 `caps`，手机退回平铺列表。

### 5.2 `session/create` 增加 `workspaceId`

- 与 `cwd` 互斥；响应新增 `value.workspaceId`（实际生效归属，未归组时缺省）。
- 默认解析顺序：显式 `workspaceId` > `allowUngrouped:true` > bridge 配置默认 > 不传。
- bridge 用配置的 `defaultWorkspacePath` 调 `workspaceController.create({path})`（**天然幂等**）。
- 配置目录不存在时**显式失败** `workspace/default-unavailable`，**不静默降级**。

### 5.3 可见性或口径

| 条件 | 是否下发 |
|---|---|
| `origin === 'subagent'` | ❌ |
| ∈ `archivedSessionIds` | ❌（本期唯一过滤） |
| `blank` 且非当前会话 | ✅ **照常下发**（与桌面有意不同） |

### 5.4 新增错误码

`workspace/not-found`、`workspace/default-unavailable`、`workspace/attach-failed`、`workspace/unavailable`。

## 6. 证据

| 证据 | 位置 |
|---|---|
| Workspace Remote 方法全集 | `dsh-api-workspace-controller/lib/types/index.d.ts:42–111` |
| `create` 的 `workspaceId`/`cwd` 互斥与 attach | `dsh-api-session-controller/lib/index.js:755–787` |
| `defaultCwd = process.cwd()` | 同上 `:2957` |
| attach 的 cwd 校验 | `dsh-workspace/lib/index.js:112–123` |
| `initializeDefault` 生效条件 | `dsh-workspace/lib/index.js:421–437` |
| 桌面首次初始化触发点 | `dsh-client-ui-workspace/lib/client.js:1625–1631` |
| 桌面 `startSession` 落点规则 | 同上 `:1499+` |
| 桌面可见性口径 `sessionVisible` | 同上 `:964–973` |
| 官方 `list()` 无过滤 | `dsh-api-session-controller/lib/index.js:1965–2000` |
| 本机工作区状态 | `%USERPROFILE%\.dsh\storages\workspace.json` |

## 7. 运行手册（P3 实现时用）

```powershell
# 看当前工作区注册表（只读）
$j = Get-Content "$env:USERPROFILE\.dsh\storages\workspace.json" -Raw | ConvertFrom-Json
$j.global.workspaceIds
$j.tables.workspaces.PSObject.Properties | ForEach-Object { $_.Value.path }

# 看某目录下有多少 session（评估未分组噪音量）
Get-ChildItem "$env:USERPROFILE\.dsh\sessions" -Directory | ForEach-Object {
  "$($_.Name) => $((Get-ChildItem $_.FullName -Directory -EA SilentlyContinue).Count)"
}
```

## 8. 风险

| 风险 | 缓解 |
|---|---|
| 未分组噪音极大（本机 267 session，182 个来自探针目录） | 分组 UI 对未分组默认折叠（阈值 30）；后续可考虑 bridge 侧按 cwd 前缀排除 `.tmp` |
| 手机建会话后桌面看不到分组归属 | 归属 = 创建时的 `workspaceId`；桌面端同一 workspace 下立即可见（同一 registry） |
| bridge 配置的默认工作区目录被删 | 显式 `workspace/default-unavailable`，用户可见；不静默降级 |
| 电脑端删除工作区后手机仍缓存旧 id | create 返回 `workspace/not-found`；手机刷新 `workspace/list` 重选 |
| 非 web profile 无 workspace controller | caps 协商 + `workspace/unavailable`；手机退回平铺 |
| 误以为可跨工作区迁移会话 | 文档 + UI 双重禁止；这是上游语义限制而非实现遗漏 |

## 9. 起手步骤（P3）

1. `packages/mobile-protocol/src/methods.ts`：`MethodArgsMap`/`MethodValueMap` 加 `workspace/list`；
   `session/create` args 加 `workspaceId`/`allowUngrouped`，value 加 `workspaceId`；
   `SessionSummary` 加 `workspaceId?`；`constants.ts` 的 `BRIDGE_CAPABILITIES` 加 `workspace/list`。
2. `packages/dsh-mobile-bridge/src/workspaces.ts`（新）：`WorkspaceService`，惰性取
   `ctx.get("workspaceController")` 与 `ctx.get("workspaceRegistry")`；实现 `list()`、`resolveDefault()`、
   `ensureDefault()`。
3. `sessions.ts`：`create()` 支持 `workspaceId`；`mapSessionSummary` 附 `workspaceId`；
   `list()`/`search()` 加可见性过滤（subagent + archived）。
4. `bridge.ts`：路由 `workspace/list`；`session/create` 参数互斥校验；错误码映射。
5. `apps/mobile`：`store` 加 `workspaces` 状态与 `refreshWorkspaces()`；`createSession(workspaceId?)`；
   列表改 `SectionList` 分组；`+ 新建` 加下拉；筛选 sheet + 按 host 持久化。
6. 验收：`tools/bridge-probe` 加 workspace 场景（默认工作区、显式选择、归档隐藏、未分组兜底）；
   `tools/mobile-e2e` 加 App 侧分组断言；模拟器实测。

## 10. 未完成 / 进程状态

- 本轮未启动任何 dsh / bridge / 模拟器进程，无需清理。
- 未提交 git（用户未要求）。改动均为 docs 目录下 4 个文件的新增/修订。
- 下一步待用户确认是否进入 P3 实现。
