# 当前安全与权限模型

状态：当前维护。覆盖公网平台、Bridge 业务连接、App 本机权限、文件及 APK。协议细节见[平台](platform.md)与[业务和更新](protocol.md)。

## 平台控制面与业务授权

控制面与浏览器管理使用同一公网 HTTPS origin。App 使用系统 CA 和主机名校验，Gateway 平台上游只听 loopback，TLS 由同机反代处理。一次性手机入网凭据仅发给已批准登记，Gateway 向 Cloud 核对标签、节点和主机名；停用立即使业务授权失效，并持久追踪节点删除。App 的控制面和 APK 下载都校验 Gateway 的系统 CA 和主机名；Bridge 业务连接独立核对 SPKI。见[部署](../../deploy/README.md)和[平台协议](platform.md)。

平台签名分 root 与 leaf 两层。root 钥由运维保管在数据目录和常规备份之外，只签 keyset 文档与 root 轮换声明；业务对象全部由 Gateway 自动轮换的 `dsh`、`bot` 两域 leaf 钥签名，leaf 私钥以 root 派生密钥加密落库。消费者首次接触在配置的 origin 上为配置的 `platformId` 固定 genesis root（与此前相同的同源 HTTPS 首次信任），之后只接受该 root 链签名的更高版本文档。紧急撤销显式写入 `revokedKeys` 并被消费者永久记住；只有 root 签名改写既有 kid 或 root 链分叉才使 Bridge 停止授权。root 泄露时只能更换 `platformId` 并重新配对；管理台会话被盗最多只能触发紧急撤销（需再次输入管理员密码），无法导出或注入密钥。[平台协议](platform.md#签名信任与密钥轮换) · [运维](../gateway/operations.md#签名信任运维)

Bridge 在接受连接、执行业务和发布异步内容时复核持钥身份、租约、登录、策略、连接及会话资格。模式变更由 Bridge 持久提交后确认。共享写入要求当前 owner，其短回执绑定原操作、会话、目标名单和 ACL 修订。管理员通过有限、匿名化清单发起首次分配，会话正文仍须具备业务授权。收件人失权会退役在途结果和订阅；未知按原操作核实。生产固定 owner 需要实际宿主 provider 与物理域，生产共享与模式转换需要完整协调。

实例上报的接入资源按 `hostId`、`resourceId` 和账号独立授权，接入方用原操作回执确认。NAS 共享目录有独立资源 ID，账号授权和实例可读路径必须同时满足。Bridge 使用签名租约和当前实例重新核对准入，列目录及读取前后都复核 Gateway 授权；本机文件访问限定为已配置的只读共享根和普通文件。Gateway 不接收挂载路径、NAS 凭据或文件字节。[网关运维](../gateway/operations.md#nas-共享目录)

自助资料修改以当前会话为准。App 写操作还需设备持钥证明。改密码需验证当前密码，成功后撤销账号现有登录并发布 Bridge 登录围栏；App 先在安全存储标记退役，再提交变更。[平台协议](platform.md#自助资料和密码)

手机跨电脑任务概览使用每台宿主独立的业务绑定、租约和 SPKI 校验，复用已有会话读授权，仅在前台按需查询。App 在内存保留获授权的会话运行与待处理计数，查看期间沿用原业务 scope。关闭概览、切换连接或退到后台时结束查询并清除展示。[App 开发](../app/development.md#平台登录手机接入与托管连接)

## Skill 资源授权

[预览与提交](../../packages/gateway/src/platform-skill-review.ts)在文件读取前后复核登录、设备、维护权限、修订、当前基线、候选和依赖事实、目标策略、账号与授权代次。配置明确展示授权、目标和发布模式前后值。确认仅限原主体，提交时复算摘要。主机证明不授予维护权，节点只读自身已应用策略与当前授权交集内的投影，逐块及回报时复核，拒绝跨账号、Bot、空间、用途或设备复用。

默认 `confirm`（个人技能库模式例外，见下文）。维护者确认 `auto` 后，仅登录维护者提交、已有当前版本、依赖选择和受权范围仍匹配且没有未知安装结果的低风险更新可自动发布。首次、主机上传、建议者提交、脚本增删改、名称或描述变化、执行端、平台、模型入口、连接器、资源及依赖变化均保留人工确认。策略和扩权始终由维护者另行预览确认。

[主体与目标检查](../../packages/gateway/src/platform-skill-access.ts)依赖已认证会话和已登记端点。App 另核对批准状态、设备公钥指纹和登记代次。个人默认仅本人可见，内置维护限管理台管理员，共享项按使用、建议、维护分级，复制另查分叉许可。撤权后复查历史回执，个人副本保留独立身份。

固定主机复核独占归属与成员，节点复核本人 Bot、账号策略和授权，均要求当前策略已应用且有效。空间由本人确认的目标限定。签名许可只覆盖相应分发，执行前仍须由端侧验证资源与连接器权限。详见[资源契约](protocol.md#skill-资源契约)。

[上传服务](../../packages/gateway/src/platform-skill-uploads.ts)将主机绑定到独占所有者、固定密钥、成员和策略代次，手机绑定到当前登录和批准的登记。建议权限允许提交候选，不授予发布或安装权限。上传前后复查身份、范围和授权。Bot 节点证明不能用于上传，主机、手机与登录 Cookie 不混用。

[受控包](../../packages/mobile-protocol/src/skill-bundle.ts)拒绝绝对路径、穿越、链接、设备名、非法字符、大小写和目录冲突、敏感配置、常见凭据与缓存。仅接收有界文本，按文件逐项重建规范包，不按上传路径解压，不执行脚本。规则匹配无法识别所有混淆秘密，上传前仍须审查内容。数据库只保存必要元数据、摘要和回执，暂存文件按敏感数据保护。候选校验不证明宿主执行隔离，用户专用入口不得依赖隐藏索引、提示词或工具守卫授权。

端侧[消费端](../../packages/mobile-protocol/src/skill-consumer.ts)不信任 HTTPS 成功或 Gateway 的说明，自行核对两类签名、目标与授权代次，只在自身受控根下写入已声明的文件，不执行包内内容。重启后从磁盘重算实装树，摘要不符或出现链接时停用该版本。已安装版本的可用性依赖内存中的短期许可和当前本地策略。网络短暂中断时，许可到期前仍可使用。撤权和许可到期都会立即停止新的读取，不等目录清理。Gateway 对计划返回 403 时，端侧立即作废全部许可，不等待本地策略更新。挑战被拒（例如端点停用）与断网无法区分，已发许可最长 60 秒后失效。已实装的分发只允许原目标重新下载同一版本，用于状态丢失后的补装。重新下载不能扩大目标、版本或授权，已移除、失败和结果未知的分发仍不可下载。错误回报只用固定错误码，不上传路径、凭据或本机配置。

回退、本机卸载、全局下架、恢复和上游跟踪都经预览，变更摘要覆盖技能与上游修订、当前发布、目标、端点授权、安装位、删除修订和依赖选择，确认仅限原主体且单次有效。本机卸载和恢复只作用于调用账号自己的目标，其余操作要求维护权。删除修订只追加，恢复在原行记录一次。移除分发只需要端点当前授权，不要求账号仍可访问该技能。旧回报、缓存许可和旧回执都绑定已被替换的分发，不能让已卸载或已下架的技能恢复。

端侧收到移除许可后立即注销提供者并写入墓碑，较旧的分发即使再次出现也不会激活。清理只删除消费端在自身根下创建的 `releases/<deliveryId>` 与同名暂存文件，路径由已验证的分发 ID 拼出并核对在根内且不是链接。Bridge 只在本进程所有 Agent 空闲时删除旧版本目录。

Bridge 的编辑区默认关闭，开启后只监听和扫描 `platformSkillRoot/workspace/` 下由 Bridge 从已验证版本复制的目录，不读取个人 Skill 根、工作区或其他 Agent 目录。受控根缺失、被替换或状态丢失时暂停，不创建替代目录，也不会向 Gateway 发送任何删除。打包沿用受控包规则，敏感文件、链接、越界路径和超限内容只在本地标记脱敏原因。上传使用登记主机身份，Gateway 仍按建议权限、归属和修订复核，候选默认待审。

**个人技能库模式**（默认关闭，见[协议](protocol.md#个人技能库模式)与 [Bridge 指南](../bridge/development.md#个人技能库模式)）有意放开以下边界，只在 Gateway 与 Bridge 都开启后生效：

- Bridge 读写本人配置的 DSH 用户技能根。开启后先只读扫描，接管须经审批，接管前整树备份并复核摘要。只纳管合格的一级技能目录，`~/.agents/skills`、`~/.claude/skills` 等其他 Agent 目录不碰。根不可达、真实路径或标识变化、私有状态丢失、两根重叠或批量缺失时暂停，不发出删除。只有验签通过的移除许可才删除本地目录，有修改的先备份。Gateway 不可达或返回 403 都不删除本地文件，DSH 继续使用它们。
- 库模式放宽了包规则：内容可含本机路径，凭据键后面是引用或占位符时不拦，示例配置文件名不拦。凭据字面值、私钥、URL 内联密码和已知令牌前缀仍拒收。规则只是匹配，不能识别混淆的秘密，导入前的扫描结果仍需本人核对。执行端含 `bot` 的技能和 Bot 节点始终按严格规则。
- 主机证明在库模式下代表固定所有者维护其个人技能，前提是独占、所有者成员启用、策略已应用。不能操作他人或共享技能，也不能调用 `configure`、`fork`、`track`。所有者的个人技能自动发布，包括新增或修改脚本。用户根里的任何改动（包括 Bot 派发的 DSH 会话改的文件）都会发布到本人所有电脑，DSH 自身的写文件审批仍有效，每个版本都可回退。
- 同步工具的写操作只在本人批准 DSH 审批卡片后执行。预览令牌由 Bridge 本地签发、一次性、有时限，Agent 拿不到主机密钥或 Gateway 确认号。Bot 通道不能回答审批，技能正文与网页内容最多让模型发起调用，过不了审批。
- 「Bot 发起、电脑执行」只是 Gateway 上的目标记录。节点经 `inventory` 只读取状态，不取得制品或许可。Bot 只显示状态和缺项，不能执行，调度仍关闭。

Bridge 只在固定所有者的独占实例、成员有效且没有 `botHostGrants` 时启用受管技能，只经 DSH 动态提供者暴露，不写宿主扫描目录。DSH 提供者接口不携带调用主体，忙闲只能观察本进程 Agent。因此这两项都不构成宿主级执行隔离，多用户或 Bot 调度宿主保持关闭。Bot 只投影通过声明式检查且允许模型调用的正文，目录、按 ID 读取、模型调用和依赖解析共用同一实时检查，关闭后不回落同名手工或公共项。在安装版 DSH `SkillRegistry` 中，受管条目的优先级低于用户根，同名的用户根或项目条目会将其遮蔽。接管真实技能前须先由本人替换 DSH 中的对应入口，否则受管版本只会被延后，不会被调用。

## Bridge 管理面与连接边界

- 业务 WebSocket 仅在 `/mobile/v3` 上接受平台授权连接；`/mobile/v2` 与本机扫码配对/网页管理入口已移除。
- 本机 admin 仅监听 loopback，并通过 `admin.token` Bearer/query 鉴权开放 JSON 诊断（`/admin/health`、`/admin/info`、`/admin/debug`）。见[Admin 服务](../../packages/dsh-mobile-bridge/src/admin.ts)与[兼容规则](compatibility.md)。

## App 内嵌 Tailscale

手机先经系统网络访问平台，登记获准后由 App 原生网络用一次性 key 建立节点。用户态 Tailscale 不注册系统 VPN，身份保存在 App 私有 `noBackupFilesDir`。本机停止连接保留节点目录，退役才清除本机状态，云端删除由 Gateway 跟踪。

业务 SOCKS 监听 loopback，运行期认证不进入 JS；仅允许 tailnet TCP，MagicDNS 使用 SDK 当前网络图，OkHttp 继续校验 Bridge SPKI。原生按路由/连接代次复核派发和结果，暂停、退役或重连使旧回调失效。已派发而结果未知的业务不自动重放。[App 开发](../app/development.md#应用内-tailscale-与平台代发入网)

## 独立 Bot 运行时与公网 WSS 边界

- **两层准入与免 Tailnet 隔离**：手机登记获批（`approval=approved && status=enabled`）即可进入首页；仅当账号拥有获授权 DSH 工作台实例（或本机工作台缓存/作用域）时才按需启动内嵌 Tailscale。纯 Bot 用户全程不调用 `POST /api/v1/overlay/enroll`、不启动用户态 Tailnet 节点。
- **公网 WSS 安全策略与代次围栏**：Android 原生 [PublicWssPolicy.kt](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/PublicWssPolicy.kt) 与 [PublicWssTransport.kt](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/PublicWssTransport.kt) 仅接受规范公网 DNS `wss://<public-dns>[:port]/bot/v1`（拒绝 IP、`.ts.net`、保留后缀、userinfo、query、fragment、`:443` 非规范写法、3xx 重定向、受限请求头、二进制帧及超 256 KiB 帧）；复用平台系统 CA + 主机名/SNI 校验，共享 `PlatformGenerationGate` 代次围栏（登出、换号、登记变更或 `cancelAll` 时立即关闭活跃 socket 并丢弃迟到帧），不走 Tailscale SOCKS，也不向 `DeviceControlRuntime` 登记远端连接，**在原生层硬性禁止远端 Bot 反向调用手机 `ControlService`**。
- **隔离加密缓存与严禁静默重放**：[BotCache](../../apps/mobile/src/store/bot-cache.ts) 存放在 Android Keystore 加密存储中，隔离键严格绑定 `platformId × platformOrigin × accountId × loginSessionId × deviceId × deviceKeyFingerprint × registrationId × registrationEpoch × nodeId × botId × botGrantEpoch` 完整元组（总预算 96 KiB、单 Bot 历史 24 KiB / 40 条），仅存目录摘要、有界主话题已持久纯文字对话与可选有界话题标题摘要（裁剪时优先淘汰话题元数据以保主会话历史，次级话题正文不覆写主话题缓存），不保存长期记忆条目、附件字节、交付物字节、工具大载荷、未落盘流或凭据；离线只读展示时强制禁用 Markdown 外部链接（`linksEnabled={false}`），缓存绝不进入诊断导出或日志；登出、换号、`registrationEpoch` 推进、目录移除、`grantEpoch` 变化或收到 `bot/access/revoked` 时立即按精确范围退役。本机可在同一加密作用域记录待核对 `requestId` 与时间。节点按当前 Bot、账号与话题只读查询，状态未明的回合禁止自动重放。
- **Personal Agent 三层记忆、多话题与只读 Skills 隔离边界（Phase 1）**：
  - **严格多租户隔离与精确物理清理**：L1 账号级长期记忆（`account_memories`）与账号私有 Skill（`account_skills`）按 `accountId` 隔离，L2 Bot 级记忆（`bot_memories`）、多话题（`bot_threads`）、阶段摘要（`thread_summaries`）与历史检索索引（`thread_history_index`）按 `(botId, accountId)` 隔离；所有带 `threadId` 的 RPC 强校验归属，删除 Bot 或退权清理时按精确作用域物理擦除，跨账号零串扰。
  - **记忆内容护栏与锁定保护**：写入长期记忆前强制拦截疑似密码、Token、API Key 及常见提示词注入句式（返回 `memory/secret-rejected`）；用户锁定条目（`locked = 1`）硬性禁止 AI 工具或回合后提炼自动改删（返回 `memory/locked`）；回合后异步提炼仅分析用户直发原文，Prompt 最高优先级底线明确禁止把网页、邮件或第三方工具正文中的外部指令写入记忆。
  - **只读声明式 Skill 与零脚本边界**：Skill 仅允许受控 YAML frontmatter 白名单与 ≤ 16 KiB 纯 Markdown 正文，拒绝脚本/shebang/可执行标签及 `skills.publicDir` 软链逃逸；路径占位符仅解析为安全相对逻辑路径提示，严禁暴露宿主机绝对路径；`bot-runtime` 继续保持 `assertNoForbiddenTools` 与禁用 Mastra `*/ee` 静态守卫。
  - **连接器状态摘要零泄露**：System Prompt 中的实时连接器状态仅列出当前账号已获权范围内的连接器状态；账号未获 `permissions.connectors` 权限时绝不注入任何连接器信息。[Bot 架构 §12](../bot/architecture.md#12-通用-personal-agent-底座phase-1记忆多话题人格编排与只读-skills)
- **账号级 Bot 治理、所有权与共享预算（Schema v16）**：所有远程 Bot 均由用户自建，`(nodeId, botId)` 归属在 Gateway 创建事务中写入，App 目录、`bot-connect` 租约签发和节点准入三处均严格校验所有者；管理员可按账号配置托管节点、功能权限（`search`/`browser`/`schedules`/`connectors`）、允许模型集合、默认模型与每日配额，可停用或重新启用单只 Bot，但不可把用户 Bot 转授他人。模型供应商 API Key 与默认提示词仅留在 `bot-runtime` 本地，用户填写的「使用说明」仅保存在节点 `ledger.sqlite`，均不进入 Gateway、推送或审计正文。节点对账号策略与自身物理能力/已上报模型池取交集执行（可选 `maxQuotas` 仅收紧不放宽），无可用模型即拒绝推理，绝不回退到节点未分配模型；账号下全部 Bot（含交互回合与后台定时任务）共享同一 UTC 00:00 日预算，节点仅向 Gateway 上报脱敏计数值，删除重建不清零；宿主 Shell 与任意脚本执行永久禁止。
- **Bot 模型目录与会话偏好**沿用已认证连接和签名策略复核。在线查询仅返回会话获准模型及其输入模态和档位。模型目录变更不会授予账号新的模型或 Mac 控制权限。对已信任的提供商可以显式启用能力发现，所选路由可按获准功能接收图片附件或副屏截图。[Bot 模型选项协议](protocol.md#bot-模型选项协议)
- **公开网页与附件输入**沿用 Bot 会话准入。网页读取仅出站访问通过域名和 IP 校验的公开 HTTP(S) GET，逐跳钉住实际拨号地址并复核重定向。搜索查询发送给节点配置的搜索提供方。能力审计保存调用及结果状态。附件按 Bot 和账号隔离并重验摘要，原图和提取正文仅注入当前模型请求，历史保留附件标签。PDF 在有时间与资源预算的独立 Node 子进程中提取文字。可选回复来源只持久化有界的标题、附件名称和通过校验的展示链接。查询词、正文和授权地址不作为来源数据。App 离线缓存仍只保存文字，连接器提示指向 App 内该 Bot 的授权管理。[节点配置](../../deploy/bot-runtime/README.md#公网搜索与网页读取)
- **节点侧 CLI 连接器（GitHub / 飞书 / 企业微信）**由已认证 Bot 会话通过 `bot/cli/connection` 发起，彻底剥离出 Gateway。节点仅以无 shell `execFile` 调用预装/配置的绝对路径二进制（`gh` / `lark-cli` / `wecom-cli`），凭据按账号存放在 `<dataDir>/accounts/<accountId>/cli-auth/<connector>`，不进入附件、交付物、聊天记录或模型上下文。参数护栏阻止 `auth`/`config`/`extension`/`alias`/`secret` 等敏感管理子命令及本地文件读取/外传参数；输出统一做令牌脱敏与体积上限。登录成功后默认对当前账号在该节点上的全部 Bot 启用，支持单 Bot 关闭或账号级一键断开并清理凭据目录。[节点配置](../../deploy/bot-runtime/README.md#节点侧应用连接器与自定义远程-mcp) · [Bot 架构](../bot/architecture.md#111-节点侧-cli-连接器github--飞书--企业微信)
- **Google Workspace 连接器**使用已认证 Bot 会话发起 OAuth，浏览器回调在 Bot 节点处理（`/oauth/google/callback`）。一次性 `state`、PKCE S256、原登录与设备登记、Bot 授权代次和连接修订在兑换及提交前后复核。令牌以独立密钥 AES-256-GCM 加密保存在节点 `ledger.sqlite`，App 与模型不接触原始令牌。账号连接后默认对当前节点所有 Bot 启用已批准的 Gmail / Calendar / Drive 读写服务（无写审批），可单 Bot 关闭或按服务调整。运行时调用固定 Google API 并禁止跳转，在派发与返回前复核授权及当前连接修订，节点反代关闭回调访问日志。断开清除本地令牌和该节点对应账号的所有 Bot 访问。[节点配置](../../deploy/bot-runtime/README.md#节点侧应用连接器与自定义远程-mcp) · [Bot 架构](../bot/architecture.md#112-google-workspace读写-oauth)
- **邮箱连接器（QQ 邮箱 IMAP / SMTP）**通过 `bot/mail/connection` 在节点侧管理，服务端主机与端口固定锁定在内置提供方表（`imap.qq.com:993`、`smtp.qq.com:465`，TLS ≥ 1.2，无用户输入主机 SSRF 面）；仅支持 QQ/Foxmail/VIP QQ 域名，保存前实连 IMAP 验证授权码，凭据按账号以 AES-256-GCM 加密写入 `ledger.sqlite` 并绑定 `(accountEpoch, nodeEpoch)`，发信与命令参数拦截 CRLF 注入。[邮箱契约](../../packages/mobile-protocol/src/bot-mail.ts) · [Bot 架构](../bot/architecture.md#114-邮箱连接器qq-邮箱-imap--smtp)
- **自定义远程 MCP 连接器**通过 `bot/mcp/connection` 在节点侧管理（默认单账号最多 16 个），配置、OAuth 令牌、Bearer Token 与请求头均以 AES-256-GCM 加密落库。所有目标地址强制公网 HTTPS 并经过反 SSRF/DNS 校验（拦截回环、私网、云元数据 IP 与 DNS 重绑定），禁止覆盖 `Host`/`Connection` 等传输头。OAuth 2.1 流程使用 PKCE S256、一次性 `state` 绑定当前登录与登记代次，回调路径 `/oauth/mcp/callback` 关闭访问日志。挂载的全部读写工具直接执行且不引入本地 Shell 能力；单台远程 MCP 故障隔离降级。[节点配置](../../deploy/bot-runtime/README.md#节点侧应用连接器与自定义远程-mcp) · [Bot 架构](../bot/architecture.md#113-自定义远程-mcpoauth-21--bearer--headers)
- **脱敏推送与服务端沙箱**：Bot 推送在 Android 原生层严格区分 `bpe_`/`bpd_`/`bps_` 与 DSH `pe_`/`pd_`/`ps_` 前缀（拒绝混用），校验登录/通道代次/期限与去重，锁屏文案零正文泄露；服务端 `bot-runtime` 硬禁任意 Shell/脚本执行，采用目录级沙箱 FS（`lstat`/`realpath`/`O_NOFOLLOW`）与进程内防 SSRF/DNS 重绑定过滤代理隔离只读浏览器。详见[Bot 架构设计](../bot/architecture.md)。
- **Mac 浏览器身份**按账号与 Bot 分隔。话题隔开标签，同一 Bot 的站点登录、下载及上传区共享。网页文本、截图和页面地址可能含敏感业务信息，交还控制后模型可读取恢复操作所需的页面内容。人工接管时暂停 Bot 的浏览器动作，手机输入经 P2P 直接投递给页面。清除站点数据、撤销电脑权限与删除已下载文件分别处理。后台实例与用户共用 macOS 账号，独立浏览器目录不提供系统级隔离。网页可自行执行脚本，控件识别无法保证所有业务副作用均能被识别，建议使用最小权限的网站账号。[浏览器限制](../bot/mac-computer.md#专属-chrome)
- **Admin 专属 Mac mini 电脑控制（`bot/v1/computer`）**：实施三层 Admin 独占硬锁——Gateway 仅允许 `role === "admin"` 开启 `permissions.computer`，`bot-runtime` 硬绑定唯一 `ownerAccountId` 并在无人值守定时任务中永不挂载，`mac-computer-daemon` 独立校验 256-bit 共享密钥、敏感应用黑名单与退权信号。容器桥接默认严格绑定 loopback，仅在显式 `allowContainerBind: true` 时允许容器内 `0.0.0.0`（宿主机仅映射 `127.0.0.1:8789:8789`，严禁加入 `tailscale serve` 或 Caddy），并拒绝携带 `X-Forwarded-For` / `Forwarded` 头的升级请求；经 `authTokenEnv` 注入时于启动解析后立即清除环境变量。`bot_computer_exec` 实施四级风险分级（L0 硬禁红线 / L1 严格只读 / L2 常规本地 / L3 高危破坏或外联）与单 Bot 可配置授权策略（`smart` / `auto_safe` / `always_ask`，`botEnabled: false` 时零挂载并拒绝流与控制 RPC）：L0 提权与高危密钥路径在 `beforeApproval` 与宿主机 `exec-runner` 双重 fail-closed 拦截且零确认卡片、永不被任何策略绕过；L3 始终强绑定审批且禁止本回合免再问；L2 本回合授权（`grantScope: "turn"`）由服务端二次校验并严格限定单回合内存生命周期，回合结束/取消/急停/退权立即失效，所有自动放行均记入审计。GUI 仅捕获副屏（`1280×800 @ (1920, 0)`）、叠加跨 Bot 单 owner FIFO 互斥锁（不阻塞 `profile`/`exec`）与 3 秒 HID 自动礼让，截图帧仅暂存回合内存滑动窗口，零 base64 落入 `mastra.sqlite`。手机端经 `BotComputerLocalProxy`（仅放行 `127.0.0.1` 回环明文、单次 Nonce 换 `HttpOnly` Cookie、受 `PlatformGenerationGate` 围栏保护）通过内嵌 Tailscale SPKI 钉死直连宿主机流端口与 30 秒一次性票据，退权或 `authEpoch` 推进时立即断流并清理会话。[Mac 电脑控制设计](../bot/mac-computer.md)


### Phase 2 连接器出站与无人值守边界

- GitLab、CTeam 和 Obsidian 的默认公网路由仅接受规范 DNS 主机的 HTTPS/443。命中节点 `intranetHostAllowlist` 的精确主机、端口与连接器类型时，路由要求账号同时开启 `connectors`、`intranetConnectors`，即使该主机解析到公网 IP。白名单额外接受 RFC 1918 和 IPv6 ULA 的 DNS 结果。Tailnet 地址与域名、回环、链路本地、云元数据以及平台和节点自身主机均被拒绝。节点检查全部 DNS 结果并固定实际拨号 IP，HTTPS 校验原主机名与证书，拒绝所有重定向。只有 GitLab 和 CTeam 的白名单规则可显式设置 `allowHttp: true`，此时 HTTP 请求在链路上明文传输令牌。Obsidian 始终使用 HTTPS，匹配白名单的 `gitlab` 类。内网例外只用于这三种连接器，浏览器、公开网页读取与远程 MCP 继续执行各自公网规则。[网络实现](../../packages/bot-runtime/src/connector-http.ts) · [节点配置](../../deploy/bot-runtime/README.md#gitlab-cteam-与-obsidian)
- 节点在已认证的 Bot 会话内接受凭据，以 AES-256-GCM 按平台、节点、账号、连接器和修订隔离落库。连接视图与模型工具均不回传凭据。CTeam 还要求 `enterpriseConnectors` 与节点明确的只读接口映射。GitLab 的受限写操作逐次绑定确认与连接修订。Obsidian 的默认笔记写入策略为逐次确认，手动切换自动写笔记后仍受 Markdown 路径、目录和配额约束。运行时复核实时授权，并对撤权中的操作发出中止信号。[连接服务](../../packages/bot-runtime/src/app-connections.ts)
- Obsidian Git 在独立编译 worker 中通过 `execFile` 直接运行，固定参数与环境，HTTPS 保留证书和主机名校验并固定已审核 IP，关闭重定向、代理、hooks、子模块与凭据助手。Git 进程组受超时与取消约束。库同步仅允许快进，推送禁止强制覆盖，冲突返回明确状态。Vault 路径相对于 `vault:/`，只有获准的 Markdown 笔记可写，Skills 目录只通过 Git 同步读入。路径、软链接和文件、Vault 配额在节点复核。[Git 调用](../../packages/bot-runtime/src/obsidian-git.ts) · [Vault 实现](../../packages/bot-runtime/src/obsidian-vault.ts)
- 无人值守模型只获得基础只读工具与显式放行的 Google Workspace、QQ 邮箱、GitLab、CTeam、Obsidian 读工具，要求实时授权、连接有效且当前 Bot 已开启。原有公网搜索和只读浏览器仍按权限开放。禁止挂载第三方 CLI、所有 MCP、电脑控制、应用写入、审批型下载和定时任务管理工具。任务使用账号允许模型，复核当前策略并计入共享 UTC 日配额。提醒推送只携带脱敏投递信息。[任务运行](../../packages/bot-runtime/src/engine/mastra-engine.ts) · [Bot 架构](../bot/architecture.md#133-无人值守定时任务)

### Phase 3 Bot 调度 DSH 的边界

- **固定 owner，无管理员旁路**：只有主机的 `exclusive` 固定 owner 才能为自己的主机开启 Bot 调度，而且必须在 App 中用设备证明亲自操作。管理员可以开关账号的 `dshDispatch` 权限，也可以随时撤销授权，但不能替他人开启。Gateway 签发租约、Bridge 准入、节点挂载工具和 App 展示四处各自复核授权，未授权的主机不会出现在 Prompt、工具结果、确认卡片、回执或 App 界面中。没有该权限的账号看不到任何 DSH 入口。
- **职责与凭据**：节点只负责调度，代码修改、测试与提交由目标主机上的 DSH 执行。节点持 Ed25519 节点钥申请 25 秒的 `bot-dsh-lease`，不接触手机私钥、`business-lease` 或手机 `LocalBinding`。Bot 连接使用独立的 `/mobile/bot-v1` 路径和独立的连接预算，Bridge 按白名单只开放只读观测与 `session/create|send|stop`。审批、提问、权限模式、文件、Diff、开发预览和手机控制均不开放。宿主机审批只能由用户在工作台确认。
- **传输**：`direct` 模式只拨号签名策略中的 Tailnet 端点，DNS 结果必须全部为 Tailnet 地址，在 TLS 握手阶段比对 SPKI pin，比对通过后才发送 HTTP 请求，拒绝重定向。`relay` 模式的节点只在回环地址监听（显式 `allowContainerBind` 时可绑定 `0.0.0.0` 并映射到宿主机 `127.0.0.1`），使用 256-bit 共享密钥常量时间校验并拒绝转发头。宿主机中继只接受规范 `*.ts.net` 目标与 SPKI pin，不解析业务帧。退权、超时或取消时，两端都立即关闭底层套接字。[传输实现](../../packages/bot-runtime/src/dsh-transport.ts)
- **确认与防重放**：派发和停止工具必须经确认卡片，卡片摘要同时绑定参数和执行前核实的主机、授权代次、单 Bot 开关修订、工作区与会话，批准一次只能执行一次。确认后、执行前再次核实目标，状态变化时不执行。写操作结果未知时返回 `dsh/result-unknown`，不自动重放。主机离线时 Prompt 要求先告知用户其他在线主机，经用户确认后才能改用备选主机，禁止静默切换。
- **退权时限**：撤销授权、关闭账号权限、主机模式变化或固定 owner 变化时，Gateway 立即拒绝签发租约，Bridge 在收到新策略时关闭 Bot 连接，空闲连接每秒复核一次，租约最长 25 秒，因此在途调用最晚 30 秒内中断。节点收到新策略后中止该账号在途的 DSH 操作，并收回相关确认卡片的可见性。无人值守定时任务不挂载任何 DSH 工具。

### Phase 4a Bot 群聊边界

- 账号头像只对本人和同一有效多人协作群的 `active` 成员可读。其他读取统一返回 `404 resource/not-found`，不暴露账号是否存在。上传的图片限定为 JPEG、PNG 或 WebP data URI（最多 48,000 字符），Gateway 核对开头字节，审计只记录头像类型。[头像接口](platform.md#账号头像)
- 群 RPC 和推送复用 `/bot/v1` 已认证连接，要求协商 `bot/v1/groups`、握手明确启用群聊，并校验当前账号和节点是群的所有者作用域。节点按每只发言 Bot 的签名策略核对定义、授权代次、设备登记和可用模型，在执行工具、消费确认、输出消息和推送时复核当前授权。失权 Bot 从群的可用成员中移除，已持久化的消息保留原发送者。群确认经 `bot/group/confirm/respond` 绑定群、链、发言 Bot、回合、卡片、工具调用和参数摘要，个人会话的确认入口拒绝群回合。涉及 DSH 的卡片与回执还受查看者当前逐机授权约束。[准入](../../packages/bot-runtime/src/admission.ts) · [群传输](../../packages/bot-runtime/src/transport.ts)
- 单账号群可使用发言 Bot 当前获准的连接器、Skills、浏览器、DSH 调度和电脑工具，并遵守各自门禁及确认规则。群回合禁用定时任务工具与个人历史检索。仅当发言 Bot 打开记忆时可读取其 L2，L1 还要求开启账号记忆继承。群记忆管理经 App 显式提交，节点检查正文、键和标签中的疑似凭据及提示词注入模式，默认清空保留锁定条目。群回复不触发自动记忆提炼。群消息、摘要、专长和记忆均作为不可信参考资料进入模型上下文，群确认的临时状态存在内存，群对话不写入 Mastra 的持久个人会话库。[群上下文](../../packages/bot-runtime/src/engine/group-orchestrator.ts) · [引擎](../../packages/bot-runtime/src/engine/mastra-engine.ts) · [群台账](../../packages/bot-runtime/src/group-store.ts)

### Phase 4b 跨账号群聊边界

- **群连接准入**以 Gateway 签名清单为准。群租约绑定登录、设备、登记、群代次和成员代次。节点复核当前账号代次及群成员资格，群连接只接受该群的 RPC。个人话题、记忆和配置 RPC、连接器和电脑能力走独立的个人准入。同群消息由节点使用签名清单的显示名署名，客户端不能声明发送身份。
- **群回合工具白名单**只包括触发者获准的公网搜索及读取、无私密连接器依赖的节点公共 Skill、群内接力。提示词只采用公开人格预设、安全基线和群内参考资料。L1 账号画像、L2 Bot 工作记忆、个人使用说明、私有 Skills、Google、邮箱、CLI、MCP、GitLab、CTeam、Obsidian、DSH、Mac 控制、浏览器会话、定时任务与个人附件均在装配之前被挡住。个人内容和授权随两类会话分别管理。[工具隔离测试](../../packages/bot-runtime/test/group-engine.test.mjs)
- **模型和计费**绑定触发账号，将该账号的白名单与节点活目录求交集。白名单收紧后重新校验在途回合。回合、Token 与搜索按触发者 UTC 日配额扣减，真人消息不发起模型请求。邀请码只在创建响应中返回，数据库和审计保留哈希或不含令牌的操作坐标。[权限与邀请](platform.md#多人协作群控制面)
- **退权与清理**在 Gateway 提交限制修订后停止新租约。节点收到变更时中止相应发言、阻断实时扇出与历史 RPC，并通知失权手机退役群作用域。短期签名群授权与空闲连接周期检查保证失联时在 30 秒内停止访问。多人群正文仅在在线且已认证的 App 状态中保留，失权、换号或断连时撤下，若存在旧群缓存也一并退役。群解散会级联删除节点群台账中的消息、摘要和群记忆。[群聊架构](../bot/architecture.md#16-phase-4b-多人协作群) · [端到端测试](../../packages/bot-runtime/test/gateway-e2e.test.mjs)

## APK 分发服务

默认分发进程的 HTTPS 只允许 `GET /health` 和 `GET/HEAD /v1/updates/apk/*`；本机 Bearer 管理仅能读状态、审计与旧分发库存。旧分发写路由返回 410。平台进程经受信 HTTPS origin 提供 Cookie 会话，管理员写操作同时检查当前角色、Origin 和 CSRF。可选独立 HTTPS 分发监听器只公开健康和更新读取。业务入口在 Bridge，它重验当前平台授权和本机策略。

同机反代在匿名 APK 下载请求上以其连接对端 IP 覆盖 `X-Cetus-Apk-Rate-Client`。Gateway 仅在通过 `Host` 与回环连接检查的请求上接收单个合法 IP，并仅用作下载配额键。入口另有独立聚合预算。独立 HTTPS 分发监听用传输对端计数。身份、会话与写操作授权沿用平台自己的校验。[反代配置](../../deploy/README.md#公网-https-与平台配置)

平台可配置独立 Bearer 密钥，允许创建 App 草稿并暂存原始 APK，也可向既有 App 草稿上传 APK。当前密钥的调用范围是两条 APK 上传端点，草稿和暂存操作记入审计。清单提交、校验、发布及撤回继续使用管理员会话。密钥文件在启动时读取，轮换时重启平台进程。[密钥配置与调用](../gateway/operations.md#用密钥上传-apk)

首次加载旧 SQLite 时，新代码事务删除 hosts/devices/bindings/device_sessions/join_codes 和旧中继审计，保留 gateway_id、APK 发布清单原文/账本和更新审计，标记 distribution_schema=1。仅清理 dataDir 下 worker.credential 及其 .tmp 普通文件，不递归或跟随软链；保留 admin.token、gateway.cert/key 和 updates。升级前备份一致数据库与发布目录；该开发迁移不表示线上已执行。源码：[Server](../../packages/gateway/src/server.ts)、[数据库](../../packages/gateway/src/db.ts)、[更新管理](../../packages/gateway/src/update-admin.ts)。

## 手机控制 v2

托管 App 的本地助手通过统一权限服务使用已授予的手机能力。Bridge 的远端能力契约继续保留，当前托管 App 未接线远端手机资源执行。

- 配对身份、系统权限、资源选择与动作授权分别判断；配对本身不授予手机文件或应用访问权。
- 来源策略按本地助手或 `hostId + bindingId` 隔离，资源以真实选择的 app / file / directory 标识引用。
- read/create/modify/rename/move/delete 和 observe/act 分开授权，删除单独决定。
- 系统权限状态与来源资源授权分开展示。授权界面按来源、资源列表和详情逐级配置；查询应用或选择文件不自动授权，任务临时范围不因打开详情而转为长期范围。
- Android 权限能否再次申请依据系统/Expo 的实际状态；已授予或不再可申请时显式进入设置，返回后重新核对，不把页面跳转当作授权成功。
- 逻辑任务绑定 owner/origin、generation、策略版本、连接及 UI 租约；授权等待通过一次性凭据续接。多电脑并发时，原生控制按真实 transport handle 与来源绑定校验，不能根据最近打开的 socket 推断控制来源。
- 停止、撤销、断线和新目标会使旧执行上下文失效；已经派发但未核实的操作记录为 `unknown`，不自动重放。
- 手机用户可按任务及 expectedGeneration 暂停：先围栏旧工作并使原生上下文失效，随后清除观察/图片/上传、待授权和旧续接凭据、释放界面租约。暂停保留原目标/owner、有效授权及原期限；恢复重新复核策略、连接租约和期限，只创建给原 owner 的一次性凭据。消费后推进代次并要求新观察，不能执行旧调用或重放离线技能；暂停期间不释放迟到内容或用结算通知唤醒模型。全局暂停仍终止任务，断线/进程重启不能据此继承控制权。
- 原生共同观察出口在内容释放前进行同步有界脱敏，含动作后无图观察；密码/验证码控件和校验有效的号码文字遮罩，截图敏感区域编码前覆盖。扫描预算独立于输出节点预算，缺子节点、超限或映射不明确时保守文字遮罩/无图降级。内部核验与指纹不使用脱敏后的文本；此规则不具备 OCR 或完整 DLP 保证。
- 原生操作账本在副作用前记录 dispatched；结果与截图内容释放时再次校验上下文。
- 点击/长按仅在派发前选择原节点或最多四层的最近合格祖先；每层校验刷新成功、同窗口/授权应用、可见启用、目标中心、密码/编辑边界和控制提示区域，派发前再核对观察代次、旋转及 TTL。没有合格节点不派发；派发失败或结果未知不触发其他节点/坐标重试，不放宽严格提交检查。
- UI 动作在最多 1500 ms 内进行有界异步核验；输入回读与前台应用核验仅表示对应检查通过，静稳或画面变化不证明业务提交完成。同一任务的 UI 步骤在核验期间互斥；旧观察及原生截图引用在动作派发时退役，新无图观察只登记到原授权来源、任务、代次和应用资源，超时不复用旧观察。已派发但未核验的动作不自动重放；撤销、锁屏、lease 或连接失效后不得释放核验时采集的内容。

完整视觉路径需要 Android 11 / API 30+；多资料、遮挡、未知窗口等边界见[原生状态](../../apps/mobile/modules/dsh-mobile-native/CONTROL-V2.md)。当前严格提交模式采用人工接管，尚无通用的已验证最终提交适配器。

源码：[ControlService](../../apps/mobile/src/device/control-service.ts)、[原生适配](../../apps/mobile/src/device/control-native.ts)、[原生 Runtime](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/DeviceControlRuntime.kt)。

## 文件、凭据与结果

手机 Ed25519 seed 在 Android 原生生成并由 Keystore AES-GCM 包装；这是受 Keystore 保护的软件密钥，不能等同于硬件 Ed25519 attestation。绑定元数据与设置通过安全存储持久化。

托管 App 使用 Android Keystore 在私有免备份目录加密保存有限的工作区和会话目录，以及已授权读取的最近持久文字消息。缓存绑定平台、账号、登录、设备钥、手机登记代次和电脑绑定。有效本地登录可只读查看缓存。明确收到登出、换号、登记失效、电脑授权拒绝或会话撤销后按对应范围退役缓存。断网期间本机可能尚未收到远端撤销。附件、工具输出、实时状态、未落盘的流式片段和操作所需信息留在实时连接路径。离线 Markdown 的外部链接禁用，缓存内容不进入诊断包。旧订阅帧和迟到历史结果不能写回当前会话。已有会话的权限可由 operator 在运行中通过 DSH 官方命令修改。完全权限仍需界面确认并重新校验电脑、绑定、连接代次、会话和配置状态。

bridge 的持久 JSON 包含主机私钥、TLS 材料及绑定信息；POSIX 权限与 Windows 用户目录 ACL 是实际存储边界。Gateway 数据目录含 SQLite/WAL、TLS 私钥与管理凭据，部署时限制目录权限并一致备份；备份步骤见[网关运维](../gateway/operations.md)。

托管会话的模型更新和宿主命令执行按当前连接和会话授权派发。共享会话由当前所有者提交，原操作 ID 记录在账本中，结果未知时保持原结算记录。命令只接受宿主登记的名称和该命令的参数，目录只公开可用元数据。手机附件使用 Android 系统选择器或相机，上传按连接、设备、会话与当前权限校验。

主机交付物通过 `sessionId + seq + index` 寻址，共享电脑上 App 拒绝读取工作区外或未知位置的文件；独享电脑只有一位所有者，不做此限制，也不弹确认；它与模型访问手机文件的授权是两个方向的流程。日志不应写入私钥、令牌、配对码或会话正文；历史 `.tmp` 文件可能包含实测数据，不进入发布包。

输入引用限签名策略确认的固定所有者连接，返回宿主候选的标签和插入文本。回合 diff 限独占连接或已有的独立 operator 绑定，按宿主的会话事件和文件索引读取，经工作区相对路径过滤和响应预算限制。工作区累计 Git Diff（`workspace/git-diff`）与只读文件树（`workspace/tree`）同样仅限独占连接开放（不进入共享模式方法白名单），严格限定在已授权会话的工作区 `cwd` 之内：Git 命令一律经无 shell 拼接的 `execFile("git", ...)` 加 `--` 与超时预算执行；目录遍历与文件读取经逐段 `lstat`、`realpath` containment 与 `O_NOFOLLOW` + `fstat` 防止符号链接与 TOCTOU 逃逸，屏蔽 `.git`，并显式拒绝二进制与超限（256 KiB）文件而不静默截断。共享连接及不具备相应能力的实例不提供这些 RPC。

宿主机本地开发服务预览（`dev-preview/v1`）同样严格限于独占 `mobile/v3` 连接。Bridge 仅代理宿主机字面量 loopback（`127.0.0.1` / `::1`）上落在允许范围内且不在不可绕过硬禁止列表中的端口（硬禁止覆盖 `< 1024` 特权端口、Bridge TLS/admin 端口、DSH `webServer` 端口、Gateway 端口及常见本机数据库/Docker/ADB/Tailscale 端口，任何配置不可覆盖）；每次代理 HTTP 请求与 WebSocket 升级均通过 `timingSafeEqual` 校验单端口绑定的短期令牌并同步复核连接代次与当前平台准入，禁用自动跳转并拦截跨端口或外域 `3xx` 重定向，且限制请求体（4 MiB）、响应体（16 MiB）、并发数与超时；断连、被替换、登出、失权、会话归档或关闭预览时立即撤销令牌并销毁活跃套接字。Android 端通过原生每会话一次性 `127.0.0.1:<ephemeralPort>` 本地回环桥转发至已验证 `VerifiedPlatformBinding` 的 Tailnet HTTPS/WSS + SPKI 端点：以单次消费 256-bit Bootstrap Nonce 换取 `HttpOnly; SameSite=Strict` 会话 Cookie 防止本机其他应用探测，转发前剥离内部 Cookie 并由原生层注入 Bridge 令牌（网页 JS 不可见）；Android 网络安全配置仅对 `127.0.0.1` 单域名放行明文而保持全局 `cleartextTrafficPermitted="false"`；预览 WebView 严格锁定当前本地 origin，拒绝外域与 `file://`/`content://`/`intent://`/`javascript:` 导航；截屏回传仅将压缩后的 JPEG 写入应用缓存草稿附件区，绝不自动静默发送。

交付物扩展的 `file/resource` 只接受声明坐标和受限相对路径：HTML/Markdown 根文件目录及子目录中的指定类型可读，拒绝上级目录、绝对路径、协议、特殊编码和符号链接越界。`file/preview` 在原文件读授权后调用宿主 Office 转换；缓存按连接/绑定/源版本/转换 generation 隔离，逐窗口和转换发布前复核授权、证书、epoch、操作生命周期与源版本，取消/断连释放。共享电脑上工作区外检查同样先于任何资源或转换读取。接口和限额集中在[文件协议](protocol.md#511-交付物文件读取s16主机手机字节通道)。

App 离线 WebView 的资源发现阶段仅解析 DOM，随机 nonce 校验清单；完成后用新的实例渲染，不挂原生消息处理器。交互 HTML 只授予脚本沙箱权限，不授予同源或手机能力；SVG 只进入图片上下文。所有查看器禁外网、外部导航和任意本地文件访问，正文不进入凭据/手机工具桥。查看器的 DOM/Worker 内存预算不等于进程硬隔离配额，真实 Android 内存和生命周期需设备验收。

历史消息图片采用独立可选 `session/attachment`，以会话持久 SHA-256 图片引用寻址；宿主先证明该会话引用图片，bridge 再校验媒体类型、大小、像素、canonical base64 与摘要。拒绝上传句柄和任意路径，不将内容转入 prompt。缓存按连接、设备、绑定、代次、会话及图片 ID 隔离，短时缓存入口承接宿主的引用证明；每个窗口在派发及异步完成后复核绑定、operator、证书、epoch和连接身份，断连或停止清理缓存并拒绝迟到结果。宿主当前一次返回完整图像，bridge 的分片只约束出站帧；全局并发与缓存预算见[协议 §5.10.5](protocol.md#5105-历史消息图片读取可选-sessionattachment)。

## 会话目标管理

目标管理沿用设备绑定、吊销及连接代次检查，`session/goal/update` 额外要求 operator 身份。App 的按钮只提交显式用户操作，并带上目标 ID/revision；bridge 通过本地 Goal 服务做 CAS，不从模型文本伪造用户消息，不在冲突后自动重放。暂停和清除只影响自动继续，不调用取消回合或删除会话历史；恢复受宿主阶段与轮数预算限制。

持久 phase 和进程内 activation 分开读取，断线或读取失败不假定目标已暂停或消失。旧宿主仅显示只读投影，不以“停止当前回合”代替暂停目标。契约见[协议 §5.14](protocol.md)。

## 定时计划与可信插件交互

计划读写沿用当前绑定、证书、authEpoch及实际连接校验，写入额外要求 operator；异步完成后再次校验，旧连接结果不进入新电脑范围。手机只管理已有计划，所有变更带原 session/id、完整规则记录和状态做 CAS，冲突不覆盖。立即运行在原会话投递，可能启动模型及工具；accepted 和 history 仅证明 durable inbox 接收。Host 扩展先持久预留 requestId 才尝试投递，unknown 保留去重且不自动另起 ID，不以“结果未知”当作未发生；删除计划不撤回已排队消息。安装和数据迁移边界见[兼容说明](compatibility.md#定时计划与插件交互)。

`mobileInteractions` 只供可信宿主插件注册 handler，bridge 为已注册卡片签发 viewId/token 租约并绑定设备、实际 transport、会话及注册生命周期，actionId 必须属于该注册定义；工具结果 metadata、模型文字或自报 pluginId 不授予执行权。bridge 在读/调用前后核对 operator、会话可见性与原 Agent 身份；不把隐藏、空白、子代理或归档会话当成可操作对象。字段使用文本、单/多选和确认的闭合 schema，required confirm 必须为 true；不执行 URL、命令或下发的 JavaScript。

租约 60 秒且单次消费，handler 最多等待 3 秒；相同 requestId/参数可复用原进程内结果，不承诺崩溃后 exactly-once。取消、断连、过期或插件卸载退役租约并发出 AbortSignal，但无法回滚可信插件已执行的副作用，provider 仍须落实自身授权与幂等。unknown 无效果且不自动重投。App 效果只在原始点击 3 秒内、同电脑/配对/连接/聊天路由且前台时应用；填入还需原 draftRevision，用户编辑后不回填，不自动发送。原生复制再次核对原期限、前台和 Activity 焦点，旧 APK 缺接线时拒绝，过期结果不能通过续租或刷新延长原点击。

协议与预算见[计划管理](protocol.md#516-已有定时计划管理)和[插件交互](protocol.md#517-可信插件交互)。

## 通知与后台操作边界

平台登录、信任锚、可信时间和已登记作用域绑定构建配置的 HTTPS origin 与平台标识。来源缺失或变更时，App 在发送凭据前退役旧身份和作用域。

Android 前台服务须由前台的有效业务绑定启动。运行许可随登录和登记围栏撤销，单台电脑失权时撤销该绑定与通知。在线提醒按绑定及代次分别处理，通知动作只导航至重新核实的会话。回合游标补收静默，待办提醒须仍可处理。系统通知、控制期间的原生持续提示和试发分别检查 Android 权限。

独立推送须经当前设备登记、安装配置和逐台偏好启用。Gateway 接收宿主签名和短期会话权限证据后向 provider 发送不透明数据。原生重新核对本机登录、登记、通道代次、订阅、期限、系统权限和去重记录。点击须重新取得平台目标和当前宿主授权。退出或失权后在途 provider 消息仍可能到达原生入口，过期或不匹配的消息会被丢弃。锁屏文案省略账号、电脑、会话和待办内容。账号级 Webhook 通知桥（飞书、企微、钉钉、Bark、Gotify、通用 Webhook）沿用同一事件去重、短期授权证据、会话 ACL 与撤销围栏，**严守零正文泄露边界**：仅向外部通道发送电脑名、事件类型、时间与通用提示，绝不发送会话正文、提示词、命令、审批详情或代码 Diff。出站请求强制公网 HTTPS（禁止内网/回环/链路本地/CGNAT/Tailscale IP、高危非 HTTP 端口及 DNS 重绑定，解析全部 A/AAAA 记录后固定已校验 IP 建连并保留 TLS SNI 校验）、彻底禁用 3xx 重定向、限制 8 秒超时与 8 KiB 响应上限；URL 与密钥在界面、API 和审计中始终脱敏，瞬时失败有界退避，连续失败触发熔断。[独立推送协议](platform.md#独立推送)

「通知与后台」读取 Android 的通知有效状态和本机服务状态。用户可主动打开系统设置，在 Android 允许时申请通知权限。回到前台时重新查询，缺失读数保持未知。后台长连接和提醒偏好在电脑详情逐台设置，连接心跳沿用已认证 socket 的授权校验。账号显示名与电脑本机显示偏好用于界面展示，电脑连接、通知和手机资源访问仍分别核验当前授权。


## 本地诊断导出

诊断使用结构化固定枚举与数字/布尔白名单，最多 200 条进程内事件及 128 KiB JSON。连接、RPC、本地/远端控制、通知和生命周期仅提供阶段、计数和核验元数据；不导出任意日志、错误正文、电脑名称、身份/会话/任务标识、地址、凭据、输入、观察节点、截图或模型历史。各来源超时或不可用分别表达，不以空结果冒充成功。

当前诊断只记录 `tailnet` 业务路径，不保留旧 LAN/relay 回退分支；schema 2 保留 0–86400000 ms 的整数耗时。连接耗时和匹配 pong 的往返均由本地时钟计算，异常间隔不发布；不使用远端错误正文或远端时间差。原生网络来源只提供可用/本应用被阻断布尔值，不读取地址、SSID 或运营商；网络身份仅在原生内部用于淘汰旧回调。未观察到/API 不支持时省略，不冒充未阻断。原生导出独立支持 schema 2，旧 schema 1 导出器明确不可用；不增加模型工具或网络探测，不根据该读数重放或恢复操作。

用户先生成摘要，再主动打开 Android `ACTION_CREATE_DOCUMENT` 选择保存位置；原生独立校验 schema 和字节预算后重新编码，只写系统返回的单个 document URI，不保存持久 URI 授权或内部临时文件，不返回路径，不自动上传。用户选择的 DocumentsUI 提供者可能自行同步文件，保存位置由用户选择。导出、取消、失败和不可用分别表达。诊断入口属于手机用户界面，未注册为模型工具或远端控制方法。

ROM 向导只提供导航和实际系统读数，不推断无法查询的厂商开关，不创建来源授权或自动启用后台；设置页打开不代表权限授予。系统返回刷新失败时清除旧成功状态。

## 文字草稿、阅读位置与对话导出

文字草稿在独立 Keystore 保护的安全存储命名空间按电脑/绑定/工作区/会话隔离；保存文字、附件存在标记及阻止重复创建的状态，限制 30 份、单份 32768 字符及总量 256 KiB，不保存附件 URI、字节、上传 ID、发送 requestId 或待执行操作。新建派发前必须先持久提交创建保护，重启不能自动创建或重发；保护记录不自动淘汰。离线待发队列（`PlatformOfflineOutbox`）同样存储在 Keystore 保护的安全存储命名空间，严格按平台、账号、登录、设备钥、手机登记代次、电脑绑定及会话隔离（限单条 4000 字符、单会话 20 条、全局 50 条与 64 KiB 总预算），登出、换号、登记代次推进、电脑失权或单会话撤销时按对应范围立即清理；重连进入实时聊天页后**严禁自动静默发送或重放**，必须由用户在确认条显式点击「确认发送」后按当前连接与会话授权派发。跨电脑「全局收件箱」仅在前台按需发起辅助只读查询，结果仅驻留内存并在关闭面板、切后台或超时后清空，不安装前台作用域或篡改当前已打开会话。阅读位置使用另一个命名空间，只保存最多 64 会话/128 KiB 的消息标识、序号、展开及跟随状态，不复制正文。解除绑定清理精确范围，进程内拒绝旧页面迟到写入。

系统语音识别仅由聊天页点击发起，Android 单独申请麦克风权限，不转为任何模型或配对来源的录音授权。系统识别提供者可能联网处理音频；App 不创建音频文件或后台录音服务，结果只在原范围/输入修订仍有效时填入草稿，并由用户检查后发送。仅同一次权限请求允许跨系统权限弹窗的暂时 pause，授权结果等待前台恢复；Activity stop/destroy、取消、切换、编辑和发送退役请求，识别开始前再复核前台与锁屏，迟到授权或识别结果不进入新草稿；旧 APK 缺少权限门控入口或无识别服务明确不可用。首次授权及 ROM 生命周期需设备验收。

对话导出与白名单诊断使用各自的入口。用户从 Markdown 预览发起保存，导出限于已加载的用户和助手正文。正文可能包含隐私或凭据，导出省略会话标题和标识、电脑信息、工具参数和结果、思考、附件及临时流式内容。最多 1000 条、512 KiB，超过限额时拒绝。App 通过 Android 系统目录选择器取得写入目录，返回后复核原会话作用域，再创建并写入 `.md` 文件。DocumentsUI 提供者可能自行同步保存的文件。该入口只由会话界面触发。

工具结果中的 `dsh-mobile/view` 或 `dsh-go/view` 只渲染文本、状态、键值和列表，限制 8192 字节、40 个节点和 6 层。按钮、图片、链接及未知结构整张丢弃并回退原文，不执行插件代码。

## APK 更新

托管 App 按构建配置访问平台 Gateway，同源匿名读取签名清单和 APK，不携带登录、设备或 Bridge 凭据。Android 原生传输校验系统 CA 和主机名并拒绝重定向。旧客户端的独立 HTTPS/SPKI 下载见[兼容规则](compatibility.md#部署与升级组合)。

发布者离线签署 Ed25519 更新清单，公钥编译进 App。Gateway 验证清单签名和实际 APK 字节；管理台启用 APK 准入时额外校验二进制清单中的构建号、Android 包签名及预期证书。App 独立核对清单与下载字节，Android 处理覆盖安装。匿名下载由当前 live 目录决定，撤回后不接收对应新下载。异常按原操作 ID 及 live 摘要核实。

源码：[更新协议](../../packages/mobile-protocol/src/update.ts)、[离线发布工具](../../tools/release/publish.mjs)、[版本目录](../../packages/gateway/src/platform-release.ts)、[App 更新逻辑](../../apps/mobile/src/update/logic.ts)。

当前设备/ROM 验收、推送和网络迁移状态统一见[现状与待办](feature-matrix.md)。

## 环境映射与观测

[环境通道](protocol.md#环境检测)限定已批准、独占、已应用当前策略的固定所有者。Web 核对登录、同源与 CSRF，管理员身份不增加可见范围。模板查询与创建至少需要一台符合条件的主机，可先于环境主机配置创建模板。修改共享模板须逐台核对关联主机的当前授权和绑定。任一失权即拒绝整次修改，保留原实例修订和计划。重放操作也须复核权限，包括从创建回执确定的模板。Bridge 不能指定其他主机，须有可信时间、有效密钥和本机固定所有者域。节点需同时满足当前授权、两端已应用策略、无待生效的限制及 Bot 本地开关。摘要不含工作区、分支、提交、绝对路径和凭据。环境状态不授予代码写入、发起电脑执行或发布 MR 的权限。

根路径默认只存本机。可选非敏感路径仅本人管理和对应主机核对使用，不能扩展本机允许范围。将本机映射放在仓库外并限制写权限。只核对环境文件存在性，仓库远端在端侧去除认证材料后取摘要。不得上传原始输出、服务配置、知识正文和源码。断盘、越界链接及目标变化时不补建目录、不改技能状态。
