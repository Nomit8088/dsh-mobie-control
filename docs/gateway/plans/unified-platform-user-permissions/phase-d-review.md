# 阶段 D 独立验收：共享授权、宿主一致性与 Android 内容退役

2026-11-19，首次验收。状态为不通过，整改交回原实施会话。此记录的对象是工作项 21–29 的工程实现和真实能力准入。依据为[总体设计](../unified-platform-user-permissions.md)、[阶段 D 契约](phase-d-contracts.md)和[阶段 D 实施证据](phase-d-evidence.md)。

## 1. 验收结论

| 决策 | 首次结论 | 可判定依据 |
| --- | --- | --- |
| D 工程交付 | **不通过** | App 正常业务在首条请求关闭连接。Bridge 的创建候选可使已有会话失去访问，回执原操作重试受最新修订误拒，两个 actor 的账本可记录两笔成功而宿主只执行一次。模式切换存在限制投递和 ACK 终结缺口。 |
| 真实共享及双向转换准入 | **阻断** | 普通生产启动没有 D 的协调测试权限。A-05 的真实同根全写者、原历史完整性、原创建证据和恢复水位未齐。A-04、C20 和系统级 Android 内容退役待实测。已安装 provider 定向回归本轮另有 1 个失败。 |
| 阶段 E 可消费接口 | **隔离开发条件通过** | 可用签名夹具消费角色、会话 ACL 契约、控制状态和短时管理清单，作为 UI 和协议联调。只有相同原操作的确切终态 ACK 才可显示控制已生效。生产共享接入、转换、自动重派、把 `unknown` 视为成功及资产内容展示均无准入。E35 依赖的 C20 与 D23–28 尚未验收。 |

§9 是实施者的整改记录。2026-11-19 第二轮独立复核见 §10，首次结论与反例按原样保留；工程交付和阶段 E 的最新判定以 §10.6 为准。

## 2. 基线、环境与前置证据

