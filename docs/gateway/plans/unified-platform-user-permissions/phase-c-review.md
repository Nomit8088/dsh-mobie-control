# 阶段 C 独立验收：独享授权、Android 生命周期与宿主持久化

## 1. 首次验收结论（2026-11-18）

1. **C 工程交付不通过。** C14–19 存在持续授权、权威提交与 ACK、实际消费者接线和账户退役缺陷。生产默认阻断初始独享的行为正确，但不能据此判定 C 工程条件通过。
2. **真实独享闭环未通过验收。** C20 缺正式宿主组合、可信绑定、App 业务接线和同环境真机证据。A-04 与 A-05（A05-01～12）继续开放。生产初始独享、共享和双向转换保持阻断。
3. **D 可隔离研发。** 可在测试主体、测试钥和隔离存储上消费协议、B 控制面与 C 的隔离适配接口。生产启用须满足本报告第 7 节。

B 以第 8 节整改复核为准，B 已通过，B-01/B-02 已关闭。下文的 ACK 问题属于 C 的 Bridge 消费端。依据 [主设计](../unified-platform-user-permissions.md)、[A 契约](phase-a-contracts.md)、[A 路线复核](phase-a-route-review.md)、[B 准入](phase-b-entry.md)、[B 契约](phase-b-contracts.md)、[B 验收第 8 节](phase-b-review.md#L236)、[C 契约](phase-c-contracts.md)。[C 实施证据](phase-c-evidence.md)用于定位及追溯，文中标明哪些结果来自本轮。

## 2. 基线与范围

- 根目录 `D:\dev\agent_dev\dsh-mobie-control`。Windows，Node `v24.14.1`，pnpm `11.7.0`。`git rev-parse HEAD` 为 `a07ef194bbd1c72381a723892689dae46ad4078e`，`git status --short -b` 显示 `master` 相对 `origin/master` ahead 3，无暂存修改。验收前 36 个已跟踪修改（2117 行新增、98 行删除）：App 13、Bridge 11（含产物）、Gateway 测试 1、文档 11。
- `git ls-files --others --exclude-standard` 基线 92 项：App 26（TS、Kotlin、JVM 脚本及回归），Bridge 30（7 个源码、14 个生成文件、9 个测试），C 契约和实施证据 2，根日志 `err.txt`、`out.txt`，以及三批 A 协调探针记录 32 项。未跟踪 C 代码、测试与产物计入交付。根日志未作为验收依据。A 探针仅作历史证据。使用 `git diff --stat`、`git diff --name-status`、`git status --short -b` 对照实际工作区。
- 阅读根和文档规则、模块指南，以及架构、兼容、协议和安全边界。审查 Bridge 实际入口和生成库、Gateway 签名与控制消费、App bootstrap/store/传输/通知路由、Android transport/Keystore/inbox/服务。参见 [Bridge 开发](../../../bridge/development.md)、[App 开发](../../../app/development.md)、[Gateway 运维](../../operations.md)、[架构](../../../shared/architecture.md)、[兼容性](../../../shared/compatibility.md)、[协议](../../../shared/protocol.md)、[安全](../../../shared/security.md)。
- 独立执行使用现有隔离测试及本地进程、临时库、测试密钥。正式同包宿主、原持久根接管、获准 Mac Serve/Tailnet 和 Android 真机均不在本次可用环境内。新增问题以现有回归或静态顺序判定，未制作攻击脚本。最小复验给出应验证的故障边界与断言。

## 3. 工作项 14–20

| 工作项与要求 | 工作区实现 | 独立证据及限界 | 结论 |
| --- | --- | --- | --- |
| 14 首钥、可信时间、本机 authority、独立握手 | 固定 origin、首钥与 Ed25519 轮换、本机快照+见证、精确 v2/v3 路由。`offer → challenge → hello → accepted` 使用租约/策略/绑定/持钥，未见客户端自报账号、角色、宿主进入授权决策。 | Protocol/Bridge 回归通过。已运行路径包含错能力、签名/钥、指纹、撤销、无绑定、shared、精确路由和坏第二握手不替换合法 peer。challenge 重放、绑定/epoch、硬过期有共享契约或分层断言，未取得每个拒绝组合的真实 WS 零帧和零副作用证据。未来 authority/trust schema 测试零写入，见证不匹配重载拒绝。运行态持续授权和时间/轮换集成见 C-01、C-04。 [握手](../../../../packages/dsh-mobile-bridge/src/platform-handshake.ts) · [传输回归](../../../../packages/dsh-mobile-bridge/test/platform-v3-websocket.test.mjs) |
| 15 初始独享、条件准入、业务围栏、控制 ACK | owner gate、登录撤销 overlay、控制 cursor 与操作结果；生产无 verified provider 时 Gateway 阻断且 Bridge 无业务准入。 | owner、普通非 owner、管理员非 owner 和 revoke/epoch 在 gate/合约层有证据。真实隔离 Gateway HTTP/SQLite + Bridge authority 覆盖 ACK 丢失、按原 ID 恢复和登录撤销。原域 catalog、全部写者、故障原子性、持续发布与副作用门未成立。见 C-02～C-05。 [准入](../../../../packages/dsh-mobile-bridge/src/platform-admission.ts) · [控制集成](../../../../packages/dsh-mobile-bridge/test/platform-control.test.mjs) |
| 16 Android 平台通道与登录 | 设置入口接平台账号，Android 独立 OkHttp 通过嵌入 Tailnet socket，保留域名校验、系统 TLS 信任和禁重定向策略。 | Node 实际 Gateway HTTP 覆盖签名时间、登录、登记、刷新、注销；Node transport 与便携 JVM 覆盖路由、凭据与代次策略。原生响应交付与持久时间有缺口。真实 DNS/SNI/CA/3xx 和切网仍待验。见 C-06。 [平台传输](../../../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/PlatformApiTransport.kt) |
| 17 登记、租约、可信直连 | App 登记、查询、签名租约和精确 pinned v3 dialer 存在；Gateway 与 Bridge 无完整生产绑定链；App 主业务依旧由旧 AppClient 驱动。 | 真实 Gateway 的 TS HTTP 消费、App 握手与 Bridge WS 状态机分段通过；无主业务设置到 accepted scope 再读写的执行路径。缺成员与缺手机授权的安全错误分类也未贯通。见 C-05、C-07。 [App 入口](../../../../apps/mobile/src/bootstrap.ts) · [直连](../../../../apps/mobile/src/transport/platform-business.ts) |
| 18 单账号、安装钥与换号 | 单登录凭据、刷新单飞、代次与退役标记，Android Keystore AES-GCM + `noBackupFilesDir`/AtomicFile。 | 15min access 与 lease 独立、30d absolute 不延长、30s 同 ID 回复恢复/重启失效及离线退出、部分写删故障已有通过的分层证据。实装同 host A→B 全业务状态退役、安装钥丢失、冷启动边界缺证据，且静态存在持久转换缺口。见 C-08。 [账号回归](../../../../apps/mobile/test/platform-account.test.mjs) |
| 19 原生通知、inbox、Headless | 持久 action envelope、退役先落标记、receiver/inbox 检查和服务启动判定。 | JVM 49 个政策检查和 JS 局部回归通过。实际通知来源、生效的 scope、晚到动作与后台二次校验未接通。无 PendingIntent/锁屏/杀进程真机证据。见 C-09。 [原生通知](../../../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/CetusNotifications.kt) |
| 20 同环境独享闭环 | 隔离测试分别覆盖中央、Bridge 和 App 子链。 | 缺平台正式登记/审核到已证明绑定、原域初始独享、App 真实业务读写、离线/续期/L1 撤销、同 host 换号及原生退役的同链证据。见第 6 节。 | **未通过验收** |

工作项 14–19 均因相应实现问题未通过。初始独享通过所需的能力范围按 C 阶段核定，共享及双向转换的 D 功能另行验收。

## 4. 问题与可验证整改标准

P1 阻断相应工程能力及生产；P2 为明确的较小功能缺口。除标注回归已执行外，下面证据为调用链判定，复核标准使用隔离主体、可控时钟、故障依赖和记录副作用次数的宿主。遇到持久异常或无权主体，验收观察项包括拒绝发生在 ready、内容发布和持久副作用之前。

### C-01 · P1 · v3 已接受连接未持续约束完整主体与截止时间（14、15）

在本轮已跑的握手测试旁对照 offer 使用的绑定、hello 缓存和 ready 后重检输入。`Principal`/重检不携带有效租约、登录绝对截止和绑定证书截止，重检没有重新解析当前完整绑定及协调代次。offer 的局部绑定匹配以设备坐标为主，hello 使用缓存绑定。已接受连接可能超过本机应执行的有效期，或继续使用已变化的绑定。v3 对握手 JSON 先做普通解析，重复成员也缺少握手边界的明确拒绝。违反 A 的绑定、到期与 challenge/握手边界。定位 [握手:203](../../../../packages/dsh-mobile-bridge/src/platform-handshake.ts#L203)、[准入:211](../../../../packages/dsh-mobile-bridge/src/platform-admission.ts#L211)、[传输:423](../../../../packages/dsh-mobile-bridge/src/transport.ts#L423)。

复核应覆盖 offer 与 hello 间和 ready 后的绑定/key/epoch 变更，以及 lease、login absolute、policy、keyset、trusted time 分别到期。使用隔离 signer 与时钟验证到期点零宽限、缺能力/错 scope/错登记/挑战重用拒绝、无业务内容或 ready、合法旧 peer 留存。匹配 account/registration/device/key/binding/host/epoch 与已验证权限水位，握手严格解码，长期连接须使用实时授权及截止。

### C-02 · P1 · `applied` ACK 先于完整宿主权威提交，响应终结条件不足（15）

本轮重跑现有重启用例。该用例在中心回应丢失断点明确断言本机操作 `applied`、`policy === null`、`controlCursor === 0`，恢复后才装策略。Bridge 的 mode 判断由布尔 provider 导出，Gateway 接受 ACK 后才构造真正的 mode/owner 快照。直接 ACK 路径未做与调和路径同等的原始 ACK 匹配。终结逻辑在必需快照缺失或校验没有可安装结果时也推进 cursor 并清理待对账。违反 A05-07 和 B 原 ID／cursor／摘要绑定。中心已收 ACK 无法证明本地已施行该模式。定位 [操作和 ACK 终结](../../../../packages/dsh-mobile-bridge/src/platform-control.ts#L333)、[重启断点](../../../../packages/dsh-mobile-bridge/test/platform-control.test.mjs#L459)、[中心应用](../../../../packages/gateway/src/platform-control.ts#L744)。

复核应在所有 ACK 发送前断言本机目标 mode/owner、policy/ACL 修订、代次/撤销、操作结果、审计 outbox 与相应水位已在同一次权威提交内对业务可验证。收取 ACK 响应和对账时绑定原 delivery、ACK 与签名快照。必需结果缺失或冲突须保留待对账、保持围栏、重启原 ID 查询。独立撤销在未知模式旁可推进，较高完整策略不可被迟到 ACK 回滚。blocked/failed 终态无自动副作用重做，unknown 不用新 ID 派发。

### C-03 · P1 · 业务发布门与宿主副作用、真实 stop/drain/flush 未统一（15）

交叉检查 dispatch、读出口及 shutdown 顺序。会话创建与重排会先等待宿主查询，再进入写入口。transport 的前后重检保护部分响应，无法撤回已进入 controller 的副作用。prompt 等业务缺贯穿持久写入的取消/围栏。ready/连接交接与异步发布也需要同一代次复检。`Bridge.stop()` 与 `PlatformPlane.stop()` 释放服务或清定时器，未见正式宿主全域先关门、等待已准入工作、最后 flush/close 的调用链。违反 A05-04/05/09。定位 [dispatch:1214](../../../../packages/dsh-mobile-bridge/src/bridge.ts#L1214)、[响应围栏](../../../../packages/dsh-mobile-bridge/src/transport.ts#L537)、[停止入口](../../../../packages/dsh-mobile-bridge/src/bridge.ts#L2000)、[Plane 停止](../../../../packages/dsh-mobile-bridge/src/platform-plane.ts#L426)。

复核记录异步前置查询、排队、已放行未 flush、旧 handle、晚到回调以及停机各断点。验证重新检查发生在不可逆操作前、在途写可中止或可证据化收敛，且旧回调无法发布。生产组合按 stop→drain→flush/close 顺序逐步验证，暂挂底层 close/flush 时仍须保持拒绝。对跨进程与配置恢复使用可校验持久代次。

### C-04 · P1 · Bridge 权威故障、可信时间、签名寿命与换钥集成未满足契约（14、15）

现有测试已验证快照 rename 后故障造成见证不一致时，重载拒绝。但 `mutate` 抛错后当前进程仍能读旧 state，未建立持续 unavailable 栅栏，限制性写入失败后旧许可可能继续可用。trust 的 halt 依赖落盘。时间采样的水位与已消费时间挑战没有形成耐久发布边界。轮换客户端未使用 Gateway 顺序版本接口，跳版、同版本内容变化及回退未完整闭合。签名寿命记录在 lease 路径可见，policy/revocation 未见对等记录。违反 A 可信时间、轮换及持久化拒绝条件。定位 [authority:475](../../../../packages/dsh-mobile-bridge/src/platform-authority.ts#L475)、[trust:206](../../../../packages/dsh-mobile-bridge/src/platform-trust.ts#L206)、[Plane 时间与轮换](../../../../packages/dsh-mobile-bridge/src/platform-plane.ts#L248)、[签名验证](../../../../packages/dsh-mobile-bridge/src/platform-control.ts#L555)、[中心顺序版本](../../../../packages/gateway/src/platform-api.ts#L140)。

复核独立注入 rename 前/后、见证写入、目录刷盘失败与服务重启，要求故障立即阻断已有和新业务、无假 ACK，且不确定写入须按原结果调和。验证时间挑战与高水位先提交后消费，wall/boot 回退不得恢复已过期权威。验证逐版轮换、同版内容一致性、永久 kid 身份及各对象签名寿命跨重启留存。

### C-05 · P1 · 生产 provider 未接入，部分 v3 能力仍读旧授权（15、17）

在实际 Bridge 构造点追踪 provider 与业务依赖。生产明确未装 provider，fixture 仅提供验证钩子与绑定解析。旧授权 ledger 仍进入通知、interaction/schedule、预览/附件及反向工具，而 v3 接受路径沿用宿主 capability 集。首钥、登记与密钥证明没有提供原持久域 catalog、全部写者或业务授权链。现有默认阻断已独立复跑。违反 A05-01～12 与新旧信任隔离。定位 [生产构造](../../../../packages/dsh-mobile-bridge/src/bridge.ts#L1015)、[旧业务消费者](../../../../packages/dsh-mobile-bridge/src/bridge.ts#L526)、[能力发布](../../../../packages/dsh-mobile-bridge/src/transport.ts#L517)、[无能力回归](../../../../packages/gateway/test/platform-http.test.mjs#L325)。

复核要求实际运行组合提供可验证的 provider、持久域身份、catalog 水位、参加者、代次与失效；登记审核后取得实例认证的 binding/地址/SPKI/host key。所有启用 v3 方法在旧 store 为空时核验实际 owner 行为，变更旧记录不改变 v3 权限；按 A05 分项复验，未围栏或缺真实依赖的能力不发布。初始独享成功后仍保持 shared/双向转换关闭，直到相应证据齐备。

### C-06 · P1 · App 可信时间未落盘仍发布，原生退役检查未覆盖完整响应（16）

账户同步路径遇到时间状态写入失败继续设置可信 anchor，且采样滚动 floor 在内存更新，恢复读取容忍部分坏时间记录。Android 传输在注册 call 前后分别存在代次检查窗口，取消仅针对已登记 calls，读完 body 到返回缺最后一道原生检查。原生带有超时和 body 上限，JS 代次检查仍需作为第二道门。违反 A 时间先持久化与平台 transport 代次边界。定位 [时间同步:739](../../../../apps/mobile/src/agent/platform-account.ts#L739)、[时间恢复:580](../../../../apps/mobile/src/agent/platform-account.ts#L580)、[原生请求:82](../../../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/PlatformApiTransport.kt#L82)、[JS 接线:529](../../../../apps/mobile/src/native/index.ts#L529)。

复核注入时间存储写入失败、旧记录或 future schema、切网与退役跟 socket 注册或响应 body 读取竞争，验证无可信时间、权限或旧代次响应发布。用真实设备补第 6 节传输矩阵。

### C-07 · P1 · App 主业务没有平台可信绑定/租约直连消费者（17）

从实际设置、bootstrap 到业务 store 追踪。UI 停在等待可信绑定。单独 v3 dialer 未被生产实例调用，主业务 AppClient、文件和通知依赖未切至已接受的平台 scope；平台 scope 索引未见生产写入链。违反 C17 真实 App 消费与旧配对隔离。定位 [设置:130](../../../../apps/mobile/src/ui/codex/PlatformAccountCard.tsx#L130)、[bootstrap:188](../../../../apps/mobile/src/bootstrap.ts#L188)、[直连适配](../../../../apps/mobile/src/transport/platform-business.ts)。

复核从正常 UI 启动登记审核，解析可信绑定，获取签名租约，经严格 pin 的 v3 进入业务。通过列表/历史、一次业务写及文件/通知证明统一使用 accepted scope。老配对资料不得使平台业务 ready 或触发 fallback。

### C-08 · P1 · App 单账号退役与安全存储事务边界不完整（18）

沿登录/刷新/换号/冷启动对照 `await` 边界。刷新单飞没有覆盖整个账号生命周期。换号的退役标记与新凭据提交不是一个持久状态转移；旧会话删除失败时恢复路径需保持围栏。到期或 mismatch hydrate 清理也没有统一调用原生退役。刷新关联检查缺原 `loginSessionId` 等精确约束。加上 C-07 的未接线，当前无法证明同 host A→B 的业务隔离。定位 [hydrate:441](../../../../apps/mobile/src/agent/platform-account.ts#L441)、[刷新:867](../../../../apps/mobile/src/agent/platform-account.ts#L867)、[退役:1122](../../../../apps/mobile/src/agent/platform-account.ts#L1122)、[安全存储](../../../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/PlatformSecureStore.kt)。

复核在每个存储转移边界注入写删失败、重复退出与刷新/再登录竞争、进程终止、钥丢失。验证只允许当前账号和轮换身份恢复；退出中故障可恢复且旧 scope 被挡；同 host 的旧连接、请求、草稿、阅读位置、文件/内容缓存及绑定索引不复用。保留安装钥时 B 独立登记并审批，丢钥后旧批准不可继承。L1 退出不误伤 L2，离线只报告本地退役和远端未确认，Bridge 按传播或到期关闭旧授权。

### C-09 · P1 · 原生 scope 来源、通知动作与实际 Headless 生命周期未闭合（19）

核对真实 `show`、receive/drain、JS 路由与服务启动。原生持久标记已配置平台 transport，但 active scope bind 没有生产 JS 调用方，合法平台通知与后台会因缺 scope 被拒。存在已保存 scope 时，原生展示路径从当前环境给无来源标签的输入补 scope，JS 最终仍走 legacy 路由，旧任务可能跨 scope 归属。Headless 判定可依赖同 boot 持久 tuple 和预设的当前凭据/用户存在性判断，实际 JS task 为空处理。违反 C19 的动作来源、持久退役与冷启动契约。定位 [通知展示:75](../../../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/CetusNotifications.kt#L75)、[原生 bind:689](../../../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/DshMobileNativeModule.kt#L689)、[后台服务:107](../../../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/CetusBackgroundService.kt#L107)、[JS 路由:328](../../../../apps/mobile/src/native/notification-runtime.ts#L328)、[Headless 注册](../../../../apps/mobile/index.ts#L6)。

复核真实 scope 从 accepted producer 生成并贯穿 intent、持久 inbox、receiver、JS/Headless 直到动作前最后一层校验。真机验证旧 PendingIntent、通知回复/审批、退出中崩溃、同 boot 杀进程和跨 boot、锁屏及晚到事件。原生退役写入失败时必须继续阻断连接/读凭据/执行业务，且重启可以恢复完成退役，不能以 JS 清理或通知消失判定成功。

### C-10 · P2 · 缺成员与缺手机授权尚未提供可用区分（17）

检查 App 状态映射和租约失败路径。通用拒绝状态无法指导用户分别找成员授权或手机授权。按 C17 要求核验安全的端到端错误分类，每种状态独立表达且不给无权限主体附带其他账号或宿主信息。定位 [状态映射](../../../../apps/mobile/src/contracts/platform-status.ts)、[设置入口](../../../../apps/mobile/src/ui/codex/PlatformAccountCard.tsx)。

## 5. 独立复跑与覆盖边界

### 命令与结果

均从仓库根执行。Node 测试默认子进程在本机受限环境报 `Error: spawn EPERM`，以下改用 Node 单进程模式和继承输出。App 测试文件间使用独立 Node 进程以隔离 ESM mock loader，未改断言或跳过规则。

| 命令 | 本轮结果 |
| --- | --- |
| `pnpm typecheck:bridge`、`pnpm typecheck:app`、`pnpm typecheck:gateway` | 全部通过。 |
| `node --test --test-isolation=none packages/mobile-protocol/test/*.test.mjs` | 132 通过。 |
| `node --test --test-isolation=none packages/dsh-mobile-bridge/test/*.test.mjs` | 501 通过。 |
| `node --test --test-isolation=none packages/gateway/test/*.test.mjs` | 122 通过、2 个既有符号链接测试因 Windows 权限跳过。 |
| `Get-ChildItem apps/mobile/test -Filter *.test.mjs`，每文件独立执行 `node --test --test-isolation=none --test-reporter=dot <file>` | 137 文件零失败。所有 App 文件放同一进程的尝试失败，观察到 mock loader 污染（例如 `Symbol(plugin.fragment)` 对 `Symbol(react.fragment)`）。单文件方案消除了该现象。既有头像源图片缺失提示使身份比对没有执行。 |
| `node --test --test-isolation=none apps/mobile/test/platform-*.test.mjs` | 81 通过，包含真实 B HTTP App 消费。 |
| `pwsh -File apps/mobile/modules/dsh-mobile-native/scripts/test-platform.ps1`、`pwsh -File apps/mobile/modules/dsh-mobile-native/scripts/test-platform-notification.ps1`（本轮用 PowerShell `&` 直接调用） | 12 个 transport、49 个 notification policy JVM 检查通过。覆盖便携 Kotlin 策略。 |
| `node node_modules/typescript/bin/tsc -p packages/<模块>/tsconfig.build.json --outDir <隔离 .tmp 输出>`，对输出与工作区 `lib` 全集比对 SHA-256 | Protocol 58、Bridge 88、Gateway 52 个文件。各模块均零差异、零多余，未覆盖写回生成的步骤。 |
| `pnpm docs:check`、`git diff --check` | 前者的 Node 子进程报 `spawnSync git EPERM`。将 Git 的同参数清单重定向到临时文件，再运行仓库检查器的 `checkDocuments` 和归档目标检查，118 份 Markdown、1589 个本地链接、零错误。`git diff --check` 通过，未跟踪报告另用 `git diff --no-index --check -- NUL <报告>` 检查，只有换行格式提示。 |

实施阶段 Android Release Kotlin 编译与 JS-only 导出记录单列。后者写出代码资源但进程未正常退出。本轮没有重跑 Release Gradle、JS-only 导出和 APK 构建。签名与安装、真机执行、Mac Serve 均无本轮结果。Bridge 快照的耐久边界为文件 fsync、同目录原子 rename、尽力 fsync 父目录，见证另写。Windows 未验证目录项断电持久化。快照与见证一起回退的情形超出本方案检测范围。隔离测试覆盖进程重载与部分写入时序，缺物理断电证据。 [耐久实现](../../../../packages/dsh-mobile-bridge/src/platform-authority.ts#L162) · [实施记录](phase-c-evidence.md)

### 业务入口与控制竞争

| 入口或竞争 | 已验与待验边界 |
| --- | --- |
| 列表、搜索、分页、workspace 汇总、历史/follow | 检查通用请求/响应 gate、list/page、search、subscribe、history 和 push 路径。现有测试有缓存与旧代次隔离，缺所有主体走 v3 实际读和退役时晚到 push 的完整矩阵。 |
| pending、审批、答题、prompt/cancel、queue、Goal、创建/分叉/重排、命令与调度 | 检查 dispatcher 到各宿主适配器。已有审批、队列、权限与迟到结果回归。需要以真实写入计数观察 pre-dispatch、已入队、返回后到 flush 的边界，覆盖桌面/CLI/恢复任务和插件操作。 |
| 附件、文件、资源、预览与下载 | 本轮旧能力回归含慢读、排队与转换后的发布检查。v3 使用实时平台绑定而且完全脱离旧 store 的证据不足。 |
| 通知 live/replay、宿主工具及反向回调 | 检查通知订阅、pending push、工具声明与反向设备结果。旧能力有 binding/代次测试。缺同一 v3 scope 的订阅回放、反向任务回执、旧通知/native inbox 与持久副作用的实际矩阵。 |
| 真实 Bridge 控制客户端 | Gateway HTTP/SQLite、实际 Bridge authority、真实签名，临时目录。覆盖提交后 ACK、中心已收但响应丢失重启原 ID 调和、登录撤销及无 provider 保持阻断。用例实例提供 fixture 能力，尚未证明原域持久的 mode/ACL 提交。 |
| B-01 模式在途 + logout/grant 撤销/host 或 owner 停用；unknown + 独立撤销；unknown + 更高完整快照；迟到 ACK | 本轮重跑 Gateway B 回归，已覆盖这几类中心侧裁决及队头限制。真实 Bridge 集成覆盖部分撤销与恢复，未独立跑齐整组跨端竞争。C-02、C-03 给出必须在真实 Bridge authority 与宿主协调接通后验证的断点。B 的结论以第 8 节为准。 |

交叉搜索过 Bridge 全部业务 switch、反向工具与独立消息出口。验收矩阵还应将正常 owner、普通非 owner、管理员非 owner、错登记/绑定和撤销后主体横贯上述入口，核对零内容与零副作用。当前仅在门/适配器层覆盖部分组合。 [Bridge 业务入口](../../../../packages/dsh-mobile-bridge/src/bridge.ts#L1089) · [中心竞争回归](../../../../packages/gateway/test/platform-control.test.mjs#L174)

## 6. A-04、A-05 与真实闭环

**A-04 开放。** Android 源码走嵌入 Tailnet 的 socket 工厂，分离平台 API 与 pinned Bridge 业务规则。JVM/Node 证据覆盖精确 origin、凭据路由、3xx 拒绝、取消与超时，WS 夹具验证 v3 协商与失败 peer 不替换现有连接。最小环境复验需要获准的 Mac Serve 和预置测试 Android。验证 My Tailnet DNS、正确/错误 SNI 和 hostname、系统 CA 信任与拒绝、任一 3xx 不跟随且第二 origin 零凭据、切网触发 generation 失效、取消/超时、锁屏/冷启动，以及 v3 pin 错误和精确路径。记录设备、APK、Tailnet 与 Serve 版本、两端脱敏结果。 [A 验收](phase-a-review.md) · [Android 传输](../../../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/PlatformApiTransport.kt#L184)

**A-05 分项均开放。** DSH `0.2.2-rc.1` 同原 JSONL 根上，普通 Context 在实验门内仍能 create/fork 后 flush，且无对应操作账本。该反例来自既有宿主材料，本轮核对其边界，未重做真实宿主探针。既有库存并集仅证明样本范围。本轮 Bridge/Gateway 回归新增独立信心集中在无能力阻断、局部撤销与本机快照恢复。 [C 宿主证据](phase-c-evidence.md#L39) · [A05 条件](phase-a-route-review.md#L85)

| 条件 | 当前证据、关闭条件与影响 |
| --- | --- |
| A05-01 持久域与参与者 | 普通 Context 同根仍可写的历史反例。需证明 canonical 原物理根、home/profile/embed、进程及所有失联或未知参与者拒绝策略。阻断初始转换。 |
| A05-02 权威 catalog | 可见列表/库存并集欠缺完整性和原子性。需从原域提供历史、隐藏、归档、无 cwd、桌面/live、pending 与历史操作的同围栏单调水位，坏/未来/不可读项显式阻断。阻断确认 owner 覆盖集合。 |
| A05-03 启动与有效组合 | 实际生产缺 provider。需复验同包 base/Web/CLI/后台和配置恢复组合，缺失、重复、overlay、加载失败及 HMR 都关闭准入。阻断生产接入。 |
| A05-04 入口准入 | Bridge RPC 有门，原宿主 controller/agent/store/resume/seed 的全入口门未验证。需同一持久代次覆盖这些真实入口与 prepared 旧引用。阻断可信写入。 |
| A05-05 全部写者 | 历史反例和静态均欠开放句柄、自动事件与返回后 flush、导入迁移、归档与跨进程证据。需在原域冻结后验证无未登记迟到写，冻结持续至权威提交。阻断完整 catalog。 |
| A05-06 原操作关联 | 控制 ledger 有原 ID，未证明实际会话 create/fork 的 actor＋规范输入/摘要＋单次派发＋实际 ID。需覆盖原结果未知、失败携 ID、异 ID 和旧对象，保持 quarantine 原位调和。阻断可信归属。 |
| A05-07 权威提交与 ACK | 文件快照验证局部字段落盘与恢复。目标 mode/owner、ACL 等随 C-02 未闭合。需证明单权威提交和先提交后发布/ACK。阻断生产 mode。 |
| A05-08 模式并发撤销 | 中心竞争测试与 Bridge 撤销 overlay 有局部证据。还需实时宿主提交代次和完整跨端竞争矩阵，安全撤销不得等模式锁。阻断启用和模式转换。 |
| A05-09 失效与代次 | 只有局部 stop/dispose 与辅助流程。需正式依赖失效时立即关门、耐久 block、真实 drain/flush/close，复挂或晚到引用不可越过。阻断 lifecycle。 |
| A05-10 恢复与 CAS | 快照/见证异常拒绝及原 ID 恢复有局部测试。需覆盖原域恢复入口、持久 block、可信调和、代次 CAS、整套回退的处置。阻断事故恢复可用性。 |
| A05-11 故障及真实耐久 | 写入故障和部分进程重载已验。需对目标文件系统、掉电/目录耐久、ACK 丢失及宿主持久写入做真实边界验证。阻断耐久承诺。 |
| A05-12 正式组合证据 | 协议夹具、隔离 HTTP、历史实验各有覆盖。需对预定部署的版本、provider identity、真实原根、参与者和冷启动留档。阻断生产验收。 |

C20 最小复验顺序。先关闭工程阻断并备齐上述环境与 provider。用测试平台用户登录，完成手机登记/审核、成员/手机授权和正式初始独享确认。核对本机耐久结果，获取租约并由正常 App UI 走 pinned v3 直连、完成真实业务读写。断开中心验证离线截止、恢复联网续期，精确撤销 L1 并验证 L2 可用。在同 host 换至已重新审批的账号 B，验证旧业务与缓存退役。最后验证锁屏、强制结束进程和冷启动，旧 PendingIntent、inbox 和 Headless 均无法访问新 scope。记录同一套测试主体、operationId、策略与本机提交水位。隔离协议客户端、loopback、JS 导出、Release APK、真机和 Mac Serve 分别留证。 [C20 原验收顺序](../unified-platform-user-permissions.md#L473)

## 7. D 隔离研发交接

- 可消费共享签名与严格类型、B 原 operationId 查询/调和、真实本地 HTTP 路径，以及 C 的 `Principal`、准入/发布门和 `DurableAuthorityStore` 作为隔离测试接口。`blocked`、`failed` 为终态，`unknown` 只查询/调和原 ID。按 C-01～C-09 修订后的持续主体及提交保证才能作为生产前提。 [C 契约与交接](phase-c-contracts.md) · [实施交接](phase-c-evidence.md)
- 生产门保持关闭。初始独享需通过 C 阻断项整改、A-04 和 A05-01～12 实际依赖验收以及 C20 同环境闭环。`shared` 与双向转换要求各自的 D 阶段业务证据和完整 ACL/库存、水位与撤销保证。测试签名、临时 loopback、布尔能力或特权 CLI 开关只能用于隔离测试。
- 后续按原 C 编号追加整改复核、对应工作区基线和新增回归，保留本次首次结论。
