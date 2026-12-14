# Bot Runtime 变更记录

## Unreleased

- 落地 U5 受管任务生产发送与只读对账调用方：新增独立可选能力位 `bot/v1/tasks-execute`（对应 `context.tasksExecute: true`）、客户端显式 RPC `bot/task/send` 与 `bot/task/status`、`createDshTaskLookup` 摘要查证与可选 `dshDispatch.taskActions`（写开关 `dshDispatch.taskWrites` 维持默认关闭，开启后通过 `BotDshDispatch.trackTaskOperation` 在策略变更/撤权时立即中止在途 TLS 调用并保留 `duringFirstCall` / `duringStatusCheck` 待查证锁）。

- 首次发送也复核原文及目录快照，采用绑定须匹配原创建回执。首次调用尚未返回时仍能核对原请求，同时阻止新上下文覆盖在途命令。

- 显式重试和独立查证统一复核来源、目录与到期时间。绑定查证中断后禁止仅凭缓存继续首发。历史命令缺少原始元数据或回执不一致时保留阻断。

- 节点新增内部原命令查证入口。绑定丢响应后可以单独保存原回执，查证不会认领会话或提交首条消息。绑定和消息共用中断保护。

- 其他任务不能直接追加已被拒绝并保存限制的消息。本人可重新预览并确认合法的历史引用。受管命令仅允许主线程调用，同进程的其他模块实例无法替换活动查询。

- 选择或清单答复校验失败后，已核实的权限限制仍生效。原命令查询期间保留对账入口，中断后允许本人继续只读核对。

- 接管在读取原文后及首次发送前复核目标。排队或运行中的命令保留原查询入口。混合消息中的权限限制独立生效，未明确关联的答复暂停发送。

- 接管需明确空闲且无冲突回执。按任务各版记录阻断未知命令，重新确认只续发核实后的增量。每个问题和清单独立校验答复。

- 修复连续追加时漏发限制语、未知回执被越过、歧义答复误受理和过期会话占用无法恢复的问题。授权前按完整命令检查编码与字节上限。

- 增加个人任务候选、原文摘要复核、授权预览与命令对账。实际发现结果不提供执行动作，失权受管技能继续保留名称。

- 已授权个人交互回合可用 `bot_dsh_environments` 查询本人主机的项目、版本、动作和缺项，不发起电脑执行。

- 受管技能描述可达 1024 个字符，节点在受管摘要、Bot 发起状态行和提示词目录中截取前 320 个字符。

- 共享包校验接受顶层 `README.md` 与 `agents/`、`assets/` 目录。节点仍拒绝内容含本机路径的包。

