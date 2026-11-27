# 功能现状与环境依赖

状态：当前维护。源码基线为 App 0.6.10 / Android versionCode 24、Bridge 0.2.0、Gateway 0.0.0。环境结论以目标部署、实际宿主和设备记录为准。[发布规范](../releases.md)

## 当前实现

| 能力 | 当前入口和边界 |
| --- | --- |
| 公网平台、登录、手机审核、overlay | Gateway 提供账号关系画布、原地审核、拖拽关联与 App、Bridge API。审核后代发一次性入网凭据，按实际 Cloud 登记确认节点，停用后通过 outbox 追踪云端删除。[网关运维](../gateway/operations.md) |
| NAS 共享目录 | Gateway 核对账号、当前手机与指定读取实例的权限，Bridge 从本地只读挂载提供目录和流式分片文件读取，App 使用当前连接浏览并支持流式写入本地缓存后导出。[平台协议](platform.md#nas-共享目录) |
| 托管实例与 `mobile/v3` | App 登录后优先经 `POST /api/v1/business-connect` 单次持钥请求获取绑定、短期租约与在线状态（遇旧版 Gateway 自动降级为并发 `/business-bindings` + `/business-leases`）并接入 `/mobile/v3`（已完全移除废弃的 `mobile/v2` 链路）。生产固定 owner 验证宿主 provider、物理历史域、认领和当前 checkpoint；共享及模式转换受完整协调门控约束。[平台协议](platform.md) |
| Android 首页与会话窗口 | 曾连接电脑的有效登录可直接进入首页，连接恢复与前台探活异步/事件驱动执行。首页按工作区层级树查看在线及本机加密缓存会话、待处理事项和会话搜索，并提供跨电脑「全局收件箱」前台按需聚合待审批/待回答卡片与运行中会话一键直达。离线缓存会话支持向本机加密离线待发队列写入、编辑和删除消息，恢复实时连接后在输入区上方以确认条显式人工确认发送（严禁自动重放）。会话时间线提供富 Markdown、行内折叠工具、命令结果、实时思考、「记录转轮」与悬浮定位钮，顶栏使用鲸鱼娘状态环，输入区提供模型、思考强度、权限预设、拍照、相册、文件、`@` 引用、`/` 命令与技能，以及排队和介入。组件统一定型为 `ui/codex` 风格。[App 使用](../app/usage.md#实例会话与文件托管首页) |
| Android 会话面板、压缩与回合 diff | 外观支持独立开关，关闭时入口移至右上角会话详情。顶部卡片展示计划/待办与子代理/后台任务（二次确认停止），`/compact` 使用独立长操作时限，回合文件变更使用 `workspace/changes` 和原生快照；协商 `workspace/git-diff` / `workspace/tree` 后在会话详情开放工作区累计 Git Diff（复用 `TurnDiffModal` 高亮、横屏与行引用）及只读文件树与代码预览（复用 `DeliverablePreviewModal`）。具备宿主能力时支持从已验证回合结束事件分叉。[App 使用](../app/usage.md#实例会话与文件托管首页) |
| Android 设置、账号与电脑管理 | 首页侧栏提供账号、NAS 文件、本机助手、电脑管理和设置。支持 App 内改显示名称与改密并安全退役会话；电脑别名与图标偏好保存在本机；设置涵盖通知与后台、手机能力与授权、外观与显示（含自定义会话头像与名称）、关于与更新。[App 使用](../app/usage.md#侧栏账号与电脑管理) |
| 通知 | 已接入逐台后台连接、在线提醒、系统权限和通道状态、本机试发与可选 FCM 推送。后台服务汇总当前连接数；独立推送及冷启动行为依赖部署中的 FCM/GCM 项目与手机系统后台策略。[安全模型](security.md#通知与后台操作边界) |
| 交付物和聊天导出 | 会话交付物可离线渲染 Markdown、HTML、代码、图片、表格和 PDF；Office 依赖可选宿主转换，本地脚本、样式和图片依赖可选 `file/resource`；大文件原样下载流式写入本地临时文件后经系统 SAF 导出。对话可先预览 Markdown 再保存。[App 使用](../app/usage.md) |
| 本地助手、手机控制、诊断 | 本地助手接入模型、设备文件和视觉控制，按资源授权，屏幕敏感内容在出站前遮罩。托管 App 未接线远端 DSH 手机控制。白名单诊断包由系统选择器保存。[手机控制](../app/device-control.md) |
| APK 更新与版本管理 | 托管 App 从平台 Gateway 获取当前发布，核对签名清单和 APK 字节，再交 Android 检查覆盖安装。Gateway 管理台提供版本库存、制品发布、撤回和原操作核验。可选 Bearer 密钥支持自动创建或复用 App 草稿并暂存 APK。[APK 协议](protocol.md#apk-更新分发) · [发布规范](../releases.md) |

## 部署与环境依赖

| 范围 | 环境依赖与前提 |
| --- | --- |
| 公网平台与 Tailnet | Gateway 需要公网 HTTPS 反代与匹配的 CA/Host/CSRF 配置；Cloud OAuth 与 Tailscale ACL 决定手机 `tag:phone` overlay 登记及与宿主 `3780` 端口间的端到端连通性。 |
| 宿主 provider 与持久域 | Bridge 固定 owner 生产模式依赖兼容的 DSH `0.2.x`、Cordis `4.x`、`sessionPersistence` 后端摘要与唯一原历史目录；NAS 读取依赖本机只读目录挂载。 |
| 独立推送（可选） | FCM 离线推送仅在配置服务端密钥、Google Play 服务与客户端启用开关后生效；未配置时自动降级为在线连接提醒。 |
| APK 更新构建与安装 | 原生 Android Kotlin/APK 编译依赖 JDK 17、Android SDK 与匹配原包签名的密钥库。 |
