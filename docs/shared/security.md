# 当前安全与权限模型

状态：当前维护；依据当前源码。线协议字段见[协议](protocol.md)，宿主带版本事实见[实现事实](implementation-facts.md)。早期 JWT / Cloudflare / 推送设想保留在[历史草案](../archive/design/security-v1-draft.md)。

## 身份与连接

- 手机生成 Ed25519 设备身份；主机签发绑定证书。二维码携带主机公钥、TLS SPKI 指纹与一次性配对信息。
- LAN 固定主机 SPKI；relay 固定 Gateway SPKI。relay 内部仍执行 bridge challenge/hello 和绑定校验。
- bridge 握手检查设备、绑定、签名和证书期限；逐请求复核设备、绑定的吊销状态、`authEpoch` 及适用的连接授权租约。
- 设备长期配对不依赖 DSH 浏览器 owner cookie；内部 owner 客户端只用于 bridge 对接宿主事件。

源码：[bridge 鉴权](../../packages/dsh-mobile-bridge/src/auth.ts)、[配对](../../packages/dsh-mobile-bridge/src/pairing.ts)、[App 证书校验](../../apps/mobile/src/protocol/certificate.ts)。

## Gateway 准入与吊销

Gateway 使用设备签名挑战取得 session token，服务端保存 token 哈希；当前 token 是服务端有状态 session，不能套用旧方案的 JWT/refresh 结论。设备、绑定、授权版本和吊销状态存入单个 SQLite 数据库。

主机 uplink 使用 worker credential 等接入信息；同步完成前不作为可连接的在线主机。替换 uplink、超时或授权复查失败会影响对应中继链路。管理 HTTP 吊销路径联动当前在线路由；CLI 的直接数据库操作与在线断链有区别，见[运维指南](../gateway/operations.md)。

公开 HTTPS/WSS 默认 8443；管理 HTTP 默认只监听 `127.0.0.1:8444`，要求 Bearer。有效 admin token 和 worker credential 正常重启复用；更换凭据需同步更新调用方。

**中继信任边界**：当前 Gateway 可读取和转发会话内容。TLS 保护每段连接，尚未实现帧级 E2EE。默认会话转发不写成会话历史；数据库保存身份、绑定、session、审计与更新发布元数据。

源码：[session 路由](../../packages/gateway/src/routes.ts)、[数据表](../../packages/gateway/src/db.ts)、[链路管理](../../packages/gateway/src/router.ts)、[凭据](../../packages/gateway/src/credentials.ts)。

## 手机控制 v2

手机统一权限服务是本地助手和配对电脑共同的最终执行权威。

- 配对身份、系统权限、资源选择与动作授权分别判断；配对本身不授予手机文件或应用访问权。
- 来源策略按本地助手或 `hostId + bindingId` 隔离，资源以真实选择的 app / file / directory 标识引用。
- read/create/modify/rename/move/delete 和 observe/act 分开授权，删除单独决定。
- 系统权限状态与来源资源授权分开展示。授权界面按来源、资源列表和详情逐级配置；查询应用或选择文件不自动授权，任务临时范围不因打开详情而转为长期范围。
- Android 权限能否再次申请依据系统/Expo 的实际状态；已授予或不再可申请时显式进入设置，返回后重新核对，不把页面跳转当作授权成功。
- 逻辑任务绑定 owner/origin、generation、策略版本、连接及 UI 租约；授权等待通过一次性凭据续接。多电脑并发时，原生控制按真实 transport handle 与来源绑定校验，不能根据最近打开的 socket 推断控制来源。
- 停止、撤销、断线和新目标会使旧执行上下文失效；已经派发但未核实的操作记录为 `unknown`，不自动重放。
- 原生共同观察出口在内容释放前进行同步有界脱敏，含动作后无图观察；密码/验证码控件和校验有效的号码文字遮罩，截图敏感区域编码前覆盖。扫描预算独立于输出节点预算，缺子节点、超限或映射不明确时保守文字遮罩/无图降级。内部核验与指纹不使用脱敏后的文本；此规则不具备 OCR 或完整 DLP 保证。
- 原生操作账本在副作用前记录 dispatched；结果与截图内容释放时再次校验上下文。
- UI 动作在最多 1500 ms 内进行有界异步核验；输入回读与前台应用核验仅表示对应检查通过，静稳或画面变化不证明业务提交完成。同一任务的 UI 步骤在核验期间互斥；旧观察及原生截图引用在动作派发时退役，新无图观察只登记到原授权来源、任务、代次和应用资源，超时不复用旧观察。已派发但未核验的动作不自动重放；撤销、锁屏、lease 或连接失效后不得释放核验时采集的内容。

