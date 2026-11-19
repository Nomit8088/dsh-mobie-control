# 当前安全与权限模型

状态：当前维护；依据当前源码。线协议字段见[协议](protocol.md)，宿主带版本事实见[实现事实](implementation-facts.md)。早期 JWT / Cloudflare / 推送设想保留在[历史草案](../archive/design/security-v1-draft.md)。

## 平台控制面和消费者（隔离验证）

平台 API 使用 Mac mini Tailnet Serve HTTPS，并以系统 CA 和主机名校验建立信任。独享业务直连使用独立的 bridge SPKI pin 和宿主实例证明。平台控制面约束逐登录撤销、绝对到期、用途与受众、原操作对账和提交后 ACK。已接受的 v3 连接在每个业务请求与内容发布前重验完整授权（binding、证书截止、租约与登录绝对期限、当前策略），模式 `applied` 只有在本机 authority 一次 fsync 提交持久化中心签名提案后才 ACK；`/business-leases` 的结构化 `reason` 不区分未知宿主与缺成员。阶段 C 实现了消费端和本机围栏，生产模式、绑定及业务准入继续受 A-04/A-05 门控。阶段 B 和 C 的边界及证据见[阶段 B 安全边界](../gateway/plans/unified-platform-user-permissions/phase-b-contracts.md)和[阶段 C 实施证据](../gateway/plans/unified-platform-user-permissions/phase-c-evidence.md)。

阶段 D 的隔离共享要求当前实例授权和会话 ACL 同时有效。只有 owner 能修改共享。管理员可查看有限的未分配元数据并提交首次分配，访问内容仍须具备自己的业务授权。短回执绑定原操作、会话、owner、目标集合和预期修订，Bridge 原子提交 ACL、一次性 nonce、结果和审计。移除收件人后，Bridge 和 App 按会话退役该收件人的在途结果、订阅、通知和相关读取状态。已派发而结果未知的操作只以原 `operationId` 查证。生产共享与模式转换仍受 A-05 门控。见[阶段 D 契约](../gateway/plans/unified-platform-user-permissions/phase-d-contracts.md)。

下文的 host-local 安全模型适用于未配置平台的实例。

## 身份与连接

- 手机生成 Ed25519 设备身份；主机签发绑定证书。二维码携带主机公钥、TLS SPKI 指纹与一次性配对信息。
- 业务只允许经内嵌 tailnet 连接 bridge，固定该主机 SPKI，并使用 mobile/v2 主机/设备 V2 签名；唯一 transport 为 `tailnet`，authMode 为 `host-local`。
- bridge 握手与逐请求检查设备、绑定、签名、证书期限、吊销和严格相等的 authEpoch；异步完成后再次核对原连接与授权，防止迟到 ready/结果。
- 本地授权与网络 ACL 分别执行；不同手机使用独立 binding，只有证明同 binding 的重连才能替换旧连接。新端清除旧业务绑定及远端控制来源权限，旧二维码、证书、LAN/relay 路径不导入，保留本地助手与 DSH 内容。见[兼容规则](compatibility.md)。
- 每台电脑的 bridge 数据目录有一个本地确认的实例 owner。配对码在签发时冻结 `accountId` 与 `policyRevision`；hello 和之后的发布都再核对绑定、设备、epoch、证书和这个账号。客户端或网络传来的账号声明没有授权效力。v1/v2 授权库不原位升级，必须备份后换新目录并重新配对。源码：[账号权威](../../packages/dsh-mobile-bridge/src/account-authority.ts)。
- 设备长期配对不依赖 DSH 浏览器 owner cookie；内部 owner 客户端只用于 bridge 对接宿主事件。

源码：[bridge 鉴权](../../packages/dsh-mobile-bridge/src/auth.ts)、[配对](../../packages/dsh-mobile-bridge/src/pairing.ts)、[App 证书校验](../../apps/mobile/src/protocol/certificate.ts)。

