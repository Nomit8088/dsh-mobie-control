# 公网平台与 mobile/v3 契约

Bot 的发布、状态、偏好和点击解析沿用现有端点。任务扩展仅在各端与当前登记订阅均支持时启用 `bot/task-milestone`、`bot/task-attention`、`bot/task-result`。数据载荷不含业务正文。原生工作台按 `interactionKey` 关联同一交互，由 `interaction/closed` 结算。收到 Bot 进度不能批准工作台操作。

状态：当前维护。适用于 Gateway 控制面、托管 App 和配置平台的 Bridge。部署、管理和恢复操作见[网关运维](../gateway/operations.md)。共用业务方法和 APK 分发见[共享协议](protocol.md)。

## 独立本地审核

节点通过 `POST /api/v1/bot-nodes/report` 的 `capabilities.localReview: true` 声明支持。安装状态、健康和用量不进入普通目录。严格旧网关明确返回 `400 request/invalid` 时按扩展逐项回退，鉴权和网络故障不触发协议降级。[共享类型与校验](../../packages/mobile-protocol/src/bot-local-review.ts)

| 接口 | 权限和行为 |
| --- | --- |
| `POST /api/v1/bot-nodes/review-status` | 经批准、启用且已报告能力的节点，用 `bot-node-control` 证明绑定请求。上报当前代次、采样时间、状态、引擎、审批级别、候选标识与展示信息、探测耗时和本进程计数。接收端保留最新快照，相同样本重传返回原接收时间，旧样本或同时间异内容报冲突。 |
| `GET /api/v1/admin/bot-nodes/{nodeId}/review` | 管理员读取配置、可选账号、节点支持与联系状态、期望和应用修订、最近观测及剩余有效期。`appliedReviewRevision` 对应已应用快照内的审核修订。`policyCurrent` 另验节点代次、期限、限制性投递及最近控制同步。 |
| 同路径 `POST` | 管理员同源会话及 `x-csrf-token`。提交 `expectedRevision`、`enabled`、`reviewerKey` 和 `accountIds`。写事务按审核修订核对权限与候选，保存、审计并入队，内容不变不重复投递。响应含 `settings`、`desiredRevision`、`appliedRevision`。 |

