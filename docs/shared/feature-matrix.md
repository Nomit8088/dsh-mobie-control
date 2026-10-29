# 功能现状与待办

状态：当前维护；以当前仓库源码为准，2026-10-28 补充首期通知与后台连接。下表“已实现”表示存在代码和测试入口；具体设备、宿主和生产环境的验收必须另有对应记录。

旧 P0–P4 功能编号与阶段取舍保留在[历史功能表](../archive/design/feature-matrix.md)，不继续用旧阶段档位判断是否实现。

## 当前实现

| 能力 | 责任模块 | 当前状态 / 依据 |
| --- | --- | --- |
| LAN TLS、扫码/手填配对、绑定及吊销 | bridge + App | 已实现；[插件指南](../bridge/development.md) |
| 公网中继、主机在线状态、设备 session 与授权同步 | Gateway + bridge + App | 已实现；[网关指南](../gateway/operations.md)；真机网络恢复需目标环境验收 |
| 电脑管理、拖拽排序与快捷列表显示偏好 | App | 已实现；[电脑管理](../app/usage.md#电脑管理)；偏好仅在本机保存，隐藏不影响配对/连接/通知；实际拖拽与重启恢复待新 APK 验收 |
| 会话创建、流式、历史分页、发送/停止 | bridge + App | 已实现；[App 使用](../app/usage.md) |
| 本地新会话草稿、首次发送创建与历史空白过滤 | App + bridge | 已实现；[草稿生命周期](../app/development.md)、[列表口径](protocol.md)；两端需更新，真机/实际宿主验收另做 |
| 工作区选择、分页会话列表、归档、置顶、排序 | bridge + App | 已实现；[分页记录](../archive/handoff/2026-10-26-session-list-scaling.md) |
| 跨工作区运行中 / 待审批提示 | bridge + App | 已实现；[活动记录](../archive/handoff/2026-10-26-workspace-activity.md) |
| 审批、提问与多端结果对账 | bridge + App | 已实现；回答受理和持久结算分别展示 |
| 首期系统通知、按电脑消息/后台开关、通知导航与简单快捷处理 | App + bridge；Gateway 透明路由 | 已实现；[App 使用](../app/usage.md)、[通知协议](protocol.md)；原生及小米 15 真机待验收，不含超级岛/MiPush |
| 多电脑后台连接、断线宽限/重连、主会话本轮结束事件与去重 | App + bridge | 已实现；[架构](architecture.md)；主回合结束不等于目标完成，子代理不提醒，进程回收后无送达保证 |
| 手机观察/操作持续提示及本地停止、待授权通知 | App | 已实现；[手机控制](../app/device-control.md)；系统权限及跨 App/锁屏行为另验 |
| 繁忙时排队 / steer、队列查看 / 编辑 / 移除 / 立即发送 | bridge + App | 已实现；[App 使用](../app/usage.md)；写操作依赖宿主 `session/queue` 能力 |
| 会话目标状态、暂停/恢复、编辑与清除 | bridge + App | 已实现；[目标协议](protocol.md)与[App 使用](../app/usage.md)；持久投影和运行时 activation 分开，缺能力只读 |
| 模型、推理强度、权限及 Agent 预设选择 | bridge + App | 已实现；按宿主清单与能力开放 |
| 子代理历史、后台 job 输出与请求停止 | bridge + App | 已实现；[会话活动记录](../archive/handoff/2026-10-21-session-activity.md) |
| 图片 / 文件附件上传 | bridge + App | 已实现；[附件记录](../archive/handoff/2026-10-21-attachments.md) |
| 已发送图片缩略图/大图和文件类型卡片 | App + bridge | 已实现；[使用说明](../app/usage.md#附件与交付物)；图片经可选 `session/attachment` 有界读取及摘要校验，需新版 bridge 和新 App，实际宿主/Android 待验收 |
| 主机 present 交付物读取、缓存与预览 | bridge + App | 已实现；[App 使用](../app/usage.md)；HTML/Markdown/代码/图片/PDF/表格离线渲染，Office 经可选主机转换；Android WebView 与真实宿主转换待验收 |
| 本地助手、模型适配与账户授权流程 | App | 已实现；[本地助手与控制](../app/device-control.md)；真人账号推理与设备生命周期另验 |
| 来源隔离、ResourceIntent、手机文件和视觉控制 v2 | App + bridge；Gateway 透明转发 | 已实现；[v2 记录](../archive/handoff/2026-10-27-phone-control-v2.md)；系统/ROM 实机矩阵待验 |
| 手机授权分层列表、资源详情与系统权限管理 | App | 已实现；[手机控制说明](../app/device-control.md)；真实 ROM 权限弹窗及设置返回需设备验收 |
| APK 离线签名、校验、分发、下载及安装入口 | App + Gateway | 已实现；[App 开发](../app/development.md)、[网关运维](../gateway/operations.md) |
| 开屏、深浅色、字号和减少动态效果 | App | 已实现；[视觉规范](../app/ui-style.md)；目标设备冷启动仍需回归 |

## 已实现但需环境验收

| 验收项 | 归属 | 关闭条件 |
| --- | --- | --- |
| 手机控制 v2 真机调用链 | App / bridge | 实际设备验证观察/动作、ResourceIntent等待续接、撤销竞争、断线查账；覆盖目标 Android 版本和 ROM |
| Android 生命周期与权限 | App | Wi-Fi/蜂窝、后台/Doze、锁屏/分屏、输入法、SAF 提供者及卸载后的身份重建 |
| 首期通知与后台连接的小米 15 验收 | App / bridge | 真实 APK 验证通知/渠道权限、冷启动点击、跨电脑与延迟连接导航、快捷处理与多端竞争、长期锁屏/Doze/切网、手动暂停持久化、控制提示及本地停止；不把 JS 导出或单元测试当作已安装/实达证据 |
| Gateway 网络恢复及发布管理 | Gateway / App | 目标部署验证 uplink 恢复、吊销传播、隧道上传/激活与手机更新整链路 |
| 文件预览 Android/宿主链路 | App / bridge | 新 APK 验证 WebView 静态/交互隔离、离线 PDF Worker/字体/文字层、图片缩放、表格内存、关联资源失败、跨电脑/重连/取消；实际 DSH Office 服务转换及缺字体提示；浏览器回归不能代替设备结果 |
| 会话图片与文件卡片 | App / bridge | 新 APK 与新版 bridge 验证新发送/重进会话/历史分页缩略图、断网失败重试、全屏返回、深浅主题/窄屏、跨电脑/重连隔离及长列表内存；旧 bridge 降级为元数据 |
| 最新会话队列与导航 | App / bridge | 真实宿主忙态队列、返回导航及窄屏交互验收 |
| 电脑管理拖拽与显示 | App | 新 APK 验证手柄长按、变行高/长列表边缘滚动、隐藏当前/全部电脑、重启恢复顺序与开关、首页及侧边栏只切换/重连且管理页可进详情 |
| 本地草稿与首次发送 | App / bridge | 新 APK 与新版 bridge 验证连续新建返回不增加会话、首次发送及配置/订阅失败重试、在途返回/切电脑/断网和历史空白计数；仅单元与 JS 导出不代表手机已更新 |

历史报告中的 PASS、失败与 skip 仅保留为原基线证据，发布时重跑本模块检查并记录本次结果。

## 待开发 / 另行规划

| 项目 | 主责 | 前置与验收要求 |
| --- | --- | --- |
| MiPush / 其他厂商独立推送、小米超级岛 | App + 服务端投递适配 | 接入真实 provider、注册标识生命周期和平台服务/场景审核；首期系统通知不包含 App 进程死亡后的独立投递，通知去重和按电脑设置已实现 |
| 帧级端到端加密 E2EE | 三模块 | 独立协议设计、密钥确认/轮换和三端兼容验证 |
| 通用最终提交适配器 | App | 经过验证的特定应用检查点，先形成独立适配与设备矩阵 |
| 更广的附件预览、递归检索、跨提供者文件移动 | App / bridge | 独立资源预算、权限和失败语义；不能从现有通道能力推断全部支持 |
| 托盘、自启、商店上架与其他通知厂商 | 对应模块 | 独立需求与验收计划，不混入当前已实现说明 |

新增待办应附需求、依赖与可验证的完成条件；实施细节进入模块 `plans/`，完成后更新当前指南和模块 CHANGELOG。
