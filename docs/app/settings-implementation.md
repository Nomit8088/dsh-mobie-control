# Cetus 设置、电脑管理与通知技术实现方案

阶段 A 已落实到 App 源码，当前行为见[使用说明](usage.md)、[开发指南](development.md#设置账号与电脑管理)和[现状表](../shared/feature-matrix.md)。阶段 B、C 待实施，下文保留两阶段的拟议契约及第 6 节的独立缺陷记录。设计依据是已确认的 Android 设置预览，原方案源码基线为 `eb29da4`。本地交互预览位于 `tools/ui-preview/out/settings-preview.html`，目录由工具生成。

## 1. 交付范围与实施顺序

| 阶段 | 可交付结果 | 改动模块 |
| --- | --- | --- |
| A · 设置与管理页面 | 已实现侧栏、账号管理、电脑列表与详情、本机显示名和图标、设置分组。通知页复用现有原生读数和系统设置入口 | App TypeScript / React Native |
| B · 多电脑后台连接与在线提醒 | 逐台开启后台连接，系统前台服务汇总状态。已连接的电脑按当前能力和用户设置呈现本机通知 | App TypeScript、Android 原生；若旧事件无法区分实时与恢复，再补可选 Bridge / protocol 扩展 |
| C · 独立推送 | 手机业务连接断开或 App 进程被系统回收时，已接入的设备仍可收到提醒，点击后进入获授权的会话 | App Android、Bridge、Gateway、共享 protocol、相应部署配置 |

后续先验证 B 的多电脑后台连接，再独立验证 C 的推送链路。C 的手机型号、Google Play 服务可用性、推送凭据和部署覆盖范围可提前确定。交付文件无法打开是独立的 App / Bridge 缺陷，见第 6 节。

## 2. 阶段 A 现状与后续偏好

侧栏、账号、电脑列表和设置的实际操作已并入[使用说明](usage.md#侧栏账号与电脑管理)，布局和可访问性见[视觉规范](ui-style.md)，接线与存储见[开发指南](development.md#设置账号与电脑管理)。Android 通知页面提供权限、通道、本机服务状态及系统设置入口。逐台后台连接、计数和提醒偏好待阶段 B 接入。试发通知目前不可用，后续如实现，应仅通过本机通道发送独立通知，实际会话跳转继续使用有效业务事件。

### 后续偏好、归属与默认值

| 数据 | 持久归属 | 行为 |
| --- | --- | --- |
| `backgroundEnabled`、`remindersEnabled`、`reminderKinds` | 本机的 `platformId + platformOrigin + accountId + registrationId + hostId` | 新装后台连接和消息提醒均默认关闭。首次开启消息提醒预选审批和提问，回合结果按需开启。覆盖升级时保留旧版已有的在线回合提醒行为，直到用户设置该电脑的提醒偏好。独立推送须取得用户开启意图。重新登记产生新身份时按新装默认值处理 |
| 连接、订阅、投递和通知导航 | 当前登录、设备登记、业务 binding 与相应运行代次 | 运行状态从实际连接、权限和系统读数推导。退出登录、登录失效、设备撤销、主机授权撤销时退役对应身份。新登录重新核验后才恢复同一有效登记的用户偏好 |

持久数据使用版本化结构与现有本地存储适配器，校验未知版本、边界和枚举，串行更新同一电脑记录。授权状态由 Gateway / Bridge 提供，缓存及偏好只供投影。改名称或图标只写本机，Gateway 控制台管理员别名是独立数据。[Gateway 电脑列表与控制台字段](../../packages/gateway/src/platform-control.ts)

## 3. 多电脑后台连接与在线提醒

### 3.1 连接所有权与代次

当前 [业务 Store](../../apps/mobile/src/store/platform-business.ts) 的 `connect()` 先断开当前连接，[账号客户端](../../apps/mobile/src/agent/platform-account.ts) 的 `acceptScope()` 持久化单一前台 scope，切换电脑会退役旧前台分区。[Bridge transport](../../packages/dsh-mobile-bridge/src/transport.ts)只保留同一 binding 的最新 ready 连接。当前任务概览的 `readHostOverview()` 已能为其他电脑做短连接且不安装前台 scope，可用作鉴权边界参考。

1. 在 App 根生命周期引入连接协调器。对每台电脑维护独立的拨号、超时、租约期限、退避、连接代次和取消控制，同一当前登录对同一 binding 只保留一条物理 WSS，合并并发拨号。仍经现有可信时间、租约、binding、SPKI 和 `/mobile/v3` 握手校验，可复用 [业务传输](../../apps/mobile/src/transport/platform-business.ts)与 `openHost()` 的授权构建。
2. 把物理连接所有权从前台 UI 移出，区分「当前前台使用」和「后台启用」两个持有原因。进入已有后台连接的电脑，前台 Store 绑定同一 RPC，加载其会话投影；切走只释放前台订阅和状态，若后台仍持有则保留 socket。概览先复用当前 ready 连接，再考虑限时连接。处理同一 socket 上前台和后台各自需要的推送帧及代次。结束最后一个持有原因后才关闭 socket。
3. 后台线路仅执行握手、维持连接、读取必要授权和接收提醒。后台拨号不调用会重置全局代次或替换前台 scope 的前台入口。当前聊天、草稿、阅读位置和附件继续使用既有前台作用域。切换前台 scope 与真正的权限撤销分开处理，前者只清前台投影，后者令对应后台连接及通知失效。旧作用域退役钩子需审计其调用原因，避免误清后台正在使用的 binding。
4. 每台电脑的「后台长连接」控制后台持有原因。关闭该开关时，当前聊天仍可使用前台连接。若首页快捷操作只断开前台，可明确写作「断开当前前台连接」，详情独立提供关闭后台连接的入口。更换网络、租约到期、电脑离线等情况按电脑退避重试；明确失权停止重试，等待重新获权。限制后台并发拨号和重试频率，稳定连接后重置退避。禁止自动重发会话、审批、提问等业务写入。
5. `desiredEnabled` 与 `runtimeStatus` 分开。建议运行态至少包含 `off`、`connecting`、`connected`、`retrying`、`restricted`、`notAuthorized`、`unsupported`，其中 `connected` 必须来自该台电脑有效的 ready socket。系统停止或启动失败时保留用户偏好，状态明确显示「后台已停止」或受限，前台恢复时再核验。

### 3.2 Android 前台服务与本机通知

- 复用 [CetusBackgroundService](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/CetusBackgroundService.kt)、[Expo 原生模块](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/DshMobileNativeModule.kt)和 [Headless JS 入口](../../apps/mobile/index.ts)。由 App 在前台、用户明确启用且至少一台电脑符合条件时启动一个系统前台服务，常驻通知汇总实际状态；最后一台关闭、退出或失权时停止服务并释放计时器及唤醒锁。沿用 Android 启动限制和用户停止行为。冷启动重新核验身份；厂商后台限制只展示可读取状态与跳转入口。[Android 前台服务启动限制](https://developer.android.com/develop/background-work/services/fgs/restrictions-bg-start)
- 现有 [PlatformNotificationInbox](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/PlatformNotificationInbox.kt)、[CetusNotifications](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/CetusNotifications.kt)与[通知运行时](../../apps/mobile/src/native/platform-notification-runtime.ts)按一个活跃 scope/fence 设计。多电脑接线需让记录、游标、发布检查、点击和撤销各自按对应登录、登记、binding 校验。保留对旧版本持久数据的安全读取或有界清理；旧的无账号或过期通知记录不迁移为新授权。服务启动凭据来源与多 scope 通知存储均需在原生接线中覆盖。
- 使用 Android 通知及通道实际读数。Android 13+ 在用户启用提醒或试发时发起权限请求，拒绝后提供系统设置跳转。后台服务是否运行与消息能否显示分别呈现。回合结束复用现有 `notification/subscribe`，有能力的电脑才订阅；重连补收静默。审批与提问走现有 pending 权威投影，只提醒当前授权且仍可处理的新事件。若旧 Bridge 无法区分实时产生与恢复重投，加可选契约或在旧版本隐藏对应在线类型。通知点击后进入 Chat 处理，审批、回答保持现有会话结算路径。[业务通知协议](../shared/protocol.md#515-主会话回合结束通知) · [Android 通知权限](https://developer.android.com/develop/ui/compose/notifications/notification-permission)

## 4. 独立推送

独立推送面向**手机与电脑 WSS 已断开**的情况。链路由运行中的 Bridge 产生事件，Gateway 按设备投递，再由 Android 原生接收。App 业务仍经原 Tailnet WSS 读取。有 Google Play 服务且通道可达的目标机型可先接 FCM。如果需要覆盖无 Google Play 服务的机型，按目标品牌增加厂商适配器，使用同一事件和设备注册契约。强行停止、系统通知权限关闭和厂商限制分别验收及展示。[FCM Android 接入](https://firebase.google.com/docs/cloud-messaging/android/get-started) · [FCM 接收条件](https://firebase.google.com/docs/cloud-messaging/flutter/receive-messages)

### 4.1 模块职责

| 模块 | 需要新增或修改 |
| --- | --- |
| 共享 protocol | 定义可选推送能力、设备通道登记和偏好、Bridge 事件上报、投递与目标查询的严格解析。建议以 `eventId`、事件类型、时间与过期时间、来源宿主、目标所需引用、授权修订为基础。在线和独立推送共用稳定事件 ID，现有订阅游标继续用于单通道恢复 |
| Bridge | 从已有主会话 `turn/end` 观察与 pending 新事项入口提取事件。即使没有手机连接也按当前模式、宿主策略和会话 ACL 计算可收件账号或登记。宿主不能证明事件可见时停止上报该收件人。审批或提问的解决、取消和失效使未发通知失效。使用已登记宿主钥对公网 Gateway 上报，短期队列有界、有过期时间，按事件 ID 幂等重试。[Bridge 组装](../../packages/dsh-mobile-bridge/src/bridge.ts) · [回合通知服务](../../packages/dsh-mobile-bridge/src/notifications.ts) · [Pending 管理](../../packages/dsh-mobile-bridge/src/pending.ts) |
| Gateway | 在平台 API 增加由 App 设备持钥和登录证明保护的通道绑定、偏好写入、解绑和点击目标核对；增加由宿主证明保护的事件受理。独立记录有效 token、当前登录/登记归属与投递账本。投递前复核登录、设备、成员、手机授权、通知偏好、事件期限及 Bridge 提供的会话授权证据。SQLite 写入与队列恢复使用幂等键。按 provider 区分暂时失败、永久无效 token 和过期。[平台 API](../../packages/gateway/src/platform-api.ts) · [平台授权决策](../../packages/gateway/src/platform-control.ts) · [SQLite 平台存储](../../packages/gateway/src/platform-store.ts) |
| Android / App | 原生接收推送 SDK 的 token 轮换与消息事件，独立于 RN 页面运行；接收后核对本机有效登记、当前登录/通道代次、通知偏好及期限，再按事件 ID 去重。App 处理断网偏好同步、重登、卸载与失效 token。点击后以当前设备持钥查询投递目标，对目标电脑建连并复核会话或 pending，成功后再导航。原生按真实授权显示投递通道状态。 |
| 部署与运维 | Gateway 注入 provider 凭据、超时和配额配置，凭据只进服务端密钥配置；Android 构建按 provider 组装 SDK 与非机密应用配置。准备可测试的目标机型、Gateway HTTPS 环境和 Bridge。记录投递尝试、受理与失败计数，不把 provider 受理计为实际到达。 |

### 4.2 拟议接口和交付顺序

沿用同 origin 的 [平台 API](../shared/platform.md#http-与持钥证明)。新增固定路径以复用当前精确路径的持钥证明，所有写入按当前主体和请求标识幂等。具体名称随协议评审定稿。

| 拟议端点 | 请求及结果 |
| --- | --- |
| `POST /api/v1/app/push/channel` | 当前设备与登录登记或更新 provider、token、登记 ID 和通道代次。结合当前主体退役旧代次。解绑可使用同契约中的退役动作 |
| `POST /api/v1/app/push/preferences` | 当前设备提交指定电脑的提醒类型、启停、新修订。返回已应用修订和对应启用类型的不透明订阅标识，拒绝较旧修订 |
| `POST /api/v1/bridge/push/events` | 已登记宿主提交事件 ID、类型、来源引用、过期时间及短期限的收件授权证据。Gateway 幂等记录，授权证据过期时由 Bridge 按当前权限重新核验 |
| `POST /api/v1/app/push/resolve` | 当前设备提交不透明投递 ID；仅返回属于当前登录和登记、仍有效的目标电脑、会话及可选 pending 引用。之后由 App 通过业务连接校验目标 |

协议类型和校验先行。Bridge/Gateway 可先在测试环境用假 provider 验证授权、过期和重试，再接 Android 原生 SDK 验证实际送达。整个链路的结果区分「排队」「provider 受理」「系统已展示（如能观测）」「失效」；客户端按事件 ID 去重，允许安全重试网络提交。

### 4.3 事件、鉴权、去重与恢复

- 从源事件产生稳定 ID。主会话回合可基于 `hostId + sessionId + 已提交事件序号`，pending 可基于宿主当前请求 ID 加请求代次。通知 ID 和去重按当前安装/登录及电脑匹配，推送与在线同时到达只展示一次；游标续收始终静默。历史重播、修复、分叉生成的结束、子代理和已结算或过期 pending 不触发新提醒。已核对本地 DSH `0.2.2-rc.4` 的 `session/event(session,event)` 是提交后观察接口，恢复种子不会触发实时观察。实际目标 DSH 与审批、提问的 owner 仲裁行为需要联调。[宿主行为](../shared/implementation-facts.md#会话控制与事件)
- Bridge 对会话可见性是权威。Gateway 识别 Bridge 认可的收件范围，不能从主机成员关系推断共有会话 ACL；若没有新鲜的可见性证据或已知修订发生变化，丢弃或延后等待再核验。重复投递尝试同样检查授权与 pending 有效性。账号退出、设备撤销、成员或会话权限变化后，撤销仍可取消的投递和本机可见通知；已派发到 provider 的消息可能仍在途。
- 建议 provider 数据消息只带不透明的投递 ID、订阅标识和去重键，以及通道代次和短期限。原生从本机当前通道的订阅映射核对电脑及提醒类型，查不到有效映射时丢弃。默认通知文案仅提示「Cetus 有新提醒」。账号、主机、会话引用、正文、附件和审批内容留在各自的受控链路。点击使用新鲜的设备证明解析目标，核对 Gateway 投递对象，再通过 Bridge 读取当前会话或 pending。授权丢失或目标已过期时显示明确结果。跨账号或旧设备的消息直接丢弃。退出登录先持久停用本地通道，在线解绑失败时可重试回收，Gateway 侧同时依赖登录状态、设备代次和期限阻断投递。[平台持钥与租约](../shared/platform.md) · [通知和后台边界](../shared/security.md#通知与后台操作边界)
- 同步偏好写入要可重试、有修订顺序。关闭提醒立即在本机生效并异步同步到 Gateway，迟到的开启 ACK 不覆盖更新的关闭意图。开启后在 Gateway 登记和 provider 就绪之前显示「推送待同步」或「仅在线提醒」。Gateway 或 Bridge 的旧版本、独立连接模式、无受支持 provider 或配置缺失时，保持已协商的在线能力并显示独立推送不可用。新增契约作为可选能力协商。[版本兼容](../shared/compatibility.md)

## 5. 验收与交付

| 阶段 | 应通过的验收 |
| --- | --- |
| A | 已通过 App 源码检查及 Android 15 模拟器验收，结果见[现状表](../shared/feature-matrix.md#目标环境验收) |
| B | 两台开启、一台关闭；切换实际使用电脑时同 binding 只有一个 socket；任务概览不替换后台连接；关闭长连接不清前台聊天；断网和 Wi-Fi/蜂窝切换、租约更新、锁屏、系统停止服务、允许/拒绝通知权限；退登、失权、登记更换及迟到异步结果；新旧 Bridge 能力组合、断线恢复静默及 pending 结算 |
| C | WSS 断开和系统回收进程时的独立投递；在线与独立推送重复及乱序；权限撤销、换号、token 轮换、旧 token 重试、Gateway 重启与队列幂等；点击在冷启动下进入正确电脑和会话；目标过期或无权时降级；Android 强行停止后须打开 App 恢复接收；根据实际 provider 和手机型号记录结果 |

- B 运行 App 类型检查、测试、原生 JVM/Gradle 检查与 APK 构建，再用至少两台 Bridge 和一台目标 Android 验证真实链路。C 增加 Gateway/Bridge 测试与端到端投递；改共享协议时先构建 protocol，再验证三个消费模块和兼容组合。原生 APK 构建流程见 [App 开发](development.md)，模块命令及产物要求见 [仓库约定](../../AGENTS.md)。
- 实施后更新相应模块 `Unreleased`、[App 使用说明](usage.md)、[视觉规范](ui-style.md)、[功能现状](../shared/feature-matrix.md)及实际变更的协议、权限和运维说明，随后将此交接稿并入正式文档。构建、安装、发布和生产部署按各自任务验收。

## 6. 会话交付物可见但无法打开

### 6.1 复现与根因

故障发生在点击会话里的 `settings-implementation.md` 交付卡片时。App 打开「交付文件」底部面板，同时显示「没有交付文件」和「此交付物暂不可用」。这是主机 `present` 交付物，手机上传的附件使用另一条链路。[文件协议](../shared/protocol.md#511-交付物文件读取s16主机手机字节通道)

1. 会话时间线从 `deliverables/presented` 事件生成卡片，保留真实的 `seq` 和原始文件数组下标 `index`。本次会话日志中该文件的声明是 `{seq: 2381, index: 0}`，源文件位于会话工作区。[交付物事件解析](../../apps/mobile/src/chat/parse.ts)
2. App 的 `selectFile()` 要求该坐标先出现在 `file/list` 返回的缓存中，且 `inWorkspace` 为真、未标记 `absent`。首次点击会刷新列表，匹配不到就停止，`file/stat`、`file/read` 和 Markdown 查看器均未执行。[会话卡片打开逻辑](../../apps/mobile/src/screens/PlatformChatScreen.tsx) · [App 文件读取](../../apps/mobile/src/store/platform-business.ts)
3. Bridge `FileService.list()` 对宿主调用 `page({ throughSeq: 0, ... })`。DSH `0.2.2-rc.4` 的 `throughSeq` 是包含式上界，省略才表示从当前日志末尾读取。`0` 只覆盖第 `0` 条事件，Bridge 因此得到 `items: []` 与 `truncated: false`。此处影响所有经这条列表路径发现的交付格式，`.md` 和同一会话的 `.html` 都受影响。现有 Bridge 测试替身将 `throughSeq` 当下界，反向的分页语义掩盖了这处错误。[Bridge 列表与按坐标读取](../../packages/dsh-mobile-bridge/src/files.ts) · [会话分页适配](../../packages/dsh-mobile-bridge/src/sessions.ts) · [现有文件测试](../../packages/dsh-mobile-bridge/test/files.test.mjs)

已用当前会话的真实持久日志、已安装 DSH `0.2.2-rc.4` 的分页实现、现有 Bridge `SessionService` / `FileService` 及宿主本地文件服务离线回放。原查询返回 0 项；仅在试验适配器中省略列表扫描的 `throughSeq` 后，返回 `settings-implementation.md` 和 `settings-preview.html` 两项。现有 `file/stat` / `file/read` 按声明坐标可完整读出 Markdown，字节与源文件一致，`inWorkspace: true`、`kind: text`，App 已选择 `view` 模式。当前仓库的 Bridge 构建产物也包含相同的 `throughSeq: 0`。验证范围为源码和离线回放，手机 APK / 运行中的 Bridge 仍需实施后的端到端验收。[Bridge 构建产物](../../packages/dsh-mobile-bridge/lib/files.js) · [查看器格式选择](../../apps/mobile/src/preview/deliverable-view.ts)

### 6.2 修复落点与交付顺序

| 顺序 | 模块 | 实现要求 |
| --- | --- | --- |
| 1 · 恢复文件列表 | Bridge | 允许内部 `SessionService.page()` 省略 `throughSeq`，省略时也从宿主请求对象中移除该字段。`FileService.list()` 首次从宿主观测到的末尾读取，后续以当前返回最早记录的 `seq` 作排他 `beforeSeq`。保留页数和条数上限，校验游标持续前进，按实际未扫描完的范围准确标记 `truncated`。同一路径跨页面重声明时保留 `seq` 最大的条目，按最新优先使用列表条数预算。`file/stat` 的坐标精确查找继续固定 `throughSeq: target.seq` 和 `beforeSeq: target.seq + 1`，手机公开 `session/history` 保持原必填契约 |
| 2 · 让卡片按坐标打开 | App | 点击历史卡片时，直接用当前会话的 `{seq, index}` 调用 Bridge `file/stat`。文件列表继续用于浏览，也可复用已经拿到的匹配元数据，最终读取以当前 `stat` 为准。把 `fileRequest()` 中依赖列表成员的判断改为当前会话、`file` 能力、可信坐标和 `stat` 的工作区、版本及限额校验。按 `stat.name` 和 `kind` 选用现有查看器；可下载但无法预览时提供保存入口。卡片无需因为旧声明去重、列表截断或旧 Bridge 返回空列表而失效 |
| 3 · 显示实际失败阶段 | App | 文件列表保留 `truncated` 并区分「没有交付文件」和「仅列出部分交付文件」。按卡片打开时区分「源文件或声明不可用」「工作区范围未通过」「会话权限已失效」「断线」「文件版本变化」「超出预览上限」。列表的空结果与单个文件失败分别显示，保留适用的重试或下载入口。旧协议把若干 `stat` 错误压为 `absent` 时使用对应的通用提示 |

第 1 项修好后，当前 App 可从修复后的列表恢复查看最近已列出的文件。第 2 项可独立适配当前已支持 `file/stat` 的 Bridge，解决旧列表或截断场景下的卡片点击。普通 Markdown 使用现有隔离查看器和原始分片读取能力，关联图片按协商到的 `file/resource` 能力加载。两端均保留当前会话 ACL、工作区政策、文件版本、分片限额、取消与连接代次检查，手机只传声明坐标，主机从持久事件查找路径。当前托管 App 仅直接读取 `inWorkspace === true` 的源文件。修复验证用工作区内的交付物。[现有安全边界](../shared/security.md) · [查看器动作选择](../../apps/mobile/src/preview/deliverable-view.ts)

### 6.3 回归验收

- Bridge 增加能复现此故障的回归。用宿主语义模拟 `seq <= throughSeq`、`seq < beforeSeq`、省略上界取观测末尾，至少用一条 `seq > 0` 的 `.md` 交付声明验证列表结果。覆盖空会话、跨页同路径重声明、页数截断、坐标精确查找。已有文件测试的分页替身改为相同语义，避免测试继续接受 `throughSeq: 0` 作为末尾哨兵。[Bridge 文件测试](../../packages/dsh-mobile-bridge/test/files.test.mjs)
- App 回归用 `file/list` 空或截断、目标声明仍能 `file/stat` 的同一会话，点击卡片后应读取完整 `.md`，进入 `markdown` 模式。另覆盖坐标不存在、目录越界或工作区未知、源文件移动、版本变化、撤权及切换会话时迟到的读回执。读取失败应能看到具体原因。[App 文件读取测试](../../apps/mobile/test/platform-business-store.test.mjs)
- Bridge 修复后构建并核对跟踪的 `lib`，运行 Bridge 与 App 类型检查和测试。真机上用同一会话先打开原有 `.md` 卡片，再从文件列表打开 `.html`，核对完整正文、原文件保存及旧版桥接组合。记录实际加载的 Bridge 产物和 APK 版本。按实际变更更新两模块的 `Unreleased`、[App 使用说明](usage.md)及[现状表](../shared/feature-matrix.md)。
