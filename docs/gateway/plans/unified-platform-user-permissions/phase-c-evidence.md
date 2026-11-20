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

### A-04 获准设备的取证步骤（待执行）

准备已获准的 Mac Serve、同一测试 Tailnet 内预置的实体 Android、待测 APK、具备系统信任证书的单一平台 origin、可观察请求数的第二测试 origin，以及有独立可信实例钥和 SPKI 的测试 Bridge。由环境所有者提供错误证书/域名和延迟响应的测试端点。记录 macOS、Serve、Android API、APK 摘要、运行代次及两端时钟。使用一次性关联编号串起设备和服务端观察，只保留错误类别、计数与摘要，凭据、私钥、会话内容不入报告。

| 顺序 | 已批准环境内的操作 | 必须观察的结果 |
| --- | --- | --- |
| 1 | 从正常 App UI 经内嵌 Tailnet 读取平台首钥、签名时间。分别在正确和错误 SNI、hostname 不符及系统 CA 不信任的端点发起请求。 | 原 My Tailnet DNS 名在内嵌节点解析，正确名出现在 TLS SNI，首钥请求无账号凭据。负例在发出业务 HTTP 前失败。记录 TLS 观察与应用结果。 |
| 2 | 让测试端点分别返回同源和跨源 3xx，记录第一跳状态及目标端点请求计数。 | App 拒绝重定向，第二跳请求和凭据均为零。HTTPS 平台连接不复用 Bridge 的 pin 策略。 |
| 3 | 在慢响应的响应头前和读取 body 期间分别切换网络、退役 Tailnet 连接、取消请求及触发超时，再恢复连接。 | 分别记录 boot/connection/task generation、错误类别和持久状态。迟到数据不更新时间、账号或业务 scope；新一代的正常请求仍成功。 |
| 4 | 用已批准登记在正确 pin 与精确 `/mobile/v3` 上握手，然后分别更换 pin、使用旧路径、追加路径后缀或查询串。 | 正控为同 scope 的 accepted，负例均无 ready、业务帧或副作用。保留端点计数和握手结果。 |
| 5 | 建立合法 scope 后锁屏、退役账号、触发旧通知、杀进程并冷启动，观察 Headless 与 PendingIntent。 | 旧动作无法读取当前 scope 或写业务。持久退役先于清理，冷启动不复活旧授权。 |

步骤 4 的正控与步骤 5 的合法 scope 还依赖正式 provider 与 binding。若仅具备网络测试环境，先记录步骤 1–3 和独立可观察的拒绝项，其余标为未覆盖。C20 的同环境顺序见下文。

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

## 宿主生产支撑复验

