# 模块兼容与依赖规则

状态：当前维护。版本命令见[独立发布规范](../releases.md)。

## 平台业务的兼容边界

公网平台需要支持系统网络平台 HTTPS、按次入网的新 APK，以及识别同一公网 origin 的 Gateway 与 Bridge。旧 Serve 世代需用新 authority/见证初始化，重新登记授权；APK 分发源 SPKI 和现有 DSH 项目、会话内容分别维护。

[平台契约](../gateway/plans/unified-platform-user-permissions/phase-a-contracts.md)使用独立的 `mobile/v3` 帧解析与精确路径。启用须同时满足 `account/context/v2`、`platform/lease/v1`、`session/access/v1`，在 ready、supersede 与业务快照前拒绝缺失能力的客户端，且需通过新平台授权建立绑定。控制面 `applied` ACK 确认中心投递的完整签名策略提案（宿主先本机持久提交）；与在途模式交叉的限制性控制以各自更高 `policyRevision` 到达，消费端不得把缺失限制当作已生效而放行，也不得在同修订重签不同提案。`/business-leases` 的 `reason` 为新增可选字段，旧客户端忽略即可。未配置平台的实例继续使用 host-local `mobile/v2`。已配置平台的实例封闭旧业务入口，生产 v3 也须等到 A-04/A-05 关闭。见[阶段 C 消费端契约](../gateway/plans/unified-platform-user-permissions/phase-c-contracts.md)。DSH `0.2.2-rc.1` 的安装 controller/query 及正式 provider/JSONL/idle Agent 隔离探针结果见[证据](../gateway/plans/unified-platform-user-permissions/phase-a-evidence.md)。controller/query 的 Agent 为夹具；新增 provider 正向路径为实际 AgentRegistry/Loop/ProjectionRegistry，llm/tools/systemPrompt 为 idle stubs。两种证据不混用，不能扩展成整个兼容范围、当前进程内存产物或模式转换可用证明。

阶段 D 共享会话沿用 `mobile/v3` 的既有握手能力位，并受协商方法白名单及当前会话 ACL 限制。共享写入需要 `bop_` 业务 `operationId`，失权会发送 `session/access/revoked` 并退役该会话。v2 方法表不能用于判断共享模式是否支持相同功能。旧 authority 可载入当前读取器，但旧会话在共享模式下需要可信清单及归属记录才能发布，旧目录或现有固定 owner 认领也不会自动取得共享资格。阶段 D 的测试能力仅供隔离验证，生产共享和转换仍等 A-05。见[阶段 D 契约](../gateway/plans/unified-platform-user-permissions/phase-d-contracts.md)。

## 版本上报和分发切换

