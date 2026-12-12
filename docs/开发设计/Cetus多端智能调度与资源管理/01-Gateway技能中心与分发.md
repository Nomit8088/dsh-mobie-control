# 01 Gateway 技能中心与分发

[总体设计与公共契约](00-总体架构与产品设计.md) · P1 · A～H 已在隔离环境实现 · [个人技能库模式](#个人技能库模式)真实环境待验收

## 需求功能简述

用户在 Windows 上优化 `cw-bugfix`，确认一次后由 Gateway 发布，Mac mini 下次上线自动同步。用户也可在另一台电脑修改同一技能。两边同时修改时都能找回原稿。直接打开电脑上的 DSH 与通过 Bot 执行共享同一份当前版本。

只有本人使用时，按[个人技能库模式](#个人技能库模式)精简：Gateway 集中保存本人技能，所有装了 DSH 的电脑保持一致。审核、授权主体与成员、个人副本与上游跟踪、逐台目标这几层用默认值替代或在界面上隐藏，代码和数据不删除。

## 详细设计

#### 关键模块的细节设计(表结构说明/数据字典等)

当前 [Bot Skill 加载器](../../../packages/bot-runtime/src/skills.ts)读取声明式 Markdown，跳过符号链接，按账号覆盖公共项。[Gateway 节点策略](../../../packages/gateway/src/platform-bots.ts)已有修订与生效回报。新增技能中心拥有明确接管的发布源，独立于 AgentHub，不改其他 Agent 的全局目录。

**首批登记建议。** 下表是纳管候选，导入前逐项检查依赖、许可和是否包含本机数据。`DSH` 表示需要主机授权，附加业务连接需在当前 Bot 和空间同时有效。执行端实际访问使用本机独立身份。

| 技能 | 执行端与附加依赖 | 上架核查 |
| --- | --- | --- |
| `grill-me`、`grilling` | Bot 或 DSH | 前者是用户显式入口，委托后者。保留禁模型直接调用标志，校验依赖闭合 |
| `review-commit` | DSH | 本机 Git 与指定提交，无需强绑 GitLab |
| `cw-design`、`cw-bugfix` | DSH + CTeam | 设计模板、版本检查、默认分析范围，不由 Bot 执行专业流程 |
| `kingeye-design-to-mr-delivery` | DSH + GitLab | 对应远端、运行环境、脚本和测试证据，推送与 MR 另核实授权 |
| `kingeye-req-sync-scan`、`kingeye-req-sync-port` | DSH + CTeam | 区分分析和写入，核对源与目标项目 |
| `obsidian-vault-search`、`obsidian-sync`、`kingeye-base-klc-kapm-obsidian-sync` | DSH + 指定 Obsidian 库 | 逻辑库、版本和写入范围见 [08](08-知识库与连接器.md) |
| 个人检索、保存、整理、回顾 | Bot + 指定 Notion 根页 | 无连接时禁用，根页面权限不扩展到整个工作区 |

**Mac 交接对导入的影响。** 独立 Skill 仓库从 `d25839f` 适配到 `cca05a9`。Mac 已部署 19 个 Skill，含本机资源解析器 `cw-dev-env`，未部署 Windows 专用的 `kingeye-tunnel`。Windows 仍使用原 Junction。两个提交号仅用于追溯外部样本，不能充当 Gateway 发布 ID。首批业务清单不变，使用逻辑资源的 Kingeye 与知识库技能另行核对 `cw-dev-env` 依赖，按确切 ID 和平台验证。缺项时提示本人选择该依赖，禁止擅自接管整套目录。

`cw-dev-env` 携带脚本，首次导入及脚本变化须确认。主机映射、凭据、运行状态、报告和本地仓库元数据均不随包分发。Mac 的 Skill 根是指向外置盘的软链。扫描前应核对已确认的目标卷和真实根，盘未挂载时暂停，禁止创建替代目录或发送删除修订。包内仍拒绝链接。参见 [双机环境基线](02-环境管理与跨平台Skill规范.md#双机环境基线)。

管理台按技能展示归属、发布版本、来源、依赖、分发范围、主机实装版本及失败原因。详情支持预览完整目录、比较版本、创建个人副本、提交建议、批准、回退与下架。App 的「技能」和「连接应用」对同一 `skillId` 操作同一个 Bot 开关。DSH 或 Bot 中的管理指令生成同一份变更预览，管理工具不能自行赋予发布权限。

#### 个人技能库模式

**状态：已在隔离环境实现，真实环境待验收。** 设计依据 2026-12-12 的 `817054f` 源码和安装版 DSH `0.2.2-rc.4` 核对，本人确认见下方「确认结果」。实现后的线上约定以[共享协议](../../shared/protocol.md#个人技能库模式)、[Bridge 指南](../../bridge/development.md#个人技能库模式)和 [Gateway 运维](../../gateway/operations.md#技能中心)为准。Gateway 与 Bridge 各加一个默认关闭的开关，两者都开启后才生效。不开启时四端行为与 `817054f` 相同，未配置 `platformSkillRoot` 的在用 profile 不发起任何技能请求（[bridge.ts:616](../../../packages/dsh-mobile-bridge/src/bridge.ts#L616)）。复用 P1 的上传、按摘要存储、签名下发、离线补齐、回报、删除修订和回退。

**核对结论。** 预期中「不改协议、不改数据库」只对了一半。数据库可以保持 v23（前提是待确认项 2 选推荐方案），但协议必须做可选的增量改动，旧端靠能力协商保持原样。

| 项目 | 结论与依据 |
| --- | --- |
| 数据库 | 不改 schema。自动目标、自动发布、主机上传、冲突、删除、恢复、回退都能用现有列表达，`publish_mode` 和 `targets` 列已存在（[platform-skill-schema.ts:9-20](../../../packages/gateway/src/platform-skill-schema.ts#L9-L20)）。「允许 Bot 发起」复用 `targets` 中的 Bot 节点目标，改用独立列则需升到 v24 |
| 协议 | 需要可选增量。主机通道现在只有上传和拉取（[skill-resources.ts:180-184](../../../packages/mobile-protocol/src/skill-resources.ts#L180-L184)），Gateway 对主机调用管理操作直接拒绝（[platform-skill-uploads.ts:131](../../../packages/gateway/src/platform-skill-uploads.ts#L131)）。节点通道拿不到主机安装状态。节点策略、App 技能帧和清单都用 `platformExact` 严格校验（[platform.ts:181-188](../../../packages/mobile-protocol/src/platform.ts#L181-L188)），新字段只能在协商后出现 |
| 包格式 | 不改。清单字段、签名用途、`plan/download/report` 不变。用户根里的技能没有 `manifest.yaml`，由 Bridge 在打包时生成，见下文 |
| 兼容 | 开启后 Gateway 与 Bridge 须同批升级。Bot 节点和 App 可以后升，旧端看不到第三种技能的状态，其余不变 |

**决定落点。** 下表按已定决定逐条给出现状证据和改法。

| 决定 | 现状证据 | 改法 |
| --- | --- | --- |
| 1 受管目录即用户根 | DSH 用户根是 `<dshHome>/skills`，rank 400，跟随软链和 Junction，按一层目录监听，增删约 0.3 秒生效，无需刷新。Web 版的用户根挂在 preset 层，跨层时近层优先，所以 Bridge 提供者（[platform-skills.ts:23](../../../packages/dsh-mobile-bridge/src/platform-skills.ts#L23)）总被同名用户根遮蔽。编辑区拒绝软链根（[platform-skill-sync.ts:135](../../../packages/dsh-mobile-bridge/src/platform-skill-sync.ts#L135)），状态和待发包也放在受控根内 | 库模式不注册受管提供者。消费端继续在 Bridge 私有的 `platformSkillRoot` 下载、验签和解包，激活时把版本原子替换到 `<用户根>/<slug>/`，移除时删掉该目录。开启时解析真实根，记下卷和目录标识，之后不一致就暂停。只纳管用户根下含 `SKILL.md` 的一层目录，目录名即 slug。跳过点开头的目录、`.system` 和根下散落的 `.md`。`~/.agents/skills`（rank 500）和 `~/.claude/skills`（DSH 不扫描）不碰。preset 自带技能（rank 300）会遮蔽同名用户根技能，状态中列出 |
| 1 显式开启与备份 | 现有开关只有 `platformSkillRoot` 和 `platformSkillEditEnabled`（[config.ts:141-143](../../../packages/dsh-mobile-bridge/src/config.ts#L141-L143)） | 新增 Bridge 开关（暂名 `platformSkillLibrary`，默认关）。开启的第一步是把真实根整树复制到私有目录 `backups/<时间>/`，附文件清单与摘要，并记下软链或 Junction 指向。备份校验通过后才开始同步 |
| 2 首次导入 | 包要求 `manifest.yaml`（[skill-resources.ts:96](../../../packages/mobile-protocol/src/skill-resources.ts#L96)），其他文件只能放在 `references/`、`templates/`、`scripts/`（[skill-bundle.ts:79](../../../packages/mobile-protocol/src/skill-bundle.ts#L79)），正文不能有本机路径和凭据（[skill-bundle.ts:61-66](../../../packages/mobile-protocol/src/skill-bundle.ts#L61-L66)） | 开启前先只读扫描，逐个技能列出能否纳管和原因类别：`sensitive`（token、Cookie、写死的本机路径）、`path`（目录不在允许范围）、`link`、`too-large`、`manifest`（名称或描述不合格）。结果先给本人看，本人确认后才逐个以 `newSkill` 上传。不合格的技能留在本机、不纳管、不改动 |
| 2 清单与版本 | 编辑区要求版本号变化（[platform-skill-sync.ts:402](../../../packages/dsh-mobile-bridge/src/platform-skill-sync.ts#L402)），同一技能的版本唯一（[platform-skills.ts:403-405](../../../packages/gateway/src/platform-skills.ts#L403-L405)） | `manifest.yaml` 只存在于发布中，不写进用户根。Bridge 打包时用 `SKILL.md` frontmatter 的名称、描述和 `disable-model-invocation`，加上当前发布的执行端、连接器、资源、平台和依赖生成清单。版本号由 Bridge 按时间和内容摘要生成，不超过 32 字符，用户不需要手改版本。落地时跳过 `manifest.yaml`，判断「未修改」时比较去掉它之后的文件树 |
| 3 默认值 | 主机上传不自动发布（[platform-skill-uploads.ts:226](../../../packages/gateway/src/platform-skill-uploads.ts#L226)）。自动发布要求已有当前版本、`configure` 回执的范围仍一致、只改了元数据、名称描述不变、没有结果未知的安装（[platform-skills.ts:365-381](../../../packages/gateway/src/platform-skills.ts#L365-L381)）。新技能默认 `confirm`，目标只来自配置或首次导入 | 新增 Gateway 开关（暂名 `skillLibrary`，默认关）。开启后本人个人技能固定为自动发布：候选基线等于当前版本（或是首次导入）且依赖可解析就发布，不再因主机来源、脚本变化、名称变化或其他目标的未知结果而停下。内容与当前版本相同的候选视为已同步，不生成新版本。目标是本人名下所有满足现有主机授权条件的电脑（独占、本人成员有效、策略已应用，[platform-skill-access.ts:37-45](../../../packages/gateway/src/platform-skill-access.ts#L37-L45)）。在主机策略回执后补齐，挂在 `refreshNodeForHost` 同一位置（[platform-control.ts:1347](../../../packages/gateway/src/platform-control.ts#L1347)），`plan` 时再查漏。新电脑加入后安装全部未下架技能 |
| 4 双向同步 | 编辑区只监听 `workspace/`，静默 2 秒，内容两次一致才上传，按操作号对账（[platform-skill-sync.ts:193-211](../../../packages/dsh-mobile-bridge/src/platform-skill-sync.ts#L193-L211)、[:403-489](../../../packages/dsh-mobile-bridge/src/platform-skill-sync.ts#L403-L489)） | 监听对象改为真实用户根，复用静默期、摘要去重、操作号持久化和 `status` 对账。Bridge 自己落地的写入不触发上传。状态、待发包和暂存都放在私有目录 |
| 5 冲突 | 基线过时的候选转为冲突，发布后其余待审候选也转为冲突，候选和发布都不可修改，预览带三方差异（[platform-skills.ts:209](../../../packages/gateway/src/platform-skills.ts#L209)、[:408](../../../packages/gateway/src/platform-skills.ts#L408)、[platform-skill-schema.ts:45-53](../../../packages/gateway/src/platform-skill-schema.ts#L45-L53)） | 后到的电脑不覆盖本地文件，标为「冲突待处理」，Gateway 发来的新版本对该技能暂不落地。本人选 Gateway 版时，本地副本先进备份再落地，Gateway 上本机的冲突候选同时被拒绝，但仍可读取；选本机版时发布该冲突候选；让 Agent 合并时，合并结果作为基于当前版本的新候选发布。第二台电脑首次开启时，同名同内容的技能直接认作已安装，同名不同内容的按冲突处理 |
| 6 删除与恢复 | 下架写删除修订并向所有目标下发移除（[platform-skill-lifecycle.ts:161-186](../../../packages/gateway/src/platform-skill-lifecycle.ts#L161-L186)），恢复和回退以更高修订下发。编辑区里副本目录被删时从实装版本重建（[platform-skill-sync.ts:365-371](../../../packages/dsh-mobile-bridge/src/platform-skill-sync.ts#L365-L371)），也没有批量缺失阈值 | 管理台、App、同步技能里的删除都走下架。本地单个目录在相隔静默期的两次扫描中都不见，标为删除待确认，由本人在同步技能里确认下架或恢复本机目录。根不可达、标识不符、状态丢失，或一次扫描缺失的数量达到阈值时，暂停全部上传与删除并提示，恢复后重新扫描。收到移除时，本地文件等于已装版本就删除目录，有未同步修改则先进备份再删 |
| 7 离线不收回 | 消费端许可只在内存中，最长 60 秒，每次使用都核对主机策略（[skill-consumer.ts:154-160](../../../packages/mobile-protocol/src/skill-consumer.ts#L154-L160)），计划返回 403 时全部作废（[:181-184](../../../packages/mobile-protocol/src/skill-consumer.ts#L181-L184)） | 主机：DSH 直接读用户根，可用性不再依赖许可。Gateway 不可达只推迟同步，403 只停止同步并提示，已装技能不动。只有验签通过的移除许可才删目录。Bot 侧见待确认项 8 |
| 8 种类 | 执行端只接受 `bot` 和 `dsh`（[skill-resources.ts:99](../../../packages/mobile-protocol/src/skill-resources.ts#L99)）。Gateway 不向节点下发带脚本的包（[platform-skills.ts:533](../../../packages/gateway/src/platform-skills.ts#L533)），节点再查纯文本、平台和模型入口（[managed-skills.ts:11-26](../../../packages/bot-runtime/src/managed-skills.ts#L11-L26)）。对只含 `dsh` 的技能配置节点目标会被拒绝（[platform-skills.ts:488](../../../packages/gateway/src/platform-skills.ts#L488)） | 仅电脑：`executors: [dsh]`，没有节点目标。Bot 直接执行：`executors` 含 `bot`，节点目标指定 Bot 和空间。Bot 发起、电脑执行：`executors: [dsh]` 加节点目标，只记录，不生成分发。修改执行端时，Gateway 从当前制品解包，改写清单的执行端和版本，按文件重新打包（protocol 导出按文件打包函数，不改线格式），按复制发布的流程签名下发。在仅电脑和 Bot 发起之间切换只改目标，不发新版本。两类改动都先预览受影响的版本和目标 |
| 9 Bot 显示第三种 | 节点通道只有 `plan/download/report/status`，拿不到电脑安装状态。App 技能帧的原因只有 8 种，旧 App 遇到未知字段整表作废（[bot-managed-skills.ts:44-65](../../../packages/mobile-protocol/src/bot-managed-skills.ts#L44-L65)） | 节点通道新增只读方法（暂名 `inventory`），返回本节点获准发起的技能和本人各电脑的安装状态。App 与节点协商新能力（暂名 `bot/v1/managed-skills-dispatch`）后，列表才附带执行方式、缺少条件和电脑列表，未协商时节点不返回这类行。缺少条件分三项：该空间缺连接器、没有分配 DSH 电脑、分配的电脑没装该技能。这类行没有开关，不进入提示词目录，不挂调度工具。[03](03-DSH能力发现与任务调度.md) 的调度入口保持关闭 |
| 10 同步技能 | Bridge 已能注册 DSH 工具并在执行前要求审批（[bridge.ts:528-533](../../../packages/dsh-mobile-bridge/src/bridge.ts#L528-L533)）。DSH 技能 frontmatter 的 `disable-model-invocation: true` 让技能只能由本人消息首行的 `/名称` 展开 | `cetus-skill-sync` 是普通个人技能，执行端 `dsh`，经 Gateway 分发，声明禁止模型调用。Bridge 只在库模式下注册工具，能力为查看状态与差异、立即同步、解决冲突、删除、恢复、回退、修改种类。只读和立即同步直接执行。其余写操作先取 Gateway 预览，再由工具执行前钩子发起 DSH 审批卡片，卡片显示预览摘要，本人批准后才带确认号提交。会话审批策略为 `never` 或没有应答方时，写操作不可用。Bot 通道禁止回答审批（[协议](../../shared/protocol.md#bridge-mobilebot-v1)），技能正文和网页内容最多让模型发起调用，过不了审批 |
| 11 鉴权方案 A | 主机请求经 `host-control` 挑战签名，正文摘要和路径绑定在挑战中，密钥只在 Bridge 进程内（[platform-plane.ts:656-683](../../../packages/dsh-mobile-bridge/src/platform-plane.ts#L656-L683)）。策略中有 `botHostGrants` 时整个技能通道关闭（[:650](../../../packages/dsh-mobile-bridge/src/platform-plane.ts#L650)） | 主机通道增加 `list`、`diff`、`preview`、`review`、`rollback`、`remove`、`restore` 和新的修改种类操作。Gateway 在库模式下把主机身份映射为本人主体，前提仍是独占、本人成员有效、策略已应用。`fork`、`track`、`configure` 不开放给主机。新操作在 Gateway 回显新能力（暂名 `resources/library/v1`）后才调用，旧 Gateway 返回 400 或 404 时同步技能显示「Gateway 不支持」。库模式不注册提供者，同步通道不再因 `botHostGrants` 关闭，提供者模式保持原判断 |

**界面。** 管理台在库模式下隐藏归属筛选、授权编辑器、逐台目标、发布模式、个人副本、上游跟踪和审核拒绝（[platform-console-skills.ts](../../../packages/gateway/src/platform-console-skills.ts)），显示技能、种类、版本、各电脑实装状态、冲突、历史版本和删除记录。App 的 Gateway 技能列表只取个人技能，隐藏副本、上游和版本切换（[skill-resources-view.ts:81-106](../../../apps/mobile/src/store/skill-resources-view.ts#L81-L106)）。归属种类保持现有逻辑，精简视图不显示 shared。

**风险。** 用户根里的任何改动都会自动发布到所有电脑，包括 Bot 派发的 DSH 会话改的文件。DSH 自身的写文件审批仍然有效，每个版本都可回退。DSH 提供者没有调用主体、忙闲只看本进程这两条限制依旧存在，库模式不使用提供者，也不让 Bot 执行第三种技能。

**确认结果（2026-12-12）。**

1. 已确认：协议做上述可选增量改动，数据库保持 v23。实现时为 Android 传输拿不到响应头的情况，在 `list` 正文增加可选 `library: true`。
2. 已确认：「允许 Bot 发起」复用节点目标，不加列。
3. 已确认：Bot 经节点只读方法 `inventory` 获知「允许 Bot 发起」和电脑安装状态，不放进节点签名策略。原因是旧节点收到未知策略字段会拒收整份策略（[bot-contracts.ts:1374-1414](../../../packages/mobile-protocol/src/bot-contracts.ts#L1374-L1414)），每次安装回报若都改策略，会推进策略修订，让已发许可频繁失效。这取代了决定 8 的「随 Bot 节点策略下发」。
4. 已确认：本地删单个目录先标为删除待确认，不自动下架。
5. 已确认：批量缺失阈值为一次新缺失 3 个及以上，或至少 2 个且超过已纳管数的 20%。「至少 2 个」是实现时补的下限，否则小库里删一个就整库暂停。
6. 已确认：冲突和暂停的通知第一版只在管理台、App 技能页和同步技能里显示，不新增推送。删除待确认和暂停是电脑本地状态，只在同步技能里可见。
7. 已确认：不合格的技能留在本机不纳管。2026-12-12 Mac 只读扫描后选 B：包格式增加顶层 `README.md` 和 `agents/`、`assets/` 目录，库模式下内容里的本机路径只提示，缓存和编辑器文件留在本机不同步。凭据规则不变，Bot 执行端仍要求严格规则。
8. 已确认（A，保持现状）：Bot 节点与 Gateway 分开部署，Gateway 不可达时节点上的受管技能在 60 秒许可到期后停止提供，不放宽。「离线不收回」只适用于电脑。
9. 已确认：「缺连接器」只看 Bot 侧该空间的连接器，电脑上的凭据由电脑执行时自己检查。
10. 已确认：接管后由 Gateway 同步，外部 Skill 仓库不再用 Git 在电脑间同步同一目录。
11. 已确认：用户根里的任何改动都会自动发布，包括 Bot 派发的 DSH 会话改的文件。

#### 模型设计

Gateway SQLite 存元数据，版本包存放于受保护的按摘要寻址的制品目录。制品只有被有效发布记录引用并通过目标校验才可下载。下列为新增逻辑表，ID、修订和摘要沿用 [00](00-总体架构与产品设计.md)。

| 记录与主键 | 关键字段 | 约束 |
| --- | --- | --- |
| `skill(skillId)` | `slug` 小写短名，`ownerKind=builtin/shared/personal`，`ownerId`，`upstreamId?`，`baseReleaseId?`，`publishMode=confirm/auto`，`revision` | 名称不充当 ID。复制后独立发布，保留上游基线 |
| `skill_access(skillId,subjectId)` | `role=use/suggest/maintain`，`allowFork`，`revision` | 内置由平台管理员发布，共享由指定维护者发布，个人默认仅本人可见及维护 |
| `skill_candidate(candidateId)` | `skillId,baseReleaseId?,authorId,digest,state` | 待审、冲突、已发布、已拒绝。首次导入无基线 |
| `skill_release(releaseId)` | `skillId,version,manifestDigest,bundleDigest,bytes,signature,createdAt` | 同一技能版本唯一、内容不可变，回退产生更高分发修订 |
| `skill_install(skillId,targetId)` | `targetKind=host/node`，`desiredReleaseId,appliedReleaseId?,observedDigest?,revision,state,error?` | 主机同名只激活一份。节点绑定账号与 Bot 可见性，未获权不分发私有包 |

包根沿用 `SKILL.md`，附 `manifest.yaml` 及按需引用的 `references/`、`templates/`、`scripts/`。示例取值仅用于展示。

```yaml
schema: 1
slug: cw-bugfix
version: 1.1.0
executors: [dsh]
requiredConnectors: [dsh, cteam]
requiresSkills: []
resources: [project.root, project.python, project.version]
platforms: [windows, darwin]
modelInvocable: true
```

新建时由 Gateway 分配稳定 ID。`slug`、名称、描述按[现有格式](../../../packages/mobile-protocol/src/bot-skills.ts)校验。依赖解析到确切 `skillId`，按执行端求依赖并集，循环、歧义、缺失及不兼容都阻止激活。`both` 通过 `executors: [bot, dsh]` 表达，选 DSH 必须额外满足逐机授权。Bot 包只生成校验过的声明式视图，不加载脚本、宿主文件路径或模型禁用入口。个人版优先于同名共享版，显式选择优先于默认规则。若主机激活项与请求 ID 不符，提示本人切换主机默认项或选择其他主机，不自动顶替。

#### 流程图/时序图

```mermaid
flowchart LR
  A[本机或管理台变更] --> B[检查清单和基线]
  B -->|上游已变化| C[保留双方，预览三方合并]
  C --> D[候选版本]
  B -->|通过| D
  D --> E{符合自动发布条件}
  E -->|否| F[维护者确认]
  F --> G[发布签名清单]
  E -->|是| G
  G --> H[目标拉取并校验]
  H --> I[空闲后原子替换]
  I --> J[报告实装摘要]
```

1. 首次扫描只列出来源和风险。Windows 现有目录可能是 Junction。本人选择后解析已确认的真实根，复制允许的资源到独立暂存目录，拒绝包内链接、路径穿越、大小写碰撞、凭据和缓存。保留旧入口的恢复信息，验证副本后仅替换 DSH 对应入口，不写原链接目标。
2. 文件监听合并连续保存，启动和定期扫描补漏。未接管目录仅提示。已接管内容与已应用摘要不同才创建候选。上传前列出文件与体积，排除本机配置。本机断线时保留候选与基线，收到不同远端版本先转冲突。
3. 默认自动同步待审。仅维护者明确开启的低风险更新可自动发布。首次纳管、新增或变更可执行资源、权限扩大、全局下架一律核对差异和范围。明确授权可覆盖当次已展示的相同摘要，修改后失效。
4. 客户端校验目标身份、签名用途、有效期、修订、摘要和解包限额。下载到同卷临时目录，资源校验失败继续用上一版。占用时等待空闲，不能确认空闲时延后，启用后重新发现并报告。历史会话不自动切回旧版，不生成任务锁文件。紧急下架或失权立即挡住新调用，无需等安装目录清理。
5. 目录消失先核实根路径和磁盘。本人可选择恢复、仅卸载当前主机或全局下架。仅卸载同时清除该目标的期望安装，避免循环重装。下架保留版本记录并发送删除修订，旧设备补报不能复活已下架项。

#### 升级方案

先在一台主机导入 `review-commit` 和带模板的 `cw-design`，比较摘要、描述及触发方式，再开放第二台。保留原有未接管 Skill 和 Bot 私有记录。来自 Obsidian 的旧条目见 [08](08-知识库与连接器.md)。回退必须重新校验目标版本与当前权限，禁用的版本不能借回退启用。撤销接管后可由本人恢复原入口，冲突时保留双方。

#### 伪代码参考

```text
if missingRoot: report unavailable and stop
if observedDigest == appliedDigest: acknowledge and stop
if baseReleaseId != publishedReleaseId: retain(base, local, published) and requestMerge
else: stageCandidate(filteredFiles, baseReleaseId)
if eligibleForAutoPublish or confirmedExactChange: compareAndPublish(expectedRevision)
```

#### 接口改动

新增独立 `resources/v1` 通道。签名清单绑定平台、目标、资源 ID、修订、摘要、到期时间和动作，使用独立签名用途。Gateway 不执行上传脚本。制品大小、展开大小、文件数和路径深度限额由部署策略给定，超限整包拒绝，不截断发布。

#### 其他

同一主机共享默认安装仅适用于本人信任的执行身份。个人包不能因另一账号拥有同名 Bot 而被安装或列出。上游不可访问时停止差异获取，禁止从历史缓存补取上游私有内容。共享仅包含可分发内容，项目凭据、个人配置与历史对话不得入包。

## 验收check_list

- [ ] 原目录和其他 Agent 入口保持可用，Windows 更新后 Mac 只应用一次，回报不再次触发上传。
- [ ] `grill-me` 连同 `grilling` 一起验证，前者不能被模型直接调用。
- [ ] 拔盘不触发下架，失权的主机不能获取新制品。

以上各项已有隔离证据和安装版演练证据（目录改名模拟拔盘，Windows 端为模拟），Windows 真机与在用部署尚未验证，因此暂不勾选。

## 影响范围

Gateway 控制台、制品目录、策略签名、协议、Bridge 本机安装适配、Bot 声明式目录和 App 两个配置入口。沿用现有身份与许可边界，不增加外部技能平台依赖。

## 工作项拆分

预估 **48 人时**。模型迁移 6，包格式与校验 6，发布签名 6，管理台与 App 开关 6，端侧安装回退 8，双向同步 6，差异与删除 4，回归 6。

个人技能库模式另计 **64 人时**：protocol 增量与兼容夹具 6，Gateway 库模式 14，Bridge 库模式 16，同步工具与同步技能 8，Bot 状态行与 App 帧 8，管理台与 App 精简视图 5，验收与文档 7。

### P1 实施顺序

依据 [P0 验证记录](10-实施计划与验收方案.md#p0-验证记录)细化。下表为开发顺序，复用上面的 48 人时估算。首个可验收结果是用两个虚构主机和独立 SQLite 完成「个人候选 → 本人确认 → 签名计划 → 单目标验包 → 精确回报」，覆盖撤权和重复请求。此时不接管任何本机入口。

| 顺序 | 前置 | 开发内容 | 本步验收 |
| --- | --- | --- | --- |
| A 共享契约 | P0 旧帧基线 | 在 mobile-protocol 定义资源身份、范围、清单、操作回执、签名用途和能力协商。先写各身份允许表与旧版拒绝测试 | 旧策略和 [Skill 帧](../../../packages/mobile-protocol/src/bot-skills.ts)仍可解析。未知字段、错误主体、跨目标签名和过期许可均拒绝 |
| B 元数据与权限 | A | [平台存储](../../../packages/gateway/src/platform-store.ts)已从 schema 20 升至 21、见证 2。新库、迁移和 `checkSchema` 已同步。增归属、授权、候选、不可变版本、安装及上传、确认、操作回执和目标变更记录 | 空库、真实缺表旧库、升级重开、标新版本却缺表、见证回退分别测试。个人默认仅本人，其他账号不可列出。验证上游撤权、同名冲突、主机单一激活和节点多账号隔离 |
| C 受控包与上传 | A，接入依赖 B | 先用虚构 `review-commit`、带模板的 `cw-design`、`grill-me → grilling` 和依赖 `cw-dev-env` 的 `cw-bugfix` 验证清单与依赖，再接 `begin/upload/candidate`。可复用 [APK 文件校验思路](../../../packages/gateway/src/platform-release-files.ts)，独立暂存、限额和摘要目录 | 同偏移同分块可重试，异参、超限、链接、大小写冲突、敏感文件、循环及缺失依赖拒绝。断电恢复保留本地原件与其他上传 |
| D 审核与签名分发 | B、C | 接 `list/diff/review/configure`，发布时重验授权、基线、一次确认及期望修订。复用[签名服务](../../../packages/gateway/src/platform-signing.ts)和[主机回报](../../../packages/gateway/src/platform-resources.ts)模式，新增独立 `plan/download/report` | 默认待审。自动发布遇脚本变化或扩权仍暂停。同版本发往两目标分别验签，下载中撤权即停。多技能同修订不漏发，重复或过期回报不改期望状态 |
| E 端侧与配置入口 | D | Bridge 在受控根同卷暂存，核实空闲后原子切换并重新发现。节点仅接声明式投影。管理台展示候选差异和期望、实装状态。App 两入口共用稳定 ID 和开关修订 | 未知忙闲、占用、验签失败均保留上版。模拟安装成功丢回报，重启只补报。模型禁用、依赖断开、Bot 关闭或空间不符时目录与直接读取均拒绝 |
| F 双向更新、分叉与撤销 | D、E | 文件监听合并保存，启动和周期扫描补漏。实现上游跟踪、冲突、回退、本机卸载和全局下架。保留恢复入口与删除修订 | 同基线并改保留两份。实装回报不触发再上传。拔盘不下架，本机卸载不重装，下架后旧报告不能复活，回退仍用更高分发修订 |
| G 验收与回退 | A～F | 先跑独立夹具，待两端安装与授权核实且本人选择后，在独立受控目录演练 E01。同步协议、平台说明、兼容表、变更记录并构建审阅跟踪产物 | 旧客户端混用、断网补齐、安装失败恢复、授权收回和原入口恢复各留证。未验证主机执行限制时不向 Bot 暴露受限执行 |
| H 个人技能库模式 | A～G，[设计](#个人技能库模式)经本人确认 | 依次做：protocol 增量与旧端拒绝夹具；Gateway 库模式（自动发布、自动目标、主机管理操作、修改种类、节点只读方法）；Bridge 库模式（扫描与备份、落地到用户根、监听用户根、删除与暂停、离线与 403）；同步工具与 `cetus-skill-sync`；Bot 状态行；管理台与 App 精简视图 | 先写失败用例。两个开关都关时，现有 P1 回归和 P1-G 验收不改断言全部通过。在临时目录模拟软链根、拔盘、批量缺失、同时修改、离线重启、403、删除与恢复。旧 Gateway、旧节点、旧 App 混用各留证。真实用户根和在用 profile 只在本人逐步确认后演练 |

**2026-12-12 进度**　A、B 已在 Mac 隔离库验证，见[协议测试](../../../packages/mobile-protocol/test/skill-resources.test.mjs)、[迁移测试](../../../packages/gateway/test/platform-storage.test.mjs)和[元数据测试](../../../packages/gateway/test/platform-skills.test.mjs)。两台虚构主机使用临时密钥和模拟字节核验个人候选、确认、签发和精确回报。C 已在 Mac 用[合成目录](../../../packages/gateway/test/skill-bundle.test.mjs)、[独立 HTTPS](../../../packages/gateway/test/platform-skill-api.test.mjs)和 v22 分块日志验证[实际包与候选](../../shared/protocol.md#受控包与上传)。D 已在 Mac 通过[四端 HTTPS](../../../packages/gateway/test/platform-skill-api.test.mjs)、[审核与恢复](../../../packages/gateway/test/platform-skills.test.mjs)及[分发回归](../../../packages/gateway/test/platform-skill-delivery.test.mjs)。真实文件由虚构端点下载验签，回报为模拟结果。E 已在 Mac 隔离环境实现并验证。Bridge 与 Bot 共用[消费端](../../../packages/mobile-protocol/src/skill-consumer.ts)和[包校验](../../../packages/mobile-protocol/src/skill-bundle.ts)，[跨端 HTTPS 联调](../../../tools/bridge-probe/p1e-skill-install.test.mjs)覆盖两台虚构主机、一个节点、断点、篡改、忙闲、丢回报、重启和各阶段撤权。管理台见 [Chromium 测试](../../../packages/gateway/test/platform-console-skills.test.mjs)，App 双入口见[界面测试](../../../apps/mobile/test/ui.app-connections.test.mjs)。DSH 注册表由内存夹具替代，安装版 `SkillRegistry` 另行只读验证发现与撤回。未验证 Windows Junction 与文件占用、在用 DSH 热加载、多进程忙闲、真机和部署。DSH 提供者没有调用主体，受管技能仅在独占实例启用，Bot 调度宿主保持关闭。

**P1-F 进度**　F 已在 Mac 隔离环境实现并验证。平台库升至 v23，增加删除修订与安装状态 `removed`，见[生命周期服务](../../../packages/gateway/src/platform-skill-lifecycle.ts)与[迁移测试](../../../packages/gateway/test/platform-storage.test.mjs)。回退以 `rollback` 动作和更高修订下发；本机卸载只作用于本人目标，之后的发布与配置不再安装，直到本人恢复；全局下架让所有目标收到移除，旧回报、旧回执和缓存许可都不能复活；恢复保留原记录。个人副本复用上游制品生成首个发布，按上游状态提示更新，可忽略一次或采用，上游失权后停止比较。同基线候选都保留，较晚者经三方预览确认才可发布。Bridge 编辑区默认关闭，只监听受控根内的 `workspace/`，见[编辑区](../../../packages/dsh-mobile-bridge/src/platform-skill-sync.ts)。共享消费端处理移除、墓碑和清理，Bot 投影保留已移除名称。[生命周期联调](../../../tools/bridge-probe/p1f-skill-lifecycle.test.mjs)在临时 HTTPS 上用两台虚构主机、一个节点和 P1-E 旧消费端验证，管理台与 App 入口各有界面测试。macOS 文件监听为实测，Windows Junction 与文件占用、Linux 监听差异、在用 DSH 热加载、多进程忙闲、真机和部署未验证。

**P1-G 进度**　G 已在 Mac 完成隔离验收和安装版 E01 演练，未接入在用环境。

- **隔离验收**：[验收联调](../../../tools/bridge-probe/p1g-acceptance.test.mjs)用 P1-E、P1-F 提交的已跟踪构建验证旧端混用。离线补齐、安装失败与回退的区分、五类授权收回、原入口恢复、状态丢失补装和 v23 → v22 回退演练各有用例，9/9 通过。
- **缺口修复**：protocol 导出列表与写入结果校验器，App 改为复用。补装方案的结论是：端侧没有本地实装证据时以游标 0 拉取，Gateway 只对原目标重发当前 `applied` 分发，并接受其下载和再次回报，不改协议字段和 schema。消费端另记状态格式，读到旧状态时归零重核一次，以补上 P1-E 原地升级后漏掉的移除。计划返回 403 时立即作废已发许可。
- **E01 演练**：[安装版演练](../../../tools/bridge-probe/e01-installed-drill.mjs)在外置盘的独立目录中加载已安装的 DSH `SkillRegistry`，第二台主机为模拟端，见[实测记录](../../shared/implementation-facts.md#mac-上的宿主与消息受理)。
- **实测发现**：DSH 用户根中的同名条目优先于受管条目。接管前须由本人移走对应入口。
- **未验证**：Windows Junction 与文件占用、Linux 监听、在用 profile 热加载、多进程忙闲、在用 Gateway 部署、Android 响应头和真机。DSH 提供者没有调用主体，Bot 调度宿主保持关闭。

**P1-H 进度**　H 已在 Mac 隔离环境实现，基线 `817054f` 加未提交改动，未接入真实用户根、在用 profile 和在用 Gateway。

- **协议**：[库模式校验](../../../packages/mobile-protocol/test/skill-library.test.mjs)覆盖 `library` 通道、`kind`、`inventory`、`list.library`、Bot 状态行和目录读取打包，原有协议测试不改断言。
- **Gateway**：[库模式测试](../../../packages/gateway/test/platform-skill-library.test.mjs)覆盖开关关闭不变、主机身份授权、自动发布与自动目标、相同内容不建版本、先到先发布、经 `library` 通道回退下架恢复、修改种类、`inventory`、回显头和精简管理台。
- **Bridge**：[库模式测试](../../../packages/dsh-mobile-bridge/test/platform-skill-library.test.mjs)覆盖开关关闭不读用户根、软链根、拔盘与替换暂停、扫描分类、接管前不写不传、备份复核、落地与冲突、版本生成、新目录导入、删除待确认、批量缺失、离线、403、验签移除、审批与一次性令牌、`botHostGrants` 下仍同步。
- **Bot 与 App**：[节点测试](../../../packages/bot-runtime/test/managed-skills.test.mjs)、[握手测试](../../../packages/bot-runtime/test/transport-e2e.test.mjs)、[App 界面测试](../../../apps/mobile/test/ui.app-connections.test.mjs)和 [store 测试](../../../apps/mobile/test/skill-resources.store.test.mjs)覆盖状态行协商、缺项、无开关、不进目录和精简视图。
- **跨模块联调**：[P1-H 联调](../../../tools/bridge-probe/p1h-library.test.mjs)用真实 Gateway、两个库模式 Bridge 和节点请求覆盖接管、双向同步、冲突、删除确认、拔盘、修改种类与旧端混用。
- **未验证**：Windows Junction 与目录替换、真实用户根上的接管、在用 profile 热加载、在用 Gateway 部署、Android 真机。Bot 离线策略（确认结果 8）未改。

**A 步需要固定的接口细节**

1. [节点挑战](../../../packages/mobile-protocol/src/bot-node.ts)的请求和应答都限定 `/api/v1/bot-nodes/`。[Gateway 路由](../../../packages/gateway/src/platform-api.ts)按路径区分主机、手机和节点证明。保留下方通用路径作为逻辑操作名，传输分别使用 `/api/v1/bridge/resources/skills/`、`/api/v1/bot-nodes/resources/skills/`、`/api/v1/app/resources/skills/` 下的精确操作，管理台沿用登录、Origin 和 CSRF 检查，统一进入一套业务授权。节点只为自己的获准投影拉取和回报，主机另可提交本人选择的候选，发布及扩权须核实维护者。任何端侧证明都不直接授予维护权。拒绝身份混用，保留现有挑战规则。
2. `begin` 首次导入要声明归属和接管范围，服务端核实主体。清单以规范相对路径排序的记录数组表示，[规范 JSON](../../../packages/mobile-protocol/src/platform-sign.ts) 不接受路径作为对象键。区分清单摘要、传输包摘要、实装文件树摘要及本人预览的变更摘要。变更摘要涵盖候选、基线、依赖、授权差异、目标与策略修订。分块编码后连同信封须符合 [65,536 字节请求限制](../../../packages/mobile-protocol/src/platform.ts)。文件写入前预留上传记录，写完再在短事务复查授权和修订，禁止在同步事务内等待文件操作。
3. [主机与节点信任域](../../../packages/mobile-protocol/src/trust-keys.ts)分配不同签名用途。不可变发布证据与有期限的定向分发许可分开，后者绑定目标类型和 ID、账号范围、授权代次、动作、修订和摘要。每块下载重验当前计划。回退和下架也要重新授权。
4. `plan` 的 `sinceRevision` 表示该目标变更流的单调游标，与单个 Skill 的编辑修订分开。游标过旧则重新核对全量。`report` 需指向原分发记录、期望修订和版本，应用成功须匹配实装摘要。写请求按主体、方法、`operationId` 与规范参数摘要持久对账，异参拒绝，未知结果可查原操作。安装队列不得阻塞策略撤权。
5. [节点私有存储](../../../packages/bot-runtime/src/skill-store.ts)按账号与 slug 唯一，旧来源只有手工和 Obsidian。[公共扫描器](../../../packages/bot-runtime/src/skills.ts)会遍历 Markdown。受管包不能直接解压到公共目录或覆盖私有记录。先选定确切 `skillId`，再核执行端、依赖、可见性、连接状态和开关。禁用后不得回落同名公共项。旧 slug 开关迁移不可放宽授权。

## 主要功能场景&自测场景check_list(复杂功能必须)

- [ ] Windows 和 Mac 同基线分别编辑，后提交者看到基线、当前版、本机版，DSH 合并后由本人确认。
- [ ] 开启自动发布后新增脚本，仍停在待审。篡改一个字节、伪造目标、签名过期均保留上版。
- [ ] 共享副本跟踪上游，忽略一次更新不丢个人修改。重名主机只显示一项。
- [ ] 包下载中断、进程重启和安装回执丢失均能通过实装摘要复核，不重复安装。

个人技能库模式（全部在临时目录和独立库中先测）：

- [ ] 两个开关都关时，Bridge 不读用户根，Gateway 的审核、授权和目标行为不变，P1 回归与 P1-G 验收不改断言全部通过。
- [ ] 软链根和 Junction 根解析到真实目录。真实目录卸载、被替换或状态丢失时暂停，不上传、不删除、不建替代目录。
- [ ] 导入扫描只读，按技能列出原因类别。确认后备份校验通过才上传，不合格技能保持原样。
- [ ] A 电脑改 `SKILL.md` 不改版本号，Gateway 自动发布，B 电脑上线后补齐一次，回报不再触发上传。
- [ ] A、B 同基线同时改，先到者发布。后到者本地文件不被覆盖，标为冲突，三种选择后两份都能找回。
- [ ] 本地删单个目录后所有电脑删除，可恢复上架和回退。一次缺失达阈值时暂停并提示，不下发删除。
- [ ] Gateway 断网、超时、5xx、停机和离线重启时技能照常可用。403 只停止同步。只有验签通过的移除许可才删目录。
- [ ] 修改执行端生成新版本，仅电脑和 Bot 发起之间切换不生成新版本，两者都先预览。
- [ ] Bot 显示第三种技能的可用状态和缺少条件，没有开关，不能执行。旧 App 收不到这类行，旧节点收到的策略不变。
- [ ] 同步技能的删除、回退、改种类只在本人批准审批卡片后执行。审批策略为 `never`、没有应答方、模型自行调用或 Bot 会话发起时都不能执行。
- [ ] 旧 Gateway 搭配新 Bridge 时，同步技能提示不支持，现有上传与拉取不受影响。

## 接口文档

下表用 `/api/v1/resources/skills/{操作}` 表示逻辑操作。Gateway HTTPS `POST` 已接通[审核与签名分发](../../shared/protocol.md#审核与签名分发)和[生命周期操作](../../shared/protocol.md#生命周期操作)，实际路径按 [P1 实施顺序](#p1-实施顺序) 的身份前缀区分，沿用 [00](00-总体架构与产品设计.md) 的身份、分页和写入约定。控制台通过管理服务调用同一权限检查，主机只能以已登记身份操作自己的目标。包上传和下载使用有界分块，二进制不进入 Bot 提示词。

| 操作 | 输入 → 返回 | 关键条件 |
| --- | --- | --- |
| `list`、`diff` | `list(ownerKind?) → items`，`diff(skillId,fromId,toId) → files,scopeChanges` | 仅返回可见范围 |
| `begin` | `skillId?,newSkill?,totalBytes,bundleDigest → uploadId,maxChunkBytes,expiresAt` | 已有 ID 与新建声明二选一。新建声明含归属及纳管范围。核实主体、建议权限、配额与有效期 |
| `upload`、`candidate` | `upload(uploadId,offset,chunk,chunkDigest) → nextOffset`，`candidate(baseReleaseId?,uploadId,manifest,manifestDigest) → skillId,candidateId,state` | 沿用上传绑定的技能与主体，分块同偏移校验，最终核整包，旧基线转 `conflict` |
| `preview` | `action,change → changeDigest,diff,confirmationId,expiresAt` | 服务端复算完整变更。预览标识绑定本人和本次操作，预览本身不代表同意 |
| `review` | `candidateId,action=publish/reject,changeDigest,confirmationId? → releaseId?,state` | 仅有权维护者，本人确认时匹配预览并单次消费。自动发布由服务执行同一基线及风险校验 |
| `configure` | `skillId,grants,targets,publishMode,changeDigest,confirmationId? → revision` | 扩权须确认，普通使用者不能提升权限 |
| `fork`、`rollback` | `fork(skillId,releaseId) → skillId,baseReleaseId`，`rollback(skillId,releaseId,confirmationId) → revision` | 回退保留版本历史 |
| `remove`、`restore` | `skillId,mode=local/retire,targetId?,confirmationId → state` | 本机卸载与恢复必须指定目标且限本人，退役与恢复上架须维护权 |
| `track` | `skillId,upstreamReleaseId,decision=ignore/adopt,confirmationId → state,releaseId?` | 副本维护者，上游须仍可见。未修改的副本采用时快进 |
| `plan` | `targetId,sinceRevision,limit? → signedChanges,releases,nextRevision,resetRequired,hasMore` | 每条变更绑定 `deliveryId,skillId,desiredRevision,action,releaseId?`。删除动作无需版本包 |
| `download`、`report` | `download(deliveryId,releaseId,offset,length) → bytes,eof`，`report(deliveryId,desiredRevision,releaseId?,state,observedDigest?,error?) → revision` | 仅服务自身授权的目标。安装成功必填版本与实装摘要，错误脱敏 |
| `status` | `method,operationId → state,receipt?` | 限原主体，仍须当前可见。未知不可当作未执行 |

例：`candidate(baseReleaseId=r2,uploadId=u3,manifest=M3,manifestDigest=D3)` 在 `r2` 仍为当前版时返回待审核候选。若另一端已发布 `r4`，返回冲突候选，不更新期望版本。

**个人技能库模式的接口增量（拟定，待确认）。** 均为可选能力，名称为暂名。未协商时请求和响应形状与现在一致。

| 位置 | 增量 | 旧端 |
| --- | --- | --- |
| Gateway 主机通道 | 回显 `resources/library/v1` 后开放 `list`、`diff`、`preview`、`review`、`rollback`、`remove`、`restore` 和修改种类操作，沿用 `host-control` 挑战、操作号和 `status` 对账 | 旧 Gateway 返回 400 或 404 且不回显，Bridge 不再调用。旧 Bridge 不发这些请求 |
| 预览动作 | 新增修改种类：`change: {skillId, executors, botTargets}`，返回新版本号（仅执行端变化时）和目标增减 | 旧管理台、旧 App 不发此动作 |
| Gateway 节点通道 | 只读 `inventory(targetId) → items[{skillId, slug, name, version, hosts[{hostId, installed}]}]`，只含本节点获准发起的技能 | 旧 Gateway 返回 404，节点把状态显示为未知 |
| App ↔ 节点 | `bot/v1/managed-skills-dispatch`。列表项新增可选 `mode: "dispatch"`、`missing: ("connector" \| "dsh-host" \| "not-installed")[]`、`hosts` | 未协商时不返回这类行，旧 App 列表不变 |
| protocol 包工具 | 导出按文件打包的函数，供 Gateway 改写清单后重新打包 | 不改线格式 |

例：`kind(skillId=s1, executors=[dsh], botTargets=[{botId:b1, spaceId:sp1}])` 把 `cw-bugfix` 设为 Bot 发起、电脑执行，只改目标，不生成版本。边界：对含 `scripts/` 的技能请求 `executors=[bot]`，预览返回 `permission/denied`，不生成候选。
