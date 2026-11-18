# 功能现状与待办

状态：当前维护；以当前仓库源码为准，2026-11-16 同步 mobile/v2 tailnet-only 开发改造。下表“已实现”表示存在代码和测试入口；具体设备、宿主和生产环境的验收必须另有对应记录。

旧 P0–P4 功能编号与阶段取舍保留在[历史功能表](../archive/design/feature-matrix.md)，不继续用旧阶段档位判断是否实现。

## 当前实现

| 能力 | 责任模块 | 当前状态 / 依据 |
| --- | --- | --- |
| tailnet TLS、mobile/v2 配对、本地绑定及吊销 | bridge + App | 已实现；[插件指南](../bridge/development.md) |
| 旧 Gateway 业务与凭据清理 | Gateway + bridge + App | 不兼容移除；需重新配对，不导入授权，保留本地助手/DSH内容与独立分发；App 0.6.5 已发布到更新通道，bridge/Gateway 未部署 |
| 电脑管理、拖拽排序与快捷列表显示偏好 | App | 已实现；[电脑管理](../app/usage.md#电脑管理)；偏好仅在本机保存，隐藏不影响配对/连接/通知；实际拖拽与重启恢复待新 APK 验收 |
| 会话创建、流式、历史分页、发送/停止 | bridge + App | 已实现；[App 使用](../app/usage.md)；正常 chunk 约 32 ms 合并展示发布，协议仍逐帧校验，切换/重同步清理旧调度；已读原始历史按电脑/绑定/宿主启动/会话作进程内有界缓存，进入先预览再订阅；历史行及工具组另有投影缓存，正常 chunk 跳过历史投影；性能收益待真机测量 |
| 客户端 RPC 排队预算、总时限及本地取消 | App | 已实现；[开发约定](../app/development.md#聊天流式发布与-rpc-预算)，有界等待队列与派发阶段错误元数据，不改变线协议、不撤销远端副作用 |
| 本地新会话草稿、首次发送创建与历史空白过滤 | App + bridge | 已实现；[草稿生命周期](../app/development.md)、[列表口径](protocol.md)；两端需更新，真机/实际宿主验收另做 |
| 文字草稿跨返回/重启恢复与创建保护 | App | 已实现；[草稿生命周期](../app/development.md#本地会话草稿)；文字加密隔离保存，附件重选，不自动发送；进程突然结束可能丢失尚未写入的编辑，真机重启待验收 |
| 聊天阅读锚点、工具组展开恢复与新消息入口 | App | 已实现；[阅读与内容复用](../app/development.md#阅读位置与内容复用)；自动恢复最多三页、失效位置提示，恢复到行而非像素；Android 长列表待验收 |
| 系统语音填入聊天草稿 | App | 已实现；[语音使用](../app/usage.md#系统语音输入)；配置行麦克风展开面板，开始时申请录音权限；同次权限弹窗恢复前台后继续，真正后台/取消/切换/编辑隔离，结果不自动发送；需新 APK，服务与 ROM 待验收 |
| 只读工具展示卡片 | App | 已实现；只解析有界文本、状态、键值和列表，非法结构回退原文，不执行插件代码 |
| 正文引用及本地 Markdown 预览/系统保存 | App | 已实现；[使用说明](../app/usage.md#工作区与会话)；仅已加载用户/助手正文，1000 条/512 KiB，系统保存需新 APK，旧 APK 可预览；真机选择器待验收 |
| 工作区选择、分页会话列表、归档、置顶、排序 | bridge + App | 已实现；[分页记录](../archive/handoff/2026-10-26-session-list-scaling.md) |
| 跨工作区运行中 / 待审批提示 | bridge + App | 已实现；[活动记录](../archive/handoff/2026-10-26-workspace-activity.md) |
| 审批、提问与多端结果对账 | bridge + App | 已实现；回答受理和持久结算分别展示 |
| 首期系统通知、按电脑消息/后台/预览开关、通知导航与简单快捷处理 | App + bridge | 已实现；[App 使用](../app/usage.md)、[通知协议](protocol.md)；关闭预览后不保留快捷按钮，锁屏始终使用通用文案；原生及小米 15 真机待验收，不含超级岛/MiPush |
| 多电脑后台连接、断线宽限/重连、主会话本轮结束事件与去重 | App + bridge | 已实现；[架构](architecture.md)；主回合结束不等于目标完成，子代理不提醒，进程回收后无送达保证 |
| 手机观察/操作持续提示及本地停止、待授权通知 | App | 已实现；[手机控制](../app/device-control.md)；系统权限及跨 App/锁屏行为另验 |
| 屏幕出站文字与截图脱敏 | App | 已实现；[手机控制](../app/device-control.md)、[安全模型](security.md)；密码/验证码控件及校验有效的身份证、银行卡遮罩，覆盖动作后新观察；无 OCR/完整 DLP 保证，需新 APK 真机验收 |
| 本地白名单诊断包与系统另存导出 | App | 已实现；[App 开发](../app/development.md)、[使用说明](../app/usage.md)；schema 2 含受限连接tailnet路径/耗时和原生网络可用/阻断读数，缺失未知；不含标识/内容/日志，不上传；新增原生读数及保存/取消流程待新 APK 真机验收 |
| 后台设置向导与系统状态刷新 | App | 已实现；[使用说明](../app/usage.md)；小米优先、其他品牌文字路径，厂商开关保持手动核对；返回刷新与 HyperOS 跳转待真机验收 |
| 繁忙时排队 / steer、队列查看 / 编辑 / 移除 / 立即发送 | bridge + App | 已实现；[App 使用](../app/usage.md)；写操作依赖宿主 `session/queue` 能力 |
| 会话目标状态、暂停/恢复、编辑与清除 | bridge + App | 已实现；[目标协议](protocol.md)与[App 使用](../app/usage.md)；持久投影和运行时 activation 分开，缺能力只读 |
| 已有定时计划列表、搜索/状态筛选、详情、投递历史及规则编辑 | bridge + App | 已实现、环境待验收；[使用说明](../app/usage.md#定时计划)、[协议](protocol.md#516-已有定时计划管理)；历史是收件箱投递证据，不代表模型完成；不新建计划 |
| 定时计划暂停/恢复、立即运行及 CAS 删除 | Host 扩展 + bridge + App | 已实现、环境待验收；[Host 扩展](../../tools/host-extensions/schedule-v1/README.md)仅锁定 DSH 0.2.1-rc.2，当前运行中宿主未安装；原计划/会话执行，完整记录及状态 CAS，unknown 不重投 |
| 聊天可信插件表单与单次动作 | bridge + App + trusted provider | 已实现、环境待验收；[使用说明](../app/usage.md#聊天插件交互)、[协议](protocol.md#517-可信插件交互)；需主动注册，独立于只读 metadata；文字、单/多选及必填确认，租约/handler/原始点击限制，返回不自动发送；原生复制需新 APK |
| 模型、推理强度、权限及 Agent 预设选择 | bridge + App | 已实现；按宿主清单与能力开放 |
| 子代理历史、后台 job 输出与请求停止 | bridge + App | 已实现；[会话活动记录](../archive/handoff/2026-10-21-session-activity.md) |
| 图片 / 文件附件上传 | bridge + App | 已实现；[附件记录](../archive/handoff/2026-10-21-attachments.md) |
| 已发送图片缩略图/大图和文件类型卡片 | App + bridge | 已实现；[使用说明](../app/usage.md#附件与交付物)；图片经可选 `session/attachment` 有界读取及摘要校验，需新版 bridge 和新 App，实际宿主/Android 待验收 |
| 主机 present 交付物读取、缓存与预览 | bridge + App | 已实现；[App 使用](../app/usage.md)；HTML/Markdown/代码/图片/PDF/表格离线渲染，Office 经可选主机转换；Android WebView 与真实宿主转换待验收 |
| 本地助手、模型适配与账户授权流程 | App | 已实现；[本地助手与控制](../app/device-control.md)；真人账号推理与设备生命周期另验 |
| 来源隔离、ResourceIntent、手机文件和视觉控制 v2 | App + bridge | 已实现；[v2 记录](../archive/handoff/2026-10-27-phone-control-v2.md)；UI 动作有界核验和授权内新无图观察，点击/长按新增派发前最多四层合格祖先选择且不在派发后重试，详见[手机控制](../app/device-control.md)，系统/ROM 实机矩阵待验 |
| 单个手机任务暂停与原 owner 续接 | App + bridge | 已实现；[手机控制](../app/device-control.md#暂停和恢复单个任务)；手机任务页主动操作，清旧内容/请求并释放租约，续接须新观察，不延长 TTL/重放技能；远端需新版 bridge，真实模型/设备待验收 |
| 手机授权分层列表、资源详情与系统权限管理 | App | 已实现；[手机控制说明](../app/device-control.md)；真实 ROM 权限弹窗及设置返回需设备验收 |
| APK 离线签名、校验、分发、下载及安装入口 | App + Gateway | 已实现；[App 开发](../app/development.md)、[网关运维](../gateway/operations.md) |
| 开屏、深浅色、字号和减少动态效果 | App | 已实现；[视觉规范](../app/ui-style.md)；目标设备冷启动仍需回归 |

## 已实现但需环境验收

mobile/v2 改造随 0.6.5 / vc18 发布到更新通道；历史 vc17 APK 不含此改造，运行中 bridge/Gateway 与生产数据迁移未执行。帧级 E2EE、LAN/relay、Gateway 设备准入已删除；业务认证仍 bridge 本地。

| 验收项 | 归属 | 关闭条件 |
| --- | --- | --- |
| 内嵌 tailnet / 双手机 / Mac与Clash | App / bridge | 真实节点授权、正确/错误pin、暂停/退出、切网/锁屏、同binding交接与不同binding并发、跨电脑隔离；关闭更新服务器不影响业务，未知不重放 |
| 手机控制 v2 真机调用链 | App / bridge | 实际设备验证观察/动作、输入回读与目标应用核验、动画/输入法/滚动静稳及超时、新无图观察续用、ResourceIntent等待续接、撤销竞争、断线查账；覆盖目标 Android 版本和 ROM |
| 屏幕脱敏与诊断导出 | App | 真实 APK 验证密码/验证码控件、身份证/银行卡文字与截图像素一致，扫描超限/无图降级不阻断节点观察；诊断预览→系统保存→取消/失败分支、旧 APK 不可用提示；不把单元/JVM 测试当作实机结果 |
| Android 生命周期与权限 | App | Wi-Fi/蜂窝、后台/Doze、锁屏/分屏、输入法、SAF 提供者及卸载后的身份重建 |
| 首期通知与后台连接的小米 15 验收 | App / bridge | 真实 APK 验证通知/渠道权限、冷启动点击、跨电脑与延迟连接导航、快捷处理与多端竞争、长期锁屏/Doze/切网、手动暂停持久化、控制提示及本地停止；不把 JS 导出或单元测试当作已安装/实达证据 |
| APK 服务迁移及发布管理 | Gateway / App | 目标部署验证旧认证表删除、TLS/admin/签名清单/APK字节保留、旧HTTP/全部WS404、隧道上传/激活与手机更新整链路 |
| 文件预览 Android/宿主链路 | App / bridge | 新 APK 验证 WebView 静态/交互隔离、离线 PDF Worker/字体/文字层、图片缩放、表格内存、关联资源失败、跨电脑/重连/取消；实际 DSH Office 服务转换及缺字体提示；浏览器回归不能代替设备结果 |
| 会话图片与文件卡片 | App / bridge | 新 APK 与新版 bridge 验证新发送/重进会话/历史分页缩略图、断网失败重试、全屏返回、深浅主题/窄屏、跨电脑/重连隔离及长列表内存；旧 bridge 降级为元数据 |
| 最新会话队列与导航 | App / bridge | 真实宿主忙态队列、返回导航及窄屏交互验收 |
| 电脑管理拖拽与显示 | App | 新 APK 验证手柄长按、变行高/长列表边缘滚动、隐藏当前/全部电脑、重启恢复顺序与开关、首页及侧边栏只切换/重连且管理页可进详情 |
| 草稿恢复、阅读恢复与正文导出 | App | 新 APK 验证返回/强制重启/后台写入、电脑绑定与工作区隔离、创建未知跨重启阻止重复、附件重选；历史分页和工具组展开下的消息锚点、新消息入口、压缩替换后的失效提示；Markdown 完整预览、取消/保存/提供者失败和旧 APK 降级 |
| 本地草稿与首次发送 | App / bridge | 新 APK 与新版 bridge 验证连续新建返回不增加会话、首次发送及配置/订阅失败重试、在途返回/切电脑/断网和历史空白计数；仅单元与 JS 导出不代表手机已更新 |

历史报告中的 PASS、失败与 skip 仅保留为原基线证据，发布时重跑本模块检查并记录本次结果。

## 待开发 / 另行规划

| 项目 | 主责 | 前置与验收要求 |
| --- | --- | --- |
| 统一账号、设备/实例权限与会话共享 | Gateway + bridge + App + protocol | 规划；2026-11-17 确认统一管理平台、独享/共享实例、owner 指定会话共享、最长 24h 且受登录到期限制的租约与三产品版本管理；补齐 Mac mini / Tailnet HTTPS 信任、逐登录撤销、模式失败不阻塞撤销、App 单账号退役和 Web 发布对账。全新登记不迁移旧身份，契约/隔离准备后按控制面→独享→共享→完整管理分期研发，宿主/Android 真实验证持续作为实际能力启用门；共享工作区/运行环境不承诺执行沙箱，替代原一账号一 OS 实例的未来边界，见[管理平台设计](../gateway/plans/unified-platform-user-permissions.md)。账号基础提交 `3a16f2b` 已核对，并于同日按用户要求快进同步到工作树；阶段 A 另已交付[契约](../gateway/plans/unified-platform-user-permissions/phase-a-contracts.md)、共享基础与[隔离探针证据](../gateway/plans/unified-platform-user-permissions/phase-a-evidence.md)，未接入平台业务或部署；2026-11-18 用户已授权按[阶段 B 隔离准入](../gateway/plans/unified-platform-user-permissions/phase-b-entry.md)开始控制面研发，阶段 B 中心端源码与隔离集成已完成，真实 Android/Serve、完整宿主协调和 C–E 消费端待实施或验收，见[阶段 B 证据](../gateway/plans/unified-platform-user-permissions/phase-b-evidence.md) |
| 远程 NAS 与 OpenFilm 可选资料库扩展 | bridge + App + protocol | 规划；先核实 NAS 接入条件，预留实例级开关、环境检测、独立路由与目录/工程/会话关联；详细剪辑 UI 和媒体/渲染后续专项，见[技术方案](../bridge/plans/tailscale-multi-device-isolation.md) |
| MiPush / 其他厂商独立推送、小米超级岛 | App + 服务端投递适配 | 接入真实 provider、注册标识生命周期和平台服务/场景审核；首期系统通知不包含 App 进程死亡后的独立投递，通知去重和按电脑设置已实现 |
| 通用最终提交适配器 | App | 经过验证的特定应用检查点，先形成独立适配与设备矩阵 |
| 更广的附件预览、递归检索、跨提供者文件移动 | App / bridge | 独立资源预算、权限和失败语义；不能从现有通道能力推断全部支持 |
| 托盘、自启、商店上架与其他通知厂商 | 对应模块 | 独立需求与验收计划，不混入当前已实现说明 |

新增待办应附需求、依赖与可验证的完成条件；实施细节进入模块 `plans/`，完成后更新当前指南和模块 CHANGELOG。