手机安装版本通过账号当前设备钥和访问会话证明，Bridge 与 DSH 版本来自绑定主机钥的注册。旧消费者仍能登记和用既有协议接入，缺少安装报告显示未上报。报告只进入版本库存，业务仍需独立授权。管理员写入需要当前平台账号。App 清单与公开下载路径沿用既有签名协议，切换时按实测比较 HTTPS origin、证书 SPKI、签名、公示构建号及响应字节。见[网关切换手册](../gateway/operations.md)与[更新协议](protocol.md#apk-更新分发)。

## 四种版本各自表示什么

| 版本 | 真相来源 | 用途 |
| --- | --- | --- |
| 产品版本 | 三个产品各自的 package.json；App 同步 app.json 与 fallback | 发布、tag、运行时展示 |
| Android versionCode | App app.json | 安装升级顺序；每次新的 APK 发布单调递增 |
| 共享包版本 | [protocol package](../../packages/mobile-protocol/package.json) | 内部 workspace 依赖，目前为 0.0.0，不作为三个产品的统一发布号 |
| 线协议 / 扩展能力 | [协议常量](../../packages/mobile-protocol/src/constants.ts)及 [device-control 类型](../../packages/mobile-protocol/src/device-control.ts) | 握手协商 `mobile/v2`、可选 caps 与 `device-control/v2` |

产品 tag 指向整个仓库的精确 commit，因此同时固定该次发布使用的共享协议源码、lockfile 和构建脚本；不要求为内部 protocol 另外创建产品 tag。

## mobile/v2 不兼容升级

当前开发源码统一使用 `mobile/v2`、`tailnet`、`host-local`，只接受 `/mobile/v2` 与 `dshmobile://pair/v2?`，签名统一 `DSHMOBILE-*-V2`。拒绝旧协议、QR、绑定证书、gu/gp、公共/LAN 端点；不提供旧 Gateway 业务兼容、授权导入或回退。手机控制能力仍名为 `device-control/v2`，APK 清单仍为 `dshmobile/update-apk/v1`，两者不代表保留旧业务协议。

bridge-state.json 升为 schema 2，清空旧 devices/bindings/pairings/deviceGrants，保留 host/tls/hostBootCount/manualOrders；成功写盘后再发布有效内存状态。App 在 client、控制服务和通知初始化前清除旧电脑、绑定、传输偏好、旧草稿/阅读位置、交付物缓存及远端来源手机授权，重新扫码建立信任。本地助手及本地来源的任务/资源/设置、模型账户和 DSH 会话/项目保留；新配对不自动重放旧未知操作。Gateway 迁移只保留分发身份/更新账本/更新审计及已有 TLS/admin/updates，删除旧认证表与 worker credential，详见[网关运维](../gateway/operations.md)。本次未操作线上或已安装手机的数据。

App 新电脑、草稿和阅读位置使用 dsh-mobile/tailnet/v2/ 命名空间；control-authority/v2 的 schemaVersion=2 清除 host 来源和其授权/任务/请求/续接/操作/审计/租约，原生撤销远端 task。迁移标记最后提交，任一步失败中止启动并在下次重试，绝不导入未知效果或重放操作。

APK 更新独立保存 HTTPS origin 与 43 位 base64url SPKI；仅从当前旧电脑或唯一合法旧源提取公开 origin/pin（wss 转 https），多源不猜，绝不迁移业务凭据。用户可在更新卡片独立填写，URL 不得有路径、query、fragment 或 userinfo。此例外仅保留分发配置，不恢复旧业务绑定。

产品版本为 App 0.6.5 / vc18、bridge 0.2.0、Gateway/protocol 0.0.0；新 App 与 bridge 必须配套构建、升级并重新配对，历史 APK 与新版 bridge 不互通。0.6.5 已发布到更新通道但未安装，运行中 bridge/Gateway 与生产数据迁移未执行。S2 使用者账号与全业务权限隔离仍是规划。

下文的可选能力缺失/旧新端降级只适用于同一业务 major 内的扩展，或明确日期的历史发布记录；不允许跨 mobile/v1/v2 连接。

## 宿主兼容

bridge 声明 DSH `>=0.2.1-rc.2 <0.3.0`。已记录的事实基线为 `0.2.1-rc.2`，声明范围不等于逐版本均已实测。升级 DSH 时先复核[实现事实](implementation-facts.md)，再验证会话、owner 事件、问题回答、工具注册及图片路由。

可选服务按运行时能力开放：工作区、队列更新、控制清单和手机控制等缺失时，App 应展示不可用或只读状态。对缺失字段的解释遵守协议，不能用“空”替代“未知”。

目标管理使用新增的 `session/goal/get`（含运行时 activation）与 `session/goal/update` 独立能力。两者只在宿主本地 `goals` 服务具备相应方法时公布；旧 bridge 不影响聊天和 `goal` 投影只读展示，旧扁平目标因缺少完整 CAS 引用仅可查看。`goal` 的持久 phase 不等于当前进程已启用自动继续，重连后需重新读取 activation，不能从 active 猜测 armed。

首期通知新增可选 `notification/subscribe`，客户端只有在电脑广告能力后才订阅 `notification/event`；bridge 仅向显式订阅且协商该能力的连接发送新帧，旧 App 不会被动收到未知类型。新 App 连接旧 bridge 时，完成提醒显示不支持，已有审批、提问及聊天保持可用。通知恢复使用独立的 `hostBootId + seq` 游标，旧游标、越界及重启均静默建立新基线，不把历史补偿当作新提醒。字段与示例集中在[协议 §5.15](protocol.md)。

多电脑后台连接是 App 的可选编排能力，不改变单个 `hostId + bindingId` 只有一条业务连接的规则；主连接与通知客户端应交接所有权，不能依赖相互 supersede 保活。原生服务、通知与控制提示需要新 APK；源码或 JS 导出不表示旧安装包已具有该能力。首期不依赖小米服务，不包含超级岛和厂商独立推送，目标 Android/ROM 的设备验收另记。

交付物扩展使用独立可选 `file/resource` 与 `file/preview`：前者要求可用文件服务，后者另要求宿主 `officeToPdf.convert` 和转换代次。新 App 连接旧 bridge 时，单文件查看器仍可使用；关联资源与 Office 转换明确提示降级。旧 App 继续使用原 `file` 接口，不会收到新的推送帧。新接口要求稳定源版本，版本不可用时拒绝扩展，原文件下载保持原语义。新增 WebView 依赖需要新 APK；电脑升级不会改变已安装 App。接口集中在[文件协议](protocol.md#511-交付物文件读取s16主机手机字节通道)。

历史消息图片读取新增独立可选 `session/attachment`；仅在实际宿主具备 `sessionController.attachment` 时公布，并要求客户端协商。与附件上传能力、交付物 `file` 能力独立；新版 App 连接旧 bridge 或缺方法宿主时保留图片占位和文字，不调用上传接口、不猜测路径。旧 App 不调用新方法，不受影响。当前核对了本机 DSH 的实际类型与实现，未宣称整个 engines 范围实测；DTO、摘要、窗口及资源预算统一见[协议 §5.10.5](protocol.md#5105-历史消息图片读取可选-sessionattachment)。已构建源码和测试不等于安装宿主或真机链路已验收。

## 第三阶段计划管理与插件交互

当前配套源码为 App `0.6.5` / Android versionCode `18`、bridge `0.2.0`；App 已构建并发布到更新通道，bridge 未替换运行中插件，手机未安装。新增接口均为[可选能力](protocol.md#516-已有定时计划管理)：`schedule/read`、`schedule/history`、`schedule/update`、`schedule/delete`、`schedule/pause`、`schedule/resume`、`schedule/run` 与 `plugin/interactions/v1`。客户端只使用 challenge 提供、hello 请求且 hello_ok 接受的交集；缺能力时本地拒绝相应方法，不影响旧聊天，也不向旧 App 推送新帧。

未扩展的 DSH `0.2.1-rc.2` 可按实际方法提供计划列表/详情、投递历史及启用计划的完整记录 CAS 编辑；paused 状态、真正暂停/恢复、立即运行和带记录/状态 CAS 的删除需要[仓库 Host 扩展](../../tools/host-extensions/schedule-v1/README.md)。它锁定该实际版本及源哈希，不能推广为整个 engines 范围；目前只应用受控副本，运行中宿主未安装。bridge 不用旧删除接口或新建会话模拟缺失能力。扩展新增原 domain 持久字段，回滚需按工具说明成套恢复代码与数据，不能仅恢复旧代码或丢弃 unknown 去重账本。

插件交互依赖 bridge 提供 `mobileInteractions` 及可信 provider 主动注册，和既有只读工具 metadata 独立；旧 bridge 不显示可调用交互，旧 App 继续只读展示。App 表单/生命周期隔离需新 App，原生剪贴板接线需新 APK；Host 副本及协议测试不等于当前宿主已重载或 Android 设备已验收，本阶段没有截图或设备实测结论。

## 变更与升级范围

2026-11-04 的语音草稿输入需要包含 SpeechRecognizer 接线、录音权限及服务查询的新 APK；旧 APK 上可选原生方法缺失时明确不可用，已有文字输入保持可用。系统识别服务可联网，不承诺离线识别或全部 ROM/语种支持。

单个手机任务暂停/继续使用既有 `paused_user`、`waiting_continuation`、generation 和一次性凭据，不新增线协议方法或 capability。App 本地助手与手机管理页需新 App；配对电脑的完整暂停/续接还需新版 bridge 处理暂停代次、内容失效和旧回调。旧 bridge 不能保证续接，应更新后重新建立任务，不自动重放旧工具调用；新 bridge 连接没有该入口的旧 App 仍按既有任务流程执行。任务暂停不延长 TTL，不保证断线或进程死亡后恢复；全局暂停仍为终止已有任务。

2026-10-30 的第二阶段增强仅涉及 App 及其原生模块：诊断包本地保存、ROM 向导和屏幕出站脱敏不新增 bridge/Gateway 方法或 capability。新增原生诊断和厂商导航方法按实际存在性接线；旧 APK 保留既有功能，导出不可用或导航回退。屏幕脱敏需要新 APK 才生效，既有手机内容和已保存的宿主历史不会被追溯清理；动作后观察沿用现有可扩展 result，仍支持纯文字和无图降级。安装、设备验收与网关投递分别执行；0.5.4 / versionCode 9 为对应发布。

2026-10-30 的第一阶段增强只需更新 App：远端聊天展示合并和 RPC 本地队列/时限不改变帧格式；手机动作核验复用既有 `effect`、`verification` 与可扩展的受限 `result`。新 App/新原生模块可在动作结果返回已登记的新无图观察，旧 APK 缺该结果时继续显式 `ui.observe`。本次不新增 capability、方法、必需字段或产品版本；原生核验需构建新 APK，JS 导出和 Kotlin 编译均不等于已安装或通过设备验收。动作派发后旧观察失效，调用者应使用返回的新观察或重新观察；既有幂等查账和不重放未知副作用的规则继续生效。

2026-10-29 的空白会话修复分为两个可独立升级的行为：新版 App 将“新建”改为本地草稿、首次发送才创建，不新增 RPC；新版 bridge 在列表/搜索/分页/工作区计数中统一隐藏宿主明确的 `blank: true`。旧 App 连接新版 bridge 时仍可按创建返回的 ID 直接打开空会话；新版 App 连接旧 bridge 时延迟创建有效，但旧的历史空白行仍可能显示。两端更新才完整生效。

创建接口仍非幂等，App 取得 ID 后继续复用，响应丢失则保留结果未知状态，不根据列表差集猜测身份、不普通重试创建；用户可明确确认保留潜在空记录并另开新草稿。本地草稿及未知创建记录仅在当前 store 进程内保存，不宣称跨进程创建幂等或自动对账。

| 改动 | 版本与检查范围 |
| --- | --- |
| 仅 App UI、品牌或原生修复 | App 独立版本；App 类型/测试/JS导出，原生改动重建 APK 并做设备验证 |
| 仅 DSH 宿主适配或插件配置 | bridge 独立版本；协议与bridge测试、构建、目标 DSH 联调 |
| 仅网关运维或分发实现 | Gateway 独立版本；网关测试/构建，确认分发数据库迁移与更新激活行为 |
| 新增可选 RPC / 字段 | 更新共享协议；验证三端；消费者按 caps 开放；只给需要发布的产品升版本 |
| 修改必需字段、现有语义或签名上下文 | 按破坏性变更处理；设计版本协商/迁移，再决定相关产品升级，不直接覆盖旧语义 |
| Android 更新公钥 / APK 签名密钥 | 专门迁移计划；验证旧安装包、更新清单和系统覆盖安装兼容性 |

保持 `workspace:*` 并不证明旧安装包兼容。共享协议变更后需同时跑 protocol、bridge、App、Gateway 测试，并验证旧 major 明确拒绝、同 major 能力组合与可选降级。

## 构建与发布记录

构建 bridge / Gateway / App 前先构建 protocol；包入口使用 `lib` 的产品必须交付本次构建产物。当前仓库跟踪 protocol / bridge / Gateway 的 `lib`，源码变更应把相应产物一起纳入版本提交。

每个产品 release 的验证记录应注明：tag、commit、产品版本、Android versionCode（如适用）、Node/DSH/Android 版本、共享协议变更、必要同伴版本、产物摘要与实测范围。现有源码版本基线不是“所有组合已兼容”的矩阵。