- 个人技能库模式：每轮受管技能同步后调用 Gateway 节点通道 `inventory`，结果缓存在内存，旧 Gateway 或任何失败都记为未知，不影响技能同步。新增可选能力 `bot/v1/managed-skills-dispatch`（须同时协商 `bot/v1/managed-skills`）。协商后受管技能列表追加「Bot 发起、电脑执行」状态行，列出缺少的连接器、未分配 DSH 电脑、电脑未安装或状态未知。这类行始终关闭且无开关，写入返回 `permission/denied`，不进入提示词目录，不挂工具。未协商的连接列表不变。[受管技能](../../docs/bot/architecture.md#受管技能)

- 共享消费端随 protocol 更新。节点数据目录丢失后补装一次当前已授权的受管技能，Gateway 拒绝计划时立即停止投影。本机卸载和下架在状态丢失后仍然有效。[受管技能](../../docs/bot/architecture.md#受管技能)

- [受管技能](../../docs/bot/architecture.md#受管技能)支持回退与移除。移除后立即停止投影，名称保持保留，目录和按名读取不会回落到同名私有或公共技能，重启后仍然有效。

- 增加[受管技能](../../docs/bot/architecture.md#受管技能)。节点按已配置的账号、Bot 与空间接收 Gateway 签名分发，向本人提供独立的查询和开关修订。模型目录及按需读取复核当前授权、依赖、连接器与资源，原公共、手工和 Obsidian 数据保持独立。

- 为已授权的管理员 Bot 增加 [Mac 专属 Chrome](../../docs/bot/mac-computer.md#专属-chrome)。支持按话题操作网页、单次确认高影响动作、手机切源接管和取消。原生 Helper 不再复用未登记的应用窗口，更新时需同步编译安装 Helper。

- 使用更新后的共享头像契约处理奶龙、Gemini、Grok 与呆猫预设。个人 Bot 的节点同步和群聊头像字段接受新增取值。[升级兼容](../../docs/shared/compatibility.md#宿主能力与可选扩展)

- 群聊每只 Bot 的单个回合最多重试一次尚未建立流的模型请求，覆盖暂时性连接错误和部分上游 HTTP 错误。已执行的工具和已开始的回复流不会因这次重试重放。在节点台账按原回合 ID 记录脱敏的模型重试和失败类别。[节点排查](../../deploy/bot-runtime/README.md#群聊模型故障排查)

- 新增可选能力 `bot/v1/group-sender-name`：个人 Bot 连接协商后，握手上下文带 `groupSenderName: true`，个人群的 `bot/group/turn/send` 可附带账号显示名称 `senderName`，用户消息和群内 Bot 看到的发言人改用这个名字，未提供时仍为「群主」。多人群拒绝该字段。[群聊协议](../../docs/shared/protocol.md#bot-群聊协议)

## 0.1.0 · 2026-12-09

- 修复节点重启时把已确认删除的个人 Bot 当作待加载 Agent 的问题。启动只加载就绪且未删除的 Bot，保留删除标记和操作账本。
- 自定义话题在首个完成的回合后按首条用户消息确定性命名（不调用模型、不占配额）：去掉 Markdown、`@` 提及、URL、附件占位和多余空白，截到约 16 个汉字或 28 个拉丁字符并以「…」结尾，无可用文字时保留「新话题」。`bot_threads` 以幂等 `ALTER TABLE ADD COLUMN` 新增 `title_auto` 与 `suggested_at_count`，用户经 `bot/thread/update` 改名后不再自动覆盖。新增可选能力 `bot/v1/thread-suggest` 与模型工具 `bot_thread_suggest_new`：仅在协商该能力的单 Bot 交互回合挂载，话题已有至少 6 条消息、距上次建议至少 20 条消息、每回合最多 1 次；结果作为 `threadSuggestion` 附在完成回合的 `bot/turn/terminal` 与助手历史项上，未协商的连接收不到该字段。[多话题](../../docs/bot/architecture.md#123-单-bot-多话题threads与上下文重置)
- 多人协作群消费签名群成员与 Bot 清单。支持群作用域准入、实时真人发言、触发者模型和配额、共享记忆角色门控与退权断流。跨账号群执行只装配公共能力。[群聊架构](../../docs/bot/architecture.md#16-phase-4b-多人协作群)

- 模型目录支持按提供商启用图片模态和思考档位发现，并热更新本地 `models[]`。已连接的 App 可以从 Bot 节点读取新选项，档位保存和回合启动均校验当前目录。[节点部署](../../deploy/bot-runtime/README.md#模型目录与热更新)
- Phase 4a 单账号 Bot 群聊复用已认证的 `/bot/v1`。新增 `bot/v1/groups` 协商、同节点同所有者准入、群管理、发言链订阅与独立确认。群支持按 `@`、成员顺序或自动路由串行发言，自动路由可在链上限内交接。每个账号在同一节点最多 32 群，每群 8 只 Bot，每链 5 次 Bot 回合。[群聊协议](../../docs/shared/protocol.md#bot-群聊协议)
- 群台账保存单调消息序号、滚动摘要、带 FTS 的群记忆，以及可在重启后结算的发送请求。清空历史保留记忆与去重记录，删除群级联清理。群回合使用独立的内存工作流，不写个人 Mastra 持久话题。多人群在装配工具前限制为公开资源。[群聊架构](../../docs/bot/architecture.md#15-phase-4a-单账号-bot-群聊)

- Phase 3 Bot 调度 DSH 开发主机：可选 `dshDispatch`（`direct` / `relay`）与 `dshRelay` 配置，能力位 `bot/v1/dsh-dispatch`，单 Bot 开关 `bot/dsh/connection`，模型工具 `bot_dsh_read`、`bot_dsh_dispatch`、`bot_dsh_stop`。派发与停止必须经确认卡片，卡片绑定主机、授权代次、开关修订与目标，执行前再次核实，批准只能使用一次。派发回执通过 `dshDispatches` 下发。无人值守定时任务不挂载 DSH 工具。直连模式在 TLS 握手阶段校验 SPKI pin，反向中继由宿主机脚本 `deploy/bot-runtime/dsh-tailnet-relay.mjs` 承担。[节点部署](../../deploy/bot-runtime/README.md#dsh-开发主机调度可选)

- GitLab、CTeam 与 Obsidian 支持账号级连接、加密凭据和逐 Bot 开关。企业权限单独门控 CTeam。专用客户端按节点白名单和内网权限校验出站请求。
- Obsidian 支持 Git 快进同步、相对路径笔记工具、冲突副本与私有 Skill 差量同步。GitLab 和 Obsidian 写入接入确认卡片，Obsidian 可按账号配置安全目录自动写入。
- 无人值守简报可在现行授权内读取 Google Workspace、QQ 邮箱、GitLab、CTeam 与 Obsidian 数据。节点在定时触发和工具执行时复核授权。[节点部署](../../deploy/bot-runtime/README.md)
