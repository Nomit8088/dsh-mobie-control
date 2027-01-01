# Bot Runtime 变更记录

## Unreleased

- CET-066 识别带工作区名称的明确单机委托，仍需本人确认。派发准备回复说明确认条件，避免执行后聊天记录仍显示“尚未发送”。独立任务也能按本轮证据回传清单完成状态。

- CET-066 核对工作台和任务导航引用与原派发号、执行号的一致性，拒绝同一计划中不同电脑的混合回执。

- CET-054、056、066 增加[私聊可选能力](../../docs/shared/protocol.md#私聊委托扩展)，支持逐笔改稿、按项核权的多机计划和独立跟进偏好。派发受理后等待原回合证据，依赖须另核清单达成。丢回执时只查原号，重启后重核租约和授权。未扩展自动审批范围。

- [原操作交接](../../docs/bot/architecture.md#原审批与操作交接)定位到未受理的计划项后，明确告知单项暂停不可用，仅提供状态核对入口。

- [工作查证](../../docs/bot/architecture.md#工作查证的证据边界)补充跨设备、近期完成和原投递的查询说明，按重做条件筛选尝试。查证缺少目标时提示补充名称或时段，原回执未知时不重新发送。

- [工作查证](../../docs/bot/architecture.md#工作查证的证据边界)在本人要求继续修改时分开核实已完成和在跑的原会话，仅向唯一有效的已完成委托提供限定范围的原预览。有歧义或版本变化时要求重新选择。

- CET-090 [只读调度](../../docs/bot/architecture.md#只读调度与离线基线)收到连接器变更通知时重验在途读取，中止失权来源。工作记录缺证时保留同一步独立发现的获权服务，同名项目来源提示重新选择。

- CET-080、CET-090 [工作查证](../../docs/bot/architecture.md#工作查证的证据边界)收紧日期、催办方和原列表的约束，按同一委托的尝试顺序核对版本，区分多项进度和单项追问。拒绝执行、咨询耗时和提议失效时补充相应提示。邮件查询区分完整标题和关键词，未定位到原邮件时提示补充线索。

- CET-080、CET-090 [托管普通私聊](../../deploy/bot-runtime/README.md#托管私聊的只读调度)默认启用工作查证、只读调度、跟进与按需技术详情。旧 `readToolTrial.botIds` 不再筛选 Bot，显式接口、模型和授权限制仍有效。`readToolTrial.enabled: false` 可整体停用。关停和恢复时保留原号、审批和防重记录。

- CET-090、CET-080 在[只读调度](../../docs/bot/architecture.md#只读调度与离线基线)中接入获权日历、邮件和本人单独限定的 GitLab 项目，无需电脑授权。支持按步骤补充读取、相同在途请求合并、缺陷回执回顾与按原条件重查。工作查证核对日期、原位置、版本和主机。继续沿用原审批和预览入口。

- CET-080、CET-090 接入[本人待办、原配置确认和独立计划](../../docs/bot/architecture.md#原审批与操作交接)。受限文件动作按原件版本重验。普通派发支持核对指定单行文本的新建和读回。

- CET-080、CET-090 的[工作查证](../../docs/bot/architecture.md#工作查证的证据边界)接入普通多事项、原号观察、配置派发、已批操作回执和同题浏览器交付物。分开核实本轮、清单、单项成功、整项目标和同版正文。部分来源不报全局总数。

- CET-080 在[工作查证](../../docs/bot/architecture.md#工作查证的证据边界)中收紧时间与主机限制，明确查审批时只列有效本人审批。撤回操作或翻译引文时拦截无依据的操作声明，明确要求查原号时不重复投递。停止预览在缺运行号时增加会话更新时间复核。

- CET-090 H6 修正[只读调度](../../docs/bot/architecture.md#同步读取取消与收尾预算)中转述误读、依赖目标未明确时缺少追问和撤权中断时的用量漏计。拦截报告复合条件未核实时的派发预览，隔离只读路径拒绝操作后的模型虚报。原授权范围和审批流程不变。

- CET-090 H5 分开计算工具发现和实际调用，私聊实时与重放记录排除内部准备。增加[只读技术详情](../../docs/shared/protocol.md#按需技术详情)，只在原连接内限量保留脱敏计量，清空或失权后丢弃。原审批、回执和结果核实独立保留。

- CET-080 W5 增加[工作跟进](../../docs/bot/architecture.md#工作跟进与恢复)，复用原卡、观察和通知认领。支持明确撤回、跨设备防重、原号恢复与独立关停。普通协调仅接本轮失败，完整版本和终态仍限模拟验证。
- CET-080 W4 为[设备临时视图](../../docs/bot/architecture.md#工作查证的证据边界)提供协调目标的原记录引用。手机按原位置追问时沿用已核权的展示范围，显式指定本题仍限本题。
- CET-090 H4 加强[原审批和操作交接](../../docs/bot/architecture.md#原审批与操作交接)的预览、期限和发送前复核。受理保留待核实状态，回执丢失或离线时按原号核对，防止重复派发。CET-080 W3 在隔离来源验证条件、单一提议、原序与副本限制。当前协调来源缺证时提示回原入口。
- CET-090 H3 在[只读调度](../../docs/bot/architecture.md#同步读取取消与收尾预算)中限制独立查询并发，合并等价在途读并逐号交付。排队计时，取消或撤权阻断迟到结果。保留答复步数与用量。CET-080 工作子查询共用队列，保留独立事实并明确缺口，同一原件的最新有效观察可替换旧结论。多源仍为隔离联验。
- CET-090 H2 在[只读调度](../../docs/bot/architecture.md#只读调度与离线基线)中逐步合并工具、按需连接并隔离短期读动作。失权阻断相关结果。多服务仅用替身验证。CET-080 同题补查保留可重验事实，明确说明后续缺口，交给设备后停止读取。
- CET-080 W3 在[托管私聊](../../deploy/bot-runtime/README.md#托管私聊的只读调度)中让快查和现有主模型共用授权查询。协调来源只提供部分状态和回顾。跨题结果仅临时发送给发起设备。失效时清除旧结果，保留请求号防重。
- CET-080 W2 在隔离环境接入[协调账本与工作检索](../../docs/bot/architecture.md#工作查证的证据边界)，按原委托、版本和执行核验证据。区分整体完成、文件声明、可打开与内容已读。跨题仅向原连接临时展示，部分覆盖不报总数。
- CET-090 H1 按权提供[本地目录](../../docs/bot/architecture.md#只读调度与离线基线)和 W1 本题工作只读入口。支持同名来源区分、分页和撤权复核。发现不产生业务完成步骤。原快查和审批保持可用。
- CET-080 W1 增加[工作查证只读契约](../../docs/shared/protocol.md#工作查证只读契约)和隔离回放。未协商时在进入普通回合前拒绝扩展参数，原审批、回执与调度路径保持不变。
- CET-090 增加[只读调度配置](../../deploy/bot-runtime/README.md#托管私聊的只读调度)和内部回退诊断。普通私聊的静态与动态路径均按本轮指令限制派发、停止、定时、记忆及连接器写入。上一轮的工具线索不再授权本轮写入。记忆工具和回合后自动提取共同排除引用、条件未满足和已撤回的要求。
- CET-080 普通派发丢失回执后沿原号查证，旧同步确认、独立待办和配置页共用防重检查。待办转配置后仍核验原授权。只想停指定的一次运行时，引导回工作台核对。普通会话停止必须逐次确认，受理后不宣称已停止。
- CET-080 区分本轮执行结果、整项任务和文件交付。历史回执按受控标识显示，不沿用失权详情、其他运行的证据或旧文件声明。升级前请核对[原授权和兼容限制](../../docs/shared/security.md#cet-055-派发前配置安全与隔离边界)。当前仅有[隔离验证](../../docs/shared/feature-matrix.md#cet-090-和-cet-080)。
- CET-079 统一托管应用授权。账号现有和新建的 Bot 共享已开放的服务。节点升级后旧单 Bot 关闭记录失效，旧审批不能沿用。升级前请[核对范围并备份](../../deploy/bot-runtime/README.md#节点侧应用连接器与自定义远程-mcp)。远程 MCP 按授权分别装配已审核的读写工具，撤权再授权后旧工具失效。
- CET-079 修复个人群聊沿用私聊 MCP 授权的问题。群聊路由、技能依赖和工具调用均核对群读权限。默认不访问，授权后只读，定时简报仍禁用远程 MCP。
- CET-083 扩展远程 MCP 工具目录。新端按协商和帧预算返回名称，旧端继续最多 64 项。
- CET-079 修复日历时区、空参会人名单和清空字段的确认与查证，Drive 拒绝未支持的文件类型。GitHub 和飞书按动作与对象验证回执，空结果不记成功。静态 MCP 登记后等待本人确认，再验证工具列表并提交策略。设置请求尚未送达时，明确取消会阻止同号迟到请求。
- CET-079 落地托管 Bot 统一应用权限层与连接器写入逐次确认。
  - **统一权限基础设施**：新增 `ConnectorAccessStore`（`connector_slots` / 加密 `connector_service` / 幂等 `connector_change`）与 `ConnectorAccessService`（单点 `resolve`、`matchesSnapshot`、`serviceDependencyVersion`、`bot/connector/access` 账号策略查询与一次性预览提交、`bot/connector/changed` 推送），并在正式初始化接入 `PrivateRecordsLedger.countPendingConnectorCards` 统计真实待确认审批数；Google / QQ 邮箱 / CLI / 远程 MCP 认证入口强制绑定 `changeOperationId`，移除绕过统一权限层的旧版 `grant`/`toggle`/`disconnect`/`delete`。个人群聊读与定时简报读分别默认关闭且开启后仍只读，多账号群与个人直连不接入托管连接器凭据。
  - **Google 最小权限与全链路写入确认**：Google OAuth 首次连接默认仅申请主日历只读（`calendar.readonly`），严格校验授权 URL scope 白名单并在兑换与刷新时核实实际授权范围；`bot_google_workspace` 严格只读，Drive `selected` 资源范围在搜索、分页、直接读取与写入全链路按允许 ID / 父目录严格过滤；写入拆分为 `bot_google_calendar_write`（确定性 ID、`If-Match`/412 冲突保护、重复系列保护、`sendUpdates` 预览、每次更新专属 `extendedProperties.private.cetusWriteId` 及完整 `attendees` 替换/清空透传）、`bot_google_gmail_write`（草稿/发送拆分、支持只发不读）与 `bot_google_drive_write`（仅开放 `create_file`；因 Drive API v3 缺少原子 `If-Match` 版本锁，禁用 `update_file` 防止并发覆盖）。所有 Google 写操作在审批前统一按规范长度与参会人上限校验（日历标题 ≤240、地点 ≤400、说明 ≤4000、参会人 ≤20；Gmail 主题 ≤240、正文 ≤32768；Drive 文件名 ≤200、正文 ≤32768），禁止审批后静默截断，且上游 HTTP 200 缺失资源 ID 时拒绝生成兜底 ID 并记为 `unknown`。动态工具模式补齐中文日历修改表达（如「修改…设计周会时间」「改到下午两点」），同时保留否定、咨询、假设、引用与待确认场景的只读限制。
  - **QQ 邮箱、CLI 与远程 MCP 适配**：`bot_mail` 强制只读（`EXAMINE` + `BODY.PEEK`）并在 `selected` 模式下强制校验/过滤目录，新增 `bot_mail_write`（`create_draft`/`mark_read`/`mark_unread`/`send`，强绑定 `folder + UIDVALIDITY + uid`，`delete` 保持禁用）；CLI 拆分 `bot_github_write` / `bot_feishu_write` 与严格命令分类器（GitHub `selected` 模式要求显式 `--repo` 白名单，阻断 `gh api`/`workflow`/`run`/`release`/`gist`/`project`、飞书 `--as` 切换身份及企业微信所有写动作）；远程 MCP 静态/非 OAuth 新建严格分离登记与授权生效（不自动授予 `read`，`enabledForBot=false`，须经 `bot/connector/access` 预览与确认才可调用），修改服务地址或鉴权模式时立即清空旧 Bearer Token、自定义请求头及 OAuth 客户端/令牌凭据并取消在途 OAuth、强制重新授权，经审核写工具须同时开启 `mcp:write` 并逐次审批。
  - **原子出站消费、统一结果契约与纯只读查证**：所有连接器写入强制通过私聊审批卡逐次确认，禁止 Auto Review、`grantScope: "turn"` 及旧版 `bot/confirm/respond` 绕过；最终出站前经 `claimLiveOutbound` 原子认领（`waiting → running`）；`MastraEngine` 统一校验连接器写工具业务结果（`classifyConnectorWriteResult`），CLI 非零退出、MCP `isError` / `MCP_CLIENT_TOOL_EXECUTION_FAILED` 与明确 4xx 错误记为 `failed`，GitHub/飞书 CLI 退出码 0 但缺有效 URL/ID 回执或 Google API HTTP 200 返回 `{}` 时记为 `unknown` 而不再误记 `succeeded`；重启区分未出站 `not_executed` 与已出站 `unknown`；`private-connectors.ts` 查证原操作严禁仅凭 ETag / 文件版本 / 修改时间 / 名称变化判定成功（Calendar 更新须核对本次专属 `cetusWriteId` 与全部变更字段含参会人/地点/说明，无唯一可信证据的 Drive / QQ 邮箱 / 删除 404 保持 `unknown`，撤权后零上游调用）。仅完成本地自动化与模拟服务验证，真实第三方 OAuth/CLI 与双机现场验收待测。
- 修复隔离浏览器页面守卫重复注册及同页连续被拒导航（如 `chrome://` 触发错误页后紧接 `data:`）时的异步恢复竞态：按页去重监听并串行执行 `about:blank` 复位，每次复位后复查当前地址，连续失败时 fail-closed 关闭页面并记入审计。
- 修复 Windows 托管 Bot 读取 PDF 时，字体和字符映射目录的尾部分隔符导致 PDF.js 在解析前拒绝文件的问题。个人直连仍只支持文字。
- CET-078 新增[个人节点终端向导](../../deploy/bot-runtime/README.md#仅供本人使用的节点)、私网扫码、本人设备管理、独立话题与文本流、模型选择、每日额度和原号查证。托管入口与个人目录互斥。个人模型不装配工具、长期记忆、计划或连接器。仅隔离验证，未部署。
- CET-078 修复另一台授权手机切换模型后，独立 Bot 可能把旧连接的下一条消息投给新模型的问题。回合预检核对本连接的模型，发现变化时拒绝旧请求并保留未投递证据。

- CET-077 恢复定时任务前先预留账号配额，暂停或删除未确认时保持停用。统一连接器只读动作和用量计算。与 Mac 守护进程核对未消费票据及活动流，避免已过期待用票据长期阻止升级。恢复点增加外置连接器密钥的按角色核对。

- CET-046 接入[专属 Notion 和多库 Git](../../docs/bot/architecture.md#p6-隔离知识库服务)。支持加密登记、根页限制、读写分离、确认后单次写入及回执查证。绑定知识库的空间关闭通用 MCP，旧账号 Vault 不自动迁移。已绑定话题的历史读取结果为空且与持久化记录不符时，拒绝继续回合。
- CET-070 按每张派发回执的目标电脑核验授权，撤权后不再返回该电脑的文件入口或工作台跳转引用。用旧引用再次解析会返回 `permission/denied`。
- CET-071 修复同一话题中工具调用与最终回复合并存储后，下一轮漏掉助手回复、可能重复调用工具的问题。只在[授权与历史预算](../../docs/bot/architecture.md#124-分层-prompt-编排连接器实时状态与-maxsteps)允许时带入最终正文。

- CET-075 支持按本人选择跟随节点本地审核、复用工作模型或指定已授权模型。[可选组件](../../deploy/bot-runtime/README.md#独立本地审核模型)独立加装，撤权、失联及无效输出转人工。保留旧偏好和审批历史，增加[兼容副本导出](../../docs/shared/compatibility.md#独立本地审核的升级与回退)。

- [普通派发预检](../../docs/bot/architecture.md#144-传输)只匹配一台电脑且需要探测时，在同一条短租约连接上读取工作区，省去一次租约申请和握手。工作区每次现读，授权或目标发生变化时丢弃结果。会话分页、模型目录和写入仍使用各自的连接。

- CET-057 新增专属 Chrome 受限议题查询的现场验证、任务信任与独立无工具审核。默认逐次确认，节点默认仅建议。已发出但失去回执的操作保留待核实，审批和执行分别记录。

- 修复“新建会话的任务做到哪里了”等进度问句可能再次弹出派发确认卡的问题。静态和动态路由都保留进度查询，不会把任务名中的动作当成本轮派发或停止请求。

- 修复同名数据卷切换子目录可能放量到错误业务账本的问题。自动升级仅接受直接挂载卷根目录的部署，声明或现场任一侧使用子目录都会拒绝，已有子目录部署须先人工迁移。

- 修复服务级 tmpfs 未被识别而使任务文件丢失或被遮挡的风险。首次检查、排空前和候选启动前分别核验 Docker 的服务级及长格式临时挂载。禁止遮挡数据、配置、升级门控和程序路径，保留合法的 `/tmp` 与 `/dev/shm`。

- 宿主机代理在写操作前核实回报确认，失联或撤权后停止推进。隔离锁阻断恢复期间的启动接流，门控漂移禁止回灌。首次建基线与升级前双向核对实际挂载和端口，拒绝遗漏的只读挂载与回环映射。

- 修复普通 DSH 派发无法生成独立确认卡的问题。只有实时目录与准备结果匹配时才能脱离原回合。新派发取代旧回执后，目标不明确时禁止沿用旧会话。创建项目的明确请求也可进入个人工作区核验流程。

- 已审核节点独立签名上报运行构建摘要、协议能力、健康与忙闲分类。旧 Gateway 不支持时降低探测频率，策略同步与模型目录保持独立。
- 可选[本机排空与隔离启动](../../docs/bot/architecture.md#排空与隔离启动)，核对实际包版本、JS 摘要与存储兼容基线。独立宿主机代理校验平台意图、离线清单和私有仓库固定 digest，验证停写恢复点并切换单写者。放量前明确失败可受控回滚，容器无 Docker 权限。旧部署须先人工迁移，真实升级与回滚[待验收](../../docs/shared/feature-matrix.md#升级中心-p2)。

- CET-68 P3 支持动态模式冷闲聊零工具、同话题多域接续与待确认派发调整。按当前授权重建工具，连接器写入和本机执行不随话题延续。`p2.dynamic`、`p2.budget` 默认仍关闭。
- 稳定前缀模式将召回、摘要与派发事实移至当次模型请求的用户消息前段，避免改变系统前缀或写入历史。新增内部预检、预算和路由观测，双层基准区分离线字节复用与实际供应商缓存命中。线协议及数据库结构不变。

- CET-67 P2 默认启用稳定前缀，可用 `p2.stablePrefix: false` 回退。预算仍需显式开启，窗口按完整模型配置、容量后缀和热窗口依次确定。动态工具选择对已声明且未指定 API 的提供商按 `chat` 处理，未知适配器继续使用静态授权投影。
- 普通 DSH 派发新增只读 `preflight_dispatch`，目标唯一后并发查询近期会话和模型目录，保留主机授权和人工确认。已核实终态的进度与交付清单追问引导模型按账本直答。离线基准增加四组配置及逐组串行读取对照。
- `bot_schedule_create` 支持一次性相对秒数 `delaySeconds`（60–31,536,000 秒，与一次性 `runAt` 口径一致），与 `runAt`、`cron` 互斥，审批和入库共用节点换算的触发时间。`/bot/v1` 与数据库结构保持不变。

- 推进 CET-21 P1（Tool Schema 瘦身、可缓存前缀重排、路由边界修复与双层基准套件）：
  - **高膨胀 Tool Schema 瘦身（零放松服务端校验）**：`bot_gitlab_read` 与 `bot_gitlab_write` 模型侧 `inputSchema` 改为精简扁平参数对象（双实例合计从 ~5,496 estTok / 19.2 KiB 降至 ~1,147 estTok / 4.0 KiB），`execute`、`beforeApproval` 与 `ActionTools.observeIssue` 仍使用原严格 `gitlabReadActionSchema` / `gitlabWriteActionSchema` + 实例白名单校验，非法参数返回可读错误且不触发审批卡；`bot_dsh_read` / `bot_dsh_dispatch` 引入 `flattenDshActionBranches` 保留每动作 `superRefine` 与 `ActionTools.addDshTool` 裁剪/宿主枚举锁定/`cwd` 剥离边界；同步精简 `bot_dsh_stop` 及 `bot_computer_*` 描述与 UUID 模型侧 schema（运行期保持严格校验）。
  - **`stablePrefix` 严格前缀重排与日期级 UTC 时钟**：系统提示时钟降为日期级 `Current UTC date: YYYY-MM-DD (Weekday)`（定时任务与过期校验继续使用服务端 `nowMs`）；开启 `p2.stablePrefix`（本阶段仍保持默认关闭）时重排为稳定前半段（L1 安全护栏 → L2 无时钟人格 → L3 固定指令 → L6 按 `slug` 排序技能目录 → L5 置顶记忆与稳定工具指引 → L7 静态场景指导）在前、动态后半段（召回记忆 → `threadSummary` → 拆出的动态 `pendingDispatchContext` / `dispatchContextSummary` → 日期级 UTC 时钟）在后，并在 `budget + stablePrefix` 下保持置顶记忆稳定。
  - **修复两处路由与安全边界缺陷**：`action-tools.ts` 中 `bot_computer_exec` 英文命令触发词补齐词边界，避免 `GitHub`/`GitLab` + `Mac` 误挂本机命令工具；修复 `computerHints` 先删后取导致 `remaining` 递减成死代码的问题，保持按 `(nodeId, accountId, botId)` + `scope` 隔离与 TTL/切题/`clear()` 失效。
  - **内部缓存指标观测与双层基准**：`MastraEngine` 新增 `normalizeDetailedUsage` 与内部 `onTurnUsage` 回调（兼容 AI SDK v2/v3、OpenAI Chat/Responses、Anthropic、DeepSeek/Magpie 缓存字段，严格不破坏 `/bot/v1` 线协议 `BotTurnUsage`）；同步修正 `test/p2-cost.mjs` 中 `approval` 执行计数漂移（156/156 全绿）；新增 `test/cet021-bench.mjs`（离线确定性 Layer A + 环境变量可选真实模型 `--live` Layer B）与 `test/cet021-p1.test.mjs`。已重建 `lib/`；未重启/部署运行中容器，真实模型 `--live` 实测待配置凭据后按需运行。

- 修复 CET-066（Bot 派发确认后无感知、状态同步偏慢与历史卡片落位）：
  - **受控上下文感知与零 LLM 终态回执**：`DispatchConfigService` 新增按 `(nodeId, accountId, botId, topic)` 严格隔离的 `dispatchContextSummary` 并注入 `dshGuidance`（附带防幻觉、防重复派发约束）；首次达到权威里程碑（`needs_user`、`succeeded`、`turn_end`、`failed`、`interrupted`、`cancelled`）时经 `claimReceiptMilestoneAtomic` 原子去重落库一条零 LLM、零配额的受控跟进回执消息（`drec:<attemptId>:<milestone>`），并通过既有 `publishTaskOnce`（`bot/task-attention` / `bot/task-result`）发送独立确定性去重提醒，不触发 `bot/turn-ended`。
  - **Bridge 实时 watch 协调器**：`BotDshDispatch.openDispatchWatch` 与 `DispatchConfigService` 在任务处于 `accepted` 活跃态时按 `(owner, host, route)` 维持受限只读 watch 连接，收到零正文 `dispatch/changed` 提示后立即节流并触发权威只读 `handleInspect` 落账，再经既有 `bot/private/changed(kind:"task")` 推给在线手机；终态或失权立即退订断连，旧 Bridge 自动降级轮询兜底。
  - **历史 `turnId` 与回执元数据回填**：新增 `assistant_turn_bindings`、`dispatch_receipt_messages` 表并在 `annotateHistory` 中联合既有 `private_operations` / `turn_evidence` 回填权威 `turnId` 与受控 `dispatchReceipt`（经可选能力 `bot/v1/dispatch-receipts` 协商门控，兼容旧客户端严格解码；清题/删题及按节点清理时同步处理并保留活跃占用回执）。Review 加固覆盖 `onReceiptMilestone` 先落库后认领防悬空、上下文 `canSee` 与控制字符转义、watch 升级超时与不支持冷却、并发 `inspect` 补跑、个人 `onEnded` 对 `needs_user` 返回 `retry` 及 `needs_user` 解除回落 `running`。新增回归测试 `packages/bot-runtime/test/cet066-dispatch-followup.test.mjs`。已重建 `lib/`；待重启/部署运行中容器与真机验收。

- 修复 Cetus Bot 专属会话 V2 自然语言派发 DSH 任务体验偏差（CET-055 / CET-054 / CET-056 / CET-060）：
  - **路由与工具装配**：开启 `dispatchConfig` 时不再向模型挂载遗留 `bot_dsh_personal` 写/查工具，避免普通 DSH 派发被误路由到个人队列并将单能力失败夸大为整机失权；`turn-intent` 与 `action-tools` 支持多句追问及省略主语的自然语言派发意图识别（如「在 Mac 上派发」「那你再派发一个」），同时在「先讨论一下，不要执行 / 暂不派发」等明确拒绝场景继续阻断写工具。
  - **禁止绕过派发确认**：`bot_computer_exec` 增加 L0 阻断规则 `dsh-cli-bypass`，硬性禁止通过 `dsh` CLI / `dsh headless` 绕过正式 DSH Bridge 派发审批，同时保留普通 Mac 终端命令控制能力；`action-tools` 静态回退循环严格隔离 DSH 派发回合与 `bot_computer_*`。
  - **真实模型目录与智能推荐**：`bot_dsh_read` 新增只读 `get_model_catalog` 动作直读目标宿主 `dispatch/config-v1` 模型与思考强度目录（不唤醒冷会话、不虚构认证保证）；`DispatchConfigService` 支持按任务推荐模型与强度、默认模型不可用时降级推荐可用候选（`default_fallback`）、强度不兼容时保持 `ready: false`（`effort_invalid`）、保存多轮待确认上下文（`pendingDispatchContext`），并在同目标已有在途/未知结果任务时返回 `existing_task` 避免盲目重复派发。
  - **自动弹卡与步骤反馈**：`bot_dsh_dispatch` 同时兼容 `hostId` 与 `targetRef` 及含附件回合，成功生成预览后返回干净的非错误结构并推送 `bot/private/changed(kind:"preview")`；步骤文案改为可读中文（「查询电脑与工作区」「准备电脑任务配置」等）。新增自然语言端到端回归测试 `packages/bot-runtime/test/nl-dispatch-e2e.test.mjs`。已重建 `lib/`；未覆盖或重启运行中的 `cetus-bot-runtime` 容器。

- 握手被 Bridge 以 `permission/denied` 等明确错误拒绝时，不再改写成 `DSH dispatch is unavailable`。派发前配置开启时，模型请求新建或续发会打开已填好电脑、工作区和会话的确认卡，确认前不建会话。

- 修复 CET-063 模型流式错误被吞没与失败回合退出重进丢失：`mastra-engine` 遇到 `error`/`tripwire` 流事件时复用 `describeGroupModelFailure` 做脱敏分类（`tripwire`、`http:400/401/403/404/408/422/429/5xx`、`timeout`、`network:*`），写入不包含提示词/密钥/响应体的 `bot-model-run` 结构化警告并返回可定位中文错误；`ledger` 新增 `failed_turn_messages`（外键级联随 `turn_intents` 清理，清题/删题同步删除），在不污染 `mastra_messages` 上下文的前提下将其并入 `listHistory`（覆盖新建空白会话的首轮失败、游标分页及旧 offset 分页）。已重建 `lib/`；待重建/部署容器镜像并完成真机验收。

- 私聊记录、人工审批、回复快捷操作、独立 GitLab 保存及派发前配置默认开启；`privateChat.accountIds` 省略时面向已有授权账号，显式空名单或对应 `false` 可关闭。`dshDispatch.enabled`、`personalQueue` 同样默认开启，账号、电脑和单 Bot 授权仍单独生效。强制派发策略下列工作区、会话、待审批及只读观察改用配对租约；关闭配置时不得回退旧版写入口。新增节点对配对读取与后台队列身份边界的回归。

- CET-055 新增默认关闭的 `privateChat.dispatchConfig`（`bot/v1/dispatch-config`）：精确分派 12 个 RPC、`bot/private/lookup` 派发命名空间与 `bot/private/records` `tasks[]` 投影；建立 `dispatch_occupancy` 跨重启持久占用、崩溃恢复、`origin/prepare/revise/confirm/dismiss` 原子认领与防绕过闸门；个人队列增加纯只读 `inspect`、本人原文校验、旧未绑定项自动暂停、统一注入时钟与不重复建会话/入队的 `recheck`。第二轮补齐 `turnOutcome` 严格终态与单调保护（防迟到回包覆写状态或 `verification`、消除相同查证 `changed → inspect` 回路）、个人新建会话以 `boundConfigRevision` 为基准、`options`/`prepare(select)` 游标分页、`CoordLedger` 待办读写与原子认领（各预览独立 `confirmId` 避免双端并发碰撞）、`MastraEngine.readDispatchOriginMessage` 持久记录核验（新增 `private_synthetic_turns` 保留零步骤合成轮次标识，入队与出队双复核）、快捷操作 `kind: "dispatch"` 及 `DispatchConfigLedger` 复用 `BotLedger` 可重入事务（修复嵌套事务异常）。第三轮将绑定队列查证请求号对齐 `binding.sendRequestId`（保留旧单 `hash(id, item.id)`）、在认领前与异步 `configOpen` 入队前及出队复核本人原文与 `revision`、在 `revise` 中按原 `catalogRevision` 跨页核验 `bot/dispatch/models` 第二页模型，并将 `#recordTimelineAttempt` 异常隔离在发送成功状态之外。第四轮新增持久化 `personal_inspect_outbox` 与 `onEnded` 钩子（`onPhase`/`onRemoved` 同步直传 `actor` 以支持冷重启），队首结束后在领取下一项前自动执行只读 `handleInspect` 结算原尝试并释放已完成占用（离线/未知结果继续锁定并退避重试，证据不全仅记 `turn_end`），同时在 `handleOptions` 隐藏无本人原文时的 `personal` 目标并在 `handleRevise` 中严格处理 `ordinary ↔ personal` 路由切换、deadline 收紧与事务内协议校验。第五轮补齐两项阻断保护：`personal_inspect_outbox` 增加 `queue_id`（含旧库迁移与 `NULL` 保守阻塞）并在认领下一项前原子核验同会话待查证记录与 `isSessionOccupiedByOther`，同时禁止 `updateIntentPhase`/`bindSessionAtomic` 覆盖他单占用并在查证结算后仅唤醒对应会话队列（保障不同会话独立推进）；`handleOrigin(kind:"message")`、`savePreview`、`revisePreview` 与 `confirmAtomic` 持久固定服务端 `origin.executeBy` 上限（普通响应仍不暴露个人字段），防止 `personal → ordinary → personal` 往返改选或重启续期。真实宿主与双机联调待阶段四验收。

- 首次并发获取保存按钮时，较早发起的列表核验不能用迟到的旧快照撤下新按钮。目标快照一致时，多端仍可各自获取按钮。

- 核对保存目标或评论权限时发现变化，会撤下同一来源在其他连接上的旧保存按钮。恢复后需重新获取按钮，失效前开始的列表检查不能重新签发旧快照。

- 快捷读取按实际回合准入返回回执，明确拒绝后同号查证与重放返回原拒绝。GitLab 路径与项目号须一致，展示后项目路径、可见范围、评论身份或权限变化会使旧保存按钮失效。

- 新增默认关闭的[私聊快捷操作](../../docs/bot/architecture.md#私聊快捷操作)。节点按原题和连接签发动作，同组仅消费一次，断线后可按请求号查证。支持授权 GitLab 议题查询、简报和计划，保存评论复用独立人工审批。未开放 Notion 追加或快捷派发。

- 修复清题或删题期间通知巡检误撤销审批的问题。删除前失败且原数据完整时，仍有效的审批可继续处理。失权和到期检查照常执行。

- 修复清题和删题中断后仍能检索原文的问题。已派发的 GitLab 评论可在授权仍有效时补存一次可信迟到收据。原连接在其他端清理话题后可收到同号撤销。

- 修复浏览器审批缺少具体选项、接管后跳过被记为成功、已发未结的凭据随清题丢失，以及 GitLab 评论读回未复核可见范围的问题。新旧客户端混用时，节点按发起回合向支持端标记旧现场确认。

- CET-054、CET-056 增加按账号启用的[私聊操作记录和人工审批](../../docs/bot/architecture.md#私聊记录与人工审批)。保存逐项决定和执行状态，支持受限的只读重查。独立待办首批仅支持符合条件的 GitLab 议题评论，旧工作流停止后才可认领。外部写入仅经回环替身验证。

- 修复 Mac 基础控件点击无效的运行时链路问题并明确区分点击结果（CET-16）：`turnIntent` 不再把带显式桌面词（屏幕/桌面/副屏/窗口/弹窗/对话框/截图）的非 DSH「电脑」指令误判为 `hosts`；`ActionTools` 对直接 UI 点击指令（如「点击确定」「点击“确定”」）、已适配原生应用名及同作用域 GUI 跟进回合保留 `bot_computer_*` GUI 工具（继续严格排除 DSH 查询、否定、咨询和引用数据）；`MastraEngine` 在挂载任意 `bot_computer_*` 工具时均注入 `COMPUTER_VISION_GUIDANCE`（不再仅限 `bot_computer_exec` 在场）；`bot_computer_mouse` 回执明确区分 `delivery_failed`、`delivered_no_change` 与 `delivered_changed` 并透出 `deliveryMethod`、`stateChanged`、`frameChanged`、`hitEnabled` 及 `postActionCaptureError`。
- 个人群默认与私聊双向严格隔离（CET-17）：`resolveGroupExecutionPrivacy` 将 `single_account` 与 `multi_account` 的 `personalMemory`、`personalInstructions` 统一默认置为 `false`，并在 `MastraEngine` 中双重阻断 `memoryEnabled`、`inheritAccountMemory`、个人自由文本指令、个人人格预设（回退 `default`）、全局空间偏好记忆及 `bot_memory_*`/`bot_history_search` 工具挂载，确保不读个人历史、不自动提炼或写回私聊记忆；协作群隔离限制与个人群既有工具授权门禁保持不变。
- 修复多步工具调用回合读回历史丢字及重连订阅回放乱序丢帧问题（CET-18）：`extractMessageText` 优先拼接 Mastra format-2 消息 `parts` 中的全部 `text` 片段（而非只取可能仅含末步的 `content`），避免多步工具调用后刷新历史丢失前段正文；`rpcTurnSubscribe` 在存在待回放帧时先按 `seq` 严格顺序刷完回放与期间新产生的事件，再加入实时扇出，避免实时帧先于 `setImmediate` 回放到达导致中间增量被客户端按旧序号丢弃。审批恢复回合在 Mastra 存储中按 `responseBoundary` 拆分为多条助手行，拼接后与流式及终帧正文一致。
- 修复个人群 Bot 删除或退权后 `groupSummary` 成员显示名回退为内部 `botId` 的问题（CET-13）：移除成员时保留最后已知显示名到 `display_alias`（或回退至该群最新消息的 `sender_name`），`groupSummary` 缺失时兜底显示「已删除 Bot」，重新显式加入时清理旧别名；历史消息署名保持可读，新建同名/异名 Bot 不会继承旧成员身份或权限。

- Timeline observer 与 DSH dialer 现在只接受已登记的 session/tree projection 坐标，严格核对 task、attempt、sourceRef、binding、summary session/tree，失败保持 `unknown` 或 `revoked`，不自动重发写请求。Timeline capability scope 绑定 lease、Bot/space/thread、host grant、auth epoch 和 Gateway policy revision。
- 生产 Runtime 默认把 `BotLedger` 的 Timeline projection registry 接入 DSH dispatch。集成方在创建或恢复 task attempt 时调用 `registerTimelineProjection`，读取路径按完整 binding 坐标查询，仍可注入更严格的外部 verifier。

- 修复 P2 dynamic 回合丢失已授权 Computer、专属 Mac Chrome、浏览器截图和下载工具的问题。动态投影现在按用户明确的桌面或浏览器动作保留对应工具，同时继续排除 DSH 工作区、会话和进度查询的 Computer 工具。

- 补充 [Bot–Bridge–DSH 接入规范](../../docs/shared/bot-bridge-extension.md)，统一 DSH 工具装配、Computer 边界、确认、降级和结果未知处理要求。

- DSH 工作区、会话、进度和未完成任务查询优先使用 Bridge 只读工具。此类查询不再挂载 Mac Computer 工具，避免把结构化工作区读取误路由为桌面检查。

- P6 协调计划增加可选 `bot/v1/coord-plan`。节点在同一协调账本中保存独立事项、依赖图和资源认领，拒绝环路、重复来源、跨主体引用及同树并发，按 `coordMaxConcurrent`（默认 2、上限 8）限制有限并发；计划只读投影保留多目标部分结果，逐项取消冻结未发项并按 operation 去重，重启释放认领且未知结果继续查证。未协商或撤权时降级到 P5 原话题只读路径。

- 模型目录支持 provider 的 `exposeToGateway: false`，可同时隔离自动发现和同 provider 的静态模型。发现连续失败两次后清除旧目录并即时上报，目录变化触发的 Gateway 上报改为串行合并，避免并发使用同一报告修订号。

- 新增可选的[任务话题](../../docs/shared/compatibility.md#任务话题升级与回退)和跨话题只读查询。可信登记时按目标关联，自动创建和自动归档可独立停用。无整体完成证据时保留活跃话题，查看和恢复不重投。

- 清空和删除话题时隔离在途请求的查证记录，继续撤销可能已投递的提醒，阻止旧回合重放。同目标同批跨事项保留全部证据，优先提醒本人审批。

- 普通派发可独立确认，崩溃后只核对已认领请求。`coordView` 和 `taskPush` 默认随派发启用，`pendingDispatch` 保持默认关闭。详见[回退步骤](../../docs/shared/compatibility.md#异步跟进的启用与回退)。

- 修复改派对象与引号内版本限制丢失的问题。普通和个人派发在逐步、聚合两种模式下统一核对主机、版本和排除条件，代码块里的示例不参与选择。
- 修复多词电脑名及前置引号标签丢失后误选唯一会话的问题。个人创建、注册工作区和创建工作树须在写前按本轮原文核实电脑、动作、名称和来源，禁止模型换机或改名。
- 开发委托按本人指定的主机、项目、版本与会话核对目标。同话题关联和方案材料须重新查证。分页缺口、歧义、离线或目标变化时不自动派发。普通新建成功后先记录可查的关联，未知结果不重投。
- 可选 `dshDispatch.executionTargets` 聚合读取并支持[私聊目标选择](../../docs/shared/protocol.md#私聊目标选择)。默认关闭。选定后沿原路径确认，改选作废旧预览，旧端保留文字澄清。受管写开关独立且默认关闭。
- 开发委托按主动作区分修复和查看。搜索、查询等功能名不再遮蔽修复指令。本人同意等前置条件未满足时阻止派发、入队、创建和停止，跨服务后续指令也遵守原句限制。
- 修复否定、咨询和只读请求误入个人队列或触发普通派发的问题。换题压缩保留带来源的长期隐私和表达限制。
- 自定义 MCP 聊天动作需配置节点本地审核规则 `p2.mcp`。静态、动态、发现补载和回退统一限制来源与参数，未知工具仅保留目录管理。升级前请核对[配置要求](../../docs/bot/architecture.md#113-自定义远程-mcpoauth-21--bearer--headers)。
- 逐步核验连接器、技能、主机及动作授权，隔离撤权后的结果和旧审批，修正私聊审批恢复重复累计用量。单账号群增加随消息清除的本地纯文本回复标识，不更改协议。
- 个人私聊支持六种表达指导。新增按 Bot 与适配器限定的动态工具选择、同轮发现补载、上下文预算和稳定提示前缀，优化项可独立关闭。

- 跨页核对会话归属与版本族。扫描不完整或标题证据不足时不自动续接。停止前复核在途请求，隔离损坏的队列记录，恢复时不重发结果未知的消息。

- 个人 Bot 可检查获授权主机、工作区及已有会话，按本人原文派发。个人队列持久保存发送意图，电脑原生消息优先，正常结束后顺序投递。新增 Web 修订校验、手机断开后的授权复核和未知结果防重放。

- 为任务历史建立分主体索引，在一次校验内复用回执和上下文。发现上下文身份替换或归属不明的损坏记录时拒绝操作，保留旧记录。

- 新增按原命令只读查证。历史顺序摘要与命令同步落盘，直接查状态也检查证据。

- 为具备原授权的长任务提供有界命令证明，校验命令索引与独立日志，旧端详情保持原格式。

- 按连接核验创建前拒绝，保留宿主决定序号。只有获授权且协商成功的任务视图和回执才携带最小拒绝信息，默认关闭。

- 独立命令适配器核验绑定创建前拒绝证据。缺少双方协商或无法核实原命令时保持未知，仅允许授权查证。

- 收紧主话题派发、命令查证和拒绝后续发。增加独立附件引用适配器和[停写恢复点](../../deploy/bot-runtime/README.md#节点停写恢复点)，附件输入未接入生产。

- 修复 P7 跨空间转移：仅在 `check()` 提交点成功并记录 `unknown → written` 后报写入成功，未过提交点转 `invalidated`；修复 P6 共享知识副本目录正文与 commit 错配，查询前后核对当前 published commit，不一致抛 `knowledge/unverified`。

- 减少 Git 更新普通文件时知识库限额扫描的 `unsafe-vault` 误报。仅在复查证实特定链接数变化已结束后重新全量计数一次。保留配额和最终扫描校验，遇到瞬时符号链接仍拒绝，同步仍可能偶发失败。[复查条件](../../docs/bot/architecture.md#p6-隔离知识库服务)

- 核对并持久化[宿主拒绝证明](../../docs/shared/protocol.md#主机资源拒绝回执p5)。协商 `bot/v1/task-refusal` 后，命令视图与状态回执可带 `refusal`。旧 App 仍收到取消阶段，不下发新字段。受理后断线只查原命令，不重新提交。

- 新增 P7 空间路由与记忆隔离：话题主空间与临时上下文、按空间过滤的历史检索与摘要、独立空间记忆和须有证据的全局偏好（只存全局要求分句）、存量记忆按批分类与撤回、跨空间转移预览与单次确认。引擎选项 `spaces` 默认不启用。`thread_history_index` 和 `thread_summaries` 增加可空的空间列。

- 空间与知识库接入传输层：节点配置 `spaces.enabled`、`spaces.knowledge`（默认关闭）开启且签名策略带 `spaces` 段时协商 `bot/v1/spaces`、`bot/v1/knowledge`，提供 `bot/space/*`、`bot/knowledge/*`、`bot/turn/send.spaceTarget`、`bot/turn/started.space` 与 `GET /oauth/notion/start|callback`。路由回合按签名资源门禁连接器、MCP 与 DSH 主机，不挂扩展工具、旧 Obsidian 工具与电脑控制；已协商会话的主话题与未绑定话题只有通用能力；旧端看不到已绑定话题、计划与回放。撤权时中止在途回合并删除其 Mastra 消息。知识状态存于 `knowledge.sqlite`。

- 修复任务 RPC 主话题判定误用 `node:worker_threads` 的 `isMainThread`（恒为真）导致限制失效。

- 新增只读任务视图能力 `bot/v1/tasks-view`（`context.tasksView`）：`bot/task/list|get|events` 与带 `taskId` 的 `bot/task/context/read`，不依赖 `taskWrites`。事件 `seq` 跨修订单调，`afterSeq=0` 返回保留窗口，越界时 `resetRequired`。被后续命令替代的 `accepted` 命令不再卡住任务；开关修订变化时视图失效。新增内部单写入口 `appendDedupedEvent(scope, taskId, sourceKey, draft)`，按来源键幂等，已裁剪的来源不复活，`task_events` 表结构不变。

- 新增待办关联能力 `bot/v1/task-interactions`（`context.taskInteractions`）：经 `/mobile/bot-v2` 只读 `task/pending` 同步零正文提示，生成 `pending_opened` / `pending_closed` 事件，提示消失记为 `cancelled`。旧客户端收到的事件去掉新字段。目标电脑离线时未结任务置 `host_offline`，不可执行也不可查证，且不覆盖更高优先级原因；离线主机跳过待办同步。

- 新增 P4-D 任务交付物快照：节点配置 `dshDispatch.taskFiles`（默认关闭，与 `taskWrites` 无关）开启后协商 `bot/v1/task-files` 与 `context.taskFiles`，提供 `bot/task/file/list|exports|snapshot|read|change`。快照经只读 `task/export/list|chunk` 固定版本分片复制，校验总长与 SHA-256 后原子发布；版本变化记为 `conflict`，撤权记为 `revoked` 并删除副本。已完成快照在原机离线时可读，`bot/task/get.files` 返回本任务快照。配额 `taskFileQuotaBytes`（默认 256 MiB）、保留期 `taskFileRetentionDays`（默认 90 天，收藏不自动清理）。默认 `isHostOnline` 改读 `list_hosts` 探测缓存，未探测时保持未知。连续分片复用同一租约和连接（`openDshTaskSession`），连接断开、`auth/invalid` 或租约剩余不足 3 秒时续租，单次复制最多续 20 次；并发复制限每个账号/Bot/空间 2 个、每节点 4 个，超出返回可重试的 `transport/rate-limited`。仅本机授权复核失败才记为 `revoked`；Bridge 返回的 `permission/denied` 或 `dsh/target-changed` 只让本次复制 `failed(copy_failed)`，`exports` 返回 `dsh/target-changed`，待处理提示读取视为未知并保留原提示。配额只计 `pending/copying/ready`；快照记录所属线程、设备与各级 epoch，原所有者不可再达（设备重新注册、epoch 变化、线程删除）时由策略复核撤回并释放配额，收藏也不例外。
- 新增节点暂存：持久队列、按修订编辑撤回、冻结与原命令复联核对，节点配置 `dshDispatch.taskQueue`（默认关闭）开启后协商 `bot/v1/task-queue` 与 `context.taskQueue`，提供 `bot/task/queue/list|stage|edit|withdraw|review|submit`。队列事实按来源键投影为 `queue_item_updated` 任务事件，两段事务、读取时补齐并跨裁剪去重；未协商的会话收不到该事件且游标照常前进。提交须本人显式调用，前序原命令查证完成且目标空闲时才领取，领取与一次上下文追加原子消耗后走原发送流程。停止记录只作用于原回合。生产来源补充同步 `matchesLocal`。无后台消费者、自动派发或重试。
- 新增隔离的空间授权、多库 Git 只读节点和个人 Notion 模拟适配器。显式登记的研发目标封闭旧连接并隔离遗留副本，其他旧库保留原策略。新增本地保护及归档表。主机确认与回执仅用临时仓库演练，尚未接入线上任务、App 或真实上游。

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