`GET /api/v1/bot-nodes/control` 对兼容节点签发完整的 `bot-policy.localReview`，内含 `revision`、`enabled`、`reviewerKey` 和排序去重的 `accountIds`。关闭、撤权和换模走限制性投递。节点验签应用并使旧绑定失效后向 `POST /api/v1/bot-nodes/control-acks` 回执。重新注册后先核对新能力，待投递和对账都过滤不兼容的扩展。健康与控制同步分别按 60 秒检查，探测成功不能延长授权。参见[管理台操作](../gateway/operations.md#独立本地审核)。

## 独立审批事件

App 在查询事件能力时发送 `x-cetus-private-approval: 1`，仅在同一连接代次明确回显后才在事件流鉴权帧声明支持。新节点沿用 `bot/confirm-request` 并附 `privateApproval: true`。网关将独立目标单独封装，实时、重放和撤销均筛选支持端。普通事件保持原格式。此类独立待办不转发到旧 FCM 或 Webhook。

事件号按节点、Bot、话题和本人原确认号稳定生成。Bot 连接与平台事件流共用去重依据。独立审批可由先到的一路展示，后台要求偏好加载完成、已开启后台事件并有运行中的保活服务。普通 Bot 连接消息不因此新增后台展示。前后台都遵守免打扰、目标静音与隐私设置。

[运行端通知服务](../../packages/bot-runtime/src/private-service.ts)按原连接在内存保留最近 2,048 项有效申请的事件号、会话绑定和连接器坐标。清题或删题后原卡已消失时，仅向先前发送申请成功、会话未变且当前仍获授权的连接发送同号撤销。撤销不带审批正文。网关先收到撤销会阻止迟到发布，但此前没有原事件时无法代替节点通知原连接。

通知中心在当前登录进程中保留最近 2,048 个撤销标识，先撤销再到达的同号提醒不计未读。已展示时按目标和事件移除横幅、紧急标记、原生通知与点击凭据。原聚合通知仍可见时可静默替换为其他有效卡。撤销不等于读完整个 Bot。系统回收进程后点击按[原生点击流程](../../apps/mobile/modules/dsh-mobile-native/README.md#后台连接系统通知与控制提示)重新核实。提醒不能替代原卡授权、有效期与当前修订检查。参见[私聊业务协议](protocol.md#私聊记录与审批)。

## 网络与信任

- 浏览器、App 和 Bridge 使用同一个预配置的公网 HTTPS DNS origin。App 的平台请求走 Android 系统网络。客户端使用系统 CA 和主机名验证，禁止重定向。`parsePublicPlatformOrigin` 只接受公网 DNS 名称和默认 HTTPS 端口 443，规范化为不带端口的小写 origin。IP、`ts.net` 及其子域、用户信息、路径（含结尾 `/`）、查询和片段均不接受。Gateway 平台进程在 IPv4 loopback 接受同机反代请求，反代保留原 `Host`。
- 手机获准入网后，经 App 内嵌 Tailscale 直连精确 `wss://…/mobile/v3` 路径。业务连接校验独立的 Bridge SPKI pin 和登记的宿主公钥。平台 Cookie/Bearer 留在控制面。托管 App 匿名从同一 Gateway 公网 origin 查询签名清单和下载 APK，见 [APK 更新协议](protocol.md#apk-更新分发)。
- 平台签名信任分两层，见下文[签名信任与密钥轮换](#签名信任与密钥轮换)：运维提供的 root 钥只签 keyset 文档和 root 轮换声明；Gateway 自动生成并轮换的 leaf 钥（`dsh`、`bot` 两域）签所有对象。`GET /api/v1/trust/keys` 返回 root 签名的 `{keyset, rootChain}`，首次接触在同 origin 上为配置的 `platformId` 固定 genesis root，之后只接受该 root（或由它签出的轮换链）签名的更高版本。
- `POST /api/v1/trust/time` 接收 `{schemaVersion:1,challengeId,nonce,origin,audience}`。签名回复完整回显请求，`serverTime=issuedAt`，有效期至多 60 秒。可信时间取保守上界，同一 boot 内按单调时钟推进并持久保留高水位；重启、显著回拨或高水位失配时重新在线引导。签发时钟误差上限 5 秒；到期瞬间即拒绝。信任端点不带 Cookie 或 Bearer。

实现见[公网 origin 与对象契约](../../packages/mobile-protocol/src/platform.ts)、[时间校验](../../packages/mobile-protocol/src/platform-time.ts)和 [Gateway HTTP](../../packages/gateway/src/platform-api.ts)。

## Bridge 持久控制连接

Bridge 先用原有主机证明请求 `GET /api/v1/bridge/control`，首次与故障恢复使用 `waitMs=0`。只有成功响应带有 `X-Cetus-Control-Stream: cetus.control.v1` 才尝试同一 origin 的 `wss`。专用路径为 `/api/v1/bridge/control-stream`，子协议为 `cetus.control.v1`。升级使用该路径的一次性 `host-control` 挑战与 `host-proof`，`X-Platform-Poll` 编码的规范负载为 `{"protocol":"cetus.control.v1"}`。Gateway 消费挑战并验证固定主机身份，禁止浏览器 Origin、Cookie 和 Bearer。

[控制帧定义](../../packages/mobile-protocol/src/control-stream.ts)只允许串行 JSON 文本读取。每条连接的 `seq` 从 1 递增，`afterCursor` 取已提交游标，`reconcileOperationIds` 最多 16 个不同的原操作号，`waitMs` 至多 12 秒。回复含相同 `seq` 和原 `poll` 结构。每次读取都复核主机密钥，等待中仍每秒检查变更，发现策略或撤权立即返回。空闲时也返回带授权状态的快照作为心跳。仅完整校验和处理后的快照可以推进检查点。ACK 继续使用单独证明的 HTTPS POST，丢失回执按原操作号对账。

升级失败或断流时退回立即返回的 HTTPS 读取。认证拒绝和限流先按错误退避。新认证的 HTTP 轮询可以接替半开的通道，迟到结果无法释放新轮询。客户端重新协商前仍可使用最长 25 秒的旧协议长轮询。手机业务、Bot 数据和文件不经控制连接转发。

## Skill 元数据

平台库 v21 新增归属、授权、上传占位、候选、不可变发布、确认、操作回执、定向分发和安装记录。见[迁移与回退](../gateway/operations.md#回退前检查)。[内部服务](../../packages/gateway/src/platform-skills.ts)在写事务中复核当前身份、授权与期望修订。相同主体、方法和操作号只接受相同规范参数，重开后仍能对账。确认绑定变更摘要和本人，五分钟内可消费一次。

编辑修订归单个 Skill，目标流按主机或节点独立递增。主机同名只占一个位置，节点按账号、Bot、空间隔离。安装回报须匹配当前分发、期望修订、版本和实装树摘要。回执丢失按原操作号查询。已回报未知时停止重发，在许可有效期内用新操作号补报同一分发的确切结果。撤销目标后停止签发。v22 增加分块日志。[上传服务](../../packages/gateway/src/platform-skill-uploads.ts)将预留与提交分成两个短事务，文件读写和整包验证在事务外进行。文件校验后复用候选写入，保留基线和冲突状态。

[审核与签名分发](protocol.md#审核与签名分发)复用 v22。候选回执保留首次目标，配置回执保留自动策略摘要，分发许可按端点与分发 ID 保存在操作表的内部 `permit` 记录。发布证据与版本一起写入，确认消费、修订推进、目标变更和业务回执共用一次提交。独立见证按原顺序恢复。编辑竞争保留旧稿为冲突候选，拒绝不改变当前发布。依赖变化会为仍待发或延后的引用项分配新游标。已应用、失败和未知的记录不因重复拉取自动重发。唯一例外是游标 0 的计划：它表示端侧没有本地实装证据，此时当前已应用的安装和回退会重新签发给原目标。

v23 增加[删除修订](../../packages/gateway/src/platform-skill-schema.ts)表 `platform_skill_removals`，`platform_skills` 增加 `retired_revision` 与 `ignored_upstream_release_id`，安装状态增加 `removed`。[生命周期服务](../../packages/gateway/src/platform-skill-lifecycle.ts)实现：

- **回退**：维护者选择同一技能的历史发布，重新核对依赖、目标授权与本机卸载记录后，把当前版本指回该发布并以 `rollback` 动作、更高的目标修订重新下发。不新建版本，发布记录不可变。待审候选转为冲突。
- **本机卸载**：目标所属账号对自己的单个端点卸载，写入一条本机删除修订，原安装位改指向 `remove` 分发。该范围之后的发布、配置和依赖重发都不会再安装，直到本人恢复。端点回报 `removed` 前安装位仍归原技能，同名的其他技能不能顶替。
- **全局下架**：维护者写入全局删除修订，所有安装位改发 `remove`。下架期间不签发安装许可，候选、上传、配置、回退和复制均以 `revision/conflict` 拒绝。旧回报、旧许可和旧回执指向已被替换的分发，统一以 `permission/denied` 拒绝。
- **恢复**：恢复在同一行写入恢复修订，不删除记录。本机恢复按当前发布重新安装该范围，全局恢复为未本机卸载的目标重新安装。下架期间不能做本机恢复。
- **复制与上游跟踪**：复制要求上游可见且允许复制，新个人技能以上游发布的同一制品生成自己的首个发布，不自动安装。列表对副本给出上游状态与是否有本地修改。`track` 的 `ignore` 记录本次忽略的上游发布，`adopt` 把基线移到上游当前发布，副本未修改时快进为新的个人发布。每次差异、跟踪和复制都重新核对上游可见性，失权后返回 `unavailable`，不暴露上游 ID。
- **冲突**：同基线的候选都保留。较晚的候选在另一版本发布后转为冲突，预览返回基线、当前版和候选的三方文件差异，维护者确认后才可发布，自动发布不处理冲突。

## 签名信任与密钥轮换

| 常量 | 值 | 含义 |
| --- | --- | --- |
| `PLATFORM_MAX_LIFETIME_MS` | 24h | 租约、策略等对象寿命上限 |
| `PLATFORM_KEY_PREPUBLISH_MS` | 24h | 新 leaf 钥写入文档到生效（`notBefore`）的常规预发布期 |
| `PLATFORM_KEY_SIGNING_PERIOD_MS` | 14d | 单把 leaf 钥签名期（`notBefore` 到 `signUntil`） |
| `PLATFORM_KEY_ROTATION_BUFFER_MS` | 3d | 新旧钥重叠期，也是规划器故障的修复余量 |
| `PLATFORM_KEY_VERIFY_GRACE_MS` | 24h + 5min + 5s | `verifyUntil − signUntil`，保证签名期内签出的对象及撤销保留期全程可验 |
| `PLATFORM_KEYSET_FRESHNESS_MS` | 72h | keyset 文档 `expiresAt − issuedAt` 上限；Gateway 每小时重签 |

- **对象验证**（`authorizeTrustKey`，DSH 与 Bot 共用）：kid 在本地有效文档中、未出现在 `revokedKeys`、域与 purpose 匹配；`notBefore ≤ issuedAt ≤ signUntil + 5s`（登录撤销允许更早的 `revokedAt`）；`expiresAt ≤ verifyUntil` 且当前时间早于 `verifyUntil`；本地文档在当前时间未过期，否则返回 `trust/stale`。对象寿命不要求被 keyset 文档覆盖，因此不存在周期性停发窗口。
- **文档更新**（`applyTrustBundle`）：只校验 root 签名、版本与 `issuedAt` 单调，不要求旧文档仍新鲜；离线任意时长的 Bridge、App 或 Bot 节点联网后自动追上。旧版本或同版本同内容为无操作；外部 root 签名或损坏响应拒绝后重试；只有 root 签名改写既有 kid 或 root 链分叉才是 `trust/key-conflict`（Bridge 停止授权，需运维介入）。
- **撤销**：文档中移除 kid 仅表示退役；撤销必须写入 `revokedKeys`，消费者永久记住已撤销 kid。紧急撤销后同域替代钥立即生效，Bridge 遇到未知 kid 时限流重拉文档。
- **租约到期**为上限约束：`issuedAt < expiresAt ≤ min(issuedAt + 24h, loginAbsoluteExpiresAt)`。
- **策略重签**：实例策略（`host-policy`）和 Bot 节点策略（`bot-policy`）按 `<hostId|nodeId>:<policyRevision>` 记入签名缓存。outbox 排空时，控制轮询除了续期即将到期的策略，还会在当前策略不在签名缓存时立即排入一版新修订。schema 15 迁移清空缓存后，消费者手里由旧密钥签名的策略无法验证，这条规则让它们在下一次轮询就换到新 leaf 钥签名的策略。
- **错误码**：`authority/signing-unavailable`（503，`reason` 为 `no-active-key`、`keystore` 或 `root-unavailable`，带 `Retry-After`）、`trust/stale`、`trust/signature`、`auth/key-revoked`。
- 实现见[leaf 钥与授权规则](../../packages/mobile-protocol/src/trust-keys.ts)、[root 签名文档与消费者状态机](../../packages/mobile-protocol/src/trust.ts)与 [Gateway 信任权威](../../packages/gateway/src/trust-authority.ts)。

## HTTP 与持钥证明

平台 API 位于 `/api/v1`。普通 JSON 请求限 64 KiB，使用 `application/json` 与规范 UTF-8 JSON。签名输入拒绝重复键、未知字段、非法 Unicode 和非安全整数，键按 ASCII 顺序编码，数组保留原顺序。Ed25519 签名覆盖 `{schemaVersion,purpose,issuer,audience,kid,payload}`，公钥及签名用无填充 base64url，SHA-256 摘要用 64 位小写 hex。校验端独立决定用途、签发者、受众和预期持钥身份，再验证签名、时间和当前权限。

持钥请求先向 `POST /api/v1/auth/challenges` 提交 `{path,bodyDigest,deviceId,publicKey,hostId,registrationId}`，未用身份字段显式传 `null`。目标请求在 `X-Platform-Identity` 和 `X-Platform-Proof` 带规范 JSON 的无填充 base64url 编码，proof 的 `kid` 是实际设备或实例钥指纹。challenge 绑定 origin、方法、精确路径、原始规范请求摘要和适用的账号、设备、登记、实例或登录上下文。有效期 60 秒且单次消费，重试使用新 challenge，原操作 ID 保持。普通 GET 摘要取空字节串，控制轮询取 `X-Platform-Poll` 解码后的规范字节。

| 路径（省略 `/api/v1`） | 认证与作用 |
| --- | --- |
| `GET /auth/web-csrf`、`POST /auth/{login,activate,reset-password,logout}` | Web 启动/会话 Cookie 与 CSRF。写操作检查精确 Origin；Web 会话 30 分钟闲置、12 小时绝对到期。 |
| `POST /auth/{login,refresh,logout}` | App 登录密码与设备钥证明，刷新使用 refresh Bearer，退出使用 access Bearer。访问凭据 15 分钟，登录绝对到期 30 天；轮换不延长绝对期限。 |
| `POST /registrations/phones`、`GET /app/{instances,registrations}` | App access Bearer 和 `app-register` 证明。新设备登记待审核，库存限制为当前账户。 |
| `POST /business-leases`、`POST /business-bindings`、`POST /business-connect` | App access Bearer 和 `lease-request` 证明，请求 `{hostId,registrationId}`。前两者分别返回签名租约和可信业务绑定；`/business-connect` 在一次证明请求中原子复核同一准入策略并签发 `{schemaVersion:1,binding,lease,presence}`（压缩建连 RTT）。 |
| `GET /app/bots`、`POST /bot-connect` | App Bot 目录与建连接口（Bot 对象由统一 keyset 中 `bot` 域 leaf 钥签名）。`/app/bots` 使用 `app-register` 证明返回当前账号已创建且可用的远端 Bot 与在线态；`/bot-connect` 复用 `lease-request` 证明（`hostId:null`，绑定 `registrationId` 与 `{nodeId,botId,registrationId}` 摘要）签发 `BotBinding + BotLease + presence`。 |
| `GET /app/bots/personal`、`POST /app/bots/personal/operations` | 用户 Bot 目录与创建/编辑/删除。均使用绑定 `registrationId` 的 `app-register` 设备证明；目录返回账号级创建资格与当前账号已创建的全部 Bot，操作使用幂等 `operationId` 与 `expectedRevision`。 |
| `POST /bot-nodes/{register,report,usage,control,control-acks,personal/sync}` | 独立 Bot 节点注册、节点能力与模型池上报、UTC 00:00 账号日用量上报、长轮询签名策略/退权及规范摘要 ACK（使用 `BotNodeHttpProof`）；`personal/sync` 取回分离签名的用户 Bot 定义命令并上报 ACK 结果。 |
| `POST /app/bot-push/{status,preferences,resolve}`、`POST /bot-nodes/push/{recipients,events}` | 独立 Bot 脱敏推送接口（使用 `bpe_`/`bpd_`/`bps_` 标识前缀，与 DSH `pe_`/`pd_`/`ps_` 隔离；App 侧解析点击目标无需等待 Tailscale）。 |
| `POST /bridge/registrations` | 宿主 `host-register` 证明。首次公钥自签只建立待审核记录，随注册可上报版本、固定域和业务端点。 |
| `GET /bridge/control`、`POST /bridge/control-acks` | 登记实例钥，分别使用 `host-control` 和 `host-control-ack`。 |
| `GET /me`、`GET /me/{instances,registrations}`、`POST /me/{profile,password}` | 当前 Web 会话。资料和密码写入需精确 Origin 与 CSRF。 |
| `GET /app/profile`、`POST /app/profile/{display-name,password,avatar}`、`POST /app/accounts/avatar` | 当前 App access Bearer 与 `app-register` 设备证明。证明的宿主和登记字段为空。 |
| `GET /admin/{users,instances,registrations,audit}`、`GET /admin/operations/<operationId>` | 当前管理员 Web 会话，原操作查询返回账本结果。 |
| `POST /admin/users`、`POST /admin/users/<accountId>/{invitations,password-resets}`、`POST /admin/control-operations` | 当前管理员 Web 会话、Origin 和 CSRF。邀请/重置代码只在签发时展示。 |

`GET /api/v1/app/instances` 携带 `X-Platform-Instance-Presence: 1` 时可返回 `{schemaVersion:1,rows,presence}`。`rows` 保留实例数组，`presence` 是 `{hostId,state,validForMs}` 数组。`state` 为 `online` 或 `offline`，仅对符合当前账号资格的电脑报告。依据为网关 60 秒内是否收到 Bridge 签名联系，网关重启后尚未联系过的电脑省略状态。App 按单调时钟判断 `validForMs`，缺失、过期或刷新失败视为未知。该信号用于展示和拨号调度，业务授权继续走 binding、租约与 Bridge 握手。旧 App 不带请求头时仍收到原数组。新 App 接受旧网关的数组响应，扩展结果超出传输容量时也可回退原数组。

`/business-leases` 与 `/business-connect` 的 `permission/denied` 响应可附 `reason: missing-member` 或 `missing-phone-grant`，未知宿主与缺成员使用同一结果。App 优先调用 `/business-connect`，遇到旧版 Gateway（`404`/`405`/`501` 或 challenge 路径未知返回 `400 request/invalid`）时自动回退至并发 `/business-bindings` + `/business-leases` 并在当前登录期内缓存降级标记。`revision/conflict` 要求重读权威状态，`operation/conflict` 表示同 ID 参数不一致。结果未明须按原 ID 核实。

### 网页管理台回执

管理员查询 `GET /api/v1/admin/bot-nodes` 时，节点摘要增加 `policyExpiresAt`、`groupCount`、`dispatchGrantCount` 和 `reviewStatus`。审核期望修订和已应用修订单独展示。`GET /api/v1/admin/bot-accounts/{accountId}` 增加 `historyCount` 和 `groupImpact`，单项 Bot 增加 `operationStatus` 与 `registered`。换节点限制看全部历史，名额按当前占用计算。参见[管理视图](../../packages/gateway/src/platform-bots.ts)。

`GET /api/v1/admin/operations/{opId}/receipt` 使用当前管理员 Web 会话，返回 `{operationId,status,tracking,deliveries}`。`status` 为控制账本状态，`tracking` 区分有记录、受限、历史缺失或无需投递等情况。`deliveries` 仅列保留的逐机状态字符串，详细目标从原操作与审计核对。受限、未知、没有记录或缺少某台回执均不能用来证明所有目标已应用。原操作详情接口保持原响应。[读取实现](../../packages/gateway/src/platform-web.ts) · [控制账本](../../packages/gateway/src/platform-control.ts)

管理台表单只接受指定站内返回路径。按账号、登记、主机查看回执时核对目标，不能把别的对象的回执用作本页成功凭据。对同账号同设备的换钥登记，网页批准时另交核实过的新指纹，按登记事务复查。旧版 JSON 控制接口保持原字段和授权规则。

### 自助资料和密码

App 资料接口返回账号 ID、用户名、显示名称、角色、状态、创建时间与资料修订。改名请求只包含 `{displayName}`，长度为 1–80 Unicode 码点，成功后保留登录。密码请求发送 `{currentPassword,newPassword}`，成功返回 `{changed:true}`，并撤销该账号的 Web 与 App 登录、排队发送 Bridge 登录撤销。App 在派发前在安全存储写入退役标记。提交结果不确定时回到登录页核对。Web 改名使用 `/api/v1/me/profile` 或 `/me/profile` 表单，用户身份取自当前会话。[资料契约](../../packages/mobile-protocol/src/platform-profile.ts)

### 账号头像

头像是独立资源，资料接口的响应形状不变，旧 App 不受影响。Gateway SQLite schema 20 增加 `platform_account_avatars`，每个账号最多一行，删除头像即删除该行。

- `POST /app/profile/avatar` 发送 `{avatar}` 修改自己的头像。`avatar` 为 `null`（恢复名字首字）、`{kind:"preset",preset}` 或 `{kind:"image",dataUri}`。`preset` 取值同 Bot 的 `avatar`，例如 `moon:violet` 或 `gemini:violet`。`dataUri` 为 JPEG、PNG 或 WebP 的 base64 data URI，最多 48,000 字符，Gateway 核对开头字节与声明类型一致。审计事件 `account.avatar` 只记录类型。
- `POST /app/accounts/avatar` 发送 `{accountId}` 读取头像。本人总能读取；读取他人时，双方须同为某个有效多人协作群的 `active` 成员，且对方账号为 `active`。其余情况一律返回 `404 resource/not-found`，不暴露账号是否存在。
- 两个接口都返回 `{schemaVersion:1, accountId, avatar, updatedAt}`，没有头像时 `avatar` 和 `updatedAt` 都是 `null`。

App 只在当前登录期内按账号缓存头像 5 分钟，退出或切换登录即清空。读取他人头像得到 `404` 时按没有头像处理，显示名字首字。旧 Gateway 不认识这两个路径时，App 显示名字首字，保存头像时提示升级 Gateway。[头像契约](../../packages/mobile-protocol/src/platform-profile.ts) · [Gateway 实现](../../packages/gateway/src/platform-auth.ts)

## 手机 overlay 登记

两条路径使用 App access Bearer 与 `app-register` 证明，处理前复核当前账号、设备和已批准登记。证明可以绑定 `registrationId`，`hostId` 为空。

| 路径 | 请求 | 成功响应 |
| --- | --- | --- |
| `POST /api/v1/overlay/enroll` | `{registrationId,deviceId}` | `{authKey,hostname,expiresAt,keyId}` |
| `POST /api/v1/overlay/nodes` | `{registrationId,deviceId,tailscaleDeviceId,hostname}` | `{status:"enrolled"}` |

Gateway 以独立 OAuth 客户端领取一次性 `tag:phone` key，按登记派生 `cetus-phone-<suffix>` 主机名。报告时向 Cloud 核对节点标识、标签和主机名。`authKey` 只在领取成功里返回。已入网、领用不可用和节点不匹配分别为 `overlay/already-enrolled`、`overlay/unavailable` 和 `overlay/mismatch`。停用或撤销先阻断业务并持久跟踪 Cloud 节点删除；设备侧退役本机网络状态。见[网关接入与撤销](../gateway/operations.md#手机-overlay-登记与撤销)。

## 策略、租约与控制同步

Gateway 管理账号、登录、手机登记、实例、成员和手机授权。`authEpoch={account,host,registration,membership,grant}` 每项必须与当前策略严格相等。逐登录撤销按 `loginSessionId` 保留，单会话退出不会撤销同账号其他登录。`BusinessLease` 绑定设备钥、实例、登录及策略修订，`expiresAt=min(issuedAt+86400000,loginAbsoluteExpiresAt)`。完整 `HostPolicySnapshot` 有独立的至多 24 小时寿命，携带已确认模式、owner、授权和仍需保留的登录撤销。策略过期或本机不再具备可信时间时停止准入。

`X-Platform-Poll` 传 `{afterCursor,reconcileOperationIds,waitMs}`，初始游标为 0，等待至多 25000 ms。投递为 `operation`、`policy` 或 `login-revocation`，携原 ID、目标修订和已应用基线。宿主先提交策略、撤销、控制结果、消费游标及审计，再发送 `{operationId,status,resultRevision,controlCursor,error,resultDigest}`。摘要覆盖 `{hostId,desiredRevision,operationId,status,resultRevision,controlCursor,error}` 的规范字节。ACK 丢失按原 ID 重发同结果或查询。游标、高水位及单项结果分别判断；`unknown` 可推进投递，仍须查原操作。模式 `applied` 确认同一 `hostId:policyRevision` 的完整冻结签名提案，限制性变更通过更高修订收敛，未落盘的限制性投递可先触发本机围栏。

Gateway 的授权库和独立见证按固定锁序提交，两者及高水位一同回退时无法从这些文件本身识别。Bridge 单份 authority 文件提交成功后才发布内存与 `applied`。停止、恢复和备份约束见[运维](../gateway/operations.md#数据与不兼容迁移)，实现见 [Gateway 控制](../../packages/gateway/src/platform-control.ts)和 [Bridge authority](../../packages/dsh-mobile-bridge/src/platform-authority.ts)。

## mobile/v3 握手与固定 owner

`mobile/v3` 使用独立的 canonical JSON 握手，授权 schema 为 1，必需能力为 `account/context/v2`、`platform/lease/v1` 和 `session/access/v1`。App 发 `platform/offer`（schema、能力、binding、32 字节连接 nonce、租约）；Bridge 校验准入后发 `platform/challenge`（`host-proof`）；App 验证登记的宿主钥后回 `platform/hello`（`app-proof`）；Bridge 验证并消费预存的一次性 challenge 后返回 `platform/accepted` 和 `AccountContextV2`，失败以 `platform/rejected` 终止。两份 proof 共享 offer 摘要及连接上下文，各自校验受众和对应钥。只有完整握手成功才能 ready、替换同 binding 连接和发布业务。之后每次请求及异步发布再核对当前策略、登录、租约、绑定及连接代次。见[握手类型](../../packages/mobile-protocol/src/platform-handshake.ts)和 [Bridge 准入](../../packages/dsh-mobile-bridge/src/platform-admission.ts)。

- 固定 owner 初次认领绑定物理会话域与一个独享账号。管理员显式确认 `all-existing-history-and-future-desktop-business`，覆盖该域已有历史和未来桌面业务。已认领域不得换 owner、换域或转共享。带 `fixedOwnerDomainId` 的签名策略只可包含该 owner 的主体授权。
- Bridge 注册固定域及业务地址后，控制轮询可附 `{domainId,ownerId,policyRevision,controlCursor}` checkpoint 及当前合格的手机 binding。Bridge 核对本机认领、策略修订、游标与 checkpoint 新鲜度（60 秒）。
- App 依据平台返回的 `PlatformBusinessBinding` 复核账号、实例、登记、设备钥、平台 origin 和标识、宿主钥和 SPKI、路由与期限，重算确定性 `bindingId`。运行状态按账号、实例、登记和 binding 隔离；换号、失权或平台来源变化时先围栏旧工作并持久退役，再清理连接、通知和凭据。

## 共享会话与原操作

共享模式同时检查当前实例授权和该会话 ACL。管理员可在新鲜的匿名化未分配清单中查看有限元数据并申请首次归属 CAS；内容可见性遵守同一业务授权规则。查询只返回可见会话，附件、交付物、通知和在途结果发布仍复核当前会话资格。共享方法以协商白名单为准。

- [工作区目录](../../packages/dsh-mobile-bridge/src/workspaces.ts)按注册表 `resolveBySession` 归类。共享统计仅计入可读会话，没有可读会话的工作区返回空路径。工作区 ID、标题、默认目录和排序位置都不能授予会话访问权。
- [共享交付物](security.md#文件凭据与结果)可查询位置。读取文件内容、预览和附属资源时，Bridge 还须确认声明的根文件位于已核实的会话工作区内。
- [受限搜索](protocol.md#会话搜索与续查)必须将当前可见会话 ID 集合传给已启用的 `sessionSearch.stream`。集合为空时直接返回空页。缺少受限服务就不协商共享搜索，禁止改查整台主机。续查绑定主体、连接、授权修订、查询条件及可见集合，权限变化后重新首查。
- `workspace/session-stop` 中止相关在途工作并清理临时句柄，保留会话和既有订阅。仅按 `workspace/session-deleted` 明确列出的 ID 退役会话、订阅与当前授权，原操作账本保留。部分删除时不得按原请求名单推断其余会话已经删除。见[生命周期处理](../../packages/dsh-mobile-bridge/src/bridge.ts)。

| 接口 | 当前契约 |
| --- | --- |
| `session/access/get` | `{sessionId}`，当前会话访问者可读。 |
| `session/access/set` | `{sessionId,sharedWith,expectedRevision,operationId}`，仅 owner 写目标全集，空集恢复私有。 |
| 访问响应 | `{sessionId,ownerAccountId,sharedWith,accessRevision,canManageSharing}`。 |
| `session/access/revoked` | `{t:"session/access/revoked",sessionId}`，按会话退役收件人的订阅、通知、文件和在途内容。 |
| `session/operation/get` | `{operationId}` 查询受当前 ACL 保护的原业务结果；创建未提交时隐藏候选 ID。 |
| `POST /api/v1/bridge/share-authorizations` | `session-share` 宿主证明，核对 owner 租约及目标成员，返回至多 60 秒的 `session-share-receipt`。 |
| `POST /api/v1/bridge/reports` | 上报当前策略修订下有限的未分配/未知会话元数据；管理员查询 `/api/v1/admin/instances/<hostId>/unassigned-sessions`，仅新鲜的未分配记录可申请归属。 |

共享回执绑定原 `bop_` 操作、宿主、会话、owner、目标名单摘要、预期 ACL 修订和随机 nonce；名单按共享规范化函数计算。Bridge 在同一次 authority 提交中 CAS 写 ACL、消费 nonce、保存原结果及审计。共享写入使用原 `bop_` 和规范请求摘要查重。创建和分叉先保留意图及派发标记，再调用宿主至多一次；只有可核实归属和宿主完成证据的结果才可提交和发布。结果未知按原 ID 查询，保留隔离候选，禁止自动重新派发。分叉目标归调用者私有。模式转换必须在同域完整清单及写者围栏中完成，存在未知操作、未分配对象或与目标模式不相容的授权时阻断。

实现见[会话访问类型](../../packages/mobile-protocol/src/platform-session-access.ts)、[共享回执](../../packages/mobile-protocol/src/platform-share.ts)及[会话权威](../../packages/dsh-mobile-bridge/src/platform-session-service.ts)。

## 版本上报和接入资源

`POST /api/v1/app/version-report` 使用 App access Bearer 和 `app-register` 证明上报安装版本。Bridge 和 DSH 版本通过宿主登记上报。版本库存独立于授权。可选接入资源使用 `/api/v1/bridge/resources/{report,poll,ack}`，仅已批准实例可用。`report` 按 `resourceId` 与递增 `reportRevision` 报告 `online`、`offline` 或 `removed`；`poll` 接受空对象读取待处理操作；`ack` 按原操作、账号、资源、动作和修订确认 `applied`、`failed` 或 `unknown`。资源以 host、resource、account 分别授权，独立于实例成员与会话 ACL。接入方在宿主实际执行权限检查并确认结果。见[资源服务](../../packages/gateway/src/platform-resources.ts)。

## 生产准入与验收

[Bridge 2.1.0](../releases.md#bridge-原生市场发行) 精确匹配 DSH `0.4.0-rc.1`。[平台 provider](../../packages/dsh-mobile-bridge/src/platform-provider.ts)要求启动器 `profileContext.installAnchor` 指向配置的安装根，核实该安装的 Cordis `4.3.0` 上下文和 JSONL `0.4.0-rc.1` 后端。加载前后比对 JSONL 入口摘要并记入身份。该摘要用于识别实际产物，发行签名另行核验。

已有原生 `sessionPersistence` 时，只有实现类、严格可见的服务实例、所属插件、删除与预留接口、规范路径及物理目录全部吻合，provider 才能为该挂载签发身份。核对失败保留现有宿主存储，拒绝授予该身份。原生服务卸载后，先停止旧写者登记并排空，再核实安装与空位，重新挂载使用新代次。版本上报、域名或相同路径字符串均不能替代上述检查。

公网账号、审核、overlay 和发布管理具备实现。固定 owner、共享、模式转换和依赖的业务准入须按当前 provider 与模式门分别判定。正常生产配置不提供隔离测试 provider；共享和模式转换仍受完整宿主协调、持久恢复和独立高水位约束。控制轮询就绪、单进程写者表或部分库存的通过不能授予生产模式能力。

- 公网与设备链路需在目标反代及真实 Android 上验证 CA/SNI、系统网络登录、Cloud 节点登记/删除、内嵌 Tailnet 和 Bridge SPKI、切网、锁屏、冷启动及双设备授权退役。
- 宿主能力需覆盖实际加载版本和物理会话域、冷热及隐藏/归档/空白完整库存、桌面/CLI/插件/后台的全写者围栏、创建及分叉的原 ID 证据、撤销竞争、有序排空、崩溃恢复和独立恢复高水位。逐眼核对 ACK 与真实对象、ACL、操作账本及本机产物。
- 发布接管、撤回及崩溃恢复在目标部署文件系统验证；下载 origin、SPKI、签名、字节与 Android 安装分别核实。见[现状与验收](feature-matrix.md)。

## NAS 共享目录

Gateway 为同一 NAS 共享目录分配一个 `nas_` 资源 ID，按 `(resourceId, accountId)` 保存账号读取授权，按 `(resourceId, hostId)` 保存获准提供该共享的实例。管理员从「账号关系」分别维护这两条关系。

| 路径 | 宿主证明和数据 |
| --- | --- |
| `POST /api/v1/bridge/nas/report` | `host-control`，`{resources:[{resourceId,readable}]}`，返回 `{reported:true}`。只更新已关联的实例路径，完整报告中缺少的路径视为不可读。证据有效期 90 秒。 |
| `POST /api/v1/bridge/nas/authorize` | `host-control`，`{lease,resourceId}`，其中 `lease` 是为该实例签发的当前 `business-lease` 信封。`resourceId:null` 列出可访问资源，指定 ID 时仅返回该项或拒绝。响应为 `{resources:[{resourceId,displayName}]}`。 |

Gateway 复核宿主证明、签名租约、当前账号与登录、登记设备、已生效成员和手机准入、账号 NAS 授权及本实例的最新可读证据。桥接端在列目录或取文件字节的前后查询此授权。App 业务请求通过当前已认证的 Tailnet WSS 发往该实例，文件字节由 Bridge 原路返回。 [NAS 线协议](../../packages/mobile-protocol/src/platform-nas.ts) · [业务 RPC](protocol.md#518-nas-共享目录只读访问)

## 独立推送

网页 `/me/webhooks` 在保存前预览变更。表单以当前会话、原通道、授权候选、审计位置与变更内容校验两步提交，写入时另查最新授权、事件集合和范围确认。回执按本人和审计编号读取。新增网页通道显式关闭未选的 Bot 和群聊事件，编辑保留缺省、显式关闭、空集合及具体子集的含义。电脑范围作用于 DSH 事件。Web JSON 与 App 接口仍使用下述原契约。[网页表单](../../packages/gateway/src/platform-console-webhooks.ts) · [投递规则](../../packages/gateway/src/platform-webhook.ts)

App 与 Bridge 从同一 HTTPS origin 的 `GET /api/v1/trust/push` 协商 `push/v1` 及可用 provider。携带 `X-Platform-Push-Version: 2` 时返回全部已启用 provider（`fcm`、`webhook`）；不带该头时保持向后兼容，仅在配置 FCM 时返回 `['fcm']`。`POST /api/v1/app/push/{channel,preferences,status,resolve}` 使用 App 设备持钥证明和当前 Bearer，正文和签名绑定当前手机登记。通道代次与逐电脑偏好修订递增。`status` 反映宿主近期签名联系和当前通道，包括永久 token 失效。`resolve` 只用投递 ID 核对当前主体后返回最少导航信息。

账号级 Webhook 通知通道通过 Web 会话接口（`GET/POST /api/v1/me/webhooks`、`POST /api/v1/me/webhooks/<webhookId>{,/delete,/test}`，需 Origin 与 CSRF）及 App 持钥证明接口（`GET /api/v1/app/push/webhooks`、`POST /api/v1/app/push/webhooks/{save,delete,test}`，使用 `app-register` 证明）管理，支持 `feishu`、`wecom`、`dingtalk`、`bark`、`gotify` 和 `generic`。响应仅返回脱敏 `urlMask`、`hasSecret` 与健康/熔断状态，不回显原始 URL 或密钥。`platform_push_webhooks` 加性新增可空列 `include_bots`、`bot_kinds`、`include_groups`、`group_kinds`（旧行 `NULL` 回落原规则，`toView` 省略未显式设置字段），并加性建表 `platform_bot_group_webhook_deliveries` 承接个人群与多人协作群零正文 Webhook 投递。[Webhook 契约](../../packages/mobile-protocol/src/push-webhook.ts)

`POST /api/v1/bridge/push/{recipients,events}` 使用登记宿主钥和 `host-control` 证明。v2 请求同时返回手机级 `recipients` 与账号级 `accountRecipients`。Bridge 核对会话可见性、实例策略和待处理状态，并按当前手机 ready 连接提交手机订阅及 `accountAuthorizations`（含账号在线标记）。Gateway 只在新鲜的授权证据和自身准入均有效时尝试投递。FCM payload 只带不透明投递元数据；Webhook 仅发送脱敏通用提醒（DSH 为电脑名、事件类型与时间；个人群固定为「个人群聊」；协作群仅带安全分类与过滤控制字符的 `groupName`），不传输会话正文或详情。App 点击重新核对平台目标并走业务连接，处理仍在 Chat 内完成。

Bot 群聊推送复用现有节点与 App 推送认证边界，新增 `POST /api/v1/bot-nodes/group-push/events`（`bot-node-control`）、`POST /api/v1/app/bot-group-push/preferences` 与 `POST /api/v1/app/bot-group-push/status`（设备持钥证明），标识前缀固定为 `bge_/bgd_/bgs_`。协作群事件单批最多扇出 16 名 `active` 成员并排除 `senderAccountId`；退群、成员代次变化或群解散立即阻断 `resolve` 并作废未投递的 Webhook 账本行。Webhook 的「仅离线发送」判定同时参考在线标记与 `appEvents.hasOnlineAppStream`。

`GET /api/v1/app/events` 提供统一轻量事件流（`app-events/v1`），仅经 HTTPS/WSS 升级且 URL 不接受 query 令牌。连接建立后 10 秒内须发送首帧 `event/auth`（含当前登录令牌、一次性 `app-proof`、可选 `afterSeq` 与 `clientState`）；服务端验证后回 `event/ready` 并推送单账号保留窗口（最近 500 条 / 15 分钟）内的零正文事件。账号登出、设备停用、登记变更或授权撤销时以关闭码 `4403` 即时断流，单连接最长 30 分钟后平滑轮转。[事件流契约](../../packages/mobile-protocol/src/platform-events.ts) · [共享契约](../../packages/mobile-protocol/src/push.ts) · [网关运维](../gateway/operations.md#独立推送)

## 独立 Bot 控制面与 `/bot/v1`

独立 Bot 运行时与 DSH 工作台采用正交权限轨（账号级 `BotGrant` + 绑定登录与设备的 `BotLease`），与 DSH `Membership + PhoneGrant` 互不隐含：

- **统一信任文档**覆盖 `bot-lease`、`bot-policy`、`bot-login-revocation`、`bot-personal-command`、`bot-skill-delivery` 和[节点升级意图](protocol.md#bot-节点升级协议) `bot-upgrade-intent`。这些对象由同一份 root 签名 keyset 中的 `bot` 域 leaf 钥按用途签名，与 `dsh` 域钥隔离。`/api/v1/trust/bot-keys` 与 `bot/keyset-upgrade-required` 已移除（App 仍兼容旧 Gateway 返回该码时的降级）。面对不支持 Bot 的旧版 Gateway（`404`/`405`/`501` 或 challenge `400 request/invalid`），App 在当前登录期缓存不支持标记并静默隐藏远端 Bots。
- **公网入口**部署在独立公网域名 `wss://<public-dns>/bot/v1`。Gateway Caddy 拒绝 Bot 业务升级。App 的原生 `PublicWssTransport` 使用系统 CA、SNI 和登录代次检查，禁止重定向。
- **可选 Tailnet 入口**通过 `POST /api/v1/bot-connect` 的请求头 `x-cetus-bot-tailnet: 1` 协商。仅当手机已入网、原绑定为公网且节点配置匹配时，Gateway 才追加 `tailnetRoute`。这个字段由 Gateway 的 HTTPS 响应提供，不在签名租约内，也不修改原始 `BotBinding`。App 先尝试钉住公钥的备用 WSS，仅在打开前拨号超过 1.5 秒或明确网络不可达时可改走公网。具体错误边界见[安全说明](security.md#独立-bot-运行时与公网-wss-边界)。
- **两条路径沿用同一套双向 Ed25519 握手**。App 发送 `bot/offer`，携带原始 `BotBinding`、`connectionNonce` 与 Gateway 签名 `BotLease`。节点返回 `bot/challenge`，App 按 `BotBinding.nodePublicKey` 核实 `node-proof`、`offerDigest` 与 `connectionNonce`，再发送受众为 `bot-node` 的 `bot/hello`。节点通过 `bot/accepted` 返回 `BotContextV1`、`limits`、`activeTurn`、`pendingConfirmations` 和 `modelCatalog`。
- **有界退权与 Bot 推送**：撤销 `BotGrant`、停用账号或手机后，节点在有界轮询窗口内（`poll ≤ 30s`）持久化策略并立即推送 `bot/access/revoked`、中止在途流/浏览器上下文并拦停定时任务；Gateway 失联超过策略有效期自动 fail-closed。Bot 离线推送复用 `platform_push_channels` 与脱敏 Webhook，标识前缀固定为 `bpe_`/`bpd_`/`bps_`，App 点击后直接调用 `POST /api/v1/app/bot-push/resolve` 并直达 `BotChatScreen`，全程不依赖 Tailscale。详见[Bot 协议源码](../../packages/mobile-protocol/src/bot.ts)与[独立 Bot 架构设计](../bot/architecture.md)。
- **账号级 Bot 治理与全员自建（Schema v16）**：移除静态官方 Bot 与固定模板，所有远程 Bot 均由用户在 App 中自行创建、定制名称/头像/使用说明与删除。`bot-runtime` 本地保留供应商密钥并支持自动发现 Magpie `/v1/models`（与静态元数据合并），经 `POST /api/v1/bot-nodes/report` 向 Gateway 上报节点物理能力与脱敏模型池；经 `POST /api/v1/bot-nodes/usage` 上报按 UTC 00:00 重置的脱敏账号日用量计数。Gateway 在 `platform_bot_account_policies` 按账号集中配置托管节点、启停开关、自建开关与名额上限（1–32）、功能权限（`search`、`browser`、`schedules`、`connectors`）、从节点模型池勾选的 `allowedModels` 与 `defaultModel` 以及每日配额（Token/回合/搜索/浏览器页/单回合浏览器分钟/活跃定时任务数/最小间隔），通过签名 `BotNodePolicySnapshot.accountPolicies` 推送至节点生效（节点可附加 `maxQuotas` 硬上限）。管理台提供 `/console/bots` 总览、账号详情「Bot 权限」表单及 `GET/POST /api/v1/admin/bot-accounts/<accountId>` JSON 管理 API。用户 Bot 始终只对所有者可见，其他账号在租约签发与节点准入两处拒绝；管理员可查看全站用户 Bot 与今日 UTC 用量、调整账号策略、停用或重新启用单只 Bot。

## 应用连接器与节点边界

账号级治理从 Gateway SQLite schema 16 引入。v17 移除了平台侧 GitHub App 连接接口（`/api/v1/app/connections`、`/api/v1/connectors/github/callback` 与 `/api/v1/bot-nodes/connections/search`）。连接器凭据、查询和执行由 Bot 节点负责。

Phase 2 扩展现有控制接口与签名策略。`GET/POST /api/v1/admin/bot-accounts/<accountId>` 和账号详情「Bot 权限」表单可设置两个可选布尔权限，经 `BotNodePolicySnapshot.accountPolicies[].permissions` 下发。缺失按关闭处理，Gateway 序列化时省略未开启项。节点上报至少一个 Phase 2 能力布尔字段后，Gateway 可向该节点签发已开启的新权限位。仅上报 `knowledgeHub: true` 也可接收 `intranetConnectors`，用于已授权且命中节点白名单的内网 Git 仓库。该能力不会赋予企业连接器权限。

| 权限 | 生效条件 |
| --- | --- |
| `connectors` | 应用连接器与自定义远程 MCP 的总开关。 |
| `enterpriseConnectors` | 与 `connectors` 同时开启，允许账号使用节点已配置的 CTeam。 |
| `intranetConnectors` | 与 `connectors` 同时开启，允许对应连接器使用节点精确放行的白名单路由。CTeam 仍需企业连接器权限。 |

节点上报 `knowledgeHub: true` 后，Gateway 才为 Obsidian 空间资源签发用户选择的 `manage` 和 `write`。节点降级时，保留原有 `read` 和 `sync` 的授权范围，停止签发新增动作。目录登记、Notion 根页、Git 凭据和笔记留在 Bot 侧，详见[空间与知识库协议](protocol.md#bot-空间与知识库协议p6p7)。

节点通过 `POST /api/v1/bot-nodes/report` 在 `capabilities` 中上报可选布尔值 `gitlabConnector`、`cteamConnector` 和 `obsidianConnector`。管理台「Bot 与节点」显示上报能力。节点须启用对应连接器，CTeam 还须配置有效的 `cteam.openApi` 映射。报告只描述物理能力，执行仍按当前策略、账号连接状态和调用主体复核。[账号策略与节点上报契约](../../packages/mobile-protocol/src/bot-contracts.ts) · [节点配置](../../deploy/bot-runtime/README.md#gitlabcteam-与-obsidian)

托管账号通过[唯一账号策略](../../packages/gateway/src/platform-bot-schema.ts)绑定一个节点。只要有个人 Bot 历史记录，[策略服务](../../packages/gateway/src/platform-bots.ts)就拒绝直接换节点，建立连接时再次校验节点与账号归属。全部 Bot 共享账号服务无需跨节点转发或复制第三方凭据。[绑定回归](../../packages/gateway/test/cet028-bots.test.mjs)

App 经已认证的 `/bot/v1` 直接与节点交互。QQ 邮箱、GitHub / 飞书 / 企业微信 CLI、Google Workspace 和远程 MCP 分别使用 `bot/mail/connection`、`bot/cli/connection`、`bot/google/connection` 和 `bot/mcp/connection`。Google、MCP 的 OAuth 回调及 MCP SEP-991 元数据部署在 Bot 域名。GitLab、CTeam、Obsidian 的可选能力与 RPC 见[应用连接器协议](protocol.md#bot-应用连接器协议)。

## Bot ↔ DSH 逐机调度授权

Bot 调度 DSH 主机需要满足以下全部条件，任一项不满足时，该主机对 Bot 不可见，也无法连接：

1. 节点上报 `capabilities.dshDispatch: true`，并且账号在该节点的策略为启用且 `permissions.dshDispatch === true`。权限默认关闭，管理员在账号详情「Bot 权限」中开启。撤销按 `restrictive` 降级处理。
2. 目标主机已审核并启用，处于已确认的 `exclusive` 模式，且账号是该主机的固定 owner（`exclusiveOwnerAccountId`），并在 `platform_control_members` 中持有已启用的成员资格。管理员对他人主机没有任何隐式权限。
3. 主机所有者本人通过 App 带设备证明的接口显式开启授权，Bridge 确认（ACK）了包含该授权的签名策略。
4. 用户为当前 Bot 打开了 DSH 调度开关（`bot/dsh/connection`，默认关闭）。

Gateway schema 18 在 17 的基础上新增两张表，不改动既有数据。`platform_bot_dsh_endpoints` 记录 Bridge 登记的 Bot 专用端点和 SPKI pin。`platform_bot_host_grants` 以 `(account_id, node_id, host_id)` 为主键，记录 `status`（`enabled` / `revoked`）、`grant_epoch`、`revision`、`actor_id`、`updated_at`，以及授权时的账号、主机、成员资格和节点代次。账号权限关闭、固定 owner 或成员资格变化、节点密钥或状态变化时，Gateway 撤销对应授权并推进 `grant_epoch`。权限恢复后也不会自动重新授权，需要所有者再次开启。

| 路径（省略 `/api/v1`） | 认证 | 作用 |
| --- | --- | --- |
| `GET /app/bot-dsh/hosts` | App 设备持钥证明，绑定已批准的 `registrationId` | 返回 `{nodeId, hosts[]}`。`nodeId` 为账号当前分配的节点；`hosts` 只包含该账号拥有固定主权的主机，每项附带对此节点的授权状态 `{status, grantEpoch, revision}`。账号无权限或节点未上报能力时返回 `403 permission/denied`。 |
| `POST /app/bot-dsh/grants` | 同上 | 请求体为 `{nodeId, hostId, enabled, expectedRevision, registrationId}`。所有者本人开启或撤销授权，`expectedRevision` 用于 CAS。修订不匹配或主机仍有未确认的控制操作时返回 `409 revision/conflict`。 |
| `POST /bot-nodes/dsh-leases` | Bot 节点 Ed25519 证明 | 请求体为 `{accountId, hostId, grantEpoch}`，签发 `bot-dsh-lease`。主机必须已 ACK 该授权，且没有待生效的限制性修订。 |

管理员可以在管理台账号详情中撤销任意授权（表单校验 Origin 和 CSRF），但不能开启授权。

`bot-dsh-lease` 属于 `dsh` 信任域，受众为 `{kind:"host", hostId}`，有效期最长 `BOT_DSH_LEASE_MAX_MS`（25 秒）。租约绑定 `accountId / nodeId / nodeKeyFingerprint / hostId / hostPublicKey / authEpoch / botHostGrantEpoch`，与手机密钥无关。存量 Gateway 升级时，如果当前 `dsh` leaf 钥的 purpose 中没有 `bot-dsh-lease`，规划器会签发一把带该 purpose 的新 leaf 钥。旧 leaf 钥及其已签对象保持不变，可继续验证。

签名策略按需附带调度信息，字段为空时一律省略，因此旧消费者收到的字段形状不变：

- `HostPolicySnapshot.botHostGrants[]` 包含 `{accountId, nodeId, nodePublicKey, nodeKeyFingerprint, grantEpoch, authEpoch}`。协议校验要求宿主处于已审核、已启用的 `exclusive` 模式，授权账号即 owner 且持有已启用的成员资格，代次与策略一致。
- `BotNodePolicySnapshot.accountPolicies[].dshHosts[]` 包含 `{hostId, displayName, displayAlias, grantEpoch, tailnetEndpoint, tlsSpkiSha256B64}`，只发给账号策略启用且 `dshDispatch === true` 的账号。

Bridge 通过 `/api/v1/bridge/registrations` 的可选字段 `botDshEndpoint` 登记 Bot 专用端点，该端点与手机端点使用同一监听端口和 TLS 证书，路径为 `/mobile/bot-v1`。旧 Gateway 不认识该字段时，Bridge 去掉该字段重新登记。只上报元数据的启动登记会保留已有端点和授权。撤销后，Gateway 立即停止签发租约，Bridge 在收到新策略或现有租约到期时断开连接，在途调用最晚在 30 秒内中止。Bridge 准入和方法白名单见[业务协议](protocol.md#bot-dsh-调度协议)。[Gateway 实现](../../packages/gateway/src/platform-bot-dsh.ts) · [共享契约](../../packages/mobile-protocol/src/bot-dsh.ts)

## 多人协作群控制面

Gateway SQLite schema 19 在 18 的基础上增加 `platform_bot_groups`、`platform_bot_group_members`、`platform_bot_group_bots` 和 `platform_bot_group_invites`，并用 `platform_bot_group_policy_renewals` 记录可回收的续签游标，保留既有表和数据。成员账号须为 `active`，在群所在节点有已启用的账号策略 `permissions.multiUserGroups: true`，节点须已审核启用并报告 `capabilities.multiUserGroups: true`。账号同时参与最多 16 个群，每群最多 16 位真人，每节点最多 256 个群。创建时可选择同节点中自己名下 1–8 只就绪的个人 Bot。Bot 停用或删除后退出 Bot 清单，群可以继续用于真人聊天。[共享类型](../../packages/mobile-protocol/src/bot-shared-groups.ts)

| 方法与路径（省略 `/api/v1`） | 功能 |
| --- | --- |
| `GET /app/bot-groups` | 设备证明目录返回 `{schemaVersion:1, canCreate, canJoin, groups}`。群条目含当前成员、Bot 摘要、群代次、成员修订与 Gateway 写修订。 |
| `POST /app/bot-groups` | `{registrationId,nodeId,title,botIds}` 创建多人群。 |
| `POST /app/bot-groups/update` | 群主提交 `{registrationId,groupId,expectedRevision,title?,botIds?}` 改名或调整同节点自有 Bot。 |
| `POST /app/bot-groups/invites` | 群主提交 `action: create / list / revoke`、`registrationId`、`groupId`。创建和撤销需 `expectedRevision`，创建可选 `maxUses`，撤销需 `inviteId`。返回邀请摘要和当前修订，创建响应另有一次性展示的 `token`。 |
| `POST /app/bot-groups/join` | `{registrationId,token}` 入群。未知、失效、已撤销、用尽的邀请统一返回 `group/invite-invalid`。 |
| `POST /app/bot-groups/leave` | `{registrationId,groupId,expectedRevision}` 自助退出。群主需解散，冲突返回 `group/owner-must-dissolve`。 |
| `POST /app/bot-groups/members/remove` | 群主提交 `{registrationId,groupId,expectedRevision,accountId}` 移出当前群成员。 |
| `POST /app/bot-groups/dissolve` | 群主提交 `{registrationId,groupId,expectedRevision}` 解散群。管理员可经独立 Origin 与 CSRF 检查解散管理台中的脱敏群。 |
| `POST /bot-group-connect` | `{registrationId,groupId}` 取得当前登录和设备的群作用域 `BotBinding + BotLease`。 |

所有 App 路径需要当前登录、获批登记与设备签名。群主的定址写入按 `expectedRevision` 比较后提交，冲突返回 `revision/conflict`。群、成员和邀请变化在 Gateway 事务中更新并记审计。邀请使用 256 位随机令牌、默认有效 24 小时、最多使用 20 次。库中只存令牌的 SHA-256，已入群成员再次提交同一邀请不会重复计次。被移出的账号只能用移出后签发的新邀请重新加入，判断依据为群写修订，即使两次操作发生在同一毫秒也能区分先后。控制面按邀请和当前群成员工作，成员显示名取自 Gateway 资料。节点暂时不可用时，群主仍可从控制面管理已有群并解散。群作用域不授予个人 Bot 访问权限。[Gateway 实现](../../packages/gateway/src/platform-bot-groups.ts)

支持的节点从签名 `BotNodePolicySnapshot.sharedGroups` 读取 `{groupId, ownerAccountId, title, groupEpoch, membershipRevision, members, botIds}`，成员带 `accountId`、角色、显示名、账号代次与成员代次。非空群清单在控制轮询中每 10 秒续签，授权有效期由签名 `sharedGroupsExpiresAt` 独立限制到 25 秒。常规 Bot 策略保留自身有效期。节点正常轮询收到限制修订后即时停用旧权限，失联时等群授权到期关闭。退群、移出、解散、账号禁用、收回权限及群内 Bot 去除会入队限制策略。已接收且清单为空的权威快照也会触发节点清理。签名策略受总字节预算限制，超过预算的建群或加入会拒绝并回滚。限制操作在基础策略仍可签发时可以先提交省略群扩展的签名策略，暂停群访问，直到完整群清单可重新签发。[数据面协议](protocol.md#多人协作群数据面)

## 个人研发环境

两条只读查询沿用各自的能力头、精确 Origin、当前 Web 会话和 CSRF 校验，拒绝 Bearer。传入原操作号和原写入请求规范 JSON 的 SHA-256 摘要（64 位小写十六进制）。按当前账号、原登录会话、动作和操作号定位，摘要不匹配返回 `operation/conflict`。服务端复查当前对象及主机授权，结果回显查询字段并附 `receipt`，不返回原始请求、计划或审批凭据。[入口校验](../../packages/gateway/src/platform-api.ts) · [回执读取](../../packages/gateway/src/platform-environments.ts)

| POST 路径 | 能力与请求 | 已记录的回执 |
| --- | --- | --- |
| `/api/v1/me/resources/environments/receipt` | `x-cetus-environments: environments/v1`，`{method:'save',operationId,digest}` | `{id,revision}` |
| `/api/v1/me/resources/environments/setup/receipt` | `x-cetus-environment-setup: environment-setup/v1`，`{method,operationId,digest,hostId,instanceId,runId?}`。`prepare` 不带运行号，`apply`、`cancel`、`resume`、`attest` 必须带原运行号 | `{runId,state,resume?}` |

`receipt: null` 只表示查询时当前范围没有记录。网络错误、网关错误缺少能力回显或只读查询不可用时，保留原号，按原对象核对最新状态，禁止自动重发。回执反映写入时的决定，当前运行进度仍读状态接口。

[个人中心](../../packages/gateway/src/platform-environment-web.ts)的 `/me/environments` 按账号隔离模板和主机配置。[Gateway 服务](../../packages/gateway/src/platform-environments.ts)通过[独立通道](protocol.md#环境检测)下发配置，按实例保存最近观测和操作回执。主机、模板或实例更新在同一事务内递增受影响的环境修订并作废在途计划。Gateway 将计划和观测绑定到本次连续联络。联络间隔达到 60 秒或 Gateway 重启后，旧计划不得首次上报，旧观测仅本人可参考，Bot 获得未知状态。普通联络或原回执对账不会恢复就绪，须逐实例获取新计划并重新上报。管理台按主机联络期限和五分钟观测上限中较早者过期。

[初始化服务](../../packages/gateway/src/platform-environment-setup.ts)按 run 保存计划快照、最近下发、主机预览、审批和回执。同一实例同时只有一个未结束的 run。未开始的 run 遇到配置、绑定或代次变化即作废，预览受十分钟和本次连续联络限制。开始执行后只由主机回执推进，状态视图另外派生失权、预览过期、配置变化和审批过期。[协议](protocol.md#环境初始化)
