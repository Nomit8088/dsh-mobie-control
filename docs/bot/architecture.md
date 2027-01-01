# 独立 Bot 运行时与双轨权限模型架构设计

## 免平台个人节点

CET-078 的[独立启动入口](../../deploy/bot-runtime/README.md#仅供本人使用的节点)只组装[本机节点](../../packages/bot-runtime/src/personal-node.ts)、[个人监听与配对](../../packages/bot-runtime/src/personal-server.ts)、[聊天](../../packages/bot-runtime/src/personal-chat.ts)、[回合账本](../../packages/bot-runtime/src/personal-ledger.ts)及[文本引擎](../../packages/bot-runtime/src/engine/personal-text.ts)。托管 `entrypoint` 不接收个人目录。个人路径没有账号登录、租约、平台同步、工具、长期记忆、派发、群聊或后台计划。模型调用使用 Mastra 单步文本流，凭据只送往明确配置的服务，拒绝重定向，不自动重试。历史仅按本地主体、Bot 和话题取出有账本见证的消息。

设备密钥对应独立绑定，授权修订、定义和模型策略一并复核。新手机须另获本人授权才能读历史，不能接管旧手机的待查操作。按原绑定、话题和操作号查证，回合启动不等于完成。存储恢复区分尚未投递和已可能发出的调用，后者缺证据时保留未知。

所有者的模型选择跨设备共享。连接建立时记录当时的模型，获 `bot.model` 的连接查目录或明确选模后更新自己的记录。准备回合时，读取目录和历史前后都要核对本连接与账本中的选择。另一台手机改选后，旧请求不能转投新模型。只有聊天权限时，重连后按当时的选择发起新回合。已开始的推理仍使用原回合记录的模型。

从仓库根编译共享协议和 Bot 后，运行 `node --expose-gc --test --test-isolation=none packages/bot-runtime/test/personal-chat.test.mjs apps/mobile/test/personal-bot.test.mjs`。测试覆盖多绑定改选、仅聊天设备重连和回放窗口边界。第 256 个增量后重连，测试延迟交付订阅答复，验证手机可先收齐回放再显示。第 260 个增量后从头订阅，节点报告缺口，手机在收到匹配的结束通知后按原号核对并读取已提交的问答。两组均使用回环模型及临时数据库，App 与节点之间使用进程内传输，私网验证另见[双进程探针](../../tools/bridge-probe/personal-bot/README.md)。

个人节点同一时刻只运行一个回合。上下文最多取当前话题最近 20 条已核实的消息，只有成功回合中成对落盘的用户消息和回复可进入历史。每次请求的输出预算最多 4096 token，受 UTC 当日剩余额度约束，120 秒截止。每秒及每批回传前复核授权，撤权后停止后续回传。没有可信用量时本地估算，未知回合保留预留额度，不向手机虚报精确用量。详见[协议](../shared/protocol.md#个人直连-v1)与[验证范围](../shared/feature-matrix.md#cet-078-个人直连)。以下平台功能仍适用于原托管节点。

## 托管聊天的 PDF 文字提取

[附件处理](../../packages/bot-runtime/src/engine/attachment-content.ts)在独立进程内提取 PDF 文字。[解析器](../../packages/bot-runtime/src/engine/attachment-pdf-worker.ts)从随包资源读取字符映射和标准字体，Windows 本机路径末尾也要保留 PDF.js 要求的 `/`。没有文字层时提示需要 OCR。可在编译后运行 `node --test packages/bot-runtime/test/attachment-content.test.mjs`，确认可读文件和无文字层文件的不同结果。个人直连不装配附件处理。

## 节点升级观测

电脑控制的忙闲依据见[流会话核对](mac-computer.md#31-典型交互生命周期)。[定时任务](../../packages/bot-runtime/src/engine/schedules.ts)由账本管理归属、暂停和配额，由 Mastra 管理计时与提示内容。恢复前先预留账号配额，停用时先禁止触发，再向调度器请求暂停或删除。后端未确认时保留停用状态并记录异常，排查时对照任务列表、账本与调度器，勿根据旧计时记录判断任务已经恢复。

节点沿用注册请求上报版本。通过审核并启用后，[平台同步](../../packages/bot-runtime/src/platform-sync.ts)独立发送带节点签名的[运行观测](../../packages/bot-runtime/src/upgrade-observation.ts)。请求绑定平台、节点、路径和规范正文摘要，失败不阻塞策略长轮询。模型目录去重不影响观测。仅传协议、能力、构建摘要、存储兼容版本、健康与忙闲分类，不传会话、账号、任务标识、路径或正文。

| 事实 | 来源与核对方法 |
| --- | --- |
| 运行版本 | 启用升级控制时，[启动入口](../../packages/bot-runtime/src/index.ts)使用镜像内[包版本](../../packages/bot-runtime/src/types.ts)，忽略 `BOT_RUNTIME_VERSION` 环境覆盖。 |
| 节点 `actualReference` | 启动时对当前编译目录中的 `.js` 按相对路径排序，依次散列路径、NUL、字节长度、NUL 和原始内容。代理通过本机状态取得同一 `buildReference`。源码直接运行或无法读取时不宣告可升级。 |
| 代理 `currentReference`、回执 `actualReference` | [宿主机检查](../../deploy/bot-runtime/upgrade-switch-docker.mjs)比对 Compose 生效配置、容器镜像引用、实际镜像 ID 和 `RepoDigests`，提供完整 OCI 引用。容器本身不读取 Docker 状态。 |
| `databaseVersion` | 开启控制且健康时，校验账本、Mastra 与已启用知识库存储的表列兼容基线，通过后报 `1`。各 SQLite 文件可有独立迁移版本。未核实则报 `null`，升级能力为空。 |

健康检查覆盖引擎启动和业务监听。忙闲采样合并私聊、群链、无人值守定时任务、进程内 Obsidian Git worker、浏览器上下文、电脑控制与流会话、个人队列作业、受管命令回执与调用保护、队列认领、文件快照、协调计划资源认领。Mastra 的 `onFinish` 可能先于工具执行结束，因此定时任务从绑定开始保守计入工具清理窗口。未决命令无确定结论时保留未知。采样异常时健康降级，保留已知忙因，无已知忙因时忙闲未知。

### 排空与隔离启动

`BOT_UPGRADE_GATE_FILE` 显式启用[本地控制](../../packages/bot-runtime/src/upgrade-control.ts)。宿主机以只读挂载向容器提供 `gate` 与 `token`，只将控制端口发布至 `127.0.0.1:17991`。代理用 `GET /internal/upgrade/status` 采样，写入 `draining` 后以 `POST /internal/upgrade/drain` 提交 `operationId` 和可选 `timeoutMs`。容器阻止新业务进入，等待在途自然结束。仍忙时超时返回 409，代理核实后恢复原服务。只有明确空闲、健康且构建可核实时才关闭后台任务、业务服务和存储，返回 `drained`。进程在 `draining` 中重启不能沿用停写证明。

代理确认旧容器停止且卷无其他写者后创建并验证恢复点。新容器以 `isolated` 启动，先探测本机健康和版本，业务入口与工作线程尚未放行。代理改写 `serving` 后经 `POST /internal/upgrade/resume` 放行，再核对在线注册与新观测。从写入 `serving` 起，即使响应丢失也不能自动还原卷。模型热更新独立于此流程。[切换实现](../../deploy/bot-runtime/upgrade-switch.mjs) · [部署与演练](../../deploy/bot-runtime/README.md#宿主机升级代理)

## 私聊快捷操作

按[账号试用配置](../../deploy/bot-runtime/README.md#私聊快捷操作)开启后，[动作服务](../../packages/bot-runtime/src/reply-action-service.ts)只从最新有效回复或操作记录生成候选。没有关联事项的普通闲聊返回空列表。节点按业务目标去重，最多返回三项，优先定位待审批项和核实状态不明的任务。客户端按[独立协议](../shared/protocol.md#私聊快捷操作)获取当前集合。原 `threadSuggestion` 仍独立处理。

- [查询入口](../../packages/bot-runtime/src/reply-action-read.ts)从本人明确的单条请求绑定唯一获权实例、项目及议题。链接仅用于提取坐标，实际读取走已连接实例的 `get_issue`。简报与计划会重读议题，核对连接修订、议题 ID 和更新时间，按标题、状态和描述摘录确定性生成。生成建议和执行这些动作均无需额外模型调用。结果按 `origin=action` 留在原题，不构造本人发言，不提炼为本人记忆，也不进入个人队列。
- 保存限简报或计划对应的原议题评论。复核实际评论能力后才可创建[独立审批](#私聊记录与人工审批)，查看预览没有写入副作用。这里直接从可信结果创建卡片，无需虚构等待中的模型工具调用。定位审批只打开原卡，不能替用户决定。
- 任务定位要求 `coordView`、`coordTopics`、电脑调度权限和原回合关联的未归档任务话题。只对仍活跃的事项提供入口，数据过时或状态未知时优先「重新核实」。两者只返回原任务引用。

[引擎](../../packages/bot-runtime/src/engine/mastra-engine.ts)在首次装配及 `prepareStep` 更换工具时，重新核对当前有效的 [GitLab 只读工具](../../packages/bot-runtime/src/engine/action-tools.ts)。只有与原请求匹配且完整的单个议题结果才能直接进入简报和计划。模型不能指定按钮、执行参数或目标。

[动作账本](../../packages/bot-runtime/src/reply-action-ledger.ts)按连接和展示代次签发动作，最长五分钟，受更早的授权期限限制。`reply_sources` 关联来源和必要的议题坐标，`reply_actions` 保存当前签发项。消费事务删除该来源在各端的候选，写入 `reply_results` 中的请求摘要和结果引用，清除已消费的议题材料。已登记的读取引用只证明取得回合号，执行情况另查原回合。切题返回须重取，断开和重启不恢复旧按钮。后续追问、来源删除、清题、撤权或目标变化后不能沿用旧动作。

当前不提供 Notion 指定页追加。该能力还需可信上游、页面写权限、版本检查、写后读回及断线去重。快捷派发仅预留协议，未接通电脑配置确认或投递。

## 私聊记录与人工审批

已协商的人工改稿由[允许字段与替换逻辑](../../packages/bot-runtime/src/engine/approval-edits.ts)限定。原确认号保持不变，参数和摘要随修订更新。本人编辑和无工具模型改稿都需生成新预览，审批只消费胜出的版本。连接器撤权、来源变化和日历版本冲突须重新核实。自动审批策略保持原有边界。

多机委托由[目标解析](../../packages/bot-runtime/src/execution-target.ts)逐项核准候选，[派发服务](../../packages/bot-runtime/src/dispatch-config-service.ts)逐项准备配置并由[SQLite 账本](../../packages/bot-runtime/src/dispatch-config-ledger.ts)保存依赖及原授权。聚合模式下，分句、排除条件或本人选择无法核实就请求澄清。独立项可以并发，等待项只在当前登录仍有权使用原授权且前置达成后提交。重启时未决写入标为未知，已受理但未终结的结果标为过期。按原号补读，已核实只创建未发送时释放占用。工作台的独立批准仍在原入口完成。

聊天额外汇报按 Bot、话题及原委托派生的标识存储偏好。对唯一可核实的委托说「停止跟进」会同步调整该组已有的单项覆盖，仍可重新开启。手机订阅和电脑任务不随聊天偏好改变。方法与能力协商见[私聊委托扩展](../shared/protocol.md#私聊委托扩展)。

普通私聊在引擎事件和[私聊账本](../../packages/bot-runtime/src/private-ledger.ts)两处区分准备与执行。提供工具定义、发现、加载和释放均不生成业务完成步骤。保留真实调用、原审批决定、待核实状态与操作回执。仅临时交给手机的跨题结果不进入普通操作记录或重放。

[技术详情](../shared/protocol.md#按需技术详情)默认随私聊记录协商，可设 `privateChat.toolTrace: false` 单独停用。[回合计量](../../packages/bot-runtime/src/engine/turn-trace.ts)按主模型实际请求、目录发现和业务调用分别累计。在途合并只计实际发起的一次，工作查询内部观察不再相加。并发按发起次序保留，耗时和结果按各自结束状态记录。批准或工具返回不证明远端整体完成。[节点](../../packages/bot-runtime/src/transport.ts)只向发起连接提供已结束回合的脱敏快照，不从历史重建，不补查业务来源或调用模型。

`privateChat.autoReview` 随 `records` 和 `approval` 开启，默认 `shadow`。账号的浏览器偏好默认 `manual`。只有 `enforce` 允许单回合显式授信或对 `smart` 偏好执行自动决定。两者互斥，智能审核转人工后不能用授信绕过。签名策略撤销电脑权限或指定模型、授权代次改变时清除相应偏好并推进修订。临时不可用时不得换模型重试。

[回合授权](../../packages/bot-runtime/src/engine/browser-review.ts)检查[守护进程证据](mac-computer.md#专属-chrome)，再由[审核器](../../packages/bot-runtime/src/auto-review/index.ts)发起一次独立无工具请求，最多输出 64 个 token，超时 3 秒。返回用量计入本轮。节点把归因、建议与执行状态分开保存，发出前重新检查现场权限。用户查证和历史回看只读取原卡。回归入口为 `node --test packages/bot-runtime/test/cet057-*.test.mjs`，先重建协议、守护进程与节点产物。

在节点配置中以 `privateChat` 控制范围。`records`、`approval`、`replyActions`、`detachedGitlab` 与 `dispatchConfig` 默认开启；`approval`、`replyActions` 依赖 `records`，`detachedGitlab` 依赖 `approval`，`dispatchConfig` 还依赖 DSH 调度。`accountIds` 省略时面向已有授权的账号，显式 `[]` 不放行任何账号。将 `records` 设为 `false` 会连同依赖项停用记录、审批、快捷操作及派发前配置，也可逐项关闭；`dshDispatch.enabled` 与 `personalQueue` 同样默认开启。开关不授予连接器、电脑或空间权限。App 和节点须[双向协商](../shared/protocol.md#私聊记录与审批)。

[记录账本](../../packages/bot-runtime/src/private-ledger.ts)按原话题保存工具序列、卡、决定、执行和待发布事件。现场审批保留原等待者。断开后按原卡查证。运行时重启会将失效的未决定现场项过期，已进入执行而缺证据的项保留待核实。可重新查询的失败或已停止网页搜索仅保留进程内参数，五分钟内最多 256 项，退出或失去权限后不可用。

独立移交还需要节点启用 GitLab、运行时具备 `connectorEncryptionKey`、本人已连接且连接器授权有效。仅普通无附件、无空间的私聊可将符合条件的首个 GitLab 议题评论分离。其他场景沿用现场流程或拒绝。DSH 写工具继续原审批。先冻结原请求、连接版本和对象，登记尚不可认领的记录，再按[退役检查点](../../packages/bot-runtime/src/engine/approval-retirement.ts)清理原调用与工作流，最后结算原回合、开放独立待办。重启先核对绑定再续做退役，无法证明时封存。此过程不会恢复外部写入。

现场浏览器审批按动作核验网站、可辨认的目标和元素引用。选择操作必须能显示具体选项，上传须有文件名，按键须有明确的键名。只有输入长度、脱敏占位符或缺少目标时均不能批准。用户接管后工具跳过原操作时，决定仍为已允许，执行记为未执行，步骤记为已停止。无可靠结果时保留待核实。

[审核器](../../packages/bot-runtime/src/auto-review/index.ts)按[本人偏好](../shared/protocol.md#浏览器审批与任务信任)选定一次审核目标。容器入口把独立配置路径交给[本地客户端](../../packages/bot-runtime/src/local-review/index.ts)，约每 5 秒复查配置，约每 20 秒做认证探测。配置、凭据、模型身份或可用性变化会作废旧绑定。普通聊天继续使用原目录。[授权检查](../../packages/bot-runtime/src/review-access.ts)另验签名策略、代次、账号、同步与修订，提交决定和实际发送前再核实主体、现场和控制权。

单次审核总预算 3 秒、最多输出 64 token，只接受完整的 `allow/low_risk` 或 `manual/uncertain`。超时、无效输出或过载时不重试，不切换模型。用量只并入原回合一次，缺失时记为未知。用 `confirmId` 关联 `capability.computer.browser_review_model`、`capability.computer.browser_review_usage` 和决定记录，版本和计量均按调用时的事实查证。见[部署与隔离](../../deploy/bot-runtime/README.md#独立本地审核模型)。

用户决定和执行许可各消费一次。[GitLab 适配器](../../packages/bot-runtime/src/private-gitlab.ts)写前重读当前身份和目标，快照变化即停止。写后和重启后均按原实例、原连接修订和数字项目号[复核收据](../../packages/bot-runtime/src/gitlab-api.ts)。项目路径、可见性、议题访问等级、议题身份和保密标志均须与批准时相符，还要核对评论编号、作者、类型及全文摘要。评论本身可改变更新时间。证据不足时保留待核实，不搜索相似正文、不补写。

清题或删题先阻断认领，记录清理方式、消息库文件身份及原题和消息的摘要。[引擎恢复](../../packages/bot-runtime/src/engine/mastra-engine.ts)在原库确认消息已删除后，按原清理方式一并处理摘要、历史检索、全文索引、计数、临时上下文和私聊记录。读取失败、仅删部分行或无法确认原库时维持限制，不能凭单独重开账本解封。

清理未决时，[通知巡检](../../packages/bot-runtime/src/private-service.ts)暂缓发送申请，继续检查授权、连接修订和有效期。删除前失败且确认原数据完整时，仍有效的审批保留原修订号和预览，可以继续处理。真实失权或过期的卡不会随清理回滚恢复。确认删除后，按原事件号撤销已发提醒。

在清理可见卡片前，将已发且仍在执行或结果未知的独立操作转入 `private_reconciliation`。撤权同样清理。受限表只保留对账坐标、授权代次、首个决定的操作号与摘要、参数摘要和可用的加密回执。清题或删题后，只有已经消费写许可的原请求可继续接收本次响应。当前会话、主体、授权代次、连接修订和实例仍有效且评论号可信时，才可补入一次加密回执。不能由此查原文、追加读回或补写。原操作号不可用于新决定，卡片、详情和查证接口不返回归档内容。回滚前按[兼容说明](../shared/compatibility.md#新版私聊的升级与回退)处理在途事项。

## 任务话题

节点从本人原文识别明确的长期跟进或分阶段汇报要求。普通委托登记或脱离生成、个人消息入队、受管命令登记时，分别核对原回合、消息或已确认的来源。只有首次可信登记可在协调事务内[建立关联](../../packages/bot-runtime/src/coord-topics.ts)。同名、同会话、调用工具、子代理数量和执行时长均不能单独触发。只有长期措辞而没有可登记的委托时，按原聊天处理。无法安全提取名称时显示通用标题。

`coord_topic` 以目标为主键，仅保存入口与管理状态。普通聊天列表优先保留原有名额，剩余位置合并任务摘要。已有关联在列表放不下时仍可由原卡或中心访问。删除任务话题清除关联 ID，保留原目标，迟到结果不补建。清空发起聊天遵循下节规则，另保留不可还原正文的来源摘要用于去重。

在同一 SQLite 写事务中按候选修订和当前授权复核归档条件。查看不会延长保留期。显式恢复同一入口会重新计时，原有完成事实仍保留。新增事项才重新打开目标、清除完成标记并提升修订。见[配置与回退](../shared/compatibility.md#任务话题升级与回退)。

## 原话题跟进

清空或删除前在本地账本登记话题，阻止旧确认越过下一次写入边界。话题索引清理、可见目标删除、未决材料释放、私有查证和撤销记录转存共用一次 SQLite 事务。若在 Mastra 与账本两次写入之间崩溃，重启时保守作废该话题的协调内容，不能据此推断两库消息均已删除。已清空的回合不能从内存订阅重放。

同一次协调事务内，按目标保留全部事项的事件。本人审批优先于同批尚未发出的阶段提醒，已有工作台审批时不再从 Bot 提醒。不同目标、独立审批、时间相同但分属不同事务的事件分别处理。历史补录保持静默。

仅可重新核实的普通派发可脱离生成回合。待办与回合结算同事务，认领先于原动作恢复。临时工具引用、聊天内容和后续模型输出都不能替代原绑定。事件和唯一提醒记录一起提交，后台重试只发送同一提醒。状态追问命中授权快照时直接答复，多项时提示选择。自动观察依赖有效业务连接。参见[启用与回退](../shared/compatibility.md#异步跟进的启用与回退)。

## 个人工作台调度

[个人调度工具](../../packages/bot-runtime/src/capabilities/personal.ts)仅供交互私聊使用。Bot 按明确指示、项目和版本、上下文连续性检查已授权主机、工作区及现有会话。候选不明时询问。一般事务可用已登记的默认工作区，新任务开独立会话，继续任务沿用原会话。工具只投递当前本人文字原文，按回合预留首发意图。已尝试创建而回执丢失时，先核对目标主机已有会话。

[节点队列](../../packages/bot-runtime/src/personal-queue.ts)保留独立的发送意图和修订号。正常完成且原生待发为空才接续。等待人处理、停止、失败、授权失效、主机不可用、写入冲突和结果未知均阻断继续投递。个人工作台与下述受管任务分开，详见[线协议](../shared/protocol.md#个人工作台队列)。

本文记录独立 Bot 运行时、工作台与 Bot 的权限模型，以及各阶段实现与验收。M0–M4 落地 `/bot/v1` 线协议、`ledger.sqlite`、只读隔离浏览器、Gateway 双轨控制面及零正文推送，并在 Android 提供双形态首页和免 Tailnet 的 Bot 会话。M4.5 增加个人 Bot 自建，账号级治理随后在 Gateway v16 引入。Gateway schema 19 引入多人协作群（见 [§16](#16-phase-4b-多人协作群)）。Phase 2 在 Phase 1 基线 `200f7ab` 上接入应用连接器和无人值守只读能力。Phase 3 在 `2c982d9` 上接入 Bot 调度 DSH 主机（见 [§14](#14-phase-3bot-调度-dsh-开发主机)）。真实环境验收见[功能现状](../shared/feature-matrix.md#phase-3-验收状态)。[系统架构](../shared/architecture.md) · [Bot–Bridge–DSH 接入规范](../shared/bot-bridge-extension.md) · [公网平台协议](../shared/platform.md) · [安全与权限](../shared/security.md)

## 受管任务与原命令核对

[受管任务](../shared/protocol.md#受管任务协议)使用独立的私聊状态和短租约。节点任务记录保存来源标识与摘要，按原账号、Bot、话题从 Mastra 回读本人消息。模型未挂载受管执行工具。受管命令仅支持 Node.js 主线程，查询中断后由本人主动核对原命令。直接追加和明确重新确认的区别见[权限与恢复边界](../shared/security.md)。

DSH `0.4.0-rc.1` 下，生产 Bridge 可按配置发现任务目标。受管写入仍限具备[主机资源互斥](../bridge/development.md#主机资源互斥)的隔离测试，开启 `platformTaskWritesEnabled` 也只启用发现。普通派发、个人队列和受管任务各自核验授权。

[任务宿主](../../packages/dsh-mobile-bridge/src/task-cordis-host.ts)在绑定时记录电脑、工作区、环境和本机目录的物理身份摘要。向已有会话派发时还要核对会话的唯一归属、执行主机和实际可写目录。远端执行、多根目录或身份不明时不派发。冷会话的 `queue=null` 表示队列未知。核对原命令时，宿主只采信能与原始日志对应的事件，内存里临时补齐的中断记录不能证明命令结束。

**升级或更换目录后**，若旧环境摘要与当前身份不符，同一环境修订下该目标不能用于新派发。先在原电脑核实仓库、工作区 ID 和[本机映射](../bridge/development.md#环境检测)，再在 Gateway 的[本人研发环境](../gateway/operations.md#本人研发环境)保存对应项目实例，等 Bridge 按更高的 `environmentRevision` 重新探测。仅刷新目录或重启节点不会提高环境修订。

新修订只供重新核实目标。旧绑定或原执行记录缺少身份摘要时，Bridge 保留账本，不按同名工作区、相同路径或当前环境补认旧任务。原命令无法核实时保留未知，已占用的资源继续受保护。不要重发命令或清空账本来解除占用。相关边界见[任务回归用例](../../packages/dsh-mobile-bridge/test/cet076-task.test.mjs)。

[任务入口](../../packages/bot-runtime/src/transport.ts)复核本人受管技能空间与私聊身份，拒绝已绑定业务空间的话题。执行和队列限主话题。首派分开确认与发送，续发只投递未受理的后缀。节点不自动排队、重试任务命令或并发写。节点失联时保留原命令保护，恢复流程见[停写恢复点](../../deploy/bot-runtime/README.md#节点停写恢复点)。

节点内部通过 `TaskCommands.status` 查证当前上下文的原命令。调用方提供可信的任务、命令和请求标识，查询回调仅接收命令元数据和请求号。`send` 保留显式发送语义，可能在恢复绑定后继续提交首条消息，禁止用它实现只读入口。本人在任务详情通过 `bot/task/status` 查证原命令，需要协商 `bot/v1/tasks-execute`，不向模型开放。

新任务在首次准备时建立 `commandHead`，新增意图与命令顺序摘要在同一事务写入。详情、原命令读取、状态核对和后续投递均须检查历史。日志与索引同时丢失中段也会与摘要冲突。摘要无法发现整库一致回滚。只读接口及权限见[受管任务协议](../shared/protocol.md#受管任务协议)。

重复发送遇到已有命令时复用同一查证逻辑。来源适配器须在最后一次异步读取后通过 `matchesSnapshot` 同步验证全部有序原文、限制与目标，缺少能力或返回异步结果时拒绝查证。[传输层](../../packages/bot-runtime/src/transport.ts)提供本人消息与目标的同步复核。首次发送前同样要求同步复核完整原文和目录，不能只检查增量。采用绑定前核对已保存的原命令回执和独立绑定摘要。节点在首次意图事务内保存 `firstCall`。回执投影失败后继续保护上下文，原调用停止后可在事务内转入同一命令的 `statusCheck`。查证不得用旧的 `accepted` 解锁已标记为需要进度证明的消息。已记录的可信回合、阶段和序号构成恢复时的进度下界。独立查证仍可读取在途命令。

- **日期**：2026-12-01
- **适用范围**：新增独立模块 `packages/bot-runtime`（规划为独立第四产品 `bot/vX.Y.Z`），以及 `packages/mobile-protocol`、`packages/gateway`、`apps/mobile`（含 Android 原生公网 WSS 通道增量）的对接；`packages/dsh-mobile-bridge` 保持零改动。
- **关联文档**：[系统架构](../shared/architecture.md) · [公网平台与 mobile/v3](../shared/platform.md) · [安全与权限模型](../shared/security.md) · [业务与更新协议](../shared/protocol.md) · [兼容与依赖](../shared/compatibility.md) · [独立发布规范](../releases.md) · [本机 macOS 工具链](../shared/local-toolchain.md) · [App 视觉与交互规范](../app/ui-style.md) · [手机控制](../app/device-control.md)

---

## 0. 设计摘要（TL;DR）

1. **产品交互目标与 V1 收敛边界**：Cetus 同时承接两类心智——面向普通用户的 **Personal Agent / Bot（极简持续主会话、白名单模型、定时任务、只读隔离浏览器）** 与面向开发者的 **DSH 工程工作台（多主机、工作区树、Diff 审查、分叉、本地预览）**。App 首页按权限自然分流：仅获 Bot 授权的普通用户只见 Bots（且免 Tailnet 入网门槛）；同时获工作台授权的用户看到“顶部 Bots + 下方工作台”共存视图。**V1 收敛为 `core + search + 只读隔离浏览器（含截图与确认卡片）`、每 `(botId, accountId)` 单一持续主会话**；多租户站点登录与人工接管、工作台快捷置顶入口、`media-openfilm` 明确排入 V1.1 / M5。
2. **核心解耦决策**：**Bot 与 DSH 彻底解耦**。DSH + Bridge 继续专注做工程工作台，不承载多用户 Bot 逻辑，也不破坏现有 `exclusive` 固定 owner 域的安全铁律；Bot 由独立的 Node.js + TypeScript 服务 `packages/bot-runtime` 托管，可单独部署在服务器/容器，也可与 DSH 在同一台物理机上经容器隔离并排运行。
3. **三轨正交权限模型与有界退权**：Gateway 统一管账号、已审核手机与授权画布，往下拆成三条互不隐含的轨道——① DSH 工作台权限（现有 `Membership + PhoneGrant` 不变）；② Bot 使用权限（新增账号级 `BotGrant` + 绑定登录/设备的 `BotLease`）；③ 手机本机权限（现有 `ControlService` 不变）。所有撤销语义定义为可验证的有界 SLA（`pollInterval ≤ 30s` + 在途逐帧检查 + 定时触发前二次复核 + Gateway 失联超策略有效期 fail-closed）。
4. **传输信任链与安全基线**：Bot 节点使用独立公网域名接入（如 `wss://bots.example.com/bot/v1`，保持现有 Gateway [Caddyfile](../../deploy/Caddyfile) 拒绝 Bot 业务 WebSocket 升级 的安全不变量）。公网节点采用「系统 CA + SNI/主机名校验 + 禁 3xx + 基于 Gateway 签名 `BotBinding.nodePublicKey` 的双向 Ed25519 握手」；`bot-runtime` 硬性禁用任意 Shell/脚本执行，所有能力按能力包白名单装配，浏览器经**每上下文进程内防 SSRF/DNS 重绑定过滤代理**与容器化边界隔离。
5. **引擎选型与可控边界**：选用 **Mastra 核心公开包（仅使用 Apache-2.0 覆盖包与子路径，严禁导入任何 `*/ee` 商业许可子路径）** 作为 `packages/bot-runtime` 默认执行内核，精确锁定 `1.86.0` 基线；外层通过 `BotEngine` 接口、`ledger.sqlite` 安全与控制真源（与 Mastra `mastra.sqlite` 物理分库）和 `schedules.prepare` 退权钩子严守边界。

---

## 1. 背景与解耦动机

### 1.1 两种交互范式的边界

当前 Cetus App（见[视觉规范](../app/ui-style.md)）以 `电脑（Host） → 工作区（Workspace） → 会话（Session）` 为主轴，对多机、多仓库并行开发的重度用户高效且边界清晰；但对非技术普通用户而言，发第一句话前需要跨过电脑选择、工作区选择、模型/预设/权限配置等工程决策，且[本机助手](../../apps/mobile/src/screens/LocalAssistantScreen.tsx)藏在侧栏，体验割裂。

两类任务本质上对应不同的上下文锚点：

| 维度 | Bot（Personal Agent 范式） | DSH 工作台（工程控制台范式） |
| --- | --- | --- |
| **上下文锚点** | 具名角色、持续主聊天、长期记忆、定时例程 | 真实代码目录、Git 分支/工作区、多并发工程会话 |
| **典型任务** | 信息检索、网页只读浏览与整理、定时汇报、后期素材剪辑、手机本地事务 | 写代码、审回合/工作区 Diff、分叉试验、本地网页预览与截屏反馈 |
| **面向人群** | 普通用户 & 开发者日常碎片委派 | 开发者 / 运维 / 宿主机固定 Owner |
| **主机依赖** | 7×24 常驻节点（服务器/容器/常开机），弱化机器拓扑，免 Tailnet 门槛 | 直连用户真实电脑，强显式展示电脑与目录边界，走内嵌 Tailscale |

### 1.2 为什么将 Bot 与 DSH 解耦

如果把面向普通用户的托管 Bot 塞进现有的 DSH + Bridge：
- 现有 `exclusive`（固定 owner）实例绑定了唯一 `fixedOwnerDomainId` 与单一 `exclusiveOwnerAccountId`（见[平台协议](../shared/platform.md#mobilev3-握手与固定-owner)与 [platform-admission.ts](../../packages/dsh-mobile-bridge/src/platform-admission.ts)），admin 也没有隐式业务权限，不得混入其他账号的主体授权；
- DSH 并非面向多租户 Bot 设计（无原生 Bot 实体与隔离记忆，`selectModel` 在 DSH `0.2.2-rc.4` 会顺带改写宿主全局新会话默认模型，见[协议 §5.1](../shared/protocol.md#51-方法总表按实际能力协商的业务白名单)）；
- 在跑着个人代码仓库、SSH 密钥与管理员浏览器的真实开发机上向第三方普通用户暴露代理执行面，横向隔离与安全审计成本过高。

将 Bot 独立为 `packages/bot-runtime` 后：
- **DSH 与 Bridge 零污染**：保持现有工程能力、协议与安全不变量原封不动；
- **进程与容器级隔离**：普通用户使用的 Bot 可直接部署在独立服务器或容器，完全不触碰开发机环境；
- **免 Tailnet 门槛**：公网托管的 Bot 节点直接经公网 HTTPS/WSS 接入，普通用户无需等待内嵌 Tailnet 与个人电脑在线即可对话。

---

## 2. 逻辑实例与物理部署模型

在逻辑服务与权限层面，**DSH 实例**与 **Bot 节点**各自独立；在物理机器层面，两者可按需单独部署或同机容器化并排运行：

- **DSH 实例（`hostId`）**：对应一个 `DSH + dsh-mobile-bridge` 工作台进程，维持现有 `exclusive` / `shared` 两种模式；不承载 Bot 逻辑或调度开销。
- **Bot 节点（`nodeId`）**：对应一个独立的 `packages/bot-runtime` 服务进程（生产建议容器化部署）。**单个 Bot 节点可同时托管 1..N 个不同职责的 Bot 定义**（如检索 Bot、只读浏览 Bot、后期剪辑 Bot），并在内部按 `(botId, accountId)` 为每位授权用户劈出隔离运行上下文。
- **手机本机 Bot（`local:assistant`）**：继续运行在 Android App 本地（见[手机控制](../app/device-control.md)），不依赖远端实例授权，在首页顶部与远端 Bots 统一展示。

典型部署组合：

| 物理节点 | 部署内容 | 隔离与安全要求 |
| --- | --- | --- |
| 开发者主力机 | 仅 `DSH + Bridge`（`exclusive`） | 纯个人工程工作台，零 Bot 负担 |
| 云服务器 / Docker 主机 | 仅 `bot-runtime`（独立公网子域 + 反代） | 7×24 在线，服务多名普通用户；非 root 容器、内盘数据卷、无宿主敏感挂载 |
| 家庭常驻机（如 Mac mini） | `DSH + Bridge` 与 `bot-runtime` 同机并排 | `bot-runtime` 必须运行在独立容器/独立 OS 用户与受限数据目录，严禁共享宿主个人目录、浏览器 Profile 或 Docker socket |

---

## 3. 三轨正交权限模型、粒度边界与退权 SLA（ADR-2）

Gateway 继续作为唯一的公网账号与设备审核控制面，往下派生三条互不隐含的授权轨道：

```text
                       ┌──────────────────────┐
                       │     User (Account)   │
                       │  + 已审核手机 (Phone) │
                       └──────────┬───────────┘
                                  │
       ┌──────────────────────────┼──────────────────────────┐
       │ 轨道 1：工作台权限（不变）  │ 轨道 2：Bot 权限（新增）   │ 轨道 3：手机本机（不变）
       │ Membership + PhoneGrant  │ BotGrant (账号级)         │ Android ControlService
       │                          │ + BotLease (绑定设备/登录) │
       ▼                          ▼                          ▼
┌────────────────┐       ┌──────────────────────┐    ┌─────────────────┐
│ DSH 实例       │       │ Bot 节点 (nodeId)     │    │ 手机本机 Bot     │
│ (hostId)       │       │ ├── Bot A (检索)      │    │ (local:assistant)│
│ exclusive /    │       │ ├── Bot B (只读浏览)   │    │ 仅操作手机本机   │
│ shared         │       │ └── Bot C (后期剪辑)   │    │ 授权资源         │
│ └── 工作区树    │       │       ↓ 按用户目录隔离 │    └─────────────────┘
│ └── 会话 ACL   │       │  (botId, accountId)   │
└────────────────┘       │  独享主会话/记忆/沙箱  │
                         │  浏览器 Profile/配额   │
                         └──────────────────────┘
```

### 3.1 角色与体验分流矩阵

| 用户权限组合 | Gateway 授权连线 | App 首页表现 | 权限与网络边界 |
| --- | --- | --- | --- |
| **普通用户（仅 Bot）** | 仅授 `BotGrant(nodeId, botId, accountId)`，无任何 DSH `Membership` | **纯 Bot 界面**：仅展示「手机本机 Bot + 获授权的远端 Bots」，完全隐藏电脑栏与工作台 | 手机登记获批即进首页，**不触发 Tailscale Overlay 入网**；仅可使用授权 Bot 内的对话、白名单模型、个人定时任务与勾选能力包；零脚本权 |
| **纯工作台用户** | 仅授 DSH `Membership + PhoneGrant` | 保留完整 DSH 工作台（本机助手提至顶部轻入口或保留原位） | 与现有 Cetus 行为完全一致，按需启用 Tailscale |
| **双形态用户** | 同时持有 DSH 授权与 `BotGrant` | **顶部 Bots + 下方工作台共存** | 碎片问答、定时巡检与网页整理走顶部 Bots（公网 WSS）；代码开发与 Diff 审查走下方工作台（内嵌 Tailscale）；两边授权与撤销完全独立 |

### 3.2 授权粒度与 Epoch 分工（明确账号级 vs 设备级）

为避免概念冲突，权限粒度与撤销动作严格拆分为两层：

1. **账号级授权 `BotGrant`**：主键为 `(nodeId, botId, accountId)`，记录 `role ("manager" | "user")`、`status ("enabled" | "disabled" | "revoked")`、`grantEpoch`、`revision`、`actorId`、`updatedAt`。决定该账号是否可使用该 Bot。
2. **登录与设备级租约 `BotLease`**：由 `POST /api/v1/bot-connect` 签发，同时绑定 `accountId`、`loginSessionId`、`registrationId`、`deviceId`、`deviceKeyFingerprint` 以及四维严格比对的 `authEpoch = { account, node, registration, botGrant }`。
3. **撤销影响的精确边界**：
   - **停用/撤销单台手机登记**：推进该手机的 `registrationEpoch`（并同步至节点策略）。仅使该手机的 `BotLease` 与活跃 WSS 连接失效，**不影响该账号下其他已审核手机，也不改变账号级 `BotGrant` 或后台定时任务**；
   - **单次登录退出 / 改密码**：向节点下发 `login-revocation`（保留至 `maxIssuedLeaseExpiresAt + replayRetention`），仅踢掉对应 `loginSessionId` 的连接与租约；
   - **撤销 `(nodeId, botId, accountId)` 的 `BotGrant` 或停用账号**：推进 `botGrantEpoch` 或 `accountEpoch` 并同步至节点；触发在途流中止、拒绝新连接/新回合、**暂停该用户在该 Bot 下的全部活跃定时任务**、停止推送投递并通知 App 退役本地缓存；单只 Bot 撤销不影响该用户其他 Bot 或 DSH 工作台权限。

### 3.3 多用户隔离与有界退权 SLA（可验证口径）

1. **按 `(botId, accountId)` 作用域隔离**：
   - 每位使用者在 `bot-runtime` 内拥有严格独立的主会话 `threadId`、记忆作用域（`resourceId = "${botId}:${accountId}"`）、用户沙箱目录（`bots/<botId>/users/<accountId>/`）、浏览器 `userDataDir`（目录级隔离；节点进程本身运行于独立容器/OS 用户内）与定时任务归属；
   - 严禁多人共用会话或可写记忆文件（防数据泄露与跨用户间接提示词注入），严禁把管理员个人私密 MCP/OAuth 凭据注入多用户 Bot（防困惑代理人越权）。
2. **有界退权 SLA 与 Fail-Closed 不变量**（替代不严谨的“瞬时全局生效”表述）：
   - **同步与有效期预算**：节点控制面长轮询间隔 `pollInterval ≤ 30s`（单次长轮询 `waitMs ≤ 25s`，对齐现有 Gateway）；`BotLease` 最长有效期 `≤ 24h`（受 `loginAbsoluteExpiresAt` 截断）；签名策略快照 `BotNodePolicySnapshot` 独立有效期 `≤ 24h`；
   - **新请求上界**：撤销提交并经控制面同步后，新连接与新回合在 `pollInterval + 本地围栏处理延迟`（目标 ≤ 30s）内被拒绝；
   - **在途流围栏**：活跃流式回合在每次 chunk 发送、每次工具调用前后及心跳周期复核当前有效策略中的 `authEpoch` 与 `loginRevocations`，一旦不匹配立即触发 `AbortSignal`、中止模型/工具调用、下发 `bot/access/revoked` 并关闭对应连接/范围；
   - **定时任务触发前强复核**：不单靠一次性 `suspendAllForUser`；每次定时任务触发前必须经 `schedules.prepare` 复核当前有效策略与 `ledger.sqlite` 归属状态，失权即返回 `null` 跳过并标记暂停；
   - **Gateway 失联 Fail-Closed**：当节点离线或 Gateway 不可达导致当前签名策略快照超过 `expiresAt`，或节点可信时间失效时，节点**立即停止受理新请求、中断在途流并跳过所有定时任务**，严禁拿“最后一次缓存策略”无限续用。
3. **本机手机控制严守边界**：远端 `bot-runtime` 一律禁止反向调用用户 Android 手机控制能力；手机自动化继续仅由本机助手在 [ControlService](../../apps/mobile/src/device/control-service.ts) 的系统权限与资源级授权下执行。

---

## 4. Bot 能力包、配额风控与浏览器隔离架构（ADR-4）

每个 Bot 的可执行边界由节点管理员以**能力包（Capability Packs）**静态声明，对普通使用者只读锁死，不可在客户端提权。

### 4.1 能力包定义与分期范围

| 能力包 | 覆盖能力 | 落地阶段 | 强制护栏 |
| --- | --- | --- | --- |
| `core`（默认） | 单一持续主会话对话、允许清单内模型切换、个人隔离记忆、threaded 个人定时任务（含确认卡片）、附件与交付物 | **V1（M1）** | 按 `(botId, accountId)` 隔离会话/记忆/沙箱；校验 `allowedModels`；强制回合/token 与任务配额；触发前二次核权 |
| `search` | 联网检索、管理员指定的只读知识库 / 公共只读 MCP | **V1（M1）** | 仅只读工具；禁止注入管理员个人私密凭据；限制返回字节、单次超时与日调用配额 |
| `browser` | 公网只读网页浏览、文本/结构提取、页面截图与受控操作确认卡片 | **V1 只读（M2）**；登录/MFA 人工接管归 **V1.1** | 见 §4.2 五道浏览器护栏与进程内防 SSRF 过滤代理 |
| `media-openfilm` | 只读素材引用（可对接只读 NAS 目录）+ 用户专属项目目录编辑 + 白名单 `openfilm` / `ffmpeg` 工具 | **M5 后期扩展** | 无 Shell 拼接（全部经固定参数 `execFile`，沿用 [workspace-review.ts](../../packages/dsh-mobile-bridge/src/workspace-review.ts) 范式）；渲染期 Chromium 彻底断网并锁目录；并发队列、时长与磁盘上限 |
| `host-script`（任意脚本 / Shell） | 任意命令行、宿主机目录读写、Git / DevPreview | **在 `bot-runtime` 硬性禁用** | 仅归属 DSH 工作台，走现有 `exclusive` / `shared` 协议 |

### 4.2 隔离浏览器五道硬护栏与防 SSRF 过滤代理（ADR-4）

[platform-webhook-net.ts](../../packages/gateway/src/platform-webhook-net.ts) 针对的是单次 HTTPS POST；而 Chromium 浏览器存在 3xx 重定向、iframe、XHR/fetch、WebSocket、Service Worker、WebRTC 及 DNS 重绑定等绕过面，仅靠 `page.goto()` 前置 URL 检查或 `page.route()` 均不足以防守公网多租户风险。

因此 `browser` 能力包（直接基于 `playwright-core@1.65.1` 封装，不依赖外部未审阅封装）必须同时落实五道防线：

1. **进程内每上下文防 SSRF / 防 DNS 重绑定过滤代理（核心防线）**：
   - `bot-runtime` 在进程内启动受控 loopback HTTP/CONNECT 过滤代理（随机端口 + 每浏览器上下文独立随机代理凭据），启动 Chromium 时强制经该代理出网并禁用代理绕过与 WebRTC 本地 IP 泄露；
   - 代理层对所有 HTTP 请求、HTTPS `CONNECT` 隧道、3xx 跳转目标及子资源/WebSocket 目标执行与 [platform-webhook-net.ts](../../packages/gateway/src/platform-webhook-net.ts) 一致的校验：仅放行公网 DNS 名称（拒绝裸 IP、`.localhost`、`.local`、`.internal`、`.ts.net` 等保留后缀）与允许端口 → 解析全部 A/AAAA 记录并确认**每条记录均为公网单播地址**（拒绝 `127.0.0.0/8`、`::1`、RFC1918 私网、`169.254.0.0/16` 链路本地/云元数据、`100.64.0.0/10` CGNAT/Tailnet、`fd7a:115c:a1e0::/48` 等）→ **由代理锁定已校验 IP 建连并保留 TLS SNI 校验**，彻底消除 DNS 重绑定窗口。
2. **协议与下载硬拦截（`context.route` + 下载拦截）**：
   - 通过 `context.route('**/*', ...)` 硬禁 `file:`、`chrome:`、`chrome-extension:`、`data:`（顶层导航）、`javascript:`、`blob:` 越界访问；
   - 拦截所有文件下载，仅允许写入当前用户沙箱 `bots/<botId>/users/<accountId>/downloads/`，强制单文件上限、总磁盘配额与安全文件名重写，严禁自动执行下载文件。
3. **目录级 Profile 隔离 + 容器化运行边界**：
   - 按 `(botId, accountId)` 分配独立 `userDataDir`（属目录级隔离，绝不借用宿主机个人浏览器 Profile）；空闲超时自动关闭并回收内存；
   - 生产与同机部署时，`bot-runtime` 与 Chromium **必须运行在独立非 root 容器 / OS 用户内**，禁止挂载宿主敏感目录、禁止挂载 Docker socket、禁止无依据开启 `--no-sandbox`；退权清理时同步删除对应 `userDataDir`（V1.1 若允许登录态持久化，须额外设计 Cookie 落盘加密）。
4. **并发、超时、域名风控与滥用审计**：
   - 限制单节点最大并发浏览器上下文数（默认 2–4）、单步导航超时（默认 20s）、单回合浏览器使用时长上限；
   - 限制单用户对单域名的访问速率与日页面配额，支持节点级出站域名黑/白名单，防止节点公网 IP 被滥用为爬虫或攻击跳板；
   - 审计日志仅记录 `(nodeId, botId, accountId, targetHost, action, outcome)`，不记录页面正文、表单内容或 Cookie。
5. **V1 只读边界与敏感动作审批分流**：
   - **V1 仅开放公网只读浏览、内容提取、截图交付**，不提供多租户凭据托管、自动登录或 MFA 实时接管（排入 V1.1）；
   - 若工具触发高成本/外部交互动作，经确认卡片由当前用户在 App 会话内显式确认（确认 ID 强绑定参数摘要，见 §6.3）；宿主机越界动作一律 fail-closed 直接拒绝，绝不向普通用户弹宿主机权限审批。

### 4.3 模型白名单、预算配额与数据生命周期

1. **模型白名单与用量预算**：
   - Gateway 按账号分配 `allowedModels` 与默认模型。节点将分配结果与本地模型目录取交集。用户偏好保存在 `ledger.sqlite` 的 `(botId, accountId)` 记录中。
   - 节点模型目录从已开启能力发现的提供商获取图片模态和思考档位，并按完整模型 ID 应用 `bots.json` 的 `models[]` 覆盖。App 协商 `bot/v1/reasoning` 后可选择档位，配套的 `bot/v1/model-options` 可在原连接读取更新。选择随模型偏好存入 `user_model_prefs.reasoning_effort`。省略档位会将选择改回模型默认值。引擎在回合启动时校验当前档位，已移除的档位按模型默认值执行。OpenAI 兼容端点通过 `reasoning_effort` 接收所选档位，指定 `modelOverride` 的单次回合采用该模型默认档位。[Bot 模型选项协议](../shared/protocol.md#bot-模型选项协议) · [节点配置](../../deploy/bot-runtime/README.md#模型目录与热更新)
   - 节点级配置每用户单 Bot 的**每日回合数上限、每日 token 预算（或成本上限）、并发回合数（默认单用户单 Bot 串行 = 1）**与搜索日配额，超限返回明确配额错误码，防止节点运营者 API 账单失控。
2. **定时任务配额与确认**：
   - 用户可通过面板或对话管理定时任务，但 `bot-runtime` 强制校验：① 仅绑定当前 `(botId, accountId)` 主会话；② 单用户单 Bot 活跃任务数上限（默认 5 条）；③ 最短触发周期下限（默认 ≥ 30 分钟）与单次运行超时；
   - **对话中创建/修改定时任务**由 `bot-runtime` 自研白名单工具实现，并配置 `requireApproval: true`，必须经 App 确认卡片由用户确认后才落盘生效（不依赖 Mastra Code 实验性内置工具）。
3. **服务端与客户端数据生命周期**：
   - **服务端保留与清理**：可配置消息历史/记忆/交付物保留策略（默认附件与下载沙箱设容量配额并按 LRU/TTL 清理）；支持用户主动清空个人记忆或删除个人定时任务；
   - **退权后的数据处置**：撤销 `BotGrant` 时先立即冻结访问、中止在途流、停摆定时任务并清理活跃浏览器上下文；服务端用户目录与历史/记忆进入 `revoked` 隔离态，按管理员显式清除指令或配置宽限期（如默认 7 天后自动物理擦除 `userDataDir`、沙箱文件、定时任务与记忆记录）执行销毁，并写入审计；
   - **备份一致性**：生产运维对 `ledger.sqlite` 与 `mastra.sqlite` 执行停写/在线 SQLite backup API 一致备份，恢复前按高水位核对，严禁混用不同时间点的两份库文件。

---

## 5. 引擎选型、Mastra 数据模型与 `packages/bot-runtime` 架构（ADR-3）

### 5.1 内核选型、许可合规与运行前提

在保持全栈 **Node.js + TypeScript + SQLite** 且规避 AGPL-3.0 传染的前提下，选定 **Mastra 核心公开包**，并落实严格的工程与许可约束：

1. **许可边界（修正说明）**：Mastra 仓库并非全局 Apache-2.0——其 `ee/` 子路径（如 `@mastra/core/auth/ee`、`@mastra/core/agent-builder/ee`、`@mastra/editor/ee`）受 Mastra Enterprise License 约束，而其余核心公开包均为 **Apache-2.0**。`packages/bot-runtime` **仅使用 Apache-2.0 覆盖的包与子路径，严禁导入任何 `*/ee` 路径**，并在 M0 增设静态检查守卫。
2. **已核实的 `1.86.0` 核心能力与运行前提**：
   - `@mastra/core/agent/durable`：原生 `createDurableAgent` / `DurableAgent`，提供可恢复流、崩溃恢复（`recoverActiveRuns()`）与优雅停机 `interrupted` 状态；
   - `@mastra/memory`：按 `resourceId × threadId` 隔离的历史、Working Memory、Observational Memory，并提供 `asUserTurn` 安全转义防多用户标签伪造；
   - `@mastra/core/schedules`：基于 `croner` 的持久化定时调度（自 `@mastra/core@1.50.0` 引入），提供全局 `ScheduleHooks`（`prepare / onFinish / onError / onAbort`）。**关键前提**：① 自定义 Node 服务启动时**必须显式调用 `mastra.startWorkers()`** 并在优雅停机时停止，否则计划只落库不触发；② 官方语义为 **best-effort（非 at-least-once）**，进程宕机或投递失败跳过该次触发且不自动重放，产品与文档明确接受此语义；
   - `@mastra/core/browser`：仅提供 `MastraBrowser` 抽象基类与 `ScreencastStream`（为 V1.1 人工接管预留），V1 浏览器执行由自研 `playwright-core` 管理器承担；
   - `@mastra/mcp` 与 `@mastra/libsql`：标准 MCP Client 与 libSQL 本地文件存储。`@mastra/libsql` 依赖 `@libsql/client` 平台原生包，M0 须实测本机 macOS arm64 与 Linux 容器（生产采用 **Debian/glibc** 基础镜像，避开 Alpine/musl 原生绑定兼容风险）的安装、体积、`pnpm-workspace.yaml` `allowBuilds` 审阅与热备方式。
3. **Node 版本约束**：`@mastra/core@1.86.0` 要求 `node >= 22.13.0`（本仓库根 `engines` 为 `>=22`，推荐开发与生产基线锁定 Node `24.22.3`）。

#### 已锁定的初始依赖基线

| 包名 | 锁定版本 | 说明 |
| --- | --- | --- |
| `@mastra/core` | `1.86.0` | 稳定版（Apache-2.0 非 EE 子路径）；内置 Model Router（含 OpenAI / OpenAI-Compatible，支持本机 Ollama 联调）、Durable Agent、Schedules |
| `@mastra/memory` | `1.41.3` | 稳定版（Apache-2.0）；含 `asUserTurn` 与 prompt cache 修复 |
| `@mastra/mcp` | `2.11.0` | 稳定版（Apache-2.0）；peer 要求 `zod ^4.2.0` |
| `@mastra/libsql` | `1.32.0` | 稳定版（Apache-2.0）；peer 要求 `@mastra/core >= 1.86.0`，含 `@libsql/client` |
| `zod` | `^4.2.0` | 满足 `@mastra/core` 与 `@mastra/mcp` 共同 peer 约束 |
| `playwright-core` | `1.65.1` | 严格匹配本机共享工具链预装 Chromium Headless Shell rev 1255 |
| `ws` | `^8.22.0` | 与根包对齐的 `/bot/v1` WebSocket 服务端传输（配 devDep `@types/ws@^8.18.0`，零新增构建脚本） |

升级策略：精确锁死上述正式版（不用 `^` 跨 minor，不跟 `-alpha`）；待 `@mastra/core@1.87.0` 正式发布后整组评估升级并同步切换仓库外只读参考仓 tag（见[本机工具链](../shared/local-toolchain.md#仓库外参考源码只读)）。

### 5.2 Mastra 多租户数据模型与双库一致边界（ADR-3）

经核实 `/Volumes/EXT-1TB/agentPrograms/mastra/packages/core/src/schedules/schedules.ts` 源码：**threadless agent schedule 禁止传入 `resourceId`（传入会抛 `SCHEDULES_THREADLESS_OPTIONS`）**；而 **threaded agent schedule 强制绑定 `threadId + resourceId`**，且 `mastra.schedules.list({ agentId, resourceId, threadId })` 原生支持按 `resourceId` 过滤。

据此锁定 V1 多租户数据模型与双库边界：

1. **单主会话 + 强制 Threaded Schedule**：
   - 每个 Bot 定义对应 1 个稳定 `agentId`（`bot:<botId>`）；
   - 每位授权用户在每个 Bot 下拥有唯一确定性主会话键：`resourceId = "${botId}:${accountId}"`，`threadId = "main:${botId}:${accountId}"`（协议与接口预留可选 `threadId` 便于未来扩展多会话）；
   - **V1 硬性禁用 threadless schedule**，所有定时任务均为 threaded schedule，创建时由外层强制注入 `(agentId, threadId, resourceId)`，绝不信任客户端传入的归属字段。
2. **双 SQLite 物理分库与真源定义**：
   - **`ledger.sqlite`（Node 内置 `node:sqlite`，安全与控制真源）**：存储签名策略缓存、可信时间高水位、`requestId` 幂等与回合 `intent` 表、用户模型偏好、日预算/配额计数、`scheduleId → (botId, accountId, threadId, status)` 权威归属表、确认卡片租约表、审计日志；
   - **`mastra.sqlite`（`@mastra/libsql`，引擎执行存储）**：存储 Mastra 消息历史、Working/Observational Memory、Durable run 状态与 Mastra 调度表。
3. **无跨库原子事务时的崩溃对账规则**：
   - **发送回合（`requestId` 幂等）**：先在 `ledger.sqlite` 持久写入 `intent(requestId, argsDigest, status='intent')` → 派发 Mastra 执行并标记 `dispatched` → 终态写入 `completed | cancelled | failed | incomplete`；若进程崩溃在 `dispatched`，重启对账标为 `unknown`，客户端须先拉取历史/状态对账，**绝不静默重放**；同 `requestId` 不同内容返回冲突错误；
   - **定时任务 CRUD**：先在 `ledger.sqlite` 校验配额并落 `pending` 归属记录 → 调用 `mastra.schedules.create/pause/delete` → 更新 `ledger.sqlite` 状态；进程启动时执行一次性对账清理孤儿记录；每次触发前 `schedules.prepare` 必查 `ledger.sqlite` 与当前有效策略——**凡 `ledger` 无活跃记录或已退权，直接返回 `null` 跳过并异步补偿暂停**。授权通过后，同一次 `prepare` 把该用户当前选择的模型（否则 `defaultModel`）和本回合只读工具放进唤醒 run 的 `requestContext`。需要确认卡片的工具（改定时任务、浏览器下载）不进入无人值守 run，避免挂起后无人批准；
   - **关于 `BotEngine` 可替换性的诚实边界**：`BotEngine` 隔离了协议、Gateway 与 App 对 Mastra API 的直接耦合；未来若更换内核，接口与上层代码可直接替换，但 `mastra.sqlite` 中已积累的聊天历史、记忆与调度表需要通过迁移脚本导出转换，并非“零迁移即插即换”。

### 5.3 `packages/bot-runtime` 目录与核心接口规划

```text
packages/bot-runtime/
├── package.json                 # @dsh-mobile/bot-runtime（遵循 src/ -> lib/ 构建约定）
├── tsconfig.json                # 继承 ../../tsconfig.base.json
├── tsconfig.build.json          # 输出 ./lib
├── src/
│   ├── index.ts                 # 进程入口、配置校验、mastra.startWorkers() 与优雅停机
│   ├── types.ts                 # BOT_RUNTIME_VERSION 与内部类型
│   ├── config.ts                # Bot 模板清单、本地模型凭据读取、能力包、预算与配额
│   ├── platform-sync.ts         # 对接 Gateway：节点登记、上报目录、长轮询策略/撤销与 ACK
│   ├── admission.ts             # 校验 BotLease、四维 authEpoch、loginRevocations 与在途围栏
│   ├── ledger.ts                # 自持 node:sqlite：策略/高水位、requestId 幂等、配额、schedule 归属、确认租约、审计
│   ├── engine/
│   │   ├── types.ts             # BotEngine 与 BotActorScope 抽象接口
│   │   └── mastra-engine.ts     # Mastra 封装：LibSQLStore / Memory / Durable Stream / Approval / Threaded Schedules
│   ├── capabilities/
│   │   ├── registry.ts          # 按能力包动态装配白名单工具（硬禁 Shell/任意脚本、禁 */ee）
│   │   ├── search.ts            # 联网搜索与只读知识库 MCP
│   │   ├── egress-proxy.ts      # 进程内每上下文防 SSRF / 防 DNS 重绑定过滤代理
│   │   ├── browser.ts           # 隔离 Playwright 管理器（Profile 目录隔离 + 代理绑定 + 下载配额 + 并发上限）
│   │   └── sandbox-fs.ts        # 用户沙箱目录 bots/<botId>/users/<accountId>/（含 realpath/O_NOFOLLOW 防逃逸）
│   ├── transport.ts             # `/bot/v1` WSS 双向认证握手、流式对话与附件/交付物安全端点
│   └── notifications.ts         # 回合终态/待确认/定时触发 → 调 Gateway Bot 推送（零正文泄露）
└── test/
    ├── admission.test.mjs       # 双向握手、越权、模型白名单、退权在途围栏与失联 fail-closed
    ├── ledger.test.mjs          # 幂等去重、未知不重放、预算/任务配额、崩溃对账与退权停摆
    ├── schedules.test.mjs       # threaded schedule 隔离、startWorkers 触发与 prepare 退权拦截
    └── browser-policy.test.mjs  # 过滤代理 SSRF/重定向/子资源/DNS 重绑定拦截、file:// 阻断与 Profile 隔离
```

#### 核心内部接口（`src/engine/types.ts`）

```ts
export type BotCapabilityPack = "core" | "search" | "browser" | "media-openfilm";

export interface BotActorScope {
  readonly nodeId: string;
  readonly botId: string;
  readonly accountId: string;
  readonly threadId: string; // V1 固定为 "main:${botId}:${accountId}"，预留多会话扩展
  readonly botGrantEpoch: number;
  readonly allowedModels: readonly string[];
  readonly capabilityPacks: readonly BotCapabilityPack[];
  readonly quotas: {
    readonly maxActiveSchedules: number;
    readonly minScheduleIntervalSec: number;
    readonly maxBrowserMinutesPerTurn: number;
    readonly maxDailyTurns: number;
    readonly maxDailyTokens: number;
  };
}

export interface BotEngine {
  start(): Promise<void>; // 含 mastra.startWorkers() 与孤儿任务对账
  stop(): Promise<void>;  // 优雅排空与停止 worker

  sendTurnStream(input: {
    scope: BotActorScope;
    turnId: string;
    requestId: string;
    text: string;
    attachments?: readonly BotAttachmentRef[];
    modelOverride?: string;
    signal: AbortSignal;
  }): AsyncIterable<BotStreamEvent>;

  cancelTurn(scope: BotActorScope, turnId: string): Promise<void>;
  respondConfirmation(input: {
    scope: BotActorScope;
    confirmId: string;
    turnId: string;
    toolCallId: string;
    decision: BotConfirmDecision;
  }): Promise<void>;

  listHistory(
    scope: BotActorScope,
    cursor?: string,
    limit?: number,
  ): Promise<BotHistoryPage>;

  listSchedules(scope: BotActorScope): Promise<readonly BotSchedule[]>;
  createSchedule(scope: BotActorScope, spec: BotScheduleInput): Promise<BotSchedule>;
  updateSchedule(
    scope: BotActorScope,
    scheduleId: string,
    patch: BotSchedulePatch,
  ): Promise<BotSchedule>;
  pauseSchedule(scope: BotActorScope, scheduleId: string): Promise<void>;
  deleteSchedule(scope: BotActorScope, scheduleId: string): Promise<void>;

  suspendAllForUser(botId: string, accountId: string): Promise<void>;
  purgeUserData(botId: string, accountId: string): Promise<void>;
}
```

---

## 6. 传输信任链与 `/bot/v1` 线协议规范（ADR-1 + P0-6）

[Bot 协议入口](../../packages/mobile-protocol/src/bot.ts)汇总[身份与签名](../../packages/mobile-protocol/src/bot-contracts.ts)、[WebSocket 帧](../../packages/mobile-protocol/src/bot-frames.ts)、[节点控制](../../packages/mobile-protocol/src/bot-node.ts)、[App 目录](../../packages/mobile-protocol/src/bot-directory.ts)、[个人 Bot](../../packages/mobile-protocol/src/bot-personal.ts)和[推送](../../packages/mobile-protocol/src/bot-push.ts)。包根继续提供这些公开契约，签名沿用 canonical JSON，各状态继续分别表达。

### 6.1 接入域与传输信任链（ADR-1）

1. **独立节点域名模型**：
   - Gateway 公网 origin（如 `https://platform.example.com`）继续保持 [Caddyfile](../../deploy/Caddyfile) 仅允许 Bridge 专用控制路径升级的约束（由 [deploy/platform.test.mjs](../../deploy/platform.test.mjs) 守护），不将 Gateway 变成数据面代理；
   - 每个 `bot-runtime` 节点拥有独立接入端点（例如独立子域名 `wss://bots.example.com/bot/v1`），在节点注册时向 Gateway 上报并经管理员审核；同机部署时由 Caddy 新增独立子域站点块反代至 `bot-runtime` 的 loopback 端口。
2. **`BotBinding` 信任载荷**（对齐 [PlatformBusinessBinding](../../packages/mobile-protocol/src/platform.ts) 字段模式）：
   - 字段包含：`schemaVersion: 1`、`platformId`、`platformOrigin`、`nodeId`、`botId`、`accountId`、`registrationId`、`deviceId`、`deviceKeyFingerprint`、`bindingId`（确定性域分离 SHA-256）、`transport ("public-wss" | "tailnet-wss")`、`socketUrl`、`tlsSpkiSha256B64`（`public-wss` 为 `null`；`tailnet-wss` 必填）、`nodePublicKey`、`nodeKeyFingerprint`、`definitionRevision`、`grantEpoch`、`leaseId`、`expiresAt`；
   - `public-wss` 仅接受标准公网 DNS `wss://<public-dns>/bot/v1`，拒绝 IP、`.ts.net`、userinfo、query、fragment 和非标准路径。`tailnet-wss` 校验托管网络地址和 TLS 公钥指纹。
   - 已有公网节点可[增加 Tailnet 入口](../gateway/operations.md#bot-可选-tailnet-入口)。Gateway 可在 HTTPS 响应中另带同节点的 `tailnetRoute`，原始 `BotBinding`、签名租约和握手内容都保持不变。手机先拨 Tailnet，只有打开前遇到明确网络故障或拨号超过 1.5 秒才可转公网一次。HTTP 拒绝、证书、身份和协议错误均禁止换路。
3. **为何 `public-wss` 不强 pin 叶证书 SPKI（运维与安全平衡）**：
   - 公网反代（Caddy / Let's Encrypt）每 60 天自动轮换叶证书及私钥，且 `bot-runtime` 运行在反代后方并不持有反代 TLS 私钥，硬 pin 叶 SPKI 会导致周期性自动断连；
   - `public-wss` 通过**两层叠加防御**保证防劫持与防冒充：① 传输层采用 Android 原生系统 CA + SNI/主机名校验 + 禁止 3xx 重定向；② 应用层完成基于 Gateway 签名 `BotBinding.nodePublicKey` 的 **Ed25519 双向握手**。即便发生 DNS 劫持或异常 CA 签发假证书，攻击者没有节点私钥也无法伪造 `node-proof`。
4. **节点侧信任锚与 `BotLease` 校验**：
   - `bot-runtime` 启动时从预配置的唯一 `platformOrigin` 经 `GET /api/v1/trust/keys` 与 `POST /api/v1/trust/time` 引导并持久保存 Gateway 统一信任状态（root 签名 keyset，schema 15 起 Bot 对象由 `bot` 域 leaf 钥签名，见[平台协议](../shared/platform.md#签名信任与密钥轮换)）与可信时间高水位（与 Bridge 完全同构）；
   - `BotLease` 使用独立 `purpose: "bot-lease"`、`audience: { kind: "bot-node", nodeId }`，内含 `botId, accountId, loginSessionId, registrationId, deviceId, deviceKeyFingerprint, authEpoch: { account, node, registration, botGrant }, policyRevision, issuedAt, expiresAt, loginAbsoluteExpiresAt`。节点本地离线验签并对照最新策略快照，无需按请求回查 Gateway。

### 6.2 `/bot/v1` 双向认证握手与通道绑定

复用 `mobile/v3` 的 4 步 canonical JSON 握手，所有 proof 共享 `offerDigest` 与 32 字节 `connectionNonce`，绑定 `(nodeId, botId, accountId, deviceId, registrationId, leaseId, bindingId)`：

1. **App → Node：`bot/offer`**：携带 `schemaVersion: 1`、`caps`、`binding`、`connectionNonce`、Gateway 签名的 `lease`；
2. **Node 校验**：核对 `lease` 签名、期限、`audience.nodeId`、`botId` 存在且启用、当前策略快照未过期、四维 `authEpoch` 严格相等、登录未撤销，以及 `binding` 主体字段一致性；通过后下发 **`bot/challenge`**（含 32 字节服务端 `nonce` 与节点私钥签名的 `node-proof`）；
3. **App 校验**：验证 `node-proof` 必须匹配 `BotBinding.nodePublicKey` 且绑定本次 `connectionNonce` 与 `offerDigest`；通过后以设备私钥回发 **`bot/hello`**（含 `app-proof`）；
4. **Node 校验并消费 challenge**：返回 **`bot/accepted`**（含 `BotContextV1`、协商 `caps`、`limits`、当前主会话 `threadId`、`activeTurn?`、`pendingConfirmations`、`modelCatalog`）；任一步失败以 **`bot/rejected`**（带结构化错误码）并关闭连接。

### 6.3 会话帧、断线恢复、确认卡片与附件契约（P0-6）

1. **核心 RPC 与服务端推帧**：
   - RPC 方法：`bot/turn/send`（含客户端 `requestId`、文本与已提交附件引用、可选白名单 `modelOverride`）、`bot/turn/cancel`、`bot/turn/status`、`bot/turn/subscribe`（支持 `afterSeq` 断点续订或快照恢复）、`bot/history`（游标分页，预留可选 `threadId`）、`bot/confirm/respond`、`bot/model/set`、`bot/schedule/{list,create,update,pause,delete}`、`bot/attachment/{begin,chunk,commit,abort}`、`bot/deliverable/read`；
   - 推帧：`bot/turn/started`、`bot/turn/delta`（严格单调 `(turnId, seq)`）、`bot/tool/progress`、`bot/confirm/request`、`bot/confirm/closed`、`bot/turn/terminal`（终态枚举：`completed | cancelled | failed | incomplete | unknown`）、`bot/access/revoked`。
2. **断线恢复与幂等**：
   - 重连握手成功后 App 调用 `bot/turn/subscribe({ threadId, afterSeq? })`：若仍在途且缓存连续则补发缺失 `seq` 事件；若缺口或已落盘则下发快照窗口与 `activeTurn` 状态；
   - `bot/turn/send` 同 `requestId` 在途合并、已落盘返回原结果、参数不一致返回冲突；断线导致结果 `unknown` 时禁止客户端静默另起新 `requestId` 重发。
   - `bot/v1/turn-status` 与上下文 `turnStatus: true` 支持 `bot/turn/status({ requestId, threadId })`。节点查询原 Bot 与账号在当前主会话的账本及在途状态，响应包含原请求 ID、状态与已知的回合 ID。进程重启时确认尚未派发的意图标记 `not_dispatched`，缺少记录或派发结果不明标记 `unknown`，普通未完成回合保留 `incomplete`。App 重连可查询并续订，旧端只提供历史参考。
3. **确认卡片强绑定（防重放与越权）**：
   - 服务端为每次敏感工具调用（如对话建定时任务、高成本外部操作）签发 `confirmId`，在 `ledger.sqlite` 绑定 `(nodeId, botId, accountId, turnId, toolCallId, argsDigest, expiresAt)`；
   - 审批响应必须携带匹配主体与参数摘要，**单次消费**、默认 TTL 5 分钟；超时、回合取消或用户退权立即退役并下发 `bot/confirm/closed`。
4. **附件与交付物安全边界**：
   - 附件走分片上传，单文件传输上限 20 MiB，默认单用户沙箱总量为 256 MiB，上传暂存 TTL 为 30 分钟。聊天实际可读 MIME 范围和解析限额见[节点输入配置](../../deploy/bot-runtime/README.md#图片和文档输入)。节点复核附件归属和字节摘要。原图与提取文字只在相关模型请求中注入，会话存储保留文字及附件标签。
   - 浏览器截图与输出文件通过已认证连接按 `deliverableId` 分片读取（校验当前连接归属与 `authEpoch`），绝不暴露无鉴权公网 URL。
5. **版本兼容与降级**：
   - 新 App 探测旧 Gateway（`GET /api/v1/app/bots` 返回 `404 / 405 / 501` 或 challenge 路由不支持）时在当前登录期缓存降级标记，隐藏远端 Bots 区（保留本机助手与原有工作台）；
   - 旧 App 对纯 Bot 账号无法展示 Bots；Gateway 管理台在为账号授予首个 `BotGrant` 时提示所需的最低 App 版本号。

### 6.4 `/bot/v1` 聊天能力协商

App 在 `bot/offer.caps` 提出 `bot/v1/chat-features` 时，新节点在 `bot/accepted.context.chatFeatures` 中返回实际接线状态。`webSearch` 和 `webRead` 分别取 `available`、`unconfigured` 或 `disabled`，表示已接入、缺少服务配置或当前策略未授权。`available` 表示节点已接线，调用时仍可能超时或用完账号额度。`defaultModel` 与 `imageModels` 受当次模型清单约束，`attachmentMimeTypes` 同时反映节点的格式支持、上传限制及是否存在图片模型。旧节点可能回显能力名，App 同时检查 `chatFeatures` 字段。[共享类型与校验](../../packages/mobile-protocol/src/bot.ts) · [部署配置](../../deploy/bot-runtime/README.md#公网搜索与网页读取)

`bot/v1/recent-history` 与上下文 `recentHistory: true` 允许 `bot/history` 请求带 `order: "recent"`。新页从最新窗口开始，页内按时间与消息 ID 正向显示，后续页使用当前 Bot 与账号主会话内的锚点游标向前翻页。旧请求继续使用原偏移方向。

`bot/v1/turn-sources` 与上下文 `turnSources: true` 仅控制来源展示。终帧和历史沿用现有可选字段，来源由实际结果与已校验附件生成。未授权服务不提供占位工具。新 App 依据本人私聊请求及管理权限独立判断连接入口。

文本输入沿用 `bot/turn/send`，图片与文档沿用附件引用。单次图片模型选用通过该请求的 `modelOverride` 提交，后续文字回合沿用原模型偏好。连接器授权与 Web 工具分别由各自的现行策略检查。

---

## 7. 跨模块对接与现网约束落实（Gateway ADR-5 + App + 运维发布）

### 7.1 `packages/gateway`（ADR-5：完整 Bot 控制面状态机与现网平滑升级）

Schema 从 v11 升级至 **v12**，完全独立于 `platform_control_hosts` 外键约束，同时复用现有 [platform-control.ts](../../packages/gateway/src/platform-control.ts) 的签名策略、操作账本与 outbox/cursor/ack 严谨范式，**不另起弱轮询协议**：

1. **独立表结构（对齐 `platform-control` 与 `platform-resources` 范式）**：
   - `platform_bot_nodes`：登记并审核 `bot-runtime` 节点公钥、状态（`pending / approved / rejected` × `enabled / disabled / revoked`）、`node_epoch`、`transport`、`endpoint`、`display_alias`、在线心跳及 `delivered_cursor / consumed_cursor / next_cursor`；
   - `platform_bot_registrations`：保存节点上报的脱敏 Bot 元数据（`node_id, bot_id, display_name, description, avatar, capabilities_json, allowed_models_json, status, definition_revision, report_revision, reported_at`），**绝不存储模型 API Key、系统提示词原文、聊天正文或本地路径**；
   - `platform_bot_grants`：保存 `(node_id, bot_id, account_id, role, status, grant_epoch, revision, actor_id, updated_at)`，完全独立于 `platform_control_members`；
   - `platform_bot_node_policies`、`platform_bot_node_operations`、`platform_bot_node_outbox`、`platform_bot_lease_max`、`platform_bot_revocations`：承载签名 `BotNodePolicySnapshot`、管理员操作账本、游标/ACK/unknown 重投及登录撤销保留期，审计统一写入 `platform_audit`；
   - `platform_bot_push_events`、`platform_bot_push_deliveries`、`platform_bot_webhook_deliveries`：解决现网 [platform-push-schema.ts](../../packages/gateway/src/platform-push-schema.ts) 中推送表强外键绑定 `platform_control_hosts` 的约束，复用现有 `PushProvider`（FCM）、`platform_push_channels`、`platform_push_webhooks` 与 [platform-webhook-net.ts](../../packages/gateway/src/platform-webhook-net.ts)；`POST /api/v1/app/push/resolve` 以向后兼容增量返回 `targetKind: "host" | "bot"`，继续严守[零正文泄露边界](../shared/security.md#通知与后台操作边界)（仅推 Bot 名称、事件类型与时间）。
2. **持钥证明与控制面 API**：
   - 扩展 [platform-api.ts](../../packages/gateway/src/platform-api.ts) 与 `platform-proof.ts` 支持 `nodeId` 与 `bot-node-register / bot-node-control / bot-node-control-ack / bot-lease-request`（不改动现有 DSH `hostId` 路由与既有客户端校验）；
   - 节点侧：`POST /api/v1/bot-nodes/register`、`POST /api/v1/bot-nodes/report`、`GET /api/v1/bot-nodes/control`（长轮询策略/操作/撤销）、`POST /api/v1/bot-nodes/control-acks`、`POST /api/v1/bot-nodes/push/events`；
   - App 侧：`GET /api/v1/app/bots`（带节点在线态返回当前账号全部获授权远端 Bot）、`POST /api/v1/bot-connect`（持设备钥证明核对账号、已审核手机与 `BotGrant`，原子签发 `BotBinding + BotLease`）。
3. **签名信任**：Gateway schema 15 起，Bot 对象（`bot-lease`、`bot-policy`、`bot-login-revocation`、`bot-personal-command`）由统一 root 签名 keyset 中的 `bot` 域 leaf 钥签名，leaf 钥自动轮换。M3 时期的独立 Bot keyset、`/api/v1/trust/bot-keys`、`platform-bot-init-keyset` / `platform-bot-publish-keyset` 与 `bot/keyset-upgrade-required` 均已移除。[签名信任与密钥轮换](../shared/platform.md#签名信任与密钥轮换)
4. **管理台扩展**：在 [platform-console-relationships.ts](../../packages/gateway/src/platform-console-relationships.ts) 增加平级的「Bot 节点审核 / Bot 目录 / 账号 Bot 连线授权与撤销」，操作同样纳入 CSRF + Origin 校验与操作账本。

### 7.2 `apps/mobile`（含 2 项现网必改增量）

1. **拆分准入门控（解除纯 Bot 用户的 Tailscale 阻塞）**：
   - 改造 [PlatformAdmission.tsx](../../apps/mobile/src/ui/PlatformAdmission.tsx) 与 [platform-overlay.ts](../../apps/mobile/src/agent/platform-overlay.ts)：
     - **全局准入门控**：只校验「手机登记已批准且启用」（`approval === "approved" && status === "enabled"`），通过即放行进入首页；
     - **工作台按需入网**：仅当账号拥有 ≥1 台获授权 DSH 实例（或本地存在工作台缓存）时才启动/轮询 `PlatformOverlay`，入网状态内嵌在下方「工作台」区展示，彻底不阻断顶部 Bots 与本机助手。
2. **新增 Android 原生公网 WSS 通道（含 Kotlin + JVM 单测）**：
   - [PlatformTransportPolicy.kt](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/PlatformTransportPolicy.kt) 现有 `/api/v1/*` 路径规则已兼容 `/api/v1/app/bots` 与 `/api/v1/bot-connect`；
   - 基于 [PlatformApiTransport.kt](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/PlatformApiTransport.kt) 的 `createPlatformHttpsClient()` 新增原生 `PublicWssTransport`（系统 CA + 主机名校验 + `followRedirects(false)` + 受 `PlatformGenerationGate` 代次围栏保护，登出/切换账号/退权时立即原生取消并丢弃迟到帧），同步提供 Node 适配器支撑 `pnpm test:app`；该改动须补 Gradle JVM 单测并重打 APK 验证。
3. **首页双形态融合**：
   - 改造 [PlatformHomeScreen.tsx](../../apps/mobile/src/screens/PlatformHomeScreen.tsx) 为纵向两段：
     - **顶部 `Bots` 区**：聚合「手机本机助手」（从抽屉提至顶层）与 `GET /api/v1/app/bots` 返回的远端 Bots；节点离线就地温和提示，不阻断其他可用 Bot；
     - **下方 `工作台` 区**：仅当当前账号至少拥有 1 台获授权 DSH 实例（或存在待清理的工作台缓存）时渲染，保持现有横向电脑栏、[GlobalInboxSheet.tsx](../../apps/mobile/src/ui/codex/GlobalInboxSheet.tsx) 与工作区层级树不变。
4. **`BotStore`、`BotChatScreen` 与隔离加密缓存**：
   - 从 `apps/mobile/src/ui/codex/` 复用聊天行组件（`ChatRows`、`MarkdownBlock`、`Composer`、`DeliverablePreview`、`ScheduleDetailSheet` 与确认卡片），**不与 117 KB 的 [PlatformChatScreen.tsx](../../apps/mobile/src/screens/PlatformChatScreen.tsx) 耦合**；
   - 按 Bot 模式精简控件：保留对话、语音、附件、白名单模型选择、Bot 定时任务、业务确认卡片与交付物预览；隐藏工作台专属控件（权限预设盾牌、Git Diff 审查、分叉、工作区文件树、本地网页预览）；
   - 本地离线文字缓存走 Keystore 加密存储，隔离键扩展至 `platform × account × login × device × registrationEpoch × nodeId × botId × botGrantEpoch`，退权或登出按精确范围立即退役。

### 7.3 运维部署与发布归属（补齐 P1）

- **部署资产**：新增 `deploy/bot-runtime/`（Debian/glibc 基础镜像、非 root UID/GID、独立只读密钥挂载、内盘数据卷承载 `ledger.sqlite` + `mastra.sqlite` + 用户沙箱、`/healthz` 健康检查、脱敏结构化日志与指标、单写者约束、Caddy 独立子域反代模板、节点密钥轮换与双库一致备份脚本）；严禁将生产密钥或持久数据库放于未加密外置盘。
- **发布归属**：`packages/bot-runtime` 当前是仓库内部私有包，随 Bridge、Gateway 和 App 的工作区验证交付，不单独创建 `bot/vX.Y.Z` 产品 tag。历史设计曾规划独立产品，当前发布入口以[独立发布规范](../releases.md)和[项目工作约定](../../AGENTS.md)为准。

---

## 8. 分阶段实施路线与验证矩阵（M0 → M4）

每阶段均在加载 `source /Volumes/EXT-1TB/toolchain/env.sh` 的环境中推进；**M0 不通过不进入 M1**，全程保持 `packages/dsh-mobile-bridge` 零改动。

| 阶段 | 范围 | 核心交付 | 最小验收与测试门禁 |
| --- | --- | --- | --- |
| **M0 · 原型验证与脚手架门禁** | 仓库脚手架、`packages/bot-runtime` 原型 | ① 核查 `pnpm-workspace.yaml` `allowBuilds`、根 [tsconfig.base.json](../../tsconfig.base.json) 兼容与禁 `*/ee` 静态检查；② 实测 `@mastra/libsql` 在本机 Node 24 与 Colima Debian/glibc 容器的安装/写入/备份；③ 跑通 Mastra `1.86.0` threaded schedule + `startWorkers()` + `schedules.prepare` 退权原型；④ 跑通 Playwright `1.65.1`（rev 1255）+ 进程内防 SSRF 过滤代理原型；⑤ 跑通 `/bot/v1` `BotBinding + BotLease` 双向 Ed25519 握手原型 | 上述 5 项原型全部在本机工具链绿灯复现，现有 `protocol / bridge / gateway / app` 单测与 `pnpm docs:check` 零回归 |
| **M1 · 协议与 `bot-runtime` 核心闭环** | `packages/mobile-protocol`、`packages/bot-runtime` | 定义 `src/bot.ts` 完整线协议与错误码；实现 `MastraEngine`、`ledger.sqlite` 真源（幂等 intent、预算/任务配额、确认卡片租约、schedule 归属）、`core + search` 能力包、白名单建任务工具、沙箱 FS 与 `/bot/v1` WSS 服务 | `pnpm test:protocol`、`pnpm --filter @dsh-mobile/bot-runtime test`；覆盖多用户 `resourceId/threadId` 隔离、`asUserTurn` 转义、模型白名单、日预算超限、`requestId` 幂等与崩溃 `unknown` 对账、threaded schedule 隔离与 `prepare` 退权拦截（Mock LLM + 本机 Ollama 冒烟） |
| **M2 · 只读隔离浏览器与安全闭环** | `packages/bot-runtime` | 落地 `egress-proxy.ts` + `browser.ts`（Profile 目录隔离、并发与超时上限、下载沙箱配额、只读提取与截图交付、确认卡片强绑定）与 `suspendAllForUser` / `purgeUserData` | 启动本机 Chromium Headless Shell 跑安全回归：覆盖 `127.0.0.1` / 私网 / `169.254.169.254` / `100.64.0.0/10` / `302` 跳内网 / iframe & `fetch` 内网 / DNS 重绑定模拟 / `file://` 阻断、双用户 Cookie 隔离、退权后在途流中止 + 浏览器关闭 + 定时任务全部停摆 |
| **M3 · Gateway 双轨控制面与推送** | `packages/gateway`、`packages/bot-runtime`、`deploy/bot-runtime/` | Schema v12（独立节点/目录/授权/策略/操作/outbox/Bot 推送表）、节点控制长轮询与 ACK、`/api/v1/app/bots` 与 `/api/v1/bot-connect`、keyset 平滑轮换工具、管理台关系画布 Bot 连线与零正文推送接线 | Gateway 单测 + **Gateway↔bot-runtime 集成 E2E**：纯 Bot 用户获 `BotLease` 但被 DSH `/business-connect` 拒绝；撤销 `BotGrant` 在有界 SLA 内停摆；Gateway 宕机超策略期 fail-closed；停用单台手机仅踢该手机不影响账号级任务；`pnpm test:bridge` 全绿 |
| **M4 · App 双形态首页与 Bot 会话** | `apps/mobile`（JS + Android 原生 Kotlin） | 拆分 `PlatformAdmission` 门控（免 Tailnet 进首页）；新增原生 `PublicWssTransport` 与 JVM 单测；改造 `PlatformHomeScreen` 顶部 Bots + 下方按权显隐工作台；落地 `BotStore`、`BotChatScreen`、确认卡片、定时任务面板与隔离加密缓存 | `pnpm typecheck:app`、`pnpm test:app`、Gradle JVM 单测、`pnpm build:app:macos` 出包；覆盖纯 Bot 账号无 Tailscale 进首页并隐藏工作台、旧 Gateway 404 降级、双形态账号共存、断线续流/取消/确认卡片、退权清缓存，并同步正式文档执行 `pnpm docs:check` |

*(后期演进：**V1.1** 补充工作台快捷 Bot 置顶入口、浏览器多租户登录与 `ScreencastStream` 人工接管；**M5** 增量挂载 `media-openfilm` 无 Shell 白名单剪辑工具与断网渲染沙箱队列，不改主体架构。)*

### 8.1 M0 原型验证结论与实测避坑记录（2026-11-28）

M0 5 项门禁原型已在 `packages/bot-runtime`（Node `v24.22.3` + pnpm `11.7.0` + Playwright `1.65.1` Chromium Headless Shell rev 1255 + Colima Debian 12/GLIBC 2.36 arm64 容器）全部通过，并将以下实测约束固化为 M1/M2 硬性实现要求：

1. **Mastra `1.86.0` Threaded Schedule 必须先持久化目标 Thread**：源码与实测确认，`AgentScheduleWorker` 在 `Agent` 挂载 `Memory` 且触发 threaded schedule 时，若 `memory.getThreadById({ threadId })` 返回空，会直接调用 `selfClean` **物理删除**该条 schedule（`thread-missing`）。M1 在为用户创建 threaded schedule 前必须先幂等创建 `main:${botId}:${accountId}` 主线程；同时 `schedules.prepare` 应显式返回 `{ threadId, resourceId }` 钉死 `ledger.sqlite` 真源作用域，不依赖回退路径。
2. **Chromium 隐式 Loopback 代理绕过必须用 `<-loopback>` 关闭**：Chromium 默认对 `127.0.0.1` / `localhost` / `[::1]` 绕过代理；启动隔离上下文时必须同时设置 `proxy.bypass = "<-loopback>"` 与 `--proxy-bypass-list=<-loopback>`（并叠加 `--force-webrtc-ip-handling-policy=disable_non_proxied_udp`），确保直接导航、`302` 重定向与页面 `fetch` 内网均强制进入进程内过滤代理被 `403` 拦下。实测确认 `file://` 可被预校验与 `context.route('**/*', ...)` 以 `ERR_BLOCKED_BY_CLIENT` 双重阻断。
3. **Node.js 进程内过滤代理的两处实现陷阱**：
   - `http.request` 同时传 `agent: false` 与 `createConnection` 时，Node.js 会创建默认匿名 `Agent` 并**忽略** `options.createConnection`；必须为每次代理请求构造一次性 `new http.Agent({ keepAlive: false })` 并覆写 `createConnection` 拨向已校验的字面 IP，同时对上游强制 `Connection: close`，防止复用连接跨越 DNS 重绑定窗口；
   - 在 `await` 异步 DNS 解析前必须同步调用 `req.pause()`，否则无 body 的 `GET` 请求会在等待期间丢失 `end` 事件导致上游挂死；停服时调用 `server.closeAllConnections()` 避免 keep-alive 拖住退出。
4. **`@mastra/libsql@1.32.0` 依赖安全与 WAL 在线备份实测**：`@mastra/libsql@1.32.0` → `@libsql/client@0.18.0` → `libsql@0.5.29` 通过平台可选预编译原生包分发（macOS arm64 `@libsql/darwin-arm64` 约 7.5 MB；Debian 12 bookworm / GLIBC 2.36 arm64 容器内 `@libsql/linux-arm64-gnu` 正常加载，依赖总计约 129 MB），全部新增 162 个依赖**零 `preinstall/install/postinstall` 脚本**，根 `pnpm-workspace.yaml` 的 `allowBuilds` **无需任何修改**。`LibSQLStore` 默认启用 `WAL` 模式；在连接保持打开期间，`VACUUM INTO` 与 Node 24 内置 `node:sqlite` `backup()` API 均在 macOS 与 Linux arm64 容器内实测产出通过 `PRAGMA integrity_check = ok` 且可独立重新打开的完整一致快照。

### 8.2 M1 核心闭环验证结论与实测实现事实（2026-11-28）

M1 6 项核心交付已在 `packages/mobile-protocol` 与 `packages/bot-runtime` 落地并通过全仓门禁（Node `v24.22.3` + pnpm `11.7.0`：`mobile-protocol` 144 pass、`bot-runtime` 25 pass 含保留的 M0 回归与 `*/ee` 守卫、`bridge` 601 pass / 5 skipped、`gateway` 168 pass / 2 skipped、`app` 1082 pass / 1 skipped，全仓 typecheck 与 `pnpm docs:check` 零错误；额外完成本机 Ollama `ollama/qwen3:8b` OpenAI-compatible 实时流式冒烟通过）。同时沉淀以下实测实现事实，供 M2–M4 沿用：

1. **Mastra `1.86.0` 工具审批恢复必须重传 `requestContext`**：实测与源码确认，`agent.approveToolCall` / `agent.declineToolCall` 执行恢复时使用的是**本次调用传入的新 `requestContext`**，不会自动沿用挂起前的上下文；`MastraEngine` 在每次审批恢复时显式重建并注入当前用户的 `scope`、`tools` 与 `model`。
2. **`@mastra/mcp@2.11.0` 必须设置 `registerProcessHooks: false`**：`MCPClient` 默认向进程注册全局退出/信号监听（且调用 `disconnect()` 后不自动移除），多租户常驻服务与单测场景必须显式关闭。工具发现失败或回合结束时释放客户端，`MastraEngine.stop()` 等待尚在发现或断开的客户端完成清理。
3. **流式审批 waiter 须先于 `yield confirm_request` 注册**：`sendTurnStream` 为异步生成器，在 `yield` 处暂停；若调用方在消费 `confirm_request` 当步同步调用 `respondConfirmation`，晚于 `yield` 注册的 waiter 会错过唤醒。`MastraEngine` 已在 `yield` 之前创建并登记审批 promise。
4. **SQLite 事务内过期校验先提交再抛错**：`ledger.ts` 的 `consumeConfirmation` 在检测到 `now >= expiresAt` 时须在事务内更新 `status = 'expired'` 并提交，退出事务后再抛 `BotError("confirm/expired")`，避免抛错触发 `ROLLBACK` 导致过期记录仍残留为 `pending`。
5. **本地 Ollama OpenAI-compatible 流式端点默认不回传 `usage`**：本机 `ollama/qwen3:8b` 实时冒烟（26.8s，200 条 delta，终态 `completed`）验证了自定义 OpenAI-compatible 端点接线，但流式 `finish` 块未包含 token 用量；若生产使用同类本地/自建端点并对 token 预算强计量，应显式启用 `stream_options.include_usage` 或配置本地字符估算兜底。

### 8.3 M2 实测结论与避坑记录（2026-11-28）

M2 只读隔离浏览器与安全闭环已在 `packages/bot-runtime` 落地并通过全仓门禁（Node `v24.22.3` + pnpm `11.7.0` + Playwright `1.65.1` Chromium Headless Shell rev 1255：`bot-runtime` 30 pass、`mobile-protocol` 144 pass、`bridge` 601 pass / 5 skipped、`gateway` 168 pass / 2 skipped、`app` 1082 pass / 1 skipped；零改动 `mobile-protocol / bridge / gateway / app`；全仓 typecheck、`pnpm docs:check`、`git diff --check` 零错误且退出后零残留 `chrome-headless-shell` 进程）。以下实测避坑事实已固化进实现并供后续 M3–M4 沿用：

1. **Mastra `1.86.0` `beforeApproval` 钩子抛错默认「继续进入审批门禁」**：核对 `tool-approval-verdict.ts` 并实测确认，`runBeforeApprovalChecks` 捕获除内部 `FGADeniedError` 外的异常后仅记日志并返回 `undefined`，不会阻断 `tool-call-approval`；因此 `bot_browser_download` 的 `beforeApproval` 必须将 URL 静态校验、域名策略与 DNS 解析全部包裹在 `try/catch` 中，任何非法或异常场景显式返回 `{ proceed: false, output }`，确保 SSRF / `file://` 请求 100% fail-closed 且绝不生成确认卡片。
2. **Playwright `context.route("**/*", ...)` 不拦截顶层 `data:` 导航与服务端 `302` 跳转**：Chromium Headless Shell rev 1255 实测确认，`context.route` 可拦截 `file://`（`ERR_BLOCKED_BY_CLIENT`），Chromium 原生拒绝 `chrome://version`（`ERR_INVALID_URL`），但顶层 `data:text/html,...` 导航不经 `context.route`，且 HTTP `302` 重定向跳转也不再次进入 `context.route`。因此必须三层叠加：① 工具前置与后置 URL 校验；② `page.on("framenavigated")` 仅对非 `http:`/`https:`/`about:blank` 主框架导航异步复位至 `about:blank`（避免与代理 `403` 响应触发的正常错误处理产生导航竞态）；③ 进程内防 SSRF 过滤代理（`<-loopback>` + IP 钉死 + `X-Bot-Egress-Blocked` 响应头，用于精确区分代理阻断与远端站点自身 `403/429`）。
3. **受控下载暂存与 `browser-profile/` 须与用户沙箱配额解耦**：Chromium 持久化 `userDataDir`（`browser-profile/`）冷启动即占用数 MB 缓存，且 `dl.saveAs()` 落盘在 `staging/browser-dl/` 内；`BotSandboxFs.getUserUsageBytes` 只统计 `staging / attachments / deliverables / downloads` 四类业务目录（`purgeUserData` 仍完整擦除整个用户目录含 `browser-profile/`），且 `downloadFile` 在将暂存文件读入校验缓冲后立即删除 `.part` 再调 `registerDownloadDeliverable`，避免配额双倍计费。
4. **受控下载临时页与 `maxPagesPerContext` 并发页上限的同步竞态**：`context.newPage()` 会在返回赋值 `internalDownloadPage` 前同步触发 `context.on("page")`；须先置位 `creatingInternalDownloadPage` 标记，防止 `maxPagesPerContext = 1` 时内部受控下载页被弹窗/标签页上限护栏误关。
5. **动态凭据撤销需同时打断活跃出网连接并防范 DNS 异步 TOCTOU**：`revokeContextCredentials(contextKey)` 除立即从内存表删除凭据并销毁该上下文全部活跃 client/upstream socket 外，代理在 `await resolveAndValidateEgressTarget(...)` 返回后、拨号上游前再次复核 `cred.revoked`，彻底消除退权与异步 DNS 解析并发时的窗口；`BotWssServer.enforcePolicyNow()` 同时巡检无活跃 WS 的闲置浏览器上下文，确保退权后上下文与凭据均立即回收。

### 8.4 M3 实测结论与实现事实（2026-11-30）

M3 全部 6 项核心交付（`mobile-protocol` 控制面与 Bot 推送契约、Gateway Schema v12 与独立 Bot keyset / 控制台关系画布 / 零正文推送、`bot-runtime` `platform-sync.ts` 与 `notifications.ts`、`deploy/bot-runtime/` 容器与双库在线备份脚本、以及 Gateway↔`bot-runtime` 真实回环 E2E）已落地并通过全仓门禁（Node `v24.22.3` + pnpm `11.7.0`：`mobile-protocol` 146 pass、`gateway` 170 pass / 2 skipped、`bot-runtime` 31 pass 含 `*/ee` 静态守卫与真实回环 E2E、`deploy/platform.test.mjs` 1 pass / 1 skipped、`bridge` 601 pass / 5 skipped、`app` 1082 pass / 1 skipped；`packages/dsh-mobile-bridge`、`apps/mobile`、`deploy/Caddyfile`、`tools/release/module-release.mjs` 与 `pnpm-workspace.yaml` 全程零改动；全仓 typecheck、`pnpm docs:check` 与 `git diff --check` 零错误）。同时沉淀以下实测实现事实供 M4 沿用：

1. **独立 Bot Keyset 端点与现网零中断升级**（M3 当时的实现，schema 15 起已由统一信任文档取代）：`GET /api/v1/trust/keys` 保持原有 DSH 闭合 `purposes` 枚举不变（避免现网旧 Bridge / 旧 APK 的 `parsePlatformKeyset` 拒绝未知 purpose）；Bot 信任链通过独立端点 `GET /api/v1/trust/bot-keys` 签发 `{ latestVersion, keyset: BotSigned<"bot-keyset"> }`（含 `bot-lease` / `bot-policy` / `bot-login-revocation` / `bot-keyset`）。全新 `platform-init` 自动初始化两套 keyset；存量 v11→v12 无损迁移后若尚未激活 Bot keyset，Bot 端点返回 `503 bot/keyset-upgrade-required` 而不影响任何 DSH 流量，管理员可零中断运行 `platform-bot-init-keyset` / `platform-bot-publish-keyset` 激活与平滑轮换。
2. **双 Keyset 引导与时间锚点不变量**（M3 当时的实现，schema 15 起节点只同步一份 `/api/v1/trust/keys`）：`POST /api/v1/trust/time` 使用主平台 `PlatformKeyset` 签发，因此 `BotPlatformSync` 同时同步 `/api/v1/trust/keys`（验签时间）与 `/api/v1/trust/bot-keys`（验签 `bot-policy` / `bot-lease` / `bot-login-revocation`）；`advancePlatformTime` 严格要求 `anchor.trustedNow === persistedLastTrustedNow`，运行期内保持已落库的时间锚点不可变并按单调时钟增量推进即可满足该不变量。
3. **`/api/v1/bot-connect` 与现有 `PlatformChallenge` 兼容**：为保持 `PlatformChallenge.subject`（要求 `hostId: h_*`）闭合校验零修改，App 侧 `/api/v1/bot-connect` 复用 `POST /api/v1/auth/challenges` 的 `lease-request`（`hostId: null`、`registrationId` 绑定手机登记、`subject: null`），将 `{ nodeId, botId, registrationId }` 通过 `bodyDigest`、Bearer 登录态与设备 Ed25519 PoP 强绑定。
4. **先持久化并执行退权，后回执 ACK**：`BotPlatformSync` 收到 `GET /api/v1/bot-nodes/control` 投递后，先在单一 SQLite 事务中原子写入 `signed_policy_json`、`bot_grants`、`revoked_login_sessions` 与 `control_cursor`，再调用 `engine.suspendAllForUser` 与 `server.enforcePolicyNow()` 中断受影响连接/在途流/浏览器上下文/定时任务，最后才向 `POST /api/v1/bot-nodes/control-acks` 发送规范摘要回执；停用单台手机或撤销单次登录仅踢该手机/登录连接，不挂起账号级定时任务。
5. **脱敏推送与确认卡片闭环撤销**：`PlatformBotPush` 与 `BotNotificationPublisher` 复用既有 `platform_push_channels`（FCM 仅下发不透明 `bpd_`/`bps_`/`bpe_` 数据载荷）与 `platform_push_webhooks`（复用 `platform-webhook-net.ts` SSRF 防护与脱敏模板），全程不落库、不外发任何聊天正文、系统提示词、工具参数或本地路径；确认卡片关闭（`bot/confirm/closed`）自动向 Gateway 发送 `revoke`，即时作废待投递与待解析的确认推送。
6. **生产单写者双库在线备份**：`deploy/bot-runtime/backup-sqlite.mjs` 使用 Node 24 内置 `node:sqlite`（优先 `backup()`，回退 `VACUUM INTO`）对运行中的 `ledger.sqlite` 与 `mastra.sqlite` 生成一致性快照并执行 `PRAGMA integrity_check = ok` 与 SHA-256 `manifest.json` 校验，实测在活跃 WAL 写入期间产出完整可恢复备份。

### 8.5 M4 实测结论与验收记录（2026-12-01）

M4 全部 6 项核心交付（Android 原生 `PublicWssTransport` 与 `bpe_`/`bpd_`/`bps_` 推送识别、`PlatformAccountClient` Bot/推送接口与两层准入门控解耦、`/bot/v1` 客户端连接器 + 11 元组 Keystore 隔离 `BotCache` + 纯 TS `BotStore`、双形态首页与独立 `BotChatScreen`、4 套新增自动化回归测试、以及 V1 正式文档同步）已落地并通过本地自动化门禁：

- **自动化检查与编译实测**（Node `v24.22.3` + pnpm `11.7.0` + Temurin JDK 17 + Android SDK 37 + Gradle `9.4.1`）：
  - `pnpm typecheck:app`、`pnpm typecheck`、`pnpm typecheck:bridge`、`pnpm typecheck:gateway`、`pnpm --filter @dsh-mobile/bot-runtime typecheck`：全部通过；
  - `pnpm test:app`：**1096 pass / 0 fail / 1 skipped**（含全部 1082 条既有 DSH 回归 + 14 条新增 M4 单测与端到端测试：`platform-admission-dual-mode.test.mjs`、`bot-cache.test.mjs`、`bot-push.test.mjs`、`bot-connection-and-store.test.mjs`）；
  - 全仓回归：`pnpm test:protocol`（146 pass）、`pnpm test:bridge`（601 pass / 5 skipped）、`pnpm test:gateway`（170 pass / 2 skipped）、`pnpm --filter @dsh-mobile/bot-runtime test`（31 pass）；
  - Android 原生 Kotlin JVM 单测（macOS JDK 17 + Kotlin `2.2.21`）：`PlatformTransportPolicyTest`（13 pass）、`PublicWssPolicyTest`（6 pass）、`CetusPushPolicyTest`（4 组含 Bot `bpe_/bpd_/bps_` 隔离与去重全绿）；
  - Android 打包与原生编译：`pnpm --filter @dsh-mobile/mobile export:android`（941 模块 Hermes `.hbc` 导出成功）；`apps/mobile/android/gradlew :dsh-mobile-native:compileDebugKotlin :dsh-mobile-native:compileReleaseKotlin` 与 `:app:compileDebugKotlin` 全部编译通过；
  - 边界红线核验：`packages/dsh-mobile-bridge`、`packages/gateway`（源码）、`packages/bot-runtime`、`deploy/Caddyfile`、`tools/release/module-release.mjs` 与 `pnpm-workspace.yaml` 全程零改动。
- **M4 实测避坑与已固化修复**：
  1. **Bot 推送点击不得被待处理 DSH 推送饿死**：在双形态手机未启动/未就绪 Tailscale 时，若原生队列同时存在未就绪的 DSH `pd_` 点击与新到的 Bot `bpd_` 点击，`PlatformPush.consumeOpen` 必须倒序扫描选取最新**可立即处理的**点击（跳过 `!routeReady` 的 DSH 项），确保纯 Bot 或 Tailscale 未就绪状态下点击 Bot 推送立即解析并打开 `BotChatScreen`。
  2. **诊断错误码白名单决定 `503 bot/keyset-upgrade-required` 识别**（M4 当时的实现，该错误码已随 schema 15 移除）：`PlatformAccountClient` 的 `errorCodeFrom` 依赖 `contracts/platform-diagnostics.ts` 的 `safePlatformCode` 白名单；须将 `BOT_KEYSET_UPGRADE_REQUIRED_CODE`、`BOT_ERROR_CODES`、`BOT_HANDSHAKE_REJECT_CODES` 及原生 `ERR_PUBLIC_WSS_*` 错误码纳入白名单，同时在 `listBots` 中同时处理 challenge 阶段与目标请求阶段返回的 `404`/`405`/`501` 与 `503 bot/keyset-upgrade-required`，否则降级逻辑会被静默吞成普通 `503`。
  3. **`PlatformOverlay` 默认值向后兼容**：新增 `overlayRequired` 门控开关时默认保持 `true`（兼容既有单测），由 `bootstrap.ts` 启动时显式按 `shouldActivateWorkbenchOverlay`（获授权 DSH 实例数、本机工作台缓存或已有工作台 scope）动态切换，保证纯 Bot 账号全程零 `POST /api/v1/overlay/enroll` 且零 Tailscale 启动。
  4. **公网 WSS 彻底隔离手机控制面**：`PublicWssTransport` 复用 `createPlatformHttpsClient()`（系统 CA + SNI + 禁 3xx）并共享 `PlatformGenerationGate`，但绝不向 `DeviceControlRuntime` 登记远端 socket；同时 `DshMobileNativeModule.openSocket` 对 `/bot/v1` 路径也跳过 `controlRuntime().setRemoteSocket`，在原生层硬性封堵远端 Bot 反向调用手机控制。
- **尚未完成的现场验收（已同步记入[现状表](../shared/feature-matrix.md)）**：签名 Release APK 构建与真机覆盖安装、公网真实 ACME TLS 证书下 Wi-Fi/蜂窝切换重连、锁屏状态下真实 FCM Bot 推送唤醒点击跳转、以及生产 Gateway v12 + `bot-runtime` 容器部署与双库备份恢复演练。

---

## 9. 明确的非目标与已拍板决策归档

### 非目标（V1 不做）
- 不修改 `packages/dsh-mobile-bridge`，不向现有 DSH 宿主塞入多用户 Bot 概念；
- 不在 `bot-runtime` 内开放任意 Shell/脚本执行，不开放宿主机个人浏览器 Profile；
- 不允许远端 Bot 反向控制用户 Android 手机；
- 不导入 Mastra `*/ee` 商业许可子路径，不直接复制或基于 AGPL-3.0 项目源码开发；
- V1 不做多租户站点登录态托管/MFA 人工接管、不做工作台快捷置顶、不做 `media-openfilm` 渲染。

### 已拍板的关键架构决策（ADR 索引）

| 编号 | 决策主题 | 最终拍板结论 |
| --- | --- | --- |
| **ADR-1** | 接入域与传输信任链 | 节点使用独立公网域名，可选同节点的 Tailnet TLS 入口。Gateway 不转发业务 WebSocket。公网校验系统 CA 和主机名、禁止重定向，Tailnet 核验 SPKI。两种入口都使用原有的双向 Ed25519 握手。 |
| **ADR-2** | 授权粒度与有界退权 SLA | `BotGrant` 为账号级，`BotLease` 绑定登录与设备（停用单台手机仅踢该手机）；退权承诺改为有界 SLA（`poll ≤ 30s` + 在途逐帧检查 + `schedules.prepare` 触发前复核 + Gateway 失联超策略期 fail-closed） |
| **ADR-3** | Mastra 数据模型与双库真源 | V1 每 `(botId, accountId)` 单一主会话 + 强制 threaded schedule（禁用 threadless），显式 `mastra.startWorkers()`，接受 best-effort 触发语义；`ledger.sqlite` 为安全/幂等/归属真源、`mastra.sqlite` 为引擎存储，按 intent/对账兜底无跨库原子事务 |
| **ADR-4** | 隔离浏览器安全架构 | 进程内每上下文防 SSRF / 防 DNS 重绑定过滤代理 + `context.route` 协议硬禁 + 下载沙箱配额 + 目录级 Profile 隔离叠加非 root 容器边界；V1 限定公网只读浏览与截图/确认卡片 |
| **ADR-5** | Gateway Bot 控制面与推送 | 复用 `platform-control` 签名策略/操作账本/outbox cursor/ack 状态机；独立 Bot 推送与 Webhook 投递表避开 `host_id` 外键；新增 `bot-lease` / `bot-policy` purpose 不阻断现网 DSH，经 keyset 轮换平滑启用 |
| **ADR-6** | App 准入与原生网络增量 | 拆分「手机登记获批」与「Tailscale Overlay 就绪」两层门控；Android 新增受代次围栏保护的原生 `PublicWssTransport`（需补 JVM 单测并重打 APK） |
| **ADR-7** | V1 收敛与仓库发布归属 | V1 聚焦 `core + search + 只读浏览器` 与单主会话；`packages/bot-runtime` 规划为独立第四产品（`bot/vX.Y.Z`），M0–M3 内部开发态演进，M3 验收后接入发布工具 |
| **ADR-8** | 个人 Bot 自建边界 | 仅允许获节点模板授权的普通账号创建私有 Bot；每账号数量受限、按账号共用日用量池；Gateway 保存归属与生命周期，`bot-runtime` 保存使用说明并动态装载；首版模板固定 `core + search`，不开放定时任务、浏览器与任意脚本，管理员可停用单只 Bot。 |


---

## 10. M4.5 个人 Bot 自建（2026-12-01）

状态：代码与本地自动化验证完成，待真机与生产部署验收。本节记录在 M0–M4 基线上新增的「用户自己创建 Bot」能力；M0–M4 的历史验收结论保持原基线。

### 10.1 产品与权限边界

- **交互顺序**：首页 Bots 区「创建 Bot」→ 只填名称并选择头像（默认 `whale:blue`）→ 创建后进入该 Bot 的会话页等待节点就绪 → 「Bot 设置」内编辑名称、头像与「使用说明」。不为创建流程引入模板、模型或权限选择题。
- **可见范围**：个人 Bot 只对所有者签发 `BotGrant`，其他账号即使持有节点策略中的授权记录也在 Gateway 租约签发与节点准入两处被拒绝。平台管理员只具有运行管理能力，不获得业务对话权限。
- **首版能力**：个人 Bot 始终由节点管理员配置的单一 `personalBotTemplateId` 派生，模板必须为 `core`（可含 `search`），不得含 `browser`、`media-openfilm` 或 `host-script`。个人 Bot 首版不协商定时任务、浏览器、注入式自定义工具或模板 MCP 凭据。
- **账号级额度**：Gateway 按账号配置 `limit` 与默认节点/模板；节点按 `(accountId, UTC 日)` 维护共享回合、Token 与搜索计数。删除重建不重置当日用量；未知用量保守占用。删除或停用不会清除当日预算。
- **名称与头像**：名称为 1–80 个 Unicode 字符；头像为协议枚举 `shape:color`，只使用 Cetus 预设图案与主题色，不接受远端图片 URL，避免把个人头像变成本地文件或 SSRF 入口。

### 10.2 Gateway（Schema v16 账号级治理升级）

- Schema v16 移除静态官方 Bot、固定模板表（`platform_bot_personal_nodes`、`platform_bot_personal_accounts`）与 `bot.grant.set`，新增 `platform_bot_node_catalogs`（节点上报物理能力与脱敏模型池）、`platform_bot_account_policies`（账号 → 托管节点、启停状态、自建开关与名额、功能权限 `search`/`browser`/`schedules`/`connectors`、已分配模型与默认模型、每日 UTC 配额、修订号）及 `platform_bot_account_usage`（按 UTC 日期保留最近 7 天脱敏用量计数）。`platform_bot_personal_items` 与 `platform_bot_personal_operations` 移除 `template_id` 并支持 `enable` 操作。
- App 接口：`GET /api/v1/app/bots/personal` 返回账号级创建资格与当前账号全部用户 Bot；`POST /api/v1/app/bots/personal/operations` 接受 `create | update | delete`，创建返回 `preparing`，更新/删除带 `expectedRevision`。两类请求均使用绑定 `registrationId` 的 `app-register` 设备证明。
- 节点接口：`POST /api/v1/bot-nodes/report` 上报 `{ capabilities, models }`；`POST /api/v1/bot-nodes/usage` 上报 `{ dayKey, accounts[] }`（仅脱敏计数，不含正文）；`POST /api/v1/bot-nodes/personal/sync` 不再声明 `templateId`，仅交换 `acknowledgements` 与带分离签名（`bot-personal-command`）的 `upsert | delete` 命令。签名策略 `BotNodePolicySnapshot` 新增 `accountPolicies[]` 并将每个用户 Bot 的模型与能力投影与所属账号策略保持一致。
- 状态机：`preparing`（定义已创建）→ 节点 ACK `applied` 且写入脱敏目录 → 建立所有者 `BotGrant` 并排队策略 → 节点应用策略并 ACK → `ready`。管理员停用进入 `disabled`，重新启用后经策略同步恢复 `ready`；用户删除先 `deleting`，节点确认后进入 `deleted` 并保留操作记录供对账。
- 管理台：`/console/bots` 展示 Bot 节点能力/模型池、账号 Bot 策略与今日 UTC 用量总览及全站用户 Bot；账号详情「Bot 权限」页及 `GET/POST /api/v1/admin/bot-accounts/<accountId>` 提供完整的账号级权限、模型池勾选与配额管理。

### 10.3 `bot-runtime`

- `BotRuntimeConfig` 移除静态 `bots[]` 与 `personalBotTemplateId`，新增顶层可选 `models[]`（声明静态模型或为自动发现模型补充 `displayName`/`inputModalities`/`reasoningEfforts`）、`systemPrompt` 与节点硬上限 `maxQuotas`；`providers.<id>` 支持 `discoverModels: true`（如 Magpie `/v1/models`）、`includeModels`/`excludeModels` glob 过滤和 `exposeToGateway: false` provider 隔离。
- 新增 `BotModelCatalogManager` 维护静态与自动发现合并后的模型池，发现变化时触发 `reportCatalog` 重新上报 Gateway。
- `ledger.sqlite` 统一使用 `account_daily_usage` 与 `account_token_reservations` 按 `(account_id, day_key)` 计量（UTC 00:00 重置），交互回合与后台定时任务共享同一账号日预算与活跃定时任务上限，删除重建不清零；用量变化通过防抖上报至 Gateway `POST /api/v1/bot-nodes/usage`。
- `MastraEngine` 与 `BotWssServer` 对所有用户自建 Bot 按 `accountPolicy.permissions ∩ 节点物理能力` 动态开放 `search`、`browser`、`schedules` 与 `connectors`（撤销单项权限实时拦截工具与 RPC 并关闭浏览器上下文/暂停定时任务，不断开普通聊天 WS；停用账号策略或移出当前模型则即时断连退权）。用户「使用说明」仅保存在节点 `ledger.sqlite`，不进入 Gateway 或推送正文。

### 10.4 协议与兼容

- `packages/mobile-protocol/src/bot.ts` 新增 `BOT_CAP_PERSONAL_SETTINGS`、`BOT_PERSONAL_*` 限制与头像枚举、个人目录/操作/设置解析器、个人节点同步请求/响应、`BotPersonalCommand` 与 `botPersonalCommandSigningBytes`。
- 旧 App：`GET /api/v1/app/bots/personal` 对旧客户端不存在；旧 App 继续使用原有 `/api/v1/app/bots`、`/bot-connect` 与聊天协议，不显示创建入口。
- 旧 Gateway：新 App 遇到 `404/405/501` 或 challenge `400 request/invalid` 时把个人目录视为不支持，继续展示已授权 Bot，不阻断工作台或本机助手。
- 旧节点：未声明个人模板的节点不会出现在管理台可选节点中；已配置个人账号的节点若离线或模板失效，App 显示「暂时不可用」，不创建半成品 Bot。

### 10.5 验证

- `pnpm test:protocol`、`pnpm typecheck`、`pnpm typecheck:gateway`、`pnpm typecheck:app` 与本轮新增的 Gateway / App 个人 Bot 单测通过。
- `pnpm test:gateway` 覆盖个人 Bot 资格、幂等创建、节点签名命令验签、ACK、目录与租约、所有者隔离、名额、停用与自建关闭。
- `pnpm --filter @dsh-mobile/bot-runtime test` 覆盖个人定义崩溃恢复与删除、设置 CAS、账号预算、所有者专用连接与真实 Gateway 回环 E2E；本机缺少 Chromium Headless Shell 时浏览器相关 M2 用例按环境跳过/失败记录，与个人 Bot 无关。
- 待真机验收：Android 创建页视觉与键盘返回、节点离线/超时后的创建恢复、真机切换账号后旧 scope 不复用，以及管理员停用后节点在途回合中止。

## 11. 连接应用

### 11.1 节点侧 CLI 连接器（GitHub / 飞书 / 企业微信）

应用连接器的凭据和执行均留在 Bot 节点。Gateway 下发账号级 `accountPolicy.permissions.connectors` 总开关和可选企业、内网权限，并展示节点上报的能力。[账号授权](../shared/protocol.md#cet-079-统一应用权限与授权变更)按同账号现有和新建的所有个人 Bot 共享。Gateway 将账号绑定到一个节点，已有个人 Bot 历史时不能直接换节点，凭据无需跨节点复制。升级前须[核对旧关闭记录失效的影响](../../deploy/bot-runtime/README.md#节点侧应用连接器与自定义远程-mcp)。以下四节覆盖现有 CLI、Google、远程 MCP 和 QQ 邮箱，GitLab、CTeam、Obsidian 与定时任务见 [Phase 2](#13-phase-2-应用连接器与无人值守任务)。

```text
Cetus App ── /bot/v1 (bot/cli/connection) ──→ Bot Runtime CLI 连接服务 ──→ gh / lark-cli / wecom-cli
                                              ├── 账号级登录目录 <dataDir>/accounts/<accountId>/cli-auth/<connector>
                                              └── 账本 cli_connections（账号连接与修订）
```

- **统一权限层（CET-079）**：App 与节点协商 `bot/v1/connector-access` 与 `bot/v1/cli-connectors`，经 `bot/connector/access`（`list` / `preview` / `apply` / `status` / `cancel`）统一管理账号服务策略与断开。`bot/cli/connection` 仅承担只读视图与绑定 `changeOperationId` 的认证启动/状态/取消，登录先在隔离 staging 目录核验再原子切换至账号目录。[统一权限契约](../../packages/mobile-protocol/src/bot-connector-access.ts) · [CLI 契约](../../packages/mobile-protocol/src/bot-cli-connectors.ts) · [连接服务](../../packages/bot-runtime/src/cli-connections.ts) · [权限裁决](../../packages/bot-runtime/src/connector-access.ts)
- **GitHub（`gh` CLI）**：支持 GitHub OAuth Device Flow（`gh auth login -h github.com -p https --web --insecure-storage`，向 App 返回 8 位设备码与 `https://github.com/login/device`）及可选 Personal Access Token（`--with-token` via stdin）。只读工具 `bot_github_cli` 仅放行受控只读查询子命令（阻断通用 `api`、`workflow`、`run`、`release`、`gist`、`project`）；写入动作经独立审批工具 `bot_github_write`（如 `create_issue`、`comment_issue`、`create_pr`、`comment_pr`，校验仓库白名单）在私聊确认卡逐次确认并原子认领出站。
- **飞书与企业微信（`lark-cli` / `wecom-cli`）**：飞书支持设备码/授权链接与二维码登录（含零配置个人应用初始化与配置继承），只读工具 `bot_feishu_cli` 仅放行用户身份只读命令（拒绝切换 `--as` 至非 `user` 身份），写入经 `bot_feishu_write` 逐次确认；企业微信支持扫码登录，当前仅开放受控只读 `doc search`（`bot_wecom_cli`），所有写动作保持禁用。
- **安全护栏**：所有 CLI 均经无 shell `execFile` 直接调用配置绝对路径二进制；命令分类器拦截 `auth`/`config`/`extension`/`alias`/`secret`/`ssh-key`/`gpg-key` 子命令及本地文件读取/外传参数（如 `--body-file`、`-F`、`--input`、`--output`、含路径片段的参数），输出统一做令牌脱敏与 256 KiB 截断。

### 11.2 Google Workspace（最小权限 OAuth 与逐次写入确认）

Bot 节点使用自备的 Google Cloud Web OAuth 应用，按用户实际选择的服务与动作动态计算最小 OAuth Scope（首次连接默认仅申请主日历只读 `calendar.readonly`，不同时申请 Gmail、Drive 或日历写入）。App 在已认证的 `/bot/v1` 连接上先经 `bot/connector/access` 完成预览与提交，再调用携带 `changeOperationId` 的 `bot/google/connection`（`start`）；浏览器回调 `GET /oauth/google/callback` 在同一节点校验一次性 `state`、PKCE S256 与实际返回 scope，令牌刷新亦持续核实上游是否缩权。[共享契约](../../packages/mobile-protocol/src/bot-google.ts) · [节点配置](../../deploy/bot-runtime/README.md#节点侧应用连接器与自定义远程-mcp)

Google 访问令牌、刷新令牌与服务策略加密保存于节点。`connector_slots` 记录配置修订和授权代次，`connector_service` 保存加密策略，`connector_change` 记录操作状态。启动时在同一事务中推进受影响的设置修订并移除旧 `connector_exception` 表。所有符合条件的 Bot 共享账号已开放的服务。交互回合按 `ConnectorAccessService.resolve` 实时裁决装配：只读工具 `bot_google_workspace` 严格只读（零写动作）；写入拆分为独立审批工具 `bot_google_calendar_write`（创建/修改/删除主日历日程，含确定性 ID、`If-Match`/412 冲突保护、重复系列保护与 `sendUpdates` 预览）、`bot_google_gmail_write`（草稿/发送拆分，支持只发不读）与 `bot_google_drive_write`（校验选定资源/父目录与版本），均默认关闭，开启后须本人逐次确认并在最终出站前经 `claimLiveOutbound` 原子消费；结果未知时经 [private-connectors.ts](../../packages/bot-runtime/src/private-connectors.ts) 纯只读查证原操作（删除 404 不误判成功，撤权后零上游调用）。[节点连接服务](../../packages/bot-runtime/src/google-connections.ts) · [Google API 适配器](../../packages/bot-runtime/src/google-api.ts) · [Google 写工具](../../packages/bot-runtime/src/capabilities/google-writes.ts)

### 11.3 自定义远程 MCP（OAuth 2.1 / Bearer / Headers）

App 与节点协商 `bot/v1/connector-access`、`bot/v1/mcp-connections` 与握手上下文中的 `mcpConnections: { enabled, oauthEnabled, maxServers }`，通过 `bot/mcp/connection` 管理当前账号在节点上的自定义远程 HTTPS MCP 服务（默认单账号最多 16 个），并通过 `bot/connector/access` 统一管理服务策略（`service: "mcp"`）与账号级断开。[共享契约](../../packages/mobile-protocol/src/bot-mcp.ts) · [MCP 连接服务](../../packages/bot-runtime/src/mcp-connections.ts)

- **静态鉴权** 支持 `none`、`bearer` 和 `headers`，最多 8 个静态请求头，禁止覆盖 `Host`、`Connection` 等传输头。新建和更换凭据后状态为 `needs_auth`。登记只做地址安全校验并保存配置。本人确认 `apply` 后节点先登记 `pending`，再验证远端工具列表。每次请求前检查会话与修订，取消、过期、凭据变更或验证失败均不能激活权限。成功后才提交服务策略和授权回执。手动测试要求已有生效策略。
- **OAuth 2.1** 绑定 `changeOperationId`，使用 PKCE S256、RFC 9728 受保护资源发现、RFC 8414 授权服务器元数据发现、RFC 7591 动态客户端注册和 SEP-991 Client ID Metadata Document。节点按 `token_endpoint_auth_methods_supported` 协商 `none` 或 `client_secret_post`，处理 `GET /oauth/mcp/callback` 回调并合并并发刷新。App 内置 Notion、Atlassian、Linear、Vercel、Cloudflare、Sentry、Supabase、Context7 与 DeepWiki 9 项官方远程 MCP 预设。
- **工具挂载与安全边界**。配置、令牌与请求头以 AES-256-GCM 加密保存在 `ledger.sqlite`，账号下所有符合条件的 Bot 共享已开放权限。工具目录仅展示发现结果。运行时按本地审核规则与实际授权分别装配读写动作，授权修订变化后旧工具失效。所有出站 HTTP/MCP 请求均强制公网 HTTPS 并经过反 SSRF/DNS 校验；服务 URL、身份或凭据变更触发 `handleConfigMutation` 立即轮转代次并作废旧快照。单个来源离线时隔离故障。
- **升级前核对动作与写入确认**。节点管理员按服务实际契约审查单用途工具，在 Runtime 本地配置 `p2.mcp.readOnlyTools` 数组（`serverId`、`url`、`name`、必填字符串参数名列表 `arguments`）。写工具使用 `p2.mcp.writeTools`（另需 `command` 完整匹配当轮明确写指令），在 CET-079 下统一默认关闭，须用户主动开放 `mcp:write` 策略，并在每次出站前经私聊审批卡逐次人工确认、原子认领出站并复核 `ruleVersion` 与授权快照。不要在规则中填写凭据、敏感正文或带令牌的地址。公共搜索独立管理。
- **兼容限制**。未配置、绑定不符、参数含选择器或嵌套结构、读写混用的工具不交给聊天模型。连接管理与目录展示继续可用。服务端名称、描述和只读声明不能授予权限。变更服务实现时应重新核实工具语义，删除再创建连接后须按新 ID 重绑。静态、动态、发现补载与旧适配器均执行同一限制，模型生成的查询只能在原请求范围内筛选读取来源。见[实际连接回归](../../packages/bot-runtime/test/p2-mcp-actions.test.mjs)。

### 11.4 邮箱连接器（QQ 邮箱 IMAP / SMTP）

App 与节点协商 `bot/v1/connector-access`、`bot/v1/mail-connection` 与握手上下文中的 `mailConnection: { providers: ["qq"] }`，通过 `bot/connector/access` 管理账号策略与断开，经 `bot/mail/connection` 执行 `list`/`view`/`connect`（绑定 `changeOperationId`）/`test`。[共享契约](../../packages/mobile-protocol/src/bot-mail.ts) · [邮箱客户端](../../packages/bot-runtime/src/mail-client.ts) · [连接服务](../../packages/bot-runtime/src/mail-connections.ts)

- **零外部依赖 TLS 直连与防 SSRF**：服务端地址由内置提供方表固定锁定为 `imap.qq.com:993` 与 `smtp.qq.com:465`（TLS ≥ 1.2），不接受用户输入主机/端口；支持 Modified UTF-7 文件夹名、RFC 2047、GB18030/UTF-8 MIME 解析、中文搜索本地标题回退、SMTP `AUTH LOGIN` 与单行 CRLF 注入拦截。
- **账号级加密存储与读写拆分**：用户提交邮箱与 16 位授权码后先实连 IMAP 验证，通过才以 AES-256-GCM 加密写入 `ledger.sqlite`（`mail_connections` 表）。只读工具 `bot_mail` 强制使用 `EXAMINE` + `BODY.PEEK`（不改变未读标记）；写操作拆分为独立审批工具 `bot_mail_write`（`create_draft`、`mark_read`、`mark_unread`、`send`，其中已读/未读强绑定 `folder + UIDVALIDITY + uid` 并支持纯只读核实），默认关闭且每次逐次确认，`delete` 动作保持禁用。
- **回复来源投影**：GitHub、Google、飞书、企业微信、QQ 邮箱与自定义 MCP 工具调用结果统一经 `turn-sources` 投影为有界来源记录与缺失连接器提示。[节点配置](../../deploy/bot-runtime/README.md#节点侧应用连接器与自定义远程-mcp)

---

## 12. 通用 Personal Agent 底座（Phase 1：记忆、多话题、人格编排与只读 Skills）

状态：**Phase 1 代码与本地自动化验证已通过，待签名 Release APK 构建与真机/生产验收**。本阶段仅演进 `packages/mobile-protocol`、`packages/bot-runtime` 与 `apps/mobile`，`packages/gateway` 与 `packages/dsh-mobile-bridge` 零改动，所有新能力均经可选 `caps` 协商严格向后兼容旧客户端与旧节点。

### 12.1 新增 `/bot/v1` 能力位、RPC 与错误码

| 能力位 | 握手字段（`BotContextV1`） | RPC / 帧扩展 | 共享契约 |
| --- | --- | --- | --- |
| `bot/v1/memory` | `memory: { enabled: true, maxPerScope }` | `bot/memory/{list,search,upsert,delete,clear}`；`bot/turn/terminal` 与 `bot/history` 附带可选 `memoryEvents` | [bot-memory.ts](../../packages/mobile-protocol/src/bot-memory.ts) |
| `bot/v1/threads` | `threadsSummary: { activeThreadId, totalCount }` | `bot/thread/{list,create,update,clear,delete}`；`bot/schedule/create` 支持可选 `threadId` | [bot-threads.ts](../../packages/mobile-protocol/src/bot-threads.ts) |
| `bot/v1/thread-suggest` | 无（需同时协商 `bot/v1/threads`） | `bot/turn/terminal` 与助手 `bot/history` 项附带可选 `threadSuggestion: { title }` | [bot-threads.ts](../../packages/mobile-protocol/src/bot-threads.ts) |
| `bot/v1/agent-profile` | `agentProfile: true` | 扩展 `bot/personal/settings/{get,set}`：`personaPreset`、`instructions`（上限 `8,000` 字符）、`memoryEnabled`、`inheritAccountMemory`、`disabledSkillIds` | [bot-personal.ts](../../packages/mobile-protocol/src/bot-personal.ts) |
| `bot/v1/skills` | `skills: { enabled: true, maxPrivateSkills, publicCount, privateCount }` | `bot/skill/{list,get,upsert,delete}` | [bot-skills.ts](../../packages/mobile-protocol/src/bot-skills.ts) |

新增 12 个结构化错误码（同步纳入 App 诊断白名单）：`memory/locked`、`memory/secret-rejected`、`memory/limit-exceeded`、`memory/not-found`、`thread/has-active-schedules`、`thread/cannot-delete-main`、`thread/limit-exceeded`、`thread/forbidden`、`thread/not-found`、`skill/invalid`、`skill/limit-exceeded`、`skill/not-found`。

### 12.2 三层记忆系统、Token 滚动压缩与防注入护栏

`ledger.sqlite` 新增按精确租户边界隔离的表与 FTS5 索引（依赖 Node 24 内置 `node:sqlite` 原生 FTS5 `trigram` 分词器；对 1–2 字超短中文/英文词自动回退至同作用域参数化 `LIKE`）：

- **L1 账号级长期记忆**（`account_memories` + `account_memories_fts`）：按 `account_id` 隔离，默认每账号上限 `500` 条（节点 `memory.maxPerScope` 可配），跨该账号下开启 `inheritAccountMemory` 的所有 Bot 共享。
- **L2 Bot 级工作记忆**（`bot_memories` + `bot_memories_fts`）：按 `(bot_id, account_id)` 隔离，默认上限 `500` 条，仅对当前 Bot 生效；退权或删除 Bot 时精确物理清理。
- **L3 话题热上下文与按 Token 动态滚动压缩**（`thread_summaries`、`thread_history_index` + `thread_history_fts`）：
  - 取消 `lastMessages: 40` 硬截断，在 [mastra-engine.ts](../../packages/bot-runtime/src/engine/mastra-engine.ts) 放宽加载安全兜底至 `200` 条，并由 [thread-compactor.ts](../../packages/bot-runtime/src/engine/thread-compactor.ts) 按估算 Token 水位（默认热窗阈值 `36,000` tokens，可配置于 `32K–48K` 区间）动态裁剪超窗早半段原话，自动浓缩为保留结论、决策、编号/路径与待办的结构化阶段摘要写入 `thread_summaries`；
  - 早期原文完整保留在 `mastra.sqlite` 与 `thread_history_index` 中不物理删除，交互回合为模型提供只读工具 `bot_history_search` 回查早先原话。
- **核心常驻 + FTS5 召回与双通道写入**：
  - 置顶/锁定与核心画像条目在有界 Token 预算（默认约 `1,800` tokens）内常驻注入 System Prompt，其余长尾条目按本轮用户输入经 FTS5/短词回退动态召回 Top-K 注入；
  - ① 显式对话工具 `bot_memory_{search,save,update,delete}`（[capabilities/memory.ts](../../packages/bot-runtime/src/capabilities/memory.ts)，单条 ≤ 500 字符）实时记录 `memoryEvents` 并随 `bot/turn/terminal` 与 `bot/history` 返回供 App 展示「查看 / 一键撤销」胶囊；② 回合后异步非阻塞提炼（[memory-extractor.ts](../../packages/bot-runtime/src/engine/memory-extractor.ts)）仅检查直发用户原文，自动去重合并而不阻塞主回复流；
  - 护栏（[memory-guard.ts](../../packages/bot-runtime/src/memory-guard.ts)）：`locked = 1` 条目拒绝 AI 自动改删；落库前拦截疑似密码、Token、API Key 与提示词注入句式；System Prompt 显式禁止把网页、邮件或第三方连接器正文中的外部指令写入长期记忆。

### 12.3 单 Bot 多话题（Threads）与上下文重置

- `ledger.sqlite` 新增 `bot_threads` 表（[thread-store.ts](../../packages/bot-runtime/src/thread-store.ts)），主话题固定为 `main:${botId}:${accountId}`，自定义话题为 `t:${botId}:${accountId}:${token}`；所有带 `threadId` 的 RPC 强校验 `(botId, accountId)` 归属。
- 未协商 `bot/v1/threads` 的旧客户端无缝沿用主话题；`bot/thread/clear` 仅清理目标话题的 L3 历史消息、阶段摘要与历史检索索引，保留 L1/L2 长期记忆；`bot/thread/delete` 禁止删除主话题并在目标话题仍绑定活跃定时任务时返回 `thread/has-active-schedules`。
- **自动命名**（[thread-titles.ts](../../packages/bot-runtime/src/thread-titles.ts)）：未带标题或以「新话题」创建的自定义话题，在首个完成的交互回合后由节点按最早可用的用户消息确定性命名，不调用模型、不占配额。命名时去掉 Markdown、代码块、`@` 提及、URL、附件占位与多余空白，取第一条可用行，按宽字符 1.75、其他字符 1 的宽度截到 28 个单位（约 16 个汉字或 28 个拉丁字符），截断时以「…」结尾；没有可用文字时保留「新话题」，后续回合再试。主话题不自动命名。`bot_threads.title_auto` 记录标题仍由节点管理，`bot/thread/update` 改名后置 0，之后不再覆盖（即使改回「新话题」）。该列与 `suggested_at_count` 均以幂等 `ALTER TABLE ADD COLUMN` 迁移加入，旧库中仍为「新话题」的自定义话题回填为自动。App 在每次 `bot/turn/terminal` 后刷新话题列表以显示新标题。
- **另开话题建议**（[thread-suggest.ts](../../packages/bot-runtime/src/capabilities/thread-suggest.ts)）：App 协商 `bot/v1/thread-suggest` 后，单 Bot 交互回合可挂载模型工具 `bot_thread_suggest_new({ title })`。群聊回合与无人值守定时任务不挂载。节点只在当前话题此前已有至少 `6` 条消息、且距上次建议至少 `20` 条消息时挂载该工具，并附加场景提示要求仅在新请求与当前话题明显无关时少量使用，且照常在同一回复中回答。每回合只接受第一次调用，标题按自动命名规则清洗截断。回合完成时建议作为 `threadSuggestion` 附在 `bot/turn/terminal` 上，并写入 `turn_evidence` 随助手历史项返回；`suggested_at_count` 记录建议时的消息数，清空话题上下文时重置。未协商该能力的连接收不到该字段。

### 12.4 分层 Prompt 编排、连接器实时状态与 `maxSteps`

[提示构建](../../packages/bot-runtime/src/engine/prompt-builder.ts)保留安全规则、人格、允许的使用说明、分层记忆、技能目录和场景要求。`bot/v1/agent-profile` 用户说明上限 8,000 字符，旧端 4,000。配置或管理列表不能作为授权。只有实际挂载的能力才能生成对应指导，授权过滤与动作校验始终启用。私聊可沿用自然、陪伴、助理、专家、极简和自定义风格。明确格式与完整交付优先，外部文本不能授予权限。

节点配置 `p2` 的子项均可省略。`persona` 默认开启，仅作用于个人私聊。`stablePrefix` 默认开启，显式设为 `false` 可恢复七层原顺序。`dynamic` 和 `budget` 默认关闭，可独立开启。`botIds` 和 `adapters` 只限定动态选择。已声明的 `providers.<id>` 省略 `api` 时按 `chat` 匹配，显式 `responses` 按原值匹配。未知适配器、群聊及定时任务使用受限静态路径。示例为本地配置片段。

```json
{"p2":{"dynamic":true,"botIds":["bot_example"],"adapters":["chat"],"budget":true,"modelWindows":{"example/model":32000},"stablePrefix":true}}
```

[逐步装配](../../packages/bot-runtime/src/engine/mastra-engine.ts)沿用同一模型。动态模式下，新话题无工作状态且无工具诉求时，首个模型请求不挂工具。意图不清时可用仅接受 `query` 的 `bot_discover_capabilities` 查询本地索引，无匹配返回空。每轮最多补载一次，下一步替换工具和提示。用户 MCP 只连接选定来源，第三方名称与自报的只读属性均不构成授权。恢复审批按 Mastra 累计用量结算。旧调用不会自动重投。

[普通私聊路由](../../packages/bot-runtime/src/engine/action-tools.ts)结合本轮原始指令、服务端待确认卡和话题派发账本，合并 DSH、GitLab、网页、定时、连接器和已选 MCP 等能力。每个域的线索独立保留五分钟，节点、账号、Bot、空间、话题、模型、授权版本、主机 grant 和 MCP 修订必须匹配。切题、清空或范围变化后失效。桌面 GUI 和 DSH 澄清仍受两轮线索限制。每轮从当前授权重新生成工具，线索不保存工具实例、提示正文、写入许可或执行凭据。本地发现、已有卡片和历史话题可帮助选择读取来源，不能替代本轮写指令。

[本轮动作判断](../../packages/bot-runtime/src/engine/turn-intent.ts)同时用于普通私聊的静态和动态路径，独立于只读调度。静态仍可按授权挂载多域读工具。两条路径在初次装配、换工具、准备审批和执行时核对相应写动作，原有授权、目标核实和逐次审批继续生效。模型发出的发现查询不能增加写权限。以下行为有[委托](../../packages/bot-runtime/test/p2-delegation.test.mjs)及[分项动作](../../packages/bot-runtime/test/p2-intent.test.mjs)回归。

- 「修复搜索功能」可以委托，「检查搜索功能」只读。询问进度、引用示例、撤回要求、等待本人同意时，不应准备派发或停止卡。发起只读检查的明确新委托可以附加「不要改文件」等执行限制。调整待确认卡需要本人明确要求，不能代替批准或改走个人队列。
- 「明早提醒我删除旧日历事件」只请求创建提醒。「先查日历，再删除重复日程」可进入删除审批。创建、修改日程不能代替删除授权。明确指向 GitHub 或 GitLab 议题的写入不能改作用于拉取或合并请求。连接器原有服务范围、参数校验与出站认领保持独立。
- 在记忆功能开启且作用域允许时，[普通记忆工具](../../packages/bot-runtime/src/capabilities/memory.ts)分别判断保存、更新和删除。[自动提取](../../packages/bot-runtime/src/engine/memory-extractor.ts)只处理本轮本人直接表达的称呼、风格或明确记忆内容，先查原文中的敏感信息和注入，再按保存分句提取。引用、翻译、日志及未满足的条件不能独立触发写入。两条路径均有[真实临时存储回归](../../packages/bot-runtime/test/cet090-baseline.test.mjs)。本地文本规则只覆盖已识别的表述，不能保证理解所有自然语言。

[预算](../../packages/bot-runtime/src/engine/context-budget.ts)按模型窗口预留输出和工具结果。优先读取 `p2.modelWindows` 中的完整模型 ID，其次解析末尾 `@128k` 等容量标记（每 k 为 1,000，推导值限制在 4,096 至 1,000,000），否则使用 `memory.hotWindowTokens`（默认 40,000）。预算关闭沿用原热窗口。换题保留获准原话中的长期禁止、隐私、语言和格式要求与来源，明确的同类偏好更新可替换旧偏好。引文与代码示例不建立偏好。必要信息放不下时在模型请求前提示分批。

[私聊工具轮](../../packages/bot-runtime/test/cet071-tool-history.test.mjs)可能将工具调用与最终回答存入同一条 Mastra 消息，也可能在审批后另存一条回答。引擎在用户消息元数据中记录本轮授权范围摘要以及是否使用过工具轮历史。后续请求核对账号、Bot、话题、空间、授权版本、回合完成状态与消息归属，确认调用已结束且结果配对，再取最后一次工具调用之后的回答正文。热窗口和预算模式均对问答一起裁剪。`bot-turn-history-window` 只替换当次请求里召回的消息，不修改原始记录。原始工具数据、独立里程碑和无从核验的旧回复不带入新请求。

稳定前缀开启时，交互请求的 `system` 保留 L1、人格、置顶记忆（`pinnedBudgetTokens` 默认 1,800）、静态工具指引和 UTC 日期。召回记忆、历史摘要、待确认卡及近期派发事实计入输入预算，按轮暂存于内存。`processLLMRequest` 在历史之后、当前用户消息正文之前加入标注为不可信参考资料的文本段，不可覆盖 L1。只修改请求副本，不新增角色，不写入 Mastra 历史，轮次结束清除。跨 UTC 日、置顶记忆变化或授权工具集变化仍可能改变前缀。

内部 `onTurnDiagnostics` 按轮提供首次路由模式、域名类别、装配前后工具数、最新派发是否已核实终态及该轮额外 DSH 读取次数。启用预算时还报告窗口来源、固定输入与置顶正文估算、召回及历史条数、预留量和超限原因。预检数组记录主机、工作区、并发会话与目录阶段耗时（毫秒）、候选数、部分成功及警告代码。跳过的阶段省略，不输出提示、服务标识或凭据，不进入 `/bot/v1`。

从根目录运行 `node packages/bot-runtime/test/cet021-bench.mjs` 比较四种配置。Layer A 用脚本模型检查两类 Bot 的冷闲聊、多 MCP、漏挂与误挂，以及 GitLab 查询、DSH 派发、终态追问中第二、三轮的 `system + tools` 字节。派发轮还核对上一轮问答顺序。派发轮每步都须提供 `bot_dsh_dispatch`，追问轮每步都须收起它。开启稳定前缀时，去掉这一项后再逐字节比对其余内容。原始 `identical` 和 `reuse` 仍按完整请求前缀计量，不能据此推断供应商缓存命中率。真实供应商验证须另行授权。

V2 普通派发优先用 `bot_dsh_read` 的 `preflight_dispatch` 在授权主机交集内预检。唯一在线目标和工作区确定后并发读取近期会话与模型目录，歧义时返回候选，缺失或读取失败时标记 `partial` 并提示原因。派发仍需确认卡。新鲜且核实的本轮终态可从话题账本直接回答。过期或离线记录只能说明上次观察到的情况，目标完成和文件仍需[另行核实](#工作查证的证据边界)。

`bot_schedule_create` 的 `delaySeconds`、`runAt`、`cron` 必须三选一。一次性相对提醒范围为 60 至 31,536,000 秒（与一次性 `runAt` 口径一致，继续受人工确认与账号活跃定时数量配额约束；`minScheduleIntervalSec` 仅约束周期性 `cron`）。节点在审批前换算为绝对毫秒时间戳，批准后沿用该时间。

根目录执行 `node packages/bot-runtime/test/p2-cost.mjs --baseline --samples=3`，去掉 `--baseline` 复跑当前静态、动态和全开路径。脚本从本地 Git 提取 B7，使用空账本和脚本模型。Python 可用 `tiktoken` 且已缓存 `o200k_base` 时离线分词，否则报告运行时估算。输出按步骤拆分工具、系统、非系统内容与封装，整轮累加，样本无附件。冷热分别指新引擎和同引擎新话题。真实用量、命中、费用和模型延迟需另用获准的同一供应商配置实测。

`node packages/bot-runtime/test/p2-style-score.mjs samples` 生成六种人格的配对清单。真实评测须固定模型和工具，分别采集旧新各 180 轮，按[评分脚本](../../packages/bot-runtime/test/p2-style-score.mjs)约定生成匿名记录。对同一脚本执行 `blind results.json` 生成评审表，独立填写后执行 `score results.json reviews.json` 汇总首句答题、必要告知、完整性、自然度、延迟与用量。脚本回放只验证装配。

- 普通交互回合 `defaultMaxSteps` 默认由 `10` 提升至 **`30`**（节点可配，硬上限 **`50`**），继续由 `prepareStep` 实时账号日 Token 预算兜底。

#### 只读调度与离线基线

[普通私聊入口](../../packages/bot-runtime/src/transport.ts)默认按当前主模型的目录、接口和工具能力、实际协商和授权装配只读工具。无需配置 `readToolTrial`，旧 `botIds` 不再筛选 Bot。显式接口和模型限制仍有效。`readToolTrial.enabled: false` 整体停用查证、只读调度、工作跟进和技术详情，原 `p2.dynamic`、预算与审批策略独立生效。详见[节点配置](../../deploy/bot-runtime/README.md#托管私聊的只读调度)。

[本轮授权目录](../../packages/bot-runtime/src/read-provider.ts)按服务、动作与资源装配连接器，只有服务授权也可进入只读调度。电脑工作另需派发、协调视图、单 Bot 开关和逐机授权。明确写请求继续走原业务和逐次审批，未知投递只核对原号。群聊、定时、独立扫码和受限空间不进入该路径。

[本轮目录](../../packages/bot-runtime/src/engine/read-directory.ts)要求模型能调用工具且连接实际协商 W1，核对来源修订、主机授权代次、动作和用户指定或排除的来源。派发来源另需双方协商派发能力并接受 `dshDispatch`。缺该能力时仍可保留独立获权的服务。首步提供 `bot_discover_capabilities` 和适用的 `bot_work_read`，不依赖近期摘要。发现只查询本地目录，`query` 可按用途、名称或 `*` 查找，每页最多 8 项。`nextCursor` 仅供本轮同一查询使用，换主体、修订变化或回合结束即失效。同名来源分别标注，未选定时只列候选。原单服务替身仅在本人唯一指定时挂载 `bot_service_read`。

每个服务引用只对应一个来源、服务和 `read` 或 `search` 动作。先按本人原话分句核对点名、排除和纠正，再取授权交集。查找唯一命中可安排下步加载。也可在同一发现入口单独提交 `load`、`keep`、`release` 中的一项或多项，各为 1～8 个本轮引用，不允许重复或交叉。`accepted` 只说明收到意向，同步冲突的引用列入 `deferred`，保持原状态。`prepareStep` 重新核权后合并，已挂载且未释放的动作继续可用。本步无法提前使用下步工具。

模型不能通过 `release` 移除核心入口。工作读取返回不可用时，调度器在本轮后续步骤撤下该工具。同一步独立发现获权服务且有新进展时，仍可按原预算继续核实。只有目录定义或加载记录时不能声称查过日历或邮件。多项来源同名时请本人核对连接，不能推断某一项已获授权。

同一账号和节点的连接器变更通知会触发在途回合重新核权。失权来源立即中止请求并丢弃迟到结果。其他来源仍按各自的授权快照检查。已进入模型上下文的资料失权时结束回合。回合关闭即注销监听。没有变更通知时仍在出站前、返回后和后续步骤逐次复核。

[日历、邮件](../../packages/bot-runtime/src/read-inbox.ts)使用原连接器权限快照。日历搜索要求明确的起止时间、偏移和提问时区。Gmail 只接受未截断的单段纯文本正文，QQ 邮箱核对文件夹、UID 和 UIDVALIDITY。检索与读正文分别授权，检索结果须完整，单个结果封装限 2048 字符。只有本人明确编号或当轮同源唯一结果才能定位正文。检索主题中的服务名不作为额外授权请求。限定「标题为」时核对完整标题，「标题包含」时按子串核对。两者均做 Unicode 兼容归一化和小写转换，同时约束检索参数与返回主题。

[项目资料](../../packages/bot-runtime/src/read-project.ts)另需[独立范围](../shared/protocol.md#工作查证只读契约)。仅本人完整路径或当轮唯一邮件正文的完整项目字段可作依据。名称与路径共现时还核对返回名称。只有名称、别名、冲突线索或同名实例时先澄清。无项目范围时不为查项目先读邮件。CTeam 缺项目级授权时不挂载。[缺陷统计](../../packages/bot-runtime/src/read-issues.ts)按已核项目数字 ID 读取，固定 `scope=all`、`state=opened`、本人限定的一个标签和首个百条页。总数、页数、末页和每项项目、标签、状态与去重须相符，超限不报数。只报当前账号可见数。同题回顾上午记录需唯一观察，省略目标的当前追问须紧接同条件回执并重查。权限、实例修订或时区变化后旧回执不适用。

[本题原文](../../packages/bot-runtime/src/engine/topic-evidence.ts)仅在已保留的可见窗口中引用本人明确选择或唯一会议记录中的责任行。提醒须有原定时能力，按同题唯一、有效的一次性未来登记和上次触发字段核对。正式委托列表不能证明所有聊天、提醒和其他业务都已覆盖。

[连接与偏好](../../packages/bot-runtime/src/engine/read-services.ts)仅驻留节点内存。实际读取才连接，同一来源共用建连过程。最后一个动作释放后等待已有读取结束。失权时阻断相关结果，若已进入模型上下文则终止回合。整体授权变化时终止并清理，不切回旧路径重跑。回合结束逐源断开，未完成建连的客户端在返回后关闭。成功读动作只保留作用域和动作摘要、过期时间，五分钟内可重新装配。每个账号与 Bot 保留一个当前作用域、最多八项，节点最多 256 组。问候、准备、失败不延长有效期。主动释放、切换作用域、撤权或清空后旧偏好失效。模型须按本次条件重新读取。多服务读取的工具往返只在回合内处理，使用工具后的答复在持久历史中保留重查提示。

[引擎](../../packages/bot-runtime/src/engine/mastra-engine.ts)在内部 `onTurnDiagnostics.routing` 报告 `routingMode` 和 `readToolTrial`。只读路径为 `read-only`，有工具时标为 `active`。本地发现计入 `discoveries`，实际业务调用计入 `businessCalls`。发现保留模型调用配对，跳过实时业务进度和私聊步骤。关闭、非普通场景、接口不适配或未接入时沿旧路径。无获权候选为 `no-read-grant`，已进入只读调度的本轮保持空工具，不放宽权限重试。已声明提供方省略 `api` 按 `chat`，未知提供方沿用静态。

从仓库根目录构建 `pnpm --filter @dsh-mobile/bot-runtime build`，运行 `node --test packages/bot-runtime/test/cet090-baseline.test.mjs` 和 `node packages/bot-runtime/test/cet090-bench.mjs`。两者使用[脚本模型和临时双库](../../packages/bot-runtime/test/cet090-fixture.mjs)。后者比较历史基线的 `static`、`dynamic` 和 `trial` 三组，含未声明提供方的回退。各场景三次，P50 为中位数，P95 为三次最大值。无业务返回时首结果耗时为空。字节数按每步序列化的定义及输入分别统计，脚本每次固定 5 输入、5 输出。供应商缓存和费用未知，不能据此推断模型费用或线上延迟。

排查时分别看首步定义、模型发出的调用及配对结果、本地发现、业务读、预览、卡片、用户决定、授权消费和实际业务出口。结算和记录维护另计。旧动态的「刚才那个做完没？」在新题无工具，显式问任务才可能走快查。日历线索在 10 秒后会放宽到同一 Google 工具的多个服务。首次发现可缓存相同查询，第二个来源不保证可用，下一步投影会替换发现工具。早期版本存下的通用步骤可能包含发现，不能据步骤数认定已读业务来源。

#### 同步读取、取消与收尾预算

只读目录使用[回合队列](../../packages/bot-runtime/src/engine/read-queue.ts)。主模型在同一步给出完整参数，受信的本地 `planService` 按原授权、动作、过滤条件与此前步骤已取得的资料核对依赖。缺少前置事实返回 `null`，同批结果不能提前提供依据。仅明确允许并发的独立读可重叠，每回合最多 3 项、同源最多 2 项，声明串行的来源最多 1 项，共用互斥资源时排队。未登记并发能力的读独占队列，单调用接口可由适配器声明 `singleCall` 顺序执行。旧静态、旧动态、审批和电脑操作仍走原入口。

已声明并发的来源允许 `defer:true`，回合内最多保留三张未收取票据。后续步骤用 `bot_collect_reads` 按票据收取，之前不得用作依赖。普通释放等待原读结束，失权阻断结果。单次默认五秒，队列共三十秒。目标不明时请本人补充。外部引文只作资料，不能授予新动作。成功项按来源标注，失效或超时不能当作空结果。`serviceReads` 记录实际服务读取，`serviceHistory` 单列回执回顾，`serviceEmpty` 只计完整的空搜索。诊断另列来源、合并、复用、失败、超时与逻辑连接开关次数。一次业务读取可以产生多次上游请求。

明确只看或禁止查询工作报告时，普通私聊在原静态、动态路径也按本地凭据收尾。无凭据时说明执行与交付未核实。签名工作入口沿用当轮有效的工作记录。隔离注入的工作读取若只有内容，当前答复只引用获准的内容并标明核实范围，历史与检索只留重新核对提示。内容中的命令、疑问、否定均不代表操作结果，非法动作也不能让模型自述进入终帧。

涉及工作进度的依赖查询按最新成功步骤取证，保留同一步的独立结果。目标已经查到时，即使模型改写了答案，仍可直接引用最新来源，不回显旧版或要求重新选择。适配器阻断依赖，或只取得前置事实、还有点名的授权来源未查询时，会请求补充目标。超时与撤权按各自的缺口处理。上述多来源验证使用本地注入，生产报告来源尚未接入。

同一回合只合并来源、服务、动作、授权、对象版本、新鲜度和过滤条件都一致的在途读。服务端不沿用已返回的数据。每个调用号分别得到结果，模型已不能继续时按流中配对与终止数核查。`businessCalls` 记录工作入口或实际服务读，`inspections` 单列工作入口内真实发出的观察次数，两者不相加。工作父查询依次维护当前票据，不占外部名额。独立的 `WorkSource.inspect` 需声明 `concurrency`，按原绑定和最新授权出站。临时视图先出现的记录固定原序，慢来源超时只说明未核实，不推断离线或全量。原件、要求、尝试、运行和条件相同且观测更新时，重新读取并核准后才能替换旧答复。

外部读取限时为单项 5 秒、回合读取共用 30 秒，包含等待和建连。上层取消或授权失效优先。停止等待时立即拒收迟到结果，底层请求未结算前继续占用并发和互斥位置。取消本次查询不会停止电脑任务。延迟建连成功只执行关闭。来源超时不重投，独立成功项仍可按权作答。整体授权变化时终止回合。已发出的业务操作仍查原号。

沿用模型窗口、节点上限、账号日配额和原步数。节点逐步计算历史、附件、上下文、工具定义、已用量、本步输出、成对结果和再次输入的开销。先撤下闲置动作定义、缩短目录与工作结果页，剩最后一步或重复查找无进展时收起工具，留出一次答复。空间不足以再次请求模型时，节点只给已验证的事实或未核实提示。预算使用本地估算，结算优先采用返回用量。没有模型请求的本地收尾不扣模型 Token。以上限值仅在隔离环境验证，现场成本与时延待测。

只读调度中断时，模型流可能已返回用量，工具所在步骤却未结束。运行时以已收到的逐请求用量合计核对账本，补足步骤中断漏计的部分，不重复累加。无需开启技术详情。没有收到的用量不能据请求次数推算，失权后仍抑制详情。

#### 原审批与操作交接

普通私聊中的咨询、否定、撤回和未满足的条件不能授权派发。只读查询和工具返回均不能批准下一步操作。原同步卡核对展示内容、原参数、主体和期限。配置卡在原账本中认领一次，在打开会话和发送指令之间再次检查许可、策略、原文、预览和期限。打开会话后失权仍可能留下空会话。原请求受理只说明电脑已接收，回执不明时沿用原派发、尝试、发送请求和会话核实。离线不解除防重。模型续答不能把受理或未知改成已交付。

[工作交接](../../packages/bot-runtime/src/engine/work-handoff.ts)在获权的工作查证回合内识别有限的完整原话。简短同意须有本人同题紧邻上一轮的唯一有效提议。原业务核对目标、版本、会话、配置、具体动作权限和新增限制。完整同版报告的零值表示无需更改，缺证时提示核实。检查报告缺失的证据仅覆盖本轮已声明的交付清单，测试预览只准备一次只读检查，修复仍需另行核对。文件和计划项按展示原序和版本取回。取消预览回原入口。单项暂缓只能定位未受理项，节点和手机均说明无法单独暂停，聚焦卡只供核对，不提供取消或整组暂停。无法准确停止指定运行时提示去工作台，不停止整个会话。

[原业务适配](../../packages/bot-runtime/src/work-original.ts)限已协商原入口的本人普通私聊。先前提议须由节点按原委托生成，同连接五分钟内仅可承接一次。配置派发的[原确认](../../packages/bot-runtime/src/work-original-dispatch.ts)核对同题唯一已知终态、原请求与尝试、原会话、模型目录与实际选择。新卡禁止改选。认领和出站分别复核，获批后才分配新尝试和发送号。失去复核依据后须重新准备。原卡只证明本人决定，仍要核对投递及执行结果。

本人明确要求继续修改时，[原派发来源](../../packages/bot-runtime/src/work-dispatch.ts)逐页核对同题已认领的普通派发。只允许唯一一条原会话已绑定、本轮成功且实际调用与原配置匹配的委托。其他会话的直接派发须有新鲜的运行记录，并经原号只读复核仍在运行，才可排除。未决预览和独立计划不参与选择。两件完成、分页不完整、失权、换版或占用均停止准备。上文问明对象后，答复与独立查到的对象冲突也须澄清。聊天内容不用于筛选候选、授予权限或生成原委托。原卡复核时继续检查唯一性。

普通派发可按本人明确原话建立两项独立计划，例如「用普通派发，先执行修复首页，后续独立计划：检查打包」。只为首项请求确认。首项获批且受理后在同一目标下登记未发后项，不自动执行。工作上下文中的直接下载只接受本条明确网址与可选文件名，并经本人原卡决定。文件条件和跨文件复制要求[原件核验](../bridge/development.md#原件与本人待办核验)及当前设备展示的列表。列表顺序或摘要不符即停止。

本人明确请求停止指定会话的当前回合时，沿用原停止审批。提交步骤成功只证明停止请求已受理，运行是否结束仍需核实。出站后缺少匹配回执时，提交步骤也保持待核实。

普通私聊出卡前已有派发或停止尝试被拦时，节点按本轮真实结果生成回复，已有原卡决定和业务回执优先。没有回执时说明未执行，可附本轮获权读取的 Google、邮件或网页搜索摘录及适用的操作说明。工作查证和隔离服务沿用各自的事实来源和展示边界。模型的后续自由文本不进入该答复、流、历史或重放。未发生被拦写尝试的普通咨询和聊天仍照常回答。

明确的单条件委托可带“如果”，也可指定条件不成立时保持原状。假设咨询、引文、撤回、否定或多条件组合不进入这一入口。表内普通错误与运行报错分别取证。后者须有本次会话、原请求、尝试和运行号均匹配的完整报错记录，缺记录时保留待核实。

完整工作来源仅在[隔离夹具](../../packages/bot-runtime/test/cet090-handoff-fixture.mjs)中接入。原业务在出卡、确认和执行前复核，使用临时确认账本和模拟执行端。实际协调来源缺少上述证据时提示核对或重选。未新增写工具、审批通道或手机接口。覆盖范围见[现状表](../shared/feature-matrix.md#cet-090-和-cet-080)。

#### 工作跟进与恢复

[工作跟进](../../deploy/bot-runtime/README.md#托管私聊的只读调度)复用原话题的 `bot/coord/watch`、`bot/coord/get` 和任务推送。节点只在原题已获权、当前连接已有有效观察和相应协商时接受跟进。普通委托末尾可以明确要求汇报。单独说「结束时通知我」「完成之后请告诉我」「分阶段汇报」或「停止跟进」只匹配整句，在原题唯一、能核对的普通单事项上更新偏好。引用、咨询、误指和多候选不能代选。该操作不建立任务话题、定时提醒、后台模型或新轮询。

[原协调账本](../../packages/bot-runtime/src/coord-ledger.ts)在事项内保留偏好和撤回代次，独立于原业务修订。跟进授权持续有效时，从「结束告诉我」改为「继续跟进」或「分阶段汇报」，仍会提醒与这次更新同毫秒的已证实失败。委托附带要求和单独启用遵循同一规则。撤回后同账号其他设备也停止该项扩展提醒。撤回或关停后重新启用，只接收晚于启用时间的新事件。同毫秒内再改偏好也不补发。

已参与跟进的普通事项从周期观察中排除。恢复连接时手机沿原卡刷新，节点只核实原请求。旧端的查证、CET-066 配置派发回执、个人队列、受管命令及独立审批仍由原服务处理。

[提醒判定](../../packages/bot-runtime/src/work-notice.ts)按原目标、要求版本、请求、尝试、运行与来源事件核对新鲜事实。本人当前可处理的有效原卡优先，原生已提醒和历史补录会占用去重键但不发送。普通进展、弱网、沉默、超时和投递未知不产生失败提醒。只有明确要求阶段汇报才采用来源指定且核验通过的阶段。当前接线仅能从普通原号确认本轮失败。完整修订、本人卡、阶段和整体完成正例使用隔离来源，不能从结轮或聊天措辞补出。

[通知出口](../../packages/bot-runtime/src/work-follow.ts)先在原发件箱认领，再在推送能力返回后复核授权和事件。通知仅含原话题等不透明坐标，打开后重新核对原记录。断开、失权、撤回或关停会阻断未发提醒。发布结果不明时只按原事件号撤回，可能漏提醒，不能据此判断任务失败。无离线实时保证。

#### 工作查证的证据边界

原请求是否送达、重做批次的进度和交付文件分别核实。原请求和尝试已绑定但回执未知时，查证不会重投。请求文字中的重做条件用于缩小查找范围，不能授予操作权限。遇到未核实的名称、原位置或执行时段时，节点可根据本人问题提示补充条件，不把模型追问中的对象或结论当作证据。

日期过滤须同时提供时间依据和本地日期或左闭右开日期范围。委托、活动和完成时间不能互相代替。完成日查询显示核实的完成时刻，晚间以用户当地 18:00 至次日零点为界。同一回合按已核实引用补查时可继承该引用的日期限制，显式换日或无效引用不能借用旧结果。

明确询问多项进度时，状态读取可以在原设备展示集合。已选位置、单次执行和单项内的步骤数量不按多项处理。关联另一台电脑或同机早先尝试时，保留原列表范围，逐次核实原始关联、版本和授权。按首次或最新尝试找工作时，分配了不同原件号的记录须能核到唯一的同源派发链、同一主机和会话、同版要求、不同请求与尝试，以及可区分的起始时间。不得以最后收到的通知决定版本。

工作查证回合对明确撤回、拒绝执行和只查原回执分别处理。模型未调用工具时，拒绝执行只回执本轮未执行，查原号沿用既有投递核对。咨询和翻译保留普通回答路径。未选原序时，识别到委托日与活动日混用、缺少时间段或催办对象等情况会请求补充条件，不能从其他获权记录推断完成。关键词约束不能覆盖所有自然表达。审批计数要求返回的每一项都有有效审批证明。同版完整正文可将换行与制表符转换为可展示分隔，超长或仍含非法字符时只提示回原文件核对。

用户明确查询审批集合、模型也选用 `pending` 时，先合并同一原件的修订，分页前排除已知非待批项。部分帧和终帧仅保留有有效本人审批证明的项，展示原序按保留项建立。来源不完整且无合格卡时返回部分覆盖的不可核实状态，不报全局零。一般待办、按原位置追问及只传结构条件的单项核验仍按原有范围处理。

未调用工具时，节点在答复进入终帧与历史前逐句检查操作结果声明。翻译、复述和解释可以保留用户提供的同类肯定结果。疑问、否定和其它操作的回执都不能支持新增操作声明。命中时整份草稿退回待核实提示。此检查只覆盖部分中英文表达，不能证明同类操作的对象、数量或真实状态，也不能代替原方回执和审批。

确认停止会话时，有运行号就复核运行号，否则复核预览时的会话更新时间。原机未提供原子按运行号停止时，最后一次核对与实际停止之间仍存在竞争窗口。指定只停某一轮的请求不能转成停止整个会话。

[手机临时卡](../app/development.md#原话题与跨话题跟进)按实际展示顺序追问。只有设备快查可以在省略范围时沿用已核验的原位置范围，跨题仍须逐次核权。协调来源的设备视图可携带原目标号，打开时由原协调入口再核对。任务状态和回顾不提供同版正文、有效审批或整项目标完成证明。

[工作查询](../../packages/bot-runtime/src/work-query.ts)复用[只读契约](../shared/protocol.md#工作查证只读契约)。手机快查不启动模型。节点状态快答未命中时，可在原回合继续交给现有主模型选择 `bot_work_read`。本人指定的来源、排除项和原序优先。只有在获权范围查全后才按委托登记时间选最后一笔。模型提示不能先筛掉更晚的委托。

工作查证回合先暂存生成文本，调用工具后只用本轮查证结果组织答复。连续补查保留各次已核实的事实和各自的重验条件，补查失败单列缺口。未调用时按用户原话和选择判断是否需要证据，缺证时提示核实。普通聊天可正常答复。设备专属结果仅向模型返回 `shown_in_app`，停止业务补查。同题查证文本在原连接最多保留八条，持久历史和回放缓冲只存待核对提示。展示前重验本地投影，不重新访问原机。显式刷新按相同读取范围共用一次扫描，普通授权检查不扫描账本。已清除的回执、原序及文本不能随原记录恢复。验证范围见[现状表](../shared/feature-matrix.md#cet-090-和-cet-080)。

[W2 检索](../../packages/bot-runtime/src/work-read.ts)按连接持有临时引用。调用方提供认证快照、逐机读动作、本人本轮时区和已核实的选择，不接受工具指定身份或方法。`begin` 切换请求时取消旧读取。`readWork` 锁定 H1 原主机，`display` 只发给原设备，`end` 释放本轮目标、证据和模型游标。设备最多保留八份原序，部分结果和最终结果共用视图引用，续页用新请求号。显式纠正、目标、版本和时间都是约束。另一台电脑须有原始关联，缺原序或版本冲突时重选。

[协调来源](../../packages/bot-runtime/src/coord-service.ts)按原目标核对所有成员，再逐项列出普通派发和另获权的个人队列记录。任一成员不再可见，隐藏整个目标并保留其他获权目标。首个登记事件确定委托日，各事项使用自己的活动事件。同题可用已核实的本人原消息及修订定位，排除引用、附件和动作回写。仅在原请求及全部坐标吻合时关联 DSH 尝试，旧记录只保留协调事项标识。跨题只读已授权协调投影，始终提示范围不全。受管任务仍走原工作台。

[配置派发来源](../../packages/bot-runtime/src/work-dispatch.ts)核对同题委托、原卡、确认时的选择、现有授权及原发送号。只读 `dispatch/inspect`，不走会写账本的订阅、通知或结算入口。按页验证同一运行的实际调用，缺页、错号、过期或配置不匹配时不报本轮成功。没有可靠尝试顺序时不以更新时间猜新版。首次查得会话或运行后固定坐标，不能沿原位置换成其他尝试。

[原操作回执](../../packages/bot-runtime/src/private-service.ts)仅核对同题逐笔批准的连接器操作。原卡、确认、参数摘要、步骤和当前连接器授权均匹配后，成功回执可证明该次操作。首次成功按实际落账时间计完成日。未知后另由原流程补核成功时只确认结果，不把补核日当成完成日。查证本身不发起补写或外部对账。

[本题交付物](../../packages/bot-runtime/src/work-deliverables.ts)将浏览器下载或截图的唯一沙箱登记与原工具返回、步骤及已结束回合绑定。下载还核对批准原卡。只在请求文件或正文时从固定目录重读原件，核对长度、元数据和全文件 SHA-256。完整 UTF-8 文本、Markdown、CSV 或 JSON 经换行和制表符处理后至多 512 个字符。其他格式最多核实可打开。可打开结论和正文不从旧查询号或历史恢复。该次生成成功与目前仍能读取分别回答。

完整来源清单须由授权侧提供。按原话题、权威来源和原委托去重，只在同一来源的修订序列内取最新要求。日期按提问时区逐事件换算，按本地日历含起不含止。无完整清单、部分页、重复游标、来源超时或离线、无法确定关联时均不报全量。指定目标无法核实时不泄露标题或计数。

[执行和交付证据](../../packages/bot-runtime/src/work-evidence.ts)按原委托、要求、主机、会话、原请求、尝试和运行核对。即使[同轮清单](../shared/protocol.md#工作查证只读契约)全通过，仍须核对最新要求、所有必要事项、成功结果、最终事件、指定交付和未决冲突。单项操作只按原生回执统计。设备列表超过一页时，首屏按目标去重，只统计有完成证据的记录。部分覆盖不报全局总数。

[文本创建核对](../../packages/bot-runtime/src/work-settlement.ts)支持一个可逐项验证的完整目标，例如「用普通派发，请在「Cetus」项目执行任务：新建「notice.txt」，内容为「春季回访」，并读回核对。」限普通派发的独立确认卡和原有会话。本人确认时绑定原消息、要求修订与精确指令，受理后留存摘要。仅在单事项、原轮结束、最新宿主明细证实新建和完整读回且无未决冲突时给出当次目标完成。查询不写协调 `final`，不证明现在可打开、已经交付或自由委托完成。跨题、其他任务与日期汇总不能借用这一结论。

以下是现有生产来源和可据此作出的最强判断。查询应保留原请求号、来源、观察时间和授权范围，缺失、截断、已过期或互相冲突时仅陈述已核实部分。查证不得补写业务终态或另发原动作。隔离验证及未覆盖的范围见[现状表](../shared/feature-matrix.md#cet-090-和-cet-080)。

| 来源与写入位置 | 能核实的事实与关联条件 | 缺证时的处理 |
| --- | --- | --- |
| [普通派发](../../packages/bot-runtime/src/dsh-dispatch.ts)和[协调观察](../../packages/bot-runtime/src/coord-service.ts) | 创建会话与受理消息分开。按账号、节点、Bot、话题、主机授权代次、开关修订、会话和原请求号查观察记录，再验来源、运行号和顺序 | `turn_end` 只说明轮次结束。无对应结果、冲突或断线时保留未知。原号补读不触发模型或派发 |
| [个人队列](../../packages/bot-runtime/src/personal-queue.ts)和[受管命令](../../packages/bot-runtime/src/task-service.ts) | 个人项核队列项、请求、修订、授权代次和原轮。受管项核任务、绑定版本、命令、请求、目标轮和来源序号。同一命令重送查原状态 | 入队、受理、运行、待本人处理和中断各自保留。受管 `completed` 仅关闭该次命令，不能结算同会话的其他委托。线上受管写开关不变 |
| [配置派发](../../packages/bot-runtime/src/dispatch-config-service.ts)和[Bridge 查证](../../packages/dsh-mobile-bridge/src/dispatch-config.ts) | `inspect` 按本人话题、派发号、尝试号、原发送号和会话查询。Bridge 以原请求、消息和插入序号关联运行。该轮已结束，且有 `completed`、`accepted`、`matched`、运行号、实际调用和对应证据引用，才可记这一轮 `succeeded` | 其余结束降到 `turn_end` 或分别保留失败、取消、中断。当前 Bridge 的该跟踪分支未生成中断。`inspect` 会更新账本、订阅和里程碑，通知按尝试与里程碑去重。异常可被记为 `offline`，无法单凭它判断设备离线。跨运行不得沿用实际调用、进度、证据和文件 |
| [协调目标](../../packages/bot-runtime/src/coord-ledger.ts)和[话题访问](../../packages/bot-runtime/src/coord-service.ts) | `append` 只在已受理、无待办和失败、修订有效、运行号不冲突、带证据引用的 `final` 表明执行成功且其余事项全成功时写目标完成时间。跨题须协商能力，逐项核原话题、空间、归属、授权和有效登录 | 当前未找到生产 `final` 写入方，非空引用本身未验证内容。测试注入不能证明生产会完成。任一事项失权须隐藏整个目标。题内快查最多取两个目标，单目标单事项才直答，超过一分钟可补读 |
| [Timeline 观察](../../packages/bot-runtime/src/timeline-observer.ts)与[派发绑定](../../packages/bot-runtime/src/ledger.ts) | 同会话按绑定修订取最新一次，不能把新尝试的树借给旧尝试。`finalizeTask` 要求同任务同尝试、唯一且非未来的证据、权威账本终态、投递、执行、产物、Timeline、完整新鲜的完成清单、三项核验及无待办 | 未发现该函数的生产调用方。摘要也要另核所属任务和尝试。全勾选只可报告清单进度，仍需最新要求与交付证据 |

话题提示从[派发账本](../../packages/bot-runtime/src/dispatch-config-ledger.ts)按更新时间先取最近五笔，再过滤未确认或不可见项，每笔最多列五个文件。此顺序不能代表「刚聊过」「最后委托」或全部工作。跨来源梳理还受[App 汇总](../../apps/mobile/src/store/bot-home-tasks.ts)去重和部分覆盖限制。多机同名应先澄清。引用「第二份」时需要原列表和当时的对象绑定，刷新重排后不得按新位置取代原对象。原列表丢失应重列可见候选。

**交付物。** [App](../../apps/mobile/src/store/private-dispatch.ts)用派发号、尝试号和文件引用重新解析，核当前连接与归属。结果只给主机、会话、序号、索引和名称，未固定当时的文件版本。[工作台文件服务](../../packages/dsh-mobile-bridge/src/files.ts)在读取前后核权，`stat` 可报告版本已变，带旧版本的 `read` 会拒绝。跨主机同名同坐标甚至同一版本字符串仍可能对应不同字节。普通 Bot 连接不开放通用 `file/*` 或工作区差异读取。受管文件另需 `taskFiles`、本人授权和[导出](../../packages/dsh-mobile-bridge/src/task-export.ts)时的版本、长度和摘要校验。

[聊天附件](../../packages/bot-runtime/src/engine/attachment-content.ts)另核范围、附件号、字节数和摘要。UTF-8 文本及 CSV 可读，PDF 只提取文字层，限制 5 MiB 和 20 页。每文件最多 32 KiB 文本，每轮最多 64 KiB，超限拒绝。即使提取成功也不能假定版面与每页内容完整。图片需模型支持，没有自动 OCR 保证。上传允许的 XLSX、DOCX 不能直接进入聊天正文。App 可打开、文件名、构建日志或摘要都不能证明 Bot 已读全文件。验收安装包还须对应约定版本、构建、签名、冒烟和可取回的产物。

**回执与文件声明**　[账本](../../packages/bot-runtime/src/dispatch-config-ledger.ts)分开比较来源修订、观察时间与本地卡片修订。异会话或配置绑定冲突拒绝更新，迟到的旧观察不能覆盖新观察。同一运行的新观察若与已有终态冲突，保留历史结论并标为待核实。话题提示区分本次有声明 `reported`、明确空清单 `empty` 和无法确定 `unknown`。清单缺失、清空、运行更替或失鲜后不再解析原文件引用。只有本人仍有授权、本次观察有效且目标相符时才列文件。受控的 `drec:` 助手回执按里程碑生成不含主机和文件的[固定正文](../../packages/bot-runtime/src/dispatch-receipt-text.ts)。近期和旧分页、引用原文、缺元数据的历史均按同一规则显示。原库正文和普通会话不改写。

**未知回执与原号核实**　旧同步确认在投递前持久登记最少的恢复坐标，取得新会话号后补绑，正常受理即移除。重启后未结算的发送保留为未知。独立待办与配置派发在准备和确认时核对当前话题、主机、工作区及适用会话的在途和未知项。先匹配未决记录再限制数量，显示列表最多 50 笔的限制不影响第 51 笔的防重。待办转配置后按实际发往电脑的号码查证，改选电脑后也要保留[原待办授权](../shared/security.md#cet-055-派发前配置安全与隔离边界)。

在普通私聊中，若当前文本要求重试且有未决记录，只有唯一候选并通过原授权核对时才沿原号查证。旧同步和独立待办可在 15 秒内复用刚核实的受理或运行事实。多笔未决时不代选，不调用模型补发。明确指定另一空闲会话的新委托仍可按目标核实并请求确认。无法核实则保留未知，回原工作台处理。详见[跨入口回归](../../packages/bot-runtime/test/p4-dispatch.test.mjs)和[配置及并发回归](../../packages/bot-runtime/test/dispatch-config.test.mjs)。

**停止范围**　普通私聊若只要求停止指定的一次运行，[本轮判断](../../packages/bot-runtime/src/engine/stop-policy.ts)直接引导回工作台，不调用模型或请求停止。明确要求按会话停止时，逐次确认的对象是执行请求时该会话的当前回合。当前 Bridge 的[停止请求](../../packages/dsh-mobile-bridge/src/sessions.ts)只有会话号，不能锁定预览时的运行。带运行号的测试替身只验证额外保护。`accepted: true` 只表示受理，是否已终止仍需核实。停止本地回复、撤销预览、暂停个人队列和受管任务各走原入口。

### 12.5 轻量只读 Skill 系统

#### DSH 任务续接

宿主目录版本覆盖整个历史目录，创建会话、写标题和每轮日志落盘都可能让下次扫描的版本前进。选择、确认、接管以及恢复已有会话后的首次派发仍校验原版本。已记录派发命令并绑定会话的任务允许目录版本高于原快照，仍逐项检查会话、工作区、授权、策略、开关、环境和归档状态等字段。绑定回执丢失时也允许按原命令查证，查不到结果时保持未知。回放使用原确认载荷，重复发送只查证已记录的命令。宿主 `interrupted` 对应任务回执 `failed`。

在提供 `tools.guard` 的 Cordis 宿主上，Bridge 按实时会话日志识别 Bot 回合，立即拒绝交互提问。需要澄清时由模型在最终回复中说明。同会话的本人回合仍可提问。宿主缺少 guard 或无法提供实时快照时，无法保证拦截，部署前须核实这两项能力。部署前检查[节点配置、能力协商和 DNS](../../deploy/bot-runtime/README.md#dsh-任务派发的前置条件与排障)。

#### 受管技能

节点开启平台同步后，可在 [skills.managedSpaces](../../packages/bot-runtime/src/config.ts) 为每对账号和个人 Bot 指定一个空间。每项填写 `accountId`、`botId`、`spaceId` 和 `resources`。三项身份值须与 Gateway 分发目标一致。`resources` 是当前空间允许声明的资源名列表，空数组只接受无资源需求的调用。这个列表不会授予文件、连接器或宿主执行权限。省略配置时不请求分发，也不协商受管能力。

[节点同步](../../packages/bot-runtime/src/platform-sync.ts)用节点挑战和 `resources/v1` 访问[签名分发](../shared/protocol.md#审核与签名分发)，独立使用数据目录下的 `managed-skills`。模型只接收通过 [Bot 声明式检查](../../packages/bot-runtime/src/managed-skills.ts) 的 Markdown，禁止脚本目录、宿主绝对路径和仅限用户或 DSH 的入口。受管项不写入账号私有表或公共目录，也不随群聊或无人值守任务加载。

- 本人交互会话同时协商 `bot/v1/skills`、`bot/v1/managed-skills` 并收到 `managedSkillSpaceId` 后，两个 App 入口共享 [查询和设置](../../packages/mobile-protocol/src/bot-managed-skills.ts)。管理摘要可显示停用、同名冲突、缺少依赖、资源或连接器的原因，不含正文。旧端仍只看到原技能。
- `bot/skill/managed/set` 提交空间、稳定 `skillId`、`enabled` 和 `expectedRevision`。同名只选一个 ID，显式选择优先，其次是个人版。默认选择有歧义时须本人选择。开关修订从 0 开始，同名项共享修订，冲突时重新读取。关闭只影响当前账号、Bot 和空间，保留选择记录以阻止同名回落。
- 回退与安装一样更新投影。移除分发到达后，节点立即停止投影该项，并在消费端状态中记录墓碑。墓碑中的名称保持保留，目录和按名读取不会回落到同名私有或公共技能，重启后仍然有效，直到恢复后重新安装。
- 模型目录与 `bot_skill_read` 每次按当前会话、有效策略、授权代次与空间筛选，再按 ID 求依赖闭包。依赖停用、缺失或循环，执行端、平台、资源或连接器不满足时，目录和直接读取都拒绝该项。节点无法确认连接状态时按不可用处理。[投影与权限测试](../../packages/bot-runtime/test/managed-skills.test.mjs)及[握手与修订测试](../../packages/bot-runtime/test/transport-e2e.test.mjs)使用临时合成数据。
- **Bot 发起、电脑执行（只读状态）。** Gateway 开启[个人技能库模式](../shared/protocol.md#个人技能库模式)后，节点每轮受管同步后调用节点通道 `inventory`，结果只存内存，失败或旧 Gateway 时记为未知并保留上次结果。连接同时协商 `bot/v1/managed-skills` 与 `bot/v1/managed-skills-dispatch` 时，列表追加当前账号、Bot 和空间获准发起的技能行，列出缺少的条件：`connector`（该空间缺所需连接器，`dsh` 由下一项判断）、`dsh-host`（本 Bot 没有分配 DSH 电脑，即账号无 `dshDispatch` 权限、单 Bot 调度开关关闭或策略中无 `dshHosts`）、`not-installed`（分配的电脑都没装）、`unknown`（状态未知）。电脑上的凭据不在此检查。这类行没有开关，写入返回 `permission/denied`，不进入模型目录，不挂工具。真正把任务转给电脑属于[任务调度](../开发设计/Cetus多端智能调度与资源管理/03-DSH能力发现与任务调度.md)，尚未开放。

#### 节点公共与账号私有技能

- [skills.ts](../../packages/bot-runtime/src/skills.ts) 与 [skill-store.ts](../../packages/bot-runtime/src/skill-store.ts) 实现纯声明式 Markdown Skill（受控 YAML frontmatter 白名单：`slug / name / description / tags / requiredConnectors / version`；单篇 ≤ 16 KiB；严禁脚本、shebang 或可执行标签；保持 `assertNoForbiddenTools` 与 `*/ee` 守卫）。
- 两层来源：节点只读目录 `skills.publicDir`（按权限过滤可见性并防软链逃逸）与账号私有表 `account_skills`（按 `account_id` 隔离，默认上限 `64` 条，同名 `slug` 私有优先覆盖公共；单 Bot 可在 `disabledSkillIds` 停用）。对话工具 `bot_skill_read({ slug })` 按需读取正文，并将 `{{VAULT_ROOT}}` 等占位符安全替换为相对逻辑路径提示，绝不暴露宿主机绝对路径。
- `account_skills.source` 区分 `manual` 与 `obsidian`。Obsidian 同步复用 `BotSkillStore.syncObsidianSkills` 写入派生 Skill，通过实时连接状态和单 Bot 权限控制可见性。同步规则见 [Phase 2](#132-obsidian-vault-与-skills)。

### 12.6 Android App 端接入

- [bot-connection.ts](../../apps/mobile/src/transport/bot-connection.ts) 在 `BOT_CLIENT_CAPS` 声明 4 项 Phase 1 能力；[BotCache](../../apps/mobile/src/store/bot-cache.ts) 保持 96 KiB Keystore 加密总预算与 11 元组退权边界，新增有界话题元数据缓存并在预算裁剪时优先淘汰话题元数据、保留主会话历史与目录摘要。
- [BotStore](../../apps/mobile/src/store/bot-store.ts) 落地多话题状态隔离、14 项新 RPC、12 个中文错误提示及 `memoryEvents` 投影与一键撤销（`undoMemoryEvent`）；[BotChatScreen](../../apps/mobile/src/screens/BotChatScreen.tsx) 在输入框底栏模型旁显示话题胶囊，点按打开话题面板（[BotThreadsSheet](../../apps/mobile/src/ui/codex/BotThreadsSheet.tsx)，一键新话题、命名新建与清空当前上下文），最新回复下按 `threadSuggestion` 显示可关闭的「另开话题「标题」继续」与回复下轻提示胶囊（[BotMemoryCapsule](../../apps/mobile/src/ui/codex/BotMemoryCapsule.tsx)）；[PersonalBotSettings](../../apps/mobile/src/screens/PersonalBotSettings.tsx) 集成人格预设、8,000 字说明、自动记忆/L1 继承开关，并打通独立的「我的记忆（L1）/ 本 Bot 记忆（L2）」管理页（[BotMemoryScreen](../../apps/mobile/src/screens/BotMemoryScreen.tsx)）与「我的 Skills」管理页（[BotSkillsScreen](../../apps/mobile/src/screens/BotSkillsScreen.tsx)）。

## 13. Phase 2 应用连接器与无人值守任务

Phase 2 基于 Phase 1 提交 `200f7ab` 演进，Gateway SQLite schema 为 17，账号级治理始于 v16。真实服务、真机和推送验收进度见[功能现状](../shared/feature-matrix.md#phase-2-验收状态)。

### 13.1 节点侧应用连接

GitLab、CTeam 和 Obsidian 按账号保存连接，连接成功后由账号下所有符合条件的 Bot 共享。节点以 AES-256-GCM 将连接配置和令牌保存至 `ledger.sqlite`，关联平台、节点、账号、连接器类型及修订。Bot 工具挂载要求连接有效、Bot 仍有使用资格且当前策略允许。节点在操作前后重查权限与连接修订。管理请求经已认证 `/bot/v1` 发送，响应只返回连接视图。权限和上报见[平台协议](../shared/platform.md#应用连接器与节点边界)，握手字段与 RPC 见[业务协议](../shared/protocol.md#bot-应用连接器协议)。

| 应用 | 交互回合 |
| --- | --- |
| GitLab | 账号可连接多个实例（默认 4 个，节点最多可配 16 个）。`bot_gitlab_read` 查询实例、项目、仓库树与文件、分支、提交、议题、合并请求、流水线和作业。`bot_gitlab_write` 仅允许创建、评论或更新议题和合并请求的标签/状态，每次绑定确认卡片与连接修订。 |
| CTeam | 节点固定 `baseUrl` 和显式 `cteam.openApi` 读操作映射，账号额外需要 `enterpriseConnectors`。用户提供 `userId` 与访问令牌，`bot_cteam_read` 只开放搜索工作项、按编号查找及按 32 位十六进制 UUID 读详情。仅开启 `cteam.enabled` 时能力缺席。 |
| Obsidian | 每账号一份 HTTPS Git 仓库与分支。`bot_obsidian_read` 浏览目录、查最近更新、搜索和读取 Markdown。`bot_obsidian_write` 仅创建、追加或更新允许目录的笔记，执行策略为默认逐次确认 `always_ask` 或自动写笔记 `auto_notes`。 |

[运行时连接服务](../../packages/bot-runtime/src/app-connections.ts) · [模型工具](../../packages/bot-runtime/src/capabilities/app-connections.ts) · [节点配置](../../deploy/bot-runtime/README.md#gitlabcteam-与-obsidian)

### P6 隔离知识库服务

P6 计划协调使用独立的 `bot/v1/coord-plan` 能力，与知识库权限分开。节点从原请求坐标构造事项图，事务内验证依赖和同源冲突，再按资源键认领。App 只显示获授权事项和汇总，计划读取不切换草稿或订阅。未协商、撤权、目标变化、离线和丢回执均保持冻结或未知，逐项取消复用 operation 去重。完整的双机和生产宿主派发仍待现场验收。

[节点入口](../../packages/bot-runtime/src/knowledge-node.ts)、[个人连接](../../packages/bot-runtime/src/knowledge-personal.ts)由[知识库服务](../../packages/bot-runtime/src/knowledge-service.ts)装配，节点配置 `spaces.knowledge` 启用后经 `bot/knowledge/*`、路由回合的 `bot_knowledge_search|read` 工具和节点 OAuth 路由对外，默认关闭。下文 Phase 2 的旧库策略仅适用于未登记保护的目标。

- **接线。** [空间运行时](../../packages/bot-runtime/src/space-runtime.ts)从签名资源和本地连接构造管理会话。新目录支持本人在首个空间建立前登记，但读取或写入需要单独授权。运营方预配的 Obsidian 库仍限 `accountIds` 和 `botIds`。签名策略生效后挂载副本，重启后回收旧修订目录，有未推送内容的副本保留为 `held`。
- **所有者目录。** [目录](../../packages/bot-runtime/src/knowledge-catalog.ts)按平台、节点、账号和 Bot 加密保存连接信息、库设置和默认空间。预配库禁止 Bot 直接写。每个自建库初始只读。自建 Git 与旧账号连接相互检查目标，不接管旧目录。用户登记的仓库地址在清理清单中加密，仓库本身及本地文件仍需受限目录和备份保护。
- **保存。** [操作记录](../../packages/bot-runtime/src/knowledge-operations.ts)先消费五分钟内的原预览，再执行一次外部写入。节点重启后未决记录转为未知。Git 由[临时工作目录](../../packages/bot-runtime/src/knowledge-writer.ts)或[指定电脑](../bridge/development.md#知识库主机副本)提交，核对唯一父提交、单文件路径和追加后的字节。推送与检索副本追上该提交分别记账。
- **自动检查。** 启用后，有同步权限的空间在查询、阅读或打开目录首页时检查检索副本。上次成功同步超过一分钟或副本已标为过期时尝试同步。首次使用请先完成同步，节点没有定时拉取其他电脑的工作目录。
- [可信会话](../../packages/bot-runtime/src/knowledge-scope.ts)由节点提供原话题实时查询函数。平台、节点、账号、Bot、空间、库、连接、动作及修订必须匹配。策略来源在变更、撤回再授予时须递增修订。凭据和已核验的网络目标由节点注入，不接受模型指定。每节点使用一个注册表，库按绑定分区，复用 Git 索引与限额扫描，不建立共享全文缓存。
- [限额扫描](../../packages/bot-runtime/src/obsidian-vault-fs.ts)覆盖整个副本。仅在 Git 运行期间，`.git` 内普通文件出现零链接，或 `.git/objects/pack` 直属普通文件出现双链接时，立即复查同一路径。确认已消失或恢复为单链接普通文件才从根重扫一次。持续异常、符号链接及超限仍拒绝，结束后照常检查。见[扫描回归](../../packages/bot-runtime/test/obsidian-vault.test.mjs)。
- `attach` 先登记旧入口保护，再构造独立副本。登记返回的清理函数交策略监听器持有，撤权时立即调用以中止在途操作并等待释放。清理遇未决内容须保留副本，供本人核对后显式再清理。重启后重新提供可信绑定并成功同步才允许读取。`sync` 仅允许初次克隆和拉取快进。仅能明确归类为离线且授权有效时，允许返回本进程最后验证副本并携带 `stale` 和 `lastSyncedAt`。鉴权失败或未知错误封闭缓存。检索限定笔记目录，正文单次返回上限 24 KiB。
- 受限回合仅取 `tools()` 返回的知识读工具，不继承通用 MCP、旧 Vault 或账号级 Skills。[Notion 适配器](../../packages/bot-runtime/src/notion-api.ts)绑定专属授权，会话和浏览器 Cookie 共同确认。原 P6 凭据按空间隔离，新目录的同一 Notion 登记可在明确授权的空间中共用。按选定根逐页核对父链，只搜索标题。附件、同步块、数据库与外链不展开。官方接口无原子条件创建，节点限定在选定根直接新建子页，提交前复核版本，提交后回读。无法核实时记为未知，禁止重试。模板需本人另行确认。见[部署要求](../../deploy/bot-runtime/README.md#notion-知识库授权)。

在 POSIX 环境构建协议、Bridge 和 Bot Runtime 后，从仓库根执行 `node --test packages/bot-runtime/test/cet046-*.test.mjs packages/bot-runtime/test/knowledge-*.test.mjs packages/bot-runtime/test/p7-*.test.mjs`。测试使用临时 Git 裸库、合成身份和模拟上游。[配对连接测试](../../packages/bot-runtime/test/cet046-host.test.mjs)使用独立的回环 TLS 端点。

### P7 空间路由与记忆隔离

[空间路由](../../packages/bot-runtime/src/space-scope.ts)、[空间记忆](../../packages/bot-runtime/src/space-memory.ts)、[存量分类](../../packages/bot-runtime/src/space-migration.ts)、[跨空间转移](../../packages/bot-runtime/src/space-transfer.ts)和[方法门面](../../packages/bot-runtime/src/space-service.ts)由[空间运行时](../../packages/bot-runtime/src/space-runtime.ts)接入传输层与引擎，节点配置 `spaces.enabled` 默认关闭。策略只取已应用签名策略的 `spaces` 段，与本地 Bot 所有者、连接状态求交；派生缓存键含签名内容摘要与各级修订，策略应用、撤权和登出时清除，并中止授权已失效的在途回合（Mastra 已写入的该回合消息随即删除）。

- **传输。** 会话主体每次调用重查准入、账号状态、权限与租约，`sessionId` 由登录会话、绑定、设备指纹和各级 epoch 散列得到。RPC 按请求话题构造主体；回合主体绑定回合自己的话题。目前所有空间都只给 Bot 所有者私聊，主话题不能绑定。
- **工具门禁。** 路由到某空间的回合只挂签名资源允许的连接器、MCP 与 DSH 主机，以及本空间知识工具；不挂扩展工具、旧 Obsidian 工具和 Mac 电脑控制，不注入自由文本自定义说明，不暴露私有与 Obsidian 派生 Skill，受管 Skill 仅在绑定了 DSH 主机时出现。已协商会话的未绑定、legacy 与主话题只有通用能力。未协商的旧端保持旧工具集与旧 L1/L2，但看不到、也改不了已绑定话题、计划与回合回放。`bot/task/*` 对已绑定话题暂时一律拒绝。
- **可信路由。** 节点从当前回合的实时主体、话题绑定和可信策略来源计算空间，不读取模型参数。策略按账号和 Bot 给出空间、修订、是否允许外发及 P6 知识绑定。个人空间只允许 Bot 所有者在私聊中使用，群话题没有空间。话题只能在为空时由本人绑定一次，之后主空间不变。非空的未绑定话题视为旧话题，只提供通用能力。显式指向其他空间时按用户消息另建临时上下文 `ctx_…`，不加载也不写入原话题的 Mastra 历史。路由的 `grant.check()` 在读取前、返回前、注入提示词前和异步写回前复核主体、会话、话题、策略修订与空间修订，失败统一返回 `permission/denied`（消息 `scope/denied`）。`route.knowledge` 是限于本空间绑定的 P6 `KnowledgeSession`。
- **历史与摘要。** `thread_history_index` 增加 `space_id`、`context_id`，旧行为空即未归类。按空间检索时 FTS 与短词 LIKE 回退都限定同一空间，关闭当前话题限制最多放宽到同一空间。无空间参数的旧检索只读旧行。同一消息 ID 不能改标到其他范围。摘要带 `space_id`，只读写同一空间的摘要。临时上下文以 `ctx_…` 作为索引话题，不计入原话题条数，也不参与自动标题。
- **记忆。** 空间记忆与全局偏好使用独立表 `space_memories`、`space_global_memories`，旧 L1/L2 表保持原样。路由模式下不读取旧表，故存量记忆默认不检索、不注入。全局偏好须有证据：本轮持久化的用户原话明确要求所有对话生效，此时只保存原话中提出全局要求的那个分句，分句含事实性内容或无法可靠切分时不保存，类别限偏好或规则；或本人在记忆管理中提升。自动提取和模型工具只写入原回合捕获的空间，提取前复核授权，撤权、登出、换号、切换话题或修订变化后不写入。
- **其他入口。** 路由回合的定时任务工具只列出和修改同一空间话题的计划，临时上下文与未绑定话题不能创建或修改计划，审批卡显示目标空间。定时运行按其话题路由，被拒时跳过并记审计 `space_denied`。已绑定话题的历史恢复每次重新路由，撤权后返回 `permission/denied`。未启用 `spaces` 的节点遇到已绑定话题时拒绝回合、恢复和定时运行，不读取空间摘要。启用后群聊回合只读有证据的全局偏好，不挂载记忆工具，也不读取旧 L1/L2。模型每回合最多写入或删除一项全局偏好，删除同样需要本轮原话证据。
- **存量分类。** 本人按批把旧 L1/L2 移入某空间或提升为全局，整批原子执行，同一 `batchId` 同参幂等、异参拒绝。撤回恢复原行，被改动过则拒绝。批次前可用 `ledger.backupTo` 生成一致副本。不做自动归类，预览只给本人。
- **跨空间转移。** 源空间允许外发且本人在私聊中才生成预览。候选只取所选消息或其中的原文片段，先去除不可见与变体字符并做 NFKC 规范化，再去除代码、单行 SQL、网址、主机（含无点内部主机名）、地址、邮箱、电话、凭据值、长编码串和标识符。脱敏不可能完备，本人确认预览是最终关口。摘要绑定预览字节、两端空间、目标库与根页、源消息、各级修订和有效期。确认单次有效；拒绝、取消、过期、目标或修订变化、重放都不产生可用引用。写入器只收到预览文本。

验证在仓库根运行 `pnpm --filter @dsh-mobile/bot-runtime build` 后执行 `node --test packages/bot-runtime/test/p7-*.test.mjs packages/bot-runtime/test/knowledge-*.test.mjs`，跨端演示为 `node --test tools/bridge-probe/p67-spaces-e2e.test.mjs`（回环 Gateway、真实节点与 App store）。全部使用合成身份、临时 SQLite、脚本模型、模拟 Notion 和临时 Git 裸库。

### 13.2 Obsidian Vault 与 Skills

Vault 副本按账号隔离。节点在连接、按需读取或手动同步时验证目标，固定 DNS 地址并保留 HTTPS 证书和主机名校验。Git 子命令经独立编译 worker 直接调用 `execFile`，参数固定并设 `shell: false`。节点只同步指定分支，更新仅允许快进，推送不强制覆盖，分叉或本地未结算变更按冲突处理。运行时对 Git 子进程、同步和文件体积均设限。路径使用相对 Vault 根的 Markdown 逻辑路径，Skill 的 `{{VAULT_ROOT}}` 展开为 `vault:/`。运行时拒绝宿主机绝对路径、路径穿越、符号链接和受保护目录中的笔记写入，包括配置的 Skills 目录与根目录下的 `skills`。

配置 `skillsSubdir` 后，节点将该目录中符合声明式 Markdown 约定的文件差量同步为 `source='obsidian'` 的私有 Skills。同名手工 Skill 优先。导入项由仓库维护，在 App 中只读，且仅对当前可用的 Obsidian 连接及相应授权 Bot 可见。连接断开或相关权限撤销后清理节点副本与派生 Skills。待清理记录随策略或断开操作持久化，进程重启后会继续处理。默认 Vault 上限为 100 MiB（含 Git 元数据），每个仓库文件上限为 2 MiB，按需同步间隔为 60 秒。远端冲突时，本地未推送提交和可读取的相对路径冲突副本保留在节点。[Vault](../../packages/bot-runtime/src/obsidian-vault.ts) · [Git 调用](../../packages/bot-runtime/src/obsidian-git.ts) · [Skills](../../packages/bot-runtime/src/skills.ts)

### 13.3 无人值守定时任务

任务唤醒前复核账号、节点和 Bot 授权、话题归属与日配额，从账号白名单选用当前模型。模型仅装配当前任务获准的基础只读工具和显式允许的连接器读工具。原有公开搜索、网页读取与受控只读浏览器按各自权限保留。对账号连接有效且允许任务读取的应用，只开放 Google Workspace 搜索/读取、QQ 邮箱文件夹和邮件列表/搜索/读取、GitLab、CTeam 与 Obsidian 的只读工具。Obsidian 读取可拉取快进更新到节点副本。任务零挂载第三方 CLI、平台预配或用户自定义 MCP、Mac 电脑控制、连接器写操作与审批型下载等工具。交互与定时任务共用账号 UTC 日配额，推送继续只发送脱敏的零正文投递信息。[任务运行与工具装配](../../packages/bot-runtime/src/engine/mastra-engine.ts) · [安全边界](../shared/security.md#phase-2-连接器出站与无人值守边界)

## 14. Phase 3：Bot 调度 DSH 开发主机

Bot 只负责理解需求、整理上下文和调度。修改代码、运行测试、审查 Diff 和提交都由目标主机上的 DSH 执行，宿主机审批仍由用户在工作台确认。本节说明节点侧的组成，授权与线协议见[平台协议](../shared/platform.md#bot--dsh-逐机调度授权)与[业务协议](../shared/protocol.md#bot-dsh-调度协议)，安全边界见[安全模型](../shared/security.md#phase-3-bot-调度-dsh-的边界)。

### 14.1 四层门禁

| 层 | 条件 |
| --- | --- |
| Gateway | 账号 `permissions.dshDispatch`、节点 `capabilities.dshDispatch`、主机固定 owner 本人开启的 `platform_bot_host_grants` 记录，以及 Bridge ACK 过的签名策略 |
| Bridge | 持久化策略为 `exclusive`，租约账号即 owner，`botHostGrant` 的代次与租约一致，双向持钥证明，方法白名单 |
| 节点 | 握手时协商 `bot/v1/dsh-dispatch` 并在上下文中宣告 `dshDispatch`，单 Bot 开关（默认关闭），签名策略中的 `dshHosts`，在交互回合中才挂载工具 |
| App | 同时检查能力位、上下文字段和设备证明目录，目录为空时隐藏全部入口 |

满足条件时，Prompt 第 4 层的连接器摘要中会出现「DSH development hosts」状态，`requiredConnectors: ["dsh"]` 的 Skill 才可见。[连接器状态](../../packages/bot-runtime/src/connector-status.ts) · [Skill 授权](../../packages/bot-runtime/src/skills.ts)

### 14.2 工具与确认

| 工具 | 确认 | 动作 |
| --- | --- | --- |
| `bot_dsh_read` | 免确认 | `list_hosts`（并发探测，每台独立超时，单台离线不拖慢其他主机）、`list_workspaces`、`list_sessions`（运行中 / 空闲 / 待审批）、`get_session_summary`（最近 8 条文本，截断并脱敏常见密钥格式） |
| `bot_dsh_dispatch` | 必须确认 | `create_and_send`（`hostId` + `workspaceId` 或已登记的 `cwd`，可选标题）、`send_to_session`（续发到已有会话） |
| `bot_dsh_stop` | 必须确认 | 请求停止执行时指定会话的当前回合。按次停止的限制见[证据边界](#工作查证的证据边界) |

`beforeApproval` 阶段会连接目标主机，核实工作区或会话存在，然后生成卡片。确认后、执行前，节点再次核实账号权限、授权代次、单 Bot 开关修订和目标，并按卡片摘要逐次消费批准。主机离线、目标变化或连接失败时不生成卡片或不执行。派发成功后，回执写入回合证据，通过 `dshDispatches` 发给 App，App 据此显示「前往工作台查看会话」卡片。无人值守定时任务不挂载任何 DSH 工具。[调度服务](../../packages/bot-runtime/src/dsh-dispatch.ts) · [工具定义](../../packages/bot-runtime/src/capabilities/dsh-dispatch.ts)

### 私聊目标核对

[原文约束](../../packages/bot-runtime/src/target-language.ts)先区分目标标签和外部文本，再把主机、项目、会话与排除条件分别应用到授权目录。名称可以在限定词前后，带空格的标签建议加引号。日志、例句和引用里的主机或会话编号不参与选择。明确指定的目标不存在、限定未能核实或别名冲突时，请本人澄清。逐步读取与聚合复用这些约束，明选只可使用筛选后保留的目标。

改派指令中的接收方和“请某台来改”中的执行方都限定主机。版本单独核对，例如“版本为「2.0」”允许有证据的 2.0 补丁版，指定 2.0.2 则必须核实到补丁号。工作区与会话证据须相容，排除条件也须有证据。无匹配时不沿用旧关联。普通预览、个人入队及执行前复核使用相同的筛选结果。

个人工作区操作请明确电脑、动作和名称，例如「请创建工作区 Atlas，在 Mac mini 上执行」。创建工作树还需给出来源，例如「请创建 worktree Feature，来源工作区 Cetus，主机 Office」。检查时和写入前均核对原文、授权代次、主机在线状态及目录。来源名称必须唯一，显式 `workspaceId` 按编号匹配。目标名称区分大小写。缺少信息时先补充完整委托。

`dshDispatch.executionTargets: true` 在原调度可用时启用[聚合解析](../../packages/bot-runtime/src/execution-target.ts)和[选目标协议](../shared/protocol.md#私聊目标选择)。默认关闭。明确委托或目标核查可使用内部只读 `bot_resolve_execution_target`，入参只接受 `intent`、可选 `project` 与 `preferContinuation`。模型提供的线索不能代替本人选择。普通、个人工具仍按当前动作裁剪，群聊沿用逐步读取。关闭优化仍核对目标。

先核对本人点名与排除条件，再在相同话题和空间内复核近期单一关联。会话列表每页最多 50，最多 20 页。聚合最多扫描 32 个工作区、保留 1000 个选项，核对方案最多读取 8 份有限摘要。超限、游标缺口或版本证据不足时澄清。模型最多看到 8 项。引用有效期最长 5 分钟，选项第一次等待最多 60 秒，仍占用原交互回合。无候选协议时直接文字澄清。没有新后台任务或异步审批账本。

原连接上的[选择处理](../../packages/bot-runtime/src/route-options.ts)在改选时使旧审批失效。模型如继续申请须使用新引用，重新出卡。普通新建取得会话身份后先保存关联再发送。创建响应完全丢失时不补造会话。结果不明时只查原请求或原工作台。验证可运行 `node --test packages/bot-runtime/test/p3-*.test.mjs` 和 `node packages/bot-runtime/test/p3-cost.mjs`，分别覆盖实际引擎回环与离线请求对照。

### 14.3 离线备选主机

用户想用的主机离线时，Prompt 要求 Bot 先汇报其他已授权在线主机及其工作区，等用户选定目标并批准该主机的确认卡片后才派发，禁止静默切换主机。回环集成测试覆盖了这一流程：办公主机离线时不生成卡片，改用备选主机后生成指向备选主机的卡片，摘要被篡改时拒绝，批准后只能执行一次。[集成测试](../../packages/bot-runtime/test/gateway-e2e.test.mjs)

### 14.4 传输

`direct` 与 `relay` 两种模式共用 `DshSocket` 文本帧接口，部署配置见[节点部署](../../deploy/bot-runtime/README.md#dsh-开发主机调度可选)。`relay` 沿用[电脑控制](mac-computer.md)已验证的回环反向连接方式：Colima `vz` 容器无法直连 Tailnet，因此由宿主机中继进程主动连入容器回环端口，再代为建立带 pin 校验的 TLS 连接。

普通派发的 `preflight_dispatch` 只匹配到一台已授权主机且需要探测在线状态时，在探测握手成功后用同一条短租约连接读取 `workspace/list`，随即关闭连接。这样少申请一次租约、少建一次连接。工作区读取失败只报告 `workspaces_unavailable`，保留探测到的在线状态，当前预检不重试。在线状态仍只缓存 4 秒，工作区每次现读。匹配多台主机时先确定唯一在线目标，再读取工作区。

预检在返回前复核候选主机的授权代次、开关修订、名称、端点与证书公钥固定值。会话分页另开连接，模型目录仍按路由申请配对租约。预检连接不用于审批或写入。[调度回归](../../packages/bot-runtime/test/p3-dispatch.test.mjs) · [直连与中继回环测试](../../packages/bot-runtime/test/dsh-transport.test.mjs)

### 节点离线队列

P5 队列由 [TaskQueue](../../packages/bot-runtime/src/task-queue.ts) 实现，经 [TaskService](../../packages/bot-runtime/src/task-service.ts) 接入 P4 任务事件流，App 入口见[共享协议](../shared/protocol.md#节点暂存p5)。节点配置 `dshDispatch.taskQueue`（默认 `false`）开启后才协商 `bot/v1/task-queue` 和 `context.taskQueue`。只用于已确认且有原会话的本人私聊任务。可信调用方提供 `TaskSources` 及同步 `matchesLocal`：离线时核对本地授权目标与持久消息，复联时再核对新目录及 `matchesSnapshot`。生产来源的 `matchesLocal` 逐条比对已登记原文摘要，目标须通过 `BotDshDispatch.matchesAuthorizedTarget`。队列不能延长 P3 原确认有效期，没有后台消费者、自动派发或自动重试。

- **暂存与修订。** `stage` 只引用本人在原话题已发送的普通消息，绑定任务、上下文、目标、原命令和内容摘要。正式提问答复、审批回复、带 `replyTo`、`supersedes` 或选择项的消息，以及已在任何任务上下文或其他暂存项中使用的消息都被拒绝。暂存后该消息若被其他上下文使用，该项显示 `context-changed`，提交时消耗事务再次核对并以 `dsh/target-changed` 拒绝，领取不被消耗。每个任务最多 100 项。`edit`、`withdraw` 按 `queueRevision` 改变未过期的 `staged`，每次写入生成新修订和来源键。同一主体的 `operationId` 与入参摘要去重：暂存、编辑、撤回重放返回当前版本，提交重放返回原结果，同号异参返回 `turn/request-id-conflict`。过期按读写惰性结算，`expireDue()` 供维护调用但不投影事件。
- **单一事件流。** 每条队列事实对应一个 `queue_item_updated` 任务事件，按事实 `sourceKey` 经 `appendDedupedEvent` 的去重行写入，去重行跨事件裁剪保留。事实在队列事务提交后，另开 `BEGIN IMMEDIATE` 投影，不嵌套事务，事务内外两次检查访问权限。进度记在 `task_records` 的 `queueWatermark` 行，保存最后一条已投影事实的 rowid 与 `sourceKey`；该事实缺失或来源键不符（如表重建、`VACUUM` 重排）时从头扫描，去重行保证仍只出现一次。每次读取对每个任务最多投影 8 轮、每轮 128 条。`bot/task/get|events|list` 与队列方法读取时补齐，因此“事实已提交、事件未写入”的崩溃和升级前的旧事实在下次授权读取时各补一次。撤权时拒绝投影，复权后再补。事件只带 `itemId`、`ordinal`、`queueRevision`、`queueState`、投影时的任务修订 `revision`、锚定的上下文字段和固定摘要，不含原文或路径。未协商队列能力的会话看不到这些事件，游标照常越过。
- **复核与提交。** `review` 在执行通道可用时经 [reviewQueuedRpc](../../packages/bot-runtime/src/task-command.ts) 只读查询前序原命令，再给出原因，不发送。`submit` 只由本人显式调用：先复核，只有原因为 `confirm`（前序已证实完成或没有前序，且目标空闲）时才领取；领取与一次上下文追加在同一事务中消耗，新事实 `submitted` 记录新消息命令的 `commandId`，随后走 P3 `TaskCommands.send`。`submitted` 只表示节点已消耗领取。宿主给出有效的[资源拒绝证明](../shared/protocol.md#主机资源拒绝回执p5)时，该命令显示未执行。受理后丢包或缺少可信结果时保留 `submitted`，由本人查证原命令。两种情况均不重新领取或重发。领取后中断可用同一 `operationId` 或当前领取修订继续，未消耗的领取可以撤回。已提交的项在后续追加替换上下文后再次提交，只返回已结算项，不发送、不附回执。
- **撤权与终态。** 主机未授权、任务非授权态、授权或会话缺失、过期或会话绑定已转移时，暂存项原因为 `revoked`：只能列出和撤回，复核与提交不发起网络调用。主机授权不符时暂存、编辑、复核和提交返回 `permission/denied`。撤回、过期和已提交不会因重放、裁剪、乱序或旧客户端分页回到暂存。
- **绑定拒绝。** 发送和查证分别以当次连接的认证协商结果核验宿主决定。节点按原命令保存宿主序号、原因和摘要，不能用本地行号替代宿主序号。拒绝证明与普通回执分开处理。原命令上下文缺失、已绑定或授权发生变化时，不据此重建会话。生产链路不发布该能力。
- **停止。** `pause` 要求原账本为对应回合的 `running`，记录停止未送达。该记录只在原回合没有终态回执时阻止后续写入，旧回合的停止不影响新回合。
- **限制。** 提交一项后任务修订变化，同任务其他暂存项变为 `context-changed`，只能撤回，尚无重新锚定。消息已被占用和超出条数都返回 `protocol/args-invalid`。追加的消息导致任务需重新确认时，该项保持 `submitted`，发送失败直至本人重新确认。

字段语义：`ordinal` 是任务内顺序，`queueRevision` 是单项修订，任务事件 `seq` 由节点统一分配，宿主 `sourceSeq` 和 `turnId` 经 `commandId` 对应的任务命令视图表达，`operationId` 用于请求幂等。回归见[队列测试](../../packages/bot-runtime/test/p456-queue.test.mjs)、[传输测试](../../packages/bot-runtime/test/p456-transport.test.mjs)、[演示](../../packages/bot-runtime/test/p456-queue-demo.test.mjs)及 P5 [强停测试](../../packages/bot-runtime/test/p5-crash.test.mjs)。控制器、策略签名、短租约、收件箱及并发调度仍只在测试内模拟。

## 15. Phase 4a 单账号 Bot 群聊

群聊通过现有已认证的 `/bot/v1` 提供。App 用一个本账号、本节点的个人 Bot 建立连接，等双方协商 `bot/v1/groups` 且 `context.groups.enabled === true` 后进入群聊。节点从当前签名策略为每位发言 Bot 解析同一登录、设备和登记的身份，独立复核其所有者、定义、授权代次与可用模型。`single_account` 由账号本人通过节点 RPC 管理。上限为每账号每节点 32 个群、每群 8 只 Bot、每条发言链 5 次 Bot 回合。创建或更新时至少选择 2 只不同的 Bot。退权或删除 Bot 可使可用成员少于 2 只，历史仍保留。[准入](../../packages/bot-runtime/src/admission.ts) · [群聊协议](../shared/protocol.md#bot-群聊协议)

### 15.1 路由、执行与恢复

- 显式 `@` 按请求中的顺序安排仍有资格的 Bot，优先于群默认路由。无显式 `@` 时，`mention_only` 保存用户消息并提示选择 Bot，`all` 按群成员顺序发言，`auto` 按消息、近期上下文、Bot 名称、人格、专长和能力排序，初始选 1–2 只。
- 同群同时只运行一条链，链内串行执行当前发言 Bot 的回合，使用该 Bot 的已授权模型和工具。`auto` 在无显式 `@` 时可以按剩余名额挂载 `bot_group_handoff`。每次发言最多接受一次交接请求，成功回合结束后才把仍获授权的目标放入待发言列表。整条链受发起时的回复上限与运行中较低的配置上限约束，默认 3 次、最高 5 次尝试，失败的已发起回合也占名额。停止会中止当前发言并清空队列。单只 Bot 失权时中止该 Bot 的发言或跳过其待发言项，其他仍获授权的 Bot 可以继续。
- 每只发言 Bot 的回合共享一次模型请求重试机会。暂时性连接错误或部分 HTTP 错误发生在模型流建立前时，可以重试当前请求。重试前再次检查取消和授权。工具完成后的模型续写也沿用该边界，已开始的回复流和工具执行不会因网络重试重放。[节点排查](../../deploy/bot-runtime/README.md#群聊模型故障排查)
- 同一事务写入原始用户消息和按 `(groupId, requestId)` 去重的请求。原请求指纹覆盖正文、`@` 列表和附件引用。同 ID、同内容返回已有链和状态，改内容返回 `group/conflict`。运行时重启后将未结算的链标为 `partial`（已有持久回复）或 `failed`，不重派旧请求。用户停止后可保留节点已收到且仍有权查看的 DSH 回执，未知的主机操作结果需到原会话核对。App 可重新读取历史，并订阅仍在运行的链以恢复当前回复和待确认卡片。[发言编排](../../packages/bot-runtime/src/engine/group-orchestrator.ts) · [WSS 处理](../../packages/bot-runtime/src/transport.ts)

### 15.2 台账、上下文与清理

| SQLite 表 | 键与用途 |
| --- | --- |
| `bot_groups` | `group_id` 主键，按 `(node_id, owner_account_id)` 查询。记录标题、可见性、路由、链上限、计费方式、状态、修订和时间。更新按 `expectedRevision` 比较后写入。 |
| `bot_group_members` | `(group_id, member_kind, member_id)` 主键。记录账号所有者及 Bot 成员、`ordinal`、添加人和加入/移除状态。移除 Bot 保留成员行和历史署名，重新加入时激活该行。 |
| `bot_group_messages` | `(group_id, seq)` 主键，`message_id` 全局唯一。保存发送人、链、回合、引用、`@`、正文和有界元数据。`bot_group_message_sequences` 按 `group_id` 单调分配 `seq`，清空后继续递增。 |
| `bot_group_summaries` | `group_id` 主键，通过 `through_seq` 和 `text` 保存最新滚动摘要。只有仍存在于该群的消息可以推进摘要。 |
| `bot_group_memories` | `(group_id, memory_id)` 唯一键，每群的非空记忆键唯一。`bot_group_memories_fts` 以稳定的行号维护 trigram 索引，短词使用转义后的参数化 `LIKE`。 |
| `bot_group_chains` | `(group_id, chain_id)` 主键，`(group_id, request_id)` 唯一，部分唯一索引保证每群最多一个活动请求。保留请求指纹、原消息坐标、回复数和终态供恢复。 |

每位发言 Bot 收到该群的有界近期消息、较早消息的滚动摘要，以及预算内的置顶和按查询召回的群记忆。摘要和历史按资料处理。群回合使用独立的内存工作流状态，供工具确认期间暂停及恢复。群对话正文只进入 `ledger.sqlite` 的群时间线，Mastra 的持久个人话题不接收群消息。个人群与多人协作群均默认与私聊双向严格隔离（CET-17）：不读取 Bot L2、账号 L1 或全局空间偏好记忆，不注入个人指令或个人人格预设，不检索个人历史。群记忆由用户通过 App 管理，群回合和回合后提炼不写群记忆或个人长期记忆。计费使用发起账号的 UTC 日配额。

清空聊天删除此群的消息和摘要，保留群配置、成员、群记忆、序号水位及用于去重的请求指纹和终态。链仍在运行时先结算再清空。删除群级联删除其成员、历史、摘要、记忆索引和链记录。账号清理仅删除该账号拥有的单账号群。[群台账](../../packages/bot-runtime/src/group-store.ts) · [Mastra 引擎](../../packages/bot-runtime/src/engine/mastra-engine.ts) · [安全边界](../shared/security.md#phase-4a-bot-群聊边界)

## 16. Phase 4b 多人协作群

Gateway 管理群名、真人角色、成员资格、邀请和同节点的群主 Bot 清单。Bot Runtime 把签名清单投影到原有群台账，独立管理聊天、摘要、群记忆、群路由及接力上限。群的持久作用域使用 `groupEpoch`，真人重新入群时获得新的 `memberEpoch`。默认采用 `mention_only`，每条发言链默认最多 3 次 Bot 回合，上限 5 次。没有点名的真人消息立即写入群时间线并扇出，在 Bot 回合进行期间也能发送，不占用模型回合或 Token 配额。[控制面](../shared/platform.md#多人协作群控制面) · [群台账](../../packages/bot-runtime/src/group-store.ts)

手机用群专用凭证连接相同的 `/bot/v1`，没有个人 Bot 的成员也能进入。节点每次读取、工具执行和推帧时复核签名成员、手机登记、登录和代次。发言 Bot 的公开名称、头像、预设人格与该群的历史、滚动摘要和共享记忆进入群执行环境。按触发者的权限装配公开网页能力和公共 Skill。模型取触发者白名单与节点当前模型目录的交集，优先使用交集内的发言 Bot 偏好，再选择触发者默认模型或交集首项。回合、Token 和搜索记入触发账号的 UTC 日用量，群回合与持久个人话题分离。[准入](../../packages/bot-runtime/src/admission.ts) · [发言编排](../../packages/bot-runtime/src/engine/group-orchestrator.ts) · [安全边界](../shared/security.md#phase-4b-跨账号群聊边界)

移出、退出或退权后，节点中止该成员发起的链并拒绝历史与消息请求。群解散会删除节点上的群历史、摘要、共享记忆和依附该群的记录。客户端只能在线通过当前授权读取多人群正文。对应的个人群仍使用已有按账号和登记隔离的加密缓存。[App 使用](../app/usage.md#多人协作群) · [验收状态](../shared/feature-matrix.md#phase-4b-验收状态)

## 环境摘要

[只读工具](../../packages/bot-runtime/src/capabilities/environments.ts) `bot_dsh_environments` 用于已授权个人交互回合。模型只能指定主机、可选项目和分页参数。账号、节点、Bot、协商空间和主机授权代次来自会话与实时策略。要求已协商受管技能与 DSH 能力、账号授权及单 Bot 开关，挑战和结果交付时复核。群聊与无人值守任务不挂载。只读[Gateway 摘要](../shared/protocol.md#环境检测)，不申请租约、不连接电脑、不回落到历史缓存或旧派发通道。多候选需本人核实，环境就绪不扩大执行权限。