完整视觉路径需要 Android 11 / API 30+；多资料、遮挡、未知窗口等边界见[原生状态](../../apps/mobile/modules/dsh-mobile-native/CONTROL-V2.md)。当前严格提交模式采用人工接管，尚无通用的已验证最终提交适配器。

源码：[ControlService](../../apps/mobile/src/device/control-service.ts)、[原生适配](../../apps/mobile/src/device/control-native.ts)、[原生 Runtime](../../apps/mobile/modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/DeviceControlRuntime.kt)。

## 文件、凭据与结果

手机 Ed25519 seed 在 Android 原生生成并由 Keystore AES-GCM 包装；这是受 Keystore 保护的软件密钥，不能等同于硬件 Ed25519 attestation。绑定元数据与设置通过安全存储持久化。

bridge 的持久 JSON 包含主机私钥、TLS 材料及绑定信息；POSIX 权限与 Windows 用户目录 ACL 是实际存储边界。Gateway 数据目录含 SQLite/WAL、TLS 私钥与管理凭据，部署时限制目录权限并一致备份；备份步骤见[网关运维](../gateway/operations.md)。

主机交付物通过 `sessionId + seq + index` 寻址，App 对工作区外或未知位置先确认；它与模型访问手机文件的授权是两个方向的流程。日志不应写入私钥、令牌、配对码或会话正文；历史 `.tmp` 文件可能包含实测数据，不进入发布包。

