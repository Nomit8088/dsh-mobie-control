# 阶段 A：协议契约与宿主能力冻结

状态：当前维护（阶段 A 独立工程契约）。[独立验收第 9 节](phase-a-review.md#9-整改独立复核2026-11-18)已关闭 A-01/02/03/06/07/08/09/10 的原契约/夹具缺陷，结论为限协议与隔离研发准备的条件通过；历史不通过结论保留。A-11/A-12/A-13 后续工程整改与复跑见[证据第 17 节](phase-a-evidence.md#17-阶段-b-研发准入整改与复跑2026-11-18)，不自行宣称新独立验收通过。用户已授权按[阶段 B 隔离准入](phase-b-entry.md)推进研发；A-04 真实链路待验证、A-05 生产能力仍 blocked，不代表完整 A 能力通过。所属模块：mobile-protocol 主责，Gateway、bridge、App 消费。更新：2026-11-18。

本文件落实[主设计](../unified-platform-user-permissions.md)工作项 1–6，收敛其工程参数；产品语义仍以主设计确认表为准。阶段 A 只交付独立协议、实验探针与交接，不启用平台业务。正文中的“必须”是后续消费者的验收要求，只有证据标记为通过的项目才代表已经执行。

## 1. 版本与协议边界

- 新平台对象使用 `schemaVersion:1`；账号上下文使用 `version:2`、能力 `account/context/v2`，不能按当前 v1 解析。当前 `mobile/v2`、v1 签名字节与生产 RPC 不变。
- 平台功能启用采用新的必需握手集合：`account/context/v2`、`platform/lease/v1`、`session/access/v1`。后续实现必须先检查必需能力和授权 schema，再做持钥证明、租约与策略授权，全部成功才允许替换同 binding 连接、发布 ready 或任何业务快照。新 App 对 v1-only bridge 同样在发送业务前拒绝；无旧信任降级。
- 新业务协议明确使用 `mobile/v3` 与 bridge 路径 `/mobile/v3`，以新路径和独立判别帧避免旧端先发送内容。当前 `/mobile/v2`、配对路径白名单和 capability 广告不改；C 才接新路由和严格原生路径许可。当前旧 bridge 对新路径拒绝，新 App 收到 v1 challenge/帧立即拒绝。平台 origin 仍用于平台 API，业务连接仍直达 bridge。
- 本次只提供共享解析/签名与前置判定接口；不将新类型塞进现有 `Frame`。后续 B/C 修改消费者时另做新旧端集成测试，不从包已导出推断握手已经生效。
- 授权持久 schema 是独立新数据目录中的 v1，新二进制必须在任何写入前拒绝未来 schema；不把当前 bridge schema 3 或旧平台库导入为新信任。

独立 [握手类型/解析](../../../../packages/mobile-protocol/src/platform-handshake.ts)冻结五种帧。连接 60s 内依次为 App `platform/offer{authorizationSchemaVersion:1,capabilities,bindingId,connectionNonce,lease}` → bridge `platform/challenge{proof:host-proof}` → App `platform/hello{proof:app-proof}` → bridge `platform/accepted{context}`；任何阶段只能以 `platform/rejected{code}` 终止，无业务快照。offer 的随机 connectionNonce 32 字节由 App 生成，bridge 新建 challengeId/nonce；先做 schema/caps、租约/策略/绑定验证，再签 challenge。host proof 的 audience 及内部 challenge.audience 为 device，App 验证登记/配对可信 host 钥后，将同一 challenge 的 audience 唯一改为 host 作为 app proof 上下文；其他字段逐字相等。bridge 的 expected challenge 为该预先保存的 host audience 版本，CAS 消费其 challengeId，绝不接受 App 自报 expected。host proof 不消费 App 挑战名额。origin 绑定平台 origin，method/path 固定 GET `/mobile/v3`，bodyDigest 是完整 offer 的 canonical UTF-8 SHA-256，避免循环包含后续证明。两份 proof 各自 kid/fingerprint 使用各自持钥身份，不能沿用平台签发钥。成功后才构造可信 Principal/context、替换旧连接和 ready；解析器只检查形状，所有这些顺序/CAS 仍由 C 实现。与旧端的实际集成尚未执行。

## 2. 字段、标识与大小

签名对象只接受严格 JSON 数据：自有数据字段、普通对象/数组、字符串、布尔、非负安全整数及明确允许的 null；拒绝 getter、继承字段、未知字段、重复/危险键、非有限数、浮点、负零、undefined、非法 Unicode。对象签名不得依赖语言默认属性遍历顺序。可选字段用缺省表示，未注明不得传 null；数组保留线上的原始顺序，不自动排序。集合要求唯一；顺序变化会改变签名/摘要，签发方和调用方不得验签前重排。

| 项目 | 冻结选择与原因 |
| --- | --- |
| 新 ID | CSPRNG 16 字节、22 字符 canonical base64url 无 padding；前缀 `acc_`、`reg_`、`ls_`、`lease_`、`op_`、`bop_`、`ch_`、`cred_`，分别为账号、手机登记、登录、租约、控制操作、业务操作、挑战、一次凭据；前缀不属于随机部分 |
| 现有身份 | host/device/binding 分别为 `h_`/`d_`/`b_` 加 32 个小写十六进制；宿主 session ID 为 1–512 字符无控制字符字符串，不改写宿主返回 ID；platformId、kid、issuer 为 1–512 字符无控制字符且禁止孤立 surrogate |
| 时间 | Unix UTC 毫秒，非负 safe integer；区间 `[issuedAt,expiresAt)`，等于到期即拒绝 |
| 修订与代次 | safe integer，生效修订和代次从 1 起；未处理游标从 0 起，永不倒退，不因恢复备份归零 |
| 用户 | username 3–64 ASCII `[a-z0-9][a-z0-9._-]*`，输入 ASCII 小写后唯一，不允许重命名；displayName trim 后 1–80 Unicode code points、禁控制字符；口令仅输入端不 trim/规范化 |
| API 文本 | UTF-8 JSON `application/json`，认证/控制普通请求上限 64 KiB，超限 413 `request/too-large`，禁止压缩请求；敏感 token/password 不回显 |
| 大集合 | 单个签名策略最大 1 MiB、单 host 最多 1000 成员、10000 手机授权、10000 有效逐登录撤销；超限拒绝签发/准入并报容量阻断，不截断集合；未来扩容需版本化分片完整性协议 |
| 分页 | limit 默认 50、范围 1–100；游标是服务端生成的有界不透明值（≤512 ASCII 字节），绑定主体、查询和修订；无效游标拒绝，不回退全量 |
| 操作摘要 | SHA-256 小写 64 hex，对明确规范化后的完整参数（含 type、目标、expectedRevision，不含运行状态/响应时间）计算；操作域、主体、host 与 ID 一起作为查重键 |

共享类型的精确字段与本地对象示例在第 10 节补充；源代码解析器是可执行字段表，消费者不能复制另一套宽松类型。

## 3. 平台与本机模型的权威

| 模型 | 权威、必需条件与跨对象约束 |
| --- | --- |
| User | 中心：accountId、不可变 username、displayName、role=`admin/user`、status=`invited/active/disabled`、accountEpoch、createdAt/updatedAt；invited 不得登录，无初始明文口令 |
| PhoneRegistration | 中心：registrationId、accountId、deviceId、公钥/指纹、approval=`pending/approved/rejected`、status=`enabled/disabled/revoked`、registrationEpoch；同账号设备仅一条非撤销登记，换账号/钥不继承审核 |
| Instance | 中心：hostId、公钥、审批与状态、hostEpoch、已确认模式和独享 owner、desired/appliedRevision；目标模式只存操作账本；尚未确认初始模式不得业务准入 |
| Membership / PhoneGrant | 中心：按 account+host、registration+host 唯一，各自 status 与 epoch；grant 的账号必须为成员；停用/恢复均保留历史并推进相关代次 |
| LoginSession | 中心：loginSessionId、accountId、clientType、绝对到期、令牌摘要/轮换状态；App 必有设备公钥指纹；Web 30min 闲置/12h 绝对，App 15min 访问/30d 绝对；刷新不延长绝对到期 |
| Principal | bridge 从验签租约、当前策略、本机 binding 与设备持钥构造；包含 account/registration/device/host/binding/login/lease、epoch 元组及策略修订。请求中同名字段不成为可信身份；管理员角色不授业务 |
| BusinessLease | 中心签名，完整绑定 account/registration/deviceKey/host/loginSessionId、loginAbsoluteExpiresAt、epoch 元组、所需 policyRevision、issuedAt/expiresAt、leaseId；严格 `expiresAt=min(issuedAt+86400000,loginAbsoluteExpiresAt)`；15min token 到期不是撤销原因 |
| HostPolicySnapshot | 中心签名，完整 host、已确认模式/owner、启停/审批、成员/手机授权与主体代次、全部尚需保留的逐登录撤销、policyRevision、issuedAt/expiresAt；寿命≤24h，单独判到期，不由新租约续命 |
| LoginRevocation | 中心签发、bridge持久：host+loginSessionId 唯一，accountId、revokedAt、maxIssuedLeaseExpiresAt、retainUntil、operationId；精确撤 L1，不增加 L2 的 epoch |
| SessionAccess | bridge：hostId+sessionId 唯一，ownerAccountId 显式 null 表示未归属，visibility=`private/shared`、sharedWithAccountIds、aclRevision；private 名单必须空、名单不能含 owner、未归属只允许 private；创建/分配证据保存在操作账本；未知归属不得发布；不提供 transfer |
| ControlOperation | 中心意图及逐 host 本机结果：operationId、可信 actor、type/payload、expected/desiredRevision、参数摘要、status、结果修订/消费游标/错误/核实时间；单操作结果不可从高水位推导 |
| BusinessOperation | bridge：可信 principal scope、operationId、action、输入摘要、准入策略/ACL/epochs、阶段、宿主 requestId/messageId/seq/sessionId 证据；已受理与已执行/结算分开，unknown 不改 failed |
| AccountContextV2 | bridge 返回可信身份和账号显示信息、host/binding/device/registration、租约/登录、epoch 元组、已应用模式与作用域；共享 scope 是对象授权入口，不附带管理员隐式业务权限 |

`authEpoch={account,host,registration,membership,grant}` 每一项与当前权威值严格相等才有效。账号改密/停用推进 account，单手机登记变动推进 registration，对应实例/成员/手机授权分别推进 host/membership/grant。登录撤销用集合，不伪装为全账号 epoch。策略高水位只表示最新已持久化有效策略；ACL 修订只围栏该会话；控制游标只表示投递已处理；单操作结果才表示该项 applied/blocked/failed/unknown。

## 4. 签名字节、用途与挑战

冻结为 Ed25519。公钥为 raw 32 字节、签名 raw 64 字节，均 canonical base64url 无 `=`；SHA-256 指纹与内容摘要为 64 字符小写 hex。私钥仅存各端安全设施，平台签名钥与 APK 离线钥分离。通用封套含 `schemaVersion,purpose,issuer,audience,kid,payload,signature`；签名字节为除 signature 外的完整封套，经严格递归 ASCII 键排序 JSON 后 UTF-8 编码，无 BOM/前缀空白/末尾换行。算法在可信 keyset 内固定为 Ed25519，不能按请求自报 alg 选择算法。

| purpose | issuer / audience | payload 与重放边界 |
| --- | --- | --- |
| business-lease | platformId / hostId | 租约全字段，leaseId 是对象身份，允许有效期内重复握手但每次另需新持钥 challenge |
| host-policy | platformId / hostId | 完整快照；修订单调、同修订必须同摘要；不得将 mode 目标当有效值 |
| login-revocation | platformId / hostId | 精确登录撤销及保留期；不能据此撤其他登录 |
| keyset | platformId / 同 platformId | 新 keyset 完整对象；必须由更新前可信且未撤销、有效的轮换签名钥签署 |
| app-proof | deviceId / platformId 或 hostId | 挑战上下文、请求 body 摘要、方法/精确路径、设备/登录/绑定/租约（按用途）；不能转作 host-proof |
| host-proof | hostId / platformId 或 deviceId | 实例注册/控制请求或握手回应的挑战上下文；不能转作租约或 App 证明 |
| platform-time | platformId / 请求指定的 platform、host 或 device | `PlatformTimeResponse` 完整回显时间请求 challenge/nonce/origin/audience 与 serverTime、issuedAt、expiresAt；只用于在线时间引导，不授业务权限 |
| session-share-receipt | platformId / hostId | 一次共享授权回执，绑定原业务 operationId、host/session/owner、规范目标名单摘要、expectedAclRevision、随机 nonce 和 ≤60s 有效窗；不能用 session-share challenge 代替 |

用途、版本、issuer、audience、kid 在验签前均由调用方给定期望值逐项核对，不能拿包里的 audience 当期望值。平台对象使用中心 keyset；`verifyPlatformProof` 使用登记/binding 中已经可信的 raw key、keyFingerprint 和预期 challenge，独立于中心签发钥，proof 的 kid 必须等于这个 keyFingerprint。未登记的首次登录钥须先经密码登录流程显式绑定；单独自签不能建立账号授权。未知 kid、跨用途、同 kid 换钥、错误 host/device/platform 拒绝。验签后仍须严格解析对应 payload 并检查当前权限/时间；签名有效不等于有效授权。

challengeId 取新随机 16 字节、nonce 取 CSPRNG 32 字节；有效期 60s、单次消费。用途枚举为 `app-login/app-refresh/app-register/lease-request/business-handshake/host-register/host-control/host-control-ack/session-share`；登记由已验证账号请求绑定设备钥，精确 path/method/body 摘要继续区分同用途操作，share 还必须使用已验证业务 principal。上下文必须绑定完整平台 HTTPS origin、HTTP method（GET/POST）、精确路径（ASCII 字母数字、`/_-`，禁重复斜线/query/percent）、subject、bodyDigest，以及 handshake 的 host/device/binding/loginSessionId/leaseId/connectionNonce。业务握手的这些字段均非 null；首次登录尚无登记时 subject 可 null，其他可空字段也必须显式传 null，验证端仍逐项比对服务器生成的 expected challenge。禁止 query token、路径规范化歧义、重复 JSON 键；HTTP 入口须用能拒绝重复键的解析器或明确规范化验证层，不能认为 `JSON.parse` 自动拒绝重复键。

消费顺序：限流→格式/期望上下文/签名→当前权限→在状态事务内 CAS 未消费 challenge 并消费→提交业务变更/幂等结果。失效/失败挑战也不重新开放，客户端申请新的 challenge；操作 ID 保持不变。服务端保留 challenge 消费摘要到 `expiresAt+300000`；重启须加载持久消费集，不能从内存丢失推断未消费。握手 challenge 绑定当前连接且连接结束即作废，允许内存消费集但绝不跨进程恢复旧连接。nonce 本身不是登录凭据，不记录原始证明/令牌。

共享规范编码与 verify helper 可注入各端 crypto；Node 测试用真实 Ed25519。随机源由消费者注入系统 CSPRNG，禁止 Math.random。一次消费存储、HTTP 防重复键和持久事务是 B/C 接线任务，本阶段纯函数测试不能代替这些实现。

## 5. 时间与密钥生命周期

可信时间固定端点 `POST /api/v1/trust/time`，不携业务 Cookie/Bearer、无需账号但须限流，request/response `Cache-Control:no-store`。使用独立 `platform-time` 签名载体，由[时间接口](../../../../packages/mobile-protocol/src/platform-time.ts)解析与验证：`PlatformTimeRequest{schemaVersion:1,challengeId,nonce,origin,audience}` 由调用端 CSPRNG 生成并在当前请求保存；响应 `PlatformTimeResponse{schemaVersion:1,request,serverTime,issuedAt,expiresAt}` 完整回显，`serverTime=issuedAt`、寿命 ≤60s。签发端为配置 platformId，封套 audience 必须等于请求，origin 必须是已配置且实际受信 HTTPS 的原 origin，禁止重定向。首次 keyset 先按下文通过受信 HTTPS 建立外部信任；不能拿此响应携带的钥或其自报时间建立根信任。

`verifyPlatformTimeResponse` 不要求已有 trusted clock：验证已可信 keyset/用途/签名、完整 expected request 与未消费 challenge、同一 boot 的单调往返 `0≤elapsed≤10000ms`，并在响应签名时间上核对 key 与 keyset 完整覆盖有效窗，拒绝 `serverTime<lastTrustedNow`。保守当前 UTC 上界取 `max(serverTime+elapsed,received.wallClockMs)`；若已经等于响应 expiresAt 也拒绝。返回 `anchor/time/consumeChallengeId` 仅是待提交提案，消费者须先持久原子保存时间高水位与挑战消费再发布 trusted 时间，不能仅把返回 flag 当持久证据。UTC 上界可能使授权略早失效，但不得延长绝对期限。

平台 OS 需同步时钟并监测回拨。端保存最后可信 UTC 高水位及 `PlatformTimeAnchor{bootId,monotonicMs,wallClockMs,trustedNow}`。`advancePlatformTime` 在同 boot 内取 `max(anchor.trustedNow+monotonicElapsed,wallClock)`；单调计时倒退、wall clock 相对已记录值回拨超过 5s、启动无有效锚点、boot 改变或持久高水位不匹配均停止离线准入并重新在线取时间；每次使用时间都不能降低高水位。不采用任意 Date header、App 自报时间或未绑定的缓存响应。持久时钟适配器及重启存储接线仍属于 B/C，不把纯函数的模拟 boot 样本当成设备时钟证明。

只容忍签发时间最多领先当前可信时间 5s 的传输/调度误差；**到期无正容差**：租约、登录、策略、keyset 与 challenge 在可信时间等于 expiresAt 即拒绝，不能加 5s 延长用户绝对授权。撤销清理额外保留 300000ms 是存储安全余量，不是有效期延长。时间值运算溢出 safe integer 时拒绝。

首钥仅在用户/本机明确配置单一 HTTPS origin 后，通过该 origin 系统 CA+主机名验证、禁止重定向取得；绑定 platformId 与 origin 持久化成功才发布信任。不能从 lease.kid 或任意 URL 自动取钥。keysetRevision 从 1 起；常规更新必须 `newRevision>storedRevision` 且签署者在旧集有效，先持久化新集合与高水位再发布；相同版本只允许同摘要原对象对账，绝不接受同版本替换。

keyset 有效期 ≤7d；新签发钥提前至少 24h 分发。`key.notBefore/expiresAt` 明确为**验证有效区间**，不把短期“停签时间”混作早于租约的验证终点。首次验签就要求 key.notBefore 不晚于对象 issuedAt、key.expiresAt 和当前可信 keyset.expiresAt 均完整覆盖对象 expiresAt；覆盖不足即拒绝，不能先接受然后因钥过期让 24h 租约提前失效。逐登录撤销的覆盖窗是 `[revokedAt,retainUntil)`，proof 是 challenge 窗。普通对象的当前时间仍检查到期，只有 keyset 更新是由旧信任认证向新信任迁移，不要求旧集覆盖新集整个寿命。`canIssuePlatformLease` 在签发前检查钥与 keyset 剩余至少完整 24h；不足时先完成新钥/新集分发，禁止为避开短钥而缩短产品规定的 lease 寿命。

持久 `PlatformKeyHistory` 保存 kid、公钥、用途、notBefore/expiresAt 与 `maxSignedExpiresAt`；`recordPlatformSignedLifetime` 在签发或已验证对象接收时形成新高水位，由消费者在发布之前原子持久。轮换的新 keyset.expiresAt 必须覆盖仍有效历史 `maxSignedExpiresAt`，避免更新集合后让已接受对象提前过期；签发端维护全局签发高水位，接收端不能以本机未见对象当作全局不存在。active key 与 history 公钥/用途/notBefore/expiresAt 必须完全一致，缺失历史不当作新 bootstrap。删除钥至少等待 `max(key.expiresAt,maxSignedExpiresAt)+300000`，不能以固定短重叠提前删钥；本地观测高水位不代表已知全局所有签发，完整窗口覆盖规则保证验证终点本身是保守上界。kid 永不复用，历史 kid 的公钥/用途/notBefore 不可改，expiresAt 不可缩短，墓碑在移除后仍保存。一个密钥可有显式用途集合但每次验签检查具体 purpose。更新链断裂、旧钥全失或泄露时，不接收未签替换：本机运维停新签发、保留审计/未知账本、提升受影响授权代次并重新登记/显式首钥建信任。不能用授权备份恢复较低 keyset/策略/撤销/签名期限高水位。

## 6. 控制、撤销与提交/ACK

控制类型仅为主设计列举的 11 种判别 payload，拒绝任意 RPC/脚本和 owner.transfer。`instance.mode.set` 的精确 payload 为 `{hostId,mode,exclusiveOwnerAccountId}`：exclusive 必须明确有效 `acc_` owner，shared 必须显式 null；缺失、exclusive+null、shared+owner 全拒绝。目标 owner 与 mode 一起进入参数摘要、同 ID 冲突判定和恢复账本；desired 目标不得写入已确认 Instance/HostPolicySnapshot。只有 applied 的 mode 操作经 expectedRevision 核对才同时推进 mode/owner，其他控制推进保持二者原值。管理员 actor 来自中心会话，bridge actor 来自实例签名，业务 actor 来自 principal。状态为 `submitted→pending_sync→applying→applied|blocked|failed|unknown`；unknown 只能核实原 operationId 回到有证据的终结结果。blocked/failed 为终结，管理员刷新前提后明确用新 ID 发起，不自动重试。

同 scope+operationId 同摘要返回已授权可查询的原结果；异摘要 409 `operation/conflict`；先查重再检查“新操作”的 expectedRevision，防止成功重试被当前修订误拒绝，但查重前仍检查查询权限。新操作 expectedRevision 不等于当前修订，409 `revision/conflict`。快照修订只能前进；同修订异摘要拒绝并报警。控制游标是每 host 单调 safe integer，逐条消费或由签名完整快照覆盖已知缺口，不能仅取 max 吞掉缺失撤销；未终结操作单列持续对账。轮询正常等待 25s、HTTP 总预算 35s；失败指数退避 1/2/4/8/16/30s 上限、全抖动，网络恢复立即发起；这是控制读取退避，不允许重放未知业务。

- r7→r8 模式 blocked：r8 持久 blocked+消费游标，模式保持 r7；r9 撤销在 r7 模式上应用，policyRevision 可到 9，r8 仍 blocked。中心不能把 r8 目标放进 r9 快照。
- r8 unknown：限制性覆盖层继续持久撤销并停止签发；增权若依赖目标模式返回 `instance/mode-blocked`。模式提交前在同协调器重查最新撤销和 expectedRevision；更高修订使旧前提无效则终结失败，而非迟到覆盖。
- L1 签发与注销事务串行：租约签发事务更新该 host+login 的 maxIssuedLeaseExpiresAt；注销持久撤销/禁止后续签发/outbox。同账号 L2 不改 epoch。`retainUntil>=max(maxIssuedLeaseExpiresAt,revokedAt)+300000`，在可信时间达到 retainUntil 后才可清理；过期策略须重新同步，不能借删除记录接受旧租约。
- bridge 单提交单元包含有效策略、ACL、epoch、撤销、操作结果、游标、待发审计。文件后端必须 temp write→fsync file→atomic replace→支持平台的目录持久化→提交成功；任一步失败不发布内存、不 ACK applied，保留 unknown/恢复证据。不能把两份文件的 rename 叫跨文件事务。
- commit 后才发布内存和退役受影响连接/对象围栏，ACK 携原 operationId、结果修订、持久消费游标及结果摘要。ACK 丢失重发同 ACK 或查询同 ID，不再调用宿主/转换。平台 ACK 入库失败继续 pending/unknown；高 appliedRevision 不补造某项成功。

错误冻结：400 `request/invalid`、413 `request/too-large`、401 `auth/invalid|auth/expired`、403 `permission/denied|device/not-approved`、404 `resource/not-found`、409 `revision/conflict|operation/conflict|instance/mode-blocked|account/last-admin`、429 `rate/limited`、503 `authority/unavailable`；协议辅助另有严格解析/签名/时钟/信任错误，映射时不泄露内部细节。RPC 使用共享业务错误，不混入 HTTP 字段。未知副作用是操作状态，不借 retryable=true 鼓励重放。

### 一次共享授权回执

`session/access/set` 必须在线向中心获取 `session-share-receipt`，不因缓存租约/策略有效而允许离线增权。[共享回执接口](../../../../packages/mobile-protocol/src/platform-share.ts)冻结 payload：`{schemaVersion:1,operationId:bop_,hostId,sessionId,ownerAccountId,sharedWithDigest,expectedAclRevision,nonce,issuedAt,expiresAt}`；nonce CSPRNG 32 字节、寿命 ≤60s、issuer=可信平台、audience=精确 host。管理员不代替 session owner 签业务请求。

`platformShareTargetBytes(accountIds)` 是此处目标集合的唯一规范化例外：验证最多 1000 个有效 account ID，去重、按 ASCII 排序，以 canonical JSON 数组 UTF-8 计算 SHA-256；回执签的是该 digest，消费端以同函数重算。输入 ACL 的共享名单仍要求唯一且不含 owner。空目标生成 private ACL；非空生成 shared。intent 明确绑定原 operationId、host/session/owner、目标名单、expectedAclRevision 与 nonce。跨 session、host、owner、摘要、修订、nonce 或 audience 的复用全部拒绝。

消费顺序为当前主体查询权限→原 ID/完整 intent 与原回执查重→仅新操作验签/时间/当前 owner/ACL CAS/nonce。已持久 applied 或 failed 返回原结果，即使回执现已到期也不重复应用；unknown 只 `reconcile-original`。`decideSessionShareReceipt` 返回 `commit-share` 提案，`consumeSessionShareReceipt` 要求消费端 CAS 回调原子检查 operation 不存在、issuer+nonce 未消费、ACL revision/owner 未变，并同一事务写新 ACL、nonce、原结果和 audit/outbox，成功后才能发布。CAS 失败返回 `revision/conflict`，不消费 nonce、不发布。共享包没有持久数据库，不能把回调接口或内存反例当作生产原子性证明；B/C 必须故障注入。

## 7. 宿主准入与模式能力矩阵

创建/fork 顺序固定：持久 intent（actor+原 operationId+输入摘要）→持久标记已准入调用→至多一次真实宿主调用→保存返回 ID/证据→原子提交私有 ACL 与结果→发布。fork 先核对源访问权，目标 owner=可信创建者、sharedWith=[]。超时、返回携 ID 的失败、调用已发出但无结果、返回后提交失败都保留原 ID 对账，不重放。

返回 ID 必须证明为本操作新对象或可安全复用的空对象；传入 sessionId 只是请求值，不证明宿主照办或幂等。任何候选已存在他人 ACL 均不能覆盖；空历史不能证明无 ACL/无未知操作占用。无法证明时隔离候选并 blocked/unknown；管理员首次分配同样不能抢占未知操作候选。列表差集、时间邻近、标题与双扫描一致均不作为唯一关联证据。

模式启用/转换必须同时拥有：覆盖内存/持久历史/归档/隐藏/空白/其他创建来源的完整枚举；同一原子边界阻止桌面、CLI、插件、后台与 bridge 创建/fork；持久水位/围栏令牌覆盖扫描至 ACL/模式提交，并能崩溃恢复。只暂停 bridge 或运行两次相同 list 不满足。能力缺失返回 terminal blocked、保持原模式，限制性撤销仍可提交。初次模式启用同样受门槛约束，不因尚无旧模式绕开。

实际版本、可用方法、隔离调用结果与缺口集中在[证据](phase-a-evidence.md)；没有真实证据前不把该矩阵标为模式可用。阶段 D 可消费 HostCreationCoordinator 接口：`withCreationFence(hostId, callback({fenceToken,completeInventory,watermark}))`。优先由 bridge 包提供正式组合的宿主侧 provider、严格库存和持久协调器；只有证实必要扩展点缺失才补 DSH 接口。必须证明全入口覆盖，不能用仅保护 bridge 调用的 mutex 代替；当前无该能力时适配器直接返回 blocked。bridge 业务停用不必禁止桌面创建，重新启用完成库存/操作对账前不恢复平台授权；provider 生命周期另做隔离验证。路线、正向插件原型与剩余退出条件见[追加核查](phase-a-evidence.md#8-a-05-追加核查bridge-插件优先路线)。[真实 JSONL/Agent/崩溃实验](phase-a-evidence.md#9-a-05-真实-provider--jsonl--崩溃窗口追加实验)进一步确认：create 返回 pending，显式 flush 才形成持久记录；仅隔离 service 的 facade 会被 JSONL 普通 live event/flush 路径绕过，不能作为完整排空证明。模式能力仍 blocked，未接入产品。

[事件域、物理库存和跨进程门实验](phase-a-evidence.md#11-a-05-事件域严格库存与跨进程门追加验证)分别提供正向证据：独立 Context 可阻止原 live 订阅旁路，受限 v4 物理扫描可报告逻辑列表遗漏，同一门文件可跨进程互斥且不长期占用撤销 authority。后续[持久同链实验](phase-a-evidence.md#12-a-05-持久接纳原操作与发布边界的同链实验)已将事件账本、原 ID/候选、gate、私有 admission CAS 和库存报告集成，并验证关闭后事件与受控进程退出恢复。它仍不是生产 Host create/fork 完成协议；完整 pending/live/归档库存、全入口与外部写者参与、事件发布前失败语义和真实 HMR 尚未闭合。扫描 `cooperativeComplete` 不等于全库存，锁恢复或 admission_committed 不等于原 Host 业务成功，模式能力继续 blocked。

[真实 controller 与正式 bundle 验证](phase-a-evidence.md#13-a-05-真实-controller-与正式-bundle-加载验证)已补充实际 AgentLoop/controller 返回、live/cold 空复用、失败携 ID、原 ID 对账及进程退出的局部证据。后续实现必须保存同一个严格输入快照用于摘要/授权/宿主调用，账号 ACL 与当前登录撤销分别校验，查重也检查当前登录。fork 完整种子/end-seed append/flush 后才能读回执和准入；admission 与最终 Host return 仍须区分。正式 patch 的 name 是身份 guard，替代 provider 应禁用旧行再插入新 id，且 registry 明确依赖 sessionPersistence，不能只改 name 或依赖行顺序。[同载协调与库存/卸载验证](phase-a-evidence.md#14-a-05-同载协调库存并集与真实卸载验证)进一步将原账本/门/结果库、真实 controller/AgentLoop 和 union 放入同一个正式加载组合，补充真实 framework dispose 的正反证据，并修正旧 tagged fixture 的 live observer 漏接。union 的 complete/atomic/modeEligible/globalParticipantsVerified 仍恒 false，post-mutation capture 和 raw 依赖单独失效尚不能保证生产发布/恢复。最小 bundle 不是 fullHost；完整库存、全入口和真实 HMR 生命周期未闭合，仍不启用模式能力。

[插件整体路线判定](phase-a-evidence.md#15-a-05-插件整体可行性最终判定)确定采用 bridge 包内的启动协调 provider、受控实例/home/持久域与自有权威 catalog。正式 home patch 可向同 home 正常 profile 分发入口；公开 provider/Loader 生命周期能实现持久恢复门，尚无必改 DSH 内核的证据。home 正控仅验证所测 create/fork，不能冒充全写者准入；共享物理域的其他 home/embed/后置 overlay 必须参与同一协调或拒绝模式启用。既有本实例历史/归档/隐藏会话不能用空新 root 排除，不迁移旧身份或旧授权。原子库存、参与者检查和生产单提交仍须实现/验收；当前 blocked 不变。逐项关闭条件以[当前路线复核 A05-01～12](phase-a-route-review.md#5-a-05-逐项关闭清单)为验收入口：门须覆盖 controller 返回后的 pending/flush 与已有句柄，不能只锁 create/fork；依赖失效须由资源所有者显式 stop→drain→flush/close，不能把 Cordis 并发 effect 的终态当成中间时序证明。上述均为插件实现/验收条件，目前未确认必须增补 DSH 的公开接口缺口。

## 8. 平台独立网络边界

平台 origin 固定为单个小写 MagicDNS FQDN 的 `https://host.tailnet.ts.net:443`（序列化省略 :443），禁止 IP、userinfo、query、fragment、非根配置路径及公网 fallback。平台账户不提供 Tailnet 入网。Mac mini Serve 只 Tailnet，不启用 Funnel；上游仅绑定受控 loopback HTTP，证书由 Serve 提供。

PlatformApiTransport 未来接口接受相对 `/api/v1/*` 路径、方法、body、当前账号凭据和取消信号；原生层用现有内嵌 Tailnet 的私有 SOCKS handle，但建立独立 OkHttp client：系统可信 CA、默认 hostname verifier、TLS SNI 保留原 FQDN、禁止所有自动重定向（含同 origin），不设置 bridge SPKI pin/业务配对凭据。每次重定向返回显式错误，由调用方检查并作为配置问题处理；绝不携 Cookie/Bearer/证明重新发往 Location。关闭、暂停或退役 Tailnet generation 要取消该 client 的请求与连接池。

业务通道继续原 bridge pin+配对/业务路径白名单，平台 token/cookie 不交给 bridge；更新、WebView、系统 fetch 不能冒充内嵌网络已就绪。Serve 前提、DNS/SNI/CA/域名/重定向反例和设备待验证步骤见[证据](phase-a-evidence.md)。本机实验只证明所用 TLS 栈和探针策略，不证明 Android/Serve 真链路。

## 9. 故障注入与后续验收矩阵

| 编号 | 注入窗口 / 反例 | 必须观察的不变量 | 本阶段边界 |
| --- | --- | --- | --- |
| A01 | L1 注销、L2 同账号租约；清理早于 retainUntil | L1 拒绝、L2 继续；撤销不早删 | 共享纯函数/对象反例，服务端事务待 B |
| A02 | r7→r8 blocked→r9 revoke；另测 r8 unknown | r9 保持原模式、撤销推进；依赖目标增权拒绝 | 协议判定与状态示例；协调器待 B/D |
| A03 | 同 ID 同参/异参；旧 expectedRevision | 原结果复用/409、旧值不覆盖新状态 | 协议 decision helper；持久账本待 B/D |
| A04 | 用途错、aud 错、未知 kid、同 kid 换钥、旧 keyset | 全拒绝，旧高水位不退 | 共享真实签名测试 |
| A05 | create/fork 调用后超时/崩溃、已有他人空 ACL | 不重放、不抢归属、不发布未知对象 | 宿主隔离探针+协议判定；跨进程账本待 D |
| B01 | SQLite commit 前/后与签发、logout 竞争 | commit 前无租约发布，logout 后不再签；L2无影响 | 注入 gateway transaction/sign/publish，待 B |
| B02 | bridge temp write、file fsync、replace、dir fsync 任一步失败 | 不发布、不 ACK；启动保留上次有效状态或停止准入 | 注入 policy store durableCommit，每窗口 kill 子进程，待 C |
| B03 | commit 后 publish 前、publish 后 ACK 前进程结束 | 按原 ID 恢复同结果，不重复副作用 | 注入 publish/ack sender，待 C/D |
| B04 | ACK 网络丢失、平台保存 ACK 失败、重复 ACK | 持久结果保持；按原 ID查询；高水位不补成功 | 注入 ack transport/db，待 B/C |
| D01 | fence 后桌面/CLI/fork 竞争与水位丢失 | 覆盖所有创建入口，无法证明则 blocked | 优先验证 bridge 提供的宿主侧 provider/持久围栏，缺扩展点再补 DSH；待 D 前置 |
| C01 | 单账号保存/删除失败、重启、迟到通知/inbox | 先持久退役，残留凭据不得恢复，保留安装钥 | 原生安全存储/通知注入，待 C |
| E01 | 制品刷新/live 切换/DB commit/响应每窗口 kill | live target/previous摘要按原 ID对账，第三摘要冻结 | 发布账本与实际下载联合验收，待 E |

本表是验收规格；执行状态逐条见证据，不把尚无消费者的 B/C/D/E 故障写作已通过。

## 10. 可执行字段、向量与阶段交接

精确 TypeScript 字段表及独立解析器在 [platform.ts](../../../../packages/mobile-protocol/src/platform.ts) 和 [platform-entities.ts](../../../../packages/mobile-protocol/src/platform-entities.ts)，全部字段必填，允许无值的字段必须显式 null；未知字段拒绝。解析先由 [descriptor snapshot](../../../../packages/mobile-protocol/src/platform-data.ts)递归读取 own data descriptor，再对同一快照验证并返回，不再 `JSON.stringify` 原输入；不触发原对象 Get/toJSON，Proxy 的描述符陷阱抛错则拒绝。返回新对象或 null，不带默认值/类型强转。`PlatformUser`、`PhoneRegistration`、`PlatformInstance`、`InstanceMembership`、`PhoneInstanceGrant`、`LoginSession`、`OneTimeCredential` 是存储实体，含口令/令牌摘要的记录禁止直接序列化到 API。API view 应显式 allowlist，不靠 JSON.stringify 隐藏秘密。

| 核心对象 / 共享解析器 | 字段补充与本阶段接口边界 |
| --- | --- |
| `parsePrincipal` | schemaVersion、accountId/hostId/registrationId/deviceId、loginSessionId/leaseId/bindingId、deviceKeyFingerprint、authEpoch、policyRevision；只能由认证结果构造 |
| `parseBusinessLease` | 主体四元组、schemaVersion、leaseId/loginSessionId/fingerprint/authEpoch/policyRevision、issuedAt/expiresAt/loginAbsoluteExpiresAt；kid/issuer/audience/signature 在封套，不混进 payload |
| `parseHostPolicySnapshot` | schemaVersion、hostId/policyRevision/mode/hostEpoch/hostStatus/hostApproval/exclusiveOwnerAccountId、issuedAt/expiresAt、members/phoneGrants/subjectEpochs/revokedLoginSessions；每数组必有，空数组可用但不会授予缺失权限；subjectEpochs 是有效授权投影，账号状态仅 active/disabled，invited 没有投影 |
| `parseLoginRevocation` | schemaVersion、hostId/accountId/loginSessionId/operationId、revokedAt/maxIssuedLeaseExpiresAt/retainUntil；三个时间不是租约期限延长 |
| `parseControlOperation` | schemaVersion、operationId/type/payload/status/requestedBy/requestedAt/updatedAt/expectedRevision/desiredRevision/resultRevision/controlCursor/payloadHash/lastReconciledAt/error；desired>expected，applied 的 result=desired，其他状态 result=null；blocked/failed 必有 error，其余 null |
| `parseBusinessOperation` | schemaVersion、operationId/hostId/accountId/type/sourceSessionId/requestDigest/principal/admittedPolicyRevision/sourceAclRevision/status/evidence/sessionId/createdAt/updatedAt；阶段 `intent/host_dispatched/host_recorded/committed/failed/unknown`；evidence 的 requestId/messageId/sequence 均可空，不虚构宿主字段；fork 必有 sourceSessionId/sourceAclRevision，create 两者 null；recorded/committed 必有结果 ID |
| `parseSessionAccess` | schemaVersion、hostId/sessionId/ownerAccountId/visibility/sharedWithAccountIds/aclRevision；未归属 owner=null，不允许共享；证据由 BusinessOperation 或分配操作关联 |
| `parseAccountContextV2` | schemaVersion=1、version=2、capability、principal、account{accountId,displayName}、scope{accountId,hostId,registrationId,bindingId}、mode、actions、leaseExpiresAt/policyExpiresAt；scope 必与 principal 相等；actions 仅 session.read/create/fork/share，不把管理员能力混入业务 |
| `parsePlatformTimeRequest/Response` | 请求固定 challengeId/nonce/origin/audience；响应完整回显 request，并含 serverTime=issuedAt、expiresAt；本身不授业务权，消费与时钟高水位须持久 |
| `parseSessionShareReceipt` | operationId/hostId/sessionId/ownerAccountId/sharedWithDigest/expectedAclRevision/nonce/issuedAt/expiresAt；回执之外仍需当前 owner 准入和 ACL CAS，不能靠签名跳过 |

注册的公钥/指纹对应性必须由消费端用真实 SHA-256 检查；数据库须保证账号设备非撤销登记唯一、成员/授权复合唯一、外键与最后管理员约束；单对象解析器不查询数据库。`PlatformInstance.mode=null` 明确表示初始模式尚未确认，此时 appliedRevision=0、策略时间为 null、owner=null，禁止业务准入；exclusive 必有 owner，共享 owner=null。desired/applied 高水位不能替代 pendingModeOperationId 的单项结果。

登录/存储的额外参数冻结：Argon2id v19，内存 65536 KiB、t=3、p=1、随机盐 16 字节、hash 32 字节，PHC 文本；活跃账号必有 hash，邀请账号为 null，停用的未激活账号可 null。密码输入 8–1024 UTF-8 字节，不 trim 或 Unicode 归一化，初次部署在 Mac 压测资源但不得静默降级算法。令牌 CSPRNG 32 字节，存储 SHA-256 摘要，摘要不作为 bearer。刷新代次从 1 起；前一刷新摘要最长保留 30s，且只允许同账号/钥/原 requestId/同参数的已提交结果复用，异请求/异参数/超窗视重放；消费与轮换同事务，不靠窗口允许多次签发。Web 无 refresh 字段（显式 null）；App 必有指纹与 refresh 摘要。一次凭据 `activate` 24h，`password-reset/local-recovery` 30min，consumedAt/invalidatedAt 互斥；同用途重发与消费由中心事务实现。

[规范编码与验签](../../../../packages/mobile-protocol/src/platform-sign.ts)固定对象键 ASCII 升序、数组线序、深度≤32、节点≤262144、单数组≤10000、总 UTF-8≤1 MiB。签名字节仅排除 signature；签名对象的**传输字节**是包含 signature 的完整 canonical JSON。[wire 入口](../../../../packages/mobile-protocol/src/platform-wire.ts)先限制字节数、严格 UTF-8，再解析并与 canonical 字节逐字相等，因而拒绝重复键、BOM、额外空白、数字/转义别名；对象级 parse 不声称能看见 JSON.parse 之前已经丢失的重复键。普通非签名 HTTP body 的重复键拒绝层仍由 B 实现，不得先宽松 JSON.parse 后当作已校验。

[前置判定](../../../../packages/mobile-protocol/src/platform-decisions.ts)提供协商、challenge、租约/逐登录撤销、握手、控制去重与恢复、模式未决增权围栏、策略安装和业务未知恢复。它们没有宿主调用/网络/落盘副作用。验签成功 flag 必须由本机 verifier 产生，禁止从请求读取；时间 trusted 标志由持久时钟适配器产生。policy install 的相邻快照检查不替代被移除主体的 epoch 墓碑，消费者必须另持久保存历史高水位，防止删除后重新引入旧代次。

后续接线接口：B 的 `PlatformAuthorityStore.transaction` 覆盖账号/登记/登录/keyset高水位/挑战消费/租约最晚期限/control outbox；C 的 `PolicyStore.durableCommit` 提交前文完整单元，成功返回才 publish/ACK；C 的 `PlatformApiTransport` 按 §8 独立原生通道；D 的 `BusinessOperationStore.claimDispatcher(operationId)` 提供唯一持久调度权、`HostOperationEvidence.lookup(operationId)` 仅返回可信关联证据，以及 §7 全入口 fence。能力不存在时返回 blocked/unknown，不以类型存在作为实现存在的证据。

可直接交接的[公开签名向量 JSON](../../../../packages/mobile-protocol/test/platform-vector.json)包含完整封套、规范 UTF-8 和 raw 公钥；签名字节 SHA-256 固定为 `845bfcc3864b84b768e71fcf4fdaf009886d375c66216c0365b370823683de32`。[wire 测试](../../../../packages/mobile-protocol/test/platform-wire.test.mjs)独立用 Node Ed25519 验签后与构建 lib 的字节/解析逐字比较；不是每次生成随机向量再自证。新版帧反例见[握手测试](../../../../packages/mobile-protocol/test/platform-handshake.test.mjs)；[双向真实签名测试](../../../../packages/mobile-protocol/test/platform-handshake-crypto.test.mjs)以独立临时 host/App Ed25519 钥验证同一 challenge、offer 摘要及 audience 转换，覆盖篡改、错钥、回放与到期。

新增[时间/共享回执固定公开向量](../../../../packages/mobile-protocol/test/platform-authority-vectors.json)分别固定签名字节 SHA-256 `8b7ec8e24ecfc247a75a73a14df744dc71c32bd71c434454ed2f8acdd57809d8` 与 `ef2fdf4b6ea25a2209d77c5e3ed974e4b536b78ced7926929c8668772c686327`；[整改反例测试](../../../../packages/mobile-protocol/test/platform-remediation.test.mjs)独立用 Node Ed25519 验证固定字节，并覆盖 owner、短钥/短 keyset、轮换期限、Proxy、proof 容差、时间回放/回拨和 share CAS/原 ID 重试。

测试向量与反例另见 [平台契约测试](../../../../packages/mobile-protocol/test/platform.test.mjs)、[实体测试](../../../../packages/mobile-protocol/test/platform-entities.test.mjs)、[wire 测试](../../../../packages/mobile-protocol/test/platform-wire.test.mjs)。平台测试的 `--vectors` 输出公开 raw32、公认 canonicalUtf8、bytesBase64url、SHA-256、signature 和完整封套，不输出私钥；跨端需逐字复算。所有 API 鉴权、存储事务、时钟恢复、原生网络和宿主协调验收仍须按[证据](phase-a-evidence.md)补齐。
