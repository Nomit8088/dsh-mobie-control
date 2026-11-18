# 阶段 C 实施证据

状态为隔离交付，生产独享仍关闭，C20 待验。记录日期 2026-11-18，工作区基线 `master` / `a07ef19`，Windows，Node 24.14.1，pnpm 11.7.0。中心控制面已按 B 复核第 8 节关闭 B-01/B-02。共享签名与 HTTP 继续使用 A/B 契约。详见[主设计](../unified-platform-user-permissions.md)、[B 复核](phase-b-review.md#8-整改独立复核2026-11-18)和[消费端契约](phase-c-contracts.md)。

## 14–20 交付与验收状态

| 项 | 隔离源码和验证 | 真实能力及缺口 |
| --- | --- | --- |
| 14 bridge 信任和握手 | 单 origin HTTPS 首钥引导、签名钥链、时间、文件 authority、控制 HTTP 与精确 `/mobile/v3`。双端隔离握手使用真实 Ed25519 和租约/策略校验。见[运行装配](../../../../packages/dsh-mobile-bridge/src/platform-plane.ts)、[App 握手测试](../../../../apps/mobile/test/platform-handshake.test.mjs)。 | 尚无可验证的平台 binding 注册与宿主 provider。生产路由保持关闭。没有旧 owner/binding 导入。 |
| 15 独享和控制 | 当前 owner/epoch/binding/login、作用域与发布围栏。Gateway HTTP 集成使用隔离资格对象，检查提交后 ACK、原 ID 重投、逐登录撤销。另有生产缺能力拒绝测试。见[独享准入](../../../../packages/dsh-mobile-bridge/src/platform-admission.ts)、[控制集成](../../../../packages/dsh-mobile-bridge/test/platform-control.test.mjs)。 | 全域业务写入及原历史校验受 A-05 阻断。生产 Gateway 无测试资格注入，初始独享不提交，双向转换和共享能力均未启用。 |
| 16 App 平台网络和账号 | Android 独立 Tailnet 平台传输使用系统 CA、主机名和单 origin，禁止重定向。原生安全存储与登录/刷新/注销客户端。实际 B 隔离 HTTP 覆盖引导、签名时间、登记、查询、刷新和注销。见[原生传输](../../../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/PlatformApiTransport.kt)、[实际 B 集成](../../../../apps/mobile/test/platform-gateway.test.mjs)。 | A-04 待验。设备安全存储故障及冷启动未做实机注入。 |
| 17 登记与直连 | App 注册、查询本人登记与实例、校验已签租约，独立 pinned v3 dialer 验证宿主钥与完整 accepted scope。主业务消费者 `PlatformBusinessStore` 已接入设置页与 bootstrap：syncTime→可信时间→独立 binding 校验→租约→真实 v3 握手→持久 scope→复查后才发布 active，登出/切换即断开。见[账号消费者](../../../../apps/mobile/src/agent/platform-account.ts)、[直连适配器](../../../../apps/mobile/src/transport/platform-business.ts)、[主业务 store](../../../../apps/mobile/src/store/platform-business.ts)。 | 生产已批准登记到独立可信 binding、地址、SPKI 和宿主实例钥的取得流程仍缺生产供给（A-04/A-05）。缺成员与缺手机授权已可通过中心结构化 `reason` 区分（C-10）。 |
| 18 单账号生命周期 | 对单安装钥保存单账号。安全存储成功后发布，退役旧请求并按 account/host/registration/binding 隔离，保留安装钥，中心未确认注销单列。见[作用域工具](../../../../apps/mobile/src/store/platform-scope.ts)、[账号回归](../../../../apps/mobile/test/platform-account.test.mjs)。 | 完整业务缓存、草稿、阅读位置、连接的生产 scope 生命周期依赖 C17 绑定及业务入口接线。设备卸钥/写删失败需实机注入。 |
| 19 通知与 Headless | 平台 inbox、原生持久退役、动作围栏、Headless 启动检查和 JS 退役消费者。见[原生 inbox](../../../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/PlatformNotificationInbox.kt)、[后台服务](../../../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/CetusBackgroundService.kt)、[通知回归](../../../../apps/mobile/test/platform-notifications.test.mjs)。 | 真机 PendingIntent、锁屏、进程被杀、退出中崩溃及重启恢复待验。 |
| 20 独享闭环 | 已验证真实 Gateway 的 HTTP/SQLite→隔离 bridge 控制→租约/撤销，以及实际 App 客户端和 bridge 的隔离握手。独立保存 Node、JVM、Gradle 与宿主探针结果。 | **完整独享闭环仍待验**。依赖 A-04/A-05、生产装配与同一设备上的离线、续期、撤销、换号和新版本启用。 |

## 入口和内容出口围栏

生产配置平台后封闭旧业务入口。生产 v3 在可信 provider 缺席时关闭。下表记录隔离接线与真实宿主仍须实现的责任。入口库存见[准入模块](../../../../packages/dsh-mobile-bridge/src/platform-admission.ts)，消息发送与连接代次检查见[传输](../../../../packages/dsh-mobile-bridge/src/transport.ts)与[Bridge 分发](../../../../packages/dsh-mobile-bridge/src/bridge.ts)。

| 入口与出口 | 检查与发布边界 | 全域缺口 |
| --- | --- | --- |
| 握手、ready、同绑定替换、首帧 | 租约、命名平台、独享 owner、绑定、双方持钥、nonce、策略和逐登录撤销。验证失败时保留已合法连接。 | 真实 binding 和 host/provider 启动代次。 |
| 列表、搜索、分页、历史、follow、实时事件 | 当前连接和 Principal、策略、binding 及登录撤销。业务帧发布前再次检查。 | 完整 catalog 与真实慢 I/O、后台投影联合验收。 |
| prompt、cancel、创建/fork、排队写、审批/提问 | 分发入口检查，异步写路径需在实际副作用点复核。已经派发且结果未知时按原操作处理。 | 宿主 intent/结果证据、控制器返回后的 writer 和 flush 仍需同一准入。 |
| 文件、附件、预览、下载 | 按连接范围限制内容读取与发布，旧代次的结果丢弃。 | 真正 v3 业务面逐路径接管，以及原文件入口和实时撤销的并发验证。 |
| 通知、重放、动作 | Bridge 发布门和 App/native scope 检查。原生先持久退役，再取消展示和清除记录。 | 真机排队事件、冷启动、旧系统 intent 和原生带业务 scope 的实际来源。 |
| 宿主其他工具、桌面、CLI、恢复、后台 | 平台入口默认关闭，既有宿主写者事实由隔离探针验证。 | 所有会话入口、持久写者、旧句柄和后台 flush 接入同一正式 provider。 |

业务能力不可用期间只验证隔离消费者。后续启用必须覆盖从准入到宿主持久写完的区间，按 stop admission → drain → flush/close 串联。并发 dispose 的最后状态无法证明这个顺序。

## 本机提交与故障恢复

bridge authority 在一次快照写入中保存策略、撤销、原结果、游标和审计。以文件 fsync、同目录原子替换及父目录 fsync 描述耐久边界。Windows 隔离运行没有目录项断电保证，实际目标文件系统的目录持久化及断电恢复仍待验证。写盘失败或结果不确定时不发布新权限与成功 ACK。快照替换后才推进带代次和摘要的见证文件。若替换后中断且见证未推进，磁盘可能已是新内容，重启时因不匹配封闭授权。两个文件一起回滚到匹配旧版本无法由本方案发现。详见[本机 authority](../../../../packages/dsh-mobile-bridge/src/platform-authority.ts)和[故障测试](../../../../packages/dsh-mobile-bridge/test/platform-authority.test.mjs)。

| 故障与竞争 | 已有隔离断言或剩余责任 |
| --- | --- |
| future schema、签名失败、时钟回拨或 boot 变化 | 在写前拒绝未来 schema。业务依赖有效信任链和可信时间。重启须重建签名时间锚。全量备份还原、跨进程和真实断电仍需独立证据。 |
| ACK 丢失、未知模式与后续撤销 | 根据原 ID 查询或重投同一结果和摘要。限制操作可独立推进。更新完整快照不能被迟到模式结果覆盖。`blocked` / `failed` 不自动重做。中心 B-01 矩阵保留在 B 测试。 |
| 离线与期限 | 以租约、登录绝对期限、策略、可信时间、签名钥窗口和届时已获知的撤销等约束共同截止。15min access 到期不单独判废仍有效租约。中心离线期间无法即时送达撤销，新租约不能延长旧策略。完整设备断网窗口待测。 |
| 刷新丢响应、并发刷新或存储失败 | 单飞，同 `requestId`、新 challenge、30s 进程内恢复窗口。过窗或重启须重新认证。未落安全存储的状态不发布为成功。离线本地退役与中心撤销分别报告。 |
| 换号、通知晚到、退出中中断 | 使用完整 scope 和运行期代次拒绝过期结果与旧动作，原生退役标记为清理前置。旧业务状态全面切换仍依赖生产绑定及业务接线。 |

## 独立复核整改（C-01～C-10）

本轮按独立复核报告逐项整改源码，并为每项补可执行防回归测试。下表“状态”只表示**隔离代码交付**：A-04/A-05 依赖的真实能力仍未取得，生产独享入口继续 fail-closed，C20 仍待验。

| 编号 | 整改内容与关键位置 | 防回归证据 | 状态与残留 |
| --- | --- | --- | --- |
| C-01 | 已接受 v3 连接不再只按 `principal` 判定：每个业务请求与每次发布都取 `connection.platformAuthorization` 走 `PlatformAdmissionGate.recheckConnection`（重验 binding/吊销、证书截止、租约与登录绝对期限、当前策略）；握手线协议双向严格 canonical（入站 `parsePlatformCanonicalWire`、出站 `platformCanonicalJson`）；hello 时重新解析当前 binding 并比对设备钥，证书零宽限。见[bridge 请求围栏](../../../../packages/dsh-mobile-bridge/src/bridge.ts)、[传输](../../../../packages/dsh-mobile-bridge/src/transport.ts)、[握手](../../../../packages/dsh-mobile-bridge/src/platform-handshake.ts)。 | `platform-v3-websocket.test.mjs`（真实 App 客户端 + 真实 Bridge 状态机；失败握手不替换既有合法连接、出站帧 canonical）、`platform-handshake.test.mjs`、`platform-admission.test.mjs`、transport 回归。 | 代码交付。真实 provider 与真实宿主启动代次未接入（A-05）。 |
| C-02 | `applied` ACK 前先完成宿主权威整提交：中心在模式投递中携带已签名 `host-policy` 提案快照；Bridge 校验 purpose/audience/policyRevision/hostId/mode/owner 后经 `commitDurable` 一次性 fsync 持久化完整 mode/owner/策略（与撤销、原结果、游标、审计同快照），成功后才发 ACK；游标只在中心接受 ACK 后推进。ACK 丢失按原 `operationId` 对账，重启后从本机原结果恢复而不重做。见[bridge 控制](../../../../packages/dsh-mobile-bridge/src/platform-control.ts)、[中心控制](../../../../packages/gateway/src/platform-control.ts)、[中心 API](../../../../packages/gateway/src/platform-api.ts)。 | `packages/dsh-mobile-bridge/test/platform-control.test.mjs`（真实 Gateway HTTP/SQLite：ACK 响应丢失后本机磁盘与内存已有 exclusive 策略与 owner、`controlCursor` 仍为 0，重启后对账推进）；`platform-control-block.test.mjs`（有 provider 但无签名提案 ⇒ `blocked revision/conflict`，策略不前进）；`packages/gateway/test/platform-control.test.mjs` 14 项、`platform-http.test.mjs` 5 项。 | 代码交付。**语义变化需复评**：同一 `hostId:policyRevision` 的签名快照不可同内容不同字节重签，因此取消 B-01 原先“ACK 时重建合并快照”的做法，ACK 精确确认已冻结的提案；与在途模式操作交叉的限制性控制以各自更高修订投递。残留窗口：被交叉的限制晚一个轮询周期进入本机策略；窗口内中心凭 `login.revoked_at`/成员/手机授权实时表继续拒绝新租约，本机也不会签发旧模式之外的新业务。详见[消费端契约](phase-c-contracts.md)。 |
| C-03 | 准入、发布与关停顺序统一：业务入口先准入并保留“授权检查→提交或发布”围栏；`stop` 生命周期为 stop admission → drain（等待在途轮次）→ flush/close；轮询在 reconcile 前与每个投递前检查停止标志，不再启动新的持久提交；`bridge.stop()` 先停准入，再释放生产者与队列，最后 drain 平台平面并关闭监听。见[准入](../../../../packages/dsh-mobile-bridge/src/platform-admission.ts)、[平台平面](../../../../packages/dsh-mobile-bridge/src/platform-plane.ts)、[bridge](../../../../packages/dsh-mobile-bridge/src/bridge.ts)。 | `platform-admission.test.mjs`（入口清单/发布围栏/生命周期顺序）、`platform-plane.test.mjs`、`platform-plane-refresh.test.mjs`、bridge 全量回归。 | 代码交付。真实宿主全写者与桌面/CLI/恢复/后台 flush 仍由 A-05 关闭。 |
| C-04 | 信任与时间先落盘后使用：验签成功后、消费 payload 前调用 `recordVerifiedLifetime`（每钥签名寿命高水位持久化，轮换不得提前退役该钥）；密钥集轮换只接受 `version === current + 1`，回退/跳版/同版变更停止授权；可信时间 `recordTrustedTime` 先持久化再公开；authority 写入失败或见证不一致即 `unavailable` 围栏，准入与握手读取该围栏。见[信任](../../../../packages/dsh-mobile-bridge/src/platform-trust.ts)、[本机 authority](../../../../packages/dsh-mobile-bridge/src/platform-authority.ts)、[控制](../../../../packages/dsh-mobile-bridge/src/platform-control.ts)。 | `platform-trust.test.mjs`、`platform-authority.test.mjs`、`platform-plane-refresh.test.mjs`、`platform-control.test.mjs`、`platform-handshake.test.mjs`（时间/轮换/撤销边界）。 | 代码交付。真实断电与备份回退（两文件同时回滚）不可由本方案发现，仍需独立耐久性证据。 |
| C-05 | 生产不注入测试能力：`/mobile/v3`、配置的 `/mobile/v2` 与旧 HTTP 配对/认领在生产一律关闭；无已验证 provider 时独享模式提交保持 `blocked`，不会把测试夹具当生产能力；已接受连接只广告平台必要能力。见[平台平面](../../../../packages/dsh-mobile-bridge/src/platform-plane.ts)、[bridge 配置](../../../../packages/dsh-mobile-bridge/src/config.ts)。 | `platform-v3-websocket.test.mjs` 生产拒绝用例、`packages/gateway/test/platform-http.test.mjs` 无能力宿主初始模式 `blocked` 回归、bridge 生产装配测试。 | 代码交付。A-05 生产 provider/catalog/全写者协调仍未交付，见后文。 |
| C-06 | App 可信时间成功持久化后才发布：`syncTime` 先写信任与时间高水位，失败回滚内存并返回 `storage`；`sampleTrustedTime` 只从已验证锚点推进；原生平台请求绑定显式 `PlatformGeneration`（boot/连接/任务代次），请求前后校验，过期响应不得写入当前账号或连接。见[账号消费者](../../../../apps/mobile/src/agent/platform-account.ts)、[原生模块](../../../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/DshMobileNativeModule.kt)、[原生传输](../../../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/PlatformApiTransport.kt)。 | `platform-account.test.mjs`（重复采样、过期会话、存储失败）、`platform-transport.test.mjs`、Kotlin JVM 策略 12 项、设备层注入摘要回归。 | 代码交付。真机安全存储写删失败注入仍待 A-04 环境。 |
| C-07 | App 主业务接入真实平台消费者：`PlatformAccountClient` + `PlatformBusinessStore` 在 `bootstrap.ts` 装配，设置页卡片驱动登记、登录、租约与直连；`connect()` 顺序为 syncTime → 可信时间 → 独立 binding 解析与校验 → activate → 真实 pinned `/mobile/v3` 握手 → 持久 `acceptScope` → 再复查 scope/代次/时间后才发布 `active`；任何一步失败不发布业务状态，登出/切换 `onInvalidated` 直接断开。见[主业务 store](../../../../apps/mobile/src/store/platform-business.ts)、[直连适配器](../../../../apps/mobile/src/transport/platform-business.ts)、[装配](../../../../apps/mobile/src/bootstrap.ts)、[设置卡片](../../../../apps/mobile/src/ui/codex/PlatformAccountCard.tsx)。 | 新增 `apps/mobile/test/platform-business-store.test.mjs`：真实 Bridge `PlatformHandshakeSession` + 真实 Ed25519，4 项覆盖接受后发布、不可信时钟不激活不开 socket、binding 缺失/不匹配/中心吊销拒绝且不持久 scope、logout 竞争不发布 active。另 `platform-handshake.test.mjs` 14 项含策略到期/时钟/中止。 | 代码交付。生产“已批准登记 → 可信 binding 描述（地址/SPKI/宿主钥）”的正式 provider 仍未供给（A-04/A-05）；缺失时 store 返回 `binding-unavailable` 并保持无业务。 |
| C-08 | 单账号退役与安全存储事务边界：登出/切换先持久写入退役意图，成功后立即围栏内存凭据（`session`/刷新/scope 置空），再执行删除与标记清理；删除失败是可恢复错误（返回 `storage`，下次启动按标记继续完成），不复活活凭据也不冒充中心已撤销；登录记录与 scoped 状态按退役清单清理。见[账号消费者](../../../../apps/mobile/src/agent/platform-account.ts)、[作用域](../../../../apps/mobile/src/store/platform-scope.ts)。 | `platform-account.test.mjs` 33 项，含“中断退役不会在下次启动复活活凭据”“安全存储删除失败可恢复且内存已围栏”“离线退出与服务端撤销分别报告”。 | 代码交付。设备安全存储物理故障与卸载重装仍待真机。 |
| C-09 | 原生通知 scope 与动作闭环：展示/接收/排空的 scope 与代次严格取自生产者 payload，原生绝不以“当前环境”填充；先持久退役 scope 再取消展示与清记录，inbox 记录带 boot/scope/fence 且失败即丢弃；旧 PendingIntent 只能打开外壳，不得唤起当前账号业务；Headless 启动用 profile 标记、活动 scope 与退役键判定，JS 未启动/进程被杀/重启后旧任务不 proceed。见[原生通知](../../../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/CetusNotifications.kt)、[inbox](../../../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/PlatformNotificationInbox.kt)、[后台服务](../../../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/CetusBackgroundService.kt)、[通知运行时](../../../../apps/mobile/src/native/platform-notification-runtime.ts)、[入口](../../../../apps/mobile/index.ts)。 | Kotlin JVM 通知/inbox/Headless 断言 49 项；`platform-notifications.test.mjs` 21 项（含未配置 legacy、未打标/坏 scope、future/unreadable fail-closed、stale-boot）；通知组合 JS 36 项。 | 代码交付。真机锁屏/冷启动/进程被杀与系统 PendingIntent 重放仍待 A-04 设备环境。 |
| C-10 | 缺成员与缺手机授权可区分：中心对 `/api/v1/business-leases` 的成员/手机授权拒绝返回结构化 `reason`（`missing-member` / `missing-phone-grant`），其余路径与错误不扩张；App 仅在该端点解析白名单 `reason` 并在设置卡片显示对应文案。见[中心公共错误](../../../../packages/gateway/src/platform-common.ts)、[中心控制](../../../../packages/gateway/src/platform-control.ts)、[中心服务](../../../../packages/gateway/src/platform-server.ts)、[账号消费者](../../../../apps/mobile/src/agent/platform-account.ts)、[设置卡片](../../../../apps/mobile/src/ui/codex/PlatformAccountCard.tsx)。 | `packages/gateway/test/platform-http.test.mjs` 断言未知宿主与非成员同为 `missing-member`（防枚举）、缺手机授权为 `missing-phone-grant`；`apps/mobile/test/platform-account.test.mjs` 新增结构化拒绝区分用例。 | 代码交付。未知宿主仍按缺成员返回，属有意的枚举防护。 |

附带修正：为让真实消费者可在 Node（strip-only TypeScript）下回归，`apps/mobile/src/store/platform-business.ts` 与 `apps/mobile/src/protocol/platform-client.ts` 去掉了 TS 参数属性写法；设备层还修复了 Hermes 缺 `crypto.subtle` 导致的设备钥指纹失败（见[本机 Android 设备层验证](#本机-android-设备层验证不替代-a-04)）。

## A-04 实机网络条件

在获准的隔离 Mac Serve 和 Android 安装环境，用同一账户链记录 DNS、SNI、有效系统 CA 和 hostname。分别注入错误 CA/hostname、跨 origin 302、切网及 Tailnet 停启，检查失败路径无凭据和迟到状态。再执行锁屏、解锁、杀进程、冷启动和重启，检查旧 PendingIntent 与 Headless 不读取当前帐号。记录 origin、App 构建版本和设备来源，敏感材料脱敏。Node loopback 的 HTTP hop 仅用于复现 B 真实 API，A-04 尚未实际运行。

## A-05 宿主反例与剩余接口

在 DSH `0.2.2-rc.1` 的实际安装模块复跑共享根与库存探针。`dsh-api-session-controller/lib/index.js` SHA-256 为 `4cf6c66e65cce865d270fa89405b96d048ffa62e493e4ffbd1a826be2207a4cd`。同一个 canonical JSONL 根持有实验协调门时，合作写者 busy，普通独立 Context 的 controller create/fork 仍可写入和 flush，operation journal 没有对应 binding。同轮库存并集只能报告 `complete:false, atomic:false, modeEligible:false`。首轮 17 项通过，另 1 项的独立进程分支因当轮 DSH 沙箱 `spawn EPERM` 未完成。

该限制属于工具运行环境，不是宿主能力结论。阶段 A 的联合复跑（外部进程管道可用时执行，见[阶段 A 证据第 15 节](phase-a-evidence.md#15-a-05-插件整体可行性最终判定)与[已安装组合结果](../../../../tools/bridge-probe/phase-a-host-coordination-results.txt)）在同一已安装组合上记录：`phase-a-shared-root.test.mjs` 4/4、`phase-a-inventory-union.test.mjs` 14/14、`phase-a-dependency-recovery.test.mjs` 4/4，独立入口 `node tools/bridge-probe/phase-a-host-coordination.test.mjs --runtime-root <已安装 DSH 根>` 12/12，合计 34/34；阶段 C 本轮只复跑同进程分支（17 项通过，1 项跨进程分支被当轮沙箱 `spawn EPERM` 阻塞），跨进程结论沿用该记录，不把本轮未执行写成新结论。该记录中跨进程用例真实通过：子进程持有协调门时 `gateAttempt {acquired:false, reason:"busy"}`，另一进程的普通 controller 仍在同一 canonical 根 create/fork 出 `session-` 文件，journal 无绑定，结论为 `normal unparticipating Host APIs bypass this cooperative gate, without arbitrary file writes`；home 层共享门用例的 `coverage.limitations` 同时报告 `allHostWriters:false` 与 launcher overlay 可覆盖 home 层。已安装源码锚点（沿用阶段 A 核对结果）：`dsh-app-boot/lib/index.js` SHA-256 `346f832224737cd9ab1b5e37d111ae232fdd78b5ab892fa3179c112baf6f0a22`、`dsh/lib/profile-boot-e2mS45fC.js` SHA-256 `25c966fcb5ab8e58e31c2610ccec3360b0cb2069bbef844640d5afdf27aebe5c`、`dsh-session-persistence-jsonl/lib/index.js` SHA-256 `69efef5f84dddf947032bc1425067878fa610416c8885acde2ded9b01230c9b7`。

这些结果只把"宿主能力事实与反例"从工具受限变成可复现，并未关闭 A-05：A-05 缺的是**当前生产组合的同包正式 provider 和可验证域级契约**（对应 C-03/C-05 的代码整改），不是运行环境。本轮新增的 provider overlay 实验进一步排除了"配置层不可接管"的可能：受支持的 home 补丁层能替换库存持久 provider 并完整枚举原历史目录，但独立写者仍可绕开门（见下节）。现有公共 list 与只约束参与者的门都缺少可信全历史水位和同域写入覆盖。阶段 A 的公开 provider 路线仍成立。现有反例验证了默认组合和合作门的范围，尚未证明需要修改 DSH 内核。接续使用原持久根、实际 base/web/CLI/后台组合和原历史，证明全部参与者、有效 provider identity、原操作与真实提交水位。A05-01～12 继续开放，分项估算及提前交付范围见[主设计](../unified-platform-user-permissions.md)和[A-05 关闭条件](phase-a-route-review.md#5-a-05-逐项关闭清单)。

Gateway 生产能力门保持关闭。[无能力的 HTTP 回归](../../../../packages/gateway/test/platform-http.test.mjs)使用正式服务构造和真实宿主持钥证明，确认已批准宿主的初始独享操作在无能力时持久记录为 `blocked`，以原 ID 重投仍返回原结果，重启后模式、owner 和已应用修订均未推进，宿主轮询没有投递。后续能力必须绑定实际 `hostId`、canonical 持久域、已加载产物版本和启动代次，独立拒绝未知参与者、替换 provider、卸载和重启后的陈旧证据。恢复须完成原操作和全域水位对账。

### provider overlay 可达性实验（2026-11-18，本机已安装宿主）

为回答"A-05 缺的是环境还是代码"，在不修改已安装产物、不更换空 root、不用空 profile 冒充原历史的前提下，用宿主自身支持的配置层做了一次最小实验：受支持的 home 补丁层（`dsh-app-boot` 的 bundle patches → profile `cordis.patch.yml` → home `cordis.patch.yml` → launcher overlays 顺序）能否关掉库存持久行并插入同包 provider 行，以及插入的 provider 能否完整枚举原历史。探针为[`tools/bridge-probe/phase-a-provider-overlay.mjs`](../../../../tools/bridge-probe/phase-a-provider-overlay.mjs)，测试为[`phase-a-provider-overlay.test.mjs`](../../../../tools/bridge-probe/phase-a-provider-overlay.test.mjs)。

- 组合事实：库存行 `id: session-persistence-jsonl` / `name: @deepseek-ai/dsh-session-persistence-jsonl`（`config.root: dshHomePath('sessions')`）可被同 `id` 补丁 `disabled: true` 关闭；`insert` 补丁可追加一行同包 `apply` 的 provider。cordis 的 `provide` 在服务已注册时抛错、`set` 要求同 fiber，所以必须先关库存行再插入，不能靠"后加载覆盖"。插入行是异步挂载，`boot()` 返回不代表已激活，探针改为轮询等待（`tools/bridge-probe/phase-a-provider-overlay.mjs` 的 20s 等待），这是实验过程中实际踩到的竞态。
- 隔离测试 3/3 通过（`DSH_PHASE_A_RUNTIME_ROOT=<已安装 DSH 根>` 后 `node --test tools/bridge-probe/phase-a-provider-overlay.test.mjs`）：catalog 扫描同时识别 `session.jsonl.zstd` 与 `session.v3.jsonl.zstd`；home 补丁后库存行在组合中存在但未启用、overlay 行启用且 `ctx.get('sessionPersistence') === overlay.facade`；facade 观察到经其准入的 1 次创建，而用第二个独立后端直接写同一根产生的会话**不出现在 façade 计数里**（`observed.creates` 仍为 1）。
- 真实历史根（`~/.dsh/sessions`，1435 个会话目录）只读枚举：`providerCount 1435 == onDiskCount 1435`、`missing 0`、`extra 0`，宿主版本 `0.2.2-rc.1`，`dsh-app-boot/lib/index.js` SHA-256 `346f832224737cd9ab1b5e37d111ae232fdd78b5ab892fa3179c112baf6f0a22` 与阶段 A 记录一致。抽样 6 个会话 `open(read)`：3 个成功（266 / 168 / 49 events），3 个报 `SessionFormatUnsupportedError: format v3 contains unknown event type "web/openai-codex-search-llm-request"`——精简组合未加载注册该事件类型的插件，说明**内容解码依赖完整插件集，不只是持久 provider**。
- 结论与边界：A-05 的可达性路线成立——受支持的配置层能替换库存持久 provider 并覆盖完整原历史目录；但实验同时再次证明 A05-05 未解决（第二个独立后端写同一根不经过 façade），A05-01 正向参与、A05-11 真实耐久提交/恢复矩阵、A05-12 正式 base/web/CLI/后台组合仍需要生产 provider 代码。因此该实验**不关闭 A-05**，只把"是环境问题"排除，并把剩余工作量收敛到代码和组合两类。改动仅新增探针与测试，未修改已安装 DSH 的任何文件。

## 本机 Android 设备层验证（不替代 A-04）

在本机 x86_64 Android 16（API 36）模拟器上安装阶段 C 的 Release APK，验证 App 在真实 Android 运行时（Hermes、AndroidKeyStore、真实原生模块加载）的行为。这属于设备层证据：没有真实 Mac Serve、没有被批准的 Tailnet 登录，也没有真实账号，因此不构成 A-04 或 C20 证据。

- 构建：`apps/mobile/android` 的 `:app:assembleRelease`（JDK 17、Android SDK、x86_64 单 ABI、`-Pkotlin.compiler.execution.strategy=in-process`）。产物替换设备上的阶段 A 旧包（versionName 0.6.5 / versionCode 18，产品版本未升级）。冷启动（`am force-stop` 后重启）仅 `Running "main"`，无 `AndroidRuntime` 异常。
- 平台路径按配置接线：带 `EXPO_PUBLIC_PLATFORM_ORIGIN` / `EXPO_PUBLIC_PLATFORM_ID` 构建后，`platformTransportConfigure` 成功写入 `no_backup/platform-notification-inbox-v1.json` 的 `{"platformConfigured":true,"schemaVersion":1}`，说明原生传输与通知 scope 接线在真实进程内成立。
- **发现并修复一个只在设备上暴露的缺陷**：`packages/mobile-protocol/src/util.ts:120` 的 `sha256` 使用 `globalThis.crypto.subtle`，而 Hermes 没有 `crypto.subtle`。`PlatformAccountClient.init()` 计算设备钥指纹时抛出 `TypeError: Cannot read property 'subtle' of undefined`，被 `catch` 归为 `storage` 错误，随后 bootstrap 静默放弃平台账号：设置页没有平台卡片、用户无法登录，Node 测试却全部通过。修复为可注入摘要（`apps/mobile/src/agent/platform-account.ts` 新增 `sha256` 选项与 `digest` 字段），Android 接线层注入 `@noble/hashes` 的同步 SHA-256（`apps/mobile/src/agent/platform-verify.ts` 的 `platformSha256`，与既有 Ed25519 纯 JS 路径同一依赖），并在 `apps/mobile/src/bootstrap.ts` 传入。回归测试 `apps/mobile/test/platform-account.test.mjs` 断言注入摘要与网关 `node:crypto` 字节一致，且注入路径下 `init()` 与登录成功。
- 修复后设备复验：`init()` 不再报错，设置页出现平台账号卡片（用户名/密码/登录平台），设备上 `no_backup` 目录在登录失败后仍只有通知标记文件，**没有** `dsh-mobile-platform-secrets.json`，即失败不落任何凭据。
- 无 Tailnet 登录时点击"登录平台"，界面显示"平台网络不可达"；这是预期的 fail-closed（嵌入式 Tailnet 通道不可用），也说明 UI 至少能区分"网络不可达"，而非静默无响应。
- 尚未在设备上覆盖：真实 Serve 的 DNS/SNI/系统 CA/禁重定向、真实账号登录与租约、锁屏/切网/进程被杀后的原生退役、通知动作与 Headless 冷启动。这些仍需 A-04 的获准环境，或后续与 D 相关的绑定接线（C-07）。截图与 logcat 记录保存在工作区 `.tmp/device-evidence/`（临时材料，不入库）。

## C20 真实闭环待验

A-04 与 A-05 所依赖的能力满足后，在同一个获准的环境中，以原宿主历史和已批准的新手机登记完成首次独享提交、原 ID ACK 对账和 App 直连。确认真实业务读写与持久 flush 后，依次记录 access 到期、断网至租约或策略截止、恢复联网续期、单登录撤销且另一登录继续工作、离线退出与换号、旧通知及 Headless 晚到、新版本启用。记录实际版本、宿主持久域与启动代次、策略修订和操作 ID，并核对每次权限变化在 App、bridge 和中心的观察结果。详细设备和宿主前提见上两节。

## D 接口交接

`Principal` 由完整握手决策产生。后续宿主接管消费其账号、实例、登记、设备钥、binding、登录、租约、epoch 与 policyRevision。`AuthorityStore` 提供同快照提交、`operationResult(operationId)`、`loginRevoked()` 等接口。接入长期 intent 与真实宿主结果证据后，D21 可据此连接 create/fork 的可信归属和未知恢复。权威 catalog、全写者持久围栏、ACL 归属发布、模式转换由后续工作包落实。见[消费端契约](phase-c-contracts.md)。

## 复跑记录

本轮（C-01～C-10 整改后）实际运行结果：

- App JS 全量回归按文件逐个在独立 Node 进程运行：**138 个文件、0 个失败**（外部美术资产身份核对在资产缺席时自跳过）。平台定向回归 89 项通过，含 33 项账号/存储/时间、4 项主业务 store 真实 v3 握手、14 项 App↔Bridge 握手与 dialer、21 项通知与 Headless、9 项传输代次/超时/重定向。App 类型检查通过。标准 Node 子进程 runner 仍被 Windows 沙箱拒绝，单进程全量会混用测试 mock，因此使用逐文件独立进程。
- Bridge：**平台子集 52 项通过，全量 501 项通过**；`pnpm build:bridge` 重新生成跟踪 lib，`pnpm typecheck:bridge` 通过。WebSocket 用例运行实际 App 客户端与 Bridge 状态机（测试 socket），覆盖双向 canonical 线协议、接受、失败不替换合法连接、生产无能力拒绝；`platform-control.test.mjs` 用真实 B HTTP/SQLite 覆盖 ACK 响应丢失后本机已持久完整策略、游标未推进、重启按原 `operationId` 对账；`platform-control-block.test.mjs` 覆盖有 provider 但无签名提案时保持 `blocked`。
- Gateway：**124 项测试全部通过，0 跳过**；类型检查通过。覆盖无能力宿主初始独享持久 `blocked` 与原 ID 重投、模式提案签名与确认、并发的限制性控制、结构化租赁拒绝（C-10）。
- Protocol 测试 132 项通过。根和工作区相关 TypeScript 检查通过。
- Kotlin JVM 通知/inbox/Headless 断言 49 项、传输策略 12 项；通知 Kotlin 闭包编译通过，JS 通知组合测试 36 项通过。`:dsh-mobile-native:compileReleaseKotlin --offline -Pkotlin.compiler.execution.strategy=in-process` 编译通过（JDK 17、Android SDK 37、工作区 `GRADLE_USER_HOME`）。
- 本机模拟器 Release APK 构建、安装与冷启动设备层验证见[本机 Android 设备层验证](#本机-android-设备层验证不替代-a-04)，其中修复了 Hermes 缺 `crypto.subtle` 的真实缺陷；仍不构成 A-04/C20。
- 常规 Android 导出分别在预览 esbuild、Hermes 子进程处遇 `spawn EPERM`。Expo 单 worker、`--no-bytecode` 模式写出约 9.4 MB JS、资源与元数据，但进程未自行退出，已终止和清理；记录的是 JS 产物写出，完整导出未成功退出。
- 文档检查：`pnpm docs:check` 的 Git 子进程遇 `spawnSync git EPERM`；改用文件描述符重定向单独采集 tracked 与 untracked Markdown 列表后，同一检查器与迁移目标检查覆盖 **118 份 Markdown、1629 个本地链接，0 个错误**（检查器不校验外网与标题锚点）。`git diff --check` 通过。
- 宿主 provider overlay 实验：`node --test tools/bridge-probe/phase-a-provider-overlay.test.mjs` **3 项通过**（catalog 命名世代、补丁替换库存持久行、facade 准入可观察而独立写者不可见），真实历史根只读枚举 1435/1435；详见 [A-05 宿主反例与剩余接口](#a-05-宿主反例与剩余接口)的 overlay 小节。
- 本次保持工作区交付，版本、发布和部署状态未变。已有历史探针文件保留。C20、真实独享闭环及独立验收仍开放。

