# App 变更记录

本文件记录 Android App / Cetus。Tag 使用 `app/vX.Y.Z`，流程见[独立发布规范](../../docs/releases.md)。

## Unreleased

- CET-077 区分安装包配置错误与平台初始化失败。统一托管建连、连接器核权和任务事件合并。任务文件在预览与选择保存目录后复核原作用域，撤权后停止未完成的保存。原生拨号与探针统一拒绝已退役的工作台 v2 路径。

- CET-029 统一应用内线性图标、Android 单色桌面图标和通知剪影。双首页分别显示置顶、在线和未读，工作台区分发送、排队、立即介入和本机待发。权限预设、文件格式与远程控制方有独立标识。
- CET-030 重做[连接恢复与草稿确认](../../docs/app/usage.md#实例会话与文件托管首页)、听写、审批和任务反馈。派发配置变化后需重新核对，回执不明时可核实原请求。预览从实际比例缩放，急停可中断接管等待。减少动画时保留状态图形、文字和操作。
- CET-046 新增[知识库](../../docs/app/usage.md#知识库)入口。可授权多库、设置默认空间、按来源查阅与收藏、引用到私聊，逐次预览保存回复并核实回执。支持查看各副本版本及按需快进指定电脑。保留已有共享 Vault 与 Skills。
- CET-070 从 Bot 派发回执打开交付文件或重试预览时，重新核对原电脑授权。手机收到撤权后关闭预览，旧话题的重试不能打开新话题的文件。
- CET-072 [工作台待发送队列](../../docs/app/usage.md#实例会话与文件托管首页)只计入普通用户消息，子代理、后台任务和权限通知不再出现编辑、删除或介入按钮。
- CET-073 Agent Team 开关变化不再生成「未识别事件」聊天行。会话详情继续显示宿主回读结果和失败提示。
- CET-076 修复工作台打开和恢复 DSH 0.4.0-rc.1 空会话时报错的问题。首条消息能正常显示并写入本机文字缓存，迟到的空会话投影不会清除刚加入的队列项。搜索翻页时收到撤权通知后，丢弃仍含已撤权会话的结果页。

## 0.7.17 · 2026-12-27 · versionCode 43

- 基于 `0d6461c942` 更新 App 版本并发布至 Gateway，操作 `op_h0eBmb5EdPO5ddaftMV3Mw` 已对账。公网清单 Ed25519 验签通过，完整回下载 APK 的 SHA-256 为 `91341c437f433176bf59e9f76a8c2bd3df52f265df0336aca33bcbcfb85d9ee7`，与本地构建一致。APK v2 签名证书与 0.7.16（versionCode 42）相同。App 类型检查通过，Windows 测试清理 SQLite 临时目录时报错，macOS Node 24 全套复测 2319 项通过、6 项跳过。未做真机覆盖安装。
- CET-074 [工作台与 Bots](../../docs/app/usage.md#bots-首页布局与置顶)切换后各自保留列表位置。Bot 与群聊混合置顶，长按单个 Bot 可打开设置或添加到工作台。创建、续查和入群统一从 Bots 的「＋」进入。选填的性格提示在原 Bot 就绪后另行保存，失败可单独重试。
- 工作区改为整行选择。只有创建权时也先核对目标工作区。会话长按管理，排序把手支持读屏操作。电脑显示名和图标在本机按电脑保存。输入框补足首末行留白，私聊回底箭头避开时间。[时间线](../../docs/app/usage.md#任务进度和会话活动)分开显示任务完成数、加权进度与并行状态，报告可切换列表和分层图。
- 在支持任务话题的节点上，关闭 Bot 派发时先停止旧订阅，避免授权变化通知触发并发读取而覆盖关闭回执。结果不明时仍需核对，设置直达不清私聊未读。详见[入口与回归清单](../../docs/app/ui-regression.md)。

- CET-075 [私聊电脑操作审批](../../docs/app/usage.md#在私聊中处理连续审批)支持跟随节点本地审核、复用当前 Bot 模型或指定授权模型。首次开启先核对方式和执行范围，设置冲突或授权变化时重读。保留旧偏好和历史归因，卡片分开显示审核依据、决定与执行结果，隐藏专用模型标识。

- 工作台切回最近会话时先显示文字和阅读位置，目录刷新与前一会话的订阅不再挡住打开。配套 Bridge 可校验并复用首屏记录和连续分页。短时锁屏后优先沿用仍获授权的连接，断线期间支持继续编辑正文，恢复后手动发送。
- Bot 私聊和群聊增加前台网络恢复及有限重试。已入网设备可通过 Gateway 配置的备用入口连接同一 Bot 节点。账号的「平台诊断」增加工作台同步、Bot 选路、探活、断开原因和 Tailscale 路径测量。[使用说明](../../docs/app/usage.md#连接恢复与路径诊断) · [部署和回退](../../docs/shared/compatibility.md#弱网恢复与回退)

- CET-057 同一回合的审批合成一张卡，可定位待办、逐项查看执行结果和审核依据。在私聊中设置专属 Chrome 审批方式及独立审核模型，支持核对并撤销本次任务信任。

- CET-058 个人技能库模式新增轻量只读健康提醒：`SkillResourcesStore` 在 `library: true` 响应中保存可选 `hostsHealth`（按最新页替换，非库模式、缺失、错误态或切换登录/登记时清理），`BotManagedSkills` 顶部渲染「电脑同步健康提醒」只读卡片汇总正常/需关注电脑（含未启动控制/待接管/待核实/冲突数、中文暂停原因与统一末 6 位主机标识，引导前往电脑 DSH `/cetus-skill-sync` 或 Gateway 管理台，不提供开关与合并器）。另修复两处既有单测陈旧夹具（`bot-reply-group.test.mjs:105` 收窄至 `const gatewayPresence =`、`platform-business-store.test.mjs:513` 补齐 `truncatedBy: "source"`）。未构建 APK 或真机验收。

- 优化 CET-065（会话附件图片缩略图与按类型图标卡片，App 单端收敛）：
  - 扩展 [file-icon-kind.ts](src/ui/codex/file-icon-kind.ts) 与 [FileTypeBadge.tsx](src/ui/codex/FileTypeBadge.tsx)：在既有 9 类图标基础上新增 `doc`（Word）、`ppt`（PPT）、`audio`（音频）、`video`（视频）四类，并新增 `classifyAttachmentIcon()` 支持扩展名 → MIME → `kind` 三级回退；草稿区 [AttachmentDock.tsx](src/ui/codex/AttachmentDock.tsx) 的非图片附件同步复用 `FileTypeBadge`。
  - 新增纯展示共享组件 [MessageAttachments.tsx](src/ui/codex/MessageAttachments.tsx) 与纯 TS 缓存/限流队列 [image-thumbnail-cache.ts](src/attachments/image-thumbnail-cache.ts)：统一在 DSH 工作台 [ChatRows.tsx](src/ui/codex/ChatRows.tsx) `UserBubble` 与 Bot 私聊 [ChatBubbles.tsx](src/ui/codex/ChatBubbles.tsx) `ChatBubbleRow`（含 V2 开关与 `[Attachment: ...]` 历史文本解析）的用户正文气泡**上方**右对齐渲染附件。支持单图自适应缩略图、多图 2 列圆角网格、加载中占位与失败回退到 `FileTypeBadge` 重试卡片，非图片附件显示专属图标卡片与清晰元信息层级，仅在真正可预览时显示“点击预览”。
  - DSH 工作台实时会话通过 `ThumbnailLoadQueue`（并发上限 2，匹配 Bridge `session/attachment` 限制，驱逐时同步清理状态并支持 StrictMode 重挂载）懒加载缩略图并复用既有 `sessionAttachmentCache`；不支持缩略图的格式或超 8 MiB 图片直接回退为可点击预览的图标卡片。Bot 私聊在当次会话上传提交后将安全栅格图片字节存入有界易失内存缓存（上限 10 张 / 8 MiB 原字节，data URI 另占约 1.33× 字符串内存；按平台、账号、登录、设备密钥指纹、登记代次、Bot 授权代次与话题/空间修订隔离；关闭会话、换号、撤权、清/删话题、空间变更/退役及非 redial 断连即清理），当次会话内支持缩略图与点击预览/保存（保存校验原会话/条目归属并规范化扩展名）；缓存驱逐后诚实隐藏“点击预览”；Bot 重进历史与离线缓存、DSH 离线缓存不改后端协议与缓存策略，按实际能力降级为图标卡片。新增/更新回归测试 `apps/mobile/test/message-attachments.test.mjs`、`apps/mobile/test/bot-chat-bubbles.test.mjs`、`apps/mobile/test/ui.codex-visual-polish.test.mjs`。

- 修复 CET-066（历史任务卡片落位、实时状态同步与受控终态回执联动）：
  - 新增纯逻辑锚定辅助 [bot-task-anchors.ts](src/chat/bot-task-anchors.ts)：`BotChatScreen` 联合 `replyTurnId`（实时终帧 + 历史 `BotHistoryItem.turnId`）与当前话题 `privateOperations`（`sourceKind === "assistant"`）将任务卡稳定锚定在该轮最后一条非回执助手回复之后，仅在尚无助手回复时回退 `user:<turnId>`，避免历史重进时卡片夹在用户气泡与 Bot 回复之间或随跟进回执消息跳动。
  - `BotStore` 在 `mergeHistoryItems` 中接收服务端权威 `turnId` 与 `dispatchReceipt` 并协商可选能力 `bot/v1/dispatch-receipts`；`PrivateDispatchController` 新增 `onTaskUpdated`（在状态 emit 后且仅当版本推进或 `receiptMessageId` 新增/变化时触发），`BotStore` 以合并队列与有界重试（最多 3 次）静默增量拉取历史（`refreshRecoveryHistory` 被并发改动跳过时诚实返回 `false`，不强回底、不抢焦点、不复活旧建议）；`BotChatScreen` 为 `dispatchReceipt` 卡片补充 Space 归属守卫，`resolveTaskAnchors` 在缺少 `threadId` 时失败关闭。前台兜底轮询同步覆盖 `needs_user`，`bot/private/changed(kind:"task")` 触发静默 `inspectTask`。新增回归测试 `apps/mobile/test/cet066-task-anchors.test.mjs`。

## 0.7.16 (Android 42)

- 修复真机实测发现的派发状态核实、工作台跳转与 V2 任务卡交互偏差：
  - **自动刷新与核实**：`BotChatScreen` 在前台连接状态下对执行中的电脑任务按 3 秒间隔只读轮询 `bot/dispatch/inspect`，完成后自动切为已完成态；修复 `messageViews` 缓存缺少 `privateDispatchSnap` 依赖导致点击刷新/展开/轮询后卡片不重绘的问题。
  - **修复「打开工作台」无响应**：`PrivateDispatchController.resolveWorkbench` / `resolveFile` 增加异常捕获与 toast 提示；`BotChatScreen` 在 `dshHosts` 尚未就绪时先自动刷新一次主机权限；`AppNavigator` 将 `registered` 对象引用比较改为 `registrationId` 值比较并在异常时反馈；`PlatformBusinessStore.openHostSession` 支持等待并发连接收口并重置 `archivedFilter === "only"`。
  - **按 `Cetus-Chat-V2.html` 重构 `TaskReceipt` 与落位**：任务卡默认折叠为 V2 简洁执行卡片（图标块 + 标题/主机·工作区 + 单行模型/思考规格 + 会话模式/进度条 + 底部可展开状态行），不再默认铺开 `请求配置 / 已写回读 / 证据不足，待核实` 等调试字段；将任务卡锚定在对应回合 Bot 回复下方（不再夹在用户气泡与 Bot 回复之间）；移除 `renderMessage` 内重复渲染的 `PendingDispatchCard`；已完成验证任务自动收起为绿勾紧凑回执条与「查看文件 / 打开工作台」快捷胶囊。

## 0.7.15 (Android 41)

- 修复真机实测发现的四项派发体验问题：
  - 支持含 `/`、`@` 的 DSH 自定义/聚合模型 ID（如 Magpie `auto/gpt-6.2-sol`、`grok/grok-4.7@500k`），不再丢失宿主自接模型；
  - 关闭确认面板（`×` / 下滑 / 点遮罩）改为收起至会话流内的缩略待派发卡片（`PendingDispatchCard`），不再直接作废预览，并在会话流与顶栏「电脑任务」均保留重进入口；
  - 预览过期或目标/策略变更时展示中文提示并在卡片与面板底部提供一键「重新核对」刷新恢复；
  - 精简确认面板：将「执行模型」与「思考强度」合并为单一「模型与思考」展开项、任务摘要卡片支持点击原地展开完整派发指令，并将 `off` 强度规范展示为「关闭」。

## 0.7.14 (Android 40)

- 修复 Cetus Bot 专属会话 V2 实际体验偏差及 DSH 自然语言派发交互整改（CET-054 / CET-055 / CET-056 / CET-060）：
  - **修复流式预览丢帧**：`BotStore` 在流式输出期间放行 `bot/private/changed(kind:"preview")` 实时推送，解决 Bot 准备派发预览后手机端未自动弹出确认卡的问题。
  - **统一可编辑 V2 派发配置面板**：重构 `DispatchSheet` 与 `PrivateDispatchController`，在同一底部面板内直接修改目标电脑（跨机自动匹配同名工作区）、工作区（联动刷新会话与模型目录）、目标会话（`新建会话` / `已有会话` 分段切换与会话列表）、执行模型（展示 `default_fallback` 提示）及思考强度分段条（强度失效时提示重选并禁用确认），保留折叠式完整派发指令与底部固定摘要及「取消 / 确认派发」栏（适配 360×640 短屏与深浅色对比度）；断线重连时自动刷新待确认预览新鲜度。
  - **私聊页面对照 V2 原型整改**：移除普通用户消息下方的全宽「派发到电脑」按钮；修复图片/文件附件在用户气泡中泄漏 `[Attachment: ...]` 内部描述的问题，改为干净的附件芯片展示；恢复顶栏右上角「电脑任务」入口（含执行状态点与话题任务面板）；`PrivateSteps` 改用线性图标与可读摘要；`TaskReceipt` 区分 9 种任务状态（含已验证完成的紧凑绿勾折叠回执与失败后的恢复配置重试入口）。新增回归测试 `apps/mobile/test/v2-private-chat-remediation.test.mjs`。

## 0.7.13 (Android 39)

- 收到 Bot 预先填好的派发预览时，直接打开确认卡，可改电脑、工作区、会话和模型后再确认。

## 0.7.12 (Android 38)

- 修复 CET-061 本机缓存长消息截断与提示混用：`PlatformRecentSessions` 将总容量从 `96KB` 扩至 `512KB`、每段历史从 `40` 条 / `24KB` 扩至 `60` 条 / `128KB`、单条上限从 `8,192` 字符 / `12KB` 扩至 `32,768` 字符 / `48KB`（最多 `8` 段历史），新增 `truncatedBy` 区分 `"cache"` 与 `"source"`（兼容仅含 `truncated: true` 的旧记录）；缓存阅读页分别提示缓存容量裁剪与源消息截断，并指引连接后查看全文。
- 修复 CET-062 新建会话页草稿技能目录被拦截：移除 `NewSessionScreen` 与 `platform-business` 对共享模式草稿 `skill/list` 的前端拦截，支持传入可选 `preset` 并在切换预设或工作区后重置/重拉技能候选；命令目录因宿主强依赖会话实例，保持「创建会话后可读取命令目录（宿主命令依赖会话实例）」与快捷创建入口。
- 修复 CET-063 失败回合重进丢失展示：在 `BotChatMessage` 与 `mergeHistoryItems` 中保留可选 `turnError`（含 `bot/turn/terminal` `status === "failed"` 原地标注及重连拉取节点 `failed_turn_messages` 历史），并在 `BotChatScreen` 用户气泡下方显示具体失败原因。
- 修复 CET-064 会话页与列表在线状态矛盾：`BotChatScreen` 结合 Gateway `presence` 在「直连 WSS 已连但网关未上报」时标注「直连在线 · 网关未上报」；`WorkbenchBotsSection` 与 `BotHomeSection` 对当前直连已连接的 Bot 不再误归为离线缓存占位。

- 「设置 → Bot 私聊」新增三项本机开关。新版私聊、回复快捷操作和派发前配置默认开启，偏好自动保存并在完全重启后生效。安装包可用对应构建变量 `0` 禁用功能，节点和账号授权仍独立校验。

- CET-055 新增派发前配置，依赖 `PRIVATE_CHAT_V2` 与 `REPLY_ACTIONS`。独立 `DISPATCH_REQUESTS_KEY` 写前持久化、`PrivateDispatchController` 快照引用缓存（修复三开聊天屏更新循环）、`reset()` 账号/话题隔离、`loadMoreOptions()` 游标分页、级联清理/过时响应隔离/单飞确认/锚点恢复，以及 `DispatchSheet` 核对面板（固定提示文案、思考强度失效禁确认、完整指令折叠保留、`加载更多`）与聊天流原位挂载 `TaskReceipt` 回执卡（区分成功/失败/取消/中断/待核实、交付文件与工作台权限解析）；接通菜单直输、消息派发按钮（排除附件/引用/空间绑定）、待办卡片与快捷操作 `kind: "dispatch"`，重连按原账号话题执行 `reconcilePending()`。第三轮补齐 `#scopeGen` + 连接/登录/话题全异步作用域校验（防 A→B→A 与同话题重连迟到回包污染）、`inspect` 失败保留恢复日志且容量淘汰绝不静默丢弃未核清 `confirm` 记录、`onOpenDshFile` 经既有 `business.readFile({ seq, index }, "preview")` 在原位 `DeliverablePreviewModal` 读取交付文件（与工作台跳转分离），以及 `DispatchSheet` 目标改选、`bot/dispatch/models` 跨页加载和 `TaskReceipt` 调用证据翻页与游标失效提示。第四轮修复 `loadMoreOptions()` 后选首页目标误用末页修订号的问题（改为逐项提交 `option.revision` 并在去重时保留原修订），并在 `reviseModel()` 于目标与 `catalogRevision` 未变时合并保留已加载模型页与最远 `nextCursor`（消除选中第二页模型后列表丢失导致无法调整思考强度）；另补齐 UI 测试的 React `act` 环境与 JSX 子节点处理以消除控制台告警。未构建 APK 或完成真机/TalkBack/Release 性能验收。

- 重开私聊后，节点确认原快捷操作未派发时提示未执行并恢复新建议。迟到的撤下通知只影响原展示版本。

- 快捷操作明确未受理时可继续查看新回复的建议。成功清空话题后，只清除该主体在原题的旧动作待查记录，迟到回包不能恢复已清内容。

- 新版 Bot 私聊支持[回复快捷操作](../../docs/app/usage.md#回复下的快捷操作)。查询 GitLab 议题、查看简报或制定计划时保留草稿、引用和附件。保存到原议题须另行人工确认。旧节点继续使用原聊天与换题建议。

- 修复现场审批通过且工具已开始执行后，步骤和汇总仍提示等待确认的问题。迟到的等待帧不会覆盖已核实的运行状态。

- 修复新版私聊的跨端现场确认、步骤重连和独立审批通知。浏览器预览缺少可核对的目标或变更时禁止同意。通知先撤销后到达不再提醒，系统回收进程后的点击须重新核权。

- CET-054、CET-056 增加[新版 Bot 私聊](../../docs/app/usage.md#新版私聊)。支持连续阅读、按话题编辑、原回合停止、步骤回看和逐项人工确认。出站前持久化查证坐标，断线后只读查证。独立待办需配套节点和通知协商，未经验机。

- 多端消息通知与实时送达（CET-19 / CET-20）：
  - 统一前台横幅、隐私显示两档（锁屏硬性零泄露 `VISIBILITY_PRIVATE` + 固定脱敏 `PublicVersion`）、全局免打扰与静默时段、对象静音（含协作群 `@我` 穿透）、本地未读红/灰点及 6 类目标直达导航（含已结算待办回原会话并 Toast、离线进缓存）。
  - 接入 `app-events/v1` 统一轻量事件流（首帧 `event/auth`、断网恢复按 `afterSeq` 补拉、普通消息静默累加未读、多条未过期紧急待办合并弹 1 条聚合提醒；旧 Gateway 无此能力时温和降级）与群聊推送（`bge_/bgd_/bgs_`）跨通道 605 秒去重。
  - 解耦 `CetusBackgroundService` 支持纯 Bot / 无 GMS 免 Tailscale 轻量后台保活（`mode = "events"` / `"both"`，仅凭已验证 `loginKey` 运行，登出/切号/登记失效立即停服清通知）及事件流后台本机脱敏通知（`showEventNotification`）；「设置 → 通知与后台」新增「统一后台实时送达」独立开关与 Webhook 离线兜底指引。
  - 「Webhook 离线提醒」新增 Bot 独立筛选（`includeBots` / `botKinds`）与群聊提醒（`includeGroups` / `groupKinds`），编辑旧记录未触碰新字段时保持旧 Gateway 兼容，遇旧 Gateway 返回 400 显式提示升级或关闭对应开关。签名 Release APK 与有 GMS / 无 GMS 五场景真机验收待执行。

- 修复 Agent Team 切换报错无法定位与回读状态不一致问题（CET-14）：`PlatformBusinessRpcError` 保留服务端错误 `details`，`failureLabel` / `teamFailureLabel` 区分独占/所有者/权限限制、未协商（提示重连）、服务不可用、宿主拒绝与「状态已变更但持久化失败」，并附当前宿主回读状态与安全上游错误码；保存 `host/info` 的 `host.dshVersion`；失败后回读成功时清除旧读取错误，并提示回读值与请求值不一致的情况；读取重试补充 loading 状态。
- 新增新建会话草稿的 Agent Team 首发前预设（CET-15）：独占实例且同时协商 `session/team/get`、`session/team/update` 时，可在工作区下方选择「跟随电脑默认 / 开启 / 关闭」（三态持久化并随切换工作区保留）；首条消息发出前按「创建会话 → 应用并回读 Team → 发送首条消息」执行，不支持或宿主拒绝/回读不一致时严格阻断并保留已创建会话与草稿，不重复发送首条消息。真实 DSH 宿主与 Android 真机联调待验收。

- 修复群聊 `@` 点名同名 Bot 时按显示名匹配导致错选收件人的问题（CET-12）：点选候选与长按头像均绑定稳定 `botId`，候选同名时补充尾号区分；成员换序、改名或编辑周边草稿后仍准确发给选定对象；已选成员被删除/不可用或手动输入同名 `@` 歧义时阻止发送并提示重新选择，不再静默替换为其他同名成员。
- 修复个人群删除最后一只同节点 Bot 后群聊摘要从当前列表消失并误报无法访问的问题（CET-13）：保留内存群摘要并置为离线可读，明确提示新建 Bot 不会自动加入原群；新 Bot（无论是否同名）上线后重连原节点即可读取保留的群历史且需显式加入后才有权限。群设置与连接锚点兜底文案不再裸露内部 Bot ID。

- Timeline 摘要继续按只读 projection 展示。缺少 Timeline capability、可信 task/attempt 登记或授权复核时保持 unknown/revoked，不将本机合成或旧在线样本显示为完整完成。

- 在显式协商 `bot/v1/coord-plan` 的节点上增加 P6 独立事项计划卡，支持依赖、资源冲突、有限并发、暂停未发项、逐项取消和部分结果汇总。旧节点、未授权、目标离线或结果未知时保留 P5 只读跟进，后台读取不切换聊天草稿、附件或订阅。

- 个人 Bot 支持从原跟进卡打开长期任务话题，在任务中心和其他私聊话题查进度、待确认项和昨日完成数。后台合并不切换聊天。可置顶、查看归档和显式继续跟进，旧节点保留原入口。

- 工作台、子代理与个人 Bot 聊天支持长按段落复制、引用和选词，回答末尾可复制已加载的公开回答。多条引用独立显示，支持预览与移除。阅读历史时暂停自动跟随，右侧记录转轮贴边悬浮，双指调整聊天字号。
- 长代码和长表格支持内部滚动，Markdown 表格和支持的 Mermaid 图表可全屏缩放、适应宽度及复制源码。绘图在本机离线完成。

- 时间线内切换任务与报告时保留展开状态、聚焦列、缩放和阅读位置。缩放或收到新报告时尽量保持正在阅读的时段。

- 工作台按协商能力展示时间线进度、任务树和分层报告图，支持讨论、优先级及暂停与继续请求。会话详情增加 Agent Team 开关。会话活动改为独立页面，可接续子代理支持直接发信。缺少新能力时沿用计划、待办与原有活动权限。真实宿主与 Android 联调待验收。

- 修复普通派发丢回执后，原请求已核实运行，收起的跟进入口和读屏仍提示投递异常的问题。展开后仍可查看原始事件。

- 清空当前话题后立即移除待办、预览和跟进记录，忽略旧响应。审批后按事项显示核实结果，目标失效时不再误报本人拒绝。

- 支持在原话题继续聊天、返回确认普通派发、查看进度与异常。任务通知可分别设置，点击后重新核实账号、设备和话题。

- Bot 私聊可在支持的节点上选择新建或接续目标，改选后重新核对确认卡。历史回执只显示关联会话。个人队列仅可编辑或撤出未发送项，受管授权和本人发送分开显示。
- 私聊里本人明确要求查询飞书等应用时，按当前管理权限和只读连接状态显示设置入口。打开设置不会执行原请求。群聊、定时回复、旧历史和引用内容不显示个人连接引导。已连接但当前 Bot 未启用的应用，可在该 Bot 设置中单独启用，Google 按服务处理。
- DSH 派发、接续、任务中心、审批操作和会话回执按当前 Bot 开关与授权主机收窄。已知空间另核对空间绑定，单账号群按实际发言 Bot 核对，保留独立工作台和连接管理。

- 手机默认网络断开或应用联网受限时暂停工作台自动拨号，网络恢复时唤醒普通网络重试，继续遵守限流、授权拒绝和电脑的重试间隔。
- 电脑返回 503 时，工作台按电脑建议的间隔恢复连接，前后台共用等待时间。授权刷新与普通网络故障分别提示，账号诊断显示重试与恢复用时。仅复用尚未发送且仍有效的接入材料。离线输入在重连时保留到手动暂存或清空，不会自动发送。
- 修复 Bot 私聊流式回复中缩进代码块丢行的问题，显示、复制和主动分享保留完整代码。修复已关闭的审批卡在重放后重新出现、断线重连时误订阅上一回合的问题。

- 账号记忆与 Skills 改用独立节点摘要，接续会话按工作区和电脑展示，可展开核对完整标识。模型选择面板区分未收到可选列表和电脑端不支持切换。

- 工作台会话区改用悬浮菜单，排序和归档筛选显示当前选择，拖动会话排序时暂停下拉刷新。Bot 聊天新增快捷菜单，全屏设置按个性化、能力与资源、通用分组，记忆管理可从聊天直接进入。

- macOS/Linux 构建脚本复制 APK 前检查 Hermes 包中的平台地址和平台 ID。已验证能拦截构建号 35。

- 增加 Bot 私聊回复计划和 Markdown 顶层原文区间，支持按原文复制分段并复用解析节点。美元金额后保留独立代码和表格，公式在原容器内按字面显示，标题与下文连续排版。开发态默认在历史及流式助手消息中混排短泡与宽块，支持整组及分段复制。表格按实际字体分列，长表和代码分批展开，长报告按章节加载。上翻暂停跟随，回底与审批分开定位。正式构建默认沿用原气泡，存储格式不变。

- 私聊代码复制等待实际写入，缺少复制能力时仅提供用户主动分享，拒绝后不自动分享。移除原始推理查看入口，保留思考强度。重复或过期终帧不能覆盖回复。切换话题、取消或失权后丢弃迟到的文件预览和操作结果。设备验收待完成。

## 0.7.10 · 2026-12-18 · versionCode 36

- 恢复平台地址和平台 ID，修复 0.7.9 启动失败。与 34、35 使用相同签名证书。Gateway 已发布，公网完整下载 SHA-256 为 `747164eca0dc1f47bd7ebfbafdda7031a8849b79a34477c50b709c1318239193`。真机覆盖安装待验收。

## 0.7.9 · 2026-12-18 · versionCode 35

- 构建时遗漏平台配置，已由 36 替代。请直接覆盖安装修复版。适配 Android SDK 的安全存储目录同步检查，保留目录描述符校验和 fsync。

- 停止前重新核对当前回合与连接。保留仅含附件的待发项，避免并发编辑覆盖他端修改。

- 在支持个人会话的本人 Bot 主话题里，可从派发回执选定工作区和会话，持续输入文字、管理节点待发队列，并在同步后停止当前会话。本人工作台接续对话、审批与附件，交付物按当前版本打开。需主机授权和 Bot 派发开关，独立于受管任务。未做设备联验。

- Android 派发锁与摘要在进程间文件锁内比较并原子提交，另存摘要见证。缺失原生事务、旧写冲突或损坏时停止派发。补充目标、授权、重连和复核提示。

- 支持按原命令核对历史冲突，保留原文保护和本人复核记录。

- 长任务详情可按协商结果核对原绑定与首条消息。证据缺失或身份冲突时保留防重复发送保护。

- 任务中心在协商后区分创建前拒绝与结果未知。丢失回执时按请求身份分别核对原绑定或原消息，同一会话续发可共用绑定版本，按当前命令和请求查证。证据冲突时冻结原文。已做隔离回环验证，生产入口关闭。

- [任务中心](../../docs/app/usage.md#bot-任务中心)增加本人原文选择、目标发现、授权后单独发送和拒绝后重新核对。跟进走节点暂存，重连不补发。真机待验。

- 空间策略保存后的自动重连改为每次拨号前先等待进行中的回合和其他拨号结束，并直接向当前连接核对策略。策略已生效（已手动重连、节点已在当前连接列出新修订或移除停用空间）时不再拨号，因此不会无故中断知识查询、同步、话题切换等进行中的操作；核对返回时若已开始新回合、发生其他重连或连接已替换，则等待后在最新连接上重新核对，拨号与最后一次核对在同一步内发起；无法解析的空间列表不再被当作“停用已生效”，结果为待核实而不拨号。登出、换号、登记变更、关闭 Bot 或新的保存仍立即取消。[使用说明](../../docs/app/usage.md#空间记忆与知识库)

- 协商 `bot/v1/task-refusal` 后，任务中心和节点暂存区分“未执行”与“待核实”。明确拒绝显示资源占用或资源核验未通过，结果不明时只核对原命令。上下文已变化的剩余暂存项只可撤回。

- 个人 Bot 新增空间、记忆与知识库管理（节点协商 `bot/v1/spaces` 后显示）：空话题绑定空间与单条消息临时空间，全局偏好、空间记忆和未分类旧记忆的预览、归类、撤回与删除，按空间管理 Notion 专属连接与根页、Obsidian 只读同步与查询，跨空间转移确认卡，以及经 Gateway 配置空间资源策略。撤权或被拒时清除该话题消息、离线缓存与空间缓存。[使用说明](../../docs/app/usage.md#空间记忆与知识库)

- 个人 Bot 私聊新增任务中心（协商 `bot/v1/tasks-view` 后显示）：按电脑和状态筛选任务列表，详情展示命令阶段、待核实原因、原文依据、事件分页和交付文件。命令阶段、任务状态与连接状态分别显示，结果未知标为待核实，只能由本人显式核对原命令（需要节点开启受管执行）。查看和重连只发只读请求，不发送、不重试。[任务协议](../../docs/shared/protocol.md#任务视图待办关联与交付物快照p4)

- 待办唯一结算：工作台推送与 Bot 任务提示按 `interactionKey` 关联，同一审批或提问只通知一次，可从任务详情跳到原会话的对应卡片。提交后以电脑端 `interaction/closed` 为准，`submitted` 或卡片消失不再提示已完成；拒绝并说明只在确认结算后附发说明。

- 离线与断线恢复：任务列表、详情与本机草稿保存在独立的加密记录中，离线时只读显示并注明最后同步时间。“Bot 节点离线”与“目标电脑离线 · Bot 节点在线”分开提示，目标电脑离线时禁用核对与工作台跳转。离线可为未结任务保存普通补充草稿（仅存本机，未送达节点），重连后需本人显式核验原任务状态。撤权、关闭 DSH 调度、主机移除、换号和登出立即清除。[安全说明](../../docs/shared/security.md#任务中心离线快照与交付物p4)

- 任务详情新增「节点暂存」（协商 `bot/v1/task-queue` 后显示）：选择本人已发送的普通消息暂存到 Bot 节点，可编辑、撤回、复核，确认后提交一次。分别显示节点暂存原因、已领取、宿主已受理、运行中、结果待核实、未送达停止、已过期和已撤回。暂存操作重试沿用原操作编号，查看、刷新和重连不写入。旧节点显示不支持说明。

- 任务详情新增「交付文件」（协商 `bot/v1/task-files` 后显示）：查看节点保存的交付物快照，支持预览、保存到手机、收藏和删除（需确认），可从原会话声明的文件中选择生成快照。只有完整校验的快照可读，原机离线时仍可阅读；保存到手机前提示副本无法远程收回。旧节点只显示“前往原工作台”。

- 个人私聊协商 `bot/v1/tasks` 并收到显式支持标记后，发送保留首尾空白和换行。增加受限请求接口，尚无任务界面。

- 平台技能列表随共享协议接受最长 1024 个字符的技能描述，以及顶层 `README.md` 与 `agents/`、`assets/` 目录的清单。

- 个人技能库模式：受管技能页协商 `bot/v1/managed-skills-dispatch`，「Bot 发起、电脑执行」的技能只显示可用状态和缺少的条件（连接器、DSH 电脑分配、各电脑安装情况），没有开关。平台技能请求附带 `x-cetus-skill-library` 头，Gateway 在列表正文返回 `library: true` 时改为「个人技能库」视图：只列个人技能，隐藏上游、跟踪、版本切换和逐台卸载或恢复，保留冲突提示与安装状态。旧 Gateway 与旧节点下界面不变。[受管技能](../../docs/app/usage.md#受管技能)

- 平台技能的列表与写入结果校验改为复用共享协议，重复的技能、授权主体、目标、版本和候选会被拒绝。原生平台传输的 JS 适配支持按允许表接收 `x-cetus-resources` 响应头，当前 APK 不返回响应头，行为不变。[App 开发](../../docs/app/development.md)

- 个人 Bot 的「我的 Skills」与「连接应用」共用[受管技能开关](../../docs/app/usage.md#受管技能)，显示版本、依赖、连接条件和不可用原因。修订冲突或保存结果未知时重新读取，旧节点沿用原有 Skills 管理。

- 受管技能下新增「平台技能」，显示 Gateway 技能中心的版本、上游更新、冲突候选、停用状态和本账号各目标的安装状态。按权限提供本机卸载、恢复、版本选择和上游忽略或采用，均先预览确认再提交。结果未知时可核对原操作，不自动重发。旧 Gateway 不显示此栏。[受管技能](../../docs/app/usage.md#受管技能)

- Mac 电脑直连支持在「专属 Chrome」和「桌面」间切换。可查看标签页、下载记录和登录引导，接管后可打开网页、管理标签、设置自动下载和空闲关闭时间，或重启、清除浏览器数据。旧节点沿用桌面观看与接管。

- 工作台优先展示待处理事项，支持展开、最近更新排序和同步重试。聊天新增消息入场、审批定位、待办进度、回合摘要和记录转轮标记。优化输入框、文件预览、面板拖动、Bot 形象与首页切换，新增独立触觉开关、Android 11 起的键盘跟随及 Android 14 起的页内预测返回。[交互说明](../../docs/app/ui-style.md) · [验收范围](../../docs/shared/feature-matrix.md)

- 修复个人 Bot 和群聊的空白气泡及长 Markdown 气泡的布局异常。只有工具记录的空白消息不再占用聊天行，仅含来源、记忆或交付物的消息直接显示附属卡片。流式回复和历史回复都按可用列宽测量 Markdown。[App 开发](../../docs/app/development.md#平台登录手机接入与托管连接)

## 0.7.8 · 2026-12-10 · versionCode 34

- 构建与分发：以 `004b9a3` 及本版版本元数据在 macOS 外置盘工具链完成签名 Release APK；`pnpm typecheck:app`、`pnpm test:app` 通过（1275 pass / 1 skipped / 0 fail）。`aapt2` 核对包名 `dev.dshmobile.app`、`versionName='0.7.8'`、`versionCode='34'`，V2 签名证书 SHA-256 `8b57bfdadcca3036b7d380b4f8acc4e01e0d50f65af0c2aba072eca80d68ac26`，产物 `cetus-0.7.8-vc34-release.apk`（SHA-256 `5ef9bd92c9e019a2276d701973de7e5fd534fa4fd31d3e8d6fe58eaad4a71e76`，`112274666` 字节）。Gateway 发布 `release_3270d9f3-a695-4932-a81f-11c91ede3f99`（操作 `op_3ugZHMHHOuRnwlQsi45U1w`，已核对·已生效）；匿名清单 `GET /v1/updates/apk/manifest` 返回 `0.7.8 / 34`，`HEAD` 200、`Range 206` 与完整下载 SHA-256 一致。真机覆盖安装待验收。

- 修复工作台会话运行中追加消息后发送队列不更新的问题：发出的消息不再从页面消失，「立即发送」后对应行转为「当前步骤结束后发送」并隐藏该按钮，消息被当前回合或下一回合接收后从队列移除。App 现在把 follow 流中的 `agent/inbox/spliced` 事件实时折叠进队列；宿主报告该项已发送、已移出或已不可介入时也会重读队列，不再留下无法删除的旧行。[运行中发送与队列更新](../../docs/shared/protocol.md#513-运行中发送与队列更新)

- 「创建 Bot」和「名称与头像」的角色选项改为居中多行网格，每行最多五个，窄屏自动减列。[Bot 使用](../../docs/app/usage.md#bots-与独立-bot-会话)

- Bot 形象新增奶龙、Gemini 猫耳少女、Grok 蝠翼少女与呆猫，各有眨眼、思考、开心图层及六件适配配件。创建或更换 Bot 形象时可选择，账号头像和工作台会话助手标识也共用这些预设。[Bot 使用](../../docs/app/usage.md#bots-与独立-bot-会话) · [升级兼容](../../docs/shared/compatibility.md#宿主能力与可选扩展)

- 群聊已保存消息但 Bot 回复失败时，显示「消息已保存，但 Bot 未能完成回复。」模型权限错误会提示检查 Bot 的模型设置。[Bot 群聊](../../docs/app/usage.md#bot-群聊)

- 新增豆包少女、故障机器人和花生企鹅三款 Q 版 Bot 形象。三款均采用头部构图，支持眨眼、思考、微笑及现有六件配件。创建或更换 Bot 形象时可选择，账号头像和工作台会话助手标识也共用这组预设。使用新预设同步个人 Bot 需要配套的 Gateway、Bot Runtime 与 App。[升级兼容](../../docs/shared/compatibility.md#宿主能力与可选扩展)
- 账号支持自定义头像：在「账号管理 → 头像」从相册选图、选预设 Bot 形象之一，或恢复名字首字，保存到平台账号。群聊里自己的消息右侧显示头像，其他成员显示他们的头像，真人头像右上角带小王冠；其他成员的气泡改为浅蓝色，和 Bot 的浅灰气泡区分。个人群里，配套的 Bot Runtime 用账号显示名称代替「群主」称呼你。头像需要 Gateway schema 20，旧 Gateway 下显示名字首字。[账号与平台](../../docs/app/usage.md#侧栏账号与电脑管理)
- 群聊 `@` 改为在正文中输入：输入 `@` 弹出 Bot 列表，可按名字筛选，选中后插入 `@名字`，也可以不选继续输入；长按群里 Bot 的头像同样插入 `@名字`。去掉单独的 `@` 按钮和已选 Bot 胶囊，发送时以正文里的 `@名字` 为准，并在气泡中用蓝色标出。[Bot 群聊](../../docs/app/usage.md#bot-群聊)
- Bot 会话改为即时通讯式聊天气泡：Bot 回复在左侧并带头像，浅灰气泡；自己的消息在右侧，深色气泡。同侧连续消息只显示一次头像，时间放在最后一条下方，复制改为长按气泡。工具进度与电脑画面显示在流式气泡上方，来源、记忆、话题建议和交付物与气泡左对齐。Bot 群聊同样改为气泡：Bot 和其他成员在左侧并显示名字，自己在右侧，按发言者合并头像和时间，长按复制。工作台会话和本机助手保持原样式。[Bot 会话](../../docs/app/usage.md#bots-与独立-bot-会话)
- 助手回复恢复细边框卡片。0.7.7 去掉边框后，长篇 Markdown 回复与页面背景连成一片，难以区分回复和用户消息；用户气泡仍不加边框，连续回复的署名与操作行合并规则不变。Bot 流式回复同步恢复边框。[界面规范](../../docs/app/ui-style.md#界面结构)

## 0.7.7 · 2026-12-09 · versionCode 33

- 对话消息改为助手回复无边框、用户气泡去边框；同一轮连续回复只显示一次署名，复制、引用、分叉和时间只在最后一条下方，较早回复长按显示。Bot 流式回复同步去掉边框。全屏页顶栏抽出公共组件，统一返回按钮、标题字号与分隔线；文件预览、全屏差异、Bot 电脑画面和开发预览的顶栏改为与状态栏同色。首页连接状态改用与会话页相同的流动细线和呼吸文字，正在连接的电脑胶囊状态点闪烁。[界面规范](../../docs/app/ui-style.md#主题与状态)
- 工作台会话、Bot 会话和本机助手的顶栏改为与系统状态栏、对话画布同色，只保留底部细分隔线。连接中打开有本机缓存的会话时，不再显示单独的「正在连接」提示行和离线输入框，直接按实时会话页布局显示缓存消息，以头像连接环、「正在连接…」呼吸文字和顶栏下沿流动细线表示连接进度；确认离线后才可写离线待发。会话列表改为无边框留白行，时间移到标题右侧，工作区选择器改为胶囊下拉，「新建」改为胶囊按钮；修正工作台 Bots、「我的 Bot」和「群聊」分组展开后箭头朝左的问题，统一为收起朝右、展开朝下。[会话窗口](../../docs/app/ui-style.md#界面结构)
- 单 Bot 会话去掉顶部话题栏，改为输入框底栏模型旁的话题胶囊（只有主话题时只显示图标，窄屏与模型胶囊一样收起为图标）。点胶囊打开话题面板，面板顶部一键「新话题」（节点按首条消息自动命名）、「命名后新建…」和「清空当前上下文」。节点协商 `bot/v1/thread-suggest` 后，最新回复下可能出现「另开话题「标题」继续」：点按新建并切换到该话题，把原问题填入空输入框（不自动发送），也可点 × 关闭，用过或关闭的建议按账号记在本机，重启后不再出现；离线只读、撤权和生成中不显示。[Bot 会话](../../docs/app/usage.md#bots-与独立-bot-会话)
- Bots 首页改为置顶区在最上，其下依次为「群聊」和 Bot 列表。个人群和协作群可长按置顶，与 Bot 按同一置顶顺序显示在置顶区；「群聊」改用与「我的 Bot」相同的可折叠标题，去掉「输入邀请码」「新建群聊」按钮。右上角「+」成为统一入口，创建页顶部可在「个人 Bot」和「群聊」间切换，「群聊」页提供新建个人群、新建协作群和输入邀请码加入。[Bots 首页布局与置顶](../../docs/app/usage.md#bots-首页布局与置顶)
- 修复 Bot 设置菜单在读取设置前误显「默认自然」的问题。副标题改为读取后显示实际预设，读取中显示「读取中…」。人格预设改为紧凑单选列表；「自动记忆」和「继承我的账号记忆（L1）」移到新的「记忆设置」子页，两页只提交各自字段，不再回写 Skills 开关。预设仍为默认时，个人 Bot 空白会话提供一键选择回复风格。[个人 Bot 设置](../../docs/app/usage.md#个人-bot-创建与设置)
- 首页侧栏新增「我的记忆与 Skills」。按 Bot 节点管理账号记忆（L1）和 Skills 库，借用该节点上一只就绪个人 Bot 的连接，换号、登记变化、断线或授权撤销时退役连接。[个人 Bot 设置](../../docs/app/usage.md#个人-bot-创建与设置)
- 群聊显示工具进度和参考来源。个人群新增记忆胶囊（仅可撤销账号记忆和当前连接所用 Bot 的记忆）以及附件发送，附件经当前群连接所用的 Bot 上传。[Bot 群聊](../../docs/app/usage.md#bot-群聊)
- 多人协作群群主可清空聊天记录（保留群共享记忆），创建时可选择回复方式与发言上限，群连接上线后保存。[多人协作群](../../docs/app/usage.md#多人协作群)
- GitLab、CTeam、Obsidian 和 DSH 工具在工具进度中显示中文文案。定时例程列表标出所属话题，并说明后台运行只读。GitLab 连接器改用官方 Tanuki 图标，CTeam 使用临时图标，连接详情的单 Bot 开关改用统一样式。

- Bots 首页支持多人协作群创建和邀请码加入。群聊显示其他真人成员和 Bot 的身份，设置页按角色提供邀请、成员、Bot 及共享记忆管理。退权后立即撤下多人群的会话数据。[App 使用](../../docs/app/usage.md#多人协作群)

- 打开 Bot 模型选择器时，从支持的新节点读取最新的模型能力和思考档位。旧节点继续使用握手选项。[Bot 模型选项协议](../../docs/shared/protocol.md#bot-模型选项协议)
- Bots 首页增加单账号 Bot 群聊入口。支持创建与管理同节点成员、用 `@` 指定发言顺序、选择路由和发言上限、查看流式回复及处理群确认。重新连接时读取群历史与运行快照，可在群设置中管理群记忆、清空聊天或删除群。仅在节点握手确认 `bot/v1/groups` 能力时开放群聊。[App 使用](../../docs/app/usage.md#bot-群聊)

- 「连接应用」与 Bot 设置新增「DSH 开发主机」：列出账号作为固定所有者的 DSH 电脑，经设备证明接口逐台开启或撤销「允许 Bot 调度」（按修订 CAS），并提供单 Bot 开关和在线状态。只有能力位 `bot/v1/dsh-dispatch`、上下文 `dshDispatch` 与设备证明目录均满足时才显示入口，无权账号看不到。确认卡片展示派发或停止的目标电脑、工作区、会话与指令预览，不提供回合级授权。派发回执显示「在工作台打开会话」卡片，直达对应 `hostId + sessionId` 的工作台会话。[App 使用](../../docs/app/usage.md#dsh-开发主机)
- 「连接应用」新增 GitLab 多实例、CTeam 工作项只读连接与 Obsidian Git Vault。详情支持验证、重新授权、单 Bot 开关和账号级断开。Obsidian 还可手动同步并选择写入前确认或自动写笔记。CTeam 只在已获权且节点明确支持时显示。[App 使用](../../docs/app/usage.md#连接应用)
- 定时任务可使用已授权且对当前 Bot 启用的 Google、QQ 邮箱、GitLab、CTeam 和 Obsidian 只读工具，与交互聊天共享账号配额。[定时任务](../../docs/bot/architecture.md#133-无人值守定时任务)
- 通用 Personal Agent 底座接入（Phase 1：`bot/v1/memory`、`bot/v1/threads`、`bot/v1/agent-profile`、`bot/v1/skills`）：
  - `BotStore` 与 `BotCache` 适配单 Bot 多话题、每话题消息/流隔离、14 项新 RPC、12 项中文错误提示与 `memoryEvents` 投影及一键撤销（`BotCache` 维持 96 KiB Keystore 加密总预算与 11 元组退权边界，超预算时优先淘汰可选话题元数据并保护主会话历史）。
  - `BotChatScreen` 新增顶部轻量话题栏（切换话题 / 新建话题 / 清空当前上下文，`BotThreadsSheet`）以及回复下方「已更新记忆 · 查看 / 撤销」轻提示胶囊（`BotMemoryCapsule`）。
  - `PersonalBotSettings` 新增 6 套人格预设、8,000 字使用说明（旧节点自动降级为 4,000 字）、自动记忆与 L1 账号记忆继承开关，并新增「我的记忆（L1）/ 本 Bot 记忆（L2）」透明管理页（`BotMemoryScreen`，支持搜索、分类筛选、新建/编辑、置顶/锁定、单删与保留锁定条目的一键清空）及「我的 Skills」管理页（`BotSkillsScreen`，支持只读预览、新建/粘贴 Markdown 导入、编辑删除与单 Bot 开关）。[Bot 架构 §12](../../docs/bot/architecture.md#12-通用-personal-agent-底座phase-1记忆多话题人格编排与只读-skills)
- 精简 Bots 首页与工作台快捷区的长按菜单，移除「使用说明」「刷新状态」和「更多设置」。首页可直接打开个人 Bot 的「名称与头像」和删除确认面板。[Bot 使用](../../docs/app/usage.md#个人-bot-创建与设置)
- 修复 Android 新建 Bot 分组时因缺少 Web Crypto 而静默失败的问题。确认后立即展开新分组并将选中的 Bot 移入，已有分组和置顶偏好会在修改前读回。[Bot 分组](../../docs/app/usage.md#bot-分组)
- 优化 Bot 对话体验、分层命令授权与多 Bot Mac 电脑管控（M4.1）：
  - Bot 对话工具步骤列表新增可折叠组件 `BotToolCallGroup`（对齐 DSH `ToolCallGroup` 样式）：单步精简展示、`>= 2` 步默认折叠为单行汇总条（含总步数、完成计数与当前执行简述），开启新回合自动重置折叠；保留各步骤脱敏短摘要防止完成后消失。
  - 审批卡片 `BotConfirmationCard`（含全屏 `BotComputerModal` 屏内卡片）适配 `allowTurnGrant`：对允许本回合授权的 Mac 常规变更命令提供「仅本次允许 / 本回合免再问 / 拒绝」操作，高危命令与非电脑审批保持原有双按钮不变。
  - Bots 列表副标题改为展示最新一条 `user | assistant` 消息的纯文本首行摘要（纯客户端提取并剔除 Markdown 语法，发送/回合结束立即刷新，无聊天历史时展示简介或「暂无对话」），移除旧引导提示文案；右侧时间改用最新消息时间。
  - Bot 设置新增仅对获授 `bot/v1/computer` 的管理员可见的「Mac 电脑控制」设置页，支持单 Bot 级开关「允许此 Bot 控制我的 Mac」（关闭后隐藏顶栏入口与内嵌预览卡片）及 3 档命令授权模式（「智能授权（推荐）」「本 Bot 自动执行」「每次都确认」）。
  - 适配跨 Bot Mac 副屏 GUI 互斥锁与 `computer/busy-by-other-bot` 错误提示，在顶栏胶囊、提示条与全屏屏幕内优雅提示另一只正在占用 Mac 副屏的 Bot 名称。[Mac 电脑控制设计](../../docs/bot/mac-computer.md)

## 0.7.6 · 2026-12-07 · versionCode 32

- 新增 **Admin 专属 Mac mini 电脑控制与实时屏幕（`bot/v1/computer`）**：
  - 原生新增 `BotComputerLocalProxy.kt`（仅绑 `127.0.0.1:<ephemeralPort>`、单次 256-bit Nonce 换 `HttpOnly` Cookie、`PlatformGenerationGate` 代次围栏与 Tailnet SOCKS5 + SPKI 钉死透传，票据不暴露给 WebView JS）；`BotChatScreen` 顶栏仅对获授 `computer` 权限的管理员账号展示「电脑屏幕」状态胶囊与对话内缩略预览卡片，按需拉起内嵌 Tailscale 且普通账号完全不可见。
  - 全屏横屏 `BotComputerModal` 支持只读观看、双指缩放平移、「接管电脑 / 交还 Bot」（挂起 Bot 防抢鼠、交还自动补拍续跑）、触控板与直点双模式、常用快捷键条、整句中文输入及红色「急停」一键中止回合与释键；锁屏/缺权/退权（`4008`）状态提示清晰并自动清理本地代理。[Mac 电脑控制设计](../../docs/bot/mac-computer.md) · [App 使用](../../docs/app/usage.md#mac-mini-电脑控制与实时屏幕仅-admin)
- 构建与分发：基于 macOS 外置盘工具链生成签名 Release APK `cetus-0.7.6-vc32-release.apk`（`versionName='0.7.6'`、`versionCode='32'`、`111,131,797` 字节、SHA-256 `c7fae54eeb2fbdd8d2bd2eadab24f898524503e6fdae14410cec87a9053de5c5`、V2 签名证书 SHA-256 `8b57bfdadcca3036b7d380b4f8acc4e01e0d50f65af0c2aba072eca80d68ac26`），核实 `cetus_network_security_config.xml` 全局禁明文仅放行 `127.0.0.1`；已发布至 Gateway（`release_4a504729-372a-41b8-9de2-2e9fb081ee81`，操作 ID `rop_8lkvvbk7FtUxuYbc`），匿名清单与 `HEAD` 校验通过，真机更新并完成端到端实测验收。
- 修复 App 冷启动时 Bot 最近会话缓存被清空的问题。再次打开已有会话时先显示本机加密文字历史，连上节点后在当前页面刷新。
- 修复电脑前台已连接时后台长连接仍显示「电脑未连接，等待重试」的问题。Android 原生模块将登录授权的布尔结果返回给 JS，使后台连接可以绑定当前登录并启动服务。
- 重构 Bot 应用连接器为纯粹的账号级体验与现代应用列表界面，彻底移除对 Gateway 连接器接口的依赖：
  - 连接器中心改为纯账号级隔离视图：移除「连接节点」、多 Bot 切换胶囊与详情页「当前 Bot / 在此 Bot 中启用」开关，一次授权自动对当前账号下的全部 Bot 生效；Bot 设置菜单内收敛为单一「连接应用」入口。
  - 视觉重构（参考 Grok Bot 连接应用样式）：无边框留白列表搭配彩色品牌图标底托（QQ 邮箱、GitHub、Gmail、Google Drive、Google Calendar、飞书、企业微信、9 项精选远程 MCP 与自定义 MCP）、顶部「已连接 N 个」胶囊与横向分类筛选胶囊、行尾「连接 / 已连接 / 重连」胶囊按钮、下拉刷新与底部搜索框；节点暂未配置项自动沉底展示。
  - 新增 **QQ 邮箱**账号级内置连接器（`bot/v1/mail-connection`）：通过邮箱地址 + 16 位 IMAP/SMTP 授权码直连验证并加密保存于 Bot 节点，支持读写/中英文搜索邮件、发送邮件、保存草稿、已读标记与删除。
  - 新增 **「精选服务」官方远程 MCP 一键接入目录**：内置 Notion、Atlassian（Jira/Confluence）、Linear、Vercel、Cloudflare、Sentry、Supabase（OAuth 2.1 一键登录，修复无 `none` 认证方式服务端的 DCR 协商）以及 Context7、DeepWiki（免登录一键即用），与自定义远程 MCP 统一管理且不重复展示。
  - Google 在列表中平铺展示 Gmail、Google Drive 与 Google Calendar 三项应用，点击任一项即可一键完成三项服务读写 OAuth 授权；CLI 连接器（GitHub `gh`、飞书 `lark-cli`、企业微信 `wecom-cli`）支持设备码/PAT、链接/二维码及飞书零配置初始化流程；自定义远程 MCP 支持 OAuth 2.1 / Bearer / Headers / 免鉴权与工具发现。[连接应用](../../docs/app/usage.md#连接应用)
- 修复「本地诊断包」保存失败：连接路径 `tailnet` 现纳入原生导出 schema 校验，不再报「保存未完成，请重试」。同时为后台长连接授权补充本机日志（logcat 标签 `CetusBg` / `CetusInbox`），便于定位「等待有效授权」的具体失败环节。[App 开发](../../docs/app/development.md)

## 0.7.4 · 2026-12-04 · versionCode 30

- 统一远端 Bot 为全员用户自建体验，移除官方/托管只读 Bot 分区与 `ManagedBotAppearanceSheet`：Bots 首页收敛为单一「我的 Bot」列表与分组视图，长按与聊天详情统一复用完整设置能力（名称、头像、使用说明、连接器与删除）；聊天页适配账号级定时例程与未分配可用模型提示，并细化每日配额（UTC 00:00 重置）、模型白名单与能力权限拒绝的中文提示。[Bot 创建与设置](../../docs/app/usage.md#个人-bot-创建与设置)

- Bot 会话打开时停在最新消息，不再从历史顶部开始。会话达到 3 轮后，右侧显示与工作台相同的记录转轮，可拖动预览并跳到对应对话；外观里的「记录转轮」开关同时作用于两侧会话。[Bot 聊天](../../docs/app/usage.md#bots-与独立-bot-会话)
- 启动失败时可从初始化页面重试。在线更新的原生监听或下载状态恢复异常时，仍可进入 App，检查和安装更新继续沿用现有校验。[App 开发](../../docs/app/development.md#平台登录手机接入与托管连接)
- 本机助手按手机控制回执显示等待、进行中、失败、结果未知或完成。离线相册和日历查询显示实际返回的条目，延迟结算按原操作更新动作卡片。[手机控制与本地助手](../../docs/app/device-control.md)
- 首页、Bot 的「在工作台显示」和托管网络共用工作台可用状态。仅有停用或未获批的电脑时，仍可在电脑管理查看目录，Bots 首页无需启动工作台网络。[App 使用](../../docs/app/usage.md)
- 移除未使用的 Android 原生会话导出器。现有会话预览通过系统目录选择器保存 Markdown，诊断继续通过 Android 文档选择器保存 JSON。[App 开发](../../docs/app/development.md#交付物与离线查看器)

- Bot 聊天增加原消息发送状态查询、恢复未派发草稿、最新历史分页和「回到最新」。空会话按可用能力提供可编辑示例。附件逐项显示上传进度并可重试。回复可展开来源，连接器不可用时可直达当前 Bot 的授权页。[Bot 聊天](../../docs/app/usage.md#bots-与独立-bot-会话)

- Bots 首页可以把 Bot 放进本机分组。长按 Bot 选「移动到」或新建分组；出现分组后，列表按分组显示，没有归入的留在「未分组」。长按分组名可重命名、调整顺序或删除。分组只保存在这部手机的当前账号下，置顶和工作台快捷区的成员关系不变。搜索仍按名称打平整个列表。[Bot 分组](../../docs/app/usage.md#bot-分组)
- 工作台会话横屏不再为前置摄像头留白。顶栏、消息和输入框按屏幕宽度对称排列，镜头可能压住最边上的内容。侧边导航按钮仍避开。紧凑顶栏与对话画布同色，展开后仍用顶栏底色。[手机横屏](../../docs/app/usage.md#手机横屏)
- 电脑详情里「恢复后台服务」会立刻清掉「后台服务已停止」，并在通知授权绑上之后再启动前台服务。点下去先显示「正在启动后台服务」；授权还没就绪、系统拒绝启动或启动失败时显示具体原因，不再停在原来的文案上。
- Bot 设置显示公开联网搜索与网页读取状态。聊天仅开放节点确认可读的附件格式。文字模型可对含图消息单次选用节点已配置的图片模型。[联网与附件](../../docs/app/usage.md#联网和附件)
- 已配置 Google 的 Bot 节点支持从个人与托管 Bot 的「Bot 设置与详情 → Google」发起浏览器授权，单独为当前 Bot 保存或撤销 Gmail、主日历和 Drive 的只读访问。断开 Google 账号会撤销当前 Cetus 账号在该节点上的全部 Bot 的 Google 访问。[Google 连接器](README.md)
- 个人与托管 Bot 的「Bot 设置与详情」增加 GitHub 直达入口，可连接账号、保存仓库和撤销当前 Bot 的访问。「更多连接器」显示当前 Bot 的授权状态及待接入应用。「连接应用」集中管理账号级连接，仍可断开整个 GitHub 账号。[连接应用](../../docs/app/usage.md#连接应用)
- 移除 Bot 目录与连接对 `503 bot/keyset-upgrade-required` 的专门处理和「远端 Bot 需要新版安装包」提示。Gateway schema 15 起统一信任文档已不再返回该错误码，Bot 目录遇到 503 按普通可重试失败处理。

## 0.7.3 · 2026-12-03 · versionCode 29

- 手机横屏隐藏顶部状态栏，App 绘制至屏幕边缘，控件避开刘海和系统导航。DSH 首页可用顶栏按钮收起或展开电脑列表。工作台聊天默认使用紧凑顶栏，计划及活动可从顶栏唤出，详情从右侧浮出，消息使用更多空间，输入和操作在宽度足够时并排。Bots 首页把置顶项放到上方可横滑的快捷区。设置首页在宽度足够时提供两行两列的入口。[手机横屏](../../docs/app/usage.md#手机横屏)

- 平台信任改用 root 签名的统一 keyset：首次接触固定 root，之后无需可信时钟即可应用新文档，离线超过文档有效期后自动恢复；文档超过 6 小时自动刷新，租约遇到未知 kid 时刷新后重试，验证时计入永久撤销的 kid。旧格式信任自动丢弃并重新引导。新增 `authority/signing-unavailable`、`trust/stale`、`auth/key-revoked` 的界面说明。需要配套 Gateway schema 15 并重新构建 APK。[平台协议](../../docs/shared/platform.md#签名信任与密钥轮换)
- Bots 首页左下角增加「连接应用」按钮，旁边可以按名称搜索 Bot。连接页面顶部提供关闭和「已连接」，应用目录按分类浏览，搜索框固定在底部。Gateway 配置 GitHub App 后，可在系统浏览器连接 GitHub、在 App 为每只 Bot 选择仓库、单独撤权或断开整个连接。平台配置 GitHub App slug 后，空仓库页面可直达该 GitHub App 的安装入口。页面只显示当前账号的数据。[连接应用](../../docs/app/usage.md#连接应用)

## 0.7.2 · 2026-12-02 · versionCode 28

- 电脑没连上时，首页状态栏直接显示失败原因，不再只写「暂时无法连接电脑」。通路失败会写明不用重新绑定，并在前台按 1s、3s、8s、15s、30s、60s 继续重试；权限被拒绝或成功后立刻断开仍会停止。本地诊断导出会带上最近一次 `/mobile/v3` 拨号的结果和耗时，不记录错误正文或标识。
- 构建：macOS 工具链签名 Release APK，`versionName=0.7.2`、`versionCode=28`，证书 SHA-256 `8b57bfdadcca3036b7d380b4f8acc4e01e0d50f65af0c2aba072eca80d68ac26`，产物 SHA-256 `8f5b2f462b9d73910b5f580b5762fb99073de2d9898778c109879d90fe597ea3`，`110650684` 字节。网关已发布，清单 `GET /v1/updates/apk/manifest` 返回 0.7.2 / 28。真机安装待验收。

- 账号管理与 Bot 设置新增原生「连接应用」目录，支持搜索、分类和查看授权方式。页面使用现有主题和管理页组件，绑定当前登录，换号或登出会关闭页面。连接服务待接入，目录与状态页会明确显示当前可用范围。

- 主界面跟随系统旋转。窗口宽大于高时使用横屏布局，否则保持现有竖屏；没有单独的横竖屏开关。横屏把电脑栏和置顶 Bot 放到左侧，会话卡片仍是单列。会话顶栏保持通栏，消息和输入框最宽 640。计划和活动沿用原来的卡片行，横屏时在消息列里并排，点某一行打开右侧对应面板；没有计划且没有正在运行的任务时不显示。横屏可收起顶栏和这张卡片，顶栏收起后仍保留返回和停止。详情改为右侧面板。窗口宽度达到 1080 时，会话列表留在会话页左侧；更窄的横屏仍整页进入会话。键盘弹出时收起这张卡片。设置、账号、电脑和设备控制在足够宽的横屏改成两列。创建 Bot 时大形象在左、名称和选项在右，主按钮钉在右栏底部。登录仍是最宽 420 的居中表单。侧栏仍是左侧浮层；电脑选择在横屏改为右侧浮层。Diff、交付物和开发预览里原有的转屏按钮不变。左右安全区读取系统栏和刘海。

## 0.7.1 · 2026-12-02 · versionCode 27

- 构建与测试：基于 `911cb7f` 及本版版本元数据在 macOS 工具链完成签名 Release APK 构建；Gradle `assembleRelease` 成功，`aapt2` 核对包名 `dev.dshmobile.app`、`versionName='0.7.1'`、`versionCode='27'`，V2 签名证书 SHA-256 为 `8b57bfdadcca3036b7d380b4f8acc4e01e0d50f65af0c2aba072eca80d68ac26`，产物 `cetus-0.7.1-vc27-release.apk`（SHA-256 `c23eaf484d736e8ec392360a0c299ae3d326df1a0755622d09ce435ba6738761`，`110629740` 字节）。`pnpm typecheck:app`、`pnpm test:app` 通过（`1126 pass / 1 skipped / 0 fail`），`pnpm docs:check` 通过。
- 分发：Gateway 发布 `release_8a80009f-f1aa-4cc5-a8f0-b2d8713c8724` 和操作 `op_nDY0Z-N6JrmD7wzsT5WBew` 已生效；`GET /v1/updates/apk/manifest` 返回 `0.7.1 / versionCode 27`，`HEAD` 与 `Range 206` 通过，完整下载 `/v1/updates/apk/dsh-mobile-27.apk` 的 SHA-256 与清单一致。真机覆盖安装待验收。

- Bot 形象选择器改为大预览加「角色」「配件」两组单选，布局参考 Grok Bot 的创建页：大形象、胶囊名称输入和无底色图标网格。头像不再绘制白或黑底色块，直接融入当前页面背景。新增短围巾、黑框眼镜、黑白领结、迷你礼帽、星星发夹和小斗篷，默认无配件，配件跟随头像动效。Kimi 更新为圆尖猫耳版。系统 Bot 默认显示 Cetus，可从列表长按菜单、工作台快捷区或会话详情更换形象。系统 Bot 的形象与个人 Bot 的配件按账号和 Bot 存在本机，个人 Bot 的名称与角色继续经平台同步。

- 工作台会话的待发送队列重做。每条消息最多显示两行，行尾显示编辑、删除和立即发送图标，点击消息打开卡片查看完整内容，也可在卡片里编辑、删除或立即发送。样式与输入栏一致。此前这些图标从未出现过：App 用 `session/queue/update` 判断是否可操作队列，而电脑端声明的能力名是 `session/queue`，队列因此一直是只读。

- 首页顶栏的标识在 DSH 模式下居中。此前顶栏用两端对齐，DSH 模式右侧有收件箱和搜索两个按钮，比左侧多一个，中间的标识被推向左边。现在左右两侧平分剩余宽度，标识固定在正中。

- 工作区会话框的发送键固定在输入栏右下角。此前输入栏在发送键右侧预留了一个空的「发送选项」位，发送键因此偏离右边缘。回合进行中出现的「发送选项」箭头改放在发送键左侧。

- Bot 会话的模型控件和顶栏只显示模型名（如 `gpt-6.2-sol`），厂商前缀（如 `magpie/codex`）显示在选择列表的第二行，发送给 Bot 的仍是完整模型 ID。Bot 运行端提供思考强度时，模型选择器改为「模型与思考强度」，所选模型可调强度时，输入框底栏同时显示当前强度。旧版 Bot 运行端不提供这些字段，界面保持原样。

- 独享电脑上，会话工作区外的交付文件现在可以文本预览、PDF/Office 预览和下载，不再提示「无法确认源文件位于此会话的工作区内」，也不弹确认。共享电脑仍只允许读取工作区内的文件。

- 修复独享电脑上的三个问题。已有会话输入 `/` 时命令与技能目录从不加载，只显示「没有匹配的命令」，现在会自动读取。独享电脑没有逐会话授权，App 不再读取会话访问设置，也不再弹出「无法读取会话访问设置」。独享电脑返回的「资源不存在」不再把仍在列表中的会话标记为访问权限失效并从列表隐藏，只有共享电脑会这样处理。

- 六款预设头像新增浮动眨眼、点头问好、歪头思考和开心弹跳。会话顶栏按实际状态播放。Bot 创建和编辑时，点选头像会播放开心弹跳；首次打开创建或更换形象页时，默认头像会先点头问好。工作台与 Bots 双向切换时，Cetus 在切换后的顶栏点头。首页 Bots 区只让第一个可见的在线 Bot 头像待机时轻浮和眨眼，优先置顶大图标，空状态的大头像同样会呼吸，其余保持静止。动效遵循 App 和系统的减少动画设置，回复署名使用静态头像。

- Bot 形象选择与「外观与显示 → 会话助手标识」共用六款 Q 版头像，默认是 Cetus 鲸鱼娘。另五款参考 GPT、Claude、Qwen、GLM 和 Kimi 的社区拟人形象。Bot 形象移除颜色设置，会话顶栏和准备页移除有色头像外圈，状态仍显示在状态文字和列表状态点中。预设头像随主题使用纯白或纯黑底色，已有 Bot 沿用已选角色。旧会话图标预设回退到 Cetus，已有相册头像可继续使用。

## 0.7.0 · 2026-12-01 · versionCode 26

- 构建与测试：基于 `ba3a7b6` 及本版版本元数据在 macOS 工具链完成签名 Release APK 构建与验证；`pnpm typecheck:app`、`pnpm test:app` 通过（`1106 pass / 1 skipped / 0 fail`）；`aapt2` 核对包名 `dev.dshmobile.app`、`versionName='0.7.0'`、`versionCode='26'`，V2 签名证书 SHA-256 为 `8b57bfdadcca3036b7d380b4f8acc4e01e0d50f65af0c2aba072eca80d68ac26`，产物 `cetus-0.7.0-vc26-release.apk`（SHA-256 `be6415d270689cd570df8e1b20b053234ef9a3aeb0e0671ed1946d3224af6e5f`）。真机覆盖安装与 6 项核心现场验收待完成。
- 分发：Gateway 发布操作 `op_aiTyk1x0e6JOor5J11oUmw`（`release_b795d0c8-dfd4-47c7-b61c-73df19c4ce13`）已生效；`GET /v1/updates/apk/manifest` 返回 `0.7.0 / versionCode 26`，`HEAD` 与 `Range 206` 下载 `/v1/updates/apk/dsh-mobile-26.apk`（`110011783` 字节，SHA-256 与签名清单一致）验证通过。

- Bot 与双形态前端 UI/UX 全面升级：
  - **双形态顶栏与工作台电脑栏优化**：双形态顶栏新增无框鲸鱼形态切换器（`WhaleModeSwitcher`，`✦ BOTS / >_ DSH` + `↕`，点击播放弹性轻摆与眨眼动效并遵循「减少动画」，纯工作台用户保持静态鲸鱼零退化）；全局收件箱由电脑栏移至工作台顶栏右侧纯图标入口，电脑横向栏新增 Android 原生边缘淡出（`fadingEdgeLength`）与细竖分隔线。
  - **Grok 风格纯 Bot 列表、长按悬浮菜单与 Orca 工作台融合**：重构 `BotHomeSection` 为顶部置顶大图标区 + 无边框留白对话行 + 轻量折叠分组（本机助手统一归口至侧栏进入），升级 `BotAvatar` 为协议 6×6 饱和色角色形象与语义状态环；新增按账号隔离的 `bot-home-prefs.ts` 与长按浮层 `BotContextMenu`（置顶、双形态专属「在工作台显示」、个人 Bot 快速改名/删除/刷新）；新增 `WorkbenchBotsSection` 在工作台 `FlatList` 顶部提供可折叠随滚动收起的 `Bots` 快捷区。
  - **`BotChatScreen` 与 `LocalAssistantScreen` 家族统一**：`BotChatScreen` 切换至 `KeyboardViewport`、瘦身顶栏至 2 个 44dp 按钮（定时例程 + `⋯` 整合设置/详情/重连/交付物）、统一流式与历史气泡、落地单槽边缘横幅与 `afterSeq` 续流提示、独立 6 元组 `BotConfirmationCard`（结构化键值 + TTL 倒计时 + 二次确认）、`BotSchedulesSheet`（自然语言频率预设 + 折叠高级 Cron + 删除二次确认）、人话浏览器步骤与 `DeliverablePreviewModal` 保存/分享接线；`CodexComposer` 新增原位 44dp 红色停止钮且单模型自动收敛为单行胶囊；`LocalAssistantScreen` 同步对齐 `SessionAvatar` 状态环顶栏、单行权限提示条、`ChatMessageRow`、流内确认卡片与 `CodexComposer` 语音/停止体验。
- 个人 Bot 自建（M4.5）：
  - **创建与设置**：首页 Bots 区新增「创建 Bot」，创建页仅收集名称与预设头像（默认 `whale:blue`），受理后进入会话页等待节点就绪；「Bot 设置」支持改名/换头像、编辑「使用说明」与删除。欢迎语为本地固定文案，不产生模型调用；个人 Bot 名称与头像贯穿首页卡片、会话顶栏与回复署名。
  - **可靠创建**：`BotStore` 新增 personal 分片，创建操作 ID 与未决结果写入安全存储，重启后可继续原请求；`preparing` 轮询 Gateway 状态，`ready` 后才连接 `/bot/v1`。旧 Gateway、无资格账号与关闭自建状态均温和降级，不显示创建入口。
  - **边界**：首版个人 Bot 不协商定时任务、浏览器或任意脚本；使用说明仅保存在节点，账号共享日额度，退出/换号/登记代次变化清理个人状态与缓存。
  - **验证**：`pnpm typecheck:app`、`pnpm test:app` 通过（1101 pass / 1 skipped，新增个人 Bot 状态与创建恢复单测）；真机创建流程、节点断线恢复与管理员停用待现场验收。
- 独立 Bot 运行时接入与双形态 App（M4）：
  - **两层准入门控解耦**：拆分「手机登记获批」与「Tailscale Overlay 就绪」两层门控（`platform-admission-policy.ts` + `PlatformOverlay` `overlayRequired` 按需模式 + `PlatformAdmission`）；手机登记获批即进入首页并结束 `BootSplash`，纯 Bot 账号（0 台 DSH 实例）全程免调用 `POST /api/v1/overlay/enroll` 与启动内嵌 Tailscale，双形态账号在后台按需启用工作台网络且不阻塞顶部 Bots。
  - **Android 原生公网 WSS 与 Bot 推送扩展**：新增 `PublicWssPolicy.kt`、`PublicWssTransport.kt` 及 `PublicWssPolicyTest.kt`，基于系统 CA + SNI + 禁 3xx 与 `PlatformGenerationGate` 代次围栏承载 `/bot/v1` 公网连接，彻底隔离 Tailscale SOCKS 与 `DeviceControlRuntime`（硬禁远端 Bot 反向调用手机控制）；扩展 `CetusPushPolicy.kt` / `CetusPushStore.kt` / `CetusPushNotifications.kt` / `PlatformPush` 识别 `bpe_`/`bpd_`/`bps_` Bot 推送并在无需 Tailscale 就绪时经 `POST /api/v1/app/bot-push/resolve` 直达目标 Bot 会话，锁屏零正文泄露且与 DSH `pe_`/`pd_`/`ps_` 前缀严格隔离。
  - **`/bot/v1` 客户端、隔离加密缓存与纯 TS 状态层**：扩展 `PlatformAccountClient`（`listBots` 兼容旧 Gateway `404`/`405`/`501`/challenge `400` 登录期缓存降级及 `503 bot/keyset-upgrade-required` 温和降级，`connectBot` 复用 `lease-request` PoP 并本地严格核验 `BotBinding + BotLease`，以及 `bot-push/{status,preferences,resolve}`）；新增 `bot-connection.ts`（4 步双向 Ed25519 握手与心跳）、`BotCache`（11 元组 Keystore 隔离 96 KiB 纯文本缓存，离线禁用外链、不入诊断包、登出/换号/退权即刻清理）与 `BotStore`（流式增量、工具进度、断线 `afterSeq` 续传、`unknown` 回合防自动重放、确认卡片单次提交、白名单模型切换、个人定时任务 CRUD、分片附件上传与 SHA-256 校验交付物读取）。
  - **双形态首页与独立 `BotChatScreen`**：新增 `BotHomeSection.tsx` 融合「本机助手」与远端 Bot 列表（纯 Bot 用户隐藏工作台、收件箱及电脑管理/NAS 入口；双形态用户顶部展示紧凑 Bots、下方展示工作台）；新增独立 `BotChatScreen.tsx`（零耦合 `PlatformChatScreen.tsx`，复用 `ui/codex/` 原子组件与系统语音听写）。
  - **验证范围**：`pnpm typecheck:app`、`pnpm test:app`（1096 pass / 0 fail / 1 skipped）、macOS JDK 17 Kotlin JVM 策略单测（`PlatformTransportPolicyTest` 13 pass、`PublicWssPolicyTest` 6 pass、`CetusPushPolicyTest` 4 组全绿）、`export:android` 及 Gradle `:dsh-mobile-native:compile{Debug,Release}Kotlin` / `:app:compileDebugKotlin` 通过；签名 Release APK、真机覆盖安装与生产公网联调待现场验收。
- 宿主机 Dev Server 内嵌 Tailnet 预览与一键截屏回传（`dev-preview/v1`）：在独占模式会话详情提供「本地网页预览」入口（自动探测候选开发端口或手动指定端口与路径，旧 Bridge 自动隐藏、旧 APK 显式提示升级）；Android 原生新增 `DevPreviewLocalProxy.kt` 每会话一次性 `127.0.0.1` 回环转发桥（Nonce 换 `HttpOnly` Cookie + 复用 `PinnedTls` 与 `TailnetSocketFactory` 代理 HTTP 与 HMR WebSocket）与 `withLoopbackCleartext.js`（仅放行 `127.0.0.1` 回环明文）；全屏预览（`DevPreviewModal`）严格锁定本地 origin 导航并支持横竖屏切换、后退/前进/刷新与手机/桌面视口切换；新增原生 `DevPreviewScreenshot.kt` 与 `createScreenshotAttachment` 支持一键「截屏发给 Agent」，将归一化压缩截图附带路径上下文加入当前聊天输入草稿（不自动静默发送）。
- 建连 RTT 压缩：App 优先通过 `POST /api/v1/business-connect` 单次持钥请求获取 binding、lease 与 presence，遇旧版 Gateway 自动无缝降级回原有的并发 `/business-bindings` + `/business-leases` 路径并按当前登录期缓存降级标记。
- 跨电脑全局待处理收件箱：扩展 `PlatformBusinessStore` 多机并发只读概览并新增 `openHostSession`，在 `PlatformHomeScreen` 提供「收件箱」入口与 `GlobalInboxSheet`（仅前台内存态、关闭/切后台/90 秒后清空），聚合各台可连接电脑的待审批（含风险级别）/待回答卡片、运行中会话及不可达/未知状态，点击可一键切换目标电脑并直达目标会话与对应待处理项。
- 弱网/离线待发队列：新增按「平台 + 登录 + 设备钥 + 登记代次 + 电脑绑定 + 会话」隔离的本机加密待发队列 `PlatformOfflineOutbox`；在 `PlatformCachedChatScreen` 底部支持离线撰写、查看、编辑与删除；恢复连接进入 `PlatformChatScreen` 后严禁自动静默发送，而是在输入区上方展示 `OfflineOutboxBar` 由用户逐条显式「确认发送」、编辑或移除，登出/换号/失权/单会话撤销时自动退役清理。
- 工作区累计 Git Diff 与只读文件树：协商 `workspace/git-diff` 与 `workspace/tree` 后在会话详情新增「工作区变更」与「工作区文件」入口；累计 Git Diff 直接复用 `TurnDiffModal`（Prism 语法高亮、横屏切换、点击行范围引用回输入框），只读文件树（`WorkspaceTreeSheet`）支持分页懒加载目录并复用 `DeliverablePreviewModal` 离线查看受限源码。
- 新增 Webhook 离线提醒管理页（`设置 → 通知与后台 → Webhook 离线提醒` 及单台电脑「电脑设置 → 通知 → Webhook 离线提醒」直达入口，`WebhookSettingsScreen` + `store/platform-webhooks.ts`）与平台持钥 API 客户端方法，支持按当前电脑筛选/预选新建通道、查看每台电脑关联状态摘要、增删改飞书/企业微信/钉钉/Bark/Gotify/通用 Webhook、查看健康/熔断状态并一键试发测试提醒；推送能力协商兼容多 provider 列表。
- 全屏高亮 Diff 审查与横屏适配：放开 `app.json` 横屏旋转并新增可选原生 `setScreenOrientation` 能力，在交付物预览弹窗与全屏 Diff 审查弹窗支持快捷横竖屏切换；回合差异内联面板与新建 `TurnDiffModal` 接入 Prism 语法高亮、文件切换、自动换行开关，以及点击代码行框选范围引用回输入框（`diff-quote.ts`）。
- 长粘贴自动转文本附件：在支持附件的会话与新建会话输入区取消硬截断，粘贴超过 4000 字符的长文本时保留原草稿并自动生成 `.txt` 缓存附件加入上传列表（`long-text.ts` + `createTextAttachment`）。
- 审批分级与带理由拒绝：新增保守风险分级（`approval-risk.ts`），对只读工具与安全只读/测试命令支持一键「允许一次」，高危/写操作保留二次确认；新增「拒绝并说明」快捷短语与自定义理由输入，提交拒绝后自动向会话发送说明消息且保留当前输入草稿（`sendMessage(..., { clearDraft: false })`）。
- 移除 `mobile/v2` 残留链路支持，`assertBusinessRoute` 仅允许 `/mobile/v3`；统一 UI 组件库到 `ui/codex/`（补充 `ui/codex/Controls.tsx` 与 `theme/types.ts`），删除废弃的 `ui/neu/`、`theme/neumorphism.ts` 及未使用组件。
- 续航、内存与重连 RTT 优化：Android 原生 `CetusTailnet` 改为网络变更事件驱动与稳态退避轮询（从固定 2s 改为切换态 2s / 稳态 30s），`PlatformOverlay` 就绪稳态退避到 60s（前台）/ 180s（后台）；`openHost` 并发请求 `getBusinessBinding` 与 `activate` 减少建连 RTT；交付物原样下载及 NAS 文件保存支持流式写入本地缓存临时文件并分块拷贝至 SAF，避免大文件整块驻留 JS 堆内存。
- 模块拆分：拆出 `agent/platform-account-wire.ts`、`store/platform-business/{types,parsers,files}.ts`、`screens/platform-chat/{types,helpers,SessionPendingCard}.ts(x)` 以及 Kotlin `NativePlatformHandlers.kt` 与 `NativeDeviceFsHandlers.kt`，保持对外契约与接口不变。
- 账号管理支持在 App 内查看资料、修改显示名称和密码。改密后回到登录页。
- 托管实例公布 NAS 读取能力时，首页侧栏可打开「NAS 文件」，通过当前电脑浏览获授权的共享目录、预览文件或保存副本。

- 修复 DSH 提出的无选项问题缺少回答输入框，填入非空文本后可提交。
- 模型入口固定在输入区底栏，窄屏显示图标。会话顶部用同一张卡片显示计划或待办与活动。活动列表点开单项才显示记录入口或输出，运行中的后台任务通过行尾图标二次确认停止。
- 优化首页与会话界面显示及交互动效：首页待处理与会话行升级为带状态图标底托和分隔留白的圆角卡片，并修复顶部电脑栏左侧裁切；会话内交付文件（补齐说明文字）、本轮文件变更、工具调用、审批/提问与思考卡片补充语义与文件类型彩色图标；新增右侧「记录转轮」快速预览与定位聊天轮次，并将「回到最新」改为右下角悬浮按钮；底部面板、侧栏、提示条、折叠箭头、流式光标与核心按钮接入遵循「减少动画」的原生动效；「外观与显示」新增「记录转轮」开关，并支持本机自定义会话头像图标（预设或相册图片）与显示名称。
- 首页「全部工作区」视图升级为可折叠的工作区层级树：在线与离线缓存会话按「已置顶」、各工作区与未分配会话分组，分组头展示折叠箭头、状态统计与快捷聚焦单工作区按钮，展开子会话通过左侧树形引导线衔接，并保留单工作区平铺与拖拽排序能力。

## 0.6.10 · 2026-11-24 · versionCode 24

- 构建与测试。基于 `4b5b52a` 生成 macOS 签名 Release APK。App 类型检查通过，回归通过 1,034 项、跳过 1 项。已核对包名 `dev.dshmobile.app`、构建号 `24`、与上一版相同的唯一签名证书及内嵌 JS bundle。真机覆盖安装待验收。
- 分发。Gateway 发布操作 `op_zxHVZ3MSJheHsxc86F19UQ` 已生效。公开签名清单、Range 下载和完整下载验证通过。`dsh-mobile-24.apk` 共 109238971 字节，SHA-256 为 `95db7595c04d04545a67956b3d56dfe45371321accd17d9f2a225dadfc0cfa75`。

- 会话输入框改为输入 `/`、`@` 打开候选。命令和技能可切换，支持宿主引用时可选文件、目录和会话。模型名称和思考强度随可用宽度换行，引用按钮改为带引号的气泡。
- `/compact` 使用独立的长操作时限，按宿主事件和可用的操作记录核对结果。压缩中显示文字扫光，完成后的 Markdown 摘要默认折叠。
- 支持宿主原生的回合文件差异，默认列出五个文件，支持展开其余项和单文件 diff。当前限提供变更快照的独占实例。

- 「外观与显示 → 会话页面」新增三个显示开关，分别在主会话和会话详情之间切换入口。计划与子代理和后台任务在会话顶部，非空队列贴在输入框上方。支持计划编辑、暂停和删除，以及队列编辑、删除和立即发送。会话详情移除「访问与分叉」，已结束回合在助手回复下方通过图标分叉。保存队列消息、发送和打开分叉会话成功后直接更新界面。
- 会话行左侧支持同工作区拖拽排序，拖动时会话浮起，相邻行让位。置顶按 DSH 顺序显示，缓存保留图钉标识。会话管理提供置顶、取消置顶、分叉和复制 Session ID。
- 首页会话列表采用紧凑工具栏、标题下方的相对时间和轻量管理入口。在线、同步和离线状态共用工作区选择器、按电脑恢复上次选中的工作区；缓存中的「全部工作区」默认收起各组会话。

## 0.6.9 · 2026-11-24 · versionCode 23

- 构建与测试。基于 `d6f8dec` 及本版版本元数据生成 macOS 签名 Release APK。`pnpm typecheck:app` 通过，`pnpm test:app` 通过 1018 项、跳过 1 项（共 1019）。已核对 `dev.dshmobile.app`、构建号 `23`、唯一的 Release 签名证书与内嵌 JS bundle。真机覆盖安装待验收。
- 分发。Gateway 已发布 `dsh-mobile-23.apk`，共 109163163 字节。离线清单签名自验、网关 APK 签名准入、匿名更新清单与 Range 下载均通过。完整下载 SHA-256 为 `923ad2c5da04a8f0bad583cce34502937396d0fe33ae914fef6aaee3fea835ae`，与签名清单一致。
- 连接恢复时可继续浏览本机加密的工作区与会话列表，打开已缓存的文字历史，或在会话内等待连接并自动加载。首页和电脑管理区分网关确认离线、电脑状态未知和手机尚未连上。
- 回到前台更早探活已授权的连接，电脑列表刷新与恢复并行。新连接可复用有效的签名时间锚。账号诊断显示建连分段耗时和前台探活结果。

- 新建会话页新增「工作区」选择行：从「全部工作区」进入时先要求选择具体工作区，未选择前不能创建，避免会话静默落入未分组；切换工作区会把已输入的正文、模型和技能带入目标工作区的草稿。
- 压缩检查点此前按纯文本渲染，Markdown 标题、列表和行内代码都成了字面量。现在检查点在提示卡内按 Markdown 显示，并保留截断提示。
- 外观设置与全端排版统一：全应用字体字号通过 `useCodexFonts()` / `useCodexFontScale()` 接入「小 / 标准 / 大」字号设置，并将原「简化渲染」选项更新为实际接入 `ThemeProvider` 的「减少动画」开关；各页面的顶底系统栏间距统一由 `useScreenInsets()` 管理。
- 会话与交互体验优化：消息气泡与代码块支持直连原生剪贴板复制（超长或含 NUL 时回退系统分享）及单条消息引用；实时输出文本开始后思考横幅区分显示「深度思考 · 点击查看」；审批卡片展示原因与差异且支持折叠查看命令/差异，提问卡片升级为统一 Codex 风格卡片；主要页面统一挂载 `<ToastHost />` 提示条；登录页密码框增加明文显示切换；会话统计在上下文占用达 75% / 90% 时以警告/危险色标示。
- 本机助手页面升级为 Codex 对话气泡与 Markdown 渲染样式，补充自动滚动到底部、状态徽章、复制操作和底部提示条，侧栏图标更换为语义化图标。
- 首页会话列表升级为 `FlatList` 虚拟滚动与紧凑状态徽章/右对齐相对时间，接入「隐藏已归档 / 全部对话 / 仅显示已归档」筛选开关，并在会话管理面板提供上移、下移、置顶与末尾排序。
- 会话页与交付预览升级：顶栏下方新增可折叠的会话目标与待办任务进度条（支持展开清单与跳转管理）；交付文件与导出预览升级为全屏 `DeliverablePreviewModal` 并支持页内直接保存（派生 Office 预览支持保存 PDF 或下载原文件）；会话详情等二级底部面板卡片化分组，并支持逐级返回导航；会话 Markdown 导出支持先预览再保存 `.md` 或分享。
- 协议控制与详情能力补齐：会话页输入栏与会话详情及新建会话草稿接入权限预设（含完全权限范围核对与二次确认，支持会话运行中切换）与 Agent 预设（空白会话/新建创建时指定）；定时计划支持查看完整规则与最近投递回执、CAS 在线编辑标题、提示词与单次执行时间（周期/时区规则保留原设定，冲突刷新保留草稿）、确认删除及分页投递历史；目标与活动面板新增后台任务实时分流终端输出（含自动刷新与复制）及子代理只读会话记录分页查看；协商 `session/attachment` 时，历史消息持久图片附件支持点击校验 SHA-256 并全屏预览与保存。

## 0.6.8 · 2026-11-23 · versionCode 22

- 可按电脑启用后台长连接、选择在线提醒并试发本机通知。前台会话和后台连接共享各电脑的已授权 socket，空闲时发送心跳。断线后自动重连，电脑列表和详情显示中断状态，Android 前台服务汇总连接台数。用户可在电脑详情恢复已停止的后台服务。
- 构建与测试。基于 `6932029` 及本版版本元数据生成 macOS 签名 Release APK。`pnpm typecheck:app` 通过，`pnpm test:app` 通过 979 项、跳过 1 项。已核对 `dev.dshmobile.app`、构建号 `22`、唯一的 Release 签名证书与 16 KiB ZIP 对齐。真机覆盖安装待验收。
- 分发。Gateway 已发布 `dsh-mobile-22.apk`，共 109001087 字节。离线清单签名自验、网关 APK 签名准入、匿名更新清单及 Range 下载通过。完整下载 SHA-256 为 `b8063b17cf1defda4374c3b190e17401d25b891a7732e85727b1f9ba7b8b76c8`，与签名清单一致。

### 此前已合入本版的变更

- 可选 FCM 构建可逐台开启独立推送，按 Android 实际权限、已登记的通道和宿主能力显示状态。点击后通过平台和业务连接重新核对会话。

- 点击历史交付卡时直接核验声明坐标。即使浏览列表缓存为空或截断，仍可读取当前获授权的原文件。列表显示截断状态，单文件失败按实际阶段提示。

- 首页新增账号管理和电脑管理入口。账号页显示平台资料、本机接入、请求诊断和修改密码入口。电脑管理与首页共享当前登录核实的实例列表，支持仅本机可见的显示名和图标，并区分加载、空列表、刷新失败和授权受限。
- 设置分为通知与后台、手机能力与授权、外观与显示、关于与更新。通知页复用系统读数与设置跳转。

- 新建会话使用独立编辑页，可先选附件、模型与思考强度及技能，也可在显式创建会话后查看并执行命令。断线期间可继续编辑首条消息，草稿按当前登录、电脑绑定和工作区保留。已有会话也会保存断线前最近输入的内容，重开时可恢复。共享实例可按原操作核对结果待确认的提交。

- 修复重新打开会话时跳过中间消息的问题。App 从当前历史窗口逐页恢复至已保存的位置，补页失败时保留已加载的消息与手动翻页入口。

- 修复「新建会话」提交首条消息时误报会话不可用的问题。App 使用创建回执中的会话 ID 发送，收到电脑确认后再刷新列表并打开会话。列表刷新失败时仍提示电脑已接收首条消息。

- 托管会话底部提供模型与思考强度、拍照、相册、文件，以及可搜索的命令与技能。所选技能随草稿发送，命令经显式确认执行，结果显示在时间线。鲸鱼娘头像外圈随会话状态变化，顶栏可直达待处理事项。修复 Bridge 已公布附件能力但 App 隐藏附件入口的问题。

- Android 原生启动页只显示主题背景，Cetus 开屏动画的最短播放缩至 650 毫秒。必须等待手机接入时，连接进度直接显示在开屏上，长等待会回到可操作的手机接入页。

- 曾连接过电脑的用户在有效登录下可直接进入首页，Cetus 在后台恢复托管网络和上次连接的电脑。首页支持按电脑查看本机加密的最近会话摘要，实时列表就绪后自动切换。登出、换号和明确撤销会清理对应摘要。

- 首页使用横向电脑栏和全宽工作区卡片，会话标题旁提供定时计划。当前电脑支持待审批和待回答直达、近期回合结果，并保留按需查询的多电脑任务概览。会话遵循宿主排序与搜索顺序。
- 会话使用单条时间线，工具活动就地折叠和展开，消息在气泡下显示时分并按日期分隔。右上角的会话详情显示宿主提供的运行统计。输入区提供「排队发送」和「现在介入」，翻阅旧消息可回到最新，交付文件可在会话中打开。登录页提供本机离线演示。

- 会话交付文件重新接入离线查看器：Markdown、HTML、代码、普通文本、图片和 CSV/TSV/XLSX/XLS 渲染原文件；PDF 与可选宿主转换的 Word/PPT 保持原路径。协商到 `file/resource` 时读取 HTML 的直接脚本、样式和 Markdown 的本地图片，读取失败时正文仍显示。未增加视频、压缩包或原生 Office 引擎。
- 托管会话窗口恢复旧版聊天气泡、助手回复的富 Markdown、连续工具调用的折叠摘要和详情，以及实时回复中的思考入口。只读取会话历史时，已保存的助手回复也使用富 Markdown。
- 平台登录和手机接入沿用 Cetus 主题与品牌样式。接入后进入有电脑切换栏、工作区、搜索和会话列表的首页，点会话打开独立窗口，返回时保留首页筛选和列表状态。草稿按平台授权作用域保存。
- 设置从构建配置指定的 Gateway 查询已发布的 APK，移除手动更新源和 SPKI 配置。App 继续验证清单签名、有效期、构建号及下载字节，随后交由 Android 安装。

- 托管会话面板补回流式 Markdown 与代码块、工具和命令卡片、附件上传、发送队列、草稿、阅读位置、会话搜索与重命名/归档/置顶、内联审批和提问、会话目标与活动、命令和技能、定时计划、插件卡片、系统语音输入，以及当前会话的 Markdown 分享。这些能力只走平台托管连接；未恢复独立 bridge 客户端、扫码配对、手工 Tailscale 或旧通知运行时。定时计划与插件变更不附带操作 ID，结果未知时不自动重试。

- 旧 Serve 登录或构建配置的平台 origin、平台标识发生变化时，需要重新登录并登记。后台通知服务与 Headless 任务只接受当前进程内有效的平台绑定和代次，旧独立电脑配对不能唤起后台业务。

- 平台账号使用系统网络登录公网 HTTPS；启动即进入强制登录门禁，未登录不能进入任何页面，登录后先完成手机登记与审核，审核通过才由平台按次发放一次性入网凭据并自动启动内嵌节点；平台登出保留节点状态，实例直连仍通过内嵌 Tailnet。

- 删除独立 bridge 客户端：扫码配对、电脑管理与排序、按电脑消息提醒与后台连接、后台设置向导、聊天流式页与本地草稿、阅读位置、消息队列、会话目标、定时计划、可信插件表单、系统语音输入、正文引用与导出、附件上传及图片卡片，以及 App 侧旧 store/协议/传输/原生适配与对应测试（104 个源文件、81 个测试文件）；bridge、共享协议与 Host 扩展实现不变。托管版 App 导航固定为登录页、手机接入、首页（实例与会话面板）、本地助手、设备控制与设置；首页按平台授权列出实例，节点就绪后才允许连接；设置页只保留平台账号、外观与显示、更新、诊断与关于。关于与诊断预览可显示验收构建标识。
- 平台账号进入设置时自动刷新登记与实例，查询失败保留最近成功数据并提示过期。实例区分模式切换和策略版本落后，连接失败可查看阶段、错误码和最近五次脱敏请求。

- 修复连接独享实例时提示「本机安全存储失败，请重试」的问题：作用域存储键此前把规范化 scope JSON 直接 base64url 后拼进键名（真实账号/主机/登记/绑定元组约 310 字符），超过原生安全存储 200 字符的键上限，`PlatformSecureStore.validateKey` 在建连后的 `acceptScope` 持久化时抛 `invalid platform storage key`，作用域始终未能提交。现在键名改用 scope 身份的固定长度摘要（约 85 字符），并新增「作用域键不超过原生存储键上限」回归测试。

- 修复平台业务连接在真机上始终报「无法建立独享实例连接，请重试」的问题：平台绑定返回的 TLS SPKI pin 是标准带填充 base64（44 字符），而原生 pinned 传输要求无填充 base64url（43 字符），绑定校验后曾原样透传，原生 `validatePin` 在建立 TCP 之前即抛 `ERR_INVALID_ARGUMENT`。现在校验通过后统一归一为 base64url 再交给传输，并新增按原生 pin 规则校验的回归测试。

- 修复平台控制面重建（换平台实例、issuer 变化）后 App 仍沿用旧信任锚、导致「登录平台」只报兜底错误的问题：`init()` 现按构建时固定的平台标识校验本地信任锚，标识不符时丢弃旧锚及跨平台的可信时间水位，登录前经签名校验重新引导（TOFU），不再用旧 issuer 请求 `trust/time`。新增「换平台重建且新平台时钟低于旧水位」回归测试。

- 已登录的平台业务面板可按只读工作区筛选会话，显示各工作区的可见会话数（含 0）。支持创建的主机可在所选工作区新建会话，支持历史和发送时可先写草稿，再创建并发送首条消息。

- 平台账号登录及恢复可按账号设备钥上报当前安装的 App 版本与 Android 构建号。上报沿用平台认证，上报失败时可继续现有登录流程，且上报不授予业务权限。

- 设置页的平台业务连接支持经过授权的共享实例。会话所有者按当前修订保存共享账号，接收者只能查看访问设置。界面分别提示已生效、修订冲突、权限丢失、中心不可用及结果未确认。新建和分叉发送原始操作 ID，结果未确认时提示先核对。共享分叉确认说明创建者拥有默认私有副本，撤销源访问后仍保留已复制历史。
- 平台业务使用规范化 `/mobile/v3` 请求，绑定校验可用 Hermes 的注入摘要。设置页可以实时跟进会话、接收审批和问题的新增及关闭，并可回答当前问题。有效的系统通知可在冷启动重新认证后定位到会话。共享通知还校验会话访问修订。工作区交付物支持完整下载、保存到用户所选目录和 PDF 预览。
- 平台共享撤销仅清理当前连接中被撤销的会话，包括待处理项、通知及其操作、订阅、预览和内存中的待保存文件。重新获得授权后需要重新建立认证连接，旧结果不会重新出现。该交付仍依赖隔离共享夹具，生产启用与 Android 真机验收待完成。见[平台 App 开发说明](../../docs/app/development.md#平台登录手机接入与托管连接)。
- 平台主业务连接改为由账号消费者从中心 `POST /api/v1/business-bindings` 取得正式绑定：本地校验 subject、有效期、精确 `/mobile/v3` 路由、SPKI pin 与宿主钥指纹，并重算中心派生的 `bindingId` 后才建立 pinned 握手；删除装配层测试用的 `resolveBinding` 注入。生产启用仍要求中心整域认领与获准设备环境（A-04/C20 待验），失败时保持 `binding-unavailable`/无业务状态。
- 按阶段 C 独立复核完成 App 侧 C-06/C-07/C-08/C-09/C-10 整改：可信时间与信任锚先持久化成功才发布，原生平台请求绑定显式 boot/连接/任务代次并在响应采用前后复核；设置页主业务接入真实平台消费者（登记、登录、租约、独立 binding 校验、pinned `/mobile/v3` 握手、持久 scope 后才发布业务连接，登出/切换即断开）；单账号登出/切换先持久退役意图并立即围栏内存凭据，删除失败为可恢复错误且不复活旧会话；原生通知 scope 严格取自生产者载荷，先持久退役再取消展示与清记录，旧 PendingIntent 只打开外壳、Headless 旧任务不 proceed；缺实例成员与缺手机授权按中心结构化 `reason` 区分显示。见[公网平台契约](../../docs/shared/platform.md#mobilev3-握手与固定-owner)。
- 增加平台账号、独立 Tailnet HTTPS 传输、`mobile/v3` 握手和基于平台 scope 的通知退役。当前生产启用条件和设备验证要求见[生产准入与验收](../../docs/shared/platform.md#生产准入与验收)。
- 修复平台账号在真机/模拟器上完全不接线的问题：Hermes 没有 `crypto.subtle`，共享协议的默认 SHA-256 在计算设备钥指纹时抛错，被当作存储错误后静默停用平台账号（设置页无平台卡片）。改为可注入摘要，Android 接线层使用 `@noble/hashes` 的纯 JS SHA-256，与既有 Ed25519 验证路径一致；本机 Android 16 模拟器上 `init()` 与平台卡片恢复，失败登录不落任何凭据。

- 会话列表缓存、分页和新建会话预设按电脑、绑定与宿主启动实例隔离。忘记绑定会删掉该绑定的预设键，迟到写入不能把已忘记的键写回去。
- 握手在 bridge 广告 `account/context/v1` 时要求 `hello_ok.accountContext` 与本机 host、binding、device 和 authEpoch 一致。旧配对记录没有账号时保持可见，但下次连接必须重新配对后才能采用新账号。

## 0.6.5 · 2026-11-16 · versionCode 18

- 电脑配对与业务改为仅通过 App 内嵌 Tailscale 使用 mobile/v2；拒绝旧二维码、局域网和公网业务端点，移除 Gateway 连接、认证、在线查询、传输偏好、回退和额外 E2EE 握手。
- 首次升级清除旧电脑绑定、凭据、聊天草稿/阅读位置、会话缓存及远端手机控制授权，必须重新配对；本地助手、模型设置与项目目录元数据保留。迁移失败阻止业务启动，未完成副作用不向新绑定重放。
- APK 更新使用独立的 HTTPS 应用更新源和 SPKI 指纹，可在设置页编辑。升级只从当前或唯一旧更新来源保留公开 origin/指纹；不导入认证或配对身份。
- 构建：App/protocol/bridge 类型检查通过；App 全量 1853 项、protocol 82 项、Gateway 72 项、发布工具 58 项通过；bridge 全量 449 项中 448 项通过，唯一失败为既有 `device-sdk-prototype` 本机 DSH 未注册 executor（`TOOL_EXECUTOR_UNAVAILABLE`），与本轮无关。Android `:dsh-mobile-native:compileReleaseKotlin` 通过，Metro Android 打包 881 模块通过。
- 构建：`tools/release/module-release.mjs version app 0.6.5 --android-version-code 18 --write` 同步 package.json、app.json 与 `APP_VERSION_FALLBACK`；Expo prebuild 重新生成 Android 工程后，JDK 17 + Android SDK 37 的签名 Release 构建通过（10 分 54 秒）。aapt2 核对 `dev.dshmobile.app`、versionName `0.6.5` / versionCode `18`、minSdk 24、targetSdk 36；apksigner 验签通过，v2 签名、唯一签名者，证书 SHA-256 `8b57bfdadcca3036b7d380b4f8acc4e01e0d50f65af0c2aba072eca80d68ac26`，与原 Release 证书一致；`zipalign -c -P 16 4` 通过。APK `dsh-mobile-18.apk`，109346819 字节，SHA-256 `80c66fe4fd61a734cae31cc7f7aab0f98df24f11403a91c57c151d6a5d8eedc0`。
- 分发：离线更新清单 598 字节、SHA-256 `dad369c68d2e8c07eb32649ad3bca8b6b197ac2c00eff404f6d5eea2352f1e0e` 自验通过，网关从 vc17 激活到 vc18，未重启服务。固定 TLS SPKI `0EdLNe1wtrfaUVFmXm0fo_4A-E0vDHNVTeuIZhsda4o` 下公网清单逐字节一致，且 `verifyApkUpdate` 判定 vc17 可更新、vc18 `not-newer`；完整下载摘要/字节数一致，Range 0–1023 返回 206，旧 vc17 APK 返回 200，`/health` 200。有效期至 2027-02-14T11:40:02.276Z。手机尚未安装；源码提交 `f4671be` 已推送，不创建 tag。

## 0.6.4 · 2026-11-16 · versionCode 17

- 修复点击“连接网络”触发 Go `panic: no safe place found to store log state` 的原生进程崩溃：SDK 启动前验证私有日志状态与临时目录，继续关闭日志上传；目录不可写时返回启动错误。
- 记录原生网络会话未正常结束的状态，下一次启动停用自动恢复，避免保存的启用标记引发重复闪退；0.6.3 的旧启用标记同样需要手动恢复。网络进程被系统终止后也需再次点连接，电脑配对和网络登录凭据保留。普通启动错误停止自动重试。
- Android 36 x86_64 模拟器保留 0.6.3 崩溃数据覆盖升级，真实界面点击连接后进入 SDK“等待网络登录”；强制结束再启动不自动恢复，手动连接恢复到等待登录，2 项设备界面回归通过。Go 私有目录与 SDK 实际选址回归、9 项 JVM 回归、双 ABI AAR/16 KiB 检查及签名 Release APK 构建通过；未替代用户手机与真实网络授权验收。

## 0.6.3 · 2026-11-16 · versionCode 16

- 新增单 APK 用户态 Tailscale 开发原型：设置页提供网络登录、连接、暂停和退出，前台/Headless 共用进程级节点；私有 noBackup 状态与电脑绑定分离，不申请系统 VPN。通过受认证的本地 SOCKS 和现有 OkHttp 进入 tailnet，保留 bridge TLS pin/业务鉴权，不暴露 LocalAPI 或通用代理。
- 原生 HTTPS/WSS 按网络代次隔离连接池，暂停/退出取消在途与排队操作；补齐 Android/Node 请求 AbortSignal、关闭早于拨号及迟到结果围栏。Android 公开默认网络信息以租约/修订送入 SDK，原始接口信息、登录 URL、密钥与 SDK 日志不进入诊断。
- 构建新增锁定的 Go/Tailscale/gomobile、NDK 双 ABI AAR 流程及 16 KiB ELF 检查，接入现有 Android 构建入口；离线 Go、实际 OkHttp TLS/WSS 与 UI/传输回归分开验证。原型需新 APK，真实网页授权、两手机、Wi-Fi/蜂窝、Clash、锁屏与资源成本仍待设备验收；账号/权限实现继续后置。

- 配对与连接错误提示明确可使用局域网或 Tailscale 地址；详情偏好及诊断将 `lan` 显示为“主机连接”，避免误认为必须在同一局域网。内部传输值、诊断 schema 与 Gateway 路径保持原协议；该文案不判断 Tailscale 的 P2P/DERP 状态。真实手机网络、Clash/VPN 组合与后台恢复待配套 APK 验收。

## 0.6.2 · 2026-11-15 · versionCode 15

- 新建会话的第一条消息可以打开命令和技能列表。技能按所选工作区插入草稿，发送时调用；命令仍要等会话创建后才能执行。旧 bridge 仍要求 `skill/list` 带会话，需加载本次 bridge 源码后第一条消息前的技能列表才可用。
- 系统语音不可用时提供“打开语音输入设置”，没有该页面则打开应用商店搜索“语音识别”。原生识别改为枚举已安装的识别服务，不再只相信可能为空的系统默认项。
- 聊天离开底部时，用右侧轮次条按用户消息跳转，去掉遮挡正文的“回到底部”浮层；阅读位置恢复提示留在左上。
- 文件预览顶栏改为单行返回、标题和紧凑操作，不再使用一排大按钮。
- 构建：签名 Release 构建通过（18 分 47 秒，单 worker）。aapt 核对 `dev.dshmobile.app`、versionName `0.6.2` / versionCode `15`，成品包含 `RECORD_AUDIO` 与系统语音识别服务查询。APK `dsh-mobile-15.apk`，103101040 字节，SHA-256 `e8e946e60a52b99b4775b0e1595e39a034d55df8def82f81b59c88ec7f0e3bb8`。apksigner 验签通过，v2 签名、唯一签名者，证书 SHA-256 `8b57bfdadcca3036b7d380b4f8acc4e01e0d50f65af0c2aba072eca80d68ac26`，与原 Release 证书一致。
- 分发：离线更新清单自验及网关 stage/activate 通过，激活从 vc14 升至 vc15；公网清单与本地逐字节一致（654 字节，SHA-256 `5d13ca2b44398603c85d1cd4e53f8976ee42061cc6be4826613e82b32ee05d48`）。固定 TLS SPKI `0EdLNe1wtrfaUVFmXm0fo_4A-E0vDHNVTeuIZhsda4o` 下完整下载 APK 的摘要与字节数一致；Range 0–1023 返回 206 且内容一致，旧 vc14 APK 返回 200（103096592 字节），健康检查 200。有效期至 2027-02-13 10:33:59.894 UTC。网关未重启，不创建 tag，未在手机安装或验收。源码提交 `7b2f08f` 已推送。

## 0.6.1 · 2026-11-11 · versionCode 14

- 已读聊天历史加入按电脑/绑定/宿主启动/会话隔离的进程内有界 LRU 缓存，进入先预览再订阅最新状态，连续窗口保留已加载旧页；最新快照的记录、投影与流式基线仍权威，缺口/回退不复用旧前缀。修复迟到历史页或旧订阅帧污染新会话及加载状态的问题。
- 已有会话生成或执行工具时可切换权限，包括确认后切换完全权限；保留确认后的范围与状态复核，模型/新建草稿仍遵守原忙碌限制。bridge 源码已纳入本次提交，但运行中的电脑插件尚未替换或重启。
- 聊天顶栏收敛为返回、可伸缩标题/状态和紧凑占用菜单，导出、插件交互、重命名与完整上下文指标移至会话菜单，避免窄屏标题被挤压。
- 底部语音入口合并到模型/权限配置行；点击麦克风展开状态、简短联网说明和开始/完成/取消操作，权限永久拒绝时提供系统设置入口，日常输入不再被长说明占高。
- 修复首次麦克风权限弹窗触发 Activity pause 后语音请求被错误退役的问题。权限按请求绑定并等待前台恢复，真正后台、锁屏、取消、输入编辑与范围切换仍取消；识别前核对成品权限及系统服务，Android 12 起可使用系统设备端识别器，结果仍只填入草稿。真实语音服务和 ROM 行为待设备验收。
- 构建：签名 Release 构建通过（11 分 18 秒）。aapt2 核对 `dev.dshmobile.app`、versionName `0.6.1` / versionCode `14`，成品包含 `RECORD_AUDIO` 与系统语音识别服务查询。APK `dsh-mobile-14.apk`，103096592 字节，SHA-256 `d91be70fb7c23d6ad1ee7825ccb8c0d269ccae00c9a5630256a5dcec704b89cc`。apksigner 验签通过，v2 签名、唯一签名者，证书 SHA-256 `8b57bfdadcca3036b7d380b4f8acc4e01e0d50f65af0c2aba072eca80d68ac26`，与原 Release 证书一致。
- 分发：离线更新清单自验及网关 stage/activate 通过，激活从 vc13 升至 vc14；公网清单与本地逐字节一致（576 字节，SHA-256 `5a77f2b39fb636d32810f6e9b60e1caa20413cd8ec51fc7d420b62212b3251cf`）。固定 TLS SPKI `0EdLNe1wtrfaUVFmXm0fo_4A-E0vDHNVTeuIZhsda4o` 下完整下载 APK 的摘要与字节数一致；Range 0–1023 返回 206 且内容一致，旧 vc13 APK 返回 200（103089004 字节），健康检查 200。清单对 vc13 验签可更新，对 vc14 返回 `not-newer`。有效期至 2027-02-09 02:42:10.121 UTC。网关未重启，不创建 tag、不推送 Git，未在手机安装或验收。
- 自动化：版本元数据写入后 App 类型检查通过。功能全量 1834 项及语音权限门 15 项 JVM 测试在版本号变更前通过；bridge 全量 461 项中 460 项通过，既有 device-sdk 探针因本机 DSH 0.2.2-rc.1 缺少 composition executor 失败，与本次改动无关。本轮未重跑 protocol、Gateway 和发布工具全量。

## 0.6.0 · 2026-11-05 · versionCode 13

本节归档前两轮累计源码变更及第三阶段功能；构建与分发证据如下，手机安装和设备验收仍待用户执行。

- 构建：源码基线 `b2d9df7`（功能提交 `c08ca2b` 加权限修复），签名 Release 构建通过。aapt2 核对 `dev.dshmobile.app`、versionName `0.6.0` / versionCode `13`，成品包含 `RECORD_AUDIO` 与系统语音识别服务查询。APK `dsh-mobile-13.apk`，103089004 字节，SHA-256 `7f719ebce0f3cfc926ee3459417c6adb6459ceb8f6fc9aab603bbeec01aff4b9`；apksigner 验签通过，证书 SHA-256 `8b57bfdadcca3036b7d380b4f8acc4e01e0d50f65af0c2aba072eca80d68ac26`，与原 Release 证书一致。
- 自动化：App 全量 1801 项、protocol 80 项、bridge 458 项、Gateway 85 项、发布工具 58 项通过；App / bridge / Gateway 类型检查通过。宿主扩展在真实 DSH 模块副本的 10 项测试及 bridge 集成验证通过，未应用到运行中的宿主。原生逻辑 JVM 回归基线 156 项通过，最终原生实现另经 Release 编译验证；以上不代替 ROM、语音服务、前台复制与无障碍真机验收。

- 分发：离线更新清单自验及网关 stage/activate 通过，激活从 vc12 升至 vc13；公网清单与本地逐字节一致（613 字节，SHA-256 `36c66d78987a22b962c1794baf4dea4338d6e5eb719026607bf332e6645235d9`）。固定 TLS SPKI 下完整下载 APK 的摘要与字节数一致；Range 0–1023 返回 206 且内容一致，旧 vc12 APK 返回 200（102953840 字节），健康检查 200。网关未重启，不创建 tag、不推送 Git，未在手机安装或验收。

- 新增已有定时计划页：列表搜索、状态筛选、详情、分页投递历史和完整规则/时区编辑，支持确认暂停、恢复、立即运行和删除，不提供创建入口。写入绑定完整记录/状态 CAS，冲突刷新但保留编辑草稿；投递历史与运行 accepted 只证明原会话收件箱接收，不代表模型或工具完成，unknown 不自动重投。
- 聊天新增可信插件交互面板，支持文字、单选、多选及必填确认；仅执行电脑端可信 provider 注册的动作，原工具 metadata 继续只读。60 秒单次租约、3 秒 handler 和原始点击 3 秒效果期限分别执行；返回只限填入、复制、提示与刷新，不自动发送，不执行 URL、命令或 JavaScript。
- 计划与插件接口按可选能力协商，旧电脑端本地拒绝未提供的方法；换电脑/绑定/连接/会话或离开前台后旧交互结果失效，填入还需原草稿修订。真正计划暂停/恢复、立即运行及 CAS 删除依赖仅适用 DSH `0.2.1-rc.2` 的[仓库 Host 扩展](../../tools/host-extensions/schedule-v1/README.md)，当前运行中宿主未安装；原生复制需新 APK，无本阶段截图或设备实测结论。

- 聊天页和新会话草稿新增系统语音输入，主动点击才申请麦克风权限；识别服务可能联网，结果只追加到未改动的原草稿，由用户检查后发送。编辑、发送、切换、后台与取消隔离迟到结果；旧 APK/无识别服务明确降级，新原生能力及 ROM 行为待验收。Release APK 核验发现图片选择器的旧配置会移除合并后的录音权限，已修正 Expo 配置并防止增量 prebuild 保留该移除标记；运行时仍只在用户点击语音输入时申请授权。
- 手机任务管理新增单任务暂停/继续，带代次校验并在暂停时围栏原生执行、清除旧内容和待授权、释放界面租约。继续只向原 owner 发一次性续接凭据，复核期限/策略/连接且要求新观察，不自动重放副作用或离线技能；全局暂停仍终止任务，远端完整链路需新版 bridge。

- 本地诊断预览新增采集时的 LAN/网关路径、认证连接耗时、匹配心跳的应用往返耗时及固定回退原因；原生提供默认网络可用性和 API 29+ 本应用网络阻断读数，缺失保持未知。诊断格式升级为 schema 2，旧 APK 仍可预览但不能导出新格式；不增加探测请求、自动重连策略或内容日志，真实切网/ROM 待新 APK 验收。
- 聊天按电脑、绑定、连接代次和会话缓存历史展示行及工具分组，流式 chunk 不重复投影历史；结构变化仍重新计算，未改变行复用已有对象。新增回归覆盖历史替换、压缩、工具结果、结算及跨范围隔离；真机帧率和内存收益尚未测量。
- 节点点击/长按在派发前可选择最多四层内最近的合格可点击祖先，校验同窗口、授权应用、可见启用、目标中心及密码/编辑边界和提示区域；派发后失败或结果未知不改用其他节点或坐标重试。严格提交模式与动作核验保留，需新 APK，实际应用/ROM 待验收。

- 当前电脑认证连续失败 5 次后停止自动重试，后台连接也不会继续拨号。认证或重连时，状态卡片下方可终止连接；停止后该按钮变为重新连接。未选中的电脑不会跟着拨号。

## 0.5.7 · 2026-11-03 · versionCode 12

- 修复手机打开交付物时提示 `cached deliverable byte count does not match download`。缓存改名会等移动完成后再读取大小；分块写入改为完整字节写入，避免 Android 只落盘一部分。
- 发布：签名 Release APK `dsh-mobile-12.apk`，102953840 字节，SHA-256 `931d2ecb07a0de00652f8fef5fc25eba045c044e5b4999478efaffc80a03b620`。aapt2 读到 versionName 0.5.7 / versionCode 12，证书 SHA-256 `8b57bfdadcca3036b7d380b4f8acc4e01e0d50f65af0c2aba072eca80d68ac26`，与既有 release 证书一致。清单离线自验通过；网关 stage/activate 从 versionCode 11 激活到 12，未重启网关。公网清单与完整下载的摘要、字节数一致。`dsh-mobile-11.apk` 仍返回 HTTP 200，长度为 102952996。本轮只跑了交付物回归 20 项，没有重跑全量测试，也没有安装到真机。

## 0.5.6 · 2026-11-03 · versionCode 11

- 修复 0.5.5 连接已声明 `e2ee/v1` 的电脑端时握手失败。手机没有 `crypto.getRandomValues`，临时 X25519 私钥改为使用 `expo-crypto` 的 32 字节种子；没有该能力的旧电脑端仍走明文。
- 发布：签名 Release APK `dsh-mobile-11.apk`，102952996 字节，SHA-256 `668d4e73a29f36787864f537569ec4979f3951ecebbf37cce0c74303e86a68ce`。aapt2 读到 versionName 0.5.6 / versionCode 11，证书 SHA-256 `8b57bfdadcca3036b7d380b4f8acc4e01e0d50f65af0c2aba072eca80d68ac26`，与既有 release 证书一致。清单离线自验通过；网关 stage/activate 从 versionCode 10 激活到 11，未重启网关。公网清单与完整下载的摘要、字节数一致。`dsh-mobile-10.apk` 仍返回 HTTP 200，长度为 102948848。本轮没有重跑全量测试，也没有安装到真机。

## 0.5.5 · 2026-11-03 · versionCode 10

- 工具结果可显示只读卡片：仅接受有界文本、状态、键值和列表，按钮、图片、链接或未知结构整张回退为原文，不执行插件代码。
- 每台电脑可隐藏通知预览。隐藏后标题、正文和快捷按钮改为通用文案；锁屏通知始终使用通用文案，不展示命令或问题。
- 双方都声明 `e2ee/v1` 时，hello 之后的业务帧加密；任一方缺失保持明文，握手失败不降级。Gateway 仍可见外层路由、长度和身份。旧 APK 不声明该能力，已重启的电脑端保持明文。
- 文字草稿按电脑、绑定、工作区和已有会话加密保存在本机，返回或重启后恢复；设置份数、单份及总字节预算，附件重启后需重选。创建派发前持久保存保护状态，结果未知跨重启阻止普通重建；不自动恢复发送或上传。
- 聊天保存阅读消息锚点、工具组展开与跟随状态，阅读历史时提供新消息及回到最新入口；恢复最多自动加载三页，失效锚点明确反馈，不承诺像素位置一致。
- 已加载用户/助手正文支持引用到输入框及 Markdown 完整预览后由系统保存；明确未加载/截断内容，上限 1000 条或 512 KiB，不导出工具、思考、附件与会话身份元信息，不自动上传。旧 APK 可预览，保存需包含新原生方法。
- 发送准备期间锁定输入与附件操作并防重复点击；保存失败后恢复编辑，迟到的保存/发送结果不能影响其他电脑、绑定或会话。选择 Skill 和消息引用均接入文字草稿保存。
- 发布：签名 Release APK `dsh-mobile-10.apk`，102948848 字节，SHA-256 `0dc6b286cea04f4bf430ac1759891aa56d510dce0d8d17e9590b1a5917a46425`。aapt2 读到 versionName 0.5.5 / versionCode 10，证书 SHA-256 `8b57bfdadcca3036b7d380b4f8acc4e01e0d50f65af0c2aba072eca80d68ac26`，与既有 release 证书一致。清单离线自验通过；网关 stage/activate 从 versionCode 9 激活到 10，未重启网关。公网完整下载摘要与字节数一致。功能回归基线为版本元数据变更前的协议 66 项、bridge 379 项、App 1611 项；本轮没有重跑全量测试，也没有安装到真机。

## 0.5.4 · 2026-10-30 · versionCode 9

状态：签名构建、网关上传激活及公网完整 APK 下载校验已完成。本轮仅发布 App，bridge 仍为 0.1.0，Gateway 仍为 0.0.0；不创建 tag。验证基线为 `9a340b4` 加本次版本元数据与记录。

### 用户功能与修复

- 新增本地诊断包：设置页先生成摘要，再由 Android 系统选择保存位置导出 JSON；仅包含版本、系统开关、连接与任务计数及有限状态事件，不含电脑名称、标识、地址、凭据、聊天、屏幕、输入或原始日志，不上传。各来源超时/不可用分别表达，旧 APK 缺原生导出能力时明确提示；原生再次校验 schema 与字节预算后只写系统返回的单个 document URI。设备保存/取消流程待验收。
- 电脑详情新增后台设置向导：系统通知、后台限制与电池优化使用实际读数，未知不默认通过；小米 / Redmi / POCO 提供 HyperOS / MIUI 自启动与应用省电入口，其他品牌与通用路径提供文字说明。厂商开关保持“需手动核对”，打开设置不视为授权；候选页先检查可解析、导出、启用及权限，失败回退应用详情或标准设置，返回 App 后重新读取。
- 屏幕观察在共同原生出口统一脱敏，覆盖显式观察和动作后返回的新观察：密码/验证码控件与校验有效的身份证、银行卡文字以 `[REDACTED]` 输出，对应截图区域在缩放、编码和入库前覆盖；敏感扫描独立于输出节点与文字预算，扫描不完整或区域无法映射时保守遮罩文字并省略截图。内部输入回读与界面变化指纹继续使用真实节点。脱敏规则不是 OCR 或完整 DLP 保证。

- 手机 UI 动作新增有界异步核验：输入回读、启动应用目标核对，以及点击/长按/滚动/返回后的界面静稳与变化摘要；授权内可返回已登记的新无图观察供下一步使用，旧观察和截图引用在派发时退役，同一任务核验期间阻止并发 UI 步骤。核验结果与派发事实分别保存，超时、撤销和结果未知不自动重放；需新 APK，ROM/输入法真机待验收。
- 远端聊天正常流式 chunk 的界面状态约每 32 ms 合并发布一次，协议帧仍逐条校验；开始/结束、持久事件和重同步及时发布，电脑/会话/连接代次变化及销毁时清理旧调度，避免迟到状态覆盖新页面。
- RPC 增加本地等待队列预算与可选取消，总超时覆盖排队、请求 ID 准备、派发和响应；超限或取消清理本地资源，未派发请求不会迟到发送，派发后的失败保留结果未知语义。三个改进不新增线协议方法或 capability，不调整产品版本或发布。

- 已发送图片改为会话内缩略图，点击查看大图，支持加载占位、失败重试和 Android 返回关闭；图片按持久附件引用从电脑读取，重新进入会话及历史分页仍可加载，旧 bridge 缺能力时保留附件信息。
- 已发送文件以类型图标、扩展名徽标、文件名和大小组成卡片，区分 PDF、文档、表格、演示、代码、文本、压缩包及音视频；附件位于正文气泡上方，仅附件消息不显示空白气泡。
- 图片读取与缓存按电脑、绑定、会话和连接代次隔离，限制窗口/体积/像素/并发并校验完整 SHA-256；本轮需新 App 与新版 bridge 才启用历史图片，不调整版本、不构建 APK 或更新现有安装。

- 新增统一电脑管理：全部已配对电脑可长按六点手柄排序、独立控制快捷列表显示；首页顶部和侧边栏跟随同一顺序，偏好保存在当前手机，新配对默认显示并追加到末尾。隐藏不删除配对、不断连、不改变通知或后台设置，全部隐藏时保留管理入口。
- 首页电脑胶囊和侧边栏电脑行仅切换/重连，点击当前在线电脑不再进入设置或详情；从电脑管理点击行进入详情，复用本机备注名、连接信息、重试、重新配对及确认解除本机配对。电脑拖拽与实际持久化恢复仍需新 APK 真机验收。

- 电脑偏好采用精确绑定的局部持久化，避免连接时间更新覆盖备注或显示设置；保存顺序失败按最新配对集合恢复，旧配对/连接操作与过期确认不能重连、删除或断开替代电脑。

- 修复会话左侧六点手柄的长按拖拽：容忍手指抖动，滚动取消不再误开菜单；固定触摸所属会话与列表范围，支持变行高让位、边缘自动滚动和松手最终落点，切换电脑/工作区或卸载取消旧手势。
- 普通排序排除置顶块；松手立即显示落点并在保存期间防重复拖动。分页末尾先取得后续锚点，避免误移至整个工作区末尾；保存后失效旧列表请求/缓存并恢复已加载页数，防止旧顺序弹回或已加载行消失。实际 Android 手势仲裁仍需新 APK 真机验收。

- 新建会话先进入按电脑绑定和工作区隔离的本地草稿，首次发送才创建电脑端会话并应用模型、预设和权限；仅新建后返回不再留下空白记录。
- 首次创建成功后保留会话 ID 和发送草稿，配置/订阅/发送失败继续使用同一会话；创建在途或结果未知时阻止普通重建，只有用户明确确认“另开新会话”才开始新的创建意图。旧操作完成不会清空另一台电脑或另一份草稿的输入和附件。
- 配合新版 bridge 默认隐藏已确认的历史空白会话，列表、分页及工作区数量一致；无标题不等于空白，不自动删除已有数据。需构建新 App 并更新 bridge 才完整生效；本轮只发布 App，不更新 bridge。

- 命令与技能弹层改为两个带数量的分类页签，列表和搜索按当前分类展示，切换保留搜索词、重新打开恢复默认；增加执行与插入用途说明，分别保留不支持、失败、无匹配及禁用原因提示。

- 交付物预览参考 DSH 按扩展名选择离线查看器，支持 HTML 静态与隔离交互、Markdown、代码高亮/行号、图片/SVG、PDF 分页缩放和文字层，以及 XLSX/XLS/CSV/TSV 只读表格；可读文件支持源码切换，并保留系统应用打开原文件。
- HTML 直接相对 JS/CSS 和 Markdown 相对图片经可选 `file/resource` 分片读取；Office 经可选 `file/preview` 转 PDF，缺能力/转换失败/超限时降级。WebView 渲染阶段不暴露原生消息桥，所有查看器禁止外网与外部导航。
- 修复重新载入未绕过缓存、取消旧下载与新下载共用临时文件的竞争、磁盘长度未复核及页面/电脑/连接/查看模式变化后旧请求更新状态的问题；缓存按绑定隔离，忘记电脑使在途事务失效。
- 新增 WebView 原生依赖及可重建离线渲染资源，需构建新 APK。浏览器/单元验证与 Android 真机、实际宿主 Office 服务验收分别记录。

### 兼容与验收边界

- 本轮仅更新 App：诊断导出、ROM 向导和屏幕脱敏不新增 bridge/Gateway 方法或 capability。旧 APK 保留既有功能，缺原生导出或厂商导航时降级。屏幕脱敏需要新 APK 才生效，既有手机内容和已保存历史不会被追溯清理。
- 动作核验、流式合并和 RPC 本地队列同样只需新 App；动作后新观察沿用现有可扩展 result，旧 APK 继续显式 `ui.observe`。历史图片需要新版 bridge 的可选 `session/attachment`。
- 脱敏是同步节点/文本启发式，不含 OCR 或完整 DLP。真实小米 15 的通知、锁屏、Doze、切网、后台、诊断另存为、厂商设置跳转和屏幕像素遮罩仍待真机验收。

### 构建与网关分发证据

- 基线：`9a340b4` 加本次版本元数据与发布记录；Windows 本地 Release 构建。`pnpm build:app` 为 **BUILD SUCCESSFUL（10m 48s）**，`aapt dump badging` 确认 `versionName 0.5.4` / `versionCode 9`。
- `apksigner` 校验通过，签名证书 SHA-256 为 `8b57bfdadcca3036b7d380b4f8acc4e01e0d50f65af0c2aba072eca80d68ac26`，与上一版本保持一致。
- 产物 `dsh-mobile-9.apk`，大小 **102,728,480 B**，APK SHA-256 为 `94139f03bbef7e793e451a5e92b92621bbaa4505ce834188749c85e905904ec1`。
- 本轮 `pnpm typecheck:app` 与 `pnpm release:check app` 通过；功能回归以 `9a340b4` 上 `pnpm test:app` **1565/1565** 为基线，本次仅追加版本元数据与发布记录。
- 离线签名更新清单自验通过，清单 SHA-256 为 `749cdb86eccad6c593d06c191a6c9b4e9bc2345be8750c26bc8e4c5221b6494e`，有效期至 `2027-01-28T07:29:54.220Z`。
- 网关 `stage` → `activate` 返回 `ok: true`、`versionName: 0.5.4`、`versionCode: 9`、`previousVersionCode: 8`，产物大小与摘要匹配。原 vc8 APK 保留。
- 公网验证通过：TLS SPKI pin `0EdLNe1wtrfaUVFmXm0fo_4A-E0vDHNVTeuIZhsda4o`；更新清单与本地签名原文字节完全一致；按 vc8 验证清单签名成功，按 vc9 检查正常返回 `not-newer`。
- 公网完整 APK 下载为 **102,728,480 B**，SHA-256 与本地产物一致；Range 请求返回 **206**，前 1024 B 与本地相同。Gateway 健康检查为 `status: ok`、`uplinks: 2`、`links: 0`，未重启网关。
- 下载：[0.5.4 / vc9 APK](https://114.132.184.78:8443/v1/updates/apk/dsh-mobile-9.apk)；[签名更新清单](https://114.132.184.78:8443/v1/updates/apk/manifest)。本轮不创建 tag，未进行手机安装或真机验收。

## 0.5.3 · 2026-10-28 · versionCode 8

状态：签名构建、网关上传激活及公网完整 APK 下载校验已完成。包含 0.5.2 / vc7 之后的用户功能变化；本轮不创建 tag 或推送 Git。验证基线为 `4016cb1` 加本次已验证工作区，变更及证据纳入此次提交。

### 用户功能与修复

- 新增首期系统通知和按电脑独立的消息/后台开关，默认关闭；原生前台服务与 Headless JS 支持进程存活期的多电脑连接、心跳和重连，手动断开持久暂停，返回前台不擅自恢复。
- 通知覆盖主会话本轮终态、审批/提问及手机待授权；冷启动、跨电脑及离线延迟导航核对配对身份，可见会话抑制重复提醒，重连历史事件静默对账。完成提醒依赖可选 `notification/subscribe`，旧电脑端降级而不影响已有交互。
- 简单审批、短单选及已选择资源的安全本次授权提供快捷操作，仍复核权威状态和有效期，受理不冒充最终成功；复杂内容进入 App。查看/操作手机有原生持续提示和本地停止入口。
- 本期不含超级岛、MiPush 或进程回收后的独立投递；真实小米 15 的通知、锁屏、Doze、切网、省电及跨 App 控制提示仍待设备验收，不据单元测试宣称实达。

- 新增独立会话目标栏与详情：区分进行中、待恢复、已暂停、受阻、已完成及未知状态；支持暂停/恢复、编辑目标与轮数上限、确认清除。目标管理与停止回合分开，按可选能力降级为只读。
- 正确读取宿主嵌套 `goal` 投影并即时折叠目标事件，运行时 activation 单独读取；管理携带目标 ID/revision，跨电脑/连接/会话隔离，冲突刷新不自动重放，失败保留编辑草稿。

- 聊天页将活动与待发送队列合为一条入口；任务未完成时默认展开，全部完成后默认收起，手动展开/收起优先；长清单滚动上限收紧至 160dp。
- 队列消息增加铅笔编辑入口，支持多行修改、原位保存和取消编辑，保存失败保留草稿；仅确认过的纯文本消息开放编辑，等待确认、混合附件及缺少能力时禁用。编辑不改变消息身份与排队位置。
- 输入区发送箭头固定在最右侧，空内容时置灰、输入文字或添加附件后启用，清空后继续保留；停止/命令/快捷控制独立显示在左侧，避免发送入口随状态替换而难以发现。
- 输入区模型与权限改为同一紧凑行，保留独立选择和权限标识；首页用滑杆图标打开快捷控制，聊天页空输入运行时显示停止、空闲时显示命令图标，运行时增加可见发送模式入口。
- 手机授权总览有待处理时置顶数量及最多两条来源/目标/操作摘要，单条直达核对详情；删除空待办入口及重复界面说明。

- 任务进度卡改为列表图标、状态数量、状态圆点和展开箭头的截图样式，支持长文本换行与卡片内滚动，适配深浅主题并在切换会话时重置展开状态。

- 待发送队列改为紧凑消息卡，常驻「取消排队 / 立即发送」操作，删除标题与底部的冗余说明；缺少宿主队列能力时保留禁用按钮并给出更新提示。
- 队列忙态包含工具调用；取消与插话分别显示处理状态和错误，阻止重复提交，并隔离切换会话、电脑及重连后的旧操作结果。

- 手机授权改为总览、来源、分类资源列表与独立详情；列表支持搜索，现有长期范围准确回填，保存和撤销在详情完成。
- 相册、日历区分系统权限与来源授权，已授权、部分授权或无法再次申请时提供系统设置入口；从设置返回刷新实际状态，单项操作不再禁用整页。
- 屏幕能力不可用时区分系统版本与用户资料限制，避免统一显示“版本不支持”。

### 兼容与验收边界

- 主会话完成提醒需要电脑端 `notification/subscribe`；未提供时降级为既有审批/提问提醒，更新 App 不会自动安装或重启 bridge。会话目标管理按 `session/goal/get` / `session/goal/update` 能力开放。
- App 版本为 0.5.3 / versionCode 8，bridge 仍为 0.1.0，Gateway 仍为 0.0.0；版本更新、构建和网关投递分别核对，不据源码版本宣称手机已安装。
- 真实小米 15 的通知、锁屏、Doze、切网、后台和手机控制提示仍待真机验收；以下构建与网关分发证据不表示手机已安装或通过验收。

### 构建与网关分发证据

- 基线：`4016cb1` 加本次已验证工作区；Windows 本地 Release 构建。`pnpm build:app` 为 **BUILD SUCCESSFUL（4m45s）**，`aapt` 确认 `versionName 0.5.3` / `versionCode 8`。
- `apksigner` 校验通过，签名证书 SHA-256 为 `8b57bfdadcca3036b7d380b4f8acc4e01e0d50f65af0c2aba072eca80d68ac26`，与上一版本保持一致。
- 产物 `dsh-mobile-8.apk`，大小 **94,391,083 B**，APK SHA-256 为 `0fff53821039f1d71f660722ebc6f8b391f482b864cd97031834747975659412`。
- 本轮 `pnpm typecheck:app` 通过；`pnpm test:app` **1234/1234**、`pnpm test:release` **58/58**、版本检查 **4/4** 通过。
- 离线签名更新清单自验通过，清单 SHA-256 为 `2303d85fdc83b928eafcabfda7cacf3538c1d938cf434b6c4f390407f5047af6`，有效期至 `2027-01-26T14:31:35.497Z`。
- 既有上传工具完成网关 `stage` → `activate`，返回 `ok: true`、`versionName: 0.5.3`、`versionCode: 8`、`previousVersionCode: 7`，产物大小与摘要匹配。原 vc7 APK 保留。
- 公网验证通过：TLS SPKI 指纹核验成功，更新清单与本地签名原文字节完全一致；按 vc7 验证清单签名成功，按 vc8 检查正常返回 `not-newer`。
- 公网完整 APK 下载为 **94,391,083 B**，SHA-256 与上述本地产物一致；Range 请求返回 **206**，前 1024 B 与本地相同。Gateway 健康检查为 `status: ok`、`uplinks: 3`、`links: 0`，未重启网关。
- 下载：[0.5.3 / vc8 APK](https://114.132.184.78:8443/v1/updates/apk/dsh-mobile-8.apk)；[签名更新清单](https://114.132.184.78:8443/v1/updates/apk/manifest)。本轮源码和记录随此次提交，未创建 tag、未推送 Git，未进行手机安装或真机验收。

## 文档整理与既有源码基线（历史）

以下记录先前整理工作与当时已存在的功能，不列为 0.5.3 新增功能。

- 建立 App 独立 README、开发/使用/手机控制文档和版本管理命令。
- 将包版本对齐实际配置的 0.5.2 / versionCode 7；本次整理不增加产品版本或 Android 构建号。
- 版本更新同时处理 package.json、Expo 配置与 fallback；生成 Android 工程版本另行检查。

### 整理时的源码基线

以下为已有功能摘要，不据此补造历史发布 tag：

- LAN / Gateway 配对与连接、电脑/工作区切换、会话分页、聊天流式、审批和提问。
- 会话归档/置顶/排序、模型与预设、活动与后台任务、繁忙发送及队列交互。
- 附件发送、交付物文件读取与预览、APK 签名更新流程和安装入口。
- 本地助手、来源隔离的手机控制 v2、SAF 文件资源与无障碍控制。
- 当前黑白灰主题、品牌开屏与减少动态效果。

已实现与待设备验收的边界见[现状表](../../docs/shared/feature-matrix.md)。

## 发布记录

0.5.3 / vc8 的功能和本轮交付状态见上文；以下 0.5.2 / vc7 更新通道记录保持原时点证据，不据此补造 tag 或本次发布结果。

### 2026-10-27 · 0.5.2 / versionCode 7 更新通道发布（历史记录，无 tag）

旧在线更新流程下的实际发布记录，早于本规范；未创建 `app/v0.5.2` tag，也未形成仓库 commit，保留为历史证据。

- 版本：`0.5.2` / **versionCode 7**（上一版 `0.5.1` / vc6）。清单按「**严格更高** versionCode」判定，必须递增。
- 内容：vc6 之后累计的三条本地改动一并发布——
  - 输入框多行自适应：1 行长到 6 行上限（不超过视口 28%）后框内滚动，回车为换行、发送只用按钮；
  - 修复会话中无法返回首页：栈顶含子路由时静默 no-op、硬件返回键消费按键、跨会话在途
    `sending`/`controlsSaving` 残留、非字符串标签致 `ChatScreen` 渲染抛错（四条独立根因）；
  - 繁忙时排队发送与消息队列：`session/queue/update`（`edit|remove|steer`）+ 能力位
    `session/queue` + `inbox` 三态判别，老宿主自动隐藏改写入口；
  - 开屏尺寸/眨眼图层修复与 App 深浅主题；跨工作区显示「运行中 / 待审批」。
- 构建：`expo prebuild --platform android` 从 `app.json`（`0.5.2` / vc7）重新生成 `android/`，
  再 `:app:assembleRelease` **BUILD SUCCESSFUL（10m38s）** → **89.9 MB**（94,235,603 B）。
  `apksigner` 实测 `CN=DSH Mobile, OU=release`，SHA-256 `8b57bfda…68ac26` 与 release keystore 一致；
  沿用同一把 key，可原地覆盖升级，无需卸载重装、不需重新配对。
- 发布：`tools/release/publish.mjs`（`aapt2` 读真实 versionCode + sha256 + 离线 Ed25519 签名，
  自验 OK，产物 `dsh-mobile-7.apk` / sha256 `b6ec280b9cee2194…a845aa57f`）→ 网关 loopback 管理面
  `stage` → `activate`（`previousVersionCode: 6`）。网关上的 `manifest` 与本地签名原文**逐字节一致**
  （`92c7623eb4bb4295…`），公网 `/v1/updates/apk/manifest` 已返回 vc7 / 0.5.2，
  产物可下载（`content-length` 与清单一致，`application/vnd.android.package-archive`），
  网关 `/health` 为 `uplinks:3`。
- 手机操作：设置 → 应用更新 → 检查更新 → 下载 → 系统安装器确认 → 覆盖安装。

当前源码版本已更新为 `0.5.3` / vc8；以上 `0.5.2` / vc7 的历史发布证据保持原样。本轮交付状态见上文，后续 tag 发布按[独立发布规范](../../docs/releases.md)执行。
