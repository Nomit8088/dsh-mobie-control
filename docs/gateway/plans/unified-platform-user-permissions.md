# 统一管理平台：用户、设备、实例权限与会话共享设计

状态：总体规划。阶段 B 工作项 7–13 的 Gateway 控制面已通过 2026-11-18 整改复核，B-01、B-02 已关闭。[阶段 B 独立复核](unified-platform-user-permissions/phase-b-review.md)保留首次不通过的历史记录。阶段 C 消费端已有隔离实现，并已按[阶段 C 独立复核](unified-platform-user-permissions/phase-c-review.md)的 C-01～C-10 完成整改（逐项见[阶段 C 实施证据](unified-platform-user-permissions/phase-c-evidence.md#独立复核整改c-01c-10)），生产启用和 C20 真实闭环仍受 A-04/A-05 约束。

2026-11-18 用户授权分开研发准入与真实能力启用。A-11/A-12/A-13 整改及复跑见[阶段 B 隔离实施准入](unified-platform-user-permissions/phase-b-entry.md)。[阶段 A 独立复核](unified-platform-user-permissions/phase-a-review.md#9-整改独立复核2026-11-18)为限协议契约与隔离研发准备的条件通过。A-04 真实 Android 与 A-05 完整宿主能力仍待验收。2026-11-20「平台接入」改为公网控制面，见[公网控制面与平台代发 overlay](public-control-plane.md)；该规划已于 2026-11-20 在 Gateway/bridge/App/protocol 源码落地（自动化验证见该文[实现与验收状态](public-control-plane.md#实现与验收状态2026-11-20)）。真实 App 平台接入仍需公网部署与真机现场验收，在此之前初始平台模式、模式转换及依赖它们的真实业务授权保持阻断。

所属模块：Gateway 主责；bridge、App、mobile-protocol 协作。

日期：2026-11-17。

适用范围：统一账号与管理端、设备登记、实例授权、独享/共享模式、会话共享、有限离线授权、三产品版本管理。

确认状态：2026-11-17 开发前审查及契约补充已由用户确认；按新版本重新登记，不做旧身份/绑定/授权迁移。下文工程参数与宿主能力门槛在第一阶段冻结、验证，不视为已有能力。

源码核对基线：设计分析时工作区为 `1e9275f6c32c036991631b1b4771ddf526408f78`，通过 `git show` 核对最新账号提交 `3a16f2bb9864f167e3c2c1290d1e0b460d39f616`。2026-11-17 按用户要求获取远程并将 `master` 快进到该账号提交，现工作区已包含其实现。下文“已有能力”按上述基线区分；本次未重建、重启服务或部署，不表示新设计已实施。

入口：[Gateway 文档](../README.md) · [原 Tailscale 规划](../../bridge/plans/tailscale-multi-device-isolation.md) · [文档中心](../../README.md)。当前实现以[架构](../../shared/architecture.md)、[安全模型](../../shared/security.md)、[协议](../../shared/protocol.md)、[兼容规则](../../shared/compatibility.md)及源码为准。下文保留产品设计与接口草案，Gateway 隔离控制面以[阶段 B 契约](unified-platform-user-permissions/phase-b-contracts.md)为准。

## 需求功能简述

将现有 APK Gateway 扩展为统一管理平台，集中管理用户、电脑上的 DSH 实例、账号下的手机登记、实例权限、版本与管理审计。日常会话、执行、审批、文件仍由 App 经 Tailnet 直连目标 bridge，平台不转发会话正文、文件或执行流量。

已经确认的产品规则如下，后续开发不得以旧规划覆盖这些决定：

| 领域 | 确认结果 |
| --- | --- |
| 账号 | 平台本地用户名/密码，Web 与 App 共用账号；管理员创建/邀请，不开放公众注册，不依赖邮件、短信或第三方登录 |
| 管理角色 | 首期只有平台管理员和普通用户；不设委派实例管理员；管理员身份本身不授予会话、文件、执行、审批或共享名单控制权 |
| 登记审核 | 电脑实例与手机登记均需管理员审核；手机审核绑定账号与设备登记，同一部手机换账号需分别审核 |
| 实例权限 | 按账号、实例、允许使用的手机及启停管理；不做工作区白名单或只读/执行/审批等细粒度业务角色 |
| 独享模式 | 一个明确绑定的账号，拥有该实例全部业务会话，包括历史和桌面新建会话；仍校验账号、设备、绑定与有效授权，无匿名入口 |
| 共享模式 | 多账号共用一个 DSH、全部工作区、项目文件与执行环境；会话默认私有，允许 owner 显式共享给本实例有效成员 |
| 会话共享 | 保持 owner，不转交；共享全部历史、后续内容及完整业务操作；仅 owner 管共享名单，共享成员不能再次分享 |
| 会话首次归属 | App 创建时取可信账号；共享实例的桌面/历史未归属会话由平台管理员首次分配，未知归属不向 App 暴露 |
| 平台接入 | **2026-11-20 替代**：公网 HTTPS 控制面（登录、用户、审核、授权、版本）；Tailnet 仅 App↔Bridge 业务；手机审核通过后由平台签发一次性 tagged auth key，电脑继续官方客户端。详见[公网控制面规划](public-control-plane.md)。原「Mac mini、无公网 IP、Serve 仅 Tailnet、先入网再登录、平台账号不负责入网」不再作为目标部署。当前源码已按该规划改为公网 origin（2026-11-20 落地，公网部署与真机验收待完成）。 |
| App 账号 | 首期同时只保留一个平台账号登录态；切换先退出并退役旧账号状态，保留安装级设备密钥；不提供保存多账号免密切换 |
| 分支 | 共享会话 fork 的 owner 为实际可信创建者，默认私有；不继承原 owner/共享名单，提示可能复制历史 |
| 有限离线 | 业务租约不超过签发/续期后 24h 或本次 App 登录绝对到期，以较早者为准；本机策略有效期独立检查。新增登记、授权变更及续期需要平台在线 |
| 失权 | 停止新请求和内容推送，不自动批准，不强停已开始的电脑任务；结果留在电脑，恢复访问须重新校验 |
| 版本 | 统一管理 App、bridge、Gateway 发布与版本分布；首期仅管理员 Web 上传/校验/发布/撤回，保留本地构建与 APK 离线签名，不交付命令行发布登录；DSH 仅盘点版本/兼容性，无统一远程升级任务 |
| 新版本启用 | 实例/手机重新登记、审核和绑定；不映射旧账号、不继承旧绑定、不迁移旧授权；保留宿主业务资料与未知副作用证据 |

本设计替代原规划中“一使用者一 OS 用户与 DSH 实例”“本机 owner 独占账号管理”“Gateway 永久仅分发 APK”的未来产品边界。Tailnet 直连、手机单 APK、TLS pin、独立实例身份、未知副作用保护继续有效。NAS/OpenFilm 不在本轮实现范围。

共享模式只承诺 bridge 接口与 App 的会话访问隔离。项目文件、工具进程、模型与运行环境共用，获得会话执行权限的用户可能通过工具读取共享磁盘；不承诺 OS、容器或任意磁盘内容的保密隔离。不互信用户应采用独立运行环境，此为部署选择，不能以 cwd、profile 或页面过滤替代。

## 详细设计

#### 关键模块的细节设计(表结构说明/数据字典等)

##### 1. 设计基线的能力与缺口

下表记录立项和阶段 B 交接时的基线。各阶段的实际交付见[影响范围与进度](#影响范围)。

| 位置 | 已有能力 | 本设计的增量 |
| --- | --- | --- |
| Gateway | 默认 APK 分发与本机管理。阶段 B 已有独立数据库、平台账号登录、最小管理 Web、登记审核及中心控制面，见[阶段 B 契约](unified-platform-user-permissions/phase-b-contracts.md) | 完整管理 Web 与三产品发布目录列入阶段 E。新平台按新账号和登记建立授权 |
| 最新 bridge 提交 | 单 owner 的 `account/context/v1`、schema 3、绑定到账号/策略修订、初始化页、必需能力检查、请求与发布围栏、串行落盘后发布 | 多成员与平台信任、对象访问判定、会话 ACL/归属、持久操作账本、授权同步；现有初始化页不是完整用户后台 |
| 最新 App 提交 | 连接校验账号上下文，列表索引包含账号/电脑/绑定/启动作用域 | 平台登录与登记、双模式/共享界面、完整缓存与通知隔离、失权退役和新必需协议 |
| 实际宿主核对 | 只读核对了安装的 DSH `0.2.2-rc.1` 的 session-controller 与审批契约 | 不把某一版本类型核对扩展为整个 engines 范围已验收；集成时重新核对实际加载产物 |

该提交的[账号契约](../../../packages/mobile-protocol/src/account.ts)固定为完整 `operator`、`instance` 范围且账号等于 owner；[账号权威](../../../packages/dsh-mobile-bridge/src/account-authority.ts)只支持单 owner。两份文件现已随快进同步进入工作区。不能仅增加页面或从 App 传 `accountId` 就宣称实现了多用户隔离；源码细节仍以指定 commit 为核对基线。

##### 2. 职责、数据与权限分层

| 层 | 权威数据与责任 | 不承担的职责 |
| --- | --- | --- |
| Gateway | 用户与登录、设备审核、实例成员/手机授权、模式期望、授权代次、签名租约、管理操作、版本与审计 | 不托管会话正文/项目文件，不代理执行，不凭管理员角色读取业务内容 |
| bridge | 本实例已应用策略、设备私钥证明与本地绑定、会话 owner/共享 ACL、对象鉴权、宿主适配、幂等与执行证据 | 不离线扩大平台成员/设备信任，不按客户端自报账号决定身份 |
| App | 登录与手机身份安全保存、授权状态呈现、连接、会话共享交互、缓存与通知隔离 | 不作为访问控制的最终执行者，不凭页面隐藏保护数据 |
| DSH/OS | 会话与实际执行、宿主审批仲裁、文件系统边界 | 不假定自动理解 Cetus 平台用户，不把共享运行环境当沙箱 |

有效业务访问必须同时满足：账号启用、手机登记已审核且启用、实例已审核且启用、账号实例成员有效、该手机对该实例有效、本机绑定和租约有效、bridge 已应用策略有效，以及当前模式下的会话访问规则。管理员若要使用业务，也必须显式走同一授权链。

登录、设备审核、实例授权、在线状态分别存储和展示；任一项成立均不替代其他项。Tailscale 登录、平台账号、模型供应商账号、Android 系统权限同样分别管理。

##### 3. 公共数据约定

以下实体表概括产品语义。ID、字段、枚举、签名、时间和状态以[阶段 A 契约](unified-platform-user-permissions/phase-a-contracts.md)和共享解析器为准，Gateway 已实现的接口以[阶段 B 契约](unified-platform-user-permissions/phase-b-contracts.md)为准。A-11/A-12/A-13 的工程修复与研发范围见[阶段 B 隔离实施准入](unified-platform-user-permissions/phase-b-entry.md)。真实 App 与宿主接线仍受 A-04/A-05 约束。

- 标识均为不可变、不含业务含义的字符串，按标识关联，不按显示名关联。新账号沿用 `acc_` 加 16 随机字节的 base64url 表示；其他新标识建议上限 128 个 ASCII 字符，已有 host/device/binding 标识须按现行真实契约校验。
- 时间使用服务端 UTC 毫秒整数；计数、修订和代次为非负安全整数，修订从 1 起，仅递增，不因禁用后恢复、重启或恢复备份而归零。下文 A/B/C、H、P、S 均为示意标识。
- 下表 `?` 仅表示产品语义上可缺省；线协议的缺省、null 与必填条件由阶段 A 逐字段区分，不能互换。显示名 1–80 Unicode code points、用户名 3–64 ASCII，规范化后唯一；用户名首期不提供改名，显示名可改而账号 ID 不变。
- 业务引用保留历史：首期账号/登记/成员/授权不硬删除，采用禁用或撤销；会话仍引用原 owner，不自动继承，不以清空历史修复关联。
- 公钥与签名格式复用现有协议的严格解析和签名上下文；新签名对象必须增加用途、版本、接收方与 nonce 域，不使用可跨用途重放的裸 JSON 签名。

##### 4. 中心身份与授权数据

Gateway 复用 SQLite，新增独立命名的表与增量 schema 版本，不恢复已经删除的旧认证表语义。

| 实体 | 主要字段、类型与默认值 | 约束、正常例与边界例 |
| --- | --- | --- |
| `User` | `accountId:string`；`username:string`；`displayName:string`；`role:admin/user=user`；`status:invited/active/disabled=invited`；`passwordHash?:string`；`accountEpoch:int=1`；创建/更新时间 | 用户名规范化唯一。A 改显示名仍为 A；重复用户名拒绝；disabled 不能登录、签发或续期；无初始明文密码 |
| `PhoneRegistration` | `registrationId:string`；`accountId/deviceId:string`；公钥/指纹；`approval:pending/approved/rejected=pending`；`status:enabled/disabled/revoked=enabled`；`registrationEpoch:int=1`；审核者/时间可空 | 一个账号与设备只允许一条非撤销登记；撤销后重新登记生成新 ID并重新审核。`R1=(A,P)` 的审核不可供 `(B,P)` 使用；换密钥不能静默继承旧审核 |
| `Instance` | `hostId:string`；公钥/指纹；显示名、电脑说明、系统/DSH/bridge 版本；审核与启停字段；`mode:exclusive/shared`；`exclusiveOwnerAccountId?:string`；`desiredRevision/appliedRevision:int`；`hostEpoch:int`；策略签发/到期时间；`pendingModeOperationId?:string` | 一个电脑可有多个独立 DSH 实例，逐个登记审核。mode 表示主机已确认模式，待转换目标放操作账本；desiredRevision 为中心策略高水位，appliedRevision 为主机已持久应用高水位，跳号不代表跳过操作成功。独享 owner 非空，共享为空；独享不能新增第二成员 |
| `InstanceMembership` | `(accountId,hostId)`；`status:enabled/disabled/revoked`；`membershipEpoch:int=1`；创建/变更时间 | 复合唯一；管理角色不自动生成成员。移除 A 后仍保留其会话归属；重新启用提升代次，不恢复旧租约 |
| `PhoneInstanceGrant` | `(registrationId,hostId)`；`status`；`grantEpoch:int=1`；创建/变更时间 | 复合唯一，登记所属账号必须有对应实例成员；R1 可访问 H1 不代表可访问 H2，批准手机也不自动添加全部实例授权 |
| `LoginSession` | `sessionId/accountId:string`；`clientType:web/app`；`deviceKeyFingerprint?:string`（App 必填）；令牌摘要；创建/最近活动/绝对到期/撤销时间；轮换状态 | Web 闲置 30min、绝对 12h；App 访问凭据 15min、刷新会话绝对 30d；轮换不延长总期限。第 10 天刷新仍在首次密码登录满 30d 时重登；复制令牌而无私钥或使用已撤销会话拒绝 |
| `OneTimeCredential` | `credentialId/accountId/purpose:string`；`tokenHash:string`；`expiresAt:time`；`consumedAt?/invalidatedAt?:time` | 激活 24h、重置/本机恢复 30min；同账号同用途重发使前一条失效；消费与设密同事务，过期/重用拒绝，不写日志原文 |
| `LoginRevocation` | `(hostId,loginSessionId)` 唯一；`accountId:string`；`revokedAt/retainUntil:time`；`maxIssuedLeaseExpiresAt:time`；关联 operation | 逐登录撤销，不提升无关设备代次；retainUntil 至少覆盖该会话全部已签租约的最晚到期及协议时钟容差。A/P1 退出仅撤其 session；A/P2 继续，不能将 sessionId 误当 host 会话 ID |

设备 ID 是客户端设备身份，不承诺卸载重装后自动认出同一硬件；不能以硬件名称、IP、设备最近连接记录推导账号审核。同一手机换账号使用独立账号登记、登录会话和业务凭据。

口令采用成熟慢哈希实现与随机盐；建议 Argon2id，参数在目标部署环境压测后冻结，不自行实现密码学。登录/激活/重置需限流与通用失败文案，服务端不回传密码。Web 使用 Secure、HttpOnly 会话 Cookie，写操作做 CSRF 与 Origin 检查；App 刷新凭据保存于系统安全存储并做设备持钥证明，刷新轮换须能识别重放。正常前后台刷新竞争应由 App 单飞和服务端有界幂等处理，不误把一次网络重试扩大为其他设备失效。

##### 5. 会话访问、租约、控制操作与审计

| 实体/存储 | 字段与约束 | 正常与异常例 |
| --- | --- | --- |
| `SessionAccess` / bridge | `(hostId,sessionId)` 唯一；`ownerAccountId:string|null`；`visibility:private/shared`；`sharedWithAccountIds:accountId[]=[]`；`aclRevision:int=1`；首次分配/创建证据 | owner=A、sharedWith=[B] 时 A/B 可操作、C 不可；owner 为空的共享会话不开放。共享成员去重且不能包含 owner；不提供已归属会话转交 |
| `BusinessLease` / 平台签发，App 持有 | `leaseId/accountId/registrationId/hostId/loginSessionId`；设备公钥指纹；`authEpoch` 代次组合；`issuedAt/expiresAt/loginAbsoluteExpiresAt/kid`；签名 | `expiresAt=min(issuedAt+24h,loginAbsoluteExpiresAt)`；仅 H、该登记及持钥设备可用；跨 H/登记、过期、签名错误、已撤登录或旧代次拒绝。15min 平台访问凭据到期不撤此租约 |
| `HostPolicySnapshot` / 中心签发、bridge 持久化 | `hostId/policyRevision/issuedAt/expiresAt/kid`；已确认模式、成员、手机授权、主体代次；`revokedLoginSessions:[{loginSessionId,accountId,revokedAt,retainUntil}]`；签名 | 缓存不超过 24h。新租约不能延长旧策略；租约所需修订较新则先同步。包含仍可能有效的全部逐登录撤销，不只增量摘要；未确认转换目标不能混入有效模式 |
| `ControlOperation` / 中心意图、bridge 应用账本 | `operationId/actor/target/type/expectedRevision/payloadHash`；目标修订；`status:submitted/pending_sync/applying/applied/blocked/failed/unknown`；结果修订、已消费控制游标、错误/最后核实时间 | 同 ID 同参复用、异参冲突；旧修订冲突。只有持久成功 ACK 才 applied；blocked/failed 明确终结且不自动重试；unknown 仅按原 ID 查询对账，不能用高水位推断操作成功 |
| `BusinessOperation` / bridge | 账号、登记、绑定、操作 ID、会话、动作、输入摘要、准入修订/代次、宿主 requestId/messageId/seq 的可空关联、阶段与结果证据 | B 操作共享会话仍记录 B；宿主已创建但归属落盘失败，记录已创建/未知证据、隔离会话，不重复创建；已受理不等于执行或结算成功 |
| `AuditEvent` / 发生端持久化 | `eventId/actorAccountId?/registrationId?/hostId?/operationId?`；动作、对象 ID、修订/代次变更、时间、受理/生效/失败结果、证据类型 | 管理日志不含密码、令牌、会话标题/正文或任意文件内容；本机恢复记录受信运维来源，不能虚构用户。桥接审计离线暂存，联网去重汇报最小元数据 |

`authEpoch` 是按相关主体组成的认证代次快照：账号、实例、手机登记、账号实例成员和手机实例授权；当前登录另以撤销集合精确检查，不把租约内自报的“未撤销”标志当权威。单手机撤销只改变对应登记/授权代次；全账号停用/改密才提升账号代次。聚合 `policyRevision` 用于同步顺序与 CAS，不作为任何变更都断开全部用户的万能开关。会话共享修订只影响该会话访问，不撤销收件人的其他有效业务权限。

逐登录撤销以 `loginSessionId` 精确匹配；BusinessLease 必须携带该 ID、登录绝对到期及所需策略修订。中心在签租约事务内更新 `maxIssuedLeaseExpiresAt`，与 logout/禁签串行，防止先撤后发。bridge 在握手、请求、副作用前及发布时同时检查逐登录撤销集合和主体代次；缺少集合、截断或损坏的必需快照拒绝。中心与 bridge 的清理下界冻结为 `retainUntil>=max(maxIssuedLeaseExpiresAt,revokedAt)+300000ms`，见[阶段 A 时间/撤销契约](unified-platform-user-permissions/phase-a-contracts.md#6-控制撤销与提交ack)；这只是额外保留，不延长租约或登录的绝对到期。过期快照必须重新同步，不能用清理后的撤销列表继续验证旧租约。全账号改密/停用提升 accountEpoch，并保留逐登录审计；例：撤销 L1 不影响同账号 L2，L1 的旧租约即使仍在 24h 内也在相关主机应用撤销后被拒绝。

中心策略高水位、控制投递游标、单操作结果分别持久化。模式目标只在 `instance.mode.set{hostId,mode,exclusiveOwnerAccountId}` 操作中保存，exclusive 必须显式 owner、shared 必须 null；二者一起绑定摘要与原 ID。转换待定时禁止新增依赖目标模式的成员/增权。bridge 验证模式前提并原子提交模式、归属回填、操作结果与审计；失败写入终结结果及已消费游标，模式不变。中心收到失败 ACK 后以原模式生成后续快照，不把失败目标顺带发布。控制游标推进仅表示操作已处理，不表示操作成功；恢复时逐操作对账，不以 appliedRevision 补造 ACK。

典型竞争：主机在 r7，r8 转换明确被阻断，r9 撤销手机。r8 记录 blocked，r9 可按原模式加撤销集应用，主机策略高水位到 r9，但 r8 永不据此标 applied。转换超时为 unknown 时，后续撤销走独立限制性覆盖层、立即停止中心签发，不等待转换；同一持久化协调器在转换提交前重查撤销和状态。未对账的模式不用于增权；后续已应用策略变化使旧转换前提不成立时，转换明确失败。待原 ID 核实为终结失败后，管理员刷新状态并用新 ID 重新申请。转换成功但 ACK 丢失则返回原持久结果，不执行第二次转换。

bridge 扩展当前串行 store，ACL、代次、逐登录撤销、操作结果、控制游标和待发审计必须在同一持久化提交单元完成，然后发布有效内存状态。现状仅有临时 write/rename；设计要求补齐文件刷新、原子替换及目标平台支持的目录持久化，启动识别临时/损坏快照，提交失败不发布、不 ACK。故障注入需覆盖每个写盘/替换/发布/ACK 窗口；不支持所需持久语义的环境不得宣称 durable。密钥、DSH 内容与授权备份分别管理。若容量要求改用数据库，先评审事务边界，不能把半套 JSON、半套数据库当一个事务。

##### 6. 独享、共享、会话归属与工作区

| 操作/场景 | 独享 | 共享 |
| --- | --- | --- |
| 会话可见性 | 仅明确 owner 通过完整授权链后访问全部，包括历史、归档、桌面新建会话 | 仅本人 owner 或本人在有效共享名单；列表、搜索、分页总数、运行/审批计数、置顶/归档 ID 同口径过滤 |
| 新建/分支会话 | 关联独享账号 | 普通创建与 fork 均从可信连接取得新 owner，`sharedWith=[]`；fork 先校验原会话访问权，不继承原 owner/名单。持久关联成功再发布 |
| 桌面/历史未知归属 | 独享 owner 可访问；转共享前完整回填原 owner | 不展示；管理员只能对 owner 为空的会话首次分配，不能借此覆盖已有 owner |
| 会话共享 | 无其他有效成员可选；需先显式转共享 | owner 显式选择本实例有效成员，共享全部历史/未来业务；收件人不能再分享或更改 owner |
| 工作区 | 使用全部现有及新建工作区 | 同样使用全部工作区，新建不需分配，不按创建者私有化 |
| 工作区管理 | 保留有效 operator 的创建、重命名、取消注册能力 | 在电脑端登记、重命名或取消注册；App 选择已登记的工作区，按当前账号权限列出会话。工作区变更对本实例成员可见，保留原会话归属 |

取消工作区注册沿用宿主现有语义，不删除磁盘目录或会话历史。归档/置顶引用、文件交付物、子代理、后台任务、计划执行历史、可信插件操作等均通过关联会话再次判权；不能只过滤普通会话列表。若某类宿主对象无法可靠关联会话，不向共享 App 开放该对象，保留明确“不支持/未知”状态，不能套用实例全量读取。

共享名单变化需要平台在线核验当前账号/实例/收件人资格，最终 ACL 权威与提交仍在 bridge。`session/access/set` 经 bridge 向中心请求绑定操作 ID、会话、owner、目标名单摘要和预期修订的一次性短期授权回执，再本机 CAS 提交；不能用 24h 缓存离线新增共享成员。中心不因此获得会话正文，也不能仅凭管理员身份签出越过 owner 检查的共享变更。撤销同样需要在线提交；本机紧急停用远程访问另属运维降权入口。

owner 被停用或移出实例时，已有有效共享成员仍可访问该会话；owner 和共享名单不自动改变。owner 此时不能修改名单，恢复授权后可继续管理；管理员仍不因管理身份获得该会话。移除收件人只撤销其当前会话访问，不能追回已经保存或下载的数据。

模式切换必须显式发起，不随成员数量自动变化：

1. 独享转共享：bridge 核对全部历史/归档/桌面会话，先把原有会话归原 owner，持久化模式和修订，再允许新成员。不可先开放成员再补归属。
2. 共享移除成员：保留其会话与共享关系证据；其他有效共享收件人可继续使用；剩一个账号仍是共享。
3. 共享转独享：仅在全部会话都可合法归入目标独享账号、无外账号 owner/未知归属、无残留其他账号业务授权时完成；归档/隐藏会话同样检查。首期无转交，不以清空或覆盖 owner“解决”障碍；条件不满足就保持共享并列出阻断项。
4. 不承诺与桌面并发创建天然原子：切换需可靠的完整枚举及创建协调边界。当前 DSH `0.2.2-rc.1` 的 list 没有可依赖的索引水位/全局创建锁；两次扫描相同不构成原子证明。第一阶段优先验证由 bridge 包提供正式宿主侧 provider、完整库存及全入口协调；只有证实扩展点缺失才补 DSH 接口。协调边界必须覆盖桌面/其他创建入口，不能仅暂停 bridge。[阶段 A 最终路线判定](unified-platform-user-permissions/phase-a-evidence.md#15-a-05-插件整体可行性最终判定)采用同一 bridge 包内的启动 provider 与受控实例/home/持久域；现有 home 级正式 patch 可向正常 profile 分发入口，公开持久化/Loader 接口可承载自有 catalog 和恢复门，尚无必须改 DSH 内核的证据。共享根的其他进程/home/embed 必须共同参与或拒绝模式启用，不能换空 root 排除本实例既有历史。home 正控只验证所测 create/fork，完整写者覆盖和生产单提交仍待实现与验收；具体剩余分类及逐项门槛见[路线复核与关闭条件](unified-platform-user-permissions/phase-a-route-review.md)。能力不足时明确 blocked，保持原模式；确实已提交但证据丢失则 unknown，查原操作。不能先提交再靠事后扫描掩盖泄漏。

fork 可能复制原会话历史，界面在创建前说明；例如 B 从 A 共享给 B 的 S 创建 S2，S2 归 B 且私有，A 不因是 S 的 owner 自动获 S2 访问权。A 后续撤销 S 对 B 的共享，不能追回 S2 已合法复制的历史；原 S 的 owner/ACL 不变。

创建/fork 恢复遵循“意图持久化→一次宿主调用→记录返回 ID→归属与结果提交→发布”。本机安装的 DSH create 仅有可选 sessionId、没有 requestId，可能复用空会话或返回不同 ID；指定 sessionId 不等于幂等保证。不能假设全局空会话属于创建人，更不能覆盖已有 ACL。适配器必须验证返回对象为本操作新对象或已证明可复用且不含他人数据的空对象；无法证明则隔离并记 unknown/冲突，阻断该创建能力而不是猜 owner。超时、返回后落盘失败、重启发现已发出意图未结算，均不自动重调 create/fork。只有可信宿主关联证据才能恢复归属，否则由本机运维对账；管理员初分配也不能把未知操作占用的候选会话任意分给别人。

##### 7. 业务请求与内容发布边界

所有 bridge 入口统一使用可信 `Principal` 和对象访问服务；principal 来自平台签名授权、本机绑定和设备持钥验证，不取 RPC 参数中的账号。

| 域 | 必须覆盖的入口 |
| --- | --- |
| 会话 | 列表/搜索/总数/游标、历史/实时跟随、创建/发送/停止、队列、目标状态、归档/置顶、子代理与后台作业 |
| 交互 | pending 初始快照、列表、更新、答案提交、超时/外部结算、审批与问题的历史关联 |
| 通知 | 在线发送、重放环、后台/Headless、通知点击与快捷答案、失效清理；不能全量广播再靠 App 过滤 |
| 文件 | `present(sessionId,seq,index)` 交付物、图片/预览、附件读写、下载与分块、在途 IO、缓存命中 |
| 配置/扩展 | 会话参数及可信插件操作、由会话派生的计划/任务；实例全局安装、provider 开关和密钥配置继续属于本机运维，不由会话共享扩大 |
| 手机工具 | 目标登记、来源、任务代次和资源授权均明确；平台角色和会话共享不替代 ResourceIntent、系统权限和手机本地确认 |

发布上下文至少捕获 host、account、registration、device、binding、连接代次、租约及主体代次；会话数据另捕获 session、ACL 修订、operation。入口检查后，排队唤醒、每次 await 后、真正副作用前、缓存返回和每次内容发布都复查。授权先撤销再恢复也不能复活旧队列、旧上传、旧分页游标、旧订阅和迟到结果。

继续沿用 `present` 文件坐标和宿主文件边界，`inWorkspace` 只是信息而非授权证据，不新增任意路径读取。文件 release 不等于底层读取已中断，实际 IO 要接入 AbortSignal/对象失权围栏。平台不控制用户对共享项目目录的直接工具访问。

##### 8. 并发、审批与真实操作者

同一共享会话可由 A、B 发起不同输入。bridge 对“校验→持久幂等/审计→宿主受理”建立短临界区；不把整轮 Agent 运行锁成独占，不把 `session/writer-held` 当多用户写锁。附件等待等异步步骤之后，真正入宿主队列前重验权限和顺序；队列编辑定位真实 messageId，保留原发起者并另记编辑者。

审批/问题按交互建立单独协调，宿主是最终仲裁者。首次真正接受的答案记录实际答题者；同请求重试复用结果，不同答案竞争返回冲突/已处理。存在桌面/Web 其他答题者，bridge 锁不等于宿主全局锁。`submitted/queued` 只表示受理，最终决定或持久结算必须有独立宿主证据；`closed-unconfirmed`、未知结果不能转为成功。

当前核对的 `sessionController.prompt` 没有可直接填写平台用户的字段。不得伪造宿主 principal，也不能把会话 owner 当本次发起者。bridge 持久记录账号、登记、operation 和受理信息，关联宿主 requestId、messageId、seq；宿主内部 RPC principal 与 Cetus 用户分别保留。缺失 callId 的同工具并发审批可能无法精确关联，明确保留 unknown，再用后续证据对账，不能按时间邻近猜测唯一对应。

失去一个收件人不等于整个共享审批失效：仅退役该收件人的视图与答案权限，其他有效用户继续参与。手机反向工具若不能证明当前账号/来源或目标资源权限，不据 session owner 猜测并扩大控制权。

##### 9. 登录、离线、失权与时间

| 事件 | 平台、bridge 与 App 行为 |
| --- | --- |
| 平台暂时不可达 | 已有登录/登记/授权且业务租约和本机策略均有效时，App 直接连 bridge；启动不强制先往返平台；未登记、新登录或授权变更等待平台 |
| 自然到期 | 拒绝新请求并停止内容推送；已开始的电脑任务继续，结果留在电脑；不自动答复审批，不自动重放任务；续期后重新判权 |
| 停用账号/撤销手机/移除成员 | 中心先持久化撤销并停止签发/续期，通知相关主机；可达 bridge 持久应用后关闭受影响连接/订阅并拒绝后续副作用；离线主机 pending_sync，旧凭据最多受原 24h 期限约束 |
| 已受理但尚未实际执行 | 进入实际执行前重新校验；已开始的副作用不宣称回滚；明确取消任务须由有效业务用户发起 |
| owner 失权 | 只撤 owner 自己的权限；其他有效共享成员仍可工作；不自动移交、清除名单或关闭全部共享 pending |
| App 退出当前账号 | 撤销当前登录会话及相关业务凭据，清连接/凭据/账号缓存/通知；不影响其他端；离线退出先本地退役，服务端未收到前遵守原凭据期限，不宣称远端已全局撤销 |
| Web 退出 | 仅撤销当前 Web 会话，清 Cookie，不撤其他手机会话 |
| 改密/重置密码 | 撤销该账号全部旧登录与业务凭据，保留已审核设备和成员记录；重新登录后按现有有效关系重新签发，传播边界同上 |

租约的 `expiresAt=min(issuedAt+24h,LoginSession.absoluteExpiresAt)` 由中心签发，App 重启、切后台、刷新页面、bridge 重启都不能顺延。例：本次登录只剩 2h，最多签 2h；剩 10d 时最多签 24h；15min 平台访问凭据过期可刷新，不因此撤销有效业务租约。bridge 策略缓存独立到期，旧策略不能因手机带来新租约无限续命。时钟回拨、无法确认可信时间或策略损坏时停止离线准入并要求在线校验；可信时间采用[阶段 A 时间契约](unified-platform-user-permissions/phase-a-contracts.md#5-时间与密钥生命周期)的 `platform-time` 签名响应、随机请求挑战、受信 HTTPS origin 与有界单调往返，回拨/重启恢复须持久高水位，不用任意 Date header。签发最多领先 5s，到期零延长，容差不突破登录/租约绝对期限。共享主机管理者控制 OS 的风险不由本方案消除。

App 首期只保存一个平台账号登录态。持久数据作用域为 `accountId+hostId+registrationId+bindingId`，进程发布另加 hostBoot/connection/task generation；host 索引/当前选择也在账号空间，不仅正文 key 加账号。切换账号先持久标记旧 scope 退役并关闭入口，停止后台连接/刷新/任务与内容发布，清安全存储凭据、账号缓存及通知，完成后才允许新登录态发布。账号退出不调用安装级 identity 全量删除；Keystore 身份失效须重新登记审核，不继承任何账号旧审核。安全存储保存失败不显示登录成功；删除失败保持退出围栏、显示待清理并在启动时重试，不加载残留凭据自动恢复登录。

原生通知与 Headless 需扩展同一账号/登记/绑定 scope 和持久退役代次。退出同时清理通知记录、原生 inbox、PendingIntent/快捷动作引用；OS 已排队回调仍须查 scope 及当前授权后才能导航/答题。重启先加载退役标记再消费 inbox；迟到旧账号事件不重新建通知、不用新账号连接执行。在线推送与重放均由 bridge 按会话判权，过滤后的 hasMore/计数/游标绑定 principal 和 ACL/策略代次，不复用全局重放游标泄漏他人事件数量。

##### 9a. 平台部署与信任链

**2026-11-20 目标部署**（替代 2026-11-17「Mac mini / 无公网 IP / Serve / 先入 Tailnet 再登录」；2026-11-20 已按此将源码改为公网 origin，公网部署与真机验收待完成）：控制面为公网 DNS FQDN + 反代 TLS，`platform-start` 仍只听 loopback；Web/App/bridge 用系统网络访问同一 origin，无需先加入 Tailnet。Tailnet 只承担 App↔Bridge 业务与手机 overlay。`PlatformApiTransport` 走系统 CA + 主机名校验；业务传输继续 Tailnet＋bridge pin＋`/mobile/v3`。平台 Cookie/token 不发送给 bridge 或其他 origin。失败阻断接入，不关闭证书校验。手机 overlay 在登记审核通过后由平台签发一次性 tagged auth key。完整规则见[公网控制面规划](public-control-plane.md)。

平台不可达时遵循上表租约规则，Gateway 仍不转发会话业务。现有公网 APK 更新源可独立运行，只保留只读分发，不能因此省略控制面账号认证。

平台签名私钥与 APK 离线发布密钥独立。首次配置 origin 后，App/bridge 经受信 HTTPS 获取带 platformId、用途/算法、keysetRevision 与有效期的公钥集并持久保存；仅凭租约中的 kid 不建立信任。日常 keyset 更新由旧信任密钥签署，校验平台、用途、单调版本及有效期后提交，禁止降级/跨平台换钥。旧验证钥至少保留至其已签租约/策略最晚到期及协议容差；新钥先分发再签发，重叠期按实际最大签名对象寿命计算。未知 kid 或换钥验签失败停止新授权，已有可验证租约仍受原到期和撤销约束。旧钥丢失/泄露走受控本机恢复、撤销受影响签发并显式重新建信任，不静默接受未签替换；离线主机的失效传播仍受租约边界限制。

共享协议冻结前必须明确每类签名字节的规范编码、上下文用途、版本、issuer/platformId、audience/host/device、时间与 nonce，以及请求挑战一次消费/重放存储。静态租约的 leaseId 不是每次请求 nonce，握手/刷新/控制请求各有新挑战；算法及公钥格式复用当前严格校验。具体编码、nonce 窗口、轮询预算、到期零容差、轮换与新版 `mobile/v3` 五帧握手集中在[阶段 A 契约](unified-platform-user-permissions/phase-a-contracts.md)及独立共享实现；签名时间/轮换寿命/共享回执等原契约缺陷已由独立验收第 9 节关闭，后续 A-11 安全算术修复及 B 隔离准入见最新交接；真实能力继续单独验证，不能声明完整阶段 A 通过。Gateway 已接入中心端契约，生产 App 与 bridge 的平台消费仍受准入门约束。各端复用共享编码，功能启用以实际验收为准。有效例：同 origin 获取 K1 后接受 K1 签署的 K2 更新；异常例：同 kid 换公钥、旧 keyset 回放、错误 origin 跳转携带凭据均拒绝。

##### 10. 管理端信息架构与关键页面

新增 Web 位于 Gateway，页面建议 `/console/*`，普通用户 `/me/*`，账号激活/重置页独立。复用同一账号体系，服务端按当前有效角色鉴权，不能只隐藏菜单。现有 loopback admin token 不成为浏览器管理员登录凭据。

| 页面 | 列表/详情内容 | 主要操作与反馈 |
| --- | --- | --- |
| 概览 | 待审核电脑/手机，实例在线、策略过期、待同步/待核实操作，版本分布 | 从异常定位具体设备/操作；离线不可误报即时生效 |
| 用户 | 用户名、显示名、角色、启停、关联登记/实例，激活状态 | 创建/邀请、改显示名、启停/角色、重置；一次性链接只在本次操作受控展示；禁止停用/降级最后有效管理员 |
| 设备 | 电脑实例和账号手机登记分栏；设备名、账号、公钥指纹、版本、审核、启停、最近在线 | 审核/拒绝/停用/撤销；手机切账号不继承审核；新公钥醒目提示，不靠同名合并 |
| DSH 实例 | 实例显示名称、上报名称、模式、独享账号/成员、账号下已批准手机、期望/已应用修订、策略有效期 | 添加/移除成员、逐手机授权、显式模式变更；独享第二成员请求给出“先切共享”的阻断理由 |
| 会话首次分配 | host/session ID、工作区、创建时间、归属状态及数据新鲜度 | 仅未归属会话可选有效成员；不显示标题、摘要、正文，不转交；离线/冲突显示待核实/刷新 |
| 版本 | 三产品版本、制品、摘要、兼容声明、发布状态、安装分布；DSH 只读版本 | 上传/登记、校验、发布、撤回；用户/运维主动升级，已装旧版不因撤回自动卸载 |
| 审计 | 谁、在哪个设备、对什么对象做何变更、提交/生效时间和结果 | 按账号/主机/操作 ID 检索；错误和敏感字段脱敏，不提供会话内容检索 |
| 个人中心 | 自身账号、登录会话、账号手机、可访问实例、登记/授权进度、版本提示 | 首次激活/登录/改密、登记申请、退出；不授予自行批准设备或自行加实例的能力 |

共同交互：详情同时呈现“审批/启用状态、在线状态、授权状态、同步状态”；变更先显示已提交，收到持久化确认才显示已生效。ACK 超时显示“待核实”，查询原 operationId；修订冲突刷新差异并由操作者重新提交，不静默覆盖。管理员表单的 actor 从登录会话提取，不允许自由填写。

App 新增平台登录/登记引导、实例授权状态和会话共享入口：会话详情显示 owner 与“共享给我”；owner 可多选本实例有效成员并看到“共享全部历史和操作权限”的确认说明；收件人只看名单，无修改入口。失权时关闭正文/附件/快捷答案并清相应通知，旧分享链接/旧通知不能重新打开失权页面。

##### 11. 首个管理员与恢复

首次部署由 Gateway 服务器本地受控运维入口创建首个管理员，生成 24h 一次性激活链接，由本人设密。初始化完成关闭该引导入口，后续由已登录管理员创建/邀请；无公开“第一个注册者成为管理员”路径。

普通密码重置使用管理员签发的 30min 一次性链接。所有管理员不能登录时，由本机运维入口生成恢复凭据并记录审计。最后一个有效平台管理员的停用或降级在同一事务中检查与阻断。阶段 B 的 `platform-bootstrap` 和 `platform-recover` 参数见[运维指南](../operations.md#阶段-b-隔离平台控制面)。

##### 12. 版本与发布记录

复用现有 APK 上传、离线签名清单校验、摘要、激活/撤回和审计，新增统一发布目录；App 固有真实性链继续由离线发布私钥与内置公钥保障，私钥不放 Gateway。bridge/Gateway 首期提供制品引用、摘要、兼容声明和人工升级指引，不声称已有自动签名验证或远程升级代理。

`Release` 建议字段：`releaseId:string`，`product:app/bridge/gateway`，`version:semver`，`versionCode?:positive-int`（App 必填），`artifacts:nonempty-list`（类型、平台/架构、受控引用、SHA-256 或镜像 digest、大小），`compatibility:object`（最低配套协议/能力与已核对 DSH 范围），`status:draft/published/withdrawn=draft`，`revision:int=1`，`createdBy/publishedAt?/withdrawnAt?`。同产品版本唯一；发布后制品引用/摘要不可覆盖，需新版本；多目标制品作为同一发布下不同 target，不将合法多平台制品误判为冲突。

正常例：新 App 版本具有更高 versionCode、完整签名清单和匹配摘要，发布后通知可升级，用户主动安装。边界例：同版本同 target 换摘要、构建号倒退、App 签名不符或必需兼容声明缺失，拒绝发布。撤回只停止推荐/新下载，不宣称撤销所有已安装版本。已安装版本由实例/手机上报，展示最后上报时间，不把离线库存当实时结果。三个产品独立版本与发布，不为凑齐平台功能机械同步版本。

首期写发布仅管理员 Web 会话授权，校验 CSRF/Origin 并从会话记 actor；普通用户不可发布，旧静态 token 和旧上传脚本不得绕过。构建及 APK 离线签名仍在本地执行；不新增命令行发布登录。上传进入暂存区，完成大小/摘要/格式验证及 App 签名校验后以不可变 artifactId 或摘要寻址入库，`(product,version,target)` 唯一；同名不同字节不得覆盖已发布或已被引用的对象。缺少上传能力不能把“登记任意 URL”当上传成功。

文件与 SQLite 不共用事务。另建发布操作账本保存 `operationId/releaseId/expectedRevision/previousFeedDigest/targetFeedDigest/phase/actor`，phase 为 prepared/materialized/activated/reconciled 或 failed/unknown；Release.status 仍只表示目录最终状态，不代表中途对账阶段。流程为：持久准备意图及制品引用→写入并刷新不可变制品/候选清单→原子切换 live 清单→SQLite 最终发布与审计提交→返回已生效。现有下载读取 live 文件，切换后数据库提交失败可能已经对外可见，必须 unknown，不能报告发布失败并自动换 ID 重试。

启动和重试按原 operationId 对账：live 摘要等于 target 则补齐最终账本/审计；等于 previous 且证据明确则从安全阶段续行；两者都不是则冻结该 feed 写操作、报警并人工核实，不覆盖未知现场。撤回同样记录前后摘要并原子切换到可验证的无推荐/撤回结果，不先删文件再补账；多发布者以 feed 修订 CAS 串行。暂存文件只在无活动操作/发布引用后回收。故障测试覆盖每阶段崩溃、文件替换失败、DB 提交失败及 ACK 丢失，以目录和实际下载字节共同验收。

#### 模型设计

```mermaid
erDiagram
    USER ||--o{ LOGIN_SESSION : logs_in
    USER ||--o{ PHONE_REGISTRATION : registers
    USER ||--o{ INSTANCE_MEMBERSHIP : belongs_to
    INSTANCE ||--o{ INSTANCE_MEMBERSHIP : permits
    PHONE_REGISTRATION ||--o{ PHONE_INSTANCE_GRANT : permitted_on
    INSTANCE ||--o{ PHONE_INSTANCE_GRANT : accepts
    INSTANCE ||--o{ SESSION_ACCESS : hosts
    USER o|--o{ SESSION_ACCESS : owns
    SESSION_ACCESS ||--o{ SESSION_SHARE_MEMBER : shares_with
    USER ||--o{ SESSION_SHARE_MEMBER : receives
```

Gateway 表主键/外键和唯一约束采用上表定义；`SESSION_ACCESS/SESSION_SHARE_MEMBER` 表示 bridge 本机逻辑模型，不表示中心托管宿主会话数据库。实例成员、手机实例授权均使用独立代次，不级联删除会话。中心模式变更保留期望状态和操作账本，本机保存已应用状态；未应用前不得把期望模式用于业务准入。

```text
Gateway事务：校验当前角色/对象/expectedRevision
             → 写有效授权意图、相关主体代次/登录撤销、operation、audit/outbox
             → 提交 → 分发策略（未确认模式目标仅在操作中）
Bridge事务： 验签/核对host、控制游标与主体修订/转换前提
             → 写已应用策略、ACL回填、operation终结结果或恢复证据、audit/outbox
             → 提交 → 发布内存状态、退役受影响上下文 → 成功/失败ACK
限制性撤销： 独立于阻塞/未知转换推进，和转换共用持久化协调器与提交前围栏
```

中央期望状态和主机实际状态不可能跨网同一事务；使用幂等操作、单调修订和 ACK 对账，保留失败/未知，不能把网络超时当已经回滚。

#### 流程图/时序图

```mermaid
flowchart LR
    W[已入 Tailnet 的管理 Web / 个人中心] -->|可信 HTTPS 账号与管理| G[Mac mini / Tailscale Serve / Gateway]
    A[App 内嵌 Tailnet / 独立平台客户端] -->|可信 HTTPS 登录 / 登记 / 续期| G
    G -->|签名租约| A
    G <-->|出站控制同步 / 持久化 ACK| B[目标 bridge]
    A <-->|Tailnet pinned HTTPS/WSS| B
    B <-->|sessionController 等宿主服务| D[DSH 会话与执行]
    B --> L[本机策略 / ACL / 操作证据]
    G --> C[中心 SQLite / 版本制品]
```

控制同步首期采用 bridge 主动发起 HTTPS 长轮询和确认，不要求公网主动打入电脑，也不重新引入 Gateway 业务 WS 中继。可达性/重试采用退避与幂等，具体轮询预算作为工程参数冻结。

```mermaid
sequenceDiagram
    participant A as App A
    participant G as Gateway
    participant B as bridge H
    participant D as DSH
    A->>G: 登录、登记并获审核/实例手机授权
    A->>G: 持钥请求 H 的租约
    G-->>A: 签名租约，最长24h
    A->>B: 设备持钥握手、租约及必需能力
    B->>B: 校验本机有效策略与所有相关代次
    B-->>A: 可信账号上下文
    A->>B: 创建会话 operationId
    B->>B: 持久化准入/创建意图
    B->>D: 一次创建调用（当前宿主无create requestId）
    D-->>B: sessionId
    B->>B: 会话归属+操作结果持久化
    B-->>A: 成功及可授权订阅
    Note over B,D: 宿主已创建但本机提交失败时隔离并对账，不重建
```

```mermaid
sequenceDiagram
    participant W as 管理员 Web
    participant G as Gateway
    participant B as bridge
    participant P as 受影响手机
    W->>G: operationId + expectedRevision 撤销
    G->>G: 撤销与代次/操作账本持久化，停止续期
    G-->>W: 202 pending_sync
    B->>G: 拉取签名策略/操作
    G-->>B: 新策略与操作
    B->>B: 落盘，退役相关上下文/内容订阅
    B-->>P: 授权失效，关闭业务连接
    B->>G: 已持久化ACK，operationId/resultRevision
    G-->>W: applied
    Note over G,B: 离线无ACK保持待同步，原租约到期限制继续存在
```

#### 升级方案

1. 按新版本重新初始化平台权限，不实施旧账号/owner 映射、旧绑定继承、旧授权迁移；删除 LegacyAccountLink 和相应接口/工作项。备份并保留 DSH 会话、工程、文件、制品及未知副作用证据，清洁授权初始化不等于删除业务数据。
2. Gateway 使用新平台 schema/独立数据目录并执行本机首管引导；不要求导入旧认证或旧发布审计库。APK 字节及签名清单可作为原有制品重新校验登记，旧静态 admin token 不映射平台用户。启用新平台写管理时关闭旧写入口；独立只读分发可保留，不提供 token 绕过。
3. bridge 本机明确配置平台并证明实例私钥，所有实例重新登记审核；管理员显式选择新独享账号或共享模式。独享将保留宿主会话视为该新 owner 的实例业务范围；共享对无新归属证据的历史/桌面会话隐藏并走首次分配，不从旧 owner 同名或 ID 自动合并。首次固定 owner 独享采用实例级授权。管理员显式确认把同一物理域的全部历史和未来桌面会话授予一个账号。须证明同域唯一平台授权主体、已加载 provider 身份、冷启恢复新鲜度和远程入口围栏。合法桌面写入可继续。全历史可读性独立验收。发现旧授权、共享或换主请求时进入迁移流程，转换仍要求完整枚举与全写者协调。
4. 手机按平台账号重新登记、审核、实例授权和绑定，旧登录/绑定/授权不读取为新信任。安装级设备密钥可继续作身份载体，但不继承审核；身份丢失生成新登记。App 旧账号资料不自动改键并入新账号，退出时按单账号清理规则退役。
5. 新增必需平台授权、`account/context/v2` 和新授权 schema；不放宽 v1“账号等于唯一 owner”的解析语义。旧端在 ready、supersede、业务快照前明确拒绝，无旧信任降级；新版本内部正常重连、同绑定交接和多手机并发继续支持。
6. 本机界面保留配置、状态、接入引导和紧急停用；成员、手机授权、模式和首次分配统一平台。本机只能降权，不能离线增用户/批准手机；宿主全局安装、provider 与运行环境仍归本机运维。
7. 新版 Gateway/bridge 在任何 schema 初始化、迁移、清表前拒绝未知未来版本并停止启动，状态/审计 CLI 也遵守。旧二进制不保证具备此保护，部署上通过独立新数据目录、版本化数据标记/启动检查禁止旧程序接触新库；不能指望旧程序自行安全拒绝。新版本内可维护 schema 演进与事务，不由此引入旧身份迁移。
8. 恢复/回退先关闭远程准入并核对 schema、撤销高水位、控制游标、未知操作账本和平台注册。授权备份不作为恢复信任依据；丢失高水位或无法证明快照新鲜时重新登记建信任，不直接加载旧租约。未知创建/执行结果保留隔离并人工对账，不自动重放。

App、bridge、Gateway 独立发布，但此功能启用有最低配套版本/必需能力门槛。开发落地时更新对应 CHANGELOG、当前架构/协议/安全/兼容文档与运行清单；阶段 A 仅实现独立共享协议与验证工具，不改变当前已启用产品职责；实际完成范围与环境限制统一记入[阶段 A 证据](unified-platform-user-permissions/phase-a-evidence.md)，不代表运行环境已升级。

#### 伪代码参考

```text
authorizeSession(connection, sessionId, action):
    p = verifyLeaseBindingProofAndCurrentPolicy(connection)
    requireEffectiveUserRegistrationMembershipAndPhoneGrant(p)
    if currentMode == exclusive:
        require p.accountId == exclusiveOwnerAccountId
    else:
        acl = durableSessionAccess[hostId, sessionId]
        require acl.ownerAccountId == p.accountId
                or p.accountId in acl.sharedWith
    return fence(p, sessionId, currentAccessRevision, currentSubjectEpochs)

executeBusiness(operation):
    principal = principalFromConnection()  // 不取请求中的owner
    prior = findOperation(principalScope, operation.id)
    if prior: requireSamePayloadHash(); returnAuthorizedRecordedResult(prior)
    guard = authorizeSession(...)
    inShortSessionAdmissionSection:
        guard.recheck()
        persistIntentAndActor(operation, principal)
        guard.recheckImmediatelyBeforeHostAdmission()
        result = invokeHostOnceWithActuallySupportedFields()
        // 只有已验证的宿主幂等接口才允许带稳定requestId；create/fork未知禁止重放
        persistResultEvidenceWithoutInventingCompletion(result)
    guard.recheckBeforeEveryContentPublication()

applyPolicy(command):
    verifySignaturePurposeHostCurrentCallerAndOperationScope(command)
    if known(command.id): requireSamePayload(); returnAuthorizedRecordedAck()
    inDurablePolicyCoordinator:
        if isRestrictiveRevocation(command):
            commitRevocationEpochsCursorOperationAuditTogether()
        else:
            verifyExpectedRevisionAndModeOwnershipPreconditions(command)
            if explicitPreconditionFailure:
                commitTerminalBlockedResultAndConsumedCursor()  // 保持原模式
                returnDurableBlockedAck()
            recheckCurrentRevocationsImmediatelyBeforeCommit()
            commitEffectivePolicyAclCursorOperationAuditTogether()
        publishCommittedSnapshot()
        retireOnlyAffectedConnectionsAndObjectFences()
    returnDurableAck()
    // 过程中断/结果未知按原ID恢复；未知转换不阻塞限制性撤销
```

幂等命中仍须先验证当前调用人及查询权，不能因“已有结果”向失权用户返回正文。创建会话在尚无 sessionId 时按实例与账号准入，并保留“宿主已创建但关联未提交”的恢复状态。

#### 接口改动

所有新帧、类型、错误、签名域和能力位先落在 mobile-protocol，再改 Gateway、bridge 和 App。阶段 A 冻结 `account/context/v2`、`platform/lease/v1`、`session/access/v1` 的必需能力集合及独立平台租约/策略契约，见[工程契约](unified-platform-user-permissions/phase-a-contracts.md)；消费者协商接线仍待 B/C，v1 不放宽解析偷偷兼容共享。`authEpoch` 组合与 v1 数值语义分开版本化。

阶段 B 在独立进程提供中心 API 和最小 Web 管理入口，以上游 loopback HTTP 和显式 Tailnet HTTPS origin 隔离于默认 APK 分发服务。真实 Serve 与 App 平台通道由 A-04 验收。手机业务流量仍经 Tailnet 直连 bridge。阶段 E 在当前代码关闭旧 token 的发布写入口。平台 Web 写操作按当前会话授权并记录审计。既有部署按[网关运维](../operations.md)退出旧写者并切换独立分发域。

#### 其他

本轮不建设工作区权限矩阵、会话只读角色、会话转交、自动继承 owner、执行沙箱、远程安装/升级编排、第三方登录、邮件服务或 NAS/OpenFilm 专项。平台签名私钥与现有 APK 离线发布密钥分别管理，部署权限不混用；平台只允许受控 HTTPS/制品引用，不对任意外部 URL 进行服务器代下载。

仍需实施验证的技术条件：Serve 启用和 Android 平台通道 DNS/SNI/CA、真实 DSH 创建/索引水位与模式切换协调、业务操作者到宿主事件的可靠关联、审批缺失 callId 的未知对账、授权与发布崩溃一致性、轮询延迟和租约时间异常、目标 Android 单账号切换/通知/安全存储。它们有明确失败闭合路径，不通过假定已有宿主字段消除。

## 验收check_list

以下是未来实现验收清单，未勾选不表示本轮已执行。

- [ ] 首管只能本机引导；激活/重置一次性且分别 24h/30min；重发失效；本机恢复有审计；并发停用/降级不能删除最后管理员。
- [ ] Web/App 账号统一，用户名唯一；Web 闲置 30min/绝对 12h，App 15min/绝对 30d；刷新轮换不延长绝对期限且复制令牌不能换设备使用。
- [ ] 电脑与手机逐项审核；同手机切账号重新审核；审核、授权、在线和同步状态分别展示。
- [ ] 有效业务访问覆盖账号、实例、登记、成员、手机授权、租约、本机策略与模式/会话规则，管理员无隐式业务权限。
- [ ] 独享全部会话可用但第二成员被阻断；共享只列可访问会话，搜索/总数/运行/归档置顶 ID/子对象没有旁路。
- [ ] App 创建可信归属并先持久化；桌面/历史未知不暴露；初分配只对未归属会话有效；不提供转交。
- [ ] 共享仅 owner 维护，收件人不可再分享；owner 失权不剥夺其他有效收件人；收件人移除不影响其他会话。
- [ ] 模式从不自动切换；独享转共享完整回填；共享转独享遇外 owner/未知/归档障碍拒绝，不丢数据、不借归档绕过。
- [ ] 工作区全部可用，新建不需分配；重命名/取消注册说明全局影响，不删除磁盘和会话、不转移归属。
- [ ] 通知重放/实时、pending、图片/文件/预览、缓存、计划/作业和手机工具均走对象权限及在途围栏。
- [ ] 同会话并发输入有真实 actor 与稳定幂等；审批同答重试、异答冲突、桌面抢答区分受理与最终结算。
- [ ] 平台关闭时有效缓存最多 24h 可用；无新增登记/增权；重启不能延长期限，本机策略过期不可被新手机租约掩盖。
- [ ] 自然过期与主动撤销阻断新请求/推送、不自动批准；已开始任务不强停；离线未确认主机单列，不宣称全局即时撤销。
- [ ] 同 ID 同参复用、异参冲突、旧修订冲突；ACK 丢失查原 ID；持久化失败不发布授权，未知副作用不重放。
- [ ] 新必需协议/授权 schema 在 ready/supersede/快照前拒绝旧端；全新登记不映射旧账号、不继承旧绑定，保留宿主业务资料；未来 schema 在写入前拒绝，回退不复活旧授权。
- [ ] Mac mini 平台仅 Tailnet 可达；Serve 可信 HTTPS 与 Android 独立平台通道实测；origin/证书/域名/路径/重定向严格验证，业务 pin 守卫不放宽。
- [ ] 首钥通过受信 HTTPS 引导；旧钥签署轮换、单调 keyset 与足够验证重叠期；未知 kid、同 kid 换钥、回放和错误 origin 拒绝，失钥/泄露显式重建信任。
- [ ] 租约到期取签发后 24h 与登录绝对到期较早者；15min token 到期不撤有效租约；逐登录撤销集合保留覆盖全部租约和容差，L1 退出不撤 L2。
- [ ] r8 模式 blocked/failed 不自动重试，原模式不变，r9 撤销继续应用；未知转换按原 ID 对账，不把高水位/后续快照当失败操作成功。
- [ ] create/fork 取可信创建者且默认私有；无宿主幂等证据不重放；空会话复用不得覆盖他人 ACL，fork 历史复制有提示。
- [ ] App 仅一个已保存登录态，安全保存成功才发布；退出持久围栏先行，清缓存/原生通知/inbox/快捷动作，失败后重启仍不恢复旧账号，保留安装级密钥。
- [ ] 三产品独立发布，App 原签名链保留；仅管理员 Web 可写，旧 token 不绕过；同版本制品不可覆盖、App 构建号单调；DSH 仅盘点、无远程升级任务。
- [ ] 发布/撤回每阶段崩溃后按原 operationId 和 live 摘要对账，目录与下载字节一致；DB 失败但清单已切换时保留 unknown，不覆盖未知 feed。

## 影响范围

| 模块 | 预计修改 | 文档与消费者 |
| --- | --- | --- |
| mobile-protocol | 新平台账号/租约/策略/操作类型，账号上下文 v2、会话 ACL、签名域与错误/能力 | 三产品全部消费者；同步共享协议、兼容与安全规范 |
| Gateway | SQLite 增量模型、账号与登录、安全会话、登记/审核、签名/控制同步、Web、版本目录、审计及本机引导 | 运维、部署资产、用户管理页、App/bridge 客户端；旧 token 管理面退出绕过路径 |
| bridge | 注册平台、可信 principal、策略存储、对象访问服务、会话归属/共享、持久幂等审计、异步围栏、重新登记与本机入口限制 | sessionController/审批/文件/通知/phone/provider 适配；宿主可选能力缺失时明确不可用 |
| App | 平台独立客户端与账号设备登记、授权引导、单账号切换及账号数据隔离、共享管理、失权退役、通知/缓存清理、版本提示 | TS/store/transport/native/Headless 分层；安全存储/原生行为需要新 APK 和真机验收 |
| 运行环境 | HTTPS、持久卷/密钥、备份与时钟、Tailnet 连接、控制面出站可达性 | 不自动重启现有服务；真实部署和升级另行授权执行 |

阶段 A 已交付共享协议、测试和隔离探针。阶段 B 已交付并复核 Gateway 中心控制面。阶段 C 已交付独享消费端的隔离实现。首次固定 owner 实例级独享按用户确认的验收拆分推进：本轮补充生产 provider 装配（默认关闭）、原历史 catalog 核对、协作写者准入、本机提交恢复矩阵，以及整域认领、checkpoint、手机绑定供给、App 中心派生 binding 与跨产品集成探针（隔离验证）。实测原根仍有独立写者、独立恢复域高水位未接生产、真实设备链路未获准，A-04/C20 与工作项 20 仍待验。逐项状态见[阶段 C 实施证据](unified-platform-user-permissions/phase-c-evidence.md)。阶段 D 工作项 21–29 已交付隔离实现。D-01～D-13 的整改在[阶段 D 第二轮独立复核](unified-platform-user-permissions/phase-d-review.md#10-整改独立复核2026-11-19第二轮)中获得隔离工程条件通过。真实共享会话、显式双向转换及宿主准入仍待验收。阶段 E 管理页面、发布对账、版本库存进入独立验收，证据和 A–E 剩余条件见[阶段 E 交接](unified-platform-user-permissions/phase-e-evidence.md)。

## 工作项拆分

估算以 1 人日=8h。原 36 项为 **288h / 36 人日**。阶段 C 增列宿主生产支撑 56h，调整后合计 **344h / 43 人日**。估算含各项隔离测试与文档，部署排期和外部环境等待另计。持续按实际宿主版本及可接管入口更新估算。

| 阶段 | 工作项 | 小计 | 完成门槛 |
| --- | --- | --- | --- |
| A 契约与宿主验证 | 1–6 | 48h | 分开契约/隔离研发准入与真实能力启用：协议与路线有据、缺口与后续接口明确即可按用户授权进入 B 隔离研发；A-04/A-05 未通过则实际能力持续阻断，不把完整 A 标通过 |
| B 账号控制面 | 7–13 | 56h | 隔离账号/会话/审核/授权/撤销事务及中心 ledger/outbox/ACK 协议可验证，提供测试管理入口；真宿主持久 ACK 依赖 C/宿主 authority；不启用真实业务签发 |
| C 独享闭环 | 14–20、C-H1～C-H7 | 112h | 单账号登录登记到直连、失权及原生重启退役的真实闭环；必须满足 A-04 与所依赖 A-05 能力，不能用测试 adapter 代替 |
| D 共享对象隔离 | 21–29 | 72h | ACL、fork、模式转换与全部内容出口一致；宿主支撑可提前隔离研发，真实启用须逐项满足 A-05，缺能力则初始模式/转换/依赖授权不可用 |
| E 管理体验与版本目录 | 30–36 | 56h | 完整 Web、发布对账、版本库存与全链验收；启用新版本前关闭旧写入口 |

2026-11-18 用户已授权上述研发前置调整，详细范围、B7–13 输入、A05-01～12 的 B/C/D 工作包映射与停止点见[阶段 B 隔离准入](unified-platform-user-permissions/phase-b-entry.md)。表内前置表示研发成果可消费，不能一律解释为前阶段已经实机上线；真实能力启用条件仍必须满足。原工作项 5 的 8h 不包含生产 catalog/全写者围栏/authority 的实现，新增支撑工作需另拆分估算，不能维持 288h 而漏算。

| 序号 | 工作项 | 估时 | 前置 |
| --- | --- | --- | --- |
| 1 | 冻结角色/状态/错误、平台/本机数据结构及示例 | 8h | 本设计 |
| 2 | 冻结签名字节/挑战、时间、keyset 轮换与新握手协议 | 8h | 1 |
| 3 | 验证平台独立通道（原 Serve HTTPS；2026-11-20 起控制面改为公网 HTTPS，见[公网控制面](public-control-plane.md)；业务面仍验 Android 内嵌 Tailnet） | 8h | 2 |
| 4 | 验证宿主 create/fork 返回、空会话复用及未知恢复证据 | 8h | 1 |
| 5 | 验证完整枚举与桌面创建协调，确定模式转换可用条件 | 8h | 4 |
| 6 | 冻结控制高水位/操作状态、逐登录撤销与崩溃测试矩阵 | 8h | 1、2、4、5 |
| 7 | Gateway 新 schema/事务、未来版本拒绝与本机首管 | 8h | A 契约/隔离准入（见阶段 B 交接）；不等待 A-04/A-05 真实能力全通过 |
| 8 | 用户/口令/激活/重置、限流与恢复 | 8h | 7 |
| 9 | Web Cookie/CSRF、最后管理员、最低管理入口 | 8h | 8 |
| 10 | App 登录刷新、设备证明、轮换与安全重试服务端 | 8h | 8 |
| 11 | 实例与账号手机登记审核、成员/手机授权 | 8h | 9、10 |
| 12 | 租约/签名策略、逐登录撤销记录和清理边界 | 8h | 11 |
| 13 | 控制操作/outbox、长轮询、持久 ACK 与失败隔离 | 8h | 6、12 |
| 14 | bridge 平台信任/注册/策略持久化与新握手 | 8h | B 的信任/策略/控制接口；隔离实现不等待真实 Serve/设备，实际启用另验 |
| 15 | bridge 独享准入、业务入口与内容发布围栏 | 8h | 14 |
| 16 | App 平台独立网络客户端、账号登录和安全存储 | 8h | 3、10、14 |
| 17 | App 登记/实例授权/绑定与有效租约直连引导 | 8h | 15、16 |
| 18 | App 单账号 scope、退出/切换及安装身份生命周期 | 8h | 17 |
| 19 | 原生通知记录/inbox/动作退役、Headless 启动围栏 | 8h | 18 |
| 20 | 独享离线/续期/撤销/换号及新版本启用闭环验证 | 8h | 15、19、A-04、C-H7 |
| C-H1 | 接管同一原持久域，绑定正式 provider、宿主版本和启动代次 | 8h | A-05 路线复核 |
| C-H2 | 合并原历史、冷库存与恢复中的记录，识别漏项并阻断提交 | 8h | C-H1 |
| C-H3 | 协调桌面、CLI、后台及恢复写者的准入与持久 flush | 8h | C-H1 |
| C-H4 | 实现有序停机、接管、重启恢复与外部写者失效围栏 | 8h | C-H3 |
| C-H5 | 协调对账原操作，原子提交初始独享及限制性控制结果 | 8h | C-H2、C-H4 |
| C-H6 | 核查中心生产能力接入与失效规则，验证配置不能替代宿主证据 | 8h | C-H5 |
| C-H7 | 验证实际组合提交前后崩溃、回退及原 ID ACK 对账 | 8h | C-H5、C-H6 |
| 21 | 会话创建/fork 意图、归属提交和未知恢复 | 8h | 4、14/15 的 Principal/authority 接口；宿主支撑可提前隔离实现，不等 C20 实机闭环；真实发布须通过 A-05 |
| 22 | owner/共享 ACL 与在线一次性变更回执 | 8h | 21 |
| 23 | 双模式转换、控制失败与并发撤销隔离 | 8h | 5、13、22 |
| 24 | 首次分配及未知会话最小元数据管理 | 8h | 21、23 |
| 25 | 列表/搜索/分页/历史/子对象统一访问判定 | 8h | 22 |
| 26 | pending/通知实时与重放、按收件人退役 | 8h | 25 |
| 27 | 文件/附件/预览/缓存与在途 IO 围栏 | 8h | 25 |
| 28 | 真实 actor、队列幂等、共享审批/答题竞争证据 | 8h | 21、26、27 |
| 29 | App owner/收件人共享界面及 fork 提示 | 8h | 22、26、28 |
| 30 | 完整管理 Web 概览、用户/设备/实例页面 | 8h | D、9 |
| 31 | 模式/初分配/逐主机状态与审计查询交互 | 8h | 24、30 |
| 32 | 发布目录/不可变上传及账号授权，关闭旧 token 写路径 | 8h | 7、30 |
| 33 | 发布/撤回文件与数据库对账、故障恢复 | 8h | 32 |
| 34 | 三产品版本库存、兼容提示与只读分发衔接 | 8h | 33 |
| 35 | 重新登记/回退操作说明、越权/重放/崩溃集成回归 | 8h | 20、23–28、33、34 |
| 36 | 多设备联调记录与受影响当前指南/生成产物收口 | 8h | 29、31、35 |

单项实施若超过 1 天，须进一步拆分，不能以该估计减少覆盖。真实 Android/Mac/Windows 多设备、离线/锁屏/切网和目标 DSH 版本验收另列环境清单；发现宿主能力缺口应调整工作量，不编造已支持字段。

## 主要功能场景&自测场景check_list

| 场景 | 正常操作 | 异常/竞争与预期 |
| --- | --- | --- |
| 首管/邀请 | 本机引导→24h 激活→创建用户 | 公开抢首管、激活重用/过期、并发最后管理员降级均阻断 |
| 登录 | Web 登录、App 持钥轮换 | Web 超时、App 满 30d、改密后旧会话、无钥复制；均要求重登/拒绝，不误伤其他账号 |
| 同手机双账号 | A/P 审核授权，切 B 申请新登记 | B 不继承 A 审核、绑定和通知；撤销 A 登记不撤 B |
| 实例准入 | A+已批手机+H 成员/手机授权 | 仅审核无成员、仅成员无手机授权、错 host/公钥/代次拒绝 |
| 共享与未知会话 | A 创建 S，B/C 只见自己的；桌面 S0 待初分配 | 直接猜 S、搜索计数/归档 ID/通知重放/文件坐标旁路拒绝，未知不泄漏标题 |
| 显式会话共享 | A 把 S 给 B，B 可看全部并操作 | C 拒绝；B 改共享名单/转交拒绝；A 移出后 B 有效授权仍可用 |
| 共享撤销竞争 | A 移除 B，B 其他会话继续 | B 在途附件、答案、延迟历史/图像不发布；撤销后恢复不能复活旧请求 |
| 模式 | 独享 A→显式共享→加 B | 第二成员不自动切换；只剩 A 不自动独享；隐藏/归档外 owner 阻断回独享 |
| 并发输入/审批 | A/B 各发一次、记录真实 actor；首个有效答案 | 附件耗时打乱准入、同 ID 异参、相同/不同答案、桌面先答、缺 callId 均不虚构成功 |
| 中心故障 | 中心离线，有效租约/策略内直连 | 24h 到期/策略更旧/时钟异常拒绝；不续命、不新增授权、不强停已开始任务 |
| 同步失败 | 操作持久化→主机应用→ACK | 写盘失败、ACK 丢失、旧 revision、主机离线显示失败/待核实，不换 ID 重放 |
| 新建落盘失败 | 宿主创建后 owner/结果提交成功 | 提交失败保留已创建/未知证据并隔离，不重复创建、不向其他账号公布 |
| 手机资源 | 目标账号登记与来源/资源权限均有效 | 共享会话/管理员身份不自动授予屏幕、文件、日历或其他手机资源权限 |
| 版本发布 | 三产品独立发布、App 签名+摘要、主动升级 | 同 target 覆盖、倒退构建号、坏签名、误报离线安装版本拒绝/标过期 |
| 新版本启用/回退 | 新账号、实例/手机重登审核，保留工程与业务数据 | 不做旧 owner 映射；旧绑定导入、旧程序碰新库、备份复活授权、未知任务重放拒绝 |
| 平台网络/信任 | 公网 HTTPS origin + 系统 CA/主机名；业务仍 Tailnet+pin；K1 验证 K2 更新。源码未改前的 Serve 世代见历史契约 | DNS/SNI/CA 失败、错误 origin 重定向、未知 kid/同 kid 换钥、旧 keyset 回放均拒绝 |
| 登录与租约边界 | 仅剩 2h 的登录签不超过 2h；L1/L2 同账号不同端 | 15min token 过期不误撤租约；L1 退出仅撤 L1，撤销记录保留覆盖最晚租约与容差 |
| 模式失败后撤销 | r7→r8 blocked→r9 撤销，维持 r7 模式应用 r9 限制 | 不自动重跑 r8，不让快照带入失败目标；r8 unknown 时仍可撤销但不能新增依赖目标模式的权限 |
| 分支与空对象复用 | B 从 A 共享会话 fork，新会话归 B 且私有 | 不继承共享名单；A 无自动访问权；已有他人 ACL 的空会话不能归 B，未知调用不重发 |
| 账号退役/重启 | 退出 A→持久围栏/清理→登录 B；保留安装密钥 | 保存/删除失败、进程崩溃、迟到 PendingIntent/原生 inbox、Headless 重启均不恢复 A 或借 B 发答案 |
| 发布崩溃对账 | 不可变上传→prepared→live 切换→账本审计，原 ID 重试 | 每阶段故障、DB 最终提交失败、ACK 丢失、两摘要不匹配均核对真实下载；未知不误报失败/覆盖重发 |

实施检查遵循[仓库规则](../../../AGENTS.md)：protocol 改动先构建共享包，运行协议及受影响三产品检查；bridge/Gateway 源码变化重建并审阅跟踪的 lib；App 原生变化生成新 APK，设备验证另记。原设计文档检查与阶段 A 实施验证分开记录；阶段 A 的实际构建、类型检查、测试、文档/新增文件审阅见[阶段 A 证据](unified-platform-user-permissions/phase-a-evidence.md)。后续消费者尚无实现的故障测试仍属待执行，不因矩阵已冻结就标记通过。

## 接口文档

以下路径与字段保留产品接口草案。阶段 B 已实现的路径、字段和权限请查阅[阶段 B 契约](unified-platform-user-permissions/phase-b-contracts.md)。示例中的 H/A/B/S 为身份占位符。服务端从可信会话和签名上下文推导 actor、账号角色与当前手机登记。

### 1. 通用鉴权、状态和错误

Web 用安全 Cookie；App 用短期访问凭据并为设备敏感接口提供上下文绑定的持钥证明；bridge 控制面用已批准实例密钥证明、请求 nonce 和防重放窗口。管理控制、会话共享及有副作用业务请求校验 `operationId` 与参数摘要，涉及可变对象的请求校验对应 `expectedRevision`；登录/令牌消费按其专用认证和一次性事务处理，不机械套用管理 CAS。读列表使用有界 limit/cursor，并校验游标主体及修订，不支持跨账号复用。

| HTTP / 业务错误 | 含义与客户端处理 |
| --- | --- |
| 400 `request/invalid` | 格式、枚举、长度或用途不符；不修改状态 |
| 401 `auth/invalid`、`auth/expired` | 登录/持钥/签名无效或过期；重新认证，不自动降级 |
| 403 `permission/denied`、`device/not-approved` | 管理角色、成员/登记/手机授权或 owner 条件不符 |
| 404 `resource/not-found` | 对无访问权会话不泄漏存在性；已可读共享成员修改 ACL 可明确返回权限拒绝 |
| 409 `revision/conflict`、`operation/conflict` | 旧修订或同 ID 异参；刷新/查原操作，不能覆盖 |
| 409 `instance/mode-blocked`、`account/last-admin` | 模式转换或最后管理员约束不满足，返回最小阻断信息 |
| 429 `rate/limited` | 请求过多，按 Retry-After 退避 |
| 503 `authority/unavailable` | 需要在线新增/变更授权但中心不可达；不回落为离线增权 |

业务 RPC 使用等价共享错误类型，不把 HTTP 状态码直接混入现有帧结构。管理错误只含允许的对象 ID/修订/状态，不夹带会话内容或密钥。

### 2. 平台账号与自助 API

| 方法与拟路径 | 输入 | 输出/限制 |
| --- | --- | --- |
| `POST /api/v1/auth/challenges` | clientType、用途及设备/实例标识与公钥（按用途限定） | 短期单次 challengeId/nonce/有效期；按来源和主体限流，不由此授信 |
| `GET /api/v1/trust/keys` | 首次引导仅受信 HTTPS；轮换携当前已信任版本 | 平台签名公钥/keyset 及旧钥签署的轮换证据；不包含私钥，不信任未验证 kid |
| `POST /api/v1/trust/time` | 严格 `PlatformTimeRequest`、受信原 origin、禁止重定向；无需业务凭据但限流 | `platform-time` 签名完整响应，无缓存；绑定 challengeId/nonce/origin/audience，仅引导可信时间，不授业务权 |
| `POST /api/v1/auth/login` | 用户名、密码、clientType；App 公钥与挑战证明 | Web Cookie/会话期限；App 15min 访问凭据、30d 绝对刷新期限；不授实例业务权限 |
| `POST /api/v1/auth/refresh` | 当前刷新凭据与设备证明 | 轮换凭据，绝对到期不延长；旧轮换重放拒绝 |
| `POST /api/v1/auth/logout` | 当前会话 | 撤销当前端；App 相关业务凭据撤销同步状态，不影响其他端 |
| `POST /api/v1/auth/activate` | 一次性激活凭据、新密码 | 原子设密/消费，返回成功后登录；24h 到期或已消费拒绝 |
| `POST /api/v1/auth/reset-password` | 一次性重置/恢复凭据、新密码 | 原子消费，撤销全部旧会话和业务凭据；期限 30min |
| `POST /api/v1/me/password` | 当前密码、新密码、当前会话 | 改密并撤销该账号旧会话/业务凭据；重新登录 |
| `GET /api/v1/me`、`GET /api/v1/me/instances`、`GET /api/v1/me/registrations` | 当前会话、分页 | 本人资料、本人实例/登记及审核/授权/同步状态；不能查询其他用户会话 |
| `POST /api/v1/registrations/phones` | deviceId、公钥、名称、设备版本及持钥证明 | 新 registrationId、pending 状态；accountId 从当前登录提取 |
| `POST /api/v1/business-leases` | hostId、registrationId、当前登录与设备挑战证明 | 签名 lease、loginSessionId/loginAbsoluteExpiresAt、expiresAt=min(issuedAt+24h,登录绝对到期)、所需策略修订；签发与逐登录撤销串行 |

激活/重置链接由管理员手工交给用户，前端避免凭据进入 Referer、第三方资源与访问日志；服务端只存摘要，不依赖邮件发送集成。未审核 App 可登录并查看自身登记进度，但不能获得业务租约。

### 3. 管理 API 与控制面

| 方法与拟路径 | 输入/操作 | 输出与授权 |
| --- | --- | --- |
| `POST /api/v1/admin/users` | operationId、username、displayName、role | accountId、invited、24h 激活链接；仅管理员，明文一次性凭据仅首次响应 |
| `POST /api/v1/admin/users/{id}/invitations` | operationId | 重新邀请并失效上一激活链接 |
| `POST /api/v1/admin/users/{id}/password-resets` | operationId | 30min 重置链接，不读取原密码 |
| `GET /api/v1/admin/users`、`GET /api/v1/admin/registrations`、`GET /api/v1/admin/instances` | 筛选、limit/cursor | 最小管理元数据，含期望/应用/在线状态 |
| `POST /api/v1/admin/control-operations` | operationId、type、target/参数、expectedRevision | 202 submitted/pending_sync，operationId、期望修订；中心本地变更可直接返回其已提交结果，主机相关仍等 ACK |
| `GET /api/v1/operations/{id}` | 操作 ID、有效调用身份 | 状态、期望/已应用修订、允许的错误、最后核实时间；操作者或有相应管理查询权者可查 |
| `GET /api/v1/admin/instances/{hostId}/unassigned-sessions` | 分页/新鲜度条件 | 仅未归属 sessionId、工作区、创建时间/状态；不含标题/正文；主机离线标数据时间 |
| `GET /api/v1/admin/audit` | 账号/主机/operation/time 筛选、分页 | 最小审计元数据，无正文/原始凭据 |
| `POST /api/v1/bridge/registrations` | hostId、公钥、版本、本机接入确认、私钥证明 | 全新待审核登记/挑战；无旧账号映射，不凭请求自动获成员或模式切换 |
| `GET /api/v1/bridge/control` | 实例证明、appliedPolicyRevision、controlCursor、未终结 operationId | 仅含有效模式的签名策略、逐登录撤销/幂等操作、服务端时间及期限；独立推进限制性变更 |
| `POST /api/v1/bridge/control-acks` | operationId、status、resultRevision/controlCursor、持久结果或阻断/未知证据摘要、实例证明 | 成功/blocked/failed/unknown 分别对账；重复 ACK 幂等、修订倒退/错 host 拒绝；高修订不替代旧操作结果 |
| `POST /api/v1/bridge/share-authorizations` | bridge 证明及 owner 租约/操作证明、sessionId、目标名单摘要、expectedAccessRevision | 当前授权核验后的单次短期回执；不能代替本机 owner/ACL 检查 |
| `POST /api/v1/bridge/reports` | 实例证明、库存版本、最小操作/审计事件、去重 ID | 汇报确认；不上传会话正文或文件 |

创建/邀请/重置的幂等账本只保留账号、凭据 ID、期限和已签发状态，不保留一次性链接原文供重复取回。首次响应丢失时查询原操作确认账号是否已创建，再由操作者明确重发新链接并使上一条失效，不重复创建账号。刷新会话的短时重试回包只允许绑定原账号、设备证明和请求上下文的有界内存缓存；持久化仍只存令牌摘要，崩溃后无法安全重发则要求重新认证，不撤销无关会话。

控制 `type` 首期列举：`user.profile.set`、`user.status.set`、`user.role.set`、`registration.approval.set`、`registration.status.set`、`instance.approval.set`、`instance.status.set`、`instance.member.set`、`instance.phone-grant.set`、`instance.mode.set`、`session.owner.assign`。每种类型有严格独立参数校验和当前权限检查，不允许任意 RPC/脚本或 `session.owner.transfer`。

账号/设备跨多实例撤销可建立父操作和逐主机子项，父项展示各 ACK；不把一台确认当全部已生效。服务器端本地生效的停止签发与主机内容停止分别显示，不能只有一个模糊 success。

```json
{
  "operationId": "op-101",
  "type": "instance.member.set",
  "hostId": "H",
  "accountId": "B",
  "enabled": true,
  "expectedRevision": 7
}
```

```json
{
  "operationId": "op-101",
  "status": "pending_sync",
  "desiredRevision": 8,
  "appliedRevision": 7
}
```

主机持久应用 ACK 后原操作变为 `applied/resultRevision=8`；丢 ACK 时查询原 ID。同 ID 异参或原策略已不为 7 返回 409；同 ID 同参重试先返回原结果，不因修订已推进而重复执行。正式实现可把 type 参数放入判别联合的 payload，需同步共享类型和消费者，不能改变上述语义。

### 4. App 与 bridge 业务 RPC

| 拟新增/修改 | 输入与输出 | 必须拒绝的情况 |
| --- | --- | --- |
| 账号上下文 v2 / 新握手 | 平台 lease、设备证明、必需能力；输出可信账号/登记/host/binding、模式/作用域和代次 | v1-only、错 host/设备、旧代次、过期策略，且拒绝发生在 ready/替换连接/快照前 |
| `session/access/get` | sessionId；输出 owner、当前共享名单、accessRevision、canManageSharing | 无访问权不泄漏存在；共享成员只读名单，无管理权 |
| `session/access/set` | sessionId、sharedWith、expectedRevision、operationId；返回已提交 ACL 与新修订 | 非有效 owner、无效/跨实例收件人、中心不可达、旧修订或异参重放；不支持 owner 参数转交 |
| 原会话/交互/文件/任务 RPC | 不接收可信 owner 代填；统一 principal→对象→action→异步围栏 | 直接 ID、子对象、分页游标、缓存/迟到发布绕过均拒绝；已有能力缺失仍按现行协商 |

共享名单正常例：A 对 S 的修订 4 提交 `sharedWith=[B]`，平台资格核验后 bridge 持久化为 5，A/B 可访问。边界例：B 将 C 加入、A 提交旧修订 4、C 已不属于实例，均拒绝；响应丢失用原 operationId 查询/重试，不生成第二次名单变更。删除一个收件人不等于删除会话或撤销其全部实例权限。

### 5. 版本 API

| 方法与拟路径 | 输入 | 输出/限制 |
| --- | --- | --- |
| `GET /api/v1/releases` | product、当前版本、平台/架构 | 已发布版本与兼容提示；App 下载与原签名清单接口继续复用，不因新平台账号破坏现有分发真实性 |
| `POST /api/v1/admin/artifacts` | 管理员 Web 会话/CSRF、operationId、产品/目标、文件字节、摘要/签名元数据 | 经校验的不可变 artifactId/摘要/大小；大小限制、同名异字节覆盖和任意 URL 代取拒绝 |
| `POST /api/v1/admin/releases` | product/version、App versionCode、artifactIds、兼容声明、operationId | draft releaseId；只引用已校验不可变制品，仅管理员 Web 写授权 |
| `POST /api/v1/admin/releases/{id}/publish` | operationId、expectedRevision | 校验/发布结果；APK 签名、摘要、构建号及不可覆盖约束失败拒绝 |
| `POST /api/v1/admin/releases/{id}/withdraw` | operationId、expectedRevision、原因 | 停止推荐/新下载；不执行手机卸载或远程回退 |
| `GET /api/v1/admin/version-inventory` | 产品/实例/登记筛选、分页 | 最后上报版本及时间；DSH 只读库存/兼容，不提供安装动作 |

版本目录是统一管理入口，下载资产、APK 签名算法及本地构建/签名工具沿用真实契约；旧 token 上传脚本不能直接沿用为平台写通道，首期发布写入使用 Web。发布/撤回响应丢失查询原 operationId，返回 unknown 时展示对账状态，不能当最终失败重发。正式实现需同步[独立发布规范](../../releases.md)和对应运维说明。没有版本发布操作、部署或真机证据时，页面不得展示“已安装/已升级/已验收”。
