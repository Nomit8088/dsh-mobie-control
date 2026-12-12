# Bridge 依赖的 DSH 宿主行为

状态：当前维护。会话、事件、工作区和加载事实以 DSH `0.2.1-rc.2` 的核对基线记录；平台 provider 与历史目录扫描在 `0.2.1-rc.2`（Cordis 4.0.5）和 `0.2.2-rc.4`（Cordis 4.1.x）上核对（provider 真实 Cordis 回归 + 线上 `/admin/debug`）。升级时核对实际安装产物、运行时服务和完整实例域。[兼容](compatibility.md) · [Bridge 开发](../bridge/development.md)

## 会话控制与事件

- `ctx.sessions` 用于声明会话扩展。Bridge 的业务调用使用 `ctx.sessionController`。从 Cordis 服务取出方法时保留接收者；可选服务按运行时能力检查。
- `prompt` 成功表示受理，生成和工具执行另由事件驱动。`cancel` 停止当前回合。`page` 提供持久事件分页，`follow` 先交付基线，再推送新事件与当前 assistant 流。后者是按回合/流和代次分段的临时投影，完整历史以持久事件为准。
- 重连从新快照和可读分页恢复。宿主不公开支持按任意 `lastSeq` 订阅历史尾部；流断口用新流基线处理。`control` 和 `projections` 提供当前状态，API 的字段及可选行为见[业务协议](protocol.md)。
- 搜索沿用宿主相关度；分叉由宿主建立新会话，已显示列表不能据以确认一次丢失响应的创建或分叉。平台的原操作证据及隔离见[平台协议](platform.md#共享会话与原操作)。

## Windows 上的 Skill 目录与消息受理

2026-12-12 在 Windows、Node.js `24.14.1`、DSH `0.2.2-rc.1`、Cordis `4.1.0` 上，用 [Bridge 编译产物](../../packages/dsh-mobile-bridge/lib/bridge.js) `0.2.0`（`f3f9d2a`）和安装目录中的宿主模块执行[隔离探针](../../tools/bridge-probe/README.md#多端调度基线)。Agent、队列、事件与技能内容由夹具提供。结论只适用于该组合。

- `SessionSkillCatalog.list({sessionId})` 在有、无活跃 Agent 时均列出允许用户调用的夹具项，保留 `modelInvocable: false`，不列仅模型可用的项。未测目录提供者、预设差异和热更新。现有工作台 [Skill 目录](../../packages/dsh-mobile-bridge/src/command-catalog.ts)另走 `ctx.skills.list`。受管发现还需核对实际工作区、实装 ID 与授权，并过滤本机路径。
- 宿主 `ToolsService.guard` 能在 `ToolExecutionPipeline.prepare` 中按 Agent 拒绝 `skill` 工具，其他 Agent 的准备结果不变。`tools.restrict` 的类型约定只收窄继承的工具，当前作用域自行注册的工具不受其限制。两者都没有为 `SessionPromptRequest` 提供任务来源字段。
- [Bot 文本](../../packages/dsh-mobile-bridge/src/bridge.ts)经 `prompt` 进入收件箱时来源为 `user`，携带 `bot_dsh_` 开头的 `rpcId`。模型直接读取用户专用项被拒绝，但模拟用户调用在 `agent/pre-step` 生成了 `skill-invocation`，上述守卫调用次数没有增加。注销夹具项后目录和展开结果均为空。仅观察到指令展开，未运行模型或脚本。请求号用于关联，不能作为授权证明。
- [SessionService](../../packages/dsh-mobile-bridge/src/sessions.ts) 合并在途请求，已受理摘要缓存 60 秒、最多 2000 条。缓存内同号异参返回 `session/request-id-conflict`。重建服务后，宿主检查队列或 `user/message` 的 `source.rpcId`。模拟恢复同号历史且文本不同时仍返回 `accepted`，没有再次入队。模拟两种证据都缺失时原请求再次入队。重建对象未覆盖真实日志落盘和崩溃恢复，业务去重仍需持久化摘要与执行回执。

## 审批、提问和 owner 会话

Host approval / question 服务负责 pending 仲裁，Bridge 通过宿主内部 loopback 的 `$events` 注册远端 owner 参与仲裁。宿主的持久会话事件才提供已解决的证据。`$events` 取消消息可来自 claimant 手动响应、归属变化或失效；Bridge 先等待可靠投影或持久事件，再结算，无法确认时保留不确定状态。`open` 提问从待答仲裁回答，进入 `continued` 后使用 `userQuestions.answer`，同一个请求只在实际权威状态下回答。

宿主 web owner 会话与手机业务身份独立。精确的 `/` 用于 owner cookie 引导，不将本地引导凭据放进手机连接。宿主 API 与 owner 连接服务的监听范围须按实际 profile 验证。见 [Bridge 组装](../../packages/dsh-mobile-bridge/src/bridge.ts)及[业务协议](protocol.md#7-pending-交互审批与提问)。

## 工作区

会话归属在创建意图中通过 `workspaceId` 明确给出；只用 `cwd` 不能据以记为某工作区。`workspaceId` 与显式 `cwd` 不同时传入。宿主缺少默认工作区公开读接口时显示未知，从 `workspaceRegistry.list()` 获得可用的当前投影，`defaultCwd` 可能是宿主进程启动目录。工作区字段和空白会话边界见[业务协议](protocol.md#58-工作区分类与筛选)。

## 插件、配置和附件

- DSH bundle 需要有效包名、入口和已发射的 JS。加载器优先默认导出再查找命名导出；配置通过当前 entry ID 查找。Cordis 的 scoped 设置由原接收者的 `.get()` 读取。插件元数据和前端配置入口见 [Bridge 包](../../packages/dsh-mobile-bridge/package.json)与[Bridge 开发](../bridge/development.md)。
- 文件附件经宿主 `fileUploads` 的流式接口生成 receipt，绑定 Agent 与 Session 后作为 prompt 文件 part 使用。图片 part、上传 receipt、宿主历史图片引用、`present` 交付物坐标各自应用其作用域。历史读取核对持久会话引用，交付物定位到实际事件和索引。见[业务协议](protocol.md)。
- 固定 owner 需要实际加载的 provider、原物理历史目录、稳定域标识和当前 checkpoint。Cordis `4.0.x` 的服务实现记录直接给出所属 `fiber`，`4.1.x` 改为 `ctx.fiber`；provider 同时接受两种形态，仍要求归属为其挂载的 JSONL 子 fiber。旧宿主 `list()` 不返回 `location` 时按后端 `locate()` 补齐绝对产物路径再交给目录扫描；无法解析的行保持未匹配并阻断。物理域身份取 inode 与创建时间，不含会随挂载变化的 `st_dev`；旧记录在挂载号区间内核对同一 inode/创建时间后沿用原域 ID。受控组合的注册或进程测试仅覆盖其运行环境。共享、转换和跨写者恢复需要对应独立运行证据。[平台准入](platform.md#生产准入与验收)
- 平台历史目录扫描只认日志代次 `session[.v3|.v4].jsonl[.zstd]` 和普通 `session.lock` 租约文件（`0.2.2` POSIX，后者不计入计数与指纹）；只有 `session.lock` 无日志仍按 `no-artifact` 阻断，别名/链接按 `aliased-artifact` 阻断。见[目录扫描](../../packages/dsh-mobile-bridge/src/platform-domain-catalog.ts)。