2026-11-18，工作区基于 `2044667`，Windows NTFS，Node `v24.14.1`、pnpm `11.7.0`、已安装 DSH `0.2.2-rc.1`。以下按[A-05 的原关闭清单](phase-a-route-review.md#5-a-05-逐项关闭清单)记录新增观察。历史隔离结果保留原环境和日期。

| 项 | 本轮状态 | 已取得的证据和仍需满足的条件 |
| --- | --- | --- |
| A05-01 域与参与者 | 已实现身份核验，完整域能力阻断 | [生产 provider](../../../../packages/dsh-mobile-bridge/src/platform-provider.ts)核对实际 JSONL 产物、加载关系、物理目录、宿主公钥和启动代次。[装配](../../../../packages/dsh-mobile-bridge/src/bridge.ts)默认关闭，仅在 `platformProviderEnabled=true` 时绑定 `hostId`、canonical 根和启动代次，替换测试注入路径。同一原根的所有 home、embed 和进程仍待强制登记。 |
| A05-02 权威 catalog | 物理清单真实验证，权威水位能力阻断 | [只读 catalog](../../../../packages/dsh-mobile-bridge/src/platform-domain-catalog.ts)逐 ID 和文件位置核对，原根一次观测 1439/1439，missing 0、extra 0。实际找到 legacy 283、v3 363、v4 841 份文件，同一会话可有多份。该次两次扫描间有变化，拒绝提交水位。内容状态 `unverified`，归档语义、workspace/ACL、全历史 operation 和完整插件集解码待验。 |
| A05-03 有效组合 | 原配置真实验证，运行态未覆盖 | 只读解析 launcher overlay 之前的原 web/headless 组合，均包含 base 与一个启用的 stock 行。后置 overlay、启动恢复前的 ready、CLI/后台运行代次待验。[配置、命令和产物哈希](../../../../tools/bridge-probe/phase-c-original-composition-evidence.md) |
| A05-04 全部会话入口 | 隔离验证，生产全入口未覆盖 | 沿用阶段 A 的 controller/create/fork 与恢复夹具。Store、原生入口及旧 prepared 的全域持久准入待证。 |
| A05-05 全部写者 | 协作准入隔离验证，全域能力阻断 | [写者登记](../../../../packages/dsh-mobile-bridge/src/platform-writer-registry.ts)可拒绝迟到调用、等候已准入 promise 完成，未归属变化使当前代降级。原宿主 `flush()` 只覆盖本实例，独立后端可写同根的既有最小反例见上文。仍需共享物理根所有写 open/handle 的强制登记、持久代次撤销和覆盖盘点到提交的冻结接口，或部署侧证明全部正常写者均参加同一受控域。首次固定 owner 独享按实例级授权验收（见上节），不把该条件作为首次独享前提；共享、换主与旧安装迁移仍要求它。 |
| A05-06 原操作 | 隔离验证 | 原 ID 对账与未知不重放有阶段 A 证据。真实 create/fork 的 actor、intent、最终 ID 和 ACL 单链未覆盖。 |
| A05-07 权威提交与 ACK | 隔离验证 | 本机保存原操作结果，提交后进程退出可重开查询。全域 ACL、模式提交和正式中心 ACK 尚缺 writer fence 和目标介质耐久证据。 |
| A05-08 并发撤销 | 隔离验证 | 保留 B/C 的阻断模式和继续处理撤销语义。真实冻结中授权变更与提交前重查未覆盖。 |
| A05-09 依赖失效 | 隔离验证 | 身份租期失效、进程内拒绝新工作和排空均有局部证据。全部原服务的 durable block、stop→drain→flush→close 时序未覆盖。 |
| A05-10 恢复解封 | 能力阻断 | 重启需重新绑定。全域事件/账本/ACL 对账、独立高水位及当前授权 CAS 均为显式恢复的前提。 |
| A05-11 耐久矩阵 | 异常退出隔离验证，断电未覆盖 | [恢复矩阵](../../../../packages/dsh-mobile-bridge/test/platform-durability.test.mjs)在 snapshot/witness 的 file fsync、rename 及 ACK 前共五处实际退出，每处重开两遍。前态保留、两文件不匹配拒绝、原结果可查询。C: 与 D: 实测 NTFS，Windows 目录 `fsync` 返回 `EPERM` 时报告 `dirFsync:false`，目标介质物理掉电、真实磁盘满和完整 Host 写入窗口仍待验。 |
| A05-12 实际组合 | 原配置真实验证，运行闭环未覆盖 | web 14 bundles/222 行/2 告警，headless 3/101/4。原启动器会写回 profile，本轮只读解析。真实桌面/CLI/后台、WorkspaceRegistry/projection 实例、配置恢复、安装升级、已加载 GUI 内存产物仍待获准环境。 |

### 固定 owner 首次独享路径（2026-11-18，工作区交付）

A-05 因 A05-05 全写者长期无法关闭。经用户确认，阶段 C 采用“首次固定 owner 实例级独享”的验收拆分：首次独享不以“冻结原历史根全部写者”为前提，改以同域唯一平台授权主体、已加载 provider 身份、冷启恢复新鲜度和远程入口围栏作为成功条件；共享、换主与旧安装迁移仍要求完整枚举与全写者协调。该拆分改变验收顺序而不改变数据语义：管理员显式把同一物理域的全部历史与未来桌面会话授予一个账号，合法桌面写入可以继续。

实现范围（均为**隔离实现**；生产启用默认关闭，真实设备、原组合与 A-04/C20 未覆盖）：

- 协议：`HostPolicySnapshot` 增可选 `fixedOwnerDomainId`（64 位十六进制），固定策略要求 `mode=exclusive` 且 members/phoneGrants/subjectEpochs 全属 `exclusiveOwnerAccountId`；旧新固定域不同或固定域换主在 `decidePlatformPolicyInstall` 判 `revision/conflict`（不可追加、移除或换域）。新增 [`PlatformBusinessBinding` 与 bindingId 派生](../../../../packages/mobile-protocol/src/platform.ts)（7 元组 domain-separated，取 SHA-256 前 32 位十六进制），业务绑定路径 `/api/v1/business-bindings`。
- Bridge：[生产 provider](../../../../packages/dsh-mobile-bridge/src/platform-provider.ts)绑定 `hostId`、canonical 根、物理域、已加载产物与启动代次，[装配](../../../../packages/dsh-mobile-bridge/src/bridge.ts)仅在 `platformProviderEnabled=true` 时使用；[固定域认领](../../../../packages/dsh-mobile-bridge/src/platform-fixed-owner.ts)以原根 marker 与相邻 anchor 双证据、`O_EXCL` 认领和单调 floor/advance 记录唯一 owner；[平台平面](../../../../packages/dsh-mobile-bridge/src/platform-plane.ts)要求 provider 身份、认领、fresh checkpoint 与 authority 代次同时成立才提交模式、解析业务绑定或允许准入，业务 endpoint 在 transport 启动后以标准 base64 pin 补报，poll checkpoint 严格校验；[只读 catalog](../../../../packages/dsh-mobile-bridge/src/platform-domain-catalog.ts)与[写者登记](../../../../packages/dsh-mobile-bridge/src/platform-writer-registry.ts)保持只读清单与协作准入定位。
- Gateway：整域认领（管理员 JSON `fixed-owner.claim` 加精确整域 consent）、不可换主与重复域拒绝、固定域 endpoint 可选字段（其余键仍精确）、poll 输出 `fixedOwnerCheckpoint` 与 `phoneBindings`、`POST /api/v1/business-bindings` 由中心派生 binding、平台 schema 升 v2（v1 迁移、v2 缺表与未来版本拒绝）。
- App：[主业务 store](../../../../apps/mobile/src/store/platform-business.ts)改为经账号消费者取得中心派生 binding，校验 subject、有效期、精确路由、SPKI pin、宿主钥并重算 `bindingId`；[账号消费者](../../../../apps/mobile/src/agent/platform-account.ts)同时核验中心返回与本地派生一致；删除装配层的测试注入 `resolveBinding`。

证据：新增[跨产品集成探针](../../../../tools/bridge-probe/phase-c-fixed-owner-integration.test.mjs)。同一进程内启动真实 Gateway HTTP（`startPlatform`，loopback + Host 校验）、真实 Bridge `PlatformPlane`、真实 App 握手客户端与测试内 provider 夹具（临时空历史根），覆盖：未认领 host 无 checkpoint/绑定；错误 consent 拒绝；审批后整域认领；`mode.set` 投递携带中心签名的目标策略（`fixedOwnerDomainId`/`mode`/owner/`policyRevision`）；认领落盘 marker 与 anchor；重复认领拒绝；成员、手机注册/审批/grant 后 checkpoint 与 `phoneBindings` 一致；业务绑定与中心派生 `bindingId` 一致；business-lease 与当前 `policyRevision` 一致；真实 App 握手 `accepted` 且 principal/actions/admission 一致；同历史与数据目录重启后恢复并再次接受；provider 失效后 `businessAvailable=false`、握手 rejected、admission false。结果见[复跑记录](#复跑记录)。

边界：该探针使用测试内 provider 夹具与临时历史根，属**隔离验证**，不是原组合、原安装或真实设备验收；不覆盖 A05-05 全写者、A05-10 独立高水位成对回退、A-04 实机网络和 C20 闭环。原根独立写者仍存在，生产独享入口继续 fail-closed。

### 接续工作区的验证记录

从仓库根执行，基线 `2044667`。`pnpm build:bridge` 与 `pnpm typecheck:bridge` 通过。`pnpm test:bridge` 的默认子进程 runner 遇 `spawn EPERM`，改用以下同进程 runner，525 项中 524 通过、0 失败、1 项真实根只读测试按设计跳过。真实根测试在单独的禁写进程执行通过。

```powershell
$env:DSH_PHASE_A_RUNTIME_ROOT="$env:APPDATA\npm\node_modules\@deepseek-ai\dsh"
node --test --test-isolation=none packages/dsh-mobile-bridge/test/*.test.mjs
$env:DSH_CATALOG_RUNTIME=$env:DSH_PHASE_A_RUNTIME_ROOT
node --permission '--allow-fs-read=*' --test --test-isolation=none --test-name-pattern='installed read-only physical catalog' packages/dsh-mobile-bridge/test/platform-domain-catalog.test.mjs
```

其中 provider 2 项覆盖自报能力拒绝和安装产物在临时域的挂载、失效、替换与代次。catalog 隔离 5 项、写者登记 3 项、耐久矩阵 13 项。冷启 `minimumGeneration` 和 catalog `minimumRevision` 需要独立保存的高水位，生产独立恢复域接线待验。App 平台定向 6 个文件各自启动 Node，90 项通过。原生传输 JVM 12 项、通知 JVM 51 项通过。原配置探针及其命令见上表 A05-03。`pnpm docs:check` 在 Git 子进程遇 `spawnSync git EPERM`；将相同 Git 清单写至文件描述符后调用同一 `checkDocuments` 并核对迁移目标，119 份 Markdown、1644 个本地链接，0 错误。`git diff --check` 通过。

## D 接口交接

`Principal` 由完整握手决策产生。后续宿主接管消费其账号、实例、登记、设备钥、binding、登录、租约、epoch 与 policyRevision。`AuthorityStore` 提供同快照提交、`operationResult(operationId)`、`loginRevoked()` 等接口。接入长期 intent 与真实宿主结果证据后，D21 可据此连接 create/fork 的可信归属和未知恢复。权威 catalog、全写者持久围栏、ACL 归属发布、模式转换由后续工作包落实。见[消费端契约](phase-c-contracts.md)。

首次固定 owner 独享另增 D26 起的输入：`HostPolicySnapshot.fixedOwnerDomainId`、整域认领（管理员 JSON `fixed-owner.claim`）、固定域注册可选 endpoint、`ControlPoll.fixedOwnerCheckpoint` 与 `phoneBindings`、`POST /api/v1/business-bindings` 与 `PlatformBusinessBinding`/bindingId 派生、`PlatformVerifiedProvider` 身份字段、平台 schema v2。形状、校验与偏离（binding 证明暂用 `lease-request` purpose）见[消费端契约的固定 owner 接口表](phase-c-contracts.md#首次固定-owner-独享接口d26-起消费)。冷启独立高水位与全写者围栏仍未供给。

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
- 固定 owner 首次独享（本轮工作区交付，见上节）：protocol 133 项通过；bridge 全量 541 项中 539 通过、2 项真实宿主/真实根只读测试按设计跳过（`DSH_PHASE_A_RUNTIME_ROOT` 未设置）、0 失败；gateway 全量 132 项中 130 通过、2 项因环境无 symlink 权限跳过、0 失败；App 逐文件 138 个文件 0 失败；`pnpm typecheck:bridge`、`pnpm typecheck:gateway`、`pnpm typecheck:app` 通过；重建 protocol/bridge/gateway 跟踪 lib 后上述构建与检查再次通过。跨产品集成探针 1 项通过、exit 0。`pnpm docs:check` 的 Git 子进程仍遇 `spawnSync git EPERM`；以文件重定向取 `git ls-files` 清单后调用同一 `checkDocuments` 并核对迁移目标：119 份 Markdown、1657 个本地链接、0 错误（外网与标题锚点不检查）。`git diff --check` 通过。
- 探针命令（仓库根）：`node --test --test-isolation=none --test-reporter=dot --test-reporter-destination=.tmp/integration-clean.out tools/bridge-probe/phase-c-fixed-owner-integration.test.mjs` → exit 0。真实根 catalog 与真实宿主持久行测试需显式设置 `DSH_CATALOG_RUNTIME` / `DSH_PHASE_A_RUNTIME_ROOT` 后才运行，本轮未重跑。
- 本次保持工作区交付，版本、发布和部署状态未变。已有历史探针文件保留。C20、真实独享闭环及独立验收仍开放。

## 真实 Mac + 真桥装配与 C20 尝试（2026-11-19）

按要求把 `@dsh-mobile/bridge` 装到目标 Mac 上运行的 DSH，接入真实平台控制面，尝试 C20 真实独享闭环；验证后清理。结论：**信任与宿主登记已在真实 Serve HTTPS 下打通，但“独享业务访问”被 A-05 durable provider 的产物硬钉阻断（fail-closed），C20 仍待验**。

环境：Mac mini macOS 26.6.2 (25G83) arm64；全局 dsh `0.2.2-rc.4`（`/opt/homebrew/lib/node_modules/@deepseek-ai/dsh`）、cordis `4.1.0`、后端 `@deepseek-ai/dsh-session-persistence-jsonl` `0.2.2-rc.4`；Tailscale `1.104.7`；platform origin `https://ymingmac-mini.tail80d7b0.ts.net`（`tailscale serve --bg 18444` 终止 HTTPS、仅 Tailnet，上游 loopback `127.0.0.1:18444`）。平台控制面在同一 Mac 重建并运行：issuer `platform_2I3uigz31y5RKK8eR13r2g`、lab-admin `acc_damBaqtyJL6ckGetBGksrQ`、schema4/generation5。bridge `0.2.0`（工作区 hoisted 打包）手动装入隔离 `DSH_HOME=/tmp/a04-dsh-home` 的 web profile，config 设 `platformOrigin`、`platformId=platform_2I3uigz31y5RKK8eR13r2g`、`platformControlEnabled: true`。

- bridge 启动监听 `127.0.0.1:3199`（web）、`100.102.47.126:3780`（bridge tailnet TLS）、`127.0.0.1:3781`（admin）。
- 首轮 `plane.start()` 失败 `connect ECONNREFUSED 100.102.47.126:443`——上一轮清理执行了 `tailscale serve --https=443 off`，443 无监听。恢复 `tailscale serve --bg 18444` 后重启，`plane.start-ok registered=true`。
- 平台 `platform-audit` 新增 `instance.register h_34b10dd594d6442c3b39a0efd7a2e838`（此前仅 `keyset.initialized`、`account.bootstrap`）。即 `registerHost`→`POST /api/v1/bridge/registrations` 在真实 Serve HTTPS 下成功，宿主已登记。
- 但 `plane.businessAvailable=false`、`providerIdentity=false`（未启 `platformProviderEnabled`）。

A-05 硬阻断（源码定位）：
- `packages/dsh-mobile-bridge/src/platform-plane.ts:404-406` `businessAvailable = available && hasDomainAuthority()`；`hasDomainAuthority()`（`:243-254`）要求 `providerIdentity`（durable provider），否则恒 false。准入门 `verified: () => this.hasDomainAuthority()`（`:331-351`）注释明确“Identity and catalog observations alone cannot authorize business admission. A running control loop is NOT evidence of A-05.”
- 启用 provider 需 `mobile-platform-provider` 的 `apply()`（`packages/dsh-mobile-bridge/src/platform-provider.ts:54-70`）：硬钉 `version="0.2.2-rc.1"`（同时校验 `@deepseek-ai/dsh` 运行时与后端 `@deepseek-ai/dsh-session-persistence-jsonl`）、cordis 精确 `4.1.0` 且入口 sha256 `627409afa06a265f7253200d3bc4648e88805c39fd3768568eb9b9518a31fe8f`、后端 sha256 `69efef5f84dddf947032bc1425067878fa610416c8885acde2ded9b01230c9b7`。本机安装 `0.2.2-rc.4`（运行时与后端均是）→ `assertManifest` 抛 `provider: unsupported installed artifact`，provider 无法绑定。（该硬钉已在同日改为动态适配，见下节。）
- 因此 `businessAvailable` 恒 false，`/mobile/v3` 独享业务准入 fail-closed：真机即使完成登录/登记/租约，业务连接也会被拒。C20 的“新信任 + 登记”已真实完成，“独享访问”无法在本机（rc.4）闭合。

附带发现（当时）：provider 把 `0.2.2-rc.1` 产物钉死为硬编码，任何更新版本的 dsh（如本机 rc.4）都无法启用业务面。该问题已按用户要求改为动态适配，见下节。

### 产物适配改为动态（2026-11-19，用户要求“不要硬编码”）

问题：`packages/dsh-mobile-bridge/src/platform-provider.ts` 的 `apply()` 把 dsh/后端版本与 cordis、后端入口 sha256 全部硬编码为同一 `0.2.2-rc.1` 构建，导致已升级的宿主（目标 Mac 与本机均为 `0.2.2-rc.4`）无法绑定 provider，业务面恒 fail-closed。

改法（同一文件 `platform-provider.ts`）：
- 版本改为**兼容家族**，不再钉具体 patch/pre-release：`supportedDsh` 接受 `0.2.x`（`patch>=1`，即 engines.dsh `>=0.2.1-rc.2 <0.3.0` 的范围），`majorOf(cordis.version)===4` 接受 Cordis 4.x 主线；`installedManifest()` 只校验包名与 version 类型。
- 摘要改为**装载时动态计算**：`backendSha256 = hash(readFileSync(entry))`，仅要求导入前后一致（`JSONL artifact changed during load`），并作为内容键 `url.searchParams.set("cetus", backendSha256)` 防缓存复用；不再与固定常量比对。
- 结构安全不变：仍 `ctx instanceof Context`、`ctx.reflect._getImpl` 函数性检查、`_getImpl("sessionPersistence", false)` 无既有注册、`child.uid` 父子 fiber 归属校验、物理域 inode 与 boot fence、`ProviderWriterRegistry` 未归属/停止检测。
- `ProviderIdentity.backendVersion/backendSha256` 记录**实际安装**的版本与摘要（不再报常量），便于证据对账；`bindPlatformProvider` 从挂载记录读取。

验证（Windows，本地已装 `0.2.2-rc.1`）：`node --test packages/dsh-mobile-bridge/test/platform-provider.test.mjs` 2/2 通过（`backendVersion` 断言改为动态取 `package.json` 版本）；`node --test --test-concurrency=1 packages/dsh-mobile-bridge/test/*.test.mjs` = 587 tests / 586 pass / 0 fail / 1 skip。另用临时 runtime-root（`package.json` 版本改为 `0.2.2-rc.4`、`node_modules` 用 junction 指向真实安装）复跑 provider 测试 2/2 通过，且 `apply()` 对 `0.2.2-rc.4` 越过版本门（仅在伪 `ctx` 上报 `Cordis runtime mismatch`），对 `0.3.0`/`0.2.0` 报 `provider: unsupported dsh line`——即“新版宿主可绑定、跨界版本仍 fail-closed”。

影响与边界：动态适配只解除“产物版本钉死”，不改变 A-05 的其它准入（`businessAvailable` 仍需 `providerIdentity` + `policy` + `claim` + `checkpoint` + `domain` 且 owner 匹配）。C20 真实独享闭环仍需在**启用真 provider 行**（`mobile-platform-provider`，配置 `runtimeRoot`/`root`）的 Mac rc.4 环境重跑，本次未重跑，C20 仍待验。

### 目标 Mac（rc.4）真产物 provider 装配验证（2026-11-19）

为确认动态适配在真实目标宿主上生效，在目标 Mac 用真实安装直接跑 `mobile-platform-provider` 的 `apply()` + `bindPlatformProvider()`（真实 Cordis `Context`；`runtimeRoot=/opt/homebrew/lib/node_modules/@deepseek-ai/dsh` 即 dsh `0.2.2-rc.4`、cordis `4.1.0`、后端 `dsh-session-persistence-jsonl` `0.2.2-rc.4`；`root=/tmp/a04-prov/sessions`）：

- `runtime dshVersion 0.2.2-rc.4` → `APPLY_OK`（版本门、manifest、Cordis major、后端 sha、`_getImpl("sessionPersistence", false)` 无既有注册、jsonl 子挂载与 owner 校验均通过）。
- `BIND_OK {"backendVersion":"0.2.2-rc.4","backendSha256":"69efef5f84dddf947032bc1425067878fa610416c8885acde2ded9b01230c9b7","providerGeneration":"<uuid>","hostMatch":true,"canonicalRoot":"/private/tmp/a04-prov/sessions"}`。

即动态适配在**真实 rc.4 产物**上成功挂载并绑定 provider（`backendVersion` 报 rc.4；sha 与历史常量一致，说明后端模块源码未变、旧钉死在版本字符串而非摘要）。先前 `provider: unsupported installed artifact` 的版本阻断已消除。

C20 仍未完成的原因（本次实测）：
- 真机侧：Tailnet 上 `cetus-android-1` 当时 **offline**（last seen 1h ago），本机 `adb devices -l` 为空，无法做真机独享业务访问。
- 组合侧：完整 C20 需一套“由 bridge provider 接管 `sessionPersistence`”的 DSH 组合——标准 `dsh web` 已由 `dsh-base` 的 `session-persistence-jsonl` 行占用（`cordis.patch.yml:138-141 root: dshHomePath('sessions')`），而 `platform-provider.ts:82` 在已有 `sessionPersistence` 注册时抛 `provider: existing persistence registration`；该组合属 A-05 生产装配范围，无法在运行中的 stock profile 开关。
- 结论：本轮证明“动态适配在真实 rc.4 可绑定 provider”；C20 真实独享访问仍需（1）真机在线、（2）专用 A-05 组合与平台 `exclusive` 模式/claim/checkpoint 驱动，C20 仍待验。测试文件已清理（Mac `/tmp/a04-bridge2*`、`/tmp/a04-prov` 已删，无残留进程，`tailscale serve` 无配置）。
