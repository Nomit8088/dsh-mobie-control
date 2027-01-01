# Bridge 开发与配置

## 首页进度和工作区管理

托管工作台通过[协作适配器](../../packages/dsh-mobile-bridge/src/collaboration.ts)读取获权、已加载会话的时间线摘要。协商前提包括独占所有者、可见会话和可用的 Timeline 服务。摘要不唤醒冷会话，不带报告或文件正文。进度和可见性测试见[协作回归](../../packages/dsh-mobile-bridge/test/collaboration.test.mjs)。

工作区沿用 `workspaceRegistry` 的 ID、顺序、环境、归档集和置顶集。RC1 的成员索引及活动钩子不足以证明全区安全。其 `insertBefore`、`rename`、`delete` 没有前置修订参数，桌面写入可在另一次读取后先入队。`archiveAllSessions` 可因活动拒绝整批，单项归档可能触发工作树回收。开发版在这种宿主上提供已知范围的只读预览，未证明安全的成员受保护。

[管理适配器](../../packages/dsh-mobile-bridge/src/workspace-management.ts)定义可选的 `workspaceController.checkedManagementV1`。这是本仓库对上游的接口要求，标准 RC1 尚未提供。接入方须声明支持的动作，`inspect` 同步给出完整范围与逐项状态，`commit` 在宿主真实写入边界执行校验回调并以请求号持久记录结果，`status` 只查原号。需同时覆盖回合、子代理、作业、计划、未决、未知操作和工作树。归档禁止强停及回收工作树，注销只移除登记和默认环境。禁止将先读后写的旧方法包装成条件写。

预览绑定签发时的注册表和管理提供者。Cordis 改换同一服务的追踪代理不影响预览，替换底层服务则需要重新预览。批次执行中发生替换时停止派发，保留未开始的明细。首次确认成功和断线后查证成功都要求原请求号匹配、宿主已提交、归档集中存在该会话且置顶集中没有它。任一证据缺失或矛盾时保留待核实，核对期间被替换的提供者返回的结果也不采信。

