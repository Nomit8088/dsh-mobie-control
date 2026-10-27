# DSH 手机控制扩展

> 文档状态：历史归档（2026-10-27 整理）。正文保留原记录时点的方案、结论与验证范围；其中“当前”“未实施”和待办不代表现状。当前入口见[文档中心](../../README.md)，功能状态见[现状表](../../shared/feature-matrix.md)。

在 Codex 黑白灰界面中增加 DSH 的工作区、会话配置和完整会话指标。该实现基于已安装 DSH 0.2.1-rc.2 的真实服务；运行中的 Host 是否启用对应插件，以能力协商与实时清单为准。

## 工作区

- 会话归属来自电脑工作区注册表的 `sessionIds`，桥接转换为 `SessionSummary.workspaceId`。不根据路径字符串推断归属；未知归属归到未分组。
- 首页**没有**独立的工作区入口：会话列表按工作区分组，每个分组标题行是
  `[▾/▸] [工作区 · N] [路径] [切换控制]`。当前分组显示「当前」徽标（点击打开工作区
  选择弹层，因此空工作区也能被选中），其他分组显示「设为当前」一步切换。
  同一个当前工作区同时决定已有会话列表与新建目标；首页输入直接创建新会话并发送首条消息。
- 手机只读取并选择电脑已有工作区，不提供登记、重命名或移除入口，也不调用工作区写入接口。
- 默认选择电脑配置的默认工作区，其次选择首个已登记工作区；没有可用工作区则显示未分组。工作区能力缺失时跟随电脑默认目录。
- 已有会话不能移动到另一工作区。选择当前工作区不会移动既有会话；所有新建入口使用同一个当前选择，新建前等待工作区读取完成。

## 会话组织：归档、置顶、排序、分叉

首页「会话 · N」标题行有一个归档筛选按钮，会话卡片左侧有一个 6 点手柄。四类操作的
权威状态都在电脑端，手机只发请求并重新读取，不在本地重排或二次过滤：

| 操作 | 入口 | 协议 | 说明 |
|---|---|---|---|
| 归档筛选 | 「会话 · N」标题行的图标按钮 → `CodexSheet` | `session/list`、`session/search` 的 `archived` | `hide`（默认）/ `show` / `only`；非默认模式按钮上有强调色圆点。归档行的降级样式只由 `session.archived === true` 决定，与当前筛选模式无关。宿主无 `workspace/list` 时隐藏该按钮 |
| 归档 / 取消归档 | 卡片手柄 → 菜单 → 归档 | `session/archive`、`session/unarchive` | `running` 会话先确认（会停止当前回合与后台任务），确认后带 `stopActivity: true`；主机拒绝运行中归档时映射为 `session/active`，提示先停止 |
| 置顶 / 取消置顶 | 卡片手柄 → 菜单 | `session/pin`、`session/unpin` | 顺序权威来源是 `workspace/list.pinnedSessionIds`；`session/list` 已按置顶优先投影，手机不自行重排 |
| 拖拽排序 | 卡片手柄长按 ≈250ms | `session/reorder` | 仅在宿主机广告 `session/reorder` 且没有搜索关键字时可用（手柄本身仍可见、菜单仍可达）；松手以目标位置下一行作为 `beforeSessionId`，末尾省略。未归属会话也能拖（容器由桥接保存） |
| 分叉 | 卡片手柄 → 菜单 | `session/fork` | 成功后刷新列表并提示；不会自动重试 |
| 重命名 | 卡片手柄 → 菜单 | `session/rename` | 沿用聊天页的重命名弹层风格 |

- 这些方法都**非幂等**（协议 §4.4）：失败向上抛错并提示，绝不自动重试。
- 菜单**不提供**「复制 Session ID」：RN 0.88 没有 Clipboard，不为此引入原生模块。
- 拖拽用 RN 核心 `PanResponder` + `Animated` 实现（项目不依赖 gesture-handler / reanimated）；
  拖拽期间列表 `scrollEnabled=false`，拖拽范围限同一分组内。
- 拖拽的 `targetIndex` 是**移动后的最终下标**：`dropBeforeSessionId` 在移除被拖行后的数组里
  把该行插到同一下标处，无「向上/向下」分支；停在末尾 = 落到分组末端，协议用省略
  `beforeSessionId` 表达（与「位置没变、不发请求」共用 `undefined`，调用方按
  `targetIndex === sourceIndex` 先判空）。
- 刷新失败时列表保留旧数据，首页会在会话列表上方显示内联错误横幅（`sessionsError` + 「重试」），
  否则用户看到的是一份既不符合当前筛选、又毫无提示的陈旧列表。

## 模型、Agent 预设、权限

- 输入框上方只展示模型、权限两个中性胶囊；支持的推理强度作为附加项。宽度按当前屏幕与按钮数量分配，长标签省略且保留完整无障碍标签，深浅模式跟随现有主题。选项只来自 `control/catalog`。
- 新会话的 Agent 预设移至「设置 → Agent 预设」，参考 DSH 设置中的预设清单、说明和默认项。支持搜索与跟随电脑默认，使用本机 settingsStore 按电脑持久化；不改写电脑全局默认。新建等待偏好恢复，失效偏好明确报错并允许重选或清除。
- 已有会话的 Agent 预设在顶部上下文信息中只读展示，来源为当前会话设置或完整投影，不从新会话偏好填充。更改设置页默认值不会改变已有会话。模型/权限应用并读回核对后才允许发送首条指令；运行中不修改配置。模型可能由 DSH 保存为电脑部署默认。
- 模型使用 `sessionController.modelCatalog()/selectModel({sessionId,provider,model,reasoningEffort?})`。
- 预设清单使用 `agentPresets.remoteExportList()`，新建时传递 `session/create.agentPreset`。不输出预设正文、可执行配置或模型凭据。
- 权限使用电脑提供的预设名称与说明，用户确认后执行白名单 `/permission <id>` 的规范命令，不当作模型提示文本发送。该入口不能执行任意命令。
- 权限组合由电脑定义；`approval: never` 表示拒绝需要审批的请求，不代表自动允许。文件访问范围取决于独立的 sandbox 策略。
- 新版本手机连接旧桥接插件时，明确显示能力不可用，不伪造清单或成功反馈。