## App 内嵌网络原型

当前开发原型将用户态 Tailscale 放在现有 pinned HTTPS/WSS 下方，不注册系统 VPN。网络授权与 bridge 业务绑定分别校验；节点就绪不等于获得会话、文件或手机操作权限。网络身份仅存 App 私有 `noBackupFilesDir`，与设备私钥和配对记录分开；暂停持久化，退出停止写入后清理本机网络状态，保留业务绑定，不声称控制面节点已被删除。

原生独立 SOCKS 监听 loopback，采用每次运行随机认证，仅允许 tailnet TCP，禁止 LocalAPI、公共/LAN 目标、UDP 与出口节点。MagicDNS 只从 SDK 当前网络图解析，用户态 TCP 不回退系统拨号；OkHttp 继续校验真实主机 SPKI。代理凭据及 Android 接口事实不进入 JS，SDK 原始日志、标准路由日志和 logtail 上传关闭；登录 URL 只经校验后短暂交给系统浏览器，不写诊断或通用日志。

原生收到请求时捕获操作修订，并在排队后、路由解析后与结果发布前复核；暂停、退出、重新登录或节点退役会取消旧 HTTP/WSS 和连接池，旧工作不能借新节点派发。已发送但结果未知的业务不自动重放。该边界经离线真实 TLS/WSS 回归，网页授权、Android 生命周期及 Clash 组合仍需设备验收。构建、范围和源码入口见 [App 开发](../app/development.md#应用内-tailscale-网络原型)。

## APK 分发服务

默认分发进程的 HTTPS 只允许 `GET /health` 和 `GET/HEAD /v1/updates/apk/*`；本机 Bearer 管理仅能读状态、审计与旧分发库存。旧分发写路由返回 410。平台进程经受信 HTTPS origin 提供 Cookie 会话，管理员写操作同时检查当前角色、Origin 和 CSRF。可选独立 HTTPS 分发监听器只公开健康和更新读取。业务入口在 Bridge，它重验当前平台授权和本机策略。

首次加载旧 SQLite 时，新代码事务删除 hosts/devices/bindings/device_sessions/join_codes 和旧中继审计，保留 gateway_id、APK 发布清单原文/账本和更新审计，标记 distribution_schema=1。仅清理 dataDir 下 worker.credential 及其 .tmp 普通文件，不递归或跟随软链；保留 admin.token、gateway.cert/key 和 updates。升级前备份一致数据库与发布目录；该开发迁移不表示线上已执行。源码：[Server](../../packages/gateway/src/server.ts)、[数据库](../../packages/gateway/src/db.ts)、[更新管理](../../packages/gateway/src/update-admin.ts)。

## 手机控制 v2

手机统一权限服务是本地助手和配对电脑共同的最终执行权威。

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

聊天正文缓存仅驻留 App 进程内存，按电脑、绑定、宿主启动实例及会话隔离，有界 LRU 淘汰，撤销、忘记电脑或销毁 store 时清理，不进入安全存储或诊断包。缓存预览不会复活旧流式回答；旧订阅帧和迟到历史分页不能写回当前会话。已有会话的权限可由 operator 在运行中通过 DSH 官方命令修改；完全权限仍需界面确认，确认后重新校验电脑/绑定/连接代次/会话和配置状态，不因运行中放开而绕过身份授权。

bridge 的持久 JSON 包含主机私钥、TLS 材料及绑定信息；POSIX 权限与 Windows 用户目录 ACL 是实际存储边界。Gateway 数据目录含 SQLite/WAL、TLS 私钥与管理凭据，部署时限制目录权限并一致备份；备份步骤见[网关运维](../gateway/operations.md)。

主机交付物通过 `sessionId + seq + index` 寻址，App 对工作区外或未知位置先确认；它与模型访问手机文件的授权是两个方向的流程。日志不应写入私钥、令牌、配对码或会话正文；历史 `.tmp` 文件可能包含实测数据，不进入发布包。

交付物扩展的 `file/resource` 只接受声明坐标和受限相对路径：HTML/Markdown 根文件目录及子目录中的指定类型可读，拒绝上级目录、绝对路径、协议、特殊编码和符号链接越界。`file/preview` 在原文件读授权后调用宿主 Office 转换；缓存按连接/绑定/源版本/转换 generation 隔离，逐窗口和转换发布前复核授权、证书、epoch、操作生命周期与源版本，取消/断连释放。原文件工作区外确认同样先于任何资源或转换读取。接口和限额集中在[文件协议](protocol.md#511-交付物文件读取s16主机手机字节通道)。

App 离线 WebView 的资源发现阶段仅解析 DOM，随机 nonce 校验清单；完成后用新的实例渲染，不挂原生消息处理器。交互 HTML 只授予脚本沙箱权限，不授予同源或手机能力；SVG 只进入图片上下文。所有查看器禁外网、外部导航和任意本地文件访问，正文不进入凭据/手机工具桥。查看器的 DOM/Worker 内存预算不等于进程硬隔离配额，真实 Android 内存和生命周期需设备验收。

历史消息图片采用独立可选 `session/attachment`，以会话持久 SHA-256 图片引用寻址；宿主先证明该会话引用图片，bridge 再校验媒体类型、大小、像素、canonical base64 与摘要。拒绝上传句柄和任意路径，不将内容转入 prompt。缓存按连接、设备、绑定、代次、会话及图片 ID 隔离，短时缓存入口承接宿主的引用证明；每个窗口在派发及异步完成后复核绑定、operator、证书、epoch和连接身份，断连或停止清理缓存并拒绝迟到结果。宿主当前一次返回完整图像，bridge 的分片只约束出站帧；全局并发与缓存预算见[协议 §5.10.5](protocol.md#5105-历史消息图片读取可选-sessionattachment)。

## 会话目标管理

目标管理沿用设备绑定、吊销及连接代次检查，`session/goal/update` 额外要求 operator 身份。App 的按钮只提交显式用户操作，并带上目标 ID/revision；bridge 通过本地 Goal 服务做 CAS，不从模型文本伪造用户消息，不在冲突后自动重放。暂停和清除只影响自动继续，不调用取消回合或删除会话历史；恢复受宿主阶段与轮数预算限制。

持久 phase 和进程内 activation 分开读取，断线或读取失败不假定目标已暂停或消失。旧宿主仅显示只读投影，不以“停止当前回合”代替暂停目标。契约见[协议 §5.14](protocol.md)。

## 定时计划与可信插件交互

计划读写沿用当前绑定、证书、authEpoch及实际连接校验，写入额外要求 operator；异步完成后再次校验，旧连接结果不进入新电脑范围。手机只管理已有计划，所有变更带原 session/id、完整规则记录和状态做 CAS，冲突不覆盖。立即运行在原会话投递，可能启动模型及工具；accepted 和 history 仅证明 durable inbox 接收。Host 扩展先持久预留 requestId 才尝试投递，unknown 保留去重且不自动另起 ID，不以“结果未知”当作未发生；删除计划不撤回已排队消息。安装和数据迁移边界见[兼容说明](compatibility.md#第三阶段计划管理与插件交互)。

`mobileInteractions` 只供可信宿主插件注册 handler，bridge 为已注册卡片签发 viewId/token 租约并绑定设备、实际 transport、会话及注册生命周期，actionId 必须属于该注册定义；工具结果 metadata、模型文字或自报 pluginId 不授予执行权。bridge 在读/调用前后核对 operator、会话可见性与原 Agent 身份；不把隐藏、空白、子代理或归档会话当成可操作对象。字段使用文本、单/多选和确认的闭合 schema，required confirm 必须为 true；不执行 URL、命令或下发的 JavaScript。

租约 60 秒且单次消费，handler 最多等待 3 秒；相同 requestId/参数可复用原进程内结果，不承诺崩溃后 exactly-once。取消、断连、过期或插件卸载退役租约并发出 AbortSignal，但无法回滚可信插件已执行的副作用，provider 仍须落实自身授权与幂等。unknown 无效果且不自动重投。App 效果只在原始点击 3 秒内、同电脑/配对/连接/聊天路由且前台时应用；填入还需原 draftRevision，用户编辑后不回填，不自动发送。原生复制再次核对原期限、前台和 Activity 焦点，旧 APK 缺接线时拒绝，过期结果不能通过续租或刷新延长原点击。

协议与预算集中在[计划管理](protocol.md#516-已有定时计划管理)和[插件交互](protocol.md#517-可信插件交互)。这些边界有源码和自动化入口，当前运行中 Host 扩展未安装；没有本阶段截图或真实设备安全验收结论。

## 通知与后台操作边界

消息提醒和后台连接的设置按 `hostId + bindingId` 隔离、默认关闭；启用通信不授予手机资源权限。忘记电脑、配对替换及吊销后，旧来源的通知、快捷操作及连接必须收敛。通知点击只表达导航意图，store 在切换前后核对有效配对，不能让旧通知命中新绑定。

通知按钮经原生操作队列交给同一业务运行时，再核对原始请求、有效期、资源和最新权威状态。快捷允许仅限内容可完整核对的短命令审批，或资源已选择、无差异且不含删除的当前手机任务；系统权限、无障碍及资源选择仍需系统界面。拒绝/回答沿用现有仲裁与 ControlService，不创建长期授权，不在断线或结果未知时自动重放。回答受理不等于持久结算，其他端已处理时旧按钮失效。

原生控制提示在屏幕观察/操作期间显示并提供本地停止，停止先使执行上下文失效，随后同步任务状态；派发和结果释放继续执行现有来源/generation 检查。通知权限、通知渠道、后台服务和控制权限分别检查，不能用前台服务绕过锁屏或资源授权。

本期使用 Android 系统通知及进程存活期连接，没有把消息交给 MiPush 或其他厂商。每台电脑可以关闭通知预览：关闭后标题、正文和快捷按钮都换成通用文案，避免在正文不可见时点按审批。锁屏使用的 publicVersion 始终只显示“Cetus / 有一条新通知”。未关闭预览时，通知栏仍可能展示电脑名称、命令摘要、问题和手机资源摘要。服务不能保证被系统回收后送达，原生提示和快捷操作的锁屏/ROM 行为仍需设备验收。

## 本地诊断导出

诊断使用结构化固定枚举与数字/布尔白名单，最多 200 条进程内事件及 128 KiB JSON。连接、RPC、本地/远端控制、通知和生命周期仅提供阶段、计数和核验元数据；不导出任意日志、错误正文、电脑名称、身份/会话/任务标识、地址、凭据、输入、观察节点、截图或模型历史。各来源超时或不可用分别表达，不以空结果冒充成功。

当前诊断只记录 `tailnet` 业务路径，不保留旧 LAN/relay 回退分支；schema 2 保留 0–86400000 ms 的整数耗时。连接耗时和匹配 pong 的往返均由本地时钟计算，异常间隔不发布；不使用远端错误正文或远端时间差。原生网络来源只提供可用/本应用被阻断布尔值，不读取地址、SSID 或运营商；网络身份仅在原生内部用于淘汰旧回调。未观察到/API 不支持时省略，不冒充未阻断。原生导出独立支持 schema 2，旧 schema 1 导出器明确不可用；不增加模型工具或网络探测，不根据该读数重放或恢复操作。

用户先生成摘要，再主动打开 Android `ACTION_CREATE_DOCUMENT` 选择保存位置；原生独立校验 schema 和字节预算后重新编码，只写系统返回的单个 document URI，不保存持久 URI 授权或内部临时文件，不返回路径，不自动上传。用户选择的 DocumentsUI 提供者可能自行同步文件，保存位置由用户选择。导出、取消、失败和不可用分别表达。诊断入口属于手机用户界面，未注册为模型工具或远端控制方法。

ROM 向导只提供导航和实际系统读数，不推断无法查询的厂商开关，不创建来源授权或自动启用后台；设置页打开不代表权限授予。系统返回刷新失败时清除旧成功状态。

## 文字草稿、阅读位置与对话导出

文字草稿在独立 Keystore 保护的安全存储命名空间按电脑/绑定/工作区/会话隔离；保存文字、附件存在标记及阻止重复创建的状态，限制 30 份、单份 32768 字符及总量 256 KiB，不保存附件 URI、字节、上传 ID、发送 requestId 或待执行操作。新建派发前必须先持久提交创建保护，重启不能自动创建或重发；保护记录不自动淘汰。阅读位置使用另一个命名空间，只保存最多 64 会话/128 KiB 的消息标识、序号、展开及跟随状态，不复制正文。解除绑定清理精确范围，进程内拒绝旧页面迟到写入。

系统语音识别仅由聊天页点击发起，Android 单独申请麦克风权限，不转为任何模型或配对来源的录音授权。系统识别提供者可能联网处理音频；App 不创建音频文件或后台录音服务，结果只在原范围/输入修订仍有效时填入草稿，并由用户检查后发送。仅同一次权限请求允许跨系统权限弹窗的暂时 pause，授权结果等待前台恢复；Activity stop/destroy、取消、切换、编辑和发送退役请求，识别开始前再复核前台与锁屏，迟到授权或识别结果不进入新草稿；旧 APK 缺少权限门控入口或无识别服务明确不可用。首次授权及 ROM 生命周期需设备验收。

对话导出与白名单诊断分开：用户检查完整 Markdown 预览后才能保存，导出的是已加载的用户/助手正文，正文仍可能包含隐私或凭据，不承诺内容自动脱敏。不加入会话标题/标识、电脑信息、工具参数/结果、思考、附件及临时流式内容。最多 1000 条/512 KiB，超限拒绝；单次预览只允许一次保存，取消后需重新预览。Android 系统选择器只授权一个目标 URI；原生不缓存、不保存持久授权、不返回路径或上传。DocumentsUI 提供者可能自行同步用户选择的文件。此入口不注册为模型工具或远端控制方法。

工具结果中的 `dsh-mobile/view` 或 `dsh-go/view` 只渲染文本、状态、键值和列表，限制 8192 字节、40 个节点和 6 层。按钮、图片、链接及未知结构整张丢弃并回退原文，不执行插件代码。

## APK 更新

更新源独立保存 HTTPS origin 与 SPKI，可从唯一可确认的旧源仅提取公开 URL/pin，不迁移业务凭据；详见[迁移规则](compatibility.md#mobilev2-不兼容升级)。

更新清单由发布者的离线 Ed25519 私钥签名，公钥编译进 App。Gateway 只持有校验公钥，核对签名、有效期、文件名、版本和字节摘要，并检查 APK 的 ZIP 结构及 AndroidManifest.xml 条目。Android 构建工具和系统继续承担 APK 签名、二进制 manifest 及覆盖安装检查。匿名下载只从当前 live 目录描述符选择公开对象，撤回后不接收对应新下载。版本目录进程独占存储根和写入权限，核实异常按原操作 ID 及 live 摘要处理。

源码：[更新协议](../../packages/mobile-protocol/src/update.ts)、[离线发布工具](../../tools/release/publish.mjs)、[版本目录](../../packages/gateway/src/platform-release.ts)、[App 更新逻辑](../../apps/mobile/src/update/logic.ts)。

当前设备/ROM 验收、推送和网络迁移状态统一见[现状与待办](feature-matrix.md)。