[操作账本](../../packages/dsh-mobile-bridge/src/workspace-operations.ts)在 Bridge 数据目录使用 `workspace-operations.sqlite`，操作登记和全体明细先于宿主写入。回退时先停发新写，保留账本、状态读取和原提供者的查证能力。只在一次性目录中运行[工作区回归](../../packages/dsh-mobile-bridge/test/cet084-workspace.test.mjs)，`DSH_INSTALL_DIR` 指向已安装的 RC1 时会用内存注册表额外验证队列行为。实际服务和设备验证另见[现状表](../shared/feature-matrix.md#cet-031-和-cet-084)。

## 个人工作台的隔离验证

开发中的 CET-078 要求未托管、可核实独占历史的 RC1 实例。单独的测试主目录、profile、工作区、数据目录和临时端口缺一不可。**当前市场中的同版本号不能证明含个人设置。** 先按[市场流程](#原生市场安装与升级)确认构建来源。没有兼容的签名发行物时仅在源码隔离环境验证，不替换现用插件。

未配置 Tailnet 可加载插件和本机管理。无个人授权时不启动个人监听。通过本机回环打开已鉴权的 Web 设置，查看「连接 Cetus 手机」或插件备用面板。授权入口使用原生 owner 会话，不向手机发宿主登录信息。按[操作指南](../app/usage.md#扫码连接自己的电脑)选网卡和本人会话。审批、提问需本机事件流已就绪，缺少新鲜性证据时请在电脑处理。未分组会话不能因为路径相同就继承工作区授权。

出码后设置页只轮询本次邀请的状态和申请者，沿用本机页面凭证及修订检查。等待扫码时不重复扫描会话目录，二维码仅在出码时返回。确认前复查实际授权，结束后刷新目录。核对消息时从「已授权的手机」选原设备，在「核对消息受理」输入手机显示的完整请求号。受理证据仅证明该消息已入队。

从仓库根运行，先构建共享协议和 Bridge。需指定本地 RC1 安装目录，另行确认是否允许临时监听所选私网。详见[宿主探针](../../tools/bridge-probe/personal-rc1/README.md)。

```powershell
pnpm build:bridge
node --test --test-isolation=none packages/dsh-mobile-bridge/test/personal-domain.test.mjs packages/dsh-mobile-bridge/test/personal-workbench.test.mjs
node tools/bridge-probe/personal-rc1/run.mjs --personal
```

`--lan` 另需临时设置 `CETUS_TEST_LAN_INTERFACE`，只在授权的本机私网接口上运行。服务重启只尝试原地址、端口、网卡指纹、目标和历史域均相同的记录。地址被占用、网卡变化、历史目录替换、发现其他使用中 profile 或原托管记录时，先查明原因。不要改目录标记、删授权库或用旧备份重新启用。停用保留绑定，撤销可在监听关闭时进行。详见[本机安全边界](../shared/security.md#个人设备与本机管理)。

`--lan` 同时运行[文件探针](../../tools/bridge-probe/personal-lan/files.mjs)。用已登记的临时工作区和合成声明，检查跨会话与工作区外读取、分片保存、冷启动及选择期间源文件变化。授权拒绝后重新认证，旧文件引用不能继续使用。

从仓库根运行 `node --test --test-isolation=none --test-name-pattern=A03 packages/dsh-mobile-bridge/test/personal-workbench.test.mjs` 可核对[待办查证](../../packages/dsh-mobile-bridge/src/personal-pending.ts)。测试串接 App 个人待办与操作记录、协议派发、Bridge、两份 SQLite 记录。手机存储、宿主会话及 owner 答复由夹具提供。丢回执后重连按原号核对，模拟宿主延迟结算、落盘失败、同值竞答、调用被替换与撤权。成功和失败分支均须验证宿主只调用一次。真实 Web 竞答和真机操作另行验收。

### 从个人工作台转为托管

只在 App 添加平台账号无需转移现有工作台。若要移交同一历史域，先停止发起操作、核对待查回执并完整停机备份。重新打开本机管理，撤销所有手机，关闭直连和备用入口。核验满足条件后才显示「为转托管永久停用个人入口」。确认会使这一历史域拒绝后续个人写入，**操作不可撤回**。此步骤不转移凭据，也不授予平台所有权。接下来仍须走下方原生核实和固定所有者认领流程。

保留主目录与个人数据目录中的两份登记和移交记录。缺失、损坏、锁冲突、目录变更和恢复单侧旧记录都须停止并查明原因。平台不可验证时不要清除标记或临时启用旧授权。停用直连本身不等于永久移交。没有个人接入记录的原托管用户无需执行本节步骤。

## RC1 接入与迁移

Bridge `2.1.0` 仅适配 DSH `0.4.0-rc.1`，要求 Node.js `^24.22.3 || >=26.13.1`。原历史域提供方使用同一安装中的 Cordis `4.3.0` 和 JSONL `0.4.0-rc.1`。请先确认[安装来源](#原生市场安装与升级)，不要覆盖旧包、授予版本豁免或拼接不同安装的依赖。

| 使用场景 | 核对步骤 |
| --- | --- |
| 开发与联调 | 在独立源码副本中[构建](#构建与检查)。使用专用 `DSH_HOME`、独立 profile、空白身份、测试数据与历史目录、独立端口。不要在已被运行实例链接的工作区安装依赖或重建 `lib`。 |
| 原实例升级前 | 按[升级中心说明](../gateway/operations.md#升级中心和离线登记)核清旧候选和在途操作。停止新写入，确认运行、队列、审批、提问、传输和未决写入已排空。将旧安装、配置、历史、附件、主机身份及见证做一致备份，留在目标机并限制为本人可读。 |
| 先恢复宿主 | 停用不兼容的 Bridge 和提供方，由 RC1 原生 JSONL 独占原历史根。保持原 Web 访问边界，检查 CLI 和实际进程版本、旧会话及缺失插件。此阶段无法通过该 Bridge 接入手机和 Bot。 |
| 启用已验证的构建 | 依[原历史域说明](#原历史域-provider)选择共存或接管，核对唯一写入者。完成[配置预检](#切换到-v3-与部署前置检查)后冷启动目标实例，再核对平台授权、实际业务和历史读取。 |

切换失败先停写、保全新增数据。优先在 RC1 上关闭插件，恢复原生 JSONL。工作区与定时任务存储可迁移至 v3，`environment/change` 等新事件可能超出旧宿主的读取能力。灾难恢复必须核对完整旧快照和配套运行时，禁止直接降级读取已迁移的目录、倒退撤权水位或补发未决请求。

**已验证范围。** Mac 独立 RC1 Web 实例已验证安装启用、原生 JSONL 共存、冷热历史、同名同目录工作区、环境变化、检索和 DOCX 转换。热卸载、重装和重启后已核对历史。授权收窄和撤销使用合成授权。[正式切换](../shared/implementation-facts.md#bridge-210-正式切换)另在一台 Mac 完成，核对了身份、历史、控制连接和 Gateway 观测。Windows 全量检查仍有失败，手机真机和实际 Bot 派发待验证。详见[功能现状](../shared/feature-matrix.md#bridge-宿主适配-cet-076)。

## 工作台会话协作

RC1 在首轮 `turn/start` 前保持 `blank: true`。新建会话已经取得 ID，此时仅 `session/team/get` 与 `session/team/update` 可对未归档的本机普通主会话执行。先核对本机环境，解析后比对已挂载的 Agent、Session 与 `subagents.rootOf`，写入后再核对。列表、时间线与子代理消息仍过滤空白会话。通过[首发串联回归](../../apps/mobile/test/platform-new-session-team-integration.test.mjs)验证开启、关闭、默认与拒绝后的附件投递顺序。

## 工作台代码评审（Forge 懒探测）

[Forge 适配器](../../packages/dsh-mobile-bridge/src/forge.ts)通过 `ctx.get("forge")` 与 `ctx.get("forgeSession")` 在运行时懒探测 DSH `0.4.0-rc.1` 内置 Forge 服务（严禁写入 `export const inject`），确保未加载 `forge-bundle` 的宿主实例不受影响。仅独占实例所有者协商 `forge/review/v1`；共享实例及非所有者调用任何 `forge/*` 方法均在路由入口返回 `permission/denied`。

Diff 读取在服务端按规范 URL + `headSha` 做短时 LRU 缓存，按文件索引与单文件补丁两段下发，对超单帧字节预算或二进制文件返回 `too-large` / `binary`。会话双向关联复用 `ctx.forgeSession.track` / `dismiss` 并优先读取缓存投影 `forgeChangeRequests`，不唤醒冷会话。单元测试见 [Forge 回归](../../packages/dsh-mobile-bridge/test/forge.test.mjs)。

[协作适配器](../../packages/dsh-mobile-bridge/src/collaboration.ts)通过 `sessionController` 核对主会话，再按需使用宿主 `timeline` 和 `agentTeams`。按实际服务方法分别开放[五项可选能力](../shared/protocol.md#工作台会话协作)，只允许[独占实例所有者](../shared/security.md#工作台会话协作授权)。缺少 Timeline 时隐藏对应入口，团队开关仍针对当前根会话。时间线快照优先保留完整当前树，不能容纳时返回帧超限，避免截断子任务改变权重。讨论和报告优先保留近期记录。

时间线留言使用操作 ID 标识讨论，按需通过主会话 `prompt` 通知智能体。测试要分开模拟保存成功、通知未知和请求生效。Team 写入后读取宿主值；若 `setEnabled` 抛错，适配器会尝试回读 `isEnabled`，以结构化 `details`（`reason`、`observedEnabled`、`requestedEnabled` 及安全 `upstreamCode`）区分宿主拒绝、请求中断与「状态已变更但持久化失败」并记录脱敏日志。`authorize()` 区分 `not-exclusive`、`not-owner`、`missing-permission`（`permission/denied`）与 `not-negotiated`、`service-unavailable`（`protocol/unsupported-capability`），`host/info` 对协作能力取「握手已协商 ∩ 当前仍可用」。[子代理投递](../../packages/dsh-mobile-bridge/src/activity.ts)使用 `prompt` 的用户身份和 `steer` 投递，需验证跨树、归档祖先、不可接续、重复请求和授权撤销。回执未知时核对宿主记录，禁止自动重发。

Bot 进度回答必须优先使用[时间线进度规范](../shared/timeline-progress.md)。当前 `session/timeline/get` 返回树、任务、讨论和报告，但没有宿主 ETA、Timeline revision、`timeline_pull` 结果或事件游标。Bridge 不得根据工作台 UI 的粗略剩余时间公式向 Bot 伪造 ETA。

[普通原号观察](../../packages/dsh-mobile-bridge/src/dispatch-observation.ts)发送时登记工作区和环境摘要。读[清单扩展](../shared/protocol.md#工作查证只读契约)须核对原授权、独占所有者、可见会话、原环境和稳定落盘快照。[清单核验](../../packages/dsh-mobile-bridge/src/work-observation.ts)要求该轮只有对应用户消息，`timeline_tasks` 调用、变化凭据、成功回执与当前树一致，有效叶全部完成。空变化、后来开轮或重开不再给清单。运行 `node --test packages/dsh-mobile-bridge/test/work-observation.test.mjs` 前先构建协议与节点。回环用合成宿主事件和隔离授权，真实宿主另验。

### 原件与本人待办核验

[原轮待办](../../packages/dsh-mobile-bridge/src/work-pending.ts)需要所有者就绪、当前提醒可核、原工具与原轮相符且尚无处理结果。缺宿主原生到期字段时只在有效提醒窗口内提供证据。文本目标只接受指定单行内容新建成功、随即完整读回且相符的两份工具回执。后续开轮、额外交付、未决或证据冲突时不提供该结论。

[文件核验](../../packages/dsh-mobile-bridge/src/work-original-files.ts)复用已声明的 `present` 坐标和工作台文件描述符检查。仅支持工作区根目录中每件不超过 256 KiB 的 UTF-8 订单 CSV，或一表加一份 TXT 或 Markdown。完整解析唯一订单号列，按后续重复行计数。报告须有唯一明确的末行结论。无报告只限当次完整的单件交付清单。版本从首次核验起固定，声明没有保存发布时字节。按[协议](../shared/protocol.md#本人待办和原入口)检查新旧连接，运行 `node --test --test-concurrency=1 packages/dsh-mobile-bridge/test/work-*.test.mjs`。

## 派发前核对模型与思考强度

在 DSH Web 的「插件」中打开 `@dsh-mobile/bridge` 配置页。保存后重启当前 DSH 实例，Bridge 在启动时读取这两个开关。已安装的旧版插件需要先更新到带有这些字段的构建。

- 「派发前核对模型与思考强度」默认开启。只有已授权的节点才能使用。仍需平台账号权限、电脑授权、单 Bot 调度开关和配对租约。个人队列还需要单独配置 `personalBot` 并通过本人身份检查。
- 「强制使用新版派发」默认关闭，允许旧节点按已有权限连接。本机或平台任一方强制时，拒绝未配对的连接和旧版派发写入。已配对的节点可以读取工作区、会话、待审批快照，个人通道可以观察本人队列。若同时关闭模型核对，强制策略会阻止 Bot 连接。回退前先核对平台策略和电脑已确认的授权状态。

允许协商时，`/mobile/bot-v1` 的升级响应同时带有 `x-cetus-dispatch-config` 和 `x-cetus-dispatch-route`。未配置 `personalBot` 时路由为 `ordinary`，配置后为 `personal`。节点可据此申请对应租约。Bridge 仍独立验证配对租约、路由及当前授权。受管任务通道不宣告这组能力。

## 知识库主机副本

在独占主机上预先克隆专用 Git 副本，并在 Bridge 的本地配置中为每个授权库添加一条 `knowledgeRepositories`。默认列表为空。下例中的身份、授权代次和目录须换成本机实际值。`root` 必须是物理绝对路径，Windows 使用如 `D:\Vaults\work` 的本机形式。`origin` 的唯一地址、当前分支和笔记子目录须与 Bot 节点绑定完全一致。每个根目录只登记一次。配置变更后重启该实例。

```yaml
knowledgeRepositories:
  - accountId: acc_AAAAAAAAAAAAAAAAAAAAAA
    nodeId: bn_22222222222222222222222222222222
    hostId: h_11111111111111111111111111111111
    grantEpoch: 8
    botId: my_bot
    spaceId: work
    libraryId: work_vault
    root: /srv/vaults/work
    remoteUrl: https://git.example.org/team/work.git
    branch: main
    notesSubdir: Notes
    authorizationEnv: CETUS_WORK_VAULT_AUTH
    allowWrite: false
    allowPull: false
```

公开仓库可省略 `authorizationEnv`。私有仓库通过主机环境变量提供完整的 `Basic …` 或 `Bearer …` 授权值，配置中只填变量名。Bridge 仅在访问指定 HTTPS 源时把凭据交给 Git，禁用交互、跳转、全局配置、外部过滤器和提交钩子。主机也能核验显式配置的本地 `file:///` 镜像，不接受网络文件共享或镜像凭据。Bot 的 HTTPS 知识库仍须匹配相同的远端地址摘要。

使用普通 `/mobile/bot-v1` 直连和 `dispatchConfigEnabled`。缺少 `x-cetus-knowledge-host: knowledge/host-v1`、配对租约或握手确认时停止。节点核验本人私聊、Bot 调度开关、主机授权、同一空间的 `dsh-host` 与 Obsidian 授权。Bridge 核对租约的 Bot 身份、授权代次、本地登记和双向证明覆盖的完整请求摘要。个人路由还核验 `personalBot`。中继不转发升级头，受管任务通道也不开放此方法。撤销本机权限时移除登记并重启，重新授予电脑权限后须核对新代次。

- **状态**使用配对的 `dispatch/inspect` 身份凭据，独立读取本机提交、工作区状态和远端分支头。状态查询不拉取对象。已证明的本地未推送提交或分叉显示冲突。远端无法核实时不返回远端版本。仅版本不同还需快进检查。
- **写笔记**还需 `allowWrite: true`、节点的写入模式、空间 `read`、`sync`、`manage`、`write` 和本人逐次确认。准备和确认使用配对的 `dispatch/send` 身份凭据。主机只接受笔记子目录下的普通 Markdown 文件，路径包含子目录名，拒绝隐藏目录、Skills、链接、路径别名及设备名。新建直接写入确认的正文，追加保留原字节，总计不超过 2 MiB。准备在主机最多保留 10 分钟，以节点更短的预览有效期为准。
- **推送与查证**要求本机和远端都在原基线。Bridge 在临时索引生成提交，核对唯一父提交、唯一变更路径及完整字节，再用指定分支和精确旧提交的 `--force-with-lease` 防止覆盖并发提交、分支删除或回退。远端回读一致后才报告 `pushed`，随后尝试快进本机副本。若此时用户已修改工作区，保留修改并单独查询本机状态。`knowledge-host.sqlite` 只记录操作和参数摘要、期限、候选提交及结果。断线后通过 `dispatch/inspect` 身份凭据查证原操作，无法证明时保留 `unknown`，不会自动补推。
- **检查并拉取**另需 `allowPull: true`、同一组空间写权限和明确的用户操作。Bridge 核对指定远端提交和快进祖先关系，仅接受授权目录内普通 Markdown 的新增与修改。删除、改名、越界变更、特殊文件、未跟踪或忽略文件、未完成的合并和本地编辑均须先在电脑上处理。不会强制检出、重置、暂存用户改动或自动解决冲突。

从仓库根目录运行 `node --test packages/dsh-mobile-bridge/test/cet046-host.test.mjs` 可验证临时 Git 仓库。构建协议与 Bot Runtime 后，运行 `node --test packages/bot-runtime/test/cet046-host.test.mjs` 可验证回环 TLS、配对租约、撤权与真实推送。测试不连接生产仓库。

## 普通派发只读观察

带原请求号的 Timeline 读取由[协作适配器](../../packages/dsh-mobile-bridge/src/collaboration.ts)核对绑定、派发原号、执行轮次和成功写入任务树的事件。活跃树属于其他回合时不能借用其进度。阶段只取可关联的活跃叶任务标题。运行证据供节点内部核对，模型查询沿用原摘要。只读观察不唤醒冷会话，不提交操作。用[跨轮专项](../../packages/dsh-mobile-bridge/test/v3-timeline.test.mjs)检查旧树残留、清单达成及证据缺失。

[观察适配器](../../packages/dsh-mobile-bridge/src/dispatch-observation.ts)在发送前将原 RPC、授权范围摘要、会话、内容摘要和起始位置登记到 `dispatch-observation.sqlite`。查证需稳定事件快照，核对原消息与轮次，结束时确认保存成功。无法证明时退回静态回执。用 `node --test packages/dsh-mobile-bridge/test/p4-observe.test.mjs` 验证跨主体和迟到请求。

## 会话模型目录

Bridge 通过 `modelController.catalog()` 读取[会话模型目录](../../packages/dsh-mobile-bridge/src/control-settings.ts)。接口缺失、目录为空或读取失败时禁用模型切换，预设和权限目录仍独立加载。切换模型通过 `sessionController.selectModel()` 执行。派发前核对实际模型、提供方和思考强度，无法确认时停止改选，避免静默切到其他模型。

## 控制连接恢复

控制与后台 HTTP 请求分池，分别最多 2 和 6 个连接，建连含 TLS 限时 4 秒。控制挑战和快速读取各限 5 秒，整轮限 8 秒，正常 HTTP 轮询按等待时间增加预算。网络失败依次退避 1、2、3、5 秒并加少量随机延时。检查点过期时，手机触发的唤醒有 5 秒冷却，还须遵守服务端限流。技能库同步批量检查新目录，离线后等待常规扫描，保留授权续期和签名校验。

在本机受保护的 `/admin/debug` 检查 `platform.controlLoop` 的失败次数、重试剩余时间、最近耗时和恢复耗时，`platform.stream` 显示协商结果、连接状态、最近回复年龄、回退次数及冷却时间。配合 `subConditions.checkpointAgeMs`、`reason` 和 `lastPollError` 区分授权过期、网络中断及拒绝。升级失败后暂停尝试 5 分钟，已连通后读失败暂停 30 秒，此期间使用 HTTPS。详见[控制帧和恢复语义](../shared/platform.md#bridge-持久控制连接)。

## 升级中心只读观测

启用平台控制且主机登记成功后，Bridge 在监听启动后尝试首次上报，随后每 30 秒重新采样。长轮询与持久控制连接共用这个周期。Bridge 用登记主机钥为 `POST /api/v1/bridge/observation` 单独申请 `host-control` 挑战，校验主机、平台、来源、方法、路径、正文摘要和可信时间后签名。旧 Gateway 拒绝挑战或网络失败时跳过本轮，登记、控制和业务准入保持原流程。Bridge 与 DSH 版本仍随主机登记更新。[上报实现](../../packages/dsh-mobile-bridge/src/platform-plane.ts)

[观测快照](../../packages/dsh-mobile-bridge/src/upgrade-observation.ts)在加载编译模块时计算一次安装树摘要。依次读取 `package.json`、`cordis.patch.yml`、`client/` 和 `lib/`，各目录内按相对路径排序，逐文件散列路径、空字节、十进制字节数、空字节和内容。`actualReference` 的 `sha256:` 值标识该次加载的包树，不能直接与发布 tarball 摘要比较。源码模式、包身份不符或文件无法核实时填 `null`。快照还报告 `mobile/v3`、本地能力和健康状态。业务策略不可用、轮询失败或 owner 事件流未就绪时标记 `degraded`，控制面或本地授权存储不可用时标记 `unhealthy`，信任已停用时停止发送。

忙闲按已认证的手机和两条 Bot 通道、Bot 在途请求、未结审批与提问、本进程运行或排队的 Agent、当前进程持有的环境初始化锁及已接入的任务资源账本汇总。只发原因类别，省略会话、路径和内容。任一忙碌证据优先。其余情况下，owner 未就绪、Agent 或资源状态不可读、启用任务写入但缺少账本、开启环境初始化预览但缺少跨进程锁目录时，`busy` 为 `null`。当前生产仅支持初始化预览和任务发现，资源账本只在隔离装配中接入。`busy: false` 仅描述已接入范围，不能证明主机已排空。`upgradeCapabilities` 为空，Bridge 不执行升级。

## 个人 Bot 通道

在独占主机普通 Bot 通道显式设置 `personalBot`。将 `accountId`、`nodeId`、`hostId`、`grantEpoch` 与当前平台授权逐项核对，`botId` 指向本人 Bot。`projectRoot` 和 `worktreeRoot` 分别指向预先准备的物理目录，`hostApprovalRequired` 必须为 `true`。项目名限单段，注册和新建使用项目根下的直接子目录。并行写可从已注册的 Git 主仓 HEAD 创建独立工作树和 `cetus/` 本地分支。不会自动合入、推送或清理部分结果。默认工作区需预先登记。

配置个人模式后普通 `session/create`、`session/send`、`session/stop` 被关闭。发送前核对会话位置、原生输入、审批服务及权限预设。仅接受 `read-only` 和 `workspace-write`。在 DSH Web 的插件配置页展开「本人待发队列」，按会话查看和管理节点近期同步的待发文字。面板只通过宿主所有者路由 `POST /api/cetus/queue` 交换数据，无新增监听端口。视图过期或节点拒绝操作时，以节点新视图和原会话为准。

撤权清理仅移除能唯一匹配原请求、消息 ID、文本摘要、入队事件、队列及位置的单文本输入。含额外文件块、重复事件或队列位置不符时保留现场，核对原命令，禁止补发。冷恢复构造移除记录也要核对原始事件。宿主没有提供跨进程原子比较删除保证。

内部只读诊断 `observeTaskFiles` 要求可信原命令、完整授权坐标及原会话。`associated` 仅表示本地关联，`inbox-match` 与 `turn-match` 分别表示有序文件摘要和长度匹配入队记录或原回合记录。同内容可能对应不同票据，不能据此认定原票据已纳入、模型已读取或资源可以释放。未注册生产入口。

## 受管任务通道

[受管任务](../shared/protocol.md#受管任务协议)默认关闭，常规实例没有 `/mobile/bot-v2` 监听入口，个人工作台 `/mobile/v3` 保持原有边界。在配置中显式开启 `platformTaskDiscoveryEnabled` 或 `platformTaskWritesEnabled`（均默认 `false`，且不在 Web 表单暴露）或构造注入时才挂出 `/mobile/bot-v2`，并在同一实例上与普通 `/mobile/bot-v1` 保持互斥。生产 `platformTaskWritesEnabled` 只触发告警和发现，不授予写握手、执行处理器或分片上传。发现配置也可能在监听前打开 `<dataDir>/task-host.sqlite` 并运行恢复与授权对账。内置宿主动作列表为空。写路径依赖隔离测试注入，不能用配置代替。

以下为隔离执行通道的正文约束。只读 `task/status` 支持仅含摘要的 `{scope, command}`，不占用分片缓冲。分片上下文缓冲只存于内存。单个上下文最多 22 片，由协议的 1 MiB 规范编码上限推出（`TASK_CONTEXT_MAX_PARTS`）。配额按账号和节点计算，每组最多 2 个，按片数预留，最多两个完整上下文；换会话、设备或 Bot 不能增加份额。全局最多 8 个，至少要 4 组账号和节点才能占满；按片数计算的字节预留作为附加保护。配额不足时返回 `transport/rate-limited`，与撤权的 `permission/denied` 区分。缓冲期限按可信时间投影到单调时钟计算并由独立定时器自动清理（最长 120 秒），分片校验失败、同键换清单、策略变更、撤权或 Bridge 停止时立即释放，Bridge 重启后需要重新上传。

任务交付物导出另由 `platformTaskExportsEnabled`（默认 `false`，不在 Web 表单暴露）开启，并且需要上述任务模式与可用的宿主 `fs` 服务。开启后登记只读方法 `task/export/list` 与 `task/export/chunk`（[task-export.ts](../../packages/dsh-mobile-bridge/src/task-export.ts)），不依赖写开关。两者沿用 `task/pending` 的单能力租约、精确参数键、本人与任务校验，并在每次宿主读取后重新授权。只读方法（`task/pending` 与 `task/export/*`）使用独立的只读绑定检查 `taskSessionReadState`：不受执行租约和路由约 5 分钟到期限制，绑定在最后一次绑定或提交到期后保留 30 天可读（`TASK_READ_WINDOW_MS`）。撤权、轮换授权、墓碑或本人与任务不符返回 `permission/denied`。未绑定、已归档、移出工作区或超过可读期返回不具破坏性的 `dsh/target-changed`，授权暂不可用返回 `authority/unavailable`。写入仍用原有到期检查。列表只按会话已持久的 `deliverables/presented` 声明，依次判定 `absent`、`unknown_workspace`、`out_of_workspace`、`type_denied`、`too_large`，只返回文件名，不含路径。工作区根与目标都经 realpath 解析，链接到工作区外的文件判为 `out_of_workspace`；敏感文件名、链接目标名与 `.ssh`、`.git`、`.aws` 等敏感目录判为 `type_denied`。宿主 `fs` 的进程路径必须是本机路径，否则 realpath 失败并按不可导出处理。每片只解析一次声明，读取前固定源版本、读取后重新核对。版本变化返回 `file/conflict`，导出时已不合格返回 `file/not-found`，超限返回 `file/too-large`。末片附带整文件 SHA-256，按会话、坐标与版本缓存最近 64 项。同一分片租约可在一条连接上顺序发送多个请求，每帧都重新核对授权。登记被旧 Gateway 以 HTTP 400 拒绝时，一次性去掉全部可选只读方法后重试。

[IsolatedHostCommands](../../packages/dsh-mobile-bridge/test/task-commit.fixture.ts) 只用于独立验证，位于测试目录，未随插件发布或接入监听器。每台合成宿主共用一份临时 SQLite。可信控制方调用 `changeAuthority` 按预期代次变更授权，撤权和再授权均递增。`prepare` 只能异步准备，不能改变会话。`verify` 必须同步核实当前生效策略、签名租约、本人和设备、任务动作与目标，返回独立核准的命令摘要。不得使用对端自报的授权。

最终复核与模拟创建或消息受理在同一写事务内完成。提交记录持久后再更新命令日志，读证只访问原记录。未知意图不能重新执行。该事务无法保护其他数据库或 DSH 内部的异步创建与入队。真实接口须在宿主最终效果点与撤权共用互斥机制。

撤权和提交在事务内检查写入行数并回读。`host_commit_proofs` 独立保存命令、请求号、代次和会话组成的摘要，可发现单条记录损坏。能同时篡改数据库中多份证据的攻击者仍超出该检查的保护范围。只有提交事实可核实时才返回原日志中的后续进度。

## 构建与检查

从隔离副本的仓库根目录执行。使用根锁文件与 pnpm 工作区，macOS 本机工具入口见[工具链说明](../shared/local-toolchain.md)。

```powershell
pnpm install --frozen-lockfile
pnpm build:bridge
pnpm --filter @dsh-mobile/bot-runtime build
pnpm typecheck:bridge
pnpm test:bridge
pnpm test:bridge:probe
pnpm test:protocol
```

`build:bridge` 先构建共享 protocol，再生成 Bridge `lib`、类型声明及编译后的相对导入。联合探针还需 Bot Runtime 的构建产物。发行包另包含 [Web 客户端](../../packages/dsh-mobile-bridge/client/index.js)和 [Cordis 补丁](../../packages/dsh-mobile-bridge/cordis.patch.yml)。[包声明](../../packages/dsh-mobile-bridge/package.json)和[运行时版本](../../packages/dsh-mobile-bridge/src/host-version.ts)须一致。构建完成后，在指定的测试 profile 加载本次产物并核对实际路径。

`/compact` 单独使用 120 秒宿主执行时限。引用候选按需调用宿主的 `fileReferences` 和 `sessionReferenceResolver`。回合 diff 使用 `workspaceChanges` 按持久会话事件的序号查询宿主暂存的比较结果。宿主重启或释放会话后，原事件可能仍可读取，但快照不再可用。协商和权限范围见[业务协议](../shared/protocol.md)及[安全模型](../shared/security.md)。

托管链路的隔离宿主和 provider 验证见 [Bridge 探针说明](../../tools/bridge-probe/README.md#隔离宿主与托管链路)。固定所有者水位写事务遇到本机 SQLite 读取锁时，单次等待上限为 500 毫秒。两份记录仍在同一事务提交，超时或水位不符时拒绝推进。[固定所有者持久化](../../packages/dsh-mobile-bridge/src/platform-fixed-owner.ts)

### 会话首次写入中断

历史副本中可能保留 DSH `0.2.2-rc.4` 在 POSIX 首次写入中断时留下的硬链接。旧宿主先把临时文件硬链接为 `session.v4.jsonl.zstd`，再清理临时名。进程在两步之间退出时，[物理目录扫描](../../packages/dsh-mobile-bridge/src/platform-domain-catalog.ts)只将同目录、同设备和同 inode、链接数均为 2 的正式文件与 `session.v4.jsonl.zstd.<12 位小写十六进制>.tmp` 视为一份日志。两者必须是非空普通文件。两次扫描要一致，provider 仍须返回正式路径和匹配的会话 ID。Bridge 不删除或改写上述文件。

未发布的孤立临时文件、其他别名和符号链接仍会阻止目录通过核对。目录恢复仅表明清单一致。任务结果须按原命令查证，禁止仅凭日志存在判定消息已执行。

## 原生市场安装与升级

**RC1 请使用 Bridge 2.1.0。** [核对目标版本和完整签名材料](../releases.md#bridge-原生市场发行)后执行本节流程。旧版 2.0.0 面向 DSH `0.3.0-rc.4`。开发验证走[隔离安装](#安装与页面)。

市场索引按 profile 配置。目标宿主具备自定义插件索引功能时，在目标主机的插件市场添加以下地址并刷新。

```text
git+https://github.com/Nomit8088/dsh-mobie-control.git?ref=cetus-market
```

**先核对当前安装来源。** 已有 Git 安装须核实仓库和 `bridge` 子目录相同且目标版本更高。开发 `link:` 即使显示「有新版本」也不能直接覆盖，须先按下文迁移。索引可以跟踪分支，**插件包必须固定至完整提交**。

1. 确认目标主机、DSH profile、主机 ID、已有版本和版本登记时间。在维护窗口停止新任务，处理在途消息、审批和提问，核查其他可能写入同一历史根的进程。不能确定已排空或有未完成的管理操作时暂停。保留配置、数据、历史根、旧版固定来源及其恢复材料。升级会影响此 profile 的所有会话。
2. 首次安装先核实管理员分发的公钥和签名材料。每次均按[离线复核](../releases.md#bridge-原生市场发行)核对包名、版本、兼容性、固定仓库、40 位提交和 `bridge` 目录。市场提示有更新时仍须核实兼容性。若确认页未展示完整目标，先核查安装规格。索引内容变化或无法对应已验签的规格时停止。不要授予额外构建脚本或兼容豁免。
3. 首次使用选择安装，按下文配置平台、数据目录及历史域。默认关闭的原历史域提供方仍须按专属主机规则配置。已有同仓同目录的 Git 安装时，选中更高且兼容的版本，由用户在本机确认更新。按提示重启目标实例。切换持久层时必须冷启动。磁盘版本变化后，进程可能仍在运行旧代码。
4. 对照离线安装目录，在同一主机检查插件运行状态、身份、证书、历史会话和业务准入。刷新 [Gateway 升级中心](../gateway/operations.md#升级中心和离线登记)，核对操作后新登记的版本和最新运行观测，再由已授权手机连接验证。站点显示在线或版本相同都不足以确认切换完成。

**本地链接迁移。** [旧宿主的隔离实测](../shared/implementation-facts.md#p3-a-原生市场)发现，直接覆盖开发 `link:`，或停机执行 `remove` 后不查残留即 `add`，都会移除链接目标的 `node_modules`。**两条命令不可连续执行。** RC1 先在一次性副本演练。记录本地路径和现用版本，确认配置、历史根和原工作区可独立恢复，停止目标 profile 和其他共用该链接的实例。以下仅适用于已核实的普通命名 profile，先替换占位符。任何一步失败都保持停机，检查原目录依赖、配置和恢复材料。

```powershell
dsh plugin --profile '<profile>' remove @dsh-mobile/bridge
if ($LASTEXITCODE) { throw 'Stop and inspect the profile' }
```

核实 profile 的依赖和启用列表已不含旧包。用 `lstat` 检查 **profile 目录内** `node_modules/@dsh-mobile/bridge` 本身，连失效链接也要识别。旧版 Linux 演练中该位置仍有旧软链接。只有父目录均为预期实体目录、链接指向已记录的原工作区，且所有写者仍停止时，才可把**链接本身**改名移到同一文件系统的空闲备份位置，保存原路径和链接文本。不要操作链接目标，不要递归删除。存在实际目录、指向不明、失效链接或权限不明时停止。再次确认原位置没有任何目录项、原工作区和依赖完整，才可安装已复核且兼容 RC1 的固定 Git 包。

```powershell
dsh plugin --profile '<profile>' add 'git+https://github.com/Nomit8088/dsh-mobie-control.git#<40位发行提交>&path:/bridge'
if ($LASTEXITCODE) { throw 'Keep the profile stopped and check the install log' }
```

保留原 profile 和配置，重启后核对来源、身份和业务，再刷新市场检查新版本。安装仍需访问外部依赖源。在私有网络中给 `add` 指定已批准的 `--registry=<地址>`，并按实际 pnpm 错误排查。Git 安装失败时 CLI 可能总是提示检查构建脚本，此包没有 `prepare` 脚本。无对应发行版或同版包含本机私有改动时先核清差异。`file:`、桌面托管 profile 等其他情况需单独验证。[开发部署工具](../../tools/bridge-v3-deploy.mjs)检查工作区链接，不能用于市场安装。

**出错时。** 先核对管理器的恢复结果、当前依赖和进程实际版本。若更新中断、旧版缺失、平台授权或见证不一致，标记结果未知并暂停使用。保留现场供管理员核查，禁止反复重试、回灌旧授权、降低水位或重新认领。按[迁移失败处理](#rc1-接入与迁移)恢复原生后端，核实授权和存储后再启用兼容构建。旧版管理器的重装行为仅见[历史中断证据](../shared/implementation-facts.md#p3-宿主切换与恢复)。

## 安装与页面

在专用测试环境中使用已构建的本地副本。先将 `DSH_HOME` 指向独立测试目录，核对 `dsh` 的解析路径、宿主版本和目标 profile。下面的 `web` 位于该测试目录，命令会更改这个 profile 的依赖和 bundle 选择。若该名称对应在用实例，先停止操作并核对环境。

```powershell
dsh plugin --profile web add ./packages/dsh-mobile-bridge
```

重启对应 profile 后，在 DSH Web 的「插件 → @dsh-mobile/bridge」打开 Bridge 配置。手机登记、授权与撤销由 [Gateway 平台管理面](../gateway/operations.md)处理。

本机诊断默认监听 `127.0.0.1:3781`，提供 `GET /admin/health`、`GET /admin/info` 和 `GET /admin/debug` 三个 JSON 接口。**启动日志只报告管理端口，不再打印带令牌的登录链接。** 本机诊断客户端应从目标实例的 `<dataDir>/admin.token` 读取令牌，去掉末尾换行，通过 `Authorization: Bearer <令牌>` 发送。接口仍兼容 `token` 查询参数，请避免把令牌放进 URL、终端历史、截图或日志。遇到 401 先核对端口和令牌是否来自同一实例。[令牌存储](../../packages/dsh-mobile-bridge/src/admin-token.ts) · [诊断服务](../../packages/dsh-mobile-bridge/src/admin.ts)

## 配置

Web 配置页展示 `.volatile()` 字段。基础设施和平台身份用 DSH profile 配置管理，修改后重启生效。[配置定义](../../packages/dsh-mobile-bridge/src/config.ts)

| 字段 | 默认值与作用 |
| --- | --- |
| `host` / `port` | 自动选本机实际 Tailscale IP / `3780`。显式 `host` 必须是本机 Tailnet 地址，无地址时拒绝启动。 |
| `adminHost` / `adminPort` | `127.0.0.1` / `3781`，管理面只接受本机来源。 |
| `hostName` | 留空使用 `DSH Host`。 |
| `dataDir` | `$DSH_HOME/mobile-bridge`。没有环境变量时按用户 DSH 目录派生。 |
| `maxMessages` | 首屏及历史窗口默认 50 条。 |
| `outboundMaxBytes` / `snapshotMaxBytes` | 单帧 1 MiB / 首屏 192 KiB，按最终 JSON 字节计算。 |
| `defaultWorkspacePath` / `ensureDefaultWorkspace` | 新会话默认工作区的本机绝对路径。已有登记须能唯一匹配。缺失目录默认报错，开启后才创建。详见[工作区和文件授权](#工作区和文件授权)。 |
| `deviceWriteEnabled` | 默认 `false`，控制 `device_fs_write` 的注册。 |
| `dispatchConfigEnabled` | 默认 `true`，允许已授权的节点协商 `dispatch/config-v1`。 |
| `dispatchConfigMandatory` | 默认 `false`，开启后本机要求配对租约并禁止旧版派发写入。 |
| `platformOrigin` / `platformId` | 平台公网 HTTPS 域名 origin 与平台身份。两项均须配置。`/mobile/v3` 在实例具备当前平台准入后接受连接。 |
| `platformControlEnabled` | 默认 `true`，启动平台控制轮询和信任刷新。 |
| `platformSkillRoot` | 默认留空，关闭[受管技能同步](#受管技能同步)。启用时指定已存在的独立受控目录绝对路径，Bridge 不会创建该目录。 |
| `platformSkillEditEnabled` | 默认 `false`。开启后在受控根的 `workspace/` 下维护可编辑副本，把本机修改上传为候选。 |
| `platformSkillLibrary` | 默认不配置，关闭[个人技能库模式](#个人技能库模式)。开启需 `enabled: true` 和绝对路径 `userRoot`（本人的 DSH 用户技能根，可以是软链或 Junction），可选 `missingThreshold: {count, ratio}`（默认 3 和 0.2）。还要求配置 `platformSkillRoot` 作为私有状态根，两者真实路径不能互相包含。开启后 `platformSkillEditEnabled` 不生效。 |
| `platformPushEnabled` | 默认 `false`。启用后依赖当前平台控制、可信时间、已生效的宿主策略及同 origin Gateway 的 `push/v1`。 |
| `platformProviderEnabled` / `platformHistoryRoot` | provider 默认关闭，启用时必须指定既有会话历史目录的绝对路径。 |
| `botDshTailnetHost` | 可选，留空时 Bot 调度端点使用监听的 Tailnet IP。填写本机 MagicDNS 名称（必须以 `.ts.net` 结尾）后，以该名称向 Gateway 登记 `wss://<name>:<port>/mobile/bot-v1`，Bot 节点使用 `relay` 模式时必须填写。端口和 TLS 证书与 `/mobile/v3` 相同，手机业务端点不受影响。[Bot 调度协议](../shared/protocol.md#bot-dsh-调度协议) |
| `devPreviewEnabled` / `devPreviewAllowedPorts` / `devPreviewBlockedPorts` | 宿主机本地开发预览开关（默认 `true`，仅独占模式生效）、可选允许端口/区间（默认常见前端开发端口段）及额外黑名单；配置无法绕过特权/宿主/管理/基础设施硬禁止列表。 |

数据目录保存本机授权数据、主机身份、TLS 材料和管理凭据。原实例保留该目录以维持身份。开发探针使用独立 `DSH_HOME`、`dataDir` 与历史根，禁止复用正式主机身份、授权和平台登记。

### 首屏记录复用

切回会话或解锁后，若 App 仍保留同一授权范围内的首屏记录，可按[订阅协议](../shared/protocol.md#572-首屏记录复用)提供记录摘要。[会话适配器](../../packages/dsh-mobile-bridge/src/sessions.ts)仍向宿主请求新 `follow`，先执行原有字节预算和权限检查，再省去内容一致的记录前缀。实时投影、助手流基线和后续帧均来自新订阅。Bridge 无需保存手机上次的快照。旧端、窗口左端移动或内容改变时仍发送完整首屏。

从仓库根目录运行 `node --test --test-isolation=none packages/mobile-protocol/test/session-resume.test.mjs packages/dsh-mobile-bridge/test/session-resume.test.mjs`，核对合成响应字节数、追加记录、同游标改写、裁剪和打开期间撤权。真机锁屏恢复另验网络时延及流式显示。

## 平台控制消费端

电脑通过官方 Tailscale 客户端入网。`platformOrigin` 和 `platformId` 分别与 Gateway 和 App 所用的公网 HTTPS origin 和身份一致。Bridge 从该 origin 获取签名密钥并轮询策略。模式 `applied` 只在本地持久化中心签名的完整提案后 ACK。`/mobile/v3` 升级前检查实例授权，连接中每次业务请求及发布也要核对 binding、证书、租约、登录期限和当前策略。[共享协议](../shared/protocol.md) · [安全模型](../shared/security.md)

### 受管技能同步

仅在本人信任的独占 DSH 实例上启用。`platformSkillRoot` 应是该实例单独使用的空目录，放在所有 DSH 和其他 Agent 自动扫描目录之外。保留原有 Skill 入口，禁止指向个人 Skill 根、工作区或历史目录。停用时清空配置并重启对应 profile。Bridge 注销动态提供者，保留受控目录中的恢复数据。

[同步队列](../../packages/dsh-mobile-bridge/src/platform-skills.ts)与平台控制轮询独立。启用平台控制、固定所有者和有效成员策略后，Bridge 以登记主机钥在同一平台 origin 申请 `host-control` 挑战，挑战与业务响应均须回显 `resources/v1`。计划、逐块下载和回报复核授权，签名与回执约定见[共享协议](../shared/protocol.md#审核与签名分发)。当前只接受本机可满足的 DSH 依赖。无法确认额外连接器或逻辑资源时不激活。旧 Bot 调度消息可以作为用户消息进入宿主，因此策略存在 `botHostGrants` 时关闭该通道，保留原有 Bot 调度功能。

Bridge 通过 `agents.list()` 检查本进程所有活跃 Agent，要求均为 `idle` 且 `inbox.nextStep`、`nextTurn` 为空。缺少接口、状态未知或有待处理输入时延后。Bridge 通过 `skills.registerProvider` 注册低优先级提供者，变更后让缓存失效，用 `snapshot()` 和 `get()` 核对默认作用域下实际选中的来源、内容及调用限制。旧版 DSH `0.2.2-rc.4` 的 E01 演练曾观察到同名本机项遮蔽受管条目，安装一直延后。RC1 仍须核对实际来源。接管某个技能前，须由本人先移走 DSH 中的对应入口。工作区和预设仍可有自己的覆盖项。读取时复核授权，目录刷新不能撤回已经进入上下文的内容。忙闲检查只反映当前进程的观察结果，不保证其他进程或后台脚本已经退出。

下载、验签、暂存、切换和回报由[共享消费端](../shared/protocol.md#端侧安装)完成。受控根下有消费端的 `state.json`、`staging/` 和 `releases/<deliveryId>/`，开启编辑区时另有 `workspace-state.json`、`outbox/` 和 `workspace/<slug>/`。除 `workspace/<slug>/` 供本人编辑外，其余只由 Bridge 写入。重启后先从磁盘重算实装树，再向 Gateway 复查许可，通过后才重新注册。已回报成功的版本只补报，不重新下载。受控根换成空目录或 `state.json` 丢失时，消费端从游标 0 拉取，Gateway 重新下发当前已实装的版本，补装一次并再次回报。已卸载或下架的项不会重装。P1-G 之前写入的状态在首次加载时游标归零重核一次。Gateway 对计划返回 403 时，已发许可立即作废。目录或摘要异常的版本停用并保留现场。忙碌、未知忙闲、同名占用、依赖未就绪和重新发现未确认均保留当前版本并回报延后。重新发现抛错时恢复上一版并回报 `unknown`，需人工核对，Bridge 不自动重试。

回退按安装流程切换。移除分发到达后立即注销提供者，写入墓碑并回报 `removed`。被取代或移除的版本目录在本进程所有 Agent 空闲时删除，撤权和结果未知的版本保留。

开启 `platformSkillEditEnabled` 后，Bridge 只监听和扫描 `workspace/`，从已验证的实装版本复制副本。修改须同时更新 `manifest.yaml` 的 `version`，否则显示 `version-unchanged`。连续保存在静默期后合并扫描，同一内容两次扫描一致才上传，启动和每轮同步按摘要补漏。上传以当前实装版本为基线，走主机身份的 `begin`、`upload` 和 `candidate`，候选默认待审。新版本到达时干净副本跟随更新，有本地修改的副本保留并标为冲突，由维护者在管理台三方核对。要放弃本地修改，删除该副本目录，受控根完好时会从当前实装版本重建。受控根缺失时暂停，不创建目录、不上传。换成其他目录时，按上一段补装当前版本并生成干净副本，同样不上传。两种情况都不会让 Gateway 卸载或下架。状态见 `/admin/debug` 的 `managedSkillEdits`，只含 slug、ID、状态与原因类别。[编辑区实现](../../packages/dsh-mobile-bridge/src/platform-skill-sync.ts)

### 个人技能库模式

只有本人使用时，把 DSH 用户技能根直接作为受管目录，所有电脑经 Gateway 保持一致。需要 Gateway 同时开启库模式，线上约定见[共享协议](../shared/protocol.md#个人技能库模式)，实现见[库模式](../../packages/dsh-mobile-bridge/src/platform-skill-library.ts)。开启后 Bridge 不注册受管提供者，DSH 直接读用户根，技能可用性不依赖 Gateway 许可。

1. **只读扫描。** 配置生效后 Bridge 只扫描，不写也不上传。启动时解析真实根，记下真实路径和目录标识。用户根下每个含 `SKILL.md` 的一级目录是一个技能，目录名即 slug，`SKILL.md` frontmatter 的 `name` 须与目录名相同。点开头的目录、`.system` 和根下散落文件不纳管。每个技能分类为 `ok`、`link`、`sensitive`（含凭据样式文本或受限文件名）、`path`（文件不在顶层 `README.md` 或 `references/`、`templates/`、`scripts/`、`agents/`、`assets/` 下）、`too-large`、`manifest`（名称或描述不合格，或目录里已有 `manifest.yaml`）或 `unreadable`。不合格的技能留在本机，不纳管也不改动。内容里有本机路径不影响纳管，状态中带 `notice: "local-path"` 提示。凭据键后面是变量、调用、环境变量引用或占位符时不算凭据，规则见[共享协议](../shared/protocol.md#个人技能库模式)。`.gitignore`、`*.pyc`、`*.pyo`、`__pycache__/`、`.pytest_cache/` 和编辑器临时文件只属于本机，不上传，落地新版本时原样保留。
2. **接管与子集排除。** 只能经同步工具的 `takeover` 预览加审批确认（支持可选 `include` / `exclude` slug 子集，未勾选的合规项写入 `state.excluded` 留在本机不自动上传，也可事后用 `exclude` / `include` 调整，不删除本机或远端文件）。确认后先把真实根整树复制到 `<platformSkillRoot>/library/backups/<UTC 时间>Z/`，逐文件复核 sha256 并记下软链指向，复核通过且子集树摘要未漂移才导入。Gateway 没有同名技能时作为新个人技能上传，Gateway 自动发布到本人所有电脑。已有同名技能时先等 Gateway 下发，内容相同认作已安装，不同则标冲突，本地保留并以无基线候选上传。外部或项目内技能可经 `preview`（`operation: "import"`，`sourcePath` 为绝对目录）校验合规并预览，确认后先备份已有同名目录（接管前写入 `<platformSkillRoot>/import-backups/` 以免触发 `state-missing`）再原子复制入用户根；已纳管且基线不同时标记为冲突。
3. **落地。** 共享消费端仍在 `platformSkillRoot` 下载、验签和解包。激活时去掉 `manifest.yaml`，在用户根同卷的 `.cetus-staging/` 暂存后原子替换 `<用户根>/<slug>/`。本地有未同步修改时不替换，标为冲突。验签通过的移除才删除目录，本地有修改的先复制到备份目录。
4. **监听与上传。** 递归监听真实根，静默期后两次扫描一致才处理。已纳管技能有改动时，以上次已装版本为基线上传；新出现且合格的目录作为新技能导入。清单由 Bridge 生成，版本为 `p.<UTC 时间>.<树摘要前 8 位>`，不用手改版本号。Bridge 自己落地的写入不会触发上传。
5. **删除与暂停。** 单个已纳管目录在相隔静默期的两次扫描中都不见，标为 `delete-pending`，不重建也不通知 Gateway，由本人在同步工具确认下架或恢复本机目录。一次新缺失达到 `count` 个，或至少 2 个且超过已纳管数的 `ratio` 时全部暂停（`mass-missing`）。根不可达、真实路径或标识变化、私有状态丢失或两根重叠时也暂停，原因分别为 `root-unavailable`、`root-changed`、`state-missing`、`root-overlap` 等。暂停期间不上传、不删除、不落地，也不创建替代目录。
6. **离线。** Gateway 不可达（网络、超时、5xx、429）只推迟同步。计划返回 403 时停止同步，已装文件不动。库模式下主机技能通道不因策略中的 `botHostGrants` 关闭。`library/*` 只在 Gateway 回显 `x-cetus-skill-library` 时使用，否则同步工具显示 Gateway 不支持，现有上传与拉取照常。
7. **同步工具与状态面板。** 仅库模式注册 DSH 工具 `cetus_skill_sync`（外部 Agent 会话无此工具），动作为 `status`、`scan`、`diff`、`sync`、`retry`、`exclude`、`include`、`upload-conflict`、`takeover`、`preview`、`confirm`、`restore-local`。`sync` 返回 `outcome` 与逐 slug `items`（含稳定期剩余 `quietRemainingMs`；未接管前报 `pending-takeover`）。`retry` 清除指定或全部 `refused` 的同树摘要锁并立即重试。`diff` 在有 `base` 时返回 `mode: "three-way"`，无 `base` 的 `adopt-pending` / 同名冲突直接返回 `mode: "pairwise"` 两两对比（本地不可读时标 `localUnreadable: true`）。`resolve(merged)` / `resolve(gateway)` / `import` / 子集 `takeover` 均在 `preview` 绑定本地指纹或树摘要（`resolve(gateway)` 同时绑定远端 `rec.conflict` 坐标）并在 `confirm` 复核（变动则返回 `preview-stale`）；`replace`/`retire` 在备份失败时自动回滚原目录（支持普通文件与软链记录），导入覆盖已有不同版本时以 `holdTree` 锁定 `imported-different-version` 避免被自动发布。`resolve(gateway)` 在制品或 `rec.base` 已就绪时先完成本地备份替换再拒绝远端冲突候选，并回显 `landed` 与 `candidate`；`resolve(local)` 缺候选时返回 `canUpload: true` 引导先执行 `upload-conflict`（固定省略 `baseReleaseId`，仅登记为冲突候选而不自动发布）。`confirm` 经 `tools/pre-execute` 发起 DSH 审批卡片并展示预览摘要，还要核对本次调用确实经过本插件的审批钩子。会话审批策略为 `never` 或没有应答方时不执行。工具结果不含令牌、密钥或 Gateway 确认号。配套技能见 [cetus-skill-sync](../../packages/dsh-mobile-bridge/skills/cetus-skill-sync/SKILL.md)，声明 `disable-model-invocation: true`，只能由本人用 `/cetus-skill-sync` 启动。

状态见 `/admin/debug` 的 `managedSkillLibrary`（即使未启用、配置非法、缺少 `platformPlane` 或 `platformControlEnabled: false` 也输出脱敏结构化字段，含 `configState`、`configIssue`、`toolRegistered`、`toolIssue`、`approvalHookRegistered`、`nextAction`、`skillsCount`、`excluded`、`lastSync`）、DSH Web 插件页只读「个人技能库健康状态」卡片（经 `POST /api/cetus/skill-library` 拉取脱敏快照），以及定期上报到 Gateway 的 `library/health` 心跳（旧 Gateway 不支持或离线时静默忽略）。停用时删除 `platformSkillLibrary` 并重载 profile，用户根中的文件和私有备份都保留。

可通过以下命令在隔离上下文中核对安装版 DSH 的目录行为。测试只加载宿主模块与合成数据，不加载用户 profile 和文件系统 Skill 提供者。

```sh
DSH_SKILL_RUNTIME_ROOT="$DSH_INSTALL_DIR" node --test packages/dsh-mobile-bridge/test/platform-skills.test.mjs
```

E01 安装版演练使用同一安装目录，并需要本人事先确认一个新的空目录。脚本在该目录中运行受控根、编辑区和文件监听，证据写入其中的 `evidence/e01.json`。脚本不读取 profile、个人 Skill 根和其他 Agent 目录。[演练脚本](../../tools/bridge-probe/e01-installed-drill.mjs)

```sh
DSH_SKILL_RUNTIME_ROOT="$DSH_INSTALL_DIR" CETUS_E01_ROOT=<新的空目录> node --test tools/bridge-probe/e01-installed-drill.mjs
```

### NAS 共享只读挂载

使用操作系统把 NAS 共享目录只读挂载到本地。在 Bridge 配置 `platformNasRoots`，以管理台生成的 NAS 资源 ID 为键，以本机绝对挂载目录为值。同一个 NAS 共享目录在多台实例使用同一资源 ID。路径和 NAS 凭据保存在宿主侧，Gateway 只接收资源 ID 和可读证据。重启对应 Bridge 后，在管理台核对实例的上报状态。[Gateway 运维](../gateway/operations.md#nas-共享目录)

Bridge 需要能验证目录描述符和根目录身份的文件系统。目前 Linux 使用 `/proc/self/fd`，macOS 使用经文件 ID 核验的路径。无法证明目录范围时拒绝访问，Windows 暂不提供 NAS 读取。根目录身份在进程内绑定，移走或替换挂载后需恢复原挂载或重启 Bridge 后重新核对。文件操作复核当前租约、目录授权和根路径，支持目录列表与只读分片。实际网络挂载须依目标环境验收。[Bridge 实现](../../packages/dsh-mobile-bridge/src/platform-nas.ts)

### 实时提醒与独立推送

桥接审批和提问沿用宿主 owner 事件及 pending 注册表。Bridge 核对当前业务连接授权及会话可见性后，以 `notification/pending` 提醒能确认是实时产生的事项。宿主 owner 连接开始时可能重投未结算请求，恢复项只进入常规 pending 投影。回合结束沿用 `notification/subscribe`，订阅恢复保持静默。见[业务通知](../shared/protocol.md#515-主会话回合结束通知)。

启用 `platformPushEnabled` 后，Bridge 只联系同一个 `platformOrigin`。Gateway 报告支持推送且当前宿主证据有效时，Bridge 用登记主机钥进行收件人查询和事件上报。Bridge 按登记排除当时业务连接已就绪的手机，并在发送及后续刷新之前复核当前连接、宿主模式和会话 ACL。短期证据每 20 秒刷新，有效期最多 30 秒。待处理项结算、取消或失效时撤销仍有效的投递。临时提交失败按有界退避重试，事件队列驻留内存并随进程退出清空。生产环境端到端送达随所用 Gateway、推送 provider 和 Android 设备验收。

### 原历史域 provider

每个历史根只允许一个写入者。目标 profile 需启用[同包补丁](../../packages/dsh-mobile-bridge/cordis.patch.yml)中默认关闭的 `mobile-platform-provider` 行，并在 `mobile-bridge` 行启用 `platformProviderEnabled`。`runtimeRoot` 指向启动器实际加载的 DSH 包根，`root` 和 `platformHistoryRoot` 指向同一既有会话历史根。三者都用绝对路径。

| 模式 | `session-persistence-jsonl` 行 | 生效条件 |
| --- | --- | --- |
| 共存 | 保留原生行 | 复用已挂载的原生 `sessionPersistence`。核对原生实例、服务归属和物理根后才提供托管身份。若核验失败，保留现有存储，拒绝托管接入。 |
| 接管 | 停用原生行 | 确认没有现有实现后，由提供方在原历史根挂载同一安装中的原生 JSONL。后端缺失或安装不匹配时报错，禁止另开空目录或切换到 SQLite。 |

两种模式均复用原生删除能力，检查 `capabilities().delete` 和 `reserveDeletion`。共存时若原生服务意外卸载，提供方会撤销旧身份、等待写入结束，再确认没有其他实现并重新核验安装后尝试接管。出现接管日志时须重新核实正在工作的后端与托管准入，不能据此安排热切换。

在 `mobile-platform-provider` 行看到 `provider: absolute history root required` 时，检查该行的 `root` 是否为空或使用了相对路径。修正后重启对应 profile。如果 Bridge 同时报告 `platform provider identity unavailable`，检查 `platformHistoryRoot` 是否已配置、是否指向同一目录，以及 provider 行是否已成功加载。Bridge 启动和托管业务准入分别核对。

[插件入口](../../packages/dsh-mobile-bridge/src/index.ts)从 `profileContext.installAnchor` 读取实际包名和版本。直接用 Cordis 补丁加载也须通过检查，配置中的版本值不能替代启动器证据。[提供方](../../packages/dsh-mobile-bridge/src/platform-provider.ts)另核对该锚点与 `runtimeRoot/package.json` 的真实路径、Cordis 实例、JSONL 包与入口、加载前后摘要、实现所属 fiber 和加载代次。遇到 `provider: install anchor mismatch` 时先核对运行进程的 CLI、profile 与包根。重载后须重新绑定并证明身份。

目录物理身份使用 inode 与创建时间。旧记录若含可能随 macOS 重启变化的挂载标识 `st_dev`，Bridge 在挂载号区间内核对同一 inode 与创建时间后沿用原固定域 ID。无法核实时拒绝接入。固定所有者独享还需中心整域认领和新鲜 checkpoint。监听绑定后 Bridge 以标准 base64 SPKI pin 上报 `/mobile/v3` endpoint，准入由当前域授权决定。[平台接线](../../packages/dsh-mobile-bridge/src/platform-plane.ts)

#### 切换到 v3 与部署前置检查

切换持久层所有权或更改 `runtimeRoot`、`root` 时，先停止目标 profile，再写配置并**冷启动**。不要用插件开关或 HMR。Cordis 可并发应用同一次补丁中的增删，可能让 `sessionPersistence` 暂时消失，导致 `workspace`、`session-controller`、`mobile-bridge` 一起卡在 `pending`。

在目标主机使用已构建的源码副本，`$profileDir` 为待检查的 profile 绝对路径。先运行[预检](../../tools/bridge-probe/README.md#rc1-安装与环境预检)。

```sh
node tools/bridge-platform-preflight.mjs --profile "$profileDir"
```

预检会访问 `platformOrigin` 的 `/api/v1/trust/keys`。核对公网 HTTPS DNS origin、`issuer` 与 `platformId`、宿主包和已编译 Bridge 要求、历史目录及认领证据。退出码非零时暂停，退出码为零时仍要核查警告。若 `.cetus-fixed-owner.v1` 与 `.cetus-domain-*.sqlite` 不成对、所属平台不符或根身份异常，保留现场并查清来源，禁止借改名、降低水位或重新认领绕过检查。

预检与运行时共用[目录扫描规则](../../packages/dsh-mobile-bridge/src/platform-domain-catalog.ts)。POSIX 发布中断留下的临时文件须与最终日志满足严格的名称、文件身份、链接数及时间条件。Windows 不适用此例外。启动时仍会复扫并比对提供方目录，预检成功不能替代这一步。

启动后检查目标实例 `/admin/debug` 中的 `providerIdentity`、`domain`、`catalogRevision`、`claim`、`policy` 和 `checkpoint`，再验证业务连接。仅当目标实例使用 `HOME` 下的 `.dsh/mobile-bridge/admin.token` 和 `127.0.0.1:3781` 时，才可在上述命令中加 `--admin`。该参数访问固定端口，指定 `--profile` 不会改变它。

**开发部署脚本仅适用于单实例接管布局。** [脚本](../../tools/bridge-v3-deploy.mjs)要求 `link:` 或 `file:` 依赖确实指向当前工作区，bundle 已选中、平台配置已填写、原生 JSONL 行已停用。它会拒绝共存布局和市场安装。以下命令仅校验并打印重启计划。

```sh
pnpm deploy:v3
```

`pnpm deploy:v3:apply` 会重建工作区产物、按命令行模式停止所有匹配的 `dsh … web` 进程，再启动 `web` 并轮询默认管理端口。`DSH_PROFILE_DIR` 只影响前置检查，不能限定停止范围。同机有其他实例、在用开发链接或自定义端口时不要执行。多实例环境应分别核实进程、端口和历史根，只管理获准的目标实例。

旧版 DSH `0.2.2` 在 POSIX 会话目录中留下的普通 `session.lock` 租约文件不计入日志计数与指纹。只有 `session.lock` 而无日志时仍按 `no-artifact` 拦截。见[目录扫描](../../packages/dsh-mobile-bridge/src/platform-domain-catalog.ts)。

### 共享会话

共享实现按账号和当前会话 ACL 投影业务。创建及分叉经同根证据确认后发布新会话，分叉初始仅调用者可见。撤销会围栏对应会话的发布、待处理项、通知和文件。模型设置与已登记命令的写入要求当前会话所有者，Bridge 在派发与读回时校验原授权。未确认的写入使用原 `operationId` 对账。首次 owner 分配需要新鲜的 `unassigned` 报告、当前策略和 ACL 修订 CAS。

共享模式准入目前由 `coordinatedTest` 隔离夹具提供同根完整清单、同步全写者围栏和恢复水位证据。生产 provider 的当前授权路径为固定 owner 独享。共享、换主和迁移的生产边界见[现状表](../shared/feature-matrix.md)。

### 主机资源互斥

宿主按命令记录首次观察到的消息、位置、会话、回合和终态。`cordis_task_observations` 只约束之后的核对，每次仍需读取原始事件。缺失入队、取出、用户消息、结束事件或同一回合重复取出首消息时，不确认完成。附件摘要和长度匹配只能用于诊断。

提交前核对已有请求，`accepted` 可能来自去重。`cordis_task_prefixes` 持久记录会话已观察事件的数量和摘要，保留数组顺序，忽略 JSON 对象键顺序。无法证明首次观察前的历史完整性。缺少按命令与回合原子停止的公开接口时，不调用会话取消。

隔离测试中 `trackProcess` 在启动前登记占用。停止意图不发信号。每次观察以新挑战值核对代次、进程对象、启动标识和全部后代。释放事务内仍要重新核对资源。观察超时、未登记崩溃、尚有后代或未封闭的进程边界均保锁。当前无生产监督器。

跟踪行的 `checkStart` 不授权启动。原生监督器须先隔离并挂起，`claimStart` 在第一条指令前唯一认领，`registerProcess` 再核对同一对象。资源探针和进程观察合计达到 500 ms 时不采信阳性结果。明确失守会持久冻结，重启后不能用相反快照覆盖。

隔离测试中的绑定拒绝使用逐连接认证的独立签名域。只有具备决定能力的写入装配才协商升级。开始创建之后不得补签拒绝。详见[受管任务协议](../shared/protocol.md#受管任务协议)。

[TaskResourceClaims](../../packages/dsh-mobile-bridge/src/task-resource-claims.ts) 是每台主机所有进程共用的持久 SQLite 占用库。申请方提供全部工作目录及共享资源（数据库文件、逻辑库、服务、依赖、端口），可信宿主同步探针须证明清单完整、工作树干净、直接 DSH 会话、其他写入者和残留均未占用，事务一次取得整组独占资源。心跳超时不释放，不清理工作树或停止进程。逻辑数据库、服务和依赖的别名归一及持续隔离依赖宿主探针。

[CordisTaskHost](../../packages/dsh-mobile-bridge/src/task-cordis-host.ts) 的 `resourceClaims: { ledger, resourcesFor(command, target) }` 仅由宿主注入，生产默认未配置。`submit` 以 `requestId` 为 `ownerRunId`，在同一事务向 `cordis_task_claim_intents` 写入 `pending` 意图、向 `cordis_task_claims` 写入 `acquiring`，再在宿主写事务中复核意图、申请整组资源并记录结果。`acquire` 可接收宿主生成的随机 `intentId` 关联崩溃前的申请，账本另加随机后缀生成唯一句柄。取得占用后才写执行操作、启动执行租约和调用 `prompt`。写操作前与投递前须重查授权和控制租约。同仓不同工作树仍须核对共享测试库和端口。重启后按原运行标识和句柄对账，不接管他人占用。

[资源适配器](../../packages/dsh-mobile-bridge/src/task-resource-adapter.ts)重读主机映射。发现和建会话前按目录文件身份、祖先链和共享资源检查冲突，同目录别名不能绕过现存占用。目录移动、映射不全或无法核实均阻断。只读预检不加写锁，检查后仍可能发生竞争或留下空会话，最终以提交时整组事务申请为准。macOS 的 Git 与打开文件观察只能提供部分证据，未发现写入者不足以证明独占。生产缺少操作系统级隔离和后代进程终止证明。

撤权和租约失效阻断后续投递。即使历史根缺少 `resourceClaims`，自动停止也只移除已确认仍在排队的原 Bot 输入。日志可能滞后于本人接续，因此禁止按会话取消。本人主动操作仍走原控制面。无法证明原回合结束时保留 `stop-undelivered`，重开后核对原命令和本地停止诊断。当前进程看不到 agent 时仍需核对原运行、后代和工作区残留。

旧版本仍可能按会话取消。升级前须核清历史活动根、未结命令和本人当前回合。即使只启用发现也可能触发旧库恢复，情况不明时不要切换运行入口。见[停止边界对照测试](../../packages/dsh-mobile-bridge/test/t4-managed-stop-boundary.test.mjs)。

未获占用且能持久证明未投递时，宿主保存与原命令绑定的[拒绝回执](../shared/protocol.md#主机资源拒绝回执p5)，重查同一命令返回原结论。首次决策从 `pending` 转为 `busy`（占用库返回 `waiting`）、`unverified`（返回 `paused`）或 `started`（与操作记录同事务），拒绝回执使用意图的 `seq`。操作落盘后若调用方同步确认尚未调用 `prompt` 就触发最后一道保护，可同时关闭操作、标记 `unverified` 供释放核验。仍有操作行时不生成拒绝回执。崩溃恢复时须核对原意图、请求、会话、账本和操作记录，确认仍在投递前才能结算为 `unverified`。仅凭操作记录缺失、调用抛错、旧 `refused` 标记或迟迟没有回包，不能断定从未启动。

释放须先核对该命令的终态、停止完成或从未启动的证据，再由探针确认原运行及其子进程和待执行工作已停或从未启动。[占用库](../../packages/dsh-mobile-bridge/src/task-resource-claims.ts)的 `release(handle, proof?)` 要求原句柄精确匹配。`terminal` 要求探针报告 `ownerRun: stopped`，`neverStarted` 还可接受 `notStarted`。提供证明时释放允许 `dirty`，不删除修改。无证明参数仍要求 `stopped` 和 `clean`，新申请始终要求 `clean`。原运行不明、残留未排除、句柄不符或存储损坏时保留占用。启用占用保护时不按会话取消活动阶段。旧回合的停止回执不能释放新回合的资源。回归见[占用库测试](../../packages/dsh-mobile-bridge/test/task-resource-claims.test.mjs)与[受管入口测试](../../packages/dsh-mobile-bridge/test/p456-resource-claims-host.test.mjs)，均使用合成宿主和临时目录。

## 迁移与旧状态存储

已移除 `/mobile/v2` 配对与直连绑定管理页，所有设备均需经 Gateway 平台登记后使用 `/mobile/v3`。升级时可保留现有 `dataDir` 以延续主机身份与 TLS 材料；当前 [store.ts](../../packages/dsh-mobile-bridge/src/store.ts) 读取旧 schema 1/2 时返回 `account/schema-upgrade-required` 而不覆盖原文件。详情见[兼容规则](../shared/compatibility.md)。

## Tailscale 接入与诊断

1. 电脑入网后用 `tailscale ip -4` 核实本机地址，访问策略和主机防火墙放行业务监听端口，管理面仅监听 loopback（提供 JSON 格式 `/admin/health`、`/admin/info`、`/admin/debug`）。自动选择监听地址时可省略 `host`。
2. 打开托管 App，完成[平台登录和手机入网](../app/usage.md)。两端以 binding 中的 endpoint 和 pin 建立 `/mobile/v3` Tailnet 业务连接。电脑重登入网且地址变化时保留 `dataDir` 和原主机钥，重启对应 profile 重新上报地址，App 下次获取 binding 时使用最新地址。若固定了 `host`，同步更新监听配置。

连接失败先检查 Tailnet、策略、监听 IP/端口、绑定、SPKI pin 以及审核状态、provider、认领与 checkpoint。`tailscale ping` 只反映当前探测节点的路径。业务采用端到端 Tailnet 直连。

## 宿主业务适配与排障

- [插件入口](../../packages/dsh-mobile-bridge/src/index.ts)以命名导出 `Config` / `apply`，`apply` 返回异步 disposer。改源码后检查加载路径、重建 `lib` 并重启 profile。插件配置页不可用时，检查对应 profile 的 bundle 加载、宿主 Web 服务和引擎约束。JSON 诊断不可用时，检查 `adminHost`、`adminPort`、端口占用和诊断 token。
- 宿主启动或升级后，先核对实际加载的凭据插件、模型目录、预设和自定义工具注册。`reportReasoningEffort`、`compactionRetries` 等旧配置须按 RC1 有效配置复核。不要把启动链接、凭据、会话正文或设备标识复制到诊断报告。涉及可选功能时分别核对握手协商、调用时服务和返回前的授权。[共享协议](../shared/protocol.md)
- [会话配置](../../packages/dsh-mobile-bridge/src/control-settings.ts)中，单独改 permission 可在运行中经宿主 `/permission` 命令修改并读回。模型、Agent 设定和包含它们的混合补丁要求空闲，仍需通过平台授权、会话归属、能力和选项校验。
- [会话目标](../../packages/dsh-mobile-bridge/src/goals.ts)通过可选 `ctx.get("goals")` 服务适配，按实际方法分别公布读取和更新能力。宿主可能 attach 已有持久化会话。写入须匹配目标 ID 和修订，冲突后由调用者重读，清除目标不取消回合。
- [手机控制通道](../../packages/dsh-mobile-bridge/src/device-control.ts)按实际连接能力接线，任务暂停与续接绑定原 owner 及递增代次。当前托管 App 仅提供[本机助手控制](../app/device-control.md)，电脑执行能力需要支持相应通道的客户端。

### 历史与搜索

[会话适配器](../../packages/dsh-mobile-bridge/src/sessions.ts)、子代理、历史图片和任务证据通过 `sessionController.events` 读取历史。宿主截点 `cursor` 是最后一条持久事件的序号，空会话为 `-1`，此时记录为空且 `hasMore` 为 `false`。App 刷新最新历史时，首次请求中的 `Number.MAX_SAFE_INTEGER` 表示最新，Bridge 向宿主省略 `throughSeq`。向前翻页保持原截点，检查 `beforeSeq`、序号连续性和翻页进度。手机帧按最终 JSON 字节预算保留连续后缀，受管任务查证另取完整连续前缀。`maxMessages` 须为正安全整数。手机的数字 `turnWindow` 不能表达 RC1 的两个下限，传入时返回 `protocol/args-invalid`。

列表、搜索和工作区计数共用可见性规则，排除 `blank: true` 和子代理。标题恢复只检查目标页。[搜索适配器](../../packages/dsh-mobile-bridge/src/session-search.ts)只返回可见会话摘要，不传原生正文、思考或工具片段。

| 场景 | 宿主调用与排障 |
| --- | --- |
| 完整访问权 | 通过 `sessionController.searchStream` 读取匹配批次，归档条件 `hide`、`show`、`only` 分别映射为 `exclude`、`include`、`only`。Bot 的 `session/list/page` 继续做列表筛选。 |
| 受限访问权 | 先求授权范围与可见、归档条件的交集。空集直接返回空页，否则把 `includeSessionIds` 交给 `sessionSearch.stream`。缺少受限搜索服务时关闭相应能力，禁止先搜索全库再过滤。 |
| 续查 | 使用绑定连接、主体、授权修订、查询、归档条件和可见 ID 集的短期游标。授权或可见集合变化、游标过期时，按当前权限从首页重新查询。游标失效沿用 `protocol/args-invalid` 和 `details.restart: true`。 |
| 异常 | 正常流须有唯一且完整的 `done`。服务失效、超时和不完整结果分别报告 `capability/unavailable`、`internal/upstream-timeout` 和 `internal/upstream-error`。排障时把这些情况与正常零命中分开。 |

### 工作区和文件授权

- [工作区](../../packages/dsh-mobile-bridge/src/workspaces.ts)按 `workspaceId` 和 `workspaceRegistry.resolveBySession` 确定归属。同一路径可对应多个工作区，改名也不会改变成员身份。默认环境主目录仅用于展示和新会话起点。`defaultWorkspacePath` 匹配多个登记时返回 `workspace/default-unavailable`，请显式选定工作区。新建时 `cwd` 与 `workspaceId` 互斥，只给 `cwd` 时保持未分组。创建后若无法证实实际归属，先核对原操作，禁止重复创建。
- [环境检查](../../packages/dsh-mobile-bridge/src/workspace-environment.ts)核对会话当前环境、执行主机、沙箱可写范围和目录物理身份。仅凭列表中的 `cwd` 无法取得访问权。发送消息、工作区审查、个人派发、改选模型及任务资源操作都须核实相应范围。多目录、远端、额外可写根、路径被替换或环境切换后无法复核时，拒绝受影响的操作。已有授权的基础历史可独立读取。
- [交付物](../../packages/dsh-mobile-bridge/src/files.ts)以 `sessionId + seq + index` 找回 `deliverables/presented`，再核对文件身份、路径、链接、大小及版本。读取和交付前重验授权。[历史图片](../../packages/dsh-mobile-bridge/src/session-attachment.ts)仅接受指定会话用户消息中的持久引用。撤权或断连时中止在途读取并清理相关预览。
- [Office 预览](../../packages/dsh-mobile-bridge/src/file-preview.ts)使用 `officeKit.convert` 和有效服务代次。服务缺失时关闭相应预览，源文件改版后重新获取当前版本。单轮差异复用 `workspaceChanges`，累计 Git 差异继续走独立只读实现。
- `workspace/session-stop` 按 `sessionIds` 停止在途工作并释放句柄。只有 `workspace/session-deleted` 确认的成员才清理订阅、续查、标题、待办和活动授权索引。保留审计和防重放证据。归档或删除失败不抹历史，`workspace/remove` 仅注销工作区。

### 待办与队列

[待办监听](../../packages/dsh-mobile-bridge/src/pending-freshness.ts)用 `{ prepend: true }` 在宿主处理前观察新请求。所有者事件流留在宿主内。手机只能答复当前获授权的待办，继续态提问通过对应活跃 Agent 的 `userQuestions.answer` 处理。以有序投影或可复查的原始事件确认结果。仅收到 HTTP 回应、看到暂停状态或恢复缓存时，结果仍待核实。断线后先按原操作查证，避免重复答复。[待办处理](../../packages/dsh-mobile-bridge/src/pending.ts)

`sessionController.prompt` 按请求身份合并在途发送，并检查同号内容冲突。`accepted` 仅说明已进入收件箱。停止后仍可能有排队输入，冷会话的 `queue: null` 表示状态未知。恢复订阅不会补发消息或自动调用 `resumeQueue`。Bot 回读需同时核对原请求、实际模型、回合和持久化证据，不能凭一次空闲或回合结束释放资源。

[子代理与作业](../../packages/dsh-mobile-bridge/src/activity.ts)逐次核实完整归属链。子代理历史排除继承段，投递前核对可接续状态。`attached` 前台作业不出现在手机列表，也不能通过作业 ID 读取输出或终止。分离后仍须核对精确所属会话。手机列表为空不能证明宿主空闲。

### 保留的 Bridge 实现

RC1 的标题快照、技能目录、图片流、状态观察和 `workspaceFiles` 已做等价性评估。本次保留 Bridge 的标题恢复与首条用户文本兜底、技能草稿作用域与重名处理、图片回执与重试、状态观察和工作区文件读取。排查时分别核对可见性、命令来源、会话与回执绑定、持久事件及目录范围。状态观察不能替代完整事件证据。

## 定时计划与 Host 扩展

**RC1 上关闭手机端全部定时计划能力。** 宿主目录覆盖整台主机，任务目标与每次实际投递的会话可能不同。单凭任务 ID 无法证明会话权限和并发修改条件。Bridge 不公布读取、历史、编辑、删除、暂停、恢复和立即运行能力。[服务层](../../packages/dsh-mobile-bridge/src/schedules.ts)对参数有效的直接调用也返回 `schedule/unavailable`。这不影响在 DSH 本机管理原生计划。旧 [schedule-v1 扩展](../../tools/host-extensions/schedule-v1/README.md)仅对应 DSH `0.2.1-rc.2` 的历史实验，禁止在 RC1 上套用。

## 可信插件交互 provider

Bridge 在支持 `ctx.provide` 的宿主上提供 `mobileInteractions` v1 服务，安装后才公布 `plugin/interactions/v1`。可信进程内插件用 `ctx.get("mobileInteractions")` 取得服务并调用 `register(callerCtx, definition)`。传入插件本身的 Cordis context，使注销或卸载能退役卡片。定义包含真实 sessionId、pluginId、标题、actions 和 invoke handler。[插件交互注册表](../../packages/dsh-mobile-bridge/src/plugin-interactions.ts)

Handler 接收 actionId、校验后的 values 与 `{sessionId, deviceId, signal}`，须落实业务权限和幂等并响应取消信号。Bridge 在租约签发及调用前后核对绑定、操作权限、连接代次、本地授权和可见会话。租约有效 60 秒，handler 限时 3 秒，结果未知时由调用者核对原请求，超时取消无法回滚已发生的操作。[演示 provider](../../packages/dsh-mobile-bridge/src/plugin-interaction-demo.ts)可显式加载。

`skill/list` 按 `sessionId` 返回当前会话的手动调用技能。无 Agent 的新会话草稿传 `{draft:true, workspaceId?, preset?}`（独占与共享模式均支持），按默认或指定预设向 `agentPresets.acquireScope` 借用作用域并按工作区目录查询文件系统技能，读取结束后释放租约；未分组时省略目录。旧 Bridge 仍要求 `sessionId`，命令列表和命令执行仍依赖会话实例。

## 环境检测

通过 `platformEnvironmentFile` 指定宿主可读的独立 JSON 绝对路径，默认关闭。仅在平台控制开启且固定所有者授权有效时工作。不扫描个人技能目录，不自动读取 `CW_ENV_FILE`。参考 `cw-dev-env` 逻辑键，以下为需要替换占位值的脱敏样例。

```json
{
  "roots": { "ext": { "path": "/example disk", "identity": "<根身份的64位十六进制摘要>" } },
  "workspace": { "worktreeRoot": "/example disk/trees" },
  "projects": {
    "sample4": {
      "root": "/example disk/sample4", "repoKey": "<仓库摘要>", "version": "4.5.x",
      "runtime": "native-rosetta", "python": "/example disk/sample4/.venv/bin/python",
      "pythonVersion": "3.6.15", "pythonArch": "x86_64", "pythonSha256": "<已核实解释器摘要>",
      "envFiles": [".env"], "dependencyPaths": [".venv/lib/python3.6/site-packages/example"]
    }
  }
}
```

`roots` 必须事先固定。用[本机辅助函数](../../packages/dsh-mobile-bridge/src/environment-probe.ts) `environmentRootIdentity` 对本人核实的目录生成身份，`environmentRepoKey` 对去凭据远端生成摘要。禁止按轮询结果自动换绑。映射文件放在项目及下载目录外，仅本人可写。`projects` 优先匹配实例 ID，再取项目 ID，项目级 `worktreeRoot` 优先于全局值。主仓库与关联 Worktree 分别注册，解释器必须位于当前工作区，Windows 用 `Scripts/python.exe`，macOS 用 `bin/python`。链接越界、同路径换盘或版本冲突阻止相关动作。

[同步器](../../packages/dsh-mobile-bridge/src/platform-environments.ts)启动时及每分钟尝试一次，串行处理本机签名计划。版本核对覆盖模板、本机映射、分支中的版本段和工作区 `VERSION` 文件（最多 64 字节）。`release/5.x` 与 `4.5.2` 冲突时阻断，仅有 `4.x` 无法证实 `4.5.x`。非版本分支可用有效版本文件确认。探测结束时重新核对读取边界和内容，版本漂移时丢弃本次样本。工具可见性以宿主 PATH 为准。解释器摘要核实后只用固定隔离参数查询版本与架构。无可信摘要时保持未知。依赖路径仅提供存在性证据，不导入包。Git 通过索引、文件元数据和未跟踪清单核对修改，超过检查上限或证据不足时省略 `dirty`。默认没有测试库、容器、GitLab 登录或完整套件的可信观察器，相关项保持未知。试运行、单独 pytest 和工具存在均不能证明项目完整测试通过。停用配置不删除本地资源。[协议](../shared/protocol.md#环境检测)

## 环境初始化

`platformEnvironmentSetupPreview` 默认关闭。开启后[同步器](../../packages/dsh-mobile-bridge/src/platform-environment-setup.ts)与环境检测共用 `platformEnvironmentFile`，每分钟拉取一次签名下发，核对授权与配方重推导后做[只读预览](../../packages/dsh-mobile-bridge/src/environment-setup-preview.ts)。本构建不注入执行器，占用接口固定回答 `unknown`，因此只回报预览，不执行已批准的 run。映射文件在 `roots` 之外增加 `setup` 段，以下为脱敏样例，摘要按实际文件计算。

```json
{
  "roots": { "ext": { "path": "/example disk", "identity": "<根身份摘要>" } },
  "setup": {
    "repositories": { "<仓库摘要>": { "remote": "https://git.example/team/demo.git", "sizeHintBytes": 1073741824 } },
    "interpreters": [{ "version": "3.11.9", "arch": "arm64", "path": "/example tools/python3.11", "sha256": "<摘要>" }],
    "tools": {
      "git": { "path": "/example tools/git", "sha256": "<摘要>", "version": "2.47.1" },
      "uv": { "stage": { "path": "/example staging/uv", "sha256": "<摘要>", "version": "0.5.11" } },
      "task": { "path": "/example tools/task", "sha256": "<摘要>", "version": "3.40.0" }
    }
  }
}
```

仓库键必须等于去凭据远端的 `environmentRepoKey`，远端只接受 ssh、https、http、git 和 scp 写法，不得含密码、查询串或片段。工具和解释器的真实路径不得位于任一根之内，预览只比对摘要、不运行它们。`stage` 工具在执行时复制到 `<根>/.cetus-setup/tools/<名称>-<版本>/`。目标路径逐段 `lstat`，链接、跨卷、非空目录、同名换源和已有 `.venv` 都阻断。工作区注册以宿主注册表为准，没有注册能力时显示人工项。

[执行器](../../packages/dsh-mobile-bridge/src/environment-setup-executor.ts)、[本机回执](../../packages/dsh-mobile-bridge/src/environment-setup-journal.ts)和[受限工具箱](../../packages/dsh-mobile-bridge/src/environment-setup-toolbox.ts)只在测试中注入假工具运行。回执按 run 原子写入 `<目录>/<runId>.json`，每步先记意图、再记结果，并保存本 run 创建资源的身份与树摘要。工具箱只用 `execFile` 固定参数、隔离环境变量和超时，Git 禁用钩子、限制协议，认证失败转为等待登录，只有本人在管理台点击继续后才重做该步。每个 run 使用回执目录下的私有 HOME，结束时仅清理空目录。[占用适配器](../../packages/dsh-mobile-bridge/src/environment-setup-occupancy.ts)在隔离测试中将 `SetupOccupancy` 接入 P5 `TaskResourceClaims` 账本。生产 Bridge 仍使用 `unknownOccupancy`，占用未知时阻断执行。[协议](../shared/protocol.md#环境初始化) · [演示](../../tools/environment-setup/README.md)

**本机核实与封存。** 隔离宿主将本机终端的 `readline/promises` 接口作为 `dialog` 调用 `inspectSetupOnHost(channel, deps, runId, revision, dialog)`。直接回车只读退出，输入完整运行号才请求封存并上报，仍须单独在管理台结清。内部用本人管理台的运行号调用 [recoverSetupDelivery](../../packages/dsh-mobile-bridge/src/environment-setup-verification.ts)，得到仅供核实的计划。调用 `verifySetupRunLocal(plan, deps, revision)` 进行只读核对。`localOwner` 必须验证本机本人，`inspectExecutor` 必须覆盖原执行者和孤儿后代，`occupancy.peek` 必须检查包括本 run 在内的全部相关占用。缺失日志、卷或进程证明、映射变化、外部修改或剩余占用均须保留。本人再次确认后调用 [sealAndReportSetup](../../packages/dsh-mobile-bridge/src/platform-environment-setup.ts)，在原锁下复核、永久封存旧 run、签名上报。网络失败也保留封存，刷新修订后从头核实。仅验证 API 和合成宿主，未安装终端工具。

**本机登录。** 在可信宿主注入 [SetupLoginBroker](../../packages/dsh-mobile-bridge/src/environment-setup-login.ts)。本人在原主机通过 `beginSetupLogin(delivery, deps, resume)` 为下一次继续发起登录。提供方核验本人并仅为固定摘要、不可替换且无残留后代的隔离工具执行指定来源访问。成功后本人再在管理台点击继续。无代理、来源不明、SSH 或工具不能隔离时保留 `waiting-login`。宿主取消或撤权时调用 `revoke(runId)` 或中止信号。生产未提供本机登录实现。

**回退。** 先核对原根、独占资源身份及摘要，再将已核对内容移到同卷私有回执目录的 `<runId>.rollback-<step>-<序号>`，移动后复核。预存空目录本身保留。`removed` 表示移出工作位置，仍占磁盘。没有自动清空隔离区的任务。中断遗留槽位、跨卷或不一致时保留并核实，检查原位置和对应隔离目录，切勿以旧路径覆盖新文件。

本机回执锁按 run 使用代次文件（`<runId>.lock`、`<runId>.lock.<n>`）：接管失效锁只以 link 创建更高的完整 token 代次，绝不重命名或删除别人的代次，迟到释放只删仍为自己的代次。见[跨进程锁测试](../../packages/dsh-mobile-bridge/test/environment-setup-lock.test.mjs)。`SetupOccupancy` 的 P5 适配器在 [environment-setup-occupancy.ts](../../packages/dsh-mobile-bridge/src/environment-setup-occupancy.ts)：复用 `TaskResourceClaims` 同一账本（`ownerRunId` 为 runId，owner 为已核验主体），中断遗留的同 run claim 可收养，`peek` 与 `acquire` 同源，覆盖目录、端口、服务、数据库与共享环境。适配器只在测试注入，生产仍是 `unknownOccupancy`，`bridge.ts` 的预览入口不执行初始化。