交付物扩展的 `file/resource` 只接受声明坐标和受限相对路径：HTML/Markdown 根文件目录及子目录中的指定类型可读，拒绝上级目录、绝对路径、协议、特殊编码和符号链接越界。`file/preview` 在原文件读授权后调用宿主 Office 转换；缓存按连接/绑定/源版本/转换 generation 隔离，逐窗口和转换发布前复核授权、证书、epoch、租约与源版本，取消/断连释放。原文件工作区外确认同样先于任何资源或转换读取。接口和限额集中在[文件协议](protocol.md#511-交付物文件读取s16主机手机字节通道)。

App 离线 WebView 的资源发现阶段仅解析 DOM，随机 nonce 校验清单；完成后用新的实例渲染，不挂原生消息处理器。交互 HTML 只授予脚本沙箱权限，不授予同源或手机能力；SVG 只进入图片上下文。所有查看器禁外网、外部导航和任意本地文件访问，正文不进入凭据/手机工具桥。查看器的 DOM/Worker 内存预算不等于进程硬隔离配额，真实 Android 内存和生命周期需设备验收。

历史消息图片采用独立可选 `session/attachment`，以会话持久 SHA-256 图片引用寻址；宿主先证明该会话引用图片，bridge 再校验媒体类型、大小、像素、canonical base64 与摘要。拒绝上传句柄和任意路径，不将内容转入 prompt。缓存按连接、设备、绑定、代次、会话及图片 ID 隔离，短时缓存入口承接宿主的引用证明；每个窗口在派发及异步完成后复核绑定、operator、证书、epoch、租约和连接身份，断连或停止清理缓存并拒绝迟到结果。宿主当前一次返回完整图像，bridge 的分片只约束出站帧；全局并发与缓存预算见[协议 §5.10.5](protocol.md#5105-历史消息图片读取可选-sessionattachment)。

## 会话目标管理

目标管理沿用设备绑定、吊销及连接代次检查，`session/goal/update` 额外要求 operator 身份。App 的按钮只提交显式用户操作，并带上目标 ID/revision；bridge 通过本地 Goal 服务做 CAS，不从模型文本伪造用户消息，不在冲突后自动重放。暂停和清除只影响自动继续，不调用取消回合或删除会话历史；恢复受宿主阶段与轮数预算限制。

持久 phase 和进程内 activation 分开读取，断线或读取失败不假定目标已暂停或消失。旧宿主仅显示只读投影，不以“停止当前回合”代替暂停目标。契约见[协议 §5.14](protocol.md)。

## 通知与后台操作边界

消息提醒和后台连接的设置按 `hostId + bindingId` 隔离、默认关闭；启用通信不授予手机资源权限。忘记电脑、配对替换及吊销后，旧来源的通知、快捷操作及连接必须收敛。通知点击只表达导航意图，store 在切换前后核对有效配对，不能让旧通知命中新绑定。

通知按钮经原生操作队列交给同一业务运行时，再核对原始请求、有效期、资源和最新权威状态。快捷允许仅限内容可完整核对的短命令审批，或资源已选择、无差异且不含删除的当前手机任务；系统权限、无障碍及资源选择仍需系统界面。拒绝/回答沿用现有仲裁与 ControlService，不创建长期授权，不在断线或结果未知时自动重放。回答受理不等于持久结算，其他端已处理时旧按钮失效。

原生控制提示在屏幕观察/操作期间显示并提供本地停止，停止先使执行上下文失效，随后同步任务状态；派发和结果释放继续执行现有来源/generation 检查。通知权限、通知渠道、后台服务和控制权限分别检查，不能用前台服务绕过锁屏或资源授权。

本期使用 Android 系统通知及进程存活期连接，没有把消息交给 MiPush 或其他厂商。系统通知可能展示电脑名称、命令摘要、问题和手机资源摘要，用户可通过 Android 通知设置限制锁屏展示；这不等于已实现 App 内独立的内容隐私开关。服务不能保证被系统回收后送达，原生提示和快捷操作的锁屏/ROM 行为仍需设备验收。

## 本地诊断导出

诊断使用结构化固定枚举与数字/布尔白名单，最多 200 条进程内事件及 128 KiB JSON。连接、RPC、本地/远端控制、通知和生命周期仅提供阶段、计数和核验元数据；不导出任意日志、错误正文、电脑名称、身份/会话/任务标识、地址、凭据、输入、观察节点、截图或模型历史。各来源超时或不可用分别表达，不以空结果冒充成功。

用户先生成摘要，再主动打开 Android `ACTION_CREATE_DOCUMENT` 选择保存位置；原生独立校验 schema 和字节预算后重新编码，只写系统返回的单个 document URI，不保存持久 URI 授权或内部临时文件，不返回路径，不自动上传。用户选择的 DocumentsUI 提供者可能自行同步文件，保存位置由用户选择。导出、取消、失败和不可用分别表达。诊断入口属于手机用户界面，未注册为模型工具或远端控制方法。

ROM 向导只提供导航和实际系统读数，不推断无法查询的厂商开关，不创建来源授权或自动启用后台；设置页打开不代表权限授予。系统返回刷新失败时清除旧成功状态。

## 文字草稿、阅读位置与对话导出

文字草稿在独立 Keystore 保护的安全存储命名空间按电脑/绑定/工作区/会话隔离；保存文字、附件存在标记及阻止重复创建的状态，限制 30 份、单份 32768 字符及总量 256 KiB，不保存附件 URI、字节、上传 ID、发送 requestId 或待执行操作。新建派发前必须先持久提交创建保护，重启不能自动创建或重发；保护记录不自动淘汰。阅读位置使用另一个命名空间，只保存最多 64 会话/128 KiB 的消息标识、序号、展开及跟随状态，不复制正文。解除绑定清理精确范围，进程内拒绝旧页面迟到写入。

对话导出与白名单诊断分开：用户检查完整 Markdown 预览后才能保存，导出的是已加载的用户/助手正文，正文仍可能包含隐私或凭据，不承诺内容自动脱敏。不加入会话标题/标识、电脑信息、工具参数/结果、思考、附件及临时流式内容。最多 1000 条/512 KiB，超限拒绝；单次预览只允许一次保存，取消后需重新预览。Android 系统选择器只授权一个目标 URI；原生不缓存、不保存持久授权、不返回路径或上传。DocumentsUI 提供者可能自行同步用户选择的文件。此入口不注册为模型工具或远端控制方法。

## APK 更新

更新清单由发布者的离线 Ed25519 私钥签名，公钥编译进 App。Gateway 只持有校验公钥，执行 stage/activate 一致性检查后分发清单及 APK；App 再校验签名、版本、有效期、摘要及下载字节。Android 覆盖安装还受 APK 签名一致性和递增 versionCode 约束。

源码：[更新协议](../../packages/mobile-protocol/src/update.ts)、[离线发布工具](../../tools/release/publish.mjs)、[网关管理](../../packages/gateway/src/update-admin.ts)、[App 更新逻辑](../../apps/mobile/src/update/logic.ts)。

当前设备/ROM 验收、推送和 E2EE 状态统一见[现状与待办](feature-matrix.md)。