- 工作目录 `D:\dev\agent_dev\dsh-mobie-control`。初检 `git rev-parse HEAD` 为 `25e79d444cff13751b3e7f8c1035dc1166f6452d`，`master...origin/master [ahead 5]`。`git status --porcelain=v1 -uall` 显示 112 个已跟踪路径有未暂存修改，无已暂存修改，47 个未跟踪文件。使用 HEAD 加这些待验工作区改动作为基线。
- `git ls-files --others --exclude-standard` 的 47 个文件包含 15 个 D 文档、源文件、`lib`、测试文件和 32 个旧 A 探针产物。D 集合包括 `phase-d-contracts.md`、`phase-d-evidence.md`，Bridge 的 `platform-session-{service,state}` 源码及生成件、`phase-d-{dispatcher,gateway-integration,publication}` 与 `platform-session-service` 测试，以及 Protocol 的 `platform-session-access` 源码和生成件。A 探针位于 `tools/bridge-probe/phase-a-coordination-runs/` 下三个 2026-11-17 目录，运行批次分别为 `08-32-18.868Z-6b0f5d1b`、`08-33-19.172Z-97e7833e`、`08-34-07.597Z-efe35c51`。这 32 个旧产物未进入执行快照。
- Windows、Node 24.14.1、pnpm 11.7.0、Temurin JDK 17、Android API 37.0 stub、Kotlin 2.2.21。执行副本和新增探针放在被忽略的 `.tmp/phase-d-review-20261119/`。Gateway 使用 loopback 动态端口、临时 SQLite、生成的 Ed25519 测试身份，Bridge 使用独立 authority 目录。隔离宿主由测试 adapter 提供内存历史和写者见证。App JS 的账户接口连接同一个 Gateway HTTP；socket 使用内存传输，TLS pin 参数进入 store，网络 TLS、系统信任和 Android 设备层均未执行。
- 已读取仓库和文档约定、权限表、模式和 21–29 工作项，以及 [A 契约](phase-a-contracts.md)、[A 路线复核](phase-a-route-review.md)、[B 独立复核第 8 节](phase-b-review.md#8-整改独立复核2026-11-18)、[C 契约](phase-c-contracts.md)、[C 独立复核](phase-c-review.md)、[C 实施证据](phase-c-evidence.md) 和 D 契约及实施证据。B-01、B-02 有独立整改关闭记录，范围为 B 的控制面条件。C 独立报告止于首次验收。C-01～C-10 的后续修改和固定 owner 交付属于实施记录。第 7 节列出本轮独立复跑与仍待关闭的能力。

## 3. 工作项 21–29 验收矩阵

| 项 | 需求 | 实现入口 | 本轮独立证据 | 结论 |
| --- | --- | --- | --- | --- |
| 21 | 可信 actor 创建和 fork，意图先于宿主，按实际 ID 单次归属，提交后发布 | [Bridge 分派](../../../../packages/dsh-mobile-bridge/src/bridge.ts#L1712)、[原操作与创建权威](../../../../packages/dsh-mobile-bridge/src/platform-session-service.ts#L344) | 诊断链路创建 S 和 fork S2，各一次宿主调用，私有 ACL、历史与 actor 对应。注入宿主返回已有 ACL 的 ID 及源 ID，已有会话变为不可读。注入宿主已返回、Bridge 首次落账前故障，原 ID 启动后可查，首次响应缺 ID。 | 不通过，D-02、D-03 |
| 22 | 在线回执、预期修订、一次消费、幂等返回、撤权时拒绝 | [签发](../../../../packages/gateway/src/platform-api.ts#L271)、[ACL 事务](../../../../packages/dsh-mobile-bridge/src/platform-session-service.ts#L254)、[响应围栏](../../../../packages/dsh-mobile-bridge/src/bridge.ts#L1699) | 真实 HTTP 签发、CAS 和撤销。B 读名单而无法修改，M 对 S 按不可见处理。模拟中心不可达时修订不变。原操作 r2 在 r3 之后精确重试被误拒，真实中心未重复签发。 | 不通过，D-04 |
| 23 | 原持久域双向转换，全写者参与，限制优先，结果恢复 | [中心队头](../../../../packages/gateway/src/platform-control.ts#L881)、[宿主提交和 ACK](../../../../packages/dsh-mobile-bridge/src/platform-control.ts#L308)、[模式围栏](../../../../packages/dsh-mobile-bridge/src/platform-session-service.ts#L537) | 夹具双向转换及重载均观察到 owner 保持，还复跑不同根、无全写者和他人 owner 阻断。真实 HTTP 反例删除初始 shared 的 ACK 返回提案仍推进游标。非法围栏返回可让 applied 先落盘。真实逆转、旧句柄、待 flush 和全写者并发缺证。 | 工程不通过，真实两向阻断，D-05～D-07、A-05 |
| 24 | 最小管理员清单，首次分配 CAS，已有归属、归档他人及未知候选保守处理 | [管理 JSON 路由](../../../../packages/gateway/src/platform-web.ts#L152)、[报告](../../../../packages/dsh-mobile-bridge/src/platform-session-service.ts#L609)、[分配 CAS](../../../../packages/dsh-mobile-bridge/src/platform-session-service.ts#L591) | 两个 Web 管理员对同一对象提交不同 owner，HTTP 分别为 202、409，宿主 `applied` 一次，ACL 由 1 升至 2，重分配为 404。另复跑普通用户拒绝和过期报告。无 ID 的未知创建把健康已归属对象带入管理员清单。 | 主链有隔离证据，最小清单不通过，D-08 |
| 25 | 仅合法对象参与列表、搜索、计数、页边界，旧游标与子对象失权 | [集合授权](../../../../packages/dsh-mobile-bridge/src/bridge.ts#L1647)、[集合投影](../../../../packages/dsh-mobile-bridge/src/sessions.ts#L841)、[子对象](../../../../packages/dsh-mobile-bridge/src/bridge.ts#L1490) | 分页首尾、不同账号/查询及撤销前游标，子历史、延迟 follow 与最后发布点有隔离证据。全库搜索截断后合法匹配丢失且 `hasMore=false`。 | 部分通过，搜索不通过，D-09 |
| 26 | scoped 实时、断线补收、pending、inbox、系统动作和冷启动退役 | [Bridge 通知](../../../../packages/dsh-mobile-bridge/src/notifications.ts#L52)、[App 推送](../../../../apps/mobile/src/store/platform-business.ts#L339)、[Android inbox](../../../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/PlatformNotificationInbox.kt#L144) | Bridge 同连接仅收合法通知，B/S 撤销后回放仅保留 S2。断线重连返回 reset 且漏项不补。App 忽略实时 pending，平台通知点击止于 App 外壳。JS、JVM 和系统须分别取证。 | 不通过，D-10、D-11，实机待验 |
| 27 | 按宿主交付坐标校验、文件元数据、预览、缓存和后续块退役 | [文件解析、读取](../../../../packages/dsh-mobile-bridge/src/files.ts#L243)、[预览缓存](../../../../packages/dsh-mobile-bridge/src/file-preview.ts#L50)、[App 文本预览](../../../../apps/mobile/src/store/platform-business.ts#L559) | 隔离链路验证预览与 2 字节首块，延迟的下一块撤销后无响应字节，后续 RPC 在对象准入即拒绝。Bridge 对资源/预览/附件跨 scope 有回归。原样 App 受 D-01 阻断，平台面板完整下载、PDF 与系统缓存换号待验。 | Bridge 隔离范围条件通过，完整 App 与系统路径待验，D-01、D-12 |
| 28 | 实际 actor、原 ID、竞争只产生一次预期效果，证据不足保留 unknown | [业务分派](../../../../packages/dsh-mobile-bridge/src/bridge.ts#L1751)、[pending 结算](../../../../packages/dsh-mobile-bridge/src/pending.ts#L780)、[发送去重](../../../../packages/dsh-mobile-bridge/src/sessions.ts#L1153) | A/B 竞争审批仅一次宿主调用。肯定 settled 证据明确匹配原操作后才提交，撤销后不可查询。A/B 复用同原 ID 及相同文本，两个 committed 对应一个 Host prompt。 | 不通过，D-13。真实宿主迟到、重启对账仍缺证 |
| 29 | 普通 App 页面验证 owner/收件人、修订/离线、fork、撤销旧页、换号与独享 | [设置入口](../../../../apps/mobile/src/screens/SettingsScreen.tsx#L72)、[平台面板](../../../../apps/mobile/src/ui/codex/PlatformBusinessPanel.tsx#L154)、[请求编码](../../../../apps/mobile/src/protocol/platform-client.ts#L68) | 原样 App store 握手成功后在首条业务请求关闭。诊断层确认 store 的名单、只读、撤销清屏与私有 fork 路径。JS 测试覆盖旧响应和换号逻辑。fork 提示和提交状态已静态核对，未挂载真机 UI。 | 不通过，D-01、D-12，C-07 仍影响准入 |

## 4. 四身份生命周期与并发证据

原样路径由 `PlatformBusinessStore` 请求 Gateway 的签名绑定和租约，经 `MobileTransport.registerConnection` 走真实 Bridge offer/challenge/hello 和请求分派。A 收到接受帧后，发送的第一条 `session/list` 字节为 `{"t":"req","id":"p1","method":"session/list","args":{}}`。Bridge 关闭为 `4002 protocol/bad-frame`，App 返回 `authority/unavailable`，没有业务响应。原样路径的验收在此失败。

续查使用诊断 socket adapter 对 App 发出的 `req` 应用仓库的 `platformCanonicalJson`。Gateway HTTP、Bridge 的会话 ACL、账本和回执验证、App store 保持原样。store 没有相应方法时，通过同连接发已认证 RPC，表中已注明。

| 步骤 | A owner | B 收件人 | C 同实例，无 S 授权 | M 平台管理员，无 S 授权 | 可核对记录 |
| --- | --- | --- | --- | --- | --- | --- |
| 创建 S | store 创建并读取，ACL 私有、名单空 | 列表空，搜索空，ID 与不存在对象返回一致 | 同 B | 同 B | 创建调用前已观察到 `host_dispatched`，真实产物 ID `S`，actor A。应用清单由内存历史宿主返回。 |
| 分享 S | 收到修订 2。故意阻断中心回执路由后，名单写失败且修订仍为 2 | store 读取共享前的历史，`canManageSharing=false`，直接 ACL 写 `permission/denied` | 保持不可见 | 写 ACL 得 `session/not-found`。管理清单使用单独 HTTP 权限 | Gateway 收到原 ID 并签发 owner A、S、期望修订和目标摘要绑定的回执。普通线上无转交业务方法。 |
| B fork S | 对 S2 历史按不可见处理 | store fork S2 并打开历史。owner B、private、名单空，复制历史仍在 | 无自动权限 | 无自动权限 | ACL 直接从本机账本核对，宿主 fork 一次，actor B。面板提示顺序静态确认，设备交互未执行。 |
| 活跃读取及撤销 | 仍收 S 通知，ACL 修订升至 3 | S follow、文本预览、通知及待审批已建立。撤销后 store 清 S 的历史、预览和 pending，S2 可继续使用。原 S 业务结果、旧页面游标、未提交审批和文件续块均拒绝 | 既无通知也无 revoke push | 同 C | B/S-only revoke。跨撤销的在途宿主读返回后发布 0 字节。A/B 同时审批时，宿主 effect 1 次，原 B 记录需精确证据才从 unknown 结算。 |
| 冷起 App store | 保持 S | 同一账号重建 store，列表继续见 S2 和另一个共享会话。旧通知游标 `reset=true` 且 0 条，包含断线期间本可见 S2 的漏项 | 保持隔离 | 保持隔离 | 这里的冷起是 JS 进程内新 store。Android inbox、锁屏及系统 PendingIntent 见第 7 节。 |
| 单独停用 owner | 管理 HTTP `user.status.set` 后，新租约 challenge 401，旧连接不能写名单 | 另一个由 A 拥有、仍共享给 B 的会话可读 | 保持隔离 | 管理操作审计 M 的管理员角色与业务 A 分离 | 恢复账户、用原登记重新登录后，中心和 Bridge 收敛后恢复 v3。S3 仍为 owner A、修订 2、名单 `[B]`。 |

额外矩阵命中：诊断链按可见项核算 `limit=1` 的两页，合法总数 2，置顶项与后续页符合。把已归档的无权项放在尾部、无权匹配放进宿主搜索截断窗口后，合法搜索无召回。不同账号、查询及撤销前游标均失败。另由原分派回归覆盖父仍可读而子会话失权/再授权、旧子响应不发布，以及 A 撤 B 后把源 S 分享给 C，C 正常读历史和文件。完整宿主目录、系统下载文件、所有旧缓存介质仍需实测。见[普通分派回归](../../../../packages/dsh-mobile-bridge/test/phase-d-dispatcher.test.mjs#L263)和[发布回归](../../../../packages/dsh-mobile-bridge/test/phase-d-publication.test.mjs)。

### 提交与竞态窗口

| 窗口 | 独立证据与未验边界 |
| --- | --- |
| 调用前意图与已派发标记 | 普通 create/fork 宿主 spy 从磁盘权威读取同原 ID 的 `host_dispatched` 后才生成候选。单独 `intent` 且未派发可确定失败。在真实宿主读写介质上逐点进程强退，仍待验证。 |
| 调用后未记录返回 / 无响应 | 测试注入宿主返回后 `beforeRename`，盘上仍为 `host_dispatched`，当前进程 authority 被停用。用同目录重建权威后返回 unknown，重试无第二次派发。错误首次回包缺原 ID。 |
| 返回 ID、签名证据与 ACL commit | 隔离回归覆盖原意图摘要失配、请求候选与实际返回 ID 区分、待核实候选重载。独立碰撞两组复验均为宿主一次且未抢 owner，但会导致旧对象失读。真实宿主 attach 失败的 ID 形态和物理提交/首发边界须再跑。 |
| ACL compare-and-set、重放与响应丢失 | 中心测试验证用途、宿主、owner 租约、目标摘要、原 ID、修订、有效期和 nonce。Bridge 双竞争 CAS、过期回执、同 ID 异参、权限丢失后查询拒绝已复跑。同一个操作只留一行结果和一次 nonce 消费。独立用第二次修改后的原 ID 重试模拟首个成功响应丢失，复现错误 conflict。 |
| 模式提交与 ACK | 隔离 Gateway–Bridge 控制测试证明本机耐久策略先于 ACK、重启用原 ID 收敛。已有合成状态覆盖 `failed`、`blocked`、`unknown`、较高限制快照及 login overlay 下迟到 ACK；真实双向模式和 ACK 请求未达并发四类撤权仍未覆盖。 |
| 审批、答题和下游 actor | 同一交互 A/B 宿主效果只一次，肯定证据前不报 committed。已有缺 `callId`、排队/慢 resolve 后撤权、同 ID 异参、响应丢失与重启不重派夹具。真实宿主的 durable 答题结算尚无证据。 |

## 5. 首轮发现与整改验收标准

P1 阻断关键业务、权限或持久一致性验收。P2 要求修复或明示产品边界后复核。每项反例沿用以下编号。

### D-01 · P1 · App 正常业务序列化与 Bridge v3 收帧校验不一致

复验以原样 store 完成 Gateway 签名绑定、租约和 Bridge v3 握手，再点查看会话或加载 host capabilities。首个 `req` 由 `JSON.stringify` 生成，Bridge 在分派前要求规范 JSON，关闭 4002。共享与独享平台 v3 使用同一代码路径，C-07 也受影响。通过标准为不改传输字节的真实 App/store 与 Bridge 在两种模式下完成首个列表及至少一个真实读写业务，仍保持握手及各帧契约的拒绝断言。当前 App JS 夹具直接 `JSON.parse` 模拟请求，Bridge 分派夹具则直接传结构体，二者均跳过这条边界。见[App 发帧](../../../../apps/mobile/src/protocol/platform-client.ts#L68)、[Bridge 收帧](../../../../packages/dsh-mobile-bridge/src/transport.ts#L429)、[规范解析](../../../../packages/mobile-protocol/src/platform-wire.ts#L6)、[App 回归夹具](../../../../apps/mobile/test/platform-business-store.test.mjs#L174)。

### D-02 · P1 · 创建碰撞隔离会撤去正常对象访问

在已有 ACL 的空 S 上建立 A 合法读，并给 B 一个能 fork 的源，让宿主返回 S。独立分派反例观察到 `hostCalls=1`、B 返回 unknown、A 对 S 由可见变 `session/not-found`，本机 owner 仍为 A。另让宿主返回源本身，B 的 fork 和原 ID 查询都变 `session/not-found`，A 的源历史同时不可读。隔离候选优先于合法 ACL。通过标准为仅隔离创建的新候选和原尝试，已有对象、源 ACL 和授权历史保持可用。原操作保留 unknown、候选不外泄，同 ID 重试及磁盘重启都不重派，也不能走首次分配。见[可见性](../../../../packages/dsh-mobile-bridge/src/platform-session-service.ts#L201)、[证据匹配](../../../../packages/dsh-mobile-bridge/src/platform-session-service.ts#L434)、[候选入账](../../../../packages/dsh-mobile-bridge/src/platform-session-service.ts#L517)。

### D-03 · P1 · 创建记录落盘失败或宿主附加错误缺可移交的原操作信息

宿主返回新 ID 后，在 `recordHost` 的 `beforeRename` 打断。本轮观察到首次回包 `internal/bridge-error` 且没有 `details.operationId`，当前 authority 不可查询，重载同目录后原 ID 查询 unknown，宿主总计一次。A 真实探针另见 attach 失败把候选放在 `details.sessionId`，现 `candidateOf` 仅读顶层，fork adapter 还丢弃该 details。影响为故障后只能宽泛冻结、客户端无法核对一次已派发操作。通过标准为对调用前意图、已派发、宿主返回、候选记录、ACL 正式提交、首次对外发布逐点注入进程中断及前后 rename，保留可信错误中的候选供本机对账，候选需要另外的宿主完成证据。对可交付的未知回包提供原 ID。原 ID 重启可查，可证实的提交可读，已派发不重复，无可信证明的对象保持隔离。见[宿主错误映射](../../../../packages/dsh-mobile-bridge/src/sessions.ts#L264)、[候选解析](../../../../packages/dsh-mobile-bridge/src/platform-session-service.ts#L138)、[创建记录窗口](../../../../packages/dsh-mobile-bridge/src/platform-session-service.ts#L395)、[A 宿主探针证据](phase-a-evidence.md#L347)。

### D-04 · P1 · 精确重试历史 ACL 回执被实时修订误拒

A 提交 `op1` r1→r2，再提交 `op2` r2→r3。精确重试 `op1` 在普通 v3 得 `revision/conflict`。本机已有 r2 结果，真实中心仅签发一次 `op1`。最新 ACL 仍为 r3。通过标准为仍有权的 A 用同原 ID、旧修订和精确参数取得其记录的 r2 结果，最新 `get` 仍为 r3，ACL、nonce、审计、退役记录各只生效一次。异参、过期且尚未消费的回执、旧 GET 在途和失权重试分别拒绝。见[原结果分支](../../../../packages/dsh-mobile-bridge/src/platform-session-service.ts#L267)、[响应围栏](../../../../packages/dsh-mobile-bridge/src/bridge.ts#L1699)、[末端回包校验](../../../../packages/dsh-mobile-bridge/src/transport.ts#L583)。

### D-05 · P1 · 旧模式队头和 ACK 可挡住后发限制

在共享活连接下令一次旧增权模式操作到达队头，丢弃 Bridge 发往中心的 ACK，请管理员并发停登录、手机、实例或 owner 资格。中心每次取未消费队头一项，Bridge 等该项 ACK 再完成 poll。已有 Gateway 测试明确断言旧项先 `applied` 才投递限制项。影响是既有连接的权限可能继续到下一次成功协调，中心拒发新租约无法退役已经接受的连接。通过标准为以真实 HTTP、磁盘、活连接注入 ACK 未发、ACK 响应丢、重启和迟到 ACK，证明限制独立可交付或先耐久阻断旧增权。旧授权响应与后续内容停止，更高的完整限制策略生效后不被旧 ACK 回写。见[Gateway 队头](../../../../packages/gateway/src/platform-control.ts#L881)、[Bridge 轮询](../../../../packages/dsh-mobile-bridge/src/platform-plane.ts#L539)、[队头并发断言](../../../../packages/gateway/test/platform-control.test.mjs#L179)。

### D-06 · P1 · 初始共享 ACK 未绑定冻结提案，已消费 unknown 缺终结入口

初次 shared 会写持久策略，但 `initialShared` 未列入持久 `frozenPolicyDigest` 分支。独立复验让 Gateway 通过真实 HTTP 接收并提交 ACK，再仅从返回 JSON 移除 `delivery`。相同 ACK 被 Bridge 接收并推进本机游标至 1。另将合成的 unknown 送到中心并让其消费原 ID，稍后恢复肯定真实证据。Bridge 生产 loop 只查中心现有 ACK，不复评已消费的 unknown。通过标准为初始共享全部入口持久绑定原冻结签名策略，错误或缺失响应提案不得推进游标。unknown 可按原 ID、原摘要及持久证据显式结算，无法证明时保留未知，更高完整限制修订使旧增权无法再次应用。见[初始共享分支](../../../../packages/dsh-mobile-bridge/src/platform-control.ts#L338)、[ACK 核对](../../../../packages/dsh-mobile-bridge/src/platform-control.ts#L439)、[摘要持久化](../../../../packages/dsh-mobile-bridge/src/platform-control.ts#L617)、[重新对账](../../../../packages/dsh-mobile-bridge/src/platform-control.ts#L662)。

### D-07 · P1 · 协调 adapter 的违约检查可晚于持久提交

给隔离 `withCreationFence` 的 adapter 注入同步回调后返回 thenable、二次调用、提交回调后抛错及晚到回调。当前实现允许首个回调进入 `inspect` 写策略和 ACL，归返时才判断 thenable，第二次调用失败也晚于第一次写。thenable 分支独立复验得到首次 `authority/unavailable` 且 ACK 数 0，盘上已是 shared 与 `applied`，重载后同 ID 重试发出 `applied` ACK。其余违约形态为代码审计和后续验收用例。通过标准为有效同步围栏持续覆盖清单和提交，过时或违约 adapter 在形成可发布提交前拒绝。逐个检查磁盘 ACL、policy、audit、控制结果和 ACK，均无未授权变化。见[围栏与回调](../../../../packages/dsh-mobile-bridge/src/platform-session-service.ts#L645)、[结果重试](../../../../packages/dsh-mobile-bridge/src/platform-control.ts#L308)。

### D-08 · P2 · 无 ID 的未知创建把已有 owner 对象投影到首次分配清单

建立健康已归属 S 和真的未归属 U，再让一次宿主创建无实际 ID 并抛错。独立报告探针得到 S 仍可正常读、却上报 `unknown`，`aclRevision=null`，测试库共 6 行。上限 100 时这类行可挤占真待处理项。通过标准为已终结的健康 owner 对象保持不进入最小清单，新增的可疑对象不能分配。用真实管理 HTTP 的两个管理员会话同时给 U 不同 owner，只有一个有效 ACK 和一次本机 owner CAS。报告、错误响应和网关/Bridge 日志中无标题、摘要、绝对路径与正文。普通用户拒绝，已归档他人和候选不能借入口转交。本轮两位管理员竞争得到 202、409，赢家的 `requestedBy` 与登录管理员一致，本机 ACL 只加一。报告行恰含 `aclRevision`、`createdAt`、`sessionId`、`status`、`workspaceId`，竞争错误体仅有 `error`，已归属后再次分配得 404。仍需完成实际日志抽样和两个 Web 管理员竞争叠加 ACK 丢失。见[报告构造与预留判断](../../../../packages/dsh-mobile-bridge/src/platform-session-service.ts#L609)、[Gateway 投影](../../../../packages/gateway/src/platform-control.ts#L347)、[管理入口](../../../../packages/gateway/src/platform-web.ts#L152)。

### D-09 · P2 · 全域搜索先截断后授权，遗漏合法匹配

让未授权命中占满宿主 search 窗口，合法结果排在后面。独立诊断得 `items=[]`、`hasMore=false`，相同 B 的普通分页总数为 2。当前共享 search 无可按合法集合继续扫的游标。通过标准为在排序、归档、置顶、分页首尾混合可见性时，独立算出的合法搜索项和 `hasMore` 均正确，仍无无权对象存在信息或全局计数。保留不同账号、查询与撤销前游标拒绝测试。见[搜索实现](../../../../packages/dsh-mobile-bridge/src/sessions.ts#L1000)、[实施限制](phase-d-evidence.md#L23)。

### D-10 · P1 · 平台通知漏掉断线事件，普通 pending 页面无实时消费

先订阅 B/S 与 B/S2，再断开 B 维持 Bridge 和 ACL，A 或 B 的其他客户端产生 S2 完成通知，B 携旧游标重连。实际 `reset=true`、`events=[]`，连接级 ring 被清且断线期间未存。普通 App 的 push 只消费 revoke 与 turn 通知，审批/问题/关闭只能手动刷新，问题卡片没有回答动作。通过标准为授权相同账号/登记重连静默补收仍合法的事件，过滤旧代和已撤销 S，其他收件人不受影响。实时新增/关闭在普通页面可见，新的合法问题可作答，撤销之后旧卡片不能产生效果。见[Bridge ring](../../../../packages/dsh-mobile-bridge/src/notifications.ts#L52)、[断开清理](../../../../packages/dsh-mobile-bridge/src/bridge.ts#L1906)、[App push](../../../../apps/mobile/src/store/platform-business.ts#L339)、[pending 面板](../../../../apps/mobile/src/ui/codex/PlatformBusinessPanel.tsx#L195)、[协议恢复约定](../../../shared/protocol.md#L1168)。

### D-11 · P1 · 原生冷启动平台通知动作未接入业务

平台通知生成 `actionIds: []`，原生可打开 App 外壳。实际 inbox drain 对带 scope/fence 动作 ACK 后返回，Headless 只保活，`runAction` 仅在 JS 回归被人工调用。当前 App 开发指南准确描述 shell-only，D 实施证据称冷启已核验 scope 后分派与实际路径不一致。通过标准为先验仍授权的 B 冷启系统点击并在重新取权后导航至 S，或按冻结产品契约明确收窄为仅外壳。若保留快捷答复要求，在系统已锁屏/杀进程场景核对原 ID 和当前 ACL 的 Bridge 请求。对已撤 B/S、换号及重启旧 PendingIntent 验证无导航、无内容、无业务副作用，其他收件人和 S2 继续，重新授权后旧动作不能复活。见[通知构造](../../../../apps/mobile/src/store/platform-business.ts#L350)、[inbox drain](../../../../apps/mobile/src/native/notification-runtime.ts#L372)、[App Headless 入口](../../../../apps/mobile/index.ts#L11)、[App 指南](../../../app/development.md#L71)。

### D-12 · P2 · 普通平台 App 面板的会话操作和文件消费范围不足

普通入口为 Settings 中的平台账户业务面板。源码有读写 ACL、捕获编辑时修订、失败提示及手动刷新、撤销后清空选中状态、fork 确认提示。面板只有通用 busy 禁用状态，尚未验证明确可访问的「提交中」反馈。现 store 提供历史、发送、停止、文本预览等有限操作，普通平台 UI 无 follow、完整文件下载或 PDF 操作入口，总体设计中的完整会话业务验收范围更大。通过标准为先修通原样 v3；在有授权设备以 A/B 操作两页修订冲突、中心离线、提交迟延、撤销时仍停旧页、换号晚响应，核对用户可识别的状态及实际服务端动作。以普通入口独立跑完承诺文件和会话业务，老独享模式和既有非平台路径分别回归。见[面板](../../../../apps/mobile/src/ui/codex/PlatformBusinessPanel.tsx#L31)、[owner 和 fork](../../../../apps/mobile/src/ui/codex/PlatformBusinessPanel.tsx#L154)、[App RPC 方法集合](../../../../apps/mobile/src/protocol/platform-client.ts#L12)、[store 预览](../../../../apps/mobile/src/store/platform-business.ts#L559)。

### D-13 · P1 · 跨 actor 发送合并，账本记录了未执行的业务

A 和 B 在共享 S 各以同一个格式合法的原 ID、相同文本发 `session/send`。独立分派得到两个 `accepted`，本机 A、B 各一条 `committed`，宿主 `promptCalls=1`。不同 payload 路径在下游产生 ID 冲突，账本可能保留 unknown。影响为真实 actor、宿主效果和审计结算无法对应。通过标准为按两层去重范围稳定标识原 actor，各 actor 首个合法操作独立到达宿主一次。相同 actor 同参复用、异参保留冲突。冷重启查询原 ID 不重派，证据不足继续 unknown。核对 audit、实际宿主证据以及对象 owner 可在审计时点恢复，当前 operation 行保存 actor、对象标识与证据，未单列实施证据宣称的 owner。见[发送分派](../../../../packages/dsh-mobile-bridge/src/bridge.ts#L1757)、[去重键](../../../../packages/dsh-mobile-bridge/src/sessions.ts#L1153)、[账本结构](../../../../packages/dsh-mobile-bridge/src/platform-session-state.ts#L16)、[证据实施说明](phase-d-evidence.md#L26)。

## 6. 独立复跑与入口抽样

下表命令从仓库根或同结构隔离执行副本运行。Node 测试在 Windows 沙箱中关闭进程隔离。App 逐测试文件启动，保留各文件的 mock 隔离。副本内仅调整运行器的模块解析，将依赖 junction 的解析改为实际 pnpm 内容路径。没有调整产品代码、重写原断言或使用用户工作区数据。需要在同类沙箱中重跑新增探针时使用以下命令。

| 验证 | 独立命令或执行方式 | 结果 |
| --- | --- | --- |
| 三层构建和 `lib` | `node node_modules/typescript/bin/tsc -p packages/{mobile-protocol,dsh-mobile-bridge,gateway}/tsconfig.build.json`，按该顺序逐个执行。编译前后比较每个文件 SHA-256 | Protocol 60/60、Bridge 100/100、Gateway 54/54 字节完全相同，均无新增产物。 |
| 三个类型检查 | `node node_modules/typescript/bin/tsc --noEmit -p <项目 tsconfig>`，Bridge 用 `tsconfig.build.json`，Gateway 和 App 用 `tsconfig.json` | 3 个退出 0。 |
| Protocol、Bridge、Gateway 全量 | `node --test --test-isolation=none <包>/test/*.test.mjs`，分别展开文件列表 | Protocol 133 通过。Bridge 566 通过、2 安装环境门跳过。Gateway 132 通过、2 symlink 用例跳过。均 0 失败。 |
| App 全量 | `node --test --test-isolation=none apps/mobile/test/<文件>.test.mjs`，逐文件执行 | 138 文件，1945 通过、0 失败、1 跳过。跳过的原始会话材质目录为空。本轮数量与实施证据的 1949 不一致。 |
| 原有 D 定向 | `node --test --test-isolation=none` 加 Bridge 的 `phase-d-gateway-integration`、`phase-d-dispatcher`、`phase-d-publication`、`platform-session-service`、`platform-control-block` 五个 `.test.mjs` | 27/27，通过；其中 C/D 相关其他控制、磁盘及 App 用例也随上述全量复跑。 |
| 新增联调及反例 | 隔离快照内三个 `independent-d-*.test.mjs`，见下方命令 | 生命周期、原样请求和初始 ACK 3/3，另复跑管理员首次分配竞争 1/1。分派和持久反例 6/6，双向控制与违约围栏 2/2。反例的通过表示成功复现缺陷。 |
| JVM 通知 | `pwsh -NoProfile -File apps/mobile/modules/dsh-mobile-native/scripts/test-platform-notification.ps1 -JdkRoot D:\dev\jdk-17 -AndroidJar D:\dev\android-sdk\platforms\android-37.0\android.jar` | 63/63，其中 12 个 D 定向检查。`android.jar` 为编译 stub。D 实施证据所列 `test-tailnet-tls.ps1` 是另一条 TLS 回归入口。 |
| Android JS 导出 | `pnpm --filter @dsh-mobile/mobile export:android`，随后用隔离模块解析单独执行预览构建前置 | 失败于预览构建。默认 junction 无法解析 `@esbuild/win32-x64`。模块解析恢复后 esbuild 开带管道的进程报 `spawn EPERM`。本轮未生成 Android JS 产物。 |
| Gradle / APK / 设备 | 本机有 JDK/SDK。本轮 Android 主模块 Gradle 和 APK 未重建，未安装设备 | 实施证据的 Debug APK 和 Kotlin 构建仅为历史记录，其 Gradle unit 还报告 `LocalTlsFixtures.kt` fixture source set 错误。本轮不纳入通过。 |
| 实际安装宿主 provider | `$env:DSH_PHASE_A_RUNTIME_ROOT = Join-Path $env:APPDATA 'npm/node_modules/@deepseek-ai/dsh'`，`node --test --test-isolation=none packages/dsh-mobile-bridge/test/platform-provider.test.mjs` | 1 通过、1 失败。实际载入的 DSH 为 `0.2.2-rc.1`。临时根的真实 JSONL create/flush/close 后，第 65 行应拒绝而未拒绝，见第 7 节。 |
| 实际原域只读目录 | `$env:DSH_CATALOG_RUNTIME = Join-Path $env:APPDATA 'npm/node_modules/@deepseek-ai/dsh'`，`node --permission '--allow-fs-read=*' --test --test-isolation=none --test-name-pattern='installed read-only physical catalog' packages/dsh-mobile-bridge/test/platform-domain-catalog.test.mjs` | 1 通过。物理目录 1453/1453，legacy 283、v3 363、v4 855，缺/多 0，扫描间 `disk-changed`。内容仍为 `unverified`。 |
| 固定 owner 隔离回归 | `node --test --test-isolation=none tools/bridge-probe/phase-c-fixed-owner-integration.test.mjs packages/dsh-mobile-bridge/test/platform-writer-registry.test.mjs` | 4 通过。仅支持 C 的独享受控初始认领与合作写者夹具。 |
| 文档及空白 | `pnpm docs:check`，`git diff --check`，新增未跟踪报告另检 | 文档 CLI 内部 `spawnSync git EPERM`，原校验器以外部 Git 清单直接运行，结果见第 8 节。 |

```powershell
# 从隔离快照 .tmp/phase-d-review-20261119 运行
$env:TMP = $env:TEMP = Join-Path (Get-Location) 'run-temp'
node prepare-independent.mjs
node --import ./native-resolve.mjs --test --test-isolation=none packages/dsh-mobile-bridge/test/independent-d-lifecycle.test.mjs
node prepare-independent-regressions.mjs
node --import ./native-resolve.mjs --test --test-isolation=none packages/dsh-mobile-bridge/test/independent-d-regressions.test.mjs
node --import ./native-resolve.mjs --test --test-isolation=none --test-name-pattern='coordinated fixture round trip|fence that returns' packages/dsh-mobile-bridge/test/independent-d-mode.test.mjs
```

新增探针的最小可移植步骤在对应发现下。联调探针从既有 Gateway integration 复制启动、签名和 enroll 夹具，再把 store 的 socket 接到生产 `MobileTransport`。分派探针从既有 dispatcher 夹具接入宿主返回注入和磁盘重载。模式探针复用签名策略夹具。隔离副本内保留脚本与数据构造，不随报告提交。

入口抽样沿 [Bridge 方法白名单](../../../../packages/dsh-mobile-bridge/src/bridge.ts#L419) 查到 `workspace` 集合、组织操作、会话设置/目标、command/skill、job 输出、历史/子会话、附件、预览/资源、旧 v2 的 HTTP 配对入口和 transport 最终发布。共享配置时，v2 升级与 HTTP pairing 走拒绝分支。投影和关联对象依赖对应会话的准入，未复用管理角色。`session/rename` 有末端响应检查，但实际 host call 无单独的跨 await 代次参数，当前同步前置分派检查与宿主调用之间未观察到额外 await。对停授权并重授夹在真实宿主异步持久窗口的效果仍需复核。见[Bridge rename](../../../../packages/dsh-mobile-bridge/src/bridge.ts#L1371)、[宿主 adapter](../../../../packages/dsh-mobile-bridge/src/sessions.ts#L1051)、[v2/v3 入口](../../../../packages/dsh-mobile-bridge/src/transport.ts#L819)。

文件在 RPC 入口已有对象拒绝。已取得资格并等待宿主的 read 在 `readByteRange` 返回后首先做取消和 ACL 复核，再到 base64 与 transport handoff。预览缓存命中前还有实际源坐标和版本重查，缓存键包括连接、device、binding 和源坐标，撤销清相应 session/connection 命中。独立试验的范围为宿主已被调用但尚未发布时停止后续内容，事先已在设备合法保存的字节按现契约处理。见[字节边界](../../../../packages/dsh-mobile-bridge/src/files.ts#L285)、[预览缓存命中](../../../../packages/dsh-mobile-bridge/src/file-preview.ts#L65)、[精准退役](../../../../packages/dsh-mobile-bridge/src/bridge.ts#L1662)。

## 7. A、C 依赖与真实能力复跑门槛

### A-05 及宿主证据分层

隔离两向转换使用 `coordinated-test`、`fixture-1` 水位，由同步内存库存回调模拟写者门。四个测试 ID 代表历史、隐藏、归档、无 cwd，身份均为标签，未经过真实 DSH 格式或 WorkspaceRegistry。`exclusive → shared` 在重载后四个 owner 均为 A，`shared → exclusive` 在清除其他成员的目标策略下成功，重载后仍为 A。独立试验及已有断言还能证明他人归属、不同根、标为未协调的围栏、提交前写失败的阻断。真实桌面、CLI、后台、旧句柄、未 flush 写入及生产水位未参与。

已安装 DSH `0.2.2-rc.1` 的 provider 局部复验独立于该夹具。能核对 pinned JSONL 服务 identity 及临时持久域，但通过观察稳定新增会话的分支使 `platform-provider.test.mjs` 第 65 行的 `/outside registered work/` 预期失效。同一基线引入了固定 owner 可继续纳入正常桌面新增会话的行为。整改须分别验证未认领域、固定 owner 的允许写和完整共享协作域的未登记写者，保留所需的合法桌面路径。只读盘点在原域统计 1453/1453 后检测到 `disk-changed`，水位和内容仍不具生产权威。历史 C 曾有 3/6 格式读取失败。本次没有打开原历史正文或修改原域。见[provider 回归](../../../../packages/dsh-mobile-bridge/test/platform-provider.test.mjs#L65)、[目录观察](../../../../packages/dsh-mobile-bridge/src/platform-plane.ts#L216)、[原域证据](phase-c-evidence.md#L81)。

| A05 | 本轮证据 | 尚未关闭的真实验收 |
| --- | --- | --- |
| 01 域与参与者 | 安装态可核对固定 provider、canonical root、实例 key 和部分代次。 | 正式同根各 home/profile/embed、CLI/GUI/后台/跨进程的映射和全部参与者从同一 authority 准入。加入别名 root、不同 backend 及 overlay 负例。 |
| 02 全量目录 | 原域物理 1453/1453，检测到扫描窗口变化。夹具有历史/隐藏/归档/无 cwd 标签。 | 在围栏水位逐项核对原事件正文、冷历史、归档、隐藏、无 cwd、workspace、live/pending，显式标记错误格式、重复、损坏、不可读及超预算。 |
| 03 生产组合 | 真实安装 provider 可加载；Bridge 固定 owner 路径默认关闭。 | 标准桌面/Web/CLI/后台和 launcher overlay 的最终 provider/service identity，升级、复挂、坏配置及 HMR，无提前 ready 或 stock fallback。 |
| 04 全创建入口 | Bridge create/fork 意图和回复守住一条入口。 | 正式 controller/agents/Store 的 create、prepare、enter、恢复、seed 等同域准入，旧 prepared、返回异 ID、碰撞及部分 setup 逐个验证。 |
| 05 全写者 | 合作 registry 复跑，当前生产无需把所有写者纳入的完整 handler。历史同根独立写者可绕过。 | 正式桌面、CLI、后台、旧 handle、import、archive、append、flush、close 共同登记。对阻塞 flush 的写者实测 drain，扫描至提交期间旧代不得发布。 |
| 06 原操作证据 | Bridge 签名夹具记录原 ID、候选、摘要和单次派发。D-02、D-03 反例成立。 | 实际宿主持久完成证据可关联返回 ID、owner 和原操作，对无响应/错误携 ID/异 ID/安全空对象复用及重启实证。 |
| 07 权威与 ACK | 一份本机文件提交策略、ACL、结果及审计，正常丢 ACK 复跑通过。初始共享 ACK 反例成立。 | 原持久域 ACL、policy、audit、watermark 和 mode 在共同围栏耐久提交，随后发布并确认精确 ACK，覆盖落盘和恢复。 |
| 08 并发撤销 | 有 Gateway 合成版本与 Bridge login overlay 分支。D-05 暴露队头阻塞。 | 真 HTTP、真连接和 Host fence 下，ACK 丢失不延后限制，blocked/failed/unknown/迟到与更高限制快照分别结算。 |
| 09 依赖和代次 | 实装 provider 局部验证有失败，合作 stop/drain 和 Bridge 关闭顺序有夹具。 | 实际同根耐久阻断后 drain/flush/close，注入 block 写失败、旧引用、服务卸载、晚回调和重挂。 |
| 10 恢复与解封 | 固定 owner 的本地 marker、旁路 anchor、SQLite CAS 和检查点有隔离证据。 | 原域全量事件/ACL/操作对账与独立恢复水位，确认有效权限并 CAS 更新代次才解封。用整套旧副本、矛盾 stock 写和未决事件复验。 |
| 11 物理耐久 | 文件 fsync、rename、witness 与多处进程退出点已复跑。Windows 目录 fsync 能力有限。 | 目标介质验证断电、ENOSPC、block/mark 写失败、宿主返回前后、flush 前后、commit 前后及 ACK 失败，随后重启不得重派或增权。 |
| 12 正式组合交接 | 有安装态局部、历史配置观察、隔离 Gateway 及真实物理目录盘点。 | 同一正式组合验证桌面/Web/CLI/后台、workspace projection、原历史、安装升级及恢复，留下实际加载 hash、参与者与确认的提交水位。 |

A05-01～12 均未达到真实关闭标准。固定 owner 只用于经显式合意的首次独享整域认领，验证的是同一域中唯一业务主体。其接口继续受 provider 运行身份、独立恢复水位、A-04 和 C20 约束。该接口不能作为共享转换、换主或旧版本迁移准入。见[A-05 关闭标准](phase-a-route-review.md#L85)、[Bridge 域门控](../../../../packages/dsh-mobile-bridge/src/platform-plane.ts#L233)、[C 固定 owner 交接](phase-c-contracts.md#L23)。

### C 原编号复核状态

| C 原编号 | 本轮层级与对 D 的影响 |
| --- | --- |
| C-01 | 隔离测试复验持续 Principal、binding、租约期限和拒绝旧帧。D-01 发现应用请求格式与新增线围栏不一致，不能从握手成功推导业务接入。 |
| C-02 | 先 commit、ACK 响应丢失后按原 ID 对账有隔离证据。D 的首次共享冻结提案、限制队头和 unknown 恢复仍有缺口。 |
| C-03 | Bridge gate 与部分 drain、延迟跟进、命令前后端 fence 已在隔离环境复跑。真实同根写者的 stop/drain/flush/close 仍受 A05-05、09。 |
| C-04 | Node 中签名、可信时间、防回退等定向与全量通过。实际生产信任链、签名时钟偏差和目标介质耐久仍需独立复核。D 的历史快速二次时间交换偶发 `auth/time-untrusted` 属实施记录。 |
| C-05 | 固定 owner 没有默认启用，独立复跑普通 v2 拒绝边界及隔离绑定。实际 provider 有 1 个失败，普通共享仍无协调生产路径。 |
| C-06 | App 当前时间和晚响应代次在 JS 回归通过。JS 和 JVM 无法证明冷启与系统 close/retire 实际行为。 |
| C-07 | JS 接线能进 pinned v3 握手，原样业务被 D-01 阻断。账户服务对成功 binding 仍直接调用全局 `crypto.subtle` 的 `sha256`，绕过 bootstrap 给 Hermes 注入的 digest。需以没有 `crypto.subtle` 的实际 App 连接真实成功 binding 并完成列表/读写。见[账户 binding](../../../../apps/mobile/src/agent/platform-account.ts#L1171)、[bootstrap 注入](../../../../apps/mobile/src/bootstrap.ts#L222)、[哈希实现](../../../../packages/mobile-protocol/src/util.ts#L120)。 |
| C-08 | App 退出和换号 JS 代次、先退役安全存储路径复验。系统 secure storage 持久化和换号过程仍需获准设备。 |
| C-09 | native scope/fence、marker、inbox policy 在裸 JVM 通过。D-11 还发现实际冷启动业务分派缺口，真实 PendingIntent/Headless 与崩溃可见性保持待验。 |
| C-10 | 成员缺失与手机授权缺失已有结构化错误和隔离回归，设备 UI 实际反馈受 C-07/D-01 影响。 |

上表是独立测试对工程路径的证据补记，C 原独立记录及实施记录仍分别保留。本轮没有关闭 C 的真实能力门。见[C 原问题](phase-c-review.md#L32)和[实施整改清单](phase-c-evidence.md#L44)。

### A-04、C20 与 Android 实机步骤

1. 在另行获准的隔离实例上固定 Gateway、Bridge、DSH、App 和 provider 加载产物。使用独立数据目录、设备登记、密钥及测试会话域。先记录同一物理会话根、所有参与写者、可信原历史校验结果和提交水位。不要以空目录替代已有历史。
2. A-04 按既有步骤在获准 Mac 的 Serve HTTPS 和 Android 上验证 Tailnet DNS/hostname/SNI、系统 CA、内嵌 Go 网络、同域与异域重定向拒绝、断网/切网、过期和无旧 TLS fallback。分别验证 Gateway 信任引导与 App 到 Bridge 的实际 pin。现有 Node/JVM 回归、Android 模拟器 smoke 和历史 APK 构建证据各保留其层级。见[C 的 A-04 步骤](phase-c-evidence.md#L63)。
3. C20 用同一环境完成真实 App 首次独享。管理员显式确认固定 owner，Bridge 持久提交后故意丢原 ACK 并重启复查。真机从普通设置连接，用实际宿主完成历史读、写入、flush、离线有效期、续期、只撤销当前登录、离线退出和切换账号，检查旧响应退役与新版本重新授权。保存中心/Bridge/设备对同一原 ID、actor、版本和代次的记录。见[C20 原门槛](phase-c-evidence.md#L111)。
4. 获准验证真实共享和两向转换后，以含旧格式、隐藏、归档、无 cwd、外 owner、待 flush 的原域执行。先测独享转共享期间 CLI/桌面/后台的访问和创建，证明新成员开放前改完所有应归属历史。逐项设置外 owner、剩余名单、其他成员/设备授权、未知和 pending，核对逆向阻断保留原 mode。清除经确认可移除的障碍，验证两向成功与历史完整性。同时注入旧句柄、撤销、主进程崩溃、ACK 请求/响应丢失和限制快照。
5. 以获准 Android 设备跑四身份原剧本。A 共享 S 给 B，B 保留 S、S2 不同通知、文件预览/下载、未执行动作。A 撤 B/S，立即检查通知栏、缓存、在途字节、旧动作、重连补收。分别在前台、后台、锁屏、杀进程、重启和换号下投递旧 PendingIntent。记录 Android 通知、Native inbox marker、Headless 请求次数、Bridge 原操作与宿主副作用，验证 B/S 不再发布，B/S2 和其他合法收件人继续；确认仍授权时普通点击和答复达到冻结需求。

## 8. 收口与后续复核

`pnpm docs:check` 在本机沙箱调用 Git 子进程时报 `spawnSync git EPERM`。改用 `git ls-files --cached --others --exclude-standard -z -- *.md` 提供清单，直接调用仓库校验器并检查归档清单目标。覆盖 122 份 Markdown、1848 个本地链接，0 个错误。当前 Git 差异通过 `git -c core.safecrlf=false diff --check`。未跟踪报告另检查尾随空白。以执行快照逐文件比较原有 1195 个纳入文件的 SHA-256，差异为 0。Git 状态相对起始基线只增加本报告。

后续由原实施会话按编号整改，复验应在同一报告追加日期、基线、原反例、实际命令及结论，保留首次反例和判定。阶段 E 是否启动及何时启用真实能力交由用户决定。

## 9. 实施整改记录（2026-11-19）

整改从 `25e79d444cff13751b3e7f8c1035dc1166f6452d` 及首次 D 实施工作区继续，保留上文首次独立验收结论。使用 loopback Gateway、临时 SQLite 和 Bridge 权威目录、测试签名、合成会话根。App 到 Bridge 的 v3 夹具透传原始文本，经过生产 store、握手、`MobileTransport` 和业务分派，宿主会话操作由可观测夹具提供。

| 原反例 | 实施核验 |
| --- | --- |
| D-01 / C-07 | App RPC 按规范序列化。共享收件人完成原样列表、历史、只读 ACL 和发送，固定 owner 独享完成原样列表、历史和发送。两条均断言非规范帧关闭 4002。账号绑定摘要使用注入实现。见[共享联测](../../../../packages/dsh-mobile-bridge/test/phase-d-gateway-integration.test.mjs)及[固定 owner 联测](../../../../tools/bridge-probe/phase-c-fixed-owner-integration.test.mjs)。 |
| D-02 / D-07 / D-08 | 创建返回在册空对象或源时保留原 ACL。新候选仍挂在原 unknown，重启重试不会再次调用宿主，首次分配不覆盖其保留状态。协调 adapter 改为同步获取租约后由 Bridge 执行提交，旧回调式接口、thenable、抛错和重入均不能借回调写入。无 ID unknown 不会把健康 owner 放入行政清单。见[会话权威测试](../../../../packages/dsh-mobile-bridge/test/platform-session-service.test.mjs)。 |
| D-03 | 分派夹具在宿主返回后打断 `recordHost` 的 rename，回包 `operation/unknown` 且详情仅含原 `operationId`。会话权威故障用例覆盖重启按原 ID 恢复和不再次调用宿主。见[分派测试](../../../../packages/dsh-mobile-bridge/test/phase-d-dispatcher.test.mjs)和[权威测试](../../../../packages/dsh-mobile-bridge/test/platform-session-service.test.mjs)。 |
| D-04 | A 先提交 r2、再提交 r3，原样重试返回 r2 且持久快照保持一致，GET 返回 r3，异参冲突，B 失权，已在途 GET 仍受实时修订围栏。见[分派测试](../../../../packages/dsh-mobile-bridge/test/phase-d-dispatcher.test.mjs)。 |
| D-05 | 增权 ACK 未送达时提交注销。Bridge 在再次尝试旧 ACK 前持久化限制围栏，存量业务与新握手均被拒绝。覆盖旧 ACK 迟到、响应丢失、重启仍受围栏限制及最后推进注销。Gateway 测试覆盖主体、实例、成员与手机授权撤销。见[控制联测](../../../../packages/dsh-mobile-bridge/test/platform-control.test.mjs)。 |
| D-06 | 共享初始模式只按原冻结提案摘要确认。篡改对账快照时保持原游标；原 ID 的已消费 `unknown` 仅在找到当前有效的完整隔离证据后续做。覆盖替换 ACK 丢失重启及更高停用快照阻止迟到模式重应用。见[控制联测](../../../../packages/dsh-mobile-bridge/test/platform-control.test.mjs)。 |
| D-08（管理分配） | 两个真实 Web 管理账号同时为同一对象指定不同 owner，结果为 202 和 409；丢弃胜出操作的 ACK 响应后按原 ID 对账，只新增一次 ACL 修订和一条含真正管理员身份的本机审计。报告、失败响应和该条审计按允许键精确比较。尚待有授权环境下抽样部署日志。见[共享联测](../../../../packages/dsh-mobile-bridge/test/phase-d-gateway-integration.test.mjs)。 |
| D-09 | 支持作用域查询的宿主先接收授权会话 ID 过滤条件，再裁剪搜索页。续页绑定主体、查询、归档过滤及授权投影，发布前重查。夹具把未授权匹配放在全局窗口前端，核对授权命中、顺序、续页、串用及撤销。无此查询能力的宿主对共享连接不公布搜索能力。见[发布测试](../../../../packages/dsh-mobile-bridge/test/phase-d-publication.test.mjs)。 |
| D-10（Bridge） | 相同收件人的回放窗口保留到断线之后，重新订阅时按当前授权代次投影。覆盖 B/S 撤销与重新共享、B 的其他会话仍可回放，以及其他收件人的游标拒绝。明确取消订阅关闭回放窗口。见[发布测试](../../../../packages/dsh-mobile-bridge/test/phase-d-publication.test.mjs)。 |
| D-10（App） | 普通业务面板消费审批、问题和关闭事件。回归覆盖推送与 pending 刷新交错、答案使用原业务 ID、撤销后旧卡片拒绝，以及同一登录且同一 scope 的静默重放。见[业务 store 回归](../../../../apps/mobile/test/platform-business-store.test.mjs)。 |
| D-11 | 正常点击经原生一次性 inbox 和 JS drain，重新获取当前同一 scope 的连接。共享会话必须仍可见且 ACL 修订与记录一致才导航。覆盖换号、过期、同进程旧代和撤销后重新共享。快捷审批和答复仍在 App 内发起，Android 系统真实冷启动待验证。见[通知运行时回归](../../../../apps/mobile/test/notifications.runtime.test.mjs)和[App 开发指南](../../../app/development.md)。 |
| D-12 | 普通会话面板启用 follow、完整交付物下载、PDF 预览和可访问的提交中反馈。文件版本固定，多窗口读取或目录选择期间失权即清除面板内容；落盘前确认仍是同一份当前文件。Android 保存、预览与前后台交互待授权设备复验。见[会话面板](../../../../apps/mobile/src/ui/codex/PlatformBusinessPanel.tsx)和[业务 store 回归](../../../../apps/mobile/test/platform-business-store.test.mjs)。 |
| D-13 | A/B 共用一个 `bop_` ID 发相同文本，两个 actor 各一次宿主调用、实际 `requestId` 不同且与各自持久记录对应。同 actor 同参复用，异参冲突。见[分派测试](../../../../packages/dsh-mobile-bridge/test/phase-d-dispatcher.test.mjs)。 |
| 安装态 provider | 已安装 DSH `0.2.2-rc.1` 在临时根正常 create/flush/close 并推进物理观察修订，未开启实例不会加载业务权威或授予访问。实际 provider 与合作写者测试合计 5/5；固定 owner 与共享采用各自的隔离验证。见[provider 测试](../../../../packages/dsh-mobile-bridge/test/platform-provider.test.mjs)和[合作写者测试](../../../../packages/dsh-mobile-bridge/test/platform-writer-registry.test.mjs)。

从仓库根复跑。以下是实施者的结果，独立验收按上述原反例另行确认。

| 命令或环境 | 结果 |
| --- | --- |
| `pnpm build:bridge`、`pnpm build:gateway` | 通过，二者先构建 Protocol。Bridge、Gateway 与 Protocol 的跟踪 `lib` 已重建。 |
| `pnpm typecheck:bridge`、`pnpm typecheck:gateway`、`pnpm typecheck:app` | 均通过。 |
| `pnpm test:app` | 1955/1955，通过。定向业务 store 为 11/11，另复跑通知 runtime、store、派生 binding、握手及文件回归。 |
| `pnpm --filter @dsh-mobile/mobile export:android` | 通过，907 模块，Hermes Android bundle 约 12 MB。 |
| `pwsh -NoProfile -File apps/mobile/modules/dsh-mobile-native/scripts/test-platform-notification.ps1 -JdkRoot D:\dev\jdk-17 -AndroidJar D:\dev\android-sdk\platforms\android-37.0\android.jar` | 63/63，通过。使用本机缓存 Kotlin 2.2.21 编译器和 Android stub、AndroidX 依赖及既有 debug classpath，对四个相关原生主源码直接编译成功。 |
| Gradle / APK / 实机 | 本轮 Gradle wrapper 无法创建缓存锁，直接启动本机缓存 Gradle 报 `Failed to load native library 'native-platform.dll' for Windows 11 amd64`。本轮 APK 未产出，既有 APK 沿用历史标记。设备、Android 系统冷启动和生产持久域未执行。 |
| `pnpm test:protocol`、`pnpm test:bridge`、`pnpm test:gateway` | 分别通过 133、584、132 项，0 失败。Bridge 跳过 2 个默认未设安装目录的测试，Gateway 跳过 2 个 Windows symlink 用例。 |
| `node --test tools/bridge-probe/phase-c-fixed-owner-integration.test.mjs packages/dsh-mobile-bridge/test/{phase-d-gateway-integration,platform-provider,platform-writer-registry}.test.mjs` | 显式展开四个路径并设置 `DSH_PHASE_A_RUNTIME_ROOT` 为安装目录，7/7 通过。其中共享 App 还在实例停用后拒绝请求，清除已选会话和列表。 |
| `node --test packages/dsh-mobile-bridge/test/{phase-d-publication,phase-d-dispatcher,platform-session-service,notifications}.test.mjs` | 显式展开四个路径，49/49 通过。D-05/D-06 另定向跑 Bridge/Gateway 控制共 17/17。 |
| `pnpm docs:check`、`git -c core.safecrlf=false diff --check` | 122 份 Markdown、1872 个本地链接、0 错误。Git 差异及 17 个新增交付文件的尾随空白检查均通过。 |

## 10. 整改独立复核（2026-11-19，第二轮）

本节对 §9 的整改记录做独立复核。首次验收结论、反例和整改标准保留在 §1–§8；§9 是实施者记录，本节只采信独立运行到的结果。复核期间未修改产品源码，仓库只增加本节。

### 10.1 复核基线与环境

- `git rev-parse HEAD` 仍为 `25e79d444cff13751b3e7f8c1035dc1166f6452d`，分支 `master...origin/master [ahead 5]`。`git status --porcelain=v1 -uall` 共 173 行：124 个已跟踪路径有未暂存修改、49 个未跟踪文件（15 个首轮 D 交付文件、32 个旧 A 探针产物、`tools/bridge-probe/platform-app-rpc-fixture.mjs` 与本报告），无已暂存修改。复核结束时状态不变。
- 相对首轮快照，实施改动为 34 个已跟踪文件加 1 个新增探针：Protocol 的 `session/search` 请求与结果扩展；Gateway 的限制优先轮询与按原 ID 对账；Bridge 的会话权威、模式围栏、通知作用域回放、分派与搜索；App 的规范序列化、通知运行时、业务 store、面板和账户摘要注入；对应测试与三处文档。生成 `lib` 由源码重建，不手改。
- 独立执行副本 `.tmp/phase-d-review-20261119-round2/`，从 Git 清单复制 1229 个文件（排除上述 32 个旧 A 探针），`pnpm install --offline --frozen-lockfile --ignore-scripts` 安装 513 个包。`TMP`/`TEMP` 指向副本内目录。Node 24.14.1、pnpm 11.7.0、Temurin JDK 17、Android API 37.0 stub、Kotlin 2.2.21。
- 已安装 DSH 为 `C:\Users\nomit\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh` 的 `0.2.2-rc.1`。仅用于 provider 定向测试。Gateway 用 loopback 动态端口、临时 SQLite 与测试签名身份，Bridge 用独立 authority 目录。没有接触生产域、真实凭据或设备。
- 运行器适配与首轮相同：Node 测试使用 `--test-isolation=none`；pnpm junction 使 Node 的非 native realpath 解析失败，用副本内 `native-resolve.mjs` 预加载改走真实内容路径；App 测试逐文件执行以保留 mock 隔离。PowerShell 捕获原生子进程输出会触发沙箱命名管道拒绝，日志由 `cmd /d /c ... > 文件` 写盘后读取。

### 10.2 独立复跑结果

| 验证 | 独立命令 | 本轮结果 |
| --- | --- | --- |
| 三端构建与 `lib` | `node node_modules/typescript/bin/tsc -p packages/{mobile-protocol,dsh-mobile-bridge,gateway}/tsconfig.build.json` | 三次退出 0。生成 `lib` 与仓库跟踪产物逐文件 SHA-256 比较：Protocol 60、Bridge 100、Gateway 54，共 214 个文件，差异 0、单边 0。 |
| 类型检查 | `node node_modules/typescript/bin/tsc -p <配置> --noEmit`（Bridge 用 `tsconfig.build.json`，Gateway/App 用 `tsconfig.json`，另含根配置） | 4/4 退出 0。 |
| Protocol | `node --test --test-isolation=none <文件列表>` | 133 测试、133 通过、0 失败。 |
| Bridge 官方测试 | 同上，57 个 `packages/dsh-mobile-bridge/test/*.test.mjs`（排除 3 个独立探针），设置 `DSH_PHASE_A_RUNTIME_ROOT` | 586 测试、585 通过、0 失败、1 跳过（安装态只读物理目录需真实域）。不设该环境变量时为 584 通过、2 跳过（provider 用例跳过）。 |
| Gateway | 同上，57 个测试文件 | 134 测试、132 通过、0 失败、2 跳过（Windows symlink EPERM）。 |
| App | 逐文件 `node --import ./native-resolve.mjs --test --test-isolation=none <文件>`，按 TAP 日志汇总 | 138 文件，1952 测试、1951 通过、0 失败、0 跳过。3 个文件需预加载才能解析 junction 依赖（`@expo/config-plugins`、`@peculiar/x509`），首次汇总时各只留下 1 条加载失败；单独重跑分别 4/10/4 全通过，上列总数已按真实用例数校正。与 §9 的 1955 不同，以本节独立汇总为准。 |
| JVM 通知 | `pwsh -NoProfile -File apps/mobile/modules/dsh-mobile-native/scripts/test-platform-notification.ps1 -JdkRoot D:\dev\jdk-17` | 63/63，其中 12 个 D 定向检查。仍是编译 stub 加裸 JVM，系统 PendingIntent 与设备未执行。 |
| 安装态 provider | 设置 `DSH_PHASE_A_RUNTIME_ROOT` 后 `node --test --test-isolation=none packages/dsh-mobile-bridge/test/platform-provider.test.mjs` | 2/2 通过。首轮第 65 行失败未复现；限制仍为临时根 create/flush/close，不等于原域证据。 |
| Android JS 导出 | `pnpm --filter @dsh-mobile/mobile export:android`（副本内，含 esbuild 二进制定位） | 失败于预览构建 `spawn EPERM`，未产出 bundle。§9 声称的 907 模块导出未能独立复现，不计为通过。 |
| Gradle、APK、实机 | 未执行 | 无获准设备；§9 的 `native-platform.dll` 与缓存锁故障不复核。历史 APK 仅供历史参考。 |

### 10.3 独立反例与四身份生命周期

三个探针都在副本内，由首轮探针按复核轮契约改写断言，产品源码未改。它们不计入官方测试数；连同探针的全量 Bridge 运行为 606 测试、605 通过、1 跳过。

| 探针 | 用例 | 结果与关键观察 |
| --- | --- | --- |
| `independent-d-regressions.test.mjs` | 6 | 6/6。碰撞既有他人物件时 A 仍可读、修订仍为 1、fork 为 `operation/unknown` 且详情仅原 `operationId`，重试宿主调用仍为 1 次；宿主返回源 ID 时 fork 未知、源会话可读；历史 ACL 原样重试返回修订 2，实时 GET 为 3，异参 `operation/conflict`，名单长度 2；两个 actor 同 `bop_` ID 各一次宿主调用、两个不同 `requestId`、两条 committed，同 actor 重试复用；打断 `recordHost` 前 rename 后回 `operation/unknown`，冷启动 `sessionId` 为 null，重试不再调用宿主；无 ID unknown 的管理清单仅剩 `unassigned` 行，健康 owner 行不出现。 |
| `independent-d-lifecycle.test.mjs` | 4 | 4/4。真实 loopback Gateway（签名注册/控制、临时 SQLite）加真实 Bridge：两个 Web 管理员竞争首次分配为 202/409、`applied` 一次、ACL 修订 `[1,2]`、重分配 404、报告键恰为契约字段；初始共享 ACK 缺冻结提案 delivery 被拒且游标不前进；原样 App store 经真实传输完成 4 条规范请求，另行发送的 JSON.stringify 非规范帧仍以 4002 `protocol/bad-frame` 关闭；四身份链路输出见下。 |
| `independent-d-mode.test.mjs` | 10 | 10/10。独享到共享（4 个历史/隐藏/归档/无 cwd 标签）重载后 4 个 owner 均为 A，再转回独享也保持；冻结控制下分配 CAS 冲突返回 `revision/conflict` 且策略不前进；初始共享要求同根、完整库存与全写者围栏；thenable 围栏现在得到 `blocked`/`authority/unavailable`、无持久 applied，重试复放同一结果而不重派。 |

四身份链路（A 建 S、B 收件、撤销 B/S 后冷启动）独立输出：宿主调用为 `[session.create A S, session.fork B S2, session.create A S3]`；撤销前读取发布 2 字节、撤销后响应 0 字节；宿主只读偏移为 0 的 7 次与 2 的 1 次；宿主副作用 1 次；follow 关闭 7 次；截断输入下共享搜索为 `{items:[],hasMore:false}`；历史 ACL 原样重试 2、实时 GET 3；冷回放 `reset=false`、3 条事件均为 S2。断线期间 B 的收件人回放状态保留（同一 boot、序号 4、ring 3、连接 0），冷重连复用并投递 S2，证明按收件人跨断线保留、撤销只退役对应会话。

### 10.4 D-01～D-13 复核判定

| 编号 | 首轮 | 复核结论 | 独立依据 |
| --- | --- | --- | --- |
| D-01 | P1 不通过 | 关闭（隔离） | 原样 App store 经真实 Bridge 的规范请求成功、非规范帧 4002；账号摘要走注入实现。真实 Hermes 与设备仍未验，见 C-07。 |
| D-02 | P1 不通过 | 关闭 | 回归探针 6 项中的碰撞与源 ID 用例；碰撞后原 ACL 保留且未知候选不泄漏。 |
| D-03 | P1 不通过 | 关闭 | 打断 rename 用例：回包只带原 `operationId`，重启按原 ID 查询为 unknown、不重派；官方分派/权威回归也通过。 |
| D-04 | P1 不通过 | 关闭 | 历史 ACL 精确重试返回修订 2，实时 GET 为 3，异参冲突，名单不变。 |
| D-05 | P1 不通过 | 关闭（隔离） | Gateway 限制优先轮询与 Bridge `observeRestriction` 接线；生命周期探针在停用 owner 后需要等到 `pendingRestrictionRevision` 清除；官方控制与撤销回归通过。真实 HTTP 迟到/丢响应仍属 A-05-08。 |
| D-06 | P1 不通过 | 关闭（隔离） | 初始共享 ACK 缺冻结 delivery 被拒、游标不前进；已消费 unknown 的终结路径由官方控制回归覆盖。 |
| D-07 | P1 不通过 | 关闭 | thenable 租约得到 `blocked` 且无持久 applied，重试复放不重派；同步租约契约下生命周期与模式探针均通过。 |
| D-08 | P2 部分通过 | 关闭 | 两个真实 Web 管理员竞争 202/409、`applied` 一次、ACL `[1,2]`、重分配 404；无 ID unknown 不再进入清单，报告键精确匹配。 |
| D-09 | P2 不通过 | 关闭（隔离） | 截断输入的未授权头部不产生返回项且 `hasMore=false`；越权宿主结果映射 `internal/upstream-error`；续页绑定由官方发布回归覆盖，未独立反例。 |
| D-10 | P1 不通过 | 条件关闭 | Bridge 侧跨断线保留与按当前授权代次投影由生命周期探针独立验证；App 面板实时消费与静默重放依赖官方 App 回归，独立反例未覆盖 UI。实机通知栏待验。 |
| D-11 | P1 不通过 | 条件关闭 | JVM 63/63 含 D 定向，覆盖一次性 inbox、fence、代次与 scope 退役；App 导航前复核由官方运行时回归覆盖。Android 系统冷启动未执行。 |
| D-12 | P2 不通过 | 条件关闭 | 官方 App 回归覆盖 follow、完整下载/分块、PDF 与失权清屏，全量独立通过；面板与文件保存的设备路径未执行。 |
| D-13 | P1 不通过 | 关闭 | 两个 actor 同 `bop_` ID 得两次宿主调用、两个不同 `requestId`、两条 committed；同 actor 重试复用。 |

本轮没有发现新的 P1/P2 权限、归属或持久化缺陷。两个观察记入风险而不单列为发现：停用后限制 ACK 尚未收敛时 App 侧会先看到 `auth/binding-revoked`，属围栏按拒绝处理的预期行为，探针需等限制清除；未通过围栏的操作会持久化为 `blocked` 并复放同一结果，这是防重派契约而非可恢复重试。

### 10.5 A、C 门槛与真实环境复核

| C 原编号 | 本轮变化与对 D 的影响 |
| --- | --- |
| C-01 | 隔离持续 Principal/租约回归通过。D-01 关闭后普通业务已能进真实 Bridge，但真实设备绑定链仍未验。 |
| C-02 | 冻结提案与限制优先对账在 D-05/D-06 已独立复验；原持久域提交与断电仍属 A-05-07。 |
| C-03 | 隔离 gate/drain 回归通过；真实同根写者 stop/drain/flush/close 仍受 A-05-05、09。 |
| C-04 | 签名、可信时间与防回退定向通过；生产信任链、时钟偏差和目标介质耐久未执行，D-05 真实迟到 ACK 仍待验。 |
| C-05 | 安装态 provider 临时根测试由首轮 1 失败转为 2/2 通过；生产共享与固定 owner 正式组合仍无证据。 |
| C-06 | App 时间与晚响应 JS 回归通过；冷启动和系统 close 仍需实机。 |
| C-07 | D-01 的规范序列化与注入摘要关闭；真实 Hermes、无 `crypto.subtle` 设备与系统存储仍未验证。 |
| C-08 | 换号 JS 回归通过；系统安全存储与设备换号未执行，D-11 实机路径依赖此门。 |
| C-09 | 裸 JVM 覆盖扩展且 63/63 通过；真实 PendingIntent、Headless、崩溃可见性仍未验证，D-10/D-11 只条件关闭。 |
| C-10 | 结构化缺失错误回归通过；设备 UI 反馈未执行。 |

A-05-01～12 的真实关闭标准不变，仍全部未达：[A-05 关闭标准](phase-a-route-review.md#L85)。本轮仅把安装态 provider 的临时根证据从 1 失败提升为 2/2 通过，影响 01/03 的局部证据，不改变真实同根全写者、原历史内容、原创建证据与恢复水位的结论。A-04（Mac Serve、Tailnet TLS 与真机 pin）、C20（真实首次独享）和 Android 系统级退役仍无执行环境，复跑步骤沿用 §7 与 [A-04/C20 步骤](#a-04c20-与-android-实机步骤)。

### 10.6 复核结论

| 决策 | 复核结论 | 范围 |
| --- | --- | --- |
| D 工程交付 | **有条件通过（隔离）** | 工作项 21–29 的代码、生成 `lib`、三端类型检查与全量测试有独立通过证据；13 项首轮问题均在隔离层关闭或条件关闭。Android APK/JS 导出、真机和真实部署未产出，不计入通过。 |
| 真实共享及双向转换准入 | **继续阻断** | 生产共享默认关闭，A-05 的真实同根全写者、原历史完整性、原创建证据和恢复水位未齐；本轮模式与共享证据全部来自 `coordinated-test`、`fixture-1` 内存写者见证。真实双向转换须按 §7 步骤在获准原域执行。 |
| 阶段 E 可消费接口 | **隔离开发条件通过** | 可复用会话 ACL、原操作 ID 对账、按收件人退役、受限搜索与通知订阅契约，按 [D 契约](phase-d-contracts.md) 联调；真实共享接入、双向转换、自动重派、把 unknown 视为成功及资产内容展示仍无准入。E35 依赖的 C20 与 D23–28 真实能力未验收。 |

整改复核到此完成。首次验收的反例、原编号与判定保留；后续如继续整改，按原编号在同一报告追加，并保持本节命令与环境可复跑。下一阶段是否启动由用户决定。

### 10.7 复核复跑命令

```powershell
# 仓库根复制为隔离副本后执行，替换为实际快照路径
cd .tmp/phase-d-review-20261119-round2
$env:TMP = $env:TEMP = Join-Path (Get-Location) 'run-temp'
$env:DSH_PHASE_A_RUNTIME_ROOT = Join-Path $env:APPDATA 'npm/node_modules/@deepseek-ai/dsh'

# 构建、类型检查与 lib 比对
node node_modules/typescript/bin/tsc -p packages/mobile-protocol/tsconfig.build.json
node node_modules/typescript/bin/tsc -p packages/dsh-mobile-bridge/tsconfig.build.json
node node_modules/typescript/bin/tsc -p packages/gateway/tsconfig.build.json
node node_modules/typescript/bin/tsc -p packages/dsh-mobile-bridge/tsconfig.build.json --noEmit
node node_modules/typescript/bin/tsc -p packages/gateway/tsconfig.json --noEmit
node node_modules/typescript/bin/tsc -p apps/mobile/tsconfig.json --noEmit
node compare-lib.mjs

# 全量测试：显式文件列表，Windows 沙箱需关闭进程隔离
$bridge = (Get-ChildItem packages/dsh-mobile-bridge/test -Filter *.test.mjs |
  Where-Object { $_.Name -notlike 'independent-*' }).FullName
node --import ./native-resolve.mjs --test --test-isolation=none $bridge

# 独立探针（仅在副本内存在）
node --import ./native-resolve.mjs --test --test-isolation=none packages/dsh-mobile-bridge/test/independent-d-regressions.test.mjs
node --import ./native-resolve.mjs --test --test-isolation=none packages/dsh-mobile-bridge/test/independent-d-mode.test.mjs
node --import ./native-resolve.mjs --test --test-isolation=none packages/dsh-mobile-bridge/test/independent-d-lifecycle.test.mjs

# JVM 与安装态 provider
pwsh -NoProfile -File apps/mobile/modules/dsh-mobile-native/scripts/test-platform-notification.ps1 -JdkRoot D:\dev\jdk-17
node --import ./native-resolve.mjs --test --test-isolation=none packages/dsh-mobile-bridge/test/platform-provider.test.mjs
```
 |