## 指标口径

指标不再占用独立的整行指标条：会话页顶栏右侧是一个紧凑的上下文控件
（`SessionContextChip`），点击打开 `SessionInfoSheet` 查看完整指标。完整投影优先，
缺失显示 `—`，不从聊天窗口、流式坐标或加载页数推算全量。

| 展示 | 来源与口径 |
|---|---|
| 轮数 / 步数 | `sessionStats.turns/steps`，累计已闭合步骤；失败、取消的闭合步骤也可能计入 |
| tok/s | `decodeTokens / (decodeMs / 1000)`，排除首 Token 等待时间与工具时间 |
| 缓存命中 | `cacheReadTokens / (uncachedInputTokens + cacheReadTokens + cacheWriteTokens)`，只统计输入侧，写入缓存不是命中 |
| 输入 / 输出 / 缓存 Token | `tokenUsage` 的互斥桶；reasoning 已包含在输出中，不重复相加 |
| 上下文估计 / 上限 | `contextPressure.projectedTokens ?? pressureTokens` 及 `contextWindow`，下一次请求的近似占用，不能用累计 Token 或 heuristic breakdown 相加替代 |
| 上下文组成 | `contextBreakdown` 的 `systemTokens/toolsTokens/messageTokens`，**启发式估算**，标注 `~`，三者之和与占用总数不相等属正常；只用来画分段条和列出组成，不作为总数 |

顶栏控件两行：`步 N · R tok/s`，以及迷你轨道 + `上下文 P%`。分子或上限任一缺失时
不显示轨道、百分号显示 `—`（速率未知时连分隔符都省掉），**不**用 0 填充。
分段条把三个启发式桶按比例**缩放**到权威占用百分比上，不是第二个总数。
实现见 `apps/mobile/src/ui/codex/session-info.ts`（纯函数，`node --test` 覆盖），
口径与 DSH 自身 ContextMeter 的 `contextOccupancy` 一致。

进入聊天时读取投影，前台每 5 秒刷新 `session/projections`；后台暂停，返回前台刷新。防止并发轮询，并按 Host、连接代次、会话、投影水位拒绝过期响应。快照的 `{asOfSeq,values}` 与 RPC 的 sequenced 包装均解包；修复原先 todos/goal 基线忽略 values 包装的问题。

## 线协议增量

手机使用的可选能力与后端兼容请求如下。工作区增删改仅保留后端兼容实现，手机端已移除调用与 UI：

| 方法 | 参数 | 返回 |
|---|---|---|
| `control/catalog` | `{}` | 安全展示清单、各域选择能力、工作区管理能力 |
| `workspace/create` | `{path}` | `{workspaceId}` |
| `workspace/rename` | `{workspaceId,title}` | `{workspaceId}` |
| `workspace/remove` | `{workspaceId}` | `{workspaceId}` |
| `session/settings/get` | `{sessionId}` | 规范模型、预设、权限、blank/running |
| `session/settings/update` | `{sessionId,model?,preset?,permission?}` | 读回设置 |

设置请求拒绝未知字段，模型字段只允许 provider/model/reasoningEffort。每个新请求沿用绑定、吊销、授权代次和租约校验。工作区与配置能力不加入手机 hello 的必需能力列表，登录后从电脑 hello_ok.caps 发现；因此旧桥接和未启用工作区的 Host 仍可连接。工作区管理、模型与预设等能力按服务存在情况协商，不强制依赖可选插件。三个清单独立降级、限制条数和字节预算，不允许因一个源失败而隐藏其他能力。

组合设置不是事务：若较后步骤失败，前面操作可能已提交；手机重新读取设置并报告失败，不静默发送或自动重试。各 UI 按钮通常只改一个配置域。

## 主要实现

- `packages/mobile-protocol/src/controls.ts`：规范 DTO。
- `packages/dsh-mobile-bridge/src/control-settings.ts` 与 `workspaces.ts`：真实 DSH 适配与参数校验。
- `apps/mobile/src/ui/codex/DshControls.tsx`：自适应选择器。
- `apps/mobile/src/ui/codex/SessionInfo.tsx` 与 `session-info.ts`：会话页顶栏的上下文控件、指标弹层，以及可单测的占用/组成/格式化口径。
- `apps/mobile/src/ui/codex/AgentPresetSettings.tsx`：设置中的新会话预设清单、默认值与主机隔离。
- `apps/mobile/src/chat/reducer.ts` 与 `session-metrics.ts`：完整投影与指标口径。
- `apps/mobile/src/store/store.ts`：Host/会话状态隔离、创建配置读回与刷新。
- `tools/ui-preview/render.mjs`：带模拟数据的可交互 HTML 预览；不是 Android 原生截图，也不连接电脑。
