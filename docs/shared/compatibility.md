# 模块兼容与依赖规则

## 首页与工作区扩展

| 对端 | 开发树行为 |
| --- | --- |
| 旧 Bridge 或无 Timeline 的会话 | 保留获权的待办、会话和运行状态。缺少轻量摘要时不推算百分比。没有管理能力时仍可切换和搜索 |
| 开发版 Bridge 与标准 RC1 | 满足独占权限时可核对已知成员和保护原因。索引不保证完整，写入队列不提供条件版本和原操作回执，新增排序、改名、移除和归档写入均关闭 |
| 带受保护管理服务的宿主 | 仅开放提供者支持并已协商的动作。先核对[宿主契约](../bridge/development.md#首页进度和工作区管理)。隔离夹具通过不能作为实装依据 |
| 托管 Bot | 每个 Bot 单独核对授权与能力，部分可用时只列实际读取的事项。个人直连、共享实例和 Bot 通道不获得工作区管理权 |
| 个人工作台 | 保留单会话直达。「全部任务」只读原绑定目录的运行标记和逐会话获准的待办。缺少时间线、暂停和成果全集时标记部分可用，保持与托管账号隔离 |

升级不修改线协议版本和旧方法语义。降级前停发新写、保留原批次账本及状态读取，核清待核实操作。不要恢复旧注册表、旧授权或重放请求。

## 工作台代码评审兼容性

CET-086 一期通过可选能力位 `forge/review/v1` 协商，不升级 `/mobile/v3` 协议版本。Bridge 对 `ctx.forge` 与 `ctx.forgeSession` 采用运行时懒探测（不写入 `inject`），未启用 `forge-bundle` 的 DSH 实例正常加载且不宣告该能力。

| 连接组合 | 行为与降级 |
| --- | --- |
| 独占所有者连接支持 `forge/review/v1` 的新版 Bridge | 首页展示「正在执行 / 代码评审」双看板与底部轮播圆点，支持通栏评审列表、PR/MR 详情、单文件 Diff 审查及会话双向关联 |
| 连接旧 Bridge、未开启 Forge 的宿主或共享实例 | Bridge 不宣告 `forge/review/v1`（共享端调用 `forge/*` 直接返回 `permission/denied`）；App 自动隐藏右屏「代码评审」看板与轮播圆点，仅保留「正在执行」单卡 |
| 旧 App 连接新版 Bridge | 忽略新增可选能力位，沿用原有首页与会话列表行为，无破坏性影响 |

## 工作台交互式终端兼容性

CET-085 在托管 `/mobile/v3` 通过可选能力位 `terminal/v1` 协商，在个人直连 `/personal/workbench/v1` 通过方法名协商，不升级线协议版本。Bridge 对 `terminalController`、`typertGateway` 与 `connection` 采用运行时懒探测（不写入 `inject`），未加载终端插件的 DSH 宿主可正常启动并自动隐藏该能力。

| 连接组合 | 行为与降级 |
| --- | --- |
| 独占所有者（或已授权个人直连会话）连接支持 `terminal/v1` 的新版 Bridge | 会话右上角工具栏显示「终端」入口，支持多标签、Shell 选择、Agent 终端观察/接管/归还及本机终端样式切换 |
| 连接旧 Bridge、未挂载终端插件的宿主或共享实例 | Bridge 不宣告 `terminal/v1`（共享或非所有者调用返回 `permission/denied`）；App 自动隐藏会话内终端入口 |
| 旧 App 连接新版 Bridge | 忽略新增可选能力位，既有会话聊天与审批流程不受影响 |

## 个人入口与托管共存

CET-078 仍在工作树内开发。当前发行版的版本号不代表包含下列新入口。核实实际安装来源、构建提交、Android 签名和载入的插件产物，参见[验证范围](feature-matrix.md#cet-078-个人直连)。

| 组合 | 行为与回退 |
| --- | --- |
| 已有合法托管登录覆盖更新 | 优先核对原平台来源、信任、登录和设备公钥。空预设或预设变化不能清掉原配置。密存异常、未完成退役与新装分开处理。托管失联、404、503 或签名错误不触发个人连接 |
| 旧登录自然过期或退出中断 | 只有旧登录能证明来源时，按原设备保留未激活索引。先记录退役意图再清理登录和授权。重启后只恢复原平台入口，不恢复已过期的登录。原密钥丢失、记录冲突或解析歧义时保留原数据并停止 |
| 个人方式更新 | [手动查看发行页](../app/usage.md#个人方式手动更新-app)，核对包名、同签名和更高构建号。未核实发布方提供可覆盖的直连 APK 时保留原版。托管模式沿用原平台的签名清单与安装流程 |
| 新 App 与旧目标 | 沿用原托管工作台和 Bot。缺少个人监听、方法或本机设置时无法个人配对，不恢复 v2，不以升级豁免绕过宿主版本约束 |
| 旧 App 与新目标 | 原平台协议和默认启动参数保留。新入口需要相应手机实现和显式本机开启。存量账号和节点不迁入个人目录 |
| 个人工作台待办查证 | 沿用 `personal/operation/get` 和现有回执字段，不升级协议或迁移数据库。只在原始关联仍可证明时补记迟到的审批或答复。旧目标可能一直返回已受理，请到原电脑核实 |
| 停用和切换 | 关闭监听保留授权。撤销指定绑定后旧连接失效。切换不等于退出平台，原任务可能继续。回退前先核对待查操作并关闭个人监听。禁止卸载清数据或把旧备份直接覆盖当前授权库 |

## 网页管理台兼容性

本轮改动由 Gateway 同时提供 HTML、脚本与[管理回执](platform.md#网页管理台回执)。保留原管理深链、Web JSON、App 持钥证明以及 Bridge 和 Bot 的原有同步契约。新增[研发环境回执](platform.md#个人研发环境)复用现有两类能力，不改变端侧计划、初始化执行条件或授权代次。无需数据库版本迁移。旧 Webhook 行继续区分未设置和显式关闭。

管理员读取 Bot 节点及账号时，响应增加策略有效期、授权与群数量、审核修订、历史数量及单项回执等[摘要字段](platform.md#网页管理台回执)。自行对接管理接口的严格解析器需允许这些字段。旧服务未提供的摘要按未知处理，不能据此推断无历史、无影响或已经应用。

更换 Gateway 进程、回退或切换登录后请重开网页，重新读取目标和修订，重新生成通知预览。未决操作先核对原号。旧网页的换钥批准、通知保存和 NAS 修改可能缺少新版核对字段，须重新审阅。保留现有数据库、发布文件、见证和端侧状态。持久冻结和未知升级锁不会因重开页面解除。Bridge 更新依然由本机确认，Gateway 升级页只读。

## 升级中心兼容性

Bot 与 Mac 的回环连接可附带未消费票据和活动流的会话快照，手机连接协议保持不变。旧守护进程缺报时，节点不会仅凭票据到期就判定已空闲。升级前请确认已关闭观看并核对[忙闲状态](../bot/mac-computer.md#31-典型交互生命周期)。外置连接器密钥须按[恢复点要求](../../deploy/bot-runtime/README.md#节点停写恢复点)核验，旧清单仅有默认文件摘要时无法验证新增的外置角色。

[Bridge 本机确认更新](../bridge/development.md#原生市场安装与升级)保留 `mobile/v3`、发布清单 v1 和原授权域。DSH 原生 Git 更新要求旧来源和新目标使用同一仓库目录、完整提交及递增版本。首次从本地链接切换需单独处理。未启用热更新时须重启再核对实际版本。管理员查询的 Bridge 实例增加版本登记时间 `lastReportedAt`，旧响应缺失时按未知处理。

先部署支持四产品目录的 Gateway，再更新 Bridge 和 Bot Runtime。旧节点继续使用原有注册、轮询、ACK 和业务协议。独立观测可缺失，缺报、过期、未授权和离线都不能推断节点空闲或可执行升级。Bridge 当前只比较精确 DSH 版本。Bot 未提供统一数据库版本时保留未知。安装树或构建摘要不能直接等同于分发包或 OCI 摘要。App 的签名域和递增构建号保持原规则。[目录切换与恢复限制](../gateway/operations.md#升级中心和离线登记)

- 升级控制面后核对 `bot` 域可用 leaf 的 `bot-upgrade-intent` 用途。[信任规划器](../../packages/gateway/src/trust-authority.ts)在旧钥缺少新增用途时发布新 `kid`，保留旧描述符。旧 Gateway 或未启用控制的 Bot 节点仅沿用原业务和可用观测。
- 首次从本地 `build` 接入必须人工建立可回退基线。停写备份、验证恢复点并保留旧部署，在原项目与卷上切换到已验签、带 `io.cetus.upgrade-gate=v1` 且按 OCI digest 固定的镜像，按[宿主机代理指南](../../deploy/bot-runtime/README.md#宿主机升级代理)加入控制覆盖，保留已有覆盖顺序。先核对运行容器、配置、数据与健康，再审批代理。不能把本机镜像 ID 或 JS 摘要改写成 Registry 引用。旧镜像没有隔离与排空能力，无法通过远程升级完成这一步。
- 预检要求代理与节点均在 60 秒新鲜期内、版本与 JS 摘要一致、节点健康且 `busy: false`，同时具备 `upgrade/v1/drain` 和 `upgrade/v1/bot-host-agent`。清单协议须一致，要求的业务能力均已提供，已确认的 `databaseVersion` 不低于 `minDatabaseVersion`。当前[存储基线](../bot/architecture.md#节点升级观测)为 `1`，未知或不足时阻断。只接受更高 `X.Y.Z` 和不同 digest，禁止通过同版重建或降版绕过预检。
- 仅允许在放量前对明确的拉取失败、启动失败或隔离探活超时使用核验过的恢复点自动回退。放量后由运维核查新增写入、外部副作用和数据兼容性，再决定受控恢复方式。切换结果未知时先按原操作[人工结案](../gateway/operations.md#unknown-人工核查与结案)。

## 独立本地审核的升级与回退

1. 依次升级协议、Gateway、Bot Runtime 和 App。首次替换旧镜像前排空任务、备份实际卷和配置，复用原节点、密钥、Compose 项目与覆盖，保持单写者。验证会话、记忆、授权、待办和历史，再按[部署手册](../../deploy/bot-runtime/README.md#独立本地审核模型)增量接入。后续加装、换模或卸载不需要改动兼容容器。新旧手机按[协商结果](protocol.md#浏览器审批与任务信任)读写。
2. 优先在[管理台](../gateway/operations.md#独立本地审核)关闭并等待该节点的应用回执，核实无新调用。节点离线时可先在宿主停用审核进程，仍须等策略同步。核对在途和未知结果，禁止重放。仅退模型可改回仍保留的旧候选，等回执后退役新候选。
3. 若须退回 CET-057 程序，先停写、确认无待办或在途回合，保留最新完整数据和原始偏好备份。在私有目录对停写账本执行 `node deploy/bot-runtime/review-downgrade.mjs <源账本> <全新目标路径>`。仅使用成功导出的[兼容副本](../../deploy/bot-runtime/review-downgrade.mjs)。工具检查关闭策略，`node` 回到逐次确认，`current` 和 `selected` 转成等价旧结构，变更项推进修订。历史保留决定、执行与审计，移除旧端不能解析的归因。旧签名缓存整体失效，保留修订和游标，不修改签名内容。
4. 保持新版 Gateway，在隔离副本核验旧版能读库和历史，以旧能力重新登记并取得兼容的新签名策略，核查待投递和对账无新字段。确认停写期间没有新增业务数据再按单写者流程切换。不得混用原库的 WAL 与导出库。无法证明兼容时保留新版并关功能，禁止覆盖线上账本或恢复旧业务快照。

## 新版私聊的升级与回退

私聊 V3 沿用现有构建和本机开关。配套编译共享协议、Bridge、Bot Runtime 和 App。逐项核对[私聊委托扩展](protocol.md#私聊委托扩展)的显式标志。旧节点只有原审批与单项派发时，隐藏改稿、整组授权及聊天偏好入口。旧插件无法提供本轮任务树证据时，保留原回执和手动核实，隐藏未经证明的比例，阻止依赖自动放行。回退前先核实未结请求，撤回不再需要的等待授权。不要把新计划拆成旧端单项重发。

浏览器审批升级时先让节点与 App 支持[可选能力](protocol.md#浏览器审批与任务信任)，再配套更新 Mac 守护进程。原设置表添加可空列，旧记录默认逐次确认，旧端修改电脑开关或命令策略不覆盖浏览器偏好。仅在节点明确配置 `privateChat.autoReview: "enforce"` 后才可能自动决定。回退为 `"shadow"` 保留建议，设为 `false` 停止协商。已保存的智能偏好在重新开放后仍适用于新任务，需长期关闭时一并切回「每次确认」。降级到不识别该字段的节点前移除配置键。先核对未结执行结果，不重放授权或工具调用。

先更新共享协议及网关，再更新节点和 App。节点 `privateChat` 相关能力及 App[本机设置](../app/development.md#新版私聊开关)默认开启，可用显式 `accountIds` 名单、`false` 或构建变量关闭。两端只协商记录时不显示新卡或提交决定。旧节点、旧 App 和缺标志连接沿用原现场流程，群聊和 DSH 原审批不迁移。网关未确认能力时使用已授权的 Bot 连接补读。

新旧客户端同时在线时按发起回合分流。旧端或仅记录端发起的现场确认，在已协商[旧现场标记](protocol.md#私聊记录与审批)的新端可按原题处理。旧节点没有标记能力时，不以新卡列表为空推断存在旧卡。新端发起的现场审批仍受节点完整性检查，旧响应不能绕过。

回退先停新增独立移交，保留能解密和查证的节点、密钥、原两库及支持审批的客户端。清点未决定、已领取与待核实项，经查证后再关闭审批和记录、切回原屏。降级前停写并成对备份，保留已发未结的受限对账表，避免单库回滚恢复旧执行权。旧客户端无法处理独立待办。不可删除账本或以旧审批重建待办。

清理中断后先保留原消息库与账本。恢复需核实消息库文件身份，不能把替换或新建的空库当成删除成功。旧版只留下清理标志而缺少原始证据时，原题保持受限，可在核实原库后重新发起清理。不要手工删除限制标志。

## 私聊快捷操作的升级与回退

在已支持私聊记录的节点上，快捷操作与[节点配置](../../deploy/bot-runtime/README.md#私聊快捷操作)及 App「设置 → Bot 私聊」均默认开启，可分别关闭。沿用 `/bot/v1`。原 `thread-suggest` 仍按自身能力处理，历史和终帧不承载可执行按钮。

| 连接组合 | 可用范围 |
| --- | --- |
| 旧 App 或任一 App 开关关闭，连接新节点 | 不提议动作能力，不调用动作接口，原记录与审批按各自协商结果工作。 |
| 新 App 连接旧节点、仅回显能力名或缺少记录能力 | 保留原聊天和换题建议，不根据文字补出按钮。 |
| 双端完成[动作协商](protocol.md#私聊快捷操作)，未协商审批 | 按实际数据源开放查询、简报和计划，隐藏保存。 |
| 同时协商审批 | 仍须独立核实原议题允许评论及节点支持独立待办。电脑调度能力不会开启快捷派发。 |

回退前先停止新增点击，按原请求号查清在途操作，核对已建立的审批卡和执行记录。再单独关闭 `privateChat.replyActions` 并重新连接，保留记录和审批能力。关闭按钮不会取消已有待办或撤回已发评论。未核清的项保留原账本和支持查证的版本，禁止回滚数据库后重发。

## 任务话题升级与回退

P6 计划扩展 `bot/v1/coord-plan` 默认关闭。升级顺序为共享协议、Bot Runtime/Bridge、App，首次连接只核对能力位和 `context.coordPlan`。`dshDispatch.coordMaxConcurrent` 默认 2，限制为 1～8。旧节点、未授权账号、离线目标、能力回显不完整或计划解析失败时降级到 P5 原话题只读投影，不发送计划、领取或取消请求。开启前在停写副本验证环路拒绝、同资源串行、部分结果和重启后未知状态。

回退时先冻结未发事项，逐项处理已发项的原停止流程，保留 `coord_plan_item`、资源认领和 operation 去重记录。结果未知时只查证原请求，不用旧备份覆盖新请求，不因回退自动重派。`coordPlan` 可关闭而保留 `coordView` 和任务话题读取，旧 App 继续使用既有 P5 方法。

先停写并一致备份节点账本和消息库及各自日志。在有数据的副本上验证升级、回退和再次升级。新版追加任务话题记录，旧历史不补建。升级节点与手机，确认 [协商标记](protocol.md#任务话题与跨话题只读查询) 后启用。节点的 `dshDispatch.enabled`、`coordView` 及 Bot 本身的电脑连接和有效主机授权是前提，首次启用连接后重新连接以协商。旧端只用原入口。

| `dshDispatch` 选项 | 默认与行为 |
| --- | --- |
| `coordTopics` | 默认关闭。开启任务话题读取、管理和跨话题查询。 |
| `autoCreateTopics` | 默认关闭。仅在协商后为明确需要多轮跟进且首次可信登记的目标建话题。 |
| `autoArchiveTopics` | 默认关闭。先用合成终态验证只读候选，再开启写入。 |
| `topicArchiveDays` | 正整数。按[产品设计](../开发设计/Cetus-Bot-聊天体验升级与个人总协调者.md#p5任务话题与归档)建议，初值 7 天。 |

仅对自动任务话题，在有效授权连接上从全部事项可信完成和最近有效跟进中较晚时刻起算。主话题、普通聊天、置顶、执行中、待办、未决失败、待核实和缺少证据均跳过。单轮结束、工具退出、子代理结束、静默或受理均不足以触发归档。现有生产适配器没有通用整体终态，缺少该证据时话题保持原状。

回退时分别关闭自动创建和自动归档，保留 `coordTopics` 可继续查看与手动恢复。再关闭 `coordTopics` 或回退旧节点时保留数据表与去重记录，旧版只读原有协调记录，重新升级后再核权。按下节处理独立待办和在途命令。不要用旧备份覆盖新请求。

## 工作查证的兼容与回退

配套节点和 App 默认协商[托管私聊的只读调度](../../deploy/bot-runtime/README.md#托管私聊的只读调度)，无需配置试用名单。升级前请核对原 `readToolTrial.botIds` 之外的 Bot 已有的服务和电脑授权。旧名单不再限制可用 Bot，显式停用和原模型、接口限制继续生效。`privateChat.accountIds` 仍限制私聊记录及其依赖能力。

| 连接组合 | 可用范围 |
| --- | --- |
| 旧 App 未提议扩展，或新 App 连接旧节点 | 按双方实际协商保留聊天、原权限下的快查、审批和原号核对。未协商的扩展不发请求、事件或额外上下文字段。 |
| 仅回显能力名、缺少话题或缺 `workLookup: true` | 不发送 `bot/work/lookup`、`workContext` 或临时事件。节点在普通回合前拒绝未协商的扩展参数，手机丢弃意外临时帧。 |
| 仅有服务授权 | `workLookup` 可以为 `true`，日历、邮件和已确认的 GitLab 项目按各自权限读取。无派发权限时不开放电脑查询、原卡跳转或跟进。 |
| 已有电脑授权 | 查电脑任务还需派发、协调视图和目标主机授权。跨题另需 `coordTopics`，跟进另需任务推送和原题订阅。 |

[GitLab 项目查证](protocol.md#工作查证只读契约)另核 `bot/v1/gitlab-project-read`。旧端或只回显能力名而没有有效上下文时不显示范围设置，不发扩展动作和变更通知。既有实例无范围，须本人确认后才加入只读目录。退出前可在新版撤销项目范围，停用时保留加密连接、原审批和防重记录。`project_read_receipts` 为节点本地附属表，旧版本不消费，不回填历史数字。重连不恢复临时正文。旧配置中的其他业务接口仍按各自权限运行。

[原入口](protocol.md#本人待办和原入口)按连接附加协商。缺手机或节点能力时保留原业务卡，缺 Bridge 明细扩展时不索取新版证明，不由空记录推断没有待办。重启会丢失受限预览的内存复核依据，旧卡不能继续提交。先用当前版本取消剩余受限预览，核实已认领和未知项，再停用、断开重连或回退。保留原库、来源绑定、独立计划项和防重记录，禁止交给不识别受限标记的旧节点处理未决卡。

[原号清单](protocol.md#工作查证只读契约)须由节点及 Bridge 共同接受，旧端仍可按原权限查原请求。原号缺发送时环境、旧步骤缺文件关联、旧回执缺实际成功时间时，不回填清单、版本或完成日期。节点在原私聊库另存 `private_deliveries`，Bridge 在原观察库另存 `dispatch_work_scopes`。回退时保留原库和附属表，先核对在途及未知请求，旧版本不提供新证据。遇到文件版本变化或旧游标失效，重新发起读取，禁止重发原动作。

[技术详情](protocol.md#按需技术详情)与工作查证、跟进、审批和快捷操作分别协商。旧 App 不提议时节点不返回 `toolTrace`。旧节点、仅回显能力名、缺少私聊记录或未获权时，手机不发送详情请求。没有多调用能力时仍按原策略依次读取。不得用普通消息、订阅、重跑或扩大来源补足详情。

### 关闭、降级与恢复

1. **核实在途状态。** 沿用[原审批和交接](../bot/architecture.md#原审批与操作交接)，按原绑定、指令和期限核对卡片。旧记录仅有通用步骤名称时无法还原实际调用。保留原始回执、原审批、待办和原请求号，未知结果只查原号。不得清账、补写终态或重发。
2. **节点关停。** 设置 `readToolTrial.enabled: false`，重启节点并重连，停用工作查证、只读调度、扩展跟进和技术详情。删除该配置会恢复默认启用。只停详情可设 `privateChat.toolTrace: false`。只停跟进可设 `readToolTrial.workFollow: false`，节点停用扩展观察并撤销尚有效的扩展通知。普通配置派发、个人队列与受管任务保持原回执语义。
3. **手机独立回退。** 以 `EXPO_PUBLIC_CETUS_WORK_LOOKUP=0` 或 `EXPO_PUBLIC_CETUS_TOOL_TRACE=0` [重新构建](../app/development.md#原话题与跨话题跟进)并重连，分别关闭查证或详情。关闭查证后本题沿用旧快捷查询及聊天。跨 Bot 查询在关闭、未协商或无法核权时就地提示，不向当前 Bot 补发。断开时丢弃临时视图和短引用。只失去跨题能力时废弃跨题请求、原序和游标，保留仍获权的本题读取。
4. **版本回退。** 在新版关停并核对通知、未决项和原号后，按目标版本支持的格式准备配置。旧版不识别的 `toolTrace`、`workFollow`、`toolModels` 或 `supportsTools` 须移除。需要保留明确拒绝时，在支持 `readToolTrial` 的旧节点上使用 `{"readToolTrial":{"enabled":false}}`。保留原库和防重记录，重新升级后再恢复模型限制、核权和协商。恢复跟进须本人重新提出，旧事件不补发。

## 异步跟进的启用与回退

原协调库可直接重开。清空保护新增 `coord_erasing`、`coord_probe`、`coord_revoke` 三张表。回退前先结束清空操作，确认在途请求并处理待撤销提醒。旧节点忽略这些表，回到新版后在原有效期内继续只读查证和重试撤销。回退期间应暂停清空有在途任务的话题，旧节点不能补建丢失的关联。

升级前在停写副本验证 SQLite 重开与旧版读取，保留主库和配套日志。节点在原库追加协调、独立确认与投递表。Bridge 使用独立观察库。`dshDispatch.coordView` 和 `taskPush` 默认随派发启用，显式 `false` 仍有效。任务推送依赖协调视图和双方协商。`pendingDispatch` 仍默认关闭，旧手机或旧节点保留同步确认。旧主机、未透传发现头的中继、缺少稳定基线的请求只能显示最近回执。旧通知端沿用原种类。

回退前先停止新派发，保持新节点在线，让未决项由本人决定或过期，必要时关闭对应 Bot 的电脑调度使其作废。关闭 `pendingDispatch` 后不再分离。已认领项只按原请求对账，未知项留在原工作台查证。随后停 `taskPush` 和 `coordView`，保留原表、去重记录与历史。旧版不得消费独立待办，也不要用早期备份覆盖在途记录。

## 个人工作台兼容性

个人模式按[工作台宿主版本](#工作台宿主版本与升级)配套升级 Bridge、Bot 节点与 App。缺少协商位时隐藏入口。旧通道不会自动获得新权限，个人操作失败后禁止切回旧写方法。Web 面板依赖主机提供所有者专用的 `connection.fetch` 路由。升级或回退前暂停队列、核对已尝试的消息及新会话，并在停写状态下一致备份节点账本和宿主 `personal-host.sqlite`。旧版无法消费个人队列。保留独立去重证据，避免单边回滚后重复派发。

## 任务证据升级与回退

队列清理收紧后，额外内容块、重复入队或位置变化会保留待核输入。回退旧版前冻结相关自动路径并核清队列，避免误删。文件记录核对只供内部诊断，不新增线协议、表或授权。

宿主停止诊断使用 `cordis_task_stops`，命令日志的可选绑定决定使用 `task_bind_decisions_v1`，私有暂存目录内的附件关联使用独立 SQLite 表 `input_v1`。首次打开按需建表，重复打开保留原记录。升级前停写并对各库及日志做一致快照。并发打开须遵循数据库事务和暂存目录独占约束，冲突、建表失败或证据损坏时停止相关写入，保留原库供核验。旧数据缺少证据时保持未知，不从空目录或缺失会话推断未执行。

字节过期清理与命令证据保留分别处理。旧版本无法识别新增决定及诊断，禁止新旧进程混写。降级前核清未决命令、本人回合、后代和占用，停止相关入口，保存升级后增量。只在无新受理或已完成对账的前提下恢复一致快照。单独回退代码不能撤销已创建的会话或恢复已清理的附件。

状态：当前维护。适用于仓库中各产品的升级、协商与交付。版本和命令见[独立发布规范](../releases.md)。

[受管任务](protocol.md#受管任务协议)要求独立协商。节点内的原命令查证复用已有命令和在途查询记录，独立只读查询按能力增量协商。新意图同时在节点任务记录中保存原命令元数据。旧库有意图但无对应元数据时阻断相关历史操作，不能自动补录、清空或重发。隔离宿主的旧提交记录若缺少独立坐标摘要，同样拒绝查证和重新受理。本地旧回执若已有排队或更高进度、回合或序号，却没有 `progressDigest`，读取时拒绝，不推测原进度。节点新增 `task_binding_proofs`，对未采用且没有独立摘要的旧绑定，须查证原命令才能采用。新旧节点不能混用在途保护。旧节点不识别绑定查证保护，降级前须停止受管写入并核对未结记录。旧节点仅回显能力名时沿用普通聊天。节点旧库原有限制继续生效，其他任务引入归属不明的限制需要本人重新确认，详见[安全说明](security.md)。普通平台保持 v24，显式受管登记后必须使用能读取 v25 的 Gateway，详见[运维说明](../gateway/operations.md)。

## 私聊目标选择的升级与回退

先更新共享协议和节点，再更新手机。`dshDispatch.executionTargets` 默认关闭。新手机遇旧节点即使回显能力名，缺显式 `routeOptions: true` 也不发候选请求。新节点遇旧手机不提供候选界面，允许原路径文字指定、原确认及关联查看。旧 Bridge 缺少完整目录或目标证据时停止并澄清。Gateway 不增加方法或权限。

回退前先核实已发请求，拒绝或等候原预览失效。关闭上述开关后，下一次连接使用逐步读取和原有入口，授权、目标与材料复核仍执行。短期引用随连接或回合失效，节点重启无需迁移候选表，不能恢复确认或重放写入。详见[线协议](protocol.md#私聊目标选择)。

## 受管任务的可选扩展与回退

旧任务缺 `commandHead` 时保留展示，禁止推测顺序、补造摘要或降级写入。宿主保留 `cordis_task_prefixes` 与原命令观察表。旧 `.tree` 与新 `.v2.tree` 占用记录不能混读，升级或回退前须用原版本核实并排空跟踪行。无法核实时冻结并保留原版本和账本。

旧节点可能回显陌生能力名。缺少显式标记时，继续使用原详情窗口，证据无法补全的原文保持锁定。旧 App 不请求长任务证据，节点不添加新字段。此扩展不修改 Bridge 命令通道，也不启用任务写入。见[受管任务协议](protocol.md#受管任务协议)。

仅隔离验证使用的新进程登记记录不能交由旧版接管。回退前停接新申请，以原版本核清全部后代并释放对应占用。身份丢失或仍有残留时保留账本与读取版本，禁止删除锁或按时间推定终止。

旧 App 继续使用已协商的聊天与工作台。新 App 遇旧节点、缺少上下文标记或未获执行权限时不提交。旧 Bridge 仅有普通 Bot 通道时禁止降级派发。新 Bridge 即使读到旧写配置也只提供发现，可能改变普通 Bot 端点可用性并触发宿主库恢复。缺少拒绝能力时保留取消语义，不显示已证明未执行。绑定拒绝与附件输入均未上线。

升级前停写并保全节点、宿主命令日志和占用记录。代码回退无法撤销建会话、已交付输入或数据库迁移。不得用旧程序绕过恢复锁，不得联退两端命令日志或混用新旧写者。见[节点恢复约束](../../deploy/bot-runtime/README.md#节点停写恢复点)。

[P4 任务视图](protocol.md#任务视图待办关联与交付物快照p4)与 [P5 节点暂存](protocol.md#节点暂存p5)分开协商。App 请求任务视图或队列前同时检查能力名和 `bot/accepted.context` 标记，旧节点只回显能力名时按缺失处理。拒绝原因复用既有响应，仅按协商能力裁剪。

| 缺少的能力或条件 | 降级行为 |
| --- | --- |
| `bot/v1/tasks-view` | 不请求任务视图，可从对话中的调度回执前往原工作台。节点关闭写入时仍可提供只读视图，禁用原命令查证。 |
| `bot/v1/task-interactions` 或 Bridge `pending/interaction-key` | 前者缺失时只在工作台处理待办，后者缺失时不做跨入口关联去重。 |
| `bot/v1/task-files` | 只保留前往原工作台的入口。 |
| `bot/v1/task-queue` | App 提示不支持节点暂存，不发 `bot/task/queue/*`。新节点向未协商的客户端省略 `queue_item_updated`，事件游标仍前进。 |
| `bot/v1/task-bind-refusal` | 旧 App 不接收绑定拒绝字段。节点到宿主默认使用 v2，仅在升级握手首帧收到严格匹配的旧版 `protocol/bad-frame` 时允许另连一次 v2，不重发业务请求。旧决定摘要不足以单独确认拒绝。 |
| `bot/v1/task-refusal` | 新节点向旧 App 省略 `refusal`，仍可见 `cancelled` 和事件摘要。旧节点的严格解析器拒绝新宿主拒绝回执，结果按未知处理。旧宿主缺少证明时也不能推断未执行。 |

旧 Gateway 以 HTTP 400 拒绝含 `task/pending`、`task/export/list`、`task/export/chunk` 的登记时，Bridge 去掉全部可选只读方法后重试。目录缺这些方法时节点按 `capability/unavailable` 降级。`BotTaskFileRefView` 增加 `taskId`、`hostId`、`pinned`、`reason?`，`digest` 仅在 `ready` 时出现，`updatedAt` 必填。此前节点 `bot/task/get.files` 恒为空。手机离线快照使用独立 Keystore 记录，不迁移旧数据。

节点 `dshDispatch.taskQueue` 默认关闭。按需增建 `task_queue_items`、`task_queue_facts`、`task_queue_stops`、`task_queue_freeze`，事实增加 `submitted` 和 `commandId`。`task_records` 增加 `queueWatermark` 与按来源键的 `eventSource` 行。`task_events` 结构不变，`queue_item_updated` 计入每任务 500 条保留窗口，授权读取时补投影旧事实。Bridge 配置 `resourceClaims` 时增建 `cordis_task_claims` 和 `cordis_task_claim_intents`，使用独立的 `task_resource_claims` 占用库。旧占用缺少意图时不补造拒绝证明，保留原记录供人工核对。P5 不迁移 Gateway，P8 另见[初始化兼容性](#环境初始化兼容性)。

1. 回退前关闭受管写入与 `taskQueue`，用 `ledger.tasks.queue.freeze()` 冻结领取，核对已领取、已提交未结的命令、拒绝证据和主机占用。对节点账本、宿主库与占用库做一致备份。旧节点不识别新回执、队列投影和按回合停止记录，旧 Bridge 不识别占用，禁止混跑、删锁或凭旧快照重发。
2. 基线 `cdc7214` 没有任务事件接口。只含 P4 的中间构建会因未知事件导致 `bot/task/events` 整页失败。仅针对该构建，在停机回退副本移除 `task_events` 中 `kind='queue_item_updated'` 的行和 `task_records` 中对应 `queueWatermark` 行，保留事实和 `eventSource` 去重行。重新升级后这些已投影的旧事件不会重建。
3. 恢复前人工核对未结记录和占用，当前无自动解冻。保留原始备份及拒绝证明，旧端无法解释的记录不得按未执行处理。

## 知识库与空间隔离

新增[多库管理和私聊保存](protocol.md#多库管理和私聊保存)沿用已有协议版本。先升级 Gateway，再启用新 Bot 节点与 App。新节点可在创建首个空间前协商目录操作，其他资源仍需签名策略。无 `knowledgeHub` 时沿用原来的空间与知识库入口，Gateway 只下发旧版 Obsidian 读和同步权限。新建登记不会改写已有账号库、Skills 或旧版按空间保存的 Notion 授权。电脑协作另需支持知识库的 Bridge 和本地白名单。旧 Bridge 不可通过普通派发代写。

节点在 `knowledge.sqlite` 追加 `knowledge_catalog`、`knowledge_receipts` 和 `knowledge_events`。回退前先停止新写入、核对未决回执、备份节点数据及加密密钥，关闭新入口并保留各库目录。降级不要让旧程序处理新登记的库、加密清理清单或待确认记录。预配 Obsidian 库沿用下述运营方名单与隔离规则。

P7 [空间路由](../bot/architecture.md#p7-空间路由与记忆隔离)与 P6 知识库是可选能力 `bot/v1/spaces`、`bot/v1/knowledge`，节点 `spaces.enabled`、`spaces.knowledge.enabled` 默认关闭。只有节点上报 `spaces: true` 时 Gateway 才在签名策略中加入 `spaces` 段，旧节点按原样精确校验不会收到新键；节点不再上报时 Gateway 不签带该键的旧快照。旧 App 不提供能力时保持普通聊天，看不到已绑定话题、其计划和回合回放，也不能改写它们；新 App 遇旧节点隐藏全部空间入口。已协商会话的主话题与未绑定话题只剩通用能力，这是启用空间后的有意行为变化。Gateway 新增 `platform_bot_space_*` 三张附加表，schema 版本不变；节点新增 `dataDir/knowledge.sqlite`（`knowledge_oauth_flows` 等）。节点本地新增 `space_thread_scopes`、`space_contexts`、`space_memories`、`space_global_memories`、`space_global_evidence`、`space_memory_batches`、`space_memory_batch_items`、`space_transfers`、`space_labels`，并给 `thread_history_index` 增加 `space_id`、`context_id`，给 `thread_summaries` 增加 `space_id`，均为可空的增量列。旧行保持为空，即未归类。无空间参数的旧历史检索与摘要只读空列行，降级到不识别空间的节点时不会读出空间历史；未启用 `spaces` 的新节点拒绝已绑定话题的回合、恢复和定时运行；空间记忆在独立表中，旧节点不读取。旧话题自身的 Mastra 历史仍按原权限供所有者查看。回退时关闭 `spaces` 选项并保留上述表，不把空间数据回写旧表；切回不识别空间的旧程序前须隔离含空间数据的库。存量分类前用 `ledger.backupTo` 备份。

[P6 知识库](../bot/architecture.md#p6-隔离知识库服务)的线上入口随上述能力协商，旧端缺少可信绑定时无权访问新库。运营方预配的 Obsidian 库须配置 `accountIds`，名单外账号写同一库 ID 不会触发克隆或旧连接保护。未登记保护的旧连接在 `disconnect` 与撤权时仍删除副本，含未推送提交，迁移前须先登记保护。节点本地新增 `knowledge_git_protection` 和 `knowledge_git_legacy`，保护标记按规范化 URL 散列，覆盖所有分支、大小写和常用 `.git` 后缀差异。接入前须核对服务端别名和仅大小写不同的仓库。登记保护后须保留目标标记、加密的旧来源与策略元数据及隔离副本。原令牌不随元数据归档。旧目录整体隔离为 `obsidian-quarantine-<旧修订>`，包含旧 Skill 源文件和可能存在的未决工作区、暂存及备份。旧派生 Skill 从账号目录撤下，尚未自动导入独立技能空间。存在保护记录时，无法判定原目标的残留副本也隔离待核实。回退时停用新入口，保留上述数据并关闭不识别保护的旧节点 Obsidian 能力，禁止沿用旧写策略、恢复旧令牌或自动补推。其他未登记目标沿用现有协议。

## 弱网恢复与回退

工作台快速切换和短时锁屏后的探活可单独更新 App。新版 Bridge 通过 `host/info` 声明 `session/subscribe-resume/v1`。双方都支持且同一连接中存在可核对的旧记录时才请求[首屏记录复用](protocol.md#572-首屏记录复用)。旧端、窗口滑动、内容变化、重拨和超出缓存预算均走原来的完整快照。没有存储迁移。

Bot 公网入口继续保留。可选的[Bot Tailnet 入口](../gateway/operations.md#bot-可选-tailnet-入口)需要新版 App 和 Gateway、目标节点对应的 TLS 反代及已就绪的手机 Tailnet。旧 App 不发送协商头，旧 Gateway 不返回备用地址，节点沿用现有握手。移除 Gateway 备用配置并重启后，新建连接恢复公网路径。路径诊断需要配套的 Android 原生模块和重新构建的 Tailnet AAR，缺少能力或无有效测量时显示未知。

三端可独立升级。旧 Gateway 缺少协商头时继续 HTTPS 长轮询。新版 Gateway 接受旧 Bridge，更新反代配置后支持[主机控制流](platform.md#bridge-持久控制连接)。反代拒绝升级时 Bridge 回退，恢复旧反代规则即可阻止新的升级。已建连接最长 15 分钟。没有数据表迁移。旧 App 继续按 503 处理，新 App 缺少间隔时默认等待 5 秒。原生响应头和网络事件需要新版 Android 包。

## 部署与升级组合

[专属 Chrome](../bot/mac-computer.md#专属-chrome)要求更新 Mac Daemon、Swift Helper 和 Bot Runtime，并在 Mac 的「应用程序」中安装正式版 Google Chrome。新版 App 仅在 P2P `ready` 声明 `browserReady: true` 时提供切源。旧端仍可使用桌面流，旧版 Helper 缺少窗口归属保护，升级 Daemon 时须同时替换并核验 Helper。无需迁移个人 Chrome 数据或调整 Gateway 权限。

| 场景 | 需要配套的能力 | 数据与准入 |
| --- | --- | --- |
| 托管 App | 系统网络 HTTPS、平台代发 overlay、`mobile/v3` App 与 Bridge、当前 Gateway | 三端使用同一公网 origin。旧平台世代须用新 authority/见证并重新登记。实例、手机、登录及模式均需有效，生产共享仍受宿主协调门控。 |
| 平台签名信任（Gateway schema 15） | 同时升级 Gateway、Bridge、App 与 bot-runtime | 新 Gateway 只提供 root 签名的统一 keyset（`/api/v1/trust/bot-keys` 已移除）；旧消费者无法解析，必须同批升级。账号、登记、实例和 `platformId` 原样保留，新消费者丢弃旧格式信任后从同 origin 重新固定 root，无需重新配对。旧单钥签名对象缓存被清空，按需重新签发。 |
| 托管 App 更新 | 平台 Gateway 公网 HTTPS、签名清单 `dshmobile/update-apk/v1`、Android 覆盖安装签名 | 现有托管包使用构建配置中的平台 origin，通用包使用启动时已核实的托管来源。仍依赖旧下载源的客户端继续使用其 origin 和 SPKI，保留原清单、账本、审计、TLS 和制品。切换时核对签名、构建号、主机证书及响应字节。 |

`mobile/v3` 的必需能力为 `account/context/v2`、`platform/lease/v1` 和 `session/access/v1`（历史 `mobile/v1`、`mobile/v2` 独立链路已移除，不再接受 `/mobile/v2` 升级）。共享连接还受会话 ACL 与该模式的方法白名单限制。升级时保留 DSH 会话、项目以及 App 的本地助手数据；旧远端授权和未确认操作不得自动继承或重放。实际迁移见[Bridge](../bridge/development.md)、[网关](../gateway/operations.md)与[平台协议](platform.md)。

手机版本报告使用已登录设备的持钥证明，Bridge 和 DSH 版本随宿主登记。缺少可选版本报告时显示未上报，业务准入仍使用策略和实际能力。电脑在线状态支持旧版目录响应，旧网关与新 App 组合会显示未知并按原流程连接。旧版 App 继续接受新版网关的原数组响应。新版 Gateway 新增 `POST /api/v1/business-connect` 合并签发 binding、lease 与 presence；新 App 优先使用该接口，面对旧版 Gateway（返回 `404`/`405`/`501` 或 challenge 未知路径 `400 request/invalid`）时自动无缝降级至原有的 `/business-bindings` + `/business-leases` 并发路径。

## 宿主能力与可选扩展

[Skill 资源契约](protocol.md#skill-资源契约)为可选扩展。未协商 `resources/v1` 时关闭相关操作，保持 `/mobile/bot-v1`、原节点挑战和既有策略字段不变。旧密钥集可读取，缺少对应新用途时拒绝资源签名。上传、审核和分发均须显式协商，旧客户端无需发送新请求头。计划新增可选分页及配对发布证据，候选回执在明确启用自动策略后可能返回 `published`。客户端须识别该状态并独立验证两类签名。P1-D 复用 v22，旧版程序不提供新增操作，回退前暂停资源写入并保留制品及操作记录。平台库 v22 与见证 v2 独立于能力协商，旧程序不能打开 v22，见[回退前检查](../gateway/operations.md#回退前检查)。

P1-E 不改 schema。`plan` 新增可选 `inspectDeliveryId`，响应增加可选 `inspection`，`list` 摘要增加可选的版本、目标、授权和实装字段。P1-D 的 Gateway 会以 `request/invalid` 拒绝该复查。端侧因此拿不到许可，已安装版本保持不可用，也不会推进游标。分发的授权绑定不再包含策略修订与有效期，按旧绑定写入的分发显示为 `revoked`，需重新配置目标后再签发。Bridge 默认不启用受管技能，旧宿主和未配置 `platformSkillRoot` 的实例不发起资源请求。Bot 节点只在配置 `skills.managedSpaces` 并开启平台同步时请求分发。App 须同时取得 `bot/v1/skills`、`bot/v1/managed-skills` 与握手中的 `managedSkillSpaceId` 才显示受管开关，旧节点沿用原 Skills。

P1-F 把平台库升到 v23，见[回退前检查](../gateway/operations.md#回退前检查)。新增 `restore` 与 `track` 两个 App 和管理台操作，开放 `fork`、`rollback`、`remove`，预览增加相应动作，差异增加可选 `threeWay`，列表增加可选的下架、复制、版本、上游和删除记录字段，安装状态增加 `removed` 与可选 `action`。旧管理端不会调用新操作。移除分发不带发布证据，`releases` 按发布 ID 匹配而非逐项对位。P1-E 消费端跳过 `remove` 信封，下一轮复查原安装许可被拒后停止提供该技能并保留文件，不回报，Gateway 一直显示等待移除，直到当前消费端完成。P1-E 消费端按安装处理 `rollback`。主机 `begin` 对已有技能接受 `expectedRevision: 0`，候选仍以 `baseReleaseId` 判定冲突，旧 Bridge 不发起上传。Bridge 编辑区由 `platformSkillEditEnabled` 显式开启，默认保持 P1-E 行为。消费端可用 `createRoot: false` 要求受控根已存在，Bridge 使用该设置，Bot 节点仍在数据目录下创建。

P1-G 不改 schema、线格式和能力位，只放宽 Gateway 对当前 `applied` 分发的处理：`sinceRevision: 0` 的计划会重新下发它，原目标可重新下载并再次回报。P1-E、P1-F 消费端在新根或状态丢失后因此会补装一次，原有状态的旧端不受影响。当前消费端在 `state.json` 写入 `consumer` 格式字段，旧端读取时忽略并保留。加载没有该字段的旧状态时游标归零重核一次，原地升级的 P1-E 主机借此完成此前跳过的移除。protocol 新导出列表摘要与写入结果校验器，App 改为复用，校验比原 App 副本多拒绝重复的 `skillId`、授权主体、目标、版本与候选 ID。[兼容证据](../../tools/bridge-probe/p1g-acceptance.test.mjs)以 P1-E、P1-F 提交的已跟踪构建对接当前 Gateway，并用 P1-E 程序演练当前库回退至 v22。

P1-H [个人技能库模式](protocol.md#个人技能库模式)不改 schema、包格式、清单字段、签名用途和 `plan/download/report`。Gateway（`CETUS_SKILL_LIBRARY`）与 Bridge（`platformSkillLibrary`）默认都关闭，关闭时与 P1-G 相同。新增内容都靠协商出现：`x-cetus-skill-library` 请求头不在签名范围内，旧 Gateway 忽略它；`library` 通道、`kind` 和节点 `inventory` 在旧 Gateway 或未开启时按未知路径处理（挑战申请返回 400，直接请求返回 404，都不带资源头），Bridge 据此显示「Gateway 不支持」并保留原有上传与拉取；`list` 的 `library: true` 只在请求带头时返回；`bot/v1/managed-skills-dispatch` 只对协商了它的 App 连接返回 Bot 状态行，旧 App 列表不变。旧节点对新 Gateway 照常拉取，不调用 `inventory`。新节点对旧 Gateway 每轮多一次失败的 `inventory` 请求，状态记为未知。开启库模式要求 Gateway 与 Bridge 同批升级，Bot 节点和 App 可以晚升。库模式下 Bridge 不注册受管提供者，改为写本人用户技能根，这是有意放开的边界，见[安全模型](security.md#skill-资源授权)。回退时先关闭两端开关，用户根中的文件和 Bridge 私有备份保留，关闭开关不会改变 Gateway 数据版本。包格式新增顶层 `README.md` 与 `agents/`、`assets/` 目录：含这些文件的发布只能由当前 Bridge 与 Bot 节点安装，旧消费端会回报 `invalid-bundle` 并保留上一版，因此 Bot 节点需同批升级。技能描述上限从 320 放宽到 1024 个字符，描述超过 320 的发布同样只能由当前消费端安装，旧 App 的 Gateway 技能列表遇到这类项会整页判为格式无效；Bot 帧仍限 320，节点截取后下发。库模式下允许内容含本机路径的包只发给电脑，Bot 节点和非库模式 Bridge 会拒收。

### 工作台宿主版本与升级

当前 [Bridge](../../packages/dsh-mobile-bridge/package.json) 只支持 DSH `0.4.0-rc.1`，Node 要求为 `^24.22.3 || >=26.13.1`。其他预发行版、正式版及旧宿主均不在支持范围内。固定所有者模式的[持久化服务](../../packages/dsh-mobile-bridge/src/platform-provider.ts)还核对同一安装中的 Cordis `4.3.0`、JSONL `0.4.0-rc.1`、实际服务实例和物理历史目录。每个历史目录只允许一个写入方，无法确认时停止准入，不另开存储或豁免版本检查。

1. 升级前暂停写入、队列与自动任务，核对在途操作，备份相互匹配的宿主配置、历史目录、Bridge 状态及有关台账。
2. 配套更新宿主、Bridge 和 App。按[宿主实现事实](implementation-facts.md)、[Bridge 开发](../bridge/development.md)及[平台准入](platform.md#生产准入与验收)核实实际加载的版本与服务。先验证空会话、首条消息、历史翻页和受限搜索，再恢复写入。[现状表](feature-matrix.md)区分本地测试与真实环境验收。
3. 回退时先停写并核对新增记录，按相同时间点恢复原配套程序、设置、历史和台账。保留已尝试操作的身份与去重记录，不能混用两代宿主和插件或并行写同一历史目录。

工作台继续使用 `/mobile/v3`。空会话的订阅截点和空投影允许 `-1`，第一条事件仍为 `0`。旧 App 可能拒绝空快照或漏掉第一条消息。会话历史与订阅请求使用 `maxMessages`，显式传旧的数字 `turnWindow` 会被拒绝。详情见[会话方法](protocol.md#5-会话方法映射到-ctxsessioncontroller)。

### 按连接协商的能力

| 能力 | 缺失时的行为 |
| --- | --- |
| 会话检索 | `session/search` 需要已启用的检索服务。受限连接必须能在检索前指定授权会话集合。无法限定时隐藏入口，仍可按权限浏览列表。搜索不完整时显示失败，游标失效后重新搜索。[检索与续查](protocol.md#会话搜索与续查) |
| 工作区及执行环境 | 按工作区 ID 归组。发送、命令、协作写入及文件读取等操作另验[本机单目录](protocol.md#工作区归属与执行环境)。环境变化、远程或多目录时拒绝相关操作，不能靠相同路径改选工作区。 |
| 控制投影、排队、会话目标 | 按各方法分别协商。队列更新依赖 `updateQueue`，回执不明时核实原操作和最新队列。旧目标投影只读，运行时自动继续状态需要实际 `goals` 服务与 activation。 |
| 通知 | `notification/subscribe` 协商后才发送 `notification/event`；使用独立 `hostBootId + seq`，重启或游标越界静默建立新基线。`notification/pending` 只在宿主能区分实时事项及恢复时协商。Android 通知与后台能力由当前 App 运行时和系统权限决定。 |
| 独立推送 | FCM 路径需 `push/v1`、FCM 配置、支持推送的 Bridge、Android Google Play 服务和逐台偏好；非 FCM 场景可通过 `X-Platform-Push-Version: 2` 协商 `webhook` 通知桥（飞书/企微/钉钉/Bark/Gotify/通用 Webhook），无需 GMS/FCM。不带版本头的旧客户端继续兼容原有 FCM 协商格式；其余组合仍可使用已协商的在线提醒。 |
| 统一轻量事件流（`app-events/v1`） | 需新版 Gateway 提供 `GET /api/v1/app/events`（`X-Platform-Events-Version: 1` 协商能力）。遇旧 Gateway 返回 `404`/`405`/`501` 时 App 温和降级并停止反复重连，不影响既有实时会话与 FCM/Webhook；无事件流时 App 仍可使用在线提醒与独立推送。 |
| 群聊推送与实时帧 `pushEventId` | 群聊推送（`bge_/bgd_/bgs_`）需要配套 Bot Runtime、Gateway 群推送端点与 App。实时帧新增可选 `pushEventId`；旧客户端/旧节点缺失该字段时继续正常接收事件，仅跨通道原子去重退化为现有会话级抑制。 |
| Webhook Bot / 群聊扩展 | `platform_push_webhooks` 加性新增 4 个可空列（旧库打开时自动迁移，旧行保持 `NULL` 沿用原 `hostIds.length === 0` + `botKindToWebhookPushKind` 规则）并加性建表 `platform_bot_group_webhook_deliveries`。Gateway `toView` 仅在非 `NULL` 时输出新可选字段，完全兼容仅解析旧形状的客户端；App 编辑旧记录且未修改新字段时不发送新字段，面对旧 Gateway 返回 HTTP 400 时明确提示升级或关闭对应开关。 |
| 纯 Bot / 无 GMS 轻量前台保活 | `CetusBackgroundService` 的 `mode = "events"` / `"both"` 与 `showEventNotification` 原生方法需要包含相应 Kotlin 改动的 Android APK。旧 APK 缺少原生方法时 App 保持仅前台事件流与 Webhook 兜底，不启动 Tailscale 也不报错。 |
| NAS 共享目录 | 需要支持 NAS 的 Gateway、配置挂载的 `mobile/v3` Bridge，以及能识别 `nas/read/v1` 的 App。旧实例上报的资源不自动取得 NAS 权限。 |
| 自助账号修改 | 新版 Gateway 提供 App 带设备证明的资料和改密接口。旧 Gateway 可继续登录，App 保留缓存资料，原生写入需要更新 Gateway。 |
| 交付物扩展 | `file/resource` 需要文件服务，`file/preview` 另需 `officeKit.convert` 及转换代次。缺少扩展时保留支持的单文件读取。共享电脑的原文件、预览与关联资源须通过 App 和 Bridge 的[工作区检查](protocol.md#5114-威胁模型与安全规则)，旧客户端直接请求也受限。 |
| [工作台会话协作](protocol.md#工作台会话协作) | 仅独占实例所有者按方法协商，`host/info` 仅返回「握手已协商 ∩ 当前仍可用」的协作能力。旧 Bridge、未协商时间线读取或 DSH 未启用时间线时沿用计划和待办。时间线和 Team 分别协商读取与更新，只有读取时保留只读视图。没有 Team 读取能力时隐藏开关；新建会话草稿的 Team 预设复用现有 `session/team/get` 与 `session/team/update`（不改 `session/create` 线协议），缺少读写能力或非独占模式时隐藏入口，已有离线预设则提示改回默认后发送。缺少 `session/activity/send` 时子代理按原授权只读，后台任务输出与停止仍各自协商。旧 App 可继续使用原目标与活动接口。 |
| 会话输入控制 | 模型、命令和技能按宿主能力及当前会话权限开放。缺少配置写入能力时可显示已读到的模型，缺少命令执行时目录仅供查看。手机附件需 `attachment` 能力。输入引用、回合差异、工作区累计 Git Diff 与只读文件树分别协商 `session/references/list`、`session/turn-diff`、`workspace/git-diff` 和 `workspace/tree`（后两者限独占连接）。缺少能力时引用面板显示不可用，时间线省略 diff，会话详情自动隐藏工作区变更与文件树入口。压缩时限修复需同时升级 App 和 Bridge。 |
| 历史消息图片 | `session/attachment` 同时依赖 `events` 与 `attachment`。Bridge 在原会话核实图片引用后才可读取。缺少能力时保留图片占位和文字，上传能力独立协商。 |
| 会话活动 | 子代理历史须能核实名册、父链及子代理自身事件范围。后台任务按当前会话归属过滤，隐藏附着任务，输出与停止分别协商。 |
| 宿主机开发预览 | `dev-preview/v1` 仅在独占模式且 Bridge 启用预览时协商。旧 Bridge 未声明时 App 自动隐藏入口；新 Bridge 搭配缺少 `devPreviewStart` 原生方法的旧 APK 时显式提示更新安装包，不回退明文直连或外部浏览器；缺少原生截屏方法时提示使用系统截屏后从相册添加。 |
| 手机控制 | `device-control/v2` 独立协商，远端执行还需 App 接线及手机自身授权。目前托管 App 的控制入口面向本地助手。 |
| Android 原生扩展 | 原生模块按实际存在性开放语音、诊断、预览及剪贴板能力。新增原生接线须重建 APK 并按目标设备验证。 |
| 个人 Bot 自建 | 需要 Gateway Schema v13 的 `/api/v1/app/bots/personal` 与 `/api/v1/bot-nodes/personal/sync`、配置了 `personalBotTemplateId` 的 `bot-runtime`，以及支持 `bot/v1/personal-settings` 的新 App。旧 Gateway 返回 404/405/501 时 App 隐藏创建入口并保留原有 Bot 列表；未配置个人模板的节点不进入可选节点；旧 App 继续使用原有 `/api/v1/app/bots` 与聊天协议。 |
| 新 Bot 头像预设 | 奶龙 `nailoong:amber`、Gemini `gemini:violet`、Grok `grok:rose`、呆猫 `kit-t:teal` 扩展 `BotPersonalAvatar` 的形状枚举。保存这些个人 Bot 头像前，需升级 Gateway、对应 Bot Runtime 和读取该 Bot 的 App。旧端的枚举校验可能拒绝含新值的个人 Bot 同步或群聊记录。账号头像同步需要配套的 Gateway 和 App。系统 Bot 与工作台助手的本机选择仅需新 App。既有头像值与存储结构继续兼容。 |
| 节点侧 CLI 连接器（GitHub / 飞书 / 企业微信） | 需要同步升级至支持 `bot/v1/connector-access` 与 `bot/v1/cli-connectors` 的 App 与 Bot Runtime，以及安装对应 CLI（`gh` / `lark-cli` / `wecom-cli`）与账号 `connectors` 权限。账号服务变更与断开统一经 `bot/connector/access` 办理，认证启动绑定 `changeOperationId`。Gateway schema 17 已移除旧平台侧 GitHub 连接器路由与表。[节点配置](../../deploy/bot-runtime/README.md#节点侧应用连接器与自定义远程-mcp) |
| Google Workspace 连接器 | 需要同步升级至支持 `bot/v1/connector-access` 与 `bot/v1/google-connection` 的 App 与配置了 Google OAuth 的 Bot Runtime。首次连接默认仅申请主日历只读，扩展服务或写入动作须先预览确认并在必要时完成增量 OAuth，写入经 `bot/v1/private-approval` 逐次人工确认。开发期各端同步升级，不保留旧版免预览直改或双写路径。[统一权限契约](protocol.md#cet-079-统一应用权限与授权变更) · [节点配置](../../deploy/bot-runtime/README.md#节点侧应用连接器与自定义远程-mcp) |
| 统一应用权限与写入确认（CET-079） | 在 `bot/v1/connector-access` 与 `connectorAccess: true` 基础上，同时核实 `bot/v1/account-connectors` 和 `accountConnectors: true`。旧节点保留原范围，新 App 提示升级。新节点保留账号连接与服务策略，移除单 Bot 关闭记录，拒绝旧端例外写入和旧审批快照。请[先核对共享范围并备份](../../deploy/bot-runtime/README.md#节点侧应用连接器与自定义远程-mcp)，再同步升级节点与 App。Gateway 与 Bridge 无需迁移。[业务协议](protocol.md#cet-079-统一应用权限与授权变更) |
| 自定义远程 MCP | 需要同步升级至支持 `bot/v1/connector-access`、`bot/v1/mcp-connections` 和 `mcpConnections` 握手字段的 App 与 Bot Runtime，以及账号的 `connectors` 权限。非 OAuth 服务创建时仅登记，预览确认并验证服务后才授予权限。OAuth 2.1 自动发现登录绑定 `changeOperationId` 并另需节点公网反代暴露 `/oauth/mcp/callback` 与 `/oauth/mcp/client-metadata.json`。新版 Runtime 需在节点核对[自定义 MCP 动作](../bot/architecture.md#113-自定义远程-mcpoauth-21--bearer--headers)，经审核写动作须先开放 `mcp:write` 策略并在聊天中逐次人工确认。[节点配置](../../deploy/bot-runtime/README.md#节点侧应用连接器与自定义远程-mcp) |
| 工具目录（CET-083） | 协商 `bot/v1/mcp-tool-directory` 后可返回超过 64 个名称。未协商时保持旧上限。旧缓存需测试连接刷新，缺少的名称单独计数。[目录限制](protocol.md#cet-079-统一应用权限与授权变更) |
| 新建会话 Team 首发（CET-015、CET-081） | 沿用原有 Team 方法和 `session/create`。旧 Bridge 可能拒绝首轮前的空白主会话，显式开关需升级 Bridge。新 App 可保留草稿，核对或改为跟随默认后手动发送。[协作约束](protocol.md#工作台会话协作) |
| Bot 聊天能力 | `bot/v1/chat-features` 按需返回 `chatFeatures`。新 App 在旧节点继续提供文字聊天，等实际报告读取能力后开放附件。旧 App 未请求此能力时不会收到新增字段，可继续连接新节点。原有附件引用仍可解析，聊天提交不支持的格式会返回明确错误。现有 Gateway 无需迁移。参考 [Bot 协议](../bot/architecture.md#64-botv1-聊天能力协商)。 |
| Bot 恢复、分页与来源 | `bot/v1/turn-status`、`bot/v1/recent-history`、`bot/v1/turn-sources` 各自需要显式握手字段。旧节点只刷新历史，使用原分页方向，回复继续显示普通 Markdown。旧 App 可连新节点并收到原有帧。现有 Gateway 无需迁移。[Bot 协议](../bot/architecture.md#63-会话帧断线恢复确认卡片与附件契约p0-6) |
| Bot 模型选项与思考强度 | `bot/v1/reasoning` 协商思考档位和 `bot/model/set` 的 `reasoningEffort` 参数。配套 App 与 Bot Runtime 通过 `bot/v1/model-options` 和握手字段 `modelOptions: true` 在打开选择器时更新目录。任一缺失时，App 沿用握手提供的选项。旧 App 每次建立新连接时读取当前目录。Gateway 继续签发账号模型分配策略。[Bot 模型选项协议](protocol.md#bot-模型选项协议) |
| Bot 记忆、多话题、人格配置与只读 Skills（Phase 1） | 分别经可选能力 `bot/v1/memory`、`bot/v1/threads`、`bot/v1/agent-profile`、`bot/v1/skills` 协商，现有 Gateway 与 Bridge 无需迁移或改动。未协商 `bot/v1/memory` 的旧端不收到 `memory` 上下文字段与 `memoryEvents`；未协商 `bot/v1/threads` 时无缝沿用默认主会话 `main:${botId}:${accountId}`；未协商 `bot/v1/agent-profile` 时 `bot/personal/settings/{get,set}` 保持原 `{ revision, instructions }`（上限 `4,000` 字符）精确结构；未协商 `bot/v1/skills` 时隐藏 Skill 管理入口与字段。新 App 连旧节点时自动隐藏相应 UI 并在调用 `personalSettings` 时剔除扩展字段。[Bot 架构 §12](../bot/architecture.md#12-通用-personal-agent-底座phase-1记忆多话题人格编排与只读-skills) |
| Bot 话题自动命名与另开话题建议 | 自动命名在节点内完成，不改线格式；`bot_threads` 以幂等 `ALTER TABLE ADD COLUMN` 新增 `title_auto`、`suggested_at_count`，旧库无需手动迁移。建议经可选能力 `bot/v1/thread-suggest`（需同时提供 `bot/v1/threads`）协商，节点只向协商了该能力的连接发送 `bot/turn/terminal` 与 `bot/history` 中的 `threadSuggestion`。旧 App 收到原帧形状；新 App 连旧节点时不显示建议，话题胶囊照常工作。Gateway 与 Bridge 无需改动。[话题建议协议](protocol.md#bot-话题建议协议) |
| GitLab、CTeam、Obsidian 与无人值守读取（Phase 2） | Gateway 保持 SQLite schema 17（账号治理始于 v16）。分批升级时先升级 Gateway，再让新 Bot Runtime 上报 GitLab、CTeam、Obsidian 能力。Gateway 仅给上报至少一个 Phase 2 能力布尔字段的节点签发已开启的 `permissions.enterpriseConnectors`、`permissions.intranetConnectors`。旧节点继续收到原字段形状，缺失的新权限按关闭处理。新 App 同时要求对应能力位与 `BotContextV1` 显式 `true`。旧节点上的 GitLab、Obsidian 显示不可用，CTeam 无入口。旧 App 继续收到原上下文，Bridge 按原协议运行。[平台协议](platform.md#应用连接器与节点边界) · [业务协议](protocol.md#bot-应用连接器协议) |
| Bot 调度 DSH 主机（Phase 3） | Gateway SQLite schema 18 在 17 的基础上新增 `platform_bot_dsh_endpoints`、`platform_bot_host_grants`，不改动既有数据。`dsh` 域新增 `bot-dsh-lease` purpose，规划器为不含该 purpose 的旧 leaf 钥补签一把新 leaf 钥，已签对象和 `business-lease` 验证不受影响。签名策略只在有授权时附带 `botHostGrants` 和 `dshHosts`，旧 Bridge、旧节点收到的字段形状不变。只有登记了 `botDshEndpoint` 的新 Bridge 才能获得授权；新 Bridge 遇到旧 Gateway 时去掉该字段重新登记。节点上报 `capabilities.dshDispatch` 后，Gateway 才签发该权限位。新 App 同时检查 `bot/v1/dsh-dispatch` 和上下文中的 `dshDispatch: true`，并且只有设备证明目录返回至少一台主机时才显示入口。旧 App、旧节点和 `/mobile/v3` 业务链路保持原协议。[平台协议](platform.md#bot--dsh-逐机调度授权) · [业务协议](protocol.md#bot-dsh-调度协议) |
| 单账号 Bot 群聊（Phase 4a） | 配套 App 与 Bot Runtime 复用已认证的 `/bot/v1`。App 同时核对 `bot/v1/groups` 和 `context.groups.enabled === true`，任一缺失时隐藏该节点的群聊入口，个人 Bot 会话继续可用。未请求该能力的旧 App 收到原上下文形状，也不会收到群推送。群表由 Bot Runtime 在本地 `ledger.sqlite` 初始化，部署沿用现有的 Gateway 签名策略、Bridge 和接入地址。多人协作群另行协商。[群聊协议](protocol.md#bot-群聊协议) |
| 群聊称呼与账号头像 | 个人群里用显示名称称呼用户需要配套的 App 与 Bot Runtime：App 同时核对 `bot/v1/group-sender-name` 和 `context.groupSenderName === true` 才发送 `senderName`，旧节点继续显示 `群主`。账号头像需要 Gateway schema 20；旧 Gateway 下 App 显示名字首字，保存头像时提示升级。新 Gateway 对旧 App 保持资料接口形状不变。[群聊协议](protocol.md#bot-群聊协议) · [账号头像](platform.md#账号头像) |
| 多人协作群（Phase 4b） | 需要 Schema 19 Gateway、报告 `multiUserGroups` 的 Bot Runtime 和协商 `bot/v1/multi-user-groups` 的 App。现有账号权限默认未开启。旧 Gateway 继续提供个人 Bot 和单账号群，App 隐藏多人群创建与加入。旧节点不会收到签名群字段，新节点在旧 Gateway 拒绝新上报字段时重试旧格式。群作用域的新绑定按独立规则验证。升级保留旧台账，无需重新登记。 [控制面](platform.md#多人协作群控制面) · [群协议](protocol.md#多人协作群数据面) |

同一业务版本中的可选能力以客户端和服务端的协商交集开放。新增字段缺失时按约定降级或显示未知；必需字段、签名上下文和旧语义变化按破坏性变更处理。字段和响应见[业务协议](protocol.md)。

### 定时计划与插件交互

RC1 的计划目录覆盖整台电脑，无法据此证明会话归属或满足原协议的完整记录和状态比较要求。[Bridge](../../packages/dsh-mobile-bridge/src/schedules.ts) 不协商 `schedule/*`，App 隐藏工作台「定时计划」。旧版宿主扩展不能用于本版本。独立 Bot 的个人定时任务按自己的能力开放。

`plugin/interactions/v1` 需要 Bridge 的 `mobileInteractions` 服务和可信 provider 注册。缺少能力时保留原工具结果展示。详情见[计划](protocol.md#516-已有定时计划管理)和[插件](protocol.md#517-可信插件交互)。

## 版本与验证范围

| 变化 | 发布与验证 |
| --- | --- |
| 产品版本 | 各包独立递增。App 同步 Expo 版本与 `versionCode`；产品 tag 固定该版协议、lockfile 与脚本。 |
| 内部 protocol 版本 | 内部 workspace 依赖，运行时用线协议及 capability 决定兼容性。 |
| 共享接口 | 验证所有消费者、可选能力组合、缺失降级及不同协议版本拒绝。个人 Bot 的 create/update/delete 操作 ID、节点命令签名域与 ACK 摘要均须按原值重放；过期或已撤销的节点命令不得再产生定义。 |
| App 原生或更新信任 | 重建并签名 APK，核对安装顺序、更新公钥、包签名及真机链路。 |
| Bridge / Gateway 源码 | 重建依赖和跟踪的 `lib`，按目标 DSH 或网关部署验证。 |

产品发布记录注明 tag、commit、产品和环境版本、所需配套版本、产物摘要与实测范围。按[发布规范](../releases.md)执行。

## 环境检测兼容性

[环境检测](protocol.md#环境检测)独立于 `resources/v1`、个人库和原 Bot 调度契约。新 Gateway 兼容旧客户端，旧 Gateway 对未知路径或缺少回显的响应按不可用处理，不回落到旧任务通道。Bridge 未配置映射时无轮询。Bot 未协商个人空间或未授权时不可查询。平台库升到 v24，见证保持 v2，降级需[恢复同批备份](../gateway/operations.md#回退前检查)。

## 环境初始化兼容性

[环境初始化](protocol.md#环境初始化)使用独立能力头，不改变 `environments/v1` 的请求、计划和回执。旧 Bridge 不轮询初始化路径，Gateway 上的 run 停在等待预览。旧 Gateway 对初始化路径返回 404 或缺少回显时，新 Bridge 保持只读、不报错。Bridge 的 `platformEnvironmentSetupPreview` 默认关闭，开启后也只预览，Gateway 因主机报告 `executor: disabled` 拒绝批准。签名用途 `host-environment-setup` 加入 dsh 域，Gateway 按既有规则为新增用途发布新密钥。初始化表在 v24/v25 平台库上加性创建，不单独升版。版本号相同也需核对列、索引和旧程序能否识别当前运行状态，见[回退前检查](../gateway/operations.md#回退前检查)。

本机回执锁改为 `<runId>.lock` / `<runId>.lock.<n>` 代次文件，旧版只认 `.lock`，新旧版本不得同时对同一 run 执行（旧版本来也不执行初始化）；`SetupOccupancy` 适配器只在测试注入，生产仍是 `unknownOccupancy`。

R2 为初始化表加可空 `evidence` 并更新唯一索引，增加 `abandoned` 终态。旧 Gateway 不识别封存，旧 Bridge 会拒绝含 `journalRequired` 的投递。不得混用版本执行同一 run。旧日志缺核实事实时保持阻断。回退前停派发，保留原机日志、所有代次锁和隔离目录，核对未结清实例及平台库与见证的同批备份。禁止在旧版本恢复封存的执行。未注入本机认证、进程树证明或安全登录代理时对应动作不可用。

## CET-055 派发前模型配置兼容性

| 端 | 开关 / 能力 | 默认 | 降级与混版行为 |
| --- | --- | --- | --- |
| Gateway | `platform_bot_dsh_config_policies` + `/api/v1/bot-nodes/dsh-config-leases` | 关闭（无策略行） | 无策略行时兼容旧 `bot-dsh-lease`；策略回滚 `true → false` 在 Bridge ACK 前仍拒发裸租约 |
| Bridge | `dispatchConfigEnabled` / `dispatchConfigMandatory`、`dispatch/config-v1` | `dispatchConfigEnabled` 开启，强制策略默认关闭 | 中继连接不转发升级头，按不支持处理；旧只读链路不受影响 |
| Bot Runtime | `privateChat.dispatchConfig`、`bot/v1/dispatch-config` | 开启（同时依赖 `records`、`approval`、`dshDispatch.enabled`） | 未协商时 `bot/private/records` 保持 `tasks: []`，各开关可显式关闭 |
| Android App | 「设置 → Bot 私聊」派发前配置 / `EXPO_PUBLIC_CETUS_DISPATCH_CONFIG`（依赖前两项） | 开启（构建变量设为 `0` 可禁用） | 独立存储键 `DISPATCH_REQUESTS_KEY`；关闭时旧版私聊与任务派发流程不变 |
