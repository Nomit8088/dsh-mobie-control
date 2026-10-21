# DSH 手机控制扩展

在 Codex 黑白灰界面中增加 DSH 的工作区、会话配置和完整会话指标。该实现基于已安装 DSH 0.2.1-rc.2 的真实服务；运行中的 Host 是否启用对应插件，以能力协商与实时清单为准。

## 工作区

- 会话归属来自电脑工作区注册表的 `sessionIds`，桥接转换为 `SessionSummary.workspaceId`。不根据路径字符串推断归属；未知归属归到未分组。
- 首页设备栏下方只保留「工作区」单选入口。同一个当前工作区同时决定已有会话列表与新建目标；首页输入直接创建新会话并发送首条消息。
- 手机只读取并选择电脑已有工作区，不提供登记、重命名或移除入口，也不调用工作区写入接口。
- 默认选择电脑配置的默认工作区，其次选择首个已登记工作区；没有可用工作区则显示未分组。工作区能力缺失时跟随电脑默认目录。
- 已有会话不能移动到另一工作区。选择当前工作区不会移动既有会话；所有新建入口使用同一个当前选择，新建前等待工作区读取完成。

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

指标条位于聊天页顶部，点击可展开。完整投影优先，缺失显示 `—`，不从聊天窗口、流式坐标或加载页数推算全量。

| 展示 | 来源与口径 |
|---|---|
| 轮数 / 步数 | `sessionStats.turns/steps`，累计已闭合步骤；失败、取消的闭合步骤也可能计入 |
| tok/s | `decodeTokens / (decodeMs / 1000)`，排除首 Token 等待时间与工具时间 |
| 缓存命中 | `cacheReadTokens / (uncachedInputTokens + cacheReadTokens + cacheWriteTokens)`，只统计输入侧，写入缓存不是命中 |
| 输入 / 输出 / 缓存 Token | `tokenUsage` 的互斥桶；reasoning 已包含在输出中，不重复相加 |
| 上下文估计 / 上限 | `contextPressure.projectedTokens ?? pressureTokens` 及 `contextWindow`，下一次请求的近似占用，不能用累计 Token 或 heuristic breakdown 相加替代 |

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
- `apps/mobile/src/ui/codex/DshControls.tsx`：自适应选择器和含会话预设的上下文指标展示。
- `apps/mobile/src/ui/codex/AgentPresetSettings.tsx`：设置中的新会话预设清单、默认值与主机隔离。
- `apps/mobile/src/chat/reducer.ts` 与 `session-metrics.ts`：完整投影与指标口径。
- `apps/mobile/src/store/store.ts`：Host/会话状态隔离、创建配置读回与刷新。
- `tools/ui-preview/render.mjs`：带模拟数据的可交互 HTML 预览；不是 Android 原生截图，也不连接电脑。
